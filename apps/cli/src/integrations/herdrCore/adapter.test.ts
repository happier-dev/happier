import { readFile, rmdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

import { getHappierTempDirOwnerPath } from '@happier-dev/cli-common/tempDirs';
import { describe, expect, it, vi } from 'vitest';

import type { TerminalHostHandle, TerminalPromptInput } from '@happier-dev/agents';
import { isTerminalHostStartupError, resolveTerminalHostCreationFailure } from '@/integrations/terminal/host/errors';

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

function recordedHandle(socketPath: string): TerminalHostHandle {
  return {
    kind: 'herdr_core', sessionName: 's', terminalId: 't1', paneId: 't1', socketPath,
    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' },
  };
}

function submittedSpecPath(api: HerdrCoreApi): string {
  const argv = api.requests.find((request) => request.method === 'terminal.run')?.params.argv as string[] | undefined;
  return argv?.[2] ?? '';
}

async function discardSpec(specPath: string): Promise<void> {
  if (!specPath) return;
  await unlink(specPath).catch(() => {});
  await rmdir(dirname(specPath)).catch(() => {});
  await unlink(getHappierTempDirOwnerPath(dirname(specPath))).catch(() => {});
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
      const handle = await adapterFor(api.socketPath).createOrAttachHost(launch);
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
      } finally {
        await discardSpec(specPath);
      }
    });
  });

  it('applies final launch authorization after Core admission and carries its exact attachment identity', async () => {
    await withHerdrCoreApi(async (api) => {
      const finalLaunch = {
        ...launch,
        spawnArgv: ['/managed/final-claude'],
        spawnEnv: { HAPPIER_TERMINAL_ATTACHMENT_ID: '79232290-0971-4dde-9c70-1855ea571b49', INNER_SESSION_SECRET: 'removed' },
        unsetEnvKeys: ['INNER_SESSION_SECRET'],
        workingDirectory: '/repo/final',
      };
      const prepareLaunch = vi.fn(async () => {
        expect(api.requests.at(0)?.method).toBe('hello');
        return finalLaunch;
      });
      const handle = await adapterFor(api.socketPath).createOrAttachHost({ ...launch, prepareLaunch });
      const specPath = submittedSpecPath(api);
      try {
        expect(handle.attachmentId).toBe(finalLaunch.spawnEnv.HAPPIER_TERMINAL_ATTACHMENT_ID);
        expect(api.terminals.get(handle.terminalId!)?.cwd).toBe(finalLaunch.workingDirectory);
        const spec = JSON.parse(await readFile(specPath, 'utf8'));
        expect(spec).toMatchObject({ command: '/managed/final-claude', env: { HAPPIER_TERMINAL_ATTACHMENT_ID: handle.attachmentId } });
        expect(spec.env).not.toHaveProperty('INNER_SESSION_SECRET');
      } finally {
        await discardSpec(specPath);
      }
    });
  });

  it('preserves a final launch authorization refusal without submitting a terminal', async () => {
    await withHerdrCoreApi(async (api) => {
      const refusal = new Error('Requester lost launch authorization');
      await expect(adapterFor(api.socketPath).createOrAttachHost({
        ...launch, prepareLaunch: async () => { throw refusal; },
      })).rejects.toBe(refusal);
      expect(api.terminals.size).toBe(0);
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
    expect(resolveTerminalHostCreationFailure(absent)).toMatchObject({ creationDisposition: 'not_created', cleanupIncomplete: false });
    await withHerdrCoreApi(async (api) => {
      api.hello.methods = ['hello'];
      const unsupported = await adapterFor(api.socketPath).createOrAttachHost(launch).catch((error: unknown) => error);
      expect(isTerminalHostStartupError(unsupported) && unsupported.reason).toBe('server_version_unsupported');
      expect(api.requests.some((request) => request.method === 'terminal.run')).toBe(false);
    });
  });

  it('refuses a prepared native launch, whose environment only a host that passes one can supply', async () => {
    await withHerdrCoreApi(async (api) => {
      const discard = vi.fn(async () => {});
      const refused = await adapterFor(api.socketPath).createOrAttachHost({
        ...launch,
        preparedLaunch: { argv: ['/runtime', 'runner.cjs', '/tmp/spec.json'], specPath: '/tmp/spec.json', discard },
      }).catch((error: unknown) => error);
      expect(resolveTerminalHostCreationFailure(refused)).toMatchObject({ creationDisposition: 'not_created', cleanupIncomplete: false });
      expect(api.requests.some((request) => request.method === 'terminal.run')).toBe(false);
      expect(discard).not.toHaveBeenCalled();
    });
  });

  it('discards the handoff when the core refuses the terminal and keeps it when the reply is lost', async () => {
    await withHerdrCoreApi(async (api) => {
      api.faults.set('terminal.run', { kind: 'invalid_params' });
      const refused = await adapterFor(api.socketPath).createOrAttachHost(launch).catch((error: unknown) => error);
      expect(resolveTerminalHostCreationFailure(refused)).toMatchObject({ creationDisposition: 'not_created', cleanupIncomplete: false });
      await expect(readFile(submittedSpecPath(api), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      api.requests.length = 0;
      api.faults.set('terminal.run', 'disconnect');
      const lost = await adapterFor(api.socketPath).createOrAttachHost(launch).catch((error: unknown) => error);
      const specPath = submittedSpecPath(api);
      try {
        expect(resolveTerminalHostCreationFailure(lost)).toMatchObject({ creationDisposition: 'created_or_uncertain', cleanupIncomplete: false });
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
        expect(resolveTerminalHostCreationFailure(failed)).toMatchObject({ creationDisposition: 'created_or_uncertain' });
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
        await expect(adapter.validateExistingHostAdmission!(handle)).rejects.toMatchObject({ kind: 'not_found' });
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

  it('does not retarget a recorded handle that lacks an exact Core socket', async () => {
    await withHerdrCoreApi(async (api) => {
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      const { socketPath: _missingSocket, ...incomplete } = recordedHandle(api.socketPath);
      const port = adapterFor(api.socketPath).createControlPort!(incomplete);
      await expect(port.sendLiteralText('must not type into the ambient Core')).resolves.toMatchObject({
        status: 'failed', reason: 'host_unreachable',
      });
      expect(api.typed.get('t1')).toBeUndefined();
    });
  });

  it('reports liveness from the terminal record, treating a finished, removed or reassigned terminal as dead', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const terminal = api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      const handle = recordedHandle(api.socketPath);
      await expect(adapter.validateExistingHostAdmission!(handle)).resolves.toBeUndefined();
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({
        paneAlive: true, panePid: 4242, paneCurrentCommand: 'claude',
      });
      expect(await adapter.captureProcessObservations!(handle)).toEqual([
        { pid: 4242, argv: managedHerdrCoreTerminal('s').argv },
        { pid: 4243, argv: ['claude'] },
      ]);
      Object.assign(terminal, { state: 'finished', exit_code: 3 });
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true, paneExitStatus: 3 });
      api.terminals.delete('t1');
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true });
      // A restarted core can hand the same address to an unrelated terminal.
      api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('another-session') });
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, paneDead: true });
      await expect(adapter.validateExistingHostAdmission!(handle)).rejects.toMatchObject({ kind: 'not_found' });
      await api.stop();
      expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: false, probeInconclusive: true });
    });
  });

  it('submits a prompt with one paste-and-submit request and maps core refusals', async () => {
    await withHerdrCoreApi(async (api) => {
      const adapter = adapterFor(api.socketPath);
      const terminal = api.addTerminal({ address: 't1', ...managedHerdrCoreTerminal('s') });
      const handle = recordedHandle(api.socketPath);
      await expect(adapter.validateExistingHostAdmission!(handle)).resolves.toBeUndefined();
      expect(await adapter.injectUserPrompt(handle, prompt('line one\nline two'))).toMatchObject({ status: 'injected' });
      const sends = api.requests.filter((request) => request.method === 'terminal.send');
      expect(sends).toHaveLength(1);
      expect(sends[0]!.params).toMatchObject({ terminal: 't1', text: 'line one\nline two' });
      expect(api.requests.some((request) => request.method === 'terminal.keys')).toBe(false);

      api.faults.set('terminal.send', { kind: 'blocked' });
      expect(await adapter.injectUserPrompt(handle, prompt('hi'))).toMatchObject({ status: 'deferred', reason: 'permission', recoverable: true });
      api.faults.set('terminal.send', 'timeout');
      expect(await adapter.injectUserPrompt(handle, prompt('hi', { timeoutMs: 60 })))
        .toMatchObject({ status: 'failed', reason: 'timeout', duplicateRisk: 'likely' });
      api.faults.delete('terminal.send');

      terminal.status = { state: 'blocked', kind: 'permission' };
      expect(await adapter.injectUserPrompt(handle, prompt('hi'))).toMatchObject({ status: 'deferred', reason: 'permission' });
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
      const handle = recordedHandle(api.socketPath);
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
          verifyAfterSubmit: ({ promptText, screenText }) => screenText.includes(promptText),
        },
      });
      const handle = recordedHandle(api.socketPath);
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
      const port = adapter.createControlPort!(recordedHandle(api.socketPath))!;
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
      const handle = recordedHandle(api.socketPath);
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
});
