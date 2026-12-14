import './style.css';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type {
  CameraMode,
  DriverInputState,
  ProvingZoneId,
  TimeOfDayPreset,
  TransmissionMode,
  VehicleTelemetry,
} from './types';
import { AtmosphereAndPost } from './graphics/atmosphereAndPost';
import { createProvingGrounds } from './world/provingGrounds';
import { Vehicle4x4 } from './physics/vehicle4x4';
import { TrailScoutVisual } from './vehicles/trailScoutMesh';
import { InputManager } from './input/inputManager';
import { CameraRig } from './cameras/cameraRig';
import { SoundEngine } from './audio/soundEngine';
import { HudController } from './ui/hud';
import { CalibrationDialogController } from './ui/calibrationDialog';
import { MultiplayerRoom, type RoomStatusState } from './net/multiplayerRoom';
import { RemotePlayerManager } from './vehicles/remoteVehicle';
import { CoopWinchController } from './physics/coopWinch';

declare global {
  interface Window {
    __SUMMIT_GAME__?: {
      getTelemetry: () => VehicleTelemetry;
      setTestInputOverride: (override: Partial<DriverInputState> | null) => void;
      setTransmissionMode: (mode: TransmissionMode) => void;
      setCameraMode: (mode: CameraMode) => void;
      teleportToZone: (zone: ProvingZoneId) => void;
      setRange: (range: '2H' | '4H' | '4L') => void;
      setDiffLocks: (front: boolean, rear: boolean) => void;
      setTimeOfDay: (preset: TimeOfDayPreset) => void;
      getPerfStats: () => { fps: number; drawCalls: number; triangles: number };
      hostRoom: () => void;
      joinRoom: (code: string) => void;
      getMultiplayerInfo: () => {
        status: RoomStatusState;
        roomCode: string;
        playerCount: number;
        remoteCount: number;
      };
    };
  }
}

