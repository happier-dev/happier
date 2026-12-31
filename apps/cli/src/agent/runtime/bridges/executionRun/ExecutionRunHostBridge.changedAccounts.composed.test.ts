import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { ExecutionRunGetResponseSchema, ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema, isExecutionRunActive, readBackendTargetRefV2 } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createConnectedServicePredictiveSwitchGuard } from '@/daemon/connectedServices/accountGroups/switching/connectedServicePredictiveSwitchGuard';
import { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { createConnectedServiceSwitchDeferralQueue } from '@/daemon/connectedServices/sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import { waitForSessionRunnerChildTurns } from '@/daemon/plannedRunnerRestart/waitForSessionRunnerChildTurns';
import { ConnectedServiceSpawnNoEligibleMemberError } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { prepareSessionRunnerRestartAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import * as nativeProcessBoundary from '@/plugins/runtime/invocation/services/exec';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { RUNNER_REPLACEMENT_RUN_LIST_REQUEST } from './executionRunBridgeContract';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

const RUN = 'run-with-pool';
const RESTING_RUN = 'second-kept-run';
const CONVERSATION = 'pool-conversation';

/** The person's pool as the daemon sees it: every change gives it a new generation. */
function createPool() {
    let generation = 1;
    let active: string | null = 'first account';
    let opened = 0;
    const used: string[] = [];
    return {
        used,
        change(next: string | null) { active = next; generation += 1; },
        isCurrent: () => opened === generation,
        open() {
            if (!active) {
                const error = new ConnectedServiceSpawnNoEligibleMemberError([], 'happier.agent.codex/openai-codex');
                return { refused: { ok: false as const, errorCode: error.code, errorMessage: error.code,
                    ...(error.failureCause ? { failureCause: error.failureCause } : {}) } };
            }
            used.push(active);
            opened = generation;
            return {};
        },
    };
}

/** A person's background Agent that answered once and now waits, on the accounts of their pool. */
async function withIdleRun(pool: Pick<ReturnType<typeof createPool>, 'open' | 'isCurrent'>, act: (run: Readonly<{
    native: ReturnType<typeof createNativeSessionBoundary>;
    restingNative: ReturnType<typeof createNativeSessionBoundary>;
    freshNative: ReturnType<typeof createNativeSessionBoundary>;
    start(signal: AbortSignal): Promise<unknown>;
    restart(input: Readonly<{
        signal: AbortSignal;
        accountSwitch?: true;
        observedRuns: () => void;
        beforeAdmission?: () => Promise<void>;
        admissionReleased?: () => void;
        beforeSignal: () => Promise<void>;
    }>): ReturnType<typeof requestPlannedRunnerRestart>;
    write(text: string, requestedAction?: PendingRequestedActionV1, runId?: string, localId?: string): Promise<void>;
    withdraw(localId: string): Promise<void>;
    rows(runId?: string): Promise<unknown>;
    activeRuns(forReplacement?: boolean): Promise<string[]>;
    waitForReplacement(signal: AbortSignal, acknowledgeBoundary: () => void): ReturnType<typeof waitForSessionRunnerChildTurns>;
    resume(): Promise<unknown>;
    holdRestart(signal: AbortSignal): ReturnType<typeof prepareSessionRunnerRestartAdmission>;
    onPendingChange(notify: () => void): () => void;
    replaceSessionHost(): Promise<void>;
    read(runId?: string): Promise<ReturnType<typeof ExecutionRunGetResponseSchema.parse>['run']>;
}>) => Promise<void>, options: Readonly<{
    secondRun?: true;
    afterCancel?: () => Promise<void>;
    beforeBackupClaim?: () => Promise<void>;
    beforeRunPendingList?: (localIds: readonly string[]) => Promise<void>;
    beforeBackupOpen?: () => Promise<void>;
    scheduleAcceptance?: Parameters<typeof createNativeSessionBoundary>[1];
    runInputLookupUnavailable?: (localId: string) => Promise<boolean>;
}> = {}) {
    const native = createNativeSessionBoundary(() => CONVERSATION, options.scheduleAcceptance);
    const restingNative = createNativeSessionBoundary(() => RESTING_RUN);
    const freshNative = createNativeSessionBoundary();
    let startingFreshRun = false;
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, steer: true, verifiedRunPendingSender: 'authenticatedAccount',
        connectedAccounts: pool.open, connectedAccountsCurrent: pool.isCurrent,
        runInputLookupUnavailable: options.runInputLookupUnavailable,
        beforeRunPendingList: options.beforeRunPendingList,
        beforeRunPendingClaimAck: async () => {
            if (native.opens.length === 2) await options.beforeBackupClaim?.();
        },
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(async request => {
                if (startingFreshRun && request.kind !== 'resume') return await freshNative.open(request);
                if (request.kind === 'resume' && request.providerSessionId === RESTING_RUN) return await restingNative.open(request);
                if (native.opens.length === 1) await options.beforeBackupOpen?.();
                const runtime = await native.open(request);
                const afterCancel = options.afterCancel;
                if (!afterCancel) return runtime;
                return { ...runtime, async cancel(input) {
                    const result = await runtime.cancel(input);
                    if (result.status === 'requested') await afterCancel();
                    return result;
                } };
            });
            const agentId = `${agentIdentity.pluginId}/${agentIdentity.localId}`;
            const backendTarget = { kind: 'builtInAgent' as const, agentId };
            const retain = async (id: string, conversation: string) => await retainExecutionRunState({
                runId: id, callId: `call-${id}`, sidechainId: `side-${id}`, sessionId: 'admitted-session',
                depth: 0, intent: 'agent', backendTarget, backendId: agentId, instructions: '', permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                launch: { cwd: directory, connectedServicesSelection: { v: 2, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' } } } },
                resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: conversation },
                inputTurns: { occurrenceId: 'first', last: { turnId: 'first', inputIds: ['first'], state: 'completed' } }, latestToolResult: 'Done.' });
            await retain(RUN, CONVERSATION);
            leaveMessage(RUN, 'before the change');
            if (options.secondRun) {
                await retain(RESTING_RUN, RESTING_RUN);
                leaveMessage(RESTING_RUN, 'make B ready');
            }
        },
        run: async fixture => {
            const url = (runId: string) => `${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${runId}/pending`;
            const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' };
            const holdRestart = (signal: AbortSignal) => prepareSessionRunnerRestartAdmission({ expectedPid: process.pid, signal,
                onHold: attempt => { fixture.trackedSessions[0]!.plannedRestartAdmission = attempt; },
                callRpc: (request, requestSignal) => fixture.rpc.invokeLocal(
                    SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request, { signal: requestSignal }),
            });
            await act({
                native,
                restingNative,
                freshNative,
                start: (signal) => {
                    startingFreshRun = true;
                    return fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
                        sessionId: fixture.session.sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
                        instructions: 'Start on the running program.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                        runClass: 'bounded', ioMode: 'request_response', modelSelection: null, connectedServices: null,
                    }, { signal, verifiedPeerAuthority: 'present_user' });
                },
                restart: input => {
                    const tracked = fixture.trackedSessions[0]!;
                    return requestPlannedRunnerRestart({
                        sessionId: fixture.session.sessionId, tracked, reason: 'version_runtime_refresh',
                        deferral: input.accountSwitch ? {
                            kind: 'connected_service_switch', source: 'automatic', policy: 'defer_until_turn_boundary',
                            target: { serviceId: 'happier.agent.codex/openai-codex', groupId: 'pool', profileId: 'backup account', generation: 2 },
                            signal: input.signal, turnDeferralQueue: createConnectedServiceSwitchDeferralQueue({}),
                        } : { kind: 'none' },
                        restartRequestedSessions: new Set(),
                        trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
                        isProcessSafeToSignal: async () => true,
                        prepareSignal: async signal => {
                            await input.beforeAdmission?.();
                            const release = await holdRestart(AbortSignal.any([signal, input.signal]));
                            release?.signal.addEventListener('abort', () => input.admissionReleased?.(), { once: true });
                            return release;
                        },
                        waitForChildTurns: (signal, admission, acknowledgeBoundary) => waitForSessionRunnerChildTurns({
                            signal: AbortSignal.any([signal, input.signal]), acknowledgeBoundary, admission,
                            readRuns: async request => {
                                const result = await fixture.rpc.invokeLocal(
                                    SESSION_RPC_METHODS.EXECUTION_RUN_LIST, request, { signal: input.signal, verifiedPeerAuthority: 'present_user' });
                                input.observedRuns();
                                return result;
                            },
                            assertSessionProcessCurrent: async () => {},
                            readForegroundActivity: () => null,
                        }),
                        requestSignal: async request => {
                            if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                            await input.beforeSignal();
                            await fixture.replaceSessionHost();
                            return { status: 'requested' };
                        },
                    });
                },
                async write(text, requestedAction = { v: 1, kind: 'enqueue' }, runId = RUN, localId = text) {
                    const response = await fetch(url(runId), { method: 'POST', headers, body: JSON.stringify({ v: 1, localId,
                        targetMachineId: fixture.requesterWorkAttributionV1.machineId, requestedAction,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                            meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                    expect(response.status, await response.text()).toBe(200);
                },
                async withdraw(localId) {
                    const response = await fetch(`${url(RUN)}/${encodeURIComponent(localId)}/withdraw`, {
                        method: 'POST', headers, body: JSON.stringify({}),
                    });
                    expect(response.status).toBe(200);
                    expect(await response.json()).toMatchObject({ ok: true, outcome: 'removed' });
                },
                rows: async (runId = RUN) => (await (await fetch(url(runId), { headers })).json()).pending,
                activeRuns: async (forReplacement = true) => ExecutionRunListResponseSchema.parse(await fixture.rpc.invokeLocal(
                    SESSION_RPC_METHODS.EXECUTION_RUN_LIST, forReplacement ? RUNNER_REPLACEMENT_RUN_LIST_REQUEST : {},
                    { verifiedPeerAuthority: 'present_user' },
                )).runs.filter(isExecutionRunActive).map(run => run.runId),
                waitForReplacement: (signal, acknowledgeBoundary) => waitForSessionRunnerChildTurns({
                    signal,
                    acknowledgeBoundary,
                    readRuns: async request => await fixture.rpc.invokeLocal(
                        SESSION_RPC_METHODS.EXECUTION_RUN_LIST, request, { signal, verifiedPeerAuthority: 'present_user' }),
                    assertSessionProcessCurrent: async () => {},
                    readForegroundActivity: () => null,
                }),
                holdRestart,
                onPendingChange: (notify) => fixture.session.subscribeExecutionRunPendingTarget(runId => {
                    if (runId === RUN) notify();
                }),
                replaceSessionHost: () => fixture.replaceSessionHost(),
                resume: async () => await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
                    { runId: RUN, resume: true }, { verifiedPeerAuthority: 'present_user' }),
                read: async (runId = RUN) => ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(
                    SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, { verifiedPeerAuthority: 'present_user' })).run,
            });
            for (const runId of options.secondRun ? [RUN, RESTING_RUN] : [RUN]) {
                await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, { verifiedPeerAuthority: 'present_user' });
            }
        } });
}

