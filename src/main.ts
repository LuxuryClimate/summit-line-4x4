import './style.css';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type {
  CameraMode,
  DriverInputState,
  LoadoutItemId,
  ProvingZoneId,
  SpecialistRigId,
  TimeOfDayPreset,
  TransmissionMode,
  VehicleTelemetry,
} from './types';
import { AtmosphereAndPost } from './graphics/atmosphereAndPost';
import { createProvingGrounds, getTerrainHeight } from './world/provingGrounds';
import { createUndergroundCave } from './world/undergroundCave';
import { RoadblockManager, type RoadblockStateSummary } from './world/roadblocks';
import { TrialManager } from './world/trialManager';
import { GarageStore } from './garage/garageStore';
import { BreakawayAndLoadoutSystem } from './physics/breakawaySystem';
import { Vehicle4x4 } from './physics/vehicle4x4';
import { TrailScoutVisual } from './vehicles/trailScoutMesh';
import { SPECIALIST_RIGS } from './vehicles/specialistRigs';
import { InputManager } from './input/inputManager';
import { CameraRig } from './cameras/cameraRig';
import { SoundEngine } from './audio/soundEngine';
import { HudController } from './ui/hud';
import { CalibrationDialogController } from './ui/calibrationDialog';
import { GarageDialogController, TrialSetupDialogController } from './ui/garageAndTrialDialogs';
import { MultiplayerRoom, type RoomStatusState } from './net/multiplayerRoom';
import { RemotePlayerManager } from './vehicles/remoteVehicle';
import { CoopWinchController } from './physics/coopWinch';
import { OnFootController } from './player/onFootController';

