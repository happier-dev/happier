import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { ExecutionRunGetResponseSchema, ExecutionRunListResponseSchema, isExecutionRunActive, readBackendTargetRefV2 } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createConnectedServicePredictiveSwitchGuard } from '@/daemon/connectedServices/accountGroups/switching/connectedServicePredictiveSwitchGuard';
import { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { waitForSessionRunnerChildTurns } from '@/daemon/plannedRunnerRestart/waitForSessionRunnerChildTurns';
import { ConnectedServiceSpawnNoEligibleMemberError } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { prepareSessionRunnerRestartAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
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
    write(text: string, requestedAction?: PendingRequestedActionV1, runId?: string): Promise<void>;
    rows(runId?: string): Promise<unknown>;
    activeRuns(forReplacement?: boolean): Promise<string[]>;
    waitForReplacement(signal: AbortSignal, acknowledgeBoundary: () => void): ReturnType<typeof waitForSessionRunnerChildTurns>;
    resume(): Promise<unknown>;
    holdRestart(signal: AbortSignal): ReturnType<typeof prepareSessionRunnerRestartAdmission>;
    onPendingChange(notify: () => void): () => void;
    replaceSessionHost(): Promise<void>;
    read(): Promise<ReturnType<typeof ExecutionRunGetResponseSchema.parse>['run']>;
}>) => Promise<void>, options: Readonly<{
    secondRun?: true;
    afterCancel?: () => Promise<void>;
    beforeBackupClaim?: () => Promise<void>;
    beforeBackupOpen?: () => Promise<void>;
    scheduleAcceptance?: Parameters<typeof createNativeSessionBoundary>[1];
    runInputLookupUnavailable?: (localId: string) => Promise<boolean>;
}> = {}) {
    const native = createNativeSessionBoundary(() => CONVERSATION, options.scheduleAcceptance);
    const restingNative = createNativeSessionBoundary(() => RESTING_RUN);
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, steer: true, verifiedRunPendingSender: 'authenticatedAccount',
        connectedAccounts: pool.open, connectedAccountsCurrent: pool.isCurrent,
        runInputLookupUnavailable: options.runInputLookupUnavailable,
        beforeRunPendingClaimAck: async () => {
            if (native.opens.length === 2) await options.beforeBackupClaim?.();
        },
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(async request => {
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
            await act({
                native,
                restingNative,
                async write(text, requestedAction = { v: 1, kind: 'enqueue' }, runId = RUN) {
                    const response = await fetch(url(runId), { method: 'POST', headers, body: JSON.stringify({ v: 1, localId: text,
                        targetMachineId: fixture.requesterWorkAttributionV1.machineId, requestedAction,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                            meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                    expect(response.status, await response.text()).toBe(200);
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
                holdRestart: (signal) => prepareSessionRunnerRestartAdmission({ expectedPid: process.pid, signal,
                    onHold: attempt => { fixture.trackedSessions[0]!.plannedRestartAdmission = attempt; },
                    callRpc: (request, requestSignal) => fixture.rpc.invokeLocal(
                        SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request, { signal: requestSignal }),
                }),
                onPendingChange: (notify) => fixture.session.subscribeExecutionRunPendingTarget(runId => {
                    if (runId === RUN) notify();
                }),
                replaceSessionHost: () => fixture.replaceSessionHost(),
                resume: async () => await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
                    { runId: RUN, resume: true }, { verifiedPeerAuthority: 'present_user' }),
                read: async () => ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(
                    SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: RUN }, { verifiedPeerAuthority: 'present_user' })).run,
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

it('answers the next message on the newest account when the pool changes during reopening', { timeout: 90_000 }, async () => {
    const pool = createPool();
    await withIdleRun({
        isCurrent: pool.isCurrent,
        open() {
            const result = pool.open();
            if (pool.used.length === 2) pool.change('newest account');
            return result;
        },
    }, async ({ native, write, rows, read }) => {
        await answerFirst(native, rows);
        const firstTurn = { state: 'completed', inputIds: ['before the change'] };
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            turnInFlight: false, inputTurns: { last: firstTurn },
        }), { timeout: 10_000 });
        pool.change('second account');
        await write('second question');
        const blocked = [{
            localId: 'second question', deliveryStatus: { status: 'blocked',
                runtimeIssueV1: { code: 'execution_run_connected_service_generation_refresh_required' } },
        }];
        await vi.waitFor(async () => expect(await rows()).toMatchObject(blocked), { timeout: 10_000 });
        expect(await read()).toMatchObject({ status: 'running', turnInFlight: false, inputTurns: { last: firstTurn } });
        expect(handedOver(native)).toEqual([['before the change']]);
        expect(pool.used).toEqual(['first account', 'second account']);

        await write('third question');
        await vi.waitFor(async () => {
            const diagnostic = JSON.stringify({ pending: await rows(), run: await read(), accounts: pool.used });
            expect(handedOver(native), diagnostic).toEqual([['before the change'], ['third question']]);
        }, { timeout: 10_000 });
        expect(pool.used).toEqual(['first account', 'second account', 'newest account']);
        expect(native.opens).toMatchObject([1, 2, 3].map(() => ({ kind: 'resume', providerSessionId: CONVERSATION })));
        native.complete('Answer from newest account');
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            status: 'running', turnInFlight: false, inputTurns: { last: {
                state: 'completed', inputIds: ['third question'], result: { kind: 'text', value: 'Answer from newest account' },
            } },
        }), { timeout: 10_000 });
        await vi.waitFor(async () => expect(await rows()).toMatchObject(blocked), { timeout: 10_000 });
    });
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
