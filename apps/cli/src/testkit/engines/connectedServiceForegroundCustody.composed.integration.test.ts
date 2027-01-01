import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { expect, it, vi } from 'vitest';

import {
    createSessionRunnerRestartAdmission,
    prepareSessionRunnerRestartAdmission,
    requestSessionProviderInputAdmission,
} from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import type { SessionProviderInputConsumer } from '@/agent/runtime/session/input/_types';
import { createConnectedServiceSwitchDeferralQueue, withConnectedServiceRunnerHold } from '@/daemon/connectedServices/sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import { waitForSessionRunnerChildTurns } from '@/daemon/plannedRunnerRestart/waitForSessionRunnerChildTurns';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDeferred } from '@/testkit/async/deferred';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession } from './host';

it.each([
    { agent: 'Codex', serviceId: 'happier.agent.codex/openai-codex', withEngine: withCodexEngine, pendingMove: true },
    { agent: 'Claude', serviceId: 'happier.agent.claude/claude-subscription', withEngine: withClaudeEngine, pendingMove: false },
] as const)('holds $agent input during the answer after a manual switch receipt', async ({ agent, serviceId, withEngine, pendingMove }) => {
    await withEngine(async engine => {
        const home = await createProtectedFirstInputHomeHarness();
        const lifetime = new AbortController();
        const paused = createDeferred();
        const settled = Promise.withResolvers<unknown>();
        const receipt = { ok: true, action: 'restart_requested' };
        const target = { serviceId, profileId: 'own', groupId: 'pool', generation: 1 };
        const queue = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false });
        const waitingChoice = 'Waiting before the account choice';
        const laterChoice = 'Sent after the account choice';
        const delivered = () => engine.vendor.prompts.map(prompt => prompt.text);
        try {
            const fixture = await home.createSession('active answer', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
            const { sessionId } = fixture;
            const pid = process.pid;
            const trackingKey = legacyPidSessionTrackingKey(pid);
            const tracked: TrackedSession = { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
                processCommandHash: 'first-runner', processStartTimeMs: 1 };
            let drainOld: SessionProviderInputConsumer<unknown, unknown>['drainPending'] | undefined;
            const first = await openSession({ ...engine,
                onRunnerRestartAdmission: (_handler, drain) => { drainOld = drain; },
                onPausedRunnerInput: paused.resolve,
            }, null, undefined, undefined, fixture);
            let closing: Promise<void> | undefined;
            let draining: ReturnType<NonNullable<typeof drainOld>> | undefined;
            try {
                await vi.waitFor(() => expect(delivered()).toEqual(['active answer']), { timeout: 5_000 });
                const waiting = agent === 'Claude' ? await fixture.enqueueOwnerInput(waitingChoice, undefined, undefined,
                    { v: 1, kind: 'steer_if_active' }) : undefined;
                const automatic = pendingMove ? (() => {
                    queue.recordTurnLifecycleEvent({ sessionId, event: 'task_started' });
                    return queue.requestSwitch({
                        sessionId, source: 'automatic', policy: 'defer_until_turn_boundary',
                        target, requestIdentity: 'automatic-move', signal: lifetime.signal,
                        runSwitch: async () => { throw new Error('Automatic movement ran instead of applying the manual choice'); },
                    }).catch((error: unknown) => error);
                })() : undefined;
                const actual = queue.requestSwitch({
                    sessionId, source: 'manual', policy: 'defer_until_turn_boundary', target, requestIdentity: 'manual-choice',
                    signal: lifetime.signal,
                    runnerHold: {
                        receipt, credentialRevision: 'own', keepOnShutdown: async () => receipt, onSettledAfterAcknowledgement: async result => { settled.resolve(result); },
                        run: hold => withConnectedServiceRunnerHold(hold, (signal, acknowledgeForegroundWait) => prepareSessionRunnerRestartAdmission({
                            expectedPid: pid, signal: AbortSignal.any([signal, lifetime.signal]), acknowledgeForegroundWait, accountChoice: true,
                            callRpc: (request, signal) => fixture.client.rpcHandlerManager.invokeLocal(
                                SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request, { signal },
                            ),
                        })),
                    },
                    runSwitch: (signal, _acknowledge, heldRunnerAdmission) => requestPlannedRunnerRestart({
                        sessionId, tracked, heldRunnerAdmission,
                        deferral: { kind: 'connected_service_switch', source: 'manual', policy: 'defer_until_turn_boundary',
                            target, turnDeferralQueue: queue, signal },
                        restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                        isProcessSafeToSignal: async () => true,
                        requestSignal: async request => {
                            if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                            fixture.client.prepareForClose();
                            closing = first.dispose();
                            return { status: 'requested' };
                        },
                    }),
                });
                let actualReceipt: unknown;
                void actual.then(value => { actualReceipt = value; }, () => {});
                await vi.waitFor(() => expect(actualReceipt).toEqual(receipt), { timeout: 5_000 });
                if (automatic) await expect(automatic).resolves.toMatchObject({ code: 'switch_cancelled' });
                const later = await fixture.enqueueOwnerInput(laterChoice, undefined, undefined,
                    agent === 'Codex' ? { v: 1, kind: 'steer_now' } : undefined);
                if (!drainOld) throw new Error('Missing old runner input consumer');
                draining = drainOld({ abortSignal: lifetime.signal });
                expect(await Promise.race([
                    paused.promise.then(() => 'held'),
                    draining.then(result => result.stoppedReason),
                ])).toBe('held');
                expect((await fixture.readPending()).filter(row => row.localId === later || row.localId === waiting))
                    .toEqual((waiting ? [waiting, later] : [later]).map(localId =>
                        expect.objectContaining({ localId, status: 'queued', deliveryState: null })));
                expect(engine.vendor.steers).toEqual([]);
                expect(engine.vendor.stops).toBe(0);
                await engine.vendor.say('The original answer');
                await engine.vendor.finishTurn();
                await expect(settled.promise).resolves.toMatchObject({ signaled: true });
                await closing;
                expect(delivered()).toEqual(['active answer']);
                await fixture.restartPublisher({ retireBeforeDispatch: true });
                const successor = await openSession(engine, null, first.readMetadata() ?? undefined, undefined, fixture);
                try {
                    const order = waiting ? [waitingChoice, laterChoice] : [laterChoice];
                    for (const [index, text] of order.entries()) {
                        await vi.waitFor(() => expect(delivered()).toEqual(['active answer', ...order.slice(0, index + 1)]), { timeout: 5_000 });
                        await engine.vendor.say('Answer ' + text);
                        await engine.vendor.finishTurn();
                    }
                    await vi.waitFor(async () => expect(await fixture.readPending()).toEqual([]), { timeout: 5_000 });
                } finally {
                    fixture.client.prepareForClose();
                    await successor.dispose();
                }
            } finally {
                lifetime.abort();
                fixture.client.prepareForClose();
                await (closing ?? first.dispose());
                await draining;
                await fixture.close();
            }
        } finally { await home.close(); }
    });
}, 30_000);


