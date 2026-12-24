import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { definePlugin } from '@happier-dev/plugin-sdk';

import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';

import { prepareAgentSignIn } from '@/capabilities/cliAuth/agentSignIn';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';

import { resolveDaemonTerminalLaunch } from './launch';

// A plugin can leave its Agent's sign-in to Happier's own CLI. No bundled Agent does.
const ACP_LOGIN_AGENT_ID = 'test.acp-login/agent';
async function admitAcpLoginAgent() {
  return await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, plugins: [{
    manifest: definePlugin({ id: 'test.acp-login', version: '0.0.0', displayName: 'ACP sign-in fixture',
      entrypoints: { daemon: './daemon.mjs' },
      agents: { agent: { declaration: { title: 'ACP sign-in Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: false } },
        cli: {
          executable: { binaryName: 'acp-login-agent', sourcePreference: 'system-first', acceptsJavaScriptFileOverride: false },
          install: { managed: null, manual: { kind: 'none' } },
          auth: { support: 'login_terminal', loginLaunches: [{ kind: 'primary', target: 'agent_acp', args: [] }] },
        } },
        factory: () => { throw new Error('A sign-in opens no Session'); },
        sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } } } }).manifest,
    files: {
      'agent.mjs': `export function createRuntime() { throw new Error('A sign-in opens no Session'); }`,
      'daemon.mjs': `import { createRuntime } from './agent.mjs';
        export function activate(api) { api.agents.register('agent', createRuntime, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'createRuntime', runtimeApiVersion: 1 } }); }`,
    },
  }] });
}

