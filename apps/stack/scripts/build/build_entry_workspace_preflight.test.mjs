import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withWorkspaceBundleLock } from '@happier-dev/cli-common/workspaceBundleLock';

import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { spawnTestProcess } from '../testkit/core/spawn_test_process.mjs';
import { compiledWebVadFixture, prepareWebVadDependencyFixture } from '../testkit/core/web_vad_dependency_fixture.mjs';
import { sanitizeStackTestRunnerEnv } from '../utils/test/test_env.mjs';

const buildDir = dirname(fileURLToPath(import.meta.url));
const stackDir = resolve(buildDir, '..', '..');
const buildScriptPath = resolve(stackDir, 'scripts', 'build.mjs');

test('legacy Stack web build publishes the browser Voice detector with the Expo output', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-legacy-web-voice-' });
  const repoDir = fixture.path('repo');
  const uiDir = fixture.path('repo', 'apps', 'ui');
  const output = fixture.path('served-ui');
  const detectorDirectory = prepareWebVadDependencyFixture(uiDir);
  const modules = resolve(uiDir, 'node_modules');
  mkdirSync(resolve(modules, '.bin'), { recursive: true });
  const expoFixture = resolve(modules, 'fixture-expo.cjs');
  writeFileSync(expoFixture, `const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args.slice(0, 3).join(' ') !== 'export --platform web') throw new Error('Expected web export');
    fs.writeFileSync(require('node:path').join(args[args.indexOf('--output-dir') + 1], 'index.html'), '<html>web</html>');`);
  const expoBin = process.platform === 'win32' ? 'expo.cmd' : 'expo';
  writeFileSync(resolve(modules, '.bin', expoBin), process.platform === 'win32'
    ? `@"${process.execPath}" "${expoFixture}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${expoFixture}" "$@"\n`, { mode: 0o755 });
  const child = spawnTestProcess(process.execPath, [buildScriptPath, '--no-tauri', '--json'], {
    cwd: repoDir,
    env: { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir }),
      HAPPIER_STACK_UI_BUILD_DIR: output, HAPPIER_STACK_UPDATE_CHECK: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  child.stdout.on('data', chunk => { diagnostics += String(chunk); });
  child.stderr.on('data', chunk => { diagnostics += String(chunk); });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, diagnostics);
  assert.ok(existsSync(resolve(output, 'index.html')));
  assert.equal(readFileSync(resolve(output, detectorDirectory, 'voice-vad.mjs'), 'utf8'), compiledWebVadFixture);
});

test('direct Stack artifact entry reaches worker placement before publication and reports missing source', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-build-entry-owner-', registerCleanup: false });
  const lockPath = fixture.path('stacks', 'repo-producer', 'runtime', 'publication.lock');
  mkdirSync(dirname(lockPath), { recursive: true });
  let release;
  let admitted;
  const admission = new Promise(resolve => { admitted = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const holder = withWorkspaceBundleLock(async () => { admitted(); await gate; }, { lockPath });
  await admission;

  // Finite construction is admitted before the short publication transaction.
  // An unrelated publication owner must not block source/worker inspection.
  const child = spawnTestProcess(process.execPath, [buildScriptPath, '--daemon', '--json'], {
    cwd: stackDir,
    env: {
      ...sanitizeStackTestRunnerEnv(process.env, {
        isolatedStackRoot: fixture.root,
        repoDir: fixture.path('missing-source'),
      }),
      HAPPIER_STACK_STACK: 'entry-owner',
      HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-producer',
      HAPPIER_STACK_UPDATE_CHECK: '0',
      HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS: '0',
      // Not inside a run: there the build starts in its own process.
      HSTACK_RUNNING: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => {
    stderr += String(chunk);
  });
  const completion = once(child, 'exit').then(([code]) => ({ code, stdout, stderr }));
  t.after(async () => {
    release();
    await holder;
    await completion;
    await fixture.cleanup();
  });

  const result = await completion;
  assert.notEqual(result.code, 0, 'missing worker source must fail before entering publication');
  assert.equal(result.stdout, '', 'failed publication must not emit a successful JSON result');
  assert.match(result.stderr, /missing-source[\\/]apps[\\/]stack[\\/]bin[\\/]hstack-exec/);
  assert.match(result.stderr, /ENOENT/);
});
