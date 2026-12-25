// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStackCredentialPaths } from './utils/auth/credentials_paths.mjs';
import { buildStackStableScopeId } from './utils/auth/stable_scope_id.mjs';
import { runNodeCapture as runNode } from './testkit/core/run_node_capture.mjs';
import { spawnTestProcess } from './testkit/core/spawn_test_process.mjs';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { createStackHappierCliCommandFixture } from './testkit/stack_happier_cli_command_testkit.mjs';
import { createStartableRuntimeSnapshotFixture } from './testkit/runtime_snapshot_start_testkit.mjs';
import { checkDaemonStatePingAware } from './daemon.mjs';
import { buildStubHappierServerSetSource } from './testkit/core/stub_happier_cli_server_set.mjs';
import { recordStackRuntimeStart } from './utils/stack/runtime_state.mjs';
import { recordStackRuntimeDaemonDesiredState } from './utils/stack/runtime_daemon_state.mjs';
import { resolveDevTargetMutagenRuntime } from './utils/dev_targets/mutagen_runtime.mjs';
import { resolveMutagenSessionName } from './utils/dev_targets/mutagen_project.mjs';
import { sanitizeStackTestRunnerEnv } from './utils/test/test_env.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(scriptsDir);

for (const action of ['status', 'start', 'restart']) {
test(`stack daemon ${action} reaches the observed remote daemon without local launch`, { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-daemon-placement-' });
  const stackName = 'remote-daemon';
  const baseDir = fixture.path('stacks', stackName);
  const bin = fixture.path('bin');
  await mkdir(baseDir, { recursive: true });
  await mkdir(bin);
  const repoDir = fileURLToPath(new URL('../../../', import.meta.url));
  const env = { ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root, repoDir }),
    HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES: '0', HAPPIER_DEV_TARGET_EXECUTION: '0', PATH: `${bin}:${process.env.PATH}`,
    HC_TEST_REMOTE_LOG: fixture.path('ssh.log') };
  await writeFile(join(baseDir, 'env'), `HAPPIER_STACK_REPO_DIR=${repoDir}\nHAPPIER_STACK_SERVER_PORT=3005\n`);
  const target = { name: 'observed', platform: 'posix', ssh: 'fixture-remote', repoDir: '/remote/repo', cliHomeDir: '/remote/home' };
  await writeFile(join(baseDir, 'dev-targets.json'), JSON.stringify({ version: 3, targets: [target],
    runtimePlacement: { daemon: { mode: 'prefer-target', target: target.name } } }));
  const incumbent = fixture.path('incumbent.mjs');
  await writeFile(incumbent, 'console.log("local-incumbent");');
  await recordStackRuntimeStart(join(baseDir, 'stack.runtime.json'), { stackName, ownerPid: process.pid,
    placement: { daemon: target.name, server: 'local' }, runtimeMode: 'source-snapshot',
    sourceRuntimeLaunch: { entrypoint: incumbent, cliDir: fixture.path('cli') },
    sourceRuntimeIdentities: { server: { selected: 'server', loaded: 'server' }, daemon: { selected: 'incumbent', loaded: 'incumbent' } },
    remoteTargets: { [target.name]: { runtimeMode: 'source-snapshot', services: { server: true, daemon: true }, status: 'running' } } });
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir: baseDir, sourceDir: repoDir, env });
  await mkdir(dirname(runtime.projectFile), { recursive: true });
  await writeFile(runtime.projectFile, '# fixture producer\n');
  const session = { identifier: 'sync_fixture', name: resolveMutagenSessionName(target.name, repoDir), paused: false, status: 'watching',
    successfulCycles: 1, alpha: { connected: true, scanned: true }, beta: { connected: true, scanned: true } };
  // Mutagen's JSON consumer and native control owner request different public templates.
  const cleanNativeStatus = `${session.name}|Watching|false|true|1|0/0|0/0|true|1|0/0|0/0|active|1|ok|0|0|WatchModePortable|WatchModePortable`;
  await writeFile(join(bin, 'mutagen'), `#!/bin/sh\ncase "$*" in *'{{json .}}'*) printf '%s\\n' '${JSON.stringify([session])}';; *list*) printf '%s\\n' '${cleanNativeStatus}';; esac\n`);
  await writeFile(join(bin, 'ssh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HC_TEST_REMOTE_LOG"\ncase "$*" in *sourceRuntimeIdentities*) printf \'%s\\n\' \'{"sourceRuntimeIdentities":{"daemon":{"selected":"current","loaded":"current"}}}\';; *) printf \'%s\\n\' \'{"ok":true,"status":"remote-fixture"}\';; esac\n');
  await chmod(join(bin, 'ssh'), 0o755);
  await chmod(join(bin, 'mutagen'), 0o755);
  const result = await runHstack(['stack', 'daemon', stackName, action, '--runtime=source', '--json'], { env });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /remote-fixture/);
  const command = await readFile(fixture.path('ssh.log'), 'utf8');
  assert.match(command, /fixture-remote/);
  assert.match(command, /stack.*daemon.*remote-daemon/);
  assert.ok(command.includes(action));
  assert.equal(existsSync(join(baseDir, 'source-runtime')), false, 'controller must not build or launch a local daemon');
  const state = JSON.parse(await readFile(join(baseDir, 'stack.runtime.json'), 'utf8'));
  assert.deepEqual(state.sourceRuntimeIdentities.server, { selected: 'server', loaded: 'server' });
  assert.deepEqual(state.sourceRuntimeIdentities.daemon,
    action !== 'status' ? { selected: 'current', loaded: 'current' } : { selected: 'incumbent', loaded: 'incumbent' });
  if (action !== 'status') {
    assert.equal(state.placement.daemon, target.name);
    assert.equal(state.remoteTargets[target.name].services.server, true);
    assert.equal(state.remoteTargets[target.name].services.daemon, true);
    assert.equal(state.remoteTargets[target.name].serviceStatus?.daemon, 'running');
    assert.deepEqual(state.remoteTargets[target.name].sourceRuntimeIdentities.daemon, { selected: 'current', loaded: 'current' });
  }
  await writeFile(join(bin, 'ssh'), '#!/bin/sh\nexit 7\n');
  const failed = await runHstack(['stack', 'daemon', stackName, action,
    '--runtime=source', '--identity=account-b', '--json'], { env });
  assert.notEqual(failed.code, 0, 'a remote daemon failure must fail the public command');
  assert.match(failed.stderr, /remote daemon failed \(code=7\)/);
  if (action === 'status') {
    const refusal = { ok: false, retired: false, error: 'session_cleanup_incomplete', sessionResults: [
      { sessionId: 'session-b', result: { status: 'incomplete', reason: 'runner_exit_timeout' } },
    ] };
    await writeFile(join(bin, 'ssh'), `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(refusal)}'\nexit 1\n`);
    const retire = await runHstack(['stack', 'daemon', stackName, 'stop',
      '--identity=account-b', '--retire', '--json'], { env });
    assert.equal(retire.code, 1);
    assert.deepEqual(JSON.parse(retire.stdout), refusal);
  }
});
}

