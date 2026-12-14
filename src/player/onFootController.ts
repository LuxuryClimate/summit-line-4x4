import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { DriverInputState } from '../types';
import { getTerrainHeight } from '../world/provingGrounds';
import type { Vehicle4x4 } from '../physics/vehicle4x4';
import type { RemotePlayerManager } from '../vehicles/remoteVehicle';
import type { RoadblockManager } from '../world/roadblocks';
import { SPECIALIST_RIGS } from '../vehicles/specialistRigs';

export interface OnFootUpdateResult {
  active: boolean;
  position: THREE.Vector3;
  yawRad: number;
  promptText: string;
  flipPerformed: boolean;
}

function addColoredPart(
  parts: THREE.BufferGeometry[],
  geo: THREE.BufferGeometry,
  pos: [number, number, number],
  colorHex: number
): void {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
      g.deleteAttribute(attr);
    }
  }
  g.translate(pos[0], pos[1], pos[2]);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  }
  const c = new THREE.Color(colorHex);
  const count = g.attributes.position.count;
  const cols = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

/** Creates a lightweight 1-draw-call stylized off-road driver figure for local and remote squads. */
export function buildDriverFigureGroup(jacketHex: number): {
  group: THREE.Group;
  bodyMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  headlamp: THREE.SpotLight | null;
} {
  const group = new THREE.Group();
  const parts: THREE.BufferGeometry[] = [];

  // Boots & trail pants
  addColoredPart(parts, new THREE.BoxGeometry(0.18, 0.72, 0.2), [-0.12, 0.36, 0], 0x1e293b);
  addColoredPart(parts, new THREE.BoxGeometry(0.18, 0.72, 0.2), [0.12, 0.36, 0], 0x1e293b);
  // Trail jacket torso & shoulders
  addColoredPart(parts, new THREE.BoxGeometry(0.46, 0.56, 0.26), [0, 1.0, 0], jacketHex);
  addColoredPart(parts, new THREE.BoxGeometry(0.14, 0.48, 0.16), [-0.31, 0.98, 0], jacketHex);
  addColoredPart(parts, new THREE.BoxGeometry(0.14, 0.48, 0.16), [0.31, 0.98, 0], jacketHex);
  // Utility backpack & helmet + visor
  addColoredPart(parts, new THREE.BoxGeometry(0.32, 0.38, 0.16), [0, 1.04, 0.2], 0x334155);
  addColoredPart(parts, new THREE.SphereGeometry(0.17, 10, 8), [0, 1.46, 0], 0xf8fafc);
  addColoredPart(parts, new THREE.BoxGeometry(0.24, 0.08, 0.12), [0, 1.47, -0.14], 0x0ea5e9);
  addColoredPart(parts, new THREE.BoxGeometry(0.1, 0.06, 0.06), [0, 1.56, -0.15], 0xfef08a);

  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.12,
  });
  const bodyMesh = new THREE.Mesh(mergeGeometries(parts, false)!, bodyMat);
  bodyMesh.castShadow = true;
  group.add(bodyMesh);

  return { group, bodyMesh, bodyMat, headlamp: null };
}

export interface FootActionCallbacks {
  onClearRoadblock: (roadblockId: string) => void;
  onDrillWinchPin: (pos: THREE.Vector3) => void;
  onPlaceBeacon: (pos: THREE.Vector3) => void;
  onCollectDroppedCrate?: () => void;
  nearestDroppedCrateLabel?: string | null;
  onFlipPeer: (
    targetPeerId: string,
    ix: number,
    iy: number,
    iz: number,
    ax: number,
    ay: number,
    az: number
  ) => void;
}

/**
 * Handles exiting the 4x4 on foot (`Enter`), exploring terrain & bridges,
 * operating specialist tools (`E` / `R`), and physically flipping rolled rigs (`V`).
 */
export class OnFootController {
  readonly group: THREE.Group;
  readonly pos = new THREE.Vector3();
  yawRad = 0;
  active = false;

  private verticalVel = 0;
  private grounded = true;
  private flipCooldown = 0;
  private readonly headlamp: THREE.SpotLight;

  constructor(scene: THREE.Scene) {
    const fig = buildDriverFigureGroup(0xd97706);
    this.group = fig.group;
    this.group.visible = false;

    this.headlamp = new THREE.SpotLight(0xfff7ed, 0, 34, Math.PI / 3.6, 0.55, 1.2);
    this.headlamp.position.set(0, 1.56, -0.16);
    this.headlamp.target.position.set(0, 1.1, -12);
    this.headlamp.visible = false;
    this.group.add(this.headlamp, this.headlamp.target);

    scene.add(this.group);
  }

