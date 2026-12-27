import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { createTempFixture } from './testkit/core/temp_fixture.mjs';
import { runCommandCapture, runNodeCapture } from './testkit/core/run_node_capture.mjs';
import { resolveMutagenSessionName } from './utils/dev_targets/mutagen_project.mjs';

const script = new URL('./host.mjs', import.meta.url).pathname;
const launcher = new URL('../bin/hstack.mjs', import.meta.url).pathname;

test('primary assign selects an enrolled path-parity SSH target and restores Lima by changing only the profile', async t => {
  const fixture = await createTempFixture(t);
  const home = fixture.path('home');
  const stacks = fixture.path('stacks');
  const bin = fixture.path('bin');
  await Promise.all([mkdir(home), mkdir(join(stacks, 'lane'), { recursive: true }), mkdir(bin)]);
  const profile = { version: 2, mode: 'managed-lima', activation: 'active', instance: 'retained-vm',
    autoMount: true, hostMountDir: join(home, 'vm-home'),
    limaHome: '/controller/lima', profile: 'balanced', pressureProfile: 'none',
    guestWorkspaceDir: '/remote/workspace', mirrorWorkspaceDir: '/controller/mirror',
    controllerEntrypoint: '/controller/bridge.mjs', workspaces: [{ id: '0.3', stackName: 'lane',
      hostSourceDir: '/controller/source', hostMirrorDir: '/controller/mirror/0.3', guestDir: '/remote/workspace/0.3' }] };
  const profilePath = join(home, 'execution-host.json');
  await writeFile(profilePath, JSON.stringify(profile));
  const targets = [{ name: 'nl2', platform: 'posix', ssh: 'enrolled-nl2', repoDir: '/remote/workspace/0.3', cliHomeDir: '/remote/cli' },
    { name: 'wrong-path', platform: 'posix', ssh: 'enrolled-other', repoDir: '/worker/copy', cliHomeDir: '/remote/cli' }];
  const config = JSON.stringify({ version: 3, targets });
  const configPath = join(stacks, 'lane', 'dev-targets.json');
  await writeFile(configPath, config);
  for (const command of ['ssh', 'limactl', 'mutagen', 'tailscale']) {
    await writeFile(join(bin, command), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  }
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: home, HAPPIER_STACK_STORAGE_DIR: stacks,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1', PATH: `${bin}:${process.env.PATH}` };
  const invoke = target => runNodeCapture([launcher, 'dev-vm', 'primary', 'assign', target, '--stack=lane', '--json'], { env });
  for (const target of ['unknown', 'wrong-path']) {
    const rejected = await invoke(target);
    assert.equal(rejected.code, 1);
    assert.equal(await readFile(profilePath, 'utf8'), JSON.stringify(profile));
  }
  const assigned = await invoke('nl2');
  assert.equal(assigned.code, 0, assigned.stderr);
  assert.equal(JSON.parse(assigned.stdout).workloadMoved, false);
  const { hostMountDir: previousMountDir, ...retained } = profile;
  assert.deepEqual(JSON.parse(await readFile(profilePath, 'utf8')), { ...retained, mode: 'ssh-dev-target',
    sshPrimary: { targetName: 'nl2', stackName: 'lane' } });
  const status = await runNodeCapture([launcher, 'dev-vm', 'primary', 'status', '--stack=lane', '--json'], { env });
  assert.equal(status.code, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).primary.targetName, 'nl2');
  assert.equal(JSON.parse(status.stdout).configuration.state, 'available');
  const restored = await invoke('lima');
  assert.equal(restored.code, 0, restored.stderr);
  assert.deepEqual(JSON.parse(await readFile(profilePath, 'utf8')), retained);
  assert.equal(await readFile(configPath, 'utf8'), config);
});

test('primary switch dry-run describes the complete handoff without invoking transports or changing configuration', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-primary-dry-run-' });
  const home = fixture.path('home');
  const stacks = fixture.path('stacks');
  const bin = fixture.path('bin');
  await Promise.all([mkdir(home, { recursive: true }), mkdir(join(stacks, 'lane'), { recursive: true }), mkdir(bin)]);
  const path = join(stacks, 'lane', 'dev-targets.json');
  const config = JSON.stringify({ version: 3, targets: [{ name: 'nl1', platform: 'posix', ssh: 'fixture-nl1',
    sshConfigFile: fixture.path('secret-ssh-config'), repoDir: '/home/leeroy.guest/.happier-stack/workspace/0.3',
    cliHomeDir: '/home/leeroy.guest/.happier/stacks/lane/cli' }], runtimePlacement: {}, commandExecution: { mode: 'local' } });
  await writeFile(path, config);
  for (const command of ['ssh', 'limactl', 'mutagen', 'tailscale']) {
    await writeFile(join(bin, command), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  }
  const env = { ...process.env, HAPPIER_STACK_HOME_DIR: home, HAPPIER_STACK_STORAGE_DIR: stacks,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1', PATH: `${bin}:${process.env.PATH}` };
  const result = await runNodeCapture([script, 'primary', 'switch', 'nl1', '--stack=lane', '--dry-run', '--pause-agents', '--pause-timeout=120', '--json'], { env });
  assert.equal(result.code, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.dryRun, true);
  assert.equal(data.executable, false);
  assert.equal(data.target.name, 'nl1');
  assert.deepEqual(data.steps.map(step => step.id), ['preflight', 'quiesce', 'final-sync', 'database-replica',
    'start-primary', 'reverse-sync', 'worker-sync', 'move-role', 'post-verify']);
  assert.equal(data.steps[1].refuseMidTurnUnlessForce, true);
  assert.equal(data.steps[2].requireZeroPending, true);
  assert.equal(data.steps[4].requireSingleWriter, true);
  assert.equal(data.steps[8].verifyMachineIdentity, true);
  assert.deepEqual(data.sessionControl, { stackName: 'repo-remote-dev-d72117acdb', adapter: '0.2-public-cli',
    pauseAgents: true, timeoutSeconds: 120, permissionMode: 'require-explicit-authoritative-mode', handoff: 'canonical-existing-state-reachability-required' });
  assert.equal(data.primary.authority, 'unresolved');
  assert.ok(data.blockers.some(blocker => blocker.code === 'PRIMARY_API_MOVE_UNAVAILABLE'));
  assert.ok(data.blockers.some(blocker => blocker.code === 'NATIVE_RESTORE_PROOF_UNAVAILABLE'));
  assert.ok(!data.blockers.some(blocker => blocker.code === 'WORK_SESSION_CONTRACT_UNAVAILABLE'));
  assert.doesNotMatch(result.stdout, /secret-ssh-config|fixture-nl1/);
  assert.equal(await readFile(path, 'utf8'), config);
  assert.deepEqual(await readdir(home), []);
  const rejected = await runNodeCapture([script, 'primary', 'switch', 'nl1', '--stack=lane', '--force', '--json'], { env });
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /PRIMARY_SWITCH_NOT_READY/);
  assert.equal(await readFile(path, 'utf8'), config);
});

