// @happier-test-preparation source
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { precompressUiWebAssets } from './precompress_ui_web_assets.mjs';

test('source exports use fast sidecars while release builds retain maximum compression', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'precompress-source-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'chunk.js');
  const bytes = Buffer.from(Array.from({ length: 800 }, (_, n) => `export const item${n} = "chunk-${n % 73}";`).join('\n'));
  await writeFile(file, bytes);
  for (const [options, quality, level] of [[{ sourceBuild: true }, 6, 6], [{}, 11, 9]]) {
    await precompressUiWebAssets({ dir, ...options });
    assert.deepEqual(await readFile(file + '.br'), brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: quality },
    }));
    assert.deepEqual(await readFile(file + '.gz'), gzipSync(bytes, { level }));
  }
});

// Plugin UI entries ship as Metro `.bundle` files beside the app's `.js` chunks;
// the UI server only sends Content-Encoding when a sidecar exists.
test('plugin UI .bundle entries get the same brotli and gzip sidecars as JS chunks', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'precompress-bundle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pluginDir = join(
    dir,
    'assets',
    'artifacts',
    'plugin',
    'react-native',
    'panel',
  );
  await mkdir(pluginDir, { recursive: true });
  const source = `__d(function(){${'var plugin = "repeated plugin source";'.repeat(400)}});\n`;
  const bundle = join(pluginDir, 'entry.cjs.0123456789abcdef.bundle');
  const chunk = join(dir, 'app.js');
  await writeFile(bundle, source);
  await writeFile(chunk, source);

  const result = await precompressUiWebAssets({ dir });

  assert.equal(result.scannedFiles, 2);
  for (const file of [chunk, bundle]) {
    assert.ok(existsSync(`${file}.br`), `${file}.br`);
    assert.ok(existsSync(`${file}.gz`), `${file}.gz`);
  }
});

// Exported web fonts (Expo copies TrueType/OpenType assets verbatim) compress
// well and were the largest remaining uncompressed transfer on cold Home.
test('TrueType and OpenType fonts get brotli and gzip sidecars', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'precompress-fonts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fontDir = join(dir, 'assets', 'node_modules', 'fonts');
  await mkdir(fontDir, { recursive: true });
  const glyphs = 'glyf loca hmtx repeated outline table '.repeat(400);
  const fonts = [join(fontDir, 'Inter.0123abcd.ttf'), join(fontDir, 'Mono.4567ef01.otf')];
  for (const font of fonts) await writeFile(font, glyphs);

  await precompressUiWebAssets({ dir });

  for (const font of fonts) {
    assert.ok(existsSync(`${font}.br`), `${font}.br`);
    assert.ok(existsSync(`${font}.gz`), `${font}.gz`);
  }
});