const answerFirst = async (native: ReturnType<typeof createNativeSessionBoundary>, rows: () => Promise<unknown>) => {
    await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 20_000 });
    native.complete('First answer');
    await vi.waitFor(async () => expect(await rows()).toEqual([]), { timeout: 10_000 });
};
const handedOver = (native: ReturnType<typeof createNativeSessionBoundary>) => native.inputs.map(input => input.inputIds);

it('answers input arriving after restart admission on the replacement Run host', { timeout: 90_000 }, async () => {
    const pool = createPool();
    await withIdleRun(pool, async ({ native, write, rows, read, holdRestart, onPendingChange, replaceSessionHost }) => {
        await answerFirst(native, rows);
        await vi.waitFor(async () => expect(await read()).toMatchObject({ turnInFlight: false }));
        const restart = new AbortController();
        const release = await holdRestart(restart.signal);
        expect(release).not.toBeNull();
        const pendingChanged = Promise.withResolvers<void>();
        const stopWatching = onPendingChange(pendingChanged.resolve);
        try {
            await write('arrived during replacement');
            await pendingChanged.promise;
            const observation = await Promise.race([
                native.waitForInputs(2).then(() => 'reached the retiring Agent'),
                delay(1_000, 'waiting at Home'),
            ]);
            expect(observation).toBe('waiting at Home');
            expect(await rows()).toMatchObject([{ localId: 'arrived during replacement', deliveryStatus: { status: 'queued' } }]);
            pool.change('backup account');
            await replaceSessionHost();
        } finally {
            stopWatching();
            restart.abort();
            await release?.();
        }
        await native.waitForInputs(2);
        expect(pool.used).toEqual(['first account', 'backup account']);
        expect(native.opens).toMatchObject([1, 2].map(() => ({ kind: 'resume', providerSessionId: CONVERSATION })));
        native.complete('Answer from the replacement host');
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            status: 'running', turnInFlight: false, inputTurns: { last: {
                state: 'completed', inputIds: ['arrived during replacement'],
                result: { kind: 'text', value: 'Answer from the replacement host' },
            } },
        }));
        expect(handedOver(native)).toEqual([['before the change'], ['arrived during replacement']]);
    });
});

