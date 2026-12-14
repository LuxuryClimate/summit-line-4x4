import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SpecialistRigId } from '../types';
import type { WinchAnchorPoint } from './provingGrounds';

export type RoadblockKind = 'rockslide' | 'timber' | 'gap';

export interface RoadblockStateSummary {
  id: string;
  kind: RoadblockKind;
  requiredRig: SpecialistRigId;
  label: string;
  x: number;
  y: number;
  z: number;
  cleared: boolean;
  fuseRemainingSec: number;
}

interface InternalRoadblock {
  id: string;
  kind: RoadblockKind;
  requiredRig: SpecialistRigId;
  label: string;
  actionLabel: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  span: number;
  cleared: boolean;
  fuseRemainingSec: number;
  blockerGroup: THREE.Group;
  blockerBody: RAPIER.RigidBody | null;
  fuseMesh: THREE.Mesh | null;
  postClearGroup: THREE.Group | null;
}

interface BlastParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
}

export interface DrilledPinRecord {
  x: number;
  y: number;
  z: number;
}

export interface PlacedBeaconRecord {
  x: number;
  y: number;
  z: number;
}

export interface WorldSyncSnapshot {
  clearedIds: string[];
  pins: DrilledPinRecord[];
  beacons: PlacedBeaconRecord[];
}

function normalizeAndTransform(
  geo: THREE.BufferGeometry,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1]
): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
      g.deleteAttribute(attr);
    }
  }
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2])),
    new THREE.Vector3(scale[0], scale[1], scale[2])
  );
  g.applyMatrix4(m);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  }
  return g;
}

/**
 * Manages destructible/clearable world roadblocks (Rockslides, Fallen Pines, Washout Gaps),
 * drilled rock winch pins, floodlight beacons, and detonation/bridge deployment effects.
 */
export class RoadblockManager {
  private readonly scene: THREE.Scene;
  private readonly world: RAPIER.World;
  private readonly anchors: WinchAnchorPoint[];
  private readonly roadblocks: InternalRoadblock[] = [];
  private readonly pendingBodyRemovals: RAPIER.RigidBody[] = [];
  private readonly blastParticles: BlastParticle[] = [];

  private readonly pinsGroup = new THREE.Group();
  private readonly drilledPins: DrilledPinRecord[] = [];
  private readonly beaconsGroup = new THREE.Group();
  private readonly placedBeacons: PlacedBeaconRecord[] = [];
  private readonly beaconLights: THREE.PointLight[] = [];

