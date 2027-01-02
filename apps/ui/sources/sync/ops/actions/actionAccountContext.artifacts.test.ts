import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import * as artifactStoredContent from '@happier-dev/protocol/storage/artifactStoredContent';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import {
    createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { ArtifactActionOutputSchemasV1} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { withArtifactExcerptV1} from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import {
    ActionsSettingsV1Schema, normalizeActionsSettingsV1} from '@happier-dev/protocol/actions/actionSettings';
import { type ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createUsageQueryBatchHttpBoundary } from '@/dev/testkit/harness/usageQueryBatchHttpBoundary';
import * as credentialStorage from '@/auth/storage/tokenStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import type { Artifact, ArtifactCreateRequest, ArtifactUpdateRequest } from '@/sync/domains/artifacts/artifactTypes';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import type { Encryption } from '@/sync/encryption/encryption';
import { resolveArtifactDataKey } from '@/sync/engine/artifacts/syncArtifacts';
import { createAccountArtifactStoredEnvelope, openArtifactPrivateRevisionMetadata, sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { createWorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { artifactIdScopeMatchesAccountV1 } from '@happier-dev/protocol/artifacts/idScope';
import { readWorkflowRunSavedSourcesV1 } from '@happier-dev/protocol/workflows/workflowRunSourcesV1';
import { createUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { createUiArtifactAction } from './artifactActionDeps';
import { resolveActionExecutionFailureMessage } from './resolveActionExecutionFailureMessage';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { t } from '@/text';
import { createUiBotTemplateAction } from './botTemplateActionDeps';
import { projectBotTemplateArtifactHeaderV1, type BotTemplateDraftV1, type BotTemplateArtifactV1, projectBotTemplateReleaseV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';
import { storage } from '@/sync/domains/state/storage';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createSettingsDeclarationAction } from './settingsDeclarationAction';
import { readSettingsPageGate } from '@/components/settings/catalog/pageCatalog';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { UsageCoachReversalSchema, USAGE_COACH_SUPPRESSIONS_KV_KEY } from '@happier-dev/protocol/usage/coach/coachActions';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createUiCoachSuppressionPort } from '@/sync/api/account/usageCoachSuppressions';
import { createUiUsageActionPorts } from './usageActionDeps';
import { UsageQueryBatchResultSchema, type UsageQueryBatchResult } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { createUiMcpServerActionExecuteV1 } from './mcpServerActionDeps';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowMutationV1Schema, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { UsageCoachApplyResultSchema } from '@happier-dev/protocol/usage/coach/coachActions';
import { decodeUsageQueryResource, getUsageQueryResourceStore } from '@/sync/api/account/usageQueryResource';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { DocEditAcceptTransportInputV1Schema, DocEditDeclineTransportInputV1Schema,
    DocEditDecisionResultV1Schema } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { DiscussionMessageV1Schema, DiscussionSummaryV1Schema, type DiscussionMessageV1,
    type DiscussionSummaryV1 } from '@happier-dev/protocol/discussions/models';
import { createResourceDataKey } from '@/sync/encryption/resourceDataKey';
import { resourceStoredContentContext } from '@/sync/encryption/resourceStoredContent';
import { sealSessionStoredContent } from '@happier-dev/sync-client';
import { CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, sealPublicShareReviewEmailV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { x25519 } from '@noble/curves/ed25519';
import { setAccountServiceEndpoint, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { executeDiscussionActionInAccountContext } from '@/sync/api/discussions/discussionActions';
import { createArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import { createUsageSessionEvidenceHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { USAGE_SESSION_EVIDENCE_PATH } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/render-actions';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow, projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';
import {
    createLegacyAccountEncryptionCurrentnessFixture,
    createSealingLegacyAccountEncryptionCurrentnessFixture,
    createPlainAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

// HTTP, device credential storage and the native theme runtime are substituted boundaries.
const runtimeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = { runtimeFetch: (...args: unknown[]) => runtimeFetch(...args),
    resetRuntimeFetch: () => runtimeFetch.mockReset(),
    get runtimeFetchManualResponse() { return this.runtimeFetch; },
};
    return mocked;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
await loadSyncSingletonForTests();
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function expectCompactUsageActionSnapshot(delivered: UsageQueryBatchResult, resource: UsageQueryBatchResult) {
    // The Resource retains the catalog for repricing/exports; the Action delivers
    // the same admitted facts and evidence without repeating that public catalog.
    expect(delivered).toEqual({ ...resource, results: resource.results.map(slice => {
        expect(slice.accounting?.priceCatalog).toBeDefined();
        const { priceCatalog: _catalog, ...accounting } = slice.accounting!;
        return { ...slice, accounting };
    }) });
}
// Adapt external accounting and Session facts through their canonical batch fixtures.
function installSessionBatchHttpFixture(accountId: string, route: (url: unknown, init?: RequestInit) => Promise<Response>) {
    const usage = createUsageQueryBatchHttpBoundary(request => request.path === '/v2/usage/query-batch' ? undefined
        : route(request.url, { method: request.method, headers: request.headers, signal: request.signal,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }), []);
    const boundary = createUsageSessionEvidenceHttpBoundary(request =>
        request.path === '/v2/sessions/read-batch' || request.path === USAGE_SESSION_EVIDENCE_PATH ? undefined : usage(request),
        () => Object.keys(storage.getState().sessions));
    runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
        const url = new URL(String(input));
        return boundary.handle({ url, path: url.pathname, home: url.origin, accountId,
            method: init?.method ?? 'GET', headers: new Headers(init?.headers), signal: init?.signal,
            body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    });
}
afterEach(() => { runtimeFetch.mockReset(); vi.restoreAllMocks(); });

async function prepareArtifactActionHome(serverUrl: string, mode: 'plain' | 'e2ee', secret: Uint8Array) {
    const home = await upsertAndActivateServer({ serverUrl, scope: 'tab' });
    if (mode === 'plain') return { home, currentness: createPlainAccountEncryptionCurrentnessFixture() };
    const homeId = `srv_${new URL(serverUrl).hostname}`;
    const profile = await setServerProfileIdentityForUrl(serverUrl, homeId);
    if (!profile) throw new Error('Expected the App to save the Artifact fixture Home identity');
    return { home: profile, currentness: await createSealingLegacyAccountEncryptionCurrentnessFixture({
        accountId: 'artifact-account', homeId, secret,
    }) };
}

// The Home checks the expected owner key at write admission and omits it from reads.
function readArtifactFixtureCreate(init: RequestInit) {
    const { expectedOwnerContentPublicKeyFingerprint: _expectedFingerprint, ...row } =
        JSON.parse(String(init.body)) as ArtifactCreateRequest;
    return row;
}

async function openArtifactFixtureCipher(artifact: Artifact, encryption: Encryption | null) {
    const dataKey = await resolveArtifactDataKey({ artifact, encryption, artifactDataKeys: new Map() });
    if (!dataKey) throw new Error('Expected the captured Account to open the stored Artifact key');
    return new ArtifactEncryption(dataKey);
}

describe('scoped Account workflow Artifact operations', () => {
    it('opens and replies to the exact Cloud publication review from a different Home Account', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://studio-home.test', scope: 'tab' });
        const token = (sub: string) => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: token('studio-owner') });
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'studio-owner' }, artifacts: {} });
        const endpoint = 'https://studio-cloud.test';
        const serverIdentityId = 'srv_studio_cloud';
        const accountId = 'cloud-owner';
        await setAccountServiceEndpoint({ url: endpoint, serverIdentityId, source: 'user' });
        const cloudDestination = { endpoint, serverIdentityId, accountId };
        const machineKey = new Uint8Array(32).fill(17);
        const publicKey = x25519.getPublicKey(machineKey);
        const contentRoot = new Uint8Array(32).fill(18);
        const discussionKey = new Uint8Array(32).fill(19);
        await TokenStorage.accountDirectoryAuthCredentials.set(cloudDestination, { token: token(accountId) }, {
            retainedContentKey: { machineKey: encodeBase64(machineKey), publicKey: encodeBase64(publicKey), contentRoot: encodeBase64(contentRoot) },
        });
        const artifactId = '542dc8f8-998b-4ca3-9eb3-3cd44550592b';
        const shareId = 'current-share';
        const publicShare = { id: shareId, subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null,
            useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const randomBytes = (length: number) => new Uint8Array(length).fill(20);
        const xWingPublicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
        const kem = await loadXWingDraft11();
        const discussionDataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'discussion',
            dataKey: discussionKey, randomBytes, recipientPublicKey: xWingPublicKey, kem }));
        const email = 'guest@example.test';
        const emailBox = encodeBase64(sealBoxBundle({ plaintext: new TextEncoder().encode(email), recipientPublicKey: publicKey, randomBytes }));
        const currentEmail = 'current-guest@example.test';
        const currentEmailBox = await sealPublicShareReviewEmailV1(currentEmail,
            { mode: 'encrypted-other', publicKey: encodeBase64(xWingPublicKey) }, randomBytes);
        const guest = { v: 1, parts: [{ t: 'text', text: 'Looks good' }], publicReview: { name: 'Guest' } };
        const guestContent = { t: 'encrypted', c: encodeBase64(await sealSessionDataKeyBundleV0(guest, discussionKey)) };
        let showRecoveredReview = false;
        const requests: string[] = [];
        const moderated: string[] = [];
        runtimeFetch.mockImplementation(async (request: unknown, init?: RequestInit) => {
            const url = new URL(String(request));
            if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return json({});
            if (url.origin === 'https://studio-home.test') {
                if (url.pathname === '/v2/account/settings') return json({ content: { t: 'plain', v: {} }, version: 1 });
                if (url.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
                if (url.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (url.pathname === `/v1/account/directory-links/${serverIdentityId}`) {
                expect(url.origin).toBe('https://studio-home.test');
                expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token('studio-owner')}`);
                return json({ v: 1, issuerSubjectId: accountId });
            }
            expect(url.origin).toBe(endpoint);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token(accountId)}`);
            requests.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
            if (url.pathname === '/v1/account-directory/me') return json({ v: 1, accountId, encryptionMode: 'e2ee',
                displayName: null, avatar: null, linkedAuthenticationMethods: [], recoveryKey: 'key_only' });
            const publicationPath = `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${artifactId}`;
            if (url.pathname === publicationPath || (url.pathname.startsWith(`${publicationPath}/`)
                && url.pathname !== `${publicationPath}/review-comments` && !url.pathname.includes('/review-comments/'))) {
                if (init?.method === 'PATCH') {
                    if (url.pathname !== `${publicationPath}/${shareId}`) return json({ error: 'public_share_unavailable' }, 404);
                    const settings = JSON.parse(String(init.body));
                    expect(settings).toEqual({ commentMode: 'view_only' });
                    return json({ publicShare: { ...publicShare, ...settings },
                        viewerOrigin: 'https://studio-preview.test', headerVersion: 1, bodyVersion: 1, dataEncryptionKey: 'AA==',
                        sealedDiscussionKey: 'AA==', discussionDataEncryptionKey });
                }
                if (init?.method === 'DELETE') {
                    if (url.pathname !== `${publicationPath}/${shareId}`) return json({ error: 'public_share_unavailable' }, 404);
                    return json({ success: true });
                }
                return json({ publicShare,
                    viewerOrigin: 'https://studio-preview.test', headerVersion: 1, bodyVersion: 6, dataEncryptionKey: 'AA==',
                    sealedDiscussionKey: 'AA==', discussionDataEncryptionKey });
            }
            if (url.searchParams.get('shareId') !== shareId) return json({ error: 'discussion_not_found' }, 404);
            const reviewPath = `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${artifactId}/review-comments`;
            if (init?.method === 'PATCH' || init?.method === 'DELETE') {
                expect(url.pathname).toBe(`${reviewPath}/guest-comment`);
                if (init.method === 'PATCH') expect(JSON.parse(String(init.body))).toEqual({ hidden: true });
                moderated.push(init.method);
                return json({ success: true });
            }
            expect(url.pathname).toBe(reviewPath);
            if (init?.method !== 'POST') {
                const comment = { id: 'guest-comment', content: guestContent, mine: false, createdAt: 1, hidden: false,
                    author: 'guest', email: { t: 'encrypted', c: emailBox } };
                const comments = showRecoveredReview ? [comment,
                    { ...comment, id: 'current-comment', email: currentEmailBox },
                    { ...comment, id: 'unreadable-email', email: { t: 'encrypted', c: 'AA==' } },
                ] : [comment];
                return json({ discussionId: 'review-discussion', nextBeforeSeq: null, comments });
            }
            const { comment } = JSON.parse(String(init.body));
            expect(comment.content.t).toBe('encrypted');
            const opened = await openSessionDataKeyBundleV0(decodeBase64(comment.content.c, 'base64'), discussionKey);
            expect(opened).toMatchObject({ status: 'authenticated', value: { parts: [{ t: 'text', text: 'Thanks' }] } });
            return json({ comment: { id: 'owner-reply', replyTo: comment.replyTo, content: comment.content, mine: true, createdAt: 2 } });
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const action = createUiArtifactAction(account);
            const context = { surface: 'ui', authority: 'present_user', serverId: home.id } as const;
            const [{ createPluginSurfaceActionDispatchHandler }, { executeDefaultActionInCapturedAccount }] = await Promise.all([
                import('@/components/plugins/surfaces/pluginSurfaceActionDispatch'), import('./defaultActionExecutor'),
            ]);
            await expect(executeDefaultActionInCapturedAccount(account, 'artifact.public_link.list', { artifactId, cloudDestination },
                { ...context, expectedAccountId: 'studio-owner' }))
                .resolves.toMatchObject({ ok: true, result: { publicShares: [publicShare], publishedVersion: { kind: 'cloud', bodyVersion: 6 } } });
            let confirmDelete = false;
            let asksToHide = 0;
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({ artifactAction: action,
                presentUserActionConfirmation: async ({ actionId, input }) => {
                    if (actionId === 'artifact.public_link.revoke') {
                        expect(input).toMatchObject({ artifactId, cloudDestination });
                        return true;
                    }
                    if (actionId === 'artifact.public_link.comments.set_hidden') { asksToHide += 1; return false; }
                    expect(actionId).toBe('artifact.public_link.comments.delete');
                    expect(input).toMatchObject({ artifactId, cloudDestination, commentId: 'guest-comment' });
                    return confirmDelete;
                },
            }));
            const surface: PluginUiSurfaceContextV1 = { pluginId: DESIGN_PLUGIN_ID, contributionId: 'studio', surfaceId: 'studio-surface',
                placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] };
            const studioMount = { pluginId: surface.pluginId,
                contributionId: surface.contributionId, actionAccountLifetime: account.accountLifetime,
                callerBinding: { pluginId: surface.pluginId, contributionLocalId: surface.contributionId, occurrenceId: 'current-studio' },
                hostAction: { execute: executor.execute, context: { ...context, runtimeAccountId: account.accountId } } };
            const executeFromStudio = createPluginSurfaceActionDispatchHandler({ ...studioMount, callerPageOrigin: { kind: 'account' } });
            const mountedReviewRequest = { version: 1, method: 'executeAction', surface, requestId: 'studio-review-read',
                payload: { action: 'artifact.public_link.comments.list', input: { artifactId, cloudDestination, shareId } } } as const;
            await expect(executeFromStudio(mountedReviewRequest, { activeHostedWebUi: true }))
                .resolves.toMatchObject({ discussionId: 'review-discussion', comments: [{ content: guest, email }] });
            const beforeAutomation = requests.length;
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'inactive-studio-review' }))
                .resolves.toMatchObject({ code: 'artifact_access_forbidden' });
            expect(requests).toHaveLength(beforeAutomation);
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-list',
                payload: { action: 'artifact.public_link.list', input: { artifactId, cloudDestination } },
            }, { activeHostedWebUi: true }))
                .resolves.toEqual({ publicShares: [publicShare], publishedVersion: { kind: 'cloud', bodyVersion: 6 } });
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-review-settings',
                payload: { action: 'artifact.public_link.update', input: { artifactId, shareId, cloudDestination, commentMode: 'view_only' } },
            }, { activeHostedWebUi: true })).resolves.toMatchObject({ publicShare: { id: shareId, commentMode: 'view_only' } });
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-old-share',
                payload: { action: 'artifact.public_link.revoke', input: { artifactId, shareId: 'older-share', cloudDestination } },
            }, { activeHostedWebUi: true })).resolves.toMatchObject({ code: 'public_share_unavailable' });
            showRecoveredReview = true;
            const recovered = await executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-list-again' }, { activeHostedWebUi: true });
            expect(recovered).toMatchObject({ discussionId: 'review-discussion', comments: [
                { id: 'guest-comment', content: guest, email },
                { id: 'current-comment', content: guest, email: currentEmail },
                { id: 'unreadable-email', content: guest },
            ] });
            expect(ArtifactActionOutputSchemasV1['artifact.public_link.comments.list'].parse(recovered).comments[2]).not.toHaveProperty('email');
            const reply = { localId: 'owner-local', replyTo: 'guest-comment', content: { t: 'plain',
                v: { v: 1, parts: [{ t: 'text', text: 'Thanks' }], publicReview: { name: 'Owner' } } } };
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-review-reply',
                payload: { action: 'artifact.public_link.comments.reply', input: { artifactId, cloudDestination, shareId, comment: reply } } },
            { activeHostedWebUi: true }))
                .resolves.toMatchObject({ comment: { id: 'owner-reply' } });
            const comment = { artifactId, cloudDestination, shareId, commentId: 'guest-comment' };
            // A Studio page from another person's computer reaches nothing of the Account, so nobody is asked either.
            const executeFromAnotherComputer = createPluginSurfaceActionDispatchHandler(studioMount);
            const beforeElsewhere = requests.length;
            for (const payload of [mountedReviewRequest.payload,
                { action: 'artifact.public_link.comments.set_hidden', input: { ...comment, hidden: true } }]) {
                await expect(executeFromAnotherComputer({ ...mountedReviewRequest, requestId: `elsewhere-${payload.action}`, payload }, { activeMountedUi: true }))
                    .resolves.toMatchObject({ code: 'permission_denied' });
            }
            expect(requests).toHaveLength(beforeElsewhere);
            expect(asksToHide).toBe(0);
            expect(moderated).toEqual([]);
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-review-hide',
                payload: { action: 'artifact.public_link.comments.set_hidden', input: { ...comment, hidden: true } } }, { activeMountedUi: true }))
                .resolves.toEqual({ success: true });
            const deleteRequest = { ...mountedReviewRequest, requestId: 'studio-review-delete',
                payload: { action: 'artifact.public_link.comments.delete', input: comment } };
            await expect(executeFromStudio(deleteRequest, { activeHostedWebUi: true })).resolves.toMatchObject({ code: 'approval_canceled' });
            expect(moderated).toEqual(['PATCH']);
            confirmDelete = true;
            await expect(executeFromStudio({ ...deleteRequest, requestId: 'studio-review-confirm-delete' }, { activeHostedWebUi: true }))
                .resolves.toEqual({ success: true });
            await expect(executeFromStudio({ ...deleteRequest, requestId: 'studio-review-old-share',
                payload: { action: 'artifact.public_link.comments.delete', input: { ...comment, shareId: 'older-share' } },
            }, { activeHostedWebUi: true })).resolves.toMatchObject({ code: 'discussion_not_found' });
            expect(moderated).toEqual(['PATCH', 'DELETE']);
            const beforeWrongAccount = requests.length;
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-destination-changed',
                payload: { action: 'artifact.public_link.list', input: { artifactId, cloudDestination: { ...cloudDestination, accountId: 'another-owner' } } },
            }, { activeHostedWebUi: true })).resolves.toMatchObject({ code: 'cloud_link_destination_changed' });
            expect(requests.slice(beforeWrongAccount)).not.toContain(`GET ${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${artifactId}`);
            const beforeSession = requests.length;
            await expect(action({ actionId: 'artifact.public_link.comments.list', input: { artifactId, cloudDestination, shareId },
                context: { ...context, actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } }))
                .resolves.toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
            expect(requests).toHaveLength(beforeSession);
            await expect(executeFromStudio({ ...mountedReviewRequest, requestId: 'studio-review-revoke',
                payload: { action: 'artifact.public_link.revoke', input: { artifactId, shareId, cloudDestination } },
            }, { activeHostedWebUi: true })).resolves.toEqual({ artifactId, shareId, revoked: true });
        } finally {
            account.dispose();
            await TokenStorage.accountDirectoryAuthCredentials.remove(cloudDestination);
        }
    });

    it.each(['plain', 'e2ee'] as const)('opens Review associated content from admitted %s headers without reading its body', async mode => {
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        const secret = new Uint8Array(32).fill(24);
        const { home, currentness } = await prepareArtifactActionHome(`https://review-associated-${mode}.test`, mode, secret);
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(mode === 'plain' ? { token }
            : { token, secret: encodeBase64(secret, 'base64url') });
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'artifact-account' }, artifacts: {} });
        let stored: Artifact | undefined;
        let answeringMode = mode;
        const batches: unknown[] = [];
        runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: {} });
            if (path === '/v1/account/encryption/currentness') return json(answeringMode === mode ? currentness
                : createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return json({ mode: answeringMode, updatedAt: 0 });
            if (path === '/v1/artifacts' && init?.method === 'POST') {
                const body = readArtifactFixtureCreate(init);
                stored = { ...body, ...projectArtifactStoredKind(body.kind), ownerAccountId: 'artifact-account', access: 'owner',
                    encryptionMode: mode, publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
                return json(stored);
            }
            if (path === '/v1/artifacts/read') {
                const request: unknown = JSON.parse(String(init?.body));
                batches.push(request);
                return createArtifactReadBatchHttpResponse(request, id => ({ artifactId: id, ok: true, artifact: stored,
                    recipientCensus: stored ? { artifactId: id, ownerAccountId: stored.ownerAccountId, access: stored.access,
                        encryptionMode: stored.encryptionMode, dataEncryptionKey: stored.dataEncryptionKey,
                        callerDataEncryptionKey: stored.dataEncryptionKey,
                        provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
                        callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, recipients: [] } : null }));
            }
            if (stored && path === `/v1/artifacts/${stored.id}`) {
                batches.push({ projection: 'full' });
                return json(stored);
            }
            throw new Error(`Unexpected route ${path}`);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const created = await account.createArtifact({ kind: 'review.v1', title: 'Review' }, 'unneeded body');
            // Count real codec work; the spy preserves encryption and decryption.
            const bodyOpens = vi.spyOn(ArtifactEncryption.prototype, 'decryptBody');
            const plainOpens = vi.spyOn(artifactStoredContent, 'decodePlainArtifactStoredContent');
            const { readReviewHumanResource } = await import('@/sync/domains/reviews/humanApi');
            const resource = await readReviewHumanResource(account, created);
            const sealed = await resource.seal({ body: 'first verdict' });
            expect(await resource.open(sealed)).toEqual({ body: 'first verdict' });
            expect(bodyOpens).not.toHaveBeenCalled();
            expect(plainOpens.mock.calls.filter(([content]) => content === stored?.body)).toEqual([]);
            expect(batches).toEqual([expect.objectContaining({ projection: 'headers' })]);
            const cold = await captureLazyActionAccountContext(home.id);
            try {
                const missed = await readReviewHumanResource(cold, created);
                expect(await missed.open(sealed)).toEqual({ body: 'first verdict' });
                expect(batches).toEqual([expect.objectContaining({ projection: 'headers' }), expect.objectContaining({ projection: 'headers' })]);
                expect(bodyOpens).not.toHaveBeenCalled();
                expect(plainOpens.mock.calls.filter(([content]) => content === stored?.body)).toEqual([]);
            } finally { cold.dispose(); }
            if (mode === 'e2ee') {
                // A Plain recipient can be asked for a verdict on someone else's E2EE Review.
                const recipientHome = await upsertAndActivateServer({ serverUrl: 'https://review-associated-plain-recipient.test', scope: 'tab' });
                answeringMode = 'plain';
                vi.mocked(TokenStorage.getCredentialsForServerUrl).mockResolvedValue({ token });
                stored = { ...stored!, ownerAccountId: 'encrypted-review-owner', access: 'view' };
                storage.setState({ settingsScope: { serverId: recipientHome.id, accountId: 'artifact-account' }, artifacts: {} });
                const recipient = await captureLazyActionAccountContext(recipientHome.id);
                try {
                    await expect(readReviewHumanResource(recipient, created)).rejects.toMatchObject({ code: 'content_unavailable' });
                    expect(bodyOpens).not.toHaveBeenCalled();
                } finally { recipient.dispose(); }
            }
        } finally { account.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('resolves Review comment list context from admitted %s headers without a full body read', async mode => {
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        const secret = new Uint8Array(32).fill(25);
        const { home, currentness } = await prepareArtifactActionHome(`https://review-comment-header-${mode}.test`, mode, secret);
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(mode === 'plain' ? { token }
            : { token, secret: encodeBase64(secret, 'base64url') });
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'artifact-account' }, artifacts: {} });
        let stored: Artifact | undefined;
        const batches: unknown[] = [];
        runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: {} });
            if (path === '/v1/account/encryption/currentness') return json(currentness);
            if (path === '/v1/account/encryption') return json({ mode, updatedAt: 0 });
            if (path === '/v1/artifacts' && init?.method === 'POST') {
                const body = readArtifactFixtureCreate(init);
                stored = { ...body, ...projectArtifactStoredKind(body.kind), ownerAccountId: 'artifact-account', access: 'owner',
                    encryptionMode: mode, publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
                return json(stored);
            }
            if (path === '/v1/artifacts/read') {
                const request: unknown = JSON.parse(String(init?.body));
                batches.push(request);
                return createArtifactReadBatchHttpResponse(request, id => ({ artifactId: id, ok: true, artifact: stored,
                    recipientCensus: stored ? { artifactId: id, ownerAccountId: stored.ownerAccountId, access: stored.access,
                        encryptionMode: stored.encryptionMode, dataEncryptionKey: stored.dataEncryptionKey,
                        callerDataEncryptionKey: stored.dataEncryptionKey,
                        provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
                        callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, recipients: [] } : null }));
            }
            if (path === '/v2/account/settings') return json({ content: null, version: 0 });
            if (path === '/v1/reviews/comments') return json({ items: [], cursor: null });
            throw new Error(`Unexpected route ${path}`);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const created = await account.createArtifact({ kind: 'review.v1', title: 'Review' }, 'unneeded body');
            const bodyOpens = vi.spyOn(ArtifactEncryption.prototype, 'decryptBody');
            const execute = createFrontDoorActionExecute();
            const result = await execute('reviews.comments.list', { reviewId: created, includeHistory: true, limit: 20 }, {
                surface: 'ui', serverId: home.id, expectedAccountId: 'artifact-account',
            });
            expect(result.ok).toBe(true);
            expect(bodyOpens).not.toHaveBeenCalled();
            expect(batches).toEqual([expect.objectContaining({ artifactIds: [created], projection: 'headers' })]);
        } finally { account.dispose(); }
    });
    it.each([false, true])('admits only an owner-held template draft at release (recipient=%s)', async recipient => {
        const home = await upsertAndActivateServer({ serverUrl: `https://template-private-${recipient}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const draftId = '7e23f798-230a-42f3-931f-e38b20736333';
        const releaseId = '84a6bc9c-0418-44f6-a593-8a751bde13e0';
        const draft: BotTemplateDraftV1 = { v: 1, state: 'draft', sourceSessionRef: { serverId: home.id, sessionId: 'source' }, releaseArtifactId: releaseId,
            content: { v: 1, identity: { name: 'Helper', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Helper', instructions: roleInstructionsFromTextV1('Help'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } }, candidates: { memoryRules: [], skills: [] } };
        const release = { v: 1 as const, state: 'released' as const, release: projectBotTemplateReleaseV1(draft, { version: '1.0.0', releasedAtMs: 1, changelog: '' }) };
        const envelopes: [string, BotTemplateArtifactV1][] = [[draftId, draft], [releaseId, release]];
        const rows = new Map(envelopes.map(([id, value]) => {
            const rawHeader = projectBotTemplateArtifactHeaderV1(value);
            const grantedDraft = recipient && id === draftId;
            return [id, { ...createPlainArtifactHttpFixture({ id, title: 'Helper', rawHeader, header: { title: 'Helper' }, body: JSON.stringify(value),
                isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                ...(grantedDraft ? { access: 'view' as const } : {}),
            }, grantedDraft ? 'draft-owner' : 'artifact-account'), ownerDisplayName: 'Maya Rowan' }] as const;
        }));
        runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: {} });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => ({ artifactId,
                ok: true, artifact: rows.get(artifactId), recipientCensus: null }));
            if (path.endsWith('/access/grants')) return json({ artifactId: path.includes(draftId) ? draftId : releaseId,
                ownerAccountId: 'artifact-account', access: 'owner', grants: [] });
            if (path === `/v1/artifacts/${draftId}`) return json(rows.get(draftId));
            if (path === `/v1/artifacts/${releaseId}`) return json(rows.get(releaseId));
            throw new Error(`Unexpected route ${path}`);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const execute = createUiBotTemplateAction(account, () => {});
            const result = await execute({ actionId: 'template.release', input: { draftArtifactId: draftId,
                expectedRevision: { headerVersion: 1, bodyVersion: 1 }, version: '1.0.0', changelog: '' },
                context: { surface: 'ui', serverId: home.id, authority: 'present_user' } });
            expect(result).toMatchObject(recipient ? { ok: false, errorCode: 'artifact_access_forbidden' } : { artifactId: releaseId, reused: true });
            const preview = await createActionExecutor(createActionExecutorBoundaryFixture({ botTemplateAction: args => execute(args) })).execute('template.preview',
                { source: { kind: 'artifact', serverId: home.id, artifactId: releaseId } },
                { surface: 'ui', serverId: home.id, authority: 'present_user' });
            expect(preview).toMatchObject({ ok: true, result: { presentation: { ownerDisplayName: 'Maya Rowan', shared: false } } });
        } finally { account.dispose(); }
    });
    it('uses the admitted audience for a selected template and reads the roster only when requested', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://selected-artifact-audience.test', scope: 'tab' });
        const accountId = 'artifact-account';
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifactId = '7e23f798-230a-42f3-931f-e38b20736333';
        const artifact = createPlainArtifactHttpFixture({ id: artifactId, title: 'Helper', header: { kind: 'bot_template.v1', title: 'Helper' },
            body: '{}', isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, accountId);
        const grantRequests: string[] = [];
        runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: {} });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/artifacts/read') {
                expect(JSON.parse(String(init?.body))).toEqual({ artifactIds: [artifactId] });
                return json({ items: [{ artifactId, ok: true, artifact: projectArtifactBoundaryReadRow(artifact), recipientCensus: null,
                    audience: { shared: true, othersCanWrite: false } }] });
            }
            if (path === `/v1/artifacts/${artifactId}/access/grants`) {
                grantRequests.push(path);
                return json({ artifactId, ownerAccountId: accountId, access: 'owner', writtenByOthers: false,
                    inheritedAudienceAccess: 'view', grants: [] });
            }
            throw new Error(`Unexpected route ${path}`);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            await expect(account.readArtifactContents([artifactId])).resolves.toMatchObject([
                { status: 'fulfilled', value: { artifactId, shared: true, othersCanWrite: false } },
            ]);
            expect(grantRequests).toHaveLength(0);
            await expect(account.readArtifactContents([artifactId], { includeGrants: true })).resolves.toMatchObject([
                { status: 'fulfilled', value: { artifactId, shared: true, othersCanWrite: false, grants: [] } },
            ]);
            expect(grantRequests).toHaveLength(1);
        } finally { account.dispose(); }
    });
    it('opens only the exact bound approval profile body from ten readable profiles', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://bound-approval-profile.test', scope: 'tab' });
        const accountId = 'artifact-account';
        const token = `e30.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const selectedId = '7e23f798-230a-42f3-931f-e38b20736333';
        const kind = 'approval-profile.v1';
        const rows = [selectedId, ...Array.from({ length: 9 }, (_, index) => `other-profile-${index}`)].map(id =>
            createPlainArtifactHttpFixture({ id, title: 'Review', rawHeader: { kind, name: 'Review' },
                header: { title: 'Review' }, body: JSON.stringify({ kind, profile: { name: 'Review' } }),
                isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, accountId));
        const paths: string[] = [];
        const batches: unknown[] = [];
        runtimeFetch.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return json({});
            if (url.pathname === '/v1/features') return json({ features: {}, capabilities: {} });
            if (url.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
            paths.push(url.pathname);
            if (url.pathname === '/v1/artifacts') return createArtifactListHttpResponse(url, rows);
            if (url.pathname === '/v1/artifacts/read') {
                const request = JSON.parse(String(init?.body));
                batches.push(request);
                return createArtifactReadBatchHttpResponse(request, artifactId => {
                    const artifact = rows.find(row => row.id === artifactId);
                    return artifact ? { artifactId, ok: true, artifact, recipientCensus: null } : null;
                });
            }
            throw new Error(`Unexpected Artifact route: ${url.pathname}`);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const { readBoundApprovalProfile } = await import('@/sync/engine/settings/approvalProfileCatalog');
            await expect(readBoundApprovalProfile(account, selectedId)).resolves.toMatchObject({
                profile: { id: selectedId, name: 'Review' }, resolution: { status: 'available', requestedId: selectedId },
            });
            await expect(readBoundApprovalProfile(account, 'builtin:read_only')).resolves.toMatchObject({
                profile: { id: 'builtin:read_only' }, resolution: { status: 'available', requestedId: 'builtin:read_only' },
            });
            expect(paths).toEqual(['/v1/artifacts/read']);
            expect(batches).toEqual([expect.objectContaining({ artifactIds: [selectedId] })]);
        } finally {
            account.dispose();
        }
    });

    it('opens only the demanded collection headers in one batch without bodies', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-visible-header-batch.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const rows = Array.from({ length: 1000 }, (_, index) => createPlainArtifactHttpFixture({
            id: `environment-${index}`, title: `Environment ${index}`, header: { title: `Environment ${index}` },
            rawHeader: { title: `Environment ${index}` }, body: 'Private unopened definition', isDecrypted: true,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        }, 'artifact-account'));
        const demanded = rows.slice(300, 400).map(row => row.id);
        const batches: unknown[] = [];
        runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
            const path = new URL(String(input)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: {} });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/artifacts/read') {
                const request: unknown = JSON.parse(String(init?.body));
                batches.push(request);
                return createArtifactReadBatchHttpResponse(request, artifactId => ({ artifactId, ok: true,
                    artifact: rows.find(row => row.id === artifactId), recipientCensus: null }));
            }
            throw new Error(`Unexpected route ${path}`);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const opened = await account.readArtifactHeaders(demanded);
            expect(opened).toHaveLength(100);
            expect(opened.every(result => result.status === 'fulfilled' && result.value?.isDecrypted
                && result.value.body === undefined)).toBe(true);
            expect(opened[0]).toMatchObject({ status: 'fulfilled', value: { id: 'environment-300', title: 'Environment 300' } });
            expect(batches).toEqual([{ artifactIds: demanded, projection: 'headers' }]);
        } finally { account.dispose(); }
    });

    it('finds a retained legacy notice beyond 500 headers with selected bodies and no read-side writes', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://notice-partial-coverage.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const rows: Artifact[] = Array.from({ length: 702 }, (_, index) => ({ id: `legacy-${index}`, kind: null,
            ownerAccountId: index === 701 ? 'shared-owner' : 'artifact-account', access: index === 701 ? 'view' : 'owner', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent({ kind: index >= 700 ? 'account_notice.v1' : 'document.v1', title: 'Legacy' }),
            body: encodePlainArtifactStoredContent({ body: 'private content' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1000 - index }));
        const opened: string[] = [];
        const writes: string[] = [];
        const queries: URL[] = [];
        runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
            const target = new URL(String(input));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (target.pathname === '/v1/artifacts') {
                queries.push(target);
                expect(target.searchParams.has('includeBody')).toBe(false);
                return createArtifactListHttpResponse(target, rows);
            }
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => {
                opened.push(artifactId);
                return { artifactId, ok: true, artifact: rows.find(row => row.id === artifactId), recipientCensus: null };
            });
            if (target.pathname.startsWith('/v1/artifacts/legacy-') && init?.method !== 'POST') {
                const id = target.pathname.slice('/v1/artifacts/'.length);
                opened.push(id);
                return json(rows.find(row => row.id === id));
            }
            if (init?.method && init.method !== 'GET') writes.push(target.pathname);
            return json({ error: 'unexpected_route' }, 404);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            for (let index = 0; index < 2; index++) {
                const result = await account.workflowArtifacts.list({ kinds: ['account_notice.v1'], includeBody: true });
                expect(result.kindCoverage).toEqual({ status: 'partial', unclassifiedCount: rows.length,
                    reason: 'unclassified_legacy_rows' });
                expect(result).toMatchObject({ coverage: 'complete', kindCoverage: { status: 'partial',
                    unclassifiedCount: rows.length, reason: 'unclassified_legacy_rows' }, items: [
                    { artifactId: 'legacy-700', body: 'private content' }, { artifactId: 'legacy-701', body: 'private content' }] });
            }
            expect(opened).toEqual(['legacy-700', 'legacy-701', 'legacy-700', 'legacy-701']);
            expect(writes).toEqual([]);
            expect(queries.filter(query => query.searchParams.get('unclassified') === 'true')).toHaveLength(4);
        } finally { account.dispose(); }
    });

    it('shares neutral Artifact acquisition across captured invocations without borrowing caller cancellation', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-shared-captured-read.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const release = createDeferred<void>();
        const started = createDeferred<void>();
        const artifactId = '11111111-1111-4111-8111-111111111111';
        let reads = 0;
        runtimeFetch.mockImplementation(async (url: unknown) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path !== `/v1/artifacts/${artifactId}`) throw new Error(`Unexpected route ${path}`);
            reads++;
            started.resolve();
            await release.promise;
            return json({ id: artifactId, ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, publicAudience: 'none',
                header: encodePlainArtifactStoredContent({ title: 'Shared document' }),
                body: encodePlainArtifactStoredContent({ body: 'Current content' }),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        });
        const caller = new AbortController();
        const first = await captureLazyActionAccountContext(home.id, caller.signal);
        const sibling = await captureLazyActionAccountContext(home.id);
        try {
            await Promise.all([first.resolveAccountMode(), sibling.resolveAccountMode()]);
            const abandoned = first.readArtifact(artifactId);
            const rejected = expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
            const surviving = sibling.readArtifact(artifactId);
            await started.promise;
            caller.abort();
            release.resolve();
            await rejected;
            await expect(surviving).resolves.toMatchObject({ id: artifactId, body: 'Current content' });
            expect(reads).toBe(1);
        } finally { release.resolve(); first.dispose(); sibling.dispose(); }
    });

    it.each([{ mode: 'plain', accountMode: 'plain' }, { mode: 'e2ee', accountMode: 'e2ee' },
        { mode: 'plain', accountMode: 'e2ee' }] as const)('applies a reviewed $mode Doc proposal for a $accountMode Account through the existing codec and rejoins authoritative decisions', async ({ mode, accountMode }) => {
        const secret = new Uint8Array(32).fill(24);
        const { home, currentness } = await prepareArtifactActionHome(`https://doc-decision-${mode}-${accountMode}.test`, accountMode, secret);
        const serverId = home.serverIdentityId ?? home.id;
        await upsertAndActivateServer({ serverUrl: `https://doc-decision-other-${mode}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(accountMode === 'plain' ? { token }
            : { token, secret: encodeBase64(secret, 'base64url') });
        let stored: Artifact | undefined;
        let thread: DiscussionSummaryV1 | undefined;
        let message: DiscussionMessageV1 | undefined;
        const decisionBodies: unknown[] = [];
        const recipientRequests: string[] = [];
        const countQueries: URL[] = [];
        const countWrites: string[] = [];
        let countThreads: DiscussionSummaryV1[] = [];
        let countingDoc = false;
        let proposalRef = { kind: 'discussion' as const, discussion: { serverId, discussionId: 'review' }, messageId: 'proposal' };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            expect(target.origin).toBe(home.serverUrl);
            if (countingDoc && target.pathname.startsWith('/v1/discussions')) countQueries.push(target);
            if (countingDoc && init?.method && init.method !== 'GET') countWrites.push(target.pathname);
            if (target.pathname === '/v1/account/encryption') return json({ mode: accountMode, updatedAt: 0 });
            if (target.pathname === '/v1/account/encryption/currentness') return json(currentness);
            if (target.pathname === '/v2/account/settings') return json({ content: null, version: 0 });
            if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
                const write = readArtifactFixtureCreate(init);
                stored = { ...write, ...projectArtifactStoredKind(write.kind), ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: mode,
                    seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1 };
                return json(stored);
            }
            if (stored && target.pathname === `/v1/artifacts/${stored.id}`) return json(stored);
            if (stored && target.pathname === `/v1/artifacts/${stored.id}/access/recipients`) {
                recipientRequests.push(target.pathname);
                return json({ artifactId: stored.id, ownerAccountId: stored.ownerAccountId, access: stored.access, encryptionMode: mode,
                    dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey,
                    provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
                    callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, recipients: [] });
            }
            if (target.pathname === '/v1/discussions') {
                if (target.searchParams.get('anchorDocArtifactId') !== stored?.id || target.searchParams.get('state') !== 'active')
                    return json({ error: 'discussion_access_forbidden' }, 403);
                return target.searchParams.get('cursor') === 'doc-second'
                    ? json({ discussions: countThreads.slice(1), nextCursor: null })
                    : json({ discussions: countThreads.slice(0, 1), nextCursor: 'doc-second' });
            }
            if (target.pathname === '/v1/discussions/review') {
                if (countingDoc) return json({ error: 'discussion_access_forbidden' }, 403);
                return json({ discussion: thread });
            }
            if (target.pathname === '/v1/discussions/review/messages') {
                if (countingDoc) return json({ error: 'discussion_access_forbidden' }, 403);
                return json({ messages: [message], hasMoreOlder: false, messageSeq: 1 });
            }
            if (target.pathname === '/v1/artifacts/doc-edit-proposals/accept' || target.pathname === '/v1/artifacts/doc-edit-proposals/decline') {
                if (!stored || !message) throw new Error('Expected existing Doc and proposal');
                const accepting = target.pathname.endsWith('/accept');
                const body: unknown = JSON.parse(String(init?.body));
                decisionBodies.push(body);
                const acceptInput = accepting ? DocEditAcceptTransportInputV1Schema.parse(body) : undefined;
                const args = acceptInput ?? DocEditDeclineTransportInputV1Schema.parse(body);
                expect(args.proposalRef).toEqual(proposalRef);
                if (message.docEditProposalDispositionV1?.state === 'open') {
                    if (accepting) {
                        if (!acceptInput?.preparation) return json({ error: 'doc_edit_proposal_preparation_required' }, 409);
                        expect(acceptInput.preparation.doc).toEqual({ ref: { kind: 'doc', serverId, artifactId: stored.id },
                            revision: { headerVersion: 1, bodyVersion: 1 } });
                        stored = { ...stored, body: acceptInput.preparation.body, bodyVersion: 2 };
                        message = { ...message, docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: { headerVersion: 1, bodyVersion: 2 },
                            decidedBy: { accountId: 'artifact-account', atMs: 20 } } };
                    } else message = { ...message, docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'artifact-account', atMs: 20 } } };
                }
                return json(DocEditDecisionResultV1Schema.parse({ proposalRef, docEditProposalDispositionV1: message.docEditProposalDispositionV1 }));
            }
            return json({ error: 'unexpected_route' }, 404);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            let created: Pick<Awaited<ReturnType<typeof account.createArtifactDocument>>, 'artifactId' | 'revision'>;
            if (mode === accountMode) created = await account.createArtifactDocument({ header: { kind: 'artifact.legacy', title: 'Notes' }, body: 'Before secret passage after' });
            else {
                // An admitted plain document keeps its owner's mode when its editor uses E2EE.
                const envelope = await createAccountArtifactStoredEnvelope({ mode, header: { kind: 'artifact.legacy', title: 'Shared notes' },
                    body: { body: 'Before secret passage after' } });
                if (!envelope) throw new Error('Expected owner-produced plain Artifact envelope');
                stored = { ...envelope, id: 'shared-plain-doc', ownerAccountId: 'source-owner', access: 'edit', encryptionMode: mode,
                    seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1 };
                created = { artifactId: stored.id, revision: { headerVersion: 1, bodyVersion: 1 } };
            }
            const { encryption } = await account.resolveAccountEncryption();
            const recipient = encryption ? await readAccountResourceSealRecipient({
                request: account.request, homeId: account.serverIdentityId, accountId: account.accountId,
                readLocalXWingPublicKey: () => encryption.readOwnAccountXWingPublicKey(), assertCurrent: account.assertCurrent,
            }) : null;
            const discussionKeyInput = recipient ? { mode: 'e2ee' as const, sealToAccount: { recipient, purpose: 'discussion' as const } }
                : { mode: 'plain' as const };
            const key = await createResourceDataKey(discussionKeyInput);
            if (!key) throw new Error('Expected canonical Discussion key');
            const title = await sealSessionStoredContent(resourceStoredContentContext(key), { v: 1, title: 'Review' });
            const proposalContent = { kind: 'doc_edit_proposal', proposal: {
                target: { ref: { kind: 'doc', serverId, artifactId: created.artifactId }, revision: created.revision,
                    range: { start: 7, end: 21 }, quote: 'secret passage' }, baseRevision: created.revision,
                before: 'secret passage', after: 'reviewed replacement', reason: 'Clarify' } };
            const content = await sealSessionStoredContent(resourceStoredContentContext(key), proposalContent);
            if (title.status !== 'ready' || content.status !== 'ready') throw new Error('Expected canonical stored Discussion content');
            message = DiscussionMessageV1Schema.parse({ id: 'proposal', discussionId: 'review', localId: 'proposal-local', seq: 1,
                authorAccountId: 'artifact-account', accountActor: { v: 1, accountId: 'artifact-account', profile: null }, producerV1: null,
                content: content.content, mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc: {
                    ref: { kind: 'doc', serverId, artifactId: created.artifactId }, revision: created.revision } },
                docEditProposalDispositionV1: { state: 'open' }, createdAt: 1 });
            thread = DiscussionSummaryV1Schema.parse({ id: 'review', ownerAccountId: 'artifact-account', encryptionMode: accountMode,
                anchor: { kind: 'doc', doc: { ref: { kind: 'doc', serverId, artifactId: created.artifactId }, revision: created.revision } },
                access: 'owner', keyReadiness: true, dataEncryptionKey: key.dataEncryptionKey, creationLocalId: 'review-create', titleContent: title.content,
                latestMessage: { id: message.id, localId: message.localId, seq: 1, authorAccountId: message.authorAccountId,
                    accountActor: message.accountActor, producerV1: null, createdAt: 1 }, messageSeq: 1, lastReadSeq: 0,
                unreadCount: 1, unreadMentionCount: 0, recentAuthorAccountIds: ['artifact-account'], archivedAt: null,
                capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
                    sendToSession: true, manageAccess: true, leave: false } });
            const secondKey = await createResourceDataKey(discussionKeyInput);
            if (!secondKey) throw new Error('Expected independent second Discussion key');
            const secondContent = await sealSessionStoredContent(resourceStoredContentContext(secondKey), proposalContent);
            const secondTitle = await sealSessionStoredContent(resourceStoredContentContext(secondKey), { v: 1, title: 'Another review' });
            if (secondContent.status !== 'ready' || secondTitle.status !== 'ready') throw new Error('Expected canonical second Discussion content');
            const secondMessage = DiscussionMessageV1Schema.parse({ ...message, id: 'second-root', discussionId: 'second-review',
                localId: 'second-local', content: secondContent.content });
            countThreads = [DiscussionSummaryV1Schema.parse({ ...thread, firstMessage: message, openCommentCount: 1 }),
                DiscussionSummaryV1Schema.parse({ ...thread, id: 'second-review', firstMessage: secondMessage, openCommentCount: 1,
                    titleContent: secondTitle.content, dataEncryptionKey: secondKey.dataEncryptionKey,
                    latestMessage: { ...thread.latestMessage, id: 'second-root', localId: 'second-local' } })];
            const artifactAction = createUiArtifactAction(account);
            const execute = createFrontDoorActionExecute(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({ artifactAction,
                discussionAction: args => executeDiscussionActionInAccountContext(account, 'available', args) }), 'artifact-account'));
            const caller = { surface: 'ui' as const, serverId, expectedAccountId: 'artifact-account',
                authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
            countingDoc = true;
            expect(await execute('doc.read', { ref: { kind: 'doc', serverId, artifactId: created.artifactId } }, caller))
                .toMatchObject({ ok: true, result: { openCommentCount: 2 } });
            countingDoc = false;
            expect(countQueries.map(query => query.pathname)).toEqual(['/v1/discussions', '/v1/discussions']);
            expect(countQueries.map(query => query.searchParams.get('anchorDocArtifactId'))).toEqual([created.artifactId, created.artifactId]);
            expect(countQueries.map(query => query.searchParams.get('cursor'))).toEqual([null, 'doc-second']);
            expect(countWrites).toEqual([]);
            const accepted = await execute.confirmed('doc.edit.accept', { proposalRef, expectedRevision: created.revision }, caller);
            expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { proposalRef,
                docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: { headerVersion: 1, bodyVersion: 2 } } } });
            if (!stored) throw new Error('Expected committed Doc');
            const opened = mode === 'plain' ? decodePlainArtifactStoredContent(stored.body!)
                : await (await openArtifactFixtureCipher(stored, encryption)).decryptBody(stored.body!);
            expect(opened).toEqual({ body: 'Before reviewed replacement after' });
            expect(recipientRequests).toEqual([]);
            if (mode === 'e2ee') expect(JSON.stringify(decisionBodies)).not.toContain('reviewed replacement');
            const client = createArtifactActionsClient({ serverId, accountId: 'artifact-account' }, execute);
            const confirmed = { confirmed: true } as const;
            expect(await client.acceptEdit({ proposalRef, expectedRevision: created.revision }, confirmed)).toEqual({ ok: true, value: accepted.ok ? accepted.result : null });
            expect(await client.declineEdit({ proposalRef }, confirmed)).toEqual({ ok: true, value: accepted.ok ? accepted.result : null });
            expect(stored.bodyVersion).toBe(2);
            expect(decisionBodies).toHaveLength(3);
            expect(decisionBodies[1]).not.toHaveProperty('preparation');
            proposalRef = { ...proposalRef, messageId: 'decline-proposal' };
            message = { ...message, id: proposalRef.messageId, docEditProposalDispositionV1: { state: 'open' } };
            const declined = await client.declineEdit({ proposalRef }, confirmed);
            expect(declined).toMatchObject({ ok: true, value: { proposalRef, docEditProposalDispositionV1: { state: 'declined' } } });
            expect(await client.declineEdit({ proposalRef }, confirmed)).toEqual(declined);
            expect(await client.acceptEdit({ proposalRef, expectedRevision: created.revision }, confirmed)).toEqual(declined);
            expect(stored.bodyVersion).toBe(2);
            expect(decisionBodies).toHaveLength(6);
            expect(decisionBodies[5]).not.toHaveProperty('preparation');
            proposalRef = { ...proposalRef, messageId: 'unreviewed-proposal' };
            message = { ...message, id: proposalRef.messageId, docEditProposalDispositionV1: { state: 'open' } };
            expect(await execute('doc.edit.accept', { proposalRef, expectedRevision: created.revision }, {
                ...caller, surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'agent', starterDepth: 0, turnDepth: 0 },
            } satisfies ActionExecutorContext)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(decisionBodies).toHaveLength(6);
            expect(message.docEditProposalDispositionV1).toEqual({ state: 'open' });
            if (mode === 'e2ee') {
                expect(await artifactAction({ actionId: 'doc.edit.accept', input: { proposalRef, expectedRevision: created.revision },
                    context: caller })).toMatchObject({ ok: false, errorCode: 'doc_edit_proposal_preparation_required' });
                expect(decisionBodies.at(-1)).toEqual({ proposalRef, expectedRevision: created.revision });
                expect(stored.bodyVersion).toBe(2);
            }
        } finally { account.dispose(); }
    });
    it('queries retained unused MCP evidence and applies and undoes rules through the canonical Action', async () => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: 'https://coach-binding.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'coach-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
            'usage.coach.apply': ['ui'], 'usage.coach.undo': ['ui'], 'mcp.rules.set': ['ui'],
        } });
        let catalog = McpServerCatalogV1Schema.parse({ v: 1,
            servers: [{ id: 'server', name: 'unused', transport: 'stdio', stdio: { command: 'fixture-mcp', args: [] }, env: {}, createdAt: 1, updatedAt: 10 }],
            bindings: [{ id: 'binding', serverId: 'server', enabled: true, target: { t: 'machine', machineId: 'machine' }, createdAt: 1, updatedAt: 20 }],
        });
        let revision = 3;
        let witnessedRevision = 3;
        let witnessedBindingRevision = catalog.bindings[0]!.updatedAt;
        let witnessSequence = 1;
        let calls = 0;
        let coverage: 'complete' | 'partial' = 'complete';
        const kv = createAccountKvHttpFixture();
        installSessionBatchHttpFixture('coach-account', async (url: unknown, init?: RequestInit) => {
            const kvResponse = await kv.handleFetch(String(url), init);
            if (kvResponse) return kvResponse;
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json({ mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
            if (path === '/v2/account/settings') return json({ content: { t: 'plain', v: { actionsSettingsV1: actionsSettings } }, version: 1 });
            if (path === '/v2/usage/query') return json({ v: 1, totals: { eventCount: 0,
                tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } });
            if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method !== 'POST') return json({ status: 'present', revision, content: { t: 'plain', v: catalog } });
                const mutation = McpServerCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                if (mutation.expectedRevision !== revision) return json({ status: 'conflict', revision });
                if (mutation.content?.t !== 'plain') throw new Error('Expected exact plain catalog mutation');
                catalog = mutation.content.v;
                revision += 1;
                return json({ status: 'updated', revision, cursor: revision });
            }
            if (path === '/v2/sessions/coach-session') return json({ session: {
                id: 'coach-session', createdAt: 1, updatedAt: 900, seq: witnessSequence, active: true, activeAt: 900,
                encryptionMode: 'plain', dataEncryptionKey: null, metadataLayoutVersion: 0,
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
                responsibleAccountId: null, responsibleAccount: null,
                metadataVersion: 1, metadata: JSON.stringify({ path: '/workspace/project', machineId: 'machine', agent: 'claude',
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }),
                agentStateVersion: 1, agentState: null, share: null,
            } });
            if (path === '/v1/sessions/coach-session/turns') return json({ v: 1, sessionId: 'coach-session', updatedAt: 900, turns: [] });
            if (path === '/v1/sessions/coach-session/messages') {
                const usage = { v: 2, evidenceId: `mcp-window-${witnessSequence}`, sessionId: 'coach-session', turnId: `turn-${witnessSequence}`, observedAtMs: 300 + witnessSequence,
                    window: { startMs: 200 + witnessSequence, endMs: 300 + witnessSequence }, coverage, bindings: [{ serverId: 'server', bindingId: 'binding', catalogRevision: witnessedRevision,
                        bindingRevision: witnessedBindingRevision, serverRevision: 10, toolCallCount: calls, schemaBytes: null }] };
                return json({ messages: [{ id: `usage-row-${witnessSequence}`, seq: witnessSequence, localId: null, createdAt: 300,
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'mcp-event', data: { type: 'mcp-binding-usage', usage } } } } }], hasMore: false });
            }
            return json({ error: 'unexpected' }, 404);
        });
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'coach-account' }, settingsVersion: 1 });
        const account = await captureLazyActionAccountContext(home.id);
        let releaseUsage: (() => void) | undefined;
        try {
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                usageActions: createUiUsageActionPorts(account), mcpServerAction: createUiMcpServerActionExecuteV1(account),
                readActionsSettings: (context) => context.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1 }),
            }));
            const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionsSettings } as const;
            const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 }, session: 'coach-session', timeZoneOffsetMinutes: 0 });
            const entry = getUsageQueryResourceStore(account).getEntry({ hostRead: 'usage.query', input: projectNativeJsonValueForTransport({ queries: [query] }) });
            releaseUsage = entry.subscribe(() => {}, true);
            const advanceNativeWindow = () => {
                witnessSequence += 1;
                // New retained HTTP content arrives with its exact Session wake.
                publishHomeAccountChange(home.id, ['coach-session'], { changeKinds: ['session'] });
            };
            const find = async () => {
                // The page owner refreshes changed native/catalog evidence;
                // the one-shot Action consumes that exact admitted snapshot.
                await entry.refresh();
                const result = await executor.execute('usage.query', { queries: [query] }, context);
                expect(result.ok, result.ok ? undefined : result.errorCode).toBe(true);
                const batch = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined);
                expectCompactUsageActionSnapshot(batch, UsageQueryBatchResultSchema.parse(decodeUsageQueryResource(entry.getSnapshot().value!)));
                expect(entry.getSnapshot().subscription).toBe('live');
                return batch.results[0]!.coach!.findings.find(row => row.detectorId === 'mcp_overhead');
            };
            let finding = await find();
            expect(finding).toMatchObject({ remedy: { kind: 'mcp_binding', bindingId: 'binding', serverId: 'server',
                target: { t: 'machine', machineId: 'machine' }, enabled: false, expectedRevision: 3 } });
            if (!finding) throw new Error('Expected witnessed unused binding finding from retained HTTP evidence');
            const refused = await executor.execute('usage.coach.apply', { query, evidenceKey: finding.evidenceKey }, {
                ...context, surface: 'agent', authority: 'account_automation', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
            });
            expect(refused).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
            expect(catalog.bindings[0]!.enabled).toBe(true);
            const apply = async (evidenceKey: string) => {
                const result = await executor.execute('usage.coach.apply', { query, evidenceKey }, context);
                expect(result.ok, JSON.stringify(result)).toBe(true);
                const receipt = UsageCoachApplyResultSchema.parse(result.ok ? result.result : undefined);
                if (!receipt.reversal) throw new Error('Expected exact MCP owner reversal');
                return receipt.reversal;
            };
            const reversal = await apply(finding.evidenceKey);
            expect(catalog.bindings[0]!.enabled).toBe(false);
            expect(reversal).toMatchObject({ kind: 'mcp_binding', owner: { serverId: 'server',
                rules: [{ id: 'binding', enabled: false }], previous: [{ id: 'binding', enabled: true }] } });
            // A successful remedy can remove its current proposal; its owner receipt still admits Undo.
            expect((await find())?.remedy ?? null).toBeNull();
            expect(await executor.execute('usage.coach.undo', { query, evidenceKey: finding.evidenceKey, reversal }, context))
                .toMatchObject({ ok: true, result: { kind: 'undone' } });
            expect(catalog.bindings[0]!.enabled).toBe(true);
            // A new successful native window witnesses the configuration after Undo.
            witnessedRevision = revision;
            witnessedBindingRevision = catalog.bindings[0]!.updatedAt;
            advanceNativeWindow();
            finding = await find();
            if (!finding) throw new Error('Expected fresh binding witness after Undo');
            const staleReversal = await apply(finding.evidenceKey);
            const intervening = await executor.execute('mcp.rules.set', { items: [{ serverId: 'server' }],
                change: { kind: 'write', write: { place: { t: 'machine', machineId: 'machine' }, state: 'on' } } }, context);
            expect(intervening, JSON.stringify(intervening)).toMatchObject({ ok: true, result: { ok: true } });
            const afterIntervening = catalog;
            expect(await executor.execute('usage.coach.undo', { query, evidenceKey: finding.evidenceKey, reversal: staleReversal }, context))
                .toMatchObject({ ok: false, errorCode: 'conflict' });
            expect(catalog).toBe(afterIntervening);
            expect(catalog.bindings[0]!.enabled).toBe(true);
            calls = 1;
            advanceNativeWindow();
            expect(await find()).toBeUndefined();
            calls = 0;
            coverage = 'partial';
            advanceNativeWindow();
            expect(await find()).toBeUndefined();
            coverage = 'complete';
            advanceNativeWindow();
            catalog = { ...catalog, servers: catalog.servers.map(server => ({ ...server, updatedAt: 11 })) };
            revision += 1;
            expect((await find())?.remedy ?? null).toBeNull();
        } finally { releaseUsage?.(); account.dispose(); storage.setState(previous); }
    });
    it.each([
        { scenario: 'owner', name: 'captures a setting at the committed CAS winner and restores its historical unset state, refusing intervening edits' },
        { scenario: 'coach', name: 'public Coach Undo re-queries actual Account HTTP and restores a real setting receipt, refusing intervening edits' },
        { scenario: 'coachPreferences', name: 'public Coach dismiss and snooze preserve preferences and current suppression state through Account KV CAS' },
        { scenario: 'scope', name: 'refuses a retained setting receipt in another Home and Account with the same settings version' },
        { scenario: 'history', name: 'restores exact captured unset state when Account settings history is disabled' },
        { scenario: 'preferences', name: 'updates declared Coach preferences with exact Account revision CAS' },
        { scenario: 'unset', name: 'preserves visible unset when restoring a scalar with no default' },
    ])('$name', async ({ scenario }) => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: `https://${scenario.toLowerCase()}.settings-reversal.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'settings-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        let raw: Record<string, unknown> = { futureSibling: { retained: true } };
        if (scenario === 'coach') raw.showLineNumbers = true;
        if (scenario === 'coach' || scenario === 'coachPreferences') raw.actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1,
            approvalWaivedSurfaces: { 'usage.coach.apply': ['ui'], 'usage.coach.undo': ['ui'], 'usage.coach.dismiss': ['ui'],
                'usage.coach.snooze': ['ui'], 'settings.set': ['ui'] } });
        if (scenario === 'coach' || scenario === 'coachPreferences') raw.usageCoachPreferencesV1 = {
            v: 1, disabledChecks: [], modelSuggestion: 'suggest_with_estimates',
        };
        let version = 4;
        let race = true;
        let retainHistory = true;
        const kv = createAccountKvHttpFixture();
        let kvRace = false;
        const history = new Map<number, Record<string, unknown>>();
        installSessionBatchHttpFixture('settings-account', async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/kv' && init?.method === 'POST' && kvRace) {
                kvRace = false;
                const current = kv.read(USAGE_COACH_SUPPRESSIONS_KV_KEY)!;
                await kv.handleFetch(String(url), { method: 'POST', body: JSON.stringify({ mutations: [current] }) });
            }
            const kvResponse = await kv.handleFetch(String(url), init);
            if (kvResponse) return kvResponse;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json({ mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
            if (path === '/v2/usage/query') return json({ v: 1, totals: { eventCount: 0,
                tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } });
            if (path === '/v2/sessions/coach-session') return json({ session: {
                id: 'coach-session', createdAt: 1, updatedAt: 900, seq: 1, active: true, activeAt: 900,
                encryptionMode: 'plain', dataEncryptionKey: null, metadataLayoutVersion: 0,
                effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: createSessionAccessFixture().capabilities },
                responsibleAccountId: null, responsibleAccount: null,
                metadataVersion: 1, metadata: JSON.stringify({ path: '/workspace/project', machineId: 'machine', agent: 'codex',
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }),
                agentStateVersion: 1, agentState: null, share: null,
            } });
            if (path === '/v1/sessions/coach-session/turns') return json({ v: 1, sessionId: 'coach-session', updatedAt: 900, turns: [] });
            if (path === '/v1/sessions/coach-session/messages') {
                // This retained host event is an HTTP fixture, not model-native evidence or a prebuilt Coach evaluation.
                const composition = { v: 1, evidenceId: 'composition', sessionId: 'coach-session', turnId: 'turn', inputId: 'input',
                    observedAtMs: 300, boundary: 'host_pre_dispatch', deliveryKind: 'newTurn', coverage: 'host_only',
                    components: ['a', 'c'].map(source => ({ sourceId: source.repeat(64), digest: 'b'.repeat(64), kind: 'instructions',
                        location: 'user', byteLength: 200, tokenCount: null, tokenizerId: null, cacheClass: 'unknown', overlap: 'none' })),
                    nativePrefix: null, contextWindowTokens: null };
                const admitsEvents = new URL(String(url)).searchParams.get('roles')?.split(',').includes('event');
                return json({ messages: admitsEvents ? [{ id: 'composition-row', seq: 1, localId: null, createdAt: 300,
                    content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'composition-event',
                        data: { type: 'prompt-composition', composition } } } } }] : [], hasMore: false });
            }
            if (path.startsWith('/v2/account/settings/history/')) {
                const snapshotVersion = Number(path.split('/').at(-1));
                const snapshot = history.get(snapshotVersion);
                return snapshot ? json({ version: snapshotVersion, content: { t: 'plain', v: snapshot }, createdAt: '2026-10-09T00:00:00.000Z' }) : json({}, 404);
            }
            if (path === '/v2/account/settings') {
                if (init?.method !== 'POST') return json({ content: { t: 'plain', v: raw }, version });
                const write = JSON.parse(String(init.body)) as { expectedVersion: number; content: { t: string; v: Record<string, unknown> } };
                if (race) { race = false; raw = { ...raw, futureSibling: { retained: 'winner' } }; ++version; }
                if (write.expectedVersion !== version) return json({ success: false, error: 'version-mismatch', currentVersion: version,
                    currentContent: { t: 'plain', v: raw } });
                if (retainHistory) history.set(version, raw);
                raw = write.content.v;
                ++version;
                if (retainHistory) history.set(version, raw);
                return json({ success: true, version });
            }
            return json({ error: 'unexpected' }, 404);
        });
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'settings-account' }, settingsVersion: 4 });
        const account = await captureLazyActionAccountContext(home.id);
        let releaseUsage: (() => void) | undefined;
        const createAction = (captured: typeof account) => createSettingsDeclarationAction({ host: { os: 'web', desktop: false },
            readPageGate: readSettingsPageGate, isFeatureEnabled: async () => true, isCurrent: captured.accountLifetime.isCurrent,
            readAccountSettings: captured.readSettings,
            accountScope: captured.accountLifetime.scope,
            readAccountSettingsSnapshot: captured.readRawSettingsSnapshot,
            writeAccountSettings: async delta => { await captured.mutateRawSettings(current => ({ ...current, ...delta })); },
            mutateAccountSettings: captured.mutateRawSettings,
            readLocalSettings: () => storage.getState().localSettings, writeLocalSettings: () => { throw new Error('unexpected local write'); },
        });
        const action = createAction(account);
        try {
            if (scenario === 'unset') {
                const anchor = 'sourceControl.includeCoAuthoredBy';
                expect.soft(await action({ actionId: 'settings.get', input: { anchor, includeVersion: true } }))
                    .toEqual({ anchor, unset: true, settingsVersion: 4 });
                const applied = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(await action({ actionId: 'settings.set',
                    input: { anchor, value: true, reversal: { kind: 'capture' } } }));
                expect(applied).toMatchObject({ reversal: { before: { unset: true }, applied: { value: true } } });
                const restored = await action({ actionId: 'settings.set', input: { anchor, value: false,
                    reversal: { kind: 'restore', ...applied.reversal } } });
                expect.soft(restored).toEqual({ anchor, unset: true, settingsVersion: 7 });
                expect(SettingsDeclarationActionOutputSchemasV1['settings.set'].safeParse(restored).success).toBe(true);
                expect(Object.hasOwn(raw, 'scmIncludeCoAuthoredBy')).toBe(false);
                return;
            }
            if (scenario === 'preferences') {
                expect(await action({ actionId: 'settings.get', input: { anchor: 'usage.coachPreferences', includeVersion: true } }))
                    .toEqual({ anchor: 'usage.coachPreferences', value: { v: 1, disabledChecks: [], modelSuggestion: 'suggest_with_estimates' }, settingsVersion: 4 });
                const value = { v: 1, disabledChecks: ['mcp_overhead'], modelSuggestion: 'complete_only' };
                race = false;
                expect(await action({ actionId: 'settings.set', input: { anchor: 'usage.coachPreferences', value, expectedSettingsVersion: 4 } }))
                    .toEqual({ anchor: 'usage.coachPreferences', value, settingsVersion: 5 });
                expect(raw).toEqual({ futureSibling: { retained: true }, usageCoachPreferencesV1: value });
                expect(await action({ actionId: 'settings.set', input: { anchor: 'usage.coachPreferences',
                    value: { ...value, disabledChecks: [] }, expectedSettingsVersion: 4 } }))
                    .toMatchObject({ ok: false, errorCode: 'account_settings_mutation_conflict' });
                expect(raw.usageCoachPreferencesV1).toEqual(value);
                return;
            }
            if (scenario === 'history') {
                retainHistory = false;
                const applied = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(await action({ actionId: 'settings.set',
                    input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: false, reversal: { kind: 'capture' } } }));
                expect(applied).toMatchObject({ reversal: { beforeVersion: 5, appliedVersion: 6, before: { unset: true }, applied: { value: false } } });
                expect(history.size).toBe(0);
                expect(await action({ actionId: 'settings.set', input: { anchor: applied.anchor, value: false,
                    reversal: { kind: 'restore', ...applied.reversal } } })).toMatchObject({ anchor: applied.anchor, value: true });
                expect(raw).toEqual({ futureSibling: { retained: 'winner' } });
                const inverted = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(await action({ actionId: 'settings.set',
                    input: { anchor: 'account.analytics', value: false, reversal: { kind: 'capture' } } }));
                expect(inverted).toMatchObject({ value: false, reversal: { before: { unset: true }, applied: { value: true } } });
                expect(raw.analyticsOptOut).toBe(true);
                expect(await action({ actionId: 'settings.set', input: { anchor: inverted.anchor, value: false,
                    reversal: { kind: 'restore', ...inverted.reversal } } })).toMatchObject({ anchor: inverted.anchor, value: true });
                expect(raw).toEqual({ futureSibling: { retained: 'winner' } });
                return;
            }
            if (scenario === 'scope') {
                const applied = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(await action({ actionId: 'settings.set',
                    input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: false, reversal: { kind: 'capture' } } }));
                if (!applied.reversal) throw new Error('Missing owner reversal');
                const otherHome = await upsertAndActivateServer({ serverUrl: 'https://settings-other-home.test', scope: 'tab' });
                const otherToken = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'other-account' })), 'base64url')}.signature`;
                vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: otherToken });
                storage.setState({ settingsScope: { serverId: otherHome.id, accountId: 'other-account' }, settingsVersion: version });
                const otherAccount = await captureLazyActionAccountContext(otherHome.id);
                try {
                    expect(await createAction(otherAccount)({ actionId: 'settings.set', input: { anchor: applied.anchor, value: true,
                    reversal: { kind: 'restore', ...applied.reversal } } }))
                        .toMatchObject({ ok: false, errorCode: 'setting_reversal_scope_mismatch' });
                    expect(version).toBe(6);
                    expect(raw.showLineNumbers).toBe(false);
                } finally { otherAccount.dispose(); }
                return;
            }
            if (scenario === 'owner') {
            const applied = await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: false, reversal: { kind: 'capture' } } });
            const firstReceipt = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(applied);
            expect(firstReceipt).toEqual({
                anchor: 'sourceControl.showLineNumbersInDiffs', value: false, settingsVersion: 6, reversal: { beforeVersion: 5, appliedVersion: 6,
                    scope: { serverId: home.id, accountId: 'settings-account' },
                    before: { unset: true }, applied: { value: false } },
            });
            for (const scope of [{ serverId: 'another-home', accountId: 'settings-account' }, { serverId: home.id, accountId: 'another-account' }]) {
                expect(await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: true,
                    reversal: { kind: 'restore', ...firstReceipt.reversal, scope } } }))
                    .toMatchObject({ ok: false, errorCode: 'setting_reversal_scope_mismatch' });
                expect(version).toBe(6);
                expect(raw.showLineNumbers).toBe(false);
            }
            expect(raw).toEqual({ futureSibling: { retained: 'winner' }, showLineNumbers: false });
            const restore = () => action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: false,
                reversal: { kind: 'restore', ...firstReceipt.reversal } } });
            expect(await restore()).toMatchObject({ anchor: 'sourceControl.showLineNumbersInDiffs', value: true });
            expect(raw).toEqual({ futureSibling: { retained: 'winner' } });
            expect(await restore()).toMatchObject({ ok: false, errorCode: 'account_settings_mutation_conflict' });
            expect(raw).toEqual({ futureSibling: { retained: 'winner' } });
            expect(await action({ actionId: 'settings.get', input: { anchor: 'sourceControl.showLineNumbersInDiffs', includeVersion: true } }))
                .toEqual({ anchor: 'sourceControl.showLineNumbersInDiffs', value: true, settingsVersion: 7 });
            expect(await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: false, expectedSettingsVersion: 7 } }))
                .toEqual({ anchor: 'sourceControl.showLineNumbersInDiffs', value: false, settingsVersion: 8 });
            expect(await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: true, expectedSettingsVersion: 7 } }))
                .toMatchObject({ ok: false, errorCode: 'account_settings_mutation_conflict' });
            expect(raw).toEqual({ futureSibling: { retained: 'winner' }, showLineNumbers: false });
            expect(await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: false, reversal: { kind: 'capture' } } }))
                .toEqual({ anchor: 'sourceControl.showLineNumbersInDiffs', value: false, settingsVersion: 8, reversalUnavailableReason: 'no_change' });
            const secondApply = await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: true, reversal: { kind: 'capture' } } });
            const secondReceipt = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(secondApply);
            expect(secondApply).toMatchObject({ reversal: { beforeVersion: 8, appliedVersion: 9, before: { value: false }, applied: { value: true } } });
            // An unrelated CAS winner is safe to rebase over. To test refusal,
            // the intervening writer must actually change the captured setting.
            raw = { ...raw, showLineNumbers: false };
            version += 1;
            expect(await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: false,
                reversal: { kind: 'restore', ...secondReceipt.reversal } } }))
                .toMatchObject({ ok: false, errorCode: 'account_settings_mutation_conflict' });
            expect(raw).toEqual({ futureSibling: { retained: 'winner' }, showLineNumbers: false });
            expect.soft(await action({ actionId: 'settings.get', input: { anchor: 'usage.coachPreferences', includeVersion: true } }))
                .toEqual({ anchor: 'usage.coachPreferences', value: { v: 1, disabledChecks: [], modelSuggestion: 'suggest_with_estimates' }, settingsVersion: 10 });
                return;
            }
            const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 }, timeZoneOffsetMinutes: 0,
                ...(scenario === 'coachPreferences' ? { session: 'coach-session' } : {}) });
            // Undo deliberately needs no surviving finding. Its proof is the real
            // setting owner's receipt plus an authorized read through the actual query owner.
            const evidenceKey = 'captured-setting-receipt';
            const actionsSettings = (await account.readSettings()).actionsSettingsV1;
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({
                settingsDeclarationAction: args => action({ actionId: args.actionId, input: args.input, context: args.context }),
                usageActions: createUiUsageActionPorts(account),
                // This authenticated Account explicitly permits these effects. Its real parsed policy owns every nested decision.
                readActionsSettings: () => actionsSettings,
            }));
            const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionsSettings } as const;
            if (scenario === 'coachPreferences') {
                const entry = getUsageQueryResourceStore(account).getEntry({ hostRead: 'usage.query', input: projectNativeJsonValueForTransport({ queries: [query] }) });
                releaseUsage = entry.subscribe(() => {}, true);
                await entry.refresh();
                const queried = await executor.execute('usage.query', { queries: [query] }, context);
                const batch = UsageQueryBatchResultSchema.parse(queried.ok ? queried.result : undefined);
                expectCompactUsageActionSnapshot(batch, UsageQueryBatchResultSchema.parse(decodeUsageQueryResource(entry.getSnapshot().value!)));
                expect(entry.getSnapshot().subscription).toBe('live');
                const finding = batch.results[0]?.coach?.findings.find(row => row.detectorId === 'duplicated_instructions');
                expect(finding).toMatchObject({ remedy: { kind: 'prepared_session' } });
                if (!finding) throw new Error('Expected actual retained-composition finding');
                const evidenceKey = finding.evidenceKey;
                const suppressions = createUiCoachSuppressionPort(account);
                const otherSuppression = { kind: 'dismissed', evidenceKey: 'another-finding' };
                await suppressions.edit({ evidenceKey: otherSuppression.evidenceKey, dismissed: true });
                // Suppression state belongs to KV, independently of the Settings projection.
                storage.setState({ settings: { ...storage.getState().settings, usageCoachPreferencesV1: {
                    ...storage.getState().settings.usageCoachPreferencesV1,
                } } });
                const updated = await executor.execute('settings.set', { anchor: 'usage.coachPreferences',
                    value: { v: 1, disabledChecks: [], modelSuggestion: 'off' } }, context);
                expect(updated, JSON.stringify(updated)).toMatchObject({ ok: true });
                expect(kv.read(USAGE_COACH_SUPPRESSIONS_KV_KEY)).toBeDefined();
                expect((await suppressions.read()).suppressions).toEqual([otherSuppression]);
                const preferencesBefore = structuredClone(raw.usageCoachPreferencesV1);
                const settingsVersionBefore = version;
                expect(await executor.execute('usage.coach.dismiss', { query, evidenceKey, dismissed: true }, context))
                    .toMatchObject({ ok: true, result: { kind: 'preference_updated', evidenceKey, dismissed: true } });
                expect(await suppressions.read()).toEqual({ v: 1, suppressions: [otherSuppression, { kind: 'dismissed', evidenceKey }] });
                await entry.refresh();
                const untilMs = Date.now() + 60_000;
                expect(await executor.execute('usage.coach.snooze', { query, evidenceKey, untilMs }, context))
                    .toMatchObject({ ok: true, result: { kind: 'preference_updated', evidenceKey, untilMs } });
                expect((await suppressions.read()).suppressions).toEqual([otherSuppression, { kind: 'snoozed', evidenceKey, untilMs }]);
                await entry.refresh();
                expect(await executor.execute('usage.coach.snooze', { query, evidenceKey, untilMs: null }, context))
                    .toMatchObject({ ok: true, result: { kind: 'preference_updated', evidenceKey, untilMs: null } });
                expect((await suppressions.read()).suppressions).toEqual([otherSuppression]);
                await entry.refresh();
                await executor.execute('usage.coach.dismiss', { query, evidenceKey, dismissed: true }, context);
                await entry.refresh();
                kvRace = true;
                expect(await executor.execute('usage.coach.dismiss', { query, evidenceKey, dismissed: false }, context))
                    .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
                expect((await suppressions.read()).suppressions).toEqual([otherSuppression, { kind: 'dismissed', evidenceKey }]);
                await entry.refresh();
                expect(await executor.execute('usage.coach.dismiss', { query, evidenceKey, dismissed: false }, context))
                    .toMatchObject({ ok: true, result: { kind: 'preference_updated', evidenceKey, dismissed: false } });
                expect((await suppressions.read()).suppressions).toEqual([otherSuppression]);
                expect(raw.usageCoachPreferencesV1).toEqual(preferencesBefore);
                expect(version).toBe(settingsVersionBefore);
                expect(await executor.execute('settings.set', { anchor: 'usage.coachPreferences',
                    value: { v: 1, disabledChecks: ['outside_usage'], modelSuggestion: 'off' } }, context)).toMatchObject({ ok: true });
                expect(raw.usageCoachPreferencesV1).toEqual({ v: 1, disabledChecks: ['outside_usage'], modelSuggestion: 'off' });
                expect((await suppressions.read()).suppressions).toEqual([otherSuppression]);
                return;
            }
            const capture = async () => {
                const applied = await executor.execute('settings.set', { anchor: 'sourceControl.showLineNumbersInDiffs', value: false,
                    reversal: { kind: 'capture' } }, context);
                expect(applied.ok, JSON.stringify(applied)).toBe(true);
                const receipt = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(applied.ok ? applied.result : undefined);
                if (!('value' in receipt) || !receipt.reversal) throw new Error('Expected real setting owner capture');
                return UsageCoachReversalSchema.parse({ kind: 'setting', anchor: receipt.anchor, appliedValue: receipt.value, owner: receipt.reversal });
            };
            // The first write rebases over the fixture’s concurrent sibling update.
            const beforeVersion = version + 1;
            const reversal = await capture();
            expect(reversal).toMatchObject({ kind: 'setting', owner: { beforeVersion, appliedVersion: beforeVersion + 1,
                before: { value: true }, applied: { value: false } } });
            expect(raw.showLineNumbers).toBe(false);
            const queried = await executor.execute('usage.query', { queries: [query] }, context);
            expect(queried).toMatchObject({ ok: true, result: { results: [{ accounting: { totals: { eventCount: 0 } } }] } });
            const undone = await executor.execute('usage.coach.undo', { query, evidenceKey, reversal }, context);
            expect(undone, JSON.stringify(undone))
                .toMatchObject({ ok: true, result: { kind: 'undone', evidenceKey } });
            expect(raw.showLineNumbers).toBe(true);
            const staleReversal = await capture();
            await action({ actionId: 'settings.set', input: { anchor: 'sourceControl.showLineNumbersInDiffs', value: true } });
            expect(await executor.execute('usage.coach.undo', { query, evidenceKey, reversal: staleReversal }, context))
                .toMatchObject({ ok: false, errorCode: 'account_settings_mutation_conflict' });
            expect(raw.showLineNumbers).toBe(true);
        } finally { releaseUsage?.(); account.dispose(); storage.setState(previous); }
    });
    it('admits a public-link-only WorkBoard audience for native reads without assuming unavailable publications are absent', async () => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-public-audience.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const row: Artifact = { id: artifactId, ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind: 'work-board.v1', title: 'Board' }),
            body: encodePlainArtifactStoredContent({ body: '{}' }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        let publicAudience: unknown = 'retained';
        runtimeFetch.mockImplementation(async (url: unknown) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === `/v1/artifacts/${artifactId}`) return json({ ...row, ownerDisplayName: 'Nora', publicAudience });
            if (path === `/v1/artifacts/${artifactId}/access/grants`) return json({ artifactId, ownerAccountId: 'artifact-account', access: 'owner', grants: [] });
            if (path === '/v1/public-shares') return json({ error: 'not_found' }, 404);
            throw new Error(`Unexpected route ${path}`);
        });
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'artifact-account' }, artifacts: {} });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            await expect(account.readArtifactContent(artifactId)).resolves.toMatchObject({ shared: true, publicAudience: 'retained' });
            expect(storage.getState().artifacts[artifactId]).toBeUndefined();
            await expect(account.workflowArtifacts.read(artifactId)).resolves.toMatchObject({ shared: true, publicAudience: 'retained' });
            expect(storage.getState().artifacts[artifactId]).toMatchObject({ publicAudience: 'retained' });
            const ordinary = createUiArtifactAction(account);
            expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await ordinary({ actionId: 'artifact.get',
                input: { artifactId }, context: { surface: 'ui' } }))).toMatchObject({ artifact: { publicAudience: 'retained', ownerDisplayName: 'Nora' } });
            publicAudience = 'none';
            storage.setState({ artifacts: {} });
            await expect(account.readArtifactContent(artifactId)).resolves.toMatchObject({ shared: false });
            expect(storage.getState().artifacts[artifactId]).toBeUndefined();
            await expect(account.workflowArtifacts.read(artifactId)).resolves.toMatchObject({ shared: false });
            for (const value of [undefined, 'future-audience']) {
                publicAudience = value;
                await expect(account.workflowArtifacts.read(artifactId)).rejects.toMatchObject({ code: 'content_unavailable' });
                expect(storage.getState().artifacts[artifactId]).toMatchObject({ publicAudience: 'unknown' });
            }
            expect(runtimeFetch.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/public-shares')).toBe(false);
        } finally { account.dispose(); storage.setState(previous); }
    });
    it('carries the Home view-only refusal from a shared Design save to the person', async () => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-view-only.test', scope: 'tab' });
        const accountId = 'artifact-account';
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const artifact = { ...createPlainArtifactHttpFixture({ id: artifactId, title: 'Design',
            header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Design' }, body: '{}',
            isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, 'design-owner'),
            access: 'view' as const };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {} });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === `/v1/artifacts/${artifactId}`) return init?.method === 'POST'
                ? json({ error: 'artifact_view_only' }, 403) : json(projectArtifactBoundaryReadRow(artifact));
            if (path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), id =>
                ({ artifactId: id, ok: true, artifact: projectArtifactBoundaryReadRow(artifact), recipientCensus: null }));
            throw new Error(`Unexpected route ${path}`);
        });
        storage.setState({ settingsScope: { serverId: home.id, accountId }, artifacts: {} });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const failure = await createUiArtifactAction(account)({
                actionId: 'artifact.update',
                input: { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
                    header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Design' }, body: 'Updated Design' },
                context: { surface: 'plugin' },
            });
            expect.soft(failure).toMatchObject({ ok: false, errorCode: 'artifact_view_only' });
            expect(resolveActionExecutionFailureMessage(failure, t('common.requestFailed')))
                .toBe(t('errors.itemViewOnly'));
        } finally { account.dispose(); storage.setState(previous); }
    });

    it.each([
        ['the owner of a document in no Project', { access: 'owner', details: 'note' }, {}],
        ['the owner of a document without details', { access: 'owner', details: 'none' }, {}],
        ["the owner of a device that can't open the managers' part", { access: 'owner', details: 'private Project', key: 'unopenable' }, undefined],
        ["a new admin who has only the readers' part so far", { access: 'admin', details: 'note' }, undefined],
        ['a new admin to whom the Home gave no details', { access: 'admin', details: 'none' }, undefined],
        ['an admin who has both keys', { access: 'admin', details: 'note', key: 'available' }, {}],
    ] as const)('tells %s where an encrypted document is filed', async (_reader, { access, details, key }: Readonly<{
        access: 'owner' | 'admin'; details: 'note' | 'none' | 'private Project'; key?: 'available' | 'unopenable' }>, filing) => {
        const previous = storage.getState();
        const secret = new Uint8Array(32).fill(24);
        const { home, currentness } = await prepareArtifactActionHome('https://artifact-filing-known.test', 'e2ee', secret);
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token, secret: encodeBase64(secret, 'base64url') });
        const { Encryption: AccountEncryption } = await import('@/sync/encryption/encryption');
        const [own, other] = await Promise.all([AccountEncryption.create(secret), AccountEncryption.create(new Uint8Array(32).fill(28))]);
        const [dataKey, managersKey] = [new Uint8Array(32).fill(26), new Uint8Array(32).fill(27)];
        const wrap = async (device: Encryption, key: Uint8Array, purpose: 'artifact' | 'artifact-provenance') =>
            encodeBase64(await device.encryptEncryptionKey(key, { suite: 'legacy', purpose }));
        const cipher = new ArtifactEncryption(dataKey);
        const id = 'c3424bd2-1c56-4f3e-b30a-52a849c2ad8f';
        const row = { id, ownerAccountId: access === 'owner' ? 'artifact-account' : 'colleague', access, encryptionMode: 'e2ee' as const, publicAudience: 'none' as const,
            header: await cipher.encryptHeader({ kind: 'markdown', title: 'Plan' }), dataEncryptionKey: await wrap(own, dataKey, 'artifact'),
            provenance: details === 'none' ? null : await sealArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: id, bodyVersion: 1,
                provenance: { savedBy: { kind: 'person', accountId: 'colleague' }, ...(details === 'note' ? {} : { projectKey: '/private/web' }) },
                dataKey: managersKey, contentDataKey: dataKey }),
            provenanceDataEncryptionKey: key ? await wrap(key === 'available' ? own : other, managersKey, 'artifact-provenance') : null,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const recipientCensus = { artifactId: id, ownerAccountId: row.ownerAccountId, access, encryptionMode: 'e2ee',
            dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey,
            provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey, recipients: [] };
        const stored = { ...row, body: await cipher.encryptBody({ body: 'Text' }) };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            const path = target.pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'e2ee', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(currentness);
            if (path === '/v1/artifacts') return createArtifactListHttpResponse(target, [row]);
            if (path === `/v1/artifacts/${id}`) return json(stored);
            if (path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)),
                artifactId => ({ artifactId, ok: true, artifact: stored, recipientCensus }));
            if (path === `/v1/artifacts/${id}/access/recipients`) return json(recipientCensus);
            throw new Error(`Unexpected route ${path}`);
        });
        storage.setState({ settingsScope: { serverId: home.serverIdentityId ?? home.id, accountId: 'artifact-account' }, artifacts: {} });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const artifactAction = createUiArtifactAction(account);
            const context = { surface: 'ui' as const };
            const listed = ArtifactActionOutputSchemasV1['artifact.list'].parse(
                await artifactAction({ actionId: 'artifact.list', input: { includeFiling: true }, context }));
            const named = ArtifactActionOutputSchemasV1['artifact.list'].parse(
                await artifactAction({ actionId: 'artifact.list', input: { artifactIds: [id] }, context }));
            const opened = ArtifactActionOutputSchemasV1['artifact.get'].parse(
                await artifactAction({ actionId: 'artifact.get', input: { artifactId: id }, context }));
            expect([listed.items[0]?.filing, named.items[0]?.filing, opened.artifact?.filing]).toEqual([filing, filing, filing]);
        } finally { account.dispose(); storage.setState(previous); }
    });

    it('says that an encrypted Team Design is waiting for its recipient key', async () => {
        const previous = storage.getState();
        const accountId = 'artifact-account';
        const secret = new Uint8Array(32).fill(24);
        const { home, currentness } = await prepareArtifactActionHome('https://artifact-team-key.test', 'e2ee', secret);
        const serverId = home.serverIdentityId ?? home.id;
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token, secret: encodeBase64(secret, 'base64url') });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const locked = { id: artifactId, owner: { kind: 'team', teamId: 'design-team' }, access: 'view',
            encryptionMode: 'e2ee', publicAudience: 'none', kindHint: DESIGN_WORK_ARTIFACT_KIND_V1,
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'e2ee', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(currentness);
            if (path === `/v1/artifacts/${artifactId}`) return json({ error: 'artifact_content_unavailable', reason: 'key_not_held' }, 409);
            if (path === '/v1/artifacts/read') {
                const request = JSON.parse(String(init?.body));
                return createArtifactReadBatchHttpResponse(request, id => request.projection === 'headers'
                    ? { artifactId: id, ok: true, artifact: locked }
                    : { artifactId: id, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false });
            }
            throw new Error(`Unexpected route ${path}`);
        });
        storage.setState({ settingsScope: { serverId, accountId }, artifacts: {} });
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const failure = await createUiArtifactAction(account)({
                actionId: 'artifact.get', input: { artifactId }, context: { surface: 'plugin' },
            });
            expect.soft(storage.getState().artifacts[artifactId], JSON.stringify(failure)).toMatchObject({
                isDecrypted: false, access: 'view', availability: { kind: 'locked', reason: 'key_not_held' },
            });
            expect.soft(failure).toMatchObject({ ok: false, errorCode: 'content_unavailable', details: { reason: 'key_not_held' } });
            expect(resolveActionExecutionFailureMessage(failure, t('common.requestFailed')))
                .toContain(t('artifacts.browser.locked.title'));
        } finally { account.dispose(); storage.setState(previous); }
    });

    it('tells a Home-managed recipient why a shared encrypted Design or Workflow cannot open', async () => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-plain-recipient.test', scope: 'tab' });
        const accountId = 'artifact-account';
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const workflowId = '22222222-2222-4222-8222-222222222222';
        const locked = { ownerAccountId: 'owner', access: 'view', encryptionMode: 'e2ee', publicAudience: 'none',
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {} });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === `/v1/artifacts/${artifactId}` || path === `/v1/artifacts/${workflowId}`) {
                return json({ error: 'recipient_key_unavailable', reason: 'plain_account' }, 409);
            }
            if (path === '/v1/artifacts/read') {
                const request = JSON.parse(String(init?.body));
                if (request.projection === 'headers') {
                    return createArtifactReadBatchHttpResponse(request, id => ({ artifactId: id, ok: true, artifact: {
                        ...locked, id, kindHint: id === artifactId ? DESIGN_WORK_ARTIFACT_KIND_V1 : 'workflow-definition.v1',
                    } }));
                }
            }
            throw new Error(`Unexpected route ${path}`);
        });
        storage.setState({ settingsScope: { serverId: home.id, accountId }, artifacts: {} });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const failure = await createUiArtifactAction(account)({
                actionId: 'artifact.get', input: { artifactId }, context: { surface: 'plugin' },
            });
            expect(storage.getState().artifacts[artifactId]).toMatchObject({
                isDecrypted: false, availability: { kind: 'locked', reason: 'plain_account' },
            });
            expect.soft(failure).toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable', details: { reason: 'plain_account' } });
            expect.soft(resolveActionExecutionFailureMessage(failure, t('common.requestFailed'))).toBe(t('artifacts.browser.locked.plainBody'));

            const { createWorkflowDefinitionActions } = await import('@happier-dev/protocol/actions');
            const definitions = createWorkflowDefinitionActions({ artifactStore: account.workflowArtifacts,
                encodeListCursor: account.encodeArtifactListCursor, assertDefinitionWriteAllowed: () => {} });
            await expect(definitions.get({ definitionId: workflowId })).rejects.toMatchObject({
                code: 'recipient_key_unavailable', details: { reason: 'plain_account' },
            });
        } finally { account.dispose(); storage.setState(previous); }
    });

    it('publishes admitted current reads once and removes a self-revoked Artifact without reopening it', async () => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-read-publication.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const row: Artifact = { id: artifactId, ownerAccountId: 'owner', access: 'view', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ title: 'Admitted' }),
            body: encodePlainArtifactStoredContent({ body: 'readable' }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        let revoked = false;
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === `/v1/artifacts/${artifactId}/access/grants` && init?.method === 'DELETE') {
                revoked = true;
                return json({ artifactId, ownerAccountId: 'owner', access: null, grants: [], changed: true });
            }
            if (path === `/v1/artifacts/${artifactId}`) return revoked ? json({ error: 'Artifact not found' }, 404) : json(row);
            throw new Error(`Unexpected route ${path}`);
        });
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'artifact-account' }, artifacts: {}, artifactsLoaded: false });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            expect(storage.getState().artifacts[artifactId]).toBeUndefined();
            const artifactAction = createUiArtifactAction(account);
            const invocation = { actionId: 'artifact.get' as const, input: { artifactId }, context: { surface: 'ui' as const } };
            const quiet = await artifactAction({ ...invocation, readOnly: true });
            expect(quiet).toMatchObject({ artifact: { artifactId, body: 'readable', revision: { headerVersion: 1, bodyVersion: 1 } } });
            expect(storage.getState().artifacts[artifactId]).toBeUndefined();
            expect(await artifactAction(invocation)).toEqual(quiet);
            const published = storage.getState().artifacts[artifactId];
            // One admitted read is not the list: the Library must keep loading, not show its first-visit state.
            expect(storage.getState().artifactsLoaded).toBe(false);
            expect(published).toMatchObject({ access: 'view', ownerAccountId: 'owner', isDecrypted: true, body: 'readable' });
            await artifactAction(invocation);
            expect(storage.getState().artifacts[artifactId]).toBe(published);
            await account.artifactAccessGrants.remove({ artifactId, principal: { kind: 'account', accountId: 'artifact-account' } });
            expect(storage.getState().artifacts[artifactId]).toBeUndefined();
            await expect(account.fetchArtifact(artifactId)).resolves.toBeNull();
            expect(storage.getState().artifacts[artifactId]).toBeUndefined();
        } finally { account.dispose(); storage.setState(previous); }
    });
    it.each([
        ['create', 'credential'], ['update', 'credential'], ['create', 'caller'], ['update', 'caller'],
    ] as const)('keeps the %s acknowledgement after %s retirement without publishing stale content', async (operation, retirement) => {
        const previousState = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: `https://artifact-retired-${operation}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        // The device credential notice is the retirement boundary; the fan-out, codecs and Account fencing remain real.
        const retire = (event: Parameters<typeof credentialStorage.replayHomeCredentialMutation>[0]) => credentialStorage.replayHomeCredentialMutation(event);
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const caller = new AbortController();
        const header = { title: 'Acknowledged', kind: 'home-hub-layout.v1', v: 1 };
        const body = 'acknowledged body';
        const before: Artifact = { id: artifactId, ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ title: 'Before' }),
            body: encodePlainArtifactStoredContent({ body: 'before' }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        storage.setState({ settingsScope: { serverId: home.id, accountId: 'artifact-account' }, artifacts: {} });
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === `/v1/artifacts/${artifactId}` && init?.method !== 'POST') return json(before);
            if (init?.method === 'POST' && (path === '/v1/artifacts' || path === `/v1/artifacts/${artifactId}`)) {
                if (retirement === 'credential') retire({ kind: 'credentials_removed', serverId: home.id, serverUrl: home.serverUrl });
                else caller.abort();
                if (operation === 'create') return json({ ...before, header: encodePlainArtifactStoredContent(header),
                    body: encodePlainArtifactStoredContent({ body }), headerVersion: 2, bodyVersion: 2 });
                return json({ success: true, headerVersion: 2, bodyVersion: 2 });
            }
            throw new Error(`Unexpected route ${path}`);
        });
        const account = await captureLazyActionAccountContext(home.id, caller.signal);
        try {
            if (operation === 'create') await expect(account.createArtifactDocument({ artifactId, header, body }))
                .resolves.toMatchObject({ artifactId, revision: { headerVersion: 2, bodyVersion: 2 }, artifact: { rawHeader: header, body } });
            else await expect(account.updateArtifactDocument({ artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header, body }))
                .resolves.toMatchObject({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
            expect(account.accountLifetime.isCurrent()).toBe(false);
            if (operation === 'create') expect(storage.getState().artifacts[artifactId]).toBeUndefined();
            else expect(storage.getState().artifacts[artifactId]).toMatchObject({ body: 'before', headerVersion: 1, bodyVersion: 1 });
            await expect(account.fetchArtifact(artifactId)).rejects.toMatchObject(retirement === 'credential'
                ? { code: 'action_account_scope_changed' } : { name: 'AbortError' });
        } finally { account.dispose(); storage.setState(previousState); }
    });

    it.each(['plain', 'e2ee'] as const)('admits a shared plain typed binary body through the captured keyholding resource for a %s caller', async callerMode => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-binary-resource.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(callerMode === 'plain' ? { token }
            : { token, secret: encodeBase64(new Uint8Array(32).fill(24), 'base64url') });
        const body = { blobId: '11111111-1111-4111-8111-111111111111', mime: 'image/png', sizeBytes: 4, sha256: 'a'.repeat(64) };
        const artifact = { id: 'binary-artifact',
            ownerAccountId: 'source-owner', access: 'edit', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            publicAudience: 'none', header: encodePlainArtifactStoredContent({ title: 'Image', kind: 'published.v1' }), body: encodePlainArtifactStoredContent({ body }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption') return json({ mode: callerMode, updatedAt: 0 });
            if (target.pathname === '/v1/artifacts/binary-artifact') return json(artifact);
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)),
                artifactId => artifactId === artifact.id ? { artifactId, ok: true, artifact, recipientCensus: null }
                    : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false });
            return json({ error: 'unexpected_route' }, 404);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            expect(await account.readArtifactPublicLinkResource('binary-artifact')).toMatchObject({ body, encryptionMode: 'plain', dataKey: null, access: 'edit' });
        } finally { account.dispose(); }
    });
    it('records the Store listing without changing the next frozen Prompt version', async () => {
        const { freezeArtifactForStore, recordArtifactPublishedAs } = await import('@/components/store/publish/freezeArtifactForStore');
        const home = await upsertAndActivateServer({ serverUrl: 'https://store-artifact-publication.test', scope: 'tab' });
        const accountId = 'artifact-account';
        const scope = { serverId: home.id, accountId };
        const tokenBody = encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url');
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: `header.${tokenBody}.signature` });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const header = { title: 'Source draft', kind: 'prompt_doc.v2', v: 1 };
        const body = JSON.stringify({ v: 1, markdown: 'Draft a release note.', createdAtMs: 1, updatedAtMs: 1 });
        let row: Artifact & { bodyVersion: number } = { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(header),
            body: encodePlainArtifactStoredContent({ body }), headerVersion: 3, bodyVersion: 4, seq: 4, createdAt: 1, updatedAt: 1 };
        const writes: ArtifactUpdateRequest[] = [];
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)),
                id => id === artifactId ? { artifactId, ok: true, artifact: row, recipientCensus: null }
                    : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false });
            if (path === `/v1/artifacts/${artifactId}`) {
                if (init?.method !== 'POST') return json(row);
                const write = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
                writes.push(write);
                row = {
                    ...row,
                    header: write.header ?? row.header,
                    body: write.body ?? row.body,
                    headerVersion: row.headerVersion + Number(write.header !== undefined),
                    bodyVersion: row.bodyVersion + Number(write.body !== undefined),
                };
                return json({ success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion });
            }
            throw new Error(`Unexpected route ${path}`);
        });
        const publishedAs = { indexUrl: 'https://store.test/index', listingId: 'draft' };

        const signal = new AbortController().signal;
        const first = await freezeArtifactForStore(scope, artifactId, signal);
        expect(first?.publication.payload.version).toBe('4');

        await expect(recordArtifactPublishedAs(scope, artifactId, publishedAs)).resolves.toBe(true);
        const again = await freezeArtifactForStore(scope, artifactId, signal);
        expect(again).toEqual({ ...first, publishedAs });
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({ expectedMetadataRevision: { headerVersion: 3, bodyVersion: 4 } });
        expect(writes[0]).not.toHaveProperty('body');
        expect(decodePlainArtifactStoredContent(writes[0]?.header ?? '')).toMatchObject({ ...header, publishedAs });
    });

    it('returns the committed Artifact create acknowledgement without depending on a subsequent read', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-create-acknowledgement.test', scope: 'tab' });
        await upsertAndActivateServer({ serverUrl: 'https://artifact-create-other-home.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const reads: string[] = [];
        let committed: Artifact | undefined;
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            expect(target.origin).toBe(home.serverUrl);
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (target.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
                const write = JSON.parse(String(init.body)) as ArtifactCreateRequest;
                // Exact-id create may acknowledge an incumbent row after a same-id race.
                committed = { ...write, ...projectArtifactStoredKind(write.kind), ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
                    header: encodePlainArtifactStoredContent({ title: 'Incumbent' }), body: encodePlainArtifactStoredContent({ body: 'incumbent body' }),
                    provenance: null, provenanceDataEncryptionKey: null,
                    headerVersion: 3, bodyVersion: 4, seq: 4, createdAt: 1, updatedAt: 2 };
                return json(committed);
            }
            reads.push(target.pathname);
            return json({ error: 'read_transport_unavailable' }, 403);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({ artifactAction: createUiArtifactAction(account) })));
            const caller = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
            expect(await execute('artifact.create', { artifactId, header: { title: 'Attempted' }, body: 'attempted body' }, caller))
                .toEqual({ ok: true, result: { artifactId, revision: { headerVersion: 3, bodyVersion: 4 } } });
            expect(committed?.id).toBe(artifactId);
            expect(reads).toEqual([]);
            expect(await account.workflowArtifacts.create({ artifactId, header: {}, body: 'workflow body' }))
                .toEqual({ artifactId, revision: { headerVersion: 3, bodyVersion: 4 } });
            const promptStore = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account);
            const create = { creationSource: 'request-identity', header: { title: 'Attempted' }, body: 'attempted body' };
            const first = await promptStore.create!(create);
            expect(first).toMatchObject({ acknowledgedBody: 'incumbent body', revision: { headerVersion: 3, bodyVersion: 4 } });
            expect(await promptStore.create!(create)).toEqual(first);
            const write = JSON.parse(String(runtimeFetch.mock.calls.filter(([, init]) => init?.method === 'POST').at(-1)?.[1]?.body)) as ArtifactCreateRequest;
            expect(artifactIdScopeMatchesAccountV1({ artifactId: write.id, idScope: write.idScope, accountId: 'artifact-account' })).toBe(true);
            expect(artifactIdScopeMatchesAccountV1({ artifactId: write.id, idScope: write.idScope, accountId: 'other-account' })).toBe(false);
            expect(reads).toEqual([]);
        } finally { account.dispose(); }
    });
    it.each([{ unclassified: false }, { unclassified: true }])('keeps indexed WorkBoard reads query-only with honest coverage (unclassified=$unclassified)', async ({ unclassified }) => {
        const home = await upsertAndActivateServer({ serverUrl: `https://board-listing-${unclassified}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const row = (id: string, header: Record<string, unknown>, kind: NonNullable<Artifact['kind']> | null): Artifact => ({
            id, kind, ...(kind === null ? {} : { kindHint: typeof header.kind === 'string' ? header.kind : null }),
            ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
            header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: 'retained body' }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        const board = (id: string) => ({ kind: 'work-board.v1', v: 1, title: id, pinnedInSessions: false, readsNeedsYou: false });
        const rows = [...Array.from({ length: 700 }, (_, index) => row(`other-${index}`, { kind: 'memory_doc.v1' }, 'other')),
            row('board-classified', board('board-classified'), 'work_board'),
            row('board-legacy', board('board-legacy'), unclassified ? null : 'work_board')];
        const urls: URL[] = [];
        const labeled: string[] = [];
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if ((target.pathname === '/v1/artifacts/board-legacy' || target.pathname === '/v1/artifacts/query-hints/batch') && init?.method === 'POST') {
                const batched = target.pathname.endsWith('/batch');
                expect(JSON.parse(String(init.body))).toEqual(batched
                    ? { items: [{ artifactId: 'board-legacy', kind: 'v1:work_board:work-board.v1', expectedHeaderVersion: 1 }] }
                    : { kind: 'v1:work_board:work-board.v1', expectedHeaderVersion: 1 });
                const legacy = rows.at(-1)!;
                legacy.kind = 'work_board'; legacy.kindHint = 'work-board.v1';
                labeled.push(legacy.id);
                return json(batched ? { items: [{ artifactId: legacy.id, success: true }] } : { success: true });
            }
            if (target.pathname !== '/v1/artifacts') return json({ error: 'unexpected_route' }, 404);
            urls.push(target);
            expect(target.searchParams.has('includeBody')).toBe(false);
            if (!target.searchParams.has('kind') && !target.searchParams.has('unclassified')) return json({ error: 'unfiltered_inventory_forbidden' }, 400);
            return createArtifactListHttpResponse(target, rows);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            for (let index = 0; index < 2; index++) {
                const page = await account.workflowArtifacts.list({ coarseKind: 'work_board' });
                expect(page.items.map(item => item.artifactId).sort()).toEqual(['board-classified', 'board-legacy']);
                expect(page.coverage).toBe('complete');
                expect(page.kindCoverage).toEqual(unclassified
                    ? { status: 'partial', unclassifiedCount: 1, reason: 'unclassified_legacy_rows' }
                    : undefined);
            }
            expect(labeled).toEqual([]);
            expect(urls.map(url => url.searchParams.get('unclassified') ?? url.searchParams.get('kind')))
                .toEqual(unclassified ? ['work_board', 'coarse', 'work_board', 'coarse'] : ['work_board', 'work_board']);
        } finally { account.dispose(); }
    });
    it.each([false, true])('keeps safe locked Team resources in the public list Action without opening content (lockedOnly=%s)', async lockedOnly => {
        const home = await upsertAndActivateServer({ serverUrl: `https://locked-team-artifact-list-${lockedOnly}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const locked = { id: 'locked-team-artifact', ownerAccountId: 'another-account', access: 'view', encryptionMode: 'e2ee',
            kind: 'other', kindHint: 'role.v1', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            publicAudience: 'retained', sharedTeamIds: ['selected-team'], sharedWithTeamScope: 'group',
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } };
        const readable: Artifact = { id: 'readable-team-artifact', ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
            kind: 'other', kindHint: null, header: encodePlainArtifactStoredContent({ title: 'Readable document' }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 2, createdAt: 1, updatedAt: 2,
            publicAudience: 'none', sharedTeamIds: ['selected-team'], sharedWithTeamScope: 'team_and_group' };
        const listRequests: URL[] = [];
        runtimeFetch.mockImplementation(async (input: unknown) => {
            const target = new URL(String(input));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (!lockedOnly && target.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (target.pathname === '/v1/account/encryption') {
                // The E2EE receiver has only its sign-in token, with no client encryption material.
                return json({ mode: lockedOnly ? 'e2ee' : 'plain', updatedAt: 0 });
            }
            expect(target.pathname).toBe('/v1/artifacts');
            listRequests.push(target);
            return json({ items: lockedOnly ? [locked] : [locked, readable], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } });
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({ artifactAction: createUiArtifactAction(account) })));
            const caller = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
            const result = await execute('artifact.list', { sharedWithTeamId: 'selected-team', teamResourceKind: 'otherArtifacts', limit: 3 }, caller);
            // Its kind is a fact the Home serves; its name stays hidden.
            const expectedItems = [{ artifactId: locked.id, header: { kind: 'role.v1' }, availability: locked.availability, sharedWithTeamScope: 'group' },
                ...(lockedOnly ? [] : [{ artifactId: readable.id, header: { title: 'Readable document' }, sharedWithTeamScope: 'team_and_group' }])];
            expect(result).toMatchObject({ ok: true, result: { items: expectedItems } });
            if (!result.ok) throw new Error(result.error);
            expect(ArtifactActionOutputSchemasV1['artifact.list'].parse(result.result).items).toHaveLength(expectedItems.length);
            expect(listRequests).toHaveLength(1);
            expect(listRequests[0]!.searchParams.get('sharedWithTeamId')).toBe('selected-team');
            expect(listRequests[0]!.searchParams.get('teamResourceKind')).toBe('otherArtifacts');
            expect(listRequests[0]!.searchParams.has('includeBody')).toBe(false);
        } finally { account.dispose(); }
    });
    it('selects ordinary Artifact lists across structural pages without leaking filters or truncating omitted limits', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://ordinary-artifact-selection.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const row = (id: string, title: string, kind: string, updatedAt: number, createdAt = updatedAt): Artifact => ({
            id, kind: 'other', kindHint: kind, ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
            header: encodePlainArtifactStoredContent({ title, kind }), body: encodePlainArtifactStoredContent({ body: 'retained body' }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt, updatedAt,
        });
        const internal = Array.from({ length: 495 * 3 }, (_, index) => row(`approval-${index}`, 'Internal', 'approval_request.v1', 3000 - index));
        const rows = [...internal, ...Array.from({ length: 500 }, (_, index) => row(`other-${index}`, 'Other', 'other.v1', 1000 - index)),
            row('zebra', 'Private zebra', 'published.v1', 2, 6000), row('alpha', 'Private alpha', 'published.v1', 1, 5000)];
        const urls: URL[] = [];
        runtimeFetch.mockImplementation(async (url: unknown) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            expect(target.origin).toBe(home.serverUrl);
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (target.pathname !== '/v1/artifacts') return json({ error: 'unexpected_route' }, 404);
            urls.push(target);
            return createArtifactListHttpResponse(target, rows);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({ artifactAction: createUiArtifactAction(account) })));
            const caller = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
            const selected = await execute('artifact.list', { search: 'PRIVATE', kind: 'published.v1', sort: 'title_asc', limit: 1 }, caller);
            expect(selected, JSON.stringify(selected)).toMatchObject({ ok: true, result: { items: [{ artifactId: 'alpha' }], nextCursor: expect.any(String) } });
            if (!selected.ok) throw new Error(selected.error);
            const first = ArtifactActionOutputSchemasV1['artifact.list'].parse(selected.result);
            expect(first.items.map(item => item.artifactId)).toEqual(['alpha']);
            const next = await execute('artifact.list', { search: 'PRIVATE', kind: 'published.v1', sort: 'title_asc', limit: 1, cursor: first.nextCursor }, caller);
            expect(next).toMatchObject({ ok: true, result: { items: [{ artifactId: 'zebra' }] } });
            if (!next.ok) throw new Error(next.error);
            expect(ArtifactActionOutputSchemasV1['artifact.list'].parse(next.result).nextCursor).toBeUndefined();
            const created = await execute('artifact.list', { search: 'PRIVATE', kind: 'published.v1', sort: 'created_desc' }, caller);
            if (!created.ok) throw new Error(created.error);
            expect(ArtifactActionOutputSchemasV1['artifact.list'].parse(created.result).items.map(item => item.artifactId)).toEqual(['zebra', 'alpha']);
            const beforePublicList = urls.length;
            const complete = await execute('artifact.list', {}, caller);
            if (!complete.ok) throw new Error(complete.error);
            expect(ArtifactActionOutputSchemasV1['artifact.list'].parse(complete.result).items).toHaveLength(rows.length - internal.length);
            expect(urls.length - beforePublicList).toBe(2);
            const structural = await account.workflowArtifacts.list({ limit: 500, includeBody: true });
            expect(structural.items).toHaveLength(500);
            expect(structural.items[0]).toMatchObject({ body: 'retained body' });
            expect(structural.nextCursor).toBeDefined();
            for (const url of urls) {
                expect(url.searchParams.has('search') || url.searchParams.has('kind') || url.searchParams.has('sort')).toBe(false);
            }
        } finally { account.dispose(); }
    });
    it('lists the Roles this Account can open beside one still waiting for its key', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://roles-beside-locked.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const row = { kind: 'other', kindHint: 'role.v1', encryptionMode: 'plain', publicAudience: 'none',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 } as const;
        const readable: Artifact = { ...row, id: 'own-role', ownerAccountId: 'artifact-account', access: 'owner',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind: 'role.v1', title: 'Reader' }),
            body: encodePlainArtifactStoredContent({ body: 'Role body' }) };
        const locked = { ...row, id: 'locked-role', ownerAccountId: 'another-account', access: 'view', encryptionMode: 'e2ee',
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' } };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (target.pathname === '/v1/artifacts') return json({ items: [locked, { ...readable, body: undefined }], hasUnclassified: false,
                coverage: { status: 'complete', unclassifiedCount: 0 } });
            // The Home refuses the content of a row it holds no key for.
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId =>
                artifactId === readable.id ? { artifactId, ok: true, recipientCensus: null, artifact: readable }
                    : { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false });
            return json({ error: 'unexpected_route' }, 404);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const page = await account.workflowArtifacts.list({ kind: 'role.v1', includeBody: true });
            expect(page.coverage).toBe('partial');
            expect(page.items.flatMap(item => 'body' in item ? [[item.artifactId, item.body]] : [])).toEqual([['own-role', 'Role body']]);
        } finally { account.dispose(); }
    });
    it.each(['updated', 'changed-kind', 'missing', 'refused', 'locked'] as const)('readmits selected Artifact bodies and their fresh projection (%s)', async outcome => {
        const home = await upsertAndActivateServer({ serverUrl: `https://selected-artifact-${outcome}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const stored: Artifact = { id: 'selected-role', kind: 'other', kindHint: 'role.v1', ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'plain',
            publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ kind: 'role.v1', title: 'Original' }),
            body: encodePlainArtifactStoredContent({ body: 'Original body' }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 };
        const currentHeader = { kind: outcome === 'changed-kind' ? 'memory_doc.v1' : 'role.v1', title: 'Current' };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (target.pathname === '/v1/artifacts') {
                expect(target.searchParams.has('includeBody')).toBe(false);
                return createArtifactListHttpResponse(target, [stored]);
            }
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId => {
                expect(artifactId).toBe(stored.id);
                if (outcome === 'missing') return { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
                if (outcome === 'refused') return { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false };
                return { artifactId, ok: true, recipientCensus: null, artifact: { ...stored,
                    header: encodePlainArtifactStoredContent(currentHeader), body: encodePlainArtifactStoredContent({ body: 'Current body' }),
                    headerVersion: 2, bodyVersion: 3, seq: 4, createdAt: 5, updatedAt: 6,
                    ...(outcome === 'locked' ? { body: 'unreadable content' } : {}) } };
            });
            return json({ error: 'unexpected_route' }, 404);
        });
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const pending = account.workflowArtifacts.list({ kind: 'role.v1', includeBody: true });
            if (outcome === 'refused') await expect(pending).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
            else if (outcome === 'locked') await expect(pending).resolves.toMatchObject({ coverage: 'partial', items: [] });
            else if (outcome === 'missing' || outcome === 'changed-kind') await expect(pending).resolves.toMatchObject({ coverage: 'complete', items: [] });
            else await expect(pending).resolves.toMatchObject({ coverage: 'complete', items: [{ artifactId: stored.id,
                header: currentHeader, body: 'Current body', headerVersion: 2, bodyVersion: 3, seq: 4, createdAt: 5, updatedAt: 6 }] });
        } finally { account.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('runs ordinary %s Artifact CRUD through the front door on the captured Home', async mode => {
        const secret = new Uint8Array(32).fill(24);
        const { home, currentness } = await prepareArtifactActionHome(`https://ordinary-artifacts-${mode}.test`, mode, secret);
        await upsertAndActivateServer({ serverUrl: `https://ordinary-focused-${mode}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(mode === 'plain' ? { token }
            : { token, secret: encodeBase64(secret, 'base64url') });
        const artifactId = '11111111-1111-4111-8111-111111111111';
        let stored: Artifact | undefined;
        const recipientCensus = () => {
            if (!stored) throw new Error('Expected stored Artifact');
            return { artifactId: stored.id, ownerAccountId: stored.ownerAccountId, access: stored.access, encryptionMode: mode,
                dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey,
                provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
                callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, recipients: [] };
        };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            expect(target.origin).toBe(home.serverUrl);
            if (target.pathname === '/v1/account/encryption/currentness') return json(currentness);
            if (target.pathname === '/v1/account/encryption') return json({ mode, updatedAt: 0 });
            if (target.pathname === '/v2/account/settings') return json({ content: null, version: 0 });
            if (target.pathname === ARTIFACT_UPLOAD_PATH_V1 && init?.method === 'POST') {
                const body = init.body;
                const frame = body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
                    ? await new (await import('expo-file-system')).File(body.uri).bytes()
                    : new Uint8Array(await new Response(body).arrayBuffer());
                const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, frame.indexOf(10)));
                if (metadata.kind !== 'create') throw new Error('Expected publication create');
                stored = { id: metadata.artifactId, header: metadata.header, body: metadata.body, dataEncryptionKey: metadata.dataEncryptionKey,
                    ...projectArtifactStoredKind(metadata.artifactKind),
                    provenance: metadata.provenance, provenanceDataEncryptionKey: metadata.provenanceDataEncryptionKey,
                    ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: mode, publicAudience: 'none',
                    seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1 };
                return json(stored);
            }
            if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
                const write = readArtifactFixtureCreate(init);
                stored = { ...write, ...projectArtifactStoredKind(write.kind), ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: mode, publicAudience: 'none',
                    seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1 };
                return json(stored);
            }
            if (target.pathname === '/v1/artifacts') return createArtifactListHttpResponse(target, stored ? [stored] : []);
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)),
                id => stored?.id === id ? { artifactId: id, ok: true, artifact: stored, recipientCensus: mode === 'plain' ? null : recipientCensus() }
                    : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false });
            if (stored && target.pathname.endsWith('/recipients')) return json(recipientCensus());
            if (stored && target.pathname === `/v1/artifacts/${stored.id}/html-preview`) return json({ url: `https://artifact-isolated.test/a/${stored.id}` });
            if (stored && init?.method === 'DELETE' && target.pathname === `/v1/artifacts/${stored.id}/revision/2/2`) {
                stored = undefined; return new Response(null, { status: 204 });
            }
            if (!stored || (target.pathname !== `/v1/artifacts/${stored.id}` && target.pathname !== `/v1/artifacts/${stored.id}/content/binary`)) return json({ error: 'not_found' }, 404);
            if (init?.method === 'DELETE') { stored = undefined; return new Response(null, { status: 204 }); }
            if (init?.method !== 'POST') return json(stored);
            const write = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
            if (write.expectedHeaderVersion !== stored.headerVersion || write.expectedBodyVersion !== stored.bodyVersion) return json({ success: false, error: 'version-mismatch' });
            stored = { ...stored, header: write.header!, body: write.body!, ...(write.kind === undefined ? {} : projectArtifactStoredKind(write.kind)),
                provenance: write.provenance === undefined ? stored.provenance : write.provenance,
                provenanceDataEncryptionKey: write.provenanceDataEncryptionKey === undefined ? stored.provenanceDataEncryptionKey : write.provenanceDataEncryptionKey,
                headerVersion: 2, bodyVersion: 2 };
            return json({ success: true, headerVersion: 2, bodyVersion: 2 });
        });
        const context = await captureLazyActionAccountContext(home.id);
        try {
            const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1,
                approvalWaivedSurfaces: { 'artifact.update': ['ui'], 'artifact.delete': ['ui'] } });
            const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({
                artifactAction: createUiArtifactAction(context),
                readActionsSettings: (actionContext) => actionContext.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1 }),
            })));
            const caller = { surface: 'ui' as const, authority: 'present_user' as const,
                actionCaller: { kind: 'host' as const }, actionsSettings };
            const firstHeader = { title: 'First private photo album', reviewQuestion: 'Which original photo fits?', sharerName: 'Nora Home Photographer' };
            const nextHeader = { ...firstHeader, title: 'Second private photo album', reviewQuestion: 'Which photo goes second?' };
            const expectEncryptedHeader = (header: typeof firstHeader) => {
                if (mode !== 'e2ee') return;
                const transportRow = JSON.stringify(stored);
                for (const fact of ['reviewQuestion', 'sharerName', ...Object.values(header)]) {
                    expect(transportRow).not.toContain(fact);
                }
            };
            expect(await execute('artifact.create', { artifactId, header: firstHeader, body: 'initial' }, caller))
                .toEqual({ ok: true, result: { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } } });
            const openedEnvelope = async () => {
                const row = stored!;
                if (mode === 'plain') return decodePlainArtifactStoredContent(row.body!);
                const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
                const encryption = await createEncryptionFromAuthCredentials((await TokenStorage.getCredentialsForServerUrl(home.serverUrl))!);
                return (await openArtifactFixtureCipher(row, encryption)).decryptBody(row.body!);
            };
            const openedProvenance = async () => {
                const row = stored!;
                const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
                const encryption = mode === 'e2ee' ? await createEncryptionFromAuthCredentials((await TokenStorage.getCredentialsForServerUrl(home.serverUrl))!) : null;
                const dataKey = row.provenanceDataEncryptionKey ? await encryption!.decryptEncryptionKey(row.provenanceDataEncryptionKey, { dataKeyPurpose: 'artifact-provenance' }) : null;
                return openArtifactPrivateRevisionMetadata({ mode, artifactId: row.id, bodyVersion: row.bodyVersion!, provenance: row.provenance, dataKey,
                    contentDataKey: mode === 'e2ee' ? await resolveArtifactDataKey({ artifact: row, encryption, artifactDataKeys: new Map() }) : null });
            };
            const openedPublicHeader = async () => {
                const row = stored!;
                if (mode === 'plain') return decodePlainArtifactStoredContent(row.header);
                const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
                const encryption = await createEncryptionFromAuthCredentials((await TokenStorage.getCredentialsForServerUrl(home.serverUrl))!);
                return (await openArtifactFixtureCipher(row, encryption)).decryptHeaderRaw(row.header);
            };
            expect(await openedEnvelope()).toEqual({ body: 'initial' });
            expect(await openedPublicHeader()).toMatchObject(firstHeader);
            expectEncryptedHeader(firstHeader);
            expect(await openedProvenance()).toEqual({ savedBy: { kind: 'person', accountId: 'artifact-account' } });
            expect(stored?.dataEncryptionKey === ARTIFACT_PLAIN_DATA_KEY_MARKER).toBe(mode === 'plain');
            expect(await execute('artifact.get', { artifactId }, caller)).toMatchObject({ ok: true, result: { artifact: { artifactId, body: 'initial', header: firstHeader } } });
            const listed = await execute('artifact.list', {}, caller);
            expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true, result: { items: [{ artifactId, header: firstHeader }] } });
            expect(await execute('artifact.update', { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: nextHeader, body: 'changed' }, caller))
                .toEqual({ ok: true, result: { artifactId, revision: { headerVersion: 2, bodyVersion: 2 } } });
            expect(await openedEnvelope()).toEqual({ body: 'changed' });
            expect(await openedPublicHeader()).toMatchObject(nextHeader);
            expectEncryptedHeader(nextHeader);
            expect(await execute('artifact.get', { artifactId }, caller)).toMatchObject({ ok: true, result: { artifact: { artifactId, body: 'changed', header: nextHeader } } });
            expect(await openedProvenance()).toEqual({ savedBy: { kind: 'person', accountId: 'artifact-account' } });
            expect(await execute('artifact.update', { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: {}, body: 'stale' }, caller))
                .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
            expect(await execute('artifact.delete', { artifactId, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }, caller))
                .toEqual({ ok: true, result: { artifactId, deleted: true } });
            expect(await execute('artifact.get', { artifactId }, caller)).toEqual({ ok: true, result: { artifact: null } });
            expect(await execute('artifact.publish_from_file', { path: 'result.txt' }, caller))
                .toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
            expect(await execute('artifact.publish_from_file', { path: 'result.txt' }, { ...caller, defaultSessionId: 'publication-session' }))
                .toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
            storage.setState({ sessions: { 'publication-session': createSessionFixture({ id: 'publication-session', serverId: home.id,
                metadata: { ...createSessionFixture().metadata!, path: '/workspace', machineId: 'publication-machine' } }) },
                machineListByServerId: { [home.id]: [createMachineFixture({ id: 'publication-machine' })] } });
            const download = vi.fn(async (request: { signal?: AbortSignal | null; destination: { writeBytes: (bytes: Uint8Array) => Promise<void>; close: () => Promise<void> } }) => {
                await request.destination.writeBytes(new TextEncoder().encode('<h1>Published</h1>'));
                await request.destination.close();
                return { ok: true as const, name: 'result.html', sizeBytes: 18 };
            });
            // This port is the remote workspace byte-transport boundary; Session lookup and publication remain real.
            // An Agent saves a file of its own project without a stored waiver; replacing one later still uses the persisted policy.
            const publicationSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'artifact.update': ['ui'] } });
            const publication = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({ artifactAction: createUiArtifactAction(context, {
                workspaceDownload: download,
            }), readActionsSettings: () => publicationSettings })));
            const publicationCaller = { kind: 'session', sessionId: 'publication-session', starterDepth: 0, turnDepth: 0 } satisfies NonNullable<ActionExecutorContext['actionCaller']>;
            const sessionCaller = { ...caller, serverId: home.id, runtimeAccountId: 'artifact-account',
                defaultSessionId: 'publication-session', actionCaller: publicationCaller };
            // Nobody is asked: it goes straight to the file, which has no transport here.
            expect(await execute('artifact.publish_from_file', { path: 'result.html' }, sessionCaller))
                .toMatchObject({ ok: false, errorCode: 'artifact_source_transfer_failed' });
            expect(stored).toBeUndefined();
            expect(download).not.toHaveBeenCalled();
            expect(await publication('artifact.publish_from_file', { path: 'result.html' }, { ...sessionCaller, runtimeAccountId: 'other-account' }))
                .toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
            expect(await publication('artifact.publish_from_file', { path: 'result.html' }, { ...sessionCaller, serverId: 'other-home' }))
                .toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
            expect(download).not.toHaveBeenCalled();
            const publishedResult = await publication('artifact.publish_from_file', { path: 'result.html' }, sessionCaller);
            expect(publishedResult).toEqual({ ok: true, result: { artifactId: expect.any(String), revision: { headerVersion: 1, bodyVersion: 1 } } });
            expect(publishedResult).not.toHaveProperty('result.previewUrl');
            expect(publishedResult).not.toHaveProperty('result.previewError');
            expect(JSON.stringify(publishedResult)).not.toContain('#d=');
            expect(await openedProvenance()).toEqual({ savedBy: { kind: 'agent', accountId: 'artifact-account', sessionId: 'publication-session' }, source: {
                sessionId: 'publication-session', machineId: 'publication-machine', path: 'result.html', sha: expect.any(String),
            } });
            expect(await openedPublicHeader()).not.toHaveProperty('source');
            expect(await openedEnvelope()).toEqual({ body: '<h1>Published</h1>' });
            expect(download).toHaveBeenCalledWith(expect.objectContaining({ serverId: home.serverIdentityId ?? home.id, machineId: 'publication-machine', rootPath: '/workspace', confinedToWorkingDirectory: true }));
            const published = stored;
            const publishedRead = await publication('artifact.get', { artifactId: published!.id }, caller);
            expect(publishedRead).toMatchObject({ ok: true, result: { artifact: { body: '<h1>Published</h1>', header: { kind: 'html' }, provenance: {
                source: { sessionId: 'publication-session', machineId: 'publication-machine', path: 'result.html', sha: expect.any(String) } } } } });
            expect(publishedRead).not.toHaveProperty('result.previewUrl');
            const calls = download.mock.calls.length;
            expect(await publication('artifact.publish_from_file', { path: '../private.txt' }, sessionCaller))
                .toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden' });
            expect(download).toHaveBeenCalledTimes(calls);
            const cancellation = new AbortController();
            download.mockImplementationOnce(async (request) => {
                await request.destination.writeBytes(new TextEncoder().encode('<h1>Cancelled</h1>'));
                cancellation.abort();
                expect(request.signal?.aborted).toBe(true);
                return { ok: true, name: 'result.html', sizeBytes: 18 };
            });
            expect(await publication('artifact.publish_from_file', { path: 'result.html' }, { ...sessionCaller, signal: cancellation.signal }))
                .toMatchObject({ ok: false });
            expect(stored).toBe(published);
            download.mockImplementationOnce(async () => {
                const session = storage.getState().sessions['publication-session'];
                storage.setState({ sessions: { 'publication-session': { ...session, metadata: { ...session.metadata!, path: '/different-workspace' } } } });
                return { ok: true, name: 'result.html', sizeBytes: 18 };
            });
            expect(await publication('artifact.publish_from_file', { path: 'result.html' }, sessionCaller))
                .toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
            expect(stored).toBe(published);
            download.mockImplementationOnce(async request => {
                await request.destination.writeBytes(new Uint8Array([0, 255, 128, 42]));
                await request.destination.close();
                return { ok: true, name: 'result.bin', sizeBytes: 4 };
            });
            expect(await publication('artifact.publish_from_file', { path: 'result.bin', mime: 'application/octet-stream' }, sessionCaller))
                .toMatchObject({ ok: true });
            expect(await openedPublicHeader()).not.toHaveProperty('source');
            expect(await openedEnvelope()).toMatchObject({ body: { mime: 'application/octet-stream', sizeBytes: 4 } });
            expect(await openedEnvelope()).not.toHaveProperty('provenance');
            const binarySource = (await openedProvenance())!.source;
            expect(binarySource).toMatchObject({ sessionId: 'publication-session', machineId: 'publication-machine', path: 'result.bin', sha: expect.any(String) });
            expect(await publication('artifact.update', { artifactId: stored!.id, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
                header: { title: 'Rewritten', source: { sessionId: 'forged' } }, body: 'replacement' }, caller)).toMatchObject({ ok: true });
            expect(await openedPublicHeader()).not.toHaveProperty('source');
            expect(await openedEnvelope()).toEqual({ body: 'replacement' });
            expect(await openedProvenance()).toEqual({ savedBy: { kind: 'person', accountId: 'artifact-account' }, source: binarySource });
        } finally { context.dispose(); }
    });
    it.each(['transform', 'account-mode'] as const)('cancels running %s acquisition and queued Settings transforms without losing the following captured-context write', async (phase) => {
        const home = await upsertAndActivateServer({ serverUrl: `https://profile-mutation-cancellation-${phase}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'profile-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        let raw: Record<string, unknown> = { futureSibling: { retained: true } };
        const started = createDeferred<void>();
        const held = createDeferred<void>();
        let modeSignal: AbortSignal | null | undefined;
        let holdMode = phase === 'account-mode';
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') {
                if (holdMode) {
                    holdMode = false;
                    modeSignal = init?.signal;
                    started.resolve();
                    await held.promise;
                }
                return json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v2/account/settings') {
                if (init?.method === 'POST') {
                    const write = JSON.parse(String(init.body)) as { content: { v: Record<string, unknown> } };
                    raw = write.content.v;
                    return json({ success: true, version: 5 });
                }
                return json({ content: { t: 'plain', v: raw }, version: 4 });
            }
            return json({ error: 'unexpected' }, 404);
        });
        const context = await captureLazyActionAccountContext(home.id);
        const followingContext = await captureLazyActionAccountContext(home.id);
        const controller = new AbortController();
        const queuedController = new AbortController();
        try {
            const mutation = context.mutateRawSettings(async current => {
                if (phase === 'transform') {
                    started.resolve();
                    await held.promise;
                }
                return { ...current, showLineNumbers: false };
            }, { signal: controller.signal });
            const rejected = expect(mutation).rejects.toMatchObject({ name: 'AbortError' });
            await started.promise;
            const cancelled = followingContext.mutateRawSettings(current => ({ ...current, crashReportsOptOut: true }), { signal: queuedController.signal });
            const queuedRejection = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
            // Reuse the cancelled acquisition's context too: a rejected pending
            // mode read must not poison its next operation.
            const following = (phase === 'account-mode' ? context : followingContext)
                .mutateRawSettings(current => ({ ...current, analyticsOptOut: true }));
            queuedController.abort();
            controller.abort();
            // A plain tail checks cancellation at entry; release the predecessor's
            // external preparation before observing queued settlement.
            held.resolve();
            await rejected;
            await queuedRejection;
            await expect(following).resolves.toMatchObject({ status: 'applied', settingsVersion: 5 });
            if (phase === 'account-mode') expect(modeSignal?.aborted).toBe(true);
            expect(raw).toEqual({ futureSibling: { retained: true }, analyticsOptOut: true });
            expect(await context.readRawSettings()).toEqual(raw);
        } finally { held.resolve(); context.dispose(); followingContext.dispose(); }
    });

    it('retains an issued Settings receipt before skipping cancelled queued work', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://settings-issued-cancellation.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'profile-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        let raw: Record<string, unknown> = { futureSibling: { retained: true } };
        let version = 4;
        const issued = createDeferred<void>();
        const acknowledgement = createDeferred<void>();
        const writes: Record<string, unknown>[] = [];
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') {
                if (init?.method !== 'POST') return json({ content: { t: 'plain', v: raw }, version });
                const write = JSON.parse(String(init.body)) as { content: { v: Record<string, unknown> }; expectedVersion: number };
                expect(write.expectedVersion).toBe(version);
                writes.push(write.content.v);
                if (writes.length === 1) {
                    issued.resolve();
                    await acknowledgement.promise;
                }
                raw = write.content.v;
                return json({ success: true, version: ++version });
            }
            return json({ error: 'unexpected' }, 404);
        });
        const context = await captureLazyActionAccountContext(home.id);
        const followingContext = await captureLazyActionAccountContext(home.id);
        const operation = new AbortController();
        const queued = new AbortController();
        try {
            let settled = false;
            const first = context.mutateRawSettings(current => ({ ...current, showLineNumbers: false }), { signal: operation.signal });
            const receipt = first.then(result => { settled = true; return result; });
            await issued.promise;
            const cancelled = followingContext.mutateRawSettings(current => ({ ...current, crashReportsOptOut: true }), { signal: queued.signal });
            const rejection = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
            const following = followingContext.mutateRawSettings(current => ({ ...current, analyticsOptOut: true }));
            operation.abort();
            queued.abort();
            expect(settled).toBe(false);
            expect(writes).toHaveLength(1);
            acknowledgement.resolve();
            await expect(receipt).resolves.toMatchObject({ status: 'applied', settingsVersion: 5 });
            await rejection;
            await expect(following).resolves.toMatchObject({ status: 'applied', settingsVersion: 6 });
            expect(raw).toEqual({ futureSibling: { retained: true }, showLineNumbers: false, analyticsOptOut: true });
        } finally { acknowledgement.resolve(); context.dispose(); followingContext.dispose(); }
    });

    it.each(['operation', 'invocation', 'account'] as const)('preserves an acknowledged Settings effect after %s retirement without publishing into a replacement Account', async (retirement) => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: `https://settings-receipt-${retirement}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const invocation = new AbortController();
        const operation = new AbortController();
        const replacementScope = { serverId: home.id, accountId: 'replacement-account' };
        let raw: Record<string, unknown> = { futureSibling: { retained: true } };
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return json({});
            if (path === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') {
                if (init?.method !== 'POST') return json({ content: { t: 'plain', v: raw }, version: 4 });
                const write = JSON.parse(String(init.body)) as { content: { v: Record<string, unknown> } };
                raw = write.content.v;
                // The transport has an actual durable success, but the invoker retires
                // while consuming its receipt. Only content disclosure remains scoped.
                return Object.assign(json({ success: true, version: 5 }), { json: async () => {
                    storage.setState({ settingsScope: replacementScope, settingsVersion: 77 });
                    if (retirement === 'operation') operation.abort();
                    else if (retirement === 'invocation') invocation.abort();
                    else await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: 'replacement-account' });
                    return { success: true, version: 5 };
                } });
            }
            return json({ error: 'unexpected' }, 404);
        });
        const context = await captureLazyActionAccountContext(home.id, invocation.signal);
        try {
            await expect(context.mutateRawSettings(current => ({ ...current, showLineNumbers: false }), { signal: operation.signal }))
                .resolves.toMatchObject({ status: 'applied', settingsVersion: 5 });
            expect(raw).toEqual({ futureSibling: { retained: true }, showLineNumbers: false });
            expect(storage.getState().settingsScope).toEqual(replacementScope);
            expect(storage.getState().settingsVersion).toBe(77);
        } finally { context.dispose(); storage.setState(previous); }
    });

    it('preserves an acknowledged Coach suppression after its Account retires without publishing into the replacement', async () => {
        const previous = storage.getState();
        const home = await upsertAndActivateServer({ serverUrl: 'https://coach-receipt-retirement.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        const kv = createAccountKvHttpFixture();
        const replacementScope = { serverId: home.id, accountId: 'replacement-account' };
        runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
            const url = new URL(String(input));
            const response = await kv.handleFetch(url, init);
            if (response) {
                if (url.pathname !== '/v1/kv' || init?.method !== 'POST') return response;
                const receipt: unknown = await response.json();
                // The KV boundary committed; retire the Account before its held acknowledgement is consumed.
                return Object.assign(json(receipt), { json: async () => {
                    storage.setState({ settingsScope: replacementScope, settingsVersion: 77 });
                    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: 'replacement-account' });
                    return receipt;
                } });
            }
            if (url.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (url.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            return json({});
        });
        const context = await captureLazyActionAccountContext(home.id);
        try {
            await expect(createUiCoachSuppressionPort(context).edit({ evidenceKey: 'retired-finding', dismissed: true })).resolves.toBeUndefined();
            expect(kv.read(USAGE_COACH_SUPPRESSIONS_KV_KEY)).toBeDefined();
            expect(context.accountLifetime.isCurrent()).toBe(false);
            expect(storage.getState().settingsScope).toEqual(replacementScope);
            expect(storage.getState().settingsVersion).toBe(77);
        } finally { context.dispose(); storage.setState(previous); }
    });

    it('rejects captured-scope retirement before dispatch and after an asynchronous read', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://artifact-retirement.test', scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
        let releaseRead: (() => void) | undefined;
        let readStarted: (() => void) | undefined;
        const started = new Promise<void>((resolve) => { readStarted = resolve; });
        runtimeFetch.mockImplementation(async (url: unknown) => {
            const target = new URL(String(url));
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 0 });
            if (target.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (target.pathname === '/v1/artifacts/held') {
                readStarted!();
                await new Promise<void>((resolve) => { releaseRead = resolve; });
                return json({ error: 'missing' }, 404);
            }
            return json({});
        });
        const context = await captureLazyActionAccountContext(home.id);
        try {
            const pending = context.workflowArtifacts.read('held');
            const rejected = expect(pending).rejects.toMatchObject({ code: 'action_account_scope_changed' });
            await started;
            expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: 'replacement-account' })).toBe(true);
            releaseRead!();
            await rejected;
            const dispatched = runtimeFetch.mock.calls.length;
            await expect(context.workflowArtifacts.delete('held', undefined)).rejects.toMatchObject({ code: 'action_account_scope_changed' });
            expect(runtimeFetch.mock.calls).toHaveLength(dispatched);
        } finally { context.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('reads, pages, creates, CAS-updates and deletes %s content on the captured Home', async (mode) => {
        const secret = new Uint8Array(32).fill(24);
        const { home, currentness } = await prepareArtifactActionHome(`https://workflow-artifacts-${mode}.test`, mode, secret);
        await upsertAndActivateServer({ serverUrl: `https://focused-artifacts-${mode}.test`, scope: 'tab' });
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(mode === 'plain'
            ? { token } : { token, secret: encodeBase64(secret, 'base64url') });
        let stored: (Artifact & { bodyVersion: number }) | undefined;
        const recipientCensus = () => {
            if (!stored) throw new Error('Expected stored Artifact');
            return { artifactId: stored.id, ownerAccountId: stored.ownerAccountId, access: stored.access, encryptionMode: stored.encryptionMode,
                dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey,
                provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
                callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey, recipients: [] };
        };
        const requests: URL[] = [];
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            requests.push(target);
            expect(target.origin).toBe(home.serverUrl);
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
            if (target.pathname === '/v1/account/encryption/currentness') return json(currentness);
            if (target.pathname === '/v1/account/encryption') return json({ mode, updatedAt: 0 });
            if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
                const body = readArtifactFixtureCreate(init);
                stored = { ...body, ...projectArtifactStoredKind(body.kind), ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: mode, publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 9, bodyWrittenBy: 'artifact-account' };
                return json(stored);
            }
            if (target.pathname === '/v1/artifacts') return json(stored ? [stored] : []);
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), id => {
                if (id === 'transport-error') return { artifactId: id, ok: false, error: 'artifact_access_forbidden', status: 403, retryable: false };
                if (id === 'locked') return { artifactId: id, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false };
                return stored?.id === id ? { artifactId: id, ok: true, artifact: stored, recipientCensus: stored.encryptionMode === 'plain' ? null : recipientCensus() }
                    : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
            });
            if (target.pathname.endsWith('/transport-error')) return json({ error: 'denied' }, 403);
            if (target.pathname.endsWith('/locked')) return json({ ...stored, id: 'locked', encryptionMode: 'e2ee', header: 'broken', dataEncryptionKey: 'unopenable' });
            if (stored && target.pathname.endsWith('/recipients')) return json(recipientCensus());
            if (!stored || target.pathname !== `/v1/artifacts/${stored.id}`) return json({ error: 'missing' }, 404);
            if (init?.method === 'DELETE') { stored = undefined; return new Response(null, { status: 204 }); }
            if (init?.method !== 'POST') return json(stored);
            const update = JSON.parse(String(init.body)) as ArtifactUpdateRequest;
            if (update.expectedHeaderVersion !== stored.headerVersion || update.expectedBodyVersion !== stored.bodyVersion) return json({ success: false, error: 'version-mismatch' });
            stored = { ...stored, header: update.header!, body: update.body!, provenance: update.provenance,
                ...(update.kind === undefined ? {} : projectArtifactStoredKind(update.kind)),
                ...(update.provenanceDataEncryptionKey === undefined ? {} : { provenanceDataEncryptionKey: update.provenanceDataEncryptionKey }),
                headerVersion: stored.headerVersion + Number(update.header !== undefined),
                bodyVersion: stored.bodyVersion + Number(update.body !== undefined) };
            return json({ success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion });
        });
        const context = await captureLazyActionAccountContext(home.id);
        try {
            const workflowBody = (text: string) => JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1,
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'review', document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            } });
            const body = workflowBody('Review');
            const artifactId = '11111111-1111-4111-8111-111111111111';
            const header = { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Workflow' } };
            const port = context.workflowArtifacts;
            expect(await port.read(artifactId)).toBeNull();
            await port.create({ artifactId, header, body });
            expect(stored?.id).toBe(artifactId);
            expect(stored?.dataEncryptionKey === ARTIFACT_PLAIN_DATA_KEY_MARKER).toBe(mode === 'plain');
            const encryption = (await context.resolveAccountEncryption()).encryption;
            const storedHeader = mode === 'plain' ? decodePlainArtifactStoredContent(stored!.header)
                : await (await openArtifactFixtureCipher(stored!, encryption)).decryptHeaderRaw(stored!.header);
            const expectedHeader = withArtifactExcerptV1({ ...header, previewSteps: ['Review'],
                previewAgents: [{ pluginId: 'happier.agent.claude', localId: 'claude' }], previewReviewScopes: [],
            }, body);
            // Encrypted content also says inside which item it belongs to. Readers never see that.
            expect(storedHeader).toEqual(mode === 'plain' ? expectedHeader : { ...expectedHeader, sealedFor: { artifactId, ownerAccountId: 'artifact-account' } });
            expect(await port.read(artifactId)).toEqual({ artifactId, ownerAccountId: 'artifact-account', access: 'owner', publicAudience: 'none',
                header: expectedHeader, body, storageMode: mode, updatedAt: 9,
                // Beside the author's note: whom the Home saw write it, and whether it opened with this Account's own key.
                bodyWrittenBy: 'artifact-account', ...(mode === 'e2ee' ? { authoredBy: 'account' } : { readerAccountMode: 'plain' }),
                provenance: { savedBy: { kind: 'person', accountId: 'artifact-account' } }, revision: { headerVersion: 1, bodyVersion: 1 } });
            // What this device seals into a start on somebody else's computer: the person's name goes along only as far as it can vouch for it.
            const sealedName = async () => (await readWorkflowRunSavedSourcesV1({ kind: 'saved', definitionId: artifactId,
                revision: { headerVersion: 1, bodyVersion: 1 } }, id => port.read(id), 'artifact-account'))[0]?.provenance?.savedBy?.accountId;
            expect(await sealedName()).toBe('artifact-account');
            const own = stored;
            // The Home alone calls this unencrypted, shared one the person's.
            stored = { ...own!, ownerAccountId: 'somebody-else', access: 'edit', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                header: encodePlainArtifactStoredContent(expectedHeader), body: encodePlainArtifactStoredContent({ body }), provenanceDataEncryptionKey: null,
                provenance: encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion: 1,
                    provenance: { savedBy: { kind: 'person', accountId: 'artifact-account' } } })) };
            expect(await sealedName()).toBe(mode === 'plain' ? 'artifact-account' : undefined);
            // A copy made for a Review names the author of Reviews only.
            if (mode === 'e2ee') for (const kindHint of ['workflow-definition.v1', 'review.v1']) {
                const { resolveArtifactDataKeyPurposeV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
                const dataKey = new Uint8Array(32).fill(91);
                const content = new ArtifactEncryption(dataKey);
                stored = { ...own!, kindHint, provenance: null, provenanceDataEncryptionKey: null,
                    dataEncryptionKey: Buffer.from(await encryption!.sealOwnResourceDataKey(dataKey, { custody: 'content-root', purpose: resolveArtifactDataKeyPurposeV1('review.v1') })).toString('base64'),
                    header: await content.encryptHeader({ ...expectedHeader, sealedFor: { artifactId, ownerAccountId: 'artifact-account' } }), body: await content.encryptBody({ body }) };
                expect(await port.read(artifactId).catch(() => null) ?? {}).not.toHaveProperty('authoredBy');
            }
            stored = own;
            const page = await port.list({ limit: 1, cursor: 'incoming-cursor' });
            expect(page.items[0]).toMatchObject({ artifactId, ownerAccountId: 'artifact-account', access: 'owner', header: expectedHeader, headerVersion: 1, updatedAt: 9 });
            expect(page.nextCursor).toBe(context.encodeArtifactListCursor(page.items[0]!));
            expect(requests.find((url) => url.searchParams.has('cursor'))?.searchParams.get('cursor')).toBe('incoming-cursor');
            expect(requests.find((url) => url.searchParams.has('limit'))?.searchParams.get('limit')).toBe('1');
            // Unreadable version details name nobody and keep nothing closed.
            const validStored = stored!;
            stored = { ...validStored, provenance: 'unreadable attribution' };
            const unattributed = await port.read(artifactId);
            expect(unattributed).toMatchObject({ artifactId, body });
            expect(unattributed?.provenance).toBeUndefined();
            // Header-only classification does not consume the body. An unreadable body fails a body/exact read closed.
            stored = { ...validStored, body: 'unreadable content' };
            expect(await port.list({ limit: 500, includeBody: false })).toMatchObject({
                coverage: 'complete', items: [{ artifactId, header: expectedHeader }],
            });
            await expect(port.read(artifactId)).rejects.toMatchObject({ code: 'content_unavailable' });
            stored = validStored;
            const nextHeader = { ...header, revision: { headerVersion: 2, bodyVersion: 2 } };
            expect(await port.update({ artifactId, expectedRevision: header.revision, header: nextHeader, body })).toEqual({ ok: true, revision: nextHeader.revision });
            expect(await port.update({ artifactId, expectedRevision: header.revision, header: nextHeader, body: workflowBody('Overwrite') })).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
            await expect(port.read('transport-error')).rejects.toMatchObject({ status: 403 });
            await expect(port.read('locked')).rejects.toMatchObject({ code: mode === 'e2ee' ? 'artifact_content_unavailable' : 'content_unavailable' });
            expect(await port.delete(artifactId, undefined)).toEqual({ ok: true });
            expect(await port.read(artifactId)).toBeNull();
            const promptHeader = { v: 1, kind: 'prompt_doc.v2', title: 'Saved prompt' };
            const prompt = await context.createArtifactDocument({ header: promptHeader, body: 'Saved prompt' });
            const promptId = prompt.artifactId;
            expect(await context.readArtifactContent(promptId)).toMatchObject({ body: 'Saved prompt', storageMode: mode });
            if (mode === 'e2ee') {
                const markdown = await context.updateArtifactDocument({
                    artifactId: promptId, expectedRevision: prompt.revision, header: { ...promptHeader, kind: 'markdown' }, body: 'Saved prompt',
                });
                expect(markdown).toMatchObject({ ok: true });
                const coldContext = await captureLazyActionAccountContext(home.id);
                try {
                    const opened = await coldContext.readArtifactContent(promptId, { fresh: true });
                    expect(opened).toMatchObject({ header: { kind: 'markdown' }, body: 'Saved prompt' });
                    expect(opened).not.toHaveProperty('authoredBy');
                    await expect(coldContext.updateArtifactDocument({
                        artifactId: promptId, expectedRevision: opened!.revision, header: promptHeader, body: 'Saved prompt',
                    })).resolves.toMatchObject({ ok: true });
                } finally { coldContext.dispose(); }
                await expect(context.readArtifactContent(promptId, { fresh: true })).resolves.toMatchObject({
                    header: { kind: 'prompt_doc.v2' }, body: 'Saved prompt', authoredBy: 'account',
                });
                const dataKey = new Uint8Array(32).fill(34);
                const cipher = new ArtifactEncryption(dataKey);
                const otherArtifactId = '22222222-2222-4222-8222-222222222222';
                const otherEnvelope = encodeBase64(await encryption!.sealOwnResourceDataKey(dataKey, {
                    custody: 'content-root', purpose: 'library-item', artifactId: otherArtifactId,
                }), 'base64');
                const base = stored!;
                stored = { ...base,
                    header: await cipher.encryptHeader({ ...promptHeader, sealedFor: { artifactId: promptId, ownerAccountId: 'artifact-account' } }),
                    body: await cipher.encryptBody({ body: 'Saved prompt' }), provenance: null, provenanceDataEncryptionKey: null,
                    dataEncryptionKey: otherEnvelope };
                const keys = await encryption!.decryptEncryptionKeys([otherEnvelope, otherEnvelope], {
                    dataKeyPurpose: 'library-item', artifactIds: [otherArtifactId, promptId],
                });
                expect(keys).toEqual([dataKey, null]);
                await expect(context.readArtifactContent(promptId, { fresh: true }))
                    .rejects.toMatchObject({ code: 'saved_content_authorship_required' });
                stored = base;
            }
        } finally { context.dispose(); }
    });

    it('opens every listed legacy Workflow body of a page in one batch read, not one read per row', async () => {
        const secret = new Uint8Array(32).fill(24);
        const { home, currentness } = await prepareArtifactActionHome('https://workflow-legacy-bodies.test', 'e2ee', secret);
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token, secret: encodeBase64(secret, 'base64url') });
        const rows = new Map<string, Artifact>();
        const requests: string[] = [];
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption/currentness') return json(currentness);
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'e2ee', updatedAt: 0 });
            requests.push(`${init?.method ?? 'GET'} ${target.pathname}`);
            if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
                const body = readArtifactFixtureCreate(init);
                const row: Artifact = { ...body, ...projectArtifactStoredKind(body.kind), ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'e2ee',
                    publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 10 + rows.size };
                rows.set(row.id, row);
                return json(row);
            }
            if (target.pathname === '/v1/artifacts') return createArtifactListHttpResponse(target, [...rows.values()]);
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), id => {
                const row = rows.get(id);
                return row ? { artifactId: id, ok: true, artifact: row, recipientCensus: { artifactId: id, ownerAccountId: row.ownerAccountId,
                    access: row.access, encryptionMode: row.encryptionMode, dataEncryptionKey: row.dataEncryptionKey,
                    callerDataEncryptionKey: row.dataEncryptionKey, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
                    callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey, recipients: [] } }
                    : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
            });
            const row = rows.get(target.pathname.slice('/v1/artifacts/'.length));
            return row ? json(row) : json({ error: 'missing' }, 404);
        });
        const context = await captureLazyActionAccountContext(home.id);
        try {
            const body = JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1,
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            } });
            const ids = [1, 2, 3].map(index => `1111111${index}-1111-4111-8111-111111111111`);
            for (const artifactId of ids) {
                await context.workflowArtifacts.create({ artifactId, body,
                    header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: artifactId } } });
            }
            // Headers written before `previewSteps` (0.2-era data) carry no step labels, so listing opens their bodies.
            const encryption = (await context.resolveAccountEncryption()).encryption!;
            for (const row of rows.values()) {
                const cipher = await openArtifactFixtureCipher(row, encryption);
                const { previewSteps: _previewSteps, ...legacyHeader } = (await cipher.decryptHeaderRaw(row.header))!;
                rows.set(row.id, { ...row, header: await cipher.encryptHeader(legacyHeader) });
            }
            const { createWorkflowDefinitionActions } = await import('@happier-dev/protocol/actions');
            const definitions = createWorkflowDefinitionActions({ artifactStore: context.workflowArtifacts,
                encodeListCursor: context.encodeArtifactListCursor, assertDefinitionWriteAllowed: () => {},
                readWorkflowTriggerSummaries: async () => new Map() });
            requests.length = 0;
            const listed = await definitions.list({});
            expect(listed.definitions.map(row => [row.definitionId, row.stepCount]).sort()).toEqual(ids.map(id => [id, 1]));
            expect(requests.filter(request => request === 'POST /v1/artifacts/read' || /^GET \/v1\/artifacts\/[^/]+$/.test(request))).toEqual(['POST /v1/artifacts/read']);
        } finally { context.dispose(); }
    });

    it('batches loadAiLaunchProfileArtifacts reads through workflowArtifacts.readMany into one POST /v1/artifacts/read', async () => {
        const secret = new Uint8Array(32).fill(26);
        const { home, currentness } = await prepareArtifactActionHome('https://profile-catalog-batch-read.test', 'e2ee', secret);
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token, secret: encodeBase64(secret, 'base64url') });
        const rows = new Map<string, Artifact>();
        const readBatchBodies: Array<{ artifactIds?: string[] }> = [];
        const singleGetRequests: string[] = [];
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'e2ee', updatedAt: 0 });
            if (target.pathname === '/v1/account/encryption/currentness') return json(currentness);
            if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
                const body = readArtifactFixtureCreate(init);
                const row: Artifact = { ...body, ...projectArtifactStoredKind(body.kind), ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'e2ee',
                    publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 10 + rows.size };
                rows.set(row.id, row);
                return json(row);
            }
            if (target.pathname === '/v1/artifacts') return createArtifactListHttpResponse(target, [...rows.values()]);
            if (target.pathname === '/v1/artifacts/read') {
                const parsed = JSON.parse(String(init?.body)) as { artifactIds?: string[] };
                readBatchBodies.push(parsed);
                return createArtifactReadBatchHttpResponse(parsed, id => {
                    const row = rows.get(id);
                    return row ? { artifactId: id, ok: true, artifact: row, recipientCensus: { artifactId: id, ownerAccountId: row.ownerAccountId,
                        access: row.access, encryptionMode: row.encryptionMode, dataEncryptionKey: row.dataEncryptionKey,
                        callerDataEncryptionKey: row.dataEncryptionKey, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
                        callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey, recipients: [] } }
                        : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
                });
            }
            if (/^\/v1\/artifacts\/[^/]+$/.test(target.pathname)) {
                singleGetRequests.push(target.pathname);
                const row = rows.get(target.pathname.slice('/v1/artifacts/'.length));
                return row ? json(row) : json({ error: 'missing' }, 404);
            }
            throw new Error(`Unexpected route ${target.pathname}`);
        });
        const context = await captureLazyActionAccountContext(home.id);
        try {
            const ids: string[] = [];
            for (const index of [1, 2, 3, 4, 5]) {
                const created = await context.workflowArtifacts.create({
                    header: { kind: 'launch-profile.v1', title: `Profile ${index}` },
                    body: JSON.stringify({ id: `profile-${index}`, name: `Profile ${index}` }),
                });
                ids.push(created!.artifactId);
            }
            const { loadAiLaunchProfileArtifacts } = await import('@happier-dev/protocol/profiles/read');
            const rawProfiles = ids.map((artifactId, index) => ({
                v: 1,
                id: `profile-${index + 1}`,
                enabled: true,
                promptStack: [],
                secretBindings: {},
                definition: { kind: 'artifact', artifactId },
            }));
            const readSpy = vi.spyOn(context.workflowArtifacts, 'read');
            readBatchBodies.length = 0;
            singleGetRequests.length = 0;
            const loaded = await loadAiLaunchProfileArtifacts(rawProfiles, context.workflowArtifacts);
            expect(loaded.size).toBe(5);
            for (const id of ids) {
                expect(loaded.get(id)?.artifactId).toBe(id);
            }
            expect(readSpy).toHaveBeenCalledTimes(0);
            expect(singleGetRequests).toEqual([]);
            expect(readBatchBodies).toHaveLength(1);
            expect([...(readBatchBodies[0]?.artifactIds ?? [])].sort()).toEqual([...ids].sort());
        } finally { context.dispose(); }
    });

    it('preserves per-row 403 typed rejection from workflowArtifacts.readMany in definitions.list instead of collapsing to not_found', async () => {
        const secret = new Uint8Array(32).fill(27);
        const { home, currentness } = await prepareArtifactActionHome('https://workflow-legacy-403.test', 'e2ee', secret);
        const token = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: 'artifact-account' })), 'base64url')}.signature`;
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token, secret: encodeBase64(secret, 'base64url') });
        const rows = new Map<string, Artifact>();
        const deniedId = '33333332-3333-4333-8333-333333333333';
        runtimeFetch.mockImplementation(async (url: unknown, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.pathname === '/health' || target.pathname === '/v1/auth/ping') return json({});
            if (target.pathname === '/v1/features') return json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                declarationTransport: 'http-header-and-socket-auth-v1',
            } } });
            if (target.pathname === '/v1/account/encryption') return json({ mode: 'e2ee', updatedAt: 0 });
            if (target.pathname === '/v1/account/encryption/currentness') return json(currentness);
            if (target.pathname === '/v1/artifacts' && init?.method === 'POST') {
                const body = readArtifactFixtureCreate(init);
                const row: Artifact = { ...body, ...projectArtifactStoredKind(body.kind), ownerAccountId: 'artifact-account', access: 'owner', encryptionMode: 'e2ee',
                    publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 10 + rows.size };
                rows.set(row.id, row);
                return json(row);
            }
            if (target.pathname === '/v1/artifacts') return createArtifactListHttpResponse(target, [...rows.values()]);
            if (target.pathname === '/v1/artifacts/read') return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), id => {
                if (id === deniedId) {
                    return { artifactId: id, ok: false, error: 'artifact_access_forbidden', status: 403, retryable: false };
                }
                const row = rows.get(id);
                return row ? { artifactId: id, ok: true, artifact: row, recipientCensus: { artifactId: id, ownerAccountId: row.ownerAccountId,
                    access: row.access, encryptionMode: row.encryptionMode, dataEncryptionKey: row.dataEncryptionKey,
                    callerDataEncryptionKey: row.dataEncryptionKey, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey,
                    callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey, recipients: [] } }
                    : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
            });
            throw new Error(`Unexpected route ${target.pathname}`);
        });
        const context = await captureLazyActionAccountContext(home.id);
        try {
            const body = JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1,
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            } });
            const ids = ['33333331-3333-4333-8333-333333333333', deniedId];
            for (const artifactId of ids) {
                await context.workflowArtifacts.create({ artifactId, body,
                    header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: artifactId } } });
            }
            const encryption = (await context.resolveAccountEncryption()).encryption!;
            for (const row of rows.values()) {
                const cipher = await openArtifactFixtureCipher(row, encryption);
                const { previewSteps: _previewSteps, ...legacyHeader } = (await cipher.decryptHeaderRaw(row.header))!;
                rows.set(row.id, { ...row, header: await cipher.encryptHeader(legacyHeader) });
            }
            const { createWorkflowDefinitionActions } = await import('@happier-dev/protocol/actions');
            const definitions = createWorkflowDefinitionActions({ artifactStore: context.workflowArtifacts,
                encodeListCursor: context.encodeArtifactListCursor, assertDefinitionWriteAllowed: () => {},
                readWorkflowTriggerSummaries: async () => new Map() });
            await expect(definitions.list({})).rejects.toMatchObject({
                code: 'artifact_access_forbidden',
                status: 403,
            });
        } finally { context.dispose(); }
    });
});
