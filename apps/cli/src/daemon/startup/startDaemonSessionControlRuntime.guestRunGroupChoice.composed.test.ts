import '../../../../ui/sources/dev/vitestSetup';
import * as React from 'react';
import { renderScreen } from '../../../../ui/sources/dev/testkit/render/renderScreen';
import { loadSyncSingletonForTests } from '../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { prepareExecutionRunProviderLaunch } from '@/agent/runtime/bridges/executionRun/runtime/providerLaunch';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import axios from 'axios';
import nacl from 'tweetnacl';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';

import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { openAutomationKeptStartMaterialV1, prepareAutomationKeptStartGrantV1, useArmedWorkflowRunClaimV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readKeptSignInsForStart } from '../connectedServices/sessionGrants/lendConnectedAccounts';
import { ExecutionRunStartInputSchema } from '@happier-dev/protocol/actions/specs/executionRuns';
import { createWorkflowDetachedExecutionRunStepExecutor } from '../workflows/executionRunStepExecutor';
import { bindKeptStartToCredentials, bindPressedRestrictedStartToCredentials, openClaimedPlainWorkflowSignIns } from '../workflows/restrictedWorkflowRunClaimPlaintext';
import { EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialResourceDiscoverInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { prepareWorkflowRunStartV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { WorkflowRunSignInsV1Schema } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { deriveExecutionRunIdFromActionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';

import { releaseRetainedExecutionRunHost, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { ApiClient } from '@/api/api';
import { startExecutionRun } from '@/agent/runtime/bridges/executionRun/startExecutionRun';
import { finishExecutionRun } from '@/agent/runtime/bridges/executionRun/finishExecutionRun';
import { projectExecutionRunPublicState } from '@/agent/runtime/bridges/executionRun/publicState';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { resolveExecutionRunConnectedServicesEnv } from '@/agent/runtime/bridges/executionRun/runtime/connectedServicesEnv';
import { writeDaemonState } from '@/persistence';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { deriveConnectedServiceRunMaterializeToken } from '../connectedServices/runs/capabilityToken';
import { listQualifiedConnectedAccountGroupsV4, listQualifiedConnectedAccountsV4, readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import type { startDaemonControlServer } from '../controlServer';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '../connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '../connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createSpawnBindingAccountApi } from '../connectedServices/spawnBindingAccountApi';
import { readOrCreateInstallationXWingSeed } from '../identity/store';
import { readRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionContext';
import { prepareInstalledRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionProjection';
import { prepareRequesterSessionBootstrap, type AdmittedRequesterSessionBootstrap, type RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

vi.mock('react-native', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
  splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in the Workflow start form'); },
}));

type Routes = Parameters<typeof startDaemonControlServer>[0];
const listener = vi.hoisted(() => ({ routes: null as unknown }));
// Substitute the physical listener; its routes are the ones the Run host reaches.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (routes: unknown) => { listener.routes = routes; return { port: 44322, stop: async () => {} }; },
}));

afterEach(() => { vi.restoreAllMocks(); });

const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
const subscription = { pluginId: service.pluginId, localId: 'claude-subscription' };
const serviceId = `${service.pluginId}/${service.localId}`;
const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
const serverId = 'home';
const machineId = 'machine';
const homeUrl = 'https://guest-run.invalid';
const signIn = (accountId: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null });
const teamAccount = { service: { pluginId: service.pluginId, localId: 'anthropic' }, accountId: 'team-account' };
const teamSelection = {
  teamId: 'team', resourceRevision: 1,
  use: { resourceId: 'shared-credential', disclosedMember: teamAccount, slot: {
    kind: 'connected_service_purpose' as const,
    purpose: { consumer: { pluginId: service.pluginId, localId: 'claude' }, purpose: 'model_upstream_api_key' },
  } },
};

/** An encrypted guest's start: their device seals its request, this computer opens it, and the Run keeps what came with it. */
async function admitEncryptedGuestStart(input: Readonly<{ happyHomeDir: string;
  team?: true;
  subscription?: true;
  installation: NonNullable<Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>>['installation']> }>) {
  const { installation, happyHomeDir } = input;
  const attribution = { serverId, accountId: 'guest', machineId, installationId: installation.installationId };
  const purpose = { kind: 'external_action' } as const;
  const target = { kind: 'machine', machineId } as const;
  const requestId = 'start';
  const machineAdmission = { actorAccountId: 'guest', custodianAccountId: 'owner' };
  const invocation = projectExternalActionRequesterInvocationV1({ actionId: EXECUTION_RUN_START_ACTION_ID_V1, target, account: { accountId: 'guest' },
    context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
    requesterPolicy: { requestId, input: {}, settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true } });
  const xWing = await createXWingDraft11Recipient(await readOrCreateInstallationXWingSeed(installation));
  const sealed = sealExternalActionRequesterAccountContextV1({ purpose, credentials: { token: signIn('guest').token }, invocation: invocation!,
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: { custodianAccountId: 'owner',
      accountId: 'guest', admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee',
      serverIdentityId: 'fixture-home', machineId, installationId: installation.installationId, actionId: EXECUTION_RUN_START_ACTION_ID_V1,
      requestId, requestEnvelopeDigest: 'a'.repeat(43), target, fullRequesterStart: true,
      ...(input.team ? { requesterRunTeamCredential: { selection: teamSelection, expiresAt: Date.now() + 60_000 } } : {}) } }),
    runSignIns: WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, ...(input.team ? {
      accounts: [], teamConnectedAccount: { selection: teamSelection, payload: {
        v: 1, domain: 'happier.team-credential-direct-material', homeServerIdentityId: 'fixture-home',
        teamId: teamSelection.teamId, resourceRevision: teamSelection.resourceRevision, resourceId: teamSelection.use.resourceId,
        recipientAccountId: 'guest', sourceVersion: revision,
        sourceMember: { kind: 'connected_account', service: teamAccount.service, connectedAccountId: teamAccount.accountId },
        material: { kind: 'qualified_connected_account', authenticationModeId: 'api-key',
          configuration: null, credential: { v: 1, values: { token: 'synthetic-team-key' } } },
      } },
    } : { accounts: [{ account: { service: input.subscription ? subscription : service, accountId: 'work' },
      content: { kind: 'connectedService', authenticationModeId: input.subscription ? 'oauth' : 'api-key',
        credentialRevision: revision, payload: { v: 1, values: input.subscription ? { accessToken: 'lent' } : { token: 'lent' } } } }] }) }),
    transportMaterial: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
    ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
  const opened = await prepareInstalledRequesterAccountActionContext({ authorization: sealed, purpose, machineId, serverId, requesterSessionCustodyServerId: serverId,
    serverHttpBaseUrl: homeUrl, ownCredentials: signIn('owner'),
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: 'fixture-home' }),
    createExecutor: () => ({ execute: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }) }) });
  const requester = opened && readRequesterAccountActionContext(opened.authorization);
  if (!opened || !requester) throw new Error("The guest's start was not admitted");
  // As the Run host does for a background Run.
  const prepared = await prepareRequesterSessionBootstrap({ admittedAccount: requester, credentials: requester.credentials, attribution, machineAdmission,
    homeServerIdentityId: 'fixture-home', boundary: { serverId, serverHttpBaseUrl: homeUrl, happyHomeDir },
    ownRequestEvidence: { kind: 'admitted' }, verifyMachineAdmissionCurrent: async () => true });
  if (!prepared) throw new Error("The guest's Run was not admitted");
  return { bootstrap: prepared.admitted, runSignIns: requester.runSignIns,
    dispose: async () => { await prepared.cleanupOnFailure(); await opened.dispose(); } };
}

