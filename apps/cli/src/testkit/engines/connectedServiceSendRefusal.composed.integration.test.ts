import { expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExecutionRunListResponseSchema, isExecutionRunActive } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

import { createSessionRunnerRestartAdmission, prepareSessionRunnerRestartAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { readSessionRunnerRestartAdmissionCurrent } from '@/daemon/plannedRunnerRestart/sessionRunnerRestartAdmission';
import { createConnectedServiceSwitchDeferralQueue } from '@/daemon/connectedServices/sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import { requestPlannedRunnerRestart } from '@/daemon/plannedRunnerRestart/requestPlannedRunnerRestart';
import { waitForSessionRunnerChildTurns } from '@/daemon/plannedRunnerRestart/waitForSessionRunnerChildTurns';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { createDeferred } from '@/testkit/async/deferred';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withClaudeEngine } from './claude';
import { createRunParentSession, openSession, startRun } from './host';

it.each([
    { boundary: 'before the write', retirement: 'pool restart', reason: 'host_retired_before_dispatch' },
    { boundary: 'during the write', retirement: 'pool restart', reason: 'delivery_outcome_uncertain' },
    { boundary: 'before the write', retirement: 'explicit Stop', reason: 'provider_unavailable_before_acceptance' },
    { boundary: 'before the write', retirement: 'ordinary runtime exit', reason: 'provider_unavailable_before_acceptance' },
] as const)('settles a Claude prompt interrupted $boundary by $retirement', ({ boundary, retirement, reason }) => withClaudeEngine(async engine => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('First message', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
        const { sessionId } = fixture;
        const pid = process.pid;
        const trackingKey = legacyPidSessionTrackingKey(pid);
        const tracked: TrackedSession = { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
            processCommandHash: 'first-runner', processStartTimeMs: 1 };
        const hold = new AbortController();
        const controlToken = 'test-control-token';
        const daemon = createDaemonControlApp({
            getChildren: () => [tracked], machineId: 'machine', controlToken,
            stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => ({ type: 'success', sessionId }),
            requestShutdown() {}, onHappySessionWebhook() {},
        });
        try {
            await daemon.listen({ host: '127.0.0.1', port: 0 });
            const address = daemon.server.address();
            if (!address || typeof address === 'string') throw new Error('Missing daemon control listener');
            const target = { pid, httpPort: address.port, controlToken };
            const admission = createSessionRunnerRestartAdmission(() => fixture.client.rpcHandlerManager, {
                readHoldCurrent: (request, signal) => readSessionRunnerRestartAdmissionCurrent(request, { target, signal }),
            });
            const first = await openSession(
                { ...engine, env: { ANTHROPIC_API_KEY: 'stand-in-profile-a' } }, null, undefined, undefined,
                { ...fixture, readConnectedServiceReplacement: admission.readConnectedServiceReplacement },
            );
            const exec = engine.services.exec as ExecService;
            let enteredTransport = false;
            const releaseTransport = createDeferred();
            let closing: Promise<void> | undefined;
            try {
                const prompts = () => engine.vendor.prompts.map(prompt => prompt.text);
                await vi.waitFor(() => expect(prompts()).toEqual(['First message']), { timeout: 5_000 });
                await engine.vendor.hitUsageLimit();
                await vi.waitFor(async () => {
                    expect((await fixture.client.readSessionTurnsProjection())?.turns)
                        .toEqual([expect.objectContaining({ status: 'failed' })]);
                }, { timeout: 5_000 });

                const spawnClient = exec.clients.spawn.bind(exec.clients);
                const spawn = vi.spyOn(exec.clients, 'spawn').mockImplementationOnce(async (spec, options) => {
                    if (boundary === 'before the write') {
                        // The process fails to launch, before Claude could receive any bytes.
                        enteredTransport = true;
                        await releaseTransport.promise;
                        throw new Error('Claude process retired before launch');
                    }
                    if (spec.kind !== 'jsonStream') throw new Error('Expected the Claude process transport');
                    const handle = await spawnClient<'jsonStream'>(spec, options);
                    const write = handle.client.write.bind(handle.client);
                    vi.spyOn(handle.client, 'write').mockImplementation(async record => {
                        if (record && typeof record === 'object' && 'type' in record && record.type === 'user') {
                            // The process transport loses the write result.
                            enteredTransport = true;
                            await releaseTransport.promise;
                            throw new Error('Claude process transport closed during write');
                        }
                        await write(record);
                    });
                    return handle;
                });
                const followUp = await fixture.enqueueOwnerInput('Follow-up message');
                const later = await fixture.enqueueOwnerInput('Later message');
                await vi.waitFor(() => expect(enteredTransport).toBe(true), { timeout: 5_000 });
                expect(prompts()).toEqual(['First message']);
                expect((await fixture.readPending()).find(row => row.localId === followUp))
                    .toMatchObject({ deliveryState: 'delivering' });

                const deferral = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false, emitSessionEvent() {} });
                const retiring = vi.spyOn(fixture.client, 'retireUndispatchedProviderInput');
                try {
                    if (retirement === 'explicit Stop') {
                        closing = fixture.client.rpcHandlerManager.invokeLocal(RPC_METHODS.KILL_SESSION, {}).then(async result => {
                            expect(result).toEqual({ status: 'requested' });
                            await first.dispose();
                        });
                        void closing.catch(() => undefined);
                    } else if (retirement === 'ordinary runtime exit') {
                        closing = first.endRuntime();
                    } else {
                        const restart = requestPlannedRunnerRestart({
                            sessionId, tracked, reason: 'connected_service_switch',
                            deferral: { kind: 'connected_service_switch', source: 'automatic', policy: 'defer_until_turn_boundary',
                                target: { serviceId: 'happier.agent.claude/anthropic', profileId: 'profile-b', groupId: 'pool', generation: 1 }, turnDeferralQueue: deferral },
                            restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                            isProcessSafeToSignal: async () => true,
                            prepareSignal: signal => prepareSessionRunnerRestartAdmission({
                                expectedPid: pid, signal: AbortSignal.any([signal, hold.signal]),
                                onHold: attempt => { tracked.plannedRestartAdmission = attempt; },
                                callRpc: (request, signal) => admission(request, signal),
                            }),
                            requestSignal: async request => {
                                if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                                closing = first.dispose();
                                return { status: 'requested' };
                            },
                        });
                        await expect(restart).resolves.toMatchObject({ signaled: true });
                    }
                    await vi.waitFor(() => expect(retiring).toHaveBeenCalled(), { timeout: 5_000 });
                    releaseTransport.resolve();
                    await closing;
                } finally {
                    retiring.mockRestore();
                }
                expect(prompts()).toEqual(['First message']);
                await vi.waitFor(async () => {
                    expect((await fixture.readPending()).find(row => row.localId === followUp))
                        .toMatchObject({ deliveryBlockedReason: reason });
                }, { timeout: 5_000 });

                const stored = first.readMetadata();
                await fixture.restartPublisher({ retireBeforeDispatch: true });
                if (reason !== 'host_retired_before_dispatch') {
                    expect((await fixture.readPending()).find(row => row.localId === followUp))
                        .toMatchObject({ deliveryBlockedReason: reason });
                    expect((await fixture.readPending()).find(row => row.localId === later))
                        .toMatchObject({ status: 'queued', deliveryState: null });
                    await expect(fixture.materializeWithoutLocalDelivery()).resolves.toMatchObject({ didMaterialize: false });
                    return;
                }
                const successor = await openSession(
                    { ...engine, env: { ANTHROPIC_API_KEY: 'stand-in-profile-b' } }, null, stored ?? undefined, undefined, fixture,
                );
                try {
                    await vi.waitFor(() => expect(prompts()).toEqual(['First message', 'Follow-up message']), { timeout: 5_000 });
                    expect((await fixture.readPending()).find(row => row.localId === later))
                        .toMatchObject({ status: 'queued', deliveryState: null });
                    expect(spawn.mock.calls.map(([spec]) => spec.launch.env?.ANTHROPIC_API_KEY))
                        .toEqual(['stand-in-profile-a', 'stand-in-profile-b']);
                } finally {
                    fixture.client.prepareForClose();
                    await successor.dispose();
                }
            } finally {
                releaseTransport.resolve();
                await (closing ?? first.dispose());
            }
        } finally {
            hold.abort();
            await daemon.close();
            await fixture.close();
        }
    } finally {
        await home.close();
    }
}), 30_000);

