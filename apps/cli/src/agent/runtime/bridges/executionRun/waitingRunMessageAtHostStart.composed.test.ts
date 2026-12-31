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
import { readPendingExecutionRunWorkerUpdates, readRetainedExecutionRunRecord, retainExecutionRunState, retainExecutionRunWorkerUpdate } from '@/daemon/executionRunRegistry';
import { composeExecutionRunWorkerUpdate } from './executionRunWorkerUpdate';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { OTHER_DEVICE_HEADER, withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

/** An Agent that continues a conversation reports that conversation's own id. */
const reopenedConversation = (request: AgentSessionOpenRequest) => request.kind === 'resume' ? request.providerSessionId : 'new-conversation';

/** What the last host saves for a kept background Agent that had answered when that host ended. */
const leaveAnsweredRun = async (runId: string, left: Readonly<{ directory: string; agentIdentity: Readonly<{ pluginId: string; localId: string }> }>,
    resumable = true) => {
    const agentId = `${left.agentIdentity.pluginId}/${left.agentIdentity.localId}`;
    const backendTarget = { kind: 'builtInAgent' as const, agentId };
    await retainExecutionRunState({ runId, callId: `call-${runId}`,
        sidechainId: `side-${runId}`, sessionId: 'admitted-session', depth: 0, intent: 'agent',
        backendTarget, backendId: agentId, instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'long_lived', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2, terminalOccurrenceId: 'first',
        launch: { cwd: left.directory },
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
            expect(stopped).toMatchObject({ ok: true, queuedPersonMessageCount: 2 });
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

