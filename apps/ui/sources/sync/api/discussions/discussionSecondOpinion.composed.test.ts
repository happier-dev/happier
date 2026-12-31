// Initialize declaration-derived policy before the catalog's current approval-request cycle.
import '@happier-dev/protocol/actions/actionApprovalPolicy';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, answerDiscussionThreadForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { readDiscussionSecondOpinionSourceV1 } from '@happier-dev/protocol/actions/executor/discussionSecondOpinion';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { DiscussionSecondOpinionPreviewV1Schema } from '@happier-dev/protocol/discussions/secondOpinion';
import { DiscussionCreateRequestV1Schema, DiscussionPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { SetSessionAccessGrantRequestV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import nacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
// The Machine's RPC transport is the boundary: the reviewer's folder exists there.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createExistingSessionDirectoryPreflightResult } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    return createServerScopedMachineRpcBoundaryMock(async ({ method, payload }) => {
        if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) return createExistingSessionDirectoryPreflightResult(payload);
        throw Object.assign(new Error('Unexpected Machine RPC ' + method), { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' });
    });
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { createDiscussionClient } = await import('./discussionActions');
const { createDiscussionSecondOpinionController } = await import('@/components/discussions/discussionSecondOpinionController');
const { getStorage } = await import('@/sync/domains/state/storage');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const initial = getStorage().getState();
beforeEach(async () => {
    await homes.reset();
    setRuntimeFetch(createSessionReadBatchFetchBoundary(homes.request));
});
afterEach(() => { getStorage().setState(initial, true); standardCleanup(); });

async function sourceHome(sharing = false, serverIdentityId?: string) {
    const serverId = await homes.addHome({ name: 'Review', serverUrl: 'https://review.test', accountId: 'alice', currentAccount: true,
        ...(serverIdentityId ? { serverIdentityId } : {}) });
    const features = createRootLayoutFeaturesResponse(serverIdentityId ? { capabilities: { serverIdentity: { serverIdentityId } } } : undefined);
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)).toBe(true);
    if (sharing) expect(tryWriteServerEnabledBitInPlace(features, 'sharing.session', true)).toBe(true);
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const source = { kind: 'session' as const, message: { kind: 'session' as const,
        session: { serverId, sessionId: 'source-session' }, messageId: 'committed-answer' } };
    const session = createPlainSessionWithDisplayRecordFixture({ id: 'source-session' });
    homes.answer(serverId, '/v2/sessions/source-session', { body: { session } });
    homes.answer(serverId, '/v2/sessions/source-session?accessProjectionVersion=1', { body: { session } });
    const messageRequests: URL[] = [];
    homes.answer(serverId, '/v1/sessions/source-session/messages', { select: (_input, request) => {
        messageRequests.push(new URL(request.url));
        return { body: {
            messages: [{ id: 'committed-answer', seq: 7, localId: null, createdAt: 1, messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'The source answer.' } } } }],
            hasMore: false, nextBeforeSeq: null,
        } };
    } });
    const preview = DiscussionSecondOpinionPreviewV1Schema.parse({ source, sourceAudienceAccountIds: ['alice'],
        sourceContentReady: true, discussionAudienceAccountIds: ['alice'], missingDiscussionSourceAccountIds: [],
        discussionDisclosure: { ok: true }, canGrantSource: true, reviewers: [] });
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { body: { ok: true, value: preview } });
    return { serverId, source, preview, messageRequests };
}

