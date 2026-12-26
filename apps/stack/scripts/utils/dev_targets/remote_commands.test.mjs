// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { LONG_LIVED_SSH_SERVER_ALIVE } from './ssh_liveness.mjs';
import { createServer } from 'node:http';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { buildWorkerFixtureEnv } from '../../testkit/core/build_lock_fixture.mjs';


import { buildStackStableScopeId } from '../auth/stable_scope_id.mjs';
import { parseArgs } from '../cli/args.mjs';
import { resolveSourceQaUiMode } from '../../runtime/shared/borrowed_expo.mjs';
import { buildServerRuntimeEnv } from '../server/server_env.mjs';
import { parseEnvToObject } from '../env/dotenv.mjs';
import { resolveStackServerEndpoint } from '../server/urls.mjs';
import * as commandPolicy from './remote_commands.mjs';
import { inspectWorkerDiskBudget } from './worker_disk_budget.mjs';
import {
  buildRemoteCancelCommand, buildRemoteExecCommand, buildRemoteDoctorCommand,
  buildRemoteDaemonReadinessProbeCommand, buildRemoteStackRetirementProbeCommand, buildRemoteStackStopCommand,
  buildRemoteStackCommand, buildRemoteStackHappierCommand, buildRemoteStackOperationCommand,
  buildRemoteRuntimeSnapshotProbeCommand, buildRemoteEnsureDirectoriesCommand, buildRemoteInstallCredentialCommand,
  buildSshForwardArgs, buildSshWorkerArgs, resolveRemoteStackStatePaths, resolveRemoteServerRuntimeConfig,
} from './remote_commands.mjs';

const executionId = '018f0f52-5fe8-7a9f-8ef5-f81f20572791';

function projectedStackEnv(input) {
  return JSON.parse(Buffer.from(input.trim(), 'base64').toString('utf8')).frame.lines.join('\n');
}

function windowsStackScript(input) {
  return JSON.parse(Buffer.from(input, 'base64').toString('utf8')).startupScript;
}

function runRemoteStackFixture({ command, input }, options) {
  const result = execFileAsync('/bin/bash', ['-c', command], options);
  result.child.stdin.on('error', () => {});
  result.child.stdin.end(input);
  return result;
}

test('runtime worker SSH sessions cannot attach to a saturated shared master',
  { skip: process.platform === 'win32' }, async t => {
    const { root } = await createTempFixture(t, { prefix: 'hstack-worker-ssh-' });
    const config = join(root, 'ssh.config');
    await writeFile(config, `Host worker.fixture\n  HostName 192.0.2.1\n  ControlMaster auto\n  ControlPersist 600\n  ControlPath ${join(root, 'shared-master')}\n`);
    for (const platform of ['posix', 'windows']) {
      const args = buildSshWorkerArgs({ ssh: 'worker.fixture', platform }, {
        sshArgs: ['-F', config], remoteCommand: 'unused',
      });
      // OpenSSH's configuration evaluator is the real process boundary. -G
      // never connects, so an existing fleet master cannot be disturbed.
      const { stdout } = await promisify(execFile)('ssh', ['-G', ...args]);
      assert.match(stdout, /^hostname 192\.0\.2\.1$/m);
      assert.match(stdout, /^controlmaster false$/m);
      assert.match(stdout, new RegExp(`^serveraliveinterval ${LONG_LIVED_SSH_SERVER_ALIVE.intervalSeconds}$`, 'm'));
      assert.match(stdout, new RegExp(`^serveralivecountmax ${LONG_LIVED_SSH_SERVER_ALIVE.countMax}$`, 'm'));
      assert.doesNotMatch(stdout, /^controlpath (?!none$).+$/m);
      assert.match(stdout, platform === 'windows' ? /^requesttty false$/m : /^requesttty force$/m);
    }
  });

test('retained daemon-only connection survives an exited native worker for recovery',
  { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
    const { root } = await createTempFixture(t, { prefix: 'hstack-retained-daemon-connection-' });
    const repoDir = join(root, 'repo');
    const target = { name: 'native', platform: 'posix', ssh: 'fixture', repoDir,
      cliHomeDir: join(root, 'state', 'cli') };
    const stackName = 'agent-qa-native-connection';
    const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'source-snapshot' });
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ status: 'ok' }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
    const port = server.address().port;
    const serverUrl = ['http:', '', `127.0.0.1:${port}`].join('/');
    const signingOrigin = ['https:', '', 'signing.example.test'].join('/');
    await mkdir(join(repoDir, 'apps/stack/bin'), { recursive: true });
    await mkdir(join(repoDir, 'apps/stack/scripts/utils/env'), { recursive: true });
    await mkdir(join(repoDir, 'apps/stack/scripts/utils/dev_targets'), { recursive: true });
    await mkdir(join(repoDir, 'packages/cli-common'), { recursive: true });
    await mkdir(paths.stackBaseDir, { recursive: true });
    await writeFile(join(root, 'controller-env'), `HAPPIER_STACK_REPO_DIR=${repoDir}\n`);
    // Only the launched native processes are substituted: the worker exits
    // without runtime publication, while the real producer and env writer run.
    await writeFile(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs'), '');
    await writeFile(join(repoDir, 'apps/stack/bin/hstack.mjs'), 'process.exitCode = 0;\n');
    await writeFile(join(repoDir, 'apps/stack/scripts/utils/dev_targets/runtime_observer.mjs'), 'process.exitCode = 0;\n');
    await writeFile(join(repoDir, 'apps/stack/scripts/utils/env/env_file.mjs'),
      `export { ensureEnvFileMutated } from ${JSON.stringify(new URL('../env/env_file.mjs', import.meta.url).href)};\n`);
    const invocation = buildRemoteStackCommand(target, {
      stackName, runtimeMode: 'source-snapshot',
      services: { server: false, daemon: true, expo: false },
      serverUrl, publicServerUrl: serverUrl, remoteServerPort: port,
      canonicalServerUrl: signingOrigin,
      env: { HAPPIER_STACK_ENV_FILE: join(root, 'controller-env') },
    });
    await runRemoteStackFixture(invocation, { cwd: repoDir, env: process.env });
    const nativeEnv = parseEnvToObject(await readFile(paths.stackEnvPath, 'utf8'));
    assert.equal(nativeEnv.HAPPIER_CANONICAL_SERVER_URL === signingOrigin, true,
      'a daemon-only native client must receive the controller URL owner decision');
    const endpoint = await resolveStackServerEndpoint({ stackName, runtimeState: null, env: {
      ...nativeEnv, HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_STORAGE_DIR: paths.stackStorageDir,
      HAPPIER_STACK_ENV_FILE: paths.stackEnvPath,
    } });
    assert.equal(endpoint.port, port, 'recovery must use the producer-selected forwarded listener after native exit');
    const response = await fetch(new URL('/health', endpoint.internalServerUrl));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, 'ok');
    const { input: windowsInput } = buildRemoteStackCommand({ ...target, platform: 'windows',
      repoDir: 'C:/fixture/repo', cliHomeDir: 'C:/fixture/state/cli' }, {
      stackName, runtimeMode: 'source-snapshot',
      services: { server: false, daemon: true, expo: false },
      serverUrl, publicServerUrl: serverUrl, remoteServerPort: port, env: {},
      canonicalServerUrl: signingOrigin,
    });
    const windowsProjection = projectedStackEnv(windowsInput);
    assert.ok(windowsProjection.includes(`HAPPIER_STACK_SERVER_PORT=${port}`));
    assert.equal(windowsProjection.includes(`HAPPIER_CANONICAL_SERVER_URL=${signingOrigin}`), true);
  });

test('materialization admits measured additional writes without charging resident inputs', async () => {
  const requiredAdditionalBytes = 2_000;
  const minimumFreeBytes = 1_000;
  for (const [availableBytes, fits] of [[2_999, false], [3_000, true], [3_001, true]]) {
    const options = { repoDir: '/fixture/repo', cacheBaseDir: '/fixture/cache', commandClass: 'dependency-install',
      minimumFreeBytes, observeFilesystem: () => ({ device: 'fixture', availableBytes, totalBytes: 10_000 }) };
    assert.equal((await inspectWorkerDiskBudget({ ...options, requiredAdditionalBytes })).admitted, fits);
    assert.equal((await inspectWorkerDiskBudget(options)).admitted, true);
  }
});

test('managed pnpm remains visible to remote commands without dependency bootstrap', {
  skip: process.platform === 'win32' ? 'Exercises the POSIX worker executable boundary' : false,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-managed-pnpm-path-' });
  const binDir = fixture.path('worker', 'cache', 'pnpm-toolchain', 'bin');
  await mkdir(binDir, { recursive: true });
  await writeFile(join(binDir, 'pnpm'), '#!/bin/sh\nprintf "12.14.0\\n"\n', { mode: 0o755 });
  const target = { platform: 'posix', cliHomeDir: fixture.path('worker'), remotePath: [] };
  const result = spawnSync('/bin/sh', ['-c', commandPolicy.prependRemotePath(target, 'pnpm --version')], {
    encoding: 'utf8', env: { PATH: fixture.path('empty-path') },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '12.14.0');
});

const posix = {
  name: 'linux',
  platform: 'posix',
  ssh: 'happier-stack-linux',
  repoDir: '/home/dev/Happier repo',
  cliHomeDir: '/home/dev/.happier/dev linux',
  remoteServerPort: null,
};

const windows = {
  name: 'windows',
  platform: 'windows',
  ssh: 'happier-stack-windows',
  repoDir: 'C:/Users/test qa/Happier',
  cliHomeDir: 'C:/Users/test qa/.happier/windows',
  remoteServerPort: 43105,
};

const execFileAsync = promisify(execFile);

test('remote credential seeding preserves an enrolled credential across repeated starts', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-auth-seed-' });
  const target = { ...posix, cliHomeDir: fixture.path('remote cli') };
  const { cliHomeDir, activeServerId } = resolveRemoteStackStatePaths(target, { stackName: 'agent-qa', runtimeMode: 'source-snapshot' });
  const finalPath = join(cliHomeDir, 'servers', activeServerId, 'access.key');
  const stagedPath = join(cliHomeDir, '.access-key-agent-qa.tmp');
  const token = suffix => `header.${Buffer.from(JSON.stringify({ sub: 'qa-account' })).toString('base64url')}.${suffix}`;
  await mkdir(join(cliHomeDir, 'servers', activeServerId), { recursive: true });
  const command = buildRemoteInstallCredentialCommand(target, { stagedPath, finalPath });
  for (const enrolledToken of [token('enrolled'), 'opaque-enrollment']) {
    const enrolled = JSON.stringify({ token: enrolledToken, encryption: { publicKey: Buffer.alloc(32, 1).toString('base64'), machineKey: Buffer.alloc(32, 2).toString('base64') } });
    await writeFile(finalPath, enrolled, { mode: 0o600 });
    for (const seedToken of [token('older-seed'), 'opaque-controller']) {
      await writeFile(stagedPath, JSON.stringify({ token: seedToken, secret: Buffer.alloc(32, 3).toString('base64') }));
      await execFileAsync('/bin/bash', ['-c', command]);
      assert.equal(readFileSync(finalPath, 'utf8'), enrolled, 'startup must preserve enrollment unless both Account subjects are known and differ');
      assert.equal(existsSync(stagedPath), false, 'unused staged credentials must be retired');
    }
  }
});

