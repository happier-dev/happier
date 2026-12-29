// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { allocateAvailableLocalhostPort } from './testkit/core/ephemeral_port.mjs';
import { spawnTestProcess } from './testkit/core/spawn_test_process.mjs';
import { buildStubHappierServerSetSource } from './testkit/core/stub_happier_cli_server_set.mjs';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { SOURCE_REVISION_TREE_MARKER, resolveSourceRevisionCliRuntimeFlags } from '../../../packages/cli-common/sourceRuntimeDependencies.mjs';
import { resolveStackCredentialPaths } from './utils/auth/credentials_paths.mjs';
import { applyStackActiveServerScopeEnv } from './utils/auth/stable_scope_id.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';

const repoDir = fileURLToPath(new URL('../../../', import.meta.url));
const runScript = fileURLToPath(new URL('./run.mjs', import.meta.url));

// Use the worker's real runner with a daemon-only source placement. Tests that
// exercise post-sign-in startup supply a reachable server boundary.
async function startDaemonOnlyHost(t, { selections, selectedDaemon = null, serverUrl }) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-daemon-only-host-' });
  const storage = fixture.path('stacks');
  const stackName = 'qa-daemon-only';
  const sourceRoot = join(storage, stackName, 'source-runtime');
  await mkdir(sourceRoot, { recursive: true });
  if (selections) await writeFile(join(sourceRoot, 'rollback.json'), JSON.stringify({ selections }));
  if (selectedDaemon) await writeFile(join(sourceRoot, 'selected-daemon.json'), JSON.stringify(selectedDaemon));
  const runtimeStatePath = join(storage, stackName, 'stack.runtime.json');
  serverUrl ??= `http://127.0.0.1:${await allocateAvailableLocalhostPort()}`;
  const cliHomeDir = fixture.path('cli-home');
  const env = { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir }),
    HAPPIER_STACK_STORAGE_DIR: storage, HAPPIER_STACK_STACK: stackName,
    HAPPIER_STACK_RUNTIME_MODE: 'source-snapshot', HAPPIER_STACK_RUNTIME_STATE_PATH: runtimeStatePath,
    HAPPIER_STACK_ENV_FILE: join(storage, stackName, 'env'), HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
    HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_STACK_PREPARED_SOURCE_RELOAD: '1', HAPPIER_STACK_SKIP_REFRESH_DEPS: '1',
    HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH: '1', HAPPIER_STACK_SERVER_COMPONENT: 'happier-server-light',
    HAPPIER_STACK_DB_PROVIDER: 'sqlite', HAPPIER_STACK_QA_DAEMON_TARGETS: '', HAPPIER_STACK_EXPO_SOURCE_STACK: '',
    ...(selections ? { HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK: '1' } : {}) };
  await writeFile(env.HAPPIER_STACK_ENV_FILE, 'HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH=1\n');
  const child = spawnTestProcess(process.execPath, [runScript, '--runtime=source', '--no-dev-targets', '--no-browser',
    '--restart', '--reuse-source-runtime', '--no-server', `--server-url=${serverUrl}`, '--no-ui'], {
    cwd: repoDir, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env,
  });
  t.after(() => stopProcessGroup(child));
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = new Promise(resolve => child.once('exit', code => resolve({ code })));
  return { child, exited, runtimeStatePath, stackName, cliHomeDir, serverUrl, env, output: () => output };
}

/** Settles once the runner published itself as the Stack's owner, or exited first. */
async function waitForRuntimeStateOrExit(host, predicate) {
  let exited = false;
  void host.exited.then(() => { exited = true; });
  const owned = (async () => {
    while (!exited) {
      const state = await readFile(host.runtimeStatePath, 'utf8').then(JSON.parse, () => null);
      if (state?.ownerPid === host.child.pid && predicate(state)) return { owner: true, state };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return await new Promise(() => {});
  })();
  return await Promise.race([owned, host.exited.then(result => ({ owner: false, ...result }))]);
}

async function stopProcessGroup(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2_000))]);
  if (child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 500))]);
  }
}

test('an incumbent restart on a daemon-only host does not start the daemon the incumbent never ran', {
  skip: process.platform === 'win32', timeout: 60_000,
}, async t => {
  const host = await startDaemonOnlyHost(t, { selections: { server: null, daemon: null, ui: null } });
  const result = await waitForRuntimeStateOrExit(host, () => true);
  assert.equal(result.owner, true, `runner exited (${result.code}) instead of keeping the host:\n${host.output()}`);
  assert.doesNotMatch(host.output(), /bundle is unavailable/);
  assert.match(host.output(), /daemon: not started \(the incumbent revision ran no daemon on this host\)/);
  assert.equal(host.child.exitCode, null);
});