it('previews the exact committed server answer independently of Voice privacy or loaded transcript state', async () => {
    const { serverId, source, preview, messageRequests } = await sourceHome();
    getStorage().setState({ sessionMessages: {}, sessions: {}, settings: { ...initial.settings,
        voice: { ...initial.settings.voice, privacy: { ...initial.settings.voice.privacy, shareRecentMessages: false } } } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const outcome = await client.secondOpinion({ intent: 'preview', source, title: 'Review', question: 'What changes?', reviewers: [],
        retry: { creationLocalId: 'creation', quoteLocalId: 'quote', questionLocalId: 'question' } });
    expect(outcome).toEqual({ kind: 'succeeded', value: { status: 'preview', preview, sourceText: 'The source answer.' } });
    expect(messageRequests).toHaveLength(1);
    expect(messageRequests[0]!.searchParams.get('messageId')).toBe(source.message.messageId);
    expect(messageRequests[0]!.searchParams.has('limit')).toBe(false);
    const writes = homes.requests.filter(row => row.input !== null && row.path !== '/v1/discussions/second-opinion/preview')
        .map(row => ({ path: row.path, method: row.method }));
    expect(writes, JSON.stringify(writes)).toEqual([]);
    const voice = await createDefaultActionExecutor().execute('session.transcript.get', { sessionId: 'source-session' },
        { surface: 'voice', serverId, expectedAccountId: 'alice' });
    expect(voice).toMatchObject({ ok: false, errorCode: 'recent_messages_disabled' });
});

it('previews one selected Session through the real default UI controller without preparing approval or a question', async () => {
    const { serverId, source, preview } = await sourceHome();
    const reviewers = [{ selection: { kind: 'session' as const, session: { serverId, sessionId: 'reviewer' } } }];
    const selectedPreview = DiscussionSecondOpinionPreviewV1Schema.parse({ ...preview, reviewers: [{ ...reviewers[0], sourceAccess: 'read',
        runtimeAccountId: 'alice', audienceAccountIds: ['alice'], missingSourceAccountIds: [], canGrantSource: true,
        disclosure: { ok: true } }] });
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { body: { ok: true, value: selectedPreview } });
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' },
        availability: 'available', source, draft: { title: 'Review', question: 'What changes?', reviewers } });
    await controller.preview();
    expect(controller.getSnapshot()).toMatchObject({ working: false, submitted: false,
        preview: { status: 'preview', preview: selectedPreview, sourceText: 'The source answer.' },
        result: { outcome: { kind: 'succeeded' } } });
    const writes = homes.requests.filter(row => row.input !== null && row.path !== '/v1/discussions/second-opinion/preview')
        .map(row => ({ path: row.path, method: row.method }));
    expect(writes, JSON.stringify(writes)).toEqual([]);
});

it('retains explicit Require on a UI preview before disclosing the selected source', async () => {
    const { serverId, source, preview } = await sourceHome();
    const reviewers = [{ selection: { kind: 'session' as const, session: { serverId, sessionId: 'reviewer' } } }];
    const selectedPreview = DiscussionSecondOpinionPreviewV1Schema.parse({ ...preview, reviewers: [{ ...reviewers[0], sourceAccess: 'read',
        runtimeAccountId: 'alice', audienceAccountIds: ['alice'], missingSourceAccountIds: [], canGrantSource: true,
        disclosure: { ok: true } }] });
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { body: { ok: true, value: selectedPreview } });
    const input = { intent: 'preview' as const, source, title: 'Review', question: 'What changes?', reviewers,
        retry: { creationLocalId: 'creation', quoteLocalId: 'quote', questionLocalId: 'question' } };
    const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => false });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
        serverId, expectedAccountId: 'alice' };
    await homes.requireUiApproval(serverId, 'discussion.second_opinion.start');
    expect(await executor.execute('discussion.second_opinion.start', input, context))
        .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(homes.requestsFor('/v1/sessions/source-session/messages')).toHaveLength(0);
    expect(homes.requestsFor('/v1/discussions/second-opinion/preview')).toHaveLength(0);
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
});

it('resolves an allowed Voice source through the real transcript Action when its rendered id differs from the committed id', async () => {
    const { serverId, source } = await sourceHome();
    const rendered = { kind: 'agent-text' as const, id: 'rendered-block', localId: null,
        text: 'Stale rendered answer.', createdAt: 1,
        messageActionReference: { v: 1 as const, sessionId: 'source-session', messageId: 'committed-answer', observedRevision: '1' } };
    getStorage().setState({ settings: { ...initial.settings, voice: { ...initial.settings.voice,
        privacy: { ...initial.settings.voice.privacy, shareRecentMessages: true } } },
        sessions: { 'source-session': createSessionFixture({ id: 'source-session', serverId }) },
        sessionMessages: { 'source-session': createSessionMessagesFixture({ isLoaded: true,
            messageIdsOldestFirst: [rendered.id], messagesById: { [rendered.id]: rendered } }) } });
    const executor = createDefaultActionExecutor();
    expect(await readDiscussionSecondOpinionSourceV1(source, executor.execute,
        { surface: 'voice', serverId, expectedAccountId: 'alice' })).toBe('The source answer.');
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
});

it('requests ordinary approval before a nonwaived Voice second-opinion root can disclose source', async () => {
    const { serverId, source } = await sourceHome();
    const outcome = await createDefaultActionExecutor().execute('discussion.second_opinion.start', {
        intent: 'preview', source, title: 'Review', question: 'What changes?', reviewers: [],
        retry: { creationLocalId: 'creation', quoteLocalId: 'quote', questionLocalId: 'question' },
    }, { surface: 'voice', serverId, expectedAccountId: 'alice' });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true,
        result: { kind: 'approval_request_created', actionId: 'discussion.second_opinion.start' } });
    expect(homes.requestsFor('/v1/sessions/source-session/messages')).toHaveLength(0);
});

