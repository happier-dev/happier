import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('the candidate builder compiles hsetup for the requested bundle target before invoking Tauri', { skip: process.platform === 'win32' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-sidecar-target-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const uiDir = path.join(root, 'ui');
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(uiDir);
  fs.mkdirSync(binDir);
  const capture = path.join(root, 'target.json');
  // Pnpm and rustup are external process boundaries. Run the real pipeline and
  // sidecar target resolver without compiling a frontend or downloading a toolchain.
  fs.writeFileSync(path.join(binDir, 'rustup'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, 'pnpm'), `#!${process.execPath}
import fs from 'node:fs';
if (process.argv.includes('--version')) { console.log('12.14.0'); }
else if (process.argv.includes('tauri:prepare:build') || process.argv.includes('tauri:prepare:sidecar')) {
  const { resolveBunTargetForTauriBuildEnv } = await import(process.env.SIDECAR_RESOLVER);
  fs.writeFileSync(process.env.TARGET_CAPTURE, JSON.stringify({
    triple: process.env.TAURI_ENV_TARGET_TRIPLE,
    bunTarget: resolveBunTargetForTauriBuildEnv(process.env),
  }));
}
fs.appendFileSync(process.env.COMMAND_CAPTURE, JSON.stringify(process.argv.slice(2)) + '\\n');
`, { mode: 0o755 });
  const script = new URL('./build-updater-artifacts.mjs', import.meta.url).pathname;
  const commands = path.join(root, 'commands.jsonl');
  const build = (triple, ...args) => {
    fs.writeFileSync(commands, '');
    execFileSync(process.execPath, [script, '--environment', 'preview', '--build-version', '0.2.12-preview.1',
      ...(triple ? ['--tauri-target', triple] : []), '--ui-dir', uiDir, ...args], {
      cwd: root,
      env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
        npm_execpath: path.join(binDir, 'pnpm'),
        TAURI_ENV_TARGET_TRIPLE: 'aarch64-apple-darwin', TARGET: 'aarch64-apple-darwin',
        HAPPIER_TAURI_LINUX_HSETUP_LDD_PREFLIGHT: '0', RUNNER_TEMP: root,
        SIDECAR_RESOLVER: new URL('../../../apps/ui/scripts/prepareTauriSidecar.mjs', import.meta.url).href,
        TARGET_CAPTURE: capture, COMMAND_CAPTURE: commands },
      stdio: 'pipe',
    });
    return fs.readFileSync(commands, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  };

  const webCommands = build(null, '--web-only');
  assert.deepEqual(webCommands.map(args => args[2]), ['tauri:prepare:web']);

  const defaultCommands = build('x86_64-unknown-linux-gnu', '--no-bundle');
  assert.deepEqual(defaultCommands.map(args => args[2]), ['tauri:prepare:build', 'build']);
  assert.throws(() => build('x86_64-unknown-linux-gnu', '--no-bundle', '--prepared-web'),
    /Prepared desktop web export is missing.*index\.html/);
  assert.equal(fs.readFileSync(commands, 'utf8'), '');

  const webEntry = path.join(uiDir, 'dist', 'index.html');
  fs.mkdirSync(path.dirname(webEntry));
  fs.writeFileSync(webEntry, '<!doctype html><title>Prepared desktop export</title>');
  for (const [triple, bunTarget] of [
    ['x86_64-apple-darwin', 'bun-darwin-x64'],
    ['aarch64-apple-darwin', 'bun-darwin-arm64'],
    ['x86_64-pc-windows-msvc', 'bun-windows-x64'],
    ['x86_64-unknown-linux-gnu', 'bun-linux-x64-baseline'],
  ]) {
    const nativeCommands = build(triple, '--no-bundle', '--prepared-web');
    assert.deepEqual(nativeCommands.map(args => args[2]),
      ['iroh:generate-release-evidence', 'tauri:prepare:sidecar', 'build']);
    assert.ok(nativeCommands[1].includes('--borrowed-ui'));
    assert.deepEqual(JSON.parse(fs.readFileSync(capture, 'utf8')), { triple, bunTarget });
    assert.equal(fs.readFileSync(webEntry, 'utf8'), '<!doctype html><title>Prepared desktop export</title>');
  }
});

test('desktop preparation and Tauri compilation can outlive the former 30-minute subprocess cutoff', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-build-deadline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const harness = path.join(root, 'process-boundary.mjs');
  fs.writeFileSync(harness, `
    import childProcess from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    Object.defineProperty(process, 'platform', { value: 'linux' });
    childProcess.execFileSync = (command, args, { timeout }) => {
      const job = args.includes('tauri:prepare:build') ? 'prepare'
        : args.includes('tauri') && args.includes('--no-bundle') ? 'compile' : null;
      if (!job) throw new Error('Unexpected subprocess: ' + command);
      // Model a successful 31-minute subprocess without making CI wait 31 minutes.
      if (timeout > 0 && timeout < 31 * 60_000) {
        throw Object.assign(new Error(job + ' exceeded subprocess deadline'), { code: 'ETIMEDOUT' });
      }
      console.log('completed:' + job);
    };
    syncBuiltinESMExports();
  `);
  const output = execFileSync(process.execPath, ['--import', harness,
    fileURLToPath(new URL('./build-updater-artifacts.mjs', import.meta.url)),
    '--environment', 'production', '--ui-dir', root, '--no-bundle',
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, RUNNER_TEMP: root, HAPPIER_TAURI_LINUX_HSETUP_LDD_PREFLIGHT: '0' },
  });
  assert.match(output, /completed:prepare\s+completed:compile/);
});