function runHstack(args, { env }) {
  return runNode([join(rootDir, 'bin', 'hstack.mjs'), ...args], { cwd: rootDir, env });
}

test('source-dev daemon status and resume use the selected CLI when checkout dist cannot load', async t => {
  const fixture = await createStackHappierCliCommandFixture(t, {
    prefix: 'hstack-selected-daemon-status-',
    distIndexScript: 'throw Object.assign(new Error("stale checkout dist"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });',
  });
  const stackDir = join(fixture.storageDir, fixture.stackName);
  await writeFile(fixture.envPath, 'HAPPIER_STACK_RUNTIME_MODE=live\n', { flag: 'a' });
  await recordStackRuntimeStart(join(stackDir, 'stack.runtime.json'), {
    stackName: fixture.stackName, script: 'dev.mjs', ownerPid: process.pid,
  });
  const bundleDir = join(fixture.storageDir, 'source-bundles', 'runtime-selected');
  const cliDir = join(bundleDir, 'apps', 'cli');
  const entrypoint = join(cliDir, 'src', 'index.mjs');
  await mkdir(dirname(entrypoint), { recursive: true });
  const resumeInvocation = fixture.path('resume-invocation');
  await writeFile(entrypoint, `
    import { writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    ${buildStubHappierServerSetSource()}
    const command = args.join(' ');
    if (command === 'daemon --help') console.log('happier daemon resume');
    else if (command.startsWith('daemon resume ')) writeFileSync(${JSON.stringify(resumeInvocation)}, command);
    else console.log('selected: ' + command);
  `);
  await writeFile(join(bundleDir, 'source-bundle.json'), JSON.stringify({
    identity: 'selected', entrypoint, cliDir, env: {}, runtimeDependencyClosure: { captured: true },
  }));
  await mkdir(join(stackDir, 'source-runtime'));
  await writeFile(join(stackDir, 'source-runtime', 'selected-daemon.json'), JSON.stringify({ entrypoint }));

  const status = await runHstack(['stack', 'daemon', fixture.stackName, 'status', '--json'], { env: fixture.baseEnv });
  assertExitOk(status, 'selected source status');
  assert.equal(JSON.parse(status.stdout).status, 'selected: daemon status');

  const resume = await runHstack(['stack', 'resume', fixture.stackName, 'session-a', '--json'], { env: fixture.baseEnv });
  assertExitOk(resume, 'selected source resume');
  assert.equal(await readFile(resumeInvocation, 'utf8'), 'daemon resume session-a');

  const passthrough = await runHstack(['stack', 'happier', fixture.stackName, '--', '--help'], { env: fixture.baseEnv });
  assertExitOk(passthrough, 'selected source passthrough');
  assert.match(passthrough.stdout, /selected: --help/);

  await unlink(join(bundleDir, 'source-bundle.json'));
  await unlink(entrypoint);
  const missing = await runHstack(['stack', 'daemon', fixture.stackName, '--json'], { env: fixture.baseEnv });
  assertExitOk(missing, 'source status after retention reclaimed the selection');
  assert.match(JSON.parse(missing.stdout).status, /Status read from daemon state/);
});