it('keeps Voice path and tool disclosure policy on server-backed semantic rows even when raw content is requested', async () => {
    const { serverId, source } = await sourceHome();
    const share = (shareToolNames: boolean, shareToolArgs: boolean) => getStorage().setState({ settings: {
        ...initial.settings, voice: { ...initial.settings.voice, privacy: { ...initial.settings.voice.privacy,
            shareRecentMessages: true, shareToolNames, shareToolArgs, shareFilePaths: false } },
    } });
    const messages = [
        { id: 'committed-answer', seq: 7, localId: null, createdAt: 1, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Read /home/alice/private/file.ts' } } } },
        { id: 'tool-row', seq: 8, localId: null, createdAt: 2, messageRole: 'agent', content: { t: 'plain', v: {
            role: 'agent', content: { type: 'acp', data: { type: 'tool-call', name: 'shell', callId: 'call',
                input: { command: 'private-command /home/alice/private/file.ts' } } },
        } } },
    ];
    homes.answer(serverId, '/v1/sessions/source-session/messages', { select: (_input, request) => {
        const messageId = new URL(request.url).searchParams.get('messageId');
        return { body: { messages: messageId ? messages.filter(row => row.id === messageId) : messages,
            hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
    } });
    const execute = () => createDefaultActionExecutor().execute('session.transcript.get', { sessionId: 'source-session',
        includeTools: true, includeRaw: true, includeStructuredPayload: true },
        { surface: 'voice', serverId, expectedAccountId: 'alice' });
    share(false, false);
    const hidden = await execute();
    expect(hidden).toMatchObject({ ok: true, result: { items: [{ id: 'committed-answer', text: 'Read <path_redacted>' }] } });
    expect(JSON.stringify(hidden)).not.toContain('shell');
    expect(JSON.stringify(hidden)).not.toContain('/home/alice');
    expect(JSON.stringify(hidden)).not.toContain('"raw"');
    share(true, false);
    const named = await execute();
    expect(named).toMatchObject({ ok: true, result: { items: [{ id: 'committed-answer' }, { id: 'tool-row', text: 'Tool: shell' }] } });
    expect(JSON.stringify(named)).not.toContain('private-command');
    share(true, true);
    const detailed = await execute();
    expect(detailed).toMatchObject({ ok: true, result: { items: [
        { id: 'committed-answer', text: 'Read <path_redacted>' },
        { id: 'tool-row', text: 'Tool use (shell): private-command <path_redacted>' },
    ] } });
    expect(JSON.stringify(detailed)).not.toContain('/home/alice');
    expect(JSON.stringify(detailed)).not.toContain('"raw"');
    const executor = createDefaultActionExecutor();
    await expect(readDiscussionSecondOpinionSourceV1(source, executor.execute,
        { surface: 'voice', serverId, expectedAccountId: 'alice' })).rejects.toMatchObject({ code: 'discussion_content_unavailable' });
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
});

it('admits Voice transcript reads through the same exact-Home Follow and other-session privacy decision', async () => {
    const { serverId } = await sourceHome();
    getStorage().setState({ sessions: {}, settings: { ...initial.settings, voice: { ...initial.settings.voice,
        privacy: { ...initial.settings.voice.privacy, shareRecentMessages: true },
        ui: { ...initial.settings.voice.ui, updates: { ...initial.settings.voice.ui.updates, otherSessionsSnippetsMode: 'never' } },
    } } });
    const execute = () => createDefaultActionExecutor().execute('session.transcript.get', { sessionId: 'source-session' },
        { surface: 'voice', serverId, expectedAccountId: 'alice' });
    expect(await execute()).toMatchObject({ ok: false, errorCode: 'other_sessions_snippets_disabled' });
    expect(homes.requestsFor('/v1/sessions/source-session/messages')).toHaveLength(0);
    getStorage().setState({ sessions: { 'source-session': createSessionFixture({ id: 'source-session', serverId,
        viewer: createSessionViewerFixture({ follow: { follows: true, notificationLevel: 'important', includeInVoice: true } }) }) } });
    expect(await execute()).toMatchObject({ ok: true, result: { items: [{ id: 'committed-answer', text: 'The source answer.' }] } });
});

it('rechecks Voice sharing before publishing a transcript response that was already in flight', async () => {
    const { serverId } = await sourceHome();
    getStorage().setState({ settings: { ...initial.settings, voice: { ...initial.settings.voice,
        privacy: { ...initial.settings.voice.privacy, shareRecentMessages: true } } } });
    const reading = createDeferred<void>();
    const released = createDeferred<void>();
    homes.answer(serverId, '/v1/sessions/source-session/messages', { select: () => {
        reading.resolve();
        return { respondAfter: released.promise, body: { messages: [{ id: 'committed-answer', seq: 7, localId: null,
            createdAt: 1, messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: {
                type: 'text', text: 'The source answer.',
            } } } }], hasMore: false } };
    } });
    const pending = createDefaultActionExecutor().execute('session.transcript.get', { sessionId: 'source-session' },
        { surface: 'voice', serverId, expectedAccountId: 'alice' });
    await reading.promise;
    getStorage().setState(current => ({ settings: { ...current.settings, voice: { ...current.settings.voice,
        privacy: { ...current.settings.voice.privacy, shareRecentMessages: false } } } }));
    released.resolve();
    expect(await pending).toMatchObject({ ok: false, errorCode: 'recent_messages_disabled' });
});

it('retains the quote and separate create identity through an uncertain people-only Discuss and explicit retry', async () => {
    const { serverId, source } = await sourceHome();
    answerDiscussionThreadForTests(homes, serverId, { accountId: 'alice', loseCreate: true, loseFirstRejoin: false });
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' },
        availability: 'available', source, draft: { title: 'Review', question: 'What changes?', reviewers: [] } });
    const retry = controller.getSnapshot().retry;
    expect(new Set(Object.values(retry)).size).toBe(3);
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
    await controller.preview();
    expect(controller.getSnapshot().preview?.sourceText).toBe('The source answer.');
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
    await controller.discuss();
    expect(controller.getSnapshot().result).toMatchObject({ operation: 'discuss', outcome: { kind: 'failed', errorCode: 'outcome_unknown' } });
    expect(controller.updateDraft({ title: 'Changed', question: 'Changed', reviewers: [] })).toBe(false);
    await controller.retry();
    expect(controller.getSnapshot()).toMatchObject({ retry, draft: { title: 'Review', question: 'What changes?' },
        // The committed Discussion message is opened through useOpenDiscussion, not a route href (d6484a119d).
        discussionMessage: { kind: 'discussion', discussion: { discussionId: 'committed-thread' }, messageId: 'committed-root' } });
    const requests = homes.requestsFor('/v1/discussions').filter(row => row.input !== null)
        .map(row => DiscussionCreateRequestV1Schema.parse(row.input));
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    expect(requests[0]).toMatchObject({ creationLocalId: retry.creationLocalId,
        anchor: { kind: 'session', sessionId: 'source-session', messageId: 'committed-answer' },
        firstMessage: { localId: retry.quoteLocalId, mentionedSessionIds: [],
            // The current controller retains both the source quote and the authored question.
            // Their adjacent text parts follow discussionSecondOpinionController.discuss.
            content: { t: 'plain', v: { v: 1, parts: [
                { t: 'text', text: 'The source answer.' }, { t: 'text', text: 'What changes?' },
            ] } } } });
});

