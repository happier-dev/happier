// @happier-test-preparation source
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile, chmod, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ensureDevExpoServer } from './expo_dev.mjs';
import { getExpoStatePaths, writePidState } from '../expo/expo.mjs';
import { readStackRuntimeStateFile } from '../stack/runtime_state.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('native Expo startup refuses a served bundle rejected by the pinned Hermes compiler', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'hstack-expo-hermes-'));
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode == null && child.signalCode == null) killProcessTreeByPid(child.pid);
      await child.completion;
    }
    await rm(tmp, { recursive: true, force: true });
  });
  const uiDir = join(tmp, 'ui');
  await mkdir(join(uiDir, 'node_modules', '.bin'), { recursive: true });
  await writeFile(join(uiDir, 'package.json'), '{}');
  const uiRequire = createRequire(new URL('../../../../ui/package.json', import.meta.url));
  const reactNative = uiRequire.resolve('react-native/package.json');
  await symlink(join(reactNative, '..'), join(uiDir, 'node_modules', 'react-native'),
    process.platform === 'win32' ? 'junction' : 'dir');
  const source = 'async function load(codecURI) { return await import(/* webpackIgnore: true */ codecURI); }';
  const serveMetro = (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const platform = url.searchParams.get('platform') || req.headers['expo-platform'];
    if (url.pathname === '/status') return res.end('packager-status:running');
    if (url.pathname === '/') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ launchAsset: { url: `http://${req.headers.host}/index.bundle?platform=${platform}` } }));
    }
    if (url.pathname === '/index.map') return res.end(JSON.stringify({
      version: 3, sources: ['node_modules/@zip.js/zip.js/index-native.cjs'],
      sourcesContent: [source], names: [], mappings: 'AAAA',
    }));
    if (url.pathname === '/index.bundle') return res.end(source);
    res.statusCode = 404;
    return res.end();
  };
  const expoBin = join(uiDir, 'node_modules', '.bin', 'expo');
  await writeFile(expoBin, [
    '#!/usr/bin/env node',
    `const source = ${JSON.stringify(source)};`,
    `require('node:http').createServer(${serveMetro}).listen(Number(process.argv[process.argv.indexOf('--port') + 1]), '127.0.0.1');`,
  ].join('\n'), { mode: 0o755 });
  await assert.rejects(() => ensureDevExpoServer({
    startMobile: true, uiDir, autostart: { baseDir: tmp }, baseEnv: {
      ...process.env, HAPPIER_STACK_SKIP_REFRESH_DEPS: '1', HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
      HAPPIER_STACK_EXPO_DEV_PORT: '', HAPPIER_STACK_EXPO_TAILSCALE: '0',
    }, children, quiet: true, workspacePrepared: true,
  }), error => {
    assert.equal(error.code, 'EHERMESBUNDLE', error.stack);
    assert.equal(error.line, 1);
    assert.ok(error.column > 1);
    assert.equal(error.modulePath, 'node_modules/@zip.js/zip.js/index-native.cjs');
    return true;
  });
});

