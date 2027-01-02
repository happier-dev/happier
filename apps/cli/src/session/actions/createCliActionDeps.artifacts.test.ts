import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createDaemonApprovalExecutionAuthorizationPreparer } from '@/daemon/externalActions/approvalExecutionAuthorization';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createAdmittedRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { rememberRequesterActionChoices } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1, verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { CrewArtifactV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import type { CrewActionIdV1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { bindHostedSessionId, bindHostedSessionWorkspaceSource, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildSessionCreationCorrespondence } from '@/session/shared/sessionCreationCorrespondence';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { createActionExecutor, decideApprovalRequestTransition, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER, ArtifactBlobWriteV1Schema, ApprovalRequestV2Schema, FeaturesResponseSchema, readLegacyRolesV1, type ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol';
import { buildHomeHubArtifactIdV1, HOME_HUB_ARTIFACT_KIND_V1, HomeHubLayoutV1Schema } from '@happier-dev/protocol/home';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetSurfaceArtifactV1';
import { BUILTIN_WIDGET_DESCRIPTORS_V1, buildWidgetDefinitionArtifactHeaderV1, WidgetInstanceActionOutputSchemasV1, type WidgetDefinitionV1 } from '@happier-dev/protocol/widgets';
import { ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { BotTemplateArtifactV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { configuration } from '@/configuration';
import { retainVerifiedExternalActionRequester, type HostAgentIsolationLaunchSnapshot } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { PROJECT_SETUP_SET_ACTION_ID_V1, PROJECT_SETUP_SET_CHILD_ACTION_IDS_V1 as SETUP_CHILD } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { encodeArtifactRevisionDetailsFrameV1, openPlainArtifactRevisionDetailsV1, readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { createArtifactOwnerRecipientFixture, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createCliArtifactActions } from './artifactActions';
import { createCliActionDeps } from './createCliActionDeps';
import { createCliActionExecutor } from './createCliActionExecutor';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createSessionRecordFixture, createCompactSessionListRowFixture, createCompactSessionListQueryResponseFixture, createSessionReadBatchResponseFixture } from '@/testkit/backends/sessionFixtures';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { cmdSessionActionsExecute } from '@/cli/commands/session/actions/execute';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import type { ActionId, ActionExecuteResult, ApprovalRequestV2 } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { emptyPromptLibraryRecordV1, loadPromptLibraryCatalogV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ARTIFACT_HTML_BUNDLE_MIME_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import tweetnacl from 'tweetnacl';
import { DOC_EDIT_PROPOSAL_HTTP_PATHS_V1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { DiscussionMessageRefV1Schema } from '@happier-dev/protocol/discussions/messageRefs';
import { AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ArtifactReadBatchInputV1Schema, ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, STORAGE_INVENTORY_READ_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import {
  encodeBase64,
  encryptWithDataKey,
} from '@/api/encryption';
import type { StoredCredentials } from '@/persistence';
import { prepareApiTokenDeploymentAccountProjection, projectRequesterAccountActionAuthorization, readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { apiTokenEncryptionAccessRequired, retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { requesterAccountEncryptionMode } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { REPORT_SNAPSHOT_RENDER_PATH_V1 } from '@happier-dev/protocol/reports/reportRenderV1';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), request: vi.fn(), isCancel: () => false }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), actual.default, http) };
});
const machineTransport = vi.hoisted(() => ({ exact: vi.fn() }));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(), callExactMachineRpc: machineTransport.exact,
}));