type SealedWorkflowStart = Readonly<{ kind: 'kept' | 'pressed'; empty?: true; reopened?: true; moveOn?: 'plain' | 'e2ee' }>;
type WorkflowStart = SealedWorkflowStart | Readonly<{ kind: 'full'; selection: 'shared' | 'personal' | 'profile'; moveOn?: undefined }>;
const modelId = 'claude-haiku-4-5';
const workflowRunId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const agentTarget = { kind: 'agent', identity: { pluginId: service.pluginId, localId: 'claude' } } as const;

async function prepareWorkflowStart(start: SealedWorkflowStart, installation: Parameters<typeof readOwnInstallationRecipient>[0]) {
  const homeId = `srv_${'r'.repeat(32)}`;
  const accountId = 'guest';
  const installed = { homeId, machineId, installationId: installation.installationId };
  const credentials = signIn('owner');
  const signIns = start.empty ? undefined : WorkflowRunSignInsV1Schema.parse({
    defaultsByAgentTargetKey: {},
    pools: [{ service, groupId: 'main', accountId: 'backup' }],
    accounts: [{ account: { service, accountId: 'backup' }, content: {
      kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision: revision,
      payload: { v: 1, values: { token: 'lent-fixture-key' } },
    } }],
  });
  if (start.kind === 'kept') {
    const automationId = 'saved-workflow';
    const holder = { ...installed, accountId, automationId };
    const authoring = {
      armingGrantId: randomUUID(), keepStartContent: false,
      settings: AccountSettingsSchema.parse({}), start: { automationId, templateVersion: 1,
        content: AutomationStoredWorkflowDefinitionV2Schema.parse({ inlineDefinition: {
          version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'approval', execution: {},
            document: { text: 'Work', references: [], attachments: [] } }],
        }, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } }),
        workflowCopy: { children: {} }, signIns },
    };
    if (start.moveOn === 'e2ee') {
      const installationXWingSeed = await readOrCreateInstallationXWingSeed(installation);
      const recipient = await createXWingDraft11Recipient(installationXWingSeed);
      const owner = await createXWingDraft11Recipient(nacl.randomBytes(32));
      const accountCurrentness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'fixture-content-root' };
      const { keptMaterial } = await prepareAutomationKeptStartGrantV1({
        ...authoring, mode: 'e2ee', contentRoot: nacl.randomBytes(32), randomBytes: nacl.randomBytes,
        computer: { ...holder, installationXWingPublicKey: encodeBase64(recipient.publicKey, 'base64url') },
        runKeyCensus: { ownerAccountId: accountId, ownerAccountCurrentness: accountCurrentness,
          ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(owner.publicKey),
            bindingFingerprint: computeContentPublicKeyFingerprint(owner.publicKey) } },
      });
      if (keptMaterial.mode !== 'e2ee' || keptMaterial.partB === 'keep_saved') throw new Error('Expected the saved encrypted material');
      const saved = { ...keptMaterial, partB: keptMaterial.partB };
      return async () => {
        const opened = await openAutomationKeptStartMaterialV1({ keptMaterial: saved, holder, installationXWingSeed });
        if (opened?.mode !== 'e2ee') throw new Error('Expected the kept encrypted start');
        const bound = await useArmedWorkflowRunClaimV1({
          material: opened.material, runId: workflowRunId, accountCurrentness, randomBytes: nacl.randomBytes,
          use: async claim => bindKeptStartToCredentials(credentials, workflowRunId, accountId, {
            mode: 'e2ee', homeId, start: { ...claim,
              signIns: claim.signIns && readKeptSignInsForStart(claim.signIns, Date.now(), false) },
          }),
        });
        if (!bound) throw new Error('Expected the kept Run key');
        return bound;
      };
    }
    const { keptMaterial } = await prepareAutomationKeptStartGrantV1({ ...authoring, mode: 'plain', computer: holder });
    if (keptMaterial.mode !== 'plain' || keptMaterial.partB === 'keep_saved') throw new Error('Expected the saved start material');
    return async () => {
      const opened = await openAutomationKeptStartMaterialV1({ keptMaterial, holder });
      if (opened?.mode !== 'plain') throw new Error('Expected the kept plain start');
      const { launchFacts, signIns } = opened.material;
      return bindKeptStartToCredentials(credentials, workflowRunId, accountId, { mode: 'plain', launchFacts,
        signIns: signIns && readKeptSignInsForStart(signIns, Date.now(), false) });
    };
  }
  if (!signIns) return async () => bindPressedRestrictedStartToCredentials(credentials, workflowRunId, accountId, null);
  const authorization = sealManagedControllerActionCodecV1({
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
      accountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', admittedMachineRole: 'use', serverIdentityId: homeId, machineId,
      installationId: installation.installationId, actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'start',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId }, restrictedTarget: true,
      restrictedWorkflowStart: true, workflowRequesterConfirmation: { runId: workflowRunId, inputDigest: 'a'.repeat(43),
        requesterDisclosure: { custodianAccountId: 'owner', effectiveAccessClass: 'restricted' } },
    } }),
    backgroundStartMode: 'plain', runSignIns: signIns,
    material: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
    ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes,
  });
  return async () => {
    const opened = await openClaimedPlainWorkflowSignIns({ authorization, machineId, installationId: installation.installationId,
      serverIdentityId: homeId, loadInstallationXWingSeed: () => readOrCreateInstallationXWingSeed(installation) });
    if (!opened) throw new Error('Expected the claimed plain start');
    return bindPressedRestrictedStartToCredentials(credentials, workflowRunId, accountId, null, undefined, opened);
  };
}