it.each([
    { restart: 'automatic turn-end pool move', reason: 'soft_threshold' },
    { restart: 'a service update restart', reason: 'credential_renewed' },
] as const)('allows Codex steering during $restart, then protects the next answer', ({ reason }) =>
    withCodexEngine(async engine => {
        const home = await createProtectedFirstInputHomeHarness();
        const lifetime = new AbortController();
        const acknowledged = createDeferred();
        const signaled = createDeferred();
        const retire = createDeferred();
        try {
            const fixture = await home.createSession('active answer', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
            const { sessionId } = fixture;
            const pid = process.pid;
            const trackingKey = legacyPidSessionTrackingKey(pid);
            const tracked: TrackedSession = { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
                processCommandHash: 'first-runner', processStartTimeMs: 1 };
            const queue = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false });
            const first = await openSession({ ...engine, onRunnerRestartAdmission: () => {} }, null, undefined, undefined, fixture);
            const prompts = () => engine.vendor.prompts.map(prompt => prompt.text);
            let replacement: ReturnType<typeof requestPlannedRunnerRestart> | undefined;
            try {
                await vi.waitFor(() => expect(prompts()).toEqual(['active answer']), { timeout: 5_000 });
                replacement = requestPlannedRunnerRestart({
                    sessionId, tracked, reason,
                    deferral: { kind: 'connected_service_switch', source: 'automatic', policy: 'defer_until_turn_boundary',
                        target: { serviceId: 'happier.agent.codex/openai-codex', profileId: 'pool-next', groupId: 'pool', generation: 1 },
                        turnDeferralQueue: queue, signal: lifetime.signal },
                    restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                    isProcessSafeToSignal: async () => true,
                    prepareSignal: (signal, acknowledgeForegroundWait) => prepareSessionRunnerRestartAdmission({
                        expectedPid: pid, signal,
                        acknowledgeForegroundWait: () => { acknowledgeForegroundWait(); acknowledged.resolve(); },
                        callRpc: (request, signal) => fixture.client.rpcHandlerManager.invokeLocal(
                            SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request, { signal },
                        ),
                    }),
                    requestSignal: async request => {
                        if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                        signaled.resolve();
                        await retire.promise;
                        return { status: 'requested' };
                    },
                }, true);
                await Promise.race([acknowledged.promise, replacement.then(outcome => {
                    throw new Error('Restart settled before acknowledging the active answer: ' + JSON.stringify(outcome));
                })]);

                const steer = 'Clarify the running answer';
                await fixture.enqueueOwnerInput(steer, undefined, undefined, { v: 1, kind: 'steer_now' });
                await vi.waitFor(() => expect(engine.vendor.steers).toEqual([expect.stringContaining(steer)]), { timeout: 5_000 });
                const next = await fixture.enqueueOwnerInput('Next answer', undefined, undefined, { v: 1, kind: 'enqueue' });
                await engine.vendor.say('The original answer');
                await engine.vendor.finishTurn();
                await signaled.promise;
                expect(prompts()).toEqual(['active answer']);
                expect((await fixture.readPending()).find(row => row.localId === next))
                    .toMatchObject({ status: 'queued', deliveryState: null });
                fixture.client.prepareForClose();
                await first.dispose();
                retire.resolve();
                await expect(replacement).resolves.toMatchObject({ signaled: true });
            } finally {
                lifetime.abort();
                retire.resolve();
                fixture.client.prepareForClose();
                await first.dispose();
                await replacement?.catch(() => undefined);
                await fixture.close();
            }
        } finally { await home.close(); }
    }), 30_000);