it('routes a Home Workflow copy refresh through the Home Artifact store', async () => {
  http.get.mockReset().mockResolvedValue({ status: 404, data: {} });
  try {
    const store = createAccountArtifactStore({
      credentials: { token: 'owner-token', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
    });
    const refreshDesignCloudPublication = vi.fn(async () => ({ publicShare: { id: 'cloud-link' } }));
    const execute = createCliArtifactActions({
      store, beforeDelete: async () => {}, resolvePublishCaller: async () => null, refreshDesignCloudPublication,
    });
    const args = {
      actionId: 'artifact.public_link.update',
      context: { surface: 'cli' },
      input: { artifactId: 'workflow', shareId: 'home-link', refreshContent: true },
    } as const;

    await expect(execute({ ...args, input: { ...args.input, cloudDestination: {
      endpoint: 'https://cloud.example.test', serverIdentityId: 'cloud', accountId: 'owner',
    } } })).resolves.toEqual({ publicShare: { id: 'cloud-link' } });
    await expect(execute(args)).resolves.toMatchObject({ ok: false, errorCode: 'artifact_not_found' });
    expect(http.get).toHaveBeenCalledWith(expect.stringContaining('/workflow'), expect.anything());
  } finally {
    http.get.mockReset();
  }
});

const openCreatedDetails = (written: Readonly<Record<string, unknown>>) => openPlainArtifactRevisionDetailsV1({
  artifactId: String(written.id), bodyVersion: 1, provenance: String(written.provenance) });

describe('Account Artifact Actions through the real CLI host composition', () => {
  let root: string;
  const artifactId = '11111111-1111-4111-8111-111111111111';
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cli-artifact-actions-'));
    await mkdir(join(root, 'workspace'));
    http.get.mockReset(); http.post.mockReset(); http.put.mockReset(); http.delete.mockReset(); http.request.mockReset();
    http.request.mockImplementation(async ({ method, url }: { method: string; url: string }) => {
      if (method === 'GET' && new URL(url).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      throw new Error(`unexpected_request:${method}:${new URL(url).pathname}`);
    });
    machineTransport.exact.mockReset();
    // Machine identity is persistent machine-local configuration, a system boundary.
    await updateMachineRegistration(() => ({ machineId: 'local-machine', accountId: 'owner' }));
  });
  afterEach(async () => { clearActiveAccountSettingsSnapshot(); vi.restoreAllMocks(); vi.unstubAllGlobals(); await rm(root, { recursive: true, force: true }); });
  function deps(onPublicLinkIssued?: (link: ArtifactPublicLinkIssuedV1) => void) {
    return createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      onPublicLinkIssued,
      sessionId: 'session', mode: 'plain', ctx: null,
      rawSession: { machineId: 'local-machine', path: join(root, 'workspace'),
        metadata: JSON.stringify({ machineId: 'local-machine', path: join(root, 'workspace') }) } });
  }
  function requesterArtifactFixture(actionId: typeof REPORTS_BOARD_DIGEST_ACTION_ID_V1 | typeof REVIEW_NEW_ROUND_ACTION_ID_V1) {
    const accountId = 'artifact-requester';
    const custodianAccountId = 'daemon-owner';
    const serverIdentityId = 'srv_requester-home';
    const serverHttpBaseUrl = 'https://requester-home.test';
    const target = { kind: 'machine' as const, machineId: 'local-machine' };
    const credential = { accountId, principalId: accountId, credentialId: '33333333-3333-4333-8333-333333333333',
      grant: API_TOKEN_FULL_GRANT_V1 };
    let refused = false;
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'requester-root-proof', binding: {
      ...credential, accountEncryptionMode: 'plain', serverIdentityId, machineId: target.machineId,
      custodianAccountId, installationId: 'installation', actionId, requestId: 'artifact-request', requestEnvelopeDigest: 'd'.repeat(43), target,
    }, requesterHttpProjection: { accountId, serverId: 'home', serverIdentityId, serverHttpBaseUrl,
      accountEncryptionMode: 'plain', isCurrent: async () => true,
      createRequestHeaders: async request => {
        expect(request.effectActionId).toBe(actionId);
        return refused ? null : { 'x-test-requester': accountId, [requesterAccountEncryptionMode]: 'plain' };
      } } };
    const assertRequester = (headers?: Record<string, string>) => {
      expect(headers?.['x-test-requester']).toBe(accountId);
      expect(headers?.Authorization).toBeUndefined();
    };
    const fetchBoundary = vi.fn<typeof fetch>(async () => Response.json({ features: {}, capabilities: {} }));
    vi.stubGlobal('fetch', fetchBoundary);
    const rows = new Map<string, Record<string, unknown> & { bodyVersion: number; headerVersion: number }>();
    http.get.mockImplementation(async (url: string, config) => {
      assertRequester(config?.headers);
      expect(new URL(url).pathname).toBe(`/v1/artifacts/${artifactId}`);
      const row = rows.get(artifactId);
      return row ? { status: 200, data: row } : { status: 404 };
    });
    http.post.mockImplementation(async (url: string, body, config) => {
      assertRequester(config?.headers);
      const path = new URL(url).pathname;
      if (path === REPORT_SNAPSHOT_RENDER_PATH_V1) {
        expect(rows.has(body.artifactId)).toBe(true);
        return { status: 200, data: { html: '<p>Private Board</p>', attachments: [] } };
      }
      const mutation = readCarrierMutation(body);
      const isCreate = path === '/v1/artifacts';
      const id = isCreate ? mutation.id : artifactId;
      if (typeof id !== 'string') throw new Error('Artifact mutation must carry an id');
      if (!isCreate) expect(path).toBe(`/v1/artifacts/${id}`);
      const previous = rows.get(id);
      const version = (previous?.bodyVersion ?? 0) + 1;
      const row = { ...previous, ...mutation, id, ownerAccountId: accountId, access: 'owner',
        encryptionMode: 'plain', publicAudience: 'none', seq: version, createdAt: 1, updatedAt: version,
        headerVersion: version, bodyVersion: version };
      rows.set(id, row);
      return { status: 200, data: { ...row, success: true } };
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: custodianAccountId })).toString('base64url')}.signature`;
    const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain',
      ctx: null, serverId: 'home', serverIdentityId, serverHttpBaseUrl });
    const context = { surface: 'agent', authority: 'account_automation', approvedActionReplay: {},
      externalActionExecutionAuthorization: authorization, externalActionTarget: target } satisfies ActionExecutorContext;
    return { authorization, credential, host, context, rows, serverHttpBaseUrl, executor: createActionExecutor(host),
      refuseHeaders: () => { refused = true; },
      httpRequestCount: () => [http.get, http.post, http.put, http.delete, http.request, fetchBoundary]
        .reduce((count, boundary) => count + boundary.mock.calls.length, 0) };
  }

  it('refuses a Board Digest before HTTP when the requester’s headers are unavailable', async () => {
    const actionId = REPORTS_BOARD_DIGEST_ACTION_ID_V1;
    const f = requesterArtifactFixture(actionId);
    const board = WorkBoardV1Schema.parse({ id: artifactId, name: 'Private Board',
      source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false, widgets: [] });
    const custody = await prepareApiTokenDeploymentAccountProjection(f.authorization);
    if (!custody) throw new Error('Missing Board requester custody');
    try {
      const store = readRequesterDeploymentArtifactStore(f.authorization);
      if (!store) throw new Error('Missing Board requester store');
      await runWithServerHttpBaseUrl(f.serverHttpBaseUrl, () => store.create({
        artifactId, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board),
        authorizationHeaders: async () => ({ 'x-test-requester': f.credential.accountId }),
      }));
      const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
      try {
        const input = { boardId: artifactId, channels: [] };
        await expect(f.executor.execute(actionId, input, f.context)).resolves.toMatchObject({
          ok: true, result: { artifactId: expect.any(String), attemptedChannels: 0, deliveredChannels: 0 },
        });
        expect(f.rows.size).toBe(2);

        const previous = new Map(f.rows);
        const requestCount = f.httpRequestCount();
        f.refuseHeaders();
        const result = await f.executor.execute(actionId, input, f.context);
        expect.soft(result).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
        expect.soft(f.httpRequestCount()).toBe(requestCount);
        expect(f.rows).toEqual(previous);
      } finally { await runtime.dispose(); }
    } finally { custody.dispose(); }
  });

  it('refuses a Review round save before HTTP when the requester’s headers are unavailable', async () => {
    const actionId = REVIEW_NEW_ROUND_ACTION_ID_V1;
    const f = requesterArtifactFixture(actionId);
    const records = f.host.reviewRecords?.(f.context);
    if (!records) throw new Error('Missing Review record owner');
    await records.start({ reviewId: artifactId, title: 'Private Review', subjectKind: 'repository',
      sourceKind: 'direct', reviewerIds: [], startedAt: 1, initialState: 'completed' });
    const input = { reviewId: artifactId };
    await expect(f.executor.execute(actionId, input, f.context)).resolves.toMatchObject({
      ok: true, result: { reviewRound: { reviewId: artifactId, roundOrdinal: 2 } },
    });
    const saved = f.rows.get(artifactId);
    expect(saved).toMatchObject({ bodyVersion: 2 });
    const requestCount = f.httpRequestCount();

    f.refuseHeaders();
    const result = await f.executor.execute(actionId, input, f.context);
    expect.soft(result).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
    const withoutAuthorization = await f.executor.execute(actionId, input, {
      surface: 'agent', authority: 'account_automation', approvedActionReplay: {}, externalActionCredential: f.credential,
    });
    expect(withoutAuthorization).toMatchObject({ ok: false,
      details: { authorizationRefusalReason: 'external_credential_without_authorization' },
    });
    expect.soft(f.httpRequestCount()).toBe(requestCount);
    expect(f.rows.get(artifactId)).toEqual(saved);
  });

  function workspaceArtifactExecutor(host: ReturnType<typeof createCliActionDeps>) {
    // These source-custody fixtures model Account-waived Agent operations, not
    // a CLI confirmation that could override authenticated Session identity.
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'artifact.create': ['agent'], 'artifact.update': ['agent'], 'artifact.publish_from_file': ['agent'],
    } });
    return createActionExecutor({ ...host,
      readActionsSettings: () => settings,
    });
  }
  /** An Artifact sealed before Account seal recipients existed: a V1 PAT's content key still opens it. */
  async function sealRetainedArtifact(input: Readonly<{ accountId: string; machineKey: Uint8Array;
    header: Readonly<Record<string, unknown>>; body: string }>) {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', mode: 'e2ee', credentials: { encryption: {
      type: 'dataKey', machineKey: input.machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(input.machineKey).publicKey } } });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted fixture key');
    return { id: artifactId, ownerAccountId: input.accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
      header: encodeBase64(encryptWithDataKey(input.header, key.dataKey)),
      body: encodeBase64(encryptWithDataKey({ body: input.body }, key.dataKey)), dataEncryptionKey: key.dataEncryptionKey,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  }
  it.each(['plain', 'e2ee'] as const)('links an implementation through the daemon Review store on a %s Account', async mode => {
    const accountId = 'implementation-requester';
    const machineKey = new Uint8Array(32).fill(7);
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials: StoredCredentials = { token, encryption: mode === 'e2ee'
      ? { type: 'dataKey', machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
        contentRoot: deriveAccountContentRootV2(machineKey) }
      : null };
    const recipient = mode === 'e2ee' ? await createArtifactOwnerRecipientFixture({
      homeId: 'srv_review-home', accountId, accountSecret: machineKey,
    }) : undefined;
    const header = { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: artifactId, title: 'Private review' };
    const body = JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
      reviewerIds: [], runs: [] }] });
    const path = `/v1/artifacts/${artifactId}`;
    let provenanceDataEncryptionKey: string | null = null;
    let provenance: string | undefined;
    let stored = mode === 'e2ee' ? await sealRetainedArtifact({ accountId, machineKey, header, body }) : {
      id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: mode, publicAudience: 'none',
      header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    };
    http.get.mockImplementation(async (url: string, config) => {
      expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
      const pathname = new URL(url).pathname;
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode, ...recipient }) };
      }
      if (pathname === `${path}/access/recipients`) return { status: 200, data: {
        artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
        dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey,
        provenanceDataEncryptionKey, callerProvenanceDataEncryptionKey: provenanceDataEncryptionKey, recipients: [],
      } };
      expect(pathname).toBe(path);
      return { status: 200, data: { ...stored, provenanceDataEncryptionKey, provenance } };
    });
    http.post.mockImplementation(async (url: string, wire, config) => {
      expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
      expect(new URL(url).pathname).toBe(path);
      const mutation = readCarrierMutation(wire);
      expect(mutation).toMatchObject({ expectedHeaderVersion: stored.headerVersion, expectedBodyVersion: stored.bodyVersion });
      if (stored.headerVersion === 1) {
        stored = { ...stored, headerVersion: 2 };
        return { status: 200, data: { success: false, error: 'version-mismatch', currentHeaderVersion: 2, currentBodyVersion: 1 } };
      }
      const { header: nextHeader, body: nextBody } = mutation;
      if (typeof mutation.provenanceDataEncryptionKey === 'string') provenanceDataEncryptionKey = mutation.provenanceDataEncryptionKey;
      if (typeof mutation.provenance === 'string') provenance = mutation.provenance;
      if (typeof nextHeader !== 'string' || typeof nextBody !== 'string') throw new Error('Artifact content must be encoded');
      stored = { ...stored, header: nextHeader, body: nextBody, headerVersion: 3, bodyVersion: 2, seq: 2, updatedAt: 2 };
      return { status: 200, data: { success: true, headerVersion: 3, bodyVersion: 2 } };
    });
    const createRecords = () => createCliActionDeps({ token, credentials, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'srv_review-home', serverHttpBaseUrl: 'https://review-home.test',
      admittedAccountEncryptionMode: mode }).reviewRecords!({ surface: 'cli', authority: 'present_user' });
    await createRecords().linkImplementationRun(artifactId, 'implementation');
    expect(await createRecords().read(artifactId)).toMatchObject({
      title: 'Private review', implementationRunIds: ['implementation'], rounds: [{ ordinal: 1, state: 'completed' }],
    });
    if (mode === 'e2ee') expect(stored.header).not.toContain('implementation');
  });

  it('renders a requester agent Session’s private Board on another Account’s Machine and refuses another person', async () => {
    const accountId = 'board-requester';
    const existing = 'daemon-owner';
    const serverIdentityId = 'srv_digest-home';
    const serverHttpBaseUrl = 'https://digest-home.test';
    const machineId = 'local-machine';
    const installationId = 'installation';
    const target = { kind: 'machine' as const, machineId };
    const keyPair = installationKeyPairFixture();
    const actionId = REPORTS_BOARD_DIGEST_ACTION_ID_V1;
    const tokenFor = (id: string) => `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
    const credentials = { token: tokenFor(accountId), encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(41) } };
    const recipient = await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId,
      accountSecret: credentials.encryption.secret });
    const rootFor = (actor: string): ExternalActionExecutionAuthorizationV1 => ({ v: 1, token: `${actor}-digest-root`, binding: {
      accountId: actor, authentication: { kind: 'account', tokenEpoch: 1 }, custodianAccountId: existing,
      serverIdentityId, machineId, installationId, actionId, requestId: `${actor}-digest`,
      requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'e2ee', target,
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: 'default', causalPermissionAuthority: null, requestId: `${actor}-digest` },
      sessionActionSource: { machineId, installationId },
    } });
    const board = WorkBoardV1Schema.parse({ id: artifactId, name: 'Private Board',
      source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false, widgets: [] });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {} })));
    const rows = new Map<string, ReturnType<typeof readCarrierMutation>>();
    const assertRequester = (headers?: Record<string, string>) => {
      if (headers?.Authorization !== undefined) expect(headers.Authorization).toBe(`Bearer ${credentials.token}`);
      else expect(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(rootFor(accountId).token);
    };
    http.get.mockImplementation(async (url: string, config) => {
      assertRequester(config?.headers);
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', ...recipient }) };
      const id = path.split('/')[3] ?? '';
      const row = rows.get(id);
      if (row && path === `/v1/artifacts/${id}`) return { status: 200, data: {
        ...row, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      if (row && path === `/v1/artifacts/${id}/access/recipients`) return { status: 200, data: {
        artifactId: id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null,
        callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null, recipients: [] } };
      throw new Error(`Unexpected digest read ${path}`);
    });
    http.post.mockImplementation(async (url: string, body, config) => {
      assertRequester(config?.headers);
      const path = new URL(url).pathname;
      if (path === REPORT_SNAPSHOT_RENDER_PATH_V1) {
        expect(rows.get(body.artifactId)?.dataEncryptionKey).not.toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        expect(body.oneTimeSnapshot.snapshot.board).toMatchObject({ id: artifactId, name: board.name });
        return { status: 200, data: { html: '<p>Private Board</p>', attachments: [] } };
      }
      expect(path).toBe('/v1/artifacts');
      const row = readCarrierMutation(body);
      expect(typeof row.id).toBe('string');
      rows.set(String(row.id), row);
      return { status: 200, data: { id: row.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const custody = await projectRequesterAccountActionAuthorization({ authorization: rootFor(accountId), serverIdentityId,
      bootstrap: { credentials, serverHttpBaseUrl, isCurrent: async () => true, getBoundSessionId: () => 'requester-session',
        attribution: { serverId: 'home', accountId, machineId, installationId } } });
    // The Machine's Action ingress adds the signed HTTP ports to the custody it admitted.
    const authorization = custody && await projectExternalActionRequesterHttpAuthorization({ authorization: custody,
      serverId: 'home', serverIdentityId, serverHttpBaseUrl, target, installationId, privateKey: keyPair.secretKey,
      rootAdmitted: true, resolvedTargetAdmitted: true });
    if (!authorization) throw new Error('Expected the requester’s admitted custody');
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readRequesterDeploymentArtifactStore(authorization)!.create({
      artifactId, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board),
      authorizationHeaders: async () => ({ Authorization: `Bearer ${credentials.token}` }) }));
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    try {
      const token = tokenFor(existing);
      const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain',
        ctx: null, serverId: 'home', serverIdentityId, serverHttpBaseUrl,
        externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: installationId });
      const context = { surface: 'agent' as const, authority: 'account_automation' as const, approvedActionReplay: {},
        externalActionExecutionAuthorization: authorization, externalActionTarget: target };
      const input = { boardId: artifactId, channels: [], discloseSnapshotToHomeForRender: true };
      const rendered = await createActionExecutor(host).execute(actionId, input, context);
      expect(rendered, JSON.stringify(rendered)).toEqual({
        ok: true, result: { artifactId: expect.any(String), attemptedChannels: 0, deliveredChannels: 0 },
      });
      expect(rows.size).toBe(2);
      const effects = http.post.mock.calls.length;
      const boardReads = () => http.get.mock.calls.filter(([url]) => new URL(url).pathname === `/v1/artifacts/${artifactId}`).length;
      const reads = boardReads();
      expect(reads).toBeGreaterThan(0);
      await expect(host.reportsBoardDigest!({ boardId: artifactId, channels: [] }, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'report_render_disclosure_required' });
      await expect(host.reportsBoardDigest!(input, { ...context, externalActionExecutionAuthorization: rootFor('other-account') }))
        .resolves.toMatchObject({ ok: false, errorCode: 'requester_account_context_unavailable' });
      expect(boardReads()).toBe(reads);
      expect(http.post.mock.calls).toHaveLength(effects);
    } finally { await runtime.dispose(); }
  });

  it('refuses a PAT requester’s Board digest before any Board read when its key cannot seal the snapshot', async () => {
    const accountId = 'board-requester';
    const serverIdentityId = 'srv_digest-home';
    const serverHttpBaseUrl = 'https://digest-home.test';
    const target = { kind: 'machine' as const, machineId: 'local-machine' };
    const tokenId = '33333333-3333-4333-8333-333333333333';
    const machineKey = new Uint8Array(32).fill(17);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentPublicKey = encodeBase64(publicKey);
    const wrappingSecret = new Uint8Array(32).fill(23);
    const actionId = REPORTS_BOARD_DIGEST_ACTION_ID_V1;
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'digest-root', binding: {
      accountId, principalId: accountId, credentialId: tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      accountEncryptionMode: 'e2ee', serverIdentityId, machineId: target.machineId,
      custodianAccountId: 'daemon-owner', installationId: 'installation', actionId,
      requestId: 'digest-request', requestEnvelopeDigest: 'd'.repeat(43), target,
    }, requesterHttpProjection: { accountId, serverId: 'home', serverIdentityId, serverHttpBaseUrl,
      accountEncryptionMode: 'e2ee', isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': accountId }) } };
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context: { serverIdentityId, accountId, tokenId, contentPublicKey },
      wrappingSecret, contentPrivateKey: machineKey, randomBytes: length => new Uint8Array(length).fill(1) });
    http.request.mockResolvedValue({ status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {}, capabilities: {} })));
    const recipient = await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId,
      accountSecret: new Uint8Array(32).fill(41) });
    const board = WorkBoardV1Schema.parse({ id: artifactId, name: 'Private Board',
      source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false, widgets: [] });
    const stored = await sealRetainedArtifact({ accountId, machineKey, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board) });
    http.get.mockImplementation(async (url: string, config) => {
      expect(config?.headers?.Authorization).toBeUndefined();
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', ...recipient }) };
      if (path === `/v1/artifacts/${artifactId}`) return { status: 200, data: stored };
      throw new Error(`Unexpected digest read ${path}`);
    });
    const retire = retainApiTokenDeploymentContentAccess(authorization, { contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url') });
    const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
    try {
      expect(custody).not.toBeNull();
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
      const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain',
        ctx: null, serverId: 'home', serverIdentityId, serverHttpBaseUrl });
      await expect(host.reportsBoardDigest!({ boardId: artifactId, channels: [], discloseSnapshotToHomeForRender: true }, {
        surface: 'agent', authority: 'account_automation', approvedActionReplay: {},
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      })).resolves.toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable' });
      // A Board read leads to its Widget reads, which can bill the person's database.
      expect(http.get.mock.calls.map(([url]) => new URL(url).pathname)).not.toContain(`/v1/artifacts/${artifactId}`);
      expect(http.post).not.toHaveBeenCalled();
    } finally { await runtime.dispose(); custody?.dispose(); retire(); }
  });

  it('opens retained Setup detail for a foreign V1 PAT and refuses to seal new content', async () => {
    const machineKey = new Uint8Array(32).fill(29);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const contentPublicKey = encodeBase64(publicKey);
    const wrappingSecret = new Uint8Array(32).fill(7);
    const keyPair = installationKeyPairFixture();
    const target = { kind: 'machine' as const, machineId: 'local-machine' };
    const tokenId = '22222222-2222-4222-8222-222222222222';
    const accountId = 'setup-requester';
    const custodianAccountId = 'daemon-owner';
    const serverIdentityId = 'srv_setup-home';
    const serverHttpBaseUrl = 'https://setup-home.test';
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'setup-root-proof', binding: {
      accountId, principalId: accountId, credentialId: tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      accountEncryptionMode: 'e2ee', serverIdentityId, machineId: target.machineId,
      custodianAccountId, installationId: 'installation', actionId: PROJECT_SETUP_SET_ACTION_ID_V1,
      requestId: 'setup-decision', requestEnvelopeDigest: 'd'.repeat(43), target,
    }, requesterHttpProjection: { accountId, serverId: 'home', serverIdentityId, serverHttpBaseUrl,
      accountEncryptionMode: 'e2ee', isCurrent: async () => true,
      createRequestHeaders: async () => ({ 'x-test-root': 'setup-key-acquisition' }) } };
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context: { serverIdentityId, accountId, tokenId, contentPublicKey },
      wrappingSecret, contentPrivateKey: machineKey, randomBytes: length => new Uint8Array(length).fill(1) });
    http.request.mockImplementation(async request => {
      expect(request.method).toBe('POST');
      expect(new URL(request.url).pathname).toBe(ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1);
      expect(request.headers).toEqual({ 'x-test-root': 'setup-key-acquisition' });
      return { status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } };
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const recipient = await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId,
      accountSecret: new Uint8Array(32).fill(41) });
    const body = JSON.stringify({ kind: 'project_setup.v1', setupOverrides: { version: 1 } });
    const header = { kind: 'project_setup.v1' };
    const provenance = { savedBy: { kind: 'agent', accountId } };
    const oldKey = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', mode: 'e2ee',
      credentials: { encryption: { type: 'dataKey', machineKey, publicKey } } });
    if (oldKey.mode !== 'e2ee') throw new Error('Expected predecessor key');
    const stored = { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
      header: encodeBase64(encryptWithDataKey(header, oldKey.dataKey)),
      body: encodeBase64(encryptWithDataKey({ body }, oldKey.dataKey)),
      provenance: encodeArtifactRevisionDetailsFrameV1('e2ee', { readers: { t: 'encrypted', c: encodeBase64(encryptWithDataKey(
        { v: 1, artifactId, bodyVersion: 1, part: 'readers', facts: provenance }, oldKey.dataKey)) } }),
      dataEncryptionKey: oldKey.dataEncryptionKey, provenanceDataEncryptionKey: oldKey.dataEncryptionKey,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const assertSigned = (method: string, url: URL, headers: Record<string, string> | undefined,
      effectActionId: typeof SETUP_CHILD.artifactRead | typeof SETUP_CHILD.artifactCreate, body?: unknown) => {
      expect(url.origin).toBe(serverHttpBaseUrl);
      expect(headers?.Authorization).toBeUndefined();
      expect(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      expect(headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(effectActionId);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId,
        target, installationId: 'installation', requestId: 'setup-decision', method, path: `${url.pathname}${url.search}`,
        ...(body === undefined ? {} : { body }), publicKey: keyPair.publicKey,
        signature: headers![EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]! })).toBe(true);
    };
    http.get.mockImplementation(async (url: string, config) => {
      const parsed = new URL(url);
      if (`${parsed.pathname}${parsed.search}` === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) {
        assertSigned('GET', parsed, config?.headers, SETUP_CHILD.artifactCreate);
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', ...recipient }) };
      }
      if (parsed.pathname === `/v1/artifacts/${artifactId}`) {
        assertSigned('GET', parsed, config?.headers, SETUP_CHILD.artifactRead);
        return { status: 200, data: stored };
      }
      throw new Error(`Unexpected setup detail read ${parsed.pathname}`);
    });
    http.post.mockImplementation(async (url: string, body, config) => {
      const parsed = new URL(url);
      if (parsed.pathname !== '/v1/artifacts/read') throw new Error(`Unexpected setup write ${parsed.pathname}`);
      assertSigned('POST', parsed, config?.headers, SETUP_CHILD.artifactRead, body);
      return artifactReadResponse(body, id => id === artifactId ? stored : null);
    });
    const retire = retainApiTokenDeploymentContentAccess(authorization, { contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url') });
    const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
    try {
      expect(custody).not.toBeNull();
      const daemonToken = `header.${Buffer.from(JSON.stringify({ sub: custodianAccountId })).toString('base64url')}.signature`;
      const host = createCliActionDeps({ token: daemonToken, credentials: { token: daemonToken, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverIdentityId, serverHttpBaseUrl,
        externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation' });
      const context = { surface: 'agent' as const, authority: 'account_automation' as const, approvedActionReplay: {},
        externalActionExecutionAuthorization: authorization, externalActionTarget: target };
      await expect(host.artifactAction!({ actionId: SETUP_CHILD.artifactRead, input: { artifactId }, context }))
        .resolves.toMatchObject({ artifact: { artifactId, body, provenance } });
      await expect(host.artifactAction!({ actionId: SETUP_CHILD.artifactCreate, input: { header, body }, context }))
        .resolves.toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable' });
      const uncaptured = { ...authorization };
      await expect(host.artifactAction!({ actionId: SETUP_CHILD.artifactCreate, input: { header, body },
        context: { ...context, externalActionExecutionAuthorization: uncaptured } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'project_requester_authority_unavailable' });
      expect(http.post.mock.calls.map(([url]) => new URL(url).pathname)).not.toContain('/v1/artifacts');
    } finally { custody?.dispose(); retire(); }
  });
  it.each(['view-recipient', 'daemon-owner'])('opens %s’s Artifact inside an admitted contributed Action with the requester’s material', async accountId => {
    // F2: a recipient's pinned Analytics View call runs on the owner's Machine and
    // its plugin reads the View through the nested artifact.get port.
    const machineKey = new Uint8Array(32).fill(31);
    const contentPublicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey);
    const wrappingSecret = new Uint8Array(32).fill(5);
    const keyPair = installationKeyPairFixture();
    const target = { kind: 'machine' as const, machineId: 'local-machine' };
    const tokenId = '44444444-4444-4444-8444-444444444444';
    const serverIdentityId = 'srv_view-home';
    const rootFor = (requester: string): ExternalActionExecutionAuthorizationV1 => ({ v: 1, token: `${requester}-root-proof`, binding: {
      accountId: requester, principalId: requester, credentialId: tokenId, grant: API_TOKEN_FULL_GRANT_V1,
      accountEncryptionMode: 'e2ee', serverIdentityId, machineId: target.machineId,
      custodianAccountId: 'daemon-owner', installationId: 'installation', actionId: 'action.invoke',
      contributedActionId: 'happier.analytics-views/actions/read',
      requestId: `${requester}-view`, requestEnvelopeDigest: 'd'.repeat(43), target,
    }, requesterHttpProjection: { accountId: requester, serverId: 'home', serverIdentityId,
      serverHttpBaseUrl: 'https://view-home.test', accountEncryptionMode: 'e2ee', isCurrent: async () => true,
      createRequestHeaders: async () => ({ 'x-test-root': 'view-key-acquisition' }) } });
    const authorization = rootFor(accountId);
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context: { serverIdentityId, accountId, tokenId, contentPublicKey },
      wrappingSecret, contentPrivateKey: machineKey, randomBytes: length => new Uint8Array(length).fill(1) });
    http.request.mockImplementation(async request => {
      expect(new URL(request.url).pathname).toBe('/v1/auth/api-tokens/encryption-access');
      return { status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } };
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const body = JSON.stringify({ kind: 'analytics_view.v1', marker: 'VIEWER_MARKER' });
    // The viewer's own E2EE View, sealed with the viewer's Account material.
    const stored = await sealRetainedArtifact({ accountId, machineKey, header: { kind: 'analytics_view.v1' }, body });
    const daemonBearerReads: string[] = [];
    const unexpectedReads: string[] = [];
    http.get.mockImplementation(async (url: string, config: { headers?: Record<string, string> } | undefined) => {
      const path = new URL(url).pathname;
      if (config?.headers?.Authorization) daemonBearerReads.push(path);
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
      if (path === `/v1/artifacts/${stored.id}`) return { status: 200, data: stored };
      if (path === `/v1/artifacts/${stored.id}/access/recipients`) return { status: 200, data: {
        artifactId: stored.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey,
        provenanceDataEncryptionKey: null, callerProvenanceDataEncryptionKey: null, recipients: [] } };
      unexpectedReads.push(path);
      throw new Error(`Unexpected View read ${path}`);
    });
    const retire = retainApiTokenDeploymentContentAccess(authorization, { contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url') });
    const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
    try {
      expect(custody).not.toBeNull();
      const daemonToken = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
      const host = createCliActionDeps({ token: daemonToken, credentials: { token: daemonToken, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverIdentityId,
        serverHttpBaseUrl: 'https://view-home.test', externalActionMachineRequestPrivateKey: keyPair.secretKey,
        externalActionMachineInstallationId: 'installation' });
      const context = { surface: 'plugin' as const, authority: 'account_automation' as const,
        externalActionExecutionAuthorization: authorization, externalActionTarget: target };
      const viewed = await host.artifactAction!({ actionId: 'artifact.get', input: { artifactId: stored.id }, context });
      expect(viewed, JSON.stringify({ unexpectedReads, daemonBearerReads })).toMatchObject({ artifact: { artifactId: stored.id, body } });
      // A requester without admitted custody is refused with the typed cause and
      // never served through the installed Account's credential or material.
      const foreign = rootFor('foreign-actor');
      await expect(host.artifactAction!({ actionId: 'artifact.get', input: { artifactId: stored.id },
        context: { ...context, externalActionExecutionAuthorization: foreign } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
      expect(daemonBearerReads).toEqual([]);
    } finally { custody?.dispose(); retire(); }
  });

  it('opens a viewer\'s Artifact for the viewer\'s agent Session on another Account\'s Machine with the Session\'s admitted custody', async () => {
    // F2, agent requester: the viewer's agent Session runs on the owner's shared
    // Machine and its contributed Action reads the View through artifact.get.
    const machineId = 'shared-machine';
    const installationId = 'installation';
    const target = { kind: 'machine' as const, machineId };
    const accountId = 'view-recipient';
    const serverIdentityId = 'srv_view-home';
    const home = 'https://view-home.test';
    const keyPair = installationKeyPairFixture();
    const viewerCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(41) } };
    const recipient = await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId,
      accountSecret: viewerCredentials.encryption.secret });
    const daemonToken = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
    const rootFor = (requester: string): ExternalActionExecutionAuthorizationV1 => ({ v: 1, token: `${requester}-agent-root`, binding: {
      accountId: requester, authentication: { kind: 'account', tokenEpoch: 1 }, custodianAccountId: 'daemon-owner',
      serverIdentityId, machineId, installationId, actionId: 'action.invoke', requestId: `${requester}-agent-view`,
      requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'e2ee', target,
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'viewer-agent-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'viewer-turn', callerPermissionMode: 'default', causalPermissionAuthority: null, requestId: `${requester}-agent-view` },
      sessionActionSource: { machineId, installationId },
    } });
    let stored: ReturnType<typeof readCarrierMutation> | undefined;
    const daemonBearerReads: string[] = [];
    const unexpectedReads: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    http.post.mockImplementation(async (url: string, body) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts');
      stored = readCarrierMutation(body);
      return { status: 200, data: { id: stored.id, headerVersion: 1, bodyVersion: 1 } };
    });
    http.get.mockImplementation(async (url: string, config: { headers?: Record<string, string> } | undefined) => {
      const path = new URL(url).pathname;
      if (config?.headers?.Authorization === `Bearer ${daemonToken}`) daemonBearerReads.push(path);
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', ...recipient }) };
      if (stored && path === `/v1/artifacts/${stored.id}`) return { status: 200, data: {
        ...stored, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      if (stored && path === `/v1/artifacts/${stored.id}/access/recipients`) return { status: 200, data: {
        artifactId: stored.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: stored.dataEncryptionKey, callerDataEncryptionKey: stored.dataEncryptionKey,
        provenanceDataEncryptionKey: stored.provenanceDataEncryptionKey ?? null,
        callerProvenanceDataEncryptionKey: stored.provenanceDataEncryptionKey ?? null, recipients: [] } };
      unexpectedReads.push(path);
      throw new Error(`Unexpected View read ${path}`);
    });
    // The same installed Session custody projection Discuss and Workflows use.
    const authorization = await projectRequesterAccountActionAuthorization({ authorization: rootFor(accountId), serverIdentityId,
      bootstrap: { credentials: viewerCredentials, serverHttpBaseUrl: home, isCurrent: async () => true,
        getBoundSessionId: () => 'viewer-agent-session',
        attribution: { serverId: 'home', accountId, machineId, installationId } } });
    expect(authorization, JSON.stringify({ unexpectedReads })).not.toBeNull();
    const body = JSON.stringify({ kind: 'analytics_view.v1', marker: 'AGENT_VIEWER_MARKER' });
    await readRequesterDeploymentArtifactStore(authorization!)!.create({ header: { kind: 'analytics_view.v1' }, body,
      authorizationHeaders: async () => ({ Authorization: `Bearer ${viewerCredentials.token}` }) });
    const host = createCliActionDeps({ token: daemonToken, credentials: { token: daemonToken, encryption: null },
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverIdentityId, serverHttpBaseUrl: home,
      externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: installationId });
    const context = { surface: 'plugin' as const, authority: 'account_automation' as const,
      externalActionExecutionAuthorization: authorization!, externalActionTarget: target };
    const viewed = await host.artifactAction!({ actionId: 'artifact.get', input: { artifactId: stored!.id }, context });
    expect(viewed, JSON.stringify({ unexpectedReads, daemonBearerReads })).toMatchObject({ artifact: { artifactId: stored!.id, body } });
    // Another person's agent root without admitted custody never borrows the installed Account.
    await expect(host.artifactAction!({ actionId: 'artifact.get', input: { artifactId: stored!.id },
      context: { ...context, externalActionExecutionAuthorization: rootFor('foreign-actor') } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
    expect(daemonBearerReads).toEqual([]);
  });

  it('lists, reads revision headers and measures storage as the external requester, never as the installed Account', async () => {
    const requester = 'list-requester';
    const installed = 'daemon-owner';
    const serverIdentityId = 'srv_list-home';
    const serverHttpBaseUrl = 'https://list-home.test';
    const target = { kind: 'machine' as const, machineId: 'local-machine' };
    const rootFor = (actionId: string): ExternalActionExecutionAuthorizationV1 => ({ v: 1, token: `${requester}-list-root`, binding: {
      accountId: requester, principalId: requester, credentialId: '33333333-3333-4333-8333-333333333333', grant: API_TOKEN_FULL_GRANT_V1,
      accountEncryptionMode: 'plain', serverIdentityId, machineId: target.machineId, custodianAccountId: installed,
      installationId: 'installation', actionId, requestId: `list-${actionId}`, requestEnvelopeDigest: 'd'.repeat(43), target,
      workflowActionOrigin: { runId: 'requester-run', requestId: `list-${actionId}` },
    }, requesterHttpProjection: { accountId: requester, serverId: 'home', serverIdentityId, serverHttpBaseUrl,
      accountEncryptionMode: 'plain', isCurrent: async () => true,
      createRequestHeaders: async request => {
        expect(request.effectActionId).toBe(actionId);
        return { 'x-test-requester': requester, [requesterAccountEncryptionMode]: 'plain' };
      } } });
    const token = `header.${Buffer.from(JSON.stringify({ sub: installed })).toString('base64url')}.signature`;
    // Each Account holds different Artifacts and storage, so a borrowed installed bearer returns the wrong person's data.
    const rowFor = (owner: string) => ({ id: `${owner}-artifact`, ownerAccountId: owner, access: 'owner', encryptionMode: 'plain',
      publicAudience: 'none', header: encodePlainArtifactStoredContent({ kind: 'doc.v1', title: `${owner} document` }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      storedSizeBytes: owner === requester ? 7 : 99 });
    const bytesFor = (owner: string) => owner === requester ? 7 : 99;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {}, capabilities: {} })));
    const reads: Array<Readonly<{ path: string; as: string }>> = [];
    http.get.mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
      const as = config?.headers?.Authorization === `Bearer ${token}` ? installed
        : config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === `${requester}-list-root`
          && config.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ? requester : 'unsigned';
      const path = new URL(url).pathname;
      reads.push({ path, as });
      if (as === 'unsigned') return { status: 401, data: { error: 'unauthorized' } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [rowFor(as)]) };
      if (path === `/v1/artifacts/${requester}-artifact/revisions`) return { status: 200, data: {
        revisions: [{ bodyVersion: 1, createdAt: 1, sizeBytes: bytesFor(as) }], retentionCount: 1 } };
      if (path === '/v1/artifacts/storage/usage') return { status: 200, data: { totalBytes: bytesFor(as), artifactLimitBytes: null,
        unmeasuredKinds: [], byKind: { artifacts: bytesFor(as), pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 } } };
      return { status: 404, data: { error: 'not_found' } };
    });
    const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain',
      ctx: null, serverId: 'home', serverIdentityId, serverHttpBaseUrl,
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey, externalActionMachineInstallationId: 'installation' });
    const executor = createActionExecutor(host);
    const run = (actionId: ActionId, input: unknown) => executor.execute(actionId, input, { surface: 'agent' as const,
      authority: 'account_automation' as const, approvedActionReplay: {},
      externalActionExecutionAuthorization: rootFor(actionId), externalActionTarget: target });
    // A plain Workflow root carries no requester store, so the installed Account's store serves it with signed reads.
    expect(await prepareApiTokenDeploymentAccountProjection(rootFor('artifact.list'))).toBeNull();
    const listed = await run('artifact.list', {});
    const revisions = await run('artifact.revisions.list', { artifactId: `${requester}-artifact`, projection: 'headers' });
    const inventory = await run(STORAGE_INVENTORY_READ_ACTION_ID_V1, {});
    const results = { listed, revisions, inventory };
    expect(reads.filter(read => read.as !== requester), JSON.stringify(results)).toEqual([]);
    expect(listed).toMatchObject({ ok: true, result: { items: [{ artifactId: `${requester}-artifact` }] } });
    expect(JSON.stringify(listed)).not.toContain(`${installed}-artifact`);
    expect(revisions).toMatchObject({ ok: true, result: { revisions: [{ sizeBytes: 7 }] } });
    expect(inventory).toMatchObject({ ok: true, result: { totalBytes: 7 } });
  });

  it('projects native Artifact metadata onto the strict get document while preserving content and missing reads', async () => {
    const header = { kind: 'doc.v1', title: 'Team document' };
    const row = { id: artifactId, ownerAccountId: 'owner', ownerDisplayName: 'Document owner',
      access: 'edit', sharedTeamIds: ['team-a'], publicAudience: 'none', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: 'Shared passage' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 2, bodyVersion: 3, seq: 4, createdAt: 1, updatedAt: 5 };
    http.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === `/v1/artifacts/${artifactId}`) return { status: 200, data: row };
      return { status: 404, data: { error: 'not_found' } };
    });
    const executor = createActionExecutor(deps());
    const read = await executor.execute('artifact.get', { artifactId }, { surface: 'cli' });
    expect(read).toEqual({ ok: true, result: { artifact: { artifactId, ownerAccountId: 'owner', ownerDisplayName: 'Document owner', access: 'edit',
      publicAudience: 'none', header, body: 'Shared passage', revision: { headerVersion: 2, bodyVersion: 3 },
      seq: 4, createdAt: 1, updatedAt: 5 } } });
    if (!read.ok) throw new Error('Expected Artifact document');
    expect(ArtifactActionOutputSchemasV1['artifact.get'].safeParse(read.result).success).toBe(true);
    expect(await executor.execute('artifact.get', { artifactId: '22222222-2222-4222-8222-222222222222' }, { surface: 'cli' }))
      .toEqual({ ok: true, result: { artifact: null } });
  });
  it('reads owned notices through the CLI Inbox without a mounted app, and reports app-only sources as partial', async () => {
    const accountId = 'notice-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const content = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source: { kind: 'plugin', pluginId: 'happier.triage', itemId: 'stable-item' },
      type: 'decision', resolved: false, body: 'Saved notice', page: { pageId: 'triage', subPath: 'stable-item' } });
    const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...content, kind: 'account_notice.v1', status: 'open', title: 'Notice' });
    const row = { id: artifactId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const ordinary = { ...row, id: '22222222-2222-4222-8222-222222222222',
      header: encodePlainArtifactStoredContent({ kind: 'document.v1', title: 'Unrelated document' }) };
    let credentialCurrent = true;
    let retireOnList = false;
    http.get.mockImplementation(async (url: string) => {
      const address = new URL(url);
      if (address.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (address.pathname === '/v1/artifacts') {
        if (retireOnList) credentialCurrent = false;
        // The real header inventory omits exact-read exposure facts.
        const headers = [row, ordinary].map(({ body: _body, publicAudience: _audience, ...entry }) => entry);
        return { status: 200, data: artifactListResponse(address.toString(), headers) };
      }
      if (address.pathname === `/v1/artifacts/${artifactId}`) return { status: 200, data: row };
      throw new Error(`Unexpected notice read ${address.pathname}`);
    });
    http.post.mockImplementation(async (url: string, input: unknown) => {
      if (new URL(url).pathname === `/v1/artifacts/${artifactId}`) {
        const mutation = readCarrierMutation(input);
        expect(mutation.expectedHeaderVersion).toBe(row.headerVersion);
        expect(mutation.expectedBodyVersion).toBe(row.bodyVersion);
        row.header = String(mutation.header);
        row.body = String(mutation.body);
        row.headerVersion += 1;
        row.bodyVersion += 1;
        return { status: 200, data: { success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
      }
      if (new URL(url).pathname !== '/v1/artifacts/read') throw new Error('Unexpected notice write');
      const { artifactIds } = ArtifactReadBatchInputV1Schema.parse(input);
      // The genuine transport boundary must not open unrelated document bodies.
      expect(artifactIds).toEqual([artifactId]);
      return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({ items: [
        { artifactId, ok: true, artifact: row, recipientCensus: null },
      ] }) };
    });
    const executor = createCliActionExecutor({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'notice-home', serverHttpBaseUrl: 'https://notice.test', isCredentialCurrent: () => credentialCurrent });
    const context = { surface: 'cli', authority: 'account_automation', bypassApprovals: true } as const;
    const result = await executor.execute('inbox.get', {}, context);
    expect(result).toMatchObject({ ok: true, result: { status: 'partial', accountNoticeIds: [artifactId], items: [
      { producer: 'notice', type: 'decision', view: 'needs_you', title: 'Notice', read: false, source: { id: artifactId, serverId: 'notice-home' } },
    ], coverage: { sources: expect.arrayContaining([{ source: 'action_operations', status: 'unavailable', reason: 'device_local' }]) } } });
    if (!result.ok) throw new Error('Expected Inbox result');
    expect(AppShellActionOutputSchemas['inbox.get'].safeParse(result.result).success).toBe(true);
    expect(result.result).toMatchObject({ coverage: { sources: expect.arrayContaining([{ source: 'notices', status: 'complete' }]) } });
    // The selected body read, not a header's claimed privacy, admits the item.
    row.publicAudience = 'retained';
    expect(await executor.execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: { items: [],
      coverage: { sources: expect.arrayContaining([{ source: 'notices', status: 'partial', reason: 'content_unavailable' }]) } } });
    row.publicAudience = 'none';
    // Retired development notice copies are settled reads, without becoming executable notices.
    const retiredContent = { v: 1, type: 'update', resolved: false, source: { kind: 'host', topic: 'follow_update' },
      notice: { topic: 'follow_update', follow: { original: { source: { kind: 'workflow_run', runId: 'held' }, revision: 1 },
        event: { kind: 'update_posted' } } } };
    const currentHeader = row.header;
    const currentBody = row.body;
    row.header = encodePlainArtifactStoredContent({ ...retiredContent, kind: 'account_notice.v1', title: 'Retired', status: 'open' });
    row.body = encodePlainArtifactStoredContent({ body: JSON.stringify(retiredContent) });
    expect(await executor.execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: { items: [],
      coverage: { sources: expect.arrayContaining([{ source: 'notices', status: 'complete' }]) } } });
    row.body = encodePlainArtifactStoredContent({ body: '{}' });
    expect(await executor.execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: { items: [],
      coverage: { sources: expect.arrayContaining([{ source: 'notices', status: 'partial', reason: 'content_unavailable' }]) } } });
    row.header = currentHeader;
    row.body = currentBody;
    expect(await executor.execute('artifact.list', {}, context))
      .toMatchObject({ ok: true, result: { items: [{ artifactId: ordinary.id }] } });
    expect(await executor.execute('artifact.list', { kind: 'account_notice.v1' }, context))
      .toMatchObject({ ok: true, result: { items: [{ artifactId, header }] } });
    expect(await executor.execute('artifact.get', { artifactId }, context)).toMatchObject({ ok: true, result: { artifact: { artifactId, header } } });
    expect(await executor.execute('inbox.get', {}, { ...context, expectedAccountId: 'foreign' }))
      .toMatchObject({ ok: false, errorCode: 'forbidden' });
    const remindAt = Date.now() + 60_000;
    const setReminder = () => executor.execute('inbox.notice.reminder.set', {
      artifactId, remindAt, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
    }, context);
    const reminderResult = await setReminder();
    expect(reminderResult, JSON.stringify(reminderResult)).toMatchObject({ ok: true, result: { artifactId, remindAt } });
    expect(row.body).toBe(currentBody);
    expect(await executor.execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: {
      items: [expect.objectContaining({ key: `notice:notice-home:${artifactId}`, view: 'updates', remindAt })],
    } });
    const reloaded = createCliActionExecutor({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'notice-home', serverHttpBaseUrl: 'https://notice.test', isCredentialCurrent: () => credentialCurrent });
    expect(await reloaded.execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: {
      items: [expect.objectContaining({ view: 'updates', remindAt })],
    } });
    const storedReminder = row.header;
    expect(await reloaded.execute('inbox.notice.reminder.set', { artifactId, remindAt: null },
      { ...context, expectedAccountId: 'foreign' })).toMatchObject({ ok: false, errorCode: 'forbidden' });
    expect(row.header).toBe(storedReminder);
    await expect(reloaded.execute('inbox.notice.reminder.set', { artifactId, remindAt: Date.now() - 1 }, context))
      .resolves.toMatchObject({ ok: true, result: { artifactId } });
    expect(await reloaded.execute('inbox.get', {}, context)).toMatchObject({ ok: true, result: {
      items: [expect.objectContaining({ key: `notice:notice-home:${artifactId}`, view: 'needs_you' })],
    } });
    await expect(reloaded.execute('inbox.notice.reminder.set', { artifactId, remindAt: null }, context))
      .resolves.toMatchObject({ ok: true, result: { artifactId, remindAt: null } });
    expect(row.body).toBe(currentBody);
    retireOnList = true;
    expect(await executor.execute('inbox.get', {}, context)).toMatchObject({ ok: false, errorCode: 'credential_scope_retired' });
  });
  it('uses the captured Doc decision proof for read-only Artifact preparation and the encoded decision packet', async () => {
    const keyPair = installationKeyPairFixture();
    const accountId = 'doc-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const target = { kind: 'machine' as const, machineId: 'executor-machine' };
    const authorization = { v: 1, token: 'captured-root-proof', binding: {
      serverIdentityId: 'physical-home', accountId, authentication: { kind: 'account', tokenEpoch: 0 },
      machineId: target.machineId, custodianAccountId: accountId, installationId: 'installation',
      actionId: 'doc.edit.accept', requestId: 'accept-request', requestEnvelopeDigest: 'd'.repeat(43), target,
      accountEncryptionMode: 'plain',
    } } satisfies ExternalActionExecutionAuthorizationV1;
    const proposalRef = DiscussionMessageRefV1Schema.parse({ kind: 'discussion', discussion: { serverId: 'home', discussionId: 'thread' }, messageId: 'proposal' });
    const expectedRevision = { headerVersion: 1, bodyVersion: 1 };
    const result = { proposalRef, docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: { headerVersion: 1, bodyVersion: 2 },
      decidedBy: { accountId, atMs: 1 } } };
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.endsWith(`/v1/artifacts/${artifactId}`)) return { status: 200, data: {
        id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent({ title: 'Doc' }), body: encodePlainArtifactStoredContent({ body: 'Passage' }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      throw new Error(`Unexpected read ${new URL(url).pathname}`);
    });
    http.post.mockResolvedValue({ status: 200, data: result });
    const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'physical-home', serverHttpBaseUrl: 'https://doc-home.test',
      externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation' });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home',
      externalActionExecutionAuthorization: authorization, externalActionTarget: target };
    expect(await host.artifactAction!({ actionId: 'artifact.get', input: { artifactId }, readOnly: true, context }))
      .toMatchObject({ artifact: { artifactId, body: 'Passage' } });
    expect(await host.artifactAction!({ actionId: 'doc.edit.accept', input: { proposalRef, expectedRevision,
      preparation: { doc: { ref: { kind: 'doc', artifactId, serverId: 'home' }, revision: expectedRevision }, body: 'Accepted passage' } }, context })).toEqual(result);
    const requests = [...http.get.mock.calls.map(([url, config]) => ({ method: 'GET', url, body: undefined, config })),
      ...http.post.mock.calls.map(([url, body, config]) => ({ method: 'POST', url, body, config }))];
    expect(requests.some(request => new URL(request.url).pathname === '/v1/account/encryption')).toBe(false);
    expect(requests.at(-1)?.url).toBe(`https://doc-home.test${DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.accept}`);
    for (const request of requests) {
      const headers = request.config.headers;
      expect(headers.Authorization).toBeUndefined();
      expect(headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      const effectActionId = request.method === 'POST' ? 'doc.edit.accept' : 'artifact.get';
      expect(headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe(effectActionId);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId,
        target, installationId: 'installation', requestId: 'accept-request', method: request.method,
        path: new URL(request.url).pathname, body: request.body, publicKey: keyPair.publicKey,
        signature: headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] })).toBe(true);
    }
    // The real composition narrows an ordinary bearer at the incumbent HTTP
    // authority boundary too; a lower invocation never borrows its user's floor.
    http.post.mockImplementation(async (_url, _body, config) => config.headers[AUTHORITY_CEILING_HEADER_V1] === 'account_automation'
      ? { status: 403, data: { error: 'present_user_required' } } : { status: 200, data: result });
    expect(await host.artifactAction!({ actionId: 'doc.edit.decline', input: { proposalRef },
      context: { surface: 'cli', authority: 'account_automation', serverId: 'home' } }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(http.post.mock.lastCall?.[2].headers).toMatchObject({ Authorization: `Bearer ${token}`,
      [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
  });
  it('refuses reading or changing a Team-shared E2EE Doc for another person before reading it or asking anyone', async () => {
    const keyPair = installationKeyPairFixture();
    const aliceToken = `header.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.signature`;
    const aliceContentKey = new Uint8Array(32).fill(17);
    const aliceCredentials: StoredCredentials = { token: aliceToken, encryption: { type: 'dataKey',
      machineKey: aliceContentKey, publicKey: deriveBoxPublicKeyFromSeed(aliceContentKey) } };
    const contentKey = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials: aliceCredentials, mode: 'e2ee' });
    if (contentKey.mode !== 'e2ee') throw new Error('Expected encrypted fixture key');
    const target = { kind: 'machine' as const, machineId: 'executor-machine' };
    const updateInput = { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'doc.v1', title: 'Shared Doc' }, body: 'v2' };
    const actionContext = (actionId: 'artifact.get' | 'artifact.update', input: Extract<Parameters<typeof computeExternalActionRequestEnvelopeDigestV1>[0], { v: 1 }>['input']) => {
      const caller = { kind: 'session' as const, sessionId: 'bot-session', starterDepth: 0, turnDepth: 0 };
      const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const };
      const actionRequestAttributionV1 = { requestRef: 'bob-input', requester: { serverId: 'home', accountId: 'bob' },
        persona: { serverId: 'home', sessionId: 'bot-session' }, origin: null };
      const authorization = { v: 1, token: `captured-${actionId}-proof`, binding: {
        serverIdentityId: 'physical-home', accountId: 'alice', authentication: { kind: 'account' as const, tokenEpoch: 0 },
        machineId: target.machineId, custodianAccountId: 'alice', installationId: 'installation', actionId,
        requestId: `request-${actionId}`, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({
          v: 1, requestId: `request-${actionId}`, target, input }), target,
        sessionActionOrigin: { v: 1 as const, caller, sourceTurnId: 'bob-turn', callerPermissionMode: 'yolo' as const,
          causalPermissionAuthority, actionRequestAttributionV1, requestId: `request-${actionId}` },
        sessionActionSource: { machineId: target.machineId, installationId: 'installation' },
      } } satisfies ExternalActionExecutionAuthorizationV1;
      return { surface: 'agent' as const, authority: 'account_automation' as const, runtimeAccountId: 'alice',
        defaultSessionId: 'bot-session', serverId: 'home', serverIdentityId: 'physical-home',
        actionRequestId: `request-${actionId}`, actionCaller: caller, callerPermissionMode: 'yolo' as const,
        causalPermissionAuthority, sessionInputSource: { sourceSessionId: 'bot-session', sourceTurnId: 'bob-turn', via: 'action' as const },
        actionRequestAttributionV1,
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
        signExternalActionApprovalInput: (args: Parameters<NonNullable<import('@happier-dev/protocol').ActionExecutorContext['signExternalActionApprovalInput']>>[0]) =>
          signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token, actionId: args.actionId,
            target: args.target, input: args.input, privateKey: keyPair.secretKey,
            requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }),
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) };
    };
    const row = { id: artifactId, ownerAccountId: 'bob', access: 'edit', encryptionMode: 'e2ee', publicAudience: 'none',
      header: encodeBase64(encryptWithDataKey({ kind: 'doc.v1', title: 'Shared Doc' }, contentKey.dataKey)),
      body: encodeBase64(encryptWithDataKey({ body: 'v1' }, contentKey.dataKey)),
      provenance: encodeArtifactRevisionDetailsFrameV1('e2ee', { readers: { t: 'encrypted', c: encodeBase64(encryptWithDataKey(
        { v: 1, artifactId, bodyVersion: 1, part: 'readers', facts: { savedBy: { kind: 'person', accountId: 'bob' } } }, contentKey.dataKey)) } }),
      dataEncryptionKey: contentKey.dataEncryptionKey, provenanceDataEncryptionKey: contentKey.dataEncryptionKey,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const readAuthorizations: Array<'alice-bearer' | 'requester-proof' | 'missing'> = [];
    http.get.mockImplementation(async (url: string, config) => {
      const path = new URL(url).pathname;
      const readAuthorization = config?.headers?.Authorization === `Bearer ${aliceToken}`
        ? 'alice-bearer' : config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
          ? 'requester-proof' : 'missing';
      readAuthorizations.push(readAuthorization);
      if (path === `/v1/artifacts/${artifactId}/access/recipients`) return { status: 200, data: {
        artifactId, ownerAccountId: 'bob', access: 'edit', encryptionMode: 'e2ee',
        dataEncryptionKey: contentKey.dataEncryptionKey, callerDataEncryptionKey: contentKey.dataEncryptionKey,
        provenanceDataEncryptionKey: contentKey.dataEncryptionKey,
        callerProvenanceDataEncryptionKey: contentKey.dataEncryptionKey, recipients: [],
      } };
      if (path !== `/v1/artifacts/${artifactId}`) throw new Error(`Unexpected Artifact read ${path}`);
      const botRead = readAuthorization === 'alice-bearer';
      if (!botRead && readAuthorization === 'missing') {
        return { status: 403, data: { error: 'forbidden' } };
      }
      return botRead ? { status: 200, data: row } : { status: 403, data: { error: 'forbidden' } };
    });
    const host = createCliActionDeps({ token: aliceToken, credentials: aliceCredentials, sessionId: 'bot-session', mode: 'e2ee',
      getCurrentSessionMetadata: () => ({ machineId: target.machineId, path: '/repo' }),
      ctx: { encryptionKey: aliceContentKey, encryptionVariant: 'dataKey' },
      serverId: 'home', serverIdentityId: 'physical-home', serverHttpBaseUrl: 'https://doc-home.test',
      externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation' });
    let asks = 0;
    const executor = createActionExecutor({ ...host, approvalsCreate: async () => { asks += 1; return { artifactId: 'doc-update-approval' }; } });
    const readContext = actionContext('artifact.get', { artifactId });
    const botRead = await executor.execute('artifact.get', { artifactId }, readContext);
    // Alice's documents are hers: bob opens what he may read with his own access.
    expect(botRead, JSON.stringify(botRead)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    const updateContext = actionContext('artifact.update', updateInput);
    // The write is signed for the Account the Bot runs in, so bob's own access to the Doc would never decide it.
    await expect(executor.execute('artifact.update', updateInput, updateContext)).resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(asks).toBe(0);
    expect(http.post).not.toHaveBeenCalled();
    expect(readAuthorizations).toEqual([]);
  });
  it('keeps source grants and their reads under the original signed second-opinion invocation', async () => {
    const keyPair = installationKeyPairFixture();
    const accountId = 'source-owner';
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'plain' });
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const target = { kind: 'machine' as const, machineId: 'executor-machine' };
    const authorization = { v: 1, token: 'second-opinion-root-proof', binding: {
      serverIdentityId: 'physical-home', accountId, authentication: { kind: 'account', tokenEpoch: 0 },
      machineId: target.machineId, custodianAccountId: accountId, installationId: 'installation',
      actionId: 'discussion.second_opinion.start', requestId: 'opinion-request', requestEnvelopeDigest: 'd'.repeat(43), target,
      accountEncryptionMode: currentness.mode,
    } } satisfies ExternalActionExecutionAuthorizationV1;
    const grant = { artifactId, principal: { kind: 'account' as const, accountId: 'reviewer' }, accessLevel: 'view' as const };
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith(`/v1/artifacts/${artifactId}`)) return { status: 200, data: {
        id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        header: encodePlainArtifactStoredContent({ title: 'Source' }), body: encodePlainArtifactStoredContent({ body: 'Passage' }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      throw new Error(`Unexpected source read ${new URL(url).pathname}`);
    });
    const granted = { artifactId, ownerAccountId: accountId, access: 'owner', changed: true, grants: [] };
    http.put.mockResolvedValue({ status: 200, data: granted });
    const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'physical-home', serverHttpBaseUrl: 'https://source-home.test',
      externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation' });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId: 'home',
      externalActionExecutionAuthorization: authorization, externalActionTarget: target };
    await expect(host.artifactAccessAction!({ actionId: 'artifact.access.grants.set', input: grant, context })).resolves.toEqual(granted);
    expect(http.put.mock.calls[0]?.[1]).toEqual(grant);
    const requests = [...http.get.mock.calls.map(([url, config]) => ({ method: 'GET', url, body: undefined, config })),
      ...http.put.mock.calls.map(([url, body, config]) => ({ method: 'PUT', url, body, config }))];
    expect(new Set(requests.map(request => `${request.method} ${new URL(request.url).pathname}`))).toEqual(new Set([
      `GET /v1/artifacts/${artifactId}`,
      `PUT /v1/artifacts/${artifactId}/access/grants`,
    ]));
    for (const request of requests) {
      const headers = request.config.headers;
      expect(headers.Authorization).toBeUndefined();
      expect(headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(authorization.token);
      expect(headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe('artifact.access.grants.set');
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: 'artifact.access.grants.set',
        target, installationId: 'installation', requestId: 'opinion-request', method: request.method,
        path: new URL(request.url).pathname, body: request.body, publicKey: keyPair.publicKey,
        signature: headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] })).toBe(true);
    }
    http.get.mockClear(); http.put.mockClear();
    const unsignedHost = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: 'physical-home', serverHttpBaseUrl: 'https://source-home.test' });
    await expect(unsignedHost.artifactAccessAction!({ actionId: 'artifact.access.grants.set', input: grant, context }))
      .rejects.toMatchObject({ code: 'action_failed', effectAttempted: false,
        details: { authorizationRefusalReason: 'signing_key_missing' },
        failureCause: { phase: 'execution_authorization', errorCode: 'signing_key_missing' } });
    expect(http.get).not.toHaveBeenCalled();
    expect(http.put).not.toHaveBeenCalled();
  });
  it('creates the same host-derived editable guide starter through CLI Action admission without caller provenance', async () => {
    const accountId = 'cli-guide-starter';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const rows: Record<string, unknown>[] = [];
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      throw new Error(`unexpected_get:${url}`);
    });
    http.post.mockImplementation(async (_url: string, wire: unknown) => {
      const input = readCarrierMutation(wire);
      const row = { ...input, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      rows.push(row);
      return { status: 200, data: row };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'cli-guide-home', serverHttpBaseUrl: 'https://cli-guide.test' }));
    const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true,
      presentUserConfirmation: { actionId: 'prompt_doc.create' } } as const;
    expect(await executor.execute('prompt_doc.create', { starter: 'happier_guide' }, context))
      .toMatchObject({ ok: true, result: { ok: true, artifactId: expect.any(String) } });
    expect(rows).toHaveLength(1);
    expect(decodePlainArtifactStoredContent(String(rows[0]!.header))).toMatchObject({ kind: 'prompt_doc.v2', origin: 'built_in', locked: false });
    expect(await executor.execute('prompt_doc.create', { title: 'Forged', markdown: 'Caller content', origin: 'built_in' }, context))
      .toMatchObject({ ok: false });
    expect(rows).toHaveLength(1);
  });
  it('signs every Artifact call of a token’s Crew Action as a child that Action declares', async () => {
    const accountId = 'crew-token-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const machineId = 'crew-machine';
    const target = { kind: 'machine' as const, machineId };
    const crew = CrewArtifactV1Schema.parse({ name: 'Shop', description: '', lead: { rowId: 'lead', label: 'Lead', as: 'session', job: 'Lead the shop' }, members: [] });
    const rows = new Map<string, Record<string, unknown> & { id: string }>();
    const calls: Array<Readonly<{ effect: string | undefined; method: string; path: string }>> = [];
    const record = (method: string, url: string, config?: { headers?: Record<string, string> }) => {
      const { pathname } = new URL(url);
      if (pathname.startsWith('/v1/artifacts')) calls.push({ method, path: pathname,
        effect: config?.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ? config.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] : undefined });
      return pathname;
    };
    http.get.mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
      const path = record('GET', url, config);
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...rows.values()]) };
      const row = rows.get(path.split('/')[3] ?? '');
      return row ? { status: 200, data: row } : { status: 404, data: {} };
    });
    http.post.mockImplementation(async (url: string, wire: unknown, config?: { headers?: Record<string, string> }) => {
      const path = record('POST', url, config);
      if (path === '/v1/artifacts/read') return artifactReadResponse(wire, id => {
        const row = rows.get(id);
        return row ? { ...row, kind: 'other', kindHint: 'crew.v1' } : null;
      });
      const input = readCarrierMutation(wire);
      const id = path === '/v1/artifacts' ? String(input.id) : path.split('/')[3]!;
      const version = path === '/v1/artifacts' ? 1 : 2;
      const { header, body, kind, dataEncryptionKey } = { ...rows.get(id), ...input };
      rows.set(id, { id, header, body, kind, dataEncryptionKey, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version });
      return { status: 200, data: { ...rows.get(id), success: true } };
    });
    http.delete.mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
      const path = record('DELETE', url, config);
      return rows.delete(path.split('/')[3]!) ? { status: 200, data: { success: true } } : { status: 404, data: {} };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'cli-global', mode: 'plain',
      ctx: null, serverId: 'crew-home', serverIdentityId: 'srv_crew-home', serverHttpBaseUrl: 'https://crew-token.test',
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey, externalActionMachineInstallationId: 'installation' }));
    const run = async (actionId: CrewActionIdV1, input: unknown) => {
      calls.length = 0;
      const requestId = `token-${actionId}`;
      const result = await executor.execute(actionId, input, { surface: 'rpc', authority: 'account_automation', bypassApprovals: true,
        actionRequestId: requestId, externalActionTarget: target, externalActionExecutionAuthorization: { v: 1, token: `root-${actionId}`, binding: {
          accountId, principalId: 'token-principal', credentialId: 'token-credential', grant: API_TOKEN_FULL_GRANT_V1, custodianAccountId: accountId,
          serverIdentityId: 'srv_crew-home', machineId, installationId: 'installation', actionId, requestId,
          requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'plain', target } } });
      expect(result, `${actionId}: ${JSON.stringify({ result, calls })}`).toMatchObject({ ok: true });
      expect([...new Set(calls.map(call => call.effect))].sort(), `${actionId}: ${JSON.stringify(calls)}`)
        .toEqual([...getActionSpec(actionId).executionChildEffects ?? []].sort());
      return result.ok ? result.result : null;
    };
    const { crewId, revision } = CrewActionOutputSchemasV1['crews.create'].parse(await run('crews.create', { crew }));
    expect(rows.get(crewId)?.kind).toBe('v1:other:crew.v1');
    await run('crews.list', {});
    await run('crews.get', { crewId });
    const updated = CrewActionOutputSchemasV1['crews.update'].parse(await run('crews.update', { crewId, expectedRevision: revision, crew: { ...crew, name: 'Shop two' } }));
    await run('crews.delete', { crewId, expectedRevision: updated.revision });
    expect(rows.size).toBe(0);
  });
  it('gives a token no Crew content of an encrypted Account and says why', async () => {
    const accountId = 'encrypted-crew-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const crewId = '6b0c2c40-6f0e-4a53-9f5b-0c1a4f5f2f11';
    const recipient = await createArtifactOwnerRecipientFixture({
      homeId: 'srv_crew-home', accountId, accountSecret: new Uint8Array(32).fill(43) });
    const sealed = Buffer.from(new Uint8Array(96).fill(7)).toString('base64');
    const row = { id: crewId, kind: 'other', kindHint: 'crew.v1', header: sealed, body: sealed, dataEncryptionKey: sealed, ownerAccountId: accountId,
      access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    http.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', ...recipient }) };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [row]) };
      return path === `/v1/artifacts/${crewId}` ? { status: 200, data: row } : { status: 404, data: {} };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, sessionId: 'cli-global', mode: 'plain', ctx: null,
      credentials: { token, encryption: null, encryptionUnavailable: apiTokenEncryptionAccessRequired() },
      serverId: 'crew-home', serverIdentityId: 'srv_crew-home', serverHttpBaseUrl: 'https://crew-token.test' }));
    for (const [actionId, input] of [['crews.list', {}], ['crews.get', { crewId }], ['crews.create', { crew: { name: 'Shop', members: [] } }]] as const) {
      const result = await executor.execute(actionId, input, { surface: 'rpc', authority: 'account_automation', bypassApprovals: true });
      expect.soft(result, `${actionId}: ${JSON.stringify(result)}`).toMatchObject({ ok: false, errorCode: 'client_required' });
    }
    expect(http.post).not.toHaveBeenCalled();
  });
  it('deletes a foreign requester’s ordinary Role without reading the installed Account’s guidance', async () => {
    const accountId = 'role-requester';
    const custodianAccountId = 'role-custodian';
    const serverIdentityId = 'srv_role-delete-home';
    const home = 'https://requester-role-delete.test';
    const installationId = 'installation';
    const machineId = 'local-machine';
    const target = { kind: 'machine' as const, machineId };
    const tokenFor = (id: string) => `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
    const credentials = { token: tokenFor(accountId), encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(41) } };
    const recipient = await createArtifactOwnerRecipientFixture({
      homeId: serverIdentityId, accountId, accountSecret: credentials.encryption.secret,
    });
    const daemonToken = tokenFor(custodianAccountId);
    const requesterGuidance = { executionRunsGuidanceEntries: [{ id: 'migrated', description: 'Requester guidance' }] };
    const installedGuidance = { executionRunsGuidanceEntries: [{ id: 'another', description: 'Installed guidance' }] };
    const [retained] = readLegacyRolesV1(requesterGuidance, accountId);
    if (!retained) throw new Error('Expected predecessor guidance identity');
    const ordinary = 'ac77a94b-f433-44ec-82e5-b4321975f85d';
    const rootFor = (requester: string): ExternalActionExecutionAuthorizationV1 => ({ v: 1, token: `${requester}-role-delete`, binding: {
      accountId: requester, authentication: { kind: 'account', tokenEpoch: 1 }, custodianAccountId,
      serverIdentityId, machineId, installationId, actionId: 'artifact.delete', requestId: `${requester}-delete`,
      requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: 'e2ee', target,
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: 'default', causalPermissionAuthority: null, requestId: `${requester}-delete` },
      sessionActionSource: { machineId, installationId },
    } });
    const rows = new Map<string, ReturnType<typeof readCarrierMutation> & { id: string }>();
    const guidanceReads: string[] = [];
    const deletes: string[] = [];
    const status = (config?: { headers?: Record<string, string> }) => config?.headers?.Authorization === `Bearer ${daemonToken}`
      ? 'installed' : config?.headers?.Authorization === `Bearer ${credentials.token}`
        || config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === rootFor(accountId).token
        && config.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] ? 'requester' : 'unknown';
    const readStoredRow = (id: string) => {
      const row = rows.get(id);
      return row ? { ...row, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } : null;
    };
    http.get.mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
      const path = new URL(url).pathname;
      const actor = status(config);
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: actor === 'installed' ? 'plain' : 'e2ee', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture(actor === 'requester' ? { mode: 'e2ee', ...recipient } : { mode: 'plain' }) };
      if (path === '/v1/account/profile') return { status: 200, data: { id: actor === 'installed' ? custodianAccountId : accountId } };
      if (path === '/v2/account/settings') {
        guidanceReads.push(actor);
        return { status: 200, data: { version: 1, content: { t: 'plain', v: installedGuidance } } };
      }
      const id = path.split('/')[3] ?? '';
      const row = rows.get(id);
      if (!row || actor !== 'requester') return { status: 404, data: {} };
      if (path.endsWith('/access/recipients')) return { status: 200, data: {
        artifactId: id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null,
        callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null, recipients: [] } };
      return { status: 200, data: readStoredRow(id) };
    });
    http.post.mockImplementation(async (url: string, body, config) => {
      const path = new URL(url).pathname;
      expect(status(config), path).toBe('requester');
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, readStoredRow);
      expect(path).toBe('/v1/artifacts');
      const row = readCarrierMutation(body);
      const { id } = row;
      if (typeof id !== 'string') throw new Error('Artifact create must carry an id');
      rows.set(id, { ...row, id });
      return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
    });
    http.delete.mockImplementation(async (url: string, config) => {
      expect(status(config)).toBe('requester');
      const path = new URL(url).pathname;
      const match = /^\/v1\/artifacts\/([^/]+)\/revision\/1\/1$/.exec(path);
      expect(match).not.toBeNull();
      deletes.push(match![1]!);
      if (!rows.delete(match![1]!)) return { status: 404, data: { error: 'not_found' } };
      return { status: 200, data: { success: true } };
    });
    const authorization = await projectRequesterAccountActionAuthorization({ authorization: rootFor(accountId), serverIdentityId,
      bootstrap: { credentials, serverHttpBaseUrl: home, isCurrent: async () => true, getBoundSessionId: () => 'requester-session',
        attribution: { serverId: 'home', accountId, machineId, installationId } } });
    expect(authorization).not.toBeNull();
    const store = readRequesterDeploymentArtifactStore(authorization!)!;
    for (const artifactId of [retained.artifactId, ordinary]) {
      await runWithServerHttpBaseUrl(home, () => store.create({ artifactId, header: { kind: 'role.v1', name: retained.role.name },
        body: JSON.stringify(retained.role) }));
    }
    const host = createCliActionDeps({ token: daemonToken, credentials: { token: daemonToken, encryption: null },
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverIdentityId, serverHttpBaseUrl: home,
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey, externalActionMachineInstallationId: installationId });
    const artifactAction = host.artifactAction;
    if (!artifactAction || !authorization) throw new Error('Expected the requester Artifact host and custody');
    const context = { surface: 'agent', authority: 'account_automation', approvedActionReplay: {},
      externalActionExecutionAuthorization: authorization, externalActionTarget: target } satisfies ActionExecutorContext;
    // The front door admits the current Artifact kind before calling the delete effect.
    // Use the real host GET so the effect sees the kind opened from these stored bytes.
    const remove = async (artifactId: string) => {
      const opened = await artifactAction({ actionId: 'artifact.get', input: { artifactId }, context });
      expect(opened).toMatchObject({ artifact: { artifactId, header: { kind: 'role.v1' } } });
      const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(opened);
      if (!artifact || typeof artifact.header.kind !== 'string') throw new Error('Expected admitted Role kind');
      return artifactAction({ actionId: 'artifact.delete', input: { artifactId, expectedRevision: artifact.revision },
        admittedDeleteKind: artifact.header.kind, context });
    };
    const removed = await remove(ordinary);
    expect.soft(guidanceReads, 'Settings reads per ordinary foreign Role delete').toEqual([]);
    expect.soft(removed).toMatchObject({ artifactId: ordinary, deleted: true });
    const before = guidanceReads.length;
    const retainedRemoval = await remove(retained.artifactId);
    expect.soft(retainedRemoval).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable',
      details: { requirement: 'requester_account_settings' }, effectAttempted: false,
      failureCause: { nativeErrorReason: 'requester_settings_withheld' } });
    expect.soft(guidanceReads.slice(before), 'Settings reads per retained foreign Role refusal').toEqual([]);
    await expect(artifactAction({ actionId: 'artifact.delete',
      input: { artifactId: retained.artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } },
      context: { ...context, externalActionExecutionAuthorization: rootFor('other-requester') } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
    expect(deletes).toEqual([ordinary]);
    expect([...rows.keys()]).toEqual([retained.artifactId]);
  });

  it('deletes owned HTML without a Role settings lifetime while retaining Role deletion policy', async () => {
    const accountId = 'ordinary-artifact-delete-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const rawSettings = { executionRunsGuidanceEntries: [{ id: 'retained-role', description: 'Retained guidance' }] };
    const [retainedRole] = readLegacyRolesV1(rawSettings, accountId);
    if (!retainedRole) throw new Error('Expected retained Role identity');
    const roleArtifactId = retainedRole.artifactId;
    const deleted: string[] = [];
    let settingsReads = 0;
    let cancellation: AbortController | undefined;
    let settingsReadSignal: Pick<AbortSignal, 'aborted'> | undefined;
    let settingsHome: string | undefined;
    http.get.mockImplementation(async (url: string, config?: { signal?: AbortSignal }) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v2/account/settings') {
        settingsReads += 1;
        if (cancellation) {
          settingsHome = new URL(url).origin;
          settingsReadSignal = config?.signal;
          cancellation.abort();
        }
        return { status: 200, data: { version: 1, content: { t: 'plain', v: rawSettings } } };
      }
      const id = path.split('/').at(-1);
      if (id === artifactId || id === roleArtifactId) return { status: 200, data: { id,
        header: encodePlainArtifactStoredContent({ kind: id === artifactId ? 'html' : 'role.v1', title: 'Owned artifact' }),
        body: encodePlainArtifactStoredContent({ body: '<html><body>Owned content</body></html>' }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner',
        publicAudience: 'none', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      return { status: 404, data: { error: 'not_found' } };
    });
    http.delete.mockImplementation(async (url: string) => {
      deleted.push(new URL(url).pathname);
      return { status: 200, data: { success: true } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'ordinary-artifact-delete',
      serverHttpBaseUrl: 'https://ordinary-artifact-delete.test' }));
    const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true,
      presentUserConfirmation: { actionId: 'artifact.delete' } } as const;
    const expectedRevision = { headerVersion: 1, bodyVersion: 1 };
    expect(await executor.execute('artifact.delete', { artifactId, expectedRevision }, context))
      .toEqual({ ok: true, result: { artifactId, deleted: true } });
    expect.soft(settingsReads).toBe(0);
    expect(await executor.execute('artifact.delete', { artifactId: roleArtifactId, expectedRevision }, context))
      .toMatchObject({ ok: false, errorCode: 'scope-retired' });
    expect.soft(settingsReads).toBe(1);
    cancellation = new AbortController();
    expect(await executor.execute('artifact.delete', { artifactId: roleArtifactId, expectedRevision }, { ...context, signal: cancellation.signal }))
      .toMatchObject({ ok: false });
    expect(settingsReadSignal?.aborted).toBe(true);
    expect(settingsHome).toBe('https://ordinary-artifact-delete.test');
    expect(deleted).toEqual([`/v1/artifacts/${artifactId}/revision/1/1`]);
  });
  it('deletes an item this computer has no key for by the kind and rights its Home stores', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'manager' })).toString('base64url')}.signature`;
    const locked = { id: artifactId, kindHint: 'prompt_doc.v2', availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
      owner: { kind: 'team', teamId: 'team' }, access: 'admin', canManageGrants: true, canDelete: true, publicAudience: 'none',
      headerVersion: 2, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1 };
    let stored: typeof locked | null = locked;
    const headerReads: unknown[] = [];
    const deleted: string[] = [];
    const requesters: unknown[] = [];
    http.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'manager' } };
      if (path === `/v1/artifacts/${artifactId}`) return stored
        ? { status: 503, data: { error: 'artifact_content_unavailable' } } : { status: 404, data: { error: 'artifact_not_found' } };
      throw new Error(`unexpected_get:${url}`);
    });
    http.post.mockImplementation(async (url: string, body: unknown, config) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts/read');
      headerReads.push(body);
      requesters.push(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]);
      return artifactReadResponse(body, id => id === artifactId ? stored : null);
    });
    http.delete.mockImplementation(async (url: string) => {
      if (!stored?.canDelete) return { status: 403, data: { error: 'forbidden' } };
      deleted.push(new URL(url).pathname);
      return { status: 200, data: { success: true } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'locked-delete', serverIdentityId: 'srv_locked', serverHttpBaseUrl: 'https://locked-delete.test',
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey, externalActionMachineInstallationId: 'installation' }));
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', bypassApprovals: true };
    const credential = { accountId: 'manager', principalId: 'token', credentialId: '33333333-3333-4333-8333-333333333333', grant: API_TOKEN_FULL_GRANT_V1 };
    const target = { kind: 'machine' as const, machineId: 'local-machine' };
    const byToken: ActionExecutorContext = { surface: 'api', authority: 'account_automation', externalActionCredential: credential,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'artifact.delete': ['api'] } }),
      externalActionTarget: target, externalActionExecutionAuthorization: { v: 1, token: 'token-root', binding: { ...credential,
        accountEncryptionMode: 'plain', serverIdentityId: 'srv_locked', machineId: target.machineId, custodianAccountId: 'manager',
        installationId: 'installation', actionId: 'artifact.delete', requestId: 'locked-delete', requestEnvelopeDigest: 'd'.repeat(43), target },
      requesterHttpProjection: { accountId: 'manager', serverId: 'locked-delete', serverIdentityId: 'srv_locked',
        serverHttpBaseUrl: 'https://locked-delete.test', accountEncryptionMode: 'plain', isCurrent: async () => true,
        createRequestHeaders: async () => null } } };
    const remove = (caller = context) => executor.execute('artifact.delete',
      { artifactId, expectedRevision: { headerVersion: 2, bodyVersion: 3 } }, caller);

    expect(await executor.execute('artifact.get', { artifactId }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_encryption_material_unavailable' });
    expect(headerReads).toEqual([]);
    stored = null;
    expect(await remove()).toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(headerReads).toEqual([]);
    for (const refused of [{ ...locked, canDelete: false }, { ...locked, kindHint: WIDGET_SURFACE_ARTIFACT_KIND_V1 }]) {
      stored = refused;
      expect(await remove()).toMatchObject({ ok: false });
    }
    expect(deleted).toEqual([]);
    stored = locked;
    for (const [caller, requester] of [[context, undefined], [byToken, 'token-root']] as const) {
      headerReads.length = requesters.length = deleted.length = 0;
      expect(await remove(caller)).toEqual({ ok: true, result: { artifactId, deleted: true } });
      expect(headerReads).toEqual([{ artifactIds: [artifactId], projection: 'headers' }]);
      expect(requesters).toEqual([requester]);
      expect(deleted).toEqual([`/v1/artifacts/${artifactId}/revision/2/3`]);
    }
  });
  it('deletes an owned template release through the CLI Action and ordinary Artifact transport', async () => {
    const accountId = 'template-owner';
    const baseUrl = 'https://template-delete.test';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const template = BotTemplateArtifactV1Schema.parse({ v: 1, state: 'released', release: {
      v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '', content: { v: 1,
        identity: { name: 'Helper', description: 'Reusable helper' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Helper', instructions: roleInstructionsFromTextV1('Help with work.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
        memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } },
    } });
    let deleted = false;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (url.endsWith(`/v1/artifacts/${artifactId}`)) return { status: 200, data: { id: artifactId,
        header: encodePlainArtifactStoredContent(projectBotTemplateArtifactHeaderV1(template)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(template) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
      throw new Error(`unexpected_get:${url}`);
    });
    http.delete.mockImplementation(async (url: string) => {
      expect(new URL(url).pathname).toBe(`/v1/artifacts/${artifactId}/revision/1/1`);
      deleted = true;
      return { status: 200, data: { success: true } };
    });
    const promptLibraryCatalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null,
      readRows: async () => ({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
      })) }),
    });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], promptLibraryCatalog,
      scopeKey: runWithServerHttpBaseUrl(baseUrl, () => resolveAccountSettingsScopeKey({ token: token })) });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'template-delete', serverHttpBaseUrl: baseUrl }));
    expect(await executor.execute('artifact.delete', { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } },
      { surface: 'cli', authority: 'present_user', bypassApprovals: true, presentUserConfirmation: { actionId: 'artifact.delete' } }))
      .toEqual({ ok: true, result: { artifactId, deleted: true } });
    expect(deleted).toBe(true);
  });

  it('cleans known malformed guidance on retained Role deletion and refuses unknown source identities', async () => {
    const accountId = 'retained-guidance-deletion-account';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const [retainedRole] = readLegacyRolesV1({ executionRunsGuidanceEntries: [
      { id: 'retained-role', description: 'Retained guidance' },
    ] }, accountId);
    if (!retainedRole) throw new Error('Expected retained Role identity');
    const unrelatedRoleId = '22222222-2222-8222-8222-222222222222';
    const unclassifiedId = '33333333-3333-4333-8333-333333333333';
    const corruptedDocumentId = '44444444-4444-4444-8444-444444444444';
    let rawSettings: Readonly<Record<string, unknown>> = {
      executionRunsGuidanceEntries: [{ id: 'retained-role', description: null }],
    };
    let settingsVersion = 1;
    const retainedKind = 'role.v1';
    const wireRow = (id: string) => ({ id, header: encodePlainArtifactStoredContent({
      ...(id === unclassifiedId ? {} : { kind: id === retainedRole.artifactId ? retainedKind : id === artifactId || id === corruptedDocumentId ? 'document.v1' : 'role.v1' }), title: 'Retained content',
    }), body: encodePlainArtifactStoredContent(id === corruptedDocumentId ? { corruptBody: true } : { body: 'Retained content' }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { version: settingsVersion,
        content: { t: 'plain', v: rawSettings } } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200,
        data: AccountEncryptionCurrentnessResponseSchema.parse({ mode: 'plain', version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null }) };
      const id = new URL(url).pathname.split('/').at(-1);
      if (id === retainedRole.artifactId || id === unrelatedRoleId || id === artifactId || id === unclassifiedId || id === corruptedDocumentId) return { status: 200, data: wireRow(id) };
      throw new Error(`unexpected_get:${url}`);
    });
    http.post.mockImplementation(async (url: string, body: unknown) => {
      expect(new URL(url).pathname).toBe('/v2/account/settings');
      const request = body as { expectedVersion: number; content: { t: 'plain'; v: Readonly<Record<string, unknown>> } };
      expect(request.expectedVersion).toBe(settingsVersion);
      rawSettings = request.content.v;
      settingsVersion += 1;
      return { status: 200, data: { success: true, version: settingsVersion } };
    });
    http.delete.mockResolvedValue({ status: 200, data: { success: true } });
    // CLI composition starts inside the authenticated Account lifetime. Load
    // actual catalog records through its owner rather than mocking admission.
    const promptLibraryCatalog = await loadPromptLibraryCatalogV1({ mode: 'plain', material: null,
      readRows: async () => ({ status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
      })) }),
    });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(rawSettings), rawSettings,
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], promptLibraryCatalog,
      scopeKey: runWithServerHttpBaseUrl('https://retained-guidance-deletion.test', () => resolveAccountSettingsScopeKey({ token: token })) });
    const hostDeps = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'retained-guidance-deletion',
      serverHttpBaseUrl: 'https://retained-guidance-deletion.test' });
    const executor = createActionExecutor(hostDeps);
    const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true,
      presentUserConfirmation: { actionId: 'artifact.delete' } } as const;
    const retainedDeletion = await executor.execute('artifact.delete', { artifactId: retainedRole.artifactId,
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context);
    expect(retainedDeletion, JSON.stringify(retainedDeletion))
      .toMatchObject({ ok: true, result: { artifactId: retainedRole.artifactId, deleted: true } });
    expect(rawSettings).toEqual({ executionRunsGuidanceEntries: [] });
    expect(await executor.execute('artifact.delete', { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: true, result: { artifactId, deleted: true } });
    expect(await executor.execute('artifact.delete', { artifactId: unrelatedRoleId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: true, result: { artifactId: unrelatedRoleId, deleted: true } });
    // The public frontdoor already opens content for actual-kind admission.
    // Exercise the real host adapter separately so this guard adds no body read.
    if (!hostDeps.artifactAction) throw new Error('Expected Artifact host adapter');
    const corruptDeletion = await hostDeps.artifactAction({ actionId: 'artifact.delete',
      input: { artifactId: corruptedDocumentId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context });
    expect(corruptDeletion, JSON.stringify(corruptDeletion)).toMatchObject({ artifactId: corruptedDocumentId, deleted: true });
    rawSettings = { executionRunsGuidanceEntries: [{ description: 'Missing identity' }] };
    http.delete.mockClear();
    expect(await executor.execute('artifact.delete', { artifactId: retainedRole.artifactId,
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: false, errorCode: 'role_source_incomplete' });
    expect(http.delete).not.toHaveBeenCalled();
    rawSettings = { executionRunsGuidanceEntries: null };
    http.delete.mockClear();
    expect(await executor.execute('artifact.delete', { artifactId: unrelatedRoleId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: false, errorCode: 'role_source_incomplete' });
    expect(http.delete).not.toHaveBeenCalled();
    expect(await executor.execute('artifact.delete', { artifactId: unclassifiedId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: false, errorCode: 'role_source_incomplete' });
    expect(http.delete).not.toHaveBeenCalled();
    expect(await executor.execute('artifact.delete', { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
      .toMatchObject({ ok: true, result: { artifactId, deleted: true } });
  });
  it.each(['html', 'builtin'] as const)('projects authored %s Home size and catalog availability without rewriting stale saved intent', async bodyKind => {
    const accountId = 'authored-home-account';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const homeArtifactId = buildHomeHubArtifactIdV1(accountId);
    const definition: WidgetDefinitionV1 = { v: 1, id: artifactId, name: 'Authored',
      sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' },
      body: bodyKind === 'builtin' ? { kind: 'builtin', id: 'usage_daily' }
        : { kind: 'html', source: { v: 1, entrypoint: 'index.html',
          files: { 'index.html': { mime: 'text/html', contentBase64: 'PGgxPkhlbGxvPC9oMT4=' } } } },
      inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
      provenance: { source: { kind: 'authored' } } };
    const instance = { v: 1 as const, id: 'authored-copy', definition: { kind: 'artifact' as const, artifactId }, bindings: {} };
    const second = { ...instance, id: 'authored-second' };
    const layout = HomeHubLayoutV1Schema.parse({ v: 1, order: [instance.id, second.id], hidden: [],
      items: [instance, second].map(copy => ({ kind: 'widget', instance: copy, size: 'medium', frameStyle: 'plain' })) });
    const wireRow = (id: string, header: Readonly<Record<string, unknown>>, body?: string) => ({ id,
      header: encodePlainArtifactStoredContent(header), ...(body ? { body: encodePlainArtifactStoredContent({ body }) } : {}),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    let inventoryReads = 0;
    let definitionBodyReads = 0;
    const definitionHeaderIds: string[] = [];
    const readDefinitionHeaders = (url: string, input: { projection: string; artifactIds: string[] }) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts/read');
      expect(input.projection).toBe('headers');
      const items = input.artifactIds.map(id => {
        expect(id).toBe(artifactId);
        definitionHeaderIds.push(id);
        return { artifactId: id, ok: true, artifact: wireRow(id, buildWidgetDefinitionArtifactHeaderV1(definition)) };
      });
      return { status: 200, data: { projection: 'headers', items } };
    };
    http.post.mockImplementation(async (url: string, input: Parameters<typeof readDefinitionHeaders>[1]) => {
      if (url.endsWith('/v3/automations/query')) return { status: 200, data: { automations: [], nextCursor: null } };
      return readDefinitionHeaders(url, input);
    });
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (new URL(url).pathname === '/v1/artifacts') {
        inventoryReads += 1;
        const items = [wireRow(artifactId, buildWidgetDefinitionArtifactHeaderV1(definition))];
        return { status: 200, data: new URL(url).searchParams.has('kind') ? { items, hasUnclassified: false } : items };
      }
      if (new URL(url).pathname === `/v1/artifacts/${artifactId}/access/grants`) return { status: 200,
        data: { artifactId, ownerAccountId: accountId, access: 'owner', grants: [] } };
      if (new URL(url).pathname === `/v1/artifacts/${artifactId}/access/recipients`) return { status: 200,
        data: { artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
          dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, callerDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          provenanceDataEncryptionKey: null, callerProvenanceDataEncryptionKey: null, recipients: [] } };
      if (url.endsWith(`/v1/artifacts/${artifactId}`)) {
        definitionBodyReads += 1;
        return { status: 200, data: wireRow(artifactId, buildWidgetDefinitionArtifactHeaderV1(definition), JSON.stringify(definition)) };
      }
      if (url.endsWith(`/v1/artifacts/${homeArtifactId}`)) return { status: 200,
        data: wireRow(homeArtifactId, { kind: HOME_HUB_ARTIFACT_KIND_V1, v: 1 }, JSON.stringify(layout)) };
      throw new Error(`unexpected_get:${url}`);
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'authored-home', serverHttpBaseUrl: 'https://authored-home.test' }));
    const described = await executor.execute('home.hub.layout.get', {}, { surface: 'cli', bypassApprovals: true });
    expect(described, JSON.stringify(described))
      .toMatchObject({ ok: true, result: { layout, sections: expect.arrayContaining([instance, second].map(copy =>
        expect.objectContaining({ id: copy.id, size: 'wide', frameStyle: 'plain' }))) } });
    expect({ inventoryReads, definitionHeaderIds, definitionBodyReads })
      .toEqual({ inventoryReads: 0, definitionHeaderIds: [artifactId], definitionBodyReads: 0 });
    http.post.mockClear();
    const catalog = await executor.execute('widgets.catalog.list', { surface: { serverId: 'authored-home', accountId, owner: { kind: 'home' } } },
      { surface: 'cli', bypassApprovals: true });
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) throw new Error(catalog.errorCode);
    const entries = WidgetInstanceActionOutputSchemasV1['widgets.catalog.list'].parse(catalog.result).entries;
    expect(entries.find(entry => entry.definition.kind === 'artifact' && entry.definition.artifactId === artifactId))
      .toMatchObject({ definition: { kind: 'artifact', artifactId }, availability: 'available', instanceCount: 2 });
    expect(http.post.mock.calls.filter(([url]) => !['/v1/artifacts/read', '/v2/sessions/lookup-by-tags', '/v3/automations/query']
      .some(path => String(url).endsWith(path)))).toEqual([]);
    expect(entries.some(entry => entry.definition.kind === 'builtin' && entry.definition.id === 'deployment_status')).toBe(false);
    if (bodyKind === 'builtin') {
      const { HOME_MONITOR_EVENT_REFS_V1 } = await import('@happier-dev/protocol/deployments/healthCheckV1');
      const { AutomationDefinitionDetailSchema, HomeMonitorStoredAutomationDefinitionV1Schema } =
        await import('@happier-dev/protocol/automations/automationApiV3');
      const neverRun = AutomationDefinitionDetailSchema.parse({
        id: 'release-monitor', name: 'Release monitor', description: null, enabled: true, targetType: null,
        existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        assignments: [], managedTarget: null, observationOnly: { kind: 'observationOnly', templateVersion: 1 },
        triggers: [{
          id: '33333333-3333-4333-8333-333333333333', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
          kind: 'pluginEvent', eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor, sourceSelectorId: '22222222-2222-4222-8222-222222222222',
          sourceContractVersion: 1, observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
          triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({ v: 1,
            definition: { kind: 'http', target: { endpoint: 'https://release.example/health', expectStatus: 200 },
              intervalSeconds: 300, timeoutMs: 1000, consecutiveFailuresBeforeAlerting: 1 } })),
        }],
      });
      http.post.mockImplementation(async (url: string, input: Parameters<typeof readDefinitionHeaders>[1]) => {
        if (url.endsWith('/v3/automations/query')) return { status: 200, data: { automations: [neverRun], nextCursor: null } };
        return readDefinitionHeaders(url, input);
      });
      expect(await executor.execute('widgets.catalog.list', { surface: { serverId: 'authored-home', accountId, owner: { kind: 'home' } } },
        { surface: 'cli', bypassApprovals: true })).toMatchObject({ ok: true, result: { entries: expect.arrayContaining([
        expect.objectContaining({ definition: { kind: 'builtin', id: 'deployment_status' }, availability: 'available' }),
      ]) } });
      for (const definitions of [
        { status: 503, data: { error: 'database_connection_unavailable' } },
        { status: 200, data: { automations: [], nextCursor: null } },
      ]) {
        http.post.mockImplementation(async (url: string, input: Parameters<typeof readDefinitionHeaders>[1]) => {
          if (url.endsWith('/v3/automations/query')) return definitions;
          return readDefinitionHeaders(url, input);
        });
        const afterFirstSave = await executor.execute('widgets.catalog.list', { surface: { serverId: 'authored-home', accountId, owner: { kind: 'home' } } },
          { surface: 'cli', bypassApprovals: true });
        if (!afterFirstSave.ok) throw new Error(afterFirstSave.errorCode);
        const entries = WidgetInstanceActionOutputSchemasV1['widgets.catalog.list'].parse(afterFirstSave.result).entries;
        expect(entries.some(entry => entry.definition.kind === 'builtin' && entry.definition.id === 'deployment_status')).toBe(false);
      }
    }
  });
  it.each(['widget-area-layout.v1', 'home-hub-layout.v1'])('refuses approved agent public publication of %s before transport', async kind => {
    http.get.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/v1/account/encryption')
      ? { mode: 'plain', updatedAt: 1 } : { id: artifactId, header: encodePlainArtifactStoredContent({ kind }),
        body: encodePlainArtifactStoredContent({ body: '{}' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }));
    const publicShare = { id: 'share-1', subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null,
      useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
    http.post.mockResolvedValue({ status: 200, data: { publicShare, viewerOrigin: 'https://public.example.test' } });
    const executor = createActionExecutor(deps());
    expect(await executor.execute('artifact.public_link.create', { artifactId }, { surface: 'cli',
      // The host resumes an approved invocation with this canonical execution context.
      bypassApprovals: true, authority: 'present_user',
      actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'session',
      presentUserConfirmation: { actionId: 'artifact.public_link.create' } })).toMatchObject({ ok: false, errorCode: 'artifact_kind_not_shareable' });
    expect(http.post).not.toHaveBeenCalled();
  });
  it('keeps native widgets available without a daemon and edits independent Home copies through the Account Artifact owner', async () => {
    const accountId = 'native-widget-account';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const homeArtifactId = buildHomeHubArtifactIdV1(accountId);
    const serverId = configuration.activeServerId;
    const copy = (id: string, sessionId: string) => ({ v: 1 as const, id,
      definition: { kind: 'builtin' as const, id: 'session_summary' },
      bindings: { session: { kind: 'value' as const, value: { serverId, sessionId } } } });
    let layout = HomeHubLayoutV1Schema.parse({ v: 1, order: ['one', 'two'], hidden: [],
      items: [{ kind: 'widget', instance: copy('one', 'A') }, { kind: 'widget', instance: copy('two', 'B'), frameStyle: 'plain', size: 'full' }] });
    let version = 1;
    const selectedSessionId = 'c000000000000000000000003';
    const selectedSession = V2SessionByIdResponseSchema.parse({ session: { id: selectedSessionId, seq: 1, createdAt: 1, updatedAt: 1,
      active: false, activeAt: 1, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ host: 'offline-session-host', path: join(root, 'workspace') }), metadataVersion: 1,
      agentState: null, agentStateVersion: 1,
    } });
    const row = () => ({ id: homeArtifactId,
      header: encodePlainArtifactStoredContent({ kind: HOME_HUB_ARTIFACT_KIND_V1, v: 1, title: 'Home layout' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(layout) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
      headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version });
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: AccountEncryptionCurrentnessResponseSchema.parse({
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      }) };
      if (new URL(url).pathname === `/v2/sessions/${selectedSessionId}`) return { status: 200,
        data: selectedSession };
      if (new URL(url).pathname === '/v2/sessions' || new URL(url).pathname === '/v2/sessions/active') return { status: 200,
        data: { sessions: [createCompactSessionListRowFixture(selectedSession.session)], nextCursor: null, hasNext: false } };
      if (url.endsWith(`/v1/artifacts/${homeArtifactId}`)) return { status: 200, data: row() };
      throw new Error(`unexpected_get:${url}`);
    });
    http.post.mockImplementation(async (url: string, wire: Record<string, unknown> | Buffer) => {
      if (new URL(url).pathname === '/v2/sessions/read-batch') return { status: 200, data: createSessionReadBatchResponseFixture({ request: wire, sessions: [selectedSession.session] }) };
      if (new URL(url).pathname === '/v2/sessions/query') return { status: 200, data: createCompactSessionListQueryResponseFixture({
        sessions: [{ ...selectedSession.session, responsibleAccountId: null, responsibleAccount: null,
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
          viewer: { latestFailureSeq: null, readState: { state: 'not_started' }, relevance: { relevant: false, reasons: [] },
            attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
            follow: { follows: false, notificationLevel: 'none' }, notification: { level: 'none', source: 'preference' } },
        }], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
      }) };
      expect(url).toBe(`https://native-home.test/v1/artifacts/${homeArtifactId}`);
      const input = readCarrierMutation(wire);
      expect(input.expectedBodyVersion).toBe(version);
      const content = decodePlainArtifactStoredContent(input.body as string);
      if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string') throw new Error('invalid Artifact body');
      layout = HomeHubLayoutV1Schema.parse(JSON.parse(content.body));
      version += 1;
      return { status: 200, data: { success: true, headerVersion: version, bodyVersion: version } };
    });
    const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: selectedSessionId, mode: 'plain', ctx: null, serverId, serverHttpBaseUrl: 'https://native-home.test' }));
    const context = { surface: 'cli', serverId, bypassApprovals: true } as const;
    const described = await executor.execute('home.hub.layout.get', {}, context);
    expect(described, JSON.stringify(described)).toMatchObject({ ok: true, result: {
      availableWidgetIds: BUILTIN_WIDGET_DESCRIPTORS_V1.map(widget => widget.key),
      layout: { items: [{ instance: copy('one', 'A') }, { instance: copy('two', 'B') }] },
    } });
    expect(http.post).not.toHaveBeenCalled();
    const edited = await executor.execute('home.hub.layout.update', { intent: { kind: 'widget_inputs', instanceId: 'one',
      bindings: copy('one', selectedSessionId).bindings } }, context);
    expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true });
    expect(layout.items).toMatchObject([{ instance: copy('one', selectedSessionId) }, { instance: copy('two', 'B'), frameStyle: 'plain', size: 'full' }]);
    expect(layout.items).toHaveLength(2);
  });
  const checkoutReadActions = ['artifact.publish_from_file', 'artifact.create', 'artifact.update', 'session.board.item.upsert'] as const;
  const checkoutReadCases = [
    ...checkoutReadActions.flatMap(actionId => (['guest', 'owner unnamed (isolation off)',
      'owner unnamed (isolation on)', 'unknown other person'] as const).map(scenario => ({ actionId, scenario }))),
    ...(['artifact.create', 'artifact.update'] as const).map(actionId => ({ actionId, scenario: 'recorded separate user' as const })),
  ];
  it.each(checkoutReadCases)(
    'uses the admitted checkout for $actionId ($scenario)',
    async ({ actionId, scenario }) => {
      const directory = join(root, 'workspace');
      await writeFile(join(directory, 'fixture.html'), '<h1>Test fixture</h1>');
      const sessionId = 'c000000000000000000000001';
      const machineId = 'local-machine';
      const guest = 'fixture-guest';
      const custodian = 'fixture-custodian';
      const accountId = scenario === 'guest' || scenario === 'recorded separate user' ? guest : custodian;
      await updateMachineRegistration(() => ({ machineId, accountId: custodian }));
      if (scenario === 'recorded separate user') {
        const trackingKey = legacyPidSessionTrackingKey(process.pid);
        await writeSessionMarker({
          trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon',
          commandSecretCustody: { kind: 'member', accountId, stateRoot: root, requesterIdentity: {
            kind: 'isolated', separationRequired: true, homeServerIdentityId: 'home', requester: { serverId: 'home', accountId, machineId, installationId: 'fixture-installation' },
          } },
        });
        onTestFinished(() => removeSessionMarker(trackingKey));
      }
      const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
      const metadata = { machineId, path: directory };
      http.get.mockImplementation(async (url: string) => {
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200,
          data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (url.endsWith(`/v1/artifacts/${artifactId}`)) return { status: 200, data: {
          id: artifactId, header: encodePlainArtifactStoredContent({ kind: 'html' }),
          body: encodePlainArtifactStoredContent({ body: 'Test fixture' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        } };
        throw new Error(`unexpected_get:${url}`);
      });
      http.post.mockImplementation(async (_url: string, wire: Record<string, unknown> | Buffer) => {
        const input = readCarrierMutation(wire);
        return { status: 200, data: { success: true, id: input.id ?? artifactId, headerVersion: 2, bodyVersion: 2 } };
      });
      const admitRequesterArtifactCheckout = vi.fn<NonNullable<Parameters<typeof createCliActionDeps>[0]['admitRequesterArtifactCheckout']>>(
        async (_context, runsAsMember) => scenario === 'owner unnamed (isolation off)'
          || (scenario === 'recorded separate user' && !runsAsMember) ? null : ({
          errorCode: 'filesystem_identity_custody_unavailable',
          error: 'Requester-bound filesystem IO is unavailable on this Machine',
          details: { reason: 'requester_identity_unavailable' },
        }));
      const host = createCliActionDeps({ token, credentials: { token, encryption: null },
        sessionId, mode: 'plain', ctx: null, getCurrentSessionMetadata: () => metadata,
        rawSession: { ...metadata, metadata: JSON.stringify(metadata) }, admitRequesterArtifactCheckout,
      });
      const context = {
        surface: 'agent', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        defaultSessionId: sessionId, authority: 'account_automation', runtimeAccountId: accountId,
        bypassApprovals: true, presentUserConfirmation: { actionId },
        actionRequestAttributionV1: { requestRef: 'workspace-read',
          requester: accountId === guest ? { serverId: 'home', accountId } : null,
          ...(scenario === 'unknown other person' ? { fromAnotherPerson: true as const } : {}),
          persona: { serverId: 'home', sessionId }, origin: null },
      } satisfies ActionExecutorContext;
      const path = 'fixture.html';
      const result = await (async () => {
        const executor = workspaceArtifactExecutor(host);
        switch (actionId) {
          case 'artifact.publish_from_file': return executor.execute(actionId, { path }, context);
          case 'artifact.create': return executor.execute(actionId, { artifactId, header: { kind: 'html' }, uploadPath: path }, context);
          case 'artifact.update': return executor.execute(actionId, {
            artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: { kind: 'html' }, uploadPath: path,
          }, context);
          case 'session.board.item.upsert': return host.sessionBoardPrepareItem!({ context, input: { sessionId, itemId: 'page',
            expectedItemRevision: null, destination: 'transcript', item: { v: 1, title: 'Test page', frame: 'card',
              height: { mode: 'auto', fallback: 'regular' }, source: { kind: 'hostedHtml', publicationSource: { path } } },
          } });
        }
      })();
      if (scenario === 'owner unnamed (isolation on)' || scenario === 'owner unnamed (isolation off)') {
        expect(admitRequesterArtifactCheckout).not.toHaveBeenCalled();
        if (actionId === 'session.board.item.upsert') {
          expect(result, JSON.stringify(result)).toMatchObject({ item: { source: { kind: 'hostedHtml', source: { entrypoint: 'index.html' } } } });
        } else {
          expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
          expect(http.post).toHaveBeenCalled();
        }
      } else {
        const code = scenario === 'unknown other person' && actionId !== 'session.board.item.upsert'
          ? 'permission_denied' : 'filesystem_identity_custody_unavailable';
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: code });
        expect(http.post).not.toHaveBeenCalled();
      }
    },
  );

  it('uses the Workflow Run context when refusing a guest workspace Action read', async () => {
    const directory = join(root, 'workspace');
    await writeFile(join(directory, 'result.txt'), 'guest bytes');
    const machineId = 'local-machine';
    const guest = 'fixture-guest';
    const actionId = 'artifact.publish_from_file' as const;
    const token = `header.${Buffer.from(JSON.stringify({ sub: guest })).toString('base64url')}.signature`;
    await updateMachineRegistration(() => ({ machineId, accountId: 'fixture-custodian' }));
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    const host = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'session', mode: 'plain', ctx: null,
      getCurrentSessionMetadata: () => ({ machineId, path: directory }),
      rawSession: { machineId, path: directory, metadata: JSON.stringify({ machineId, path: directory }) } });
    const executor = workspaceArtifactExecutor(host);
    const input = { path: 'result.txt', workspace: { machineId, rootPath: directory } };
    const context = {
      surface: 'agent' as const, authority: 'account_automation' as const,
      runtimeAccountId: guest, bypassApprovals: true,
      actionRequestAttributionV1: { requestRef: 'guest-workflow-action', requester: { serverId: 'home', accountId: guest },
        persona: { serverId: 'home', sessionId: 'session' }, origin: null },
      presentUserConfirmation: { actionId },
    };
    const expectRefusal = (result: unknown, error: string) => {
      expect(result).toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable',
        error, details: { reason: 'requester_identity_unavailable' } });
    };
    await expectRefusal(await executor.execute(actionId, input, {
      ...context, actionCaller: { kind: 'workflowRun' as const, runId: 'workflow-run', authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } }, runtimeRunId: 'workflow-run',
    }), "A guest's Workflow can't save files from this workspace in an Action step. Ask the computer's owner to save the file.");
    await expectRefusal(await executor.execute(actionId, input, {
      ...context, actionCaller: { kind: 'host' as const },
    }), 'Requester-bound filesystem IO is unavailable on this Machine');
    await expectRefusal(await executor.execute(actionId, { path: 'result.txt' }, {
      ...context, actionCaller: { kind: 'workflowRun' as const, runId: 'workflow-run', authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } },
      defaultSessionId: 'session', runtimeRunId: 'workflow-run',
    }), 'Requester-bound filesystem IO is unavailable on this Machine');
    expect(http.post).not.toHaveBeenCalled();
  });
  it('prepares a host-selected Session board publication from its mapped Machine workspace', async () => {
    await writeFile(join(root, 'workspace', 'document.html'), '<h1>Machine workspace</h1>');
    const sessionId = 'c000000000000000000000001';
    const metadata = { machineId: 'local-machine', path: 'relative/workspace', sessionWorkspaceLocationV1: {
      v: 1, machineId: 'local-machine', agentPath: 'relative/workspace', machinePath: join(root, 'workspace'),
    } };
    http.get.mockImplementation(async (url: string) => ({ status: 200, data:
      url.endsWith('/v1/account/encryption/currentness')
        ? { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
        : { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
          machineId: metadata.machineId, path: metadata.path, metadata: JSON.stringify(metadata) }) } }));
    const host = createCliActionDeps({ token: 'token', credentials: { token: 'token', encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null });
    const prepared = await host.sessionBoardPrepareItem!({ context: { defaultSessionId: sessionId, runtimeAccountId: 'owner', actionCaller: { kind: 'host' } },
      input: { sessionId, itemId: 'page', expectedItemRevision: null, destination: 'transcript', item: {
        v: 1, title: 'Machine workspace', frame: 'card', height: { mode: 'auto', fallback: 'regular' },
        source: { kind: 'hostedHtml', publicationSource: { path: 'document.html' } },
      } } });
    expect(http.get.mock.calls.some(([url]) => String(url).includes(`/v2/sessions/${sessionId}`))).toBe(true);
    expect(prepared).toMatchObject({ item: { source: { kind: 'hostedHtml', source: { entrypoint: 'index.html' } } } });
  });
  it('creates, updates, reads and publishes private HTML through approved Artifact Actions without byte-bearing URLs', async () => {
    await writeFile(join(root, 'workspace', 'document.html'), '<h1>Published HTML</h1>');
    let row: Record<string, unknown> = {};
    let version = 0;
    http.get.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/v1/account/encryption')
      ? { mode: 'plain', updatedAt: 1 } : url.endsWith('/html-preview')
      ? { url: `https://isolated.example/a/${row.id}` } : url.includes('/blobs/')
      ? ArtifactBlobWriteV1Schema.parse(row.blob) : row }));
    http.post.mockImplementation(async (_url: string, wire: Record<string, unknown> | Buffer) => {
      const input = readCarrierMutation(wire);
      version += 1;
      row = { ...row, ...input, id: input.id ?? row.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      return { status: 200, data: { ...row, success: true } };
    });
    const executor = workspaceArtifactExecutor(deps());
    const context = { surface: 'cli' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'session', runtimeAccountId: 'owner' };
    await expect(executor.execute('artifact.create', { artifactId, header: { kind: 'html' }, body: '<h1>Private HTML</h1>' },
      { ...context, presentUserConfirmation: { actionId: 'artifact.create' } })).resolves.toEqual({ ok: true, result: { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } },
        automationNotices: [{ code: 'action_automations_not_checked', reason: ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 }] });
    await expect(executor.execute('artifact.update', { artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'html' }, uploadPath: 'document.html' }, { ...context, presentUserConfirmation: { actionId: 'artifact.update' } }))
      .resolves.toEqual({ ok: true, result: { artifactId, revision: { headerVersion: 2, bodyVersion: 2 } },
        automationNotices: [{ code: 'action_automations_not_checked', reason: ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 }] });
    const read = await executor.execute('artifact.get', { artifactId }, context);
    expect(read).toMatchObject({ ok: true, result: { artifact: { header: { kind: 'html' },
      body: { mime: 'text/html', sizeBytes: Buffer.byteLength('<h1>Published HTML</h1>') } } } });
    expect(read).not.toHaveProperty('result.previewUrl');
    expect(read).not.toHaveProperty('result.previewError');
    const published = await executor.execute('artifact.publish_from_file', { path: 'document.html' },
      { ...context, presentUserConfirmation: { actionId: 'artifact.publish_from_file' } });
    expect(published).toEqual({ ok: true, result: { artifactId: row.id, revision: { headerVersion: 3, bodyVersion: 3 } },
      automationNotices: [{ code: 'action_automations_not_checked', reason: ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 }] });
    expect(decodePlainArtifactStoredContent(row.header as string)).toMatchObject({ kind: 'html', mime: 'text/html' });
    expect(http.post.mock.calls.some(([url]) => String(url).includes('/public-shares'))).toBe(false);
    expect(http.get.mock.calls.some(([url]) => String(url).endsWith('/html-preview'))).toBe(false);
  });
  it('publishes a declared folder entrypoint through the approved Artifact Action as the exact acquired bundle', async () => {
    await mkdir(join(root, 'workspace', 'site', 'pages'), { recursive: true });
    await mkdir(join(root, 'workspace', 'site', 'assets'));
    const assets = {
      'pages/index.html': { mime: 'text/html', bytes: Buffer.from('<script type="module" src="../assets/main.js"></script>') },
      'assets/main.js': { mime: 'text/javascript', bytes: Buffer.from('import "./dep.mjs"; fetch("../data.json")') },
      'assets/dep.mjs': { mime: 'text/javascript', bytes: Buffer.from('document.body.dataset.loaded="yes"') },
      'assets/style.css': { mime: 'text/css', bytes: Buffer.from('@font-face {src:url("./font.woff2")}') },
      'assets/icon.png': { mime: 'image/png', bytes: Buffer.from([137, 80, 78, 71, 0, 255]) },
      'assets/font.woff2': { mime: 'font/woff2', bytes: Buffer.from([119, 79, 70, 50, 0, 255]) },
      'data.json': { mime: 'application/json', bytes: Buffer.from('{"value":42}') },
    };
    for (const [path, asset] of Object.entries(assets)) await writeFile(join(root, 'workspace', 'site', path), asset.bytes);
    const bundle = { v: 1, entrypoint: 'pages/index.html', files: Object.fromEntries(Object.entries(assets)
      .map(([path, asset]) => [path, { mime: asset.mime, contentBase64: asset.bytes.toString('base64') }])) };
    let publication: Record<string, unknown> = {};
    http.get.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/v1/account/encryption')
      ? { mode: 'plain', updatedAt: 1 } : { url: 'https://isolated.example/a/published' } }));
    http.post.mockImplementation(async (_url: string, wire: unknown) => {
      publication = readCarrierMutation(wire);
      return { status: 200, data: { id: publication.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const executor = workspaceArtifactExecutor(deps());
    const context = { surface: 'cli', actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'session', runtimeAccountId: 'owner', presentUserConfirmation: { actionId: 'artifact.publish_from_file' } } as const;
    const result = await executor.execute('artifact.publish_from_file', { path: 'site', entrypoint: 'pages/index.html', title: 'Experiment' }, context);
    expect(result).toEqual({ ok: true, result: { artifactId: publication.id, revision: { headerVersion: 1, bodyVersion: 1 } },
      automationNotices: [{ code: 'action_automations_not_checked', reason: ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 }] });
    expect(decodePlainArtifactStoredContent(String(publication.header))).toMatchObject({ title: 'Experiment', kind: 'html', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 });
    const blob = ArtifactBlobWriteV1Schema.parse(publication.blob);
    if (!blob.content || blob.content.t !== 'plain') throw new Error('Expected plaintext publication blob');
    expect(JSON.parse(Buffer.from(blob.content.v, 'base64').toString('utf8'))).toEqual(bundle);
    expect(openCreatedDetails(publication)).toMatchObject({ source: {
      sessionId: 'session', machineId: 'local-machine', path: 'site',
    } });
    http.post.mockClear();
    await expect(executor.execute('artifact.publish_from_file', { path: 'site', entrypoint: '../index.html' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    await expect(executor.execute('artifact.publish_from_file', { path: 'site' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden' });
    expect(http.post).not.toHaveBeenCalled();
  });
  it.each([
    { mode: 'mounted', surface: 'cli', replay: false, delivered: true },
    { mode: 'failed mounted delivery', surface: 'cli', replay: false, delivered: false },
    { mode: 'approved replay without a private presenter', surface: 'cli', replay: true, delivered: false },
    { mode: 'agent without a private presenter', surface: 'agent', replay: false, delivered: false },
    { mode: 'MCP without a private presenter', surface: 'mcp', replay: false, delivered: false },
    { mode: 'plugin without a private presenter', surface: 'plugin', replay: false, delivered: false },
  ] as const)('keeps the fragment private for $mode', async ({ mode, surface, replay, delivered }) => {
    const publicShare = { id: 'public-share', subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null,
      useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
    http.get.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/v1/account/encryption') ? { mode: 'plain', updatedAt: 1 }
      : { id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Note' }),
        body: encodePlainArtifactStoredContent({ body: 'note' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }));
    http.post.mockResolvedValue({ status: 200, data: { publicShare, viewerOrigin: 'https://public.example.test' } });
    const presented: ArtifactPublicLinkIssuedV1[] = [];
    const present = mode === 'mounted' || mode === 'failed mounted delivery' ? (link: ArtifactPublicLinkIssuedV1) => {
      presented.push(link);
      if (!delivered) throw new Error(link.secret);
    } : undefined;
    const execute = deps(present).artifactAction;
    if (!execute) throw new Error('Expected the composed Artifact host');
    const result = await execute({ actionId: ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1, input: { artifactId },
      context: { surface, authority: 'present_user',
        ...(replay ? { approvedActionReplay: { artifactId: 'approval' } } : {}) } });

    if (!present) {
      expect(result).toMatchObject({ ok: false, errorCode: 'public_link_delivery_unavailable', effectAttempted: false });
      expect(http.post).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain('#k=');
      return;
    }
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(new URL(String(http.post.mock.calls[0]?.[0])).pathname).toBe('/v1/public-shares');
    if (delivered) {
      expect(result).toMatchObject({ publicShare });
      expect(presented[0]?.url).toMatch(/^https:\/\/public.example.test\/s\/[^#]+#k=.+$/);
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'public_link_delivery_unavailable', effectAttempted: true,
        details: { artifactId, shareId: publicShare.id } });
      expect(result).toHaveProperty('error', expect.stringMatching(/created.*Revoke/));
    }
    expect(result).not.toHaveProperty('url');
    expect(JSON.stringify(result)).not.toContain('#k=');
    if (presented[0]) {
      expect(JSON.stringify(result)).not.toContain(presented[0].secret);
      expect(JSON.stringify(http.post.mock.calls[0]?.[1])).not.toContain(presented[0].secret);
    }
  });

  it('lists and revokes owner public links while creation requires private delivery', async () => {
    const publicShare = { id: 'share-1', subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null,
      useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
    const row = { id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Note' }),
      body: encodePlainArtifactStoredContent({ body: 'note' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const exact = `/v1/artifacts/${artifactId}`;
    http.get.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/v1/account/encryption') ? { mode: 'plain', updatedAt: 1 }
      : url.includes('/v1/public-shares') ? { publicShares: [publicShare] } : row }));
    http.post.mockImplementation(async (url: string, wire: unknown) => {
      if (new URL(url).pathname !== '/v1/artifacts/read') throw new Error('Unexpected public link write');
      return artifactReadResponse(wire, id => id === artifactId ? row : null);
    });
    http.delete.mockResolvedValue({ status: 200, data: { success: true } });
    const executor = createActionExecutor(deps());
    const context = { surface: 'cli' as const, authority: 'present_user' as const };
    await expect(executor.execute('artifact.public_link.list', { artifactId },
      { ...context, presentUserConfirmation: { actionId: 'artifact.public_link.list' } })).resolves.toEqual({ ok: true, result: { publicShares: [{ ...publicShare, networkOff: false }] } });
    await expect(executor.execute('artifact.public_link.revoke', { artifactId, shareId: 'share-1' },
      { ...context, presentUserConfirmation: { actionId: 'artifact.public_link.revoke' } })).resolves.toMatchObject({ ok: true, result: { revoked: true } });
    const fullReads = http.get.mock.calls.filter(([url]) => new URL(String(url)).pathname === exact).length;
    const fullBatches = http.post.mock.calls.filter(([url, wire]) => new URL(String(url)).pathname === '/v1/artifacts/read'
      && (!wire || typeof wire !== 'object' || Reflect.get(wire, 'projection') !== 'headers')).length;
    expect(fullReads + fullBatches).toBe(0);
    await expect(executor.execute('artifact.public_link.create', { artifactId },
      { ...context, presentUserConfirmation: { actionId: 'artifact.public_link.create' } })).resolves.toMatchObject({
      ok: false, errorCode: 'public_link_delivery_unavailable', effectAttempted: false,
    });
    expect(http.post.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/public-shares')).toBe(false);
  });
  it.each([
    { actionId: ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1, entry: 'host', decision: 'approve' },
    { actionId: 'session.public_link.create', entry: 'host', decision: 'approve' },
    { actionId: ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1, entry: 'command', decision: 'approve' },
    { actionId: 'session.public_link.create', entry: 'command', decision: 'approve' },
    { actionId: ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1, entry: 'command', decision: 'reject' },
    { actionId: 'session.public_link.create', entry: 'command', decision: 'reject' },
  ] as const)(
    '$entry records terminal $decision for $actionId after an explicit approval decision', async ({ actionId, entry, decision }) => {
      const accountId = 'cli-public-link-account';
      const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
      const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
      const serverId = configuration.activeServerId;
      const serverIdentityId = 'srv_cli-public-link';
      const serverHttpBaseUrl = 'https://cli-public-link.test';
      const sessionId = 'c000000000000000000000001';
      const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {
        ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId },
      } });
      vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        throw new Error(`unexpected_fetch:${path}`);
      }));
      const rows = new Map<string, Record<string, unknown>>();
      rows.set(artifactId, { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: 'html', title: 'Shared visual', requestedCapabilities: { network: 'open' } }),
        body: encodePlainArtifactStoredContent({ body: '<p>Shared visual</p>', mime: 'text/html' }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
      const publicWrites: unknown[] = [];
      const privateLinks: ArtifactPublicLinkIssuedV1[] = [];
      http.request.mockImplementation(async ({ method, url, data }: { method: string; url: string; data?: unknown }) => {
        if (method === 'POST') return http.post(url, data);
        if (method === 'GET') return http.get(url);
        throw new Error(`unexpected_request:${method}`);
      });
      http.get.mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: AccountEncryptionCurrentnessResponseSchema.parse({
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        }) };
        if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
        if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: createSessionRecordFixture({
          id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
          metadata: JSON.stringify({ machineId: 'local-machine', path: join(root, 'workspace') }),
        }) }) };
        const id = path.split('/').at(-1)!;
        if (path.startsWith('/v1/artifacts/')) return { status: rows.has(id) ? 200 : 404, data: rows.get(id) };
        throw new Error(`unexpected_get:${path}`);
      });
      // Replace HTTP persistence only: the CLI's credential-derived authority,
      // Action approval policy, carrier codecs and versioned CAS remain real.
      http.post.mockImplementation(async (url: string, wire: unknown) => {
        const path = new URL(url).pathname;
        if (path === '/v1/auth/api-tokens/list') return { status: 200, data: { tokens: [] } };
        if (path === '/v1/artifacts/read') {
          const { artifactIds } = ArtifactReadBatchInputV1Schema.parse(wire);
          const items = artifactIds.map(id => {
            const artifact = rows.get(id);
            return artifact ? { artifactId: id, ok: true, artifact, recipientCensus: null }
              : { artifactId: id, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
          });
          return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({ items }) };
        }
        if (path === '/v1/artifacts') {
          const mutation = readCarrierMutation(wire);
          const id = String(mutation.id);
          rows.set(id, { ...mutation, id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
          return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
        }
        if (path.startsWith('/v1/artifacts/')) {
          const id = path.split('/').at(-1)!;
          const current = rows.get(id)!;
          const mutation = readCarrierMutation(wire);
          if (mutation.expectedHeaderVersion !== current.headerVersion || mutation.expectedBodyVersion !== current.bodyVersion) {
            return { status: 200, data: { success: false, error: 'version-mismatch' } };
          }
          const next = { ...current, ...mutation, headerVersion: Number(current.headerVersion) + 1,
            bodyVersion: Number(current.bodyVersion) + 1 };
          rows.set(id, next);
          return { status: 200, data: { success: true, headerVersion: next.headerVersion, bodyVersion: next.bodyVersion } };
        }
        if (path !== '/v1/public-shares') throw new Error(`unexpected_post:${path}`);
        publicWrites.push(wire);
        return { status: 200, data: { publicShare: { id: 'share-1', subject: {
          kind: actionId === 'artifact.public_link.create' ? 'artifact' : 'session',
          id: actionId === 'artifact.public_link.create' ? artifactId : sessionId,
        }, expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false,
        createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' }, viewerOrigin: 'https://public.example.test' } };
      });
      const executor = createCliActionExecutor({ token, credentials, serverId, serverHttpBaseUrl,
        serverIdentityId, sessionId, mode: 'plain', ctx: null,
        rawSession: { machineId: 'local-machine', path: join(root, 'workspace'),
          metadata: JSON.stringify({ machineId: 'local-machine', path: join(root, 'workspace') }) },
        pluginActionExecutionOwner: 'current_process',
        onPublicLinkIssued: link => { privateLinks.push(link); },
        accountServerActionDeps: createAccountServerActionDeps({ token, credentials, serverId, serverIdentityId, serverHttpBaseUrl }),
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
          credentials, machineId: 'local-machine', serverId, serverApiUrl: serverHttpBaseUrl,
        }),
      });
      const input = actionId === 'artifact.public_link.create' ? { artifactId } : { sessionId };
      // A signed-in terminal can make the explicit decision on the open Ask.
      const context = { surface: 'cli' as const, defaultSessionId: sessionId, serverId,
        serverIdentityId, defaultSessionMachineId: 'local-machine', actionRequestId: 'public-link-request' };
      const invokeCommand = async (requestedActionId: ActionId, requestedInput: unknown): Promise<ActionExecuteResult> => {
        const output = captureConsoleJsonOutput();
        try {
          await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => cmdSessionActionsExecute([
            'actions', 'execute', sessionId, requestedActionId, '--input-json', JSON.stringify(requestedInput), '--json',
          ], { readCredentialsFn: async () => credentials }));
          const envelope = output.json<
            Readonly<{ ok: true; data: { result: unknown } }>
            | Readonly<{ ok: false; error: { code: string; message?: string } }>
          >();
          return envelope.ok ? { ok: true, result: envelope.data.result }
            : { ok: false, errorCode: envelope.error.code, error: envelope.error.message ?? envelope.error.code };
        } finally { output.restore(); }
      };
      const created = entry === 'command' ? await invokeCommand(actionId, input) : await executor.execute(actionId, input, context);
      expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
      if (!created.ok || typeof created.result !== 'object' || created.result === null || !('artifactId' in created.result)) {
        throw new Error('Expected durable public-link approval');
      }
      const approvalId = String(created.result.artifactId);
      const readApproval = () => {
        const body = decodePlainArtifactStoredContent(String(rows.get(approvalId)?.body));
        if (!body || typeof body !== 'object' || !('body' in body)) throw new Error('Expected plain approval body');
        return ApprovalRequestV2Schema.parse(JSON.parse(String(body.body)));
      };
      const pending = readApproval();
      expect(pending).toMatchObject({ status: 'open', actionId, actionArgs: input,
        approval: { flow: 'deferred' } });
      expect(publicWrites).toEqual([]);
      const decideInput = { artifactId: approvalId, decision };
      const decided = entry === 'command' ? await invokeCommand('approval.request.decide', decideInput)
        : await executor.execute('approval.request.decide', decideInput, context);
      const settled = readApproval();

      if (decision === 'reject') {
        expect(decided).toMatchObject({ ok: true, result: { status: 'rejected' } });
        expect(settled.status).toBe('rejected');
        expect(publicWrites).toEqual([]);
      } else if (entry === 'command' && actionId === ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1) {
        expect(decided).toMatchObject({ ok: true, result: { status: 'failed',
          execution: { ok: false, errorCode: 'public_link_delivery_unavailable', effectAttempted: false } } });
        expect(settled.status).toBe('failed');
        expect(publicWrites).toEqual([]);
      } else {
        expect(decided).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(settled.status).toBe('executed');
        expect(publicWrites).toHaveLength(1);
        if (actionId === ARTIFACT_PUBLIC_LINK_CREATE_ACTION_ID_V1) {
          expect(privateLinks).toHaveLength(1);
          const secret = privateLinks[0]!.secret;
          expect(JSON.stringify({ decided, settled, publicWrites }).includes(secret)).toBe(false);
        }
      }
    },
  );
  it('delivers an approved Artifact fragment only through the mounted host', async () => {
    const issued: ArtifactPublicLinkIssuedV1[] = [];
    const publicShare = { id: 'share-1', subject: { kind: 'artifact', id: artifactId }, expiresAt: null, maxUses: null,
      useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
    http.get.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/v1/account/encryption') ? { mode: 'plain', updatedAt: 1 }
      : { id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Note' }),
      body: encodePlainArtifactStoredContent({ body: 'note' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }));
    http.post.mockResolvedValue({ status: 200, data: { publicShare, viewerOrigin: 'https://public.example.test' } });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"artifact.public_link.create": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps(link => { issued.push(link); }) });
    const result = await executor.execute('artifact.public_link.create', { artifactId },
      { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'artifact.public_link.create' } });
    expect(result).toMatchObject({ ok: true, result: { publicShare: { ...publicShare, networkOff: false } } });
    expect(issued).toHaveLength(1);
    expect(JSON.stringify(result).includes(issued[0]!.secret)).toBe(false);
    expect(issued[0]?.url).toBe(`https://public.example.test/s/${issued[0]?.lookupId}#k=${issued[0]?.secret}`);
    expect(JSON.stringify(http.post.mock.calls[0]?.[1])).not.toContain(issued[0]?.secret);
    expect(http.post.mock.calls[0]?.[1]).not.toHaveProperty('encryptedDataKey');
  });
  it('creates and reads Account content through the Action executor and existing mode-aware store', async () => {
    let row: unknown;
    http.get.mockImplementation(async (url: string) => ({ status: 200,
      data: url.endsWith('/v1/account/encryption') ? { mode: 'plain', updatedAt: 1 }
        : new URL(url).pathname === '/v1/artifacts' ? artifactListResponse(url, [row]) : row }));
    http.post.mockImplementation(async (_url: string, value: Record<string, unknown>) => {
      row = { ...value, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: { id: value.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"artifact.create": Object.keys(ActionSurfaceSchema.shape), "artifact.get": Object.keys(ActionSurfaceSchema.shape), "artifact.list": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps() });
    await expect(executor.execute('artifact.create', { artifactId, header: { title: 'Note', kind: 'published.v1' }, body: 'note' },
      { surface: 'cli', presentUserConfirmation: { actionId: 'artifact.create' } })).resolves.toMatchObject({ ok: true,
        result: { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } } });
    await expect(executor.execute('artifact.get', { artifactId }, { surface: 'cli' })).resolves.toMatchObject({ ok: true,
      result: { artifact: { artifactId, header: { title: 'Note' }, body: 'note', access: 'owner' } } });
    await expect(executor.execute('artifact.list', { search: 'Note', kind: 'published.v1', sort: 'title_asc' }, { surface: 'cli' }))
      .resolves.toMatchObject({ ok: true, result: { items: [{ artifactId, header: { title: 'Note' } }] } });
  });

  it('creates a Plain item for the Team the Action names, or passes on why the Home refused', async () => {
    const owner = { kind: 'team', teamId: 'team-1' } as const;
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    const executor = createActionExecutor({
      readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings,
        approvalWaivedSurfaces: { 'artifact.create': Object.keys(ActionSurfaceSchema.shape) } }), ...deps() });
    const create = () => executor.execute('artifact.create', { artifactId, owner, header: { title: 'Note' }, body: 'note' },
      { surface: 'cli', presentUserConfirmation: { actionId: 'artifact.create' } });
    http.post.mockImplementationOnce(async (_url: string, value: { id: string }) => ({ status: 200, data: { id: value.id, headerVersion: 1, bodyVersion: 1,
      owner, access: 'admin', canManageGrants: true, canDelete: true } }));
    await expect(create()).resolves.toMatchObject({ ok: true, result: { artifactId } });
    expect(http.post.mock.calls[0]?.[1]).toMatchObject({ id: artifactId, owner });
    http.post.mockResolvedValueOnce({ status: 403, data: { error: 'artifact_access_forbidden' } });
    await expect(create()).resolves.toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
  });

  it('preserves quota details through the public Action failure envelope', async () => {
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    http.post.mockResolvedValue({ status: 413, data: { error: 'quota_exceeded', budget: 'account', limitBytes: 10, usedBytes: 20 } });
    const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"artifact.create": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...deps() });
    await expect(executor.execute('artifact.create', { artifactId, header: {}, body: 'note' },
      { surface: 'cli', presentUserConfirmation: { actionId: 'artifact.create' } })).resolves.toMatchObject({
        ok: false, errorCode: 'quota_exceeded', details: { budget: 'account', limitBytes: 10, usedBytes: 20 },
      });
  });

  it('exports authenticated binary bytes to the caller workspace without overwriting or escaping it', async () => {
    const accountId = 'export-account';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const sessionId = 'c000000000000000000000001';
    const machineId = 'local-machine';
    const serverId = configuration.activeServerId;
    const serverIdentityId = 'srv_cli-export-home';
    const serverHttpBaseUrl = 'https://cli-export.test';
    const metadata = JSON.stringify({ machineId, path: join(root, 'workspace') });
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } });
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
      throw new Error(`unexpected_fetch:${path}`);
    }));
    const bytes = Buffer.from([0xff, 0, 42]);
    const body = { blobId: '22222222-2222-4222-8222-222222222222', mime: 'application/pdf', sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') };
    const artifact = { id: artifactId, header: encodePlainArtifactStoredContent({ kind: 'file', title: 'Binary' }),
      body: encodePlainArtifactStoredContent({ body }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ownerAccountId: 'owner', access: 'view', encryptionMode: 'plain',
      headerVersion: 2, bodyVersion: 2, seq: 1, createdAt: 1, updatedAt: 1 };
    const rows = new Map<string, { id: string } & Record<string, unknown>>([[artifactId, artifact]]);
    http.get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: accountId } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: V2SessionByIdResponseSchema.parse({
        session: createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', metadata }),
      }) };
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === `/v1/artifacts/${artifactId}/revisions/2`) return { status: 200, data: {
        bodyVersion: 2, body: artifact.body, createdAt: 1, sizeBytes: bytes.length,
      } };
      if (path === `/v1/artifacts/${artifactId}/revisions/1`) return { status: 404, data: { error: 'Not found', method: 'GET' } };
      if (url.includes('/blobs/')) return { status: 200, data: { blobId: body.blobId, content: { t: 'plain', v: bytes.toString('base64') } } };
      const row = rows.get(url.split('/').at(-1)!);
      return { status: row ? 200 : 404, data: row };
    });
    http.post.mockImplementation(async (url: string, wire: unknown) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts/read') return artifactReadResponse(wire, id => rows.get(id) ?? null);
      if (path === '/v1/auth/api-tokens/list') return { status: 200, data: { tokens: [] } };
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
      const mutation = readCarrierMutation(wire);
      if (path === '/v1/artifacts') {
        const id = String(mutation.id);
        rows.set(id, { ...mutation, id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
          publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id, headerVersion: 1, bodyVersion: 1 } };
      }
      if (path.startsWith('/v1/artifacts/')) {
        const id = path.split('/').at(-1)!;
        const current = rows.get(id);
        if (!current) return { status: 404 };
        if (mutation.expectedHeaderVersion !== current.headerVersion || mutation.expectedBodyVersion !== current.bodyVersion) {
          return { status: 200, data: { success: false, error: 'version-mismatch' } };
        }
        const headerVersion = Number(current.headerVersion) + 1;
        const bodyVersion = Number(current.bodyVersion) + 1;
        rows.set(id, { ...current, ...mutation, id, headerVersion, bodyVersion });
        return { status: 200, data: { success: true, headerVersion, bodyVersion } };
      }
      throw new Error(`unexpected_post:${path}`);
    });
    http.request.mockImplementation(async ({ method, url, data }: { method: string; url: string; data?: unknown }) => {
      if (method === 'GET' && new URL(url).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      if (method === 'GET') return http.get(url);
      if (method === 'POST') return http.post(url, data);
      throw new Error(`unexpected_request:${method}:${new URL(url).pathname}`);
    });
    const executor = createCliActionExecutor({ token, credentials, serverId, serverIdentityId, serverHttpBaseUrl,
      sessionId, mode: 'plain', ctx: null, rawSession: { machineId, path: join(root, 'workspace'), metadata },
      pluginActionExecutionOwner: 'current_process',
      accountServerActionDeps: createAccountServerActionDeps({ token, credentials, serverId, serverHttpBaseUrl }),
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
        credentials, machineId, serverId, serverApiUrl: serverHttpBaseUrl,
        // The fixture supplies the tracked process at the daemon lifecycle boundary.
        isSessionCallerCurrent: ({ caller }) => caller.sessionId === sessionId,
      }),
    });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId, serverIdentityId,
      defaultSessionMachineId: machineId, actionRequestId: 'export-binary-request', defaultSessionId: sessionId,
      actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
      presentUserConfirmation: { actionId: 'artifact.export' as const } };
    const input = { artifactId, path: 'downloads/binary.pdf', bodyVersion: 2 };
    expect(ArtifactActionInputSchemasV1['artifact.export'].safeParse(input).success).toBe(true);
    const admission = await executor.execute('artifact.export', input, context);
    // Durable Session input returns its pending Artifact even with a CLI confirmation hint.
    expect(admission, JSON.stringify({ admission, reads: http.get.mock.calls.map(([url]) => new URL(url).pathname),
      writes: http.post.mock.calls.map(([url]) => new URL(url).pathname) })).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String), actionId: 'artifact.export' },
    });
    await expect(readFile(join(root, 'workspace/downloads/binary.pdf'))).rejects.toMatchObject({ code: 'ENOENT' });
    if (!admission.ok || !admission.result || typeof admission.result !== 'object' || !('artifactId' in admission.result)) {
      throw new Error('Expected durable export approval');
    }
    const approvalId = String(admission.result.artifactId);
    const readApproval = () => {
      const body = decodePlainArtifactStoredContent(String(rows.get(approvalId)?.body));
      if (!body || typeof body !== 'object' || !('body' in body)) throw new Error('Expected plain approval body');
      return ApprovalRequestV2Schema.parse(JSON.parse(String(body.body)));
    };
    expect(readApproval()).toMatchObject({ status: 'open', actionId: 'artifact.export', actionArgs: input,
      executionOriginV1: { surface: 'agent', accountId, serverId, machineId } });
    rows.set(artifactId, { ...artifact, bodyVersion: 3, body: encodePlainArtifactStoredContent({ body: 'New head' }) });
    const readsBeforeExport = http.get.mock.calls.length;
    // The local person's CLI host derives the deciding Account from its real credentials.
    // The approval envelope still determines which Session may perform the export.
    const decision = await executor.execute('approval.request.decide', { artifactId: approvalId, decision: 'approve' }, {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, serverIdentityId,
      defaultSessionMachineId: machineId, actionRequestId: 'approve-binary-export',
      presentUserConfirmation: { actionId: 'artifact.export' },
    });
    const receipt = readApproval();
    const observed = { decision, status: receipt.status, execution: receipt.execution,
      reads: http.get.mock.calls.slice(readsBeforeExport).map(([url]) => new URL(url).pathname) };
    expect(decision, JSON.stringify(observed)).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(receipt).toMatchObject({ status: 'executed', decision: { kind: 'approve' }, execution: {
      ok: true, result: { artifactId, path: 'downloads/binary.pdf', sizeBytes: bytes.length, bodyVersion: 2 },
    } });
    if (receipt.status === 'executed' && receipt.execution?.ok) {
      expect(ArtifactActionOutputSchemasV1['artifact.export'].safeParse(receipt.execution.result).success).toBe(true);
    }
    expect(await readFile(join(root, 'workspace/downloads/binary.pdf'))).toEqual(bytes);
    const artifactPath = `/v1/artifacts/${artifactId}`;
    const exportReads = http.get.mock.calls.slice(readsBeforeExport).map(([url]) => new URL(url).pathname);
    expect(exportReads.filter(path => path === artifactPath)).toHaveLength(1);
    expect(exportReads.filter(path => path === `${artifactPath}/revisions/2`)).toHaveLength(1);
    expect(exportReads.filter(path => path === `${artifactPath}/blobs/${body.blobId}`)).toHaveLength(1);
    rows.set(artifactId, artifact);
    // What can't be written is refused in a sentence before anyone is asked.
    const textId = '33333333-3333-4333-8333-333333333333';
    const plainText = { ...artifact, id: textId, header: encodePlainArtifactStoredContent({ title: 'Plan' }),
      body: encodePlainArtifactStoredContent({ body: '# Plan\n\ncaf\u00e9\n' }) };
    rows.set(textId, plainText);
    const rowsBefore = rows.size;
    const blobReads = () => http.get.mock.calls.filter(([url]) => String(url).includes('/blobs/')).length;
    const blobReadsBefore = blobReads();
    const refusedBeforeAsking = async (exportInput: Readonly<Record<string, unknown>>, errorCode: string, sentence?: RegExp) => {
      const refused = await executor.execute('artifact.export', exportInput, { ...context, actionRequestId: `refused-${errorCode}` });
      expect(refused).toMatchObject({ ok: false, errorCode, ...(sentence ? { error: expect.stringMatching(sentence) } : {}) });
      expect(rows.size).toBe(rowsBefore);
    };
    await refusedBeforeAsking({ artifactId: '44444444-4444-4444-8444-444444444444', bodyVersion: 2, path: 'missing.md' }, 'not_found', /document/);
    await refusedBeforeAsking({ artifactId, path: 'gone.pdf', bodyVersion: 1 }, 'artifact_revision_unavailable');
    await expect(readFile(join(root, 'workspace/gone.pdf'))).rejects.toMatchObject({ code: 'ENOENT' });
    await refusedBeforeAsking({ artifactId, path: 'downloads/binary.pdf' }, 'EEXIST', /already exists/);
    await refusedBeforeAsking({ artifactId, path: '../private.pdf' }, 'artifact_destination_forbidden', /Session's folder/);
    rows.set(textId, { ...plainText, body: encodePlainArtifactStoredContent({ body: null }) });
    await refusedBeforeAsking({ artifactId: textId, path: 'empty.md' }, 'artifact_not_binary', /no content/);
    rows.set(textId, { ...plainText, header: encodePlainArtifactStoredContent({ kind: HOME_HUB_ARTIFACT_KIND_V1 }) });
    await refusedBeforeAsking({ artifactId: textId, path: 'internal.md' }, 'artifact_kind_internal', /can't be saved as a file/);
    rows.set(textId, plainText);
    // A document that can be written is still asked for, and nothing is written or downloaded until the answer.
    const replacing = await executor.execute('artifact.export', { artifactId, path: 'downloads/binary.pdf', overwrite: true },
      { ...context, actionRequestId: 'export-replace-request' });
    expect(replacing).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const asked = await executor.execute('artifact.export', { artifactId: textId, path: 'downloads/plan.md' },
      { ...context, actionRequestId: 'export-text-request' });
    expect(asked).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: 'artifact.export' } });
    await expect(readFile(join(root, 'workspace/downloads/plan.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(blobReads()).toBe(blobReadsBefore);
    // Separate effect-level refusal cases keep their original approved host context.
    const effectExecutor = createActionExecutor(deps());
    const approvedContext = { ...context, actionCaller: { ...context.actionCaller, sessionId: 'session' },
      defaultSessionId: 'session', bypassApprovals: true };
    const written = Buffer.from('# Plan\n\ncaf\u00e9\n', 'utf8');
    await expect(effectExecutor.execute('artifact.export', { artifactId: textId, path: 'downloads/plan.md' }, approvedContext))
      .resolves.toMatchObject({ ok: true, result: { artifactId: textId, path: 'downloads/plan.md', sizeBytes: written.length } });
    expect(await readFile(join(root, 'workspace/downloads/plan.md'))).toEqual(written);
    // A Prompt Library document is written as its Markdown, not as its stored envelope.
    rows.set(textId, { ...plainText, header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Review' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: '# Review\n', createdAtMs: 1, updatedAtMs: 1 }) }) });
    await expect(effectExecutor.execute('artifact.export', { artifactId: textId, path: 'downloads/review.md' }, approvedContext))
      .resolves.toMatchObject({ ok: true });
    expect(await readFile(join(root, 'workspace/downloads/review.md'), 'utf8')).toBe('# Review\n');
    rows.set(artifactId, { ...artifact, header: encodePlainArtifactStoredContent({ kind: HOME_HUB_ARTIFACT_KIND_V1 }) });
    const readsBeforeInternal = http.get.mock.calls.length;
    await expect(effectExecutor.execute('artifact.export', { artifactId, path: 'internal.pdf' }, approvedContext))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(http.get.mock.calls.slice(readsBeforeInternal).some(([url]) => url.includes('/blobs/'))).toBe(false);
    await expect(readFile(join(root, 'workspace/internal.pdf'))).rejects.toMatchObject({ code: 'ENOENT' });
    rows.set(artifactId, artifact);
    await writeFile(join(root, 'workspace/downloads/binary.pdf'), 'keep');
    expect(await effectExecutor.execute('artifact.export', { artifactId, path: 'downloads/binary.pdf' }, approvedContext))
      .toMatchObject({ ok: false, errorCode: 'EEXIST', error: expect.stringMatching(/already exists/) });
    // An Agent's call carries the Home's signature. For the Account's own work that changes nothing: refused before anyone is asked.
    const signedTarget = { kind: 'machine' as const, machineId };
    const signedContext = (signedAccountId: string): ActionExecutorContext => ({ ...approvedContext, surface: 'agent', authority: 'account_automation',
      bypassApprovals: false, presentUserConfirmation: undefined, runtimeAccountId: accountId, externalActionTarget: signedTarget,
      externalActionExecutionAuthorization: { v: 1, token: 'signed-root', binding: { accountId: signedAccountId, principalId: signedAccountId,
        authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'plain', serverIdentityId, machineId, custodianAccountId: accountId,
        installationId: 'installation', actionId: 'artifact.export', requestId: 'signed-export', requestEnvelopeDigest: 'd'.repeat(43),
        target: signedTarget } } });
    const signedExecutor = createActionExecutor({ ...deps(), actionAutomations: createEmptyActionAutomationPort(accountId) });
    for (const [exportInput, errorCode, sentence] of [
      [{ artifactId: '44444444-4444-4444-8444-444444444444', path: 'missing.md' }, 'not_found', /No document/],
      [{ artifactId, path: 'downloads/binary.pdf' }, 'EEXIST', /already exists/],
      [{ artifactId, path: '../private.pdf' }, 'artifact_destination_forbidden', /Session's folder/],
    ] as const) {
      expect(await signedExecutor.execute('artifact.export', exportInput, signedContext(accountId)))
        .toMatchObject({ ok: false, errorCode, error: expect.stringMatching(sentence) });
    }
    // Another Account's signed work learns nothing from this check.
    expect(await signedExecutor.execute('artifact.export', { artifactId, path: 'downloads/binary.pdf' }, signedContext('another-account')))
      .not.toMatchObject({ errorCode: 'EEXIST' });
    expect(await readFile(join(root, 'workspace/downloads/binary.pdf'), 'utf8')).toBe('keep');
    expect(await effectExecutor.execute('artifact.export', { artifactId, path: '../private.pdf' }, approvedContext))
      .toMatchObject({ ok: false, errorCode: 'artifact_destination_forbidden' });
    await symlink(root, join(root, 'workspace/escape'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(await effectExecutor.execute('artifact.export', { artifactId, path: 'escape/private.pdf' }, approvedContext))
      .toMatchObject({ ok: false, errorCode: 'artifact_destination_forbidden' });
    const wrongHost = await effectExecutor.execute('artifact.export', { artifactId, path: 'foreign.pdf' },
      { ...approvedContext, actionCaller: { ...context.actionCaller, sessionId: 'foreign' } });
    expect(wrongHost).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    await expect(readFile(join(root, 'workspace/foreign.pdf'))).rejects.toMatchObject({ code: 'ENOENT' });
    const remoteMachineId = 'remote-machine';
    const remoteMachine = createCliActionDeps({ token, credentials, serverId, serverIdentityId, serverHttpBaseUrl,
      sessionId, mode: 'plain', ctx: null,
      rawSession: { machineId: remoteMachineId, path: join(root, 'workspace'),
        metadata: JSON.stringify({ machineId: remoteMachineId, path: join(root, 'workspace') }) } });
    const readsBeforeRemote = http.get.mock.calls.length;
    await expect(remoteMachine.artifactAction?.({ actionId: 'artifact.export', input: { artifactId, path: 'foreign.pdf' }, context }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
    expect(http.get.mock.calls.slice(readsBeforeRemote).some(([url]) => new URL(url).pathname.startsWith(artifactPath))).toBe(false);
    await expect(readFile(join(root, 'workspace/foreign.pdf'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates and updates binary content only from the host-proved caller workspace', async () => {
    const bytes = Buffer.from([0xff, 0, 42]);
    await writeFile(join(root, 'workspace', 'image.png'), bytes);
    let row: Record<string, unknown> = {};
    http.get.mockImplementation(async (url: string) => ({ status: 200,
      data: url.endsWith('/v1/account/encryption') ? { mode: 'plain', updatedAt: 1 } : row }));
    http.post.mockImplementation(async (_url: string, wire: Record<string, unknown> | Buffer) => {
      const input = readCarrierMutation(wire);
      row = { ...row, ...input, id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: { ...row, success: true } };
    });
    const executor = workspaceArtifactExecutor(deps());
    const caller = { surface: 'cli' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'session', runtimeAccountId: 'owner' };
    await expect(executor.execute('artifact.create', { artifactId, header: {}, uploadPath: 'image.png', mime: 'image/png' },
      { ...caller, presentUserConfirmation: { actionId: 'artifact.create' } })).resolves.toMatchObject({ ok: true });
    expect(row.blob).toMatchObject({ content: { t: 'plain', v: bytes.toString('base64') } });
    await expect(executor.execute('artifact.update', { artifactId, header: {}, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      uploadPath: 'image.png', mime: 'image/png' }, { ...caller, presentUserConfirmation: { actionId: 'artifact.update' } }))
      .resolves.toMatchObject({ ok: true });
    http.post.mockClear();
    await expect(executor.execute('artifact.create', { header: {}, uploadPath: '../private.png' },
      { ...caller, presentUserConfirmation: { actionId: 'artifact.create' } })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden',
      error: 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('publishes the admitted Run workspace when the Session has a file with the same name', async () => {
    const runDirectory = join(root, 'run-workspace');
    await mkdir(runDirectory);
    await writeFile(join(root, 'workspace', 'result.txt'), 'session bytes');
    await writeFile(join(runDirectory, 'result.txt'), 'run bytes');
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    http.post.mockImplementation(async (_url: string, value: { id: string }) => ({ status: 200,
      data: { id: value.id, headerVersion: 1, bodyVersion: 1 } }));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const host = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'session', mode: 'plain', ctx: null,
      rawSession: { machineId: 'local-machine', path: join(root, 'workspace'),
        metadata: JSON.stringify({ machineId: 'local-machine', path: join(root, 'workspace') }) },
      admittedRunWorkspace: { runId: 'run', directory: runDirectory } });
    const executor = workspaceArtifactExecutor(host);
    const context = { surface: 'cli' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'session', runtimeRunId: 'run', presentUserConfirmation: { actionId: 'artifact.publish_from_file' as const } };
    await expect(executor.execute('artifact.publish_from_file', { path: 'result.txt' }, context)).resolves.toMatchObject({ ok: true });
    await expect(executor.execute('artifact.publish_from_file', { path: 'result.txt' }, { ...context, runtimeRunId: 'another-run' }))
      .resolves.toMatchObject({ ok: true });
    const bodies = http.post.mock.calls.map(([, value]) => decodePlainArtifactStoredContent(String(readCarrierMutation(value).body)));
    expect(bodies).toEqual([{ body: 'run bytes' }, { body: 'session bytes' }]);
  });

  it.each([
    { mode: 'plain', replay: 'save' },
    { mode: 'e2ee', replay: 'save' },
    { mode: 'e2ee', replay: 'models' },
    { mode: 'e2ee', replay: 'off' },
    { mode: 'e2ee', replay: 'no app choices' },
  ] as const)('applies the guest’s Action policy at approved replay ($mode, $replay)', async ({ mode, replay }) => {
    const accountId = `guest-${crypto.randomUUID()}`;
    const custodianAccountId = 'owner';
    const machineId = 'local-machine';
    const installation = await readOrCreateInstallationIdentity();
    const { installationId } = installation;
    const serverIdentityId = 'srv_guest-publication';
    const serverHttpBaseUrl = 'https://guest-publication.test';
    const sessionId = crypto.randomUUID();
    const actionId = 'artifact.publish_from_file' as const;
    const target = { kind: 'machine' as const, machineId };
    const tokenFor = (id: string) => `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
    const secret = new Uint8Array(32).fill(46);
    const credentials = { token: tokenFor(accountId), encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret } };
    const installed = { token: tokenFor(custodianAccountId), encryption: null };
    const recipient = await createArtifactOwnerRecipientFixture({ homeId: serverIdentityId, accountId, accountSecret: secret });
    const authorization: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'guest-save', binding: {
      accountId, custodianAccountId, machineId, installationId, serverIdentityId, accountEncryptionMode: mode,
      actionId, authentication: { kind: 'account', tokenEpoch: 1 }, target, requestId: 'save',
      requestEnvelopeDigest: 'd'.repeat(43), sessionActionSource: { machineId, installationId },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: 'default', causalPermissionAuthority: null, requestId: 'save' },
    } };
    const directory = join(root, 'workspace');
    const outside = join(root, 'workspace-owner');
    await mkdir(outside);
    await writeFile(join(directory, 'result.txt'), 'guest workspace bytes');
    await writeFile(join(outside, 'result.txt'), 'owner workspace bytes');
    await symlink(join(outside, 'result.txt'), join(directory, 'outside.txt'), 'file');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {}, capabilities: {} })));
    const rows = new Map<string, ReturnType<typeof readCarrierMutation>>();
    const actor = (config?: { headers?: Record<string, string> }) =>
      config?.headers?.Authorization === `Bearer ${credentials.token}` ? accountId : custodianAccountId;
    let sharedDocument: Readonly<{ header: string; body: string; provenance: string }> | undefined;
    let sharedUpdate: ReturnType<typeof readCarrierMutation> | undefined;
    const readStoredRow = (id: string) => {
      if (id === 'owner-document' && sharedDocument) return { id, ownerAccountId: custodianAccountId, access: 'edit',
        encryptionMode: mode, publicAudience: 'none', ...sharedDocument, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        provenanceDataEncryptionKey: null, kindHint: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      const row = rows.get(id);
      if (!row) return null;
      const { header, body, dataEncryptionKey, provenance, provenanceDataEncryptionKey } = row;
      return { id, ownerAccountId: accountId, access: 'owner', encryptionMode: mode, publicAudience: 'none',
        header, body, dataEncryptionKey: dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
        ...(provenance === undefined ? {} : { provenance, provenanceDataEncryptionKey }),
        kindHint: null, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    };
    http.get.mockImplementation(async (url: string, config?: { headers?: Record<string, string> }) => {
      const path = new URL(url).pathname;
      const isGuest = actor(config) === accountId;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: isGuest ? mode : 'plain', updatedAt: 1 } };
      if (path === '/v1/account/profile') return { status: 200, data: { id: isGuest ? accountId : custodianAccountId } };
      if (path === `/v2/sessions/${sessionId}` && isGuest) return { status: 200, data: V2SessionByIdResponseSchema.parse({
        session: createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
          metadata: JSON.stringify({ machineId, path: directory }) }),
      }) };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture(
        isGuest && mode === 'e2ee' ? { mode, ...recipient } : { mode: 'plain' }) };
      if (path.includes('/blobs/')) {
        const row = isGuest ? rows.get(path.split('/')[3] ?? '') : null;
        return row ? { status: 200, data: row.blob } : { status: 404, data: {} };
      }
      if (path.endsWith('/access/recipients') && isGuest) {
        const id = path.split('/')[3] ?? '';
        const row = readStoredRow(id);
        return row ? { status: 200, data: { artifactId: id, ownerAccountId: accountId, access: 'owner', encryptionMode: mode,
          dataEncryptionKey: row.dataEncryptionKey ?? null, callerDataEncryptionKey: row.dataEncryptionKey ?? null,
          provenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null,
          callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null, recipients: [] } } : { status: 404, data: {} };
      }
      const row = isGuest ? readStoredRow(path.split('/')[3] ?? '') : null;
      return row ? { status: 200, data: row } : { status: 404, data: {} };
    });
    http.post.mockImplementation(async (url: string, value: unknown, config?: { headers?: Record<string, string> }) => {
      const path = new URL(url).pathname;
      if (path === '/v1/artifacts/read') return artifactReadResponse(value, id => actor(config) === accountId ? readStoredRow(id) : null);
      expect(actor(config)).toBe(accountId);
      const row = readCarrierMutation(value);
      if (row.artifactId === 'owner-document' || path.startsWith('/v1/artifacts/owner-document')) {
        sharedUpdate = row;
        return { status: 200, data: { success: true, headerVersion: 2, bodyVersion: 2 } };
      }
      expect(path).toBe('/v1/artifacts');
      expect(typeof row.id).toBe('string');
      rows.set(String(row.id), row);
      return { status: 200, data: { id: row.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const opened = await projectRequesterAccountActionAuthorization({ authorization, serverIdentityId,
      bootstrap: { credentials, serverHttpBaseUrl, isCurrent: async () => true, getBoundSessionId: () => sessionId,
        attribution: { serverId: 'home', accountId, machineId, installationId } } });
    if (!opened) throw new Error('Requester custody did not open');
    const trackingKey = legacyPidSessionTrackingKey(process.pid);
    const placement = { trackingKey, pid: process.pid, happySessionId: sessionId, startedBy: 'daemon' as const,
      requesterWorkAttributionV1: { serverId: 'home', accountId, machineId, installationId } };
    const persistPlacement = (launchDirectory: string, managed = false) => writeSessionMarker({ ...placement,
      respawn: { version: 1, directory: launchDirectory,
        ...(managed ? { managedTargetPlacement: { managedId: 'managed-workspace', workspaceRoot: launchDirectory } } : {}) } });
    await persistPlacement(directory);
    onTestFinished(() => removeSessionMarker(trackingKey));

    let isolationPolicy: HostAgentIsolationLaunchSnapshot | undefined = { enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] };
    const createHost = () => {
      const filesystem = createFilesystemEffectAdmission({ readAgentIsolation: () => isolationPolicy,
        resolveHomeServerIdentityId: async () => serverIdentityId,
        resolveHostIdentity: async () => ({ custodianAccountId, machineId, installationId }) });
      return createCliActionDeps({ token: installed.token, credentials: installed, sessionId, mode: 'plain', ctx: null,
        serverId: 'home', serverIdentityId, serverHttpBaseUrl, admitRequesterArtifactCheckout: filesystem.admitRequesterCheckout,
        rawSession: { machineId, path: outside, metadata: JSON.stringify({ machineId, path: outside }) } });
    };
    const host = createHost();
    const caller = authorization.binding.sessionActionOrigin!.caller;
    if (caller.kind !== 'session') throw new Error('Expected Session caller');
    const admittedAuthorization = retainVerifiedExternalActionRequester({ authorization: opened, isCurrent: async () => true });
    const context: ActionExecutorContext = { surface: 'agent', actionCaller: caller, defaultSessionId: sessionId,
      externalActionExecutionAuthorization: admittedAuthorization, externalActionTarget: target, runtimeAccountId: accountId };
    const publish = async (input: { path: string; workspace?: { machineId: string; rootPath: string } },
      effectContext = context, receiver = host) => {
      const prepared = await receiver.prepareArtifactWorkspacePublication!(input, effectContext);
      if (!prepared) throw new Error('Expected the receiving Machine to prepare the guest’s save');
      if ('ok' in prepared) return prepared;
      return receiver.artifactAction!({ actionId, input: prepared.input, context: prepared.context });
    };
    await expect(publish({ path: 'result.txt' }, { ...context, externalActionExecutionAuthorization: authorization }))
      .resolves.toMatchObject({ ok: false, errorCode: mode === 'plain'
        ? 'requester_account_context_unavailable' : 'artifact_encryption_material_unavailable' });
    const metadata = JSON.stringify({ machineId, path: directory });
    const guest = createCliActionDeps({ token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId, serverHttpBaseUrl, rawSession: { machineId, path: directory, metadata } });
    const verifyReopened = async (saved: unknown) => {
      const reopened = ArtifactActionOutputSchemasV1[actionId].safeParse(saved);
      expect(reopened.success, JSON.stringify(saved)).toBe(true);
      if (!reopened.success) throw reopened.error;
      const { artifactId } = reopened.data;
      const get = (readHost: typeof host, runtimeAccountId: string) => readHost.artifactAction!({
        actionId: 'artifact.get', input: { artifactId }, context: { surface: 'agent', runtimeAccountId } });
      const opened = await get(guest, accountId);
      const savedBy = { kind: 'agent', accountId, sessionId };
      expect(opened).toMatchObject({ artifact: { body: 'guest workspace bytes', provenance: { savedBy } } });
      for (const key of ['returned', 'projectKey', 'projectSourceId']) expect(opened).not.toHaveProperty(['artifact', 'header', key]);
      if (mode === 'plain') {
        const provenance = String(rows.get(artifactId)?.provenance);
        expect(openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion: 1, provenance })).toMatchObject({ savedBy });
        // Somebody the guest shares this file with receives this part: no Session, workspace or private Project.
        const readers = readArtifactRevisionDetailsFrameV1({ mode, provenance })?.readers;
        expect(readers?.t === 'plain' && readers.v.facts).toEqual({ savedBy: { kind: 'agent', accountId } });
      }
      expect(await get(host, custodianAccountId)).toMatchObject({ artifact: null });
    };
    for (const workspace of [undefined, { machineId, rootPath: directory + '/' }]) {
      await verifyReopened(await publish({ path: 'result.txt', ...(workspace ? { workspace } : {}) }));
    }
    if (mode === 'plain') {
      const artifactId = [...rows.keys()][0]!;
      const { sessionActionOrigin: _origin, sessionActionSource: _source, ...binding } = authorization.binding;
      const exportAuthorization: ExternalActionExecutionAuthorizationV1 = { ...authorization, binding: { ...binding,
        actionId: 'artifact.export', authentication: { kind: 'terminal', tokenEpoch: 1 } } };
      await expect(guest.artifactAction!({ actionId: 'artifact.export', input: { artifactId, path: 'own-export.txt' }, context: {
        surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, typedTerminalCommand: true,
        serverId: 'home', serverIdentityId, defaultSessionId: sessionId, runtimeAccountId: accountId,
        externalActionExecutionAuthorization: exportAuthorization,
      } })).resolves.toMatchObject({ artifactId, path: 'own-export.txt' });
      await expect(readFile(join(directory, 'own-export.txt'), 'utf8')).resolves.toBe('guest workspace bytes');
    }
    if (mode === 'plain') {
      // The guest may edit this document of the computer's owner. Home shows an editor only the readers' part.
      sharedDocument = { header: encodePlainArtifactStoredContent({ title: 'Owner document' }),
        body: encodePlainArtifactStoredContent({ body: 'owner text' }), provenance: encodeArtifactRevisionDetailsFrameV1('plain',
          { readers: { t: 'plain', v: { v: 1, artifactId: 'owner-document', bodyVersion: 1, part: 'readers',
            facts: { savedBy: { kind: 'person', accountId: custodianAccountId } } } } }) };
      const updated = await host.artifactAction!({ actionId: 'artifact.update', input: { artifactId: 'owner-document',
        expectedRevision: { headerVersion: 1, bodyVersion: 1 }, header: { title: 'Owner document' }, uploadPath: 'result.txt' }, context });
      expect(updated, JSON.stringify({ updated, posts: http.post.mock.calls.map(([url]) => url) })).toMatchObject({ artifactId: 'owner-document' });
      const details = readArtifactRevisionDetailsFrameV1({ mode, provenance: String(sharedUpdate?.provenance) });
      expect(details?.managers).toBeUndefined();
      expect(details?.readers?.t === 'plain' && details.readers.v.facts).toEqual({ savedBy: { kind: 'agent', accountId } });
      expect(JSON.stringify(details)).not.toContain(sessionId);
    }
    const outsideFolder = 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.';
    for (const workspace of [{ machineId, rootPath: outside }, { machineId: 'another-machine', rootPath: directory }]) {
      await expect(publish({ path: 'result.txt', workspace })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden', error: outsideFolder });
    }
    await expect(publish({ path: 'result.txt' }, { ...context, defaultSessionId: 'owners-session' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden', error: 'artifact_source_forbidden' });
    await expect(publish({ path: 'outside.txt' })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden', error: outsideFolder });
    for (const policy of [
      { enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective', platform: 'linux', agentUser: 'fixture-agent' }, workspaceRoots: [] },
      undefined,
    ] as const) {
      isolationPolicy = policy;
      await expect(publish({ path: 'unread-fixture.txt' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable' });
    }
    isolationPolicy = { enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] };
    await persistPlacement(directory, true);
    await expect(publish({ path: 'result.txt' }, context, createHost()))
      .resolves.toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
    await removeSessionMarker(trackingKey);
    await expect(publish({ path: 'result.txt' })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden' });
    await expect(host.artifactAction!({ actionId, input: { path: 'result.txt' }, context }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden' });
    await expect(host.artifactAction!({ actionId: 'artifact.export',
      input: { artifactId: [...rows.keys()][0]!, path: 'export.txt' }, context }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden', error: 'artifact_source_forbidden' });
    expect(rows.size).toBe(2);
    await persistPlacement(directory);
    const installationKey = {
      publicKey: Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url'),
      secretKey: Buffer.from(installation.privateKey, 'base64url'),
    };
    const channel = mode === 'e2ee' ? await createRequesterCurrentnessSocketHarness() : undefined;
    onTestFinished(async () => { await channel?.close(); });
    let approval: ApprovalRequestV2 | null = null;
    const approvedActionId = replay === 'models' ? 'agents.models.list' : actionId;
    const approvalRoot = { ...authorization, binding: { ...authorization.binding, actionId: approvedActionId } };
    const offeredModels = { items: [{ modelId: 'fixture-model', label: 'Fixture model' }] };
    const settings = normalizeActionsSettingsV1({ v: 1, actions: { [approvedActionId]: { approvalRequiredSurfaces: ['agent'] } } });
    if (mode === 'e2ee' && replay !== 'no app choices') {
      rememberRequesterActionChoices(accountId, { settingsVersion: 1, settings });
    }
    const createExecutor = (decidingAccount: string): ReturnType<typeof createActionExecutor> => createActionExecutor({
      ...createHost(),
      // The native Agent inventory probe is outside the replay executor.
      agentsModelsList: async () => offeredModels,
      // Represent the Account-scoped approval store and compare-and-set at the persistence boundary.
      approvalsCreate: async ({ request }) => {
        approval = ApprovalRequestV2Schema.parse(structuredClone(request));
        return { artifactId: 'publication-approval' };
      },
      approvalsGet: async () => decidingAccount === accountId ? structuredClone(approval) : null,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!approval) throw new Error('No approval to update');
        const next = ApprovalRequestV2Schema.parse(structuredClone(request));
        const transition = decideApprovalRequestTransition(approval, next, { expectedStatus });
        if (!transition.ok) return transition;
        approval = next;
        return { ok: true };
      },
      // The proposal uses the original Session's Ask. Replay may now have different choices or none.
      readActionsSettings: ctx => ctx.actionsSettings ?? settings,
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
        accountId, machineId, serverId: 'home',
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
        resolveTarget: async ({ target }) => target ?? null,
        isAccountCurrent: async () => true,
        listAccountApiTokens: async () => ({ tokens: [] }),
        externalActionMachinePublicKey: installationKey.publicKey,
        verifyExternalExecutionAuthorization: async ({ authorization: retained }) =>
          retained.token === authorization.token && retained.binding.accountId === accountId,
        isSessionCallerCurrent: ({ caller }) => caller.sessionId === sessionId,
        resolveCurrentPermissionMode: async () => 'default',
      }),
      prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({
        machineId, serverId: 'home', serverBaseUrl: serverHttpBaseUrl, installedAccountId: custodianAccountId,
        receivingCustody: testAccountActionCustody, daemonWorkSignal: new AbortController().signal,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
        // Restore the signed Session's Account ports across the retained custody boundary.
        prepareRequesterAccountContext: async ({ authorization: retained }) => {
          const isCurrent = async () => true;
          const bootstrap = { credentials, serverHttpBaseUrl, isCurrent, getBoundSessionId: () => sessionId,
            attribution: { serverId: 'home', accountId, machineId, installationId } };
          const authorization = await projectRequesterAccountActionAuthorization({
            authorization: retained, serverIdentityId, bootstrap,
          });
          if (!authorization) return null;
          if (mode === 'plain') return { authorization, actionsSettings: settings, executor: createExecutor(accountId), dispose: async () => {} };
          const observation = acquireRequesterAccountEncryptionCurrentness({
            accountId, token: credentials.token, serverBaseUrl: serverHttpBaseUrl,
          });
          onTestFinished(() => observation.dispose());
          const currentness = await observation.readWitness();
          await channel?.settleTransport();
          const requester = createAdmittedRequesterAccountActionContext({
            authorization, currentness, observation, accountSettingsContext: null, onRetire: () => observation.dispose(),
            input: { credentials, serverIdentityId, serverHttpBaseUrl, isCurrent },
            savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
              credentials, snapshot: null, serverHttpBaseUrl, isCurrent, settingsWithheld: true,
            }),
          });
          return { authorization: requester.authorization, dispose: requester.dispose, executor: createExecutor(accountId) };
        },
      }),
    });
    const openedApprovalRoot = approvedActionId === actionId ? admittedAuthorization
      : await projectRequesterAccountActionAuthorization({ authorization: approvalRoot, serverIdentityId,
        bootstrap: { credentials, serverHttpBaseUrl, isCurrent: async () => true, getBoundSessionId: () => sessionId,
          attribution: { serverId: 'home', accountId, machineId, installationId } } });
    if (!openedApprovalRoot) throw new Error('Requester custody did not open for the proposed Action');
    const proposedInput = approvedActionId === actionId ? { path: 'result.txt' }
      : { machineId, agentId: 'claude' };
    const proposed = await createExecutor(accountId).execute(approvedActionId, proposedInput, {
      ...context, externalActionExecutionAuthorization: retainVerifiedExternalActionRequester({
        authorization: openedApprovalRoot, isCurrent: async () => true,
      }), authority: 'account_automation', serverId: 'home', serverIdentityId,
      defaultSessionMachineId: machineId, actionRequestId: 'save', callerPermissionMode: 'default',
      sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: 'turn', via: 'action' },
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({
        authorizationToken: args.authorization.token, actionId: args.actionId, target: args.target,
        input: args.input, privateKey: installationKey.secretKey,
      }),
    });
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true,
      result: { kind: 'approval_request_created', artifactId: 'publication-approval' } });
    expect(approval).toMatchObject({ status: 'open',
      actionArgs: approvedActionId === actionId ? { workspace: { machineId, rootPath: directory } } : proposedInput });
    expect(rows.size).toBe(2);

    if (approvedActionId === actionId) await persistPlacement(outside);
    const decision = { artifactId: 'publication-approval', decision: 'approve' };
    const decider = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId, defaultSessionMachineId: machineId } as const;
    await expect(createExecutor(custodianAccountId).execute('approval.request.decide', decision,
      { ...decider, runtimeAccountId: custodianAccountId })).resolves.toMatchObject({ ok: false, errorCode: 'approval_not_found' });
    expect(approval).toMatchObject({ status: 'open' });
    if (approvedActionId === actionId) {
      const unedited = ApprovalRequestV2Schema.parse(structuredClone(approval));
      approval = ApprovalRequestV2Schema.parse({ ...unedited, actionArgs: { path: 'edited-fixture.txt',
        workspace: { machineId, rootPath: directory } } });
      await expect(createExecutor(accountId).execute('approval.request.decide', decision, { ...decider, runtimeAccountId: accountId }))
        .resolves.toMatchObject({ ok: false, errorCode: 'approval_stale' });
      expect(rows.size).toBe(2);
      approval = structuredClone(unedited);
    }
    if (replay === 'off') {
      rememberRequesterActionChoices(accountId, { settingsVersion: 2, settings: normalizeActionsSettingsV1({
        v: 1, actions: { [approvedActionId]: { disabledSurfaces: ['agent'] } },
      }) });
    }
    const approved = await createExecutor(accountId).execute('approval.request.decide', decision, { ...decider, runtimeAccountId: accountId });
    const settled = ApprovalRequestV2Schema.parse(approval);
    if (replay === 'off' || replay === 'no app choices') {
      expect(settled.execution).toMatchObject({
        ok: false, effectAttempted: false, errorCode: 'action_disabled',
        failureCause: { phase: 'action.policy', nativeErrorReason: 'disabled_by_settings' },
      });
      expect(rows.size).toBe(2);
      return;
    }
    expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed' } });
    if (settled.status !== 'executed' || !settled.execution?.ok) throw new Error('Expected the approved Action to succeed');
    if (approvedActionId === actionId) {
      await verifyReopened(settled.execution.result);
      expect(rows.size).toBe(3);
    } else {
      expect(settled.execution.result).toMatchObject(offeredModels);
      expect(rows.size).toBe(2);
    }
  });

  it('refuses a guest’s admitted Run workspace outside their Session directory', async () => {
    const runDirectory = join(root, 'outside-session');
    await mkdir(runDirectory);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`;
    const host = createCliActionDeps({ token, admitRequesterArtifactCheckout: async () => null, credentials: { token, encryption: null, requesterSessionCredentialScope: {
      serverId: 'home', serverHttpBaseUrl: 'http://home', requesterSession: {
        sessionId: 'session', attribution: { serverId: 'home', accountId: 'guest', machineId: 'local-machine', installationId: 'install' },
        machineAdmission: { custodianAccountId: 'owner' },
      },
    } }, sessionId: 'session', mode: 'plain', ctx: null,
    rawSession: { machineId: 'local-machine', path: join(root, 'workspace'),
      metadata: JSON.stringify({ machineId: 'local-machine', path: join(root, 'workspace') }) },
    admittedRunWorkspace: { runId: 'run', directory: runDirectory } });
    const executor = workspaceArtifactExecutor(host);
    const context = { surface: 'cli' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'session', runtimeRunId: 'run', presentUserConfirmation: { actionId: 'artifact.publish_from_file' as const } };
    await expect(executor.execute('artifact.publish_from_file', { path: 'missing.txt' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([undefined, { projectKey: 'shared-project' }])(
    'saves the Session Agent’s own picture without an approval (filing: %j)',
    async (filing) => {
      await writeFile(join(root, 'workspace', 'picture.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
      http.post.mockImplementation(async (_url: string, value: unknown) => ({ status: 200,
        data: { id: readCarrierMutation(value).id, headerVersion: 1, bodyVersion: 1 } }));
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
      const projectKey = 'shared-project';
      const metadata = { machineId: 'local-machine', path: join(root, 'workspace'), projectKey };
      const host = createCliActionDeps({ token, credentials: { token, encryption: null },
        sessionId: 'session', mode: 'plain', ctx: null, rawSession: { ...metadata, metadata: JSON.stringify(metadata) } });
      const approvalsCreate = vi.fn(async () => ({ artifactId: 'unexpected-approval' }));
      const executor = createActionExecutor({ ...host, approvalsCreate,
        readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) });
      const result = await executor.execute('artifact.publish_from_file',
        { path: 'picture.png', ...(filing ? { filing } : {}) },
        { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'owner', expectedAccountId: 'owner',
          actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
          defaultSessionId: 'session', callerPermissionMode: 'default', defaultSessionMachineId: 'local-machine', actionRequestId: 'save-picture' });

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { revision: { headerVersion: 1, bodyVersion: 1 } } });
      expect(approvalsCreate).not.toHaveBeenCalled();
      expect(http.post).toHaveBeenCalledTimes(1);
      const written = readCarrierMutation(http.post.mock.calls[0]?.[1]);
      expect(openCreatedDetails(written)).toMatchObject({ source: { sessionId: 'session', path: 'picture.png' } });
      expect(openCreatedDetails(written)).not.toHaveProperty('projectKey');
      expect(openCreatedDetails(written)).not.toHaveProperty('projectSourceId');
    },
  );

  it('publishes only the authenticated caller workspace and refuses retargeting identity or another machine', async () => {
    await writeFile(join(root, 'workspace', 'result.txt'), 'result');
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    http.post.mockImplementation(async (_url: string, value: { id: string }) => ({ status: 200,
      data: { id: value.id, headerVersion: 1, bodyVersion: 1 } }));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const host = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'session', mode: 'plain', ctx: null,
      rawSession: { machineId: 'local-machine', path: join(root, 'workspace'),
        metadata: JSON.stringify({ machineId: 'local-machine', path: join(root, 'workspace') }) } });
    const executor = workspaceArtifactExecutor(host);
    const context = { surface: 'cli' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'session', runtimeRunId: 'run', presentUserConfirmation: { actionId: 'artifact.publish_from_file' as const } };
    await expect(executor.execute('artifact.publish_from_file', { path: 'result.txt' }, context)).resolves.toMatchObject({ ok: true });
    const written = readCarrierMutation(http.post.mock.calls[0]?.[1]);
    expect(decodePlainArtifactStoredContent(String(written.header))).not.toHaveProperty('source');
    expect(decodePlainArtifactStoredContent(String(written.body))).toEqual({ body: 'result' });
    expect(openCreatedDetails(written)).toMatchObject({
      savedBy: { kind: 'agent', accountId: 'owner', sessionId: 'session' },
      source: { sessionId: 'session', runId: 'run', machineId: 'local-machine', path: 'result.txt' },
    });
    http.post.mockClear();
    await expect(executor.execute('artifact.publish_from_file', { path: 'result.txt', sessionId: 'foreign' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    await expect(host.artifactAction?.({ actionId: 'artifact.publish_from_file', input: { path: 'result.txt' },
      context: { ...context, defaultSessionId: 'foreign' } })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
    const foreign = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'session', mode: 'plain', ctx: null,
      rawSession: { machineId: 'remote-machine', path: join(root, 'workspace') } });
    await expect(foreign.artifactAction?.({ actionId: 'artifact.publish_from_file', input: { path: 'result.txt' }, context }))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
    expect(http.post.mock.calls.filter(([url]) => !String(url).endsWith('/v2/sessions/lookup-by-tags'))).toEqual([]);
  });

  it('publishes a hosted Session file when the same controller path is a directory', async () => {
    const directory = join(root, 'workspace');
    const guestDirectory = join(root, 'guest');
    await mkdir(guestDirectory);
    await mkdir(join(directory, 'result.txt'));
    await writeFile(join(guestDirectory, 'result.txt'), 'Guest bytes');
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    http.post.mockImplementation(async (_url: string, wire: unknown) => ({ status: 200,
      data: { ...readCarrierMutation(wire), headerVersion: 1, bodyVersion: 1 } }));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const correspondence = buildSessionCreationCorrespondence({
      identity: { callerCreationNamespace: 'artifact-test', creationKey: 'in-place' },
      recipe: {
        execution: { machineId: 'local-machine', directory: { kind: 'managed' } },
        organization: { folderId: null, tagIds: [] },
        inPlaceWorkspace: { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'checkout',
          managedId: 'guest', rootPath: guestDirectory,
          controller: { machineId: 'local-machine', installationId: 'installation' } },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      },
    });
    const host = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'session', mode: 'plain', ctx: null,
      rawSession: { machineId: 'local-machine', path: directory,
        metadata: JSON.stringify({ machineId: 'local-machine', path: directory, sessionCreationCorrespondenceV1: correspondence }) } });
    const executor = workspaceArtifactExecutor(host);
    const context = { surface: 'agent' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'session', presentUserConfirmation: { actionId: 'artifact.publish_from_file' as const } };
    // Stand in for the provider filesystem while preserving real file and transfer operations.
    const guestPath = (path: string) => join(guestDirectory, relative(directory, path));
    await runInHostedSessionScope({}, async () => {
      bindHostedSessionId('session');
      bindHostedSessionWorkspaceSource({ ...localWorkspaceSource, kind: 'target', id: 'managed-test',
        lstat: path => localWorkspaceSource.lstat(guestPath(path)),
        stat: path => localWorkspaceSource.stat(guestPath(path)),
        open: (path, options) => localWorkspaceSource.open(guestPath(path), options),
      });
      await expect(executor.execute('artifact.publish_from_file', { path: 'result.txt' }, context))
        .resolves.toMatchObject({ ok: true });
    });
    const written = readCarrierMutation(http.post.mock.calls[0]?.[1]);
    expect(decodePlainArtifactStoredContent(String(written.body))).toEqual({ body: 'Guest bytes' });
    http.post.mockClear();
    await expect(executor.execute('artifact.publish_from_file', { path: 'result.txt' }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('publishes the approved CLI Session file from its guest on an unbound daemon', async () => {
    const sessionId = 'cmwuqymzz005xqomcdslyo69l';
    const directory = join(root, 'controller-absent');
    const guestDirectory = join(root, 'guest');
    await mkdir(guestDirectory);
    await writeFile(join(guestDirectory, 'README.md'), 'Guest README witness');
    const metadata = { machineId: 'local-machine', path: directory,
      sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'artifact-test', creationKey: 'approved-in-place' },
        recipe: {
          execution: { machineId: 'local-machine', directory: { kind: 'managed' } },
          organization: { folderId: null, tagIds: [] },
          inPlaceWorkspace: { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'checkout',
            managedId: 'guest', rootPath: directory, controller: { machineId: 'local-machine', installationId: 'installation' } },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        },
      }),
    };
    const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      metadata: JSON.stringify(metadata), effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    http.get.mockImplementation(async (url: string) => ({ status: 200, data:
      url.endsWith('/v1/account/encryption/currentness') ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
        : url.endsWith('/v1/account/encryption') ? { mode: 'plain', updatedAt: 1 }
          : V2SessionByIdResponseSchema.parse({ session: rawSession }) }));
    http.post.mockImplementation(async (_url: string, wire: unknown) => ({ status: 200,
      data: { ...readCarrierMutation(wire), headerVersion: 1, bodyVersion: 1 } }));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const host = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null });
    const context = { surface: 'cli' as const, authority: 'present_user' as const, runtimeAccountId: 'owner',
      actionCaller: { kind: 'host' as const }, defaultSessionId: sessionId, defaultSessionMachineId: 'local-machine' };
    const publish = (effectContext: ActionExecutorContext) => host.artifactAction!({ actionId: 'artifact.publish_from_file',
      input: { path: 'README.md', mime: 'text/markdown' }, context: effectContext });
    // A call that nobody typed doesn't get the Session's folder this way.
    await expect(publish({ ...context, authority: 'account_automation' })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
    const replay = { ...context, approvedActionReplay: { artifactId: 'approval',
      origin: { authority: context.authority, surface: context.surface, caller: context.actionCaller, sessionId, accountId: 'owner' } } };
    const guestPath = (path: string) => join(guestDirectory, relative(directory, path));
    await runInHostedSessionScope({}, async () => {
      bindHostedSessionId(sessionId);
      bindHostedSessionWorkspaceSource({ ...localWorkspaceSource, kind: 'target', id: 'approved-managed-test',
        lstat: path => localWorkspaceSource.lstat(guestPath(path)),
        stat: path => localWorkspaceSource.stat(guestPath(path)),
        open: (path, options) => localWorkspaceSource.open(guestPath(path), options),
      });
      await expect(publish(replay)).resolves.toMatchObject({ artifactId: expect.any(String) });
    });
    const written = readCarrierMutation(http.post.mock.calls[0]?.[1]);
    expect(decodePlainArtifactStoredContent(String(written.body))).toEqual({ body: 'Guest README witness' });
    await expect(publish(replay)).resolves.toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
    // The Session's folder is in its guest. Without that guest a document isn't written to the same path on this computer.
    const artifactId = '33333333-3333-4333-8333-333333333333';
    const answerHome = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => !url.endsWith(`/v1/artifacts/${artifactId}`) ? answerHome(url) : ({ status: 200, data: {
      id: artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      header: encodePlainArtifactStoredContent({ title: 'Plan' }), headerVersion: 1,
      body: encodePlainArtifactStoredContent({ body: '# Plan' }), bodyVersion: 1,
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 1 } }));
    for (const readOnly of [false, true]) {
      await expect(host.artifactAction!({ actionId: 'artifact.export', input: { artifactId, path: 'plan.md', overwrite: true },
        context, ...(readOnly ? { readOnly } : {}) })).resolves.toMatchObject({ ok: false, errorCode: 'workspace_target_unavailable' });
    }
    await expect(readFile(join(directory, 'plan.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never falls back to the ambient Session for an explicit workspace publication source', async () => {
    await writeFile(join(root, 'workspace', 'result.txt'), 'Ambient Session bytes');
    const selectedRoot = join(root, 'selected-workspace');
    await mkdir(selectedRoot);
    await writeFile(join(selectedRoot, 'result.txt'), 'Selected Machine bytes');
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    http.post.mockImplementation(async (_url: string, wire: unknown) => ({ status: 200,
      data: { ...readCarrierMutation(wire), headerVersion: 1, bodyVersion: 1 } }));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const remote = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null });
    // Exact-Machine RPC and machine-local identity are system boundaries.
    // Both hosts retain the actual source, transfer and publication owners.
    machineTransport.exact.mockImplementation(async ({ machineId, method, request: input }: { machineId: string; method: string; request: unknown }) => {
        expect(machineId).toBe('other-machine');
        expect(method).toBe(getActionSpec('artifact.publish_from_file').bindings?.rpcMethod);
        const request = TargetedActionRpcRequestV1Schema.parse(input);
        expect(request.target).toMatchObject({ kind: 'machine', machineId: 'other-machine' });
        await updateMachineRegistration(() => ({ machineId: 'other-machine', accountId: 'owner' }));
        return await remote.artifactAction!({ actionId: 'artifact.publish_from_file', input: request.input,
          context: { surface: 'rpc', runtimeAccountId: 'owner', externalActionTarget: request.target,
            ...(request.defaultSessionId ? { defaultSessionId: request.defaultSessionId } : {}) } });
      });
    const host = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'session', mode: 'plain', ctx: null,
      rawSession: { machineId: 'local-machine', path: join(root, 'workspace') },
    });
    const context = { surface: 'cli' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'session', presentUserConfirmation: { actionId: 'artifact.publish_from_file' as const } };
      await expect(host.artifactAction?.({ actionId: 'artifact.publish_from_file',
        input: { path: 'result.txt', workspace: { machineId: 'other-machine', rootPath: selectedRoot } }, context }))
        .resolves.toMatchObject({ artifactId: expect.any(String) });
      const written = readCarrierMutation(http.post.mock.calls[0]?.[1]);
      expect(decodePlainArtifactStoredContent(String(written.body))).toEqual({ body: 'Selected Machine bytes' });
      const details = openCreatedDetails(written);
      expect(details).toMatchObject({ source: { machineId: 'other-machine', rootPath: selectedRoot, path: 'result.txt' } });
      expect(details).not.toHaveProperty('source.sessionId');
  });
  it.each(['transport refusal', 'returned refusal', 'quota refusal'] as const)(
    'projects a remote workspace publication %s at the public Agent Action boundary',
    async kind => {
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
      const host = createCliActionDeps({ token, credentials: { token, encryption: null },
        sessionId: 'session', mode: 'plain', ctx: null,
        rawSession: { machineId: 'local-machine', path: join(root, 'workspace') },
      });
      http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
      const errorCode = kind === 'quota refusal' ? 'quota_exceeded' : 'custodian_only';
      const quota = { budget: 'account', limitBytes: 10, usedBytes: 20 };
      const failureCause = { phase: 'rpc.admission.machine', errorClass: 'UnknownThrownValue', errorCode, httpStatus: 403 };
      // The exact Machine RPC returns either the owning Action result or its
      // serialized handler exception. The calling host and Action stay real.
      machineTransport.exact.mockResolvedValueOnce(kind === 'quota refusal'
        ? { ok: false, errorCode, error: errorCode, effectAttempted: false, details: quota }
        : { ...(kind === 'returned refusal' ? { ok: false } : {}),
          errorCode, error: 'Private Machine refusal text', failureCause, effectAttempted: false,
          details: { nested: { note: 'Undeclared Machine diagnostic' } } });
      const requestId = 'remote-artifact-publication';
      const result = await host.artifactAction!({ actionId: 'artifact.publish_from_file', input: {
        path: 'result.txt', workspace: { machineId: 'other-machine', rootPath: join(root, 'selected-workspace') },
      }, context: {
        surface: 'agent', actionRequestId: requestId, runtimeAccountId: 'owner',
        actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
        defaultSessionId: 'session', presentUserConfirmation: { actionId: 'artifact.publish_from_file' },
      } });
      expect(machineTransport.exact, JSON.stringify(result)).toHaveBeenCalledWith(expect.objectContaining({
        machineId: 'other-machine', method: getActionSpec('artifact.publish_from_file').bindings?.rpcMethod,
      }));
      expect(result).toMatchObject({ ok: false, errorCode, error: errorCode, effectAttempted: false });
      if (kind === 'quota refusal') expect(result).toMatchObject({ details: quota });
      else {
        expect(result).toMatchObject({ failureCause });
        expect(result).not.toHaveProperty('details');
      }
    },
  );

  it.each([
    { reply: 'returned', error: 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.', shown: 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.' },
    { reply: 'thrown', error: 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.', shown: 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.' },
    { reply: 'returned', error: 'Private Machine refusal text', shown: 'artifact_source_forbidden' },
    { reply: 'thrown', error: 'Private Machine refusal text', shown: 'artifact_source_forbidden' },
  ])('says why another computer refused a file only in the known sentence ($reply, $shown)', async ({ reply, error, shown }) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'session', mode: 'plain', ctx: null,
      rawSession: { machineId: 'local-machine', path: join(root, 'workspace') } });
    http.get.mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
    // A handler answers with its Action result, or its exception arrives serialized without `ok`.
    machineTransport.exact.mockResolvedValueOnce({ ...(reply === 'returned' ? { ok: false } : {}), errorCode: 'artifact_source_forbidden', error,
      details: { path: '/private/elsewhere' } });
    const result = await host.artifactAction!({ actionId: 'artifact.publish_from_file', input: {
      path: 'result.txt', workspace: { machineId: 'other-machine', rootPath: join(root, 'selected-workspace') },
    }, context: { surface: 'agent', actionRequestId: 'forwarded-save', runtimeAccountId: 'owner',
      actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'session', presentUserConfirmation: { actionId: 'artifact.publish_from_file' } } });
    expect(result).toMatchObject({ ok: false, errorCode: 'artifact_source_forbidden', error: shown });
    expect(result).not.toHaveProperty('details');
  });

  it('refuses a received workspace publication when local Machine authority is unavailable instead of forwarding again', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const invoke = vi.fn();
    const host = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'selected-machine', invoke } });
    expect(await host.artifactAction!({ actionId: 'artifact.publish_from_file',
      input: { path: 'result.txt', workspace: { machineId: 'selected-machine', rootPath: '/selected' } },
      context: { surface: 'rpc', runtimeAccountId: 'owner', externalActionTarget: { kind: 'machine', machineId: 'selected-machine' } },
    })).toMatchObject({ ok: false, errorCode: 'artifact_source_unavailable' });
    expect(invoke).not.toHaveBeenCalled();
    expect(machineTransport.exact).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });
});
