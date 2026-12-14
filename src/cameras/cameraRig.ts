import * as THREE from 'three';
import type { CameraMode, DriverInputState } from '../types';
import { getTerrainHeight } from '../world/provingGrounds';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly droneMesh: THREE.Group;

  private orbitYaw = 0;
  private orbitPitch = 0.24;
  private orbitDist = 6.8;
  private timeSinceManualOrbit = 5;

  private cockpitYaw = 0;
  private cockpitPitch = -0.14;

  private dronePos = new THREE.Vector3();
  private droneYaw = 0;
  private dronePitch = -0.35;
  private wasDroneActive = false;
  private readonly maxDroneRange = 95;
  private readonly rotorMeshes: THREE.Mesh[] = [];

  private readonly smoothCamPos = new THREE.Vector3(0, 4, 15);
  private readonly smoothLookAt = new THREE.Vector3(0, 1, 8);
  private readonly raycaster = new THREE.Raycaster();

  constructor(scene: THREE.Scene, aspect: number) {
    this.camera = new THREE.PerspectiveCamera(64, aspect, 0.12, 1250);

    // Stylized Recon Spotter Drone quadcopter mesh
    this.droneMesh = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.5 });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.8,
    });

    const core = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.12, 0.42), bodyMat);
    this.droneMesh.add(core);
    const camPod = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), accentMat);
    camPod.position.set(0, -0.07, -0.15);
    this.droneMesh.add(camPod);

    const armCoords: Array<[number, number]> = [
      [-0.28, -0.28],
      [0.28, -0.28],
      [-0.28, 0.28],
      [0.28, 0.28],
    ];
    const rotorMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.7 });
    for (const [ax, az] of armCoords) {
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.4, 6), bodyMat);
      arm.rotation.z = Math.PI / 2;
      arm.rotation.y = Math.atan2(az, ax);
      arm.position.set(ax * 0.5, 0.02, az * 0.5);
      this.droneMesh.add(arm);

      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.01, 10), rotorMat);
      rotor.position.set(ax, 0.07, az);
      this.droneMesh.add(rotor);
      this.rotorMeshes.push(rotor);
    }

    this.droneMesh.visible = false;
    scene.add(this.droneMesh);
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  getDroneAimPoint(scene: THREE.Scene): THREE.Vector3 {
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
    const hits = this.raycaster.intersectObjects(scene.children, true);
    for (const hit of hits) {
      if (hit.distance > 1.5 && hit.distance < 120) {
        return hit.point.clone();
      }
    }
    return this.camera.position
      .clone()
      .addScaledVector(this.camera.getWorldDirection(new THREE.Vector3()), 18);
  }

  /** Third-person over-the-shoulder walking camera when outside the 4x4 on foot. */
  updateOnFoot(
    playerPos: THREE.Vector3,
    input: DriverInputState,
    dt: number
  ): { lookYaw: number } {
    this.wasDroneActive = false;
    this.droneMesh.visible = false;
    this.camera.fov = 66;
    this.camera.updateProjectionMatrix();

    if (Math.abs(input.lookDeltaX) > 0.1 || Math.abs(input.lookDeltaY) > 0.1) {
      this.orbitYaw -= input.lookDeltaX * 0.0055;
      this.orbitPitch = clamp(this.orbitPitch + input.lookDeltaY * 0.0045, -0.2, 1.05);
    }

    const dist = clamp(this.orbitDist * 0.56, 2.8, 5.8);
    const camOffset = new THREE.Vector3(
      Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * dist,
      Math.sin(this.orbitPitch) * dist + 1.55,
      Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * dist
    );
    const desiredPos = playerPos.clone().add(camOffset);
    const minGroundY = getTerrainHeight(desiredPos.x, desiredPos.z) + 0.55;
    if (desiredPos.y < minGroundY) desiredPos.y = minGroundY;
    if (desiredPos.x > 128 && desiredPos.x < 285 && Math.abs(desiredPos.z) < 22) {
      const maxCaveY = getTerrainHeight(desiredPos.x, 0) + 7.8;
      if (desiredPos.y > maxCaveY) desiredPos.y = maxCaveY;
    }

    this.smoothCamPos.lerp(desiredPos, clamp(dt * 14, 0, 1));
    const lookTarget = playerPos.clone().add(new THREE.Vector3(0, 1.32, 0));
    this.smoothLookAt.lerp(lookTarget, clamp(dt * 18, 0, 1));

    this.camera.position.copy(this.smoothCamPos);
    this.camera.lookAt(this.smoothLookAt);

    return { lookYaw: this.orbitYaw };
  }

  update(
    mode: CameraMode,
    truckPos: THREE.Vector3,
    truckQuat: THREE.Quaternion,
    truckVel: THREE.Vector3,
    input: DriverInputState,
    dt: number,
    timeSec: number
  ): { droneSignalPct: number } {
    const truckFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(truckQuat).normalize();
    const truckYaw = Math.atan2(-truckFwd.x, -truckFwd.z);

    if (mode !== 'drone') {
      this.wasDroneActive = false;
      this.droneMesh.visible = false;
    }

    if (mode === 'chase') {
      this.camera.fov = 62;
      this.camera.updateProjectionMatrix();

      if (Math.abs(input.lookDeltaX) > 0.1 || Math.abs(input.lookDeltaY) > 0.1) {
        this.orbitYaw -= input.lookDeltaX * 0.0055;
        this.orbitPitch = clamp(this.orbitPitch + input.lookDeltaY * 0.0045, -0.05, 1.15);
        this.timeSinceManualOrbit = 0;
      } else {
        this.timeSinceManualOrbit += dt;
        // Gently align behind truck after 2.4s without manual mouse drag
        if (this.timeSinceManualOrbit > 2.4 && truckVel.length() > 1.2) {
          const targetYaw = truckYaw;
          let diff = targetYaw - this.orbitYaw;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          this.orbitYaw += diff * clamp(dt * 1.8, 0, 1);
        }
      }

      this.orbitDist = clamp(this.orbitDist + input.zoomDelta * 0.65, 4.2, 13.0);

      const camOffset = new THREE.Vector3(
        Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * this.orbitDist,
        Math.sin(this.orbitPitch) * this.orbitDist + 1.1,
        Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * this.orbitDist
      );

      const desiredPos = truckPos.clone().add(camOffset);
      const minGroundY = getTerrainHeight(desiredPos.x, desiredPos.z) + 0.65;
      if (desiredPos.y < minGroundY) desiredPos.y = minGroundY;
      if (desiredPos.x > 128 && desiredPos.x < 285 && Math.abs(desiredPos.z) < 22) {
        const maxCaveY = getTerrainHeight(desiredPos.x, 0) + 7.8;
        if (desiredPos.y > maxCaveY) desiredPos.y = maxCaveY;
      }

      this.smoothCamPos.lerp(desiredPos, clamp(dt * 12, 0, 1));
      const lookTarget = truckPos.clone().add(new THREE.Vector3(0, 0.72, 0));
      this.smoothLookAt.lerp(lookTarget, clamp(dt * 16, 0, 1));

      this.camera.position.copy(this.smoothCamPos);
      this.camera.lookAt(this.smoothLookAt);
      return { droneSignalPct: 100 };
    }

    if (mode === 'cockpit') {
      this.camera.fov = 74;
      this.camera.updateProjectionMatrix();

      if (Math.abs(input.lookDeltaX) > 0.1 || Math.abs(input.lookDeltaY) > 0.1) {
        this.cockpitYaw = clamp(this.cockpitYaw - input.lookDeltaX * 0.004, -1.05, 1.05);
        this.cockpitPitch = clamp(this.cockpitPitch - input.lookDeltaY * 0.0035, -0.45, 0.45);
      } else {
        this.cockpitYaw *= Math.max(0, 1 - dt * 1.8);
      }

      const eyeLocal = new THREE.Vector3(-0.34, 0.77, -0.02);
      const eyeWorld = eyeLocal.applyQuaternion(truckQuat).add(truckPos);
      this.camera.position.copy(eyeWorld);

      const localLook = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(this.cockpitPitch, this.cockpitYaw, 0, 'YXZ')
      );
      this.camera.quaternion.copy(truckQuat).multiply(localLook);
      return { droneSignalPct: 100 };
    }

    if (mode === 'hood') {
      this.camera.fov = 68;
      this.camera.updateProjectionMatrix();
      const hoodEye = new THREE.Vector3(0, 0.82, -0.82).applyQuaternion(truckQuat).add(truckPos);
      const hoodTarget = new THREE.Vector3(0, 0.45, -8.0).applyQuaternion(truckQuat).add(truckPos);
      this.camera.position.copy(hoodEye);
      this.camera.up.set(0, 1, 0).applyQuaternion(truckQuat);
      this.camera.lookAt(hoodTarget);
      this.camera.up.set(0, 1, 0);
      return { droneSignalPct: 100 };
    }

    if (mode === 'fender_left' || mode === 'fender_right') {
      this.camera.fov = 66;
      this.camera.updateProjectionMatrix();
      const side = mode === 'fender_left' ? -1 : 1;
      const fenderEye = new THREE.Vector3(side * 1.18, 0.38, -0.35)
        .applyQuaternion(truckQuat)
        .add(truckPos);
      const tireTarget = new THREE.Vector3(side * 0.84, -0.32, -1.75)
        .applyQuaternion(truckQuat)
        .add(truckPos);
      this.camera.position.copy(fenderEye);
      this.camera.lookAt(tireTarget);
      return { droneSignalPct: 100 };
    }

    // --- Recon Spotter Drone Mode ---
    this.camera.fov = 68;
    this.camera.updateProjectionMatrix();
    if (!this.wasDroneActive) {
      this.wasDroneActive = true;
      this.dronePos.copy(truckPos).add(new THREE.Vector3(0, 5.5, 4.5));
      this.droneYaw = truckYaw;
      this.dronePitch = -0.35;
    }

    this.droneYaw -= input.lookDeltaX * 0.0045;
    this.dronePitch = clamp(this.dronePitch - input.lookDeltaY * 0.004, -1.25, 0.45);

    const droneFwd = new THREE.Vector3(-Math.sin(this.droneYaw), 0, -Math.cos(this.droneYaw));
    const droneRight = new THREE.Vector3(Math.cos(this.droneYaw), 0, -Math.sin(this.droneYaw));

    const moveSpeed = 16.0;
    this.dronePos.addScaledVector(droneFwd, input.droneMoveForward * moveSpeed * dt);
    this.dronePos.addScaledVector(droneRight, input.droneMoveRight * moveSpeed * dt);
    this.dronePos.y += input.droneMoveUp * 11.0 * dt;

    // Tether inside 95m signal bubble & keep above terrain
    const delta = this.dronePos.clone().sub(truckPos);
    const dist = delta.length();
    if (dist > this.maxDroneRange) {
      delta.setLength(this.maxDroneRange);
      this.dronePos.copy(truckPos).add(delta);
    }
    const groundY = getTerrainHeight(this.dronePos.x, this.dronePos.z) + 1.0;
    if (this.dronePos.y < groundY) this.dronePos.y = groundY;

    this.droneMesh.visible = true;
    this.droneMesh.position.copy(this.dronePos);
    this.droneMesh.position.y += Math.sin(timeSec * 4.5) * 0.04;
    this.droneMesh.rotation.y = this.droneYaw;
    for (const r of this.rotorMeshes) {
      r.rotation.y += dt * 36;
    }

    this.camera.position.copy(this.dronePos).add(new THREE.Vector3(0, -0.15, 0));
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.dronePitch, this.droneYaw, 0, 'YXZ'));

    const signalPct = Math.round(clamp(1 - dist / this.maxDroneRange, 0, 1) * 100);
    return { droneSignalPct: signalPct };
  }
}
