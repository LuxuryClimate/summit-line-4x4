import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type {
  BreakawayPartId,
  CameraMode,
  DriverInputState,
  ProvingZoneId,
  SpecialistRigId,
  SurfaceType,
  TireCompoundId,
  TransferRange,
  TransmissionMode,
  VehicleTelemetry,
  WheelId,
  WheelTelemetry,
} from '../types';
import { DrivetrainController } from './drivetrain';
import { getSurfaceParams } from './surfaces';
import { SPECIALIST_RIGS } from '../vehicles/specialistRigs';
import type { EquippedUpgradeStats } from '../garage/garageStore';
import { WATER_LEVEL_Y, classifySurface } from '../world/provingGrounds';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

interface WheelConfig {
  id: WheelId;
  localMount: THREE.Vector3;
  isFront: boolean;
  isLeft: boolean;
}

const WHEEL_CONFIGS: WheelConfig[] = [
  { id: 'FL', localMount: new THREE.Vector3(-0.88, -0.06, -1.32), isFront: true, isLeft: true },
  { id: 'FR', localMount: new THREE.Vector3(0.88, -0.06, -1.32), isFront: true, isLeft: false },
  { id: 'RL', localMount: new THREE.Vector3(-0.88, -0.06, 1.32), isFront: false, isLeft: true },
  { id: 'RR', localMount: new THREE.Vector3(0.88, -0.06, 1.32), isFront: false, isLeft: false },
];

export const WHEEL_RADIUS = 0.42;
export const SUSPENSION_REST_LEN = 0.52;
export const SUSPENSION_MAX_COMP = 0.32;
const MAX_STEER_RAD = (34 * Math.PI) / 180;
const SPRING_STIFFNESS = 36500;
const DAMPER_COMP = 4200;
const DAMPER_REBOUND = 5200;
const ANTI_ROLL_STIFFNESS = 4200;

interface InternalWheelState {
  config: WheelConfig;
  grounded: boolean;
  compression: number;
  compressionRatio: number;
  normalLoadN: number;
  surface: SurfaceType;
  sinkageMeters: number;
  steerAngleRad: number;
  spinAngleRad: number;
  angularVel: number;
  slipRatio: number;
  worldContactPos: THREE.Vector3;
  worldHubPos: THREE.Vector3;
  hitNormal: THREE.Vector3;
}

export class Vehicle4x4 {
  readonly chassisBody: RAPIER.RigidBody;
  readonly drivetrain = new DrivetrainController();

  frontDiffLocked = false;
  rearDiffLocked = false;
  handbrake = false;
  headlightsOn = true;
  wipersOn = false;
  cameraMode: CameraMode = 'chase';
  droneActive = false;
  droneSignalPct = 100;
  rigId: SpecialistRigId = 'driller';
  onFoot = false;
  tireCompound: TireCompoundId = 'all_terrain';
  brokenParts: BreakawayPartId[] = [];
  damagePct = 0;
  tractionBoardBoostSec = 0;

  private readonly world: RAPIER.World;
  private readonly wheels: InternalWheelState[];
  private currentSteerSmoothed = 0;
  private lastPosition = new THREE.Vector3();
  private lastQuaternion = new THREE.Quaternion();
  private lastWaterDepthM = 0;
  private lastPitchDeg = 0;
  private lastRollDeg = 0;
  private lastHeadingDeg = 0;
  private lastSpeedMs = 0;
  private lastDrivetrainOut = {
    driveTorqueNm: 0,
    engineBrakeTorqueNm: 0,
    rpm: 780,
    gear: 1,
    gearLabel: '1',
    clutchEngagement: 1,
    stalled: false,
    stallReason: '' as '' | 'clutch_lug' | 'rollover' | 'flooded' | 'out_of_fuel',
    starterCranking: false,
    effectiveThrottle: 0,
    effectiveBrake: 0,
  };

  // Scratch vectors to avoid per-step GC churn
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpDown = new THREE.Vector3();
  private readonly tmpMountWorld = new THREE.Vector3();
  private readonly tmpWheelFwd = new THREE.Vector3();
  private readonly tmpWheelRight = new THREE.Vector3();

