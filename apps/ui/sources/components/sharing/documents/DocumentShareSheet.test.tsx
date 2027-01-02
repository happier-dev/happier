import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, createTestSessionTranscriptSource, flushHookEffects, renderHook, renderScreen, renderWithSessionTranscriptSource } from '@/dev/testkit';
import { AccountProfileSchema} from '@happier-dev/protocol/account/profile';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-key';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import { PluginProjectionV2Schema} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import {
    PluginAccountStorageMutationRequestV1Schema,
    type PluginAccountStorageMutationRequestV1,
} from '@happier-dev/protocol/plugins/data/accountKvV1';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { runtimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { DocumentShareSheet } from './DocumentShareSheet';
import { showDocumentShareSheet } from './showDocumentShareSheet';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { artifactHtmlBundleFromBodyV1, ARTIFACT_HTML_BUNDLE_MIME_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { encodeBase64 } from '@/encryption/base64';
import { useDocumentShareController } from './useDocumentShareController';
import { useApprovalProfileDefault } from '@/hooks/approvals/useApprovalProfileDefault';
import { useProjectDashboardDocument } from '@/components/widgets/area/useProjectDashboardDocument';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { deriveAccountPrivateArtifactCreateIdentityV1 } from '@happier-dev/protocol/artifacts/idScope';
import { isWorkflowPublicationHeaderV1, PUBLIC_PAGE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactSignedInLinkCreateRequestV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, CloudDesignPreviewPublicationCreateV1Schema, CloudDesignPreviewPublicationUpdateV1Schema,
    StoredContentPublicShareCreateRequestV1Schema, type CloudDesignPreviewPublicationV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { useDocumentPublicLinkController } from './useDocumentPublicLinkController';
import { DocumentPublicLinkSection } from './DocumentPublicLinkSection';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { buildWidgetDefinitionArtifactHeaderV1, buildWidgetSurfaceArtifactHeaderV1, buildWidgetSurfaceArtifactIdV1, WIDGET_DEFINITION_ARTIFACT_KIND_V1, WidgetAreaLayoutV1Schema, WidgetAreaLayoutV1StoredSchema, WidgetDefinitionV1Schema, type WidgetDefinitionV1, type WidgetInputBindingsV1 } from '@happier-dev/protocol/widgets';
import { widgetInstalledPackage, widgetProjectionEntry } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { NO_TEAM_CAPABILITIES_V1, resolveTeamAdmissionProjectionV1, TeamsPageV1Schema } from '@happier-dev/protocol/teams';
import { resetScopedHomeActionExecutorsForTests } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { collectNodeText } from '@/dev/testkit/harness/toolViewTestHelpers';
import { t } from '@/text';
import { THEME_ARTIFACT_KIND } from '@happier-dev/protocol/account/settings/themeProfileArtifact';
import { MEMORY_DOC_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse, projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { accountDirectoryAuthCredentials } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { resolveSelectedAccountServiceEndpoint, setAccountServiceEndpoint, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { useRouter } from 'expo-router';
import { storage } from '@/sync/domains/state/storage';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    type PrivateLabelRecipientCensusResponseV1 } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { createAccountServiceDesignPreviewPublicationClient } from '@/sync/api/accountDirectory/accountServiceDesignPreviewPublicationClient';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
    preparePluginAccountCollectionContractV1,
    PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1,
    PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
    PluginCollectionGetRequestV1Schema,
    PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1,
    PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1,
} from '@happier-dev/protocol/plugins/data/collectionsV1';
import { encodePluginCollectionLogicalValueV1, type PluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import type { PluginCollectionRowV1 } from '@happier-dev/protocol/plugins/data/collectionRowV1';
import { PLUGIN_DATA_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
// The virtualized list is a third-party rendering boundary; the testkit owns it.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, renderItemLimit: 40 });
});
vi.mock('@/components/ui/accessibility/announceAccessibilityMessage', () => ({ announceAccessibilityMessage: vi.fn() }));
const modal = vi.hoisted(() => ({ alert: vi.fn(), confirm: vi.fn(async () => true) }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true, spies: modal }).module;
});

// Load the genuine generic approval presentation after platform boundaries are installed,
// before the sheet harness replaces timers for its debounced controls.
const { useApprovalDecisionHandler } = await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');
const { ApprovalPromptCard } = await import('@/components/tools/shell/approvals/ApprovalPromptCard');
await import('@/components/sharing/publicLinkApprovalPreparation');
const { Modal: renderedModalHost, ModalProvider } = await import('@/modal');
const showModal = vi.mocked(renderedModalHost.show);
const confirmAction = vi.mocked(renderedModalHost.confirm);

/**
 * HTTP is the sheet's boundary: the real Action front door, its policy, the Artifact grant Actions,
 * the document-kind adapters and the Home's account context all run. The fake Home keeps one stored
 * document and its grant list and answers the routes the way the server does.
 */
const host = vi.hoisted(() => ({
    serverId: '',
    /** Grant requests the Home received: `GET`, or the mutation with its body. */
    requests: [] as Array<Readonly<{ method: string; body?: Record<string, unknown> }>>,
    access: 'owner' as import('@happier-dev/protocol/artifacts/artifactAccessV1').ArtifactCallerAccessV1 | null,
    ownerAccountId: 'owner',
    /** Set while a Team owns the document; its rows name no owner Account. */
    teamOwned: null as Readonly<{ owner: Readonly<{ kind: 'team'; teamId: string }>; canManageGrants: boolean; canDelete: boolean }> | null,
    revokeOnRemove: false,
    grants: [] as any[],
    grantStatus: 200,
    grantFailureMethod: null as string | null,
    /** The Home's receipt for a new person predates the key this app then writes; its next roster read has it. */
    receiptPredatesKeys: false,
    grantError: 'not_found',
    grantErrorBody: null as object | null,
    reviewedMissingAudience: undefined as readonly import('@happier-dev/protocol/teams/principal').PrincipalRefV1[] | undefined,
    rejectedReviewAccountId: null as string | null,
    grantGate: null as Promise<void> | null,
    removeGate: null as Promise<void> | null,
    grantReadGate: null as Promise<void> | null,
    document: { header: {} as Record<string, unknown>, body: '' },
    publicShare: null as import('@happier-dev/protocol/sharing/storedContentPublicShareV1').StoredContentPublicShareV1 | null,
    publicAddressRevision: undefined as string | undefined,
    siblingPreviewShare: null as import('@happier-dev/protocol/sharing/storedContentPublicShareV1').StoredContentPublicShareV1 | null,
    audienceFolder: null as string | null,
    folderOwner: null as string | null,
    folderAdminRevoked: false,
    hiddenFolderGrantsEdit: false,
    placementReadGate: null as Promise<void> | null,
    placementReadFailed: false,
    placementReads: 0,
    publicCreateGate: null as Promise<void> | null,
    publicBeforeUpdateGate: null as Promise<void> | null,
    publicUpdateGate: null as Promise<void> | null,
    publicRequests: [] as Array<Readonly<{ method: string; body?: unknown }>>,
    previewReadRequests: 0,
    countPreviewReads: false,
    // The Home keeps a document's signed-in link apart from its guest link: own routes, own row.
    signedInShare: null as import('@happier-dev/protocol/sharing/storedContentPublicShareV1').StoredContentPublicShareV1 | null,
    signedInRequests: [] as Array<Readonly<{ method: string; body?: unknown }>>,
    signedInListError: null as string | null,
    signedInDeleteError: null as string | null,
    publicCreateError: null as string | null,
    publicCreateErrorBody: null as object | null,
    publicListError: null as string | null,
    publicAuditError: null as string | null,
    networkAtPublicCreate: [] as unknown[],
    publicDeleteError: null as string | null,
    publicUpdateError: null as string | null,
    cloudPublication: null as CloudDesignPreviewPublicationV1 | null,
    secondCloudPublication: null as CloudDesignPreviewPublicationV1 | null,
    cloudRequests: [] as Array<Readonly<{ path: string; method: string; accountId: string | null }>>,
    cloudUnreachable: false,
    /** What the community's own server says it offers; null while it does not answer. */
    cloudFeatures: null as object | null,
    cloudCreateResponse: null as ((body: unknown) => Response) | null,
    cloudRecipientCensus: null as PrivateLabelRecipientCensusResponseV1 | null,
    previewAssociationRows: [] as PluginCollectionRowV1[],
    previewAssociationReads: null as number | null,
    previewAssociationGetUnavailable: false,
    previewAssociationWrites: [] as unknown[],
    designStorePosts: null as { path: string; body: unknown }[] | null,
    repositoryStoreRoute: null as ((request: import('@/dev/testkit/harness/actionHomesHttpHarness').ServedHomeRequest) => Response | Promise<Response> | undefined) | null,
    previewAssociationReadGate: null as Promise<void> | null,
    documentUpdates: [] as Array<Readonly<Record<string, unknown>>>,
    documentUpdateGate: null as Promise<void> | null,
    documentUpdateError: null as string | null,
    rewidenAfterNetworkUpdate: false,
    approvalUpdateIds: [] as string[],
    workflowPublications: new Map<string, import('@/sync/domains/artifacts/artifactTypes').Artifact>(),
    artifactRequests: [] as Array<Readonly<{ home: string; method: string; path: string; accountId: string | null }>>,
    approvalArtifacts: new Map<string, import('@/sync/domains/artifacts/artifactTypes').Artifact>(),
    documentVersion: 1,
    documentBodyVersion: null as number | null,
    binaryHtml: false,
    blobUnavailable: false,
    workflowBodyUnavailable: false,
    settings: {} as Record<string, unknown>,
    attachedWorkflows: [] as import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1').WorkflowAttachedTriggerV1[],
    attachedWorkflowPages: [] as import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1').WorkflowAttachedTriggerPageV1[],
    automationQueries: [] as unknown[],
    /** Set while the Home keeps shared folders: what it was asked to create. */
    sharedFolderCreates: null as Array<unknown> | null,
}));

/** A saved Workflow linked to the shared approval profile; its grants reuse the fixture's one roster. */
const LINKED_WORKFLOW_ID = '33333333-3333-4333-8333-333333333333';
const HOME_ENDPOINT = 'https://document-share-sheet.test';
const CLOUD_ENDPOINT = 'https://document-share-focused.test';
const CLOUD_IDENTITY = 'srv_document_share_cloud';
const CLOUD_ACCOUNT = 'cloud-owner';
const CLOUD_PREVIEW_ID = 'e95aec56-6c8d-4c12-92f0-56ed44794850';
const CLOUD_DESTINATION = { endpoint: CLOUD_ENDPOINT, serverIdentityId: CLOUD_IDENTITY, accountId: CLOUD_ACCOUNT };

async function connectCloudAccount(target = { endpoint: CLOUD_ENDPOINT, serverIdentityId: CLOUD_IDENTITY }) {
    const previous = resolveSelectedAccountServiceEndpoint();
    await setAccountServiceEndpoint({ url: target.endpoint, serverIdentityId: target.serverIdentityId, source: 'user' });
    const token = `header.${Buffer.from(JSON.stringify({ sub: CLOUD_ACCOUNT })).toString('base64url')}.signature`;
    await accountDirectoryAuthCredentials.set(target, { token });
    return async () => {
        await accountDirectoryAuthCredentials.remove(target);
        await setAccountServiceEndpoint(previous);
    };
}
const WORKFLOW_DOCUMENT = {
    header: { kind: 'workflow-definition.v1', definitionId: 'wf-1', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Workflow' } },
    body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'step', id: 'step-1', document: { text: 'Saved prompt', attachments: [], references: [] },
            input: [], result: { kind: 'text' } }] } }),
};
const WORKFLOW_PUBLICATION_ID = deriveAccountPrivateArtifactCreateIdentityV1('owner',
    JSON.stringify(['workflow-publication.v1', 'wf-1']), null).artifactId;
const PROFILE_DOCUMENT = {
    header: { kind: 'launch-profile.v1', profileId: 'deploy', name: 'Deploy' },
    body: JSON.stringify({ kind: 'launch-profile.v1', profile: { v: 2, id: 'deploy', name: 'Deploy', createdAt: 1, updatedAt: 1 }, secretBindings: {} }),
};

function dashboardDocument(bindings: WidgetInputBindingsV1 = {}, authored?: WidgetDefinitionV1) {
    const surface = { serverId: host.serverId, accountId: 'owner', owner: { kind: 'project' as const, projectId: 'project' } };
    const definition = authored ?? WidgetDefinitionV1Schema.parse({ v: 1, id: 'metric', name: 'Metric',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Metric' } } },
        inputs: { fields: [
            { path: 'connection', title: 'Connection', widget: 'json' },
            { path: 'label', title: 'Label', widget: 'text' },
        ] }, inputSchema: { type: 'object' }, provenance: { source: { kind: 'authored' } } });
    const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, name: 'Dashboard', items: [{ kind: 'widget', area: 'main', instance: {
            v: 1, id: 'metric', definition: { kind: 'inline', definition }, bindings,
        } }] });
    return { artifactId: buildWidgetSurfaceArtifactIdV1(surface), document: {
        header: buildWidgetSurfaceArtifactHeaderV1(layout),
        body: JSON.stringify(layout),
    } };
}

let servedHome: Awaited<ReturnType<typeof serveActionHomes>> | null = null;
let widgetHomeActive = false;
function binaryBlobId() { return `00000000-0000-4000-8000-${host.documentVersion.toString(16).padStart(12, '0')}`; }
/** The named documents this Home holds, on its exact and its batch read alike. */
const DOCUMENT_IDS = ['wf-1', 'visual', 'profile-1', 'invalid-document', LINKED_WORKFLOW_ID];
function storedArtifact(artifactId: string, document = host.document) {
    const bytes = new TextEncoder().encode(document.body);
    const body = host.binaryHtml ? { blobId: binaryBlobId(), mime: ARTIFACT_HTML_BUNDLE_MIME_V1,
        sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) } : document.body;
    return { id: artifactId, header: encodePlainArtifactStoredContent(document.header),
        body: artifactId === 'wf-1' && host.workflowBodyUnavailable
            ? 'unreadable' : encodePlainArtifactStoredContent({ body }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: host.documentVersion, bodyVersion: host.documentBodyVersion ?? host.documentVersion, seq: 1, createdAt: 1, updatedAt: 1,
        ownerAccountId: host.ownerAccountId, access: host.access, encryptionMode: 'plain' as const,
        publicAudience: host.publicShare ? 'retained' as const : 'none' as const };
}
function seedWorkflowPublication(share: NonNullable<typeof host.publicShare>) {
    host.publicShare = { ...share, subject: { kind: 'artifact', id: WORKFLOW_PUBLICATION_ID } };
    const header = { ...WORKFLOW_DOCUMENT.header, definitionId: WORKFLOW_PUBLICATION_ID, publication: true };
    host.workflowPublications.set(WORKFLOW_PUBLICATION_ID, { ...storedArtifact(WORKFLOW_PUBLICATION_ID, { ...WORKFLOW_DOCUMENT, header }),
        ...projectArtifactStoredKind(deriveArtifactStoredKindV1(header)), access: 'owner' });
}
async function serveHome(): Promise<void> {
    const teamPage = TeamsPageV1Schema.parse({
        items: [{ id: 'payments', name: 'Payments squad', description: null, logo: null, archivedAt: null,
            counts: { members: 1, suspendedMembers: 0, groups: 0, waitingInvitations: null },
            recovery: null, viewerRole: 'member', capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
            admission: resolveTeamAdmissionProjectionV1(), policy: { v: 1, sessionCreationPolicy: 'private_default',
                externalSharingPolicy: 'allowed', defaultSessionHistoryAccess: 'from_membership',
                admissionMode: 'invite_only', authenticationPolicy: null } }], nextCursor: null,
    });
    const served = await serveActionHomes({
        homes: [
            { key: 'home', serverUrl: HOME_ENDPOINT, accountId: 'owner', currentAccount: true, settings: host.settings },
            { key: 'focused', serverUrl: CLOUD_ENDPOINT, serverIdentityId: CLOUD_IDENTITY, accountId: 'another-owner' },
        ],
        route: async (request) => {
            if (host.countPreviewReads) host.previewReadRequests += 1;
            if (request.path.startsWith('/v1/artifacts')) host.artifactRequests.push({
                home: request.home, method: request.method, path: request.path, accountId: request.accountId,
            });
            if (request.path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1 && request.accountId === CLOUD_ACCOUNT) {
                return Response.json({ v: 1, accountId: CLOUD_ACCOUNT, encryptionMode: 'e2ee',
                    displayName: 'Cloud owner', avatar: null, linkedAuthenticationMethods: [] });
            }
            if (request.home === 'focused' && request.path === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) {
                return Response.json({ error: 'invalid_token' }, { status: 401 });
            }
            if (request.home === 'home' && request.method === 'GET'
                && request.path === buildAccountDirectoryLinkHttpPathV1(CLOUD_IDENTITY)) {
                return request.accountId === 'owner'
                    ? Response.json({ v: 1, issuerSubjectId: CLOUD_ACCOUNT })
                    : Response.json({ error: 'directory_link_not_found' }, { status: 404 });
            }
            if (request.accountId === CLOUD_ACCOUNT && request.method === 'POST'
                && request.path + request.url.search === ACCOUNT_DIRECTORY_PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH && host.cloudRecipientCensus) {
                return Response.json(host.cloudRecipientCensus);
            }
            if (request.home === 'focused' && request.path === '/v1/features' && host.cloudFeatures) return Response.json(host.cloudFeatures);
            if (request.home === 'focused' && request.path.startsWith(CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1)) {
                host.cloudRequests.push({ path: request.path + request.url.search, method: request.method, accountId: request.accountId });
                if (host.cloudUnreachable) throw new TypeError('Cloud test transport unreachable');
                if (request.accountId === CLOUD_ACCOUNT && request.method === 'POST'
                    && request.path === CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1) {
                    return host.cloudCreateResponse?.(request.body) ?? Response.json({ error: 'public_share_isolation_unavailable' }, { status: 503 });
                }
                const publications = [host.cloudPublication, host.secondCloudPublication].filter(row => row !== null);
                const artifactId = request.path.slice(CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1.length + 1);
                const additionalIds = request.url.searchParams.getAll('additionalArtifactId');
                if (request.accountId !== CLOUD_ACCOUNT) return Response.json({ error: 'public_share_unavailable' }, { status: 404 });
                if (request.method === 'GET' && additionalIds.length > 0) {
                    const all = publications.filter(row => [artifactId, ...additionalIds].includes(row.publicShare.subject.id))
                        .sort((left, right) => right.publicShare.createdAt - left.publicShare.createdAt);
                    return all.length ? Response.json({ publications: all })
                        : Response.json({ error: 'public_share_unavailable' }, { status: 404 });
                }
                const publication = request.method === 'GET'
                    ? publications.find(row => row.publicShare.subject.id === artifactId)
                    : publications.find(({ publicShare: share }) =>
                        request.path === `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${share.subject.id}/${share.id}`);
                if (!publication) return Response.json({ error: 'public_share_unavailable' }, { status: 404 });
                const previewBodyVersion = request.url.searchParams.get('previewBodyVersion');
                if (request.method === 'GET' && previewBodyVersion !== null && Number(previewBodyVersion) !== publication.bodyVersion) {
                    return Response.json({ error: 'version-mismatch' }, { status: 409 });
                }
                const slot = publication === host.cloudPublication ? 'cloudPublication' : 'secondCloudPublication';
                if (request.method === 'PATCH') {
                    const { commentMode, expiresAt, maxUses } = CloudDesignPreviewPublicationUpdateV1Schema.parse(request.body);
                    host[slot] = { ...publication, publicShare: { ...publication.publicShare,
                        ...(commentMode ? { commentMode } : {}), ...(expiresAt === undefined ? {} : { expiresAt }),
                        ...(maxUses === undefined ? {} : { maxUses }), updatedAt: publication.publicShare.updatedAt + 1 } };
                }
                if (request.method === 'DELETE') {
                    host[slot] = null;
                    return Response.json({ success: true });
                }
                return Response.json(host[slot]);
            }
            // The sheet targets its captured profile scope, not the focused Home's transport.
            if (request.home !== 'home') return undefined;
            if (host.previewAssociationReads !== null) {
                if (request.path === '/v1/account/plugin-storage/happier.design' && request.method === 'GET') {
                    return Response.json({ status: 'absent' });
                }
                if (request.path === PLUGIN_COLLECTION_GET_HTTP_PATH_V1) {
                    if (host.previewAssociationGetUnavailable) return Response.json({}, { status: 503 });
                    const { rowId } = PluginCollectionGetRequestV1Schema.parse(request.body);
                    const row = host.previewAssociationRows.find(entry => entry.rowId === rowId);
                    return Response.json({ row: row ?? null, absenceEpoch: 0 });
                }
                if (request.path === PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1) {
                    host.previewAssociationWrites.push(request.body);
                    return Response.json({ error: 'forbidden' }, { status: 403 });
                }
                if (request.path === PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1) {
                    host.previewAssociationReads += 1;
                    await host.previewAssociationReadGate;
                    return Response.json({ rows: host.previewAssociationRows, changeCursor: 1 });
                }
                if (request.path === PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1) {
                    const { manifest } = await import('@happier-dev/plugins-design');
                    const contribution = manifest.contributes?.accountCollections?.find(row => row.id === 'preview-sources');
                    if (!contribution) throw new Error('Missing Design Preview collection declaration');
                    const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
                    return Response.json({ access: 'writable', contract });
                }
            }
            const repositoryStoreResponse = host.repositoryStoreRoute?.(request);
            if (repositoryStoreResponse) return await repositoryStoreResponse;
            if (host.designStorePosts) {
                if (request.path === '/v1/community-index/publisher-preview') {
                    return host.designStorePosts.length === 0 ? Response.json({ publicByline: 'Public Designer' })
                        : Response.json({ listing: { title: 'Garden', summary: '', license: 'CC0',
                            publisherByline: 'Public Designer', status: 'live' } });
                }
                if (request.method === 'POST' && (request.path === '/v1/community-index/listings'
                    || request.path === '/v1/community-index/listings/garden/versions')) {
                    const { version } = request.body as { version: string };
                    host.designStorePosts.push({ path: request.path, body: request.body });
                    const status = request.path.endsWith('/versions') ? { status: 'live' } : {};
                    return Response.json({ slug: 'garden', version, ...status }, { status: 201 });
                }
            }
            if (request.path === '/v3/automations/query' && request.method === 'POST') {
                host.automationQueries.push(request.body);
                if (request.body && typeof request.body === 'object' && 'details' in request.body && request.body.details === true) {
                    return Response.json({ automations: [], nextCursor: null });
                }
                const page = host.attachedWorkflowPages.shift();
                if (page) return Response.json({ automations: [], ...page });
                return Response.json({ automations: [], attached: host.attachedWorkflows,
                    nextCursor: null, skippedNotSharedCount: 0 });
            }
            if (request.path === '/v1/artifacts/read' && request.method === 'POST') {
                return createArtifactReadBatchHttpResponse(request.body, artifactId => {
                    const stored = host.approvalArtifacts.get(artifactId) ?? host.workflowPublications.get(artifactId);
                    if (stored) return { artifactId, ok: true, artifact: stored, recipientCensus: null };
                    if (host.access !== null && host.document.header.kind === 'approval-profile.v1' && artifactId === 'profile-artifact') {
                        return { artifactId, ok: true, artifact: storedArtifact(artifactId), recipientCensus: null };
                    }
                    const layout = host.document.header.kind === 'widget-area-layout.v1'
                        ? WidgetAreaLayoutV1Schema.safeParse(JSON.parse(host.document.body)) : null;
                    const documentIds = layout?.success ? [buildWidgetSurfaceArtifactIdV1(layout.data.surface)] : DOCUMENT_IDS;
                    return host.access !== null && documentIds.includes(artifactId)
                        ? { artifactId, ok: true, artifact: storedArtifact(artifactId), recipientCensus: null }
                        : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
                });
            }
            if (request.path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (request.path === '/v1/teams/list') return Response.json(teamPage);
            if (request.path === '/v1/teams/groups/list') return Response.json({ items: [], nextCursor: null });
            if (request.path === '/v1/user/search') return Response.json({ users: [], nextCursor: null });
            if (request.path === '/v1/account/entity-rows/connected-accounts/purposes' && request.method === 'GET') {
                return Response.json({ status: 'present', revision: 1,
                    content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } });
            }
            if (request.path === '/v1/artifacts' && request.method === 'POST') {
                const input = request.body as import('@/sync/domains/artifacts/artifactTypes').ArtifactCreateRequest;
                const header = decodePlainArtifactStoredContent(input.header);
                const workflowPublication = header !== null && typeof header === 'object' && isWorkflowPublicationHeaderV1(header as Record<string, unknown>);
                if (!workflowPublication && (!header || typeof header !== 'object' || !('kind' in header) || header.kind !== 'approval_request.v1')) {
                    return Response.json({ error: 'unsupported_artifact_kind' }, { status: 400 });
                }
                // A Home keeps the id's scope to itself and says with every row whether a public link reaches it.
                const { idScope: _idScope, ...stored } = input;
                const artifact = { ...stored, ...projectArtifactStoredKind(input.kind), ownerAccountId: 'owner', access: 'owner' as const, encryptionMode: 'plain' as const,
                    publicAudience: 'none' as const, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
                (workflowPublication ? host.workflowPublications : host.approvalArtifacts).set(input.id, artifact);
                return Response.json(artifact);
            }
            if (request.path === '/v1/artifacts' && request.method === 'GET') {
                if (host.document.header.kind === 'approval-profile.v1') {
                    return createArtifactListHttpResponse(request.url, host.access === null ? [] : [{
                        ...storedArtifact('profile-artifact'), access: host.access,
                        ...projectArtifactStoredKind(deriveArtifactStoredKindV1(host.document.header)),
                    }]);
                }
                // The widget catalog enumerates the Home's real inventory, even for inline definitions.
                const layout = WidgetAreaLayoutV1Schema.safeParse(host.document.header.kind === 'widget-area-layout.v1'
                    ? JSON.parse(host.document.body) : null);
                return Response.json(host.access === null || !layout.success ? []
                    : [storedArtifact(buildWidgetSurfaceArtifactIdV1(layout.data.surface))]);
            }
            if (request.path.startsWith('/v1/public-shares') || request.path.startsWith('/v1/artifact-signed-in-links')) {
                const signed = request.path.startsWith('/v1/artifact-signed-in-links');
                (signed ? host.signedInRequests : host.publicRequests).push({ method: request.method, ...(request.body ? { body: request.body } : {}) });
                if (request.path.endsWith('/access-log') && host.publicAuditError) return Response.json({ error: host.publicAuditError }, { status: 403 });
                if (request.path.endsWith('/access-log')) return Response.json({ accessLog: [{ id: 'visit-1',
                    accessedAt: 1780000000000, ipAddress: '192.0.2.1', userAgent: 'Browser' }] });
                if (request.method === 'POST') {
                    if (host.document.header.kind === 'html') {
                        host.networkAtPublicCreate.push(JSON.parse(host.document.body).requestedCapabilities);
                    } else if (host.document.header.kind === 'widget-definition.v1') {
                        host.networkAtPublicCreate.push(JSON.parse(host.document.body).networkOverride);
                    }
                    if (host.publicCreateError || host.publicCreateErrorBody) {
                        return Response.json(host.publicCreateErrorBody ?? { error: host.publicCreateError }, { status: 503 });
                    }
                    const signedInput = signed ? ArtifactSignedInLinkCreateRequestV1Schema.parse(request.body) : null;
                    const input = StoredContentPublicShareCreateRequestV1Schema.parse(signedInput ? {
                        subject: { kind: 'artifact', id: signedInput.artifactId }, lookupId: signedInput.lookupId,
                        keyDerivation: 'fragment_v1',
                    } : request.body);
                    if (host.document.header.kind === 'design_preview.v1' && input.workflowSourceArtifactId) {
                        const work = host.workflowPublications.get(input.workflowSourceArtifactId);
                        if (!work || work.ownerAccountId !== request.accountId) {
                            return Response.json({ error: 'public_share_forbidden' }, { status: 403 });
                        }
                    }
                    // Like the Home, a Workflow copy mutation commits with its share and reports the copy's new revision.
                    const mutation = input.workflowCopyMutation;
                    const copy = mutation ? host.workflowPublications.get(input.subject.id) : undefined;
                    if (mutation && (copy?.headerVersion !== mutation.expectedHeaderVersion || copy?.bodyVersion !== mutation.expectedBodyVersion)) {
                        return Response.json({ error: 'version_mismatch' }, { status: 409 });
                    }
                    const workflowCopyRevision = copy && mutation
                        ? { headerVersion: copy.headerVersion + 1, bodyVersion: (copy.bodyVersion ?? 0) + 1 } : undefined;
                    if (copy && mutation && workflowCopyRevision) {
                        host.workflowPublications.set(input.subject.id, { ...copy, header: mutation.header, body: mutation.body, ...workflowCopyRevision });
                    }
                    const created = { id: 'share-1', subject: input.subject, expiresAt: input.expiresAt === undefined ? Date.now() + 7 * 86_400_000 : input.expiresAt,
                        maxUses: input.maxUses ?? null, useCount: 0, isConsentRequired: input.isConsentRequired ?? false,
                        networkOff: input.networkOff ?? false, createdAt: 1, updatedAt: 1, keyDerivation: input.keyDerivation,
                        ...(signed ? { audience: 'signed_in' as const } : host.publicAddressRevision
                            ? { addressRevision: host.publicAddressRevision } : {}) };
                    if (signed) host.signedInShare = created; else host.publicShare = created;
                    if (host.publicCreateGate) await host.publicCreateGate;
                    return Response.json({ publicShare: created, viewerOrigin: 'https://document-share-sheet.test',
                        ...(workflowCopyRevision ? { workflowCopyRevision } : {}) });
                }
                if (request.method === 'PATCH') {
                    if (host.publicBeforeUpdateGate) await host.publicBeforeUpdateGate;
                    if (host.publicUpdateError) return Response.json({ error: host.publicUpdateError }, { status: 409 });
                    const { artifactId: _artifactId, ...settings } = request.body as Record<string, unknown>;
                    host.publicShare = { ...host.publicShare!, ...settings, updatedAt: host.publicShare!.updatedAt + 1 };
                    const response = Response.json({ publicShare: host.publicShare });
                    if (host.publicUpdateGate) await host.publicUpdateGate;
                    return response;
                }
                if (request.method === 'DELETE') {
                    const refusal = signed ? host.signedInDeleteError : host.publicDeleteError;
                    if (refusal) return Response.json({ error: refusal }, { status: 403 });
                    if (signed) host.signedInShare = null;
                    else if (host.siblingPreviewShare && request.path === `/v1/public-shares/${host.siblingPreviewShare.id}`) host.siblingPreviewShare = null;
                    else host.publicShare = null;
                    return Response.json({ success: true });
                }
                const refusal = signed ? host.signedInListError : host.publicListError;
                if (refusal) return Response.json({ error: refusal }, { status: 403 });
                const shares = signed ? [host.signedInShare] : [host.publicShare, host.siblingPreviewShare];
                const subjectIds = request.url.searchParams.getAll(signed ? 'artifactId' : 'subjectId');
                return Response.json({ publicShares: shares.filter(share => share && subjectIds.includes(share.subject.id)) });
            }
            if (request.path.endsWith(`/blobs/${binaryBlobId()}`)) return host.blobUnavailable
                ? Response.json({ error: 'content_unavailable' }, { status: 404 }) : Response.json({
                blobId: binaryBlobId(), content: { t: 'plain', v: encodeBase64(new TextEncoder().encode(host.document.body)) },
            });
            if (host.sharedFolderCreates !== null) {
                const folder = { id: 'folder-new', name: 'Launch', parentId: null, projectKey: null, ownerAccountId: 'owner', access: 'owner' };
                if (request.path === '/v1/artifact-folders') {
                    if (request.method === 'GET') return Response.json({ folders: [] });
                    host.sharedFolderCreates.push(request.body);
                    return Response.json(folder);
                }
                if (request.path.endsWith('/folder/preview')) return Response.json({ currentFolderId: null, accessLost: [], accessDowngraded: [] });
                if (request.path.endsWith('/folder')) return Response.json(request.method === 'GET' ? { folder: null } : { folder, prepare: [] });
            }
            const audienceFolder = { id: 'audience-folder', name: 'Team drafts', parentId: null,
                projectKey: null, ownerAccountId: host.folderOwner ?? 'owner', access: host.folderOwner ? 'admin' : 'owner' };
            if (request.path === '/v1/artifact-folders' && request.method === 'GET') {
                return Response.json({ folders: host.folderAdminRevoked ? [] : [audienceFolder] });
            }
            if (host.folderOwner && request.path === '/v1/artifact-folders/audience-folder/access/grants') {
                if (request.method === 'DELETE' && request.accountId === host.folderOwner) {
                    expect(request.body).toEqual({ principal: { kind: 'account', accountId: 'owner' } });
                    host.folderAdminRevoked = true;
                    return Response.json({ folder: { ...audienceFolder, access: 'owner' }, grants: [], prepare: [] });
                }
                if (request.method === 'GET') return Response.json({ folder: audienceFolder, grants: [] });
            }
            if (request.path === '/v1/artifacts/wf-1/folder/preview') return Response.json({
                // A folder the caller can't open is left out, not null.
                ...(host.folderAdminRevoked && host.audienceFolder ? { losesAccess: true, accessLost: [{ accountId: 'folder-owner', displayName: 'Mira' }] }
                    : { currentFolderId: host.audienceFolder, accessLost: [] }), accessDowngraded: [],
            });
            if (request.path === '/v1/artifacts/wf-1/folder') {
                if (request.method === 'GET') {
                    host.placementReads += 1;
                    if (host.placementReadGate) await host.placementReadGate;
                    if (host.placementReadFailed) return Response.json({ error: 'failed' }, { status: 500 });
                } else if (request.method === 'PUT') {
                    host.audienceFolder = (request.body as { folderId: string | null }).folderId;
                }
                return Response.json({ folder: host.audienceFolder && !host.folderAdminRevoked ? audienceFolder : null,
                    ...(request.method === 'PUT' ? { prepare: [] } : {}) });
            }
            if (request.method === 'GET' && request.path.endsWith('/folder')) return Response.json({ folder: null });
            const route = /^\/v1\/artifacts\/([^/]+)(\/access\/grants|\/content\/binary)?$/.exec(request.path);
            if (!route) return undefined;
            const artifactId = decodeURIComponent(route[1]!);
            const stored = host.approvalArtifacts.get(artifactId) ?? host.workflowPublications.get(artifactId);
            if (stored && route[2] === '/access/grants') {
                return Response.json({ artifactId, ownerAccountId: stored.ownerAccountId, access: stored.access, grants: [] });
            }
            if (stored && request.method === 'GET') return Response.json(stored);
            if (stored && request.method === 'POST') {
                const update = request.body as import('@/sync/domains/artifacts/artifactTypes').ArtifactUpdateRequest;
                if (update.expectedHeaderVersion !== undefined && update.expectedHeaderVersion !== stored.headerVersion
                    || update.expectedBodyVersion !== undefined && update.expectedBodyVersion !== stored.bodyVersion) {
                    return Response.json({ error: 'version_conflict' }, { status: 409 });
                }
                const next = { ...stored, ...(update.header === undefined ? {} : { header: update.header }),
                    ...(update.body === undefined ? {} : { body: update.body }),
                    // Who saved a body belongs to that body alone; a Home never carries it to the next one.
                    ...(update.body === undefined ? {} : { provenance: update.provenance ?? null }),
                    ...(update.provenanceDataEncryptionKey === undefined ? {} : { provenanceDataEncryptionKey: update.provenanceDataEncryptionKey }),
                    headerVersion: stored.headerVersion + (update.header === undefined ? 0 : 1),
                    bodyVersion: (stored.bodyVersion ?? 0) + (update.body === undefined ? 0 : 1) };
                if (host.workflowPublications.has(artifactId)) host.workflowPublications.set(artifactId, next);
                else {
                    host.approvalArtifacts.set(artifactId, next);
                    host.approvalUpdateIds.push(artifactId);
                }
                return Response.json({ success: true, headerVersion: next.headerVersion, bodyVersion: next.bodyVersion,
                    ...(update.header === undefined ? {} : { header: update.header }),
                    ...(update.body === undefined ? {} : { body: update.body }) });
            }
            // Only the named document fixtures exist before an approval is created. In particular,
            // the real approval owner must observe a miss for its fresh exact-id existence read.
            // Stored layouts may contain additive fields; retain the raw response for private-choice review.
            const layout = host.document.header.kind === 'widget-area-layout.v1'
                ? WidgetAreaLayoutV1StoredSchema.safeParse(JSON.parse(host.document.body)) : null;
            const documentIds = layout?.success ? [buildWidgetSurfaceArtifactIdV1(layout.data.surface)]
                : DOCUMENT_IDS;
            if (!documentIds.includes(artifactId)) return Response.json({ error: 'not_found' }, { status: 404 });
            if (route[2] !== '/access/grants') {
                if (host.access === null) return Response.json({ error: 'not_found' }, { status: 404 });
                if (request.method === 'POST') {
                    const update = request.body as import('@/sync/domains/artifacts/artifactTypes').ArtifactUpdateRequest;
                    host.documentUpdates.push(request.body as Record<string, unknown>);
                    if (host.documentUpdateError) return Response.json({ error: host.documentUpdateError }, { status: 403 });
                    if (host.documentUpdateGate) await host.documentUpdateGate;
                    const header = update.header === undefined ? host.document.header : decodePlainArtifactStoredContent(update.header);
                    const envelope = update.body === undefined ? { body: host.document.body } : decodePlainArtifactStoredContent(update.body);
                    if (!header || typeof header !== 'object' || Array.isArray(header)
                        || !envelope || typeof envelope !== 'object' || !('body' in envelope) || typeof envelope.body !== 'string') {
                        return Response.json({ error: 'invalid_content' }, { status: 400 });
                    }
                    // Opened HTTP fixture metadata is checked above; its extensible keys belong to the stored-content boundary.
                    host.document = { header: header as Record<string, unknown>, body: envelope.body };
                    host.binaryHtml = false;
                    host.documentVersion += 1;
                    const committedVersion = host.documentVersion;
                    if (host.documentBodyVersion !== null && update.body !== undefined) host.documentBodyVersion += 1;
                    if (host.rewidenAfterNetworkUpdate) {
                        host.document = { ...host.document, body: JSON.stringify({ ...JSON.parse(host.document.body),
                            requestedCapabilities: { network: 'open' } }) };
                        host.documentVersion += 1;
                    }
                    return Response.json({ success: true, headerVersion: committedVersion, bodyVersion: host.documentBodyVersion ?? committedVersion,
                        ...(update.header === undefined ? {} : { header: update.header }),
                        ...(update.body === undefined ? {} : { body: update.body }) });
                }
                return Response.json(storedArtifact(artifactId));
            }
            if (request.method === 'GET' && host.grantReadGate) await host.grantReadGate;
            if (request.method === 'GET' && host.folderOwner && request.accountId === host.folderOwner && host.audienceFolder) {
                return Response.json({ artifactId, ownerAccountId: 'owner', access: 'edit', grants: [] });
            }
            const input = request.body as any;
            host.requests.push({ method: request.method, ...(input ? { body: input } : {}) });
            if (host.grantStatus !== 200 && (host.grantFailureMethod === null || request.method === host.grantFailureMethod)) {
                return Response.json(host.grantErrorBody ?? { error: host.grantError }, { status: host.grantStatus });
            }
            if (host.access === null) return Response.json({ error: 'not_found' }, { status: 404 });
            if (request.method === 'PUT' && input.principal.kind === 'account' && input.principal.accountId === host.rejectedReviewAccountId) {
                return Response.json({ error: 'artifact_subject_ineligible' }, { status: 403 });
            }
            if (request.method === 'PUT' && host.grantGate) await host.grantGate;
            if (request.method === 'DELETE' && host.removeGate) await host.removeGate;
            const same = (row: any) => JSON.stringify(row.principal) === JSON.stringify(input.principal);
            if (request.method === 'PUT') {
                const display = host.grants.find(same)?.display ?? (input.principal.kind === 'team' ? { name: 'Payments squad' } : { name: 'Someone' });
                host.grants = [...host.grants.filter((row) => !same(row)),
                    { principal: input.principal, accessLevel: input.accessLevel, createdByAccountId: 'owner', createdAt: 1, display,
                        ...(host.receiptPredatesKeys ? { readiness: keyReadiness({ readyCount: 1 }) } : {}) }];
                // The HTTP fixture models the server's next audience review after its acknowledged Account grant.
                host.reviewedMissingAudience = host.reviewedMissingAudience?.filter(principal => JSON.stringify(principal) !== JSON.stringify(input.principal));
            }
            if (request.method === 'DELETE') host.grants = host.grants.filter((row) => !same(row));
            if (request.method === 'DELETE' && host.revokeOnRemove) host.access = null;
            return Response.json({ artifactId, ...(host.teamOwned ?? { ownerAccountId: host.ownerAccountId }), access: host.access, grants: host.access === null ? []
                : request.method === 'PUT' && host.receiptPredatesKeys
                    ? host.grants.map(row => same(row) ? { ...row, readiness: keyReadiness({ pendingCount: 1 }) } : row) : host.grants,
                ...(request.method === 'GET' && (host.hiddenFolderGrantsEdit || host.folderOwner && host.audienceFolder)
                    ? { inheritedAudienceAccess: 'edit' } : {}),
                ...(request.method === 'GET' && request.url.searchParams.has('requestedAudience') && host.reviewedMissingAudience !== undefined
                    ? { missingAudience: host.reviewedMissingAudience } : {}),
                ...(request.method === 'GET' ? {} : { changed: true }) });
        },
    });
    host.serverId = served.homes.home!.id;
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'sharing.public', true)) throw new Error('Unable to enable public sharing');
    if (!tryWriteServerEnabledBitInPlace(features, 'teams', true)) throw new Error('Unable to enable Team directories');
    primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
    const sheetScope = { serverId: host.serverId, accountId: 'owner' };
    getStorage().setState({ profileScope: sheetScope, settingsScope: sheetScope });
    servedHome = served;
}