it.each(['account change', 'version refresh'] as const)(
    'serves the Session while a Run defers %s and hands over only at the idle boundary',
    replacement => withClaudeEngine(engine => withClaudeEngine(async background => {
    const home = await createProtectedFirstInputHomeHarness();
    try {
        const fixture = await home.createSession('First message', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
        const { sessionId } = fixture;
        const pid = process.pid;
        const trackingKey = legacyPidSessionTrackingKey(pid);
        const tracked: TrackedSession = { trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon',
            processCommandHash: 'first-runner', processStartTimeMs: 1 };
        const releaseHold = new AbortController();
        const controlToken = 'test-control-token';
        const daemon = createDaemonControlApp({
            getChildren: () => [tracked], machineId: 'machine', controlToken,
            stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => ({ type: 'success', sessionId }),
            requestShutdown() {}, onHappySessionWebhook() {},
        });
        try {
            await daemon.listen({ host: '127.0.0.1', port: 0 });
            const address = daemon.server.address();
            if (!address || typeof address === 'string') throw new Error('Missing daemon control listener');
            const target = { pid, httpPort: address.port, controlToken };
            let sawHeldClaim = false;
            const admission = createSessionRunnerRestartAdmission(() => fixture.client.rpcHandlerManager, {
                readHoldCurrent: async (request, signal) => {
                    const current = await readSessionRunnerRestartAdmissionCurrent(request, { target, signal });
                    if (current && !request.retirement) sawHeldClaim = true;
                    return current;
                },
            });
            const launch = vi.spyOn((engine.services.exec as ExecService).clients, 'spawn');
            const first = await openSession({ ...engine, env: { ANTHROPIC_API_KEY: 'stand-in-profile-a' } },
                null, undefined, undefined, { ...fixture, readConnectedServiceReplacement: admission.readConnectedServiceReplacement });
            const prompts = () => engine.vendor.prompts.map(prompt => prompt.text);
            let closing: Promise<void> | undefined;
            let later: string | undefined;
            let signaled = 0;
            let restart: ReturnType<typeof requestPlannedRunnerRestart> | undefined;
            let run: Awaited<ReturnType<typeof startRun>> | undefined;
            const successorKey = replacement === 'account change' ? 'stand-in-profile-b' : 'stand-in-profile-a';
            try {
                await vi.waitFor(() => expect(prompts()).toEqual(['First message']), { timeout: 5_000 });
                await engine.vendor.finishTurn();
                await vi.waitFor(async () => {
                    expect((await fixture.client.readSessionTurnsProjection())?.turns)
                        .toEqual([expect.objectContaining({ status: 'completed' })]);
                }, { timeout: 5_000 });
                const child = await startRun(background, 'Background work', {
                    bounded: true, attached: createRunParentSession(background, undefined, sessionId),
                });
                run = child;
                await vi.waitFor(() => expect(background.vendor.prompts.map(prompt => prompt.text)).toEqual(['Background work']));
                const waitingForRun = Promise.withResolvers<void>();
                const foreground = 'A message while the Run is working';
                restart = requestPlannedRunnerRestart({
                    sessionId, tracked, reason: replacement === 'account change' ? 'soft_threshold' : 'version_runtime_refresh',
                    deferral: replacement === 'account change'
                        ? { kind: 'connected_service_switch', source: 'automatic', policy: 'defer_until_turn_boundary',
                            target: { serviceId: 'happier.agent.claude/anthropic', profileId: 'profile-b', groupId: 'pool', generation: 1 },
                            turnDeferralQueue: createConnectedServiceSwitchDeferralQueue({}), signal: releaseHold.signal }
                        : { kind: 'none' },
                    restartRequestedSessions: new Set(), trackedSessionsByKey: new Map([[trackingKey, tracked]]),
                    isProcessSafeToSignal: async () => true,
                    prepareSignal: signal => prepareSessionRunnerRestartAdmission({
                        expectedPid: pid, signal: AbortSignal.any([signal, releaseHold.signal]),
                        onHold: attempt => { tracked.plannedRestartAdmission = attempt; },
                        callRpc: (request, signal) => admission(request, signal),
                    }),
                    waitForChildTurns: (signal, receivingAdmission, acknowledgeBoundary) => waitForSessionRunnerChildTurns({
                        signal: AbortSignal.any([signal, releaseHold.signal]),
                        admission: receivingAdmission, acknowledgeBoundary,
                        readRuns: async request => {
                            const list = ExecutionRunListResponseSchema.parse(await child.readAppRunList(request));
                            if (list.runs.some(isExecutionRunActive)) waitingForRun.resolve();
                            return list;
                        },
                        assertSessionProcessCurrent: async () => {},
                        readForegroundActivity: () => first.working ? 'turn_in_progress' : null,
                    }),
                    requestSignal: async request => {
                        if (!await request.shouldSignal()) return { status: 'skipped_stale_owner' };
                        signaled++;
                        const followUp = await fixture.enqueueOwnerInput('Follow-up message');
                        later = await fixture.enqueueOwnerInput('Later message');
                        await vi.waitFor(() => expect(sawHeldClaim || prompts().length > 1).toBe(true), { timeout: 5_000 });
                        expect(prompts()).toEqual(['First message', foreground]);
                        const pending = await fixture.readPending();
                        expect(pending.find(row => row.localId === followUp)).toMatchObject({ status: 'queued', deliveryState: null });
                        expect(pending.find(row => row.localId === later)).toMatchObject({ status: 'queued', deliveryState: null });
                        closing = first.dispose();
                        return { status: 'requested' };
                    },
                });
                await Promise.race([
                    waitingForRun.promise,
                    restart.then(result => { throw new Error(`The replacement did not wait for the background Run: ${JSON.stringify(result)}`); }),
                ]);
                await fixture.enqueueOwnerInput(foreground);
                await vi.waitFor(() => expect(sawHeldClaim || prompts().includes(foreground)).toBe(true), { timeout: 10_000 });
                expect(prompts()).toEqual(['First message', foreground]);
                expect(child.readRun()).toMatchObject({ status: 'running' });
                await engine.vendor.say('The old program answered.');
                await engine.vendor.finishTurn();
                await vi.waitFor(async () => {
                    expect((await fixture.client.readSessionTurnsProjection())?.turns.map(turn => turn.status))
                        .toEqual(['completed', 'completed']);
                }, { timeout: 10_000 });
                expect(signaled).toBe(0);
                await background.vendor.say('The background Run is finished.');
                await background.vendor.finishTurn();
                await expect(restart).resolves.toMatchObject({ signaled: true });
                expect(signaled).toBe(1);
                await closing;
                const stored = first.readMetadata();
                releaseHold.abort();
                await fixture.restartPublisher({ retireBeforeDispatch: true });
                const successor = await openSession({ ...engine, env: { ANTHROPIC_API_KEY: successorKey } },
                    null, stored ?? undefined, undefined, fixture);
                try {
                    await vi.waitFor(() => expect(prompts()).toEqual(['First message', foreground, 'Follow-up message']), { timeout: 5_000 });
                    expect(launch.mock.calls.map(([spec]) => spec.launch.env?.ANTHROPIC_API_KEY))
                        .toEqual(['stand-in-profile-a', successorKey]);
                    // The successor is still answering the first parked input. The later one must stay queued.
                    expect((await fixture.readPending()).find(row => row.localId === later))
                        .toMatchObject({ status: 'queued', deliveryState: null });
                } finally {
                    fixture.client.prepareForClose();
                    await successor.dispose();
                }
            } finally {
                releaseHold.abort();
                await restart?.catch(() => undefined);
                await run?.dispose();
                await (closing ?? first.dispose());
            }
        } finally {
            await daemon.close();
            await fixture.close();
        }
    } finally {
        await home.close();
    }
})), 90_000,
);
