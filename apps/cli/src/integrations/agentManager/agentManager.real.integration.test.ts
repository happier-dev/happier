import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAgentManagerTerminalHostAdapter } from './adapter';
import { createAgentManagerClient, resolveAgentManagerRuntimeBinary } from './client';

// Opt-in: opens a real, briefly visible row in the local agent-manager and closes it again.
// Run it from a shell outside agent-manager: inside one of its panes the caller is that session,
// and agent-manager refuses to drive an un-nested terminal for it (the Happier daemon runs detached).
describe.skipIf(process.env.HAPPIER_CLI_AGENT_MANAGER_INTEGRATION !== '1' || process.platform === 'win32')('agent-manager terminal host (live)', () => {
  beforeEach(() => {
    vi.stubEnv('LC_ALL', 'C');
    vi.stubEnv('TMUX', undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('launches, receives a prompt, interrupts and closes through the real agent-manager', { timeout: 60_000 }, async () => {
    const binary = await resolveAgentManagerRuntimeBinary({ actionTimeoutMs: 10_000 });
    expect(binary).not.toBeNull();
    const adapter = createAgentManagerTerminalHostAdapter({
      client: createAgentManagerClient({ binary: binary ?? '', actionTimeoutMs: 10_000 }),
    });

    const handle = await adapter.createOrAttachHost({
      sessionName: 'happier-live-check',
      label: 'happier live check',
      workingDirectory: tmpdir(),
      spawnArgv: ['/bin/cat'],
      spawnEnv: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      isolatedEnv: true,
    });
    try {
      let liveness = await adapter.evaluateLiveness(handle);
      for (let attempt = 0; attempt < 40 && !liveness.paneCurrentCommand?.includes('node'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        liveness = await adapter.evaluateLiveness(handle);
      }
      expect(liveness).toMatchObject({ paneAlive: true });
      expect(liveness.paneCurrentCommand).toContain('node');

      const injected = await adapter.injectUserPrompt(handle, {
        text: 'hello from happier',
        multiline: false,
        origin: { kind: 'rpc', nonce: 'live-check' },
        scheduling: {},
      });
      expect(injected.status).toBe('injected');

      const screen = await adapter.captureInputState?.(handle);
      expect(screen?.currentInput).toContain('hello from happier');

      await adapter.interruptTurn(handle);
    } finally {
      await adapter.dispose(handle);
    }
    expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false });
  });
});
