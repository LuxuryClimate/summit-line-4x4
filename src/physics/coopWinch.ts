import * as THREE from 'three';
import type { Vehicle4x4 } from './vehicle4x4';
import type { WinchAnchorPoint } from '../world/provingGrounds';
import type { RemotePlayerManager } from '../vehicles/remoteVehicle';

export interface WinchHudStatus {
  attached: boolean;
  targetLabel: string;
  distanceM: number;
  cableLengthM: number;
  tensionPct: number;
  isPeerTarget: boolean;
  reeling: boolean;
  slacking: boolean;
  canAttachLabel: string | null;
}

export interface WinchConfigOverrides {
  maxRangeM: number;
  pullMul: number;
  autonomous: boolean;
  bumperBroken: boolean;
  snatchBlockActive: boolean;
}

const DEFAULT_WINCH_CFG: WinchConfigOverrides = {
  maxRangeM: 28,
  pullMul: 1.0,
  autonomous: false,
  bumperBroken: false,
  snatchBlockActive: false,
};
const FAIRLEAD_LOCAL = new THREE.Vector3(0, 0.02, -2.02);

/**
 * Co-op tow, recovery, and rollover-flip winch.
 * - `[G]` attaches to the nearest squad truck (within 28m) or nearest tree/boulder anchor.
 * - `[V]` reels in cable, pulling heavy loads AND applying roll-recovery torque when pulling a friend.
 * - `[B]` pays out slack.
 */