test('primary verify restore-test refuses fixture-only certification before transport or profile access', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-primary-restore-refusal-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  await mkdir(home);
  await mkdir(bin);
  // Any profile access would fail too; restore certification refusal must come
  // before configuration loading, not after a mutating or partial restore.
  await writeFile(join(home, 'execution-host.json'), 'invalid fixture profile');
  for (const command of ['ssh', 'limactl', 'mutagen']) {
    await writeFile(join(bin, command), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  }
  const result = await runNodeCapture([script, 'primary', 'verify', '--restore-test', '--json'], {
    env: { ...process.env, HAPPIER_STACK_HOME_DIR: home, HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1', PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /RESTORE_TEST_UNAVAILABLE/);
  assert.equal(await readFile(join(home, 'execution-host.json'), 'utf8'), 'invalid fixture profile');
});

test('primary status exposes unavailable standby and database evidence instead of treating worker placement as primary authority', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-primary-status-' });
  const home = fixture.path('home');
  const stacks = fixture.path('stacks');
  await mkdir(join(stacks, 'lane'), { recursive: true });
  await writeFile(join(stacks, 'lane', 'dev-targets.json'), JSON.stringify({ version: 3, targets: [{ name: 'nl1',
    platform: 'posix', ssh: 'fixture-nl1', repoDir: '/worker/repo', cliHomeDir: '/worker/cli' }],
    runtimePlacement: { server: { mode: 'prefer-target', target: 'nl1' } }, commandExecution: { mode: 'local' } }));
  const result = await runNodeCapture([script, 'primary', 'status', '--stack=lane', '--json'], {
    env: { ...process.env, HAPPIER_STACK_HOME_DIR: home, HAPPIER_STACK_STORAGE_DIR: stacks,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1' },
  });
  assert.equal(result.code, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.primary.authority, 'unresolved');
  assert.equal(data.serverPlacement.target, 'nl1');
  assert.equal(data.standby.state, 'unverified');
  assert.equal(data.standby.syncLag, null);
  assert.equal(data.database.lastReplicaAt, null);
  assert.equal(data.database.state, 'unverified');
});

test('ghops LaunchAgent installs, updates, diagnoses and removes through the recovery owner', async (t) => {
  const owner = await import('./utils/execution_host/recovery.mjs');
  assert.equal(typeof owner.installExecutionHostGhopsBroker, 'function');
  const fixture = await createTempFixture(t, { prefix: 'g-la-', parentDir: '/tmp' });
  const calls = [];
  let loaded = false;
  const boundary = { capture: async (command, args) => {
    assert.equal(command, 'launchctl');
    calls.push(args);
    if (args[0] === 'bootstrap') loaded = true;
    if (args[0] === 'bootout') loaded = false;
    return { exitCode: args[0] === 'print' && !loaded ? 113 : 0, out: '', err: '' };
  } };
  const options = { env: { HAPPIER_STACK_HOME_DIR: fixture.path('stack-home'),
    HAPPIER_GITHUB_BOT_TOKEN: 'must-not-be-persisted' }, homeDir: fixture.path('home'),
  platform: 'darwin', uid: process.getuid(), boundary, rootDirectory: fixture.root };
  const missing = await owner.inspectExecutionHostGhopsBroker(options);
  assert.equal(missing.installed, false);
  const installed = await owner.installExecutionHostGhopsBroker({ ...options, programArgs: ['/pinned/node', '/repo/broker.mjs'] });
  const plist = await readFile(installed.paths.plistPath, 'utf8');
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>/);
  assert.doesNotMatch(plist, /must-not-be-persisted|HAPPIER_GITHUB_BOT_TOKEN/);
  assert.equal(installed.launchAgent.loaded, true);
  assert.equal(calls.some((args) => args[0] === 'bootstrap'), true);
  await owner.installExecutionHostGhopsBroker({ ...options, programArgs: ['/updated/node', '/repo/broker.mjs'] });
  assert.match(await readFile(installed.paths.plistPath, 'utf8'), /\/updated\/node/);
  const { startGhopsCredentialBroker } = await import('./utils/execution_host/ghops_credential_broker.mjs');
  const broker = await startGhopsCredentialBroker({ rootDirectory: options.rootDirectory, readCredential: () => ({}) });
  t.after(() => broker.close());
  const status = await owner.inspectExecutionHostGhopsBroker(options);
  assert.equal(status.installed, true);
  assert.equal(status.launchAgent.loaded, true);
  assert.equal(status.socketLive, true);
  assert.equal(status.fixCommand, 'node apps/stack/bin/hstack.mjs dev-vm recovery enable --json');
  await broker.close();
  assert.equal((await owner.inspectExecutionHostGhopsBroker(options)).socketLive, false);
  await owner.removeExecutionHostGhopsBroker(options);
  assert.equal((await owner.inspectExecutionHostGhopsBroker(options)).installed, false);
  await assert.rejects(owner.installExecutionHostGhopsBroker({ ...options, programArgs: ['/node', '/broker.mjs'],
    boundary: { capture: async () => ({ exitCode: 1, err: 'no GUI session' }) } }), /no GUI session/);
});

test('ghops LaunchAgent update preserves a loaded job when bootstrap collides or restart fails', async (t) => {
  const owner = await import('./utils/execution_host/recovery.mjs');
  const fixture = await createTempFixture(t, { prefix: 'g-up-', parentDir: '/tmp' });
  let loaded = true;
  let restartFails = false;
  let restarts = 0;
  const options = { env: { HAPPIER_STACK_HOME_DIR: fixture.path('stack-home') },
    homeDir: fixture.path('home'), platform: 'darwin', uid: process.getuid(),
    programArgs: ['/pinned/node', '/repo/broker.mjs'],
    // launchctl is the OS boundary. bootout returns before service teardown,
    // reproducing macOS's Operation already in progress on immediate bootstrap.
    boundary: { capture: async (_command, args) => {
      if (args[0] === 'bootout') { loaded = false; return { exitCode: 0 }; }
      if (args[0] === 'bootstrap') return { exitCode: 37, err: 'Operation already in progress' };
      if (args[0] === 'print') return { exitCode: loaded ? 0 : 113 };
      if (args[0] === 'kickstart') {
        if (!loaded || restartFails) return { exitCode: 1, err: 'restart refused' };
        restarts++;
      }
      return { exitCode: 0 };
    } },
  };
  const result = await owner.installExecutionHostGhopsBroker(options);
  assert.equal(loaded, true);
  assert.equal(result.launchAgent.loaded, true);
  assert.equal(restarts, 1);
  restartFails = true;
  await assert.rejects(owner.installExecutionHostGhopsBroker(options), /restart refused/);
  assert.equal(loaded, true, 'a failed update must retain the incumbent LaunchAgent');
});

test('ghops LaunchAgent install reports bootstrap failure with the exact repo-local recovery command', async (t) => {
  const owner = await import('./utils/execution_host/recovery.mjs');
  const fixture = await createTempFixture(t, { prefix: 'g-fail-', parentDir: '/tmp' });
  await assert.rejects(owner.installExecutionHostGhopsBroker({
    env: { HAPPIER_STACK_HOME_DIR: fixture.path('stack-home') }, homeDir: fixture.path('home'),
    platform: 'darwin', uid: process.getuid(), programArgs: ['/pinned/node', '/repo/broker.mjs'],
    boundary: { capture: async (_command, args) => ({ exitCode: args[0] === 'enable' ? 0 : 113,
      err: 'no GUI session' }) },
  }), (error) => {
    assert.match(error.message, /no GUI session/);
    assert.ok(error.message.includes('node apps/stack/bin/hstack.mjs dev-vm recovery enable --json'));
    return true;
  });
});

test('host status reports an absent candidate without creating or starting a VM', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-host-status-' });
  const result = await runNodeCapture([script, 'status', '--json'], {
    env: {
      ...process.env,
      HAPPIER_STACK_HOME_DIR: fixture.path('home'),
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    configured: false,
    authoritative: false,
    activation: null,
    doctor: null,
  });
});

test('dev-vm setup preserves retained mount configuration when mount overrides are omitted', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-setup-mount-preservation-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const limaHome = fixture.path('lima');
  const mountDir = fixture.path('vm-home');
  const launchctlLog = fixture.path('launchctl.log');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(bin, 'uname'), '#!/bin/sh\nprintf "Darwin\\n"\n', 'utf8'),
    writeFile(join(bin, 'launchctl'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${launchctlLog}'\nexit 0\n`, 'utf8'),
    writeFile(join(bin, 'limactl'), [
      '#!/bin/sh',
      `state=${JSON.stringify(fixture.path('instance-state'))}`,
      'if [ "$1" = "--version" ]; then printf "limactl version 2.1.0\\n"; exit 0; fi',
      'if [ "$1" = "list" ]; then',
      '  if [ ! -f "$state" ]; then printf "No instance matching candidate found. unmatched instances\\n" >&2; exit 1; fi',
      '  printf \'{"name":"candidate","status":"%s"}\\n\' "$(cat "$state")"',
      '  exit 0',
      'fi',
      'if [ "$1" = "create" ]; then printf "Stopped\\n" > "$state"; exit 0; fi',
      'if [ "$1" = "restart" ]; then printf "Running\\n" > "$state"; exit 0; fi',
      'if [ "$1" = "shell" ]; then',
      '  case "$*" in',
      '    *HAPPIER_SWAP_GIB*) printf "{\\"ok\\":true}\\n" ;;',
      '    *printf*HOME*USER*) printf "/home/happier\\0happier" ;;',
      '  esac',
      '  exit 0',
      'fi',
      'exit 0',
      '',
    ].join('\n'), 'utf8'),
    writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
      version: 1,
      mode: 'managed-lima',
      activation: 'candidate',
      instance: 'candidate',
      limaHome,
      profile: 'small',
      diskImageFormat: 'asif',
      pressureProfile: 'none',
      guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
      mirrorWorkspaceDir: fixture.path('workspace-mirror'),
      autoMount: true,
      hostMountDir: mountDir,
    })}\n`, 'utf8'),
  ]);
  await Promise.all([
    chmod(join(bin, 'uname'), 0o755),
    chmod(join(bin, 'launchctl'), 0o755),
    chmod(join(bin, 'limactl'), 0o755),
  ]);

  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HAPPIER_STACK_HOME_DIR: home,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
  };
  const result = await runNodeCapture([script, 'setup', '--no-install', '--json'], { env });

  assert.equal(result.code, 0, result.stderr);
  if (process.platform === 'darwin') {
    const broker = JSON.parse(result.stdout).ghopsBroker;
    assert.equal(broker.paths.plistPath, join(home, 'Library', 'LaunchAgents', 'dev.happier.stack.ghops-credential-broker.plist'));
    assert.match(await readFile(launchctlLog, 'utf8'), /bootstrap gui\//);
  }
  assert.deepEqual(JSON.parse(await readFile(join(home, 'execution-host.json'), 'utf8')), {
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'candidate',
    limaHome,
    profile: 'small',
    diskImageFormat: 'asif',
    pressureProfile: 'none',
    guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('workspace-mirror'),
    autoMount: true,
    hostMountDir: mountDir,
  });
});

test('dev-vm forward status reads the execution-host-owned tunnel state without starting the VM', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-forward-status-' });
  const home = fixture.path('home');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(fixture.path('mirror'), { recursive: true }),
  ]);
  await writeFile(fixture.path('home', 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'candidate',
    limaHome: fixture.path('lima'),
    profile: 'small',
    guestWorkspaceDir: '/home/happier/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`, 'utf8');

  const result = await runNodeCapture([script, 'forward', 'status', '--json'], {
    env: {
      ...process.env,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'absent');
});