it('interrupts a working Run while restart admission keeps a resting Run queued', { timeout: 90_000 }, async () => {
    const pool = createPool();
    await withIdleRun(pool, async ({ native, restingNative, write, rows, read, activeRuns, holdRestart, replaceSessionHost }) => {
        await native.waitForInputs(1);
        await answerFirst(restingNative, () => rows(RESTING_RUN));
        await vi.waitFor(async () => expect(await activeRuns()).toEqual([RUN]), { timeout: 10_000 });

        const restart = new AbortController();
        const release = await holdRestart(restart.signal);
        expect(release).not.toBeNull();
        try {
            expect(await activeRuns()).toEqual([RUN]);
            await write('steer working Run', { v: 1, kind: 'steer_if_active' });
            await vi.waitFor(() => expect(handedOver(native)).toEqual([['before the change'], ['steer working Run']]), { timeout: 4_000 });
            await write('waiting for replacement', undefined, RESTING_RUN);
            await write('interrupt working Run', { v: 1, kind: 'send_now' });
            await vi.waitFor(() => expect(handedOver(native)).toEqual([
                ['before the change'], ['steer working Run'], ['interrupt working Run'],
            ]), { timeout: 4_000 });
            expect(await read()).toMatchObject({
                inputTurns: { last: { state: 'cancelled' }, current: { inputIds: ['interrupt working Run'] } },
            });
            native.complete('Answer to interrupt input');
            await vi.waitFor(async () => expect(await activeRuns()).toEqual([]), { timeout: 10_000 });
            expect(await rows(RESTING_RUN)).toMatchObject([{ localId: 'waiting for replacement', deliveryStatus: { status: 'queued' } }]);
            expect(handedOver(restingNative)).toEqual([['make B ready']]);
            await replaceSessionHost();
        } finally {
            restart.abort();
            await release?.();
        }
        await vi.waitFor(() => expect(restingNative.inputs).toHaveLength(2), { timeout: 15_000 });
        restingNative.complete('Answer from the replacement');
        await vi.waitFor(async () => expect(await rows(RESTING_RUN)).toEqual([]));
        expect(handedOver(restingNative)).toEqual([['make B ready'], ['waiting for replacement']]);
    }, { secondRun: true });
});

it('serves resting and new Runs on the old program while a working Run defers replacement', { timeout: 90_000 }, async () => {
    const pool = createPool();
    await withIdleRun(pool, async ({ native, restingNative, freshNative, write, rows, read, start, activeRuns, restart }) => {
        await native.waitForInputs(1);
        await answerFirst(restingNative, () => rows(RESTING_RUN));
        await vi.waitFor(async () => expect(await activeRuns()).toEqual([RUN]), { timeout: 10_000 });
        const lifetime = new AbortController();
        const waiting = Promise.withResolvers<void>();
        const signals: string[] = [];
        const done = restart({ signal: lifetime.signal, observedRuns: waiting.resolve, beforeSignal: async () => {
            signals.push('replacement');
            await write('arrived after the last Run list');
            expect(await rows()).toMatchObject([{ localId: 'arrived after the last Run list', deliveryStatus: { status: 'queued' } }]);
            expect(handedOver(native)).toEqual([['before the change']]);
            pool.change('backup account');
        } });
        try {
            await waiting.promise;
            const started = start(lifetime.signal);
            void started.catch(() => undefined);
            await write('answer while A works', undefined, RESTING_RUN);
            await vi.waitFor(() => expect(handedOver(restingNative)).toEqual([
                ['make B ready'], ['answer while A works'],
            ]), { timeout: 10_000 });
            restingNative.complete('Answer from the old program');
            const { runId } = ExecutionRunStartResponseSchema.parse(await started);
            await freshNative.waitForInputs(1);
            expect(signals).toEqual([]);
            expect(pool.used.every(account => account === 'first account')).toBe(true);
            freshNative.complete(JSON.stringify({ summary: 'New Run also ran on the old program', deliverables: [] }));
            await vi.waitFor(async () => expect(await read(runId)).toMatchObject({ status: 'succeeded' }), { timeout: 10_000 });
            await vi.waitFor(async () => expect(await activeRuns()).toEqual([RUN]), { timeout: 10_000 });
            native.complete('A finished on the old program');
            await expect(done).resolves.toEqual({ signaled: true });
            expect(signals).toEqual(['replacement']);
            await native.waitForInputs(2);
            expect(pool.used.at(-1)).toBe('backup account');
            native.complete('Answer from the replacement');
            await vi.waitFor(async () => expect(await read()).toMatchObject({ inputTurns: { last: {
                state: 'completed', inputIds: ['arrived after the last Run list'],
                result: { kind: 'text', value: 'Answer from the replacement' },
            } } }));
            expect(handedOver(native)).toEqual([['before the change'], ['arrived after the last Run list']]);
        } finally {
            lifetime.abort();
            await done.catch(() => undefined);
        }
    }, { secondRun: true });
});

