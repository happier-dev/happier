import { describe, expect, it, vi } from 'vitest';
import { createAcpBackend } from '../createAcpBackend';
import { createAcpTestTransportHandler, withAcpTestTargetWorkspace } from '../testkit/subprocessHarness';
import { writeProviderTurnAgent } from '../testkit/providerTurnAgent';
import { withTempDir } from '@/testkit/fs/tempDir';
import { currentWorkspaceSource, runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import type { AgentMessage } from '@/agent/core';
import { createDeferred } from '@/testkit/async/deferred';
import { isPidAlive } from '@/testkit/process/spawn';
import type { AcpBackend } from '../AcpBackend';
import type { AgentAcpProviderTurnSource, AgentAcpProviderTurnSourceHost } from '@happier-dev/plugin-sdk/agents/runtime';
import { decodeKimiWireRecord } from '../../../../../../packages/plugins/kimi/src/agent/acp/wireEvents';



describe('ACP provider continuation source', () => {
  it('preserves foreground text and excludes a journal-owned echo after the exact wire response', async () => {
    await withTempDir('provider-turns-wire-order-', async directory => {
      const catchUpStarted = createDeferred();
      const releaseCatchUp = createDeferred();
      const backend = createAcpBackend({
        agentName: 'fixture', cwd: directory, command: process.execPath,
        args: [writeProviderTurnAgent(directory, { rawContinuationAfterPrompt: true })],
        providerTurnSource: async () => ({
          foregroundUpdatesEndAtPromptResponse: true,
          catchUp: async () => { catchUpStarted.resolve(); await releaseCatchUp.promise; },
          dispose() {},
        }),
        providerTurnLifecycle: {
          registerContinuation: () => false, beginContinuation: () => false,
          releaseToolCalls() {}, dispose() {},
        },
      });
      const output: string[] = [];
      backend.onMessage(event => { if (event.type === 'model-output' && event.textDelta !== undefined) output.push(event.textDelta); });
      try {
        await backend.startSession();
        const prompt = backend.sendPrompt('owned', 'first');
        await catchUpStarted.promise;
        await expect.poll(() => output).toContain('FOREGROUND');
        await backend.requestExtension('test/status', {});
        releaseCatchUp.resolve();
        await prompt;
        await backend.waitForResponseComplete();
        expect(output).toEqual(['FOREGROUND']);
      } finally { releaseCatchUp.resolve(); await backend.dispose(); }
    });
  });

  it.each(['completed', 'filtered'] as const)('settles an authorized continuation with a %s native outcome', async (terminal) => {
    await withTempDir('provider-turns-', async directory => {
      let host: AgentAcpProviderTurnSourceHost | undefined;
      const tasks = new Set<string>();
      const events: AgentMessage[] = [];
      const backend = createAcpBackend({
        agentName: 'fixture', cwd: directory, command: process.execPath, args: [writeProviderTurnAgent(directory)],
        providerTurnSource: async value => { host = value; return { catchUp: async () => {}, dispose() {} }; },
        providerTurnLifecycle: {
          registerContinuation: ({ id }) => { tasks.add(id); return true; },
          beginContinuation: ({ id }) => id !== undefined && tasks.delete(id),
          releaseToolCalls() {},
          dispose() { tasks.clear(); },
        },
      });
      backend.onMessage(event => { events.push(event); });
      try {
        await backend.startSession();
        expect(host, 'source opens before session readiness').toBeDefined();
        await backend.sendPrompt('owned', 'first');
        await backend.waitForResponseComplete();
        expect(host!.registerContinuation({ id: 'task', parentToolCallId: '0:background' })).toBe(true);
        events.length = 0;
        const sink = host!.beginContinuation({ id: 'task', turnId: '1' });
        expect(sink).not.toBeNull();
        await backend.requestExtension('test/late', {});
        expect(events.some(event => event.type === 'model-output' && event.textDelta === 'LATE_FOREGROUND')).toBe(false);
        await sink!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'CONTINUATION' } });
        expect(events.some(event => event.type === 'model-output' && event.textDelta === 'CONTINUATION')).toBe(true);
        const event = decodeKimiWireRecord({ type: 'turn.ended', agentId: 'main', turnId: 1,
          ...(terminal === 'completed' ? { reason: 'completed' } : {
            reason: 'failed', error: { code: 'provider.filtered', message: 'Private provider text' },
          }),
        });
        if (event?.kind !== 'turn-end') throw new Error('Expected a native turn settlement');
        await sink!.finish(event.outcome);
        if (terminal === 'filtered') {
          await expect(backend.waitForResponseComplete()).rejects.toMatchObject({
            message: 'Kimi background turn refused',
            diagnostic: { code: 'provider.filtered', severity: 'error' },
          });
        } else {
          await backend.waitForResponseComplete();
          expect(backend.getLastTurnOutcome()).toMatchObject({ kind: 'completed' });
        }
        expect(host!.beginContinuation({ id: 'task', turnId: '2' })).toBeNull();
      } finally { await backend.dispose(); }
    });
  });
});

