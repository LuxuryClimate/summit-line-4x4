import type { DriverInputState, TransferRange, TransmissionMode } from '../types';

export interface DrivetrainOutput {
  driveTorqueNm: number;
  engineBrakeTorqueNm: number;
  rpm: number;
  gear: number;
  gearLabel: string;
  clutchEngagement: number;
  stalled: boolean;
  stallReason: '' | 'clutch_lug' | 'rollover' | 'flooded' | 'out_of_fuel';
  starterCranking: boolean;
  effectiveThrottle: number;
  effectiveBrake: number;
}

const GEAR_RATIOS: Record<number, number> = {
  [-1]: -3.9,
  0: 0,
  1: 4.15,
  2: 2.48,
  3: 1.65,
  4: 1.2,
  5: 0.94,
  6: 0.76,
};

const FINAL_DRIVE = 4.1;
const IDLE_RPM = 780;
const STALL_RPM = 420;
const REDLINE_RPM = 5400;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function engineTorqueCurve(rpm: number): number {
  if (rpm >= REDLINE_RPM) return 0;
  // Torquey 4x4 curve: ~290 Nm at 900 RPM, peak 410 Nm at 2800 RPM, tapering softly near redline
  const norm = clamp((rpm - 600) / 2200, 0, 1);
  const rise = 250 + 160 * Math.sin(norm * Math.PI * 0.5);
  const fall = rpm > 3600 ? 1 - 0.35 * clamp((rpm - 3600) / (REDLINE_RPM - 3600), 0, 1) : 1;
  const revLimiter = rpm > REDLINE_RPM - 250 ? clamp((REDLINE_RPM - rpm) / 250, 0, 1) : 1;
  return rise * fall * revLimiter;
}

export function formatGearLabel(gear: number): string {
  if (gear === -1) return 'R';
  if (gear === 0) return 'N';
  return String(gear);
}

export class DrivetrainController {
  mode: TransmissionMode = 'auto';
  range: TransferRange = '4H';
  gear = 1;
  rpm = IDLE_RPM;
  stalled = false;
  stallReason: '' | 'clutch_lug' | 'rollover' | 'flooded' | 'out_of_fuel' = '';
  clutchEngagement = 1;
  starterCranking = false;
  maxWaterDepthM = 1.05;
  lowRangeRatio = 2.72;
  fuelLiters = 45;
  fuelCapacityLiters = 45;
  engineTorqueMul = 1.0;
  snorkelDamaged = false;

  private reverseHoldTimer = 0;
  private forwardHoldTimer = 0;
  private shiftCooldown = 0;
  private starterHoldTimer = 0;
  private floodTimer = 0;
  private lugTimer = 0;

  setMode(mode: TransmissionMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (mode === 'auto' && this.gear === 0) {
      this.gear = 1;
    }
    if (this.stalled && this.stallReason === 'clutch_lug') {
      this.forceRestart();
    }
    this.lugTimer = 0;
  }

  /**
   * Handles discrete per-render-frame shift events once (never inside physics sub-steps).
   */
  handleShiftInput(input: DriverInputState): { modeChanged?: TransmissionMode; shifted?: boolean } {
    const hasManualShift =
      input.shiftUpPressed || input.shiftDownPressed || input.directGearPressed !== null;
    if (!hasManualShift) return {};

    let modeChanged: TransmissionMode | undefined;
    if (this.mode === 'auto') {
      this.setMode('sequential');
      modeChanged = 'sequential';
    }

    const prevGear = this.gear;
    if (this.mode === 'sequential' || (this.mode === 'h_pattern' && input.hPatternGear === null)) {
      if (input.directGearPressed !== null) {
        this.gear = clamp(input.directGearPressed, -1, 6);
      } else if (input.shiftUpPressed && this.gear < 6) {
        this.gear++;
      } else if (input.shiftDownPressed && this.gear > -1) {
        this.gear--;
      }
    }

    return {
      modeChanged,
      shifted: this.gear !== prevGear,
    };
  }

  cycleRange(): TransferRange {
    if (this.range === '2H') this.range = '4H';
    else if (this.range === '4H') this.range = '4L';
    else this.range = '2H';
    return this.range;
  }

  forceRestart(): void {
    if (this.fuelLiters <= 0) {
      this.fuelLiters = Math.max(8, this.fuelCapacityLiters * 0.35);
    }
    this.stalled = false;
    this.stallReason = '';
    this.rpm = 950;
    this.floodTimer = 0;
    this.lugTimer = 0;
    this.starterHoldTimer = 0;
    this.starterCranking = false;
  }

  setFuelTank(capacityLiters: number, refill = false): void {
    this.fuelCapacityLiters = capacityLiters;
    if (refill || this.fuelLiters > capacityLiters) {
      this.fuelLiters = capacityLiters;
    }
  }

