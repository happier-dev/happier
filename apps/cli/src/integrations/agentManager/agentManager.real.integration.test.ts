// Terminal integration maintainers run this file on Unix with the installed Agent Manager and tmux and HAPPIER_CLI_AGENT_MANAGER_INTEGRATION=1.
import { access, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { resolveTerminalHostCreationFailure } from '@/integrations/terminal/host/errors';
import { createTerminalLaunchSpec, TERMINAL_ENV_PASSTHROUGH_KEYS } from '@/terminal/host/launchSpec';

import { createAgentManagerTerminalHostAdapter } from './adapter';
import { createAgentManagerClient, resolveAgentManagerRuntimeBinary } from './client';

// Set HAPPIER_CLI_TMUX_INTEGRATION=1 to project the installed tmux into the test PATH.
describe.skipIf(process.env.HAPPIER_CLI_AGENT_MANAGER_INTEGRATION !== '1' || process.platform === 'win32')('Agent Manager terminal host', () => {
  it('launches, accepts control and removes its exact live terminal after close', { timeout: 60_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-am-test-'));
    const tmuxDir = join(directory, 'tmux');
    await mkdir(tmuxDir);
    const environment = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      AGENT_MANAGER_BIN_PATH: process.env.AGENT_MANAGER_BIN_PATH,
      AGENT_MANAGER_CONFIG_DIR: join(directory, 'config'),
      TMUX_TMPDIR: tmuxDir,
      LC_ALL: 'C',
    };
    const binary = await resolveAgentManagerRuntimeBinary(environment);
    expect(binary).not.toBeNull();
    const client = createAgentManagerClient({ binary: binary ?? '', environment });
    const adapter = createAgentManagerTerminalHostAdapter({ client });
    const spawnEnv = { PATH: environment.PATH, HAPPIER_PORT_PROBE: 'launch environment' };
    const launch = await createTerminalLaunchSpec({
      workingDirectory: directory, spawnArgv: ['/bin/cat'], spawnEnv, envPassthroughKeys: TERMINAL_ENV_PASSTHROUGH_KEYS,
    });
    try {
      const handle = await adapter.createOrAttachHost({
        sessionName: 'happier-agent-manager-live-test', workingDirectory: directory,
        spawnArgv: ['/bin/cat'], spawnEnv, preparedLaunch: launch, isolatedEnv: true,
      });
      try {
        expect(handle.socketPath).toMatch(new RegExp(`^${tmuxDir}/`));
        await expect.poll(async () => await access(launch.specPath).then(() => false, () => true)).toBe(true);
        expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: true });
        expect(await adapter.injectUserPrompt(handle, {
          text: 'happy live check', multiline: false,
          origin: { kind: 'rpc', nonce: 'happier-am-live' }, scheduling: {},
        })).toMatchObject({ status: 'injected', hostKind: 'agent_manager' });
        await expect.poll(async () => (await adapter.captureInputState?.(handle))?.currentInput).toContain('happy live check');
        const control = adapter.createControlPort?.(handle);
        expect(control?.hostKind).toBe('agent_manager');
        expect(await control?.captureScreen()).toMatchObject({
          status: 'captured', capture: { hostKind: 'agent_manager' },
        });
        await adapter.interruptTurn(handle);
      } finally {
        await adapter.dispose(handle);
      }
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true });
    } finally {
      await launch.discard();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('cleans the launch specification when the send fails and exact cleanup succeeds', { timeout: 60_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-am-test-'));
    const tmuxDir = join(directory, 'tmux');
    await mkdir(tmuxDir);
    const environment = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      AGENT_MANAGER_BIN_PATH: process.env.AGENT_MANAGER_BIN_PATH,
      AGENT_MANAGER_CONFIG_DIR: join(directory, 'config'),
      TMUX_TMPDIR: tmuxDir,
    };
    const binary = await resolveAgentManagerRuntimeBinary(environment);
    expect(binary).not.toBeNull();
    const client = createAgentManagerClient({ binary: binary ?? '', environment });
    const adapter = createAgentManagerTerminalHostAdapter({
      client: { ...client, async runCommand() { throw new Error('injected action failure'); } },
    });
    const launch = await createTerminalLaunchSpec({
      workingDirectory: directory, spawnArgv: ['/bin/cat'], spawnEnv: { PATH: environment.PATH },
      envPassthroughKeys: TERMINAL_ENV_PASSTHROUGH_KEYS,
    });
    try {
      const failure = await adapter.createOrAttachHost({
        sessionName: 'happier-agent-manager-failed-start-test', workingDirectory: directory,
        spawnArgv: ['/bin/cat'], spawnEnv: { PATH: environment.PATH }, preparedLaunch: launch, isolatedEnv: true,
      }).catch((error: unknown) => error);
      expect(resolveTerminalHostCreationFailure(failure)).toMatchObject({
        creationDisposition: 'created_and_absent', cleanupIncomplete: false,
      });
      await expect(access(launch.specPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await launch.discard();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
