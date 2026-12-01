// Take what the eyes need out of the game's own client jar: block states, block models and
// textures. They go to local/assets/<version>/, which is not in git: the artwork is the game's.
//
//   node scripts/assets.js [path-to-client-jar] [--version 1.21.11]
//   node scripts/assets.js --colors [--version 1.21.11]    rewrite src/see/colors.js from what was extracted
//
// Without a path it looks where the launcher keeps the jar for that version. It reads that one
// file and nothing beside it.

import { openSync, readSync, fstatSync, closeSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const WANTED = [
  /^assets\/minecraft\/blockstates\/[^/]+\.json$/,
  /^assets\/minecraft\/models\/block\/.+\.json$/,
  /^assets\/minecraft\/textures\/block\/.+\.png(\.mcmeta)?$/,
  /^assets\/minecraft\/textures\/item\/.+\.png$/,
  /^assets\/minecraft\/textures\/entity\/.+\.png$/,
  /^assets\/minecraft\/textures\/colormap\/.+\.png$/,
  /^assets\/minecraft\/textures\/environment\/.+\.png$/,
  /^assets\/minecraft\/textures\/font\/ascii\.png$/,
  /^assets\/minecraft\/textures\/particle\/(flame|soul_fire_flame)\.png$/,
];

function launcherJar(version) {
  const home = process.platform === 'win32'
    ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), '.minecraft')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'minecraft')
      : join(homedir(), '.minecraft');
  return join(home, 'versions', version, `${version}.jar`);
}

/**
 * The entries of a zip file, from its central directory. Each has `name` and `read()`. Only what a
 * jar needs: stored and deflated entries, no zip64, no encryption.
 */
export function openZip(file) {
  const fd = openSync(file, 'r');
  const size = fstatSync(fd).size;
  const at = (offset, length) => {
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, offset);
    return buffer;
  };
  // The end record sits at the very end, behind at most 64 KiB of comment.
  const tailLength = Math.min(size, 65557);
  const tail = at(size - tailLength, tailLength);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error(`${file} is not a zip file`);
  const count = tail.readUInt16LE(end + 10);
  const directorySize = tail.readUInt32LE(end + 12);
  const directoryAt = tail.readUInt32LE(end + 16);
  if (count === 0xffff || directoryAt === 0xffffffff) throw new Error('zip64 is not supported');
  const directory = at(directoryAt, directorySize);
  const entries = [];
  for (let p = 0, n = 0; n < count; n++) {
    if (directory.readUInt32LE(p) !== 0x02014b50) throw new Error('broken zip directory');
    const method = directory.readUInt16LE(p + 10);
    const packed = directory.readUInt32LE(p + 20);
    const nameLength = directory.readUInt16LE(p + 28);
    const extraLength = directory.readUInt16LE(p + 30);
    const commentLength = directory.readUInt16LE(p + 32);
    const headerAt = directory.readUInt32LE(p + 42);
    const name = directory.toString('utf8', p + 46, p + 46 + nameLength);
    entries.push({
      name,
      read() {
        // The local header repeats the name and has an extra field of its own length.
        const local = at(headerAt, 30);
        if (local.readUInt32LE(0) !== 0x04034b50) throw new Error(`broken zip entry ${name}`);
        const data = at(headerAt + 30 + local.readUInt16LE(26) + local.readUInt16LE(28), packed);
        if (method === 0) return data;
        if (method === 8) return inflateRawSync(data);
        throw new Error(`zip method ${method} in ${name}`);
      },
    });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, close: () => closeSync(fd) };
}

/**
 * Rewrite src/see/colors.js: one average colour per block (top and side where they differ), for
 * drawing without assets. Colours are measurements, not artwork, so that file is in git.
 */
async function writeColors(root, version, assets) {
  const { default: minecraftData } = await import('minecraft-data');
  const { Textures } = await import('../src/see/textures.js');
  const { Models } = await import('../src/see/models.js');
  const { Blocks } = await import('../src/see/blocks.js');
  const mcData = minecraftData(version);
  const textures = new Textures(assets);
  const blocks = new Blocks(mcData, new Models(assets, textures), textures, {});
  const tints = { grass: 0x91bd59, foliage: 0x77ab2f, water: 0x3f76e4 };
  const hex = (rgb) => `0x${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const lines = [];
  for (const block of mcData.blocksArray) {
    const info = blocks.info(block.defaultState);
    const shade = (quad) => {
      let tint = quad.tint >= 0 && info.tints ? info.tints[quad.tint] : null;
      if (typeof tint === 'string') tint = tints[tint];
      const t = typeof tint === 'number' ? [(tint >> 16) & 255, (tint >> 8) & 255, tint & 255] : [255, 255, 255];
      return quad.texture.average.map((v, i) => (v * t[i]) / 255);
    };
    const quads = info.alternatives[0];
    let top = quads.find((q) => q.dir === 1), side = quads.find((q) => q.dir === 2) ?? quads.find((q) => q.dir > 1);
    let colors = null;
    if (info.special?.kind === 'bed') {
      const sheet = textures.get(`entity/bed/${info.special.color}`);
      if (sheet) colors = [sheet.average, sheet.average];
    } else if (info.special?.kind === 'chest') colors = [[0x8f, 0x67, 0x2a], [0x8f, 0x67, 0x2a]];
    else if (top || side) colors = [shade(top ?? side), shade(side ?? top)];
    if (!colors) continue;
    const [a, b] = colors.map(hex);
    lines.push(`  ${/^[a-z_][a-z0-9_]*$/.test(block.name) ? block.name : JSON.stringify(block.name)}: ${a === b ? a : `[${a}, ${b}]`},`);
  }
  const text = `// One colour per block, measured from the game's textures (with the plains tint where the game
// tints): the stand-in for the world when the assets have not been extracted. A pair is the top
// and the sides. Written by scripts/assets.js --colors for ${version}; do not edit by hand.

export const FLAT_COLORS = {
${lines.join('\n')}
};
`;
  writeFileSync(join(root, 'src', 'see', 'colors.js'), text);
  console.log(`${lines.length} block colours to src/see/colors.js`);
}

async function main() {
  const args = process.argv.slice(2);
  let version = '1.21.11';
  let jar = null, colors = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--version') version = args[++i];
    else if (args[i] === '--colors') colors = true;
    else jar = args[i];
  }
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  if (colors) return writeColors(root, version, join(root, 'local', 'assets', version));
  jar ??= launcherJar(version);
  if (!existsSync(jar)) {
    console.error(`No client jar at ${jar}. Pass its path: node scripts/assets.js <path-to-client-jar> [--version ${version}]`);
    process.exit(1);
  }
  const out = join(root, 'local', 'assets', version);
  const zip = openZip(jar);
  let files = 0, bytes = 0;
  const made = new Set();
  for (const entry of zip.entries) {
    if (!WANTED.some((pattern) => pattern.test(entry.name))) continue;
    // Entry names come from the archive: keep them inside the output folder whatever they say.
    const relative = entry.name.slice('assets/minecraft/'.length);
    if (relative.split('/').some((part) => part === '..' || part === '' || part.includes('\\') || part.includes(':'))) continue;
    const target = join(out, ...relative.split('/'));
    const folder = dirname(target);
    if (!made.has(folder)) { mkdirSync(folder, { recursive: true }); made.add(folder); }
    const data = entry.read();
    writeFileSync(target, data);
    files++;
    bytes += data.length;
  }
  zip.close();
  console.log(`${files} files (${(bytes / 1048576).toFixed(1)} MB) from ${jar} to ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
