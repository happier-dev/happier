import { readFile, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { TerminalPromptInput } from '@/integrations/terminalHost/_types';
import { isTerminalHostStartupError, resolveTerminalHostLaunchFailure } from '@/integrations/terminalHost/errors';

import { admitHerdrCore, createHerdrCoreTerminalHostAdapter, resolveHerdrSpaceForDirectory } from './adapter';
import { managedHerdrCoreTerminal, withHerdrCoreApi, type HerdrCoreApi } from './herdrCoreApi.testkit';

const launch = {
  sessionName: 'happier-claude-unified-1', workingDirectory: '/repo/app',
  spawnArgv: ['/managed/claude', '--model', 'sonnet'], spawnEnv: { ANTHROPIC_API_KEY: 'test-key' }, isolatedEnv: true,
};
const adapterFor = (socketPath: string | null) => createHerdrCoreTerminalHostAdapter({ socketPath, actionTimeoutMs: 200 });
const prompt = (text: string, scheduling: TerminalPromptInput['scheduling'] = { timeoutMs: 500 }): TerminalPromptInput => ({
  text, multiline: text.includes('\n'), origin: { kind: 'rpc', nonce: 'n1' }, scheduling,
});

function submittedSpecPath(api: HerdrCoreApi): string {
  const argv = api.requests.find((request) => request.method === 'terminal.run')?.params.argv as string[] | undefined;
  return argv?.[2] ?? '';
}

async function discardSpec(specPath: string): Promise<void> {
  if (!specPath) return;
  await unlink(specPath).catch(() => {});
  await rmdir(dirname(specPath)).catch(() => {});
}

describe('herdr-core space placement', () => {
  const terminal = (cwd: string, space?: string, state: 'live' | 'finished' = 'live') => ({
    address: 't1', cwd, state, labels: (space ? { 'herdr.space': space } : {}) as Record<string, string>,
  });

  it('places a session in the space whose folder most closely contains its directory', () => {
    const terminals = [terminal('/repo', 'sp-repo'), terminal('/repo/app', 'sp-app'), terminal('/other', 'sp-other')];
    expect(resolveHerdrSpaceForDirectory(terminals, '/repo/app/src')).toBe('sp-app');
    expect(resolveHerdrSpaceForDirectory(terminals, '/repo/.worktrees/x')).toBe('sp-repo');
  });

  it('never matches a sibling folder that only shares a name prefix, an unplaced terminal, or a finished one', () => {
    expect(resolveHerdrSpaceForDirectory([terminal('/repo', 'sp-repo')], '/repo2')).toBeNull();
    expect(resolveHerdrSpaceForDirectory([terminal('/repo')], '/repo')).toBeNull();
    expect(resolveHerdrSpaceForDirectory([terminal('/repo', 'sp-repo', 'finished')], '/repo')).toBeNull();
  });

  it('matches a child folder whose name starts with dots and ignores another machine\'s terminals', () => {
    expect(resolveHerdrSpaceForDirectory([terminal('/repo', 'sp-repo')], '/repo/..cache')).toBe('sp-repo');
    const remote = { ...terminal('/repo', 'sp-remote'), address: 'laptop/t7' };
    expect(resolveHerdrSpaceForDirectory([remote], '/repo')).toBeNull();
  });
});

describe('herdr-core admission', () => {
  it('names native Windows as the reason instead of asking to start a core there', async () => {
    const refused = await admitHerdrCore({ socketPath: null, actionTimeoutMs: 200, platform: 'win32' })
      .catch((error: unknown) => error);
    expect(isTerminalHostStartupError(refused) && refused.reason).toBe('installation_unavailable');
    expect(refused).toMatchObject({ message: expect.stringContaining('WSL2') });
    const absent = await admitHerdrCore({ socketPath: null, actionTimeoutMs: 200, platform: 'linux' })
      .catch((error: unknown) => error);
    expect(absent).toMatchObject({ message: expect.stringContaining('hc server start') });
  });
});

describe.skipIf(process.platform === 'win32')('herdr-core terminal host', () => {
  it('starts the managed command in the matching space without sending its environment through the core', async () => {
    await withHerdrCoreApi(async (api) => {
      api.addTerminal({ address: 't9', cwd: '/repo', labels: { 'herdr.space': 'sp-repo' } });
      const handle = await adapterFor(api.socketPath).createOrAttachHost({
        ...launch,
        spawnEnv: { ...launch.spawnEnv, HC_TERMINAL_ID: 'parent-terminal', HC_SCOPE: 'parent-scope' },
      });
      const specPath = submittedSpecPath(api);
      try {
        expect(handle).toMatchObject({
          kind: 'herdr_core', sessionName: launch.sessionName, terminalId: 't1', paneId: 't1', socketPath: api.socketPath,
        });
        const run = api.requests.find((request) => request.method === 'terminal.run')!.params;
        expect(run).toMatchObject({
          cwd: '/repo/app',
          labels: { 'herdr.space': 'sp-repo', 'happier.session': launch.sessionName },
        });
        expect(run).not.toHaveProperty('env');
        expect(JSON.stringify(run)).not.toContain('test-key');
        const spec = JSON.parse(await readFile(specPath, 'utf8')) as Record<string, unknown>;
        expect(spec).toMatchObject({
          command: '/managed/claude', args: ['--model', 'sonnet'], env: { ANTHROPIC_API_KEY: 'test-key' },
          envPassthroughKeys: expect.arrayContaining(['HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET']),
        });
        expect(spec.env).not.toHaveProperty('HC_TERMINAL_ID');
        expect(spec.env).not.toHaveProperty('HC_SCOPE');
      } finally {
        await discardSpec(specPath);
      }
    });
  });

  it('leaves a session unplaced when no space owns its directory', async () => {
    await withHerdrCoreApi(async (api) => {
      await adapterFor(api.socketPath).createOrAttachHost({ ...launch, workingDirectory: tmpdir() });
      try {
        const labels = api.requests.find((request) => request.method === 'terminal.run')!.params.labels;
        expect(labels).toEqual({ 'happier.session': launch.sessionName });
      } finally {
        await discardSpec(submittedSpecPath(api));
      }
    });
  });

  it('still starts the session, unplaced, when the terminal list cannot be read', async () => {
    await withHerdrCoreApi(async (api) => {
      api.faults.set('terminal.list', 'error');
      const handle = await adapterFor(api.socketPath).createOrAttachHost(launch);
      try {
        expect(handle.terminalId).toBe('t1');
        expect(api.terminals.get('t1')!.labels).toEqual({ 'happier.session': launch.sessionName });
      } finally {
        await discardSpec(submittedSpecPath(api));
      }
    });
  });

  it('fails closed before preparing a command when no core is running or it lacks the needed API', async () => {
    const absent = await adapterFor(null).createOrAttachHost(launch).catch((error: unknown) => error);
    expect(isTerminalHostStartupError(absent) && absent.reason).toBe('installation_unavailable');
    expect(resolveTerminalHostLaunchFailure(absent)).toMatchObject({ launchDisposition: 'not_started', cleanupIncomplete: false });
    await withHerdrCoreApi(async (api) => {
      api.hello.methods = ['hello'];
      const unsupported = await adapterFor(api.socketPath).createOrAttachHost(launch).catch((error: unknown) => error);
      expect(isTerminalHostStartupError(unsupported) && unsupported.reason).toBe('server_version_unsupported');
      expect(api.requests.some((request) => request.method === 'terminal.run')).toBe(false);
    });
  });

  it('refuses a prepared native launch, whose environment only a host that passes one can supply', async () => {
    await withHerdrCoreApi(async (api) => {
      const cleanupUnreadArtifacts = vi.fn(async () => {});
      const refused = await adapterFor(api.socketPath).createOrAttachHost({
        ...launch,
        preparedLaunch: { spawnArgv: ['/runtime', 'runner.cjs', '/tmp/spec.json'], spawnEnv: {}, launchSpecPath: '/tmp/spec.json', cleanupUnreadArtifacts },
      }).catch((error: unknown) => error);
      expect(resolveTerminalHostLaunchFailure(refused)).toMatchObject({ launchDisposition: 'not_started', cleanupIncomplete: false });
      expect(api.requests.some((request) => request.method === 'terminal.run')).toBe(false);
      expect(cleanupUnreadArtifacts).not.toHaveBeenCalled();
    });
  });

  it('discards the handoff when the core refuses the terminal and keeps it when the reply is lost', async () => {
    await withHerdrCoreApi(async (api) => {
      api.faults.set('terminal.run', { kind: 'invalid_params' });
      const refused = await adapterFor(api.socketPath).createOrAttachHost(launch).catch((error: unknown) => error);
      expect(resolveTerminalHostLaunchFailure(refused)).toMatchObject({ launchDisposition: 'not_started', cleanupIncomplete: false });
      await expect(readFile(submittedSpecPath(api), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      api.requests.length = 0;
      api.faults.set('terminal.run', 'disconnect');
      const lost = await adapterFor(api.socketPath).createOrAttachHost(launch).catch((error: unknown) => error);
      const specPath = submittedSpecPath(api);
      try {
        expect(resolveTerminalHostLaunchFailure(lost)).toMatchObject({ launchDisposition: 'unconfirmed', cleanupIncomplete: false });
        await expect(readFile(specPath, 'utf8')).resolves.toContain('/managed/claude');
      } finally {
        await discardSpec(specPath);
      }
    });
  });

  it('keeps the handoff if the core reports unavailable after starting the command', async () => {
    await withHerdrCoreApi(async (api) => {
      api.faults.set('terminal.run', 'launch_then_unavailable');
      const failed = await adapterFor(api.socketPath).createOrAttachHost(launch).catch((error: unknown) => error);
      const specPath = submittedSpecPath(api);
      try {
        expect(api.terminals.get('t1')?.state).toBe('live');
        expect(resolveTerminalHostLaunchFailure(failed)).toMatchObject({ launchDisposition: 'unconfirmed' });
        await expect(readFile(specPath, 'utf8')).resolves.toContain('/managed/claude');
      } finally {
        await discardSpec(specPath);
      }
    });
  });

  it('retires a lost managed program while leaving the shell Core keeps in its place', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const handle = await adapter.createOrAttachHost(launch);
      const terminal = api.terminals.get(handle.terminalId!)!;
      try {
        expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: true });
        terminal.pid = null;
        terminal.foreground = null;
        expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true });
        Object.assign(terminal, { pid: 4321, argv: ['/bin/bash'] });
        expect(await adapter.injectUserPrompt(handle, prompt('hi'))).toMatchObject({ status: 'failed', reason: 'pane_dead' });
        await expect(adapter.adoptExistingHost!(handle)).rejects.toMatchObject({ kind: 'not_found' });
        await adapter.dispose(handle);
        expect(api.terminals.get(terminal.address)).toBe(terminal);
        expect(terminal.state).toBe('live');
      } finally {
        await discardSpec(submittedSpecPath(api));
      }
    });
  });

  it('does not report a control sent if Core lost the holder and only acknowledged detach', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const handle = await adapter.createOrAttachHost(launch);
      const address = handle.terminalId!;
      try {
        api.loseHolderOnInput.add(address);
        const port = adapter.createControlPort!(handle)!;
        expect(await port.sendLiteralText('permission response')).toMatchObject({ status: 'failed' });
        expect(api.typed.get(address)).toBeUndefined();
      } finally {
        await discardSpec(submittedSpecPath(api));
      }
    });
  });

  it('reports liveness from the terminal record, treating a finished, removed or reassigned terminal as dead', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const terminal = api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      const handle = await adapter.adoptExistingHost!({
        kind: 'herdr_core', sessionName: 's', terminalId: 't1', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' },
      });
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({
        paneAlive: true, panePid: 4242, paneCurrentCommand: 'claude',
        paneForegroundProcesses: [{ pid: 4243, argv: ['claude'] }],
      });
      Object.assign(terminal, { state: 'finished', exit_code: 3 });
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true, paneExitStatus: 3 });
      api.terminals.delete('t1');
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true });
      // A restarted core can hand the same address to an unrelated terminal.
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('another-session') });
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true });
      await expect(adapter.adoptExistingHost!(handle)).rejects.toMatchObject({ kind: 'not_found' });
      await api.stop();
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, probeInconclusive: true });
    });
  });

  it('submits a prompt with one paste-and-submit request and maps core refusals', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const terminal = api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      const handle = await adapter.adoptExistingHost!({
        kind: 'herdr_core', sessionName: 's', terminalId: 't1', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' },
      });
      expect(await adapter.injectUserPrompt(handle, prompt('line one\nline two'))).toMatchObject({ status: 'injected' });
      const sends = api.requests.filter((request) => request.method === 'terminal.send');
      expect(sends).toHaveLength(1);
      expect(sends[0]!.params).toMatchObject({ terminal: 't1', text: 'line one\nline two' });
      expect(api.requests.some((request) => request.method === 'terminal.keys')).toBe(false);

      api.faults.set('terminal.send', { kind: 'blocked' });
      expect(await adapter.injectUserPrompt(handle, prompt('hi'))).toEqual({ status: 'deferred', reason: 'permission_blocked' });
      api.faults.set('terminal.send', 'timeout');
      expect(await adapter.injectUserPrompt(handle, prompt('hi', { timeoutMs: 60 })))
        .toMatchObject({ status: 'failed', reason: 'timeout', duplicateRisk: 'likely' });
      api.faults.delete('terminal.send');

      const authorized = await adapter.injectUserPrompt(handle, prompt('hi'), { authorizeBeforeWrite: () => false });
      expect(authorized).toMatchObject({ status: 'failed', reason: 'no_target', phase: 'before_write' });

      // A program on a permission dialog is known before the write is authorized.
      terminal.status = { state: 'blocked', kind: 'permission' };
      let asked = false;
      const blocked = await adapter.injectUserPrompt(handle, prompt('hi'), { authorizeBeforeWrite: () => (asked = true) });
      expect(blocked).toEqual({ status: 'deferred', reason: 'permission_blocked' });
      expect(asked).toBe(false);
      terminal.status = null;

      terminal.state = 'finished';
      expect(await adapter.injectUserPrompt(handle, prompt('hi')))
        .toMatchObject({ status: 'failed', reason: 'pane_dead', recoverable: false });
    });
  });

  it('cancels a send the core is still holding when the session ends, reporting delivery as unknown', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      const handle = { kind: 'herdr_core' as const, sessionName: 's', terminalId: 't1', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host' as const, topology: 'shared' as const, locality: 'same_machine' as const, maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' as const } };
      // The core holds `terminal.send` behind a person's unsent draft and does not reply.
      api.faults.set('terminal.send', 'timeout');
      const session = new AbortController();
      const startedAt = Date.now();
      const pending = adapter.injectUserPrompt(handle, { ...prompt('hi', { timeoutMs: 30_000 }), signal: session.signal });
      // End the session only once the core is holding the send, not while the terminal is still being looked up.
      await vi.waitFor(() => expect(api.requests.some((request) => request.method === 'terminal.send')).toBe(true));
      session.abort();
      const result = await pending;
      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(result).toMatchObject({ status: 'failed', phase: 'after_enter_unknown' });
      expect(result).not.toMatchObject({ duplicateRisk: 'none' });
    });
  });

  it('keeps reporting a prompt the composer still shows as unverified', async () => {
    await withHerdrCoreApi(async (api) => {
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      api.screen.text = '> stuck prompt';
      const adapter = createHerdrCoreTerminalHostAdapter({
        socketPath: api.socketPath, actionTimeoutMs: 200,
        promptSubmitVerification: {
          shouldVerifyAfterSubmit: () => true,
          isPromptStagedBeforeSubmit: () => true,
          isPromptStillPendingAfterSubmit: ({ promptText, screenText }) => screenText.includes(promptText),
        },
      });
      const handle = { kind: 'herdr_core' as const, sessionName: 's', terminalId: 't1', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host' as const, topology: 'shared' as const, locality: 'same_machine' as const, maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' as const } };
      expect(await adapter.injectUserPrompt(handle, prompt('stuck prompt', { timeoutMs: 120 })))
        .toMatchObject({ status: 'failed', reason: 'verification_failed' });
      api.screen.text = '>';
      expect(await adapter.injectUserPrompt(handle, prompt('stuck prompt'))).toMatchObject({ status: 'injected' });
    });
  });

  it('drives runtime controls through named keys, literal input and screen reads', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const terminal = api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      api.screen.text = 'ready\n';
      const port = adapter.createControlPort!({ kind: 'herdr_core', sessionName: 's', terminalId: 't1', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' } })!;
      expect(await port.sendSpecialKey('ShiftTab')).toMatchObject({ status: 'sent' });
      expect(api.requests.at(-1)).toMatchObject({ method: 'terminal.keys', params: { terminal: 't1', keys: ['shift+tab'] } });
      expect(await port.sendLiteralText('/model opus')).toMatchObject({ status: 'sent' });
      expect(api.typed.get('t1')).toBe('/model opus');
      expect(await port.captureScreen()).toMatchObject({ status: 'captured', capture: { text: 'ready', hostKind: 'herdr_core' } });
      terminal.state = 'finished';
      expect(await port.sendSpecialKey('Enter')).toEqual({ status: 'host_dead', recoverable: false });
    });
  });

  it('interrupts with the stop key and disposes by ending and removing its terminal', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      const handle = { kind: 'herdr_core' as const, sessionName: 's', terminalId: 't1', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host' as const, topology: 'shared' as const, locality: 'same_machine' as const, maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' as const } };
      await adapter.interruptTurn(handle);
      expect(api.requests.at(-1)).toMatchObject({ method: 'terminal.keys', params: { keys: ['esc'] } });
      await adapter.dispose(handle);
      expect(api.terminals.has('t1')).toBe(false);
      await expect(adapter.dispose(handle)).resolves.toBeUndefined();
      // After a core restart the recorded address can name a terminal this session never owned.
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('another-session') });
      await adapter.dispose(handle);
      expect(api.terminals.get('t1')).toMatchObject({ state: 'live' });
      // The session's own finished record is still removed.
      api.addTerminal({ address: 't1', state: 'finished', ...managedHerdrCoreTerminal('s') });
      await adapter.dispose(handle);
      expect(api.terminals.has('t1')).toBe(false);
    });
  });

  it('drives a terminal the session runs in without owning it, and never ends or removes it', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      // A person's own terminal: their shell, no Happier label, with the session's process group in front.
      const terminal = api.addTerminal({
        address: 't7', pid: 5150, argv: ['bash', '-l'],
        foreground: { pid: 5200, name: 'happier', argv: ['happier', 'claude'], cwd: '/repo' },
      });
      const handle = await adapter.adoptExistingHost!({
        kind: 'herdr_core', sessionName: 'adopted-t7-5150-5200', terminalId: 't7', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' },
      });
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: true, panePid: 5150 });
      expect(await adapter.injectUserPrompt(handle, prompt('from the app'))).toMatchObject({ status: 'injected' });
      expect(api.requests.filter((request) => request.method === 'terminal.send').at(-1)?.params)
        .toMatchObject({ terminal: 't7', text: 'from the app' });

      // Suspended to the person's shell (Ctrl+Z): still the session's terminal, but nothing reaches the shell.
      terminal.foreground = { pid: 5150, name: 'bash', argv: ['bash', '-l'], cwd: '/repo' };
      const requestsBefore = api.requests.length;
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: true });
      expect(await adapter.injectUserPrompt(handle, prompt('not for the shell'))).toMatchObject({ status: 'deferred', reason: 'terminal_busy' });
      const port = adapter.createControlPort!(handle)!;
      expect(await port.sendSpecialKey('Escape')).toMatchObject({ status: 'unsupported', reason: 'no_target' });
      expect(await port.captureScreen()).toMatchObject({ status: 'unsupported', reason: 'no_target' });
      await expect(adapter.interruptTurn(handle)).rejects.toThrow();
      expect(api.requests.slice(requestsBefore).map((request) => request.method).filter((method) => method !== 'terminal.get'))
        .toEqual([]);
      terminal.foreground = { pid: 5200, name: 'happier', argv: ['happier', 'claude'], cwd: '/repo' };

      await adapter.dispose(handle);
      await adapter.releaseEndedHost?.(handle);
      expect(api.terminals.get('t7')).toMatchObject({ state: 'live' });
      expect(api.requests.some((request) => ['terminal.kill', 'terminal.rm'].includes(request.method))).toBe(false);

      // Core replaced the program at that address (holder loss): it is no longer the session's terminal.
      terminal.pid = 6160;
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true });
      expect(await adapter.injectUserPrompt(handle, prompt('late'))).toMatchObject({ status: 'failed', reason: 'pane_dead' });
    });
  });

  it('does not take the person\'s shell screen as a cleared composer after a send', async () => {
    await withHerdrCoreApi(async (api) => {
      const session = { pid: 5200, name: 'happier', argv: ['happier', 'claude'], cwd: '/repo' };
      const terminal = api.addTerminal({ address: 't7', pid: 5150, argv: ['bash', '-l'], foreground: session });
      const adapter = createHerdrCoreTerminalHostAdapter({
        socketPath: api.socketPath, actionTimeoutMs: 200,
        promptSubmitVerification: {
          // Runs after the delivery check and before the send: the person suspends the session (Ctrl+Z)
          // in that window, so verification reads their shell, whose screen never shows the prompt.
          shouldVerifyAfterSubmit: () => {
            terminal.foreground = { pid: 5150, name: 'bash', argv: ['bash', '-l'], cwd: '/repo' };
            api.screen.text = '$ ';
            return true;
          },
          isPromptStagedBeforeSubmit: () => true,
          isPromptStillPendingAfterSubmit: ({ promptText, screenText }) => screenText.includes(promptText),
        },
      });
      const handle = await adapter.adoptExistingHost!({
        kind: 'herdr_core', sessionName: 'adopted-t7-5150-5200', terminalId: 't7', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' },
      });
      expect(await adapter.injectUserPrompt(handle, prompt('from the app', { timeoutMs: 150 })))
        .toMatchObject({ status: 'failed', reason: 'verification_failed' });
    });
  });

  it('drops only its own finished record once the session terminal has ended', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const handle = { kind: 'herdr_core' as const, sessionName: 's', terminalId: 't1', socketPath: api.socketPath,
        attachMetadata: { attachStrategy: 'terminal_host' as const, topology: 'shared' as const, locality: 'same_machine' as const, maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' as const } };
      // A live terminal is never ended here, even its own.
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      await adapter.releaseEndedHost?.(handle);
      expect(api.terminals.get('t1')).toMatchObject({ state: 'live' });
      api.terminals.delete('t1');
      api.addTerminal({ address: 't1', state: 'finished', ...managedHerdrCoreTerminal('another-session') });
      await adapter.releaseEndedHost?.(handle);
      expect(api.terminals.has('t1')).toBe(true);
      api.terminals.delete('t1');
      api.addTerminal({ address: 't1', state: 'finished', ...managedHerdrCoreTerminal('s') });
      await adapter.releaseEndedHost?.(handle);
      expect(api.terminals.has('t1')).toBe(false);
      await expect(adapter.releaseEndedHost?.(handle)).resolves.toBeUndefined();
    });
  });
});
