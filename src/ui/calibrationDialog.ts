import type { AxisAction, ButtonAction, TransmissionMode } from '../types';
import { InputManager } from '../input/inputManager';
import {
  PRESET_LOGITECH_G29,
  PRESET_NONE,
  PRESET_THRUSTMASTER_TH8A,
} from '../input/wheelPresets';

const AXIS_ROWS: Array<{ action: AxisAction; label: string }> = [
  { action: 'steer', label: 'Steering Wheel' },
  { action: 'throttle', label: 'Throttle / Gas Pedal' },
  { action: 'brake', label: 'Brake Pedal' },
  { action: 'clutch', label: 'Analog Clutch Pedal' },
];

const BUTTON_ROWS: Array<{ action: ButtonAction; label: string }> = [
  { action: 'gear1', label: 'H-Shifter: Gear 1' },
  { action: 'gear2', label: 'H-Shifter: Gear 2' },
  { action: 'gear3', label: 'H-Shifter: Gear 3' },
  { action: 'gear4', label: 'H-Shifter: Gear 4' },
  { action: 'gear5', label: 'H-Shifter: Gear 5' },
  { action: 'gear6', label: 'H-Shifter: Gear 6' },
  { action: 'gearR', label: 'H-Shifter: Reverse' },
  { action: 'shiftUp', label: 'Paddle / Sequential Up' },
  { action: 'shiftDown', label: 'Paddle / Sequential Down' },
  { action: 'cycleRange', label: 'Transfer Case (2H / 4H / 4L)' },
  { action: 'frontDiff', label: 'Front Diff Locker' },
  { action: 'rearDiff', label: 'Rear Diff Locker' },
  { action: 'handbrake', label: 'Handbrake' },
  { action: 'starter', label: 'Engine Starter Ignition' },
  { action: 'cycleCamera', label: 'Cycle Camera View' },
  { action: 'toggleDrone', label: 'Spotter Drone Toggle' },
  { action: 'headlights', label: 'Headlights / Roof LEDs' },
  { action: 'wipers', label: 'Windshield Wipers' },
  { action: 'winchPrev', label: 'Winch Target Prev (Phase 2)' },
  { action: 'winchNext', label: 'Winch Target Next (Phase 2)' },
  { action: 'quickWinch', label: 'Quick-Winch Attach (Phase 2)' },
];

export class CalibrationDialogController {
  readonly dialog: HTMLDialogElement;
  private readonly inputManager: InputManager;
  private readonly onModeChange: (mode: TransmissionMode) => void;

  private captureMode:
    | { kind: 'axis'; action: AxisAction; baselines: Map<number, number[]> }
    | { kind: 'button'; action: ButtonAction; baselines: Map<number, boolean[]> }
    | null = null;

  private rafId = 0;
  private modeRadios: NodeListOf<HTMLInputElement>;
  private steeringDegInput: HTMLInputElement;
  private steeringDegValue: HTMLElement;
  private devicesContainer: HTMLElement;
  private axesContainer: HTMLElement;
  private buttonsContainer: HTMLElement;
  private captureStatusEl: HTMLElement;

  constructor(
    dialog: HTMLDialogElement,
    inputManager: InputManager,
    onModeChange: (mode: TransmissionMode) => void
  ) {
    this.dialog = dialog;
    this.inputManager = inputManager;
    this.onModeChange = onModeChange;

    this.modeRadios = dialog.querySelectorAll<HTMLInputElement>('input[name="tx-mode"]');
    this.steeringDegInput = dialog.querySelector<HTMLInputElement>('#steering-deg-range')!;
    this.steeringDegValue = dialog.querySelector<HTMLElement>('#steering-deg-val')!;
    this.devicesContainer = dialog.querySelector<HTMLElement>('#usb-devices-list')!;
    this.axesContainer = dialog.querySelector<HTMLElement>('#axis-bindings-list')!;
    this.buttonsContainer = dialog.querySelector<HTMLElement>('#button-bindings-list')!;
    this.captureStatusEl = dialog.querySelector<HTMLElement>('#calibration-capture-banner')!;

    this.setupLightDismissFallback();
    this.wireControls();
    this.renderStaticRows();
  }

