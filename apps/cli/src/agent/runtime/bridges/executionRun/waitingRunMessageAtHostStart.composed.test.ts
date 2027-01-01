import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExecutionRunGetResponseSchema, readBackendTargetRefV2 } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';
import { readPendingExecutionRunWorkerUpdates, readRetainedExecutionRunRecord, retainExecutionRunStartedSession, retainExecutionRunState, retainExecutionRunWorkerUpdate } from '@/daemon/executionRunRegistry';
import { composeExecutionRunWorkerUpdate } from './executionRunWorkerUpdate';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { createSessionFollowWakeSignal } from '@/agent/runtime/session/follow/sessionFollowWakeSignal';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { OTHER_DEVICE_HEADER, withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

/** An Agent that continues a conversation reports that conversation's own id. */
const reopenedConversation = (request: AgentSessionOpenRequest) => request.kind === 'resume' ? request.providerSessionId : 'new-conversation';

/** What the last host saves for a kept background Agent that had answered when that host ended. */
const leaveAnsweredRun = async (runId: string, left: Readonly<{ directory: string; agentIdentity: Readonly<{ pluginId: string; localId: string }> }>,
    resumable = true, admittedAccountId?: string) => {
    const agentId = `${left.agentIdentity.pluginId}/${left.agentIdentity.localId}`;
    const backendTarget = { kind: 'builtInAgent' as const, agentId };
    await retainExecutionRunState({ runId, callId: `call-${runId}`,
        sidechainId: `side-${runId}`, sessionId: 'admitted-session', depth: 0, intent: 'agent',
        backendTarget, backendId: agentId, instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2, terminalOccurrenceId: 'first',
        launch: { cwd: left.directory }, ...(admittedAccountId ? { admittedAccountId } : {}),
        resumeHandle: resumable ? { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: `thread-${runId}` } : null,
        inputTurns: { occurrenceId: 'first', last: { turnId: 'first', inputIds: ['first'], state: 'completed' } }, latestToolResult: 'Done.' });
};

/**
 * A kept background Agent had answered when its Session's host ended, and a person wrote to it before the next start.
 * The whole host start is real, with the Session client's own Run host. Only Home's sockets and the Agent's SDK are stood in for.
 */
it('starts the Session although Runs of its last host have waiting messages, and then hands those over in order', { timeout: 90_000 }, async () => {
    const native = createNativeSessionBoundary(reopenedConversation);
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(async request => await native.open(request));
            await leaveAnsweredRun('run-kept', { directory, agentIdentity });
            await leaveAnsweredRun('run-lost', { directory, agentIdentity }, false);
            leaveMessage('run-kept', 'first question');
            leaveMessage('run-kept', 'second question');
            leaveMessage('run-lost', 'lost question');
        },
        run: async fixture => {
            const rows = async (runId: string) => (await (await fetch(
                `${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${runId}/pending`,
                { headers: { authorization: `Bearer ${fixture.credentials.token}` } })).json()).pending;
            const run = async (runId: string) => ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(
                SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, { verifiedPeerAuthority: 'present_user' })).run;

            await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 20_000 });
            expect(native.opens).toMatchObject([{ kind: 'resume', providerSessionId: 'thread-run-kept' }]);
            native.complete('First answer');
            await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 10_000 });
            native.complete('Second answer');
            await vi.waitFor(async () => expect(await rows('run-kept')).toEqual([]), { timeout: 10_000 });
            expect(native.inputs.map(input => input.inputIds)).toEqual([['first question'], ['second question']]);
            expect(native.opens).toHaveLength(1);

            // This one can't be reopened: its message says so instead of waiting for good.
            await vi.waitFor(async () => expect(await rows('run-lost')).toMatchObject([
                { localId: 'lost question', deliveryStatus: { status: 'blocked' } }]), { timeout: 10_000 });
            expect((await run('run-lost')).lifecycle).toMatchObject({ state: 'unavailable' });
            await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: 'run-kept' }, { verifiedPeerAuthority: 'present_user' });
        } });
});

