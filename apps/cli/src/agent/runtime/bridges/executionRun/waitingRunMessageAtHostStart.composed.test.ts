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
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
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
        runClass: 'long_lived', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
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
