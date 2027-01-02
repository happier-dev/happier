import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import {
  openArtifactManagerRevisionPartV1,
  openArtifactPrivateRevisionMetadata,
  readArtifactRevisionDetailsFrameV1,
  openPlainArtifactRevisionDetailsV1,
  sealArtifactPrivateRevisionMetadata,
} from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ARTIFACT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { DISCUSSION_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/idsV1';
import { materializeWorkflowAcceptedSnapshotV1, preparePrivateWorkflowRunStartV1, WorkflowRunAcceptedContextV1Schema } from '@happier-dev/protocol/workflows';
import { ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { CREW_UPDATE_ACTION_ID_V1, CREW_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import * as artifactEncryption from '@/api/encryption';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { readActiveMachineId, readMachineRegistration, updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { z } from 'zod/mini';

import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';

import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, decodePlainArtifactStoredContent,
  encodeBase64, decodeBase64, signAccountContentKeyBindingV1, computeContentPublicKeyFingerprint,
  sealEncryptedDataKeyEnvelopeV1, createWorkflowDefinitionActions,
  workflowDefinitionArtifactSharingAdapterV1, readLaunchProfileArtifactV1,
  launchProfileArtifactSharingAdapterV1, prepareArtifactWorkspaceFileV1 } from '@happier-dev/protocol';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListPageV1';
import { ArtifactReturnedV1Schema, readArtifactReturnedV1, readReturnedBodyVersionV1, type ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { ArtifactActionOutputSchemasV1, STORAGE_INVENTORY_READ_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealPublicShareDataKeyV1 } from '@happier-dev/protocol/crypto/publicShareEncryptedDataKeyEnvelopeV0';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { ArtifactBlobWriteV1Schema, type ArtifactBlobReadResponseV1 } from '@happier-dev/protocol';
import { decryptWithDataKeyResult, decryptWithDataKey, encryptWithDataKey } from '@/api/encryption';
import { createCliArtifactActions } from '@/session/actions/artifactActions';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createCliInboxReadAction } from '@/session/actions/inboxActions';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readDeploymentAuthorizationFailure } from '@/deployments/deploymentAuthorizationFailure';
import { projectDeploymentFailure } from '@/deployments/deploymentFailure';
import { normalizeActionExecuteResult, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionHttpError';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';

import { ArtifactEncryptionMaterialUnavailableError, createAccountArtifactStore, createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore, encodeAccountArtifactListCursor, projectRequesterReviewArtifactKey, type ArtifactRequestAuthorizationHeaders } from './accountArtifactStore';
import { createArtifactOwnerRecipientFixture, readArtifactMutationKind, readCarrierMutation } from './accountArtifactStore.testkit';
import { openResourceDataKeyEnvelope } from '@/api/encryption/resourceDataKey';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { buildHomeHubArtifactIdV1, createHomeHubArtifactPortV1 } from '@happier-dev/protocol/home';
import { buildWidgetDefinitionArtifactHeaderV1, createWidgetDefinitionArtifactPortV1, createWidgetSurfaceArtifactPortV1, flattenWidgetLayoutWidgetsV1,
  readWidgetDefinitionArtifactSummaryV1, WidgetDefinitionV1Schema, type WidgetDefinitionDraftV1 } from '@happier-dev/protocol/widgets';
import { readArtifactPublicNetworkPolicyV1 } from '@happier-dev/protocol/sharing/public-viewer';
import { createActionExecutor, type V2SessionRecord } from '@happier-dev/protocol';
import { createArtifactAccessActionsV1 } from '@happier-dev/protocol/actions/executor/artifactAccessActions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkBoardV1, buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { createRoleSourceReaderV1, prepareAccountRoleArtifactDeletionV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { ArtifactAccessRecipientCensusResponseV1Schema, ArtifactReadBatchInputV1Schema, ArtifactReadBatchResponseV1Schema, ArtifactReadHeadersBatchInputV1Schema,
  ArtifactReadHeadersBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1, CanvasEditAcceptTransportInputV1Schema,
  DOC_EDIT_PROPOSAL_HTTP_PATHS_V1, DocEditAcceptTransportInputV1Schema } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { sealResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createAccountSealCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { readCurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import { createDefaultPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema, ServiceHealthNoticeSourceV1Schema, projectAccountNoticeInboxItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createStablePluginNotificationsService } from '@/plugins/runtime/invocation/services/notifications';
import { DeploymentEnvironmentHealthAggregateV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionSharedMetadataV1,
  SessionMetadataOwnerPatchV1Schema }
  from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

function artifactRevisionHttpData<T extends { bodyVersion: number }>(url: string, inventory: { revisions: T[]; retentionCount: number }) {
  const version = /\/revisions\/(\d+)$/.exec(url)?.[1];
  return version ? inventory.revisions.find(row => row.bodyVersion === Number(version)) : inventory;
}

// The ordinary-Artifact Home fixtures below expose Account "owner" with no legacy Role settings.
// Keep the real Role deletion policy even when a scenario only reads or restores an Artifact.
function fixtureArtifactDeletionGuard(store: Parameters<typeof createCliArtifactActions>[0]['store']) {
  return async ({ artifactId, signal }: Parameters<Parameters<typeof createCliArtifactActions>[0]['beforeDelete']>[0]) => {
    signal?.throwIfAborted();
    await prepareAccountRoleArtifactDeletionV1({ artifactId, accountId: 'owner', rawSettings: {},
      readTargetArtifactKind: async () => {
        const artifact = await store.read(artifactId, { signal, includeSharedAudience: false });
        signal?.throwIfAborted();
        return typeof artifact?.header.kind === 'string' ? artifact.header.kind : undefined;
      },
    });
  };
}

const { mockDelete, mockGet, mockPatch, mockPost, mockPut, mockRequest, sealingHome } = vi.hoisted(() => ({
  sealingHome: { currentness: undefined as undefined | (() => Promise<unknown>) },
  mockDelete: vi.fn(),
  mockGet: vi.fn(),
  mockPatch: vi.fn(),
  mockPost: vi.fn(),
  mockPut: vi.fn(),
  mockRequest: vi.fn(),
}));

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  // Once a test signs the owner in with e2ee custody (ownerCredentials), the fixture Home answers that owner's seal currentness.
  const get = async (url: string, config?: unknown) => sealingHome.currentness && new URL(url).pathname === '/v1/account/encryption/currentness'
    ? { status: 200, data: await sealingHome.currentness() } : await mockGet(url, config);
  return { ...actual, default: Object.assign(actual.default.create(), actual.default, { delete: mockDelete, get, patch: mockPatch, post: mockPost, put: mockPut, request: mockRequest }) };
});
vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  // Preserve the harness-owned temporary Account paths for real Action composition.
  return { ...actual, configuration: { ...actual.configuration, apiServerUrl: 'http://127.0.0.1:24599' } };
});

const accountToken = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const OWNER_TOKEN = accountToken('owner');
const SEALING_HOME_ID = 'srv_artifact_home';

/** The fixture Home names itself to the credential that asks. */
function homeNamesItself() {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
    features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: SEALING_HOME_ID } } })));
}

/** The fixture Home names itself to these credentials and serves their own signed X-Wing recipient. */
function sealAtHome<T extends Parameters<typeof createAccountSealCurrentnessFixture>[0]>(credentials: T): T {
  homeNamesItself();
  let reply: Promise<unknown> | undefined;
  sealingHome.currentness = () => (reply ??= createAccountSealCurrentnessFixture(credentials, SEALING_HOME_ID));
  return credentials;
}

/** e2ee custody as a signed-in device holds it: the content key pair and its X-Wing content root. */
function deviceCustody(machineKey: Uint8Array) {
  return { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey), contentRoot: deriveAccountContentRootV2(machineKey) };
}

/** The signed-in owner. */
function ownerCredentials(mode: 'plain' | 'e2ee', machineKey: Uint8Array, token = OWNER_TOKEN) {
  return mode === 'plain' ? { token, encryption: null } : sealAtHome({ token, encryption: deviceCustody(machineKey) });
}

/** Opens a key envelope as its holder's device does, whichever suite sealed it. */
async function openEnvelopeAs(encryption: Parameters<typeof openResourceDataKeyEnvelope>[0]['credentials']['encryption'], envelope: unknown,
  purpose: 'artifact' | 'artifact-provenance' = 'artifact') {
  return await openResourceDataKeyEnvelope({ credentials: { encryption }, dataEncryptionKey: String(envelope), purpose });
}