test('remote credential seeding adopts a changed controller Account and preserves its next enrollment', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-auth-account-switch-' });
  const target = { ...posix, cliHomeDir: fixture.path('remote cli') };
  const { cliHomeDir, activeServerId } = resolveRemoteStackStatePaths(target, { stackName: 'agent-qa', runtimeMode: 'source-snapshot' });
  const finalPath = join(cliHomeDir, 'servers', activeServerId, 'access.key');
  const stagedPath = join(cliHomeDir, '.access-key-agent-qa.tmp');
  const credential = (accountId, signature) => JSON.stringify({
    token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.${signature}`,
    encryption: { publicKey: Buffer.alloc(32, 1).toString('base64'), machineKey: Buffer.alloc(32, 2).toString('base64') },
  });
  await mkdir(join(cliHomeDir, 'servers', activeServerId), { recursive: true });
  await writeFile(finalPath, credential('previous-account', 'enrolled'), { mode: 0o600 });
  const seed = credential('replacement-account', 'controller');
  await writeFile(stagedPath, seed);
  const command = buildRemoteInstallCredentialCommand(target, { stagedPath, finalPath });
  await execFileAsync('/bin/bash', ['-c', command]);
  assert.equal(readFileSync(finalPath, 'utf8'), seed, 'the next start must adopt the controller Account change');
  assert.equal((await stat(finalPath)).mode & 0o777, 0o600);
  assert.equal(existsSync(stagedPath), false);

  const enrolled = credential('replacement-account', 'remote-enrolled');
  await writeFile(finalPath, enrolled);
  await writeFile(stagedPath, seed);
  await execFileAsync('/bin/bash', ['-c', command]);
  assert.equal(readFileSync(finalPath, 'utf8'), enrolled, 'same-Account restarts must preserve the new remote enrollment');
  assert.equal(existsSync(stagedPath), false);
});

test('remote credential seeding initializes missing or empty target credentials privately', { skip: process.platform === 'win32' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-auth-initial-seed-' });
  const target = { ...posix, cliHomeDir: fixture.path('remote cli') };
  const { cliHomeDir, activeServerId } = resolveRemoteStackStatePaths(target, { stackName: 'agent-qa' });
  const finalPath = join(cliHomeDir, 'servers', activeServerId, 'access.key');
  const stagedPath = fixture.path('staged credential');
  const seed = JSON.stringify({ token: 'qa-seed', secret: Buffer.alloc(32, 3).toString('base64') });
  const command = buildRemoteInstallCredentialCommand(target, { stagedPath, finalPath });
  for (const empty of [false, true]) {
    if (empty) await writeFile(finalPath, '');
    await writeFile(stagedPath, seed);
    await execFileAsync('/bin/bash', ['-c', command]);
    assert.deepEqual(JSON.parse(readFileSync(finalPath, 'utf8')), JSON.parse(seed));
    assert.equal((await stat(finalPath)).mode & 0o777, 0o600);
    assert.equal(existsSync(stagedPath), false);
  }
});

test('remote narrow stack operations keep literal CLI arguments and retained stack scope on POSIX and Windows', () => {
  for (const target of [posix, windows]) {
    for (const operation of ['happier', 'daemon', 'build']) {
      const options = { stackName: 'agent-qa', runtimeMode: 'source-snapshot',
        passthrough: ['--identity=account-b', '--runtime', '--', 'actions', 'get', "widget's $literal; --json"] };
      const raw = operation === 'happier' ? buildRemoteStackHappierCommand(target, options)
        : buildRemoteStackOperationCommand(target, { ...options, operation });
      const command = target.platform === 'windows' ? Buffer.from(raw.split(' ').at(-1), 'base64').toString('utf16le') : raw;
      assert.ok(command.includes(`stack ${operation}`));
      assert.ok(command.includes('/stack-state/agent-qa/cli'));
      assert.ok(command.includes('--identity=account-b'));
      assert.match(command, /HAPPIER_DEV_TARGET_EXECUTION/);
      assert.doesNotMatch(command, /stack (start|dev|new|stop)|stack env/);
      if (target.platform === 'windows') {
        assert.ok(command.includes("'widget''s $literal; --json'"));
        assert.match(command, /exit \$LASTEXITCODE/);
      } else {
        // Both the SSH shell and its bash payload must retain this argument literally.
        assert.ok(command.includes('$literal; --json'));
        assert.match(command, new RegExp(`exec node .*stack ${operation}`));
      }
    }
  }
});

test('source snapshot remote commands retain the QA stack home and start source without watching on both platforms', () => {
  for (const target of [posix, windows]) {
    const options = {
      stackName: 'agent-qa', runtimeMode: 'source-snapshot',
      services: { server: false, expo: false, daemon: true },
      serverUrl: 'http://127.0.0.1:43001', publicServerUrl: 'http://127.0.0.1:3005',
      env: { HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-producer' },
    };
    assert.deepEqual(resolveRemoteStackStatePaths(target, options), resolveRemoteStackStatePaths(target, { ...options, runtimeMode: 'controlled' }));
    const { command: invocation, input } = buildRemoteStackCommand(target, options);
    const command = target.platform === 'windows' ? windowsStackScript(input) : invocation;
    assert.match(command, /stack start/);
    assert.match(command, /--runtime=.*source/);
    assert.match(projectedStackEnv(input), /HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK=repo-producer/,
      'native workers must preserve the controller repository producer authority');
    assert.match(command, /--restart/,
      'an initial remote source launch must activate current source before native readiness can admit it');
    assert.doesNotMatch(command, /--reuse-source-runtime/,
      'only recovery may satisfy readiness from the previously selected source');
    assert.match(command, /--no-dev-targets/);
    assert.match(command, /--no-browser/);
    assert.match(command, /--background/, 'SSH observes a detached Stack owner, so session loss cannot trigger owner-death cleanup');
    assert.doesNotMatch(command, /--from-start/, 'late observation must not replay old preparation phases after readiness');
    assert.match(command, /--no-server/);
    assert.match(command, /--no-ui/);
    assert.doesNotMatch(command, /stack dev|--watch/);
    assert.doesNotMatch(command, /corepack|yarn/);
    assert.match(command, /apps\/stack\/bin\/hstack\.mjs/);
    const stopInvocation = buildRemoteStackStopCommand(target, options);
    const stopCommand = target.platform === 'windows' ? Buffer.from(stopInvocation.split(' ').at(-1), 'base64').toString('utf16le') : stopInvocation;
    assert.doesNotMatch(stopCommand, /corepack|yarn/);
    assert.match(stopCommand, /apps\/stack\/bin\/hstack\.mjs/);
    const recoveryInvocation = buildRemoteStackCommand(target, { ...options, reuseSourceRuntime: true,
      sourceStartRequestId: executionId });
    const recoveryCommand = target.platform === 'windows' ? windowsStackScript(recoveryInvocation.input) : recoveryInvocation.command;
    assert.match(recoveryCommand, /--reuse-source-runtime/);
    assert.match(recoveryCommand, /--restart/);
    assert.match(recoveryCommand, new RegExp(`--source-start-request-id=[^ ]*${executionId}`),
      'both remote launchers carry the parent pending-start identity');
    const refreshInvocation = buildRemoteStackCommand(target, { ...options, refreshSourceRuntime: true });
    const refreshCommand = target.platform === 'windows' ? windowsStackScript(refreshInvocation.input) : refreshInvocation.command;
    const cutoffInvocation = buildRemoteStackCommand(target, { ...options, sourceCapturedAfter: '2026-11-13T09:50:03Z' });
    const cutoffCommand = target.platform === 'windows' ? windowsStackScript(cutoffInvocation.input) : cutoffInvocation.command;
    assert.match(cutoffCommand, /--source-after=.*2026-11-13T09:50:03Z/);
    assert.doesNotMatch(command, /--source-after=/, 'ordinary starts keep last-green adoption');
    assert.match(refreshCommand, /--restart/, 'a crashed source worker enters preparation before retirement');
    assert.doesNotMatch(refreshCommand, /--reuse-source-runtime|--prepared-source-reload/);
  }
});

test('source snapshot launches the canonical Stack entry directly and preserves initialization failure', async (t) => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-source-direct-entry-' });
  const repoDir = join(root, 'repo with spaces', 'native-owner');
  const binDir = join(root, 'bin');
  const recorded = join(root, 'invocations');
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  // This fixture exercises shell dispatch and failure propagation; observation
  // is a separate process boundary, covered with a real owner in its suite.
  mkdirSync(join(repoDir, 'apps/stack/scripts/utils/dev_targets'), { recursive: true });
  writeFileSync(join(repoDir, 'apps/stack/scripts/utils/dev_targets/runtime_observer.mjs'), '');
  mkdirSync(join(repoDir, 'packages/cli-common'), { recursive: true });
  writeFileSync(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs'), '');
  // Substitute the launched Stack process while keeping argument selection
  // and exit propagation in the real command owner.
  const stackBin = join(repoDir, 'apps/stack/bin/hstack.mjs');
  mkdirSync(dirname(stackBin), { recursive: true });
  writeFileSync(stackBin, `
    import { appendFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    appendFileSync(${JSON.stringify(recorded)}, args.join(' ') + '\\n');
    if (args[1] === 'new' && process.env.FAIL_NEW === '1') process.exit(23);
  `);
  writeFileSync(join(repoDir, 'package.json'), '{"private":true}');
  const envModule = join(repoDir, 'apps/stack/scripts/utils/env/env_file.mjs');
  mkdirSync(dirname(envModule), { recursive: true });
  writeFileSync(envModule, `export { ensureEnvFileMutated } from ${JSON.stringify(new URL('../env/env_file.mjs', import.meta.url).href)};\n`);
  const target = { ...posix, repoDir, cliHomeDir: join(root, 'home'), remotePath: [binDir] };
  const invocation = buildRemoteStackCommand(target, {
    stackName: 'agent-qa', runtimeMode: 'source-snapshot',
    services: { server: false, expo: false, daemon: true }, serverUrl: 'http://127.0.0.1:43001',
  });
  const env = buildWorkerFixtureEnv();
  await runRemoteStackFixture(invocation, { env });
  const invocations = readFileSync(recorded, 'utf8').trim().split('\n');
  assert.equal(invocations.length, 2);
  assert.match(invocations[0], /^stack new agent-qa /);
  assert.match(invocations[1], /^stack start agent-qa .*--runtime=source/);
  const { stackEnvPath } = commandPolicy.resolveRemoteStackStatePaths(target, { stackName: 'agent-qa', runtimeMode: 'source-snapshot' });
  rmSync(stackEnvPath);
  writeFileSync(recorded, '');
  await assert.rejects(runRemoteStackFixture(invocation, { env: { ...env, FAIL_NEW: '1' } }), error => error.code === 23);
  assert.equal(readFileSync(recorded, 'utf8').trim().split('\n').length, 1);
  // An existing Stack skips the no-op `stack new --if-missing` process (~9 s on a
  // loaded host, after a reload's retirement): its env file is what that checks.
  mkdirSync(dirname(stackEnvPath), { recursive: true });
  writeFileSync(stackEnvPath, '');
  writeFileSync(recorded, '');
  await runRemoteStackFixture(invocation, { env: { ...env, FAIL_NEW: '1' } });
  const existing = readFileSync(recorded, 'utf8').trim().split('\n');
  assert.deepEqual(existing.map(line => line.split(' ')[1]), ['start']);
});

test('source snapshot identity probe observes selected and loaded component identities and fails closed', async (t) => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-source-identity-' });
  const target = { ...posix, repoDir: join(root, 'repo'), cliHomeDir: join(root, 'home') };
  const paths = resolveRemoteStackStatePaths(target, { stackName: 'agent-qa', runtimeMode: 'controlled' });
  mkdirSync(paths.stackBaseDir, { recursive: true });
  const command = buildRemoteRuntimeSnapshotProbeCommand(target, {
    stackName: 'agent-qa', runtimeMode: 'source-snapshot', services: { server: true, daemon: true },
  });
  const sourceUiLaunch = { uiDir: '/remote/server/source-export/ui' };
  for (const sourceRuntimeIdentities of [
    {}, { server: { selected: 'server-a', loaded: 'server-b' }, daemon: { selected: 'daemon-a', loaded: 'daemon-a' } },
    { server: { selected: 'server-a', loaded: 'server-a' }, daemon: { selected: '', loaded: '' } },
  ]) {
    writeFileSync(join(paths.stackBaseDir, 'stack.runtime.json'), JSON.stringify({ sourceRuntimeIdentities, sourceUi: 'export', sourceUiLaunch }));
    await assert.rejects(execFileAsync('/bin/bash', ['-c', command]));
  }
  const sourceRuntimeIdentities = { server: { selected: 'server-a', loaded: 'server-a' }, daemon: { selected: 'daemon-a', loaded: 'daemon-a' } };
  writeFileSync(join(paths.stackBaseDir, 'stack.runtime.json'), JSON.stringify({ sourceRuntimeIdentities, sourceUi: 'export', sourceUiLaunch }));
  const withUi = await execFileAsync('/bin/bash', ['-c', command]);
  assert.deepEqual(JSON.parse(withUi.stdout), { sourceRuntimeIdentities, sourceUi: 'export', sourceUiLaunch });
  const daemonProbe = buildRemoteRuntimeSnapshotProbeCommand(target, {
    stackName: 'agent-qa', runtimeMode: 'source-snapshot', services: { daemon: true },
  });
  const daemonResult = await execFileAsync('/bin/bash', ['-c', daemonProbe]);
  assert.deepEqual(JSON.parse(daemonResult.stdout), { sourceRuntimeIdentities: { daemon: sourceRuntimeIdentities.daemon } });
  const preservedProbe = buildRemoteRuntimeSnapshotProbeCommand(target, {
    stackName: 'agent-qa', runtimeMode: 'source-snapshot', services: { daemon: true }, includeDaemonServerUrl: true,
  });
  writeFileSync(join(paths.stackBaseDir, 'stack.runtime.json'), JSON.stringify({ sourceRuntimeIdentities,
    ports: { server: 43865 },
    serverConnection: { internalServerUrl: 'http://127.0.0.1:43001', publicServerUrl: 'https://home.example' } }));
  const preserved = await execFileAsync('/bin/bash', ['-c', preservedProbe]);
  assert.equal(JSON.parse(preserved.stdout).daemonServerUrl, 'http://127.0.0.1:43001', 'transport adoption observes the native daemon endpoint rather than allocating another');
  assert.equal(JSON.parse(preserved.stdout).serverPort, 43865,
    'a co-located server restart consumes its recorded private port separately from the daemon route');
  writeFileSync(join(paths.stackBaseDir, 'stack.runtime.json'), JSON.stringify({ sourceRuntimeIdentities, sourceUi: 'export' }));
  await assert.rejects(execFileAsync('/bin/bash', ['-c', command]), error =>
    JSON.parse(error.stderr).error.code === 'runtime_ui_launch_missing');
  writeFileSync(join(paths.stackBaseDir, 'stack.runtime.json'), JSON.stringify({ sourceRuntimeIdentities }));
  await assert.rejects(execFileAsync('/bin/bash', ['-c', command]), error =>
    JSON.parse(error.stderr).error.code === 'runtime_ui_mode_mismatch');
  writeFileSync(join(paths.stackBaseDir, 'stack.runtime.json'), JSON.stringify({ sourceRuntimeIdentities, sourceUi: 'disabled' }));
  await assert.rejects(execFileAsync('/bin/bash', ['-c', command]));
  for (const sourceUi of ['disabled', 'borrowed']) {
    const noExportProbe = buildRemoteRuntimeSnapshotProbeCommand(target, {
      stackName: 'agent-qa', runtimeMode: 'source-snapshot', services: { server: true, daemon: true }, sourceUi,
    });
    const noExportResult = await execFileAsync('/bin/bash', ['-c', noExportProbe]);
    assert.deepEqual(JSON.parse(noExportResult.stdout), { sourceRuntimeIdentities, sourceUi: 'disabled' });
  }
});

test('runtime identity probe reports actionable structured errors for absent, empty and invalid state', async (t) => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-identity-unavailable-' });
  const target = { ...posix, cliHomeDir: root };
  const paths = resolveRemoteStackStatePaths(target, { stackName: 'agent-qa', runtimeMode: 'source-snapshot' });
  mkdirSync(paths.stackBaseDir, { recursive: true });
  const statePath = join(paths.stackBaseDir, 'stack.runtime.json');
  const command = buildRemoteRuntimeSnapshotProbeCommand(target, {
    stackName: 'agent-qa', runtimeMode: 'source-snapshot', services: { daemon: true },
  });
  for (const [raw, code] of [[null, 'runtime_state_missing'], ['', 'runtime_state_empty'], ['{invalid', 'runtime_state_invalid']]) {
    if (raw !== null) writeFileSync(statePath, raw);
    await assert.rejects(execFileAsync('/bin/bash', ['-c', command]), error => {
      const diagnostic = JSON.parse(error.stderr);
      assert.equal(diagnostic.ok, false);
      assert.equal(diagnostic.error.code, code);
      assert.equal(diagnostic.error.statePath, statePath);
      assert.equal(typeof diagnostic.error.recovery, 'string');
      return true;
    });
  }
});

test('source snapshot server placement exports its UI unless borrowed or disabled while daemon-only placement never exports', async t => {
  const options = {
    stackName: 'agent-qa', runtimeMode: 'source-snapshot',
    services: { server: true, expo: false, daemon: false }, remoteServerPort: 43001,
    serverUrl: 'http://127.0.0.1:43001', publicServerUrl: 'http://127.0.0.1:3005',
    remoteServerRuntimeConfig: { serverComponentName: 'happier-server-light', dbProvider: 'sqlite', environment: {} },
  };
  for (const target of [posix, windows]) {
    const decode = ({ command, input }) => target.platform === 'windows' ? windowsStackScript(input) : command;
    assert.match(decode(buildRemoteStackCommand(target, options)), /--ui=.*export/);
    assert.doesNotMatch(decode(buildRemoteStackCommand(target, options)), /--no-ui/);
    assert.doesNotMatch(decode(buildRemoteStackCommand(target, { ...options, borrowedExpoProducerStackName: 'repo-producer' })), /--no-ui/);
    const automatic = decode(buildRemoteStackCommand(target, { ...options, sourceUi: 'auto' }));
    assert.doesNotMatch(automatic, /--no-ui|--ui=/, 'the serving host selects an available export for automatic QA');
    for (const sourceUi of ['borrowed', 'disabled']) assert.match(decode(buildRemoteStackCommand(target, { ...options, sourceUi })), /--no-ui/);
    assert.match(decode(buildRemoteStackCommand(target, { ...options, services: { server: false, expo: false, daemon: true } })), /--no-ui/);
  }
  const fixture = await createTempFixture(t, { prefix: 'hstack-remote-export-mode-' });
  const target = { ...posix, repoDir: fixture.path('repo with spaces'), cliHomeDir: fixture.path('home'), remotePath: [] };
  mkdirSync(target.repoDir, { recursive: true });
  const envModule = join(target.repoDir, 'apps/stack/scripts/utils/env/env_file.mjs');
  mkdirSync(dirname(envModule), { recursive: true });
  writeFileSync(envModule, `export { ensureEnvFileMutated } from ${JSON.stringify(new URL('../env/env_file.mjs', import.meta.url).href)};\n`);
  // Replace only the external Stack process: execute the real remote shell and
  // pass its argv through the same parser, UI policy and server-env owners.
  const stackBin = join(target.repoDir, 'apps/stack/bin/hstack.mjs');
  mkdirSync(dirname(stackBin), { recursive: true });
  writeFileSync(stackBin, `if (process.argv[3] === 'start') process.stdout.write(JSON.stringify(process.argv.slice(2)));\n`);
  mkdirSync(join(target.repoDir, 'packages/cli-common'), { recursive: true });
  writeFileSync(join(target.repoDir, 'packages/cli-common/registerSourceRuntime.mjs'), '');
  const observer = join(target.repoDir, 'apps/stack/scripts/utils/dev_targets/runtime_observer.mjs');
  mkdirSync(dirname(observer), { recursive: true });
  writeFileSync(observer, '');
  const paths = resolveRemoteStackStatePaths(target, options);
  const uiDir = join(paths.stackBaseDir, 'source-runtime/ui');
  for (const launch of [{}, { reuseSourceRuntime: true, sourceUiLaunch: { uiDir } }, { refreshSourceRuntime: true }]) {
    for (const sourceUi of ['export', 'borrowed', 'disabled']) {
      const { stdout } = await runRemoteStackFixture(buildRemoteStackCommand(target, { ...options, ...launch, sourceUi }));
      const { flags, kv } = parseArgs(JSON.parse(stdout));
      const resolved = resolveSourceQaUiMode({ uiMode: kv.get('--ui'), noUi: flags.has('--no-ui'), consumerStackName: options.stackName });
      assert.equal(resolved, sourceUi === 'export' ? 'export' : 'disabled');
      const serverEnv = buildServerRuntimeEnv({ baseEnv: {}, serverPort: options.remoteServerPort,
        publicServerUrl: options.publicServerUrl, serveUi: resolved === 'export', uiRequired: resolved === 'export',
        uiBuildDir: kv.get('--source-ui-dir') ?? uiDir, uiBuildDirExists: true });
      assert.equal(serverEnv.HAPPIER_SERVER_UI_REQUIRED, sourceUi === 'export' ? '1' : undefined);
      assert.equal(serverEnv.HAPPIER_SERVER_UI_DIR, sourceUi === 'export' ? uiDir : undefined);
      assert.equal(serverEnv.HAPPIER_SERVER_LIGHT_UI_DIR, sourceUi === 'export' ? uiDir : undefined);
    }
  }
});

function installRemoteCustody(repoDir) {
  const directory = join(repoDir, 'apps/stack/scripts/utils/dev_targets');
  mkdirSync(directory, { recursive: true });
  copyFileSync(fileURLToPath(new URL('./remote_execution_custody.sh', import.meta.url)), join(directory, 'remote_execution_custody.sh'));
  copyFileSync(fileURLToPath(new URL('./native_execution_signals.sh', import.meta.url)), join(directory, 'native_execution_signals.sh'));
  mkdirSync(join(repoDir, 'apps/stack/scripts/utils/proc'), { recursive: true });
  copyFileSync(fileURLToPath(new URL('../proc/native_process_identity.sh', import.meta.url)), join(repoDir, 'apps/stack/scripts/utils/proc/native_process_identity.sh'));
  copyFileSync(fileURLToPath(new URL('../proc/native_process_priority.sh', import.meta.url)), join(repoDir, 'apps/stack/scripts/utils/proc/native_process_priority.sh'));
}

test('controlled remote stacks isolate CLI state and scratch and start the selected runtime without watch', () => {
  const options = {
    stackName: 'agent-qa', runtimeMode: 'controlled', runtimeSnapshotId: 'snapshot-x64',
    services: { server: true, expo: false, daemon: true }, remoteServerPort: 43001,
    serverUrl: 'http://127.0.0.1:43001', publicServerUrl: 'http://127.0.0.1:3005',
    canonicalServerUrl: 'http://happier-agent-qa.localhost:3005',
    remoteServerRuntimeConfig: { serverComponentName: 'happier-server-light', dbProvider: 'sqlite', environment: {} },
  };
  const paths = resolveRemoteStackStatePaths(posix, options);
  assert.equal(paths.cliHomeDir, `${paths.stackBaseDir}/cli`);
  assert.equal(paths.workspaceDir, `${paths.stackBaseDir}/workspace`);
  assert.equal(paths.activeServerId, buildStackStableScopeId({ stackName: 'agent-qa', cliIdentity: 'default' }));
  const { command, input } = buildRemoteStackCommand(posix, options);
  assert.match(command, /stack start .*--runtime/);
  assert.match(command, /--no-dev-targets/);
  assert.doesNotMatch(command, /stack dev|--watch/);
  assert.ok(command.includes(paths.cliHomeDir));
  assert.ok(command.includes(paths.workspaceDir));
  assert.match(command, /HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=0/);
  assert.match(projectedStackEnv(input), /HAPPIER_PUBLIC_SERVER_URL=http:\/\/127\.0\.0\.1:3005/);
  assert.match(command, /mkdir -p -- .*workspace/);
});

test('controlled writable state rejects the one-way source replica and accepts sibling paths on both platforms', () => {
  for (const target of [
    { ...posix, repoDir: '/remote/repo', cliHomeDir: '/remote/repo/.happier' },
    { ...windows, repoDir: 'C:/Remote/Repo', cliHomeDir: 'c:\\remote\\repo\\state' },
  ]) assert.throws(() => resolveRemoteStackStatePaths(target, { stackName: 'qa', runtimeMode: 'controlled' }), /outside.*source replica/);
  assert.ok(resolveRemoteStackStatePaths({ ...posix, repoDir: '/remote/repo', cliHomeDir: '/remote/repo-state' }, { stackName: 'qa', runtimeMode: 'controlled' }).workspaceDir);
});

test('controlled daemon-only commands reach the forwarded server without starting a server or UI', () => {
  for (const target of [posix, windows]) {
    const { command: invocation, input } = buildRemoteStackCommand(target, {
      stackName: 'agent-qa', runtimeMode: 'controlled', runtimeSnapshotId: 'daemon-linux',
      services: { server: false, expo: false, daemon: true },
      serverUrl: 'http://127.0.0.1:43001', publicServerUrl: 'http://127.0.0.1:3005',
    });
    const command = target.platform === 'windows' ? windowsStackScript(input) : invocation;
    assert.match(command, /--no-server/);
    assert.match(command, /--no-ui/);
    assert.ok(command.includes('http://127.0.0.1:43001'));
    assert.doesNotMatch(command, /--no-daemon/);
  }
});

test('remote Stack state paths use one canonical target CLI-home derivation', () => {
  const posixState = resolveRemoteStackStatePaths(
    { ...posix, cliHomeDir: '/home/dev/.happier/dev linux/' },
    { stackName: 'repo-local-dev' },
  );
  assert.equal(posixState.stackStorageDir, '/home/dev/.happier/dev linux/stack-state');
  assert.match(posixState.stackName, /^dev-target-linux-[a-f0-9]{16}$/);
  assert.notEqual(posixState.stackName, 'repo-local-dev');
  assert.equal(posixState.stackBaseDir, `/home/dev/.happier/dev linux/stack-state/${posixState.stackName}`);
  assert.equal(posixState.stackEnvPath, `${posixState.stackBaseDir}/env`);
  assert.equal(
    posixState.activeServerId,
    buildStackStableScopeId({ stackName: posixState.stackName, cliIdentity: 'default' }),
  );
  assert.notEqual(
    posixState.stackName,
    resolveRemoteStackStatePaths(posix, { stackName: 'repo-other-dev' }).stackName,
    'controller stacks sharing a target must retain separate target runtime identity',
  );

  const windowsState = resolveRemoteStackStatePaths(
    { ...windows, cliHomeDir: 'C:/Users/test qa/.happier/windows\\' },
    { stackName: 'repo-local-dev' },
  );
  assert.equal(windowsState.stackStorageDir, 'C:/Users/test qa/.happier/windows/stack-state');
  assert.match(windowsState.stackName, /^dev-target-windows-[a-f0-9]{16}$/);
  assert.notEqual(windowsState.stackName, 'repo-local-dev');
  assert.equal(windowsState.stackBaseDir, `C:/Users/test qa/.happier/windows/stack-state/${windowsState.stackName}`);
  assert.equal(windowsState.stackEnvPath, `${windowsState.stackBaseDir}/env`);
});

test('remote Stack stop needs only its canonical identity, not startup service options', () => {
  for (const target of [posix, windows]) {
    for (const runtimeMode of ['source', 'source-snapshot', 'controlled']) {
      const options = {
        stackName: 'agent-qa', runtimeMode,
        services: { server: true, expo: true, daemon: true },
      };
      const invocation = buildRemoteStackStopCommand(target, options);
      const command = target.platform === 'windows'
        ? Buffer.from(invocation.split(' ').at(-1), 'base64').toString('utf16le')
        : invocation;
      const paths = resolveRemoteStackStatePaths(target, options);
      assert.ok(command.includes(paths.cliHomeDir));
      assert.match(command, new RegExp(`stack stop .*${paths.stackName}.* --yes --no-docker`));
      assert.doesNotMatch(command, /stack new|stack env|--server-url|HAPPIER_STACK_SERVER_PORT|HAPPIER_STACK_EXPO_DEV_PORT/);
      assert.equal(invocation, buildRemoteStackStopCommand(target, { stackName: options.stackName, runtimeMode }));
      assert.doesNotMatch(command, /--preserve-daemon/);
      const preserveInvocation = buildRemoteStackStopCommand(target, { ...options, preserveDaemon: true });
      const preserveCommand = target.platform === 'windows'
        ? Buffer.from(preserveInvocation.split(' ').at(-1), 'base64').toString('utf16le') : preserveInvocation;
      assert.match(preserveCommand, /--preserve-daemon/);
      assert.throws(() => buildRemoteStackCommand(target, options), /remote server port/);
    }
  }
});

test('remote Stack retirement probe includes a live legacy Expo without runtime state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hstack-remote-retirement-probe-'));
  const posixTarget = { ...posix, cliHomeDir: root,
    repoDir: fileURLToPath(new URL('../../../../../', import.meta.url)) };
  const posixState = resolveRemoteStackStatePaths(posixTarget, { stackName: 'repo-local-dev' });
  const statePath = join(posixState.stackBaseDir, 'stack.runtime.json');
  try {
    const command = buildRemoteStackRetirementProbeCommand(posixTarget, { stackName: 'repo-local-dev' });

    assert.match(command, new RegExp(`stack-state/${posixState.stackName}/stack\\.runtime\\.json`));
    assert.doesNotMatch(command, /stack stop/);
    await execFileAsync('/bin/bash', ['-lc', command]);

    await execFileAsync('/bin/mkdir', ['-p', posixState.stackBaseDir]);
    await execFileAsync('/bin/sh', ['-c', "printf '%s\\n' '{}' > \"$1\"", 'sh', statePath]);
    await execFileAsync('/bin/bash', ['-lc', command]);

    rmSync(statePath);
    const expoStateDir = join(posixState.stackBaseDir, 'expo-dev', 'legacy');
    mkdirSync(expoStateDir, { recursive: true });
    const expoStatePath = join(expoStateDir, 'expo.state.json');
    writeFileSync(expoStatePath, JSON.stringify({ pid: process.pid, projectDir: '/recorded/ui' }));
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', command]), 'a live recorded Expo must require retirement even after its runner state vanished');
    writeFileSync(expoStatePath, JSON.stringify({ pid: 2147483647, projectDir: '/recorded/ui' }));
    await execFileAsync('/bin/bash', ['-lc', command]);

    const windowsState = resolveRemoteStackStatePaths(windows, { stackName: 'repo-local-dev' });
    const windowsCommand = buildRemoteStackRetirementProbeCommand(windows, {
      stackName: 'repo-local-dev',
    });
    const decodedWindows = Buffer.from(windowsCommand.split(' ').at(-1), 'base64').toString('utf16le');
    assert.match(decodedWindows, new RegExp(`stack-state/${windowsState.stackName}/stack\\.runtime\\.json`));
    assert.match(decodedWindows, /expo-dev/);
    assert.doesNotMatch(decodedWindows, /stack stop/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('remote Stack retirement probe accepts rebooted runtime records but requires retirement of their surviving owned processes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hstack-remote-reboot-probe-'));
  const target = { ...posix, cliHomeDir: root, repoDir: fileURLToPath(new URL('../../../../../', import.meta.url)) };
  const paths = resolveRemoteStackStatePaths(target, { stackName: 'agent-qa-reboot', runtimeMode: 'source-snapshot' });
  const statePath = join(paths.stackBaseDir, 'stack.runtime.json');
  mkdirSync(paths.stackBaseDir, { recursive: true });
  let child;
  try {
    const command = buildRemoteStackRetirementProbeCommand(target, { stackName: 'agent-qa-reboot', runtimeMode: 'source-snapshot' });
    writeFileSync(statePath, JSON.stringify({ ownerPid: 2147483647, processes: { daemonPid: 2147483647 } }));
    await execFileAsync('/bin/bash', ['-lc', command]);
    writeFileSync(statePath, JSON.stringify({ ownerPid: process.pid, processes: { daemonPid: process.pid } }));
    await execFileAsync('/bin/bash', ['-lc', command]); // A live PID with another identity is not this Stack's runtime.
    child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { ...process.env,
      HAPPIER_STACK_STACK: paths.stackName, HAPPIER_STACK_ENV_FILE: paths.stackEnvPath, HAPPIER_STACK_PROCESS_KIND: 'infra' } });
    await once(child, 'spawn');
    writeFileSync(statePath, JSON.stringify({ ownerPid: child.pid, processes: { daemonPid: child.pid } }));
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', command]), 'a surviving owned runtime is not retired');
    writeFileSync(statePath, JSON.stringify({ ownerPid: null, processes: { daemonPid: child.pid },
      processInstances: { processes: { daemonPid: { pid: child.pid, fingerprint: 'pre-reboot-incarnation' } } } }));
    await execFileAsync('/bin/bash', ['-lc', command]); // Even matching Stack markers cannot make a replacement process the retained instance.
    writeFileSync(statePath, JSON.stringify({ ownerPid: child.pid, processes: { daemonPid: child.pid } }));
    const preservedCommand = buildRemoteStackRetirementProbeCommand(target, {
      stackName: 'agent-qa-reboot', runtimeMode: 'source-snapshot', preserveDaemon: true,
    });
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', preservedCommand]), 'preservation still requires the controller to retire');
    writeFileSync(statePath, JSON.stringify({ ownerPid: null, processes: { daemonPid: child.pid, daemonPids: [child.pid] } }));
    await execFileAsync('/bin/bash', ['-lc', preservedCommand]);
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', command]), 'a later full stop must still see the preserved daemon');
    writeFileSync(statePath, JSON.stringify({ ownerPid: null, processes: { daemonPid: child.pid },
      stopRequest: { preserveDaemon: false, requestedBy: 'stack stop', reason: 'interrupted full stop' } }));
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', preservedCommand]),
      'preserving the daemon must complete the interrupted native stop before startup consumes its state');
    writeFileSync(statePath, JSON.stringify({ ownerPid: null, processes: { daemonPid: child.pid, serverPid: child.pid } }));
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', preservedCommand]), 'preservation does not exempt server retirement');
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
    writeFileSync(statePath, JSON.stringify({ ownerPid: null, processes: { daemonPid: child.pid },
      stopRequest: { preserveDaemon: false, requestedBy: 'stack restart', reason: 'interrupted stop after reboot' } }));
    await execFileAsync('/bin/bash', ['-lc', command]);
    assert.equal(existsSync(statePath), true, 'absence observation must not mutate retained state');
    writeFileSync(statePath, '{invalid');
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', command]), 'unreadable runtime membership is not proof of retirement');
    for (const raw of ['', '{invalid']) {
      writeFileSync(statePath, raw);
      // A native host reboot cannot retain the prior runtime's processes.
      // Current-boot corruption above must still fail closed.
      utimesSync(statePath, new Date(0), new Date(0));
      await execFileAsync('/bin/bash', ['-lc', command]);
      assert.equal(readFileSync(statePath, 'utf8'), raw, 'reboot observation must not rewrite state');
    }
  } finally {
    if (child && child.exitCode == null && child.signalCode == null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('Windows directory bootstrap retires only Mutagen agents whose SSH owner is gone', () => {
  const command = buildRemoteEnsureDirectoriesCommand(windows);
  const decodedPowerShell = Buffer.from(command.split(' ').at(-1), 'base64').toString('utf16le');

  assert.match(decodedPowerShell, /\$ProgressPreference = 'SilentlyContinue'/);
  assert.match(decodedPowerShell, /Name = 'mutagen-agent\.exe'/);
  assert.match(decodedPowerShell, /SilentlyContinue\);\s+foreach \(\$agent/);
  assert.match(decodedPowerShell, /Get-Process -Id \$sshParentPid/);
  assert.match(decodedPowerShell, /taskkill\.exe \/PID .* \/T \/F/);
  assert.match(
    decodedPowerShell,
    /if \(-not \(Get-Process -Id \$sshParentPid.*\)\).*taskkill\.exe/s,
    'an active SSH parent must prevent cleanup of its Mutagen agent tree',
  );
  assert.match(decodedPowerShell, /New-Item -ItemType Directory -Force/);
});

test('remote doctor checks prerequisites without changing the target', () => {
  const posixCommand = buildRemoteDoctorCommand({
    ...posix,
    remotePath: ['/Users/dev/.nvm/versions/node/v22/bin', '/opt/homebrew/bin'],
  });
  assert.match(posixCommand, /export PATH=.*nvm.*homebrew.*PATH/);
  assert.match(posixCommand, /command -v node/);
  assert.match(posixCommand, /command -v npm/);
  assert.match(posixCommand, /command -v rg/);
  assert.doesNotMatch(posixCommand, /pnpm install/);

  const windowsCommand = buildRemoteDoctorCommand({
    ...windows,
    remotePath: ['C:/Users/test qa/node', 'C:/Program Files/ripgrep'],
  });
  const decodedPowerShell = Buffer.from(windowsCommand.split(' ').at(-1), 'base64').toString('utf16le');
  assert.match(decodedPowerShell, /\$env:PATH = .*node.*ripgrep.*PathSeparator.*\$env:PATH/);
  assert.match(decodedPowerShell, /Get-Command node/);
  assert.match(decodedPowerShell, /Get-Command npm/);
  assert.match(decodedPowerShell, /Get-Command rg/);
  assert.doesNotMatch(decodedPowerShell, /pnpm install/);
});

test('remote daemon readiness probe requires a live pid from the server-scoped state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hstack-daemon-readiness-'));
  const target = { ...posix, cliHomeDir: root, repoDir: fileURLToPath(new URL('../../../../../', import.meta.url)) };
  const stackName = 'repo-local-dev';
  const { activeServerId } = resolveRemoteStackStatePaths(target, { stackName });
  const serverDir = join(root, 'servers', activeServerId);
  try {
    await execFileAsync('/bin/mkdir', ['-p', serverDir]);
    await writeFile(join(serverDir, 'access.key'), (await import('node:crypto')).randomBytes(32));
    const statePath = join(serverDir, 'daemon.state.json');
    await execFileAsync('/bin/sh', ['-c', `printf '%s\\n' '{"pid":${process.pid}}' > "$1"`, 'sh', statePath]);
    const command = buildRemoteDaemonReadinessProbeCommand(target, { stackName });
    await execFileAsync('/bin/bash', ['-lc', command]);
    const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'source-snapshot' });
    mkdirSync(paths.stackBaseDir, { recursive: true });
    const sourceServerDir = join(paths.cliHomeDir, 'servers', paths.activeServerId);
    mkdirSync(sourceServerDir, { recursive: true });
    await writeFile(join(sourceServerDir, 'access.key'), (await import('node:crypto')).randomBytes(32));
    writeFileSync(join(sourceServerDir, 'daemon.state.json'), JSON.stringify({ pid: process.pid }));
    const sourceCommand = buildRemoteDaemonReadinessProbeCommand(target, { stackName, runtimeMode: 'source-snapshot' });
    for (const loaded of [null, 'replacement']) {
      writeFileSync(join(paths.stackBaseDir, 'stack.runtime.json'), JSON.stringify({
        sourceRuntimeIdentities: { daemon: { selected: 'replacement', loaded } },
      }));
      if (loaded) await execFileAsync('/bin/bash', ['-lc', sourceCommand]);
      else await assert.rejects(execFileAsync('/bin/bash', ['-lc', sourceCommand]),
        error => JSON.parse(error.stdout).state === 'starting');
    }

    await execFileAsync('/bin/sh', ['-c', `printf '%s\\n' '{"pid":99999999}' > "$1"`, 'sh', statePath]);
    await assert.rejects(execFileAsync('/bin/bash', ['-lc', command]));

  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('remote exec validates repo-relative cwd and preserves POSIX argument and env boundaries', () => {
  const target = posix;
  const command = buildRemoteExecCommand(target, {
    executionId,
    cwd: 'apps/cli',
    commandArgs: ['rg', '-n', "a'b", 'src'],
    environment: { CI: '1', HAPPIER_TEST_LABEL: "agent's run" },
  });

  assert.match(command, /cd -- .*\/home\/dev\/Happier repo\/apps\/cli/);
  assert.match(command, /export CI=.*1/);
  assert.match(command, /export HAPPIER_TEST_LABEL=.*agent.*s run/);
  assert.match(command, /exec .*rg.*-n.*a.*b.*src/);
  assert.throws(
    () => buildRemoteExecCommand(target, { executionId, cwd: '../outside', commandArgs: ['pwd'] }),
    /working directory must stay inside the synchronized repository/i,
  );
});

test('remote exec POSIX shell layer preserves live native argument boundaries', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-remote-arguments-' });
  installRemoteCustody(root);
  const command = buildRemoteExecCommand(
    { ...posix, repoDir: root, cliHomeDir: join(root, 'home') },
    {
      executionId,
      commandArgs: ['/usr/bin/printf', '<%s>\n', "a'b", 'two words', 'quote"double'],
    },
  );
  const result = await execFileAsync('/bin/bash', ['-c', command]);
  assert.equal(result.stdout, '<a\'b>\n<two words>\n<quote"double>\n');
});

test('remote exec preserves Windows argument and cwd boundaries', () => {
  const command = buildRemoteExecCommand(windows, {
    executionId,
    cwd: 'apps/cli',
    commandArgs: ['rg.exe', '-n', "a'b", 'say "hello"', 'src'],
    environment: { CI: '1' },
  });

  assert.match(command, /^powershell\.exe -NoProfile -NonInteractive -EncodedCommand /);
  assert.doesNotMatch(command, /a'b/);
  const decodedPowerShell = Buffer.from(command.split(' ').at(-1), 'base64').toString('utf16le');
  assert.match(decodedPowerShell, /\$ProgressPreference = 'SilentlyContinue'/);
  assert.match(decodedPowerShell, /'say \\"hello\\"'/);
});

test('Windows remote exec publishes an execution-scoped process identity and removes it on normal exit', () => {
  const windowsCommand = buildRemoteExecCommand(windows, {
    executionId,
    commandArgs: ['long-test.exe'],
  });
  const decodedPowerShell = Buffer.from(windowsCommand.split(' ').at(-1), 'base64').toString('utf16le');
  assert.match(decodedPowerShell, new RegExp(`${executionId}\\.pid`));
  assert.match(decodedPowerShell, /Get-Process -Id \$PID/);
  assert.match(decodedPowerShell, /StartTime\.ToUniversalTime\(\)\.Ticks/);
  assert.match(decodedPowerShell, /finally .*Remove-Item/s);
});

test('Windows remote cancellation targets only the recorded execution identity and its descendants', () => {
  const windowsCancel = buildRemoteCancelCommand(windows, { executionId });
  const decodedPowerShell = Buffer.from(windowsCancel.split(' ').at(-1), 'base64').toString('utf16le');
  assert.match(decodedPowerShell, new RegExp(`${executionId}\\.pid`));
  assert.match(decodedPowerShell, /StartTime\.ToUniversalTime\(\)\.Ticks/);
  assert.match(decodedPowerShell, /taskkill\.exe \/PID \$remoteProcessId \/T \/F/);
});

test('Windows routed cancellation ends the recorded command and its grandchildren', { skip: process.platform !== 'win32' }, async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-windows-cancel-' });
  const target = { ...windows, repoDir: root, cliHomeDir: join(root, 'home') };
  const ready = join(root, 'ready.json');
  const leaf = 'setInterval(() => {}, 1000)';
  const childArgs = [process.execPath, '-e', leaf];
  const payload = `
    const { spawn } = require('node:child_process');
    spawn(${JSON.stringify(process.execPath)}, ['-e', ${JSON.stringify(`
      const [command, ...args] = ${JSON.stringify(childArgs)};
      const grandchild = require('node:child_process').spawn(command, args, { detached: true, stdio: 'ignore' });
      require('node:fs').writeFileSync(${JSON.stringify(ready)}, JSON.stringify([process.pid, grandchild.pid]));
      ${leaf}
    `)}], { detached: true, stdio: 'ignore' });
    ${leaf}
  `;
  const invocation = command => {
    const encoded = command.split(' ').at(-1);
    return ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
  };
  const wrapper = spawn('powershell.exe', invocation(buildRemoteExecCommand(target, {
    executionId, commandArgs: [process.execPath, '-e', payload],
  })), { stdio: 'ignore' });
  const closed = once(wrapper, 'close');
  const unrelated = spawn(process.execPath, ['-e', leaf], { detached: true, stdio: 'ignore' });
  const siblingClosed = once(unrelated, 'close');
  let pids = [];
  t.after(async () => {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    if (unrelated.exitCode == null) unrelated.kill();
    if (wrapper.exitCode == null) wrapper.kill();
    await Promise.all([closed, siblingClosed]);
  });
  const deadline = Date.now() + 5000;
  while (!existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(existsSync(ready), 'Windows payload must publish its process tree before cancellation');
  pids = JSON.parse(readFileSync(ready, 'utf8'));
  await execFileAsync('powershell.exe', invocation(buildRemoteCancelCommand(target, { executionId })));
  await closed;
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.doesNotThrow(() => process.kill(unrelated.pid, 0));
});

test('POSIX remote cancellation terminates the live execution tree and removes its identity file', async (t) => {
  try {
    await execFileAsync('/bin/ps', ['-p', String(process.pid), '-o', 'command=']);
  } catch (error) {
    if (error?.code === 'EPERM' || /operation not permitted/i.test(String(error?.stderr ?? error?.message ?? error))) {
      t.skip('local process inspection is unavailable in this sandbox');
      return;
    }
    throw error;
  }
  const root = mkdtempSync(join(tmpdir(), 'happier-remote-cancel-'));
  installRemoteCustody(root);
  const liveTarget = {
    ...posix,
    repoDir: root,
    cliHomeDir: join(root, 'home'),
  };
  const childPidFile = join(root, 'child.pid');
  const identityFile = join(liveTarget.cliHomeDir, 'remote-exec', `${executionId}.pid`);
  const command = buildRemoteExecCommand(liveTarget, {
    executionId,
    commandArgs: [
      '/bin/bash',
      '-lc',
      `printf '%s\\n' "$$" > '${childPidFile}'; while :; do sleep 1; done`,
    ],
  });
  const child = spawn('/bin/bash', ['-c', command], { stdio: 'ignore' });
  const completion = new Promise((resolve) => child.once('close', resolve));

  try {
    const deadline = Date.now() + 5_000;
    while ((!existsSync(identityFile) || !existsSync(childPidFile)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(existsSync(identityFile), true, 'remote wrapper must publish its identity');
    assert.equal(existsSync(childPidFile), true, 'remote child must be running before cancellation');
    const childPid = Number(readFileSync(childPidFile, 'utf8').trim());

    await execFileAsync('/bin/bash', ['-c', buildRemoteCancelCommand(liveTarget, { executionId })]);
    let timeout;
    try {
      await Promise.race([
        completion,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('remote wrapper did not exit')), 10_000);
          timeout.unref();
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(identityFile), false);
  } finally {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
    await completion;
    rmSync(root, { recursive: true, force: true });
  }
});

test('POSIX remote execution forwards wrapper termination to its live command tree', async (t) => {
  try {
    await execFileAsync('/bin/ps', ['-p', String(process.pid), '-o', 'command=']);
  } catch (error) {
    if (error?.code === 'EPERM' || /operation not permitted/i.test(String(error?.stderr ?? error?.message ?? error))) {
      t.skip('local process inspection is unavailable in this sandbox');
      return;
    }
    throw error;
  }
  const root = mkdtempSync(join(tmpdir(), 'happier-remote-signal-'));
  installRemoteCustody(root);
  const liveTarget = {
    ...posix,
    repoDir: root,
    cliHomeDir: join(root, 'home'),
  };
  const childPidFile = join(root, 'child.pid');
  const identityFile = join(liveTarget.cliHomeDir, 'remote-exec', `${executionId}.pid`);
  const command = buildRemoteExecCommand(liveTarget, {
    executionId,
    commandArgs: [
      '/bin/bash',
      '-lc',
      `printf '%s\\n' "$$" > '${childPidFile}'; while :; do sleep 1; done`,
    ],
  });
  const child = spawn('/bin/bash', ['-c', command], { stdio: 'ignore' });
  const completion = new Promise((resolve) => child.once('close', resolve));
  let commandPid = null;

  try {
    const deadline = Date.now() + 5_000;
    while ((!existsSync(identityFile) || !existsSync(childPidFile)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(existsSync(identityFile), true, 'remote wrapper must publish its identity');
    assert.equal(existsSync(childPidFile), true, 'remote child must be running before termination');
    const wrapperPid = Number(readFileSync(identityFile, 'utf8').split('\n')[0]);
    commandPid = Number(readFileSync(childPidFile, 'utf8').trim());

    process.kill(wrapperPid, 'SIGTERM');
    let timeout;
    try {
      await Promise.race([
        completion,
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('remote wrapper did not exit after SIGTERM')), 10_000);
          timeout.unref();
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    assert.throws(() => process.kill(commandPid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(identityFile), false);
  } finally {
    if (commandPid != null) {
      try { process.kill(commandPid, 'SIGKILL'); } catch { }
    }
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
    await completion;
    rmSync(root, { recursive: true, force: true });
  }
});

test('controller SIGKILL ends the remote process tree, including detached descendants', { skip: process.platform !== 'linux', timeout: 30_000 }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-orphaned-dispatch-' });
  installRemoteCustody(fixture.path('checkout'));
  const marker = fixture.path('payload.json');
  const liveTarget = { ...posix, name: 'worker', repoDir: fixture.path('checkout'),
    cliHomeDir: fixture.path('worker-home'), remotePath: process.env.PATH.split(':') };
  const command = buildRemoteExecCommand(liveTarget, {
    executionId, lifetimeStdin: true,
    commandArgs: [process.execPath, '--input-type=module', '-e', `
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const detached = spawn('/bin/sleep', ['300'], { detached: true, stdio: 'ignore' });
      detached.unref();
      const descendant = spawn('/bin/sleep', ['300'], { stdio: 'ignore' });
      writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ pid: process.pid,
        descendant: descendant.pid, detached: detached.pid }));
      setInterval(() => {}, 1000);
    `],
  });
  // The pipe writer belongs only to this controller. Its SIGKILL models the
  // transport's EOF without sending a cooperative cancellation to the worker.
  const controller = spawn(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    const worker = spawn('/bin/bash', ['-c', ${JSON.stringify(command)}], { stdio: ['pipe', 1, 2] });
    worker.on('exit', code => process.exit(code ?? 1));
  `], { env: { ...buildWorkerFixtureEnv(), TMPDIR: fixture.root }, stdio: ['ignore', 'pipe', 'pipe'] });
  const controllerClosed = once(controller, 'exit');
  let error = '';
  controller.stderr.on('data', chunk => { error += chunk; });
  const identityFile = join(liveTarget.cliHomeDir, 'remote-exec', `${executionId}.pid`);
  let payload;
  t.after(async () => {
    controller.kill('SIGKILL');
    if (existsSync(identityFile)) await execFileAsync('/bin/bash', ['-c', buildRemoteCancelCommand(liveTarget, { executionId })]).catch(() => {});
    for (const pid of payload ? [payload.pid, payload.descendant, payload.detached] : []) {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
  });
  const running = pid => {
    const observed = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
    return observed.status === 0 && observed.stdout.trim() && !observed.stdout.trim().startsWith('Z');
  };
  const waitFor = async (predicate, message) => {
    const deadline = Date.now() + 10_000;
    while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(predicate(), `${message}: ${error}`);
  };
  await waitFor(() => existsSync(marker), 'worker did not start');
  payload = JSON.parse(readFileSync(marker, 'utf8'));
  const wrapperPid = Number(readFileSync(identityFile, 'utf8').split('\n')[0]);
  controller.kill('SIGKILL');
  assert.deepEqual(await controllerClosed, [null, 'SIGKILL']);
  await waitFor(() => !running(wrapperPid) && !running(payload.pid) && !running(payload.descendant)
    && !running(payload.detached) && !existsSync(identityFile), 'orphaned worker tree survived controller death');
});

