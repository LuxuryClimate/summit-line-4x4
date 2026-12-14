import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { SpecialistRigId, WheelId } from '../types';
import { TrailScoutVisual } from './trailScoutMesh';
import { buildDriverFigureGroup } from '../player/onFootController';

export interface RemotePosePacket {
  type: 'pose';
  peerId: string;
  name: string;
  colorHex: number;
  rigId?: SpecialistRigId;
  p: [number, number, number];
  q: [number, number, number, number];
  wheels: Array<{
    id: WheelId;
    h: [number, number, number];
    st: number;
    sp: number;
  }>;
  hl: boolean;
  br: boolean;
  rv: boolean;
  spd: number;
  winch?: { tx: number; ty: number; tz: number } | null;
  foot?: { p: [number, number, number]; yaw: number } | null;
}

interface RemotePeerEntry {
  peerId: string;
  name: string;
  colorHex: number;
  rigId: SpecialistRigId;
  visual: TrailScoutVisual;
  footGroup: THREE.Group;
  nameSprite: THREE.Sprite;
  winchLine: THREE.Line;
  colliderBody: RAPIER.RigidBody;
  targetPos: THREE.Vector3;
  targetQuat: THREE.Quaternion;
  smoothPos: THREE.Vector3;
  smoothQuat: THREE.Quaternion;
  targetWheels: Array<{
    id: WheelId;
    hubPos: THREE.Vector3;
    steerAngleRad: number;
    spinAngleRad: number;
  }>;
  headlightsOn: boolean;
  braking: boolean;
  reversing: boolean;
  speedKmh: number;
  winchTarget: THREE.Vector3 | null;
  footPos: THREE.Vector3 | null;
  footYaw: number;
  lastHeardMs: number;
}

function createCallsignSprite(label: string, colorHex: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = 'rgba(10, 15, 24, 0.78)';
  ctx.strokeStyle = `#${colorHex.toString(16).padStart(6, '0')}`;
  ctx.lineWidth = 4;

  const r = 14;
  ctx.beginPath();
  ctx.moveTo(r + 6, 8);
  ctx.lineTo(250 - r, 8);
  ctx.quadraticCurveTo(250, 8, 250, 8 + r);
  ctx.lineTo(250, 56 - r);
  ctx.quadraticCurveTo(250, 56, 250 - r, 56);
  ctx.lineTo(6 + r, 56);
  ctx.quadraticCurveTo(6, 56, 6, 56 - r);
  ctx.lineTo(6, 8 + r);
  ctx.quadraticCurveTo(6, 8, 6 + r, 8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label.slice(0, 16), 128, 33);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.4, 0.6, 1);
  return sprite;
}

/**
 * Renders synchronized remote friends with full 3D TrailScout rigs, callsign badges,
 * kinematic collision hulls (so squads can bump/push), and remote winch cables.
 */
export class RemotePlayerManager {
  private readonly peers = new Map<string, RemotePeerEntry>();
  private readonly scene: THREE.Scene;
  private readonly world: RAPIER.World;

  constructor(scene: THREE.Scene, world: RAPIER.World) {
    this.scene = scene;
    this.world = world;
  }

  ingestPose(pkt: RemotePosePacket): void {
    let entry = this.peers.get(pkt.peerId);
    if (!entry) {
      const visual = new TrailScoutVisual(this.scene);
      visual.setBodyColor(pkt.colorHex);
      const rigId: SpecialistRigId = pkt.rigId ?? 'driller';
      visual.setSpecialistRig(rigId);

      const footFig = buildDriverFigureGroup(pkt.colorHex);
      footFig.group.visible = false;
      this.scene.add(footFig.group);

      const nameSprite = createCallsignSprite(pkt.name, pkt.colorHex);
      this.scene.add(nameSprite);

      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(),
        new THREE.Vector3(),
      ]);
      const winchLine = new THREE.Line(
        lineGeo,
        new THREE.LineBasicMaterial({ color: 0x38bdf8 })
      );
      winchLine.visible = false;
      this.scene.add(winchLine);

