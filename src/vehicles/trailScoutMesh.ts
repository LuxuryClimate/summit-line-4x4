import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BreakawayPartId, SpecialistRigId, VehicleTelemetry, WheelId } from '../types';
import { SURFACES } from '../physics/surfaces';
import { Vehicle4x4, WHEEL_RADIUS } from '../physics/vehicle4x4';
import { SPECIALIST_RIGS } from './specialistRigs';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

function toNormalizedNonIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
      g.deleteAttribute(attr);
    }
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const count = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return g;
}

const _tmpMat4 = new THREE.Matrix4();
const _tmpEuler = new THREE.Euler();
const _tmpQuat = new THREE.Quaternion();
const _tmpPos = new THREE.Vector3();
const _tmpScale = new THREE.Vector3();

function pushPart(
  bucket: THREE.BufferGeometry[],
  geo: THREE.BufferGeometry,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1]
): void {
  _tmpPos.set(pos[0], pos[1], pos[2]);
  _tmpEuler.set(rot[0], rot[1], rot[2]);
  _tmpQuat.setFromEuler(_tmpEuler);
  _tmpScale.set(scale[0], scale[1], scale[2]);
  _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);

  const g = geo.clone();
  g.applyMatrix4(_tmpMat4);
  bucket.push(toNormalizedNonIndexed(g));
}

function createMicroFlakeNormalMap(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = 122 + ((Math.random() * 12) | 0);
    img.data[i + 1] = 122 + ((Math.random() * 12) | 0);
    img.data[i + 2] = 250;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16);
  return tex;
}

