import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import fastify from 'fastify';
import { afterAll, afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { ApprovalRequestV2Schema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, FeaturesResponseSchema, ResolvedRoleV1Schema } from '@happier-dev/protocol';
import { buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveWorkflowSessionInputAskRequestIdV1, deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildApprovalExecutionOriginV1, createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1,
  ExternalActionExecutionAuthorizationV1Schema, ExternalActionExecutionAuthorizationVerifyResponseV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import type { AgentState } from '@/api/types';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { registerMachineRpcHandlers } from '@/api/machine/rpcHandlers';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import * as machineRpcTransport from '@/session/transport/rpc/machineRpc';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { configuration } from '@/configuration';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createDaemonShutdownCancellationDomains } from '@/daemon/startup/shutdownCancellationDomains';
import { acquireWorkflowRequesterCredentials, retainWorkflowRequesterCredentials, retireWorkflowRequesterCredentials } from '@/daemon/workflows/requesterCustody';
import { requesterSessionCredentialPath, type AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { prepareProviderConnectionsCatalogForCli } from '@/providers/settings/hydrate';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { ExternalActionIngressOwner } from '@/rpc/handlers/externalAction';
import { createMachineAccessReadFixture } from '@/daemon/workflows/machineAccessRead.testkit';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { registerAccountHomeHttp, registerAccountArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { writeDaemonState, type StoredCredentials } from '@/persistence';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@/daemon/workflows/workflowRunStorageClient';
import { createEncryptedWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from '@/daemon/workflows/workflowRunStorage.testkit';
import { createWorkflowActionContextResolver } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import * as deploymentActionDeps from '@/deployments/createDaemonDeploymentActionDeps';
import * as runtimeLease from '@/plugins/runtime/reload/runtimeLease';
import { createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDaemonExternalActionContributedApprovalReplay, createDaemonExternalActionContributedDefinitionLister } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';
import { createDaemonExternalActionExecution, createRequesterAccountOperationContext } from './execution';
import { holdWorkflowStepInteraction } from '@/daemon/workflows/heldStepInteraction';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from './daemonExternalActionTargetResolver';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async importOriginal => createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>()));
type NativeRunOptions = Readonly<{ reviewVerification?: unknown;
  readApprovalProfileSelection?: () => Readonly<{ approvalProfileId: string | null; approvalProfileTeamOrGroupDerived: boolean }>;
  projectLaunchContext?: Readonly<{ requester?: Readonly<{ bootstrap: AdmittedRequesterSessionBootstrap }> }> }>;
const nativeRun = await vi.hoisted(async () => ({ work: undefined as ((options: NativeRunOptions) => Promise<void>) | undefined,
  started: [] as NativeRunOptions[], waitForTurn: undefined as (() => Promise<void>) | undefined }));
// The vendor process is the boundary. The installed Machine receiver still admits the nested Run.
vi.mock('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: (options: NativeRunOptions) => {
    const work = nativeRun.work;
    nativeRun.started.push(options);
    return createTestExecutionRunHostRuntime({
      ...(work ? { onSendPrompt: () => work(options) } : {}),
      onWaitForTurnCompletion: nativeRun.waitForTurn,
    });
  },
}));

let runtimeFixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  runtimeFixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.scm.backend.git'] } });
});
afterAll(async () => { await runtimeFixture?.dispose(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function unmounted<T>(name: string): T {
  const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
  return new Proxy(unavailable, { get: unavailable }) as T;
}

const tokenFor = (accountId: string, signature: string) =>
  `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.${signature}`;

/** The key an encrypted Account's Run is stored with, prepared and sealed to its owner as at admission. */
async function prepareEncryptedRunKeys({ accountId, runId, secret }: Readonly<{ accountId: string; runId: string; secret: Uint8Array }>) {
  const contentRoot = deriveAccountContentRootV2(secret);
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret, contentRoot } });
  const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint);
  const witness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint };
  const census = await createEncryptedWorkflowRunKeyCensusFixture({ accountId, runId, witness, recoverySecret: secret, randomBytes });
  const prepared = await prepareWorkflowRunDataKeyV1({ accountId, encryption: { kind: 'available', witness, material }, census, randomBytes });
  const sealed = prepared.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
  const settingsContent = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', material: { type: 'legacy', secret },
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), payload: {}, randomBytes }) };
  return { contentKeyFingerprint, settingsContent, seal: { ...prepared.runCrypto, randomBytes }, census: { ...census, dataEncryptionKey: sealed, callerDataEncryptionKey: sealed } };
}