async function pressFullWorkflowStart(selection: 'shared' | 'personal' | 'profile', directory: string) {
  await loadSyncSingletonForTests();
  const { WorkflowRunComposer } = await import('../../../../ui/sources/components/workflows/run/WorkflowRunComposer');
  const { ModalProvider } = await import('../../../../ui/sources/modal/ModalProvider');
  const { readWorkflowRunStartForNewComputer } = await import('../../../../ui/sources/components/workflows/run/useWorkflowRunNowController');
  const document = { text: 'Work', references: [], attachments: [] };
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
    { kind: 'step', id: 'step', document, input: [], result: { kind: 'text' }, execution: {
      agentTarget, executionTarget: { kind: 'detached_run' }, permissionMode: 'safe-yolo', conversation: { kind: 'fresh' },
      modelSelection: { v: 2, ref: { agentTargetKey: 'agent:happier.agent.claude/claude', source: 'native', modelId }, updatedAt: 1 },
      connectedServices: { v: 2, bindingsByServiceId: {
        [serviceId]: selection === 'profile'
          ? { source: 'connected', selection: 'profile', profileId: 'work' }
          : { source: 'connected', selection: 'group', groupId: 'main' },
      } },
    } },
    { kind: 'wait', id: 'done', document, result: { kind: 'text' } },
  ] });
  let submission: ReturnType<typeof readWorkflowRunStartForNewComputer> | undefined;
  const screen = await renderScreen(React.createElement(ModalProvider, {},
    React.createElement(WorkflowRunComposer, {
      definition, inputs: [], values: {}, machineId, directory, onCancel() {}, onChangeValues() {},
      onRun: (inputs, roleOverrides) => {
        const { source } = prepareWorkflowRunStartV1({ definition, inputs });
        submission = readWorkflowRunStartForNewComputer({ runId: workflowRunId, source, inputs,
          roleOverrides: roleOverrides && [...roleOverrides] });
      },
    })));
  try {
    await screen.pressByTestIdAsync('workflow-run-inputs-run');
  } finally { await screen.unmount(); }
  if (submission?.source.kind !== 'inline') throw new Error('The App form did not submit the reviewed Workflow');
  const { defaults, blocks } = submission.source.definition;
  const [step] = blocks;
  if (step?.kind !== 'step') throw new Error('Expected the first reviewed step');
  const { executionTarget, selection: execution } = resolveWorkflowStepSelectionV1({ defaults, step: step.execution });
  if (executionTarget?.kind !== 'detached_run' || !execution.agentTarget
    || !execution.permissionMode || !execution.conversation) throw new Error('Expected an admitted detached step');
  return { step, executionTarget, execution: { ...execution, agentTarget: execution.agentTarget,
    permissionMode: execution.permissionMode, conversation: execution.conversation } };
}

