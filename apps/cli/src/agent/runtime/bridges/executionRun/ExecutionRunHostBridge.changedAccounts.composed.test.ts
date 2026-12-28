import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { ExecutionRunGetResponseSchema, readBackendTargetRefV2 } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { ConnectedServiceSpawnNoEligibleMemberError } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';

const RUN = 'run-with-pool';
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
    write(text: string, requestedAction?: PendingRequestedActionV1): Promise<void>;
    rows(): Promise<unknown>;
    resume(): Promise<unknown>;
    read(): Promise<ReturnType<typeof ExecutionRunGetResponseSchema.parse>['run']>;
}>) => Promise<void>) {
    const native = createNativeSessionBoundary(() => CONVERSATION);
    await withAdmittedSessionRun({ parentRuntime: true, resume: true, steer: true, verifiedRunPendingSender: 'authenticatedAccount',
        connectedAccounts: pool.open, connectedAccountsCurrent: pool.isCurrent,
        async beforeHostStart({ directory, agentIdentity, nativeOpen, leaveMessage }) {
            nativeOpen.mockImplementation(async request => await native.open(request));
            const agentId = `${agentIdentity.pluginId}/${agentIdentity.localId}`;
            const backendTarget = { kind: 'builtInAgent' as const, agentId };
            await retainExecutionRunState({ runId: RUN, callId: `call-${RUN}`, sidechainId: `side-${RUN}`, sessionId: 'admitted-session',
                depth: 0, intent: 'agent', backendTarget, backendId: agentId, instructions: '', permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
                launch: { cwd: directory, connectedServicesSelection: { v: 2, bindingsByServiceId: {
                    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' } } } },
                resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: CONVERSATION },
                inputTurns: { occurrenceId: 'first', last: { turnId: 'first', inputIds: ['first'], state: 'completed' } }, latestToolResult: 'Done.' });
            leaveMessage(RUN, 'before the change');
        },
        run: async fixture => {
            const url = `${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${RUN}/pending`;
            const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' };
            await act({
                native,
                async write(text, requestedAction = { v: 1, kind: 'enqueue' }) {
                    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ v: 1, localId: text,
                        targetMachineId: fixture.requesterWorkAttributionV1.machineId, requestedAction,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                            meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                    expect(response.status, await response.text()).toBe(200);
                },
                rows: async () => (await (await fetch(url, { headers })).json()).pending,
                resume: async () => await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE,
                    { runId: RUN, resume: true }, { verifiedPeerAuthority: 'present_user' }),
                read: async () => ExecutionRunGetResponseSchema.parse(await fixture.rpc.invokeLocal(
                    SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: RUN }, { verifiedPeerAuthority: 'present_user' })).run,
            });
            await fixture.rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: RUN }, { verifiedPeerAuthority: 'present_user' });
        } });
}

const answerFirst = async (native: ReturnType<typeof createNativeSessionBoundary>, rows: () => Promise<unknown>) => {
    await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 20_000 });
    native.complete('First answer');
    await vi.waitFor(async () => expect(await rows()).toEqual([]), { timeout: 10_000 });
};
const handedOver = (native: ReturnType<typeof createNativeSessionBoundary>) => native.inputs.map(input => input.inputIds);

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
        await native.waitForInputs(2);
        expect(handedOver(native)).toEqual([['before the change'], ['third question']]);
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
