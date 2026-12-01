import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { glyphRampChars } from '@happier-dev/brand/glyph-scene';

import { buildUiSourceAsset, readBuildInputPaths } from '../sourceAsset.mjs';
import { SOURCE_UI_ASSET_OUTPUT_PATHS } from '../../scripts/sourceUiAssetPaths.mjs';

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The planet's mono face (the typography owner's default mono regular) and every character its atlas sets. */
export const launchPlanetFontPath =
  'sources/assets/fonts/IBMPlexMono-Regular.ttf';
export const launchPlanetChars = `${glyphRampChars}0123456789`;

function readTables(font) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tables = new Map();
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(...font.subarray(at, at + 4));
    tables.set(
      tag,
      font.subarray(
        view.getUint32(at + 8),
        view.getUint32(at + 8) + view.getUint32(at + 12),
      ),
    );
  }
  return tables;
}

const viewOf = (bytes) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Glyph id for `code` through the font's Unicode BMP map (cmap format 4). */
function glyphId(tables, code) {
  const cmap = viewOf(tables.get('cmap'));
  for (let i = 0; i < cmap.getUint16(2); i++) {
    const platform = cmap.getUint16(4 + i * 8),
      encoding = cmap.getUint16(6 + i * 8);
    const at = cmap.getUint32(8 + i * 8);
    if (
      !((platform === 3 && encoding === 1) || platform === 0) ||
      cmap.getUint16(at) !== 4
    )
      continue;
    const segments = cmap.getUint16(at + 6) / 2;
    const ends = at + 14,
      starts = ends + segments * 2 + 2,
      deltas = starts + segments * 2,
      offsets = deltas + segments * 2;
    for (let s = 0; s < segments; s++) {
      if (code > cmap.getUint16(ends + s * 2)) continue;
      const start = cmap.getUint16(starts + s * 2);
      if (code < start) return 0;
      const offset = cmap.getUint16(offsets + s * 2);
      const id =
        offset === 0
          ? code
          : cmap.getUint16(offsets + s * 2 + offset + (code - start) * 2);
      return id === 0 ? 0 : (id + cmap.getInt16(deltas + s * 2)) & 0xffff;
    }
  }
  return 0;
}

function glyphRange(tables, id) {
  const loca = viewOf(tables.get('loca'));
  const long = viewOf(tables.get('head')).getInt16(50) === 1;
  return long
    ? [loca.getUint32(id * 4), loca.getUint32(id * 4 + 4)]
    : [loca.getUint16(id * 2) * 2, loca.getUint16(id * 2 + 2) * 2];
}

/** A glyph's outline bytes (`glyf` data) for `char`; empty when the face draws nothing for it. */
export function glyphFaceOutline(font, char) {
  const tables = readTables(font);
  const [from, to] = glyphRange(tables, glyphId(tables, char.codePointAt(0)));
  return tables.get('glyf').slice(from, to);
}

/** A composite glyph's component records: the byte offset of each component's glyph id (TrueType `glyf` composite). */
function componentAt(glyph) {
  const view = viewOf(glyph);
  if (glyph.byteLength < 10 || view.getInt16(0) >= 0) return [];
  const offsets = [];
  for (let at = 10, more = true; more; ) {
    const flags = view.getUint16(at);
    offsets.push(at + 2);
    at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
    more = (flags & 0x20) !== 0;
  }
  return offsets;
}

function checksum(bytes) {
  const padded = new Uint8Array((bytes.byteLength + 3) & ~3);
  padded.set(bytes);
  const view = viewOf(padded);
  let sum = 0;
  for (let at = 0; at < padded.byteLength; at += 4) sum = (sum + view.getUint32(at)) >>> 0;
  return sum;
}

/** A Unicode BMP character map (cmap format 4, one segment per character) for `codes` → glyph ids. */
function characterMap(entries) {
  const segments = entries.length + 1;
  const length = 16 + segments * 8;
  const table = new Uint8Array(12 + length);
  const view = viewOf(table);
  view.setUint16(2, 1);
  view.setUint16(4, 3);
  view.setUint16(6, 1);
  view.setUint32(8, 12);
  const power = 2 ** Math.floor(Math.log2(segments));
  const at = 12;
  view.setUint16(at, 4);
  view.setUint16(at + 2, length);
  view.setUint16(at + 6, segments * 2);
  view.setUint16(at + 8, power * 2);
  view.setUint16(at + 10, Math.log2(power));
  view.setUint16(at + 12, segments * 2 - power * 2);
  const ends = at + 14, starts = ends + segments * 2 + 2, deltas = starts + segments * 2;
  [...entries, [0xffff, 0]].forEach(([code, id], s) => {
    view.setUint16(ends + s * 2, code);
    view.setUint16(starts + s * 2, code);
    view.setUint16(deltas + s * 2, code === 0xffff ? 1 : (id - code) & 0xffff);
  });
  return table;
}