  enterFromVehicle(vehicle: Vehicle4x4, world: RAPIER.World): void {
    const vPos = vehicle.getPosition();
    const vQuat = vehicle.getQuaternion();
    const stepOut = new THREE.Vector3(-1.55, 0.5, -0.15).applyQuaternion(vQuat).add(vPos);
    const groundY = this.sampleWalkFloorY(stepOut.x, stepOut.y + 1.2, stepOut.z, world, vehicle);

    this.pos.set(stepOut.x, groundY, stepOut.z);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(vQuat);
    this.yawRad = Math.atan2(-fwd.x, -fwd.z);
    this.verticalVel = 0;
    this.grounded = true;
    this.active = true;
    vehicle.onFoot = true;
    this.group.visible = true;
    this.syncGroup();
  }

  exitToVehicle(vehicle: Vehicle4x4): boolean {
    if (!this.active) return false;
    if (this.pos.distanceTo(vehicle.getPosition()) > 5.0) {
      return false;
    }
    this.forceExit(vehicle);
    return true;
  }

  forceExit(vehicle: Vehicle4x4): void {
    this.active = false;
    vehicle.onFoot = false;
    this.headlamp.visible = false;
    this.group.visible = false;
  }

  private sampleWalkFloorY(
    x: number,
    fromY: number,
    z: number,
    world: RAPIER.World,
    vehicle: Vehicle4x4
  ): number {
    const ray = new RAPIER.Ray({ x, y: fromY, z }, { x: 0, y: -1, z: 0 });
    const hit = world.castRay(
      ray,
      14,
      true,
      undefined,
      undefined,
      undefined,
      vehicle.chassisBody
    );
    const terrainY = getTerrainHeight(x, z);
    if (hit) {
      const hitY = fromY - hit.timeOfImpact;
      return Math.max(terrainY, hitY);
    }
    return terrainY;
  }