test('dev-vm exec preserves an explicit guest cwd through direct hstack and the pnpm convenience command', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-host-exec-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const log = fixture.path('limactl.log');
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(fixture.path('mirror'), { recursive: true });
  await writeFile(fixture.path('bin', 'uname'), '#!/bin/sh\necho Darwin\n', 'utf8');
  const instance = {
    name: 'candidate', status: 'Running', vmType: 'vz', arch: 'aarch64',
    cpus: 8, memory: 16 * 1024 ** 3, disk: 160 * 1024 ** 3,
    config: {
      mounts: [],
      vmOpts: { vz: { diskImageFormat: 'raw', rosetta: { enabled: false, binfmt: false } } },
      ssh: { forwardAgent: false },
      containerd: { user: false, system: false },
      portForwards: [
        { guestIP: '0.0.0.0', guestIPMustBeZero: false, proto: 'any', ignore: true },
      ],
    },
  };
  await writeFile(fixture.path('bin', 'limactl'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
    'if [ "$1" = "--version" ]; then echo "limactl version 2.1.0"; exit 0; fi',
    `if [ "$1" = "list" ]; then echo '${JSON.stringify(instance)}'; exit 0; fi`,
    'exit 0',
    '',
  ].join('\n'), 'utf8');
  await Promise.all([
    chmod(fixture.path('bin', 'uname'), 0o755),
    chmod(fixture.path('bin', 'limactl'), 0o755),
  ]);
  await writeFile(fixture.path('home', 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'candidate',
    limaHome: fixture.path('lima'),
    profile: 'small',
    guestWorkspaceDir: '/home/happier/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`, 'utf8');

  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
    HAPPIER_STACK_HOME_DIR: home,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
  };
  const command = ['exec', '--guest-cwd=/home/happier/workspace/dev', '--', 'sh', '-lc', 'pwd'];

  const direct = await runNodeCapture([launcher, 'dev-vm', ...command], { env });
  assert.equal(direct.code, 0, direct.stderr);

  const pnpm = await runCommandCapture('pnpm', ['--silent', 'run', 'dev-vm', ...command], {
    cwd: new URL('..', import.meta.url).pathname,
    env,
  });
  assert.equal(pnpm.code, 0, pnpm.stderr);

  const calls = await readFile(log, 'utf8');
  assert.equal((calls.match(/shell --workdir \/home\/happier\/workspace\/dev candidate -- systemd-run --user --scope --quiet --unit=\S+ -- sh -lc pwd/g) ?? []).length, 2);
  assert.doesNotMatch(calls, /create|delete/);
});

test('dev-vm help gives the pnpm forwarding form for guest cwd arguments', async () => {
  const result = await runNodeCapture([launcher, 'dev-vm', '--help'], {
    env: {
      ...process.env,
      HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(
    result.stdout,
    /pnpm --silent run dev-vm exec --guest-cwd=\/absolute\/path -- COMMAND \[ARG\.\.\.\]/,
  );
  assert.match(result.stdout, /hstack dev-vm stop \[--force\] \[--json\]/);
  assert.match(result.stdout, /hstack dev-vm restart \[--force\] \[--json\]/);
  assert.match(result.stdout, /hstack dev-vm capacity show \[--json\]/);
  assert.match(result.stdout, /hstack dev-vm capacity set shared\|dedicated/);
});

test('dev-vm capacity show reports the execution host presets without starting the VM', async (t) => {
  const fixture = await createDevVmLifecycleFixture(t);
  const profilePath = join(fixture.env.HAPPIER_STACK_HOME_DIR, 'execution-host.json');
  const profile = JSON.parse(await readFile(profilePath, 'utf8'));
  profile.capacity = {
    mode: 'dedicated',
    shared: { cpus: 10, memoryGiB: 48 },
    dedicated: { cpus: 14, memoryGiB: 72 },
  };
  await writeFile(profilePath, `${JSON.stringify(profile)}\n`, 'utf8');

  const result = await runNodeCapture([script, 'capacity', 'show', '--json'], { env: fixture.env });

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), profile.capacity);
  await assert.rejects(readFile(fixture.callsPath, 'utf8'), /ENOENT/);
});

async function createDevVmLifecycleFixture(t, { withLiveTunnelLock = false } = {}) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-lifecycle-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const limaHome = fixture.path('lima');
  const statePath = fixture.path('instance-state');
  const callsPath = fixture.path('limactl.log');
  const networksPath = fixture.path('networks.json');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(fixture.path('mirror'), { recursive: true }),
    writeFile(statePath, 'Running\n', 'utf8'),
    writeFile(networksPath, '[]\n', 'utf8'),
  ]);
  await writeFile(join(bin, 'limactl'), [
    '#!/bin/sh',
    `state=${JSON.stringify(statePath)}`,
    `calls=${JSON.stringify(callsPath)}`,
    `networks=${JSON.stringify(networksPath)}`,
    'printf "%s\\n" "$*" >> "$calls"',
    'if [ "$1" = "--version" ]; then echo "limactl version 2.1.0"; exit 0; fi',
    'if [ "$1" = "list" ]; then',
    '  status=$(cat "$state")',
    '  printf \'{"name":"candidate","status":"%s","vmType":"vz","arch":"aarch64","cpus":8,"memory":17179869184,"disk":171798691840,"config":{"networks":%s,"mounts":[],"vmOpts":{"vz":{"diskImageFormat":"raw","rosetta":{"enabled":false,"binfmt":false}}},"ssh":{"forwardAgent":false},"containerd":{"user":false,"system":false},"portForwards":[{"guestIP":"0.0.0.0","guestIPMustBeZero":false,"proto":"any","ignore":true}]}}\\n\' "$status" "$(cat "$networks")"',
    '  exit 0',
    'fi',
    'if [ "$1" = "stop" ]; then printf "Stopped\\n" > "$state"; exit 0; fi',
    'if [ "$1" = "restart" ]; then printf "Running\\n" > "$state"; exit 0; fi',
    'if [ "$1" = "edit" ]; then',
    '  if [ "$3" = "--set" ]; then printf "%s\\n" "$4" | sed "s/^\\.networks = //" > "$networks"; fi',
    '  exit 0',
    'fi',
    'exit 90',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n', 'utf8');
  await Promise.all([
    chmod(join(bin, 'limactl'), 0o755),
    chmod(join(bin, 'uname'), 0o755),
  ]);
  await writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
    version: 2,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'candidate',
    limaHome,
    profile: 'small',
    pressureProfile: 'none',
    guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
    autoMount: false,
    controllerEntrypoint: fixture.path('mirror', '0.3', 'apps', 'stack', 'scripts', 'execution_host_bridge.mjs'),
    workspaces: [{
      id: '0.3',
      hostSourceDir: fixture.path('source'),
      hostMirrorDir: fixture.path('mirror', '0.3'),
      guestDir: '/home/happier/.happier-stack/workspace/0.3',
    }],
  })}\n`, 'utf8');
  if (withLiveTunnelLock) {
    const lockDir = join(home, 'execution-host-tunnels');
    await mkdir(lockDir, { recursive: true });
    const now = Date.now();
    await writeFile(join(lockDir, 'candidate-0.3.json.lock'), JSON.stringify({
      pid: process.pid,
      createdAtMs: now,
      updatedAtMs: now,
    }), 'utf8');
  }
  return {
    callsPath,
    statePath,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  };
}

test('dev-vm stop --force bypasses a wedged tunnel lock and forces the retained VM down', async (t) => {
  const fixture = await createDevVmLifecycleFixture(t, { withLiveTunnelLock: true });

  const mountCalls = join(fixture.env.HAPPIER_STACK_HOME_DIR, 'mount-calls');
  const mountCommand = join(fixture.env.PATH.split(':')[0], 'mount');
  await writeFile(mountCommand, `#!/bin/sh\nprintf inspected > '${mountCalls}'\nexit 1\n`, 'utf8');
  await chmod(mountCommand, 0o755);

  const result = await runNodeCapture([script, 'stop', '--force', '--json'], { env: fixture.env });
  await assert.rejects(readFile(mountCalls, 'utf8'), /ENOENT/);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'Stopped');
  assert.equal((await readFile(fixture.statePath, 'utf8')).trim(), 'Stopped');
  const calls = await readFile(fixture.callsPath, 'utf8');
  assert.match(calls, /^stop --force candidate$/m);
  assert.doesNotMatch(calls, /^(?:create|delete|start|restart)\b/m);
});