describe('resolveDaemonTerminalLaunch', () => {
  it('resolves manifest login commands and initial input on the daemon', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-login-'));
    try {
    for (const agentId of ['claude', 'codex']) {
      const file = join(dir, agentId);
      await writeFile(file, '#!/bin/sh\nexit 0\n');
      await chmod(file, 0o755);
      const launch = await resolveDaemonTerminalLaunch(
        { kind: 'agent_login', agentId },
        { env: { ...process.env, [`HAPPIER_${agentId.toUpperCase()}_PATH`]: file } },
      );
      expect(launch.file).toBe(file);
      expect(launch.args).toEqual(agentId === 'codex' ? ['login'] : []);
      expect(launch.initialInput).toBe(agentId === 'claude' ? '/login\r' : undefined);
      if (agentId !== 'codex') continue;
      // The launch the sign-in's own Prepare returns is the one the terminal runs.
      const prepared = prepareAgentSignIn({ agentId, method: 'native', launchId: 'device_code' });
      if ('ok' in prepared || prepared.method !== 'native') throw new Error('Expected a native launch');
      expect(await resolveDaemonTerminalLaunch(prepared.launch, { env: { ...process.env, HAPPIER_CODEX_PATH: file } }))
        .toMatchObject({ file, args: ['login', '--device-auth'] });
    }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses unsupported native login', async () => {
    await expect(resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: 'gemini' }))
      .rejects.toThrow(expect.objectContaining({ code: 'agent_login_unsupported' }));
    await expect(resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: 'claude', launchId: 'device_code' }))
      .rejects.toThrow(expect.objectContaining({ code: 'agent_login_unsupported' }));
  });

  it('launches a Windows shell shim through the canonical binary-safe runner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-login-windows-'));
    try {
      const file = join(dir, 'codex.cmd');
      await writeFile(file, '@echo off\r\nexit /b 0\r\n');
      await chmod(file, 0o755);
      const launch = await resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: 'codex' }, {
        platform: 'win32', env: { ...process.env, HAPPIER_CODEX_PATH: file },
      });
      expect(launch.file).not.toBe(file);
      expect(launch.args.slice(-2)).toEqual([file, 'login']);
      expect(launch.args[0]).toMatch(/agent_cli_windows_shim_runner\.cjs$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('delegates attached-session launch argv to the canonical Happier CLI runtime owner', async () => {
    const buildLaunchSpec = vi.fn(() => ({
      runtime: 'binary' as const,
      filePath: '/opt/happier/bin/happier',
      args: ['attach', 'session-1'],
    }));

    expect(await resolveDaemonTerminalLaunch(
      { kind: 'session_attach', sessionId: 'session-1' },
      { buildLaunchSpec },
    )).toEqual({
      file: '/opt/happier/bin/happier',
      args: ['attach', 'session-1'],
      env: undefined,
    });
    expect(buildLaunchSpec).toHaveBeenCalledWith(['attach', 'session-1']);
  });

  it('delegates a typed Happier CLI launch to the same canonical runtime owner', async () => {
    const buildLaunchSpec = vi.fn(() => ({
      runtime: 'binary' as const,
      filePath: '/opt/happier/bin/happier',
      args: ['agents', 'auth', 'login', 'antigravity'],
      env: { HAPPIER_HOME_DIR: '/tmp/happier' },
    }));

    expect(await resolveDaemonTerminalLaunch({
      kind: 'happier_cli',
      args: ['agents', 'auth', 'login', 'antigravity'],
    }, { buildLaunchSpec })).toEqual({
      file: '/opt/happier/bin/happier',
      args: ['agents', 'auth', 'login', 'antigravity'],
      env: { HAPPIER_HOME_DIR: '/tmp/happier' },
    });
    expect(buildLaunchSpec).toHaveBeenCalledWith(['agents', 'auth', 'login', 'antigravity']);
  });

  it('opens Kiro device-code login on the selected daemon', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kiro-login-'));
    try {
      const file = join(dir, 'kiro-cli');
      await writeFile(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const options = { env: { ...process.env, HAPPIER_KIRO_PATH: file } };

      await expect(resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: 'kiro' }, options))
        .resolves.toMatchObject({ file, args: ['login'] });
      await expect(resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: 'kiro', launchId: 'device_code' }, options))
        .resolves.toMatchObject({ file, args: ['login', '--use-device-flow'] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32').each([
    // Version 2 otherwise starts its background service, which interrupts running conversations. Version 1 refuses the flag.
    { version: 'echo opencode v2.6.7', args: ['auth', 'login', '--standalone'] },
    { version: 'echo 1.19.6', args: ['auth', 'login'] },
    { version: 'exit 1', args: ['auth', 'login'] },
  ])('signs OpenCode in with the arguments its installed version needs ($version)', async ({ version, args }) => {
    const dir = await mkdtemp(join(tmpdir(), 'opencode-login-'));
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
    try {
      const file = join(dir, 'opencode');
      await writeFile(file, `#!/bin/sh\n${version}\n`, { mode: 0o755 });
      const env = { ...process.env, HAPPIER_OPENCODE_PATH: file };
      await expect(resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: 'opencode' }, { env, cwd: dir }))
        .resolves.toMatchObject({ file, args });
    } finally {
      await runtime.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // Last: from here on the process has only this fixture's catalog.
  it('signs an ACP Agent in through the Happier CLI, on the admitted member Home when there is one', async () => {
    const memberLaunch = {
      memberIdentity: {
        ...deriveAgentIsolationMemberIdentity({
          homeServerIdentityId: 'stable-home',
          requester: { serverId: 'stable-home', machineId: 'machine', installationId: 'installation', accountId: 'member' },
        }),
        agentUid: 41001,
        agentGid: 41001,
      },
      managedHappierBinaryPath: '/opt/happier/current/happier',
      runtimeHome: '/member/runtime',
      homeApplicationUrl: 'https://member-home.example.test:8443',
    };
    const homeArgs = ['--server-url', memberLaunch.homeApplicationUrl];
    await expect(resolveDaemonTerminalLaunch({ kind: 'session_attach', sessionId: 'session-1' }, { memberLaunch }))
      .resolves.toEqual({ file: memberLaunch.managedHappierBinaryPath, args: [...homeArgs, 'attach', 'session-1'] });
    const runtime = await admitAcpLoginAgent();
    try {
      const launch = await resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: ACP_LOGIN_AGENT_ID });
      expect(launch.args.slice(-4)).toEqual(['agents', 'auth', 'login', ACP_LOGIN_AGENT_ID]);
      await expect(resolveDaemonTerminalLaunch({ kind: 'agent_login', agentId: ACP_LOGIN_AGENT_ID }, { memberLaunch }))
        .resolves.toEqual({ file: memberLaunch.managedHappierBinaryPath, args: [...homeArgs, 'agents', 'auth', 'login', ACP_LOGIN_AGENT_ID] });
    } finally {
      await runtime.dispose();
    }
  }, 60_000);
});
