import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { createConnectedServiceContinuationMessageDispatcher } from '../continuation/createConnectedServiceContinuationMessageDispatcher';
import { createRuntimeAuthRecoverySchedulerForDaemon } from './createRuntimeAuthRecoverySchedulerForDaemon';
import type { ConnectedServiceRuntimeFailureClassification } from './types';

const sessionId = 'pool-session';
const classification: ConnectedServiceRuntimeFailureClassification = {
  kind: 'usage_limit',
  serviceId: 'happier.agent.codex/openai-codex',
  profileId: 'first',
  groupId: 'pool',
  resetsAtMs: null,
  planType: null,
  rateLimits: null,
  source: 'structured_provider_error',
};

async function fixture(onRecover?: (attemptId: string) => Promise<unknown>) {
  const activeServerDir = await mkdtemp(join(tmpdir(), 'input-continuation-'));
  let source: object | null = {};
  const listeners = new Set<() => void>();
  const sessionEndListeners = new Set<(reason: 'session_archived' | 'session_deleted') => void>();
  const open = () => createRuntimeAuthRecoverySchedulerForDaemon({
    activeServerDir,
    nowMs: () => 1_000,
    recover: async ({ interruptedOriginId }) => onRecover && interruptedOriginId
      ? await onRecover(interruptedOriginId) : { status: 'pool_used_up' },
    readInputReportSource: () => source,
    subscribeInputSessionEnd: (_sessionId: string, listener: (reason: 'session_archived' | 'session_deleted') => void) => {
      sessionEndListeners.add(listener);
      return () => { sessionEndListeners.delete(listener); };
    },
    subscribeInputReportSource: (_sessionId: string, listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  let scheduler = open();
  onTestFinished(async () => {
    scheduler.dispose();
    // The store can still be finishing its last write.
    await rm(activeServerDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return {
    get scheduler() { return scheduler; },
    recovery: (attemptId: string) => ({
      armedAtMs: 1_000, isCurrent: () => true, readActiveTurnId: () => null,
      recordLocalId: (localId: string, endedReason?: string) =>
        scheduler.recordInputContinuation({ sessionId, attemptId, localId, endedReason }),
    }),
    read: (inputLocalId: string, options: { waitingKnown?: true; failureOccurredAt?: number } = {}) => scheduler.readInputContinuation({
      sessionId, inputLocalId, signal: new AbortController().signal, ...options,
    }),
    report: async (inputLocalId: string, failure = classification) => {
      const report = await scheduler.beginClassifiedFailure({
        sessionId, inputLocalId, reportId: String(failure.rejectedInput?.occurredAt ?? inputLocalId),
        classification: failure, usageLimitContinuation: inputLocalId !== 'original',
      });
      if (!report.attemptId) throw new Error('Expected an admitted recovery');
      return { ...report, attemptId: report.attemptId };
    },
    markDelivered: (attemptId: string, failure = classification) => scheduler.markAwaitingProviderOutcomeProofByKey({
      sessionId, serviceId: failure.serviceId, profileId: failure.profileId, groupId: failure.groupId,
      expectedAttemptId: attemptId, result: { status: 'continuation_enqueued' },
    }),
    settle: (attemptId: string, preservePoolWait: boolean, result: unknown = { status: 'pool_used_up' }) => scheduler.settleResultByKey({
      sessionId, serviceId: classification.serviceId, profileId: classification.profileId, groupId: classification.groupId,
      expectedAttemptId: attemptId, result, classificationResetsAtMs: null,
      classificationFailureKind: 'usage_limit', preservePoolWait,
    }),
    restart: () => {
      scheduler.dispose();
      source = null;
      scheduler = open();
    },
    startProcess: () => { source = {}; },
    endSession: (reason: 'session_archived' | 'session_deleted') => {
      for (const listener of sessionEndListeners) listener(reason);
    },
    endProcess: () => {
      source = null;
      for (const listener of listeners) listener();
    },
  };
}

describe('reading the continuation of an accepted input', () => {
  it('waits across failure publication and follows two inputs across a restart', async () => {
    const f = await fixture();
    let answered = false;
    const firstAnswer = f.read('original').then(value => {
      answered = true;
      return value;
    });
    await Promise.resolve();
    expect(answered).toBe(false);

    async function send(inputLocalId: string, failure: ConnectedServiceRuntimeFailureClassification) {
      const report = await f.report(inputLocalId, failure);
      const attemptId = report.attemptId;
      const dispatcher = createConnectedServiceContinuationMessageDispatcher({
        credentials: { token: 'test', encryption: null },
        sendMessage: async input => {
          if (!input.localId || !input.beforeContinuationAdmission || !await input.beforeContinuationAdmission(input.localId)) {
            throw new Error('Continuation custody must precede sending');
          }
          expect(f.scheduler.readForSession(sessionId).some(intent => intent.inputContinuations
            ?.some(link => link.inputKey === JSON.stringify([inputLocalId, null]) && link.localId === input.localId))).toBe(true);
          return { ok: true, sessionId, localId: input.localId, waited: false };
        },
      });
      const result = await dispatcher.enqueueInterruptedOriginContinuation({
        sessionId, attemptId, interruptedOriginId: inputLocalId,
        interruption: 'provider_failed_turn', resumePromptMode: 'standard',
        runtimeAuthRecovery: f.recovery(attemptId),
      });
      expect(await f.markDelivered(attemptId, failure)).toMatchObject({ status: 'resumed_awaiting_proof' });
      return result;
    }

    const first = await send('original', classification);
    if (first.status !== 'enqueued') throw new Error('Expected the first continuation');
    expect(await firstAnswer).toEqual({ kind: 'continued', localId: first.localId });
    const second = await send(first.localId, { ...classification, profileId: 'second' });
    if (second.status !== 'enqueued') throw new Error('Expected the second continuation');
    const third = await send(second.localId, { ...classification, profileId: 'first' });
    if (third.status !== 'enqueued') throw new Error('Expected the third continuation');
    f.restart();
    expect(await f.read(second.localId)).toEqual({ kind: 'continued', localId: third.localId });
    expect(await f.read('original')).toEqual({ kind: 'continued', localId: first.localId });
    expect(await f.read(first.localId)).toEqual({ kind: 'continued', localId: second.localId });
  });

  it('lets the restored owner withdraw a reservation saved before Pending was called', async () => {
    const f = await fixture(async attemptId => {
      expect(await f.scheduler.recordInputContinuation({
        sessionId, attemptId, localId: 'reserved-input', endedReason: 'suppressed_newer_user_input',
      })).toBe(true);
      return { status: 'continuation_cancelled' };
    });
    const report = await f.report('original');
    await f.scheduler.recordInputContinuation({ sessionId, attemptId: report.attemptId, localId: 'reserved-input' });
    f.restart();
    const answer = f.read('original');
    f.scheduler.hydrate();
    expect(await answer).toEqual({ kind: 'ended', reason: 'suppressed_newer_user_input' });
  });

  it.each([
    { preservePoolWait: false, answer: { kind: 'ended', reason: 'pool_used_up' } },
    { preservePoolWait: true, answer: { kind: 'waiting' } },
  ])('projects the existing exhausted pool disposition ($preservePoolWait)', async ({ preservePoolWait, answer }) => {
    const f = await fixture();
    const read = f.read('original');
    const report = await f.report('original');
    await f.settle(report.attemptId, preservePoolWait);
    expect(await read).toEqual(answer);
  });

  it.each([
    { status: 'quota_proof_unavailable', retryAtMs: 60_000 },
    { status: 'no_eligible_member', groupExhausted: true, excluded: [{ profileId: 'second', reason: 'credential_unavailable' }] },
  ])('keeps the query open during the %s recheck', async result => {
    const f = await fixture();
    const report = await f.report('original');
    await f.settle(report.attemptId, true, result);
    const read = f.read('original');
    await f.scheduler.cancelExact({ sessionId, attemptId: report.attemptId });
    expect(await read).toEqual({ kind: 'ended', reason: 'usage_limit_recovery_cancelled' });
  });

  it.each(['session_stopped', 'auto_switch_disabled'] as const)('ends a known reset wait on %s', async reason => {
    const f = await fixture(async () => ({ status: 'switch_attempted', result: { status: 'auto_switch_disabled' } }));
    const { attemptId } = await f.report('original');
    await f.settle(attemptId, true);
    const following = f.read('original', { waitingKnown: true });
    if (reason === 'session_stopped') await f.scheduler.cancel({ sessionId, reason });
    else await f.scheduler.wake({ sessionId, attemptId, reason: 'manual' });
    expect(await following).toEqual({ kind: 'ended', reason });
  });

  it.each([
    { resumePromptMode: 'standard', reason: 'session_archived' },
    { resumePromptMode: 'standard', reason: 'session_input_invalid' },
    { resumePromptMode: 'off', reason: 'resume_prompt_off' },
  ] as const)('ends with $reason when recovery cannot send a prompt', async ({ resumePromptMode, reason }) => {
    const f = await fixture();
    const report = await f.report('original');
    const attemptId = report.attemptId;
    const following = f.read('original');
    const dispatcher = createConnectedServiceContinuationMessageDispatcher({
      credentials: { token: 'test', encryption: null },
      sendMessage: async input => {
        if (reason === 'session_archived') return { ok: false, code: reason };
        if (reason === 'session_input_invalid') {
          expect(await input.beforeContinuationAdmission?.(input.localId)).toBe(true);
          return { ok: false, code: 'admission_rejected', message: 'Admission refused',
            admissionResult: { status: 'rejected', code: reason } };
        }
        expect(input.pendingAdmissionMode).toBe('queued_user_input_only');
        return { ok: true, sessionId, localId: input.localId, waited: false, suppressed: true };
      },
    });
    const send = dispatcher.enqueueInterruptedOriginContinuation({
      sessionId, attemptId, interruptedOriginId: 'original',
      interruption: 'provider_failed_turn', resumePromptMode,
      runtimeAuthRecovery: f.recovery(attemptId),
    });
    if (resumePromptMode === 'standard') await expect(send).rejects.toThrow('continuation_prompt_send_failed');
    else await send;
    expect(await following).toEqual({ kind: 'ended', reason });
  });

  it('answers none for a Session without a pool', async () => {
    const f = await fixture();
    f.endProcess();
    expect(await f.read('unpooled')).toEqual({ kind: 'none' });
  });

  it('ends a judged recovery when the Session process exits and no recovery work is due', async () => {
    const f = await fixture();
    const abort = new AbortController();
    await f.report('original');
    const outcome = f.scheduler.readInputContinuation({ sessionId, inputLocalId: 'original', signal: abort.signal })
      .catch(() => null);
    f.endProcess();
    queueMicrotask(() => queueMicrotask(() => abort.abort()));
    expect(await outcome).toEqual({ kind: 'ended', reason: 'session_stopped' });
  });

  it('lets an in-flight recovery replace the process after exit', async () => {
    const f = await fixture();
    const finish = f.scheduler.trackInputFailureReport({ sessionId, inputLocalId: 'original' });
    const report = await f.report('original');
    const read = f.read('original');
    f.endProcess();
    expect(await f.scheduler.recordInputContinuation({
      sessionId, attemptId: report.attemptId, localId: 'replacement-input',
    })).toBe(true);
    await f.markDelivered(report.attemptId);
    finish({ kind: 'none' });
    expect(await read).toEqual({ kind: 'continued', localId: 'replacement-input' });
  });

  it('returns the scheduled recovery refusal after the Session process exits', async () => {
    const f = await fixture(async () => ({ status: 'recovery_superseded', reason: 'source_tuple_unavailable' }));
    const report = await f.report('original');
    await f.settle(report.attemptId, true, { status: 'quota_proof_unavailable', retryAtMs: 60_000 });
    const outcome = f.read('original');
    f.endProcess();
    await f.scheduler.wake({ sessionId, attemptId: report.attemptId, reason: 'manual' });
    await expect(outcome).resolves.toEqual({ kind: 'ended', reason: 'source_tuple_unavailable' });
  });

  it.each(['report', 'wake'] as const)('follows an admitted input when a multi-provider %s retires the record', async route => {
    let localId = '';
    async function switchProvider(attemptId: string) {
      const dispatch = createConnectedServiceContinuationMessageDispatcher({
        credentials: { token: 'test', encryption: null },
        sendMessage: async input => {
          expect(await input.beforeContinuationAdmission?.(input.localId)).toBe(true);
          return { ok: true, sessionId, localId: input.localId, waited: false };
        },
      });
      const sent = await dispatch.enqueueInterruptedOriginContinuation({
        sessionId, attemptId, interruptedOriginId: 'original',
        interruption: 'provider_failed_turn', resumePromptMode: 'standard',
        runtimeAuthRecovery: f.recovery(attemptId),
      });
      if (sent.status !== 'enqueued') throw new Error('Expected an admitted continuation');
      localId = sent.localId;
      return { status: 'multi_provider_pool_switched', continuationLocalId: localId };
    }
    const f = await fixture(switchProvider);
    const abort = new AbortController();
    const outcome = f.scheduler.readInputContinuation({
      sessionId, inputLocalId: 'original', signal: abort.signal,
    }).catch(() => null);
    const report = await f.report('original');
    if (route === 'wake') await f.scheduler.wake({ sessionId, attemptId: report.attemptId, reason: 'manual' });
    else await f.settle(report.attemptId, false, await switchProvider(report.attemptId));
    expect(f.scheduler.readForSession(sessionId)).toHaveLength(0);
    abort.abort();
    expect(await outcome).toEqual({ kind: 'continued', localId });
    expect(await f.read('original')).toEqual({ kind: 'continued', localId });
  });

  it.each(['continued', 'cancelled'] as const)('follows a known reset wait across a restart until %s', async final => {
    const f = await fixture(async attemptId => {
      await f.scheduler.recordInputContinuation({ sessionId, attemptId, localId: 'reset-input' });
      return { status: 'continuation_enqueued' };
    });
    const report = await f.report('original');
    await f.settle(report.attemptId, true);
    expect(await f.read('original')).toEqual({ kind: 'waiting' });
    const waitKnown = { waitingKnown: true } as const;
    const beforeRestart = expect(f.read('original', waitKnown)).rejects.toMatchObject({ name: 'AbortError' });
    f.restart();
    await beforeRestart;
    const following = f.read('original', waitKnown);
    if (final === 'cancelled') {
      await f.scheduler.cancelExact({ sessionId, attemptId: report.attemptId });
      expect(await following).toEqual({ kind: 'ended', reason: 'usage_limit_recovery_cancelled' });
    } else {
      await f.scheduler.wake({ sessionId, attemptId: report.attemptId, reason: 'manual' });
      expect(await following).toEqual({ kind: 'continued', localId: 'reset-input' });
    }
  });

  it.each(['session_archived', 'session_deleted'] as const)('ends a known reset wait on %s', async reason => {
    const f = await fixture();
    const report = await f.report('original');
    await f.settle(report.attemptId, true);
    expect(await f.read('original')).toEqual({ kind: 'waiting' });
    const answer = Promise.race([
      f.read('original', { waitingKnown: true }),
      new Promise(resolve => setImmediate(() => resolve('still waiting'))),
    ]);
    f.endSession(reason);
    expect(await answer).toEqual({ kind: 'ended', reason });
  });

  it('waits for two exact releases of the same input, including a reservation restored before release', async () => {
    const releasing = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const f = await fixture(async () => {
      releasing.resolve();
      await released.promise;
      return { status: 'continuation_enqueued', continuationLocalId: 'original' };
    });
    const first = { ...classification, rejectedInput: { localId: 'original', occurredAt: 100 } };
    const firstReport = await f.report('original', first);
    await f.scheduler.recordInputContinuation({ sessionId, attemptId: firstReport.attemptId, localId: 'original' });
    expect(f.scheduler.readForSession(sessionId)[0]?.inputContinuations).toEqual([{ inputKey: '["original",100]', localId: 'original' }]);
    f.restart();
    let returnedBeforeRelease = false;
    const restored = f.read('original', { failureOccurredAt: 100 }).then(result => {
      returnedBeforeRelease = true;
      return result;
    });
    const wake = f.scheduler.wake({ sessionId, attemptId: firstReport.attemptId, reason: 'manual' });
    await releasing.promise;
    expect(returnedBeforeRelease).toBe(false);
    released.resolve();
    await wake;
    await expect(restored).resolves.toEqual({ kind: 'continued', localId: 'original' });

    f.startProcess();
    const abort = new AbortController();
    onTestFinished(() => abort.abort());
    let answered = false;
    const following = f.scheduler.readInputContinuation({
      sessionId, inputLocalId: 'original', failureOccurredAt: 200, signal: abort.signal,
    }).then(value => {
      answered = true;
      return value;
    }, () => null);
    await Promise.resolve();
    expect(answered).toBe(false);

    const second = { ...classification, profileId: 'second', rejectedInput: { localId: 'original', occurredAt: 200 } };
    const secondReport = await f.report('original', second);
    expect(secondReport.attemptId).not.toBe(firstReport.attemptId);
    await f.scheduler.recordInputContinuation({ sessionId, attemptId: secondReport.attemptId, localId: 'original' });
    expect(answered).toBe(false);
    await f.markDelivered(secondReport.attemptId, second);
    await expect(following).resolves.toEqual({ kind: 'continued', localId: 'original' });
  });

  it.each(['off', 'standard'] as const)('delivers with resume mode %s when recording fails', async resumePromptMode => {
    const dispatch = createConnectedServiceContinuationMessageDispatcher({
      credentials: { token: 'test', encryption: null },
      sendMessage: async input => {
        if (input.beforeContinuationAdmission && !await input.beforeContinuationAdmission(input.localId)) {
          return { ok: true, sessionId, localId: input.localId, waited: false, suppressed: true };
        }
        expect(input.pendingAdmissionMode).toBe(resumePromptMode === 'off' ? 'queued_user_input_only' : 'continuation_if_no_queued_user_input');
        return { ok: true, sessionId, localId: input.localId, waited: false };
      },
    });
    const result = await dispatch.enqueueInterruptedOriginContinuation({
      sessionId, attemptId: 'attempt', interruptedOriginId: 'original',
      interruption: 'provider_failed_turn', resumePromptMode,
      runtimeAuthRecovery: {
        armedAtMs: 1_000, isCurrent: () => true, readActiveTurnId: () => null,
        recordLocalId: async () => {
          if (resumePromptMode === 'off') throw new Error('disk write failed');
          return false;
        },
      },
    });
    expect(result.status).toBe(resumePromptMode === 'off' ? 'disabled' : 'enqueued');
  });

  it('sends nothing when Cancel wins while the continuation is recorded', async () => {
    let current = true;
    let admitted: boolean | undefined;
    const dispatch = createConnectedServiceContinuationMessageDispatcher({
      credentials: { token: 'test', encryption: null },
      sendMessage: async input => {
        admitted = await input.beforeContinuationAdmission?.(input.localId);
        return { ok: true, sessionId, localId: input.localId, waited: false, ...(admitted ? {} : { suppressed: true as const }) };
      },
    });
    const result = await dispatch.enqueueInterruptedOriginContinuation({
      sessionId, attemptId: 'attempt', interruptedOriginId: 'original',
      interruption: 'provider_failed_turn', resumePromptMode: 'standard',
      runtimeAuthRecovery: {
        armedAtMs: 1_000, isCurrent: () => current, readActiveTurnId: () => null,
        recordLocalId: async () => {
          current = false;
          return false;
        },
      },
    });
    expect(admitted).toBe(false);
    expect(result.status).not.toBe('enqueued');
  });

  it('keeps the active attempt when a live report repeats a reserved input', async () => {
    const started = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const f = await fixture(async () => {
      started.resolve();
      await resumed.promise;
      return { status: 'continuation_enqueued', continuationLocalId: 'original' };
    });
    const first = await f.report('original');
    const wake = f.scheduler.wake({ sessionId, attemptId: first.attemptId, reason: 'manual' });
    try {
      await started.promise;
      await f.scheduler.recordInputContinuation({ sessionId, attemptId: first.attemptId, localId: 'original' });
      const duplicate = await f.scheduler.beginClassifiedFailure({ sessionId, inputLocalId: 'original',
        reportId: 'duplicate-report', classification });
      expect(duplicate.attemptId).toBe(first.attemptId);
    } finally {
      resumed.resolve();
      await wake;
    }
  });

  it('keeps the same-id release separate from a later accepted failure even after restart', async () => {
    const f = await fixture();
    const refusal = { ...classification, rejectedInput: { localId: 'original', occurredAt: 100 } };
    const acceptedFailure = { ...classification, profileId: 'second', runtimeIssueFingerprint: 'usage-limit:codex:turn-2:200:no-reset' };
    for (const [failure, localId] of [[refusal, 'original'], [acceptedFailure, 'continuation-2']] as const) {
      const report = await f.report('original', failure);
      await f.scheduler.recordInputContinuation({ sessionId, attemptId: report.attemptId, localId });
      await f.markDelivered(report.attemptId, failure);
    }
    f.restart();
    expect(await f.read('original', { failureOccurredAt: 100 })).toEqual({ kind: 'continued', localId: 'original' });
    expect(await f.read('original', { failureOccurredAt: 200 })).toEqual({ kind: 'continued', localId: 'continuation-2' });
  });

  it('reports the reason when the exact Pending release is refused', async () => {
    const f = await fixture();
    const failure = { ...classification, rejectedInput: { localId: 'original', occurredAt: 100 } };
    const report = await f.report('original', failure);
    const following = f.read('original', { failureOccurredAt: 100 });
    await f.scheduler.recordInputContinuation({ sessionId, attemptId: report.attemptId, localId: 'original' });
    await f.scheduler.recordInputContinuation({ sessionId, attemptId: report.attemptId, localId: 'original', endedReason: 'action-conflict' });
    await f.markDelivered(report.attemptId);
    expect(await following).toEqual({ kind: 'ended', reason: 'action-conflict' });
  });

  it('settles when the Session process ends before the report', async () => {
    const f = await fixture();
    const answer = f.read('original');
    f.endProcess();
    expect(await answer).toEqual({ kind: 'none' });
  });
});