export class CoopWinchController {
  private readonly line: THREE.Line;
  private attachedType: 'none' | 'peer' | 'anchor' = 'none';
  private targetPeerId = '';
  private targetAnchor: WinchAnchorPoint | null = null;
  private targetWorldPos = new THREE.Vector3();
  private cableLength = 0;
  private lastTensionPct = 0;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const mat = new THREE.LineBasicMaterial({ color: 0xf59e0b });
    this.line = new THREE.Line(geo, mat);
    this.line.visible = false;
    this.line.frustumCulled = false;
    scene.add(this.line);
  }

  getActiveTargetWorld(): { tx: number; ty: number; tz: number } | null {
    if (this.attachedType === 'none') return null;
    return {
      tx: this.targetWorldPos.x,
      ty: this.targetWorldPos.y,
      tz: this.targetWorldPos.z,
    };
  }

  release(): void {
    this.attachedType = 'none';
    this.targetPeerId = '';
    this.targetAnchor = null;
    this.lastTensionPct = 0;
    this.line.visible = false;
  }

  private findBestCandidate(
    fairleadWorld: THREE.Vector3,
    remotes: RemotePlayerManager,
    anchors: WinchAnchorPoint[],
    maxRangeM: number
  ):
    | { kind: 'peer'; peerId: string; label: string; pos: THREE.Vector3; dist: number }
    | { kind: 'anchor'; anchor: WinchAnchorPoint; label: string; pos: THREE.Vector3; dist: number }
    | null {
    let bestPeer: { peerId: string; name: string; pos: THREE.Vector3; dist: number } | null = null;
    for (const r of remotes.getRemoteList()) {
      const hook = new THREE.Vector3(0, 0.45, 0).applyQuaternion(r.quat).add(r.pos);
      const dist = fairleadWorld.distanceTo(hook);
      if (dist <= maxRangeM && (!bestPeer || dist < bestPeer.dist)) {
        bestPeer = { peerId: r.peerId, name: r.name, pos: hook, dist };
      }
    }
    if (bestPeer) {
      return {
        kind: 'peer',
        peerId: bestPeer.peerId,
        label: `Convoy Rig: ${bestPeer.name}`,
        pos: bestPeer.pos,
        dist: bestPeer.dist,
      };
    }

    let bestAnchor: { anchor: WinchAnchorPoint; pos: THREE.Vector3; dist: number } | null = null;
    for (const a of anchors) {
      const p = new THREE.Vector3(a.x, a.y, a.z);
      const dist = fairleadWorld.distanceTo(p);
      if (dist <= maxRangeM && (!bestAnchor || dist < bestAnchor.dist)) {
        bestAnchor = { anchor: a, pos: p, dist };
      }
    }
    if (bestAnchor) {
      return {
        kind: 'anchor',
        anchor: bestAnchor.anchor,
        label: bestAnchor.anchor.label,
        pos: bestAnchor.pos,
        dist: bestAnchor.dist,
      };
    }

    return null;
  }

  update(
    dt: number,
    vehicle: Vehicle4x4,
    remotes: RemotePlayerManager,
    anchors: WinchAnchorPoint[],
    togglePressed: boolean,
    reelHeld: boolean,
    slackHeld: boolean,
    sendPeerImpulse: (
      targetId: string,
      ix: number,
      iy: number,
      iz: number,
      ax: number,
      ay: number,
      az: number
    ) => void,
    cfg: WinchConfigOverrides = DEFAULT_WINCH_CFG
  ): WinchHudStatus {
    const pos = vehicle.getPosition();
    const quat = vehicle.getQuaternion();
    const fairleadWorld = FAIRLEAD_LOCAL.clone().applyQuaternion(quat).add(pos);

    if (togglePressed) {
      if (this.attachedType !== 'none') {
        this.release();
      } else {
        const cand = this.findBestCandidate(fairleadWorld, remotes, anchors, cfg.maxRangeM);
        if (cand) {
          if (cand.kind === 'peer') {
            this.attachedType = 'peer';
            this.targetPeerId = cand.peerId;
            this.targetAnchor = null;
          } else {
            this.attachedType = 'anchor';
            this.targetPeerId = '';
            this.targetAnchor = cand.anchor;
          }
          this.targetWorldPos.copy(cand.pos);
          this.cableLength = Math.max(2.0, cand.dist);
        }
      }
    }

    if (this.attachedType === 'none') {
      const preview = this.findBestCandidate(fairleadWorld, remotes, anchors, cfg.maxRangeM);
      return {
        attached: false,
        targetLabel: '',
        distanceM: 0,
        cableLengthM: 0,
        tensionPct: 0,
        isPeerTarget: false,
        reeling: false,
        slacking: false,
        canAttachLabel: preview ? `${preview.label} (${preview.dist.toFixed(0)}m)` : null,
      };
    }

    let peerName = '';
    let peerRollQuat: THREE.Quaternion | null = null;
    if (this.attachedType === 'peer') {
      const peerPose = remotes.getPeerPose(this.targetPeerId);
      if (!peerPose) {
        this.release();
        return {
          attached: false,
          targetLabel: '',
          distanceM: 0,
          cableLengthM: 0,
          tensionPct: 0,
          isPeerTarget: false,
          reeling: false,
          slacking: false,
          canAttachLabel: null,
        };
      }
      peerName = peerPose.name;
      peerRollQuat = peerPose.quat;
      // Attach slightly high (+0.55m) on the target rig's roof/cage so pulling helps upright rolled rigs!
      this.targetWorldPos.set(0, 0.55, 0).applyQuaternion(peerPose.quat).add(peerPose.pos);
    } else if (this.targetAnchor) {
      this.targetWorldPos.set(this.targetAnchor.x, this.targetAnchor.y, this.targetAnchor.z);
    }

    const delta = this.targetWorldPos.clone().sub(fairleadWorld);
    const dist = delta.length();
    if (dist > cfg.maxRangeM + 10) {
      this.release();
      return {
        attached: false,
        targetLabel: '',
        distanceM: 0,
        cableLengthM: 0,
        tensionPct: 0,
        isPeerTarget: false,
        reeling: false,
        slacking: false,
        canAttachLabel: null,
      };
    }

    const canPowerReel = !vehicle.drivetrain.stalled || cfg.autonomous;
    if (reelHeld && canPowerReel) {
      this.cableLength = Math.max(1.8, this.cableLength - dt * 4.8 * (cfg.bumperBroken ? 0.65 : 1.0));
    } else if (slackHeld) {
      this.cableLength = Math.min(cfg.maxRangeM + 4, this.cableLength + dt * 5.2);
    }

    const dir = dist > 0.01 ? delta.clone().divideScalar(dist) : new THREE.Vector3(0, 0, -1);
    let tensionN = 0;

    if (dist > this.cableLength || (reelHeld && canPowerReel)) {
      const stretch = Math.max(0, dist - this.cableLength);
      const totalMul =
        cfg.pullMul *
        (cfg.snatchBlockActive ? 1.8 : 1.0) *
        (cfg.bumperBroken ? 0.65 : 1.0);
      const reelAssist = reelHeld && canPowerReel ? 16500 * totalMul : 0;
      const pullN = Math.min(58000, stretch * 18500 * totalMul + reelAssist);
      tensionN = pullN;

      // Apply local winch pull impulse at fairlead
      const localShare = this.attachedType === 'peer' ? 0.52 : 1.0;
      const impulseMag = pullN * localShare * dt;
      vehicle.chassisBody.applyImpulseAtPoint(
        { x: dir.x * impulseMag, y: dir.y * impulseMag, z: dir.z * impulseMag },
        { x: fairleadWorld.x, y: fairleadWorld.y, z: fairleadWorld.z },
        true
      );

      // If hooked to a teammate, transmit counter-pull & roof uprighting impulse to peer!
      if (this.attachedType === 'peer' && pullN > 400) {
        const peerShare = (pullN * 0.72 + (reelHeld ? 4200 : 0)) * dt;
        // Include a gentle upward recovery component if the peer is tilted past ~40 deg
        let flipLift = 0;
        if (peerRollQuat) {
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(peerRollQuat);
          if (up.y < 0.75) {
            flipLift = 3200 * dt;
          }
        }
        sendPeerImpulse(
          this.targetPeerId,
          -dir.x * peerShare,
          -dir.y * peerShare + flipLift,
          -dir.z * peerShare,
          this.targetWorldPos.x,
          this.targetWorldPos.y,
          this.targetWorldPos.z
        );
      }
    }

    this.lastTensionPct = Math.min(100, Math.round((tensionN / 28000) * 100));

    // Update 3D cable line color + geometry
    const posAttr = this.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    posAttr.setXYZ(0, fairleadWorld.x, fairleadWorld.y, fairleadWorld.z);
    posAttr.setXYZ(1, this.targetWorldPos.x, this.targetWorldPos.y, this.targetWorldPos.z);
    posAttr.needsUpdate = true;

    const lineMat = this.line.material as THREE.LineBasicMaterial;
    lineMat.color.setHex(
      this.lastTensionPct > 75 ? 0xef4444 : this.attachedType === 'peer' ? 0x38bdf8 : 0xf59e0b
    );
    this.line.visible = true;

    return {
      attached: true,
      targetLabel:
        this.attachedType === 'peer'
          ? `Friend: ${peerName}`
          : this.targetAnchor?.label || 'Terrain Anchor',
      distanceM: dist,
      cableLengthM: this.cableLength,
      tensionPct: this.lastTensionPct,
      isPeerTarget: this.attachedType === 'peer',
      reeling: reelHeld,
      slacking: slackHeld,
      canAttachLabel: null,
    };
  }
}