it('releases restart admission when work starts after the idle Run list', { timeout: 90_000 }, async () => {
    await withIdleRun(createPool(), async ({ native, restingNative, write, rows, activeRuns, restart }) => {
        await answerFirst(native, rows);
        await answerFirst(restingNative, () => rows(RESTING_RUN));
        await vi.waitFor(async () => expect(await activeRuns()).toEqual([]), { timeout: 10_000 });
        const lifetime = new AbortController();
        let released = false;
        let preparations = 0;
        let signals = 0;
        const done = restart({ signal: lifetime.signal, accountSwitch: true, observedRuns: () => {}, beforeAdmission: async () => {
            if (++preparations !== 1) return;
            await write('work started during the idle observation');
            await native.waitForInputs(2);
        }, admissionReleased: () => { released = true; }, beforeSignal: async () => { signals += 1; } });
        try {
            await vi.waitFor(() => expect(released).toBe(true), { timeout: 10_000 });
            await write('answer after admission was released', undefined, RESTING_RUN);
            await vi.waitFor(() => expect(handedOver(restingNative)).toEqual([
                ['make B ready'], ['answer after admission was released'],
            ]), { timeout: 10_000 });
            expect(preparations).toBe(1);
            expect(signals).toBe(0);
            restingNative.complete('Answer while replacement waits again');
            native.complete('Work completed after the hold released');
            await expect(done).resolves.toEqual({ signaled: true });
            expect(preparations).toBe(2);
            expect(signals).toBe(1);
        } finally {
            lifetime.abort();
            await done.catch(() => undefined);
        }
    }, { secondRun: true });
});

it('lists a Run with claimed interrupt input as working between the two native turns', { timeout: 90_000 }, async () => {
    const cancelled = Promise.withResolvers<void>();
    const resumeCancel = Promise.withResolvers<void>();
    await withIdleRun(createPool(), async ({ native, write, read, activeRuns, holdRestart }) => {
        await native.waitForInputs(1);
        const restart = new AbortController();
        const release = await holdRestart(restart.signal);
        expect(release).not.toBeNull();
        try {
            await write('interrupt then answer', { v: 1, kind: 'send_now' });
            await cancelled.promise;
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                turnInFlight: false, inputTurns: { last: { state: 'cancelled' } },
            }), { timeout: 10_000 });
            expect(handedOver(native)).toEqual([['before the change']]);
            expect(await activeRuns(false)).toEqual([]);
            expect(await activeRuns()).toEqual([RUN]);
            resumeCancel.resolve();
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                inputTurns: { current: { inputIds: ['interrupt then answer'] } },
            }), { timeout: 10_000 });
            native.complete('Answer after cancellation');
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                inputTurns: { last: { state: 'completed', inputIds: ['interrupt then answer'],
                    result: { kind: 'text', value: 'Answer after cancellation' } } },
            }));
            await vi.waitFor(async () => expect(await activeRuns()).toEqual([]));
            expect(handedOver(native)).toEqual([['before the change'], ['interrupt then answer']]);
        } finally {
            resumeCancel.resolve();
            restart.abort();
            await release?.();
        }
    }, { afterCancel: async () => { cancelled.resolve(); await resumeCancel.promise; } });
});

it('lists a Run as working after refusing input on A and before the replacement can take it on B', { timeout: 90_000 }, async () => {
    const reclaiming = Promise.withResolvers<void>();
    const resumeClaim = Promise.withResolvers<void>();
    const pool = createPool();
    await withIdleRun(pool, async ({ native, write, rows, read, activeRuns }) => {
        await answerFirst(native, rows);
        await vi.waitFor(async () => expect(await activeRuns()).toEqual([]), { timeout: 10_000 });
        pool.change('backup account');
        await write('retry on backup');
        try {
            await reclaiming.promise;
            expect(handedOver(native)).toEqual([['before the change']]);
            expect(await rows()).toMatchObject([{ localId: 'retry on backup', deliveryStatus: { status: 'delivering' } }]);
            expect(await activeRuns(false)).toEqual([]);
            expect(await activeRuns()).toEqual([RUN]);
        } finally {
            resumeClaim.resolve();
        }
        await native.waitForInputs(2);
        native.complete('Answer from backup');
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            status: 'running', inputTurns: { last: { state: 'completed', inputIds: ['retry on backup'],
                result: { kind: 'text', value: 'Answer from backup' } } },
        }));
        expect(handedOver(native)).toEqual([['before the change'], ['retry on backup']]);
        expect(pool.used).toEqual(['first account', 'backup account']);
    }, { beforeBackupClaim: async () => { reclaiming.resolve(); await resumeClaim.promise; } });
});

