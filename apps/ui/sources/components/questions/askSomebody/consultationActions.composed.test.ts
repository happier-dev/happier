// Initialize declaration-derived policy before the catalog's approval-request cycle.
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionMessageContentV1Schema, readDiscussionMessagePartsV1 } from '@happier-dev/protocol/discussions/content';
import { buildSessionMessagesPath, SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerDiscussionThreadForTests, createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { retainQuestionForm, useQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { buildQuestionFormAnswers } from '@/components/tools/renderers/workflow/questionAnswers';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage, publishPersistenceStorageCleared } from '@/sync/domains/state/persistenceStorage';
import { getStorage } from '@/sync/domains/state/storage';
import { clearDiscussionRepositoryRegistryForTests } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import type { AskConsultationInput, Consultation } from './askSomebodyTypes';
import { readAskedRequest } from './askedRequest';
import { createConsultationActions } from './consultationActions';
import { consultationFailureLabel } from './consultationFailureLabel';
import { giveFailureLabel } from './giveQuestions';
import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { presentSessionAccessReason } from '@/components/sessions/access/presentSessionAccessFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { readConsultationRecord } from './consultationState';
import { useConsultationAdvice, useDiscussionThread } from './useConsultationAdvice';
import { useQuestionConsultations } from './useQuestionConsultations';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
beforeEach(async () => { await homes.reset(); });
afterEach(standardCleanup);

async function fixture() {
    const serverId = await homes.addHome({ name: 'Consultations', serverUrl: 'https://consultation.test', accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)).toBe(true);
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const scope = { serverId, accountId: 'alice' };
    getStorage().getState().activateSessionLocalStateScope(scope);
    const input: AskConsultationInput = {
        adviser: { kind: 'person', name: 'Bob', accountId: 'bob' },
        items: ['Which city?', 'Which train?'].map((question, index) => ({
            occurrence: { ...scope, sessionId: 'private-source', requestId: `request-${index}`, turnId: 'turn-1' },
            questions: normalizeAskUserQuestionInput({ questions: [{
                question, header: 'Travel', options: [{ label: 'First', description: 'First option' }, { label: 'Second' }],
                multiSelect: false,
            }] })!.questions,
        })),
        line: 'Please compare them.', picked: ['The only selected passage.'], share: false, title: 'Travel advice',
    };
    setPendingSource(serverId, input);
    return { serverId, scope, input };
}

/** The Home names a Session's owner to everybody who may write to it. */
function answerSessionOwner(serverId: string, accountId: string) {
    homes.answer(serverId, 'POST /v2/sessions/access-grants/list', { status: 200, body: {
        owner: { kind: 'account', accountId, name: accountId, firstName: accountId, lastName: null, username: accountId, avatarUrl: null },
        effectiveAccess: { v: 1, level: 'edit', sources: [{ kind: 'direct', shareId: 'share' }], capabilities: createSessionAccessFixture('edit').capabilities },
        primaryTeamId: null, visibility: 'self', grants: [],
    } });
}

let pendingRevision = 0;
function setPendingSource(serverId: string, input: AskConsultationInput) {
    const revision = ++pendingRevision;
    const requests = Object.fromEntries(input.items.map(item => [item.occurrence.requestId, {
        tool: 'AskUserQuestion', arguments: { questions: item.questions }, kind: 'user_action' as const,
        turnId: item.occurrence.turnId, createdAt: 1,
    }]));
    getStorage().getState().applySessions([createSessionFixture({ id: 'private-source', serverId, active: true, encryptedContentAvailability: 'ready',
        seq: revision, updatedAt: revision, activeAt: revision, agentStateVersion: revision, agentState: { requests, completedRequests: {} },
    })]);
}

it('omits a replaced question at ask admission and refuses an entirely retired set', async () => {
    const { serverId, input, scope } = await fixture();
    const [city, train] = input.items;
    setPendingSource(serverId, { ...input, items: [{ ...city!, occurrence: { ...city!.occurrence, turnId: 'replacement' } }, train!] });
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const actions = createConsultationActions(scope);
    const result = await actions.ask(input);
    expect(result).toMatchObject({ ok: true, consultation: { occurrences: [train!.occurrence] } });
    expect(JSON.stringify(thread.messages[0]?.content)).not.toContain('Which city?');
    expect(await actions.ask({ ...input, items: [city!] })).toMatchObject({ ok: false, failure: { errorCode: 'consultation_questions_settled' } });
});

it('retires a remotely settled occurrence while preserving a still waiting sibling without a mounted form', async () => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const result = await createConsultationActions(scope).ask(input);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const [city] = input.items;
    setPendingSource(serverId, { ...input, items: [city!] });
    expect(readConsultationRecord(scope, result.consultation.id)?.occurrences).toEqual([city!.occurrence]);
    setPendingSource(serverId, { ...input, items: [] });
    expect(readConsultationRecord(scope, result.consultation.id)).toBeUndefined();
});

