import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { TriageConfiguredSourceInstanceV1Schema } from '@happier-dev/triage-protocol/v1';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import axios from 'axios';
import Fastify from 'fastify';
import { afterAll, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ActionApprovalRequestCreatedResultSchema, buildWorktreeRelativePath,
  readActionOperationTerminalResultV1 } from '@happier-dev/protocol';
import { ActionExecuteResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionAgentSpawnPolicyV1Schema } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { join, resolve } from 'node:path';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { ActionOperationDeclarationV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { removeTempDir } from '@/testkit/fs/tempDir';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readStructuredMessageActionRoutingV1 } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from './widgetApproval.testkit';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { prepareGithubTriageReviewWorkspace, verifyGithubTriageReviewWorkspace } from '../../../../../packages/plugins/scm-github/src/triage/operations';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST, GITHUB_TRIAGE_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/manifest';
import { encodeGithubTriageConfiguration } from '../../../../../packages/plugins/scm-github/src/triage/configuration';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_PULL_REQUEST_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema, normalizePluginReleaseFactsV1 } from '@happier-dev/protocol/plugins/availability';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { readCurrentAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import { invokeAccountMachineSourceAction } from '@/plugins/runtime/invocation/actions/accountMachineActionTransport';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { createWorkflowActionContextResolver } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createCredentialedWorkflowMaterializationHostV1 } from './workflowMaterializationHost';
import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCliApprovalsArtifactStore } from './approvals/artifactStore';
import { createTargetActionCurrentIntentAdapter } from './approvals/targetActionCurrentIntent';
import { retainWorkflowRequesterCredentials } from '@/daemon/workflows/requesterCustody';
import { createCredentialedWorkflowActionAdmissionReader } from '@/daemon/workflows/workflowActionAdmission';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH, type WorkflowRunStorageOperation } from '@/daemon/workflows/workflowRunStorageClient';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterHopAccount } from '@/testkit/auth/requesterHop';
import { createMachineAccessReadFixture } from '@/daemon/workflows/machineAccessRead.testkit';
import * as nativeHttp from '@/utils/loadUndici';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountProfileV4Schema,
  sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol';
import { buildGithubPullRequestComparisonSourceV1 } from '../../../../../packages/plugins/scm-github/src/triage/mapping/protocol';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { manifest as portableSourceManifest } from './accountSessionMachineSource.testkit';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(() => pluginReloadController.shutdown());

// This suite reads GitHub's Actions and connections; its Workflow starters are unrelated.
const { workflows: _workflows, ...githubContributes } = GITHUB_MANIFEST.contributes;
const githubManifest = { ...GITHUB_MANIFEST, contributes: githubContributes };

