import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_ID } from '@happier-dev/agents';
import { PENDING_INPUT_PROTOCOL_VERSION_V6 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { t } from '@/text';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const boundary = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { Modal } = await import('@/modal');
const fixtures = await import('@/dev/testkit/fixtures/sessionFixtures');
const machineFixtures = await import('@/dev/testkit/fixtures/machineFixtures');
const metadata = await import('@happier-dev/session-core/state');

const SESSION_ID = 'c123456789012345678901234';
const LOST = { active: false, latestTurnId: 'turn-1', latestTurnStatus: 'failed', lastRuntimeIssue: { v: 1, scope: 'primary_session',
    status: 'failed', code: 'session_host_lost', source: 'stream_error', occurredAt: 2 } } as const;
const STOPPED = { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 3 } };

describe('an answer kept for a Session whose process was lost', () => {
    let home: Awaited<ReturnType<typeof boundary.addHome>>;
    let sync: { dispose(): void };
    let startReply: unknown;
    let pendingAnswerLocalId: unknown;
    let policy: 'manual' | undefined;
    let homes = 0;

    beforeEach(async () => {
        storage.setState(storage.getInitialState(), true);
        boundary.resetRequests();
        vi.mocked(Modal.alert).mockClear();
        startReply = { type: 'success', sessionId: SESSION_ID };
        policy = undefined;
        sync = await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
        homes += 1;
        home = await boundary.addHome(`https://kept-answer-${homes}.example.test`, `kept-answer-account-${homes}`);
        const features = createRootLayoutFeaturesResponse({ capabilities: { session: { ...DEFAULT_SESSION_CAPABILITIES,
            pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V6 } } } });
        (await import('@/sync/api/capabilities/serverFeaturesClient')).resetServerFeaturesClientForTests();
        const readSession = createSessionReadBatchFetchBoundary(async input => new URL(String(input)).pathname === `/v2/sessions/${SESSION_ID}`
            ? Response.json(byId()) : null);
        boundary.setHttpResponder(async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname.startsWith('/v1/features')) return Response.json(features);
            if (policy && pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: { sessionInactiveResumePolicy: policy } }, version: 2 });
            return await readSession(input, init) ?? null;
        });
        // The Home names the answer it keeps by the identity its own frame carried.
        boundary.setSocketConfigurator(({ socket }) => {
            const emit = socket.emitWithAck;
            socket.emitWithAck = vi.fn(async (event: string, payload?: unknown) => {
                if (payload && typeof payload === 'object' && 'pendingAnswerLocalId' in payload) {
                    pendingAnswerLocalId = payload.pendingAnswerLocalId;
                    await emit(event, payload);
                    return { ok: true, pendingAnswerLocalId: payload.pendingAnswerLocalId };
                }
                return await emit(event, payload);
            });
        });
        boundary.setRpcAckResponder(async ({ method }) => method === RPC_METHODS.SPAWN_HAPPY_SESSION || method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
            ? { ok: true, result: startReply } : { ok: false, error: 'Not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
    });
    afterEach(() => { storage.getState().clearSessionResuming(SESSION_ID); sync.dispose(); });
    afterAll(() => boundary.dispose());

    /** The Home's record. Only a Session of the older metadata layout shows its open questions to somebody it is shared with. */
    function byId() {
        const session = storage.getState().sessions[SESSION_ID]!;
        const response = fixtures.createPlainSessionByIdResponseFixture(session);
        return session.access?.level === 'owner' ? response : { session: { ...response.session, metadataLayoutVersion: 0,
            metadata: JSON.stringify(session.metadata), agentState: JSON.stringify(session.agentState) } };
    }
    async function publish(session: Record<string, unknown> = {}, input: Readonly<{ online?: boolean; stopped?: boolean }> = {}) {
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const machine = machineFixtures.createHydratedPlainMachineFixture({ id: 'machine-1', accountId: home.accountId,
            machine: { activeAt: input.online === false ? 1 : Date.now(), ...(input.online === false ? { active: false } : {}), managedMachineRef: null } });
        await publishMachineInventoryForTest({ serverId: home.id, accountId: home.accountId }, [machine]);
        const question = (text: string) => ({ tool: 'AskUserQuestion', kind: 'user_action' as const, createdAt: 1, turnId: 'turn-1',
            arguments: { questions: [{ question: text, options: [] }] } });
        storage.setState({ sessions: { [SESSION_ID]: fixtures.createSessionFixture({ id: SESSION_ID, serverId: home.id, encryptionMode: 'plain', ...LOST,
            metadata: metadata.MetadataSchema.parse({ path: '/tmp', host: 'host.local', machineId: machine.id,
                runtimeDescriptorV1: { v: 1, agentId: DEFAULT_AGENT_ID, agent: {} }, ...(input.stopped ? STOPPED : {}) }),
            agentState: metadata.AgentStateSchema.parse({ requests: { build: question('Which build?'), store: question('Which store?') } }), ...session }) } });
    }
    async function answer(requestId: 'build' | 'store' = 'build', input: Record<string, unknown> = {}, context: Record<string, unknown> = {}) {
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        return await createDefaultActionExecutor().execute('session.user_action.answer', { sessionId: SESSION_ID, requestId, turnId: 'turn-1',
            answers: [{ question: requestId === 'build' ? 'Which build?' : 'Which store?', values: ['Internal'] }], ...input },
        { serverId: home.id, surface: 'ui', bypassApprovals: true, ...context });
    }
    const sent = () => boundary.requests.map(({ method }) => method).filter(method => method === RPC_METHODS.SESSION_USER_ACTION_ANSWER
        || method === RPC_METHODS.SPAWN_HAPPY_SESSION || method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE)
        .map(method => method === RPC_METHODS.SESSION_USER_ACTION_ANSWER ? 'answer' : 'start');
    const settle = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
    /** What the person's device learns: the Home keeps exactly this answer. */
    const kept = () => ({ ok: true, result: { ok: true, pendingAnswerLocalId } });

    it('is kept first and then starts the Session once, also for several answers together and one given while it starts', async () => {
        await publish();
        expect(await Promise.all([answer('build'), answer('store')])).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
        await vi.waitFor(() => expect(sent()).toContain('start'));
        expect(sent()[0]).toBe('answer');
        expect(storage.getState().sessions[SESSION_ID]?.resumingAt).toEqual(expect.any(Number));
        await answer('build');
        await settle();
        expect(sent().filter(step => step === 'start')).toHaveLength(1);
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('stays kept when the start fails, which says why and can be tried again', async () => {
        await publish();
        startReply = { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'No room' };
        expect(await answer()).toMatchObject(kept());
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledTimes(1));
        expect(storage.getState().sessions[SESSION_ID]?.resumingAt ?? null).toBeNull();
        const [title, , choices] = vi.mocked(Modal.alert).mock.calls[0]!;
        expect(title).toBe(t('session.resumeFailed'));
        startReply = { type: 'success', sessionId: SESSION_ID };
        choices?.find(({ text }) => text === t('common.retry'))?.onPress?.();
        await vi.waitFor(() => expect(sent()).toEqual(['answer', 'start', 'start']));
    });

    it.each([
        ['stopped', { stopped: true }, {}],
        ['archived', {}, { archivedAt: 5 }],
    ] as const)('is not started by Retry once a person %s its Session', async (_ended, input, session) => {
        await publish();
        startReply = { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'No room' };
        await answer();
        await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledTimes(1));
        await publish({ ...session, metadataVersion: 2 }, input);
        vi.mocked(Modal.alert).mock.calls[0]![2]?.find(({ text }) => text === t('common.retry'))?.onPress?.();
        await settle(500);
        expect(storage.getState().sessions[SESSION_ID]?.resumingAt ?? null).toBeNull();
        expect(sent()).toEqual(['answer', 'start']);
        expect(Modal.alert).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['it is a dismissal', {}, {}, { answers: undefined, decision: 'reject' }],
        ['an agent gave it', {}, {}, {}, { authority: 'account_automation' }],
        ['Sessions never start by themselves', {}, {}, {}, {}, 'manual'],
        ['its computer is away', {}, { online: false }],
        ['a person stopped the Session', {}, { stopped: true }],
        ['only its computer slept', { latestTurnStatus: 'in_progress', lastRuntimeIssue: null }],
        ['this person may answer but not start the Session', { access: fixtures.createSessionAccessFixture('edit') }],
    ] as readonly [string, Record<string, unknown>, Parameters<typeof publish>[1]?, Record<string, unknown>?, Record<string, unknown>?, 'manual'?][],
    )('starts nothing when %s', async (_why, session, machine, input, context, chosen) => {
        policy = chosen;
        await publish(session, machine);
        expect(await answer('build', input, context)).toMatchObject(kept());
        // A start marks the Session before the answer returns, long before its request goes out.
        expect(storage.getState().sessions[SESSION_ID]?.resumingAt ?? null).toBeNull();
        await settle();
        expect(sent()).toEqual(['answer']);
        expect(Modal.alert).not.toHaveBeenCalled();
    });
});