async function bootstrap(): Promise<void> {
  await RAPIER.init();

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / 120;

  const provingGrounds = createProvingGrounds(scene, world, renderer);

  const urlParams = new URLSearchParams(window.location.search);
  const initialRoomParam = urlParams.get('room') || '';

  let lastZone: ProvingZoneId = 'base';
  const basePose = provingGrounds.getTeleportPose('base');
  if (initialRoomParam) {
    basePose.x += (Math.random() > 0.5 ? 1 : -1) * 3.4;
    basePose.z += 3.2;
  }
  const vehicle = new Vehicle4x4(world, basePose);
  const scoutVisual = new TrailScoutVisual(scene);
  const remotePlayers = new RemotePlayerManager(scene, world);
  const coopWinch = new CoopWinchController(scene);
  const cameraRig = new CameraRig(scene, window.innerWidth / window.innerHeight);
  const atmosphere = new AtmosphereAndPost(renderer, scene, cameraRig.camera);
  const soundEngine = new SoundEngine();

  const dialogEl = document.getElementById('calibration-dialog') as HTMLDialogElement;
  const inputManager = new InputManager(canvas, () => dialogEl.open);
  vehicle.setTransmissionMode(inputManager.transmissionMode);

  const calibrationDialog = new CalibrationDialogController(dialogEl, inputManager, (mode) => {
    vehicle.setTransmissionMode(mode);
  });

  const teleportToZone = (zone: ProvingZoneId) => {
    lastZone = zone;
    coopWinch.release();
    vehicle.teleport(provingGrounds.getTeleportPose(zone), true);
  };

  let lastRoomStatus: RoomStatusState = 'solo';
  let lastRoomCode = '';
  let lastRoomDetail = 'Host a room or paste a friend\'s invite link';

  let hud!: HudController;

  const mpRoom = new MultiplayerRoom({
    onStatusChange: (status, code, detail) => {
      lastRoomStatus = status;
      lastRoomCode = code;
      lastRoomDetail = detail;
      scoutVisual.setBodyColor(mpRoom.getLocalColor());
      const paintSel = document.getElementById('select-paint') as HTMLSelectElement | null;
      if (paintSel) {
        const hexStr = `0x${mpRoom.getLocalColor().toString(16)}`;
        if ([...paintSel.options].some((o) => o.value === hexStr)) {
          paintSel.value = hexStr;
        }
      }
      hud?.updateMultiplayerStatus(
        status,
        code,
        detail,
        1 + remotePlayers.getPeerCount()
      );
    },
    onRemotePose: (pkt) => {
      const hadPeer = Boolean(remotePlayers.getPeerPose(pkt.peerId));
      remotePlayers.ingestPose(pkt);
      if (!hadPeer) {
        hud?.updateMultiplayerStatus(
          lastRoomStatus,
          lastRoomCode,
          lastRoomDetail,
          1 + remotePlayers.getPeerCount()
        );
      }
    },
    onPeerLeft: (peerId) => {
      remotePlayers.removePeer(peerId);
      hud?.updateMultiplayerStatus(
        lastRoomStatus,
        lastRoomCode,
        lastRoomDetail,
        1 + remotePlayers.getPeerCount()
      );
    },
    onWorldSync: (pkt) => {
      if (atmosphere.preset !== pkt.timePreset) {
        atmosphere.setPreset(pkt.timePreset);
        const sel = document.getElementById('select-time') as HTMLSelectElement | null;
        if (sel) sel.value = pkt.timePreset;
      }
      if (pkt.timePreset === 'cycle') {
        atmosphere.cyclePhaseRad = pkt.cycleTimeSec;
      }
    },
    onPing: (pkt) => {
      provingGrounds.pingManager.addPing(new THREE.Vector3(pkt.x, pkt.y, pkt.z));
      hud?.appendChat(pkt.name, 'dropped a spotter ping');
      soundEngine.playMechanicalClunk(560);
    },
    onChat: (pkt) => {
      hud?.appendChat(pkt.name, pkt.text);
    },
    onWinchImpulse: (pkt) => {
      vehicle.chassisBody.applyImpulseAtPoint(
        { x: pkt.ix, y: pkt.iy, z: pkt.iz },
        { x: pkt.ax, y: pkt.ay, z: pkt.az },
        true
      );
    },
  });

  hud = new HudController({
    onOpenCalibration: () => calibrationDialog.open(),
    onCycleCamera: () => {
      const order: CameraMode[] = ['chase', 'cockpit', 'hood', 'fender_left', 'fender_right'];
      if (vehicle.droneActive) {
        vehicle.setCameraMode('chase');
      } else {
        const idx = order.indexOf(vehicle.cameraMode);
        vehicle.setCameraMode(order[(idx + 1) % order.length]);
      }
    },
    onToggleDrone: () => {
      vehicle.setCameraMode(vehicle.droneActive ? 'chase' : 'drone');
    },
    onResetVehicle: () => teleportToZone(lastZone),
    onToggleMute: () => soundEngine.toggleMute(),
    onTeleportZone: (zone) => teleportToZone(zone),
    onCycleRange: () => {
      vehicle.drivetrain.cycleRange();
      soundEngine.playMechanicalClunk(155);
    },
    onToggleFrontDiff: () => {
      vehicle.frontDiffLocked = !vehicle.frontDiffLocked;
      soundEngine.playMechanicalClunk(155);
    },
    onToggleRearDiff: () => {
      vehicle.rearDiffLocked = !vehicle.rearDiffLocked;
      soundEngine.playMechanicalClunk(155);
    },
    onCycleTransmissionMode: () => {
      const order: TransmissionMode[] = ['auto', 'sequential', 'h_pattern'];
      const next = order[(order.indexOf(vehicle.drivetrain.mode) + 1) % order.length];
      inputManager.setTransmissionMode(next);
      vehicle.setTransmissionMode(next);
      soundEngine.playMechanicalClunk(175);
    },
    onTimeOfDayChange: (preset) => {
      atmosphere.setPreset(preset);
      mpRoom.broadcastWorld(atmosphere.preset, atmosphere.cyclePhaseRad);
    },
    onPaintChange: (hex) => {
      scoutVisual.setBodyColor(hex);
      mpRoom.setLocalColor(hex);
    },
    onToggleQuality: () => {
      const next = !atmosphere.ultraQuality;
      atmosphere.setQuality(next);
      return next;
    },
    onCallsignChange: (name) => mpRoom.setCallsign(name),
    onHostRoom: () => {
      remotePlayers.clear();
      mpRoom.hostRoom();
    },
    onJoinRoom: (code) => {
      remotePlayers.clear();
      mpRoom.joinRoom(code, true);
    },
    onCopyInvite: () => {
      const url = mpRoom.getInviteUrl();
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(url);
      }
      hud.flashCopySuccess();
    },
    onLeaveRoom: () => {
      coopWinch.release();
      remotePlayers.clear();
      mpRoom.disconnect(true);
    },
    onSendChat: (text) => mpRoom.sendChat(text),
  });
  hud.setCallsignValue(mpRoom.getCallsign());
  if (initialRoomParam) {
    mpRoom.joinRoom(initialRoomParam, true);
  }

  // Unlock Web Audio on first user interaction
  const unlockAudio = () => soundEngine.unlock();
  window.addEventListener('keydown', unlockAudio, { once: true });
  window.addEventListener('pointerdown', unlockAudio, { once: true });

  // Allow clicking in Drone Mode (without dragging) to place a 3D Spotter Ping
  let downX = 0;
  let downY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    downX = e.clientX;
    downY = e.clientY;
  });
  canvas.addEventListener('pointerup', (e) => {
    if (e.button === 0 && vehicle.droneActive && Math.hypot(e.clientX - downX, e.clientY - downY) < 6) {
      inputManager.queueSpotterPing();
    }
  });

  window.addEventListener('resize', () => {
    const dpr = Math.min(window.devicePixelRatio, 1.5);
    renderer.setPixelRatio(dpr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    cameraRig.resize(window.innerWidth, window.innerHeight);
    atmosphere.resize(window.innerWidth, window.innerHeight, dpr);
  });

  let lastFps = 60;
  let lastDrawCalls = 0;
  let lastTriangles = 0;

  // Verification / debug automation API
  window.__SUMMIT_GAME__ = {
    getTelemetry: () => vehicle.getTelemetry(),
    setTestInputOverride: (override) => {
      inputManager.testOverride = override;
    },
    setTransmissionMode: (mode) => {
      inputManager.setTransmissionMode(mode);
      vehicle.setTransmissionMode(mode);
    },
    setCameraMode: (mode) => {
      vehicle.setCameraMode(mode);
    },
    teleportToZone: (zone) => teleportToZone(zone),
    setRange: (range) => {
      vehicle.drivetrain.range = range;
    },
    setDiffLocks: (front, rear) => {
      vehicle.frontDiffLocked = front;
      vehicle.rearDiffLocked = rear;
    },
    setTimeOfDay: (preset) => {
      atmosphere.setPreset(preset);
      const sel = document.getElementById('select-time') as HTMLSelectElement | null;
      if (sel) sel.value = preset;
    },
    getPerfStats: () => ({
      fps: Math.round(lastFps),
      drawCalls: lastDrawCalls,
      triangles: lastTriangles,
    }),
    hostRoom: () => {
      remotePlayers.clear();
      mpRoom.hostRoom();
    },
    joinRoom: (code) => {
      remotePlayers.clear();
      mpRoom.joinRoom(code, true);
    },
    getMultiplayerInfo: () => ({
      status: lastRoomStatus,
      roomCode: lastRoomCode,
      playerCount: 1 + remotePlayers.getPeerCount(),
      remoteCount: remotePlayers.getPeerCount(),
    }),
  };

  // Fixed-timestep simulation loop (60Hz outer step -> 2 x 1/120s Rapier sub-steps)
  const FIXED_DT = 1 / 60;
  const SUB_DT = 1 / 120;
  let accumulator = 0;
  let netPoseAccum = 0;
  let netWorldAccum = 0;
  let lastFrameMs = performance.now();
  let fpsFrameCount = 0;
  let fpsWindowStartMs = lastFrameMs;

  const frame = (nowMs: number) => {
    requestAnimationFrame(frame);

    const rawDt = Math.min(0.05, Math.max(0.0005, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;
    const timeSec = nowMs / 1000;

    const input = inputManager.poll();
    const toggleEv = vehicle.handleDiscreteToggles(input);
    if (toggleEv.modeChanged) {
      inputManager.setTransmissionMode(toggleEv.modeChanged);
    }
    if (
      toggleEv.rangeChanged !== undefined ||
      toggleEv.frontDiffChanged !== undefined ||
      toggleEv.rearDiffChanged !== undefined ||
      toggleEv.shifted
    ) {
      soundEngine.playMechanicalClunk(155);
    }

    if (input.resetPressed) {
      teleportToZone(lastZone);
    }

    if (input.cycleTimePressed) {
      const order: TimeOfDayPreset[] = ['morning', 'noon', 'sunset', 'dusk', 'night', 'cycle'];
      const next = order[(order.indexOf(atmosphere.preset) + 1) % order.length];
      atmosphere.setPreset(next);
      const sel = document.getElementById('select-time') as HTMLSelectElement | null;
      if (sel) sel.value = next;
    }

    if (input.pingPressed) {
      const pingTarget = vehicle.droneActive
        ? cameraRig.getDroneAimPoint(scene)
        : new THREE.Vector3(0, 0.2, -7.5)
            .applyQuaternion(vehicle.getQuaternion())
            .add(vehicle.getPosition());
      provingGrounds.pingManager.addPing(pingTarget);
      mpRoom.sendPing(pingTarget.x, pingTarget.y, pingTarget.z);
      soundEngine.playMechanicalClunk(520);
    }

    accumulator += rawDt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < 4) {
      vehicle.stepSubstep(SUB_DT, input);
      world.step();
      vehicle.stepSubstep(SUB_DT, input);
      world.step();
      accumulator -= FIXED_DT;
      steps++;
    }

    const pos = vehicle.getPosition();
    const quat = vehicle.getQuaternion();
    const linVel = vehicle.chassisBody.linvel();
    const velVec = new THREE.Vector3(linVel.x, linVel.y, linVel.z);

    const { droneSignalPct } = cameraRig.update(
      vehicle.cameraMode,
      pos,
      quat,
      velVec,
      input,
      rawDt,
      timeSec
    );
    vehicle.droneSignalPct = droneSignalPct;

    const telemetry = vehicle.getTelemetry();

    const winchStatus = coopWinch.update(
      rawDt,
      vehicle,
      remotePlayers,
      provingGrounds.anchors,
      input.winchTogglePressed,
      input.winchReelHeld,
      input.winchSlackHeld,
      (targetId, ix, iy, iz, ax, ay, az) => {
        mpRoom.sendWinchImpulse(targetId, ix, iy, iz, ax, ay, az);
      }
    );
    hud.updateWinchStatus(winchStatus);
    if (input.winchTogglePressed) {
      soundEngine.playMechanicalClunk(310);
    }

    const isDark = atmosphere.isDarkForLights();
    atmosphere.update(rawDt, pos);

    scoutVisual.update(
      vehicle,
      telemetry,
      input.steer,
      inputManager.profile.steeringDegrees,
      input.brake,
      rawDt,
      timeSec,
      isDark
    );

    remotePlayers.update(rawDt, isDark);

    netPoseAccum += rawDt;
    if (netPoseAccum >= 0.05) {
      netPoseAccum = 0;
      const ws = vehicle.getWheelVisualStates();
      mpRoom.broadcastPose({
        p: [pos.x, pos.y, pos.z],
        q: [quat.x, quat.y, quat.z, quat.w],
        wheels: ws.map((w) => ({
          id: w.id,
          h: [w.worldHubPos.x, w.worldHubPos.y, w.worldHubPos.z],
          st: w.steerAngleRad,
          sp: w.spinAngleRad,
        })),
        hl: telemetry.headlightsOn,
        br: input.brake > 0.08 || telemetry.handbrake,
        rv: telemetry.gear === -1,
        spd: telemetry.speedKmh,
        winch: coopWinch.getActiveTargetWorld(),
      });
    }

    netWorldAccum += rawDt;
    if (netWorldAccum >= 1.0) {
      netWorldAccum = 0;
      mpRoom.broadcastWorld(atmosphere.preset, atmosphere.cyclePhaseRad);
    }

    provingGrounds.update(
      timeSec,
      rawDt,
      atmosphere.sunDirection,
      atmosphere.sunLight.color,
      atmosphere.getNightFactor()
    );
    soundEngine.update(telemetry, input.throttle, input.hornHeld);

    const zoneName = provingGrounds.getZoneName(pos.x, pos.z);
    hud.update(telemetry, zoneName, {
      throttle: inputManager.lastThrottleOutput,
      brake: inputManager.lastBrakeOutput,
      clutch: inputManager.lastClutchOutput,
    });

    atmosphere.render();

    lastDrawCalls = renderer.info.render.calls;
    lastTriangles = renderer.info.render.triangles;
    fpsFrameCount++;
    const elapsedMs = nowMs - fpsWindowStartMs;
    if (elapsedMs >= 400) {
      lastFps = (fpsFrameCount * 1000) / elapsedMs;
      hud.updatePerfStats(lastFps, lastDrawCalls, lastTriangles);
      fpsFrameCount = 0;
      fpsWindowStartMs = nowMs;
    }
  };

  requestAnimationFrame(frame);
}

void bootstrap();