const keyReadiness = (counts: Readonly<{ readyCount?: number; pendingCount?: number }>) => ({ readyCount: 0, pendingCount: 0, ...counts,
    unavailableCounts: { plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0 } });
const ana = { principal: { kind: 'account', accountId: 'ana' }, accessLevel: 'edit', createdByAccountId: 'owner', createdAt: 1,
    display: { name: 'Ana Silva', username: 'ana' } };
const studio = { principal: { kind: 'team', teamId: 'studio' }, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 2,
    display: { name: 'Studio' } };

function renderedTestIds(screen: Awaited<ReturnType<typeof renderScreen>>, prefix: string): string[] {
    // A pressable renders more than one host node carrying its testID; keep each id once, in render order.
    return [...new Set(screen.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith(prefix)
        && typeof node.type === 'string').map((node) => node.props.testID as string))];
}

/** The words of one limit's control: its value now, then its choices. */
const shownLimit = (screen: Awaited<ReturnType<typeof renderScreen>>, limit: 'expiry' | 'uses') => collectNodeText(screen.findHostByTestId(`session-public-link-${limit}`)!.findAllByType('Text')[0]!)[0];

async function settle() {
    await flushHookEffects({ runOnlyPendingTimers: true });
    await flushHookEffects();
}

async function activateWidgetHome(inputApproval: 'default' | 'waived' = 'default') {
    vi.useRealTimers();
    if (inputApproval === 'waived') {
        // These mutation cases exercise a person's persisted UI policy waiver, not an executor bypass.
        host.settings.actionsSettingsV1 = { v: 1, actions: {}, approvalWaivedSurfaces: {
            'widgets.item.inputs.reset': ['ui'],
            'widgets.item.inputs.set': ['ui'],
        } };
    }
    if (!servedHome) throw new Error('Expected the served Home fixture');
    servedHome.replaceAccountSettings('home', { settings: host.settings, version: 2 });
    await loadSyncSingletonForTests();
    const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await setActiveServer({ serverId: host.serverId });
    const credentials = await TokenStorage.getCredentialsForServerUrl('https://document-share-sheet.test');
    if (!credentials) throw new Error('Expected the widget Home credential fixture');
    await restoreConnectionToActiveServer(credentials);
    widgetHomeActive = true;
    const scope = { serverId: host.serverId, accountId: 'owner' };
    getStorage().setState({ profile: AccountProfileSchema.parse({ id: 'owner' }), profileScope: scope, settingsScope: scope });
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    getStorage().getState().applySettingsForScope(scope, settingsParse(host.settings), 1);
    vi.useFakeTimers();
}

async function readStoredApproval(artifactId: string) {
    const stored = host.approvalArtifacts.get(artifactId);
    const content = stored?.body ? decodePlainArtifactStoredContent(stored.body) : null;
    if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string') {
        throw new Error('Expected the persisted approval request content');
    }
    const { ApprovalRequestV2Schema} = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    return ApprovalRequestV2Schema.parse(JSON.parse(content.body));
}

async function createGenericArtifactApproval(updateApproval = false) {
    host.settings.actionsSettingsV1 = { v: 1, actions: {
        ...(updateApproval ? { 'artifact.update': { approvalRequiredSurfaces: ['ui'] } } : {}),
    } };
    await activateWidgetHome();
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { ActionApprovalRequestCreatedResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const result = await createDefaultActionExecutor().execute('artifact.public_link.create', {
        artifactId: 'visual', isConsentRequired: true,
    }, {
        surface: 'agent', serverId: host.serverId, expectedAccountId: 'owner', actionRequestId: 'original-agent-artifact-share',
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) throw new Error(result.error);
    return ActionApprovalRequestCreatedResultSchema.parse(result.result).artifactId;
}

/** The request's own card, once it shows what the link would load. */
async function renderArtifactApprovalCard(artifactId: string) {
    const approval = await readStoredApproval(artifactId);
    const screen = await renderWithSessionTranscriptSource(React.createElement(ApprovalPromptCard, {
        artifact: { id: artifactId, header: null, sourceServerId: host.serverId }, approval, sessionId: 'session', canApprove: true,
    }), createTestSessionTranscriptSource({ sessionId: 'session', serverId: host.serverId,
        interaction: { canSendMessages: true, canApprovePermissions: true },
        actions: { respondToPermission: async () => {}, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} } }));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('approval-prompt-approve')?.props.accessibilityState,
        screen.getTextContent()).toMatchObject({ disabled: false }));
    return screen;
}

/** The windows the person met; the one that hands over the finished link asks nothing. */
const openedQuestions = () => showModal.mock.calls.map(([config]) => config as { chrome?: { testID?: string } })
    .filter(config => config.chrome?.testID !== 'document-issued-link');

async function installDesignForShare() {
    const pluginDataVersion = PLUGIN_DATA_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion;
    recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: {
        v: 1, minimumProtocolVersion: pluginDataVersion, currentProtocolVersion: pluginDataVersion,
        declarationTransport: 'http-header-and-socket-auth-v1',
    } });
    const { manifest, activateAccount } = await import('@happier-dev/plugins-design/manifest');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the restored Work Home Account');
    const design = await installPortableAccountPluginReleaseForTest({
        manifest, activate: activateAccount, accountLifetime, publishProjection: true,
    });
    return design.dispose;
}