it('hands over what a person wrote to an ended Run while the Session was cut off from its Home, after every outage', { timeout: 90_000 }, async () => {
    const native = createNativeSessionBoundary(reopenedConversation);
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        async beforeHostStart({ directory, agentIdentity, nativeOpen }) {
            nativeOpen.mockImplementation(async request => await native.open(request));
            await leaveAnsweredRun('run-kept', { directory, agentIdentity });
        },
        run: async fixture => {
            const pendingUrl = `${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/run-kept/pending`;
            const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json', [OTHER_DEVICE_HEADER]: '1' };
            const writeWhileAway = async (text: string) => {
                const away = new Promise<void>(resolve => {
                    const stop = fixture.session.subscribeToSessionConnectionState(state => { if (state.phase !== 'online') { stop(); resolve(); } });
                });
                const homeBack = fixture.loseHome();
                await away;
                const response = await fetch(pendingUrl, { method: 'POST', headers, body: JSON.stringify({ v: 1, localId: text,
                    targetMachineId: fixture.requesterWorkAttributionV1.machineId, requestedAction: { v: 1, kind: 'enqueue' },
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                        meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                expect(response.status, await response.text()).toBe(200);
                homeBack();
            };
            await writeWhileAway('first question');
            await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 20_000 });
            expect(native.opens).toMatchObject([{ kind: 'resume', providerSessionId: 'thread-run-kept' }]);
            native.complete('First answer');
            await vi.waitFor(async () => expect((await (await fetch(pendingUrl, { headers })).json()).pending).toEqual([]), { timeout: 10_000 });

            // The next outage is caught up too: the first catch-up did not wait for the Run it reopened.
            await writeWhileAway('second question');
            await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 20_000 });
            native.complete('Second answer');
            await vi.waitFor(async () => expect((await (await fetch(pendingUrl, { headers })).json()).pending).toEqual([]), { timeout: 10_000 });
            expect(native.inputs.map(input => input.inputIds)).toEqual([['first question'], ['second question']]);
            await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: 'run-kept' }, { verifiedPeerAuthority: 'present_user' });
        } });
});

it('keeps the active Run claim with its binding during parallel reconciliation before the Home ACK', { timeout: 90_000 }, async () => {
    const runId = 'run-kept';
    const localId = 'waiting answer';
    const native = createNativeSessionBoundary(reopenedConversation);
    const claimReachedHome = Promise.withResolvers<void>();
    const releaseClaimAck = Promise.withResolvers<void>();
    const hosts = vi.spyOn(ExecutionRunHostBridge.prototype, 'setWorkerUpdatePublisher');

    await withAdmittedSessionRun({ parentRuntime: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        async beforeRunPendingClaimAck() {
            claimReachedHome.resolve();
            await releaseClaimAck.promise;
        },
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(native.open);
            await leaveAnsweredRun(runId, { directory, agentIdentity });
            leaveMessage(runId, localId);
        },
        run: async fixture => {
            await claimReachedHome.promise;
            try {
                const bridge = hosts.mock.contexts.at(-1) as ExecutionRunHostBridge;
                const rows = () => fixture.session.listExecutionRunPendingDeliveryStatuses(runId);
                expect(await rows()).toMatchObject([{ localId, status: 'delivering' }]);
                expect(fixture.session.hasPendingProviderInput(localId)).toBe(false);
                await Promise.all([
                    bridge.reconcilePendingExecutionRunTarget(runId),
                    bridge.reconcilePendingExecutionRunTarget(runId),
                ]);
                expect(await rows()).toMatchObject([{ localId, status: 'delivering' }]);
                expect(native.inputs).toEqual([]);
            } finally {
                releaseClaimAck.resolve();
            }
            await vi.waitFor(() => expect(native.inputs.map(input => input.inputIds)).toEqual([[localId]]));
            native.complete('Answer read.');
            await vi.waitFor(async () => expect(await fixture.session.listExecutionRunPendingDeliveryStatuses(runId)).toEqual([]));
            expect(native.inputs.map(input => input.inputIds)).toEqual([[localId]]);
            expect(native.opens).toMatchObject([{ kind: 'resume', providerSessionId: `thread-${runId}` }]);
        } }).finally(() => hosts.mockRestore());
});

