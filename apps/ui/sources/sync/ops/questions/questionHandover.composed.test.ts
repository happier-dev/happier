// Initialize declaration-derived policy before the catalog's approval-request cycle.
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V6 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { readSessionQuestionHandoverV1, type SessionQuestionHandlerV1, type SessionQuestionHandoverMessageV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerDiscussionThreadForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';

import { readSessionQuestionHandoverClaim, readSessionQuestionHandoverRoute } from '@/hooks/session/sessionRouteServerScope';

import { giveQuestion, readQuestionHandoverAvailability, readQuestionHolderTold, takeBackQuestion, tellQuestionHolder } from './questionHandover';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// Only the Home's HTTP answers, the asker's socket acknowledgement and browser storage are replaced.
const persistedStorage = installLocalStorageMock();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const serverUrl = 'https://question-handover.test';
const answerMethod = `asker:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`;
const asked: SocketRpcRequestPayload[] = [];
let publishHolder: (handler: SessionQuestionHandlerV1) => void;
let asker: (payload: SocketRpcRequestPayload) => unknown = () => ({ ok: true, result: { ok: true } });
installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload: SocketRpcRequestPayload) => {
        if (event !== SOCKET_RPC_EVENTS.CALL || payload.method !== answerMethod) return { ok: true, result: { ok: true } };
        asked.push(payload);
        const result = asker(payload);
        const change = payload.params as { disposition?: string; handover?: { to: Parameters<typeof giveQuestion>[0]['to']; message: SessionQuestionHandoverMessageV1 } };
        if ((result as { result?: { ok?: boolean } }).result?.ok === true) {
            if (change.disposition === 'hand_over' && change.handover) {
                publishHolder({ ...change.handover.to, handover: { ...change.handover.message, byAccountId: 'giver' } });
            } else if (change.disposition === 'take_back') {
                const { handoverLocalId } = payload.params as { handoverLocalId: string };
                publishHolder({ kind: 'person', retiredHandoverLocalId: handoverLocalId });
            }
        }
        return result;
    });
});
await import('@/sync/syncEngine');

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let webLocks: ReturnType<typeof installWebLockManagerMock>;
let homeId: string;

beforeEach(async () => {
    webLocks = installWebLockManagerMock();
    installHomeGovernanceBoundaries(homes);
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(homes.request);
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    await loadSyncSingletonForTests();
    homeId = await homes.addHome({ name: 'Handover', serverUrl, serverIdentityId: 'srv_handover', accountId: 'giver', currentAccount: true });
    const features = createRootLayoutFeaturesResponse({
        features: { sessions: { enabled: true, conversations: { enabled: true } } },
        capabilities: { session: { ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V6 } } },
    });
    homes.answer(homeId, '/v1/features', { body: features });
    homes.answer(homeId, '/v1/features/authenticated', { body: features });
    homes.answer(homeId, '/v2/cursor', { body: { cursor: '0' } });
    const token = homes.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('missing_current_account_credential');
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: 'srv_handover', accountId: 'giver', request: homes.request, credentials: { token } });
    const { getStorage } = await import('@/sync/domains/state/storage');
    const { createPlainSessionByIdResponseFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
    const sessions = Object.fromEntries(['asker', 'bot'].map(id => [id, createSessionFixture({ id, serverId: connection.serverId, active: true,
        ...(id === 'asker' ? { encryptionMode: 'plain', agentState: { requests: { q1: { kind: 'user_action', tool: 'AskUserQuestion', turnId: 'turn-1', createdAt: 200, currentHandler: { kind: 'person' },
            arguments: { questions: [{ id: 'colour', question: 'Which colour?', options: [{ label: 'Blue', description: '' }] }] } } } } } : {}) })]));
    getStorage().setState({ sessions });
    for (const [id, session] of Object.entries(sessions)) {
        const answer = { body: id === 'asker' ? createPlainSessionByIdResponseFixture(session)
            : { session: createPlainSessionWithDisplayRecordFixture({ id, active: true, metadata: session.metadata }) } };
        homes.answer(homeId, `/v2/sessions/${id}`, answer);
        homes.answer(homeId, `/v2/sessions/${id}?accessProjectionVersion=1`, answer);
    }
    publishHolder = currentHandler => {
        const session = getStorage().getState().sessions.asker!;
        const updated = { ...session, agentStateVersion: session.agentStateVersion + 1, agentState: { ...session.agentState, requests: {
            q1: { ...session.agentState!.requests!.q1!, currentHandler },
        } } };
        const answer = { body: createPlainSessionByIdResponseFixture(updated) };
        homes.answer(homeId, '/v2/sessions/asker', answer);
        homes.answer(homeId, '/v2/sessions/asker?accessProjectionVersion=1', answer);
        getStorage().getState().applySessions([updated]);
    };
    answerAccess({ canReadSession: true, canAnswerQuestion: true });
    homes.answer(homeId, '/v1/machines/machine-1', { body: { machine: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'giver' }) } });
    asker = () => ({ ok: true, result: { ok: true } });
    homes.requests.length = 0;
    asked.length = 0;
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    await new Promise<void>(resolve => {
        const unsubscribe = apiSocket.onStatusChange(status => {
            if (status === 'connected') queueMicrotask(() => { unsubscribe(); resolve(); });
        });
    });
});
afterEach(async () => {
    await connection.dispose();
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
    await serverScopedRpcSocketPool.stopAll();
    resetScopedMachineTransportCacheForTests();
    await homes.reset();
    const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    resetRuntimeFetch();
    vi.restoreAllMocks();
    webLocks.restore();
    persistedStorage.store.clear();
});

