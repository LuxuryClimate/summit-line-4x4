import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { getTerrainHeight, type WinchAnchorPoint } from './provingGrounds';

export interface UndergroundCaveHandle {
  crystalLight: THREE.PointLight;
}

/**
 * 5th Biome: Enclosed Pitch-Black Subterranean Cavern & Crystal Vault (-26m).
 * Adds only 3 total draw calls (vaulted cavern shell + instanced stalagmites/stalactites + instanced glowing crystals)
 * plus tunnel boundary/portal colliders and cavern winch anchors.
 */
export function createUndergroundCave(
  scene: THREE.Scene,
  world: RAPIER.World,
  anchors: WinchAnchorPoint[]
): UndergroundCaveHandle {
  const xStart = 126;
  const xEnd = 286;
  const xSteps = 28;
  const halfWidth = 22;
  const arcSteps = 14;

  // --- 1. Merged Vaulted Basalt Cavern Tunnel & Back Dome (1 draw call) ---
  const positions: number[] = [];
  const indices: number[] = [];

  for (let ix = 0; ix <= xSteps; ix++) {
    const t = ix / xSteps;
    const x = xStart + t * (xEnd - xStart);
    const centerFloorY = getTerrainHeight(x, 0);
    // Widen cavern into a cathedral dome near the Crystal Vault (x > 235)
    const domeExpand = t > 0.68 ? Math.sin(((t - 0.68) / 0.32) * Math.PI * 0.5) * 8.0 : 0;
    const radiusW = halfWidth + domeExpand;
    const archHeight = 11.5 + domeExpand * 0.85;
    const closeEnd = ix === xSteps ? 0.08 : 1.0;

    for (let ia = 0; ia <= arcSteps; ia++) {
      const a = (ia / arcSteps) * Math.PI; // 0 (right wall bottom) -> PI (left wall bottom)
      const wobble = Math.sin(x * 0.19 + ia * 1.4) * 1.15;
      const z = Math.cos(a) * (radiusW * closeEnd + wobble * (ia > 0 && ia < arcSteps ? 1 : 0));
      const y = centerFloorY - 2.0 + Math.sin(a) * (archHeight * closeEnd + wobble * 0.6);
      positions.push(x, y, z);
    }
  }

  const vertsPerRing = arcSteps + 1;
  for (let ix = 0; ix < xSteps; ix++) {
    for (let ia = 0; ia < arcSteps; ia++) {
      const a = ix * vertsPerRing + ia;
      const b = a + 1;
      const c = (ix + 1) * vertsPerRing + ia;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const tunnelGeo = new THREE.BufferGeometry();
  tunnelGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  tunnelGeo.setIndex(indices);
  tunnelGeo.computeVertexNormals();

  const cavernMat = new THREE.MeshStandardMaterial({
    color: 0x1e222a,
    roughness: 0.92,
    metalness: 0.08,
    side: THREE.DoubleSide,
  });
  const tunnelMesh = new THREE.Mesh(tunnelGeo, cavernMat);
  tunnelMesh.receiveShadow = true;
  scene.add(tunnelMesh);

  // Sidewall & Entrance Portal Rapier Colliders (drive in smoothly through x=126 portal)
  for (const side of [-1, 1]) {
    const wallBody = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(206, -12, side * 19.5)
    );
    world.createCollider(RAPIER.ColliderDesc.cuboid(80, 18, 2.0), wallBody);
  }
  const backBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(280, -20, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(2.5, 16, 26), backBody);

  // --- 2. 36 Instanced Stalagmites & Ceiling Stalactites (1 draw call) ---
  const coneGeo = new THREE.ConeGeometry(0.9, 4.2, 6);
  const stalInst = new THREE.InstancedMesh(coneGeo, cavernMat, 36);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 36; i++) {
    const isCeiling = i % 2 === 1;
    const x = 136 + (i / 36) * 140;
    const side = i % 4 < 2 ? -1 : 1;
    const z = side * (9.5 + (i % 5) * 2.1);
    const fy = getTerrainHeight(x, z);
    const s = 0.7 + ((i * 7) % 10) * 0.09;

    if (isCeiling) {
      dummy.position.set(x, getTerrainHeight(x, 0) + 9.8, z * 0.72);
      dummy.rotation.set(Math.PI, i * 0.8, 0);
    } else {
      dummy.position.set(x, fy + 1.5 * s, z);
      dummy.rotation.set(0, i * 1.1, 0);
      if (i % 6 === 0) {
        anchors.push({ label: 'Cave Stalagmite Anchor', x, y: fy + 0.85, z });
      }
    }
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    stalInst.setMatrixAt(i, dummy.matrix);
  }
  stalInst.instanceMatrix.needsUpdate = true;
  scene.add(stalInst);

  // --- 3. 16 Bioluminescent Mineral Crystals at Crystal Vault Vista (-26m, 1 draw call) ---
  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    emissive: 0x06b6d4,
    emissiveIntensity: 1.8,
    roughness: 0.25,
    metalness: 0.2,
  });
  const crystalInst = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.8, 0), crystalMat, 16);
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * Math.PI * 2;
    const rad = 8.5 + (i % 3) * 3.8;
    const cx = 264 + Math.cos(ang) * rad;
    const cz = Math.sin(ang) * rad;
    const cy = getTerrainHeight(cx, cz) + 0.9;
    dummy.position.set(cx, cy, cz);
    dummy.rotation.set((i % 3) * 0.2, ang, (i % 2) * 0.25);
    dummy.scale.set(0.65, 1.8 + (i % 4) * 0.45, 0.65);
    dummy.updateMatrix();
    crystalInst.setMatrixAt(i, dummy.matrix);
  }
  crystalInst.instanceMatrix.needsUpdate = true;
  scene.add(crystalInst);

  const crystalLight = new THREE.PointLight(0x22d3ee, 10, 38, 1.4);
  crystalLight.position.set(264, getTerrainHeight(264, 0) + 5.0, 0);
  scene.add(crystalLight);

  return { crystalLight };
}