function assertExitOk(res, context) {
  assert.equal(res.code, 0, `expected exit 0 for ${context}, got ${res.code}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
}

function buildBaseEnv({ homeDir, storageDir, workspaceDir }) {
  return {
    ...sanitizeStackTestRunnerEnv(process.env),
    HAPPIER_STACK_HOME_DIR: homeDir,
    HAPPIER_STACK_STORAGE_DIR: storageDir,
    HAPPIER_STACK_WORKSPACE_DIR: workspaceDir,
    HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
  };
}

function registerDaemonCleanup(t, { env, stackName, identity = '', includeNameFirst = false }) {
  const identityArgs = identity ? [`--identity=${identity}`] : [];
  const commandMatrix = [
    ['stack', 'daemon', stackName, 'stop', ...identityArgs, '--json'],
    ...(includeNameFirst ? [['stack', stackName, 'daemon', 'stop', ...identityArgs, '--json']] : []),
  ];

  t.after(async () => {
    for (const args of commandMatrix) {
      await runHstack(args, { env });
    }
  });
}

async function writeDummyAuth({ cliHomeDir }) {
  await mkdir(cliHomeDir, { recursive: true });
  await writeFile(join(cliHomeDir, 'access.key'), 'dummy\n', 'utf-8');
  await writeFile(join(cliHomeDir, 'settings.json'), JSON.stringify({ machineId: 'test-machine' }) + '\n', 'utf-8');
}

async function writeServerScopedAuth({ cliHomeDir, serverUrl, env = {} }) {
  const paths = resolveStackCredentialPaths({ cliHomeDir, serverUrl, env });
  await mkdir(dirname(paths.serverScopedPath), { recursive: true });
  await writeFile(paths.serverScopedPath, 'dummy\n', 'utf-8');
  await writeFile(join(cliHomeDir, 'settings.json'), JSON.stringify({ machineId: 'test-machine' }) + '\n', 'utf-8');
}

function buildStubHappyCliScript() {
  return `
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
// Loaded by its own path: bundled into this script it would start itself.
const { killDetachedProcessGroup, runAsDaemonFixtureProcess, spawnDaemonLikeProcess } = await import(new URL(${JSON.stringify(new URL('./testkit/core/spawn_daemon_like_process.mjs', import.meta.url).href)}).href);

const args = process.argv.slice(2);
${buildStubHappierServerSetSource()}
const home = process.env.HAPPIER_HOME_DIR || process.env.HAPPIER_STACK_CLI_HOME_DIR;
if (!home) {
  console.error('missing HAPPIER_HOME_DIR');
  process.exit(2);
}
const log = join(home, 'stub-daemon.log');
const state = join(home, 'daemon.state.json');
const activeServerId = String(process.env.HAPPIER_ACTIVE_SERVER_ID || '').trim();
const serverScopedState = activeServerId ? join(home, 'servers', activeServerId, 'daemon.state.json') : '';
const statePaths = [state, serverScopedState].filter(Boolean);

function append(line) {
  try { writeFileSync(log, line + '\\n', { flag: 'a' }); } catch {}
}

if (args[0] !== 'daemon') {
  append('unknown:' + args.join(' '));
  process.exit(0);
}

const sub = args[1] || '';
if (sub === 'stop') {
  append('stop');
  if (process.env.HAPPIER_TEST_SESSION_DRAIN_FIXTURE && existsSync(state)) {
    const { httpPort, controlToken } = JSON.parse(readFileSync(state, 'utf8'));
    await fetch('http://127.0.0.1:' + httpPort + '/stop', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-happier-daemon-token': controlToken },
      body: JSON.stringify(args.includes('--kill-sessions') ? { stopSessions: true } : {}),
    });
  }
  if (existsSync(state)) {
    try {
      const pid = Number(JSON.parse(readFileSync(state, 'utf-8')).pid);
      if (Number.isFinite(pid) && pid > 1) {
        killDetachedProcessGroup(pid);
      }
    } catch {}
    try { rmSync(state); } catch {}
    if (serverScopedState) {
      try { rmSync(serverScopedState); } catch {}
    }
  }
  process.exit(0);
}

if (sub === 'start') {
  append('start');
  // Capture resolved target server so integration tests can assert correct stack port selection.
  append('server_url=' + String(process.env.HAPPIER_SERVER_URL || ''));
  append('webapp_url=' + String(process.env.HAPPIER_WEBAPP_URL || ''));
  append('direct_peer_bind_port=' + String(process.env.HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_BIND_PORT || ''));
  append('direct_peer_feature_enabled=' + String(process.env.HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED || ''));
  append('direct_peer_server_enabled=' + String(process.env.HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED || ''));
  // A start from source waits for the registration line and the plugin catalog.
  mkdirSync(join(home, 'logs'), { recursive: true });
  writeFileSync(join(home, 'logs', process.pid + '-daemon.log'), 'Machine registered');
  process.env.HAPPIER_TEST_RELOAD_CATALOG = JSON.stringify({ kind: 'available', plugins: [] });
  spawnDaemonLikeProcess({
    cliHomeDir: home,
    internalServerUrl: String(process.env.HAPPIER_SERVER_URL || ''),
    publicServerUrl: String(process.env.HAPPIER_WEBAPP_URL || ''),
    statePaths,
    script: process.argv[1],
  });
  process.exit(0);
}

if (sub === 'start-sync') {
  await runAsDaemonFixtureProcess();
  await new Promise(() => {});
}

if (sub === 'status') {
  append('status');
  let ok = false;
  if (existsSync(state)) {
    try {
      const pid = Number(JSON.parse(readFileSync(state, 'utf-8')).pid);
      if (Number.isFinite(pid) && pid > 1) {
        try { process.kill(pid, 0); ok = true; } catch {}
      }
    } catch {}
  }
  console.log(ok ? 'daemon: running' : 'daemon: stopped');
  process.exit(0);
}

append('other:' + sub);
process.exit(0);
`;
}

// A start from source also reads the Sessions of its Home with the credentials it starts with.
async function startHome(t, port) {
  const home = createServer((request, response) => {
    const authorized = !request.url.startsWith('/v2/sessions') || Boolean(request.headers.authorization);
    response.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
  });
  home.listen(port, '127.0.0.1');
  await once(home, 'listening');
  t.after(() => new Promise(resolve => { home.close(resolve); home.closeAllConnections(); }));
}

async function createDaemonFixture(t, { prefix, stackName = 'exp-test', serverPort = 4101, withHome = true } = {}) {
  const resolvedServerPort = await reserveUnusedPort(serverPort);
  if (withHome) await startHome(t, resolvedServerPort);
  const fixture = await createStackHappierCliCommandFixture(t, {
    prefix,
    stackName,
    serverPort: resolvedServerPort,
    distIndexScript: buildStubHappyCliScript().trimStart(),
    srcIndexScript: buildStubHappyCliScript(),
    binHappierScript: "import '../dist/index.mjs';\n",
  });

  return {
    storageDir: fixture.storageDir,
    stackName: fixture.stackName,
    serverPort: resolvedServerPort,
    stackCliHome: fixture.stackCliHome,
    baseEnv: fixture.baseEnv,
    writeStackEnv: fixture.writeStackEnv,
  };
}

async function reserveUnusedPort(preferredPort) {
  const requested = Number(preferredPort);
  if (Number.isFinite(requested) && requested > 0) {
    const claimed = await tryClaimPort(requested);
    if (claimed) return claimed;
  }
  const ephemeral = await tryClaimPort(0);
  if (!ephemeral) {
    throw new Error('failed to reserve an unused localhost port for stack daemon integration test');
  }
  return ephemeral;
}

async function tryClaimPort(port) {
  const server = createServer((_, res) => {
    res.statusCode = 204;
    res.end();
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    const address = server.address();
    const claimedPort = typeof address === 'object' && address ? Number(address.port) : NaN;
    if (!Number.isFinite(claimedPort) || claimedPort <= 0) {
      return null;
    }
    return claimedPort;
  } catch {
    return null;
  } finally {
    await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }
}

async function readLogText(logPath) {
  return await readFile(logPath, 'utf-8').then(String);
}

test('hstack stack daemon reports failed TUI start attempts as command failures', async (t) => {
  const script = `
const args = process.argv.slice(2);
${buildStubHappierServerSetSource()}
if (args[0] === 'daemon' && args[1] === 'start') {
  console.error('fixture daemon startup rejected');
  process.exit(7);
}
if (args[0] === 'daemon' && args[1] === 'status') console.log('daemon: stopped');
`;
  const fixture = await createStackHappierCliCommandFixture(t, {
    prefix: 'happier-stack-daemon-failed-result-',
    distIndexScript: script,
    srcIndexScript: script,
  });
  await writeServerScopedAuth({ cliHomeDir: fixture.stackCliHome, serverUrl: `http://127.0.0.1:${fixture.serverPort}` });
  const env = { ...fixture.baseEnv, HAPPIER_STACK_TUI: '1' };
  for (const action of ['start', 'restart']) {
    const res = await runHstack(['stack', 'daemon', fixture.stackName, action, '--json'], { env });
    assert.notEqual(res.code, 0, `${action} must fail\n${res.stdout}\n${res.stderr}`);
    assert.ok(res.stdout.includes('{'), `expected command JSON\n${res.stdout}\n${res.stderr}`);
    const result = JSON.parse(res.stdout.slice(res.stdout.lastIndexOf('\n{') + 1));
    assert.equal(result.ok, false);
    assert.equal(result.error, 'daemon_start_failed');
    assert.match(result.reason, /fixture daemon startup rejected/);
  }
  const human = await runHstack(['stack', 'daemon', fixture.stackName, 'start'], { env });
  assert.notEqual(human.code, 0, human.stdout + human.stderr);
  assert.match(human.stderr, /fixture daemon startup rejected/);
  assert.doesNotMatch(human.stdout, /daemon command completed/);
});