it('forgets consultation state on ordinary account exit and does not restore an in-flight post', async () => {
    const { serverId, input, scope } = await fixture();
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const actions = createConsultationActions(scope);
    const posted = await actions.ask(input);
    if (!posted.ok) throw new Error(JSON.stringify(posted));
    let finish!: () => void;
    const delayed = new Promise<void>(resolve => { finish = resolve; });
    homes.answer(serverId, 'POST /v1/discussions', { respondAfter: delayed, status: 403, body: { error: 'discussion_access_forbidden' } });
    const inFlight = actions.ask(input);
    try {
        await vi.waitFor(() => expect(homes.requestsFor('/v1/discussions').filter(row => row.method === 'POST')).toHaveLength(2));
        const { forgetStoredLists } = await import('@/sync/domains/state/forgetStoredAccounts');
        await forgetStoredLists({ homeIds: [serverId], accountId: scope.accountId });
        const { readConsultationRecord } = await import('./consultationState');
        expect(readConsultationRecord(scope, posted.consultation.id)).toBeUndefined();
    } finally { finish(); }
    await inFlight;
    expect(getPersistenceStorage().getString(`ui-state:question-consultations-v1:${serverAccountScopeKeySuffix(scope)}`)).toBeUndefined();
    expect(thread.messages).toHaveLength(1);
});

