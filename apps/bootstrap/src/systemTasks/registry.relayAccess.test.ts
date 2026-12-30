import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createBuiltinRelayAccessSelection } from '@happier-dev/cli-common/relayAccess';
import { executeSystemTask, parseKnownHostsText, type RelayAccessTaskTarget } from '@happier-dev/cli-common/systemTasks';
import { createFakeTailscaleCli } from '@happier-dev/tests/testkit/tailscale/fakeTailscaleCli';
import { expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => ({
  ssh: vi.fn<typeof import('@happier-dev/cli-common/ssh').runOpenSshRemoteCommand>(),
}));

// Only the SSH and SCP process boundaries are substituted. Registry, task
// dispatch, selection admission, native codecs and persisted files stay real.
vi.mock('@happier-dev/cli-common/ssh', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/ssh')>(),
  runOpenSshRemoteCommand: transport.ssh,
}));
import { setHappyHomeReleaseRing } from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';
import { runHsetupCli } from '../bin/hsetup.js';
import { createHsetupSystemTaskRegistry } from './registry.js';
import { resolveBootstrapSshKnownHosts } from './taskRuntime.js';

it.skipIf(process.platform === 'win32').each([
  ['local', 'nobody'], ['ssh', 'the App'], ['ssh', 'only their own SSH'],
] as const)('round trips Home access on the addressed %s host, trusted in %s, through the default bootstrap registry', async (kind, trustedIn) => {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-home-access-'));
  const localHome = join(root, 'local');
  const remoteHome = join(root, 'remote');
  const bin = join(root, 'bin');
  const sshConfigFile = join(root, 'selected ssh config');
  const scpLog = join(root, 'scp.json');
  mkdirSync(bin);
  writeFileSync(sshConfigFile, 'Host home-alias\n HostName example.test\n');
  writeFileSync(join(bin, 'scp'), `#!/usr/bin/env node
const { copyFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(scpLog)}, JSON.stringify(args));
const destination = args.at(-1);
if (!destination.startsWith('home@home-alias:')) process.exit(1);
copyFileSync(args.at(-2), join(${JSON.stringify(remoteHome)}, destination.slice('home@home-alias:'.length)));
`, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
  const target: RelayAccessTaskTarget = kind === 'ssh'
    ? { kind: 'ssh', ssh: { target: 'home@home-alias', auth: 'agent', port: 2222, sshConfigFile } }
    : { kind: 'local' };
  vi.stubEnv('HAPPIER_HOME_DIR', localHome);
  const appKnownHosts = resolveBootstrapSshKnownHosts({}, 'app').path!;
  mkdirSync(dirname(appKnownHosts), { recursive: true });
  const trustedHost = trustedIn === 'the App' ? '[example.test]:2222' : 'another.example.test';
  writeFileSync(appKnownHosts, `${trustedHost} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKn3Q1cRZ0tQh8mYc8yQ0m1nq0lqYb3kq5m0m1nq0lqY\n`);
  transport.ssh.mockReset().mockImplementation(async request => {
    expect(request.target).toBe('home@home-alias');
    expect(request.port).toBe(2222);
    expect(request.sshConfigFile).toBe(sshConfigFile);
    // The App's file answers for a computer trusted in the App. One it doesn't know stays with the person's own SSH.
    expect([request.knownHostsMode, request.knownHostsPath]).toEqual(trustedIn === 'the App' ? ['app', appKnownHosts] : ['system', undefined]);
    const quoted = request.remoteCommand[2] ?? '';
    const command = quoted.slice(1, -1).replaceAll("'\"'\"'", "'");
    return { status: 0, stdout: execFileSync('bash', ['-c', command], {
      env: { ...process.env, HOME: remoteHome }, encoding: 'utf8',
    }), stderr: '' };
  });
  const config = createBuiltinRelayAccessSelection('lan', { url: 'https://remote.home.example.test' });
  const registry = createHsetupSystemTaskRegistry();
  const run = (operation: 'configure' | 'status' | 'disable') => executeSystemTask({
    registry, taskId: `home-${kind}-${operation}`, spec: { protocolVersion: 1, kind: `relay.access.${operation}.v1`,
      params: { target, ...(operation === 'configure' ? { config } : {}) } },
  });
  const persisted = join(kind === 'ssh' ? remoteHome : localHome, ...(kind === 'ssh' ? ['.happier'] : []), 'relay', 'access', 'local.json');
  try {
    expect(await run('configure')).toMatchObject({ ok: true, data: {
      configured: true, selection: config, status: { state: 'enabled', shareUrl: 'https://remote.home.example.test' },
    } });
    expect(JSON.parse(readFileSync(persisted, 'utf8'))).toEqual(config);
    if (kind === 'ssh') {
      const args: string[] = JSON.parse(readFileSync(scpLog, 'utf8'));
      expect(args.slice(args.indexOf('-F'), args.indexOf('-F') + 2)).toEqual(['-F', sshConfigFile]);
      expect(args.at(-1)).toBe('home@home-alias:.happier/relay/access/local.json');
      expect(args.includes(`UserKnownHostsFile=${appKnownHosts}`)).toBe(trustedIn === 'the App');
      expect(args).not.toContain('-r');
    }
    // A fresh registry must read the writer's actual bytes, rather than memory.
    const status = await executeSystemTask({ registry: createHsetupSystemTaskRegistry(), taskId: 'read-after-restart',
      spec: { protocolVersion: 1, kind: 'relay.access.status.v1', params: { target } } });
    expect(status).toMatchObject({ ok: true, data: { selection: config, status: { shareUrl: 'https://remote.home.example.test' } } });
    expect(await run('disable')).toMatchObject({ ok: true, data: { configured: false, selection: null } });
    expect(await run('status')).toMatchObject({ ok: true, data: { configured: false } });
    expect(() => readFileSync(persisted)).toThrow();
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

async function runDesktopTask(kind: string, params: unknown) {
  const output: string[] = [];
  const errors: string[] = [];
  const code = await runHsetupCli(['system-tasks', 'run', '--spec-json', JSON.stringify({
    protocolVersion: 1, kind, params,
  })], {
    stdin: { readAll: async () => '', readLine: async () => null },
    stdout: { write: (line) => output.push(line) },
    stderr: { write: (line) => errors.push(line) },
  });
  return { code, errors, result: output.length ? JSON.parse(output.at(-1)!) : null };
}

it('refuses an unknown Desktop bundle identity before executing a local task', async () => {
  vi.stubEnv('HAPPIER_DESKTOP_BUNDLE_ID', 'dev.happier.app.unknown');
  try {
    expect(await runDesktopTask('relay.access.status.v1', { target: { kind: 'local' } })).toEqual({
      code: 1, errors: [expect.stringMatching(/invalid Desktop bundle identity/i)], result: null,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it('reads and disables alpha Desktop relay access without touching the stable config', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bootstrap-alpha-access-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('HAPPIER_HOME_DIR', undefined);
  vi.stubEnv('HAPPIER_STACK_CLI_HOME_DIR', undefined);
  vi.stubEnv('HAPPIER_DESKTOP_BUNDLE_ID', 'dev.happier.app.alpha');
  vi.stubEnv('HAPPIER_DESKTOP_STATE_DIR', join(home, 'desktop'));
  const previous = setHappyHomeReleaseRing('stable');
  const save = (folder: string, url: string) => {
    const dir = join(home, folder, 'relay', 'access');
    const path = join(dir, 'local.json');
    mkdirSync(dir, { recursive: true });
    const text = JSON.stringify(createBuiltinRelayAccessSelection('lan', { url }));
    writeFileSync(path, text);
    return { path, text };
  };
  try {
    const stable = save('.happier', 'https://stable.example.test');
    const alpha = save('.happier-alpha', 'https://alpha.example.test');
    const run = async (kind: 'relay.access.status.v1' | 'relay.access.disable.v1') =>
      (await runDesktopTask(kind, { target: { kind: 'local' } })).result;
    expect.soft(await run('relay.access.status.v1')).toMatchObject({
      ok: true, data: { status: { shareUrl: 'https://alpha.example.test' } },
    });
    expect(await run('relay.access.disable.v1')).toMatchObject({ ok: true, data: { configured: false } });
    expect.soft(() => readFileSync(alpha.path)).toThrow();
    expect(readFileSync(stable.path, 'utf8')).toBe(stable.text);
  } finally {
    setHappyHomeReleaseRing(previous);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it('lists and clears only the alpha Desktop SSH store used by app-owned connections', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bootstrap-alpha-ssh-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('HAPPIER_HOME_DIR', undefined);
  vi.stubEnv('HAPPIER_STACK_CLI_HOME_DIR', undefined);
  vi.stubEnv('HAPPIER_DESKTOP_BUNDLE_ID', 'dev.happier.app.alpha');
  vi.stubEnv('HAPPIER_DESKTOP_STATE_DIR', join(home, 'desktop'));
  const previous = setHappyHomeReleaseRing('stable');
  const algorithm = 'ssh-ed25519';
  const save = (folder: string, host: string) => {
    const dir = join(home, folder, 'ssh');
    const path = join(dir, 'known_hosts');
    const text = `${host} ${algorithm} AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, text);
    return { path, text };
  };
  try {
    const stable = save('.happier', 'stable.example.test');
    const host = 'alpha.example.test';
    const alpha = save('.happier-alpha', host);
    const key = { host, port: 22, algorithm, fingerprintSha256: parseKnownHostsText(alpha.text)[0]!.fingerprint };
    expect.soft((await runDesktopTask('local.ssh.trustedHostKeys.list.v1', {})).result)
      .toMatchObject({ ok: true, data: { keys: [key] } });
    expect.soft(resolveBootstrapSshKnownHosts({}, 'app')).toEqual({ mode: 'app', path: alpha.path });
    expect.soft((await runDesktopTask('local.ssh.trustedHostKeys.clear.v1', { keys: [key] })).result)
      .toMatchObject({ ok: true, data: { status: 'removed' } });
    expect(readFileSync(alpha.path, 'utf8')).toBe('');
    expect(readFileSync(stable.path, 'utf8')).toBe(stable.text);
  } finally {
    setHappyHomeReleaseRing(previous);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('uses the remote Tailscale executable for an SSH Home despite local binary overrides', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bootstrap-home-ssh-native-'));
  const fakeCli = createFakeTailscaleCli({ statusJsons: [{ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/test' }] });
  const bin = join(root, 'bin');
  const remoteHome = join(root, 'remote');
  const configDir = join(remoteHome, '.happier', 'relay', 'access');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'local.json'), JSON.stringify(createBuiltinRelayAccessSelection('tailscaleServe')));
  mkdirSync(bin);
  symlinkSync(fakeCli.cliPath, join(bin, 'tailscale'));
  vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'local'));
  vi.stubEnv('HAPPIER_TAILSCALE_BIN', '/local-only/tailscale');
  vi.stubEnv('HAPPIER_STACK_TAILSCALE_BIN', '/local-stack-only/tailscale');
  transport.ssh.mockReset().mockImplementation(async request => {
    expect(request.target).toBe('home@example.test');
    const quoted = request.remoteCommand[2] ?? '';
    const command = quoted.slice(1, -1).replaceAll("'\"'\"'", "'");
    return { status: 0, stdout: execFileSync('bash', ['-c', command], { encoding: 'utf8', env: {
      ...process.env, HOME: remoteHome, PATH: `${bin}:${process.env.PATH ?? ''}`,
      HAPPIER_FAKE_TAILSCALE_STATE_PATH: join(dirname(fakeCli.cliPath), 'scenario.json'),
      HAPPIER_FAKE_TAILSCALE_LOG_PATH: join(dirname(fakeCli.cliPath), 'invocations.log'),
    } }), stderr: '' };
  });
  try {
    const result = await executeSystemTask({ registry: createHsetupSystemTaskRegistry(), taskId: 'remote-native',
      spec: { protocolVersion: 1, kind: 'relay.access.status.v1', params: {
        target: { kind: 'ssh', ssh: { target: 'home@example.test', auth: 'agent' } },
      } } });
    expect(result).toMatchObject({ ok: true, data: { configured: true, providerId: 'tailscaleServe', status: { state: 'needs_auth' } } });
    expect(fakeCli.readInvocations()).toEqual([['status', '--json']]);
  } finally {
    vi.unstubAllEnvs();
    fakeCli.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  { status: 127, stderr: 'bash: line 1: tailscale: command not found', code: 'prompt_required', message: /Install Tailscale/ },
  { status: 255, stderr: 'ssh: host not found', code: 'execution_failed', message: /Remote command failed/ },
  { status: 1, stderr: "Access denied: profiles access denied. To not require root, use 'sudo tailscale set --operator=dev'.", code: 'tailscale_operator_authorization_refused', message: /operator authorization/ },
  { status: 1, stderr: 'failed to connect to local tailscaled; it does not appear to be running', code: 'tailscale_not_running', message: /Start Tailscale/ },
])('handles remote Tailscale exit $status as $code', async ({ status, stderr, code, message }) => {
  transport.ssh.mockReset().mockImplementation(async request => {
    expect(request.target).toBe('home@example.test');
    const remoteCommand = request.remoteCommand.join(' ');
    if (remoteCommand.includes('uname -s')) return { status: 0, stdout: 'linux\n', stderr: '' };
    expect(remoteCommand).toContain("'tailscale'");
    expect(remoteCommand).toContain("'status'");
    return { status, stdout: '', stderr };
  });

  const events: unknown[] = [];
  const result = await executeSystemTask({
    registry: createHsetupSystemTaskRegistry(),
    taskId: 'remote-tailscale-readiness',
    spec: { protocolVersion: 1, kind: 'secureAccess.tailscale.v1', params: {
      target: { kind: 'ssh', ssh: { target: 'home@example.test', auth: 'agent' } },
      upstreamUrl: 'http://127.0.0.1:3005',
      installPolicy: 'installIfMissing',
      loginPolicy: 'skip',
    } },
    emitEvent: (event) => events.push(event),
  });

  expect(result).toMatchObject({ ok: false, error: { code, message: expect.stringMatching(message) } });
  const installPrompt = expect.objectContaining({
    type: 'prompt', stepId: 'tailscale.install', data: expect.objectContaining({
      kind: 'tailscaleInstall', platform: 'linux', url: expect.any(String),
    }),
  });
  if (code === 'prompt_required') expect(events).toContainEqual(installPrompt);
  else expect(events).not.toContainEqual(installPrompt);
});

it.skipIf(process.platform === 'win32').each(['remove denied', 'read denied', 'absent'] as const)(
  'reports remote Disable with configuration %s',
  async (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'bootstrap-home-disable-'));
    const configPath = join(root, 'local.json');
    const logPath = join(root, 'commands.log');
    const config = createBuiltinRelayAccessSelection('lan', { url: 'https://remote.home.example.test' });
    if (scenario !== 'absent') writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(join(root, 'ssh'), `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const command = process.argv.at(-1);
const scenario = ${JSON.stringify(scenario)};
const configPath = ${JSON.stringify(configPath)};
if (command.includes('cat $HOME/.happier/relay/access/local.json')) {
  appendFileSync(${JSON.stringify(logPath)}, 'read\\n');
  if (scenario === 'read denied') {
    process.stderr.write('Cannot read relay access configuration\\n');
    process.exitCode = 1;
  } else {
    process.stdout.write('happier_command_output\\n');
    if (existsSync(configPath)) process.stdout.write(readFileSync(configPath, 'utf8'));
  }
} else if (command.includes('rm -f $HOME/.happier/relay/access/local.json')) {
  appendFileSync(${JSON.stringify(logPath)}, 'remove\\n');
  if (scenario === 'remove denied') {
    process.stderr.write('Cannot remove relay access configuration\\n');
    process.exitCode = 1;
  }
} else {
  process.stderr.write('Unexpected SSH command\\n');
  process.exitCode = 2;
}
`, { mode: 0o755 });
    const { runOpenSshRemoteCommand } = await vi.importActual<typeof import('@happier-dev/cli-common/ssh')>('@happier-dev/cli-common/ssh');
    transport.ssh.mockReset().mockImplementation(runOpenSshRemoteCommand);
    vi.stubEnv('PATH', `${root}:${process.env.PATH ?? ''}`);
    vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'home'));
    try {
      const result = await executeSystemTask({
        registry: createHsetupSystemTaskRegistry(),
        taskId: 'remote-disable',
        spec: { protocolVersion: 1, kind: 'relay.access.disable.v1', params: {
          target: { kind: 'ssh', ssh: { target: 'home@example.test', auth: 'agent' } },
        } },
      });

      if (scenario === 'absent') {
        expect(result).toMatchObject({ ok: true, data: { configured: false, selection: null } });
      } else {
        const failedOperation = scenario === 'read denied' ? 'read' : 'remove';
        expect(result).toMatchObject({ ok: false, error: {
          code: 'execution_failed', message: expect.stringContaining(`Cannot ${failedOperation} relay access configuration`),
        } });
        expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual(config);
      }
      expect(readFileSync(logPath, 'utf8').trim().split('\n')).toEqual(scenario === 'read denied' ? ['read'] : ['read', 'remove']);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
