export type SurfaceType =
  | 'hardpack'
  | 'deep_mud'
  | 'slickrock'
  | 'wet_clay'
  | 'deep_snow'
  | 'black_ice'
  | 'shallow_water'
  | 'deep_water';

export interface SurfaceParams {
  id: SurfaceType;
  label: string;
  colorHex: number;
  gripLong: number;
  gripLat: number;
  rollingDrag: number;
  sinkageDepth: number;
  sinkageDrag: number;
  bumpiness: number;
}

export type TransferRange = '2H' | '4H' | '4L';
export type TransmissionMode = 'auto' | 'sequential' | 'h_pattern';
export type CameraMode =
  | 'chase'
  | 'cockpit'
  | 'hood'
  | 'fender_left'
  | 'fender_right'
  | 'drone';

export type WheelId = 'FL' | 'FR' | 'RL' | 'RR';
export type SpecialistRigId = 'driller' | 'forestry' | 'pioneer' | 'recon';
export type BreakawayPartId = 'front_bumper' | 'roof_lights' | 'snorkel' | 'fender_flare';
export type LoadoutItemId =
  | 'repair_kit'
  | 'fuel_can'
  | 'dynamite_pack'
  | 'winch_pins'
  | 'traction_boards'
  | 'air_jack'
  | 'cave_flares'
  | 'snatch_block';
export type TireCompoundId = 'all_terrain' | 'mud_bogger' | 'rock_crawler' | 'chained_winter';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface WheelTelemetry {
  id: WheelId;
  grounded: boolean;
  compressionRatio: number;
  compressionMeters: number;
  surface: SurfaceType;
  slipRatio: number;
  sinkageMeters: number;
  steerAngleRad: number;
  spinAngleRad: number;
  angularVel: number;
  normalLoadN: number;
  worldContactPos: Vec3;
}

export interface VehicleTelemetry {
  speedKmh: number;
  speedMph: number;
  rpm: number;
  stalled: boolean;
  stallReason: '' | 'clutch_lug' | 'rollover' | 'flooded' | 'out_of_fuel';
  starterCranking: boolean;
  fuelLiters: number;
  fuelCapacityLiters: number;
  brokenParts: BreakawayPartId[];
  damagePct: number;
  gear: number;
  gearLabel: string;
  clutchEngagement: number;
  range: TransferRange;
  frontDiffLocked: boolean;
  rearDiffLocked: boolean;
  transmissionMode: TransmissionMode;
  handbrake: boolean;
  pitchDeg: number;
  rollDeg: number;
  waterDepthM: number;
  activeSurface: SurfaceType;
  rigId: SpecialistRigId;
  onFoot: boolean;
  headlightsOn: boolean;
  wipersOn: boolean;
  cameraMode: CameraMode;
  droneActive: boolean;
  droneSignalPct: number;
  position: Vec3;
  headingDeg: number;
  wheels: WheelTelemetry[];
}

export interface AxisBinding {
  deviceId: string;
  deviceSlot: number;
  axisIndex: number;
  inverted: boolean;
  deadzone: number;
  min: number;
  max: number;
}

export interface ButtonBinding {
  deviceId: string;
  deviceSlot: number;
  buttonIndex: number;
}

export type AxisAction = 'steer' | 'throttle' | 'brake' | 'clutch';

export type ButtonAction =
  | 'gear1'
  | 'gear2'
  | 'gear3'
  | 'gear4'
  | 'gear5'
  | 'gear6'
  | 'gearR'
  | 'shiftUp'
  | 'shiftDown'
  | 'cycleRange'
  | 'frontDiff'
  | 'rearDiff'
  | 'handbrake'
  | 'starter'
  | 'cycleCamera'
  | 'toggleDrone'
  | 'headlights'
  | 'wipers'
  | 'horn'
  | 'ping'
  | 'winchPrev'
  | 'winchNext'
  | 'quickWinch';

export interface HardwareProfile {
  name: string;
  steeringDegrees: number;
  axes: Partial<Record<AxisAction, AxisBinding>>;
  buttons: Partial<Record<ButtonAction, ButtonBinding>>;
}

export interface DriverInputState {
  steer: number; // -1 (left) to +1 (right)
  throttle: number; // 0..1
  brake: number; // 0..1
  clutch: number; // 0 (released/engaged) to 1 (pressed/disengaged)
  handbrake: boolean;
  starterHeld: boolean;
  hPatternGear: number | null; // -1 (R), 0 (N), 1..6, or null if no connected physical shifter
  directGearPressed: number | null; // -1 (R), 0 (N), 1..6 pressed this frame on keyboard
  hasConnectedClutchAxis: boolean;
  shiftUpPressed: boolean;
  shiftDownPressed: boolean;
  cycleRangePressed: boolean;
  frontDiffPressed: boolean;
  rearDiffPressed: boolean;
  cycleCameraPressed: boolean;
  toggleDronePressed: boolean;
  headlightsPressed: boolean;
  wipersPressed: boolean;
  hornHeld: boolean;
  pingPressed: boolean;
  resetPressed: boolean;
  cycleTimePressed: boolean;
  winchTogglePressed: boolean;
  winchReelHeld: boolean;
  winchSlackHeld: boolean;
  toggleFootPressed: boolean;
  interactPressed: boolean;
  secondaryToolPressed: boolean;
  sprintHeld: boolean;
  jumpPressed: boolean;
  useItemPressed: boolean;
  cycleItemPressed: boolean;
  droneMoveForward: number; // -1..1
  droneMoveRight: number; // -1..1
  droneMoveUp: number; // -1..1
  lookDeltaX: number;
  lookDeltaY: number;
  zoomDelta: number;
}

export type ProvingZoneId = 'base' | 'mud' | 'rocks' | 'moguls' | 'ice' | 'water' | 'cave';

export type TimeOfDayPreset = 'morning' | 'noon' | 'sunset' | 'dusk' | 'night' | 'cycle';