it('lets the recipient read the question while keeping the encrypted source transcript private after success and failure', async () => {
    const { serverId, scope, input } = await fixture();
    const aliceToken = createAccountTokenForTests('alice', { currentAccount: true });
    const bobToken = createAccountTokenForTests('bob', { currentAccount: true });
    const { Encryption } = await import('@/sync/encryption/encryption');
    const encryption = await Encryption.create(new Uint8Array(32).fill(22));
    encryption.configureNativeCryptoWorker({ routing: { mode: 'off' } });
    await encryption.initializeSessions(new Map([['private-source', new Uint8Array(32).fill(23)]]), { serverId });
    const ciphertext = await encryption.getSessionEncryption('private-source')!.encryptRaw({
        role: 'agent', content: { type: 'text', text: 'Private source transcript' },
    });
    const sourceRow = SessionMessageV1Schema.parse({ id: 'private-body', seq: 1, localId: null,
        messageRole: 'agent', sidechainId: null, createdAt: 1, content: { t: 'encrypted', c: ciphertext },
    });
    const transcriptRoute = '/v1/sessions/private-source/messages';
    const transcriptPath = buildSessionMessagesPath({ sessionId: 'private-source', scope: 'main' });
    homes.answer(serverId, transcriptRoute, { select: (_input, request) =>
        new Headers(request.init?.headers).get('Authorization') === `Bearer ${aliceToken}`
            ? { body: { messages: [sourceRow], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } }
            : { status: 404, body: { error: 'session_not_found' } },
    });
    const { createServerRequestForExplicitServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
    const transcript = (token: string) => createServerRequestForExplicitServerScope({
        serverId, serverUrl: 'https://consultation.test', token,
    })(transcriptPath, undefined, { retry: 'none' });
    const source = await transcript(aliceToken);
    expect(await source.json()).toMatchObject({ messages: [sourceRow] });
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    expect(await createConsultationActions(scope).ask(input)).toMatchObject({
        ok: true, consultation: { state: 'sent', route: { kind: 'discussion', discussionId: 'committed-thread', messageId: 'committed-root' } },
    });
    const writes = homes.requestsFor('/v1/discussions').filter(row => row.input !== null);
    expect(writes).toHaveLength(1);
    const request = DiscussionCreateRequestV1Schema.parse(writes[0]!.input);
    expect(request.anchor).toBeUndefined();
    expect(request.firstMessage.mentionedAccountIds).toEqual(['bob']);
    const content = JSON.stringify(thread.messages[0]?.content);
    for (const text of ['Which city?', 'Which train?', 'First option', input.line, input.picked[0]!]) expect(content).toContain(text);
    expect(JSON.stringify(request)).not.toContain('private-source');
    expect(JSON.stringify(request)).not.toContain(ciphertext);

    const bob = { serverId, accountId: 'bob' };
    const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
    const readAsRecipient = async () => {
        await homes.switchAccount(serverId, 'bob', { token: bobToken });
        const opened = await createDiscussionClient({ scope: bob, availability: 'available' }).read('committed-thread');
        if (opened.kind !== 'succeeded') throw new Error(JSON.stringify(opened));
        expect(opened.value.messages).toHaveLength(1);
        const body = opened.value.messages[0]?.content;
        if (!body) throw new Error('Bob did not receive the question');
        const openedText = readDiscussionMessagePartsV1(body)
            .flatMap(part => part.t === 'text' ? [part.text] : []).join('');
        for (const text of ['Which city?', 'Which train?', input.line, input.picked[0]!]) expect(openedText).toContain(text);
        expect((await transcript(bobToken)).status).toBe(404);
    };
    await readAsRecipient();
    await homes.switchAccount(serverId, 'alice', { token: aliceToken });
    homes.answer(serverId, 'POST /v1/discussions', { status: 403, body: { error: 'discussion_access_forbidden' } });
    expect(await createConsultationActions(scope).ask(input)).toMatchObject({ ok: false });
    await readAsRecipient();
    expect(homes.requestsFor('/v1/discussions/committed-thread/messages').map(row => row.token)).toEqual([bobToken, bobToken]);
    expect(homes.requests.filter(row => row.path.includes('/sessions/private-source')).map(row => row.token)).toEqual([aliceToken, bobToken, bobToken]);
    expect(homes.requestsFor('/v2/sessions/access-grants/set')).toHaveLength(0);
});

it.each([1, 2])('sends %i question(s) so that the person gets them back whole, with the chats they may open', async (count) => {
    const { serverId, scope, input } = await fixture();
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const sources = [{ sessionId: 'spring-letters', title: 'Spring letters' }];
    expect(await createConsultationActions(scope).ask({ ...input, items: input.items.slice(0, count), line: 'You know the trains', picked: [], sources })).toMatchObject({ ok: true });
    const content = DiscussionMessageContentV1Schema.parse((thread.messages[0]!.content as { v: unknown }).v);
    const options = [{ label: 'First', description: 'First option' }, { label: 'Second' }];
    expect(readAskedRequest(content, input.adviser.kind === 'person' ? input.adviser.accountId : '')).toEqual({
        questions: ['Which city?', 'Which train?'].slice(0, count).map(question => ({ question, options })),
        line: 'You know the trains', picked: [], sources,
    });
});

it('says which chat asked which question when they come from several', async () => {
    const { serverId, scope, input } = await fixture();
    const [city, train] = input.items as [typeof input.items[number], typeof input.items[number]];
    const items = [city, { ...train, occurrence: { ...scope, sessionId: 'train-source', requestId: 'request-1', turnId: 'turn-1' } }];
    getStorage().getState().applySessions([createSessionFixture({ id: 'train-source', serverId, active: true, encryptedContentAvailability: 'ready', agentStateVersion: 1,
        agentState: { requests: { 'request-1': { tool: 'AskUserQuestion', arguments: { questions: train.questions }, kind: 'user_action', turnId: 'turn-1', createdAt: 1 } }, completedRequests: {} },
    })]);
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    expect(await createConsultationActions(scope).ask({ ...input, items, sources: [{ sessionId: 'private-source', title: 'Cities' }, { sessionId: 'train-source', title: 'Trains' }] }))
        .toMatchObject({ ok: true });
    const content = DiscussionMessageContentV1Schema.parse((thread.messages[0]!.content as { v: unknown }).v);
    expect(readAskedRequest(content, 'bob')?.sources).toEqual([
        { sessionId: 'private-source', title: 'Cities', questions: [0] }, { sessionId: 'train-source', title: 'Trains', questions: [1] },
    ]);
});

it('leaves no unhandled error when the question closes while its advice is being read', async () => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const asked = await createConsultationActions(scope).ask(input);
    if (!asked.ok) throw new Error(asked.failure.errorCode);
    let release!: () => void;
    // Admission of the read waits, so the read itself refuses rather than returning a failed outcome.
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        respondAfter: new Promise<void>(resolve => { release = resolve; }), status: 503, body: {},
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
        const reads = homes.requestsFor('/v1/account/encryption/currentness').length;
        const hook = await renderHook(() => useConsultationAdvice(asked.consultation));
        expect(homes.requestsFor('/v1/account/encryption/currentness').length).toBeGreaterThan(reads);
        await hook.unmount();
        release();
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(unhandled).not.toHaveBeenCalled();
    } finally { process.off('unhandledRejection', unhandled); }
});