test('dev-vm network apply requires owner restart permission and reaches the retained lifecycle', async (t) => {
  const fixture = await createDevVmLifecycleFixture(t);
  const refused = await runNodeCapture([script, 'network', 'apply', '--json'], { env: fixture.env });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /--force/);
  assert.doesNotMatch(await readFile(fixture.callsPath, 'utf8'), /^(stop|edit|restart) /m);
  const result = await runNodeCapture([script, 'network', 'apply', '--force', '--json'], { env: fixture.env });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).changed, true);
  const calls = (await readFile(fixture.callsPath, 'utf8')).split('\n');
  const mutations = calls.filter((line) => /^(stop|edit|restart) /.test(line));
  assert.equal(mutations.length, 3);
  assert.match(mutations[0], /^stop candidate$/);
  assert.match(mutations[1], /^edit --tty=false --set \.networks = /);
  assert.match(mutations[2], /^restart candidate$/);
  assert.equal(await readFile(fixture.statePath, 'utf8'), 'Running\n');
});

test('dev-vm restart stops and starts the retained VM through the canonical lifecycle', async (t) => {
  const fixture = await createDevVmLifecycleFixture(t);

  const result = await runNodeCapture([script, 'restart', '--json'], { env: fixture.env });

  assert.equal(result.code, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.status, 'Running');
  assert.equal(payload.stop.status, 'Stopped');
  assert.equal(payload.start.status, 'Running');
  assert.equal((await readFile(fixture.statePath, 'utf8')).trim(), 'Running');
  const calls = await readFile(fixture.callsPath, 'utf8');
  assert.match(calls, /^stop candidate$/m);
  assert.match(calls, /^restart candidate$/m);
  assert.doesNotMatch(calls, /^(?:create|delete|start)\b/m);
});

test('dev-vm capacity set --force persists the selected presets and reconciles only the retained VM', async (t) => {
  const fixture = await createDevVmLifecycleFixture(t);

  const result = await runNodeCapture([
    script,
    'capacity',
    'set',
    'shared',
    '--shared-cpus=6',
    '--shared-memory-gib=16',
    '--dedicated-cpus=12',
    '--dedicated-memory-gib=32',
    '--force',
    '--json',
  ], { env: fixture.env });

  assert.equal(result.code, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.restarted, true);
  assert.deepEqual(payload.capacity, {
    mode: 'shared',
    shared: { cpus: 6, memoryGiB: 16 },
    dedicated: { cpus: 12, memoryGiB: 32 },
  });
  const saved = JSON.parse(await readFile(join(fixture.env.HAPPIER_STACK_HOME_DIR, 'execution-host.json'), 'utf8'));
  assert.deepEqual(saved.capacity, payload.capacity);
  const calls = await readFile(fixture.callsPath, 'utf8');
  assert.match(calls, /stop candidate/);
  assert.match(calls, /edit --tty=false --cpus 6 --memory 16/);
  assert.match(calls, /^restart candidate$/m);
  assert.doesNotMatch(calls, /create/);
});

test('dev-vm doctor repairs only the existing Lima guest agent when explicitly requested', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-forwarding-repair-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const log = fixture.path('limactl.log');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(fixture.path('mirror'), { recursive: true }),
  ]);
  await writeFile(fixture.path('bin', 'uname'), '#!/bin/sh\necho Darwin\n', 'utf8');
  const instance = {
    name: 'candidate', status: 'Running', vmType: 'vz', arch: 'aarch64',
    cpus: 8, memory: 16 * 1024 ** 3, disk: 160 * 1024 ** 3,
    config: {
      mounts: [],
      vmOpts: { vz: { diskImageFormat: 'raw', rosetta: { enabled: false, binfmt: false } } },
      ssh: { forwardAgent: false },
      containerd: { user: false, system: false },
      portForwards: [
        { guestIP: '0.0.0.0', guestIPMustBeZero: false, proto: 'any', ignore: true },
      ],
    },
  };
  await writeFile(fixture.path('bin', 'limactl'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
    'if [ "$1" = "--version" ]; then echo "limactl version 2.1.0"; exit 0; fi',
    `if [ "$1" = "list" ]; then echo '${JSON.stringify(instance)}'; exit 0; fi`,
    'if [ "$1" = "shell" ]; then exit 0; fi',
    'exit 1',
    '',
  ].join('\n'), 'utf8');
  await Promise.all([
    chmod(fixture.path('bin', 'uname'), 0o755),
    chmod(fixture.path('bin', 'limactl'), 0o755),
  ]);
  await writeFile(fixture.path('home', 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'candidate',
    limaHome: fixture.path('lima'),
    profile: 'small',
    guestWorkspaceDir: '/home/happier/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`, 'utf8');

  const result = await runNodeCapture([script, 'doctor', '--repair-forwarding', '--json'], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  // This fixture deliberately has neither a MacFUSE mount nor a retained backup,
  // so the aggregate doctor remains attention-required. The repair result itself
  // must still be published before that aggregate health exit status.
  assert.equal(result.code, 1, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).forwardingRepair, { restarted: true });
  const calls = await readFile(log, 'utf8');
  assert.match(calls, /shell --start=false candidate -- sh -lc .*systemctl kill -s SIGKILL lima-guestagent\.service/);
  assert.match(calls, /systemctl reset-failed lima-guestagent\.service/);
  assert.match(calls, /systemctl start lima-guestagent\.service/);
  assert.match(calls, /shell --start=false candidate -- sh -lc systemctl is-active --quiet lima-guestagent\.service/);
  assert.doesNotMatch(calls, /\b(?:stop|start) candidate\b/);
});

test('dev-vm mount exposes the guest home through the managed Lima SSH identity', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-mount-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const limaHome = fixture.path('lima');
  const mountDir = fixture.path('workspace');
  const mountState = fixture.path('mount-state');
  const sshConfig = fixture.path('lima', 'candidate', 'ssh.config');
  const sshfsLog = fixture.path('sshfs.log');
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(fixture.path('mirror'), { recursive: true });
  await mkdir(fixture.path('lima', 'candidate'), { recursive: true });
  await writeFile(sshConfig, 'Host lima-candidate\n  HostName 127.0.0.1\n');
  await writeFile(fixture.path('bin', 'mount'), [
    '#!/bin/sh',
    `if [ -f ${JSON.stringify(mountState)} ]; then printf '/dev/fuse on %s (fuse.sshfs)\\n' ${JSON.stringify(mountDir)}; fi`,
    'exit 0',
    '',
  ].join('\n'));
  await writeFile(fixture.path('bin', 'sshfs'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" > ${JSON.stringify(sshfsLog)}`,
    `: > ${JSON.stringify(mountState)}`,
    'exit 0',
    '',
  ].join('\n'));
  await writeFile(fixture.path('bin', 'limactl'), [
    '#!/bin/sh',
    'if [ "$1" = "shell" ]; then printf %s /home/happier; exit 0; fi',
    'exit 1',
    '',
  ].join('\n'));
  await Promise.all([
    chmod(fixture.path('bin', 'mount'), 0o755),
    chmod(fixture.path('bin', 'sshfs'), 0o755),
    chmod(fixture.path('bin', 'limactl'), 0o755),
  ]);
  await writeFile(fixture.path('home', 'execution-host.json'), `${JSON.stringify({
    version: 2,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'candidate',
    limaHome,
    profile: 'small',
    guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
    controllerEntrypoint: fixture.path('mirror', '0.3', 'apps', 'stack', 'scripts', 'execution_host_bridge.mjs'),
    workspaces: [{
      id: '0.3',
      hostSourceDir: fixture.path('source'),
      hostMirrorDir: fixture.path('mirror', '0.3'),
      guestDir: '/home/happier/.happier-stack/workspace/0.3',
    }],
  })}\n`);

  const mountArgs = process.platform === 'darwin'
    ? [script, 'mount', 'status', `--mount-dir=${mountDir}`, '--json']
    : [script, 'mount', 'enable', `--mount-dir=${mountDir}`, '--json'];
  const result = await runNodeCapture(mountArgs, {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 0, result.stderr);
  if (process.platform === 'darwin') {
    // This host-level fixture intentionally does not create a real FUSE mount.
    // macFUSE availability is host state; its explicit unavailable branch is
    // covered by workspace_mount.test.mjs with an injected filesystem boundary.
    assert.equal(JSON.parse(result.stdout).mounted, false);
    return;
  }
  assert.equal(JSON.parse(result.stdout).mounted, true);
  assert.deepEqual(
    JSON.parse(await readFile(fixture.path('home', 'execution-host.json'), 'utf8')),
    {
      version: 2,
      mode: 'managed-lima',
      activation: 'active',
      instance: 'candidate',
      limaHome,
      profile: 'small',
      pressureProfile: 'none',
      guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
      mirrorWorkspaceDir: fixture.path('mirror'),
      controllerEntrypoint: fixture.path('mirror', '0.3', 'apps', 'stack', 'scripts', 'execution_host_bridge.mjs'),
      autoMount: true,
      hostMountDir: mountDir,
      workspaces: [{
        id: '0.3',
        hostSourceDir: fixture.path('source'),
        hostMirrorDir: fixture.path('mirror', '0.3'),
        guestDir: '/home/happier/.happier-stack/workspace/0.3',
      }],
    },
  );
  assert.match(
    await readFile(sshfsLog, 'utf8'),
    new RegExp(`^-F ${sshConfig.replaceAll('/', '\\/')} .*lima-candidate:\/home\/happier ${mountDir.replaceAll('/', '\\/')} `),
  );
});

