import { describe, expect, it, vi } from 'vitest';

import { createFakeAcpRuntimeBackend } from '@/testkit/backends/acpRuntimeBackend';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createBasicSessionClientWithOverrides } from '@/testkit/backends/sessionFixtures';
import { createTestAcpRuntime as createAcpRuntime } from '@/testkit/backends/acpRuntime';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createDeferred } from '@/testkit/async/deferred';
import { createTurnAssistantPreviewTracker } from '@/agent/runtime/turnAssistantPreviewTracker';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { SessionTurnMutationV1 } from '@/api/session/mutations/sessionMutationTypes';
import type { AcpTurnOutcome } from '@/agent/acp/backend/turn/_types';
import { AcpPromptSubmissionPhaseError } from '@/agent/acp/AcpBackend';
import {
  ProviderPromptSubmissionRejectedBeforeEffectError,
  resolveProviderPromptFailureDeliveryReason,
} from '@/agent/runtime/providerPromptSubmission';
import { SessionMutationJournalAdmissionBlockedError } from '@/api/session/mutations/createSessionMutationOutbox';

/**
 * Provider-initiated turns (pi extensions such as AFT background bash inject real user
 * prompts into the provider session; the provider then starts a run without a Happier
 * prompt). These turns must open and close a task lifecycle turn so the session shows
 * as working in Happier clients, mirroring the claude session hook lifecycle.
 */