it.each([
    { status: 500, body: { error: 'internal' }, shows: 'sent' },
    { status: 403, body: { error: 'discussion_read_denied' }, shows: 'failed' },
])('shows a question that went out as $shows when reading its thread ends with $status', async ({ shows, ...answer }) => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const asked = await createConsultationActions(scope).ask(input);
    if (!asked.ok) throw new Error(JSON.stringify(asked));
    const thread = '/v1/discussions/committed-thread';
    homes.answer(serverId, `GET ${thread}`, answer);
    homes.answer(serverId, `GET ${thread}/messages`, answer);
    const hook = await renderHook(() => ({ advice: useConsultationAdvice(asked.consultation), thread: useDiscussionThread(scope, 'committed-thread') }));
    try {
        await vi.waitFor(() => expect(hook.getCurrent().thread?.errorCode).toBeTruthy());
        const { status, failure } = hook.getCurrent().advice;
        expect({ status, explained: failure !== undefined }).toEqual({ status: shows, explained: shows === 'failed' });
    } finally { await hook.unmount(); }
});

it('asks one of the person’s own Sessions, which answers because it is mentioned', async () => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const adviser = { kind: 'session' as const, name: 'Print numbers',
        selection: { kind: 'session' as const, session: { serverId, sessionId: 'print-numbers' } } };
    answerSessionOwner(serverId, scope.accountId);
    expect(await createConsultationActions(scope).ask({ ...input, adviser, share: false })).toMatchObject({
        ok: true, consultation: { state: 'sent', route: { kind: 'discussion', adviserSessionId: 'print-numbers' } },
    });
    const request = DiscussionCreateRequestV1Schema.parse(homes.requestsFor('/v1/discussions').find(row => row.input !== null)?.input);
    expect(request.participants).toEqual([{ kind: 'session', sessionId: 'print-numbers', answerPolicy: 'when_mentioned' }]);
    expect(request.firstMessage.mentionedSessionIds).toEqual(['print-numbers']);
});

/** The posts to a route; its query only says what this App understands. */
const isPostTo = (row: Readonly<{ method: string; path: string }>, end: string) => row.method === 'POST' && row.path.split('?')[0]!.endsWith(end);

it('says why the asking Session refused a giving, as its own Action does', () => {
    const failure = { errorCode: 'machine_unreachable', failureCause: { phase: 'execution' as const, errorClass: 'RpcError' } };
    expect(giveFailureLabel(failure, 'Sam')).toBe(presentActionExecutionFailure({ ok: false, error: failure.errorCode, ...failure }, t('askSomebody.failed')).reason);
    expect(giveFailureLabel(failure, 'Sam')).not.toBe(discussionFailureLabel(failure.errorCode));
});

