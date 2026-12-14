import * as THREE from 'three';
import type { LoadoutItemId, SpecialistRigId } from '../types';
import { getTerrainHeight } from './provingGrounds';

export interface TrialWaypoint {
  x: number;
  z: number;
  label: string;
}

export interface TrialDefinition {
  id: string;
  name: string;
  difficulty: 'Green' | 'Blue' | 'Black' | 'Double-Black';
  recommendedRig: SpecialistRigId;
  description: string;
  startPose: { x: number; z: number; yawRad: number };
  waypoints: TrialWaypoint[];
  cashReward: number;
  xpReward: number;
  shortcutUnlockId?: string;
}

export type TrialRunState = 'idle' | 'running' | 'completed' | 'failed';

export interface TrialHudSnapshot {
  state: TrialRunState;
  trialName: string;
  difficulty: string;
  checkpointIndex: number;
  totalCheckpoints: number;
  nextWaypointLabel: string;
  distanceM: number;
  elapsedSec: number;
}

export const TRIAL_DEFINITIONS: TrialDefinition[] = [
  {
    id: 'trial_timber_mud',
    name: 'Spring Timber Bog Ascent',
    difficulty: 'Green',
    recommendedRig: 'forestry',
    description:
      'Clear storm-felled pines, plow deep spring mud bogs, and climb into the NW pine clearing.',
    startPose: { x: -24, z: -24, yawRad: Math.PI * 0.25 },
    waypoints: [
      { x: -34, z: -33, label: 'Timber Deadfall Gate' },
      { x: -64, z: -58, label: 'Deep Mud Trench' },
      { x: -94, z: -86, label: 'NW Pine Clearing Vista' },
    ],
    cashReward: 950,
    xpReward: 250,
    shortcutUnlockId: 'shortcut_nw_timber',
  },
  {
    id: 'trial_slickrock',
    name: 'Red-Rock Pass & Boulder Ascent',
    difficulty: 'Blue',
    recommendedRig: 'driller',
    description:
      'Blast the Slickrock Pass rockslide, drill rock winch pins, and crown the NE sandstone mesa.',
    startPose: { x: 24, z: -24, yawRad: -Math.PI * 0.25 },
    waypoints: [
      { x: 38, z: -37, label: 'Blasted Pass Entrance' },
      { x: 58, z: -56, label: 'Boulder Garden Shelf' },
      { x: 86, z: -82, label: 'NE Red-Rock Vista' },
    ],
    cashReward: 1250,
    xpReward: 350,
    shortcutUnlockId: 'shortcut_ne_slickrock',
  },
  {
    id: 'trial_river_moguls',
    name: 'River Ford & Cross-Axle Ridge',
    difficulty: 'Black',
    recommendedRig: 'pioneer',
    description:
      'Deploy a folding bridge over the deep river ford, scale the icy ramp, and conquer the mogul washout.',
    startPose: { x: -26, z: 28, yawRad: Math.PI * 0.5 },
    waypoints: [
      { x: -56, z: 38, label: 'Deep River Bridge Span' },
      { x: -36, z: 76, label: 'Glacial Switchback' },
      { x: 48, z: 33, label: 'Cross-Axle Mogul Bridge Vista' },
    ],
    cashReward: 1650,
    xpReward: 480,
    shortcutUnlockId: 'shortcut_river_mogul',
  },
  {
    id: 'trial_summit_crown',
    name: 'Crown Summit One-Shot Expedition',
    difficulty: 'Double-Black',
    recommendedRig: 'driller',
    description:
      'One continuous climb from Base Camp through timber, mud, and upper rockfalls to the +34m Overlook Summit.',
    startPose: { x: 0, z: 8, yawRad: -Math.PI * 0.75 },
    waypoints: [
      { x: 52, z: 54, label: 'Switchback Timber Gate' },
      { x: 84, z: 86, label: 'Upper Chute Rockfall' },
      { x: 114, z: 114, label: 'Overlook Summit (+34m) Banner' },
    ],
    cashReward: 2500,
    xpReward: 750,
    shortcutUnlockId: 'shortcut_crown_summit',
  },
];

/**
 * Enforces "One-Shot" mountain climbing trials:
 * players pick up to 3 tactical items, attempt a route from Start to Summit Vista without free respawns,
 * and must end/restart cleanly if stranded.
 */
export class TrialManager {
  state: TrialRunState = 'idle';
  activeTrial: TrialDefinition | null = null;
  lastLoadout: LoadoutItemId[] = ['repair_kit', 'fuel_can', 'air_jack'];
  waypointIdx = 0;
  elapsedSec = 0;