test('remote execution ids are mandatory and path-safe', () => {
  assert.throws(
    () => buildRemoteExecCommand(posix, { commandArgs: ['pwd'] }),
    /execution id/i,
  );
  assert.throws(
    () => buildRemoteCancelCommand(posix, { executionId: '../other' }),
    /execution id/i,
  );
});

test('remote daemon launch projects the controller latency switch on POSIX and Windows', () => {
  for (const target of [posix, windows]) {
    for (const setting of ['1', '0', '', undefined]) {
      const { input } = buildRemoteStackCommand(target, {
        services: { server: false, expo: false, daemon: true },
        serverUrl: 'http://127.0.0.1:43005', stackName: 'remote-qa',
        env: { HAPPIER_WEB_LATENCY_TRACE: setting, UNRELATED_SETTING: 'excluded-value' },
      });
      const rendered = projectedStackEnv(input);
      assert.ok(rendered.includes(`HAPPIER_WEB_LATENCY_TRACE=${setting ?? '1'}`));
      assert.doesNotMatch(rendered, /UNRELATED_SETTING|excluded-value/);
    }
  }
  for (const target of [posix, windows]) {
    const { input } = buildRemoteStackCommand(target, {
      services: { server: true, expo: false, daemon: true },
      serverUrl: 'http://127.0.0.1:43005', publicServerUrl: 'https://qa.example.test',
      remoteServerPort: 43005, stackName: 'remote-qa', env: {},
      remoteServerRuntimeConfig: { serverComponentName: 'happier-server-light', dbProvider: 'sqlite',
        environment: { HAPPIER_WEB_LATENCY_TRACE: '1' } },
    });
    const rendered = projectedStackEnv(input);
    assert.match(rendered, /HAPPIER_WEB_LATENCY_TRACE=1/);
    assert.equal([...rendered.matchAll(/HAPPIER_WEB_LATENCY_TRACE=/gu)].length, 1,
      'co-located services must consume one trace setting without a later daemon override');
  }
});

