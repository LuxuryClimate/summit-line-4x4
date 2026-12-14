import type { ProvingZoneId, SpecialistRigId, TimeOfDayPreset, VehicleTelemetry } from '../types';
import { SURFACES } from '../physics/surfaces';
import type { RoomStatusState } from '../net/multiplayerRoom';
import type { WinchHudStatus } from '../physics/coopWinch';
import type { LoadoutSlotState } from '../physics/breakawaySystem';
import type { TrialHudSnapshot } from '../world/trialManager';

export interface HudCallbacks {
  onOpenCalibration: () => void;
  onOpenGarage: () => void;
  onOpenTrialSetup: () => void;
  onAbandonTrial: () => void;
  onSelectLoadoutSlot: (index: number) => void;
  onUseActiveLoadout: () => void;
  onCycleCamera: () => void;
  onToggleFoot: () => void;
  onToggleDrone: () => void;
  onResetVehicle: () => void;
  onToggleMute: () => boolean;
  onRigChange: (rigId: SpecialistRigId) => void;
  onTeleportZone: (zone: ProvingZoneId) => void;
  onCycleRange: () => void;
  onToggleFrontDiff: () => void;
  onToggleRearDiff: () => void;
  onCycleTransmissionMode: () => void;
  onTimeOfDayChange: (preset: TimeOfDayPreset) => void;
  onPaintChange: (hex: number) => void;
  onToggleQuality: () => boolean;
  onCallsignChange: (name: string) => void;
  onHostRoom: () => void;
  onJoinRoom: (code: string) => void;
  onCopyInvite: () => void;
  onLeaveRoom: () => void;
  onSendChat: (text: string) => void;
}

const CAMERA_LABELS: Record<string, string> = {
  chase: 'Chase Orbit',
  cockpit: '1st-Person Cockpit',
  hood: 'Hood Spotter',
  fender_left: 'Left Fender Tire',
  fender_right: 'Right Fender Tire',
  drone: 'Recon Drone',
};

export class HudController {
  private readonly zoneLabelEl = document.getElementById('hud-zone-label')!;
  private readonly surfaceBadgeEl = document.getElementById('hud-surface-badge')!;
  private readonly camBtnEl = document.getElementById('btn-cycle-cam')!;
  private readonly footBtnEl = document.getElementById('btn-toggle-foot')!;
  private readonly droneBtnEl = document.getElementById('btn-toggle-drone')!;
  private readonly txBadgeEl = document.getElementById('hud-tx-mode')!;
  private readonly muteBtnEl = document.getElementById('btn-mute')!;
  private readonly rigSelectEl = document.getElementById('select-rig') as HTMLSelectElement;
  private readonly teleportSelectEl = document.getElementById('select-teleport') as HTMLSelectElement;
  private readonly timeSelectEl = document.getElementById('select-time') as HTMLSelectElement;
  private readonly paintSelectEl = document.getElementById('select-paint') as HTMLSelectElement;
  private readonly qualityBtnEl = document.getElementById('btn-quality')!;
  private readonly fpsBadgeEl = document.getElementById('hud-fps')!;

  private readonly rangeEl = document.getElementById('hud-range')!;
  private readonly fLockEl = document.getElementById('hud-flock')!;
  private readonly rLockEl = document.getElementById('hud-rlock')!;
  private readonly pitchEl = document.getElementById('hud-pitch')!;
  private readonly rollEl = document.getElementById('hud-roll')!;
  private readonly fuelValEl = document.getElementById('hud-fuel-val')!;
  private readonly fuelFillEl = document.getElementById('hud-fuel-fill')!;
  private readonly damageBadgeEl = document.getElementById('hud-damage-badge')!;
  private readonly garageBtnEl = document.getElementById('btn-open-garage')!;
  private readonly trialSetupBtnEl = document.getElementById('btn-open-trial')!;
  private readonly abandonTrialBtnEl = document.getElementById('btn-abandon-trial')!;
  private readonly trialPillEl = document.getElementById('trial-status-pill')!;
  private readonly loadoutBarEl = document.getElementById('hud-loadout-bar')!;