/**
 * The TrueType face with only `chars`' glyphs (and the components they use), renumbered: their outlines and hinting are
 * byte for byte the source's (composite records point at the new ids), with the source's metrics, a character map for
 * `chars` alone, no layout tables and no glyph names.
 */
export function subsetGlyphFace(font, chars) {
  const tables = readTables(font);
  const glyf = tables.get('glyf');
  const outline = (id) => {
    const [from, to] = glyphRange(tables, id);
    return glyf.subarray(from, to);
  };
  const kept = [0];
  const keep = (id) => {
    if (kept.includes(id)) return;
    kept.push(id);
    for (const at of componentAt(outline(id))) keep(viewOf(outline(id)).getUint16(at));
  };
  const codes = Array.from(chars, (char) => char.codePointAt(0)).sort((a, b) => a - b);
  for (const code of codes) keep(glyphId(tables, code));
  const newId = new Map(kept.map((id, index) => [id, index]));
  const loca = new Uint8Array((kept.length + 1) * 4);
  const parts = kept.map((id) => {
    const bytes = new Uint8Array((outline(id).byteLength + 3) & ~3);
    bytes.set(outline(id));
    for (const at of componentAt(bytes)) viewOf(bytes).setUint16(at, newId.get(viewOf(bytes).getUint16(at)));
    return bytes;
  });
  const outlines = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  parts.reduce((at, part, index) => {
    viewOf(loca).setUint32(index * 4, at);
    outlines.set(part, at);
    return at + part.byteLength;
  }, 0);
  viewOf(loca).setUint32(kept.length * 4, outlines.byteLength);
  const sourceMetrics = viewOf(tables.get('hmtx'));
  const longMetrics = viewOf(tables.get('hhea')).getUint16(34);
  const hmtx = new Uint8Array(kept.length * 4);
  kept.forEach((id, index) => {
    const long = Math.min(id, longMetrics - 1);
    viewOf(hmtx).setUint16(index * 4, sourceMetrics.getUint16(long * 4));
    viewOf(hmtx).setInt16(index * 4 + 2, id < longMetrics ? sourceMetrics.getInt16(id * 4 + 2) : sourceMetrics.getInt16(longMetrics * 4 + (id - longMetrics) * 2));
  });
  const head = tables.get('head').slice();
  viewOf(head).setUint32(8, 0);
  viewOf(head).setInt16(50, 1);
  const hhea = tables.get('hhea').slice();
  viewOf(hhea).setUint16(34, kept.length);
  const maxp = tables.get('maxp').slice();
  viewOf(maxp).setUint16(4, kept.length);
  const post = tables.get('post').slice(0, 32);
  viewOf(post).setUint32(0, 0x00030000);
  const out = new Map([...tables].filter(([tag]) => !['GDEF', 'GPOS', 'GSUB', 'DSIG'].includes(tag)));
  out.set('glyf', outlines).set('loca', loca).set('hmtx', hmtx).set('head', head).set('hhea', hhea).set('maxp', maxp).set('post', post)
    .set('cmap', characterMap(codes.map((code) => [code, newId.get(glyphId(tables, code))])));
  const tags = [...out.keys()].sort();
  const size = tags.reduce((sum, tag) => sum + ((out.get(tag).byteLength + 3) & ~3), 12 + tags.length * 16);
  const sfnt = new Uint8Array(size);
  const view = viewOf(sfnt);
  const power = 2 ** Math.floor(Math.log2(tags.length));
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tags.length);
  view.setUint16(6, power * 16);
  view.setUint16(8, Math.log2(power));
  view.setUint16(10, tags.length * 16 - power * 16);
  let at = 12 + tags.length * 16;
  tags.forEach((tag, i) => {
    const bytes = out.get(tag);
    sfnt.set(Array.from(tag, (c) => c.charCodeAt(0)), 12 + i * 16);
    view.setUint32(12 + i * 16 + 4, checksum(bytes));
    view.setUint32(12 + i * 16 + 8, at);
    view.setUint32(12 + i * 16 + 12, bytes.byteLength);
    sfnt.set(bytes, at);
    at += (bytes.byteLength + 3) & ~3;
  });
  const headAt = view.getUint32(12 + tags.indexOf('head') * 16 + 8);
  view.setUint32(headAt + 8, (0xb1b0afba - checksum(sfnt)) >>> 0);
  return sfnt;
}