test('dev-target server defaults latency tracing on while honoring explicit opt-outs', () => {
  for (const setting of [undefined, '1', '0']) {
    const config = resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light',
      env: setting === undefined ? {} : { HAPPIER_WEB_LATENCY_TRACE: setting } });
    assert.equal(config.environment.HAPPIER_WEB_LATENCY_TRACE, setting ?? '1');
  }
});

test('remote daemon launch carries the operator guest CLI payload root only when the Stack sets it', () => {
  for (const target of [posix, windows]) {
    const render = (env) => {
      const { input } = buildRemoteStackCommand(target, {
        services: { server: false, expo: false, daemon: true },
        serverUrl: 'http://127.0.0.1:43005', stackName: 'remote-qa', env,
      });
      return projectedStackEnv(input);
    };
    assert.ok(render({ HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '/srv/qa/payload' })
      .includes('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT=/srv/qa/payload'));
    const metadata = JSON.stringify({ root: '/srv/qa/payload', identity: 'a'.repeat(64) });
    assert.deepEqual(commandPolicy.projectRemoteGuestCliPayloadEnvironment({
      HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '/srv/qa/payload',
      HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: metadata, UNRELATED_TOKEN: 'never-forward',
    }), { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '/srv/qa/payload', HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: metadata });
    assert.ok(render({ HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: '/srv/qa/payload',
      HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: metadata }).includes('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA'));
    assert.doesNotMatch(render({}), /HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT/);
  }
});