it.each(['verify', 'prepare', 'approval-prepare', 'approval-verify', 'account-approval-verify', 'account-agent-approval-verify',
  'plugin-approval-verify', 'unobserved-plugin-approval-verify', 'local-unobserved-plugin-approval-verify', 'workflow-unobserved-plugin-approval-verify', 'workflow-unobserved-plugin-approval-prepare', 'workflow-source-approval-prepare', 'workflow-source-meta-approval-prepare', 'account-approval-reject', 'account-approval-cancel', 'approval-reject', 'approval-cancel', 'owner-verify', 'owner-local-verify', 'owner-prepare', 'owner-foreign-use', 'owner-foreign-manage',
  'owner-unadmitted', 'owner-retarget', 'owner-home', 'workflow-source-session-approval-status',
  'workflow-source-session-approval-account', 'workflow-source-session-owner-approval-prepare',
  'workflow-source-session-guest-approval-prepare', 'workflow-source-session-owner-comparison-approval-capture',
  'workflow-source-session-guest-comparison-approval-capture', 'workflow-source-session-unconnected-comparison-approval-capture'] as const)('runs mounted source %s through its serving Machine SDK executor without minting an Account root', async shape => {
  const approvalShape = shape.includes('approval-');
  const accountChild = shape.startsWith('account-');
  const workflowChild = shape.startsWith('workflow-');
  const workflowSourceApproval = shape.includes('source-');
  const workflowAccountSource = shape === 'workflow-source-session-approval-account';
  const workflowSessionStatus = shape === 'workflow-source-session-approval-status';
  const workflowOwnerPrepare = shape === 'workflow-source-session-owner-approval-prepare';
  const workflowGuestPrepare = shape === 'workflow-source-session-guest-approval-prepare';
  const workflowPrepare = workflowOwnerPrepare || workflowGuestPrepare;
  // The step Quick Prepare failed at: its pull request comparison, read from the requester's own forge connection.
  const workflowComparison = shape.endsWith('comparison-approval-capture');
  const guestComparison = shape === 'workflow-source-session-guest-comparison-approval-capture';
  const connected = shape !== 'workflow-source-session-unconnected-comparison-approval-capture';
  const workflowSessionScmRead = workflowSessionStatus || workflowOwnerPrepare || workflowComparison;
  const workflowSessionPrincipal = workflowSessionStatus || workflowAccountSource || workflowPrepare || workflowComparison;
  const separateInstalledAccount = workflowAccountSource || workflowGuestPrepare || guestComparison;
  const disabledIsolation = () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] });
  const sourceSessionId = 'cmx0gyk0q00v9izmc4obotmp3';
  const unobservedPluginChild = workflowChild || shape === 'unobserved-plugin-approval-verify' || shape === 'local-unobserved-plugin-approval-verify';
  const localPluginChild = shape === 'plugin-approval-verify' || unobservedPluginChild;
  const accountOrigin = shape === 'account-agent-approval-verify' ? 'agent' as const : 'cli' as const;
  const verifyShape = shape.endsWith('verify');
  await withConfiguredDaemonTestHome({ prefix: 'review-workspace-child-',
    env: { HAPPIER_SERVER_URL: 'https://review-home.test', HAPPIER_WEBAPP_URL: 'https://review-home.test' } }, async ({ homeDir }) => {
    const machineId = 'review-machine';
    const accountId = 'review-account';
    const custodianAccountId = separateInstalledAccount ? 'installed-account' : accountId;
    const serverId = configuration.activeServerId;
    await updateMachineRegistration(registration => ({
      ...registration,
      machineId,
    }), serverId);
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-child-' });
    const root = repository.rootPath;
    const sourceHeadSha = repository.headCommit;
    const sourceUrl = approvalShape ? 'https://github.com/octo-org/example-app.git' : 'https://github.com/example/repository.git';
    runScmExecutable(root, 'git', ['remote', 'add', 'source', sourceUrl]);
    runScmExecutable(root, 'git', ['config', `url.file://${root}.insteadOf`, sourceUrl]);
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(31));
    const machine = { id: machineId, managedMachineRef: null, kind: 'persistent', active: true,
      installationId: 'review-installation', revokedAt: null, replacedByMachineId: null,
      metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0, storageMode: 'plain',
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, runnerContentKeyBinding: null,
      installationPublicKey: Buffer.from(keys.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(keys.publicKey).toString('base64url'),
      access: { custodian: { accountId: custodianAccountId, displayName: 'Machine owner' }, role: 'manage',
        resourceMode: 'plain', accessState: 'ready' } };
    let publishUnobservedApproval: ((artifactId: string) => void) | undefined;
    const approvalHome = approvalShape ? Fastify() : null;
    const approvalChannel = approvalHome ? await createRequesterCurrentnessSocketHarness() : null;
    const approvalPaths: string[] = [];
    const providerAuthorizations: (string | null)[] = [];
    const comparisonBaseSha = 'e'.repeat(40);
    const workflowOperations: WorkflowRunStorageOperation['operation'][] = [];
    const originWorkflowOperations: WorkflowRunStorageOperation['operation'][] = [];
    let workflowStorage: ReturnType<typeof createWorkflowRunStorageTestkit> | undefined;
    const accountManifest = normalizePluginManifestV2(createPluginManifestV2Fixture({ id: 'example.account-review', entrypoints: {}, contributes: {
      actions: [{ id: 'verify', title: 'Verify accepted workspace', scopes: ['global'], surfaces: ['cli', 'agent'], dangerLevel: 'safe',
        execution: { target: 'account', account: { artifactId: 'portable', exportName: 'activate' } } }],
    } }));
    const accountCustody = { kind: 'account_release' as const, pluginId: accountManifest.id, version: accountManifest.version,
      archiveDigestSha256: `sha256:${'a'.repeat(64)}` };
    let restoreHttp: (() => void) | undefined;
    if (approvalHome) {
      if (workflowAccountSource) await registerAuthoredAccountActionRelease(approvalHome, accountId, { primary: {
        manifest: portableSourceManifest, projectRoot: resolve(import.meta.dirname, '../../..'),
        entryPath: resolve(import.meta.dirname, 'accountSessionMachineSource.testkit.ts'),
      } });
      approvalHome.addHook('onRequest', async request => { approvalPaths.push(request.url); });
      approvalHome.addHook('onResponse', async request => {
        if (!unobservedPluginChild || request.method !== 'POST' || request.url !== '/v1/artifacts') return;
        const body: unknown = request.body;
        if (body && typeof body === 'object' && 'id' in body && typeof body.id === 'string') {
          publishUnobservedApproval?.(body.id);
        }
      });
      const accountHomeFeatures = registerAccountHomeHttp(approvalHome, { accountId, serverId: 'srv_review_home' });
      const features = workflowComparison ? { ...accountHomeFeatures,
        features: { ...accountHomeFeatures.features, connectedServices: { enabled: true } },
        capabilities: { ...accountHomeFeatures.capabilities, connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } } : accountHomeFeatures;
      if (workflowComparison) {
        await registerAuthoredAccountActionRelease(approvalHome, accountId, { primary: {
          manifest: githubManifest, projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github'),
          entryPath: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github/src/accountRuntime.ts'),
          artifactId: 'github-account-runtime', activateExport: 'activate', manifestExport: null,
        } });
        vi.stubGlobal('fetch', vi.fn(async (resource: unknown) => {
          const url = new URL(resource instanceof Request ? resource.url : String(resource));
          if (!url.pathname.startsWith('/v1/features')) throw new Error(`Unexpected Home fetch ${url.pathname}`);
          return Response.json(features);
        }));
        const authenticationModeId = normalizePluginManifestV2(githubManifest).contributes.connectedAccountDescriptors
          .find(descriptor => descriptor.id === GITHUB_TEST_ACCOUNT.service.localId)!.authentication.defaultModeId;
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        const isRequester = (authorization: string | undefined) =>
          readAccountIdFromToken(authorization?.replace(/^Bearer /u, '') ?? '') === accountId;
        approvalHome.get('/v1/account/entity-rows/connected-accounts/purposes', async () => ({ status: 'absent', revision: 0 }));
        approvalHome.get('/v4/connect/qualified/accounts', async request => ({ service: GITHUB_TEST_ACCOUNT.service,
          accounts: connected && isRequester(request.headers.authorization) ? [QualifiedConnectedAccountProfileV4Schema.parse({
            ref: GITHUB_TEST_ACCOUNT, status: 'connected', authenticationModeId, revisionSemantics: 'revisioned', credentialRevision,
            configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null, displayName: 'Requester GitHub', scopes: [] })] : [] }));
        approvalHome.get('/v4/connect/qualified/credential', async (request, reply) => connected && isRequester(request.headers.authorization)
          ? QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: GITHUB_TEST_ACCOUNT, authenticationModeId,
            revisionSemantics: 'revisioned', credentialRevision, configurationRevision: null,
            content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
              payload: { v: 1, values: { token: 'requester-github-token' } }, randomBytes: length => new Uint8Array(length) }), metadata: { scopes: [] } })
          : reply.code(404).send({ error: 'connect_credential_not_found' }));
        // Provider HTTP is a boundary; every other request keeps the real transport.
        const http = await nativeHttp.loadUndici();
        vi.spyOn(nativeHttp, 'loadUndici').mockResolvedValue({ ...http, async fetch(resource, init) {
          const url = new URL(typeof resource === 'object' && 'url' in resource ? resource.url : String(resource));
          if (url.hostname !== 'api.github.com') return http.fetch(resource, init);
          providerAuthorizations.push(new http.Headers(init?.headers).get('authorization'));
          const { pathname } = url;
          const pullRequest = { ...GITHUB_PULL_REQUEST_RESPONSE, changed_files: 1,
            head: { ...GITHUB_PULL_REQUEST_RESPONSE.head, sha: sourceHeadSha }, base: { ...GITHUB_PULL_REQUEST_RESPONSE.base, sha: comparisonBaseSha } };
          const body = pathname.endsWith('/pulls/1284') ? pullRequest
            : pathname.includes('/compare/') ? { base_commit: { sha: comparisonBaseSha }, merge_base_commit: { sha: comparisonBaseSha } }
              : pathname.endsWith('/files') ? [{ sha: 'd'.repeat(40), filename: 'changed.ts', status: 'modified', additions: 1, deletions: 1,
                changes: 2, patch: '@@ -1 +1 @@\n-old\n+new' }] : GITHUB_PULL_REQUEST_RESPONSE.base.repo;
          return http.Response.json(body);
        } });
      }
      if (!workflowAccountSource && !workflowComparison) registerPlainArtifactRoutes(approvalHome, accountId);
      if (workflowChild) approvalHome.post<{ Body: WorkflowRunStorageOperation }>(WORKFLOW_RUN_STORAGE_HTTP_PATH, async call => {
        workflowOperations.push(call.body.operation);
        return workflowStorage ? await workflowStorage.execute(call.body) : { runs: [] };
      });
      approvalHome.get('/v1/features', async () => features);
      approvalHome.get('/v1/features/authenticated', async () => features);
      approvalHome.get('/v1/machines', async () => [machine]);
      // A reopened Run's requester custody checks the Machine access class at Home.
      if (workflowSourceApproval) approvalHome.get(`/v1/machines/${machineId}/access`, async () =>
        createMachineAccessReadFixture({ machineId, custodianAccountId, effectiveAccessClass: 'full' }));
      approvalHome.get('/v1/machines/:id', async () => ({ machine }));
      approvalHome.post('/v1/machines/:id/admission/verify', async () => ({ v: 1, ok: true }));
      if (workflowComparison) approvalHome.get(`/v2/sessions/${sourceSessionId}`, async (request, reply) => (
        readAccountIdFromToken(request.headers.authorization?.replace(/^Bearer /u, '') ?? '') === accountId
          ? { session: { ...createSessionNotificationContextFixture(sourceSessionId), machineId, encryptionMode: 'plain',
            metadata: JSON.stringify({ path: root, machineId }) } }
          : reply.code(404).send({ error: 'not_found' })));
      else if (workflowSessionPrincipal) approvalHome.get(`/v2/sessions/${sourceSessionId}`, async () => ({
        session: createSessionRecordFixture({ id: sourceSessionId, machineId, encryptionMode: 'plain',
          metadata: JSON.stringify({ path: root, machineId }) }),
      }));
      if (accountChild) approvalHome.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async () =>
        PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1, hostingCapability: { enabled: false },
          intent: { pluginId: accountManifest.id, desiredVersion: accountManifest.version, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
          release: normalizePluginReleaseFactsV1({ ref: { pluginId: accountManifest.id, version: accountManifest.version },
            archiveDigestSha256: accountCustody.archiveDigestSha256, normalizedManifest: accountManifest, collectionContracts: [], uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: `sha256:${'d'.repeat(64)}`, resources: [] } }), uiArtifacts: [], packageAssets: [] }));
      restoreHttp = installAxiosFastifyAdapter({ app: approvalHome, origin: 'https://review-home.test' });
    }
    const originalPost = axios.post.bind(axios);
    const originalGet = axios.get.bind(axios);
    // HTTP is the boundary. Mounted source dispatch, the runtime's SDK
    // executor, Machine selection and Git verification all remain real.
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, data, config) => {
      if (approvalHome) return originalPost(url, data, config);
      if (String(url).endsWith(`/v1/machines/${machineId}/admission/verify`)) return { status: 200, data: { v: 1, ok: true } };
      // The reported Home refuses an Account-root mint for this plugin-only
      // child. Local execution must consume the original Machine admission.
      return { status: 403, data: { error: 'invalid_request', code: 'credential_scope_denied' } };
    });
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => approvalHome ? originalGet(url, config) : String(url).includes('/v1/artifacts/')
      // This Account has no stored policy/approval artifacts. The real artifact
      // reader owns absence; a features-shaped success is an invalid artifact.
      ? { status: 404, data: { error: 'not_found' } }
      : String(url).endsWith('/v1/account/encryption')
      ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
      : String(url).endsWith('/v1/machines') ? { status: 200, data: [machine] }
      : String(url).includes('/v1/machines/') ? { status: 200, data: { machine } }
      : { status: 200, data: { features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_review_home' } } } });
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const installedCredentials = separateInstalledAccount ? { ...credentials,
      token: `e30.${Buffer.from(JSON.stringify({ sub: custodianAccountId })).toString('base64url')}.signature`,
    } : credentials;
    const input = { cwd: root, displayName: 'source', sourceTip: {
      repository: { kind: 'github' as const, deployment: 'github.com', repository: 'example/repository' },
      cloneUrl: sourceUrl, branch: 'source', sourceHeadSha, fetchRef: `refs/heads/${repository.branchName}`,
    }, ...(shape.endsWith('verify') ? { verification: { targetPath: root } } : {}) };
    if (approvalShape) runScmExecutable(root, 'git', ['branch', 'source']);
    const triage = createTriageSourceV1Fixture();
    const providerInput = { v: 1, instance: { ...triage.configuredInstance,
      instance: { ...triage.configuredInstance.instance, source: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-forge' } },
      // A selected account fetches through the repository relay (scmRpc.requesterHostingCredentials covers it);
      // this file's local repository is reached with this computer's own Git sign-in.
      binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, ...(workflowComparison ? { account: GITHUB_TEST_ACCOUNT }
        : { source: 'native' as const, service: GITHUB_TEST_ACCOUNT.service }) }, localInstanceKey: 'github.com',
      configuration: { v: 1 as const, token: encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'account' } }) } },
      entryRef: { source: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-forge' }, kindId: 'pull-request', collisionScope: 'github:4210', entryId: '1284' },
      lastKnownLocator: { v: 1, routingToken: 'octo-org/example-app' },
      observed: { baseSha: sourceHeadSha, headSha: sourceHeadSha, nativeRevision: sourceHeadSha, observedAtMs: 1_700_000_000_000 },
      workspace: { serverId, machineId, rootPath: root },
      ...(verifyShape ? { prepared: { kind: 'acceptedCheckout' as const, repositoryPath: root } } : {}) };
    const github = createStubGithubTransport({ ...(workflowComparison ? {} : { binding: null,
      nativeMaterialization: { kind: 'httpHeaders' as const, headers: { Authorization: 'Bearer synthetic' } } }), respond: request => request.url.endsWith('/pulls/1284')
      ? { status: 200, body: { ...GITHUB_PULL_REQUEST_RESPONSE,
        head: { ...(GITHUB_PULL_REQUEST_RESPONSE.head as Readonly<Record<string, unknown>>), ref: 'source', sha: sourceHeadSha,
          repo: { id: 4210, full_name: 'octo-org/example-app', name: 'example-app', owner: { login: 'octo-org' }, clone_url: sourceUrl } },
        base: { ...(GITHUB_PULL_REQUEST_RESPONSE.base as Readonly<Record<string, unknown>>), sha: sourceHeadSha },
      } } : undefined });
    let sourceEntered = false;
    const source = definePlugin({ id: 'example.review-source', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
      actions: { prepare: { title: 'Prepare review workspace', surfaces: workflowChild ? ['ui', 'plugin', 'agent'] : accountChild || localPluginChild ? ['ui', 'plugin'] : ['ui'],
        dangerLevel: !workflowSourceApproval && (accountChild || localPluginChild) ? 'safe' : 'writesLocal',
        ...(approvalShape ? { operation: ActionOperationDeclarationV1Schema.parse(GITHUB_MANIFEST.contributes.actions?.find(
          action => action.id === (verifyShape ? GITHUB_TRIAGE_ACTION_IDS_V1.verifyReviewWorkspace
            : GITHUB_TRIAGE_ACTION_IDS_V1.prepareReviewWorkspace))?.operation) } : {}),
        ...(workflowSourceApproval || !accountChild && !localPluginChild ? { confirmation: { title: 'Prepare workspace', confirmLabel: 'Prepare' },
          confirmationWhen: { presentUserUi: false } } : {}),
        inputSchema: { type: 'object', additionalProperties: approvalShape },
        run: async (_input, context) => {
          sourceEntered = true;
          if (workflowAccountSource) return StrictJsonValueSchema.parse(await context.services.actions.execute({ pluginId: portableSourceManifest.id, localId: 'account-scope' }, {}));
          if (workflowComparison) {
            const comparisonSource = buildGithubPullRequestComparisonSourceV1({
              instance: TriageConfiguredSourceInstanceV1Schema.parse(providerInput.instance),
              localRef: { kindId: 'pull-request', collisionScope: 'github:4210', entryId: '1284' },
              routingToken: providerInput.lastKnownLocator.routingToken, revision: { baseSha: comparisonBaseSha, headSha: sourceHeadSha } });
            if (!comparisonSource) throw new Error('Expected a comparison source for the pull request');
            return StrictJsonValueSchema.parse(await context.services.actions.execute('scm.diffSummary.capture',
              { sessionId: sourceSessionId, cwd: root, source: comparisonSource }));
          }
          if (workflowSessionScmRead) {
            const status = await context.services.actions.execute('scm.status.snapshot', {
              sessionId: sourceSessionId, detail: 'facts',
            });
            if (workflowSessionStatus) return StrictJsonValueSchema.parse(status);
            expect(status).toMatchObject({ success: true, snapshot: { repo: { isRepo: true } } });
          }
          if (approvalShape) expect(await createConnectedServiceCredentialApi(credentials)
            .getAccountEncryptionMode({ throwOnTransportError: true })).toBe('plain');
          if (approvalShape) return StrictJsonValueSchema.parse(await (verifyShape ? verifyGithubTriageReviewWorkspace : prepareGithubTriageReviewWorkspace)(_input, { ...github.context,
            signal: context.signal, services: { ...github.context.services, actions: context.services.actions } },
            { now: () => 1_700_000_000_000 }));
          return StrictJsonValueSchema.parse(await context.services.actions.execute('scm.reviewWorkspace.materializePrepared', input));
        },
      } } });
    const accountSettings = accountSettingsParse({
      // Verifying a prepared checkout only reads. These shapes follow an Ask, so this person chose to be asked.
      actionsSettingsV1: { v: 1, actions: approvalShape && verifyShape
        ? { 'scm.reviewWorkspace.materializePrepared': { approvalRequiredSurfaces: ['ui', 'plugin'] } } : {}, approvalWaivedSurfaces: {
        'scm.reviewWorkspace.materializePrepared': approvalShape ? [] : ['ui', 'plugin'],
      } },
    });
    const actionsSettingsProvider = createActionSettingsProvider({ getAccountSettings: () => accountSettings,
      });
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId,
        resolveHomeServerIdentityId: async () => 'srv_review_home',
        resolveCustodianAccountId: async () => custodianAccountId, resolveInstallationId: () => 'review-installation',
        verifyMachineAdmission: admission => verifyMachineRpcAdmissionCurrent({ ...admission,
          privateKey: keys.secretKey, daemonToken: credentials.token, serverHttpBaseUrl: 'https://review-home.test' }),
        // The installed daemon always supplies its Agent isolation policy to requester placement.
        ...(workflowSessionScmRead ? { readAgentIsolation: disabledIsolation } : {}),
      }) });
    if (workflowSessionScmRead) {
      const filesystem = createFilesystemEffectAdmission({ readAgentIsolation: disabledIsolation, resolveHomeServerIdentityId: async () => 'srv_review_home',
        resolveHostIdentity: async () => ({ machineId, installationId: 'review-installation', custodianAccountId }),
      });
      registerScmHandlers(rpc, root, { machineId, registry: createTestGitScmBackendRegistry(),
        selectWorkspaceSource: filesystem.selectWorkspaceSource, admitWorkspaceSource: filesystem.rpc,
        resolveRequester: filesystem.resolveRpcRequester,
      });
    }
    const githubDeclaration = normalizePluginManifestV2(githubManifest);
    // The receiving daemon runs Machine SCM as its installed sign-in.
    if (workflowComparison) await writeStoredCredentialsForServerId(serverId,
      createRequesterHopAccount({ accountId: custodianAccountId, kind: 'terminal', storedSession: true }).credentials);
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: homeDir, controller: pluginReloadController,
      plugins: [{ manifest: { ...source.manifest, contributes: { ...source.manifest.contributes,
        ui: { renderers: [{ id: 'panel', kind: 'declarative', root: { kind: 'text', text: 'Review' } }],
          views: [{ id: 'page', container: 'appPage', target: { kind: 'app' }, renderer: 'panel' }] } } }, files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: source.activate }) },
        ...(workflowAccountSource ? [{ manifest: portableSourceManifest, files: { 'daemon.mjs': 'export function activate() {}' } }] : []),
        ...(workflowComparison ? [{ manifest: githubDeclaration, files: {
          ...Object.fromEntries(githubDeclaration.contributes.resources.flatMap(resource =>
            'path' in resource && typeof resource.path === 'string' ? [[resource.path, '{}']] : [])),
          [githubDeclaration.entrypoints!.daemon!]: 'export function activate() {}' } }] : [])],
      runtimeOptions: { pluginIds: [source.manifest.id, 'happier.scm.backend.git', ...(workflowAccountSource ? [portableSourceManifest.id] : []),
        ...(workflowComparison ? [githubDeclaration.id] : [])],
        ...(workflowPrepare || workflowComparison ? { agentIsolation: { read: disabledIsolation } } : {}),
        ...(workflowSessionScmRead ? { machineActionDirectTargetTransport: { machineId, invoke: rpc.invokeLocal.bind(rpc) } } : {}),
        scopedActionRuntime: { credentials: installedCredentials,
          // Approval persistence has its own composed tests. This Account has
          // deliberately waived the plugin child's confirmation, so this
          // fixture exercises Machine custody and real Git materialization.
          actionsSettingsProvider },
        resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_review_home', machineId }),
        externalActionHomeBinding: { serverId, serverIdentityId: 'srv_review_home',
          externalActionMachineInstallationId: 'review-installation', externalActionMachineRequestPrivateKey: keys.secretKey },
      } });
    try {
      const operations = createHostActionOperationRuntime({ serverId, machineId, resolveAccountId: async () => accountId });
      registerDaemonContributionRegistryProjectionHandler(rpc, {
        resolveRuntimeRegistry: async () => runtime.registry, resolveInstalledPackages: async () => [],
        resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_review_home', machineId }),
        ...(accountChild ? { resolveAccountPluginExecutionSelection: (pluginId: string) => readCurrentAccountPluginExecutionSelection({
          pluginId, credentials, serverUrl: 'https://review-home.test' }) } : {}),
        observePluginExecution: async request => {
          if (approvalShape) {
            // Observe the real mounted ingress before handing it unchanged to
            // the finite owner; no custody is supplied by the deciding caller.
            expect(request.rpcContext?.machineAdmission).toMatchObject({
              actorAccountId: accountId, custodianAccountId, machineId, role: 'manage',
            });
            expect(typeof request.rpcContext?.verifyMachineAdmissionCurrent).toBe('function');
            expect(request.rpcContext?.externalActionExecutionAuthorization).toBeUndefined();
            expect(request.rpcContext ?? {}).not.toHaveProperty('externalActionCredential');
          }
          return operations.observePluginExecution(request);
        },
      });
      const occurrenceId = runtime.registry.readPluginOccurrenceId?.(source.manifest.id);
      const sourceCustody = runtime.registry.readPluginSourceCustody?.(source.manifest.id);
      const materializationRef = runtime.registry.resolveCurrentPluginMaterializationRef?.(source.manifest.id);
      if (!occurrenceId || !sourceCustody || !materializationRef) throw new Error('Expected admitted mounted source');
      const request = { machineId, qualifiedActionId: `${source.manifest.id}/prepare`,
        requestId: 'mounted-review-workspace',
        expectedContributorOccurrenceId: occurrenceId, executionSurface: 'ui' as const, input: approvalShape ? providerInput : {},
        invocation: { kind: 'mountedPluginSurface' as const, mountedBinding: {
          pluginId: source.manifest.id, contributionLocalId: 'page', occurrenceId, sourceCustody, materializationRef,
        } } };
      const structuredMessageRouting = readStructuredMessageActionRoutingV1(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE, request);
      if (!structuredMessageRouting) throw new Error('Expected exact source Action routing');
      const packet = { method: `${machineId}:${RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE}`,
        params: request, callerAuthority: 'present_user' as const, machineAdmission: {
          actorAccountId: accountId, custodianAccountId, machineId, installationId: 'review-installation',
          role: 'manage' as const, encryptionMode: 'plain' as const, structuredMessageRouting,
        } };
      const ownerHarness = createCliActionExecutorHarness({ token: credentials.token, credentials, actionsSettingsProvider,
        serverId, serverIdentityId: 'srv_review_home', externalActionMachineInstallationId: 'review-installation',
        serverHttpBaseUrl: 'https://review-home.test', sessionId: '', mode: 'plain', ctx: null });
      const service = createPluginInvocationActionsService({
        seed: { plugin: { id: source.manifest.id, version: source.manifest.version }, occurrenceId, sourceCustody,
          contribution: { id: 'prepare', qualifiedId: `${source.manifest.id}/prepare` },
          resolveCurrentPluginMaterializationRef: () => materializationRef,
          surface: 'plugin', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
          approvalContext: { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId,
            serverId: shape === 'owner-home' ? `${serverId}-other` : serverId,
            ...(shape === 'owner-local-verify' ? {
              // The authenticated local control endpoint stamps this closed
              // custody instead of the receiving RPC's Machine admission.
              authenticatedLocalRootCustody: { serverIdentityId: 'srv_review_home', accountId,
                machineId, installationId: 'review-installation' },
            } : shape === 'owner-unadmitted' ? {} : {
              machineAdmission: { ...packet.machineAdmission,
                actorAccountId: shape.startsWith('owner-foreign') ? 'another-account' : accountId,
                role: shape === 'owner-foreign-use' ? 'use' as const : 'manage' as const },
              verifyMachineAdmissionCurrent: async () => { throw new Error('Finite children must not re-admit the parent'); },
            }),
            externalActionTarget: { kind: 'machine', machineId: shape === 'owner-retarget' ? 'other-machine' : machineId },
          } satisfies RpcActionExecutorContext },
        // Exercise the finite owner with its admitted context, beneath the
        // host executor's deliberate normalization to its captured Home.
        actionExecutor: createActionExecutor(ownerHarness.deps),
        invokeContributedAction: async () => ({ status: 'unavailable', code: 'not_used', message: 'not_used' }),
      });
      const denial = shape === 'owner-foreign-use' || shape === 'owner-unadmitted' ? 'filesystem_identity_custody_unavailable'
        : shape === 'owner-retarget' ? 'target_unavailable' : shape === 'owner-home' ? 'server_scope_mismatch' : null;
      if (denial) {
        const before = runScmExecutable(root, 'git', ['worktree', 'list', '--porcelain']);
        await expect(service.execute('scm.reviewWorkspace.materializePrepared', input)).rejects.toMatchObject({ code: denial });
        expect(runScmExecutable(root, 'git', ['worktree', 'list', '--porcelain'])).toBe(before);
        expect(post.mock.calls).toHaveLength(0);
        return;
      }
      const sourceStaleReasons: string[] = [];
      let sourceReplay: ReturnType<typeof createDaemonExternalActionContributedApprovalReplay> | undefined;
      let child: Promise<ActionExecuteResult> | undefined;
      let childSettled = false;
      let approvalReady!: (value: unknown) => void;
      const approvalPublished = new Promise<unknown>(resolve => { approvalReady = resolve; });
      publishUnobservedApproval = artifactId => approvalReady({ kind: 'approval_request_created', artifactId,
        actionId: 'scm.reviewWorkspace.materializePrepared' });
      const releaseApprovalObservation = operations.store.subscribe(() => {
        const held = operations.store.findByRequestIdentity({ accountId, machineId }, request.qualifiedActionId, request.requestId);
        if (held?.progress?.kind === 'phase' && held.progress.approval) approvalReady(held.progress.approval);
      });
      if (accountChild) {
        vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async call => {
          const routing = readStructuredMessageActionRoutingV1(call.method, call.request);
          if (!routing) throw new Error('Expected Account child routing');
          return rpc.handleRequest({ ...packet, callerAuthority: 'account_automation', params: call.request,
            machineAdmission: { ...packet.machineAdmission, structuredMessageRouting: routing } });
        });
        child = invokeAccountMachineSourceAction({ credentials, serverUrl: 'https://review-home.test', machineId,
          callerManifest: accountManifest, callerSourceCustody: accountCustody,
          source: { manifest: normalizePluginManifestV2(source.manifest), occurrenceId, sourceCustody },
          request: { action: { pluginId: source.manifest.id, localId: 'prepare' }, requestId: request.requestId, input: providerInput,
            surface: 'plugin', originSurface: accountOrigin, caller: { kind: 'plugin', pluginId: accountManifest.id,
              contribution: { id: 'verify', qualifiedId: `${accountManifest.id}/verify` }, occurrenceId: 'account-occurrence', sourceCustody: accountCustody },
            signal: new AbortController().signal } }).then(value => {
          childSettled = true;
          return value.status === 'executed' ? { ok: true, result: value.value }
            : { ok: false, errorCode: value.code, error: value.message };
        });
      }
      const homeRelay = workflowComparison ? vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async call => {
        // Home relays a Session call only for the Account that owns the Session, and stamps only that Account.
        if (readAccountIdFromToken(call.credentials.token) !== accountId) throw Object.assign(new Error('forbidden'), { code: 'forbidden' });
        const { structuredMessageRouting: _routing, ...machineAdmission } = packet.machineAdmission;
        return rpc.handleRequest({ method: `${machineId}:${call.method}`, params: call.request, callerAuthority: 'account_automation',
          authorization: call.authorization, machineAdmission });
      }) : null;
      if (localPluginChild) {
        let approvalContext: RpcActionExecutorContext = { surface: 'plugin' as const, authority: 'account_automation' as const,
          runtimeAccountId: accountId, serverId, serverIdentityId: 'srv_review_home',
          ...(shape === 'local-unobserved-plugin-approval-verify' ? {
            authenticatedLocalRootCustody: { serverIdentityId: 'srv_review_home', accountId,
              machineId, installationId: 'review-installation' },
          } : { machineAdmission: packet.machineAdmission,
            verifyMachineAdmissionCurrent: async () => { throw new Error('Finite children must not re-admit the parent'); } }) };
        let execute = async (context: RpcActionExecutorContext) => executeContributedAction({ runtimeRegistry: runtime.registry, actionId: request.qualifiedActionId,
          input: providerInput, approvalContext: context, actionsSettings: { v: 1, actions: {} }, context: {
            ...context, surface: context.surface === 'rpc' ? undefined : context.surface ?? undefined, defaultSessionId: context.defaultSessionId ?? undefined,
            operationRequestId: request.requestId, operationRpcContext: context,
            ...(workflowChild ? { initiatingActionCaller: context.actionCaller } : {}),
            ...(unobservedPluginChild ? {} : { observePluginExecution: operations.observePluginExecution }),
          } });
        if (workflowChild) {
          const runId = '29831e71-ad14-4d07-ae6d-b3e87250ecb9';
          const attribution = { serverId, accountId, machineId, installationId: 'review-installation' };
          const transport = createWorkflowRunMachineTransport({ runId, credentials, requesterWorkAttributionV1: attribution,
            machineAdmission: packet.machineAdmission,
            isCurrent: async () => true, boundary: { serverId, serverHttpBaseUrl: 'https://review-home.test', happyHomeDir: homeDir,
              getObservedServerIdentityId: () => 'srv_review_home' },
            transport: { machineId, invoke: async () => { throw new Error('Unexpected Workflow Machine RPC'); } },
            runActionOperation: async operation => operation.execute(operation.context) });
          onTestFinished(() => transport.dispose());
          const savedSecretOperationContext = await transport.resolveSavedSecretOperationContext();
          if (!savedSecretOperationContext) throw new Error('Expected admitted Workflow Account custody');
          const unavailable = async (): Promise<never> => { throw new Error('Unexpected Workflow materialization transport'); };
          const resolveContext = createWorkflowActionContextResolver(createCredentialedWorkflowMaterializationHostV1({
            credentials, accountId, serverId, serverHttpBaseUrl: 'https://review-home.test', savedSecretOperationContext,
            callMachineAction: unavailable, readWorkflowDefinition: unavailable,
          }), attribution, transport.resolveActionRequesterContext);
          approvalContext = { ...await resolveContext({ runId, authorization: {
            principal: workflowSessionPrincipal ? { kind: 'session', sessionId: sourceSessionId } : { kind: 'host' },
            admittedPermissionCeiling: 'default' }, workspace: { machineId, directory: root }, workDepth: 0,
            origin: { kind: 'direct', authenticatedStarterV1: { requestRef: 'native-workflow-start',
              requester: { serverId: 'srv_review_home', accountId } } } }),
            serverId, serverIdentityId: 'srv_review_home' };
          if (workflowSourceApproval) {
            const invocationId = '0112707d-f7db-47fe-b096-c3d012b05949';
            const actionId = `${source.manifest.id}/actions/prepare`;
            const actionRequestId = `${runId}/${invocationId}/0`;
            const sealedActionId = shape === 'workflow-source-meta-approval-prepare' ? 'action.invoke' : actionId;
            const sealedInput = sealedActionId === 'action.invoke'
              ? { action: { pluginId: source.manifest.id, localId: 'prepare' }, input: providerInput } : providerInput;
            const definition = { version: 1, inputs: [], defaults: {}, blocks: [
              { kind: 'action', id: 'prepare', actionId: sealedActionId, input: {} },
            ] };
            const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', authoredDefinition: definition, definition,
              materializedLeaves: [], frozenChildren: {}, workDepth: 0, metadata: null, inputs: {}, machineId,
              executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId, directory: root, checkoutRootPath: root } },
              source: { kind: 'inline' }, origin: { kind: 'direct' }, authorization: approvalContext.actionCaller?.kind === 'workflowRun'
                ? approvalContext.actionCaller.authorization : undefined });
            const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId, state: 'running', origin: { kind: 'direct' },
              acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted })) });
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
              binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationId, sequence: '1',
                parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
              progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'prepare', scope: [] },
                attempt: '0', logicalInvocationRecordId: invocationId,
                execution: { kind: 'action', actionId: sealedActionId, actionRequestId, localInputId: 'local', input: sealedInput } } }));
            await storage.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, expectedRevision: storage.run().revision,
              checkpointEnvelope: '{}', invocations: [{ id: invocationId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', contentEnvelope }] });
            await storage.execute({ operation: 'invocations.fact', runId, invocationId, invocationAttempt: '0',
              expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'waiting_for_approval', contentEnvelope });
            workflowStorage = storage;
            const retainedInput = { scopeId: runId, credentials, attribution, happyHomeDir: homeDir,
              homeServerIdentityId: 'srv_review_home', machineAdmission: approvalContext.machineAdmission,
              fromRunClaim: true as const };
            await retainWorkflowRequesterCredentials(retainedInput);
            const store = createCliApprovalsArtifactStore({ credentials, serverId, serverHttpBaseUrl: 'https://review-home.test' });
            const lease = { registry: runtime.registry, source: 'ephemeral' as const, durableRevision: -1, release: async () => {} };
            const invokeSource = createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => lease,
              requestCurrentIntent: createTargetActionCurrentIntentAdapter({ create: request => store.targetActionApprovalsCreate({ request }),
                read: artifactId => store.targetActionApprovalsGet({ artifactId }) }) });
            const sourceExecutor = createActionExecutor({ invokeContributedAction: invokeSource });
            approvalContext = { ...approvalContext, actionRequestId, executionRunTargetMachineId: machineId };
            execute = async context => {
              const result = await sourceExecutor.execute('action.invoke', {
                action: { pluginId: source.manifest.id, localId: 'prepare' }, input: providerInput }, context);
              // Reconstruct a fresh replay after the original transport is gone.
              await transport.dispose();
              sourceReplay = createDaemonExternalActionContributedApprovalReplay({ credentials: installedCredentials,
                readInstallationIdentity: () => ({ version: 1, installationId: 'review-installation', createdAt: 1,
                  publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') }),
                acquireRuntimeRegistryLease: async () => lease, targetActionApprovals: store,
                isApprovalExecutionOriginCurrent: async request => {
                  const start = workflowOperations.length;
                  const current = await createDaemonApprovalExecutionOriginCurrentness({ accountId, machineId, serverId,
                    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: 'srv_review_home' }),
                    resolveTarget: createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: 'https://review-home.test' }),
                    isAccountCurrent: async () => true,
                    readWorkflowActionAdmission: createCredentialedWorkflowActionAdmissionReader({ credentials, serverHttpBaseUrl: 'https://review-home.test' }),
                    resolveCurrentSessionAgentSpawnPolicyV1: async () => approvalContext.sessionAgentSpawnPolicyV1 == null
                      ? null : SessionAgentSpawnPolicyV1Schema.parse(approvalContext.sessionAgentSpawnPolicyV1),
                    listAccountApiTokens: async () => { throw new Error('Workflow source has no PAT'); },
                  })({ ...request, reportStale: reason => {
                    sourceStaleReasons.push(reason); request.reportStale?.(reason); } });
                  originWorkflowOperations.push(...workflowOperations.slice(start));
                  return current;
                } });
              return { matched: true as const, result: result.ok ? { ...result, result: StrictJsonValueSchema.parse(result.result) } : result };
            };
          }
          const invoke = execute;
          execute = async context => {
            const result = await transport.runActionOperation!({ actionId: 'action.invoke', input: {}, context,
              execute: async admitted => {
                const attempt = await invoke(admitted);
                if (!attempt.matched) throw new Error('Expected Workflow SDK source child');
                return attempt.result;
              } });
            return { matched: true as const, result: result.ok ? { ...result, result: StrictJsonValueSchema.parse(result.result) } : result };
          };
        }
        child = execute(approvalContext).then(attempt => {
            childSettled = true;
            if (!attempt.matched) throw new Error('Expected local SDK source child');
            return attempt.result;
          });
      }
      const initialResult = workflowSourceApproval ? await child! : child
        ? { ok: true, result: await Promise.race([approvalPublished, child!.then(value => value.ok ? value.result : value)]) }
        : shape.startsWith('owner-')
        ? { ok: true, result: await service.execute('scm.reviewWorkspace.materializePrepared', input) }
        : await rpc.handleRequest(packet);
      const parsedInitialResult = ActionExecuteResultSchema.safeParse(initialResult);
      expect(parsedInitialResult.success, JSON.stringify(initialResult)).toBe(true);
      let result: ActionExecuteResult = ActionExecuteResultSchema.parse(initialResult);
      releaseApprovalObservation();
      const targetPath = shape.endsWith('verify') ? root : join(root, buildWorktreeRelativePath('source'));
      if (approvalShape) {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        const receipt = ActionApprovalRequestCreatedResultSchema.parse(result.ok ? result.result : null);
        if (child && !workflowSourceApproval) {
          // The persisted Ask is visible before consent, but the Account caller
          // must consume the eventual verification, not this intermediate receipt.
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(childSettled).toBe(false);
        }
        const held = operations.store.findByRequestIdentity({ accountId, machineId }, request.qualifiedActionId, request.requestId);
        if (!unobservedPluginChild) {
          expect(held).toMatchObject({ state: 'running', progress: { phase: 'waiting_for_approval', approval: receipt } });
        }
        if (!verifyShape) expect(runScmExecutable(root, 'git', ['worktree', 'list', '--porcelain'])).not.toContain(targetPath);
        const decider = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
          serverId, serverIdentityId: 'srv_review_home', serverHttpBaseUrl: 'https://review-home.test' },
          sourceReplay ? { targetActionApprovalReplay: sourceReplay } : undefined);
        const decision = shape.endsWith('reject') ? 'reject' : shape.endsWith('cancel') ? 'cancel' : 'approve';
        const workflowReplayStart = workflowOperations.length;
        const decided = await decider.executor.execute('approval.request.decide', { artifactId: receipt.artifactId, decision },
          { surface: workflowAccountSource || workflowPrepare || workflowComparison ? 'ui' : 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: accountId,
            serverId, serverIdentityId: 'srv_review_home', actionRequestId: 'approve-review-workspace' });
        if (guestComparison) {
          // Another person on the owner's Machine never reaches the forge on the installed Account's connection.
          expect(decided).toMatchObject({ ok: false, errorCode: expect.any(String) });
          expect(providerAuthorizations).toEqual([]);
          return;
        }
        if (workflowGuestPrepare) {
          expect(decided).toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable',
            details: { details: { requestId: expect.stringMatching(/:scm\.reviewWorkspace\.materializePrepared:1$/) } } });
          const store = createCliApprovalsArtifactStore({ credentials, serverId, serverHttpBaseUrl: 'https://review-home.test' });
          expect(await store.targetActionApprovalsGet({ artifactId: receipt.artifactId }))
            .toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'filesystem_identity_custody_unavailable' } });
          expect(runScmExecutable(root, 'git', ['worktree', 'list', '--porcelain'])).not.toContain(targetPath);
          return;
        }
        expect(decided, JSON.stringify({ decided, sourceStaleReasons })).toMatchObject({ ok: true });
        if (workflowSourceApproval) {
          expect(decided, JSON.stringify({ decided, sourceStaleReasons })).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
          expect(workflowOperations.slice(workflowReplayStart)).toEqual(['get', 'invocations.get']);
          expect(originWorkflowOperations).toEqual(['get', 'invocations.get']);
          const store = createCliApprovalsArtifactStore({ credentials, serverId, serverHttpBaseUrl: 'https://review-home.test' });
          const settled = await store.targetActionApprovalsGet({ artifactId: receipt.artifactId });
          if (!settled?.execution?.ok) throw new Error('Expected source approval execution');
          result = { ok: true, result: settled.execution.result };
        } else if (unobservedPluginChild) {
          result = await child!;
          expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: verifyShape ? 'verified' : 'prepared' } });
        } else {
          if (!held) throw new Error('Expected retained source operation');
          const terminal = await operations.handlers.getV2({ operationId: held.operationId, waitForTerminal: true });
          if (decision !== 'approve') {
            if (child) expect(await child).toMatchObject({ ok: false,
              errorCode: decision === 'reject' ? 'approval_rejected' : 'approval_canceled' });
            expect(terminal, JSON.stringify({ decided, terminal })).toMatchObject({ kind: 'found', operation: {
              state: 'failed',
              error: { errorCode: decision === 'reject' ? 'approval_rejected' : 'approval_canceled' },
            } });
            expect(runScmExecutable(root, 'git', ['worktree', 'list', '--porcelain'])).not.toContain(targetPath);
            expect(post.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/artifacts')).toHaveLength(1);
            return;
          }
          expect(terminal, JSON.stringify({ decided, terminal })).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
          if (terminal.kind !== 'found') throw new Error('Expected settled source operation');
          const settled = readActionOperationTerminalResultV1(terminal.operation);
          if (!settled) throw new Error('Expected terminal source result');
          result = settled;
          if (child) expect(await child).toMatchObject({ ok: true, result: { kind: 'verified' } });
        }
      }
      if (workflowAccountSource) {
        expect(result).toMatchObject({ ok: true, result: { scope: { accountId, serverId: 'srv_review_home' } } });
        return;
      }
      if (workflowComparison) {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: connected
          ? { success: true, comparison: { endpoints: { before: comparisonBaseSha, after: sourceHeadSha },
            pullRequest: { baseOid: comparisonBaseSha }, inventory: { state: 'complete', files: [{ path: 'changed.ts' }] } } }
          : { success: false, errorCode: 'DIFF_UNAVAILABLE', failureCause: { errorCode: expect.stringMatching(/^plugin_(action_form_)?connected_account_/u) } } });
        // Only the requester's own connection reached the forge.
        expect([...new Set(providerAuthorizations)]).toEqual(connected ? ['Bearer requester-github-token'] : []);
        expect(homeRelay).not.toHaveBeenCalled();
        return;
      }
      if (workflowSessionStatus) {
        expect(result).toMatchObject({ ok: true, result: { success: true, snapshot: { repo: { isRepo: true } } } });
        return;
      }
      if (shape === 'owner-foreign-manage') {
        // Another person never fetches with the Machine owner's Git sign-in; without an account of their own it ends here.
        expect(result).toMatchObject({ ok: true, result: { success: false, errorCode: 'REMOTE_AUTH_REQUIRED' } });
        expect(runScmExecutable(root, 'git', ['worktree', 'list', '--porcelain'])).not.toContain(targetPath);
        return;
      }
      expect(result, JSON.stringify({ result, sourceEntered, approvalPaths,
        getPaths: get.mock.calls.map(([url]) => new URL(String(url)).pathname),
        postPaths: post.mock.calls.map(([url]) => new URL(String(url)).pathname) })).toMatchObject(approvalShape
          ? { ok: true, result: verifyShape ? { kind: 'verified' }
            : { kind: 'prepared', repositoryPath: targetPath, created: true } }
          : { ok: true, result: { success: true,
            ...(shape.endsWith('verify') ? { verification: { targetPath, sourceHeadSha } } : { targetPath, created: true }) } });
      expect(runScmExecutable(targetPath, 'git', ['rev-parse', 'HEAD'])).toBe(sourceHeadSha);
      if (shape.endsWith('prepare')) expect(runScmExecutable(targetPath, 'git', ['branch', '--show-current'])).toBe('source');
      if (approvalShape) expect(post.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/artifacts')).toHaveLength(1);
      else expect(post.mock.calls.every(([url]) => String(url).endsWith(`/v1/machines/${machineId}/admission/verify`))).toBe(true);
    } finally {
      await runtime.dispose();
      await approvalChannel?.close();
      restoreHttp?.();
      await approvalHome?.close();
      await removeTempDir(root);
    }
  });
}, 120_000);
