import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { ProvingZoneId, SurfaceType } from '../types';
import { createTriplanarTerrainMaterial } from '../graphics/terrainMaterial';

export const WATER_LEVEL_Y = -0.25;
export const WORLD_SIZE = 760;
export const GRID_DIVS = 180; // Gigantic multi-trail mountain slopes + cave descent corridor

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise(x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);

  const a = hash2(xi, zi);
  const b = hash2(xi + 1, zi);
  const c = hash2(xi, zi + 1);
  const d = hash2(xi + 1, zi + 1);

  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x: number, z: number): number {
  return (
    valueNoise(x * 0.04, z * 0.04) * 0.58 +
    valueNoise(x * 0.11, z * 0.11) * 0.28 +
    valueNoise(x * 0.27, z * 0.27) * 0.14
  );
}

/**
 * Deterministic terrain height shared identically by the visual BufferGeometry and Rapier trimesh.
 */
export function getTerrainHeight(x: number, z: number): number {
  const distFromCenter = Math.hypot(x, z);
  const baseFlatMask = 1 - smoothstep(20, 32, distFromCenter);

  let h = (fbm(x + 120, z + 80) - 0.5) * 3.4;

  // --- NW: Spring Mud Bog, Rutted Trench & Gigantic Pine Ridge (+64m) ---
  const mudDist = Math.hypot(x + 68, z + 68);
  if (mudDist < 42) {
    const mudBlend = 1 - smoothstep(18, 42, mudDist);
    const trench = -0.82 + Math.sin(x * 0.72) * 0.24 + Math.cos(z * 0.45) * 0.14;
    h = h * (1 - mudBlend) + trench * mudBlend;
  }
  const nwSlopeDist = Math.hypot(x + 215, z + 215);
  if (nwSlopeDist < 155) {
    const t = 1 - nwSlopeDist / 155;
    const ridgeShelf = Math.sin(t * 14 + Math.atan2(z + 215, x + 215) * 2) * 0.85;
    const nwH = 64.0 * smoothstep(0.02, 0.88, t) + ridgeShelf;
    h = Math.max(h, nwH);
  }

  // --- NE: Summer Red-Rock Slickrock Dome & Gigantic Canyon Escarpment (+82m) ---
  const domeDist = Math.hypot(x - 86, z + 82);
  if (domeDist < 54) {
    const t = 1 - domeDist / 54;
    const domeH = 24.0 * Math.pow(t, 1.55) + Math.sin(x * 0.22) * Math.cos(z * 0.22) * 0.45;
    h = Math.max(h, domeH);
  }
  const nePeakDist = Math.hypot(x - 215, z + 215);
  if (nePeakDist < 165) {
    const t = 1 - nePeakDist / 165;
    const terrace = Math.sin(t * 18) * 1.1;
    const neH = 82.0 * smoothstep(0.02, 0.9, t) + terrace;
    h = Math.max(h, neH);
  }
  const gardenDist = Math.hypot(x - 46, z + 46);
  if (gardenDist < 19) {
    const gMask = 1 - smoothstep(11, 19, gardenDist);
    h = h * (1 - gMask) + 0.5 * gMask;
  }

  // --- SE: Autumn Cross-Axle Moguls, Overlook Saddle (+34m) & Gigantic Crown Summit (+115m) ---
  const mogulXMask = smoothstep(28, 34, x) * (1 - smoothstep(66, 72, x));
  const mogulZMask = smoothstep(22, 27, z) * (1 - smoothstep(41, 46, z));
  const mogulMask = mogulXMask * mogulZMask;
  if (mogulMask > 0.001) {
    const wave = Math.sin((x - 30) * 1.95) * Math.sin((z - 33) * 0.95);
    h = h * (1 - mogulMask) + (0.65 + wave * 0.58) * mogulMask;
  }

  const summitDist = Math.hypot(x - 114, z - 114);
  if (summitDist < 68) {
    const sT = 1 - summitDist / 68;
    const peakH = 34.0 * smoothstep(0, 0.86, sT);
    const trailAngle = Math.atan2(z - 114, x - 114);
    const rib = Math.sin(sT * 10 + trailAngle * 2) * 0.45;
    const plateauMask = 1 - smoothstep(8, 14, summitDist);
    const summitVal = peakH * (1 - plateauMask) + 34.0 * plateauMask + rib * (1 - plateauMask);
    h = Math.max(h, summitVal);
  }

  const crownDist = Math.hypot(x - 240, z - 240);
  if (crownDist < 175) {
    const cT = 1 - crownDist / 175;
    const ang = Math.atan2(z - 240, x - 240);
    // Multi-trail climbing ribs around opposite flanks of Crown Mountain
    const trailRib = Math.cos(ang * 3 + cT * 6.5) * 1.35 * (1 - cT);
    const plateau = 1 - smoothstep(10, 18, crownDist);
    const crownVal =
      115.0 * smoothstep(0.02, 0.88, cT) * (1 - plateau) + 115.0 * plateau + trailRib;
    h = Math.max(h, crownVal);
  }

  const rampDist = Math.hypot(x - 76, z - 66);
  if (rampDist < 34) {
    const rT = 1 - smoothstep(0, 34, rampDist);
    h = Math.max(h, rT * 10.5);
  }

  // --- SW: Glacial Black-Ice Ramp, River Ford & Gigantic Winter Peak (+86m) ---
  const iceZMask = smoothstep(66, 72, z) * (1 - smoothstep(98, 104, z));
  const iceXMask = smoothstep(-115, -104, x) * (1 - smoothstep(-50, -42, x));
  const iceMask = iceZMask * iceXMask;
  if (iceMask > 0.001) {
    const slopeT = clamp((-50 - x) / 54, 0, 1);
    const rampY = 0.2 + slopeT * 15.5;
    h = h * (1 - iceMask) + rampY * iceMask;
  }
  const swPeakDist = Math.hypot(x + 215, z - 215);
  if (swPeakDist < 165) {
    const t = 1 - swPeakDist / 165;
    const snowDrift = Math.sin(x * 0.14) * Math.cos(z * 0.14) * 0.9;
    const swH = 86.0 * smoothstep(0.02, 0.88, t) + snowDrift;
    h = Math.max(h, swH);
  }

  const waterDist = Math.hypot(x + 56, z - 38);
  if (waterDist < 26) {
    const wMask = 1 - smoothstep(16, 26, waterDist);
    const depthBlend = smoothstep(33, 44, z);
    const basinFloor = -0.8 * (1 - depthBlend) + -1.7 * depthBlend;
    h = h * (1 - wMask) + basinFloor * wMask;
  }

  h = h * (1 - baseFlatMask);

  // --- EAST: Pitch-Black Underground Cave Gorge & Subterranean Descent (x: 88..290, z: -26..+26) ---
  if (x > 88 && x < 305 && Math.abs(z) < 30) {
    const caveZMask = 1 - smoothstep(14, 29, Math.abs(z));
    const caveXIn = smoothstep(88, 128, x);
    const caveXOut = 1 - smoothstep(275, 305, x);
    const caveMask = caveZMask * caveXIn * caveXOut;
    if (caveMask > 0.001) {
      const descentT = clamp((x - 95) / 170, 0, 1);
      let floorY = -1.5 - descentT * 24.5;
      // Abyssal subterranean chasm at x=198 requiring Pioneer Bridge!
      const chasmMask = 1 - smoothstep(4.5, 9.5, Math.abs(x - 198));
      floorY -= chasmMask * 7.5;
      // Lateral mineral ledges inside tunnel
      floorY += Math.pow(clamp(Math.abs(z) / 14, 0, 1), 2) * 3.8;
      h = h * (1 - caveMask) + floorY * caveMask;
    }
  }

  // Outer mountain perimeter wall
  const edgeMax = Math.max(Math.abs(x), Math.abs(z));
  if (edgeMax > 348) {
    const wallT = smoothstep(348, 378, edgeMax);
    h += wallT * 42.0 + valueNoise(x * 0.12, z * 0.12) * 5.0 * wallT;
  }

  return h;
}

