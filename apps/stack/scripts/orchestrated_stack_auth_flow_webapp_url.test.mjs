// @happier-test-preparation source-condition
import test from 'node:test';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeRuntimeSnapshotLayout } from './testkit/core/runtime_snapshot_layout.mjs';

function runNode(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += String(d)));
    proc.stderr.on('data', (d) => (stderr += String(d)));
    proc.on('error', reject);
    proc.on('exit', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), signal, stdout, stderr }));
  });
}

function toDataUrl(source) {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

test('startDaemonPostAuth passes webapp URL to daemon env (never internal API URL)', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = dirname(scriptsDir);

  const tmp = await mkdtemp(join(tmpdir(), 'hstack-auth-flow-webapp-url-'));
  try {
    const stackName = 'main';
    const storageDir = join(tmp, 'storage');
    const stackDir = join(storageDir, stackName);
    const envPath = join(stackDir, 'env');
    const markerPath = join(tmp, 'daemon-input.json');

    await mkdir(stackDir, { recursive: true });
    await writeFile(
      envPath,
      ['HAPPIER_STACK_STACK=main', 'HAPPIER_STACK_SERVER_PORT=4102', 'HAPPIER_WEBAPP_URL=http://localhost:3010', ''].join('\n'),
      'utf-8'
    );
    await writeFile(
      join(stackDir, 'stack.runtime.json'),
      JSON.stringify({ version: 1, stackName, ownerPid: process.pid, ports: { server: 4102 } }, null, 2),
      'utf-8'
    );

    const loaderPath = join(tmp, 'loader.mjs');
    const registerPath = join(tmp, 'register-loader.mjs');
    const runnerPath = join(tmp, 'runner.mjs');

    const stubBySpecifier = {
      '../../daemon.mjs': toDataUrl(`
import { writeFileSync } from 'node:fs';
export async function startLocalDaemonWithAuth(input) {
  const marker = process.env.HSTACK_AUTH_FLOW_DAEMON_MARKER;
  if (marker) writeFileSync(marker, JSON.stringify(input), 'utf-8');
}
export function checkDaemonState() {
  return { status: 'running', pid: 12345 };
}
export async function checkDaemonStatePingAware() {
  return { status: 'running', pid: 12345 };
}
`),
    };

    await writeFile(
      loaderPath,
      `
const stubBySpecifier = ${JSON.stringify(stubBySpecifier)};
export async function resolve(specifier, context, defaultResolve) {
  const stub = stubBySpecifier[specifier];
  if (stub) return { url: stub, shortCircuit: true };
  return defaultResolve(specifier, context, defaultResolve);
}
`,
      'utf-8'
    );
    await writeFile(
      registerPath,
      `import { register } from 'node:module';
register(${JSON.stringify(pathToFileURL(loaderPath).href)}, import.meta.url);
`,
      'utf-8'
    );

    await writeFile(
      runnerPath,
      `
import { startDaemonPostAuth } from ${JSON.stringify(pathToFileURL(join(scriptsDir, 'utils', 'auth', 'orchestrated_stack_auth_flow.mjs')).href)};
await startDaemonPostAuth({
  rootDir: ${JSON.stringify(rootDir)},
  stackName: 'main',
  env: process.env,
  forceRestart: true,
});
`,
      'utf-8'
    );

    const env = {
      ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: tmp }),
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_STACK_SERVER_PORT: '4102',
      HSTACK_AUTH_FLOW_DAEMON_MARKER: markerPath,
    };

    const res = await runNode(['--import', registerPath, runnerPath], { cwd: rootDir, env });
    assert.equal(res.code, 0, `expected exit 0, got ${res.code}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

    const markerRaw = await readFile(markerPath, 'utf-8');
    const marker = JSON.parse(markerRaw);
    assert.equal(marker.internalServerUrl, 'http://127.0.0.1:4102');
    assert.equal(marker.publicServerUrl, 'http://localhost:3010');
    assert.notEqual(marker.publicServerUrl, marker.internalServerUrl);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('startDaemonPostAuth delegates to a trusted live lifecycle owner without creating a daemon', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = dirname(scriptsDir);
  const tmp = await mkdtemp(join(tmpdir(), 'hstack-auth-flow-live-owner-'));
  try {
    const stackName = 'main';
    const storageDir = join(tmp, 'storage');
    const stackDir = join(storageDir, stackName);
    const envPath = join(stackDir, 'env');
    const markerPath = join(tmp, 'daemon-created.marker');
    const runtimeStatePath = join(stackDir, 'stack.runtime.json');
    await mkdir(stackDir, { recursive: true });
    await writeFile(envPath, 'HAPPIER_STACK_STACK=main\n', 'utf-8');

    const loaderPath = join(tmp, 'loader.mjs');
    const registerPath = join(tmp, 'register-loader.mjs');
    const runnerPath = join(tmp, 'runner.mjs');
    const stubBySpecifier = {
      '../../daemon.mjs': toDataUrl(`
import { writeFileSync } from 'node:fs';
export async function startLocalDaemonWithAuth() { writeFileSync(${JSON.stringify(markerPath)}, 'created'); }
export async function checkDaemonStatePingAware() { return { status: 'stopped' }; }
`),
    };
    await writeFile(loaderPath, `
const stubBySpecifier = ${JSON.stringify(stubBySpecifier)};
export async function resolve(specifier, context, defaultResolve) {
  const stub = stubBySpecifier[specifier];
  if (stub) return { url: stub, shortCircuit: true };
  return defaultResolve(specifier, context, defaultResolve);
}
`, 'utf-8');
    await writeFile(registerPath, `import { register } from 'node:module'; register(${JSON.stringify(pathToFileURL(loaderPath).href)}, import.meta.url);\n`, 'utf-8');
    await writeFile(runnerPath, `
import { writeFile } from 'node:fs/promises';
import { startDaemonPostAuth } from ${JSON.stringify(pathToFileURL(join(scriptsDir, 'utils', 'auth', 'orchestrated_stack_auth_flow.mjs')).href)};
await writeFile(${JSON.stringify(runtimeStatePath)}, JSON.stringify({
  version: 1,
  stackName: 'main',
  script: 'dev.mjs',
  ownerPid: process.pid,
  ports: { server: 4102 },
}), 'utf-8');
const result = await startDaemonPostAuth({ rootDir: ${JSON.stringify(rootDir)}, stackName: 'main', env: process.env });
process.stdout.write(JSON.stringify(result));
`, 'utf-8');

    const res = await runNode(['--import', registerPath, runnerPath], {
      cwd: rootDir,
      env: {
        ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: tmp }),
        HAPPIER_STACK_STORAGE_DIR: storageDir,
        HAPPIER_STACK_STACK: stackName,
        HAPPIER_STACK_ENV_FILE: envPath,
        HAPPIER_STACK_CLI_HOME_DIR: join(stackDir, 'cli'),
        HAPPIER_STACK_SERVER_PORT: '4102',
      },
    });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).status, 'delegated_to_lifecycle_owner');
    await assert.rejects(() => readFile(markerPath, 'utf-8'), /ENOENT/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('startDaemonPostAuth uses the active runtime snapshot cli when runtime mode selects a snapshot', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = dirname(scriptsDir);

  const tmp = await mkdtemp(join(tmpdir(), 'hstack-auth-flow-runtime-cli-'));
  try {
    const stackName = 'dev-built';
    const storageDir = join(tmp, 'storage');
    const stackDir = join(storageDir, stackName);
    const envPath = join(stackDir, 'env');
    const markerPath = join(tmp, 'daemon-input.json');

    await mkdir(stackDir, { recursive: true });
    await writeFile(
      envPath,
      ['HAPPIER_STACK_STACK=dev-built', 'HAPPIER_STACK_RUNTIME_MODE=prefer', 'HAPPIER_STACK_SERVER_PORT=4102', ''].join('\n'),
      'utf-8'
    );
    await writeFile(
      join(stackDir, 'stack.runtime.json'),
      JSON.stringify({ version: 1, stackName, ownerPid: process.pid, ports: { server: 4102 } }, null, 2),
      'utf-8'
    );
    const { snapshotDir } = await writeRuntimeSnapshotLayout({
      stackDir,
      snapshotId: 'snap-auth',
      sourceFingerprint: 'src-auth',
      web: {
        content: '<!doctype html><html><body>runtime ui</body></html>\n',
        artifactFingerprint: 'web-auth',
      },
      server: {
        content: '#!/bin/sh\nexit 0\n',
        artifactFingerprint: 'srv-auth',
      },
      daemon: {
        content: '#!/bin/sh\nexit 0\n',
        artifactFingerprint: 'cli-auth',
        nodeEntrypoint: 'cli/package-dist/index.mjs',
        nodeContent: 'export {};\n',
      },
    });

    const loaderPath = join(tmp, 'loader.mjs');
    const registerPath = join(tmp, 'register-loader.mjs');
    const runnerPath = join(tmp, 'runner.mjs');

    const stubBySpecifier = {
      '../../daemon.mjs': toDataUrl(`
import { writeFileSync } from 'node:fs';
export async function startLocalDaemonWithAuth(input) {
  const marker = process.env.HSTACK_AUTH_FLOW_DAEMON_MARKER;
  if (marker) writeFileSync(marker, JSON.stringify(input), 'utf-8');
}
export function checkDaemonState() {
  return { status: 'running', pid: 12345 };
}
export async function checkDaemonStatePingAware() {
  return { status: 'running', pid: 12345 };
}
`),
    };

    await writeFile(
      loaderPath,
      `
const stubBySpecifier = ${JSON.stringify(stubBySpecifier)};
export async function resolve(specifier, context, defaultResolve) {
  const stub = stubBySpecifier[specifier];
  if (stub) return { url: stub, shortCircuit: true };
  return defaultResolve(specifier, context, defaultResolve);
}
`,
      'utf-8'
    );
    await writeFile(
      registerPath,
      `import { register } from 'node:module';
register(${JSON.stringify(pathToFileURL(loaderPath).href)}, import.meta.url);
`,
      'utf-8'
    );
    await writeFile(
      runnerPath,
      `
import { startDaemonPostAuth } from ${JSON.stringify(pathToFileURL(join(scriptsDir, 'utils', 'auth', 'orchestrated_stack_auth_flow.mjs')).href)};
await startDaemonPostAuth({
  rootDir: ${JSON.stringify(rootDir)},
  stackName: 'dev-built',
  env: process.env,
  forceRestart: true,
});
`,
      'utf-8'
    );

    const env = {
      ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: tmp }),
      HAPPIER_STACK_STORAGE_DIR: storageDir,
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath,
      HAPPIER_STACK_SERVER_PORT: '4102',
      HSTACK_AUTH_FLOW_DAEMON_MARKER: markerPath,
    };

    const res = await runNode(['--import', registerPath, runnerPath], { cwd: rootDir, env });
    assert.equal(res.code, 0, `expected exit 0, got ${res.code}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

    const markerRaw = await readFile(markerPath, 'utf-8');
    const marker = JSON.parse(markerRaw);
    assert.equal(marker.cliBin, join(snapshotDir, 'cli', 'happier'));
    assert.equal(marker.cliEntrypoint, join(snapshotDir, 'cli', 'happier'));
    assert.equal(marker.cliNodeEntrypoint, join(snapshotDir, 'cli', 'package-dist', 'index.mjs'));
    assert.equal(marker.cliCommand, join(snapshotDir, 'cli', 'happier'));
    assert.deepEqual(marker.cliCommandArgs, []);
    assert.equal(marker.runtimeBacked, true);
    assert.match(marker.admittedDistClosureFingerprint, /^[a-f0-9]{16}$/);
    assert.equal(marker.runtimeStatePath, join(stackDir, 'stack.runtime.json'));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