/** Owner and guest each have a login group "main"; a guest's background Run meets a short limit on theirs. */
async function recoverGuestRun(choices: Readonly<Record<'owner' | 'guest', 'standard' | 'off'>>,
  accessLost?: 'withdrawn' | 'not found' | 'not opened' | 'not known', encryptedStart?: Readonly<{ chooses: string; team?: true; subscription?: true }>, workflowStart?: WorkflowStart,
  plainStart?: 'personal' | 'shared') {
  const directory = await mkdtemp(join(tmpdir(), 'happier-guest-run-choice-'));
  const groupReads: string[] = [];
  const liveCredentialReads: string[] = [];
  const accountLists: string[] = [];
  const accountOf = (authorization: unknown) => String(authorization) === `Bearer ${signIn('guest').token}` ? 'guest' as const : 'owner' as const;
  // Each person's Home answers their own sign-in with their own group.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const requestUrl = new URL(String(url));
    const account = accountOf(config?.headers?.Authorization);
    const mode = (encryptedStart || workflowStart?.moveOn === 'e2ee') && account === 'guest' ? 'e2ee' : 'plain';
    switch (requestUrl.pathname) {
      case '/v1/account/encryption': return { status: 200, data: { mode, updatedAt: 1 } };
      case '/v1/account/profile': return { status: 200, data: { id: account } };
      case '/v1/account/encryption/currentness': return { status: 200, data: { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      case '/v4/connect/qualified/configuration': return { status: 404, data: null };
      case '/v4/connect/qualified/accounts':
        accountLists.push(account);
        return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service,
          accounts: ['work', 'backup'].map(accountId => ({ ref: { service, accountId }, status: 'connected', authenticationModeId: 'api-key',
            revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision: null, scopes: [] })) }) };
      case '/v4/connect/qualified/group': {
        groupReads.push(account);
        const shared = account === 'guest' && (plainStart === 'shared'
          || workflowStart?.kind === 'full' && workflowStart.selection === 'shared');
        return { status: 200, data: { group: QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service, groupId: 'main' },
          incarnation: `${account}-main`, displayName: 'Main', policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, resumePromptMode: choices[account] },
          activeConnectedAccountId: shared ? null : 'work', ...(shared ? { activeTeamCredentialMemberKey: 'shared' } : {}),
          generation: 7, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
          members: [
            ...['work', 'backup'].map((connectedAccountId, index) => ({ v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 })),
            ...(shared ? [{ v: 1, memberKey: 'shared', teamCredential: { teamId: teamSelection.teamId, resourceId: teamSelection.use.resourceId },
              priority: 3, enabled: true, state: { planUnavailableUntilMs: Date.now() + 60_000 }, createdAt: 1, updatedAt: 1 }] : []),
          ] }) } };
      }
      case '/v4/connect/qualified/credential':
        liveCredentialReads.push(account);
        return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref: { service, accountId: requestUrl.searchParams.get('accountId') ?? 'work' }, authenticationModeId: 'api-key', revisionSemantics: 'revisioned',
        credentialRevision: revision, configurationRevision: null, metadata: { scopes: [] },
        content: { t: 'plain', v: { v: 1, values: { token: `${account}-api-key` } } } }) };
      default: throw new Error(`Unexpected Home read ${requestUrl.pathname}`);
    }
  });
  let discoveryError: unknown;
  if (workflowStart?.kind === 'full' && workflowStart.selection === 'shared') {
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      try {
        expect(new URL(config.url!).pathname).toBe(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1);
        expect(accountOf(config.headers?.Authorization)).toBe('guest');
        const request = (typeof config.data === 'string' ? JSON.parse(config.data) : config.data) as TeamCredentialResourceDiscoverInputV1;
        expect(request).toMatchObject({ teamIds: [teamSelection.teamId], resourceIds: [teamSelection.use.resourceId],
          executionMachineId: machineId });
        const applications = request.applications ?? (request.application ? [request.application] : []);
        const applicationPages = applications.map(application => ({
          nextCursor: null,
          resources: 'implementationIdentity' in application ? [{
            id: teamSelection.use.resourceId, teamId: teamSelection.teamId, displayName: null, resourceRevision: 1,
            sourceOwnerDisplayName: null, connectedServiceSelections: [],
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            sourcePresentation: { kind: 'connected_service', service },
            providerModels: [{ application, descriptor: { id: modelId, name: modelId }, sourceRevision: 'fixture',
              availability: 'available', selection: { kind: 'team_credential_provider_model', teamId: teamSelection.teamId,
                resourceId: teamSelection.use.resourceId, expectedResourceRevision: 1, deliveryMode: 'brokered',
                agentTargetKey: application.agentTargetKey, modelId } }],
          }] : [],
        }));
        return { status: 200, data: TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: applicationPages.flatMap(page => page.resources), applicationPages, nextCursor: null, failures: [] }) };
      } catch (error) { discoveryError = error; throw error; }
    });
  }
  if (encryptedStart) vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
  const channel = encryptedStart ? await createRequesterCurrentnessSocketHarness() : null;
  const guestCredentials = signIn('guest');
  const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials: guestCredentials, getAccountEncryptionMode: async () => 'plain',
    secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(guestCredentials) }) });
  const purposes = createDaemonConnectedAccountPurposeBindingRuntime({
    establishedRuntimeOwner: createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials: guestCredentials,
      reloadController: pluginReloadController, getAccountEncryptionMode: async () => 'plain', configuration: persistence.configuration }),
    reloadController: pluginReloadController, resolveQualifiedConnectedAccountV4Support: () => 'advertised', allowNativeAccountCredentials: false,
    store: { read: async () => ({ v: 1, bindings: [] }), update: async mutate => mutate({ v: 1, bindings: [] }), subscribe: () => ({ dispose() {} }) },
    qualifiedApi: {
      listAccountsForServices: (services, signal) => listQualifiedConnectedAccountsV4({ token: guestCredentials.token, services, signal }),
      listAccounts: (ref, signal) => listQualifiedConnectedAccountsV4({ token: guestCredentials.token, service: ref, signal }),
      listGroups: (ref, signal) => listQualifiedConnectedAccountGroupsV4({ token: guestCredentials.token, service: ref, signal }),
      readGroup: (group, signal) => readQualifiedConnectedAccountGroupV4({ token: guestCredentials.token, group, signal }),
    } });
  const plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude'], connectedAccounts: purposes.owner } });
  const registry = new ConnectedServiceRuntimeRegistry();
  const actionRequestId = plainStart === 'shared' ? 'plain-guest-shared-pool' : 'start';
  const runId = encryptedStart?.team || plainStart === 'shared' ? deriveExecutionRunIdFromActionRequestId(actionRequestId) : 'guest-background-run';
  let lost: typeof accessLost;
  const guestHere = () => {
    if (lost === 'not known') throw new Error('fixture_home_unreachable');
    return lost !== 'withdrawn' && lost !== 'not found';
  };
  let bootstrap: AdmittedRequesterSessionBootstrap | null = null;
  let replacementOccurrence: string | undefined;
  let encryptedRun: Awaited<ReturnType<typeof admitEncryptedGuestStart>> | null = null;
  const fixture = await createRequesterSessionControlRuntimeFixture({
    happyHomeDir: join(directory, 'home'), activeServerDir: join(directory, 'home', 'servers', serverId), serverId,
    serverHttpBaseUrl: homeUrl, machineId, custodianAccountId: 'owner', credentials: signIn('owner'),
    connectedServicesMaterializationBaseDir: join(directory, 'owner-services'), registry, trackedSessions: new Map(), getRequester: () => null,
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    // The Machine connection only hands on what the Run host holds.
    getApiMachineForSessions: () => ({ ...createApiMachineTransportFixture(), registerMachineAccessLossReceiver: () => () => {},
      registerLocalServicesRoutes: () => {}, captureExecutionRunRequester: async () => lost === 'not found' || lost === 'not known' ? null
        : bootstrap && { bootstrap, ...(workflowStart ? { workflowRunId } : {}), ...(encryptedRun ? { runSignIns: encryptedRun.runSignIns } : {}), isCurrent: () => true },
      captureExecutionRunResumeMaterialization: (id: string, occurrence: string) =>
        id === runId && occurrence === replacementOccurrence ? { isCurrent: () => true } : null }) as never,
    startup: {
      resolveSessionSpawnDirectTargetTransport: async () => null as never, resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: serverId }),
      pluginRuntimeController: pluginReloadController,
      createRequesterSessionRuntimeContext: async admitted => lost === undefined ? {
        bootstrap: admitted, api: await ApiClient.create(guestCredentials), isCurrent: async () => guestHere(), dispose: async () => {},
        qualifiedConnectedAccountApi: createSpawnBindingAccountApi({ token: guestCredentials.token }),
        activatePurposeBindings: purposes.activatePurposeBindings, connectedAccountsOwner: purposes.owner,
        activeServerDir: join(directory, 'guest-server'), connectedServicesMaterializationBaseDir: join(directory, 'guest-services'),
        connectedServiceRuntimeRegistry: registry, connectedServiceRefreshCoordinator: null, connectedServiceQuotasCoordinator: null,
        providerAccountUsageStore: createProviderAccountUsageStore(), readAccountSettingsSnapshot: () => ({ settings: {} }),
      } as unknown as RequesterSessionRuntimeContext : null,
    },
  });
  try {
    const attribution = { serverId, accountId: 'guest', machineId, installationId: fixture.installation!.installationId };
    bootstrap = { attribution, credentials: guestCredentials, serverHttpBaseUrl: homeUrl, getBoundSessionId: () => null,
      accountEncryptionMode: workflowStart?.moveOn ?? 'plain', allowNativeAccountCredentials: false,
      savedSecretOperationContext: { credentials: guestCredentials, readSnapshot: () => ({ settings: {} }), subscribeAccountSettings: () => () => {} },
      isCurrent: async () => guestHere() } as unknown as AdmittedRequesterSessionBootstrap;
    if (encryptedStart) {
      encryptedRun = await admitEncryptedGuestStart({ installation: fixture.installation!, happyHomeDir: join(directory, 'home'), team: encryptedStart.team, subscription: encryptedStart.subscription });
      bootstrap = encryptedRun.bootstrap;
    }
    const state = { runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0, intent: 'agent',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude', instructions: 'Repair the build', permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 } as const;
    const routes = listener.routes as Routes;
    if (workflowStart) {
      const openStart = workflowStart.kind === 'full' ? async () => guestCredentials
        : await prepareWorkflowStart(workflowStart, fixture.installation!);
      const credentials = await openStart();
      bootstrap = { ...bootstrap, credentials };
      let usedLentAccount: boolean | undefined;
      let personalKey: string | undefined;
      let providerBinding: Awaited<ReturnType<typeof prepareExecutionRunProviderLaunch>>['providerBinding'];
      let localInputId = '';
      let admittedPreference: unknown;
      let recovery: unknown;
      const execute = createWorkflowDetachedExecutionRunStepExecutor({
        workDepth: 0,
        ...(workflowStart.moveOn ? { usageLimitRecoveryPreference: 'switch_then_wait' as const } : {}),
        startHost: { machineId, installation: fixture.installation!, serverHttpBaseUrl: homeUrl, credentials },
        buildActionContext: () => ({ surface: 'agent', authority: 'account_automation', callerPermissionMode: 'workspace_write',
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'workspace_write' }, machineAdmission: {
          actorAccountId: 'guest', custodianAccountId: 'owner', machineId, installationId: attribution.installationId,
          role: 'use', encryptionMode: workflowStart.moveOn ?? 'plain',
        }, ...(workflowStart.kind === 'full' ? { requesterSessionBootstrap: bootstrap! } : {}) }),
        resolveSharedRunConversation: async () => null,
        resolveProducerConversation: async () => null,
        // The Agent launch is the boundary. Its materialization route is the daemon's real route.
        actionExecutor: { execute: async (actionId, input, context) => {
          if (actionId === EXECUTION_RUN_GET_ACTION_ID_V1) {
            return { ok: true, result: { run: { runId, callId: state.callId, sidechainId: state.sidechainId,
              intent: state.intent, backendTarget: state.backendTarget, permissionMode: state.permissionMode,
              retentionPolicy: state.retentionPolicy, runClass: state.runClass, ioMode: state.ioMode,
              status: state.status, startedAtMs: state.startedAtMs,
              inputTurns: { occurrenceId: 'occurrence', last: { turnId: 'turn', inputIds: [localInputId],
                state: 'completed', result: { kind: 'text', value: 'Done' } } },
            } } };
          }
          if (actionId !== EXECUTION_RUN_START_ACTION_ID_V1) throw new Error('Expected the Agent launch');
          const start = ExecutionRunStartInputSchema.parse(input);
          localInputId = start.localInputId ?? '';
          admittedPreference = context?.workflowUsageLimitRecoveryPreference;
          const checkpoint = { ...state, originWorkflowRunId: context?.executionRunWorkflowRunId,
            launch: { cwd: directory, usageLimitRecoveryPreference: context?.workflowUsageLimitRecoveryPreference } };
          await retainExecutionRunState(checkpoint, undefined, attribution);
          if (workflowStart.kind !== 'full' && workflowStart.reopened) {
            await releaseRetainedExecutionRunHost(checkpoint);
            replacementOccurrence = 'replacement-controller';
            bootstrap = { ...bootstrap!, credentials: await openStart() };
          }
          if (workflowStart.kind === 'full') {
            const launch = await prepareExecutionRunProviderLaunch({
              backendTarget: state.backendTarget, agentId: 'claude', runId, featureEnabled: true, happyHomeDir: directory,
              teamCredentialModel: start.teamCredentialModel, connectedServices: start.connectedServices,
              // The remote Team broker is the delivery boundary.
              prepareTeamCredentialProviderBinding: async ({ selection }) => selection ? {
                providerBinding: {
                  source: { kind: 'team_resource', resourceId: selection.resourceId, resourceRevision: selection.expectedResourceRevision },
                  model: { id: selection.modelId, name: selection.modelId },
                  upstream: { protocol: 'anthropic', normalizedUrl: 'http://127.0.0.1:43123', credential: 'apiKey' },
                  materialization: { v: 1, kind: 'spawnEnv' },
                },
                environmentOverlay: [], additionalRedactionValues: [], cleanup: async () => {},
              } : null,
            });
            providerBinding = launch.providerBinding;
            await launch.cleanupOnExit?.();
            if (providerBinding && !Object.keys(launch.connectedServices?.bindingsByServiceId ?? {}).length) {
              return { ok: true, result: { runId, callId: state.callId, sidechainId: state.sidechainId } };
            }
          }
          const materialized = await routes.materializeConnectedServicesForExecutionRun!({
            activationId: randomUUID(), runId, runnerPid: process.pid, agentId: 'claude', cwd: directory,
            controllerOccurrenceId: replacementOccurrence, connectedServices: start.connectedServices,
          });
          if (!materialized.ok) return { ok: false, errorCode: materialized.failureCause?.code ?? 'account_unavailable',
            error: materialized.errorMessage ?? 'Account unavailable', details: { runCreation: 'noRunCreated' } };
          usedLentAccount = materialized.env?.ANTHROPIC_API_KEY === 'lent-fixture-key';
          personalKey = materialized.env?.ANTHROPIC_API_KEY;
          if (workflowStart.moveOn) {
            recovery = await routes.recoverConnectedServiceRuntimeFailureForExecutionRun!({
              runId, runnerPid: process.pid, activationId: materialized.activationId,
              nativeResumeId: 'native-conversation', interruptedOriginId: 'interrupted',
              classification: { kind: 'usage_limit', serviceId, profileId: 'backup', groupId: 'main',
                groupGeneration: 7, expectedCredentialRevision: revision, limitCategory: 'usage_limit',
                quotaScope: 'account', providerLimitId: null, retryAfterMs: null, resetsAtMs: 60_000,
                planType: null, rateLimits: null, source: 'structured_provider_error' },
            }, new AbortController().signal);
          }
          return { ok: true, result: { runId, callId: state.callId, sidechainId: state.sidechainId } };
        } },
      });
      const fullStep = workflowStart.kind === 'full' ? await pressFullWorkflowStart(workflowStart.selection, directory) : null;
      const result = await execute({
        runId: workflowRunId, step: { kind: 'step', id: 'step', document: { text: 'Work', references: [], attachments: [] }, input: [] },
        invocation: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'step', scope: [] },
          blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'invocation' },
        input: { text: 'Work', references: [], attachments: [], values: [] }, executionTarget: { kind: 'detached_run' },
        execution: { agentTarget, permissionMode: 'safe-yolo', conversation: { kind: 'fresh' }, connectedServices: { v: 2, bindingsByServiceId: {
          [serviceId]: { source: 'connected', selection: 'group', groupId: 'main' },
        } } },
        ...fullStep,
        workspace: { machineId, directory, checkoutRootPath: directory },
        authorization: { admittedPermissionCeiling: 'workspace_write', principal: { kind: 'host' } },
        beforeInputAdmission: async () => {}, onInputAccepted: async () => {},
      });
      if (discoveryError) throw discoveryError;
      return { result, usedLentAccount, groupReads, liveCredentialReads, personalKey, providerBinding, admittedPreference, recovery, accountLists };
    }
    if (plainStart === 'shared') {
      const { createDaemonControlApp } = await vi.importActual<typeof import('../controlServer')>('../controlServer');
      const controlToken = 'guest-run-choice-fixture';
      const app = createDaemonControlApp({
        getChildren: () => [], machineId, controlToken, stopSession: async () => ({ status: 'not_found' }),
        spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
        requestShutdown() {}, onHappySessionWebhook() {},
        verifyRunMaterializeToken: token => token === deriveConnectedServiceRunMaterializeToken(controlToken),
        materializeConnectedServicesForExecutionRun: routes.materializeConnectedServicesForExecutionRun,
        releaseConnectedServicesForExecutionRun: routes.releaseConnectedServicesForExecutionRun,
      });
      const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Unused Voice boundary'); } });
      try {
        const address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }));
        writeDaemonState({
          pid: process.pid, httpPort: Number(address.port), controlToken, startedAt: 1, startedWithCliVersion: '0.3.0',
        });
        const runs = new Map<string, ExecutionRunState>();
        const controllers = new Map<string, ExecutionRunController>();
        const terminalMarkerWritePromises = new Map<string, Promise<void>>();
        const enqueueMarkerWrite: Parameters<typeof startExecutionRun>[0]['enqueueMarkerWrite'] = (_runId, write) => write();
        const { promise: settled, resolve: resolveSettlement, reject: rejectSettlement } = Promise.withResolvers<void>();
        const started = await startExecutionRun({
          params: { actionRequestId, sessionId: null, intent: 'agent', cwd: directory, requesterWorkAttributionV1: attribution,
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Repair the build',
            permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
          parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
          createRuntime: options => createTestExecutionRunHostRuntime({ onProvisionRuntime: async () => {
            if (!options.runId) throw new Error("Expected a request-bound Run identity");
            await resolveExecutionRunConnectedServicesEnv({
              runId: options.runId, backendId: 'claude', backendSourceKind: 'built_in', agentCatalogEntry: null,
              launchAuthority: 'requester', cwd: directory,
              resolvedSelection: { source: 'session_default', hadCredentials: true,
                bindings: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'group', groupId: 'main' } } } },
            });
          } }),
          getNowMs: () => 1, budgetRegistry: null, runs, controllers, enqueueMarkerWrite, writeActivityMarker: async () => {},
          finishRun: async (runId, next, toolResult, structuredMeta) => {
            try {
              await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
                parentProvider: 'claude', sendAcp: async () => {}, enqueueMarkerWrite, terminalMarkerWritePromises });
              resolveSettlement();
            } catch (error) { rejectSettlement(error); throw error; }
          },
          executeBoundedRun: async () => { rejectSettlement(new Error('Refused provisioning must not dispatch input')); },
          send: async () => ({ ok: true }), voiceAgentManager,
        });
        await settled;
        return { result: projectExecutionRunPublicState(runs.get(started.runId)!), groupReads, liveCredentialReads, accountLists };
      } finally {
        await voiceAgentManager.dispose();
        await app.close();
      }
    }
    await retainExecutionRunState(state, undefined, attribution);
    const materialized = await routes.materializeConnectedServicesForExecutionRun!({ activationId: randomUUID(), runId, runnerPid: process.pid,
      agentId: 'claude', cwd: directory, connectedServices: { v: 2, bindingsByServiceId: {
        ...(encryptedStart?.team ? {
          [`${teamAccount.service.pluginId}/${teamAccount.service.localId}`]: {
            source: 'team_resource', deliveryMode: 'direct', resourceId: encryptedStart.chooses, disclosedMember: teamAccount,
          },
        } : { [encryptedStart?.subscription ? `${subscription.pluginId}/${subscription.localId}` : serviceId]: encryptedStart ? { source: 'connected', selection: 'profile', profileId: encryptedStart.chooses }
          : { source: 'connected', selection: 'group', groupId: 'main', ...(plainStart ? {} : { profileId: 'work' }) } }) } } });
    if (plainStart) return { result: materialized, groupReads, liveCredentialReads };
    if (encryptedStart) return { result: materialized, groupReads };
    if (!materialized.ok) throw new Error(JSON.stringify(materialized));
    groupReads.length = 0;
    lost = accessLost;
    const result = await routes.recoverConnectedServiceRuntimeFailureForExecutionRun!({ runId, runnerPid: process.pid,
      activationId: materialized.activationId, nativeResumeId: 'native-conversation', interruptedOriginId: 'interrupted',
      classification: { kind: 'temporary_throttle', serviceId, profileId: 'work', groupId: 'main', groupGeneration: 7, expectedCredentialRevision: revision,
        limitCategory: 'rate_limit', retryAfterMs: 1, resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' },
    }, new AbortController().signal);
    return { result, groupReads: [...new Set(groupReads)] };
  } finally {
    await encryptedRun?.dispose();
    await fixture.dispose();
    await channel?.close();
    await plugins.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}

