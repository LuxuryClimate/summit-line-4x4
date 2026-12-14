import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { BreakawayPartId, LoadoutItemId } from '../types';
import { LOADOUT_ITEMS } from '../garage/garageStore';
import type { Vehicle4x4 } from '../physics/vehicle4x4';
import type { RoadblockManager } from '../world/roadblocks';

export interface LoadoutSlotState {
  id: LoadoutItemId;
  name: string;
  shortTag: string;
  remaining: number;
  dropped: boolean;
}

interface FallenDebrisProp {
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody;
  ttlSec: number;
}

interface DroppedKitCrate {
  itemId: LoadoutItemId;
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody;
}

const PART_ORDER: BreakawayPartId[] = ['front_bumper', 'roof_lights', 'snorkel', 'fender_flare'];
const PART_COLORS: Record<BreakawayPartId, number> = {
  front_bumper: 0x334155,
  roof_lights: 0xe0f2fe,
  snorkel: 0x111827,
  fender_flare: 0x1e293b,
};

/**
 * Manages crash/rollover breakaway vehicle parts, dropped add-on crates,
 * on-foot crate recovery, and the 3-slot Pre-Trial Tactical Loadout items.
 */
export class BreakawayAndLoadoutSystem {
  private readonly scene: THREE.Scene;
  private readonly world: RAPIER.World;

  readonly brokenParts = new Set<BreakawayPartId>();
  damagePct = 0;

  slots: LoadoutSlotState[] = [];
  activeSlotIndex = 0;
  snatchBlockActive = false;

  private prevVel = new THREE.Vector3();
  private hasPrevVel = false;
  private impactCooldownSec = 0;
  private wasRolled = false;

  private readonly fallenDebris: FallenDebrisProp[] = [];
  private readonly droppedCrates: DroppedKitCrate[] = [];

  onEventMessage?: (msg: string) => void;

  constructor(scene: THREE.Scene, world: RAPIER.World) {
    this.scene = scene;
    this.world = world;
  }

  setLoadout(itemIds: LoadoutItemId[]): void {
    this.clearProps();
    this.brokenParts.clear();
    this.damagePct = 0;
    this.snatchBlockActive = false;
    this.activeSlotIndex = 0;
    this.slots = itemIds.slice(0, 3).map((id) => {
      const def = LOADOUT_ITEMS[id];
      return {
        id,
        name: def.name,
        shortTag: def.shortTag,
        remaining: def.uses,
        dropped: false,
      };
    });
  }

  clearProps(): void {
    for (const d of this.fallenDebris) {
      this.scene.remove(d.mesh);
      d.mesh.geometry.dispose();
      this.world.removeRigidBody(d.body);
    }
    this.fallenDebris.length = 0;

    for (const c of this.droppedCrates) {
      this.scene.remove(c.mesh);
      c.mesh.geometry.dispose();
      this.world.removeRigidBody(c.body);
    }
    this.droppedCrates.length = 0;
  }

  resetAllDamage(vehicle: Vehicle4x4): void {
    this.brokenParts.clear();
    this.damagePct = 0;
    vehicle.setBreakawayDamage([], 0);
  }

  cycleActiveSlot(): void {
    if (this.slots.length === 0) return;
    this.activeSlotIndex = (this.activeSlotIndex + 1) % this.slots.length;
  }

  selectSlot(idx: number): void {
    if (idx >= 0 && idx < this.slots.length) {
      this.activeSlotIndex = idx;
    }
  }

