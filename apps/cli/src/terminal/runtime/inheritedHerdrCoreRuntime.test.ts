import { execFileSync, spawn } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

import { withHerdrCoreApi } from '@/integrations/herdrCore/herdrCoreApi.testkit';
import { logger } from '@/ui/logger';

import { resolveInheritedHerdrCoreRuntime } from './inheritedHerdrCoreRuntime';

const processGroupOfThisProcess = (): number =>
  Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());

const hcEnv = (socketPath: string, terminalId = 't7'): NodeJS.ProcessEnv => ({
  HC_TERMINAL_ID: terminalId,
  HC_TERMINAL_SOCKET: socketPath,
  HC_SCOPE: 'scope-1',
});

// herdr-core runs on Unix sockets only; the resolver's native Windows bypass is covered by an injected platform.
describe.skipIf(process.platform === 'win32')('resolveInheritedHerdrCoreRuntime', () => {
  it('adopts the herdr-core terminal this process runs in, keeping its own core environment', async () => {
    await withHerdrCoreApi(async (api) => {
      // The terminal's root program is a real ancestor of this process.
      api.addTerminal({ address: 't7', pid: process.ppid, argv: ['bash', '-l'] });
      const env = hcEnv(api.socketPath);

      const runtime = await resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env });

      expect(runtime).toMatchObject({
        mode: 'herdr_core',
        requested: 'herdr_core',
        herdrCore: { socketPath: api.socketPath, terminalId: 't7', sessionName: `adopted-t7-${process.ppid}-${processGroupOfThisProcess()}` },
      });
      expect(runtime?.attachmentId).toEqual(expect.any(String));
      // Claude Code reports its status to herdr-core from this terminal; the identity stays in place.
      expect(env).toMatchObject(hcEnv(api.socketPath));
      // Adoption only reads the terminal: nothing is labelled, typed, killed or removed.
      expect(api.requests.map((request) => request.method)).toEqual(['hello', 'terminal.get']);
    });
  });

  it('does not adopt a terminal this process does not run in, as when the variables leaked into tmux', async () => {
    await withHerdrCoreApi(async (api) => {
      const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], { stdio: 'ignore' });
      try {
        api.addTerminal({ address: 't7', pid: unrelated.pid ?? null });
        await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: hcEnv(api.socketPath) }))
          .resolves.toBeNull();
      } finally {
        unrelated.kill();
      }
    });
  });

  it('never adopts the terminal for a daemon-started runner, which runs headless even when its daemon started in one', async () => {
    await withHerdrCoreApi(async (api) => {
      api.addTerminal({ address: 't7', pid: process.ppid });
      await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: hcEnv(api.socketPath), startedBy: 'daemon' }))
        .resolves.toBeNull();
      expect(api.requests).toEqual([]);
    });
  });

  it('does not adopt a terminal the core no longer has or whose program has finished', async () => {
    await withHerdrCoreApi(async (api) => {
      await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: hcEnv(api.socketPath, 't404') }))
        .resolves.toBeNull();
      api.addTerminal({ address: 't8', pid: null, state: 'finished' });
      await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: hcEnv(api.socketPath, 't8') }))
        .resolves.toBeNull();
    });
  });

  it('leaves an explicitly selected host, a shell outside herdr-core and native Windows untouched', async () => {
    await withHerdrCoreApi(async (api) => {
      api.addTerminal({ address: 't7', pid: process.ppid });
      const tmux = { mode: 'tmux' as const, requested: 'tmux' as const, tmuxTarget: 'happy:1' };
      await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: tmux, env: hcEnv(api.socketPath) })).resolves.toBe(tmux);
      await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: {} })).resolves.toBeNull();
      await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: hcEnv(api.socketPath), platform: 'win32' }))
        .resolves.toBeNull();
      expect(api.requests).toEqual([]);
    });
  });

  it('warns and keeps the normal host when the named core cannot be reached, as with variables a tmux server kept', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      await withHerdrCoreApi(async (api) => {
        api.faults.set('hello', 'disconnect');
        await expect(resolveInheritedHerdrCoreRuntime({ terminalRuntime: null, env: hcEnv(api.socketPath) })).resolves.toBeNull();
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('herdr-core terminal t7'), expect.anything());
    } finally {
      warn.mockRestore();
    }
  });
});