function createRubberNormalMap(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#8080ff';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 8) {
    ctx.fillStyle = y % 16 === 0 ? '#9080ff' : '#7080ff';
    ctx.fillRect(0, y, size, 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 2);
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(128, 128, 22, 128, 128, 124);
  g.addColorStop(0, 'rgba(5, 8, 14, 0.72)');
  g.addColorStop(0.55, 'rgba(5, 8, 14, 0.36)');
  g.addColorStop(1, 'rgba(5, 8, 14, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBeamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0xfff1d0) },
      uIntensity: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        float fade = pow(clamp(vUv.y, 0.0, 1.0), 1.8) * 0.28;
        gl_FragColor = vec4(uColor, fade * uIntensity);
      }
    `,
  });
}

function pushColoredPart(
  bucket: THREE.BufferGeometry[],
  geo: THREE.BufferGeometry,
  pos: [number, number, number],
  colorHex: number,
  rot: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1]
): void {
  _tmpPos.set(pos[0], pos[1], pos[2]);
  _tmpEuler.set(rot[0], rot[1], rot[2]);
  _tmpQuat.setFromEuler(_tmpEuler);
  _tmpScale.set(scale[0], scale[1], scale[2]);
  _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);

  const g = toNormalizedNonIndexed(geo);
  g.applyMatrix4(_tmpMat4);
  const count = g.attributes.position.count;
  const col = new THREE.Color(colorHex);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  bucket.push(g);
}

export class TrailScoutVisual {
  readonly root = new THREE.Group();
  readonly chassisGroup = new THREE.Group();

  private readonly scene: THREE.Scene;
  private readonly paintMat: THREE.MeshPhysicalMaterial;
  private readonly rigKits = new Map<SpecialistRigId, THREE.Mesh>();
  private currentRigId: SpecialistRigId = 'driller';
  private lightBoostMul = 1.0;
  private lightsBroken = false;
  private readonly frontBumperMesh: THREE.Mesh;
  private readonly roofPodMesh: THREE.Mesh;
  private readonly wheelSteerGroups = new Map<WheelId, THREE.Group>();
  private readonly wheelSpinMeshes = new Map<WheelId, THREE.Group>();

  private readonly springInst: THREE.InstancedMesh;
  private readonly shockInst: THREE.InstancedMesh;
  private readonly linkInst: THREE.InstancedMesh;

  private readonly frontAxleMesh: THREE.Mesh;
  private readonly rearAxleMesh: THREE.Mesh;
  private readonly frontDriveshaft: THREE.Mesh;
  private readonly rearDriveshaft: THREE.Mesh;

  private readonly steeringWheelGroup: THREE.Group;
  private readonly shifterPivot: THREE.Group;
  private readonly wiperLeft: THREE.Group;
  private readonly wiperRight: THREE.Group;

  private readonly brakeLightMat: THREE.MeshStandardMaterial;
  private readonly reverseLightMat: THREE.MeshStandardMaterial;
  private readonly headlightMat: THREE.MeshStandardMaterial;
  private readonly roofLedMat: THREE.MeshStandardMaterial;
  private readonly forwardSpot: THREE.SpotLight;
  private readonly underbodyRockLight: THREE.PointLight;
  private readonly contactShadowMesh: THREE.Mesh;
  private readonly beamMat: THREE.ShaderMaterial;
  private readonly beamMesh: THREE.Mesh;

  private readonly dashCanvas: HTMLCanvasElement;
  private readonly dashCtx: CanvasRenderingContext2D;
  private readonly dashTexture: THREE.CanvasTexture;
  private lastDashDrawTime = -1;

  private readonly particlePool: Particle[] = [];
  private particleCursor = 0;
  private wiperPhase = 0;
  private driveshaftAngle = 0;

  private readonly rubberNor = createRubberNormalMap();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    scene.add(this.root);
    this.root.add(this.chassisGroup);

    this.paintMat = new THREE.MeshPhysicalMaterial({
      color: 0xc84b18,
      metalness: 0.56,
      roughness: 0.24,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      normalMap: createMicroFlakeNormalMap(),
      normalScale: new THREE.Vector2(0.05, 0.05),
      envMapIntensity: 1.45,
    });

    const compositeMat = new THREE.MeshStandardMaterial({
      color: 0x1c2026,
      roughness: 0.78,
      metalness: 0.14,
    });
    const hardtopMat = new THREE.MeshStandardMaterial({
      color: 0x181b20,
      roughness: 0.84,
      metalness: 0.08,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x2a313b,
      roughness: 0.44,
      metalness: 0.78,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.14,
      metalness: 0.95,
    });
    const skidMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.36,
      metalness: 0.82,
    });
    const shackleMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      roughness: 0.35,
      metalness: 0.45,
    });
    const amberMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.9,
    });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x9fc7e8,
      roughness: 0.05,
      metalness: 0.15,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.6,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });

    this.headlightMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xfff3d1,
      emissiveIntensity: 2.2,
      roughness: 0.15,
    });
    this.roofLedMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xe0f2fe,
      emissiveIntensity: 2.2,
    });
    this.brakeLightMat = new THREE.MeshStandardMaterial({
      color: 0x991b1b,
      emissive: 0xef4444,
      emissiveIntensity: 0.45,
    });
    this.reverseLightMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      emissive: 0xffffff,
      emissiveIntensity: 0.1,
    });

    // Material batch buckets
    const paintParts: THREE.BufferGeometry[] = [];
    const compositeParts: THREE.BufferGeometry[] = [];
    const hardtopParts: THREE.BufferGeometry[] = [];
    const steelParts: THREE.BufferGeometry[] = [];
    const skidParts: THREE.BufferGeometry[] = [];
    const shackleParts: THREE.BufferGeometry[] = [];
    const amberParts: THREE.BufferGeometry[] = [];
    const glassParts: THREE.BufferGeometry[] = [];
    const headlightParts: THREE.BufferGeometry[] = [];
    const roofPodParts: THREE.BufferGeometry[] = [];
    const brakeParts: THREE.BufferGeometry[] = [];
    const reverseParts: THREE.BufferGeometry[] = [];

    // --- 1. Frame Rails, Rock Sliders, Skid Belly ---
    const railGeo = new RoundedBoxGeometry(0.11, 0.16, 3.55, 1, 0.02);
    pushPart(steelParts, railGeo, [-0.44, -0.14, 0]);
    pushPart(steelParts, railGeo, [0.44, -0.14, 0]);
    pushPart(skidParts, new RoundedBoxGeometry(0.82, 0.06, 1.35, 1, 0.02), [0, -0.21, 0.02]);

    const sliderGeo = new THREE.CylinderGeometry(0.036, 0.036, 1.68, 8);
    pushPart(steelParts, sliderGeo, [-0.88, -0.09, 0.02], [Math.PI / 2, 0, 0]);
    pushPart(steelParts, sliderGeo, [0.88, -0.09, 0.02], [Math.PI / 2, 0, 0]);

    // --- 2. Paint Bodywork, Doors, Flanks, Hood, Grille, Cab Pillars ---
    pushPart(paintParts, new RoundedBoxGeometry(1.48, 0.36, 3.45, 1, 0.04), [0, 0.12, 0.02]);
    const doorGeo = new RoundedBoxGeometry(0.14, 0.44, 1.56, 1, 0.03);
    const rearQGeo = new RoundedBoxGeometry(0.14, 0.44, 0.58, 1, 0.03);
    const frontFGeo = new RoundedBoxGeometry(0.14, 0.44, 0.52, 1, 0.03);
    const handleGeo = new RoundedBoxGeometry(0.04, 0.04, 0.14, 1, 0.01);
    const mArmGeo = new THREE.BoxGeometry(0.14, 0.035, 0.04);
    const mHouseGeo = new RoundedBoxGeometry(0.09, 0.13, 0.14, 1, 0.02);

    for (const side of [-1, 1]) {
      pushPart(paintParts, doorGeo, [side * 0.78, 0.19, -0.02]);
      pushPart(paintParts, rearQGeo, [side * 0.78, 0.19, 1.52]);
      pushPart(paintParts, frontFGeo, [side * 0.78, 0.19, -1.52]);
      pushPart(compositeParts, handleGeo, [side * 0.85, 0.28, 0.24]);
      pushPart(compositeParts, mArmGeo, [side * 0.87, 0.5, -0.56]);
      pushPart(compositeParts, mHouseGeo, [side * 0.94, 0.52, -0.57]);
    }

    pushPart(paintParts, new RoundedBoxGeometry(1.44, 0.14, 1.18, 1, 0.04), [0, 0.41, -1.18], [0.055, 0, 0]);
    pushPart(paintParts, new RoundedBoxGeometry(0.76, 0.07, 0.88, 1, 0.025), [0, 0.48, -1.14], [0.055, 0, 0]);
    const latchGeo = new RoundedBoxGeometry(0.05, 0.04, 0.12, 1, 0.01);
    pushPart(compositeParts, latchGeo, [-0.55, 0.4, -1.52]);
    pushPart(compositeParts, latchGeo, [0.55, 0.4, -1.52]);

    // Continuous Extruded Wheel-Arch Fender Flares
    const flareShape = new THREE.Shape();
    flareShape.moveTo(-0.48, -0.14);
    flareShape.lineTo(-0.28, 0.14);
    flareShape.lineTo(0.28, 0.14);
    flareShape.lineTo(0.48, -0.14);
    flareShape.lineTo(0.41, -0.18);
    flareShape.lineTo(0.24, 0.07);
    flareShape.lineTo(-0.24, 0.07);
    flareShape.lineTo(-0.41, -0.18);
    flareShape.closePath();

    const flareGeo = new THREE.ExtrudeGeometry(flareShape, {
      depth: 0.22,
      bevelEnabled: true,
      bevelThickness: 0.018,
      bevelSize: 0.015,
      bevelSegments: 1,
    });
    flareGeo.rotateY(Math.PI / 2);
    flareGeo.translate(-0.11, 0, 0);
    for (const [fx, fy, fz] of [
      [-0.86, 0.24, -1.32],
      [0.86, 0.24, -1.32],
      [-0.86, 0.24, 1.32],
      [0.86, 0.24, 1.32],
    ] as Array<[number, number, number]>) {
      pushPart(compositeParts, flareGeo, [fx, fy, fz]);
    }

    // Front Grille, Bezels & Lights
    pushPart(paintParts, new RoundedBoxGeometry(1.42, 0.38, 0.1, 1, 0.03), [0, 0.22, -1.78]);
    pushPart(compositeParts, new THREE.BoxGeometry(0.88, 0.28, 0.04), [0, 0.22, -1.8]);
    const slotGeo = new RoundedBoxGeometry(0.065, 0.24, 0.05, 1, 0.01);
    for (let s = -3; s <= 3; s++) {
      pushPart(steelParts, slotGeo, [s * 0.115, 0.22, -1.815]);
    }

    const bezelGeo = new THREE.TorusGeometry(0.11, 0.018, 6, 16);
    const lensGeo = new THREE.CylinderGeometry(0.095, 0.095, 0.04, 14);
    const markerGeo = new RoundedBoxGeometry(0.09, 0.045, 0.04, 1, 0.01);
    for (const hx of [-0.54, 0.54]) {
      pushPart(steelParts, bezelGeo, [hx, 0.23, -1.83]);
      pushPart(headlightParts, lensGeo, [hx, 0.23, -1.82], [Math.PI / 2, 0, 0]);
      pushPart(amberParts, markerGeo, [hx * 1.38, 0.21, -1.81]);
    }

    // Steel Winch Bumper (isolatable breakaway part!), Skid, Winch Drum & Cable, Shackles, Rear Bumper
    const frontBumperParts: THREE.BufferGeometry[] = [];
    pushPart(frontBumperParts, new RoundedBoxGeometry(1.62, 0.18, 0.28, 1, 0.03), [0, -0.02, -1.92]);
    pushPart(frontBumperParts, new THREE.TorusGeometry(0.36, 0.032, 6, 14, Math.PI), [0, 0.06, -1.96], [0.28, 0, 0]);
    pushPart(skidParts, new RoundedBoxGeometry(1.18, 0.05, 0.44, 1, 0.015), [0, -0.14, -1.76], [-0.48, 0, 0]);
    pushPart(compositeParts, new RoundedBoxGeometry(0.46, 0.15, 0.18, 1, 0.02), [0, 0.09, -1.9]);
    const coilGeo = new THREE.TorusGeometry(0.058, 0.012, 5, 12);
    for (let c = -3; c <= 3; c++) {
      pushPart(skidParts, coilGeo, [c * 0.022, 0.09, -1.9], [0, Math.PI / 2, 0]);
    }
    const shackleGeo = new THREE.TorusGeometry(0.065, 0.022, 6, 12);
    pushPart(shackleParts, shackleGeo, [-0.52, -0.03, -2.06]);
    pushPart(shackleParts, shackleGeo, [0.52, -0.03, -2.06]);
    pushPart(steelParts, new RoundedBoxGeometry(1.72, 0.18, 0.22, 1, 0.03), [0, -0.02, 1.84]);

    // Cab Pillars, Hardtop, Quarter Windows, Windshield, Snorkel, Roof Rack & LED Pods
    const pillarGeo = new RoundedBoxGeometry(0.085, 0.68, 0.095, 1, 0.02);
    for (const [px, py, pz, tiltX] of [
      [-0.71, 0.72, -0.52, -0.24],
      [0.71, 0.72, -0.52, -0.24],
      [-0.72, 0.72, 0.34, 0],
      [0.72, 0.72, 0.34, 0],
      [-0.71, 0.72, 1.56, 0.08],
      [0.71, 0.72, 1.56, 0.08],
    ] as Array<[number, number, number, number]>) {
      pushPart(paintParts, pillarGeo, [px, py, pz], [tiltX, 0, 0]);
    }

    pushPart(hardtopParts, new RoundedBoxGeometry(1.56, 0.1, 2.08, 1, 0.03), [0, 1.07, 0.56]);
    const qPanelGeo = new RoundedBoxGeometry(0.06, 0.62, 1.15, 1, 0.02);
    const qGlassGeo = new THREE.PlaneGeometry(0.84, 0.36);
    for (const side of [-1, 1]) {
      pushPart(hardtopParts, qPanelGeo, [side * 0.74, 0.73, 1.0]);
      pushPart(glassParts, qGlassGeo, [side * 0.78, 0.75, 0.96], [0, side * (Math.PI / 2), 0]);
    }
    pushPart(glassParts, new THREE.PlaneGeometry(1.36, 0.6), [0, 0.73, -0.53], [-0.24, 0, 0]);

    pushPart(compositeParts, new THREE.CylinderGeometry(0.044, 0.048, 0.76, 8), [0.83, 0.72, -0.56], [-0.2, 0, 0]);
    pushPart(compositeParts, new THREE.CylinderGeometry(0.09, 0.06, 0.14, 10), [0.83, 1.11, -0.47]);

    pushPart(steelParts, new RoundedBoxGeometry(1.42, 0.06, 1.72, 1, 0.02), [0, 1.15, 0.64]);
    pushPart(steelParts, new RoundedBoxGeometry(1.22, 0.08, 0.1, 1, 0.02), [0, 1.2, -0.34]);
    const podGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.04, 8);
    for (let i = -2.5; i <= 2.5; i += 1) {
      pushPart(roofPodParts, podGeo, [i * 0.2, 1.2, -0.39], [Math.PI / 2, 0, 0]);
    }

    const tailGeo = new RoundedBoxGeometry(0.14, 0.24, 0.07, 1, 0.02);
    const revGeo = new THREE.BoxGeometry(0.1, 0.05, 0.04);
    for (const hx of [-0.68, 0.68]) {
      pushPart(brakeParts, tailGeo, [hx, 0.26, 1.79]);
      pushPart(reverseParts, revGeo, [hx, 0.12, 1.81]);
    }

    // Interior Dash, Seats, Shifter Boot
    pushPart(compositeParts, new RoundedBoxGeometry(1.42, 0.24, 0.44, 1, 0.03), [0, 0.38, -0.46]);
    const cushionGeo = new RoundedBoxGeometry(0.42, 0.1, 0.44, 1, 0.02);
    const backrestGeo = new RoundedBoxGeometry(0.4, 0.52, 0.1, 1, 0.02);
    for (const sx of [-0.36, 0.36]) {
      pushPart(compositeParts, cushionGeo, [sx, 0.22, 0.06]);
      pushPart(compositeParts, backrestGeo, [sx, 0.5, 0.26], [-0.14, 0, 0]);
    }
    pushPart(compositeParts, new THREE.ConeGeometry(0.055, 0.08, 10), [0.02, 0.27, -0.22]);

    // Emit merged static chassis meshes
    const addBatch = (
      parts: THREE.BufferGeometry[],
      mat: THREE.Material,
      castShadow: boolean,
      receiveShadow: boolean
    ) => {
      const m = new THREE.Mesh(mergeGeometries(parts, false)!, mat);
      m.castShadow = castShadow;
      m.receiveShadow = receiveShadow;
      this.chassisGroup.add(m);
      return m;
    };

    addBatch(paintParts, this.paintMat, true, true);
    addBatch(compositeParts, compositeMat, true, true);
    addBatch(hardtopParts, hardtopMat, true, true);
    addBatch(steelParts, steelMat, true, false);
    addBatch(skidParts, skidMat, false, false);
    addBatch(shackleParts, shackleMat, false, false);
    addBatch(amberParts, amberMat, false, false);
    addBatch(glassParts, glassMat, false, false);
    addBatch(headlightParts, this.headlightMat, false, false);
    this.roofPodMesh = addBatch(roofPodParts, this.roofLedMat, false, false);
    this.frontBumperMesh = addBatch(frontBumperParts, steelMat, true, false);
    addBatch(brakeParts, this.brakeLightMat, false, false);
    addBatch(reverseParts, this.reverseLightMat, false, false);

    // Merged Specialist Roof / Utility Kits (1 draw call for whichever rig is active)
    const kitMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.45,
      metalness: 0.45,
    });
    const addKit = (id: SpecialistRigId, parts: THREE.BufferGeometry[]) => {
      const m = new THREE.Mesh(mergeGeometries(parts, false)!, kitMat);
      m.castShadow = true;
      m.visible = id === this.currentRigId;
      this.chassisGroup.add(m);
      this.rigKits.set(id, m);
    };

    // Driller: Rear pneumatic drill mast + red roof dynamite crate
    const drillerParts: THREE.BufferGeometry[] = [];
    pushColoredPart(drillerParts, new THREE.BoxGeometry(0.18, 0.95, 0.18), [0, 0.88, 1.48], 0xf59e0b);
    pushColoredPart(drillerParts, new THREE.CylinderGeometry(0.04, 0.015, 0.72, 8), [0, 0.65, 1.66], 0xe2e8f0, [0.35, 0, 0]);
    pushColoredPart(drillerParts, new THREE.BoxGeometry(0.68, 0.24, 0.54), [0.22, 1.06, 0.42], 0xdc2626);
    pushColoredPart(drillerParts, new THREE.BoxGeometry(0.55, 0.18, 0.22), [-0.3, 1.04, 0.42], 0xfacc15);
    addKit('driller', drillerParts);

    // Forestry: Steel A-pillar limb risers + orange chainsaw roof box
    const forestryParts: THREE.BufferGeometry[] = [];
    pushColoredPart(forestryParts, new THREE.CylinderGeometry(0.018, 0.018, 1.35, 6), [-0.74, 0.74, -1.05], 0x334155, [-0.95, 0, 0]);
    pushColoredPart(forestryParts, new THREE.CylinderGeometry(0.018, 0.018, 1.35, 6), [0.74, 0.74, -1.05], 0x334155, [-0.95, 0, 0]);
    pushColoredPart(forestryParts, new THREE.BoxGeometry(0.75, 0.22, 0.48), [0, 1.05, 0.35], 0xea580c);
    pushColoredPart(forestryParts, new THREE.BoxGeometry(0.14, 0.08, 0.68), [-0.46, 1.02, 0.35], 0xcbd5e1);
    addKit('forestry', forestryParts);

    // Pioneer: Tall raised right-side Snorkel + twin-track alloy folding bridge on roof
    const pioneerParts: THREE.BufferGeometry[] = [];
    pushColoredPart(pioneerParts, new THREE.CylinderGeometry(0.06, 0.06, 0.92, 8), [0.85, 0.62, -0.58], 0x111827);
    pushColoredPart(pioneerParts, new THREE.BoxGeometry(0.14, 0.14, 0.24), [0.85, 1.08, -0.62], 0x1e293b);
    pushColoredPart(pioneerParts, new THREE.BoxGeometry(0.38, 0.14, 1.75), [-0.36, 1.04, 0.18], 0x94a3b8);
    pushColoredPart(pioneerParts, new THREE.BoxGeometry(0.38, 0.14, 1.75), [0.36, 1.04, 0.18], 0x94a3b8);
    addKit('pioneer', pioneerParts);

    // Recon: Quad roof floodlight pod bar + glowing cyan sensor pod
    const reconParts: THREE.BufferGeometry[] = [];
    pushColoredPart(reconParts, new THREE.BoxGeometry(1.36, 0.12, 0.18), [0, 1.02, -0.35], 0x1e293b);
    for (const px of [-0.48, -0.16, 0.16, 0.48]) {
      pushColoredPart(reconParts, new THREE.CylinderGeometry(0.08, 0.07, 0.1, 8), [px, 1.04, -0.46], 0xe0f2fe, [Math.PI / 2, 0, 0]);
    }
    pushColoredPart(reconParts, new THREE.CylinderGeometry(0.09, 0.11, 0.16, 8), [0, 1.05, 0.55], 0x06b6d4);
    addKit('recon', reconParts);

    // Tailgate Spare Wheel (no shadow cast to save extra shadow pass)
    const spareTire = this.buildWheelMesh(0.39, 0.26, false);
    spareTire.rotation.y = Math.PI / 2;
    spareTire.position.set(0, 0.44, 1.88);
    this.chassisGroup.add(spareTire);

    // Animated Dual Wipers (castShadow = false)
    const makeWiper = (baseX: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(baseX, 0.48, -0.63);
      pivot.rotation.x = -0.24;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.42, 0.018), compositeMat);
      arm.position.set(0, 0.21, 0);
      pivot.add(arm);
      this.chassisGroup.add(pivot);
      return pivot;
    };
    this.wiperLeft = makeWiper(-0.34);
    this.wiperRight = makeWiper(0.18);

    // --- 3. Consolidated Dynamic Night Lighting & Contact Shadow ---
    this.forwardSpot = new THREE.SpotLight(0xfff4d6, 95, 76, Math.PI / 3.4, 0.52, 1.1);
    this.forwardSpot.position.set(0, 0.72, -1.65);
    this.forwardSpot.target.position.set(0, -0.35, -22);
    this.forwardSpot.visible = false;
    this.chassisGroup.add(this.forwardSpot, this.forwardSpot.target);

    this.underbodyRockLight = new THREE.PointLight(0xe0f2fe, 0, 7.5, 1.5);
    this.underbodyRockLight.position.set(0, -0.18, 0);
    this.underbodyRockLight.visible = false;
    this.chassisGroup.add(this.underbodyRockLight);

    this.contactShadowMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(2.15, 4.15),
      new THREE.MeshBasicMaterial({
        map: createContactShadowTexture(),
        transparent: true,
        depthWrite: false,
      })
    );
    this.contactShadowMesh.rotation.x = -Math.PI / 2;
    this.root.add(this.contactShadowMesh);

    this.beamMat = createBeamMaterial();
    const beamGeo = new THREE.ConeGeometry(2.6, 13.5, 16, 1, true);
    beamGeo.translate(0, -6.75, 0);
    beamGeo.rotateX(Math.PI / 2);
    const beamParts: THREE.BufferGeometry[] = [];
    pushPart(beamParts, beamGeo, [-0.54, 0.24, -1.86]);
    pushPart(beamParts, beamGeo, [0.54, 0.24, -1.86]);
    this.beamMesh = new THREE.Mesh(mergeGeometries(beamParts, false)!, this.beamMat);
    this.beamMesh.visible = false;
    this.chassisGroup.add(this.beamMesh);

    // --- 4. 512x256 Digital Off-Road Gauge Cluster (no mipmap stalls) ---
    this.dashCanvas = document.createElement('canvas');
    this.dashCanvas.width = 512;
    this.dashCanvas.height = 256;
    this.dashCtx = this.dashCanvas.getContext('2d')!;
    this.dashTexture = new THREE.CanvasTexture(this.dashCanvas);
    this.dashTexture.colorSpace = THREE.SRGBColorSpace;
    this.dashTexture.generateMipmaps = false;
    this.dashTexture.minFilter = THREE.LinearFilter;

    const clusterScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.36, 0.16),
      new THREE.MeshBasicMaterial({ map: this.dashTexture })
    );
    clusterScreen.position.set(-0.34, 0.54, -0.48);
    clusterScreen.rotation.x = -0.15;
    this.chassisGroup.add(clusterScreen);

    // Merged Steering Wheel + Top Center Stripe
    const columnPivot = new THREE.Group();
    columnPivot.position.set(-0.34, 0.42, -0.27);
    columnPivot.rotation.x = -0.46;
    this.chassisGroup.add(columnPivot);

    this.steeringWheelGroup = new THREE.Group();
    columnPivot.add(this.steeringWheelGroup);

    const swParts: THREE.BufferGeometry[] = [];
    pushPart(swParts, new THREE.TorusGeometry(0.135, 0.017, 8, 22), [0, 0, 0]);
    pushPart(swParts, new THREE.CylinderGeometry(0.04, 0.04, 0.036, 12), [0, 0, 0], [Math.PI / 2, 0, 0]);
    const swSpoke = new THREE.BoxGeometry(0.13, 0.021, 0.014);
    for (const ang of [0, Math.PI, -Math.PI / 2]) {
      pushPart(swParts, swSpoke, [Math.cos(ang) * 0.065, Math.sin(ang) * 0.065, 0], [0, 0, ang]);
    }
    this.steeringWheelGroup.add(new THREE.Mesh(mergeGeometries(swParts, false)!, compositeMat));

    const topMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.036, 0.036),
      new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0x9a3412, emissiveIntensity: 0.4 })
    );
    topMarker.position.set(0, 0.135, 0);
    this.steeringWheelGroup.add(topMarker);

    // Merged H-Shifter Stick + Knob
    this.shifterPivot = new THREE.Group();
    this.shifterPivot.position.set(0.02, 0.24, -0.22);
    this.chassisGroup.add(this.shifterPivot);
    const shParts: THREE.BufferGeometry[] = [];
    pushPart(shParts, new THREE.CylinderGeometry(0.01, 0.012, 0.2, 8), [0, 0.1, 0]);
    pushPart(shParts, new THREE.SphereGeometry(0.026, 10, 8), [0, 0.21, 0]);
    this.shifterPivot.add(new THREE.Mesh(mergeGeometries(shParts, false)!, shackleMat));

    // --- 5. Merged Solid Axles, Driveshafts & Instanced 4-Link Suspension ---
    const makeMergedAxle = () => {
      const parts: THREE.BufferGeometry[] = [];
      pushPart(parts, new THREE.CylinderGeometry(0.055, 0.055, 1.74, 10), [0, 0, 0], [0, 0, Math.PI / 2]);
      pushPart(parts, new THREE.SphereGeometry(0.145, 10, 8), [0, 0, 0]);
      const m = new THREE.Mesh(mergeGeometries(parts, false)!, steelMat);
      this.root.add(m);
      return m;
    };
    this.frontAxleMesh = makeMergedAxle();
    this.rearAxleMesh = makeMergedAxle();

    this.frontDriveshaft = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.25, 8), skidMat);
    this.rearDriveshaft = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.25, 8), skidMat);
    this.root.add(this.frontDriveshaft, this.rearDriveshaft);

    const springMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.35, metalness: 0.3 });
    const linkMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.7 });

    this.springInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.062, 0.062, 0.42, 8), springMat, 4);
    this.shockInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.022, 0.022, 0.46, 6), chromeMat, 4);
    this.linkInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.024, 0.024, 0.78, 6), linkMat, 4);
    this.root.add(this.springInst, this.shockInst, this.linkInst);

    const wheelIds: WheelId[] = ['FL', 'FR', 'RL', 'RR'];
    for (const id of wheelIds) {
      const steerGrp = new THREE.Group();
      const spinGrp = this.buildWheelMesh(WHEEL_RADIUS, 0.32, true);
      steerGrp.add(spinGrp);
      this.root.add(steerGrp);
      this.wheelSteerGroups.set(id, steerGrp);
      this.wheelSpinMeshes.set(id, spinGrp);
    }

    // --- 6. Mud / Snow / Dust Particle Pool ---
    const pGeo = new THREE.DodecahedronGeometry(0.11, 0);
    for (let i = 0; i < 40; i++) {
      const pMat = new THREE.MeshBasicMaterial({ color: 0x6b5344, transparent: true, opacity: 0.7 });
      const mesh = new THREE.Mesh(pGeo, pMat);
      mesh.visible = false;
      this.root.add(mesh);
      this.particlePool.push({ mesh, vel: new THREE.Vector3(), life: 0, maxLife: 0.55 });
    }
  }

  setBodyColor(hex: number): void {
    this.paintMat.color.setHex(hex);
  }

  setSpecialistRig(rigId: SpecialistRigId): void {
    this.currentRigId = rigId;
    for (const [id, mesh] of this.rigKits) {
      mesh.visible = id === rigId;
    }
  }

  setBrokenParts(broken: BreakawayPartId[], lightBoostMul = 1.0): void {
    this.lightBoostMul = lightBoostMul;
    this.frontBumperMesh.visible = !broken.includes('front_bumper');
    this.lightsBroken = broken.includes('roof_lights');
    this.roofPodMesh.visible = !this.lightsBroken;
    if (this.currentRigId === 'pioneer') {
      const kit = this.rigKits.get('pioneer');
      if (kit) kit.visible = !broken.includes('snorkel');
    }
  }

  private buildWheelMesh(radius: number, width: number, castShadow: boolean): THREE.Group {
    const grp = new THREE.Group();
    const rubberMat = new THREE.MeshStandardMaterial({
      color: 0x17191d,
      roughness: 0.88,
      metalness: 0.04,
      normalMap: this.rubberNor,
      normalScale: new THREE.Vector2(0.45, 0.45),
    });
    const rimGunmetalMat = new THREE.MeshStandardMaterial({
      color: 0x4b5563,
      roughness: 0.32,
      metalness: 0.86,
    });

    const hw = width * 0.5;
    const innerR = radius * 0.54;
    const bulgeR = radius * 0.82;
    const pts = [
      new THREE.Vector2(innerR, -hw * 0.88),
      new THREE.Vector2(bulgeR, -hw * 1.03),
      new THREE.Vector2(radius * 0.96, -hw * 0.82),
      new THREE.Vector2(radius * 0.98, 0),
      new THREE.Vector2(radius * 0.96, hw * 0.82),
      new THREE.Vector2(bulgeR, hw * 1.03),
      new THREE.Vector2(innerR, hw * 0.88),
    ];
    const rubberParts: THREE.BufferGeometry[] = [];
    const carcassGeo = new THREE.LatheGeometry(pts, 20);
    carcassGeo.rotateZ(Math.PI / 2);
    rubberParts.push(toNormalizedNonIndexed(carcassGeo));

    const lugBase = new THREE.BoxGeometry(width * 0.46, 0.036, 0.068);
    const lugCount = 16;
    for (let i = 0; i < lugCount; i++) {
      const a = (i / lugCount) * Math.PI * 2;
      const sideOffset = i % 2 === 0 ? hw * 0.32 : -hw * 0.32;
      pushPart(
        rubberParts,
        lugBase,
        [sideOffset, Math.cos(a) * radius * 0.97, Math.sin(a) * radius * 0.97],
        [-a, i % 2 === 0 ? 0.22 : -0.22, 0]
      );
    }

    const tire = new THREE.Mesh(mergeGeometries(rubberParts, false)!, rubberMat);
    tire.castShadow = castShadow;
    tire.receiveShadow = castShadow;
    grp.add(tire);

    const rimParts: THREE.BufferGeometry[] = [];
    const barrelGeo = new THREE.CylinderGeometry(innerR, innerR, width * 0.9, 14);
    barrelGeo.rotateZ(Math.PI / 2);
    rimParts.push(toNormalizedNonIndexed(barrelGeo));

    const spokeBase = new THREE.BoxGeometry(0.04, innerR * 1.85, 0.05);
    for (let s = 0; s < 6; s++) {
      const ang = (s / 6) * Math.PI * 2;
      pushPart(rimParts, spokeBase, [hw * 0.72, 0, 0], [ang, 0, 0]);
    }

    const ringBase = new THREE.TorusGeometry(innerR * 1.02, 0.022, 6, 16);
    ringBase.rotateY(Math.PI / 2);
    pushPart(rimParts, ringBase, [-hw * 0.92, 0, 0]);
    pushPart(rimParts, ringBase, [hw * 0.92, 0, 0]);

    const lockHubGeo = new THREE.CylinderGeometry(0.055, 0.065, 0.08, 10);
    lockHubGeo.rotateZ(Math.PI / 2);
    pushPart(rimParts, lockHubGeo, [hw * 0.86, 0, 0]);

    const rimMesh = new THREE.Mesh(mergeGeometries(rimParts, false)!, rimGunmetalMat);
    grp.add(rimMesh);

    return grp;
  }

  update(
    vehicle: Vehicle4x4,
    telemetry: VehicleTelemetry,
    steerInput: number,
    steeringDegrees: number,
    brakeInput: number,
    dt: number,
    timeSec: number,
    isDarkForLights = false
  ): void {
    const pos = vehicle.getPosition();
    const quat = vehicle.getQuaternion();

    this.chassisGroup.position.copy(pos);
    this.chassisGroup.quaternion.copy(quat);

    const maxWheelTurnRad = ((steeringDegrees * 0.5) * Math.PI) / 180;
    this.steeringWheelGroup.rotation.z = -steerInput * Math.min(maxWheelTurnRad, Math.PI * 2.5);

    const gearPitch =
      telemetry.gear === -1
        ? 0.24
        : telemetry.gear === 0
          ? 0
          : telemetry.gear % 2 === 1
            ? -0.2
            : 0.2;
    const gearRoll =
      telemetry.gear <= 2 && telemetry.gear > 0
        ? 0.14
        : telemetry.gear >= 5 || telemetry.gear === -1
          ? -0.14
          : 0;
    this.shifterPivot.rotation.set(gearPitch, 0, gearRoll);

    if (telemetry.wipersOn) {
      this.wiperPhase += dt * 4.2;
      const sweep = Math.sin(this.wiperPhase) * 0.65 - 0.1;
      this.wiperLeft.rotation.z = sweep;
      this.wiperRight.rotation.z = sweep;
    } else {
      this.wiperLeft.rotation.z = -0.82;
      this.wiperRight.rotation.z = -0.82;
    }

    // Dynamic Lighting & Contact Shadow
    const lightsOn = telemetry.headlightsOn && !this.lightsBroken;
    const nightActive = lightsOn && isDarkForLights;
    const lightMul = SPECIALIST_RIGS[this.currentRigId].spotLightMul * this.lightBoostMul;
    this.forwardSpot.visible = nightActive;
    this.forwardSpot.distance = 76 * lightMul;
    this.forwardSpot.intensity = nightActive ? 105 * lightMul : 0;

    this.underbodyRockLight.visible = nightActive;
    this.underbodyRockLight.intensity = nightActive ? 3.5 * lightMul : 0;

    this.headlightMat.emissiveIntensity = telemetry.headlightsOn ? (this.lightsBroken ? 0.35 : 2.4) : 0.08;
    this.roofLedMat.emissiveIntensity = lightsOn ? 2.6 * Math.min(1.6, this.lightBoostMul) : 0.08;
    this.beamMat.uniforms['uIntensity'].value = nightActive ? 0.95 : 0.0;
    this.beamMesh.visible = nightActive;

    const avgContactY =
      telemetry.wheels.reduce((sum, w) => sum + w.worldContactPos.y, 0) /
      Math.max(1, telemetry.wheels.length);
    const eulerShadow = new THREE.Euler().setFromQuaternion(quat, 'YXZ');
    this.contactShadowMesh.position.set(pos.x, avgContactY + 0.04, pos.z);
    this.contactShadowMesh.rotation.set(-Math.PI / 2, 0, eulerShadow.y);

    this.brakeLightMat.emissiveIntensity = brakeInput > 0.08 || telemetry.handbrake ? 3.0 : 0.4;
    this.reverseLightMat.emissiveIntensity = telemetry.gear === -1 ? 2.6 : 0.06;

    // Update 4 wheels & Instanced suspension + live axles + driveshafts
    const wheelStates = vehicle.getWheelVisualStates();
    this.updateRunningGear(
      pos,
      quat,
      wheelStates.map((w) => {
        const hub = w.worldHubPos.clone();
        hub.y -= w.sinkageMeters * 0.72;
        return {
          id: w.id,
          hubPos: hub,
          steerAngleRad: w.steerAngleRad,
          spinAngleRad: w.spinAngleRad,
          grounded: w.grounded,
          slipRatio: w.slipRatio,
          sinkageMeters: w.sinkageMeters,
          surface: w.surface,
        };
      }),
      telemetry.speedKmh,
      dt,
      true
    );

    for (const p of this.particlePool) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 9.5 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      const alpha = p.life / p.maxLife;
      p.mesh.scale.setScalar(0.7 + (1 - alpha) * 1.4);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = alpha * 0.65;
    }

    // Throttle dashboard texture upload (only fast when in cockpit view!)
    const dashInterval = telemetry.cameraMode === 'cockpit' ? 0.065 : 0.5;
    if (this.lastDashDrawTime < 0 || timeSec - this.lastDashDrawTime > dashInterval) {
      this.lastDashDrawTime = timeSec;
      this.drawDashCluster(telemetry);
    }
  }

  /** Updates a synchronized multiplayer peer rig without heavy local spotlights or dash canvas redraws. */
  applyRemotePose(
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    wheels: Array<{
      id: WheelId;
      hubPos: THREE.Vector3;
      steerAngleRad: number;
      spinAngleRad: number;
    }>,
    headlightsOn: boolean,
    braking: boolean,
    reversing: boolean,
    speedKmh: number,
    dt: number,
    isDark: boolean
  ): void {
    this.chassisGroup.position.copy(pos);
    this.chassisGroup.quaternion.copy(quat);

    this.forwardSpot.visible = false;
    this.underbodyRockLight.visible = false;
    this.headlightMat.emissiveIntensity = headlightsOn ? 2.4 : 0.08;
    this.roofLedMat.emissiveIntensity = headlightsOn ? 2.4 : 0.08;
    this.beamMesh.visible = headlightsOn && isDark;
    this.beamMat.uniforms['uIntensity'].value = headlightsOn && isDark ? 0.72 : 0.0;

    this.brakeLightMat.emissiveIntensity = braking ? 3.0 : 0.4;
    this.reverseLightMat.emissiveIntensity = reversing ? 2.6 : 0.06;

    const eulerShadow = new THREE.Euler().setFromQuaternion(quat, 'YXZ');
    const avgHubY =
      wheels.length > 0
        ? wheels.reduce((sum, w) => sum + (w.hubPos.y - WHEEL_RADIUS), 0) / wheels.length
        : pos.y - 0.85;
    this.contactShadowMesh.position.set(pos.x, avgHubY + 0.04, pos.z);
    this.contactShadowMesh.rotation.set(-Math.PI / 2, 0, eulerShadow.y);

    this.updateRunningGear(
      pos,
      quat,
      wheels.map((w) => ({
        id: w.id,
        hubPos: w.hubPos,
        steerAngleRad: w.steerAngleRad,
        spinAngleRad: w.spinAngleRad,
        grounded: true,
        slipRatio: 0,
        sinkageMeters: 0,
        surface: 'hardpack',
      })),
      speedKmh,
      dt,
      false
    );
  }

  dispose(): void {
    this.scene.remove(this.root);
    this.dashTexture.dispose();
    this.rubberNor.dispose();
  }

  private updateRunningGear(
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    wheels: Array<{
      id: WheelId;
      hubPos: THREE.Vector3;
      steerAngleRad: number;
      spinAngleRad: number;
      grounded: boolean;
      slipRatio: number;
      sinkageMeters: number;
      surface: keyof typeof SURFACES;
    }>,
    speedKmh: number,
    dt: number,
    emitParticles: boolean
  ): void {
    const hubById = new Map<WheelId, THREE.Vector3>();
    const mountLocals: Record<WheelId, THREE.Vector3> = {
      FL: new THREE.Vector3(-0.76, 0.08, -1.32),
      FR: new THREE.Vector3(0.76, 0.08, -1.32),
      RL: new THREE.Vector3(-0.76, 0.08, 1.32),
      RR: new THREE.Vector3(0.76, 0.08, 1.32),
    };
    const linkChassisLocals: Record<WheelId, THREE.Vector3> = {
      FL: new THREE.Vector3(-0.46, -0.16, -0.58),
      FR: new THREE.Vector3(0.46, -0.16, -0.58),
      RL: new THREE.Vector3(-0.46, -0.16, 0.58),
      RR: new THREE.Vector3(0.46, -0.16, 0.58),
    };
    const upVec = new THREE.Vector3(0, 1, 0);
    const m4 = new THREE.Matrix4();
    const qTmp = new THREE.Quaternion();
    const sTmp = new THREE.Vector3();

    for (let idx = 0; idx < wheels.length; idx++) {
      const w = wheels[idx];
      const steerGrp = this.wheelSteerGroups.get(w.id)!;
      const spinGrp = this.wheelSpinMeshes.get(w.id)!;
      hubById.set(w.id, w.hubPos);

      steerGrp.position.copy(w.hubPos);
      steerGrp.quaternion.copy(quat);
      steerGrp.rotateY(w.steerAngleRad);
      spinGrp.rotation.x = w.spinAngleRad;

      const perchWorld = mountLocals[w.id].clone().applyQuaternion(quat).add(pos);
      const axleAttach = w.hubPos.clone().lerp(pos, 0.14);
      const mid = perchWorld.clone().add(axleAttach).multiplyScalar(0.5);
      const dir = perchWorld.clone().sub(axleAttach);
      const len = Math.max(0.16, dir.length());
      dir.normalize();
      qTmp.setFromUnitVectors(upVec, dir);

      sTmp.set(1, len / 0.42, 1);
      m4.compose(mid, qTmp, sTmp);
      this.springInst.setMatrixAt(idx, m4);

      sTmp.set(1, len / 0.46, 1);
      m4.compose(mid, qTmp, sTmp);
      this.shockInst.setMatrixAt(idx, m4);

      const frameMount = linkChassisLocals[w.id].clone().applyQuaternion(quat).add(pos);
      const linkDir = axleAttach.clone().sub(frameMount);
      const linkLen = Math.max(0.2, linkDir.length());
      linkDir.normalize();
      qTmp.setFromUnitVectors(upVec, linkDir);
      const linkMid = frameMount.clone().add(axleAttach).multiplyScalar(0.5);
      sTmp.set(1, linkLen / 0.78, 1);
      m4.compose(linkMid, qTmp, sTmp);
      this.linkInst.setMatrixAt(idx, m4);

      if (
        emitParticles &&
        w.grounded &&
        (w.slipRatio > 0.12 || (Math.abs(speedKmh) > 8 && w.sinkageMeters > 0.03)) &&
        Math.random() < 0.35
      ) {
        this.spawnParticle(
          w.hubPos.x,
          w.hubPos.y - WHEEL_RADIUS * 0.7,
          w.hubPos.z,
          SURFACES[w.surface].colorHex
        );
      }
    }
    this.springInst.instanceMatrix.needsUpdate = true;
    this.shockInst.instanceMatrix.needsUpdate = true;
    this.linkInst.instanceMatrix.needsUpdate = true;

    const fl = hubById.get('FL');
    const fr = hubById.get('FR');
    const rl = hubById.get('RL');
    const rr = hubById.get('RR');
    if (!fl || !fr || !rl || !rr) return;

    const updateAxle = (axle: THREE.Mesh, leftHub: THREE.Vector3, rightHub: THREE.Vector3) => {
      const mid = leftHub.clone().add(rightHub).multiplyScalar(0.5);
      axle.position.copy(mid);
      const rightDir = rightHub.clone().sub(leftHub).normalize();
      const fwdDir = new THREE.Vector3(0, 0, -1).applyQuaternion(quat).normalize();
      const upDir = new THREE.Vector3().crossVectors(rightDir, fwdDir).normalize();
      const orthoFwd = new THREE.Vector3().crossVectors(upDir, rightDir).normalize();
      const m = new THREE.Matrix4().makeBasis(rightDir, upDir, orthoFwd.negate());
      axle.quaternion.setFromRotationMatrix(m);
      return mid;
    };

    const frontCenter = updateAxle(this.frontAxleMesh, fl, fr);
    const rearCenter = updateAxle(this.rearAxleMesh, rl, rr);

    this.driveshaftAngle += (speedKmh / 3.6) * dt * 6.5;
    const tCasePos = new THREE.Vector3(0, -0.18, 0).applyQuaternion(quat).add(pos);
    const updateShaft = (shaft: THREE.Mesh, target: THREE.Vector3) => {
      const d = target.clone().sub(tCasePos);
      const len = Math.max(0.25, d.length());
      d.normalize();
      shaft.position.copy(tCasePos).add(target).multiplyScalar(0.5);
      shaft.quaternion.setFromUnitVectors(upVec, d);
      shaft.rotateY(this.driveshaftAngle);
      shaft.scale.set(1, len / 1.25, 1);
    };
    updateShaft(this.frontDriveshaft, frontCenter);
    updateShaft(this.rearDriveshaft, rearCenter);
  }

  private spawnParticle(x: number, y: number, z: number, colorHex: number): void {
    const p = this.particlePool[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % this.particlePool.length;
    p.mesh.position.set(x + (Math.random() - 0.5) * 0.25, y, z + (Math.random() - 0.5) * 0.25);
    p.vel.set((Math.random() - 0.5) * 2.4, 1.8 + Math.random() * 2.5, (Math.random() - 0.5) * 2.4);
    p.life = 0.45 + Math.random() * 0.25;
    p.maxLife = p.life;
    (p.mesh.material as THREE.MeshBasicMaterial).color.setHex(colorHex);
    p.mesh.visible = true;
  }

  private drawDashCluster(t: VehicleTelemetry): void {
    const ctx = this.dashCtx;
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, 504, 248);

    const rpmFrac = Math.min(1, t.rpm / 5600);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(24, 24, 464, 28);
    ctx.fillStyle = rpmFrac > 0.84 ? '#ef4444' : rpmFrac > 0.65 ? '#f59e0b' : '#38bdf8';
    ctx.fillRect(24, 24, Math.round(464 * rpmFrac), 28);

    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 18px monospace';
    ctx.fillText(`RPM ${Math.round(t.rpm)}`, 26, 74);

    ctx.fillStyle = t.stalled ? '#ef4444' : '#facc15';
    ctx.font = 'bold 84px sans-serif';
    ctx.fillText(t.stalled ? 'STALL' : t.gearLabel, 28, 171);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 56px monospace';
    ctx.fillText(`${Math.round(t.speedKmh)}`, 210, 149);
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText('KM/H', 214, 176);

    const drawBadge = (x: number, y: number, label: string, active: boolean, activeCol: string) => {
      ctx.fillStyle = active ? activeCol : '#1e293b';
      ctx.fillRect(x, y, 88, 34);
      ctx.fillStyle = active ? '#090d14' : '#64748b';
      ctx.font = 'bold 18px sans-serif';
      ctx.fillText(label, x + 10, y + 24);
    };

    drawBadge(24, 200, t.range, true, '#38bdf8');
    drawBadge(122, 200, 'F-LOCK', t.frontDiffLocked, '#f59e0b');
    drawBadge(220, 200, 'R-LOCK', t.rearDiffLocked, '#f59e0b');

    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 20px monospace';
    ctx.fillText(`PITCH ${t.pitchDeg >= 0 ? '+' : ''}${Math.round(t.pitchDeg)}°`, 340, 125);
    ctx.fillText(`ROLL  ${t.rollDeg >= 0 ? '+' : ''}${Math.round(t.rollDeg)}°`, 340, 159);
    ctx.fillStyle = t.handbrake ? '#ef4444' : '#475569';
    ctx.fillText(t.handbrake ? 'PARK BRAKE' : 'DRIVE READY', 340, 223);

    this.dashTexture.needsUpdate = true;
  }
}