it('requires explicit confirmation of a changed preview, then retries the one ordinary question with its retained identity', async () => {
    const { serverId, source, preview } = await sourceHome();
    const reviewers = [{ selection: { kind: 'session' as const, session: { serverId, sessionId: 'reviewer' } } }];
    const oldPreview = DiscussionSecondOpinionPreviewV1Schema.parse({ ...preview, reviewers: [{ ...reviewers[0], sourceAccess: 'read',
        runtimeAccountId: 'alice', audienceAccountIds: ['alice'], missingSourceAccountIds: [], canGrantSource: true,
        disclosure: { ok: true } }] });
    const changedPreview = DiscussionSecondOpinionPreviewV1Schema.parse({ ...oldPreview,
        reviewers: oldPreview.reviewers.map(row => ({ ...row, audienceAccountIds: ['alice', 'bob'] })) });
    let previewReads = 0;
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { select: () => ({ body: {
        ok: true, value: ++previewReads === 1 ? oldPreview : changedPreview,
    } }) });
    const thread = answerDiscussionThreadForTests(homes, serverId, { accountId: 'alice', loseCreate: false, loseFirstRejoin: false, losePost: true });
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { body: {
        discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true,
    } });
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' },
        availability: 'available', source, draft: { title: 'Review', question: 'What changes?', reviewers } });
    const retry = controller.getSnapshot().retry;
    await controller.preview();
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
    await controller.ask();
    expect(controller.getSnapshot().result).toMatchObject({ operation: 'second_opinion', outcome: {
        kind: 'succeeded', value: { status: 'preview_changed', preview: changedPreview },
    } });
    await controller.retry();
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
    await controller.ask();
    expect(controller.getSnapshot().result).toMatchObject({ operation: 'second_opinion', outcome: {
        kind: 'succeeded', value: { status: 'pending', stage: 'ask', errorCode: 'outcome_unknown' },
    } });
    await controller.retry();
    expect(controller.getSnapshot().result).toMatchObject({ operation: 'second_opinion', outcome: {
        kind: 'succeeded', value: { status: 'asked', discussion: { serverId, discussionId: 'committed-thread' } },
    } });
    expect(thread.messages).toHaveLength(2);
    expect(homes.requestsFor('/v1/discussions/committed-thread/messages').filter(row => row.input !== null)
        .map(row => DiscussionPostRequestV1Schema.parse(row.input).localId)).toEqual([retry.questionLocalId, retry.questionLocalId]);
});