it('carries a refused input to the backup Agent while the runner replacement is held', { timeout: 90_000 }, async () => {
    const pool = createPool();
    const refusal = Promise.withResolvers<() => void>();
    const gateObserved = Promise.withResolvers<void>();
    const resumeOpen = Promise.withResolvers<void>();
    const reclaiming = Promise.withResolvers<void>();
    const resumeClaim = Promise.withResolvers<void>();
    let scheduledRefusal = false;
    await withIdleRun(pool, async ({ native, write, rows, read, activeRuns, holdRestart, waitForReplacement }) => {
        await answerFirst(native, rows);
        await vi.waitFor(async () => expect(await activeRuns()).toEqual([]), { timeout: 10_000 });
        await write('retry the refused input');
        await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 10_000 });
        const reject = await refusal.promise;
        const restart = new AbortController();
        // The Agent refuses the input first. The precautionary Session move follows while the Run reopens.
        reject();
        pool.change('backup account');
        const release = await holdRestart(restart.signal);
        try {
            expect(release).not.toBeNull();
            resumeOpen.resolve();
            await vi.waitFor(() => expect(native.opens).toHaveLength(2), { timeout: 10_000 });
            await Promise.race([reclaiming.promise, delay(8_000).then(() => { throw new Error('Backup did not claim the refused message'); })]);
            expect(await rows()).toMatchObject([{ localId: 'retry the refused input', deliveryStatus: { status: 'delivering' } }]);
            expect(await activeRuns(false)).toEqual([]);
            expect(await activeRuns()).toEqual([RUN]);
            let admittedRestart = false;
            const gate = waitForReplacement(restart.signal, gateObserved.resolve).then(outcome => {
                admittedRestart = outcome === true;
                return outcome;
            });
            await gateObserved.promise;
            expect(admittedRestart).toBe(false);
            resumeClaim.resolve();
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                inputTurns: { current: { inputIds: ['retry the refused input'] } },
            }), { timeout: 10_000 });
            expect(admittedRestart).toBe(false);
            native.complete('Answer from backup after refusal');
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                status: 'running', inputTurns: { last: { state: 'completed', inputIds: ['retry the refused input'],
                    result: { kind: 'text', value: 'Answer from backup after refusal' } } },
            }));
            await expect(gate).resolves.toBe(true);
            expect(await rows()).toEqual([]);
            expect(handedOver(native)).toEqual([['before the change'], ['retry the refused input'], ['retry the refused input']]);
            expect(pool.used).toEqual(['first account', 'backup account']);
        } finally {
            resumeOpen.resolve();
            resumeClaim.resolve();
            restart.abort();
            await release?.();
        }
    }, {
        beforeBackupOpen: async () => await resumeOpen.promise,
        beforeBackupClaim: async () => { reclaiming.resolve(); await resumeClaim.promise; },
        scheduleAcceptance: (input, accept, reject) => {
            if (input.inputIds.includes('retry the refused input') && !scheduledRefusal) {
                scheduledRefusal = true;
                refusal.resolve(() => reject({ code: 'provider_endpoint_unauthorized', severity: 'error' }));
            } else {
                accept();
            }
        },
    });
});

it.each(['Home returns unknown', 'Home is unavailable', 'Home is unavailable before the hold'] as const)(
    'allows replacement after an interrupted Run has finished handing off an uncertain input (%s)',
    { timeout: 90_000 },
    async home => {
        const pool = createPool();
        const localId = 'outcome uncertain';
        const prepareAfterHandover = home === 'Home is unavailable before the hold';
        const gateObserved = Promise.withResolvers<void>();
        const lookup = Promise.withResolvers<void>();
        const finishLookup = Promise.withResolvers<void>();
        await withIdleRun(pool, async ({ native, restingNative, write, rows, read, holdRestart, waitForReplacement, replaceSessionHost, resume }) => {
            await native.waitForInputs(1);
            await answerFirst(restingNative, () => rows(RESTING_RUN));
            await vi.waitFor(async () => expect(await rows()).toEqual([]));
            await vi.waitFor(async () => expect(await read()).toMatchObject({ turnInFlight: true }));
            const restart = new AbortController();
            let preparation: ReturnType<typeof holdRestart> | undefined;
            let release: Awaited<ReturnType<typeof holdRestart>> | undefined;
            let gate: ReturnType<typeof waitForReplacement> | undefined;
            let decision: Awaited<ReturnType<typeof waitForReplacement>> | undefined;
            const startReplacement = async () => {
                preparation = holdRestart(restart.signal).then(result => {
                    release = result;
                    return result;
                });
                await vi.waitFor(() => expect(release, 'admission hold readiness').toBeDefined(), { timeout: 5_000 });
                expect(release).not.toBeNull();
                gate = waitForReplacement(restart.signal, gateObserved.resolve).then(outcome => {
                    decision = outcome;
                    return outcome;
                });
                await gateObserved.promise;
            };
            try {
                if (!prepareAfterHandover) {
                    await startReplacement();
                    expect(decision).toBeUndefined();
                }
                await write(localId, { v: 1, kind: 'send_now' });
                await vi.waitFor(async () => expect(await read()).toMatchObject({
                    turnInFlight: false, inputTurns: { last: { state: 'cancelled' } },
                }), { timeout: 10_000 });
                await lookup.promise;
                expect(handedOver(native)).toEqual([['before the change'], [localId]]);
                if (prepareAfterHandover) await startReplacement();
                await vi.waitFor(() => expect(decision, 'replacement gate after handover ended').toBe(true), { timeout: 5_000 });
                const uncertain = [{ localId, deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' } }];
                await vi.waitFor(async () => expect(await rows()).toMatchObject(uncertain));
                finishLookup.resolve();
                pool.change('backup account');
                await replaceSessionHost();
                expect(await resume()).toMatchObject({ ok: true });
                await write('after replacement', { v: 1, kind: 'enqueue' }, RESTING_RUN);
                await restingNative.waitForInputs(2);
                restingNative.complete('Answer after replacement');
                await vi.waitFor(async () => expect(await rows(RESTING_RUN)).toEqual([]));
                expect(await rows()).toMatchObject(uncertain);
                expect(handedOver(restingNative)).toEqual([['make B ready'], ['after replacement']]);
                expect(handedOver(native)).toEqual([['before the change'], [localId]]);
            } finally {
                finishLookup.resolve();
                restart.abort();
                await gate;
                await preparation;
                await release?.();
            }
        }, {
            secondRun: true,
            scheduleAcceptance: (input, accept) => {
                if (input.inputIds.includes(localId)) throw new Error('The Agent connection dropped during send');
                accept();
            },
            runInputLookupUnavailable: async lookupLocalId => {
                if (lookupLocalId !== localId) return false;
                lookup.resolve();
                if (home === 'Home returns unknown') return false;
                await finishLookup.promise;
                return true;
            },
        });
    },
);

it('answers a resting Run while the Session owns a refusal in the same pool', { timeout: 90_000 }, async () => {
    const pool = createPool();
    const recovery = new RuntimeAuthRecoveryScheduler({
        nowMs: Date.now,
        recover: async () => { throw new Error('Expected the handler to own the refusal'); },
    });
    try {
        const checkMove = createConnectedServicePredictiveSwitchGuard({ runtimeAuthRecovery: recovery });
        await withIdleRun(pool, async ({ native, write, rows, read }) => {
            await answerFirst(native, rows);
            await vi.waitFor(async () => expect(await read()).toMatchObject({ turnInFlight: false }));
            const sessionId = 'admitted-session';
            const serviceId = 'happier.agent.codex/openai-codex';
            await recovery.beginClassifiedFailure({
                reportId: 'runtime-auth-report:foreground-refusal', sessionId,
                classification: { kind: 'usage_limit', limitCategory: 'usage_limit',
                    quotaScope: 'account', serviceId, groupId: 'pool', profileId: 'first account',
                    resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' },
            });
            const [decision] = await Promise.all([
                checkMove({ sessionId, serviceId, groupId: 'pool', activeProfileId: 'first account', reason: 'soft_threshold' }),
                write('Run input during Session recovery'),
            ]);
            expect(decision.status).toBe('suppress');
            await native.waitForInputs(2);
            native.complete('Answer during Session recovery');
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                turnInFlight: false, inputTurns: { last: { state: 'completed',
                    inputIds: ['Run input during Session recovery'], result: { kind: 'text', value: 'Answer during Session recovery' } } },
            }));
            expect(handedOver(native)).toEqual([['before the change'], ['Run input during Session recovery']]);
            expect(pool.used).toEqual(['first account']);
        });
    } finally { recovery.dispose(); }
});