it("lets the owner of somebody else's Bot into the Discussion the Bot reads, and sends nothing while the owner is unknown", async () => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const ask = { ...input, share: false as const, adviser: { kind: 'bot' as const, name: "Sam's print Bot",
        selection: { kind: 'session' as const, session: { serverId, sessionId: 'sams-bot' } } } };
    homes.answer(serverId, 'POST /v2/sessions/access-grants/list', { status: 403, body: { error: 'session_access_forbidden' } });
    const refused = await createConsultationActions(scope).ask(ask);
    expect(refused).toMatchObject({ ok: false, consultation: { state: 'failed' } });
    // The Home's own reason, not a general one about Discussions.
    if (refused.ok) throw new Error('Expected the refusal');
    expect(consultationFailureLabel(refused.failure)).toBe(presentSessionAccessReason('session_access_forbidden').message);
    expect(homes.requestsFor('/v1/discussions').filter(row => row.method === 'POST')).toHaveLength(0);
    answerSessionOwner(serverId, 'human-sam');
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { body: {
        discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true } });
    homes.answer(serverId, 'GET /v1/discussions/committed-thread/participants', { body: {
        discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId: 'sams-bot' }, answerPolicy: 'when_mentioned', createdAt: 1 }] } });
    if (refused.ok || !refused.consultation) throw new Error(JSON.stringify(refused));
    expect(await createConsultationActions(scope).retry(refused.consultation.id)).toMatchObject({ ok: true, consultation: { state: 'sent' } });
    const request = DiscussionCreateRequestV1Schema.parse(homes.requestsFor('/v1/discussions').find(row => row.input !== null)?.input);
    // The Home lets the Bot in only once its owner holds the key.
    expect(request.participants).toEqual([{ kind: 'account', accountId: 'human-sam' }]);
    expect(request.firstMessage.mentionedSessionIds).toEqual([]);
    const invited = homes.requests.findIndex(row => isPostTo(row, '/invite'));
    const posted = homes.requests.findIndex(row => isPostTo(row, '/messages'));
    expect(homes.requests[invited]?.input).toMatchObject({ participant: { kind: 'session', sessionId: 'sams-bot' }, answerPolicy: 'when_mentioned' });
    expect(homes.requests[posted]?.input).toMatchObject({ mentionedSessionIds: ['sams-bot'] });
    expect(invited).toBeLessThan(posted);
});

it.each(['invite', 'post'] as const)("goes on after the %s of somebody else's Bot failed, with one Discussion, one invite and one question", async step => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false, ...(step === 'post' ? { losePost: 'before-commit' as const } : {}) });
    answerSessionOwner(serverId, 'human-sam');
    const invited = { body: { discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true } };
    const answerInvite = (answer: object) => homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', answer);
    answerInvite(step === 'invite' ? { status: 409, body: { error: 'discussion_content_unavailable' } } : invited);
    homes.answer(serverId, 'GET /v1/discussions/committed-thread/participants', { body: {
        discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId: 'sams-bot' }, answerPolicy: 'when_mentioned', createdAt: 1 }] } });
    const actions = createConsultationActions(scope);
    const first = await actions.ask({ ...input, share: false, adviser: { kind: 'bot', name: "Sam's print Bot",
        selection: { kind: 'session', session: { serverId, sessionId: 'sams-bot' } } } });
    if (first.ok || !first.consultation) throw new Error(JSON.stringify(first));
    answerInvite(invited);
    expect(await actions.retry(first.consultation.id)).toMatchObject({ ok: true, consultation: { state: 'sent', route: { discussionId: 'committed-thread' } } });
    const sent = (end: string) => homes.requests.filter(row => isPostTo(row, end)).map(row => row.input as Record<string, unknown>);
    // What is repeated carries the same identity, so the Home keeps one of each.
    const oneOf = (ids: unknown[]) => { expect(ids[0]).toEqual(expect.any(String)); expect(new Set(ids).size).toBe(1); };
    oneOf(sent('/v1/discussions').map(row => row.creationLocalId));
    oneOf(sent('/participants/invite').map(row => JSON.stringify(row)));
    oneOf(sent('/messages').map(row => row.localId));
    expect(sent('/participants/invite')).toHaveLength(2);
    expect(sent('/messages')).toHaveLength(step === 'invite' ? 1 : 2);
});

it("says an agent whose start never came back is not known, instead of asking for an approval nobody can give", async () => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { status: 409, body: { error: 'outcome_unknown' } });
    const asked = await createConsultationActions(scope).ask({ ...input, share: false, adviser: { kind: 'agent', name: 'Codex',
        selection: { kind: 'model', launch: { executionTarget: { serverId, machineId: 'machine-a' }, directory: { kind: 'path', path: '/workspace' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } } });
    expect(asked).toMatchObject({ ok: false, failure: { errorCode: 'outcome_unknown' }, consultation: { state: 'notConfirmed' } });
    expect(homes.requests.filter(row => isPostTo(row, '/messages'))).toHaveLength(0);
});