  private readonly beaconGroup = new THREE.Group();
  private readonly ringMesh: THREE.Mesh;
  private readonly beamMesh: THREE.Mesh;
  private readonly beaconMat: THREE.MeshBasicMaterial;

  onComplete?: (trial: TrialDefinition, elapsedSec: number) => void;

  constructor(scene: THREE.Scene) {
    this.beaconMat = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ringMesh = new THREE.Mesh(new THREE.TorusGeometry(4.2, 0.22, 8, 28), this.beaconMat);
    this.ringMesh.rotation.x = Math.PI / 2;

    this.beamMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.45, 1.4, 24, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x22c55e,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.beamMesh.position.y = 12;

    this.beaconGroup.add(this.ringMesh, this.beamMesh);
    this.beaconGroup.visible = false;
    scene.add(this.beaconGroup);
  }

  startTrial(
    trialId: string,
    loadout: LoadoutItemId[]
  ): { trial: TrialDefinition; spawnPose: { x: number; y: number; z: number; yawRad: number } } | null {
    const def = TRIAL_DEFINITIONS.find((t) => t.id === trialId);
    if (!def) return null;

    this.activeTrial = def;
    this.lastLoadout = [...loadout].slice(0, 3);
    this.waypointIdx = 0;
    this.elapsedSec = 0;
    this.state = 'running';

    this.syncBeaconVisual();

    const sy = getTerrainHeight(def.startPose.x, def.startPose.z) + 1.15;
    return {
      trial: def,
      spawnPose: { x: def.startPose.x, y: sy, z: def.startPose.z, yawRad: def.startPose.yawRad },
    };
  }

  abandonTrial(): void {
    if (this.state === 'running') {
      this.state = 'failed';
      this.beaconGroup.visible = false;
    }
  }

  clearTrial(): void {
    this.state = 'idle';
    this.activeTrial = null;
    this.waypointIdx = 0;
    this.beaconGroup.visible = false;
  }

  private syncBeaconVisual(): void {
    if (this.state !== 'running' || !this.activeTrial) {
      this.beaconGroup.visible = false;
      return;
    }
    const wp = this.activeTrial.waypoints[this.waypointIdx];
    const wy = getTerrainHeight(wp.x, wp.z) + 0.5;
    this.beaconGroup.position.set(wp.x, wy, wp.z);
    const isFinal = this.waypointIdx === this.activeTrial.waypoints.length - 1;
    const hex = isFinal ? 0xf59e0b : 0x38bdf8;
    this.beaconMat.color.setHex(hex);
    (this.beamMesh.material as THREE.MeshBasicMaterial).color.setHex(hex);
    this.beaconGroup.visible = true;
  }

  update(dt: number, timeSec: number, rigPos: THREE.Vector3): TrialHudSnapshot {
    if (this.state !== 'running' || !this.activeTrial) {
      return {
        state: this.state,
        trialName: this.activeTrial?.name ?? '',
        difficulty: this.activeTrial?.difficulty ?? '',
        checkpointIndex: this.waypointIdx,
        totalCheckpoints: this.activeTrial?.waypoints.length ?? 0,
        nextWaypointLabel: '',
        distanceM: 0,
        elapsedSec: this.elapsedSec,
      };
    }

    this.elapsedSec += dt;
    const wp = this.activeTrial.waypoints[this.waypointIdx];
    const dist = Math.hypot(rigPos.x - wp.x, rigPos.z - wp.z);

    this.ringMesh.scale.setScalar(1 + Math.sin(timeSec * 4.2) * 0.08);
    this.beamMesh.rotation.y = timeSec * 1.1;

    if (dist <= 6.2) {
      if (this.waypointIdx < this.activeTrial.waypoints.length - 1) {
        this.waypointIdx++;
        this.syncBeaconVisual();
      } else {
        this.state = 'completed';
        this.beaconGroup.visible = false;
        const doneTrial = this.activeTrial;
        const elapsed = this.elapsedSec;
        this.onComplete?.(doneTrial, elapsed);
      }
    }

    const curWp = this.activeTrial.waypoints[this.waypointIdx];
    return {
      state: this.state,
      trialName: this.activeTrial.name,
      difficulty: this.activeTrial.difficulty,
      checkpointIndex: this.waypointIdx + 1,
      totalCheckpoints: this.activeTrial.waypoints.length,
      nextWaypointLabel: curWp.label,
      distanceM: Math.hypot(rigPos.x - curWp.x, rigPos.z - curWp.z),
      elapsedSec: this.elapsedSec,
    };
  }
}