it('leaves an open provider continuation to its source when a steer prompt answers with a stop reason', async () => {
  await withTempDir('provider-turns-steer-', async directory => {
    let host: AgentAcpProviderTurnSourceHost | undefined;
    const tasks = new Set<string>();
    const events: AgentMessage[] = [];
    const backend = createAcpBackend({
      agentName: 'fixture', cwd: directory, command: process.execPath, args: [writeProviderTurnAgent(directory)],
      providerTurnSource: async value => { host = value; return { catchUp: async () => {}, dispose() {} }; },
      providerTurnLifecycle: {
        registerContinuation: ({ id }) => { tasks.add(id); return true; },
        beginContinuation: ({ id }) => id !== undefined && tasks.delete(id),
        releaseToolCalls() {},
        dispose() { tasks.clear(); },
      },
    });
    backend.onMessage(event => { events.push(event); });
    try {
      await backend.startSession();
      await backend.sendPrompt('owned', 'first');
      await backend.waitForResponseComplete();
      expect(host!.registerContinuation({ id: 'task', parentToolCallId: '0:background' })).toBe(true);
      const sink = host!.beginContinuation({ id: 'task', turnId: '1' });
      expect(sink).not.toBeNull();
      events.length = 0;
      let settled = false;
      const completion = backend.waitForResponseComplete().finally(() => { settled = true; });
      // The fixture answers every session/prompt with end_turn at once.
      await backend.sendSteerPrompt('owned', 'steer');
      await new Promise(resolve => setTimeout(resolve, 100));
      expect(settled).toBe(false);
      await sink!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'CONTINUATION' } });
      expect(events.some(event => event.type === 'model-output' && event.textDelta === 'CONTINUATION')).toBe(true);
      await sink!.finish({ kind: 'completed' });
      await completion;
      expect(backend.getLastTurnOutcome()).toMatchObject({ kind: 'completed' });
    } finally { await backend.dispose(); }
  });
}, 20_000);