test('remote lifecycle retirement is a separate lightweight command before the long-lived worker', () => {
  const options = {
    services: { server: false, expo: true, daemon: true },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://192.168.1.20:53005',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteExpoPort: 48081,
    expoPublicUrl: 'http://192.168.1.20:18081',
    startMobile: true,
  };

  const stopCommand = buildRemoteStackStopCommand(posix, options);
  const { command: workerCommand } = buildRemoteStackCommand(posix, options);
  const posixRemoteStack = resolveRemoteStackStatePaths(posix, { stackName: options.stackName }).stackName;
  assert.match(stopCommand, /HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES=.*0/);
  assert.match(stopCommand, new RegExp(`stack stop .*${posixRemoteStack}.* --yes --no-docker`));
  assert.doesNotMatch(stopCommand, /stack new/);
  assert.doesNotMatch(stopCommand, /stack env/);
  assert.doesNotMatch(stopCommand, /stack dev/);
  assert.doesNotMatch(workerCommand, /HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES/);
  assert.doesNotMatch(workerCommand, /stack stop/);
  assert.match(workerCommand, /HAPPIER_STACK_HOME_DIR/);
  assert.match(workerCommand, /programs\.project[\s\S]*stack dev/);
  assert.doesNotMatch(workerCommand, /printf '%s\\n'.*stack-state/);
  assert.match(workerCommand, new RegExp(`stack dev .*${posixRemoteStack}`));

  const windowsStopCommand = buildRemoteStackStopCommand(windows, options);
  const windowsRemoteStack = resolveRemoteStackStatePaths(windows, { stackName: options.stackName }).stackName;
  const decodedWindowsStop = Buffer.from(
    windowsStopCommand.split(' ').at(-1),
    'base64',
  ).toString('utf16le');
  assert.match(decodedWindowsStop, /HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES = '0'/);
  assert.match(decodedWindowsStop, new RegExp(`stack stop '${windowsRemoteStack}' --yes --no-docker`));
  assert.doesNotMatch(decodedWindowsStop, /stack new/);
  assert.doesNotMatch(decodedWindowsStop, /stack env/);
  assert.doesNotMatch(decodedWindowsStop, /stack dev/);

  const { input: windowsWorkerInput } = buildRemoteStackCommand(windows, options);
  const decodedWindowsWorker = windowsStackScript(windowsWorkerInput);
  assert.match(decodedWindowsWorker, /\$env:HAPPIER_STACK_HOME_DIR/);
  assert.match(decodedWindowsWorker, /programs\.project[\s\S]*stack dev/);
  assert.doesNotMatch(decodedWindowsWorker, /Set-Content -LiteralPath \$stackEnvPath/);
});

