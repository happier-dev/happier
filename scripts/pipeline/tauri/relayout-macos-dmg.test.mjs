import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { pickBundledDmg } from './relayout-macos-dmg.mjs';

test('pickBundledDmg picks the DMG under release/bundle', () => {
  const files = [
    '/r/apps/ui/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Happier.app.tar.gz',
    '/r/apps/ui/src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/Happier_0.2.12_aarch64.dmg',
    '/r/apps/ui/src-tauri/target/debug/other.dmg',
  ];
  assert.equal(pickBundledDmg(files), files[1]);
  assert.equal(pickBundledDmg([]), null);
});

// Exercise the real CLI and subprocess boundary; the stand-ins model macOS tools
// and codesign's recorded stderr without needing a signing identity or mounted disk.
for (const scenario of [
  { name: 'retries the observed missing timestamp once and verifies the signed DMG', error: 'A timestamp was expected but was not found.', failures: 1, signs: 2, verified: true },
  { name: 'stops after the one retry when the timestamp remains missing', error: 'A timestamp was expected but was not found.', failures: 2, signs: 2, verified: false },
  { name: 'does not retry a signing identity error', error: 'The specified item could not be found in the keychain.', failures: 1, signs: 1, verified: false },
  { name: 'does not broaden the DMG retry to other timestamp errors', error: 'The timestamp service is not available.', failures: 1, signs: 1, verified: false },
]) {
  test(`relayout ${scenario.name}`, (t) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'happier-relayout-signing-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    // Load the real scripts from an isolated control checkout without dependencies.
    const control = path.join(root, 'control');
    for (const relativePath of [
      'scripts/pipeline/tauri/relayout-macos-dmg.mjs',
      'scripts/pipeline/release/notarize-standalone-binary.mjs',
      'packages/cli-common/cliDistBuildManifest.cjs',
    ]) {
      const destination = path.join(control, relativePath);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(new URL(`../../../${relativePath}`, import.meta.url), destination);
    }
    const uiDir = path.join(root, 'ui');
    const target = scenario.verified ? 'x86_64-apple-darwin' : '';
    const globalBundle = path.join(uiDir, 'src-tauri', 'target', 'release', 'bundle', 'dmg');
    const bundle = target ? path.join(uiDir, 'src-tauri', 'target', target, 'release', 'bundle', 'dmg') : globalBundle;
    if (target) {
      fs.mkdirSync(globalBundle, { recursive: true });
      fs.writeFileSync(path.join(globalBundle, 'Happier.dmg'), 'other target');
    }
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bundle, { recursive: true });
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bundle, 'Happier.dmg'), 'disk');
    fs.writeFileSync(path.join(uiDir, 'src-tauri', 'tauri.conf.json'), JSON.stringify({
      bundle: { macOS: { dmg: { windowSize: { width: 623, height: 602 }, appPosition: { x: 169, y: 305 }, applicationFolderPosition: { x: 451, y: 305 } } } },
    }));
    const callsPath = path.join(root, 'calls.jsonl');
    const toolPath = path.join(bin, 'tool');
    fs.writeFileSync(toolPath, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const tool = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const callsPath = ${JSON.stringify(callsPath)};
const calls = fs.existsSync(callsPath) ? fs.readFileSync(callsPath, 'utf8').trim().split('\\n').map(JSON.parse) : [];
fs.appendFileSync(callsPath, JSON.stringify({ tool, args }) + '\\n');
if (['osascript', 'defaults', 'killall'].includes(tool)) {
  console.error('GUI process is forbidden in DMG finalization: ' + tool);
  process.exit(1);
}
if (tool === 'hdiutil' && args[0] === 'attach' && (!args.includes('-nobrowse') || !args.includes('-noautoopen'))) {
  console.error('Disk image mount must suppress Finder');
  process.exit(1);
}
if (tool === 'hdiutil' && args[0] === 'convert') fs.writeFileSync(args[args.indexOf('-o') + 1], 'converted');
if (tool === 'codesign' && args.includes('--sign') && calls.filter(c => c.tool === 'codesign' && c.args.includes('--sign')).length < ${scenario.failures}) {
  console.error(args.at(-1) + ': ' + ${JSON.stringify(scenario.error)});
  process.exit(1);
}
`);
    fs.chmodSync(toolPath, 0o755);
    for (const command of ['hdiutil', 'python3', 'osascript', 'defaults', 'killall', 'codesign']) fs.symlinkSync(toolPath, path.join(bin, command));
    const bootstrap = path.join(root, 'macos-boundary.mjs');
    fs.writeFileSync(bootstrap, "Object.defineProperty(process, 'platform', { value: 'darwin' });");
    const result = spawnSync(process.execPath, ['--import', bootstrap, path.join(control, 'scripts/pipeline/tauri/relayout-macos-dmg.mjs'), '--ui-dir', uiDir,
      ...(target ? ['--tauri-target', target] : []),
    ], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, APPLE_SIGNING_IDENTITY: 'Developer ID Application: Fixture' },
    });
    assert.doesNotMatch(result.stderr, /GUI process is forbidden|Disk image mount must suppress Finder/);
    assert.equal(result.status === 0, scenario.verified, result.stderr);
    if (target) {
      assert.equal(fs.readFileSync(path.join(globalBundle, 'Happier.dmg'), 'utf8'), 'other target');
      assert.equal(fs.readFileSync(path.join(bundle, 'Happier.dmg'), 'utf8'), 'converted');
    }
    const calls = fs.readFileSync(callsPath, 'utf8').trim().split('\n').map(JSON.parse);
    const signs = calls.filter((call) => call.tool === 'codesign' && call.args.includes('--sign'));
    assert.equal(signs.length, scenario.signs, result.stderr);
    assert.equal(calls.some((call) => call.tool === 'codesign' && call.args.includes('--verify')), scenario.verified, result.stderr);
    assert.equal((result.stderr.match(/retrying codesign/g) ?? []).length, scenario.signs - 1, result.stderr);
    if (!scenario.verified) assert.ok(result.stderr.includes(scenario.error), result.stderr);
  });
}