export function getCaveDarknessFactor(x: number, z: number, y: number): number {
  if (x < 120 || x > 292 || Math.abs(z) > 28) return 0;
  const xIn = smoothstep(122, 146, x);
  const xOut = 1 - smoothstep(278, 292, x);
  const zMask = 1 - smoothstep(16, 28, Math.abs(z));
  const yMask = 1 - smoothstep(-1, 6, y);
  return clamp(xIn * xOut * zMask * yMask, 0, 1);
}

export function classifySurface(x: number, z: number, y: number): SurfaceType {
  if (x > 118 && x < 285 && Math.abs(z) < 26 && y < -3) {
    return Math.abs(z) > 9 ? 'slickrock' : 'wet_clay';
  }
  const waterDist = Math.hypot(x + 56, z - 38);
  if (waterDist < 24 && y < WATER_LEVEL_Y - 0.08) {
    const depth = WATER_LEVEL_Y - y;
    return depth > 0.92 ? 'deep_water' : 'shallow_water';
  }

  if (Math.hypot(x, z) < 25) return 'hardpack';

  if (x < -42 && x > -116 && z > 66 && z < 104) {
    if (z > 73 && z < 97 && x < -50 && x > -106) return 'black_ice';
    return 'deep_snow';
  }
  if (x < -30 && z > 58) return 'deep_snow';

  const mudDist = Math.hypot(x + 68, z + 68);
  if (mudDist < 23) return 'deep_mud';
  if (mudDist < 38) return 'wet_clay';

  if (x > 24 && z < -20) return 'slickrock';

  if (x > 22 && z > 18) {
    if (y > 22) return 'slickrock';
    if (x > 30 && x < 70 && z > 22 && z < 44) return 'hardpack';
    return 'wet_clay';
  }

  return 'hardpack';
}

function computeBiomeWeights(
  x: number,
  z: number,
  y: number
): { forest: number; mud: number; rock: number; snow: number; ice: number } {
  const mudDist = Math.hypot(x + 68, z + 68);
  const mud = 1 - smoothstep(16, 40, mudDist);

  const waterDist = Math.hypot(x + 56, z - 38);
  const waterMud = 1 - smoothstep(14, 24, waterDist);

  const rockNE = smoothstep(16, 36, x) * (1 - smoothstep(-32, -10, z));
  const rockSummit = smoothstep(16, 26, y);
  const rock = clamp(Math.max(rockNE, rockSummit), 0, 1);

  const snow = clamp(
    (1 - smoothstep(-38, -22, x)) * smoothstep(50, 68, z),
    0,
    1
  );

  const iceX = smoothstep(-110, -102, x) * (1 - smoothstep(-53, -46, x));
  const iceZ = smoothstep(71, 76, z) * (1 - smoothstep(94, 99, z));
  const ice = clamp(iceX * iceZ, 0, 1);

  const baseMud = clamp(Math.max(mud, waterMud * 0.85), 0, 1);
  const forest = Math.max(0.08, 1 - clamp(baseMud + rock + snow, 0, 0.96));

  return { forest, mud: baseMud, rock, snow, ice };
}

