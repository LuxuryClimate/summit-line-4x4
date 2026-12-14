import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import type { TimeOfDayPreset } from '../types';
import { getCaveDarknessFactor } from '../world/provingGrounds';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

interface AtmoConfig {
  elevationDeg: number;
  azimuthDeg: number;
  turbidity: number;
  rayleigh: number;
}

const PRESET_CONFIGS: Record<Exclude<TimeOfDayPreset, 'cycle'>, AtmoConfig> = {
  morning: { elevationDeg: 17, azimuthDeg: 132, turbidity: 4.5, rayleigh: 1.8 },
  noon: { elevationDeg: 54, azimuthDeg: 165, turbidity: 2.8, rayleigh: 1.1 },
  sunset: { elevationDeg: 4.2, azimuthDeg: 248, turbidity: 8.5, rayleigh: 3.2 },
  dusk: { elevationDeg: -2.8, azimuthDeg: 258, turbidity: 6.0, rayleigh: 2.6 },
  night: { elevationDeg: -22, azimuthDeg: 310, turbidity: 2.0, rayleigh: 1.0 },
};

export class AtmosphereAndPost {
  readonly sunLight: THREE.DirectionalLight;
  readonly hemiLight: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;
  readonly sunDirection = new THREE.Vector3(0.4, 0.3, -0.8);

  preset: TimeOfDayPreset = 'morning';
  ultraQuality = false;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly skyScene: THREE.Scene;
  private readonly sky: Sky;
  private readonly starPoints: THREE.Points;
  private readonly starMat: THREE.PointsMaterial;
  private readonly cubeRenderTarget: THREE.WebGLCubeRenderTarget;
  private readonly cubeCamera: THREE.CubeCamera;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private pmremRT: THREE.WebGLRenderTarget | null = null;

  private composer: EffectComposer | null = null;
  private gtaoPass: GTAOPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private smaaPass: SMAAPass | null = null;

  private currentElevationDeg = 17;
  private lastBakedElevation = 999;
  cyclePhaseRad = 0.32;
  private baseSunIntensity = 2.9;
  private baseHemiIntensity = 0.75;
  private baseEnvIntensity = 1.0;
  private baseFogColor = new THREE.Color(0xd4cbb8);
  private baseFogDensity = 0.0014;
  private caveDarkness = 0;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    // Offscreen physical Sky rendered only when sun moves
    this.skyScene = new THREE.Scene();
    this.sky = new Sky();
    this.sky.scale.setScalar(2400);
    this.skyScene.add(this.sky);

    // Crisp pinpoint stars rendered directly in scene (fog: false) at dusk/night
    const starPositions = new Float32Array(700 * 3);
    for (let i = 0; i < 700; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(clamp(v * 0.92 + 0.08, 0, 1));
      const r = 480;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = r * Math.cos(phi);
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xe2ecff,
      size: 1.6,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.starPoints = new THREE.Points(starGeo, this.starMat);
    this.starPoints.visible = false;
    this.starPoints.frustumCulled = false;
    scene.add(this.starPoints);

    this.cubeRenderTarget = new THREE.WebGLCubeRenderTarget(256, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.cubeCamera = new THREE.CubeCamera(0.5, 2500, this.cubeRenderTarget);
    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileCubemapShader();

    // Primary Dynamic Lights + crisp 2048 Shadow Map focused around the 4x4
    this.hemiLight = new THREE.HemisphereLight(0xd9ecff, 0x4b3f33, 0.72);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffdfad, 2.9);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 6;
    this.sunLight.shadow.camera.far = 190;
    const d = 40;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.022;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.fog = new THREE.FogExp2(0xd4cbb8, 0.0023);
    scene.fog = this.fog;

    this.setPreset('morning');
  }