it('retries the same Second-opinion ask after the source grant commits without its response', async () => {
    const { serverId, source, preview } = await sourceHome(true);
    const reviewers = [{ selection: { kind: 'session' as const, session: { serverId, sessionId: 'reviewer' } } }];
    const grants = new Map<string, ReturnType<typeof SetSessionAccessGrantRequestV1Schema.parse>>();
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { select: () => ({ body: {
        ok: true, value: DiscussionSecondOpinionPreviewV1Schema.parse({ ...preview,
            sourceAudienceAccountIds: ['alice', ...grants.keys()],
            reviewers: [{ ...reviewers[0], sourceAccess: 'read', runtimeAccountId: 'bob',
                audienceAccountIds: ['alice', 'bob'], missingSourceAccountIds: grants.has('bob') ? [] : ['bob'],
                canGrantSource: true, disclosure: grants.has('bob') ? { ok: true }
                    : { ok: false, reason: 'destination_audience_broader' } }],
        }),
    } }) });
    homes.answer(serverId, 'POST /v2/sessions/access-grants/set', { select: input => {
        const request = SetSessionAccessGrantRequestV1Schema.parse(input);
        if (request.subject.kind !== 'account') throw new Error('Expected the admitted source recipient');
        grants.set(request.subject.accountId, request);
        return { dispatchThenFail: true };
    } });
    const thread = answerDiscussionThreadForTests(homes, serverId, { accountId: 'alice', loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { body: {
        discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true,
    } });
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' },
        availability: 'available', source, draft: { title: 'Review', question: 'What changes?', reviewers } });
    const retry = controller.getSnapshot().retry;
    await controller.preview();
    expect(controller.getSnapshot().preview?.preview.reviewers[0]?.missingSourceAccountIds).toEqual(['bob']);
    await controller.ask();
    expect(controller.getSnapshot().result).toMatchObject({ operation: 'second_opinion', outcome: {
        kind: 'succeeded', value: { status: 'pending', stage: 'grant', errorCode: 'outcome_unknown' },
    } });
    expect([...grants.values()]).toMatchObject([{ sessionId: 'source-session', subject: { kind: 'account', accountId: 'bob' }, accessLevel: 'view' }]);
    expect(thread.stored()).toBeNull();

    await controller.retry();
    expect(controller.getSnapshot()).toMatchObject({ retry, result: { operation: 'second_opinion', outcome: {
        kind: 'succeeded', value: { status: 'asked', discussion: { serverId, discussionId: 'committed-thread' } },
    } } });
    expect(thread.stored()?.discussion.creationLocalId).toBe(retry.creationLocalId);
    expect(thread.messages.map(row => row.localId)).toEqual([retry.quoteLocalId, retry.questionLocalId]);
});

it.each([false, true])('carries selected Workflow placement to multi-reviewer admission and refuses its absence before creation (project=%s)', async withProject => {
    const { serverId, source, preview } = await sourceHome();
    const reviewers = ['a', 'b'].map(sessionId => ({
        selection: { kind: 'session' as const, session: { serverId, sessionId } },
    }));
    const selectedPreview = DiscussionSecondOpinionPreviewV1Schema.parse({ ...preview,
        reviewers: reviewers.map(reviewer => ({ ...reviewer, sourceAccess: 'read', runtimeAccountId: 'alice',
            audienceAccountIds: ['alice'], missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } })) });
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { body: { ok: true, value: selectedPreview } });
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    // Stop at the real Home invitation boundary; the Protocol composition covers Run admission/start.
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', {
        status: 403, body: { error: 'discussion_access_forbidden' },
    });
    const draft: Parameters<typeof createDiscussionSecondOpinionController>[0]['draft'] = {
        title: 'Review', question: 'What changes?', reviewers,
    };
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' }, availability: 'available', source,
        draft });
    await controller.preview();
    expect(controller.getSnapshot().preview?.preview).toEqual(selectedPreview);
    await controller.ask({ project: withProject ? { machineId: 'review-machine', directory: '/selected/review' } : null });
    expect(controller.getSnapshot().result).toMatchObject({ operation: 'second_opinion',
        outcome: withProject ? { kind: 'succeeded', value: { status: 'pending', stage: 'invite', errorCode: 'discussion_access_forbidden' } }
            : { kind: 'failed', errorCode: 'target_unavailable' } });
    expect(homes.requestsFor('/v1/discussions').filter(row => row.input !== null)).toHaveLength(withProject ? 1 : 0);
    if (withProject) {
        await controller.retry();
        expect(controller.getSnapshot().result).toMatchObject({ outcome: { kind: 'succeeded', value: {
            status: 'pending', stage: 'invite', errorCode: 'discussion_access_forbidden',
        } } });
    }
});