  private readonly rpmBarEl = document.getElementById('hud-rpm-fill')!;
  private readonly rpmValEl = document.getElementById('hud-rpm-val')!;
  private readonly gearEl = document.getElementById('hud-gear')!;
  private readonly speedEl = document.getElementById('hud-speed')!;
  private readonly speedMphEl = document.getElementById('hud-speed-mph')!;
  private readonly throttleBarEl = document.getElementById('pedal-throttle-fill')!;
  private readonly brakeBarEl = document.getElementById('pedal-brake-fill')!;
  private readonly clutchBarEl = document.getElementById('pedal-clutch-fill')!;

  private readonly stallBannerEl = document.getElementById('stall-banner')!;
  private readonly stallReasonEl = document.getElementById('stall-reason-text')!;
  private readonly droneHudEl = document.getElementById('drone-reticle')!;
  private readonly droneSignalEl = document.getElementById('drone-signal-val')!;

  private readonly mpStatusPillEl = document.getElementById('mp-status-pill')!;
  private readonly mpCountBadgeEl = document.getElementById('mp-count-badge')!;
  private readonly mpCallsignInput = document.getElementById('mp-callsign') as HTMLInputElement;
  private readonly mpHostBtn = document.getElementById('mp-host-btn')!;
  private readonly mpCopyBtn = document.getElementById('mp-copy-btn')!;
  private readonly mpLeaveBtn = document.getElementById('mp-leave-btn')!;
  private readonly mpCodeInput = document.getElementById('mp-code-input') as HTMLInputElement;
  private readonly mpDetailEl = document.getElementById('mp-detail')!;
  private readonly mpChatLogEl = document.getElementById('mp-chat-log')!;
  private readonly mpChatInput = document.getElementById('mp-chat-input') as HTMLInputElement;

  private readonly winchStripEl = document.getElementById('hud-winch-strip')!;
  private readonly winchStatusTextEl = document.getElementById('winch-status-text')!;
  private readonly winchTensionFillEl = document.getElementById('winch-tension-fill')!;
  private readonly footActionBannerEl = document.getElementById('foot-action-banner')!;
  private readonly footActionTextEl = document.getElementById('foot-action-text')!;