it.each([
    'right after the queue take', 'preparing the native write', 'during the native handover', 'after provider acceptance',
    'generation blocked before observation', 'generation blocked during observation', 'preparation parked during observation',
    'three messages waiting', 'messages arriving every 700 ms', 'manual account choice with messages waiting',
    'caller disappears at the boundary', 'next-turn input arriving after an accepted choice',
] as const)(
    'replaces a runner once without losing or overtaking foreground input (%s)',
    async phase => {
        const generationBlocked = phase === 'generation blocked before observation' || phase === 'generation blocked during observation';
        const preparationParked = phase === 'preparation parked during observation';
        const accountChangeNeeded = generationBlocked || preparationParked;
        const lateNextTurn = phase === 'next-turn input arriving after an accepted choice';
        const manualChoice = phase === 'manual account choice with messages waiting' || lateNextTurn;
        const waitingChange = phase === 'three messages waiting' || phase === 'messages arriving every 700 ms' || manualChoice
            || phase === 'caller disappears at the boundary';
        const streaming = phase === 'messages arriving every 700 ms';
        const callerDisappears = phase === 'caller disappears at the boundary';
        let reached = false;
        const proceed = createDeferred();
        const firstDecision = createDeferred();
        const pause = async (text: string) => {
            if (text !== '3') return;
            reached = true;
            await proceed.promise;
        };
        await withClaudeEngine(async engine => {
            const home = await createProtectedFirstInputHomeHarness();
            try {
                let claimObserved = false;
                let third: string | undefined;
                let fourth: string | undefined;
                let fourthQueuedLocally = false;
                let observeCompletingTurn = false;
                let terminalReceiptSeen = false;
                const returnTerminalReceipt = createDeferred();
                const fixture = await home.createSession('1', {
                    enqueueViaAccountHttp: true, metadata: { path: engine.cwd },
                    async deliverSocketReply({ event, request, response }) {
                        if (phase === 'right after the queue take' && event === 'pending-materialize-next'
                            && third && (response as { message?: { localId?: string } } | undefined)?.message?.localId === third) {
                            claimObserved = true;
                        }
                        if (observeCompletingTurn && event === 'session-turn-mutation'
                            && (request as { action?: string }).action === 'complete') {
                            terminalReceiptSeen = true;
                            await returnTerminalReceipt.promise;
                        }
                        return response;
                    },
                });
                const { sessionId } = fixture;
                if (lateNextTurn) {
                    const rawSettings = { sessionPendingQueueDrainMode: 'drain_all' };
                    setActiveAccountSettingsSnapshot({ source: 'network', rawSettings, settings: accountSettingsParse(rawSettings),
                        settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [],
                        scopeKey: resolveAccountSettingsScopeKey({ token: fixture.token }) });
                }
                const pid = process.pid;
                const trackingKey = legacyPidSessionTrackingKey(pid);
                const tracked: TrackedSession = { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
                    processCommandHash: 'first-runner', processStartTimeMs: 1 };
                let receiving: ReturnType<typeof createSessionRunnerRestartAdmission> | undefined;
                let drainPending: SessionProviderInputConsumer<unknown, unknown>['drainPending'] | undefined;
                const parked = createDeferred();
                const pausedDuringTurn = createDeferred();
                let waitingForGate = false;
                const first = await openSession({
                    ...engine,
                    onRunnerRestartAdmission: (handler, drain) => { receiving = handler; drainPending = drain; },
                    onPausedRunnerInput: () => {
                        if (waitingForGate) parked.resolve();
                        else pausedDuringTurn.resolve();
                    },
                    ...(accountChangeNeeded ? { beforeInputMetadataRefresh: async () => {
                        if (engine.vendor.prompts.map(prompt => prompt.text).join(',') !== '1,2') return;
                        await pause('3');
                        if (preparationParked) throw Object.assign(new Error('Preparation needs the replacement account'), { status: 'preparation_pending' });
                    } } : {}),
                    ...(preparationParked ? { onRunnerInputQueue: inputQueue => {
                        const unsubscribe = inputQueue.subscribeChanges(batch => {
                            if (!fourth || !batch || batch.message.localId !== third) return;
                            unsubscribe();
                            // Stage a second local delivery at the queue boundary. Its original
                            // is already at SQLite Home, so killing this runner also tests replay.
                            inputQueue.pushIsolate({ text: '4', localId: fourth }, batch.mode);
                            fourthQueuedLocally = inputQueue.size() === 1;
                        });
                    } } : {}),
                }, null, undefined, undefined, fixture);
                const enforce = () => fixture.client.rpcHandlerManager.invokeLocal(SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, {
                    action: 'enforce', reason: 'generation_pending', epochId: 'generation-1',
                    serviceId: 'happier.agent.claude/claude-subscription', groupId: 'pool',
                });
                const clear = () => requestSessionProviderInputAdmission({
                    action: 'clear', epochId: 'generation-1',
                    serviceId: 'happier.agent.claude/claude-subscription', groupId: 'pool',
                    callRpc: (method, request) => fixture.client.rpcHandlerManager.invokeLocal(method, request),
                });
                if (!receiving || !drainPending) throw new Error('Missing receiving runner admission');
                const drain = drainPending;
                const lifetime = new AbortController();
                const signalGate = createDeferred();
                let signalEntered = false;
                const queue = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false });
                let closing: Promise<void> | undefined;
                let replacement: ReturnType<typeof requestPlannedRunnerRestart> | undefined;
                let decisionObserved = false;
                void firstDecision.promise.then(() => { decisionObserved = true; });
                const signals: string[][] = [];
                const waiting = lateNextTurn ? ['3'] : waitingChange ? ['3', '4', '5'] : ['3', '4', '5', '6', '7'];
                let arrivals: Promise<void> | undefined;
                let parkedDrain: ReturnType<typeof drain> | undefined;
                let enforcementSettled = false;
                let firstAttempt: string | undefined;
                const later: string[] = [];
                const prompts = () => engine.vendor.prompts.map(prompt => prompt.text);
                const answer = async (message: string) => {
                    await vi.waitFor(() => expect(prompts().at(-1)).toBe(message), { timeout: 5_000 });
                    await engine.vendor.say('Answer ' + message);
                    await engine.vendor.finishTurn();
                };
                try {
                    await answer('1');
                    await fixture.enqueueOwnerInput('2');
                    await vi.waitFor(() => expect(prompts()).toEqual(['1', '2']), { timeout: 5_000 });
                    if (!lateNextTurn) third = await fixture.enqueueOwnerInput('3');
                    for (const text of waiting.slice(1)) later.push(await fixture.enqueueOwnerInput(text));
                    [fourth] = later;
                    if (!waitingChange) await answer('2');
                    if (waitingChange) {
                        expect(prompts()).toEqual(['1', '2']);
                    } else if (phase === 'right after the queue take') {
                        await vi.waitFor(() => expect(claimObserved, 'SQLite Home took message 3').toBe(true), { timeout: 5_000 });
                    } else await vi.waitFor(async () => {
                        expect(reached).toBe(true);
                        if (preparationParked) expect(fourthQueuedLocally).toBe(true);
                        const rows = await fixture.readPending();
                        expect(rows.filter(row => later.includes(row.localId))).toEqual(expect.arrayContaining(later.map(localId =>
                            expect.objectContaining({ localId, status: 'queued', deliveryState: null }))));
                        if (phase === 'after provider acceptance') {
                            expect((await fixture.readTranscript()).find(row => row.localId === third))
                                .toMatchObject({ deliveryResolution: { kind: 'provider_accepted' } });
                        } else {
                            expect(rows.find(row => row.localId === third)).toMatchObject({ deliveryState: 'delivering' });
                        }
                    }, { timeout: 5_000 });
                    if (phase === 'generation blocked before observation') await expect(enforce()).resolves.toEqual({ status: 'enforced' });
                    replacement = requestPlannedRunnerRestart({
                        sessionId, tracked, reason: 'soft_threshold',
                        deferral: { kind: 'connected_service_switch', source: manualChoice ? 'manual' : 'automatic', policy: 'defer_until_turn_boundary',
                            target: { serviceId: 'happier.agent.claude/claude-subscription', profileId: 'profile-b', groupId: 'pool', generation: 1 },
                            turnDeferralQueue: queue, signal: lifetime.signal },
                        restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                        isProcessSafeToSignal: async () => true,
                        prepareSignal: (signal, acknowledgeForegroundWait) => prepareSessionRunnerRestartAdmission({
                            expectedPid: pid, signal, boundarySignal: lifetime.signal, acknowledgeForegroundWait, accountChoice: manualChoice,
                            onHold: attempt => { tracked.plannedRestartAdmission = attempt; },
                            callRpc: async (request, callSignal) => {
                                firstAttempt ??= request.requestId;
                                if (waitingChange && !callerDisappears && request.requestId !== firstAttempt) {
                                    // Model the next RPC taking longer than the old runner's next queue take.
                                    if (!callSignal?.aborted) await new Promise<void>(resolve =>
                                        callSignal?.addEventListener('abort', () => resolve(), { once: true }));
                                }
                                const result = await fixture.client.rpcHandlerManager.invokeLocal(
                                    SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request, { signal: callSignal },
                                ) as Awaited<ReturnType<typeof receiving>>;
                                if (['busy', 'foreground_settled'].includes(result.status)) firstDecision.resolve();
                                return result;
                            },
                        }),
                        ...(waitingChange || phase === 'during the native handover' || phase === 'after provider acceptance' ? {
                            waitForChildTurns: (signal, admission, acknowledgeBoundary) => waitForSessionRunnerChildTurns({
                                signal, admission, acknowledgeBoundary, readRuns: async () => ({ runs: [] }),
                                assertSessionProcessCurrent: async () => {}, readForegroundActivity: () => null,
                                ...(waitingChange ? { holdInput: async () => {
                                    waitingForGate = true;
                                    parkedDrain = drain({ abortSignal: signal });
                                    await parked.promise;
                                    const rows = await fixture.readPending();
                                    expect(rows.find(row => row.localId === third)).toMatchObject({ status: 'queued', deliveryState: null });
                                    await expect(enforce()).resolves.toEqual({ status: 'enforced' });
                                    enforcementSettled = true;
                                } } : {}),
                            }),
                        } : {}),
                        requestSignal: async request => {
                            try {
                                if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                                if (callerDisappears) {
                                    signalEntered = true;
                                    await signalGate.promise;
                                    if (lifetime.signal.aborted) return { status: 'skipped_stale_owner' };
                                }
                                signals.push(prompts());
                                fixture.client.prepareForClose();
                                proceed.resolve();
                                closing = first.dispose();
                                return { status: 'requested' };
                            } finally { firstDecision.resolve(); }
                        },
                    });
                    void replacement.finally(firstDecision.resolve).catch(() => undefined);
                    await vi.waitFor(() => expect(decisionObserved, 'restart preparation decision').toBe(true), { timeout: 8_000 });
                    if (phase === 'generation blocked during observation') {
                        expect(signals).toEqual([]);
                        await expect(enforce()).resolves.toEqual({ status: 'enforced' });
                    }
                    if (preparationParked) {
                        expect(signals).toEqual([]);
                        proceed.resolve();
                    }
                    if (waitingChange) {
                        if (lateNextTurn) {
                            third = await fixture.enqueueOwnerInput('3');
                            await pausedDuringTurn.promise;
                            expect((await fixture.readPending()).find(row => row.localId === third),
                                'the next turn must stay at Home while the old account is answering').toMatchObject({
                                status: 'queued', deliveryState: null,
                            });
                        }
                        if (streaming) {
                            arrivals = (async () => {
                                for (const text of ['6', '7', '8', '9']) {
                                    await new Promise(resolve => setTimeout(resolve, 700));
                                    waiting.push(text);
                                    later.push(await fixture.enqueueOwnerInput(text));
                                }
                            })();
                            await vi.waitFor(() => expect(waiting).toContain('6'));
                        }
                        if (lateNextTurn) observeCompletingTurn = true;
                        await answer('2');
                        if (lateNextTurn) {
                            await vi.waitFor(() => expect(terminalReceiptSeen).toBe(true), { timeout: 5_000 });
                            expect((await fixture.readPending()).find(row => row.localId === third),
                                'the next turn must stay at Home while the terminal receipt is returning').toMatchObject({
                                status: 'queued', deliveryState: null,
                            });
                            returnTerminalReceipt.resolve();
                        }
                        await vi.waitFor(() => expect(enforcementSettled, 'generation enforcement must finish while receiving admission is closed').toBe(true), { timeout: 5_000 });
                        if (callerDisappears) {
                            await vi.waitFor(() => expect(signalEntered || prompts().length > 2).toBe(true), { timeout: 8_000 });
                            expect(prompts()).toEqual(['1', '2']);
                            lifetime.abort();
                            signalGate.resolve();
                            await expect(replacement).resolves.toMatchObject({ signaled: false });
                            await clear();
                            for (const text of waiting) await answer(text);
                            expect(prompts()).toEqual(['1', '2', ...waiting]);
                            return;
                        }
                        await vi.waitFor(() => expect(signals.length > 0 || prompts().length > 2).toBe(true), { timeout: 8_000 });
                        expect(signals[0], 'the account must change before the old runner takes message 3').toEqual(['1', '2']);
                    } else if (!accountChangeNeeded) {
                        expect(signals).toEqual([]);
                        proceed.resolve();
                        // A subsequent take can beat the next signal. Let that turn finish here too.
                        for (const text of waiting) {
                            await vi.waitFor(() => expect(!!closing || prompts().at(-1) === text, `replacement or prompt ${text}`).toBe(true),
                                { timeout: 8_000 });
                            if (closing) break;
                            await answer(text);
                        }
                    }
                    await vi.waitFor(() => expect(signals).toHaveLength(1), { timeout: 8_000 });
                    await expect(replacement).resolves.toMatchObject({ signaled: true });
                    if (accountChangeNeeded || waitingChange) expect(signals[0]).toEqual(['1', '2']);
                    else expect(signals[0].slice(0, 3)).toEqual(['1', '2', '3']);
                    await closing;
                    await fixture.restartPublisher({ retireBeforeDispatch: true });
                    // The replacement reopens the same native conversation under a new publisher.
                    const successor = await openSession(engine, null, first.readMetadata() ?? undefined, undefined, fixture);
                    try {
                        await arrivals;
                        for (const text of waiting.slice(signals[0].length - 2)) {
                            await answer(text);
                        }
                        expect(prompts()).toEqual(['1', '2', ...waiting]);
                        const answers = ['1', '2', ...waiting].map(text => 'Answer ' + text);
                        await vi.waitFor(async () => {
                            const transcript = await fixture.readTranscript();
                            expect(transcript.flatMap(row => {
                                const body = JSON.stringify(row.content);
                                return answers.filter(text => body.includes(JSON.stringify(text)));
                            })).toEqual(answers);
                            expect((await fixture.readPending()).filter(row => (row.localId === third || later.includes(row.localId)))).toEqual([]);
                        }, { timeout: 5_000 });
                    } finally {
                        fixture.client.prepareForClose();
                        await successor.dispose();
                    }
                } finally {
                    proceed.resolve();
                    lifetime.abort();
                    signalGate.resolve();
                    returnTerminalReceipt.resolve();
                    parked.resolve();
                    await arrivals?.catch(() => undefined);
                    await replacement?.catch(() => undefined);
                    await parkedDrain;
                    fixture.client.prepareForClose();
                    await (closing ?? first.dispose());
                    await fixture.close();
                }
            } finally {
                if (lateNextTurn) resetActiveAccountSettingsSnapshotForTests();
                await home.close();
            }
        }, false, {
            ...(phase === 'preparing the native write' || phase === 'right after the queue take' ? { beforePromptWrite: pause } : {}),
            ...(phase === 'during the native handover' ? { beforePromptRead: pause } : {}),
            ...(phase === 'after provider acceptance' ? { afterPromptRead: pause } : {}),
        });
    },
    90_000,
);

