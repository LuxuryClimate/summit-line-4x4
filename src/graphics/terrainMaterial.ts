import * as THREE from 'three';

interface PbrTriplet {
  diff: THREE.Texture;
  nor: THREE.Texture;
  arm: THREE.Texture;
}

function loadPbrTriplet(
  loader: THREE.TextureLoader,
  folder: string,
  maxAniso: number
): PbrTriplet {
  const prep = (tex: THREE.Texture, isColor: boolean) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = maxAniso;
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return tex;
  };
  const base = import.meta.env.BASE_URL;
  return {
    diff: prep(loader.load(`${base}assets/textures/${folder}/diff.jpg`), true),
    nor: prep(loader.load(`${base}assets/textures/${folder}/nor.jpg`), false),
    arm: prep(loader.load(`${base}assets/textures/${folder}/arm.jpg`), false),
  };
}

export function createTriplanarTerrainMaterial(
  renderer: THREE.WebGLRenderer
): THREE.MeshStandardMaterial {
  const loader = new THREE.TextureLoader();
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const forest = loadPbrTriplet(loader, 'forrest_ground_01', maxAniso);
  const mud = loadPbrTriplet(loader, 'brown_mud_02', maxAniso);
  const rock = loadPbrTriplet(loader, 'rock_boulder_dry', maxAniso);
  const snow = loadPbrTriplet(loader, 'snow_02', maxAniso);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.9,
  });

  mat.customProgramCacheKey = () => 'summit-triplanar-pbr-v2';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uForestDiff = { value: forest.diff };
    shader.uniforms.uForestNor = { value: forest.nor };
    shader.uniforms.uForestArm = { value: forest.arm };

    shader.uniforms.uMudDiff = { value: mud.diff };
    shader.uniforms.uMudNor = { value: mud.nor };
    shader.uniforms.uMudArm = { value: mud.arm };

    shader.uniforms.uRockDiff = { value: rock.diff };
    shader.uniforms.uRockNor = { value: rock.nor };
    shader.uniforms.uRockArm = { value: rock.arm };

    shader.uniforms.uSnowDiff = { value: snow.diff };
    shader.uniforms.uSnowNor = { value: snow.nor };
    shader.uniforms.uSnowArm = { value: snow.arm };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aBiome;
        attribute float aIceMask;
        varying vec4 vBiome;
        varying float vIceMask;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBiome = aBiome;
        vIceMask = aIceMask;
        vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uForestDiff;
        uniform sampler2D uForestNor;
        uniform sampler2D uForestArm;
        uniform sampler2D uMudDiff;
        uniform sampler2D uMudNor;
        uniform sampler2D uMudArm;
        uniform sampler2D uRockDiff;
        uniform sampler2D uRockNor;
        uniform sampler2D uRockArm;
        uniform sampler2D uSnowDiff;
        uniform sampler2D uSnowNor;
        uniform sampler2D uSnowArm;

        varying vec4 vBiome;
        varying float vIceMask;
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        vec4 sampleTriplanar(sampler2D tex, vec3 wp, vec3 wNorm, float scale) {
          vec3 blend = pow(abs(wNorm), vec3(4.0));
          blend /= max(0.0001, blend.x + blend.y + blend.z);
          vec4 cx = texture2D(tex, wp.zy * scale);
          vec4 cy = texture2D(tex, wp.xz * scale);
          vec4 cz = texture2D(tex, wp.xy * scale);
          return cx * blend.x + cy * blend.y + cz * blend.z;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `
        vec3 wN = normalize(vWorldNormal);
        float cliff = smoothstep(0.20, 0.52, 1.0 - abs(wN.y));
        vec4 bw = max(vBiome, vec4(0.0));
        float bSum = max(0.0001, bw.x + bw.y + bw.z + bw.w);
        bw /= bSum;

        vec4 finalW = mix(bw, vec4(0.0, 0.0, 1.0, 0.0), cliff * 0.92);
        float macroVar = 0.90 + 0.14 * sin(vWorldPos.x * 0.075) * cos(vWorldPos.z * 0.075);

        vec3 tbDiff = vec3(0.0);
        vec3 tbArm = vec3(0.0);
        vec3 tbNor = vec3(0.0);

        if (finalW.x > 0.01) {
          vec2 uvF = vWorldPos.xz * 0.16;
          tbDiff += texture2D(uForestDiff, uvF).rgb * finalW.x;
          tbArm  += texture2D(uForestArm, uvF).rgb * finalW.x;
          tbNor  += (texture2D(uForestNor, uvF).xyz * 2.0 - 1.0) * finalW.x;
        }
        if (finalW.y > 0.01) {
          vec2 uvM = vWorldPos.xz * 0.18;
          tbDiff += texture2D(uMudDiff, uvM).rgb * vec3(0.88, 0.84, 0.80) * finalW.y;
          tbArm  += texture2D(uMudArm, uvM).rgb * finalW.y;
          tbNor  += (texture2D(uMudNor, uvM).xyz * 2.0 - 1.0) * finalW.y;
        }
        if (finalW.z > 0.01) {
          vec3 rDiff = cliff > 0.14
            ? sampleTriplanar(uRockDiff, vWorldPos, wN, 0.12).rgb
            : texture2D(uRockDiff, vWorldPos.xz * 0.12).rgb;
          vec3 rArm = cliff > 0.14
            ? sampleTriplanar(uRockArm, vWorldPos, wN, 0.12).rgb
            : texture2D(uRockArm, vWorldPos.xz * 0.12).rgb;
          vec3 rNor = cliff > 0.14
            ? sampleTriplanar(uRockNor, vWorldPos, wN, 0.12).xyz * 2.0 - 1.0
            : texture2D(uRockNor, vWorldPos.xz * 0.12).xyz * 2.0 - 1.0;

          rDiff = mix(rDiff, rDiff * vec3(1.24, 0.76, 0.56), clamp(bw.z, 0.0, 1.0));
          tbDiff += rDiff * finalW.z;
          tbArm  += rArm * finalW.z;
          tbNor  += rNor * finalW.z;
        }
        if (finalW.w > 0.01) {
          vec2 uvS = vWorldPos.xz * 0.15;
          tbDiff += texture2D(uSnowDiff, uvS).rgb * finalW.w;
          tbArm  += texture2D(uSnowArm, uvS).rgb * finalW.w;
          tbNor  += (texture2D(uSnowNor, uvS).xyz * 2.0 - 1.0) * finalW.w;
        }

        tbDiff *= macroVar;
        vec3 iceCol = mix(tbDiff * vec3(0.55, 0.85, 1.15), vec3(0.45, 0.76, 0.96), 0.52);
        tbDiff = mix(tbDiff, iceCol, clamp(vIceMask, 0.0, 1.0));

        diffuseColor.rgb *= tbDiff;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness * clamp(tbArm.g, 0.25, 1.0);
        float wetMud = smoothstep(0.35, 0.75, finalW.y);
        roughnessFactor = mix(roughnessFactor, 0.16, wetMud * 0.82);
        roughnessFactor = mix(roughnessFactor, 0.07, clamp(vIceMask, 0.0, 1.0));`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `
        tbNor.xy *= mix(1.35, 0.28, clamp(vIceMask, 0.0, 1.0));
        tbNor = normalize(tbNor + vec3(0.0, 0.0, 0.001));

        vec3 upRef = abs(wN.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
        vec3 wT = normalize(cross(wN, upRef));
        vec3 wB = cross(wN, wT);
        vec3 worldPerturbed = normalize(wT * tbNor.x + wB * tbNor.y + wN * tbNor.z);
        normal = normalize((viewMatrix * vec4(worldPerturbed, 0.0)).xyz);
        `
      )
      .replace(
        '#include <aomap_fragment>',
        `reflectedLight.indirectDiffuse *= mix(1.0, clamp(tbArm.r, 0.25, 1.0), 0.72);`
      );
  };

  return mat;
}