it.each(['stop', 'cancel_turn', 'report_read_unavailable'] as const)(
    'continues a reopened Run after a person stops its active turn with %s', { timeout: 90_000 }, async mode => {
    const runId = 'run-kept';
    const native = createNativeSessionBoundary(reopenedConversation);
    const observations: string[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        observeTranscriptObservation: row => {
            if (row && typeof row === 'object' && 'localId' in row && typeof row.localId === 'string') observations.push(row.localId);
        },
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(async request => await native.open(request));
            await leaveAnsweredRun(runId, { directory, agentIdentity });
            leaveMessage(runId, 'current question');
            leaveMessage(runId, 'first queued question');
            leaveMessage(runId, 'second queued question');
        },
        run: async fixture => {
            await vi.waitFor(() => expect(native.inputs.map(input => input.inputIds)).toEqual([['current question']]), { timeout: 20_000 });
            expect(native.opens).toMatchObject([{ kind: 'resume', providerSessionId: 'thread-run-kept' }]);
            await vi.waitFor(async () => {
                const waiting = (await fixture.session.listExecutionRunPendingDeliveryStatuses(runId))
                    .filter(row => row.deliveryStatus.status === 'queued');
                expect(waiting.map(row => row.localId)).toEqual(['first queued question', 'second queued question']);
            }, { timeout: 10_000 });

            const person = { verifiedPeerAuthority: 'present_user' as const };
            const stopActiveTurn = async () => {
                if (mode !== 'cancel_turn') return await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, person);
                const projected = ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(
                    SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, person));
                const turns = projected.run.inputTurns;
                if (!turns?.current || turns.current.state !== 'active') throw new Error('Expected the active reopened Run turn');
                return await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1,
                    { runId, occurrenceId: turns.occurrenceId, turnId: turns.current.turnId }, person);
            };
            const stopped = await stopActiveTurn();
            expect(stopped).toMatchObject({ ok: true });
            if (stopped && typeof stopped === 'object' && 'queuedPersonMessageCount' in stopped) {
                expect(stopped.queuedPersonMessageCount).toBe(2);
            }
            expect((await readRetainedExecutionRunRecord(runId))?.state.latestToolResult).toBe('Done.');
            await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 10_000 });
            native.complete('First queued answer');
            await vi.waitFor(() => expect(native.inputs).toHaveLength(3), { timeout: 10_000 });
            native.complete('Second queued answer');
            expect(native.inputs.map(input => input.inputIds)).toEqual([
                ['current question'], ['first queued question'], ['second queued question'],
            ]);

            const pendingUrl = `${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${runId}/pending`;
            const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json', [OTHER_DEVICE_HEADER]: '1' };
            const send = async (text: string) => {
                const response = await fetch(pendingUrl, { method: 'POST', headers, body: JSON.stringify({ v: 1, localId: text,
                    targetMachineId: fixture.requesterWorkAttributionV1.machineId, requestedAction: { v: 1, kind: 'enqueue' },
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                        meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                expect(response.status, await response.text()).toBe(200);
            };
            await send('question with no successor');
            await vi.waitFor(() => expect(native.inputs).toHaveLength(4), { timeout: 10_000 });
            const emptyStop = await stopActiveTurn();
            expect(emptyStop).toMatchObject({ ok: true });
            expect(emptyStop).not.toHaveProperty('queuedPersonMessageCount');

            // Simulate the handoff from a helper's previous daemon generation with the real terminal producer.
            const parent = (await readRetainedExecutionRunRecord(runId))!.state;
            const worker = { ...parent, runId: 'finished-helper', callId: 'helper-call', sidechainId: 'helper-side',
                parentRunId: runId, status: 'succeeded' as const, terminalOccurrenceId: 'helper-end',
                startedAtMs: 1, finishedAtMs: 3, latestToolResult: 'Held helper answer.' };
            await retainExecutionRunState(worker);
            const report = composeExecutionRunWorkerUpdate(worker, worker.terminalOccurrenceId);
            if (!report) throw new Error('Expected the terminal helper report');
            await retainExecutionRunWorkerUpdate(report);
            await fixture.session.prepareExecutionRunWorkerUpdates({ signal: new AbortController().signal });
            expect(native.inputs).toHaveLength(4);
            await vi.waitFor(() => expect(observations).toContain(report.localId));
            expect(native.inputs).toHaveLength(4);

            if (mode === 'report_read_unavailable') {
                const markerDir = join(configuration.happyHomeDir, 'tmp',
                    resolveReleaseRingScopedBasename('daemon-execution-runs', configuration.publicReleaseRing));
                await writeFile(join(markerDir, `worker-update-${'f'.repeat(64)}.sealed`), 'unreadable report');
            }

            await send('person resumes the conversation');
            await vi.waitFor(() => expect(native.inputs).toHaveLength(5), { timeout: 10_000 });
            const resumed = native.inputs.at(-1)!;
            expect(resumed.inputIds).toEqual(['person resumes the conversation']);
            expect(resumed.input.text).toContain('person resumes the conversation');
            if (mode === 'report_read_unavailable') {
                expect(resumed.input.text).not.toContain('Held helper answer.');
                native.complete('Answered without optional context.');
                expect((await readPendingExecutionRunWorkerUpdates()).map(update => update.localId)).toContain(report.localId);
            } else {
                expect(resumed.input.text).toMatch(/person resumes the conversation[\s\S]*Held helper answer\./);
                native.complete('Read the held report.');
                await vi.waitFor(async () => expect((await readPendingExecutionRunWorkerUpdates()).map(update => update.localId))
                    .not.toContain(report.localId), { timeout: 10_000 });
            }
        } });
});