test('dev-vm mount status rejects a stale SSHFS entry and normal mount recovers it without a VM restart', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-mount-recover-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const limaHome = fixture.path('lima');
  const mountDir = fixture.path('workspace');
  const state = fixture.path('mount-state');
  const log = fixture.path('mount.log');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(mountDir, { recursive: true }),
    mkdir(fixture.path('mirror'), { recursive: true }),
    mkdir(fixture.path('lima', 'candidate'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(state, 'stale\n', 'utf8'),
    writeFile(fixture.path('lima', 'candidate', 'ssh.config'), 'Host lima-candidate\n', 'utf8'),
    writeFile(fixture.path('bin', 'mount'), [
      '#!/bin/sh',
      `state=${JSON.stringify(state)}`,
      `mount_dir=${JSON.stringify(mountDir)}`,
      'if [ "$(cat "$state")" != "absent" ]; then printf "macfuse on %s (osxfuse)\\n" "$mount_dir"; fi',
      '',
    ].join('\n'), 'utf8'),
    writeFile(fixture.path('bin', 'ls'), [
      '#!/bin/sh',
      `state=${JSON.stringify(state)}`,
      `mount_dir=${JSON.stringify(mountDir)}`,
      `printf 'ls %s\\n' "$*" >> ${JSON.stringify(log)}`,
      'if [ "$1" = "-A" ] && [ "$2" = "$mount_dir" ] && [ "$(cat "$state")" = "stale" ]; then',
      '  printf "ls: %s: Device not configured\\n" "$mount_dir" >&2',
      '  exit 1',
      'fi',
      'exec /bin/ls "$@"',
      '',
    ].join('\n'), 'utf8'),
    writeFile(fixture.path('bin', 'umount'), [
      '#!/bin/sh',
      `printf 'umount %s\\n' "$*" >> ${JSON.stringify(log)}`,
      `test "$1" = ${JSON.stringify(mountDir)} || exit 1`,
      `printf 'absent\\n' > ${JSON.stringify(state)}`,
      '',
    ].join('\n'), 'utf8'),
    writeFile(fixture.path('bin', 'sshfs'), [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then printf "SSHFS version 3\\n"; exit 0; fi',
      `printf 'sshfs %s\\n' "$*" >> ${JSON.stringify(log)}`,
      `printf 'mounted\\n' > ${JSON.stringify(state)}`,
      '',
    ].join('\n'), 'utf8'),
    writeFile(fixture.path('bin', 'limactl'), [
      '#!/bin/sh',
      `printf 'limactl %s\\n' "$*" >> ${JSON.stringify(log)}`,
      'if [ "$1" = "shell" ]; then printf %s /home/happier; exit 0; fi',
      'exit 1',
      '',
    ].join('\n'), 'utf8'),
  ]);
  await Promise.all(['mount', 'ls', 'umount', 'sshfs', 'limactl'].map((name) => chmod(fixture.path('bin', name), 0o755)));
  await writeFile(fixture.path('home', 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'candidate',
    limaHome,
    profile: 'small',
    guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`, 'utf8');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HAPPIER_STACK_HOME_DIR: home,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
  };

  const stale = await runNodeCapture([script, 'mount', 'status', `--mount-dir=${mountDir}`, '--json'], { env });
  assert.equal(stale.code, 0, stale.stderr);
  assert.equal(JSON.parse(stale.stdout).mounted, true);
  assert.equal(JSON.parse(stale.stdout).health.code, 'mount_unreachable');
  const staleText = await runNodeCapture([script, 'mount', 'status', `--mount-dir=${mountDir}`], { env });
  assert.equal(staleText.code, 0, staleText.stderr);
  assert.match(staleText.stdout, /\[dev-vm\] workspace mount: mount_unreachable/);

  const recovered = await runNodeCapture([script, 'mount', `--mount-dir=${mountDir}`, '--json'], { env });
  assert.equal(recovered.code, 0, recovered.stderr);
  assert.deepEqual(JSON.parse(recovered.stdout).health, { ok: true, code: 'mounted' });
  await writeFile(state, 'absent\n', 'utf8');
  const unmountedText = await runNodeCapture([script, 'mount', 'status', `--mount-dir=${mountDir}`], { env });
  assert.equal(unmountedText.code, 0, unmountedText.stderr);
  assert.match(unmountedText.stdout, /\[dev-vm\] workspace mount: not mounted/);
  const operations = await readFile(log, 'utf8');
  assert.match(operations, new RegExp(`umount ${mountDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(operations, /sshfs -F /);
  assert.match(operations, /limactl shell candidate -- sh -lc printf %s "\$HOME"/);
  assert.doesNotMatch(operations, /limactl (?:stop|start) candidate/);
});

test('dev-vm backup reaches the canonical execution-host snapshot owner without exposing Stack secrets', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-backup-' });
  const home = fixture.path('mac-home');
  const guestHome = fixture.path('guest-home');
  const bin = fixture.path('bin');
  const limaHome = fixture.path('lima');
  const destination = fixture.path('mac-backups');
  const stackDir = fixture.path('guest-home', '.happier', 'stacks', 'main');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(fixture.path('lima', 'candidate'), { recursive: true }),
    mkdir(fixture.path('guest-home', '.happier', 'stacks', 'main', 'server-light', 'files'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(fixture.path('lima', 'candidate', 'ssh.config'), 'Host lima-candidate\n', 'utf8'),
    writeFile(fixture.path('guest-home', '.happier', 'stacks', 'main', 'env'), 'HAPPIER_SERVER_SECRET=do-not-print-this\n', 'utf8'),
    writeFile(fixture.path('guest-home', '.happier', 'stacks', 'main', 'server-light', 'files', 'upload.txt'), 'upload\n', 'utf8'),
    writeFile(fixture.path('guest-home', '.happier', 'stacks', 'main', 'server-light', 'handy-master-secret.txt'), 'do-not-print-this\n', { mode: 0o600 }),
    writeFile(fixture.path('bin', 'limactl'), [
      '#!/bin/sh',
      `export HOME=${JSON.stringify(guestHome)}`,
      'unset HAPPIER_STACK_STORAGE_DIR',
      'export TMPDIR=/tmp',
      'if [ "$1" = "shell" ]; then',
      '  shift',
      '  while [ "$1" != "python3" ]; do shift; done',
      '  shift',
      '  exec python3 "$@"',
      'fi',
      'exit 1',
      '',
    ].join('\n'), 'utf8'),
    writeFile(fixture.path('bin', 'scp'), [
      '#!/bin/sh',
      'for argument in "$@"; do source="$argument"; done',
      'for argument in "$@"; do',
      '  case "$argument" in lima-candidate:*) source="$argument" ;; esac',
      'done',
      'remote_path="${source#*:}"',
      'for argument in "$@"; do target="$argument"; done',
      'cp "$remote_path" "$target"',
      '',
    ].join('\n'), 'utf8'),
  ]);
  await Promise.all([
    chmod(fixture.path('bin', 'limactl'), 0o755),
    chmod(fixture.path('bin', 'scp'), 0o755),
  ]);
  const initialize = await runCommandCapture('python3', ['-c', [
    'import sqlite3, sys',
    'connection = sqlite3.connect(sys.argv[1])',
    'connection.execute("CREATE TABLE _prisma_migrations (migration_name TEXT NOT NULL)")',
    'connection.execute("INSERT INTO _prisma_migrations VALUES (\\\"initial\\\")")',
    'connection.commit()',
    'connection.close()',
  ].join('; '), fixture.path('guest-home', '.happier', 'stacks', 'main', 'server-light', 'happier-server-light.sqlite')]);
  assert.equal(initialize.code, 0, initialize.stderr);
  await writeFile(fixture.path('mac-home', 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'candidate',
    limaHome,
    profile: 'small',
    guestWorkspaceDir: '/home/leeroy.guest/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`, 'utf8');

  const result = await runNodeCapture([script, 'backup', `--destination=${destination}`, '--retention=1', '--json'], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.destination, destination);
  assert.equal(parsed.database.integrity, 'ok');
  assert.equal((await readdir(destination)).filter((name) => name.endsWith('.tar.gz')).length, 1);
  assert.doesNotMatch(result.stdout, /do-not-print-this/);
});

test('dev-vm backup schedule persists explicit Stack names without starting the VM', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-backup-schedule-' });
  const home = fixture.path('mac-home');
  const bin = fixture.path('bin');
  const launchctlLog = fixture.path('launchctl.log');
  const destinationRoot = fixture.path('backups');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(fixture.path('lima'), { recursive: true }),
    mkdir(fixture.path('mirror'), { recursive: true }),
    mkdir(fixture.path('vm-home'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(fixture.path('bin', 'launchctl'), [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${JSON.stringify(launchctlLog)}`,
      'exit 0',
      '',
    ].join('\n'), 'utf8'),
    writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
      version: 1,
      mode: 'managed-lima',
      activation: 'active',
      instance: 'happier-dev',
      limaHome: fixture.path('lima'),
      profile: 'heavy',
      guestWorkspaceDir: '/home/leeroy.guest/.happier-stack/workspace',
      mirrorWorkspaceDir: fixture.path('mirror'),
      hostMountDir: fixture.path('vm-home'),
    })}\n`, 'utf8'),
  ]);
  await chmod(fixture.path('bin', 'launchctl'), 0o755);
  const stacks = ['repo-remote-dev-d72117acdb', 'repo-dev-a1cc5e0671'];
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HAPPIER_STACK_HOME_DIR: home,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
  };
  const enabled = await runNodeCapture([
    script,
    'backup',
    'schedule',
    'enable',
    `--stacks=${stacks.join(',')}`,
    '--interval-hours=24',
    `--destination-root=${destinationRoot}`,
    '--json',
  ], { env });
  if (process.platform !== 'darwin') {
    assert.equal(enabled.code, 1);
    assert.match(enabled.stderr, /supported only by macOS user LaunchAgents/);
    return;
  }
  assert.equal(enabled.code, 0, enabled.stderr);
  assert.deepEqual(JSON.parse(enabled.stdout).schedule.stackNames, stacks);
  const plist = await readFile(join(home, 'Library', 'LaunchAgents', 'dev.happier.stack.dev-vm-backup.plist'), 'utf8');
  assert.match(plist, new RegExp(process.execPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(plist, new RegExp(script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(plist, /\.happier-stack\/bin\/hstack/);

  const status = await runNodeCapture([script, 'backup', 'schedule', 'status', '--json'], { env });
  assert.equal(status.code, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout).stacks.map((stack) => stack.stackName), stacks);
  assert.doesNotMatch(await readFile(launchctlLog, 'utf8'), /kickstart|start/);
});

test('hstack registry exposes the dev-vm controller without retaining the unreleased host alias', async () => {
  const result = await runNodeCapture([launcher, '--help'], {
    env: {
      ...process.env,
      HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /hstack dev-vm setup\|activate\|mirror \[status\|sync\|stop\]\|mount \[status\|enable\|disable\]\|unmount\|backup \[status\|schedule enable\|status\|disable\]\|forward \[status\|reconcile\|stop\]\|recovery \[enable\|status\|disable\|run\]\|skills sync\|status\|doctor \[--repair-forwarding\]\|start\|stop\|shell\|exec/);
  assert.doesNotMatch(result.stdout, /hstack host setup/);
});

test('hstack dev-vm keeps the native controller path without an execution-host profile', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-no-profile-' });
  const env = {
    ...process.env,
    HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
  };
  const sandbox = `--sandbox-dir=${fixture.path('sandbox')}`;
  const devVm = await runNodeCapture([launcher, sandbox, 'dev-vm', 'status', '--json'], { env });
  assert.equal(devVm.code, 0, devVm.stderr);
  assert.deepEqual(JSON.parse(devVm.stdout), {
    configured: false,
    authoritative: false,
    activation: null,
    doctor: null,
  });

  const retiredAlias = await runNodeCapture([launcher, sandbox, 'help', 'host'], { env });
  assert.notEqual(retiredAlias.code, 0);
  assert.match(retiredAlias.stderr, /unknown command: host/);
});

test('dev-vm skills sync mirrors host agent skill roots into the managed guest', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-skills-sync-' });
  const home = fixture.path('home');
  const macHome = fixture.path('mac-home');
  const bin = fixture.path('bin');
  const limaLog = fixture.path('limactl.log');
  const rsyncLog = fixture.path('rsync.log');
  const limaHome = fixture.path('lima');
  const instance = 'candidate';
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(fixture.path('mirror'), { recursive: true }),
    mkdir(join(limaHome, instance), { recursive: true }),
    ...['.codex', '.agents', '.claude'].map(async (owner) => {
      const root = join(macHome, owner, 'skills', 'sample');
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'SKILL.md'), `# ${owner}\n`, 'utf8');
    }),
  ]);
  await writeFile(join(limaHome, instance, 'ssh.config'), 'Host lima-candidate\n', 'utf8');
  await writeFile(join(bin, 'limactl'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> ${JSON.stringify(limaLog)}`,
    `if [ "$1" = "list" ]; then printf '%s\\n' '${JSON.stringify({ name: instance, status: 'Running' })}'; exit 0; fi`,
    'if [ "$1" = "shell" ]; then',
    '  case "$*" in',
    '    *printf*) printf "/home/happier" ;;',
    '  esac',
    '  exit 0',
    'fi',
    'exit 0',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(bin, 'rsync'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> ${JSON.stringify(rsyncLog)}`,
    'exit 0',
    '',
  ].join('\n'), 'utf8');
  await Promise.all([chmod(join(bin, 'limactl'), 0o755), chmod(join(bin, 'rsync'), 0o755)]);
  await symlink(
    join(macHome, 'missing-skill'),
    join(macHome, '.claude', 'skills', 'dangling-skill'),
  );
  await writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'active',
    instance,
    limaHome,
    profile: 'small',
    pressureProfile: 'none',
    guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`, 'utf8');

  const result = await runNodeCapture([script, 'skills', 'sync', '--json'], {
    env: {
      ...process.env,
      HOME: macHome,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.status, 'synced');
  assert.deepEqual(parsed.roots.map((root) => [root.id, root.status]), [
    ['codex', 'synced'],
    ['agents', 'synced'],
    ['claude', 'synced'],
  ]);
  const rsync = await readFile(rsyncLog, 'utf8');
  assert.match(rsync, /--archive --copy-links --delete-delay/);
  assert.match(rsync, /--delete-excluded --exclude dangling-skill/);
  assert.match(rsync, new RegExp(`${macHome.replaceAll('/', '\\/')}\\/.codex\\/skills\\/`));
  assert.match(rsync, /lima-candidate:\/home\/happier\/.codex\/skills\//);
  assert.match(rsync, /lima-candidate:\/home\/happier\/.agents\/skills\//);
  assert.match(rsync, /lima-candidate:\/home\/happier\/.claude\/skills\//);
  assert.match(await readFile(limaLog, 'utf8'), /shell candidate -- mkdir -p/);
});

test('dev-vm start launches skill synchronization only after an actual managed guest boot', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-start-skills-' });
  const home = fixture.path('home');
  const macHome = fixture.path('mac-home');
  const bin = fixture.path('bin');
  const limaHome = fixture.path('lima');
  const runningMarker = fixture.path('running');
  const rsyncLog = fixture.path('rsync.log');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(join(limaHome, 'candidate'), { recursive: true }),
    mkdir(join(macHome, '.codex', 'skills', 'sample'), { recursive: true }),
    mkdir(fixture.path('mirror', '0.3'), { recursive: true }),
  ]);
  await writeFile(join(macHome, '.codex', 'skills', 'sample', 'SKILL.md'), '# sample\n', 'utf8');
  await writeFile(join(limaHome, 'candidate', 'ssh.config'), 'Host lima-candidate\n', 'utf8');
  await writeFile(join(bin, 'limactl'), [
    '#!/bin/sh',
    `running=${JSON.stringify(runningMarker)}`,
    'if [ "$1" = "list" ]; then',
    '  if [ -f "$running" ]; then status=Running; else status=Stopped; fi',
    '  printf "{\\"name\\":\\"candidate\\",\\"status\\":\\"%s\\"}\\n" "$status"',
    '  exit 0',
    'fi',
    'if [ "$1" = "restart" ]; then : > "$running"; exit 0; fi',
    'if [ "$1" = "shell" ]; then',
    '  case "$*" in *printf*) printf "/home/happier" ;; esac',
    '  exit 0',
    'fi',
    'exit 0',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(bin, 'rsync'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> ${JSON.stringify(rsyncLog)}`,
    'exit 0',
    '',
  ].join('\n'), 'utf8');
  await Promise.all([chmod(join(bin, 'limactl'), 0o755), chmod(join(bin, 'rsync'), 0o755)]);
  await writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
    version: 2,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'candidate',
    limaHome,
    profile: 'small',
    pressureProfile: 'none',
    guestWorkspaceDir: '/home/happier/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
    controllerEntrypoint: fixture.path('mirror', '0.3', 'apps', 'stack', 'scripts', 'execution_host_bridge.mjs'),
    workspaces: [{
      id: '0.3',
      hostSourceDir: fixture.path('source'),
      hostMirrorDir: fixture.path('mirror', '0.3'),
      guestDir: '/home/happier/.happier-stack/workspace/0.3',
    }],
  })}\n`, 'utf8');
  const env = {
    ...process.env,
    HOME: macHome,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HAPPIER_STACK_HOME_DIR: home,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
  };

  const first = await runNodeCapture([script, 'start', '--json'], { env });
  assert.equal(first.code, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).changed, true);
  assert.equal(JSON.parse(first.stdout).status, 'Running');
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await readFile(rsyncLog, 'utf8')).trim()) break;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
  }
  const afterBoot = (await readFile(rsyncLog, 'utf8')).trim().split('\n').length;
  assert.equal(afterBoot, 1);

  const second = await runNodeCapture([script, 'start', '--json'], { env });
  assert.equal(second.code, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).changed, false);
  assert.equal(JSON.parse(second.stdout).status, 'Running');
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  assert.equal((await readFile(rsyncLog, 'utf8')).trim().split('\n').length, afterBoot);
});

test('host mirror status inspects continuous candidate sync without touching the VM', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-host-mirror-status-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const sourceDir = '/Users/dev/happier/dev';
  const sessionName = resolveMutagenSessionName('execution-host-candidate', sourceDir);
  const vmLog = fixture.path('vm.log');
  await mkdir(fixture.path('home', 'execution-host-candidate'), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(fixture.path('home', 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'candidate',
    limaHome: fixture.path('lima'),
    profile: 'small',
    guestWorkspaceDir: '/home/happier/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`);
  await writeFile(
    fixture.path('home', 'execution-host-candidate', 'state.v1.json'),
    `${JSON.stringify({
      version: 1,
      activation: 'candidate',
      authoritative: false,
      sourceDir,
      guestRepositoryDir: '/home/happier/workspace/dev',
      capture: { head: 'a'.repeat(40), refCount: 1, refsDigest: '0'.repeat(64), worktreeHeadCount: 1 },
    })}\n`,
  );
  await writeFile(fixture.path('bin', 'mutagen'), [
    '#!/bin/sh',
    `if [ "$1 $2" = "sync list" ] && [ "$3" = "${sessionName}" ]; then`,
    `  echo '${JSON.stringify([{ name: sessionName, paused: false, status: 'watching', successfulCycles: 1,
      alpha: { connected: true, scanned: true }, beta: { connected: true, scanned: true } }])}'`,
    '  exit 0',
    'fi',
    'exit 9',
    '',
  ].join('\n'));
  await chmod(fixture.path('bin', 'mutagen'), 0o755);
  await writeFile(join(bin, 'limactl'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$HSTACK_TEST_VM_LOG"\nexit 9\n');
  await chmod(join(bin, 'limactl'), 0o755);

  const result = await runNodeCapture([script, 'mirror', 'status', '--json'], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HSTACK_TEST_VM_LOG: vmLog,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_STORAGE_DIR: fixture.path('stacks'),
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status.state, 'ready');
  assert.equal(JSON.parse(result.stdout).status.sessionName, sessionName);
  await assert.rejects(readFile(vmLog), { code: 'ENOENT' });
});