  refuel(liters: number): void {
    this.fuelLiters = clamp(this.fuelLiters + liters, 0, this.fuelCapacityLiters);
    if (this.stalled && this.stallReason === 'out_of_fuel' && this.fuelLiters > 0.2) {
      this.forceRestart();
    }
  }

  step(
    dt: number,
    input: DriverInputState,
    avgDrivenWheelRadSec: number,
    forwardSpeedMs: number,
    tiltDeg: number,
    waterDepthM: number
  ): DrivetrainOutput {
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);

    // Hazard checks: Rollover (> 84 deg), Deep Water Flood & Out-of-Fuel
    const isRolledOver = tiltDeg > 84;
    const effWaterLimit = this.snorkelDamaged ? Math.min(this.maxWaterDepthM, 0.95) : this.maxWaterDepthM;
    if (waterDepthM > effWaterLimit) {
      this.floodTimer += dt;
    } else {
      this.floodTimer = Math.max(0, this.floodTimer - dt * 1.5);
    }
    const isFlooded = this.floodTimer > 1.5;

    if (!this.stalled) {
      const burnRate =
        0.002 +
        Math.max(input.throttle, input.brake > 0.1 && this.gear === -1 ? input.brake : 0) *
          0.022 *
          (this.range === '4L' ? 1.45 : 1.0);
      this.fuelLiters = Math.max(0, this.fuelLiters - burnRate * dt);
      if (this.fuelLiters <= 0) {
        this.stalled = true;
        this.stallReason = 'out_of_fuel';
      } else if (isRolledOver) {
        this.stalled = true;
        this.stallReason = 'rollover';
      } else if (isFlooded) {
        this.stalled = true;
        this.stallReason = 'flooded';
      }
    }

    // Starter ignition handling when stalled
    this.starterCranking = false;
    if (this.stalled) {
      const canCrank =
        input.starterHeld &&
        this.fuelLiters > 0.1 &&
        tiltDeg < 75 &&
        waterDepthM < effWaterLimit &&
        (this.mode !== 'h_pattern' || this.gear === 0 || input.clutch > 0.55);

      if (canCrank) {
        this.starterCranking = true;
        this.starterHoldTimer += dt;
        this.rpm = 260 + Math.sin(performance.now() * 0.03) * 40;
        if (this.starterHoldTimer >= 0.45) {
          this.forceRestart();
        }
      } else {
        this.starterHoldTimer = 0;
        this.rpm = Math.max(0, this.rpm - 900 * dt);
      }

      return {
        driveTorqueNm: 0,
        engineBrakeTorqueNm: 0,
        rpm: this.rpm,
        gear: this.gear,
        gearLabel: formatGearLabel(this.gear),
        clutchEngagement: 0,
        stalled: true,
        stallReason: this.stallReason,
        starterCranking: this.starterCranking,
        effectiveThrottle: 0,
        effectiveBrake: input.brake,
      };
    }

    // --- Gear Selection & Throttle/Brake Interpretation ---
    let effectiveThrottle = input.throttle;
    let effectiveBrake = input.brake;

    if (this.mode === 'auto') {
      // Intuitive WASD / gamepad Auto shifting between Forward (1..6) and Reverse (-1)
      if (this.gear >= 0) {
        if (forwardSpeedMs < 0.45 && input.brake > 0.12 && input.throttle < 0.05) {
          this.reverseHoldTimer += dt;
          if (this.reverseHoldTimer > 0.22) {
            this.gear = -1;
            this.reverseHoldTimer = 0;
          }
        } else {
          this.reverseHoldTimer = 0;
        }
      }

      if (this.gear === -1) {
        // In Reverse, holding S/Brake drives backward, holding W/Throttle brakes then returns to 1st
        effectiveThrottle = input.brake;
        effectiveBrake = input.throttle;
        if (forwardSpeedMs > -0.45 && input.throttle > 0.12 && input.brake < 0.05) {
          this.forwardHoldTimer += dt;
          if (this.forwardHoldTimer > 0.22) {
            this.gear = 1;
            this.forwardHoldTimer = 0;
            effectiveThrottle = input.throttle;
            effectiveBrake = 0;
          }
        } else {
          this.forwardHoldTimer = 0;
        }
      } else {
        if (this.gear === 0) this.gear = 1;
        const maxAutoGear = this.range === '4L' ? 3 : 6;
        const upshiftRpm = 3200 + effectiveThrottle * 950;
        const downshiftRpm = 1650;

        if (this.shiftCooldown <= 0) {
          if (this.rpm > upshiftRpm && this.gear < maxAutoGear && effectiveThrottle > 0.2) {
            this.gear++;
            this.shiftCooldown = 0.45;
          } else if (this.rpm < downshiftRpm && this.gear > 1) {
            this.gear--;
            this.shiftCooldown = 0.35;
          }
        }
      }
    } else if (this.mode === 'h_pattern') {
      // Physical H-pattern gate polling (only when a physical USB shifter is connected)
      if (input.hPatternGear !== null) {
        this.gear = clamp(input.hPatternGear, -1, 6);
      }
    }