const occurrence = { sessionId: 'asker', requestId: 'q1', turnId: 'turn-1', requestCreatedAt: 200 };
const text = 'Which colour?\n- Blue\n- Green\n\nThe client prefers blue.';
const give = (to: Parameters<typeof giveQuestion>[0]['to']) => ({
    ...occurrence, scope: { serverId: connection.serverId, accountId: 'giver' }, to, text, localId: 'give-1',
    questions: [{ answerKey: 'colour', question: 'Which colour?', options: [{ answerValue: 'blue', label: 'Blue' }] }],
    discussion: { creationLocalId: 'talk-1', title: 'Your pick' },
});
const sam = { kind: 'person', accountId: 'sam' } as const;
function answerAccess(access: object) {
    homes.answer(homeId, 'POST /v2/sessions/access-candidates/inspect', {
        body: { v: 1, context: null, candidates: [{ subject: { kind: 'account', accountId: 'sam' }, reason: null, ...access }] },
    });
}
const invitePath = '/v1/discussions/committed-thread/participants/invite';

function openTalk(options: Parameters<typeof answerDiscussionThreadForTests>[2] = {}) {
    const thread = answerDiscussionThreadForTests(homes, homeId, { accountId: 'giver', loseCreate: false, loseFirstRejoin: false, ...options });
    let toldWhenInvited: number | undefined;
    homes.answer(homeId, `POST ${invitePath}`, { select: () => {
        toldWhenInvited = asked.length;
        return { body: { discussionId: 'committed-thread', ownerAccountId: 'giver', access: 'owner', changed: true,
            grants: [{ principal: { kind: 'account', accountId: 'sam' }, accessLevel: 'edit', createdByAccountId: 'giver', createdAt: 1, display: { name: 'Sam' } }] } };
    } });
    return { thread, askedBeforeInvite: () => toldWhenInvited };
}
const stored = (message: ReturnType<typeof openTalk>['thread']['messages'][number] | undefined) => JSON.stringify(message?.content);
const change = (index: number) => asked[index]?.params;