test('hstack stack daemon fails explicitly when a successful wrapper never publishes readiness', async (t) => {
  const script = `
const args = process.argv.slice(2);
${buildStubHappierServerSetSource()}
if (args[0] === 'daemon' && args[1] === 'status') console.log('daemon: stopped');
`;
  const fixture = await createStackHappierCliCommandFixture(t, {
    prefix: 'happier-stack-daemon-readiness-deadline-',
    distIndexScript: script,
    srcIndexScript: script,
  });
  await writeServerScopedAuth({ cliHomeDir: fixture.stackCliHome, serverUrl: `http://127.0.0.1:${fixture.serverPort}` });
  const env = {
    ...fixture.baseEnv, HAPPIER_STACK_TUI: '1',
    HAPPIER_STACK_DAEMON_START_VERIFY_TIMEOUT_MS: '100',
    HAPPIER_STACK_DAEMON_START_VERIFY_POLL_MS: '10',
    HAPPIER_STACK_DAEMON_START_VERIFY_STABLE_MS: '0',
  };
  const res = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env });
  assert.notEqual(res.code, 0, res.stdout + res.stderr);
  const result = JSON.parse(res.stdout.slice(res.stdout.lastIndexOf('\n{') + 1));
  assert.equal(result.ok, false);
  assert.equal(result.error, 'daemon_start_failed');
  assert.match(result.reason, /readiness.*deadline|deadline.*readiness/i);
});

test('hstack stack daemon <name> restart restarts only the daemon', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happier-stack-daemon-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeServerScopedAuth({
    cliHomeDir: fixture.stackCliHome,
    serverUrl: `http://127.0.0.1:${fixture.serverPort}`,
  });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName, includeNameFirst: true });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start');

  const restartRes = await runHstack(['stack', 'daemon', fixture.stackName, 'restart', '--json'], { env: fixture.baseEnv });
  assertExitOk(restartRes, 'stack daemon restart');

  const logPath = join(fixture.stackCliHome, 'stub-daemon.log');
  const logText = await readLogText(logPath);
  assert.ok(logText.includes('stop'), `expected stub daemon stop to be called\n${logText}`);
  assert.ok(logText.includes('start'), `expected stub daemon start to be called\n${logText}`);
  assert.ok(logText.includes('status'), `expected stub daemon status to be called\n${logText}`);
});

test('hstack stack daemon <name> start records daemon pid in stack.runtime.json (so TUI can display correct status)', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happier-stack-daemon-runtime-daemonpid-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const runtimePath = join(fixture.storageDir, fixture.stackName, 'stack.runtime.json');
  await recordStackRuntimeStart(runtimePath, {
    stackName: fixture.stackName,
    ownerPid: process.pid,
  });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start');

  const statePath = join(fixture.stackCliHome, 'daemon.state.json');
  assert.equal(existsSync(statePath), true, 'expected daemon.state.json to exist after start');
  const state = JSON.parse(await readFile(statePath, 'utf-8'));
  const pidFromDaemon = Number(state?.pid);
  assert.ok(Number.isFinite(pidFromDaemon) && pidFromDaemon > 1, `expected pid in daemon.state.json, got ${pidFromDaemon}`);

  assert.equal(existsSync(runtimePath), true, 'expected stack.runtime.json to exist after daemon start');
  const runtime = JSON.parse(await readFile(runtimePath, 'utf-8'));
  const pidFromRuntime = Number(runtime?.processes?.daemonPid);
  assert.equal(pidFromRuntime, pidFromDaemon, `expected runtime daemonPid to match daemon.state.json pid`);

  const stopRes = await runHstack(['stack', 'daemon', fixture.stackName, 'stop', '--json'], { env: fixture.baseEnv });
  assertExitOk(stopRes, 'stack daemon stop');

  const runtimeAfter = JSON.parse(await readFile(runtimePath, 'utf-8'));
  assert.equal(runtimeAfter?.processes?.daemonPid, null, 'expected runtime processes.daemonPid to be cleared on stop');
});

test('hstack stack <name> daemon start works (stack name first)', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-stack-daemon-name-first-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName, includeNameFirst: true });

  const startRes = await runHstack(['stack', fixture.stackName, 'daemon', 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack <name> daemon start');
  assert.ok(!startRes.stdout.includes('[stack] unknown command'), `unexpected unknown command output\n${startRes.stdout}`);

  const logPath = join(fixture.stackCliHome, 'stub-daemon.log');
  const logText = await readLogText(logPath);
  assert.ok(logText.includes('start'), `expected stub daemon start to be called\n${logText}`);
});

test('hstack stack daemon start accepts server-scoped credentials without legacy access.key', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-stack-daemon-server-scoped-auth-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeServerScopedAuth({ cliHomeDir: fixture.stackCliHome, serverUrl: `http://127.0.0.1:${fixture.serverPort}` });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start with server-scoped credentials');
});

test('hstack stack daemon start rejects credentials scoped to a different server url', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-stack-daemon-wrong-server-auth-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeServerScopedAuth({ cliHomeDir: fixture.stackCliHome, serverUrl: 'http://127.0.0.1:4999' });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  const logPath = join(fixture.stackCliHome, 'stub-daemon.log');
  const logText = existsSync(logPath) ? await readLogText(logPath) : '';

  assert.ok(
    startRes.stdout.includes('"error": "auth_required"') || startRes.stdout.includes('"error":"auth_required"'),
    `expected auth_required response for mismatched server-scoped credentials\nstdout:\n${startRes.stdout}\nstderr:\n${startRes.stderr}\nlog:\n${logText}`
  );
  assert.ok(
    !logText.includes('start'),
    `expected daemon start to be blocked for mismatched server-scoped credentials\nstdout:\n${startRes.stdout}\nstderr:\n${startRes.stderr}\nlog:\n${logText}`
  );
});