  constructor(callbacks: HudCallbacks) {
    document.getElementById('btn-open-calibration')!.addEventListener('click', () => {
      callbacks.onOpenCalibration();
    });
    this.garageBtnEl.addEventListener('click', () => {
      callbacks.onOpenGarage();
      this.garageBtnEl.blur();
    });
    this.trialSetupBtnEl.addEventListener('click', () => {
      callbacks.onOpenTrialSetup();
      this.trialSetupBtnEl.blur();
    });
    this.abandonTrialBtnEl.addEventListener('click', () => {
      callbacks.onAbandonTrial();
      this.abandonTrialBtnEl.blur();
    });
    this.hudLoadoutClickBind = callbacks;
    this.camBtnEl.addEventListener('click', () => {
      callbacks.onCycleCamera();
      this.camBtnEl.blur();
    });
    this.footBtnEl.addEventListener('click', () => {
      callbacks.onToggleFoot();
      this.footBtnEl.blur();
    });
    this.droneBtnEl.addEventListener('click', () => {
      callbacks.onToggleDrone();
      this.droneBtnEl.blur();
    });
    document.getElementById('btn-reset-pad')!.addEventListener('click', (e) => {
      callbacks.onResetVehicle();
      (e.currentTarget as HTMLElement).blur();
    });
    this.muteBtnEl.addEventListener('click', () => {
      const muted = callbacks.onToggleMute();
      this.muteBtnEl.textContent = muted ? 'Audio: Muted' : 'Audio: On';
      this.muteBtnEl.blur();
    });

    this.rigSelectEl.addEventListener('change', () => {
      callbacks.onRigChange(this.rigSelectEl.value as SpecialistRigId);
      this.rigSelectEl.blur();
    });

    this.teleportSelectEl.addEventListener('change', () => {
      const val = this.teleportSelectEl.value as ProvingZoneId | '';
      if (!val) return;
      callbacks.onTeleportZone(val);
      this.teleportSelectEl.value = '';
      this.teleportSelectEl.blur();
    });

    this.timeSelectEl.addEventListener('change', () => {
      callbacks.onTimeOfDayChange(this.timeSelectEl.value as TimeOfDayPreset);
      this.timeSelectEl.blur();
    });

    this.paintSelectEl.addEventListener('change', () => {
      callbacks.onPaintChange(Number(this.paintSelectEl.value));
      this.paintSelectEl.blur();
    });

    this.qualityBtnEl.addEventListener('click', () => {
      const ultra = callbacks.onToggleQuality();
      this.qualityBtnEl.classList.toggle('active', ultra);
      this.qualityBtnEl.textContent = ultra ? 'PBR: Ultra (AO+Bloom)' : 'PBR: Balanced 60fps';
    });

    this.rangeEl.addEventListener('click', () => callbacks.onCycleRange());
    this.fLockEl.addEventListener('click', () => callbacks.onToggleFrontDiff());
    this.rLockEl.addEventListener('click', () => callbacks.onToggleRearDiff());
    this.txBadgeEl.addEventListener('click', () => callbacks.onCycleTransmissionMode());

    const cheatToggle = document.getElementById('btn-toggle-keys')!;
    const cheatBody = document.getElementById('keys-body')!;
    cheatToggle.addEventListener('click', () => {
      cheatBody.hidden = !cheatBody.hidden;
      cheatToggle.textContent = cheatBody.hidden ? 'Controls (?)' : 'Hide Controls';
    });

    const mpToggle = document.getElementById('mp-toggle-btn')!;
    const mpBody = document.getElementById('mp-body')!;
    mpToggle.addEventListener('click', () => {
      mpBody.hidden = !mpBody.hidden;
      mpToggle.textContent = mpBody.hidden ? 'Squad ▸' : 'Squad ▾';
    });

    this.mpCallsignInput.addEventListener('change', () => {
      callbacks.onCallsignChange(this.mpCallsignInput.value);
      this.mpCallsignInput.blur();
    });
    this.mpHostBtn.addEventListener('click', () => callbacks.onHostRoom());
    this.mpCopyBtn.addEventListener('click', () => callbacks.onCopyInvite());
    this.mpLeaveBtn.addEventListener('click', () => callbacks.onLeaveRoom());
    document.getElementById('mp-join-btn')!.addEventListener('click', () => {
      callbacks.onJoinRoom(this.mpCodeInput.value);
      this.mpCodeInput.blur();
    });
    this.mpCodeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        callbacks.onJoinRoom(this.mpCodeInput.value);
        this.mpCodeInput.blur();
      }
    });
    document.getElementById('mp-chat-form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.mpChatInput.value.trim()) return;
      callbacks.onSendChat(this.mpChatInput.value);
      this.mpChatInput.value = '';
      this.mpChatInput.blur();
    });
  }

  setCallsignValue(name: string): void {
    this.mpCallsignInput.value = name;
  }

  updateMultiplayerStatus(
    state: RoomStatusState,
    roomCode: string,
    detail: string,
    playerCount: number
  ): void {
    this.mpStatusPillEl.dataset.state = state;
    const pillLabels: Record<RoomStatusState, string> = {
      solo: 'Solo',
      connecting: 'Connecting',
      hosting: `Host ${roomCode}`,
      joined: `Room ${roomCode}`,
      error: 'Net Notice',
    };
    this.mpStatusPillEl.textContent = pillLabels[state];
    this.mpCountBadgeEl.textContent = `${playerCount} ${playerCount === 1 ? 'Player' : 'Players'}`;
    this.mpDetailEl.textContent = detail;
    const active = state === 'hosting' || state === 'joined' || state === 'connecting';
    this.mpCopyBtn.hidden = !roomCode;
    this.mpLeaveBtn.hidden = !active;
    if (roomCode && document.activeElement !== this.mpCodeInput) {
      this.mpCodeInput.value = roomCode;
    }
  }

  appendChat(sender: string, text: string): void {
    const line = document.createElement('div');
    line.className = 'mp-chat-line';
    const strong = document.createElement('strong');
    strong.textContent = `${sender}: `;
    line.appendChild(strong);
    line.appendChild(document.createTextNode(text));
    this.mpChatLogEl.appendChild(line);
    while (this.mpChatLogEl.children.length > 24) {
      this.mpChatLogEl.firstChild?.remove();
    }
    this.mpChatLogEl.scrollTop = this.mpChatLogEl.scrollHeight;
  }

  flashCopySuccess(): void {
    this.mpCopyBtn.textContent = 'Copied!';
    window.setTimeout(() => {
      this.mpCopyBtn.textContent = 'Copy Link';
    }, 1600);
  }

  updateWinchStatus(w: WinchHudStatus): void {
    if (!w.attached && !w.canAttachLabel) {
      this.winchStripEl.hidden = true;
      return;
    }
    this.winchStripEl.hidden = false;
    if (w.attached) {
      const actionHint = w.reeling
        ? 'REELING'
        : w.slacking
          ? 'SLACKING'
          : '[V] Reel/Flip · [B] Slack · [G] Release';
      this.winchStatusTextEl.textContent = `WINCH -> ${w.targetLabel} (${w.distanceM.toFixed(1)}m) · ${actionHint}`;
      this.winchTensionFillEl.style.width = `${w.tensionPct}%`;
    } else {
      this.winchStatusTextEl.textContent = `[G] Hook Winch -> ${w.canAttachLabel}`;
      this.winchTensionFillEl.style.width = '0%';
    }
  }

  private readonly hudLoadoutClickBind: HudCallbacks;

  updateGarageCash(cash: number): void {
    this.garageBtnEl.textContent = `Garage ($${cash.toLocaleString()})`;
  }

  updateTrialHud(snap: TrialHudSnapshot): void {
    const running = snap.state === 'running';
    this.trialPillEl.hidden = !running;
    this.abandonTrialBtnEl.hidden = !running;
    if (running) {
      this.trialPillEl.textContent = `ONE-SHOT · CP ${snap.checkpointIndex}/${snap.totalCheckpoints} · ${snap.nextWaypointLabel} (${Math.round(snap.distanceM)}m)`;
    }
  }

  updateLoadoutBar(slots: LoadoutSlotState[], activeIdx: number): void {
    this.loadoutBarEl.innerHTML = '';
    slots.forEach((slot, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `loadout-slot-btn ${idx === activeIdx ? 'active' : ''} ${slot.dropped ? 'dropped' : ''} ${slot.remaining <= 0 ? 'empty' : ''}`;
      btn.textContent = slot.dropped
        ? `${slot.shortTag} [DROPPED]`
        : `${idx === activeIdx ? '[U] ' : ''}${slot.shortTag} (${slot.remaining})`;
      btn.title = `${slot.name} — Click to select / use`;
      btn.addEventListener('click', () => {
        if (idx === activeIdx) {
          this.hudLoadoutClickBind.onUseActiveLoadout();
        } else {
          this.hudLoadoutClickBind.onSelectLoadoutSlot(idx);
        }
        btn.blur();
      });
      this.loadoutBarEl.appendChild(btn);
    });
  }

  updateFootPrompt(text: string): void {
    if (!text) {
      this.footActionBannerEl.hidden = true;
      return;
    }
    this.footActionBannerEl.hidden = false;
    this.footActionTextEl.textContent = text;
  }

  setRigSelectValue(rigId: SpecialistRigId): void {
    this.rigSelectEl.value = rigId;
  }

  update(
    t: VehicleTelemetry,
    zoneName: string,
    pedals: { throttle: number; brake: number; clutch: number }
  ): void {
    this.zoneLabelEl.textContent = zoneName;
    this.surfaceBadgeEl.textContent = SURFACES[t.activeSurface].label;

    this.camBtnEl.textContent = `Cam: ${CAMERA_LABELS[t.cameraMode] ?? t.cameraMode}`;
    this.footBtnEl.classList.toggle('active', t.onFoot);
    this.footBtnEl.textContent = t.onFoot ? 'Enter Rig (Enter)' : 'Exit Rig (Enter)';
    this.droneBtnEl.classList.toggle('active', t.droneActive);
    this.droneBtnEl.textContent = t.droneActive ? 'Exit Drone (Tab)' : 'Spotter Drone (Tab)';

    const modeNames: Record<string, string> = {
      auto: 'AUTO',
      sequential: 'SEQ',
      h_pattern: 'H-PAT + CLUTCH',
    };
    this.txBadgeEl.textContent = modeNames[t.transmissionMode] ?? t.transmissionMode;

    // 4x4 Chassis Schematic & Inclinometer
    this.rangeEl.textContent = t.range;
    this.rangeEl.dataset.range = t.range;
    this.fLockEl.classList.toggle('locked', t.frontDiffLocked);
    this.rLockEl.classList.toggle('locked', t.rearDiffLocked);
    this.pitchEl.textContent = `${t.pitchDeg >= 0 ? '+' : ''}${Math.round(t.pitchDeg)}°`;
    this.rollEl.textContent = `${t.rollDeg >= 0 ? '+' : ''}${Math.round(t.rollDeg)}°`;
    const fuelPct = Math.max(0, Math.min(100, (t.fuelLiters / Math.max(1, t.fuelCapacityLiters)) * 100));
    this.fuelValEl.textContent = `FUEL ${t.fuelLiters.toFixed(1)} / ${t.fuelCapacityLiters} L`;
    this.fuelFillEl.style.width = `${fuelPct.toFixed(1)}%`;

    if (t.brokenParts.length > 0) {
      this.damageBadgeEl.hidden = false;
      this.damageBadgeEl.textContent = `DAMAGED: ${t.brokenParts.map((p) => p.replace('_', ' ').toUpperCase()).join(', ')}`;
    } else {
      this.damageBadgeEl.hidden = true;
    }

    for (const w of t.wheels) {
      const wheelEl = document.getElementById(`schem-${w.id}`);
      const fillEl = document.getElementById(`schem-comp-${w.id}`);
      if (wheelEl) {
        wheelEl.classList.toggle('airborne', !w.grounded);
        if (w.id === 'FL' || w.id === 'FR') {
          const deg = Math.round((-w.steerAngleRad * 180) / Math.PI);
          wheelEl.style.transform = `rotate(${deg}deg)`;
        }
        const col = SURFACES[w.surface].colorHex.toString(16).padStart(6, '0');
        wheelEl.style.borderColor = w.grounded ? `#${col}` : '#ef4444';
      }
      if (fillEl) {
        fillEl.style.height = `${Math.round(w.compressionRatio * 100)}%`;
      }
    }

    // Tachometer, Gear & Pedals
    const rpmPct = Math.min(100, (t.rpm / 5600) * 100);
    this.rpmBarEl.style.width = `${rpmPct.toFixed(1)}%`;
    this.rpmBarEl.classList.toggle('redline', rpmPct > 84);
    this.rpmValEl.textContent = `${Math.round(t.rpm)} RPM`;

    this.gearEl.textContent = t.stalled ? '!' : t.gearLabel;
    this.gearEl.classList.toggle('stalled', t.stalled);
    this.speedEl.textContent = String(Math.round(t.speedKmh));
    this.speedMphEl.textContent = `${Math.round(t.speedMph)} mph`;

    this.throttleBarEl.style.height = `${Math.round(pedals.throttle * 100)}%`;
    this.brakeBarEl.style.height = `${Math.round(pedals.brake * 100)}%`;
    this.clutchBarEl.style.height = `${Math.round(pedals.clutch * 100)}%`;

    // Stall banner
    this.stallBannerEl.hidden = !t.stalled;
    if (t.stalled) {
      const reasonMap = {
        clutch_lug: 'ENGINE LUGGED — Hold Clutch [Z] or Neutral + Hold [E] Starter',
        rollover: 'VEHICLE ROLLED OVER — Friend Flip [V], Air Jack [U], or Reset/End Trial',
        flooded: 'ENGINE FLOODED IN DEEP WATER — Press [Backspace] to Recover',
        out_of_fuel: 'OUT OF FUEL — Use [U] Extra Fuel Jerry Can or End Trial',
        '': 'ENGINE STALLED — Hold [E] Starter to Crank',
      };
      this.stallReasonEl.textContent = reasonMap[t.stallReason];
    }

    // Drone overlay
    this.droneHudEl.hidden = !t.droneActive;
    if (t.droneActive) {
      this.droneSignalEl.textContent = `SIGNAL ${t.droneSignalPct}% · [F] or Click to Drop 3D Ping`;
    }
  }

  updatePerfStats(fps: number, drawCalls: number, triangles: number): void {
    this.fpsBadgeEl.textContent = `${Math.round(fps)} FPS`;
    this.fpsBadgeEl.dataset.calls = String(drawCalls);
    this.fpsBadgeEl.dataset.tris = String(triangles);
  }
}