it('reopens the same conversation for the next queued message after an idle exit', { timeout: 90_000 }, async () => {
    await withIdleRun(createPool(), async ({ native, write, rows, read }) => {
        await answerFirst(native, rows);
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            turnInFlight: false,
            inputTurns: { last: { state: 'completed', inputIds: ['before the change'] } },
        }), { timeout: 10_000 });
        native.end({ cause: 'processExited', retryable: true });
        await native.whenDisposed();
        const idle = await read();
        expect(idle, JSON.stringify(idle.error)).toMatchObject({ status: 'running', lifecycle: { state: 'recoverable' } });
        expect(native.opens).toHaveLength(1);

        await write('after exit');
        await native.waitForInputs(2);
        expect(handedOver(native)).toEqual([['before the change'], ['after exit']]);
        expect(native.opens).toMatchObject([1, 2].map(() => ({ kind: 'resume', providerSessionId: CONVERSATION })));
        native.complete('Answer after exit');
        await vi.waitFor(async () => expect(await rows()).toEqual([]));
    });
});

it.each([
    ['an account was added to the pool', 'first account'],
    ['another Run moved the pool to its next account', 'second account'],
])('goes on with its waiting messages, once and in order, after %s', { timeout: 90_000 }, async (_change, account) => {
    const pool = createPool();
    await withIdleRun(pool, async ({ native, write, rows, read }) => {
        await answerFirst(native, rows);
        pool.change(account);
        await write('second question');
        await write('third question');
        await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 10_000 });
        native.complete('Second answer');
        await vi.waitFor(() => expect(native.inputs).toHaveLength(3), { timeout: 10_000 });
        native.complete('Third answer');
        await vi.waitFor(async () => expect(await rows()).toEqual([]), { timeout: 10_000 });
        expect(handedOver(native)).toEqual([['before the change'], ['second question'], ['third question']]);
        // The same conversation, opened once more with what the pool has now.
        expect(native.opens).toMatchObject([1, 2].map(() => ({ kind: 'resume', providerSessionId: CONVERSATION })));
        expect(pool.used).toEqual(['first account', account]);
        expect(await read()).toMatchObject({ status: 'running' });
    });
});

it('keeps a message added to the working turn for the next one when the pool changed meanwhile', { timeout: 90_000 }, async () => {
    const pool = createPool();
    await withIdleRun(pool, async ({ native, write, rows, read }) => {
        await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 20_000 });
        pool.change('second account');
        await write('added meanwhile', { v: 1, kind: 'steer_if_active' });
        await vi.waitFor(async () => expect(await rows()).toMatchObject([{ localId: 'added meanwhile', requestedAction: { kind: 'enqueue' } }]), { timeout: 10_000 });
        native.complete('First answer');
        await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 10_000 });
        native.complete('Second answer');
        await vi.waitFor(async () => expect(await rows()).toEqual([]), { timeout: 10_000 });
        expect(handedOver(native)).toEqual([['before the change'], ['added meanwhile']]);
        expect(pool.used).toEqual(['first account', 'second account']);
        expect(await read()).toMatchObject({ status: 'running' });
    });
});