it('lets a reviewer who could not join be exchanged, and still makes one Discussion with one question', async () => {
    const { serverId, source, preview } = await sourceHome();
    const session = (sessionId: string) => ({ selection: { kind: 'session' as const, session: { serverId, sessionId } } });
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { select: input => ({ body: { ok: true,
        value: DiscussionSecondOpinionPreviewV1Schema.parse({ ...preview, reviewers: (input as { reviewers: object[] }).reviewers
            .map(reviewer => ({ ...reviewer, sourceAccess: 'read', runtimeAccountId: 'alice', audienceAccountIds: ['alice'],
                missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } })) }) } }) });
    const thread = answerDiscussionThreadForTests(homes, serverId, { accountId: 'alice', loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { select: input =>
        JSON.stringify(input).includes('gone-session') ? { status: 403, body: { error: 'discussion_access_forbidden' } }
            : { body: { discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true } } });
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' },
        availability: 'available', source, draft: { title: 'Review', question: 'What changes?', reviewers: [session('gone-session')] } });
    await controller.preview();
    await controller.ask();
    expect(controller.getSnapshot()).toMatchObject({ stopped: true, submitted: false, discussion: { discussionId: 'committed-thread' },
        result: { outcome: { value: { status: 'pending', stage: 'invite', failure: { errorCode: 'discussion_access_forbidden' } } } } });
    // The people of a Discussion that exists are settled; who answers in it is not.
    const { draft } = controller.getSnapshot();
    expect(controller.updateDraft({ ...draft, participants: [{ kind: 'account', accountId: 'bob' }] })).toBe(false);
    controller.toggleReviewer(session('gone-session').selection, draft.question);
    controller.toggleReviewer(session('reviewer').selection, draft.question);
    expect(controller.getSnapshot()).toMatchObject({ stopped: false, result: null });
    await controller.preview();
    await controller.ask();
    expect(controller.getSnapshot().result).toMatchObject({ outcome: { value: { status: 'asked' } } });
    expect(new Set(homes.requestsFor('/v1/discussions').filter(row => row.input !== null)
        .map(row => DiscussionCreateRequestV1Schema.parse(row.input).creationLocalId)).size).toBe(1);
    expect(thread.messages).toHaveLength(2);
});