test('hstack stack daemon start, restart and stop retire only the selected identity', async (t) => {
  const fixture = await createDaemonFixture(t, { prefix: 'hstack-daemon-retirement-identity-' });
  const identity = 'account-b';
  const identityHome = join(fixture.storageDir, fixture.stackName, 'cli-identities', identity);
  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await writeDummyAuth({ cliHomeDir: identityHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName, identity });
  const runtimePath = join(fixture.storageDir, fixture.stackName, 'stack.runtime.json');
  await recordStackRuntimeStart(runtimePath, { stackName: fixture.stackName, ownerPid: process.pid });
  const command = async (action, selectedIdentity = 'default') => {
    const result = await runHstack(['stack', 'daemon', fixture.stackName, action, '--source',
      `--identity=${selectedIdentity}`, '--json'], { env: fixture.baseEnv });
    assertExitOk(result, `daemon ${action} identity=${selectedIdentity}`);
  };
  const readPid = async home => Number(JSON.parse(await readFile(join(home, 'daemon.state.json'), 'utf8')).pid);
  await command('start');
  const defaultPid = await readPid(fixture.stackCliHome);
  await command('start', identity);
  assert.doesNotThrow(() => process.kill(defaultPid, 0), 'starting a named identity must preserve the default daemon');
  const firstNamedPid = await readPid(identityHome);
  await command('restart', identity);
  assert.doesNotThrow(() => process.kill(defaultPid, 0), 'restarting a named identity must preserve the default daemon');
  assert.throws(() => process.kill(firstNamedPid, 0), 'restart must retire its own previous daemon');
  const namedPid = await readPid(identityHome);

  // A stale bundle can lose all state publications while its process remains live.
  await rm(join(fixture.stackCliHome, 'daemon.state.json'));
  await rm(join(fixture.stackCliHome, 'servers'), { recursive: true, force: true });
  await recordStackRuntimeStart(runtimePath, { stackName: fixture.stackName, ownerPid: process.pid,
    processes: { daemonPid: namedPid, daemonPids: [defaultPid, namedPid] } });
  await command('restart');
  assert.throws(() => process.kill(defaultPid, 0), 'default restart must retire its stale recorded daemon');
  assert.doesNotThrow(() => process.kill(namedPid, 0), 'default restart must preserve the named daemon');
  const replacementDefaultPid = await readPid(fixture.stackCliHome);
  await command('stop', identity);
  assert.throws(() => process.kill(namedPid, 0), 'named stop must retire its own daemon');
  assert.doesNotThrow(() => process.kill(replacementDefaultPid, 0), 'named stop must preserve the default daemon');
});

test('named daemon start reports status through the retained source entry instead of checkout dist', async (t) => {
  const fixture = await createStackHappierCliCommandFixture(t, {
    prefix: 'hstack-named-source-status-',
    distIndexScript: 'throw Object.assign(new Error("stale checkout dist was used"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });\n',
    srcIndexScript: buildStubHappyCliScript(),
  });
  await startHome(t, fixture.serverPort);
  const identity = 'account-b';
  const identityHome = join(fixture.storageDir, fixture.stackName, 'cli-identities', identity);
  await writeDummyAuth({ cliHomeDir: identityHome });
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName, identity });
  const cliDir = fixture.path('retained source');
  const entrypoint = join(cliDir, 'happier.mjs');
  await mkdir(cliDir);
  await writeFile(entrypoint, buildStubHappyCliScript());
  await recordStackRuntimeStart(join(fixture.storageDir, fixture.stackName, 'stack.runtime.json'), {
    stackName: fixture.stackName, ownerPid: process.pid,
    sourceRuntimeLaunch: { entrypoint, cliDir, env: {} },
  });

  const result = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--source',
    `--identity=${identity}`, '--json'], { env: fixture.baseEnv });

  assert.match(await readLogText(join(identityHome, 'stub-daemon.log')), /^start$/m);
  assertExitOk(result, 'named daemon start using the retained CLI');
  assert.match(result.stdout, /"status":\s*"daemon: running"/);
});

test('hstack stack daemon <name> start/stop with --identity uses an isolated cli home dir', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-stack-daemon-identity-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  const identity = 'account-b';
  const identityHome = join(fixture.storageDir, fixture.stackName, 'cli-identities', identity);
  await writeDummyAuth({ cliHomeDir: identityHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName, identity });

  const startRes = await runHstack(
    ['stack', 'daemon', fixture.stackName, 'start', `--identity=${identity}`, '--json'],
    { env: fixture.baseEnv }
  );
  assertExitOk(startRes, 'stack daemon start with identity');

  const logPath = join(identityHome, 'stub-daemon.log');
  const logText = await readLogText(logPath);
  assert.ok(logText.includes('start'), `expected stub daemon start to be called in identity home\n${logText}`);

  const stopRes = await runHstack(
    ['stack', 'daemon', fixture.stackName, 'stop', `--identity=${identity}`, '--json'],
    { env: fixture.baseEnv }
  );
  assertExitOk(stopRes, 'stack daemon stop with identity');

  const logTextAfter = await readLogText(logPath);
  assert.ok(logTextAfter.includes('stop'), `expected stub daemon stop to be called for identity\n${logTextAfter}`);
});

const stoppedSession = { sessionId: 'session-a', result: { status: 'stopped' } };
for (const { name, running, retire, reply, expectedCode, expectedError } of [
  { name: 'plain stop preserves Sessions', running: true, retire: false, expectedCode: 0 },
  { name: 'retires a running identity', running: true, retire: true, expectedCode: 0,
    reply: { status: 'stopping', sessionResults: [stoppedSession] } },
  { name: 'recovers an offline identity before retiring', running: false, retire: true, expectedCode: 0,
    reply: { status: 'stopping', sessionResults: [stoppedSession] } },
  { name: 'preserves the daemon on incomplete retirement', running: true, retire: true, expectedCode: 1,
    expectedError: 'session_cleanup_incomplete',
    reply: { status: 'session_cleanup_incomplete', sessionResults: [
      stoppedSession,
      { sessionId: 'session-b', result: { status: 'incomplete', reason: 'runner_exit_timeout' } },
    ] } },
  { name: 'requires an explicit drain result', running: true, retire: true, expectedCode: 1,
    expectedError: 'product_result_missing', reply: { status: 'stopping' } },
  { name: 'rejects an empty successful product response', running: true, retire: true, expectedCode: 1,
    expectedError: 'product_result_missing', reply: null },
]) {
  test(`stack daemon retirement: ${name}`, async (t) => {
    const stubCli = buildStubHappyCliScript();
    const fixture = await createStackHappierCliCommandFixture(t, {
      prefix: 'hstack-daemon-session-drain-',
      distIndexScript: stubCli.trimStart(),
      srcIndexScript: stubCli,
    });
    await startHome(t, fixture.serverPort);
    const identity = 'account-b';
    const identityHome = join(fixture.storageDir, fixture.stackName, 'cli-identities', identity);
    const log = join(identityHome, 'daemon-stop-requests.jsonl');
    const runtimePath = join(fixture.storageDir, fixture.stackName, 'stack.runtime.json');
    const cliDir = fixture.path('retained-source');
    const entrypoint = join(cliDir, 'happier.mjs');
    await mkdir(cliDir);
    await writeFile(entrypoint, stubCli);
    await recordStackRuntimeStart(runtimePath, {
      stackName: fixture.stackName, ownerPid: process.pid, sourceRuntimeLaunch: { entrypoint, cliDir, env: {} },
    });
    await writeDummyAuth({ cliHomeDir: identityHome });
    const env = {
      ...fixture.baseEnv,
      HAPPIER_TEST_SESSION_DRAIN_FIXTURE: JSON.stringify({ log, result: reply }),
    };
    registerDaemonCleanup(t, { env, stackName: fixture.stackName, identity });
    const command = (action, ...options) => runHstack(
      ['stack', 'daemon', fixture.stackName, action, '--source', `--identity=${identity}`, '--json', ...options], { env },
    );
    const statePath = join(identityHome, 'daemon.state.json');
    if (running) {
      assertExitOk(await command('start'), 'start fixture identity');
    } else {
      await recordStackRuntimeDaemonDesiredState(runtimePath, 'stopped', { cliIdentity: identity });
      assert.equal(existsSync(statePath), false);
    }

    const result = await command('stop', ...(retire ? ['--retire'] : []));

    assert.equal(result.code, expectedCode, result.stdout + result.stderr);
    const requests = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(requests, [retire ? { stopSessions: true } : {}]);
    const outcome = JSON.parse(result.stdout);
    assert.equal(outcome.ok, expectedCode === 0);
    assert.equal(outcome.retired, retire ? expectedCode === 0 : undefined);
    assert.equal(outcome.error, expectedError);
    assert.deepEqual(outcome.sessionResults, reply?.sessionResults);
    if (expectedError === 'session_cleanup_incomplete') {
      const { pid } = JSON.parse(await readFile(statePath, 'utf8'));
      assert.doesNotThrow(() => process.kill(pid, 0), 'incomplete cleanup must leave the daemon running');
    }
  });
}

