import type {
  AxisAction,
  AxisBinding,
  ButtonAction,
  ButtonBinding,
  DriverInputState,
  HardwareProfile,
  TransmissionMode,
} from '../types';
import { PRESET_NONE, cloneProfile } from './wheelPresets';

const STORAGE_KEY = 'summit4x4_controls_v1';

interface SavedControlsConfig {
  transmissionMode: TransmissionMode;
  profile: HardwareProfile;
}

export interface ConnectedGamepadSnapshot {
  index: number;
  id: string;
  axes: number[];
  buttons: boolean[];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class InputManager {
  transmissionMode: TransmissionMode = 'auto';
  profile: HardwareProfile = cloneProfile(PRESET_NONE);
  testOverride: Partial<DriverInputState> | null = null;

  private keys = new Set<string>();
  private queuedKeyPresses = new Set<string>();
  private prevBoundButtons = new Map<string, boolean>();
  private prevStdButtons = new Map<number, boolean>();

  private lookDeltaX = 0;
  private lookDeltaY = 0;
  private zoomDelta = 0;
  private isDraggingCamera = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pingQueued = false;
  private modalOpenCheck: () => boolean = () => false;

  // Live analog readings for HUD & calibration bars
  lastSteerOutput = 0;
  lastThrottleOutput = 0;
  lastBrakeOutput = 0;
  lastClutchOutput = 0;

  constructor(canvas: HTMLCanvasElement, isModalOpen: () => boolean) {
    this.modalOpenCheck = isModalOpen;
    this.loadFromStorage();

    window.addEventListener('keydown', (e) => {
      if (this.isUiInputBlocked()) return;
      if (!e.repeat) {
        this.queuedKeyPresses.add(e.code);
      }
      this.keys.add(e.code);
      if (e.code === 'Tab' || e.code === 'Space') {
        e.preventDefault();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.queuedKeyPresses.clear();
      this.isDraggingCamera = false;
    });

    canvas.addEventListener('pointerdown', (e) => {
      if (this.modalOpenCheck()) return;
      if (e.button === 0 || e.button === 2) {
        this.isDraggingCamera = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
      }
      if (e.button === 2) {
        e.preventDefault();
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isDraggingCamera || this.modalOpenCheck()) return;
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.lookDeltaX += dx;
      this.lookDeltaY += dy;
    });

    window.addEventListener('pointerup', () => {
      this.isDraggingCamera = false;
    });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.modalOpenCheck()) return;
        this.zoomDelta += Math.sign(e.deltaY) * Math.min(2, Math.abs(e.deltaY) * 0.01);
      },
      { passive: true }
    );
  }

  queueSpotterPing(): void {
    this.pingQueued = true;
  }

  saveToStorage(): void {
    const payload: SavedControlsConfig = {
      transmissionMode: this.transmissionMode,
      profile: this.profile,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  loadFromStorage(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SavedControlsConfig>;
      if (
        parsed.transmissionMode === 'auto' ||
        parsed.transmissionMode === 'sequential' ||
        parsed.transmissionMode === 'h_pattern'
      ) {
        this.transmissionMode = parsed.transmissionMode;
      }
      if (parsed.profile && typeof parsed.profile === 'object') {
        this.profile = {
          name: parsed.profile.name || 'Custom Profile',
          steeringDegrees: parsed.profile.steeringDegrees || 900,
          axes: parsed.profile.axes || {},
          buttons: parsed.profile.buttons || {},
        };
      }

      // Never strand a keyboard/gamepad session in H-pattern if no physical H-shifter USB device is awake
      const pads = this.getConnectedGamepads();
      const hasShifterDevice =
        this.isBindingDeviceConnected(this.profile.buttons.gear1, pads) ||
        this.isBindingDeviceConnected(this.profile.buttons.gearR, pads);
      if (this.transmissionMode === 'h_pattern' && !hasShifterDevice) {
        this.transmissionMode = 'auto';
      }
    } catch {
      // Ignore malformed storage
    }
  }

  applyProfile(profile: HardwareProfile): void {
    this.profile = cloneProfile(profile);
    this.saveToStorage();
  }

  setTransmissionMode(mode: TransmissionMode): void {
    this.transmissionMode = mode;
    this.saveToStorage();
  }

  getConnectedGamepads(): ConnectedGamepadSnapshot[] {
    if (!navigator.getGamepads) return [];
    const pads = navigator.getGamepads();
    const list: ConnectedGamepadSnapshot[] = [];
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (!gp || !gp.connected) continue;
      list.push({
        index: gp.index,
        id: gp.id,
        axes: Array.from(gp.axes),
        buttons: gp.buttons.map((b) => b.pressed || b.value > 0.5),
      });
    }
    return list;
  }

  private findGamepadForBinding(
    binding: { deviceId: string; deviceSlot: number },
    pads: ConnectedGamepadSnapshot[]
  ): ConnectedGamepadSnapshot | undefined {
    const byExact = pads.find((p) => p.id === binding.deviceId && p.index === binding.deviceSlot);
    if (byExact) return byExact;

    const bySubstring = pads.find((p) =>
      p.id.toLowerCase().includes(binding.deviceId.toLowerCase())
    );
    if (bySubstring) return bySubstring;

    return pads.find((p) => p.index === binding.deviceSlot);
  }

  private isBindingDeviceConnected(
    binding: { deviceId: string; deviceSlot: number } | undefined,
    pads: ConnectedGamepadSnapshot[]
  ): boolean {
    return Boolean(binding && this.findGamepadForBinding(binding, pads));
  }

  evalAxisBinding(
    action: AxisAction,
    binding: AxisBinding,
    pads: ConnectedGamepadSnapshot[]
  ): number | null {
    const gp = this.findGamepadForBinding(binding, pads);
    if (!gp || binding.axisIndex >= gp.axes.length) return null;

    const raw = gp.axes[binding.axisIndex];
    if (action === 'steer') {
      const span = Math.max(0.05, binding.max - binding.min);
      let norm = ((raw - binding.min) / span) * 2 - 1;
      if (binding.inverted) norm = -norm;
      if (Math.abs(norm) < binding.deadzone) return 0;
      const sign = Math.sign(norm);
      const scaled = (Math.abs(norm) - binding.deadzone) / (1 - binding.deadzone);
      return clamp(sign * scaled, -1, 1);
    } else {
      // Pedal axis: maps [min..max] to [0..1]
      const span = Math.max(0.05, binding.max - binding.min);
      let norm = (raw - binding.min) / span;
      if (binding.inverted) norm = 1 - norm;
      norm = clamp(norm, 0, 1);
      if (norm < binding.deadzone) return 0;
      return clamp((norm - binding.deadzone) / (1 - binding.deadzone), 0, 1);
    }
  }

  private isBoundButtonDown(action: ButtonAction, pads: ConnectedGamepadSnapshot[]): boolean {
    const b: ButtonBinding | undefined = this.profile.buttons[action];
    if (!b) return false;
    const gp = this.findGamepadForBinding(b, pads);
    if (!gp || b.buttonIndex >= gp.buttons.length) return false;
    return gp.buttons[b.buttonIndex];
  }

  private wasBoundButtonJustPressed(
    action: ButtonAction,
    pads: ConnectedGamepadSnapshot[]
  ): boolean {
    const down = this.isBoundButtonDown(action, pads);
    const prev = this.prevBoundButtons.get(action) ?? false;
    this.prevBoundButtons.set(action, down);
    return down && !prev;
  }

  private justPressedKey(code: string): boolean {
    return this.queuedKeyPresses.has(code);
  }

  private isStandardGamepad(gp: ConnectedGamepadSnapshot): boolean {
    const idLower = gp.id.toLowerCase();
    // Skip dedicated wheels/shifters when applying fallback Xbox/PS mapping
    if (
      idLower.includes('g29') ||
      idLower.includes('g920') ||
      idLower.includes('g923') ||
      idLower.includes('thrustmaster') ||
      idLower.includes('th8a') ||
      idLower.includes('logitech')
    ) {
      return false;
    }
    return gp.axes.length >= 2 && gp.buttons.length >= 8;
  }

  private isUiInputBlocked(): boolean {
    if (this.modalOpenCheck()) return true;
    const el = document.activeElement;
    return (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    );
  }

  poll(): DriverInputState {
    const pads = this.getConnectedGamepads();
    const modalOpen = this.isUiInputBlocked();

    // Keyboard inputs (suppressed if dialog is open)
    const keySteer = modalOpen
      ? 0
      : (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
        (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    const keyThrottle = modalOpen
      ? 0
      : this.keys.has('KeyW') || this.keys.has('ArrowUp')
        ? 1
        : 0;
    const keyBrake = modalOpen
      ? 0
      : this.keys.has('KeyS') || this.keys.has('ArrowDown')
        ? 1
        : 0;
    const keyClutch = modalOpen ? 0 : this.keys.has('KeyZ') || this.keys.has('ShiftLeft') ? 1 : 0;

    // Standard Xbox/PlayStation controller fallback (when not bound via custom wheel profile)
    let stdSteer = 0;
    let stdThrottle = 0;
    let stdBrake = 0;
    let stdHandbrake = false;
    let stdLookX = 0;
    let stdLookY = 0;
    let stdShiftUp = false;
    let stdShiftDown = false;
    let stdRange = false;
    let stdFrontDiff = false;
    let stdRearDiff = false;
    let stdCam = false;
    let stdDrone = false;
    let stdStarter = false;

    const stdPad = pads.find((p) => this.isStandardGamepad(p));
    if (stdPad && !modalOpen) {
      const rawLx = stdPad.axes[0] ?? 0;
      stdSteer = Math.abs(rawLx) > 0.1 ? clamp(rawLx, -1, 1) : 0;
      const rawRx = stdPad.axes[2] ?? 0;
      const rawRy = stdPad.axes[3] ?? 0;
      if (Math.abs(rawRx) > 0.15) stdLookX = rawRx * 6;
      if (Math.abs(rawRy) > 0.15) stdLookY = rawRy * 4;

      // Standard gamepad triggers may be in navigator.getGamepads()[idx].buttons[6/7].value
      const rawPad = navigator.getGamepads()[stdPad.index];
      if (rawPad) {
        stdBrake = rawPad.buttons[6]?.value ?? 0;
        stdThrottle = rawPad.buttons[7]?.value ?? 0;
      }

      const btnJust = (idx: number) => {
        const down = stdPad.buttons[idx] ?? false;
        const prev = this.prevStdButtons.get(idx) ?? false;
        this.prevStdButtons.set(idx, down);
        return down && !prev;
      };

      stdHandbrake = stdPad.buttons[0] ?? false; // A / Cross
      stdShiftUp = btnJust(5); // RB / R1
      stdShiftDown = btnJust(4); // LB / L1
      stdRange = btnJust(3); // Y / Triangle
      stdFrontDiff = btnJust(14); // D-pad Left
      stdRearDiff = btnJust(15); // D-pad Right
      stdCam = btnJust(8); // Back / Select
      stdDrone = btnJust(9); // Start
      stdStarter = stdPad.buttons[2] ?? false; // X / Square
    }

    // Custom Wheel/Pedals/H-Shifter Axis bindings
    const wheelSteer = this.profile.axes.steer
      ? this.evalAxisBinding('steer', this.profile.axes.steer, pads)
      : null;
    const wheelThrottle = this.profile.axes.throttle
      ? this.evalAxisBinding('throttle', this.profile.axes.throttle, pads)
      : null;
    const wheelBrake = this.profile.axes.brake
      ? this.evalAxisBinding('brake', this.profile.axes.brake, pads)
      : null;
    const wheelClutch = this.profile.axes.clutch
      ? this.evalAxisBinding('clutch', this.profile.axes.clutch, pads)
      : null;

    let steer = wheelSteer !== null && Math.abs(wheelSteer) > 0.01 ? wheelSteer : stdSteer || keySteer;
    let throttle = Math.max(wheelThrottle ?? 0, stdThrottle, keyThrottle);
    let brake = Math.max(wheelBrake ?? 0, stdBrake, keyBrake);
    let clutch = Math.max(wheelClutch ?? 0, keyClutch);

    // Physical H-Pattern Shifter continuous gate check (ONLY when that USB shifter is actually connected)
    let hPatternGear: number | null = null;
    if (this.transmissionMode === 'h_pattern' && !modalOpen) {
      const hasConnectedPhysicalShifter =
        this.isBindingDeviceConnected(this.profile.buttons.gear1, pads) ||
        this.isBindingDeviceConnected(this.profile.buttons.gear2, pads) ||
        this.isBindingDeviceConnected(this.profile.buttons.gear3, pads) ||
        this.isBindingDeviceConnected(this.profile.buttons.gear4, pads) ||
        this.isBindingDeviceConnected(this.profile.buttons.gearR, pads);

      if (hasConnectedPhysicalShifter) {
        if (this.isBoundButtonDown('gear1', pads)) hPatternGear = 1;
        else if (this.isBoundButtonDown('gear2', pads)) hPatternGear = 2;
        else if (this.isBoundButtonDown('gear3', pads)) hPatternGear = 3;
        else if (this.isBoundButtonDown('gear4', pads)) hPatternGear = 4;
        else if (this.isBoundButtonDown('gear5', pads)) hPatternGear = 5;
        else if (this.isBoundButtonDown('gear6', pads)) hPatternGear = 6;
        else if (this.isBoundButtonDown('gearR', pads)) hPatternGear = -1;
        else hPatternGear = 0;
      }
    }

    // Direct keyboard gear tap works in any mode (promotes Auto -> Sequential cleanly)
    let directGearPressed: number | null = null;
    if (!modalOpen) {
      if (this.justPressedKey('Digit1')) directGearPressed = 1;
      else if (this.justPressedKey('Digit2')) directGearPressed = 2;
      else if (this.justPressedKey('Digit3')) directGearPressed = 3;
      else if (this.justPressedKey('Digit4')) directGearPressed = 4;
      else if (this.justPressedKey('Digit5')) directGearPressed = 5;
      else if (this.justPressedKey('Digit6')) directGearPressed = 6;
      else if (this.justPressedKey('KeyR')) directGearPressed = -1;
      else if (this.justPressedKey('KeyN')) directGearPressed = 0;
    }

    const hasConnectedClutchAxis = this.isBindingDeviceConnected(this.profile.axes.clutch, pads);

    const shiftUpPressed =
      !modalOpen &&
      (this.justPressedKey('Period') ||
        this.justPressedKey('BracketRight') ||
        this.justPressedKey('ShiftRight') ||
        this.justPressedKey('PageUp') ||
        stdShiftUp ||
        this.wasBoundButtonJustPressed('shiftUp', pads));
    const shiftDownPressed =
      !modalOpen &&
      (this.justPressedKey('Comma') ||
        this.justPressedKey('BracketLeft') ||
        this.justPressedKey('ControlRight') ||
        this.justPressedKey('PageDown') ||
        stdShiftDown ||
        this.wasBoundButtonJustPressed('shiftDown', pads));
    const cycleRangePressed =
      !modalOpen &&
      (this.justPressedKey('KeyQ') ||
        stdRange ||
        this.wasBoundButtonJustPressed('cycleRange', pads));
    const frontDiffPressed =
      !modalOpen &&
      (this.justPressedKey('Digit7') ||
        this.justPressedKey('KeyJ') ||
        stdFrontDiff ||
        this.wasBoundButtonJustPressed('frontDiff', pads));
    const rearDiffPressed =
      !modalOpen &&
      (this.justPressedKey('Digit8') ||
        this.justPressedKey('KeyK') ||
        stdRearDiff ||
        this.wasBoundButtonJustPressed('rearDiff', pads));
    const handbrake =
      !modalOpen &&
      (this.keys.has('Space') || stdHandbrake || this.isBoundButtonDown('handbrake', pads));
    const starterHeld =
      !modalOpen &&
      (this.keys.has('KeyE') || stdStarter || this.isBoundButtonDown('starter', pads));
    const cycleCameraPressed =
      !modalOpen &&
      (this.justPressedKey('KeyC') ||
        stdCam ||
        this.wasBoundButtonJustPressed('cycleCamera', pads));
    const toggleDronePressed =
      !modalOpen &&
      (this.justPressedKey('Tab') ||
        stdDrone ||
        this.wasBoundButtonJustPressed('toggleDrone', pads));
    const headlightsPressed =
      !modalOpen &&
      (this.justPressedKey('KeyL') || this.wasBoundButtonJustPressed('headlights', pads));
    const wipersPressed =
      !modalOpen &&
      (this.justPressedKey('KeyP') || this.wasBoundButtonJustPressed('wipers', pads));
    const hornHeld =
      !modalOpen && (this.keys.has('KeyH') || this.isBoundButtonDown('horn', pads));
    const pingPressed =
      !modalOpen &&
      (this.pingQueued ||
        this.justPressedKey('KeyF') ||
        this.wasBoundButtonJustPressed('ping', pads));
    const resetPressed = !modalOpen && this.justPressedKey('Backspace');
    const cycleTimePressed = !modalOpen && this.justPressedKey('KeyT');
    const winchTogglePressed =
      !modalOpen &&
      (this.justPressedKey('KeyG') || this.wasBoundButtonJustPressed('quickWinch', pads));
    const winchReelHeld = !modalOpen && this.keys.has('KeyV');
    const winchSlackHeld = !modalOpen && this.keys.has('KeyB');
    const toggleFootPressed =
      !modalOpen && (this.justPressedKey('Enter') || this.justPressedKey('NumpadEnter'));
    const interactPressed = !modalOpen && this.justPressedKey('KeyE');
    const secondaryToolPressed = !modalOpen && this.justPressedKey('KeyR');
    const sprintHeld = !modalOpen && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'));
    const jumpPressed = !modalOpen && this.justPressedKey('Space');
    const useItemPressed = !modalOpen && this.justPressedKey('KeyU');
    const cycleItemPressed = !modalOpen && this.justPressedKey('KeyY');

    const droneMoveForward = modalOpen
      ? 0
      : (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
        (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    const droneMoveRight = modalOpen
      ? 0
      : (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
        (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    const droneMoveUp = modalOpen
      ? 0
      : (this.keys.has('KeyE') || this.keys.has('Space') ? 1 : 0) -
        (this.keys.has('KeyQ') || this.keys.has('ControlLeft') ? 1 : 0);

    let state: DriverInputState = {
      steer,
      throttle,
      brake,
      clutch,
      handbrake,
      starterHeld,
      hPatternGear,
      directGearPressed,
      hasConnectedClutchAxis,
      shiftUpPressed,
      shiftDownPressed,
      cycleRangePressed,
      frontDiffPressed,
      rearDiffPressed,
      cycleCameraPressed,
      toggleDronePressed,
      headlightsPressed,
      wipersPressed,
      hornHeld,
      pingPressed,
      resetPressed,
      cycleTimePressed,
      winchTogglePressed,
      winchReelHeld,
      winchSlackHeld,
      toggleFootPressed,
      interactPressed,
      secondaryToolPressed,
      sprintHeld,
      jumpPressed,
      useItemPressed,
      cycleItemPressed,
      droneMoveForward,
      droneMoveRight,
      droneMoveUp,
      lookDeltaX: this.lookDeltaX + stdLookX,
      lookDeltaY: this.lookDeltaY + stdLookY,
      zoomDelta: this.zoomDelta,
    };

    if (this.testOverride) {
      state = { ...state, ...this.testOverride };
    }

    this.lastSteerOutput = state.steer;
    this.lastThrottleOutput = state.throttle;
    this.lastBrakeOutput = state.brake;
    this.lastClutchOutput = state.clutch;

    // Reset per-frame edge states & look deltas
    this.queuedKeyPresses.clear();
    this.lookDeltaX = 0;
    this.lookDeltaY = 0;
    this.zoomDelta = 0;
    this.pingQueued = false;

    return state;
  }
}