it('keeps Send now in order while a stale Run account is being replaced', { timeout: 90_000 }, async () => {
    const pool = createPool();
    let observedStaleAccount = false;
    await withIdleRun({
        open: pool.open,
        isCurrent: () => {
            const current = pool.isCurrent();
            if (!current) observedStaleAccount = true;
            return current;
        },
    }, async ({ native, write, rows, read }) => {
        await native.waitForInputs(1);
        await vi.waitFor(async () => expect(await read()).toMatchObject({ turnInFlight: true }));
        pool.change('second account');
        await write('send on the next account', { v: 1, kind: 'send_now' });
        await vi.waitFor(async () => {
            expect(observedStaleAccount).toBe(true);
            expect(await rows()).toMatchObject([{
                localId: 'send on the next account', deliveryStatus: { status: 'delivering' },
            }]);
        }, { timeout: 10_000 });
        expect(handedOver(native)).toEqual([['before the change']]);
        expect(pool.used).toEqual(['first account']);

        await write('later ordinary message');
        native.complete('Answer from the first account');
        await vi.waitFor(async () => {
            const diagnostic = JSON.stringify({ pending: await rows(), run: await read(), accounts: pool.used });
            expect(handedOver(native), diagnostic).toEqual([['before the change'], ['send on the next account']]);
        }, { timeout: 10_000 });
        expect(pool.used).toEqual(['first account', 'second account']);
        native.complete('Answer to Send now from the second account');
        await native.waitForInputs(3);
        expect(handedOver(native)).toEqual([['before the change'], ['send on the next account'], ['later ordinary message']]);
        native.complete('Answer to the later message');
        await vi.waitFor(async () => expect(await rows()).toEqual([]));
        expect(native.opens).toMatchObject([1, 2].map(() => ({ kind: 'resume', providerSessionId: CONVERSATION })));
    });
});

it('answers both waiting messages on the newest account when the pool changes during reopening', { timeout: 90_000 }, async () => {
    const pool = createPool();
    const opening = Promise.withResolvers<void>();
    const finishOpening = Promise.withResolvers<void>();
    await withIdleRun(pool, async ({ native, write, rows, read }) => {
        await answerFirst(native, rows);
        const firstTurn = { state: 'completed', inputIds: ['before the change'] };
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            turnInFlight: false, inputTurns: { last: firstTurn },
        }), { timeout: 10_000 });
        try {
            pool.change('second account');
            await write('second question');
            await opening.promise;
            pool.change('newest account');
            await write('third question');
        } finally {
            finishOpening.resolve();
        }

        await vi.waitFor(async () => {
            const diagnostic = JSON.stringify({ pending: await rows(), run: await read(), accounts: pool.used });
            expect(handedOver(native), diagnostic).toEqual([['before the change'], ['second question']]);
        }, { timeout: 10_000 });
        expect(pool.used).toEqual(['first account', 'second account', 'newest account']);
        expect(native.opens).toMatchObject([1, 2, 3].map(() => ({ kind: 'resume', providerSessionId: CONVERSATION })));
        native.complete('Second answer from newest account');
        await native.waitForInputs(3);
        native.complete('Third answer from newest account');
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            status: 'running', turnInFlight: false, inputTurns: { last: {
                state: 'completed', inputIds: ['third question'], result: { kind: 'text', value: 'Third answer from newest account' },
            } },
        }), { timeout: 10_000 });
        await vi.waitFor(async () => expect(await rows()).toEqual([]));
        expect(handedOver(native)).toEqual([['before the change'], ['second question'], ['third question']]);
    }, { beforeBackupOpen: async () => { opening.resolve(); await finishOpening.promise; } });
});

it.each([
    { order: 'after the second message is claimed', nextAccount: 'newest account' },
    { order: 'while the Run is opening', nextAccount: 'newest account' },
    { order: 'after the second message is claimed', nextAccount: null },
])('settles queued Run messages sent $order when the next account is $nextAccount', { timeout: 90_000 }, async ({ order, nextAccount }) => {
    const pool = createPool();
    const backupOpening = Promise.withResolvers<void>();
    const openBackup = Promise.withResolvers<void>();
    const secondClaimed = Promise.withResolvers<void>();
    const answerClaim = Promise.withResolvers<void>();
    const listRead = Promise.withResolvers<{ reconciliation: Promise<void> }>();
    const answerList = Promise.withResolvers<void>();
    const nativeStopping = Promise.withResolvers<void>();
    const confirmNativeExit = Promise.withResolvers<void>();
    const third = 'third question';
    let holdNativeExit = false;
    let heldList = false;

    const createProcessOwner = nativeProcessBoundary.createNativeProcessCustodyForHost;
    const processOwner = vi.spyOn(nativeProcessBoundary, 'createNativeProcessCustodyForHost').mockImplementation(() => {
        const owner = createProcessOwner();
        return { ...owner, custody: { ...owner.custody, async requestStop() {
            await owner.custody.requestStop();
            if (holdNativeExit) {
                nativeStopping.resolve();
                await confirmNativeExit.promise;
            }
        } } };
    });
    const reconcile = vi.spyOn(ExecutionRunHostBridge.prototype, 'reconcilePendingExecutionRunTarget');
    try {
        await withIdleRun(pool, async ({ native, write, rows, read }) => {
            await answerFirst(native, rows);
            await vi.waitFor(async () => expect(await read()).toMatchObject({ turnInFlight: false }));
            pool.change('second account');
            await write('second question');
            try {
                await backupOpening.promise;
                if (order === 'while the Run is opening') {
                    await write(third);
                    await listRead.promise;
                }
                openBackup.resolve();
                await secondClaimed.promise;
                if (order === 'after the second message is claimed') await write(third);
                const { reconciliation } = await listRead.promise;

                holdNativeExit = true;
                pool.change(nextAccount);
                answerClaim.resolve();
                await nativeStopping.promise;
                answerList.resolve();
                await reconciliation;
                expect(await read()).toMatchObject({ status: 'running' });
                expect(await rows()).toMatchObject([
                    { localId: 'second question' },
                    { localId: third, deliveryStatus: { status: 'queued' } },
                ]);
            } finally {
                answerList.resolve();
                openBackup.resolve();
                answerClaim.resolve();
                confirmNativeExit.resolve();
                holdNativeExit = false;
            }

            if (nextAccount === null) {
                await vi.waitFor(async () => {
                    const failed = await read();
                    expect(failed).toMatchObject({ status: 'failed', error: { code: 'no_eligible_member',
                        runtimeIssueV1: { failureCause: { code: 'no_eligible_member' } },
                    } });
                    expect(await rows()).toMatchObject(['second question', third].map(localId => ({
                        localId,
                        deliveryStatus: {
                            status: 'blocked', reason: 'session_input_target_unavailable',
                            runtimeIssueV1: {
                                failureCause: { code: 'no_eligible_member' },
                                occurredAt: failed?.error?.runtimeIssueV1?.occurredAt,
                            },
                        },
                    })));
                }, { timeout: 10_000 });
                expect(handedOver(native)).toEqual([['before the change']]);
                return;
            }

            await native.waitForInputs(2);
            native.complete('Second answer');
            await native.waitForInputs(3);
            native.complete('Third answer');
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                status: 'running', turnInFlight: false, inputTurns: { last: {
                    state: 'completed', inputIds: [third], result: { kind: 'text', value: 'Third answer' },
                } },
            }));
            await write('fourth question');
            await native.waitForInputs(4);
            native.complete('Fourth answer');
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                status: 'running', turnInFlight: false, inputTurns: { last: {
                    state: 'completed', inputIds: ['fourth question'], result: { kind: 'text', value: 'Fourth answer' },
                } },
            }));
            await vi.waitFor(async () => expect(await rows()).toEqual([]));
            expect(handedOver(native)).toEqual([['before the change'], ['second question'], [third], ['fourth question']]);
        }, {
            beforeBackupOpen: async () => { backupOpening.resolve(); await openBackup.promise; },
            beforeBackupClaim: async () => { secondClaimed.resolve(); await answerClaim.promise; },
            beforeRunPendingList: async localIds => {
                if (heldList || !localIds.includes(third)) return;
                heldList = true;
                const latest = reconcile.mock.results.at(-1);
                if (latest?.type !== 'return') throw new Error('Pending list has no Run reconciliation');
                listRead.resolve({ reconciliation: latest.value });
                await answerList.promise;
            },
        });
    } finally {
        reconcile.mockRestore();
        processOwner.mockRestore();
    }
});