test('hstack stack daemon <name> start with --identity accepts stack-stable server-scoped credentials', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-stack-daemon-identity-scoped-auth-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  const identity = 'account-b';
  const identityHome = join(fixture.storageDir, fixture.stackName, 'cli-identities', identity);
  const scopedEnv = {
    ...fixture.baseEnv,
    HAPPIER_ACTIVE_SERVER_ID: buildStackStableScopeId({ stackName: fixture.stackName, cliIdentity: identity }),
  };
  await writeServerScopedAuth({
    cliHomeDir: identityHome,
    serverUrl: `http://127.0.0.1:${fixture.serverPort}`,
    env: scopedEnv,
  });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName, identity });

  const startRes = await runHstack(
    ['stack', 'daemon', fixture.stackName, 'start', `--identity=${identity}`, '--json'],
    { env: fixture.baseEnv }
  );
  assertExitOk(startRes, 'stack daemon start with identity-scoped auth');

  const logPath = join(identityHome, 'stub-daemon.log');
  const logText = await readLogText(logPath);
  assert.ok(logText.includes('start'), `expected stub daemon start to be called in identity home\n${logText}`);
});

test('named recovery sign-in is usable by daemon start with URL-scoped credentials and a separate public Home', async t => {
  const identity = 'account-b';
  const token = 'named-recovery-fixture';
  const server = createServer((request, response) => {
    const isProfile = request.url?.startsWith('/v1/account/profile');
    const needsAuth = isProfile || request.url?.startsWith('/v2/sessions');
    const authorized = request.headers.authorization === `Bearer ${token}`;
    response.writeHead(needsAuth && !authorized ? 401 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(isProfile ? { id: 'fixture-account' } : { status: 'ok', service: 'happier-server' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const serverPort = server.address().port;
  const serverUrl = `http://127.0.0.1:${serverPort}`;
  const cliFixtureSource = `
      if (process.argv[2] === 'auth') {
        const { resolveServerSelection } = await import(${JSON.stringify(new URL('../../cli/src/configuration/serverSelection.ts', import.meta.url).href)});
        const { mkdir, readFile, writeFile } = await import('node:fs/promises');
        const { dirname, join } = await import('node:path');
        const serversDir = join(process.env.HAPPIER_HOME_DIR, 'servers');
        const selection = resolveServerSelection({
          persisted: null,
          serversDir,
          envServerUrl: process.env.HAPPIER_SERVER_URL,
          envPublicServerUrl: process.env.HAPPIER_PUBLIC_SERVER_URL,
          envLocalServerUrl: process.env.HAPPIER_LOCAL_SERVER_URL,
          envActiveServerId: process.env.HAPPIER_ACTIVE_SERVER_ID,
        });
        const credentialPath = join(serversDir, selection.activeServerId, 'access.key');
        if (process.argv[3] === 'recovery-key') {
          // The disposable sign-in supplies a bearer at the CLI's actual selected path.
          for await (const chunk of process.stdin) { /* drain the fixture input */ }
          await mkdir(dirname(credentialPath), { recursive: true });
          await writeFile(credentialPath, JSON.stringify({ token: ${JSON.stringify(token)} }));
        } else {
          const credentials = await readFile(credentialPath, 'utf8').then(JSON.parse).catch(error => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          const authenticated = credentials && (await fetch(new URL('/v1/account/profile', selection.apiServerUrl), {
            headers: { authorization: 'Bearer ' + credentials.token },
          })).ok;
          console.log(JSON.stringify(authenticated
            ? { v: 1, ok: true, kind: 'auth_status', data: { authenticated: true, serverId: selection.activeServerId } }
            : { v: 1, ok: false, kind: 'auth_status', error: { code: 'not_authenticated', credentialState: 'missing' } }));
          process.exitCode = authenticated ? 0 : 1;
        }
        process.exit(process.exitCode ?? 0);
      }
      ${buildStubHappyCliScript()}
    `;
  const fixture = await createStackHappierCliCommandFixture(t, { serverPort, distIndexScript: cliFixtureSource });
  const publicServerUrl = 'https://named-recovery-fixture.invalid';
  const sourceRegistrar = new URL('../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href;
  await writeFile(fixture.envPath,
    `HAPPIER_SERVER_URL=${serverUrl}\nHAPPIER_PUBLIC_SERVER_URL=${publicServerUrl}\nHAPPIER_STACK_DISABLE_STABLE_SCOPE=1\nNODE_OPTIONS=--import=${sourceRegistrar}\nTSX_TSCONFIG_PATH=${fileURLToPath(new URL('../../cli/tsconfig.runtime.json', import.meta.url))}\n`,
    { flag: 'a' });
  const env = {
    ...fixture.baseEnv,
    ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root }),
    HAPPIER_STACK_HOME_DIR: fixture.homeDir,
    HAPPIER_STACK_STORAGE_DIR: fixture.storageDir,
    HAPPIER_STACK_WORKSPACE_DIR: fixture.workspaceDir,
    HAPPIER_STACK_REPO_DIR: fixture.monoRoot,
  };
  const login = await runNode(
    [join(rootDir, 'bin', 'hstack.mjs'), 'stack', 'auth', fixture.stackName, 'login', `--identity=${identity}`, '--recovery-key-stdin', '--no-open'],
    { cwd: rootDir, env, input: 'fixture recovery input' },
  );
  assertExitOk(login, 'named recovery sign-in');
  const cliHomeDir = join(fixture.storageDir, fixture.stackName, 'cli-identities', identity);
  const scope = resolveStackCredentialPaths({ cliHomeDir, serverUrl, env: {} });
  assert.match(scope.activeServerId, /^env_/);
  assert.ok(existsSync(scope.serverScopedPath), 'login wrote the internal Home URL scope');

  const bundleDir = fixture.path('retained-daemon');
  const cliDir = join(bundleDir, 'apps', 'cli');
  const entrypoint = join(cliDir, 'src', 'happier.mjs');
  await mkdir(dirname(entrypoint), { recursive: true });
  await writeFile(entrypoint, cliFixtureSource);
  const sourceRuntimeLaunch = { entrypoint, cliDir, env: {} };
  await writeFile(join(bundleDir, 'source-bundle.json'), JSON.stringify({
    identity: 'fixture-daemon', ...sourceRuntimeLaunch, runtimeDependencyClosure: { captured: true },
  }));
  const stackDir = join(fixture.storageDir, fixture.stackName);
  await mkdir(join(stackDir, 'source-runtime'));
  await writeFile(join(stackDir, 'source-runtime', 'selected-daemon.json'), JSON.stringify({ entrypoint }));
  await recordStackRuntimeStart(join(stackDir, 'stack.runtime.json'), {
    stackName: fixture.stackName, ownerPid: process.pid,
    sourceRuntimeLaunch,
  });
  try {
    const start = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--source', `--identity=${identity}`, '--json'], { env });
    assertExitOk(start, `daemon start with the login credential in ${scope.activeServerId}`);
    const result = JSON.parse(start.stdout.slice(start.stdout.lastIndexOf('\n{') + 1));
    assert.equal(result.ok, true);
    assert.match(result.status, /daemon: running/);
  } finally {
    const stop = await runHstack(['stack', 'daemon', fixture.stackName, 'stop', `--identity=${identity}`, '--json'], { env });
    if (stop.code) t.diagnostic(`fixture daemon stop exited ${stop.code}`);
  }
});

test('hstack daemon status targets main stack', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-main-daemon-shortcut-',
    stackName: 'main',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start (main)');

  const statusRes = await runHstack(['daemon', 'status', '--json'], { env: fixture.baseEnv });
  assertExitOk(statusRes, 'daemon status shortcut');

  const logPath = join(fixture.stackCliHome, 'stub-daemon.log');
  const logText = await readLogText(logPath);
  assert.ok(logText.includes('status'), `expected stub daemon status to be called\n${logText}`);
});

test('hstack stack daemon <name> status does not include global process inventory', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-daemon-status-scope-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start for scoped status');

  const statusRes = await runHstack(['stack', 'daemon', fixture.stackName, 'status', '--json'], { env: fixture.baseEnv });
  assertExitOk(statusRes, 'stack daemon status');

  const parsed = JSON.parse(statusRes.stdout.trim());
  const statusText = String(parsed?.status ?? '');
  assert.equal(
    statusText.includes('🔍 All Happier CLI Processes'),
    false,
    `expected stack-scoped daemon status to omit global process inventory\n${statusText}`
  );
});

test('hstack stack daemon <name> status diagnoses a source stack even when caller requires runtime snapshots', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-daemon-status-source-runtime-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const statusRes = await runHstack(['stack', 'daemon', fixture.stackName, 'status', '--json'], {
    env: {
      ...fixture.baseEnv,
      HAPPIER_STACK_RUNTIME_MODE: 'require',
    },
  });
  assertExitOk(statusRes, 'stack daemon status with source stack and caller-required runtime');

  const parsed = JSON.parse(statusRes.stdout.trim());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.action, 'status');
  assert.match(String(parsed.status ?? ''), /daemon: stopped/i);
});

