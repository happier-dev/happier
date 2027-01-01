import { InteractionTransientQuestionArtifactReferenceV1Schema } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    signAccountContentKeyBindingV1,
    verifyAccountContentKeyBindingV1} from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import {
    validateWorkflowDefinition} from '@happier-dev/protocol/workflows/workflowValidationV1';
import {
    withArtifactExcerptV1} from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import {
    openPublicShareDataKeyV1} from '@happier-dev/protocol/crypto/publicShareEncryptedDataKeyEnvelopeV0';
import {
    ArtifactHttpHeaderReadV1Schema,
    type ArtifactAccessGrantRowV1,
    type ArtifactCallerAccessV1,
    type ArtifactRecipientKeyEnvelopeCommitInputV1,
} from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { Modal } from '@/modal';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createDataKeyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import type { Artifact, ArtifactCreateRequest, ArtifactUpdateRequest } from '@/sync/domains/artifacts/artifactTypes';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { setActiveServer, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createDefaultActionExecutor, readArtifactViewThroughAction } from './defaultActionExecutor';
import { scopedHomeActionExecutor } from './scopedHomeActionExecutor';
import { createUiArtifactAction } from './artifactActionDeps';
import { createHostedWebArtifactBinary } from '@/sync/api/plugins/data/hostedWebArtifactBinary';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { hashArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildHomeHubArtifactIdV1, HOME_HUB_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/home';
import { buildWidgetDefinitionArtifactHeaderV1, type WidgetDefinitionV1 } from '@happier-dev/protocol/widgets';
import { createArtifactReadBatchHttpResponse, projectArtifactBoundaryReadRow, projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';
import { Encryption } from '@/sync/encryption/encryption';
import { fetchArtifactWithBodyFromApi } from '@/sync/engine/artifacts/syncArtifacts';
import { readReviewAttentionV1, readOneReviewAttentionV1, getReviewV1, scanReviewsV1 } from '../../../../../../packages/plugins/triage/src/reviews/source';
import { createRegisteredReviewSourceTestkit } from '../../../../../../packages/plugins/triage/src/reviews/attention.testkit';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { REVIEW_GET_HEADER_ARTIFACT_QUERY_V1, ReviewGetHttpResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

// Only HTTP, device credentials and native UI modules are substituted. Account,
// Artifact, Action, kind-policy and cryptographic owners execute their real logic.
installApprovalCommonModuleMocks({ storage: (importOriginal) => importOriginal() });
beforeAll(loadSyncSingletonForTests);
const initialStorageState = getStorage().getState();
afterEach(() => {
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
    resetServerFeaturesClientForTests();
    getStorage().setState(initialStorageState, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

async function fixture(mode: 'plain' | 'e2ee', document?: Readonly<{ header: Record<string, unknown>; body: string }>, siblingArtifactIds: readonly string[] = []) {
    const home = await upsertAndActivateServer({ serverUrl: `https://document-sharing-${mode}.test`, scope: 'tab' });
    const homeId = `srv_document_sharing_${mode}`;
    await setServerProfileIdentityForUrl(home.serverUrl, homeId);
    await upsertAndActivateServer({ serverUrl: `https://focused-sharing-${mode}.test`, scope: 'tab' });
    const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'owner' })), 'base64url')}.signature`;
    const ownerSecret = new Uint8Array(32).fill(24);
    const credentials = mode === 'plain' ? { token } : { token, secret: encodeBase64(ownerSecret, 'base64url') };
    const currentness = mode === 'e2ee'
        ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: ownerSecret, homeId, accountId: 'owner' })
        : createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(credentials);
    getStorage().setState({ settingsScope: { serverId: home.id, accountId: 'owner' } });
    const shareRecord = createAccountKvHttpFixture();
    let stored: Artifact | undefined;
    let access: ArtifactCallerAccessV1 = 'owner';
    let grantStatus = 200;
    let unavailableReadStatus: 409 | 503 | null = null;
    let envelopeFailures = 0;
    let censusCallerEnvelope: string | undefined;
    let makeMutationUnreadable = false;
    let restoreQuota: Readonly<{ error: 'quota_exceeded'; budget: 'document'; limitBytes: number; usedBytes: number }> | null = null;
    const revisions: { bodyVersion: number; body: string; createdAt: number; sizeBytes: number }[] = [];
    let grants: ArtifactAccessGrantRowV1[] = [];
    const requests: string[] = [];
    const artifactUpdateAuthorities: Array<string | null> = [];
    const artifactBatches: { artifactIds: string[]; projection?: string }[] = [];
    let publicLinkBody: Record<string, unknown> | undefined;
    const publicLinkUpdateBodies: Record<string, unknown>[] = [];
    const issuedPublicLinks: ArtifactPublicLinkIssuedV1[] = [];
    const publicShare = { id: 'share-1', subject: { kind: 'artifact', id: 'document' }, expiresAt: null, maxUses: null,
        useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
    const envelopes: ArtifactRecipientKeyEnvelopeCommitInputV1[] = [];
    const recipientSecret = new Uint8Array(32).fill(17);
    const contentPublicKey = x25519.getPublicKey(recipientSecret);
    const signingSecret = new Uint8Array(32).fill(19);
    const signingPublic = ed25519.getPublicKey(signingSecret);
    const signature = signAccountContentKeyBindingV1({
        accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey,
    });
    const fingerprint = verifyAccountContentKeyBindingV1({ accountSigningPublicKey: signingPublic, contentPublicKey, signature })!.contentPublicKeyFingerprint;
    const projection = () => ({ artifactId: 'document', ownerAccountId: 'owner', access, grants });
    const signedRecipient = mode === 'e2ee'
        ? await makeSignedAccountResourceRecipient({ homeId, accountId: 'recipient', recoverySecret: recipientSecret })
        : null;
    const recipientCensus = () => {
        if (!stored) throw new Error('Expected stored Artifact');
        return {
            artifactId: 'document', ownerAccountId: 'owner', access, encryptionMode: mode,
            dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: censusCallerEnvelope ?? stored.dataEncryptionKey,
            provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey ?? null,
            callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey ?? null,
            recipients: grants.length ? [{ recipientAccountId: 'recipient',
                contentKey: { status: 'available', accountSigningPublicKey: encodeHex(signingPublic),
                    contentPublicKey: encodeBase64(contentPublicKey), contentPublicKeySignature: encodeBase64(signature) },
                ...signedRecipient?.projection,
                contentPublicKeyFingerprint: signedRecipient?.verified.bindingFingerprint ?? fingerprint, encryptedDataKey: null, encryptedProvenanceDataKey: null,
                recipientContentPublicKeyFingerprint: null,
            }] : [],
        };
    };
    setRuntimeFetch(async (url, init) => {
        const target = new URL(String(url));
        if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return Response.json({});
        if (target.pathname === '/v1/features' || target.pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
        expect(target.origin).toBe(home.serverUrl);
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
        const shareRecordResponse = await shareRecord.handleFetch(target, init);
        if (shareRecordResponse) return shareRecordResponse;
        requests.push(`${init?.method ?? 'GET'} ${target.pathname}`);
        if (target.pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
        if (target.pathname === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
        if (target.pathname === '/v1/account/encryption/currentness') return Response.json(currentness);
        if (target.pathname === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
            return Response.json({ content: null, version: 0 });
        }
        if (target.pathname === '/v1/public-shares') {
            if (init?.method === 'POST') {
                publicLinkBody = JSON.parse(String(init.body));
                return Response.json({ publicShare, viewerOrigin: 'https://public.example.test' });
            }
            expect(target.searchParams.get('subjectKind')).toBe('artifact');
            expect(target.searchParams.get('subjectId')).toBe('document');
            return Response.json({ publicShares: [publicShare] });
        }
        if (target.pathname === '/v1/public-shares/share-1' && init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            publicLinkUpdateBodies.push(body);
            if (!('activation' in body)) {
                return Response.json({ error: 'public_share_review_key_required' }, { status: 409 });
            }
            return Response.json({ publicShare: { ...publicShare, commentMode: body.commentMode ?? 'open', commentVisibility: body.commentVisibility ?? 'everyone' } });
        }
        if (target.pathname === '/v1/public-shares/share-1' && init?.method === 'DELETE') return Response.json({ success: true });
        if (target.pathname === '/v1/artifacts/storage/usage' && target.searchParams.get('inventory') === 'true')
            return Response.json({ totalBytes: 345, artifactLimitBytes: null, unmeasuredKinds: ['avatars'],
                byKind: { artifacts: 321, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 24, pluginCollections: 0 } });
        if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
            const { id, kind, header, body, dataEncryptionKey, provenance, provenanceDataEncryptionKey } =
                JSON.parse(String(init.body)) as ArtifactCreateRequest;
            stored = { id, header, body, dataEncryptionKey, provenance, provenanceDataEncryptionKey,
                ...projectArtifactStoredKind(kind), ownerAccountId: 'owner', access, encryptionMode: mode, publicAudience: 'none',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
            return Response.json(stored);
        }
        if (target.pathname === '/v1/artifacts/read' && init?.method === 'POST') {
            artifactBatches.push(JSON.parse(String(init.body)));
            const status = unavailableReadStatus;
            if (status !== null) return createArtifactReadBatchHttpResponse(JSON.parse(String(init.body)), artifactId => ({
                artifactId, ok: false, error: 'artifact_content_unavailable', status, retryable: status === 503,
            }));
            return createArtifactReadBatchHttpResponse(JSON.parse(String(init.body)), artifactId => !stored || artifactId !== stored.id && !siblingArtifactIds.includes(artifactId)
                ? { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false }
                : { artifactId, ok: true, artifact: { ...stored, id: artifactId, ownerAccountId: 'owner', access, encryptionMode: mode },
                    recipientCensus: mode === 'plain' ? null : recipientCensus() });
        }
        if (stored && (target.pathname === '/v1/artifacts/document' || siblingArtifactIds.some(id => target.pathname === `/v1/artifacts/${id}`))) {
            if (init?.method === 'POST') {
                artifactUpdateAuthorities.push(new Headers(init.headers).get(AUTHORITY_CEILING_HEADER_V1));
                const input = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
                if (input.expectedHeaderVersion !== stored.headerVersion || input.expectedBodyVersion !== stored.bodyVersion)
                    return Response.json({ success: false, error: 'version-mismatch' });
                if (stored.body) revisions.push({ bodyVersion: stored.bodyVersion!, body: stored.body,
                    createdAt: stored.updatedAt, sizeBytes: decodeBase64(stored.body).byteLength });
                stored = { ...stored, header: input.header!, body: input.body!,
                    provenance: input.provenance ?? stored.provenance,
                    provenanceDataEncryptionKey: input.provenanceDataEncryptionKey ?? stored.provenanceDataEncryptionKey,
                    headerVersion: stored.headerVersion + 1, bodyVersion: stored.bodyVersion! + 1, seq: stored.seq + 1 };
                return Response.json({ success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion });
            }
            if (unavailableReadStatus !== null) return Response.json({ error: 'artifact_content_unavailable' }, { status: unavailableReadStatus });
            return Response.json({ ...stored, id: target.pathname.slice('/v1/artifacts/'.length), ownerAccountId: 'owner', access, encryptionMode: mode });
        }
        if (stored && target.pathname === '/v1/artifacts/document/revisions') return Response.json({ revisions, retentionCount: 10 });
        if (stored && target.pathname === '/v1/artifacts/document/revisions/1') {
            const revision = revisions.find(entry => entry.bodyVersion === 1);
            return revision ? Response.json(revision) : Response.json({ error: 'revision-not-found' }, { status: 404 });
        }
        if (stored && target.pathname === '/v1/artifacts/document/revisions/1/restore') {
            if (restoreQuota) return Response.json(restoreQuota, { status: 413 });
            // The Home puts its own stored bytes of the chosen version back.
            const body = revisions.find(entry => entry.bodyVersion === 1)?.body;
            if (!body) return Response.json({ error: 'revision-not-found' }, { status: 404 });
            const input = JSON.parse(String(init?.body)) as { header: string; provenance?: string;
                provenanceDataEncryptionKey?: string; expectedHeaderVersion: number; expectedBodyVersion: number };
            if (input.expectedHeaderVersion !== stored.headerVersion || input.expectedBodyVersion !== stored.bodyVersion)
                return Response.json({ success: false, error: 'version-mismatch', currentHeaderVersion: stored.headerVersion,
                    currentBodyVersion: stored.bodyVersion, currentHeader: stored.header, currentBody: stored.body });
            revisions.push({ bodyVersion: stored.bodyVersion!, body: stored.body!, createdAt: stored.updatedAt,
                sizeBytes: decodeBase64(stored.body!).byteLength });
            stored = { ...stored, header: input.header, body,
                provenance: input.provenance ?? null,
                provenanceDataEncryptionKey: input.provenanceDataEncryptionKey ?? stored.provenanceDataEncryptionKey,
                headerVersion: stored.headerVersion + 1,
                bodyVersion: stored.bodyVersion! + 1, seq: stored.seq + 1 };
            return Response.json({ success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion });
        }
        if (target.pathname === '/v1/artifacts/document/access/grants') {
            if (grantStatus !== 200) return Response.json({ error: 'not_found' }, { status: grantStatus });
            if (init?.method === 'PUT') {
                const input = JSON.parse(String(init.body)) as { principal: ArtifactAccessGrantRowV1['principal']; accessLevel: ArtifactAccessGrantRowV1['accessLevel'] };
                grants = [{ principal: input.principal, accessLevel: input.accessLevel, createdByAccountId: 'owner', createdAt: 1, display: { name: 'Recipient' } }];
                // A well-formed copy of the key, sealed to a recovery key this device doesn't have.
                if (makeMutationUnreadable && stored) stored = { ...stored, dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                    suite: 'legacy', purpose: 'artifact', dataKey: new Uint8Array(32).fill(21), recipientPublicKey: x25519.getPublicKey(new Uint8Array(32).fill(23)),
                    randomBytes: length => new Uint8Array(length).fill(25) })) };
            }
            if (init?.method === 'DELETE') {
                if (access !== 'owner' && access !== 'admin') return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
                grants = [];
            }
            return Response.json({ ...projection(), ...(init?.method === 'PUT' || init?.method === 'DELETE' ? { changed: true } : {}) });
        }
        if (stored && target.pathname === '/v1/artifacts/document/access/recipients') return Response.json(recipientCensus());
        if (target.pathname === '/v1/artifacts/document/access/key-envelopes') {
            if (envelopeFailures > 0) {
                envelopeFailures--;
                return Response.json({ error: 'database_transaction_timeout', statusCode: 503 }, { status: 503 });
            }
            const input = JSON.parse(String(init?.body)) as ArtifactRecipientKeyEnvelopeCommitInputV1;
            envelopes.push(input);
            return Response.json({ appliedRecipientAccountIds: ['recipient'], skippedRecipientAccountIds: [] });
        }
        throw new Error(`Unexpected sharing HTTP request: ${target.pathname}`);
    });
    const account = await captureLazyActionAccountContext(home.id);
    // The App names this Home by its identity, and shows results only for the Account in view.
    getStorage().setState({ settingsScope: { serverId: account.serverId, accountId: 'owner' } });
    const header = document?.header ?? { title: 'Shared note' };
    const body = document?.body ?? 'note';
    // Seed the HTTP store with canonical bytes; creation compatibility is tested
    // by the existing Artifact tests, independently of the sharing front door.
    if (mode === 'plain') stored = { id: 'document', ownerAccountId: 'owner', access, encryptionMode: mode, publicAudience: 'none',
        header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    else await account.workflowArtifacts.create({ artifactId: 'document', header, body });
    const context = { serverId: home.id, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    return { account, context, executor: createDefaultActionExecutor({ presentUserActionConfirmation: async () => true,
        onPublicLinkIssued: link => { issuedPublicLinks.push(link); } }), requests, artifactBatches, artifactUpdateAuthorities, envelopes, recipientSecret, fingerprint: signedRecipient?.verified.bindingFingerprint ?? fingerprint, issuedPublicLinks,
        publicLinkBody: () => publicLinkBody,
        publicLinkUpdateBodies,
        home, homeId, stored: () => stored!, setAccess: (value: ArtifactCallerAccessV1) => { access = value; },
        setUnavailableReadStatus: (value: 409 | 503) => { unavailableReadStatus = value; },
        setGrantStatus: (value: number) => { grantStatus = value; }, setCensusCallerEnvelope: (value: string) => { censusCallerEnvelope = value; },
        failEnvelopePublications: (count: number) => { envelopeFailures = count; },
        setRestoreQuota: () => { restoreQuota = { error: 'quota_exceeded', budget: 'document', limitBytes: 10, usedBytes: 20 }; },
        makeMutationUnreadable: () => { makeMutationUnreadable = true; } };
}

describe('UI mounted and retained Artifact package custody', () => {
    it('sends the admitted automation ceiling on a Design Artifact update', async () => {
        const header = { v: 1, title: 'Private Design', kind: DESIGN_WORK_ARTIFACT_KIND_V1 };
        const f = await fixture('plain', { header, body: 'old' });
        try {
            const action = createUiArtifactAction(f.account);
            expect(await action({ actionId: 'artifact.update', input: {
                artifactId: 'document', header, body: 'new', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            }, context: { ...f.context, authority: 'account_automation' }, signal: new AbortController().signal }))
                .toMatchObject({ artifactId: 'document', revision: { headerVersion: 2, bodyVersion: 2 } });
            expect(f.artifactUpdateAuthorities).toEqual(['account_automation']);
        } finally { f.account.dispose(); }
    });

    it.each(['plain', 'e2ee'] as const)('opens a %s recipient package once and transfers only the selected retained package', async mode => {
        const home = await upsertAndActivateServer({ serverUrl: `https://packages-${mode}.test`, scope: 'tab' });
        const artifactId = 'mount-design';
        const pathname = `/v1/artifacts/${artifactId}`;
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'recipient' })), 'base64url')}.signature`;
        const recipientSecret = new Uint8Array(32).fill(17);
        const recipientPublicKey = x25519.getPublicKey(recipientSecret);
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(mode === 'plain' ? { token } : { token,
            encryption: { publicKey: encodeBase64(recipientPublicKey), machineKey: encodeBase64(recipientSecret) } });
        getStorage().setState({ settingsScope: { serverId: home.id, accountId: 'recipient' } });
        const dataKey = new Uint8Array(32).fill(7);
        const codec = mode === 'e2ee' ? new ArtifactEncryption(dataKey) : null;
        const dataEncryptionKey = codec ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey,
            randomBytes: length => new Uint8Array(length).fill(31) })) : ARTIFACT_PLAIN_DATA_KEY_MARKER;
        const header = { v: 1, title: 'Private Design', kind: DESIGN_WORK_ARTIFACT_KIND_V1 };
        const packages = await Promise.all([2, 3].map(async version => {
            const bytes = Uint8Array.of(version, 28, 255);
            const blobId = `f3d86e48-5552-4b66-af88-709c083bd13${version}`;
            const body = { blobId, mime: 'image/png', sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) };
            const storedBody = codec ? await codec.encryptBody({ body }) : encodePlainArtifactStoredContent({ body });
            return { blobId, bytes, body: storedBody, content: await sealArtifactBinaryContent(bytes, mode, codec) };
        }));
        const [selected, head] = packages;
        const headArtifact: Artifact = { id: artifactId, ownerAccountId: 'owner', access: 'view', encryptionMode: mode,
            publicAudience: 'none', dataEncryptionKey,
            header: codec ? await codec.encryptHeader(header) : encodePlainArtifactStoredContent(header),
            body: head.body, bodyVersion: 3, headerVersion: 3, seq: 3, createdAt: 1, updatedAt: 3 };
        const requests: string[] = [];
        let grant = true;
        let artifact = headArtifact;
        let revisionRetained = true;
        setRuntimeFetch(async (url, init) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return Response.json({});
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            if (target.pathname === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
            if (target.pathname === '/v1/account/encryption/currentness') return Response.json(mode === 'plain'
                ? createPlainAccountEncryptionCurrentnessFixture()
                : createDataKeyAccountEncryptionCurrentnessFixture({ machineKey: recipientSecret, publicKey: recipientPublicKey }));
            requests.push(target.pathname);
            if (target.pathname === '/v1/artifacts/read')
                return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), id => {
                    expect(id).toBe(artifactId);
                    return { artifactId, ok: true, artifact, recipientCensus: mode === 'plain' ? null : {
                        artifactId, ownerAccountId: 'owner', access: 'view', encryptionMode: mode,
                        dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [],
                    } };
                });
            if (target.pathname === pathname) return Response.json(artifact);
            if (target.pathname === `${pathname}/revisions/2`) return revisionRetained ? Response.json({
                body: selected.body, bodyVersion: 2, createdAt: 2, sizeBytes: decodeBase64(selected.body).length,
            }) : Response.json({ error: 'Artifact not found' }, { status: 404 });
            if (target.pathname === `${pathname}/revisions/1`) return Response.json({ error: 'Artifact not found' }, { status: 404 });
            if (target.pathname === `${pathname}/revisions/4`) return Response.json({ error: 'Not found', method: 'GET' }, { status: 404 });
            for (const candidate of packages) {
                if (target.pathname === `${pathname}/blobs/${candidate.blobId}`) {
                    return grant ? Response.json({ blobId: candidate.blobId, content: candidate.content })
                        : Response.json({ error: 'not_found' }, { status: 404 });
                }
            }
            throw new Error(`Unexpected Artifact package HTTP request: ${target.pathname}`);
        });
        const account = await captureLazyActionAccountContext(home.id);
        const pluginId = 'happier.design';
        const binary = createHostedWebArtifactBinary({ pluginId, accountLifetime: account.accountLifetime });
        const mount = binary.mount();
        const execute = scopedHomeActionExecutor(account.accountLifetime.scope, { hostedArtifactBinary: binary });
        const context = { surface: 'plugin', serverId: home.id, authority: 'present_user',
            actionCaller: { kind: 'plugin', pluginId, occurrenceId: 'fixture', contributionLocalId: 'editor' } } as const;
        const get = { actionId: 'artifact.get' as const, input: { artifactId }, context, signal: new AbortController().signal };
        const read = { kind: 'data' as const, operation: 'artifact.blob.read' as const,
            arguments: [{ artifactId, revision: { headerVersion: 3, bodyVersion: 3 } }] as [{ artifactId: string; revision: { headerVersion: number; bodyVersion: number } }] };
        try {
            const headResult = await execute(get.actionId, get.input, { ...context, signal: get.signal });
            expect(headResult, JSON.stringify(headResult)).toMatchObject({ ok: true, result: { artifact: { artifactId, access: 'view' } } });
            account.dispose();
            expect(decodeBase64(await mount.handle(read))).toEqual(head.bytes);
            expect(requests).toEqual([mode === 'plain' ? pathname : '/v1/artifacts/read', `${pathname}/blobs/${head.blobId}`]);
            expect(await execute(get.actionId, { artifactId, revision: read.arguments[0].revision }, context)).toMatchObject({ ok: true });
            grant = false;
            await expect(mount.handle(read)).rejects.toThrow();
            expect(requests.at(-1)).toBe(`${pathname}/blobs/${head.blobId}`);
            grant = true;
            requests.length = 0;
            const retained = { headerVersion: 2, bodyVersion: 2 };
            const admitted = { headerVersion: 3, bodyVersion: 2 };
            const retainedRead = { ...read, arguments: [{ artifactId, revision: admitted }] as typeof read.arguments };
            expect(await execute(get.actionId, { artifactId, revision: retained }, { ...context, signal: get.signal }))
                .toMatchObject({ ok: true, result: { artifact: { artifactId, revision: admitted, body: { blobId: selected.blobId } } } });
            const native = binary.mountedReader();
            await expect(native.read({ artifactId, revision: retained })).rejects.toMatchObject({ code: 'artifact_blob_stage_unavailable' });
            await expect(native.read(retainedRead.arguments[0])).resolves.toEqual(selected.bytes);
            await expect(mount.handle(retainedRead)).rejects.toThrow();
            expect(requests.filter(path => path.includes('/revisions') || path.includes('/blobs'))).toEqual([
                `${pathname}/revisions/2`, `${pathname}/blobs/${selected.blobId}`,
            ]);
            expect(await execute(get.actionId, { artifactId, revision: retained }, context)).toMatchObject({ ok: true });
            await native.releaseRead(retainedRead.arguments[0]);
            await expect(native.read(retainedRead.arguments[0])).rejects.toMatchObject({ code: 'artifact_blob_stage_unavailable' });
            expect(await execute(get.actionId, { artifactId, revision: { ...retained, headerVersion: 4 } }, context))
                .toMatchObject({ ok: false, errorCode: 'artifact_revision_unavailable' });
            expect(await execute(get.actionId, { artifactId, revision: { ...retained, bodyVersion: 1 } }, context))
                .toMatchObject({ ok: false, errorCode: 'artifact_revision_unavailable' });
            requests.length = 0;
            const revisionAccount = await captureLazyActionAccountContext(home.id);
            const opened = vi.fn();
            try {
                const action = createUiArtifactAction(revisionAccount);
                expect(await action({ ...get, input: { artifactId, revision: retained },
                    context: { ...context, artifactBinaryTransfer: { opened } } }))
                    .toMatchObject({ artifact: { revision: admitted } });
                expect(opened.mock.calls).toEqual([[artifactId, selected.bytes, {}]]);
                expect(requests.filter(path => path.includes('/revisions') || path.includes('/blobs'))).toEqual([
                    `${pathname}/revisions/2`, `${pathname}/blobs/${selected.blobId}`,
                ]);
            } finally { revisionAccount.dispose(); }
            requests.length = 0;
            const scope = { serverId: home.id, accountId: 'recipient' };
            const reference = InteractionTransientQuestionArtifactReferenceV1Schema.parse({
                artifactId, bodyVersion: 2, description: 'The saved attachment',
            });
            artifact = { ...headArtifact, body: selected.body, bodyVersion: 2, updatedAt: 2 };
            const openReference = () => readArtifactViewThroughAction(reference.artifactId, scope, get.signal,
                { bodyVersion: reference.bodyVersion });
            await expect(openReference()).resolves.toMatchObject({ artifact: { bodyVersion: 2 }, binaryBytes: selected.bytes });

            artifact = headArtifact;
            requests.length = 0;
            const view = await openReference();
            expect(view).toMatchObject({ artifact: { bodyVersion: 2, body: { blobId: selected.blobId } },
                latest: { headerVersion: 3, bodyVersion: 3, body: { blobId: head.blobId } }, savedAt: 2, binaryBytes: selected.bytes });
            expect(requests).toEqual([
                pathname, `${pathname}/revisions/2`, `${pathname}/blobs/${selected.blobId}`,
            ]);
            const [{ useQuestionArtifactImage }, { renderHook }] = await Promise.all([
                import('@/components/tools/renderers/workflow/useQuestionArtifactImage'),
                import('@/dev/testkit/hooks/renderHook'),
            ]);
            const firstImage = await renderHook(() => useQuestionArtifactImage(home.id, reference));
            try {
                await vi.waitFor(() => expect(firstImage.getCurrent()).toMatchObject({ phase: 'ready' }));
            } finally { await firstImage.unmount(); }
            revisionRetained = false;
            const reopenedImage = await renderHook(() => useQuestionArtifactImage(home.id, reference));
            try {
                await vi.waitFor(() => expect(reopenedImage.getCurrent()).toMatchObject({ phase: 'unavailable' }));
            } finally { await reopenedImage.unmount(); }
            requests.length = 0;
            await expect(openReference()).rejects.toMatchObject({ code: 'artifact_revision_unavailable' });
            expect(requests).toEqual([pathname, `${pathname}/revisions/2`]);

            requests.length = 0;
            await expect(readArtifactViewThroughAction(artifactId, scope, get.signal, { bodyVersion: 4 }))
                .rejects.toMatchObject({ code: 'artifact_revision_unavailable' });
            expect(requests).toEqual([pathname, `${pathname}/revisions/4`]);
        } finally {
            mount.dispose();
            account.dispose();
        }
    });
});

describe('UI Artifact sharing Action front door', () => {
    it.each([
        [409, 'artifacts.contentUnavailable'],
        [503, 'common.unavailable'],
    ] as const)('presents an unavailable shared Artifact with HTTP status %i', async (status, messageKey) => {
        const { resolveActionExecutionFailureMessage } = await import('./resolveActionExecutionFailureMessage');
        const { t } = await import('@/text');
        const f = await fixture('plain');
        try {
            f.setUnavailableReadStatus(status);
            const result = await f.executor.execute('artifact.get', { artifactId: 'document' }, f.context);
            expect(result).toMatchObject({ ok: false, errorCode: 'artifact_content_unavailable' });
            expect(resolveActionExecutionFailureMessage(result, 'Fallback')).toBe(t(messageKey));
        } finally { f.account.dispose(); }
    });

    it('opens a granted Review title in the registered recipient source and emits no item for a nongrantee', async () => {
        const title = 'Sealed title for the requested reviewer';
        const body = JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [{ ordinal: 1, state: 'completed',
            startedAt: 1, finishedAt: 2, reviewerIds: ['reviewer'], runs: [] }] }));
        const f = await fixture('e2ee', { header: { kind: 'review.v1', v: 1, reviewId: 'document', title }, body });
        try {
            const granted = await f.executor.execute('artifact.access.grants.set', {
                artifactId: 'document', principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view',
            }, f.context);
            if (!granted.ok) throw new Error(JSON.stringify(granted));
            expect(granted).toMatchObject({ ok: true, result: { changed: true } });
            const recipientEnvelope = f.envelopes.at(-1)?.recipientKeyEnvelopes[0];
            expect(recipientEnvelope).toBeDefined();
            if (!recipientEnvelope) throw new Error('Expected the committed recipient key envelope');
            const stored = { ...f.stored(), access: 'view' as const, dataEncryptionKey: recipientEnvelope.encryptedDataKey,
                provenanceDataEncryptionKey: recipientEnvelope.encryptedProvenanceDataKey ?? null };
            expect(stored.header).not.toContain(title);

            // Start a distinct recipient Account context: only its retained key pair
            // and its grant envelope are available to the real Artifact opener.
            const recipientHome = f.home;
            f.account.dispose();

            const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'recipient' })), 'base64url')}.signature`;
            vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue({ token, secret: encodeBase64(f.recipientSecret, 'base64url') });
            await setActiveServer({ serverId: recipientHome.id, scope: 'tab' });
            const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({
                secret: f.recipientSecret, homeId: f.homeId, accountId: 'recipient',
            });
            getStorage().setState({ settingsScope: { serverId: recipientHome.id, accountId: 'recipient' } });
            let hasReviewGrant = true;
            const review = { reviewId: 'document', createdAt: 1, updatedAt: 2, projectSourceId: null, workflowId: null,
                subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
                startedAt: 1, finishedAt: 2, counts: { total: 2, needsDecision: 2 }, needsYou: {
                    reviewId: 'document', roundOrdinal: 1, reason: 'review_needs_you', needsYou: true,
                    requestedVerdict: true, pendingDecisions: true, canSubmitVerdict: true } } as const;
            const recipientReads: unknown[] = [];
            const { needsYou, ...reviewDetail } = review;
            const { body: _body, ...storedHeader } = projectArtifactBoundaryReadRow(stored);
            const headerArtifact = ArtifactHttpHeaderReadV1Schema.parse(storedHeader);
            setRuntimeFetch(async (url, init) => {
                const target = new URL(String(url));
                if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return Response.json({});
                if (target.pathname === '/v1/features' || target.pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                expect(target.origin).toBe(recipientHome.serverUrl);
                expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
                if (target.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
                if (target.pathname === '/v1/account/encryption/currentness') return Response.json(currentness);
                if (target.pathname === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
                    return Response.json({ content: null, version: 0 });
                }
                if (target.pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
                if (target.pathname === '/v1/reviews/get' && init?.method === 'POST') {
                    expect(target.searchParams.get(REVIEW_GET_HEADER_ARTIFACT_QUERY_V1)).toBe('true');
                    expect(JSON.parse(String(init.body))).toEqual({ reviewId: 'document' });
                    return Response.json(ReviewGetHttpResponseV1Schema.parse({
                        review: reviewDetail, human: { reviewId: review.reviewId, roundOrdinal: needsYou.roundOrdinal, requests: [], verdicts: [], needsYou }, headerArtifact,
                    }));
                }
                if (target.pathname === '/v1/artifacts/read' && init?.method === 'POST') {
                    const input: unknown = JSON.parse(String(init.body));
                    recipientReads.push(input);
                    return createArtifactReadBatchHttpResponse(input, artifactId => ({ artifactId, ok: true,
                        artifact: stored, recipientCensus: null }));
                }
                throw new Error(`Unexpected recipient request: ${target.pathname}`);
            });
            const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => true });
            const context = { ...f.context, serverId: recipientHome.id };
            expect(JSON.stringify(review)).not.toContain(title);
            // Review permission facts are the host transport boundary. The source,
            // Action admission, Account binding and Artifact cryptography stay real.
            const actions = { execute: async (id: Parameters<typeof executor.execute>[0], input: unknown) => {
                if (id === 'reviews.list') return { items: hasReviewGrant ? [review] : [], cursor: null };
                const result = await executor.execute(id, input, context);
                if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
                return result.result;
            } } as unknown as PluginServices['actions'];
            const kit = await createRegisteredReviewSourceTestkit(actions);
            const input = { v: 1, instance: { v: 1, instance: { source: { pluginId: 'happier.triage', localId: 'reviews' },
                sourceInstanceId: 'f2494c84-85b6-4c0c-a99a-9a36765ed07e' }, binding: { purpose: 'reviews', source: 'accountData' },
                localInstanceKey: 'reviews', configuration: { v: 1, token: 'happier-reviews-v1' } } };
            try {
                await expect(kit.invokeAction('test-read', input)).resolves.toMatchObject({ items: [{
                    title, reason: 'review_needs_you', resolved: false,
                    localRef: { kindId: 'review', collisionScope: 'reviews', entryId: 'document' },
                }] });
                expect(recipientReads).toEqual([{ artifactIds: ['document'], projection: 'headers' }]);
                const detail = await executor.execute('review.get', { reviewId: 'document', includeHeaderArtifact: true }, context);
                expect(detail).toMatchObject({ ok: true, result: { reviewHeader: { title } } });
                if (detail.ok) expect(detail.result).not.toHaveProperty('headerArtifact');
                expect(recipientReads).toHaveLength(1);
                hasReviewGrant = false;
                await expect(kit.invokeAction('test-read', input)).resolves.toMatchObject({ items: [] });
                expect(recipientReads).toHaveLength(1);
            } finally { await kit.dispose(); }
        } finally { f.account.dispose(); }
    });

    it.each([{ mode: 'plain', rows: 3 }, { mode: 'e2ee', rows: 1 }] as const)('reads Review attention and source titles from $mode headers ($rows rows), opening a body only on demand', async ({ mode, rows }) => {
        const ids = Array.from({ length: rows }, (_, index) => index === 0 ? 'document' : `document-${index}`);
        const f = await fixture(mode, { header: { kind: 'review.v1', v: 1, reviewId: 'document', title: 'Recipient Review' }, body: 'private Review body' }, ids.slice(1));
        const review = { reviewId: 'document', createdAt: 1, updatedAt: 2, projectSourceId: null, workflowId: null,
            subjectKind: 'comparison', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1,
            startedAt: 1, finishedAt: 2, counts: { total: 1, needsDecision: 1 }, needsYou: {
                reviewId: 'document', roundOrdinal: 1, reason: 'review_needs_you', needsYou: true,
                requestedVerdict: true, pendingDecisions: true, canSubmitVerdict: true } } as const;
        // Review host Actions cross the plugin boundary; Artifact Actions execute
        // their real admission, Account transport and plain/E2EE header codecs.
        const sourceContext = { signal: new AbortController().signal, services: { actions: { execute: async (id: Parameters<typeof f.executor.execute>[0], input: unknown) => {
            if (id === 'reviews.list') return { items: ids.map(reviewId => ({ ...review, reviewId, needsYou: { ...review.needsYou, reviewId } })), cursor: null };
            if (id === 'review.get') return { review, human: { needsYou: review.needsYou } };
            const result = await f.executor.execute(id, input, f.context);
            if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
            return result.result;
        } } } } as unknown as Parameters<typeof readReviewAttentionV1>[1];
        const instance = { v: 1, instance: { source: { pluginId: 'happier.triage', localId: 'reviews' },
            sourceInstanceId: 'f2494c84-85b6-4c0c-a99a-9a36765ed07e' }, binding: { purpose: 'reviews', source: 'accountData' },
            localInstanceKey: 'reviews', configuration: { v: 1, token: 'happier-reviews-v1' } } as const;
        try {
            f.requests.length = 0; f.artifactBatches.length = 0;
            expect(await readReviewAttentionV1({ v: 1, instance }, sourceContext)).toMatchObject({ items: ids.map(() => ({ title: 'Recipient Review' })) });
            expect(f.artifactBatches).toEqual([{ artifactIds: ids, projection: 'headers' }]);
            expect(await readOneReviewAttentionV1('document', sourceContext)).toMatchObject({ title: 'Recipient Review' });
            const localRef = { kindId: 'review', collisionScope: 'reviews', entryId: 'document' } as const;
            expect(await getReviewV1({ v: 1, instance, localRef }, sourceContext)).toMatchObject({ snapshot: { title: 'Recipient Review' } });
            expect(await scanReviewsV1({ v: 1, instance, page: { kind: 'initial', limit: rows } }, sourceContext))
                .toMatchObject({ observations: ids.map(() => ({ snapshot: { title: 'Recipient Review' } })) });
            expect(f.requests.filter(path => path === 'GET /v1/artifacts/document')).toEqual([]);
            expect(f.artifactBatches.filter(batch => batch.projection !== 'headers')).toEqual([]);
            expect(f.artifactBatches.length).toBeGreaterThan(0);
            expect(f.requests.filter(path => path === 'GET /v1/artifacts')).toEqual([]);
            expect(await f.executor.execute('artifact.get', { artifactId: 'document' }, f.context))
                .toMatchObject({ ok: true, result: { artifact: { body: 'private Review body' } } });
            expect(f.requests.some(path => path === 'GET /v1/artifacts/document')
                || f.artifactBatches.some(batch => batch.projection !== 'headers')).toBe(true);
        } finally { f.account.dispose(); }
    });

    it('retries a transient grant-time envelope refusal so the recipient reads without an owner reopen', async () => {
        const f = await fixture('e2ee');
        try {
            f.failEnvelopePublications(1);
            f.requests.length = 0;
            await expect(f.executor.execute('artifact.access.grants.set', {
                artifactId: 'document', principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view',
            }, f.context)).resolves.toMatchObject({ ok: true, result: { changed: true } });
            // Recipient transport exposes only a successfully published envelope. No
            // grantor read or other operation repairs the grant after it completes.
            const encryption = await Encryption.create(f.recipientSecret);
            const opened = await fetchArtifactWithBodyFromApi({ credentials: { token: 'recipient-token' }, encryption,
                artifactId: 'document', artifactDataKeys: new Map(), prepareRecipientKeys: false,
                request: async (path) => {
                    expect(path).toBe('/v1/artifacts/document');
                    const envelope = f.envelopes.at(-1)?.recipientKeyEnvelopes[0];
                    return envelope ? Response.json({ ...f.stored(), access: 'view', dataEncryptionKey: envelope.encryptedDataKey,
                        provenanceDataEncryptionKey: envelope.encryptedProvenanceDataKey ?? null })
                        : Response.json({ error: 'artifact_content_unavailable' }, { status: 409 });
                } });
            expect(opened).toMatchObject({ title: 'Shared note', body: 'note', access: 'view' });
            expect(f.requests.filter(path => path === 'PUT /v1/artifacts/document/access/grants')).toHaveLength(1);
            expect(f.requests.filter(path => path === 'POST /v1/artifacts/document/access/key-envelopes')).toHaveLength(2);
        } finally { f.account.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('reads fresh %s exposure without body acquisition, recipient preparation or publication', async mode => {
        const f = await fixture(mode);
        const notifications: string[][] = [];
        const stop = getStorage().subscribe((next, previous) => {
            if (next.artifacts !== previous.artifacts) notifications.push(Object.keys(next.artifacts));
        });
        try {
            f.requests.length = 0;
            const envelopeCount = f.envelopes.length;
            expect(await f.account.readArtifactExposure('document')).toMatchObject({
                grants: { access: 'owner', grants: [] }, publicShares: { publicShares: [expect.objectContaining({ id: 'share-1' })] },
            });
            expect(f.requests).toEqual(['GET /v1/artifacts/document/access/grants', 'GET /v1/public-shares']);
            f.setAccess('edit');
            f.requests.length = 0;
            expect(await f.account.readArtifactExposure('document')).toMatchObject({ grants: { access: 'edit' }, publicShares: null });
            expect(f.requests).toEqual(['GET /v1/artifacts/document/access/grants']);
            f.setGrantStatus(404);
            await expect(f.account.readArtifactExposure('document')).rejects.toMatchObject({ code: 'artifact_access_unavailable' });
            f.setGrantStatus(200);
            f.setAccess('owner');
            expect(await f.account.readArtifactExposure('document')).toMatchObject({ grants: { access: 'owner' }, publicShares: { publicShares: expect.any(Array) } });
            expect(f.envelopes).toHaveLength(envelopeCount);
            expect(notifications).toEqual([]);
        } finally { stop(); f.account.dispose(); }
    });

    it('projects authored Home size from the captured Account headers without rewriting saved intent', async () => {
        const f = await fixture('plain');
        try {
            const homeId = buildHomeHubArtifactIdV1('owner');
            const definition: WidgetDefinitionV1 = { v: 1, id: 'authored', name: 'Authored',
                sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' },
                body: { kind: 'html', source: { v: 1, entrypoint: 'index.html',
                    files: { 'index.html': { mime: 'text/html', contentBase64: 'PGgxPkhlbGxvPC9oMT4=' } } } },
                inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
                provenance: { source: { kind: 'authored' } } };
            const instance = { v: 1 as const, id: 'copy', definition: { kind: 'artifact' as const, artifactId: definition.id }, bindings: {} };
            const duplicate = { ...instance, id: 'copy-again' };
            const layout = { v: 1, order: [instance.id, duplicate.id], hidden: [], items: [
                { kind: 'widget', instance, size: 'medium', frameStyle: 'plain' },
                { kind: 'widget', instance: duplicate, size: 'medium', frameStyle: 'plain' },
            ] };
            const headerIds: string[] = [];
            const row = (id: string, header: Readonly<Record<string, unknown>>, body?: string) => ({ id,
                header: encodePlainArtifactStoredContent(header), ...(body ? { body: encodePlainArtifactStoredContent({ body }) } : {}),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
                publicAudience: 'none',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            const requests: string[] = [];
            let mixedInstalledPlacement = false;
            setRuntimeFetch(async (url, init) => {
                const target = new URL(String(url));
                if (target.pathname === '/v1/artifacts/read' && init?.method === 'POST') {
                    const input = JSON.parse(String(init.body));
                    expect(input.projection).toBe('headers');
                    return createArtifactReadBatchHttpResponse(input, id => {
                        headerIds.push(id);
                        expect(id).toBe(definition.id);
                        return { artifactId: id, ok: true, artifact: row(id, buildWidgetDefinitionArtifactHeaderV1(definition)) };
                    });
                }
                expect(init?.method ?? 'GET').toBe('GET');
                requests.push(target.pathname);
                if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return Response.json({});
                if (target.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (target.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (target.pathname === '/v1/artifacts/authored') return Response.json(row('authored',
                    buildWidgetDefinitionArtifactHeaderV1(definition), JSON.stringify(definition)));
                if (target.pathname === '/v1/artifacts/authored/access/grants') return Response.json({
                    artifactId: 'authored', ownerAccountId: 'owner', access: 'owner', grants: [],
                });
                if (target.pathname === `/v1/artifacts/${homeId}`) return Response.json(row(homeId,
                    { kind: HOME_HUB_ARTIFACT_KIND_V1, v: 1 }, JSON.stringify(mixedInstalledPlacement ? { ...layout,
                        items: [...layout.items, { kind: 'widget', instance: { v: 1, id: 'installed-copy',
                            definition: { kind: 'installed', surface: { pluginId: 'acme.tools', localId: 'glance' } }, bindings: {} } }],
                    } : layout)));
                throw new Error(`unexpected_home_request:${target.pathname}`);
            });
            const result = await f.executor.execute('home.hub.layout.get', {}, f.context);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
                layout, sections: expect.arrayContaining([instance, duplicate].map(copy =>
                    expect.objectContaining({ id: copy.id, size: 'wide', frameStyle: 'plain' }))),
            } });
            expect({ headerIds, bodyReads: requests.filter(path => path === '/v1/artifacts/authored') })
                .toEqual({ headerIds: [definition.id], bodyReads: [] });
            expect(requests).not.toContain('/v1/artifacts');
            mixedInstalledPlacement = true;
            const installed = { v: 1, id: 'installed-copy',
                definition: { kind: 'installed', surface: { pluginId: 'acme.tools', localId: 'glance' } }, bindings: {} };
            const mixed = await f.executor.execute('home.hub.layout.get', {}, f.context);
            expect(mixed).toMatchObject({ ok: true, result: {
                layout: { ...layout, items: [...layout.items, { kind: 'widget', instance: installed }] },
                sections: expect.arrayContaining([
                    ...[instance, duplicate].map(copy => expect.objectContaining({ id: copy.id, size: 'wide', frameStyle: 'plain' })),
                    expect.objectContaining({ id: installed.id, instance: installed, size: 'medium' }),
                ]),
            } });
            expect({ headerIds, bodyReads: requests.filter(path => path === '/v1/artifacts/authored') })
                .toEqual({ headerIds: [definition.id, definition.id], bodyReads: [] });
        } finally { f.account.dispose(); }
    });
    it.each(['widget-area-layout.v1', 'home-hub-layout.v1'])('refuses public publication of %s before transport', async kind => {
        const f = await fixture('plain', { header: { kind }, body: '{}' });
        try {
            expect(await f.executor.execute('artifact.public_link.create', { artifactId: 'document' }, {
                ...f.context, presentUserConfirmation: { actionId: 'artifact.public_link.create' },
            })).toMatchObject({ ok: false, errorCode: 'artifact_kind_not_shareable' });
            expect(f.requests.some(request => request.startsWith('POST /v1/public-shares'))).toBe(false);
        } finally { f.account.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('returns, lists and revokes %s public links without sending secrets to the captured Home', async mode => {
        const f = await fixture(mode, { header: { title: 'Public note' }, body: 'note' });
        try {
            const created = await f.executor.execute('artifact.public_link.create', { artifactId: 'document' }, {
                ...f.context, presentUserConfirmation: { actionId: 'artifact.public_link.create' },
            });
            expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { publicShare: { id: 'share-1' } } });
            expect(created).not.toHaveProperty('result.url');
            expect(f.issuedPublicLinks).toHaveLength(1);
            const url = f.issuedPublicLinks[0]!.url;
            const parsed = new URL(url);
            const local = { url, lookupId: parsed.pathname.split('/').at(-1)!, secret: new URLSearchParams(parsed.hash.slice(1)).get('k')! };
            expect(local.url).toBe(`https://public.example.test/s/${local.lookupId}#k=${local.secret}`);
            expect(local.secret).toBeTruthy();
            expect(JSON.stringify(created)).not.toContain(local.secret);
            expect(JSON.stringify(f.publicLinkBody())).not.toContain(local.secret);
            if (mode === 'e2ee') expect(openPublicShareDataKeyV1({ encryptedDataKey: String(f.publicLinkBody()!.encryptedDataKey), secret: local.secret })).toHaveLength(32);
            else expect(f.publicLinkBody()).not.toHaveProperty('encryptedDataKey');
            const beforeManagement = f.requests.length;
            const beforeBatches = f.artifactBatches.length;
            expect(await f.executor.execute('artifact.public_link.list', { artifactId: 'document' }, {
                ...f.context, presentUserConfirmation: { actionId: 'artifact.public_link.list' },
            })).toMatchObject({ ok: true, result: { publicShares: [{ id: 'share-1' }] } });
            // Answer the native prompt while exercising its real subject reader.
            vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
            expect(await createDefaultActionExecutor().execute('artifact.public_link.revoke', {
                artifactId: 'document', shareId: 'share-1',
            }, f.context)).toMatchObject({ ok: true, result: { revoked: true } });
            expect(f.requests.slice(beforeManagement)).toContain('DELETE /v1/public-shares/share-1');
            const fullGets = f.requests.slice(beforeManagement).filter(request => request === 'GET /v1/artifacts/document');
            const fullBatches = f.artifactBatches.slice(beforeBatches).filter(batch => batch.projection !== 'headers');
            expect(fullGets.length + fullBatches.length).toBe(0);
            expect(f.artifactBatches.slice(beforeBatches)).toEqual([
                { artifactIds: ['document'], projection: 'headers' }, // List
                { artifactIds: ['document'], projection: 'headers' }, // Confirmation subject
                { artifactIds: ['document'], projection: 'headers' }, // Revoke
            ]);
        } finally { f.account.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('lists retained bodies, restores a kind-coherent %s workflow and reads storage usage on the captured Home', async (mode) => {
        const definition = validateWorkflowDefinition({ version: 1,
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            blocks: ['Retained work'],
        }).normalizedDefinition!;
        const originalBody = JSON.stringify({ kind: 'workflow-definition.v1', definition });
        const header = { kind: 'workflow-definition.v1', definitionId: 'document', revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title: 'Workflow' } };
        const f = await fixture(mode, { header, body: originalBody });
        try {
            const nextHeader = { ...header, metadata: { title: 'Current title' }, revision: { headerVersion: 2, bodyVersion: 2 } };
            const nextBody = JSON.stringify({ kind: 'workflow-definition.v1', definition: { ...definition,
                blocks: definition.blocks.map(block => ({ ...block, name: 'Current body' })) } });
            await expect(f.account.workflowArtifacts.update({ artifactId: 'document', expectedRevision: header.revision,
                header: nextHeader, body: nextBody })).resolves.toEqual({ ok: true, revision: nextHeader.revision });
            const listed = await f.executor.execute('artifact.revisions.list', { artifactId: 'document' }, f.context);
            expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true, result: { artifactId: 'document', retentionCount: 10,
                revisions: [{ bodyVersion: 1, body: originalBody, createdAt: 1 }] } });
            await expect(f.executor.execute('storage.inventory.read', {}, f.context)).resolves.toEqual({ ok: true,
                result: { totalBytes: 345, artifactLimitBytes: null, unmeasuredKinds: ['avatars'],
                    byKind: { artifacts: 321, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 24, pluginCollections: 0 } } });
            await expect(f.executor.execute('artifact.revisions.restore', { artifactId: 'document', bodyVersion: 1,
                expectedRevision: nextHeader.revision }, f.context)).resolves.toEqual({ ok: true,
                result: { artifactId: 'document', revision: { headerVersion: 3, bodyVersion: 3 } } });
            const restored = await f.account.workflowArtifacts.read('document');
            expect(restored).toMatchObject({ body: originalBody, header: withArtifactExcerptV1({ ...nextHeader, previewSteps: ['Retained work'],
                revision: { headerVersion: 3, bodyVersion: 3 } }, originalBody), revision: { headerVersion: 3, bodyVersion: 3 } });
            await expect(f.executor.execute('artifact.access.grants.set', { artifactId: 'document',
                principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view' }, f.context))
                .resolves.toMatchObject({ ok: true, result: { changed: true } });
            expect(getStorage().getState().artifacts['document']).toMatchObject({ body: originalBody, headerVersion: 3, bodyVersion: 3 });
            const stale = await f.executor.execute('artifact.revisions.restore', { artifactId: 'document', bodyVersion: 1,
                expectedRevision: nextHeader.revision }, f.context);
            expect(stale).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
            f.setRestoreQuota();
            await expect(f.executor.execute('artifact.revisions.restore', { artifactId: 'document', bodyVersion: 1,
                expectedRevision: { headerVersion: 3, bodyVersion: 3 } }, f.context)).resolves.toMatchObject({ ok: false,
                errorCode: 'quota_exceeded', details: { budget: 'document', limitBytes: 10, usedBytes: 20 } });
            expect(f.stored()).toMatchObject({ headerVersion: 3, bodyVersion: 3 });
        } finally { f.account.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('lists, grants and removes %s documents on the captured Home', async (mode) => {
        const f = await fixture(mode);
        try {
            const principal = { kind: 'account', accountId: 'recipient' } as const;
            const listed = await f.executor.execute('artifact.access.grants.list', { artifactId: 'document' }, f.context);
            expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true, result: { grants: [] } });
            await expect(f.executor.execute('artifact.access.grants.set', { artifactId: 'document', principal, accessLevel: 'edit' }, f.context))
                .resolves.toMatchObject({ ok: true, result: { changed: true, grants: [{ principal, accessLevel: 'edit' }] } });
            await expect(f.executor.execute('artifact.access.grants.list', { artifactId: 'document' }, f.context))
                .resolves.toMatchObject({ ok: true, result: { grants: [{ principal, accessLevel: 'edit' }] } });
            if (mode === 'plain') {
                expect(f.stored().dataEncryptionKey).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
                expect(f.envelopes).toEqual([]);
                expect(f.requests.some((path) => path.endsWith('/recipients'))).toBe(false);
            } else {
                const encryption = (await f.account.resolveAccountEncryption()).encryption!;
                const [documentKey] = await encryption.decryptEncryptionKeys([f.stored().dataEncryptionKey], { dataKeyPurpose: 'artifact' });
                expect(f.envelopes.length).toBeGreaterThan(0);
                for (const input of f.envelopes) {
                    expect(input.expectedDataEncryptionKey).toBe(f.stored().dataEncryptionKey);
                    const recipient = input.recipientKeyEnvelopes[0]!;
                    expect(recipient.recipientContentPublicKeyFingerprint).toBe(f.fingerprint);
                    expect(await (await Encryption.create(f.recipientSecret)).decryptEncryptionKey(recipient.encryptedDataKey, { dataKeyPurpose: 'artifact' })).toEqual(documentKey);
                }
            }
            await expect(f.executor.execute('artifact.access.grants.remove', { artifactId: 'document', principal }, f.context))
                .resolves.toMatchObject({ ok: true, result: { changed: true, grants: [] } });
        } finally { f.account.dispose(); }
    });

    it('allows grantee roster reads and preserves the Home refusal to remove access', async () => {
        const f = await fixture('plain');
        try {
            f.setAccess('edit');
            await expect(f.executor.execute('artifact.access.grants.list', { artifactId: 'document' }, f.context))
                .resolves.toMatchObject({ ok: true, result: { access: 'edit' } });
            const principal = { kind: 'account', accountId: 'recipient' } as const;
            for (const action of ['artifact.access.grants.set', 'artifact.access.grants.remove'] as const) {
                await expect(f.executor.execute(action, { artifactId: 'document', principal, ...(action.endsWith('.set') ? { accessLevel: 'view' } : {}) }, f.context))
                    .resolves.toMatchObject({ ok: false, error: 'artifact_access_forbidden' });
            }
            expect(f.requests.filter((path) => /^(PUT|DELETE) .*\/access\/grants$/.test(path)))
                .toEqual(['DELETE /v1/artifacts/document/access/grants']);
        } finally { f.account.dispose(); }
    });

    it.each([
        { header: { title: 'Notes' }, body: 'Ordinary private notes' },
        { header: { kind: 'role.v1', name: 'Builder' }, body: JSON.stringify({ name: 'Builder', instructions: 'Build', runsAs: { kind: 'session' }, workspaceWrites: 'allow', secondOpinion: 'off', enabled: true }) },
        { header: { kind: 'launch-profile.v1', profileId: 'deploy', name: 'Deploy' }, body: JSON.stringify({ kind: 'launch-profile.v1', profile: { v: 2, id: 'deploy', name: 'Deploy', createdAt: 1, updatedAt: 1 }, secretBindings: {} }) },
    ])('shares a valid $header.kind document through its canonical adapter', async (document) => {
        const f = await fixture('plain', document);
        try {
            await expect(f.executor.execute('artifact.access.grants.set', {
                artifactId: 'document', principal: { kind: 'team', teamId: 'team' }, accessLevel: 'view',
            }, f.context)).resolves.toMatchObject({ ok: true, result: { changed: true } });
        } finally { f.account.dispose(); }
    });

    it.each([
        { header: { kind: 'workflow-definition.v1', definitionId: 'document',
            revision: { headerVersion: 9, bodyVersion: 9 }, metadata: { title: 'Stale workflow' } }, body: 'notes' },
        { header: { kind: 'launch-profile.v1', profileId: 'deploy', name: 'Deploy' }, body: JSON.stringify({ kind: 'launch-profile.v1', profile: {
            v: 2, id: 'deploy', name: 'Deploy', createdAt: 1, updatedAt: 1,
            extraEnvironmentVariables: [{ name: 'TOKEN', value: 'secret', isSecret: true }],
        }, secretBindings: {} }) },
    ])('refuses an unshareable $header.kind document before granting access', async (document) => {
        const f = await fixture('plain', document);
        try {
            await expect(f.executor.execute('artifact.access.grants.set', {
                artifactId: 'document', principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view',
            }, f.context)).resolves.toMatchObject({ ok: false, error: 'artifact_kind_not_shareable' });
            expect(f.requests.filter((path) => path === 'PUT /v1/artifacts/document/access/grants')).toEqual([]);
        } finally { f.account.dispose(); }
    });

    it('degrades only sharing when the captured Home has no grant route', async () => {
        const f = await fixture('plain');
        try {
            f.setGrantStatus(404);
            await expect(f.executor.execute('artifact.access.grants.list', { artifactId: 'document' }, f.context))
                .resolves.toMatchObject({ ok: false, error: 'artifact_access_unavailable' });
            expect(await f.account.workflowArtifacts.read('document')).toMatchObject({ artifactId: 'document' });
        } finally { f.account.dispose(); }
    });

    it('refuses preparing an encrypted key after the census caller envelope changed', async () => {
        const f = await fixture('e2ee');
        try {
            // A well-formed copy of another key.
            f.setCensusCallerEnvelope(encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'artifact',
                dataKey: new Uint8Array(32).fill(21), recipientPublicKey: x25519.getPublicKey(new Uint8Array(32).fill(23)),
                randomBytes: length => new Uint8Array(length).fill(25) })));
            await expect(f.executor.execute('artifact.access.grants.set', {
                artifactId: 'document', principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view',
            }, f.context)).resolves.toMatchObject({ ok: false, error: 'artifact_data_key_changed' });
            expect(f.envelopes).toEqual([]);
            expect(f.requests.filter((path) => path === 'PUT /v1/artifacts/document/access/grants')).toEqual([]);
        } finally { f.account.dispose(); }
    });

    it('reports a share as failed when this device cannot open the key the recipient needs', async () => {
        const f = await fixture('e2ee');
        try {
            f.makeMutationUnreadable();
            // The grant is committed, but the recipient has no key and can't open the item.
            const principal = { kind: 'account', accountId: 'recipient' } as const;
            await expect(f.executor.execute('artifact.access.grants.set', {
                artifactId: 'document', principal, accessLevel: 'view',
            }, f.context)).resolves.toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
            expect(f.envelopes).toEqual([]);
            f.setAccess('admin');
            await expect(f.executor.execute('artifact.access.grants.list', { artifactId: 'document' }, f.context))
                .resolves.toMatchObject({ ok: true, result: { access: 'admin', grants: [{ principal }] } });
            await expect(f.executor.execute('artifact.access.grants.remove', { artifactId: 'document', principal }, f.context))
                .resolves.toMatchObject({ ok: true, result: { changed: true, grants: [] } });
        } finally { f.account.dispose(); }
    });

    it('preserves Account-scoped issued-link material when creating an E2EE link and enabling comments in the same share sheet', async () => {
        const f = await fixture('e2ee');
        try {
            const created = await f.executor.execute('artifact.public_link.create', {
                artifactId: 'document',
                commentMode: 'off',
            }, f.context);
            expect(created).toMatchObject({ ok: true, result: { publicShare: { id: 'share-1' } } });
            expect(f.issuedPublicLinks).toHaveLength(1);
            const issued = f.issuedPublicLinks[0]!;
            // Bearer material must never appear in the Action result.
            expect(JSON.stringify(created)).not.toContain(issued.secret);

            // Enabling comments on the same link triggers public_share_review_key_required and retries with sealed review keys.
            const updated = await f.executor.execute('artifact.public_link.update', {
                artifactId: 'document',
                shareId: 'share-1',
                commentMode: 'open',
                commentVisibility: 'everyone',
            }, f.context);
            expect(updated, JSON.stringify(updated)).toMatchObject({ ok: true, result: { publicShare: { id: 'share-1', commentMode: 'open' } } });
            expect(JSON.stringify(updated)).not.toContain(issued.secret);
            expect(f.publicLinkUpdateBodies).toHaveLength(2);
            expect(f.publicLinkUpdateBodies[0]).not.toHaveProperty('activation');
            expect(f.publicLinkUpdateBodies[1]).toMatchObject({
                activation: {
                    lookupId: issued.lookupId,
                    keys: {
                        sealedDiscussionKey: expect.any(String),
                        dataEncryptionKey: expect.any(String),
                    },
                },
            });
        } finally { f.account.dispose(); }
    });
});
