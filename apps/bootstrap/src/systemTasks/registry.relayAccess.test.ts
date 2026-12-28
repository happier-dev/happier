import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createBuiltinRelayAccessSelection } from '@happier-dev/cli-common/relayAccess';
import { executeSystemTask, type RelayAccessTaskTarget } from '@happier-dev/cli-common/systemTasks';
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
import { createHsetupSystemTaskRegistry } from './registry.js';

it.skipIf(process.platform === 'win32').each(['local', 'ssh'] as const)('round trips Home access on the addressed %s host through the default bootstrap registry', async (kind) => {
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
  transport.ssh.mockReset().mockImplementation(async request => {
    expect(request.target).toBe('home@home-alias');
    expect(request.port).toBe(2222);
    expect(request.sshConfigFile).toBe(sshConfigFile);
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