test('active execution profile delegates an ordinary hstack command on macOS and remains local elsewhere', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-host-active-' });
  const home = fixture.path('home');
  const bin = fixture.path('bin');
  const log = fixture.path('limactl.log');
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(fixture.path('mirror'), { recursive: true });
  await writeFile(fixture.path('bin', 'uname'), '#!/bin/sh\necho Darwin\n', 'utf8');
  const instance = {
    name: 'candidate', status: 'Running', vmType: 'vz', arch: 'aarch64',
    cpus: 8, memory: 16 * 1024 ** 3, disk: 160 * 1024 ** 3,
    config: {
      mounts: [],
      vmOpts: { vz: { diskImageFormat: 'raw', rosetta: { enabled: false, binfmt: false } } },
      ssh: { forwardAgent: false },
      containerd: { user: false, system: false },
      portForwards: [
        { guestIP: '0.0.0.0', guestIPMustBeZero: false, proto: 'any', ignore: true },
      ],
    },
  };
  await writeFile(fixture.path('bin', 'limactl'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
    'if [ "$1" = "--version" ]; then echo "limactl version 2.1.0"; exit 0; fi',
    `if [ "$1" = "list" ]; then echo '${JSON.stringify(instance)}'; exit 0; fi`,
    'if [ "$1" = "shell" ]; then',
    '  case "$*" in',
    '    *"timeout 10 loginctl"*|*"command -v node"*) exit 0 ;;',
    '    *"HAPPIER_STACK_REPO_DIR"*) exit 3 ;;',
    '  esac',
    '  exit 23',
    'fi',
    'exit 0',
    '',
  ].join('\n'), 'utf8');
  await Promise.all([
    chmod(fixture.path('bin', 'uname'), 0o755),
    chmod(fixture.path('bin', 'limactl'), 0o755),
  ]);
  await writeFile(fixture.path('home', 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'candidate',
    limaHome: fixture.path('lima'),
    profile: 'small',
    guestWorkspaceDir: '/home/happier/workspace',
    mirrorWorkspaceDir: fixture.path('mirror'),
  })}\n`, 'utf8');

  const result = await runNodeCapture([launcher, 'where', '--json'], {
    cwd: fixture.path('mirror'),
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  if (process.platform !== 'darwin') {
    assert.equal(result.code, 0, result.stderr);
    return;
  }
  assert.equal(result.code, 23, result.stderr);
  assert.match(await readFile(log, 'utf8'), /shell --workdir \/home\/happier\/workspace candidate -- env HAPPIER_STACK_EXECUTION_HOST_REENTRY=1/);
});

test('dev-vm recovery enable installs a next-login LaunchAgent without touching the current VM', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-recovery-enable-' });
  const home = fixture.path('mac-home');
  const bin = fixture.path('bin');
  const interactivePathMarker = fixture.path('interactive-path-must-not-be-copied');
  const launchctlLog = fixture.path('launchctl.log');
  const mirrorRoot = fixture.path('workspace-mirror');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(mirrorRoot, { recursive: true }),
  ]);
  await writeFile(join(bin, 'launchctl'), [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> ${JSON.stringify(launchctlLog)}`,
    'if [ "$1" = "print" ]; then',
    '  case "$2" in *ghops-credential-broker) exit 0 ;; esac',
    '  exit 113',
    'fi',
    'exit 0',
    '',
  ].join('\n'), 'utf8');
  await chmod(join(bin, 'launchctl'), 0o755);
  await writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
    version: 2,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'happier-dev',
    limaHome: fixture.path('lima'),
    profile: 'heavy',
    guestWorkspaceDir: '/home/leeroy.guest/.happier-stack/workspace',
    mirrorWorkspaceDir: mirrorRoot,
    autoMount: true,
    hostMountDir: fixture.path('vm-home'),
    controllerEntrypoint: fixture.path('controller.mjs'),
    workspaces: [
      {
        id: '0.2',
        stackName: 'repo-remote-dev-d72117acdb',
        hostSourceDir: fixture.path('source-0.2'),
        hostMirrorDir: join(mirrorRoot, '0.2'),
        guestDir: '/home/leeroy.guest/.happier-stack/workspace/0.2',
      },
      {
        id: '0.3',
        stackName: 'repo-dev-a1cc5e0671',
        hostSourceDir: fixture.path('source-0.3'),
        hostMirrorDir: join(mirrorRoot, '0.3'),
        guestDir: '/home/leeroy.guest/.happier-stack/workspace/0.3',
      },
    ],
  })}\n`, 'utf8');

  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${interactivePathMarker}:${process.env.PATH ?? ''}`,
    HAPPIER_STACK_HOME_DIR: home,
    HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
  };
  const result = await runNodeCapture([script, 'recovery', 'enable', '--json'], { env });

  if (process.platform !== 'darwin') {
    assert.equal(result.code, 1);
    assert.match(result.stderr, /supported only by macOS user LaunchAgents/);
    return;
  }
  assert.equal(result.code, 0, result.stderr);
  const enabled = JSON.parse(result.stdout);
  assert.equal(enabled.launchAgent.label, 'dev.happier.stack.dev-vm-recovery');
  assert.equal(enabled.launchAgent.loaded, false);
  assert.equal(enabled.launchAgent.nextLogin, true);
  const brokerPlist = join(home, 'Library', 'LaunchAgents', 'dev.happier.stack.ghops-credential-broker.plist');
  assert.equal(enabled.ghopsBroker.launchAgent.loaded, true);
  assert.match(await readFile(brokerPlist, 'utf8'), /ghops_credential_broker\.mjs/);
  const plist = await readFile(join(home, 'Library', 'LaunchAgents', 'dev.happier.stack.dev-vm-recovery.plist'), 'utf8');
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /recovery<\/string>\s*<string>run<\/string>/);
  assert.doesNotMatch(plist, /access\.key|HAPPIER_STACK_ENV_FILE|HAPPIER_SERVER_URL/);
  assert.equal(plist.includes(interactivePathMarker), false);

  const status = await runNodeCapture([script, 'recovery', 'status', '--json'], { env });
  assert.equal(status.code, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).health.code, 'next_login');

  const disabled = await runNodeCapture([script, 'recovery', 'disable', '--json'], { env });
  assert.equal(disabled.code, 0, disabled.stderr);
  assert.equal(JSON.parse(disabled.stdout).removed, true);
  await assert.rejects(readFile(join(home, 'Library', 'LaunchAgents', 'dev.happier.stack.dev-vm-recovery.plist'), 'utf8'));
  await assert.rejects(readFile(brokerPlist, 'utf8'), { code: 'ENOENT' });
  assert.match(await readFile(launchctlLog, 'utf8'), /print gui\/\d+\/dev\.happier\.stack\.dev-vm-recovery/);
  assert.match(await readFile(launchctlLog, 'utf8'), /bootout gui\/\d+\/dev\.happier\.stack\.dev-vm-recovery/);
});