it("refuses a Plain Full guest's shared active Pool member before opening an owned backup", async () => {
  const settled = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, undefined, undefined, 'shared');
  expect(settled, JSON.stringify(settled.result)).toMatchObject({
    result: { status: 'failed', error: { code: 'connected_account_not_lendable', poolName: 'Main', inputDispatch: 'not_attempted' } },
    groupReads: ['guest'],
    liveCredentialReads: [],
    accountLists: [],
  });
}, 120_000);

it("uses the Plain Full guest's personal active Pool member without reading the owner's group", async () => {
  expect(await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, undefined, undefined, 'personal')).toMatchObject({
    result: { ok: true, env: { ANTHROPIC_API_KEY: 'guest-api-key' } },
    groupReads: ['guest', 'guest', 'guest'],
    liveCredentialReads: ['guest'],
  });
}, 120_000);

it("follows the guest's own choice for going on after a limit in their background Run, not the owner's", async () => {
  expect(await recoverGuestRun({ owner: 'standard', guest: 'off' })).toEqual({ groupReads: ['guest'],
    result: { status: 'failed', reason: 'continuation_disabled' } });
  expect(await recoverGuestRun({ owner: 'off', guest: 'standard' })).toEqual({ groupReads: ['guest'],
    result: { status: 'continue', input: expect.any(String), rematerialize: false } });
}, 120_000);

