import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import axios from 'axios';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { createHash, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor, createEmptyMachineSetupDesiredV1 } from '@happier-dev/protocol';
import { x25519 } from '@noble/curves/ed25519';
import { encodeBase64, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { encryptWithDataKey } from '@/api/encryption';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionResponseEnvelopeV1Schema,
  projectDeploymentReadAdmissionV1, projectDeploymentNativeAdmissionV1, createDeploymentCandidatePublicationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, isDeploymentChildRootActionIdV1, isDeploymentPromoteActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_STOP_ACCEPTED_HEADER_V1, DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1, DeploymentCancelTransitionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createCliActionDeps } from './createCliActionDeps';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { normalizeActionsSettingsV1, setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import tweetnacl from 'tweetnacl';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { GITHUB_NATIVE_READ_ACTIONS, githubNativeReadActionId } from '../../../../../packages/plugins/scm-github/src/triage/readActions';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { createStubGithubTransport } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support';
import { CONFIGURED_ACCOUNT, stateInput } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubMutation.test-support';
import { GITHUB_PULL_REQUEST_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

afterEach(() => vi.restoreAllMocks());
const token = `header.${Buffer.from(JSON.stringify({ sub: 'deployment-account' })).toString('base64url')}.signature`;
it('records Stop from the original CLI for the exact controller-free receipt', async () => {
  const serverId = 'srv_deployment_home';
  const accountToken = `header.${Buffer.from(JSON.stringify({ sub: 'deployment-account', tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const input = { serverId, environmentId: 'hosted-env', deploymentId: 'receipt', expectedReceiptRevision: 3 };
  const environment = createDeploymentEnvironmentHeaderV1({ id: input.environmentId, serverId, controllerMachineId: null,
    owner: { kind: 'account', accountId: 'deployment-account' } });
  const result = { ok: true, environmentId: input.environmentId, revision: 4,
    deploymentId: input.deploymentId, deploymentRevision: 4, state: 'outcome_unknown' };
  const path = `/v1/deployments/environments/${input.environmentId}`;
  const requests = vi.spyOn(axios, 'request').mockImplementation(async ({ url, method, data }) => {
    if (new URL(String(url)).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
      return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
    }
    if (method === 'GET') {
      expect(new URL(String(url)).pathname).toBe(path);
      return { status: 200, data: { ok: true, environment, targetLinks: [] } };
    }
    expect(method).toBe('POST');
    expect(new URL(String(url)).pathname).toBe(`${path}/deployments/${input.deploymentId}/transitions`);
    expect(DeploymentCancelTransitionInputV1Schema.parse(data)).toEqual({ ...input, kind: 'cancel' });
    return { status: 200, data: result, headers: { [DEPLOYMENT_STOP_ACCEPTED_HEADER_V1]: '1' } };
  });
  const reads = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    expect(new URL(url).pathname).toBe('/v1/account/encryption');
    return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
  });
  const executor = createCliActionExecutorFromCredentials({
    credentials: { token: accountToken, encryption: null, credentialProvenance: 'stored_session' },
    serverId, serverIdentityId: serverId, serverApiUrl: 'https://deployment-home.test',
  });
  const stopped = await executor.execute(DEPLOYMENT_CANCEL_ACTION_ID_V1, input, {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'stop-receipt',
    bypassApprovals: true,
  });
  const homeRequests = requests.mock.calls.map(([request]) => [request.method, new URL(request.url!).pathname]);
  expect(stopped, JSON.stringify({ stopped, homeRequests, reads: reads.mock.calls.map(([url]) => new URL(url).pathname) }))
    .toMatchObject({ ok: true, result });
  expect(homeRequests.filter(([, pathname]) => pathname !== AUTOMATION_ACTION_INDEX_HTTP_PATH_V1))
    .toEqual([['GET', path], ['POST', `${path}/deployments/${input.deploymentId}/transitions`]]);
});

it('presents the accepted Setup Run when requesting Home authority for its catalog App', async () => {
  const { buildWorkflowActionContext } = await import('@/daemon/workflows/workflowActionContext');
  const { MACHINE_SETUP_APPLY_ACTION_ID_V1 } = await import('@happier-dev/protocol/machines/managed/actionIdsV1');
  const { DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const serverId = 'srv_deployment_home';
  const machineId = 'setup-target';
  const installationId = 'setup-installation';
  const accountId = 'deployment-account';
  const target = { kind: 'machine' as const, machineId };
  const parent = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'accepted-setup', binding: {
    accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 7 }, accountEncryptionMode: 'plain',
    serverIdentityId: serverId, machineId, installationId, requestId: 'setup-apply', requestEnvelopeDigest: 'a'.repeat(43),
    actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1, target,
  } });
  const input = { serverId, machineId, mode: 'apply', bindings: [],
    templateRef: { sourceId: 'apps', itemId: 'redis', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
    newProject: { name: 'Redis', requestKey: 'redis-project', owner: { kind: 'account', accountId } },
    environment: { kind: 'create', name: 'Redis', requestKey: 'redis-environment', protection: 'nonProduction',
      purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId },
    target: { kind: 'new', installationId }, destination: { kind: 'stored' }, deploy: { requestKey: 'redis-deploy' },
  };
  const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(9));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    expect(path).toBe(`/v1/machines/${machineId}`);
    return { status: 200, data: { machine: { id: machineId, kind: 'persistent', active: true, installationId,
      storageMode: 'plain', revokedAt: null, replacedByMachineId: null,
      installationPublicKey: Buffer.from(installationKey.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(installationKey.publicKey).toString('base64url'),
      access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    } } };
  });
  const send = vi.spyOn(axios, 'post').mockResolvedValue({ status: 403, data: { error: 'credential_scope_denied' } });
  const executor = createCliActionExecutorFromCredentials({
    credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 7,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null },
    serverId, serverIdentityId: serverId, serverApiUrl: 'https://deployment-home.test', machineId,
    pluginActionExecutionOwner: 'current_process', externalActionMachineRequestPrivateKey: installationKey.secretKey,
    externalActionMachineInstallationId: installationId,
    machineActionDirectTargetTransport: { machineId, invoke: async () => { throw new Error('Home must admit the App first'); } },
  });
  const runId = 'setup-run';
  const actionRequestId = 'setup-run:redis-app';
  const actionId = DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1;
  const result = await executor.execute(actionId, input, { ...buildWorkflowActionContext({ runId,
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default', externalActionExecutionAuthorization: parent },
    workspace: { machineId },
  }), actionRequestId });
  expect(result.ok).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
  const [url, body] = send.mock.calls[0]!;
  expect(new URL(url).pathname).toBe(`/v1/actions/${actionId}/execution-authorization`);
  expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body)).toMatchObject({
    machineId, executionAuthorization: parent, workflowActionOrigin: { runId, requestId: actionRequestId },
    installationProof: expect.anything(), envelope: { input, target },
  });
});

it('asks Home for the preview Environment\'s own controller when the Workflow Run works on another computer', async () => {
  const serverId = 'srv_deployment_home';
  const accountId = 'deployment-account';
  const publisher = 'workflow-publisher';
  const controllerMachineId = 'preview-controller';
  const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };
  const reference = { templateEnvironmentId: 'template', runtimeTargetLinkId: 'template-runtime', pullRequestId: '17' };
  vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
    expect(new URL(String(url)).pathname).toBe('/v1/deployments/environments');
    return { status: 200, data: { ok: true, coverage: 'complete', nextCursor: null, items: [createDeploymentEnvironmentHeaderV1({
      id: 'retained', serverId, projectSourceId: 'source', purpose: 'preview', controllerMachineId,
      previewTemplateEnvironmentId: reference.templateEnvironmentId, previewTargetLinkId: reference.runtimeTargetLinkId,
      previewPullRequestId: reference.pullRequestId, previewRepositoryId: 'repository' })] } };
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(url).pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    expect(new URL(url).pathname).toBe(`/v1/machines/${controllerMachineId}`);
    return { status: 200, data: { machine: { id: controllerMachineId, kind: 'persistent', active: true,
      installationId: 'preview-installation', storageMode: 'plain', revokedAt: null, replacedByMachineId: null,
      installationMlDsa65PublicKey: Buffer.from(installationKeyPairFixture(new Uint8Array(32).fill(19)).publicKey).toString('base64url'),
      access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } } } };
  });
  const send = vi.spyOn(axios, 'post').mockResolvedValue({ status: 403, data: { error: 'credential_scope_denied' } });
  const executor = createCliActionExecutorFromCredentials({
    credentials: { token: `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 7,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null },
    serverId, serverIdentityId: serverId, serverApiUrl: 'https://deployment-home.test', machineId: publisher,
    pluginActionExecutionOwner: 'current_process',
    externalActionMachineRequestPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(9)).secretKey,
    externalActionMachineInstallationId: 'workflow-installation',
    machineActionDirectTargetTransport: { machineId: publisher, invoke: async () => { throw new Error('Home must admit the preview first'); } },
  });
  const actionId = 'deployments.environments.create';
  const result = await executor.execute(actionId, { mode: 'apply', serverId, projectSourceId: 'source', requestKey: 'create-preview',
    name: 'pr-17', protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
    preview: { ...reference, expectedTemplateRevision: 1, headSha: 'a'.repeat(40), provenance: { v: 1, ...reference, repository,
      headRepository: { ...repository, repository: 'contributor/app' }, pullRequestNumber: 17,
      author: { id: 'contributor', login: 'contributor' } } } }, {
    surface: 'agent', authority: 'account_automation', actionRequestId: 'workflow-run:preview',
    executionRunWorkflowRunId: 'workflow-run', executionRunTargetMachineId: publisher,
    externalActionTarget: { kind: 'machine', machineId: publisher },
    actionCaller: { kind: 'workflowRun', runId: 'workflow-run',
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
  });
  expect(send, JSON.stringify(result)).toHaveBeenCalledTimes(1);
  const [url, body] = send.mock.calls[0]!;
  expect(new URL(url).pathname).toBe(`/v1/actions/${actionId}/execution-authorization`);
  expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body)).toMatchObject({ machineId: publisher,
    envelope: { target: { kind: 'machine', machineId: controllerMachineId } } });
});