test('hstack stack daemon <name> status falls back when cli dist entrypoint is missing', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-daemon-status-fallback-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start for fallback status');

  const distEntrypoint = join(fixture.baseEnv.HAPPIER_STACK_WORKSPACE_DIR, 'happier', 'apps', 'cli', 'dist', 'index.mjs');
  await rm(distEntrypoint, { force: true });

  const statusRes = await runHstack(['stack', 'daemon', fixture.stackName, 'status', '--json'], { env: fixture.baseEnv });
  assertExitOk(statusRes, 'stack daemon status fallback');

  const parsed = JSON.parse(statusRes.stdout.trim());
  const statusText = String(parsed?.status ?? '');
  assert.ok(
    statusText.includes('Fallback status used because CLI dist entrypoint is missing'),
    `expected fallback marker in daemon status output\n${statusText}`
  );
  assert.ok(
    statusText.includes('Daemon Status'),
    `expected daemon status section in fallback output\n${statusText}`
  );
});

test('hstack stack daemon <name> status falls back when cli dist entrypoint import graph is incomplete', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-daemon-status-incomplete-import-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();
  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start for incomplete-import fallback status');

  const distDir = join(fixture.baseEnv.HAPPIER_STACK_WORKSPACE_DIR, 'happier', 'apps', 'cli', 'dist');
  await writeFile(join(distDir, 'broken-export.mjs'), 'export const present = true;\n', 'utf-8');
  await writeFile(
    join(distDir, 'index.mjs'),
    "import { missing } from './broken-export.mjs';\nconsole.log(missing);\n",
    'utf-8',
  );

  const statusRes = await runHstack(['stack', 'daemon', fixture.stackName, 'status', '--json'], { env: fixture.baseEnv });
  assertExitOk(statusRes, 'stack daemon status incomplete-import fallback');

  const parsed = JSON.parse(statusRes.stdout.trim());
  const statusText = String(parsed?.status ?? '');
  assert.ok(
    statusText.includes('Fallback status used because CLI dist entrypoint is missing'),
    `expected fallback marker in daemon status output\n${statusText}`
  );
  assert.ok(
    statusText.includes('Daemon Status'),
    `expected daemon status section in incomplete-import fallback output\n${statusText}`
  );
});