describe('createAcpRuntime (provider-initiated turns)', () => {
  it('reports the completed provider reply after its transcript is published', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const published: string[] = [];
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      promptTurnOwner: 'provider',
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => { published.push(body.type); },
        sendAgentMessageCommitted: async (_provider, body) => {
          if (body.type === 'message') published.push(`committed ${body.message}`);
        },
      }),
      onProviderTurnCompleted: ({ assistantText }: { assistantText: string | null }) => {
        published.push(`ready ${assistantText}`);
      },
    });

    await runtime.startOrLoad({});
    backend.emit({ type: 'status', status: 'idle' });
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'native reply', fullTextScope: 'segment' });
    expect(published).not.toContain('ready native reply');
    backend.emit({ type: 'status', status: 'idle' });
    backend.emit({ type: 'status', status: 'idle' });

    await expect.poll(() => published.filter((item) => item.startsWith('ready '))).toEqual(['ready native reply']);
    expect(published).toContain('committed native reply');
    expect(published).toContain('task_complete');
    const readyAt = published.indexOf('ready native reply');
    expect(readyAt).toBeGreaterThan(published.lastIndexOf('committed native reply'));
    expect(readyAt).toBeGreaterThan(published.indexOf('task_complete'));
  });

  it('reports readiness for the latest native turn when an earlier transcript is still settling', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const firstCommit = createDeferred<void>();
    const firstCommitStarted = createDeferred<void>();
    const ready: Array<string | null> = [];
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      promptTurnOwner: 'provider',
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      session: createBasicSessionClientWithOverrides({
        sendAgentMessageCommitted: async (_provider, body) => {
          if (body.type === 'message' && body.message === 'first reply') {
            firstCommitStarted.resolve();
            await firstCommit.promise;
          }
        },
      }),
      onProviderTurnCompleted: ({ assistantText }) => { ready.push(assistantText); },
    });

    await runtime.startOrLoad({});
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'first reply', fullTextScope: 'segment' });
    backend.emit({ type: 'status', status: 'idle' });
    await firstCommitStarted.promise;
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'second reply', fullTextScope: 'segment' });
    backend.emit({ type: 'status', status: 'idle' });
    firstCommit.resolve();
    await runtime.flushTurn();

    expect(ready).toEqual(['second reply']);
  });

  it.each([
    { output: 'user', beforeStart: false, cancelWhileIdle: false },
    { output: 'user', beforeStart: true, cancelWhileIdle: false },
    { output: 'user', beforeStart: true, cancelWhileIdle: true },
    { output: 'media', beforeStart: false, cancelWhileIdle: false },
  ] as const)('fails visibly when observed $output output cannot enter journal custody (before start: $beforeStart, idle cancel: $cancelWhileIdle)', async ({ output, beforeStart, cancelWhileIdle }) => {
    const backend = createFakeAcpRuntimeBackend();
    const failure = new SessionMutationJournalAdmissionBlockedError(new Error('Journal custody unavailable'));
    const mutations: SessionTurnMutationV1[] = [];
    const published: string[] = [];
    const lifecycle = createSessionTurnLifecycle({ sessionId: 'refused-custody', enqueueSessionTurn: async (mutation) => { mutations.push(mutation); } });
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(), onThinkingChange: () => {}, ensureBackend: async () => backend,
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle: lifecycle,
        sendAgentMessage: (provider, body) => {
          void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
          published.push(body.type);
        },
        sendAgentMessageCommitted: async (_provider, body) => {
          if (output === 'media') throw failure;
          published.push(body.type);
        },
        sendUserTextMessageCommitted: async () => { throw failure; },
      }),
      sessionMedia: { persist: async () => ({ media: [], unavailable: [{
        id: 'failed-custody-media', role: 'output', category: 'generated', mediaKind: 'image',
        code: 'source_not_supported', origin: { source: 'acp-content' },
      }] }) },
    });
    await runtime.startOrLoad({});
    if (cancelWhileIdle) await runtime.cancel();
    if (beforeStart) backend.emit({ type: 'user-message', text: 'provider prompt' });
    backend.emit({ type: 'status', status: 'running' });
    if (output === 'user' && !beforeStart) backend.emit({ type: 'user-message', text: 'provider prompt' });
    if (output === 'user') backend.emit({ type: 'model-output', fullText: 'provider answer', fullTextScope: 'segment' });
    else backend.emit({ type: 'session-media', source: 'acp-content', media: [{
      kind: 'base64', data: 'iVBORw0KGgo=', mimeType: 'image/png',
      origin: { source: 'acp-content', providerEventId: 'failed-custody', contentIndex: 0 },
      dedupeKey: 'acp-content:failed-custody:0',
    }] });
    backend.emit({ type: 'status', status: 'idle' });
    await runtime.flushTurn();
    expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'fail']);
    expect(mutations[0]?.turnId).toBe(mutations[1]?.turnId);
    expect(published).not.toContain('task_complete');
    expect(published).toContain('turn_failed');
    expect(lifecycle.hasActiveTurn()).toBe(false);
  });

  it.each([
    { hostFailure: false, providerEnds: true },
    { hostFailure: true, providerEnds: true },
    { hostFailure: false, providerEnds: false },
  ])('separates a provider run before the completed host caller flushes (host failure: $hostFailure, provider ended: $providerEnds)', async ({ hostFailure, providerEnds }) => {
    const response = createDeferred<AcpTurnOutcome>();
    let waitingForResponse = false;
    const backend = createFakeAcpRuntimeBackend({ waitForResponseComplete: () => {
      waitingForResponse = true;
      return response.promise;
    } });
    const mutations: SessionTurnMutationV1[] = [];
    const published: string[] = [];
    const classified: string[] = [];
    const thinking: boolean[] = [];
    const hooks: string[] = [];
    const failure = new Error('Host response rejected');
    const lifecycle = createSessionTurnLifecycle({ sessionId: 'host-handoff', enqueueSessionTurn: async (mutation) => { mutations.push(mutation); } });
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(), onThinkingChange: (value) => { thinking.push(value); }, ensureBackend: async () => backend,
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle: lifecycle,
        sendAgentMessage: (provider, body) => {
          void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
          published.push(body.type);
        },
        sendAgentMessageCommitted: async (_provider, body) => { published.push(body.type === 'message' ? body.message : body.type); },
        sendUserTextMessageCommitted: async (text) => { published.push(text); },
      }),
      hooks: {
        classifyAssistantTurnFailure: ({ text }) => { classified.push(text); return hostFailure && text === 'host answer' ? failure : null; },
        onBeforeFlushTurn: () => { hooks.push('success'); },
        onTurnFailure: async () => { hooks.push('failure'); },
      },
    });
    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' });
    const hostPrompt = runtime.sendPrompt('host prompt');
    await expect.poll(() => waitingForResponse).toBe(true);
    backend.emit({ type: 'model-output', fullText: 'host answer', fullTextScope: 'segment' });
    // These are decoded synchronously before the host prompt continuation gets a turn.
    const terminalIdle = { type: 'status', status: 'idle', turnFinished: true } as const;
    backend.emit(terminalIdle);
    response.resolve({ kind: 'completed', stopReason: 'end_turn' });
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'user-message', text: 'provider prompt' });
    backend.emit({ type: 'model-output', fullText: 'provider answer', fullTextScope: 'segment' });
    if (providerEnds) backend.emit({ type: 'status', status: 'idle' });
    const hostError = await hostPrompt.then(() => null, (error: unknown) => error);
    if (hostError) await runtime.failTurn(hostError);
    await runtime.flushTurn();
    if (!providerEnds) {
      await expect.poll(() => mutations.map((mutation) => mutation.action)).toEqual(['begin', 'complete', 'begin']);
      expect(thinking.at(-1)).toBe(true);
      expect(lifecycle.hasActiveTurn()).toBe(true);
      backend.emit({ type: 'status', status: 'idle' });
    }
    await runtime.flushTurn();
    expect(mutations.map((mutation) => mutation.action)).toEqual([
      'begin', hostFailure ? 'fail' : 'complete', 'begin', 'complete',
    ]);
    expect(mutations[0]?.turnId).toBe(mutations[1]?.turnId);
    expect(mutations[2]?.turnId).toBe(mutations[3]?.turnId);
    expect(mutations[0]?.turnId).not.toBe(mutations[2]?.turnId);
    expect(classified).toEqual(['host answer']);
    expect(hooks).toEqual([hostFailure ? 'failure' : 'success']);
    expect(published.indexOf('host answer')).toBeLessThan(published.indexOf(hostFailure ? 'turn_failed' : 'task_complete'));
    expect(published.indexOf('provider prompt')).toBeGreaterThan(published.lastIndexOf('task_started'));
    expect(published.indexOf('provider answer')).toBeGreaterThan(published.lastIndexOf('task_started'));
  });

  it.each([
    { hostPrompt: false, rejects: false, beforeIdle: false },
    { hostPrompt: false, rejects: true, beforeIdle: false },
    { hostPrompt: true, rejects: true, beforeIdle: false },
    { hostPrompt: true, rejects: true, beforeIdle: true },
  ])('preserves a provider cancellation outcome (host prompt: $hostPrompt, rejects: $rejects, before idle: $beforeIdle)', async ({ hostPrompt, rejects, beforeIdle }) => {
    const published: string[] = [];
    const mutations: SessionTurnMutationV1[] = [];
    const backend = createFakeAcpRuntimeBackend({
      sendPrompt: async () => {
        if (beforeIdle) throw Object.assign(new Error('Cancelled by user'), { name: 'AbortError' });
      },
      waitForResponseComplete: async () => {
        if (rejects) throw Object.assign(new Error('Cancelled by user'), { name: 'AbortError' });
        return { kind: 'aborted', stopReason: 'cancelled' };
      },
    });
    const lifecycle = createSessionTurnLifecycle({
      sessionId: 'provider-cancel-session',
      enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
    });
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle: lifecycle,
        sendAgentMessage: (provider, body) => {
          void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
          published.push(body.type);
        },
        sendAgentMessageCommitted: async (_provider, body) => {
          published.push(body.type === 'message' ? body.message : body.type);
        },
      }),
      onThinkingChange: () => {}, ensureBackend: async () => backend,
    });
    await runtime.startOrLoad({});
    if (hostPrompt) runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'before provider cancellation', fullTextScope: 'segment' });
    if (beforeIdle) await expect(runtime.sendPrompt('fixture')).rejects.toMatchObject({ name: 'AbortError' });
    else backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await runtime.flushTurn();
    expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'cancel']);
    expect(published.indexOf('before provider cancellation')).toBeLessThan(published.indexOf('turn_cancelled'));
    expect(published).not.toContain('task_complete');
    expect(published).not.toContain('turn_failed');
    expect(lifecycle.hasActiveTurn()).toBe(false);
    await runtime.reset();
  });

  it.each([
    { path: 'prompt', message: 'Connection aborted' },
    { path: 'prompt', message: 'Upstream cancelled the request' },
    { path: 'completion', message: 'Connection aborted' },
    { path: 'completion', message: 'Upstream cancelled the request' },
    { path: 'status', message: 'Connection aborted' },
    { path: 'status', message: 'Upstream cancelled the request' },
  ] as const)('surfaces an ordinary $path failure containing cancellation words: $message', async ({ path, message }) => {
    const failure = new Error(message);
    const published: string[] = [];
    const mutations: SessionTurnMutationV1[] = [];
    const backend = createFakeAcpRuntimeBackend({
      sendPrompt: async () => { if (path === 'prompt') throw failure; },
      waitForResponseComplete: async () => { if (path === 'completion') throw failure; },
    });
    const lifecycle = createSessionTurnLifecycle({
      sessionId: 'provider-failure-session',
      enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
    });
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle: lifecycle,
        sendAgentMessage: (provider, body) => {
          void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
          published.push(body.type);
        },
      }),
      onThinkingChange: () => {}, ensureBackend: async () => backend,
    });
    try {
      await runtime.startOrLoad({});
      if (path === 'prompt') runtime.beginTurn();
      backend.emit({ type: 'status', status: 'running' });
      if (path === 'prompt') {
        await expect(runtime.sendPrompt('fixture')).rejects.toBe(failure);
        await runtime.failTurn(failure);
      } else if (path === 'completion') {
        backend.emit({ type: 'status', status: 'idle', turnFinished: true });
      } else {
        backend.emit({ type: 'status', status: 'error', error: failure });
      }
      await runtime.flushTurn();
      expect(mutations.map(mutation => mutation.action)).toEqual(['begin', 'fail']);
      expect(published).toContain('turn_failed');
      expect(published).not.toContain('turn_cancelled');
      expect(published).not.toContain('task_complete');
      expect(lifecycle.hasActiveTurn()).toBe(false);
    } finally {
      await runtime.reset();
    }
  });

  it('initiates cancellation before pending transcript settlement and retains trailing provider output', async () => {
    const transcriptCommit = createDeferred();
    const abortAcknowledged = createDeferred();
    const response = createDeferred<AcpTurnOutcome>();
    const promptSent = createDeferred<void>();
    const published: string[] = [];
    let cancelStarted = false;
    const backend = createFakeAcpRuntimeBackend({ sendPrompt: async () => { promptSent.resolve(); }, waitForResponseComplete: async () => response.promise, cancel: async () => {
      cancelStarted = true;
      backend.emit({ type: 'model-output', fullText: 'trailing cancel output', fullTextScope: 'segment' });
      response.resolve({ kind: 'completed', stopReason: 'end_turn' });
      await abortAcknowledged.promise;
      backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    } });
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'cancel-session', enqueueSessionTurn: async () => {},
    });
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle,
        sendAgentMessage: (provider, body) => {
          void sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
          published.push(body.type);
        },
        sendAgentMessageCommitted: async (_provider, body) => {
          if (body.type === 'message' && body.message === 'before cancel') await transcriptCommit.promise;
          published.push(body.type === 'message' ? body.message : body.type);
        },
      }),
      onThinkingChange: () => {}, ensureBackend: async () => backend,
    });
    await runtime.startOrLoad({});
    runtime.beginTurn();
    const prompt = runtime.sendPrompt('run');
    await promptSent.promise;
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'before cancel', fullTextScope: 'segment' });
    const cancellation = runtime.cancel();
    try {
      await expect.poll(() => cancelStarted).toBe(true);
    } finally {
      transcriptCommit.resolve();
      abortAcknowledged.resolve();
    }
    await cancellation;
    await prompt;
    await expect.poll(() => published.includes('trailing cancel output')).toBe(true);
    expect(published).toContain('turn_cancelled');
    expect(published.indexOf('trailing cancel output')).toBeLessThan(published.indexOf('turn_cancelled'));
    expect(published).not.toContain('task_complete');
    expect(sessionTurnLifecycle.hasActiveTurn()).toBe(false);
  });

  it('preserves delayed provider media before publishing a status failure marker', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const persist = createDeferred();
    const published: Array<{ body: ACPMessageData; meta?: Record<string, unknown> }> = [];
    const mutations: SessionTurnMutationV1[] = [];
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'failed-media-session', enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
    });
    let persistStarted = false;
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle,
        sendAgentMessage: (provider, body) => {
          void sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
          published.push({ body });
        },
        sendAgentMessageCommitted: async (_provider, body, opts) => { published.push({ body, meta: opts.meta }); },
      }),
      sessionMedia: { persist: async () => {
        persistStarted = true;
        await persist.promise;
        return { media: [], unavailable: [{
          id: 'failed-turn-media', role: 'output', category: 'generated', mediaKind: 'image',
          code: 'source_not_supported', origin: { source: 'acp-content' },
        }] };
      } },
      onThinkingChange: () => {}, ensureBackend: async () => backend,
    });
    await runtime.startOrLoad({});
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'session-media', source: 'acp-content', media: [{
      kind: 'base64', data: 'iVBORw0KGgo=', mimeType: 'image/png',
      origin: { source: 'acp-content', providerEventId: 'failed-media', contentIndex: 0 },
      dedupeKey: 'acp-content:failed-media:0',
    }] });
    await expect.poll(() => persistStarted).toBe(true);
    backend.emit({ type: 'status', status: 'error', detail: 'Provider failed' });
    await expect.poll(() => mutations.map((mutation) => mutation.action)).toEqual(['begin', 'fail']);
    expect(mutations[0]?.turnId).toBe(mutations[1]?.turnId);
    expect(published.some((row) => row.body.type === 'turn_failed')).toBe(false);
    persist.resolve();
    await expect.poll(() => published.some((row) => row.body.type === 'turn_failed')).toBe(true);
    const mediaIndex = published.findIndex((row) => JSON.stringify(row.meta ?? {}).includes('failed-turn-media'));
    expect(mediaIndex).toBeGreaterThan(-1);
    expect(mediaIndex).toBeLessThan(published.findIndex((row) => row.body.type === 'turn_failed'));
  });

  it('settles a retained transcript retry before publishing the next task start', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const retry = createDeferred();
    const published: string[] = [];
    let allowRetry = false;
    let retryStarted = false;
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => { published.push(body.type); },
        sendAgentMessageCommitted: async (_provider, body) => {
          if (body.type === 'message' && body.message === 'retained answer') {
            if (!allowRetry) throw new Error('Transcript transport unavailable');
            retryStarted = true;
            await retry.promise;
          }
          published.push(body.type === 'message' ? body.message : body.type);
        },
      }),
      onThinkingChange: () => {}, ensureBackend: async () => backend,
    });
    await runtime.startOrLoad({});
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'retained answer', fullTextScope: 'segment' });
    backend.emit({ type: 'status', status: 'idle' });
    await expect.poll(() => published.includes('turn_failed')).toBe(true);
    expect(published).not.toContain('task_complete');
    allowRetry = true;
    backend.emit({ type: 'status', status: 'running' });
    await expect.poll(() => retryStarted).toBe(true);
    backend.emit({ type: 'model-output', fullText: 'next answer', fullTextScope: 'segment' });
    backend.emit({ type: 'status', status: 'idle' });
    try {
      expect(published.filter((entry) => entry === 'task_started')).toHaveLength(1);
    } finally {
      retry.resolve();
    }
    await expect.poll(() => published.filter((entry) => entry === 'task_complete').length).toBe(1);
    const secondStart = published.indexOf('task_started', published.indexOf('task_started') + 1);
    expect(published.indexOf('retained answer')).toBeLessThan(secondStart);
    expect(published.indexOf('next answer')).toBeGreaterThan(secondStart);
  });

  it.each(['idle', 'cancel', 'error'] as const)(
    'commits a provider-observed prompt before settling through %s',
    async (terminal) => {
      const backend = createFakeAcpRuntimeBackend();
      const userCommit = createDeferred();
      const published: string[] = [];
      const sessionTurnLifecycle = createSessionTurnLifecycle({
        sessionId: 'provider-user-session', enqueueSessionTurn: async () => {},
      });
      const runtime = createAcpRuntime({
        provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
        mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
        session: createBasicSessionClientWithOverrides({
          sessionTurnLifecycle,
          sendAgentMessage: (provider, body) => {
            const observed = sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body });
            void observed.pendingWrite;
            published.push(body.type);
          },
          sendUserTextMessageCommitted: async () => {
            await userCommit.promise;
            published.push('user');
          },
        }),
        onThinkingChange: () => {}, ensureBackend: async () => backend,
      });
      await runtime.startOrLoad({});
      backend.emit({ type: 'status', status: 'running' });
      backend.emit({ type: 'user-message', text: 'provider prompt' });
      const settlement = terminal === 'cancel' ? runtime.cancel() : undefined;
      if (terminal !== 'cancel') backend.emit(terminal === 'error'
        ? { type: 'status', status: 'error', detail: 'Provider failed' }
        : { type: 'status', status: 'idle' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      try {
        expect(sessionTurnLifecycle.hasActiveTurn()).toBe(true);
      } finally {
        userCommit.resolve();
      }
      await settlement;
      await expect.poll(() => sessionTurnLifecycle.hasActiveTurn()).toBe(false);
      const marker = terminal === 'error' ? 'turn_failed' : terminal === 'cancel' ? 'turn_cancelled' : 'task_complete';
      expect(published.indexOf(marker)).toBeGreaterThan(published.indexOf('user'));
    },
  );

  it('preserves a provider turn that starts while a host turn is flushing', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const commit = createDeferred();
    const sent: ACPMessageData[] = [];
    const committedRows = new Map<string, ACPMessageData>();
    const thinking: boolean[] = [];
    let commitStarted = false;
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => { sent.push(body); },
        sendAgentMessageCommitted: async (_provider, body, opts) => {
          if (body.type === 'message' && body.message === 'host answer') {
            commitStarted = true;
            await commit.promise;
          }
          sent.push(body);
          committedRows.set(opts.localId, body);
        },
      }),
      onThinkingChange: (value) => { thinking.push(value); },
      ensureBackend: async () => backend,
    });
    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'host answer', fullTextScope: 'segment' });
    const hostFlush = runtime.flushTurn();
    await expect.poll(() => commitStarted).toBe(true);
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'provider answer', fullTextScope: 'segment' });
    commit.resolve();
    await hostFlush;
    expect(thinking.at(-1)).toBe(true);
    backend.emit({ type: 'status', status: 'idle' });
    await expect.poll(() => sent.filter((row) => row.type === 'task_complete').length).toBe(2);
    expect(sent.filter((row) => row.type === 'task_started')).toHaveLength(2);
    expect([...committedRows.values()].filter((row) => row.type === 'message').map((row) => row.message)).toEqual(['host answer', 'provider answer']);
    expect(thinking.at(-1)).toBe(false);
  });

  it('settles pending provider media before completing and starting the next turn', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const persist = createDeferred();
    const sent: Array<{ body: ACPMessageData; meta?: Record<string, unknown> }> = [];
    let persistStarted = false;
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', messageBuffer: new MessageBuffer(),
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => { sent.push({ body }); },
        sendAgentMessageCommitted: async (_provider, body, opts) => { sent.push({ body, meta: opts.meta }); },
      }),
      sessionMedia: { persist: async () => {
        persistStarted = true;
        await persist.promise;
        return { media: [], unavailable: [{
          id: 'media-unavailable', role: 'output', category: 'generated', mediaKind: 'image',
          code: 'source_not_supported', origin: { source: 'acp-content' },
        }] };
      } },
      onThinkingChange: () => {}, ensureBackend: async () => backend,
    });
    await runtime.startOrLoad({});
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'session-media', source: 'acp-content', media: [{
      kind: 'base64', data: 'iVBORw0KGgo=', mimeType: 'image/png',
      origin: { source: 'acp-content', providerEventId: 'event-1', contentIndex: 0 },
      dedupeKey: 'acp-content:event-1:0',
    }] });
    await expect.poll(() => persistStarted).toBe(true);
    backend.emit({ type: 'status', status: 'idle' });
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'status', status: 'idle' });
    persist.resolve();
    await expect.poll(() => sent.filter((row) => row.body.type === 'task_complete').length).toBe(2);
    expect(sent.filter((row) => row.meta).map((row) => row.meta)).toEqual([
      expect.objectContaining({ happier: expect.objectContaining({ payload: expect.objectContaining({
        unavailable: [expect.objectContaining({ id: 'media-unavailable' })],
      }) }) }),
    ]);
  });

  it.each(['idle', 'flush', 'cancel', 'error', 'failure'] as const)(
    'settles a second provider turn through %s while the first transcript commit is pending',
    async (terminal) => {
      const backend = createFakeAcpRuntimeBackend();
      const transcriptCommit = createDeferred();
      const sent: ACPMessageData[] = [];
      const mutations: SessionTurnMutationV1[] = [];
      const lifecycleWrites: Promise<void>[] = [];
      const publications: string[] = [];
      const thinking: boolean[] = [];
      const tracker = createTurnAssistantPreviewTracker();
      let commitStarted = false;
      const sessionTurnLifecycle = createSessionTurnLifecycle({
        sessionId: 'provider-session',
        enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
      });
      const session = createBasicSessionClientWithOverrides({
        sessionTurnLifecycle,
        sendAgentMessage: (provider, body) => {
          const observed = sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body });
          sent.push(observed.body);
          publications.push(body.type);
          if (observed.pendingWrite) lifecycleWrites.push(observed.pendingWrite);
        },
        sendAgentMessageCommitted: async (_provider, body) => {
          if (body.type === 'message' && body.message === 'answer one') {
            commitStarted = true;
            await transcriptCommit.promise;
          }
          sent.push(body);
          publications.push(body.type === 'message' ? body.message : body.type);
        },
        sendUserTextMessageCommitted: async (text) => { publications.push(text); },
      });
      const runtime = createAcpRuntime({
        provider: 'pi', directory: '/tmp', session, messageBuffer: new MessageBuffer(),
        turnAssistantPreviewTracker: tracker,
        mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
        onThinkingChange: (value) => { thinking.push(value); },
        ensureBackend: async () => backend,
      });
      await runtime.startOrLoad({});
      backend.emit({ type: 'status', status: 'running' });
      backend.emit({ type: 'model-output', fullText: 'answer one', fullTextScope: 'segment' });
      backend.emit({ type: 'status', status: 'idle' });
      await expect.poll(() => commitStarted).toBe(true);

      backend.emit({ type: 'status', status: 'running' });
      expect(thinking.at(-1)).toBe(true);
      backend.emit({ type: 'model-output', fullText: 'answer two', fullTextScope: 'segment' });
      backend.emit({ type: 'tool-call', toolName: 'read', args: {}, callId: 'second-tool' });
      backend.emit({ type: 'tool-result', toolName: 'read', result: 'done', callId: 'second-tool' });
      backend.emit({ type: 'user-message', text: 'provider prompt two' });
      let settlement: Promise<void | Awaited<ReturnType<typeof runtime.flushTurn>>> | undefined;
      if (terminal === 'flush') {
        runtime.beginTurn();
        backend.emit({ type: 'status', status: 'idle' });
        expect(thinking.at(-1)).toBe(true);
        settlement = runtime.flushTurn();
      } else if (terminal === 'cancel') {
        settlement = runtime.cancel();
      } else if (terminal === 'failure') {
        runtime.beginTurn();
        settlement = runtime.failTurn(new Error('Prompt failed')).then(async () => { await runtime.flushTurn(); });
      } else {
        backend.emit(terminal === 'error'
          ? { type: 'status', status: 'error', detail: 'Provider failed' }
          : { type: 'status', status: 'idle' });
      }
      transcriptCommit.resolve();
      await settlement;
      await expect.poll(() => mutations.filter((mutation) => mutation.action !== 'begin').length).toBe(2);
      await Promise.all(lifecycleWrites);

      expect(mutations.map((mutation) => mutation.action)).toEqual([
        'begin', 'complete', 'begin', terminal === 'cancel' ? 'cancel' : terminal === 'error' || terminal === 'failure' ? 'fail' : 'complete',
      ]);
      expect(mutations[0]?.turnId).not.toBe(mutations[2]?.turnId);
      expect(mutations[0]?.turnId).toBe(mutations[1]?.turnId);
      expect(mutations[2]?.turnId).toBe(mutations[3]?.turnId);
      const secondStart = publications.indexOf('task_started', publications.indexOf('task_started') + 1);
      expect(publications.indexOf('answer two')).toBeGreaterThan(secondStart);
      expect(publications.indexOf('tool-call')).toBeGreaterThan(secondStart);
      expect(publications.indexOf('tool-result')).toBeGreaterThan(secondStart);
      expect(publications.indexOf('provider prompt two')).toBeGreaterThan(secondStart);
      expect(sessionTurnLifecycle.hasActiveTurn()).toBe(false);
      expect(runtime.isTurnInFlight()).toBe(false);
      expect(thinking.at(-1)).toBe(false);
      await runtime.flushTurn();
      expect(tracker.getPreview()).toBeNull();
    },
  );

  function findTaskMarker<T extends ACPMessageData['type']>(
    sent: ACPMessageData[],
    type: T,
  ): Extract<ACPMessageData, { type: T }> | undefined {
    return sent.find((message): message is Extract<ACPMessageData, { type: T }> => message.type === type);
  }

  it.each([false, true])('opens a task turn when the provider reports running without a Happier turn in flight (idle cancel: %s)', async (cancelWhileIdle) => {
    const backend = createFakeAcpRuntimeBackend();
    const sent: ACPMessageData[] = [];
    const keepAliveCalls: Array<[boolean, string]> = [];
    const thinkingStates: boolean[] = [];
    const mutations: SessionTurnMutationV1[] = [];
    const lifecycle = createSessionTurnLifecycle({ sessionId: 'native-running', enqueueSessionTurn: async (mutation) => { mutations.push(mutation); } });

    const session = createBasicSessionClientWithOverrides({
      sessionTurnLifecycle: lifecycle,
      sendAgentMessage: (provider, body) => {
        void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
        sent.push(body);
      },
      keepAlive: (thinking, mode) => {
        keepAliveCalls.push([thinking, mode]);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: (thinking) => {
        thinkingStates.push(thinking);
      },
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    if (cancelWhileIdle) await runtime.cancel();

    backend.emit({ type: 'status', status: 'running' });

    const taskStarted = findTaskMarker(sent, 'task_started');
    expect(taskStarted).toBeTruthy();
    expect(taskStarted?.id).toEqual(expect.any(String));
    expect(keepAliveCalls).toContainEqual([true, 'remote']);
    expect(thinkingStates).toContain(true);
    backend.emit({ type: 'status', status: 'idle' });
    await runtime.flushTurn();
    expect(mutations.map((mutation) => mutation.action)).toEqual(['begin', 'complete']);
    expect(mutations[0]?.turnId).toBe(mutations[1]?.turnId);
    expect(lifecycle.hasActiveTurn()).toBe(false);
  });

  it('completes the provider-initiated task turn when the provider reports idle', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const sent: ACPMessageData[] = [];
    const keepAliveCalls: Array<[boolean, string]> = [];

    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
      keepAlive: (thinking, mode) => {
        keepAliveCalls.push([thinking, mode]);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'status', status: 'idle' });

    for (let attempt = 0; attempt < 50 && !findTaskMarker(sent, 'task_complete'); attempt += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const taskStarted = findTaskMarker(sent, 'task_started');
    const taskComplete = findTaskMarker(sent, 'task_complete');
    expect(taskStarted).toBeTruthy();
    expect(taskComplete).toBeTruthy();
    expect(taskComplete?.id).toBe(taskStarted?.id);
    expect(keepAliveCalls).toContainEqual([false, 'remote']);
  });

  it('does not open a provider-initiated turn while a Happier turn is in flight', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const sent: ACPMessageData[] = [];

    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' });
    await runtime.flushTurn();

    expect(sent.filter((message) => message?.type === 'task_started')).toHaveLength(1);
    expect(findTaskMarker(sent, 'task_complete')).toBeTruthy();
  });

  it('adopts the open provider-initiated turn when a Happier prompt turn begins', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const sent: ACPMessageData[] = [];

    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    // Extension triggers a run while the session is idle...
    backend.emit({ type: 'status', status: 'running' });
    // ...and the user steers it with a Happier prompt before it finishes.
    runtime.beginTurn();
    await runtime.flushTurn();

    const providerTurnId = findTaskMarker(sent, 'task_started')?.id;
    expect(providerTurnId).toEqual(expect.any(String));
    expect(sent.filter((message) => message?.type === 'task_started')).toHaveLength(1);
    const taskComplete = findTaskMarker(sent, 'task_complete');
    expect(taskComplete).toBeTruthy();
    expect(taskComplete?.id).toBe(providerTurnId);
  });

  it('cancels an open provider-initiated turn when the session runtime is cancelled', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const sent: ACPMessageData[] = [];

    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'status', status: 'running' });
    await runtime.cancel();

    const providerTurnId = findTaskMarker(sent, 'task_started')?.id;
    const turnCancelled = sent.find(
      (message) => message?.type === 'turn_cancelled' || message?.type === 'turn_aborted',
    );
    expect(turnCancelled).toBeTruthy();
    expect(turnCancelled?.id).toBe(providerTurnId);
  });

  it('marks a provider-initiated turn cancelled, not completed, when idle races the cancel', async () => {
    // Pi's abort acknowledgement waits for provider idle, so the trailing agent_end can
    // arrive while cancel() is still awaiting the backend. The turn must end cancelled.
    const backend = createFakeAcpRuntimeBackend({
      cancel: async () => {
        backend.emit({ type: 'status', status: 'idle' });
      },
    });
    const sent: ACPMessageData[] = [];

    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'status', status: 'running' });
    await runtime.cancel();

    const providerTurnId = findTaskMarker(sent, 'task_started')?.id;
    expect(sent.some((message) => message?.type === 'task_complete')).toBe(false);
    const turnCancelled = sent.find((message) => message?.type === 'turn_cancelled');
    expect(turnCancelled).toBeTruthy();
    expect(turnCancelled?.id).toBe(providerTurnId);
  });

  it('flushes the final assistant text before completing a provider-initiated turn', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const orderedRows: ACPMessageData[] = [];

    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        orderedRows.push(body);
      },
      sendAgentMessageCommitted: async (_provider, body) => {
        orderedRows.push(body);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'final answer', fullTextScope: 'segment' });
    backend.emit({ type: 'status', status: 'idle' });

    // The task_complete marker must land only after the flushed assistant row is durable.
    for (let attempt = 0; attempt < 50 && !orderedRows.some((message) => message?.type === 'task_complete'); attempt += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const taskCompleteIndex = orderedRows.findIndex((message) => message?.type === 'task_complete');
    const assistantRowIndex = orderedRows.findIndex(
      (message) => message?.type === 'message' && message?.message === 'final answer',
    );
    expect(assistantRowIndex).toBeGreaterThan(-1);
    expect(taskCompleteIndex).toBeGreaterThan(assistantRowIndex);
  });

  it('never lets the next provider turn open before the previous completion marker', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const sent: ACPMessageData[] = [];
    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'answer one', fullTextScope: 'segment' });
    backend.emit({ type: 'status', status: 'idle' });
    // The provider immediately starts its next run while the previous close is still
    // flushing; the new task_started must queue behind the pending task_complete.
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'answer two', fullTextScope: 'segment' });
    backend.emit({ type: 'status', status: 'idle' });

    for (let attempt = 0; attempt < 50 && sent.filter((message) => message?.type === 'task_complete').length < 2; attempt += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const firstTaskComplete = sent.findIndex((message) => message?.type === 'task_complete');
    const secondTaskStart = sent
      .map((message, index) => ({ message, index }))
      .filter((entry) => entry.message?.type === 'task_started')
      .at(1);
    expect(firstTaskComplete).toBeGreaterThan(-1);
    expect(secondTaskStart?.index).toBeGreaterThan(firstTaskComplete);
  });

  it('commits provider-observed user prompts to the transcript as user rows', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const committedUserMessages: Array<{ text: string; opts: { localId: string; meta?: Record<string, unknown> } }> = [];
    const sent: ACPMessageData[] = [];

    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
      sendUserTextMessageCommitted: async (text, opts) => {
        committedUserMessages.push({ text, opts });
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'user-message', text: '<system-reminder>[BACKGROUND BASH COMPLETED]</system-reminder>' });

    expect(committedUserMessages).toHaveLength(1);
    expect(committedUserMessages[0]!.text).toBe('<system-reminder>[BACKGROUND BASH COMPLETED]</system-reminder>');
    expect(committedUserMessages[0]!.opts.localId).toEqual(expect.stringMatching(/^provider-user-prompt:/));
    // Identical prompt text observed in two separate events commits two distinct rows:
    // the identity is per-occurrence, not text-derived, so legitimate repeats (e.g. two
    // "continue" injections) do not collapse into one transcript row.
    backend.emit({ type: 'user-message', text: '<system-reminder>[BACKGROUND BASH COMPLETED]</system-reminder>' });
    await expect.poll(() => committedUserMessages.length).toBe(2);
    expect(committedUserMessages[1]!.opts.localId).not.toBe(committedUserMessages[0]!.opts.localId);
    // Provider-observed user prompts are transcript rows, not ACP-forwarded agent messages.
    expect(sent.some((message) => message.type === 'message' && message.message.includes('BACKGROUND BASH'))).toBe(false);
  });

  it('records the host input a provider attributed an observed prompt to, only when the provider reports it', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const committed: Array<{ localId: string; meta?: Record<string, unknown> }> = [];
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendUserTextMessageCommitted: async (_text, opts) => { committed.push(opts); },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });
    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'user-message', text: 'handed off', handoffLocalId: 'pending-local-1' });
    backend.emit({ type: 'user-message', text: 'typed in the terminal', handoffLocalId: null });
    backend.emit({ type: 'user-message', text: 'not reported' });
    await expect.poll(() => committed.length).toBe(3);

    expect(committed.map((opts) => opts.meta)).toEqual([
      { providerObservedUserPrompt: true, provider: 'pi', providerObservedUserPromptHandoff: { v: 1, localId: 'pending-local-1' } },
      { providerObservedUserPrompt: true, provider: 'pi', providerObservedUserPromptHandoff: { v: 1, localId: null } },
      { providerObservedUserPrompt: true, provider: 'pi' },
    ]);
    // The observed row keeps its own occurrence identity; the attribution lives in meta only.
    for (const opts of committed) expect(opts.localId).toEqual(expect.stringMatching(/^provider-user-prompt:/));
  });
});

