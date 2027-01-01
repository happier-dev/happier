import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import type { ArtifactAccessRecipientCensusResponseV1, ArtifactRecipientKeyEnvelopeCommitInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { ArtifactBlobStoredContentV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DiscussionCreateRequestV1Schema, DiscussionCreateResponseV1Schema, type DiscussionCreateResponseV1 } from '@happier-dev/protocol/discussions/api';
import { DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { MENTION_BOUNDS } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { TaskResourceV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { sealSessionStoredContent } from '@happier-dev/sync-client';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createPlainAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { makeClassicalAccountResourceRecipient, makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createArtifactReadBatchHttpResponse, createArtifactStoreBoundary, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { hashArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { sealArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { deriveContentPublicKey } from '@/sync/encryption/encryption';
import type { ResourceDataKey } from '@/sync/encryption/resourceDataKey';
import { resourceStoredContentContext } from '@/sync/encryption/resourceStoredContent';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { readDiscussionUnableReaders } from '@/components/discussions/discussionAudience';
import { sharePrincipalKey } from '../sharePrincipalPresentation';
import { createArtifactEditionShare } from './artifactEditionShare';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
beforeAll(loadSyncSingletonForTests);
const initialState = storage.getState();
afterEach(() => {
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
    storage.setState(initialState, true);
    vi.restoreAllMocks();
});

const owner = 'edition-owner';
const reader = 'edition-reader';
const sourceId = 'versioned-source';
const copyId = '4c0b9f1e-6d2a-4c57-9f3e-1f1d5a6b7c80';

it.each([
    { mode: 'plain', binary: false, scenario: 'share' },
    { mode: 'plain', binary: true, scenario: 'share' },
    { mode: 'e2ee', binary: true, scenario: 'share' },
    { mode: 'e2ee', binary: false, scenario: 'approval' },
    { mode: 'plain', binary: false, scenario: 'post' },
    { mode: 'e2ee', binary: false, scenario: 'post' },
    { mode: 'plain', binary: false, scenario: 'message to one person' },
    { mode: 'e2ee', binary: false, scenario: 'message to one person' },
    { mode: 'e2ee', binary: false, scenario: 'return and archived refusal' },
    { mode: 'e2ee', binary: false, scenario: 'return committed during retry' },
    { mode: 'e2ee', binary: false, scenario: 'return conflict on retry' },
    { mode: 'e2ee', binary: false, scenario: 'return after a grant failure' },
    { mode: 'plain', binary: false, scenario: 'return after audience expansion' },
    { mode: 'e2ee', binary: false, scenario: 'return after audience expansion' },
    { mode: 'e2ee', binary: false, scenario: 'return with a long title' },
    { mode: 'e2ee', binary: false, scenario: 'return to completed Task' },
    { mode: 'e2ee', binary: false, scenario: 'return while paused' },
    { mode: 'e2ee', binary: false, scenario: 'return without Take it' },
    { mode: 'e2ee', binary: false, scenario: 'return with a review conflict' },
] as const)('opens the selected edition for another Account ($mode, binary=$binary, $scenario)', async ({ mode, binary, scenario }) => {
    const fixtureId = `${mode}-${binary}-${scenario.replaceAll(' ', '-')}`;
    const home = await upsertAndActivateServer({ serverUrl: `https://edition-${fixtureId}.test`, scope: 'tab' });
    const homeId = `srv_edition_${fixtureId}`;
    await setServerProfileIdentityForUrl(home.serverUrl, homeId);
    const ownerSecret = new Uint8Array(32).fill(24);
    const readerSecret = new Uint8Array(32).fill(17);
    const currentness = async (accountId: string, secret: Uint8Array) => mode === 'plain' ? createPlainAccountEncryptionCurrentnessFixture()
        : await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId, secret });
    const [ownerMode, readerMode, recipient] = await Promise.all([currentness(owner, ownerSecret), currentness(reader, readerSecret),
        mode === 'e2ee' ? makeSignedAccountResourceRecipient({ accountId: reader, homeId, recoverySecret: readerSecret }) : null]);
    const classicalRecipient = makeClassicalAccountResourceRecipient(await deriveContentPublicKey(readerSecret));
    const credentials = (sub: string, secret: Uint8Array) => ({
        token: `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub })), 'base64url')}.signature`,
        ...(mode === 'e2ee' ? { secret: encodeBase64(secret, 'base64url') } : {}),
    });
    const ownerCredentials = credentials(owner, ownerSecret);
    const readerCredentials = credentials(reader, readerSecret);
    let activeCredentials = ownerCredentials;
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async () => activeCredentials);
    storage.setState({ settingsScope: { serverId: home.id, accountId: owner }, artifacts: {} });

    const features = createRootLayoutFeaturesResponse();
    if (scenario === 'message to one person' && !tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)) throw new Error('No Conversations feature');
    let requestAccount = owner;
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => requestAccount, encryptionMode: mode });
    const dataKey = new Uint8Array(32).fill(7);
    const codec = mode === 'e2ee' ? new ArtifactEncryption(dataKey) : null;
    const dataEncryptionKey = codec ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
        dataKey, recipientPublicKey: await deriveContentPublicKey(ownerSecret), randomBytes: length => new Uint8Array(length).fill(31) }))
        : ARTIFACT_PLAIN_DATA_KEY_MARKER;
    const blobs = new Map<string, ArtifactBlobStoredContentV1>();
    const editions = await Promise.all([2, 3].map(async version => {
        const bytes = Uint8Array.of(version, 28, 255);
        const blobId = `f3d86e48-5552-4b66-af88-709c083bd13${version}`;
        const body = binary ? { blobId, mime: 'application/pdf', sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) } : `Edition ${version}`;
        if (binary) blobs.set(`${sourceId}/${blobId}`, await sealArtifactBinaryContent(bytes, mode, codec));
        const envelope = { body };
        const provenance = binary && version === 2 ? await sealArtifactPrivateRevisionMetadata({
            mode, artifactId: sourceId, bodyVersion: version, contentDataKey: dataKey, writeManagers: false,
            provenance: { previousPictureMayRemain: true },
        }) : null;
        return { body, bytes, blobId, provenance, stored: codec ? await codec.encryptBody(envelope) : encodePlainArtifactStoredContent(envelope) };
    }));
    const [selected, head] = editions;
    const title = scenario === 'return with a long title' ? 'Release notes '.repeat(24).trimEnd() : 'Release notes';
    const header = { title, mime: binary ? 'application/pdf' : 'text/markdown', sourcePath: '/private/report' };
    boundary.replaceStoredRow({ id: sourceId, ownerAccountId: owner, encryptionMode: mode, access: 'owner',
        dataEncryptionKey, header: codec ? await sealArtifactHeader(codec, sourceId, header, { ownerAccountId: owner }) : encodePlainArtifactStoredContent(header),
        provenanceDataEncryptionKey: null, body: head!.stored,
        headerVersion: 3, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3 });

    // What the Home answers about the reader's key, and how often it was asked.
    let readerKey: 'held' | 'none' | 'unknown' | 'unreachable' = 'held';
    const keyQuestions: string[] = [];
    const stranger = 'edition-stranger';
    // The Home can't answer the stranger's access just now, rather than refusing it.
    let accessFails = false;
    // Is in the Discussion, and never holds a key to what an encrypted Account shares.
    const keyless = 'edition-keyless';
    const envelopes = new Map<string, ArtifactRecipientKeyEnvelopeCommitInputV1['recipientKeyEnvelopes'][number]>();
    const shareRecord = createAccountKvHttpFixture();
    const requests: string[] = [];
    const uploadIds: string[] = [];
    const openedSourceBlobs: string[] = [];
    function recipientCensus(artifact: Artifact): ArtifactAccessRecipientCensusResponseV1 | null {
        if (!recipient) return null;
        const envelope = envelopes.get(artifact.id);
        return { artifactId: artifact.id, ownerAccountId: owner, access: 'owner', encryptionMode: mode,
            dataEncryptionKey: artifact.dataEncryptionKey, callerDataEncryptionKey: artifact.dataEncryptionKey,
            provenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ?? null,
            callerProvenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ?? null,
            recipients: !boundary.readGrants(artifact.id).length ? [] : readerKey === 'none' ? [{ recipientAccountId: reader,
                contentKey: { status: 'unavailable', reason: 'encryption_setup_required' }, contentPublicKeyFingerprint: null,
                encryptedDataKey: null, encryptedProvenanceDataKey: null, recipientContentPublicKeyFingerprint: null,
            }] : [{ recipientAccountId: reader, ...recipient.projection,
                contentKey: { status: 'available', accountSigningPublicKey: classicalRecipient.publicKey,
                    contentPublicKey: encodeBase64(classicalRecipient.contentPublicKey),
                    contentPublicKeySignature: encodeBase64(classicalRecipient.contentPublicKeySig) },
                contentPublicKeyFingerprint: recipient.verified.bindingFingerprint, encryptedDataKey: envelope?.encryptedDataKey ?? null,
                encryptedProvenanceDataKey: envelope?.encryptedProvenanceDataKey ?? null,
                recipientContentPublicKeyFingerprint: envelope?.recipientContentPublicKeyFingerprint ?? null,
            }],
        };
    }
    function projectRecipientRead(artifact: Artifact, envelope: ArtifactRecipientKeyEnvelopeCommitInputV1['recipientKeyEnvelopes'][number]) {
        return { ...artifact, access: 'view' as const, dataEncryptionKey: envelope.encryptedDataKey,
            provenanceDataEncryptionKey: envelope.encryptedProvenanceDataKey ?? null,
            provenance: artifact.provenance };
    }
    const returning = scenario !== 'share' && scenario !== 'approval' && scenario !== 'post' && scenario !== 'message to one person';
    // The Discussion a message to one person starts, and who was given its key.
    const starting = { response: 'refused' as 'refused' | 'lost' | 'kept', stored: null as DiscussionCreateResponseV1 | null, bodies: [] as string[], keyed: [] as string[] };
    const posting = { discussionId: 'shop-crew', response: 'archived' as 'archived' | 'lost',
        messages: [] as Readonly<{ localId: string; content: unknown }>[] };
    let openedId: string = copyId;
    const crewKey = new Uint8Array(32).fill(9);
    const crewDataKey: ResourceDataKey = mode === 'plain' ? { mode, dataKey: null, dataEncryptionKey: null } : { mode, dataKey: crewKey,
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'discussion', suite: 'legacy',
            dataKey: crewKey, recipientPublicKey: await deriveContentPublicKey(ownerSecret), randomBytes: length => new Uint8Array(length).fill(33) })) };
    const crewContent = async (value: object) => {
        const sealed = await sealSessionStoredContent(resourceStoredContentContext(crewDataKey), value as never);
        if (sealed.status !== 'ready') throw new Error('Discussion fixture content');
        return sealed.content;
    };
    const crew = { titleContent: await crewContent({ v: 1, title: 'Shop crew' }), content: await crewContent({ v: 1, parts: [{ t: 'text', text: 'Hello' }] }),
        dataEncryptionKey: crewDataKey.dataEncryptionKey };
    const task = { ownerAccountId: reader, taskId: 'return-task' };
    let explicitOwner = scenario === 'return without Take it' ? owner : undefined;
    let ask: import('@happier-dev/protocol/todos/todoSessionLinkV1').TodoItemV1['ask'] =
        scenario === 'return without Take it' ? { to: owner, by: reader, at: 1 } : undefined;
    let personAssignee = owner;
    let taskVersion = 1;
    let taskState = scenario === 'return to completed Task' ? 'completed' : 'started';
    const initialHold = scenario === 'return while paused' ? { at: 1, by: { kind: 'person', accountId: reader } } : undefined;
    let hold = initialHold;
    let failCopy = false;
    let failGrant = scenario === 'return after a grant failure';
    let archived = false;
    let reviewedAudience = 'initial-readers';
    let storedReturn: DiscussionCreateResponseV1 | undefined;
    let pendingReturn: DiscussionCreateResponseV1 | undefined;
    setRuntimeFetch(async (url, init) => {
        const target = new URL(String(url));
        const path = target.pathname;
        const method = init?.method ?? 'GET';
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        const bearer = new Headers(init?.headers).get('Authorization');
        expect([`Bearer ${ownerCredentials.token}`, `Bearer ${readerCredentials.token}`]).toContain(bearer);
        requestAccount = bearer === `Bearer ${ownerCredentials.token}` ? owner : reader;
        requests.push(`${requestAccount}: ${method} ${path}`);
        const kv = await shareRecord.handleFetch(target, init);
        if (kv) return kv;
        if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
        if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 || path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1)
            return Response.json(requestAccount === owner ? ownerMode : readerMode);
        if (path.startsWith('/v1/user/')) {
            const id = path.slice('/v1/user/'.length);
            keyQuestions.push(id);
            if (readerKey === 'unreachable') return Response.json({}, { status: 503 });
            if (readerKey === 'unknown' || id === stranger) return Response.json({ error: 'not_found' }, { status: 404 });
            return Response.json({ user: { id, firstName: 'Reader', lastName: null, avatar: null, username: id, bio: null, badges: [], status: 'friend', publicKey: null,
                recipientEnvelopeReadiness: readerKey === 'held' && id !== keyless ? { status: 'available' } : { status: 'unavailable', reason: 'plain_account' } } });
        }
        if (/\/access\/grants$/u.test(path) && String(init?.body).includes(stranger)) return accessFails
            ? Response.json({ error: 'internal' }, { status: 500 }) : Response.json({ error: 'artifact_subject_ineligible' }, { status: 403 });
        if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
        if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });

        if (scenario === 'post' && path.startsWith(`/v1/discussions/${posting.discussionId}`)) {
            const messages = posting.messages.map((message, index) => ({ ...message, id: `posted-${index}`, discussionId: posting.discussionId, seq: index + 1,
                authorAccountId: owner, accountActor: { v: 1, accountId: owner, profile: null }, producerV1: null, mentionedAccountIds: [], createdAt: 10 }));
            if (path.endsWith('/messages') && method === 'POST') {
                openedId = boundary.list().map(row => row.id).find(id => id !== sourceId)!;
                // Whoever reads the message has to be able to open what it names.
                expect(boundary.readGrants(openedId).map(grant => grant.principal)).toEqual(
                    (mode === 'e2ee' ? [reader, keyless] : [reader]).map(accountId => ({ kind: 'account', accountId })));
                if (posting.response === 'archived') return Response.json({ error: 'discussion_archived' }, { status: 409 });
                const body = JSON.parse(String(init?.body)) as { localId: string; content: unknown };
                posting.messages.push({ localId: body.localId, content: body.content });
                throw new TypeError('response lost after commit');
            }
            const localId = target.searchParams.get('localId');
            if (path.endsWith('/messages')) return Response.json({ messageSeq: messages.length, hasMoreOlder: false,
                messages: messages.filter(message => !localId || message.localId === localId) });
            const { discussionId: _discussion, mentionedAccountIds: _mentions, ...latestMessage } = messages[0]
                ?? { id: 'first', discussionId: '', localId: 'first', seq: 1, authorAccountId: owner, accountActor: { v: 1, accountId: owner, profile: null },
                    producerV1: null, content: crew.content, mentionedAccountIds: [], createdAt: 1 };
            return Response.json({ discussion: { id: posting.discussionId, ownerAccountId: owner, encryptionMode: mode, anchor: null, access: 'owner',
                keyReadiness: true, dataEncryptionKey: crew.dataEncryptionKey, creationLocalId: 'crew', titleContent: crew.titleContent, latestMessage, messageSeq: 1, lastReadSeq: 1,
                unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [owner], archivedAt: null,
                capabilities: { postMessages: true, rename: false, archive: false, restore: false, askAgent: false, sendToSession: false, manageAccess: false, leave: false } } });
        }
        if (scenario === 'message to one person' && path.startsWith('/v1/discussions')) {
            if (path === '/v1/discussions' && method === 'GET') return Response.json({ discussions: starting.stored ? [starting.stored.discussion] : [], nextCursor: null });
            if (path === '/v1/discussions') {
                // Whoever gets the message has to be able to open what it names.
                const copy = boundary.list().map(row => row.id).find(id => id !== sourceId)!;
                expect(boundary.readGrants(copy).map(grant => grant.principal)).toEqual([{ kind: 'account', accountId: reader }]);
                openedId = copy;
                if (starting.response === 'refused') return Response.json({ error: 'discussion_access_forbidden' }, { status: 403 });
                const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(String(init?.body)));
                expect(body.participants).toEqual([{ kind: 'account', accountId: reader }]);
                starting.bodies.push(String(init?.body));
                if (!starting.stored) {
                    const id = deriveDiscussionIdV1({ createdByAccountId: owner, creationLocalId: body.creationLocalId })!;
                    const latestMessage = { id: 'first', localId: body.firstMessage.localId, seq: 1, authorAccountId: owner, accountActor: { v: 1, accountId: owner, profile: null },
                        producerV1: null, content: body.firstMessage.content, createdAt: 10 };
                    starting.stored = DiscussionCreateResponseV1Schema.parse({ discussion: { id, ownerAccountId: owner, encryptionMode: mode, anchor: null, access: 'owner', keyReadiness: true,
                        dataEncryptionKey: body.dataEncryptionKey ?? null, creationLocalId: body.creationLocalId, titleContent: body.titleContent, latestMessage, messageSeq: 1, lastReadSeq: 1,
                        unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [owner], archivedAt: null,
                        capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: false, sendToSession: false, manageAccess: true, leave: false } },
                    firstMessage: { ...latestMessage, discussionId: id, mentionedAccountIds: [] } });
                }
                if (starting.response === 'lost') throw new TypeError('response lost after commit');
                return Response.json(starting.stored);
            }
            if (recipient && starting.stored && path.endsWith('/data-key/recipients')) return Response.json({ discussionId: starting.stored.discussion.id, ownerAccountId: owner,
                access: 'owner', encryptionMode: mode, dataEncryptionKey: starting.stored.discussion.dataEncryptionKey, callerDataEncryptionKey: starting.stored.discussion.dataEncryptionKey,
                recipients: [{ recipientAccountId: reader, ...recipient.projection, contentKey: { status: 'available', accountSigningPublicKey: classicalRecipient.publicKey,
                    contentPublicKey: encodeBase64(classicalRecipient.contentPublicKey), contentPublicKeySignature: encodeBase64(classicalRecipient.contentPublicKeySig) },
                contentPublicKeyFingerprint: recipient.verified.bindingFingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] });
            if (method === 'PUT') {
                const input = JSON.parse(String(init?.body)) as ArtifactRecipientKeyEnvelopeCommitInputV1;
                starting.keyed = input.recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId);
                return Response.json({ appliedRecipientAccountIds: starting.keyed, skippedRecipientAccountIds: [] });
            }
        }
        if (returning && path === `/v1/tasks/${reader}/${task.taskId}`) {
            if (method === 'PUT') {
                expect(storedReturn).toBeDefined();
                if (scenario === 'return with a review conflict') {
                    return Response.json({ error: 'task_version_conflict' }, { status: 409 });
                }
                const request = JSON.parse(String(init?.body));
                expect(request.expectedVersion).toBe(taskVersion);
                if (scenario === 'return without Take it') expect(request.ask).toEqual({ kind: 'taken', accountId: reader });
                taskState = request.content.v.state;
                ask = request.content.v.ask;
                hold = request.content.v.hold;
                taskVersion += 1;
            }
            return Response.json(TaskResourceV1Schema.parse({ ...task, access: 'edit', encryptionMode: 'plain', encryptedDataKey: null,
                version: taskVersion, content: { t: 'plain', v: {
                    id: task.taskId, title: `Task title ${taskVersion}`, done: taskState === 'completed', state: taskState, hold, createdAt: 1, updatedAt: taskVersion, owner: explicitOwner,
                    ask, assignee: { kind: 'person', accountId: personAssignee },
                } },
            }));
        }
        if (returning && path === '/v1/artifacts' && method === 'POST' && failCopy) {
            return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
        }
        if (returning && path === '/v1/discussions/task-audience' && method === 'GET') {
            if (archived) return Response.json({ error: 'discussion_archived' }, { status: 409 });
            const review = new Headers(init?.headers).get('x-happier-reviewed-discussion-audience');
            return Response.json({ reviewedAudience, namedReaders: [], homeReadable: true,
                hasUnnamedReaders: false, includesFutureTeamMembers: false, matchesReviewedAudience: review === reviewedAudience });
        }
        if (returning && path === '/v1/discussions' && method === 'GET') {
            const creationLocalId = target.searchParams.get('creationLocalId');
            const discussions = storedReturn && (!creationLocalId || storedReturn.discussion.creationLocalId === creationLocalId)
                ? [storedReturn.discussion] : [];
            if (pendingReturn && scenario === 'return committed during retry') {
                storedReturn = pendingReturn;
                pendingReturn = undefined;
            }
            return Response.json({ discussions, nextCursor: null });
        }
        if (returning && path === '/v1/discussions' && method === 'POST') {
            const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (scenario === 'return after audience expansion' && body.firstMessage.reviewedAudience === 'initial-readers') {
                reviewedAudience = 'additional-reader';
                return Response.json({ error: 'discussion_audience_changed' }, { status: 409 });
            }
            if (failGrant) return Response.json({ error: 'discussion_subject_ineligible' }, { status: 409 });
            if (pendingReturn) {
                storedReturn = pendingReturn;
                pendingReturn = undefined;
                // Each encrypted creation has a key of its own, so the Home sees another request under the same ID.
                return Response.json({ error: 'discussion_idempotency_conflict' }, { status: 409 });
            }
            if (storedReturn) throw new Error('Return already committed');
            expect(body.firstMessage.returnedEdition).toMatchObject({ artifactId: copyId, expectedTaskVersion: taskVersion });
            expect(boundary.readGrants(copyId)).toEqual([]);
            for (const principal of body.firstMessage.returnedEdition?.recipients ?? []) {
                const response = await boundary.handle(`/v1/artifacts/${copyId}/access/grants`, {
                    method: 'PUT', body: JSON.stringify({ artifactId: copyId, principal, accessLevel: 'view' }),
                });
                expect(response?.ok).toBe(true);
            }
            const id = 'return-task-discussion';
            const message = { id: 'returned-message', discussionId: id, localId: body.firstMessage.localId,
                seq: 1, authorAccountId: owner, accountActor: { v: 1, accountId: owner, profile: null },
                producerV1: null, content: body.firstMessage.content, mentionedAccountIds: body.firstMessage.mentionedAccountIds, createdAt: 10 };
            const { discussionId: _discussion, mentionedAccountIds: _mentions, ...latestMessage } = message;
            storedReturn = DiscussionCreateResponseV1Schema.parse({
                discussion: { id, ownerAccountId: reader, encryptionMode: 'plain', anchor: body.anchor, access: 'edit',
                    keyReadiness: true, dataEncryptionKey: null, creationLocalId: body.creationLocalId, titleContent: body.titleContent,
                    latestMessage, messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0,
                    recentAuthorAccountIds: [owner], archivedAt: null,
                    capabilities: { postMessages: true, rename: false, archive: false, restore: false, askAgent: false,
                        sendToSession: false, manageAccess: false, leave: false } },
                firstMessage: message,
            });
            if (scenario === 'return and archived refusal') throw new TypeError('response lost after commit');
            if (scenario === 'return committed during retry' || scenario === 'return conflict on retry') {
                pendingReturn = storedReturn;
                storedReturn = undefined;
                throw new TypeError('response lost');
            }
            return Response.json(storedReturn);
        }
        if (returning && storedReturn && path === `/v1/discussions/${storedReturn.discussion.id}`) {
            return Response.json({ discussion: storedReturn.discussion });
        }
        if (returning && storedReturn && path === `/v1/discussions/${storedReturn.discussion.id}/messages`) {
            if (method === 'POST' && archived) return Response.json({ error: 'discussion_archived' }, { status: 409 });
            if (method === 'POST' && scenario === 'return committed during retry') {
                const body = JSON.parse(String(init?.body));
                if (body.localId !== storedReturn.firstMessage.localId || body.reviewedAudience !== 'initial-readers') {
                    return Response.json({ error: 'discussion_audience_changed' }, { status: 409 });
                }
                return Response.json({ message: storedReturn.firstMessage, messageSeq: 1 });
            }
            const localId = target.searchParams.get('localId');
            return Response.json({ messageSeq: 1, hasMoreOlder: false,
                messages: !localId || localId === storedReturn.firstMessage.localId ? [storedReturn.firstMessage] : [] });
        }

        if (path === ARTIFACT_UPLOAD_PATH_V1 && method === 'POST') {
            const frame = new Uint8Array(await new Response(init?.body).arrayBuffer());
            const split = frame.indexOf(10);
            const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, split));
            if (metadata.kind !== 'create') throw new Error('Expected the new Artifact upload');
            const content = encodeBase64(frame.subarray(split + 1));
            expect(frame.length - split - 1).toBe(metadata.sizeBytes);
            uploadIds.push(metadata.blobId);
            blobs.set(`${metadata.artifactId}/${metadata.blobId}`, metadata.t === 'plain' ? { t: 'plain', v: content } : { t: 'encrypted', c: content });
            return await boundary.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
                id: metadata.artifactId, kind: metadata.artifactKind, header: metadata.header, body: metadata.body,
                dataEncryptionKey: metadata.dataEncryptionKey, provenance: metadata.provenance, provenanceDataEncryptionKey: metadata.provenanceDataEncryptionKey,
            }) }) ?? Response.json({}, { status: 404 });
        }
        const matched = /^\/v1\/artifacts\/([^/]+)(\/.*)?$/.exec(path);
        const id = matched?.[1];
        const suffix = matched?.[2];
        const row = id ? boundary.read(id) : null;
        const readable = (id: string) => requestAccount === owner || boundary.readGrants(id).some(grant =>
            grant.principal.kind === 'account' && grant.principal.accountId === requestAccount);
        if (id && row && readable(id)) {
            const envelope = envelopes.get(id);
            if (id === sourceId && suffix === '/revisions/2') return Response.json({ bodyVersion: 2, body: selected!.stored,
                provenance: selected!.provenance, createdAt: 2, sizeBytes: decodeBase64(selected!.stored).length });
            if (suffix?.startsWith('/blobs/')) {
                const blobId = suffix.slice('/blobs/'.length);
                if (id === sourceId) openedSourceBlobs.push(blobId);
                const content = blobs.get(`${id}/${blobId}`);
                return content ? Response.json({ blobId, content }) : Response.json({ error: 'not_found' }, { status: 404 });
            }
            if (recipient && suffix === '/access/recipients' && requestAccount === owner) return Response.json(recipientCensus(row));
            if (recipient && suffix === '/access/key-envelopes' && requestAccount === owner) {
                const input = JSON.parse(String(init?.body)) as ArtifactRecipientKeyEnvelopeCommitInputV1;
                const entry = input.recipientKeyEnvelopes.find(item => item.recipientAccountId === reader);
                if (!entry || !boundary.readGrants(id).length) throw new Error('Expected a key envelope for the admitted recipient');
                envelopes.set(id, entry);
                return Response.json({ appliedRecipientAccountIds: [reader], skippedRecipientAccountIds: [] });
            }
            if (mode === 'e2ee' && !suffix && requestAccount === reader && envelope)
                return Response.json(projectArtifactBoundaryReadRow(projectRecipientRead(row, envelope)));
        }
        if (path === '/v1/artifacts/access/recipients/owed') return Response.json({ nextCursor: null, items: boundary.list().flatMap(({ id }) => {
            const census = envelopes.has(id) ? null : recipientCensus(boundary.read(id)!);
            return census?.recipients.length ? [census] : [];
        }) });
        if (mode === 'e2ee' && path === '/v1/artifacts/read')
            return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => {
                const artifact = boundary.read(artifactId);
                if (!artifact || !readable(artifactId)) return { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
                if (requestAccount === owner) return { artifactId, ok: true, artifact, recipientCensus: recipientCensus(artifact) };
                const envelope = envelopes.get(artifactId);
                if (!envelope) return { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false };
                return { artifactId, ok: true, artifact: projectRecipientRead(artifact, envelope), recipientCensus: null };
            });
        return await boundary.handle(path, init) ?? Response.json({ error: 'not_found' }, { status: 404 });
    });

    const actionContext = (accountId: string) => ({ surface: 'ui', authority: 'present_user', serverId: home.id, expectedAccountId: accountId } as const);
    if (binary) {
        const execute = createFrontDoorActionExecute();
        let openedHead: { bytes: Uint8Array; warning: true | undefined } | undefined;
        const latest = await execute('artifact.get', { artifactId: sourceId }, {
            ...actionContext(owner), artifactBinaryTransfer: { opened: (_id, bytes, facts) => {
                openedHead = { bytes, warning: facts?.previousPictureMayRemain };
            } },
        });
        expect(latest).toMatchObject({ ok: true });
        expect(openedHead).toEqual({ bytes: head!.bytes, warning: undefined });
        expect(openedSourceBlobs.splice(0)).toEqual([head!.blobId]);
    }
    const edition = { artifactId: sourceId, bodyVersion: 2, shown: { title: header.title, header } };
    const scope = { serverId: homeId, accountId: owner };
    const recipients = [{ kind: 'account', accountId: reader }] as const;
    if (scenario === 'approval') {
        const { createTaskReturnEditionApproval } = await import('@/sync/ops/discussions/returnTaskEdition');
        const shown = {
            discussionId: 'reviewed-discussion', ownerAccountId: owner, access: 'owner' as const,
            grants: [{ principal: recipients[0], accessLevel: 'view' as const, createdAt: 1, createdByAccountId: owner, display: { name: reader } }],
            participants: [],
        };
        const share = createTaskReturnEditionApproval(scope);
        const onOpened = vi.fn();
        const approve = (roster: Pick<typeof shown, 'grants'> = shown, closedTo?: ReadonlySet<string>, id = copyId) => share({
            shown: { ...shown, ...roster }, reviewedAudience: 'shown', omitted: new Set(), closedTo, onOpened,
            editions: [{ artifactId: sourceId, bodyVersion: 2, copyId: id, title, mime: header.mime }],
            readCurrent: async () => ({ kind: 'succeeded', value: { ...shown, ...roster, audiencePreview: {
                reviewedAudience: 'next', matchesReviewedAudience: true, homeReadable: false,
                namedReaders: [{ accountId: reader, name: 'Bob' }], hasUnnamedReaders: false, includesFutureTeamMembers: false,
            } } }),
        });
        // Bob holds no key, so the encrypted copy would be closed to him: refused by name before anything is made.
        readerKey = 'none';
        await expect(approve()).rejects.toMatchObject({ names: ['Bob'], failure: { errorCode: 'recipient_key_unavailable' } });
        // No answer at all is a failed press, not an unknown person.
        readerKey = 'unreachable';
        await expect(approve()).rejects.toThrow();
        expect(boundary.read(copyId)).toBeNull();
        expect(onOpened).not.toHaveBeenCalled();
        // The Home gives the copy to Bob and refuses the next person: the card can say that somebody has it already.
        readerKey = 'held';
        await expect(approve({ grants: [...shown.grants, { ...shown.grants[0]!, principal: { kind: 'account', accountId: stranger } as never, display: { name: 'Helena' } as never }] }))
            .rejects.toMatchObject({ reader: { name: 'Helena', person: true }, failure: { errorCode: 'artifact_subject_ineligible' } });
        expect(onOpened.mock.calls).toEqual([[true, expect.objectContaining({ copyId, title })]]);
        expect(boundary.readGrants(copyId).map(grant => grant.principal)).toEqual([recipients[0]]);
        expect(await approve()).toEqual({ narrowedInput: { reviewedAudience: 'shown' } });
        // Named in the review, Bob without a key doesn't stop the answer.
        readerKey = 'none';
        const later = '55555555-5555-4555-8555-555555555555';
        // Neither does a stranger to whom the Home gives no access at all.
        const apart = { kind: 'account', accountId: stranger } as const;
        const approveApart = () => approve({ grants: [...shown.grants, { ...shown.grants[0]!, principal: apart as never, display: { name: 'Helena' } as never }] },
            new Set([sharePrincipalKey(recipients[0]), sharePrincipalKey(apart)]), later);
        // But a Home that fails to give somebody access stops it by name: that person would be left out without anybody knowing.
        accessFails = true;
        onOpened.mockClear();
        await expect(approveApart()).rejects.toMatchObject({ reader: { name: 'Helena', person: true }, failure: { errorCode: 'artifact_access_failed' } });
        expect(onOpened).not.toHaveBeenCalled();
        accessFails = false;
        expect(await approveApart()).toEqual({ narrowedInput: { reviewedAudience: 'shown' } });
        expect(boundary.readGrants(later).map(grant => grant.principal)).toEqual([recipients[0]]);
        expect(envelopes.has(later)).toBe(false);
        // Once he finished the setup, the owner's App sends the key at its next wake. What follows opens this copy as him, without another post.
        readerKey = 'held';
        const { prepareOwedArtifactRecipientKeys } = await import('@/sync/engine/artifacts/syncArtifacts');
        const { Encryption } = await import('@/sync/encryption/encryption');
        await prepareOwedArtifactRecipientKeys({ credentials: ownerCredentials, serverId: home.id, encryption: await Encryption.create(ownerSecret), artifactDataKeys: new Map() });
        openedId = later;
    } else if (scenario === 'post') {
        const { createDiscussionEditionPost } = await import('@/sync/ops/discussions/returnTaskEdition');
        const roster = { discussionId: posting.discussionId, ownerAccountId: owner, access: 'owner' as const,
            grants: [reader, ...(mode === 'e2ee' ? [keyless] : [])].map(accountId => ({ principal: { kind: 'account' as const, accountId }, accessLevel: 'view' as const,
                createdAt: 1, createdByAccountId: owner, display: { name: accountId },
                readiness: { readyCount: accountId === keyless ? 0 : 1, pendingCount: 0,
                    unavailableCounts: { plain_account: accountId === keyless ? 1 : 0, encryption_setup_required: 0, encryption_inconsistent: 0 } } })), participants: [] };
        const prepare = vi.fn(async () => {});
        const post = createDiscussionEditionPost({ scope, discussionId: posting.discussionId,
            edition: { artifactId: sourceId, bodyVersion: 2, title, mime: header.mime } });
        // Whom the encrypted Discussion itself says can't open it, as the window reads it.
        const named = new Set(readDiscussionUnableReaders(roster).map(({ key }) => key));
        const press = (matchesReviewedAudience = true, closedTo: ReadonlySet<string> | undefined = mode === 'e2ee' ? named : undefined) => post({ shown: roster, reviewedAudience: 'shown', prepare, closedTo,
            readCurrent: async () => ({ kind: 'succeeded', value: { ...roster, audiencePreview: { reviewedAudience: 'now', matchesReviewedAudience,
                homeReadable: false, namedReaders: [], hasUnnamedReaders: false, includesFutureTeamMembers: false } } }) });
        const documents = () => boundary.list().map(row => row.id).filter(id => id !== sourceId);

        // Somebody joined since the window showed who reads it: nothing is made, not even the person's own snapshot.
        expect(await press(false)).toMatchObject({ kind: 'failed', shared: false, failure: { errorCode: 'discussion_audience_changed' } });
        expect(prepare).not.toHaveBeenCalled();
        expect(documents()).toEqual([]);

        if (mode === 'e2ee') {
            // Somebody the window didn't name holds no key: nothing goes out until it does.
            expect(await press(true, new Set())).toMatchObject({ kind: 'failed', shared: false, withoutKey: [keyless], failure: { errorCode: 'recipient_key_unavailable' } });
            // The one the copy was for lost the key since the window said who can't open it.
            readerKey = 'none';
            expect(await press()).toMatchObject({ kind: 'failed', shared: false, withoutKey: [reader], failure: { errorCode: 'recipient_key_unavailable' } });
            expect(prepare).not.toHaveBeenCalled();
            expect(documents()).toEqual([]);
            // Somebody the Home says nothing about isn't refused.
            readerKey = 'unknown';
            keyQuestions.length = 0;
        }
        const refused = await press();
        expect(refused, JSON.stringify({ refused, requests })).toMatchObject({ kind: 'failed', shared: true, failure: { errorCode: 'discussion_archived' } });
        expect(documents()).toHaveLength(1);
        posting.response = 'lost';
        expect(await press()).toMatchObject({ kind: 'failed', shared: true });
        expect(await press()).toEqual({ kind: 'posted', discussionId: posting.discussionId });
        // Four presses, one copy, one message.
        expect(documents()).toEqual([openedId]);
        expect(posting.messages).toHaveLength(1);
        // Who was named has access too, so it opens for them once they hold a key.
        expect(boundary.readGrants(openedId).map(grant => grant.principal)).toEqual((mode === 'e2ee' ? [reader, keyless] : [reader]).map(accountId => ({ kind: 'account', accountId })));
        expect(JSON.stringify(posting.messages)).not.toContain(sourceId);
        // Only an Account that encrypts asks about keys.
        expect(new Set(keyQuestions)).toEqual(new Set(mode === 'e2ee' ? [reader] : []));
        if (mode === 'e2ee') expect(JSON.stringify(posting.messages)).not.toContain(title);
    } else if (scenario === 'message to one person') {
        const { createPersonEditionPost } = await import('@/sync/ops/discussions/returnTaskEdition');
        const prepare = vi.fn(async () => {});
        const send = createPersonEditionPost({ scope, person: { accountId: reader, name: 'Sam' }, edition: { artifactId: sourceId, bodyVersion: 2, title, mime: header.mime } });
        const press = () => send({ prepare });
        const documents = () => boundary.list().map(row => row.id).filter(id => id !== sourceId);
        if (mode === 'e2ee') {
            // Sam holds no key, so he couldn't open it: refused by name before anything is made.
            readerKey = 'none';
            expect(await press()).toMatchObject({ kind: 'failed', shared: false, withoutKey: ['Sam'], failure: { errorCode: 'recipient_key_unavailable' } });
            expect(prepare).not.toHaveBeenCalled();
            expect(documents()).toEqual([]);
            readerKey = 'held';
        }
        // The Discussion isn't started, but Sam has the copy: the window can say so.
        expect(await press()).toMatchObject({ kind: 'failed', shared: true, mayHaveArrived: false, failure: { errorCode: 'discussion_access_forbidden' } });
        expect(starting.stored).toBeNull();
        starting.response = 'lost';
        expect(await press()).toMatchObject({ kind: 'failed', shared: true, failure: { errorCode: 'outcome_unknown' } });
        // Neither a refusal nor a failed look at his key takes back that it may have arrived.
        starting.response = 'refused';
        expect(await press()).toMatchObject({ kind: 'failed', shared: true, mayHaveArrived: true, failure: { errorCode: 'discussion_access_forbidden' } });
        if (mode === 'e2ee') {
            readerKey = 'unreachable';
            expect(await press()).toMatchObject({ kind: 'failed', shared: true, mayHaveArrived: true });
            readerKey = 'held';
        }
        starting.response = 'kept';
        const sent = await press();
        expect(sent, JSON.stringify({ sent, requests })).toEqual({ kind: 'posted', discussionId: starting.stored!.discussion.id });
        // Every press: one copy, one Discussion, one message, and Sam holds the key to it.
        expect(documents()).toEqual([openedId]);
        expect(new Set(starting.bodies.map(body => { const { creationLocalId, firstMessage } = JSON.parse(body); return JSON.stringify([creationLocalId, firstMessage.localId]); })).size).toBe(1);
        expect(starting.keyed).toEqual(mode === 'e2ee' ? [reader] : []);
        if (mode === 'e2ee') expect(starting.bodies.join()).not.toContain(title);
        else expect(starting.bodies.join()).toContain(openedId);
        expect(starting.bodies.join()).not.toContain(sourceId);
    } else if (returning) {
        const { returnTaskEdition } = await import('@/sync/ops/discussions/returnTaskEdition');
        const removedReader = 'edition-removed-reader';
        const firstRecipients = scenario === 'return after audience expansion' && mode === 'e2ee'
            ? [...recipients, { kind: 'account' as const, accountId: removedReader }] : recipients;
        const submission = { scope, task, edition, text: 'Ready to review.', recipients: firstRecipients, localId: 'return-selected-edition', copyId,
            reviewedAudience };
        if (scenario === 'return and archived refusal') {
            reviewedAudience = 'additional-reader';
            const changed = await returnTaskEdition(submission);
            expect(changed).toMatchObject({ kind: 'refused', failure: { errorCode: 'discussion_audience_changed' }, postMayHaveReachedHome: false });
            expect(boundary.read(copyId)).toBeNull();
            expect(storedReturn).toBeUndefined();
            submission.reviewedAudience = reviewedAudience;
        }
        const attempt = (retry?: true) => returnTaskEdition({ ...submission,
            ...(retry ? { retry: { expectedTaskVersion: taskVersion } } : {}) });
        if (scenario === 'return and archived refusal') {
            personAssignee = reader;
            const refused = { kind: 'refused', failure: { errorCode: 'task_not_responsible' }, postMayHaveReachedHome: false };
            const first = await attempt();
            expect(first).toMatchObject(refused);
            expect(first).not.toHaveProperty('copied');
            expect(first).not.toHaveProperty('edition');
            expect(boundary.read(copyId)).toBeNull();

            personAssignee = owner;
            failCopy = true;
            const copyFailure = await attempt();
            expect(copyFailure, JSON.stringify(requests)).toMatchObject({ postMayHaveReachedHome: false, failure: expect.anything() });
            expect(requests).toContain(`${owner}: POST /v1/artifacts`);
            expect(storedReturn).toBeUndefined();
            personAssignee = reader;
            failCopy = false;
            expect(await attempt()).toMatchObject(refused);
            expect(boundary.read(copyId)).toBeNull();

            explicitOwner = reader;
            personAssignee = owner;
            taskVersion += 1;
            const lost = await attempt();
            expect(lost, JSON.stringify({ lost, requests })).toMatchObject({ kind: 'unknown', postMayHaveReachedHome: true });
            personAssignee = reader;
            reviewedAudience = 'another-reader';
            const sinceCommit = requests.length;
            const replay = await attempt(true);
            expect(replay, JSON.stringify({ replay, requests: requests.slice(sinceCommit), stored: Boolean(storedReturn) })).toMatchObject({ kind: 'returned',
                message: { id: 'returned-message', authorAccountId: owner }, edition: { artifactId: copyId, bodyVersion: 1 } });
            expect(requests.slice(sinceCommit).filter(request => / (PUT \/v1\/tasks|POST \/v1\/discussions|POST \/v1\/artifacts$|PUT \/v1\/artifacts\/.*\/access)/.test(request))).toEqual([]);
            if (mode === 'e2ee') expect(envelopes.has(copyId)).toBe(true);

            archived = true;
            personAssignee = owner;
            const archivedCopyId = '6473dc35-59a6-48d3-90e5-82049c1cc7d2';
            const archivedSubmission = { ...submission, localId: 'return-to-archived-discussion', copyId: archivedCopyId };
            const expected = { kind: 'refused', failure: { errorCode: 'discussion_archived' }, postMayHaveReachedHome: false };
            const archivedReturn = await returnTaskEdition(archivedSubmission);
            expect(archivedReturn).toMatchObject(expected);
            expect(envelopes.has(archivedCopyId)).toBe(false);
            expect(await returnTaskEdition(archivedSubmission)).toMatchObject(expected);
            expect(boundary.read(archivedCopyId)).toBeNull();
        } else if (scenario === 'return committed during retry') {
            expect(await attempt()).toMatchObject({ kind: 'unknown', postMayHaveReachedHome: true });
            expect(storedReturn).toBeUndefined();
            reviewedAudience = 'additional-reader';
            const beforeRetry = requests.length;
            expect(await attempt(true)).toMatchObject({ kind: 'returned', message: { id: 'returned-message', seq: 1 } });
            expect(requests.slice(beforeRetry).filter(request => request.includes('POST /v1/discussions')))
                .toEqual([`${owner}: POST /v1/discussions/return-task-discussion/messages`]);
            expect(requests.filter(request => request.endsWith('POST /v1/artifacts'))).toHaveLength(1);
        } else if (scenario === 'return conflict on retry') {
            expect(await attempt()).toMatchObject({ kind: 'unknown', postMayHaveReachedHome: true });
            // It is on the Task already, so it can't be called refused: the next press finds it.
            expect(await attempt(true), JSON.stringify(requests)).toMatchObject({ kind: 'unknown', postMayHaveReachedHome: true,
                failure: { errorCode: 'discussion_idempotency_conflict' } });
            const beforeRetry = requests.length;
            expect(await attempt(true)).toMatchObject({ kind: 'returned', message: { id: 'returned-message', seq: 1 } });
            expect(requests.slice(beforeRetry).filter(request => request.includes('POST /v1/discussions'))).toEqual([]);
            expect(requests.filter(request => request.endsWith('POST /v1/artifacts'))).toHaveLength(1);
        } else {
            if (scenario === 'return after audience expansion') {
                expect(await attempt()).toMatchObject({ kind: 'refused', copied: 'saved', failure: { errorCode: 'discussion_audience_changed' } });
                expect(boundary.readGrants(copyId)).toEqual([]);
                expect(storedReturn).toBeUndefined();
                expect(boundary.read(copyId)).toMatchObject({ bodyVersion: 1 });
                submission.reviewedAudience = reviewedAudience;
                submission.recipients = recipients;
            }
            if (failGrant) {
                const failedGrant = await attempt();
                expect(failedGrant).toMatchObject({ kind: 'refused', failure: { errorCode: 'discussion_subject_ineligible' },
                    postMayHaveReachedHome: false, copied: 'saved', edition: { artifactId: copyId, bodyVersion: 1 } });
                expect(boundary.read(copyId)).toMatchObject({ bodyVersion: 1 });
                expect(storedReturn).toBeUndefined();
                failGrant = false;
            }
            const result = await attempt();
            expect(result, JSON.stringify(requests)).toMatchObject({ kind: 'returned', edition: { artifactId: copyId, bodyVersion: 1 } });
            if (scenario === 'return after audience expansion' && mode === 'e2ee') {
                const { readItemShareAdmissions } = await import('@/sync/ops/teams/shareRecordTransport');
                const admits = (await readItemShareAdmissions(scope, 'artifact'))(copyId);
                expect([reader, removedReader].filter(accountId => admits(accountId))).toEqual([reader]);
            }
            expect(taskState, JSON.stringify(requests)).toBe(scenario === 'return to completed Task' ? 'completed'
                : scenario === 'return with a review conflict' ? 'started' : 'ready_for_review');
            if (scenario === 'return with a review conflict') {
                expect(requests.filter(request => request.includes('PUT /v1/tasks'))).toHaveLength(1);
            }
            expect(hold).toEqual(initialHold);
            if (scenario === 'return without Take it') {
                expect(ask).toMatchObject({ to: owner, by: reader, answer: 'taken' });
                expect(requests.filter(request => request.includes('PUT /v1/tasks'))).toHaveLength(1);
            }
        }
    } else {
        const share = createArtifactEditionShare({ ...edition, copyId, scope });
        const result = await share.share({ recipients, signedInLink: false });
        expect(result, JSON.stringify({ result, requests })).toMatchObject({ kind: 'shared' });
    }
    expect(boundary.read(openedId)).toMatchObject({ ownerAccountId: owner, encryptionMode: mode, bodyVersion: 1 });
    if (mode === 'e2ee') expect(envelopes.has(openedId), JSON.stringify(requests)).toBe(true);
    if (binary) {
        expect(openedSourceBlobs).toEqual([selected!.blobId]);
        expect(uploadIds).toHaveLength(1);
        expect(editions.map(edition => edition.blobId)).not.toContain(uploadIds[0]);
    }

    retireActiveServerAccountScopeLifetime();
    activeCredentials = readerCredentials;
    storage.setState({ settingsScope: { serverId: home.id, accountId: reader }, artifacts: {} });
    const execute = createFrontDoorActionExecute();
    if (returning) {
        const { readReturnedTaskEdition } = await import('@/sync/ops/discussions/returnTaskEdition');
        const read = await execute('discussion.read', { discussionId: storedReturn!.discussion.id }, actionContext(reader));
        expect(read).toMatchObject({ ok: true });
        const { messages } = DiscussionReadResultV1Schema.parse(read.ok && read.result);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatchObject({ authorAccountId: owner });
        expect(JSON.stringify(messages[0]?.content)).toContain('Ready to review.');
        expect(JSON.stringify(messages[0]?.content)).not.toContain(sourceId);
        expect(readReturnedTaskEdition(messages[0]!.content)).toEqual({ artifactId: copyId, bodyVersion: 1, title: scenario === 'return with a long title'
            ? `${title.slice(0, MENTION_BOUNDS.maxLabelChars - 1)}…` : title });
    }
    let openedBytes: Uint8Array | undefined;
    let previousPictureMayRemain: true | undefined;
    const opened = await execute('artifact.get', { artifactId: openedId, revision: { bodyVersion: 1 } }, {
        ...actionContext(reader), artifactBinaryTransfer: { opened: (_id, bytes, facts) => { openedBytes = bytes; previousPictureMayRemain = facts?.previousPictureMayRemain; } },
    });
    expect(opened, JSON.stringify({ opened, requests })).toMatchObject({ ok: true, result: { artifact: { access: 'view', ownerAccountId: owner } } });
    const copied = ArtifactActionOutputSchemasV1['artifact.get'].parse(opened.ok && opened.result).artifact;
    expect(copied?.header).not.toHaveProperty('sourcePath');
    expect(copied?.header.title).toBe(title);
    expect(copied?.body).toEqual(binary ? { ...selected!.body as object, blobId: uploadIds[0] } : selected!.body);
    if (binary) {
        expect(openedBytes).toEqual(selected!.bytes);
        expect(previousPictureMayRemain).toBe(true);
    }
    expect(await execute('artifact.get', { artifactId: sourceId, revision: { bodyVersion: 2 } }, actionContext(reader)))
        .toMatchObject({ ok: false, errorCode: 'not_found' });
});