it.each([{ restart: false }, { restart: true }])(
    'keeps the results of a Session and a Workflow with a stopped Run until its person writes (computer restarted: $restart)', { timeout: 120_000 }, async ({ restart }) => {
    const runId = 'run-kept';
    const childId = 'started-session';
    const accountId = 'alice';
    const native = createNativeSessionBoundary(reopenedConversation);
    const hosts = vi.spyOn(ExecutionRunHostBridge.prototype, 'setWorkerUpdatePublisher');
    let childReads = 0;
    const toSession: string[] = [];
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        onSessionPending: request => toSession.push(request.localId),
        registerHomeRoutes: home => {
            home.get(`/v2/sessions/${childId}`, async () => ({ session: createSessionRecordFixture({ id: childId, encryptionMode: 'plain',
                metadata: JSON.stringify(createTestMetadata({ machineId: 'child-machine', path: '/child' })) }) }));
            home.get(`/v1/sessions/${childId}/turns`, async () => {
                childReads += 1;
                return { v: 1, sessionId: childId, updatedAt: 2, turns: [{ turnId: 'child-turn', startedAt: 1, status: 'completed',
                    terminalAt: 2, updatedAt: 2, transcriptAnchors: { finalAssistantMessageSeq: 2 } }] };
            });
            home.get(`/v1/sessions/${childId}/messages`, async () => ({ hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
                messages: [{ id: 'child-report', seq: 2, localId: null, createdAt: 2, updatedAt: 2, messageRole: 'agent',
                    content: { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider: 'claude', body: { type: 'message', message: 'Session answer' } }) } }] }));
        },
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(async request => await native.open(request));
            await leaveAnsweredRun(runId, { directory, agentIdentity }, true, accountId);
            leaveMessage(runId, 'current question');
        },
        run: async fixture => {
            expect(fixture.requesterWorkAttributionV1.accountId).toBe(accountId);
            const { sessionId } = fixture.session;
            await vi.waitFor(() => expect(native.inputs.map(input => input.inputIds)).toEqual([['current question']]), { timeout: 20_000 });
            await expect(fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, { verifiedPeerAuthority: 'present_user' }))
                .resolves.toMatchObject({ ok: true });
            const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({ requestRef: 'work-of-the-run',
                persona: { serverId: fixture.requesterWorkAttributionV1.serverId, sessionId }, messageRole: 'user', origin: null,
                inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner' } });
            await retainExecutionRunStartedSession(runId, { sessionId: childId, actionRequestAttributionV1 });
            if (restart) await fixture.replaceSessionHost(async () => {
                const kept = await readRetainedExecutionRunRecord(runId);
                await retainExecutionRunState({ ...kept!.state, status: 'succeeded', finishedAtMs: 3 });
            });
            const bridge = hosts.mock.contexts.at(-1) as ExecutionRunHostBridge;
            await bridge.recoverRetainedRuns();
            await vi.waitFor(() => expect(childReads).toBeGreaterThan(0), { timeout: 15_000 });
            const offer = { starter: { kind: 'execution_run', runId, sessionId },
                update: { v: 1, workerKind: 'workflow_run', workerId: 'completed-workflow', ownerState: 'succeeded',
                    wake: 'finished', headline: 'Workflow complete', result: 'Workflow answer', canInspect: true },
                actionRequestAttributionV1 } satisfies Parameters<typeof bridge.deliverWorkflowRunReturn>[0];
            const { signal } = new AbortController();
            const wake = createSessionFollowWakeSignal(() => sessionId);
            try {
                expect(await bridge.deliverWorkflowRunReturn(offer, signal)).toBe('unavailable');
                expect(native.inputs).toHaveLength(1);
                expect(toSession).toEqual([]);
                const generation = wake.workflowOrigin.readGeneration();
                const response = await fetch(`${fixture.serverHttpBaseUrl}/v2/sessions/${sessionId}/execution-runs/${runId}/pending`, {
                    method: 'POST', headers: { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json', [OTHER_DEVICE_HEADER]: '1' },
                    body: JSON.stringify({ v: 1, localId: 'go on', targetMachineId: fixture.requesterWorkAttributionV1.machineId,
                        requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'go on' },
                            meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                expect(response.status, await response.text()).toBe(200);
                await vi.waitFor(() => expect(native.inputs).toHaveLength(2), { timeout: 15_000 });
                expect(native.inputs[1]!.inputIds).toEqual(['go on']);
                // The message was accepted: the origin is asked again and both results follow it.
                await vi.waitFor(() => expect(wake.workflowOrigin.readGeneration()).not.toBe(generation), { timeout: 10_000 });
                expect(await bridge.deliverWorkflowRunReturn(offer, signal)).toBe('accepted');
                for (const count of [3, 4]) {
                    native.complete('Done.');
                    await vi.waitFor(() => expect(native.inputs).toHaveLength(count), { timeout: 15_000 });
                }
                native.complete('Done.');
                for (const answer of ['Session answer', 'Workflow answer']) {
                    expect(native.inputs.filter(input => input.input.text?.includes(answer))).toHaveLength(1);
                }
                expect(toSession).toEqual([]);
            } finally {
                wake.dispose();
            }
        } }).finally(() => hosts.mockRestore());
});