it.each(['withdrawn', 'not found', 'not opened'] as const)("ends a guest's Run with the reason when their access is %s and never reads the owner's group", async accessLost => {
  expect(await recoverGuestRun({ owner: 'standard', guest: 'standard' }, accessLost)).toEqual({ groupReads: [],
    result: { status: 'failed', reason: 'requester_session_not_current' } });
}, 120_000);

it("does not call a guest's access gone when their Home can't be reached", async () => {
  expect(await recoverGuestRun({ owner: 'standard', guest: 'standard' }, 'not known')).toEqual({ groupReads: [],
    result: { status: 'failed', reason: 'runtime_recovery_stale' } });
}, 120_000);

it("opens the account an encrypted guest lent for their background Run on somebody else's computer, and no other", async () => {
  const start = async (chooses: string) => (await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, { chooses })).result;
  expect(await start('work')).toMatchObject({ ok: true });
  expect(await start('backup')).toMatchObject({ ok: false, errorMessage: expect.stringMatching(/"backup".*this Run/), failureCause: { code: 'connected_account_not_lent' } });
}, 120_000);

it('refuses a previously lent subscription when the guest starts a detached Run', async () => {
  const { result } = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined,
    { chooses: 'work', subscription: true });
  expect(result).toMatchObject({ ok: false, failureCause: { code: 'connected_account_own_machine_required' } });
}, 120_000);