  private setupLightDismissFallback(): void {
    // Fallback for browsers without native <dialog closedby="any">
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e: PointerEvent) => {
        const r = this.dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      this.dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e);
      });
      this.dialog.addEventListener('pointerup', (e) => {
        if (this.captureMode) return;
        if (pressedOutside && outside(e)) {
          this.dialog.close();
        }
      });
    }

    this.dialog.addEventListener('close', () => {
      this.captureMode = null;
      this.updateCaptureBanner();
      cancelAnimationFrame(this.rafId);
      this.dialog.returnValue = '';
    });
  }

  private wireControls(): void {
    this.modeRadios.forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        const mode = radio.value as TransmissionMode;
        this.inputManager.setTransmissionMode(mode);
        this.onModeChange(mode);
      });
    });

    this.steeringDegInput.addEventListener('input', () => {
      const deg = Number(this.steeringDegInput.value);
      this.inputManager.profile.steeringDegrees = deg;
      this.steeringDegValue.textContent = `${deg}°`;
      this.inputManager.saveToStorage();
    });

    this.dialog.querySelector('#preset-logitech-btn')?.addEventListener('click', () => {
      this.inputManager.applyProfile(PRESET_LOGITECH_G29);
      this.syncUIValues();
    });
    this.dialog.querySelector('#preset-thrustmaster-btn')?.addEventListener('click', () => {
      this.inputManager.applyProfile(PRESET_THRUSTMASTER_TH8A);
      this.syncUIValues();
    });
    this.dialog.querySelector('#preset-clear-btn')?.addEventListener('click', () => {
      this.inputManager.applyProfile(PRESET_NONE);
      this.syncUIValues();
    });
  }

  open(): void {
    this.syncUIValues();
    this.dialog.showModal();
    this.startLiveLoop();
  }

  private syncUIValues(): void {
    this.modeRadios.forEach((r) => {
      r.checked = r.value === this.inputManager.transmissionMode;
    });
    this.steeringDegInput.value = String(this.inputManager.profile.steeringDegrees);
    this.steeringDegValue.textContent = `${this.inputManager.profile.steeringDegrees}°`;
    this.renderStaticRows();
  }

  private updateCaptureBanner(): void {
    if (!this.captureMode) {
      this.captureStatusEl.hidden = true;
      this.captureStatusEl.textContent = '';
      return;
    }
    this.captureStatusEl.hidden = false;
    if (this.captureMode.kind === 'axis') {
      this.captureStatusEl.textContent = `Listening for axis movement (${this.captureMode.action.toUpperCase()}) — move wheel or press pedal fully... (Press Esc to cancel)`;
    } else {
      this.captureStatusEl.textContent = `Listening for button / shifter gate (${this.captureMode.action}) — press wheel button or shift into gear slot...`;
    }
  }

  private renderStaticRows(): void {
    // Axis rows
    this.axesContainer.innerHTML = '';
    for (const row of AXIS_ROWS) {
      const binding = this.inputManager.profile.axes[row.action];
      const div = document.createElement('div');
      div.className = 'calib-row';
      div.dataset.axisRow = row.action;

      const boundText = binding
        ? `Slot ${binding.deviceSlot} · Axis ${binding.axisIndex}`
        : 'Unbound';

      div.innerHTML = `
        <div class="calib-row-main">
          <strong>${row.label}</strong>
          <span class="calib-meta">${boundText}</span>
        </div>
        <div class="calib-meter"><div class="calib-meter-fill" data-axis-meter="${row.action}"></div></div>
        <div class="calib-controls">
          <label class="calib-chk"><input type="checkbox" data-invert="${row.action}" ${binding?.inverted ? 'checked' : ''} ${binding ? '' : 'disabled'} /> Invert</label>
          <label class="calib-dz">DZ <input type="range" min="0" max="0.25" step="0.01" value="${binding?.deadzone ?? 0.03}" data-dz="${row.action}" ${binding ? '' : 'disabled'} /></label>
          <button type="button" class="btn-sm" data-bind-axis="${row.action}">Bind</button>
          <button type="button" class="btn-sm btn-ghost" data-clear-axis="${row.action}">Clear</button>
        </div>
      `;

      div.querySelector<HTMLButtonElement>(`[data-bind-axis="${row.action}"]`)!.addEventListener('click', () => {
        const pads = this.inputManager.getConnectedGamepads();
        const baselines = new Map<number, number[]>();
        for (const p of pads) baselines.set(p.index, [...p.axes]);
        this.captureMode = { kind: 'axis', action: row.action, baselines };
        this.updateCaptureBanner();
      });

      div.querySelector<HTMLButtonElement>(`[data-clear-axis="${row.action}"]`)!.addEventListener('click', () => {
        delete this.inputManager.profile.axes[row.action];
        this.inputManager.saveToStorage();
        this.renderStaticRows();
      });

      div.querySelector<HTMLInputElement>(`[data-invert="${row.action}"]`)!.addEventListener('change', (e) => {
        const b = this.inputManager.profile.axes[row.action];
        if (!b) return;
        b.inverted = (e.target as HTMLInputElement).checked;
        this.inputManager.saveToStorage();
      });

      div.querySelector<HTMLInputElement>(`[data-dz="${row.action}"]`)!.addEventListener('input', (e) => {
        const b = this.inputManager.profile.axes[row.action];
        if (!b) return;
        b.deadzone = Number((e.target as HTMLInputElement).value);
        this.inputManager.saveToStorage();
      });

      this.axesContainer.appendChild(div);
    }

    // Button & H-shifter rows
    this.buttonsContainer.innerHTML = '';
    for (const row of BUTTON_ROWS) {
      const binding = this.inputManager.profile.buttons[row.action];
      const div = document.createElement('div');
      div.className = 'calib-btn-row';
      div.innerHTML = `
        <span class="calib-btn-label">${row.label}</span>
        <span class="calib-btn-bound">${binding ? `Slot ${binding.deviceSlot} · Btn ${binding.buttonIndex}` : '—'}</span>
        <button type="button" class="btn-sm" data-bind-btn="${row.action}">Bind</button>
        <button type="button" class="btn-sm btn-ghost" data-clear-btn="${row.action}">×</button>
      `;

      div.querySelector<HTMLButtonElement>(`[data-bind-btn="${row.action}"]`)!.addEventListener('click', () => {
        const pads = this.inputManager.getConnectedGamepads();
        const baselines = new Map<number, boolean[]>();
        for (const p of pads) baselines.set(p.index, [...p.buttons]);
        this.captureMode = { kind: 'button', action: row.action, baselines };
        this.updateCaptureBanner();
      });

      div.querySelector<HTMLButtonElement>(`[data-clear-btn="${row.action}"]`)!.addEventListener('click', () => {
        delete this.inputManager.profile.buttons[row.action];
        this.inputManager.saveToStorage();
        this.renderStaticRows();
      });

      this.buttonsContainer.appendChild(div);
    }
  }

  private startLiveLoop(): void {
    const tick = () => {
      if (!this.dialog.open) return;
      const pads = this.inputManager.getConnectedGamepads();

      // 1. Render connected USB devices
      if (pads.length === 0) {
        this.devicesContainer.innerHTML =
          '<p class="muted-note">No USB wheel, shifter, or gamepad awake yet — press any button or pedal to wake browser Gamepad API detection.</p>';
      } else {
        this.devicesContainer.innerHTML = pads
          .map((p) => {
            const axesHtml = p.axes
              .slice(0, 8)
              .map((v, idx) => {
                const pct = Math.round(((v + 1) * 0.5) * 100);
                return `<span class="usb-axis">A${idx}:<b>${v.toFixed(2)}</b><i style="width:${pct}%"></i></span>`;
              })
              .join('');
            const pressedIdx = p.buttons
              .map((down, idx) => (down ? `B${idx}` : ''))
              .filter(Boolean)
              .join(', ');
            return `<div class="usb-card">
              <div class="usb-card-head"><strong>Slot ${p.index}</strong><span>${p.id}</span></div>
              <div class="usb-axes-grid">${axesHtml}</div>
              <div class="usb-btns-line">Active Buttons: ${pressedIdx || 'None'}</div>
            </div>`;
          })
          .join('');
      }

      // 2. Active capture check
      if (this.captureMode?.kind === 'axis') {
        const cap = this.captureMode;
        for (const p of pads) {
          const base = cap.baselines.get(p.index) ?? p.axes;
          for (let i = 0; i < p.axes.length; i++) {
            const delta = Math.abs(p.axes[i] - (base[i] ?? 0));
            if (delta > 0.35) {
              const restVal = base[i] ?? 0;
              const autoInvert = cap.action !== 'steer' && restVal > 0.5;
              this.inputManager.profile.axes[cap.action] = {
                deviceId: p.id,
                deviceSlot: p.index,
                axisIndex: i,
                inverted: autoInvert,
                deadzone: cap.action === 'steer' ? 0.02 : 0.03,
                min: -1,
                max: 1,
              };
              this.inputManager.saveToStorage();
              this.captureMode = null;
              this.updateCaptureBanner();
              this.renderStaticRows();
              break;
            }
          }
          if (!this.captureMode) break;
        }
      } else if (this.captureMode?.kind === 'button') {
        const cap = this.captureMode;
        for (const p of pads) {
          const base = cap.baselines.get(p.index) ?? p.buttons;
          for (let i = 0; i < p.buttons.length; i++) {
            if (p.buttons[i] && !base[i]) {
              this.inputManager.profile.buttons[cap.action] = {
                deviceId: p.id,
                deviceSlot: p.index,
                buttonIndex: i,
              };
              this.inputManager.saveToStorage();
              this.captureMode = null;
              this.updateCaptureBanner();
              this.renderStaticRows();
              break;
            }
          }
          if (!this.captureMode) break;
        }
      }

      // 3. Live calibrated axis meters
      for (const row of AXIS_ROWS) {
        const meter = this.axesContainer.querySelector<HTMLElement>(
          `[data-axis-meter="${row.action}"]`
        );
        if (!meter) continue;
        const b = this.inputManager.profile.axes[row.action];
        const val = b ? this.inputManager.evalAxisBinding(row.action, b, pads) : null;
        if (val === null) {
          meter.style.width = '0%';
        } else if (row.action === 'steer') {
          meter.style.width = `${Math.round(((val + 1) * 0.5) * 100)}%`;
        } else {
          meter.style.width = `${Math.round(val * 100)}%`;
        }
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }
}