/**
 * The HTML shell's Loading mark (`sources/boot/launchShellPlanet.web.ts`) as one plain script with its face inlined, for
 * `public/index.html` to run before the app's code. The same source producer serves development, web exports and Tauri.
 */
export async function buildLaunchShellPlanet({
  uiDirectory = uiDir,
  outputFile = resolve(
    uiDirectory,
    SOURCE_UI_ASSET_OUTPUT_PATHS.launchShellPlanet,
  ),
  retainLastGreen = false,
} = {}) {
  const fontPath = resolve(uiDirectory, launchPlanetFontPath);
  const built = await buildUiSourceAsset({
    outputs: [outputFile],
    retainLastGreen,
    build: async () => {
      const face = Buffer.from(
        subsetGlyphFace(
          new Uint8Array(await readFile(fontPath)),
          launchPlanetChars,
        ),
      ).toString('base64');
      const entry = resolve(
        uiDirectory,
        'sources/boot/launchShellPlanet.web.ts',
      );
      const result = await build({
        stdin: {
          contents: `import { startLaunchShellPlanet } from ${JSON.stringify(entry)};\nvoid startLaunchShellPlanet(${JSON.stringify(face)});\n`,
          resolveDir: uiDirectory,
          sourcefile: 'launch-planet-entry.js',
          loader: 'js',
        },
        metafile: true,
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: ['es2020'],
        minify: true,
        write: false,
      });
      const contents = result.outputFiles[0].text;
      const previous = await readFile(outputFile, 'utf8').catch((error) => {
        if (error?.code === 'ENOENT') return null;
        throw error;
      });
      if (previous !== contents) {
        await mkdir(dirname(outputFile), { recursive: true });
        await writeFile(outputFile, contents);
      }
      return {
        outputFile,
        bytes: result.outputFiles[0].contents.byteLength,
        inputPaths: [...readBuildInputPaths(result), fontPath],
      };
    },
  });
  return { outputFile, ...built };
}

/** `public/index.html`'s inline theme script: the element the generator owns. */
const launchThemeScript = /<script data-launch-shell-theme>[\s\S]*?<\/script>/;

/**
 * The HTML shell's theme (`sources/boot/launchShellTheme.web.ts`) as one inline script for `public/index.html`'s head,
 * so the first frame is in the app's theme before any request. It reads the theme owner's stored key and rule, so it
 * is built from them, never written by hand: `node tools/launch/buildLaunchShellPlanet.mjs` rewrites it in place.
 */
export async function buildLaunchShellTheme({ uiDirectory = uiDir } = {}) {
  const entry = resolve(uiDirectory, 'sources/boot/launchShellTheme.web.ts');
  const result = await build({
    stdin: {
      contents: `import { applyLaunchShellTheme } from ${JSON.stringify(entry)};\napplyLaunchShellTheme();\n`,
      resolveDir: uiDirectory,
      sourcefile: 'launch-theme-entry.js',
      loader: 'js',
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['es2020'],
    minify: true,
    write: false,
  });
  return `<script data-launch-shell-theme>${result.outputFiles[0].text.trim()}</script>`;
}

/** Rewrites `indexFile`'s theme script from its source; returns whether it changed. */
export async function writeLaunchShellTheme({ uiDirectory = uiDir, indexFile = resolve(uiDirectory, 'public/index.html') } = {}) {
  const page = await readFile(indexFile, 'utf8');
  if (!launchThemeScript.test(page)) throw new Error(`${indexFile} has no <script data-launch-shell-theme> to fill`);
  const next = page.replace(launchThemeScript, await buildLaunchShellTheme({ uiDirectory }));
  if (next === page) return false;
  await writeFile(indexFile, next);
  return true;
}

/** The theme script `indexFile` carries now. */
export async function readLaunchShellTheme({ uiDirectory = uiDir, indexFile = resolve(uiDirectory, 'public/index.html') } = {}) {
  return launchThemeScript.exec(await readFile(indexFile, 'utf8'))?.[0] ?? null;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await buildLaunchShellPlanet();
  await writeLaunchShellTheme();
}