it("materializes the Team account an encrypted guest lent to their detached Run", async () => {
  const materialize = async (chooses: string) => (await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined,
    { chooses, team: true })).result;
  expect(await materialize(teamSelection.use.resourceId)).toMatchObject({ ok: true, env: { ANTHROPIC_API_KEY: 'synthetic-team-key' } });
  expect(await materialize('unselected-credential')).toMatchObject({ ok: false, failureCause: { code: 'connected_account_not_lent' } });
}, 120_000);

it.each(['kept', 'pressed'] as const)("uses the account brought by a plaintext guest's %s Workflow start", async kind => {
  const outcome = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, undefined, { kind });
  expect(outcome).toMatchObject({ result: { kind: 'completed', result: 'Done' }, usedLentAccount: true, groupReads: [], liveCredentialReads: [] });
}, 120_000);

it.each(['kept', 'pressed'] as const)("reopens the accounts brought by a plaintext guest's %s Workflow start", async kind => {
  const outcome = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, undefined, { kind, reopened: true });
  expect(outcome).toMatchObject({ result: { kind: 'completed', result: 'Done' }, usedLentAccount: true, groupReads: [], liveCredentialReads: [] });
}, 120_000);

it.each(['kept', 'pressed'] as const)("refuses an account missing from a plaintext guest's %s Workflow start", async kind => {
  const outcome = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, undefined, { kind, empty: true });
  expect(outcome).toMatchObject({ result: { kind: 'failed', code: 'connected_account_not_lendable',
    message: 'connected_account_not_lendable' }, groupReads: [], liveCredentialReads: [] });
}, 120_000);