    // --- Clutch Engagement ---
    if (this.mode === 'h_pattern') {
      const physicalEngage = smoothstep(0.12, 0.88, 1 - input.clutch);
      if (!input.hasConnectedClutchAxis && input.clutch < 0.05) {
        // Keyboard testing in H-pattern without physical pedals: prevent instant lug stall on launch
        const autoLaunchSlip =
          effectiveThrottle > 0.08 ? Math.max(0.35, smoothstep(750, 1080, this.rpm)) : 1;
        this.clutchEngagement = this.gear === 0 ? 0 : Math.min(physicalEngage, autoLaunchSlip);
      } else {
        this.clutchEngagement = this.gear === 0 ? 0 : physicalEngage;
      }
    } else if (this.mode === 'sequential') {
      const physicalEngage = smoothstep(0.12, 0.88, 1 - input.clutch);
      const autoSlip = input.clutch < 0.05 ? smoothstep(780, 1220, this.rpm) : 1;
      this.clutchEngagement =
        this.gear === 0 ? 0 : Math.min(physicalEngage, effectiveThrottle > 0.04 ? Math.max(autoSlip, 0.35) : autoSlip);
    } else {
      // Auto torque converter / centrifugal clutch
      this.clutchEngagement =
        this.gear === 0
          ? 0
          : effectiveThrottle > 0.04
            ? smoothstep(720, 1280, this.rpm)
            : smoothstep(820, 1380, Math.max(this.rpm, Math.abs(forwardSpeedMs) * 420));
    }

    const rangeMul = this.range === '4L' ? this.lowRangeRatio : 1.0;
    const gearRatio = GEAR_RATIOS[this.gear] ?? 0;
    const totalRatio = gearRatio * FINAL_DRIVE * rangeMul;

    // Reflected wheel speed at flywheel
    const wheelRpm = (avgDrivenWheelRadSec * totalRatio * 60) / (Math.PI * 2);

    // Free engine acceleration vs wheel-coupled RPM
    const targetFreeRpm = IDLE_RPM + effectiveThrottle * (REDLINE_RPM - IDLE_RPM);
    let nextRpm = this.rpm + (targetFreeRpm - this.rpm) * clamp(dt * (effectiveThrottle > 0.1 ? 6.5 : 3.2), 0, 1);

    if (this.gear !== 0 && this.clutchEngagement > 0.05) {
      const coupleBlend = clamp(this.clutchEngagement * dt * 11.0, 0, 0.85);
      // Blend engine speed toward reflected wheel speed
      const coupledTarget = Math.max(0, wheelRpm);
      nextRpm = nextRpm * (1 - coupleBlend) + coupledTarget * coupleBlend;

      // Torque-converter/slip allowance when pressing throttle at low speed
      if (effectiveThrottle > 0.1 && this.mode !== 'h_pattern') {
        nextRpm = Math.max(nextRpm, IDLE_RPM + effectiveThrottle * 1150);
      }
    }

    this.rpm = clamp(nextRpm, 200, REDLINE_RPM);

    // Clutch-lug stall strictly in H-pattern mode with a physical clutch axis (or manual clutch held)
    if (
      this.mode === 'h_pattern' &&
      input.hasConnectedClutchAxis &&
      this.gear !== 0 &&
      this.clutchEngagement > 0.38 &&
      this.rpm < STALL_RPM &&
      effectiveThrottle < 0.35
    ) {
      this.lugTimer += dt;
      if (this.lugTimer > 0.32) {
        this.stalled = true;
        this.stallReason = 'clutch_lug';
        this.rpm = 0;
      }
    } else {
      this.lugTimer = 0;
    }

    // Output wheel drive torque
    let driveTorqueNm = 0;
    let engineBrakeTorqueNm = 0;
    if (this.gear !== 0 && this.clutchEngagement > 0.02) {
      const baseEngineTorque = engineTorqueCurve(this.rpm) * this.engineTorqueMul * effectiveThrottle;
      driveTorqueNm = baseEngineTorque * totalRatio * this.clutchEngagement;

      // Realistic engine braking when off-throttle in low gear (especially 4L + 1st)
      if (effectiveThrottle < 0.06) {
        const compressionDragNm = 42 + 0.012 * Math.max(0, this.rpm - IDLE_RPM);
        engineBrakeTorqueNm = compressionDragNm * Math.abs(totalRatio) * this.clutchEngagement;
      }
    }

    return {
      driveTorqueNm,
      engineBrakeTorqueNm,
      rpm: this.rpm,
      gear: this.gear,
      gearLabel: formatGearLabel(this.gear),
      clutchEngagement: this.clutchEngagement,
      stalled: this.stalled,
      stallReason: this.stallReason,
      starterCranking: false,
      effectiveThrottle,
      effectiveBrake,
    };
  }
}
