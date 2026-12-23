import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));

function runStack(args, env) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [join(scriptsDir, 'stack.mjs'), ...args],
      { cwd: dirname(scriptsDir), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += String(d)));
    proc.stderr.on('data', (d) => (stderr += String(d)));
    proc.on('error', reject);
    proc.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

// The server runtime is a separate process: this stand-in bundle reports what the
// Stack launched it with, the way the real light server prints one JSON result.
const FAKE_SERVER_MAIN = `
const argv = process.argv.slice(2);
const refused = argv.includes('--claim-home-owner=acct-taken');
process.stdout.write(JSON.stringify({ argv, cwd: process.cwd(),
  dataDir: process.env.HAPPIER_SERVER_LIGHT_DATA_DIR, databaseUrl: process.env.DATABASE_URL,
  autoMigrate: process.env.HAPPIER_SQLITE_AUTO_MIGRATE, status: refused ? 'refused' : 'claimed' }) + '\\n');
process.exitCode = refused ? 1 : 0;
`;

async function createSeatLikeStack(t) {
  const tmp = await mkdtemp(join(tmpdir(), 'hstack-home-cmd-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const storageDir = join(tmp, 'storage');
  const stackName = 'seat-home';
  const stackDir = join(storageDir, stackName);
  const dataDir = join(stackDir, 'server-light');
  const bundleDir = join(storageDir, 'source-bundles', 'runtime-fake');
  const serverDir = join(bundleDir, 'apps', 'server');
  const entrypoint = join(serverDir, 'sources', 'main.mjs');
  await mkdir(join(stackDir, 'source-runtime'), { recursive: true });
  await mkdir(dirname(entrypoint), { recursive: true });
  await writeFile(entrypoint, FAKE_SERVER_MAIN);
  await writeFile(join(bundleDir, 'source-bundle.json'), JSON.stringify({ identity: 'fake-server', entrypoint, serverDir,
    runtimeDir: serverDir, runtimeDependencyClosure: { packageFiles: [] }, env: {}, args: [],
    serverComponent: 'happier-server-light', dbProvider: 'sqlite' }));
  await writeFile(join(stackDir, 'source-runtime', 'selected-server.json'), JSON.stringify({ entrypoint }));
  await writeFile(join(stackDir, 'env'), [
    `HAPPIER_STACK_STACK=${stackName}`,
    'HAPPIER_STACK_SERVER_COMPONENT=happier-server-light',
    'HAPPIER_DB_PROVIDER=sqlite',
    `HAPPIER_SERVER_LIGHT_DATA_DIR=${dataDir}`,
    'HAPPIER_STACK_RUNTIME_MODE=source',
    'HAPPIER_STACK_TAILSCALE_PREFER_PUBLIC_URL=0',
    'HAPPIER_STACK_TAILSCALE_SERVE=0',
    '',
  ].join('\n'));
  return { stackName, dataDir, serverDir, env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: storageDir } };
}

function lastJsonLine(stdout) {
  return JSON.parse(stdout.trim().split('\n').at(-1));
}

test('hstack stack home claim-owner runs the server claim on the Stack runtime and data, passing its result through', async (t) => {
  const stack = await createSeatLikeStack(t);

  const claimed = await runStack(['home', stack.stackName, 'claim-owner', '--account=acct-1'], stack.env);
  assert.equal(claimed.code, 0, claimed.stderr);
  const result = lastJsonLine(claimed.stdout);
  assert.deepEqual(result.argv, ['--claim-home-owner=acct-1']);
  assert.equal(result.cwd, stack.serverDir);
  assert.equal(result.dataDir, stack.dataDir);
  assert.match(result.databaseUrl, /server-light\/happier-server-light\.sqlite/);
  // The running Home owns migrations; a one-shot command never applies them.
  assert.equal(result.autoMigrate, '0');

  const refused = await runStack(['home', stack.stackName, 'claim-owner', '--account=acct-taken'], stack.env);
  assert.equal(refused.code, 1);
  assert.equal(lastJsonLine(refused.stdout).status, 'refused');
});

test('hstack stack home print-claim-code runs the server code command on the Stack runtime', async (t) => {
  const stack = await createSeatLikeStack(t);
  const printed = await runStack(['home', stack.stackName, 'print-claim-code'], stack.env);
  assert.equal(printed.code, 0, printed.stderr);
  assert.deepEqual(lastJsonLine(printed.stdout).argv, ['--print-home-claim-code']);
});

test('hstack stack home claim-owner requires an explicit Account', async (t) => {
  const stack = await createSeatLikeStack(t);
  const missing = await runStack(['home', stack.stackName, 'claim-owner'], stack.env);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /--account=<accountId>/);
});