  private readonly rockMat = new THREE.MeshStandardMaterial({
    color: 0xb97a57,
    roughness: 0.9,
    metalness: 0.03,
  });
  private readonly barkMat = new THREE.MeshStandardMaterial({
    color: 0x5c3d28,
    roughness: 0.92,
    metalness: 0.0,
  });
  private readonly hazardMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0x92400e,
    emissiveIntensity: 0.45,
    roughness: 0.5,
  });
  private readonly bridgeSteelMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.42,
    metalness: 0.72,
  });

  onBlastCallback?: (label: string, kind: RoadblockKind) => void;

  constructor(
    scene: THREE.Scene,
    world: RAPIER.World,
    anchors: WinchAnchorPoint[],
    getHeightAt: (x: number, z: number) => number
  ) {
    this.scene = scene;
    this.world = world;
    this.anchors = anchors;

    scene.add(this.pinsGroup, this.beaconsGroup);

    const defs: Array<{
      id: string;
      kind: RoadblockKind;
      requiredRig: SpecialistRigId;
      label: string;
      actionLabel: string;
      x: number;
      z: number;
      yaw: number;
      span: number;
    }> = [
      {
        id: 'rockslide_canyon',
        kind: 'rockslide',
        requiredRig: 'driller',
        label: 'Slickrock Pass Rockslide',
        actionLabel: 'Drill & Plant Dynamite [E]',
        x: 38,
        z: -37,
        yaw: -Math.PI * 0.25,
        span: 6.0,
      },
      {
        id: 'rockslide_summit',
        kind: 'rockslide',
        requiredRig: 'driller',
        label: 'Upper Summit Chute Rockfall',
        actionLabel: 'Drill & Plant Dynamite [E]',
        x: 84,
        z: 86,
        yaw: Math.PI * 0.25,
        span: 6.4,
      },
      {
        id: 'timber_mud',
        kind: 'timber',
        requiredRig: 'forestry',
        label: 'Storm-Felled Giant Pines',
        actionLabel: 'Chainsaw & Clear Logs [E]',
        x: -34,
        z: -33,
        yaw: Math.PI * 0.25,
        span: 6.2,
      },
      {
        id: 'timber_ridge',
        kind: 'timber',
        requiredRig: 'forestry',
        label: 'Switchback Timber Deadfall',
        actionLabel: 'Chainsaw & Clear Logs [E]',
        x: 52,
        z: 54,
        yaw: Math.PI * 0.25,
        span: 6.2,
      },
      {
        id: 'gap_river',
        kind: 'gap',
        requiredRig: 'pioneer',
        label: 'Deep River Channel Crossing',
        actionLabel: 'Deploy Folding Bridge [E]',
        x: -56,
        z: 38,
        yaw: 0,
        span: 13.5,
      },
      {
        id: 'gap_moguls',
        kind: 'gap',
        requiredRig: 'pioneer',
        label: 'Mogul Washout Trench',
        actionLabel: 'Deploy Folding Bridge [E]',
        x: 48,
        z: 33,
        yaw: Math.PI * 0.5,
        span: 10.5,
      },
      {
        id: 'cave_entrance_rockfall',
        kind: 'rockslide',
        requiredRig: 'driller',
        label: 'Cavern Mouth Rockfall',
        actionLabel: 'Drill & Plant Dynamite [E]',
        x: 130,
        z: 0,
        yaw: Math.PI * 0.5,
        span: 6.4,
      },
      {
        id: 'cave_sump_bridge',
        kind: 'gap',
        requiredRig: 'pioneer',
        label: 'Cave Abyssal Sump Chasm',
        actionLabel: 'Deploy Folding Bridge [E]',
        x: 198,
        z: 0,
        yaw: Math.PI * 0.5,
        span: 15.0,
      },
      {
        id: 'crown_upper_rockslide',
        kind: 'rockslide',
        requiredRig: 'driller',
        label: 'Crown Headwall Rockslide',
        actionLabel: 'Drill & Plant Dynamite [E]',
        x: 176,
        z: 176,
        yaw: Math.PI * 0.25,
        span: 6.5,
      },
    ];

    for (const d of defs) {
      const y = getHeightAt(d.x, d.z);
      const endDx = Math.sin(d.yaw) * (d.span * 0.52);
      const endDz = Math.cos(d.yaw) * (d.span * 0.52);
      const bankAvgY =
        0.5 * (getHeightAt(d.x - endDx, d.z - endDz) + getHeightAt(d.x + endDx, d.z + endDz));
      const effectiveY = d.kind === 'gap' ? Math.max(y, bankAvgY) : y;
      const rb = this.buildRoadblock(d, effectiveY, getHeightAt);
      this.roadblocks.push(rb);
    }

    // Blast debris particle pool
    const pGeo = new THREE.DodecahedronGeometry(0.32, 0);
    for (let i = 0; i < 24; i++) {
      const m = new THREE.Mesh(pGeo, this.rockMat);
      m.visible = false;
      scene.add(m);
      this.blastParticles.push({ mesh: m, vel: new THREE.Vector3(), life: 0 });
    }
  }

  private buildRoadblock(
    d: {
      id: string;
      kind: RoadblockKind;
      requiredRig: SpecialistRigId;
      label: string;
      actionLabel: string;
      x: number;
      z: number;
      yaw: number;
      span: number;
    },
    y: number,
    getHeightAt: (x: number, z: number) => number
  ): InternalRoadblock {
    const grp = new THREE.Group();
    grp.position.set(d.x, y, d.z);
    grp.rotation.y = d.yaw;

    let body: RAPIER.RigidBody | null = null;
    let fuseMesh: THREE.Mesh | null = null;

    if (d.kind === 'rockslide') {
      const parts: THREE.BufferGeometry[] = [];
      const baseRock = new THREE.DodecahedronGeometry(1.0, 1);
      for (const [rx, ry, rz, sx, sy, sz] of [
        [-1.4, 0.75, 0.1, 1.4, 1.05, 1.2],
        [0.0, 1.1, -0.2, 1.7, 1.35, 1.4],
        [1.5, 0.8, 0.15, 1.35, 1.0, 1.2],
        [-0.6, 1.55, 0.25, 1.0, 0.85, 0.9],
      ] as Array<[number, number, number, number, number, number]>) {
        parts.push(normalizeAndTransform(baseRock, [rx, ry, rz], [rx, ry, rz], [sx, sy, sz]));
      }
      const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, this.rockMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      grp.add(mesh);

      fuseMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.26, 0.35),
        new THREE.MeshStandardMaterial({
          color: 0xef4444,
          emissive: 0xdc2626,
          emissiveIntensity: 1.5,
        })
      );
      fuseMesh.position.set(0, 1.65, 1.15);
      fuseMesh.visible = false;
      grp.add(fuseMesh);

      body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(d.x, y + 0.95, d.z)
          .setRotation({
            x: 0,
            y: Math.sin(d.yaw * 0.5),
            z: 0,
            w: Math.cos(d.yaw * 0.5),
          })
      );
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(2.8, 1.1, 1.4).setFriction(0.9), body);
    } else if (d.kind === 'timber') {
      const parts: THREE.BufferGeometry[] = [];
      const logGeo = new THREE.CylinderGeometry(0.42, 0.48, 6.4, 10);
      parts.push(normalizeAndTransform(logGeo, [0, 0.42, 0.1], [0, 0, Math.PI / 2]));
      parts.push(normalizeAndTransform(logGeo, [0.2, 0.92, -0.35], [0.06, 0.08, Math.PI / 2], [0.85, 0.9, 0.85]));
      parts.push(normalizeAndTransform(logGeo, [-0.1, 0.38, -0.85], [0, -0.05, Math.PI / 2], [0.75, 0.88, 0.75]));
      const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, this.barkMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      grp.add(mesh);

      body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(d.x, y + 0.62, d.z)
          .setRotation({
            x: 0,
            y: Math.sin(d.yaw * 0.5),
            z: 0,
            w: Math.cos(d.yaw * 0.5),
          })
      );
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(3.2, 0.75, 1.1).setFriction(0.85), body);
    } else {
      // Gap hazard pylons marking where Pioneer deploys a modular span bridge
      const deckY = Math.max(y, getHeightAt(d.x, d.z)) + 0.15;
      grp.position.set(d.x, deckY, d.z);
      const parts: THREE.BufferGeometry[] = [];
      const post = new THREE.CylinderGeometry(0.11, 0.14, 1.8, 8);
      for (const sx of [-1.75, 1.75]) {
        for (const sz of [-d.span * 0.42, d.span * 0.42]) {
          parts.push(normalizeAndTransform(post, [sx, 0.9, sz]));
        }
      }
      const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, this.hazardMat);
      grp.add(mesh);
    }

    this.scene.add(grp);

    return {
      id: d.id,
      kind: d.kind,
      requiredRig: d.requiredRig,
      label: d.label,
      actionLabel: d.actionLabel,
      x: d.x,
      y: d.kind === 'gap' ? Math.max(y, getHeightAt(d.x, d.z)) : y,
      z: d.z,
      yaw: d.yaw,
      span: d.span,
      cleared: false,
      fuseRemainingSec: 0,
      blockerGroup: grp,
      blockerBody: body,
      fuseMesh,
      postClearGroup: null,
    };
  }

  findNearestRoadblock(
    pos: THREE.Vector3,
    maxDist = 6.2
  ): RoadblockStateSummary | null {
    let best: { rb: InternalRoadblock; dist: number } | null = null;
    for (const rb of this.roadblocks) {
      if (rb.cleared) continue;
      // For bridges, allow attaching near either bank entrance as well as center
      const dCenter = Math.hypot(pos.x - rb.x, pos.z - rb.z);
      const effectiveDist = rb.kind === 'gap' ? Math.max(0, dCenter - rb.span * 0.36) : dCenter;
      if (effectiveDist <= maxDist && (!best || effectiveDist < best.dist)) {
        best = { rb, dist: effectiveDist };
      }
    }
    if (!best) return null;
    const r = best.rb;
    return {
      id: r.id,
      kind: r.kind,
      requiredRig: r.requiredRig,
      label: r.label,
      x: r.x,
      y: r.y,
      z: r.z,
      cleared: r.cleared,
      fuseRemainingSec: r.fuseRemainingSec,
    };
  }

  getActionLabel(id: string): string {
    return this.roadblocks.find((r) => r.id === id)?.actionLabel || 'Clear Obstacle [E]';
  }

  getRoadblockStates(): RoadblockStateSummary[] {
    return this.roadblocks.map((r) => ({
      id: r.id,
      kind: r.kind,
      requiredRig: r.requiredRig,
      label: r.label,
      x: r.x,
      y: r.y,
      z: r.z,
      cleared: r.cleared,
      fuseRemainingSec: r.fuseRemainingSec,
    }));
  }

  triggerClearRoadblock(id: string, byRemote = false): boolean {
    const rb = this.roadblocks.find((r) => r.id === id);
    if (!rb || rb.cleared) return false;

    if (rb.kind === 'rockslide' && !byRemote) {
      if (rb.fuseRemainingSec > 0) return false;
      rb.fuseRemainingSec = 2.4;
      if (rb.fuseMesh) rb.fuseMesh.visible = true;
      return true;
    }

    this.completeClear(rb, !byRemote);
    return true;
  }

  private completeClear(rb: InternalRoadblock, spawnFx: boolean): void {
    if (rb.cleared) return;
    rb.cleared = true;
    rb.fuseRemainingSec = 0;

    if (rb.kind !== 'gap') {
      rb.blockerGroup.visible = false;
    } else {
      // Keep outer pylons visible as bridge approach guides
    }

    if (rb.blockerBody) {
      this.pendingBodyRemovals.push(rb.blockerBody);
      rb.blockerBody = null;
    }

    if (rb.kind === 'timber') {
      // Spawn cleared cut side-logs off the trail shoulder
      const side = new THREE.Group();
      side.position.set(rb.x, rb.y, rb.z);
      side.rotation.y = rb.yaw;
      const g = new THREE.CylinderGeometry(0.36, 0.4, 2.5, 8);
      const parts = [
        normalizeAndTransform(g, [-4.3, 0.36, 0], [Math.PI / 2, 0.15, 0]),
        normalizeAndTransform(g, [4.3, 0.36, 0.2], [Math.PI / 2, -0.2, 0]),
      ];
      side.add(new THREE.Mesh(mergeGeometries(parts, false)!, this.barkMat));
      this.scene.add(side);
      rb.postClearGroup = side;
    } else if (rb.kind === 'gap') {
      this.deployBridgeMeshAndCollider(rb);
    }

    if (spawnFx && rb.kind === 'rockslide') {
      for (const p of this.blastParticles) {
        p.mesh.position.set(
          rb.x + (Math.random() - 0.5) * 3.0,
          rb.y + 0.8 + Math.random() * 1.2,
          rb.z + (Math.random() - 0.5) * 2.0
        );
        p.vel.set(
          (Math.random() - 0.5) * 14,
          6 + Math.random() * 10,
          (Math.random() - 0.5) * 14
        );
        p.life = 1.1 + Math.random() * 0.5;
        p.mesh.visible = true;
      }
    }

    this.onBlastCallback?.(rb.label, rb.kind);
  }

  private deployBridgeMeshAndCollider(rb: InternalRoadblock): void {
    const deckY = rb.y + 0.65;
    const bridgeGrp = new THREE.Group();
    bridgeGrp.position.set(rb.x, deckY, rb.z);
    bridgeGrp.rotation.y = rb.yaw;

    const parts: THREE.BufferGeometry[] = [];
    // Twin steel deck tread tracks + center cross-ties + sloped entry/exit ramps
    const track = new THREE.BoxGeometry(1.15, 0.22, rb.span);
    parts.push(normalizeAndTransform(track, [-0.95, 0, 0]));
    parts.push(normalizeAndTransform(track, [0.95, 0, 0]));
    const rail = new THREE.BoxGeometry(0.14, 0.36, rb.span);
    parts.push(normalizeAndTransform(rail, [-1.62, 0.16, 0]));
    parts.push(normalizeAndTransform(rail, [1.62, 0.16, 0]));
    const tie = new THREE.BoxGeometry(3.2, 0.14, 0.28);
    const tieCount = 6;
    for (let i = 0; i < tieCount; i++) {
      const zOff = -rb.span * 0.45 + (i / (tieCount - 1)) * rb.span * 0.9;
      parts.push(normalizeAndTransform(tie, [0, -0.06, zOff]));
    }
    const ramp = new THREE.BoxGeometry(3.15, 0.18, 2.4);
    parts.push(normalizeAndTransform(ramp, [0, -0.28, -rb.span * 0.5 - 1.05], [0.24, 0, 0]));
    parts.push(normalizeAndTransform(ramp, [0, -0.28, rb.span * 0.5 + 1.05], [-0.24, 0, 0]));

    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, this.bridgeSteelMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bridgeGrp.add(mesh);
    this.scene.add(bridgeGrp);
    rb.postClearGroup = bridgeGrp;

    // Rapier fixed colliders for deck + entry/exit ramps
    const qY = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rb.yaw);
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(rb.x, deckY, rb.z)
        .setRotation({ x: qY.x, y: qY.y, z: qY.z, w: qY.w })
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(1.65, 0.14, rb.span * 0.5).setFriction(1.1),
      body
    );

    const qFront = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.24, 0, 0));
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(1.6, 0.12, 1.25)
        .setTranslation(0, -0.28, -rb.span * 0.5 - 1.05)
        .setRotation({ x: qFront.x, y: qFront.y, z: qFront.z, w: qFront.w })
        .setFriction(1.05),
      body
    );
    const qBack = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.24, 0, 0));
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(1.6, 0.12, 1.25)
        .setTranslation(0, -0.28, rb.span * 0.5 + 1.05)
        .setRotation({ x: qBack.x, y: qBack.y, z: qBack.z, w: qBack.w })
        .setFriction(1.05),
      body
    );
  }

  drillWinchPin(pos: THREE.Vector3): DrilledPinRecord | null {
    // Avoid duplicating near identical spot
    for (const p of this.drilledPins) {
      if (Math.hypot(p.x - pos.x, p.z - pos.z) < 1.2) return null;
    }
    if (this.drilledPins.length >= 16) {
      this.drilledPins.shift();
      this.pinsGroup.children.shift();
    }

    const stakeParts: THREE.BufferGeometry[] = [];
    stakeParts.push(normalizeAndTransform(new THREE.CylinderGeometry(0.06, 0.04, 0.8, 8), [0, 0.3, 0]));
    stakeParts.push(normalizeAndTransform(new THREE.TorusGeometry(0.14, 0.035, 8, 12), [0, 0.68, 0]));
    const pinMesh = new THREE.Mesh(
      mergeGeometries(stakeParts, false)!,
      new THREE.MeshStandardMaterial({
        color: 0xf97316,
        emissive: 0xea580c,
        emissiveIntensity: 0.75,
        metalness: 0.6,
        roughness: 0.35,
      })
    );
    pinMesh.position.copy(pos);
    this.pinsGroup.add(pinMesh);

    const rec: DrilledPinRecord = { x: pos.x, y: pos.y, z: pos.z };
    this.drilledPins.push(rec);
    this.anchors.push({
      label: 'Drilled Winch Pin',
      x: pos.x,
      y: pos.y + 0.65,
      z: pos.z,
    });
    return rec;
  }

  placeBeacon(pos: THREE.Vector3): PlacedBeaconRecord | null {
    for (const b of this.placedBeacons) {
      if (Math.hypot(b.x - pos.x, b.z - pos.z) < 1.5) return null;
    }
    if (this.placedBeacons.length >= 10) {
      this.placedBeacons.shift();
      this.beaconsGroup.children.shift();
      this.beaconLights.shift();
    }

    const beaconGrp = new THREE.Group();
    beaconGrp.position.copy(pos);
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.22, 0.65, 8),
      new THREE.MeshStandardMaterial({
        color: 0x0ea5e9,
        emissive: 0x38bdf8,
        emissiveIntensity: 2.2,
      })
    );
    body.position.y = 0.32;
    beaconGrp.add(body);

    const ptLight = new THREE.PointLight(0xe0f2fe, 14, 26, 1.5);
    ptLight.position.y = 0.78;
    beaconGrp.add(ptLight);

    this.beaconsGroup.add(beaconGrp);
    this.beaconLights.push(ptLight);

    const rec: PlacedBeaconRecord = { x: pos.x, y: pos.y, z: pos.z };
    this.placedBeacons.push(rec);
    return rec;
  }

  getSyncSnapshot(): WorldSyncSnapshot {
    return {
      clearedIds: this.roadblocks.filter((r) => r.cleared).map((r) => r.id),
      pins: [...this.drilledPins],
      beacons: [...this.placedBeacons],
    };
  }

  applySyncSnapshot(snap: WorldSyncSnapshot): void {
    for (const id of snap.clearedIds) {
      this.triggerClearRoadblock(id, true);
    }
    for (const p of snap.pins) {
      this.drillWinchPin(new THREE.Vector3(p.x, p.y, p.z));
    }
    for (const b of snap.beacons) {
      this.placeBeacon(new THREE.Vector3(b.x, b.y, b.z));
    }
  }

  update(dt: number, timeSec: number, isDark: boolean): RoadblockStateSummary | null {
    // Safe deferred removal outside physics step
    while (this.pendingBodyRemovals.length > 0) {
      const b = this.pendingBodyRemovals.pop()!;
      this.world.removeRigidBody(b);
    }

    let activeFuse: RoadblockStateSummary | null = null;
    for (const rb of this.roadblocks) {
      if (rb.fuseRemainingSec > 0 && !rb.cleared) {
        rb.fuseRemainingSec = Math.max(0, rb.fuseRemainingSec - dt);
        if (rb.fuseMesh) {
          const pulse = Math.sin(timeSec * 18) > 0 ? 3.2 : 0.4;
          (rb.fuseMesh.material as THREE.MeshStandardMaterial).emissiveIntensity = pulse;
        }
        activeFuse = {
          id: rb.id,
          kind: rb.kind,
          requiredRig: rb.requiredRig,
          label: rb.label,
          x: rb.x,
          y: rb.y,
          z: rb.z,
          cleared: rb.cleared,
          fuseRemainingSec: rb.fuseRemainingSec,
        };
        if (rb.fuseRemainingSec <= 0) {
          this.completeClear(rb, true);
        }
      }
    }

    for (const l of this.beaconLights) {
      l.visible = isDark;
      l.intensity = isDark ? 16 : 0;
    }

    for (const p of this.blastParticles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 18 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += dt * 4;
      p.mesh.rotation.z += dt * 3;
    }

    return activeFuse;
  }
}