it.each([false, true])('asking again starts with sharing off (storage interrupted: %s)', async storageInterrupted => {
    const { serverId, scope, input } = await fixture();
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { conversations: { enabled: true } } } });
    Object.assign(features.features.sharing, { sessionMinimumView: { enabled: true } });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const session = createSessionFixture({
        id: 'private-source', serverId, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
    });
    homes.answer(serverId, '/v2/sessions/private-source', { body: createPlainSessionByIdResponseFixture(session) });
    const grantPath = '/v2/sessions/access-grants/set';
    const device = getPersistenceStorage();
    const read = device.getString.bind(device);
    const savedKey = `ui-state:question-consultations-v1:${serverAccountScopeKeySuffix(scope)}`;
    let storageUnavailable = false;
    const spy = vi.spyOn(device, 'getString').mockImplementation(key => {
        if (key === savedKey && storageUnavailable) throw new Error('device storage unavailable');
        return read(key);
    });
    homes.answer(serverId, 'POST ' + grantPath, { select: () => {
        storageUnavailable = storageInterrupted;
        return { body: { changed: true,
            grant: { subject: { kind: 'account', accountId: 'bob' }, accessLevel: 'view', canApprovePermissions: false },
            canOpen: true,
        } };
    } });
    const actions = createConsultationActions(scope);
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    if (input.adviser.kind !== 'person') throw new Error('Expected a person');
    let asked = await actions.ask({ ...input, adviser: input.adviser, share: true });
    spy.mockRestore();
    if (storageInterrupted) {
        expect(asked).toMatchObject({
            ok: false, failure: { errorCode: 'consultation_storage_unavailable' }, consultation: { sourceSharing: { shared: 1, total: 1 } },
        });
        expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
        asked = await actions.retry(asked.consultation!.id);
    }
    expect(asked).toMatchObject({ ok: true, consultation: { share: true, sourceSharing: { shared: 1, total: 1 } } });
    if (!asked.ok) throw new Error(JSON.stringify(asked));
    const thread = answerDiscussionThreadForTests(homes, serverId, { discussionId: 'asked-again-private', loseCreate: false, loseFirstRejoin: false });
    const again = await actions.askAgain(asked.consultation.id);
    expect(again).toMatchObject({ ok: true, consultation: { share: false, sourceSharing: undefined } });
    expect(again.consultation?.id).not.toBe(asked.consultation.id);
    expect(thread.messages).toHaveLength(1);
    expect(homes.requestsFor(grantPath)).toHaveLength(1);
});

it.each([false, true])('does not grant a second source after retirement during the first grant (refused: %s)', async refused => {
    const { serverId, scope, input } = await fixture();
    const [city, train] = input.items;
    const second = { ...train!, occurrence: { ...train!.occurrence, sessionId: 'second-source' } };
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { conversations: { enabled: true } } } });
    expect(tryWriteServerEnabledBitInPlace(features, 'sharing.sessionMinimumView', true)).toBe(true);
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    for (const item of [city!, second]) {
        if (!('sessionId' in item.occurrence)) throw new Error('Expected a Session');
        const { sessionId: id, requestId, turnId } = item.occurrence;
        const session = createSessionFixture({
            id, serverId, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
            agentState: { requests: { [requestId]: {
                tool: 'AskUserQuestion', arguments: { questions: item.questions }, kind: 'user_action', turnId, createdAt: 1,
            } }, completedRequests: {} },
            pendingUserActionRequestCount: 1,
        });
        homes.answer(serverId, '/v2/sessions/' + id, { body: createPlainSessionByIdResponseFixture(session) });
    }
    const grantPath = '/v2/sessions/access-grants/set';
    const { forgetQuestionConsultationOccurrence } = await import('./consultationState');
    homes.answer(serverId, 'POST ' + grantPath, { select: () => {
        const failedRetirement = refused ? vi.spyOn(getPersistenceStorage(), 'set').mockImplementationOnce(() => {
            throw new Error('device storage unavailable');
        }) : undefined;
        try { forgetQuestionConsultationOccurrence(scope, second.occurrence); }
        finally { failedRetirement?.mockRestore(); }
        if (refused) return { status: 403, body: { error: 'session_access_forbidden' } };
        return { body: {
            changed: true, canOpen: true,
            grant: { subject: { kind: 'account', accountId: 'bob' }, accessLevel: 'view', canApprovePermissions: false },
        } };
    } });
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    if (input.adviser.kind !== 'person') throw new Error('Expected a person');
    const result = await createConsultationActions(scope).ask({ ...input, adviser: input.adviser, items: [city!, second], share: true });
    expect(homes.requestsFor(grantPath)).toHaveLength(1);
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
    expect(result).toMatchObject({
        ok: false, failure: { errorCode: refused ? 'session_access_forbidden' : 'consultation_changed' },
        consultation: { occurrences: [city!.occurrence], sourceSharing: refused ? undefined : { shared: 1, total: 2 } },
    });
});