it('explains blocked messages and lets the person resume the same Run after refilling the pool', { timeout: 90_000 }, async () => {
    const pool = createPool();
    await withIdleRun(pool, async ({ native, write, rows, read, resume }) => {
        await answerFirst(native, rows);
        pool.change(null);
        await write('second question');
        await vi.waitFor(async () => expect(await read()).toMatchObject({ status: 'failed', error: { code: 'no_eligible_member' } }), { timeout: 10_000 });
        pool.change('restored account');
        await write('third question');
        const issue = { failureCause: { code: 'no_eligible_member' } };
        await vi.waitFor(async () => expect(await rows()).toMatchObject(['second question', 'third question'].map(localId => (
            { localId, deliveryStatus: { status: 'blocked', runtimeIssueV1: issue } }))), { timeout: 10_000 });
        expect(await read()).toMatchObject({ error: { runtimeIssueV1: issue } });
        expect(native.opens).toHaveLength(1);
        expect(handedOver(native)).toEqual([['before the change']]);
        expect(pool.used).toEqual(['first account']);

        expect(await resume()).toMatchObject({ ok: true });
        await native.waitForOpens(2);
        expect(native.opens[1]).toMatchObject({ kind: 'resume', providerSessionId: CONVERSATION });
        expect(pool.used).toEqual(['first account', 'restored account']);
        await write('after resuming');
        await native.waitForInputs(2);
        expect(handedOver(native)).toEqual([['before the change'], ['after resuming']]);
        native.complete('Answer after resuming');
        await vi.waitFor(async () => expect(await rows()).toMatchObject(['second question', 'third question'].map(localId => (
            { localId, deliveryStatus: { status: 'blocked' } }))), { timeout: 10_000 });
    });
});

it('keeps both waiting messages recoverable when the newer opening fails', { timeout: 90_000 }, async () => {
    const pool = createPool();
    const opening = Promise.withResolvers<void>();
    const finishOpening = Promise.withResolvers<void>();
    await withIdleRun(pool, async ({ native, write, withdraw, rows, read, resume }) => {
        await answerFirst(native, rows);
        try {
            pool.change('second account');
            await write('second question');
            await opening.promise;
            pool.change(null);
            await write('third question');
        } finally {
            finishOpening.resolve();
        }

        const issue = { failureCause: { code: 'no_eligible_member' } };
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            status: 'failed',
            error: { code: 'no_eligible_member', runtimeIssueV1: issue },
        }), { timeout: 10_000 });
        await vi.waitFor(async () => expect(await rows()).toMatchObject(['second question', 'third question'].map(localId => (
            { localId, deliveryStatus: { status: 'blocked', runtimeIssueV1: issue } }
        ))), { timeout: 10_000 });
        expect(handedOver(native)).toEqual([['before the change']]);
        expect(pool.used).toEqual(['first account', 'second account']);

        await withdraw('second question');
        expect(await rows()).toMatchObject([{ localId: 'third question', deliveryStatus: { status: 'blocked' } }]);
        await withdraw('third question');
        expect(await rows()).toEqual([]);

        pool.change('restored account');
        expect(await resume()).toMatchObject({ ok: true });
        await write('third question', undefined, RUN, 'resent third question');
        await native.waitForInputs(2);
        native.complete('Answer to the resent question');
        await vi.waitFor(async () => expect(await rows()).toEqual([]));
        expect(handedOver(native)).toEqual([['before the change'], ['resent third question']]);
        expect(native.opens.at(-1)).toMatchObject({ kind: 'resume', providerSessionId: CONVERSATION });
        expect(pool.used.at(-1)).toBe('restored account');
    }, { beforeBackupOpen: async () => { opening.resolve(); await finishOpening.promise; } });
});