it.each(['hashFile', 'mkdir'] as const)('withdraws an old filesystem write held at %s before a successor can lend authority', async boundary => {
  await withTempDir('provider-fs-lifetime-', async directory => {
    const { promises: fs } = await import('node:fs');
    const { join } = await import('node:path');
    const { vi } = await import('vitest');
    const path = join(directory, 'protected.txt');
    await fs.writeFile(path, 'ORIGINAL');
    let host: AgentAcpProviderTurnSourceHost | undefined;
    let entered!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    // The workspace source is the disk boundary every ACP file write goes through.
    const hold = async (operation: typeof boundary, target: string): Promise<void> => {
      if (held || operation !== boundary || target !== (boundary === 'hashFile' ? path : directory)) return;
      held = true; entered(); await gate;
    };
    const permissions = vi.fn(async () => ({ decision: 'approved' as const }));
    const backend = createAcpBackend({ agentName: 'fixture', cwd: directory, command: process.execPath,
      args: [writeProviderTurnAgent(directory)], permissionHandler: { handleToolCall: permissions },
      providerTurnSource: async value => { host = value; return { catchUp: async () => {}, dispose() {} }; },
      providerTurnLifecycle: { registerContinuation: () => true, beginContinuation: () => true,
        releaseToolCalls() {}, dispose() {} },
    });
    try {
      await withAcpTestTargetWorkspace(directory, () => {
        const source = currentWorkspaceSource();
        const hashFile = source.hashFile;
        if (!hashFile) throw new Error('Target workspace fixture must implement hashFile');
        return runWithWorkspaceSource({
          ...source,
          hashFile: async target => {
            await hold('hashFile', target);
            return await hashFile(target);
          },
          mkdir: async (...args) => {
            await hold('mkdir', args[0]);
            await source.mkdir(...args);
          },
        }, () => backend.startSession());
      });
      await backend.sendPrompt('owned', 'parent');
      await backend.waitForResponseComplete();
      expect(host!.beginContinuation({ id: 'task', turnId: '1' })).not.toBeNull();
      const writing = backend.requestExtension('test/write', { path });
      await reached;
      await backend.cancel('owned');
      expect(host!.beginContinuation({ id: 'successor', turnId: '2' })).not.toBeNull();
      const permissionCount = permissions.mock.calls.length;
      release();
      expect(await writing).toHaveProperty('error');
      expect(permissions).toHaveBeenCalledTimes(permissionCount);
      expect(await fs.readFile(path, 'utf8')).toBe('ORIGINAL');
    } finally { release(); await backend.dispose(); }
  });
});

it('preserves composed source settings and closes the source before accepting a successor', async () => {
  await withTempDir('provider-env-', async directory => {
    vi.stubEnv('SOURCE_UNSET', 'drop');
    let host: AgentAcpProviderTurnSourceHost | undefined;
    const backend = createAcpBackend({ agentName: 'fixture', cwd: directory, command: process.execPath,
      args: [writeProviderTurnAgent(directory)], env: { SOURCE_EXPLICIT: 'first' }, unsetEnv: ['SOURCE_UNSET'],
      providerTurnSource: async value => { host = value; return { catchUp: async () => {}, dispose() {} }; },
      providerTurnLifecycle: { registerContinuation: () => true, beginContinuation: () => true,
        releaseToolCalls() {}, dispose() {} },
    });
    try {
      await backend.startSession();
      expect(host!.env).toMatchObject({ SOURCE_EXPLICIT: 'first' });
      expect(host!.env).not.toHaveProperty('SOURCE_UNSET');
      const old = host!;
      await backend.requestExtension('test/hold-close', {});
      const cancel = backend.cancel('owned');
      await expect.poll(() => old.signal.aborted).toBe(true);
      await expect.poll(async () => (await backend.requestExtension<{ closes: number }>('test/status', {})).closes).toBe(1);
      const successor = backend.sendPrompt('owned', 'during cancellation');
      void successor.catch(() => undefined);
      const joined = backend.cancel('owned');
      try {
        expect(await backend.requestExtension('test/status', {})).toMatchObject({ prompts: 0 });
      } finally {
        await backend.requestExtension('test/release-close', {});
        await Promise.all([cancel, joined]);
      }
      expect(host!.env).toMatchObject({ SOURCE_EXPLICIT: 'first' });
      expect(host!.env).not.toBe(old.env);
      expect(await backend.requestExtension('test/status', {})).toMatchObject({ closes: 1, loads: 1 });
      expect(old.beginContinuation({ id: 'stale', turnId: '1' })).toBeNull();
      await expect(successor).resolves.toMatchObject({ kind: 'submitted_to_transport' });
      await backend.waitForResponseComplete();
    } finally { await backend.dispose(); vi.unstubAllEnvs(); }
  });
});

