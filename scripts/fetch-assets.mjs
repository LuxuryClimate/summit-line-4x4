import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

async function fileExistsNonEmpty(filePath) {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 1000;
  } catch {
    return false;
  }
}

async function downloadFile(url, destPath) {
  if (await fileExistsNonEmpty(destPath)) {
    console.log(`  [skip] ${path.relative(PUBLIC_DIR, destPath)}`);
    return;
  }
  await mkdir(path.dirname(destPath), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(destPath, buf);
  console.log(`  [ok]   ${path.relative(PUBLIC_DIR, destPath)} (${Math.round(buf.length / 1024)} KB)`);
}

const TEXTURES = [
  {
    id: 'forrest_ground_01',
    files: {
      'diff.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forrest_ground_01/forrest_ground_01_diff_1k.jpg',
      'nor.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forrest_ground_01/forrest_ground_01_nor_gl_1k.jpg',
      'arm.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/forrest_ground_01/forrest_ground_01_arm_1k.jpg',
    },
  },
  {
    id: 'brown_mud_02',
    files: {
      'diff.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/brown_mud_02/brown_mud_02_diff_1k.jpg',
      'nor.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/brown_mud_02/brown_mud_02_nor_gl_1k.jpg',
      'arm.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/brown_mud_02/brown_mud_02_arm_1k.jpg',
    },
  },
  {
    id: 'rock_boulder_dry',
    files: {
      'diff.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_boulder_dry/rock_boulder_dry_diff_1k.jpg',
      'nor.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_boulder_dry/rock_boulder_dry_nor_gl_1k.jpg',
      'arm.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/rock_boulder_dry/rock_boulder_dry_arm_1k.jpg',
    },
  },
  {
    id: 'snow_02',
    files: {
      'diff.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/snow_02/snow_02_diff_1k.jpg',
      'nor.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/snow_02/snow_02_nor_gl_1k.jpg',
      'arm.jpg': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/snow_02/snow_02_arm_1k.jpg',
    },
  },
  {
    id: 'pine_bark',
    files: {
      'diff.jpg': 'https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/fir_tree_01/fir_tree_01_bark_diff_1k.jpg',
      'nor.jpg': 'https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/fir_tree_01/fir_tree_01_bark_nor_gl_1k.jpg',
    },
  },
];

const MODELS = ['boulder_01', 'dead_tree_trunk'];

async function main() {
  console.log('Downloading PolyHaven CC0 PBR textures...');
  for (const tex of TEXTURES) {
    for (const [name, url] of Object.entries(tex.files)) {
      await downloadFile(url, path.join(PUBLIC_DIR, 'assets/textures', tex.id, name));
    }
  }

  console.log('Downloading PolyHaven CC0 GLTF photogrammetry models...');
  for (const modelId of MODELS) {
    const apiRes = await fetch(`https://api.polyhaven.com/files/${modelId}`);
    if (!apiRes.ok) {
      throw new Error(`HTTP ${apiRes.status} querying PolyHaven API for ${modelId}`);
    }
    const json = await apiRes.json();
    const gltfEntry = json?.gltf?.['1k']?.gltf;
    if (!gltfEntry?.url) {
      throw new Error(`Missing 1k gltf entry for ${modelId}`);
    }
    const modelDir = path.join(PUBLIC_DIR, 'assets/models', modelId);
    await downloadFile(gltfEntry.url, path.join(modelDir, `${modelId}_1k.gltf`));

    for (const [relPath, info] of Object.entries(gltfEntry.include ?? {})) {
      await downloadFile(info.url, path.join(modelDir, relPath));
    }
  }

  console.log('All CC0 assets ready in public/assets/.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
