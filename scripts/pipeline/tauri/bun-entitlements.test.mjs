import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('every desktop channel keeps Bun JIT and grants audio input when signing the app', () => {
  const tauriDir = new URL('../../../apps/ui/src-tauri/', import.meta.url);
  const baseConfig = JSON.parse(readFileSync(new URL('tauri.conf.json', tauriDir), 'utf8'));
  const standalone = readFileSync(new URL('../release/bun-standalone.entitlements.plist', import.meta.url), 'utf8');
  assert.match(standalone, /<key>com\.apple\.security\.cs\.allow-jit<\/key>\s*<true\s*\/>/u);
  // Tauri re-signs every externalBin with this policy, including when CI
  // bundles an already-built unsigned candidate.
  for (const channel of ['tauri.conf.json', 'tauri.preview.conf.json', 'tauri.publicdev.conf.json']) {
    const override = JSON.parse(readFileSync(new URL(channel, tauriDir), 'utf8'));
    const bundle = { ...baseConfig.bundle, ...override.bundle };
    const macOS = { ...baseConfig.bundle.macOS, ...override.bundle?.macOS };
    assert.ok(bundle.externalBin.includes('binaries/hsetup'), channel);
    assert.equal(typeof macOS.entitlements, 'string', channel);
    assert.equal(macOS.hardenedRuntime, true, channel);
    const desktop = readFileSync(new URL(macOS.entitlements, tauriDir), 'utf8');
    assert.match(desktop, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\s*\/>/u, channel);
    assert.match(desktop, /<key>com\.apple\.security\.cs\.allow-jit<\/key>\s*<true\s*\/>/u, channel);
    assert.doesNotMatch(desktop, /allow-unsigned-executable-memory|disable-library-validation/u, channel);
  }
  assert.doesNotMatch(standalone, /com\.apple\.security\.device\.audio-input/u);
});

test('the macOS desktop bundle declares why Voice needs the microphone', () => {
  const info = readFileSync(new URL('../../../apps/ui/src-tauri/Info.plist', import.meta.url), 'utf8');
  assert.match(info, /<key>NSMicrophoneUsageDescription<\/key>\s*<string>\s*\S[^<]+<\/string>/u);
  assert.match(info, /<key>NSSpeechRecognitionUsageDescription<\/key>\s*<string>\s*\S[^<]+<\/string>/u);
});

test('bundle-only signing consumes the same entitlements prepared during a normal desktop build', async (t) => {
  const { prepareTauriEntitlements } = await import('../../../apps/ui/scripts/prepareTauriEntitlements.mjs');
  const scratch = await mkdtemp(join(tmpdir(), 'happier-tauri-entitlements-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const outputPath = join(scratch, 'Entitlements.plist');
  await prepareTauriEntitlements({ outputPath });
  const committed = new URL('../../../apps/ui/src-tauri/Entitlements.plist', import.meta.url);
  assert.equal(await readFile(outputPath, 'utf8'), await readFile(committed, 'utf8'));
});