describe('createAcpRuntime (host input localId on prompt submission)', () => {
  function startRuntime(backend: ReturnType<typeof createFakeAcpRuntimeBackend>) {
    return createAcpRuntime({
      provider: 'test-provider',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });
  }

  it('passes the dispatch localId to a backend that accepts host input', async () => {
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'terminal_handoff' as const }));
    const backend = { ...createFakeAcpRuntimeBackend(), sendPromptWithEvidence };
    const runtime = startRuntime(backend);
    await runtime.startOrLoad({ resumeId: null });
    const onProviderPromptHandedOff = vi.fn();

    await runtime.sendPromptWithMeta({ text: 'hi', localId: 'pending-local-1', meta: { source: 'cli' }, onProviderPromptHandedOff });
    await runtime.sendPromptWithMeta({ text: 'no localId' });

    expect(sendPromptWithEvidence.mock.calls).toEqual([
      ['sess_main', 'hi', { hostInputLocalId: 'pending-local-1' }],
      ['sess_main', 'no localId'],
    ]);
    expect(onProviderPromptHandedOff).toHaveBeenCalledOnce();
  });

  it('keeps structured payload metadata separate from host input attribution', async () => {
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    const sendPromptPayloadWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    const evidenceOnly = { ...createFakeAcpRuntimeBackend(), sendPromptWithEvidence };
    const payload = { ...createFakeAcpRuntimeBackend(), sendPromptWithEvidence, sendPromptPayloadWithEvidence };

    const first = startRuntime(evidenceOnly);
    await first.startOrLoad({ resumeId: null });
    await first.sendPromptWithMeta({ text: 'hi', localId: 'pending-local-1' });
    const second = startRuntime(payload);
    await second.startOrLoad({ resumeId: null });
    await second.sendPromptWithMeta({ text: 'with meta', localId: 'pending-local-2', meta: { source: 'cli' } });

    expect(sendPromptWithEvidence.mock.calls).toEqual([['sess_main', 'hi', { hostInputLocalId: 'pending-local-1' }]]);
    expect(sendPromptPayloadWithEvidence.mock.calls).toEqual([['sess_main', { text: 'with meta', meta: { source: 'cli' } }]]);
  });
});