  constructor(world: RAPIER.World, spawnPos: { x: number; y: number; z: number; yawRad?: number }) {
    this.world = world;

    const q = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      spawnPos.yawRad ?? 0
    );

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawnPos.x, spawnPos.y, spawnPos.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.14)
      .setAngularDamping(0.48)
      .setCcdEnabled(true);

    this.chassisBody = world.createRigidBody(bodyDesc);

    // Upper body collider (~1100 kg)
    const upperCol = RAPIER.ColliderDesc.cuboid(0.86, 0.34, 1.82)
      .setTranslation(0, 0.22, 0)
      .setDensity(185)
      .setFriction(0.55)
      .setRestitution(0.02);
    world.createCollider(upperCol, this.chassisBody);

    // Lower heavy frame / drivetrain ballast (~750 kg) for stable off-road CoM
    const lowerCol = RAPIER.ColliderDesc.cuboid(0.56, 0.13, 1.28)
      .setTranslation(0, -0.22, 0)
      .setDensity(650)
      .setFriction(0.65)
      .setRestitution(0.0);
    world.createCollider(lowerCol, this.chassisBody);

    this.wheels = WHEEL_CONFIGS.map((config) => ({
      config,
      grounded: false,
      compression: 0,
      compressionRatio: 0,
      normalLoadN: 0,
      surface: 'hardpack',
      sinkageMeters: 0,
      steerAngleRad: 0,
      spinAngleRad: 0,
      angularVel: 0,
      slipRatio: 0,
      worldContactPos: new THREE.Vector3(spawnPos.x, spawnPos.y - 0.8, spawnPos.z),
      worldHubPos: new THREE.Vector3(spawnPos.x, spawnPos.y - 0.38, spawnPos.z),
      hitNormal: new THREE.Vector3(0, 1, 0),
    }));

    this.syncPoseCache();
    this.setSpecialistRig(this.rigId);
  }

  setSpecialistRig(rigId: SpecialistRigId): void {
    this.rigId = rigId;
    const spec = SPECIALIST_RIGS[rigId];
    this.drivetrain.lowRangeRatio = spec.lowRangeRatio;
    this.drivetrain.maxWaterDepthM = spec.maxWaterDepthM;
  }

  applyEquippedUpgrades(stats: EquippedUpgradeStats, refillFuel = false): void {
    this.tireCompound = stats.tireCompound;
    this.drivetrain.engineTorqueMul = stats.engineTorqueMul;
    this.drivetrain.setFuelTank(stats.fuelCapacityLiters, refillFuel);
  }

  setBreakawayDamage(broken: BreakawayPartId[], damagePct: number): void {
    this.brokenParts = [...broken];
    this.damagePct = damagePct;
    this.drivetrain.snorkelDamaged = broken.includes('snorkel');
  }

  teleport(pose: { x: number; y: number; z: number; yawRad: number }, resetEngine = true): void {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), pose.yawRad);
    this.chassisBody.setTranslation({ x: pose.x, y: pose.y, z: pose.z }, true);
    this.chassisBody.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) {
      w.angularVel = 0;
      w.slipRatio = 0;
    }
    if (resetEngine) {
      this.drivetrain.forceRestart();
    }
    this.syncPoseCache();
  }

  handleDiscreteToggles(input: DriverInputState): {
    rangeChanged?: TransferRange;
    frontDiffChanged?: boolean;
    rearDiffChanged?: boolean;
    modeChanged?: TransmissionMode;
    shifted?: boolean;
  } {
    const events: {
      rangeChanged?: TransferRange;
      frontDiffChanged?: boolean;
      rearDiffChanged?: boolean;
      modeChanged?: TransmissionMode;
      shifted?: boolean;
    } = {};

    const shiftEv = this.onFoot
      ? this.drivetrain.handleShiftInput({ ...input, directGearPressed: null, shiftUpPressed: false, shiftDownPressed: false })
      : this.drivetrain.handleShiftInput(input);
    if (shiftEv.modeChanged) events.modeChanged = shiftEv.modeChanged;
    if (shiftEv.shifted) events.shifted = true;

    if (input.cycleRangePressed) {
      events.rangeChanged = this.drivetrain.cycleRange();
    }
    if (input.frontDiffPressed) {
      this.frontDiffLocked = !this.frontDiffLocked;
      events.frontDiffChanged = this.frontDiffLocked;
    }
    if (input.rearDiffPressed) {
      this.rearDiffLocked = !this.rearDiffLocked;
      events.rearDiffChanged = this.rearDiffLocked;
    }
    if (input.headlightsPressed) {
      this.headlightsOn = !this.headlightsOn;
    }
    if (input.wipersPressed) {
      this.wipersOn = !this.wipersOn;
    }
    if (input.toggleDronePressed) {
      this.droneActive = !this.droneActive;
      this.cameraMode = this.droneActive ? 'drone' : 'chase';
    } else if (input.cycleCameraPressed) {
      const order: CameraMode[] = ['chase', 'cockpit', 'hood', 'fender_left', 'fender_right'];
      if (this.droneActive) {
        this.droneActive = false;
        this.cameraMode = 'chase';
      } else {
        const idx = order.indexOf(this.cameraMode);
        this.cameraMode = order[(idx + 1) % order.length];
      }
    }

    return events;
  }

  setTransmissionMode(mode: TransmissionMode): void {
    this.drivetrain.setMode(mode);
  }

  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.droneActive = mode === 'drone';
  }

  /**
   * Advances vehicle physics by a single sub-step (recommended 1/120s).
   */
  stepSubstep(subDt: number, input: DriverInputState): void {
    this.syncPoseCache();

    // When Recon Spotter Drone or On-Foot mode is active, lock parking brake and neutralize throttle
    const effectiveInput: DriverInputState =
      this.droneActive || this.onFoot
        ? {
            ...input,
            throttle: 0,
            brake: 0.85,
            handbrake: true,
            steer: 0,
          }
        : input;

    this.handbrake = effectiveInput.handbrake;

    // Smooth steering response (fast enough for countersteer, smooth enough to feel weighty)
    const steerRate = Math.abs(effectiveInput.steer) > 0.05 ? 6.5 : 8.5;
    this.currentSteerSmoothed = lerp(
      this.currentSteerSmoothed,
      clamp(effectiveInput.steer, -1, 1),
      clamp(subDt * steerRate, 0, 1)
    );

    const chassisVel = this.chassisBody.linvel();
    const chassisAngVel = this.chassisBody.angvel();
    const chassisCom = this.chassisBody.worldCom();
    const getPointVel = (pt: { x: number; y: number; z: number }) => {
      const rx = pt.x - chassisCom.x;
      const ry = pt.y - chassisCom.y;
      const rz = pt.z - chassisCom.z;
      return {
        x: chassisVel.x + (chassisAngVel.y * rz - chassisAngVel.z * ry),
        y: chassisVel.y + (chassisAngVel.z * rx - chassisAngVel.x * rz),
        z: chassisVel.z + (chassisAngVel.x * ry - chassisAngVel.y * rx),
      };
    };
    const velVec = new THREE.Vector3(chassisVel.x, chassisVel.y, chassisVel.z);
    const forwardSpeedMs = velVec.dot(this.tmpFwd);
    this.lastSpeedMs = velVec.length();

    // Orientation angles for inclinometer & rollover check
    const tiltCos = clamp(this.tmpUp.y, -1, 1);
    const tiltDeg = (Math.acos(tiltCos) * 180) / Math.PI;
    this.lastPitchDeg = (Math.asin(clamp(this.tmpFwd.y, -1, 1)) * 180) / Math.PI;
    this.lastRollDeg = (Math.asin(clamp(-this.tmpRight.y, -1, 1)) * 180) / Math.PI;
    this.lastHeadingDeg = ((Math.atan2(-this.tmpFwd.x, -this.tmpFwd.z) * 180) / Math.PI + 360) % 360;

    // Water depth at front intake / hood position
    const hoodWorld = new THREE.Vector3(0, 0.25, -1.55)
      .applyQuaternion(this.tmpQuat)
      .add(this.tmpPos);
    const intakeY = hoodWorld.y;
    const isNearWaterBasin = Math.hypot(hoodWorld.x + 56, hoodWorld.z - 38) < 28;
    this.lastWaterDepthM = isNearWaterBasin ? Math.max(0, WATER_LEVEL_Y - intakeY + 0.55) : 0;

    // --- 1. 4-Wheel Raycast Suspension ---
    const maxRayDist = SUSPENSION_REST_LEN + WHEEL_RADIUS;
    for (const w of this.wheels) {
      this.tmpMountWorld
        .copy(w.config.localMount)
        .applyQuaternion(this.tmpQuat)
        .add(this.tmpPos);

      const ray = new RAPIER.Ray(
        { x: this.tmpMountWorld.x, y: this.tmpMountWorld.y, z: this.tmpMountWorld.z },
        { x: this.tmpDown.x, y: this.tmpDown.y, z: this.tmpDown.z }
      );

      const hit = this.world.castRayAndGetNormal(
        ray,
        maxRayDist,
        true,
        undefined,
        undefined,
        undefined,
        this.chassisBody
      );

      if (hit) {
        const hitDist = hit.timeOfImpact;
        const currentLen = clamp(
          hitDist - WHEEL_RADIUS,
          SUSPENSION_REST_LEN - SUSPENSION_MAX_COMP,
          SUSPENSION_REST_LEN
        );
        const compression = SUSPENSION_REST_LEN - currentLen;
        const compressionRatio = clamp(compression / SUSPENSION_MAX_COMP, 0, 1);

        const pVel = getPointVel({
          x: this.tmpMountWorld.x,
          y: this.tmpMountWorld.y,
          z: this.tmpMountWorld.z,
        });
        const compSpeed = pVel.x * this.tmpDown.x + pVel.y * this.tmpDown.y + pVel.z * this.tmpDown.z;

        const bumpStopMul = compressionRatio > 0.78 ? 1 + 2.4 * (compressionRatio - 0.78) : 1;
        const springF = SPRING_STIFFNESS * compression * bumpStopMul;
        const damperF = (compSpeed >= 0 ? DAMPER_COMP : DAMPER_REBOUND) * compSpeed;
        const normalLoad = clamp(springF + damperF, 0, 46000);

        w.grounded = true;
        w.compression = compression;
        w.compressionRatio = compressionRatio;
        w.normalLoadN = normalLoad;
        w.hitNormal.set(hit.normal.x, hit.normal.y, hit.normal.z).normalize();

        w.worldContactPos
          .copy(this.tmpMountWorld)
          .addScaledVector(this.tmpDown, hitDist);
        w.surface = classifySurface(w.worldContactPos.x, w.worldContactPos.z, w.worldContactPos.y);

        const surfParams = getSurfaceParams(w.surface);
        w.sinkageMeters = surfParams.sinkageDepth * clamp(normalLoad / 6500, 0.35, 1.15);

        w.worldHubPos
          .copy(this.tmpMountWorld)
          .addScaledVector(this.tmpDown, currentLen);
      } else {
        w.grounded = false;
        w.compression = 0;
        w.compressionRatio = 0;
        w.normalLoadN = 0;
        w.sinkageMeters = 0;
        w.surface = 'hardpack';
        w.hitNormal.copy(this.tmpUp);
        w.worldHubPos
          .copy(this.tmpMountWorld)
          .addScaledVector(this.tmpDown, SUSPENSION_REST_LEN);
        w.worldContactPos
          .copy(w.worldHubPos)
          .addScaledVector(this.tmpDown, WHEEL_RADIUS);
      }
    }

    // Apply suspension + anti-roll impulses
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const pairIdx = i % 2 === 0 ? i + 1 : i - 1;
      const pair = this.wheels[pairIdx];

      if (!w.grounded) continue;

      const antiRoll = ANTI_ROLL_STIFFNESS * (w.compressionRatio - pair.compressionRatio);
      const finalNormalF = clamp(w.normalLoadN + antiRoll, 0, 48000);

      // Blend chassisUp and surface normal so steep climbs push cleanly without jitter
      const pushDir = this.tmpUp.clone().lerp(w.hitNormal, 0.52).normalize();
      const mountWorld = this.tmpMountWorld
        .copy(w.config.localMount)
        .applyQuaternion(this.tmpQuat)
        .add(this.tmpPos);

      this.chassisBody.applyImpulseAtPoint(
        {
          x: pushDir.x * finalNormalF * subDt,
          y: pushDir.y * finalNormalF * subDt,
          z: pushDir.z * finalNormalF * subDt,
        },
        { x: mountWorld.x, y: mountWorld.y, z: mountWorld.z },
        true
      );
    }

    // --- 2. Drivetrain & Driven Wheel Speed Feedback ---
    const drivenWheels =
      this.drivetrain.range === '2H' ? this.wheels.slice(2, 4) : this.wheels;
    let avgWheelRadSec = 0;
    let groundedDrivenCount = 0;
    for (const dw of drivenWheels) {
      if (dw.grounded) {
        avgWheelRadSec += dw.angularVel;
        groundedDrivenCount++;
      }
    }
    avgWheelRadSec =
      groundedDrivenCount > 0
        ? avgWheelRadSec / groundedDrivenCount
        : drivenWheels.reduce((acc, w) => acc + w.angularVel, 0) / drivenWheels.length;

    const dtOut = this.drivetrain.step(
      subDt,
      effectiveInput,
      avgWheelRadSec,
      forwardSpeedMs,
      tiltDeg,
      this.lastWaterDepthM
    );
    this.lastDrivetrainOut = dtOut;

    // --- 3. Transfer Case Split & Open/Locked Differentials ---
    const is4WD = this.drivetrain.range !== '2H';
    const frontDriveTorque = is4WD ? dtOut.driveTorqueNm * 0.5 : 0;
    const rearDriveTorque = is4WD ? dtOut.driveTorqueNm * 0.5 : dtOut.driveTorqueNm;
    const frontEngBrake = is4WD ? dtOut.engineBrakeTorqueNm * 0.5 : 0;
    const rearEngBrake = is4WD ? dtOut.engineBrakeTorqueNm * 0.5 : dtOut.engineBrakeTorqueNm;

    const wheelTorques = new Float32Array(4);
    const wheelEngBrakes = new Float32Array(4);
    const wheelOpenSlipGain = new Float32Array(4).fill(1);

    const allocateAxle = (
      idxL: number,
      idxR: number,
      axleTorque: number,
      axleEngBrake: number,
      locked: boolean
    ) => {
      const wL = this.wheels[idxL];
      const wR = this.wheels[idxR];
      const nL = wL.grounded ? Math.max(80, wL.normalLoadN) : 0;
      const nR = wR.grounded ? Math.max(80, wR.normalLoadN) : 0;
      const sumN = nL + nR;

      if (locked) {
        if (sumN > 10) {
          wheelTorques[idxL] = axleTorque * (nL / sumN);
          wheelTorques[idxR] = axleTorque * (nR / sumN);
          wheelEngBrakes[idxL] = axleEngBrake * (nL / sumN);
          wheelEngBrakes[idxR] = axleEngBrake * (nR / sumN);
        } else {
          wheelTorques[idxL] = axleTorque * 0.5;
          wheelTorques[idxR] = axleTorque * 0.5;
        }
      } else {
        // Open diff: power leaks to the unloaded/slipping wheel!
        const minN = Math.min(nL, nR);
        const maxN = Math.max(nL, nR, 1);
        const tractionFactor = clamp((minN + 0.14 * maxN) / maxN, 0.14, 1.0);
        wheelTorques[idxL] = axleTorque * 0.5 * (wL.grounded ? tractionFactor : 1);
        wheelTorques[idxR] = axleTorque * 0.5 * (wR.grounded ? tractionFactor : 1);
        wheelEngBrakes[idxL] = axleEngBrake * 0.5 * tractionFactor;
        wheelEngBrakes[idxR] = axleEngBrake * 0.5 * tractionFactor;

        if (!wL.grounded && wR.grounded) wheelOpenSlipGain[idxL] = 2.6;
        if (!wR.grounded && wL.grounded) wheelOpenSlipGain[idxR] = 2.6;
      }
    };

    allocateAxle(0, 1, frontDriveTorque, frontEngBrake, this.frontDiffLocked);
    allocateAxle(2, 3, rearDriveTorque, rearEngBrake, this.rearDiffLocked);

    // --- 4. Tire Forces (Traction, Braking, Lateral Grip & Mud/Snow Sinkage Drag) ---
    // Note: -Z is forward, +X is right, +Y is up -> right turn (+steer) is negative rotation around +Y
    const rigSpec = SPECIALIST_RIGS[this.rigId];
    const maxSteerRad = (rigSpec.maxSteerDeg * Math.PI) / 180;
    const baseSteerAngle = -this.currentSteerSmoothed * maxSteerRad;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (w.config.isFront) {
        // Subtle Ackermann boost for the inner front wheel
        const isInner =
          (baseSteerAngle < 0 && !w.config.isLeft) ||
          (baseSteerAngle > 0 && w.config.isLeft);
        w.steerAngleRad = baseSteerAngle * (isInner ? 1.1 : 0.94);
      } else {
        w.steerAngleRad = 0;
      }

      this.tmpWheelFwd.copy(this.tmpFwd).applyAxisAngle(this.tmpUp, w.steerAngleRad).normalize();
      this.tmpWheelRight.copy(this.tmpRight).applyAxisAngle(this.tmpUp, w.steerAngleRad).normalize();

      const wheelDriveTorque = wheelTorques[i];
      const wheelEngBrake = wheelEngBrakes[i];

      if (!w.grounded) {
        // Free-spinning airborne wheel
        const freeTarget = clamp(wheelDriveTorque * 0.04, -48, 48);
        w.angularVel = lerp(w.angularVel, freeTarget * wheelOpenSlipGain[i], clamp(subDt * 4.5, 0, 1));
        if (dtOut.effectiveBrake > 0.1 || (effectiveInput.handbrake && !w.config.isFront)) {
          w.angularVel *= Math.max(0, 1 - subDt * 14);
        }
        w.spinAngleRad -= w.angularVel * subDt;
        w.slipRatio = Math.abs(w.angularVel) > 2 ? 0.5 : 0;
        continue;
      }

      const surf = getSurfaceParams(w.surface);
      let gripBonus = rigSpec.surfaceGripBonus[w.surface] ?? 0;
      let sinkMul = rigSpec.surfaceSinkageMul[w.surface] ?? 1.0;

      if (this.tireCompound === 'mud_bogger' && (w.surface === 'deep_mud' || w.surface === 'wet_clay')) {
        gripBonus += 0.32;
        sinkMul *= 0.65;
      } else if (this.tireCompound === 'rock_crawler' && (w.surface === 'slickrock' || w.surface === 'hardpack')) {
        gripBonus += 0.32;
      } else if (this.tireCompound === 'chained_winter' && (w.surface === 'deep_snow' || w.surface === 'black_ice')) {
        gripBonus += 0.36;
      }
      if (this.tractionBoardBoostSec > 0) {
        gripBonus += 0.42;
        sinkMul *= 0.45;
      }

      const mountWorld = this.tmpMountWorld
        .copy(w.config.localMount)
        .applyQuaternion(this.tmpQuat)
        .add(this.tmpPos);
      // Apply horizontal tire forces near hub height for crisp handling without artificial tip-overs
      const applyPt = {
        x: mountWorld.x,
        y: mountWorld.y - 0.16,
        z: mountWorld.z,
      };

      const vPatch = getPointVel(applyPt);
      const vLong =
        vPatch.x * this.tmpWheelFwd.x +
        vPatch.y * this.tmpWheelFwd.y +
        vPatch.z * this.tmpWheelFwd.z;
      const vLat =
        vPatch.x * this.tmpWheelRight.x +
        vPatch.y * this.tmpWheelRight.y +
        vPatch.z * this.tmpWheelRight.z;

      const groundAngVel = vLong / WHEEL_RADIUS;
      let longForce = wheelDriveTorque / WHEEL_RADIUS;

      // Engine braking
      if (wheelEngBrake > 1 && Math.abs(vLong) > 0.12) {
        longForce += -Math.sign(vLong) * (wheelEngBrake / WHEEL_RADIUS);
      }

      // Service brake + Handbrake (rear axle) with smooth low-speed hill-hold clamping
      const handbrakeOnWheel = effectiveInput.handbrake && !w.config.isFront ? 1.0 : 0.0;
      const brakeLevel = Math.max(dtOut.effectiveBrake, handbrakeOnWheel);
      if (brakeLevel > 0.02) {
        const maxBrakeN = (handbrakeOnWheel > 0 ? 7800 : 6200) * brakeLevel;
        if (Math.abs(vLong) < 0.35) {
          longForce += clamp(-vLong * 18000 * brakeLevel, -maxBrakeN, maxBrakeN);
        } else {
          longForce += -Math.sign(vLong) * maxBrakeN;
        }
      }

      // Rolling resistance + Mud/Snow/Water sinkage drag
      if (Math.abs(vLong) > 0.05) {
        const rollN = w.normalLoadN * surf.rollingDrag;
        const sinkN = surf.sinkageDrag * sinkMul * clamp(Math.abs(vLong) * 0.55 + 0.3, 0, 1.4);
        longForce += -Math.sign(vLong) * (rollN + sinkN);
      }

      // Lateral cornering force (softly damped near standstill to avoid jitter)
      const effGripLat = surf.gripLat + gripBonus * 0.75;
      const effGripLong = surf.gripLong + gripBonus;
      const latStiffness = Math.abs(vLat) < 0.18 ? 4.2 : 6.2;
      let latForce = -vLat * latStiffness * w.normalLoadN * 0.18 * effGripLat;

      // Friction ellipse clamp
      const maxLong = Math.max(50, w.normalLoadN * effGripLong);
      const maxLat = Math.max(50, w.normalLoadN * effGripLat);
      const normMag = Math.hypot(longForce / maxLong, latForce / maxLat);
      let slipBoost = 0;
      if (normMag > 1.0) {
        slipBoost = clamp((normMag - 1.0) * 0.65, 0, 1);
        longForce /= normMag;
        latForce /= normMag;
      }

      // Apply horizontal impulse
      const fx = this.tmpWheelFwd.x * longForce + this.tmpWheelRight.x * latForce;
      const fy = this.tmpWheelFwd.y * longForce + this.tmpWheelRight.y * latForce;
      const fz = this.tmpWheelFwd.z * longForce + this.tmpWheelRight.z * latForce;

      this.chassisBody.applyImpulseAtPoint(
        { x: fx * subDt, y: fy * subDt, z: fz * subDt },
        applyPt,
        true
      );

      // Update wheel angular spin & slip ratio for visuals/audio
      if (brakeLevel > 0.6 && Math.abs(vLong) < 0.5) {
        w.angularVel = lerp(w.angularVel, 0, clamp(subDt * 20, 0, 1));
      } else {
        const slipTarget = groundAngVel + Math.sign(wheelDriveTorque) * slipBoost * 9.5;
        w.angularVel = lerp(w.angularVel, slipTarget, clamp(subDt * 18, 0, 1));
      }
      w.spinAngleRad -= w.angularVel * subDt;
      w.slipRatio = slipBoost;
    }

    // Re-sync cache after impulses
    if (this.tractionBoardBoostSec > 0) {
      this.tractionBoardBoostSec = Math.max(0, this.tractionBoardBoostSec - subDt);
    }
    this.syncPoseCache();
  }

  private syncPoseCache(): void {
    const t = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    this.tmpPos.set(t.x, t.y, t.z);
    this.tmpQuat.set(r.x, r.y, r.z, r.w);
    this.lastPosition.copy(this.tmpPos);
    this.lastQuaternion.copy(this.tmpQuat);

    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat).normalize();
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat).normalize();
    this.tmpDown.copy(this.tmpUp).negate();
  }

  getPosition(): THREE.Vector3 {
    return this.lastPosition;
  }

  getQuaternion(): THREE.Quaternion {
    return this.lastQuaternion;
  }

  getWheelVisualStates(): ReadonlyArray<{
    id: WheelId;
    worldHubPos: THREE.Vector3;
    steerAngleRad: number;
    spinAngleRad: number;
    sinkageMeters: number;
    compressionRatio: number;
    slipRatio: number;
    surface: SurfaceType;
    grounded: boolean;
  }> {
    return this.wheels.map((w) => ({
      id: w.config.id,
      worldHubPos: w.worldHubPos,
      steerAngleRad: w.steerAngleRad,
      spinAngleRad: w.spinAngleRad,
      sinkageMeters: w.sinkageMeters,
      compressionRatio: w.compressionRatio,
      slipRatio: w.slipRatio,
      surface: w.surface,
      grounded: w.grounded,
    }));
  }

  getTelemetry(): VehicleTelemetry {
    // Dominant surface from grounded wheels
    let activeSurface: SurfaceType = 'hardpack';
    for (const w of this.wheels) {
      if (w.grounded && w.surface !== 'hardpack') {
        activeSurface = w.surface;
        break;
      }
    }

    const wheels: WheelTelemetry[] = this.wheels.map((w) => ({
      id: w.config.id,
      grounded: w.grounded,
      compressionRatio: w.compressionRatio,
      compressionMeters: w.compression,
      surface: w.surface,
      slipRatio: w.slipRatio,
      sinkageMeters: w.sinkageMeters,
      steerAngleRad: w.steerAngleRad,
      spinAngleRad: w.spinAngleRad,
      angularVel: w.angularVel,
      normalLoadN: w.normalLoadN,
      worldContactPos: {
        x: w.worldContactPos.x,
        y: w.worldContactPos.y,
        z: w.worldContactPos.z,
      },
    }));

    const speedKmh = this.lastSpeedMs * 3.6;

    return {
      speedKmh,
      speedMph: speedKmh * 0.621371,
      rpm: this.lastDrivetrainOut.rpm,
      stalled: this.lastDrivetrainOut.stalled,
      stallReason: this.lastDrivetrainOut.stallReason,
      starterCranking: this.lastDrivetrainOut.starterCranking,
      fuelLiters: this.drivetrain.fuelLiters,
      fuelCapacityLiters: this.drivetrain.fuelCapacityLiters,
      brokenParts: [...this.brokenParts],
      damagePct: this.damagePct,
      gear: this.lastDrivetrainOut.gear,
      gearLabel: this.lastDrivetrainOut.gearLabel,
      clutchEngagement: this.lastDrivetrainOut.clutchEngagement,
      range: this.drivetrain.range,
      frontDiffLocked: this.frontDiffLocked,
      rearDiffLocked: this.rearDiffLocked,
      transmissionMode: this.drivetrain.mode,
      handbrake: this.handbrake,
      pitchDeg: this.lastPitchDeg,
      rollDeg: this.lastRollDeg,
      waterDepthM: this.lastWaterDepthM,
      activeSurface,
      rigId: this.rigId,
      onFoot: this.onFoot,
      headlightsOn: this.headlightsOn,
      wipersOn: this.wipersOn,
      cameraMode: this.cameraMode,
      droneActive: this.droneActive,
      droneSignalPct: this.droneSignalPct,
      position: {
        x: this.lastPosition.x,
        y: this.lastPosition.y,
        z: this.lastPosition.z,
      },
      headingDeg: this.lastHeadingDeg,
      wheels,
    };
  }
}

export type { ProvingZoneId };