test('remote Stack preserves an explicit allocator arena setting without supplying a default', () => {
  const config = resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light', env: {
    HAPPIER_DB_PROVIDER: 'sqlite', MALLOC_ARENA_MAX: '2', UNRELATED_SETTING: 'not-forwarded',
  } });
  assert.equal(config.environment.MALLOC_ARENA_MAX, '2');
  const ordinary = resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light', env: {
    HAPPIER_DB_PROVIDER: 'sqlite',
  } });
  assert.equal(Object.hasOwn(ordinary.environment, 'MALLOC_ARENA_MAX'), false);
  for (const target of [posix, windows]) {
    const { input } = buildRemoteStackCommand(target, {
      services: { server: true, expo: false, daemon: true },
      stackName: 'remote-qa', runtimeMode: 'source-snapshot',
      serverUrl: 'http://127.0.0.1:43005', publicServerUrl: 'http://127.0.0.1:53005',
      remoteServerPort: 43005, remoteServerRuntimeConfig: config,
    });
    const rendered = projectedStackEnv(input);
    assert.ok(rendered.includes('MALLOC_ARENA_MAX=2'), `${target.platform} omitted allocator configuration`);
    assert.doesNotMatch(rendered, /UNRELATED_SETTING|not-forwarded/);
  }
});