it('does not admit an old filesystem request when its journal catch-up spans source replacement', async () => {
  await withTempDir('provider-catchup-lifetime-', async directory => {
    const { promises: fs } = await import('node:fs');
    const { join } = await import('node:path');
    const path = join(directory, 'protected.txt');
    await fs.writeFile(path, 'ORIGINAL');
    let host: AgentAcpProviderTurnSourceHost | undefined;
    let hold = false;
    let entered!: () => void;
    let release!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const permissions = vi.fn(async () => ({ decision: 'approved' as const }));
    const backend = createAcpBackend({ agentName: 'fixture', cwd: directory, command: process.execPath,
      args: [writeProviderTurnAgent(directory)], permissionHandler: { handleToolCall: permissions },
      providerTurnSource: async value => { host = value; return { catchUp: async () => {
        if (hold) { hold = false; entered(); await gate; }
      }, dispose() {} }; },
      providerTurnLifecycle: { registerContinuation: () => true, beginContinuation: () => true,
        releaseToolCalls() {}, dispose() {} },
    });
    try {
      await withAcpTestTargetWorkspace(directory, () => backend.startSession());
      expect(host!.beginContinuation({ id: 'task', turnId: '1' })).not.toBeNull();
      hold = true;
      const writing = backend.requestExtension('test/write', { path });
      await reached;
      await backend.cancel('owned');
      expect(host!.beginContinuation({ id: 'next', turnId: '2' })).not.toBeNull();
      release();
      expect(await writing).toHaveProperty('error');
      expect(permissions).not.toHaveBeenCalled();
      expect(await fs.readFile(path, 'utf8')).toBe('ORIGINAL');
    } finally { release(); await backend.dispose(); }
  });
});


async function lifecycleFixture(run: (input: {
  backend: AcpBackend;
  host(): AgentAcpProviderTurnSourceHost;
  setDispose(handler: AgentAcpProviderTurnSource['dispose']): void;
}) => Promise<void>, initTimeoutMs?: number): Promise<void> {
  await withTempDir('provider-lifecycle-', async directory => {
    let currentHost: AgentAcpProviderTurnSourceHost | undefined;
    let dispose: AgentAcpProviderTurnSource['dispose'] = () => {};
    const backend = createAcpBackend({
      agentName: 'fixture', cwd: directory, command: process.execPath, args: [writeProviderTurnAgent(directory)],
      ...(initTimeoutMs === undefined ? {} : { transportHandler: createAcpTestTransportHandler({ initTimeoutMs }) }),
      providerTurnSource: async host => { currentHost = host; return { catchUp: async () => {}, dispose: () => dispose() }; },
      providerTurnLifecycle: { registerContinuation: () => true, beginContinuation: () => true, releaseToolCalls() {}, dispose() {} },
    });
    let pid: number | undefined;
    try {
      await backend.startSession();
      pid = (await backend.requestExtension<{ pid: number }>('test/status', {})).pid;
      await run({ backend, host() { if (!currentHost) throw new Error('Source not open'); return currentHost; },
        setDispose(value) { dispose = value; } });
    } finally {
      try { await backend.dispose(); }
      finally { if (pid && isPidAlive(pid)) process.kill(pid, 'SIGKILL'); }
    }
  });
}

it('closes native work before waiting for a held provider observer', async () => {
  await lifecycleFixture(async ({ backend, host, setDispose }) => {
    const oldHost = host();
    const gate = createDeferred();
    setDispose(() => gate.promise);
    const cancellation = backend.cancel('owned');
    const successor = backend.sendPrompt('owned', 'successor');
    void successor.catch(() => undefined);
    try {
      await expect.poll(async () => (await backend.requestExtension<{ closes: number }>('test/status', {})).closes).toBe(1);
      expect(oldHost.beginContinuation({ id: 'stale', turnId: '1' })).toBeNull();
      expect(await backend.requestExtension('test/status', {})).toMatchObject({ prompts: 0 });
    } finally { gate.resolve(); await cancellation; }
    await expect(successor).resolves.toMatchObject({ kind: 'submitted_to_transport' });
    await backend.waitForResponseComplete();
  });
});