declare global {
  interface Window {
    __SUMMIT_GAME__?: {
      getTelemetry: () => VehicleTelemetry;
      setTestInputOverride: (override: Partial<DriverInputState> | null) => void;
      setTransmissionMode: (mode: TransmissionMode) => void;
      setCameraMode: (mode: CameraMode) => void;
      setSpecialistRig: (rigId: SpecialistRigId) => void;
      toggleOnFoot: () => boolean;
      getRoadblockStates: () => RoadblockStateSummary[];
      openGarage: () => void;
      openTrialSetup: () => void;
      startTrialWithLoadout: (trialId: string, items: LoadoutItemId[]) => void;
      abandonTrial: () => void;
      triggerCrashTest: () => void;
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
  createUndergroundCave(scene, world, provingGrounds.anchors);
  const roadblocks = new RoadblockManager(scene, world, provingGrounds.anchors, getTerrainHeight);
  const garageStore = new GarageStore();
  const trialManager = new TrialManager(scene);
  const breakaway = new BreakawayAndLoadoutSystem(scene, world);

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
  const onFoot = new OnFootController(scene);
  const remotePlayers = new RemotePlayerManager(scene, world);
  const coopWinch = new CoopWinchController(scene);
  const cameraRig = new CameraRig(scene, window.innerWidth / window.innerHeight);
  const atmosphere = new AtmosphereAndPost(renderer, scene, cameraRig.camera);
  const soundEngine = new SoundEngine();

  const dialogEl = document.getElementById('calibration-dialog') as HTMLDialogElement;
  const garageDialogEl = document.getElementById('garage-dialog') as HTMLDialogElement;
  const trialDialogEl = document.getElementById('trial-dialog') as HTMLDialogElement;
  const inputManager = new InputManager(
    canvas,
    () => dialogEl.open || garageDialogEl.open || trialDialogEl.open
  );
  vehicle.setTransmissionMode(inputManager.transmissionMode);

  const calibrationDialog = new CalibrationDialogController(dialogEl, inputManager, (mode) => {
    vehicle.setTransmissionMode(mode);
  });

  const teleportToZone = (zone: ProvingZoneId, force = false) => {
    if (trialManager.state === 'running' && !force) {
      hud?.appendChat('Trial', 'One-Shot Trial active! Use End / Restart Trial to quit or retry.');
      return;
    }
    lastZone = zone;
    onFoot.forceExit(vehicle);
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
    onWorldEvent: (pkt) => {
      if (pkt.kind === 'clear_roadblock' && pkt.roadblockId) {
        roadblocks.triggerClearRoadblock(pkt.roadblockId, true);
        soundEngine.playMechanicalClunk(190);
      } else if (pkt.kind === 'drill_pin' && pkt.pin) {
        roadblocks.drillWinchPin(new THREE.Vector3(pkt.pin.x, pkt.pin.y, pkt.pin.z));
      } else if (pkt.kind === 'place_beacon' && pkt.beacon) {
        roadblocks.placeBeacon(new THREE.Vector3(pkt.beacon.x, pkt.beacon.y, pkt.beacon.z));
      } else if (pkt.kind === 'sync_snapshot' && pkt.snapshot) {
        roadblocks.applySyncSnapshot(pkt.snapshot);
      }
    },
    getWorldSnapshotForJoiner: () => roadblocks.getSyncSnapshot(),
  });

  const applyUpgradesToRig = (refillFuel = false) => {
    const stats = garageStore.getEquippedStats();
    vehicle.applyEquippedUpgrades(stats, refillFuel);
    scoutVisual.setBrokenParts(vehicle.brokenParts, stats.lightBoostMul);
    hud?.updateGarageCash(garageStore.data.cash);
  };

  const applySpecialistRig = (rigId: SpecialistRigId) => {
    vehicle.setSpecialistRig(rigId);
    scoutVisual.setSpecialistRig(rigId);
    const col = SPECIALIST_RIGS[rigId].defaultPaint;
    scoutVisual.setBodyColor(col);
    mpRoom.setLocalColor(col);
    hud?.setRigSelectValue(rigId);
    applyUpgradesToRig(false);
    soundEngine.playMechanicalClunk(210);
  };

  const garageDialog = new GarageDialogController(
    garageDialogEl,
    garageStore,
    (refill) => applyUpgradesToRig(refill),
    (rigId) => applySpecialistRig(rigId)
  );

  const launchTrial = (trialId: string, items: LoadoutItemId[]) => {
    const res = trialManager.startTrial(trialId, items);
    if (!res) return;
    onFoot.forceExit(vehicle);
    coopWinch.release();
    breakaway.setLoadout(items);
    breakaway.resetAllDamage(vehicle);
    applyUpgradesToRig(true);
    vehicle.teleport(res.spawnPose, true);
    hud?.updateLoadoutBar(breakaway.slots, breakaway.activeSlotIndex);
    hud?.appendChat('Trial', `Started ONE-SHOT: ${res.trial.name} (${res.trial.difficulty})`);
    soundEngine.playMechanicalClunk(320);
  };

  const trialSetupDialog = new TrialSetupDialogController(trialDialogEl, (trialId, items) => {
    launchTrial(trialId, items);
  });

  trialManager.onComplete = (trial, elapsed) => {
    garageStore.awardTrialCompletion(trial.id, trial.cashReward, trial.xpReward);
    if (trial.shortcutUnlockId) {
      garageStore.unlockShortcut(trial.shortcutUnlockId);
    }
    hud?.updateGarageCash(garageStore.data.cash);
    hud?.appendChat(
      'VISTA',
      `${trial.name} COMPLETED in ${elapsed.toFixed(1)}s! +$${trial.cashReward} & +${trial.xpReward} XP!`
    );
    soundEngine.playMechanicalClunk(540);
  };

  breakaway.onEventMessage = (msg) => {
    hud?.appendChat('Rig', msg);
    hud?.updateLoadoutBar(breakaway.slots, breakaway.activeSlotIndex);
    const stats = garageStore.getEquippedStats();
    scoutVisual.setBrokenParts(vehicle.brokenParts, stats.lightBoostMul);
  };

  const useActiveLoadoutItem = () => {
    const res = breakaway.useActiveSlot(
      vehicle,
      roadblocks,
      onFoot.active ? onFoot.pos : null,
      (bPos) => {
        mpRoom.sendWorldEvent({ kind: 'place_beacon', beacon: { x: bPos.x, y: bPos.y, z: bPos.z } });
      },
      (pPos) => {
        mpRoom.sendWorldEvent({ kind: 'drill_pin', pin: { x: pPos.x, y: pPos.y, z: pPos.z } });
      }
    );
    hud?.appendChat('Kit', res.message);
    hud?.updateLoadoutBar(breakaway.slots, breakaway.activeSlotIndex);
    const stats = garageStore.getEquippedStats();
    scoutVisual.setBrokenParts(vehicle.brokenParts, stats.lightBoostMul);
    if (res.used) soundEngine.playMechanicalClunk(380);
  };

  const toggleOnFootMode = (): boolean => {
    if (onFoot.active) {
      const ok = onFoot.exitToVehicle(vehicle);
      if (ok) soundEngine.playMechanicalClunk(260);
      return !onFoot.active;
    }
    if (Math.abs(vehicle.getTelemetry().speedKmh) < 12 && !vehicle.droneActive) {
      onFoot.enterFromVehicle(vehicle, world);
      soundEngine.playMechanicalClunk(310);
      return true;
    }
    return false;
  };

  roadblocks.onBlastCallback = (label, kind) => {
    const verb = kind === 'rockslide' ? 'blasted' : kind === 'timber' ? 'sawed clear' : 'bridged';
    garageStore.unlockShortcut(`rb_${label.toLowerCase().replace(/\W+/g, '_')}`);
    hud?.appendChat('Trail', `${label} ${verb}!`);
    soundEngine.playMechanicalClunk(kind === 'rockslide' ? 95 : 220);
  };

  hud = new HudController({
    onOpenCalibration: () => calibrationDialog.open(),
    onOpenGarage: () => garageDialog.open(vehicle.rigId),
    onOpenTrialSetup: () => trialSetupDialog.open(),
    onAbandonTrial: () => {
      if (trialManager.activeTrial) {
        const failedId = trialManager.activeTrial.id;
        trialManager.abandonTrial();
        hud.appendChat('Trial', 'One-Shot Trial ended — restarting from Trailhead.');
        launchTrial(failedId, trialManager.lastLoadout);
      }
    },
    onSelectLoadoutSlot: (idx) => {
      breakaway.selectSlot(idx);
      hud.updateLoadoutBar(breakaway.slots, breakaway.activeSlotIndex);
    },
    onUseActiveLoadout: () => useActiveLoadoutItem(),
    onCycleCamera: () => {
      if (onFoot.active) return;
      const order: CameraMode[] = ['chase', 'cockpit', 'hood', 'fender_left', 'fender_right'];
      if (vehicle.droneActive) {
        vehicle.setCameraMode('chase');
      } else {
        const idx = order.indexOf(vehicle.cameraMode);
        vehicle.setCameraMode(order[(idx + 1) % order.length]);
      }
    },
    onToggleFoot: () => {
      toggleOnFootMode();
    },
    onToggleDrone: () => {
      onFoot.forceExit(vehicle);
      vehicle.setCameraMode(vehicle.droneActive ? 'chase' : 'drone');
    },
    onResetVehicle: () => teleportToZone(lastZone),
    onToggleMute: () => soundEngine.toggleMute(),
    onRigChange: (rigId) => applySpecialistRig(rigId),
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
  breakaway.setLoadout(['repair_kit', 'fuel_can', 'air_jack']);
  hud.updateLoadoutBar(breakaway.slots, breakaway.activeSlotIndex);
  applySpecialistRig('driller');
  applyUpgradesToRig(true);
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
    setSpecialistRig: (rigId) => applySpecialistRig(rigId),
    toggleOnFoot: () => toggleOnFootMode(),
    getRoadblockStates: () => roadblocks.getRoadblockStates(),
    openGarage: () => garageDialog.open(vehicle.rigId),
    openTrialSetup: () => trialSetupDialog.open(),
    startTrialWithLoadout: (trialId, items) => launchTrial(trialId, items),
    abandonTrial: () => {
      if (trialManager.activeTrial) {
        const failedId = trialManager.activeTrial.id;
        trialManager.abandonTrial();
        launchTrial(failedId, trialManager.lastLoadout);
      }
    },
    triggerCrashTest: () => {
      breakaway.inflictCrashOrRoll('Severe Impact', vehicle, garageStore.getEquippedStats().skidArmorProtection);
    },
    teleportToZone: (zone) => teleportToZone(zone, true),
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
  let footCameraYaw = 0;
  let lastFrameMs = performance.now();
  let fpsFrameCount = 0;
  let fpsWindowStartMs = lastFrameMs;

  const frame = (nowMs: number) => {
    requestAnimationFrame(frame);

    const rawDt = Math.min(0.05, Math.max(0.0005, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;
    const timeSec = nowMs / 1000;

    const input = inputManager.poll();
    if (input.toggleFootPressed) {
      toggleOnFootMode();
    }
    const toggleEv = vehicle.handleDiscreteToggles(
      onFoot.active
        ? { ...input, cycleCameraPressed: false, toggleDronePressed: false }
        : input
    );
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

    if (input.cycleItemPressed) {
      breakaway.cycleActiveSlot();
      hud.updateLoadoutBar(breakaway.slots, breakaway.activeSlotIndex);
    }
    if (input.useItemPressed) {
      useActiveLoadoutItem();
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

    const isDark = atmosphere.isDarkForLights();
    const eqStats = garageStore.getEquippedStats();
    const activeFuse = roadblocks.update(rawDt, timeSec, isDark);
    breakaway.update(rawDt, vehicle, eqStats.skidArmorProtection, onFoot.active);
    const trialSnap = trialManager.update(rawDt, timeSec, pos);
    hud.updateTrialHud(trialSnap);

    const footResult = onFoot.update(
      rawDt,
      input,
      footCameraYaw,
      world,
      vehicle,
      remotePlayers,
      roadblocks,
      isDark,
      {
        onClearRoadblock: (id) => {
          if (roadblocks.triggerClearRoadblock(id, false)) {
            mpRoom.sendWorldEvent({ kind: 'clear_roadblock', roadblockId: id });
            soundEngine.playMechanicalClunk(360);
          }
        },
        onDrillWinchPin: (pinPos) => {
          const rec = roadblocks.drillWinchPin(pinPos);
          if (rec) {
            mpRoom.sendWorldEvent({ kind: 'drill_pin', pin: rec });
            hud.appendChat(mpRoom.getCallsign(), 'drilled a rock Winch Pin');
            soundEngine.playMechanicalClunk(440);
          }
        },
        onPlaceBeacon: (bPos) => {
          const rec = roadblocks.placeBeacon(bPos);
          if (rec) {
            mpRoom.sendWorldEvent({ kind: 'place_beacon', beacon: rec });
            soundEngine.playMechanicalClunk(560);
          }
        },
        nearestDroppedCrateLabel: breakaway.getNearestDroppedCrateLabel(onFoot.pos),
        onCollectDroppedCrate: () => {
          breakaway.tryCollectNearestCrate(onFoot.pos);
          soundEngine.playMechanicalClunk(480);
        },
        onFlipPeer: (targetId, ix, iy, iz, ax, ay, az) => {
          mpRoom.sendWinchImpulse(targetId, ix, iy, iz, ax, ay, az);
          soundEngine.playMechanicalClunk(185);
        },
      }
    );

    if (onFoot.active) {
      const { lookYaw } = cameraRig.updateOnFoot(onFoot.pos, input, rawDt);
      footCameraYaw = lookYaw;
      vehicle.droneSignalPct = 100;
      hud.updateFootPrompt(footResult.promptText);
    } else {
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

      // Also show dynamite fuse countdown or roadblock notice from inside the cab
      const nearRb = roadblocks.findNearestRoadblock(pos, 7.5);
      if (activeFuse) {
        hud.updateFootPrompt(
          `DYNAMITE DETONATING: ${activeFuse.label} (${activeFuse.fuseRemainingSec.toFixed(1)}s)`
        );
      } else if (nearRb) {
        hud.updateFootPrompt(
          `${nearRb.label} — Press [Enter] to exit & ${roadblocks.getActionLabel(nearRb.id)}`
        );
      } else {
        hud.updateFootPrompt('');
      }
    }

    const telemetry = vehicle.getTelemetry();

    const winchStatus = coopWinch.update(
      rawDt,
      vehicle,
      remotePlayers,
      provingGrounds.anchors,
      !onFoot.active && input.winchTogglePressed,
      !onFoot.active && input.winchReelHeld,
      !onFoot.active && input.winchSlackHeld,
      (targetId, ix, iy, iz, ax, ay, az) => {
        mpRoom.sendWinchImpulse(targetId, ix, iy, iz, ax, ay, az);
      },
      {
        maxRangeM: eqStats.winchMaxRangeM,
        pullMul: eqStats.winchPullMul,
        autonomous: eqStats.autonomousWinch,
        bumperBroken: vehicle.brokenParts.includes('front_bumper'),
        snatchBlockActive: breakaway.snatchBlockActive,
      }
    );
    hud.updateWinchStatus(winchStatus);
    if (!onFoot.active && input.winchTogglePressed) {
      soundEngine.playMechanicalClunk(310);
    }

    atmosphere.update(rawDt, onFoot.active ? onFoot.pos : pos);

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
        rigId: vehicle.rigId,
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
        foot: onFoot.active
          ? { p: [onFoot.pos.x, onFoot.pos.y, onFoot.pos.z], yaw: onFoot.yawRad }
          : null,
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