function createWaterNormalTexture(): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const dx =
        Math.cos(u * 3 + v * 2) * 0.35 +
        Math.cos(u * 7 - v * 5) * 0.22 +
        Math.sin(u * 13 + v * 11) * 0.12;
      const dy =
        Math.sin(v * 4 - u * 2) * 0.35 +
        Math.sin(v * 9 + u * 4) * 0.22 +
        Math.cos(v * 15 - u * 9) * 0.12;
      const nx = clamp(dx * 0.5 + 0.5, 0, 1);
      const ny = clamp(dy * 0.5 + 0.5, 0, 1);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(nx * 255);
      data[idx + 1] = Math.round(ny * 255);
      data[idx + 2] = 240;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createPineFrondTextures(): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  ctx.strokeStyle = '#3d2b1d';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size * 0.96);
  ctx.quadraticCurveTo(size * 0.51, size * 0.5, size * 0.5, size * 0.08);
  ctx.stroke();

  const drawBranchlet = (sx: number, sy: number, angle: number, len: number, needles: number) => {
    const ex = sx + Math.cos(angle) * len;
    const ey = sy + Math.sin(angle) * len;
    ctx.strokeStyle = '#38291b';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    for (let i = 0; i < needles; i++) {
      const t = i / needles;
      const px = sx + (ex - sx) * t;
      const py = sy + (ey - sy) * t;
      for (const side of [-1, 1]) {
        const nAng = angle + side * (0.45 + (i % 3) * 0.14);
        const nLen = 16 + (1 - t) * 14 + (i % 4) * 3;
        const g = 56 + Math.round(t * 26) + (i % 5) * 4;
        ctx.strokeStyle = `rgb(${24 + (i % 3) * 5}, ${g}, ${30 + (i % 4) * 4})`;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(nAng) * nLen, py + Math.sin(nAng) * nLen);
        ctx.stroke();
      }
    }
  };

  for (let row = 0; row < 12; row++) {
    const y = size * (0.86 - row * 0.068);
    const spread = 135 * (1 - row * 0.068);
    drawBranchlet(size * 0.5, y, -Math.PI * 0.78 + row * 0.018, spread, 18);
    drawBranchlet(size * 0.5, y, -Math.PI * 0.22 - row * 0.018, spread, 18);
  }
  drawBranchlet(size * 0.5, size * 0.22, -Math.PI * 0.5, 90, 14);

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const nCanvas = document.createElement('canvas');
  nCanvas.width = 256;
  nCanvas.height = 256;
  const nCtx = nCanvas.getContext('2d')!;
  nCtx.fillStyle = '#8080ff';
  nCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 400; i++) {
    const x = (hash2(i, 3) * 240) | 0;
    const y = (hash2(i, 9) * 240) | 0;
    nCtx.fillStyle = i % 2 === 0 ? '#9888ff' : '#6878ff';
    nCtx.fillRect(x, y, 4, 14);
  }
  const normalMap = new THREE.CanvasTexture(nCanvas);
  return { map, normalMap };
}

function createGrassTuftTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  for (let i = 0; i < 24; i++) {
    const bx = 54 + (i / 23) * 148 + (hash2(i, 1) - 0.5) * 10;
    const tipX = bx + (hash2(i, 7) - 0.5) * 58;
    const tipY = 28 + hash2(i, 11) * 78;
    const grad = ctx.createLinearGradient(bx, 250, tipX, tipY);
    grad.addColorStop(0, '#3a4626');
    grad.addColorStop(0.55, '#5b6c36');
    grad.addColorStop(1, '#8c8844');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 7 - (i % 3);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx, 254);
    ctx.quadraticCurveTo((bx + tipX) * 0.5, 165, tipX, tipY);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface SpotterPing {
  id: number;
  position: THREE.Vector3;
  group: THREE.Group;
  ring: THREE.Mesh;
  createdAt: number;
}

export class SpotterPingManager {
  private readonly maxPings = 4;
  private pings: SpotterPing[] = [];
  private nextId = 1;
  private readonly parent: THREE.Group;

  constructor(scene: THREE.Scene) {
    this.parent = new THREE.Group();
    scene.add(this.parent);
  }

  addPing(worldPos: THREE.Vector3): SpotterPing {
    if (this.pings.length >= this.maxPings) {
      const oldest = this.pings.shift()!;
      this.parent.remove(oldest.group);
    }

    const group = new THREE.Group();
    group.position.copy(worldPos);

    const pillarGeo = new THREE.CylinderGeometry(0.12, 0.22, 9.0, 12, 1, true);
    const pillarMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const pillar = new THREE.Mesh(pillarGeo, pillarMat);
    pillar.position.y = 4.5;
    group.add(pillar);

    const ringGeo = new THREE.TorusGeometry(0.85, 0.07, 10, 28);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.25;
    group.add(ring);

    const beaconGeo = new THREE.OctahedronGeometry(0.34, 0);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const beacon = new THREE.Mesh(beaconGeo, beaconMat);
    beacon.position.y = 2.4;
    group.add(beacon);

    this.parent.add(group);
    const ping: SpotterPing = {
      id: this.nextId++,
      position: worldPos.clone(),
      group,
      ring,
      createdAt: performance.now(),
    };
    this.pings.push(ping);
    return ping;
  }

  update(timeSec: number): void {
    for (const p of this.pings) {
      const pulse = 1 + Math.sin(timeSec * 4.5 + p.id) * 0.16;
      p.ring.scale.set(pulse, pulse, 1);
      p.group.children[2].rotation.y = timeSec * 2.1;
    }
  }
}

export interface WinchAnchorPoint {
  label: string;
  x: number;
  y: number;
  z: number;
}

export interface ProvingGroundsHandle {
  pingManager: SpotterPingManager;
  anchors: WinchAnchorPoint[];
  update: (
    timeSec: number,
    dt: number,
    sunDirection: THREE.Vector3,
    sunColor: THREE.Color,
    nightFactor: number
  ) => void;
  getZoneName: (x: number, z: number) => string;
  getTeleportPose: (zone: ProvingZoneId) => { x: number; y: number; z: number; yawRad: number };
}

