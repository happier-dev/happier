import '@/testkit/async/mockNodeTimers';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConnectedServiceTemporaryThrottleRetryScheduler, type ConnectedServiceTemporaryThrottleRetryIntent } from './temporaryThrottleRetryScheduler';
import { routeSessionUsageLimitRecoveryWaitResumeCancel } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter';
import { createRecoveryIntentFileStore } from '../recoveryScheduler/recoveryIntentFileStore';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { projectTemporaryThrottleRecoveryMetadata } from './projection/temporaryThrottleRecoveryMetadata';
import { GENERIC_CONTINUATION_RESUME_PROMPT } from '../continuation/continuationResumePrompt';
import { connectedServiceRecoveryScopeKey } from '../runtimeRegistry/target';
import { createProviderAccountUsageStore } from '../accountUsage/store';
import type { QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol';

function createMemoryStore() {
  const persisted = new Map<string, unknown>();
  return {
    persisted,
    store: {
      read: (sessionId: string) => persisted.get(sessionId) ?? null,
      readAll: () => [...persisted.entries()],
      write: (sessionId: string, intent: unknown) => {
        persisted.set(sessionId, intent);
      },
      remove: (sessionId: string) => {
        persisted.delete(sessionId);
      },
    },
  };
}

describe('ConnectedServiceTemporaryThrottleRetryScheduler', () => {
  it('pushes Run waiting only after persistence while leaving native recovery pending', async () => {
    const memory = createMemoryStore();
    let releaseWrite!: () => void;
    const writeReady = new Promise<void>(resolve => { releaseWrite = resolve; });
    let writing = false;
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => Date.now(),
      store: { ...memory.store, write: async (key, intent) => {
        writing = true;
        await writeReady;
        memory.store.write(key, intent);
      } }, resume: async () => ({ status: 'continued' }) });
    const waiting: SessionUsageLimitRecoveryV1[] = [];
    const controller = new AbortController();
    let completed = false;
    const pending = scheduler.waitForRecovery({ scope: { kind: 'run', runId: 'waiting-progress' },
      serviceId: 'happier.agent.claude/anthropic', profileId: 'profile', groupId: null, issueFingerprint: 'weekly-quota',
      resetAtMs: Date.now() + 86_400_000,
      continuation: { interruptedOriginId: 'turn', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'usage_limit' },
    }, controller.signal, recovery => { waiting.push(recovery); }).then(result => { completed = true; return result; });
    try {
      await vi.waitFor(() => expect(writing).toBe(true));
      expect(waiting).toEqual([]);
      releaseWrite();
      await vi.waitFor(() => expect(scheduler.read('run:waiting-progress')?.status).toBe('waiting'));
      await vi.waitFor(() => expect(waiting).toHaveLength(1));
      expect(waiting[0]).toMatchObject({ v: 1, status: 'waiting', attemptCount: 0,
        nextCheckAtMs: expect.any(Number), selectedAuth: { kind: 'profile', serviceId: 'happier.agent.claude/anthropic', profileId: 'profile' } });
      expect(completed).toBe(false);
      expect(controller.signal.aborted).toBe(false);
      await scheduler.finishRun('waiting-progress');
      await expect(pending).resolves.toEqual({ status: 'cancelled' });
    } finally { releaseWrite(); await scheduler.finishRun('waiting-progress'); scheduler.dispose(); }
  });

  it('parks an Ask Run across reopen until its own pool commits a newer account', async () => {
    const memory = createMemoryStore();
    const accountStore = createProviderAccountUsageStore();
    const otherAccountStore = createProviderAccountUsageStore();
    const scope = { kind: 'run' as const, runId: 'ask' };
    const sessionId = connectedServiceRecoveryScopeKey(scope);
    const serviceId = 'happier.agent.claude/anthropic';
    const pool = { serviceId, groupId: 'pool' };
    const start = () => new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => 1_000, store: memory.store, resume: async () => ({ status: 'continued' }),
    });
    const keepOpen = new AbortController();
    const restoredSignal = new AbortController();
    const continuation = { interruptedOriginId: 'turn', resumePromptMode: 'standard' as const,
      customResumePrompt: null, recoveryKind: 'usage_limit' as const };
    let generation = 7;
    let activeConnectedAccountId = 'member';
    const quotaWake = {
      store: accountStore, isCurrent: () => true,
      readGroup: async () => ({ generation, activeConnectedAccountId }) as QualifiedConnectedAccountGroupV4,
    };
    let scheduler = start();
    try {
      const waiting = Promise.withResolvers<SessionUsageLimitRecoveryV1>();
      const parked = scheduler.waitForRecovery({ scope, ...pool, profileId: 'member', issueFingerprint: 'weekly-quota',
        followPoolAfterGeneration: 7, continuation, quotaWake,
      }, keepOpen.signal, waiting.resolve);
      await expect(waiting.promise).resolves.toMatchObject({ status: 'waiting', nextCheckAtMs: null });
      expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: null });
      // Closing this daemon interrupts the waiter and leaves the parked Run durable.
      scheduler.dispose();
      await expect(parked).resolves.toEqual({ status: 'cancelled' });
      scheduler = start();
      const reopened = scheduler.restoreRunWait({ runId: scope.runId, signal: restoredSignal.signal, quotaWake });
      await scheduler.wakeMatchingQuotaRecoveries({ store: accountStore, fetchedAtMs: 2_000, matches: async () => true });
      expect(scheduler.read(sessionId)).toMatchObject({ status: 'waiting', nextRetryAtMs: null });
      generation = 8;
      await scheduler.wakeMatchingPoolRecoveries({ store: accountStore, ...pool });
      expect(scheduler.read(sessionId)?.status).toBe('waiting');
      activeConnectedAccountId = 'replacement';
      await scheduler.wakeMatchingPoolRecoveries({ store: otherAccountStore, ...pool });
      await scheduler.wakeMatchingPoolRecoveries({ store: accountStore, ...pool, groupId: 'other-pool' });
      expect(scheduler.read(sessionId)?.status).toBe('waiting');
      await scheduler.wakeMatchingPoolRecoveries({ store: accountStore, ...pool });
      await expect(reopened).resolves.toEqual({ status: 'resumed', input: GENERIC_CONTINUATION_RESUME_PROMPT });
    } finally {
      keepOpen.abort();
      restoredSignal.abort();
      scheduler.dispose();
    }
  });

  it('releases all timed Run waits for the committed pool and respects Stop and pool scope', async () => {
    const { store } = createMemoryStore();
    const accountStore = createProviderAccountUsageStore();
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => 1_000, store, resume: async () => ({ status: 'continued' }),
    });
    const serviceId = 'happier.agent.claude/anthropic';
    let activeConnectedAccountId = 'original';
    const quotaWake = {
      store: accountStore, isCurrent: () => true,
      readGroup: async () => ({ generation: 2, activeConnectedAccountId }) as QualifiedConnectedAccountGroupV4,
    };
    const park = async (runId: string, groupId: string, profileId = 'original') => {
      const waiting = Promise.withResolvers<SessionUsageLimitRecoveryV1>();
      const completed = scheduler.waitForRecovery({ scope: { kind: 'run', runId }, serviceId, groupId, profileId,
        issueFingerprint: 'weekly-quota', resetAtMs: 61_000, quotaWake,
        continuation: { interruptedOriginId: 'refused-input', resumePromptMode: 'standard', customResumePrompt: null,
          recoveryKind: 'usage_limit' },
      }, new AbortController().signal, waiting.resolve);
      await waiting.promise;
      return { completed };
    };
    const notice = () => scheduler.wakeMatchingPoolRecoveries({ store: accountStore, serviceId, groupId: 'pool' });
    try {
      const first = await park('first', 'pool');
      const second = await park('second', 'pool');
      const stopped = await park('stopped', 'pool');
      await park('different', 'other-pool');
      await scheduler.finishRun('stopped');
      await expect(stopped.completed).resolves.toEqual({ status: 'cancelled' });
      await notice();
      expect(scheduler.read('run:first')).toMatchObject({ status: 'waiting', nextRetryAtMs: 61_000 });

      activeConnectedAccountId = 'replacement';
      await Promise.all([notice(), notice()]);
      expect(scheduler.read('run:first')?.status).toBe('awaiting_outcome');
      expect(scheduler.read('run:second')?.status).toBe('awaiting_outcome');
      await expect(first.completed).resolves.toEqual({ status: 'resumed' });
      await expect(second.completed).resolves.toEqual({ status: 'resumed' });
      expect(scheduler.read('run:different')?.status).toBe('waiting');
      expect(scheduler.read('run:stopped')).toBeNull();

      // The provider refused this same input on the replacement too.
      const refusedAgain = await park('first', 'pool', 'replacement');
      await notice();
      expect(scheduler.read('run:first')).toMatchObject({
        status: 'waiting', profileId: 'replacement', nextRetryAtMs: 61_000,
      });
      await scheduler.finishRun('first');
      await expect(refusedAgain.completed).resolves.toEqual({ status: 'cancelled' });
    } finally { scheduler.dispose(); }
  });

  it('does not publish a recovery change when Stop cancels an absent durable intent', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'throttle-stop-'));
    const changes: unknown[] = [];
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => 1_000,
      store: createRecoveryIntentFileStore(join(directory, 'intents.json')),
      onStateChange: (_sessionId, intent, previous) => { changes.push({ intent, previous }); },
      resume: async () => ({ status: 'continued' }),
    });
    try {
      await expect(scheduler.cancel({ sessionId: 'never-throttled' })).resolves.toBeNull();
      expect(changes).toEqual([]);
      expect(scheduler.read('never-throttled')).toBeNull();
    } finally {
      scheduler.dispose();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('waits and cancels a Run independently of its parent Session through the same recovery owner', async () => {
    vi.useFakeTimers();
    const { store, persisted } = createMemoryStore();
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => Date.now(), store,
      resume: async () => ({ status: 'continued' }) });
    const continuation = { interruptedOriginId: 'turn', resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const };
    try {
      await scheduler.enable({ sessionId: 'parent', serviceId: 'service', profileId: 'member', groupId: null, issueFingerprint: 'capacity', continuation });
      const controller = new AbortController();
      const wait = scheduler.waitForRecovery({ scope: { kind: 'run', runId: 'child' }, serviceId: 'service', profileId: 'member', groupId: null,
        issueFingerprint: 'capacity', continuation }, controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect([...persisted.values()]).toContainEqual(expect.objectContaining({ scope: { kind: 'run', runId: 'child' }, status: 'waiting' }));
      controller.abort();
      await expect(wait).resolves.toEqual({ status: 'cancelled' });
      expect(scheduler.read('parent')?.status).toBe('waiting');
      const resumed = scheduler.waitForRecovery({ scope: { kind: 'run', runId: 'another-child' }, serviceId: 'service', profileId: 'member', groupId: null,
        issueFingerprint: 'capacity', continuation }, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(resumed).resolves.toEqual({ status: 'resumed' });
    } finally { scheduler.dispose(); vi.useRealTimers(); }
  });
  it.each(['temporary_throttle', 'capacity'] as const)('backs off after repeated %s until the Run completes, and keeps a time the provider named', async recoveryKind => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => Date.now(),
      store: createMemoryStore().store, jitterMs: () => 0, resume: async () => ({ status: 'continued' }) });
    let turn = 0;
    const refused = async (timing: Readonly<{ profileId?: string; retryAfterMs?: number }> = {}) => {
      const startedAtMs = Date.now();
      let resumedAtMs: number | null = null;
      const wait = scheduler.waitForRecovery({ scope: { kind: 'run', runId: 'child' }, serviceId: 'service',
        profileId: timing.profileId ?? 'member', groupId: 'pool', issueFingerprint: recoveryKind, retryAfterMs: timing.retryAfterMs ?? null,
        continuation: { interruptedOriginId: `turn-${turn += 1}`, resumePromptMode: 'standard', customResumePrompt: null, recoveryKind },
      }, new AbortController().signal).then(result => { resumedAtMs = Date.now(); return result; });
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(wait).resolves.toEqual({ status: 'resumed' });
      return resumedAtMs! - startedAtMs;
    };
    try {
      expect([await refused(), await refused(), await refused(), await refused()]).toEqual([1_000, 2_000, 4_000, 8_000]);
      expect(await refused({ retryAfterMs: 90_000 })).toBe(90_000);
      expect(await refused({ profileId: 'other-member' })).toBe(1_000);
      expect(await refused({ profileId: 'other-member' })).toBe(2_000);
      await scheduler.recordTurnLifecycle({ sessionId: 'run:child', event: 'assistant_message_end', terminalStatus: 'completed', observedAtMs: Date.now() });
      expect(await refused({ profileId: 'other-member' })).toBe(1_000);
    } finally { scheduler.dispose(); vi.useRealTimers(); }
  });
  it.each(['temporary_throttle', 'rate_limit'] as const)('backs off after repeated %s until the Session completes or stops', async recoveryKind => {
    let nowMs = 1_000;
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => nowMs,
      store: createMemoryStore().store, jitterMs: () => 0, resume: async () => ({ status: 'continued' }) });
    let turn = 0;
    const refused = async ({ profileId = 'member', retryAfterMs, resetAtMs }: {
      profileId?: string;
      retryAfterMs?: number;
      resetAtMs?: number;
    } = {}) => {
      const { nextRetryAtMs } = await scheduler.enable({ sessionId: 'sess-1', serviceId: 'service', profileId, groupId: 'pool',
        issueFingerprint: recoveryKind, retryAfterMs, resetAtMs,
        continuation: { interruptedOriginId: `turn-${turn += 1}`, resumePromptMode: 'standard', customResumePrompt: null, recoveryKind } });
      const waitedMs = nextRetryAtMs! - nowMs;
      nowMs = nextRetryAtMs!;
      return waitedMs;
    };
    const retry = () => scheduler.wake({ sessionId: 'sess-1', reason: 'timer' });
    try {
      const waits: number[] = [];
      for (let attempt = 0; attempt < 4; attempt += 1) { waits.push(await refused()); await retry(); }
      expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
      expect(await refused({ retryAfterMs: 400, resetAtMs: nowMs + 600 })).toBe(600);
      await retry();
      expect(await refused({ retryAfterMs: 90_000, resetAtMs: nowMs + 60_000 })).toBe(90_000);
      await retry();
      expect(await refused({ profileId: 'other-member' })).toBe(1_000);
      await retry();
      expect(await refused({ profileId: 'other-member' })).toBe(2_000);
      await retry();
      await scheduler.recordTurnLifecycle({ sessionId: 'sess-1', event: 'assistant_message_end', terminalStatus: 'completed', observedAtMs: nowMs });
      expect(await refused({ profileId: 'other-member' })).toBe(1_000);
      await retry();
      expect(await refused({ profileId: 'other-member' })).toBe(2_000);
      await scheduler.cancel({ sessionId: 'sess-1' });
      await expect(retry()).resolves.toEqual({ status: 'inactive' });
      expect(await refused({ profileId: 'other-member' })).toBe(1_000);
    } finally { scheduler.dispose(); }
  });
  it('publishes a Run continuation only after the shared scheduler settles its awaiting-outcome state', async () => {
    vi.useFakeTimers();
    const memory = createMemoryStore();
    let release!: () => void;
    const publication = new Promise<void>((resolve) => { release = resolve; });
    let publishing = false;
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => Date.now(),
      store: { ...memory.store, write: async (key, intent) => {
        if (intent.status === 'awaiting_outcome') { publishing = true; await publication; }
        memory.store.write(key, intent);
      } }, resume: async () => ({ status: 'continued' }) });
    let settled = false;
    const pending = scheduler.waitForRecovery({ scope: { kind: 'run', runId: 'child' }, serviceId: 'service', profileId: 'member', groupId: null,
      issueFingerprint: 'capacity', continuation: { interruptedOriginId: 'turn', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'capacity' } },
      new AbortController().signal).then((result) => { settled = true; return result; });
    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(publishing).toBe(true);
      expect(settled).toBe(false);
      release();
      await expect(pending).resolves.toEqual({ status: 'resumed' });
      await scheduler.finishRun('child');
      expect(memory.persisted.size).toBe(0);
    } finally { release(); scheduler.dispose(); vi.useRealTimers(); }
  });
  it('restores a released detached Run input after restart and removes its release on Stop', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'released-run-wait-'));
    let nowMs = Date.now();
    const start = () => new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => nowMs,
      store: createRecoveryIntentFileStore(join(directory, 'intents.json')), resume: async () => ({ status: 'continued' }) });
    const scope = { kind: 'run' as const, runId: 'detached' };
    const continuation = { interruptedOriginId: 'turn', resumePromptMode: 'standard' as const,
      customResumePrompt: null, recoveryKind: 'usage_limit' as const };
    const request = { runId: scope.runId, signal: new AbortController().signal, retainedDetachedInput: true };
    let scheduler = start();
    try {
      const sessionId = connectedServiceRecoveryScopeKey(scope);
      const waiting = Promise.withResolvers<number>();
      const release = scheduler.waitForRecovery({ scope, serviceId: 'happier.agent.claude/anthropic', profileId: 'member',
        groupId: null, issueFingerprint: 'capacity', continuation }, request.signal,
      recovery => {
        expect(recovery.nextCheckAtMs).not.toBeNull();
        waiting.resolve(recovery.nextCheckAtMs!);
      });
      nowMs = await waiting.promise;
      await scheduler.wake({ sessionId, reason: 'manual' });
      await expect(release).resolves.toEqual({ status: 'resumed' });
      scheduler.dispose();
      scheduler = start();
      await expect(scheduler.restoreRunWait(request)).resolves.toEqual({
        status: 'resumed', input: GENERIC_CONTINUATION_RESUME_PROMPT,
      });
      await scheduler.finishRun(scope.runId);
      scheduler.dispose();
      scheduler = start();
      await expect(scheduler.restoreRunWait(request)).resolves.toEqual({ status: 'unavailable' });
    } finally {
      scheduler.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('rejects cancellation of a replaced occurrence inside the durable owner transaction', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'capacity-recovery-'));
    const changes: unknown[] = [];
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 1_000, store: createRecoveryIntentFileStore(join(directory, 'intents.json')), resume: async () => ({ status: 'continued' }),
      onStateChange: (_sessionId, intent) => { changes.push(intent); } });
    try {
      const input = { sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const } };
      await scheduler.enable(input);
      const previous = scheduler.read('sess-1')!;
      await scheduler.enable({ ...input, continuation: { ...input.continuation, interruptedOriginId: 'turn-2' } });
      changes.length = 0;
      await expect(scheduler.cancel({ sessionId: 'sess-1', issueFingerprint: previous.issueFingerprint, armedAtMs: previous.armedAtMs })).resolves.toBeNull();
      expect(changes).toEqual([]);
      expect(scheduler.read('sess-1')).toMatchObject({ status: 'waiting', continuation: { interruptedOriginId: 'turn-2' } });
      const current = scheduler.read('sess-1')!;
      await expect(scheduler.cancel({ sessionId: 'sess-1', issueFingerprint: current.issueFingerprint, armedAtMs: current.armedAtMs })).resolves.toMatchObject({ status: 'cancelled' });
      expect(changes).toEqual([expect.objectContaining({ status: 'cancelled' })]);
    } finally {
      scheduler.dispose();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
  it('routes Stop retrying to the temporary recovery owner without quota mutation', async () => {
    let nowMs = 1_000;
    const directory = await mkdtemp(join(tmpdir(), 'throttle-cancel-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
    let entered!: () => void;
    let finish!: () => void;
    const enteredResume = new Promise<void>(resolve => { entered = resolve; });
    const finishResume = new Promise<void>(resolve => { finish = resolve; });
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs,
      store: createRecoveryIntentFileStore(join(directory, 'intents.json')),
      resume: async () => {
        entered();
        await finishResume;
        return { status: 'continued' };
      },
    });
    onTestFinished(() => scheduler.dispose());
    const enable = (interruptedOriginId = 'turn-1', profileId = 'primary') => scheduler.enable({ sessionId: 'sess-1', serviceId: 'openai-codex', profileId, groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId, resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'capacity' } });
    await enable();
    const intent = scheduler.read('sess-1')!;
    const routeInput: Parameters<typeof routeSessionUsageLimitRecoveryWaitResumeCancel>[0] = {
      token: 'token', sessionId: 'sess-1', rawSession: {
        id: 'sess-1', seq: 1, createdAt: 1_000, updatedAt: 1_000, activeAt: 1_000,
        active: true, machineId: 'machine-1', metadata: '{}', metadataVersion: 1,
        encryptionMode: 'plain', dataEncryptionKey: null,
      },
      metadata: { machineId: 'machine-1' }, currentMachineId: 'machine-1', ctx: null, mode: 'plain',
      stageUsageLimitRecoveryMutation: async () => { throw new Error('Must not mutate quota recovery'); },
      callLiveSessionRpc: async () => ({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }),
      request: { sessionId: 'sess-1', issueFingerprint: `temporary-throttle:${intent.issueFingerprint}`, armedAtMs: intent.armedAtMs },
      cancelTemporaryThrottleRecovery: input => scheduler.cancelWaiting(input),
    };
    await expect(routeSessionUsageLimitRecoveryWaitResumeCancel({ ...routeInput, request: { ...routeInput.request, armedAtMs: intent.armedAtMs - 1 } })).resolves.toMatchObject({ ok: false });
    expect(scheduler.read('sess-1')?.status).toBe('waiting');
    await expect(routeSessionUsageLimitRecoveryWaitResumeCancel({ ...routeInput, currentMachineId: 'another-machine' })).resolves.toMatchObject({ ok: false });
    expect(scheduler.read('sess-1')?.status).toBe('waiting');
    const result = await routeSessionUsageLimitRecoveryWaitResumeCancel(routeInput);
    expect(result).toMatchObject({ ok: true, status: 'cancelled' });
    expect(scheduler.read('sess-1')?.status).toBe('cancelled');

    nowMs += 1;
    await enable('turn-2', 'secondary');
    const next = scheduler.read('sess-1')!;
    nowMs = next.nextRetryAtMs!;
    const retry = scheduler.wake({ sessionId: 'sess-1', reason: 'timer' });
    const cancelLate = () => routeSessionUsageLimitRecoveryWaitResumeCancel({
      ...routeInput, request: { ...routeInput.request, issueFingerprint: `temporary-throttle:${next.issueFingerprint}`, armedAtMs: next.armedAtMs },
    });
    const inactive = { ok: false, status: 'inactive', errorCode: 'session_usage_limit_recovery_control_inactive' };
    try {
      await Promise.race([enteredResume, retry.then(() => { throw new Error('Retry settled before entering resume'); })]);
      expect(scheduler.read('sess-1')?.status).toBe('checking');
      await expect(cancelLate()).resolves.toMatchObject(inactive);
    } finally {
      finish();
      await retry;
    }
    await expect(retry).resolves.toEqual({ status: 'resumed' });
    await expect(cancelLate()).resolves.toMatchObject(inactive);
    expect(scheduler.read('sess-1')?.status).toBe('awaiting_outcome');
  });
  it('reuses the containing scheduler cadence for consecutive overloads until completed model execution', async () => {
    let nowMs = 1_000;
    const { store } = createMemoryStore();
    const resume = vi.fn(async () => ({ status: 'continued' as const }));
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => nowMs, store, resume });
    const report = (origin: string) => ({
      sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null,
      issueFingerprint: 'temporary-retry:capacity:openai-codex:no-group:primary',
      continuation: { interruptedOriginId: origin, resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const },
    });
    for (const [attempt, delay] of Array.from({ length: 9 }, () => 1_000).entries()) {
      await expect(scheduler.enable(report(`turn-${attempt}`))).resolves.toMatchObject({ nextRetryAtMs: nowMs + delay, attemptCount: attempt, maxAttempts: 0 });
      nowMs += delay;
      await scheduler.wake({ sessionId: 'sess-1', reason: 'timer' });
      expect(scheduler.read('sess-1')).toMatchObject({ status: 'awaiting_outcome', nextRetryAtMs: null, attemptCount: attempt + 1 });
      await scheduler.wake({ sessionId: 'sess-1', reason: 'manual' });
      expect(resume).toHaveBeenCalledTimes(attempt + 1);
      for (const event of ['task_started', 'prompt_or_steer', 'turn_cancelled'] as const) {
        await scheduler.recordTurnLifecycle({ sessionId: 'sess-1', event, observedAtMs: nowMs });
      }
      await scheduler.recordTurnLifecycle({ sessionId: 'sess-1', event: 'assistant_message_end', terminalStatus: 'failed', observedAtMs: nowMs });
      expect(scheduler.read('sess-1')?.attemptCount).toBe(attempt + 1);
    }
    await scheduler.recordTurnLifecycle({ sessionId: 'sess-1', event: 'assistant_message_end', terminalStatus: 'completed', observedAtMs: nowMs });
    await expect(scheduler.enable(report('after-success'))).resolves.toMatchObject({ attemptCount: 0, nextRetryAtMs: nowMs + 1_000 });
    await scheduler.cancel({ sessionId: 'sess-1' });
    await scheduler.wake({ sessionId: 'sess-1', reason: 'timer' });
    expect(resume).toHaveBeenCalledTimes(9);
    scheduler.dispose();
  });

  it('preserves both provider Retry-After and reset floors for overloads', async () => {
    for (const [retryAfterMs, resetAtMs, nextRetryAtMs] of [[20_000, 15_000, 21_000], [8_000, 15_000, 15_000]] as const) {
      const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 1_000, store: createMemoryStore().store, resume: async () => ({ status: 'continued' }) });
      const input = { sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const } };
      await expect(scheduler.enable({ ...input, retryAfterMs, resetAtMs })).resolves.toMatchObject({ nextRetryAtMs });
      scheduler.dispose();
    }
  });

  it('does not postpone a duplicate capacity report or lose cancellation during continuation handoff', async () => {
    let nowMs = 1_000;
    let finishResume!: () => void;
    let markResumeStarted!: () => void;
    const resumeStarted = new Promise<void>((resolve) => { markResumeStarted = resolve; });
    const states: Array<string | null> = [];
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs, store: createMemoryStore().store,
      onStateChange: (_sessionId, intent) => { states.push(intent?.status ?? null); },
      resume: async () => {
        markResumeStarted();
        await new Promise<void>((resolve) => { finishResume = resolve; });
        return { status: 'continued' };
      },
    });
    const input = { sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const } };
    await scheduler.enable(input);
    nowMs = 2_000;
    await expect(scheduler.enable(input)).resolves.toMatchObject({ nextRetryAtMs: 2_000 });
    await expect(scheduler.enable({ ...input, retryAfterMs: 8_000 })).resolves.toMatchObject({ nextRetryAtMs: 9_000 });
    nowMs = 3_000;
    await expect(scheduler.enable({ ...input, retryAfterMs: 8_000 })).resolves.toMatchObject({ nextRetryAtMs: 9_000 });
    nowMs = 9_000;
    const wake = scheduler.wake({ sessionId: 'sess-1', reason: 'manual' });
    await resumeStarted;
    await scheduler.cancel({ sessionId: 'sess-1' });
    finishResume();
    await wake;
    expect(scheduler.read('sess-1')).toMatchObject({ status: 'cancelled', nextRetryAtMs: null });
    expect(states.at(-1)).toBe('cancelled');
    scheduler.dispose();
  });

  it('backs off handoff transport failures without counting them as model failures', async () => {
    let nowMs = 1_000;
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => nowMs, store: createMemoryStore().store, resume: async () => { throw new Error('transport unavailable'); } });
    const input = { sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const } };
    await scheduler.enable(input);
    nowMs = 6_000;
    await scheduler.wake({ sessionId: 'sess-1', reason: 'timer' });
    expect(scheduler.read('sess-1')).toMatchObject({ capacityFailureCount: 1, attemptCount: 1, nextRetryAtMs: 8_000 });
    nowMs = 8_000;
    await scheduler.wake({ sessionId: 'sess-1', reason: 'timer' });
    expect(scheduler.read('sess-1')).toMatchObject({ capacityFailureCount: 1, attemptCount: 2, nextRetryAtMs: 12_000 });
    scheduler.dispose();
  });

  it('manual retry bypasses Happier backoff but honors the provider timing minimum', async () => {
    let nowMs = 1_000;
    const resume = vi.fn(async () => ({ status: 'continued' as const }));
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => nowMs, store: createMemoryStore().store, resume });
    await scheduler.enable({ sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', retryAfterMs: 2_000, resetAtMs: 4_000, continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'capacity' } });
    await scheduler.cancel({ sessionId: 'sess-1' });
    await expect(scheduler.wake({ sessionId: 'sess-1', reason: 'manual' })).resolves.toEqual({ status: 'waiting' });
    expect(scheduler.read('sess-1')!.armedAtMs).toBeGreaterThan(1_000);
    expect(resume).not.toHaveBeenCalled();
    nowMs = 4_000;
    await expect(scheduler.wake({ sessionId: 'sess-1', reason: 'manual' })).resolves.toEqual({ status: 'resumed' });
    expect(resume).toHaveBeenCalledOnce();
    scheduler.dispose();
  });

  it('keeps Stop retrying across a new failed origin and resumes only on explicit retry', async () => {
    const resume = vi.fn(async () => ({ status: 'continued' as const }));
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 1_000, store: createMemoryStore().store, resume });
    const input = { sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const } };
    await scheduler.enable(input);
    await scheduler.cancel({ sessionId: 'sess-1' });
    await expect(scheduler.enable({ ...input, continuation: { ...input.continuation, interruptedOriginId: 'turn-2' } })).resolves.toMatchObject({ status: 'cancelled', nextRetryAtMs: null });
    await expect(scheduler.wake({ sessionId: 'sess-1', reason: 'timer' })).resolves.toMatchObject({ status: 'inactive' });
    expect(resume).not.toHaveBeenCalled();
    await expect(scheduler.wake({ sessionId: 'sess-1', reason: 'manual' })).resolves.toMatchObject({ status: 'resumed' });
    expect(resume).toHaveBeenCalledOnce();
    scheduler.dispose();
  });

  it('retains the capacity streak when newer user input supersedes a continuation', async () => {
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 1_000, store: createMemoryStore().store, resume: async () => ({ status: 'superseded', reason: 'newer_user_input' }) });
    const input = { sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard' as const, customResumePrompt: null, recoveryKind: 'capacity' as const } };
    await scheduler.enable(input);
    await scheduler.wake({ sessionId: 'sess-1', reason: 'manual' });
    expect(scheduler.read('sess-1')).toMatchObject({ capacityFailureCount: 1, nextRetryAtMs: null });
    await expect(scheduler.enable(input)).resolves.toMatchObject({ nextRetryAtMs: null });
    await expect(scheduler.enable({ ...input, continuation: { ...input.continuation, interruptedOriginId: 'turn-2' } })).resolves.toMatchObject({ nextRetryAtMs: 2_000 });
    scheduler.dispose();
  });

  it('does not reinterpret a predecessor completed-handoff row as an explicit Stop on a later turn', async () => {
    const { persisted, store } = createMemoryStore();
    // Before this correction, continued handoff settled through markCancelled and
    // persisted this shape, indistinguishable from the old same-occurrence cancel.
    persisted.set('sess-1', {
      v: 1, sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null,
      status: 'cancelled', issueFingerprint: 'overload:origin:turn-1', armedAtMs: 1_000,
      nextRetryAtMs: null, retryAfterMs: null, resetAtMs: null, attemptCount: 1, maxAttempts: 3, lastError: null,
      continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'capacity' },
    });
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 2_000, store, resume: async () => ({ status: 'continued' }) });
    await expect(scheduler.enable({ sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null, issueFingerprint: 'overload', continuation: { interruptedOriginId: 'turn-2', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'capacity' } })).resolves.toMatchObject({ status: 'waiting', attemptCount: 0, maxAttempts: 0, nextRetryAtMs: 3_000 });
    scheduler.dispose();
  });

  it('explicit retry retires the predecessor capacity attempt ceiling', async () => {
    const { persisted, store } = createMemoryStore();
    persisted.set('sess-1', {
      v: 1, sessionId: 'sess-1', serviceId: 'openai-codex', profileId: 'primary', groupId: null,
      status: 'exhausted', issueFingerprint: 'overload:origin:turn-1', armedAtMs: 1_000,
      nextRetryAtMs: null, retryAfterMs: null, resetAtMs: null, attemptCount: 3, maxAttempts: 3, lastError: 'max_attempts_exhausted',
      continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'capacity' },
    });
    const resume = vi.fn(async () => ({ status: 'continued' as const }));
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 2_000, store, resume });
    await expect(scheduler.wake({ sessionId: 'sess-1', reason: 'manual' })).resolves.toMatchObject({ status: 'resumed' });
    expect(resume).toHaveBeenCalledOnce();
    scheduler.dispose();
  });
  it('returns typed unsupported when no durable store is configured', async () => {
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => 1_000,
      store: null,
      resume: async () => ({ status: 'continued' }),
    });

    await expect(scheduler.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: 1_000,
      resetAtMs: null,
    })).resolves.toEqual({
      status: 'unsupported',
      nextRetryAtMs: null,
      attemptCount: 0,
      maxAttempts: 0,
    });
    expect(scheduler.read('sess-1')).toBeNull();
  });

  it('schedules a daemon-lifetime retry after both provider timing floors and resumes on timer wake', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(1_000));
      const resume = vi.fn(async () => ({ status: 'continued' as const }));
      const { store } = createMemoryStore();
      const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs: () => Date.now(),
        store,
        resume,
      });

      await expect(scheduler.enable({
        sessionId: 'sess-1',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'main',
        issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
        retryAfterMs: 60_000,
        resetAtMs: 3_000,
      })).resolves.toMatchObject({
        status: 'waiting',
        nextRetryAtMs: 61_000,
        attemptCount: 0,
        maxAttempts: 0,
      });

      await vi.advanceTimersByTimeAsync(59_999);
      expect(resume).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(resume).toHaveBeenCalledTimes(1);
      expect(scheduler.read('sess-1')).toMatchObject({
        status: 'cancelled',
        nextRetryAtMs: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reschedules when the session resume callback fails', async () => {
    let nowMs = 1_000;
    const resume = vi.fn(async () => {
      throw new Error('respawn failed');
    });
    const { store } = createMemoryStore();
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs,
      store,
      baseBackoffMs: 1_000,
      maxBackoffMs: 10_000,
      resume,
    });

    await scheduler.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: null,
      resetAtMs: null,
    });

    nowMs = 2_000;
    await expect(scheduler.wake({ sessionId: 'sess-1', reason: 'timer' })).resolves.toEqual({ status: 'waiting' });
    expect(resume).toHaveBeenCalledTimes(1);
    expect(scheduler.read('sess-1')).toMatchObject({
      status: 'waiting',
      attemptCount: 1,
      nextRetryAtMs: 4_000,
      lastError: 'respawn failed',
    });
  });

  it('coalesces repeated reports for the same session without resetting attempts', async () => {
    let nowMs = 1_000;
    const { store } = createMemoryStore();
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs,
      store,
      resume: async (): Promise<{ status: 'continued' }> => {
        throw new Error('still throttled');
      },
    });

    await scheduler.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: 1_000,
      resetAtMs: null,
    });

    nowMs = 2_000;
    await scheduler.wake({ sessionId: 'sess-1', reason: 'manual' });
    expect(scheduler.read('sess-1')).toMatchObject({
      attemptCount: 1,
    });

    await scheduler.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: 60_000,
      resetAtMs: null,
    });

    expect(scheduler.read('sess-1')).toMatchObject({
      attemptCount: 1,
      maxAttempts: 0,
    });
  });

  it('starts a fresh retry when the reported temporary throttle fingerprint changes', async () => {
    let nowMs = 1_000;
    const { store } = createMemoryStore();
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs,
      store,
      resume: async (): Promise<{ status: 'continued' }> => {
        throw new Error('still throttled');
      },
    });

    await scheduler.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: 1_000,
      resetAtMs: null,
    });

    nowMs = 2_000;
    await scheduler.wake({ sessionId: 'sess-1', reason: 'manual' });
    expect(scheduler.read('sess-1')).toMatchObject({
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      attemptCount: 1,
    });

    nowMs = 2_500;
    await scheduler.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'secondary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:secondary',
      retryAfterMs: 500,
      resetAtMs: null,
    });

    expect(scheduler.read('sess-1')).toMatchObject({
      serviceId: 'openai-codex',
      profileId: 'secondary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:secondary',
      attemptCount: 0,
      nextRetryAtMs: 3_000,
    });
  });

  it('hydrates waiting retries from a durable store after daemon restart', async () => {
    let nowMs = 1_000;
    const { persisted, store } = createMemoryStore();

    const first = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs,
      store,
      resume: async () => ({ status: 'continued' }),
    });

    await first.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: 1_000,
      resetAtMs: null,
    });

    expect(persisted.get('sess-1')).toMatchObject({
      status: 'waiting',
      nextRetryAtMs: 2_000,
    });

    const resume = vi.fn(async () => ({ status: 'continued' as const }));
    nowMs = 2_000;
    const second = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs,
      store,
      resume,
    });

    expect(second.hydrate()).toHaveLength(1);
    await expect(second.wake({ sessionId: 'sess-1', reason: 'manual' })).resolves.toEqual({ status: 'resumed' });
    expect(resume).toHaveBeenCalledOnce();
    expect(persisted.get('sess-1')).toMatchObject({
      status: 'cancelled',
      nextRetryAtMs: null,
    });
  });

  it('goes on with a limit wait whose try ended with its daemon', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'temporary-throttle-cut-off-'));
    try {
      const createStore = () => createRecoveryIntentFileStore<ConnectedServiceTemporaryThrottleRetryIntent>(join(directory, 'intents.json'));
      const cutOff = vi.fn(async () => await new Promise<never>(() => {}));
      const first = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 1_000, store: createStore(), resume: cutOff });
      await first.enable({
        sessionId: 'sess-1',
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'main',
        issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
        retryAfterMs: 0,
        resetAtMs: null,
        continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'usage_limit' },
      });
      void first.wake({ sessionId: 'sess-1', reason: 'manual' });
      await expect.poll(() => cutOff).toHaveBeenCalledOnce();
      first.dispose();

      const resume = vi.fn(async () => ({ status: 'continued' as const }));
      const second = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => 2_000, store: createStore(), resume });
      second.hydrate({ schedule: false });
      await second.resumeUsageLimitWaits();
      await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce(), { timeout: 3_000 });
      second.dispose();
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it.each([
    { recoveryKind: 'capacity', interruptedDispatch: true },
    { recoveryKind: 'capacity', interruptedDispatch: false },
    { recoveryKind: 'temporary_throttle', interruptedDispatch: false },
  ] as const)('leaves a restored $recoveryKind retry manual-only (dispatch interrupted: $interruptedDispatch)', async ({ recoveryKind, interruptedDispatch }) => {
    const directory = await mkdtemp(join(tmpdir(), 'temporary-throttle-restored-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
    const createStore = () => createRecoveryIntentFileStore<ConnectedServiceTemporaryThrottleRetryIntent>(join(directory, 'intents.json'));
    let nowMs = 1_000;
    let metadata: Record<string, unknown> = {};
    const onStateChange = (_: string, intent: ConnectedServiceTemporaryThrottleRetryIntent | null, previous: ConnectedServiceTemporaryThrottleRetryIntent | null) => {
      metadata = projectTemporaryThrottleRecoveryMetadata(metadata, intent, previous);
    };
    const interrupted = vi.fn(async () => await new Promise<never>(() => {}));
    const first = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => nowMs, store: createStore(), resume: interrupted, onStateChange });
    onTestFinished(() => first.dispose());
    const sessionId = 'sess-1';
    const retryAtMs = 61_000;
    await first.enable({
      sessionId, serviceId: 'openai-codex', profileId: 'primary', groupId: null,
      issueFingerprint: 'temporary-throttle:openai-codex:primary', retryAfterMs: 60_000,
      continuation: { interruptedOriginId: 'turn-1', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind },
    });
    if (interruptedDispatch) {
      nowMs = retryAtMs;
      void first.wake({ sessionId, reason: 'manual' });
      await expect.poll(() => interrupted).toHaveBeenCalledOnce();
    }
    expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject(interruptedDispatch
      ? { status: 'checking', nextCheckAtMs: null }
      : { status: 'waiting', nextCheckAtMs: retryAtMs });
    first.dispose();

    const resume = vi.fn(async () => ({ status: 'continued' as const }));
    const second = new ConnectedServiceTemporaryThrottleRetryScheduler({ nowMs: () => nowMs, store: createStore(), resume, onStateChange });
    onTestFinished(() => second.dispose());
    second.hydrate({ schedule: false });
    await second.resumeUsageLimitWaits();
    expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'cancelled', nextCheckAtMs: null });
    expect(resume).not.toHaveBeenCalled();

    if (nowMs < retryAtMs) {
      await expect(second.wake({ sessionId, reason: 'manual' })).resolves.toEqual({ status: 'waiting' });
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting', nextCheckAtMs: retryAtMs });
      expect(resume).not.toHaveBeenCalled();
      nowMs = retryAtMs;
    }
    await expect(second.wake({ sessionId, reason: 'manual' })).resolves.toEqual({ status: 'resumed' });
    expect(resume).toHaveBeenCalledOnce();
  });

  it('keeps duplicate reports for one interrupted turn deduplicated but rearms a later turn', async () => {
    let nowMs = 1_000;
    const { store } = createMemoryStore();
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => nowMs,
      store,
      resume: async () => ({ status: 'continued' }),
    });
    const base = {
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: 60_000,
      resetAtMs: null,
    } as const;
    const firstContinuation = {
      interruptedOriginId: 'turn-1',
      resumePromptMode: 'standard' as const,
      customResumePrompt: null,
      recoveryKind: 'temporary_throttle' as const,
    };
    await scheduler.enable({ ...base, continuation: firstContinuation });
    await scheduler.cancel({ sessionId: 'sess-1' });

    await expect(scheduler.enable({ ...base, continuation: firstContinuation })).resolves.toMatchObject({
      status: 'cancelled',
    });

    nowMs = 2_000;
    await expect(scheduler.enable({
      ...base,
      continuation: { ...firstContinuation, interruptedOriginId: 'turn-2' },
    })).resolves.toMatchObject({ status: 'waiting', attemptCount: 0 });
    expect(scheduler.read('sess-1')).toMatchObject({
      continuation: { interruptedOriginId: 'turn-2' },
    });
  });

  it('removes a recovery superseded by newer user input', async () => {
    const { store } = createMemoryStore();
    const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
      nowMs: () => 1_000,
      store,
      resume: async () => ({ status: 'superseded', reason: 'newer_user_input' }),
    });
    await scheduler.enable({
      sessionId: 'sess-1',
      serviceId: 'openai-codex',
      profileId: 'primary',
      groupId: 'main',
      issueFingerprint: 'temporary-throttle:openai-codex:main:primary',
      retryAfterMs: 0,
      resetAtMs: null,
      continuation: {
        interruptedOriginId: 'turn-1',
        resumePromptMode: 'standard',
        customResumePrompt: null,
        recoveryKind: 'temporary_throttle',
      },
    });

    await expect(scheduler.wake({ sessionId: 'sess-1', reason: 'manual' }))
      .resolves.toEqual({ status: 'superseded' });
    expect(scheduler.read('sess-1')).toBeNull();
  });
});