const custodyCases = [
  { custody: 'this Run', signedStart: false },
  { custody: 'this Run', signedStart: true },
  { custody: 'another person', signedStart: false },
  { custody: 'another person', signedStart: true },
  { custody: 'another Run', signedStart: false },
  { custody: 'another Run', signedStart: true },
  { custody: 'a Run owned by another Account', signedStart: false },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', nativeInput: true },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'different', nativeInput: true },
  { custody: 'another person', signedStart: true, normalizedAsk: 'recorded', nativeInput: true },
  // A step's message into a Session that existed before: the yes only releases the step, which sends it itself.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', nativeInput: 'session' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'different', nativeInput: 'session' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', nativeInput: 'session' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'different', nativeInput: 'session' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'different' },
  // A step's own request to Home after the yes: Home admits it only for the Run it names.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive' },
  // Someone signed in to the App proved their encrypted Account when the Run was accepted; only that Run's own Ask relies on it.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive', appSignIn: 'encrypted Account' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'different', approvedAction: 'session.unarchive', appSignIn: 'encrypted Account' },
  { custody: 'another person', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive', appSignIn: 'encrypted Account' },
  { custody: 'another Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive', appSignIn: 'encrypted Account' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive', appSignIn: 'encrypted Account, Run ended' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive', appSignIn: 'encrypted Account, no Workflow' },
  // A step that runs a plugin's Action keeps its own kind of Ask and settles at its own owner.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'action.invoke' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'action.invoke', appSignIn: 'encrypted Account' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'different', approvedAction: 'action.invoke', appSignIn: 'encrypted Account' },
  // A deploy step signs its own request. The yes releases it, whoever started the Run, and only for that Run's own person.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.deploy', startedBy: 'person' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.deploy', startedBy: 'agent' },
  { custody: 'another person', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.deploy', startedBy: 'agent' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.deploy', appSignIn: 'encrypted Account' },
  // This computer's own Account never stores another Account's Ask, so no yes to it can be replayed here.
  { custody: 'a Run owned by another Account', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.deploy' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.bindings.set' },
  { custody: 'another person', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.bindings.set' },
  // Neither a stopping daemon nor an unreachable Home uses up the person's yes.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.deploy', interrupted: 'daemon stops' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'deployments.deploy', interrupted: 'Home is away' },
  // The step holds other input and no receipt, so nobody is admitted for this Ask.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'missing', approvedAction: 'action.invoke', appSignIn: 'encrypted Account' },
  { custody: 'another person', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'action.invoke', appSignIn: 'encrypted Account' },
  { custody: 'another Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'action.invoke', appSignIn: 'encrypted Account' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'action.invoke', appSignIn: 'encrypted Account, Run ended' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'action.invoke', appSignIn: 'encrypted Account, no Workflow' },
  // An API key on an encrypted Account proves its content key when the Run is accepted; an approved step isn't asked again.
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive', apiKey: 'Run active' },
  { custody: 'this Run', signedStart: true, normalizedAsk: 'recorded', approvedAction: 'session.unarchive', apiKey: 'Run ended' },
  { custody: 'a Run owned by another Account', signedStart: true, normalizedAsk: 'recorded' },
  // An unsigned Start leaves the Ask without a signed root or input signature, so the
  // step's recorded receipt is the only link from that Ask to its Run.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', backgroundStep: true },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'different' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'missing' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded by another step' },
  { custody: 'another Run', signedStart: false, normalizedAsk: 'recorded' },
  { custody: 'a Run owned by another Account', signedStart: false, normalizedAsk: 'recorded' },
  // An approved Review starts its native Run inside the same step. That nested Start has no Ask or
  // receipt of its own, so it spends the step's admitted custody at the installed Machine receiver.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1 },
  // The Role was deleted after acceptance: only the accepted snapshot still defines it.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', frozenRole: true },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, frozenRole: true },
  // A profile inherited from a Team may only tighten the person's own rules, so the Run must record where it came from.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, profileFrom: 'Team' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, profileFrom: 'step' },
  // The same inheritance on a plain background Start that nobody had to approve.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', ask: false },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', ask: false, profileFrom: 'Team' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', ask: false, profileFrom: 'step' },
  // A profile that was deleted since protects nothing, so nothing starts.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', ask: false, profileFrom: 'deleted' },
  // A verification step keeps its link to the Review it verifies.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, verifies: true },
  // The Run outlives its approval and reads its Provider connection afterwards. However it ends, nothing is kept.
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, runEnds: 'completed' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, runEnds: 'failed' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, runEnds: 'stopped' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, runEnds: 'daemon shutdown' },
  { custody: 'this Run', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1, runEnds: 'refused' },
  { custody: 'another person', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1 },
  { custody: 'a Run owned by another Account', signedStart: false, normalizedAsk: 'recorded', approvedAction: REVIEW_START_ACTION_ID_V1 },
] as const;

it.each(custodyCases)(
  'replays approved native Workflow Run work with the Run requester custody, never the installed credential ($custody, signed Start: $signedStart, normalized Ask: $normalizedAsk, approved: $approvedAction, started by: $startedBy, frozen Role: $frozenRole, Run ends: $runEnds, profile from: $profileFrom, Ask: $ask, verifies: $verifies, native input: $nativeInput, API key: $apiKey, App sign-in: $appSignIn, interrupted: $interrupted, background step: $backgroundStep)',
  async (scenario) => {
    const { custody, signedStart } = scenario;
    const backgroundStep = 'backgroundStep' in scenario;
    const normalizedAsk = 'normalizedAsk' in scenario ? scenario.normalizedAsk : undefined;
    const nativeInput = 'nativeInput' in scenario;
    const sessionInput = nativeInput && scenario.nativeInput === 'session';
    const approvedActionId = sessionInput ? SESSION_MESSAGE_SEND_ACTION_ID_V1 : nativeInput ? EXECUTION_RUN_SEND_ACTION_ID_V1
      : 'approvedAction' in scenario ? scenario.approvedAction : EXECUTION_RUN_START_ACTION_ID_V1;
    const nestedReview = approvedActionId === REVIEW_START_ACTION_ID_V1;
    const homeAction = approvedActionId === 'session.unarchive';
    const pluginAction = approvedActionId === 'action.invoke';
    const deployAction = approvedActionId === 'deployments.deploy' || approvedActionId === 'deployments.bindings.set';
    const interrupted = 'interrupted' in scenario ? scenario.interrupted : undefined;
    const otherAccountStep = deployAction && custody === 'a Run owned by another Account';
    const startedByAgent = 'startedBy' in scenario && scenario.startedBy === 'agent';
    const apiKey = 'apiKey' in scenario ? scenario.apiKey : undefined;
    const apiKeyId = '11111111-1111-4111-8111-111111111111';
    const appSignIn = 'appSignIn' in scenario ? scenario.appSignIn : undefined;
    const runEnded = apiKey === 'Run ended' || appSignIn === 'encrypted Account, Run ended';
    const accountMode = apiKey || appSignIn ? 'e2ee' as const : 'plain' as const;
    const profileFrom = 'profileFrom' in scenario ? scenario.profileFrom : undefined;
    const approvalProfileId = profileFrom === 'step' ? 'step-profile' : profileFrom === 'deleted' ? 'deleted-profile' : profileFrom ? 'team-profile' : undefined;
    const verifiedRound = 'verifies' in scenario ? { reviewId: 'verified-review', roundOrdinal: 1 } : undefined;
    // These Starts reach the daemon's own Machine registration instead of a stand-in receiver.
    const realMachine = nestedReview || backgroundStep || 'ask' in scenario;
    nativeRun.started.length = 0;
    const frozenRole = 'frozenRole' in scenario ? ResolvedRoleV1Schema.parse({ roleId: 'accepted-role', name: 'Accepted role',
      instructions: roleInstructionsFromTextV1('Work as accepted.'), enabled: true, workspaceWrites: 'deny', secondOpinion: 'off',
      runsAs: { kind: 'background_run', intent: nestedReview ? 'review' : 'delegate' } }) : undefined;
    const runEnds = 'runEnds' in scenario ? scenario.runEnds : undefined;
    const approvalAnswered = Promise.withResolvers<void>();
    const providerRead = Promise.withResolvers<unknown>();
    const nativeWork = Promise.withResolvers<void>();
    let workflowSettled = false;
    onTestFinished(() => { nativeRun.work = undefined; nativeRun.waitForTurn = undefined; nativeWork.resolve(); });
    if (backgroundStep) nativeRun.waitForTurn = () => nativeWork.promise;
    const endpoint = 'http://workflow-native-replay.test';
    if (runEnds) nativeRun.work = async options => {
      await approvalAnswered.promise;
      const requester = options.projectLaunchContext?.requester?.bootstrap;
      const operationContext = requester?.savedSecretOperationContext;
      providerRead.resolve(requester && operationContext ? await runWithServerHttpBaseUrl(endpoint, () => prepareProviderConnectionsCatalogForCli({
        expectedScopeKey: resolveAccountSettingsScopeKey(requester.credentials), operationContext })) : 'no requester');
      await nativeWork.promise;
    };
    await withConfiguredDaemonTestHome({ prefix: 'workflow-native-replay-', env: { HAPPIER_SERVER_URL: endpoint } }, async ({ homeDir }) => {
      vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
      const app = fastify();
      const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
      const channel = await createRequesterCurrentnessSocketHarness();
      const homeId = 'srv_workflow_native';
      const machineId = 'workflow-native-machine';
      // Cases share this process: a repeated Run id would rejoin an earlier case's reviewer.
      const runId = randomUUID();
      const serverId = configuration.activeServerId;
      // The installed daemon (Machine custodian 'owner') decides and replays.
      const installed = { token: tokenFor('owner', 'installed-signature'),
        encryption: accountMode === 'e2ee' ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } : null };
      // The Run's own retained requester credential is a different credential from the installed one.
      const runRequester: StoredCredentials = { token: tokenFor(custody === 'another person' ? 'mallory' : 'owner', 'run-signature'),
        encryption: installed.encryption };
      const runKeys = installed.encryption ? await prepareEncryptedRunKeys({ accountId: 'owner', runId, secret: installed.encryption.secret }) : undefined;
      const runSeal = runKeys?.seal ?? { mode: 'plain' as const };
      // HTTP is the Home boundary: Account facts, Artifacts and the Machine access read.
      const home = registerAccountHomeHttp(app, { accountId: 'owner', serverId: homeId, encryptionMode: accountMode,
        ...(installed.encryption ? { contentKeyFingerprint: runKeys!.contentKeyFingerprint, settingsContent: runKeys!.settingsContent, sealRecipient: await createArtifactOwnerRecipientFixture({ homeId, accountId: 'owner',
          accountSecret: installed.encryption.secret }) } : {}) });
      // An approved Review reads its own accepted Run, which Home serves only with Workflows on.
      const features = FeaturesResponseSchema.parse({ ...home, features: { ...home.features,
        automations: { enabled: true }, workflows: { enabled: true } } });
      const stepRequests: unknown[] = [];
      if (homeAction) app.post('/v2/sessions/existing-session/unarchive', async (request, reply) => {
        stepRequests.push(request.headers[EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1]);
        return request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'signed-start-root'
          && request.headers[EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1] === runId
          ? { success: true, archivedAt: null } : reply.code(403).send({ error: 'forbidden' });
      });
      const environmentReads: unknown[] = [];
      // What the deployment owner is opened with, seen at the real owner.
      const deploymentHosts: Array<Readonly<{ token: string; savedSecrets?: string }>> = [];
      let homeAway = false;
      app.addHook('onRequest', async (_request, reply) => { if (homeAway) return reply.code(503).send({ error: 'unavailable' }); });
      if (deployAction) {
        const openDeployments = deploymentActionDeps.createDaemonDeploymentActionDeps;
        vi.spyOn(deploymentActionDeps, 'createDaemonDeploymentActionDeps').mockImplementation(host => {
          deploymentHosts.push({ token: host.credentials.token, savedSecrets: host.savedSecretOperationContext?.readSnapshot()?.scopeKey });
          return openDeployments(host);
        });
        app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(approvedActionId), async (request, reply) =>
          request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'signed-deploy-root'
            ? ExternalActionExecutionAuthorizationVerifyResponseV1Schema.parse({ ok: true }) : reply.code(403).send({ error: 'forbidden' }));
        app.all('/v1/deployments/environments/staging/deployments', async () => ({ ok: true, items: [], nextCursor: null }));
        // The Environment is the first thing an admitted deploy reads. Nothing after it belongs to this test.
        app.all('/v1/deployments/environments/staging', async (request, reply) => {
          environmentReads.push(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]);
          return reply.code(404).send({ ok: false, error: 'not_found' });
        });
      }
      const asked: string[] = [];
      app.addHook('onResponse', async (request, reply) => {
        if (request.method === 'POST' && request.url === '/v1/artifacts' && reply.statusCode === 200) asked.push(request.url);
      });
      const artifacts = registerAccountArtifactRoutes(app, 'owner', { encryptionMode: accountMode });
      for (const profileId of accountMode === 'e2ee' ? [] : ['team-profile', 'step-profile']) {
        const profile = { kind: 'approval-profile.v1' as const, profile: { name: profileId, actions: { 'deployments.deploy': { enabled: false } } } };
        artifacts.seed(profileId, encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profile)),
          encodePlainArtifactStoredContent({ body: JSON.stringify(profile) }));
      }
      app.get('/v1/features', async () => features);
      if (accountMode === 'e2ee') app.get('/v1/features/authenticated', async () => features);
      app.get('/v1/machines/:machineId/access', async () => createMachineAccessReadFixture({
        machineId, custodianAccountId: 'owner', effectiveAccessClass: 'full' }));
      const installation = await readOrCreateInstallationIdentity();
      const machineTarget = { kind: 'machine' as const, machineId };
      // A signed Start retains its Home-admitted Account root in the accepted Run and every step.
      const startRoot = signedStart ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-start-root',
        binding: { accountId: 'owner', custodianAccountId: 'owner',
          ...(apiKey ? { principalId: 'owner', credentialId: apiKeyId, grant: API_TOKEN_FULL_GRANT_V1 }
            : { authentication: { kind: 'account', tokenEpoch: 0 } }),
          accountEncryptionMode: accountMode, serverIdentityId: homeId, actionId: 'workflow.run.start', requestId: 'signed-start',
          machineId, installationId: installation.installationId, target: machineTarget,
          requestEnvelopeDigest: 'a'.repeat(43) } }) : undefined;
      // Home verifies the signed Start root it admitted, and no other.
      if (startRoot) for (const actionId of new Set([startRoot.binding.actionId, ...(homeAction || pluginAction ? [approvedActionId] : [])])) app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId), async (request, reply) =>
        request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === startRoot.token
          ? ExternalActionExecutionAuthorizationVerifyResponseV1Schema.parse({ ok: true })
          : reply.code(403).send({ error: 'forbidden' }));
      if (pluginAction) app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1('approval.request.decide'), async (request, reply) =>
        request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'signed-answer-root'
          ? ExternalActionExecutionAuthorizationVerifyResponseV1Schema.parse({ ok: true }) : reply.code(403).send({ error: 'forbidden' }));
      // Home's opaque Workflow Run storage; the real admission reader opens it with the installed credential.
      const runOwnerAccountId = custody === 'a Run owned by another Account' ? 'mallory' : 'owner';
      const workflowSessionInput = { purpose: 'invocation' as const, runId, invocationRecordId: 'review' };
      const localInputId = deriveWorkflowSessionInputLocalIdV2(workflowSessionInput);
      const requestId = sessionInput ? deriveWorkflowSessionInputAskRequestIdV1(workflowSessionInput) : nativeInput ? `${localInputId}:execution-run-send` : backgroundStep ? `${localInputId}:execution-run-start` : `${runId}/review/0`;
      const starter = { requestRef: 'workflow-invocation', requester: { serverId: homeId, accountId: otherAccountStep ? 'mallory' : 'owner' } };
      const cwd = realMachine ? join(homeDir, 'reviewed-repository') : '/repo';
      if (realMachine) {
        mkdirSync(cwd);
        execFileSync('git', ['init', '--quiet', cwd]);
        execFileSync('git', ['-C', cwd, '-c', 'user.name=Review fixture', '-c', 'user.email=review@example.invalid',
          'commit', '--quiet', '--allow-empty', '-m', 'Review fixture base']);
        app.get('/v1/account/entity-rows/prompt-library', async () => ({ status: 'listed',
          rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
            content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) }));
        app.post('/v1/account/project-rows/:operation', async request =>
          projectAccountRowsReadHttpResponse([], request.url, request.body).data);
        app.get('/v1/account/entity-rows/provider-connections', async () => ({ status: 'present', revision: 1,
          content: { t: 'plain', v: { v: 1, connections: [], connectionTombstones: [], accountGrants: [], machineGrants: [],
            secretBindingsByConnectionId: {}, manualModelsByConnectionId: {}, modelVisibilityByRef: {}, experimentalBindingConfirmations: [] } } }));
        app.post('/v1/home/governance/get', async () => ({ homeDefaults: null }));
        // The daemon's loopback control port admits new Runs; it is a network boundary for the receiver.
        const control = createServer((request, response) => {
          if (request.url !== '/execution-run/admission') { response.writeHead(404).end(); return; }
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ admitted: true }));
        });
        await new Promise<void>(resolve => control.listen(0, '127.0.0.1', resolve));
        onTestFinished(() => new Promise<void>((resolve, reject) => control.close(error => error ? reject(error) : resolve())));
        const address = control.address();
        if (!address || typeof address === 'string') throw new Error('Missing fixture control port');
        writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'fixture',
          controlToken: 'fixture-control-token' });
      }
      const authoredInput = approvedActionId === 'deployments.bindings.set' ? { serverId: homeId, environmentId: 'staging', expectedRevision: 1, set: [],
        remove: [{ purpose: 'dataRole', role: 'write', targetLinkId: 'data' }] }
        : deployAction ? { serverId: homeId, environmentId: 'staging', targetLinkId: 'runtime', expectedRevision: 1,
        expectedTargetLinkRevision: 1, requestKey: requestId, contentArtifactId: 'prepared-candidate', contentHeaderVersion: 1, contentBodyVersion: 1 }
        : pluginAction ? { action: { pluginId: 'acme.external', localId: 'inspect' }, input: {} } : homeAction ? { sessionId: 'existing-session' } : sessionInput ? { sessionId: 'existing-session', message: 'Send the approved message' } : nativeInput ? { runId: 'retained-conversation', runtimeSelection: {} }
        : nestedReview ? { target: { kind: 'detached' }, cwd, scope: 'repository',
        reviewers: [{ kind: 'engine', engineId: 'codex', connectedServices: null,
          ...(frozenRole ? { roleId: frozenRole.roleId } : runEnds === 'refused' ? { roleId: 'never-accepted' } : {}) }],
        ...(verifiedRound ? { reviewRound: verifiedRound, reviewReviewerId: 'step-2-reviewer-1', reviewRoundSettlement: 'workflow' } : {}),
        instructions: 'Presented to the Workflow' }
        : backgroundStep ? { sessionId: null, intent: 'agent', cwd, connectedServices: null,
          backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          instructions: 'Presented to the Workflow', permissionMode: 'default', localInputId,
          workflowOwnsRunFailure: true, retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response' }
        : { sessionId: null, intent: 'ask' in scenario ? 'task' : 'delegate', ...('ask' in scenario ? { connectedServices: null } : {}), ...(frozenRole ? { roleId: frozenRole.roleId } : {}),
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        instructions: normalizedAsk ? 'Presented to the Workflow' : 'Review the pinned change', permissionMode: normalizedAsk ? 'read-only' : 'read_only', retentionPolicy: 'ask' in scenario ? 'ephemeral' : 'resumable',
        runClass: 'bounded', ioMode: 'request_response' };
      const spec = await loadActionSpecAsync(approvedActionId);
      const input = deployAction || pluginAction || homeAction || sessionInput ? authoredInput : nativeInput ? spec.inputSchema?.parse({ runId: 'retained-conversation', sessionId: null,
        message: 'Send the approved message', delivery: 'prompt', resume: true, localInputId })
        : normalizedAsk ? spec.inputSchema?.parse({ ...authoredInput, instructions: 'Review the pinned change' }) : authoredInput;
      if (nestedReview) expect(input).not.toEqual({ ...authoredInput, instructions: 'Review the pinned change' });
      else if (normalizedAsk && !nativeInput && !homeAction && !pluginAction && !deployAction && !backgroundStep) {
        expect('permissionMode' in authoredInput && authoredInput.permissionMode).toBe('read-only');
        expect(input).toMatchObject({ permissionMode: 'read_only' });
      }
      const round = { kind: 'result', producer: { blockId: 'prepare', scope: { kind: 'current' } }, path: ['reviewRound'] };
      const definition = { version: 1, inputs: [], defaults: {}, blocks: [
        ...(verifiedRound ? [{ kind: 'action', id: 'prepare', actionId: 'review.prepare_round', input: {} }] : []),
        backgroundStep ? { kind: 'step', id: 'review', document: { text: 'Write after permission', references: [], attachments: [] },
          input: [], result: { kind: 'text' } } : { kind: 'action', id: 'review', actionId: approvedActionId, input: verifiedRound ? { reviewRound: round } : {},
          ...(verifiedRound ? { reviewVerification: round } : {}) } ] };
      const acceptedInput = { startedBy: 'user', authoredDefinition: definition, definition,
        materializedLeaves: [backgroundStep ? { sourceKey: '$root', blockId: 'review', kind: 'step', selection: {},
          authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'detached_run' } }
          : { sourceKey: '$root', blockId: 'review', kind: 'action', selection: profileFrom === 'step' ? { approvalProfileId } : {},
          authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, actionId: approvedActionId,
          ...(frozenRole ? { inputRoles: { [frozenRole.roleId]: frozenRole } } : {}),
          actionInput: {}, actionContract: { inputSchema: { type: 'object' }, outputSchema: {} } }],
        frozenChildren: {}, workDepth: 0, metadata: null, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: cwd, checkoutRootPath: cwd } },
        source: { kind: 'inline' }, origin: { kind: 'direct', authenticatedStarterV1: starter,
          ...(profileFrom ? { actionPolicy: { authority: 'account_automation', approvalProfileId: profileFrom === 'deleted' ? approvalProfileId : 'team-profile',
            approvalProfileTeamOrGroupDerived: true } } : {}) },
        authorization: { admittedPermissionCeiling: backgroundStep ? 'default' : 'read-only',
          principal: apiKey ? { kind: 'api', accountId: 'owner', principalId: 'owner', credentialId: apiKeyId }
            : startedByAgent ? { kind: 'session', sessionId: 'asking-session' } : { kind: 'host' },
          ...(startRoot ? { externalActionExecutionAuthorization: startRoot } : {}) } };
      expect(WorkflowAcceptedSnapshotV1Schema.safeParse(acceptedInput)).toMatchObject({ success: true });
      const accepted = WorkflowAcceptedSnapshotV1Schema.parse(acceptedInput);
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...runSeal,
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: runOwnerAccountId, runId }, acceptedSnapshot: accepted }));
      const runStorage = createWorkflowRunStorageTestkit({ runId, accountId: runOwnerAccountId, machineId,
        state: 'running', origin: { kind: 'direct' }, acceptedEnvelope, ...(runKeys ? { keyCensus: runKeys.census } : {}) });
      const reviewOrdinal = verifiedRound ? '1' : '0';
      const progressEnvelope = (approvalArtifactId?: string) =>
        serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...runSeal,
        binding: { v: 1, purpose: 'invocation_progress', accountId: runOwnerAccountId, runId, recordId: 'review', sequence: '1',
          parentRecordId: 'root', memberOrdinal: reviewOrdinal, attempt: '0' }, progress: { kind: 'happier.workflow-progress.v1',
          blockKind: nativeInput || backgroundStep ? 'step' : 'action', invocationPath: { blockId: 'review', scope: [] }, attempt: '0',
          logicalInvocationRecordId: 'review', execution: { kind: 'action', actionId: approvedActionId,
            actionRequestId: normalizedAsk === 'recorded by another step' ? `${runId}/other/0` : requestId,
            localInputId: nativeInput || backgroundStep ? localInputId : 'local',
            input: backgroundStep ? { runtimeSelection: {} } : pluginAction && normalizedAsk === 'missing' ? { ...authoredInput, input: { other: true } } : authoredInput,
            ...(approvalArtifactId ? { output: { kind: 'approval_request_created', artifactId: approvalArtifactId,
              actionId: approvedActionId } } : {}) } } }));
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ ...runSeal,
        binding: { v: 1, purpose: 'checkpoint', accountId: runOwnerAccountId, runId }, checkpoint: {
          kind: 'happier.workflow-checkpoint.v1', rootRecordId: 'root', nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } } }));
      await runStorage.execute({ operation: 'initialize', runId, expectedRevision: runStorage.run().revision, rootLifecycle: 'running',
        checkpointEnvelope, rootInvocation: { id: 'root', contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowProgressStoredEnvelopeV1({ ...runSeal, binding: { v: 1, purpose: 'invocation_progress',
            accountId: runOwnerAccountId, runId, recordId: 'root', sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
          progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', attempt: '0',
            invocationPath: { blockId: '$root', scope: [] }, logicalInvocationRecordId: 'root' } })) } });
      await runStorage.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, expectedRevision: runStorage.run().revision,
        checkpointEnvelope, invocations: [{ id: 'review', sequence: '1', parentRecordId: 'root', memberOrdinal: reviewOrdinal,
          contentEnvelope: progressEnvelope() }] });
      app.post(WORKFLOW_RUN_STORAGE_HTTP_PATH, async (request, reply) => {
        const operation = request.body as WorkflowRunStorageTestkitOperation & { activeOrPendingCustody?: boolean };
        if (operation.operation === 'list' && operation.activeOrPendingCustody && workflowSettled) return { runs: [] };
        try {
          return await runStorage.execute(operation);
        } catch (error) {
          const response = error && typeof error === 'object' && 'response' in error
            ? error.response as { status?: number; data?: unknown } : null;
          return reply.code(response?.status ?? 500).send(response?.data ?? { error: 'storage_failed' });
        }
      });
      const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
        const url = new URL(resource instanceof Request ? resource.url : String(resource));
        const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      });
      const replaySignal = new AbortController();
      let endMachine: (() => Promise<unknown>) | undefined;
      try {
        await app.ready();
        const custodyAccountId = custody === 'another person' ? 'mallory' : 'owner';
        await retainWorkflowRequesterCredentials({ scopeId: custody === 'another Run' ? 'b9e2d7c4-1111-4222-8333-944455556666' : runId,
          credentials: runRequester, happyHomeDir: configuration.happyHomeDir, homeServerIdentityId: homeId, fromRunClaim: true,
          attribution: { serverId, accountId: custodyAccountId, machineId, installationId: installation.installationId },
          machineAdmission: { actorAccountId: custodyAccountId, custodianAccountId: 'owner', role: 'use', encryptionMode: accountMode } });

        // A person-started Run retains its authenticated starter in the accepted origin.
        const caller = { kind: 'workflowRun' as const, runId, authorization: accepted.authorization,
          authenticatedStarterV1: starter };
        // An ordinary Ask outside a Workflow carries the root of its own Action.
        const askRoot = startRoot && appSignIn === 'encrypted Account, no Workflow' ? ExternalActionExecutionAuthorizationV1Schema.parse({
          ...startRoot, binding: { ...startRoot.binding, actionId: approvedActionId, requestId } })
          // Home signs a deploy step for itself, with the role it admitted on this computer.
          : startRoot && deployAction ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-deploy-root',
            binding: { ...startRoot.binding, ...(otherAccountStep ? { accountId: 'mallory' } : {}), actionId: approvedActionId, requestId, admittedMachineRole: 'manage',
              workflowActionOrigin: { runId, requestId } } }) : startRoot;
        const askContext: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
            ...(appSignIn === 'encrypted Account, no Workflow' ? { actionCaller: { kind: 'host' as const } }
              : { actionCaller: caller, executionRunWorkflowRunId: runId, agentStartWorkDepth: 1, callerPermissionMode: backgroundStep ? 'default' as const : 'read-only' as const }),
            serverId, serverIdentityId: homeId, runtimeAccountId: otherAccountStep ? 'mallory' : 'owner', actionRequestId: requestId,
            ...(nativeInput || backgroundStep ? { workflowSessionInput } : {}),
            ...(backgroundStep ? { admittedWorkflowStepStart: EXECUTION_RUN_START_ACTION_ID_V1 } : {}),
            executionRunTargetMachineId: machineId, ...(approvalProfileId ? { approvalProfileId } : {}),
            ...(realMachine ? { externalActionTarget: { ...machineTarget, project: { machineId, directory: cwd } } } : {}),
            // The installed ingress signs the exact bound input of a signed Run's step, as executeExternalAction does.
            ...(apiKey ? { externalActionCredential: { accountId: 'owner', principalId: 'owner', credentialId: apiKeyId, grant: API_TOKEN_FULL_GRANT_V1 } } : {}),
            ...(askRoot ? { externalActionExecutionAuthorization: askRoot, externalActionTarget: machineTarget,
              signExternalActionApprovalInput: ({ actionId, input: approvedInput, target, requesterConfirmation, sessionTargetsV1 }) =>
                signExternalActionApprovalInputV1({ authorizationToken: askRoot.token, actionId, input: approvedInput, target,
                  privateKey: installation.privateKey, ...(requesterConfirmation ? { requesterConfirmation } : {}),
                  ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) }) } : {}) };
        // The native Workflow leaf's Ask, produced by the real origin owner.
        const origin = buildApprovalExecutionOriginV1({ actionId: approvedActionId, input, admittedInput: input,
          targetSessionId: null, context: askContext });
        if (!origin || signedStart !== Boolean(origin.externalActionInputSignature)) {
          throw new Error('Expected the native Workflow approval origin for this Start');
        }
        const store = createCliApprovalsArtifactStore({ credentials: installed, serverId, serverHttpBaseUrl: endpoint });
        // The plugin's own handler is the boundary; its Ask and its replay use the daemon's owners.
        const pluginCalls: unknown[] = [];
        const pluginRuntime = pluginAction ? createExternalActionRuntime('global', 'acme.external', () => { pluginCalls.push(runId); },
          () => ({ serverIdentityId: homeId, materializationRef: { pluginId: 'acme.external', machineId, materializationId: 'fixture-materialization' } }),
          () => ({ serverId, machineId }), undefined, undefined, 'writesRemote', undefined, { surfaces: ['agent', 'plugin'] }) : undefined;
        let pluginAskId: string | undefined;
        if (pluginRuntime) {
          onTestFinished(() => pluginRuntime.dispose());
          const acquire = async () => ({ registry: pluginRuntime, source: 'ephemeral' as const,
            durableRevision: pluginRuntime.durableRevision ?? -1, release: async () => {} });
          vi.spyOn(runtimeLease, 'acquireExecutableAuthoritativePluginRuntimeRegistryLease').mockImplementation(acquire);
          const listDefinitions = createDaemonExternalActionContributedDefinitionLister({ tryAcquireRuntimeRegistryLease: () => ({
            registry: pluginRuntime, source: 'ephemeral', durableRevision: pluginRuntime.durableRevision ?? -1, release: async () => {} }) });
          const asking = await runWithServerHttpBaseUrl(endpoint, () => createActionExecutor({ ...createUnavailableActionTransportDeps(),
            invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: acquire,
              requestCurrentIntent: createTargetActionCurrentIntentAdapter({
                create: async request => {
                  const ask = await store.targetActionApprovalsCreate({ request });
                  pluginAskId = ask.artifactId;
                  return ask;
                },
                read: async id => await store.targetActionApprovalsGet({ artifactId: id }) }) }),
            listContributedActionDefinitions: listDefinitions,
            readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
          }).execute(approvedActionId, input, askContext));
          if (!pluginAskId) throw new Error(`The plugin's Action was not asked: ${JSON.stringify(asking)}`);
          expect(pluginCalls).toEqual([]);
        }
        const createAsk = () => runWithServerHttpBaseUrl(endpoint, () => store.approvalsCreate({ request: ApprovalRequestV2Schema.parse({
          v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent' },
          actionId: approvedActionId, actionArgs: input, summary: 'Start the Workflow review Run',
          ...(approvedActionId === 'deployments.bindings.set' ? { environmentApprovalScope: { kind: 'environment', environmentId: 'staging' } } : {}),
          executionOriginV1: origin, decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } }) }));
        if (otherAccountStep) {
          await expect(createAsk()).rejects.toMatchObject({ code: 'credential_scope_denied' });
          expect(asked).toEqual([]);
          return;
        }
        const created = pluginAskId ? { artifactId: pluginAskId } : await createAsk();
        const artifactId = created && typeof created === 'object' && 'artifactId' in created ? String(created.artifactId) : '';
        if (!artifactId) throw new Error(`Approval was not created: ${JSON.stringify(created)}`);
        // The Workflow records its approval receipt alongside presentation input, which can
        // differ from the approved, normalized input produced by the Action owner.
        await runStorage.execute({ operation: 'invocations.fact', runId, invocationId: 'review', invocationAttempt: '0',
          expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'waiting_for_approval',
          contentEnvelope: progressEnvelope(normalizedAsk === 'different' ? 'different-approval-artifact'
            : normalizedAsk === 'missing' ? undefined : artifactId) });

        // The real currentness owner reads Home (features, Account, Workflow Run storage) over HTTP.
        const resolveCurrentMachineExecutionOriginContext = createCurrentMachineExecutionOriginContextResolver({
          serverUrl: endpoint, resolveCurrentMachineId: () => machineId });
        const currentness = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials: installed,
          machineId, serverId, serverApiUrl: endpoint, resolveCurrentMachineExecutionOriginContext });
        if (!currentness) throw new Error('Expected the credentialed currentness owner');

        const capabilities = createCapabilitiesService({ capabilities: [executionRunsCapability],
          checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
          buildContext: async () => { throw new Error('No capability probes during start'); } });
        const machineCalls: Array<{ method: string; request: unknown; rpcContext?: Record<string, unknown>;
          localActionContext?: Record<string, unknown>; answer?: unknown; questions?: unknown; observations?: unknown }> = [];
        // The nested Start reaches the daemon's own Machine registration, which decides requester custody.
        const machineRpc = realMachine
          ? new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain' }) : undefined;
        const machineRegistration = machineRpc ? registerMachineRpcHandlers({ rpcHandlerManager: machineRpc,
          handlers: { spawnSession: async () => ({ type: 'success', sessionId: 'unused' }), stopSession: async () => true,
            requestShutdown: () => {} },
          deps: { currentMachineId: machineId, currentServerId: serverId, workingDirectory: cwd, executionRunRuntimeAccountId: 'owner',
            actionOperations: createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'owner' }),
            createProjectFiniteRuntime: async () => { throw new Error('The substituted vendor launches no native Project work'); } },
        }) : undefined;
        endMachine = async () => await machineRegistration?.dispose();
        const projectionRpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain' });
        const relayed: string[] = [];
        if (realMachine) {
          registerDaemonContributionRegistryProjectionHandler(projectionRpc);
          // Home relays the Agent CLI check back to this Machine; the installed CLI is the boundary.
          vi.spyOn(machineRpcTransport, 'callMachineRpc').mockImplementation(async request => {
            relayed.push(request.method);
            if (request.method !== RPC_METHODS.CAPABILITIES_DETECT) throw new Error(`Unexpected relayed method ${request.method}`);
            return { protocolVersion: 1, results: { 'cli.codex': { ok: true, checkedAt: 1, data: { installed: true, version: null,
              latestVersion: null, update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
              platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
          });
        }
        // The installed ApiMachine's local Machine RPC dispatch is the Machine boundary. The receiving
        // start handler refuses without requester custody (rpcHandlers.ts:677-679 →
        // dispatchExecutionRunRpcAction.ts project_requester_credentials_unavailable).
        const invokeLocalMachineAction = vi.fn(async (method: string, request: unknown,
          options?: Readonly<{ rpcContext?: Record<string, unknown>; localActionContext?: Record<string, unknown>;
            executionRunPermissionRequestStore?: unknown; executionRunWorkflowObservationSink?: unknown }>) => {
          // Only the host's own context may say what was inherited; the same claim in a request is ignored.
          if (profileFrom === 'step' && method === SESSION_RPC_METHODS.EXECUTION_RUN_START) request = { ...request as object,
            approvalProfileTeamOrGroupDerived: true };
          const call: (typeof machineCalls)[number] = { method, request, ...(options?.rpcContext ? { rpcContext: options.rpcContext } : {}),
            ...(options?.localActionContext ? { localActionContext: options.localActionContext } : {}),
            questions: options?.executionRunPermissionRequestStore, observations: options?.executionRunWorkflowObservationSink };
          machineCalls.push(call);
          if (machineRpc) {
            call.answer = await (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
              ? projectionRpc : machineRpc).invokeLocal(method, request,
                backgroundStep ? { ...options, localActionContext: { ...options?.localActionContext,
                  executionRunPermissionRequestStore: options?.executionRunPermissionRequestStore,
                } } : options);
            return call.answer;
          }
          if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
          if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return null;
          if (method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND && nativeInput) return { ok: true };
          if (method !== SESSION_RPC_METHODS.EXECUTION_RUN_START) throw new Error(`Unexpected Machine method ${method}`);
          if (!options?.rpcContext?.requesterSessionBootstrap && !options?.rpcContext?.callerInputAuthorization) {
            return { ok: false, errorCode: 'project_requester_credentials_unavailable',
              error: 'Project launch requester custody is unavailable',
              details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } };
          }
          return { runId: 'review-run-1', callId: 'review-call-1', sidechainId: 'review-call-1' };
        });
        const apiMachine = new Proxy({ invokeLocalMachineAction, getMachineEncryptionMode: () => 'plain' as const },
          { get: (target, key) => key === 'then' ? undefined : key in target ? Reflect.get(target, key) : vi.fn() }) as never;
        const isCallerCurrent = async () => true;
        // The daemon's installed ingress owner prepares a signed root's requester exactly as
        // startDaemonSessionControlRuntime wires prepareInstalledRequesterAccountActionContext.
        const shutdown = createDaemonShutdownCancellationDomains();
        const ingressOwner: ExternalActionIngressOwner = {
          // The daemon holds its own Account's keys, so a request nobody was admitted for must prove the Account.
          receivingCustody: { kind: 'account', readInstalledAccountKeys: async () => installed, admitPlainOwnAccount: async () => {} },
          currentServerId: serverId, currentServerHttpBaseUrl: endpoint,
          resolveTarget: unmounted('ingressResolveTarget'), executor: unmounted('ingressExecutor'),
          prepareRequesterAccountContext: async ({ authorization, purpose, signal }) => {
            if (interrupted === 'daemon stops') shutdown.beginShutdown();
            if (interrupted === 'Home is away') homeAway = true;
            try { return await prepareInstalledRequesterAccountActionContext({
            authorization, purpose: purpose ?? { kind: 'external_action' }, isRetainedCustodyCurrent: async () => !shutdown.daemonWorkSignal.aborted,
            machineId, serverId, serverHttpBaseUrl: endpoint, ownCredentials: installed,
            resolveAuthenticatedOwnAccountId: async () => 'owner',
            resolveWorkflowRunRequesterCustody: async (scopeId, attribution) => {
              const retained = await acquireWorkflowRequesterCredentials({ happyHomeDir: configuration.happyHomeDir,
                serverId: attribution.serverId, machineId: attribution.machineId, installationId: attribution.installationId,
                scopeId, accountId: attribution.accountId, homeServerIdentityId: authorization.binding.serverIdentityId,
                serverHttpBaseUrl: endpoint, ...(signal ? { signal } : {}) });
              return retained ? { credentials: retained.credentials, release: retained.release, isCurrent: async () => !signal?.aborted } : null;
            },
            // The daemon knows its Home from its own bound record, also while that Home is away.
            resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
              serverUrl: endpoint, resolveCurrentMachineId: () => machineId, resolveCurrentServerIdentityId: () => homeId }),
            createExecutor: admitted => createExternal(admitted.credentials, undefined, undefined, undefined, undefined, undefined, admitted),
            ...(signal ? { signal } : {}) }); } finally { homeAway = false; } },
        };
        const createExternal = createDaemonExternalActionExecution({
          params: { machineId, serverId, serverBaseUrl: endpoint, credentials: installed,
            getApiMachineForSessions: () => apiMachine,
            resolveCurrentMachineExecutionOriginContext },
          requiresPortableSessionSpawnServerIdentity: () => false,
          requesterAccountOperationContext: createRequesterAccountOperationContext({
            machineId, custodianAccountId: 'owner', installationIdentity: installation,
          }),
          acquireDaemonPluginRuntimeRegistryLease: unmounted('pluginRegistry'),
          shutdownCancellationDomains: shutdown,
          isSessionCallerCurrent: isCallerCurrent,
          externalActionApprovalExecutionOriginCurrentness: currentness,
          externalActionIngressOwner: signedStart ? ingressOwner : undefined,
          externalActionContributedApprovalReplay: pluginAction ? createDaemonExternalActionContributedApprovalReplay({
            credentials: installed, isApprovalExecutionOriginCurrent: currentness }) : null,
          observeContributedPluginExecution: pluginAction
            ? createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'owner' }).observePluginExecution : unmounted('pluginExecution'),
          relayDiscussionAgentPublication: unmounted('discussion'),
          externalActionInstallationIdentity: installation,
          ownerRemainder: unmounted('processRemainder'),
          isRuntimePublicationQuiescing: () => false,
          pluginRuntimeController: unmounted('plugins'),
          connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
          requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
          localServicesActionFeatureGate: unmounted('localServicesGate'),
          localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
          localServicesRuntime: unmounted('localServices'),
          externalActionContributedInvoker: null,
          externalActionContributedDefinitionLister: null,
          externalActionTranscriptFollowLeaseRegistry: null,
        });

        const recordedProfile = [{ approvalProfileId: approvalProfileId ?? null, approvalProfileTeamOrGroupDerived: profileFrom === 'Team' }];
        if ('ask' in scenario) {
          // The step without an Ask, wired as the daemon wires a claimed Run: its requester's own executor and transport.
          const attribution = { serverId, accountId: 'owner', machineId, installationId: installation.installationId };
          const claimed = createWorkflowRunMachineTransport({ runId, credentials: runRequester, requesterWorkAttributionV1: attribution,
            machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', role: 'use', machineId, installationId: installation.installationId } as never,
            boundary: { serverId, serverHttpBaseUrl: endpoint, happyHomeDir: configuration.happyHomeDir, getObservedServerIdentityId: () => homeId },
            isCurrent: async () => true, signal: replaySignal.signal,
            transport: { machineId, invoke: (method, request, options) => invokeLocalMachineAction(method, request, options as never) } });
          endMachine = async () => { await machineRegistration?.dispose(); await claimed.dispose(); };
          const startUnasked = (stepInput: unknown, stepRequestId: string) => runWithServerHttpBaseUrl(endpoint, async () => {
            const savedSecretOperationContext = await claimed.resolveSavedSecretOperationContext();
            if (!savedSecretOperationContext) throw new Error('Expected the claimed Run requester');
            const executor = createCliActionExecutorFromCredentials({ credentials: runRequester, serverId, serverApiUrl: endpoint, machineId,
              savedSecretOperationContext, accountPluginActions: true, machineActionDirectTargetTransport: claimed.transport,
              externalActionMachineInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: installation.privateKey,
              serverIdentityId: homeId, workflowAcceptedAuthorizationCurrentness: async () => true, pluginActionExecutionOwner: 'current_process' });
            const resolveContext = createWorkflowActionContextResolver(async () => ({ agentStartPolicySnapshot: {
              policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4, allowLists: undefined } }) as never, attribution,
              claimed.resolveActionRequesterContext);
            return executor.execute(approvedActionId, stepInput, {
              ...await resolveContext({ runId, source: accepted.source, workDepth: 0, authorization: accepted.authorization,
                workspace: accepted.workspaceTarget.project, origin: accepted.origin, signal: replaySignal.signal,
                ...(profileFrom === 'step' ? { approvalProfileId } : {}) }),
              actionRequestId: stepRequestId, agentStartWorkDepth: 1, serverId, serverIdentityId: homeId });
          });
          const direct = await startUnasked(input, requestId);
          const directEvidence = JSON.stringify({ direct, machineCalls: machineCalls.map(call => ({ method: call.method, answer: call.method === SESSION_RPC_METHODS.EXECUTION_RUN_START ? call.answer : undefined })) });
          if (profileFrom === 'deleted') {
            expect(direct, directEvidence).toMatchObject({ ok: false, errorCode: 'approval_profile_unavailable',
              error: expect.stringContaining('deleted-profile'), details: { executionRunStart: { runCreation: 'noRunCreated' } } });
            expect(machineCalls.some(call => call.method === SESSION_RPC_METHODS.EXECUTION_RUN_START), directEvidence).toBe(false);
            expect(nativeRun.started).toEqual([]);
            return;
          }
          expect(direct, directEvidence).toMatchObject({ ok: true });
          expect(nativeRun.started.map(run => run.readApprovalProfileSelection?.()), directEvidence).toEqual(recordedProfile);
          if (profileFrom === 'Team') {
            // Naming a profile is a choice, even the inherited one: it needs a person, at the first host and at the receiver.
            const inherited = machineCalls.find(call => call.method === SESSION_RPC_METHODS.EXECUTION_RUN_START)!;
            // The first host decided the admitted Start. A changed Start reaches the receiver undecided.
            const { bypassApprovals: decided, ...undecidedContext } = inherited.localActionContext!;
            expect(decided).toBe(true);
            for (const [index, chosen] of ['step-profile', 'team-profile'].entries()) {
              const receiver = await invokeLocalMachineAction(SESSION_RPC_METHODS.EXECUTION_RUN_START,
                { ...inherited.request as object, approvalProfileId: chosen },
                { ...(inherited.rpcContext ? { rpcContext: inherited.rpcContext } : {}),
                  localActionContext: { ...undecidedContext, actionRequestId: `${runId}/review/${index + 1}` } });
              expect(receiver, chosen).toMatchObject({ ok: false, errorCode: 'approvals_not_supported',
                details: { executionRunStart: { runCreation: 'noRunCreated' } } });
              const asksBefore = asked.length;
              const waiting = startUnasked({ ...input as object, approvalProfileId: chosen }, `${runId}/review/${index + 3}`);
              void waiting.catch(() => undefined);
              await vi.waitFor(() => expect(asked.length, chosen).toBe(asksBefore + 1), { timeout: 10_000 });
            }
            expect(nativeRun.started).toHaveLength(1);
          }
          return;
        }
        // The step that asked still waits, as does a step of another Run with the same request.
        let agentState: AgentState = {};
        const stepPermissions = new AgentStateRequestStore({ logPrefix: '[test]', target: { scopeId: runId,
          readState: () => agentState, updateState: async update => { agentState = update(agentState); } } });
        const waiting = { executionRunPermissionRequestStore: backgroundStep ? stepPermissions : { step: 'this Run' },
          executionRunWorkflowObservationSink: { step: 'this Run' } };
        const releaseSteps = [holdWorkflowStepInteraction({ runId, actionRequestId: requestId, context: waiting }),
          holdWorkflowStepInteraction({ runId: 'another-run', actionRequestId: requestId, context: {
            executionRunPermissionRequestStore: { step: 'another Run' }, executionRunWorkflowObservationSink: { step: 'another Run' } } })];
        onTestFinished(() => { for (const release of releaseSteps) release(); });
        if (runEnded) runStorage.requestControl('cancelled');
        if (pluginAction) {
          // The person answers in the App, so Home signed this answer to the same computer.
          const answerRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-answer-root', binding: {
            ...startRoot!.binding, actionId: 'approval.request.decide', requestId: 'signed-answer' } });
          const decided = await runWithServerHttpBaseUrl(endpoint, () => createExternal(installed).execute('approval.request.decide',
            { artifactId, decision: 'approve' }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
              runtimeAccountId: 'owner', serverId, serverIdentityId: homeId, actionRequestId: 'signed-answer',
              defaultSessionMachineId: machineId, externalActionTarget: machineTarget, externalActionExecutionAuthorization: answerRoot }));
          const ask = await runWithServerHttpBaseUrl(endpoint, () => store.targetActionApprovalsGet({ artifactId }));
          const pluginEvidence = JSON.stringify({ decided, status: ask?.status, execution: ask?.execution, runStorage: runStorage.operations() });
          if (custody === 'this Run' && normalizedAsk === 'recorded' && (!appSignIn || appSignIn === 'encrypted Account')) {
            expect(decided, pluginEvidence).toMatchObject({ ok: true });
            expect(ask, pluginEvidence).toMatchObject({ status: 'executed', execution: { ok: true } });
            expect(pluginCalls, pluginEvidence).toEqual([runId]);
            return;
          }
          expect(pluginCalls, pluginEvidence).toEqual([]);
          expect(JSON.stringify(decided), pluginEvidence).toContain(appSignIn === 'encrypted Account, no Workflow' || normalizedAsk === 'missing'
            ? 'account_key_proof_required' : runEnded || normalizedAsk !== 'recorded' ? 'approval_stale' : 'approval_requester_unavailable');
          return;
        }
        const replayed = await runWithServerHttpBaseUrl(endpoint, () => createExternal(installed)
          .replayApprovedApprovalRequest({ artifactId, signal: replaySignal.signal, callerAuthority: 'present_user' }));
        approvalAnswered.resolve();
        const settled = ApprovalRequestV2Schema.parse(await runWithServerHttpBaseUrl(endpoint,
          () => store.approvalsGet({ artifactId, serverId: null })));
        const evidence = JSON.stringify({ replayed, execution: settled.execution, status: settled.status,
          runStorage: runStorage.operations(), relayed,
          machineCalls: machineCalls.map(call => ({ method: call.method, rpcContextKeys: Object.keys(call.rpcContext ?? {}),
            ...(call.method === SESSION_RPC_METHODS.EXECUTION_RUN_START ? { answer: call.answer } : {}) })) });
        if (deployAction) {
          if (interrupted) {
            expect(environmentReads, evidence).toEqual([]);
            expect(replayed, evidence).toMatchObject({ ok: false,
              ...(interrupted === 'Home is away' ? { errorCode: 'project_requester_home_unavailable' } : {}) });
            expect(settled, evidence).toMatchObject({ status: 'approved', decision: { kind: 'approve' } });
          } else if (custody === 'this Run') {
            expect(JSON.stringify(replayed), evidence).not.toContain('action_forbidden');
            expect(environmentReads, evidence).toContain('signed-deploy-root');
            // The step holds what its first pass held: the person's sign-in and their saved Secrets.
            expect(deploymentHosts.at(-1), evidence).toEqual({ token: installed.token, savedSecrets: expect.any(String) });
          } else {
            expect(JSON.stringify(replayed), evidence).toContain('project_requester_credentials_unavailable');
            expect(environmentReads, evidence).toEqual([]);
            expect(deploymentHosts, evidence).toEqual([]);
          }
          return;
        }
        if (runEnded) {
          expect(stepRequests, evidence).toEqual([]);
          expect(replayed, evidence).toMatchObject({ ok: false, errorCode: 'approval_stale' });
          return;
        }
        if (homeAction && (custody !== 'this Run' || normalizedAsk !== 'recorded' || appSignIn === 'encrypted Account, no Workflow')) {
          expect(stepRequests, evidence).toEqual([]);
          expect(JSON.stringify(replayed), evidence).toContain(normalizedAsk !== 'recorded' ? 'approval_stale'
            : custody !== 'this Run' ? 'project_requester_credentials_unavailable' : 'account_key_proof_required');
          return;
        }
        if (homeAction) {
          expect(replayed, evidence).toMatchObject({ ok: true });
          expect(stepRequests, evidence).toEqual([runId]);
          expect(settled, evidence).toMatchObject({ status: 'executed', execution: { ok: true } });
          return;
        }
        if (sessionInput) {
          if (normalizedAsk === 'recorded') expect(settled, evidence).toMatchObject({ status: 'executed',
            execution: { ok: true, result: { status: 'accepted', localId: localInputId } } });
          else expect(replayed, evidence).toMatchObject({ ok: false, errorCode: 'approval_stale',
            details: { reason: 'workflow_authorization_changed' } });
          expect(machineCalls, evidence).toEqual([]);
          return;
        }
        if (nativeInput) {
          const sends = machineCalls.filter(call => call.method === SESSION_RPC_METHODS.EXECUTION_RUN_SEND);
          if (custody === 'this Run' && normalizedAsk === 'recorded') {
            expect(sends, evidence).toHaveLength(1);
            expect(sends[0], evidence).toMatchObject({
              request: { runId: 'retained-conversation', message: 'Send the approved message', localInputId },
              rpcContext: { requesterSessionBootstrap: { credentials: { token: runRequester.token } } },
            });
            // The approved message reaches the Agent with the waiting step's own question store.
            expect(sends[0]?.questions, evidence).toBe(waiting.executionRunPermissionRequestStore);
            expect(sends[0]?.observations, evidence).toBe(waiting.executionRunWorkflowObservationSink);
            expect(settled, evidence).toMatchObject({ status: 'executed', execution: { ok: true } });
          } else {
            expect(sends, evidence).toEqual([]);
          }
          return;
        }
        const starts = machineCalls.filter(call => call.method === SESSION_RPC_METHODS.EXECUTION_RUN_START);
        if (backgroundStep) {
          expect(starts, evidence).toHaveLength(1);
          const start = starts[0]!;
          expect(start.answer, evidence).toMatchObject({ runId: expect.any(String) });
          const detachedRunId = (start.answer as { runId: string }).runId;
          const observe = (waitForInputId?: string) => invokeLocalMachineAction(SESSION_RPC_METHODS.EXECUTION_RUN_GET,
            { sessionId: null, runId: detachedRunId, ...(waitForInputId ? { waitForInputId } : {}) }, {
              rpcContext: start.rpcContext,
              localActionContext: { ...start.localActionContext, executionRunWorkflowRunId: runId },
              executionRunPermissionRequestStore: stepPermissions,
            });
          try {
            await vi.waitFor(async () => expect(await observe(), evidence).toMatchObject({ run: {
              originWorkflowRunId: runId, workflowOwnsRunFailure: true,
              inputTurns: { current: { state: 'active', inputIds: [localInputId] } },
            } }));
            const storeRebound = vi.spyOn(stepPermissions, 'rebindPersistenceTargetFrom');
            const observation = observe(localInputId);
            void observation.catch(() => undefined);
            try {
              await vi.waitFor(() => expect(storeRebound).toHaveBeenCalled());
            } finally { nativeWork.resolve(); }
            await expect(observation).resolves.toMatchObject({ run: {
              inputTurns: { last: { state: 'completed', inputIds: [localInputId] } },
            } });
          } finally { nativeWork.resolve(); }
          return;
        }
        // The installed custodian credential never stands in for the Run's requester.
        expect(JSON.stringify(starts.map(call => call.rpcContext?.requesterSessionBootstrap ?? null)), evidence)
          .not.toContain(installed.token);
        if (custody === 'this Run' && (!normalizedAsk || normalizedAsk === 'recorded')) {
          expect(starts, evidence).toHaveLength(1);
          // The approved Ask's own input executes, never the Workflow's stored presentation.
          expect(JSON.stringify(starts[0]?.request)).toContain('Review the pinned change');
          expect(JSON.stringify(starts[0]?.request)).not.toContain('Presented to the Workflow');
          expect(starts[0]?.rpcContext, evidence).toMatchObject({
            callerAuthority: 'account_automation',
            machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', role: 'use', machineId,
              installationId: installation.installationId },
            requesterSessionBootstrap: { credentials: { token: runRequester.token },
              attribution: { accountId: 'owner', machineId, installationId: installation.installationId } },
          });
          // The real owner opened the Run's admitted invocation from Home before admitting its requester.
          expect(runStorage.operations(), evidence).toEqual(expect.arrayContaining(['get', 'invocations.get']));
          expect(settled, evidence).toMatchObject({ status: 'executed', execution: { ok: true } });
          if (profileFrom) expect(nativeRun.started.map(run => run.readApprovalProfileSelection?.()), evidence).toEqual(recordedProfile);
          if (verifiedRound) expect(nativeRun.started.map(run => run.reviewVerification), evidence).toEqual([{ reviewId: 'verified-review', roundOrdinal: 1, verify: true }]);
          if (runEnds) {
            const requester = starts[0]!.rpcContext!.requesterSessionBootstrap as AdmittedRequesterSessionBootstrap;
            const scope = { happyHomeDir: configuration.happyHomeDir, serverId, machineId, installationId: installation.installationId, scopeId: runId,
              serverHttpBaseUrl: endpoint };
            const stored = requesterSessionCredentialPath({ happyHomeDir: configuration.happyHomeDir, sessionId: runId,
              attribution: requester.attribution, scope: 'workflow_trigger' });
            if (runEnds === 'refused') {
              expect(starts[0]?.answer, evidence).toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
            } else {
              expect(starts[0]?.answer, evidence).toMatchObject({ runId: expect.any(String) });
              expect(await providerRead.promise, evidence).toMatchObject({ status: 'ready' });
              // The settled Workflow retires its custody only once the Run that still uses it has ended.
              workflowSettled = true;
              await retireWorkflowRequesterCredentials(scope);
              expect(existsSync(stored)).toBe(true);
              expect(await requester.isCurrent()).toBe(true);
              if (runEnds === 'completed') nativeWork.resolve();
              else if (runEnds === 'failed') nativeWork.reject(new Error('The vendor process failed'));
              else if (runEnds === 'daemon shutdown') await machineRegistration?.dispose();
              else expect(await machineRpc!.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
                { sessionId: null, runId: (starts[0]!.answer as { runId: string }).runId },
                { rpcContext: starts[0]!.rpcContext, localActionContext: starts[0]!.localActionContext } as never)).toMatchObject({ ok: true });
            }
            await vi.waitFor(async () => expect(await requester.isCurrent()).toBe(false));
            if (runEnds === 'refused') { workflowSettled = true; await retireWorkflowRequesterCredentials(scope); }
            await vi.waitFor(() => expect(existsSync(stored)).toBe(false));
            return;
          }
          if (nestedReview) expect(starts[0]?.answer, evidence).toMatchObject({ runId: expect.any(String) });
          // Every approved Start carries the context the Run was accepted with, whether or not it names a Role.
          expect(starts[0]?.localActionContext?.agentStartContext, evidence).toMatchObject({
            caller: { kind: 'originless', runId, runDepth: 0 }, baseline: { machineId, directory: cwd },
            callerPermissionCeiling: 'read-only', roles: frozenRole ? { [frozenRole.roleId]: frozenRole } : {} });
          if (frozenRole) expect(starts[0]?.request, evidence).toMatchObject({ roleId: frozenRole.roleId });
          return;
        }
        // Custody retained for another person or another Run, or a Run Home reports for another
        // Account, or a different Ask, is never reopened for this replay.
        if (signedStart || normalizedAsk === 'different') expect(starts, evidence).toHaveLength(0);
        expect(starts.every(call => call.rpcContext?.requesterSessionBootstrap === undefined), evidence).toBe(true);
        expect(starts.every(call => call.questions === undefined && call.observations === undefined), evidence).toBe(true);
        expect(JSON.stringify(starts.map(call => call.rpcContext ?? null)), evidence).not.toContain(runRequester.token);
        if (normalizedAsk === 'different' || (signedStart && custody === 'a Run owned by another Account')) {
          // A stale origin is refused before the Ask is claimed, so nothing settles on its record.
          expect(replayed, evidence).toMatchObject({ ok: false, errorCode: 'approval_stale', effectAttempted: false,
            details: { reason: 'workflow_authorization_changed' } });
          expect(settled.execution, evidence).toBeUndefined();
        } else if (nestedReview) {
          // The Review settles with its reviewer's own refusal and starts no Run.
          expect(starts, evidence).toHaveLength(1);
          expect(starts[0]?.answer, evidence).toMatchObject({ ok: false, errorCode: 'project_requester_credentials_unavailable' });
          expect(JSON.stringify(replayed), evidence).toContain('project_requester_credentials_unavailable');
        } else {
          expect(settled.execution, evidence).toMatchObject({ ok: false,
            errorCode: 'project_requester_credentials_unavailable' });
        }
        // The foreign-Account refusal came from Home's Run read, not from a skipped read.
        if (custody === 'a Run owned by another Account') expect(runStorage.operations(), evidence).toContain('get');
      } finally {
        replaySignal.abort();
        // A Run still going holds its requester's connection to this Home. End it before the Home goes away.
        await endMachine?.();
        await channel.close();
        fetchBoundary.mockRestore();
        restore();
        await app.close();
      }
    });
  }, 120_000);