test('source export forwards the explicit source-map option to POSIX and Windows without forwarding unrelated environment', () => {
  for (const target of [posix, windows]) for (const enabled of ['1', '0']) {
    const { input } = buildRemoteStackCommand(target, {
      services: { server: true, expo: false, daemon: false },
      stackName: 'remote-qa', runtimeMode: 'source-snapshot', sourceUi: 'export',
      serverUrl: 'http://127.0.0.1:43005', publicServerUrl: 'http://127.0.0.1:53005', remoteServerPort: 43005,
      env: { HAPPIER_UI_EXPORT_SOURCE_MAPS: enabled, UNRELATED_SECRET: 'must-not-forward' },
      remoteServerRuntimeConfig: resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light', env: { HAPPIER_DB_PROVIDER: 'sqlite' } }),
    });
    const rendered = projectedStackEnv(input);
    assert.ok(rendered.includes(`HAPPIER_UI_EXPORT_SOURCE_MAPS=${enabled}`), `${target.platform} dropped source-map option ${enabled}`);
    assert.doesNotMatch(rendered, /UNRELATED_SECRET|must-not-forward/);
  }
});

test('remote source server and daemon receive the canonical server runtime webapp origin', () => {
  const controllerOrigin = 'http://happier-agent-qa-embed.localhost:19364';
  const options = {
    services: { server: true, expo: false, daemon: true },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://192.168.1.20:53005',
    env: { HAPPIER_WEBAPP_URL: controllerOrigin },
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteServerPort: 43005,
    runtimeMode: 'source-snapshot',
    sourceUi: 'borrowed',
    remoteServerRuntimeConfig: resolveRemoteServerRuntimeConfig({
      serverComponentName: 'happier-server-light',
      env: { HAPPIER_DB_PROVIDER: 'sqlite', HAPPIER_WEBAPP_URL: controllerOrigin },
    }),
  };
  const { input } = buildRemoteStackCommand(posix, options);

  assert.match(projectedStackEnv(input), /HAPPIER_WEBAPP_URL=http:\/\/happier-agent-qa-embed\.localhost:19364/);
  assert.doesNotMatch(projectedStackEnv(input), /EXPO_PACKAGER_PROXY_URL=/);

  const { input: unprojected } = buildRemoteStackCommand(posix, {
    ...options,
    remoteServerRuntimeConfig: {
      ...options.remoteServerRuntimeConfig,
      environment: {},
    },
  });
  assert.doesNotMatch(projectedStackEnv(unprojected), /HAPPIER_WEBAPP_URL=/,
    'the remote env writer must not make a second origin decision from its ambient env');

  const { input: explicit } = buildRemoteStackCommand(posix, {
    ...options,
    remoteServerRuntimeConfig: {
      ...options.remoteServerRuntimeConfig,
      environment: { HAPPIER_WEBAPP_URL: 'https://explicit.example.test' },
    },
  });
  assert.match(projectedStackEnv(explicit), /HAPPIER_WEBAPP_URL=https:\/\/explicit\.example\.test/);
  assert.doesNotMatch(projectedStackEnv(explicit), /HAPPIER_WEBAPP_URL=http:\/\/happier-agent-qa-embed\.localhost:19364/);
});

test('remote light Postgres admits the source-host authority without transporting its URL or secret', () => {
  const config = resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light', env: {
    HAPPIER_DB_PROVIDER: 'postgres', DATABASE_URL: 'postgresql://fixture:private-pg-secret@host/dev',
    HANDY_MASTER_SECRET: 'private-master-secret', HAPPIER_STACK_SHARED_DB_SOURCE_STACK: 'dev',
    HAPPIER_STACK_SHARED_DB_SOURCE_ENV_FILE: '/source-host/dev/env',
  } });
  assert.equal(config.dbProvider, 'postgres');
  assert.equal(config.environment.HAPPIER_STACK_SHARED_DB_SOURCE_ENV_FILE, '/source-host/dev/env');
  for (const target of [posix, windows]) {
    const { input } = buildRemoteStackCommand(target, {
      services: { server: true, expo: false, daemon: false }, serverUrl: 'http://127.0.0.1:43005',
      publicServerUrl: 'http://192.168.1.20:53005', activeServerId: 'stack_repo__id_default',
      stackName: 'repo-local-dev', remoteServerPort: 43005, remoteServerRuntimeConfig: config,
    });
    const decoded = projectedStackEnv(input);
    assert.match(decoded, /HAPPIER_DB_PROVIDER=postgres/);
    assert.doesNotMatch(decoded, /private-pg-secret|private-master-secret|DATABASE_URL=/);
  }
});

test('co-located remote server waits for deferred daemon credentials without creating another worker', () => {
  const options = {
    services: { server: true, expo: true, daemon: true },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://192.168.1.20:53005',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteServerPort: 43005,
    remoteExpoPort: 48081,
    remoteServerRuntimeConfig: {
      serverComponentName: 'happier-server-light',
      dbProvider: 'sqlite',
      environment: {},
    },
    deferDaemonStartUntilCredentials: true,
  };

  const { command, input } = buildRemoteStackCommand(posix, options);
  const posixRemoteStack = resolveRemoteStackStatePaths(posix, { stackName: options.stackName }).stackName;
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH=1/);
  assert.match(command, new RegExp(`stack dev .*${posixRemoteStack}`));

  const { input: ordinaryInput } = buildRemoteStackCommand(posix, {
    ...options,
    deferDaemonStartUntilCredentials: false,
  });
  assert.doesNotMatch(projectedStackEnv(ordinaryInput), /HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH/);

  const { input: windowsInput } = buildRemoteStackCommand(windows, options);
  assert.match(projectedStackEnv(windowsInput), /HAPPIER_STACK_DAEMON_WAIT_FOR_AUTH=1/);
});

test('attended dev-target Stack preserves attended server readiness on the target', () => {
  const { command } = buildRemoteStackCommand(posix, {
    services: { server: false, daemon: true },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://127.0.0.1:3005',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    attended: true,
  });

  assert.match(command, /export HAPPIER_STACK_TUI=1/);
  const { input: windowsInput } = buildRemoteStackCommand(windows, {
    services: { server: false, daemon: true },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://127.0.0.1:3005',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    attended: true,
  });
  const decodedWindowsCommand = windowsStackScript(windowsInput);
  assert.match(decodedWindowsCommand, /\$env:HAPPIER_STACK_TUI = '1'/);
});

test('remote Stack server receives the non-secret auth mail, email/password and mail-link origin settings, never the SMTP password', () => {
  const { input } = buildRemoteStackCommand(posix, {
    services: { server: true, expo: false, daemon: false },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://192.168.1.20:53005',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteServerPort: 43005,
    resolveServerPublicUrlOnTarget: false,
    remoteServerRuntimeConfig: {
      serverComponentName: 'happier-server-light',
      dbProvider: 'sqlite',
      environment: {
        HAPPIER_AUTH_EMAIL_SMTP_HOST: '127.0.0.1',
        HAPPIER_AUTH_EMAIL_SMTP_PORT: '1025',
        HAPPIER_AUTH_EMAIL_SMTP_SECURE: 'false',
        HAPPIER_AUTH_EMAIL_SMTP_USERNAME: 'mailer',
        HAPPIER_AUTH_EMAIL_SMTP_PASSWORD: 'smtp-secret-do-not-forward',
        HAPPIER_AUTH_EMAIL_FROM_ADDRESS: 'noreply@happier.localhost',
        HAPPIER_AUTH_EMAIL_FROM_NAME: 'Happier',
        HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: 'true',
        HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: 'true',
        HAPPIER_WEBAPP_URL: 'http://127.0.0.1:19364',
      },
    },
  });
  const command = projectedStackEnv(input);
  // Mailed links are rendered on the application origin; without it a remote server mails nothing.
  assert.match(command, /HAPPIER_WEBAPP_URL=http:\/\/127\.0\.0\.1:19364/);
  assert.match(command, /HAPPIER_AUTH_EMAIL_SMTP_HOST=127\.0\.0\.1/);
  assert.match(command, /HAPPIER_AUTH_EMAIL_SMTP_PORT=1025/);
  assert.match(command, /HAPPIER_AUTH_EMAIL_SMTP_SECURE=false/);
  assert.match(command, /HAPPIER_AUTH_EMAIL_SMTP_USERNAME=mailer/);
  assert.match(command, /HAPPIER_AUTH_EMAIL_FROM_ADDRESS=noreply@happier\.localhost/);
  assert.match(command, /HAPPIER_AUTH_EMAIL_FROM_NAME=Happier/);
  assert.match(command, /HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED=true/);
  assert.match(command, /HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED=true/);
  // The runtime config allowlist keeps inherited SMTP credentials off the worker.
  assert.doesNotMatch(command, /smtp-secret-do-not-forward|HAPPIER_AUTH_EMAIL_SMTP_PASSWORD/);
});

test('remote Stack server projects feature configuration without secrets on POSIX and Windows', () => {
  const environment = {
    HAPPIER_PUBLIC_PROFILE_REPORT_URL: 'mailto:qa-reports@happier.invalid',
    HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED: 'true',
    HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ENABLED: 'true',
    HAPPIER_FEATURE_TEAMS__ENABLED: 'false',
    HAPPIER_FEATURE_POLICY_ENV: 'preview',
    HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'qa.example.test',
    HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER: 'fixed_window',
    HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_MAX_REQUESTS: '120',
    HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_WINDOW_MS: '60000',
  };
  const config = resolveRemoteServerRuntimeConfig({
    serverComponentName: 'happier-server-light',
    env: {
      ...environment,
      HAPPIER_MASTER_SECRET: 'private-secret',
      HAPPIER_AUTH_EMAIL_SMTP_PASSWORD: 'smtp-secret-do-not-forward',
      UNRELATED_SETTING: 'unrelated',
    },
  });
  assert.deepEqual(config.environment, { ...environment, HAPPIER_INSTANCE_PING: '0', HAPPIER_WEB_LATENCY_TRACE: '1' });
  for (const target of [posix, windows]) {
    const { input } = buildRemoteStackCommand(target, {
      services: { server: true, expo: false, daemon: false },
      stackName: 'remote-qa', serverUrl: 'http://127.0.0.1:43005',
      publicServerUrl: 'https://qa.example.test', remoteServerPort: 43005,
      remoteServerRuntimeConfig: config,
    });
    const rendered = projectedStackEnv(input);
    for (const [key, value] of Object.entries(environment)) {
      assert.ok(rendered.includes(`${key}=${value}`), `${target.platform} omitted ${key}`);
    }
    assert.doesNotMatch(rendered, /HAPPIER_MASTER_SECRET|HAPPIER_AUTH_EMAIL_SMTP_PASSWORD|private-secret|smtp-secret-do-not-forward|UNRELATED_SETTING/);
  }
});