describe('giving a question away', () => {
    it.each([
        [{ canReadSession: false, canAnswerQuestion: true }, 'handover_recipient_ineligible'],
        [{ canReadSession: true, canAnswerQuestion: false }, 'handover_recipient_ineligible'],
        [{ canReadSession: true }, 'handover_recipient_access_unknown'],
    ])('refuses before writing when recipient access is %j', async (access, errorCode) => {
        const { thread } = openTalk();
        answerAccess(access);
        expect(await giveQuestion(give(sam))).toMatchObject({ state: 'refused', failure: { errorCode } });
        expect(thread.messages).toEqual([]);
        expect(asked).toEqual([]);
    });

    it('preserves the Home refusal for a giver whose access cannot be managed', async () => {
        const { thread } = openTalk();
        homes.answer(homeId, 'POST /v2/sessions/access-candidates/inspect', {
            status: 403, body: { error: 'session_access_forbidden' },
        });
        expect(await giveQuestion(give(sam))).toMatchObject({ state: 'refused', failure: { errorCode: 'session_access_forbidden' } });
        expect(thread.messages).toEqual([]);
        expect(asked).toEqual([]);
    });

    it('refuses a manager who cannot read the holder before creating or posting anything', async () => {
        const { thread } = openTalk();
        const { createPlainSessionByIdResponseFixture, createSessionFixture, createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const session = createSessionFixture({ id: 'asker', encryptionMode: 'plain', active: true,
            access: createSessionAccessFixture('edit', { manageAccess: true }) });
        const response = { body: createPlainSessionByIdResponseFixture(session) };
        homes.answer(homeId, '/v2/sessions/asker', response);
        homes.answer(homeId, '/v2/sessions/asker?accessProjectionVersion=1', response);
        const failure = { errorCode: 'handover_holder_unreadable' };
        expect(await readQuestionHandoverAvailability(give(sam))).toBe('no');
        expect(await giveQuestion(give(sam))).toEqual({ state: 'refused', failure });
        expect(await takeBackQuestion({ ...give(sam), localId: 'give-1' })).toEqual(failure);
        expect(asked).toEqual([]);
        expect(thread.messages).toEqual([]);
        expect(homes.requests.filter(request => request.method === 'POST' && request.path.startsWith('/v1/discussions'))).toEqual([]);
    });

    it('refuses a stale give before creating the Discussion or changing the holder', async () => {
        const { thread } = openTalk();
        publishHolder({ ...sam, handover: { localId: 'different-give', discussionId: 'other-talk', byAccountId: 'giver' } });
        asker = () => ({ ok: true, result: { ok: false, errorCode: 'permission_request_not_found' } });
        expect(await giveQuestion(give(sam))).toMatchObject({ state: 'refused', failure: { errorCode: 'permission_request_not_found' } });
        expect(asked).toEqual([]);
        expect(thread.messages).toEqual([]);
        expect(homes.requests.filter(request => request.method === 'POST' && request.path.startsWith('/v1/discussions'))).toEqual([]);
    });

    it('skips the addressed post when the question has been taken back', async () => {
        const { thread, askedBeforeInvite } = openTalk();
        const message = { localId: 'give-1', discussionId: 'committed-thread' };
        expect(await giveQuestion(give(sam))).toMatchObject({ state: 'told' });
        await takeBackQuestion({ ...give(sam), localId: message.localId });
        expect(await tellQuestionHolder(give(sam), message)).toEqual({ state: 'superseded' });
        expect(askedBeforeInvite()).toBe(1);
        expect(thread.messages.map(row => row.localId)).toEqual(['talk-1:root', 'give-1']);
    });

    it('sends without a handover ID when the holder opens the Session normally', async () => {
        const { sendQuestionAnswer } = await import('@/components/tools/renderers/workflow/sendQuestionAnswer');
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        const request = { id: 'q1', turnId: 'turn-1', createdAt: 200, currentHandler: {
            kind: 'person' as const, accountId: 'giver', handover: { localId: 'give-1', discussionId: 'talk', byAccountId: 'another-account' },
        } };
        asker = payload => (payload.params as { handoverLocalId?: string }).handoverLocalId === 'give-1'
            ? { ok: true, result: { ok: false, errorCode: 'permission_request_not_found', error: 'permission_request_not_found' } }
            : { ok: true, result: { ok: true } };
        const actions = createAppSessionTranscriptActions('asker', connection.serverId);
        const send = () => sendQuestionAnswer({ answer: actions.answerUserAction, request,
            payload: { answers: { colour: ['Blue'] }, answerDetails: {} },
            requestKey: 'answer', onAccepted: () => {} });
        expect(await send()).toBe('sent');
        expect(change(0)).not.toHaveProperty('handoverLocalId');
    });

    it('refuses the first private link after take back and after giving again, including on reload', async () => {
        const { sendQuestionAnswer } = await import('@/components/tools/renderers/workflow/sendQuestionAnswer');
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        const { thread } = openTalk();
        const { readCurrentRouteLocation } = await import('@/components/appShell/workspace/currentRouteLocation');
        const { matchWorkspaceDestinationRoute } = await import('@/components/appShell/workspace/workspaceRoutes');
        const { resolveNativeAppLinkHref } = await import('@/utils/url/nativeAppLink');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const currentHandover = () => readSessionQuestionHandoverV1(
            getStorage().getState().sessions.asker?.agentState?.requests?.q1?.currentHandler,
        );
        // Model the asking computer's typed refusal at the socket boundary. Its matching is
        // exercised against the real permission handler in BasePermissionHandler.questionHandover.test.ts.
        asker = payload => {
            const { disposition, handoverLocalId } = payload.params as { disposition?: string; handoverLocalId?: string };
            return !disposition && handoverLocalId && handoverLocalId !== currentHandover()?.localId
                ? { ok: true, result: { ok: false, errorCode: 'permission_request_not_found', error: 'permission_request_not_found' } }
                : { ok: true, result: { ok: true } };
        };
        expect(await readQuestionHandoverAvailability(give(sam))).toBe('yes');
        expect(await giveQuestion(give(sam))).toMatchObject({ state: 'told' });
        const href = stored(thread.messages[1]).match(/happier[^:]*:\/\/[^)>\s"\\]+/)?.[0];
        expect(href).toBeDefined();
        const readPrivateLink = () => {
            const path = resolveNativeAppLinkHref(href!);
            expect(path).not.toBeNull();
            const match = matchWorkspaceDestinationRoute(new URL(path!, serverUrl).pathname);
            expect(match?.routeKey).toBe('session/[id]');
            return readSessionQuestionHandoverRoute(readCurrentRouteLocation(path!, match!.params).params);
        };
        const actions = createAppSessionTranscriptActions('asker', connection.serverId);
        const firstRoute = readPrivateLink();
        expect(firstRoute).toMatchObject({ ...occurrence, handoverLocalId: 'give-1' });
        const request = { id: 'q1', turnId: 'turn-1', createdAt: null };
        const send = (route: ReturnType<typeof readPrivateLink>) => {
            const failures: (string | null)[] = [];
            const claim = readSessionQuestionHandoverClaim(route,
                { sessionId: 'asker', serverId: connection.serverId }, request);
            return sendQuestionAnswer({ answer: actions.answerUserAction, request: { ...request, ...claim },
                payload: { answers: { colour: ['Blue'] }, answerDetails: {} },
                requestKey: 'answer', onAccepted: () => {},
                reportFailure: error => failures.push(readActionErrorCodeV1(error)),
            }).then(result => ({ result, failures }));
        };
        expect(await takeBackQuestion({ ...give(sam), localId: 'give-1' })).toBe('done');
        expect(await send(firstRoute)).toEqual({ result: 'replaced', failures: ['permission_request_not_found'] });
        expect(asked.at(-1)?.params).toMatchObject({ handoverLocalId: 'give-1', requestCreatedAt: 200 });

        expect(await giveQuestion({ ...give(sam), localId: 'give-2', replaces: 'give-1' })).toMatchObject({ state: 'told' });
        expect(await send(readPrivateLink())).toEqual({ result: 'replaced', failures: ['permission_request_not_found'] });
        expect(asked.at(-1)?.params).toMatchObject({ handoverLocalId: 'give-1', requestCreatedAt: 200 });
        expect(currentHandover()?.localId).toBe('give-2');

        expect(await takeBackQuestion({ ...give(sam), localId: 'give-2' })).toBe('done');
        expect(await send(null)).toEqual({ result: 'sent', failures: [] });
        expect(asked.at(-1)?.params).not.toHaveProperty('handoverLocalId');
    });

    it('keeps the addressed claim when the recipient can read the pending transcript but cannot read the holder', async () => {
        const { sendQuestionAnswer } = await import('@/components/tools/renderers/workflow/sendQuestionAnswer');
        const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createSessionMessagesFixture, createToolCallMessageFixture } = await import('@/dev/testkit/fixtures/transcriptFixtures');
        const { readSessionRouteServerId } = await import('@/hooks/session/sessionRouteServerScope');
        const { readWaitingSessionAnswer } = await import('@/sync/engine/pending/readWaitingSessionAnswer');
        const session = createSessionFixture({ id: 'asker', serverId: connection.serverId, active: true,
            pendingUserActionRequestCount: 1, agentState: null, encryptionMode: 'plain', access: createSessionAccessFixture('edit') });
        const row = createToolCallMessageFixture({ id: 'question-row', createdAt: 201, tool: { id: 'q1', name: 'AskUserQuestion',
            permission: { id: 'q1', turnId: 'turn-1', status: 'pending', kind: 'user_action' },
            input: { questions: [{ id: 'colour', question: 'Which colour?', options: [{ label: 'Blue', description: '' }] }] },
        } });
        getStorage().setState(state => ({
            sessions: { ...state.sessions, asker: session },
            sessionMessages: { ...state.sessionMessages, asker: createSessionMessagesFixture({
                messageIdsOldestFirst: [row.id], messagesById: { [row.id]: row }, isLoaded: true,
            }) },
        }));
        const response = { body: createPlainSessionByIdResponseFixture(session) };
        homes.answer(homeId, '/v2/sessions/asker', response);
        homes.answer(homeId, '/v2/sessions/asker?accessProjectionVersion=1', response);
        asker = payload => payload.pendingAnswerLocalId
            ? { ok: true, pendingAnswerLocalId: payload.pendingAnswerLocalId }
            : { ok: true, result: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } };
        const route = { ...occurrence, serverId: readSessionRouteServerId({ serverId: connection.serverId })!, handoverLocalId: 'give-1' };
        const request = { id: 'q1', turnId: 'turn-1', createdAt: null };
        const claim = readSessionQuestionHandoverClaim(route, { sessionId: 'asker', serverId: connection.serverId }, request);
        expect(claim).toEqual({ createdAt: 200, handoverLocalId: 'give-1' });
        const actions = createAppSessionTranscriptActions('asker', connection.serverId);
        const result = await sendQuestionAnswer({ answer: actions.answerUserAction, request: { ...request, ...claim },
            payload: { answers: { colour: ['Blue'] }, answerDetails: {} },
            requestKey: 'answer', onAccepted: () => {},
        });
        expect(asked.at(-1)).toMatchObject({
            pendingAnswerLocalId: expect.any(String),
            params: { handoverLocalId: 'give-1', requestCreatedAt: 200 },
        });
        expect(result).toBe('waiting');
        const kept = getStorage().getState().sessionPending.asker?.messages;
        expect(readWaitingSessionAnswer(kept, { id: 'q1', turnId: 'turn-1' })).toMatchObject({ handoverLocalId: 'give-1' });
    });

    it('tells the person only after the asker accepted, in the one message the question records', async () => {
        const { thread, askedBeforeInvite } = openTalk();
        const message = { localId: 'give-1', discussionId: 'committed-thread' };
        expect(await giveQuestion(give(sam))).toEqual({ state: 'told', message });
        expect(change(0)).toMatchObject({ id: 'q1', turnId: 'turn-1', requestCreatedAt: 200, disposition: 'hand_over', handover: { to: sam, message } });
        expect(JSON.stringify(change(0))).not.toContain('Blue');
        expect(askedBeforeInvite()).toBe(1);
        expect(thread.messages.map(row => row.localId)).toEqual(['talk-1:root', 'give-1']);
        expect(stored(thread.messages[0])).toContain('Your pick');
        expect(stored(thread.messages[0])).not.toContain('Which colour?');
        expect(stored(thread.messages[1])).toContain(JSON.stringify(text).slice(1, -1));
        const href = stored(thread.messages[1]).match(/happier[^:]*:\/\/[^)>\s"\\]+/)?.[0];
        expect(href).toBeDefined();
        expect(new URL(href!).searchParams.get('handoverLocalId')).toBe('give-1');
        expect(thread.messages[1]?.mentionedAccountIds).toEqual(['sam']);
        expect(await giveQuestion(give(sam))).toEqual({ state: 'told', message });
        expect(thread.messages).toHaveLength(2);
    });

    describe('answered by the giver in the App', () => {
        const answerHere = async (colour = 'Blue') => {
            const { sendQuestionAnswer } = await import('@/components/tools/renderers/workflow/sendQuestionAnswer');
            const { createAppSessionTranscriptActions } = await import('@/components/sessions/transcript/source/appSessionTranscriptActions');
            return await sendQuestionAnswer({ answer: createAppSessionTranscriptActions('asker', connection.serverId).answerUserAction,
                request: { id: 'q1', turnId: 'turn-1', createdAt: 200 }, payload: { answers: { colour: [colour] }, answerDetails: {} },
                requestKey: 'answer', onAccepted: () => {} });
        };
        const keepAnswer = async (colour: string) => {
            asker = payload => ({ ok: true, pendingAnswerLocalId: payload.pendingAnswerLocalId });
            expect(await answerHere(colour)).toBe('waiting');
            const { getStorage } = await import('@/sync/domains/state/storage');
            const kept = getStorage().getState().sessionPending.asker?.messages.at(-1);
            expect(kept?.pendingNativeAnswer).toMatchObject({ id: 'q1', turnId: 'turn-1' });
        };
        const complete = async (accountId: string, colour?: string) => {
            const { getStorage } = await import('@/sync/domains/state/storage');
            const storage = getStorage();
            const session = storage.getState().sessions.asker!;
            const question = session.agentState!.requests!.q1!;
            const completed = {
                ...session, agentStateVersion: session.agentStateVersion + 1,
                agentState: { requests: {}, completedRequests: { q1: {
                    ...question, completedAt: 300, status: 'approved' as const,
                    answeredBy: { kind: 'person' as const, accountId },
                    structuredAnswersV1: colour === undefined ? {} : { colour: [colour] },
                    ...(colour === undefined ? { secretAnsweredQuestionIds: ['colour'] } : {}),
                } } },
            };
            const publish = () => storage.getState().applySessions([completed]);
            publish();
            return publish;
        };
        const settle = () => new Promise(resolve => { setTimeout(resolve, 300); });

        it('says it once in the thread of the two, as a reply to the question, also when it is sent again', async () => {
            const { thread } = openTalk();
            expect(await giveQuestion(give(sam))).toMatchObject({ state: 'told' });
            expect(await answerHere()).toBe('sent');
            await vi.waitFor(() => expect(thread.messages).toHaveLength(3));
            expect(thread.messages[2]).toMatchObject({ localId: 'give-1:own-answer', mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: thread.messages[1]!.id }, content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Answered' }, { t: 'text', text: ':\n' }, { t: 'text', text: 'Blue' }] } } });
            expect(await answerHere()).toBe('sent');
            await settle();
            expect(thread.messages).toHaveLength(3);
        });

        it('replies once with the kept answer after the giver wins, even when completion arrives twice', async () => {
            const { thread } = openTalk();
            expect(await giveQuestion(give(sam))).toMatchObject({ state: 'told' });
            await keepAnswer('Blue');
            expect(thread.messages).toHaveLength(2);
            const republish = await complete('giver', 'Blue');
            republish();
            await vi.waitFor(() => expect(thread.messages[2]).toMatchObject({
                localId: 'give-1:own-answer', replyTarget: { kind: 'message', messageId: thread.messages[1]!.id },
                content: { t: 'plain', v: { parts: [{ text: 'Answered' }, { text: ':\n' }, { text: 'Blue' }] } },
            }));
            expect(thread.messages).toHaveLength(3);
        });

        it('says nothing when Sam wins before the kept answer', async () => {
            const { thread } = openTalk();
            expect(await giveQuestion(give(sam))).toMatchObject({ state: 'told' });
            await keepAnswer('Blue');
            await complete('sam', 'Green');
            await settle();
            expect(thread.messages).toHaveLength(2);
        });

        it.each(['direct', 'kept'] as const)('never writes a secret there for a %s answer', async delivery => {
            const { thread } = openTalk();
            expect(await giveQuestion(give(sam))).toMatchObject({ state: 'told' });
            const { getStorage } = await import('@/sync/domains/state/storage');
            const session = getStorage().getState().sessions.asker!;
            getStorage().getState().applySessions([{ ...session, agentStateVersion: session.agentStateVersion + 1, agentState: { ...session.agentState, requests: { q1: {
                ...session.agentState!.requests!.q1!, arguments: { questions: [{ id: 'colour', question: 'Which password?', isSecret: true, options: [] }] } } } } }]);
            if (delivery === 'kept') {
                await keepAnswer('hunter2');
                await complete('giver');
            } else {
                expect(await answerHere('hunter2')).toBe('sent');
            }
            await vi.waitFor(() => expect(thread.messages).toHaveLength(3));
            expect(JSON.stringify(thread.messages)).not.toContain('hunter2');
        });

        it.each([
            { name: 'the question was taken back', holder: { kind: 'person' as const, retiredHandoverLocalId: 'give-1' }, accepted: true },
            { name: 'somebody else gave it', holder: { ...sam, handover: { localId: 'give-1', discussionId: 'committed-thread', byAccountId: 'another-account' } }, accepted: true },
            { name: 'another answer came first', holder: null, accepted: false },
        ])('says nothing there when $name', async ({ holder, accepted }) => {
            const { thread } = openTalk();
            expect(await giveQuestion(give(sam))).toMatchObject({ state: 'told' });
            if (holder) publishHolder(holder);
            if (!accepted) asker = () => ({ ok: true, result: { ok: false, errorCode: 'permission_request_not_found', error: 'permission_request_not_found' } });
            expect(await answerHere()).toBe(accepted ? 'sent' : 'replaced');
            await settle();
            expect(thread.messages).toHaveLength(2);
        });
    });

    it('tells nobody when the asker refuses', async () => {
        const { thread, askedBeforeInvite } = openTalk();
        asker = () => ({ ok: true, result: { ok: false, errorCode: 'permission_request_not_found', error: 'permission_request_not_found' } });
        expect(await giveQuestion(give(sam))).toMatchObject({ state: 'refused', failure: { errorCode: 'permission_request_not_found' } });
        expect(askedBeforeInvite()).toBeUndefined();
        expect(thread.messages).toHaveLength(1);
    });

    it('keeps the giving while the computer is away and tells the person once it is accepted', async () => {
        const { thread, askedBeforeInvite } = openTalk();
        asker = payload => ({ ok: true, pendingAnswerLocalId: payload.pendingAnswerLocalId });
        const given = await giveQuestion(give(sam));
        const message = { localId: 'give-1', discussionId: 'committed-thread' };
        expect(given).toEqual({ state: 'waiting', message });
        expect(askedBeforeInvite()).toBeUndefined();
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { readWaitingQuestionHandover, readWaitingSessionAnswer } = await import('@/sync/engine/pending/readWaitingSessionAnswer');
        const kept = getStorage().getState().sessionPending.asker?.messages;
        expect(readWaitingQuestionHandover(kept, { id: 'q1', turnId: 'turn-1' })).toMatchObject({ disposition: 'hand_over', handover: { message } });
        expect(readWaitingSessionAnswer(kept, { id: 'q1', turnId: 'turn-1' })).toBeNull();
        publishHolder({ ...sam, handover: { ...message, byAccountId: 'giver' } });
        await vi.waitFor(() => expect(thread.messages.map(row => row.localId)).toEqual(['talk-1:root', 'give-1']));
    });

    it('takes exactly this giving back when the message is refused', async () => {
        const { thread } = openTalk();
        homes.answer(homeId, 'POST /v1/discussions/committed-thread/messages', { status: 403, body: { error: 'discussion_access_forbidden' } });
        expect(await giveQuestion(give(sam))).toMatchObject({ state: 'returned', takeBack: 'done', failure: { errorCode: 'discussion_access_forbidden' } });
        expect(asked).toHaveLength(2);
        expect(change(1)).toEqual({ id: 'q1', turnId: 'turn-1', requestCreatedAt: 200, disposition: 'take_back', handoverLocalId: 'give-1' });
        expect(thread.messages).toHaveLength(1);
    });

    it('leaves the question with the person when only the reply to the message was lost, and repeats the same message', async () => {
        const { thread } = openTalk({ losePost: true });
        const given = await giveQuestion(give(sam));
        expect(given.state === 'told' || given.state === 'notConfirmed').toBe(true);
        expect(asked).toHaveLength(1);
        expect(await tellQuestionHolder(give(sam), { localId: 'give-1', discussionId: 'committed-thread' })).toMatchObject({ state: 'told' });
        expect(thread.messages.map(row => row.localId)).toEqual(['talk-1:root', 'give-1']);
    });

    it('names the giving it takes back', async () => {
        const { scope } = give(sam);
        expect(await takeBackQuestion({ ...occurrence, scope, localId: 'give-1' })).toBe('done');
        expect(change(0)).toMatchObject({ disposition: 'take_back', handoverLocalId: 'give-1' });
    });

    it('gives a Bot the question and the exact Action that answers this giving', async () => {
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const sent: unknown[] = [];
        const { machine } = await answerExternalActionAccountForHome(homes, homeId, {
            machineId: 'machine-1', actionId: 'session.message.send', tokenEpoch: 0,
            execute(input) { sent.push(input); return { status: 'accepted', localId: 'give-1' }; },
        });
        homes.answer(homeId, '/v1/machines', { body: [machine] });
        expect(await giveQuestion(give({ kind: 'session', sessionId: 'bot' }))).toEqual({ state: 'told', message: { localId: 'give-1' } });
        expect(change(0)).toMatchObject({ disposition: 'hand_over', handover: { to: { kind: 'session', sessionId: 'bot' }, message: { localId: 'give-1' } } });
        expect(sent).toEqual([expect.objectContaining({ sessionId: 'bot', localId: 'give-1', message: expect.stringContaining(text) })]);
        expect(JSON.stringify(sent[0])).toContain('handoverLocalId');
        const handler = { kind: 'session' as const, sessionId: 'bot', handover: { localId: 'give-1', byAccountId: 'giver' } };
        const path = '/v2/sessions/bot/messages/by-local-id/give-1';
        homes.answer(homeId, path, { status: 404, body: { error: 'Message not found' } });
        expect(await readQuestionHolderTold(give(sam).scope, handler)).toBe(false);
        homes.answer(homeId, path, { body: { message: { localId: 'give-1' } } });
        expect(await readQuestionHolderTold(give(sam).scope, handler)).toBe(true);
        homes.answer(homeId, path, { status: 404, body: { error: 'Session not found' } });
        expect(await readQuestionHolderTold(give(sam).scope, handler)).toBeNull();
        expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
    });
});