export function createProvingGrounds(
  scene: THREE.Scene,
  world: RAPIER.World,
  renderer: THREE.WebGLRenderer
): ProvingGroundsHandle {
  // --- 1. Exact Multi-Biome Triplanar PBR Terrain + Rapier Trimesh ---
  const vertsPerSide = GRID_DIVS + 1;
  const vertexCount = vertsPerSide * vertsPerSide;
  const positions = new Float32Array(vertexCount * 3);
  const aBiome = new Float32Array(vertexCount * 4);
  const aIceMask = new Float32Array(vertexCount);
  const indices = new Uint32Array(GRID_DIVS * GRID_DIVS * 6);

  const half = WORLD_SIZE / 2;
  const step = WORLD_SIZE / GRID_DIVS;

  for (let iz = 0; iz < vertsPerSide; iz++) {
    const z = -half + iz * step;
    for (let ix = 0; ix < vertsPerSide; ix++) {
      const x = -half + ix * step;
      const y = getTerrainHeight(x, z);
      const idx = iz * vertsPerSide + ix;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;

      const w = computeBiomeWeights(x, z, y);
      aBiome[idx * 4] = w.forest;
      aBiome[idx * 4 + 1] = w.mud;
      aBiome[idx * 4 + 2] = w.rock;
      aBiome[idx * 4 + 3] = w.snow;
      aIceMask[idx] = w.ice;
    }
  }

  let ptr = 0;
  for (let iz = 0; iz < GRID_DIVS; iz++) {
    for (let ix = 0; ix < GRID_DIVS; ix++) {
      const a = iz * vertsPerSide + ix;
      const b = a + 1;
      const c = a + vertsPerSide;
      const dIdx = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = dIdx;
    }
  }

  const terrainGeo = new THREE.BufferGeometry();
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  terrainGeo.setAttribute('aBiome', new THREE.BufferAttribute(aBiome, 4));
  terrainGeo.setAttribute('aIceMask', new THREE.BufferAttribute(aIceMask, 1));
  terrainGeo.setIndex(new THREE.BufferAttribute(indices, 1));
  terrainGeo.computeVertexNormals();

  const terrainMat = createTriplanarTerrainMaterial(renderer);
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);

  const terrainBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const terrainCollider = RAPIER.ColliderDesc.trimesh(positions, indices)
    .setFriction(0.9)
    .setRestitution(0.0);
  world.createCollider(terrainCollider, terrainBody);

  // --- 2. Zero-Pass PBR Rippling Water in SW River Ford (uses live HDRI sky reflection) ---
  const waterNormal1 = createWaterNormalTexture();
  waterNormal1.repeat.set(7, 7);
  const waterNormal2 = createWaterNormalTexture();
  waterNormal2.repeat.set(13, 11);

  const waterMat = new THREE.MeshPhysicalMaterial({
    color: 0x164e5b,
    roughness: 0.05,
    metalness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    normalMap: waterNormal1,
    normalScale: new THREE.Vector2(0.45, 0.45),
    clearcoatNormalMap: waterNormal2,
    clearcoatNormalScale: new THREE.Vector2(0.3, 0.3),
    envMapIntensity: 1.75,
    transparent: true,
    opacity: 0.84,
  });
  const waterMesh = new THREE.Mesh(new THREE.PlaneGeometry(54, 54), waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(-56, WATER_LEVEL_Y, 38);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // --- 3. Camp Outpost Arch + Culled Lantern, Instanced Boulders/Logs, Pine Forest & Grass ---
  const anchors: WinchAnchorPoint[] = [
    { label: 'Base Camp Left Post', x: -4.4, y: 1.4, z: -12 },
    { label: 'Base Camp Right Post', x: 4.4, y: 1.4, z: -12 },
    { label: 'Summit Goal Left Pole', x: 110.8, y: getTerrainHeight(110.8, 114) + 1.4, z: 114 },
    { label: 'Summit Goal Right Pole', x: 117.2, y: getTerrainHeight(117.2, 114) + 1.4, z: 114 },
  ];
  const campLantern = populateBaseCamp(scene, world);
  populateInstancedRocksAndLogs(scene, world, renderer, anchors);
  populatePineForest(scene, world, renderer, anchors);
  const grassUniforms = populateWildGrass(scene);
  populateSummitAndMarkers(scene, world, anchors);

  const pingManager = new SpotterPingManager(scene);

  return {
    pingManager,
    anchors,
    update(timeSec, dt, _sunDirection, _sunColor, nightFactor) {
      waterNormal1.offset.x += dt * 0.035;
      waterNormal1.offset.y += dt * 0.022;
      waterNormal2.offset.x -= dt * 0.025;
      waterNormal2.offset.y += dt * 0.03;

      grassUniforms.uTime.value = timeSec;

      const darkActive = nightFactor > 0.05;
      campLantern.light.visible = darkActive;
      campLantern.light.intensity = darkActive ? 2.0 + nightFactor * 16.0 : 0;
      for (const bMat of campLantern.bulbMats) {
        bMat.emissiveIntensity = 0.8 + nightFactor * 3.0;
      }

      pingManager.update(timeSec);
    },
    getZoneName(x: number, z: number): string {
      if (Math.hypot(x, z) < 25) return 'Valley Base Camp';
      if (x > 125 && x < 288 && Math.abs(z) < 28) {
        if (x > 245) return 'Subterranean Crystal Vault (-26m)';
        if (Math.abs(x - 198) < 16) return 'Cave Abyssal Sump Crossing';
        return 'Pitch-Black Underground Cavern';
      }
      if (x > 90 && x <= 125 && Math.abs(z) < 24) return 'East Cavern Portal';
      if (x < -20 && z < -20) {
        return Math.hypot(x + 215, z + 215) < 120
          ? 'Spring Pine Mountain Slope (+64m)'
          : 'Spring Mud Bog & Rutted Trench';
      }
      if (x > 20 && z < -20) {
        return Math.hypot(x - 215, z + 215) < 125
          ? 'Summer Red-Rock Escarpment (+82m)'
          : 'Summer Slickrock & Boulder Garden';
      }
      if (x > 20 && z >= 18) {
        if (Math.hypot(x - 240, z - 240) < 35) return 'Crown Summit Vista (+115m)';
        if (Math.hypot(x - 114, z - 114) < 20) return 'Mid-Mountain Overlook Saddle (+34m)';
        if (x > 28 && x < 72 && z > 20 && z < 46) return 'Cross-Axle Mogul Proving Lane';
        return 'Autumn Highland Switchbacks';
      }
      if (x < -20 && z >= 18) {
        if (Math.hypot(x + 215, z - 215) < 125) return 'Winter Alpine Glacial Wall (+86m)';
        if (Math.hypot(x + 56, z - 38) < 26) return 'River Wading Ford & Deep Channel';
        return 'Glacial Black-Ice Ramp';
      }
      return 'Mountain Valley Perimeter Trail';
    },
    getTeleportPose(zone: ProvingZoneId) {
      switch (zone) {
        case 'base':
          return { x: 0, y: getTerrainHeight(0, 8) + 1.1, z: 8, yawRad: 0 };
        case 'mud': {
          const x = -42;
          const z = -42;
          return { x, y: getTerrainHeight(x, z) + 1.1, z, yawRad: Math.PI * 0.25 };
        }
        case 'rocks': {
          const x = 35;
          const z = -34;
          return { x, y: getTerrainHeight(x, z) + 1.1, z, yawRad: -Math.PI * 0.25 };
        }
        case 'moguls': {
          const x = 25;
          const z = 33;
          return { x, y: getTerrainHeight(x, z) + 1.1, z, yawRad: -Math.PI * 0.5 };
        }
        case 'ice': {
          const x = -44;
          const z = 85;
          return { x, y: getTerrainHeight(x, z) + 1.1, z, yawRad: Math.PI * 0.5 };
        }
        case 'water': {
          const x = -34;
          const z = 29;
          return { x, y: getTerrainHeight(x, z) + 1.1, z, yawRad: Math.PI * 0.5 };
        }
        case 'cave': {
          const x = 112;
          const z = 0;
          return { x, y: getTerrainHeight(x, z) + 1.1, z, yawRad: -Math.PI * 0.5 };
        }
      }
    },
  };
}

