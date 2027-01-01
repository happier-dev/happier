import * as React from 'react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';
import type { DiscussionComposerValue } from '@/components/discussions/DiscussionComposer';
import { serveItemShareRecord } from '@/dev/testkit/harness/itemShareRecordHome';
import { answerDiscussionThreadForTests, createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createExistingSessionDirectoryPreflightResult, createSessionDataKeyFixture, createSessionFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { DiscussionStoredInviteRequestV1Schema, DiscussionStoredParticipantsListResponseV1Schema, DiscussionInviteRequestV1Schema, DiscussionParticipantPolicySetRequestV1Schema, DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { DiscussionMessageV1Schema, DiscussionSummaryV1Schema } from '@happier-dev/protocol/discussions/models';
import { type DiscussionSealedParticipantLaunchV1, createDiscussionParticipantLaunchSaltV1, DiscussionSealedParticipantLaunchV1Schema, DiscussionModelParticipantLaunchV1Schema, DiscussionReservedParticipantLaunchV1Schema, projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { bindDiscussionActionHttpRequestV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { ProfileRecordV1Schema, ProfileRowReadRequestV1Schema, ProfileRowReadResponseV1Schema, PROFILE_RECORD_READ_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { projectSessionSpawnNewActionResultV1, projectSessionSpawnNewRefusalFailureV1, SessionSpawnNewResultV1Schema, type SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { admitSessionSpawnNewActionInputV2, SessionSpawnNewActionInputV2Schema, type SessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { DiscussionCreateRequestV1Schema, DiscussionPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionAccessGrantSetRequestV1Schema } from '@happier-dev/protocol/discussions/access';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { deriveDocCommentDiscussionCreationLocalIdV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';

installAgentInputCommonModuleMocks({ modal: async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module });

// The person accepts the real Action policy's UI confirmation at the presentation boundary.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
// Genuine third-party renderer boundary, shared with the repository lifecycle
// and Workflow-row suites. This data-owner composition never renders Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

// The browser's native draft store; its real owner loads it before a composer opens.
vi.stubGlobal('indexedDB', new IDBFactory());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let spawnServerId = '';
let spawnResultOverride: SessionSpawnNewResultV1 | null = null;
let spawnResponseGate: Promise<void> | null = null;
let onSpawnRequest: (() => void) | null = null;
const spawnRequests: SessionSpawnNewActionInputV2[] = [];
/** The Home binds a reserved model to its Session as that Session is created. */
let boundModelSessionId: string | null = null;
const spawnParseIssues: unknown[] = [];
let stopAnswer: ((request: SocketRpcRequestPayload) => unknown) | null = null;
const stopRequests: SocketRpcRequestPayload[] = [];
let resumeAnswer: ((request: SocketRpcRequestPayload) => unknown) | null = null;
// Directory preflight and ordinary Stop use native RPC.
installDisconnectedServerSocketBoundary(socket => {
    vi.mocked(socket.connect).mockImplementation(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    vi.spyOn(socket, 'timeout').mockReturnValue(socket);
    vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, request: SocketRpcRequestPayload) => {
        if (event !== 'rpc-call') return { v: 1, ok: true, admittedSessionIds: [] };
        if (request.method === `machine-a:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
            return { ok: true, result: createExistingSessionDirectoryPreflightResult(request.params) };
        }
        if (resumeAnswer && (request.method === `machine-a:${RPC_METHODS.SPAWN_HAPPY_SESSION}`
            || request.method === `machine-a:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`)) {
            return { ok: true, result: await resumeAnswer(request) };
        }
        if (stopAnswer && (request.method === `machine-a:${RPC_METHODS.STOP_SESSION}` || request.method.endsWith(':killSession'))) {
            stopRequests.push(request);
            return { ok: true, result: await stopAnswer(request) };
        }
        throw new Error(`Unexpected daemon request: ${request.method}`);
    });
});

/** A start with a Role reads the person's own saved changes to it; Alice has none. */
function answerOwnRoleChanges(serverId: string) {
    const catalog = createPromptLibraryCatalogBoundary();
    for (const [method, path] of [['GET', PROMPT_LIBRARY_ROWS_ROUTE_V1],
        ['GET', `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`], ['POST', `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`]] as const) {
        homes.answer(serverId, `${method} ${path}`, { select: async (_body, request) => {
            const response = await catalog.handle(path, request.init);
            if (!response) throw new Error('Expected the Prompt Library request');
            return { status: response.status, body: await response.json() };
        } });
    }
}

/** Alice's own Machine at her Home, which signs each start and hands it to that Machine. */
async function installOwnMachine(serverId: string) {
    answerOwnRoleChanges(serverId);
    const { machine: row, machineProjection } = await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine-a', installationId: 'installation-a', actionId: 'session.spawn_new', tokenEpoch: 0,
        // A start on Alice's own Machine carries her invocation only when it has something to say there.
        requesterInvocation: 'optional',
        execute: async input => projectSessionSpawnNewActionResultV1(await answerModelSpawn(input)),
        failure: value => {
            const result = SessionSpawnNewResultV1Schema.safeParse(value);
            return result.success && result.data.type === 'error' ? projectSessionSpawnNewRefusalFailureV1(result.data) : null;
        },
    });
    homes.answer(serverId, '/v1/machines', { body: { machines: [row] } });
    const machine = { ...machineProjection, access: row.access };
    getStorage().setState({ machines: { [machine.id]: machine } });
    await publishMachineInventoryForTest({ serverId, accountId: 'alice' }, [machine]);
}

async function answerModelSpawn(input: unknown): Promise<SessionSpawnNewResultV1> {
    const parsed = SessionSpawnNewActionInputV2Schema.safeParse(input);
    if (!parsed.success) {
        spawnParseIssues.push(...parsed.error.issues);
        return { type: 'error', code: 'invalid_input', retryable: false };
    }
    spawnRequests.push(parsed.data);
    onSpawnRequest?.();
    await spawnResponseGate;
    if (spawnResultOverride) return spawnResultOverride;
    const sessionId = parsed.data.creationKey === 'second-mention-slot' ? 'second-owned-model-session' : 'owned-model-session';
    if (parsed.data.creationKey !== 'second-mention-slot') boundModelSessionId = sessionId;
    return SessionSpawnNewResultV1Schema.parse({
        type: 'success', disposition: 'created', sessionId,
        executionTarget: { serverId: spawnServerId, machineId: 'machine-a' },
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
    });
}

const { getStorage } = await import('@/sync/domains/state/storage');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { createDiscussionClient, createDiscussionStoredContentCodec } = await import('./discussionActions');
const { createDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepository');
const { buildExecutableModelParticipantSelectionFromAuthoringDraft, buildExecutableParticipantPickerOption } = await import('@/components/sessions/authoring/executableParticipantPicker');
const { buildNewSessionAuthoringDraftFromTempData } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
const initial = getStorage().getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
beforeEach(async () => { await homes.reset(); spawnRequests.length = 0; spawnParseIssues.length = 0; spawnResultOverride = null; boundModelSessionId = null;
    spawnResponseGate = null; onSpawnRequest = null;
    stopAnswer = null; stopRequests.length = 0; resumeAnswer = null;
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage(); });
afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
    // An HTTP 503 answer marks the Home offline in its supervisors; that must not outlive its test.
    const { resetEndpointSupervisorPoolForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetEndpointSupervisorPoolForTests();
    await resetServerReachabilitySupervisors();
    getStorage().setState(initial, true);
    standardCleanup();
    const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { clearDiscussionRepositoryRegistryForTests } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
    resetSessionDraftRepositoryForTests();
    clearDiscussionRepositoryRegistryForTests();
});

function answerDiscussionRead(serverId: string) {
    const message = DiscussionMessageV1Schema.parse({ id: 'first-message', discussionId: 'discussion-a', localId: 'first-local',
        seq: 1, authorAccountId: 'alice', accountActor: { v: 1, accountId: 'alice', profile: null }, producerV1: null,
        content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Please review.' }] } }, mentionedAccountIds: [], createdAt: 1 });
    const { discussionId: _discussionId, content: _content, mentionedAccountIds: _mentions, ...latestMessage } = message;
    homes.answer(serverId, '/v1/discussions/discussion-a', { body: { discussion: DiscussionSummaryV1Schema.parse({
        id: 'discussion-a', ownerAccountId: 'alice', encryptionMode: 'plain', anchor: null, access: 'owner',
        keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'discussion-create-a',
        titleContent: { t: 'plain', v: { v: 1, title: 'Review' } }, latestMessage,
        messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: ['alice'], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false,
            askAgent: true, sendToSession: true, manageAccess: true, leave: false },
    }) } });
    homes.answer(serverId, '/v1/discussions/discussion-a/messages', { body: {
        messages: [message], hasMoreOlder: false, messageSeq: 1,
    } });
}

it('retains resolved initial Session invitations and the original E2EE key after a lost create response', async () => {
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: createAccountTokenForTests('alice', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const { serverId } = await addSealingAccountHomeForTests(homes, { conversationsEnabled: true, name: 'Encrypted review', serverUrl: 'https://encrypted-review.test',
        serverIdentityId: 'srv_encrypted_review', accountId: 'alice', currentAccount: true, credentials });
    const discussionId = deriveDiscussionIdV1({ createdByAccountId: 'alice', creationLocalId: 'create-selected' })!;
    const transport = answerDiscussionThreadForTests(homes, serverId, { discussionId, accountId: 'alice', mode: 'e2ee', loseCreate: true, loseFirstRejoin: false });
    serveItemShareRecord(homes, serverId, 'discussion');
    let selected = 'chosen-at-submit';
    // Not on another person's computer, so the Home names none to seal a key for.
    homes.answer(serverId, `/v1/sessions/${selected}/machine-secret-grants/lent`, { body: { lent: null, projectSelection: null } });
    homes.answer(serverId, '/v1/discussions/source/participants', { select: () => ({ body: {
        discussionId: 'source', ownerAccountId: 'alice', access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId: selected }, answerPolicy: 'when_addressed', createdAt: 1 }],
    } }) });
    homes.answer(serverId, `/v1/discussions/${discussionId}/data-key/recipients`, { select: () => ({ body: {
        discussionId, ownerAccountId: 'alice', access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: transport.stored()?.discussion.dataEncryptionKey,
        callerDataEncryptionKey: transport.stored()?.discussion.dataEncryptionKey,
        recipients: [{ recipientAccountId: 'bob', contentKey: { status: 'unavailable', reason: 'plain_account' },
            contentPublicKeyFingerprint: null, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
    } }) });
    const scope = { serverId, accountId: 'alice' };
    const repository = createDiscussionRepository({ scope, address: { serverId }, client: createDiscussionClient({ scope, availability: 'available' }) });
    expect(await repository.create({ creationLocalId: 'create-selected', messageLocalId: 'first-selected', title: 'Review',
        content: { v: 1, parts: [{ t: 'text', text: 'Question' }] },
        participants: [{ kind: 'account', accountId: 'bob' }, { kind: 'session', sessionId: { selector: 'discussion', discussionId: 'source' } }],
        draftSubmission: { scope, address: { kind: 'newDiscussion' }, currentness: { address: { kind: 'newDiscussion' }, mutationIds: {} } },
    })).toMatchObject({ kind: 'checking' });
    await vi.waitFor(() => expect(repository.getSnapshot().mutations['create-selected']?.status).toBe('outcome_unknown'));
    selected = 'joined-later';
    const retried = await repository.retry('create-selected');
    const creates = homes.requestsFor('/v1/discussions').filter(request => request.input && typeof request.input === 'object'
        && 'firstMessage' in request.input).map(request => DiscussionCreateRequestV1Schema.parse(request.input));
    expect(creates).toHaveLength(2);
    expect(creates[1].participants).toEqual(creates[0].participants);
    // The Home keeps the first request's key; the retry proves that key and sends no new one.
    expect(creates[0].dataEncryptionKey).toEqual(expect.any(String));
    expect(creates[1].creationEqualityEvidenceV1).toEqual(creates[0].creationEqualityEvidenceV1);
    expect(creates[1]).not.toHaveProperty('dataEncryptionKey');
    expect(creates[1].creationLocalId).toBe('create-selected');
    expect(creates[1].firstMessage.localId).toBe('first-selected');
    expect(homes.requestsFor('/v1/discussions/source/participants')).toHaveLength(1);
    expect(retried).toMatchObject({ kind: 'succeeded' });
});

it('does not resurrect a retired create intent when Session resolution finishes late', async () => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://review.test', accountId: 'alice', currentAccount: true });
    answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    homes.answer(serverId, '/v1/discussions/source/participants', { select: async () => {
        entered.resolve();
        await release.promise;
        return { body: { discussionId: 'source', ownerAccountId: 'alice', access: 'owner', grants: [],
            participants: [{ participant: { kind: 'session', sessionId: 'chosen' }, answerPolicy: 'when_addressed', createdAt: 1 }] } };
    } });
    const scope = { serverId, accountId: 'alice' };
    const repository = createDiscussionRepository({ scope, address: { serverId }, client: createDiscussionClient({ scope, availability: 'available' }) });
    const creating = repository.create({ creationLocalId: 'retired-create', messageLocalId: 'retired-first', title: 'Review',
        content: { v: 1, parts: [{ t: 'text', text: 'Question' }] },
        participants: [{ kind: 'session', sessionId: { selector: 'discussion', discussionId: 'source' } }],
        draftSubmission: { scope, address: { kind: 'newDiscussion' }, currentness: { address: { kind: 'newDiscussion' }, mutationIds: {} } },
    });
    await entered.promise;
    repository.clear();
    const retired = repository.getSnapshot();
    release.resolve();
    expect(await creating).toMatchObject({ kind: 'failed', errorCode: 'discussion_read_denied' });
    expect(repository.getSnapshot()).toBe(retired);
    expect(await repository.retry('retired-create')).toEqual({ kind: 'failed', errorCode: 'discussion_retry_not_found' });
});

it.each(['create', 'reconciliation'] as const)('retains unrelated Home state and create custody after a %s readiness refusal', async phase => {
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: createAccountTokenForTests('alice', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const { serverId } = await addSealingAccountHomeForTests(homes, { conversationsEnabled: true, name: 'Encrypted review', serverUrl: 'https://encrypted-review.test',
        serverIdentityId: 'srv_encrypted_review', accountId: 'alice', currentAccount: true, credentials });
    const unrelatedId = deriveDiscussionIdV1({ createdByAccountId: 'alice', creationLocalId: 'unrelated-create' })!;
    answerDiscussionThreadForTests(homes, serverId, { discussionId: unrelatedId, accountId: 'alice', mode: 'e2ee', loseCreate: false, loseFirstRejoin: false });
    const scope = { serverId, accountId: 'alice' };
    const repository = createDiscussionRepository({ scope, address: { serverId }, client: createDiscussionClient({ scope, availability: 'available' }) });
    const draftSubmission = { scope, address: { kind: 'newDiscussion' as const },
        currentness: { address: { kind: 'newDiscussion' as const }, mutationIds: {} } };
    const input = { creationLocalId: 'unrelated-create', messageLocalId: 'unrelated-first', title: 'Keep this review',
        content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Unrelated retained question' }] }, draftSubmission };
    expect(await repository.create(input)).toMatchObject({ kind: 'succeeded' });
    await repository.refreshDiscussion(unrelatedId);
    const unrelated = repository.getSnapshot().threads[unrelatedId];
    expect(unrelated?.messages).toHaveLength(1);
    homes.answer(serverId, '/v1/sessions/foreign-runtime/machine-secret-grants/lent', { body: { lent: null, projectSelection: null } });
    // Real atomic server admission returns this refusal for an unprepared
    // foreign runtime. Only the native HTTP boundary is substituted here.
    if (phase === 'create') {
        homes.answer(serverId, 'POST /v1/discussions', { status: 409, body: { error: 'discussion_content_unavailable' } });
    } else {
        let dispatched = false;
        homes.answer(serverId, 'GET /v1/discussions', { select: () => dispatched
            ? { status: 409, body: { error: 'discussion_content_unavailable' } }
            : { body: { discussions: [], nextCursor: null } } });
        homes.answer(serverId, 'POST /v1/discussions', { select: () => {
            if (dispatched) return { status: 409, body: { error: 'discussion_content_unavailable' } };
            dispatched = true;
            return { dispatchThenFail: true };
        } });
    }
    const refused = { kind: 'failed', errorCode: 'discussion_content_unavailable', requestId: expect.any(String),
        failureCause: expect.objectContaining({ phase: 'discussion.create', httpStatus: 409 }) };
    const outcome = await repository.create({ ...input, creationLocalId: 'declined-create', messageLocalId: 'declined-first',
        participants: [{ kind: 'session', sessionId: 'foreign-runtime' }] });
    if (phase === 'create') expect(outcome).toEqual(refused);
    else {
        expect(outcome).toEqual({ kind: 'checking' });
        await vi.waitFor(() => expect(repository.getSnapshot().mutations['declined-create']?.status).not.toBe('checking'));
    }
    expect(repository.getSnapshot().threads[unrelatedId]).toBe(unrelated);
    expect(repository.getSnapshot().lists.active.items.map(row => row.id)).toContain(unrelatedId);
    expect(repository.getSnapshot().mutations['declined-create']).toMatchObject({ status: phase === 'create' ? 'failed' : 'outcome_unknown',
        errorCode: phase === 'create' ? 'discussion_content_unavailable' : 'outcome_unknown', draftSubmission });
    expect(await repository.retry('declined-create')).toEqual(refused);
    expect(repository.getSnapshot().threads[unrelatedId]).toBe(unrelated);
});

it('seals an encrypted inviter’s Crew configuration and keeps the original reservation on repeat', async () => {
    const secret = new Uint8Array(32).fill(17);
    const credentials = { token: createAccountTokenForTests('alice', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const { serverId } = await addSealingAccountHomeForTests(homes, { conversationsEnabled: true, name: 'Encrypted Crew',
        serverUrl: 'https://encrypted-crew.test', serverIdentityId: 'srv_encrypted_crew', accountId: 'alice', currentAccount: true, credentials });
    const discussionId = deriveDiscussionIdV1({ createdByAccountId: 'alice', creationLocalId: 'crew-start' })!;
    const thread = answerDiscussionThreadForTests(homes, serverId, { discussionId, accountId: 'alice', mode: 'e2ee', loseCreate: false, loseFirstRejoin: false });
    serveItemShareRecord(homes, serverId, 'discussion');
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    expect(await client.create({ creationLocalId: 'crew-start', messageLocalId: 'crew-first', title: 'Review',
        content: { v: 1, parts: [{ t: 'text', text: 'Question' }] } })).toMatchObject({ kind: 'succeeded' });
    const participant = { kind: 'model', participantSlotId: 'reviewer-slot' } as const;
    const launch = DiscussionReservedParticipantLaunchV1Schema.parse({ kind: 'crew_member', crewId: 'private-crew-id',
        crewRowId: 'private-row-id', display: { name: 'Private Reviewer', agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
    const path = `/v1/discussions/${discussionId}/participants`;
    const base = { discussionId, ownerAccountId: 'alice', access: 'owner', grants: [] };
    let reserved: DiscussionSealedParticipantLaunchV1 | undefined;
    const model = () => ({ participant, launch: reserved, sessionId: null, crewInvitation: true,
        invitedByAccountId: 'alice', answerPolicy: 'when_addressed', createdAt: 1 });
    homes.answer(serverId, path, { select: () => ({ body: { ...base, participants: reserved ? [model()] : [] } }) });
    homes.answer(serverId, `POST ${path}/invite`, { select: body => {
        expect(JSON.stringify(body)).not.toMatch(/private-crew-id|private-row-id|Private Reviewer/);
        const request = DiscussionStoredInviteRequestV1Schema.parse(body);
        if (request.participant.kind !== 'model' || !('kind' in request.participant.launch) || request.participant.launch.kind !== 'sealed') {
            throw new Error('Expected the Home to receive an opaque launch reservation');
        }
        expect(request.participant.launch).toMatchObject({ agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' }, name: { t: 'encrypted' } });
        if (reserved) expect(request.participant.launch.tag).toBe(reserved.tag);
        reserved ??= request.participant.launch;
        return { body: { ...base, modelParticipant: model(), changed: false } };
    } });
    for (const _attempt of [1, 2]) {
        expect(await client.invite({ discussionId, participant: { ...participant, launch } })).toMatchObject({ kind: 'succeeded',
            value: { modelParticipant: { participant, launch } } });
    }
    expect(await client.participants(discussionId)).toMatchObject({ kind: 'succeeded', value: { participants: [{ participant, launch }] } });

    // The guest opens a Discussion key from the Home boundary and sees the
    // shared projection produced by the invitation above.
    const committed = thread.stored()?.discussion;
    const sealed = DiscussionSealedParticipantLaunchV1Schema.parse(reserved);
    if (!committed?.dataEncryptionKey || sealed.name?.t !== 'encrypted') throw new Error('Missing encrypted Discussion');
    const sealedName = sealed.name.c;
    const ownerEncryption = await Encryption.create(secret);
    const guestEncryption = await Encryption.create(new Uint8Array(32).fill(29));
    const key = await ownerEncryption.decryptEncryptionKey(committed.dataEncryptionKey, { serverId, accountId: 'alice', dataKeyPurpose: 'discussion' });
    if (!key) throw new Error('Missing committed Discussion key');
    const guestKey = await guestEncryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'discussion' });
    if (!guestKey) throw new Error('Missing guest Discussion key envelope');
    const { launch: _privateLaunch, ...shared } = model();
    const guestSummary = { ...committed, access: 'edit' as const, dataEncryptionKey: encodeBase64(guestKey) };
    const { createDiscussionActionAdapter } = await import('./discussionActions');
    const guest = createDiscussionActionAdapter({ scope: { serverId, accountId: 'bob' },
        availability: 'available', accountE2eeCustody: 'absent', encryption: guestEncryption,
        request: async readPath => {
            const pathname = new URL(readPath, 'https://encrypted-crew.test').pathname;
            if (pathname === path) return Response.json({ ...base, access: 'edit', participants: [{
                ...shared, display: { agentIdentity: sealed.agentIdentity }, sealedName,
            }] });
            if (pathname === `/v1/discussions/${discussionId}`) return Response.json({ discussion: guestSummary });
            throw new Error(`Unexpected guest route: ${readPath}`);
        },
    });
    const guestRoster = await guest({ actionId: 'discussion.participants.list', input: { discussionId }, context: { surface: 'ui', serverId } });
    expect(guestRoster).toEqual({ ...base, access: 'edit', participants: [{
        ...shared, display: { agentIdentity: sealed.agentIdentity, name: 'Private Reviewer' },
    }] });

    reserved = { ...sealed, launch: 'unopenable-retained-ciphertext' };
    expect(await client.participants(discussionId)).toMatchObject({ kind: 'succeeded', value: { participants: [{
        participant, display: { name: 'Private Reviewer' }, launchUnavailable: true,
    }] } });
});

it('keeps model Home admission at the canonical Action before any reservation HTTP request', async () => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://review.test', accountId: 'alice', currentAccount: true });
    const launch = { executionTarget: { serverId: 'foreign-home', machineId: 'foreign-machine' },
        directory: { kind: 'path' as const, path: '/workspace' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    expect(await client.invite({ discussionId: 'discussion-a', participant: {
        kind: 'model', participantSlotId: 'retained-slot', launch,
    } })).toEqual({ kind: 'failed', errorCode: 'server_target_mismatch', requestId: expect.any(String) });
    expect(await client.inviteExecutableParticipant({ discussionId: 'discussion-a',
        selection: { kind: 'model', launch }, participantSlotId: 'retained-slot',
    })).toEqual({ kind: 'failed', errorCode: 'server_target_mismatch', requestId: expect.any(String) });
    expect(homes.requestsFor('/v1/discussions/discussion-a/participants/invite')).toHaveLength(0);
});

it.each(['first comment', 'reply'] as const)('admits the selected Session before a Doc %s through the real client and Action owner', async entry => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Doc reader', serverUrl: 'https://doc-reader.test', accountId: 'bob', currentAccount: true });
    const thread = answerDiscussionThreadForTests(homes, serverId, { accountId: 'bob', loseCreate: false, loseFirstRejoin: false });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'bob' }, availability: 'available' });
    const passage = { ref: { kind: 'doc' as const, artifactId: 'alice-doc', serverId }, revision: { headerVersion: 1, bodyVersion: 1 },
        range: { start: 0, end: 5 }, quote: 'again' };
    const content = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: 'bob-session' } }] };
    const localId = 'doc-root';
    const created = await client.create({ creationLocalId: deriveDocCommentDiscussionCreationLocalIdV1({ ref: passage.ref, localId }),
        messageLocalId: localId, title: 'Document comments', expectedItemEncryptionMode: 'plain', content: { kind: 'doc_passage_comment', passage,
            content: entry === 'first comment' ? content : { v: 1, parts: [{ t: 'text', text: 'Review' }] } } });
    expect(created).toMatchObject({ kind: 'succeeded' });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    const create = homes.requestsFor('/v1/discussions').map(row => row.input).find(input => !!input && typeof input === 'object' && 'firstMessage' in input);
    const admitted = new Set(DiscussionCreateRequestV1Schema.parse(create).participants?.flatMap(row => row.kind === 'session' ? [row.sessionId] : []));
    if (entry === 'first comment') expect(admitted.has('bob-session')).toBe(true);
    else expect(create).not.toHaveProperty('participants');
    const discussionId = created.value.discussion.id;
    homes.answer(serverId, `/v1/discussions/${discussionId}/participants`, { body: { discussionId, ownerAccountId: 'bob', access: 'owner',
        grants: [],
        participants: [...admitted].map(sessionId => ({ participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', createdAt: 1 })) } });
    homes.answer(serverId, `POST /v1/discussions/${discussionId}/participants/invite`, { select: input => {
        const request = DiscussionInviteRequestV1Schema.parse(input);
        if (request.participant.kind !== 'session') throw new Error('A Session mention must not share the Doc with an Account');
        admitted.add(request.participant.sessionId);
        return { body: { discussionId, ownerAccountId: 'bob', access: 'owner', grants: [], changed: true } };
    } });
    if (entry === 'reply') {
        const posted = await client.post({ discussionId, localId: 'doc-reply', content,
            replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } });
        expect(posted).toMatchObject({ kind: 'succeeded' });
        expect(admitted.has('bob-session')).toBe(true);
        expect(thread.messages.at(-1)?.content).toEqual({ t: 'plain', v: content });
    }
    const proposal = await client.post({ discussionId, localId: 'doc-proposal', content: { kind: 'doc_edit_proposal', proposal: {
        target: passage, baseRevision: passage.revision, before: passage.quote, after: 'again, clearly', reason: 'Clarify' } } });
    expect(proposal).toMatchObject({ kind: 'succeeded', value: { message: { docEditProposalDispositionV1: { state: 'open' } } } });
});

it('retains a Session-addressed draft when its explicit invitation is refused', async () => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://mention-refused.test', accountId: 'alice', currentAccount: true });
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const passage = { ref: { kind: 'doc' as const, artifactId: 'doc', serverId }, revision: { headerVersion: 1, bodyVersion: 1 },
        range: { start: 0, end: 5 }, quote: 'again' };
    const created = await client.create({ messageLocalId: 'root', creationLocalId: deriveDocCommentDiscussionCreationLocalIdV1({ ref: passage.ref, localId: 'root' }),
        title: 'Review', expectedItemEncryptionMode: 'plain', content: { kind: 'doc_passage_comment', passage, content: { v: 1, parts: [{ t: 'text', text: 'Review' }] } } });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    const discussionId = created.value.discussion.id;
    homes.answer(serverId, `/v1/discussions/${discussionId}/participants`, { body: { discussionId, ownerAccountId: 'alice', access: 'owner', grants: [], participants: [] } });
    homes.answer(serverId, `POST /v1/discussions/${discussionId}/participants/invite`, { status: 403, body: { error: 'discussion_subject_ineligible' } });
    expect(await client.post({ discussionId, localId: 'addressed', content: { v: 1, parts: [
        { t: 'mention', participant: { kind: 'session', sessionId: 'uninvitable' } },
    ] } })).toMatchObject({ kind: 'failed', errorCode: 'discussion_subject_ineligible' });
    expect(thread.messages).toHaveLength(1);
});

it('keeps a message that names somebody outside the Discussion, and sends it once the person invites them', async () => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://mention-person.test', accountId: 'alice', currentAccount: true });
    const scope = { serverId, accountId: 'alice' };
    const discussionId = 'discussion-a', invited: string[] = [];
    answerDiscussionRead(serverId);
    homes.answer(serverId, `/v1/discussions/${discussionId}/access/grants`, { body: { discussionId, ownerAccountId: 'alice', access: 'owner', grants: [] } });
    homes.answer(serverId, `PUT /v1/discussions/${discussionId}/access/grants`, { select: input => {
        const { principal, accessLevel } = DiscussionAccessGrantSetRequestV1Schema.parse(input);
        if (principal.kind !== 'account' || accessLevel !== 'edit') throw new Error('Expected the invite sheet access');
        invited.push(principal.accountId);
        return { body: { discussionId, ownerAccountId: 'alice', access: 'owner', grants: [], changed: true } };
    } });
    homes.answer(serverId, `POST /v1/discussions/${discussionId}/messages`, { select: input => {
        const request = DiscussionPostRequestV1Schema.parse(input);
        // The Home knows that Bob reads this through his Team; only Cara is missing.
        if (!invited.includes('cara')) return { status: 400, body: { error: 'discussion_invalid_mention', missingAccountIds: ['cara'] } };
        return { body: { messageSeq: 2, message: DiscussionMessageV1Schema.parse({ id: 'message-2', discussionId, seq: 2, localId: request.localId,
            authorAccountId: 'alice', accountActor: { v: 1, accountId: 'alice', profile: null }, producerV1: null, content: request.content,
            mentionedAccountIds: ['bob', 'cara'], createdAt: 2 }) } };
    } });
    const repository = createDiscussionRepository({ scope, address: { serverId }, client: createDiscussionClient({ scope, availability: 'available' }) });
    const mention = (accountId: string) => ({ t: 'mention' as const, participant: { kind: 'account' as const, accountId } });
    const address = { kind: 'discussion' as const, discussionId };
    await repository.post({ discussionId, localId: 'names-cara', content: { v: 1, parts: [mention('bob'), mention('cara')] },
        mentionedAccountIds: ['bob', 'cara'], draftSubmission: { scope, address, currentness: { address, mutationIds: {} } } });
    expect(invited).toEqual([]);
    expect(repository.getSnapshot().mutations['names-cara']).toMatchObject({ status: 'failed',
        errorCode: 'discussion_invalid_mention', missingAccountIds: ['cara'] });
    expect(await repository.inviteMissingAndRetry('names-cara')).toMatchObject({ kind: 'succeeded', value: { message: { localId: 'names-cara' } } });
    expect(invited).toEqual(['cara']);
    expect(repository.getSnapshot().mutations['names-cara']).toMatchObject({ status: 'observed_success' });
});

it.each([
    { reader: 'the missing Session reader', addedMeanwhile: false },
    { reader: 'nobody whose access was already given meanwhile', addedMeanwhile: true },
])('shares the Discussion with $reader and retries the same addressed message', async ({ addedMeanwhile }) => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://session-reader.test', accountId: 'alice', currentAccount: true });
    const scope = { serverId, accountId: 'alice' };
    const discussionId = 'discussion-a';
    const participant = { kind: 'session' as const, sessionId: 'review-session' };
    const path = `/v1/discussions/${discussionId}`;
    let shared = false;
    answerDiscussionRead(serverId);
    homes.answer(serverId, `${path}/access/grants`, { select: () => ({ body: { discussionId, ownerAccountId: 'alice', access: 'owner',
        grants: shared ? [{ principal: { kind: 'account', accountId: 'cara' }, accessLevel: 'edit',
            createdByAccountId: 'alice', createdAt: 1, display: { name: 'Cara' } }] : [] } }) });
    homes.answer(serverId, `${path}/participants`, { body: { discussionId, ownerAccountId: 'alice', access: 'owner', grants: [],
        participants: [{ participant, answerPolicy: 'when_addressed', createdAt: 1 }] } });
    homes.answer(serverId, `PUT ${path}/access/grants`, { select: input => {
        expect(DiscussionAccessGrantSetRequestV1Schema.parse(input)).toEqual({ principal: { kind: 'account', accountId: 'cara' }, accessLevel: 'view' });
        shared = true;
        return { body: { discussionId, ownerAccountId: 'alice', access: 'owner', grants: [], changed: true } };
    } });
    homes.answer(serverId, `POST ${path}/messages`, { select: input => {
        const request = DiscussionPostRequestV1Schema.parse(input);
        if (!shared) return { status: 403, body: { error: 'discussion_access_forbidden', missingAccountIds: ['cara'] } };
        return { body: { messageSeq: 2, message: DiscussionMessageV1Schema.parse({ id: 'message-2', discussionId, seq: 2, localId: request.localId,
            authorAccountId: 'alice', accountActor: { v: 1, accountId: 'alice', profile: null }, producerV1: null, content: request.content,
            mentionedAccountIds: [], createdAt: 2 }) } };
    } });
    const repository = createDiscussionRepository({ scope, address: { serverId }, client: createDiscussionClient({ scope, availability: 'available' }) });
    const address = { kind: 'discussion' as const, discussionId };
    await repository.post({ discussionId, localId: 'addressed', content: { v: 1, parts: [{ t: 'mention', participant }] },
        mentionedSessionIds: [participant.sessionId], draftSubmission: { scope, address, currentness: { address, mutationIds: {} } } });
    expect(shared).toBe(false);
    expect(repository.getSnapshot().mutations.addressed).toMatchObject({ status: 'failed',
        errorCode: 'discussion_access_forbidden', missingAccountIds: ['cara'] });
    // The person gave Cara "Can edit" by hand after the refusal; the offer must not lower it.
    if (addedMeanwhile) shared = true;
    expect(await repository.inviteMissingAndRetry('addressed')).toMatchObject({ kind: 'succeeded', value: { message: { localId: 'addressed' } } });
    const attempts = homes.requestsFor(`${path}/messages`).filter(request => request.method === 'POST');
    expect(attempts.map(request => request.input)).toEqual([attempts[0]?.input, attempts[0]?.input]);
    expect(homes.requestsFor(`${path}/access/grants`).filter(request => request.method === 'PUT')).toHaveLength(addedMeanwhile ? 0 : 1);
});

it('invites an executable Session choice through the real captured-Home Action and HTTP owner', async () => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://review.test', accountId: 'alice', currentAccount: true });
    const path = '/v1/discussions/discussion-a/participants/invite';
    answerDiscussionRead(serverId);
    homes.answer(serverId, `POST ${path}`, { body: {
        discussionId: 'discussion-a', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true,
    } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const repository = createDiscussionRepository({ scope: { serverId, accountId: 'alice' }, address: { serverId }, client });
    const outcome = await repository.inviteExecutableParticipant({ discussionId: 'discussion-a',
        selection: { kind: 'bot', session: { serverId, sessionId: 'actual-bot-session' } } });
    expect(outcome).toMatchObject({ kind: 'succeeded', value: { discussionId: 'discussion-a' } });
    const requests = homes.requestsFor(path);
    expect(requests).toHaveLength(1);
    expect(DiscussionInviteRequestV1Schema.parse(requests[0]?.input)).toEqual({
        participant: { kind: 'session', sessionId: 'actual-bot-session' },
    });
    expect(repository.getSnapshot().threads['discussion-a']?.summary).toMatchObject({ id: 'discussion-a', title: 'Review' });
    homes.answer(serverId, `POST ${path}`, { dispatchThenFail: true });
    expect(await repository.inviteExecutableParticipant({ discussionId: 'discussion-a',
        selection: { kind: 'session', session: { serverId, sessionId: 'another-session' } },
    })).toEqual({ kind: 'failed', errorCode: 'outcome_unknown', requestId: expect.any(String),
        failureCause: { phase: 'discussion.home_request', errorClass: 'TypeError', errorCode: null, httpStatus: null } });
});

it('changes answer policy through the captured-Home client, real Action executor and repository', async () => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://review.test', accountId: 'alice', currentAccount: true });
    const path = '/v1/discussions/discussion-a/participants/policy';
    answerDiscussionRead(serverId);
    homes.answer(serverId, `PUT ${path}`, { body: {
        discussionId: 'discussion-a', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true,
    } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const repository = createDiscussionRepository({ scope: { serverId, accountId: 'alice' }, address: { serverId }, client });
    expect(await repository.setParticipantPolicy({ discussionId: 'discussion-a',
        participant: { kind: 'session', sessionId: 'agent-session' }, answerPolicy: 'reads_only' }))
        .toMatchObject({ kind: 'succeeded', value: { changed: true } });
    const requests = homes.requestsFor(path);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.serverId).toBe(serverId);
    expect(DiscussionParticipantPolicySetRequestV1Schema.parse(requests[0]?.input)).toEqual({
        participant: { kind: 'session', sessionId: 'agent-session' }, answerPolicy: 'reads_only',
    });
    expect(repository.getSnapshot().threads['discussion-a']?.summary).toMatchObject({ id: 'discussion-a', title: 'Review' });
});

it('reconciles an unknown model reservation with the retained explicit slot before acknowledging a started participant', async () => {
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Review', serverUrl: 'https://review.test', accountId: 'alice', currentAccount: true });
    const path = '/v1/discussions/discussion-a/participants/invite';
    const draft = buildNewSessionAuthoringDraftFromTempData({ prompt: 'Unsent picker draft', directory: '/workspace',
        executionTarget: { kind: 'machine', target: { serverId, machineId: 'unavailable-machine' } },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });
    const beforePreview = homes.requests.length;
    const selection = buildExecutableModelParticipantSelectionFromAuthoringDraft({ draft, permissionMode: 'read-only', configurationUpdatedAtMs: 123 });
    const option = buildExecutableParticipantPickerOption({ selection, label: 'Review Agent', readiness: {
        configured: true, machine: { scope: { serverId, accountId: 'alice' }, selectedMachineId: 'unavailable-machine',
            machine: null, requireExactSpawnReadiness: true, rpcAvailable: false, keyAvailable: false },
        agent: null, selection: null, inventory: { status: 'ready', lastCheckedAt: 1 }, invocation: null, mayRepairAgent: false,
    } });
    expect(option).toMatchObject({ value: selection, readiness: { status: 'unknown' } });
    expect(homes.requests).toHaveLength(beforePreview);
    const launch = selection.launch;
    answerDiscussionRead(serverId);
    const reservation = {
        discussionId: 'discussion-a', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true,
        modelParticipant: { participant: { kind: 'model', participantSlotId: 'retained-slot' }, launch,
            sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 },
    };
    let loseReserveResponse = true;
    homes.answer(serverId, `POST ${path}`, { select: () => {
        if (loseReserveResponse) { loseReserveResponse = false; return { dispatchThenFail: true }; }
        return { body: reservation };
    } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const repository = createDiscussionRepository({ scope: { serverId, accountId: 'alice' }, address: { serverId }, client });
    for (let attempt = 0; attempt < 2; attempt++) {
        const outcome = await repository.inviteExecutableParticipant({ discussionId: 'discussion-a',
            selection: option?.value, participantSlotId: 'retained-slot' });
        expect(outcome).not.toBeNull();
        expect(outcome).not.toMatchObject({ kind: 'succeeded' });
        if (attempt === 0) expect(outcome).toEqual({ kind: 'checking' });
    }
    const requests = homes.requestsFor(path);
    expect(requests).toHaveLength(2);
    expect(requests.map(request => DiscussionInviteRequestV1Schema.parse(request.input)))
        .toEqual(Array.from({ length: 2 }, () => ({ participant: { kind: 'model', participantSlotId: 'retained-slot', launch } })));
});

it.each(['crew', 'crew-no-machine', 'success', 'repeated', 'multiple', 'multiple-passage', 'failed', 'pending', 'unknown', 'approval', 'removed', 'bound', 'edited', 'birth_edited', 'unmounted', 'disabled', 'unavailable', 'retired', 'context', 'superseded', 'retained-launch'] as const)(
    'offers a reserved model slot in the actual composer and starts it only on Send before posting a real Session mention (%s)', async scenario => {
    await loadSyncSingletonForTests();
    const serverUrl = 'https://model-mention.test';
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Model mention', serverUrl, serverIdentityId: 'srv_model_mention', accountId: 'alice', currentAccount: true });
    const token = homes.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Missing fixture Account token');
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: 'srv_model_mention', accountId: 'alice', credentials: { token },
        request: createSessionReadBatchFetchBoundary(homes.request) });
    spawnServerId = serverId;
    const isCrew = scenario === 'crew' || scenario === 'crew-no-machine';
    if (scenario === 'crew-no-machine') answerOwnRoleChanges(serverId);
    else await installOwnMachine(serverId);
    if (scenario === 'crew') {
        const sessionId = 'owned-model-session';
        const sessionPath = `/v2/sessions/${sessionId}`;
        const sessionAnswer = { select: () => boundModelSessionId === sessionId
            ? { body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, serverId, active: true,
                metadata: { path: '/workspace', host: 'model-machine', machineId: 'machine-a', flavor: 'codex' } })) }
            : { status: 404, body: { error: 'Session not found' } } };
        homes.answer(serverId, sessionPath, sessionAnswer);
        homes.answer(serverId, `${sessionPath}?accessProjectionVersion=1`, sessionAnswer);
    }
    if (isCrew) {
        // The Role names no Agent, so the start reads the Account's catalog for its default one.
        homes.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, { body: AcpCatalogRowReadResponseV1Schema.parse({
            status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } }) });
        const crew = CrewArtifactV1Schema.parse({ name: 'Review Crew',
            members: [{ rowId: 'reviewer', as: 'session', roleId: 'assistant', job: 'Review' }] });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
        artifacts.replaceStoredRow({
            id: 'review-crew', ownerAccountId: 'alice', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        for (const route of ['/v1/artifacts/review-crew', '/v1/artifacts/read']) {
            homes.answer(serverId, route, { select: async (_input, { url, init }) => {
                const address = new URL(url);
                const response = await artifacts.handle(address.pathname + address.search, init);
                return response ? { status: response.status, body: await response.json() } : undefined;
            } });
        }
    }
    const scope = { serverId, accountId: 'alice' };
    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    const client = createDiscussionClient({ scope, availability: 'available' });
    const created = await client.create({ creationLocalId: 'mention-discussion', messageLocalId: 'mention-first',
        title: 'Model review', content: { v: 1, parts: [{ t: 'text', text: 'Review' }] } });
    if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
    const discussionId = created.value.discussion.id;
    const path = `/v1/discussions/${discussionId}`;
    const launch = DiscussionReservedParticipantLaunchV1Schema.parse(isCrew ? {
        kind: 'crew_member', crewId: 'review-crew', crewRowId: 'reviewer',
        display: { name: 'Reviewer', modelId: 'gpt-6-luna', agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    } : { executionTarget: { serverId, machineId: 'machine-a' },
        directory: { kind: 'path', path: '/workspace' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: 'gpt-6-luna', updatedAtMs: 1 },
            permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} } });
    const model = { participant: { kind: 'model' as const, participantSlotId: 'saved-mention-slot' }, launch,
        sessionId: null, answerPolicy: 'when_addressed' as const, createdAt: 1 };
    const roster = DiscussionParticipantsListResponseV1Schema.parse({ discussionId, ownerAccountId: 'alice', access: 'owner', grants: [], participants: [model] });
    const secondModel = { ...model, participant: { kind: 'model' as const, participantSlotId: 'second-mention-slot' } };
    const throughPassage = scenario === 'multiple-passage';
    const multiple = scenario === 'multiple' || throughPassage;
    const additionalModels = multiple ? [secondModel] : [];
    let currentPolicy: (typeof roster.participants)[number]['answerPolicy'] = model.answerPolicy;
    let loseInvite = false;
    const currentModel = () => ({ ...model, sessionId: boundModelSessionId, answerPolicy: currentPolicy });
    const retainedModel = () => ({
        participant: model.participant,
        sessionId: boundModelSessionId,
        answerPolicy: currentPolicy,
        createdAt: model.createdAt,
        invitedByAccountId: 'alice',
        display: { agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' }, modelId: 'gpt-6-luna' },
    });
    const currentModels = () => [scenario === 'retained-launch' ? retainedModel() : currentModel(), ...additionalModels.map(reserved => ({
        ...reserved, sessionId: spawnRequests.some(request => request.creationKey === reserved.participant.participantSlotId)
            ? 'second-owned-model-session' : null,
    }))];
    homes.answer(serverId, `${path}/participants`, { select: () => ({ body: { ...roster, participants: currentModels() } }) });
    homes.answer(serverId, `POST ${path}/participants/invite`, { select: input => {
        const request = DiscussionInviteRequestV1Schema.parse(input);
        const reserved = request.participant.kind === 'model' && request.participant.participantSlotId === secondModel.participant.participantSlotId
            ? secondModel : currentModel();
        expect(request).toEqual({ participant: { ...reserved.participant, launch }, answerPolicy: currentPolicy });
        if (loseInvite) { loseInvite = false; return { dispatchThenFail: true }; }
        return { body: { discussionId, ownerAccountId: 'alice', access: 'owner', grants: [], changed: false,
            modelParticipant: reserved } };
    } });
    let repository: ReturnType<typeof createDiscussionRepository>;
    if (throughPassage) {
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error(`Passage Home credentials: ${resolution.kind}`);
        const { scope: passageScope } = resolution;
        const { getDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
        repository = getDiscussionRepository({ scope: passageScope, address: { serverId: passageScope.serverId },
            client: createDiscussionClient({ scope: passageScope, availability: 'available' }) });
    } else {
        repository = createDiscussionRepository({ scope, address: { serverId }, client });
    }
    await repository.refreshDiscussion(discussionId);
    const { DiscussionComposer } = await import('@/components/discussions/DiscussionComposer');
    const { AgentInput } = await import('@/components/sessions/agentInput');
    const { useDiscussionDraft } = await import('@/components/discussions/useDiscussionDraft');
    const { useDiscussionParticipantManagement } = await import('@/components/discussions/useDiscussionParticipantManagement');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { renderScreen, act } = await import('@/dev/testkit');
    let posted: Promise<unknown> | undefined;
    let mentionOutcome: unknown;
    let disabled = false;
    let available = true;
    let currentDiscussionId = discussionId;
    function Harness() {
        const { binding: accountLifetime } = useServerCredentialAccountScopeBinding(serverId);
        const draft = useDiscussionDraft({ scope, address: { kind: 'discussion', discussionId: scenario === 'superseded' ? discussionId : currentDiscussionId } });
        const management = useDiscussionParticipantManagement({ accountLifetime: accountLifetime ?? null, discussionId: currentDiscussionId, repository,
            enabled: true, summary: repository.getSnapshot().threads[currentDiscussionId]?.summary ?? null });
        if (!accountLifetime) return null;
        return React.createElement(DiscussionComposer, { scope, accountLifetime, address: { serverId }, discussionId: currentDiscussionId,
            draftAddress: { kind: 'discussion', discussionId: scenario === 'superseded' ? discussionId : currentDiscussionId },
            roster: management.roster, onRefreshParticipants: management.refresh, ensureParticipantRoster: management.ensureRoster,
            availability: available ? 'available' : 'unavailable', value: { text: draft.text, mentions: draft.mentions }, onChange: draft.setComposer,
            disabled,
            prepareParticipantMentions: async (document: DiscussionComposerValue, isCurrent: () => boolean) => {
                const { prepareDiscussionParticipantMentions } = await vi.importActual<typeof import('@/components/discussions/prepareDiscussionParticipantMentions')>(
                    '@/components/discussions/prepareDiscussionParticipantMentions');
                const result = await prepareDiscussionParticipantMentions({ document, discussionId: currentDiscussionId, repository,
                    inviteExecutable: management.inviteExecutable, isCurrent });
                mentionOutcome = result;
                return result.kind === 'ready' ? result.content : null;
            },
            onSend: content => { posted = repository.post({ discussionId, localId: 'model-question', content }); },
        });
    }
    const throughDetails = ['crew', 'success', 'repeated', 'multiple', 'failed', 'pending', 'unknown', 'approval', 'removed', 'bound'].includes(scenario);
    const { DiscussionDetailsView } = throughDetails
        ? await import('@/components/discussions/DiscussionDetailsView') : { DiscussionDetailsView: null };
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    if (throughDetails) {
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)).toBe(true);
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    }
    const { ArtifactPassageThreadReply } = throughPassage
        ? await import('@/components/artifacts/ArtifactPassageThreadReply') : { ArtifactPassageThreadReply: null };
    const element = () => {
        if (ArtifactPassageThreadReply) return React.createElement(ArtifactPassageThreadReply, {
            serverId, discussionId, resolveAccountLabel: () => null, resolveSessionLabel: () => null, onOpen: () => {},
        });
        return DiscussionDetailsView ? React.createElement(DiscussionDetailsView, {
            target: { kind: 'discussion', address: { serverId }, discussionId }, active: true, standaloneSurface: true,
        }) : React.createElement(Harness);
    };
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const screen = await renderScreen(throughPassage
        ? React.createElement(InjectedAuthProvider, { credentials: connection.credentials, authenticatedDisplay: true, children: element() })
        : element(), throughDetails || throughPassage ? { wrapper: AppPaneProvider } : {});
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    let unmounted = false;
    try {
        const input = () => screen.root.findByType(AgentInput);
        await vi.waitFor(() => expect(screen.root.findAllByType(AgentInput),
            JSON.stringify({ summary: repository.getSnapshot().threads[discussionId]?.summary?.id,
                composers: screen.root.findAllByType(DiscussionComposer).length })).toHaveLength(1));
        const suggestions = await input().props.autocompleteSuggestions('@', new AbortController().signal);
        const selected = suggestions.find((item: { structuredInput?: { ref?: string } }) => item.structuredInput?.ref?.includes('saved-mention-slot'));
        expect(selected, JSON.stringify(suggestions)).toBeDefined();
        expect(selected.label).toContain(isCrew ? 'Reviewer' : 'gpt-6-luna');
        if (scenario === 'retained-launch') expect(selected.disabled).not.toBe(true);
        homes.answer(serverId, `${path}/participants`, { select: () => ({ body: DiscussionParticipantsListResponseV1Schema.parse({ ...roster,
            participants: [...Array.from({ length: 24 }, (_, index) => ({ participant: { kind: 'session', sessionId: `unrelated-session-${index}` },
                answerPolicy: 'when_addressed', createdAt: 1 })), ...currentModels()],
        }) }) });
        const narrowed = await input().props.autocompleteSuggestions(isCrew ? '@Reviewer' : '@gpt-6-luna', new AbortController().signal);
        expect(narrowed).toEqual(expect.arrayContaining([expect.objectContaining({ structuredInput: expect.objectContaining({ ref: selected.structuredInput.ref }) })]));
        expect(narrowed).toHaveLength(multiple ? 2 : 1);
        const second = narrowed.find((item: { structuredInput?: { ref?: string } }) => item.structuredInput?.ref?.includes('second-mention-slot'));
        if (multiple) expect(second).toBeDefined();
        expect(await input().props.autocompleteSuggestions('@file:gpt-6-luna', new AbortController().signal)).toEqual([]);
        expect(await input().props.autocompleteSuggestions('/gpt-6-luna', new AbortController().signal)).toEqual([]);
        expect(spawnRequests).toEqual([]);
        expect(homes.requestsFor(`${path}/participants/invite`)).toEqual([]);
        await act(async () => {
            const extra = multiple ? [second!, selected] : scenario === 'repeated' ? [selected] : [];
            const text = [selected, ...extra].map(mention => mention.text).join(' ');
            let start = 0;
            input().props.onChangeText(text);
            input().props.onStructuredInputMentionsChange([selected, ...extra].map(mention => {
                const end = start + mention.text.length;
                const range = { ...mention.structuredInput, tokenText: mention.text, start, end };
                start = end + 1;
                return range;
            }));
        });
        expect(spawnRequests).toEqual([]);
        expect(input().props.disabled, JSON.stringify(homes.requests.map(request => request.path))).toBe(false);
        if (['edited', 'disabled', 'unavailable', 'retired', 'context', 'superseded'].includes(scenario)) {
            homes.answer(serverId, `${path}/participants`, { select: async () => {
                entered.resolve(); await release.promise; return { body: roster };
            } });
        } else if (scenario === 'removed' || scenario === 'bound') {
            homes.answer(serverId, `${path}/participants`, { body: { ...roster,
                participants: scenario === 'removed' ? [] : [{ ...model, sessionId: 'already-bound-session' }],
            } });
        } else if (scenario === 'failed') {
            spawnResultOverride = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'spawn_failed', retryable: true });
        } else if (scenario === 'pending') {
            spawnResultOverride = SessionSpawnNewResultV1Schema.parse({ type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' });
        } else if (scenario === 'unknown') {
            loseInvite = true;
        } else if (scenario === 'approval') {
            await homes.requireUiApproval(serverId, 'discussion.invite');
        } else if (scenario === 'birth_edited' || scenario === 'unmounted') {
            spawnResponseGate = release.promise;
            onSpawnRequest = () => entered.resolve();
        }
        const { Modal } = await import('@/modal');
        const confirmsBefore = vi.mocked(Modal.confirm).mock.calls.length;
        let sending: Promise<unknown> | undefined;
        await act(async () => { sending = input().props.onSend(); });
        if (['edited', 'birth_edited', 'unmounted', 'disabled', 'unavailable', 'retired', 'context', 'superseded'].includes(scenario)) {
            await entered.promise;
            await act(async () => {
                if (scenario === 'edited' || scenario === 'birth_edited') input().props.onChangeText(`${selected.text} newer question`);
                if (scenario === 'disabled') disabled = true;
                if (scenario === 'unavailable') available = false;
                if (scenario === 'retired') await homes.switchAccount(serverId, 'bob', { currentAccount: true });
                if (scenario === 'context' || scenario === 'superseded') {
                    currentDiscussionId = 'other-discussion';
                    homes.answer(serverId, '/v1/discussions/other-discussion/participants', { body: { ...roster,
                        discussionId: currentDiscussionId, participants: [] } });
                }
            });
            if (scenario === 'unmounted') { await screen.unmount(); unmounted = true; }
            else await screen.update(element());
            if (scenario === 'context' || scenario === 'superseded') {
                if (scenario === 'context') await act(async () => {
                        input().props.onChangeText(selected.text);
                        input().props.onStructuredInputMentionsChange([{ ...selected.structuredInput, tokenText: selected.text, start: 0, end: selected.text.length }]);
                    });
                const before = homes.requestsFor('/v1/discussions/other-discussion/participants').length;
                await act(async () => { await input().props.onSend(); });
                expect(homes.requestsFor('/v1/discussions/other-discussion/participants').length).toBeGreaterThan(before);
                if (scenario === 'superseded') {
                    currentDiscussionId = discussionId;
                    await screen.update(element());
                }
            }
            release.resolve();
        }
        await act(async () => { await sending; });
        // Under Ask, the person's own Send is confirmed in place and then goes on.
        expect(vi.mocked(Modal.confirm).mock.calls.length - confirmsBefore).toBe(scenario === 'approval' ? 1 : 0);
        if (scenario === 'crew-no-machine' || scenario === 'retained-launch') {
            expect(mentionOutcome).toMatchObject({ kind: 'refused', outcome: { kind: 'failed',
                errorCode: scenario === 'retained-launch' ? 'discussion_participant_launch_unavailable' : 'target_unavailable' } });
            expect(input().props.value).toBe(selected.text);
            expect(thread.messages).toHaveLength(1);
            expect(spawnRequests).toEqual([]);
            return;
        }
        if (!multiple && !['success', 'crew', 'repeated', 'bound', 'approval'].includes(scenario)) {
            expect(thread.messages).toHaveLength(1);
            if (scenario !== 'retired' && !unmounted) expect(input().props.value).toBe(scenario === 'edited' || scenario === 'birth_edited' ? `${selected.text} newer question` : selected.text);
            if (throughDetails) {
                const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
                const { t } = await import('@/text');
                const notice = screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'session-discussion-notice');
                expect(notice?.props.title).toBe(t(scenario === 'pending' || scenario === 'unknown' ? 'session.collaboration.discussion.manage.checking'
                        : scenario === 'removed' ? 'session.collaboration.discussion.invalidMention' : 'session.collaboration.discussion.sendFailed'));
            }
            if (scenario === 'failed' || scenario === 'pending' || scenario === 'unknown') {
                expect(spawnRequests).toHaveLength(scenario === 'unknown' ? 0 : 1);
                spawnResultOverride = null;
                currentPolicy = 'watches_and_speaks_up';
                homes.answer(serverId, `${path}/participants`, { select: () => ({ body: { ...roster, participants: [currentModel()] } }) });
                await act(async () => { await input().props.onSend(); });
                await posted;
                await vi.waitFor(() => expect(thread.messages).toHaveLength(2));
                expect(spawnRequests).toHaveLength(scenario === 'unknown' ? 1 : 2);
                if (spawnRequests.length === 2) expect(spawnRequests[1].creationKey).toBe(spawnRequests[0].creationKey);
                expect(homes.requestsFor(`${path}/participants/invite`).map(request => DiscussionInviteRequestV1Schema.parse(request.input)))
                    .toEqual(['when_addressed', 'watches_and_speaks_up'].map(answerPolicy => ({ participant: { ...model.participant, launch }, answerPolicy })));
                expect(thread.messages).toHaveLength(2);
            } else expect(spawnRequests).toHaveLength(scenario === 'birth_edited' || scenario === 'unmounted' ? 1 : 0);
            return;
        }
        await posted;
        await vi.waitFor(() => expect(thread.messages).toHaveLength(2));
        expect(spawnRequests).toHaveLength(scenario === 'bound' ? 0 : multiple ? 2 : 1);
        if (multiple) expect(spawnRequests.map(request => request.creationKey)).toEqual(
            [model.participant.participantSlotId, secondModel.participant.participantSlotId]);
        expect(spawnParseIssues).toEqual([]);
        if (scenario === 'crew') {
            expect(spawnRequests[0]).toMatchObject({ executionTarget: { machineId: 'machine-a' }, directory: { kind: 'managed' } });
            expect(homes.requestsFor(`${path}/participants/invite`).map(request => request.input)).toEqual([
                { participant: { ...model.participant, launch }, answerPolicy: currentPolicy },
            ]);
        }
        for (const request of spawnRequests) expect(request).toMatchObject({
            discussionParticipant: { discussionId, participantSlotId: request.creationKey }, initialTriggers: [],
        });
        for (const request of spawnRequests) expect(request.initialInput).toBeUndefined();
        const mention = (sessionId: string, label = 'gpt-6-luna') => ({ t: 'mention', participant: { kind: 'session', sessionId }, label });
        expect(thread.messages.at(-1)?.content).toEqual({ t: 'plain', v: { v: 1, parts: [
            mention(scenario === 'bound' ? 'already-bound-session' : 'owned-model-session', isCrew ? 'Reviewer' : undefined),
            ...(multiple ? [{ t: 'text', text: ' ' }, mention('second-owned-model-session', 'gpt-6-luna 2')] : []),
            ...(scenario === 'repeated' || multiple ? [{ t: 'text', text: ' ' }, mention('owned-model-session')] : []),
        ] } });
        expect(thread.messages).toHaveLength(2);
    } finally { release.resolve(); if (!unmounted) await screen.unmount(); }
});

it.each(['ask', 'waiting retry', 'starting', 'running', 'colleague', 'colleague waiting', 'refusal', 'waiting refusal',
    'encryption retained retry', 'encryption disabled retry', 'encryption enabled retry', 'encryption disabled while running'] as const)(
    'handles a bound crew Session through the ordinary restart path (%s)', async scenario => {
        await loadSyncSingletonForTests();
        const accountId = scenario.startsWith('colleague') ? 'bob' : 'alice';
        const keepsEncryption = scenario === 'encryption retained retry';
        const retainedSealed = scenario.startsWith('encryption disabled');
        const retainedShared = scenario === 'encryption enabled retry';
        const retainedUnavailable = retainedSealed || retainedShared;
        const running = scenario === 'running' || scenario === 'encryption disabled while running';
        const serverUrl = 'https://crew-restart.test';
        const home = { conversationsEnabled: true, name: 'Crew restart', serverUrl,
            serverIdentityId: 'srv_crew_restart', accountId, currentAccount: true };
        const secret = keepsEncryption ? new Uint8Array(32).fill(17) : null;
        const sealedCredentials = secret ? { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url') } : null;
        const serverId = sealedCredentials ? (await addSealingAccountHomeForTests(homes, { ...home, credentials: sealedCredentials })).serverId
            : await homes.addHome(home);
        const token = homes.findByServerUrl(serverUrl)?.token;
        if (!token) throw new Error('Missing fixture Account token');
        connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: 'srv_crew_restart', accountId,
            credentials: sealedCredentials ?? { token }, request: createSessionReadBatchFetchBoundary(homes.request) });
        spawnServerId = serverId;
        if (accountId === 'alice') await installOwnMachine(serverId);

        const scope = { serverId, accountId };
        const thread = answerDiscussionThreadForTests(homes, serverId, { accountId, mode: keepsEncryption ? 'e2ee' : 'plain',
            loseCreate: false, loseFirstRejoin: false });
        if (keepsEncryption) serveItemShareRecord(homes, serverId, 'discussion');
        const client = createDiscussionClient({ scope, availability: 'available' });
        const repository = createDiscussionRepository({ scope, address: { serverId }, client });
        const created = await client.create({ creationLocalId: 'crew-thread', messageLocalId: 'crew-root',
            title: 'Review', content: { v: 1, parts: [{ t: 'text', text: 'Review' }] } });
        if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
        const discussionId = created.value.discussion.id;
        const path = `/v1/discussions/${discussionId}`;
        const sessionId = 'owned-model-session';
        // The Home has committed and bound the Session. Only a terminal launch
        // settles the failed turn, which is absent while the original runner starts.
        const firstStartFailed = scenario !== 'starting' && !running;
        const launch = DiscussionReservedParticipantLaunchV1Schema.parse({
            kind: 'crew_member', crewId: 'review-crew', crewRowId: 'reviewer', display: { name: 'Reviewer', agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        });
        const slot = { participant: { kind: 'model' as const, participantSlotId: 'reviewer-slot' }, sessionId,
            answerPolicy: 'when_addressed', createdAt: 1 };
        const agentIdentity = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const sharedSlot = { ...slot, crewInvitation: true as const, invitedByAccountId: 'alice' };
        const visibleSlot = { ...sharedSlot, display: { name: 'Reviewer', agentIdentity } };
        const rosterHeader = { discussionId, ownerAccountId: 'alice', access: accountId === 'alice' ? 'owner' : 'edit', grants: [] };
        let keptLaunch: DiscussionSealedParticipantLaunchV1 | undefined;
        if (keepsEncryption) {
            homes.answer(serverId, `${path}/participants`, { body: { ...rosterHeader, participants: [] } });
            homes.answer(serverId, `POST ${path}/participants/invite`, { select: input => {
                const request = DiscussionStoredInviteRequestV1Schema.parse(input);
                if (request.participant.kind !== 'model') throw new Error('Expected the Crew invite');
                keptLaunch = DiscussionSealedParticipantLaunchV1Schema.parse(request.participant.launch);
                return { body: { ...rosterHeader, modelParticipant: { ...sharedSlot, sessionId: null, launch: keptLaunch }, changed: true } };
            } });
            expect(await client.invite({ discussionId, participant: { ...slot.participant, launch } })).toMatchObject({ kind: 'succeeded' });
        }
        const storedRoster = DiscussionStoredParticipantsListResponseV1Schema.parse({
            ...rosterHeader,
            participants: [keptLaunch ? { ...sharedSlot, launch: keptLaunch }
                : retainedSealed ? { ...sharedSlot, launch: { kind: 'sealed', crewInvitation: true, agentIdentity,
                name: { t: 'plain', v: 'Reviewer' }, launch: 'retained-launch-ciphertext', tag: createDiscussionParticipantLaunchSaltV1() } }
                : retainedShared || accountId === 'bob' ? visibleSlot : { ...slot, launch }],
        });
        homes.answer(serverId, `${path}/participants`, { body: storedRoster });
        const roster = await client.participants(discussionId);
        if (roster.kind !== 'succeeded') throw new Error(JSON.stringify(roster));
        if (retainedUnavailable) expect(roster.value.participants).toMatchObject([{ ...visibleSlot, launchUnavailable: true }]);
        if (keepsEncryption) expect(roster.value.participants).toMatchObject([{ ...slot, launch }]);
        let active = running;
        let archivedAt = firstStartFailed ? 2 : null;
        const sessionPath = `/v2/sessions/${sessionId}`;
        const ownerEncryption = secret ? await Encryption.create(secret) : null;
        const metadata = { path: '/workspace', host: 'model-machine', machineId: 'machine-a', flavor: 'codex' };
        const sessionKey = createSessionDataKeyFixture();
        await ownerEncryption?.initializeSessions(new Map([[sessionId, sessionKey]]));
        await ownerEncryption?.initializeMachines(new Map([['machine-a', null]]));
        const sessionCipher = ownerEncryption?.getSessionEncryption(sessionId);
        const machineCipher = ownerEncryption?.getMachineEncryption('machine-a');
        if (keepsEncryption && (!sessionCipher || !machineCipher)) throw new Error('Missing restart fixture ciphers');
        const encryptedSession = ownerEncryption && sessionCipher ? {
            encryptionMode: 'e2ee' as const, metadataLayoutVersion: 0 as const, agentState: null,
            metadata: await sessionCipher.encryptMetadata(metadata),
            dataEncryptionKey: encodeBase64(await ownerEncryption.encryptEncryptionKey(sessionKey, { suite: 'legacy', purpose: 'session' })),
        } : null;
        const sessionAnswer = { select: () => {
            const plain = createPlainSessionByIdResponseFixture(createSessionFixture({
                id: sessionId, serverId, active, archivedAt,
                metadata,
                ...(scenario !== 'starting' ? { latestTurnStatus: 'failed', lastRuntimeIssue: {
                    v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                    code: 'agent_session_error', occurredAt: 2,
                    failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error', providerErrorCode: 1 },
                } } : {}),
            }));
            const { ownerMetadata: _ownerMetadata, ...legacyLayout } = plain.session;
            return { body: encryptedSession ? { session: { ...legacyLayout, ...encryptedSession } } : plain };
        } };
        homes.answer(serverId, sessionPath, sessionAnswer);
        homes.answer(serverId, `${sessionPath}?accessProjectionVersion=1`, sessionAnswer);
        homes.answer(serverId, `POST ${sessionPath}/unarchive`, { select: () => {
            archivedAt = null;
            return { body: { archivedAt } };
        } });
        const refuse = scenario === 'refusal' || scenario === 'waiting refusal';
        const resume = vi.fn(() => {
            if (refuse) return { type: 'error', errorCode: 'agent_cli_not_ready', errorMessage: 'Agent runtime unavailable' };
            active = true;
            return { type: 'success', sessionId };
        });
        resumeAnswer = machineCipher ? async request => {
            const rpcContent = { mode: 'e2ee' as const, cipher: machineCipher };
            const call = await socketRpcCodec.decodeRequestParams(rpcContent, request.params, request.method);
            expect(call.params).toMatchObject({ type: 'resume-session', sessionId, sessionEncryptionMode: 'e2ee' });
            return socketRpcCodec.encodeResponse(rpcContent, resume(), call.callId);
        } : resume;
        const content = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId }, label: 'Reviewer' }] };
        const localId = 'crew-ask';
        const waiting = scenario === 'waiting retry' || scenario === 'waiting refusal' || scenario === 'colleague waiting'
            || keepsEncryption || scenario.endsWith(' retry') && retainedUnavailable;
        if (waiting) {
            const discussionEnvelope = thread.stored()?.discussion.dataEncryptionKey;
            const dataKey = ownerEncryption && discussionEnvelope
                ? await ownerEncryption.decryptEncryptionKey(discussionEnvelope, { ...scope, dataKeyPurpose: 'discussion' }) : null;
            const messageContent = dataKey && discussionEnvelope
                ? await createDiscussionStoredContentCodec({ mode: 'e2ee', dataKey, dataEncryptionKey: discussionEnvelope }).seal(content)
                : { t: 'plain', v: content };
            if (keepsEncryption && messageContent?.t !== 'encrypted') throw new Error('Missing encrypted held message');
            thread.messages.push(DiscussionMessageV1Schema.parse({ ...thread.messages[0], id: 'waiting-ask', seq: 2, localId, authorAccountId: accountId,
                content: messageContent, participantDeliveryV1: [{ participantSessionId: sessionId, disposition: 'held', code: 'session_input_target_unavailable' }] }));
            await repository.refreshDiscussion(discussionId);
            const message = repository.getSnapshot().threads[discussionId]?.messages.find(row => row.id === 'waiting-ask');
            expect(message?.participantDeliveryV1).toMatchObject([{ disposition: 'held' }]);
            if (!message) throw new Error('Missing waiting ask');
            expect(repository.canRetryDelivery(message, roster.value)).toBe(accountId === 'alice');
            if (scenario === 'colleague waiting') return;
        }

        if (running) {
            getStorage().getState().applySessions([createSessionFixture({ id: sessionId, serverId, active: true })]);
        }
        const readCount = () => homes.requestsFor(sessionPath).length + homes.requestsFor(`${sessionPath}?accessProjectionVersion=1`).length;
        const readsBeforeAsk = readCount();
        const address = { kind: 'discussion' as const, discussionId };
        const outcome = waiting ? await repository.retryDelivery(discussionId, 'waiting-ask')
            : await repository.post({ discussionId, localId, content,
                draftSubmission: { scope, address, currentness: { address, mutationIds: {} } } });
        expect(resume, JSON.stringify(outcome)).toHaveBeenCalledTimes(firstStartFailed && accountId === 'alice' && !retainedUnavailable ? 1 : 0);
        if (keepsEncryption) {
            expect(homes.requestsFor(`${sessionPath}/unarchive`)).toHaveLength(1);
            expect(spawnRequests).toEqual([]);
        }
        if (retainedUnavailable && !running) {
            expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'discussion_participant_launch_unavailable' });
            expect(thread.messages).toHaveLength(2);
        } else if (refuse) {
            expect(outcome).toMatchObject({ kind: 'failed', errorCode: 'agent_cli_not_ready' });
            expect(homes.requestsFor(`${path}/messages`).filter(request => request.input)).toEqual([]);
            expect(thread.messages).toHaveLength(waiting ? 2 : 1);
            if (waiting) expect(repository.getSnapshot().threads[discussionId]?.messages.at(-1)?.localId).toBe(localId);
        } else {
            expect(outcome).toMatchObject({ kind: 'succeeded', value: { message: { localId } } });
            expect(thread.messages.filter(message => message.localId === localId)).toHaveLength(1);
            if (waiting) expect(thread.messages.at(-1)?.id).toBe('waiting-ask');
        }
        if (running || accountId === 'bob') expect(readCount() - readsBeforeAsk).toBe(0);
    });

it.each(['stopped', 'already_stopped', 'active', 'unknown', 'not_found', 'unreadable', 'requested', 'ambiguous', 'detached', 'archive_conflict', 'archive_unavailable', 'account_retired'] as const)(
    'uses ordinary Stop confirmation for participant removal (%s)', async confirmation => {
    await loadSyncSingletonForTests();
    const serverUrl = 'https://model-removal.test';
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Model removal', serverUrl, serverIdentityId: 'srv_model_removal', accountId: 'alice', currentAccount: true });
    const token = homes.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Missing fixture Account token');
    connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', credentials: { token }, request: createSessionReadBatchFetchBoundary(homes.request) });
    await installOwnMachine(serverId);
    const sessionId = 'owned-model-session';
    const session = createSessionFixture({ id: sessionId, serverId, active: true,
        metadata: { path: '/workspace', host: 'model-machine', machineId: 'machine-a' } });
    getStorage().setState({ sessions: { [sessionId]: session } });
    const effects: string[] = [];
    let stopped = false;
    let archivedAt: number | null = null;
    let freshInactiveReads = 0;
    const sessionAnswer = { select: () => {
        if (stopped) freshInactiveReads++;
        if (stopped && confirmation === 'not_found') return { status: 404, body: { error: 'Session not found' } };
        if (stopped && confirmation === 'unreadable') return { status: 403, body: { error: 'Forbidden' } };
        const body = createPlainSessionByIdResponseFixture({ ...session, active: !stopped || confirmation === 'active' });
        return { body: { session: { ...body.session, archivedAt,
            ...(stopped && confirmation === 'unknown' ? { active: undefined } : {}) } } };
    } };
    homes.answer(serverId, `/v2/sessions/${sessionId}`, sessionAnswer);
    homes.answer(serverId, `/v2/sessions/${sessionId}?accessProjectionVersion=1`, sessionAnswer);
    // Stop first persists the explicit-Stop hold through the owner metadata tuple (Home HTTP persistence boundary).
    homes.answer(serverId, `PATCH /v2/sessions/${sessionId}`, { select: input => {
        const patch = input as { sharedMetadata: { expectedVersion: number }; agentState: { expectedVersion: number } };
        return { body: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: patch.sharedMetadata.expectedVersion + 1 },
            agentState: { version: patch.agentState.expectedVersion + 1 } } };
    } });
    stopAnswer = async request => {
        if (request.method === `${sessionId}:killSession`) {
            effects.push('runner-stop');
            return { status: 'not_found' };
        }
        expect(request.method).toBe(`machine-a:${RPC_METHODS.STOP_SESSION}`);
        expect(request.params).toEqual({ sessionId, stopIntent: 'explicit_stop' });
        stopped = true;
        effects.push('stop');
        if (confirmation === 'account_retired') {
            await homes.switchAccount(serverId, 'bob', { currentAccount: true });
            return { status: 'stopped' };
        }
        if (confirmation === 'ambiguous') throw Object.assign(new Error('Stop acknowledgement lost'), { rpcErrorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
        if (confirmation === 'requested') return { status: 'requested' };
        return { status: confirmation === 'stopped' || confirmation.startsWith('archive_') ? 'stopped' : 'not_found' };
    };
    const removal = { discussionId: 'discussion-a', participant: confirmation === 'detached'
        ? { kind: 'session' as const, sessionId } : { kind: 'model' as const, participantSlotId: 'retained-slot' } };
    const { path, method } = bindDiscussionActionHttpRequestV1('discussion.participant.remove', removal);
    answerDiscussionRead(serverId);
    homes.answer(serverId, `${method} ${path}`, { select: input => {
        expect(input).toEqual({ participant: removal.participant });
        effects.push('remove');
        return { body: { discussionId: 'discussion-a', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true,
            ...(confirmation === 'detached' ? {} : { ownedSession: { discussionId: 'discussion-a', participantSlotId: 'retained-slot', sessionId } }) } };
    } });
    homes.answer(serverId, `POST /v2/sessions/${sessionId}/archive`, { select: () => {
        effects.push('archive');
        if (confirmation === 'archive_conflict') return { status: 409, body: { error: 'session_active' } };
        if (confirmation === 'archive_unavailable') return { status: 503, body: { error: 'service_unavailable' } };
        archivedAt = 123;
        return { body: { archivedAt } };
    } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const repository = createDiscussionRepository({ scope: { serverId, accountId: 'alice' }, address: { serverId }, client });
    const outcome = await repository.removeParticipant(removal);
    expect(outcome, JSON.stringify({ outcome, effects })).toMatchObject({ kind: 'succeeded', value: { changed: true } });
    if (confirmation === 'account_retired') {
        expect(outcome).toMatchObject({ value: {
            sessionCleanupFailure: { step: 'stop', failure: { ok: false, errorCode: expect.any(String) } },
        } });
        expect(effects).toEqual(['remove', 'stop']);
        expect(homes.requestsFor(`/v2/sessions/${sessionId}/archive`)).toEqual([]);
        expect(archivedAt).toBeNull();
        return;
    }
    if (confirmation === 'detached') {
        expect(outcome).not.toHaveProperty('value.sessionCleanupFailure');
        expect(effects).toEqual(['remove']);
        expect(stopRequests).toEqual([]);
        expect(homes.requestsFor(`/v2/sessions/${sessionId}/archive`)).toEqual([]);
        expect(archivedAt).toBeNull();
        return;
    }
    expect(stopRequests[0], JSON.stringify({ outcome, effects })).toMatchObject({ method: `machine-a:${RPC_METHODS.STOP_SESSION}` });
    if (confirmation === 'archive_conflict' || confirmation === 'archive_unavailable') {
        const code = confirmation === 'archive_conflict' ? 'session_active' : 'service_unavailable';
        expect(outcome).toMatchObject({ value: {
            sessionCleanupFailure: { step: 'archive', failure: { ok: false, errorCode: code } },
        } });
        expect(effects).toEqual(['remove', 'stop', 'archive']);
        expect(archivedAt).toBeNull();
        const { executeSessionLifecycleAction } = await import('@/components/sessions/actions/sessionActionExecution');
        expect(await executeSessionLifecycleAction('session.archive', sessionId, { serverId }))
            .toMatchObject({ success: false, code, message: expect.any(String) });
        expect(archivedAt).toBeNull();
        return;
    }
    if (confirmation !== 'stopped' && confirmation !== 'already_stopped') {
        expect(outcome).toMatchObject({ value: {
            sessionCleanupFailure: { step: 'stop', failure: { ok: false, errorCode: expect.any(String) } },
        } });
        expect(homes.requestsFor(`/v2/sessions/${sessionId}/archive`)).toEqual([]);
        expect(archivedAt).toBeNull();
        expect(getStorage().getState().sessions[sessionId]?.archivedAt).not.toBe(123);
        return;
    }
    expect(outcome).not.toHaveProperty('value.sessionCleanupFailure');
    expect(effects).toEqual(['remove', 'stop', 'archive']);
    if (confirmation === 'already_stopped') expect(freshInactiveReads).toBeGreaterThan(0);
    expect(stopRequests).toHaveLength(1);
    expect(homes.requestsFor(`/v2/sessions/${sessionId}/archive`).map(request => request.serverId)).toEqual([serverId]);
    expect(getStorage().getState().sessions[sessionId]?.archivedAt).toBe(123);
    expect(archivedAt).toBe(123);
    if (confirmation === 'already_stopped') {
        expect(await repository.removeParticipant(removal)).toMatchObject({ kind: 'succeeded' });
        expect(effects).toEqual(['remove', 'stop', 'archive', 'remove', 'stop', 'archive']);
        expect(homes.requestsFor(path).map(request => request.input)).toEqual([
            { participant: removal.participant }, { participant: removal.participant },
        ]);
    }
});

it.each([{ enriched: false, failure: false, pending: false }, { enriched: true, failure: false, pending: false },
    { enriched: false, failure: true, pending: false }, { enriched: false, failure: false, pending: true }])(
    'sends the selected model launch through the daemon boundary and participant projection (Profile/Role: $enriched, startup failure: $failure, pending: $pending)', async ({ enriched, failure, pending }) => {
    await loadSyncSingletonForTests();
    const serverUrl = 'https://model-transport.test';
    const serverId = await homes.addHome({ conversationsEnabled: true, name: 'Model transport', serverUrl, serverIdentityId: 'srv_model_transport', accountId: 'alice', currentAccount: true });
    const token = homes.findByServerUrl(serverUrl)?.token;
    if (!token) throw new Error('Missing fixture Account token');
    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: 'srv_model_transport', accountId: 'alice', credentials: { token },
        request: createSessionReadBatchFetchBoundary(homes.request) });
    spawnServerId = serverId;
    await installOwnMachine(serverId);
    if (enriched) {
        const record = ProfileRecordV1Schema.parse({ v: 1, id: 'review-profile', enabled: true,
            definition: { kind: 'inline', profile: { v: 3, id: 'review-profile', name: 'Review', createdAt: 1, updatedAt: 1 } },
            promptStack: [], secretBindings: {} });
        const transferControl = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1, content: { t: 'plain', v: {
            v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [],
        } } });
        homes.answer(serverId, PROFILE_REFERENCE_GUARD_ROUTE_V1, { body: { status: 'ready', revision: 1 } });
        homes.answer(serverId, PROFILE_TRANSFER_ROUTE_V1, { body: transferControl });
        homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { select: input => {
            const row = ProfileRowReadResponseV1Schema.parse({ status: 'present', revision: 1, content: { t: 'plain', v: record } });
            return { body: ProfileRowReadRequestV1Schema.parse(input).includeTransferControl ? { row, transferControl } : row };
        } });
    }
    const launch = DiscussionModelParticipantLaunchV1Schema.parse({ executionTarget: { serverId, machineId: 'machine-a' },
        directory: { kind: 'path' as const, path: '/workspace' },
        agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        permissionMode: 'read-only' as const, configuration: { mode: { value: null, updatedAtMs: 1 },
            model: { value: 'selected-model', updatedAtMs: 1 }, permissionIntent: { value: 'read-only' as const, updatedAtMs: 1 }, options: {} },
        connectedServices: { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
            source: 'connected' as const, selection: 'profile' as const, profileId: 'selected-login',
        } } },
        ...(enriched ? { profileId: 'review-profile', roleId: 'assistant' } : {}),
    });
    answerDiscussionRead(serverId);
    homes.answer(serverId, 'POST /v1/discussions/discussion-a/participants/invite', { body: {
        discussionId: 'discussion-a', ownerAccountId: 'alice', access: 'owner', grants: [], changed: true,
        modelParticipant: { participant: { kind: 'model', participantSlotId: 'retained-slot' }, launch,
            sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 },
    } });
    const client = createDiscussionClient({ scope: { serverId, accountId: 'alice' }, availability: 'available' });
    const startFailure = SessionSpawnNewResultV1Schema.parse({ type: 'error', code: 'target_unavailable', retryable: false });
    if (failure) spawnResultOverride = startFailure;
    if (pending) spawnResultOverride = { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
    const invitation = { discussionId: 'discussion-a', selection: { kind: 'model' as const, launch }, participantSlotId: 'retained-slot' };
    let outcome: Awaited<ReturnType<typeof client.inviteExecutableParticipant>> | undefined;
    if (failure || pending) {
        const { act, renderHook } = await import('@/dev/testkit/hooks/renderHook');
        const { useDiscussionParticipantManagement } = await import('@/components/discussions/useDiscussionParticipantManagement');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const repository = createDiscussionRepository({ scope: { serverId, accountId: 'alice' }, address: { serverId }, client });
        await repository.refreshDiscussion('discussion-a');
        homes.answer(serverId, '/v1/discussions/discussion-a/participants', { body: DiscussionParticipantsListResponseV1Schema.parse({
            discussionId: 'discussion-a', ownerAccountId: 'alice', access: 'owner', grants: [], participants: [{
                participant: { kind: 'model', participantSlotId: 'retained-slot' }, launch, sessionId: null,
                answerPolicy: 'when_addressed', createdAt: 1,
            }],
        }) });
        const hook = await renderHook(() => {
            const { binding: accountLifetime } = useServerCredentialAccountScopeBinding(serverId);
            return useDiscussionParticipantManagement({ accountLifetime,
                discussionId: 'discussion-a', repository, enabled: true, summary: repository.getSnapshot().threads['discussion-a']?.summary ?? null });
        });
        // The list is read when a person opens it.
        await vi.waitFor(async () => {
            await act(async () => { await hook.getCurrent().ensureRoster(); });
            expect(hook.getCurrent().roster?.participants).toHaveLength(1);
        });
        expect(hook.getCurrent().modelParticipants).toMatchObject([{ birth: { kind: 'unknown' }, canRetry: true }]);
        await act(async () => { outcome = await hook.getCurrent().inviteExecutable(invitation.selection, { participantSlotId: invitation.participantSlotId }); });
        expect(hook.getCurrent().modelParticipants).toMatchObject([{ birth: failure
            ? { kind: 'failed', errorCode: 'target_unavailable', sessionStart: startFailure }
            : { kind: 'unknown', reason: 'pending' }, canRetry: !failure }]);
        if (failure) {
            await act(async () => { await hook.getCurrent().retry(); });
            expect(spawnRequests).toHaveLength(1);
        }
        await hook.unmount();
    } else outcome = await client.inviteExecutableParticipant(invitation);
    expect(outcome, JSON.stringify({ outcome, spawnParseIssues })).toMatchObject(failure ? {
        kind: 'failed', errorCode: 'target_unavailable', sessionStart: startFailure,
    } : pending ? { kind: 'checking', value: { sessionStart: spawnResultOverride } } : { kind: 'succeeded', value: {
        modelParticipant: { sessionId: 'owned-model-session' }, sessionStart: { type: 'success', sessionId: 'owned-model-session' },
    } });
    expect(spawnParseIssues).toEqual([]);
    expect(spawnRequests).toHaveLength(1);
    const outgoing = SessionSpawnNewActionInputV2Schema.parse(spawnRequests[0]);
    expect(projectDiscussionModelParticipantLaunchV1(admitSessionSpawnNewActionInputV2(outgoing)))
        // The Machine knows its Home by the Home's own identity, not by this App's address for it.
        .toEqual({ ...launch, executionTarget: { serverId: 'srv_model_transport', machineId: 'machine-a' } });
    expect(outgoing).toMatchObject({ creationKey: 'retained-slot',
        discussionParticipant: { discussionId: 'discussion-a', participantSlotId: 'retained-slot' }, initialTriggers: [] });
    expect(outgoing).not.toHaveProperty('initialInput');
    // Only the chosen Preset is opened, not the whole list.
    if (enriched) expect(homes.requestsFor(PROFILE_RECORD_READ_ROUTE_V1).length).toBeGreaterThan(0);
});