it.each(['shared', 'personal', 'profile'] as const)(
  "prepares a Plain guest's first detached Workflow step on Full access with the %s choice",
  async selection => {
    const outcome = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, undefined, { kind: 'full', selection });
    if (outcome.result.kind === 'outcome_uncertain') throw new Error(JSON.stringify(outcome.result));
    expect(outcome).toMatchObject({ result: { kind: 'completed', result: 'Done' }, groupReads: selection === 'profile' ? [] : ['guest'] });
    if (selection === 'shared') {
      expect(outcome).toMatchObject({ providerBinding: { source: { kind: 'team_resource', resourceId: teamSelection.use.resourceId }, model: { id: modelId } },
        liveCredentialReads: [] });
    } else {
      expect(outcome).toMatchObject({ personalKey: 'guest-api-key', liveCredentialReads: ['guest'] });
    }
  }, 120_000,
);

it.each(['plain', 'e2ee'] as const)('uses only lent accounts when a %s kept Workflow asks to Move on', async moveOn => {
  const outcome = await recoverGuestRun({ owner: 'standard', guest: 'standard' }, undefined, undefined, { kind: 'kept', moveOn });
  expect(outcome).toMatchObject({
    result: { kind: 'completed', result: 'Done' }, admittedPreference: 'switch_then_wait', usedLentAccount: true,
    recovery: { status: 'failed', reason: 'runtime_recovery_stale' }, groupReads: [], liveCredentialReads: [], accountLists: [],
  });
}, 120_000);