it.each([
  ['deployments.backups.verify', 'verify'],
  ['deployments.backups.restore', 'prepare'],
  ['deployments.backups.restore', 'confirm'],
] as const)('delivers a detached Workflow backup Action %s (%s) through signed Home admission', async (actionId, phase) => {
    const publisherToken = `header.${Buffer.from(JSON.stringify({ sub: 'deployment-account', tokenEpoch: 7,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const verifying = phase === 'verify';
    const targetFields = { serverId: 'deployment-home', machineId: 'backup-target', installationId: 'backup-installation',
      environmentId: verifying ? 'source-env' : 'drill-env', targetLinkId: verifying ? 'source-link' : 'drill-link',
      deploymentId: 'deployment', expectedRevision: 1 };
    const snapshot = { backupOperationId: 'capture', snapshotId: 'a'.repeat(64) };
    const input = verifying ? { ...targetFields, ...snapshot, configRevision: 2, level: 'manifestReadBack' }
      : { ...targetFields, mode: phase, source: { kind: 'repository', ...snapshot,
        origin: { environmentId: 'source-env', targetLinkId: 'source-link' } },
      destination: { kind: 'database', service: 'database', database: 'app' },
      ...(phase === 'confirm' ? { prepareOperationId: 'restore-prepare' } : {}) };
    const result = verifying ? { kind: 'verified', operationId: 'verify', ...snapshot,
      environmentId: input.environmentId, configRevision: 2, repositoryId: 'b'.repeat(64),
      level: 'manifestReadBack', verified: true }
      : phase === 'prepare' ? { kind: 'prepared', operationId: 'restore-prepare', evidence: {} }
        : { kind: 'restored', verified: true, nextAction: 'none', evidence: {} };
    const environment = createDeploymentEnvironmentHeaderV1({ id: input.environmentId, serverId: input.serverId,
      controllerMachineId: input.machineId });
    vi.spyOn(axios, 'request').mockImplementation(async ({ url, method }) => {
      expect(method).toBe('GET');
      expect(new URL(String(url)).pathname).toBe(`/v1/deployments/environments/${input.environmentId}`);
      return { status: 200, data: { ok: true, environment, targetLinks: [] } };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      expect(path).toBe(`/v1/machines/${input.machineId}`);
      return { status: 200, data: { machine: { id: input.machineId, kind: 'persistent', active: true,
        installationId: input.installationId, storageMode: 'plain', revokedAt: null, replacedByMachineId: null,
        installationMlDsa65PublicKey: Buffer.from(installationKeyPairFixture(new Uint8Array(32).fill(19)).publicKey).toString('base64url'),
        access: { custodian: { accountId: 'deployment-account', displayName: 'Owner' },
          role: 'manage', resourceMode: 'plain', accessState: 'ready' } } } };
    });
    let transportAssertion: unknown;
    const respond = async (url: string, data: unknown) => {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(data);
      const target = { kind: 'machine', machineId: input.machineId };
      const workflowActionOrigin = { runId: 'workflow-run', requestId: 'backup-invocation' };
      const canonicalInput = { ...input, serverId: 'srv_deployment_home' };
      expect(request.envelope).toMatchObject({ target, input: canonicalInput });
      if (new URL(url).pathname.endsWith('/execution-authorization')) {
        expect(request).toMatchObject({ machineId: 'workflow-publisher', installationProof: expect.anything(), workflowActionOrigin });
        return { status: 200, data: JSON.parse(JSON.stringify(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof',
            installationRecipient: installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(19)), input.installationId), binding: {
          accountId: 'deployment-account', custodianAccountId: 'deployment-account',
          authentication: { kind: 'terminal', tokenEpoch: 7 }, accountEncryptionMode: 'plain',
          serverIdentityId: 'srv_deployment_home', machineId: input.machineId, installationId: input.installationId,
          actionId, requestId: request.envelope.requestId, target, workflowActionOrigin, environmentId: input.environmentId,
          deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, canonicalInput),
          deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, canonicalInput),
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        } }))) };
      }
      expect(new URL(url).pathname).toBe(`/v1/actions/${actionId}`);
      expect(request).toMatchObject({ machineId: input.machineId, executionAuthorization: {
        token: 'home-proof', binding: { workflowActionOrigin }, requesterAccountContext: expect.anything(),
      } });
      return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
        actionId, requestId: 'backup-invocation', execution: { ok: true, result } }) };
    };
    const send = vi.spyOn(axios, 'post').mockImplementation(async (url, data) => {
      try {
        return await respond(url, data);
      } catch (error) {
        transportAssertion = error;
        throw error;
      }
    });
    const executor = createCliActionExecutorFromCredentials({
      credentials: { token: publisherToken, encryption: null }, serverId: input.serverId,
      serverIdentityId: 'srv_deployment_home', serverApiUrl: 'https://deployment-home.test', machineId: 'workflow-publisher',
      pluginActionExecutionOwner: 'current_process',
      runActionOperation: async () => { throw new Error('The receiving daemon owns the backup operation'); },
      externalActionMachineRequestPrivateKey: installationKeyPairFixture(new Uint8Array(32).fill(9)).secretKey,
      externalActionMachineInstallationId: 'workflow-installation',
      machineActionDirectTargetTransport: { machineId: 'workflow-publisher', invoke: async () => {
        throw new Error('The Workflow publisher is not the backup target');
      } },
      actionsSettingsProvider: { getActionsSettings: () => setScopedActionApprovalPreference({
        settings: normalizeActionsSettingsV1({}), actionId: 'deployments.backups.restore',
        scope: { kind: 'environment', environmentId: 'drill-env' }, surface: 'agent', mode: 'waived',
      }) },
    });
    const execution = await executor.execute(actionId, input, {
      surface: 'agent', authority: 'account_automation', actionRequestId: 'backup-invocation',
      executionRunWorkflowRunId: 'workflow-run', executionRunTargetMachineId: 'workflow-publisher',
      externalActionTarget: { kind: 'machine', machineId: 'workflow-publisher' },
      actionCaller: { kind: 'workflowRun', runId: 'workflow-run',
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
    });
    if (transportAssertion) throw transportAssertion;
    if (!execution.ok) throw new Error(JSON.stringify({ execution, requests: send.mock.calls.map(([url]) => url) }));
    expect(execution.result).toEqual(result);
    expect(send).toHaveBeenCalledTimes(2);
  });

const artifact = { contentArtifactId: 'private-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
function executor() {
  return createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
    sessionId: 'deployment-session', mode: 'plain', ctx: null,
    serverId: 'deployment-home', serverHttpBaseUrl: 'https://deployment-home.test' }));
}

it('sends collectorless Product events setup from the CLI through the Home and preserves its plan refusal', async () => {
  const { DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const environment = createDeploymentEnvironmentHeaderV1({ ...artifact, id: 'events-env', serverId: 'deployment-home',
    controllerMachineId: null, owner: { kind: 'account', accountId: 'deployment-account' } });
  const storedArtifact = {
    id: artifact.contentArtifactId, ownerAccountId: 'deployment-account', access: 'owner', encryptionMode: 'plain',
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Events' }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({
      name: 'Events', retainPreviousDeployments: 1, definition: { kind: 'repository', ref: 'main' }, bindings: [],
    }) }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
  };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    expect(path).toBe(`/v1/artifacts/${artifact.contentArtifactId}`);
    return { status: 200, data: storedArtifact };
  });
  const input = { serverId: 'deployment-home', environmentId: environment.id, expectedRevision: environment.revision, hostedEvents: true };
  const path = `/v1/deployments/environments/${environment.id}`;
  const requests = vi.spyOn(axios, 'request').mockImplementation(async request => {
    if (request.method === 'GET') {
      expect(new URL(request.url!).pathname).toBe(path);
      return { status: 200, data: { ok: true, environment, targetLinks: [] } };
    }
    expect({ method: request.method, path: new URL(request.url!).pathname, data: request.data }).toEqual({
      method: 'POST', path: `${path}/telemetry`, data: input,
    });
    return { status: 403, data: { ok: false, error: 'hosted_analytics_not_included' } };
  });
  const result = await executor().execute(actionId, input, {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true,
    serverId: input.serverId, runtimeAccountId: 'deployment-account',
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'hosted_analytics_not_included' });
  expect(requests.mock.calls.at(-1)?.[0].method).toBe('POST');
});

it('says that a removed Environment has no content when Product events are set for it', async () => {
  const { DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1: actionId } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const environment = { ...createDeploymentEnvironmentHeaderV1({ id: 'removed-env', serverId: 'deployment-home',
    controllerMachineId: null, owner: { kind: 'account', accountId: 'deployment-account' } }),
    contentArtifactId: null, contentHeaderVersion: 1, contentBodyVersion: 1, deletedAtMs: 2 };
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
  const requests = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, environment, targetLinks: [] } });
  const result = await executor().execute(actionId, { serverId: 'deployment-home', environmentId: environment.id,
    expectedRevision: environment.revision, hostedEvents: true }, {
    surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, bypassApprovals: true,
    serverId: 'deployment-home', runtimeAccountId: 'deployment-account',
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'deployment_content_unavailable' });
  expect(requests.mock.calls.map(([request]) => request.method)).not.toContain('POST');
});

it.each([
  { effect: 'hosted check', path: DEPLOYMENT_TARGET_HOSTED_CHECK_HTTP_PATH_V1 },
  { effect: 'target list', path: '/v1/deployments/targets/list' },
])('refuses the $effect before HTTP when the requester’s headers are unavailable', async ({ effect, path }) => {
  const serverId = `srv_${'c'.repeat(32)}`;
  const serverHttpBaseUrl = 'https://deployment-home.test';
  const accountId = 'deployment-requester';
  const machineId = 'owned-controller';
  const externalActionTarget = { kind: 'machine' as const, machineId };
  const projectSourceId = 'worker-source';
  const sourcePath = `/v1/projects/sources/${projectSourceId}`;
  const target = { pluginId: 'happier.deploy.cloudflare', localId: 'workers' };
  const credentialRef = { service: { pluginId: target.pluginId, localId: 'cloudflare' }, accountId: 'saved-credential' };
  const providerEnvironment = { kind: 'native', selection: { kind: 'script', scriptName: 'owned-worker' } };
  const providerIdentity = { providerAccountId: 'cloudflare-account', providerResourceId: 'native-tag', providerEnvironment: 'script:owned-worker' };
  const actionId = DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1;
  const hosted = effect === 'hosted check';
  const input = { serverId, projectSourceId, target, fields: { sourceMethod: 'upload', providerEnvironment, providerIdentity },
    ...(hosted ? { controllerMachineId: null, hostedCredential: { resourceId: 'hosted-secret-id', resourceRevision: 1 } }
      : { controllerMachineId: machineId, credentialRef }) };
  const rootProof = 'deployment-requester-proof';
  const home = vi.spyOn(axios, 'request').mockImplementation(async request => {
    if (new URL(request.url!).pathname !== sourcePath) return { status: 401, data: { error: 'unauthenticated' } };
    expect(request.headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: rootProof });
    expect(request.headers).not.toHaveProperty('Authorization');
    return { status: 200, data: { ok: true, canManage: true, source: { id: projectSourceId, revision: 1,
      name: 'Worker', owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } } };
  });
  const refuse = vi.fn<(method: string, effectActionId: string) => null>(() => null);
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: rootProof, binding: {
    accountId, principalId: accountId, credentialId: '00000000-0000-4000-8000-000000000099', grant: API_TOKEN_FULL_GRANT_V1,
    accountEncryptionMode: 'plain', serverIdentityId: serverId, machineId, installationId: 'deployment-installation',
    custodianAccountId: 'deployment-account', actionId, requestId: 'deployment-check', requestEnvelopeDigest: 'a'.repeat(43),
    target: externalActionTarget,
  } });
  const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'cli-global', mode: 'plain', ctx: null,
    serverId, serverIdentityId: serverId, serverHttpBaseUrl });
  const executor = createActionExecutor({ ...deps,
    // The provider Inspection runs on another process. Keep the CLI target check and its Home reads real.
    routeHostChildAction: async request => {
      if (request.actionId !== ACTION_INVOKE_ACTION_ID_V1) return null;
      const { input: inspection } = ActionInvokeInputSchema.parse(request.input);
      if (!inspection || typeof inspection !== 'object' || !('credentialPrincipal' in inspection)) {
        throw new Error('Missing requester principal on provider inspection');
      }
      return { ok: true, result: { credentialPrincipal: inspection.credentialPrincipal, providerIdentity, providerEnvironment } };
    },
  });
  const result = await executor.execute(actionId, input, { surface: 'agent', authority: 'account_automation', serverId,
    externalActionTarget, externalActionExecutionAuthorization: { ...authorization, requesterHttpProjection: {
      accountId, serverId, serverIdentityId: serverId, serverHttpBaseUrl, accountEncryptionMode: 'plain', isCurrent: async () => true,
      createRequestHeaders: async request => request.path === path ? refuse(request.method, request.effectActionId)
        : { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: rootProof },
    } },
  });
  expect(refuse).toHaveBeenCalledTimes(1);
  expect(refuse).toHaveBeenCalledWith('POST', actionId);
  expect.soft(result).toMatchObject({ ok: false, errorCode: 'action_forbidden' });
  // The list needs the signed source read first. Neither refused POST may reach Home.
  expect(home.mock.calls.map(([request]) => new URL(request.url!).pathname)).toEqual(hosted ? [] : [sourcePath]);
});

it.each(['exact tag', 'script name'] as const)('checks an owned Cloudflare Worker by %s when the connection profile differs from Home', async selection => {
  const { DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
  const serverId = `srv_${'c'.repeat(32)}`;
  const profileId = 'stack_cloudflare-check__id_profile';
  const accountId = 'deployment-account';
  const owner = { kind: 'account', accountId } as const;
  const target = { pluginId: 'happier.deploy.cloudflare', localId: 'workers' };
  const projectSourceId = 'worker-source';
  const scriptName = 'owned-worker';
  const providerEnvironment = { kind: 'native', selection: { kind: 'script', scriptName } };
  const providerIdentity = { providerAccountId: 'cloudflare-account', providerResourceId: 'native-tag',
    providerEnvironment: `script:${scriptName}` };
  const credentialRef = { service: { pluginId: target.pluginId, localId: 'cloudflare' }, accountId: 'saved-credential' };
  const environment = createDeploymentEnvironmentHeaderV1({ id: 'worker-environment', serverId, owner, projectSourceId });
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'worker-link', environmentId: environment.id,
    source: { kind: 'plugin', contribution: target }, targetKind: 'cloudflare-workers', machines: [], members: [] });
  let inventoryReads = 0;
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    const url = new URL(request.url!);
    if (url.pathname === `/v1/projects/sources/${projectSourceId}`) return { status: 200, data: { ok: true,
      canManage: true, source: { id: projectSourceId, revision: 1, name: 'Worker', owner, audience: [], createdByAccountId: accountId } } };
    if (url.pathname === '/v1/deployments/targets/list') {
      inventoryReads++;
      return typeof request.data === 'object' && request.data !== null && 'serverId' in request.data && request.data.serverId === serverId
        ? { status: 200, data: { ok: true, items: [{ environment, targetLink }], coverage: 'complete', nextCursor: null } }
        : { status: 404, data: { ok: false, error: 'deployment_unavailable' } };
    }
    throw new Error(`Unexpected Home request ${url.pathname}`);
  });
  const storedTargetLinkArtifact = {
    id: targetLink.contentArtifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    header: encodePlainArtifactStoredContent({ kind: 'deployment-target-link.v1', title: 'Existing Worker' }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ providerIdentity }) }),
    headerVersion: targetLink.contentHeaderVersion, bodyVersion: targetLink.contentBodyVersion,
    seq: 1, createdAt: 1, updatedAt: 1,
  };
  let batchArtifactReads = 0;
  vi.spyOn(axios, 'post').mockImplementation(async (value, data) => {
    const { pathname } = new URL(String(value));
    if (pathname === '/v1/artifacts/read') {
      batchArtifactReads++;
      const { artifactIds } = data as { artifactIds: readonly string[] };
      expect(artifactIds).toEqual([targetLink.contentArtifactId]);
      return { status: 200, data: { items: artifactIds.map(artifactId => ({
        artifactId, ok: true, artifact: storedTargetLinkArtifact, recipientCensus: null,
      })) } };
    }
    throw new Error(`Unexpected Home post ${pathname}`);
  });
  vi.spyOn(axios, 'get').mockImplementation(async value => {
    const { pathname } = new URL(value);
    if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    if (pathname === `/v1/artifacts/${targetLink.contentArtifactId}`) return { status: 200, data: storedTargetLinkArtifact };
    throw new Error(`Unexpected Home read ${pathname}`);
  });
  const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'cli-global', mode: 'plain', ctx: null,
    serverId: profileId, serverIdentityId: serverId, serverHttpBaseUrl: 'https://deployment-home.test' });
  const executor = createActionExecutor({ ...deps,
    // The provider Inspect is on another process. The CLI, catalog and Home read projection stay real.
    routeHostChildAction: async request => {
      if (request.actionId !== 'action.invoke') return null;
      expect(request.input).toMatchObject({ input: { providerEnvironment,
        ...(selection === 'exact tag' ? { providerIdentity } : { providerAccountId: providerIdentity.providerAccountId }) } });
      const input = request.input as { input: { credentialPrincipal: unknown } };
      return { ok: true, result: { credentialPrincipal: input.input.credentialPrincipal, providerIdentity, providerEnvironment } };
    },
  });
  const result = await executor.execute(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, {
    serverId, projectSourceId, target, credentialRef, controllerMachineId: 'owned-controller',
    fields: { sourceMethod: 'upload', providerEnvironment,
      ...(selection === 'exact tag' ? { providerIdentity } : { providerAccountId: providerIdentity.providerAccountId }) },
  }, { surface: 'agent', authority: 'account_automation', serverId });
  expect(inventoryReads, JSON.stringify(result)).toBe(1);
  expect(batchArtifactReads, JSON.stringify(result)).toBe(1);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'alreadyLinked', association: {
    targetLinkId: targetLink.id, environment: { serverId, projectSourceId, environmentId: environment.id },
  } } });
});

it('admits a same-Account PAT deployments.targets.check for Cloudflare Pages through executeExternalAction and refuses unprojected E2EE PATs with api_token_encryption_access', async () => {
  const { DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
  const { projectExternalActionDeploymentPreparationEnvelopeAdmissionV1 } = await import('@happier-dev/protocol/actions/externalActionApi');
  const { API_TOKEN_FULL_GRANT_V1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
  const { executeExternalAction } = await import('@/daemon/externalActions/executeExternalAction');
  const { createDeploymentTargetRoleAdmissionHost } = await import('@/deployments/targets/createDeploymentTargetRoleAdmissionHost');
  const { admitDeploymentTargetRoleForHost } = await import('@/deployments/targets/admitDeploymentTargetRoleForHost');
  const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
  const { resolveRegistryConnectedAccountActionCredentialPurposeAuthorization } = await import(
    '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations'
  );
  const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');

  const serverId = `srv_${'e'.repeat(32)}`;
  const serverHttpBaseUrl = 'https://deployment-home.test';
  const accountId = 'deployment-account';
  const machineId = 'owned-controller';
  const installationId = 'owned-installation';
  const credentialId = '00000000-0000-4000-8000-000000000099';
  const principalId = 'principal-pat';
  const target = { pluginId: 'happier.deploy.cloudflare', localId: 'pages' };
  const credentialRef = { service: { pluginId: target.pluginId, localId: 'cloudflare' }, accountId: 'saved-cf' };
  const owner = { kind: 'account', accountId } as const;
  const registry = readCurrentContributionRegistry();
  const daemonPurposes = { owner: { id: 'daemon-purposes' } } as unknown as NonNullable<
    Awaited<ReturnType<NonNullable<NonNullable<Awaited<ReturnType<typeof createDeploymentTargetRoleAdmissionHost>>>['readConnectedAccountPurposes']>>>
  >;

  vi.spyOn(axios, 'request').mockImplementation(async request => {
    const url = new URL(request.url!);
    if (url.pathname === '/v1/projects/sources/source-matching') {
      return { status: 200, data: { ok: true, canManage: true, source: {
        id: 'source-matching', revision: 1, name: 'Matching Repo', owner, audience: [], createdByAccountId: accountId,
        repository: {
          provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'octo/installed-repo' },
          protocol: 'https',
        },
      } } };
    }
    if (url.pathname === '/v1/projects/sources/source-mismatched') {
      return { status: 200, data: { ok: true, canManage: true, source: {
        id: 'source-mismatched', revision: 1, name: 'Mismatched Repo', owner, audience: [], createdByAccountId: accountId,
        repository: {
          provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'octo/other-repo' },
          protocol: 'https',
        },
      } } };
    }
    if (url.pathname === '/v1/deployments/targets/list') {
      return { status: 200, data: { ok: true, items: [], coverage: 'complete', nextCursor: null } };
    }
    throw new Error(`Unexpected Home request ${url.pathname}`);
  });

  const deps = createCliActionDeps({
    token, credentials: { token, encryption: null }, sessionId: 'cli-global', mode: 'plain', ctx: null,
    serverId, serverIdentityId: serverId, serverHttpBaseUrl,
  });
  const executor = createActionExecutor({
    ...deps,
    routeHostChildAction: async request => {
      if (request.actionId !== 'action.invoke') return null;
      const invokeInput = request.input as { action: { pluginId: string; localId: string }; input: Record<string, unknown> };
      const host = await createDeploymentTargetRoleAdmissionHost(request.context, {
        resolveRequesterIdentity: async () => ({ serverId, accountId, machineId, installationId }) as never,
        readCurrentMachineId: () => machineId,
        connectedAccountRuntimeRegistry: {} as never,
        accountExecution: {
          credentials: { token, encryption: null },
          serverUrl: serverHttpBaseUrl,
          serverIdentityId: serverId,
          connectedAccountPurposes: daemonPurposes,
          isCurrent: async () => true,
        },
      });
      if (!host) return { ok: false, errorCode: 'deployment_target_role_unavailable', error: 'deployment_target_role_unavailable' };
      const inspectPurpose = resolveRegistryConnectedAccountActionCredentialPurposeAuthorization({
        registry,
        qualifiedActionId: buildQualifiedPluginContributionKey(invokeInput.action),
        fieldPath: 'credentialRef',
        requireSelect: false,
      });
      await admitDeploymentTargetRoleForHost({
        pluginId: invokeInput.action.pluginId,
        localId: invokeInput.action.localId,
        bindings: [{ targetLocalId: target.localId, targetKind: 'cloudflare-pages', role: 'inspect' }],
        executionTarget: 'account',
        input: invokeInput.input,
        context: request.context,
        purposeAuthorization: inspectPurpose,
      }, host);
      expect(await host.readConnectedAccountPurposes?.()).toBe(daemonPurposes);
      const repo = invokeInput.input.repository as { kind: string; deployment: string; repository: string };
      const provider = {
        credentialPrincipal: invokeInput.input.credentialPrincipal,
        providerIdentity: { providerAccountId: 'cf-acc', providerResourceId: 'pages-proj', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { projectName: 'pages-proj' } },
        repositoryAccess: repo.repository === 'octo/installed-repo'
          ? { status: 'ready', repository: repo }
          : { status: 'needsGitAccess', repository: repo, grantUrl: 'https://dash.cloudflare.com/git' },
      };
      return { ok: true, result: provider };
    },
  });

  const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(11));

  const runPatCheck = async (mode: 'plain' | 'e2ee', projectSourceId: 'source-matching' | 'source-mismatched') => {
    const input = {
      serverId, projectSourceId, target, credentialRef, controllerMachineId: machineId,
      fields: { sourceMethod: 'gitIntegration', providerEnvironment: { kind: 'native', selection: { projectName: 'pages-proj' } } },
    };
    const envelope = { v: 1 as const, requestId: `req-${mode}-${projectSourceId}`, target: { kind: 'machine' as const, machineId }, input };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: `pat-auth-${mode}-${projectSourceId}`,
      binding: {
        serverIdentityId: serverId, accountId, principalId, credentialId, grant: API_TOKEN_FULL_GRANT_V1,
        accountEncryptionMode: mode, machineId, installationId, custodianAccountId: accountId,
        actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, requestId: envelope.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        deploymentPreparationAdmission: projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({
          actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1,
          envelope,
        }),
        target: envelope.target,
      },
    });
    return executeExternalAction({
      receivingCustody: testAccountActionCustody,
      actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1,
      envelope,
      executionAuthorization: authorization,
      principal: { accountId, principalId, credentialId, grant: API_TOKEN_FULL_GRANT_V1 } as Parameters<typeof executeExternalAction>[0]['principal'],
      currentMachineId: machineId,
      currentServerId: serverId,
      currentAccountId: accountId,
      currentInstallationId: installationId,
      currentServerHttpBaseUrl: serverHttpBaseUrl,
      externalActionMachineRequestPrivateKey: installationKey.secretKey,
      verifyExecutionAuthorization: async () => true,
      resolveTarget: async ({ target: requestedTarget }) => requestedTarget ?? null,
      executor,
    });
  };

  const matched = await runPatCheck('plain', 'source-matching');
  expect(matched, JSON.stringify(matched)).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: { kind: 'ready' } } } });

  const mismatched = await runPatCheck('plain', 'source-mismatched');
  expect(mismatched, JSON.stringify(mismatched)).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: { kind: 'needsGitAccess' } } } });

  const unprojectedE2ee = await runPatCheck('e2ee', 'source-matching');
  expect(unprojectedE2ee, JSON.stringify(unprojectedE2ee)).toMatchObject({
    kind: 'response',
    response: { execution: { ok: false, errorCode: 'client_required', details: { requiredFact: 'api_token_encryption_access' } } },
  });
});

describe('GitHub native Preview through the SDK and CLI deployment reader', () => {
  it.each(['refused', 'partial'] as const)('preserves the %s Home list outcome after the GitHub read succeeds', async outcome => {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'preview-child',
      serverId: 'deployment-home', projectSourceId: 'preview-source', ...artifact });
    // Only HTTP and Connected Accounts cross system boundaries here. The
    // registered native declaration, SDK Action service, CLI deployment list
    // executor and Artifact header reader all run their real implementations.
    const home = vi.spyOn(axios, 'request').mockResolvedValue(outcome === 'refused'
      ? { status: 403, data: { ok: false, error: 'deployment_access_denied' } }
      : { status: 200, data: { ok: true, items: [environment], nextCursor: null } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      throw new Error(`Unexpected Preview Home read: ${url}`);
    });
    const headers = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(url).toBe('https://deployment-home.test/v1/artifacts/read');
      expect(body).toMatchObject({ projection: 'headers', artifactIds: [artifact.contentArtifactId] });
      return { status: 200, data: { projection: 'headers', items: [{ artifactId: artifact.contentArtifactId,
        ok: true, artifact: { id: artifact.contentArtifactId, ownerAccountId: 'deployment-account', access: 'owner',
          publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
          header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Stale preview name' }),
          headerVersion: artifact.contentHeaderVersion + 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }] } };
    });
    const github = createStubGithubTransport({ binding: { purpose: 'github-api', account: CONFIGURED_ACCOUNT },
      respond: request => request.url.endsWith('/pulls/1284')
        ? { status: 200, body: GITHUB_PULL_REQUEST_RESPONSE } : undefined });
    const materialization = createPluginActionCallerMaterializationFixture(GITHUB_PLUGIN_ID);
    const actions = createPluginInvocationActionsService({ seed: {
      plugin: github.context.plugin, occurrenceId: 'github-preview-occurrence', surface: 'plugin',
      resolveCurrentPluginMaterializationRef: materialization.resolveCurrentPluginMaterializationRef,
      signal: github.context.signal, isOccurrenceCurrent: () => true,
      approvalContext: { surface: 'plugin', authority: 'account_automation', serverId: 'deployment-home',
        runtimeAccountId: 'deployment-account' },
    }, actionExecutor: executor(), invokeContributedAction: async () => {
      throw new Error('A native deployment list must not invoke a contributed Action');
    } });
    const native = GITHUB_NATIVE_READ_ACTIONS[githubNativeReadActionId(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.readPreview)];
    if (!native) throw new Error('Missing registered GitHub native Preview declaration');
    const requestId = 'github-preview-issued-request';
    const context = { ...github.context, requestId, services: { ...github.context.services, actions } };
    const settled = await Promise.resolve(native.run({ ...stateInput(), serverId: 'deployment-home' }, context))
      .then(value => ({ value }), error => ({ error }));
    expect(github.requests.filter(request => request.url.endsWith('/pulls/1284'))).toHaveLength(1);
    expect(home).toHaveBeenCalledTimes(1);
    expect(home.mock.calls[0]?.[0]).toMatchObject({ method: 'GET', url: expect.stringContaining('/environments') });
    if (outcome === 'refused') {
      expect(headers).not.toHaveBeenCalled();
      expect(settled).toEqual({ value: { kind: 'unavailable', failure: {
        class: 'permission', code: 'deployment_access_denied', requestId,
      } } });
    } else {
      expect(headers).toHaveBeenCalledTimes(1);
      expect(settled).toEqual({ value: { kind: 'unavailable', failure: {
        class: 'unknown', code: 'deployment_unavailable', requestId,
      } } });
      expect(JSON.stringify(settled)).not.toContain('Stale preview name');
    }
  });
});

it.each([['plain', 'session'], ['e2ee', 'session'], ['plain', 'daemon'], ['e2ee', 'daemon'],
  ['plain', 'signed-session'], ['e2ee', 'signed-session']] as const)(
  'lists %s Environment names for an agent on %s using headers without body reads', async (mode, host) => {
  const secret = randomBytes(32);
  const dataKey = randomBytes(32);
  const credentials = { token, encryption: mode === 'plain' ? null : {
    type: 'dataKey' as const, publicKey: x25519.getPublicKey(secret), machineKey: secret,
  } };
  const names = ['odeploy-qa-env-1030', 'Deployment content', 'Stale private title'];
  const items = names.map((_, i) => createDeploymentEnvironmentHeaderV1({ id: `env-${i}`,
    serverId: 'deployment-home', projectSourceId: 'source', ...artifact, contentArtifactId: `content-${i}` }));
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, items, nextCursor: null } });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ mode }) };
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 0 } };
    throw new Error(`Unexpected full Artifact or Environment read: ${url}`);
  });
  const headers = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (String(url).endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
    expect(url).toBe('https://deployment-home.test/v1/artifacts/read');
    expect(body).toMatchObject({ projection: 'headers' });
    const ids = (body as { artifactIds: string[] }).artifactIds;
    return { status: 200, data: { projection: 'headers', items: ids.map(id => {
      const header = { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: names[Number(id.split('-')[1])] };
      return { artifactId: id, ok: true, artifact: { id, ownerAccountId: 'deployment-account', access: 'owner',
        publicAudience: 'none', encryptionMode: mode,
        dataEncryptionKey: mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
          : encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey, recipientPublicKey: credentials.encryption!.publicKey, randomBytes })),
        header: mode === 'plain' ? encodePlainArtifactStoredContent(header) : encodeBase64(encryptWithDataKey(header, dataKey)),
        headerVersion: id === 'content-2' ? 2 : 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    }) } };
  });
  const accountDeps = createCliActionDeps({ token, credentials,
    // Session transport is plain; Account Artifact mode is supplied by Home and credentials above.
    sessionId: 'deployment-session', mode: 'plain', ctx: null, serverId: 'deployment-home',
    serverHttpBaseUrl: 'https://deployment-home.test' });
  const actions = host === 'signed-session' ? createCliActionExecutorFromCredentials({ credentials,
    serverId: 'deployment-home', serverIdentityId: 'srv_deployment_home', serverApiUrl: 'https://deployment-home.test',
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}) },
  }) : createActionExecutor(host === 'session' ? accountDeps : { ...accountDeps, ...createRequesterBoundDeploymentActionDeps({
      credentials, serverId: 'deployment-home', serverHttpBaseUrl: 'https://deployment-home.test', machineId: 'reader',
      resolveRequesterIdentity: async () => { throw new Error('A list cannot acquire native deployment identity'); },
      runtime: { async acquire() { throw new Error('A list cannot acquire native runtime'); } },
    }) });
  let authorization: Awaited<ReturnType<typeof projectRequesterAccountActionAuthorization>> = null;
  if (host === 'signed-session') {
    // Home mint and HTTP are external boundaries. The Session custody projector,
    // credentialed factory, signed requests and Artifact header codec remain real.
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'session-list-home-proof', binding: {
      accountId: 'deployment-account', custodianAccountId: 'deployment-account', authentication: { kind: 'account', tokenEpoch: 7 },
      accountEncryptionMode: mode, serverIdentityId: 'srv_deployment_home', machineId: 'reader', installationId: 'installed-reader',
      actionId: 'deployments.environments.list', requestId: 'session-list', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'reader' },
      sessionActionSource: { machineId: 'reader', installationId: 'installed-reader' },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'deployment-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'session-list' },
    } });
    const signed = await projectExternalActionRequesterHttpAuthorization({ authorization: root,
      serverId: 'deployment-home', serverIdentityId: 'srv_deployment_home', serverHttpBaseUrl: 'https://deployment-home.test',
      target: root.binding.target, installationId: 'installed-reader', privateKey: installationKeyPairFixture().secretKey, isCurrent: async () => true });
    if (!signed) throw new Error('Missing signed Session HTTP projection');
    authorization = await projectRequesterAccountActionAuthorization({ authorization: signed,
      serverIdentityId: 'srv_deployment_home', bootstrap: { credentials, serverHttpBaseUrl: 'https://deployment-home.test',
        attribution: { serverId: 'deployment-home', accountId: 'deployment-account', machineId: 'reader', installationId: 'installed-reader' },
        getBoundSessionId: () => 'deployment-session', isCurrent: async () => true } });
    if (!authorization) throw new Error('Missing admitted Session Account projection');
  }
  const result = await actions.execute('deployments.environments.list', {
    serverId: authorization ? 'srv_deployment_home' : 'deployment-home', projectSourceId: 'source' },
    { surface: 'mcp', authority: 'account_automation', serverId: 'deployment-home',
      ...(authorization ? { serverIdentityId: 'srv_deployment_home', externalActionExecutionAuthorization: authorization } : {}) });
  expect(result).toMatchObject({ ok: true, result: { ok: true, coverage: 'partial', items: [
    { id: items[0]!.id, name: names[0] }, { id: items[1]!.id, name: names[1] }, { id: items[2]!.id },
  ] } });
  expect(JSON.stringify(result)).not.toContain('Stale private title');
  expect(headers.mock.calls.filter(([url]) => String(url).endsWith('/v1/artifacts/read'))
    .flatMap(([, body]) => (body as { artifactIds: string[] }).artifactIds).sort())
    .toEqual(['content-0', 'content-1', 'content-2']);
  if (authorization) {
    for (const [, , config] of headers.mock.calls.filter(([url]) => String(url).endsWith('/v1/artifacts/read'))) {
      expect(config?.headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token });
      expect(config?.headers).not.toHaveProperty('Authorization');
    }
  }
});

describe('Deployment Actions through the default CLI Account front door', () => {
  it('opens the exact retained receipt only when investigation is requested', async () => {
    const receipt = createDeploymentReceiptDetailV1();
    const deployment = { ...receipt.deployment, ...artifact };
    const environment = createDeploymentEnvironmentHeaderV1({ id: deployment.environmentId, serverId: 'deployment-home' });
    const receiptPath = `/v1/deployments/receipts/${deployment.id}`;
    const reads = vi.spyOn(axios, 'request').mockImplementation(async config => {
      const url = new URL(config.url!);
      if (url.pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      if (url.pathname === `/v1/deployments/environments/${environment.id}`) {
        return { status: 200, data: { ok: true, environment, targetLinks: [] } };
      }
      expect(url.pathname).toBe(receiptPath);
      return { status: 200, data: { ok: true, deployment } };
    });
    const artifactReads = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      expect(url).toBe(`https://deployment-home.test/v1/artifacts/${artifact.contentArtifactId}`);
      return { status: 200, data: { id: artifact.contentArtifactId, ownerAccountId: 'deployment-account', access: 'owner',
        publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(createDeploymentReceiptArtifactHeaderV1('Receipt', receipt.content)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(receipt.content) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const actions = executor();
    const input = { serverId: 'deployment-home', environmentId: deployment.environmentId, deploymentId: deployment.id };
    const context = { surface: 'cli', authority: 'present_user', serverId: input.serverId, actionCaller: { kind: 'host' } } as const;
    expect(await actions.execute('deployments.receipts.get', input, context))
      .toEqual({ ok: true, result: { ok: true, deployment } });
    expect(artifactReads.mock.calls.filter(([url]) => url.includes('/v1/artifacts/'))).toHaveLength(0);

    const source = receipt.content.sourceIntent;
    if (source.kind !== 'repository') throw new Error('Expected repository receipt fixture');
    expect(await actions.execute('deployments.receipts.get', { ...input, projection: 'investigation' }, context))
      .toMatchObject({ ok: true, result: { ok: true, deployment, investigation: {
        source: { kind: 'repository', projectSourceId: source.projectSourceId, sourceRevision: source.sourceRevision, sha: source.sha },
      } } });
    expect(artifactReads.mock.calls.filter(([url]) => url.includes('/v1/artifacts/'))).toHaveLength(1);
    const receiptRequests = reads.mock.calls.map(([config]) => new URL(config.url!)).filter(url => url.pathname === receiptPath);
    expect(receiptRequests.length).toBeGreaterThan(0);
    expect(receiptRequests.every(url => !url.searchParams.has('projection'))).toBe(true);
  });

  it('prepares combined setup from fresh host facts with zero fleet metadata openings', async () => {
    const secret = new Uint8Array(32).fill(7);
    const codec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionVariant: 'legacy', encryptionKey: secret });
    const metadata = codec.encodeStored(MachinePublishedMetadataV1Schema.parse({ host: 'worker', platform: 'linux',
      happyCliVersion: 'test', homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier' }));
    const access = { custodian: { accountId: 'deployment-account', displayName: 'Owner' }, role: 'manage',
      resourceMode: 'e2ee', accessState: 'ready' };
    let selected = { id: 'parent-host', kind: 'persistent', active: true, activeAt: Date.now(),
      revokedAt: null as number | null, replacedByMachineId: null, storageMode: 'e2ee', metadata, access };
    const fleet = Array.from({ length: 128 }, (_, index) => ({ ...selected, id: `other-${index}` }));
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(config?.headers).toMatchObject({ Accept: 'application/json;happier-machine-projection=host-facts' });
      return { status: 200, data: String(url).endsWith('/v1/machines/parent-host')
        ? { machine: selected } : [selected, ...fleet] };
    });
    const opens = vi.spyOn(tweetnacl.secretbox, 'open');
    const deps = createCliActionDeps({ token, credentials: { token, encryption: { type: 'legacy', secret } },
      sessionId: 'deployment-session', mode: 'plain', ctx: null,
      serverId: 'deployment-home', serverHttpBaseUrl: 'https://deployment-home.test' });
    const input = { homeId: 'deployment-home', machineId: 'parent-host', targets: [{ homeId: 'deployment-home',
      machineId: 'target', desiredRevision: 0, sources: [], exclusions: [], recipePlans: [] }] };
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'deployment-home',
      runtimeAccountId: 'deployment-account', actionCaller: { kind: 'host' as const } };
    expect(await deps.prepareMachineSetupApply!({ input, context })).toMatchObject({ input,
      preview: { host: { machineId: 'parent-host', machines: expect.arrayContaining([{ machineId: 'parent-host', online: true }]) } } });
    expect(opens).not.toHaveBeenCalled();
    selected = { ...selected, access: { ...access, accessState: 'key_pending' } };
    expect(await deps.prepareMachineSetupApply!({ input, context })).toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
    selected = { ...selected, access, revokedAt: 5 };
    expect(await deps.prepareMachineSetupApply!({ input, context })).toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
    // A fresh last-seen still belongs to the canonical presence grace even when active is false.
    selected = { ...selected, access, revokedAt: null, active: false, activeAt: Date.now() };
    expect(await deps.prepareMachineSetupApply!({ input, context })).toMatchObject({ input,
      preview: { host: { machineId: 'parent-host', machines: expect.arrayContaining([{ machineId: 'parent-host', online: true }]) } } });
    selected = { ...selected, activeAt: 0 };
    expect(await deps.prepareMachineSetupApply!({ input, context })).toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
    expect(opens).not.toHaveBeenCalled();
  });
  it('keeps the original draft on its offline controller while another Machine is online', async () => {
    const accountToken = `header.${Buffer.from(JSON.stringify({ sub: 'deployment-account', tokenEpoch: 7,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'staging', serverId: 'deployment-home', controllerMachineId: 'selected-controller' });
    const machine = { id: 'selected-controller', kind: 'persistent', active: false, installationId: 'selected-installation',
      revokedAt: null, replacedByMachineId: null, storageMode: 'plain',
      installationMlDsa65PublicKey: Buffer.from(installationKeyPairFixture(new Uint8Array(32).fill(19)).publicKey).toString('base64url'),
      access: { custodian: { accountId: 'deployment-account', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
    const input = { serverId: 'deployment-home', environmentId: 'staging', expectedRevision: 1, requestKey: 'retained-draft',
      targetLinkId: 'target-link', expectedTargetLinkRevision: 1, ...artifact };
    const original = structuredClone(input);
    vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, environment, targetLinks: [] } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (String(url).endsWith('/v1/machines')) return { status: 200, data: [machine, { ...machine, id: 'online-invoker', active: true }] };
      if (String(url).endsWith('/v1/machines/selected-controller')) return { status: 200, data: { machine } };
      throw new Error(`Unexpected controller read: ${String(url)}`);
    });
    const relayedTargets: unknown[] = [];
    const sends = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      relayedTargets.push(request.envelope.target);
      expect(request.envelope).toMatchObject({ input: original });
      if (String(url).endsWith('/execution-authorization')) return { status: 200,
        data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof',
            installationRecipient: installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(19)), machine.installationId), binding: {
          accountId: 'deployment-account', authentication: { kind: 'account', tokenEpoch: 7 }, accountEncryptionMode: 'plain',
          serverIdentityId: 'srv_deployment_home', custodianAccountId: 'deployment-account', machineId: machine.id,
          installationId: machine.installationId, actionId: 'deployments.deploy', requestId: 'controller-request', target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
          deploymentCandidatePublication: createDeploymentCandidatePublicationV1({ accountId: 'deployment-account',
            serverIdentityId: 'srv_deployment_home', actionId: 'deployments.deploy', requestId: 'controller-request',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope), environmentId: environment.id,
            source: { id: environment.projectSourceId, revision: 1 } }),
        } }) };
      expect(url).toBe('https://deployment-home.test/v1/actions/deployments.deploy');
      return { status: 200, data: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
        actionId: new URL(String(url)).pathname.slice('/v1/actions/'.length), requestId: request.envelope.requestId,
        // Home knows the receiver is offline; the deployment placement owner
        // knows why this exact Machine was selected.
        execution: { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' },
      }) };
    });
    // Provider HTTP is a genuine external boundary; Home retains the draft and
    // refuses offline delivery before any Account plugin can send to a provider.
    const provider = vi.spyOn(globalThis, 'fetch');
    const deps = createCliActionDeps({ token: accountToken, credentials: { token: accountToken, encryption: null },
      sessionId: 'deployment-session', mode: 'plain', ctx: null, serverId: 'deployment-home',
      serverIdentityId: 'srv_deployment_home', serverHttpBaseUrl: 'https://deployment-home.test' });
    expect(await deps.deploymentAction!('deployments.deploy', input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, actionRequestId: 'controller-request', runtimeAccountId: 'deployment-account' }))
      .toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
    expect(sends).toHaveBeenCalledTimes(2);
    expect(relayedTargets).toEqual(Array.from({ length: 2 }, () => ({ kind: 'machine', machineId: 'selected-controller' })));
    expect(provider).not.toHaveBeenCalled();
    expect(input).toEqual(original);
  });

  it.each([
    ...(['deployments.deploy', 'deployments.rollback', 'deployments.promote', 'deployments.teardown',
      'deployments.targets.link', 'deployments.bindings.set', 'deployments.health.read', 'deployments.drift.read', 'deployments.logs.read'] as const)
      .map(actionId => ({ actionId, preparedLink: false })),
    { actionId: 'deployments.targets.link' as const, preparedLink: true },
  ])(
    'relays $actionId (prepared Artifact: $preparedLink) unchanged to its exact Machine with Home admission and no originating storage mutation', async ({ actionId, preparedLink }) => {
      const isRead = actionId.endsWith('.read');
      const accountToken = `header.${Buffer.from(JSON.stringify({ sub: 'deployment-account', tokenEpoch: 7,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
      const controller = { id: isRead ? actionId === 'deployments.logs.read' ? 'selected-builder' : 'selected-runtime' : 'current-controller', kind: 'persistent', active: true,
        installationId: 'current-installation', revokedAt: null, replacedByMachineId: null, storageMode: 'plain',
        installationMlDsa65PublicKey: Buffer.from(installationKeyPairFixture(new Uint8Array(32).fill(19)).publicKey).toString('base64url'),
        access: { custodian: { accountId: 'deployment-account', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
      const environment = createDeploymentEnvironmentHeaderV1({ id: 'staging', serverId: 'deployment-home',
        controllerMachineId: isRead ? 'environment-controller' : controller.id, buildMachineId: 'selected-builder' });
      const service = { kind: 'deployment' as const, machineId: controller.id, environmentId: 'staging',
        environmentInstanceId: 'deployment-instance', composeService: 'app', serviceId: 'deployment-instance/app' };
      const input = actionId === 'deployments.targets.link' ? preparedLink ? {
        serverId: 'deployment-home', environmentId: 'staging', expectedRevision: 1,
        requestKey: 'prepared-link', role: 'runtime' as const, targetId: 'own-server',
        machines: [{ machineId: 'runtime', installationId: 'installed-runtime' }], ...artifact,
      } : { serverId: 'deployment-home', environmentId: 'staging',
        expectedRevision: 1, requestKey: 'original-intent', role: 'runtime' as const, targetId: 'platform', targetKind: 'platform',
        source: { kind: 'plugin' as const, contribution: { pluginId: 'example.deploy', localId: 'platform' } }, machines: [],
        provider: { credentialPrincipal: { kind: 'account' as const, accountId: 'deployment-account',
          purpose: { consumer: { pluginId: 'example.deploy', localId: 'platform' }, purpose: 'manage' },
          target: { kind: 'account' as const, account: { service: { pluginId: 'example.deploy', localId: 'service' }, accountId: 'credential' } } },
          providerIdentity: { providerAccountId: 'native-account', providerResourceId: 'native-resource', providerEnvironment: 'production' },
          providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' } } } }
        : actionId === 'deployments.bindings.set' ? { serverId: 'deployment-home', environmentId: 'staging',
          expectedRevision: 1, set: [{ purpose: 'dataRole' as const, service: 'database', role: 'readOnlyPassword' as const,
            source: { kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('read-role'), resourceRevision: 1 } }], remove: [] }
        : isRead ? { serverId: 'deployment-home', environmentId: 'staging', deploymentId: 'selected-receipt',
        targetLinkId: 'target-link', machineId: controller.id, installationId: controller.installationId,
        ...(actionId === 'deployments.logs.read' ? { kind: 'build' as const } : { service }),
        ...(actionId === 'deployments.drift.read' ? { expectedRevision: 3 } : {}) }
        : { serverId: 'deployment-home', environmentId: 'staging', expectedRevision: 1,
        requestKey: 'original-intent', targetLinkId: 'target-link', expectedTargetLinkRevision: 1, ...artifact,
        ...(actionId === 'deployments.rollback' ? { deploymentId: 'previous' } : {}),
        ...(actionId === 'deployments.promote' ? { sourceEnvironmentId: 'production', sourceDeploymentId: 'source-release',
          artifact: 'image' as const, destinationContent: artifact } : {}),
        ...(actionId === 'deployments.teardown' ? { reason: 'manual' as const } : {}) };
      const result = actionId === 'deployments.targets.link' ? { ok: true, environmentId: 'staging', revision: 2,
        targetLinkId: 'linked-target', targetLinkRevision: 1 }
        : actionId === 'deployments.bindings.set' ? { ok: true, environmentId: 'staging', revision: 2 }
        : isRead ? { ok: false, error: 'deployment_unavailable' }
        : { ok: true, environmentId: 'staging', revision: 2, deploymentId: 'accepted-receipt', deploymentRevision: 1, state: 'succeeded' };
      // Only Home HTTP is substituted: factory admission, routing, envelope digest,
      // requester-context sealing and response validation remain real.
      const storage = vi.spyOn(axios, 'request').mockImplementation(async config => {
        expect(config.method).toBe('GET'); // An originating client must not reserve a receipt.
        expect(config.url).toBe('https://deployment-home.test/v1/deployments/environments/staging?serverId=deployment-home');
        return { status: 200, data: { ok: true, environment, targetLinks: [] } };
      });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url === 'https://deployment-home.test/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (url === 'https://deployment-home.test/v1/machines') return { status: 200, data: [controller] };
        if (url === `https://deployment-home.test/v1/machines/${controller.id}`) return { status: 200, data: { machine: controller } };
        throw new Error(`Unexpected Home read: ${url}`);
      });
      const events: string[] = [];
      const boundaryErrors: unknown[] = [];
      const transport = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        try {
        const prepared = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        expect(prepared.envelope).toEqual({ v: 1, requestId: 'relay-request', target: { kind: 'machine', machineId: controller.id }, input });
        if (String(url).endsWith('/execution-authorization')) {
          events.push('authorize');
          return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof',
            installationRecipient: installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(19)), controller.installationId), binding: {
            accountId: 'deployment-account', authentication: { kind: 'account', tokenEpoch: 7 }, accountEncryptionMode: 'plain',
            serverIdentityId: 'srv_deployment_home', custodianAccountId: 'deployment-account', machineId: controller.id,
            installationId: controller.installationId, actionId, requestId: 'relay-request', target: prepared.envelope.target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(prepared.envelope),
            ...(isRead ? { deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input) } : {}),
            ...(isDeploymentChildRootActionIdV1(actionId) ? { deploymentChildRoot: true } : {}),
            ...(isDeploymentPromoteActionIdV1(actionId) ? {
              environmentId: environment.id,
              deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, input),
            } : {}),
            ...(actionId === 'deployments.teardown' || actionId === 'deployments.bindings.set' ? { environmentId: environment.id } : isRead || actionId === 'deployments.targets.link' ? {}
              : { deploymentCandidatePublication: createDeploymentCandidatePublicationV1({ accountId: 'deployment-account',
                serverIdentityId: 'srv_deployment_home', actionId, requestId: 'relay-request',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(prepared.envelope), environmentId: environment.id,
                source: { id: environment.projectSourceId, revision: 1 } }) }),
          } }) };
        }
        expect(url).toBe(`https://deployment-home.test/v1/actions/${actionId}`);
        expect(prepared.executionAuthorization?.binding).toMatchObject({ actionId, machineId: controller.id, installationId: controller.installationId });
        expect(prepared.executionAuthorization?.requesterAccountContext).toBeDefined();
        if (isDeploymentPromoteActionIdV1(actionId)) {
          expect(prepared.executionAuthorization?.binding).toMatchObject({
            deploymentChildRoot: true,
            environmentId: environment.id,
            deploymentCandidatePublication: { environmentId: environment.id },
          });
        }
        events.push('dispatch');
        return { status: 200, data: { v: 1, actionId, requestId: 'relay-request', execution: { ok: true, result } } };
        } catch (error) { boundaryErrors.push(error); throw error; }
      });
      const deps = createCliActionDeps({ token: accountToken, credentials: { token: accountToken, encryption: null },
        sessionId: 'deployment-session', mode: 'plain', ctx: null, serverId: 'deployment-home',
        serverIdentityId: 'srv_deployment_home', serverHttpBaseUrl: 'https://deployment-home.test' });
      const actual = await deps.deploymentAction!(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, actionRequestId: 'relay-request', runtimeAccountId: 'deployment-account' });
      expect(boundaryErrors).toEqual([]);
      expect(actual).toEqual(result);
      expect(events).toEqual(['authorize', 'dispatch']);
      expect(storage).toHaveBeenCalledTimes(1);
      expect(transport).toHaveBeenCalledTimes(2);
    });

  it('creates and pages keyless metadata using the declared storage routes and preserves a non-retryable conflict', async () => {
    // HTTP is the boundary; the registered Action, Home admission and transport binding remain real.
    const detail = createDeploymentEnvironmentDetailV1();
    const document = JSON.stringify({ services: { app: { image: 'example/app:1' } } });
    const content = { ...detail.content, definition: { kind: 'stored', contentRevision: 1, document,
      composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['app'] } };
    const artifactReads = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      expect(url).toBe(`https://deployment-home.test/v1/artifacts/${artifact.contentArtifactId}`);
      return { status: 200, data: { id: artifact.contentArtifactId, ownerAccountId: 'deployment-account', access: 'owner',
        publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Stored' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }), headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    const storageResponses = [
      { status: 201, data: { ok: true, environmentId: 'staging', revision: 1 } },
      { status: 200, data: { ok: true, items: [], nextCursor: null } },
      { status: 409, data: { ok: false, error: 'deployment_conflict' } },
    ];
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (new URL(config.url!).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      const response = storageResponses.shift();
      if (!response) throw new Error(`Unexpected storage HTTP request: ${config.method} ${config.url}`);
      return response;
    });
    const actions = executor();
    const input = { serverId: 'deployment-home', projectSourceId: 'source', requestKey: 'create-staging',
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'guest', ...artifact };
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'deployment-home' };
    expect(await actions.execute('deployments.environments.create', input, context))
      .toEqual({ ok: true, result: { ok: true, environmentId: 'staging', revision: 1 } });
    expect(await actions.execute('deployments.environments.list', { serverId: 'deployment-home', projectSourceId: 'source', limit: 7 }, context))
      .toEqual({ ok: true, result: { ok: true, items: [], nextCursor: null } });
    expect(await actions.execute('deployments.environments.create', { ...input, requestKey: 'conflict' }, context))
      .toMatchObject({ ok: false, errorCode: 'deployment_conflict', details: { ok: false, error: 'deployment_conflict' } });
    const storageRequests = request.mock.calls.filter(([config]) => new URL(config.url!).pathname !== AUTOMATION_ACTION_INDEX_HTTP_PATH_V1);
    expect(storageRequests.map(([config]) => [config.method, config.url])).toEqual([
      ['POST', 'https://deployment-home.test/v1/deployments/environments'],
      ['GET', 'https://deployment-home.test/v1/deployments/environments?serverId=deployment-home&projectSourceId=source&limit=7'],
      ['POST', 'https://deployment-home.test/v1/deployments/environments'],
    ]);
    expect(storageRequests[0]?.[0]).toMatchObject({ data: input, headers: { Authorization: `Bearer ${token}` } });
    expect(artifactReads.mock.calls.filter(([url]) => url.endsWith(`/v1/artifacts/${artifact.contentArtifactId}`))).toHaveLength(2);
    request.mockClear();
    expect(await actions.execute('deployments.environments.list', { serverId: 'other-home', projectSourceId: 'source' }, context))
      .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    expect(request).not.toHaveBeenCalled();
  });

  it('relays deployments.environments.telemetry.set to the Environment controller through dispatchOriginalDeploymentRoot by default', async () => {
    const accountToken = `header.${Buffer.from(JSON.stringify({ sub: 'deployment-account', tokenEpoch: 7,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const controllerKey = installationKeyPairFixture(new Uint8Array(32).fill(41)).publicKey;
    const controller = {
      id: 'telemetry-controller',
      kind: 'persistent',
      active: true,
      installationId: 'telemetry-installation',
      installationMlDsa65PublicKey: Buffer.from(controllerKey).toString('base64url'),
      revokedAt: null,
      replacedByMachineId: null,
      storageMode: 'plain',
      access: { custodian: { accountId: 'deployment-account', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    };
    const environment = createDeploymentEnvironmentHeaderV1({
      id: 'staging',
      serverId: 'deployment-home',
      controllerMachineId: controller.id,
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (url.endsWith(`/v1/machines/${controller.id}`)) return { status: 200, data: { machine: controller } };
      if (url.endsWith('/v1/machines')) return { status: 200, data: [controller] };
      throw new Error(`Unexpected GET ${url}`);
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (new URL(config.url!).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      if (config.method === 'GET' && new URL(config.url!).pathname === `/v1/deployments/environments/${environment.id}`) {
        return { status: 200, data: { ok: true, environment, targetLinks: [] } };
      }
      throw new Error(`Unexpected request ${config.method} ${config.url}`);
    });
    const deliveries: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(url).pathname;
      const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const requestId = carrier.envelope.requestId!;
      if (path === '/v1/actions/deployments.environments.telemetry.set/execution-authorization') {
        const deploymentNativeAdmission = projectDeploymentNativeAdmissionV1('deployments.environments.telemetry.set', 'input' in carrier.envelope ? carrier.envelope.input : undefined);
        return {
          status: 200,
          data: ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'telemetry-home-proof',
            installationRecipient: installationRecipientAnswerFixture({ publicKey: controllerKey }, controller.installationId),
            binding: {
              accountId: 'deployment-account',
              authentication: { kind: 'account', tokenEpoch: 7 },
              accountEncryptionMode: 'plain',
              serverIdentityId: 'srv_deployment_home',
              custodianAccountId: 'deployment-account',
              machineId: controller.id,
              installationId: controller.installationId,
              actionId: 'deployments.environments.telemetry.set',
              requestId,
              environmentId: environment.id,
              deploymentNativeAdmission,
              target: carrier.envelope.target,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(carrier.envelope),
            },
          }),
        };
      }
      if (path === '/v1/actions/deployments.environments.telemetry.set') {
        deliveries.push(carrier);
        return {
          status: 200,
          data: {
            v: 1,
            actionId: 'deployments.environments.telemetry.set',
            requestId,
            execution: {
              ok: true,
              result: { ok: true, environmentId: environment.id, revision: 2, state: 'redeploy_required' },
            },
          },
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    });

    const actions = createActionExecutor(createCliActionDeps({
      token: accountToken,
      credentials: { token: accountToken, encryption: null },
      sessionId: 'deployment-session',
      mode: 'plain',
      ctx: null,
      serverId: 'deployment-home',
      serverIdentityId: 'srv_deployment_home',
      serverHttpBaseUrl: 'https://deployment-home.test',
    }));
    const result = await actions.execute(
      'deployments.environments.telemetry.set',
      { serverId: 'deployment-home', environmentId: environment.id, expectedRevision: 1, collector: { machineId: controller.id } },
      { surface: 'cli', authority: 'present_user', serverId: 'deployment-home', runtimeAccountId: 'deployment-account', actionRequestId: 'telemetry-req-1', bypassApprovals: true },
    );
    expect(result).toEqual({
      ok: true,
      result: { ok: true, environmentId: environment.id, revision: 2, state: 'redeploy_required' },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.machineId).toBe(controller.id);
    expect(deliveries[0]!.envelope.target).toEqual({ kind: 'machine', machineId: controller.id });
  });
});