function killProcessTreeByPid(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 1) return;
  try {
    process.kill(-n, 'SIGKILL');
  } catch {
    try {
      process.kill(n, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

test('ensureDevExpoServer in stack mode starts managed Expo instead of adopting port-fallback state', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'hstack-expo-runtime-meta-'));
  const uiDir = join(tmp, 'ui');
  const projectDir = uiDir;
  const runtimeStatePath = join(tmp, 'stack.runtime.json');
  const envPath = join(tmp, 'stack.env');
  const children = [];
  const metro = http.createServer((req, res) => {
    if (req.url === '/status') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('packager-status:running');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });

  try {
    await mkdir(join(uiDir, 'node_modules', '.bin'), { recursive: true });
    await mkdir(join(uiDir, 'node_modules'), { recursive: true });
    await writeFile(join(uiDir, 'package.json'), JSON.stringify({ name: 'fake-ui', private: true }) + '\n', 'utf-8');
    const expoBin = join(uiDir, 'node_modules', '.bin', 'expo');
    await writeFile(
      expoBin,
      [
        '#!/usr/bin/env node',
        "setInterval(() => {}, 1000);",
      ].join('\n') + '\n',
      'utf-8'
    );
    await chmod(expoBin, 0o755);

    await listen(metro);
    const addr = metro.address();
    assert.ok(addr && typeof addr === 'object' && typeof addr.port === 'number');
    const metroPort = addr.port;

    const paths = getExpoStatePaths({
      baseDir: tmp,
      kind: 'expo-dev',
      projectDir,
      stateFileName: 'expo.state.json',
    });
    await writePidState(paths.statePath, {
      pid: 999999, // intentionally stale
      port: metroPort,
      uiDir,
      projectDir,
      startedAt: new Date().toISOString(),
      webEnabled: true,
      devClientEnabled: false,
      host: 'lan',
      apiServerUrl: 'http://127.0.0.1:3009',
    });

    const result = await ensureDevExpoServer({
      startUi: true,
      startMobile: false,
      uiDir,
      expoProjectDir: projectDir,
      autostart: { baseDir: tmp },
      baseEnv: {
        ...process.env,
        HAPPIER_STACK_EXPO_DEV_PORT: '',
        HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY: 'ephemeral',
        HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
        HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
      },
      apiServerUrl: 'http://127.0.0.1:3009',
      restart: false,
      stackMode: true,
      runtimeStatePath,
      stackName: 'qa-agent-4',
      envPath,
      children,
      quiet: true,
    });

    assert.equal(result.ok, true);
    assert.equal(result.skipped, false);
    assert.equal(Number.isFinite(Number(result.pid)) && Number(result.pid) > 1, true);
    assert.notEqual(result.port, metroPort);

    const runtime = await readStackRuntimeStateFile(runtimeStatePath);
    assert.ok(runtime && typeof runtime === 'object');
    assert.equal(Number.isFinite(Number(runtime?.processes?.expoPid)) && Number(runtime?.processes?.expoPid) > 1, true);
    assert.equal(runtime?.expo?.webPort, result.port);
    assert.notEqual(runtime?.expo?.webPort, metroPort);
  } finally {
    for (const child of children) {
      killProcessTreeByPid(child?.pid);
    }
    await close(metro).catch(() => {});
    await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('ensureDevExpoServer rejects an initial spawn without a finite pid before publishing runtime state', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'hstack-expo-invalid-initial-pid-'));
  t.after(() => rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const uiDir = join(tmp, 'ui');
  const runtimeStatePath = join(tmp, 'stack.runtime.json');
  await mkdir(join(uiDir, 'node_modules'), { recursive: true });
  await writeFile(join(uiDir, 'package.json'), JSON.stringify({ name: 'fake-ui', private: true }) + '\n', 'utf-8');

  await assert.rejects(
    () => ensureDevExpoServer({
      startUi: true,
      startMobile: false,
      uiDir,
      expoProjectDir: uiDir,
      autostart: { baseDir: tmp },
      baseEnv: {
        ...process.env,
        HAPPIER_STACK_EXPO_RESTART_MAX_ATTEMPTS: '0',
        HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
        HAPPIER_STACK_EXPO_DEV_PORT: '',
        HAPPIER_STACK_EXPO_DEV_PORT_STRATEGY: 'ephemeral',
      },
      apiServerUrl: 'http://127.0.0.1:3009',
      restart: false,
      stackMode: true,
      runtimeStatePath,
      stackName: 'invalid-initial-pid',
      envPath: join(tmp, 'stack.env'),
      children: [],
      quiet: true,
    }),
    { code: 'ENOENT' },
  );

  const runtime = await readStackRuntimeStateFile(runtimeStatePath);
  assert.equal(runtime?.processes?.expoPid ?? null, null);
});
