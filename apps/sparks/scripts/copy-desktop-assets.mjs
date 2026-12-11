import { cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { minify } from 'terser';
import { copyVocabularyCatalog } from './lib/vocabularyCatalogDelivery.mjs';
import { STUDENT_GAME_REGISTRY } from '../js/student/studentGameRegistry.js';

const root = process.cwd();
const outDir = join(root, 'dist-desktop');

const entries = [
  'images',
  'favicon.ico',
  'logo.jpeg',
  'student-sw.js'
];

const allowedGameArt = new Set(
  STUDENT_GAME_REGISTRY.map(game => game.art).filter(Boolean)
);

const htmlGameEntries = new Set([
  'js/games/sandbox-storage.js',
  'js/games/legacy-score-bridge.js'
]);
for (const game of STUDENT_GAME_REGISTRY) {
  for (const asset of game.launch.assets || []) htmlGameEntries.add(asset);
  if (game.launch.mode !== 'html') continue;
  const gamePath = game.launch.path;
  htmlGameEntries.add(dirname(gamePath) === 'js/games' ? gamePath : dirname(gamePath));
}

function shouldCopyAsset(path) {
  const normalizedPath = path.split(sep).join('/');
  const projectPath = relative(root, path).split(sep).join('/');
  const name = basename(path);
  const extension = extname(path).toLowerCase();

  if (normalizedPath.includes('/node_modules/') || normalizedPath.includes('/.git/')) return false;
  if (normalizedPath.includes('/source-project/')) return false;
  if (projectPath === 'js/games/spacepi-master/source.html') return false;
  if (name === '.DS_Store') return false;
  if (extension === '.zip' || extension === '.map') return false;
  if (name === 'closure.jar' || name === 'shader_minifier.exe') return false;
  if (name === 'package-lock.json' && normalizedPath.includes('/js/games/')) return false;
  if (projectPath.startsWith('images/game-art/') && extension) {
    return allowedGameArt.has(projectPath);
  }

  return true;
}

async function copyEntry(entry) {
  const source = join(root, entry);
  const target = join(outDir, entry);
  try {
    await stat(source);
    await mkdir(dirname(target), { recursive: true });
    await cp(source, target, {
      recursive: true,
      force: true,
      filter: shouldCopyAsset
    });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

await mkdir(outDir, { recursive: true });

for (const entry of entries) {
  await copyEntry(entry);
}

for (const entry of htmlGameEntries) {
  await copyEntry(entry);
}

const MINIFY_THRESHOLD_BYTES = 200 * 1024;
async function minifyLargeCopiedGameScripts(dir) {
  let savedBytes = 0;
  let minifiedCount = 0;
  async function walk(current) {
    let items;
    try {
      items = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const full = join(current, item.name);
      if (item.isDirectory()) {
        await walk(full);
      } else if (item.isFile() && item.name.endsWith('.js')) {
        const info = await stat(full);
        if (info.size < MINIFY_THRESHOLD_BYTES) continue;
        const source = await readFile(full, 'utf8');
        const isModule = item.name.endsWith('.module.js') || /\bexport\s+(?:default|function|class|const|let|var|\{|\*)/.test(source);
        const result = await minify(source, { module: isModule, compress: { passes: 1 }, mangle: true });
        if (result.code && Buffer.byteLength(result.code) < info.size) {
          await writeFile(full, result.code, 'utf8');
          savedBytes += info.size - Buffer.byteLength(result.code);
          minifiedCount += 1;
        }
      }
    }
  }
  await walk(dir);
  if (minifiedCount > 0) {
    console.log(`Minified ${minifiedCount} large copied game script(s), saving ${(savedBytes / (1024 * 1024)).toFixed(2)} MB.`);
  }
}

await minifyLargeCopiedGameScripts(join(outDir, 'js', 'games'));

const catalog = await copyVocabularyCatalog(root, outDir);
console.log(`Copied ${catalog.files} validated catalog files (${catalog.bytes} bytes).`);

console.log(`Desktop assets copied to ${outDir}`);