function populateBaseCamp(
  scene: THREE.Scene,
  world: RAPIER.World
): { light: THREE.PointLight; bulbMats: THREE.MeshStandardMaterial[] } {
  const timberMat = new THREE.MeshStandardMaterial({
    color: 0x4a3321,
    roughness: 0.88,
    metalness: 0.04,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x262b33,
    roughness: 0.52,
    metalness: 0.65,
  });
  const bannerMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.55,
    metalness: 0.3,
  });
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffedd5,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.0,
    roughness: 0.2,
  });

  const timberParts: THREE.BufferGeometry[] = [];
  const steelParts: THREE.BufferGeometry[] = [];
  const bulbParts: THREE.BufferGeometry[] = [];

  for (const px of [-4.4, 4.4]) {
    const post = new THREE.CylinderGeometry(0.24, 0.29, 4.6, 8);
    post.translate(px, 2.3, -12);
    timberParts.push(post.toNonIndexed());

    const collar = new THREE.CylinderGeometry(0.32, 0.34, 0.45, 8);
    collar.translate(px, 0.22, -12);
    steelParts.push(collar.toNonIndexed());

    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(px, 2.3, -12));
    world.createCollider(RAPIER.ColliderDesc.cylinder(2.3, 0.28), body);

    const arm = new THREE.BoxGeometry(0.65, 0.08, 0.08);
    arm.translate(px + (px < 0 ? 0.32 : -0.32), 3.7, -12);
    steelParts.push(arm.toNonIndexed());

    const bulb = new THREE.SphereGeometry(0.14, 8, 6);
    bulb.translate(px + (px < 0 ? 0.58 : -0.58), 3.48, -12);
    bulbParts.push(bulb.toNonIndexed());
  }

  const mainBeam = new THREE.BoxGeometry(9.8, 0.42, 0.44);
  mainBeam.translate(0, 4.45, -12);
  timberParts.push(mainBeam.toNonIndexed());

  for (const [bx, bz] of [
    [-16, -16],
    [16, -16],
    [-16, 16],
    [16, 16],
  ]) {
    const m = new THREE.CylinderGeometry(0.16, 0.18, 1.25, 8);
    m.translate(bx, 0.62, bz);
    steelParts.push(m.toNonIndexed());
    const b = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(bx, 0.62, bz));
    world.createCollider(RAPIER.ColliderDesc.cylinder(0.62, 0.18), b);
  }

  const timberMesh = new THREE.Mesh(mergeGeometries(timberParts, false)!, timberMat);
  timberMesh.castShadow = true;
  timberMesh.receiveShadow = true;
  scene.add(timberMesh);

  scene.add(new THREE.Mesh(mergeGeometries(steelParts, false)!, steelMat));
  scene.add(new THREE.Mesh(mergeGeometries(bulbParts, false)!, bulbMat));

  const signPlate = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.72, 0.14), bannerMat);
  signPlate.position.set(0, 4.42, -11.75);
  scene.add(signPlate);

  const campLight = new THREE.PointLight(0xffb347, 0, 26, 1.35);
  campLight.position.set(0, 3.6, -12);
  campLight.visible = false;
  scene.add(campLight);

  return { light: campLight, bulbMats: [bulbMat] };
}