test('remote Stack server uses the stable outer public URL and projects only supported light/SQLite semantics', () => {
  const serverPlacedOptions = {
    services: { server: true, expo: true, daemon: false },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://192.168.1.20:53005',
    canonicalServerUrl: 'http://happier-repo-local-dev.localhost:53288',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteServerPort: 43005,
    remoteExpoPort: 48081,
    expoPublicUrl: 'http://192.168.1.20:18081',
    startMobile: true,
    resolveServerPublicUrlOnTarget: false,
    resolveExpoPublicUrlOnTarget: false,
    remoteServerRuntimeConfig: {
      serverComponentName: 'happier-server-light',
      dbProvider: 'sqlite',
      environment: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required',
        HAPPIER_SERVER_RETENTION__ENABLED: 'true',
        HAPPIER_SERVER_RETENTION__INTERVAL_MS: '60000',
        HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
        HAPPIER_SQLITE_BUSY_TIMEOUT_MS: '45000',
        HAPPIER_SQLITE_CONNECTION_LIMIT: '6',
        HAPPIER_DB_CONNECTION_LIMIT: '30',
        HAPPIER_STACK_SERVER_LOG_LEVEL: 'debug',
        HAPPIER_SERVER_LOG_LEVEL: 'info',
        HAPPIER_SERVER_LOG_FORMAT: 'json',
        HAPPIER_WEB_LATENCY_TRACE: '1',
        HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__ENABLED: '1',
        HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ARTIFACT_BYTES: '16777216',
        HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ACCOUNT_BYTES: '268435456',
        DATABASE_URL: 'postgresql://operator:do-not-forward@db.example.test/happier',
        HAPPIER_SERVER_LIGHT_DATA_DIR: '/private/remote-state',
        HAPPIER_STACK_SERVER_PORT: '9999',
        HAPPIER_MASTER_SECRET: 'never-forward-this',
      },
    },
  };
  const { command, input } = buildRemoteStackCommand(posix, serverPlacedOptions);
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_SERVER_PORT=43005/);
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_SERVER_COMPONENT=happier-server-light/);
  assert.match(projectedStackEnv(input), /HAPPIER_DB_PROVIDER=sqlite/);
  assert.match(projectedStackEnv(input), /HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY=required/);
  assert.match(projectedStackEnv(input), /HAPPIER_SERVER_RETENTION__ENABLED=true/);
  assert.match(projectedStackEnv(input), /HAPPIER_SERVER_RETENTION__SESSIONS__MODE=delete_inactive/);
  assert.match(projectedStackEnv(input), /HAPPIER_SQLITE_BUSY_TIMEOUT_MS=45000/);
  assert.match(projectedStackEnv(input), /HAPPIER_SQLITE_CONNECTION_LIMIT=6/);
  // The Postgres pool budget is the same server-owned choice as the SQLite one.
  assert.match(projectedStackEnv(input), /HAPPIER_DB_CONNECTION_LIMIT=30/);
  // A Stack's own server log level must reach its server wherever it is placed.
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_SERVER_LOG_LEVEL=debug/);
  assert.match(projectedStackEnv(input), /HAPPIER_SERVER_LOG_LEVEL=info/);
  // Its log format travels with the level: a debug level without the chosen format falls back to pretty.
  assert.match(projectedStackEnv(input), /HAPPIER_SERVER_LOG_FORMAT=json/);
  // So does its request-latency trace switch, the server's existing correlation owner.
  assert.match(projectedStackEnv(input), /HAPPIER_WEB_LATENCY_TRACE=1/);
  assert.doesNotMatch(projectedStackEnv(input), /do-not-forward|private\/remote-state|never-forward-this|HAPPIER_MASTER_SECRET/);
  assert.match(command, /--server-public-url=.*192\.168\.1\.20:53005/);
  // The originating Stack owns the signed auth audience: the remote server must sign the origin's
  // canonical origin, not one derived from the remote target's own Stack name and port.
  assert.match(projectedStackEnv(input), /HAPPIER_CANONICAL_SERVER_URL=http:\/\/happier-repo-local-dev\.localhost:53288/);
  const { input: windowsServerInput } = buildRemoteStackCommand(windows, serverPlacedOptions);
  for (const rendered of [projectedStackEnv(input), projectedStackEnv(windowsServerInput)]) {
    assert.match(rendered, /HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__ENABLED=1/);
    assert.match(rendered, /HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ARTIFACT_BYTES=16777216/);
    assert.match(rendered, /HAPPIER_FEATURE_PLUGINS_UI_ARTIFACT_HOSTING__MAX_ACCOUNT_BYTES=268435456/);
  }
  assert.match(
    projectedStackEnv(windowsServerInput),
    /HAPPIER_CANONICAL_SERVER_URL=http:\/\/happier-repo-local-dev\.localhost:53288/,
  );
  assert.match(projectedStackEnv(windowsServerInput), /HAPPIER_WEB_LATENCY_TRACE=1/);
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_EXPO_DEV_PORT=48081/);
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_EXPO_HOST=localhost/);
  assert.match(projectedStackEnv(input), /EXPO_PACKAGER_PROXY_URL=http:\/\/192\.168\.1\.20:18081/);
  assert.match(command, /--no-daemon/);
  assert.match(command, /--mobile/);
  assert.doesNotMatch(command, /--no-server/);
  assert.doesNotMatch(command, /--no-ui/);

  const { command: expoOnly, input: expoOnlyInput } = buildRemoteStackCommand(posix, {
    services: { server: false, expo: true, daemon: false },
    serverUrl: 'http://127.0.0.1:43006',
    publicServerUrl: 'http://192.168.1.20:53005',
    canonicalServerUrl: 'http://happier-repo-local-dev.localhost:53288',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteExpoPort: 48081,
  });
  assert.doesNotMatch(projectedStackEnv(expoOnlyInput), /HAPPIER_CANONICAL_SERVER_URL/);
  assert.match(expoOnly, /--no-server/);
  assert.match(expoOnly, /--server-url=.*127\.0\.0\.1:43006/);
  assert.match(expoOnly, /--server-public-url=.*192\.168\.1\.20:53005/);
});

test('remote target resolves automatically detected mobile public addresses at its own startup', () => {
  const { command, input } = buildRemoteStackCommand(posix, {
    services: { server: true, expo: true, daemon: false },
    serverUrl: 'http://127.0.0.1:52753',
    // This is the stale guest address that must not be injected into the Mac target.
    publicServerUrl: 'http://192.168.5.15:52753',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteServerPort: 52753,
    remoteExpoPort: 30685,
    expoPublicPort: 18829,
    expoPublicUrl: 'http://192.168.5.15:18829',
    startMobile: true,
    resolveServerPublicUrlOnTarget: true,
    resolveExpoPublicUrlOnTarget: true,
    remoteServerRuntimeConfig: {
      serverComponentName: 'happier-server-light',
      dbProvider: 'sqlite',
      environment: {},
    },
  });

  assert.match(command, /--mobile/);
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_EXPO_HOST=localhost/);
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_EXPO_PUBLIC_PORT=18829/);
  assert.match(projectedStackEnv(input), /HAPPIER_STACK_EXPO_DEV_PORT=30685/);
  assert.doesNotMatch(projectedStackEnv(input), /EXPO_PACKAGER_PROXY_URL=/);
  assert.doesNotMatch(command, /--server-public-url=/);
  assert.doesNotMatch(command, /192\.168\.5\.15/);
});

test('remote Stack server fails closed for unsupported server flavors and SQLite providers', () => {
  const base = {
    services: { server: true, expo: false, daemon: false },
    serverUrl: 'http://127.0.0.1:43005',
    publicServerUrl: 'http://192.168.1.20:53005',
    activeServerId: 'stack_repo__id_default',
    stackName: 'repo-local-dev',
    remoteServerPort: 43005,
  };

  assert.throws(
    () => buildRemoteStackCommand(posix, {
      ...base,
      remoteServerRuntimeConfig: {
        serverComponentName: 'happier-server',
        environment: {},
      },
    }),
    /only supports.*happier-server-light/i,
  );
  assert.throws(
    () => buildRemoteStackCommand(posix, {
      ...base,
      remoteServerRuntimeConfig: {
        serverComponentName: 'happier-server-light',
        dbProvider: 'pglite',
        environment: {},
      },
    }),
    /only supports.*sqlite/i,
  );
});

test('SSH forwarding supports local and reverse routes in one transport owner', () => {
  const args = buildSshForwardArgs(posix, {
    forwards: [
      { direction: 'reverse', listenHost: '127.0.0.1', listenPort: 43005, targetHost: '127.0.0.1', targetPort: 3005 },
      { direction: 'local', listenHost: '0.0.0.0', listenPort: 18081, targetHost: 'localhost', targetPort: 48081 },
    ],
  });
  assert.deepEqual(args.slice(0, 5), [
    '-T',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
  ]);
  assert.deepEqual(
    args.slice(-6),
    [
      '-R',
      '127.0.0.1:43005:127.0.0.1:3005',
      '-L',
      '*:18081:localhost:48081',
      '-N',
      'happier-stack-linux',
    ],
  );
});

test('SSH reverse dynamic forwarding keeps canonical browser origins and resolves from the controller', () => {
  const args = buildSshForwardArgs(posix, { forwards: [
    { direction: 'reverse-dynamic', listenHost: '127.0.0.1', listenPort: 43005 },
    { direction: 'local', listenPort: 18081, targetPort: 48081 },
  ] });
  assert.equal(args[args.indexOf('-R') + 1], '127.0.0.1:43005');
  assert.equal(args[args.indexOf('-L') + 1], '127.0.0.1:18081:127.0.0.1:48081');
});

test('runtime relay configuration reaches the separately placed server', () => {
  const relay = { HAPPIER_IROH_RELAY_POLICY: 'automatic', HAPPIER_IROH_RELAY_URLS: 'https://relay.example.ts.net:8443' };
  const config = resolveRemoteServerRuntimeConfig({ serverComponentName: 'happier-server-light', env: { ...relay,
    HAPPIER_DB_PROVIDER: 'sqlite' } });
  for (const [key, value] of Object.entries(relay)) assert.equal(config.environment[key], value);
});

test('runtime relay configuration and its withdrawal reach separately placed daemons on both platforms', () => {
  for (const target of [posix, windows]) for (const enabled of [true, false]) {
    const relay = { HAPPIER_IROH_RELAY_POLICY: enabled ? 'automatic' : 'disabled',
      HAPPIER_IROH_RELAY_URLS: enabled ? 'https://relay.example.ts.net:8443' : '',
      HAPPIER_STACK_IROH_RELAY: '0' };
    const { input } = buildRemoteStackCommand(target, { services: { daemon: true },
      serverUrl: 'http://127.0.0.1:43005', stackName: 'relay-qa', env: relay });
    const text = projectedStackEnv(input);
    for (const [key, value] of Object.entries(relay).filter(([key]) => key !== 'HAPPIER_STACK_IROH_RELAY')) {
      assert.ok(text.includes(`${key}=${value}`), `omitted ${key}`);
    }
    assert.ok(!text.includes('HAPPIER_STACK_IROH_RELAY='), 'a controller opt-out must not retire a different host relay');
  }
});