      const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
        pkt.p[0],
        pkt.p[1],
        pkt.p[2]
      );
      const colliderBody = this.world.createRigidBody(bodyDesc);
      const colDesc = RAPIER.ColliderDesc.cuboid(0.95, 0.56, 2.02)
        .setTranslation(0, 0.12, 0)
        .setFriction(0.6);
      this.world.createCollider(colDesc, colliderBody);

      const initPos = new THREE.Vector3(pkt.p[0], pkt.p[1], pkt.p[2]);
      const initQuat = new THREE.Quaternion(pkt.q[0], pkt.q[1], pkt.q[2], pkt.q[3]);

      entry = {
        peerId: pkt.peerId,
        name: pkt.name,
        colorHex: pkt.colorHex,
        rigId,
        visual,
        footGroup: footFig.group,
        nameSprite,
        winchLine,
        colliderBody,
        targetPos: initPos.clone(),
        targetQuat: initQuat.clone(),
        smoothPos: initPos.clone(),
        smoothQuat: initQuat.clone(),
        targetWheels: [],
        headlightsOn: pkt.hl,
        braking: pkt.br,
        reversing: pkt.rv,
        speedKmh: pkt.spd,
        winchTarget: null,
        footPos: null,
        footYaw: 0,
        lastHeardMs: performance.now(),
      };
      this.peers.set(pkt.peerId, entry);
    }

    if (entry.name !== pkt.name) {
      entry.name = pkt.name;
      this.scene.remove(entry.nameSprite);
      entry.nameSprite.material.map?.dispose();
      entry.nameSprite.material.dispose();
      entry.nameSprite = createCallsignSprite(pkt.name, pkt.colorHex);
      this.scene.add(entry.nameSprite);
    }

    if (entry.colorHex !== pkt.colorHex) {
      entry.colorHex = pkt.colorHex;
      entry.visual.setBodyColor(pkt.colorHex);
    }

    const nextRig: SpecialistRigId = pkt.rigId ?? 'driller';
    if (entry.rigId !== nextRig) {
      entry.rigId = nextRig;
      entry.visual.setSpecialistRig(nextRig);
    }

    entry.targetPos.set(pkt.p[0], pkt.p[1], pkt.p[2]);
    entry.targetQuat.set(pkt.q[0], pkt.q[1], pkt.q[2], pkt.q[3]);
    entry.headlightsOn = pkt.hl;
    entry.braking = pkt.br;
    entry.reversing = pkt.rv;
    entry.speedKmh = pkt.spd;
    entry.winchTarget = pkt.winch
      ? new THREE.Vector3(pkt.winch.tx, pkt.winch.ty, pkt.winch.tz)
      : null;
    entry.footPos = pkt.foot
      ? new THREE.Vector3(pkt.foot.p[0], pkt.foot.p[1], pkt.foot.p[2])
      : null;
    entry.footYaw = pkt.foot?.yaw ?? 0;
    entry.lastHeardMs = performance.now();

    entry.targetWheels = pkt.wheels.map((w) => ({
      id: w.id,
      hubPos: new THREE.Vector3(w.h[0], w.h[1], w.h[2]),
      steerAngleRad: w.st,
      spinAngleRad: w.sp,
    }));
  }

  removePeer(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    entry.visual.dispose();
    this.scene.remove(entry.footGroup);
    this.scene.remove(entry.nameSprite);
    entry.nameSprite.material.map?.dispose();
    entry.nameSprite.material.dispose();
    this.scene.remove(entry.winchLine);
    entry.winchLine.geometry.dispose();
    (entry.winchLine.material as THREE.Material).dispose();
    this.world.removeRigidBody(entry.colliderBody);
    this.peers.delete(peerId);
  }

  clear(): void {
    for (const id of [...this.peers.keys()]) {
      this.removePeer(id);
    }
  }

  getRemoteList(): Array<{ peerId: string; name: string; pos: THREE.Vector3; quat: THREE.Quaternion }> {
    const out: Array<{ peerId: string; name: string; pos: THREE.Vector3; quat: THREE.Quaternion }> = [];
    for (const p of this.peers.values()) {
      out.push({
        peerId: p.peerId,
        name: p.name,
        pos: p.smoothPos.clone(),
        quat: p.smoothQuat.clone(),
      });
    }
    return out;
  }

  getPeerPose(peerId: string): { pos: THREE.Vector3; quat: THREE.Quaternion; name: string } | null {
    const p = this.peers.get(peerId);
    if (!p) return null;
    return { pos: p.smoothPos.clone(), quat: p.smoothQuat.clone(), name: p.name };
  }

  getPeerCount(): number {
    return this.peers.size;
  }

  update(dt: number, isDark: boolean): void {
    const now = performance.now();
    const alpha = Math.min(1, dt * 16);

    for (const [peerId, entry] of this.peers) {
      if (now - entry.lastHeardMs > 12000) {
        this.removePeer(peerId);
        continue;
      }

      if (entry.smoothPos.distanceToSquared(entry.targetPos) > 144) {
        entry.smoothPos.copy(entry.targetPos);
        entry.smoothQuat.copy(entry.targetQuat);
      } else {
        entry.smoothPos.lerp(entry.targetPos, alpha);
        entry.smoothQuat.slerp(entry.targetQuat, alpha);
      }

      entry.colliderBody.setNextKinematicTranslation({
        x: entry.smoothPos.x,
        y: entry.smoothPos.y,
        z: entry.smoothPos.z,
      });
      entry.colliderBody.setNextKinematicRotation({
        x: entry.smoothQuat.x,
        y: entry.smoothQuat.y,
        z: entry.smoothQuat.z,
        w: entry.smoothQuat.w,
      });

      entry.visual.applyRemotePose(
        entry.smoothPos,
        entry.smoothQuat,
        entry.targetWheels,
        entry.headlightsOn,
        entry.braking,
        entry.reversing,
        entry.speedKmh,
        dt,
        isDark
      );

      if (entry.footPos) {
        entry.footGroup.visible = true;
        entry.footGroup.position.copy(entry.footPos);
        entry.footGroup.rotation.y = entry.footYaw;
        entry.nameSprite.position.set(entry.footPos.x, entry.footPos.y + 2.05, entry.footPos.z);
      } else {
        entry.footGroup.visible = false;
        entry.nameSprite.position.set(entry.smoothPos.x, entry.smoothPos.y + 1.85, entry.smoothPos.z);
      }

      if (entry.winchTarget) {
        const fairlead = new THREE.Vector3(0, 0.02, -2.02)
          .applyQuaternion(entry.smoothQuat)
          .add(entry.smoothPos);
        const posAttr = entry.winchLine.geometry.getAttribute('position') as THREE.BufferAttribute;
        posAttr.setXYZ(0, fairlead.x, fairlead.y, fairlead.z);
        posAttr.setXYZ(1, entry.winchTarget.x, entry.winchTarget.y, entry.winchTarget.z);
        posAttr.needsUpdate = true;
        entry.winchLine.visible = true;
      } else {
        entry.winchLine.visible = false;
      }
    }
  }
}