it.each(['hold', 'reject'] as const)('restarts a native close that does not complete (%s)', async close => {
  await lifecycleFixture(async ({ backend }) => {
    const before = await backend.requestExtension<{ pid: number }>('test/status', {});
    await backend.requestExtension(`test/${close}-close`, {});
    const cancellation = backend.cancel('owned');
    let cancelled = false;
    const observedCancellation = cancellation.then(() => { cancelled = true; });
    void observedCancellation.catch(() => undefined);
    try {
      await expect(observedCancellation).resolves.toBeUndefined();
      expect(isPidAlive(before.pid)).toBe(false);
      await backend.sendPrompt('owned', 'successor');
      await backend.waitForResponseComplete();
      expect((await backend.requestExtension<{ pid: number }>('test/status', {})).pid).not.toBe(before.pid);
    } finally {
      if (!cancelled && close === 'hold') await backend.requestExtension('test/release-close', {});
      await cancellation;
    }
  });
}, 10_000);

it.each(['cancel', 'dispose', 'source failure'] as const)('tears down native work when source disposal throws during %s', async operation => {
  await lifecycleFixture(async ({ backend, host, setDispose }) => {
    const before = await backend.requestExtension<{ pid: number }>('test/status', {});
    setDispose(() => { throw new Error('Observer cleanup failed'); });
    if (operation === 'cancel') {
      await backend.cancel('owned');
      expect(await backend.requestExtension('test/status', {})).toMatchObject({ closes: 1, loads: 1 });
      await backend.sendPrompt('owned', 'successor');
      await backend.waitForResponseComplete();
    } else if (operation === 'dispose') {
      await backend.dispose();
      expect(isPidAlive(before.pid)).toBe(false);
    } else {
      host().fail(new Error('Journal unavailable'));
      await expect.poll(() => isPidAlive(before.pid)).toBe(false);
      await backend.loadSession('owned');
      await backend.sendPrompt('owned', 'successor');
      await backend.waitForResponseComplete();
    }
  });
});

it.each(['start', 'load', 'fork', 'extension fork'] as const)('cleans up a failed %s journal initialization and allows retry', async operation => {
  await withTempDir('provider-init-failure-', async directory => {
    let first = true;
    let failedPid = 0;
    const backend = createAcpBackend({
      agentName: 'fixture', cwd: directory, command: process.execPath, args: [writeProviderTurnAgent(directory)],
      providerTurnSource: async () => {
        if (first) {
          first = false;
          failedPid = (await backend.requestExtension<{ pid: number }>('test/status', {})).pid;
          throw new Error('Journal unavailable');
        }
        return { catchUp: async () => {}, dispose() {} };
      },
      providerTurnLifecycle: { registerContinuation: () => true, beginContinuation: () => true, releaseToolCalls() {}, dispose() {} },
    });
    const start = async () => {
      if (operation === 'extension fork') {
        await backend.requestExtension('test/status', {});
        return backend.loadExtensionForkSession({ sourceSessionId: 'parent', childSessionId: 'owned', forkResponse: {} });
      }
      return operation === 'start' ? backend.startSession()
        : operation === 'load' ? backend.loadSession('owned') : backend.forkSession({ sessionId: 'parent' });
    };
    try {
      await expect(start()).rejects.toThrow('Journal unavailable');
      expect(failedPid).toBeGreaterThan(0);
      expect(isPidAlive(failedPid)).toBe(false);
      await start();
      await backend.sendPrompt('owned', 'successor');
      await backend.waitForResponseComplete();
    } finally { await backend.dispose(); }
  });
});


it('bounds a stalled cancellation reload with the existing session startup deadline', async () => {
  await lifecycleFixture(async ({ backend }) => {
    const before = await backend.requestExtension<{ pid: number }>('test/status', {});
    await backend.requestExtension('test/hold-load', {});
    let settled = false;
    const cancellation = backend.cancel('owned').then(() => null, error => error as Error)
      .finally(() => { settled = true; });
    try {
      await expect.poll(() => settled, { timeout: 2_000 }).toBe(true);
      expect(await cancellation).toBeInstanceOf(Error);
      expect(isPidAlive(before.pid)).toBe(false);
      await backend.loadSession('owned');
      await backend.sendPrompt('owned', 'successor');
      await backend.waitForResponseComplete();
    } finally {
      if (!settled) await backend.requestExtension('test/release-load', {});
      await cancellation;
    }
  }, 500);
});