it.each(['is answered', 'is cut off', 'is followed by a refusal'] as const)('asks a new reviewer on a colleague\'s computer as soon as it accepted the start, and starts it once (the first answer %s)', async first => {
    const homeId = 'srv_review';
    await loadSyncSingletonForTests();
    const { serverId, source, preview } = await sourceHome(false, homeId);
    const { serverUrl, token } = homes.findByServerUrl('https://review.test')!;
    const connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId: 'alice', credentials: { token: token! },
        request: createSessionReadBatchFetchBoundary(homes.request) });
    onTestFinished(() => connection.dispose());
    const machineId = 'colleagues-computer', installationId = 'colleagues-installation', reviewerSessionId = 'reviewer-session';
    const access = { custodian: { accountId: 'anna', displayName: 'Anna' }, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' } as const;
    const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
    homes.answer(serverId, 'POST /v1/machines/read-batch', { body: { results: [{ machineId, status: 'found', machine: {
        ...createPlainMachineRowFixture({ id: machineId, accountId: 'anna' }), kind: 'persistent', active: true, accessClass: 'restricted',
        installationId, installationPublicKey: encodeBase64(installation.publicKey), revokedAt: null, replacedByMachineId: null,
        dataEncryptionKey: null, runnerContentKeyBinding: null, access } }] } });
    await publishMachineInventoryForTest({ serverId, accountId: 'alice' }, [createHydratedPlainMachineFixture({ id: machineId, accountId: 'anna',
        machine: { activeAt: Date.now(), presenceProtocolVersion: 1, access } })]);
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { select: input => ({ body: { ok: true,
        value: DiscussionSecondOpinionPreviewV1Schema.parse({ ...preview, reviewers: (input as { reviewers: object[] }).reviewers
            .map(reviewer => ({ ...reviewer, sourceAccess: 'read', runtimeAccountId: 'alice', audienceAccountIds: ['alice'],
                missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } })) }) } }) });
    const thread = answerDiscussionThreadForTests(homes, serverId, { accountId: 'alice', loseCreate: false, loseFirstRejoin: false });
    homes.answer(serverId, `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, { body: { status: 'absent' } });
    homes.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
    homes.answer(serverId, `GET /v1/machines/${machineId}/access`, { body: { machineId, custodian: access.custodian, canManage: false, grants: [],
        ownDirectGrant: false, access: { ...access, effectiveAccessClass: 'restricted' }, ownAccessSources: [] } });
    // The Home keeps the place, and binds the Session that is created for it.
    let place: string | null = null;
    let reserved: unknown;
    homes.answer(serverId, 'POST /v1/discussions/committed-thread/participants/invite', { select: input => {
        const { participant } = input as { participant: { participantSlotId: string; launch: unknown } };
        reserved ??= participant.launch;
        return { body: { discussionId: 'committed-thread', ownerAccountId: 'alice', access: 'owner', grants: [], changed: !place, modelParticipant: {
            participant: { kind: 'model', participantSlotId: participant.participantSlotId }, launch: reserved, sessionId: place,
            answerPolicy: 'when_addressed', createdAt: 1 } } };
    } });
    homes.answer(serverId, '/v1/actions/session.spawn_new/execution-authorization', { select: raw => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'scoped-start', binding: {
            accountId: 'alice', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId, machineId, installationId,
            custodianAccountId: 'anna', accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: envelope.requestId, restrictedTarget: true,
            target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        }, installationRecipient: { ...installationRecipientAnswerFixture(installation, installationId), accessClass: 'restricted' } }) };
    } });
    homes.answer(serverId, `POST /v1/access-keys/${reviewerSessionId}/${machineId}`, { body: { success: true } });
    homes.answer(serverId, `POST /v1/sessions/${reviewerSessionId}/machine-secret-grants`, first === 'is followed by a refusal'
        ? { status: 409, body: { ok: false, error: 'grant_invalid' } } : { body: { ok: true, grants: [] } });
    const starts: unknown[] = [];
    homes.answer(serverId, '/v1/actions/session.spawn_new', { select: raw => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
        if (envelope.v !== 1) throw new Error('Expected a start without encryption');
        starts.push(envelope.startValues?.discussionParticipantLaunch);
        place = reviewerSessionId;
        if (first === 'is cut off') return { dispatchThenFail: true };
        // That computer answers when it created the Session. The Session's process starts afterwards.
        return { body: { v: 1, actionId: 'session.spawn_new', requestId: envelope.requestId, execution: { ok: true, result: { type: 'pending',
            retryWithSameCreationKey: true, outcome: 'accepted', sessionId: reviewerSessionId,
            operation: { operationId: 'start-operation', serverId: homeId, machineId } } } } };
    } });
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' }, availability: 'available', source,
        draft: { title: 'Review', question: 'What changes?', reviewers: [] } });
    controller.toggleReviewer({ kind: 'model', launch: { executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/work' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, permissionMode: 'read-only' } }, 'What changes?');
    await controller.preview();
    await controller.ask();
    if (first === 'is followed by a refusal') {
        const refused = { outcome: { value: { status: 'pending', stage: 'invite', errorCode: 'grant_invalid' } } };
        expect(controller.getSnapshot(), JSON.stringify(controller.getSnapshot().result)).toMatchObject({ stopped: true, submitted: false, result: refused });
        // The Session can't start any more. Pressed again, also with another question, it says so again and asks nobody.
        await controller.ask();
        expect(controller.getSnapshot()).toMatchObject({ stopped: true, submitted: false, result: refused });
        expect(controller.updateDraft({ ...controller.getSnapshot().draft, question: 'What else changes?' })).toBe(true);
        await controller.ask();
        expect(controller.getSnapshot()).toMatchObject({ stopped: true, submitted: false, result: refused });
        expect(starts).toEqual([reserved]);
        expect(thread.messages).toHaveLength(1);
        return;
    }
    if (first === 'is cut off') {
        expect(controller.getSnapshot().result).toMatchObject({ outcome: { value: { status: 'pending', stage: 'invite' } } });
        await controller.ask();
    }
    expect(controller.getSnapshot().result, JSON.stringify(controller.getSnapshot().result)).toMatchObject({ outcome: { value: { status: 'asked' } } });
    expect(starts).toEqual([reserved]);
    expect(thread.messages).toHaveLength(2);
    expect(JSON.stringify(thread.messages[1]?.content)).toContain(reviewerSessionId);
});

it('gives a changed new reviewer its own place in the Discussion, and keeps the place of an unchanged one', async () => {
    const { serverId, source } = await sourceHome();
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' },
        availability: 'available', source, draft: { title: 'Review', question: 'What changes?', reviewers: [] } });
    const model = (localId: string) => ({ kind: 'model' as const, launch: { executionTarget: { serverId, machineId: 'review-machine' },
        directory: { kind: 'path' as const, path: '/work' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: `happier.agent.${localId}`, localId } } } });
    controller.toggleReviewer(model('codex'), 'Question');
    controller.toggleReviewer(model('pi'), 'Question');
    const [codex, pi] = controller.getSnapshot().draft.reviewers;
    expect(controller.replaceReviewer(codex!.selection, model('claude'))).toBe(true);
    const [claude, kept] = controller.getSnapshot().draft.reviewers;
    expect(claude).toMatchObject({ selection: model('claude'), participantSlotId: expect.any(String) });
    expect(claude!.participantSlotId).not.toBe(codex!.participantSlotId);
    expect(kept).toEqual(pi);
});

it('removes a configured model by its retained selection and refuses changes during its real preview', async () => {
    const { serverId, source, preview } = await sourceHome();
    const reading = createDeferred<void>();
    const released = createDeferred<void>();
    homes.answer(serverId, 'POST /v1/discussions/second-opinion/preview', { select: () => {
        reading.resolve();
        return { body: { ok: true, value: preview }, respondAfter: released.promise };
    } });
    const controller = createDiscussionSecondOpinionController({ scope: { serverId, accountId: 'alice' },
        availability: 'available', source, draft: { title: 'Review', question: 'What changes?', reviewers: [] } });
    const selection = { kind: 'model' as const, launch: { executionTarget: { serverId, machineId: 'review-machine' },
        directory: { kind: 'path' as const, path: '/work' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } };
    const retry = controller.getSnapshot().retry;
    expect(controller.toggleReviewer(selection, 'Reviewed question')).toBe(true);
    const reviewers = controller.getSnapshot().draft.reviewers;
    expect(reviewers).toMatchObject([{ selection, participantSlotId: expect.any(String) }]);
    const pending = controller.preview();
    await reading.promise;
    expect(controller.toggleReviewer(selection, 'Changed while loading')).toBe(false);
    expect(controller.getSnapshot().draft).toMatchObject({ question: 'Reviewed question', reviewers });
    released.resolve();
    await pending;
    expect(controller.toggleReviewer(selection, 'Reviewed question')).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ retry, draft: { reviewers: [] }, preview: null });
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
});

it('reads the exact committed source row and refuses a mismatched envelope without using a loaded quote', async () => {
    const { serverId, source } = await sourceHome();
    let pageReads = 0;
    homes.answer(serverId, '/v1/sessions/source-session/messages', { select: (_input, request) => {
        pageReads++;
        const query = new URL(request.url).searchParams;
        const selected = query.get('messageId') === 'committed-answer' || query.get('beforeSeq') === '8';
        return { body: { messages: [{ id: selected ? 'committed-answer' : 'later-answer', seq: selected ? 7 : 8,
            localId: null, createdAt: 1, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: selected ? 'The source answer.' : 'Later answer.' } } } }],
            hasMore: !selected, nextBeforeSeq: selected ? null : 8 } };
    } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const input = { intent: 'preview' as const, source, title: 'Review', question: 'What changes?', reviewers: [],
        retry: { creationLocalId: 'creation', quoteLocalId: 'quote', questionLocalId: 'question' } };
    expect(await client.secondOpinion(input)).toMatchObject({ kind: 'succeeded', value: { status: 'preview', sourceText: 'The source answer.' } });
    expect(pageReads).toBe(1);
    homes.answer(serverId, '/v1/sessions/source-session/messages', { body: { messages: [{ id: 'committed-answer', seq: 7,
        localId: null, createdAt: 1, messageRole: 'agent', content: { t: 'encrypted', c: 'unavailable' } }], hasMore: false } });
    expect(await client.secondOpinion(input)).toEqual({ kind: 'failed', errorCode: 'session_transcript_content_unavailable',
        requestId: expect.any(String) });
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
});

it('rechecks source authorization before opening committed content', async () => {
    const { serverId, source } = await sourceHome();
    homes.answer(serverId, '/v2/sessions/source-session', { status: 403, body: { error: 'Forbidden' } });
    homes.answer(serverId, '/v2/sessions/source-session?accessProjectionVersion=1', { status: 403, body: { error: 'Forbidden' } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    expect(await client.secondOpinion({ intent: 'preview', source, title: 'Review', question: 'What changes?', reviewers: [],
        retry: { creationLocalId: 'creation', quoteLocalId: 'quote', questionLocalId: 'question' } })).toMatchObject({ kind: 'failed' });
    expect(homes.requestsFor('/v1/sessions/source-session/messages')).toHaveLength(0);
    expect(homes.requestsFor('/v1/discussions')).toHaveLength(0);
});