test('hstack stack daemon <name> start uses runtime server port when env port is missing', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-stack-daemon-runtime-port-',
    stackName: 'exp-test',
    serverPort: 4101,
    withHome: false,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });

  // Write a stack env *without* HAPPIER_STACK_SERVER_PORT so the command must fall back to runtime state.
  await fixture.writeStackEnv({ port: '' });

  // Create a runtime state file that indicates the stack server is running on fixture.serverPort.
  const serverStub = spawnTestProcess(process.execPath, ['-e', `
    require('node:http').createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end('{"status":"ok"}');
    }).listen(${fixture.serverPort}, '127.0.0.1', () => process.send({ ready: true }));
  `], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      ...fixture.baseEnv,
      HAPPIER_STACK_STACK: fixture.stackName,
      HAPPIER_STACK_ENV_FILE: join(fixture.storageDir, fixture.stackName, 'env'),
      HAPPIER_STACK_CLI_HOME_DIR: fixture.stackCliHome,
    },
  });
  t.after(() => {
    try {
      serverStub.kill('SIGTERM');
    } catch {
      // ignore
    }
  });
  await Promise.race([
    once(serverStub, 'message'),
    once(serverStub, 'exit').then(() => { throw new Error('Owned server fixture exited before listening'); }),
  ]);

  const runtimePath = join(fixture.storageDir, fixture.stackName, 'stack.runtime.json');
  await recordStackRuntimeStart(runtimePath, {
    stackName: fixture.stackName,
    ports: { server: fixture.serverPort },
    processes: { serverPid: serverStub.pid },
  });

  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start uses runtime port');

  const logPath = join(fixture.stackCliHome, 'stub-daemon.log');
  const logText = await readLogText(logPath);
  assert.ok(
    logText.includes(`server_url=http://127.0.0.1:${fixture.serverPort}`),
    `expected daemon env to target runtime port ${fixture.serverPort}\n${logText}`
  );
});

test('hstack stack daemon <name> start uses explicit HAPPIER_SERVER_URL when env port and runtime port are missing', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happy-stacks-stack-daemon-explicit-server-url-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });

  const explicitPort = await reserveUnusedPort(fixture.serverPort + 9);
  await startHome(t, explicitPort);
  const envPath = join(fixture.storageDir, fixture.stackName, 'env');
  await mkdir(dirname(envPath), { recursive: true });
  await writeFile(
    envPath,
    [
      `HAPPIER_STACK_REPO_DIR=${fixture.baseEnv.HAPPIER_STACK_WORKSPACE_DIR}/happier`,
      `HAPPIER_STACK_CLI_HOME_DIR=${fixture.stackCliHome}`,
      `HAPPIER_SERVER_URL=http://127.0.0.1:${explicitPort}`,
      `HAPPIER_WEBAPP_URL=http://happier-exp-test.localhost:${explicitPort}`,
      '',
    ].join('\n'),
    'utf-8'
  );

  registerDaemonCleanup(t, { env: fixture.baseEnv, stackName: fixture.stackName });

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: fixture.baseEnv });
  assertExitOk(startRes, 'stack daemon start uses explicit HAPPIER_SERVER_URL');

  const logPath = join(fixture.stackCliHome, 'stub-daemon.log');
  const logText = await readLogText(logPath);
  assert.ok(
    logText.includes(`server_url=http://127.0.0.1:${explicitPort}`),
    `expected daemon env to target explicit HAPPIER_SERVER_URL port ${explicitPort}\n${logText}`
  );
});

test('hstack stack daemon <name> restart reuses persisted direct-peer topology env', async (t) => {
  const fixture = await createStartableRuntimeSnapshotFixture(t, { stackName: 'daemon-direct-peer' });

  const topologyEnv = {
    ...fixture.env,
    HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_BIND_PORT: '13378',
    HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED: 'true',
    HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED: 'true',
  };

  const startRes = await runHstack(['stack', 'daemon', fixture.stackName, 'start', '--json'], { env: topologyEnv });
  assertExitOk(startRes, 'stack daemon start with direct-peer topology env');

  const envPath = join(fixture.stackDir, 'env');
  const envTextAfterStart = await readFile(envPath, 'utf-8');
  assert.match(envTextAfterStart, /HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_BIND_PORT=13378/);
  assert.match(envTextAfterStart, /HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED=true/);
  assert.match(envTextAfterStart, /HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED=true/);

  const logPath = join(fixture.cliHomeDir, 'runtime-daemon.log');
  const logTextAfterStart = await readLogText(logPath);
  assert.match(logTextAfterStart, /direct_peer_bind_port=13378/);
  assert.match(logTextAfterStart, /direct_peer_feature_enabled=true/);
  assert.match(logTextAfterStart, /direct_peer_server_enabled=true/);

  const readDaemonState = () => checkDaemonStatePingAware(fixture.cliHomeDir, { serverUrl: fixture.baseUrl, env: fixture.env });
  const initialState = await readDaemonState();
  assert.equal(initialState.status, 'running');
  const restartRes = await runHstack(['stack', 'daemon', fixture.stackName, 'restart', '--json'], { env: fixture.env });
  assertExitOk(restartRes, 'stack daemon restart with persisted direct-peer topology env');

  const restartedState = await readDaemonState();
  assert.equal(restartedState.status, 'running');
  assert.notEqual(restartedState.pid, initialState.pid, `expected a successor daemon process\n${restartRes.stdout}\n${restartRes.stderr}`);
  const restartLogText = await readLogText(logPath);
  const appendedLog = restartLogText.slice(logTextAfterStart.length);
  assert.match(appendedLog, /direct_peer_bind_port=13378/);
  assert.match(appendedLog, /direct_peer_feature_enabled=true/);
  assert.match(appendedLog, /direct_peer_server_enabled=true/);
});

test('hstack stack auth <name> login --identity=<name> --print prints identity-scoped HAPPIER_HOME_DIR', async (t) => {
  const fixture = await createDaemonFixture(t, {
    prefix: 'happier-stack-auth-identity-',
    stackName: 'exp-test',
    serverPort: 4101,
  });

  const identity = 'account-b';
  await writeDummyAuth({ cliHomeDir: fixture.stackCliHome });
  await fixture.writeStackEnv();

  const res = await runHstack(
    [
      'stack',
      'auth',
      fixture.stackName,
      'login',
      `--identity=${identity}`,
      '--no-open',
      '--print',
      '--json',
    ],
    { env: fixture.baseEnv }
  );
  assertExitOk(res, 'stack auth login --identity --print');

  const parsed = JSON.parse(res.stdout.trim());
  assert.equal(parsed?.cliIdentity, identity);
  assert.ok(
    parsed?.cmd?.includes(`HAPPIER_HOME_DIR="${join(fixture.storageDir, fixture.stackName, 'cli-identities', identity)}"`),
    `expected printed cmd to include identity home dir\n${parsed?.cmd}`
  );
  assert.ok(parsed?.cmd?.includes('--no-open'), `expected printed cmd to include --no-open\n${parsed?.cmd}`);
});