describe('createAcpRuntime (in-flight steer during provider-initiated turns)', () => {
  it('exposes isTurnInFlight, publishes steer availability, and runs the pending pump while a provider turn is active', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const agentStates: Array<Record<string, unknown>> = [];
    const pumpCalls: Array<() => boolean> = [];
    let shouldContinueDuringTurn = false;
    let shouldContinueAfterTurn = true;
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      pendingQueue: {
        drainDuringTurn: true,
        inputConsumer: {
          pumpPendingWhileActive: async (opts: { shouldContinue: () => boolean }) => {
            pumpCalls.push(opts.shouldContinue);
            shouldContinueDuringTurn = opts.shouldContinue();
          },
        } as any,
      },
      session: {
        ...createBasicSessionClientWithOverrides({}),
        updateAgentState: (updater: (state: any) => any) => {
          agentStates.push(updater({}));
        },
      } as any,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    expect(runtime.isTurnInFlight()).toBe(false);

    backend.emit({ type: 'status', status: 'running' });
    expect(runtime.isTurnInFlight()).toBe(true);
    expect(agentStates.at(-1)?.capabilities).toMatchObject({
      inFlightSteerAvailable: true,
      inFlightSteerUnavailableReason: null,
    });
    expect(pumpCalls).toHaveLength(1);
    expect(shouldContinueDuringTurn).toBe(true);

    backend.emit({ type: 'status', status: 'idle' });
    await expect.poll(() => runtime.isTurnInFlight()).toBe(false);
    shouldContinueAfterTurn = pumpCalls[0]!();
    expect(shouldContinueAfterTurn).toBe(false);
    expect(agentStates.at(-1)?.capabilities).toMatchObject({
      inFlightSteerAvailable: false,
      inFlightSteerUnavailableReason: 'unsafe_window',
    });
  });

  it('routes completion notifications through sendSteerPromptWithEvidence on a real AcpBackend provider continuation', async () => {
    const { createAcpBackend } = await import('@/agent/acp/createAcpBackend');
    const { writeAcpTestAgentScript } = await import('@/agent/acp/testkit/subprocessHarness');
    const { withTempDir } = await import('@/testkit/fs/tempDir');
    type SourceHost = Parameters<NonNullable<Parameters<typeof createAcpBackend>[0]['providerTurnSource']>>[0];

    await withTempDir('acp-rt-provider-steer-', async (dir) => {
      const script = writeAcpTestAgentScript({
        dir,
        fileName: 'steer-agent.cjs',
        source: `
          let buf = '';
          const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
          process.stdin.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            const lines = buf.split('\\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              if (!line.trim()) continue;
              const msg = JSON.parse(line);
              if (msg.method === 'initialize') {
                send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } });
              } else if (msg.method === 'session/new') {
                send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-real' } });
              } else if (msg.method === 'session/prompt') {
                const text = (msg.params.prompt || []).map((b) => b.text || '').join('');
                send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-real', update: {
                  sessionUpdate: 'tool_call', toolCallId: 'bg-1', title: 'Bash', kind: 'execute', status: 'in_progress', rawInput: { command: 'fixture' },
                } } });
                send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-real', update: {
                  sessionUpdate: 'tool_call_update', toolCallId: 'bg-1', status: 'completed', rawOutput: 'started',
                } } });
                send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-real', update: {
                  sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACK:' + text },
                } } });
                send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
              } else if (msg.id !== undefined) {
                send({ jsonrpc: '2.0', id: msg.id, result: {} });
              }
            }
          });
        `,
      });
      let sourceHost!: SourceHost;
      const messages: string[] = [];
      const backend = createAcpBackend({
        agentName: 'agy',
        cwd: dir,
        command: process.execPath,
        args: [script],
        permissionHandler: createApprovedPermissionHandler(),
        providerTurnSource: async (host) => {
          sourceHost = host;
          return { catchUp: async () => {}, dispose: () => {} };
        },
      });
      const runtime = createAcpRuntime({
        provider: 'agy',
        directory: dir,
        inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
        session: createBasicSessionClientWithOverrides({
          sendAgentMessageCommitted: async (_provider, body) => {
            if (body.type === 'message' && typeof body.message === 'string') messages.push(body.message);
          },
        }),
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: createApprovedPermissionHandler(),
        onThinkingChange: () => {},
        ensureBackend: async () => backend as any,
      });

      try {
        const sessionId = await runtime.startOrLoad({ resumeId: null });
        runtime.beginTurn();
        await runtime.sendPrompt('seed');
        await runtime.flushTurn();

        expect(sourceHost.registerContinuation({ id: 'bg', parentToolCallId: 'bg-1' })).toBe(true);
        const sink = sourceHost.beginContinuation({ id: 'bg', turnId: 'cont-1' });
        expect(sink).not.toBeNull();
        expect(runtime.isTurnInFlight()).toBe(true);

        const accepted = vi.fn();
        await runtime.steerPrompt('<happier_execution_run_notification>done</happier_execution_run_notification>', {
          localId: 'notif-1',
          onProviderPromptAccepted: accepted,
        });
        await sink!.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'CONT_TAIL' } });
        await sink!.finish({ kind: 'completed', stopReason: 'end_turn' });
        await expect.poll(() => runtime.isTurnInFlight()).toBe(false);
        await expect.poll(() => accepted.mock.calls.length).toBe(1);
        expect(sessionId).toBe('sess-real');
        expect(messages.join('\n')).toContain('CONT_TAIL');
      } finally {
        await runtime.reset();
      }
    });
  });

  it('steers an adopted provider turn in sendPromptWithMeta when steering is enabled without colliding', async () => {
    const completion = createDeferred<AcpTurnOutcome>();
    const sendPromptWithEvidence = vi.fn(async () => {
      throw new Error('Previous ACP prompt RPC is still settling');
    });
    const sendSteerPromptWithEvidence = vi.fn(async () => ({
      kind: 'accepted_without_exact_final_response' as const,
    }));
    let providerTurnActive = false;
    const base = createFakeAcpRuntimeBackend();
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      waitForResponseComplete: () => completion.promise,
      sendPromptWithEvidence,
      sendSteerPromptWithEvidence,
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    const accepted = vi.fn();
    let sendDone = false;
    const sendPromise = runtime.sendPromptWithMeta({
      text: 'notification',
      localId: 'local-steer-1',
      meta: { source: 'execution_run' },
      onProviderPromptAccepted: accepted,
    }).finally(() => { sendDone = true; });

    await expect.poll(() => sendSteerPromptWithEvidence.mock.calls.length).toBe(1);
    expect(sendSteerPromptWithEvidence).toHaveBeenCalledWith('sess_main', 'notification', {
      localId: 'local-steer-1',
      metadata: { source: 'execution_run' },
    });
    expect(sendPromptWithEvidence).not.toHaveBeenCalled();
    expect(accepted).toHaveBeenCalledOnce();
    expect(sendDone).toBe(false);

    providerTurnActive = false;
    completion.resolve({ kind: 'completed', stopReason: 'end_turn' });
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await sendPromise;
    await runtime.flushTurn();
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it('waits for an active provider turn to settle before sending when steering is disabled', async () => {
    const completion = createDeferred<AcpTurnOutcome>();
    let providerTurnActive = false;
    const events: string[] = [];
    const base = createFakeAcpRuntimeBackend();
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      waitForResponseComplete: async () => {
        if (providerTurnActive) return await completion.promise;
        return { kind: 'completed' as const, stopReason: 'end_turn' as const };
      },
      sendPromptWithEvidence: vi.fn(async () => {
        events.push(`send:${providerTurnActive}`);
        return { kind: 'accepted_without_exact_final_response' as const };
      }),
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: false },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    const sendPromise = runtime.sendPromptWithMeta({ text: 'after provider turn' });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(backend.sendPromptWithEvidence).not.toHaveBeenCalled();

    providerTurnActive = false;
    completion.resolve({ kind: 'completed', stopReason: 'end_turn' });
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await sendPromise;
    await runtime.flushTurn();
    expect(events).toEqual(['send:false']);
  });

  it('rebinds a fresh host turn when an adopted provider turn finishes before sendPromptWithMeta runs', async () => {
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    const base = createFakeAcpRuntimeBackend();
    const backend = {
      ...base,
      hasActiveProviderTurn: () => false,
      sendPromptWithEvidence,
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await expect.poll(() => runtime.isTurnInFlight()).toBe(false);

    await runtime.sendPromptWithMeta({ text: 'fresh turn prompt' });
    expect(sendPromptWithEvidence).toHaveBeenCalledWith('sess_main', 'fresh turn prompt');
    await runtime.flushTurn();
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it('releases host ownership in flushTurn without closing a still-active adopted provider turn, then notifies once on final completion', async () => {
    let providerTurnActive = false;
    const base = createFakeAcpRuntimeBackend();
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
    };
    const completedReady: Array<string | null> = [];
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      onProviderTurnCompleted: ({ assistantText }) => {
        completedReady.push(assistantText);
      },
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'partial in-flight output', fullTextScope: 'segment' });
    runtime.beginTurn();
    await expect(runtime.flushTurn()).resolves.toEqual({
      assistantText: null,
      releasedToProviderTurn: true,
    });

    expect(runtime.isTurnInFlight()).toBe(true);
    expect(completedReady).toEqual([]);

    backend.emit({ type: 'model-output', fullText: 'partial in-flight output + final answer', fullTextScope: 'segment' });
    providerTurnActive = false;
    backend.emit({ type: 'status', status: 'idle' });
    await expect.poll(() => runtime.isTurnInFlight()).toBe(false);
    await expect.poll(() => completedReady).toEqual(['partial in-flight output + final answer']);
  });

  it.each([
    'completed', 'failed', 'status error', 'failed successor', 'cancelled successor',
  ] as const)('settles Ready for provider continuations queued behind a released turn (%s)', async (outcome) => {
    let providerTurnActive = false;
    const firstCommitStarted = createDeferred<void>();
    const firstCommit = createDeferred<void>();
    const base = createFakeAcpRuntimeBackend({
      waitForResponseComplete: async () => ({ kind: 'completed', stopReason: 'end_turn' }),
    });
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
    };
    const completedReady: Array<string | null> = [];
    const mutations: SessionTurnMutationV1[] = [];
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'provider-session',
      enqueueSessionTurn: async mutation => { mutations.push(mutation); },
    });
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle,
        sendAgentMessage: (provider, body) => {
          sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body });
        },
        sendAgentMessageCommitted: async (_provider, body) => {
          if (body.type === 'message' && body.message === 'first continuation') {
            firstCommitStarted.resolve();
            await firstCommit.promise;
          }
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      onProviderTurnCompleted: ({ assistantText }) => {
        completedReady.push(assistantText);
      },
      hooks: {
        classifyAssistantTurnFailure: ({ text }) => outcome === 'failed' && text === 'first continuation'
          ? new Error('First provider turn failed') : null,
      },
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'first continuation', fullTextScope: 'segment' });
    runtime.beginTurn();
    await expect(runtime.flushTurn()).resolves.toEqual({
      assistantText: null,
      releasedToProviderTurn: true,
    });

    // T1 finishes and enters async transcript flush; T2 starts before T1's commit completes.
    backend.emit(outcome === 'status error'
      ? { type: 'status', status: 'error', detail: 'First provider turn failed' }
      : { type: 'status', status: 'idle', turnFinished: true });
    await firstCommitStarted.promise;
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'second continuation', fullTextScope: 'segment' });
    const hasThirdTurn = outcome === 'failed successor' || outcome === 'cancelled successor';
    if (hasThirdTurn) {
      backend.emit({
        type: 'status',
        status: 'error',
        error: outcome === 'cancelled successor'
          ? new DOMException('Second continuation cancelled', 'AbortError')
          : new Error('Second continuation failed'),
      });
      backend.emit({ type: 'status', status: 'running' });
      backend.emit({ type: 'model-output', fullText: 'third continuation', fullTextScope: 'segment' });
    }
    providerTurnActive = false;
    backend.emit({ type: 'status', status: 'idle' });
    firstCommit.resolve();

    const firstOutcome = outcome === 'failed' || outcome === 'status error' ? 'fail' : 'complete';
    const secondOutcome = outcome === 'failed successor' ? 'fail' : 'cancel';
    await expect.poll(() => mutations.filter(mutation => mutation.action !== 'begin').map(mutation => mutation.action))
      .toEqual(hasThirdTurn ? [firstOutcome, secondOutcome, 'complete'] : [firstOutcome, 'complete']);
    await expect.poll(() => completedReady).toEqual(
      outcome === 'cancelled successor' ? [] : [hasThirdTurn ? 'third continuation' : 'second continuation'],
    );
  });

  it('does not double-notify onProviderTurnCompleted if a released adopted turn is re-adopted and settled by the host', async () => {
    let providerTurnActive = false;
    const base = createFakeAcpRuntimeBackend();
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
    };
    const completedReady: Array<string | null> = [];
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      onProviderTurnCompleted: ({ assistantText }) => {
        completedReady.push(assistantText);
      },
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();
    await expect(runtime.flushTurn()).resolves.toEqual({
      assistantText: null,
      releasedToProviderTurn: true,
    });
    expect(runtime.isTurnInFlight()).toBe(true);

    // Re-adopted by a second host turn which then settles after the provider turn ends.
    runtime.beginTurn();
    backend.emit({ type: 'model-output', fullText: 'settled by host', fullTextScope: 'segment' });
    providerTurnActive = false;
    await expect(runtime.flushTurn()).resolves.toEqual({ assistantText: 'settled by host' });
    expect(runtime.isTurnInFlight()).toBe(false);
    expect(completedReady).toEqual([]);
  });

  it('retires and rebinds a fresh turn when a steer is rejected after an adopted provider turn fails with status:error', async () => {
    let providerTurnActive = false;
    let waitCalls = 0;
    const base = createFakeAcpRuntimeBackend();
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    const sendSteerPromptWithEvidence = vi.fn(async () => {
      providerTurnActive = false;
      base.emit({ type: 'status', status: 'error', detail: 'provider continuation crashed' });
      throw new AcpPromptSubmissionPhaseError('rejected_before_effect', new Error('no active turn'));
    });
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendSteerPromptWithEvidence,
      sendPromptWithEvidence,
      waitForResponseComplete: vi.fn(async () => {
        waitCalls += 1;
        return { kind: 'completed' as const, stopReason: 'end_turn' as const };
      }),
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    await runtime.sendPromptWithMeta({ text: 'after failed provider turn' });
    expect(sendSteerPromptWithEvidence).toHaveBeenCalledTimes(1);
    expect(sendPromptWithEvidence).toHaveBeenCalledWith('sess_main', 'after failed provider turn');
    expect(waitCalls).toBe(1);
    await runtime.flushTurn();
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it('rebinds a fresh turn when a steer-disabled wait sees an adopted provider turn fail or emit plain idle', async () => {
    let providerTurnActive = false;
    let waitCalls = 0;
    const base = createFakeAcpRuntimeBackend();
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendPromptWithEvidence,
      waitForResponseComplete: vi.fn(async () => {
        waitCalls += 1;
        if (waitCalls === 1) {
          providerTurnActive = false;
          throw new Error('prior provider turn failed');
        }
        if (waitCalls === 3) {
          providerTurnActive = false;
          base.emit({ type: 'status', status: 'idle' });
        }
        return { kind: 'completed' as const, stopReason: 'end_turn' as const };
      }),
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: false, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    await runtime.sendPromptWithMeta({ text: 'after failed prior turn' });
    expect(sendPromptWithEvidence).toHaveBeenCalledWith('sess_main', 'after failed prior turn');
    expect(waitCalls).toBe(2);
    await runtime.flushTurn();

    // Also cover plain status:idle without turnFinished:true.
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();
    await runtime.sendPromptWithMeta({ text: 'after plain idle' });
    expect(sendPromptWithEvidence).toHaveBeenCalledWith('sess_main', 'after plain idle');
    expect(waitCalls).toBe(4);
    await runtime.flushTurn();
  });

  it.each(['reset', 'stop', 'stop after turn retirement', 'provider cancellation'] as const)('does not send a waiting host prompt after %s', async (action) => {
    const priorCompletion = createDeferred<AcpTurnOutcome>();
    const priorWaitStarted = createDeferred<void>();
    const transcriptCommit = createDeferred<void>();
    const transcriptCommitStarted = createDeferred<void>();
    const providerCancelStarted = createDeferred<void>();
    let providerTurnActive = true;
    const sendPrompt = vi.fn(async () => {});
    const published: string[] = [];
    const base = createFakeAcpRuntimeBackend({
      sendPrompt,
      waitForResponseComplete: () => {
        priorWaitStarted.resolve();
        return priorCompletion.promise;
      },
      cancel: async () => {
        providerCancelStarted.resolve();
        providerTurnActive = false;
        priorCompletion.reject(new DOMException('Stopped', 'AbortError'));
      },
    });
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: false },
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => { published.push(body.type); },
        sendAgentMessageCommitted: async (_provider, body) => {
          if (body.type === 'message' && body.message === 'prior output') {
            transcriptCommitStarted.resolve();
            await transcriptCommit.promise;
          }
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => ({ ...base, hasActiveProviderTurn: () => providerTurnActive }),
    });
    await runtime.startOrLoad({ resumeId: null });
    base.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    const sent = runtime.sendPromptWithMeta({ text: 'waiting prompt' });
    const result = sent.then(() => null, (error: unknown) => error);
    await priorWaitStarted.promise;
    if (action === 'reset') {
      await runtime.reset();
      providerTurnActive = false;
      priorCompletion.resolve({ kind: 'completed', stopReason: 'end_turn' });
    } else if (action === 'stop') {
      await runtime.cancel();
    } else if (action === 'stop after turn retirement') {
      base.emit({ type: 'model-output', fullText: 'prior output', fullTextScope: 'segment' });
      providerTurnActive = false;
      base.emit({ type: 'status', status: 'idle', turnFinished: true });
      priorCompletion.resolve({ kind: 'completed', stopReason: 'end_turn' });
      await transcriptCommitStarted.promise;
      const cancellation = runtime.cancel();
      await providerCancelStarted.promise;
      transcriptCommit.resolve();
      await cancellation;
    } else {
      providerTurnActive = false;
      priorCompletion.resolve({ kind: 'aborted', stopReason: 'cancelled' });
    }

    const error = await result;
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(runtime.isTurnInFlight()).toBe(false);
    expect(resolveProviderPromptFailureDeliveryReason(error, true)).toBe('runtime_disposed_before_delivery');
    if (action === 'reset') {
      expect(runtime.getSessionId()).toBeNull();
    } else {
      expect(error).toMatchObject({ name: 'AbortError' });
      if (action !== 'stop after turn retirement') {
        expect(published.filter(type => type === 'turn_cancelled')).toEqual(['turn_cancelled']);
      } else {
        runtime.beginTurn();
        await runtime.sendPromptWithMeta({ text: 'submitted after Stop' });
        expect(sendPrompt).toHaveBeenCalledExactlyOnceWith('sess_main', 'submitted after Stop');
      }
    }
  });

  it('keeps an adopted Pi turn open until the backend reports completion', async () => {
    const response = createDeferred<AcpTurnOutcome>();
    const promptSent = createDeferred<void>();
    const published: string[] = [];
    const backend = createFakeAcpRuntimeBackend({
      sendPrompt: async () => { promptSent.resolve(); },
      waitForResponseComplete: () => response.promise,
    });
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      promptTurnOwner: 'provider',
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => { published.push(body.type); },
      }),
    });
    await runtime.startOrLoad({ resumeId: null });
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    const sent = runtime.sendPromptWithMeta({ text: 'adopted prompt' });
    await promptSent.promise;
    const beforeCompletion = published.filter(type => type === 'task_started' || type === 'task_complete');
    response.resolve({ kind: 'completed', stopReason: 'end_turn' });
    await sent;
    await runtime.flushTurn();

    expect(beforeCompletion).toEqual(['task_started']);
    expect(published.filter(type => type === 'task_started' || type === 'task_complete')).toEqual(['task_started', 'task_complete']);
  });

  it('marks a successor provider turn as adopted when rebindHostTurn runs', async () => {
    let providerTurnActive = false;
    const base = createFakeAcpRuntimeBackend();
    const sendSteerPromptWithEvidence = vi.fn(async () => {
      throw new AcpPromptSubmissionPhaseError('rejected_before_effect', new Error('steer refused'));
    });
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendSteerPromptWithEvidence,
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    // T1 finishes and successor provider turn T2 begins while hostCallerTurn still references T1.
    providerTurnActive = false;
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await expect.poll(() => runtime.isTurnInFlight()).toBe(false);
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });

    await expect(runtime.sendPromptWithMeta({ text: 'steered into T2' })).rejects.toThrow('steer refused');
    await runtime.flushTurn();

    expect(runtime.isTurnInFlight()).toBe(true);
    providerTurnActive = false;
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await expect.poll(() => runtime.isTurnInFlight()).toBe(false);
  });

  it('keeps a still-live adopted provider turn running when failTurn and flushTurn run after a rejected steer', async () => {
    let providerTurnActive = false;
    const mutations: SessionTurnMutationV1[] = [];
    const lifecycle = createSessionTurnLifecycle({
      sessionId: 'fail-adopted-live',
      enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
    });
    const base = createFakeAcpRuntimeBackend();
    const sendSteerPromptWithEvidence = vi.fn(async () => {
      throw new AcpPromptSubmissionPhaseError('rejected_before_effect', new Error('steer refused'));
    });
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendSteerPromptWithEvidence,
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle: lifecycle,
        sendAgentMessage: (provider, body) => {
          void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    const error = await runtime.sendPromptWithMeta({ text: 'steered' }).then(() => null, (err: unknown) => err);
    expect(error).toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
    await runtime.failTurn(error);
    await runtime.flushTurn();

    expect(runtime.isTurnInFlight()).toBe(true);
    expect(mutations.map((m) => m.action)).toEqual(['begin']);

    providerTurnActive = false;
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await expect.poll(() => runtime.isTurnInFlight()).toBe(false);
    await expect.poll(() => mutations.map((m) => m.action)).toEqual(['begin', 'complete']);
  });

  it.each(['error', 'plain_idle'] as const)(
    'rebinds into a fresh host turn when an adopted provider turn ends via %s before sendPromptWithMeta',
    async (endKind) => {
      let providerTurnActive = false;
      const base = createFakeAcpRuntimeBackend();
      const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
      const sendSteerPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
      const backend = {
        ...base,
        hasActiveProviderTurn: () => providerTurnActive,
        sendPromptWithEvidence,
        sendSteerPromptWithEvidence,
      };
      const runtime = createAcpRuntime({
        provider: 'agy',
        directory: '/tmp',
        inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
        session: createBasicSessionClientWithOverrides({}),
        messageBuffer: new MessageBuffer(),
        mcpServers: {},
        permissionHandler: createApprovedPermissionHandler(),
        onThinkingChange: () => {},
        ensureBackend: async () => backend,
      });

      await runtime.startOrLoad({ resumeId: null });
      providerTurnActive = true;
      backend.emit({ type: 'status', status: 'running' });
      runtime.beginTurn();

      providerTurnActive = false;
      backend.emit(endKind === 'error'
        ? { type: 'status', status: 'error', detail: 'provider crashed' }
        : { type: 'status', status: 'idle' });

      await runtime.sendPromptWithMeta({ text: `fresh after ${endKind}` });
      expect(sendSteerPromptWithEvidence).not.toHaveBeenCalled();
      expect(sendPromptWithEvidence).toHaveBeenCalledWith('sess_main', `fresh after ${endKind}`);
      await runtime.flushTurn();
      expect(runtime.isTurnInFlight()).toBe(false);
    },
  );

  it('retries once cleanly when async steer finalResponseEvidence rejects before effect after provider turn ends, and translates when still active', async () => {
    let providerTurnActive = false;
    const base = createFakeAcpRuntimeBackend();
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    let steerAttempt = 0;
    const sendSteerPromptWithEvidence = vi.fn(async () => {
      steerAttempt += 1;
      const currentAttempt = steerAttempt;
      return {
        kind: 'effect_may_have_occurred' as const,
        finalResponseEvidence: Promise.resolve().then(() => {
          if (currentAttempt === 1) {
            providerTurnActive = false;
          }
          throw new AcpPromptSubmissionPhaseError('rejected_before_effect', new Error(`async steer rejected ${currentAttempt}`));
        }),
      };
    });
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendPromptWithEvidence,
      sendSteerPromptWithEvidence,
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    // Attempt 1: async rejection occurs after provider turn ends -> retries once as fresh prompt.
    await runtime.sendPromptWithMeta({ text: 'retry once prompt' });
    expect(sendSteerPromptWithEvidence).toHaveBeenCalledTimes(1);
    expect(sendPromptWithEvidence).toHaveBeenCalledTimes(1);
    expect(sendPromptWithEvidence).toHaveBeenCalledWith('sess_main', 'retry once prompt');
    await runtime.flushTurn();

    // Attempt 2: async rejection occurs while provider turn is STILL active -> must NOT sendPrompt and must translate error.
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();
    await expect(runtime.sendPromptWithMeta({ text: 'still active steer' }))
      .rejects.toBeInstanceOf(ProviderPromptSubmissionRejectedBeforeEffectError);
    expect(sendPromptWithEvidence).toHaveBeenCalledTimes(1);
    providerTurnActive = false;
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await runtime.flushTurn();
  });

  it.each([
    ['effect_may_have_occurred', new AcpPromptSubmissionPhaseError('effect_may_have_occurred', new Error('ambiguous steer'))],
    ['generic error', new Error('transport broke during steer')],
  ] as const)('never falls back to sendPrompt after steer fails with %s (anti-double-send)', async (_label, steerError) => {
    let providerTurnActive = false;
    const base = createFakeAcpRuntimeBackend();
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    const sendSteerPromptWithEvidence = vi.fn(async () => {
      providerTurnActive = false;
      throw steerError;
    });
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendPromptWithEvidence,
      sendSteerPromptWithEvidence,
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    await expect(runtime.sendPromptWithMeta({ text: 'must not double send' })).rejects.toThrow();
    expect(sendSteerPromptWithEvidence).toHaveBeenCalledTimes(1);
    expect(sendPromptWithEvidence).not.toHaveBeenCalled();
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await runtime.flushTurn();
  });

  it('splits streamed assistant rows when steering an adopted provider turn', async () => {
    let providerTurnActive = false;
    const committed: Array<{ localId: string; message: string }> = [];
    const base = createFakeAcpRuntimeBackend();
    const steerDone = createDeferred<void>();
    const sendSteerPromptWithEvidence = vi.fn(async () => {
      await steerDone.promise;
      return { kind: 'accepted_without_exact_final_response' as const };
    });
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendSteerPromptWithEvidence,
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: true },
      session: createBasicSessionClientWithOverrides({
        sendAgentMessageCommitted: async (_provider, body, opts) => {
          if (body.type === 'message') {
            committed.push({ localId: opts.localId, message: body.message });
          }
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    backend.emit({ type: 'model-output', fullText: 'before steer', fullTextScope: 'segment' });
    runtime.beginTurn();

    const steerPromise = runtime.sendPromptWithMeta({ text: 'steer into adopted turn' });
    steerDone.resolve();
    await steerPromise;

    backend.emit({ type: 'model-output', fullText: 'after steer', fullTextScope: 'segment' });
    providerTurnActive = false;
    backend.emit({ type: 'status', status: 'idle', turnFinished: true });
    await runtime.flushTurn();

    const beforeRow = committed.find((row) => row.message === 'before steer');
    const afterRow = committed.find((row) => row.message === 'after steer');
    expect(beforeRow).toBeDefined();
    expect(afterRow).toBeDefined();
    expect(beforeRow?.localId).not.toBe(afterRow?.localId);
  });

  it('drains back-to-back provider turns while steer is disabled and preserves prior failure outcome', async () => {
    let providerTurnActive = false;
    let waitCalls = 0;
    const providerCompletions = Array.from({ length: 17 }, () => createDeferred<AcpTurnOutcome>());
    const mutations: SessionTurnMutationV1[] = [];
    const lifecycle = createSessionTurnLifecycle({
      sessionId: 'back-to-back-provider-turns',
      enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
    });
    const base = createFakeAcpRuntimeBackend();
    const sendPromptWithEvidence = vi.fn(async () => ({ kind: 'accepted_without_exact_final_response' as const }));
    const backend = {
      ...base,
      hasActiveProviderTurn: () => providerTurnActive,
      sendPromptWithEvidence,
      waitForResponseComplete: vi.fn(() => {
        waitCalls += 1;
        const completion = providerCompletions[waitCalls - 1];
        if (completion) return completion.promise;
        return Promise.resolve({ kind: 'completed' as const, stopReason: 'end_turn' as const });
      }),
    };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      inFlightSteer: { enabled: false },
      session: createBasicSessionClientWithOverrides({
        sessionTurnLifecycle: lifecycle,
        sendAgentMessage: (provider, body) => {
          void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite;
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({ resumeId: null });
    providerTurnActive = true;
    backend.emit({ type: 'status', status: 'running' });
    runtime.beginTurn();

    const sent = runtime.sendPromptWithMeta({ text: 'after the provider turns' });
    let sendError: unknown;
    void sent.catch((error: unknown) => { sendError = error; });
    for (const [index, completion] of providerCompletions.entries()) {
      await expect.poll(() => sendError ?? waitCalls).toBe(index + 1);
      const hasNext = index + 1 < providerCompletions.length;
      providerTurnActive = hasNext;
      base.emit({ type: 'status', status: 'idle', turnFinished: true });
      completion.resolve(index === 0
        ? { kind: 'failed', error: new Error('First provider turn failed') }
        : { kind: 'completed', stopReason: 'end_turn' });
      if (hasNext) base.emit({ type: 'status', status: 'running' });
    }
    await sent;
    await runtime.flushTurn();

    expect(sendPromptWithEvidence).toHaveBeenCalledExactlyOnceWith('sess_main', 'after the provider turns');
    expect(waitCalls).toBe(providerCompletions.length + 1);
    expect(mutations.map(m => m.action)).toEqual([
      'begin', 'fail',
      ...providerCompletions.flatMap(() => ['begin', 'complete']),
    ]);
  });
});