  private ensureComposerAllocated(): void {
    if (this.composer) return;
    const dpr = this.renderer.getPixelRatio();
    const w = Math.max(1, Math.floor(window.innerWidth * dpr));
    const h = Math.max(1, Math.floor(window.innerHeight * dpr));

    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
    const composer = new EffectComposer(this.renderer, rt);
    composer.setPixelRatio(dpr);
    composer.setSize(window.innerWidth, window.innerHeight);

    composer.addPass(new RenderPass(this.scene, this.camera));

    const gtao = new GTAOPass(
      this.scene,
      this.camera,
      Math.max(1, Math.floor(window.innerWidth * 0.5)),
      Math.max(1, Math.floor(window.innerHeight * 0.5))
    );
    gtao.output = GTAOPass.OUTPUT.Default;
    gtao.blendIntensity = 0.6;
    gtao.updateGtaoMaterial({
      radius: 0.4,
      distanceExponent: 1.2,
      thickness: 1.0,
      scale: 1.0,
      samples: 8,
    });
    composer.addPass(gtao);

    const bloom = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.2,
      0.4,
      0.92
    );
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    const smaa = new SMAAPass(w, h);
    composer.addPass(smaa);

    this.composer = composer;
    this.gtaoPass = gtao;
    this.bloomPass = bloom;
    this.smaaPass = smaa;
  }

  setPreset(preset: TimeOfDayPreset): void {
    this.preset = preset;
    if (preset === 'cycle') {
      this.cyclePhaseRad = 0.3;
      this.lastBakedElevation = 999;
      return;
    }
    const cfg = PRESET_CONFIGS[preset];
    this.applyAtmosphere(cfg.elevationDeg, cfg.azimuthDeg, cfg.turbidity, cfg.rayleigh, true);
  }

  setQuality(ultra: boolean): void {
    this.ultraQuality = ultra;
    if (ultra) {
      this.ensureComposerAllocated();
    }
    if (this.gtaoPass) this.gtaoPass.enabled = ultra;
    if (this.bloomPass) this.bloomPass.enabled = ultra;
  }

  isDarkForLights(): boolean {
    return this.currentElevationDeg < 7.5 || this.caveDarkness > 0.22;
  }

  getNightFactor(): number {
    return Math.max(clamp((7.5 - this.currentElevationDeg) / 14.0, 0, 1), this.caveDarkness);
  }

  resize(width: number, height: number, dpr: number): void {
    if (!this.composer) return;
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.gtaoPass?.setSize(Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5)));
    this.bloomPass?.setSize(width, height);
    this.smaaPass?.setSize(Math.floor(width * dpr), Math.floor(height * dpr));
  }

  update(dt: number, focusPos: THREE.Vector3): void {
    if (this.preset === 'cycle') {
      this.cyclePhaseRad = (this.cyclePhaseRad + (dt / 150) * Math.PI * 2) % (Math.PI * 2);
      const elev = Math.sin(this.cyclePhaseRad) * 58;
      const azim = 95 + (this.cyclePhaseRad / (Math.PI * 2)) * 220;
      const sunsetBoost = clamp(1 - Math.abs(elev) / 16, 0, 1);
      const forceBake = Math.abs(elev - this.lastBakedElevation) > 0.6;
      this.applyAtmosphere(
        elev,
        azim,
        3.2 + sunsetBoost * 5.2,
        1.2 + sunsetBoost * 2.0,
        forceBake
      );
    }

    if (this.starPoints.visible) {
      this.starPoints.position.copy(focusPos);
    }

    const lightDir =
      this.currentElevationDeg > 1.5
        ? this.sunDirection
        : new THREE.Vector3(-0.35, 0.55, 0.72).normalize();
    this.sunLight.position.copy(focusPos).addScaledVector(lightDir, 80);
    this.sunLight.target.position.copy(focusPos);
    this.sunLight.target.updateMatrixWorld();

    // Pitch-Black Underground Cave illumination & fog blend
    const targetCave = getCaveDarknessFactor(focusPos.x, focusPos.z, focusPos.y);
    this.caveDarkness += (targetCave - this.caveDarkness) * clamp(dt * 4.5, 0, 1);
    if (this.caveDarkness > 0.002) {
      this.sunLight.intensity = this.baseSunIntensity * (1 - this.caveDarkness);
      this.hemiLight.intensity = lerp(this.baseHemiIntensity, 0.03, this.caveDarkness);
      this.scene.environmentIntensity = lerp(this.baseEnvIntensity, 0.025, this.caveDarkness);
      this.fog.color.copy(this.baseFogColor).lerp(new THREE.Color(0x020408), this.caveDarkness);
      this.fog.density = lerp(this.baseFogDensity, 0.015, this.caveDarkness);
    } else if (targetCave === 0) {
      this.sunLight.intensity = this.baseSunIntensity;
      this.hemiLight.intensity = this.baseHemiIntensity;
      this.scene.environmentIntensity = this.baseEnvIntensity;
      this.fog.color.copy(this.baseFogColor);
      this.fog.density = this.baseFogDensity;
    }
  }

  render(): void {
    if (this.ultraQuality && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  private applyAtmosphere(
    elevationDeg: number,
    azimuthDeg: number,
    turbidity: number,
    rayleigh: number,
    rebakeEnv: boolean
  ): void {
    this.currentElevationDeg = elevationDeg;

    const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
    const theta = THREE.MathUtils.degToRad(azimuthDeg);
    this.sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

    const uniforms = this.sky.material.uniforms;
    uniforms['turbidity'].value = turbidity;
    uniforms['rayleigh'].value = rayleigh;
    uniforms['mieCoefficient'].value = 0.005;
    uniforms['mieDirectionalG'].value = 0.82;
    uniforms['sunPosition'].value.copy(this.sunDirection);

    const starOp = elevationDeg < 4 ? clamp((4 - elevationDeg) / 10, 0, 0.9) : 0;
    this.starMat.opacity = starOp;
    this.starPoints.visible = starOp > 0.02;

    if (rebakeEnv) {
      this.lastBakedElevation = elevationDeg;
      const prevTone = this.renderer.toneMapping;
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.cubeCamera.update(this.renderer, this.skyScene);
      this.renderer.toneMapping = prevTone;

      this.scene.background = this.cubeRenderTarget.texture;
      const nextPmrem = this.pmremGenerator.fromCubemap(this.cubeRenderTarget.texture);
      this.pmremRT?.dispose();
      this.pmremRT = nextPmrem;
      this.scene.environment = nextPmrem.texture;
    }

    if (elevationDeg >= 12) {
      const t = clamp((elevationDeg - 12) / 42, 0, 1);
      this.sunLight.color.setHex(0xffdfad).lerp(new THREE.Color(0xfff8eb), t);
      this.sunLight.intensity = lerp(2.85, 3.25, t);
      this.hemiLight.color.setHex(0xd8ebff);
      this.hemiLight.groundColor.setHex(0x524538);
      this.hemiLight.intensity = lerp(0.75, 0.9, t);
      this.scene.environmentIntensity = lerp(0.95, 1.0, t);
      this.fog.color.setHex(0xd4cbb8).lerp(new THREE.Color(0xcfe0f0), t);
      this.fog.density = lerp(0.0016, 0.0011, t);
    } else if (elevationDeg >= 0) {
      const t = clamp(elevationDeg / 12, 0, 1);
      this.sunLight.color.setHex(0xff7730).lerp(new THREE.Color(0xffdfad), t);
      this.sunLight.intensity = lerp(1.55, 2.85, t);
      this.hemiLight.color.setHex(0x8aa4d6).lerp(new THREE.Color(0xd8ebff), t);
      this.hemiLight.groundColor.setHex(0x3a2b25);
      this.hemiLight.intensity = lerp(0.45, 0.75, t);
      this.scene.environmentIntensity = lerp(0.55, 0.95, t);
      this.fog.color.setHex(0xd97d54).lerp(new THREE.Color(0xd4cbb8), t);
      this.fog.density = lerp(0.0022, 0.0016, t);
    } else {
      const t = clamp(-elevationDeg / 15, 0, 1);
      this.sunLight.color.setHex(0x6e8ec4).lerp(new THREE.Color(0x8ab4f8), t);
      this.sunLight.intensity = lerp(0.45, 0.32, t);
      this.hemiLight.color.setHex(0x3b4f78).lerp(new THREE.Color(0x162238), t);
      this.hemiLight.groundColor.setHex(0x171412);
      this.hemiLight.intensity = lerp(0.32, 0.2, t);
      this.scene.environmentIntensity = lerp(0.28, 0.14, t);
      this.fog.color.setHex(0x232d45).lerp(new THREE.Color(0x070b14), t);
      this.fog.density = lerp(0.0024, 0.0028, t);
    }

    this.baseSunIntensity = this.sunLight.intensity;
    this.baseHemiIntensity = this.hemiLight.intensity;
    this.baseEnvIntensity = this.scene.environmentIntensity;
    this.baseFogColor.copy(this.fog.color);
    this.baseFogDensity = this.fog.density;
  }
}