it('signals a replacement while only a quiet file review note is queued', async () => {
    await withClaudeEngine(async engine => {
        let receiving: ReturnType<typeof createSessionRunnerRestartAdmission> | undefined;
        const conversation = await openSession({
            ...engine,
            onRunnerRestartAdmission: handler => { receiving = handler; },
            onRunnerInputQueue: queue => queue.pushIsolate({
                text: 'A review note for the next turn', localId: 'review-note',
                fileReviewNote: { action: 'discard', paths: ['src/sample.ts'] },
            }, { permissionMode: 'default' }),
        }, null);
        const pid = process.pid;
        const sessionId = 'engine-session';
        const trackingKey = legacyPidSessionTrackingKey(pid);
        const tracked: TrackedSession = {
            trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
            processCommandHash: 'first-runner', processStartTimeMs: 1,
        };
        try {
            if (!receiving) throw new Error('Missing receiving runner admission');
            const callRpc = receiving;
            const result = await requestPlannedRunnerRestart({
                sessionId, tracked, reason: 'soft_threshold', deferral: { kind: 'none' },
                restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                isProcessSafeToSignal: async () => true,
                prepareSignal: signal => prepareSessionRunnerRestartAdmission({ expectedPid: pid, signal, callRpc }),
                requestSignal: async request => await request.shouldSignal()
                    ? { status: 'requested' } : { status: 'skipped_stale_owner' },
            });
            expect(result).toMatchObject({ signaled: true });
            expect(engine.vendor.prompts).toEqual([]);
        } finally {
            await conversation.dispose();
        }
    });
}, 30_000);