test('a daemon-only host with no sign-in keeps its owner and reports sign-in-required', {
  skip: process.platform === 'win32', timeout: 60_000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-daemon-only-bundle-' });
  const entrypoint = fixture.path('bundle-daemon/apps/cli/dist/index.mjs');
  await mkdir(join(fixture.path('bundle-daemon'), 'apps/cli/dist'), { recursive: true });
  await writeFile(entrypoint, 'export {};\n');
  await writeFile(fixture.path('bundle-daemon/source-bundle.json'), JSON.stringify({ component: 'daemon',
    identity: 'daemon-incumbent', entrypoint, cliDir: fixture.path('bundle-daemon/apps/cli'),
    runtimeDependencyClosure: { captured: true } }));
  const host = await startDaemonOnlyHost(t, { selectedDaemon: { entrypoint } });
  const result = await waitForRuntimeStateOrExit(host, () => true);
  assert.equal(result.owner, true, `runner exited (${result.code}) instead of waiting for sign-in:\n${host.output()}`);
  assert.match(host.output(), /HSTACK_DAEMON_READINESS=\{"state":"sign-in-required"\}/);
  assert.doesNotMatch(host.output(), /daemon: ready|daemon=.*running/);
  assert.equal(host.child.exitCode, null);
});


test('a revision-tree daemon signed in after stack start stays attested after stack daemon start', {
  skip: process.platform === 'win32', timeout: 60_000,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-late-sign-in-tree-' });
  const cliDir = fixture.path('apps/cli');
  const entrypoint = join(cliDir, 'src/index.mjs');
  const preloader = fixture.path('packages/cli-common/registerSourceRuntime.mjs');
  await mkdir(dirname(entrypoint), { recursive: true });
  await mkdir(dirname(preloader), { recursive: true });
  await writeFile(fixture.path(SOURCE_REVISION_TREE_MARKER), '{}');
  await writeFile(preloader, 'export {};');
  await writeFile(fixture.path('source-bundle.json'), JSON.stringify({ component: 'daemon',
    identity: 'daemon-tree', entrypoint, cliDir, runtimeDependencyClosure: { captured: true } }));
  // The selected CLI fixture implements the daemon process and HTTP boundary.
  // Stack owns credentials, reconciliation, selection, and restart attestation.
  await writeFile(entrypoint, `
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
${buildStubHappierServerSetSource()}
const launch = () => spawn(process.execPath, ${JSON.stringify([
    ...resolveSourceRevisionCliRuntimeFlags(entrypoint), entrypoint, 'daemon', 'start-sync',
  ])}, { stdio: 'ignore' }).unref();
const statePath = join(process.env.HAPPIER_HOME_DIR, 'servers', process.env.HAPPIER_ACTIVE_SERVER_ID, 'daemon.state.json');
if (process.argv[3] === 'start') launch();
if (process.argv[3] === 'start-sync') {
  const server = createServer((request, response) => {
    if (request.headers['x-happier-daemon-token'] !== 'fixture-token') { response.writeHead(401).end(); return; }
    response.setHeader('content-type', 'application/json');
    if (request.url === '/restart') {
      launch();
      response.end('{"status":"restarting"}');
      server.close();
    } else if (request.url === '/stop') {
      response.end('{"status":"stopping"}');
      server.close();
    } else response.end('{"ok":true}');
  });
  server.listen(0, '127.0.0.1', () => writeFileSync(statePath, JSON.stringify({
    pid: process.pid, httpPort: server.address().port, controlToken: 'fixture-token',
    startedWithRuntimeEntrypoint: process.argv[1],
  })));
}
`);
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end('{"service":"happier-server","status":"ok"}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const host = await startDaemonOnlyHost(t, { selectedDaemon: { entrypoint },
    serverUrl: `http://127.0.0.1:${server.address().port}` });
  const waiting = await waitForRuntimeStateOrExit(host, () => true);
  assert.equal(waiting.owner, true, host.output());
  assert.match(host.output(), /"state":"sign-in-required"/);
  assert.deepEqual(waiting.state.sourceRuntimeIdentities.daemon, { selected: 'daemon-tree', loaded: null });
  const { serverScopedPath } = resolveStackCredentialPaths({ cliHomeDir: host.cliHomeDir, serverUrl: host.serverUrl,
    env: applyStackActiveServerScopeEnv({ env: host.env, stackName: host.stackName }) });
  await mkdir(dirname(serverScopedPath), { recursive: true });
  await writeFile(serverScopedPath, 'fixture-credential\n');
  const started = await waitForRuntimeStateOrExit(host, state => Boolean(state.processes?.daemonPid));
  assert.equal(started.owner, true, host.output());
  assert.deepEqual(started.state.sourceRuntimeIdentities.daemon, { selected: 'daemon-tree', loaded: 'daemon-tree' });

  const command = spawnTestProcess(process.execPath, ['--input-type=module', '-e', `
    import { runStackDaemonCommand } from './apps/stack/scripts/stack/stack_daemon_command.mjs';
    await runStackDaemonCommand({ rootDir: './apps/stack', stackName: process.env.HAPPIER_STACK_STACK,
      argv: ['start', '--runtime=source'], json: true });
  `], { cwd: repoDir, env: host.env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (command.exitCode === null) command.kill(); });
  let output = '';
  command.stdout.on('data', chunk => { output += chunk; });
  command.stderr.on('data', chunk => { output += chunk; });
  const [code] = await once(command, 'close');
  const after = JSON.parse(await readFile(host.runtimeStatePath, 'utf8'));
  assert.equal(code, 0, output);
  assert.deepEqual(after.sourceRuntimeIdentities.daemon, { selected: 'daemon-tree', loaded: 'daemon-tree' });
  assert.notEqual(after.processes.daemonPid, started.state.processes.daemonPid);
});
