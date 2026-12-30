import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_ID } from '@happier-dev/agents';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

const boundary = await installSessionOpsNetworkBoundary();
const storage = (await import('@/sync/domains/state/storage')).storage;
const fixtures = await import('@/dev/testkit/fixtures/sessionFixtures');
const machineFixtures = await import('@/dev/testkit/fixtures/machineFixtures');
const metadata = await import('@happier-dev/session-core/state');
const ops = await import('./sessions');

describe('Resume settlement through the real Action executor and Home transport', () => {
    let home: Awaited<ReturnType<typeof boundary.addHome>>;

    beforeEach(async () => {
        storage.setState(storage.getInitialState(), true);
        boundary.resetRequests();
        home = await boundary.addHome('https://resume-settlement.example.test', 'resume-settlement-account');
        boundary.setHttpResponder(createSessionReadBatchFetchBoundary(async input => {
            const path = new URL(String(input)).pathname;
            if (!path.startsWith('/v2/sessions/')) return null;
            const id = decodeURIComponent(path.slice('/v2/sessions/'.length));
            const session = storage.getState().sessions[id];
            return Response.json({ session: fixtures.createPlainSessionCurrentProjectionRecordFixture({ id,
                ...(session ? { active: session.active, seq: session.seq, metadata: session.metadata } : {}) }) });
        }));
    });

    afterEach(() => {
        for (const sessionId of Object.keys(storage.getState().sessions)) storage.getState().clearSessionResuming(sessionId);
        vi.restoreAllMocks();
    });
    afterAll(() => boundary.dispose());

    function resumeRequests() {
        return boundary.requests.filter(request => request.method === RPC_METHODS.SPAWN_HAPPY_SESSION
            || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE);
    }

    it('clears Resuming for the signed-out Home while its Resume reply is pending', async () => {
        const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { createDefaultActionExecutor } = await import('./actions/defaultActionExecutor');
        const syncBridge = await loadSyncSingletonForTests();
        const dispatched = Promise.withResolvers<void>();
        const acknowledged = Promise.withResolvers<void>();
        try {
            const otherHome = await boundary.addHome('https://resume-other.example.test', 'resume-other-account');
            const machine = machineFixtures.createHydratedPlainMachineFixture({ id: 'machine-1', accountId: home.accountId,
                machine: { activeAt: Date.now(), managedMachineRef: null } });
            await publishMachineInventoryForTest({ serverId: home.id, accountId: home.accountId }, [machine]);
            const sessionId = 'c123456789012345678901234';
            const otherSessionId = 'c234567890123456789012345';
            storage.setState({ sessions: {
                [sessionId]: fixtures.createSessionFixture({ id: sessionId, serverId: home.id, active: false,
                    metadata: metadata.MetadataSchema.parse({ path: '/tmp', host: 'host.local', machineId: machine.id,
                        runtimeDescriptorV1: { v: 1, agentId: DEFAULT_AGENT_ID, agent: {} } }) }),
                [otherSessionId]: fixtures.createSessionFixture({ id: otherSessionId, serverId: otherHome.id, active: false }),
            } });
            boundary.setRpcAckResponder(async request => {
                if (request.method !== RPC_METHODS.SPAWN_HAPPY_SESSION
                    && request.method !== RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                    return { ok: false, error: 'Not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                }
                dispatched.resolve();
                await acknowledged.promise;
                return { ok: true, result: { type: 'success', sessionId } };
            });

            // Compose the same optimistic Session presentation that the button sets
            // before loading the Action, with the real Action and Home credential owners.
            storage.getState().markSessionResuming(sessionId);
            storage.getState().markSessionResuming(otherSessionId);
            const execution = createDefaultActionExecutor().execute('session.open', { sessionId, serverId: home.id, intent: 'resume' }, {
                serverId: home.id, surface: 'ui', authority: 'present_user', bypassApprovals: true,
            });
            void execution.catch(dispatched.reject);
            try {
                await Promise.race([
                    dispatched.promise,
                    execution.then(result => { throw new Error(`Resume settled before its Home request: ${JSON.stringify(result)}`); }),
                ]);
                expect(storage.getState().sessions[sessionId]?.resumingAt).toEqual(expect.any(Number));
                expect(await TokenStorage.invalidateCredentialsTokenForServerUrl(home.serverUrl, home.token, { serverId: home.id })).toBe(true);
                expect(storage.getState().sessions[sessionId]?.resumingAt).toBeNull();
                expect(storage.getState().sessions[otherSessionId]?.resumingAt).toEqual(expect.any(Number));
            } finally {
                acknowledged.resolve();
                await execution.catch(() => undefined);
            }
        } finally { syncBridge.dispose(); }
    });

    it.each(['acknowledged', 'refused', 'retained-refusal', 'cancelled-before-admission', 'open-before-navigation', 'caller-retired-before-ack'] as const)(
        'keeps the %s Resume result across caller cancellation through the real Action executor', async disposition => {
        const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const syncBridge = await loadSyncSingletonForTests();
        try {
            const machine = machineFixtures.createHydratedPlainMachineFixture({ id: 'machine-1', accountId: home.accountId,
                machine: { activeAt: Date.now(), managedMachineRef: null } });
            await publishMachineInventoryForTest({ serverId: home.id, accountId: home.accountId }, [machine]);
            const sessionId = 'c123456789012345678901234';
            storage.setState({ sessions: { [sessionId]: fixtures.createSessionFixture({ id: sessionId,
                serverId: home.id, active: false, metadata: metadata.MetadataSchema.parse({
                    path: '/tmp', host: 'host.local', machineId: machine.id,
                    runtimeDescriptorV1: { v: 1, agentId: DEFAULT_AGENT_ID, agent: {} },
                }) }) } });
            const caller = new AbortController();
            const failureCause = { phase: 'plugin_services.retained_reauthorization', errorClass: 'Error',
                errorCode: 'resource_unavailable', httpStatus: null };
            const message = 'Retained managed Provider authority could not be reauthorized';
            const errorDetail = { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK', message,
                failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause: failureCause } };
            const retainedRefusal = { type: 'error', errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK', errorMessage: message, errorDetail };
            boundary.setRpcAckResponder(async request => {
                if (request.method !== RPC_METHODS.SPAWN_HAPPY_SESSION
                    && request.method !== RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                    return { ok: false, error: 'Not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
                }
                if (disposition === 'caller-retired-before-ack') caller.abort();
                return { ok: true, result: disposition === 'refused'
                    ? { type: 'error', errorCode: 'SESSION_DIRECTORY_MISSING', errorMessage: 'Missing folder' }
                    : disposition === 'retained-refusal' ? retainedRefusal : { type: 'success', sessionId } };
            });
            const resumeSession = ops.resumeSession;
            // Observe settlement without replacing any owner logic or its result:
            // the original Resume consumes the real Socket.IO acknowledgement first.
            if (disposition !== 'caller-retired-before-ack') vi.spyOn(ops, 'resumeSession').mockImplementation(async options => {
                const result = await resumeSession(options);
                expect(result).toMatchObject(disposition === 'refused'
                    ? { type: 'error', errorCode: 'SESSION_DIRECTORY_MISSING' }
                    : disposition === 'retained-refusal' ? retainedRefusal : { type: 'success', sessionId });
                caller.abort();
                return result;
            });
            if (disposition === 'cancelled-before-admission') caller.abort();
            const { createDefaultActionExecutor } = await import('./actions/defaultActionExecutor');
            const openSession = vi.fn();
            const execution = createDefaultActionExecutor({ openSession }).execute('session.open', {
                sessionId, serverId: home.id,
                ...(disposition === 'open-before-navigation'
                    ? { approvedNewDirectoryCreation: true } : { intent: 'resume' }),
            }, { serverId: home.id, surface: 'ui', authority: 'present_user', signal: caller.signal,
                actionRequestId: `resume-cancellation-${disposition}`, bypassApprovals: true });

            if (disposition === 'cancelled-before-admission') {
                await expect(execution).rejects.toMatchObject({ name: 'AbortError' });
                expect(resumeRequests()).toEqual([]);
            } else {
                const result = await execution;
                expect(resumeRequests(), JSON.stringify({ result, paths: boundary.httpRequests.map(request => new URL(request.url).pathname) }))
                    .toHaveLength(1);
                expect(caller.signal.aborted).toBe(true);
                expect(result, JSON.stringify(result)).toMatchObject(disposition === 'open-before-navigation'
                    ? { ok: false, errorCode: 'cancelled' }
                    : disposition === 'refused'
                        ? { ok: false, errorCode: 'SESSION_DIRECTORY_MISSING' }
                        : disposition === 'retained-refusal'
                            ? { ok: false, errorCode: failureCause.errorCode, error: message, failureCause, details: { errorDetail } }
                            : { ok: true, result: { status: 'opened', sessionId } });
            }
            expect(openSession).not.toHaveBeenCalled();
        } finally { syncBridge.dispose(); }
    });
});