it('protects direct foreground input before the provider reports a turn', async () => {
    let reached = false;
    const proceed = createDeferred();
    await withClaudeEngine(async engine => {
        let receiving: ReturnType<typeof createSessionRunnerRestartAdmission> | undefined;
        const conversation = await openSession({ ...engine, onRunnerRestartAdmission: handler => { receiving = handler; } }, null);
        const sessionId = 'engine-session';
        const trackingKey = legacyPidSessionTrackingKey(process.pid);
        const tracked: TrackedSession = { trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
            processCommandHash: 'first-runner', processStartTimeMs: 1 };
        const lifetime = new AbortController();
        const signals: string[] = [];
        try {
            await conversation.send('Direct user input');
            await vi.waitFor(() => expect(reached).toBe(true), { timeout: 5_000 });
            if (!receiving) throw new Error('Missing receiving runner admission');
            const callRpc = receiving;
            const result = await requestPlannedRunnerRestart({
                sessionId, tracked, reason: 'soft_threshold', deferral: { kind: 'none' },
                restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                isProcessSafeToSignal: async () => true,
                prepareSignal: signal => prepareSessionRunnerRestartAdmission({
                    expectedPid: process.pid, signal: AbortSignal.any([signal, lifetime.signal]), callRpc,
                }),
                requestSignal: async request => {
                    if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                    signals.push('replacement');
                    return { status: 'requested' };
                },
            });
            expect(result).toMatchObject({ signaled: false, notSignaledReason: 'turn_in_progress' });
            expect(signals).toEqual([]);
            proceed.resolve();
            await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([expect.stringContaining('Direct user input')]),
                { timeout: 5_000 });
            await engine.vendor.say('Direct reply');
            await engine.vendor.finishTurn();
            await vi.waitFor(() => expect(conversation.readOutcomes()).toEqual([expect.objectContaining({ status: 'completed' })]),
                { timeout: 5_000 });
        } finally {
            proceed.resolve();
            lifetime.abort();
            await conversation.dispose();
        }
    }, false, { beforePromptWrite: async text => {
        if (!text.includes('Direct user input')) return;
        reached = true;
        await proceed.promise;
    } });
}, 30_000);