it('refuses secret questions before it makes a Discussion', async () => {
    const { input, scope } = await fixture();
    const item = input.items[0]!;
    expect(await createConsultationActions(scope).ask({ ...input, items: [
        { ...item, questions: item.questions.map(question => ({ ...question, isSecret: true })) },
    ] })).toMatchObject({ ok: false, failure: { errorCode: 'consultation_secret_question' } });
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
});

it('drops an old occurrence, keeps its sibling, and reopens only the new consultation advice after Stop and Ask Again', async () => {
    const { serverId, scope, input } = await fixture();
    const actions = createConsultationActions(scope);
    const first = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const asked = await actions.ask(input);
    if (!asked.ok) throw new Error(JSON.stringify(asked));
    const [city, train] = input.items;
    const askAfterReplacement = await renderHook(() => ({
        city: useQuestionConsultations(scope, city!.occurrence), train: useQuestionConsultations(scope, train!.occurrence),
    }));
    const replacement = await renderHook(() => useQuestionForm(scope, 'private-source', {
        id: city!.occurrence.requestId, turnId: 'turn-2', createdAt: 2,
    }, true, 'tray'));
    await act(async () => setPendingSource(serverId, { ...input, items: [train!] }));
    expect(askAfterReplacement.getCurrent().city).toEqual([]);
    expect(askAfterReplacement.getCurrent().train.map(item => item.id)).toEqual([asked.consultation.id]);
    await replacement.unmount();

    homes.answer(serverId, 'POST /v1/discussions/committed-thread/archive', {
        body: { discussion: { ...first.stored()!.discussion, archivedAt: 10 } },
    });
    await act(async () => { expect((await actions.stop(asked.consultation.id)).ok).toBe(true); });
    const second = answerDiscussionThreadForTests(homes, serverId, { discussionId: 'asked-again', loseCreate: false, loseFirstRejoin: false });
    let another: Consultation | undefined;
    await act(async () => {
        const result = await actions.askAgain(asked.consultation.id, { line: 'The train alone.' });
        if (!result.ok) throw new Error(JSON.stringify(result));
        another = result.consultation;
    });
    expect(another!.id).not.toBe(asked.consultation.id);
    expect(JSON.stringify(second.messages[0]?.content)).toContain('Which train?');
    expect(JSON.stringify(second.messages[0]?.content)).not.toContain('Which city?');
    for (const [thread, text] of [[first, '2. First'], [second, 'Second']] as const) {
        const root = thread.messages[0]!;
        thread.messages.push({ ...root, id: `${root.discussionId}-answer`, localId: 'reply-local', seq: 2, createdAt: 11,
            authorAccountId: 'bob', accountActor: { v: 1, accountId: 'bob', profile: null },
            replyTarget: { kind: 'message', messageId: root.id },
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text }] } },
        });
    }
    const goodReply = second.messages[1]!;
    second.messages.push({ ...goodReply, id: 'unrelated-reply', localId: 'unrelated-reply-local', seq: 3,
        replyTarget: { kind: 'message', messageId: goodReply.id },
        content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Unrelated follow-up' }] } },
    });
    for (const thread of [first, second]) {
        const summary = thread.stored()!.discussion;
        const latest = thread.messages.at(-1)!;
        summary.messageSeq = latest.seq;
        summary.latestMessage = { id: latest.id, localId: latest.localId, seq: latest.seq,
            authorAccountId: latest.authorAccountId, accountActor: latest.accountActor, producerV1: latest.producerV1,
            createdAt: latest.createdAt };
    }
    await askAfterReplacement.unmount();
    const savedKey = `ui-state:question-consultations-v1:${serverAccountScopeKeySuffix(scope)}`;
    const device = getPersistenceStorage();
    const saved = device.getString(savedKey);
    if (!saved) throw new Error('Consultations were not on the device');
    expect(saved).toContain('asked-again');
    for (const text of ['The train alone.', 'Which train?', 'Unrelated follow-up']) expect(saved).not.toContain(text);
    // Rebuild both in-memory projections using only the device bytes and the Home thread.
    publishPersistenceStorageCleared();
    expect(readConsultationRecord(scope, another!.id)).toMatchObject({ state: 'sent', route: { discussionId: 'asked-again' } });
    clearDiscussionRepositoryRegistryForTests();
    const reopened = await renderHook(() => {
        const items = useQuestionConsultations(scope, train!.occurrence);
        return {
            stopped: useConsultationAdvice(items.find(item => item.id === asked.consultation.id) ?? null),
            next: useConsultationAdvice(items.find(item => item.id === another!.id) ?? null,
                { occurrence: train!.occurrence, question: train!.questions[0]!, questionIndex: 0 }),
        };
    });
    await vi.waitFor(() => expect(reopened.getCurrent().next).toMatchObject({ status: 'advised', advice: [
        { author: 'Bob', text: 'Second', suggestion: { kind: 'choice', optionIndex: 1 } },
    ] }));
    expect(reopened.getCurrent().stopped).toMatchObject({ status: 'stopped', advice: [] });
    expect(homes.requests.filter(request => request.path.includes('/sessions/private-source') || request.path.includes('user-action'))).toHaveLength(0);
});