function populateInstancedRocksAndLogs(
  scene: THREE.Scene,
  world: RAPIER.World,
  renderer: THREE.WebGLRenderer,
  anchors: WinchAnchorPoint[]
): void {
  const texLoader = new THREE.TextureLoader();
  const base = import.meta.env.BASE_URL;
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  // --- A. 42 Instanced Boulders (320 tris each -> 1 draw call!) using PolyHaven boulder_01 textures ---
  const bDiff = texLoader.load(`${base}assets/models/boulder_01/textures/boulder_01_diff_1k.jpg`);
  bDiff.colorSpace = THREE.SRGBColorSpace;
  bDiff.wrapS = bDiff.wrapT = THREE.RepeatWrapping;
  bDiff.anisotropy = maxAniso;

  const bNor = texLoader.load(`${base}assets/models/boulder_01/textures/boulder_01_nor_gl_1k.jpg`);
  bNor.wrapS = bNor.wrapT = THREE.RepeatWrapping;

  const bArm = texLoader.load(`${base}assets/models/boulder_01/textures/boulder_01_arm_1k.jpg`);
  bArm.wrapS = bArm.wrapT = THREE.RepeatWrapping;

  const rockGeo = new THREE.IcosahedronGeometry(1.0, 2); // 320 tris
  const posAttr = rockGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const n =
      Math.sin(x * 3.1 + y * 2.7) * 0.12 +
      Math.cos(z * 4.3 - x * 2.2) * 0.09 +
      Math.sin(y * 5.2 + z * 3.4) * 0.06;
    const scale = 0.92 + n;
    posAttr.setXYZ(i, x * scale, y * scale, z * scale);
  }
  rockGeo.computeVertexNormals();

  const boulderMat = new THREE.MeshStandardMaterial({
    map: bDiff,
    normalMap: bNor,
    roughnessMap: bArm,
    aoMap: bArm,
    roughness: 0.92,
    metalness: 0.02,
    color: 0xd9a892, // Subtle warm desert sandstone harmony
  });

  const boulderCount = 42;
  const boulderInst = new THREE.InstancedMesh(rockGeo, boulderMat, boulderCount);
  boulderInst.castShadow = true;
  boulderInst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < boulderCount; i++) {
    const angle = i * 2.39996;
    const rad = 3.2 + Math.sqrt(i) * 2.45;
    const bx = 48 + Math.cos(angle) * rad;
    const bz = -48 + Math.sin(angle) * rad;
    const size = 0.52 + hash2(i, 19) * 0.78;
    const by = getTerrainHeight(bx, bz) + size * 0.24;
    const rot = new THREE.Euler(hash2(i, 1) * 0.45, hash2(i, 2) * Math.PI * 2, hash2(i, 3) * 0.45);

    dummy.position.set(bx, by, bz);
    dummy.rotation.copy(rot);
    dummy.scale.set(size * 1.25, size * 0.72, size * 1.15);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(i, dummy.matrix);

    const colGeo = new THREE.DodecahedronGeometry(size, 0);
    colGeo.scale(1.25, 0.72, 1.15);
    const colPos = colGeo.attributes.position as THREE.BufferAttribute;
    const q = new THREE.Quaternion().setFromEuler(rot);
    const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(colPos.array));
    if (hull) {
      hull.setFriction(1.2).setRestitution(0.0);
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(bx, by, bz)
          .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      );
      world.createCollider(hull, body);
      if (size >= 0.8) {
        anchors.push({ label: 'Slickrock Boulder', x: bx, y: by + size * 0.3, z: bz });
      }
    }
  }
  boulderInst.instanceMatrix.needsUpdate = true;
  scene.add(boulderInst);

  // --- B. 4 Instanced Mud-Bog Logs using PolyHaven dead_tree_trunk textures ---
  const logDiff = texLoader.load(`${base}assets/models/dead_tree_trunk/textures/dead_tree_trunk_diff_1k.jpg`);
  logDiff.colorSpace = THREE.SRGBColorSpace;
  logDiff.wrapS = logDiff.wrapT = THREE.RepeatWrapping;
  logDiff.repeat.set(2, 3);
  const logNor = texLoader.load(`${base}assets/models/dead_tree_trunk/textures/dead_tree_trunk_nor_gl_1k.jpg`);
  logNor.wrapS = logNor.wrapT = THREE.RepeatWrapping;
  logNor.repeat.set(2, 3);

  const logGeo = new THREE.CylinderGeometry(0.24, 0.29, 6.2, 12, 4);
  const logMat = new THREE.MeshStandardMaterial({
    map: logDiff,
    normalMap: logNor,
    roughness: 0.9,
  });

  const logs: Array<[number, number, number, number]> = [
    [-55, -56, 0.25, 0.3],
    [-64, -63, 0.27, -0.45],
    [-74, -58, 0.25, 0.12],
    [-68, -76, 0.28, -0.2],
  ];
  const logInst = new THREE.InstancedMesh(logGeo, logMat, logs.length);
  logInst.castShadow = true;
  logInst.receiveShadow = true;

  for (let i = 0; i < logs.length; i++) {
    const [lx, lz, radius, yaw] = logs[i];
    const ly = getTerrainHeight(lx, lz) + radius * 0.45;
    const rot = new THREE.Euler(0, yaw, Math.PI / 2, 'YXZ');

    dummy.position.set(lx, ly, lz);
    dummy.rotation.copy(rot);
    dummy.scale.set(radius / 0.26, 1, radius / 0.26);
    dummy.updateMatrix();
    logInst.setMatrixAt(i, dummy.matrix);

    const q = new THREE.Quaternion().setFromEuler(rot);
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(lx, ly, lz)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
    );
    world.createCollider(RAPIER.ColliderDesc.cylinder(3.1, radius).setFriction(0.65), body);
  }
  logInst.instanceMatrix.needsUpdate = true;
  scene.add(logInst);
}