  update(
    dt: number,
    input: DriverInputState,
    cameraYawRad: number,
    world: RAPIER.World,
    vehicle: Vehicle4x4,
    remotes: RemotePlayerManager,
    roadblocks: RoadblockManager,
    isDark: boolean,
    cb: FootActionCallbacks
  ): OnFootUpdateResult {
    this.flipCooldown = Math.max(0, this.flipCooldown - dt);

    if (!this.active) {
      return {
        active: false,
        position: this.pos.clone(),
        yawRad: this.yawRad,
        promptText: '',
        flipPerformed: false,
      };
    }

    // 1. Movement along camera look basis
    const moveFwd = input.droneMoveForward;
    const moveRight = input.droneMoveRight;
    const moveMag = Math.hypot(moveFwd, moveRight);

    if (moveMag > 0.05) {
      const camFwd = new THREE.Vector3(-Math.sin(cameraYawRad), 0, -Math.cos(cameraYawRad));
      const camRight = new THREE.Vector3(Math.cos(cameraYawRad), 0, -Math.sin(cameraYawRad));
      const wish = camFwd
        .multiplyScalar(moveFwd / moveMag)
        .addScaledVector(camRight, moveRight / moveMag)
        .normalize();

      const speed = input.sprintHeld ? 8.4 : 5.4;
      this.pos.x = Math.max(-145, Math.min(145, this.pos.x + wish.x * speed * dt));
      this.pos.z = Math.max(-145, Math.min(145, this.pos.z + wish.z * speed * dt));

      const targetYaw = Math.atan2(-wish.x, -wish.z);
      let diff = targetYaw - this.yawRad;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yawRad += diff * Math.min(1, dt * 12);
    }

    // Jump & gravity
    if (input.jumpPressed && this.grounded) {
      this.verticalVel = 5.6;
      this.grounded = false;
    }
    this.verticalVel -= 16.5 * dt;
    this.pos.y += this.verticalVel * dt;

    const floorY = this.sampleWalkFloorY(this.pos.x, this.pos.y + 1.35, this.pos.z, world, vehicle);
    if (this.pos.y <= floorY) {
      this.pos.y = floorY;
      this.verticalVel = 0;
      this.grounded = true;
    } else if (this.pos.y - floorY > 0.18) {
      this.grounded = false;
    }

    // Helmet lamp at dusk/night
    this.headlamp.visible = isDark;
    this.headlamp.intensity = isDark ? 38 : 0;

    this.syncGroup();

    // 2. Contextual On-Foot Specialist Actions & Flip Assist
    const prompts: string[] = [];
    let flipPerformed = false;

    // A) Nearby rolled/tipped rig (own truck or teammate) -> [V] Heave Upright
    const ownPos = vehicle.getPosition();
    const ownQuat = vehicle.getQuaternion();
    const ownUp = new THREE.Vector3(0, 1, 0).applyQuaternion(ownQuat);
    const distOwn = this.pos.distanceTo(ownPos);

    let flipHandled = false;
    if (distOwn < 4.6 && ownUp.y < 0.72) {
      prompts.push('[V] Heave & Flip Your 4x4 Upright');
      if (input.winchReelHeld && this.flipCooldown <= 0) {
        this.flipCooldown = 0.25;
        const roofPt = new THREE.Vector3(0, 1.05, 0).applyQuaternion(ownQuat).add(ownPos);
        const sideDir = this.pos.clone().sub(ownPos).setY(0).normalize();
        vehicle.chassisBody.applyImpulseAtPoint(
          { x: sideDir.x * 1600, y: 4800, z: sideDir.z * 1600 },
          { x: roofPt.x, y: roofPt.y, z: roofPt.z },
          true
        );
        flipPerformed = true;
      }
      flipHandled = true;
    }

    if (!flipHandled) {
      for (const r of remotes.getRemoteList()) {
        const rUp = new THREE.Vector3(0, 1, 0).applyQuaternion(r.quat);
        if (this.pos.distanceTo(r.pos) < 4.8 && rUp.y < 0.72) {
          prompts.push(`[V] Help Flip ${r.name}'s Rolled 4x4`);
          if (input.winchReelHeld && this.flipCooldown <= 0) {
            this.flipCooldown = 0.25;
            const roofPt = new THREE.Vector3(0, 1.05, 0).applyQuaternion(r.quat).add(r.pos);
            cb.onFlipPeer(r.peerId, 0, 5600, 0, roofPt.x, roofPt.y, roofPt.z);
            flipPerformed = true;
          }
          break;
        }
      }
    }

    // B) Nearby uncleared roadblock -> [E] Primary Specialist Ability
    const rb = roadblocks.findNearestRoadblock(this.pos, 6.2);
    if (rb) {
      if (rb.fuseRemainingSec > 0) {
        prompts.push(`DYNAMITE ARMED — STEP BACK (${rb.fuseRemainingSec.toFixed(1)}s)`);
      } else if (rb.requiredRig === vehicle.rigId) {
        prompts.push(roadblocks.getActionLabel(rb.id));
        if (input.interactPressed) {
          cb.onClearRoadblock(rb.id);
        }
      } else {
        prompts.push(
          `${rb.label} — Switch to ${SPECIALIST_RIGS[rb.requiredRig].shortName}`
        );
      }
    }

    // C) Dropped Add-on Kit Crate Pickup [E]
    if (cb.nearestDroppedCrateLabel) {
      prompts.push(`[E] Pick Up Dropped ${cb.nearestDroppedCrateLabel}`);
      if (input.interactPressed) {
        cb.onCollectDroppedCrate?.();
      }
    }

    // D) Secondary tool [R]: Drill Winch Pin (Driller) or Drop Floodlight Beacon (Recon)
    if (vehicle.rigId === 'driller') {
      prompts.push('[R] Drill Winch Pin');
      if (input.secondaryToolPressed) {
        cb.onDrillWinchPin(this.pos.clone());
      }
    } else if (vehicle.rigId === 'recon') {
      prompts.push('[R] Drop Floodlight Beacon');
      if (input.secondaryToolPressed) {
        cb.onPlaceBeacon(this.pos.clone());
      }
    }

    // D) Re-enter prompt
    if (distOwn <= 4.8) {
      prompts.push('[Enter] Climb Into 4x4');
    } else {
      prompts.push(`Walk back to 4x4 (${distOwn.toFixed(0)}m)`);
    }

    return {
      active: true,
      position: this.pos.clone(),
      yawRad: this.yawRad,
      promptText: prompts.join(' · '),
      flipPerformed,
    };
  }

  private syncGroup(): void {
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yawRad;
  }
}
