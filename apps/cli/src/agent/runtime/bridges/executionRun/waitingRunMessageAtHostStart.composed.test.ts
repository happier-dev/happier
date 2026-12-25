import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExecutionRunGetResponseSchema, readBackendTargetRefV2 } from '@happier-dev/protocol';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

/**
 * A kept background Agent had answered when its Session's host ended, and a person wrote to it before the next start.
 * The whole host start is real, with the Session client's own Run host. Only Home's sockets and the Agent's SDK are stood in for.
 */
it('starts the Session although Runs of its last host have waiting messages, and then hands those over in order', { timeout: 90_000 }, async () => {
    const native = createNativeSessionBoundary();
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(async request => await native.open(request));
            const agentId = `${agentIdentity.pluginId}/${agentIdentity.localId}`;
            const backendTarget = { kind: 'builtInAgent' as const, agentId };
            const answered = (runId: string, resumable: boolean) => retainExecutionRunState({ runId, callId: `call-${runId}`,
                sidechainId: `side-${runId}`, sessionId: 'admitted-session', depth: 0, intent: 'agent',
                backendTarget, backendId: agentId, instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
                runClass: 'long_lived', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                launch: { cwd: directory },
                resumeHandle: resumable ? { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: `thread-${runId}` } : null,
                inputTurns: { occurrenceId: 'first', last: { turnId: 'first', inputIds: ['first'], state: 'completed' } }, latestToolResult: 'Done.' });
            await answered('run-kept', true);
            await answered('run-lost', false);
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