function populatePineForest(
  scene: THREE.Scene,
  world: RAPIER.World,
  renderer: THREE.WebGLRenderer,
  anchors: WinchAnchorPoint[]
): void {
  const texLoader = new THREE.TextureLoader();
  const base = import.meta.env.BASE_URL;
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const barkDiff = texLoader.load(`${base}assets/textures/pine_bark/diff.jpg`);
  barkDiff.colorSpace = THREE.SRGBColorSpace;
  barkDiff.wrapS = barkDiff.wrapT = THREE.RepeatWrapping;
  barkDiff.repeat.set(2, 5);
  barkDiff.anisotropy = maxAniso;

  const barkNor = texLoader.load(`${base}assets/textures/pine_bark/nor.jpg`);
  barkNor.wrapS = barkNor.wrapT = THREE.RepeatWrapping;
  barkNor.repeat.set(2, 5);

  const trunkMat = new THREE.MeshStandardMaterial({
    map: barkDiff,
    normalMap: barkNor,
    roughness: 0.92,
    metalness: 0.0,
  });

  const { map: frondMap, normalMap: frondNor } = createPineFrondTextures();
  const frondMat = new THREE.MeshStandardMaterial({
    map: frondMap,
    normalMap: frondNor,
    alphaTest: 0.38,
    side: THREE.DoubleSide,
    roughness: 0.78,
    metalness: 0.0,
  });

  const treeCoords: Array<[number, number, number]> = [
    [-46, -28, 1.15],
    [-92, -45, 1.3],
    [-96, -86, 1.25],
    [-44, -95, 1.05],
    [-26, -65, 1.18],
    [-34, -84, 1.1],
    [-82, -26, 1.2],
    [-110, -64, 1.35],
    [32, 62, 1.2],
    [52, 74, 1.05],
    [82, 34, 1.18],
    [98, 72, 1.32],
    [-28, 52, 1.05],
    [-34, -18, 1.0],
    [28, -22, 1.12],
    [26, 18, 1.05],
    [-26, 16, 1.0],
    [-58, -104, 1.28],
    [68, 92, 1.22],
    [86, 56, 1.14],
  ];

  for (let i = 0; i < 38; i++) {
    const ang = (i / 38) * Math.PI * 2 + 0.14;
    const rad = 118 + hash2(i, 5) * 32;
    const tx = Math.cos(ang) * rad;
    const tz = Math.sin(ang) * rad;
    if (tx > 35 && tz < -35) continue;
    if (tx > 84 && Math.abs(tz) < 34) continue;
    treeCoords.push([tx, tz, 0.95 + hash2(i, 8) * 0.45]);
  }

  // Gigantic upper mountain slope trees (NW Spring Ridge & SE Autumn Switchbacks -> zero extra draw calls!)
  for (let i = 0; i < 20; i++) {
    const t = i / 20;
    const tx = -95 - t * 115 + (hash2(i, 41) - 0.5) * 48;
    const tz = -95 - t * 115 + (hash2(i, 53) - 0.5) * 48;
    treeCoords.push([tx, tz, 1.05 + hash2(i, 12) * 0.45]);
  }
  for (let i = 0; i < 20; i++) {
    const t = i / 20;
    const tx = 108 + t * 92 + (hash2(i, 71) - 0.5) * 55;
    const tz = 108 + t * 92 + (hash2(i, 83) - 0.5) * 55;
    if (tx > 84 && Math.abs(tz) < 34) continue;
    treeCoords.push([tx, tz, 1.0 + hash2(i, 29) * 0.4]);
  }

  // Filter valid tree coordinates
  const validTrees: Array<{ x: number; y: number; z: number; scale: number; rotY: number }> = [];
  for (let idx = 0; idx < treeCoords.length; idx++) {
    const [tx, tz, scale] = treeCoords[idx];
    const ty = getTerrainHeight(tx, tz);
    if (ty < WATER_LEVEL_Y + 0.15) continue;
    validTrees.push({ x: tx, y: ty, z: tz, scale, rotY: hash2(idx, 17) * Math.PI * 2 });
  }

  // Build ONE canonical trunk geometry (base at y = 0, height = 9.4)
  const trunkGeo = new THREE.CylinderGeometry(0.11, 0.34, 9.4, 8);
  trunkGeo.translate(0, 4.7, 0);

  // Build ONE merged 24-bough canopy geometry in local tree space (collapses 1,392 draw calls into 1!)
  const boughBase = new THREE.PlaneGeometry(2.7, 2.8, 1, 2);
  const posAttr = boughBase.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i);
    const yNorm = (y + 1.4) / 2.8;
    posAttr.setY(i, yNorm * 2.8);
    posAttr.setZ(i, -yNorm * yNorm * 0.65);
  }
  boughBase.computeVertexNormals();

  const boughParts: THREE.BufferGeometry[] = [];
  const mat4 = new THREE.Matrix4();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const quat = new THREE.Quaternion();
  const posV = new THREE.Vector3();
  const scaleV = new THREE.Vector3();

  const boughCount = 24;
  for (let b = 0; b < boughCount; b++) {
    const t = b / (boughCount - 1);
    const y = 1.9 + t * 7.2;
    const bScale = 1.28 - t * 0.88;
    posV.set(0, y, 0);
    euler.set(1.72 - t * 0.48, b * 2.39996, 0, 'YXZ');
    quat.setFromEuler(euler);
    scaleV.setScalar(bScale);
    mat4.compose(posV, quat, scaleV);

    const part = boughBase.clone();
    part.applyMatrix4(mat4);
    boughParts.push(part.toNonIndexed());
  }
  const mergedCanopyGeo = mergeGeometries(boughParts, false)!;

  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, validTrees.length);
  trunkInst.castShadow = false;
  trunkInst.receiveShadow = true;

  const canopyInst = new THREE.InstancedMesh(mergedCanopyGeo, frondMat, validTrees.length);
  canopyInst.castShadow = true;
  canopyInst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < validTrees.length; i++) {
    const tr = validTrees[i];
    dummy.position.set(tr.x, tr.y, tr.z);
    dummy.rotation.set(0, tr.rotY, 0);
    dummy.scale.setScalar(tr.scale);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    canopyInst.setMatrixAt(i, dummy.matrix);

    if (Math.hypot(tr.x, tr.z) < 260) {
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setTranslation(tr.x, tr.y + 2.0 * tr.scale, tr.z)
      );
      world.createCollider(RAPIER.ColliderDesc.cylinder(2.0 * tr.scale, 0.3 * tr.scale), body);
    }
    anchors.push({ label: 'Pine Tree Trunk', x: tr.x, y: tr.y + 1.15, z: tr.z });
  }
  trunkInst.instanceMatrix.needsUpdate = true;
  canopyInst.instanceMatrix.needsUpdate = true;
  scene.add(trunkInst, canopyInst);
}