it('retires a replaced Run question and drops the remaining consultation when the exact form settles', async () => {
    const { serverId, scope, input } = await fixture();
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const [city, train] = input.items.map((item, index) => ({
        questions: item.questions,
        occurrence: { runId: 'private-run', requestId: `request-${index}`, turnId: 'turn-1' },
    }));
    const asked = await createConsultationActions(scope).ask({ ...input, items: [city!, train!] });
    if (!asked.ok) throw new Error(JSON.stringify(asked));
    const watch = await renderHook(() => ({
        city: useQuestionConsultations(scope, city!.occurrence), train: useQuestionConsultations(scope, train!.occurrence),
    }));
    const origin = { runId: 'private-run' };
    await renderHook(() => useQuestionForm(scope, origin, { id: 'request-0', turnId: 'turn-2', createdAt: 2 }, true, 'tray'));
    expect(watch.getCurrent().city).toEqual([]);
    expect(watch.getCurrent().train.map(item => item.id)).toEqual([asked.consultation.id]);
    const last = await renderHook(() => useQuestionForm(scope, origin, { id: 'request-1', turnId: 'turn-1', createdAt: null }, true, 'tray'));
    await act(async () => last.getCurrent().update(state => ({ ...state, outcome: 'answered' })));
    expect(watch.getCurrent().train).toEqual([]);
    expect(getPersistenceStorage().getString(`ui-state:question-consultations-v1:${serverAccountScopeKeySuffix(scope)}`)).toBeUndefined();
});

it('offers a choice as a draft and respects a draft the person edited and cleared', () => {
    const form = retainQuestionForm({ serverId: 'form-home', accountId: 'alice' }, 'session', { id: 'choice', createdAt: 1 });
    const draft = { kind: 'choice' as const, optionIndex: 1 };
    try {
        expect(form.tryApplyAdviceDraft(0, draft)).toBe(true);
        expect(form.getState().selections.get(0)).toEqual(new Set([1]));
        form.update(state => ({ ...state, notes: new Map([[1, 'my wording']]) }));
        form.update(state => ({ ...state, notes: new Map() }));
        expect(form.tryApplyAdviceDraft(1, draft)).toBe(false);
        expect(form.getState().selections.has(1)).toBe(false);
        expect(form.tryApplyAdviceDraft(1, draft, { replace: true })).toBe(true);
        expect(form.getState().selections.get(1)).toEqual(new Set([1]));
        expect(form.getState().outcome).toBeNull();
    } finally { form.dispose(); }
});

it('replaces a typed answer with the chosen draft when the person explicitly applies it', () => {
    const form = retainQuestionForm({ serverId: 'form-home', accountId: 'alice' }, 'session', { id: 'other', createdAt: 1 });
    const questions = normalizeAskUserQuestionInput({ questions: [{ question: 'Choose a city', header: 'Travel',
        options: [{ label: 'Paris' }, { label: 'Madrid' }], freeform: {}, multiSelect: false,
    }] })!.questions;
    try {
        form.update(state => ({ ...state, freeformAnswers: new Map([[0, 'Rome']]) }));
        expect(form.tryApplyAdviceDraft(0, { kind: 'choice', optionIndex: 1 }, { replace: true })).toBe(true);
        expect(buildQuestionFormAnswers(questions, form.getState())).toMatchObject({ answers: { [questions[0]!.answerKey]: ['Madrid'] } });
    } finally { form.dispose(); }
});
