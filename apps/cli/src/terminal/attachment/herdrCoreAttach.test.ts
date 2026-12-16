import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { managedHerdrCoreTerminal, withHerdrCoreApi, type HerdrCoreApi } from '@/integrations/herdrCore/herdrCoreApi.testkit';

import { runHerdrCoreAttach, type HerdrCoreAttachForeground } from './herdrCoreAttach';

const SESSION = 'happier-claude-1';
const terminalOn = (socketPath: string) => ({
  mode: 'herdr_core' as const,
  herdrCore: { sessionName: SESSION, socketPath, terminalId: 't7' },
});
const withSessionTerminal = (run: (core: HerdrCoreApi) => Promise<void>) => withHerdrCoreApi(async (core) => {
  core.addTerminal({ address: 't7', ...managedHerdrCoreTerminal(SESSION) });
  await run(core);
});

describe.skipIf(process.platform === 'win32')('herdr-core attach', () => {
  it('attaches to the recorded terminal on the recorded core', async () => {
    await withSessionTerminal(async (core) => {
      const calls: Parameters<HerdrCoreAttachForeground>[0][] = [];
      // The interactive `hc attach` process is the external boundary.
      const exitCode = await runHerdrCoreAttach({
        terminal: terminalOn(core.socketPath), env: { HC_SOCKET: '/other.sock', PATH: '/bin' },
        runForeground: async (call) => { calls.push(call); return 0; },
      });
      expect(exitCode).toBe(0);
      expect(calls).toEqual([{ args: ['attach', 't7'], env: { HC_SOCKET: core.socketPath, PATH: '/bin' } }]);
    });
  });

  it('names a borrowed terminal without attaching another viewer to the shell', async () => {
    await withHerdrCoreApi(async (core) => {
      core.addTerminal({ address: 't7', pid: 5150, argv: ['bash', '-l'] });
      const terminal = terminalOn(core.socketPath);
      terminal.herdrCore.sessionName = 'adopted-t7-5150-5200';
      const calls: unknown[] = [];
      await expect(runHerdrCoreAttach({
        terminal, env: {}, runForeground: async (call) => { calls.push(call); return 0; },
      })).rejects.toThrow(/t7/);
      expect(calls).toEqual([]);
    });
  });

  it('refuses an address that no longer runs this session', async () => {
    await withHerdrCoreApi(async (core) => {
      const calls: unknown[] = [];
      const runForeground: HerdrCoreAttachForeground = async (call) => { calls.push(call); return 0; };
      const attach = () => runHerdrCoreAttach({ terminal: terminalOn(core.socketPath), env: {}, runForeground });
      // Addresses are reused after a core restart: another program's terminal is not the session's.
      core.addTerminal({ address: 't7', ...managedHerdrCoreTerminal('happier-claude-other') });
      await expect(attach()).rejects.toThrow(/no longer runs this session/);
      core.terminals.get('t7')!.labels = { 'happier.session': SESSION };
      core.terminals.get('t7')!.state = 'finished';
      await expect(attach()).rejects.toThrow(/no longer runs this session/);
      core.terminals.delete('t7');
      await expect(attach()).rejects.toThrow(/no longer runs this session/);
      expect(calls).toEqual([]);
    });
  });

  it('names the session terminal instead of nesting it inside another terminal of the same core', async () => {
    await withSessionTerminal(async (core) => {
      const calls: unknown[] = [];
      const runForeground: HerdrCoreAttachForeground = async (call) => { calls.push(call); return 0; };
      await expect(runHerdrCoreAttach({
        terminal: terminalOn(core.socketPath), runForeground,
        env: { HC_TERMINAL_ID: 't3', HC_TERMINAL_SOCKET: core.socketPath },
      })).rejects.toThrow(/t7/);
      expect(calls).toEqual([]);
      // A terminal on another core is an ordinary viewer of this one.
      await runHerdrCoreAttach({
        terminal: terminalOn(core.socketPath), runForeground,
        env: { HC_TERMINAL_ID: 't3', HC_TERMINAL_SOCKET: join(core.socketPath, '..', 'other.sock') },
      });
      expect(calls).toHaveLength(1);
    });
  });

  it('refuses to point a user inside the core at a replacement shell', async () => {
    await withHerdrCoreApi(async (core) => {
      core.addTerminal({ address: 't7', labels: { 'happier.session': SESSION }, argv: ['/bin/bash'] });
      await expect(runHerdrCoreAttach({
        terminal: terminalOn(core.socketPath),
        env: { HC_TERMINAL_ID: 't3', HC_TERMINAL_SOCKET: core.socketPath },
      })).rejects.toThrow(/no longer runs this session/);
    });
  });

  it('refuses to attach a terminal to itself or to a session without a complete identity', async () => {
    await withSessionTerminal(async (core) => {
      const runForeground: HerdrCoreAttachForeground = async () => 0;
      await expect(runHerdrCoreAttach({
        terminal: terminalOn(core.socketPath), runForeground,
        env: { HC_TERMINAL_ID: 't7', HC_TERMINAL_SOCKET: core.socketPath },
      })).rejects.toThrow(/already is the session terminal/);
      await expect(runHerdrCoreAttach({ terminal: { mode: 'herdr_core' }, env: {}, runForeground }))
        .rejects.toThrow(/does not have a herdr-core terminal attachment/);
    });
  });
});