describe('createAccountArtifactStore', () => {
  it('reads an opted-in Account continuation through one authorized Action request', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const page = { items: [{ id: 'design', kind: 'artifactOldVersions', storedSizeBytes: 97, trimPreviewBytes: 47,
      createdAt: null, viewerMayTrim: true, location: { kind: 'artifact', artifactId: 'design' } }], nextCursor: 'next-page' };
    const requests: unknown[] = [];
    mockGet.mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
      requests.push({ path: new URL(url).pathname, cursor: new URL(url).searchParams.get('cursor'),
        accept: config?.headers?.Accept });
      return { status: 200, data: { page } };
    });
    const store = createAccountArtifactStore({ credentials: { token, encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const executor = createActionExecutor({ artifactAction: createCliArtifactActions({
      store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null,
    }) });
    const result = await executor.execute(STORAGE_INVENTORY_READ_ACTION_ID_V1, { cursor: 'previous-page', rowsOnly: true },
      { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' } });
    expect(requests).toEqual([{ path: '/v1/artifacts/storage/usage', cursor: 'previous-page',
      accept: 'application/vnd.happier.storage-inventory-page+json' }]);
    expect(result).toMatchObject({ ok: true, result: { page } });
  });

  it.each([
    [400, 'invalid_storage_inventory_cursor'],
    [404, 'discussion_not_found'],
    [503, 'storage_size_out_of_range'],
  ] as const)('preserves the Home storage refusal %s %s through the CLI Action', async (status, error) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    mockGet.mockResolvedValue({ status, data: { error } });
    const store = createAccountArtifactStore({ credentials: { token, encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const executor = createActionExecutor({ artifactAction: createCliArtifactActions({
      store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null,
    }) });
    await expect(executor.execute(STORAGE_INVENTORY_READ_ACTION_ID_V1,
      { scope: { kind: 'discussion', discussionId: 'discussion' }, cursor: 'previous-page' },
      { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' } }))
      .resolves.toMatchObject({ ok: false, errorCode: error, error });
  });

  it.each(['update', 'delete'] as const)('opens only the necessary encrypted Crew content for %s through its CLI Action', async operation => {
    const artifactId = 'delivery-crew';
    const expectedRevision = { headerVersion: 4, bodyVersion: 7 };
    const revision = { headerVersion: 5, bodyVersion: 8 };
    const publishedAs = { indexUrl: 'https://store.example.test', listingId: 'published-delivery' };
    const crew = CrewArtifactV1Schema.parse({ name: 'Delivery', members: [{ rowId: 'review', label: 'Reviewer', as: 'subagent', job: 'Review' }] });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(13);
    const credentials = { token, encryption: { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) } };
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode: 'e2ee' });
    if (key.mode !== 'e2ee') throw new Error('Expected the encrypted fixture');
    const encode = (value: unknown) => Buffer.from(encryptWithDataKey(value, key.dataKey)).toString('base64');
    const header = encode({ ...buildCrewArtifactHeaderV1(crew), publishedAs });
    const body = encode({ body: JSON.stringify(crew) });
    const storedHeader = { id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
      publicAudience: 'none', dataEncryptionKey: key.dataEncryptionKey, header, ...expectedRevision, seq: 1, createdAt: 1, updatedAt: 2 };
    const reads: string[] = [];
    const writes: string[] = [];
    let savedHeader: unknown;
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/access/recipients')) {
        return { status: 200, data: ArtifactAccessRecipientCensusResponseV1Schema.parse({
          artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
          dataEncryptionKey: key.dataEncryptionKey, callerDataEncryptionKey: key.dataEncryptionKey, recipients: [],
        }) };
      }
      expect(path).toBe(`/v1/artifacts/${artifactId}`);
      reads.push('document');
      return { status: 200, data: { ...storedHeader, body } };
    });
    mockPost.mockImplementation(async (url: string, input: unknown) => {
      if (new URL(url).pathname === '/v1/artifacts/read') {
        expect(ArtifactReadHeadersBatchInputV1Schema.parse(input)).toEqual({ artifactIds: [artifactId], projection: 'headers' });
        reads.push('header');
        return { status: 200, data: ArtifactReadHeadersBatchResponseV1Schema.parse({ projection: 'headers',
          items: [{ artifactId, ok: true, artifact: storedHeader }] }) };
      }
      expect(new URL(url).pathname).toBe(`/v1/artifacts/${artifactId}`);
      writes.push('update');
      const wire = ArtifactJsonUpdateHttpInputV1Schema.parse(input);
      expect([wire.expectedHeaderVersion, wire.expectedBodyVersion]).toEqual([4, 7]);
      if (!wire.header) throw new Error('Crew update did not send its header');
      savedHeader = decryptWithDataKey(Buffer.from(wire.header, 'base64'), key.dataKey);
      return { status: 200, data: { success: true, ...revision } };
    });
    mockDelete.mockImplementation(async (url: string) => {
      expect(new URL(url).pathname).toBe(`/v1/artifacts/${artifactId}/revision/4/7`);
      writes.push('delete');
      return { status: 200, data: {} };
    });
    const decrypt = vi.spyOn(artifactEncryption, 'decryptWithDataKey');
    try {
      const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'e2ee' });
      const executor = createActionExecutor({ artifactAction: createCliArtifactActions({
        store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null,
      }) });
      const actionId = operation === 'update' ? CREW_UPDATE_ACTION_ID_V1 : CREW_DELETE_ACTION_ID_V1;
      const result = await executor.execute(actionId, { crewId: artifactId, expectedRevision,
        ...(operation === 'update' ? { crew: { ...crew, name: 'Revised delivery' } } : {}),
      }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId } });
      expect(result).toMatchObject(operation === 'update' ? { ok: true, result: { crewId: artifactId, revision } }
        : { ok: true, result: { deleted: true } });
      if (operation === 'update') expect(savedHeader).toMatchObject({ title: 'Revised delivery', publishedAs });
      const opened = decrypt.mock.calls.map(([bytes]) => Buffer.from(bytes).toString('base64'));
      expect({ reads, writes, openedHeaders: opened.filter(cipher => cipher === header).length,
        openedBodies: opened.filter(cipher => cipher === body).length }).toEqual({
        reads: [operation === 'update' ? 'document' : 'header'], writes: [operation],
        openedHeaders: 1, openedBodies: operation === 'update' ? 1 : 0,
      });
    } finally {
      decrypt.mockRestore();
    }
  });

  it.each(['plain', 'e2ee'] as const)('reads selected %s Review headers through the CLI Action in one batch without opening bodies', async mode => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(32).fill(13);
    const credentials = { token, encryption: mode === 'plain' ? null : { type: 'dataKey' as const, machineKey,
      publicKey: x25519.getPublicKey(machineKey) } };
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const encode = (value: unknown) => key.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : Buffer.from(encryptWithDataKey(value, key.dataKey)).toString('base64');
    const rows = ['review-a', 'review-b'].map(id => ({ id, ownerAccountId: 'owner', access: 'owner' as const,
      encryptionMode: mode, publicAudience: 'none' as const, dataEncryptionKey: key.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encode({ kind: 'review.v1', title: `Title ${id}` }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2 }));
    mockGet.mockImplementation(async () => { throw new Error('Selected titles must not read documents or inventory'); });
    mockPost.mockImplementation(async (url: string, body: unknown) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts/read');
      const input = ArtifactReadHeadersBatchInputV1Schema.parse(body);
      return { status: 200, data: ArtifactReadHeadersBatchResponseV1Schema.parse({ projection: 'headers',
        items: input.artifactIds.map(artifactId => {
          const artifact = rows.find(row => row.id === artifactId);
          return artifact ? { artifactId, ok: true, artifact }
            : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
        }) }) };
    });
    let currentMode: 'plain' | 'e2ee' = mode;
    const getAccountEncryptionMode = vi.fn(async () => currentMode);
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode });
    const artifactAction = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    const executor = createActionExecutor({ artifactAction });
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    expect(await executor.execute('artifact.list', { artifactIds: ['review-a', 'missing', 'review-b'] }, context))
      .toMatchObject({ ok: true, result: { items: [
        { artifactId: 'review-a', header: { title: 'Title review-a' } },
        { artifactId: 'review-b', header: { title: 'Title review-b' } },
      ] } });
    expect(mockPost.mock.calls.map(call => call[1])).toEqual([{ artifactIds: ['review-a', 'missing', 'review-b'], projection: 'headers' }]);
    expect(mockGet).not.toHaveBeenCalled();
    expect(await executor.execute('artifact.list', { artifactIds: [] }, context)).toMatchObject({ ok: true, result: { items: [] } });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(getAccountEncryptionMode).toHaveBeenCalledTimes(1);
    currentMode = mode === 'plain' ? 'e2ee' : 'plain';
    await expect(store.readHeaders(['review-a', 'review-b'], { prepareRecipients: false })).resolves.toMatchObject([
      { status: 'rejected', reason: { code: 'artifact_account_mode_mismatch' } },
      { status: 'rejected', reason: { code: 'artifact_account_mode_mismatch' } },
    ]);
    expect(getAccountEncryptionMode).toHaveBeenCalledTimes(2);
    mockPost.mockResolvedValueOnce({ status: 409, data: { error: 'artifact_content_unavailable' } });
    const unavailable = await store.readHeaders(['review-a', 'review-b'], { prepareRecipients: false });
    expect(unavailable).toMatchObject([
      { status: 'rejected', reason: { code: 'artifact_encryption_material_unavailable' } },
      { status: 'rejected', reason: { code: 'artifact_encryption_material_unavailable' } },
    ]);
    mockPost.mockResolvedValueOnce({ status: 404, data: { error: 'not_found' } });
    await expect(store.readHeader('review-a', { prepareRecipients: false })).rejects.toMatchObject({ code: 'artifact_read_unavailable' });
  });

  it('reads a filtered Discussion storage page as an Account-authorized agent', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const input = {
      scope: { kind: 'discussion', discussionId: 'discussion' },
      kinds: ['discussionAttachments'], sort: 'size_desc', cursor: 'previous-page',
    } as const;
    const inventory = { totalBytes: 17, artifactLimitBytes: null, unmeasuredKinds: [],
      byKind: { artifacts: 0, pluginArtifacts: 0, discussionAttachments: 17, accountPets: 0, pluginCollections: 0 },
      kinds: { discussionAttachments: { storedSizeBytes: 17 } },
      page: { items: [{ id: 'blob', kind: 'discussionAttachments', storedSizeBytes: 9, createdAt: null,
        location: { kind: 'discussion', discussionId: 'discussion', messageId: 'message' } }], nextCursor: 'next-page' } };
    mockGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      expect(target.pathname).toBe('/v1/artifacts/storage/usage');
      expect(Object.fromEntries(target.searchParams)).toEqual({ inventory: 'true', paged: 'true',
        discussionId: 'discussion', kinds: 'discussionAttachments', sort: 'size_desc', cursor: 'previous-page' });
      return { status: 200, data: inventory };
    });
    const store = createAccountArtifactStore({ credentials: { token, encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const executor = createActionExecutor({ artifactAction: createCliArtifactActions({
      store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null,
    }) });
    await expect(executor.execute(STORAGE_INVENTORY_READ_ACTION_ID_V1, input,
      { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' } }))
      .resolves.toMatchObject({ ok: true, result: inventory });
  });

  it('admits a private template draft through the real CLI transport and refuses its grant-reachable copy', async () => {
    let artifactId = '';
    const sourceSessionRef = { serverId: 'home', sessionId: 'source-bot' };
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const metadata = {};
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected a supported private template draft reference');
    let session: V2SessionRecord = { ...createSessionNotificationContextFixture(sourceSessionRef.sessionId), encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata) };
    const rows = new Map<string, Record<string, unknown>>();
    const writes: string[] = [];
    let shared = false;
    let preparationUnavailable = false;
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === '/v1/features') return { status: 200, data: FeaturesResponseSchema.parse({}) };
      if (path === `/v2/sessions/${sourceSessionRef.sessionId}`) return { status: 200, data: { session } };
      if (/^\/v1\/artifacts\/[^/]+$/.test(path)) {
        const id = path.split('/').at(-1)!;
        if (id !== artifactId && preparationUnavailable) return { status: 503, data: { error: 'artifact_access_unavailable' } };
        const row = rows.get(id);
        return { status: row ? 200 : 404, data: row ?? { error: 'not_found' } };
      }
      if (/^\/v1\/artifacts\/[^/]+\/access\/grants$/.test(path)) return { status: 200, data: { artifactId: path.split('/')[3],
        ownerAccountId: 'owner', access: 'owner', grants: shared && path.split('/')[3] === artifactId ? [{ principal: { kind: 'account', accountId: 'recipient' },
          accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: null } }] : [] } };
      if (path === '/v1/public-shares') return { status: 200, data: { publicShares: [] } };
      throw new Error(`Unexpected template HTTP read: ${path}`);
    });
    mockPatch.mockImplementation(async (url: string, wire: unknown) => {
      expect(new URL(url).pathname).toBe(`/v2/sessions/${sourceSessionRef.sessionId}`);
      const patch = SessionMetadataOwnerPatchV1Schema.parse(wire);
      expect(patch.expectedOwnerMetadata).toEqual(session.ownerMetadata);
      expect(patch.sharedMetadata.expectedVersion).toBe(session.metadataVersion);
      expect(patch.agentState.expectedVersion).toBe(session.agentStateVersion);
      session = { ...session, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
        agentState: patch.agentState.ciphertext, metadataVersion: session.metadataVersion + 1,
        agentStateVersion: (session.agentStateVersion ?? 0) + 1 };
      writes.push('source-pointer');
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: session.metadataVersion }, agentState: { version: session.agentStateVersion } } };
    });
    mockPost.mockImplementation(async (url: string, wire: unknown) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts');
      const input = readCarrierMutation(wire);
      if (typeof input.id !== 'string') throw new Error('Expected Artifact create identity');
      artifactId ||= input.id;
      writes.push('artifact-create');
      const stored = { ...input, ownerAccountId: 'owner', ownerDisplayName: 'Maya Rowan', access: 'owner', encryptionMode: 'plain',
        publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      rows.set(input.id, stored);
      return { status: 200, data: stored };
    });
    mockPut.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      expect(path).toMatch(/^\/v1\/artifacts\/[^/]+\/access\/grants$/);
      preparationUnavailable = true;
      return { status: 200, data: { artifactId: path.split('/')[3], ownerAccountId: 'owner', access: 'owner', grants: [], changed: true } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'cli-global',
      mode: 'plain', ctx: null, serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'http://127.0.0.1:24599' }));
    const context = { surface: 'cli' as const, serverId: 'home', authority: 'present_user' as const, bypassApprovals: true };
    const content = { v: 1 as const, identity: { name: 'Helper', description: 'Reusable helper' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Helper', instructions: roleInstructionsFromTextV1('Help with work.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
      memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } };
    const drafted = await executor.execute('template.draft', { sourceSessionRef, content }, { ...context, surface: 'agent', authority: 'account_automation' });
    if (!drafted.ok) throw new Error(JSON.stringify(drafted));
    expect(drafted).toMatchObject({ ok: true,
      result: { draftArtifactId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
        // Every other device opens the draft by the Home's own id, not by this computer's name for it.
        sourceSessionRef: { ...sourceSessionRef, serverId: 'srv_home' } } });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(session.ownerMetadata).toMatchObject({ t: 'plain', v: { work: {
      templateDraftRef: { serverId: 'srv_home', artifactId },
    } } });
    expect(writes).toEqual(['source-pointer', 'artifact-create']);
    const provenance = rows.get(artifactId)?.provenance;
    if (typeof provenance !== 'string') throw new Error('Expected private draft author attribution');
    expect(openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion: 1, provenance })).toMatchObject({
      savedBy: { kind: 'agent', accountId: 'owner', sessionId: 'cli-global' },
    });
    // The existing Artifact audience owner admits the next authoring request.
    shared = true;
    expect(await executor.execute('template.draft', { sourceSessionRef, content, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_shared_content_forbidden' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(await executor.execute('template.open', { sourceSessionRef, draftArtifactId: artifactId }, context))
      .toMatchObject({ ok: false, errorCode: 'surface_unavailable' });
    shared = false;
    expect(await executor.execute('template.release', { draftArtifactId: artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: 'Reviewed' }, context)).toMatchObject({ ok: true });
    expect(rows.size).toBe(2);
    expect([...rows.values()].find(row => row.id !== artifactId)).not.toHaveProperty('provenance');
    const released = [...rows.values()].find(row => row.id !== artifactId)!;
    expect(await executor.execute('template.preview', { source: { kind: 'artifact', serverId: 'home', artifactId: released.id } }, context))
      .toMatchObject({ ok: true, result: { presentation: { ownerDisplayName: 'Maya Rowan', shared: false } } });
    expect(await executor.execute('template.release', { draftArtifactId: artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      version: '1.0.0', changelog: 'Reviewed', share: { recipients: [{ kind: 'account', accountId: 'recipient' }] } }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
  });

  it.each(['plain', 'e2ee'] as const)('retains private skill creator through %s edits and restore, and lists it without opening bodies', async mode => {
    const secret = randomBytes(32);
    const creator = { kind: 'agent' as const, accountId: 'owner', sessionId: 'creator-session' };
    const editor = { kind: 'person' as const, accountId: 'owner' };
    const header = { v: 1, kind: 'prompt_bundle.v2', bundleSchemaId: 'skills.skill_md_v1', title: 'Skill' };
    const body = JSON.stringify({ v: 1, entries: [{ path: 'SKILL.md', contentKind: 'utf8',
      contentBase64: Buffer.from('---\nname: sample\ndescription: useful\n---\nInstructions').toString('base64') }], createdAtMs: 1, updatedAtMs: 1 });
    let stored: Record<string, unknown> | undefined;
    let first: Record<string, unknown>;
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      const version = Number(stored?.bodyVersion ?? 0) + 1;
      stored = { ...stored, ...input, id: input.id ?? stored?.id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        encryptionMode: mode, headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      first ??= { ...stored };
      return { status: 200, data: { ...stored, success: true } };
    });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: new URL(url).pathname === '/v1/artifacts'
      ? [{ ...stored, body: 'body must not be opened' }]
      : /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { retentionCount: 10, revisions: [{ bodyVersion: 1, body: first.body,
        provenance: first.provenance, createdAt: 1, sizeBytes: 1 }] }) : url.endsWith('/recipients') ? {
          artifactId: stored?.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
          dataEncryptionKey: stored?.dataEncryptionKey, callerDataEncryptionKey: stored?.dataEncryptionKey,
          provenanceDataEncryptionKey: stored?.provenanceDataEncryptionKey,
          callerProvenanceDataEncryptionKey: stored?.provenanceDataEncryptionKey, recipients: [],
        } : stored }));
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    const created = await store.create({ header, body, savedBy: creator });
    expect((await store.read(created.artifactId))?.provenance).toEqual({ savedBy: creator, skillCreator: creator });
    await expect(store.update({ artifactId: created.artifactId, expectedRevision: created.revision, header, body, savedBy: editor })).resolves.toMatchObject({ ok: true });
    expect((await store.list({ includeBody: false })).items[0]).toMatchObject({ bodyVersion: 2, provenance: { savedBy: editor, skillCreator: creator } });
    expect((await store.list({ includeBody: false })).items[0]).not.toHaveProperty('body');
    await expect(store.revisions.restore({ artifactId: created.artifactId, bodyVersion: 1,
      expectedRevision: { headerVersion: 2, bodyVersion: 2 }, savedBy: editor })).resolves.toMatchObject({ ok: true });
    expect((await store.read(created.artifactId))?.provenance).toEqual({ savedBy: editor, skillCreator: creator, restoredFromBodyVersion: 1 });
    await expect(store.update({ artifactId: created.artifactId, expectedRevision: { headerVersion: 3, bodyVersion: 3 }, header, body }))
      .resolves.toMatchObject({ ok: true });
    expect((await store.read(created.artifactId))?.provenance).toEqual({ savedBy: editor, skillCreator: creator, restoredFromBodyVersion: 1 });
    await expect(store.revisions.restore({ artifactId: created.artifactId, bodyVersion: 1,
      expectedRevision: { headerVersion: 4, bodyVersion: 4 } })).resolves.toMatchObject({ ok: true });
    expect((await store.read(created.artifactId))?.provenance).toEqual({ savedBy: editor, skillCreator: creator, restoredFromBodyVersion: 1 });
  });

  it('reads the owner seal currentness once while creating e2ee content with private provenance', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const secret = randomBytes(32);
    const credentials = { token, encryption: { type: 'dataKey' as const, publicKey: x25519.getPublicKey(secret), machineKey: secret,
      contentRoot: deriveAccountContentRootV2(secret) } };
    const serverIdentityId = 'srv_artifact_create';
    const currentness = await createAccountSealCurrentnessFixture(credentials, serverIdentityId);
    const currentnessRequests: string[] = [];
    mockGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      currentnessRequests.push(`${target.pathname}${target.search}`);
      if (target.pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      throw new Error(`Unexpected Artifact GET: ${target.pathname}`);
    });
    mockPost.mockImplementation(async (url: string, input: Record<string, unknown>) => ({ status: 200, data: {
      id: input.id, headerVersion: 1, bodyVersion: 1,
    } }));
    const store = createAccountArtifactStore({ credentials, serverIdentityId, getAccountEncryptionMode: async () => 'e2ee' });

    await expect(store.create({ artifactId: 'created-artifact', header: { title: 'Private' }, body: 'contents',
      savedBy: { kind: 'agent', accountId: 'owner', sessionId: 'writer-session' } })).resolves.toMatchObject({ artifactId: 'created-artifact' });
    expect(currentnessRequests).toEqual(['/v1/account/encryption/currentness?recipient=seal']);
  });
  it('seals each e2ee write to the Home it goes to, asking that Home its id once per store', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const secret = randomBytes(32);
    const credentials = { token, encryption: { type: 'dataKey' as const, publicKey: x25519.getPublicKey(secret), machineKey: secret,
      contentRoot: deriveAccountContentRootV2(secret) } };
    const first = 'http://127.0.0.1:24599';
    const second = 'http://127.0.0.1:24598';
    const homeIds: Record<string, string> = { [first]: 'srv_first_home', [second]: 'srv_second_home' };
    const currentness: Record<string, unknown> = {
      [first]: await createAccountSealCurrentnessFixture(credentials, homeIds[first]!),
      [second]: await createAccountSealCurrentnessFixture(credentials, homeIds[second]!),
    };
    // Neither Home has a saved descriptor; each names itself to the person's own credential.
    const featureReads: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
      const target = new URL(String(input));
      featureReads.push(`${target.origin}${target.pathname}`);
      return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIds[target.origin] } } });
    }));
    mockGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      if (target.pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness[target.origin] };
      throw new Error(`Unexpected Artifact GET: ${target.pathname}`);
    });
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => ({ status: 200, data: {
      id: input.id, headerVersion: 1, bodyVersion: 1,
    } }));
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'e2ee' });
    try {
      await expect(store.create({ artifactId: 'first-home', header: { title: 'First' }, body: 'first' }))
        .resolves.toMatchObject({ artifactId: 'first-home' });
      await expect(runWithServerHttpBaseUrl(second, () => store.create({ artifactId: 'second-home', header: { title: 'Second' }, body: 'second' })))
        .resolves.toMatchObject({ artifactId: 'second-home' });
      await expect(store.create({ artifactId: 'first-home-again', header: { title: 'Again' }, body: 'again' }))
        .resolves.toMatchObject({ artifactId: 'first-home-again' });
      expect(featureReads).toEqual([`${first}/v1/features/authenticated`, `${second}/v1/features/authenticated`]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each(['plain', 'e2ee'] as const)('preserves a health notice and recovery choices across conversion from %s', async fromMode => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(randomBytes(32));
    const encrypted = ownerCredentials('e2ee', machineKey, token);
    const credentials = (mode: 'plain' | 'e2ee') => mode === 'plain' ? { token, encryption: null } : encrypted;
    let mode = fromMode;
    const rows = new Map<string, Record<string, unknown>>();
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
      const artifactId = path.split('/')[3]!;
      const row = rows.get(artifactId);
      if (!row) return { status: 404, data: {} };
      return { status: 200, data: path.endsWith('/recipients') ? {
        artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey, recipients: [],
      } : row };
    });
    mockPost.mockImplementation(async (url: string, input: unknown) => {
      const mutation = readCarrierMutation(input);
      const id = typeof mutation.id === 'string' ? mutation.id : new URL(url).pathname.split('/').at(-1)!;
      const previous = rows.get(id);
      const version = Number(previous?.bodyVersion ?? 0) + 1;
      const kind = readArtifactMutationKind(input, mutation);
      rows.set(id, { ...previous, ...mutation, id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        kind: kind.kind ?? previous?.kind ?? null, kindHint: kind.kind === null ? previous?.kindHint ?? null : kind.kindHint,
        encryptionMode: mode, headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version });
      return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });
    const source = { kind: 'host' as const, topic: 'service_health' as const,
      subject: { kind: 'environment' as const, environmentId: 'environment', targetLinkId: 'runtime', condition: 'deployment_failed' as const } };
    const rollback = { serverId: 'home', environmentId: 'environment', expectedRevision: 1, requestKey: 'recover-deploy',
      targetLinkId: 'runtime', expectedTargetLinkRevision: 1, deploymentId: 'previous-deployment',
      contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const choices = (artifactId: string) => [
      { actionId: 'deployments.rollback' as const, input: { ...rollback, restoreBackupId: 'pre-migration-backup' }, label: 'Restore backup and roll back code' },
      { actionId: 'deployments.rollback' as const, input: rollback, label: 'Roll back code only' },
      { actionId: 'inbox.notice.dismiss' as const, input: { artifactId }, label: 'Keep and fix forward' },
    ];
    const input = { accountId: 'owner', source, title: 'Target needs attention', type: 'update' as const,
      resolved: false, healthPhase: 'open' as const, body: 'Failure evidence',
      recoveryChoices: ({ artifactId }: { artifactId: string }) => choices(artifactId),
      page: { kind: 'host' as const, page: 'environment' as const, targetLinkId: 'runtime',
        environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' } } };
    const original = createAccountArtifactStore({ credentials: credentials(mode), getAccountEncryptionMode: async () => mode });
    const created = await original.writeNotice(input);
    const opened = await original.read(created.artifactId, { includeSharedAudience: false });
    expect(opened).not.toBeNull();
    if (!opened) throw new Error('Expected the acknowledged original notice');
    expect(opened.header).toMatchObject({ recoveryChoices: choices(created.artifactId) });
    expect(JSON.parse(opened.body as string)).toMatchObject({ recoveryChoices: choices(created.artifactId) });
    const content = JSON.parse(opened.body as string);
    for (const recoveryChoices of [[], [...choices(created.artifactId), choices(created.artifactId)[0]],
      [{ ...choices(created.artifactId)[0], actionId: 'unknown.action' }],
      [{ ...choices(created.artifactId)[0], input: { ...rollback, bypassApprovals: true } }],
      [{ ...choices(created.artifactId)[0], input: { ...rollback, environmentId: 'foreign' } }],
      [{ ...choices(created.artifactId)[2], input: { artifactId: created.artifactId, authority: 'present_user' } }],
    ]) expect(AccountNoticeArtifactBodyV1Schema.safeParse({ ...content, recoveryChoices }).success).toBe(false);
    mode = fromMode === 'plain' ? 'e2ee' : 'plain';
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials: credentials(mode), mode });
    const encode = (value: unknown) => key.mode === 'plain'
      ? encodePlainArtifactStoredContent(value) : encodeBase64(encryptWithDataKey(value, key.dataKey), 'base64');
    // Provenance-equivalent converted storage boundary: the canonical UI
    // buildAccountEncryptionMigrationStorageDirectives.ts#buildArtifactDirective
    // retains row.id in both mode arms (lines 500/541), re-encoding the same
    // raw header/body under the target mode and advancing their revisions.
    rows.set(created.artifactId, { ...rows.get(created.artifactId),
      header: encode(opened.header), body: encode({ body: opened.body }),
      dataEncryptionKey: key.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : key.dataEncryptionKey,
      encryptionMode: mode, headerVersion: opened.revision.headerVersion + 1, bodyVersion: opened.revision.bodyVersion + 1 });
    const converted = createAccountArtifactStore({ credentials: credentials(mode), getAccountEncryptionMode: async () => mode });
    expect(await converted.read(created.artifactId, { includeSharedAudience: false })).toMatchObject({
      ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', header: opened.header, body: opened.body,
    });
    const writes = mockPost.mock.calls.length;
    await expect(converted.writeNotice({ ...input, recoveryChoices: [
      { actionId: 'inbox.notice.dismiss', input: { artifactId: 'another-owned-notice' }, label: 'Keep' },
    ] })).rejects.toMatchObject({ code: 'notice_recovery_target_mismatch' });
    expect(mockPost).toHaveBeenCalledTimes(writes);
    expect(await converted.writeNotice(input)).toMatchObject({ artifactId: created.artifactId, changed: false, opened: false });
    expect(mockPost).toHaveBeenCalledTimes(writes);
    expect(await converted.writeNotice({ ...input, body: 'New evidence' }))
      .toMatchObject({ artifactId: created.artifactId, changed: true, opened: false });
    expect(rows.size).toBe(1);
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      appShellAction: createCliInboxReadAction({ store: converted, accountId: 'owner', serverId: 'home' }) });
    const context = { surface: 'cli', authority: 'account_automation', serverId: 'home',
      runtimeAccountId: 'owner', expectedAccountId: 'owner' } as const;
    const current = await converted.read(created.artifactId, { includeSharedAudience: false });
    if (!current) throw new Error('Missing current notice');
    const beforeForeign = mockPost.mock.calls.length;
    expect(await executor.execute('inbox.notice.dismiss', { artifactId: created.artifactId },
      { ...context, expectedAccountId: 'foreign' })).toMatchObject({ ok: false });
    expect(mockPost).toHaveBeenCalledTimes(beforeForeign);
    expect(await executor.execute('inbox.notice.dismiss', { artifactId: created.artifactId,
      expectedRevision: opened.revision }, context)).toMatchObject({ ok: false, errorCode: 'usage_notice_changed' });
    expect(mockPost).toHaveBeenCalledTimes(beforeForeign);
    expect(await executor.execute('inbox.notice.dismiss', { artifactId: created.artifactId,
      expectedRevision: current.revision }, context)).toMatchObject({ ok: true,
      result: { artifactId: created.artifactId, status: 'dismissed' } });
    expect(await converted.read(created.artifactId, { includeSharedAudience: false }))
      .toMatchObject({ header: { status: 'dismissed', healthPhase: 'open', resolved: false } });
    const afterDismiss = mockPost.mock.calls.length;
    expect(await executor.execute('inbox.notice.dismiss', { artifactId: created.artifactId }, context))
      .toMatchObject({ ok: true, result: { status: 'unchanged' } });
    expect(mockPost).toHaveBeenCalledTimes(afterDismiss);
  });

  it.each(['host', 'pluginHealth', 'pluginLegacy'] as const)('acknowledges only newly committed openings through the %s notice owner', async kind => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const rows = new Map<string, Record<string, unknown>>();
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
      const row = rows.get(path.split('/').at(-1)!);
      return row ? { status: 200, data: row } : { status: 404, data: {} };
    });
    mockPost.mockImplementation(async (url: string, input: unknown) => {
      const mutation = readCarrierMutation(input);
      const id = typeof mutation.id === 'string' ? mutation.id : new URL(url).pathname.split('/').at(-1)!;
      const previous = rows.get(id);
      const version = previous ? Number(previous.headerVersion) + 1 : 1;
      rows.set(id, { ...previous, ...mutation, id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        encryptionMode: 'plain', headerVersion: version, bodyVersion: version, seq: 1, createdAt: 1, updatedAt: version });
      return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });
    const store = createAccountArtifactStore({ credentials: { token, encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const service = createStablePluginNotificationsService({ plugin: { id: 'qa.health', version: '1' },
      contribution: { id: 'observer', qualifiedId: 'qa.health/backgroundServices/observer' }, occurrenceId: '1',
      correlationId: 'observation', surface: 'cli', signal: new AbortController().signal, isOccurrenceCurrent: () => true }, {
      categories: [{ pluginId: 'qa.health',
        definition: { id: 'health', kind: 'plugin', title: 'Health', eventIds: ['health'] } }], channels: [],
      activateChannel: async () => {}, readChannel: () => null,
      resolveNoticeArtifacts: async () => ({ accountId: 'owner', store }),
    });
    const subject = { kind: 'platformTarget' as const, environmentId: 'environment', targetLinkId: 'runtime' };
    const page = { kind: 'host' as const, page: 'environment' as const, targetLinkId: 'runtime',
      environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' } };
    let request = 0;
    const investigation = { kind: 'alertEntry', entry: {
      entryRef: { source: { pluginId: 'qa.health', localId: 'issues' }, kindId: 'issue', collisionScope: 'project', entryId: '42' },
      sourceInstanceId: '11111111-1111-4111-8111-111111111111',
    } } as const;
    const write = async (phase: 'open' | 'recovered', body = 'Evidence', replay = false) => {
      if (kind === 'host') return store.writeNotice({ accountId: 'owner', source: { kind: 'host', topic: 'service_health', subject },
        page, title: 'Condition', type: 'update', resolved: false, healthPhase: phase, body });
      if (!replay) request += 1;
      const result = await service.send({ clientRequestId: String(request), categoryId: 'health', itemId: 'source:issue',
        title: 'Condition', type: 'update', resolved: kind === 'pluginLegacy' && phase === 'recovered', body,
        ...(kind === 'pluginHealth' ? { healthPhase: phase, investigation } : {}) });
      return result.notice;
    };
    const missingRecovery = await write('recovered');
    if (kind === 'host') expect(missingRecovery).toMatchObject({ changed: false, opened: false });
    else expect(missingRecovery).toBeUndefined();
    expect(rows.size).toBe(0);
    const opened = await write('open');
    expect(opened).toMatchObject({ changed: true, opened: true, artifactId: expect.any(String) });
    if (kind === 'pluginHealth' && opened) {
      const committed = await store.read(opened.artifactId, { includeSharedAudience: false });
      expect(committed?.header).toMatchObject({ investigation });
      if (typeof committed?.body !== 'string') throw new Error('Expected inline notice content');
      expect(JSON.parse(committed.body)).toMatchObject({ investigation });
      await expect(service.send({ clientRequestId: String(request), categoryId: 'health', itemId: 'source:issue',
        title: 'Condition', type: 'update', resolved: false, body: 'Evidence', healthPhase: 'open',
        investigation: { ...investigation, entry: { ...investigation.entry, sourceInstanceId: '22222222-2222-4222-8222-222222222222' } },
      })).rejects.toMatchObject({ code: 'plugin_notification_request_conflict' });
    }
    if (kind !== 'host') expect(await write('open', 'Evidence', true))
      .toMatchObject({ artifactId: opened?.artifactId, changed: false, opened: false });
    const writes = mockPost.mock.calls.length;
    expect(await write('open')).toMatchObject({ artifactId: opened?.artifactId, changed: false, opened: false });
    expect(mockPost).toHaveBeenCalledTimes(writes);
    expect(await write('open', 'New evidence')).toMatchObject({ artifactId: opened?.artifactId, changed: true, opened: false });
    expect(await write('recovered')).toMatchObject({ artifactId: opened?.artifactId, changed: true, opened: false });
    expect(await write('recovered')).toMatchObject({ artifactId: opened?.artifactId, changed: false, opened: false });
    expect(await write('open')).toMatchObject({ artifactId: opened?.artifactId, changed: true, opened: true });
    expect(rows.size).toBe(1);
    mockPost.mockResolvedValueOnce({ status: 403, data: { error: 'forbidden' } });
    await expect(write('recovered', 'Failed commit')).rejects.toBeDefined();
  });

  it.each(['plain', 'e2ee'] as const)('isolates stable non-service condition identities in %s private notices', async mode => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = ownerCredentials(mode, machineKey, token);
    const rows = new Map<string, Record<string, unknown>>();
    let noticeLists = 0;
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts') {
        noticeLists++;
        const query = new URL(url).searchParams;
        expect(query.has('includeBody')).toBe(false);
        expect(JSON.parse(query.get('kinds') ?? 'null')).toEqual(['account_notice.v1', 'usage_notice.v1']);
        expect(query.get('ownerAccountId')).toBe('owner');
        return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
      }
      if (path.endsWith('/access/recipients')) {
        const artifactId = path.split('/').at(-3)!;
        const row = rows.get(artifactId);
        return row ? { status: 200, data: { artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
          dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey, recipients: [] } }
          : { status: 404, data: {} };
      }
      const row = rows.get(path.split('/').at(-1)!);
      return row ? { status: 200, data: row } : { status: 404, data: {} };
    });
    mockPost.mockImplementation(async (url: string, input: unknown) => {
      const mutation = readCarrierMutation(input);
      const id = typeof mutation.id === 'string' ? mutation.id : new URL(url).pathname.split('/').at(-1)!;
      const previous = rows.get(id);
      const version = previous ? Number(previous.headerVersion) + 1 : 1;
      const kind = readArtifactMutationKind(input, mutation);
      rows.set(id, { ...previous, ...mutation, id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        kind: kind.kind ?? previous?.kind ?? null, kindHint: kind.kind === null ? previous?.kindHint ?? null : kind.kindHint,
        encryptionMode: mode, headerVersion: version, bodyVersion: version, seq: 1, createdAt: 1, updatedAt: version });
      return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
      }) }) });
    const page = { kind: 'host' as const, page: 'environment' as const, targetLinkId: 'runtime',
      environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' } };
    const aggregate = DeploymentEnvironmentHealthAggregateV1Schema.parse({ v: 1, environmentId: 'environment',
      targetLinkId: 'runtime', protection: 'production', status: 'down', n: 1, down: 1, degraded: 0, unknown: 0,
      members: [{ machineId: 'runtime-machine', roles: ['runtime'], status: 'down',
        evidence: [{ role: 'runtime', status: 'down', source: 'native' }] }],
      affectedMachineIds: ['runtime-machine'], edgeUnreachable: false, authoritativeRecovery: false });
    const inputs = [
      { kind: 'platformTarget' as const, environmentId: 'environment', targetLinkId: 'runtime' },
      { kind: 'platformTarget' as const, environmentId: 'environment', targetLinkId: 'other-runtime' },
      { kind: 'environment' as const, environmentId: 'environment', targetLinkId: 'runtime', condition: 'health' as const },
      { kind: 'environment' as const, environmentId: 'environment', targetLinkId: 'runtime', condition: 'deployment_failed' as const },
      ...(['run', 'verify', 'prune', 'restore'] as const).map(check => ({ kind: 'backup' as const, environmentId: 'environment', check })),
      ...(['domain_probe_failed', 'certificate_renewal_failed'] as const).map(condition => ({ kind: 'domain' as const,
        environmentId: 'environment', targetLinkId: 'runtime', domainId: 'domain', condition })),
      { kind: 'domain' as const, environmentId: 'environment', targetLinkId: 'runtime', domainId: 'other-domain', condition: 'domain_probe_failed' as const },
      { kind: 'healthCheck' as const, subject: { kind: 'environment' as const, environmentId: 'environment' }, checkId: 'http' },
      { kind: 'healthCheck' as const, subject: { kind: 'environment' as const, environmentId: 'environment' }, checkId: 'other-http' },
      ...(['machine-a', 'machine-b'] as const).map(machineId => ({ kind: 'healthCheck' as const,
        subject: { kind: 'machineService' as const, machineId, serviceId: 'instance/db' }, checkId: 'http' })),
    ];
    const ids = new Set<string>();
    for (const subject of inputs) {
      const target = subject.kind === 'healthCheck' && subject.subject.kind === 'machineService'
        ? { kind: 'host' as const, page: 'machine_service' as const,
          machine: { serverId: 'home', machineId: subject.subject.machineId },
          service: { kind: 'deployment' as const, machineId: subject.subject.machineId,
            environmentId: 'environment', environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' } }
        : { ...page, targetLinkId: 'targetLinkId' in subject ? subject.targetLinkId ?? page.targetLinkId : page.targetLinkId };
      const input = { accountId: 'owner', source: { kind: 'host' as const, topic: 'service_health' as const, subject }, page: target,
        type: 'update' as const, title: 'Condition failed', body: 'Evidence A', resolved: false, healthPhase: 'open' as const,
        ...(subject.kind === 'environment' && subject.condition === 'health' ? { environmentHealth: aggregate } : {}) };
      const listsBeforeCreate = noticeLists;
      const created = await store.writeNotice(input);
      expect(noticeLists, 'the first identity miss lists the notices an Account mode conversion left; later ones reuse that list')
        .toBe(ids.size === 0 ? listsBeforeCreate + 1 : listsBeforeCreate);
      ids.add(created.artifactId);
      const writes = mockPost.mock.calls.length;
      const listsAfterCreate = noticeLists;
      const reordered = Object.fromEntries(Object.entries(subject).reverse());
      await expect(store.writeNotice({ ...input, source: ServiceHealthNoticeSourceV1Schema.parse({ ...input.source, subject: reordered }) }))
        .resolves.toMatchObject({ artifactId: created.artifactId, changed: false });
      expect(mockPost).toHaveBeenCalledTimes(writes);
      expect(noticeLists, 'an exact identity hit must not repeat retained discovery').toBe(listsAfterCreate);
      const opened = await store.read(created.artifactId);
      expect(opened).toMatchObject({ ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
        header: { source: input.source, healthPhase: 'open' } });
      if (input.environmentHealth) {
        expect(opened?.header.environmentHealth).toEqual(aggregate);
        if (typeof opened?.body !== 'string') throw new Error('Expected inline health notice content');
        expect(JSON.parse(opened.body)).toMatchObject({ environmentHealth: aggregate });
        const evidenceChange = { ...input, environmentHealth: { ...aggregate, members: [{ ...aggregate.members[0]!,
          evidence: [{ role: 'runtime' as const, status: 'down' as const, source: 'native' as const, reason: 'not_ready' }] }] } };
        expect(await store.writeNotice(evidenceChange)).toMatchObject({ artifactId: created.artifactId, changed: true });
        const afterEvidence = mockPost.mock.calls.length;
        for (let repeat = 0; repeat < 20; repeat++) expect(await store.writeNotice(evidenceChange)).toMatchObject({ changed: false });
        expect(mockPost).toHaveBeenCalledTimes(afterEvidence);
      }
      await expect(store.writeNotice({ ...input, healthPhase: 'recovered', body: 'Recovered',
        title: 'Condition recovered', environmentHealth: undefined })).resolves.toMatchObject({ artifactId: created.artifactId, changed: true });
      expect(noticeLists).toBe(listsAfterCreate);
    }
    expect(ids.size).toBe(inputs.length);
    expect(rows.size).toBe(inputs.length);
  });

  it('keeps explicit requester transport on candidate creation and domain-owned update preparation', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'custodian', encryption: null },
      getAccountEncryptionMode: async () => { throw new Error('Requester operations must not borrow custodian transport'); } });
    const authorizationHeaders: ArtifactRequestAuthorizationHeaders = async () => ({ 'x-requester-proof': 'reviewed-root',
      [requesterAccountEncryptionMode]: 'plain' });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/currentness')
      ? createAccountEncryptionCurrentnessFixture()
      : { id: 'candidate', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: 'deployment.receipt.v1' }),
        body: encodePlainArtifactStoredContent({ body: 'candidate' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }));
    mockPost.mockImplementation(async (_url: string, body: unknown) => ({ status: 200,
      data: { id: readCarrierMutation(body).id, headerVersion: 1, bodyVersion: 1 } }));
    await expect(store.create({ artifactId: 'candidate', header: { kind: 'deployment.receipt.v1' },
      body: 'candidate', authorizationHeaders })).resolves.toMatchObject({ artifactId: 'candidate' });
    const prepared = await store.prepareJsonUpdate({ artifactId: 'candidate', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment.receipt.v1' }, body: 'settled', authorizationHeaders });
    expect(prepared).toMatchObject({ ok: true });
    if (!prepared.ok) throw new Error(prepared.errorCode);
    await prepared.assertCurrent();
    expect(mockGet.mock.calls.filter(([url]) => String(url).endsWith('/currentness'))).toHaveLength(0);
    expect(mockPost).toHaveBeenCalledTimes(1); // The domain transaction, not this store, writes the update.
    for (const [, config] of mockGet.mock.calls) expect(Object.fromEntries(Object.entries(config.headers)))
      .toEqual({ 'x-requester-proof': 'reviewed-root' });
    expect(Object.fromEntries(Object.entries(mockPost.mock.calls[0]?.[2].headers)))
      .toEqual({ 'x-requester-proof': 'reviewed-root' });
  });

  it.each(['plain', 'e2ee'] as const)('keeps signed requester authority through a %s logical list and selected body batch', async mode => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = mode === 'plain' ? { token: 'custodian', encryption: null }
      : { token: 'custodian', encryption: { type: 'dataKey' as const, machineKey,
        publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const seal = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    const getAccountEncryptionMode = vi.fn(async () => { throw new Error('Must retain requester Account mode'); });
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode });
    const authorizationHeaders: ArtifactRequestAuthorizationHeaders = async request => ({
      'x-happier-action-execution-authorization': `signed:${request.method}:${request.path}`,
      [requesterAccountEncryptionMode]: mode,
    });
    const row = { id: 'requester-workflow', ownerAccountId: 'requester', access: 'owner', encryptionMode: mode,
      dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: seal({ kind: 'workflow-definition.v1', title: 'Requester workflow' }), body: seal({ body: 'requester content' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockImplementation(async (url: string) => ({ status: 200,
      data: artifactListResponse(url, [{ ...row, body: undefined }]) }));
    mockPost.mockImplementation(async (_url: string, input: unknown) => artifactReadResponse(input, id => id === row.id ? row : null));
    await expect(store.list({ kind: 'workflow-definition.v1', includeBody: true }, async () => mode, authorizationHeaders))
      .resolves.toMatchObject({ coverage: 'complete', items: [{ artifactId: row.id, body: 'requester content' }] });
    expect(getAccountEncryptionMode).not.toHaveBeenCalled();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledTimes(1);
    // Home verifies the signed path against the request URL, so the list query is signed too.
    const listed = new URL(mockGet.mock.calls[0]![0]);
    expect(listed.search).not.toBe('');
    expect(mockGet.mock.calls[0]?.[1].headers).toMatchObject({
      'x-happier-action-execution-authorization': `signed:GET:${listed.pathname}${listed.search}`,
    });
    expect(mockPost.mock.calls[0]?.[2].headers).toMatchObject({
      'x-happier-action-execution-authorization': 'signed:POST:/v1/artifacts/read',
    });
    expect(mockGet.mock.calls[0]?.[1].headers).not.toHaveProperty('Authorization');
    expect(mockPost.mock.calls[0]?.[2].headers).not.toHaveProperty('Authorization');
  });

  it.each(['plain', 'e2ee'] as const)('keeps signed requester authority through a %s read-for-update CAS write', async mode => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = mode === 'plain' ? { token: 'custodian', encryption: null }
      : { token: 'custodian', encryption: { type: 'dataKey' as const, machineKey,
        publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const seal = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    const getAccountEncryptionMode = vi.fn(async () => mode);
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode });
    const authorizationHeaders: ArtifactRequestAuthorizationHeaders = async request => ({
      'x-happier-action-execution-authorization': `signed:${request.method}:${request.path}`,
      [requesterAccountEncryptionMode]: mode,
    });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'approval', ownerAccountId: 'requester', access: 'owner',
      encryptionMode: mode, dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: seal({ kind: 'deployment.receipt.v1' }), body: seal({ body: 'pending' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockImplementation(async (url: string, _body: unknown, config: { headers: Record<string, string> }) => {
      const path = new URL(url).pathname;
      const signed = config.headers['x-happier-action-execution-authorization'] === `signed:POST:${path}`
        && config.headers.Authorization === undefined;
      return signed
        ? { status: 200, data: { success: true, id: 'approval', headerVersion: 2, bodyVersion: 2 } }
        : { status: 401, data: { error: 'invalid_token' } };
    });
    const opened = await store.readForUpdate('approval', { authorizationHeaders, prepareRecipients: false,
      includeSharedAudience: false });
    expect(opened).not.toBeNull();
    const result = await opened!.update({ header: { kind: 'deployment.receipt.v1' }, body: 'approved' });
    expect(result).toMatchObject({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
    expect(mockPost.mock.calls[0]?.[2].headers).toMatchObject({
      'x-happier-action-execution-authorization': 'signed:POST:/v1/artifacts/approval',
    });
    expect(mockPost.mock.calls[0]?.[2].headers).not.toHaveProperty('Authorization');
    expect(getAccountEncryptionMode).not.toHaveBeenCalled();
  });

  it.each([{ artifactId: 'unadmitted' }, { creationSource: 'private-source' }])(
    'fails closed when signed Artifact authority has no admitted requester mode (%j)', async identity => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`;
    const store = createAccountArtifactStore({ credentials: { token, encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: createAccountEncryptionCurrentnessFixture() });
    mockPost.mockResolvedValue({ status: 200, data: { id: 'unadmitted', headerVersion: 1, bodyVersion: 1 } });
    await expect(store.create({ ...identity, header: { kind: 'example.v1' }, body: 'private',
      authorizationHeaders: async () => ({ 'x-happier-action-execution-authorization': 'wire-only-root' }) }))
      .rejects.toMatchObject({ code: 'account_encryption_mode_unavailable' });
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it.each(['create', 'update'] as const)('settles server Account-mode refusal for Artifact %s without retrying', async operation => {
    const store = createAccountArtifactStore({ credentials: { token: 'requester', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'receipt', ownerAccountId: 'owner', access: 'owner',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: 'example.v1' }), body: encodePlainArtifactStoredContent({ body: 'original' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockResolvedValue({ status: 400, data: { error: 'artifact_account_mode_mismatch' } });
    const input = { artifactId: 'receipt', header: { kind: 'example.v1' }, body: 'replacement' };
    if (operation === 'create') await expect(store.create(input)).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    else await expect(store.update({ ...input, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_account_mode_mismatch' });
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('does not promote mutation-only authority into Artifact read authority', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'custodian', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const mutationAuthorizationHeaders = vi.fn<ArtifactRequestAuthorizationHeaders>(async request => {
      if (request.method !== 'POST') throw new Error('Mutation authority cannot select a read envelope');
      return { 'x-requester-proof': 'mutation-only' };
    });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'candidate', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ kind: 'deployment.receipt.v1' }), body: encodePlainArtifactStoredContent({ body: 'candidate' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockResolvedValue({ status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } });
    await expect(store.update({ artifactId: 'candidate', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment.receipt.v1' }, body: 'settled', mutationAuthorizationHeaders })).resolves.toMatchObject({ ok: true });
    for (const [, config] of mockGet.mock.calls) expect(config.headers).toMatchObject({ Authorization: 'Bearer custodian' });
    expect(mockPost.mock.calls[0]?.[2].headers).toEqual({ 'x-requester-proof': 'mutation-only' });
    expect(mutationAuthorizationHeaders).toHaveBeenCalledWith({ method: 'POST', path: '/v1/artifacts/candidate',
      body: mockPost.mock.calls[0]?.[1] });
  });

  it('updates, recovers and reopens one service health notice without rewriting equal evidence', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const service = { kind: 'deployment' as const, machineId: 'machine', environmentId: 'environment',
      environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' };
    const source = { kind: 'host' as const, topic: 'service_health' as const, subject: service };
    const page = { kind: 'host' as const, page: 'machine_service' as const,
      machine: { serverId: 'home', machineId: 'machine' }, service,
      environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' } };
    const content = { v: 1, source, page, type: 'update', resolved: false, healthPhase: 'open', body: 'Unavailable' };
    const identityBytes = createHash('sha1').update(JSON.stringify(['happier:service-health-notice:v1', 'owner',
      ['deployment', 'machine', 'environment', 'instance', 'db', 'instance/db']])).digest().subarray(0, 16);
    identityBytes[6] = (identityBytes[6]! & 0x0f) | 0x50;
    identityBytes[8] = (identityBytes[8]! & 0x3f) | 0x80;
    const hex = identityBytes.toString('hex');
    const artifactId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    const stored = { id: artifactId, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ ...content, kind: 'account_notice.v1', title: 'db', status: 'open', readAt: 123, remindAt: 5_000 }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
      headerVersion: 3, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockImplementation(async (url: string) => new URL(url).pathname === '/v1/artifacts'
      ? { status: 200, data: artifactListResponse(url, [stored]) }
      : url.endsWith(`/${artifactId}`) ? { status: 200, data: stored } : { status: 404, data: {} });
    mockPost.mockImplementation(async (_url: string, value: { header: string; body: string }) => {
      stored.header = value.header;
      stored.body = value.body;
      stored.headerVersion++;
      stored.bodyVersion++;
      return { status: 200, data: { success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion } };
    });
    const store = createAccountArtifactStore({ credentials: { token, encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const input = { accountId: 'owner', source, page, type: 'update' as const, title: 'db', resolved: false,
      healthPhase: 'open' as const, body: 'Unavailable' };
    expect(await store.writeNotice(input)).toMatchObject({ artifactId, changed: false });
    expect(mockPost).not.toHaveBeenCalled();
    expect(await store.writeNotice({ ...input, body: 'Connection refused' })).toMatchObject({ artifactId, changed: true });
    expect(decodePlainArtifactStoredContent(stored.header)).toMatchObject({ readAt: 123, remindAt: 5_000 });
    const rowAge = () => projectAccountNoticeInboxItemV1({ artifactId, serverId: 'home', createdAt: stored.createdAt, pageRoute: '/inbox',
      header: AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(stored.header)) })?.createdAt;
    expect(rowAge(), 'more evidence for the same outage keeps its age').toBe(1);
    const recoveredFrom = Date.now();
    expect(await store.writeNotice({ ...input, healthPhase: 'recovered', body: 'Healthy' })).toMatchObject({ artifactId, changed: true });
    const recoveredAge = rowAge();
    expect(recoveredAge, 'the reused alert is as old as its change').toBeGreaterThanOrEqual(recoveredFrom);
    const recovered = AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(stored.header));
    expect(recovered).toMatchObject({ healthPhase: 'recovered', type: 'update', resolved: false, status: 'open' });
    expect(recovered).not.toHaveProperty('readAt');
    // Snoozing one failure must not silence its recovery or the next failure.
    expect(recovered).not.toHaveProperty('remindAt');
    expect(decodePlainArtifactStoredContent(stored.body)).toMatchObject({ body: expect.stringContaining('"healthPhase":"recovered"') });
    const writes = mockPost.mock.calls.length;
    expect(await store.writeNotice({ ...input, healthPhase: 'recovered', body: 'Healthy' })).toMatchObject({ changed: false });
    expect(mockPost).toHaveBeenCalledTimes(writes);
    stored.header = encodePlainArtifactStoredContent({ ...recovered, resolved: true, status: 'dismissed', readAt: 456 });
    stored.body = encodePlainArtifactStoredContent({ body: JSON.stringify({ ...content, healthPhase: 'recovered', body: 'Healthy', resolved: true }) });
    await store.writeNotice({ ...input, healthPhase: 'recovered', body: 'Healthy with new native evidence' });
    expect(decodePlainArtifactStoredContent(stored.header)).toMatchObject({ phaseAtMs: recoveredAge });
    expect(decodePlainArtifactStoredContent(stored.header)).toMatchObject({ healthPhase: 'recovered', resolved: true,
      status: 'dismissed', readAt: 456 });
    expect(await store.writeNotice(input)).toMatchObject({ artifactId, changed: true });
    expect(decodePlainArtifactStoredContent(stored.header)).toMatchObject({ healthPhase: 'open', resolved: false, status: 'open' });
    expect(decodePlainArtifactStoredContent(stored.header)).not.toHaveProperty('readAt');
  });

  it('keeps a semantic notice retry quiet and preserves personal read and reminder state until resolution', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const source = { kind: 'plugin' as const, pluginId: 'qa.notice', itemId: 'stable' };
    const content = { v: 1, source, type: 'update', resolved: false, body: 'Service unavailable' };
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...content,
      kind: 'account_notice.v1', title: 'Service health', status: 'open', readAt: 123, remindAt: 5_000 });
    const stored = { id: 'retained-notice', ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
      headerVersion: 3, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockImplementation(async (url: string) => new URL(url).pathname === '/v1/artifacts'
      ? { status: 200, data: [stored] }
      : url.endsWith('/retained-notice') ? { status: 200, data: stored } : { status: 404, data: {} });
    mockPost.mockResolvedValue({ status: 200, data: { success: true, headerVersion: 4, bodyVersion: 4 } });
    const store = createAccountArtifactStore({ credentials: { token, encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const retry = await store.writeNotice({ accountId: 'owner', source, type: 'update', title: 'Service health',
      resolved: false, body: 'Service unavailable' });
    expect(mockPost, 'equal semantic evidence must not write a revision or wake downstream delivery').not.toHaveBeenCalled();
    expect(retry).toMatchObject({ artifactId: 'retained-notice', changed: false });
    await store.writeNotice({ accountId: 'owner', source, type: 'update', title: 'Service health',
      resolved: false, body: 'Connection refused' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    const written = mockPost.mock.calls[0]?.[1];
    expect(decodePlainArtifactStoredContent(written.header)).toMatchObject({ body: 'Connection refused', readAt: 123, remindAt: 5_000 });
    const writtenBody = decodePlainArtifactStoredContent(written.body) as { body: string };
    expect(JSON.parse(writtenBody.body)).not.toHaveProperty('remindAt');
    await store.writeNotice({ accountId: 'owner', source, type: 'update', title: 'Service health',
      resolved: true, body: 'Recovered' });
    expect(decodePlainArtifactStoredContent(mockPost.mock.calls.at(-1)?.[1].header)).not.toHaveProperty('remindAt');
  });

  it.each(['plain', 'e2ee'] as const)('prepares a %s domain mutation from one admitted Artifact load and checks mode at commit', async mode => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = mode === 'plain' ? { token: 'token', encryption: null }
      : { token: 'token', encryption: { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const seal = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    let currentMode: 'plain' | 'e2ee' = mode;
    const controller = new AbortController();
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => currentMode });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'candidate', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
      dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: seal({ kind: 'deployment.receipt.v1', title: 'Deployment' }), body: seal({ body: 'original' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    const loaded = await store.readForUpdate('candidate', { signal: controller.signal,
      prepareRecipients: false, includeSharedAudience: false });
    if (!loaded) throw new Error('Missing candidate fixture');
    const prepared = await loaded.prepareJsonUpdate({ header: loaded.artifact.header, body: 'settled' });
    expect(prepared).toMatchObject({ ok: true });
    expect(mockGet.mock.calls.filter(([url]) => url.endsWith('/v1/artifacts/candidate')),
      'one resource load for the domain mutation').toHaveLength(1);
    if (!prepared.ok) throw new Error(prepared.errorCode);
    await expect(prepared.assertCurrent()).resolves.toBeUndefined();
    currentMode = mode === 'plain' ? 'e2ee' : 'plain';
    await expect(prepared.assertCurrent()).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    currentMode = mode;
    controller.abort(new Error('cancelled'));
    await expect(prepared.assertCurrent()).rejects.toMatchObject({ message: 'cancelled' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each(['plain', 'e2ee'] as const)('admits a direct Artifact update once (%s)', async mode => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = mode === 'plain' ? { token: 'token', encryption: null }
      : { token: 'token', encryption: { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const seal = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    const getAccountEncryptionMode = vi.fn(async () => mode);
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'direct-update', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
      dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: seal({ title: 'Direct update' }), body: seal({ body: 'original' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockResolvedValue({ status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } });
    await expect(store.update({ artifactId: 'direct-update', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { title: 'Direct update' }, body: 'updated' })).resolves.toMatchObject({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
    expect(getAccountEncryptionMode).toHaveBeenCalledTimes(1);
  });

  it.each(['plain', 'e2ee'] as const)('admits each Review mutation once and reuses its resource read (%s)', async mode => {
    const machineKey = new Uint8Array(randomBytes(32));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials = mode === 'plain' ? { token, encryption: null }
      : { token, encryption: { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey),
        contentRoot: deriveAccountContentRootV2(machineKey) } };
    const serverIdentityId = 'srv_review_admission';
    const currentness = mode === 'e2ee' ? await createAccountSealCurrentnessFixture(credentials, serverIdentityId) : null;
    const getAccountEncryptionMode = vi.fn(async () => mode);
    const store = createAccountArtifactStore({ credentials, serverIdentityId, getAccountEncryptionMode });
    let row: Record<string, unknown> | undefined;
    mockGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      if (`${target.pathname}${target.search}` === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && currentness) {
        return { status: 200, data: currentness };
      }
      return { status: row ? 200 : 404,
        data: url.endsWith('/recipients') ? ArtifactAccessRecipientCensusResponseV1Schema.parse({
          artifactId: 'review-admission', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
          dataEncryptionKey: row?.dataEncryptionKey, callerDataEncryptionKey: row?.dataEncryptionKey, recipients: [],
        }) : row };
    });
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      if (row && input.reviewMetadata && input.header === undefined && input.body === undefined) {
        return { status: 200, data: { success: true } };
      }
      const version = row ? Number(row.bodyVersion) + 1 : 1;
      row = { ...row, ...input, id: 'review-admission', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: version === 1 ? row : { success: true, headerVersion: version, bodyVersion: version } };
    });
    const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(store));
    const input = { reviewId: 'review-admission', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1 };
    const started = await records.start(input);
    const binding = started.reviewRound;
    expect(binding.roundOrdinal).toBe(1);
    expect(getAccountEncryptionMode, 'create admits Account mode once').toHaveBeenCalledTimes(1);
    expect(mockGet.mock.calls.filter(([url]) => url.endsWith('/v1/artifacts/review-admission'))).toHaveLength(0);
    getAccountEncryptionMode.mockClear(); mockGet.mockClear(); mockPost.mockClear();
    await records.linkWorkflowRun({ ...input, ...binding, workflowRunId: 'workflow', updateHandle: started.updateHandle });
    expect(getAccountEncryptionMode, 'a contentless link leaves mode admission to Home').not.toHaveBeenCalled();
    expect(mockGet.mock.calls.filter(([url]) => url.endsWith('/v1/artifacts/review-admission')),
      'link consumes its acknowledged create basis').toHaveLength(0);
    expect(mockPost).toHaveBeenCalledTimes(1);
    const linkPayload = readCarrierMutation(mockPost.mock.calls[0]?.[1]);
    expect(linkPayload).toMatchObject({ expectedHeaderVersion: 1, expectedBodyVersion: 1,
      reviewMetadata: { currentRoundOrdinal: 1, workflowRunId: 'workflow' } });
    expect(linkPayload).not.toHaveProperty('header');
    expect(linkPayload).not.toHaveProperty('body');
    for (const mutate of [
      () => records.settle({ ...binding, outcome: 'completed', finishedAt: 2, runs: [] }),
      () => records.start({ ...input, startedAt: 3, newRound: true }),
    ]) {
      getAccountEncryptionMode.mockClear(); mockGet.mockClear(); mockPost.mockClear();
      await mutate();
      expect(getAccountEncryptionMode, 'one mode admission per Review mutation').toHaveBeenCalledTimes(1);
      expect(mockGet.mock.calls.filter(([url]) => url.endsWith('/v1/artifacts/review-admission')),
        'the mutation consumes the row already read').toHaveLength(1);
      expect(mockPost.mock.calls.filter(([url]) => url.endsWith('/v1/artifacts/review-admission'))).toHaveLength(1);
    }
    expect((await records.read(input.reviewId))?.rounds).toMatchObject([
      { ordinal: 1, state: 'completed' }, { ordinal: 2, state: 'running' },
    ]);
    mockPost.mockClear();
    mockPost.mockResolvedValue({ status: 200, data: { success: false, error: 'version-mismatch',
      currentHeaderVersion: 9, currentBodyVersion: 9 } });
    const settlement = { reviewId: input.reviewId, roundOrdinal: 2, outcome: 'cancelled' as const, finishedAt: 4, runs: [] };
    await expect(records.settle(settlement)).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    mockPost.mockClear();
    getAccountEncryptionMode.mockResolvedValueOnce(mode === 'plain' ? 'e2ee' : 'plain');
    await expect(records.settle(settlement)).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    expect(mockPost).not.toHaveBeenCalled();
    const controller = new AbortController();
    mockGet.mockImplementation(async () => {
      controller.abort(new Error('review cancelled'));
      return { status: 200, data: row };
    });
    await expect(records.settle({ ...settlement, signal: controller.signal })).rejects.toThrow('review cancelled');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('keeps read-for-update cancellation before the write', async () => {
    const controller = new AbortController();
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'approval', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind: 'example.v1' }),
      body: encodePlainArtifactStoredContent({ body: 'original' }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockResolvedValue({ status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } });
    const current = await store.readForUpdate('approval', { signal: controller.signal, prepareRecipients: false });
    expect(current?.artifact.body).toBe('original');
    if (!current) throw new Error('Missing read-for-update fixture');
    controller.abort(new Error('cancelled'));
    await expect(current.update({ header: current.artifact.header, body: 'replacement' }))
      .rejects.toMatchObject({ message: 'cancelled' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each(['plain', 'e2ee'] as const)('opens qualified %s envelopes with the existing codec and refuses Account mode mismatches', async mode => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = mode === 'plain' ? { token: 'token', encryption: null }
      : { token: 'token', encryption: { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const seal = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    const envelope = { header: seal({ kind: 'plugin_ui_artifact.v1' }), body: seal({ body: 'verified archive' }),
      dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER };
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    await expect(store.openStoredEnvelope(envelope)).resolves.toEqual({ header: { kind: 'plugin_ui_artifact.v1' }, body: 'verified archive' });
    const mismatch = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode === 'plain' ? 'e2ee' : 'plain' });
    await expect(mismatch.openStoredEnvelope(envelope)).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
  });

  it('does not release qualified envelope content after mode retirement or cancellation', async () => {
    const envelope = { header: encodePlainArtifactStoredContent({}), body: encodePlainArtifactStoredContent({ body: 'private' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
    let first = true;
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => { if (first) { first = false; return 'plain'; } return 'e2ee'; } });
    await expect(store.openStoredEnvelope(envelope)).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    const controller = new AbortController();
    const cancelled = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => { controller.abort(new Error('cancelled')); return 'plain'; } });
    await expect(cancelled.openStoredEnvelope(envelope, { signal: controller.signal })).rejects.toThrow('cancelled');
  });

  it.each([
    { status: 503, serverError: 'database_transaction_conflict_exhausted', code: 'database_transaction_conflict_exhausted' },
    { status: 503, serverError: 'database_connection_unavailable', code: 'database_connection_unavailable' },
    { status: 503, serverError: 'database_transaction_timeout', code: 'database_transaction_timeout' },
    { status: 403, serverError: 'PRIVATE_RESPONSE', code: 'create_failed' },
    { status: 500, serverError: 'PRIVATE_RESPONSE', code: 'create_failed' },
    { status: 409, serverError: 'PRIVATE_RESPONSE', code: 'conflict' },
  ])('preserves safe create failure status/code ($status, $code)', async ({ status, serverError, code }) => {
    mockPost.mockResolvedValue({ status, data: { error: serverError, private: 'PRIVATE_RESPONSE' } });
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const failure: unknown = await store.create({ header: {}, body: 'approval' }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code });
    expect(readHttpStatus(failure)).toBe(status);
    expect(JSON.stringify(failure)).not.toContain('PRIVATE_RESPONSE');
    expect(JSON.stringify(failure)).not.toContain('synthetic-token');
  });

  it.each(['create', 'update'] as const)('retains the signed publication refusal through Artifact %s to its deployment consumer', async operation => {
    mockGet.mockResolvedValue({ status: 200, data: { id: 'receipt', ownerAccountId: 'owner', access: 'owner',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: 'deployment-receipt.v1' }),
      body: encodePlainArtifactStoredContent({ body: 'original' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockResolvedValue({ status: 401, data: { error: 'invalid_token',
      authorizationRefusal: 'deployment_publication_purpose' } });
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const input = { artifactId: 'receipt', header: { kind: 'deployment-receipt.v1' }, body: 'private content',
      authorizationHeaders: async () => ({ 'x-happier-action-execution-authorization': 'signed-proof',
        [requesterAccountEncryptionMode]: 'plain' as const }) };
    const failure: unknown = await (operation === 'create' ? store.create(input)
      : store.update({ ...input, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'action_forbidden', cause: { ok: false, errorCode: 'action_forbidden',
      error: 'action_forbidden (home_signed_authorization_rejected:deployment_publication_purpose)' } });
    expect(readHttpStatus(failure)).toBe(401);
    expect(readDeploymentAuthorizationFailure(failure)).toMatchObject({ errorCode: 'action_forbidden',
      error: 'action_forbidden (home_signed_authorization_rejected:deployment_publication_purpose)' });
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(failure)).not.toContain('signed-proof');
    expect(JSON.stringify(failure)).not.toContain('private content');
  });

  it.each([401, 403, 503])('retains Artifact read refusal causes through deployment and public CLI output (%s)', async status => {
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const response = { status, data: status === 503 ? { error: 'PRIVATE_RESPONSE' }
      : ExternalActionHttpErrorSchema.parse({ error: status === 401 ? 'invalid_token' : 'credential_scope_denied',
        authorizationRefusal: 'deployment_child_http' }) };
    mockGet.mockResolvedValue(response);
    mockPost.mockResolvedValue(response);
    const options = { prepareRecipients: false, authorizationHeaders: async () => ({
      'x-happier-action-execution-authorization': 'signed-proof', [requesterAccountEncryptionMode]: 'plain' as const }) };
    for (const { read, signed } of [
      { read: () => store.read('candidate', options), signed: true },
      { read: () => store.readForUpdate('candidate', options), signed: true },
      { read: () => store.readHeader('candidate', { prepareRecipients: false }), signed: false },
    ]) {
      const error: unknown = await read().catch((error: unknown) => error);
      const code = signed && status !== 503 ? 'action_forbidden'
        : status === 401 ? 'not_authenticated' : 'artifact_read_unavailable';
      expect(error).toMatchObject({ code });
      const failure = normalizeActionExecuteResult(projectDeploymentFailure(code, error));
      if (failure.ok) throw new Error('Failed Artifact read cannot become success');
      const output = projectCliActionFailure(failure);
      expect(output).toMatchObject({ code, failureCause: { errorClass: 'HttpStatusError', httpStatus: status,
        phase: signed && status !== 503 ? 'home.authorization.deployment_child_http' : 'artifacts.read' } });
      expect(JSON.stringify(output)).not.toMatch(/signed-proof|synthetic-token|PRIVATE_RESPONSE/u);
    }
  });

  it.each([503, 403])('preserves typed HTTP status without response secrets on Artifact list, header and body failures (%s)', async status => {
    mockGet.mockResolvedValue({ status, data: { error: 'PRIVATE_RESPONSE' } });
    mockPost.mockResolvedValue({ status, data: { error: 'PRIVATE_RESPONSE' } });
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    for (const read of [() => store.list(), () => store.createHeaderReader()('doc'), () => store.read('doc'),
      () => store.accessGrants.list({ artifactId: 'doc' }),
      () => store.readBodies([{ artifactId: 'doc', ownerAccountId: 'owner', access: 'owner', header: { kind: 'role.v1' },
        headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }])]) {
      const failure: unknown = await read().catch((error: unknown) => error);
      expect(readHttpStatus(failure)).toBe(status);
      expect(classifyServerEndpointError(failure)).toMatchObject({ kind: status === 503 ? 'server_error' : 'auth_failed', retryable: status === 503, statusCode: status });
      expect(JSON.stringify(failure)).not.toContain('PRIVATE_RESPONSE');
      expect(JSON.stringify(failure)).not.toContain('synthetic-token');
    }
  });

  beforeEach(() => {
    sealingHome.currentness = undefined;
    mockDelete.mockReset();
    mockGet.mockReset();
    mockPatch.mockReset();
    mockPost.mockReset();
    mockPut.mockReset();
    mockRequest.mockReset();
    resetServerFeaturesClientForTests();
  });
  afterEach(() => { vi.unstubAllGlobals(); resetServerFeaturesClientForTests(); });

  it('retains the typed storage failure after the existing revision update retry budget is exhausted', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'approval', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({}),
      body: encodePlainArtifactStoredContent({ body: 'original' }), headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 1,
    } });
    mockPost.mockResolvedValue({ status: 503, data: { error: 'database_transaction_conflict_exhausted' } });
    await expect(store.update({ artifactId: 'approval', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: {}, body: 'replacement' })).resolves.toMatchObject({ ok: false,
        errorCode: 'database_transaction_conflict_exhausted', error: 'database_transaction_conflict_exhausted' });
  });

  it('preserves the Home edit refusal for a Design its requester can view', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'shared-design', ownerAccountId: 'owner', access: 'view', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: 'design_work.v1', title: 'Design' }),
      body: encodePlainArtifactStoredContent({ body: 'original' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    } });
    mockPost.mockResolvedValue({ status: 403, data: { error: 'artifact_view_only' } });
    await expect(store.update({ artifactId: 'shared-design', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'design_work.v1', title: 'Design' }, body: 'replacement',
      mutationAuthorizationHeaders: async () => ({ authorization: 'Bearer requester' }),
    })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_view_only' });
  });

  it.each(['retired', 'aborted', 'forbidden'] as const)('does not retry a revision update after live admission is %s', async outcome => {
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const controller = new AbortController();
    let current = true;
    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'retry-admission', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: 'example.v1' }),
      body: encodePlainArtifactStoredContent({ body: 'original' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    } });
    mockPost.mockImplementation(async () => {
      if (outcome === 'forbidden') return { status: 403, data: { error: 'artifact_access_forbidden' } };
      current = false;
      if (outcome === 'aborted') controller.abort(new Error('cancelled'));
      return { status: 503, data: { error: 'upstream_error' } };
    });
    const updating = store.update({ artifactId: 'retry-admission', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'example.v1' }, body: 'replacement', signal: controller.signal,
      beforeWrite: () => { if (!current) throw Object.assign(new Error('retired'), { code: 'admission_retired' }); },
    });
    if (outcome === 'forbidden') await expect(updating).resolves.toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
    else await expect(updating).rejects.toMatchObject(outcome === 'aborted' ? { message: 'cancelled' } : { code: 'admission_retired' });
    // A second HTTP write would outlive its admitted invocation or retry a
    // definitive refusal. Native effects and internal policies stay real.
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it.each(['keep_both', 'update', 'replace'] as const)('resubmits a shared Memory duplicate review with %s through the real CLI admission and CAS', async kind => {
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null };
    let stored = { id: artifactId, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'memory_doc.v1', title: 'Team payment runbook' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, index: [
        { id: 'original', text: 'Verify payment webhook signatures before acknowledgement.', createdAtMs: 1, sourceSessionRef: null },
      ], topics: [] }) }), headerVersion: 2, bodyVersion: 2, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
    const priorBody = stored.body;
    const reads: string[] = [];
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      reads.push(path);
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === `/v1/artifacts/${artifactId}`) return { status: 200, data: stored };
      if (path === `/v1/artifacts/${artifactId}/revisions/2`) return { status: 200, data: { bodyVersion: 2, body: priorBody, createdAt: 1, sizeBytes: Buffer.byteLength(priorBody) } };
      if (path === `/v1/artifacts/${artifactId}/revisions`) return { status: 200, data: {
        revisions: [{ bodyVersion: 2, body: priorBody, createdAt: 1, sizeBytes: Buffer.byteLength(priorBody) }],
        retentionCount: 10,
      } };
      if (path === `/v1/artifacts/${artifactId}/access/grants`) return { status: 200, data: {
        artifactId, ownerAccountId: 'owner', access: 'owner', grants: [{ principal: { kind: 'team', teamId: 'team' },
          accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Payments' } }],
      } };
      if (path === '/v1/public-shares') return { status: 200, data: { publicShares: [] } };
      throw new Error(`Unexpected Memory HTTP read: ${path}`);
    });
    mockPost.mockImplementation(async (url: string, wire: Record<string, unknown>) => {
      expect(new URL(url).pathname).toBe(`/v1/artifacts/${artifactId}`);
      expect(wire).toMatchObject({ expectedHeaderVersion: 2, expectedBodyVersion: 2 });
      stored = { ...stored, body: String(wire.body), headerVersion: 3, bodyVersion: 3 };
      return { status: 200, data: { success: true, headerVersion: 3, bodyVersion: 3 } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials, sessionId: 'cli-global',
      mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'http://127.0.0.1:24599' }));
    const context = { surface: 'cli' as const, serverId: 'home', authority: 'present_user' as const, bypassApprovals: true };
    const request = { ref: { kind: 'doc' as const, artifactId, serverId: 'home' }, expectedRevision: { headerVersion: 2, bodyVersion: 2 },
      text: 'Verify payment webhook signatures and reuse a stable idempotency key.' };
    const review = await executor.execute('memory.remember', request, context);
    expect(review).toMatchObject({ ok: true, result: { errorCode: 'memory_duplicate_choice_required', ref: request.ref,
      revision: request.expectedRevision, candidates: [{ factId: 'original' }] } });
    expect(mockPost).not.toHaveBeenCalled();
    const selected = { ...request, duplicateChoice: { kind, expectedRevision: request.expectedRevision,
      ...(kind === 'keep_both' ? {} : { factId: 'original' }) } };
    const saved = await executor.execute('memory.remember', selected, context);
    expect(saved).toMatchObject({ ok: true, result: { revision: { headerVersion: 3, bodyVersion: 3 },
      receipt: { undo: { artifactId, bodyVersion: 2, expectedRevision: { headerVersion: 3, bodyVersion: 3 } } } } });
    if (!saved.ok) throw new Error(saved.errorCode);
    const { MemoryMutationResultV1Schema } = await import('@happier-dev/protocol/prompts/library/memoryActionsV1');
    const undo = MemoryMutationResultV1Schema.parse(saved.result).receipt?.undo;
    if (!undo) throw new Error('Expected the committed Memory receipt to allow Undo');
    const { MemoryDocBodyV1Schema } = await import('@happier-dev/protocol/prompts/library/memoryDocV1');
    const envelope = decodePlainArtifactStoredContent(stored.body) as { body: string };
    const body = MemoryDocBodyV1Schema.parse(JSON.parse(envelope.body));
    expect(body.index).toHaveLength(kind === 'keep_both' ? 2 : 1);
    if (kind !== 'keep_both') {
      expect(body.index[0]).toMatchObject({ text: request.text, supersedes: 'original' });
      expect(body.topics.find(topic => topic.title === 'archive')?.facts[0]?.id).toBe('original');
    }
    expect(reads).toContain(`/v1/artifacts/${artifactId}/access/grants`);
    expect(await executor.execute('memory.remember', selected, context)).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    if (kind === 'replace') {
      mockPost.mockImplementationOnce(async (url: string, wire: unknown) => {
        expect(new URL(url).pathname).toBe(`/v1/artifacts/${artifactId}/revisions/2/restore`);
        expect(wire).toMatchObject({ expectedHeaderVersion: 3, expectedBodyVersion: 3 });
        stored = { ...stored, body: priorBody, headerVersion: 4, bodyVersion: 4 };
        return { status: 200, data: { success: true, headerVersion: 4, bodyVersion: 4 } };
      });
      expect(await executor.execute('artifact.revisions.restore', undo, context)).toMatchObject({ ok: true,
        result: { artifactId, revision: { headerVersion: 4, bodyVersion: 4 } } });
      expect(stored.body).toBe(priorBody);
    } else {
      stored = { ...stored, headerVersion: 4, bodyVersion: 4 };
    }
    expect(await executor.execute('artifact.revisions.restore', undo, context)).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(mockPost).toHaveBeenCalledTimes(kind === 'replace' ? 2 : 1);
  });

  it.each(['plain', 'e2ee'] as const)('seals prepared Doc decisions through the existing %s Artifact codec and rejoins without rewriting', async (mode) => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = { token: 'token', encryption: mode === 'plain' ? null : { type: 'dataKey' as const, machineKey,
      publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const seal = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    const proposalRef = { kind: 'discussion' as const, discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'proposal' };
    const expectedRevision = { headerVersion: 2, bodyVersion: 3 };
    const settled = { proposalRef, docEditProposalDispositionV1: { state: 'accepted',
      acceptedRevision: { headerVersion: 2, bodyVersion: 4 }, decidedBy: { accountId: 'owner', atMs: 1 } } };
    mockGet.mockResolvedValue({ status: 200, data: { id: 'doc', ownerAccountId: 'owner', access: 'owner',
      encryptionMode: mode, publicAudience: 'none', dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 2, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1,
      header: seal({ kind: 'doc.v1', title: 'Doc' }), body: seal({ body: 'original' }) } });
    mockPost.mockResolvedValue({ status: 200, data: settled });
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    const execute = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    const context = { surface: 'ui' as const, serverId: 'home' };
    await expect(execute({ actionId: 'doc.edit.accept', input: { proposalRef, expectedRevision,
      preparation: { doc: { ref: { kind: 'doc', serverId: 'home', artifactId: 'doc' }, revision: expectedRevision }, body: 'reviewed replacement' } }, context })).resolves.toEqual(settled);
    const [url, packet] = mockPost.mock.calls[0]!;
    expect(new URL(url).pathname).toBe(DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.accept);
    const wire = DocEditAcceptTransportInputV1Schema.parse(packet);
    expect(resource.mode === 'plain' ? decodePlainArtifactStoredContent(wire.preparation!.body)
      : decryptWithDataKey(decodeBase64(wire.preparation!.body), resource.dataKey)).toEqual({ body: 'reviewed replacement' });
    if (mode === 'e2ee') expect(JSON.stringify(packet)).not.toContain('reviewed replacement');
    mockGet.mockClear();
    await expect(execute({ actionId: 'doc.edit.accept', input: { proposalRef, expectedRevision }, context })).resolves.toEqual(settled);
    await expect(execute({ actionId: 'doc.edit.decline', input: { proposalRef }, context })).resolves.toEqual(settled);
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockPost.mock.calls.slice(1).map(([path, body]) => [new URL(path).pathname, body])).toEqual([
      [DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.accept, { proposalRef, expectedRevision }],
      [DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.decline, { proposalRef }],
    ]);
    mockPost.mockResolvedValueOnce({ status: 403, data: { error: 'doc_edit_proposal_access_denied' } });
    await expect(execute({ actionId: 'doc.edit.decline', input: { proposalRef }, context })).resolves.toMatchObject({ ok: false, errorCode: 'doc_edit_proposal_access_denied' });
  });

  it('seals a Canvas replacement with the reviewer’s Artifact key and declines without reading it', async () => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = { token: 'token', encryption: { type: 'dataKey' as const, machineKey,
      publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode: 'e2ee' });
    if (resource.mode !== 'e2ee') throw new Error('Expected the encrypted key fixture');
    const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    const proposalRef = { kind: 'discussion' as const, discussion: { serverId: 'home', discussionId: 'thread' }, messageId: 'proposal' };
    const expectedRevision = { headerVersion: 2, bodyVersion: 3 };
    const proposal = { v: 1, target: { v: 1, ref: { serverId: 'home', artifactId: 'canvas' },
      baseRevision: expectedRevision, frameId: 'desktop', frameRevision: 3, nodeId: 'copy' },
      operations: [{ op: 'set_text', nodeId: 'copy', text: 'Approved text' }] } as const;
    const decidedBy = { accountId: 'reviewer', atMs: 1 };
    const discussion = vi.fn(async () => ({ v: 1, serverId: 'home', discussionId: 'thread', hasMoreOlder: false,
      messageSeq: 1, incomplete: false, messages: [{
        id: 'proposal', discussionId: 'thread', messageRef: proposalRef, localId: 'draft', seq: 1, authorAccountId: 'agent-owner',
        content: { kind: 'canvas_edit_proposal', proposal }, accountActor: { v: 1, accountId: 'agent-owner', profile: null },
        producerV1: null, mentionedAccountIds: [], createdAt: 1, docEditProposalDispositionV1: { state: 'open' },
      }] }));
    mockGet.mockResolvedValue({ status: 200, data: { id: 'canvas', ownerAccountId: 'reviewer', access: 'owner',
      encryptionMode: 'e2ee', publicAudience: 'none', dataEncryptionKey: resource.dataEncryptionKey,
      ...expectedRevision, seq: 1, createdAt: 1, updatedAt: 1, header: seal({ kind: 'design_work.v1' }), body: seal({ body: 'original' }) } });
    mockPost.mockResolvedValueOnce({ status: 200, data: { proposalRef, docEditProposalDispositionV1: {
      state: 'accepted', acceptedRevision: { ...expectedRevision, bodyVersion: 4 }, decidedBy } } });
    const context = { surface: 'cli', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } } as const;
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'e2ee' });
    const afterAccept = vi.fn(async () => { expect(mockPost).toHaveBeenCalledTimes(1); });
    const prepare = vi.fn<import('@happier-dev/protocol/artifacts/artifactCollaborationActionsV1').PrepareCanvasEditCandidateV1>(
      (_proposal, _artifact, _bytes, source) => {
        source?.afterAccept(afterAccept);
        return 'reviewed replacement';
      });
    await expect(store.decideCanvasEditProposal({ decision: 'accept', proposalRef, expectedRevision }, context, discussion, prepare))
      .resolves.toMatchObject({ docEditProposalDispositionV1: { state: 'accepted' } });
    expect(prepare).toHaveBeenCalledWith(proposal, { header: { kind: 'design_work.v1' }, body: 'original', revision: expectedRevision }, undefined,
      expect.objectContaining({ message: expect.objectContaining({ messageRef: proposalRef }) }));
    expect(afterAccept).toHaveBeenCalledOnce();
    const [url, packet] = mockPost.mock.calls[0]!;
    expect(new URL(url).pathname).toBe(CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.accept);
    const wire = CanvasEditAcceptTransportInputV1Schema.parse(packet);
    expect(decryptWithDataKey(decodeBase64(wire.preparation!.body), resource.dataKey)).toEqual({ body: 'reviewed replacement' });
    expect(JSON.stringify(packet)).not.toContain('reviewed replacement');
    mockGet.mockClear();
    const declineRef = { ...proposalRef, messageId: 'other-proposal' };
    mockPost.mockResolvedValueOnce({ status: 200, data: {
      proposalRef: declineRef, docEditProposalDispositionV1: { state: 'declined', decidedBy },
    } });
    await expect(store.decideCanvasEditProposal({ decision: 'decline', proposalRef: declineRef }, context, discussion, prepare))
      .resolves.toMatchObject({ docEditProposalDispositionV1: { state: 'declined' } });
    expect(new URL(mockPost.mock.calls[1]![0]).pathname).toBe(CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.decline);
    await expect(store.decideCanvasEditProposal({ decision: 'decline', proposalRef: declineRef },
      { ...context, authority: 'account_automation' }, discussion, prepare))
      .resolves.toMatchObject({ ok: false, errorCode: 'doc_edit_proposal_present_person_required' });
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('refuses an unsupported source-bearing binary shape before upload', async () => {
    const memoryDecisionSource = { kind: 'session' as const, session: { serverId: 'home', sessionId: 'source' }, messageId: 'committed' };
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const input = { header: { title: 'Memory' }, binary: { bytes: new Uint8Array([0]), mime: 'application/octet-stream' }, memoryDecisionSource };
    mockPost.mockResolvedValue({ status: 400, data: { error: 'Unexpected upload' } });
    await expect(store.create(input)).rejects.toMatchObject({ code: 'memory_decision_source_unsupported' });
    await expect(store.update({ ...input, artifactId: '11111111-1111-4111-8111-111111111111', expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'memory_decision_source_unsupported' });
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('refuses source writes without effects or ordinary-route fallback on an older Home', async () => {
    const memoryDecisionSource = { kind: 'session' as const, session: { serverId: 'home', sessionId: 'source' }, messageId: 'committed' };
    let stored: Record<string, unknown> | undefined;
    const mutations: string[] = [];
    const paths: string[] = [];
    // Axios is the network boundary. Model the predecessor's ordinary create/update
    // routes, including stripping unknown source metadata, but no new operation.
    mockPost.mockImplementation(async (url: string, wire) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/v1/artifacts') {
        mutations.push(path);
        stored = { ...wire, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return { status: 200, data: stored };
      }
      if (path === '/v1/artifacts/memory-decision') {
        mutations.push(path);
        stored = { ...stored, body: wire.body, bodyVersion: 2 };
        return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
      }
      return { status: 404, data: { error: 'Route not found' } };
    });
    mockGet.mockImplementation(async () => ({ status: 200, data: stored }));
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const header = { kind: 'memory_doc.v1', title: 'Memory' };
    await store.create({ artifactId: 'memory-decision', header, body: 'original' });
    const before = stored;
    await expect(store.create({ artifactId: 'new-memory', header, body: 'decision', memoryDecisionSource }))
      .rejects.toMatchObject({ code: 'memory_decision_source_unsupported' });
    await expect(store.update({ artifactId: 'memory-decision', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header, body: 'changed', memoryDecisionSource })).resolves.toMatchObject({ ok: false, errorCode: 'memory_decision_source_unsupported' });
    expect(stored).toBe(before);
    expect(mutations).toEqual(['/v1/artifacts']);
    expect(paths).toEqual(['/v1/artifacts', '/v1/artifacts/memory-decision/create', '/v1/artifacts/memory-decision/memory-decision']);
  });

  it('carries the exact decision source on create and correction without persisting it as document content', async () => {
    const { CoordinationMessageRefV1Schema } = await import('@happier-dev/protocol/discussions/references');
    const memoryDecisionSource = CoordinationMessageRefV1Schema.parse({ kind: 'discussion',
      discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'committed-message' });
    let stored: Record<string, unknown> | undefined;
    const writes: Record<string, unknown>[] = [];
    mockPost.mockImplementation(async (_url, wire) => {
      writes.push(wire);
      if (!stored) {
        stored = { ...wire, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
          publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return { status: 200, data: stored };
      }
      return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    mockGet.mockImplementation(async () => ({ status: 200, data: stored }));
    const store = createCliApprovalsArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' }).promptLibraryStore;
    const created = await store.create!({ header: { kind: 'memory_doc.v1', title: 'Memory' }, body: 'decision', memoryDecisionSource });
    const artifactId = typeof created === 'string' ? created : created.artifactId;
    await store.update({ artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'memory_doc.v1', title: 'Memory' }, body: 'corrected decision', memoryDecisionSource });
    expect(writes).toMatchObject([{ memoryDecisionSource }, { memoryDecisionSource,
      expectedHeaderVersion: 1, expectedBodyVersion: 1 }]);
    expect(decodePlainArtifactStoredContent(writes[1]!.body as string)).toEqual({ body: 'corrected decision' });
  });

  it.each([
    ['memory_decision_source_unavailable', 404], ['memory_decision_source_unsupported', 409],
    ['memory_decision_disclosure_denied', 403],
  ] as const)('retains decision admission refusal %s on create and update', async (error, status) => {
    const memoryDecisionSource = { kind: 'session' as const, session: { serverId: 'home', sessionId: 'source' }, messageId: 'committed' };
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockResolvedValue({ status, data: { error } });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'memory', ownerAccountId: 'owner', access: 'owner',
      encryptionMode: 'plain', publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      header: encodePlainArtifactStoredContent({ kind: 'memory_doc.v1', title: 'Memory' }),
      body: encodePlainArtifactStoredContent({ body: 'decision' }) } });
    await expect(store.create({ header: { kind: 'memory_doc.v1', title: 'Memory' }, body: 'decision', memoryDecisionSource })).rejects.toMatchObject({ code: error });
    await expect(store.update({ artifactId: 'memory', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'memory_doc.v1', title: 'Memory' }, body: 'corrected decision', memoryDecisionSource })).resolves.toMatchObject({ ok: false, errorCode: error });
  });

  it('keeps a supported source operation target refusal distinct from an absent operation', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const memoryDecisionSource = { kind: 'session' as const, session: { serverId: 'home', sessionId: 'source' }, messageId: 'committed' };
    mockGet.mockResolvedValue({ status: 200, data: { id: 'memory', ownerAccountId: 'owner', access: 'owner',
      encryptionMode: 'plain', publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      header: encodePlainArtifactStoredContent({ kind: 'memory_doc.v1', title: 'Memory' }),
      body: encodePlainArtifactStoredContent({ body: 'decision' }) } });
    mockPost.mockResolvedValue({ status: 404, data: { error: 'Artifact not found' } });
    await expect(store.update({ artifactId: 'memory', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'memory_doc.v1', title: 'Memory' }, body: 'corrected', memoryDecisionSource }))
      .resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
  });

  it.each(['cold', 'warm'] as const)('opens complete Role sources with one finite %s admission and only selected body batches', async observation => {
    const { default: http } = await vi.importActual<typeof import('axios')>('axios');
    mockGet.mockImplementation(http.get);
    mockPost.mockImplementation(http.post);
    const accountId = 'owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const store = createCredentialedAccountArtifactStore({ token, encryption: null });
    const channel = observation === 'warm' ? await createRequesterCurrentnessSocketHarness() : undefined;
    let holder: ReturnType<typeof acquireRequesterAccountEncryptionCurrentness> | undefined;
    let mode: 'plain' | 'e2ee' = 'plain';
    let modeReads = 0;
    let identityReads = 0;
    let unavailableMode = false;
    let listAudience: 'owner' | 'shared' | 'empty' = 'owner';
    let afterBatch: (() => Promise<void>) | undefined;
    const rows = Array.from({ length: 502 }, (_, index) => ({ id: `artifact-${index}`, ownerAccountId: 'owner',
      access: 'owner' as const, encryptionMode: 'plain' as const, publicAudience: 'none' as const,
      kind: 'other' as const, kindHint: index >= 500 ? 'role.v1' : 'memory_doc.v1',
      header: encodePlainArtifactStoredContent(index >= 500 ? { kind: 'role.v1', name: 'Custom role' } : { kind: 'memory_doc.v1', title: 'Unrelated' }),
      body: encodePlainArtifactStoredContent({ body: index >= 500 ? JSON.stringify(BUILT_IN_ROLES_V1.builder) : 'Unrelated private body' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 2, bodyVersion: 3,
      seq: index, createdAt: 1, updatedAt: 1000 - index }));
    const listUrls: URL[] = [];
    const batches: string[][] = [];
    let batchOutcome: 'success' | 'changed' | 'refused' | 'incomplete' | 'unavailable' | 'held' = 'success';
    let onHeldBatch: (() => void) | undefined;
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      let result: unknown;
      if (request.method === 'GET' && url.pathname === '/v1/account/encryption') {
        modeReads++;
        result = { mode: unavailableMode ? 'unknown' : mode, updatedAt: 1 };
      } else if (request.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        identityReads++;
        result = createAccountEncryptionCurrentnessFixture({ mode });
      } else if (request.method === 'GET' && url.pathname === '/v1/artifacts') {
        request.resume();
        listUrls.push(url);
        const selectedKinds: unknown = url.searchParams.has('kinds') ? JSON.parse(url.searchParams.get('kinds')!) : undefined;
        const candidates = url.searchParams.has('unclassified') ? []
          : Array.isArray(selectedKinds) ? rows.filter(row => selectedKinds.includes(row.kindHint)) : rows;
        const cursor = url.searchParams.get('cursor');
        const lastId = cursor ? JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')).id : undefined;
        const start = lastId === undefined ? 0 : candidates.findIndex(row => row.id === lastId) + 1;
        const items = listAudience === 'empty' ? [] : candidates.slice(start, start + Number(url.searchParams.get('limit') ?? 500)).map(({ body, ...row }) =>
          ({ ...row, ...(listAudience === 'shared' ? { ownerAccountId: 'foreign-owner', access: 'view' } : {}),
            ...(url.searchParams.get('includeBody') ? { body } : {}) }));
        result = artifactListResponse(url.toString(), items);
      } else if (request.method === 'POST' && url.pathname === '/v1/artifacts/read') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const input = ArtifactReadBatchInputV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        batches.push(input.artifactIds);
        if (batchOutcome === 'held') { onHeldBatch?.(); return; }
        if (batchOutcome === 'unavailable') {
          response.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unavailable' }));
          return;
        }
        const items = input.artifactIds.map(artifactId => batchOutcome === 'refused'
          ? { artifactId, ok: false as const, error: 'artifact_not_found' as const, status: 404 as const, retryable: false }
          : { artifactId, ok: true as const, artifact: { ...rows.find(row => row.id === artifactId)!,
            ...(batchOutcome === 'changed' ? { headerVersion: 4, bodyVersion: 5,
              updatedAt: artifactId === 'artifact-501' ? 2 : 1,
              header: encodePlainArtifactStoredContent({ kind: 'role.v1', name: BUILT_IN_ROLES_V1.reviewer.name }),
              body: encodePlainArtifactStoredContent({ body: JSON.stringify(BUILT_IN_ROLES_V1.reviewer) }) } : {}) }, recipientCensus: null });
        result = ArtifactReadBatchResponseV1Schema.parse({ items: batchOutcome === 'incomplete' ? items.slice(1) : items });
        await afterBatch?.();
      } else {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(result));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing_loopback_address');
      const serverBaseUrl = `http://127.0.0.1:${address.port}`;
      await runWithServerHttpBaseUrl(serverBaseUrl, async () => {
        if (channel) {
          holder = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl });
          await holder.read();
        }
        const read = createRoleSourceReaderV1({ artifactStore: store });
        const samples: { modeReads: number; elapsedMs: number }[] = [];
        const measure = async () => {
          const before = modeReads;
          const startedAt = performance.now();
          const inventory = await read();
          samples.push({ modeReads: modeReads - before, elapsedMs: performance.now() - startedAt });
          return inventory;
        };
        const inventory = await measure();
        for (let repeat = 1; repeat < 5; repeat++) await measure();
        expect(inventory.status).toBe('ready');
        expect(RoleActionOutputSchemasV1['roles.list'].parse({ items: inventory.entries, diagnostics: inventory.diagnostics }).items)
          .toHaveLength(Object.keys(BUILT_IN_ROLES_V1).length + 2);
        expect(inventory.entries.filter(entry => entry.roleId.startsWith('artifact-'))).toEqual(
          ['artifact-500', 'artifact-501'].map(roleId => ({ roleId, role: BUILT_IN_ROLES_V1.builder,
            revision: { headerVersion: 2, bodyVersion: 3 }, shared: false, viewOnly: false, migratedFromV0_2: false })));
        expect(listUrls).toHaveLength(5);
        expect(listUrls.every(url => !url.searchParams.has('includeBody'))).toBe(true);
        expect(batches).toEqual(Array.from({ length: 5 }, () => ['artifact-500', 'artifact-501']));
        expect(samples.map(sample => sample.modeReads)).toEqual(Array.from({ length: 5 }, () => observation === 'cold' ? 2 : 0));
        expect(identityReads).toBe(observation === 'cold' ? 0 : 1);
        // Body-bearing transport pages use the same outward admission as the
        // selected-body route, not one extra fresh read per physical page.
        const beforeBodyPages = modeReads;
        const bodyPages = await store.list({ includeBody: true, limit: 1000 });
        expect(bodyPages.items).toHaveLength(502);
        expect(bodyPages.items.every(item => typeof item.body === 'string')).toBe(true);
        expect(modeReads - beforeBodyPages).toBe(observation === 'cold' ? 2 : 0);
        // Admission belongs to this invocation, not the retained store. A cold
        // second header-only list must acquire its own fresh fallback.
        if (observation === 'cold') {
          const beforeSecondList = modeReads;
          await store.list({ kind: 'role.v1' });
          expect(modeReads - beforeSecondList).toBe(1);
          mode = 'e2ee';
          await expect(store.list({ kind: 'role.v1' })).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
          mode = 'plain';
          unavailableMode = true;
          await expect(store.list({ kind: 'role.v1' })).rejects.toMatchObject({ code: 'account_encryption_mode_unavailable' });
          unavailableMode = false;
        }
        // Shared rows follow their owner's persisted mode, never this
        // recipient Account's unrelated mode. Empty inventories need no mode.
        mode = 'e2ee';
        for (const audience of ['shared', 'empty'] as const) {
          listAudience = audience;
          const before = modeReads;
          expect((await store.list({ kind: 'role.v1' })).items).toHaveLength(audience === 'shared' ? 2 : 0);
          expect(modeReads).toBe(before);
        }
        listAudience = 'owner';
        mode = 'plain';
        batchOutcome = 'changed';
        expect((await read()).entries.filter(entry => entry.roleId.startsWith('artifact-'))).toEqual(
          ['artifact-501', 'artifact-500'].map(roleId => ({ roleId, role: BUILT_IN_ROLES_V1.reviewer,
            revision: { headerVersion: 4, bodyVersion: 5 }, shared: false, viewOnly: false, migratedFromV0_2: false })));
        // Revocation between discovery and detail must not become an empty ready catalog.
        batchOutcome = 'refused';
        expect(await read()).toMatchObject({ status: 'partial', diagnostics: [
          { source: 'artifact', artifactId: 'artifact-500', reason: 'invalid_stored_content' },
          { source: 'artifact', artifactId: 'artifact-501', reason: 'invalid_stored_content' },
        ] });
        batchOutcome = 'incomplete';
        await expect(read()).rejects.toMatchObject({ code: 'artifact_read_invalid' });
        batchOutcome = 'unavailable';
        await expect(read()).rejects.toMatchObject({ code: 'artifact_read_unavailable', status: 503 });
        // A body response cannot borrow the earlier inventory's admission after
        // authority changes, delivered through the incumbent pushed observation.
        batchOutcome = 'success';
        afterBatch = async () => {
          mode = 'e2ee';
          await channel?.push(accountId, createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }));
        };
        await expect(read()).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
        afterBatch = undefined;
        mode = 'plain';
        await channel?.push(accountId, createAccountEncryptionCurrentnessFixture({ mode }));
        batchOutcome = 'held';
        const held = new Promise<void>(resolve => { onHeldBatch = resolve; });
        const controller = new AbortController();
        const pending = read(controller.signal);
        const cancelled = expect(pending).rejects.toMatchObject({ code: 'ERR_CANCELED' });
        await held;
        controller.abort();
        await cancelled;
      });
    } finally {
      await holder?.dispose();
      await channel?.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each([401, 403, 503])('keeps HTTP %i distinct from definitive Artifact absence', async (status) => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status, data: { error: 'unavailable' } });
    await expect(store.read('required-doc')).rejects.toMatchObject({
      code: status === 401 ? 'not_authenticated' : 'artifact_read_unavailable', status,
    });
    mockGet.mockResolvedValue({ status: 404, data: { error: 'not_found' } });
    expect(await store.read('required-doc')).toBeNull();
  });

  it('retains the captured Artifact read database cause without certifying the enclosing Action effect', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 503, data: {
      error: 'database_connection_unavailable', statusCode: 503, private: 'private-storage-message',
    } });
    const error: unknown = await store.read('required-doc').catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 'artifact_read_unavailable', status: 503, cause: {
      ok: false, errorCode: 'artifact_read_unavailable', failureCause: {
        phase: 'home.database.transaction', errorClass: 'HttpStatusError',
        errorCode: 'database_connection_unavailable', httpStatus: 503,
      },
    } });
    expect(JSON.stringify(error)).not.toContain('private-storage-message');
    expect(JSON.stringify(error)).not.toContain('synthetic-token');
    expect(error).not.toHaveProperty('effectAttempted');
    expect(error).not.toHaveProperty('cause.effectAttempted');
  });

  it.each(['plain', 'e2ee'] as const)('keeps malformed decoded %s headers distinct from definitive Artifact absence', async mode => {
    const machineKey = new Uint8Array(randomBytes(32));
    const credentials = mode === 'plain' ? { token: 'token', encryption: null }
      : { token: 'token', encryption: { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) } };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const seal = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, resource.dataKey), 'base64');
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    const read = () => store.read('required-doc', { prepareRecipients: false });
    const readForUpdate = () => store.readForUpdate('required-doc', { prepareRecipients: false });
    for (const header of [null, 'invalid', 1, []]) {
      mockGet.mockResolvedValue({ status: 200, data: {
        id: 'required-doc', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: seal(header), body: seal({ body: 'Retained content' }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      } });
      for (const readArtifact of [read, readForUpdate]) {
        await expect(readArtifact()).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
      }
    }
    mockGet.mockResolvedValue({ status: 404, data: { error: 'not_found' } });
    for (const readArtifact of [read, readForUpdate]) expect(await readArtifact()).toBeNull();
  });

  it.each([
    ['read', 'Failed to get artifact'],
    ['readHeader', 'Failed to get artifacts'],
  ] as const)('keeps an HTTP 500 %s outage retryable instead of reporting locked encryption material', async (operation, error) => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 500, data: { error } });
    mockPost.mockResolvedValue({ status: 200, data: { projection: 'headers', items: [
      { artifactId: 'required-doc', ok: false, error: 'artifact_content_unavailable', status: 500, retryable: true },
    ] } });

    const request = operation === 'read' ? store.read('required-doc') : store.readHeader('required-doc');

    await expect(request).rejects.toMatchObject({ code: 'artifact_read_unavailable', status: 500 });
  });

  it.each([
    ['a key that has not arrived yet', { reason: 'key_not_held' }, 'key_not_held'],
    ['content that is damaged', {}, undefined],
  ])('tells a Source setup reader about %s', async (_name, body, reason) => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 409, data: { error: 'artifact_content_unavailable', ...body } });
    const error = await store.read('published-document', { projectSourceId: 'source' }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ArtifactEncryptionMaterialUnavailableError);
    const cause = projectActionFailureCauseV1(error);
    expect(cause.errorCode).toBe('artifact_encryption_material_unavailable');
    expect('nativeErrorReason' in cause ? cause.nativeErrorReason : undefined).toBe(reason);
  });

  it('preserves the stale Source setup refusal', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 409, data: { error: 'project_setup_review_unavailable' } });
    await expect(store.read('published-document', { projectSourceId: 'source' }))
      .rejects.toMatchObject({ code: 'project_setup_review_unavailable', status: 409 });
  });

  it.each(['plain', 'e2ee'] as const)('lists server-selected %s approval headers without acquiring bodies', async mode => {
    const secret = randomBytes(32);
    const credentials = ownerCredentials(mode, secret);
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
        serverId: 'home', accountId: 'owner', sessionId: 'session-1', machineId: 'machine-1',
        runId: 'run-1', runOccurrenceId: 'occurrence-1', actionId: 'session.title.set', requestId: 'request-1' },
      actionId: 'session.title.set', actionArgs: { sessionId: 'session-1', title: 'Approved' }, summary: 'Review',
    });
    const header = buildApprovalRequestArtifactHeaderV1(request);
    let wire: Record<string, unknown> = {};
    mockPost.mockImplementationOnce(async (_url: string, input: unknown) => {
      wire = readCarrierMutation(input);
      return { status: 200, data: { id: 'selected', headerVersion: 1, bodyVersion: 1 } };
    });
    await store.create({ artifactId: 'selected', header, body: JSON.stringify(request) });
    mockPost.mockClear();
    const contentKey = mode === 'plain' ? null : await openEnvelopeAs(deviceCustody(secret), wire.dataEncryptionKey);
    // Reuse the actual writer's envelopes at the HTTP boundary. The list
    // projection carries no body even when the retained body is unreadable.
    const rows = Array.from({ length: 704 }, (_, index) => ({
      id: `approval-${index}`, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: mode,
      header: contentKey ? encodeBase64(encryptWithDataKey(header, contentKey)) : wire.header,
      dataEncryptionKey: wire.dataEncryptionKey, headerVersion: 1, bodyVersion: 1,
      kind: 'other', kindHint: 'approval_request.v1', approvalState: 'open', approvalSessionId: 'session-1',
      seq: index, createdAt: 1, updatedAt: 704 - index,
    }));
    const reads: URL[] = [];
    mockGet.mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      reads.push(parsed);
      expect(parsed.pathname).toBe('/v1/artifacts');
      expect(parsed.searchParams.has('includeBody')).toBe(false);
      if (parsed.searchParams.has('approvalStates')) expect(JSON.parse(parsed.searchParams.get('approvalStates')!)).toEqual(['open']);
      return { status: 200, data: artifactListResponse(url,
        parsed.searchParams.has('cursor') ? rows.slice(500) : rows.slice(0, 500)) };
    });
    const page = await store.list({ kinds: ['approval_request.v1'], approvalStates: ['open'], limit: 704 });
    expect(page.coverage).toBe('complete');
    expect(page.items).toHaveLength(704);
    expect(page.items[0]).toMatchObject({ header: { kind: 'approval_request.v1', actionId: 'session.title.set',
      approvalStatus: 'open', sessionId: 'session-1', machineId: 'machine-1', runId: 'run-1' }, createdAt: 1, updatedAt: 704 });
    expect(page.items.every(item => !Object.hasOwn(item, 'body'))).toBe(true);
    expect(reads).toHaveLength(2);
    expect(mockPost).not.toHaveBeenCalled();
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAction: createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null,
        authorizationHeaders: () => async () => ({}) }),
    });
    const context = { surface: 'cli', serverId: 'home', authority: 'present_user', runtimeAccountId: 'owner', expectedAccountId: 'owner' } as const;
    for (const selection of [{ kind: 'approval_request.v1' },
      { kinds: ['approval_request.v1', 'target_action_approval.v1'], approvalStates: ['open'] }]) {
      const result = await executor.execute('artifact.list', { ...selection, limit: 704 }, context);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.errorCode);
      expect(ArtifactActionOutputSchemasV1['artifact.list'].parse(result.result).items).toHaveLength(704);
    }
    expect(await executor.execute('artifact.list', { limit: 704 }, context)).toMatchObject({ ok: true, result: { items: [] } });
    expect(mockPost).not.toHaveBeenCalled();
    expect(await executor.execute('artifact.list', { kind: 'approval_request.v1', limit: 704 }, { ...context,
      externalActionCredential: { accountId: 'owner', principalId: 'api', credentialId: 'credential',
        grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['artifact.list'] } } },
    })).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    const mismatch = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode === 'plain' ? 'e2ee' : 'plain' });
    await expect(mismatch.list({ kinds: ['approval_request.v1'], approvalStates: ['open'], limit: 704 }))
      .rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
  // Opens 704 sealed header keys in each of four lists, about 4.5 ms per key.
  }, 120_000);

  it.each(['plain', 'e2ee'] as const)('acquires an exact %s header without requesting an unreadable body', async mode => {
    const secret = randomBytes(32);
    const dataKey = randomBytes(32);
    const credentials = { token: 'token', encryption: mode === 'plain' ? null : {
      type: 'dataKey' as const, publicKey: x25519.getPublicKey(secret), machineKey: secret,
    } };
    const authorityReads: unknown[] = [];
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async options => {
      authorityReads.push(options?.usage);
      return mode;
    } });
    const header = { v: 1, kind: 'memory_doc.v1', title: 'Selected memory' };
    const selected = { id: 'selected', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
      publicAudience: 'none',
      header: mode === 'plain' ? encodePlainArtifactStoredContent(header) : encodeBase64(encryptWithDataKey(header, dataKey)),
      dataEncryptionKey: mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
        : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: credentials.encryption!.publicKey, randomBytes })),
      headerVersion: 2, bodyVersion: 3, seq: 4, createdAt: 1, updatedAt: 2 };
    // The actual server refuses a full Plain read before disclosing a readable
    // header when the stored body cannot be opened. Header projection is a
    // distinct, existing authenticated transport contract, not a decode trick.
    mockGet.mockResolvedValue({ status: 409, data: { error: 'artifact_content_unavailable' } });
    mockPost.mockImplementation(async (url: string, input: unknown) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts/read');
      expect(input).toEqual({ artifactIds: ['selected'], projection: 'headers' });
      return { status: 200, data: { projection: 'headers', items: [
        { artifactId: 'selected', ok: true, artifact: selected },
      ] } };
    });

    expect(await store.readHeader('selected', { prepareRecipients: false })).toMatchObject({
      artifactId: 'selected', header, headerVersion: 2, bodyVersion: 3,
    });
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(authorityReads.every(usage => usage === 'identity')).toBe(true);
  });

  it('only opens the admitted Review with the exact envelope delivered to its guest', async () => {
    const dataKey = randomBytes(32);
    const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const [recipient, kem] = await Promise.all([createXWingDraft11Recipient(randomBytes(32)), loadXWingDraft11()]);
    const seal = () => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'review', suite: 'other', dataKey, recipientPublicKey: recipient.publicKey, kem, randomBytes,
    }));
    const dataEncryptionKey = seal();
    const reviewKey = projectRequesterReviewArtifactKey({
      discussionId: 'selected', reviewDataKey: encodeBase64(dataKey), dataEncryptionKey,
    });
    const store = createAccountArtifactStore({ reviewKey,
      accountContent: { accountId: 'guest', encryption: null }, getAccountEncryptionMode: async () => 'e2ee',
    });
    const options = { prepareRecipients: false, authorizationHeaders: async () => ({ authorization: 'signed-artifact-read' }) };
    const header = { v: 1, kind: 'review.v1', reviewId: 'selected', title: 'Review' };
    const stored = { id: 'selected', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'e2ee', publicAudience: 'none',
      header: encodeBase64(encryptWithDataKey(header, dataKey)),
      body: encodeBase64(encryptWithDataKey({ body: JSON.stringify({ v: 1, rounds: [] }) }, dataKey)),
      dataEncryptionKey, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockResolvedValueOnce({ status: 200, data: stored });
    expect(await store.read('selected', options)).toMatchObject({ header });
    mockGet.mockResolvedValueOnce({ status: 200, data: { ...stored, dataEncryptionKey: seal() } });
    await expect(store.read('selected', options))
      .rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    mockGet.mockResolvedValueOnce({ status: 200, data: { ...stored, id: 'another' } });
    await expect(store.read('another', options))
      .rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
  });

  it.each(['plain', 'e2ee'] as const)('opens only an exact %s header while retaining mode, recipient and cancellation checks', async mode => {
    const secret = randomBytes(32);
    const dataKey = randomBytes(32);
    const credentials = { token: 'token', encryption: mode === 'plain' ? null : {
      type: 'dataKey' as const, publicKey: x25519.getPublicKey(secret), machineKey: secret,
    } };
    let accountMode = mode;
    const store = createAccountArtifactStore({ credentials,
      // The observation owner publishes changes; readers consume that identity.
      getAccountEncryptionMode: async () => accountMode });
    const header = { v: 1, kind: 'memory_doc.v1', title: 'Selected memory' };
    const stored = { id: 'selected', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode, publicAudience: 'none',
      header: mode === 'plain' ? encodePlainArtifactStoredContent(header) : encodeBase64(encryptWithDataKey(header, dataKey)),
      body: 'unreadable-body-envelope', dataEncryptionKey: mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
        : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: credentials.encryption!.publicKey, randomBytes })),
      headerVersion: 2, bodyVersion: 3, seq: 4, createdAt: 1, updatedAt: 2 };
    let storedBody: unknown = stored.body;
    let storedBodyVersion: unknown = stored.bodyVersion;
    let onRecipientRead: (() => void) | undefined;
    mockGet.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/v1/artifacts') return { status: 200,
        data: [{ ...stored, body: undefined }, { ...stored, id: 'unrelated', encryptionMode: 'invalid', header: 'locked' }] };
      if (url.endsWith('/recipients')) {
        onRecipientRead?.();
        return { status: 200, data: { artifactId: stored.id, ownerAccountId: stored.ownerAccountId,
          access: stored.access, encryptionMode: mode, dataEncryptionKey: stored.dataEncryptionKey,
          callerDataEncryptionKey: stored.dataEncryptionKey, recipients: [] } };
      }
      return { status: 200, data: { ...stored, body: storedBody, bodyVersion: storedBodyVersion } };
    });
    const headerResponse = () => {
      const { body: _body, ...artifact } = stored;
      return { status: 200, data: { projection: 'headers', items: [{ artifactId: 'selected', ok: true, artifact }] } };
    };
    mockPost.mockImplementation(async (url: string, input: unknown) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts/read');
      expect(input).toEqual({ artifactIds: ['selected'], projection: 'headers' });
      return headerResponse();
    });
    expect(await store.readHeader('selected', { prepareRecipients: false })).toMatchObject({ artifactId: 'selected', header, headerVersion: 2, bodyVersion: 3 });
    expect(mockGet.mock.calls.some(([url]) => String(url).endsWith('/recipients'))).toBe(false);
    expect(mockPost).toHaveBeenCalledTimes(1);
    const readHeader = store.createHeaderReader();
    expect(await readHeader('selected')).toMatchObject({ artifactId: 'selected', header, headerVersion: 2, bodyVersion: 3 });
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockGet.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/artifacts/selected')).toEqual([]);
    expect(mockGet.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/artifacts')).toEqual([]);
    const currentHeader = { ...header, title: 'Current memory' };
    stored.header = mode === 'plain' ? encodePlainArtifactStoredContent(currentHeader) : encodeBase64(encryptWithDataKey(currentHeader, dataKey));
    expect(await readHeader('selected')).toMatchObject({ header: currentHeader });
    stored.header = mode === 'plain' ? encodePlainArtifactStoredContent(header) : encodeBase64(encryptWithDataKey(header, dataKey));
    await expect(store.read('selected')).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    storedBody = { invalid: 'body envelope' };
    storedBodyVersion = undefined;
    const headerWithoutBody = await readHeader('selected');
    expect(headerWithoutBody).toMatchObject({ artifactId: 'selected', header, bodyVersion: 3 });
    await expect(store.read('selected')).rejects.toMatchObject({ code: 'artifact_read_invalid' });
    const missingVersionResponse = headerResponse();
    Reflect.deleteProperty(missingVersionResponse.data.items[0]!.artifact, 'bodyVersion');
    mockPost.mockResolvedValueOnce(missingVersionResponse);
    await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_read_invalid' });
    mockPost.mockResolvedValueOnce({ status: 200, data: null });
    await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_read_invalid' });
    const otherHeaderResponse = headerResponse();
    otherHeaderResponse.data.items[0]!.artifact.id = 'other';
    mockPost.mockResolvedValueOnce(otherHeaderResponse);
    await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_read_invalid' });
    const body = { body: 'Other private content' };
    mockGet.mockResolvedValueOnce({ status: 200, data: { ...stored, id: 'other',
      body: mode === 'plain' ? encodePlainArtifactStoredContent(body) : encodeBase64(encryptWithDataKey(body, dataKey)) } });
    await expect(store.read('selected')).rejects.toMatchObject({ code: 'artifact_read_invalid' });
    if (mode === 'e2ee') {
      onRecipientRead = () => { accountMode = 'plain'; };
      await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
      onRecipientRead = undefined;
      accountMode = mode;
    }
    accountMode = mode === 'plain' ? 'e2ee' : 'plain';
    await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    // Recipients follow the actual owner's mode, independently of their own Account.
    stored.access = 'view';
    expect(await store.readHeader('selected')).toMatchObject({ header, access: 'view' });
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(store.readHeader('selected', { signal: controller.signal })).rejects.toThrow('cancelled');
    const duringRead = new AbortController();
    mockPost.mockImplementationOnce(async () => {
      duringRead.abort(new Error('cancelled'));
      return headerResponse();
    });
    await expect(store.readHeader('selected', { signal: duringRead.signal })).rejects.toThrow('cancelled');
    mockPost.mockResolvedValueOnce({ status: 200, data: { projection: 'headers', items: [
      { artifactId: 'selected', ok: false, error: 'artifact_not_found', status: 404, retryable: false },
    ] } });
    expect(await store.readHeader('selected')).toBeNull();
    mockPost.mockResolvedValueOnce({ status: 404, data: { error: 'route_not_found' } });
    await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_read_unavailable', status: 404 });
    mockPost.mockResolvedValueOnce({ status: 503, data: { error: 'unavailable' } });
    await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_read_unavailable', status: 503 });
    stored.header = 'unreadable-header-envelope';
    await expect(store.readHeader('selected')).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
  });

  it('reports an older Home signed-in route as unavailable without an anonymous fallback', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 404, data: { error: 'route_not_found' } });
    await expect(store.joinSignedInLink({ input: { lookupId: 'lookup' } }, {
      consumeSecret: async () => 'a'.repeat(43), onOpened: () => { throw new Error('must not open'); },
    })).rejects.toMatchObject({ code: 'artifact_access_unavailable', status: 404 });
    expect(mockGet.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/v1/artifact-signed-in-links/lookup/join']);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('joins a signed-in link with admitted requester headers and no installed bearer', async () => {
    const mountedHome = 'http://127.0.0.1:24599/mounted/home';
    const path = '/v1/artifact-signed-in-links/lookup/join';
    const requesterHeaders = { 'x-happier-action-execution-authorization': 'signed-proof',
      [requesterAccountEncryptionMode]: 'plain' as const };
    const authorizationHeaders = vi.fn<ArtifactRequestAuthorizationHeaders>().mockResolvedValue(requesterHeaders);
    const store = createAccountArtifactStore({ accountContent: { accountId: 'requester', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: { subject: { kind: 'artifact', id: 'artifact-1' }, artifactId: 'artifact-1',
      authorAccountId: 'author', recipientAccountId: 'requester', recipientContentKey: { status: 'unavailable', reason: 'plain_account' },
      encryptionMode: 'plain', encryptedDataKey: null, keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
      content: { kind: 'artifact', header: encodePlainArtifactStoredContent({ title: 'Requester artifact' }),
        body: encodePlainArtifactStoredContent({ body: 'Requester body' }), headerVersion: 1, bodyVersion: 1 } } });
    mockPost.mockResolvedValue({ status: 200, data: { artifactId: 'artifact-1', ownerAccountId: 'author', access: 'view' } });

    await expect(runWithServerHttpBaseUrl(mountedHome, () => store.joinSignedInLink({ input: { lookupId: 'lookup' } }, {
      consumeSecret: async () => 'a'.repeat(43), authorizationHeaders,
    }))).resolves.toEqual({ artifactId: 'artifact-1', authorAccountId: 'author', follow: true });

    expect(authorizationHeaders).toHaveBeenNthCalledWith(1, { method: 'GET', path });
    expect(authorizationHeaders).toHaveBeenNthCalledWith(2, { method: 'POST', path, body: {} });
    expect(mockGet.mock.calls[0]?.[0]).toBe(`${mountedHome}${path}`);
    expect(mockGet.mock.calls[0]?.[1].headers).toEqual(requesterHeaders);
    expect(mockPost.mock.calls[0]).toEqual([`${mountedHome}${path}`, {}, expect.objectContaining({ headers: requesterHeaders })]);
  });

  it.each(['legacy', 'dataKey'] as const)('joins an encrypted signed-in link with the real Account content key (%s credentials)', async credentialType => {
    const recoverySecret = new Uint8Array(randomBytes(32));
    const dataKeyPair = x25519.utils.randomSecretKey();
    const encryption = credentialType === 'legacy' ? { type: 'legacy' as const, secret: recoverySecret }
      : deviceCustody(dataKeyPair);
    const contentSecret = credentialType === 'legacy' ? deriveAccountMachineKeyFromRecoverySecret(recoverySecret) : dataKeyPair;
    const contentPublic = x25519.getPublicKey(contentSecret);
    const signingSecret = new Uint8Array(randomBytes(32));
    const signingPublic = ed25519.getPublicKey(signingSecret);
    const recipientContentKey = { status: 'available', accountSigningPublicKey: Buffer.from(signingPublic).toString('hex'),
      contentPublicKey: encodeBase64(contentPublic), contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
        accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: contentPublic })) };
    const dataKey = new Uint8Array(randomBytes(32)), secret = 'a'.repeat(43);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'recipient' })).toString('base64url')}.signature`;
    // The join read carries this Account's X-Wing recipient, signed for this Home.
    const signed = await createAccountSealCurrentnessFixture(sealAtHome({ token, encryption }), SEALING_HOME_ID);
    const store = createAccountArtifactStore({ credentials: { token, encryption }, getAccountEncryptionMode: async () => 'e2ee' });
    mockGet.mockResolvedValue({ status: 200, data: { subject: { kind: 'artifact', id: 'artifact-1' }, artifactId: 'artifact-1',
      signedXWingRecipient: signed.signedXWingRecipient, recipientEd25519Pk: signed.recipientEd25519Pk,
      authorAccountId: 'author', recipientAccountId: 'recipient', recipientContentKey, encryptionMode: 'e2ee',
      encryptedDataKey: sealPublicShareDataKeyV1({ dataKey, secret, randomBytes: length => new Uint8Array(randomBytes(length)) }),
      keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
      content: { kind: 'artifact', header: encodeBase64(encryptWithDataKey({}, dataKey)),
        body: encodeBase64(encryptWithDataKey({ body: 'release' }, dataKey)), headerVersion: 1, bodyVersion: 1 } } });
    mockPost.mockResolvedValue({ status: 200, data: { artifactId: 'artifact-1', ownerAccountId: 'author', access: 'view' } });
    await expect(store.joinSignedInLink({ input: { lookupId: 'lookup' } }, { consumeSecret: async () => secret, onOpened: () => undefined }))
      .resolves.toEqual({ artifactId: 'artifact-1', authorAccountId: 'author', follow: true });
    const body = mockPost.mock.calls[0]![1] as { keyEnvelope: { encryptedDataKey: string } };
    expect(await openEnvelopeAs(encryption, body.keyEnvelope.encryptedDataKey)).toEqual(dataKey);
  });
  it.each([undefined, 'off', 'open', 'view_only'] as const)(
    'sends an explicit anonymous public-link comment mode from the CLI (%s)', async commentMode => {
      const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
      mockGet.mockResolvedValue({ status: 200, data: {
        id: 'document', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent({ title: 'Document' }),
        body: encodePlainArtifactStoredContent({ body: 'Document content' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      } });
      mockPost.mockResolvedValue({ status: 503, data: { error: 'public_share_isolation_unavailable' } });
      const onPublicLinkIssued = vi.fn();
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
        artifactAction: createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store),
          resolvePublishCaller: async () => null, onPublicLinkIssued }),
      });
      expect(await executor.execute('artifact.public_link.create', { artifactId: 'document',
        ...(commentMode === undefined ? {} : { commentMode }) },
      { surface: 'cli', serverId: 'home', authority: 'present_user',
        presentUserConfirmation: { actionId: 'artifact.public_link.create' } }))
        .toMatchObject({ ok: false, errorCode: 'public_share_isolation_unavailable' });
      expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/v1/public-shares'),
        expect.objectContaining({ subject: { kind: 'artifact', id: 'document' }, commentMode: commentMode ?? 'off' }),
        expect.objectContaining({ validateStatus: expect.any(Function) }));
      expect(onPublicLinkIssued).not.toHaveBeenCalled();
    });

  it.each(['encrypted', 'plain', 'unavailable'] as const)('handles a %s public review through the CLI Action', async kind => {
    const mode = kind === 'plain' ? 'plain' : 'e2ee';
    const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url') + '.signature';
    const credentials = { token, encryption: mode === 'plain' ? null
      : { type: 'legacy' as const, secret: new Uint8Array(32).fill(7), legacyContentKey: new Uint8Array(32).fill(9) } };
    const artifactKey = await createResourceDataKey({ credentials, mode, purpose: 'artifact', suite: 'legacy' });
    const recipient = kind === 'unavailable'
      ? { token, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } } : credentials;
    const key = await createResourceDataKey({ credentials: recipient, mode, purpose: 'discussion', suite: 'legacy' });
    const seal = async (value: unknown) => key.mode === 'plain' ? { t: 'plain', v: value }
      : { t: 'encrypted', c: encodeBase64(await sealSessionDataKeyBundleV0(value, key.dataKey), 'base64') };
    const discussionId = 'discussion-1';
    const guest = { v: 1, parts: [{ t: 'text', text: 'Can you clarify?' }], publicReview: { name: 'Guest' } };
    const reply = { v: 1, parts: [{ t: 'text', text: 'Of course' }], publicReview: { name: 'Owner' } };
    const reaction = { kind: 'unicode', emoji: '👍' } as const;
    const reactionTarget = { targetKind: 'discussion_message', targetId: 'guest-1', actorId: 'guest-actor' } as const;
    const equalityToken = deriveMessageReactionEqualityTokenV1(reactionTarget, reaction, key.dataKey);
    const reactionPayload = await seal(reaction);
    const reviewPath = '/v1/public-shares/share-1/review-comments';
    mockGet.mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === reviewPath) return { status: 200, data: {
        discussionId, nextBeforeSeq: null, comments: [
          { id: 'guest-1', mine: false, createdAt: 1, author: 'guest', hidden: false, content: await seal(guest),
            reactions: [{ ...reactionTarget, equalityToken, encryptedPayload: reactionPayload, mine: false }] },
        ],
      } };
      if (pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: {
        id: discussionId, ownerAccountId: 'owner', encryptionMode: mode, anchor: null, access: 'owner',
        keyReadiness: true, dataEncryptionKey: key.dataEncryptionKey, creationLocalId: null,
        titleContent: await seal({ v: 1, title: 'Review' }),
        latestMessage: { id: 'guest-1', localId: null, seq: 1, authorAccountId: null, accountActor: null,
          producerV1: null, content: await seal(guest), createdAt: 1 },
        messageSeq: 1, lastReadSeq: null,
        unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false,
          askAgent: true, sendToSession: true, manageAccess: true, leave: false },
      } } };
      throw new Error(`Unexpected GET ${pathname}`);
    });
    const header = { title: 'Document' };
    mockPost.mockImplementation(async (url: string, body: { comment: { content: unknown } }) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/artifacts/read') return { status: 200, data: { projection: 'headers', items: [{
        artifactId: 'document', ok: true, artifact: { id: 'document', ownerAccountId: 'owner', access: 'owner',
          publicAudience: 'none', encryptionMode: mode,
          dataEncryptionKey: artifactKey.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
          header: artifactKey.mode === 'plain' ? encodePlainArtifactStoredContent(header)
            : encodeBase64(encryptWithDataKey(header, artifactKey.dataKey), 'base64'),
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 },
      }] } };
      expect(pathname).toBe(reviewPath);
      return { status: 200, data: { comment: { id: 'owner-1', replyTo: 'guest-1', mine: true, createdAt: 2, content: body.comment.content } } };
    });
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAction: createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null }),
    });
    const target = { artifactId: 'document', shareId: 'share-1' };
    const context = { surface: 'cli', serverId: 'home', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const outcome = await executor.execute('artifact.public_link.comments.reply', { ...target,
      comment: { localId: 'local-1', replyTo: 'guest-1', content: { t: 'plain', v: reply } },
    }, { ...context, presentUserConfirmation: { actionId: 'artifact.public_link.comments.reply' } });
    const replies = mockPost.mock.calls.filter(([url]) => new URL(String(url)).pathname === reviewPath);
    if (kind === 'unavailable') {
      expect(outcome).toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
      expect(replies).toEqual([]);
      return;
    }
    expect(outcome).toMatchObject({ ok: true });
    expect(replies).toHaveLength(1);
    const posted = replies[0]![1].comment.content;
    if (key.mode === 'e2ee') {
      expect(posted).toMatchObject({ t: 'encrypted', c: expect.any(String) });
      await expect(openSessionDataKeyBundleV0(decodeBase64(posted.c, 'base64'), key.dataKey))
        .resolves.toMatchObject({ status: 'authenticated', value: reply });
    } else {
      expect(posted).toEqual({ t: 'plain', v: reply });
    }
    await expect(executor.execute('artifact.public_link.comments.list', target, context)).resolves.toMatchObject({
      ok: true, result: { discussionId, comments: [{ id: 'guest-1', content: guest,
        reactions: [{ actorId: reactionTarget.actorId, equalityToken, reaction, mine: false }] }] },
    });
  });

  it.each([
    { data: { error: 'public_share_isolation_unavailable' }, expected: { errorCode: 'public_share_isolation_unavailable' } },
    { data: { error: 'untrusted_server_detail' }, expected: { errorCode: 'public_share_request_failed' } },
    { data: { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' }, expected: {
      errorCode: 'database_transaction_timeout', effectAttempted: false,
      failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_timeout', httpStatus: 503 },
    } },
  ])('normalizes an HTTP 503 public-link refusal through the public Action ($data.error)', async ({ data, expected }) => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'document', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent({ title: 'Document' }),
      body: encodePlainArtifactStoredContent({ body: 'Document content' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    } });
    mockPost.mockResolvedValue({ status: 503, data });
    const onPublicLinkIssued = vi.fn();
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAction: createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store),
        resolvePublishCaller: async () => null, onPublicLinkIssued }),
    });
    expect(await executor.execute('artifact.public_link.create', { artifactId: 'document' },
      { surface: 'cli', serverId: 'home', authority: 'present_user',
        presentUserConfirmation: { actionId: 'artifact.public_link.create' } })).toMatchObject({ ok: false, error: expected.errorCode, ...expected });
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/v1/public-shares'),
      expect.objectContaining({ subject: { kind: 'artifact', id: 'document' } }), expect.objectContaining({ validateStatus: expect.any(Function) }));
    expect(onPublicLinkIssued).not.toHaveBeenCalled();
  });

  it('preserves the Home-confirmed rollback from an Artifact read in the CLI Action', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 503, data: { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAction: createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null }),
    });
    expect(await executor.execute('artifact.get', { artifactId: 'document' },
      { surface: 'cli', serverId: 'home', authority: 'present_user' })).toMatchObject({
      ok: false, errorCode: 'artifact_read_unavailable', effectAttempted: false,
      failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_timeout', httpStatus: 503 },
    });
  });

  it('preserves the Home-confirmed rollback from a grant mutation in the CLI Action', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'document', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: 'document',
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Workflow' } }),
      body: encodePlainArtifactStoredContent({ body: 'definition' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    } });
    mockPut.mockResolvedValue({ status: 503, data: { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' } });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAccessAction: createArtifactAccessActionsV1({ read: store.read, transport: { ...store.accessGrants,
        set: (input, signal, shares) => store.accessGrants.set(input, signal, shares ? { shares } : {}),
        remove: (input, signal, shares) => store.accessGrants.remove(input, signal, shares ? { shares } : {}) } }),
    });
    expect(await executor.execute('artifact.access.grants.set', {
      artifactId: 'document', principal: { kind: 'account', accountId: 'viewer' }, accessLevel: 'view',
    }, { surface: 'cli', serverId: 'home', authority: 'present_user',
      presentUserConfirmation: { actionId: 'artifact.access.grants.set' } })).toMatchObject({
      ok: false, errorCode: 'database_transaction_timeout', effectAttempted: false,
      failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_timeout', httpStatus: 503 },
    });
  });

  it('starts shared audience projection while an encrypted Artifact recipient census is pending', async () => {
    const viewerSecret = randomBytes(32);
    const publicKey = x25519.getPublicKey(viewerSecret);
    const dataKey = randomBytes(32);
    const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: publicKey, randomBytes }));
    const store = createAccountArtifactStore({ credentials: { token: 'token',
      encryption: { type: 'dataKey', publicKey, machineKey: viewerSecret } }, getAccountEncryptionMode: async () => 'e2ee' });
    const id = '11111111-1111-4111-8111-111111111111';
    const census = Promise.withResolvers<void>();
    const censusStarted = Promise.withResolvers<void>();
    const grantReads = vi.fn();
    mockGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/access/recipients')) {
        censusStarted.resolve();
        await census.promise;
        return { status: 200, data: { artifactId: id, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
          dataEncryptionKey: envelope, callerDataEncryptionKey: envelope, recipients: [] } };
      }
      if (url.endsWith('/access/grants')) {
        grantReads();
        return { status: 200, data: { artifactId: id, ownerAccountId: 'owner', access: 'owner', grants: [] } };
      }
      return { status: 200, data: { id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
        header: encodeBase64(encryptWithDataKey({ kind: 'widget-area-layout.v1', v: 1, title: 'Dashboard' }, dataKey)),
        body: encodeBase64(encryptWithDataKey({ body: '{}' }, dataKey)), dataEncryptionKey: envelope,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const result = store.read(id);
    try {
      await Promise.race([censusStarted.promise, result]);
      await vi.waitFor(() => expect(grantReads).toHaveBeenCalledOnce());
    } finally {
      census.resolve();
      await expect(result).resolves.toMatchObject({ artifactId: id, shared: false });
    }
  });

  it.each(['widget-area-layout.v1', 'bot_template.v1'])('projects current %s sharing and header-only revision from the actual Artifact access boundary', async kind => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    let access: 'owner' | 'view' | 'edit' = 'owner';
    let grants: unknown[] = [];
    const id = '11111111-1111-4111-8111-111111111111';
    const row = () => ({ id, ownerAccountId: 'owner', access, publicAudience: 'none', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ kind, v: 1, title: 'Dashboard' }),
      body: encodePlainArtifactStoredContent({ body: '{}' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 2, bodyVersion: 3, seq: 3, createdAt: 1, updatedAt: 3 });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: new URL(url).pathname === '/v1/artifacts' ? artifactListResponse(url, [row()])
      : url.endsWith('/access/grants') ? { artifactId: id, ownerAccountId: 'owner', access, grants } : row() }));
    const transport = createAcknowledgedAccountArtifactTransport(store);
    expect(await transport.read(id)).toMatchObject({ ownerAccountId: 'owner', access: 'owner', shared: false });
    grants = [{ principal: { kind: 'account', accountId: 'viewer' }, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Viewer' } }];
    expect(await transport.read(id)).toMatchObject({ access: 'owner', shared: true });
    access = 'view';
    expect(await transport.read(id)).toMatchObject({ access: 'view', shared: true });
    expect(await store.list({ includeBody: false })).toMatchObject({ items: [{ artifactId: id, headerVersion: 2, bodyVersion: 3 }] });
    const ordinaryActions = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    const ordinaryPage = ArtifactActionOutputSchemasV1['artifact.list'].parse(await ordinaryActions({ actionId: 'artifact.list', input: {}, context: { surface: 'cli' } }));
    expect(ordinaryPage.items).toEqual([]);
    expect(await store.list({ includeBody: false })).toMatchObject({ items: [{ artifactId: id, bodyVersion: 3 }] });
  });

  it.each(['owner', 'edit'] as const)('refuses generic shared WorkBoard private pins for an admitted %s and permits safe edits', async access => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'board' } } as const;
    const instance = { v: 1, id: 'copy', definition: { kind: 'artifact', artifactId: 'private-definition' }, bindings: {} } as const;
    const board = { ...createWorkBoardV1({ id: 'board', name: 'Board' }), widgets: [{ kind: 'widget' as const,
      ref: { surface, instanceId: instance.id }, instance, size: 'medium' as const }] };
    const header = buildWorkBoardArtifactHeaderV1(board);
    let row = { id: board.id, ownerAccountId: 'owner', access, encryptionMode: 'plain', header: encodePlainArtifactStoredContent(header),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const before = { ...row };
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/access/grants')
      ? { artifactId: board.id, ownerAccountId: 'owner', access, grants: [{ principal: { kind: 'account', accountId: 'viewer' },
        accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Viewer' } }] } : row }));
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      row = { ...row, header: String(input.header), body: String(input.body), headerVersion: 2, bodyVersion: 2 };
      return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    const pinned = { ...board, widgets: [{ ...board.widgets[0], instance: { ...instance, bindings: { cloud: { kind: 'value', value: {
      nested: [{ service: { pluginId: 'com.acme.test', localId: 'cloud' }, accountId: 'private' }],
    } } } } }] };
    for (const candidateHeader of [header, { kind: 'ordinary' }]) {
      await expect(store.update({ artifactId: board.id, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
        header: candidateHeader, body: JSON.stringify(pinned) })).rejects.toMatchObject({ code: 'artifact_shared_content_forbidden' });
      expect(row).toEqual(before);
    }
    const safe = { ...board, name: 'Safe rename' };
    expect(await store.update({ artifactId: board.id, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: buildWorkBoardArtifactHeaderV1(safe), body: JSON.stringify(safe) })).toMatchObject({ ok: true, revision: { bodyVersion: 2 } });
    expect(decodePlainArtifactStoredContent(row.body)).toEqual({ body: JSON.stringify(safe) });
  });

  it('keeps public-link-only WorkBoard writes and restores private-pin safe until expiry or revocation', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'board' } } as const;
    const instance = { v: 1, id: 'copy', definition: { kind: 'artifact', artifactId: 'private-definition' }, bindings: {} } as const;
    const board = { ...createWorkBoardV1({ id: 'board', name: 'Board' }), widgets: [{ kind: 'widget' as const,
      ref: { surface, instanceId: instance.id }, instance, size: 'medium' as const }] };
    const header = buildWorkBoardArtifactHeaderV1(board);
    const pinned = { ...board, widgets: [{ ...board.widgets[0], instance: { ...instance, bindings: { cloud: { kind: 'value', value: {
      nested: [{ service: { pluginId: 'com.acme.test', localId: 'cloud' }, accountId: 'private' }],
    } } } } }] };
    let publication: { expiresAt: number | null } | null = { expiresAt: null };
    let audienceUnavailable = false;
    let row = { id: board.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', header: encodePlainArtifactStoredContent(header),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(board) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 2, bodyVersion: 2, seq: 2, createdAt: 1, updatedAt: 2 };
    mockGet.mockImplementation(async (url: string) => new URL(url).pathname === '/v1/public-shares'
      ? { status: 404, data: { error: 'not_found' } } : ({ status: 200, data: url.endsWith('/access/grants') ? { artifactId: board.id, ownerAccountId: 'owner', access: 'owner', grants: [] }
      : /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { revisions: [{ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: JSON.stringify(pinned) }),
        createdAt: 1, sizeBytes: 1 }], retentionCount: 3 }) : { ...row, publicAudience: audienceUnavailable ? undefined
          : publication && publication.expiresAt === null ? 'retained' : 'none' } }));
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      row = { ...row, header: String(input.header), body: typeof input.body === 'string' ? input.body : row.body,
        headerVersion: row.headerVersion + 1, bodyVersion: row.bodyVersion + 1 };
      return { status: 200, data: { success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
    });
    const before = { ...row };
    await expect(store.update({ artifactId: board.id, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, header,
      body: JSON.stringify(pinned) })).rejects.toMatchObject({ code: 'artifact_shared_content_forbidden' });
    await expect(store.revisions.restore({ artifactId: board.id, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, bodyVersion: 1 }))
      .rejects.toMatchObject({ code: 'artifact_shared_content_forbidden' });
    expect(row).toEqual(before);
    expect(await store.read(board.id)).toMatchObject({ shared: true, publicAudience: 'retained' });
    const actions = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await actions({ actionId: 'artifact.get', input: { artifactId: board.id }, context: { surface: 'cli' } })))
      .toMatchObject({ artifact: { publicAudience: 'retained' } });
    audienceUnavailable = true;
    await expect(store.update({ artifactId: board.id, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, header,
      body: JSON.stringify(pinned) })).rejects.toMatchObject({ code: 'content_unavailable' });
    await expect(store.revisions.restore({ artifactId: board.id, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, bodyVersion: 1 }))
      .rejects.toMatchObject({ code: 'content_unavailable' });
    await expect(store.read(board.id)).rejects.toMatchObject({ code: 'content_unavailable' });
    const ordinary = await actions({ actionId: 'artifact.get', input: { artifactId: board.id }, context: { surface: 'cli' } });
    expect(ordinary).toMatchObject({ artifact: { body: JSON.stringify(board), access: 'owner', publicAudience: 'unknown' } });
    expect(ordinary).not.toHaveProperty('artifact.shared');
    expect(await store.update({ artifactId: board.id, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, header,
      body: JSON.stringify(board) })).toMatchObject({ ok: true });
    audienceUnavailable = false;
    publication = { expiresAt: 0 };
    expect(await store.read(board.id)).toMatchObject({ shared: false });
    publication = null;
    expect(await store.read(board.id)).toMatchObject({ shared: false });
    expect(await store.update({ artifactId: board.id, expectedRevision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion },
      header, body: JSON.stringify(pinned) })).toMatchObject({ ok: true });
    expect(await store.revisions.restore({ artifactId: board.id, expectedRevision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion }, bodyVersion: 1 }))
      .toMatchObject({ ok: true });
    expect(mockGet.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/public-shares')).toBe(false);
  });

  it('ends a returned file commit when Home exceeds the Session Control HTTP budget', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const budget = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => timeout(ms === configuration.sessionControlHttpTimeoutMs ? 10 : ms));
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const lifecycle = new AbortController();
    mockPost.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 60));
      return { status: 200, data: { id: 'keep', headerVersion: 1, bodyVersion: 1 } };
    });
    try {
      await expect(store.create({ artifactId: 'keep', body: 'return', signal: lifecycle.signal,
        header: {}, returned: { v: 1, at: 1, by: { kind: 'session', id: 'worker' } } }))
        .rejects.toMatchObject({ code: 'transport_timeout' });
      expect(lifecycle.signal.aborted).toBe(false);
    } finally {
      budget.mockRestore();
    }
  });

  it('keeps the Run lifecycle on a returned file upload past the Session Control HTTP budget', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const budget = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => timeout(ms === configuration.sessionControlHttpTimeoutMs ? 10 : ms));
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const lifecycle = new AbortController();
    const artifactId = '00000000-0000-4000-8000-000000000033';
    mockPost.mockImplementation(async (url: string, wire: unknown, options: { signal: AbortSignal }) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts/content/upload');
      expect(Buffer.isBuffer(wire)).toBe(true);
      expect(options.signal).toBe(lifecycle.signal);
      await new Promise(resolve => setTimeout(resolve, 60));
      return { status: 200, data: { id: artifactId, headerVersion: 1, bodyVersion: 1 } };
    });
    try {
      await expect(store.create({ artifactId, signal: lifecycle.signal,
        header: {}, returned: { v: 1, at: 1, by: { kind: 'session', id: 'worker' } },
        binary: { bytes: Uint8Array.of(1, 2, 3), mime: 'application/octet-stream' } }))
        .resolves.toMatchObject({ artifactId, revision: { bodyVersion: 1 } });
    } finally {
      budget.mockRestore();
    }
  });

  it('lets the operation lifecycle govern slow Artifact HTTP responses and cancellation', async () => {
    // Keep Axios real: the loopback HTTP peer is the only substituted boundary,
    // so a phase-local Axios timeout rejects valid work in this regression.
    const { default: http } = await vi.importActual<typeof import('axios')>('axios');
    mockGet.mockImplementation(http.get);
    mockPost.mockImplementation(http.post);
    mockDelete.mockImplementation(http.delete);
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const lifecycle = new AbortController();
    const cancelled = new AbortController();
    const row = { id: 'read', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ title: 'Slow document' }),
      body: encodePlainArtifactStoredContent({ body: 'valid content' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 1 };
    const inventory = { totalBytes: 80, artifactLimitBytes: null, unmeasuredKinds: [],
      byKind: { artifacts: 80, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 } };
    const server = createServer((request, response) => {
      request.resume();
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (path === '/v1/features') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ features: {}, capabilities: {} }));
        return;
      }
      if (path === '/v1/artifacts/cancel') { cancelled.abort(); return; }
      if (path === '/v1/artifacts/network-failure') { request.socket.destroy(); return; }
      const data = request.method === 'DELETE' ? {}
        : request.method === 'POST' ? { id: 'create', success: true, headerVersion: 2, bodyVersion: 2 }
        : path === '/v1/artifacts/storage/usage' ? inventory
        : path === '/v1/artifacts' ? [row] : { ...row, id: decodeURIComponent(path.slice('/v1/artifacts/'.length)) };
      const respond = () => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
      // The update's prerequisite read is fast; its write exercises the slow path.
      if (request.method === 'GET' && path === '/v1/artifacts/update') { respond(); return; }
      const timer = setTimeout(respond, 15_100);
      response.once('close', () => clearTimeout(timer));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('missing_loopback_address');
      await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => {
        const results = await Promise.allSettled([
          store.read('read', { signal: lifecycle.signal }),
          store.list({ signal: lifecycle.signal }),
          store.storageInventory(lifecycle.signal),
          store.create({ artifactId: 'create', header: {}, body: 'valid content', signal: lifecycle.signal }),
          store.update({ artifactId: 'update', header: {}, body: 'changed',
            expectedRevision: { headerVersion: 1, bodyVersion: 1 }, signal: lifecycle.signal }),
          store.delete('delete', { signal: lifecycle.signal }),
        ]);
        expect(results).toMatchObject([
          { status: 'fulfilled', value: { artifactId: 'read', body: 'valid content' } },
          { status: 'fulfilled', value: { coverage: 'complete', items: [{ artifactId: 'read' }] } },
          { status: 'fulfilled', value: inventory },
          { status: 'fulfilled', value: { artifactId: 'create', revision: { headerVersion: 2, bodyVersion: 2 } } },
          { status: 'fulfilled', value: { ok: true, revision: { headerVersion: 2, bodyVersion: 2 } } },
          { status: 'fulfilled', value: { ok: true } },
        ]);
        await expect(store.delete('cancel', { signal: cancelled.signal })).rejects.toMatchObject({ code: 'ERR_CANCELED' });
        await expect(store.read('network-failure', { signal: lifecycle.signal })).rejects.toMatchObject({ code: 'ECONNRESET' });
        expect(lifecycle.signal.aborted).toBe(false);
      });
    } finally {
      lifecycle.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each(['plain', 'e2ee'] as const)('runs widget definition Actions through the real %s Account Artifact transport and refuses mode mismatch before writing', async mode => {
    const secret = randomBytes(32);
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    const rows = new Map<string, Record<string, unknown>>();
    let unavailableRecipientsFor: string | undefined;
    mockPost.mockImplementation(async (url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      const artifactId = typeof input.id === 'string' ? input.id : new URL(url).pathname.split('/')[3]!;
      const before = rows.get(artifactId);
      const version = Number(before?.bodyVersion ?? 0) + 1;
      const row = { ...before, ...input, id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode, publicAudience: 'none',
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      rows.set(artifactId, row);
      return { status: 200, data: { ...row, success: true } };
    });
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts') return { status: 200, data: [...rows.values()] };
      const artifactId = path.split('/')[3]!;
      const row = rows.get(artifactId);
      if (!row) return { status: 404, data: { error: 'not_found' } };
      if (path.endsWith('/recipients') && artifactId === unavailableRecipientsFor) return { status: 500, data: { error: 'Internal Server Error' } };
      if (path.endsWith('/access/grants')) return { status: 200, data: { artifactId, ownerAccountId: 'owner', access: 'owner', grants: [] } };
      return { status: 200, data: path.endsWith('/recipients') ? {
        artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey, recipients: [],
      } : { ...row, publicAudience: 'none' } };
    });
    const port = createWidgetDefinitionArtifactPortV1(store, { accountId: 'owner' });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      widgetAccountScope: () => ({ serverId: 'home', accountId: 'owner' }), widgetDefinitionArtifacts: port });
    const account = { serverId: 'home', accountId: 'owner' };
    const definition = { name: 'Private count', body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Private data' } } },
      sizeDeclaration: { sizes: ['medium', 'full'], defaultSize: 'medium' },
      inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false } } satisfies WidgetDefinitionDraftV1;
    const id = '11111111-1111-4111-8111-111111111111';
    const presentPerson = { surface: 'ui', authority: 'present_user', serverId: 'home', actionCaller: { kind: 'host' } } as const;
    const created = await executor.execute('widgets.definition.create', { account, artifactId: id, definition }, presentPerson);
    if (!created.ok) throw new Error(JSON.stringify(created));
    expect(created).toMatchObject({ ok: true, result: { definition: { id, name: 'Private count' } } });
    // Transport contract runs the host's approved replay; policy itself is covered at its owner.
    const updated = await executor.execute('widgets.definition.update', { account, artifactId: id, patch: { name: 'Current count' } }, { ...presentPerson, bypassApprovals: true });
    if (!updated.ok) throw new Error(JSON.stringify(updated));
    expect(updated)
      .toMatchObject({ ok: true, result: { definition: { name: 'Current count' } } });
    expect((await port.get(id))?.name).toBe('Current count');
    if (mode === 'e2ee') expect(JSON.stringify(mockPost.mock.calls)).not.toContain('Private data');
    else expect(rows.get(id)?.dataEncryptionKey).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
    const before = mockPost.mock.calls.length;
    const originalDefinitionRow = rows.get(id)!;
    rows.set(id, { ...originalDefinitionRow, encryptionMode: mode === 'plain' ? 'e2ee' : 'plain' });
    await expect(port.update(id, { name: 'Wrong mode' })).rejects.toMatchObject({
      code: mode === 'e2ee' ? 'account_mode_downgrade_unverified' : 'artifact_account_mode_mismatch',
    });
    expect(mockPost.mock.calls.length).toBe(before);
    rows.set(id, originalDefinitionRow);
    if (mode === 'e2ee') {
      // A committed definition can lose only its readback at the recipient
      // preparation HTTP boundary. This is custody, never a fresh-create hint.
      const uncertainId = '22222222-2222-4222-8222-222222222222';
      unavailableRecipientsFor = uncertainId;
      expect(await executor.execute('widgets.definition.create', { account, artifactId: uncertainId, definition },
        presentPerson)).toMatchObject({ ok: false, errorCode: 'widget_definition_ack_unknown', details: { artifactId: uncertainId } });
      expect(rows.has(uncertainId)).toBe(true);
      unavailableRecipientsFor = undefined;
      expect(await executor.execute('widgets.definition.get', { account, artifactId: uncertainId }, presentPerson))
        .toMatchObject({ ok: true, result: { definition: { id: uncertainId, name: definition.name } } });
    }
    const surface = { ...account, owner: { kind: 'pluginArea' as const, pluginId: 'example', pageId: 'overview', area: 'pinned' } };
    const area = createWidgetSurfaceArtifactPortV1(createAcknowledgedAccountArtifactTransport(store), { surface, isCurrent: () => true });
    const instance = { v: 1 as const, id: 'private-copy', definition: { kind: 'builtin' as const, id: 'session_summary' }, bindings: {} };
    await area.apply({ kind: 'add', instance });
    await area.apply({ kind: 'size', instanceId: instance.id, size: 'full' });
    const reloadedLayout = await createWidgetSurfaceArtifactPortV1(createAcknowledgedAccountArtifactTransport(store), { surface, isCurrent: () => true }).read();
    expect(flattenWidgetLayoutWidgetsV1(reloadedLayout.items)).toMatchObject([{ instance, size: 'full' }]);
    if (mode === 'e2ee') expect(JSON.stringify(mockPost.mock.calls)).not.toContain('private-copy');
    const calls = mockPost.mock.calls.length;
    const wrongModeStore = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => mode === 'plain' ? 'e2ee' : 'plain' });
    const wrongMode = createWidgetSurfaceArtifactPortV1(createAcknowledgedAccountArtifactTransport(wrongModeStore), { surface, isCurrent: () => true });
    await expect(wrongMode.apply({ kind: 'remove', instanceId: instance.id })).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    await expect(wrongModeStore.list()).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    expect(mockPost.mock.calls.length).toBe(calls);
  });

  it.each(['plain', 'e2ee'] as const)('round-trips the Home layout and setup through the incumbent %s Account Artifact codec', async mode => {
    const secret = randomBytes(32);
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    let stored: Record<string, unknown> | null = null;
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      const version = Number(stored?.bodyVersion ?? 0) + 1;
      stored = { ...stored, ...input, id: buildHomeHubArtifactIdV1('owner'), ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: { ...stored, success: true } };
    });
    mockGet.mockImplementation(async (url: string) => stored ? { status: 200, data: url.endsWith('/recipients') ? {
      artifactId: stored.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
      dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey, recipients: [],
    } : stored } : { status: 404, data: { error: 'not_found' } });
    const port = createHomeHubArtifactPortV1(createAcknowledgedAccountArtifactTransport(store), { accountId: 'owner' });
    const instance = { v: 1 as const, id: 'configured', definition: { kind: 'builtin' as const, id: 'count' }, bindings: {} };
    await port.apply({ kind: 'widget_add', instance });
    await port.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true });
    const reloaded = createHomeHubArtifactPortV1(createAcknowledgedAccountArtifactTransport(store), { accountId: 'owner' });
    const reloadedLayout = await reloaded.read();
    expect(flattenWidgetLayoutWidgetsV1(reloadedLayout.items).map(widget => widget.instance)).toContainEqual(instance);
    expect(reloadedLayout.hidden).toContain('setup:addPhone');
    if (mode === 'e2ee') expect(JSON.stringify(mockPost.mock.calls)).not.toContain('setup:addPhone');
    else await expect(mockPost.mock.results.at(-1)?.value).resolves.toMatchObject({ data: { dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } });
  });

  it('retains truthful coverage through a logical header inventory when a transport row is unreadable', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockGet.mockResolvedValue({ status: 200, data: [{ id: 'doc',
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Prompt' }),
      headerVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 1,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    }, { id: 'unreadable' }] });
    expect(await store.list({ sort: 'title_asc' })).toMatchObject({ coverage: 'partial', items: [{ artifactId: 'doc' }] });
  });

  it.each([503, 429])('keeps named artifact_content_unavailable from either selected projection at HTTP %i', async status => {
    const store = createCredentialedAccountArtifactStore({ token: 'named-selected-refusal', encryption: null });
    mockPost.mockResolvedValue({ status, data: { error: 'artifact_content_unavailable' } });
    const namedRefusal = [{ status: 'rejected', reason: expect.any(ArtifactEncryptionMaterialUnavailableError) }];
    const options = { prepareRecipients: false } as const;
    expect(await store.readHeaders(['approval'], options)).toMatchObject(namedRefusal);
    expect(await store.readMany(['approval'])).toMatchObject(namedRefusal);
  });

  it('reads a selected body batch with one Account mode request and observes retirement on the next batch', async () => {
    const store = createCredentialedAccountArtifactStore({ token: 'selected-body-batch-token', encryption: null });
    // Match the populated Inbox selection observed in READY228; HTTP is the only mocked boundary.
    const rows = Array.from({ length: 172 }, (_, index) => ({ id: `selected-notice-${index}`,
      header: encodePlainArtifactStoredContent({ kind: 'example.v1' }),
      body: encodePlainArtifactStoredContent({ body: `notice-${index}` }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: index, createdAt: 1, updatedAt: 1 }));
    let currentMode: 'plain' | 'e2ee' = 'plain';
    mockGet.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/v1/account/encryption') return { status: 200, data: { mode: currentMode, updatedAt: 1 } };
      return { status: 200, data: artifactListResponse(url, rows) };
    });
    mockPost.mockImplementation(async (_url: string, input: unknown) => artifactReadResponse(input,
      artifactId => rows.find(row => row.id === artifactId) ?? null));
    const headers = (await store.list()).items;
    mockGet.mockClear();
    expect(await store.readBodies([])).toEqual([]);
    expect(mockGet).not.toHaveBeenCalled();
    const opened = await store.readBodies(headers);
    expect(opened.map(item => item.body)).toEqual(rows.map((_, index) => `notice-${index}`));
    expect(mockGet.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v1/account/encryption']);
    expect(mockPost).toHaveBeenCalledTimes(1);
    currentMode = 'e2ee';
    await expect(store.readBodies(headers)).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    expect(mockGet.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/v1/account/encryption', '/v1/account/encryption',
    ]);
  });

  it.each(['plain', 'e2ee'] as const)('opens opt-in batched list bodies with the %s Workflow key', async (mode) => {
    const secret = randomBytes(32);
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    const workflowBody = JSON.stringify({ kind: 'workflow-definition.v1', definition: {
      version: 1, defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'review', document: { text: 'Authored workflow', references: [], attachments: [] },
        input: [], result: { kind: 'text' } }],
    } });
    let stored: Record<string, unknown> = {};
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => {
      stored = { ...input, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: stored };
    });
    await store.create({ artifactId: 'workflow-list', header: { kind: 'workflow-definition.v1', definitionId: 'workflow-list',
      revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Authored workflow' } }, body: workflowBody });
    const saved = stored;
    if (mode === 'e2ee') {
      const contentKey = await openResourceDataKeyEnvelope({
        credentials: { encryption: deviceCustody(secret) }, dataEncryptionKey: String(saved.dataEncryptionKey),
        purpose: 'library-item', artifactId: 'workflow-list',
      });
      expect(contentKey).toBeInstanceOf(Uint8Array);
    }
    const saveAnother = async (id: string) => {
      await store.create({ artifactId: id, header: { kind: 'workflow-definition.v1', definitionId: id,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: id } }, body: workflowBody });
      return stored;
    };
    const missing = await saveAnother('missing-body');
    const bad = await saveAnother('bad-body');
    stored = saved;
    mockGet.mockResolvedValue({ status: 200, data: [saved,
      { ...missing, body: undefined, bodyVersion: undefined },
      { ...bad, body: 'not encoded content' },
    ] });
    const result = await store.list({ ...{ includeBody: true }, limit: 4 });
    expect(result.items[0]).toMatchObject({ body: workflowBody, bodyVersion: 1 });
    expect(result.items.slice(1).map(row => ({ id: row.artifactId, kind: row.header.kind, body: row.body })))
      .toEqual([{ id: 'missing-body', kind: 'workflow-definition.v1', body: undefined },
        { id: 'bad-body', kind: 'workflow-definition.v1', body: undefined }]);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(new URL(mockGet.mock.calls[0]![0]).searchParams.get('includeBody')).toBe('true');
    if (mode === 'e2ee') {
      mockGet.mockResolvedValueOnce({ status: 200, data: [stored, { ...stored, id: 'bad-key', dataEncryptionKey: 'not-an-envelope' }] });
      expect(await store.list({ includeBody: true })).toMatchObject({ coverage: 'partial', items: [{ artifactId: 'workflow-list', body: workflowBody }] });
    }
  });

  it.each(['plain', 'e2ee'] as const)('returns private HTML create/update acknowledgements without byte-bearing URLs in %s mode', async (mode) => {
    const secret = randomBytes(32);
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    let stored: Record<string, unknown> = {};
    let version = 0;
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => {
      version += 1;
      stored = { ...stored, ...input, id: 'html-document', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: { ...stored, success: true } };
    });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/recipients')
      ? { artifactId: 'html-document', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey, recipients: [] } : stored }));
    const body = '<!doctype html><h1>Private HTML</h1><script>document.title="Ready"</script>';
    const created = await store.create({ artifactId: 'html-document', header: { kind: 'html' }, body });
    expect(created).toEqual({ artifactId: 'html-document', revision: { headerVersion: 1, bodyVersion: 1 } });
    const updated = await store.update({ artifactId: 'html-document', expectedRevision: created.revision,
      header: { kind: 'html' }, body: '<h1>Changed</h1>' });
    expect(updated).toEqual({ ok: true, revision: { headerVersion: 2, bodyVersion: 2 } });
    expect(await store.read('html-document')).toMatchObject({ body: '<h1>Changed</h1>' });
    expect(mockPost.mock.calls).toHaveLength(2);
    expect(JSON.stringify(mockGet.mock.calls)).not.toContain('#d=');
    expect(JSON.stringify(mockPost.mock.calls)).not.toContain('#d=');
    expect(mockGet.mock.calls.some(([url]) => String(url).endsWith('/html-preview'))).toBe(false);
  });

  it('classifies a text body as one HTML document rather than a bundle from header metadata', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => ({ status: 200,
      data: { id: input.id, headerVersion: 1, bodyVersion: 1 } }));
    mockGet.mockResolvedValue({ status: 200, data: { url: 'https://isolated.example/a/html-document' } });
    const result = await store.create({ artifactId: 'html-document', header: { kind: 'html', mime: 'application/vnd.happier.html-bundle+json' }, body: '<p>Single HTML</p>' });
    expect(result).toEqual({ artifactId: 'html-document', revision: { headerVersion: 1, bodyVersion: 1 } });
    expect(decodePlainArtifactStoredContent(String(mockPost.mock.calls[0]?.[1].body))).toEqual({ body: '<p>Single HTML</p>' });
    expect(mockPost.mock.calls[0]?.[1]).not.toHaveProperty('blob');
  });

  it.each(['plain', 'e2ee'] as const)('retains every HTML bundle asset in one private %s blob without a byte-bearing URL', async (mode) => {
    const secret = randomBytes(32);
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    const bundle = { v: 1, entrypoint: 'pages/index.html', files: {
      'pages/index.html': { mime: 'text/html', contentBase64: Buffer.from('<script src="../assets/main.js"></script>').toString('base64') },
      'assets/main.js': { mime: 'application/javascript', contentBase64: Buffer.from('document.title="Ready"').toString('base64') },
      'assets/icon.png': { mime: 'image/png', contentBase64: Buffer.from([0, 255, 128]).toString('base64') },
    } };
    const bytes = Buffer.from(JSON.stringify(bundle));
    let stored: Record<string, unknown> = {};
    let blob: ArtifactBlobReadResponseV1 | undefined;
    mockPost.mockImplementation(async (_url: string, wire: Record<string, unknown> | Buffer) => {
      const input = readCarrierMutation(wire);
      const write = ArtifactBlobWriteV1Schema.parse(input.blob);
      if (!write.content) throw new Error('Expected new blob');
      blob = { blobId: write.blobId, content: write.content };
      stored = { ...input, id: '00000000-0000-4000-8000-000000000011', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: stored };
    });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/html-preview')
      ? { url: 'https://isolated.example/a/00000000-0000-4000-8000-000000000011' } : url.includes('/blobs/') ? blob
      : url.endsWith('/recipients') ? { artifactId: '00000000-0000-4000-8000-000000000011', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey, recipients: [] } : stored }));
    const result = await store.create({ artifactId: '00000000-0000-4000-8000-000000000011', header: { kind: 'html' },
      binary: { bytes, mime: 'application/vnd.happier.html-bundle+json' } });
    expect(result).toEqual({ artifactId: '00000000-0000-4000-8000-000000000011', revision: { headerVersion: 1, bodyVersion: 1 } });
    const artifact = await store.read('00000000-0000-4000-8000-000000000011');
    expect(Buffer.from(await store.readBinary({ artifactId: '00000000-0000-4000-8000-000000000011', body: artifact!.body! }))).toEqual(bytes);
    expect(mockPost.mock.calls).toHaveLength(1);
    if (mode === 'e2ee') expect(JSON.stringify(mockPost.mock.calls)).not.toContain(bundle.files['assets/main.js'].contentBase64);
  });

  it('rejects an unsafe HTML bundle before storing any mutation', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => ({ status: 200,
      data: { id: input.id, headerVersion: 1, bodyVersion: 1 } }));
    await expect(store.create({ header: { kind: 'html' }, binary: { mime: 'application/vnd.happier.html-bundle+json',
      bytes: Buffer.from(JSON.stringify({ v: 1, entrypoint: '../escape.html', files: { '../escape.html': { mime: 'text/html', contentBase64: 'PGgxLz4=' } } })) } }))
      .rejects.toMatchObject({ code: 'artifact_html_content_invalid' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('returns committed self-revocation without attempting to prepare keys after access was removed', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const revoked = { artifactId: 'artifact', ownerAccountId: 'owner', access: null, grants: [], changed: true };
    mockDelete.mockResolvedValue({ status: 200, data: revoked });
    mockGet.mockResolvedValue({ status: 404, data: { error: 'Artifact not found' } });
    await expect(store.accessGrants.remove({ artifactId: 'artifact', principal: { kind: 'account', accountId: 'admin' } }))
      .resolves.toEqual(revoked);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it.each(['set', 'remove'] as const)('reports a committed %s when this device cannot open the key it has to pass on', async operation => {
    const credentials = sealAtHome({ token: OWNER_TOKEN, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } });
    // The stored key copy belongs to another recovery key, so nobody can be given the item from here.
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', mode: 'e2ee',
      credentials: { encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } } });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Artifact');
    const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, key.dataKey));
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const committed = { artifactId, ownerAccountId: 'owner', access: 'owner', grants: [], changed: true };
    mockPut.mockResolvedValue({ status: 200, data: committed });
    mockDelete.mockResolvedValue({ status: 200, data: committed });
    mockGet.mockResolvedValue({ status: 200, data: { id: artifactId, ownerAccountId: 'owner', access: 'owner',
      publicAudience: 'none', encryptionMode: 'e2ee', dataEncryptionKey: key.dataEncryptionKey,
      header: seal({ title: 'Shared' }), body: seal({ body: 'content' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    const store = createAccountArtifactStore({ credentials, serverIdentityId: SEALING_HOME_ID, getAccountEncryptionMode: async () => 'e2ee' });
    const principal = { kind: 'account' as const, accountId: 'recipient' };
    if (operation === 'set') {
      await expect(store.accessGrants.set({ artifactId, principal, accessLevel: 'view' }))
        .rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    } else {
      // Removing access needs no key.
      await expect(store.accessGrants.remove({ artifactId, principal })).resolves.toMatchObject({ changed: true });
    }
  });

  it.each(['set', 'remove'] as const)('preserves a committed %s receipt when follow-up preparation is unavailable and recovers by reading', async operation => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const committed = { artifactId, ownerAccountId: 'owner', access: 'owner', grants: [], changed: true };
    mockPut.mockResolvedValue({ status: 200, data: committed });
    mockDelete.mockResolvedValue({ status: 200, data: committed });
    mockGet.mockResolvedValue({ status: 503, data: { error: 'artifact_access_unavailable' } });
    const principal = { kind: 'account' as const, accountId: 'recipient' };
    const mutation = operation === 'set' ? store.accessGrants.set({ artifactId, principal, accessLevel: 'view' })
      : store.accessGrants.remove({ artifactId, principal });
    await expect(mutation).resolves.toEqual({ ...committed, preparation: { status: 'pending' } });
    await expect(store.read(artifactId)).rejects.toBeDefined();
    mockGet.mockResolvedValue({ status: 200, data: { id: artifactId, ownerAccountId: 'owner', access: 'owner',
      publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ title: 'Current' }), body: encodePlainArtifactStoredContent({ body: 'current' }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    await expect(store.read(artifactId, { includeSharedAudience: false })).resolves.toMatchObject({ body: 'current' });
  });

  it('uploads bytes beyond the JSON body boundary through the request-bound carrier', async () => {
    const artifactId = '00000000-0000-4000-8000-000000000001';
    const bytes = new Uint8Array(1_100_000).fill(255);
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    let received: Uint8Array | undefined;
    mockPost.mockImplementation(async (url: string, input: unknown, options: { headers: Record<string, string> }) => {
      if (!url.endsWith('/v1/artifacts/content/upload')) return { status: 413, data: { error: 'request_too_large' } };
      expect(options.headers['Content-Type']).toBe('application/vnd.happier.artifact-upload-v1');
      if (!Buffer.isBuffer(input)) throw new Error('Expected binary HTTP body');
      const separator = input.indexOf(10);
      const metadata = JSON.parse(input.subarray(0, separator).toString('utf8'));
      expect(metadata).toMatchObject({ kind: 'create', artifactId, t: 'plain', sizeBytes: bytes.length });
      received = new Uint8Array(input.subarray(separator + 1));
      return { status: 200, data: { id: artifactId, headerVersion: 1, bodyVersion: 1 } };
    });
    await expect(store.create({ artifactId, header: { title: 'Large file' }, binary: { bytes, mime: 'application/octet-stream' } }))
      .resolves.toMatchObject({ artifactId, revision: { bodyVersion: 1 } });
    expect(received).toEqual(bytes);
  });

it.each(['plain', 'e2ee'] as const)('round trips binary content under the same Artifact key in %s mode and rejects corrupted bytes', async (mode) => {
    const secret = randomBytes(32);
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    const bytes = Uint8Array.from([0, 255, 128, 10, 42]);
    let stored: Record<string, unknown> = {};
    let blob: ArtifactBlobReadResponseV1 | undefined;
    const blobs = new Map<string, ArtifactBlobReadResponseV1>();
    let version = 0;
    mockPost.mockImplementation(async (url: string, wire: Record<string, unknown> | Buffer) => {
      const input = readCarrierMutation(wire);
      const binaryRoute = url.endsWith('/v1/artifacts/content/upload') || url.endsWith('/v1/artifacts/content/binary') || url.endsWith('/v1/artifacts/00000000-0000-4000-8000-000000000012/content/binary');
      if (!binaryRoute && !url.endsWith('/v1/artifacts/00000000-0000-4000-8000-000000000012')) {
        return { status: 404, data: { error: 'Not Found' } };
      }
      if (!binaryRoute && input.expectedMetadataRevision !== undefined) {
        expect(url).toMatch(/\/v1\/artifacts\/00000000-0000-4000-8000-000000000012$/);
        expect(input.expectedMetadataRevision).toEqual({ headerVersion: 1, bodyVersion: 1 });
        expect(input).not.toHaveProperty('body');
        expect(input).not.toHaveProperty('blob');
        stored = { ...stored, header: input.header, headerVersion: 2 };
        return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 1 } };
      }
      // The authenticated server refuses unaware body writes against a binary head.
      if (!binaryRoute && blob) return { status: 409, data: { error: 'artifact_binary_write_required' } };
      if (binaryRoute && input.blob === null && !blob) return { status: 400, data: { error: 'artifact_invalid_body' } };
      if (binaryRoute && input.blob === null) {
        expect(input.expectedBodyVersion).toBe(version);
        expect(typeof input.body).toBe('string');
        blob = undefined;
      } else if (binaryRoute) {
        const write = ArtifactBlobWriteV1Schema.parse(input.blob);
        if (write.content) {
          blob = { blobId: write.blobId, content: write.content };
          blobs.set(blob.blobId, blob);
        } else blob = blobs.get(write.blobId);
        if (!blob) return { status: 404, data: { error: 'Artifact blob not found' } };
      }
      const headerVersion = typeof stored.headerVersion === 'number' ? stored.headerVersion + 1 : 1;
      version += 1;
      stored = { ...stored, ...input, id: '00000000-0000-4000-8000-000000000012', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion, bodyVersion: version, seq: headerVersion, createdAt: 1, updatedAt: headerVersion };
      return { status: 200, data: { ...stored, success: true } };
    });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.includes('/blobs/') ? blobs.get(url.split('/blobs/')[1])
      : url.endsWith('/recipients') ? { artifactId: '00000000-0000-4000-8000-000000000012', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey, recipients: [] }
      : stored }));
    await store.create({ artifactId: '00000000-0000-4000-8000-000000000012', header: { title: 'Image', excerpt: 'stale preview' }, binary: { bytes, mime: 'image/png' } });
    const document = await store.read('00000000-0000-4000-8000-000000000012');
    expect(document?.body).toEqual({ blobId: blob?.blobId, mime: 'image/png', sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') });
    expect(document?.header).toEqual({ title: 'Image' });
    expect(blob?.content).toMatchObject({ t: mode === 'plain' ? 'plain' : 'encrypted' });
    await expect(store.readBinary({ artifactId: '00000000-0000-4000-8000-000000000012', body: document!.body! })).resolves.toEqual(bytes);
    const retainedBody = stored.body;
    await expect(store.update({ artifactId: document!.artifactId, expectedRevision: document!.revision, header: { title: 'Linked image' } }))
      .resolves.toMatchObject({ ok: true, revision: { headerVersion: 2, bodyVersion: 1 } });
    expect(stored.body).toBe(retainedBody);
    const linked = await store.read(document!.artifactId);
    expect(linked).toMatchObject({ header: { title: 'Linked image' }, body: document!.body });
    await expect(store.readBinary({ artifactId: document!.artifactId, body: linked!.body! })).resolves.toEqual(bytes);
    const nextBytes = Uint8Array.from([42, 0, 128, 255]);
    await expect(store.update({ artifactId: document!.artifactId, expectedRevision: linked!.revision, header: linked!.header,
      binary: { bytes: nextBytes, mime: 'application/pdf' } })).resolves.toMatchObject({ ok: true, revision: { bodyVersion: 2 } });
    const updated = await store.read('00000000-0000-4000-8000-000000000012');
    expect(updated?.body).toMatchObject({ mime: 'application/pdf', sizeBytes: nextBytes.length,
      sha256: createHash('sha256').update(nextBytes).digest('hex') });
    await expect(store.readBinary({ artifactId: '00000000-0000-4000-8000-000000000012', body: updated!.body! })).resolves.toEqual(nextBytes);
    await expect(store.update({ artifactId: '00000000-0000-4000-8000-000000000012', expectedRevision: updated!.revision, header: { title: 'Renamed file' },
      body: updated!.body! })).resolves.toMatchObject({ ok: true, revision: { bodyVersion: 3 } });
    await expect(store.readBinary({ artifactId: '00000000-0000-4000-8000-000000000012', body: document!.body! })).resolves.toEqual(bytes);
    await expect(store.readBinary({ artifactId: '00000000-0000-4000-8000-000000000012', body: updated!.body! })).resolves.toEqual(nextBytes);
    blob = { blobId: blob!.blobId, content: { t: 'plain', v: Buffer.from([1, 2]).toString('base64') } };
    blobs.set(blob.blobId, blob);
    await expect(store.readBinary({ artifactId: '00000000-0000-4000-8000-000000000012', body: updated!.body! })).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    const reused = await store.read('00000000-0000-4000-8000-000000000012');
    await expect(store.update({ artifactId: '00000000-0000-4000-8000-000000000012', expectedRevision: reused!.revision,
      header: { title: 'Text replacement' }, body: 'intentional text' })).resolves.toMatchObject({ ok: true, revision: { bodyVersion: 4 } });
    const text = await store.read('00000000-0000-4000-8000-000000000012');
    expect(text?.body).toBe('intentional text');
    expect(blob).toBeUndefined();
    await expect(store.update({ artifactId: '00000000-0000-4000-8000-000000000012', expectedRevision: text!.revision,
      header: text!.header, body: 'normal text edit' })).resolves.toMatchObject({ ok: true, revision: { bodyVersion: 5 } });
    await expect(store.read('00000000-0000-4000-8000-000000000012')).resolves.toMatchObject({ body: 'normal text edit' });
  });

  it.each(['role.v1', 'approval_request.v1'])('refuses binary writes to specialized text document %s before committing content', async (kind) => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => ({ status: 200,
      data: { id: input.id, success: true, headerVersion: 1, bodyVersion: 1 } }));
    mockGet.mockResolvedValue({ status: 200, data: { id: 'typed', header: encodePlainArtifactStoredContent({ kind: 'role.v1' }),
      body: encodePlainArtifactStoredContent({ body: '{}' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    const binary = { bytes: Uint8Array.from([0, 255]), mime: 'image/png' };
    await expect(store.create({ artifactId: 'typed', header: { kind }, binary }))
      .rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    await expect(store.update({ artifactId: 'typed', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind }, binary })).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('does not mutate a text-only Artifact server when the binary operation is unavailable', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    let mutations = 0;
    const stored = { id: 'existing', header: encodePlainArtifactStoredContent({ title: 'Keep' }),
      body: encodePlainArtifactStoredContent({ body: 'original' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    // Mutation schemas mirror ../0.2 at 388915739e64655b454e0bee8198833a54e6eabc.
    // Its text routes strip unknown blob fields; newer read authority is supplied separately.
    const oldCreate = z.object({ id: z.string().check(z.uuid()), header: z.string(), body: z.string(), dataEncryptionKey: z.string() });
    const oldUpdate = z.object({ header: z.optional(z.string()), expectedHeaderVersion: z.optional(z.number().check(z.int(), z.minimum(0))),
      body: z.optional(z.string()), expectedBodyVersion: z.optional(z.number().check(z.int(), z.minimum(0))) });
    mockPost.mockImplementation(async (url: string, input: Record<string, unknown>) => {
      if (url.endsWith('/v1/artifacts')) {
        const parsed = oldCreate.parse(input);
        mutations += 1;
        return { status: 200, data: { id: parsed.id, headerVersion: 2, bodyVersion: 2 } };
      }
      if (url.endsWith('/v1/artifacts/existing')) {
        const parsed = oldUpdate.parse(input);
        mutations += 1;
        if (parsed.body !== undefined) stored.body = parsed.body;
        return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
      }
      return { status: 404, data: { error: 'Not Found' } };
    });
    mockGet.mockResolvedValue({ status: 200, data: stored });
    const binary = { bytes: Uint8Array.from([0, 255]), mime: 'image/png' };
    await expect(store.create({ artifactId: '22222222-2222-4222-8222-222222222222', header: {}, binary })).rejects.toMatchObject({ code: 'create_failed' });
    await expect(store.update({ artifactId: 'existing', expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: {}, binary }))
      .resolves.toMatchObject({ ok: false });
    expect(mutations).toBe(0);
    await expect(store.read('existing')).resolves.toMatchObject({ body: 'original', revision: { bodyVersion: 1 } });
  });

  it('owns plain Artifact create/read/CAS/delete semantics for typed consumers', async () => {
    const credentials = { token: 'token', encryption: null } as const;
    const store = createAccountArtifactStore({
      credentials,
      getAccountEncryptionMode: async () => 'plain',
    });
    let created: Record<string, unknown> | undefined;
    mockPost.mockImplementationOnce(async (_url: string, body: Record<string, unknown>) => {
      created = body;
      return { status: 200, data: { id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });

    const result = await store.create({
      artifactId: 'artifact-1',
      header: { kind: 'example.v1' },
      body: 'body',
    });
    expect(result).toEqual({ artifactId: 'artifact-1', revision: { headerVersion: 1, bodyVersion: 1 } });
    expect(created?.dataEncryptionKey).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);

    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'artifact-1', header: created?.header, headerVersion: 3,
      body: created?.body, bodyVersion: 4, dataEncryptionKey: created?.dataEncryptionKey,
      seq: 9, createdAt: 1, updatedAt: 2,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    } });
    await expect(store.read('artifact-1')).resolves.toMatchObject({
      artifactId: 'artifact-1', header: { kind: 'example.v1' }, body: 'body',
      revision: { headerVersion: 3, bodyVersion: 4 },
    });

    mockGet.mockResolvedValueOnce({ status: 200, data: {
      id: 'artifact-1', header: created?.header, headerVersion: 3,
      body: created?.body, bodyVersion: 4, dataEncryptionKey: created?.dataEncryptionKey,
      seq: 9, createdAt: 1, updatedAt: 2,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    } });
    mockPost.mockResolvedValueOnce({ status: 200, data: { success: false, error: 'version-mismatch',
      currentHeaderVersion: 5, currentBodyVersion: 6, currentHeader: 'private header', currentBody: 'private body' } });
    await expect.soft(store.update({
      artifactId: 'artifact-1', expectedRevision: { headerVersion: 3, bodyVersion: 4 },
      header: { kind: 'example.v1' }, body: 'changed',
    })).resolves.toEqual({ ok: false, errorCode: 'version_mismatch', error: 'artifact_version_mismatch', writeCommitted: false,
      details: { operation: 'artifact.update', artifactId: 'artifact-1',
        expectedRevision: { headerVersion: 3, bodyVersion: 4 }, actualRevision: { headerVersion: 5, bodyVersion: 6 } },
    });

    mockPost.mockResolvedValueOnce({ status: 500, data: { error: 'acknowledgement_lost' } })
      .mockResolvedValueOnce({ status: 200, data: { success: false, error: 'version-mismatch' } });
    const attemptsBefore = mockPost.mock.calls.length;
    const uncertain = await store.update({
      artifactId: 'artifact-1', expectedRevision: { headerVersion: 3, bodyVersion: 4 },
      header: { kind: 'example.v1' }, body: 'changed',
    });
    expect(uncertain).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(uncertain).not.toHaveProperty('writeCommitted');
    expect(mockPost.mock.calls.length - attemptsBefore).toBe(2);

    const approval = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
        serverId: 'home', accountId: 'owner', sessionId: 'session-1', machineId: 'machine-1',
        runId: 'run-1', runOccurrenceId: 'occurrence-1', actionId: 'session.title.set', requestId: 'request-1' },
      actionId: 'session.title.set', actionArgs: { sessionId: 'session-1', title: 'Approved' }, summary: 'Review',
    });
    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'artifact-1', header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }),
      headerVersion: 3, bodyVersion: 4, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      seq: 9, createdAt: 1, updatedAt: 2, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    } });
    mockPost.mockResolvedValueOnce({ status: 200, data: { success: false, error: 'version-mismatch',
      currentHeaderVersion: 5, currentBodyVersion: 6, currentHeader: 'private header', currentBody: 'private body' } });
    const approvals = createCliApprovalsArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
    const approvalFailure = await approvals.approvalsUpdate({ artifactId: 'artifact-1', request: {
      ...approval, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
    } });
    if (approvalFailure.ok) throw new Error('Expected Artifact CAS refusal');
    expect(normalizeActionExecuteResult(approvalFailure)).toEqual({
      ok: false, errorCode: 'version_mismatch', errorMessage: 'artifact_version_mismatch',
      details: { operation: 'artifact.update', artifactId: 'artifact-1',
        expectedRevision: { headerVersion: 3, bodyVersion: 4 }, actualRevision: { headerVersion: 5, bodyVersion: 6 } },
    });

    mockDelete.mockResolvedValueOnce({ status: 200, data: {} });
    await expect(store.delete('artifact-1')).resolves.toEqual({ ok: true });
  });

  it.each(['plain', 'e2ee'] as const)('derives bounded header excerpts on %s create/update and clears stale previews for empty content', async (mode) => {
    const secret = randomBytes(32);
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    let stored: Record<string, unknown> = {};
    let version = 0;
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => {
      version += 1;
      stored = { ...stored, ...input, id: 'note', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: version === 1 ? stored : { success: true, headerVersion: version, bodyVersion: version } };
    });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/recipients')
      ? { artifactId: 'note', ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey, recipients: [] }
      : stored }));
    const metadata = { kind: 'published.v1', title: 'Keep title' };
    const body = 'private'.repeat(100);
    await store.create({ artifactId: 'note', header: { ...metadata, excerpt: 'stale caller preview' }, body });
    const created = await store.read('note');
    expect(created?.header).toEqual({ ...metadata, excerpt: body.slice(0, 600) });
    expect(created?.body).toBe(body);
    if (mode === 'e2ee') expect(JSON.stringify(mockPost.mock.calls[0]?.[1])).not.toContain(body.slice(0, 600));

    await expect(store.update({ artifactId: 'note', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: created!.header, body: 'Fresh content' })).resolves.toMatchObject({ ok: true });
    const updated = await store.read('note');
    expect(updated?.header).toEqual({ ...metadata, excerpt: 'Fresh content' });
    expect(updated?.body).toBe('Fresh content');
    const unicodeBody = `${'x'.repeat(599)}😀tail`;
    await expect(store.update({ artifactId: 'note', expectedRevision: { headerVersion: 2, bodyVersion: 2 },
      header: updated!.header, body: unicodeBody })).resolves.toMatchObject({ ok: true });
    const unicodeUpdated = await store.read('note');
    expect(unicodeUpdated?.header).toEqual({ ...metadata, excerpt: 'x'.repeat(599) });
    expect(unicodeUpdated?.body).toBe(unicodeBody);
    await expect(store.update({ artifactId: 'note', expectedRevision: { headerVersion: 3, bodyVersion: 3 },
      header: unicodeUpdated!.header, body: '' })).resolves.toMatchObject({ ok: true });
    const emptied = await store.read('note');
    expect(emptied?.header).toEqual(metadata);
    expect(emptied?.body).toBe('');
  });

  it('derives Workflow header previews on generic create and update from the stored definition body', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const content = (text: string) => JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'review', document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    } });
    let stored: Record<string, unknown> = {};
    let version = 0;
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => {
      version += 1;
      stored = { ...stored, ...input, id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: version === 1 ? stored : { success: true, headerVersion: version, bodyVersion: version } };
    });
    mockGet.mockImplementation(async () => ({ status: 200, data: stored }));
    const header = { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'Flow' }, previewSteps: ['Stale label'] };
    await store.create({ artifactId, header, body: content('Created step') });
    expect((await store.read(artifactId))?.header).toMatchObject({ previewSteps: ['Created step'] });
    await store.update({ artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header, body: content('Updated step') });
    expect((await store.read(artifactId))?.header).toMatchObject({ previewSteps: ['Updated step'] });
  });

  it('refuses a read without owner Account authority and leaves only that row out of a list', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const row = { id: 'artifact-1', header: encodePlainArtifactStoredContent({ title: 'Private' }),
      body: encodePlainArtifactStoredContent({ body: 'private' }), headerVersion: 1, bodyVersion: 1,
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockResolvedValueOnce({ status: 200, data: row });
    await expect(store.read('artifact-1')).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    const ask = { ...row, id: 'ask', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent({ kind: 'approval_request.v1', title: 'Read sessions' }) };
    // A row that names two owners states no usable owner.
    const contradictory = { ...ask, id: 'two-owners', owner: { kind: 'team', teamId: 'team-1' }, access: 'edit' };
    mockGet.mockResolvedValueOnce({ status: 200, data: [row, contradictory, ask] });
    expect(await store.list()).toMatchObject({ coverage: 'partial', items: [{ artifactId: 'ask', header: { kind: 'approval_request.v1' } }] });
  });

  it('reads a Team-owned Artifact with its Team and rights from the list, batches and exact read', async () => {
    const readAccountMode = vi.fn(async () => 'e2ee' as const);
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: readAccountMode });
    const header = encodePlainArtifactStoredContent({ kind: 'prompt_doc.v2', title: 'Team guide' });
    const rights = { owner: { kind: 'team', teamId: 'team-1' }, access: 'admin', canManageGrants: true, canDelete: true };
    const team = { id: 'team-owned', ...rights, encryptionMode: 'plain', publicAudience: 'none', header, headerVersion: 1, bodyVersion: 1,
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 1 };
    const body = encodePlainArtifactStoredContent({ body: 'guide' });
    mockGet.mockResolvedValueOnce({ status: 200, data: [team] });
    const page = await store.list();
    expect(page).toMatchObject({ coverage: 'complete', items: [{ artifactId: 'team-owned', header: { title: 'Team guide' }, ...rights }] });
    expect(page.items[0]).not.toHaveProperty('ownerAccountId');
    mockPost.mockResolvedValueOnce({ status: 200, data: { projection: 'headers', items: [{ artifactId: 'team-owned', ok: true, artifact: team }] } });
    expect(await store.readHeaders(['team-owned'])).toMatchObject([{ status: 'fulfilled', value: rights }]);
    mockPost.mockResolvedValueOnce({ status: 200, data: { items: [{ artifactId: 'team-owned', ok: true, artifact: { ...team, body }, recipientCensus: null }] } });
    expect(await store.readArtifactContents(['team-owned'])).toMatchObject([{ status: 'fulfilled', value: { ...rights, body: 'guide' } }]);
    mockGet.mockResolvedValueOnce({ status: 200, data: { ...team, body } });
    expect(await store.read('team-owned', { includeSharedAudience: false })).toMatchObject({ ...rights, body: 'guide' });
    // The Team's storage mode governs this row, never the reader's own Account mode.
    expect(readAccountMode).not.toHaveBeenCalled();
  });

  it('searches and sorts decrypted headers across transport pages without sending private filters', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const row = (id: string, title: string, kind: string, updatedAt: number) => ({
      id, header: encodePlainArtifactStoredContent({ title, kind }),
      kind: 'other', kindHint: kind,
      headerVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: updatedAt, updatedAt,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    });
    const first = Array.from({ length: 500 }, (_, i) => row(`other-${i}`, 'Other', 'published.v1', 1000 - i));
    const second = [row('z', 'Private zebra', 'published.v1', 2), row('a', 'Private alpha', 'published.v1', 1)];
    mockGet.mockImplementation(async (url: string) => ({ status: 200,
      data: artifactListResponse(url, new URL(url).searchParams.has('cursor') ? second : first) }));
    const options = { search: 'PRIVATE', kind: 'published.v1', sort: 'title_asc' as const, limit: 1 };
    const page = await store.list(options);
    expect(page.items.map((item) => item.artifactId)).toEqual(['a']);
    expect(page.nextCursor).toBeDefined();
    const next = await store.list({ ...options, cursor: page.nextCursor });
    expect(next.items.map((item) => item.artifactId)).toEqual(['z']);
    expect(next.nextCursor).toBeUndefined();
    for (const [url] of mockGet.mock.calls) {
      expect(new URL(url).searchParams.has('search')).toBe(false);
      expect(new URL(url).searchParams.has('kind')).toBe(false);
      expect(JSON.parse(new URL(url).searchParams.get('kinds')!)).toEqual(['published.v1']);
      expect(new URL(url).searchParams.has('sort')).toBe(false);
    }
  });

  it.each([
    ['plain', 'publisher proof'], ['e2ee', 'publisher proof'],
    ['plain', 'cancellation'], ['e2ee', 'cancellation'],
  ] as const)('lets %s headless Inbox header reads make room for %s before selected body HTTP', async (mode, competingWork) => {
    const previousRegistration = await readMachineRegistration();
    let pendingProof: Promise<string | null> | undefined;
    let pendingCancellation: Promise<void> | undefined;
    try {
      await updateMachineRegistration(() => ({ machineId: 'publisher-machine' }));
      // Prepare the real local installation before testing reads competing with
      // page projection. Only the remote Artifact HTTP response is substituted.
      expect(await readActiveMachineId()).toBe('publisher-machine');
      await readOrCreateInstallationIdentity();
      expect(await readCurrentMachineInstallation()).not.toBeNull();
      const machineKey = new Uint8Array(randomBytes(32));
      const credentials = mode === 'plain' ? { token: 'token', encryption: null }
        : { token: 'token', encryption: { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) } };
      const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
      const encode = (value: unknown) => resource.mode === 'plain' ? encodePlainArtifactStoredContent(value)
        : encodeBase64(encryptWithDataKey(value, resource.dataKey));
      const header = encode({ kind: 'document.v1', title: 'Unrelated document' });
      const rows = Array.from({ length: 499 }, (_, index) => ({
        id: `artifact-${index}`, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        header, dataEncryptionKey: resource.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, seq: index, createdAt: 1, updatedAt: 1000 - index,
      }));
      const artifactId = '11111111-1111-4111-8111-111111111111';
      const content = AccountNoticeArtifactBodyV1Schema.parse({ v: 1,
        source: { kind: 'plugin', pluginId: 'qa.notice', itemId: 'stable-item' },
        type: 'update', resolved: false, body: 'Saved notice' });
      const notice = { ...rows[0], id: artifactId, seq: 499, updatedAt: 1, publicAudience: 'none',
        header: encode(AccountNoticeArtifactHeaderV1Schema.parse({ ...content, kind: 'account_notice.v1', status: 'open', title: 'Notice' })),
        body: encode({ body: JSON.stringify(content) }), bodyVersion: 1 };
      rows.push(notice);
      const controller = new AbortController();
      mockGet.mockImplementation(async (rawUrl: string) => {
        const url = new URL(rawUrl);
        expect(url.pathname).toBe('/v1/artifacts');
        if (url.searchParams.has('unclassified')) return { status: 200, data: { items: [], hasUnclassified: false } };
        expect(JSON.parse(url.searchParams.get('kinds') ?? 'null')).toEqual(['account_notice.v1', 'usage_notice.v1']);
        expect(url.searchParams.get('ownerAccountId')).toBe('owner');
        expect(url.searchParams.has('includeBody')).toBe(false);
        if (competingWork === 'cancellation' && !pendingCancellation) {
          // The external abort arrives on the native loop while the response's
          // already-resolved mode/codec promises are opening its headers.
          pendingCancellation = new Promise(resolve => setImmediate(() => {
            controller.abort(new Error('Inbox cancelled'));
            resolve();
          }));
        }
        return { status: 200, data: { items: url.searchParams.has('cursor') ? [] : rows,
          hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } } };
      });
      const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
      let proofFinished = false;
      let proofFinishedBeforeBody = false;
      let bodyReads = 0;
      mockPost.mockImplementation(async (rawUrl: string, input: unknown) => {
        bodyReads += 1;
        expect(new URL(rawUrl).pathname).toBe('/v1/artifacts/read');
        expect(ArtifactReadBatchInputV1Schema.parse(input).artifactIds).toEqual([artifactId]);
        proofFinishedBeforeBody = proofFinished;
        return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({ items: [
          { artifactId, ok: true, artifact: notice, recipientCensus: mode === 'plain' ? null : {
            artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
            dataEncryptionKey: notice.dataEncryptionKey, callerDataEncryptionKey: notice.dataEncryptionKey, recipients: [],
          } },
        ] }) };
      });
      if (competingWork === 'publisher proof') {
        pendingProof = createDefaultPluginInstallationPublisherHeader({ method: 'POST',
          path: '/v3/automations/runs/projection-run/heartbeat',
          body: { machineId: 'publisher-machine', attempt: 1, leaseDurationMs: 30_000 },
        }).then(header => { proofFinished = true; return header; });
      }
      const readInbox = createCliInboxReadAction({ store, accountId: 'owner', serverId: 'notice-home' });
      const result = readInbox({ actionId: 'inbox.get', input: {},
        context: { surface: 'cli', expectedAccountId: 'owner', signal: controller.signal } });
      if (competingWork === 'cancellation') {
        await expect(result).rejects.toThrow('Inbox cancelled');
        expect(bodyReads).toBe(0);
        return;
      }
      const inbox = await result;
      expect(proofFinishedBeforeBody, 'publisher filesystem reads must progress before Inbox starts selected body HTTP').toBe(true);
      expect(await pendingProof).toEqual(expect.any(String));
      expect(inbox).toMatchObject({ accountNoticeIds: [artifactId], items: [
        { title: 'Notice', source: { id: artifactId, serverId: 'notice-home' } },
      ], coverage: { sources: expect.arrayContaining([{ source: 'notices', status: 'complete' }]) } });
    } finally {
      await pendingProof;
      await pendingCancellation;
      await updateMachineRegistration(() => previousRegistration);
    }
  });

  it('pages public Action membership before decoding unrelated internal inventory', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const row = (id: string, kind: string | undefined, updatedAt: number, indexed = true) => ({
      id, header: encodePlainArtifactStoredContent({ title: id, ...(kind === undefined ? {} : { kind }) }),
      kind: indexed ? 'other' : null, kindHint: indexed ? kind : undefined,
      headerVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    });
    // ROOTACT-DIAG observed 495 internal approvals in a 500-header page.
    // Several such pages must not contribute any public-list decoding work.
    const internal = Array.from({ length: 495 * 3 }, (_, index) => row(`approval-${index}`, 'approval_request.v1', 2000 - index));
    const publicRows = [row('future', 'future.document.v3', 3), row('untyped', undefined, 2), row('legacy', 'document', 1, false)];
    const legacyInternal = row('legacy-approval', 'approval_request.v1', 4, false);
    const rows = [...internal, legacyInternal, ...publicRows];
    const delivered: string[] = [];
    mockGet.mockImplementation(async (url: string) => {
      const query = new URL(url).searchParams;
      const candidates = query.get('browserListed') === 'true'
        ? [legacyInternal, ...publicRows] : rows;
      const cursor = query.get('cursor');
      const start = cursor ? candidates.findIndex(item => encodeAccountArtifactListCursor({ artifactId: item.id, updatedAt: item.updatedAt }) === cursor) + 1 : 0;
      const selected = candidates.slice(start, start + Number(query.get('limit') ?? 500));
      delivered.push(...selected.map(item => item.id));
      return { status: 200, data: query.get('browserListed') === 'true'
        ? { items: selected, hasUnclassified: true, coverage: { status: 'partial', unclassifiedCount: 2, reason: 'unclassified_legacy_rows' } }
        : artifactListResponse(url, selected) };
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAction: createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null,
        authorizationHeaders: () => async () => ({}) }),
    });
    const context = { surface: 'cli', serverId: 'home', authority: 'present_user', runtimeAccountId: 'owner', expectedAccountId: 'owner' } as const;
    const list = async (input: Record<string, unknown>) => {
      const result = await executor.execute('artifact.list', input, context);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.errorCode);
      return ArtifactActionOutputSchemasV1['artifact.list'].parse(result.result);
    };
    expect((await list({})).items.map(item => item.artifactId)).toEqual(['future', 'untyped', 'legacy']);
    expect(delivered).toHaveLength(publicRows.length + 1); // Only unclassified internal candidates need opening.
    delivered.length = 0;
    const first = await list({ limit: 1 });
    expect(first.items.map(item => item.artifactId)).toEqual(['future']);
    expect(first.nextCursor).toBeDefined();
    expect((await list({ cursor: first.nextCursor })).items.map(item => item.artifactId)).toEqual(['untyped', 'legacy']);
    delivered.length = 0;
    expect((await list({ kind: 'home-hub-layout.v1' })).items).toEqual([]);
    expect(delivered).toHaveLength(0);
    expect((await list({ kinds: ['approval_request.v1', 'future.document.v3'] })).items.map(item => item.artifactId))
      .toEqual([...internal.map(item => item.id), 'legacy-approval', 'future']);
  });

  it.each(['plain', 'e2ee'] as const)('lists returned documents across selected leads in one %s inventory walk', async mode => {
    const machineKey = new Uint8Array(32).fill(13);
    const credentials = { token: OWNER_TOKEN, encryption: mode === 'plain' ? null : { type: 'dataKey' as const, machineKey,
      publicKey: x25519.getPublicKey(machineKey) } };
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
    const encode = (value: unknown) => key.mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, key.dataKey));
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    const returnedAt = 100;
    const projectA = '08fbf131-fff0-4703-810c-a1547804f68e';
    const projectB = '5842073a-b110-42b8-8ee8-96888b9236cc';
    const row = async (id: string, projectKey: string, updatedAt: number, returned?: Omit<ArtifactReturnedV1, 'v'>) => ({
      id, ownerAccountId: 'owner', access: 'owner' as const, publicAudience: 'none' as const, encryptionMode: mode,
      header: encode({ kind: 'markdown', title: id }),
      provenance: await sealArtifactPrivateRevisionMetadata({
        mode, artifactId: id, bodyVersion: 7,
        provenance: { projectKey, ...(returned ? { returned: ArtifactReturnedV1Schema.parse({ v: 1, ...returned }) } : {}) },
        sealReaders: encode, sealManagers: encode,
      }),
      dataEncryptionKey: key.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 4, bodyVersion: 7, seq: 1, createdAt: 1, updatedAt,
    });
    const chosen = Array.from({ length: 20 }, (_, i) => `lead-${i}`);
    const exact = await row('returned-a', projectA, 5, {
      at: returnedAt, by: { kind: 'execution_run', id: 'run-a', sessionId: 'helper-a' }, forSessionId: chosen[0], bodyVersion: 3,
    });
    const rows = await Promise.all([
      ...Array.from({ length: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 }, (_, index) => row(`other-${index}`, projectA, 1000 - index)),
      row('private-work', projectA, 9, { at: returnedAt, by: { kind: 'session', id: 'private-lead' } }),
      row('account-post', projectA, 8, { at: returnedAt, by: { kind: 'account', id: 'owner', sessionId: chosen[0]! }, forSessionId: chosen[0] }),
      row('old-return-recent-edit', projectB, 7, { at: returnedAt - 1, by: { kind: 'session', id: chosen[1]! } }),
      row('returned-b', projectB, 6, { at: returnedAt + 1, by: { kind: 'workflow_run', id: 'run-b', sessionId: chosen[1] }, forSessionId: 'other-lead' }),
      exact,
      row('last-lead', projectB, 4, { at: returnedAt, by: { kind: 'session', id: chosen[19]! } }),
    ]);
    const paths: string[] = [];
    const listRequests: string[] = [];
    mockGet.mockImplementation(async (rawUrl: string) => {
      const url = new URL(rawUrl);
      paths.push(url.pathname);
      if (url.pathname === '/v1/artifacts/returned-a') return { status: 200, data: { ...exact, body: encode({ body: 'Later edit' }) } };
      if (url.pathname === '/v1/artifacts/returned-a/revisions/3') {
        return { status: 200, data: { bodyVersion: 3, createdAt: 1, sizeBytes: 15, body: encode({ body: 'Returned edition' }) } };
      }
      expect(url.pathname).toBe('/v1/artifacts');
      for (const value of url.searchParams.values()) {
        expect(value).not.toMatch(/lead-|helper-a|private-work/);
        expect(value).not.toContain(projectA);
        expect(value).not.toContain(projectB);
      }
      expect(url.searchParams.has('includeBody')).toBe(false);
      const cursor = url.searchParams.get('cursor');
      if (cursor) expect(cursor).toBe(encodeAccountArtifactListCursor({
        artifactId: rows[ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 - 1]!.id,
        updatedAt: rows[ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 - 1]!.updatedAt,
      }));
      listRequests.push(cursor ?? 'first');
      const start = cursor ? ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 : 0;
      const limit = Number(url.searchParams.get('limit'));
      return { status: 200, data: artifactListResponse(rawUrl, rows.slice(start, start + limit)) };
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAction: createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null,
        authorizationHeaders: () => async () => ({}) }),
    });
    const context = { surface: 'cli', serverId: 'home', authority: 'present_user', runtimeAccountId: 'owner', expectedAccountId: 'owner' } as const;
    const list = async (sessionIds: string[], projectKey?: string) => {
      const result = await executor.execute('artifact.list', { returned: { sessionIds, since: returnedAt }, projectKey }, context);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      if (!result.ok) throw new Error(result.errorCode);
      return ArtifactActionOutputSchemasV1['artifact.list'].parse(result.result).items;
    };
    await expect(executor.execute('artifact.list', { returned: { sessionIds: [] } }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(paths).toEqual([]);
    const two = await list(chosen.slice(0, 2));
    expect(two.map(item => item.artifactId)).toEqual(['returned-b', 'returned-a']);
    expect(two.map(item => item.filing)).toEqual([{ projectKey: projectB }, { projectKey: projectA }]);
    const firstWalk = listRequests.splice(0);
    expect(firstWalk).toHaveLength(2);
    for (const includeFiling of [undefined, true] as const) {
      const page = await executor.execute('artifact.list', { limit: 1, includeFiling }, context);
      expect(page).toMatchObject({ ok: true, result: { items: [{ artifactId: 'other-0', ...(includeFiling ? { filing: { projectKey: projectA } } : {}) }] } });
      if (!includeFiling) expect(page).not.toHaveProperty('result.items.0.filing');
    }
    listRequests.length = 0;
    expect((await list(chosen)).map(item => item.artifactId)).toEqual(['returned-b', 'returned-a', 'last-lead']);
    expect(listRequests.splice(0)).toEqual(firstWalk);
    expect((await list(chosen, projectA)).map(item => item.artifactId)).toEqual(['returned-a']);
    const selected = two.find(item => item.artifactId === exact.id)!;
    expect(selected.header).toEqual({ kind: 'markdown', title: 'returned-a' });
    const returned = ArtifactReturnedV1Schema.parse(Reflect.get(selected, 'returned'));
    expect(returned).toMatchObject({ bodyVersion: 3, by: { kind: 'execution_run', id: 'run-a' } });
    paths.length = 0;
    await expect(executor.execute('artifact.get', {
      artifactId: selected.artifactId, revision: { bodyVersion: readReturnedBodyVersionV1(returned) },
    }, context)).resolves.toMatchObject({
      ok: true, result: { artifact: { artifactId: exact.id, revision: { bodyVersion: 3 }, body: 'Returned edition' } },
    });
    expect(paths).toEqual(['/v1/artifacts/returned-a', '/v1/artifacts/returned-a/revisions/3']);
  });

  it('returns an updated-desc page without opening later transport pages before the caller requests them', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const rows = Array.from({ length: 500 }, (_, i) => ({ id: `artifact-${i}`,
      header: encodePlainArtifactStoredContent({ title: `Note ${i}` }), headerVersion: 1,
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: i, createdAt: 1, updatedAt: 1000 - i,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain' }));
    mockGet.mockImplementation(async (rawUrl: string) => {
      const url = new URL(rawUrl);
      if (url.searchParams.has('cursor')) return { status: 503, data: { error: 'temporarily_unavailable' } };
      return { status: 200, data: rows.slice(0, Number(url.searchParams.get('limit') ?? 500)) };
    });
    await expect(store.list({ sort: 'updated_desc', limit: 1 })).resolves.toMatchObject({
      items: [{ artifactId: 'artifact-0' }], nextCursor: expect.any(String),
    });
  });

  it('keeps logical updated-desc limits larger than a transport page and omitted limits complete', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const rows = Array.from({ length: 502 }, (_, i) => ({ id: `artifact-${i}`,
      header: encodePlainArtifactStoredContent({ title: `Note ${i}` }), headerVersion: 1,
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: i, createdAt: 1, updatedAt: 1000 - i,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain' }));
    mockGet.mockImplementation(async (rawUrl: string) => {
      const url = new URL(rawUrl);
      const limit = Number(url.searchParams.get('limit') ?? 500);
      if (limit > 500) return { status: 400, data: { error: 'invalid_limit' } };
      // The HTTP owner excludes the exact keyset row, not one fixed page.
      // A 501-row logical page continues after row 501, not the first 500-row fetch.
      const cursor = url.searchParams.get('cursor');
      const index = cursor ? rows.findIndex(row => encodeAccountArtifactListCursor({ artifactId: row.id, updatedAt: row.updatedAt }) === cursor) : -1;
      if (cursor && index < 0) return { status: 400, data: { error: 'invalid_cursor' } };
      return { status: 200, data: rows.slice(index + 1, index + 1 + limit) };
    });
    const page = await store.list({ sort: 'updated_desc', limit: 501 });
    expect(page.items).toHaveLength(501);
    expect(page.nextCursor).toBeDefined();
    const next = await store.list({ sort: 'updated_desc', limit: 501, cursor: page.nextCursor });
    expect(next.items.map((item) => item.artifactId)).toEqual(['artifact-501']);
    expect(next.nextCursor).toBeUndefined();
    const complete = await store.list({ sort: 'updated_desc' });
    expect(complete.items).toHaveLength(502);
    expect(complete.nextCursor).toBeUndefined();
  });

  it.each(['plain', 'e2ee'] as const)('restores only the selected %s revision through the Action HTTP boundary', async mode => {
    const secret = randomBytes(32);
    const publicKey = x25519.getPublicKey(secret);
    const dataKey = randomBytes(32);
    const dataEncryptionKey = mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
      : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: publicKey, randomBytes }));
    const encode = (value: unknown) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, dataKey));
    const open = (value: string) => mode === 'plain' ? decodePlainArtifactStoredContent(value)
      : decryptWithDataKey(decodeBase64(value), dataKey);
    const source = { sessionId: 'original-session', runId: 'run', machineId: 'machine', path: '/note', sha: 'a'.repeat(64) };
    const savedBy = { kind: 'agent' as const, accountId: 'requester', sessionId: 'requester-session' };
    const stored = { id: 'selected', ownerAccountId: 'owner', access: 'admin', canManageGrants: true, encryptionMode: mode,
      header: encode({ title: 'Note' }), body: encode({ body: 'current' }),
      provenanceDataEncryptionKey: dataEncryptionKey, dataEncryptionKey,
      headerVersion: 3, bodyVersion: 4, seq: 1, createdAt: 1, updatedAt: 2 };
    const managerKey = randomBytes(32);
    const managerWrap = mode === 'e2ee' ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'artifact-provenance', suite: 'legacy', dataKey: managerKey, recipientPublicKey: publicKey, randomBytes,
    })) : null;
    stored.provenanceDataEncryptionKey = managerWrap ?? dataEncryptionKey;
    const selected = { bodyVersion: 2, body: encode({ body: 'prior' }), createdAt: 1, sizeBytes: 20,
      provenance: await sealArtifactPrivateRevisionMetadata({ mode, artifactId: 'selected', bodyVersion: 2,
        provenance: { savedBy, source }, sealReaders: encode,
        sealManagers: value => encodeBase64(encryptWithDataKey(value, managerKey)) }) };
    const store = createAccountArtifactStore({ credentials: { token: 'requester-token', encryption: mode === 'plain' ? null
      : { type: 'dataKey', publicKey, machineKey: secret } }, getAccountEncryptionMode: async () => mode });
    const execute = createCliArtifactActions({ store,
      beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    const input = { artifactId: stored.id, bodyVersion: 2, expectedRevision: { headerVersion: 3, bodyVersion: 4 } };
    const context = { surface: 'cli' as const, authority: 'present_user' as const, bypassApprovals: true,
      runtimeAccountId: 'requester', actionCaller: { kind: 'session' as const, sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } };
    for (const outcome of ['success', 'missing', 'invalid-body', 'invalid-provenance', 'wrong-version', 'expected-conflict', 'cas-conflict'] as const) {
      mockGet.mockReset();
      mockPost.mockReset();
      const paths: string[] = [];
      mockGet.mockImplementation(async (url: string, config: { headers: Record<string, string> }) => {
        expect(config.headers.Authorization).toBe('Bearer requester-token');
        const path = new URL(url).pathname;
        paths.push(path);
        if (path === '/v1/artifacts/selected') return { status: 200, data: stored };
        if (path === '/v1/artifacts/selected/access/recipients') return { status: 200, data: {
          artifactId: stored.id, ownerAccountId: 'owner', access: 'admin', canManageGrants: true, encryptionMode: mode,
          dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey,
          provenanceDataEncryptionKey: managerWrap, callerProvenanceDataEncryptionKey: managerWrap, recipients: [],
        } };
        if (path === '/v1/artifacts/selected/revisions/2') return outcome === 'missing'
          ? { status: 404, data: { error: 'Artifact not found' } }
          : { status: 200, data: { ...selected,
            ...(outcome === 'invalid-body' ? { body: encode({ wrong: 'body' }) } : {}),
            ...(outcome === 'invalid-provenance' ? { provenance: 'undecodable' } : {}),
            ...(outcome === 'wrong-version' ? { bodyVersion: 1 } : {}) } };
        if (path === '/v1/artifacts/selected/revisions') return { status: 200, data: { retentionCount: 10,
          revisions: [{ ...selected, bodyVersion: 1, body: 'undecodable' }, selected,
            { ...selected, bodyVersion: 3, body: 'also-undecodable' }] } };
        throw new Error(`Unexpected revision read: ${path}`);
      });
      mockPost.mockResolvedValue(outcome === 'cas-conflict' ? { status: 409, data: { error: 'version-mismatch' } }
        : { status: 200, data: { success: true, headerVersion: 4, bodyVersion: 5 } });
      const result = await execute({ actionId: 'artifact.revisions.restore', input: { ...input,
        ...(outcome === 'expected-conflict' ? { expectedRevision: { headerVersion: 2, bodyVersion: 4 } } : {}) }, context })
        .catch((error: unknown) => ({ ok: false, ...normalizeActionExecutorThrownError(error) }));
      if (outcome === 'success' || outcome === 'invalid-provenance') {
        expect(ArtifactActionOutputSchemasV1['artifact.revisions.restore'].parse(result)).toEqual({
          artifactId: 'selected', revision: { headerVersion: 4, bodyVersion: 5 } });
        const wire = mockPost.mock.calls[0]![1];
        expect(open(wire.header)).toMatchObject({ title: 'Note', excerpt: 'prior' });
        expect(await openArtifactPrivateRevisionMetadata({
          mode, artifactId: 'selected', bodyVersion: 5, provenance: wire.provenance,
          openReaders: open, openManagers: value => decryptWithDataKey(decodeBase64(value), managerKey),
        })).toEqual({ savedBy, ...(outcome === 'success' ? { source } : {}), restoredFromBodyVersion: 2 });
        expect(wire).toMatchObject({ expectedHeaderVersion: 3, expectedBodyVersion: 4 });
        expect(wire).not.toHaveProperty('body');
      } else {
        expect(result).toMatchObject({ ok: false, errorCode: outcome === 'missing' ? 'not_found'
          : outcome.endsWith('conflict') ? 'version_mismatch' : 'artifact_encryption_material_unavailable' });
        if (outcome !== 'cas-conflict') expect(mockPost).not.toHaveBeenCalled();
      }
      expect(paths.filter(path => path === '/v1/artifacts/selected'), outcome).toHaveLength(1);
      expect(paths.filter(path => path === '/v1/artifacts/selected/revisions/2')).toHaveLength(outcome === 'expected-conflict' ? 0 : 1);
      expect(paths.filter(path => /\/revisions(?:$|\/[13]$)/.test(path))).toHaveLength(0);
    }
  });

  it.each(['prior', null, { blobId: '11111111-1111-4111-8111-111111111111', mime: 'image/png', sizeBytes: 0,
    sha256: createHash('sha256').update(new Uint8Array()).digest('hex') }])('decodes retained body %s with the Artifact owner codec and restores through revision CAS', async (priorBody) => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'e2ee',
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
      }) }) });
    const artifact = { id: 'shared', ownerAccountId: 'other', access: 'edit', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ title: 'Shared', excerpt: 'Current preview' }), body: encodePlainArtifactStoredContent({ body: 'current' }),
      headerVersion: 3, bodyVersion: 4, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { revisions: [{ bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: priorBody }), createdAt: 1, sizeBytes: 20 }], retentionCount: 10 })
      : artifact }));
    await expect(store.revisions.list({ artifactId: 'shared' })).resolves.toEqual({ artifactId: 'shared',
      revisions: [{ bodyVersion: 2, body: priorBody, createdAt: 1, sizeBytes: 20 }], retentionCount: 10 });
    mockPost.mockResolvedValueOnce({ status: 200, data: { success: true, headerVersion: 4, bodyVersion: 5 } });
    await expect(store.revisions.restore({ artifactId: 'shared', bodyVersion: 2, expectedRevision: { headerVersion: 3, bodyVersion: 4 } }))
      .resolves.toEqual({ ok: true, revision: { headerVersion: 4, bodyVersion: 5 } });
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/shared/revisions/2/restore'),
      { expectedHeaderVersion: 3, expectedBodyVersion: 4,
        kind: 'v1:other:',
        header: encodePlainArtifactStoredContent({ title: 'Shared', ...(typeof priorBody === 'string' ? { excerpt: priorBody } : {}) }) }, expect.any(Object));
  });

  it.each(['plain', 'e2ee'] as const)('transfers exactly the selected %s retained Blob through the CLI Artifact Action', async mode => {
    const secret = randomBytes(32);
    const publicKey = x25519.getPublicKey(secret);
    const dataKey = randomBytes(32);
    const dataEncryptionKey = mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
      : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: publicKey, randomBytes }));
    const encode = (value: unknown) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, dataKey));
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: mode === 'plain' ? null
      : { type: 'dataKey', publicKey, machineKey: secret } }, getAccountEncryptionMode: async () => mode });
    const blobId = '11111111-1111-4111-8111-111111111111';
    const bytes = new TextEncoder().encode('month,total\nNovember,81\n');
    const reference = { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') };
    const content = await sealResourceBinaryContent({ mode, dataKey: mode === 'plain' ? null : dataKey }, bytes);
    const stored = { id: 'shared', ownerAccountId: 'publisher', access: 'view', encryptionMode: mode,
      header: encode({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'billing/november.csv' }),
      body: encode({ body: 'month,total\nNovember,999\n' }),
      headerVersion: 3, bodyVersion: 4, dataEncryptionKey, seq: 4, createdAt: 1, updatedAt: 2 };
    const chosen = { artifactId: 'december', revision: { headerVersion: 7, bodyVersion: 5 } };
    const chosenBody = 'month,total\nDecember,101\n';
    const chosenArtifact = { ...stored, id: chosen.artifactId, ...chosen.revision,
      header: encode({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'billing/december.csv' }),
      body: encode({ body: chosenBody }) };
    const revisions = { revisions: [{ bodyVersion: 3, body: encode({ body: 'intervening' }), createdAt: 2, sizeBytes: 27 },
      { bodyVersion: 2, body: encode({ body: reference }), createdAt: 1, sizeBytes: 45 }], retentionCount: 2 };
    const requests: string[] = [];
    let readable = true;
    let retained = true;
    mockGet.mockImplementation(async (url: string, config: { headers: Record<string, string> }) => {
      const path = new URL(url).pathname;
      requests.push(path);
      expect(config.headers.Authorization).toBe('Bearer token');
      if (path === '/v1/artifacts/december') return { status: 200, data: chosenArtifact };
      if (path === '/v1/artifacts/shared') return readable ? { status: 200, data: stored } : { status: 404 };
      if (path === '/v1/artifacts/shared/revisions/1' || (!retained && path === '/v1/artifacts/shared/revisions/2'))
        return { status: 404 };
      if (path === `/v1/artifacts/shared/blobs/${blobId}`) return { status: 200, data: { blobId, content } };
      if (path === '/v1/artifacts/shared/revisions' || path === '/v1/artifacts/shared/revisions/2')
        return { status: 200, data: artifactRevisionHttpData(path, revisions) };
      throw new Error(`Unexpected Artifact request: ${path}`);
    });
    const execute = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    const opened = vi.fn();
    await expect(execute({ actionId: 'artifact.revisions.list', input: { artifactId: 'shared' }, context: { surface: 'cli',
      artifactBinaryTransfer: { retained: { bodyVersion: 2, opened } } } }))
      .resolves.toMatchObject({ revisions: [{ bodyVersion: 3 }, { bodyVersion: 2, body: reference }] });
    expect(opened.mock.calls).toEqual([['shared', bytes]]);
    expect(requests.splice(0)).toEqual(['/v1/artifacts/shared', '/v1/artifacts/shared/revisions', `/v1/artifacts/shared/blobs/${blobId}`]);
    await expect(store.readRevisionContent('shared', { headerVersion: 3, bodyVersion: 2 })).resolves.toMatchObject({
      artifact: { revision: { headerVersion: 3, bodyVersion: 2 } }, bytes,
    });
    const exactReads = ['/v1/artifacts/shared', '/v1/artifacts/shared/revisions/2', `/v1/artifacts/shared/blobs/${blobId}`];
    expect(requests.splice(0)).toEqual(exactReads);
    opened.mockClear();
    const context = { surface: 'cli' as const, artifactBinaryTransfer: { opened } };
    const childRef = 'dc78746b-ccb2-483f-aa53-777f40f7a16b';
    const original: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0] = {
      definition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'workflow', id: 'report', workflowRef: childRef, input: {} },
      ] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a',
        executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/billing', checkoutRootPath: '/billing' } } },
      admission: { kind: 'user' },
      effects: {
        resolveTargetAvailability: async () => true,
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childRef ? {
          sourceKey: childRef,
          definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'action', id: 'read-november', name: 'billing/november.csv', actionId: ARTIFACT_GET_ACTION_ID_V1,
              input: { artifactId: { kind: 'literal', value: 'shared' },
                revision: { kind: 'literal', value: { headerVersion: 2, bodyVersion: 2 } } } },
            { kind: 'action', id: 'check', actionId: 'workflow.starters.list', input: {} },
            { kind: 'action', id: 'publish', actionId: DISCUSSION_CREATE_ACTION_ID_V1, input: {
              title: { kind: 'literal', value: 'Billing' },
              firstMessage: { kind: 'literal', value: { content: { v: 1, parts: [{ t: 'text', text: 'Finished' }] } } },
            } },
          ] },
        } : null,
      },
    };
    const accepted = await materializeWorkflowAcceptedSnapshotV1(original);
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const { authoredDefinition, startedBy, source, inputs, machineId, executionTarget,
      workspaceTarget, materializedLeaves, frozenChildren } = accepted.snapshot;
    const acceptedContext = WorkflowRunAcceptedContextV1Schema.parse({
      startedBy, source, inputs, machineId, executionTarget, workspaceTarget, materializedLeaves, frozenChildren,
      origin: { kind: 'direct' },
    });
    const review = preparePrivateWorkflowRunStartV1({ definition: authoredDefinition, acceptedContext });
    expect(review).toMatchObject({ kind: 'ready', omittedBlockIds: ['publish'],
      prepared: { source: { frozenChildren: { [childRef]: { blocks: [{ id: 'read-november' }, { id: 'check' }] } } } } });
    if (review.kind !== 'ready' || !review.acceptedFileEditions[0]) throw new Error('expected retained edition review');
    const { sourceKey, blockId, request } = review.acceptedFileEditions[0];
    expect(review.acceptedFileEditions[0]).toMatchObject({ sourceKey: childRef, blockId: 'read-november', name: 'billing/november.csv' });
    await expect(execute({ actionId: ARTIFACT_GET_ACTION_ID_V1, input: request, context })).resolves.toMatchObject({
      artifact: { revision: { headerVersion: 3, bodyVersion: 2 }, body: reference },
    });
    expect(opened.mock.calls).toEqual([['shared', bytes]]);
    expect(requests.splice(0)).toEqual(exactReads);
    retained = false;
    await expect(execute({ actionId: ARTIFACT_GET_ACTION_ID_V1, input: request, context }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_revision_unavailable' });
    expect(requests.splice(0)).toEqual(exactReads.slice(0, 2));
    await expect(execute({ actionId: 'artifact.get', input: { artifactId: 'shared',
      revision: { headerVersion: 4, bodyVersion: 2 } }, context })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_revision_unavailable' });
    expect(requests.splice(0)).toEqual(['/v1/artifacts/shared']);
    await expect(execute({ actionId: 'artifact.get', input: { artifactId: 'shared',
      revision: { bodyVersion: 1 } }, context })).resolves.toMatchObject({
      ok: false, errorCode: 'artifact_revision_unavailable', error: 'Version 1 is no longer kept.',
    });
    expect(requests.splice(0)).toEqual(['/v1/artifacts/shared', '/v1/artifacts/shared/revisions/1']);
    const replacement = preparePrivateWorkflowRunStartV1({
      definition: authoredDefinition, acceptedContext,
      artifactReplacements: { [sourceKey]: { [blockId]: chosen } },
    });
    if (replacement.kind !== 'ready') throw new Error('expected replaced edition review');
    expect(replacement.acceptedFileEditions).toEqual([{ sourceKey, blockId, name: 'billing/november.csv', request: chosen }]);
    const frozenChild = replacement.prepared.source.frozenChildren?.[childRef];
    if (!frozenChild) throw new Error('expected frozen child workflow');
    const restarted = await materializeWorkflowAcceptedSnapshotV1({
      ...original,
      definition: replacement.prepared.definition,
      effects: { ...original.effects,
        readWorkflowDefinition: async ref => ref.kind === 'artifact' && ref.artifactId === childRef
          ? { definition: frozenChild, sourceKey: childRef } : null },
    });
    if (!restarted.ok) throw new Error(JSON.stringify(restarted.error));
    const read = restarted.snapshot.materializedLeaves.find(leaf => leaf.sourceKey === sourceKey && leaf.blockId === blockId);
    if (read?.kind !== 'action') throw new Error('expected admitted Artifact read');
    expect(read.actionInput).toEqual(chosen);
    await expect(execute({ actionId: ARTIFACT_GET_ACTION_ID_V1, input: read.actionInput, context }))
      .resolves.toMatchObject({ artifact: { revision: chosen.revision, body: chosenBody } });
    expect(requests.splice(0)).toEqual(['/v1/artifacts/december']);
    readable = false;
    opened.mockClear();
    await expect(execute({ actionId: 'artifact.get', input: { artifactId: 'shared',
      revision: { bodyVersion: 1 } }, context })).resolves.toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(requests).toEqual(['/v1/artifacts/shared']);
    expect(opened).not.toHaveBeenCalled();
  });

  it.each(['plain', 'e2ee'] as const)('restores retained %s body custody without inferring new caller attribution', async mode => {
    const secret = randomBytes(32);
    const publicKey = x25519.getPublicKey(secret);
    const dataKey = randomBytes(32);
    const dataEncryptionKey = mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
      : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: publicKey, randomBytes }));
    const encode = (value: unknown) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, dataKey));
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: mode === 'plain' ? null
      : { type: 'dataKey', publicKey, machineKey: secret } }, getAccountEncryptionMode: async () => mode,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
      }) }) });
    const provenance = { savedBy: { kind: 'agent' as const, accountId: 'owner', sessionId: 'old-session' } };
    const retainedBody = encode({ body: 'prior', provenance });
    let stored = { id: 'shared', ownerAccountId: 'owner', access: 'edit', encryptionMode: mode,
      header: encode({ title: 'Shared' }), body: encode({ body: 'current' }),
      headerVersion: 3, bodyVersion: 4, dataEncryptionKey, seq: 1, createdAt: 1, updatedAt: 2 };
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { revisions: [{ bodyVersion: 2, body: retainedBody, createdAt: 1, sizeBytes: 20 }], retentionCount: 10 })
      : url.endsWith('/recipients') ? { artifactId: 'shared', ownerAccountId: 'owner', access: 'edit', encryptionMode: mode,
        dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [] }
      : stored }));
    await expect(store.revisions.list({ artifactId: 'shared' })).resolves.toEqual({ artifactId: 'shared',
      revisions: [{ bodyVersion: 2, body: 'prior', createdAt: 1, sizeBytes: 20 }], retentionCount: 10 });
    // The HTTP boundary models the incumbent server's omitted-body restore:
    // it selects retained bytes while the real CLI owner prepares the header and CAS.
    mockPost.mockImplementationOnce(async (url: string, wire: unknown) => {
      expect(url).toContain('/shared/revisions/2/restore');
      const request = z.strictObject({ expectedHeaderVersion: z.literal(3), expectedBodyVersion: z.literal(4), header: z.string(), kind: z.literal('v1:other:') }).parse(wire);
      stored = { ...stored, header: request.header, body: retainedBody, headerVersion: 4, bodyVersion: 5 };
      return { status: 200, data: { success: true, headerVersion: 4, bodyVersion: 5 } };
    });
    const execute = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    await expect(execute({ actionId: 'artifact.revisions.restore', input: {
      artifactId: 'shared', bodyVersion: 2, expectedRevision: { headerVersion: 3, bodyVersion: 4 },
    }, context: { surface: 'cli' } })).resolves.toEqual({ artifactId: 'shared',
      revision: { headerVersion: 4, bodyVersion: 5 } });
    const wire: unknown = mockPost.mock.calls[0]![1];
    expect(wire).not.toHaveProperty('body');
    expect(JSON.stringify(wire)).not.toContain('editor');
    expect(JSON.stringify(wire)).not.toContain('old-session');
    const restored = await store.read('shared');
    expect(restored).toMatchObject({ body: 'prior', revision: { headerVersion: 4, bodyVersion: 5 } });
    expect(restored?.header).toEqual({ title: 'Shared', excerpt: 'prior' });
    expect(stored.body).toBe(retainedBody);
    const opened = mode === 'plain' ? decodePlainArtifactStoredContent(stored.body)
      : decryptWithDataKeyResult(decodeBase64(stored.body), dataKey);
    const expected = { body: 'prior', provenance };
    expect(opened).toEqual(mode === 'plain' ? expected : { status: 'authenticated', value: expected });
  });

  const onPage = { surface: 'plugin', authority: 'account_automation', mountedHostedUiEffect: true } as const;
  it.each([
    { caller: 'a person on a plugin’s own page', savedBy: 'person', context: { ...onPage, actionCaller: { kind: 'plugin', pluginId: 'office', originSurface: 'ui' } } },
    { caller: 'an Agent', savedBy: 'agent', context: { ...onPage, actionCaller: { kind: 'plugin', pluginId: 'office', originSurface: 'agent' } } },
    { caller: 'a Session behind a plugin’s own page', savedBy: 'agent', context: { ...onPage, actionCaller: { kind: 'plugin', pluginId: 'office', originSurface: 'ui',
      initiatingCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } } },
    { caller: 'a plugin without somebody at its page', savedBy: 'agent', context: { surface: 'plugin', authority: 'account_automation',
      actionCaller: { kind: 'plugin', pluginId: 'office', originSurface: 'ui' } } },
    { caller: 'a person in History', savedBy: 'person', context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } },
    { caller: 'the Agent whose restore a person approved', savedBy: 'agent', accountId: 'proposer', context: { surface: 'ui', authority: 'present_user', approvedActionReplay: {
      artifactId: 'approval', origin: { surface: 'agent', authority: 'account_automation', accountId: 'proposer', caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } } } },
  ] satisfies readonly { caller: string; savedBy: 'person' | 'agent'; accountId?: string; context: ActionExecutorContext }[])('names $caller as the one who restored a version, not the one who made it', async ({ context, savedBy, accountId = 'editor' }) => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const provenance = { savedBy: { kind: 'agent' as const, accountId: 'owner', sessionId: 'old-session' } };
    const retainedDetails = await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: 'shared', bodyVersion: 2, provenance });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { revisions: [{ bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: 'prior' }),
        provenance: retainedDetails, createdAt: 1, sizeBytes: 20 }], retentionCount: 10 })
      : { id: 'shared', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ title: 'Shared' }), body: encodePlainArtifactStoredContent({ body: 'current' }),
        headerVersion: 3, bodyVersion: 4, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 } }));
    await expect(store.revisions.list({ artifactId: 'shared' })).resolves.toMatchObject({ revisions: [{ body: 'prior', provenance }] });
    mockPost.mockResolvedValueOnce({ status: 200, data: { success: true, headerVersion: 4, bodyVersion: 5 } });
    const execute = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    await expect(execute({ actionId: 'artifact.revisions.restore', input: {
      artifactId: 'shared', bodyVersion: 2, expectedRevision: { headerVersion: 3, bodyVersion: 4 },
    }, context: { ...context, runtimeAccountId: 'editor' } })).resolves.toMatchObject({ revision: { bodyVersion: 5 } });
    expect(mockPost.mock.calls[0]![1]).not.toHaveProperty('body');
    expect(openPlainArtifactRevisionDetailsV1({ artifactId: 'shared', bodyVersion: 5, provenance: mockPost.mock.calls[0]![1].provenance }))
      .toEqual({ savedBy: { kind: savedBy, accountId }, restoredFromBodyVersion: 2 });
  });

  it.each(['plain', 'e2ee'] as const)('keeps %s paths and Session attribution in the managers’ details across create, update and restore', async mode => {
    const secret = randomBytes(32);
    const savedBy = { kind: 'agent' as const, accountId: 'owner', sessionId: 'writer-session' };
    const credentials = ownerCredentials(mode, secret);
    const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });
    let stored: Record<string, unknown> | null = null;
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      const version = Number(stored?.bodyVersion ?? 0) + 1;
      stored = { ...stored, ...input, id: input.id ?? stored?.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: { ...stored, success: true } };
    });
    mockGet.mockImplementation(async (url: string) => ({ status: 200,
      data: new URL(url).pathname === '/v1/artifacts' ? [stored] : /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { retentionCount: 10,
        revisions: [{ bodyVersion: 1, body: readCarrierMutation(mockPost.mock.calls[0]![1]).body,
          provenance: readCarrierMutation(mockPost.mock.calls[0]![1]).provenance, createdAt: 1, sizeBytes: 14 }] }) : url.endsWith('/recipients') ? {
            artifactId: stored?.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
            dataEncryptionKey: stored?.dataEncryptionKey, callerDataEncryptionKey: stored?.dataEncryptionKey,
            provenanceDataEncryptionKey: stored?.provenanceDataEncryptionKey,
            callerProvenanceDataEncryptionKey: stored?.provenanceDataEncryptionKey, recipients: [],
          } : stored }));
    const source = { sessionId: 'source-session', runId: 'source-run', machineId: 'source-machine', path: 'private/workspace.txt', sha: 'a'.repeat(64) };
    const publication = prepareArtifactWorkspaceFileV1({ caller: source, file: { bytes: Buffer.from('public content'), name: 'workspace.txt', path: source.path, sha: source.sha }, input: { title: 'Private' } });
    const created = await store.create({ ...publication, savedBy });
    const first = readCarrierMutation(mockPost.mock.calls[0]![1]);
    const openKey = async (value: unknown, purpose?: 'artifact-provenance') => (await openEnvelopeAs(credentials.encryption, value, purpose))!;
    const open = (value: unknown, key?: Uint8Array) => mode === 'plain' ? decodePlainArtifactStoredContent(String(value))
      : decryptWithDataKey(decodeBase64(String(value)), key!);
    const contentKey = mode === 'e2ee' ? await openKey(first.dataEncryptionKey) : undefined;
    const privateKey = mode === 'e2ee' ? await openKey(first.provenanceDataEncryptionKey, 'artifact-provenance') : undefined;
    expect(open(first.header, contentKey)).not.toHaveProperty('source');
    expect(open(first.body, contentKey)).toEqual({ body: 'public content' });
    const readDetails = (provenance: unknown, bodyVersion: number, managersKey = privateKey) => {
      if (typeof provenance !== 'string') throw new Error('Expected the version details');
      return openArtifactPrivateRevisionMetadata({ mode, artifactId: created.artifactId, bodyVersion, provenance,
          openReaders: value => open(value, contentKey), openManagers: value => open(value, managersKey) });
    };
    expect(await readDetails(first.provenance, 1)).toEqual({ savedBy, source });
    if (mode === 'e2ee') {
      expect(privateKey).not.toEqual(contentKey);
      expect(await readDetails(first.provenance, 1, contentKey)).toEqual({ savedBy: { kind: 'agent', accountId: 'owner' } });
    } else expect(first).not.toHaveProperty('provenanceDataEncryptionKey');
    await expect(store.update({ artifactId: created.artifactId, expectedRevision: created.revision,
      header: { title: 'Binary' }, binary: { bytes: new Uint8Array([1, 2, 3]), mime: 'application/octet-stream' }, savedBy })).resolves.toMatchObject({ ok: true });
    const updated = readCarrierMutation(mockPost.mock.calls[1]![1]);
    expect(open(updated.header, contentKey)).not.toHaveProperty('source');
    expect(open(updated.body, contentKey)).not.toHaveProperty('provenance');
    expect(await readDetails(updated.provenance, 2)).toEqual({ savedBy, source });
    expect(updated).not.toHaveProperty('provenanceDataEncryptionKey');
    await expect(store.list({ includeBody: true })).resolves.toMatchObject({ items: [{ bodyVersion: 2, provenance: { savedBy, source } }] });
    const restoredBy = { kind: 'person' as const, accountId: 'restoring-owner' };
    await expect(store.revisions.restore({ artifactId: created.artifactId, bodyVersion: 1,
      expectedRevision: { headerVersion: 2, bodyVersion: 2 }, savedBy: restoredBy })).resolves.toMatchObject({ ok: true });
    const restored = readCarrierMutation(mockPost.mock.calls[2]![1]);
    expect(open(restored.header, contentKey)).not.toHaveProperty('source');
    expect(await readDetails(restored.provenance, 3)).toEqual({ savedBy: restoredBy, source, restoredFromBodyVersion: 1 });
    await expect(store.update({ artifactId: created.artifactId, expectedRevision: { headerVersion: 3, bodyVersion: 3 },
      header: { title: 'Deck' }, binary: { bytes: Uint8Array.of(4, 5, 6), mime: 'application/octet-stream', previousPictureMayRemain: true },
      savedBy })).resolves.toMatchObject({ ok: true });
    const deck = readCarrierMutation(mockPost.mock.calls[3]![1]);
    expect(open(deck.header, contentKey)).not.toHaveProperty('previousPictureMayRemain');
    expect(open(deck.body, contentKey)).not.toHaveProperty('previousPictureMayRemain');
    expect(await readDetails(deck.provenance, 4, contentKey)).toMatchObject({ previousPictureMayRemain: true });
    await expect(store.readRevisionContent(created.artifactId, { bodyVersion: 4, openBinary: false })).resolves
      .toMatchObject({ artifact: { provenance: { previousPictureMayRemain: true } } });
    const earlier = await store.readRevisionContent(created.artifactId, { bodyVersion: 1, openBinary: false });
    expect(earlier?.artifact.provenance).not.toHaveProperty('previousPictureMayRemain');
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
    const secret = randomBytes(32);
    const dataKey = randomBytes(32);
    const managersKey = randomBytes(32);
    const id = 'c3424bd2-1c56-4f3e-b30a-52a849c2ad8f';
    const wrap = (data: Uint8Array, purpose: 'artifact' | 'artifact-provenance', recipient = secret) =>
      encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose, suite: 'legacy', dataKey: data,
        recipientPublicKey: x25519.getPublicKey(recipient), randomBytes }));
    const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, dataKey));
    const row = { id, ownerAccountId: access === 'owner' ? 'owner' : 'colleague', access, encryptionMode: 'e2ee', publicAudience: 'none',
      header: encode({ kind: 'markdown', title: 'Plan' }), dataEncryptionKey: wrap(dataKey, 'artifact'),
      provenance: details === 'none' ? null : await sealArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: id, bodyVersion: 1,
        provenance: { savedBy: { kind: 'person', accountId: 'colleague' }, ...(details === 'note' ? {} : { projectKey: '/private/web' }) },
        sealReaders: encode, sealManagers: value => encodeBase64(encryptWithDataKey(value, managersKey)) }),
      provenanceDataEncryptionKey: key ? wrap(managersKey, 'artifact-provenance', key === 'available' ? secret : randomBytes(32)) : null,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [row]) };
      expect(path).toBe(`/v1/artifacts/${id}`);
      return { status: 200, data: { ...row, body: encode({ body: 'Text' }) } };
    });
    mockPost.mockImplementation(async (url: string, body: unknown) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts/read');
      return artifactReadResponse(body, () => row);
    });
    const store = createAccountArtifactStore({ credentials: ownerCredentials('e2ee', secret), getAccountEncryptionMode: async () => 'e2ee' });
    const artifactAction = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
    const context = { surface: 'cli', serverId: 'home' } as const;
    const listed = ArtifactActionOutputSchemasV1['artifact.list'].parse(
      await artifactAction({ actionId: 'artifact.list', input: { includeFiling: true }, context }));
    const named = ArtifactActionOutputSchemasV1['artifact.list'].parse(
      await artifactAction({ actionId: 'artifact.list', input: { artifactIds: [id] }, context }));
    const opened = ArtifactActionOutputSchemasV1['artifact.get'].parse(
      await artifactAction({ actionId: 'artifact.get', input: { artifactId: id }, readOnly: true, context }));
    expect([listed.items[0]?.filing, named.items[0]?.filing, opened.artifact?.filing]).toEqual([filing, filing, filing]);
  });

  it.each([
    { mode: 'plain', write: 'header', key: 'available', clear: true },
    { mode: 'plain', write: 'body', key: 'available', clear: true },
    { mode: 'e2ee', write: 'header', key: 'available', clear: true },
    { mode: 'e2ee', write: 'body', key: 'available', clear: true },
    { mode: 'e2ee', write: 'header', key: 'arrives before save', clear: true },
    { mode: 'e2ee', write: 'header', key: 'absent', clear: true },
    { mode: 'e2ee', write: 'header', key: 'unopenable', clear: true },
    { mode: 'e2ee', write: 'body', key: 'unopenable', clear: true },
    { mode: 'e2ee', write: 'header', key: 'absent', clear: false },
    { mode: 'e2ee', write: 'body', key: 'absent', clear: false },
  ] as const)('updates $mode $write with managers key $key (remove filing: $clear)', async ({ mode, write, key, clear }) => {
    const secret = randomBytes(32);
    const dataKey = randomBytes(32);
    const managersKey = randomBytes(32);
    const artifactId = 'c3424bd2-1c56-4f3e-b30a-52a849c2ad8f';
    const wrap = (data: Uint8Array, purpose: 'artifact' | 'artifact-provenance', recipient = secret) =>
      encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose, suite: 'legacy', dataKey: data,
        recipientPublicKey: x25519.getPublicKey(recipient), randomBytes }));
    const dataEncryptionKey = mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : wrap(dataKey, 'artifact');
    const ownedWrap = wrap(managersKey, 'artifact-provenance');
    const unreadableWrap = wrap(managersKey, 'artifact-provenance', randomBytes(32));
    const prior = clear ? await sealArtifactPrivateRevisionMetadata({
      mode, artifactId, bodyVersion: 1, writeManagers: true,
      provenance: { projectKey: '/private/approval', projectSourceId: 'private-source' },
      sealManagers: value => encodeBase64(encryptWithDataKey(value, managersKey)),
    }) : null;
    const encode = (value: Record<string, unknown>) => mode === 'plain' ? encodePlainArtifactStoredContent(value)
      : encodeBase64(encryptWithDataKey(value, dataKey));
    const row = { id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
      header: encode({ title: 'Approval' }), body: encode({ body: 'Before' }), dataEncryptionKey,
      provenance: prior, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    let reads = 0;
    mockGet.mockImplementation(async (url: string) => {
      const pathname = new URL(url).pathname;
      const itemPath = `/v1/artifacts/${artifactId}`;
      const census = pathname === `${itemPath}/access/recipients`;
      if (!census) {
        expect(pathname).toBe(itemPath);
        reads++;
      }
      const provenanceDataEncryptionKey = mode === 'plain' || key === 'absent' || (key === 'arrives before save' && reads === 1) ? null
        : key === 'unopenable' ? unreadableWrap : ownedWrap;
      return { status: 200, data: census ? {
        artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: mode,
        dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, provenanceDataEncryptionKey,
        callerProvenanceDataEncryptionKey: provenanceDataEncryptionKey, recipients: [],
      } : { ...row, provenanceDataEncryptionKey } };
    });
    const bodyVersion = write === 'body' ? 2 : 1;
    mockPost.mockResolvedValue({ status: 200, data: { success: true, headerVersion: 2, bodyVersion } });
    const store = createAccountArtifactStore({ credentials: ownerCredentials(mode, secret), getAccountEncryptionMode: async () => mode });
    const current = await store.read(artifactId);
    expect(current).toMatchObject({ body: 'Before' });
    expect(current?.provenance?.projectKey).toBe(clear && key === 'available' ? '/private/approval' : undefined);
    const update = { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: { title: 'Renamed' },
      savedBy: null, ...(clear ? { filing: null } : {}) };
    await expect(store.update(write === 'body' ? { ...update, body: 'After' } : update)).resolves.toMatchObject({ ok: true });
    expect(mockPost).toHaveBeenCalledOnce();
    const saved = readCarrierMutation(mockPost.mock.calls[0]![1]);
    expect(saved.body !== undefined).toBe(write === 'body');
    expect(saved).not.toHaveProperty('provenanceDataEncryptionKey');
    if (key === 'arrives before save') expect(reads).toBe(2);
    const provenance = typeof saved.provenance === 'string' ? saved.provenance : undefined;
    const frame = readArtifactRevisionDetailsFrameV1({ mode, provenance });
    if (clear && key !== 'unopenable' && key !== 'absent') {
      const part = frame?.managers?.t === 'plain' ? frame.managers.v : await openArtifactManagerRevisionPartV1({ mode, artifactId, bodyVersion, provenance,
        openManagers: value => decryptWithDataKey(decodeBase64(value), managersKey) });
      expect(part).toMatchObject({ artifactId, bodyVersion });
      expect(part?.facts).toEqual({});
    } else {
      expect(frame?.managers).toBeUndefined();
    }
  });

  it('lets a Team member edit a sealed Team Artifact without writing the private metadata its managers keep', async () => {
    const memberSecret = randomBytes(32), dataKey = randomBytes(32);
    const team = { id: 'sealed-guide', owner: { kind: 'team', teamId: 'team-1' }, access: 'edit', canManageGrants: false, canDelete: false, encryptionMode: 'e2ee', publicAudience: 'none',
      header: encodeBase64(encryptWithDataKey({ title: 'Sealed guide' }, dataKey)), body: encodeBase64(encryptWithDataKey({ body: 'old' }, dataKey)), provenance: null, provenanceDataEncryptionKey: null,
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: x25519.getPublicKey(memberSecret), randomBytes })),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    // Home names a member who does not manage sharing as the only recipient.
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/recipients') ? { artifactId: team.id, ownerAccountId: null, access: 'edit', encryptionMode: 'e2ee',
      dataEncryptionKey: team.dataEncryptionKey, callerDataEncryptionKey: team.dataEncryptionKey, provenanceDataEncryptionKey: null, callerProvenanceDataEncryptionKey: null, recipients: [] } : team }));
    mockPost.mockResolvedValue({ status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } });
    homeNamesItself();
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: deviceCustody(memberSecret) }, getAccountEncryptionMode: async () => 'e2ee' });
    expect(await store.update({ artifactId: team.id, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: { title: 'Sealed guide' }, body: 'new',
      checks: [{ name: 'Links', outcome: 'passed' }], savedBy: { kind: 'person', accountId: 'member' } })).toMatchObject({ ok: true });
    const [[, write]] = mockPost.mock.calls;
    expect(decryptWithDataKey(decodeBase64(write.body), dataKey)).toEqual({ body: 'new' });
    const author = { kind: 'person', accountId: 'member' };
    expect(await openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: team.id, bodyVersion: 2,
      provenance: write.provenance, openReaders: value => decryptWithDataKey(decodeBase64(value), dataKey) })).toMatchObject({
      savedBy: author, checks: { by: author, items: [{ name: 'Links', outcome: 'passed' }] },
    });
    expect(write).not.toHaveProperty('provenanceDataEncryptionKey');
  });

  it.each(['delivered', 'unavailable'])('saves an admin’s edit with recipient key delivery %s', async delivery => {
    const ownerSecret = randomBytes(32);
    const editorSecret = randomBytes(32);
    const dataKey = randomBytes(32);
    const actor = { kind: 'agent' as const, accountId: 'editor', sessionId: 'editor-session' };
    // Each Account's current key is its Home-signed X-Wing recipient; the content wraps predate it.
    const recipient = async (id: string, secret: Uint8Array) => {
      const signingSecret = randomBytes(32);
      const signingPublic = ed25519.getPublicKey(signingSecret);
      const contentPublic = x25519.getPublicKey(secret);
      const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: contentPublic, randomBytes }));
      const signed = await createArtifactOwnerRecipientFixture({ homeId: SEALING_HOME_ID, accountId: id, accountSecret: secret });
      return { recipientAccountId: id, encryptedDataKey: envelope, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublic),
        contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(signed.signedXWingRecipient.binding).bindingFingerprint,
        ...signed, encryptedProvenanceDataKey: null, contentKey: { status: 'available' as const,
          accountSigningPublicKey: Buffer.from(signingPublic).toString('hex'), contentPublicKey: encodeBase64(contentPublic),
          contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: contentPublic })) } };
    };
    const owner = await recipient('owner', ownerSecret);
    const editor = await recipient('editor', editorSecret);
    let privateOwnerEnvelope: string | null = null;
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/recipients') ? {
      artifactId: 'legacy', ownerAccountId: 'owner', access: 'admin', canManageGrants: true, encryptionMode: 'e2ee',
      dataEncryptionKey: owner.encryptedDataKey, callerDataEncryptionKey: editor.encryptedDataKey,
      provenanceDataEncryptionKey: privateOwnerEnvelope, callerProvenanceDataEncryptionKey: null, recipients: [owner, editor],
    } : { id: 'legacy', ownerAccountId: 'owner', access: 'admin', canManageGrants: true, encryptionMode: 'e2ee',
      header: encodeBase64(encryptWithDataKey({ title: 'Legacy' }, dataKey)), body: encodeBase64(encryptWithDataKey({ body: 'old' }, dataKey)),
      dataEncryptionKey: editor.encryptedDataKey, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }));
    mockPost.mockImplementation(async (url: string, input: Record<string, unknown>) => {
      if (url.endsWith('/key-envelopes')) {
        if (delivery === 'unavailable') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        return { status: 200, data: { appliedRecipientAccountIds: ['editor'], skippedRecipientAccountIds: [] } };
      }
      privateOwnerEnvelope = String(input.provenanceDataEncryptionKey);
      return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    homeNamesItself();
    const store = createAccountArtifactStore({ credentials: { token: accountToken('editor'), encryption: deviceCustody(editorSecret) },
      getAccountEncryptionMode: async () => 'e2ee' });
    const input = { artifactId: 'legacy', expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: { title: 'New' }, body: 'new' };
    if (delivery === 'unavailable') {
      const execute = createCliArtifactActions({ store, beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null });
      await expect(execute({ actionId: 'artifact.update', input,
        context: { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'editor', defaultSessionId: 'editor-session' } }))
        .resolves.toMatchObject({ artifactId: 'legacy', revision: { headerVersion: 2, bodyVersion: 2 } });
      expect(mockPost.mock.calls.filter(([url]) => String(url).endsWith('/key-envelopes'))).toHaveLength(1);
      const writes = mockPost.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/artifacts/legacy');
      expect(writes).toHaveLength(1);
      expect(decryptWithDataKey(decodeBase64(writes[0]![1].body), dataKey)).toEqual({ body: 'new' });
      return;
    }
    await expect(store.update({ ...input, savedBy: actor })).resolves.toMatchObject({ ok: true });
    const mutation = mockPost.mock.calls.find(([url]) => !String(url).endsWith('/key-envelopes'))![1];
    const key = await openEnvelopeAs(deviceCustody(ownerSecret), mutation.provenanceDataEncryptionKey, 'artifact-provenance');
    expect(key).not.toBeNull();
    expect(key).not.toEqual(dataKey);
    expect(mutation).not.toHaveProperty('dataEncryptionKey');
    expect(decryptWithDataKey(decodeBase64(mutation.body), dataKey)).toEqual({ body: 'new' });
    expect(await openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: 'legacy', bodyVersion: 2,
      provenance: mutation.provenance, openReaders: value => decryptWithDataKey(decodeBase64(value), dataKey),
      openManagers: value => decryptWithDataKey(decodeBase64(value), key!) })).toEqual({ savedBy: actor });
    const commit = mockPost.mock.calls.find(([url]) => String(url).endsWith('/key-envelopes'))![1];
    expect(commit.expectedProvenanceDataEncryptionKey).toBe(privateOwnerEnvelope);
    expect(await openEnvelopeAs(deviceCustody(editorSecret), commit.recipientKeyEnvelopes[0].encryptedProvenanceDataKey, 'artifact-provenance')).toEqual(key);
  });

  describe('an editor whose sign-in can open the Document but not derive its current key', () => {
    /** Ada's item as the Home keeps it, with Bob's own copy still in the earlier form and Carol waiting. */
    async function sharedWithBob(signIn: 'computer' | 'API token' | 'current', header: Readonly<Record<string, unknown>>, bobsKeyAtHome?: Uint8Array) {
      const access = signIn === 'current' ? 'admin' : 'edit';
      const [adaSecret, bobSecret, dataKey] = [randomBytes(32), randomBytes(32), randomBytes(32)];
      const earlier = (secret: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
        recipientPublicKey: x25519.getPublicKey(secret), randomBytes }));
      const row = async (id: string, secret: Uint8Array, holds: Uint8Array | null) => {
        const signed = await createArtifactOwnerRecipientFixture({ homeId: SEALING_HOME_ID, accountId: id, accountSecret: secret });
        return { recipientAccountId: id, ...signed, contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
          contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(signed.signedXWingRecipient.binding).bindingFingerprint,
          encryptedDataKey: holds && earlier(holds), encryptedProvenanceDataKey: null,
          recipientContentPublicKeyFingerprint: holds && computeContentPublicKeyFingerprint(x25519.getPublicKey(holds)) };
      };
      const recipients = [await row('ada', adaSecret, adaSecret), await row('bob', bobsKeyAtHome ?? bobSecret, bobSecret), await row('carol', randomBytes(32), null)];
      let stored = { header: encodeBase64(encryptWithDataKey(header, dataKey)), body: encodeBase64(encryptWithDataKey({ body: 'first' }, dataKey)),
        provenance: null as string | null, provenanceDataEncryptionKey: null as string | null, headerVersion: 1, bodyVersion: 1 };
      const delivered: string[][] = [];
      // Bob has written no record of his own.
      mockGet.mockImplementation(async (url: string) => new URL(url).pathname.startsWith('/v1/kv') ? { status: 404, data: { error: 'not_found' } } : ({ status: 200, data: new URL(url).pathname.endsWith('/recipients') ? {
        artifactId: 'item', ownerAccountId: 'ada', access, canManageGrants: access === 'admin', encryptionMode: 'e2ee', dataEncryptionKey: recipients[0]!.encryptedDataKey,
        callerDataEncryptionKey: recipients[1]!.encryptedDataKey, provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey,
        callerProvenanceDataEncryptionKey: null, recipients,
      } : { id: 'item', ownerAccountId: 'ada', access, canManageGrants: access === 'admin', encryptionMode: 'e2ee', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
        ...stored, dataEncryptionKey: recipients[1]!.encryptedDataKey, provenanceDataEncryptionKey: null } }));
      const saves: Record<string, unknown>[] = [];
      mockPost.mockImplementation(async (url: string, input: Record<string, unknown>) => {
        if (url.endsWith('/key-envelopes')) {
          const ids = (input.recipientKeyEnvelopes as { recipientAccountId: string }[]).map(envelope => envelope.recipientAccountId);
          delivered.push(ids);
          return { status: 200, data: { appliedRecipientAccountIds: ids, skippedRecipientAccountIds: [] } };
        }
        saves.push(input);
        stored = { header: String(input.header), body: String(input.body), provenance: input.provenance as string ?? null,
          provenanceDataEncryptionKey: input.provenanceDataEncryptionKey as string ?? null, headerVersion: stored.headerVersion + 1, bodyVersion: stored.bodyVersion + 1 };
        return { status: 200, data: { success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion } };
      });
      sealAtHome({ token: accountToken('bob'), encryption: deviceCustody(bobSecret) });
      const { contentRoot: _contentRoot, ...withoutRoot } = deviceCustody(bobSecret);
      const store = createAccountArtifactStore({ getAccountEncryptionMode: async () => 'e2ee', serverIdentityId: SEALING_HOME_ID,
        credentials: { token: accountToken('bob'), encryption: signIn === 'current' ? deviceCustody(bobSecret) : withoutRoot } });
      const authorizationHeaders: ArtifactRequestAuthorizationHeaders | undefined = signIn === 'API token'
        ? async () => ({ 'x-requester-proof': 'admitted', [requesterAccountEncryptionMode]: 'e2ee' }) : undefined;
      const save = (body: string) => store.update({ artifactId: 'item', expectedRevision: { headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion },
        header: { title: 'Plan' }, body, savedBy: { kind: 'agent', accountId: 'bob', sessionId: 'bob-session' }, authorizationHeaders });
      return { store, save, saves, delivered, authorizationHeaders, body: () => decryptWithDataKey(decodeBase64(stored.body), dataKey) };
    }

    it.each(['computer', 'API token'] as const)('saves twice without private details it could not open again (%s)', async signIn => {
      const f = await sharedWithBob(signIn, { title: 'Plan' });
      await expect(f.save('second')).resolves.toMatchObject({ ok: true });
      await expect(f.save('third')).resolves.toMatchObject({ ok: true });
      expect(f.body()).toEqual({ body: 'third' });
      expect(f.saves).toHaveLength(2);
      for (const saved of f.saves) expect(saved).not.toHaveProperty('provenanceDataEncryptionKey');
    });

    // Bob passes the key on in a Team's Project. In Ada's own Project her device does, from her record of whom she shared it with.
    it.each([
      ['computer', "a Team's Project", { kind: 'team', teamId: 'team' }, ['carol']], ['API token', "a Team's Project", { kind: 'team', teamId: 'team' }, ['carol']],
      ['computer', "Ada's Project", undefined, []], ['API token', "Ada's Project", undefined, []],
    ] as const)('opens a shared Project Setup, and passes its key on where Bob may (%s, %s)', async (signIn, _project, owner, delivered) => {
      const f = await sharedWithBob(signIn, { kind: PROJECT_SETUP_ARTIFACT_KIND_V1, title: 'Setup', sealedFor: { artifactId: 'item', ownerAccountId: 'ada' },
        projectSource: { id: 'project', ...(owner ? { owner } : {}) } });
      await expect(f.store.read('item', { authorizationHeaders: f.authorizationHeaders })).resolves.toMatchObject({ body: 'first' });
      expect(f.delivered.flat()).toEqual(delivered);
    });

    it.each([['ada', true], ['bob', false], [undefined, true]] as const)('makes private details only for the owner the item names itself (%s)', async (ownerAccountId, saves) => {
      const f = await sharedWithBob('current', { title: 'Plan', sealedFor: { artifactId: 'item', ...(ownerAccountId ? { ownerAccountId } : {}) } });
      const saved = f.save('second');
      if (saves) await expect(saved).resolves.toMatchObject({ ok: true });
      else await expect(saved).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
      expect(f.saves).toHaveLength(saves ? 1 : 0);
    });

    it('refuses the save before anything is stored when the Home names another key for this Account', async () => {
      const f = await sharedWithBob('current', { title: 'Plan' }, randomBytes(32));
      await expect(f.save('second')).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
      expect(mockPost).not.toHaveBeenCalled();
    });
  });

  it.each([{ artifactId: 'other', bodyVersion: 1 }, { artifactId: 'bound', bodyVersion: 2 }])('refuses private metadata substituted from another Artifact or revision (%j)', async binding => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
    const provenance = await sealArtifactPrivateRevisionMetadata({
      mode: 'plain', ...binding, provenance: { savedBy: { kind: 'person', accountId: 'foreign' } },
    });
    mockGet.mockResolvedValue({ status: 200, data: { id: 'bound', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ title: 'Bound' }), body: encodePlainArtifactStoredContent({ body: 'public content' }),
      provenance, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    const opened = await store.read('bound');
    expect(opened?.body).toBe('public content');
    expect(opened?.provenance).toBeUndefined();
  });

  it('reads unknown stored envelope fields and restores a Workflow with a canonical usable header', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain', savedBy: { kind: 'person', accountId: 'owner' } });
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const revision = { headerVersion: 3, bodyVersion: 4 };
    const metadata = { title: 'Current title', description: 'Current description' };
    const savedBy = { kind: 'person' as const, accountId: 'owner' };
    const workflowBody = (text: string) => JSON.stringify({ kind: 'workflow-definition.v1', definition: {
      version: 1, defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'review', document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    } });
    const priorBody = JSON.stringify({ ...JSON.parse(workflowBody('Prior review')), unknown: true });
    const provenance = await sealArtifactPrivateRevisionMetadata({
      mode: 'plain', artifactId: definitionId, bodyVersion: revision.bodyVersion, provenance: { savedBy },
    });
    let stored = { id: definitionId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', bodyWrittenBy: 'owner',
      header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId, revision, metadata, savedBy, unknown: true }),
      body: encodePlainArtifactStoredContent({ body: workflowBody('Current review'), unknown: true,
        provenance: { savedBy: { kind: 'person', accountId: 'untrusted-actor' } } }),
      provenance,
      ...revision, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { revisions: [{ bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: priorBody,
        provenance: { savedBy: { kind: 'person', accountId: 'untrusted-actor' } } }), createdAt: 1, sizeBytes: 50 }], retentionCount: 10 })
      : stored }));
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => {
      stored = { ...stored, header: typeof input.header === 'string' ? input.header : stored.header,
        provenance: typeof input.provenance === 'string' ? input.provenance : stored.provenance,
        body: encodePlainArtifactStoredContent({ body: priorBody }), headerVersion: 4, bodyVersion: 5 };
      return { status: 200, data: { success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion } };
    });
    const workflows = createWorkflowDefinitionActions({ artifactStore: store,
      encodeListCursor: encodeAccountArtifactListCursor, assertDefinitionWriteAllowed: () => undefined });
    await expect(workflows.get({ definitionId })).resolves.toMatchObject({ metadata, savedBy, revision });
    const history = await store.revisions.list({ artifactId: definitionId });
    expect(history.revisions[0]).toEqual({ bodyVersion: 2, body: priorBody, createdAt: 1, sizeBytes: 50 });
    await expect(store.revisions.restore({ artifactId: definitionId, bodyVersion: 2, expectedRevision: revision }))
      .resolves.toEqual({ ok: true, revision: { headerVersion: 4, bodyVersion: 5 } });
    await expect(workflows.get({ definitionId })).resolves.toMatchObject({ metadata, savedBy,
      revision: { headerVersion: 4, bodyVersion: 5 },
      definition: { blocks: [{ document: { text: 'Prior review' } }] } });
    const restored = await store.read(definitionId);
    expect(restored && workflowDefinitionArtifactSharingAdapterV1.canShare(restored)).toBe(true);
    expect(restored?.header).not.toHaveProperty('savedBy');
    expect(restored?.header).not.toHaveProperty('unknown');
  });

  it.each([
    { priorPolicy: { network: 'open' as const }, expectedPolicy: { network: 'open', networkOrigins: [] } },
    { priorPolicy: { networkOrigins: ['https://assets.example.test'] },
      expectedPolicy: { network: 'origins', networkOrigins: ['https://assets.example.test'] } },
  ])('restores saved HTML widget bytes, discovery and captured egress through the public Action (%j)', async ({ priorPolicy, expectedPolicy }) => {
      // The credentialed public Action negotiates through the real feature reader;
      // only its HTTP transport is synthetic, like the Artifact HTTP boundary below.
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
        expect(new URL(input instanceof Request ? input.url : String(input)).pathname).toBe('/v1/features');
        return new Response(JSON.stringify({ features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {} }),
          { status: 200, headers: { 'content-type': 'application/json' } });
      }));
      const artifactId = '11111111-1111-4111-8111-111111111111';
      // Each row has a fresh credential so its Account index seed is isolated.
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', fixture: expectedPolicy.network })).toString('base64url')}.signature`;
      mockRequest.mockImplementation(async ({ url, method }: { url: string; method: string }) => {
        expect(new URL(url).pathname).toBe(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1);
        expect(method).toBe('GET');
        return { status: 200, data: { v: 1, rows: [] } };
      });
      const credentials = { token, encryption: null };
      const store = createAccountArtifactStore({ credentials,
        getAccountEncryptionMode: async () => 'plain' });
      const prior = WidgetDefinitionV1Schema.parse({ v: 1, id: artifactId, name: 'Prior HTML widget',
        sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
        body: { kind: 'html', requestedCapabilities: { network: 'none' }, source: { v: 1, entrypoint: 'index.html', files: {
          'index.html': { mime: 'text/html', contentBase64: encodeBase64(new TextEncoder().encode('<button>Retained interaction</button>')) },
        } } }, networkOverride: priorPolicy, inputs: { fields: [] },
        inputSchema: { type: 'object', additionalProperties: false }, provenance: { source: { kind: 'authored' } } });
      const current = WidgetDefinitionV1Schema.parse({ ...prior, name: 'Current static widget', networkOverride: { network: 'none' },
        body: { kind: 'declarative', document: { version: 1, root: { kind: 'text', text: 'Current content' } } } });
      const retainedBody = encodePlainArtifactStoredContent({ body: JSON.stringify(prior) });
      const currentRow = { id: artifactId, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent(buildWidgetDefinitionArtifactHeaderV1(current)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(current) }),
        headerVersion: 3, bodyVersion: 4, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
      let stored: typeof currentRow & { provenance?: string } = currentRow;
      const reads: string[] = [];
      mockGet.mockImplementation(async (rawUrl: string) => {
        const path = new URL(rawUrl).pathname;
        reads.push(path);
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
        if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
        if (path === `/v1/artifacts/${artifactId}`) return { status: 200, data: stored };
        if (path === `/v1/artifacts/${artifactId}/revisions/2`) return { status: 200, data: { bodyVersion: 2, body: retainedBody, createdAt: 1, sizeBytes: 50 } };
        if (path === `/v1/artifacts/${artifactId}/revisions`) return { status: 200, data: {
          revisions: [{ bodyVersion: 2, body: retainedBody, createdAt: 1, sizeBytes: 50 }], retentionCount: 10,
        } };
        if (path === `/v1/artifacts/${artifactId}/access/grants`) return { status: 200, data: {
          artifactId, ownerAccountId: 'owner', access: 'owner', grants: [{ principal: { kind: 'account', accountId: 'viewer' },
            accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Viewer' } }],
        } };
        throw new Error(`Unexpected Artifact HTTP read: ${path}`);
      });
      // Only Account HTTP boundaries are mocked: the incumbent restore route
      // selects retained body bytes while the real store prepares the header/CAS.
      mockPost.mockImplementationOnce(async (rawUrl: string, wire: unknown) => {
        expect(new URL(rawUrl).pathname).toBe(`/v1/artifacts/${artifactId}/revisions/2/restore`);
        const request = z.strictObject({ expectedHeaderVersion: z.literal(3), expectedBodyVersion: z.literal(4),
          header: z.string(), provenance: z.string(), kind: z.literal('v1:widget_definition:widget-definition.v1') }).parse(wire);
        expect(openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion: 5, provenance: request.provenance })).toMatchObject({
          savedBy: { kind: 'person', accountId: 'owner' }, restoredFromBodyVersion: 2,
        });
        stored = { ...stored, header: request.header, body: retainedBody, provenance: request.provenance, headerVersion: 4, bodyVersion: 5 };
        return { status: 200, data: { success: true, headerVersion: 4, bodyVersion: 5 } };
      });
      const before = await store.read(artifactId);
      expect(before).toMatchObject({ ownerAccountId: 'owner', access: 'owner', shared: true });
      expect(before && readArtifactPublicNetworkPolicyV1(before)).toEqual({ network: 'none', networkOrigins: [] });
      const executor = createActionExecutor(createCliActionDeps({ token, credentials,
        sessionId: 'cli-global', mode: 'plain', ctx: null,
        serverId: 'home', serverHttpBaseUrl: 'http://127.0.0.1:24599' }));
      await expect(executor.execute('artifact.revisions.restore', { artifactId, bodyVersion: 2,
        expectedRevision: { headerVersion: 3, bodyVersion: 4 } }, { surface: 'cli', serverId: 'home', authority: 'present_user', bypassApprovals: true }))
        .resolves.toEqual({ ok: true, result: { artifactId, revision: { headerVersion: 4, bodyVersion: 5 } } });
      const restored = await store.read(artifactId);
      expect(restored).toMatchObject({ ownerAccountId: 'owner', access: 'owner', shared: true,
        body: JSON.stringify(prior), revision: { headerVersion: 4, bodyVersion: 5 },
        header: { kind: 'widget-definition.v1', v: 1, title: 'Prior HTML widget',
          summary: { artifactId, name: 'Prior HTML widget', bodyKind: 'html', networkOverride: priorPolicy } } });
      expect(restored && readWidgetDefinitionArtifactSummaryV1(artifactId, restored.header))
        .toMatchObject({ name: 'Prior HTML widget', bodyKind: 'html', networkOverride: priorPolicy });
      expect(restored && readArtifactPublicNetworkPolicyV1(restored)).toEqual(expectedPolicy);
      expect(stored.body).toBe(retainedBody);
      expect(reads).toContain(`/v1/artifacts/${artifactId}/access/grants`);
    });

  it('restores a renamed launch profile with a matching usable and sharable header', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const content = (name: string) => ({ kind: 'launch-profile.v1', profile: {
      v: 2, id: 'work', name, createdAt: 1, updatedAt: 1, extraEnvironmentVariables: [], envVarRequirements: [],
    }, secretBindings: {} });
    const prior = content('Prior name');
    let stored = { id: 'profile-artifact', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ kind: 'launch-profile.v1', profileId: 'work', name: 'Current name', title: 'Current name', custom: 'keep' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(content('Current name')) }),
      headerVersion: 3, bodyVersion: 4, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { revisions: [{ bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: JSON.stringify(prior) }), createdAt: 1, sizeBytes: 50 }], retentionCount: 10 })
      : stored }));
    mockPost.mockImplementation(async (_url: string, input: Record<string, unknown>) => {
      stored = { ...stored, header: typeof input.header === 'string' ? input.header : stored.header,
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(prior) }), headerVersion: 4, bodyVersion: 5 };
      return { status: 200, data: { success: true, headerVersion: stored.headerVersion, bodyVersion: stored.bodyVersion } };
    });
    const current = await store.read('profile-artifact');
    expect(current && readLaunchProfileArtifactV1(current)?.profile.name).toBe('Current name');
    await expect(store.revisions.restore({ artifactId: 'profile-artifact', bodyVersion: 2,
      expectedRevision: { headerVersion: 3, bodyVersion: 4 } })).resolves.toMatchObject({ ok: true });
    const restored = await store.read('profile-artifact');
    expect(restored && readLaunchProfileArtifactV1(restored)?.profile.name).toBe('Prior name');
    expect(restored?.header).toMatchObject({ name: 'Prior name', title: 'Prior name', custom: 'keep' });
    expect(restored && launchProfileArtifactSharingAdapterV1.canShare(restored)).toBe(true);
  });

  it.each([{ headerVersion: 2, bodyVersion: 4 }, { headerVersion: 3, bodyVersion: 2 }])(
    'refuses restore before mutation when either expected revision is stale: %j', async (expectedRevision) => {
      const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
        getAccountEncryptionMode: async () => 'plain' });
      mockGet.mockResolvedValue({ status: 200, data: { id: 'shared', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ title: 'Current title' }), body: encodePlainArtifactStoredContent({ body: 'current' }),
        headerVersion: 3, bodyVersion: 4, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 } });
      mockPost.mockResolvedValue({ status: 200, data: { success: true, headerVersion: 4, bodyVersion: 5 } });
      await expect(store.revisions.restore({ artifactId: 'shared', bodyVersion: 1, expectedRevision }))
        .resolves.toEqual({ ok: false, errorCode: 'version_mismatch', error: 'artifact_version_mismatch' });
      expect(mockPost).not.toHaveBeenCalled();
    });

  it('refuses malformed decrypted bodies consistently for current content and revision history', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const row = { id: 'artifact', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ title: 'Private' }), body: encodePlainArtifactStoredContent({ wrong: 'content' }),
      headerVersion: 1, bodyVersion: 2, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/revisions')
      ? { revisions: [{ bodyVersion: 1, body: row.body, createdAt: 1, sizeBytes: 10 }], retentionCount: 10 } : row }));
    await expect(store.read('artifact')).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    await expect(store.revisions.list({ artifactId: 'artifact' })).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
  });

  it.each(['document', 'account'] as const)('retains the %s quota refusal through the owning create Action', async budget => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const quota = { error: 'quota_exceeded', budget, limitBytes: 100, usedBytes: 120 };
    mockPost.mockResolvedValue({ status: 413, data: quota });
    const executor = createActionExecutor({ artifactAction: createCliArtifactActions({ store,
      beforeDelete: fixtureArtifactDeletionGuard(store), resolvePublishCaller: async () => null }) });
    await expect(executor.execute('artifact.create', { header: { title: 'Note' }, body: 'content' },
      { surface: 'cli', authority: 'present_user', bypassApprovals: true, actionCaller: { kind: 'host' } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'quota_exceeded', error: 'quota_exceeded', effectAttempted: false,
        details: { budget, limitBytes: 100, usedBytes: 120 } });
    await expect(store.create({ header: { title: 'Note' }, body: 'content' })
      .catch((error: unknown) => normalizeActionExecutorThrownError(error)))
      .resolves.toMatchObject({ errorCode: 'quota_exceeded', error: 'quota_exceeded',
        details: { budget, limitBytes: 100, usedBytes: 120 } });
  });

  it('does not promote malformed quota details into a typed create refusal', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockResolvedValueOnce({ status: 413, data: {
      error: 'quota_exceeded', budget: 'foreign', limitBytes: 100, usedBytes: 120,
    } });
    await expect(store.create({ header: {}, body: 'content' })).rejects.toMatchObject({ code: 'create_failed' });
  });

  it('preserves typed quota details on writes and reads the configured Artifact limit in the storage inventory', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const quota = { error: 'quota_exceeded', budget: 'account', limitBytes: 100, usedBytes: 120 };
    mockPost.mockResolvedValueOnce({ status: 413, data: quota });
    await expect(store.create({ header: {}, body: 'content' })).rejects.toMatchObject({ code: 'quota_exceeded',
      details: { budget: 'account', limitBytes: 100, usedBytes: 120 } });
    const inventory = { totalBytes: 100, artifactLimitBytes: 100, unmeasuredKinds: [],
      byKind: { artifacts: 80, pluginArtifacts: 20, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 } };
    mockGet.mockResolvedValueOnce({ status: 200, data: inventory });
    await expect(store.storageInventory()).resolves.toEqual(inventory);
  });

  it('preserves the operator reason when a Home refuses a binary Artifact write', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockResolvedValueOnce({ status: 503, data: {
      error: 'private_storage_unavailable', reason: 's3_private_bucket_missing',
    } });
    await expect(store.create({ header: { title: 'Binary' }, binary: { bytes: Uint8Array.of(1), mime: 'application/octet-stream' } }))
      .rejects.toMatchObject({ code: 'private_storage_unavailable', details: { reason: 's3_private_bucket_missing' } });
  });

  it('creates plain content from Account mode without probing older server support', async () => {
    const store = createCredentialedAccountArtifactStore({ token: 'token', encryption: null });
    mockGet.mockImplementation(async (url: string) => {
      if (!url.endsWith('/v1/account/encryption')) throw new Error('unexpected_server_probe');
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    });
    mockPost.mockResolvedValueOnce({ status: 200, data: { id: 'artifact-1', headerVersion: 1, bodyVersion: 1 } });
    await expect(store.create({ artifactId: 'artifact-1', header: { title: 'Note' }, body: 'note' }))
      .resolves.toMatchObject({ artifactId: 'artifact-1' });
  });

  it('preserves current create revisions and rejects incomplete create/update acknowledgements', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const input = { artifactId: 'artifact-1', header: { title: 'Note' }, body: 'note' };
    mockPost.mockResolvedValueOnce({ status: 200, data: { id: 'artifact-1', headerVersion: 7, bodyVersion: 9 } });
    await expect(store.create(input)).resolves.toMatchObject({ revision: { headerVersion: 7, bodyVersion: 9 } });
    mockPost.mockResolvedValueOnce({ status: 200, data: { id: 'artifact-1' } });
    await expect(store.create(input)).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    mockPost.mockResolvedValueOnce({ status: 200, data: { id: 'different-artifact', headerVersion: 1, bodyVersion: 1 } });
    await expect(store.create(input)).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    mockGet.mockResolvedValueOnce({ status: 200, data: { id: 'artifact-1', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent(input.header), body: encodePlainArtifactStoredContent({ body: input.body }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 7, bodyVersion: 9, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockResolvedValueOnce({ status: 200, data: { success: true } });
    await expect(store.update({ ...input, expectedRevision: { headerVersion: 7, bodyVersion: 9 } }))
      .rejects.toMatchObject({ code: 'artifact_content_unavailable' });
  });

  it('rejects malformed Artifact transport versions instead of manufacturing numeric currentness', async () => {
    const store = createAccountArtifactStore({
      credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
    });
    mockGet.mockResolvedValueOnce({ status: 200, data: {
      id: 'artifact-1',
      header: 'ignored',
      headerVersion: '1',
      body: 'ignored',
      bodyVersion: 1,
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      seq: 1,
      createdAt: 1,
      updatedAt: 1,
    } });

    await expect(store.read('artifact-1')).rejects.toMatchObject({ code: 'artifact_read_invalid' });
  });

  it.each([[403, 'present_user_required'], [503, 'artifact_content_unavailable']] as const)(
    'preserves trim refusal %s %s', async (status, code) => {
      const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
        getAccountEncryptionMode: async () => 'plain' });
      mockDelete.mockResolvedValueOnce({ status, data: { error: code } });
      await expect(store.trimRevisions('artifact-1')).rejects.toMatchObject({ code,
        ...(status === 403 ? { effectAttempted: false } : {}) });
    },
  );

  it('passes cancellation through Artifact delete without inventing a revision precondition', async () => {
    const store = createAccountArtifactStore({
      credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
    });
    const signal = new AbortController().signal;
    mockDelete.mockResolvedValueOnce({ status: 200, data: {} });

    await expect(store.delete('artifact-1', { signal })).resolves.toEqual({ ok: true });
    expect(mockDelete).toHaveBeenCalledWith(expect.stringContaining('/v1/artifacts/artifact-1'), expect.objectContaining({ signal }));
    expect(mockDelete.mock.calls[0]?.[1]).not.toHaveProperty('data');
  });

  it('carries an explicit deletion revision to the atomic Artifact owner and reports conflicts', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockDelete.mockResolvedValueOnce({ status: 409, data: { error: 'version-mismatch' } });
    await expect(store.delete('artifact-1', { expectedRevision: { headerVersion: 2, bodyVersion: 4 } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(mockDelete).toHaveBeenCalledWith(expect.stringContaining('/v1/artifacts/artifact-1/revision/2/4'), expect.any(Object));
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('refuses plain Artifact content under persisted E2EE Account mode before disclosure or update', async () => {
    const store = createAccountArtifactStore({
      credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'e2ee',
    });
    mockGet.mockResolvedValue({ status: 200, data: {
      id: 'artifact-1', header: encodePlainArtifactStoredContent({ kind: 'role.v1' }),
      body: encodePlainArtifactStoredContent({ body: 'private role' }),
      headerVersion: 1, bodyVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      seq: 1, createdAt: 1, updatedAt: 1,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
    } });
    await expect(store.read('artifact-1')).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    await expect(store.update({ artifactId: 'artifact-1', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'role.v1' }, body: 'changed' })).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('opens previously-disclosed plain hosted deployment Artifacts on an E2EE Account while still refusing non-deployment plain Artifacts and plain updates (ODEPLOY-FIX-W3B-VERIF-PURPOSE)', async () => {
    const store = createAccountArtifactStore({
      credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'e2ee',
    });
    const hostedEnvRow = {
      id: 'hosted-env-1',
      header: encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'PagesM1' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, definition: { kind: 'repository' } }) }),
      headerVersion: 1, bodyVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      seq: 1, createdAt: 1, updatedAt: 1,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
    };
    mockGet.mockResolvedValueOnce({ status: 200, data: hostedEnvRow });
    await expect(store.read('hosted-env-1')).resolves.toMatchObject({
      artifactId: 'hosted-env-1',
      header: { kind: 'deployment-environment.v1', title: 'PagesM1' },
    });
    mockGet.mockResolvedValueOnce({ status: 200, data: hostedEnvRow });
    await expect(store.read(hostedEnvRow.id, { allowHostedDeploymentRead: false }))
      .rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    // Updates to a plain hosted deployment Artifact on an E2EE Account still refuse plain writes.
    mockGet.mockResolvedValueOnce({ status: 200, data: hostedEnvRow });
    await expect(store.update({ artifactId: 'hosted-env-1', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment-environment.v1', title: 'Changed' }, body: '{}' })).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    expect(mockPost).not.toHaveBeenCalled();
    // Non-deployment plain Artifacts on an E2EE Account must still be refused even if server projects encryptionMode: 'plain'.
    mockGet.mockResolvedValueOnce({ status: 200, data: {
      ...hostedEnvRow, id: 'plain-role-1',
      header: encodePlainArtifactStoredContent({ kind: 'role.v1', title: 'Downgraded' }),
    } });
    await expect(store.read('plain-role-1')).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
  });

  it.each(['plain', 'e2ee'] as const)('uses the admitted %s mode for execution of a saved Workflow', async mode => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => mode });
    const row = { id: 'personal-workflow', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }),
      body: encodePlainArtifactStoredContent({ body: 'saved' }),
      headerVersion: 1, bodyVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockResolvedValueOnce({ status: 200, data: row });
    const result = store.read(row.id, { allowHostedDeploymentRead: false });
    if (mode === 'e2ee') await expect(result).rejects.toMatchObject({ code: 'artifact_account_mode_mismatch' });
    else await expect(result).resolves.toMatchObject({ artifactId: row.id, body: 'saved' });
  });

  it('uses the resource owner mode and retains shared access when a keyless viewer opens a plain grant', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'e2ee' });
    const row = { id: 'shared-1', ownerAccountId: 'other-owner', access: 'edit', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }), body: encodePlainArtifactStoredContent({ body: 'shared' }),
      headerVersion: 1, bodyVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 1 };
    mockGet.mockResolvedValueOnce({ status: 200, data: row });
    await expect(store.read('shared-1', { allowHostedDeploymentRead: false })).resolves.toMatchObject({ artifactId: 'shared-1', ownerAccountId: 'other-owner', access: 'edit', body: 'shared' });
    mockGet.mockResolvedValueOnce({ status: 200, data: [row] });
    await expect(store.list()).resolves.toMatchObject({ items: [{ artifactId: 'shared-1', ownerAccountId: 'other-owner', access: 'edit' }] });
  });

  it('opens actual 0.2 Artifact writer bytes through current authenticated read, list, and restore projections', async () => {
    // Produced by the clean sibling at 17ba05df68d4d3d4cad1c1241b58e63805db37ed:
    // apps/cli/src/api/encryption.ts encryptWithDataKeyAndNonce and Protocol's
    // serializedJsonValue.ts, boxBundle.ts, encryptedDataKeyEnvelopeV1.ts.
    const dataEncryptionKey = 'AKwBsiCehjVPuFMje13g9PqxPH/L9DOmHAGTaWF/7PELBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEFp2vL9F4qtFp456Ip/CLBk3sduq0hPJdydpvcpyDvxcC/u5pBQ8RJx6w/6IzrX2B';
    let row = { id: 'retained-0.2', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
      header: 'AAEBAQEBAQEBAQEBAQ3D1uj43px+uLGuchVFGVDEkm6RfN1IfDZnIg4T0WCK4Ih8wul2qaIqCzhu40TM8/10hyBxnIk+zjfCKuxZp+HAkzJVLPYUHU1qOQ7EUGS6LvI+dmsnbtYcvYynDW3Ibd9W',
      body: 'AAICAgICAgICAgICAmGWtlgzisVXczX05IfwpRumehKfFPxZ26hckiVv9O1CoOzi80adELG3z4GDttWiQ8EdZyWk1R/XZ7VZ/aIRpitcie/cum50+I58YJfP2KxJGI0nuiw2TLYejO/u6/bxTVjAoaQIdw==',
      dataEncryptionKey, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: { type: 'dataKey',
      publicKey: decodeBase64('Xf7dO2vUf2+ijuFdlp1bsOpTd01Ii9r53xxuASSz7yI='), machineKey: new Uint8Array(32).fill(3) } },
      getAccountEncryptionMode: async () => 'e2ee' });
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/recipients')
      ? { artifactId: row.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [] }
      : /\/revisions(?:\/\d+)?$/.test(url) ? artifactRevisionHttpData(url, { revisions: [{ bodyVersion: 1, body: row.body, createdAt: 1, sizeBytes: 50 }], retentionCount: 10 })
        : url.endsWith('/v1/artifacts') ? [row] : row }));
    await expect(store.read(row.id)).resolves.toMatchObject({ header: { title: '0.2 note' }, body: 'retained note', access: 'owner' });
    await expect(store.list()).resolves.toMatchObject({ items: [{ header: { title: '0.2 note' }, ownerAccountId: 'owner', access: 'owner' }] });
    mockPost.mockImplementationOnce(async (_url: string, input: Record<string, unknown>) => {
      if (typeof input.header !== 'string') throw new Error('missing encoded restore header');
      row = { ...row, header: input.header, headerVersion: 2, bodyVersion: 2 };
      return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    await expect(store.revisions.restore({ artifactId: row.id, bodyVersion: 1,
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } })).resolves.toMatchObject({ ok: true });
    await expect(store.read(row.id)).resolves.toMatchObject({ header: { title: '0.2 note' }, body: 'retained note',
      revision: { headerVersion: 2, bodyVersion: 2 } });
  });

  it('creates an encrypted item for the Team it names, with its members’ keys, and never settles for a personal one', async () => {
    const ownerSecret = randomBytes(32), memberSecret = randomBytes(32);
    const member = await createArtifactOwnerRecipientFixture({ homeId: SEALING_HOME_ID, accountId: 'member', accountSecret: memberSecret });
    const memberPublic = x25519.getPublicKey(memberSecret), signingSecret = randomBytes(32), signingPublic = ed25519.getPublicKey(signingSecret);
    const store = createAccountArtifactStore({ credentials: ownerCredentials('e2ee', ownerSecret), getAccountEncryptionMode: async () => 'e2ee' });
    const readPaths: string[] = [];
    mockGet.mockImplementation(async (url: string) => {
      readPaths.push(new URL(url).pathname + new URL(url).search);
      return { status: 200, data: { teamId: 'team-1', recipients: [{ recipientAccountId: 'member',
        contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(member.signedXWingRecipient.binding).bindingFingerprint, ...member,
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null, contentKey: { status: 'available',
          accountSigningPublicKey: Buffer.from(signingPublic).toString('hex'), contentPublicKey: encodeBase64(memberPublic),
          contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
            accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: memberPublic })) } }] } };
    });
    const owner = { kind: 'team', teamId: 'team-1' } as const;
    const acknowledge = (stored: object) => mockPost.mockImplementationOnce(async (_url: string, input: { id: string }) => ({ status: 200,
      data: { id: input.id, headerVersion: 1, bodyVersion: 1, ...stored } }));
    acknowledge({ owner, access: 'admin', canManageGrants: true, canDelete: true });
    await store.create({ owner, header: { kind: 'markdown', title: 'Team page' }, body: 'Team text' });
    const wire = mockPost.mock.calls[0]?.[1];
    expect(readPaths).toEqual(['/v1/artifacts/access/create-recipients?teamId=team-1']);
    expect(wire).toMatchObject({ owner, recipientKeyEnvelopes: [{ recipientAccountId: 'member' }] });
    expect(wire).not.toHaveProperty('provenanceDataEncryptionKey');
    const memberKey = await openEnvelopeAs(deviceCustody(memberSecret), wire.recipientKeyEnvelopes[0].encryptedDataKey);
    expect(decryptWithDataKey(decodeBase64(wire.body), memberKey!)).toMatchObject({ body: 'Team text' });

    acknowledge({ ownerAccountId: 'owner', access: 'owner' });
    await expect(store.create({ owner, header: { title: 'Kept personal' }, body: 'text' })).rejects.toMatchObject({ code: 'artifact_owner_mismatch' });
  });

  it('tells a member who may not create for the Team why, instead of a bare failure', async () => {
    const { normalizeActionExecutorThrownError } = await import('@happier-dev/protocol/actions/executor/resultProjection');
    const store = createAccountArtifactStore({ credentials: ownerCredentials('e2ee', randomBytes(32)), getAccountEncryptionMode: async () => 'e2ee' });
    mockGet.mockResolvedValue({ status: 403, data: { error: 'artifact_access_forbidden' } });
    const refused = await store.create({ owner: { kind: 'team', teamId: 'team-1' }, header: { title: 'Team page' }, body: 'text' }).catch((error: unknown) => error);
    expect(normalizeActionExecutorThrownError(refused)).toMatchObject({ errorCode: 'artifact_access_forbidden' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each(['credentialed', 'signed content-only'] as const)('prepares a late Team recipient through the fenced envelope writer (%s)', async custody => {
    const viewerSecret = randomBytes(32);
    const viewerPublic = x25519.getPublicKey(viewerSecret);
    const recipientSecret = randomBytes(32);
    const recipientPublic = x25519.getPublicKey(recipientSecret);
    const signingSecret = randomBytes(32);
    const signingPublic = ed25519.getPublicKey(signingSecret);
    const dataKey = randomBytes(32);
    const callerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: viewerPublic, randomBytes }));
    const ownerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: recipientPublic, randomBytes }));
    const lateMember = await createArtifactOwnerRecipientFixture({ homeId: SEALING_HOME_ID, accountId: 'late-member', accountSecret: recipientSecret });
    const fingerprint = projectVerifiedOtherResourceRecipientV1(lateMember.signedXWingRecipient.binding).bindingFingerprint;
    const encryption = { type: 'dataKey' as const, publicKey: viewerPublic, machineKey: viewerSecret };
    homeNamesItself();
    // A signed content-only invocation gets its Home from the admitted root (requesterAccountActionProjection).
    const store = createAccountArtifactStore({ ...(custody === 'credentialed' ? { credentials: { token: accountToken('viewer'), encryption } }
      : { serverIdentityId: SEALING_HOME_ID, accountContent: { accountId: 'viewer', encryption } }),
      getAccountEncryptionMode: async () => 'e2ee' });
    mockGet.mockImplementation(async (url: string) => url.endsWith('/recipients') ? { status: 200, data: {
      artifactId: 'shared-1', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'e2ee', dataEncryptionKey: ownerEnvelope,
      callerDataEncryptionKey: callerEnvelope, recipients: [{ recipientAccountId: 'late-member', contentPublicKeyFingerprint: fingerprint, ...lateMember,
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null, contentKey: { status: 'available',
          accountSigningPublicKey: Buffer.from(signingPublic).toString('hex'), contentPublicKey: encodeBase64(recipientPublic),
          contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: recipientPublic })) } }],
    } } : { status: 200, data: { id: 'shared-1', ownerAccountId: 'owner', access: 'edit', encryptionMode: 'e2ee',
      header: encodeBase64(encryptWithDataKey({ kind: 'role.v1', sealedFor: { artifactId: 'shared-1', teamId: 'team-1' } }, dataKey)), body: encodeBase64(encryptWithDataKey({ body: 'role' }, dataKey)),
      dataEncryptionKey: callerEnvelope, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } });
    mockPost.mockResolvedValue({ status: 200, data: { appliedRecipientAccountIds: ['late-member'], skippedRecipientAccountIds: [] } });
    const authorizationHeaders = vi.fn<ArtifactRequestAuthorizationHeaders>(async () => ({ 'x-invocation-proof': 'captured-proof' }));
    if (custody === 'signed content-only') {
      await expect(store.read('shared-1')).rejects.toMatchObject({ code: 'artifact_authorization_required' });
      expect(mockGet).not.toHaveBeenCalled();
    }
    await expect(store.read('shared-1', { authorizationHeaders })).resolves.toMatchObject({ body: 'role', access: 'edit' });
    // The person's own record and key state are read with the computer's ordinary sign-in, not with the Artifact's proof.
    const artifactReads = mockGet.mock.calls.filter(([url]) => String(url).includes('/v1/artifacts'));
    expect(artifactReads.length).toBeGreaterThan(0);
    for (const [, config] of artifactReads) expect(config.headers).toEqual({ 'x-invocation-proof': 'captured-proof' });
    expect(mockPost.mock.calls[0]?.[2].headers).toEqual({ 'x-invocation-proof': 'captured-proof' });
    const request = mockPost.mock.calls[0]?.[1];
    expect(authorizationHeaders).toHaveBeenCalledWith({ method: 'GET', path: '/v1/artifacts/shared-1/access/recipients' });
    expect(authorizationHeaders).toHaveBeenCalledWith({ method: 'POST', path: '/v1/artifacts/shared-1/access/key-envelopes', body: request });
    expect(request.expectedDataEncryptionKey).toBe(ownerEnvelope);
    expect(request.recipientKeyEnvelopes).toHaveLength(1);
    expect(await openEnvelopeAs(deviceCustody(recipientSecret), request.recipientKeyEnvelopes[0].encryptedDataKey)).toEqual(new Uint8Array(dataKey));

    if (custody === 'signed content-only') return; // This invocation owns current signed reads, not the separate history API.

    // A key-holder opening history must deliver the same key to a late member,
    // even when it does not open the current Artifact through read().
    const readCurrent = mockGet.getMockImplementation();
    if (!readCurrent) throw new Error('missing HTTP fixture');
    mockGet.mockImplementation(async (url: string) => url.endsWith('/revisions') ? { status: 200, data: {
      revisions: [{ bodyVersion: 1, body: encodeBase64(encryptWithDataKey({ body: 'prior role' }, dataKey)), createdAt: 1, sizeBytes: 20 }], retentionCount: 10,
    } } : readCurrent(url));
    mockPost.mockClear();
    await expect(store.revisions.list({ artifactId: 'shared-1' }))
      .resolves.toMatchObject({ revisions: [{ body: 'prior role' }] });
    const revisionRecipient = mockPost.mock.calls[0]?.[1]?.recipientKeyEnvelopes?.[0];
    expect(revisionRecipient).toMatchObject({ recipientAccountId: 'late-member' });
    expect(await openEnvelopeAs(deviceCustody(recipientSecret), revisionRecipient.encryptedDataKey)).toEqual(new Uint8Array(dataKey));
  });

  it('checks one recipient census after a successful encrypted grant Action', async () => {
    const machineKey = randomBytes(32);
    const publicKey = x25519.getPublicKey(machineKey);
    const dataKey = randomBytes(32);
    const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: publicKey, randomBytes,
    }));
    const store = createAccountArtifactStore({
      credentials: { token: 'token', encryption: { type: 'dataKey', publicKey, machineKey } },
      getAccountEncryptionMode: async () => 'e2ee',
    });
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const principal = { kind: 'account', accountId: 'viewer' } as const;
    const grant = { principal, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Viewer' } };
    const receipt = { artifactId, ownerAccountId: 'owner', access: 'owner', grants: [grant], changed: true };
    const bodyPath = `/v1/artifacts/${artifactId}`;
    const censusPath = `${bodyPath}/access/recipients`;
    const effects: string[] = [];
    mockGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      effects.push(path);
      if (path === censusPath) return { status: 200, data: {
        artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: envelope, callerDataEncryptionKey: envelope,
        recipients: [{ recipientAccountId: 'viewer', contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
          contentPublicKeyFingerprint: null, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
      } };
      if (path !== bodyPath) throw new Error(`Unexpected Artifact read: ${path}`);
      return { status: 200, data: { id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
        publicAudience: 'none', dataEncryptionKey: envelope, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        header: encodeBase64(encryptWithDataKey({ kind: 'workflow-definition.v1', definitionId: artifactId, sealedFor: { artifactId },
          revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Workflow' } }, dataKey)),
        body: encodeBase64(encryptWithDataKey({ body: 'definition' }, dataKey)),
      } };
    });
    mockPut.mockImplementation(async (url: string) => {
      effects.push(new URL(url).pathname);
      return { status: 200, data: receipt };
    });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
      artifactAccessAction: createArtifactAccessActionsV1({ read: store.read, transport: { ...store.accessGrants,
        set: (input, signal, shares) => store.accessGrants.set(input, signal, shares ? { shares } : {}),
        remove: (input, signal, shares) => store.accessGrants.remove(input, signal, shares ? { shares } : {}) } }),
    });
    const result = await executor.execute('artifact.access.grants.set', { artifactId, principal, accessLevel: 'view' },
      { surface: 'cli', serverId: 'home', authority: 'present_user',
        presentUserConfirmation: { actionId: 'artifact.access.grants.set' },
      });
    if (!result.ok) throw new Error(`Grant refused: ${result.errorCode} (${effects.join(', ')})`);
    expect(result.result).toMatchObject(receipt);
    expect(effects.filter(path => path === censusPath)).toEqual([censusPath]);
    expect(effects.indexOf(censusPath)).toBeGreaterThan(effects.indexOf(`${bodyPath}/access/grants`));
  });
});