/** One link on the Home copy of a Design, as the Design plugin recorded it. */
async function publishHomePreview(previewId: string, sourceId: string, header: Readonly<{ kind: string; title: string }> & Record<string, unknown>, body = '{}') {
    const preview = { header, body };
    host.workflowPublications.set(previewId, { ...storedArtifact(previewId, preview), access: 'owner',
        ...projectArtifactStoredKind(deriveArtifactStoredKindV1(preview.header)) });
    const { manifest } = await import('@happier-dev/plugins-design');
    const contribution = manifest.contributes?.accountCollections?.find(row => row.id === 'preview-sources');
    if (!contribution) throw new Error('Missing Design Preview collection declaration');
    const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
    const row = encodePluginCollectionLogicalValueV1({ contract, value: { id: previewId, workArtifactId: sourceId },
        isValidLogicalValue: value => value.id === previewId, encryptionMode: 'plain', writePolicy: null,
        material: null, randomBytes: length => new Uint8Array(length) });
    if (row.status !== 'encoded') throw new Error(row.reason);
    host.previewAssociationRows = [{ rowId: row.rowId, content: row.content, projection: row.projection, revision: 1 }];
    host.previewAssociationReads = 0;
    host.publicShare = { id: 'existing-preview-link', subject: { kind: 'artifact', id: previewId },
        expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
        createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
}

// Render the real confirmation owner and answer its public controls at the presentation boundary.
async function answerNativeReview(decision: 'approve' | 'reject' = 'approve') {
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
    const control = `actions.confirmation-review.decision-${decision}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(control)).not.toBeNull());
    await screen.pressByTestIdAsync(control);
    if (vi.isFakeTimers()) await settle();
    await screen.unmount();
}

/** Suggestions list once someone starts adding: focus the sheet's search field, then let the list resolve. */
async function startAdding(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const input = screen.find(node => node.props?.testID === 'document-share-search' && typeof node.props.onFocus === 'function');
    await act(async () => { input.props.onFocus(); });
    await settle();
}

/** The closed diagnostic code a failure card carries behind its Details disclosure. */
function diagnosticCodes(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string): unknown[] {
    return [...new Set(screen.findAll(node => node.props.testID === testID && typeof node.props.diagnosticCode === 'string')
        .map(node => node.props.diagnosticCode))];
}

async function openLinkFailureDetails(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const details = screen.find(node => node.props.accessibilityLabel === t('approvals.technicalDetails') && typeof node.props.onPress === 'function');
    await act(async () => { details.props.onPress(); });
}

describe('DocumentShareSheet', () => {
    it('withdraws issued bearer custody on stale access and never recovers it from a later list', async () => {
        const hook = await renderHook(({ enabled, canManage }) => useDocumentPublicLinkController({ artifactId: 'wf-1',
            scope: { serverId: host.serverId, accountId: 'owner' }, enabled, canManage }),
        { initialProps: { enabled: true, canManage: true } });
        await settle();
        await act(async () => { await hook.getCurrent().create(); });
        expect(hook.getCurrent().shareUrl).toMatch(/#k=/);
        const create = hook.getCurrent().create;
        await hook.rerender({ enabled: false, canManage: false });
        expect(hook.getCurrent().shareUrl).toBeNull();
        await expect(create()).rejects.toThrow();
        await hook.rerender({ enabled: true, canManage: true });
        await settle();
        expect(hook.getCurrent().shareUrl).toBeNull();
        expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(1);
    });

    it('offers a theme no shared folder, only the way out of one it is already in', async () => {
        host.document = { header: { kind: THEME_ARTIFACT_KIND, title: 'Garden' }, body: '{}' };
        const open = async () => {
            const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={THEME_ARTIFACT_KIND} name="Garden" />);
            await settle();
            return screen;
        };
        const outside = await open();
        expect(outside.findByTestId('document-share-publish-to-store')).not.toBeNull();
        expect(renderedTestIds(outside, 'document-shared-folder.')).toEqual([]);
        await outside.unmount();
        host.audienceFolder = 'audience-folder';
        const inside = await open();
        await inside.pressByTestIdAsync('document-shared-folder.remove');
        await settle();
        expect(host.audienceFolder).toBeNull();
        expect(renderedTestIds(inside, 'document-shared-folder.')).toEqual([]);
    });

    it('starts a new shared folder in the Project the document belongs to', async () => {
        host.sharedFolderCreates = [];
        try {
            const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" projectKey="project-checkout" />);
            await settle();
            await screen.pressByTestIdAsync('document-shared-folder.create');
            await act(async () => screen.changeTextByTestId('document-shared-folder.create.name', 'Launch'));
            await screen.pressByTestIdAsync('document-shared-folder.create.save');
            await settle();
            expect(host.sharedFolderCreates).toEqual([{ name: 'Launch', projectKey: 'project-checkout' }]);
        } finally { host.sharedFolderCreates = null; }
    });

    it.each(['admin', 'edit', 'view'] as const)('refuses public-link reads before a held roster settles for %s', async access => {
        const roster = createDeferred<void>();
        host.grantReadGate = roster.promise;
        host.access = access;
        host.ownerAccountId = 'someone-else';
        try {
            const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
            await settle();
            expect([...host.publicRequests, ...host.signedInRequests]).toEqual([]);
            await act(async () => { roster.resolve(); });
            await settle();
            expect([...host.publicRequests, ...host.signedInRequests]).toEqual([]);
            expect(screen.findByTestId('document-share-public-link')).toBeNull();
        } finally { roster.resolve(); host.grantReadGate = null; }
    });

    it('loads authorized links while the grant roster is pending without admitting mutations', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        const roster = createDeferred<void>();
        host.grantReadGate = roster.promise;
        try {
            const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
            await settle();
            expect(servedHome?.requests
                .filter(request => request.method === 'GET' && request.path === '/v1/public-shares')
                .map(request => request.url.searchParams.get('subjectId'))).toEqual(['wf-1', WORKFLOW_PUBLICATION_ID]);
            expect(screen.findByTestId('session-public-link-turn-off')).toBeNull();
            expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([]);
            await act(async () => { roster.resolve(); });
            await settle();
            await screen.pressByTestIdAsync('document-share-public-link');
            expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
        } finally { roster.resolve(); host.grantReadGate = null; }
    });

    it('keeps default saves independent of sharing refusal and preserves None versus inheritance', async () => {
        const group = { kind: 'group' as const, teamId: 'payments', groupId: 'release' };
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.grantStatus = 403;
        host.grantError = 'artifact_access_forbidden';
        await activateWidgetHome();
        const saved: (string | null | undefined)[] = [];
        const hook = await renderHook(() => useApprovalProfileDefault({
            scope: { serverId: host.serverId, accountId: 'owner' }, value: 'previous-profile', audience: [group],
            save: async value => { saved.push(value); },
        }));
        await act(async () => { hook.getCurrent().choose('profile-1'); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().review.issue).toBeDefined());
        let result: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>['submit']>> | undefined;
        await act(async () => { result = await hook.getCurrent().submit('share'); });
        expect(result).toMatchObject({ ok: false, phase: 'sharing', shared: [] });
        expect(saved).toEqual([]);
        await act(async () => { result = await hook.getCurrent().submit('save_only'); });
        expect(result).toEqual({ ok: true, shared: [] });
        expect(saved).toEqual(['profile-1']);
        await act(async () => { hook.getCurrent().choose(null); });
        await act(async () => { await hook.getCurrent().submit('cancel'); });
        expect(saved).toEqual(['profile-1']);
        await act(async () => { hook.getCurrent().choose(null); });
        await act(async () => { await hook.getCurrent().submit('save_only'); });
        await act(async () => { hook.getCurrent().choose(undefined); });
        await act(async () => { await hook.getCurrent().submit('save_only'); });
        expect(saved).toEqual(['profile-1', null, undefined]);
        expect(host.requests.filter(request => request.method === 'PUT')).toEqual([]);
        await hook.unmount();
    });

    it('shares a picked default profile with the reviewed Group before saving, and can instead save without sharing', async () => {
        const group = { kind: 'group' as const, teamId: 'payments', groupId: 'release' };
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.reviewedMissingAudience = [group];
        await activateWidgetHome();
        const saved: (string | null | undefined)[] = [];
        const hook = await renderHook(() => useApprovalProfileDefault({
            scope: { serverId: host.serverId, accountId: 'owner' }, value: undefined, audience: [group],
            save: async value => {
                expect(host.requests.filter(request => request.method === 'PUT')).toHaveLength(1);
                saved.push(value);
            },
        }));
        await settle();
        expect(host.requests).toEqual([]);
        await act(async () => { hook.getCurrent().choose('profile-1'); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().review.missingAudience).toEqual([group]));
        expect(saved).toEqual([]);
        let result: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>['submit']>> | undefined;
        await act(async () => { result = await hook.getCurrent().submit('share'); });
        expect(result).toEqual({ ok: true, shared: [group] });
        expect(saved).toEqual(['profile-1']);
        expect(host.requests.filter(request => request.method === 'PUT')[0]?.body).toMatchObject({ principal: group, accessLevel: 'view' });
        await act(async () => { hook.getCurrent().choose('another-profile'); });
        await settle();
        await act(async () => { result = await hook.getCurrent().submit('save_only'); });
        expect(result).toEqual({ ok: true, shared: [] });
        expect(saved).toEqual(['profile-1', 'another-profile']);
        await hook.unmount();
    });

    it('returns an admitted grant acknowledgement after selection changes without publishing it into the new review', async () => {
        const reader = { kind: 'account' as const, accountId: 'new-reader' };
        const gate = createDeferred<void>();
        host.grantGate = gate.promise;
        host.reviewedMissingAudience = [reader];
        const hook = await renderHook(({ artifactId }: { artifactId: string }) => useDocumentShareController({ artifactId,
            scope: { serverId: host.serverId, accountId: 'owner' }, requestedAudience: [reader] }),
            { initialProps: { artifactId: 'wf-1' } });
        await settle();
        let pending!: ReturnType<ReturnType<typeof useDocumentShareController>['shareMissingAudience']>;
        await act(async () => { pending = hook.getCurrent().shareMissingAudience(); });
        await waitForHomeGovernance(() => expect(host.requests.filter(request => request.method === 'PUT')).toHaveLength(1));
        await hook.rerender({ artifactId: 'another-workflow' });
        await settle();
        expect(hook.getCurrent().model.grants).not.toContainEqual(expect.objectContaining({ grant: reader }));
        await act(async () => { gate.resolve(); await pending; });
        expect(await pending).toEqual({ ok: true, shared: [reader] });
        expect(hook.getCurrent().model.grants).not.toContainEqual(expect.objectContaining({ grant: reader }));
        await hook.unmount();
    });
    it('refuses a retained Workflow audience review before writes after selection changes', async () => {
        const reader = { kind: 'account' as const, accountId: 'new-reader' };
        host.reviewedMissingAudience = [reader];
        const hook = await renderHook(({ artifactId }: { artifactId: string }) => useDocumentShareController({ artifactId,
            scope: { serverId: host.serverId, accountId: 'owner' }, requestedAudience: [reader] }),
            { initialProps: { artifactId: 'wf-1' } });
        await settle();
        expect(hook.getCurrent().missingAudience).toEqual([reader]);
        const submitOldReview = hook.getCurrent().shareMissingAudience;
        await hook.rerender({ artifactId: 'another-workflow' });
        let outcome: Awaited<ReturnType<typeof submitOldReview>> | undefined;
        await act(async () => { outcome = await submitOldReview(); });
        expect(outcome).toMatchObject({ ok: false, shared: [], error: { code: 'action_account_scope_changed' } });
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([]);
        await hook.unmount();
    });
    it('keeps a closed Workflow audience review idle and refuses a retained review after the selection changes', async () => {
        const reader = { kind: 'account' as const, accountId: 'new-reader' };
        host.reviewedMissingAudience = [reader];
        type Review = Readonly<{ artifactId: string; scope: { serverId: string; accountId: string };
            requestedAudience: readonly typeof reader[] }>;
        const hook = await renderHook(({ review }: { review: Review | null }) => useDocumentShareController(review),
            { initialProps: { review: null as Review | null } });
        await settle();
        expect(host.requests).toEqual([]);
        await hook.rerender({ review: { artifactId: 'wf-1', scope: { serverId: host.serverId, accountId: 'owner' },
            requestedAudience: [reader] } });
        await settle();
        expect(hook.getCurrent().missingAudience).toEqual([reader]);
        const submitOldReview = hook.getCurrent().shareMissingAudience;
        await hook.rerender({ review: null });
        await settle();
        let outcome: Awaited<ReturnType<typeof submitOldReview>> | undefined;
        await act(async () => { outcome = await submitOldReview(); });
        expect(outcome).toMatchObject({ ok: false, shared: [], error: { code: 'action_account_scope_changed' } });
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([]);
        await hook.unmount();
    });
    it('keeps declined sharing read-only and returns the acknowledged partial audience when a reviewed grant fails', async () => {
        const first = { kind: 'account' as const, accountId: 'new-reader' };
        const second = { kind: 'account' as const, accountId: 'declined-reader' };
        host.reviewedMissingAudience = [first, second];
        host.rejectedReviewAccountId = second.accountId;
        const hook = await renderHook(() => useDocumentShareController({ artifactId: 'wf-1',
            scope: { serverId: host.serverId, accountId: 'owner' }, requestedAudience: [{ kind: 'account', accountId: 'ana' }, first, second] }));
        await settle();
        expect(hook.getCurrent().missingAudience).toEqual([first, second]);
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([]);
        let outcome: Awaited<ReturnType<ReturnType<typeof useDocumentShareController>['shareMissingAudience']>> | undefined;
        await act(async () => { outcome = await hook.getCurrent().shareMissingAudience(); });
        await settle();
        expect(outcome).toMatchObject({ ok: false, shared: [first], error: { code: 'artifact_subject_ineligible' } });
        expect(host.requests.filter(request => request.method === 'PUT').map(request => request.body?.principal)).toEqual([first, second]);
        expect(host.grants.some(row => row.principal.accountId === first.accountId)).toBe(true);
        expect(host.grants.some(row => row.principal.accountId === second.accountId)).toBe(false);
        host.reviewedMissingAudience = [second];
        host.rejectedReviewAccountId = null;
        await act(async () => { hook.getCurrent().retryContent(); });
        await settle();
        await act(async () => { outcome = await hook.getCurrent().shareMissingAudience(); });
        expect(outcome).toEqual({ ok: true, shared: [second] });
        expect(hook.getCurrent().missingAudience).toEqual([]);
        expect(host.requests.filter(request => request.method === 'PUT').map(request => request.body?.principal)).toEqual([first, second, second]);
        await hook.unmount();
    });
    it.each([true, false])('follows the Home on who may share a Team-owned document (may share: %s)', async mayShare => {
        host.access = 'admin';
        host.teamOwned = { owner: { kind: 'team', teamId: 'studio' }, canManageGrants: mayShare, canDelete: mayShare };
        try {
            const hook = await renderHook(() => useDocumentShareController({ artifactId: 'wf-1', scope: { serverId: host.serverId, accountId: 'owner' } }));
            await settle();
            const { model, audience } = hook.getCurrent();
            expect(model.editable).toBe(mayShare);
            expect(model.owner).toBeNull();
            expect(audience?.[0]).toEqual({ kind: 'team', teamId: 'studio' });
            const level = model.grants.find(row => row.principal.ref.kind === 'account' && row.principal.ref.accountId === 'ana')?.level;
            expect(level?.kind === 'editable' && level.options.includes('admin')).toBe(mayShare);
            await hook.unmount();
        } finally { host.teamOwned = null; host.access = 'owner'; }
    });
    it.each(['database_transaction_conflict_exhausted', 'database_transaction_timeout'])('keeps %s visible and retries an idempotent grant change', async code => {
        const hook = await renderHook(() => useDocumentShareController({ artifactId: 'wf-1', scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        host.grantStatus = 503;
        host.grantError = code;
        const principal = { kind: 'account' as const, accountId: 'ana' };
        await React.act(async () => { hook.getCurrent().actions.setAccessLevel(principal, 'view'); });
        await settle();
        const row = () => hook.getCurrent().model.grants.find(row => row.principal.ref.kind === 'account' && row.principal.ref.accountId === 'ana');
        expect(row()?.operation).toMatchObject({ kind: 'error', error: { code, message: t('approvals.transientFailureTitle'), retryable: true } });
        host.grantStatus = 200;
        await React.act(async () => { hook.getCurrent().actions.retryMutation(principal); });
        await settle();
        expect(row()?.level).toMatchObject({ value: 'view' });
        expect(row()?.operation.kind).toBe('idle');
        await hook.unmount();
    });
    it('keeps the Home-confirmed rollback on a refused grant mutation', async () => {
        const execute = createFrontDoorActionExecute();
        const context = { surface: 'ui', authority: 'present_user', serverId: host.serverId, expectedAccountId: 'owner' } as const;
        const changeGrant = () => execute.confirmed('artifact.access.grants.set', {
            artifactId: 'wf-1', principal: { kind: 'account', accountId: 'ana' }, accessLevel: 'view',
        }, context);
        await expect(changeGrant()).resolves.toMatchObject({ ok: true });
        host.grantStatus = 503;
        host.grantErrorBody = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' };
        await expect(changeGrant()).resolves.toMatchObject({
            ok: false, errorCode: 'database_transaction_timeout', effectAttempted: false,
            failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_timeout', httpStatus: 503 },
        });
    });

    it('discloses the Home-confirmed rollback on a refused grant roster and retries the load', async () => {
        host.grantStatus = 503;
        host.grantErrorBody = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        expect(screen.getTextContent()).toContain(t('approvals.transientFailureTitle'));
        expect(screen.getTextContent()).not.toContain('home.database.transaction');
        await screen.pressByTestIdAsync('document-share-roster-failure-details');
        expect(screen.getTextContent()).toContain('home.database.transaction');
        expect(screen.getTextContent()).toContain(t('approvals.failureTechnicalLabels.effectAttempted'));
        host.grantStatus = 200;
        await screen.pressByTestIdAsync('document-share-editor:list:document-share:option:issue');
        await settle();
        expect(screen.findByTestId('document-share-roster-failure-details')).toBeNull();
        expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
        expect(host.requests.map(request => request.method)).toEqual(['GET', 'GET']);
    });

    it('discloses the Home-confirmed rollback after Add is refused and keeps Add available', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await startAdding(screen);
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-add:team:payments')).not.toBeNull());
        host.grantStatus = 503;
        host.grantErrorBody = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' };
        await screen.pressByTestIdAsync('document-share-add:team:payments');
        await settle();
        expect(screen.getTextContent()).toContain(t('approvals.transientFailureTitle'));
        expect(screen.getTextContent()).not.toContain('home.database.transaction');
        await screen.pressByTestIdAsync('document-share-candidate-failure-details:team:payments');
        expect(screen.getTextContent()).toContain('home.database.transaction');
        expect(screen.getTextContent()).toContain(t('approvals.failureTechnicalLabels.effectAttempted'));
        host.grantStatus = 200;
        await screen.pressByTestIdAsync('document-share-add:team:payments');
        await settle();
        expect(screen.findByTestId('document-share-candidate-failure-details:team:payments')).toBeNull();
        expect(screen.findByTestId('document-share-grant-team:payments')).not.toBeNull();
        expect(host.requests.filter(request => request.method === 'PUT')).toHaveLength(2);
    });

    it('discloses the Home-confirmed rollback on a refused grant row and retries the change', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-level:account:ana');
        host.grantStatus = 503;
        host.grantErrorBody = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' };
        await screen.pressByTestIdAsync('document-share-level:account:ana:view');
        await settle();
        expect(screen.getTextContent()).toContain(t('approvals.transientFailureTitle'));
        expect(screen.getTextContent()).not.toContain('home.database.transaction');
        await screen.pressByTestIdAsync('document-share-grant-failure-details:account:ana');
        expect(screen.getTextContent()).toContain('home.database.transaction');
        expect(screen.getTextContent()).toContain(t('approvals.failureTechnicalLabels.effectAttempted'));
        host.grantStatus = 200;
        await screen.pressByTestIdAsync('document-share-retry:account:ana');
        await settle();
        expect(screen.findByTestId('document-share-grant-failure-details:account:ana')).toBeNull();
        expect(host.grants.find(grant => grant.principal.kind === 'account' && grant.principal.accountId === 'ana')?.accessLevel).toBe('view');
    });

    it('discloses the Home-confirmed rollback when creating a public link fails', async () => {
        host.publicCreateErrorBody = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        await screen.pressByTestIdAsync('session-public-link-mutation-error-details-toggle');
        const detail = screen.findByTestId('session-public-link-mutation-error-details-code')?.props.children;
        expect(detail).toContain(`${t('approvals.failureTechnicalLabels.causePhase')}: home.database.transaction`);
        expect(detail).toContain(`${t('approvals.failureTechnicalLabels.effectAttempted')}: false`);
        expect(screen.getTextContent().includes(t('approvals.transientFailureTitle'))).toBe(true);
        expect(host.publicShare).toBeNull();
    });

    beforeEach(async () => {
        host.requests = [];
        host.access = 'owner';
        host.ownerAccountId = 'owner';
        host.revokeOnRemove = false;
        host.grantGate = null;
        host.grants = [ana, studio];
        host.grantStatus = 200;
        host.grantFailureMethod = null;
        host.receiptPredatesKeys = false;
        host.grantError = 'not_found';
        host.grantErrorBody = null;
        host.reviewedMissingAudience = undefined;
        host.rejectedReviewAccountId = null;
        host.document = WORKFLOW_DOCUMENT;
        host.publicShare = null;
        host.publicAddressRevision = undefined;
        host.siblingPreviewShare = null;
        host.audienceFolder = null;
        host.folderOwner = null;
        host.folderAdminRevoked = false;
        host.hiddenFolderGrantsEdit = false;
        host.placementReadGate = null;
        host.placementReadFailed = false;
        host.placementReads = 0;
        host.publicRequests = [];
        host.signedInShare = null;
        host.signedInRequests = [];
        host.signedInListError = null;
        host.signedInDeleteError = null;
        host.publicCreateError = null;
        host.publicCreateErrorBody = null;
        host.publicListError = null;
        host.publicAuditError = null;
        host.networkAtPublicCreate = [];
        host.publicDeleteError = null;
        host.publicUpdateError = null;
        host.cloudPublication = null;
        host.secondCloudPublication = null;
        host.cloudRequests = [];
        host.cloudUnreachable = false;
        host.cloudCreateResponse = null;
        host.cloudRecipientCensus = null;
        modal.alert.mockClear();
        confirmAction.mockClear();
        showModal.mockClear();
        renderedModalHost.hideAll();
        host.documentUpdates = [];
        host.documentUpdateGate = null;
        host.documentUpdateError = null;
        host.rewidenAfterNetworkUpdate = false;
        host.approvalUpdateIds = [];
        host.artifactRequests = [];
        host.approvalArtifacts.clear();
        host.workflowPublications.clear();
        host.documentVersion = 1;
        host.documentBodyVersion = null;
        host.binaryHtml = false;
        host.blobUnavailable = false;
        host.workflowBodyUnavailable = false;
        host.settings = {};
        host.attachedWorkflows = [];
        host.attachedWorkflowPages = [];
        host.automationQueries = [];
        await serveHome();
        vi.useFakeTimers();
    });
    afterEach(async () => {
        vi.useRealTimers();
        if (widgetHomeActive) {
            const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
            await disconnectActiveServerConnection();
            widgetHomeActive = false;
        }
        await servedHome?.dispose();
        servedHome = null;
        retireActiveServerAccountScopeLifetime();
        invalidateAccountEncryptionModeCache();
        resetServerFeaturesClientForTests();
        resetScopedHomeActionExecutorsForTests();
        vi.restoreAllMocks();
    });

    it('reads opened approval-profile Artifacts through the public Action without exposing Account settings profiles', async () => {
        host.document = { header: { kind: 'approval-profile.v1', name: 'Reviewed deployment', title: 'Reviewed deployment' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Reviewed deployment', actions: {
                'deployments.deploy': { approvalRequiredSurfaces: ['agent'] },
            } } }) };
        host.settings = { actionsSettingsV1: { v: 1, actions: {}, approvalProfiles: [
            { id: 'custom:legacy', name: 'Legacy settings profile' },
        ] } };
        await activateWidgetHome();
        vi.useRealTimers();
        const { ActionPolicyOutputSchemas } = await import('@happier-dev/protocol/actions/actionPolicyActionFamily');
        const execute = createFrontDoorActionExecute();
        const read = await execute('actions.policy.get', { profiles: true },
            { serverId: host.serverId, surface: 'ui', authority: 'present_user' });
        if (!read.ok) throw new Error(read.errorCode);
        expect(read).toMatchObject({ ok: true });
        const result = ActionPolicyOutputSchemas['actions.policy.get'].parse(read.result);
        expect(result).toMatchObject({ profiles: [{ id: 'profile-artifact', access: 'owner',
            profile: { id: 'profile-artifact', name: 'Reviewed deployment' },
            revision: { headerVersion: 1, bodyVersion: 1 } }] });
        expect('profiles' in result && result.profiles).toHaveLength(1);
        const reads = host.artifactRequests.length;
        const warm = await execute('actions.policy.get', { profiles: true },
            { serverId: host.serverId, surface: 'ui', authority: 'present_user' });
        expect(warm).toMatchObject({ ok: true, result });
        expect(host.artifactRequests).toHaveLength(reads);
    });

    it('offers the sharer’s own shareable linked Workflows only in the opened profile sheet, after a profile grant acknowledgement', async () => {
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.grants = [];
        await activateWidgetHome();
        vi.useRealTimers();
        const { WorkflowAttachedTriggerV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const workflow = '11111111-1111-4111-8111-111111111111';
        const other = '22222222-2222-4222-8222-222222222222';
        const row = (triggerId: string, ref: string, author: string, access: 'owner' | 'view') => WorkflowAttachedTriggerV1Schema.parse({
            automationId: `linked-${triggerId}`, triggerId, workflowDefinitionId: ref,
            workflowAccess: { ownerAccountId: 'owner', access }, relation: 'direct', enabled: true, revision: 1,
            summary: { kind: 'action', phase: 'before', actionIds: ['deployments.deploy'] },
            setUpBy: { accountId: author, displayName: null },
        });
        host.attachedWorkflows = [row('own', workflow, 'owner', 'owner'), row('duplicate', workflow, 'owner', 'owner'),
            row('someone-else', other, 'another', 'owner'), row('cannot-share', other, 'owner', 'view')];
        const hook = await renderHook(({ opened }) => useDocumentShareController({ artifactId: 'profile-1', kind: 'approval-profile.v1',
            scope: { serverId: host.serverId, accountId: 'owner' }, reviewLinked: opened }), { initialProps: { opened: false } });
        await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
        expect(host.automationQueries).toEqual([]);
        await hook.rerender({ opened: true });
        await waitForHomeGovernance(() => expect(hook.getCurrent().linked?.status).toBe('ready'));
        expect(host.automationQueries).toEqual([expect.objectContaining({ subject: {
            kind: 'approvalProfile', serverId: host.serverId, profileId: 'profile-1',
        } })]);
        expect(hook.getCurrent().linked?.rows.map(row => row.ref)).toEqual([workflow]);
        expect(hook.getCurrent().linked?.audience).toEqual([]);
        const principal = { kind: 'team' as const, teamId: 'studio' };
        await act(async () => hook.getCurrent().actions.addPrincipal(principal));
        await waitForHomeGovernance(() => expect(hook.getCurrent().linked?.audience,
            JSON.stringify({ issue: hook.getCurrent().issue, grants: hook.getCurrent().model.grants, requests: host.requests })).toEqual([principal]));
        await act(async () => hook.getCurrent().linked?.dismiss());
        expect(hook.getCurrent().linked?.audience).toEqual([]);
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([
            { method: 'PUT', body: { artifactId: 'profile-1', principal, accessLevel: 'view' } },
        ]);
        expect(host.automationQueries).toHaveLength(1);
        await hook.unmount();
    });

    it('offers a profile’s linked Workflows only for new recipients who still have the profile', async () => {
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.grants = [];
        await activateWidgetHome();
        vi.useRealTimers();
        const hook = await renderHook(() => useDocumentShareController({ artifactId: 'profile-1', kind: 'approval-profile.v1',
            scope: { serverId: host.serverId, accountId: 'owner' }, reviewLinked: true }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
        const stays = { kind: 'team' as const, teamId: 'studio' };
        const removed = { kind: 'account' as const, accountId: 'ana' };
        for (const principal of [stays, removed]) await act(async () => hook.getCurrent().actions.addPrincipal(principal));
        await waitForHomeGovernance(() => expect(hook.getCurrent().linked?.audience).toEqual([stays, removed]));
        for (const [principal, left] of [[removed, [stays]], [stays, []]] as const) {
            await act(async () => hook.getCurrent().actions.requestRemove(principal));
            await act(async () => hook.getCurrent().actions.confirmRemove(principal));
            await waitForHomeGovernance(() => expect(hook.getCurrent().model.grants).toHaveLength(left.length));
            expect(hook.getCurrent().linked?.audience).toEqual(left);
        }
        await hook.unmount();
    });

    it('offers linked Workflows to nobody whose removal is still under way, and again if it fails', async ({ onTestFinished }) => {
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.grants = [];
        await activateWidgetHome();
        vi.useRealTimers();
        const hook = await renderHook(() => useDocumentShareController({ artifactId: 'profile-1', kind: 'approval-profile.v1',
            scope: { serverId: host.serverId, accountId: 'owner' }, reviewLinked: true }));
        await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
        const stays = { kind: 'team' as const, teamId: 'studio' };
        const leaving = { kind: 'account' as const, accountId: 'ana' };
        for (const principal of [stays, leaving]) await act(async () => hook.getCurrent().actions.addPrincipal(principal));
        await waitForHomeGovernance(() => expect(hook.getCurrent().linked?.audience).toEqual([stays, leaving]));
        const answer = createDeferred<void>();
        host.removeGate = answer.promise;
        onTestFinished(() => { host.removeGate = null; });
        await act(async () => hook.getCurrent().actions.requestRemove(leaving));
        await act(async () => { hook.getCurrent().actions.confirmRemove(leaving); });
        // The Home has not answered: the row is still there, being removed.
        expect(hook.getCurrent().model.grants.map(row => row.operation.kind)).toEqual(['idle', 'removing']);
        expect(hook.getCurrent().linked?.audience).toEqual([stays]);
        await act(async () => answer.reject(new TypeError('Failed to fetch')));
        await waitForHomeGovernance(() => expect(hook.getCurrent().model.grants[1]?.operation.kind).toBe('error'));
        expect(hook.getCurrent().linked?.audience).toEqual([stays, leaving]);
        await hook.unmount();
    });

    it('gives a linked Workflow to nobody who was removed while it is being shared', async () => {
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.grants = [];
        await activateWidgetHome();
        vi.useRealTimers();
        const { WorkflowAttachedTriggerV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
        host.attachedWorkflows = [WorkflowAttachedTriggerV1Schema.parse({
            automationId: 'linked-release', triggerId: 'release-check', workflowDefinitionId: LINKED_WORKFLOW_ID,
            workflowAccess: { ownerAccountId: 'owner', access: 'owner' }, relation: 'direct', enabled: true, revision: 1,
            summary: { kind: 'action', phase: 'before', actionIds: ['deployments.deploy'] },
            setUpBy: { accountId: 'owner', displayName: null },
        })];
        const screen = await renderScreen(<DocumentShareSheet artifactId="profile-1" kind="approval-profile.v1" />);
        const sheet = () => screen.findAllByType(ShareSheet)[0]!.props;
        await waitForHomeGovernance(() => expect(sheet().model.editable).toBe(true));
        const stays = { kind: 'team' as const, teamId: 'studio' };
        const removed = { kind: 'account' as const, accountId: 'ana' };
        for (const principal of [stays, removed]) await act(async () => sheet().actions.addPrincipal(principal));
        const share = `document-share-linked-workflow-share:${LINKED_WORKFLOW_ID}`;
        await waitForHomeGovernance(() => expect(sheet().model.grants).toHaveLength(2));
        await waitForHomeGovernance(() => expect(screen.findByTestId(share)).not.toBeNull());

        const linkedGrants = () => host.requests.filter(request => request.method === 'PUT' && request.body?.artifactId === LINKED_WORKFLOW_ID)
            .map(request => request.body?.principal);
        host.reviewedMissingAudience = [stays, removed];
        const first = createDeferred<void>();
        host.grantGate = first.promise;
        await screen.pressByTestIdAsync(share);
        await waitForHomeGovernance(() => expect(linkedGrants()).toEqual([stays]));
        await act(async () => sheet().actions.requestRemove(removed));
        await act(async () => sheet().actions.confirmRemove(removed));
        await waitForHomeGovernance(() => expect(sheet().model.grants).toHaveLength(1));
        host.reviewedMissingAudience = undefined;
        const reads = host.requests.length;
        host.grantGate = null;
        await act(async () => { first.resolve(); await first.promise; });
        // The share ends with its own fresh read of who has the Workflow.
        await waitForHomeGovernance(() => expect(host.requests.length).toBeGreaterThan(reads));
        await flushHookEffects();
        expect(linkedGrants()).toEqual([stays]);
        await screen.unmount();
    });

    it('offers the profile’s linked Workflows to its new recipients in the opened sheet, sharing one only when chosen', async () => {
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.grants = [];
        await activateWidgetHome();
        vi.useRealTimers();
        const { WorkflowAttachedTriggerV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        host.attachedWorkflows = [WorkflowAttachedTriggerV1Schema.parse({
            automationId: 'linked-release', triggerId: 'release-check', workflowDefinitionId: LINKED_WORKFLOW_ID,
            workflowAccess: { ownerAccountId: 'owner', access: 'owner' }, relation: 'direct', enabled: true, revision: 1,
            summary: { kind: 'action', phase: 'before', actionIds: ['deployments.deploy'] },
            setUpBy: { accountId: 'owner', displayName: null },
        })];
        const screen = await renderScreen(<DocumentShareSheet artifactId="profile-1" kind="approval-profile.v1" />);
        await waitForHomeGovernance(() => expect(host.automationQueries).toHaveLength(1));
        // Nobody new has the profile yet, so nothing is offered.
        expect(screen.findByTestId(`document-share-linked-workflow:${LINKED_WORKFLOW_ID}`)).toBeNull();

        const payments = { kind: 'team' as const, teamId: 'payments' };
        // Suggestions list once someone starts adding (real timers here: the Home's Workflow read is live).
        const search = screen.find(node => node.props?.testID === 'document-share-search' && typeof node.props.onFocus === 'function');
        await act(async () => { search.props.onFocus(); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-candidate-team:payments')).not.toBeNull());
        await screen.pressByTestIdAsync('document-share-candidate-team:payments');
        await waitForHomeGovernance(() => expect(screen.findByTestId(`document-share-linked-workflow:${LINKED_WORKFLOW_ID}`)).not.toBeNull());
        // Offering is not sharing: only the profile grant has been written.
        expect(host.requests.filter(request => request.method === 'PUT')).toEqual([
            { method: 'PUT', body: { artifactId: 'profile-1', principal: payments, accessLevel: 'view' } },
        ]);

        // The Workflow's own grant owner decides who is still missing; Share grants only them "Can use".
        host.reviewedMissingAudience = [payments];
        host.grantStatus = 503;
        host.grantFailureMethod = 'PUT';
        host.grantErrorBody = { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' };
        const share = `document-share-linked-workflow-share:${LINKED_WORKFLOW_ID}`;
        const failureDetails = `document-share-linked-workflow-failure-details:${LINKED_WORKFLOW_ID}`;
        await screen.pressByTestIdAsync(share);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('approvals.transientFailureTitle')));
        expect(screen.getTextContent()).not.toContain('home.database.transaction');
        await screen.pressByTestIdAsync(failureDetails);
        expect(screen.getTextContent()).toContain('home.database.transaction');

        host.grantStatus = 200;
        await screen.pressByTestIdAsync(share);
        await waitForHomeGovernance(() => expect(screen.findByTestId(share)).toBeNull());
        expect(screen.findByTestId(failureDetails)).toBeNull();
        expect(host.requests.filter(request => request.method === 'PUT')).toEqual([
            { method: 'PUT', body: { artifactId: 'profile-1', principal: payments, accessLevel: 'view' } },
            { method: 'PUT', body: { artifactId: LINKED_WORKFLOW_ID, principal: payments, accessLevel: 'view' } },
            { method: 'PUT', body: { artifactId: LINKED_WORKFLOW_ID, principal: payments, accessLevel: 'view' } },
        ]);

        // Not now withdraws the offer without touching any grant.
        await screen.pressByTestIdAsync('document-share-linked-workflows-dismiss');
        await waitForHomeGovernance(() => expect(screen.findByTestId(`document-share-linked-workflow:${LINKED_WORKFLOW_ID}`)).toBeNull());
        expect(host.requests.filter(request => request.method === 'PUT')).toHaveLength(3);
        await screen.unmount();
    });

    it('keeps linked Workflow paging reachable when the first page has no shareable choices', async () => {
        host.document = { header: { kind: 'approval-profile.v1', name: 'Release' },
            body: JSON.stringify({ kind: 'approval-profile.v1', profile: { name: 'Release' } }) };
        host.grants = [];
        await activateWidgetHome();
        vi.useRealTimers();
        const { WorkflowAttachedTriggerV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const row = (triggerId: string, author: string) => WorkflowAttachedTriggerV1Schema.parse({
            automationId: `linked-${triggerId}`, triggerId, workflowDefinitionId: LINKED_WORKFLOW_ID,
            workflowAccess: { ownerAccountId: 'owner', access: 'owner' }, relation: 'direct', enabled: true, revision: 1,
            summary: { kind: 'action', phase: 'before', actionIds: ['deployments.deploy'] },
            setUpBy: { accountId: author, displayName: null },
        });
        host.attachedWorkflowPages = [
            { attached: [row('another-person', 'another')], nextCursor: 'another-person', skippedNotSharedCount: 0 },
            { attached: [row('own', 'owner')], nextCursor: null, skippedNotSharedCount: 0 },
        ];
        const screen = await renderScreen(<DocumentShareSheet artifactId="profile-1" kind="approval-profile.v1" />);
        await waitForHomeGovernance(() => expect(host.automationQueries).toHaveLength(1));
        const search = screen.find(node => node.props?.testID === 'document-share-search' && typeof node.props.onFocus === 'function');
        await act(async () => { search.props.onFocus(); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-candidate-team:payments')).not.toBeNull());
        await screen.pressByTestIdAsync('document-share-candidate-team:payments');
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-linked-workflows-more')).not.toBeNull());
        expect(screen.findByTestId(`document-share-linked-workflow:${LINKED_WORKFLOW_ID}`)).toBeNull();
        // Filtering the loaded rows must not strand the canonical reader's next page or fetch it eagerly.
        expect(host.automationQueries).toHaveLength(1);
        await screen.pressByTestIdAsync('document-share-linked-workflows-more');
        await waitForHomeGovernance(() => expect(screen.findByTestId(`document-share-linked-workflow:${LINKED_WORKFLOW_ID}`)).not.toBeNull());
        expect(host.automationQueries).toEqual([
            expect.not.objectContaining({ cursor: expect.anything() }),
            expect.objectContaining({ cursor: 'another-person' }),
        ]);
        expect(screen.findByTestId('document-share-linked-workflows-more')).toBeNull();
        const payments = { kind: 'team' as const, teamId: 'payments' };
        host.reviewedMissingAudience = [payments];
        await screen.pressByTestIdAsync(`document-share-linked-workflow-share:${LINKED_WORKFLOW_ID}`);
        await waitForHomeGovernance(() => expect(host.requests.filter(request => request.method === 'PUT')).toEqual([
            { method: 'PUT', body: { artifactId: 'profile-1', principal: payments, accessLevel: 'view' } },
            { method: 'PUT', body: { artifactId: LINKED_WORKFLOW_ID, principal: payments, accessLevel: 'view' } },
        ]));
        await screen.unmount();
    });

    it.each(['owner', 'admin', 'edit', 'view'] as const)('reads attached dashboard grants through the sharing reader as %s, with no idle or unrelated reads', async access => {
        await activateWidgetHome();
        const dashboard = dashboardDocument();
        host.document = dashboard.document;
        host.access = access;
        const reference = { artifactId: dashboard.artifactId };
        const hook = await renderHook(() => useProjectDashboardDocument(reference, host.serverId, true));
        await settle();
        await vi.waitFor(() => expect(hook.getCurrent().loaded).toBe(true));
        expect(hook.getCurrent().document?.name).toBe('Dashboard');
        expect(hook.getCurrent().grants).toEqual([ana, studio]);
        expect(host.requests).toEqual([{ method: 'GET' }]);

        await act(async () => {
            publishHomeAccountChange(host.serverId, ['another-dashboard'], { changeKinds: ['artifact'] });
            await vi.advanceTimersByTimeAsync(60_000);
        });
        await hook.rerender();
        expect(host.requests).toEqual([{ method: 'GET' }]);

        host.grants = [studio];
        await act(async () => publishHomeAccountChange(host.serverId, [dashboard.artifactId], { changeKinds: ['artifact'] }));
        await settle();
        expect(hook.getCurrent().grants).toEqual([studio]);
        expect(host.requests).toEqual([{ method: 'GET' }, { method: 'GET' }]);

        host.access = null;
        await act(async () => publishHomeAccountChange(host.serverId, [dashboard.artifactId], { changeKinds: ['artifact'] }));
        await settle();
        expect(hook.getCurrent().document).toBeNull();
        expect(hook.getCurrent().grants).toBeNull();
        await hook.unmount();
    });

    it('does not read grants for an unrequested dashboard, and keeps a readable document when roster admission fails', async () => {
        await activateWidgetHome();
        const dashboard = dashboardDocument();
        host.document = dashboard.document;
        host.access = 'view';
        const reference = { artifactId: dashboard.artifactId };
        const hook = await renderHook(({ grants }) => useProjectDashboardDocument(reference, host.serverId, grants),
            { initialProps: { grants: false } });
        await settle();
        await vi.waitFor(() => expect(hook.getCurrent().loaded).toBe(true));
        expect(hook.getCurrent().document?.name).toBe('Dashboard');
        expect(host.requests).toEqual([]);
        host.grantStatus = 403;
        await hook.rerender({ grants: true });
        await settle();
        expect(hook.getCurrent().document?.name).toBe('Dashboard');
        expect(hook.getCurrent().grants).toBeNull();
        expect(host.requests).toEqual([{ method: 'GET' }]);
        await hook.unmount();
    });

    it('exposes the same admitted dashboard roster to an Agent through the existing grants Action', async () => {
        await activateWidgetHome();
        const dashboard = dashboardDocument();
        host.document = dashboard.document;
        const result = await createFrontDoorActionExecute()('artifact.access.grants.list', { artifactId: dashboard.artifactId },
            { surface: 'mcp', serverId: host.serverId, expectedAccountId: 'owner' });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.errorCode);
        expect(ArtifactAccessGrantsListResponseV1Schema.parse(result.result).grants).toEqual([ana, studio]);
        expect(host.requests).toEqual([{ method: 'GET' }]);
    });

    it('keeps people sharing available for a widget layout without offering or loading public links', async () => {
        const dashboard = dashboardDocument();
        host.document = dashboard.document;
        const screen = await renderScreen(<DocumentShareSheet artifactId={dashboard.artifactId} kind="widget-area-layout.v1"
            linkPath={`/artifacts/${dashboard.artifactId}`} />);
        await settle();
        await screen.pressByTestIdAsync('document-share-help');
        expect(screen.getTextContent()).toContain('People need access to this Project to open its Dashboard.');
        expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
        expect(renderedTestIds(screen, 'document-share-public-link')).toEqual([]);
        expect([...host.publicRequests, ...host.signedInRequests]).toEqual([]);
        expect(screen.findByTestId('document-share-copy-link')).toBeNull();
        await screen.pressByTestIdAsync('document-share-grant-team:studio');
        await screen.pressByTestIdAsync('document-share-remove:team:studio');
        await settle();
        expect(host.grants).toEqual([ana, studio]);
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([]);
        expect(screen.findByTestId('document-share-remove-confirm:team:studio')).not.toBeNull();
        // The confirmation says what the removal takes away, from the roster it holds (lab p-overview SHARED):
        // Ana's own grant may still cover Studio members, so it never claims everyone loses the dashboard.
        expect(screen.findAllHostsByTestId('document-share-remove-consequence:team:studio').map(node => node.props.children)).toEqual([
            t('shareSheet.removeLosesMembers', { name: 'Studio' }), t('shareSheet.removeKeepsOtherAccess'), t('shareSheet.removeKeepsTheirWork'),
        ]);
        await screen.pressByTestIdAsync('document-share-remove-cancel:team:studio');
        expect(screen.findByTestId('document-share-remove-confirm:team:studio')).toBeNull();
        expect(host.grants).toEqual([ana, studio]);
        await screen.pressByTestIdAsync('document-share-remove:team:studio');
        await screen.pressByTestIdAsync('document-share-remove-confirm:team:studio');
        await settle();
        expect(host.grants).toEqual([ana]);
        expect(host.documentUpdates).toEqual([]);
    });

    it('retains the dashboard roster and failed grant draft when a nested private choice refuses sharing', async () => {
        const dashboard = dashboardDocument({ connection: { kind: 'value', value: {
            nested: [{ service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId: 'private-choice' }],
        } } });
        host.document = dashboard.document;
        const hook = await renderHook(() => useDocumentShareController({ artifactId: dashboard.artifactId,
            kind: 'widget-area-layout.v1', scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        expect({ loading: hook.getCurrent().loading, issue: hook.getCurrent().issue }).toEqual({
            loading: false, issue: undefined,
        });
        expect(hook.getCurrent().privateChoices).toHaveLength(1);
        expect(hook.getCurrent().privateChoices[0]?.letViewersPick).toBeUndefined();
        await React.act(async () => { hook.getCurrent().actions.setAccessLevel({ kind: 'account', accountId: 'ana' }, 'view'); });
        await settle();
        expect(hook.getCurrent().model.grants.find(row => row.principal.key === 'account:ana')).toMatchObject({
            level: { value: 'edit' }, operation: { kind: 'error' },
        });
        expect(host.requests.every(request => request.method === 'GET')).toBe(true);
        expect(host.grants).toEqual([ana, studio]);
        await hook.unmount();
    });

    it('reviews grouped children and additive private group fields before sharing', async () => {
        const dashboard = dashboardDocument({ connection: { kind: 'value', value: {
            service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId: 'child-private',
        } } });
        const layout = WidgetAreaLayoutV1Schema.parse(JSON.parse(dashboard.document.body));
        host.document = { ...dashboard.document, body: JSON.stringify({ ...layout, items: [{
            kind: 'group', id: 'metrics', title: 'Metrics', width: 'full', children: layout.items,
            additive: { service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId: 'group-private' },
        }] }) };
        const hook = await renderHook(() => useDocumentShareController({ artifactId: dashboard.artifactId,
            kind: 'widget-area-layout.v1', scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        expect({ loading: hook.getCurrent().loading, issue: hook.getCurrent().issue }).toEqual({ loading: false, issue: undefined });
        expect(hook.getCurrent().privateChoices).toHaveLength(2);
        expect(hook.getCurrent().privateChoices.map(choice => choice.widget).sort()).toEqual(['Metric', 'Metrics']);
        expect(hook.getCurrent().privateChoices.filter(choice => choice.removeChoice)).toHaveLength(1);
        expect(host.documentUpdates).toEqual([]);
        await hook.unmount();
    });

    it('removes only the reviewed private choice through widget input admission before sharing', async () => {
        await activateWidgetHome('waived');
        const dashboard = dashboardDocument({
            connection: { kind: 'value', value: { nested: [{
                service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId: 'private-choice',
            }] } },
            label: { kind: 'value', value: 'Keep this' },
        });
        host.document = dashboard.document;
        const screen = await renderScreen(<DocumentShareSheet artifactId={dashboard.artifactId} kind="widget-area-layout.v1" />);
        await settle();
        const choices = renderedTestIds(screen, 'document-share-private-choice-');
        expect(choices).toHaveLength(1);
        await screen.pressByTestIdAsync(choices[0]!);
        expect(renderedTestIds(screen, 'document-share-private-viewer:')).toEqual([]);
        const remove = renderedTestIds(screen, 'document-share-private-remove:');
        expect(remove).toHaveLength(1);
        await screen.pressByTestIdAsync(remove[0]!);
        await waitForHomeGovernance(async () => {
            await settle();
            expect(renderedTestIds(screen, 'document-share-private-choice-')).toEqual([]);
        });
        expect([...host.approvalArtifacts.values()]).toEqual([]);
        expect(renderedTestIds(screen, 'document-share-private-choice-')).toEqual([]);
        expect(JSON.parse(host.document.body).items[0].instance.bindings).toEqual({ label: { kind: 'value', value: 'Keep this' } });
        expect(host.documentUpdates).toHaveLength(1);
        await screen.pressByTestIdAsync('document-share-level:account:ana');
        await screen.pressByTestIdAsync('document-share-level:account:ana:view');
        await settle();
        expect(host.grants.find(grant => grant.principal.kind === 'account' && grant.principal.accountId === 'ana')?.accessLevel).toBe('view');
        expect(host.grants.find(grant => grant.principal.kind === 'team' && grant.principal.teamId === 'studio')).toEqual(studio);
        await screen.unmount();
    });

    it('keeps the private choice unchanged when native Ask is rejected and removes it only after approval', async () => {
        host.settings.actionsSettingsV1 = { v: 1, actions: {
            'widgets.item.inputs.reset': { approvalRequiredSurfaces: ['ui'] },
        } };
        await activateWidgetHome();
        const dashboard = dashboardDocument({ connection: { kind: 'value', value: {
            service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId: 'private-choice',
        } } });
        host.document = dashboard.document;
        const hook = await renderHook(() => useDocumentShareController({ artifactId: dashboard.artifactId,
            kind: 'widget-area-layout.v1', scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        await React.act(async () => { hook.getCurrent().privateChoices[0]?.removeChoice?.(); });
        await settle();
        expect(hook.getCurrent().privateChoices).toHaveLength(1);
        expect(host.documentUpdates).toEqual([]);
        expect(host.document).toEqual(dashboard.document);
        expect(host.approvalArtifacts.size).toBe(0);
        await answerNativeReview('reject');
        expect(hook.getCurrent().privateChoices).toHaveLength(1);
        expect(host.documentUpdates).toEqual([]);
        expect(host.document).toEqual(dashboard.document);
        await React.act(async () => { hook.getCurrent().privateChoices[0]?.removeChoice?.(); });
        await answerNativeReview();
        await waitForHomeGovernance(() => expect(hook.getCurrent().privateChoices).toHaveLength(0));
        expect(host.documentUpdates).toHaveLength(1);
        expect(host.approvalArtifacts.size).toBe(0);
        await hook.unmount();
    });

    it('keeps a changed private choice instead of removing it through a stale review action', async () => {
        const selection = (accountId: string): WidgetInputBindingsV1 => ({ connection: { kind: 'value', value: {
            service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId,
        } } });
        const dashboard = dashboardDocument(selection('first-choice'));
        host.document = dashboard.document;
        const hook = await renderHook(() => useDocumentShareController({ artifactId: dashboard.artifactId,
            kind: 'widget-area-layout.v1', scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        const remove = hook.getCurrent().privateChoices[0]?.removeChoice;
        expect(remove).toEqual(expect.any(Function));
        host.document = dashboardDocument(selection('new-choice')).document;
        await React.act(async () => { remove?.(); });
        await settle();
        expect(host.documentUpdates).toEqual([]);
        expect(JSON.parse(host.document.body).items[0].instance.bindings).toEqual(selection('new-choice'));
        expect(hook.getCurrent().privateChoices[0]?.issue).toMatchObject({ code: 'widget_instance_changed' });
        await hook.unmount();
    });

    it('lets viewers pick only a current declared Resource purpose without sharing the author account', async () => {
        const surface = { pluginId: 'com.acme.cloud', localId: 'metric' };
        const consumer = { pluginId: surface.pluginId, localId: 'metrics' };
        const service = { pluginId: surface.pluginId, localId: 'cloud' };
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'metric', name: 'Metric',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, body: { kind: 'installed', surface },
            inputs: { fields: [{ path: 'connection', title: 'Cloud account', widget: 'select', connectedAccountOptions: true },
                { path: 'label', title: 'Label', widget: 'text' }] },
            inputSchema: { type: 'object', properties: { connection: { type: 'object', required: ['service', 'accountId'],
                properties: { service: { type: 'object', properties: { pluginId: { type: 'string' }, localId: { type: 'string' } },
                    required: ['pluginId', 'localId'], additionalProperties: false }, accountId: { type: 'string' } }, additionalProperties: false },
                    label: { type: 'string' } }, additionalProperties: false },
            connectedAccountPurposeBindings: [{ path: 'connection', purpose: 'read', consumer }], provenance: { source: { kind: 'authored' } },
        });
        const dashboard = dashboardDocument({ connection: { kind: 'value', value: { service, accountId: 'private-choice' } },
            label: { kind: 'value', value: 'Keep this' } }, definition);
        host.document = dashboard.document;
        host.grants = [];
        const entry = { ...widgetProjectionEntry({ ...surface, target: 'app', inputs: definition.inputs,
            inputSchema: definition.inputSchema, resources: [consumer], occurrenceId: 'current' }),
            connectedAccountPurposeBindings: definition.connectedAccountPurposeBindings };
        const projection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [surface.pluginId]: { ...widgetInstalledPackage(surface.pluginId, 'Cloud'), occurrenceId: 'current',
                source: { kind: 'local', locator: `/plugins/${surface.pluginId}` } } },
            familiesById: { pluginUi: { family: 'pluginUi', entriesById: { metric: entry } } },
            resourcesById: { [buildQualifiedPluginContributionKey(consumer)]: { id: consumer.localId, pluginId: consumer.pluginId, resourceKind: 'config', scope: 'global',
                connectedAccountPurposes: [{ purpose: 'read', serviceRefs: [service] }] } },
        }));
        const storage = getStorage();
        // Declaration metadata is active-Account owned, unlike captured-Home grant reads.
        await activateWidgetHome('waived');
        storage.setState({ profile: AccountProfileSchema.parse({ id: 'owner' }),
            profileScope: { serverId: host.serverId, accountId: 'owner' }, settingsScope: { serverId: host.serverId, accountId: 'owner' } });
        // Purpose selection is an authenticated Account row, not a Settings field.
        const { readConnectedAccountCatalog } = await import('@/sync/api/account/apiConnectedAccountCatalog');
        const purposeScope = { serverId: host.serverId, accountId: 'owner' };
        const purposeCatalog = await readConnectedAccountCatalog(purposeScope, 'purposes');
        expect(purposeCatalog).toMatchObject({ status: 'ready', record: { key: 'purposes', value: { v: 1, bindings: [] } } });
        const hook = await renderHook(() => useDocumentShareController({ artifactId: dashboard.artifactId,
            kind: 'widget-area-layout.v1', scope: { serverId: host.serverId, accountId: 'owner' } }), {
            wrapper: ({ children }) => <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection,
                pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: null, serverId: host.serverId,
                platform: 'web', accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {}, reloadConnectedAccountProjection() {} }}>
                {children}
            </AppShellPluginUiProjectionValueProvider>,
        });
        await settle();
        expect(hook.getCurrent().privateChoices[0]?.letViewersPick).toEqual(expect.any(Function));
        await React.act(async () => { hook.getCurrent().privateChoices[0]?.letViewersPick?.(); });
        await waitForHomeGovernance(async () => {
            await settle();
            expect(hook.getCurrent().privateChoices).toEqual([]);
        });
        expect(hook.getCurrent().privateChoices).toEqual([]);
        expect(JSON.parse(host.document.body).items[0].instance.bindings).toEqual({ connection: { kind: 'viewer', purpose: 'read' },
            label: { kind: 'value', value: 'Keep this' } });
        expect(host.documentUpdates).toHaveLength(1);
        expect(await readConnectedAccountCatalog(purposeScope, 'purposes')).toEqual(purposeCatalog);
        await React.act(async () => { hook.getCurrent().actions.addPrincipal({ kind: 'account', accountId: 'ana' }); });
        await settle();
        expect(host.grants).toHaveLength(1);
        expect(host.grants[0]?.principal).toEqual({ kind: 'account', accountId: 'ana' });
        await hook.unmount();
    });

    it('never changes a dashboard when a reader invokes a private-choice repair', async () => {
        const dashboard = dashboardDocument({ connection: { kind: 'value', value: {
            service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId: 'private-choice',
        } } });
        host.document = dashboard.document;
        host.access = 'view';
        const hook = await renderHook(() => useDocumentShareController({ artifactId: dashboard.artifactId,
            kind: 'widget-area-layout.v1', scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        expect(hook.getCurrent().model.editable).toBe(false);
        expect(hook.getCurrent().privateChoices).toHaveLength(1);
        await React.act(async () => { hook.getCurrent().privateChoices[0]?.removeChoice?.(); });
        await settle();
        expect(host.documentUpdates).toEqual([]);
        expect(host.document).toEqual(dashboard.document);
        await hook.unmount();
    });

    it.each(['work-board.v1', 'prompt_doc.v2'])('refuses malformed opened %s content through the Action owner', async kind => {
        host.document = { header: { v: 1, kind, title: 'Unreadable document' }, body: '{' };
        const hook = await renderHook(() => useDocumentShareController({ artifactId: 'invalid-document',
            scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        // Retained grants remain inspectable/revocable; only new sharing requires content admission.
        expect(hook.getCurrent().grants).toHaveLength(2);
        await React.act(async () => { hook.getCurrent().actions.setAccessLevel({ kind: 'account', accountId: 'ana' }, 'view'); });
        await settle();
        const anaRow = hook.getCurrent().model.grants.find(row => row.principal.ref.kind === 'account'
            && row.principal.ref.accountId === 'ana');
        expect(anaRow?.operation).toMatchObject({ kind: 'error' });
        expect(anaRow?.level).toMatchObject({ value: 'edit' });
        expect(host.requests.every(request => request.method === 'GET')).toBe(true);
        expect(host.documentUpdates).toEqual([]);
        await hook.unmount();
    });

    it.each([
        { kind: 'bot_template.v1', kindLabel: 'Owner-defined template', expected: 'Owner-defined template' },
        { kind: null, expected: 'Document' },
        { kind: 'prompt_doc.v2', expected: 'Prompt' },
        { kind: 'workflow-definition.v1', expected: 'Workflow' },
    ])('uses the item owner label when opening $kind sharing', ({ kind, expected, ...identity }) => {
        showDocumentShareSheet({ artifactId: 'item', kind, name: 'Item', subtitle: 'v1.2', ...identity });
        const chrome = vi.mocked(renderedModalHost.show).mock.calls.at(-1)?.[0].chrome;
        expect(chrome?.kind === 'card' ? chrome.subtitle : undefined).toBe(`${expected} · v1.2`);
    });

    it('freezes the saved Workflow into Store review when Community Index is enabled, and offers a catalog file without one', async () => {
        vi.useRealTimers();
        const memberId = 'c0c74514-493d-43e9-9b9d-9f247468a2cb';
        host.approvalArtifacts.set(memberId, {
            ...storedArtifact(memberId, {
                header: { ...WORKFLOW_DOCUMENT.header, definitionId: memberId, metadata: { title: 'Linked steps' } },
                body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1, defaults: {},
                    blocks: [{ kind: 'step', id: 'linked', document: { text: 'Write linked steps', references: [], attachments: [] } }] } }),
            }),
            access: 'owner',
        });
        host.document = { header: { ...WORKFLOW_DOCUMENT.header, definitionId: LINKED_WORKFLOW_ID }, body: JSON.stringify({
            kind: 'workflow-definition.v1', definition: { version: 1, defaults: { roleId: 'publisher-role' },
                blocks: [{ kind: 'step', id: 'summarize', document: { text: 'Write a summary', references: [], attachments: [] } },
                    { kind: 'workflow', id: 'linked', workflowRef: memberId }] },
        }) };
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'workflows', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
        const screen = await renderScreen(<DocumentShareSheet artifactId={LINKED_WORKFLOW_ID} kind="workflow-definition.v1" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
        await screen.pressByTestIdAsync('document-share-publish-to-store');
        await waitForHomeGovernance(() => {
            expect(modal.alert.mock.lastCall).toBeUndefined();
            expect(vi.mocked(renderedModalHost.show).mock.lastCall?.[0].props).toMatchObject({
                scope: { serverId: host.serverId, accountId: 'owner' },
                publication: { registryKind: 'workflow', payload: { format: 'store-workflow.v1',
                    definition: { defaults: {}, blocks: [{ document: { text: 'Write a summary' } }, { kind: 'workflow' }] },
                    members: [{ title: 'Linked steps', definition: { blocks: [{ document: { text: 'Write linked steps' } }] } }] } },
            });
        });
        const published = JSON.stringify(vi.mocked(renderedModalHost.show).mock.lastCall?.[0].props);
        expect(published).not.toContain('publisher-role');
        expect(published).not.toContain(memberId);
        const disabled = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(disabled, 'communityIndex', false)).toBe(true);
        await React.act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features: disabled } }));
        // Without an Index there is nowhere to publish; the same review saves a catalog file instead.
        const catalogFile = t('capabilities.store.community.publish.destinationFile');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(catalogFile));
        await React.act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
        // Prompts are Store-publishable since 20c5107235b; a memory document is not.
        await screen.update(<DocumentShareSheet artifactId={LINKED_WORKFLOW_ID} kind={MEMORY_DOC_ARTIFACT_KIND_V1} />);
        await flushHookEffects();
        expect(screen.findByTestId('document-share-publish-to-store')).toBeNull();
    });

    it.each([
        ['stops saying what it offers', 'features'],
        ['answers the document with 503', 'busy'],
        ['cannot be reached for the document', 'unreached'],
    ] as const)('says the Home did not answer when it %s while a Workflow is prepared for the Store, and Retry opens the review', async (_name, outage) => {
        vi.useRealTimers();
        host.document = { header: { ...WORKFLOW_DOCUMENT.header, definitionId: LINKED_WORKFLOW_ID }, body: JSON.stringify({
            kind: 'workflow-definition.v1', definition: { version: 1, defaults: {},
                blocks: [{ kind: 'step', id: 'summarize', document: { text: 'Write a summary', references: [], attachments: [] } }] },
        }) };
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'workflows', true)).toBe(true);
        const ready = { serverId: host.serverId, snapshot: { status: 'ready', features } } as const;
        primeServerFeaturesSnapshot(ready);
        const screen = await renderScreen(<DocumentShareSheet artifactId={LINKED_WORKFLOW_ID} kind="workflow-definition.v1" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
        host.repositoryStoreRoute = request => {
            if (request.path !== `/v1/artifacts/${LINKED_WORKFLOW_ID}`) return undefined;
            if (outage === 'busy') return Response.json({ error: 'unavailable' }, { status: 503 });
            if (outage === 'unreached') throw new TypeError('Failed to fetch');
            primeServerFeaturesSnapshot({
                serverId: host.serverId, snapshot: { status: 'error', reason: 'response_status', httpStatus: 503 } });
            return undefined;
        };
        onTestFinished(() => { host.repositoryStoreRoute = null; });
        modal.alert.mockClear();
        showModal.mockClear();
        await screen.pressByTestIdAsync('document-share-publish-to-store');
        await waitForHomeGovernance(() => expect(modal.alert.mock.lastCall).toBeDefined());
        expect(modal.alert.mock.lastCall?.[1]).toBe(t('workflows.readState.storageBody'));
        host.repositoryStoreRoute = null;
        await act(async () => primeServerFeaturesSnapshot(ready));
        const retry = (modal.alert.mock.lastCall?.[2] as { text: string; onPress?: () => void }[] | undefined)
            ?.find(button => button.text === t('common.retry'));
        await act(async () => { retry?.onPress?.(); });
        await waitForHomeGovernance(() => expect(showModal.mock.lastCall?.[0].props)
            .toMatchObject({ publication: { registryKind: 'workflow' } }));
        await screen.unmount();
    });

    it('reattaches a Workflow listing after Share closes before saving the source link', async () => {
        vi.useRealTimers();
        host.document = { ...WORKFLOW_DOCUMENT, header: { ...WORKFLOW_DOCUMENT.header, definitionId: LINKED_WORKFLOW_ID } };
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'workflows', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
        const posts: string[] = [];
        const slug = 'store-assigned-workflow';
        host.repositoryStoreRoute = request => {
            if (request.path === '/v1/community-index/publisher-preview') {
                const requestedSlug = request.url.searchParams.get('slug');
                if (!requestedSlug) return Response.json({ publicByline: 'Public Author' });
                expect(requestedSlug).toBe(slug);
                return Response.json({ listing: { title: 'Release review', summary: '', license: 'CC0',
                    publisherByline: 'Public Author', status: 'live', expectedWorkflowVersion: '1' } });
            }
            if (request.method !== 'POST' || !request.path.startsWith('/v1/community-index/listings')) return undefined;
            posts.push(request.path);
            const version = posts.length === 1 ? '1' : '2';
            return Response.json({ slug, version, ...(version === '2' ? { status: 'live' } : {}) }, { status: 201 });
        };
        onTestFinished(() => { host.repositoryStoreRoute = null; });
        const open = () => renderScreen(<ModalProvider>
            <DocumentShareSheet artifactId={LINKED_WORKFLOW_ID} kind="workflow-definition.v1" />
        </ModalProvider>);
        let screen = await open();
        const openPublication = async () => {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            await screen.pressByTestIdAsync('document-share-publish-to-store');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
        };
        try {
            await openPublication();
            host.documentUpdateError = 'forbidden';
            await screen.pressByTestIdAsync('store.publish.primary');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.sourceLink.failed')).not.toBeNull());
            expect(host.documentUpdates).toHaveLength(1);
            await screen.pressByTestIdAsync('store.publish.done');
            await screen.unmount();

            host.documentUpdateError = null;
            screen = await open();
            await openPublication();
            expect(host.document.header.metadata).toMatchObject({ publishedAs: { listingId: slug } });
            expect(host.documentUpdates).toHaveLength(2);
            expect(posts).toEqual(['/v1/community-index/listings']);
            await screen.pressByTestIdAsync('store.publish.primary');
            await waitForHomeGovernance(() => expect(posts).toEqual([
                '/v1/community-index/listings', `/v1/community-index/listings/${slug}/versions`,
            ]));
        } finally {
            await screen.unmount();
        }
    });

    it('republishes a checkout Design to its original listing when two listings have the same title', async () => {
        stubBrowserEventWindowForTests('https://document-share-focused.test');
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const { DESIGN_ACTION_IDS } = await import('@happier-dev/plugins-design');
        const services = await import('@/components/plugins/surfaces/pluginSurfaceAccountActionServices');
        const createServices = services.createPluginSurfaceAccountActionServices;
        const ref = { kind: 'repo', machineId: 'desktop', workspaceId: 'pricing', path: '.happier/designs/pricing/work.json' } as const;
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const work = { v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] };
        let basis = { files: {}, manifestHash: 'a'.repeat(64) };
        let breakpoints: number[] = [720];
        // Leave the real Account Action and sheet in place. Only the checkout Machine is remote here.
        const daemon = vi.spyOn(services, 'createPluginSurfaceAccountActionServices').mockImplementation(input => createServices({
            ...input,
            async execute(action, value, options) {
                if (typeof action === 'string' || action.localId !== DESIGN_ACTION_IDS.repoRead) return input.execute(action, value, options);
                expect(options.machineId).toBe(ref.machineId);
                expect(value).toMatchObject({ ref, repoSaveBasis: basis });
                return { ref, title: 'Checkout pricing', work: { ...work, breakpoints }, diagnostics: [], repoSaveBasis: basis };
            },
        }));
        const posts: { path: string; body: unknown }[] = [];
        const createdSlug = 'pricing-for-retail';
        const otherSlug = 'checkout-pricing';
        const listing = (slug: string) => ({
            id: `row-${slug}`, slug, kind: 'designTemplate', title: 'Public Launch', summary: '',
            markdownDescription: '', galleryKeys: [], tags: [], status: 'live', restrictionReason: null,
            cover: null, category: null, license: 'CC0', publisherByline: 'Public Designer',
            versions: [{ version: '1', createdAt: 1, changelog: null }], reportCount: 0,
        });
        let accountKv: { revision: number; content: NonNullable<PluginAccountStorageMutationRequestV1['content']> } | undefined;
        let receiptWrites = 0;
        host.repositoryStoreRoute = request => {
            if (request.path === '/v1/account/plugin-storage/happier.design') {
                if (request.method === 'GET') return Response.json(accountKv ? { status: 'present', ...accountKv } : { status: 'absent' });
                if (request.method === 'POST') {
                    const { expectedRevision, content } = PluginAccountStorageMutationRequestV1Schema.parse(request.body);
                    const revision = accountKv?.revision ?? 'absent';
                    if (expectedRevision !== revision) return Response.json({ status: 'conflict', revision });
                    if (!content) throw new Error('Expected the publication receipt');
                    if (++receiptWrites === 1) return Response.json({ error: 'unavailable' }, { status: 503 });
                    accountKv = { revision: (accountKv?.revision ?? 0) + 1, content };
                    return Response.json({ status: 'updated', revision: accountKv.revision });
                }
                return undefined;
            }
            if (request.path === '/v1/community-index/mine') {
                return Response.json({ listings: posts.length ? [listing(otherSlug), listing(createdSlug)] : [] });
            }
            if (request.path === '/v1/community-index/publisher-preview') {
                const slug = request.url.searchParams.get('slug');
                return posts.length && (slug === createdSlug || slug === otherSlug)
                    ? Response.json({ listing: { title: 'Public Launch', summary: '', license: 'CC0',
                        publisherByline: 'Public Designer', status: 'live', expectedWorkflowVersion: '1' } })
                    : Response.json({ publicByline: 'Public Designer' });
            }
            if (request.method !== 'POST' || !request.path.startsWith('/v1/community-index/listings')) return undefined;
            posts.push({ path: request.path, body: request.body });
            if (request.path === '/v1/community-index/listings') {
                return Response.json({ slug: createdSlug, version: '1' }, { status: 201 });
            }
            const slug = request.path.split('/')[4];
            return Response.json({ slug, version: '2', status: 'live' }, { status: 201 });
        };
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', false)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
        await activateWidgetHome();
        vi.useRealTimers();
        const disposeDesign = await installDesignForShare();
        const open = () => renderScreen(<ModalProvider>
            <DocumentShareSheet scope={scope} repo={{ kind: 'design_repo_work', presentation: 'share', name: 'Checkout pricing', ref, repoSaveBasis: basis }} />
        </ModalProvider>);
        let screen = await open();
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            await screen.pressByTestIdAsync('document-share-publish-to-store');
            await waitForHomeGovernance(() => expect(
                screen.findByTestId('store.publish.cancel') ?? modal.alert.mock.lastCall,
            ).toBeDefined());
            expect(modal.alert.mock.lastCall?.[1]).toBeUndefined();
            expect(screen.findByTestId('store.publish.title')).not.toBeNull();
            await act(async () => screen.changeTextByTestId('store.publish.title', 'Pricing for retail'));
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('store.publish.primary');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.done')).not.toBeNull());
            expect(posts).toMatchObject([{ path: '/v1/community-index/listings', body: { slug: createdSlug } }]);
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.sourceLink.failed')).not.toBeNull());
            await screen.pressByTestIdAsync('store.publish.done');
            await screen.unmount();

            basis = { files: {}, manifestHash: 'b'.repeat(64) };
            breakpoints = [360];
            screen = await open();
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            await screen.pressByTestIdAsync('document-share-publish-to-store');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
            expect(receiptWrites).toBe(2);
            expect(accountKv).toBeDefined();
            expect(posts).toHaveLength(1);
            await screen.pressByTestIdAsync('store.publish.primary');
            await waitForHomeGovernance(() => expect(posts).toHaveLength(2));
            expect(posts[1]?.path).toBe(`/v1/community-index/listings/${createdSlug}/versions`);
        } finally {
            await screen.unmount();
            await disposeDesign();
            daemon.mockRestore();
            host.repositoryStoreRoute = null;
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    });

    it('reopens Share after a failed Store source link and publishes edited Design Work to its original listing', async () => {
        stubBrowserEventWindowForTests('https://document-share-focused.test');
        onTestFinished(() => { vi.unstubAllGlobals(); });
        vi.useRealTimers();
        host.previewAssociationReads = 0;
        host.previewAssociationWrites = [];
        host.designStorePosts = [];
        host.documentVersion = 7;
        host.documentBodyVersion = 4;
        const work = { v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {},
            viewports: [], themeModes: [], assets: [] };
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: JSON.stringify(work) };
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', false)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
        await activateWidgetHome();
        const disposeDesign = await installDesignForShare();
        const closeShare = vi.fn();
        const open = () => renderScreen(<ModalProvider>
            <DocumentShareSheet artifactId="wf-1" kind="design_work.v1" onRequestClose={closeShare} />
        </ModalProvider>);
        let screen = await open();
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('shareSheet.documents.notes.builtPictures'));
            await screen.pressByTestIdAsync('document-share-publish-to-store');
            await waitForHomeGovernance(() => expect(
                screen.findByTestId('store.publish.cancel') ?? modal.alert.mock.lastCall ?? host.previewAssociationWrites[0],
            ).toBeDefined());
            expect(host.previewAssociationWrites).toEqual([]);
            expect(modal.alert.mock.lastCall?.[1]).toBeUndefined();
            expect(screen.findByTestId('actions.confirmation-review.decision-approve')).toBeNull();
            expect(screen.findByTestId('store.publish.cancel')).not.toBeNull();
            expect(vi.mocked(renderedModalHost.show).mock.lastCall?.[0].props).toMatchObject({
                publication: { registryKind: 'designTemplate', payload: { kind: 'designTemplate', version: '4' } },
            });
            await screen.pressByTestIdAsync('store.publish.cancel');
            expect(screen.findByTestId('store.publish.cancel')).toBeNull();
            expect(host.artifactRequests.filter(({ path, method }) => method === 'POST' && path !== '/v1/artifacts/read')).toEqual([]);
            expect(host.publicRequests.filter(({ method }) => method !== 'GET')).toEqual([]);
            expect(host.designStorePosts).toEqual([]);

            const publish = async () => {
                await screen.pressByTestIdAsync('document-share-publish-to-store');
                await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
                const review = vi.mocked(renderedModalHost.show).mock.lastCall?.[0].props as {
                    publication: { payload: { version: string; contentBase64: string } };
                };
                await screen.pressByTestIdAsync('store.publish.primary');
                await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.done')
                    ?? screen.findByTestId('store.publish.failure')).not.toBeNull());
                expect(screen.findByTestId('store.publish.failure')?.props.children).toBeUndefined();
                return review.publication.payload;
            };
            host.documentUpdateError = 'forbidden';
            const first = await publish();
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.sourceLink.failed')).not.toBeNull());
            expect(host.document.header.publishedAs).toBeUndefined();
            await screen.pressByTestIdAsync('store.publish.done');
            await screen.unmount();

            host.documentUpdateError = null;
            host.document = { ...host.document, body: JSON.stringify({ ...work, breakpoints: [360] }) };
            host.documentVersion += 1;
            host.documentBodyVersion = 5;
            screen = await open();
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            await screen.pressByTestIdAsync('document-share-publish-to-store');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
            expect(host.document.header.publishedAs).toMatchObject({ listingId: 'garden' });
            expect(host.designStorePosts).toHaveLength(1);
            await screen.pressByTestIdAsync('store.publish.cancel');
            const latest = await publish();
            expect(first.version).toBe('4');
            expect(latest.version).toBe('5');
            expect(latest.contentBase64).not.toBe(first.contentBase64);
            expect(host.designStorePosts).toMatchObject([
                { path: '/v1/community-index/listings', body: { slug: 'garden', version: first.version, payload: first } },
                { path: '/v1/community-index/listings/garden/versions', body: { version: latest.version, payload: latest } },
            ]);
            expect(host.previewAssociationWrites).toEqual([]);
            expect(host.artifactRequests.filter(({ path, method }) => method === 'POST' && path !== '/v1/artifacts/read'))
                .toEqual(Array(2).fill({ home: 'home', path: '/v1/artifacts/wf-1', method: 'POST', accountId: 'owner' }));
            expect(host.publicRequests.filter(({ method }) => method !== 'GET')).toEqual([]);
            expect(closeShare).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('store.publish.mine');
            expect(screen.findByTestId('store.publish.mine')).toBeNull();
            expect(closeShare).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
            await disposeDesign();
            host.previewAssociationReads = null;
            host.designStorePosts = null;
        }
    });

    it.each([
        { kind: 'design_system.v1', registryKind: 'designSystem',
            body: { v: 1, kind: 'design_system.v1', designMarkdown: '', tokenModes: [], provenance: [], specimens: [], assets: [] } },
        { kind: 'design_preview.v1', registryKind: 'designTemplate',
            body: { v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] } },
    ])('reviews a stored $kind from Share and cancels without writing', async ({ kind, registryKind, body }) => {
        stubBrowserEventWindowForTests('https://document-share-focused.test');
        onTestFinished(() => { vi.unstubAllGlobals(); });
        vi.useRealTimers();
        host.documentVersion = 3;
        host.document = { header: { kind, title: 'Garden' }, body: JSON.stringify(body) };
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', false)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
        const screen = await renderScreen(<ModalProvider><DocumentShareSheet artifactId="wf-1" kind={kind} /></ModalProvider>);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            await screen.pressByTestIdAsync('document-share-publish-to-store');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.publish.cancel')).not.toBeNull());
            expect(vi.mocked(renderedModalHost.show).mock.lastCall?.[0].props).toMatchObject({
                publication: { registryKind, payload: { kind: registryKind, version: '3' } },
            });
            await screen.pressByTestIdAsync('store.publish.cancel');
            expect(host.artifactRequests.filter(({ path, method }) => method === 'POST' && path !== '/v1/artifacts/read')).toEqual([]);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['account', 'checkout'] as const)('offers Store publication for a %s Design with guest links disabled', async source => {
        vi.useRealTimers();
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', false)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features } });
        const screen = await renderScreen(source === 'account'
            ? <DocumentShareSheet artifactId="wf-1" kind="design_work.v1" scope={scope} />
            : <DocumentShareSheet scope={scope} repo={{ kind: 'design_repo_work', presentation: 'share', name: 'Checkout pricing',
                ref: { kind: 'repo', workspaceId: 'pricing', machineId: 'desktop', path: '.happier/designs/pricing/work.json' },
                repoSaveBasis: { files: {}, manifestHash: 'a'.repeat(64) } }} />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            expect(screen.findByTestId('document-share-public-link-controls')).toBeNull();
            expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([]);
        } finally {
            await screen.unmount();
        }
    });

    it('stages a signed-in template link until the reviewed Share is submitted', async () => {
        const submit = vi.fn(async () => {});
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="bot_template.v1"
            reviewedSelection={{ onSubmit: submit }} />);
        await settle();
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([]);
        expect([...host.publicRequests, ...host.signedInRequests].filter(request => request.method !== 'GET')).toEqual([]);
        await screen.pressByTestIdAsync('document-share-public-link');
        const toggle = screen.find(node => node.props.testID === 'document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
        await act(async () => { toggle.props.onValueChange(true); });
        expect(submit).not.toHaveBeenCalled();
        expect([...host.publicRequests, ...host.signedInRequests].filter(request => request.method !== 'GET')).toEqual([]);
        await screen.pressByTestIdAsync('document-share-submit');
        expect(submit).toHaveBeenCalledWith({ recipients: [], signedInLink: true });
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([]);
        expect([...host.publicRequests, ...host.signedInRequests].filter(request => request.method !== 'GET')).toEqual([]);
    });

    it('shows the signed-in link an owner already has while reviewing a new version', async () => {
        host.signedInShare = {
            id: 'existing-link', subject: { kind: 'artifact', id: 'wf-1' }, audience: 'signed_in',
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1',
        };
        const submit = vi.fn(async () => {});
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="bot_template.v1"
            reviewedSelection={{ onSubmit: submit }} />);
        try {
            await settle();
            expect(screen.findByTestId('document-share-public-link')?.props.accessibilityLabel)
                .toBe(`${t('botTemplates.signedInLink')}, ${t('common.on')}`);
            await screen.pressByTestIdAsync('document-share-public-link');
            const toggle = screen.find(node => node.props.testID === 'document-share-signed-in-link'
                && typeof node.props.onValueChange === 'function');
            expect(toggle.props).toMatchObject({ value: true, disabled: true });
            await screen.pressByTestIdAsync('document-share-submit');
            expect(submit).toHaveBeenCalledWith({ recipients: [], signedInLink: false });
            expect(host.signedInShare.id).toBe('existing-link');
            expect(host.signedInRequests.every(request => request.method === 'GET')).toBe(true);
        } finally {
            await screen.unmount();
        }
    });

    it('says in the sheet why a level is held while a template version is shared', async () => {
        host.grants = [ana];
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="bot_template.v1"
            reviewedSelection={{ onSubmit: vi.fn(async () => {}) }} />);
        await settle();
        expect(screen.getTextContent()).not.toContain(t('botTemplates.levelHeldWhileSharing'));
        await screen.pressByTestIdAsync('document-share-level:account:ana');
        await settle();
        expect(modal.alert).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain(t('botTemplates.levelHeldWhileSharing'));
        await screen.unmount();
    });

    it('tells an admin who does not own the template that only its owner shares it, without naming anybody', async () => {
        host.access = 'admin';
        host.ownerAccountId = 'author';
        // The Home gives anyone but the owner their own grant only.
        host.grants = [{ ...ana, principal: { kind: 'account', accountId: 'owner' }, accessLevel: 'admin' }];
        const submit = vi.fn(async () => {});
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="bot_template.v1"
            reviewedSelection={{ onSubmit: submit }} />);
        await settle();
        expect(screen.getTextContent()).toContain(t('shareSheet.documents.errors.ownerOnly'));
        expect(renderedTestIds(screen, 'document-share-grant-')).toEqual([]);
        expect(screen.getTextContent()).not.toContain(t('shareSheet.owner'));
        await screen.pressByTestIdAsync('document-share-submit');
        expect(submit).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('manages a released template link through signed-in create and revoke without anonymous options', async () => {
        const release = { v: 1 as const, state: 'released' as const, release: { v: 1 as const, version: '1.0.0', releasedAtMs: 1,
            changelog: '', content: { v: 1 as const, identity: { name: 'Garden', description: 'Garden advice' },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Grow herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } } } };
        host.document = { header: projectBotTemplateArtifactHeaderV1(release), body: JSON.stringify(release) };
        host.signedInListError = 'artifact_access_forbidden';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="bot_template.v1" />);
        await settle();
        // A template has no guest link: its signed-in link sits with the people, and there is no Link tab.
        expect(screen.findByTestId('document-share-public-link')).toBeNull();
        await openLinkFailureDetails(screen);
        expect(screen.getTextContent().includes(`${t('browserDiagnostics.host.devtools.fields.requestId')}: `)).toBe(true);
        host.signedInListError = null;
        const retry = screen.find(node => node.props.accessibilityLabel === t('common.retry') && typeof node.props.onPress === 'function');
        await act(async () => { retry.props.onPress(); });
        await settle();
        const toggle = () => screen.find(node => node.props.testID === 'document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
        await act(async () => { await toggle().props.onValueChange(true); });
        await settle();
        const creates = host.signedInRequests.filter(request => request.method === 'POST');
        expect(creates).toHaveLength(1);
        expect(creates[0]?.body).toEqual({ artifactId: 'wf-1', lookupId: expect.any(String) });
        expect(screen.findHostByTestId('document-share-signed-in-link-url')?.props.value).toContain('/share/artifact/');
        host.signedInDeleteError = 'artifact_access_forbidden';
        await act(async () => { await toggle().props.onValueChange(false); });
        await settle();
        expect(host.signedInRequests.filter(request => request.method === 'DELETE')).toHaveLength(0);
        await answerNativeReview();
        expect(host.signedInRequests.filter(request => request.method === 'DELETE')).toHaveLength(1);
        await settle();
        expect(screen.getTextContent().includes(t('errors.permissionDenied'))).toBe(true);
        await openLinkFailureDetails(screen);
        expect(screen.getTextContent().includes(`${t('browserDiagnostics.host.devtools.fields.requestId')}: `)).toBe(true);
        expect(host.signedInShare).not.toBeNull();
        host.signedInDeleteError = null;
        await act(async () => { await toggle().props.onValueChange(false); });
        await answerNativeReview();
        await settle();
        expect(host.signedInShare).toBeNull();
    });

    it('keeps Design Work signed-in access in People and offers a distinct frozen guest link', async () => {
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_work.v1" />);
        try {
            await settle();
            expect(screen.findByTestId('document-share-pane:link')).toBeNull();
            const toggle = screen.find(node => node.props.testID === 'document-share-signed-in-link'
                && typeof node.props.onValueChange === 'function');
            await act(async () => { await toggle.props.onValueChange(true); });
            await settle();
            expect(host.signedInRequests.filter(request => request.method === 'POST')).toMatchObject([
                { body: { artifactId: 'wf-1', lookupId: expect.any(String) } },
            ]);
            expect(host.signedInShare?.audience).toBe('signed_in');
            expect(screen.findByTestId('document-share-pane:link')).toBeNull();
            await screen.pressByTestIdAsync('document-share-public-link');
            expect(screen.findByTestId('document-share-pane:link')).not.toBeNull();
            expect(host.signedInRequests.filter(request => request.method === 'POST')).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('says who can open it only outside a shared folder', async () => {
        host.grants = [];
        const placement = createDeferred<void>();
        host.placementReadGate = placement.promise;
        const open = () => renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        const audience = t('shareSheet.documents.audience', { people: 1, teams: 0 });
        const assertAudience = (screen: Awaited<ReturnType<typeof open>>, outsideFolder: boolean) => {
            const signedIn = screen.findByTestId('document-share-signed-in-link-row');
            expect(signedIn).not.toBeNull();
            const signedInText = screen.getTextContent(signedIn!);
            expect.soft(signedInText).toContain(t(outsideFolder ? 'shareSheet.documents.signedInLink.off' : 'common.off'));
            if (outsideFolder) expect.soft(screen.getTextContent()).toContain(audience);
            else {
                expect.soft(screen.getTextContent()).not.toContain(audience);
                expect.soft(signedInText).not.toContain(t('shareSheet.documents.signedInLink.off'));
            }
        };
        const screen = await open();
        try {
            await settle();
            expect(host.placementReads).toBe(1);
            assertAudience(screen, false);
            await act(async () => { placement.resolve(); });
            await settle();
            assertAudience(screen, true);

            await screen.pressByTestIdAsync('document-shared-folder.option.audience-folder');
            await settle();
            expect(screen.getTextContent()).toContain(t('shareSheet.folders.via', { name: 'Team drafts' }));
            assertAudience(screen, false);
            await screen.pressByTestIdAsync('document-shared-folder.remove');
            await settle();
            assertAudience(screen, true);
            await screen.pressByTestIdAsync('document-shared-folder.option.audience-folder');
            await settle();
            expect(host.placementReads).toBe(1);
        } finally {
            placement.resolve();
            await screen.unmount();
        }
        const reopened = await open();
        try {
            await settle();
            expect(host.placementReads).toBe(2);
            expect(reopened.getTextContent()).toContain(t('shareSheet.folders.via', { name: 'Team drafts' }));
            assertAudience(reopened, false);
        } finally { await reopened.unmount(); }
    });

    it('does not call an owned Design private when a hidden folder still grants Edit', async () => {
        host.grants = [];
        host.hiddenFolderGrantsEdit = true;
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_work.v1" />);
        try {
            await settle();
            expect(host.placementReads).toBe(1);
            const row = screen.findByTestId('document-share-signed-in-link-row');
            expect(row).not.toBeNull();
            expect.soft(screen.getTextContent()).not.toContain(t('shareSheet.documents.audience', { people: 1, teams: 0 }));
            expect.soft(screen.getTextContent(row!)).not.toContain(t('shareSheet.documents.signedInLink.off'));
            expect.soft(screen.getTextContent(row!)).toContain(t('common.off'));
        } finally { await screen.unmount(); }
    });

    it('shows the folder in the place of the item sheet, and Back or Done returns to the control that opened it', async () => {
        host.audienceFolder = 'audience-folder';
        const screen = await renderScreen(<ModalProvider />);
        try {
            showModal.mockClear();
            await act(async () => showDocumentShareSheet({ artifactId: 'wf-1', kind: 'workflow-definition.v1', name: 'Release review',
                scope: { serverId: host.serverId, accountId: 'owner' } }));
            await settle();
            const chrome = () => screen.root.findByType('ModalChromeFacts' as never).props.chrome as CustomModalChromeCardConfig;
            const itemActions = chrome().actions;
            expect(itemActions).toBeTruthy();
            // Hidden with `display: none` counts as gone: nobody sees or reaches it.
            const onScreen = (testID: string) => screen.root.findAll(node => node.props.testID === testID).some(node => {
                for (let at: typeof node | null = node; at; at = at.parent) {
                    if (at.props.style?.display === 'none') return false;
                }
                return true;
            });
            for (const way of ['done', 'back'] as const) {
                const focus = vi.fn();
                const control = { getBoundingClientRect: () => ({ left: 900, top: 320, width: 80, height: 32 }), focus };
                const open = screen.root.findAll(node => node.props.testID === 'document-shared-folder.change-on-folder'
                    && typeof node.props.onPress === 'function')[0]!;
                await act(async () => open.props.onPress({ currentTarget: control }));
                await settle();
                // One sheet, one Done: the folder took the item's place and the head says so.
                expect(showModal).toHaveBeenCalledOnce();
                expect(onScreen('shared-folder-share:shared-folder-share-done')).toBe(true);
                expect(onScreen('document-share-done')).toBe(false);
                expect(chrome()).toMatchObject({ title: t('shareSheet.documents.shareTitle', { name: 'Team drafts' }), actions: null });
                expect(focus).not.toHaveBeenCalled();
                const reads = host.placementReads;
                if (way === 'back') await act(async () => chrome().back?.onPress());
                else await screen.pressByTestIdAsync('shared-folder-share:shared-folder-share-done');
                await settle();
                expect(onScreen('document-share-done')).toBe(true);
                expect(screen.findByTestId('shared-folder-share:shared-folder-share-done')).toBeNull();
                expect(chrome().actions).toBe(itemActions);
                expect(chrome().back).toBeUndefined();
                // The folder may have changed: the item reads its placement again.
                expect(host.placementReads).toBe(reads + 1);
                expect(focus).toHaveBeenCalledOnce();
            }
        } finally { await screen.unmount(); }
    });

    it('keeps the document audience accurate when Back returns from a folder the owner can no longer see', async () => {
        host.grants = [];
        host.folderOwner = 'folder-owner';
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const screen = await renderScreen(<ModalProvider />);
        const onlyOwner = t('shareSheet.documents.audience', { people: 1, teams: 0 });
        const assertNoPrivateClaim = () => {
            const row = screen.findByTestId('document-share-signed-in-link-row');
            expect(row).not.toBeNull();
            expect.soft(screen.getTextContent()).not.toContain(onlyOwner);
            expect.soft(screen.getTextContent(row!)).not.toContain(t('shareSheet.documents.signedInLink.off'));
        };
        const requestAsFolderOwner = (path: string, method: string, body?: unknown) => runtimeFetch(`${HOME_ENDPOINT}${path}`, {
            method,
            headers: { Authorization: `Bearer ${createServedHomeAccountToken('folder-owner')}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        try {
            await act(async () => showDocumentShareSheet({ artifactId: 'wf-1', kind: 'workflow-definition.v1', name: 'Release review', scope }));
            await settle();
            expect(screen.getTextContent()).toContain(onlyOwner);
            await screen.pressByTestIdAsync('document-shared-folder.option.audience-folder');
            await settle();
            assertNoPrivateClaim();
            await screen.pressByTestIdAsync('document-shared-folder.change-on-folder');
            await settle();
            expect(screen.findByTestId('shared-folder-share:shared-folder-share-done')).not.toBeNull();
            const revoked = await requestAsFolderOwner('/v1/artifact-folders/audience-folder/access/grants', 'DELETE', {
                principal: { kind: 'account', accountId: 'owner' },
            });
            expect(revoked.ok).toBe(true);
            const chrome = screen.root.findByType('ModalChromeFacts' as never).props.chrome as CustomModalChromeCardConfig;
            await act(async () => chrome.back?.onPress());
            await settle();
            expect(screen.findByTestId('shared-folder-share:shared-folder-share-done')).toBeNull();
            // The folder isn't named any more, yet the owner sees that one still shares the document.
            expect(screen.findByTestId('document-shared-folder.change-on-folder')).toBeNull();
            const hiddenFolder = screen.findByTestId('document-shared-folder.current');
            expect(hiddenFolder).not.toBeNull();
            expect(screen.getTextContent(hiddenFolder!)).toContain(t('shareSheet.folders.viaHidden'));
            expect(screen.getTextContent(hiddenFolder!)).not.toContain('Team drafts');
            const folderOwnerRoster = await requestAsFolderOwner('/v1/artifacts/wf-1/access/grants', 'GET');
            expect(await folderOwnerRoster.json()).toMatchObject({ ownerAccountId: 'owner', access: 'edit' });
            assertNoPrivateClaim();
            // Taking it out names who loses access, and only then is the document the owner's alone.
            await screen.pressByTestIdAsync('document-shared-folder.remove');
            await settle();
            expect(confirmAction).toHaveBeenLastCalledWith(t('shareSheet.folders.moveOut.titleHidden'), expect.any(String),
                expect.objectContaining({
                    people: [expect.objectContaining({
                        label: t('shareSheet.folders.moveOut.loses'),
                        people: [expect.objectContaining({ name: 'Mira' })],
                    })],
                }));
            expect(host.audienceFolder).toBeNull();
            expect(screen.findByTestId('document-shared-folder.current')).toBeNull();
            expect(screen.getTextContent()).toContain(onlyOwner);
        } finally { await screen.unmount(); }
    });

    it('withholds the audience claim when the folder placement read fails', async () => {
        host.grants = [];
        host.placementReadFailed = true;
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        try {
            await settle();
            expect(host.placementReads).toBe(1);
            const row = screen.findByTestId('document-share-signed-in-link-row');
            expect(row).not.toBeNull();
            expect.soft(screen.getTextContent(row!)).toContain(t('common.off'));
            expect.soft(screen.getTextContent(row!)).not.toContain(t('shareSheet.documents.signedInLink.off'));
            expect.soft(screen.getTextContent()).not.toContain(t('shareSheet.documents.audience', { people: 1, teams: 0 }));
        } finally { await screen.unmount(); }
    });

    it('says who a public link lets in instead of counting people', async () => {
        const kind = 'design_preview.v1';
        host.document = { header: { kind, title: 'Garden' }, body: '{}' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} />);
        const audience = t('shareSheet.documents.audience', { people: 2, teams: 1 });
        const directOnly = t('shareSheet.documents.signedInLink.off');
        const assertSignedInSubtitle = (sheet: typeof screen, expected: string) => {
            const row = sheet.findByTestId('document-share-signed-in-link-row');
            expect(row).not.toBeNull();
            const text = sheet.getTextContent(row!);
            expect.soft(text).toContain(expected);
            if (expected !== directOnly) expect.soft(text).not.toContain(directOnly);
        };
        try {
            await settle();
            expect(screen.getTextContent()).toContain(audience);
            assertSignedInSubtitle(screen, directOnly);
            const signedIn = screen.find(node => node.props.testID === 'document-share-signed-in-link'
                && typeof node.props.onValueChange === 'function');
            await act(async () => { await signedIn.props.onValueChange(true); });
            await settle();
            // Whoever holds the signed-in link can open it now, so the sheet stops counting who can.
            expect(screen.getTextContent()).not.toContain(audience);
        } finally { await screen.unmount(); }
        host.signedInShare = null;
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const open = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} />);
        try {
            await settle();
            expect(open.getTextContent()).toContain(t('shareSheet.documents.anyoneWithPublicLink'));
            expect(open.getTextContent()).not.toContain(audience);
            assertSignedInSubtitle(open, t('common.off'));
        } finally { await open.unmount(); }
        // A link that could not be read leaves open who can open it, so the sheet claims nothing.
        host.publicShare = null;
        host.publicListError = 'public_share_forbidden';
        const unread = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} />);
        try {
            await settle();
            expect(unread.getTextContent()).not.toContain(audience);
            assertSignedInSubtitle(unread, t('common.off'));

            await unread.pressByTestIdAsync('document-share-public-link');
            host.publicListError = null;
            await unread.pressByTestIdAsync('session-public-link-retry-action');
            await settle();
            await unread.pressByTestIdAsync('document-share-tab:people');
            expect(unread.getTextContent()).toContain(audience);
            assertSignedInSubtitle(unread, directOnly);
        } finally { await unread.unmount(); }

        host.signedInListError = 'public_share_forbidden';
        const signedInUnread = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} />);
        try {
            await settle();
            expect(signedInUnread.findByTestId('document-share-signed-in-link-retry')).not.toBeNull();
            expect.soft(signedInUnread.getTextContent()).not.toContain(audience);
            host.signedInListError = null;
            await signedInUnread.pressByTestIdAsync('document-share-signed-in-link-retry');
            await settle();
            expect(signedInUnread.getTextContent()).toContain(audience);
            assertSignedInSubtitle(signedInUnread, directOnly);
        } finally { await signedInUnread.unmount(); }
    });

    it('shows an expired document link without claiming that anyone with it can open the document', async () => {
        const kind = 'design_preview.v1';
        host.document = { header: { kind, title: 'Garden' }, body: '{}' };
        host.publicShare = { id: 'expired-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: Date.now() - 1, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} />);
        await settle();
        expect(screen.getTextContent()).toContain(t('approvals.status.expired'));
        expect(screen.getTextContent()).toContain(t('shareSheet.documents.audience', { people: 2, teams: 1 }));
        expect(screen.getTextContent()).not.toContain(t('shareSheet.documents.anyoneWithPublicLink'));
        await screen.pressByTestIdAsync('document-share-public-link');
        expect(screen.findByTestId('session-public-link-new')).not.toBeNull();
        expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
        expect(screen.findByTestId('document-share-public-link-update-preview')?.props.disabled).toBe(false);
        expect(shownLimit(screen, 'expiry')).toBe(t('approvals.status.expired'));
    });

    it('offers the connected Cloud Account only when its source Home enables Cloud links and leaves Home selected without publishing', async () => {
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        const disconnect = await connectCloudAccount();
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_work.v1" />);
        try {
            await settle();
            await screen.pressByTestIdAsync('document-share-public-link');
            expect(screen.findByTestId('document-share-link-destination:cloud')).toBeNull();
            const features = createRootLayoutFeaturesResponse();
            expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', true)).toBe(true);
            expect(tryWriteServerEnabledBitInPlace(features, 'happierCloud.hostLinks', true)).toBe(true);
            await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('document-share-link-destination:cloud')).not.toBeNull();
                expect(screen.findByTestId('document-share-link-destination:home')?.props.accessibilityState.checked).toBe(true);
            });
            await screen.pressByTestIdAsync('document-share-link-destination:cloud');
            expect(screen.findByTestId('document-share-link-destination:cloud')?.props.accessibilityState.checked).toBe(true);
            expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([]);
            expect(host.cloudRequests.filter(request => request.method !== 'GET')).toEqual([]);
            expect(host.artifactRequests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts')).toEqual([]);
            expect(host.documentUpdates).toEqual([]);
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    it('discovers the saved album when opening Share from Artifacts', async () => {
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const frameIds = ['first', 'second'];
        const assetId = 'photo';
        const work = {
            v: 1, kind: 'design_work.v1', roots: frameIds, viewports: [], themeModes: [], assets: [assetId],
            nodes: Object.fromEntries(frameIds.map(id => [id, { kind: 'frame', title: id, children: [] }])),
            frames: Object.fromEntries(frameIds.map(id => [id, {
                frameId: id, frameRevision: 1, stylesheet: '', styles: {},
                layerTree: { roots: ['photo'], nodes: { photo: {
                    kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId,
                } } },
            }])),
        };
        const header = { kind: 'design_work.v1', title: 'Garden', reviewQuestion: 'Which angle?' };
        host.document = { header, body: JSON.stringify(work) };
        host.documentVersion = 7;
        host.documentBodyVersion = 4;
        host.previewAssociationReads = 0;
        await activateWidgetHome();
        vi.useRealTimers();
        const disposeDesign = await installDesignForShare();
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', true)).toBe(true);
        await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
        const screen = await renderScreen(<ModalProvider />);
        try {
            const { shareArtifactFrom } = await import('@/components/artifacts/useArtifactOperations');
            await act(async () => shareArtifactFrom(scope, {
                id: 'wf-1', title: 'Garden', header, access: 'owner', revision: { headerVersion: 7, bodyVersion: 4 },
            }));
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-public-link')).not.toBeNull());
            await screen.pressByTestIdAsync('document-share-public-link');
            expect(screen.findByType(DocumentPublicLinkSection).props.album).toMatchObject({
                photoCount: 2, question: { saved: 'Which angle?' },
            });
        } finally {
            await screen.unmount();
            await disposeDesign();
            host.previewAssociationReads = null;
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    });

    it('says what somebody gets with a set of photos, and saves the question before adding them', async () => {
        const scope = { serverId: host.serverId, accountId: 'owner' };
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' },
            body: JSON.stringify({ v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] }) };
        host.documentVersion = 7;
        host.documentBodyVersion = 4;
        await activateWidgetHome();
        vi.useRealTimers();
        const disposeDesign = await installDesignForShare();
        const screen = await renderScreen(<DocumentShareSheet scope={scope} artifactId="wf-1" kind="design_work.v1"
            revision={{ headerVersion: 7, bodyVersion: 4 }} designAlbum={{ photoCount: 8 }} />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull());
            const sees = (can: 'answer' | 'write') => t('shareSheet.album.sees', { count: 8, fromYou: false, can });
            expect(screen.getTextContent()).toContain(sees('write'));
            await act(async () => screen.changeTextByTestId('document-share-question', 'Which photo?'));
            const requests = host.requests.length;
            const search = screen.find(node => node.props?.testID === 'document-share-search' && typeof node.props.onFocus === 'function');
            await act(async () => { search.props.onFocus(); });
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-candidate-team:payments')).not.toBeNull());
            await screen.pressByTestIdAsync('document-share-candidate-team:payments');
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-grant-team:payments')).not.toBeNull());
            expect(host.document.header.reviewQuestion).toBe('Which photo?');
            expect(host.requests.slice(requests).filter(request => request.method === 'PUT')).toHaveLength(1);
            expect(screen.getTextContent()).toContain(sees('answer'));
            await screen.pressByTestIdAsync('document-share-level:account:ana');
            expect(screen.getTextContent(screen.findByTestId('document-share-level:account:ana:view')!)).toContain(t('shareSheet.documents.levels.canComment'));
        } finally {
            await screen.unmount();
            await disposeDesign();
        }
    });

    it.each(['home', 'cloud'] as const)('saves the album question before preparing a %s guest link', async destination => {
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const work = { v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] };
        host.document = { header: { kind: 'design_work.v1', title: 'Garden', reviewQuestion: 'Old question' }, body: JSON.stringify(work) };
        host.documentVersion = 7;
        host.documentBodyVersion = 4;
        host.previewAssociationReads = 0;
        const publish = vi.spyOn(await import('./runDesignPreviewAction'), 'runDesignPreviewAction');
        await activateWidgetHome();
        vi.useRealTimers();
        const disposeDesign = await installDesignForShare();
        const disconnect = destination === 'cloud' ? await connectCloudAccount() : undefined;
        const features = createRootLayoutFeaturesResponse();
        for (const id of ['sharing.public', 'happierCloud.hostLinks'] as const) {
            expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
        }
        await act(async () => {
            primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
            getStorage().setState({ profile: AccountProfileSchema.parse({ id: 'owner', name: 'Nora' }), profileScope: scope });
        });
        const screen = await renderScreen(<DocumentShareSheet scope={scope} artifactId="wf-1" kind="design_work.v1"
            revision={{ headerVersion: 7, bodyVersion: 4 }} designAlbum={{ photoCount: 3, reviewQuestion: 'Old question' }} />);
        try {
            await screen.pressByTestIdAsync('document-share-public-link');
            if (destination === 'cloud') {
                await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-link-destination:cloud')).not.toBeNull());
                await screen.pressByTestIdAsync('document-share-link-destination:cloud');
            }
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-public-link-options-create')?.props.disabled).toBe(false));
            const album: React.ComponentProps<typeof DocumentPublicLinkSection>['album'] = screen.findByType(DocumentPublicLinkSection).props.album;
            expect(album).toMatchObject({ photoCount: 3, sharerName: 'Nora', question: { saved: 'Old question' } });
            album?.question?.setReviewQuestion('Which photo?');
            expect(host.documentUpdates).toEqual([]);
            await screen.pressByTestIdAsync('session-public-link-options-create');
            await waitForHomeGovernance(() => {
                expect(host.document.header.reviewQuestion).toBe('Which photo?');
                expect(host.document.body).toBe(JSON.stringify(work));
                expect(publish.mock.calls.find(([, action]) => action === 'previewPublish')?.[2]).toMatchObject({
                    expectedRevision: { headerVersion: 8, bodyVersion: 4 }, sharerName: 'Nora',
                    ...(destination === 'cloud' ? { cloudDestination: CLOUD_DESTINATION } : {}),
                });
            });
        } finally {
            await screen.unmount();
            await disconnect?.();
            await disposeDesign();
            publish.mockRestore();
            host.previewAssociationReads = null;
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    });

    it('keeps saying that the link is behind until its copy holds the question', async () => {
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const previewId = 'design-preview';
        const work = JSON.stringify({ v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] });
        host.document = { header: { kind: 'design_work.v1', title: 'Garden', reviewQuestion: 'Which photo?' }, body: work };
        host.documentVersion = 7;
        host.documentBodyVersion = 4;
        await publishHomePreview(previewId, 'wf-1', { kind: 'design_preview.v1', title: 'Garden', frozenAt: 1, sourceVersion: 4 }, work);
        host.publicShare = { ...host.publicShare!, commentMode: 'open' };
        await activateWidgetHome();
        vi.useRealTimers();
        const disposeDesign = await installDesignForShare();
        const behind = t('shareSheet.album.questionBehind');
        const sees = (can: 'answer' | 'write') => t('shareSheet.album.sees', { count: 3, fromYou: false, link: true, can });
        const screen = await renderScreen(<DocumentShareSheet scope={scope} artifactId="wf-1" kind="design_work.v1"
            revision={{ headerVersion: 7, bodyVersion: 4 }} designAlbum={{ photoCount: 3, reviewQuestion: 'Which photo?' }} />);
        try {
            // The question was saved in an earlier visit of this window.
            await screen.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(behind));
            expect(screen.getTextContent()).toContain(sees('write'));
            let refused = 0;
            host.repositoryStoreRoute = request => request.method === 'POST' && request.path === `/v1/artifacts/${previewId}`
                ? (refused += 1, Response.json({ error: 'internal' }, { status: 500 })) : undefined;
            await screen.pressByTestIdAsync('document-share-public-link-update-preview');
            await waitForHomeGovernance(() => {
                expect(refused).toBeGreaterThan(0);
                expect(screen.findByTestId('document-share-public-link-update-preview')?.props.disabled).toBe(false);
            });
            expect(screen.getTextContent()).toContain(behind);
            host.repositoryStoreRoute = null;
            await screen.pressByTestIdAsync('document-share-public-link-update-preview');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain(behind));
            expect(screen.getTextContent()).toContain(sees('answer'));
            expect(decodePlainArtifactStoredContent(host.workflowPublications.get(previewId)!.header)).toMatchObject({ reviewQuestion: 'Which photo?' });
        } finally {
            host.repositoryStoreRoute = null;
            await screen.unmount();
            await disposeDesign();
            host.previewAssociationReads = null;
            host.previewAssociationRows = [];
        }
    });

    it('sends the stored Design source when replacing its Home preview link', async () => {
        const sourceId = 'wf-1';
        const previewId = 'design-preview';
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        await publishHomePreview(previewId, sourceId, { kind: 'design_preview.v1', title: 'Garden' });
        let disposeDesign: (() => Promise<void>) | undefined;
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await activateWidgetHome();
            vi.useRealTimers();
            disposeDesign = await installDesignForShare();
            const sheet = await renderScreen(<DocumentShareSheet artifactId={sourceId} kind="design_work.v1" />);
            screen = sheet;
            await sheet.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => expect(sheet.findByTestId('session-public-link-new')).not.toBeNull());
            await sheet.pressByTestIdAsync('session-public-link-new');
            await sheet.pressByTestIdAsync('session-public-link-options-create');
            await waitForHomeGovernance(() => expect(host.publicRequests.find(request => request.method === 'POST')?.body)
                .toMatchObject({ subject: { kind: 'artifact', id: previewId }, workflowSourceArtifactId: sourceId }));
        } finally {
            await screen?.unmount();
            await disposeDesign?.();
            host.previewAssociationReads = null;
            host.previewAssociationRows = [];
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    });

    it.each<{ association: string; source: PluginCollectionLogicalValueV1 | null; workOwner?: string; expectedSource?: string;
        installDesign?: boolean; associationUnavailable?: boolean }>([
        { association: 'Home Work', source: { workArtifactId: 'garden-work' }, workOwner: 'owner', expectedSource: 'garden-work' },
        { association: 'deleted Work', source: { workArtifactId: 'garden-work' } },
        { association: 'foreign Work', source: { workArtifactId: 'garden-work' }, workOwner: 'another-account' },
        { association: 'Work with Design inactive', source: { workArtifactId: 'garden-work' }, workOwner: 'owner', installDesign: false },
        { association: 'an unavailable association read', source: { workArtifactId: 'garden-work' }, workOwner: 'owner',
            associationUnavailable: true, expectedSource: 'garden-work' },
        { association: 'repo Work', source: { repo: { kind: 'repo', workspaceId: 'workspace', machineId: 'machine', path: '.happier/designs/garden/work.json' } } },
        { association: 'Cloud Work', source: { workArtifactId: 'garden-work', cloudDestination: CLOUD_DESTINATION } },
        { association: 'no Work', source: null, installDesign: true },
        { association: 'no Work and no Design installation', source: null, installDesign: false },
    ])('recreates a direct Home preview link for $association with the matching deletion scope', async ({
        source, expectedSource, workOwner, installDesign = true, associationUnavailable = false,
    }) => {
        const previewId = 'wf-1';
        if (workOwner) {
            const work = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
            host.workflowPublications.set('garden-work', {
                ...storedArtifact('garden-work', work), ...projectArtifactStoredKind(deriveArtifactStoredKindV1(work.header)),
                ownerAccountId: workOwner, access: workOwner === 'owner' ? 'owner' : 'view',
            });
        }
        const sourceVersion = source && 'workArtifactId' in source ? 1 : undefined;
        host.document = { header: { kind: 'design_preview.v1', title: 'Garden', unsplashPhotoDelivery: 'embedded', frozenAt: 1,
            ...(sourceVersion === undefined ? {} : { sourceVersion }) }, body: '{}' };
        host.previewAssociationReads = 0;
        host.previewAssociationGetUnavailable = associationUnavailable;
        if (source) {
            const { manifest } = await import('@happier-dev/plugins-design');
            const contribution = manifest.contributes?.accountCollections?.find(row => row.id === 'preview-sources');
            if (!contribution) throw new Error('Missing Design Preview collection declaration');
            const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
            const row = encodePluginCollectionLogicalValueV1({ contract, value: { id: previewId, ...source },
                isValidLogicalValue: value => value.id === previewId, encryptionMode: 'plain', writePolicy: null,
                material: null, randomBytes: length => new Uint8Array(length) });
            if (row.status !== 'encoded') throw new Error(row.reason);
            host.previewAssociationRows = [{ rowId: row.rowId, content: row.content, projection: row.projection, revision: 1 }];
        }
        host.publicShare = { id: 'existing-preview-link', subject: { kind: 'artifact', id: previewId },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        let disposeDesign: (() => Promise<void>) | undefined;
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await activateWidgetHome();
            vi.useRealTimers();
            if (installDesign) {
                disposeDesign = await installDesignForShare();
            } else {
                const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
                const lifetime = captureActiveServerAccountScopeLifetime();
                if (!lifetime) throw new Error('Expected the restored Work Home Account');
                replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
                    availabilityCursor: 1, materializations: [], snapshots: [], intentReads: [],
                } });
            }
            const sheet = await renderScreen(<DocumentShareSheet artifactId={previewId} kind="design_preview.v1" />);
            screen = sheet;
            await sheet.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => expect(sheet.findByTestId('session-public-link-turn-off')).not.toBeNull());
            await sheet.pressByTestIdAsync('session-public-link-turn-off');
            await answerNativeReview();
            await waitForHomeGovernance(() => expect(host.publicShare).toBeNull());
            await sheet.pressByTestIdAsync('session-public-link-options-create');
            if (associationUnavailable) {
                await waitForHomeGovernance(() => expect(diagnosticCodes(sheet, 'session-public-link-mutation-error'))
                    .toEqual(['plugin_account_storage_unavailable']));
                expect(host.publicShare).toBeNull();
                expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
                host.previewAssociationGetUnavailable = false;
                await sheet.pressByTestIdAsync('session-public-link-options-create');
            }
            await waitForHomeGovernance(() => expect(host.publicShare?.id).toBe('share-1'));
            const body = StoredContentPublicShareCreateRequestV1Schema.parse(host.publicRequests.find(request => request.method === 'POST')?.body);
            expect(body.subject).toEqual({ kind: 'artifact', id: previewId });
            expect(body.workflowSourceArtifactId).toBe(expectedSource);
        } finally {
            await screen?.unmount();
            await disposeDesign?.();
            host.previewAssociationReads = null;
            host.previewAssociationGetUnavailable = false;
            host.previewAssociationRows = [];
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    });

    it.each([
        { mode: 'Home with empty Cloud', home: true, cloud: 'empty', expected: 'guest' },
        { mode: 'Cloud with empty Home', home: false, cloud: 'single', expected: 'guest' },
        { mode: 'expired selected Cloud link with a working sibling', home: false, cloud: 'mixed', expected: 'guest' },
        { mode: 'unresolved Cloud with empty Home', home: false, cloud: 'failed', expected: 'unknown' },
    ])('reports the guest audience in People for $mode', async ({ home, cloud, expected }) => {
        const disconnect = await connectCloudAccount();
        const features = createRootLayoutFeaturesResponse();
        for (const id of ['sharing.public', 'happierCloud.hostLinks'] as const) {
            expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
        }
        await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
        const sourceId = 'wf-1';
        const previewId = 'design-preview';
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        const preview = { header: { kind: 'design_preview.v1', title: 'Garden' }, body: '{}' };
        host.workflowPublications.set(previewId, { ...storedArtifact(previewId, preview), access: 'owner',
            ...projectArtifactStoredKind(deriveArtifactStoredKindV1(preview.header)) });
        const { manifest } = await import('@happier-dev/plugins-design');
        const contribution = manifest.contributes?.accountCollections?.find(row => row.id === 'preview-sources');
        if (!contribution) throw new Error('Missing Design Preview collection declaration');
        const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
        const cloudIds = cloud === 'mixed' ? [CLOUD_PREVIEW_ID, 'c4a03e95-f381-4a05-9785-e4e1f06c6fdf'] : cloud === 'empty' ? [] : [CLOUD_PREVIEW_ID];
        for (const id of cloudIds) host.workflowPublications.set(id, { ...storedArtifact(id, preview), access: 'owner',
            ...projectArtifactStoredKind(deriveArtifactStoredKindV1(preview.header)) });
        const associations = [{ id: previewId, workArtifactId: sourceId },
            ...cloudIds.map(id => ({ id, workArtifactId: sourceId, cloudDestination: CLOUD_DESTINATION }))];
        host.previewAssociationRows = associations.map(value => {
            const row = encodePluginCollectionLogicalValueV1({ contract, value, isValidLogicalValue: value => typeof value.id === 'string',
                encryptionMode: 'plain', writePolicy: null, material: null, randomBytes: length => new Uint8Array(length) });
            if (row.status !== 'encoded') throw new Error(row.reason);
            return { rowId: row.rowId, content: row.content, projection: row.projection, revision: 1 };
        });
        host.previewAssociationReads = 0;
        host.publicShare = home ? { id: 'existing-preview-link', subject: { kind: 'artifact', id: previewId },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' } : null;
        const makeCloud = (id: string, createdAt: number, expiresAt: number | null): CloudDesignPreviewPublicationV1 => ({
            publicShare: { id: `${id}-share`, subject: { kind: 'artifact', id }, expiresAt, maxUses: null, useCount: 0,
                isConsentRequired: false, networkOff: false, createdAt, updatedAt: createdAt, keyDerivation: 'fragment_v1' },
            viewerOrigin: CLOUD_ENDPOINT, headerVersion: 1, bodyVersion: createdAt,
            dataEncryptionKey: 'YQ==', sealedDiscussionKey: null, discussionDataEncryptionKey: null,
        });
        if (cloud === 'single' || cloud === 'mixed') host.cloudPublication = makeCloud(CLOUD_PREVIEW_ID, 2, cloud === 'mixed' ? 1 : null);
        if (cloud === 'mixed') host.secondCloudPublication = makeCloud(cloudIds[1]!, 1, null);
        host.cloudUnreachable = cloud === 'failed';
        let disposeDesign: (() => Promise<void>) | undefined;
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            await activateWidgetHome();
            vi.useRealTimers();
            disposeDesign = await installDesignForShare();
            const sheet = await renderScreen(<DocumentShareSheet artifactId={sourceId} kind="design_work.v1" />);
            screen = sheet;
            const expectNeutralSignedInRow = () => {
                const row = sheet.findByTestId('document-share-signed-in-link-row');
                expect(row).not.toBeNull();
                const text = sheet.getTextContent(row!);
                expect.soft(text).toContain(t('common.off'));
                expect.soft(text).not.toContain(t('shareSheet.documents.signedInLink.off'));
            };
            if (cloud === 'single') {
                await waitForHomeGovernance(() => {
                    expect(host.placementReads).toBeGreaterThan(0);
                    expect(host.signedInRequests.some(request => request.method === 'GET')).toBe(true);
                });
                await flushHookEffects();
                expectNeutralSignedInRow();
            }
            await sheet.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => {
                expect(sheet.findByTestId('document-share-link-destination:cloud')).not.toBeNull();
                if (home) expect(sheet.findByTestId('session-public-link-turn-off')).not.toBeNull();
            });
            await flushHookEffects();
            await sheet.pressByTestIdAsync('document-share-link-destination:cloud');
            if (cloud !== 'empty') await waitForHomeGovernance(() => expect(host.cloudRequests.some(request => request.method === 'GET')).toBe(true));
            if (cloud === 'single' || cloud === 'mixed') {
                await waitForHomeGovernance(() => expect(sheet.getTextContent()).toContain('Frozen at version 2'));
            } else if (cloud === 'failed') {
                await waitForHomeGovernance(() => expect(sheet.findByTestId('session-public-link-retry')).not.toBeNull());
                await flushHookEffects();
            } else {
                await waitForHomeGovernance(() => {
                    expect(sheet.findByTestId('session-public-link-turn-off')).toBeNull();
                    expect(sheet.findByTestId('session-public-link-options')).not.toBeNull();
                });
            }
            if (cloud === 'single' || cloud === 'failed') {
                await sheet.pressByTestIdAsync('document-share-link-destination:home');
                await flushHookEffects();
                expect(sheet.findByTestId('session-public-link-turn-off')).toBeNull();
            }
            await sheet.pressByTestIdAsync('document-share-tab:people');
            expectNeutralSignedInRow();
            if (expected === 'guest') expect(sheet.getTextContent()).toContain(t('shareSheet.documents.guestPreview.emptyBody'));
            else {
                expect(host.placementReads).toBeGreaterThan(0);
                expect(sheet.getTextContent()).not.toContain(t('shareSheet.documents.audience', { people: 2, teams: 1 }));
            }
        } finally {
            await screen?.unmount();
            await disposeDesign?.();
            await disconnect();
            host.previewAssociationReads = null;
            host.previewAssociationRows = [];
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    });

    it('reads the Design preview associations once when the Work changes with Cloud selected', async () => {
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        // Count real Action dispatches as well as requests. Collection HTTP can coalesce identical
        // requests after both Actions have already entered the expensive scan.
        const previewAction = vi.spyOn(await import('./runDesignPreviewAction'), 'runDesignPreviewAction');
        const previewScans = () => previewAction.mock.calls.filter(([, action]) => action === 'previewList').length;
        const disconnect = await connectCloudAccount();
        host.previewAssociationReads = 0;
        const features = createRootLayoutFeaturesResponse();
        for (const id of ['sharing.public', 'happierCloud.hostLinks'] as const) {
            expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
        }
        await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
        const sheet = (bodyVersion: number) => <DocumentShareSheet artifactId="wf-1" kind="design_work.v1"
            revision={{ headerVersion: 1, bodyVersion }} />;
        let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
        let releaseScan: (() => void) | undefined;
        let disposeDesign: (() => Promise<void>) | undefined;
        try {
            await activateWidgetHome();
            vi.useRealTimers();
            disposeDesign = await installDesignForShare();
            const mounted = await renderScreen(sheet(1));
            screen = mounted;
            await mounted.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => {
                expect(mounted.findByTestId('document-share-link-destination:cloud')).not.toBeNull();
                expect(host.previewAssociationReads).toBe(1);
                expect(mounted.findByTestId('session-public-link-options')).not.toBeNull();
            });
            await mounted.pressByTestIdAsync('document-share-link-destination:cloud');
            await waitForHomeGovernance(() => {
                expect(host.previewAssociationReads).toBe(2);
                expect(mounted.findByTestId('session-public-link-options')).not.toBeNull();
            });
            const beforeEdit = host.previewAssociationReads!;
            const scansBeforeEdit = previewScans();
            host.previewAssociationReadGate = new Promise<void>(resolve => { releaseScan = resolve; });
            await mounted.update(sheet(2));
            await waitForHomeGovernance(() => expect(host.previewAssociationReads).toBeGreaterThan(beforeEdit));
            await mounted.pressByTestIdAsync('document-share-link-destination:home');
            releaseScan?.();
            await waitForHomeGovernance(() => {
                expect(mounted.findByTestId('document-share-link-destination:home')?.props.accessibilityState.checked).toBe(true);
                expect(mounted.findByTestId('session-public-link-retry')).toBeNull();
                expect(mounted.findByTestId('session-public-link-options')).not.toBeNull();
            });
            expect(previewScans() - scansBeforeEdit).toBe(1);
            expect(host.previewAssociationReads! - beforeEdit).toBe(1);
        } finally {
            releaseScan?.();
            previewAction.mockRestore();
            host.previewAssociationReadGate = null;
            await screen?.unmount();
            await disposeDesign?.();
            host.previewAssociationReads = null;
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
            await disconnect();
        }
    });

    it.each([
        { server: 'lists no community items yet', serves: false, answers: true, listed: false },
        { server: 'does not answer', serves: true, answers: false, listed: false },
        { server: 'does not answer for an item already listed there', serves: true, answers: false, listed: true },
        { server: 'is open', serves: true, answers: true, listed: false },
    ])('offers the community to a signed-in person only from what its own server says: it $server', async ({ serves, answers, listed }) => {
        const disconnect = await connectCloudAccount();
        const home = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(home, 'communityIndex', false)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(home, 'happierCloud.publishToCommunity', true)).toBe(true);
        const cloudFeatures = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(cloudFeatures, 'communityIndex', serves)).toBe(true);
        host.cloudFeatures = answers ? cloudFeatures : null;
        const document = host.document;
        if (listed) {
            const header = { ...WORKFLOW_DOCUMENT.header, metadata: { title: 'Workflow', publishedAs: { indexUrl: CLOUD_ENDPOINT, listingId: 'workflow' } } };
            host.document = { ...WORKFLOW_DOCUMENT, header };
            getStorage().setState({ artifacts: { 'wf-1': { id: 'wf-1', title: 'Workflow', headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true,
                rawHeader: header } } });
        }
        await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features: home } }));
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull());
            // An item that is already listed stays with its listing.
            const open = serves && answers || listed;
            const text = screen.getTextContent();
            expect(text.includes(t('capabilities.store.community.publish.entry'))).toBe(open);
            // Saving a catalog file needs no server, so it is what remains.
            expect(text.includes(t('capabilities.store.community.publish.destinationFile'))).toBe(!open);
        } finally {
            host.cloudFeatures = null;
            host.document = document;
            getStorage().setState({ artifacts: {} });
            await screen.unmount();
            await disconnect();
        }
    });

    it('offers to connect Happier Cloud where it would let a person publish or host a link, until the Home or the Account turns suggestions off', async () => {
        const previous = resolveSelectedAccountServiceEndpoint();
        await setAccountServiceEndpoint({ url: HAPPIER_CLOUD_ORIGIN, source: 'user' });
        const serve = async (suggest: boolean) => {
            const features = createRootLayoutFeaturesResponse();
            for (const id of ['sharing.public', 'happierCloud.publishToCommunity', 'happierCloud.hostLinks'] as const) {
                expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
            }
            expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', false)).toBe(true);
            expect(tryWriteServerEnabledBitInPlace(features, 'happierCloud.suggest', suggest)).toBe(true);
            await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
        };
        const onRequestClose = vi.fn();
        const push = vi.mocked(useRouter().push);
        push.mockClear();
        const community = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(community, 'communityIndex', true)).toBe(true);
        const homes = servedHome!.fetch;
        setRuntimeFetch((url, init) => new URL(String(url)).origin === HAPPIER_CLOUD_ORIGIN
            ? Promise.resolve(Response.json(community)) : homes(url, init));
        await serve(true);
        const publish = 'document-share-publish-to-store';
        const connect = 'document-share-publish-connect-cloud';
        const catalogFile = t('capabilities.store.community.publish.destinationFile');
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" onRequestClose={onRequestClose} />);
        try {
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId(publish)).not.toBeNull();
                expect(screen.getTextContent()).toContain(catalogFile);
                expect(screen.findByTestId(connect)).not.toBeNull();
            });
            await screen.pressByTestIdAsync(connect);
            expect(onRequestClose).toHaveBeenCalledTimes(1);
            expect(push).toHaveBeenCalledWith('/settings/account');
            await serve(false);
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(catalogFile);
                expect(screen.findByTestId(connect)).toBeNull();
            });
            await serve(true);
            await waitForHomeGovernance(() => expect(screen.findByTestId(connect)).not.toBeNull());
            await act(async () => storage.getState().applySettingsLocal({ featureToggles: { 'happierCloud.suggest': false } }));
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(catalogFile);
                expect(screen.findByTestId(connect)).toBeNull();
            });
            await act(async () => storage.getState().applySettingsLocal({ featureToggles: {} }));

            host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
            await screen.update(<DocumentShareSheet key="work" artifactId="wf-1" kind="design_work.v1" onRequestClose={onRequestClose} />);
            await settle();
            await screen.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-link-connect-cloud')).not.toBeNull());
            const disconnect = await connectCloudAccount();
            try {
                await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-link-destination:cloud')).not.toBeNull());
                expect(screen.findByTestId('document-share-link-connect-cloud')).toBeNull();
            } finally { await disconnect(); }
        } finally {
            await act(async () => storage.getState().applySettingsLocal({ featureToggles: {} }));
            await screen.unmount();
            setRuntimeFetch(homes);
            await setAccountServiceEndpoint(previous);
        }
    });

    it('does not offer a second link destination for the source Home', async () => {
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: '{}' };
        // The Account Service knows its portable identity before this older saved Home profile does.
        const disconnect = await connectCloudAccount({ endpoint: HOME_ENDPOINT, serverIdentityId: 'srv_source_home_directory' });
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sharing.public', true)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'happierCloud.hostLinks', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_work.v1" />);
        try {
            await settle();
            await screen.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => expect(servedHome?.httpRequests).toContainEqual(
                expect.objectContaining({ home: 'home', path: ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, accountId: CLOUD_ACCOUNT }),
            ));
            await settle();
            expect(screen.findByTestId('document-share-link-destination:cloud')).toBeNull();
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    it('renews an expired Cloud preview in place on the choice itself', async () => {
        const disconnect = await connectCloudAccount();
        const publication = {
            publicShare: { id: 'existing-cloud-share', subject: { kind: 'artifact' as const, id: CLOUD_PREVIEW_ID },
                expiresAt: Date.now() - 1, maxUses: 10, useCount: 2, isConsentRequired: true, networkOff: false,
                createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' as const, commentMode: 'open' as const },
            viewerOrigin: CLOUD_ENDPOINT, headerVersion: 2, bodyVersion: 6,
            dataEncryptionKey: 'YQ==', sealedDiscussionKey: null, discussionDataEncryptionKey: null,
        };
        host.cloudPublication = publication;
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        function CloudLink() {
            const link = useDocumentPublicLinkController({ scope, artifactId: CLOUD_PREVIEW_ID, cloud, enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" />;
        }
        const screen = await renderScreen(<CloudLink />);
        try {
            await settle();
            expect(screen.getTextContent()).toContain(t('approvals.status.expired'));
            const renewedAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
            await screen.pressByTestIdAsync('session-public-link-expiry:30');
            await settle();
            expect(host.cloudPublication).toEqual({ ...publication, publicShare: {
                ...publication.publicShare, expiresAt: renewedAt, updatedAt: 2,
            } });
            expect(screen.getTextContent()).not.toContain(t('approvals.status.expired'));
            expect(shownLimit(screen, 'expiry'))
                .toBe(t('session.collaboration.pane.linkExpires', { date: formatCalendarDate(renewedAt) }));
            expect(host.cloudRequests.filter(request => request.method !== 'GET')).toEqual([{
                path: `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${CLOUD_PREVIEW_ID}/existing-cloud-share`, method: 'PATCH', accountId: CLOUD_ACCOUNT,
            }]);
            expect(host.publicRequests).toEqual([]);
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    it('sets comments and opening limits and revokes the existing Cloud preview with its Cloud Account', async () => {
        const disconnect = await connectCloudAccount();
        host.cloudPublication = {
            publicShare: { id: 'existing-cloud-share', subject: { kind: 'artifact', id: CLOUD_PREVIEW_ID }, expiresAt: null, maxUses: null,
                useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' },
            viewerOrigin: CLOUD_ENDPOINT, headerVersion: 2, bodyVersion: 6,
            dataEncryptionKey: 'YQ==', sealedDiscussionKey: null, discussionDataEncryptionKey: null,
        };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        const hook = await renderHook(() => useDocumentPublicLinkController({ scope, artifactId: CLOUD_PREVIEW_ID, cloud, enabled: true, canManage: true }));
        try {
            await settle();
            expect(hook.getCurrent().publication?.id).toBe('existing-cloud-share');
            expect(hook.getCurrent()).toMatchObject({ publishedVersion: { kind: 'cloud', bodyVersion: 6 } });
            host.cloudUnreachable = true;
            const refused = await hook.getCurrent().updateComments({ commentMode: 'view_only' }).catch(parseActionExecuteFailure);
            expect(refused).toMatchObject({ errorCode: 'cloud_link_destination_outcome_unknown' });
            expect(hook.getCurrent().publication?.commentMode).toBe('open');
            expect(hook.getCurrent()).toMatchObject({ publishedVersion: { kind: 'cloud', bodyVersion: 6 } });
            host.cloudUnreachable = false;
            await act(async () => hook.getCurrent().updateSettings({ commentMode: 'view_only', maxUses: 10 }));
            expect(hook.getCurrent().publication).toMatchObject({ id: 'existing-cloud-share', commentMode: 'view_only', maxUses: 10 });
            await act(async () => hook.getCurrent().updateSettings({ maxUses: null }));
            expect(hook.getCurrent().publication).toMatchObject({ id: 'existing-cloud-share', commentMode: 'view_only', maxUses: null });
            const revoking = hook.getCurrent().remove();
            await answerNativeReview();
            await act(async () => revoking);
            expect(hook.getCurrent().publication).toBeNull();
            expect(hook.getCurrent().publishedVersion).toBeUndefined();
            expect(host.publicRequests).toEqual([]);
            expect(host.cloudRequests.filter(request => request.method !== 'GET')).toEqual(['PATCH', 'PATCH', 'PATCH', 'DELETE'].map(method => ({
                path: `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${CLOUD_PREVIEW_ID}/existing-cloud-share`, method, accountId: CLOUD_ACCOUNT,
            })));
        } finally {
            await hook.unmount();
            await disconnect();
        }
    });

    it.each([
        { reason: 'a lost confirmed reply', retry: false, malformed: false },
        { reason: 'a retry conflict', retry: true, malformed: false },
        { reason: 'a malformed successful reply', retry: false, malformed: true },
    ])('shows the committed Cloud publication after $reason in the open Share card', async ({ retry, malformed }) => {
        vi.useRealTimers();
        const disconnect = await connectCloudAccount();
        const recoverySecret = new Uint8Array(32).fill(23);
        const { projection } = await makeSignedAccountResourceRecipient({
            homeId: CLOUD_IDENTITY, accountId: CLOUD_ACCOUNT, recoverySecret,
        });
        host.cloudRecipientCensus = {
            contentEncryptionMode: 'e2ee',
            recipients: [{ account: { kind: 'account', accountId: CLOUD_ACCOUNT,
                name: null, firstName: null, lastName: null, username: null, avatarUrl: null },
                readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
                envelopeStatus: 'missing', ...projection }],
        };
        const target = { endpoint: CLOUD_ENDPOINT, serverIdentityId: CLOUD_IDENTITY };
        const credentials = await accountDirectoryAuthCredentials.get(target);
        if (!credentials) throw new Error('Expected the Cloud account credential');
        const owner = await createEncryptionFromAuthCredentials({
            ...credentials, secret: encodeBase64(recoverySecret, 'base64url'),
        });
        await accountDirectoryAuthCredentials.set(target, credentials, { retainedContentKey: {
            publicKey: encodeBase64(owner.contentDataKey, 'base64'),
            machineKey: encodeBase64(owner.getContentPrivateKey(), 'base64'),
            contentRoot: encodeBase64(deriveAccountContentRootV2(recoverySecret), 'base64'),
        } });
        const features = createRootLayoutFeaturesResponse();
        for (const id of ['sharing.public', 'happierCloud.hostLinks'] as const) {
            expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
        }
        await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
        const preview = { header: { kind: 'design_preview.v1', title: 'Garden', unsplashPhotoDelivery: 'embedded' }, body: 'Frozen Garden' };
        host.workflowPublications.set(CLOUD_PREVIEW_ID, { ...storedArtifact(CLOUD_PREVIEW_ID, preview), access: 'owner',
            ...projectArtifactStoredKind(deriveArtifactStoredKindV1(preview.header)) });
        let lookupId: string | undefined;
        let postCount = 0;
        host.cloudCreateResponse = body => {
            const request = CloudDesignPreviewPublicationCreateV1Schema.parse(body);
            postCount += 1;
            if (host.cloudPublication) {
                return request.lookupId === lookupId
                    ? Response.json(host.cloudPublication)
                    : Response.json({ error: 'conflict' }, { status: 409 });
            }
            lookupId = request.lookupId;
            host.cloudPublication = {
                publicShare: { id: postCount === 1 ? 'committed-cloud-share' : 'replacement-cloud-share',
                    subject: { kind: 'artifact', id: request.artifactId }, expiresAt: request.expiresAt === undefined ? Date.now() + 7 * 86_400_000 : request.expiresAt,
                    maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false, keyDerivation: 'fragment_v1',
                    commentMode: 'off', createdAt: 1, updatedAt: 1 },
                viewerOrigin: CLOUD_ENDPOINT, headerVersion: 1, bodyVersion: 1,
                header: request.header, body: request.body, dataEncryptionKey: request.dataEncryptionKey,
                sealedDiscussionKey: null, discussionDataEncryptionKey: null,
            };
            if (postCount > 1) return Response.json(host.cloudPublication);
            if (malformed) return Response.json({ publicShare: {} }, { status: 201 });
            // The retry scenario also loses the first opportunity to read the committed publication.
            host.cloudUnreachable = retry;
            return new Response(new ReadableStream({
                start(controller) { controller.enqueue(new TextEncoder().encode('{"publicShare":')); },
                pull(controller) { controller.error(new TypeError('Connection closed while reading the response')); },
            }));
        };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        function CloudLink() {
            const link = useDocumentPublicLinkController({ scope, artifactId: CLOUD_PREVIEW_ID, cloud, enabled: true, canManage: true });
            return <DocumentPublicLinkSection key={link.publication?.id ?? 'off'} link={link} idPrefix="" kind="design_preview.v1" />;
        }
        const screen = await renderScreen(<CloudLink />);
        const create = 'session-public-link-options-create';
        const turnOff = 'session-public-link-turn-off';
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId(create)).not.toBeNull());
            await screen.pressByTestIdAsync(create);
            await waitForHomeGovernance(() => expect(host.cloudPublication?.publicShare.id).toBe('committed-cloud-share'));
            if (retry) {
                await waitForHomeGovernance(() => expect(diagnosticCodes(screen, 'session-public-link-mutation-error'))
                    .toContain('cloud_link_destination_outcome_unknown'));
                expect(screen.findByTestId(turnOff)).toBeNull();
                host.cloudUnreachable = false;
                await screen.pressByTestIdAsync(create);
            }
            await waitForHomeGovernance(() => expect(screen.findByTestId(turnOff)).not.toBeNull());
            expect(postCount).toBe(retry ? 2 : 1);
            expect(screen.findByTestId(create)).toBeNull();
            expect(screen.findByTestId('session-public-link-copy')).toBeNull();
            expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkHidden'));
            await screen.pressByTestIdAsync(turnOff);
            await answerNativeReview();
            await waitForHomeGovernance(() => {
                expect(host.cloudPublication).toBeNull();
                expect(screen.findByTestId(create)).not.toBeNull();
            });
            await screen.pressByTestIdAsync(create);
            await waitForHomeGovernance(() => {
                expect(host.cloudPublication?.publicShare.id).toBe('replacement-cloud-share');
                expect(screen.findByTestId('session-public-link-copy')).not.toBeNull();
            });
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    it('reopens on the newest Cloud publication and can turn off only the older one', async () => {
        const disconnect = await connectCloudAccount();
        const olderId = 'c4a03e95-f381-4a05-9785-e4e1f06c6fdf';
        const publication = (artifactId: string, id: string, createdAt: number, bodyVersion: number): CloudDesignPreviewPublicationV1 => ({
            publicShare: { id, subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null, useCount: 0,
                isConsentRequired: false, networkOff: false, createdAt, updatedAt: createdAt, keyDerivation: 'fragment_v1' },
            viewerOrigin: CLOUD_ENDPOINT, headerVersion: 1, bodyVersion, dataEncryptionKey: 'YQ==',
            sealedDiscussionKey: null, discussionDataEncryptionKey: null,
        });
        host.cloudPublication = publication(olderId, 'older-cloud-share', 1, 4);
        host.secondCloudPublication = publication(CLOUD_PREVIEW_ID, 'newer-cloud-share', 7200001, 6);
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        const subject = { key: 'cloud-design', list: async () => [{ artifactId: olderId }, { artifactId: CLOUD_PREVIEW_ID }], prepare: async () => null };
        function PreviewLink() {
            const link = useDocumentPublicLinkController({ scope, subject, cloud, enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" />;
        }
        const screen = await renderScreen(<PreviewLink />);
        try {
            const picker = 'document-share-public-link-select';
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('Frozen at version 6');
                expect(screen.findByTestId(picker)).not.toBeNull();
            });
            const olderChoice = `${picker}:${olderId}`;
            await screen.pressByTestIdAsync(picker);
            await waitForHomeGovernance(() => expect(screen.findByTestId(olderChoice)).not.toBeNull());
            await screen.pressByTestIdAsync(olderChoice);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Frozen at version 4'));
            await screen.pressByTestIdAsync('session-public-link-turn-off');
            await answerNativeReview();
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('Frozen at version 6');
                expect(screen.findByTestId(picker)).toBeNull();
                expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
            });
            expect(host.cloudRequests.slice(-2)).toEqual([
                { method: 'DELETE', path: `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${olderId}/older-cloud-share`, accountId: CLOUD_ACCOUNT },
                { method: 'GET', path: `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${olderId}?additionalArtifactId=${CLOUD_PREVIEW_ID}`, accountId: CLOUD_ACCOUNT },
            ]);
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    it.each([false, true])('reconciles a Cloud preview update only when its link is gone (offline: %s)', async offline => {
        const disconnect = await connectCloudAccount();
        const olderId = 'c4a03e95-f381-4a05-9785-e4e1f06c6fdf';
        const publication = (artifactId: string, id: string, createdAt: number, bodyVersion: number): CloudDesignPreviewPublicationV1 => ({
            publicShare: { id, subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null, useCount: 0,
                isConsentRequired: false, networkOff: false, createdAt, updatedAt: createdAt, keyDerivation: 'fragment_v1' },
            viewerOrigin: CLOUD_ENDPOINT, headerVersion: 1, bodyVersion, dataEncryptionKey: 'YQ==',
            sealedDiscussionKey: null, discussionDataEncryptionKey: null,
        });
        host.cloudPublication = publication(olderId, 'older-cloud-share', 1, 4);
        host.secondCloudPublication = publication(CLOUD_PREVIEW_ID, 'newer-cloud-share', 7200001, 6);
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        const subject = { key: 'cloud-design', list: async () => [{ artifactId: olderId }, { artifactId: CLOUD_PREVIEW_ID }], prepare: async () => null };
        const updatePreview = async () => {
            const directory = createAccountServiceDesignPreviewPublicationClient(CLOUD_DESTINATION);
            try {
                const current = await directory.read(CLOUD_PREVIEW_ID);
                if (current) throw new Error('Expected the publication to be absent');
                return { ok: false as const, code: 'public_share_unavailable', reason: 'public_share_unavailable' };
            } catch (error) {
                if (!(error instanceof Error) || !('code' in error) || error.code !== 'cloud_link_destination_unreachable') throw error;
                return { ok: false as const, code: error.code, reason: error.code };
            }
        };
        function PreviewLink() {
            const link = useDocumentPublicLinkController({ scope, subject, cloud, enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" updatePreview={updatePreview} />;
        }
        const screen = await renderScreen(<PreviewLink />);
        try {
            const picker = 'document-share-public-link-select';
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('Frozen at version 6');
                expect(screen.findByTestId(picker)).not.toBeNull();
            });
            if (offline) host.cloudUnreachable = true;
            else host.secondCloudPublication = null;
            await screen.pressByTestIdAsync('document-share-public-link-update-preview');
            await settle();
            expect(Boolean(screen.findByTestId('document-share-public-link-gone'))).toBe(!offline);
            expect(screen.getTextContent()).toContain(offline ? 'Frozen at version 6' : 'Frozen at version 4');
            expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    it('requests the selected Cloud revision only when the owner opens What guests see', async () => {
        const disconnect = await connectCloudAccount();
        host.cloudPublication = {
            publicShare: { id: 'existing-cloud-share', subject: { kind: 'artifact', id: CLOUD_PREVIEW_ID }, expiresAt: null, maxUses: 1,
                useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' },
            viewerOrigin: CLOUD_ENDPOINT, headerVersion: 2, bodyVersion: 6,
            dataEncryptionKey: 'YQ==', sealedDiscussionKey: null, discussionDataEncryptionKey: null,
        };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        const unpublishedPreviewId = 'c4a03e95-f381-4a05-9785-e4e1f06c6fdf';
        const subject = { list: async () => [{ artifactId: unpublishedPreviewId }, { artifactId: CLOUD_PREVIEW_ID }],
            prepare: async () => null };
        function PreviewLink() {
            const link = useDocumentPublicLinkController({ scope, artifactId: CLOUD_PREVIEW_ID, subject, cloud, enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" />;
        }
        const screen = await renderScreen(<PreviewLink />);
        try {
            await settle();
            expect(host.cloudRequests.every(request => !request.path.includes('previewBodyVersion='))).toBe(true);
            expect(screen.getTextContent()).toContain('Frozen at version 6');
            expect(host.cloudRequests.filter(request => request.method === 'GET')).toEqual([{
                path: `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${unpublishedPreviewId}?additionalArtifactId=${CLOUD_PREVIEW_ID}`,
                method: 'GET', accountId: CLOUD_ACCOUNT,
            }]);
            host.cloudPublication = { ...host.cloudPublication!, bodyVersion: 7 };
            await screen.pressByTestIdAsync('document-share-public-link-open-preview');
            await settle();
            expect(host.cloudRequests.filter(request => request.path.includes('previewBodyVersion='))).toEqual([{
                path: `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${CLOUD_PREVIEW_ID}?previewBodyVersion=6`,
                method: 'GET', accountId: CLOUD_ACCOUNT,
            }]);
            expect(diagnosticCodes(screen, 'document-share-public-link-preview-failed')).toEqual(['version-mismatch']);
            expect(screen.getTextContent()).toContain('Frozen at version 6');
            expect(host.publicRequests).toEqual([]);
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    it.each([
        { reason: 'public_share_isolation_unavailable', response: null },
        {
            reason: 'cloud_link_destination_outcome_unknown',
            response: () => new Response(new ReadableStream({
                start(controller) { controller.enqueue(new TextEncoder().encode('{"publicShare":')); },
                pull(controller) { controller.error(new TypeError('Connection closed while reading the response')); },
            })),
        },
        { reason: 'invalid_action_output', response: () => new Response('{"publicShare":') },
        {
            reason: 'quota_exceeded',
            response: () => Response.json({ error: 'quota_exceeded', budget: 'account', limitBytes: 512, usedBytes: 512 }, { status: 413 }),
        },
    ])('reports $reason from Cloud link creation without replaying the POST', async ({ reason, response }) => {
        host.cloudCreateResponse = response;
        const disconnect = await connectCloudAccount();
        const directory = createAccountServiceDesignPreviewPublicationClient(CLOUD_DESTINATION);
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        function PreparedPreviewLink() {
            const link = useDocumentPublicLinkController({ scope, cloud, artifactId: CLOUD_PREVIEW_ID, enabled: false, canManage: true });
            // Fixture addresses the presentation boundary after source freeze and sealing.
            const create = async () => (await directory.publish({
                artifactId: CLOUD_PREVIEW_ID, lookupId: 'cloud-preview-lookup', header: 'YQ==', body: 'YQ==', dataEncryptionKey: 'YQ==',
                expectedOwnerContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(new Uint8Array(32)),
                encryptedDataKey: 'YQ==', hideGuestEmail: true,
            })).publicShare;
            return <DocumentPublicLinkSection link={{ ...link, loaded: true, create }} idPrefix="" />;
        }
        const screen = await renderScreen(<PreparedPreviewLink />);
        try {
            await screen.pressByTestIdAsync('session-public-link-options-create');
            await settle();
            expect(diagnosticCodes(screen, 'session-public-link-mutation-error')).toContain(reason);
            expect(host.cloudRequests).toEqual([{ path: CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1, method: 'POST', accountId: CLOUD_ACCOUNT }]);
            expect(screen.findByTestId('session-public-link-configure')).toBeNull();
            expect(screen.findByTestId('session-public-link-options-create')).not.toBeNull();
            expect(screen.getTextContent()).not.toContain(t('session.collaboration.pane.linkUnavailable'));
        } finally {
            await screen.unmount();
            await disconnect();
        }
    });

    /** Opens the checkout Work's Share sheet through the plugin host, on the frozen preview and link the Home already holds. */
    async function withCheckoutWorkLink(preview: Readonly<Record<string, unknown>>, share: Partial<NonNullable<typeof host.publicShare>>,
        check: (screen: Awaited<ReturnType<typeof renderScreen>>, name: string, reopen: () => Promise<void>) => Promise<void>,
        previewCount = 1, sibling?: Partial<NonNullable<typeof host.publicShare>>) {
        const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
        const { createPluginSurfaceLocalHostHandlers } = await import('@/components/plugins/surfaces/pluginSurfaceLocalHostHandlers');
        const { DESIGN_PLUGIN_ID } = await import('@happier-dev/plugins-design/render-actions');
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const surfaceContext = {
            pluginId: DESIGN_PLUGIN_ID, contributionId: 'design-studio', surfaceId: 'checkout-work',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
            resourceScope: [], diagnostics: [],
        };
        const built = createPluginSurfaceHostApi({ surfaceContext,
            handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext, deviceScope: scope }) });
        const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
        const repo = { kind: 'design_repo_work', presentation: 'share', name: 'Checkout pricing',
            ref: { kind: 'repo', workspaceId: 'pricing', machineId: 'desktop', path: '.happier/designs/pricing/work.json' },
            repoSaveBasis: { files: {}, manifestHash: 'a'.repeat(64) } } as const;
        const { manifest } = await import('@happier-dev/plugins-design');
        const contribution = manifest.contributes?.accountCollections?.find(row => row.id === 'preview-sources');
        if (!contribution) throw new Error('Missing Design Preview collection declaration');
        const { normalized: contract } = preparePluginAccountCollectionContractV1({ pluginId: manifest.id, contribution });
        const previewId = 'wf-1';
        host.document = { header: { kind: 'design_preview.v1', title: repo.name, ...preview }, body: '{}' };
        host.previewAssociationRows = Array.from({ length: previewCount }, (_, index) => {
            const id = index === 0 ? previewId : `preview-${index}`;
            const artifact = storedArtifact(id);
            if (previewCount > 1) host.workflowPublications.set(id, { ...artifact, access: 'owner', updatedAt: index + 1,
                ...projectArtifactStoredKind(deriveArtifactStoredKindV1(host.document.header)) });
            const row = encodePluginCollectionLogicalValueV1({ contract, value: { id, repo: repo.ref },
                isValidLogicalValue: value => value.id === id, encryptionMode: 'plain', writePolicy: null,
                material: null, randomBytes: length => new Uint8Array(length) });
            if (row.status !== 'encoded') throw new Error(row.reason);
            return { rowId: row.rowId, content: row.content, projection: row.projection, revision: 1 };
        });
        host.previewAssociationReads = 0;
        host.publicShare = { id: 'checkout-share', subject: { kind: 'artifact', id: previewId },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', ...share };
        if (sibling) host.siblingPreviewShare = {
            ...host.publicShare, id: 'newer-checkout-share', subject: { kind: 'artifact', id: 'preview-1' }, ...sibling,
        };
        let disposeDesign: (() => Promise<void>) | undefined;
        try {
            await activateWidgetHome();
            vi.useRealTimers();
            disposeDesign = await installDesignForShare();
            host.previewReadRequests = 0;
            host.countPreviewReads = true;
            const open = async () => act(async () => {
                await expect(built.handleRequest({ version: 1, requestId: 'share-checkout', method: 'openResource',
                    payload: repo, surface: surfaceContext })).resolves.toBeNull();
            });
            await open();
            expect(screen.findByTestId('document-share-public-link-controls')).not.toBeNull();
            await check(screen, repo.name, async () => {
                const { Modal } = await import('@/modal');
                await act(async () => { Modal.hideAll(); });
                await open();
            });
        } finally {
            host.countPreviewReads = false;
            built.dispose?.();
            await screen.unmount();
            await disposeDesign?.();
            host.previewAssociationReads = null;
            host.previewAssociationRows = [];
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    }

    it('shows the live checkout Work link when the newer preview link has expired', async () => {
        await withCheckoutWorkLink({}, {}, async screen => {
            await waitForHomeGovernance(() => {
                expect(shownLimit(screen, 'expiry')).not.toBe(t('approvals.status.expired'));
                expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
            });
            await screen.pressByTestIdAsync('session-public-link-turn-off');
            await answerNativeReview();
            await waitForHomeGovernance(() => expect(host.publicShare).toBeNull());
            expect(host.siblingPreviewShare?.id).toBe('newer-checkout-share');
        }, 2, { expiresAt: Date.now() - 1 });
    });

    it('keeps the checkout Work shared after turning off the newest of two live links', async () => {
        await withCheckoutWorkLink({}, {}, async screen => {
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull());
            await screen.pressByTestIdAsync('session-public-link-turn-off');
            await answerNativeReview();
            await waitForHomeGovernance(() => {
                expect(host.siblingPreviewShare).toBeNull();
                expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
            });
            expect(host.publicShare?.id).toBe('checkout-share');
            await screen.pressByTestIdAsync('session-public-link-turn-off');
            await answerNativeReview();
            await waitForHomeGovernance(() => {
                expect(host.publicShare).toBeNull();
                expect(screen.findByTestId('session-public-link-options-create')).not.toBeNull();
            });
        }, 2, {});
    });

    it('can select and turn off the earlier live checkout Work link while keeping the newer one', async () => {
        await withCheckoutWorkLink({}, {}, async screen => {
            const picker = 'document-share-public-link-select';
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker)).not.toBeNull());
            const newer = screen.findByTestId(picker)?.props.accessibilityLabel;
            await screen.pressByTestIdAsync(picker);
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':wf-1')).not.toBeNull());
            await screen.pressByTestIdAsync(picker + ':wf-1');
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId(picker)?.props.accessibilityLabel).not.toBe(newer);
                expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
            });
            expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([]);
            await screen.pressByTestIdAsync('session-public-link-turn-off');
            await answerNativeReview();
            await waitForHomeGovernance(() => {
                expect(host.publicShare).toBeNull();
                expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
            });
            expect(host.siblingPreviewShare?.id).toBe('newer-checkout-share');
        }, 2, {});
    });

    it.each(['limit', 'comments'] as const)('shows a committed Design link %s change while another setting is refused', async first => {
        await withCheckoutWorkLink({}, { commentMode: 'open', maxUses: 50, useCount: 2 }, async screen => {
            const comments = 'document-share-public-link-comments:view_only';
            const limit = 'session-public-link-uses:10';
            const gate = createDeferred<void>();
            await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-public-link-comments')).not.toBeNull());
            expect(shownLimit(screen, 'uses')).toBe(t('shareSheet.publicLink.usesOfMax', { used: 2, max: 50 }));
            const isViewOnly = () => screen.findHostByTestId(comments)?.props.accessibilityState.checked;
            expect(isViewOnly()).toBe(false);
            host.publicUpdateGate = gate.promise;
            try {
                await screen.pressByTestIdAsync(first === 'limit' ? limit : comments);
                await waitForHomeGovernance(() => expect(host.publicShare).toMatchObject(first === 'limit'
                    ? { maxUses: 10, commentMode: 'open' } : { maxUses: 50, commentMode: 'view_only' }));
                host.publicUpdateError = 'public_share_unavailable';
                await screen.pressByTestIdAsync(first === 'limit' ? comments : limit);
                await flushHookEffects();
                await act(async () => { gate.resolve(); });
                await waitForHomeGovernance(() => {
                    expect(shownLimit(screen, 'uses')).toBe(t('shareSheet.publicLink.usesOfMax', {
                        used: 2, max: first === 'limit' ? 10 : 50,
                    }));
                    expect(isViewOnly()).toBe(first === 'comments');
                    expect(host.publicShare?.commentMode).toBe(first === 'comments' ? 'view_only' : 'open');
                });
            } finally {
                host.publicUpdateGate = null;
                host.publicUpdateError = null;
                gate.resolve();
            }
        });
    });

    it.each(['refusal reload last', 'refusal reload first', 'sibling selected'] as const)(
        'keeps the saved Design link limit with %s', async order => {
            const siblingSelected = order === 'sibling selected';
            await withCheckoutWorkLink({}, { commentMode: 'open', maxUses: 50, useCount: 2 }, async screen => {
                const picker = 'document-share-public-link-select';
                const limitLabel = (max: number) => t('shareSheet.publicLink.usesOfMax', { used: 2, max });
                if (siblingSelected) {
                    await waitForHomeGovernance(() => expect(shownLimit(screen, 'uses')).toBe(limitLabel(100)));
                    await screen.pressByTestIdAsync(picker);
                    await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':wf-1')).not.toBeNull());
                    await screen.pressByTestIdAsync(picker + ':wf-1');
                }
                await waitForHomeGovernance(() => expect(shownLimit(screen, 'uses')).toBe(limitLabel(50)));
                const commit = createDeferred<void>();
                const staleRead = createDeferred<void>();
                const readStarted = createDeferred<void>();
                let captured = false;
                host.repositoryStoreRoute = request => {
                    if (captured || request.method !== 'GET' || request.path !== '/v1/public-shares') return undefined;
                    captured = true;
                    const snapshot = Response.json({ publicShares: [host.publicShare, host.siblingPreviewShare].filter(Boolean) });
                    readStarted.resolve();
                    return staleRead.promise.then(() => snapshot);
                };
                const updates = () => host.publicRequests.filter(request => request.method === 'PATCH').length;
                const initialUpdates = updates();
                try {
                    host.publicBeforeUpdateGate = commit.promise;
                    await screen.pressByTestIdAsync('session-public-link-uses:10');
                    await waitForHomeGovernance(() => expect(updates()).toBe(initialUpdates + 1));
                    host.publicBeforeUpdateGate = null;
                    host.publicUpdateError = 'public_share_failed';
                    await screen.pressByTestIdAsync('document-share-public-link-comments:view_only');
                    await readStarted.promise;
                    expect(host.publicShare?.maxUses).toBe(50);
                    host.publicUpdateError = null;
                    if (order === 'refusal reload first') {
                        await act(async () => { staleRead.resolve(); });
                        await flushHookEffects();
                    }
                    if (siblingSelected) {
                        await screen.pressByTestIdAsync(picker);
                        await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':preview-1')).not.toBeNull());
                        await screen.pressByTestIdAsync(picker + ':preview-1');
                        await waitForHomeGovernance(() => expect(shownLimit(screen, 'uses')).toBe(limitLabel(100)));
                    }
                    await act(async () => { commit.resolve(); });
                    await waitForHomeGovernance(() => {
                        expect(host.publicShare?.maxUses).toBe(10);
                        expect(shownLimit(screen, 'uses')).toBe(limitLabel(siblingSelected ? 100 : 10));
                    });
                    await act(async () => { staleRead.resolve(); });
                    await flushHookEffects();
                    expect(shownLimit(screen, 'uses')).toBe(limitLabel(siblingSelected ? 100 : 10));
                } finally {
                    host.repositoryStoreRoute = null;
                    host.publicBeforeUpdateGate = null;
                    host.publicUpdateError = null;
                    commit.resolve();
                    staleRead.resolve();
                }
            }, siblingSelected ? 2 : 1, siblingSelected ? { maxUses: 100 } : undefined);
        },
    );

    it.each(['first commits first', 'second commits first'] as const)(
        'shows both saved Design link settings when the second answer arrives first and the %s', async order => {
            await withCheckoutWorkLink({}, { commentMode: 'open', maxUses: 50, useCount: 2 }, async (screen, _name, reopen) => {
                const comments = 'document-share-public-link-comments:view_only';
                const limit = 'session-public-link-uses:10';
                const gate = createDeferred<void>();
                const limitLabel = (max: number) => t('shareSheet.publicLink.usesOfMax', { used: 2, max });
                const checkSettings = () => {
                    expect(shownLimit(screen, 'uses')).toBe(limitLabel(10));
                    expect(screen.findHostByTestId(comments)?.props.accessibilityState.checked).toBe(true);
                };
                await waitForHomeGovernance(() => expect(shownLimit(screen, 'uses')).toBe(limitLabel(50)));
                const patches = () => host.publicRequests.filter(request => request.method === 'PATCH').length;
                const initialPatches = patches();
                if (order === 'first commits first') host.publicUpdateGate = gate.promise;
                else host.publicBeforeUpdateGate = gate.promise;
                try {
                    await screen.pressByTestIdAsync(limit);
                    await waitForHomeGovernance(() => expect(patches()).toBe(initialPatches + 1));
                    expect(host.publicShare?.maxUses).toBe(order === 'first commits first' ? 10 : 50);
                    host.publicBeforeUpdateGate = null;
                    host.publicUpdateGate = null;
                    await screen.pressByTestIdAsync(comments);
                    await waitForHomeGovernance(() => expect(screen.findHostByTestId(comments)?.props.accessibilityState.checked).toBe(true));
                    await act(async () => { gate.resolve(); });
                    await waitForHomeGovernance(() => expect(host.publicShare).toMatchObject({
                        id: 'checkout-share', maxUses: 10, useCount: 2, commentMode: 'view_only',
                        expiresAt: null, isConsentRequired: false, networkOff: false,
                    }));
                    await waitForHomeGovernance(checkSettings);
                    await reopen();
                    await waitForHomeGovernance(checkSettings);
                    expect(patches()).toBe(initialPatches + 2);
                } finally {
                    host.publicBeforeUpdateGate = null;
                    host.publicUpdateGate = null;
                    gate.resolve();
                }
            });
        },
    );

    it('shows both saved Design link settings when the first answer arrives first and the second commits first', async () => {
        await withCheckoutWorkLink({}, { commentMode: 'open', maxUses: 50, useCount: 2 }, async (screen, _name, reopen) => {
            const comments = 'document-share-public-link-comments:view_only';
            const limit = 'session-public-link-uses:10';
            const first = createDeferred<void>();
            const second = createDeferred<void>();
            const limitLabel = (max: number) => t('shareSheet.publicLink.usesOfMax', { used: 2, max });
            const checkSettings = () => {
                expect(shownLimit(screen, 'uses')).toBe(limitLabel(10));
                expect(screen.findHostByTestId(comments)?.props.accessibilityState.checked).toBe(true);
            };
            await waitForHomeGovernance(() => expect(shownLimit(screen, 'uses')).toBe(limitLabel(50)));
            const updates = () => host.publicRequests.filter(request => request.method === 'PATCH').length;
            const initial = updates();
            host.publicBeforeUpdateGate = first.promise;
            try {
                await screen.pressByTestIdAsync(limit);
                await waitForHomeGovernance(() => expect(updates()).toBe(initial + 1));
                host.publicBeforeUpdateGate = null;
                host.publicUpdateGate = second.promise;
                await screen.pressByTestIdAsync(comments);
                await waitForHomeGovernance(() => expect(host.publicShare).toMatchObject({ maxUses: 50, commentMode: 'view_only' }));
                host.publicUpdateGate = null;
                await act(async () => { first.resolve(); });
                expect(host.publicShare).toMatchObject({ maxUses: 10, commentMode: 'view_only' });
                await act(async () => { second.resolve(); });
                await waitForHomeGovernance(checkSettings);
                await reopen();
                await waitForHomeGovernance(checkSettings);
                expect(updates()).toBe(initial + 2);
            } finally {
                host.publicBeforeUpdateGate = null;
                host.publicUpdateGate = null;
                first.resolve();
                second.resolve();
            }
        });
    });

    it('keeps the selected Work link when the previous link settings update answers late', async () => {
        await withCheckoutWorkLink({}, { commentMode: 'open' }, async screen => {
            const picker = 'document-share-public-link-select';
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker)).not.toBeNull());
            const newer = screen.findByTestId(picker)?.props.accessibilityLabel;
            await screen.pressByTestIdAsync(picker);
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':wf-1')).not.toBeNull());
            await screen.pressByTestIdAsync(picker + ':wf-1');
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker)?.props.accessibilityLabel).not.toBe(newer));

            const response = createDeferred<void>();
            host.publicUpdateGate = response.promise;
            try {
                await screen.pressByTestIdAsync('document-share-public-link-comments:view_only');
                await waitForHomeGovernance(() => expect(host.publicShare?.commentMode).toBe('view_only'));
                await screen.pressByTestIdAsync(picker);
                await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':preview-1')).not.toBeNull());
                await screen.pressByTestIdAsync(picker + ':preview-1');
                await waitForHomeGovernance(() => expect(screen.findByTestId(picker)?.props.accessibilityLabel).toBe(newer));
                await act(async () => { response.resolve(); });
                await flushHookEffects();
                expect(screen.findByTestId(picker)?.props.accessibilityLabel).toBe(newer);
            } finally {
                host.publicUpdateGate = null;
                response.resolve();
            }
        }, 2, {});
    });

    it('keeps the selected Work link when replacement of the earlier link answers late', async () => {
        await withCheckoutWorkLink({}, {}, async screen => {
            const picker = 'document-share-public-link-select';
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker)).not.toBeNull());
            const newer = screen.findByTestId(picker)?.props.accessibilityLabel;
            await screen.pressByTestIdAsync(picker);
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':wf-1')).not.toBeNull());
            await screen.pressByTestIdAsync(picker + ':wf-1');
            await waitForHomeGovernance(() => expect(screen.findByTestId(picker)?.props.accessibilityLabel).not.toBe(newer));

            const response = createDeferred<void>();
            host.publicCreateGate = response.promise;
            try {
                await screen.pressByTestIdAsync('session-public-link-new');
                await screen.pressByTestIdAsync('session-public-link-options-create');
                await waitForHomeGovernance(() => expect(host.publicShare?.id).toBe('share-1'));
                await screen.pressByTestIdAsync(picker);
                await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':preview-1')).not.toBeNull());
                await screen.pressByTestIdAsync(picker + ':preview-1');
                await waitForHomeGovernance(() => expect(screen.findByTestId(picker)?.props.accessibilityLabel).toBe(newer));
                await act(async () => { response.resolve(); });
                await flushHookEffects();
                expect(screen.findByTestId(picker)?.props.accessibilityLabel).toBe(newer);
                await screen.pressByTestIdAsync(picker);
                await waitForHomeGovernance(() => expect(screen.findByTestId(picker + ':wf-1')).not.toBeNull());
                await screen.pressByTestIdAsync(picker + ':wf-1');
                await waitForHomeGovernance(() => expect(screen.findByTestId('session-public-link-url')).not.toBeNull());
            } finally {
                host.publicCreateGate = null;
                response.resolve();
            }
        }, 2, {});
    });

    it('checks for the oldest of 100 preview links in one request', async () => {
        await withCheckoutWorkLink({}, { expiresAt: Date.now() - 1 }, async screen => {
            await waitForHomeGovernance(() => {
                expect(shownLimit(screen, 'expiry')).toBe(t('approvals.status.expired'));
            });
            const counts = {
                linkChecks: host.publicRequests.length,
                previewReads: host.artifactRequests.filter(({ path }) => path === '/v1/artifacts/read').length,
                allRequests: host.previewReadRequests,
            };
            expect(counts).toEqual({ linkChecks: 1, previewReads: 2, allRequests: 4 });
        }, 100);
    });

    it('shows the checkout Work’s expired link and leaves Update enabled without writing anything', async () => {
        await withCheckoutWorkLink({}, { expiresAt: Date.now() - 1 }, async (screen, name) => {
            expect(renderedModalHost.show).toHaveBeenCalledWith(expect.objectContaining({
                chrome: expect.objectContaining({ title: t('shareSheet.documents.shareTitle', { name }) }),
            }));
            await waitForHomeGovernance(() => {
                expect(shownLimit(screen, 'expiry')).toBe(t('approvals.status.expired'));
                expect(screen.findByTestId('document-share-public-link-update-preview')?.props.disabled).toBe(false);
            });
            expect(host.requests).toEqual([]);
            expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([]);
            expect(host.artifactRequests.filter(request => request.method === 'POST' && request.path === '/v1/artifacts')).toEqual([]);
        });
    });

    it.each([
        { choice: 'the link has network off', stored: true, switched: false, networkOff: true },
        { choice: 'the owner just switched network off', stored: false, switched: true, networkOff: true },
        { choice: 'guests may load pictures', stored: false, switched: false, networkOff: false },
    ])('replaces the checkout Work’s link with the same picture loading: $choice', async ({ stored, switched, networkOff }) => {
        await withCheckoutWorkLink({ unsplashPhotoDelivery: 'linked_unsplash' },
            { networkOff: stored, commentMode: 'view_only', commentVisibility: 'everyone' }, async screen => {
                await waitForHomeGovernance(() => expect(screen.findByTestId('session-public-link-new')).not.toBeNull());
                if (switched) await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
                await screen.pressByTestIdAsync('session-public-link-new');
                await screen.pressByTestIdAsync('session-public-link-options-create');
                await waitForHomeGovernance(() => expect(host.publicShare?.id).toBe('share-1'));
                await waitForHomeGovernance(() => expect(screen.findByTestId('session-public-link-url')).not.toBeNull());
                expect(host.publicShare?.networkOff).toBe(networkOff);
                expect(host.publicRequests.find(request => request.method === 'POST')?.body)
                    .toMatchObject({ subject: { kind: 'artifact', id: 'wf-1' }, commentMode: 'view_only', commentVisibility: 'everyone' });
                // The owner reads the same picture loading guests get.
                expect(screen.findByTestId('document-share-public-link-unsplash') === null).toBe(networkOff);
                expect(screen.findByTestId('session-public-link-network-off') === null).toBe(networkOff);
            });
    });

    it('offers the same Cloud connection on the repository Design share entry, until suggestions are off or Cloud hosts the link', async () => {
        const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
        const { createPluginSurfaceLocalHostHandlers } = await import('@/components/plugins/surfaces/pluginSurfaceLocalHostHandlers');
        const { DESIGN_PLUGIN_ID } = await import('@happier-dev/plugins-design/render-actions');
        const previous = resolveSelectedAccountServiceEndpoint();
        await setAccountServiceEndpoint({ url: HAPPIER_CLOUD_ORIGIN, source: 'user' });
        const features = createRootLayoutFeaturesResponse();
        for (const id of ['sharing.public', 'happierCloud.hostLinks', 'happierCloud.suggest'] as const) {
            expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
        }
        await act(async () => primeServerFeaturesSnapshot({ serverId: host.serverId, snapshot: { status: 'ready', features } }));
        const push = vi.mocked(useRouter().push);
        push.mockClear();
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const surfaceContext = {
            pluginId: DESIGN_PLUGIN_ID, contributionId: 'design-studio', surfaceId: 'checkout-work',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
            resourceScope: [], diagnostics: [],
        };
        const built = createPluginSurfaceHostApi({ surfaceContext,
            handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext, deviceScope: scope }) });
        const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
        const repo = { kind: 'design_repo_work', presentation: 'share', name: 'Checkout pricing',
            ref: { kind: 'repo', workspaceId: 'pricing', machineId: 'desktop', path: '.happier/designs/pricing/work.json' },
            repoSaveBasis: { files: {}, manifestHash: 'a'.repeat(64) } } as const;
        const connect = 'document-share-link-connect-cloud';
        try {
            await act(async () => {
                await expect(built.handleRequest({ version: 1, requestId: 'share-checkout', method: 'openResource',
                    payload: repo, surface: surfaceContext })).resolves.toBeNull();
            });
            await waitForHomeGovernance(() => expect(screen.findByTestId(connect)).not.toBeNull());
            await act(async () => storage.getState().applySettingsLocal({ featureToggles: { 'happierCloud.suggest': false } }));
            await waitForHomeGovernance(() => expect(screen.findByTestId(connect)).toBeNull());
            await act(async () => storage.getState().applySettingsLocal({ featureToggles: {} }));
            await waitForHomeGovernance(() => expect(screen.findByTestId(connect)).not.toBeNull());
            const disconnect = await connectCloudAccount();
            try {
                await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-link-destination:cloud')).not.toBeNull());
                expect(screen.findByTestId(connect)).toBeNull();
            } finally { await disconnect(); }
            await waitForHomeGovernance(() => expect(screen.findByTestId(connect)).not.toBeNull());
            await screen.pressByTestIdAsync(connect);
            expect(push).toHaveBeenCalledWith('/settings/account');
        } finally {
            await act(async () => storage.getState().applySettingsLocal({ featureToggles: {} }));
            built.dispose?.();
            await screen.unmount();
            await setAccountServiceEndpoint(previous);
        }
    });

    it('creates a signed-in link for a Design System and explains that joined people keep access', async () => {
        host.document = { header: { kind: 'design_system.v1', title: 'Garden' }, body: '{}' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_system.v1" />);
        await settle();
        // The same-Home switch sits with the people; what turning it off does is said over the live link.
        expect(screen.getTextContent()).toContain(t('shareSheet.documents.signedInLink.off'));
        const toggle = screen.find(node => node.props.testID === 'document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
        await act(async () => { await toggle.props.onValueChange(true); });
        await settle();
        expect(screen.getTextContent()).toContain(t('botTemplates.signedInLinkKeepsAccess'));
        expect(host.signedInRequests.filter(request => request.method === 'POST')).toMatchObject([
            { body: { artifactId: 'wf-1', lookupId: expect.any(String) } },
        ]);
        expect(host.signedInShare?.audience).toBe('signed_in');
        expect(screen.findHostByTestId('document-share-signed-in-link-url')?.props.value).toContain('/share/artifact/');
    });

    it.each([THEME_ARTIFACT_KIND, 'design_preview.v1'])('offers no way to add people to a %s, and keeps the Store and removal', async kind => {
        host.document = { header: { kind, title: 'Garden' }, body: '{}' };
        host.grants = [{ ...ana, accessLevel: 'view' }];
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} name="Garden" />);
        await settle();
        expect(screen.findByTestId('document-share-publish-to-store')).not.toBeNull();
        expect(screen.findAll(node => node.props?.testID === 'document-share-search')).toEqual([]);
        expect(screen.findByTestId('document-share-invite')).toBeNull();
        expect(renderedTestIds(screen, 'document-share-browse:')).toEqual([]);
        expect(renderedTestIds(screen, 'document-share-level:account:ana:')).toEqual([]);
        await screen.pressByTestIdAsync('document-share-remove:account:ana');
        await screen.pressByTestIdAsync('document-share-remove-confirm:account:ana');
        await settle();
        expect(host.grants).toEqual([]);
    });

    it('lists a workflow\'s grants with the document labels and the Team-run rule', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();

        expect(host.requests[0]).toEqual({ method: 'GET' });
        expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
        expect(screen.findByTestId('document-share-grant-team:studio')).not.toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('Can edit');
        expect(text).toContain('Can use');
        expect(text).not.toContain('Can steer');
        // The sharing rules sit behind the sheet's Details row, never as a legend trailing the list.
        expect(text).not.toContain('The team sees every run');
        await screen.pressByTestIdAsync('document-share-help');
        expect(screen.getTextContent()).toContain('The team sees every run');
    });

    it('shows when a shared document reader needs to finish encryption setup', async () => {
        host.grants = [ana, { ...studio, readiness: {
            readyCount: 1,
            pendingCount: 0,
            unavailableCounts: { plain_account: 0, encryption_setup_required: 1, encryption_inconsistent: 0 },
        } }];
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        try {
            await settle();
            expect(screen.findByTestId('document-share-grant-team:studio')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('shareSheet.tasks.readiness.setupRequired'));
        } finally {
            await screen.unmount();
        }
    });

    it('counts only people and Teams with somebody who can open the document', async () => {
        const nobody = { readyCount: 0, pendingCount: 0,
            unavailableCounts: { plain_account: 1, encryption_setup_required: 0, encryption_inconsistent: 0 } };
        host.grants = [{ ...ana, readiness: nobody }, studio];
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        try {
            await settle();
            expect(screen.getTextContent()).toContain(t('shareSheet.tasks.readiness.homeManaged'));
            expect(screen.getTextContent()).toContain(t('shareSheet.documents.audience', { people: 1, teams: 1 }));
        } finally {
            await screen.unmount();
        }
    });

    it('names nothing to wait for once this app has passed on the key to a new recipient', async () => {
        host.receiptPredatesKeys = true;
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        try {
            await settle();
            await startAdding(screen);
            await screen.pressByTestIdAsync('document-share-candidate-team:payments');
            await settle();
            expect(screen.findByTestId('document-share-grant-team:payments')).not.toBeNull();
            expect(screen.getTextContent()).not.toContain(t('shareSheet.tasks.readiness.membersKeysPending', { count: 1 }));
        } finally {
            await screen.unmount();
        }
    });

    it('offers view access for deployment links and removes saved edit and admin grants', async () => {
        const kind = DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1;
        host.document = { header: { kind, title: 'Billing database' }, body: '{}' };
        host.grants = [{ ...ana, accessLevel: 'edit' }, { ...studio, accessLevel: 'admin' }];
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} />);
        try {
            await settle();
            expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
            expect(screen.findByTestId('document-share-grant-team:studio')).not.toBeNull();
            for (const key of ['account:ana', 'team:studio']) {
                expect(screen.findByTestId(`document-share-level:${key}`)).toBeNull();
                expect(screen.findByTestId(`document-share-remove:${key}`)).not.toBeNull();
            }
            expect(screen.getTextContent()).not.toContain(t('shareSheet.documents.levels.canEdit'));
            expect(screen.getTextContent()).not.toContain(t('shareSheet.documents.levels.admin'));

            for (const [key, principal] of [['account:ana', ana.principal], ['team:studio', studio.principal]] as const) {
                await screen.pressByTestIdAsync(`document-share-remove:${key}`);
                await screen.pressByTestIdAsync(`document-share-remove-confirm:${key}`);
                await settle();
                expect(host.requests.at(-1)).toEqual({ method: 'DELETE', body: { artifactId: 'wf-1', principal } });
                expect(screen.findByTestId(`document-share-grant-${key}`)).toBeNull();
            }
            await startAdding(screen);
            await screen.pressByTestIdAsync('document-share-candidate-team:payments');
            await settle();
            expect(host.requests.at(-1)).toEqual({ method: 'PUT',
                body: { artifactId: 'wf-1', principal: { kind: 'team', teamId: 'payments' }, accessLevel: 'view' } });
        } finally {
            await screen.unmount();
        }
    });

    it('changes, adds and removes access only through the Artifact grant Actions', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();

        await screen.pressByTestIdAsync('document-share-level:account:ana');
        // Levels keep one order whatever the adapter or the grant says.
        expect(renderedTestIds(screen, 'document-share-level:account:ana:')).toEqual([
            'document-share-level:account:ana:view', 'document-share-level:account:ana:edit', 'document-share-level:account:ana:admin',
        ]);
        await screen.pressByTestIdAsync('document-share-level:account:ana:admin');
        await settle();
        expect(host.requests.at(-1)).toEqual({ method: 'PUT',
            body: { artifactId: 'wf-1', principal: { kind: 'account', accountId: 'ana' }, accessLevel: 'admin' } });

        await startAdding(screen);
        await screen.pressByTestIdAsync('document-share-candidate-team:payments');
        await settle();
        expect(host.requests.at(-1)).toEqual({ method: 'PUT',
            body: { artifactId: 'wf-1', principal: { kind: 'team', teamId: 'payments' }, accessLevel: 'view' } });
        expect(screen.findByTestId('document-share-grant-team:payments')).not.toBeNull();

        await screen.pressByTestIdAsync('document-share-grant-team:studio');
        await screen.pressByTestIdAsync('document-share-remove:team:studio');
        await screen.pressByTestIdAsync('document-share-remove-confirm:team:studio');
        await settle();
        expect(host.requests.at(-1)).toEqual({ method: 'DELETE',
            body: { artifactId: 'wf-1', principal: { kind: 'team', teamId: 'studio' } } });
        expect(screen.findByTestId('document-share-grant-team:studio')).toBeNull();
    });

    it('protects the required Team access while leaving ordinary grants editable', async () => {
        host.grants = [ana, { ...studio, accessLevel: 'edit', requiredByTeamPolicy: true }];
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={REVIEW_ARTIFACT_KIND_V1} />);
        await settle();

        await screen.pressByTestIdAsync('document-share-grant-team:studio');
        expect(screen.findByTestId('document-share-remove:team:studio')).toBeNull();
        expect(screen.findByTestId('document-share-remove-reason:team:studio')).not.toBeNull();
        await screen.pressByTestIdAsync('document-share-level:team:studio');
        expect(renderedTestIds(screen, 'document-share-level:team:studio:')).toEqual([
            'document-share-level:team:studio:edit', 'document-share-level:team:studio:admin',
        ]);
        await screen.pressByTestIdAsync('document-share-grant-account:ana');
        expect(screen.findByTestId('document-share-remove:account:ana')).not.toBeNull();
        expect(host.requests.every(request => request.method === 'GET')).toBe(true);
    });

    it('lets an administrator edit, add and remove grants without assigning admin', async () => {
        host.access = 'admin';
        host.ownerAccountId = 'document-owner';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();

        await startAdding(screen);
        expect(screen.findByTestId('document-share-candidate-team:payments')).not.toBeNull();
        expect(screen.findByTestId('document-share-public-link')).toBeNull();
        expect([...host.publicRequests, ...host.signedInRequests]).toEqual([]);
        await screen.pressByTestIdAsync('document-share-level:account:ana');
        expect(renderedTestIds(screen, 'document-share-level:account:ana:')).toEqual([
            'document-share-level:account:ana:view', 'document-share-level:account:ana:edit',
        ]);
        await screen.pressByTestIdAsync('document-share-level:account:ana:view');
        await settle();
        expect(host.requests.at(-1)).toEqual({ method: 'PUT',
            body: { artifactId: 'wf-1', principal: { kind: 'account', accountId: 'ana' }, accessLevel: 'view' } });

        await waitForHomeGovernance(async () => {
            await settle();
            expect(screen.findByTestId('document-share-candidate-team:payments')).not.toBeNull();
        });
        await screen.pressByTestIdAsync('document-share-candidate-team:payments');
        await settle();
        expect(screen.findByTestId('document-share-grant-team:payments')).not.toBeNull();
        await screen.pressByTestIdAsync('document-share-grant-team:studio');
        await screen.pressByTestIdAsync('document-share-remove:team:studio');
        await screen.pressByTestIdAsync('document-share-remove-confirm:team:studio');
        await settle();
        expect(screen.findByTestId('document-share-grant-team:studio')).toBeNull();
        expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
    });

    it('clears the controller roster after acknowledged self-revocation', async () => {
        host.access = 'admin';
        host.ownerAccountId = 'document-owner';
        host.revokeOnRemove = true;
        const self = { kind: 'account' as const, accountId: 'owner' };
        host.grants = [{ ...ana, principal: self, accessLevel: 'admin' }, studio];
        const hook = await renderHook(() => useDocumentShareController({ artifactId: 'wf-1',
            scope: { serverId: host.serverId, accountId: 'owner' } }));
        await settle();
        expect(hook.getCurrent().grants).toHaveLength(2);

        await act(async () => { hook.getCurrent().actions.confirmRemove(self); });
        expect(host.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        await act(async () => { hook.getCurrent().actions.requestRemove(self); });
        await act(async () => { hook.getCurrent().actions.confirmRemove({ kind: 'team', teamId: 'studio' }); });
        expect(host.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        await act(async () => { hook.getCurrent().actions.cancelRemove(self); });
        await act(async () => { hook.getCurrent().actions.confirmRemove(self); });
        expect(host.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        await act(async () => { hook.getCurrent().actions.requestRemove(self); });
        await act(async () => { hook.getCurrent().actions.confirmRemove(self); });
        await settle();
        expect(host.access).toBeNull();
        expect(hook.getCurrent().grants).toEqual([]);
        expect(hook.getCurrent().model).toMatchObject({ editable: false, stale: false, owner: null, grants: [], directory: { sections: [] } });
        expect(hook.getCurrent().issue).toMatchObject({ code: 'artifact_access_revoked', retryable: false });
        expect(hook.getCurrent().loading).toBe(false);
    });

    it('replaces the sheet controls with an access-lost state after self-revocation', async () => {
        host.access = 'admin';
        host.ownerAccountId = 'document-owner';
        host.revokeOnRemove = true;
        host.grants = [{ ...ana, principal: { kind: 'account', accountId: 'owner' }, accessLevel: 'admin' }, studio];
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-grant-account:owner');
        await screen.pressByTestIdAsync('document-share-remove:account:owner');
        await screen.pressByTestIdAsync('document-share-remove-confirm:account:owner');
        await settle();

        expect(renderedTestIds(screen, 'document-share-grant-')).toEqual([]);
        expect(renderedTestIds(screen, 'document-share-candidate-')).toEqual([]);
        expect(screen.findByTestId('document-share-public-link')).toBeNull();
        expect(screen.findByTestId('document-share-editor:list:document-share:option:issue')).not.toBeNull();
        expect(screen.findByTestId('document-share-editor:list:document-share:option:read-only')).toBeNull();
    });

    it('shows a recipient the roster without any way to change it', async () => {
        host.access = 'edit';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();

        expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
        expect(screen.findByTestId('document-share-candidate-team:payments')).toBeNull();
        await screen.pressByTestIdAsync('document-share-grant-account:ana');
        expect(screen.findByTestId('document-share-remove:account:ana')).toBeNull();
        expect(screen.findByTestId('document-share-level:account:ana:admin')).toBeNull();
        expect(screen.findByTestId('document-share-public-link')).toBeNull();
        expect([...host.publicRequests, ...host.signedInRequests]).toEqual([]);
    });

    it('copies an address that names the Home the item lives on', async () => {
        await setServerProfileIdentityForUrl(getServerProfileById(host.serverId)!.serverUrl, 'srv_share_sheet_home');
        const writeText = vi.fn(async (_value: string) => undefined);
        vi.stubGlobal('navigator', { ...globalThis.navigator, clipboard: { writeText } });
        try {
            const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" linkPath="/workflows/wf-1" />);
            await settle();
            await screen.pressByTestIdAsync('document-share-copy-link');
            await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/workflows\/wf-1\?serverId=srv_share_sheet_home$/)));
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('copies the link that lets people in, and offers no address nobody new can open once that link is no longer known here', async () => {
        const open = () => renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" linkPath="/artifacts/wf-1" />);
        const screen = await open();
        await settle();
        expect(screen.findByTestId('document-share-copy-link')).not.toBeNull();
        const toggle = screen.find(node => node.props.testID === 'document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
        await act(async () => { await toggle.props.onValueChange(true); });
        await settle();
        expect(screen.findByTestId('document-share-copy-link')).not.toBeNull();
        await screen.unmount();

        const reopened = await open();
        await settle();
        expect(reopened.getTextContent()).toContain(t('shareSheet.documents.signedInLink.on'));
        expect(reopened.findByTestId('document-share-copy-link')).toBeNull();
    });

    it('offers both a guest link and a signed-in link for an ordinary document kind', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        expect(screen.findByTestId('document-share-public-link')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('shareSheet.documents.signedInLink.off'));
        const toggle = screen.find(node => node.props.testID === 'document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
        await act(async () => { await toggle.props.onValueChange(true); });
        await settle();
        expect(host.signedInRequests.filter(request => request.method === 'POST')).toMatchObject([
            { body: { artifactId: 'wf-1', lookupId: expect.any(String) } },
        ]);
        expect(host.signedInShare?.audience).toBe('signed_in');
        // The two links stay separate choices: turning on one leaves the other off.
        expect(host.publicShare).toBeNull();
    });

    it('offers a signed-in link for a design preview and says joined people keep access after it is turned off', async () => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review' }, body: '{}' };
        const guestLink = { id: 'guest-share', subject: { kind: 'artifact' as const, id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 1, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' as const };
        host.publicShare = guestLink;
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_preview.v1" />);
        await settle();
        if (!screen.findByTestId('document-share-pane:link')) await screen.pressByTestIdAsync('document-share-public-link');
        // The link is named for what it opens, and one use is one use.
        const linkText = screen.getTextContent();
        expect(linkText).toContain('Read-only design.');
        expect(linkText).toContain('1 use');
        expect(linkText).not.toContain('Read-only document');
        const toggle = () => screen.find(node => node.props.testID === 'document-share-signed-in-link' && typeof node.props.onValueChange === 'function');
        await act(async () => { await toggle().props.onValueChange(true); });
        await settle();
        expect(host.signedInShare?.audience).toBe('signed_in');
        // Said while the link is on, before the owner turns it off.
        expect(screen.getTextContent()).toContain(t('botTemplates.signedInLinkKeepsAccess'));
        await act(async () => { await toggle().props.onValueChange(false); });
        await answerNativeReview();
        await settle();
        expect(host.signedInRequests.filter(request => request.method === 'DELETE')).toHaveLength(1);
        expect(host.signedInShare).toBeNull();
        expect(host.publicRequests.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(host.publicShare).toEqual(guestLink);
        // The guest link still opens it, so the row is off without saying that only the people above can.
        expect(screen.getTextContent()).not.toContain(t('shareSheet.documents.signedInLink.off'));
    });

    it('offers the owner link creation in the existing share sheet', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();

        expect(servedHome?.requests
            .filter(request => request.method === 'GET' && request.path === '/v1/public-shares')
            .map(request => request.url.searchParams.get('subjectId'))).toEqual(['wf-1']);
        expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([]);
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        expect(screen.findByTestId('session-public-link-options')).not.toBeNull();
    });

    it.each([
        ['workflow-definition.v1', WORKFLOW_DOCUMENT, true],
        ['design_preview.v1', { header: { kind: 'design_preview.v1', title: 'Review' }, body: '{}' }, true],
        ['work-board.v1', { header: { kind: 'work-board.v1', title: 'Launch' }, body: '{}' }, true],
        ['prompt_doc.v2', { header: { kind: 'prompt_doc.v2', title: 'Notes' }, body: '{}' }, true],
        ['markdown', { header: { kind: 'markdown', title: 'Plain notes' }, body: 'Hello' }, false],
    ] as const)('says before a %s link is made whether guests keep this version or read the latest one', async (kind, document, keepsVersion) => {
        host.document = document;
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind={kind} />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-public-link-options')).not.toBeNull());
        const kept = t('shareSheet.publicLink.frozenUntilUpdate'), latest = t('shareSheet.publicLink.latestOnOpen');
        expect(screen.getTextContent()).toContain(keepsVersion ? kept : latest);
        expect(screen.getTextContent()).not.toContain(keepsVersion ? latest : kept);
    });

    it('shows the existing update control on a copied Prompt link', async () => {
        host.document = { header: { kind: 'prompt_doc.v2', v: 1, title: 'Notes' },
            body: JSON.stringify({ v: 1, markdown: 'After', createdAtMs: 1, updatedAtMs: 2 }) };
        const copyId = deriveAccountPrivateArtifactCreateIdentityV1('owner',
            JSON.stringify([PUBLIC_PAGE_ARTIFACT_KIND_V1, 'wf-1']), null).artifactId;
        const header = { kind: PUBLIC_PAGE_ARTIFACT_KIND_V1, v: 1, title: 'Notes' };
        const body = JSON.stringify({ v: 1, of: 'prompt', title: 'Notes', sharedAtMs: 1,
            sections: [{ kind: 'text', markdown: 'Before' }] });
        host.workflowPublications.set(copyId, { ...storedArtifact(copyId, { header, body }),
            ...projectArtifactStoredKind(deriveArtifactStoredKindV1(header)), access: 'owner' });
        host.publicShare = { id: 'prompt-share', subject: { kind: 'artifact', id: copyId }, expiresAt: null, maxUses: null, useCount: 0,
            isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="prompt_doc.v2" />);
        await settle();
        if (!screen.findByTestId('document-share-pane:link')) await screen.pressByTestIdAsync('document-share-public-link');
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-public-link-refresh-workflow')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain(t('shareSheet.publicLink.latestOnOpen'));
        expect(screen.getTextContent()).toContain(t('shareSheet.publicLink.frozenUntilUpdate'));
        await screen.pressByTestIdAsync('document-share-public-link-refresh-workflow');
        await waitForHomeGovernance(() => expect(decodePlainArtifactStoredContent(host.workflowPublications.get(copyId)!.body ?? ''))
            .toMatchObject({ body: expect.stringContaining('After') }));
        expect(host.publicShare?.id).toBe('prompt-share');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('shareSheet.publicLink.updated')));
    });

    it('says on the Link tab that a link with no openings left is over, not on', async () => {
        seedWorkflowPublication({ id: 'used-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: 1, useCount: 1, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('document-share-public-link')?.props.accessibilityLabel)
            .toContain(t('approvals.status.expired')));
    });

    it('shows an existing public link as on before the owner opens its controls', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        expect(screen.findByTestId('document-share-public-link')?.props.accessibilityLabel).toContain('On');
        expect(screen.findByTestId('document-share-public-link-controls')).toBeNull();
    });

    it('opens on People with who can open it, and keeps the link controls on the Link tab', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();

        expect(screen.findByTestId('document-share-tab:people')).not.toBeNull();
        expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
        expect(screen.findByTestId('document-share-summary')).not.toBeNull();
        expect(screen.findByTestId('document-share-pane:link')).toBeNull();
        expect(screen.findByTestId('session-public-link-options')).toBeNull();

        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        expect(screen.findByTestId('session-public-link-options')).not.toBeNull();

        await screen.pressByTestIdAsync('document-share-tab:people');
        await settle();
        expect(screen.findByTestId('document-share-grant-account:ana')).not.toBeNull();
        // The Link pane stays mounted while People shows, so its state survives the switch.
        expect(screen.findByTestId('document-share-pane:link')).not.toBeNull();
    });

    // The Home's public-share routes answer codes outside the Artifact access producer set; only the
    // closed generic cause reaches the owner, never the Home's own string.
    it('presents a refused public-link read through its closed cause only', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        host.publicListError = 'public_share_forbidden';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        expect(diagnosticCodes(screen, 'session-public-link-retry')).toEqual(['public_share_request_failed']);
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkLoadFailed'));
        expect(screen.getTextContent()).not.toContain('public_share_forbidden');
        host.publicListError = null;
        await screen.pressByTestIdAsync('session-public-link-retry-action');
        await settle();
        expect(screen.findByTestId('session-public-link-retry')).toBeNull();
    });

    it('shows the frozen Home revision of an active Design guest link without recreating it', async () => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review' }, body: '{}' };
        host.documentVersion = 14;
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_preview.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        expect(screen.findByTestId('document-share-public-link-update-preview')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Frozen at version 14');
        expect(host.publicRequests.map(request => request.method)).toEqual(['GET']);
    });

    it('says that a finished preview loads linked photos before its first link exists, and lets the link refuse them', async () => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: 'linked_unsplash' }, body: '{}' };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const hook = await renderHook(() => useDocumentPublicLinkController({ scope, artifactId: 'wf-1', enabled: true, canManage: true }));
        await settle();
        expect(hook.getCurrent()).toMatchObject({ publication: null, loaded: true, unsplashPhotoDelivery: 'linked_unsplash' });
        await act(async () => { await hook.getCurrent().create({ isConsentRequired: false, networkOff: true }); });
        expect(host.publicShare).toMatchObject({ networkOff: true });
        await hook.unmount();
    });

    it.each(['embedded', 'linked_unsplash'] as const)('offers to refuse the network of %s photos before the first link', async photos => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: photos }, body: '{}' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_preview.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();

        const photoSwitch = screen.findByTestId('session-public-link-network-off');
        if (photos === 'embedded') {
            expect(photoSwitch).toBeNull();
            return;
        }
        expect(photoSwitch?.props.value).toBe(false);
        await act(async () => { photoSwitch!.props.onValueChange(true); });
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(host.publicShare).toMatchObject({ networkOff: true });
    });

    it('offers the photo network choice again when replacing a finished preview link', async () => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: 'linked_unsplash' }, body: '{}' };
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: true,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="design_preview.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        await screen.pressByTestIdAsync('session-public-link-turn-off');
        await answerNativeReview();
        await settle();
        expect(host.publicShare).toBeNull();

        const networkSwitch = screen.findByTestId('session-public-link-network-off');
        expect(networkSwitch?.props.value).toBe(false);
        await act(async () => { networkSwitch!.props.onValueChange(true); });
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(host.publicShare).toMatchObject({ id: 'share-1', subject: { id: 'wf-1' }, networkOff: true });
    });

    it.each(['embedded', 'linked_unsplash'] as const)('updates a link with its own %s photos and no further question', async photos => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: photos }, body: '{}' };
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const refresh = vi.fn(async () => ({ ok: true as const, result: null }));
        function PreviewLink() {
            const link = useDocumentPublicLinkController({
                scope: { serverId: host.serverId, accountId: 'owner' }, artifactId: 'wf-1', enabled: true, canManage: true,
            });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" updatePreview={refresh} />;
        }
        const screen = await renderScreen(<PreviewLink />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link-update-preview');
        await settle();
        expect(refresh).toHaveBeenLastCalledWith(expect.any(Function), photos);
        expect(screen.findByTestId('document-share-public-link-unsplash') !== null).toBe(photos === 'linked_unsplash');

        const photoSwitch = screen.findByTestId('session-public-link-network-off');
        if (photos === 'embedded') {
            expect(photoSwitch).toBeNull();
        } else {
            expect(photoSwitch?.props.value).toBe(false);
            expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkNetworkOff'));
            await act(async () => { photoSwitch!.props.onValueChange(true); });
            await screen.pressByTestIdAsync('document-share-public-link-update-preview');
            await settle();
            expect(refresh).toHaveBeenLastCalledWith(expect.any(Function), 'embedded');
            expect(screen.findByTestId('session-public-link-network-off')).toBeNull();
            expect(screen.findByTestId('document-share-public-link-unsplash')).toBeNull();
        }
    });

    it('keeps the successful Design preview update when the link list rejects', async () => {
        const updatedAt = Date.UTC(2026, 11, 15, 10, 0);
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: 'embedded' }, body: '{}' };
        host.documentVersion = 4;
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const updatePreview = async () => {
            host.document.header = { ...host.document.header, sourceVersion: 15, frozenAt: updatedAt };
            host.documentVersion = 5;
            host.publicListError = 'public_share_forbidden';
            return { ok: true as const, result: { revision: { headerVersion: 5, bodyVersion: 5 },
                frozen: { at: updatedAt, version: 15 } } };
        };
        function PreviewLink() {
            const link = useDocumentPublicLinkController({ scope, artifactId: 'wf-1', enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" updatePreview={updatePreview} />;
        }
        const screen = await renderScreen(<PreviewLink />);
        const frozenLine = (version: number, at: number) => t('shareSheet.publicLink.frozenAt', {
            version, when: formatWithCachedDateTimeFormatter(at, undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
        });
        await settle();
        expect(screen.getTextContent()).toContain('Frozen at version 4');

        await screen.pressByTestIdAsync('document-share-public-link-update-preview');
        await settle();

        expect(host.publicRequests.map(request => request.method)).toEqual(['GET', 'GET']);
        expect(modal.alert).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain(frozenLine(15, updatedAt));
        expect(screen.findByTestId('session-public-link-retry-action')).not.toBeNull();

        host.publicListError = null;
        await screen.pressByTestIdAsync('session-public-link-retry-action');
        await settle();
        expect(screen.findByTestId('session-public-link-retry')).toBeNull();
        expect(screen.getTextContent()).toContain(frozenLine(15, updatedAt));
    });

    it.each([false, true])('withdraws a revoked Design address after a successful preview update (changed: %s)', async changed => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: 'embedded' }, body: '{}' };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const subject = { key: 'work-1', list: async () => [{ artifactId: 'wf-1' }], prepare: async () => 'wf-1' };
        const hook = await renderHook(() => useDocumentPublicLinkController({ scope, subject, enabled: true, canManage: true }));
        await settle();
        await act(async () => { await hook.getCurrent().create(); });
        const share = hook.getCurrent().publication!;
        const issued = hook.getCurrent().shareUrl;
        expect(issued).toMatch(/#k=/);
        const revision = { headerVersion: 1, bodyVersion: 1 };
        await act(async () => {
            await hook.getCurrent().recordPreviewRefresh(share.id, 'embedded', { publishedVersion: { kind: 'home', revision } });
        });
        expect(hook.getCurrent().shareUrl).toBe(issued);

        host.publicShare = null;
        if (changed) host.documentVersion = 2;
        await act(async () => {
            await hook.getCurrent().recordPreviewRefresh(share.id, 'embedded', {
                publishedVersion: { kind: 'home', revision: changed ? { headerVersion: 2, bodyVersion: 2 } : revision },
            });
        });
        expect(hook.getCurrent().publicationGone).toBe(true);
        expect(hook.getCurrent().publication).toBeNull();
        expect(hook.getCurrent().shareUrl).toBeNull();
    });

    it.each([
        { photos: 'linked_unsplash', action: 'Update' },
        { photos: 'embedded', action: 'Update' },
        { photos: 'linked_unsplash', action: 'Replace' },
    ] as const)('keeps the surviving preview’s $photos photo choice on $action after a failed link read', async ({ photos, action }) => {
        const sourceId = 'wf-1';
        const surviving = 'kept-preview';
        const withdrawn = 'withdrawn-preview';
        const otherPhotos = photos === 'embedded' ? 'linked_unsplash' : 'embedded';
        const work = JSON.stringify({ v: 1, kind: 'design_work.v1', roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [] });
        host.document = { header: { kind: 'design_work.v1', title: 'Garden' }, body: work };
        host.documentBodyVersion = 4;
        await publishHomePreview(withdrawn, sourceId, { kind: 'design_preview.v1', title: 'Garden',
            unsplashPhotoDelivery: otherPhotos, frozenAt: 1, sourceVersion: 1 }, work);
        const withdrawnAssociation = host.previewAssociationRows[0]!;
        const withdrawnCopy = host.workflowPublications.get(withdrawn)!;
        host.workflowPublications.set(withdrawn, { ...withdrawnCopy, updatedAt: 2 });
        host.siblingPreviewShare = { ...host.publicShare!, id: 'withdrawn-link', createdAt: 2, updatedAt: 2 };
        await publishHomePreview(surviving, sourceId, { kind: 'design_preview.v1', title: 'Garden',
            unsplashPhotoDelivery: photos, frozenAt: 1, sourceVersion: 1 }, work);
        host.previewAssociationRows.push(withdrawnAssociation);

        await activateWidgetHome();
        vi.useRealTimers();
        const disposeDesign = await installDesignForShare();
        const screen = await renderScreen(<DocumentShareSheet artifactId={sourceId} kind="design_work.v1" designAlbum={{ photoCount: 3 }} />);
        const picker = 'document-share-public-link-select';
        const update = 'document-share-public-link-update-preview';
        const retry = 'session-public-link-retry-action';
        const photoSwitch = 'session-public-link-network-off';
        try {
            await screen.pressByTestIdAsync('document-share-public-link');
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId(picker)).not.toBeNull();
                expect(screen.findByType(DocumentPublicLinkSection).props.link.publication?.id).toBe('withdrawn-link');
                expect(screen.findByTestId(photoSwitch) !== null).toBe(otherPhotos === 'linked_unsplash');
            });

            host.siblingPreviewShare = null;
            host.repositoryStoreRoute = request => {
                if (request.method !== 'GET' || request.path !== '/v1/public-shares') return undefined;
                const subjectIds = request.url.searchParams.getAll('subjectId');
                if (subjectIds.includes(surviving)) return Response.json({ error: 'public_share_failed' }, { status: 503 });
                return undefined;
            };
            await screen.pressByTestIdAsync(update);
            await waitForHomeGovernance(() => {
                expect(screen.findByTestId('document-share-public-link-gone')).not.toBeNull();
                expect(screen.findByTestId(retry)).not.toBeNull();
                expect(screen.findByType(DocumentPublicLinkSection).props.link.publication?.subject.id).toBe(surviving);
            });

            if (action === 'Replace') {
                await act(async () => screen.changeTextByTestId('document-share-link-question', 'Which photo?'));
                await screen.pressByTestIdAsync('session-public-link-new');
                await screen.pressByTestIdAsync('session-public-link-options-create');
                await waitForHomeGovernance(() => expect(host.publicShare).toMatchObject({ id: 'share-1', subject: { id: surviving } }));
            } else {
                await screen.pressByTestIdAsync(update);
                await waitForHomeGovernance(() => {
                    expect(screen.findByTestId(update)?.props.disabled).toBe(false);
                    expect(host.workflowPublications.get(surviving)?.headerVersion).toBeGreaterThan(1);
                });
            }
            expect(decodePlainArtifactStoredContent(host.workflowPublications.get(surviving)!.header)).toMatchObject({
                unsplashPhotoDelivery: photos, sourceVersion: 4,
            });

            if (action === 'Update') {
                host.repositoryStoreRoute = null;
                await screen.pressByTestIdAsync(retry);
                await waitForHomeGovernance(() => {
                    expect(screen.findByTestId(retry)).toBeNull();
                    expect(screen.findByType(DocumentPublicLinkSection).props.link.unsplashPhotoDelivery).toBe(photos);
                    expect(screen.findByTestId(photoSwitch) !== null).toBe(photos === 'linked_unsplash');
                });
            }
        } finally {
            host.repositoryStoreRoute = null;
            await screen.unmount();
            await disposeDesign();
            host.previewAssociationReads = null;
            host.previewAssociationRows = [];
            recordAccountStoredContentServerRequirements({ serverUrl: HOME_ENDPOINT, requirements: undefined });
        }
    });

    it('keeps the surviving Design address when Update discovers the selected sibling link is gone', async () => {
        vi.useRealTimers();
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: 'embedded' }, body: '{}' };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        const first = { key: 'work-1', list: async () => [{ artifactId: 'wf-1' }], prepare: async () => 'wf-1' };
        const both = { ...first, list: async () => [{ artifactId: 'wf-1' }, { artifactId: 'visual' }] };
        const updatePreview = async () => ({ ok: true as const, result: { revision: { headerVersion: 1, bodyVersion: 1 } } });
        function PreviewLinks({ subject }: { subject: typeof first }) {
            const link = useDocumentPublicLinkController({ scope, subject, enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" updatePreview={updatePreview} />;
        }
        const screen = await renderScreen(<PreviewLinks subject={first} />);
        try {
            const qr = 'session-public-link-qr';
            const picker = 'document-share-public-link-select';
            const create = 'session-public-link-options-create';
            await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId(create))).toBe(true));
            await screen.pressByTestIdAsync(create);
            await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId(qr))).toBe(true));

            host.siblingPreviewShare = { ...host.publicShare!, id: 'sibling-share', subject: { kind: 'artifact', id: 'visual' } };
            await screen.update(<PreviewLinks subject={both} />);
            await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId(picker))).toBe(true));
            await screen.pressByTestIdAsync(picker);
            const sibling = `${picker}:visual`;
            await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId(sibling))).toBe(true));
            await screen.pressByTestIdAsync(sibling);
            await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId(qr))).toBe(false));

            host.siblingPreviewShare = null;
            host.repositoryStoreRoute = request => request.method === 'GET' && request.path === '/v1/public-shares'
                && request.url.searchParams.getAll('subjectId').length > 1
                ? Response.json({ error: 'public_share_failed' }, { status: 503 }) : undefined;
            await screen.pressByTestIdAsync('document-share-public-link-update-preview');
            const retry = 'session-public-link-retry-action';
            await waitForHomeGovernance(() => {
                expect(Boolean(screen.findByTestId('document-share-public-link-gone'))).toBe(true);
                expect(Boolean(screen.findByTestId(retry))).toBe(true);
            });
            expect.soft(Boolean(screen.findByTestId(qr))).toBe(true);
            expect.soft(Boolean(screen.findByTestId('session-public-link-turn-off'))).toBe(true);
            host.repositoryStoreRoute = null;
            await screen.pressByTestIdAsync(retry);
            await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId(qr))).toBe(true));
            expect(Boolean(screen.findByTestId(retry))).toBe(false);
        } finally {
            host.repositoryStoreRoute = null;
            await screen.unmount();
        }
    });

    it.each([false, true])('late answer of a left link: the kept address and the chosen link stay right (gone: %s)', async gone => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: 'embedded' }, body: '{}' };
        host.publicShare = { id: 'share-a', subject: { kind: 'artifact', id: 'wf-1' }, expiresAt: null, maxUses: null, useCount: 0,
            isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        host.siblingPreviewShare = { ...host.publicShare, id: 'share-b', subject: { kind: 'artifact', id: 'visual' } };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        let listGate: Promise<void> | null = null;
        const subject = { key: 'work-1', prepare: async () => 'wf-1',
            list: async () => { await listGate; return [{ artifactId: 'wf-1' }, { artifactId: 'visual' }]; } };
        const hook = await renderHook(() => useDocumentPublicLinkController({ scope, subject, enabled: true, canManage: true }));
        await settle();
        await act(async () => { await hook.getCurrent().selectDesignLink('wf-1'); });
        const creating = hook.getCurrent().create();
        await act(async () => { await creating; });
        const issued = hook.getCurrent().shareUrl;
        expect(issued).toMatch(/#k=/);
        const gate = createDeferred<void>();
        listGate = gate.promise;
        if (gone) host.publicUpdateError = 'public_share_not_found';
        let updating!: Promise<unknown>;
        let selecting!: Promise<void>;
        await act(async () => {
            updating = hook.getCurrent().updateComments({ commentMode: 'view_only' }).then(() => 'saved', () => 'refused');
            selecting = hook.getCurrent().selectDesignLink('visual');
            await updating;
        });
        expect(await updating).toBe(gone ? 'refused' : 'saved');
        await act(async () => { gate.resolve(); await selecting; });
        await settle();
        expect(hook.getCurrent().publication?.id).toBe('share-b');
        expect(hook.getCurrent().loading).toBe(false);
        expect(hook.getCurrent().publicationGone).toBe(false);
        await act(async () => { await hook.getCurrent().selectDesignLink('wf-1'); });
        if (!gone) expect(hook.getCurrent().publication?.commentMode).toBe('view_only');
        expect(hook.getCurrent().shareUrl).toBe(issued);
        await hook.unmount();
    });

    it('uses the frozen Work revision for the label and private-edit count on Home and Cloud', async () => {
        // The host serves its one Artifact; here it is the frozen Home copy the Work's link points at, stamped by its publish.
        const homeCopy = (version: number, at: number) => ({
            header: { kind: 'design_preview.v1', title: 'Review', unsplashPhotoDelivery: 'embedded', sourceVersion: version, frozenAt: at }, body: '{}' });
        host.document = homeCopy(14, Date.UTC(2026, 11, 14, 9, 30));
        host.documentVersion = 4;
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' };
        const scope = { serverId: host.serverId, accountId: 'owner' };
        // The Design plugin's preview list is the boundary here; its Home time only stands in for a copy without a stamp.
        const subject = { key: 'work-1', list: async () => [{ artifactId: 'wf-1', frozen: { at: Date.UTC(2026, 11, 1, 12, 0) } }],
            prepare: async () => null };
        const refresh = vi.fn(async () => {
            // Stands for the Design publish Action, which writes the newly stamped Home copy.
            const at = Date.UTC(2026, 11, 15, 10, 0);
            host.document = homeCopy(17, at);
            host.documentVersion = 5;
            return { ok: true as const, result: { revision: { headerVersion: 5, bodyVersion: 5 }, frozen: { at, version: 17 } } };
        });
        function WorkLink() {
            const link = useDocumentPublicLinkController({ scope, subject, kind: 'design_preview.v1', enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" updatePreview={refresh} workVersion={17} />;
        }
        const text = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) =>
            [...new Set(screen.findAllByTestId(id).flatMap(node => node.findAll(child => typeof child.children[0] === 'string')
                .map(child => child.children.join(''))))].join(' | ');
        const when = (at: number) => formatWithCachedDateTimeFormatter(at, undefined,
            { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        const frozenLine = (version: number, at: number) => t('shareSheet.publicLink.frozenAt', { version, when: when(at) });
        const home = resolveHomeDisplayLabel(getServerProfileById(host.serverId), '');
        const pressUpdate = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
            await screen.pressByTestIdAsync('document-share-public-link-update-preview');
            await settle();
        };
        let screen = await renderScreen(<WorkLink />);
        const homeList = createDeferred<void>();
        const heldHomeList = vi.fn(async () => {
            const response = Response.json({ publicShares: [host.publicShare] });
            await homeList.promise;
            return response;
        });
        try {
            await settle();
            expect(text(screen, 'document-share-public-link-frozen')).toContain(frozenLine(14, Date.UTC(2026, 11, 14, 9, 30)));
            expect(text(screen, 'document-share-public-link-frozen')).toContain(t('shareSheet.publicLink.newerVersions', { count: 3 }));
            expect(text(screen, 'document-share-public-link-served')).toContain(t('shareSheet.publicLink.servedBy', { name: home }));

            host.repositoryStoreRoute = request => request.method === 'GET' && request.path === '/v1/public-shares'
                ? heldHomeList() : undefined;
            await pressUpdate(screen);
            await vi.waitFor(() => expect(heldHomeList).toHaveBeenCalled());
            await screen.pressByTestIdAsync('document-share-public-link-comments:view_only');
            await settle();
            expect(host.publicShare?.commentMode).toBe('view_only');
            host.repositoryStoreRoute = null;
            await act(async () => { homeList.resolve(); });
            await settle();
            expect(refresh).toHaveBeenCalledTimes(1);
            expect(screen.findHostByTestId('document-share-public-link-comments:view_only')?.props.accessibilityState.checked).toBe(true);
            expect(text(screen, 'document-share-public-link-frozen')).toContain(frozenLine(17, Date.UTC(2026, 11, 15, 10, 0)));
            expect(text(screen, 'document-share-public-link-frozen')).not.toContain(t('shareSheet.publicLink.newerVersions', { count: 3 }));

            // Reopening the same link reads the same frozen copy, and the URL stays the one already issued.
            await screen.unmount();
            screen = await renderScreen(<WorkLink />);
            await settle();
            expect(text(screen, 'document-share-public-link-frozen')).toContain(frozenLine(17, Date.UTC(2026, 11, 15, 10, 0)));
            expect(host.publicRequests.filter(request => request.method !== 'GET').map(request => request.method)).toEqual(['PATCH']);
        } finally {
            host.repositoryStoreRoute = null;
            homeList.resolve();
            await screen.unmount();
        }

        const disconnect = await connectCloudAccount();
        // The Cloud Account's own key custody opens the copy Cloud serves; the fixture seals each copy as Cloud holds it.
        const cloudOwner = await createEncryptionFromAuthCredentials({
            token: 'cloud-owner-token', secret: encodeBase64(new Uint8Array(32).fill(23), 'base64url'),
        });
        await accountDirectoryAuthCredentials.set({ endpoint: CLOUD_ENDPOINT, serverIdentityId: CLOUD_IDENTITY },
            { token: `header.${Buffer.from(JSON.stringify({ sub: CLOUD_ACCOUNT })).toString('base64url')}.signature` },
            { retainedContentKey: { publicKey: encodeBase64(cloudOwner.contentDataKey, 'base64'),
                machineKey: encodeBase64(cloudOwner.getContentPrivateKey(), 'base64') } });
        const cloudDataKey = new Uint8Array(32).fill(41);
        const cloudCopy = async (photos: 'linked_unsplash' | 'embedded', stamp?: Readonly<{ version: number; at: number }>) => ({
            header: await new ArtifactEncryption(cloudDataKey).encryptHeader({ kind: 'design_preview.v1', title: 'Review',
                unsplashPhotoDelivery: photos, ...(stamp ? { sourceVersion: stamp.version, frozenAt: stamp.at } : {}) }),
            dataEncryptionKey: encodeBase64(await cloudOwner.encryptEncryptionKey(cloudDataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64'),
        });
        // Cloud first serves a copy frozen before copies carried their facts.
        host.cloudPublication = {
            publicShare: { id: 'existing-cloud-share', subject: { kind: 'artifact', id: CLOUD_PREVIEW_ID }, expiresAt: null, maxUses: null,
                useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' },
            viewerOrigin: CLOUD_ENDPOINT, headerVersion: 1, bodyVersion: 1, sealedDiscussionKey: null, discussionDataEncryptionKey: null,
            ...await cloudCopy('linked_unsplash'),
        };
        const cloud = { key: CLOUD_ACCOUNT, destination: CLOUD_DESTINATION };
        // Home facts a Cloud link must never report: the Home preview is already at version 16.
        const cloudSubject = { key: 'work-1-cloud', list: async () => [{ artifactId: CLOUD_PREVIEW_ID,
            frozen: { at: Date.UTC(2026, 11, 14, 9, 30), version: 16 } }], prepare: async () => null };
        const cloudWrites = [{ version: 15, at: Date.UTC(2026, 11, 13, 8, 0) }, null, { version: 17, at: Date.UTC(2026, 11, 15, 10, 0) }];
        const cloudRefresh = vi.fn(async (_isCurrent: () => boolean, photos: 'linked_unsplash' | 'embedded' | undefined) => {
            if (photos === undefined) throw new Error('Expected the Cloud preview read to report the photo choice');
            const stamp = cloudWrites.shift();
            if (!stamp) {
                return { ok: false as const, code: 'cloud_link_destination_outcome_unknown', reason: 'cloud_link_destination_outcome_unknown',
                    effectAttempted: false };
            }
            // Stands for the Cloud write the real refresh makes; the Cloud server then serves the new copy.
            const bodyVersion = host.cloudPublication!.bodyVersion + 1;
            host.cloudPublication = { ...host.cloudPublication!, bodyVersion, ...await cloudCopy(photos, stamp) };
            return { ok: true as const, result: { publishedVersion: { kind: 'cloud', bodyVersion }, frozen: stamp } };
        });
        function CloudLink() {
            const link = useDocumentPublicLinkController({ scope, subject: cloudSubject, cloud, enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1" updatePreview={cloudRefresh} workVersion={17} />;
        }
        let cloudScreen = await renderScreen(<CloudLink />);
        try {
            await settle();
            // Opening Cloud's sealed copy takes as long as its real decryption does.
            await waitForHomeGovernance(() => expect(text(cloudScreen, 'document-share-public-link-served'))
                .toContain(t('shareSheet.publicLink.servedBy', { name: t('setupOnboarding.relayCloudTitle') })));
            expect(text(cloudScreen, 'document-share-public-link-frozen')).toBe(t('shareSheet.publicLink.frozenAt', { version: 1, when: '' }));

            // The untouched switch keeps Cloud's stored photo choice during a regular Update.
            const photoSwitchId = 'session-public-link-network-off';
            expect(cloudScreen.findByTestId(photoSwitchId)?.props.value).toBe(false);
            await pressUpdate(cloudScreen);
            expect(cloudRefresh).toHaveBeenLastCalledWith(expect.any(Function), 'linked_unsplash');
            expect(cloudScreen.findByTestId(photoSwitchId)).not.toBeNull();
            expect(text(cloudScreen, 'document-share-public-link-frozen')).toContain(frozenLine(15, Date.UTC(2026, 11, 13, 8, 0)));
            expect(text(cloudScreen, 'document-share-public-link-frozen')).toContain(t('shareSheet.publicLink.newerVersions', { count: 2 }));

            // A refused update leaves Cloud's copy; reopened, the sheet still reports it rather than the Home preview.
            await pressUpdate(cloudScreen);
            await cloudScreen.unmount();
            cloudScreen = await renderScreen(<CloudLink />);
            await waitForHomeGovernance(() => expect(text(cloudScreen, 'document-share-public-link-frozen'))
                .toContain(frozenLine(15, Date.UTC(2026, 11, 13, 8, 0))));

            const photoSwitch = cloudScreen.findByTestId(photoSwitchId)!;
            await act(async () => photoSwitch.props.onValueChange(true));
            await pressUpdate(cloudScreen);
            expect(cloudRefresh).toHaveBeenCalledTimes(3);
            expect(cloudRefresh).toHaveBeenLastCalledWith(expect.any(Function), 'embedded');
            expect(cloudScreen.findByTestId(photoSwitchId)).toBeNull();
            expect(text(cloudScreen, 'document-share-public-link-frozen')).toContain(frozenLine(17, Date.UTC(2026, 11, 15, 10, 0)));
            expect(text(cloudScreen, 'document-share-public-link-frozen')).not.toContain(t('shareSheet.publicLink.newerVersions', { count: 2 }));
        } finally {
            await cloudScreen.unmount();
            await disconnect();
        }
    });

    it('lets the owner inspect the typed refusal when a Design preview update fails', async () => {
        host.document = { header: { kind: 'design_preview.v1', title: 'Review' }, body: '{}' };
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        function PreviewLink() {
            const link = useDocumentPublicLinkController({
                scope: { serverId: host.serverId, accountId: 'owner' }, artifactId: 'wf-1', enabled: true, canManage: true,
            });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="design_preview.v1"
                updatePreview={async () => ({ ok: false, code: 'database_transaction_timeout', reason: 'database_transaction_timeout',
                    requestId: 'preview-update-request', effectAttempted: false,
                    failureCause: { phase: 'home.database.transaction', errorClass: 'HttpStatusError',
                        errorCode: 'database_transaction_timeout', httpStatus: 503 } })} />;
        }
        const screen = await renderScreen(<PreviewLink />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link-update-preview');
        await settle();
        const choices = modal.alert.mock.lastCall?.[2];
        const details = choices?.find((choice: { text: string }) => choice.text === t('approvals.technicalDetails'));
        expect(details).toBeDefined();
        details?.onPress();
        expect(modal.alert.mock.lastCall?.[1]).toContain('preview-update-request');
        expect(modal.alert.mock.lastCall?.[1]).toContain('home.database.transaction');
        expect(host.publicRequests.map(request => request.method)).toEqual(['GET']);
    });

    it('names the environment values and the steps with fixed values before issuing the Workflow link', async () => {
        host.document = { ...WORKFLOW_DOCUMENT, body: JSON.stringify({ kind: 'workflow-definition.v1', definition: {
            version: 1, inputs: [], defaults: {}, blocks: [
                { kind: 'step', id: 'ship', name: 'Ship', input: [], result: { kind: 'text' },
                document: { text: 'Ship it', references: [], attachments: [] },
                execution: { environmentVariables: { DEPLOY_TOKEN: 'private-value' } } },
                { kind: 'action', id: 'preview', name: 'Preview tools', actionId: 'sessions.spawn.mcp_servers.preview',
                    input: { directory: { kind: 'literal', value: '/publisher/private' } } },
                { kind: 'action', id: 'recipient', name: 'Run on recipient machine', actionId: 'machines.maintenance.set',
                    input: { machineId: { kind: 'input', name: 'recipientMachine' } } },
            ],
        } }) };
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        await settle();
        expect(screen.findByTestId('document-share-public-link-environment')).not.toBeNull();
        expect(screen.getTextContent()).toContain('DEPLOY_TOKEN');
        expect(screen.getTextContent()).not.toContain('private-value');
        expect(screen.findByTestId('document-share-public-link-fixed-values')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Preview tools');
        expect(screen.getTextContent()).not.toContain('/publisher/private');
        expect(screen.getTextContent()).not.toContain('Run on recipient machine');

        await screen.pressByTestIdAsync('session-public-link-options-guests-see:everyone');
        await screen.pressByTestIdAsync('session-public-link-options-comments:view_only');
        await settle();
        expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([]);
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(host.publicRequests.filter(request => request.method !== 'GET')).toEqual([
            { method: 'POST', body: expect.objectContaining({ commentMode: 'view_only', commentVisibility: 'everyone' }) }]);
        expect(screen.findByTestId('session-public-link-options')).toBeNull();
    });

    it('shows a Workflow Update refusal that arrives after changing comments on the same link', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        const refusal = createDeferred<Response>();
        const heldRead = vi.fn(() => refusal.promise);
        try {
            await settle();
            await screen.pressByTestIdAsync('document-share-public-link');
            await settle();
            host.repositoryStoreRoute = request => request.method === 'GET' && request.path === '/v1/public-shares'
                ? heldRead() : undefined;
            await screen.pressByTestIdAsync('document-share-public-link-refresh-workflow');
            await vi.waitFor(() => expect(heldRead).toHaveBeenCalled());
            await screen.pressByTestIdAsync('document-share-public-link-comments:view_only');
            await vi.waitFor(() => expect(screen.findByTestId('document-share-public-link-guest-comments')).not.toBeNull());
            await settle();
            expect(host.publicShare?.commentMode).toBe('view_only');
            modal.alert.mockClear();
            await act(async () => { refusal.resolve(Response.json({ error: 'public_share_failed' }, { status: 503 })); });
            await vi.waitFor(() => expect(modal.alert).toHaveBeenCalled());
        } finally {
            host.repositoryStoreRoute = null;
            refusal.resolve(Response.json({ error: 'public_share_failed' }, { status: 503 }));
            await screen.unmount();
        }
    });

    it('sets guest comments and what guests see on the existing link through the update Action', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'open', commentVisibility: 'own_and_replies' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link-guests-see:everyone');
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link-comments:view_only');
        await settle();
        expect(host.publicRequests.filter(request => request.method === 'PATCH')).toEqual([
            { method: 'PATCH', body: { artifactId: WORKFLOW_PUBLICATION_ID, commentVisibility: 'everyone' } },
            { method: 'PATCH', body: { artifactId: WORKFLOW_PUBLICATION_ID, commentMode: 'view_only' } },
        ]);
        expect(host.publicShare).toMatchObject({ id: 'existing-share', commentMode: 'view_only', commentVisibility: 'everyone' });
        await screen.pressByTestIdAsync('document-share-public-link-comments:off');
        await settle();
        // With comments off, guests see nothing to choose between.
        expect(screen.findByTestId('document-share-public-link-guests-see')).toBeNull();
    });

    it.each([
        ['an expired', { expiresAt: 1, maxUses: 50, useCount: 2 }, 'session-public-link-expiry:7'],
        ['a used-up', { expiresAt: null, maxUses: 10, useCount: 10 }, 'session-public-link-uses:unlimited'],
    ] as const)('opens %s Workflow link again at the same address, and keeps its value with the reason when refused', async (_name, limits, choice) => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' }, ...limits,
            isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        const values = () => [shownLimit(screen, 'expiry'), shownLimit(screen, 'uses')];
        const before = [limits.expiresAt === null ? t('session.collaboration.pane.linkNeverExpires') : t('approvals.status.expired'),
            t('shareSheet.publicLink.usesOfMax', { used: limits.useCount, max: limits.maxUses })];
        expect(values()).toEqual(before);

        host.publicUpdateError = 'public_share_unavailable';
        await screen.pressByTestIdAsync(choice);
        await settle();
        expect(screen.findByTestId('session-public-link-mutation-error')).not.toBeNull();
        expect(values()).toEqual(before);

        host.publicUpdateError = null;
        await screen.pressByTestIdAsync(choice);
        await settle();
        expect(screen.findByTestId('session-public-link-mutation-error')).toBeNull();
        expect(host.publicShare).toMatchObject({ id: 'existing-share', useCount: limits.useCount,
            ...(limits.expiresAt === null ? { expiresAt: null, maxUses: null } : { maxUses: 50 }) });
        if (limits.expiresAt !== null) expect(host.publicShare?.expiresAt).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
        expect(values()).not.toEqual(before);
        expect(screen.getTextContent()).toContain(t('shareSheet.publicLink.workflowGrants'));
        expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
    });

    it('shows the expiry and uses as plain text to somebody who may not manage the link', async () => {
        host.publicShare = { id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' }, expiresAt: null, maxUses: 25, useCount: 3,
            isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
        function ReadOnlyLink() {
            const link = useDocumentPublicLinkController({ scope: { serverId: host.serverId, accountId: 'owner' }, artifactId: 'wf-1', enabled: false, canManage: false });
            return <DocumentPublicLinkSection link={{ ...link, loaded: true, publication: host.publicShare }} idPrefix="" />;
        }
        const screen = await renderScreen(<ReadOnlyLink />);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('session-public-link-detail')).not.toBeNull());
        const detail = collectNodeText(screen.findHostByTestId('session-public-link-detail')!).join('');
        expect(detail).toContain(t('session.collaboration.pane.linkNeverExpires'));
        expect(detail).toContain(t('shareSheet.publicLink.usesOfMax', { used: 3, max: 25 }));
        expect(screen.findByTestId('session-public-link-expiry')).toBeNull();
        expect(screen.findByTestId('session-public-link-uses')).toBeNull();
    });

    it('explains that a link made before guest comments needs a new link, and keeps comments off', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', commentMode: 'off', commentVisibility: 'own_and_replies' });
        host.publicUpdateError = 'public_share_review_key_required';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link-comments:open');
        await settle();
        expect(screen.findByTestId('document-share-public-link-comments-new-link')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('shareSheet.publicLink.comments.newLinkNeeded'));
        expect(screen.findByTestId('session-public-link-new')).not.toBeNull();
        expect(host.publicShare).toMatchObject({ commentMode: 'off' });
    });

    it('presents a refused access-log read through its closed cause while retaining the public link', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        host.publicAuditError = 'public_share_unavailable';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await screen.pressByTestIdAsync('document-share-public-link-audit');
        await settle();
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkLoadFailed'));
        expect(screen.getTextContent()).not.toContain('public_share_unavailable');
        await openLinkFailureDetails(screen);
        expect(screen.getTextContent().includes(`${t('browserDiagnostics.host.devtools.fields.requestId')}: `)).toBe(true);
        expect(host.publicShare?.id).toBe('existing-share');
    });

    it('says a link turned off elsewhere is gone when its access log is asked for, shows it off, and offers no Retry', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        host.publicShare = null; // turned off on another device while this sheet stays open
        await screen.pressByTestIdAsync('document-share-public-link-audit');
        await settle();
        const text = screen.getTextContent();
        expect(text).toContain(t('shareSheet.publicLink.gone'));
        expect(text).not.toContain(t('session.collaboration.pane.linkLoadFailed'));
        expect(screen.findByTestId('session-public-link-options')).not.toBeNull();
        expect(screen.findByTestId('session-public-link-turn-off')).toBeNull();
        expect(text).not.toContain(t('common.retry'));
    });

    it('keeps an issued Workflow address through visits and settings, then clears it when settings reach a replacement', async () => {
        host.publicAddressRevision = 'initial-address';
        const hook = await renderHook(() => useDocumentPublicLinkController({ artifactId: 'wf-1', kind: 'workflow-definition.v1',
            scope: { serverId: host.serverId, accountId: 'owner' }, enabled: true, canManage: true }));
        await settle();
        await act(async () => { await hook.getCurrent().create(); });
        const issued = hook.getCurrent().shareUrl;
        expect(issued).toMatch(/#k=/);
        host.publicShare = { ...host.publicShare!, useCount: 1, updatedAt: 2 };
        await act(async () => { await hook.getCurrent().refreshWorkflow?.(); });
        expect(hook.getCurrent().shareUrl).toBe(issued);
        expect(hook.getCurrent().publication?.useCount).toBe(1);

        await act(async () => { await hook.getCurrent().updateComments({ commentMode: 'view_only' }); });
        expect(hook.getCurrent().shareUrl).toBe(issued);
        host.publicShare = { ...host.publicShare!, addressRevision: 'replacement-address', updatedAt: 4 };
        await act(async () => { await hook.getCurrent().updateComments({ commentMode: 'off' }); });
        expect(hook.getCurrent().shareUrl).toBeNull();
        await act(async () => { await hook.getCurrent().refreshWorkflow?.(); });
        expect(hook.getCurrent().shareUrl).toBeNull();
    });

    it('withdraws an issued Workflow address when Update finds a replacement with the same share id', async () => {
        const hook = await renderHook(() => useDocumentPublicLinkController({ artifactId: 'wf-1', kind: 'workflow-definition.v1',
            scope: { serverId: host.serverId, accountId: 'owner' }, enabled: true, canManage: true }));
        await settle();
        await act(async () => { await hook.getCurrent().create(); });
        const issued = hook.getCurrent().shareUrl;
        expect(issued).toMatch(/#k=/);
        const initialWrites = host.artifactRequests.filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts');
        await act(async () => { await hook.getCurrent().refreshWorkflow?.(); });
        expect(hook.getCurrent().shareUrl).toBe(issued);

        const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
        host.publicShare = { ...host.publicShare!, expiresAt, updatedAt: 2 };
        await act(async () => { await hook.getCurrent().refreshWorkflow?.(); });
        expect(hook.getCurrent().shareUrl).toBeNull();
        expect(hook.getCurrent().publication).toMatchObject({ id: 'share-1', expiresAt });
        expect(host.artifactRequests.filter(({ method, path }) => method === 'POST' && path === '/v1/artifacts')).toEqual(initialWrites);
    });

    it.each([
        { action: 'Update', id: 'document-share-public-link-refresh-workflow' },
        { action: 'Turn off', id: 'session-public-link-turn-off' },
        { action: 'Access log', id: 'document-share-public-link-audit' },
    ])('clears a withdrawn Workflow address after $action even when the next read fails', async ({ id }) => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        const addressControls = ['session-public-link-copy', 'session-public-link-qr', 'session-public-link-open'];
        const turnOff = 'session-public-link-turn-off';
        const pressAction = async () => {
            await screen.pressByTestIdAsync(id);
            if (id === turnOff) await answerNativeReview();
            await settle();
        };
        try {
            await settle();
            await screen.pressByTestIdAsync('document-share-public-link');
            await screen.pressByTestIdAsync('session-public-link-options-create');
            await settle();
            const issued = host.publicShare;
            expect(issued).not.toBeNull();
            for (const control of [...addressControls, turnOff]) expect(screen.findByTestId(control)).not.toBeNull();

            host.publicListError = 'public_share_failed';
            await pressAction();
            expect(screen.findByTestId('document-share-public-link-gone')).toBeNull();
            for (const control of [...addressControls, turnOff]) expect(screen.findByTestId(control)).not.toBeNull();
            host.publicListError = null;

            host.publicShare = null; // Another device withdrew the link.
            let publicationReads = 0;
            host.repositoryStoreRoute = request => {
                if (request.method !== 'GET' || request.path !== '/v1/public-shares') return undefined;
                if (++publicationReads === 1) return undefined; // The action sees the empty list.
                return Response.json({ error: 'public_share_failed' }, { status: 503 });
            };
            await pressAction();
            expect(screen.findByTestId('document-share-public-link-gone')).not.toBeNull();
            expect(screen.findByTestId('session-public-link-retry-action')).not.toBeNull();
            for (const control of [...addressControls, turnOff]) expect.soft(Boolean(screen.findByTestId(control)), control).toBe(false);

            // Retry can find a replacement. Only addresses issued by this sheet are shown.
            host.repositoryStoreRoute = null;
            host.publicShare = { ...issued!, id: 'replacement-share' };
            await screen.pressByTestIdAsync('session-public-link-retry-action');
            await settle();
            expect(screen.findByTestId('session-public-link-retry-action')).toBeNull();
            expect(screen.findByTestId(turnOff)).not.toBeNull();
            for (const control of addressControls) expect(screen.findByTestId(control)).toBeNull();
        } finally {
            host.repositoryStoreRoute = null;
            await screen.unmount();
        }
    });

    it('shows a Workflow link that was turned off elsewhere as gone when its contents are updated', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        host.publicShare = null;
        await screen.pressByTestIdAsync('document-share-public-link-refresh-workflow');
        await settle();
        expect(screen.getTextContent()).toContain(t('shareSheet.publicLink.gone'));
        expect(screen.findByTestId('session-public-link-options')).not.toBeNull();
        expect(screen.findByTestId('session-public-link-turn-off')).toBeNull();
    });

    it('turning off a link that is already gone leaves it off without an error', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        host.publicShare = null;
        await screen.pressByTestIdAsync('session-public-link-turn-off');
        await answerNativeReview();
        await settle();
        expect(screen.findByTestId('session-public-link-mutation-error')).toBeNull();
        expect(screen.findByTestId('session-public-link-options')).not.toBeNull();
    });

    it('sends an explicit no-end choice from the document share sheet to the Home', async () => {
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await screen.pressByTestIdAsync('session-public-link-expiry:never');
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await waitForHomeGovernance(() => expect(host.publicShare).not.toBeNull());
        expect(host.publicShare?.expiresAt).toBeNull();
        expect(host.publicRequests.find(request => request.method === 'POST')?.body).toMatchObject({ expiresAt: null });
    });

    it('keeps publication off and reports missing Home isolation without suggesting a blind retry', async () => {
        host.publicCreateError = 'public_share_isolation_unavailable';
        const hook = await renderHook(() => useDocumentPublicLinkController({ artifactId: 'wf-1',
            scope: { serverId: host.serverId, accountId: 'owner' }, enabled: true, canManage: true }));
        await settle();
        const failure = await hook.getCurrent().create({ isConsentRequired: true }).catch((error: unknown) => error);
        expect(failure).toMatchObject({ ok: false, errorCode: 'public_share_isolation_unavailable' });
        expect(hook.getCurrent().presentFailure(failure)).toMatchObject({
            code: 'public_share_isolation_unavailable', retryable: false,
        });
        expect(hook.getCurrent().publication).toBeNull();
        expect(hook.getCurrent().shareUrl).toBeNull();
        expect(host.publicShare).toBeNull();

        expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(1);
    });

    it('withdraws the options after a setup refusal and offers Create again when the row is reopened on a repaired Home', async () => {
        host.publicCreateError = 'public_share_isolation_unavailable';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        // A workflow carries no visuals, so there is no network access to switch off.
        expect(screen.findByTestId('session-public-link-network-off')).toBeNull();
        await screen.pressByTestIdAsync('session-public-link-expiry:30');
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();

        expect(screen.findByTestId('session-public-link-mutation-error')).not.toBeNull();
        expect(screen.findByTestId('session-public-link-options')).toBeNull();
        expect(screen.findByTestId('session-public-link-options-create')).toBeNull();
        expect(screen.findByTestId('session-public-link-create')).toBeNull();
        expect(host.publicShare).toBeNull();
        expect(modal.alert).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkUnavailable'));
        expect(screen.getTextContent()).not.toContain(t('session.collaboration.pane.linkUnavailableSetup'));
        await screen.pressByTestIdAsync('session-public-link-mutation-error-details-toggle');
        const detail = screen.findByTestId('session-public-link-mutation-error-details-code')?.props.children;
        expect(detail).toContain(`${t('browserDiagnostics.host.devtools.fields.requestId')}: `);
        expect(detail).toContain(t('session.collaboration.pane.linkUnavailableSetup'));

        // A fresh open owns no remembered refusal: once the Home is set up, Create works again.
        host.publicCreateError = null;
        const reopened = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await reopened.pressByTestIdAsync('document-share-public-link');
        expect(reopened.findByTestId('session-public-link-mutation-error')).toBeNull();
        await reopened.pressByTestIdAsync('session-public-link-expiry:30');
        await reopened.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(reopened.findByTestId('session-public-link-url')).not.toBeNull();
        expect(host.publicShare?.expiresAt).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000);
    });

    it('creates a local fragment link, reads the owner audit and revokes through the canonical Actions', async () => {
        confirmAction.mockClear();
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(confirmAction).not.toHaveBeenCalled();

        const readIssuedUrl = async () => {
            await screen.pressByTestIdAsync('session-public-link-qr');
            await settle();
            const qr = await vi.waitFor(() => {
                const node = screen.findAll((candidate) => typeof candidate.props.data === 'string')[0];
                expect(node).toBeDefined();
                return node!;
            });
            const address = qr.props.data as string;
            await screen.pressByTestIdAsync('session-public-link-qr');
            return address;
        };
        const issuedUrl = await readIssuedUrl();
        const url = new URL(issuedUrl);
        expect(url.origin).toBe('https://document-share-sheet.test');
        expect(url.pathname).toMatch(/^\/s\/[A-Za-z0-9_-]+$/);
        expect(url.hash).toMatch(/^#k=[A-Za-z0-9_-]{43}$/);
        // The field shows where the link leads and nothing on the page holds its key; Copy still copies the whole link.
        expect(screen.findByTestId('session-public-link-url')?.props.children).toBe(`document-share-sheet.test${url.pathname}#k=•••••`);
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain(url.hash.slice(3));
        const writeText = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { ...globalThis.navigator, clipboard: { writeText } });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        await screen.pressByTestIdAsync('session-public-link-copy');
        await settle();
        expect(writeText).toHaveBeenCalledWith(issuedUrl);
        const created = host.publicRequests.find((request) => request.method === 'POST')!;
        expect(created.body).toMatchObject({ subject: { kind: 'artifact', id: WORKFLOW_PUBLICATION_ID }, keyDerivation: 'fragment_v1' });
        expect(JSON.stringify(host.publicRequests)).not.toContain(url.hash.slice(3));
        expect(created.body).not.toHaveProperty('encryptedDataKey');
        await screen.pressByTestIdAsync('document-share-grant-account:ana');
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        expect(await readIssuedUrl()).toBe(issuedUrl);
        host.documentVersion = 2;
        host.document = { header: { ...WORKFLOW_DOCUMENT.header, revision: { headerVersion: 2, bodyVersion: 2 } },
            body: WORKFLOW_DOCUMENT.body.replace('Saved prompt', 'Revised prompt') };
        expect(decodePlainArtifactStoredContent(host.workflowPublications.get(WORKFLOW_PUBLICATION_ID)!.body!))
            .toMatchObject({ body: expect.stringContaining('Saved prompt') });
        await screen.pressByTestIdAsync('document-share-public-link-refresh-workflow');
        await vi.waitFor(() => expect(decodePlainArtifactStoredContent(host.workflowPublications.get(WORKFLOW_PUBLICATION_ID)!.body!))
            .toMatchObject({ body: expect.stringContaining('Revised prompt') }));
        expect(await readIssuedUrl()).toBe(issuedUrl);
        await screen.pressByTestIdAsync('document-share-public-link-audit');
        await settle();
        expect(screen.findByTestId('document-share-public-link-visit:visit-1')).not.toBeNull();

        confirmAction.mockClear();
        await screen.pressByTestIdAsync('session-public-link-turn-off');
        expect(host.publicShare).not.toBeNull();
        await answerNativeReview();
        await waitForHomeGovernance(async () => {
            await settle();
            expect(host.publicShare).toBeNull();
        });
        expect(confirmAction).not.toHaveBeenCalled();
        await waitForHomeGovernance(() => expect(host.publicShare).toBeNull());
        await settle();
        expect(screen.findByTestId('session-public-link-url')).toBeNull();
        expect(screen.findByTestId('session-public-link-options')).not.toBeNull();
        expect(host.publicRequests.some(request => request.method === 'DELETE')).toBe(true);
    });

    it.each(['text', 'binary'] as const)('restricts the public link for saved %s HTML without changing the document when issuance fails', async (storage) => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        host.publicCreateError = 'public_share_failed';
        host.binaryHtml = storage === 'binary';
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
        await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await vi.waitFor(() => expect(host.publicRequests.some(request => request.method === 'POST')).toBe(true));
        await settle();
        expect(JSON.parse(host.document.body).requestedCapabilities).toEqual({ network: 'open' });
        expect(host.documentUpdates).toEqual([]);
        expect(host.publicRequests.find(request => request.method === 'POST')?.body).toMatchObject({ networkOff: true });
        expect(host.publicShare).toBeNull();
        expect(screen.findByTestId('session-public-link-mutation-error')).not.toBeNull();
        expect(JSON.parse(host.document.body).files['index.html']).toBeDefined();
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(2);
        expect(host.documentUpdates).toEqual([]);
    });

    it('refreshes a changed saved network consequence and requires another user confirmation before issuance', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify(artifactHtmlBundleFromBodyV1('<p>Saved visual</p>')) };
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        host.document = { ...host.document, body: JSON.stringify({ ...JSON.parse(host.document.body), requestedCapabilities: { network: 'open' } }) };
        host.documentVersion += 1;
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
        expect(screen.findByTestId('session-public-link-mutation-error')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkNetworkCount', { count: 1, total: 1 }));
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(host.publicShare).not.toBeNull();
        expect(host.networkAtPublicCreate).toEqual([{ network: 'open' }]);
    });

    it('keeps confirmation current across content edits and reordered equivalent network origins', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'),
                requestedCapabilities: { networkOrigins: ['https://one.example.test', 'https://two.example.test'] } }) };
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        host.document = { ...host.document, body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Edited visual</p>'),
            requestedCapabilities: { networkOrigins: ['https://two.example.test', 'https://one.example.test'] } }) };
        host.documentVersion += 1;
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(host.publicShare).not.toBeNull();
        expect(host.documentUpdates).toEqual([]);
        expect(host.networkAtPublicCreate).toEqual([{ networkOrigins: ['https://two.example.test', 'https://one.example.test'] }]);
    });

    it('does not offer issuance as no-network when the saved binary HTML bytes are unavailable', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        host.binaryHtml = true;
        host.blobUnavailable = true;
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-retry')).not.toBeNull());
        expect(screen.findByTestId('session-public-link-options-create')).toBeNull();
        expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
        expect(host.documentUpdates).toEqual([]);
    });

    it.each(['locally', 'on another device'])('reflects a Workflow link turned off %s while the preview is unavailable', async (where) => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' });
        host.workflowBodyUnavailable = true;
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        try {
            await screen.pressByTestIdAsync('document-share-public-link');
            await vi.waitFor(() => expect(screen.findByTestId('session-public-link-retry')).not.toBeNull());
            expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull();
            expect(screen.findByTestId('session-public-link-new')).toBeNull();
            expect(screen.findByTestId('document-share-public-link-refresh-workflow')).toBeNull();
            if (where === 'locally') {
                await screen.pressByTestIdAsync('session-public-link-turn-off');
                await answerNativeReview();
                await vi.waitFor(() => expect(host.publicShare).toBeNull());
            } else {
                host.publicShare = null;
                await screen.pressByTestIdAsync('session-public-link-retry-action');
            }
            await vi.waitFor(() => expect(screen.findByTestId('session-public-link-turn-off')).toBeNull());
            await vi.waitFor(() => expect(screen.findByTestId('session-public-link-retry')).not.toBeNull());
            expect(screen.findByTestId('session-public-link-options')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('retries a failed list and can turn off the listed visual link when the preview bytes fail', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify(artifactHtmlBundleFromBodyV1('<p>Saved visual</p>')) };
        host.binaryHtml = true;
        host.blobUnavailable = true;
        host.publicListError = 'public_share_failed';
        host.publicShare = { id: 'existing-visual-link', subject: { kind: 'artifact', id: 'visual' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', networkOff: false };
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        try {
            await screen.pressByTestIdAsync('document-share-public-link');
            await vi.waitFor(() => expect(screen.findByTestId('session-public-link-retry-action')).not.toBeNull());
            expect(screen.findByTestId('session-public-link-turn-off')).toBeNull();

            host.publicListError = null;
            await screen.pressByTestIdAsync('session-public-link-retry-action');
            await vi.waitFor(() => expect(screen.findByTestId('session-public-link-turn-off')).not.toBeNull());
            expect(screen.findByTestId('session-public-link-retry')).not.toBeNull();
            await screen.pressByTestIdAsync('session-public-link-turn-off');
            await answerNativeReview();
            await vi.waitFor(() => expect(host.publicShare).toBeNull());
        } finally {
            await screen.unmount();
        }
    });

    it('can issue a signed-in link when the anonymous preview bytes are unavailable', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        host.binaryHtml = true;
        host.blobUnavailable = true;
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        const blobReads = () => host.artifactRequests.filter(request => request.method === 'GET'
            && request.path.endsWith(`/blobs/${binaryBlobId()}`)).length;
        try {
            // Both list owners settle on initial open. Only anonymous sharing needs the saved HTML resource.
            await vi.waitFor(() => {
                expect(host.publicRequests.filter(request => request.method === 'GET')).toHaveLength(1);
                expect(host.signedInRequests.filter(request => request.method === 'GET')).toHaveLength(1);
                expect(blobReads()).toBeGreaterThan(0);
            });
            await settle();
            expect(blobReads()).toBe(1);
            const toggle = screen.find(node => node.props.testID === 'document-share-signed-in-link'
                && typeof node.props.onValueChange === 'function');
            await act(async () => { await toggle.props.onValueChange(true); });
            await vi.waitFor(() => expect(host.signedInShare?.audience).toBe('signed_in'));
            expect(host.signedInRequests.filter(request => request.method === 'POST')).toHaveLength(1);
            expect(blobReads()).toBe(1);
            expect(host.publicShare).toBeNull();
            await screen.pressByTestIdAsync('document-share-public-link');
            expect(screen.findByTestId('session-public-link-retry')).not.toBeNull();
            expect(screen.findByTestId('session-public-link-options-create')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('the Share confirmation restricts the link without invoking the saved-copy update Action', async () => {
        host.settings.actionsSettingsV1 = { v: 1, actions: {
            'artifact.update': { approvalRequiredSurfaces: ['ui'] },
        } };
        await activateWidgetHome();
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        let acknowledge: (() => void) | undefined;
        host.documentUpdateGate = new Promise<void>(resolve => { acknowledge = resolve; });
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        try {
            await settle();
            await screen.pressByTestIdAsync('document-share-public-link');
            await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
            await screen.pressByTestIdAsync('session-public-link-options-create');
            await vi.waitFor(() => expect(host.publicShare).not.toBeNull());
            expect(host.publicShare?.networkOff).toBe(true);
            expect(host.documentUpdates).toEqual([]);
            expect(JSON.parse(host.document.body).requestedCapabilities).toEqual({ network: 'open' });
            expect(host.approvalArtifacts.size).toBe(0);
            expect(confirmAction).not.toHaveBeenCalled();
        } finally { acknowledge?.(); await screen.unmount(); }
    });

    it('blocks network-on confirmation after saved binary networking becomes unavailable and cannot fake an off preparation', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        host.binaryHtml = true;
        const { DocumentPublicLinkSection } = await import('./DocumentPublicLinkSection');
        let link: ReturnType<typeof useDocumentPublicLinkController> | undefined;
        function PublicLink() {
            link = useDocumentPublicLinkController({ artifactId: 'visual', kind: 'html',
                scope: { serverId: host.serverId, accountId: 'owner' }, enabled: true, canManage: true });
            return <DocumentPublicLinkSection link={link} idPrefix="" kind="html" />;
        }
        const screen = await renderScreen(<PublicLink />);
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-options')).not.toBeNull());
        host.documentVersion += 1;
        host.document = { ...host.document,
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Changed saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        host.blobUnavailable = true;
        await act(async () => { await link!.reload(); });
        await vi.waitFor(() => expect(screen.findHostByTestId('session-public-link-options-create')?.props.accessibilityState).toMatchObject({ disabled: true }));
        expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
        await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-mutation-error')).not.toBeNull());
        expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
        expect(host.documentUpdates).toEqual([]);
        expect(JSON.parse(host.document.body).requestedCapabilities).toEqual({ network: 'open' });
    });

    it('generic Artifact approval issues the restricted link once and preserves binary content after refusal', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { networkOrigins: ['https://api.example.test'] } }) };
        host.binaryHtml = true;
        host.publicCreateError = 'public_share_failed';
        const artifactId = await createGenericArtifactApproval();
        expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
        const card = await renderArtifactApprovalCard(artifactId);
        let acknowledge: (() => void) | undefined;
        host.documentUpdateGate = new Promise<void>(resolve => { acknowledge = resolve; });
        try {
            expect(card.getTextContent()).toContain('https://api.example.test');
            expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
            await act(async () => { card.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
            await card.pressByTestIdAsync('approval-prompt-approve');
            await waitForHomeGovernance(async () => expect((await readStoredApproval(artifactId)).status).not.toBe('open'));
            expect(openedQuestions()).toEqual([]);
            expect(host.publicRequests.find(request => request.method === 'POST')?.body).toMatchObject({ networkOff: true });
            expect(host.documentUpdates).toEqual([]);
            expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(1);
            expect(host.publicShare).toBeNull();
            expect([...host.approvalArtifacts.values()]).toHaveLength(1);
            expect(host.approvalUpdateIds.every(id => id === artifactId)).toBe(true);
            expect(host.artifactRequests.filter(request => request.method === 'POST')
                .every(request => request.home === 'home' && request.accountId === 'owner')).toBe(true);
            host.publicCreateError = null;
            showModal.mockClear();
            // A settled request keeps only its compact receipt (ddbce367980): another press sends the recorded
            // answer again (c5f37089ad2). It asks for no network review and creates nothing.
            const failed = await readStoredApproval(artifactId);
            expect(failed.actionArgs).toBeNull();
            const retry = await renderHook(() => useApprovalDecisionHandler({ id: artifactId, header: null }, failed, '', host.serverId));
            try {
                let handled: boolean | undefined;
                await act(async () => { handled = await retry.getCurrent()('approve'); });
                expect(handled).toBe(true);
                expect(showModal).not.toHaveBeenCalled();
                expect(host.documentUpdates).toEqual([]);
                expect([...host.approvalArtifacts.values()]).toHaveLength(1);
                expect((await readStoredApproval(artifactId)).status).toBe(failed.status);
                // A failed original approval retains its outcome; another human press cannot reissue it.
                expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(1);
                expect(host.networkAtPublicCreate).toEqual([{ networkOrigins: ['https://api.example.test'] }]);
            } finally { await retry.unmount(); }
        } finally { acknowledge?.(); await card.unmount(); }
    });

    it('generic Artifact approval refuses an unreviewed widening of the network consequence', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'),
                requestedCapabilities: { network: 'none' } }) };
        const artifactId = await createGenericArtifactApproval();
        const card = await renderArtifactApprovalCard(artifactId);
        try {
            host.document = { ...host.document, body: JSON.stringify({ ...JSON.parse(host.document.body), requestedCapabilities: { network: 'open' } }) };
            host.documentVersion += 1;
            expect(card.getTextContent()).toContain('0 of 1 included visuals can contact other sites');
            await card.pressByTestIdAsync('approval-prompt-approve');
            await waitForHomeGovernance(() => expect(modal.alert.mock.lastCall?.[1]).toContain(t('approvals.staleFailure')));
            expect((await readStoredApproval(artifactId)).status).toBe('open');
            expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
            expect(JSON.parse(host.document.body).requestedCapabilities).toEqual({ network: 'open' });
            // The card now shows what the link would load, so the next press approves that.
            await waitForHomeGovernance(() => expect(card.getTextContent()).toContain('1 of 1 included visuals can contact other sites'));
            await waitForHomeGovernance(() => expect(card.findHostByTestId('approval-prompt-approve')?.props.accessibilityState).toMatchObject({ disabled: false }));
            await card.pressByTestIdAsync('approval-prompt-approve');
            await waitForHomeGovernance(() => expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(1));
        } finally { await card.unmount(); }
    });

    it('shows and approves the Workflow environment and fixed values its link exposes in one card', async () => {
        const workflow = (environmentVariables: Record<string, string>) => ({ ...WORKFLOW_DOCUMENT, body: JSON.stringify({
            kind: 'workflow-definition.v1', definition: { version: 1, inputs: [], defaults: {}, blocks: [
                { kind: 'step', id: 'ship', name: 'Ship', input: [], result: { kind: 'text' },
                    document: { text: 'Ship it', references: [], attachments: [] }, execution: { environmentVariables } },
                { kind: 'action', id: 'preview', name: 'Preview tools', actionId: 'sessions.spawn.mcp_servers.preview',
                    input: { directory: { kind: 'literal', value: '/publisher/private' } } },
            ] } }) });
        host.document = workflow({ DEPLOY_TOKEN: 'private-value' });
        const artifactId = await createGenericArtifactApproval();
        const card = await renderArtifactApprovalCard(artifactId);
        try {
            expect(card.getTextContent()).toContain('DEPLOY_TOKEN');
            expect(card.getTextContent()).toContain('Preview tools');
            expect(card.getTextContent()).not.toContain('private-value');
            host.document = workflow({ DEPLOY_TOKEN: 'private-value', SIGNING_KEY: 'another-value' });
            host.documentVersion += 1;
            await card.pressByTestIdAsync('approval-prompt-approve');
            await waitForHomeGovernance(() => expect(card.getTextContent()).toContain('SIGNING_KEY'));
            expect((await readStoredApproval(artifactId)).status).toBe('open');
            expect(host.publicRequests.some(request => request.method === 'POST')).toBe(false);
        } finally { await card.unmount(); }
    });

    it('a waived public-link Action does not acquire an unrelated document-update approval', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        host.settings.actionsSettingsV1 = { v: 1, actions: {
            'artifact.update': { approvalRequiredSurfaces: ['agent'] },
        }, approvalWaivedSurfaces: { 'artifact.public_link.create': ['agent'] } };
        await activateWidgetHome();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const result = await createDefaultActionExecutor().execute('artifact.public_link.create', {
            artifactId: 'visual', networkOff: true,
        }, { surface: 'agent', serverId: host.serverId, expectedAccountId: 'owner', actionRequestId: 'waived-agent-share' });
        expect(host.approvalArtifacts.size).toBe(0);
        expect(result).toMatchObject({ ok: true, result: { publicShare: { networkOff: true } } });
        expect(host.documentUpdates).toEqual([]);
        expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(1);
        expect(JSON.parse(host.document.body).requestedCapabilities).toEqual({ network: 'open' });
    });

    it('generic Artifact approval restricts the public link and publishes once without a document update', async () => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        const artifactId = await createGenericArtifactApproval(true);
        const card = await renderArtifactApprovalCard(artifactId);
        try {
            expect(card.getTextContent()).toContain(`${t('session.sharing.expiresIn')} ${t('session.sharing.days7')}`);
            const issuedAfter = Date.now();
            await act(async () => { card.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
            await card.pressByTestIdAsync('approval-prompt-approve');
            await waitForHomeGovernance(async () => expect((await readStoredApproval(artifactId)).status).not.toBe('open'));
            expect(host.approvalArtifacts.size).toBe(1);
            expect(openedQuestions()).toEqual([]);
            expect(host.documentUpdates).toEqual([]);
            expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(1);
            expect(JSON.parse(host.document.body).requestedCapabilities).toEqual({ network: 'open' });
            expect(host.publicShare?.networkOff).toBe(true);
            expect(host.publicRequests.find(request => request.method === 'POST')?.body).not.toHaveProperty('expiresAt');
            expect(host.publicShare?.expiresAt).toBeGreaterThanOrEqual(issuedAfter + 7 * 86_400_000);
            expect(host.publicShare?.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);
            expect(host.approvalUpdateIds.every(id => id === artifactId)).toBe(true);
            expect(confirmAction).not.toHaveBeenCalled();
        } finally { await card.unmount(); }
    });

    it.each(['left', 'refused'] as const)('generic Artifact approval preserves the saved policy and original request when its card is %s', async (outcome) => {
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 },
            body: JSON.stringify({ ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'), requestedCapabilities: { network: 'open' } }) };
        const artifactId = await createGenericArtifactApproval();
        const card = await renderArtifactApprovalCard(artifactId);
        try {
            if (outcome === 'left') {
                await act(async () => { card.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
                await card.unmount();
                expect(host.documentUpdates).toEqual([]);
            } else {
                host.publicCreateError = 'public_share_failed';
                await act(async () => { card.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
                await card.pressByTestIdAsync('approval-prompt-approve');
                await waitForHomeGovernance(async () => expect((await readStoredApproval(artifactId)).status).not.toBe('open'));
                expect(host.documentUpdates).toEqual([]);
            }
            if (outcome === 'left') {
                expect((await readStoredApproval(artifactId)).status).toBe('open');
                expect(host.approvalUpdateIds).toEqual([]);
            } else {
                expect((await readStoredApproval(artifactId)).status).not.toBe('open');
                expect(host.approvalUpdateIds.every(id => id === artifactId)).toBe(true);
            }
            expect(host.publicRequests.filter(request => request.method === 'POST')).toHaveLength(outcome === 'left' ? 0 : 1);
            expect(JSON.parse(host.document.body).requestedCapabilities).toEqual({ network: 'open' });
            expect(host.approvalArtifacts.size).toBe(1);
        } finally { await card.unmount(); }
    });

    it('offers reading the saved widget Artifact without implying permission to open the widget on a shared Board', async () => {
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'visual', name: 'Metric',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Metric' } } },
            inputs: { fields: [] }, inputSchema: { type: 'object' }, provenance: { source: { kind: 'authored' } } });
        const header = buildWidgetDefinitionArtifactHeaderV1(definition);
        host.document = { header, body: JSON.stringify(definition) };
        const screen = await renderScreen(<DocumentShareSheet artifactId={definition.id} kind={WIDGET_DEFINITION_ARTIFACT_KIND_V1} />);
        await settle();
        await screen.pressByTestIdAsync('document-share-level:team:studio');
        const view = screen.findByTestId('document-share-level:team:studio:view');
        expect(view).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('shareSheet.levels.canView'));
        await screen.pressByTestIdAsync('document-share-help');
        expect(screen.getTextContent()).toContain('Only its owner can open this widget.');
        expect(host.requests.filter(request => request.method !== 'GET')).toEqual([]);
    });

    it.each([false, true])('restricts a saved typed visual public link (additive fields: %s) without changing its definition', async additive => {
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'visual', name: 'Metric',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, networkOverride: { network: 'open' },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Metric' } } },
            inputs: { fields: [] }, inputSchema: { type: 'object' }, provenance: { source: { kind: 'authored' } } });
        host.document = { header: buildWidgetDefinitionArtifactHeaderV1(definition), body: JSON.stringify(additive
            ? { ...definition, futureDisplayField: 1, provenance: { ...definition.provenance, futureDisplayField: 1 },
                sizeDeclaration: { ...definition.sizeDeclaration, futureDisplayField: 1 } }
            : definition) };
        const originalBody = host.document.body;
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="widget-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await vi.waitFor(() => expect(host.publicShare).not.toBeNull());
        await settle();
        expect(host.document.body).toBe(originalBody);
        expect(host.documentUpdates).toEqual([]);
        expect(host.publicShare?.networkOff).toBe(true);
    });

    it.each(['root', 'body'] as const)('refuses network-off preparation before washing a private saved definition selection at %s', async position => {
        const definition = WidgetDefinitionV1Schema.parse({ v: 1, id: 'visual', name: 'Private metric',
            sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' }, networkOverride: { network: 'open' },
            body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Metric' } } },
            inputs: { fields: [] }, inputSchema: { type: 'object' }, provenance: { source: { kind: 'authored' } } });
        const privateInput = { service: { pluginId: 'com.acme.cloud', localId: 'cloud' }, accountId: 'private-selection' };
        const stored = position === 'root' ? { ...definition, futureInput: privateInput }
            : { ...definition, body: { ...definition.body, futureInput: privateInput } };
        host.document = { header: buildWidgetDefinitionArtifactHeaderV1(definition), body: JSON.stringify(stored) };
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="widget-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-mutation-error')).not.toBeNull());
        expect(host.documentUpdates).toEqual([]);
        expect(host.publicShare).toBeNull();
        expect(JSON.parse(host.document.body)).toEqual(stored);
    });

    it('preserves the saved HTML effective policy when the confirmed link keeps network access', async () => {
        const bundle = { ...artifactHtmlBundleFromBodyV1('<p>Saved visual</p>'),
            requestedCapabilities: { networkOrigins: ['https://api.example.com'] } };
        host.document = { header: { kind: 'html', title: 'Saved visual', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 }, body: JSON.stringify(bundle) };
        const screen = await renderScreen(<DocumentShareSheet artifactId="visual" kind="html" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await settle();
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkNetworkCount', { count: 1, total: 1 }));
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await settle();
        expect(JSON.parse(host.document.body)).toEqual(bundle);
        expect(host.documentUpdates).toEqual([]);
        expect(host.publicShare).not.toBeNull();
    });

    it.each(['ask-first', 'allowed'] as const)('honors explicit %s revoke policy through the current native confirmation owner', async policy => {
        host.settings.actionsSettingsV1 = policy === 'ask-first' ? { v: 1, actions: {
            'artifact.public_link.revoke': { approvalRequiredSurfaces: ['ui'] },
        } } : { v: 1, actions: {}, approvalWaivedSurfaces: { 'artifact.public_link.revoke': ['ui'] } };
        await activateWidgetHome();
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', networkOff: false });
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        confirmAction.mockClear();
        await screen.pressByTestIdAsync('session-public-link-turn-off');
        await settle();
        expect(confirmAction).not.toHaveBeenCalled();
        expect(host.publicShare?.id ?? null).toBe(policy === 'ask-first' ? 'existing-share' : null);
        expect(host.publicRequests.some(request => request.method === 'DELETE')).toBe(policy === 'allowed');
        expect(host.approvalArtifacts.size).toBe(0);
        if (policy === 'ask-first') await answerNativeReview();
        await waitForHomeGovernance(() => expect(host.publicShare).toBeNull());
        expect(host.publicRequests.filter(request => request.method === 'DELETE')).toHaveLength(1);
    });

    it('retains a refused revoke in the shared card and clears it when the next revoke succeeds', async () => {
        seedWorkflowPublication({ id: 'existing-share', subject: { kind: 'artifact', id: 'wf-1' },
            expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false,
            createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1', networkOff: false });
        host.publicDeleteError = 'public_share_forbidden';
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();
        await screen.pressByTestIdAsync('document-share-public-link');
        await screen.pressByTestIdAsync('session-public-link-turn-off');
        await answerNativeReview();
        await settle();
        expect(diagnosticCodes(screen, 'session-public-link-mutation-error')).toEqual(['public_share_request_failed']);
        expect(screen.getTextContent()).not.toContain('public_share_forbidden');
        expect(host.publicShare?.id).toBe('existing-share');
        expect(modal.alert).not.toHaveBeenCalled();
        host.publicDeleteError = null;
        await screen.pressByTestIdAsync('session-public-link-turn-off');
        await answerNativeReview();
        await settle();
        expect(screen.findByTestId('session-public-link-mutation-error')).toBeNull();
        expect(host.publicShare).toBeNull();
    });

    it('tells a profile owner that secret values never travel', async () => {
        host.grants = [];
        host.document = PROFILE_DOCUMENT;
        const screen = await renderScreen(<DocumentShareSheet artifactId="profile-1" kind="launch-profile.v1" />);
        await settle();

        expect(host.requests[0]).toEqual({ method: 'GET' });
        await screen.pressByTestIdAsync('document-share-help');
        expect(screen.getTextContent()).toContain('Presets refer to Saved Secrets; their values never travel.');
    });

    it('keeps the sheet explaining itself when this device cannot reach document sharing', async () => {
        // An older Home without the grant routes.
        host.grantStatus = 404;
        const screen = await renderScreen(<DocumentShareSheet artifactId="wf-1" kind="workflow-definition.v1" />);
        await settle();

        expect(screen.findByTestId('document-share-grant-account:ana')).toBeNull();
        expect(screen.findByTestId('document-share-candidate-team:payments')).toBeNull();
        expect(screen.findByTestId('document-share-editor:list:document-share:option:issue')).not.toBeNull();
    });
});