  update(
    dt: number,
    vehicle: Vehicle4x4,
    skidProtection: number,
    onFootActive: boolean
  ): void {
    this.impactCooldownSec = Math.max(0, this.impactCooldownSec - dt);

    const lv = vehicle.chassisBody.linvel();
    const curVel = new THREE.Vector3(lv.x, lv.y, lv.z);
    if (this.hasPrevVel && !onFootActive && this.impactCooldownSec <= 0) {
      const dv = curVel.distanceTo(this.prevVel);
      const crashThreshold = 11.5 * (1 + skidProtection * 0.95);
      if (dv >= crashThreshold) {
        this.impactCooldownSec = 1.8;
        this.inflictCrashOrRoll('Severe Impact', vehicle, skidProtection);
      }
    }
    this.prevVel.copy(curVel);
    this.hasPrevVel = true;

    // Rollover check
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(vehicle.getQuaternion());
    const rolled = up.y < 0.28;
    if (rolled && !this.wasRolled && this.impactCooldownSec <= 0) {
      this.impactCooldownSec = 2.0;
      this.inflictCrashOrRoll('Rollover', vehicle, skidProtection);
    }
    this.wasRolled = rolled;

    // Sync dynamic debris & crate transforms + clean expired debris
    for (let i = this.fallenDebris.length - 1; i >= 0; i--) {
      const d = this.fallenDebris[i];
      d.ttlSec -= dt;
      const t = d.body.translation();
      const r = d.body.rotation();
      d.mesh.position.set(t.x, t.y, t.z);
      d.mesh.quaternion.set(r.x, r.y, r.z, r.w);
      if (d.ttlSec <= 0) {
        this.scene.remove(d.mesh);
        d.mesh.geometry.dispose();
        this.world.removeRigidBody(d.body);
        this.fallenDebris.splice(i, 1);
      }
    }

    for (const c of this.droppedCrates) {
      const t = c.body.translation();
      const r = c.body.rotation();
      c.mesh.position.set(t.x, t.y, t.z);
      c.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }

  inflictCrashOrRoll(
    reason: string,
    vehicle: Vehicle4x4,
    skidProtection = 0
  ): { brokenPart: BreakawayPartId | null; droppedItem: LoadoutItemId | null } {
    const pos = vehicle.getPosition();
    let brokenPart: BreakawayPartId | null = null;
    let droppedItem: LoadoutItemId | null = null;

    // 1. Detach next unbroken external vehicle part (less often if skid armor equipped)
    const unbroken = PART_ORDER.filter((p) => !this.brokenParts.has(p));
    if (unbroken.length > 0 && Math.random() >= skidProtection * 0.45) {
      brokenPart = unbroken[0];
      this.brokenParts.add(brokenPart);
      this.damagePct = Math.min(100, this.damagePct + 25);
      vehicle.setBreakawayDamage([...this.brokenParts], this.damagePct);
      this.spawnDebrisPart(brokenPart, pos);
    } else {
      this.damagePct = Math.min(100, this.damagePct + 12);
      vehicle.setBreakawayDamage([...this.brokenParts], this.damagePct);
    }

    // 2. Potentially drop a mounted loadout crate onto the trail
    const droppableSlot = this.slots.find((s) => s.remaining > 0 && !s.dropped);
    if (droppableSlot && Math.random() >= skidProtection * 0.65) {
      droppableSlot.dropped = true;
      droppedItem = droppableSlot.id;
      this.spawnDroppedCrate(droppableSlot.id, pos);
    }

    if (brokenPart || droppedItem) {
      const partsMsg = brokenPart ? `Lost ${brokenPart.replace('_', ' ')}` : '';
      const kitMsg = droppedItem ? `Dropped ${LOADOUT_ITEMS[droppedItem].name} on trail!` : '';
      this.onEventMessage?.(
        `${reason}! ${[partsMsg, kitMsg].filter(Boolean).join(' · ')}`
      );
    }

    return { brokenPart, droppedItem };
  }

  private spawnDebrisPart(part: BreakawayPartId, origin: THREE.Vector3): void {
    const dims: [number, number, number] =
      part === 'front_bumper'
        ? [0.75, 0.14, 0.18]
        : part === 'roof_lights'
          ? [0.65, 0.1, 0.12]
          : [0.32, 0.12, 0.4];
    const geo = new THREE.BoxGeometry(dims[0] * 2, dims[1] * 2, dims[2] * 2);
    const mat = new THREE.MeshStandardMaterial({
      color: PART_COLORS[part],
      roughness: 0.6,
      metalness: 0.35,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    const spawn = origin.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.4, 1.35, -1.2));
    mesh.position.copy(spawn);
    this.scene.add(mesh);

    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spawn.x, spawn.y, spawn.z)
        .setLinvel((Math.random() - 0.5) * 4, 3.2, (Math.random() - 0.5) * 4)
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(dims[0], dims[1], dims[2]).setDensity(120).setRestitution(0.25),
      body
    );
    this.fallenDebris.push({ mesh, body, ttlSec: 28 });
  }

  private spawnDroppedCrate(itemId: LoadoutItemId, origin: THREE.Vector3): void {
    const geo = new THREE.BoxGeometry(0.56, 0.42, 0.56);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      emissive: 0xc2410c,
      emissiveIntensity: 0.8,
      roughness: 0.45,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    const side = Math.random() > 0.5 ? 2.1 : -2.1;
    const spawn = origin.clone().add(new THREE.Vector3(side, 1.4, (Math.random() - 0.5) * 1.5));
    mesh.position.copy(spawn);
    this.scene.add(mesh);

    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spawn.x, spawn.y, spawn.z)
        .setLinvel(side * 1.2, 3.8, (Math.random() - 0.5) * 2.5)
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.28, 0.21, 0.28).setDensity(90).setFriction(0.9),
      body
    );
    this.droppedCrates.push({ itemId, mesh, body });
  }

  getNearestDroppedCrateLabel(pos: THREE.Vector3, maxDist = 4.2): string | null {
    for (const c of this.droppedCrates) {
      const t = c.body.translation();
      if (Math.hypot(pos.x - t.x, pos.z - t.z) <= maxDist) {
        return LOADOUT_ITEMS[c.itemId].name;
      }
    }
    return null;
  }

  tryCollectNearestCrate(pos: THREE.Vector3, maxDist = 4.2): LoadoutItemId | null {
    for (let i = 0; i < this.droppedCrates.length; i++) {
      const c = this.droppedCrates[i];
      const t = c.body.translation();
      if (Math.hypot(pos.x - t.x, pos.z - t.z) <= maxDist) {
        this.scene.remove(c.mesh);
        c.mesh.geometry.dispose();
        this.world.removeRigidBody(c.body);
        this.droppedCrates.splice(i, 1);

        const slot = this.slots.find((s) => s.id === c.itemId && s.dropped);
        if (slot) slot.dropped = false;
        this.onEventMessage?.(`Recovered dropped ${LOADOUT_ITEMS[c.itemId].name}!`);
        return c.itemId;
      }
    }
    return null;
  }

  useActiveSlot(
    vehicle: Vehicle4x4,
    roadblocks: RoadblockManager,
    onFootPos: THREE.Vector3 | null,
    onBeaconSent?: (pos: THREE.Vector3) => void,
    onPinSent?: (pos: THREE.Vector3) => void
  ): { used: boolean; message: string } {
    const slot = this.slots[this.activeSlotIndex];
    if (!slot) return { used: false, message: 'No loadout items equipped' };
    if (slot.dropped) return { used: false, message: `${slot.name} dropped on trail — collect on foot [E]!` };
    if (slot.remaining <= 0) return { used: false, message: `${slot.name} depleted` };

    const targetPos = onFootPos ?? vehicle.getPosition();

    switch (slot.id) {
      case 'repair_kit':
        slot.remaining--;
        this.resetAllDamage(vehicle);
        vehicle.drivetrain.forceRestart();
        return { used: true, message: 'Field Repair Kit: Restored all parts & restarted engine!' };
      case 'fuel_can':
        slot.remaining--;
        vehicle.drivetrain.refuel(35);
        return { used: true, message: 'Extra Fuel Jerry Can: +35 L added to tank!' };
      case 'air_jack': {
        slot.remaining--;
        const p = vehicle.getPosition();
        const f = new THREE.Vector3(0, 0, -1).applyQuaternion(vehicle.getQuaternion());
        const yaw = Math.atan2(-f.x, -f.z);
        vehicle.teleport({ x: p.x, y: p.y + 1.15, z: p.z, yawRad: yaw }, false);
        return { used: true, message: 'Air Jack fired: Vehicle uprighted!' };
      }
      case 'traction_boards':
        slot.remaining--;
        vehicle.tractionBoardBoostSec = 10.0;
        return { used: true, message: 'Traction Boards deployed: +High Grip for 10s!' };
      case 'winch_pins': {
        const rec = roadblocks.drillWinchPin(targetPos.clone());
        if (!rec) return { used: false, message: 'Move at least 1.5m from existing winch pin' };
        slot.remaining--;
        onPinSent?.(targetPos.clone());
        return { used: true, message: 'Winch Pin Kit: Anchor pin placed!' };
      }
      case 'cave_flares': {
        const rec = roadblocks.placeBeacon(targetPos.clone());
        if (!rec) return { used: false, message: 'Move away from existing beacon to drop flare' };
        slot.remaining--;
        onBeaconSent?.(targetPos.clone());
        return { used: true, message: 'Cave Floodlight Flare lit!' };
      }
      case 'snatch_block':
        slot.remaining--;
        this.snatchBlockActive = true;
        return { used: true, message: 'Snatch Block rigged: 1.8x Winch Force active for this trial!' };
      case 'dynamite_pack': {
        const rb = roadblocks.findNearestRoadblock(targetPos, 8.0);
        if (!rb || rb.kind !== 'rockslide') {
          return { used: false, message: 'Stand near a rockslide roadblock to blast with Dynamite Pack' };
        }
        slot.remaining--;
        roadblocks.triggerClearRoadblock(rb.id, false);
        return { used: true, message: `Extra Dynamite Pack planted on ${rb.label}!` };
      }
    }
  }
}