test('dev-vm recovery runs only the configured primary VM lifecycle, tunnel, and independent 0.3 sync owners', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-recovery-run-' });
  const home = fixture.path('mac-home');
  const bin = fixture.path('bin');
  const log = fixture.path('limactl.log');
  const mirrorRoot = fixture.path('workspace-mirror');
  const statePath = fixture.path('instance-state');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(mirrorRoot, { recursive: true }),
    writeFile(statePath, 'Stopped\n', 'utf8'),
  ]);
  await writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
    version: 2,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'happier-dev',
    limaHome: fixture.path('lima'),
    profile: 'heavy',
    guestWorkspaceDir: '/home/leeroy.guest/.happier-stack/workspace',
    mirrorWorkspaceDir: mirrorRoot,
    autoMount: false,
    controllerEntrypoint: fixture.path('controller.mjs'),
    workspaces: [
      {
        id: '0.2',
        stackName: 'repo-remote-dev-d72117acdb',
        hostSourceDir: fixture.path('source-0.2'),
        hostMirrorDir: join(mirrorRoot, '0.2'),
        guestDir: '/home/leeroy.guest/.happier-stack/workspace/0.2',
      },
      {
        id: '0.3',
        stackName: 'repo-dev-a1cc5e0671',
        hostSourceDir: fixture.path('source-0.3'),
        hostMirrorDir: join(mirrorRoot, '0.3'),
        guestDir: '/home/leeroy.guest/.happier-stack/workspace/0.3',
      },
    ],
  })}\n`, 'utf8');
  await writeFile(join(bin, 'limactl'), [
    '#!/bin/sh',
    `state=${JSON.stringify(statePath)}`,
    `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
    'if [ "$1" = "list" ]; then printf \'{"name":"happier-dev","status":"%s"}\\n\' "$(cat "$state")"; exit 0; fi',
    'if [ "$1" = "restart" ]; then printf "Running\\n" > "$state"; exit 0; fi',
    'if [ "$1" = "shell" ]; then',
    '  case "$*" in',
    '    *"HAPPIER_STACK_REPO_DIR"*) exit 3 ;;',
    '    *"dev-targets sync-service start --detached --json"*) exit 0 ;;',
    '  esac',
    '  exit 31',
    'fi',
    'exit 32',
    '',
  ].join('\n'), 'utf8');
  await chmod(join(bin, 'limactl'), 0o755);

  const result = await runNodeCapture([script, 'recovery', 'run', '--json'], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HOME: home,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 0, result.stderr);
  const recovery = JSON.parse(result.stdout);
  assert.deepEqual(recovery.serviceTunnels.map((tunnel) => [tunnel.workspaceId, tunnel.status]), [
    ['0.2', 'missing'],
    ['0.3', 'missing'],
  ]);
  assert.equal(recovery.sync.workspaceId, '0.3');
  assert.equal(recovery.sync.status, 'started');
  assert.equal(recovery.vm.status, 'Running');
  assert.equal((await readFile(statePath, 'utf8')).trim(), 'Running');
  const calls = await readFile(log, 'utf8');
  assert.match(calls, /^restart happier-dev$/m);
  assert.doesNotMatch(calls, /^(?:create|delete|start)\b/m);
  assert.match(calls, /shell --workdir \/home\/leeroy\.guest\/.happier-stack\/workspace\/0\.3 happier-dev -- env .*dev-targets sync-service start --detached --json/);
  assert.equal((calls.match(/dev-targets sync-service start --detached --json/g) ?? []).length, 1);
  assert.doesNotMatch(calls, /hstack\.mjs (?:start|dev|tui)(?:\s|$)/);
});