function populateWildGrass(scene: THREE.Scene): { uTime: { value: number } } {
  const count = 900;
  const tuftTex = createGrassTuftTexture();
  const uTime = { value: 0 };

  const p1 = new THREE.PlaneGeometry(0.85, 0.72);
  p1.translate(0, 0.34, 0);
  const p2 = p1.clone();
  p2.rotateY(Math.PI / 2);

  const tuftGeo = mergeGeometries([p1.toNonIndexed(), p2.toNonIndexed()], false)!;

  const grassMat = new THREE.MeshStandardMaterial({
    map: tuftTex,
    alphaTest: 0.35,
    side: THREE.DoubleSide,
    roughness: 0.85,
  });
  grassMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uTime;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float sway = sin(uTime * 2.1 + instanceMatrix[3][0] * 0.35 + instanceMatrix[3][2] * 0.28) * 0.09;
        transformed.x += sway * clamp(position.y * 1.4, 0.0, 1.0);`
      );
  };

  const inst = new THREE.InstancedMesh(tuftGeo, grassMat, count);
  inst.castShadow = false;
  inst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  let placed = 0;
  let attempts = 0;
  while (placed < count && attempts < count * 5) {
    attempts++;
    const x = (hash2(attempts, 31) - 0.5) * 260;
    const z = (hash2(attempts, 67) - 0.5) * 260;
    if (Math.hypot(x, z) < 18) continue;
    if (x > 22 && z < -18) continue;
    if (x < -28 && z > 58) continue;

    const y = getTerrainHeight(x, z);
    if (y < WATER_LEVEL_Y + 0.08 || y > 18) continue;

    dummy.position.set(x, y - 0.04, z);
    dummy.rotation.y = hash2(attempts, 13) * Math.PI * 2;
    const sc = 0.7 + hash2(attempts, 19) * 0.65;
    dummy.scale.set(sc, sc * (0.85 + hash2(attempts, 23) * 0.4), sc);
    dummy.updateMatrix();
    inst.setMatrixAt(placed++, dummy.matrix);
  }
  inst.count = placed;
  inst.instanceMatrix.needsUpdate = true;
  scene.add(inst);

  return { uTime };
}

function populateSummitAndMarkers(
  scene: THREE.Scene,
  world: RAPIER.World,
  anchors: WinchAnchorPoint[]
): void {
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.65, roughness: 0.3 });
  const bannerMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xd97706,
    emissiveIntensity: 1.2,
    roughness: 0.4,
  });

  const poleParts: THREE.BufferGeometry[] = [];
  const bannerParts: THREE.BufferGeometry[] = [];

  for (const [sx, sz, labelPrefix] of [
    [114, 114, 'Overlook Saddle'],
    [240, 240, 'Crown Summit'],
  ] as Array<[number, number, string]>) {
    const sy = getTerrainHeight(sx, sz);
    for (const dx of [-3.2, 3.2]) {
      const pole = new THREE.CylinderGeometry(0.14, 0.14, 5.2, 8);
      pole.translate(sx + dx, sy + 2.6, sz);
      poleParts.push(pole.toNonIndexed());

      const b = world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setTranslation(sx + dx, sy + 2.6, sz)
      );
      world.createCollider(RAPIER.ColliderDesc.cylinder(2.6, 0.16), b);
      if (labelPrefix === 'Crown Summit') {
        anchors.push({
          label: `${labelPrefix} ${dx < 0 ? 'Left' : 'Right'} Pole`,
          x: sx + dx,
          y: sy + 1.4,
          z: sz,
        });
      }
    }
    const flag = new THREE.BoxGeometry(6.6, 1.1, 0.18);
    flag.translate(sx, sy + 4.7, sz);
    bannerParts.push(flag.toNonIndexed());
  }
  scene.add(new THREE.Mesh(mergeGeometries(poleParts, false)!, poleMat));
  scene.add(new THREE.Mesh(mergeGeometries(bannerParts, false)!, bannerMat));

  const shallowMat = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x16a34a,
    emissiveIntensity: 0.9,
  });
  const deepMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    emissive: 0xdc2626,
    emissiveIntensity: 1.1,
  });

  const shallowParts: THREE.BufferGeometry[] = [];
  const deepParts: THREE.BufferGeometry[] = [];
  for (const [mx, mz, isShallow] of [
    [-48, 28, true],
    [-64, 28, true],
    [-48, 48, false],
    [-64, 48, false],
  ] as Array<[number, number, boolean]>) {
    const my = getTerrainHeight(mx, mz) + 1.25;
    const g = new THREE.CylinderGeometry(0.1, 0.1, 2.5, 8);
    g.translate(mx, my, mz);
    (isShallow ? shallowParts : deepParts).push(g.toNonIndexed());
  }
  scene.add(new THREE.Mesh(mergeGeometries(shallowParts, false)!, shallowMat));
  scene.add(new THREE.Mesh(mergeGeometries(deepParts, false)!, deepMat));
}