test('dev-vm recovery keeps guest failure diagnostics out of its launchd output', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-recovery-redaction-' });
  const home = fixture.path('mac-home');
  const bin = fixture.path('bin');
  const mirrorRoot = fixture.path('workspace-mirror');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(mirrorRoot, { recursive: true }),
  ]);
  await writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
    version: 2,
    mode: 'managed-lima',
    activation: 'active',
    instance: 'happier-dev',
    limaHome: fixture.path('lima'),
    profile: 'heavy',
    guestWorkspaceDir: '/home/leeroy.guest/.happier-stack/workspace',
    mirrorWorkspaceDir: mirrorRoot,
    autoMount: false,
    controllerEntrypoint: fixture.path('controller.mjs'),
    workspaces: [{
      id: '0.3',
      stackName: 'repo-dev-a1cc5e0671',
      hostSourceDir: fixture.path('source-0.3'),
      hostMirrorDir: join(mirrorRoot, '0.3'),
      guestDir: '/home/leeroy.guest/.happier-stack/workspace/0.3',
    }],
  })}\n`, 'utf8');
  await writeFile(join(bin, 'limactl'), [
    '#!/bin/sh',
    'if [ "$1" = "list" ]; then echo \'{"name":"happier-dev","status":"Running"}\'; exit 0; fi',
    'if [ "$1" = "shell" ]; then',
    '  case "$*" in',
    '    *"HAPPIER_STACK_REPO_DIR"*) printf "HAPPIER_SERVER_SECRET=do-not-log-this\\n" >&2; exit 41 ;;',
    '    *"dev-targets sync-service start --detached --json"*) exit 0 ;;',
    '  esac',
    'fi',
    'exit 42',
    '',
  ].join('\n'), 'utf8');
  await chmod(join(bin, 'limactl'), 0o755);

  const result = await runNodeCapture([script, 'recovery', 'run', '--json'], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HOME: home,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).serviceTunnels[0].status, 'failed');
  assert.equal(JSON.parse(result.stdout).sync.status, 'started');
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /do-not-log-this/);
});

test('dev-vm recovery refuses a candidate execution-host profile', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-dev-vm-recovery-candidate-' });
  const home = fixture.path('mac-home');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(fixture.path('workspace-mirror'), { recursive: true }),
  ]);
  await writeFile(join(home, 'execution-host.json'), `${JSON.stringify({
    version: 1,
    mode: 'managed-lima',
    activation: 'candidate',
    instance: 'happier-dev',
    limaHome: fixture.path('lima'),
    profile: 'heavy',
    guestWorkspaceDir: '/home/leeroy.guest/.happier-stack/workspace',
    mirrorWorkspaceDir: fixture.path('workspace-mirror'),
  })}\n`, 'utf8');

  const result = await runNodeCapture([script, 'recovery', 'enable', '--json'], {
    env: {
      ...process.env,
      HOME: home,
      HAPPIER_STACK_HOME_DIR: home,
      HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
    },
  });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /requires the active managed execution-host profile/);
  await assert.rejects(readFile(join(home, 'Library', 'LaunchAgents', 'dev.happier.stack.dev-vm-recovery.plist'), 'utf8'));
});
