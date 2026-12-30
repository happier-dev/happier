import { installationRecipientAnswerFixture, installationRecipientFixture, installationXWingFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import axios, { AxiosError } from 'axios';
import nacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AccountSettingsSchema, ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER, ExternalActionExecutionAuthorizationV1Schema, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema,
  type ExternalActionRequestEnvelope, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createHostReviewedChildPortV1, readHostReviewedParentV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedConfigurationFactsV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { sealManagedMachinePresetContentV1, replaceManagedMachinePresetLaunchNameV1,
  createManagedMachinePresetAcquireOverrideV1, projectManagedMachinePresetForRecipientV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { computeExternalActionRequestEnvelopeDigestV1, decodeReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { AvailableAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowRunRecipientKeyEnvelopesV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1, openManagedCreationActionCodecV1, type ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createWorkflowDefinitionActions } from '@/session/actions/workflowDefinitions';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createWorkflowActionExecutor, normalizeWorkflowActionThrownError } from '@/session/actions/workflowActionExecutor';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { dispatchManagedWorkflowStart, verifyExternalActionExecutionAuthorizationCurrent } from './externalActionExecutionAuthorization';
import { encodeRequesterCredentials, updateSettings, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { configuration } from '@/configuration';
import { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { sealHistoricalPresetFixture } from '../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { fixture as nativeFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const runId = '82111111-1111-4111-8111-111111111111';
const target = { kind: 'machine' as const, machineId: 'guest', project: { machineId: 'guest', directory: '/guest/repo' } };
const managedCreation = { homeId: 'srv_home', managedId: 'managed-workflow',
  controller: { machineId: 'controller', installationId: 'controller-installation' } };
const definition = { version: 1, defaults: {
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
}, blocks: [{ kind: 'action', id: 'command', actionId: 'machines.command.run',
  input: { command: { kind: 'literal', value: 'echo guest-workflow' } } }, 'work on the guest'] };

describe('guest Workflow Run through public external Action ingress', () => {
  beforeEach(async () => {
    const profile = { id: 'home-profile', name: 'Home', serverUrl: 'https://home.example', webappUrl: 'https://home.example',
      createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact' as const,
      homeConnectionDescriptor: { v: 1 as const, homeServerIdentityId: 'srv_home', canonicalServerUrl: 'https://home.example',
        revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://home.example' }] } };
    await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
      'home-profile': profile, [configuration.activeServerId]: { ...profile, id: configuration.activeServerId },
    } }));
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ...(['plain', 'e2ee'] as const).flatMap(mode => (['direct', 'managed', 'managed-workspace-failure', 'managed-missing-parent'] as const)
      .map(transport => [mode, transport] as const)),
    ...(['plain', 'e2ee'] as const).flatMap(mode => (['managed-project-files', 'managed-project-files-override'] as const)
      .map(transport => [mode, transport] as const)),
    ['e2ee', 'managed-without-project-files'] as const,
    ...(['plain', 'e2ee'] as const).flatMap(mode => (['managed-folder-not-chosen', 'managed-no-folder'] as const)
      .map(transport => [mode, transport] as const)),
    ['plain', 'signed-saved-shared-machine'] as const,
    ['plain', 'managed-typed-refusal'] as const,
    ['plain', 'managed-relay-disconnected'] as const,
  ])('returns the actual guest admission or workspace failure (%s/%s)', async (mode, selectedTransport) => {
    const signedSaved = selectedTransport === 'signed-saved-shared-machine';
    // Saved Artifact HTTP responses contain the save owner's canonical dialect,
    // not the ingress string blocks accepted by inline Start.
    const savedDefinition = (() => {
      if (!signedSaved) return null;
      const validation = validateWorkflowDefinition(definition);
      if (!validation.valid || !validation.normalizedDefinition) throw new Error('Invalid saved Workflow fixture');
      return validation.normalizedDefinition;
    })();
    const projectFilesCase = selectedTransport === 'managed-project-files' || selectedTransport === 'managed-project-files-override';
    const withoutProjectFiles = selectedTransport === 'managed-without-project-files';
    const noFolder = selectedTransport === 'managed-folder-not-chosen' || selectedTransport === 'managed-no-folder';
    const transport = signedSaved ? 'direct' : projectFilesCase || withoutProjectFiles || noFolder ? 'managed' : selectedTransport;
    const currentness = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => currentness.close());
    const secret = new Uint8Array(32).fill(63);
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`,
      encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret } };
    const installedCredentials = signedSaved
      ? { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'machine-owner' })).toString('base64url')}.signature`, encryption: null }
      : credentials;
    const machineMaterial = mode === 'plain' ? null
      : { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
    const crypto = mode === 'plain' ? null : createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) },
    });
    const encryption: AvailableAutomationAccountEncryptionV1 = crypto
      ? { kind: 'available', material: crypto, witness: { mode: 'e2ee', version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(crypto.contentPublicKeyFingerprint) } }
      : { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } };
    const cloudProject = { ...target.project, ...(noFolder ? { machineId: 'source', directory: '~' } : {}),
      sessionPlacement: { kind: 'preset' as const, homeId: 'srv_home', presetId: 'preset',
        ...(noFolder ? {} : { projectFilesSource: { target: { serverId: 'srv_home', machineId: 'source' }, directory: '/source/repo' } }),
        ...(selectedTransport === 'managed-no-folder' ? { projectFiles: { kind: 'none' as const } } : {}),
        ...(selectedTransport === 'managed-project-files-override' ? { projectFiles: { kind: 'sync' as const, mode: 'keep_synced' as const } } : {}) } };
    const authoredProject = structuredClone(cloudProject);
    // Without a folder the Run works in the directory prepared for it on the new Machine.
    const preparedProject = { machineId: 'guest', directory: noFolder ? expect.stringContaining('session-directories') as string : '/guest/checkout',
      sessionPlacement: { kind: 'machine', target: { serverId: 'srv_home', machineId: 'guest' } } };
    const projectFilesOpens: string[] = [];
    let enterWorkspace: (() => void) | undefined;
    let releaseWorkspace: (() => void) | undefined;
    const workspaceEntered = new Promise<void>(resolve => { enterWorkspace = resolve; });
    const workspaceReleased = new Promise<void>(resolve => { releaseWorkspace = resolve; });
    let workspaceEntries = 0;
    const workspaceRefusal = {
      ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
      failureCause: { phase: 'workflow.workspace', errorClass: 'Error', errorCode: 'workspace_conflict', httpStatus: null },
    } satisfies ActionExecuteFailure;
    const ownerWriteRecipient = await (async () => {
      if (mode === 'plain') return undefined;
      const { binding } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: 'srv_home', accountId: 'account', recoverySecret: secret, randomBytes,
      });
      const recipient = projectVerifiedOtherResourceRecipientV1(binding);
      return { kind: 'other' as const, publicKey: encodeBase64(recipient.publicKey), bindingFingerprint: recipient.bindingFingerprint };
    })();
    const keyCensus = { runId, ownerAccountId: 'account', ownerAccountCurrentness: encryption.witness, encryptionMode: mode,
      access: 'owner' as const, visibleTeamId: null, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
      ...(ownerWriteRecipient ? { ownerWriteRecipient } : {}) };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'guest', accountId: 'account', origin: { kind: 'direct' }, keyCensus });
    const materialize = createWorkflowMaterializationHostV1({ credentials, serverId: 'home-profile', serverIdentityId: 'srv_home',
      serverHttpBaseUrl: 'https://home.example',
      readRoleSelection: async () => { throw new Error('Fixture has no Role selection'); },
      readLaunchProfile: async () => { throw new Error('Fixture has no launch profile'); },
      readWorkflowDefinition: async () => { throw new Error('Fixture has no nested Workflow'); },
      readHostActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
      // Installed Agent inventory and capabilities are daemon RPC/OS facts.
      // The production materialization host decides availability from them.
      callMachineAction: async ({ machineId, method }) => {
        expect(machineId).toBe('guest');
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
          protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { installed: {
            id: 'installed', identity: { pluginId: 'happier.agent.test', localId: 'test' },
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          } } },
        };
        expect(method).toBe(RPC_METHODS.CAPABILITIES_DETECT);
        return { protocolVersion: 1, results: { 'cli.installed': { ok: true, data: {
          installed: true, version: '1', latestVersion: null, update: { supported: false, command: null },
          signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
        } } } };
      },
    });
    const owner = createWorkflowRunActionOwner({ storage, resolveAccountId: async () => 'account',
      definitions: signedSaved ? createWorkflowDefinitionActions({ artifactStore: createAccountArtifactStore({
        credentials, serverIdentityId: 'srv_home', getAccountEncryptionMode: async () => 'plain',
      }) }) : { get: async () => { throw new Error('Inline fixture has no saved source'); } },
      resolveEncryption: async () => encryption,
      // Workspace preparation is an OS boundary. Admission, materialization,
      // stored encryption and replay comparison remain the production owners.
      prepareWorkspace: async ({ projectTarget }) => {
        workspaceEntries += 1;
        expect(projectTarget).toEqual(transport === 'direct' ? target.project : preparedProject);
        if (transport !== 'direct') expect(projectFilesOpens).toEqual(noFolder ? [] : ['source:attach', 'guest:sync']);
        if (transport === 'managed' || transport === 'managed-workspace-failure') {
          enterWorkspace?.();
          await workspaceReleased;
        }
        if (transport === 'managed-workspace-failure') return { ok: false, code: 'workspace_conflict' };
        if (transport === 'managed-typed-refusal') throw createActionExecuteFailureError(workspaceRefusal);
        const { sessionPlacement, ...project } = projectTarget;
        return { ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: project.directory },
          ...(sessionPlacement ? { sessionPlacement } : {}),
        } };
      },
      resolveMaterializationContext: (_args, project) => materialize(project),
    });
    const makeExecutor = (runs: typeof owner, overrides: Partial<ActionExecutorDeps> = {},
      executionCredentials: StoredCredentials = installedCredentials) => createCliActionExecutorHarness({
      token: executionCredentials.token, credentials: executionCredentials, mode, ctx: null,
      sessionId: '', serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example',
      actionsSettingsProvider: createActionSettingsProvider({ allowEnvironmentOverride: false,
        accountSettings: AccountSettingsSchema.parse({ actionsSettingsV1: { v: 1, actions: {},
          approvalWaivedSurfaces: { 'workflow.run.start': ['cli'], 'machines.command.run': ['cli'], 'session.spawn_new': ['cli'],
            'machines.managed.acquire': ['cli'] },
        } }) }),
    }, { workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs }),
      projectsOpen: async input => {
        projectFilesOpens.push(`${input.machineId}:${input.materialization.kind}`);
        if (input.machineId === 'source') expect(input).toMatchObject({ source: { kind: 'folder', path: '/source/repo' },
          materialization: { kind: 'attach' } });
        else expect(input).toMatchObject({ machineId: 'guest', materialization: { kind: 'sync' } });
        const directory = input.machineId === 'source' ? '/source/repo' : preparedProject.directory;
        return { kind: 'opened', workspace: { serverId: input.serverId, machineId: input.machineId,
          workspaceId: `${input.machineId}-workspace`, rootPath: directory }, directory, setup: 'notRequired' };
      },
      prepareHostReviewedChildren: async request => {
        if (request.actionId !== 'workflow.run.start') return null;
        try {
          return await runs.prepareStartApproval({ actionId: request.actionId,
            input: WorkflowRunStartRequestV1Schema.parse(request.input), context: request.context }, {});
        } catch (error) {
          boundaryTrace.push(error instanceof Error ? JSON.stringify({ stack: error.stack, details: Reflect.get(error, 'details') }) : String(error));
          return normalizeWorkflowActionThrownError(error);
        }
      },
      ...overrides,
    }).executor;
    const executor = makeExecutor(owner);
    // Home verification is the network trust boundary. The real receiver
    // installs the requester HTTP projection and verifies the envelope digest.
    const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(64));
    const controllerKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(65));
    const launch = { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} };
    const accountKey = deriveAccountMachineKeyFromRecoverySecret(secret);
    const contentPublicKey = nacl.box.keyPair.fromSecretKey(accountKey).publicKey;
    const presetContentDraft = { v: 1 as const, name: 'Workflow preset', launch,
      ...(withoutProjectFiles ? {} : { projectFiles: { kind: 'copy_once' as const } }),
    };
    const authored = mode === 'e2ee' ? await sealHistoricalPresetFixture({
      presetId: 'preset', mode, content: presetContentDraft, recipientCensus: [{
        account: { kind: 'account', accountId: 'account', firstName: 'Account', lastName: null, username: 'account', avatarUrl: null },
        readiness: { status: 'available', contentPublicKey: Buffer.from(contentPublicKey).toString('base64'),
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublicKey) }, envelopeStatus: 'missing',
      }], randomBytes,
    }) : sealManagedMachinePresetContentV1({ presetId: 'preset', mode, content: presetContentDraft });
    const openPreset = { presetId: 'preset', mode, ...(mode === 'e2ee' ? { accountId: 'account', accountKey } : {}) };
    const snapshot = replaceManagedMachinePresetLaunchNameV1({ ...openPreset, content: authored.content, recipients: authored.recipients,
      launchName: launch.name, reviewedFacts: ManagedConfigurationFactsV1Schema.parse({ launch, optionStatus: 'current', prerequisites: [],
        billing: { location: 'cloud', stoppedBilling: 'unknown' }, retentionCapabilities: { supportedIntents: ['delete'] },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }),
      nativeResult: { kind: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: {} } }, randomBytes });
    if (!snapshot) throw new Error('Could not seal enrolled preset snapshot');
    const presetContent = { ...authored, content: snapshot };
    const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({ ...openPreset,
      projection: projectManagedMachinePresetForRecipientV1({ content: snapshot, recipients: authored.recipients, recipientAccountId: 'account' }),
      enrollmentIdentity: { kind: 'existingUser', role: 'adopted' }, randomBytes });
    if (!presetContentOverride) throw new Error('Could not seal enrolled preset override');
    const acquisition = { selection: { kind: 'preset' as const, homeId: 'srv_home', id: 'preset', revision: 1 },
      controller: managedCreation.controller, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false, presetContentOverride };
    const enrolled = ManagedMachineV1Schema.parse({ id: managedCreation.managedId, homeId: 'srv_home', custodianAccountId: 'account',
      preset: { id: 'preset', revision: 1, contentEncryptionMode: mode }, controller: managedCreation.controller, allocation: 'bound',
      creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0, enrolledMachineId: 'guest',
      retention: acquisition.retention, wakeOnAcceptedMessage: false });
    const native = nativeFixture({ credentialPurposes: [] });
    const unavailable = async (): Promise<never> => { throw new Error('Fixture has no Connected Account credentials'); };
    const authority = createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
      purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
        selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
        projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
      }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
      createRedactionLease: () => ({ add() {}, close() {} }),
    });
    const boundaryTrace: string[] = [];
    let guestRequests = 0;
    const operations = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'account' });
    let checkedNegativeContinuations = false;
    const adapter = createDaemonManagedMachineActionAdapter({ credentials, machineId: 'controller', serverId: 'home-profile',
      serverBaseUrl: 'https://home.example', installationIdentity: {
        installationId: managedCreation.controller.installationId, privateKey: controllerKeys.secretKey },
      managedProviderOperationAuthority: authority,
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({ serverUrl: 'https://home.example',
        resolveCurrentMachineId: () => 'controller', resolveCurrentServerIdentityId: () => 'srv_home' }),
      acquireRuntimeRegistryLease: async () => ({ registry: native.runtimeRegistry, source: 'active', durableRevision: 1, release: async () => {} }),
      observeActionExecution: operations.observeExecution,
      waitForActionOperationCompletion: (...args) => operations.runner.waitForCompletion(...args),
      executeWorkflowStart: async (start, project, context, machine) => {
        expect(project).toEqual({ machineId: 'guest', directory: '~', sessionPlacement: authoredProject.sessionPlacement });
        expect(context.workflowPreparation?.project).toEqual(authoredProject);
        if (projectFilesCase || noFolder) expect(start.managedProjectFiles).toEqual({ kind: 'copy_once' });
        boundaryTrace.push('enrolled-continuation');
        const reviewedParent = readHostReviewedParentV1(context);
        boundaryTrace.push(JSON.stringify({ callbackParent: reviewedParent?.actionId,
          callbackParentRunId: reviewedParent?.input.runId,
          callbackChildPort: context.hostReviewedChild !== undefined }));
        if (!context.externalActionExecutionAuthorization) throw new Error('Missing genuine controller root');
        const dispatch = { input: start, project, serverId: 'home-profile', context,
          authorization: context.externalActionExecutionAuthorization,
          continuation: { managedId: machine.id, creationRequestId: runId, expectedIntentRevision: machine.intentRevision },
          installationId: managedCreation.controller.installationId, privateKey: controllerKeys.secretKey,
          serverHttpBaseUrl: 'https://home.example',
          ...(machineMaterial ? { encryption: { serverIdentityId: 'srv_home', material: machineMaterial }, credentials } : {}),
        };
        if (!checkedNegativeContinuations && selectedTransport === 'managed') {
          checkedNegativeContinuations = true;
          for (const changedProject of [
            { ...project, directory: '/guest/another-project' },
            { ...project, sessionPlacement: { kind: 'preset' as const, homeId: 'srv_home', presetId: 'another-preset' } },
          ]) {
            const refused = await dispatchManagedWorkflowStart({ ...dispatch, project: changedProject });
            expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false,
              errorCode: mode === 'plain' ? 'invalid_envelope' : 'invalid_encrypted_envelope' });
            expect(workspaceEntries).toBe(0);
          }
          for (const input of [
            { ...start, runId: '83111111-1111-4111-8111-111111111111' },
            { ...start, source: { kind: 'inline' as const, definition: { ...definition, blocks: ['different work'] } } },
            { ...start, managedCreation: { ...managedCreation, managedId: 'another-managed-machine' } },
          ]) {
            const refused = await dispatchManagedWorkflowStart({ ...dispatch, input: WorkflowRunStartRequestV1Schema.parse(input) });
            expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'forbidden' });
            expect(workspaceEntries).toBe(0);
          }
        }
        if (transport === 'managed-missing-parent') {
          const refused = await dispatchManagedWorkflowStart({ ...dispatch, context: undefined });
          expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
          return refused;
        }
        return dispatchManagedWorkflowStart(dispatch);
      },
    });
    const controllerStorage = createWorkflowRunStorageTestkit({ runId, machineId: 'controller' });
    const controllerOwner = createWorkflowRunActionOwner({ storage: controllerStorage, resolveAccountId: async () => 'account',
      definitions: { get: async () => { throw new Error('Inline controller source has no saved definition'); } },
      resolveEncryption: async () => encryption,
      prepareWorkspace: async () => { throw new Error('Controller preview must not prepare a workspace'); },
      resolveMaterializationContext: (_args, project) => materialize(project),
      acquireWorkflowPlacement: adapter.acquireWorkflowPlacement,
    });
    const controllerExecutor = makeExecutor(controllerOwner, { managedMachineAction: adapter, runActionOperation: operations.runActionOperation });
    let managedReceiver: ((body: unknown) => Promise<{ status: number; data: unknown }>) | undefined;
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      boundaryTrace.push(new URL(url).pathname);
      if (url.endsWith('/controller/admit')) return { status: 200, data: { machine: enrolled, presetContent, presetContentOverride, replayed: true } };
      if (url.endsWith('/controller/current') || url.endsWith('/controller/report')) return { status: 200, data: { machine: enrolled } };
      if (url.endsWith('/controller/context')) {
        const header = config?.headers?.[EXTERNAL_ACTION_REVIEWED_CHILD_HEADER];
        const proof = typeof header === 'string' ? decodeReviewedActionChildHttpProofV1(header) : null;
        // Home opens retained creation context under the reviewed acquire effect.
        if (config?.headers?.[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] !== MANAGED_ACQUIRE_ACTION_ID_V1
          || proof?.actionId !== MANAGED_ACQUIRE_ACTION_ID_V1 || proof.role !== 'acquire-workflow-placement') {
          return { status: 403, data: { error: 'permission_denied' } };
        }
        return { status: 200, data: { requestId: runId,
          enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(keys, 'guest-installation') } } };
      }
      if (url === 'https://home.example/v1/actions/workflow.run.start' && managedReceiver) {
        if (transport === 'managed-relay-disconnected') {
          throw new AxiosError('The connection closed before the relay replied', 'ECONNRESET');
        }
        return await managedReceiver(body);
      }
      expect(url).toBe('https://home.example/v1/actions/workflow.run.start/execution-authorization/verify');
      return { status: 200, data: { ok: true } };
    });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/machines/controller')) return { status: 200, data: { machine: {
        id: 'controller', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        access: { custodian: { accountId: 'account', displayName: 'Account' }, role: 'manage', resourceMode: mode, accessState: 'ready' },
      } } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account' } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
      if (signedSaved && new URL(url).pathname === '/v1/artifacts/saved-workflow') return { status: 200, data: {
        id: 'saved-workflow', ownerAccountId: 'account', access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: 'saved-workflow',
          revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved shared-Machine Workflow' } }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'workflow-definition.v1', definition: savedDefinition }) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1,
      } };
      if (new URL(url).pathname.startsWith('/v1/artifacts/')) return { status: 404, data: { error: 'Artifact not found' } };
      expect(url).toBe('https://home.example/v1/account/encryption/currentness');
      return { status: 200, data: { mode, version: 1, settingsVersion: 0,
        signingKeyFingerprint: null, contentKeyFingerprint: encryption.witness.contentKeyFingerprint, updatedAt: 1 } };
    });
    // The managed CLI supplier reads Home's capability HTTP before acquisition.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      expect(new Request(input).url).toBe('https://home.example/v1/features');
      return Response.json({ capabilities: { guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } } });
    });
    const execute = async (birth = managedCreation) => {
      const start = WorkflowRunStartRequestV1Schema.parse(signedSaved
        ? { runId, source: { kind: 'saved', definitionId: 'saved-workflow', revision: { headerVersion: 1, bodyVersion: 1 } } }
        : { runId, managedCreation: birth, source: { kind: 'inline', definition } });
      const binding = { serverIdentityId: 'srv_home', accountId: 'account', authentication: { kind: 'account' as const, tokenEpoch: 2 },
        actionId: 'workflow.run.start' as const, requestId: 'workflow-guest-request', target };
      const envelope = machineMaterial === null
        ? ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: binding.requestId, target, input: start })
        : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
          binding, input: start, material: machineMaterial, randomBytes });
      const rootAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-workflow-admission', installationRecipient: installationRecipientAnswerFixture(keys, 'guest-installation'), binding: {
        ...binding, machineId: 'guest', custodianAccountId: signedSaved ? 'machine-owner' : 'account', installationId: 'guest-installation',
        ...(signedSaved ? { workflowRequesterConfirmation: { runId,
          inputDigest: computeActionInputApprovalDigestV1(binding.actionId, start),
          requesterDisclosure: { custodianAccountId: 'machine-owner', effectiveAccessClass: 'full' } } } : {}),
        accountEncryptionMode: mode, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      } });
      let invocation: ExternalActionRequesterInvocationV1 = { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user', callerPermissionMode: 'default' };
      if (signedSaved) {
        const sourceContext: ActionExecutorContext = { actionCaller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
          callerPermissionMode: 'default', runtimeAccountId: 'account', serverIdentityId: 'srv_home' };
        sourceContext.hostReviewedChild = createHostReviewedChildPortV1({
          actionId: binding.actionId, input: start, context: sourceContext, reviewAdmitted: true,
        });
        // Project and seal the source host's review. Only the real requester
        // opener can supply the receiving ingress's reviewed parent.
        const projected = projectExternalActionRequesterInvocationV1({ actionId: binding.actionId, context: sourceContext,
          account: { accountId: 'account', serverId: 'home-profile', serverIdentityId: 'srv_home' }, target });
        if (!projected) throw new Error('Missing source requester invocation');
        invocation = projected;
      }
      const authorization = sealExternalActionRequesterAccountContextV1({ authorization: rootAuthorization,
        purpose: { kind: 'external_action' }, credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
        invocation,
        ...installationRecipientFixture(keys), randomBytes });
      const receive = async (envelope: ExternalActionRequestEnvelope, authorization: ExternalActionExecutionAuthorizationV1,
        machine: 'guest' | 'controller' = 'guest') => {
      const currentExecutor = machine === 'guest' ? executor : controllerExecutor;
      const installationId = machine === 'guest' ? 'guest-installation' : managedCreation.controller.installationId;
      const signingKeys = machine === 'guest' ? keys : controllerKeys;
      const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: binding.actionId, envelope, executionAuthorization: authorization,
        principal: { accountId: 'account', authority: 'present_user', authentication: binding.authentication },
        currentMachineId: machine, currentAccountId: signedSaved ? 'machine-owner' : 'account', currentServerId: 'home-profile',
        currentServerHttpBaseUrl: 'https://home.example', currentInstallationId: installationId,
        externalActionMachineRequestPrivateKey: signingKeys.secretKey,
        verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
          installationId, privateKey: signingKeys.secretKey, serverHttpBaseUrl: 'https://home.example' }),
        resolveEncryption: async () => machineMaterial ? { serverIdentityId: 'srv_home', material: machineMaterial } : null,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: installedCredentials }), executor: currentExecutor,
        prepareRequesterAccountContext: async request => {
          const prepared = await prepareRequesterAccountActionContext({ authorization: request.authorization,
          purpose: { kind: 'external_action' }, machineId: machine, installationId,
          installationPrivateKey: signingKeys.secretKey, serverId: 'home-profile', serverIdentityId: 'srv_home',
          serverHttpBaseUrl: 'https://home.example', ownCredentials: installedCredentials, isCurrent: async () => true,
          createExecutor: requester => {
            if (!signedSaved) return currentExecutor;
            expect(requester.credentials.token).toBe(credentials.token);
            expect(requester.credentials.token).not.toBe(installedCredentials.token);
            return makeExecutor(owner, {}, requester.credentials);
          } });
          if (signedSaved) expect(prepared?.invocation?.reviewedParent).toEqual({ actionId: binding.actionId, input: start });
          return prepared;
        },
      });
      if (result.kind !== 'response') return result;
      return result.response;
      };
      if (transport !== 'direct') {
        const controllerTarget = { kind: 'machine' as const, machineId: 'controller', project: {
          ...cloudProject, machineId: 'controller',
        } };
        const parentStart = WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'inline', definition } });
        const parentBinding = { ...binding, target: controllerTarget };
        const workflowPreparation = { project: cloudProject, acquisition };
        const parentEnvelope = machineMaterial === null
          ? ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: binding.requestId, target: controllerTarget,
            input: parentStart, workflowPreparation })
          : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            binding: parentBinding, input: parentStart, workflowPreparation, material: machineMaterial, randomBytes });
        const parentRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-controller-root', installationRecipient: installationRecipientAnswerFixture(keys, managedCreation.controller.installationId), binding: {
          ...rootAuthorization.binding, machineId: 'controller', installationId: managedCreation.controller.installationId, target: controllerTarget,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(parentEnvelope),
        } });
        const parent = sealExternalActionRequesterAccountContextV1({ authorization: parentRoot,
          purpose: { kind: 'external_action' }, credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
          invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user', callerPermissionMode: 'default' },
          ...installationRecipientFixture(controllerKeys), randomBytes });
        managedReceiver = async body => {
          guestRequests += 1;
          const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          const child = ExternalActionExecutionAuthorizationV1Schema.parse({ ...rootAuthorization, token: 'home-enrolled-child', binding: {
            ...rootAuthorization.binding, target: carrier.envelope.target, requestId: carrier.envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(carrier.envelope),
            managedContinuation: { ...carrier.managedContinuation,
              controller: managedCreation.controller, acquireRequestEnvelopeDigest: parent.binding.requestEnvelopeDigest },
          } });
          const opened = openManagedCreationActionCodecV1({ authorization: child, envelope: carrier.envelope, includeInvocation: true,
            machineId: 'guest', installationId: 'guest-installation', serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keys.secretKey) });
          boundaryTrace.push(JSON.stringify({ decodedParent: opened?.reviewedParent?.actionId,
            decodedParentRunId: opened?.reviewedParent?.input && typeof opened.reviewedParent.input === 'object'
              ? Reflect.get(opened.reviewedParent.input, 'runId') : undefined,
          }));
          const response = await receive(carrier.envelope, child);
          if ('kind' in response) {
            if (response.kind !== 'invalid_request') throw new Error(JSON.stringify(response));
            const error = projectExternalActionHttpError(response.errorCode, response.requestId);
            return { status: error.statusCode, data: error.payload };
          }
          return { status: 200, data: response };
        };
        const response = await receive(parentEnvelope, parent, 'controller');
        if ('kind' in response) throw new Error(JSON.stringify(response));
        if (response.v === 2 && parentEnvelope.v === 2 && machineMaterial) return openExternalActionResponseV2({
          envelope: response, request: parentEnvelope, binding: parentBinding, material: machineMaterial });
        if (response.v !== 1) throw new Error('Unexpected controller response encryption');
        return response.execution;
      }
      const response = await receive(envelope, authorization);
      if ('kind' in response) throw new Error(JSON.stringify(response));
      if (response.v === 2 && envelope.v === 2 && machineMaterial) return openExternalActionResponseV2({
        envelope: response, request: envelope, binding, material: machineMaterial,
      });
      if (response.v !== 1) throw new Error('Unexpected response encryption');
      return response.execution;
    };
    let settled = false;
    const pending = execute().finally(() => { settled = true; });
    if (transport === 'managed' || transport === 'managed-workspace-failure') {
      const earlyResult = await Promise.race([workspaceEntered.then(() => null), pending]);
      expect(earlyResult, JSON.stringify({ earlyResult, boundaryTrace })).toBeNull();
      // The real operation runner must still be waiting for the guest OS effect.
      expect(settled).toBe(false);
      releaseWorkspace?.();
    }
    const created = await pending;
    if (transport === 'managed-typed-refusal') {
      expect(created).toMatchObject({ ok: false, errorCode: workspaceRefusal.errorCode,
        effectAttempted: workspaceRefusal.effectAttempted, failureCause: workspaceRefusal.failureCause,
        requestId: 'workflow-guest-request' });
      const acquire = operations.store.list({ accountId: 'account', machineId: 'controller' }).items
        .find(operation => operation.actionId === MANAGED_ACQUIRE_ACTION_ID_V1);
      expect(acquire).toMatchObject({ state: 'failed', error: {
        errorCode: workspaceRefusal.errorCode,
        effectAttempted: workspaceRefusal.effectAttempted, failureCause: workspaceRefusal.failureCause,
      } });
      expect(await execute()).toEqual(created);
      expect(workspaceEntries).toBe(1);
      expect(guestRequests).toBe(1);
      expect(storage.calls.some(operation => operation.operation === 'admit')).toBe(false);
      return;
    }
    if (transport === 'managed-relay-disconnected') {
      expect(created).toMatchObject({
        ok: false, errorCode: 'target_unavailable', requestId: 'workflow-guest-request',
        failureCause: { phase: 'managed_child.http', errorClass: 'AxiosError', errorCode: 'ECONNRESET', httpStatus: null },
      });
      expect(created).not.toHaveProperty('effectAttempted');
      expect(workspaceEntries).toBe(0);
      expect(storage.calls.some(operation => operation.operation === 'admit')).toBe(false);
      return;
    }
    if (transport === 'managed-missing-parent') {
      // Standalone preparation supplies no inherited consent or accepted Run.
      expect(created, JSON.stringify(created)).toMatchObject({ ok: false });
      expect(storage.calls.some(operation => operation.operation === 'admit')).toBe(false);
      expect(guestRequests).toBe(0);
      expect(native.effects()).toBe(0);
      return;
    }
    if (transport === 'managed-workspace-failure') {
      expect(created, JSON.stringify(created)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
        details: { errorCode: 'workspace_conflict' } });
      const failedWorkspaces = workspaceEntries;
      const failedGuestRequests = guestRequests;
      const replayedFailure = await execute();
      expect(replayedFailure, JSON.stringify({ created, replayedFailure })).toEqual(created);
      expect(workspaceEntries).toBe(failedWorkspaces);
      expect(guestRequests).toBe(failedGuestRequests);
      expect(storage.calls.some(operation => operation.operation === 'admit')).toBe(false);
      expect(native.effects()).toBe(0);
      return;
    }
    expect(created, JSON.stringify({ created, boundaryTrace, storageCalls: storage.calls })).toMatchObject({ ok: true, result: { admission: 'created' } });
    expect(storage.calls.find(operation => operation.operation === 'admit')).toMatchObject({ machineId: 'guest',
      ...(signedSaved ? { sourceArtifactId: 'saved-workflow' } : { managedCreation }) });
    if (signedSaved) {
      expect(storage.run()).toMatchObject({ id: runId, ownerAccountId: 'account', machineId: 'guest' });
      const stored = storage.acceptedEnvelope();
      if (!stored) throw new Error('Missing accepted saved Workflow');
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account', runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(stored) });
      expect(opened).toMatchObject({ kind: 'available', content: { source: { kind: 'saved', definitionId: 'saved-workflow',
        revision: { headerVersion: 1, bodyVersion: 1 } } } });
    }
    if (transport === 'managed') {
      const admitted = storage.calls.find(operation => operation.operation === 'admit');
      if (!admitted || admitted.operation !== 'admit') throw new Error('Missing accepted Workflow');
      const envelopes = WorkflowRunRecipientKeyEnvelopesV1Schema.parse(admitted.recipientKeyEnvelopes);
      const ownerEnvelope = envelopes.find(row => row.recipientAccountId === 'account')?.encryptedDataKey ?? null;
      const key = await resolveWorkflowRunDataKeyV1({ encryption,
        census: { ...keyCensus, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope } });
      if (key.kind !== 'available') throw new Error('Missing accepted Workflow key');
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...key.encryption.runCrypto,
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account', runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(String(storage.acceptedEnvelope())) });
      if (opened.kind !== 'available') throw new Error('Could not open the accepted Workflow');
      expect(opened.content.workspaceTarget.sessionPlacement).toEqual(preparedProject.sessionPlacement);
      expect(opened.content.workspaceTarget.project).toMatchObject({ machineId: 'guest', directory: preparedProject.directory });
      expect(opened.content.workspaceTarget.projectFiles).toBeUndefined();
    }
    const preparedWorkspaces = workspaceEntries;
    const dispatchedGuests = guestRequests;
    const existing = await execute();
    if (transport === 'managed') {
      // The same host operation replays its captured guest outcome, without
      // dispatching the guest or preparing its workspace a second time.
      expect(existing, JSON.stringify(existing)).toEqual(created);
      expect(workspaceEntries).toBe(preparedWorkspaces);
      expect(guestRequests).toBe(dispatchedGuests);
    } else {
      expect(existing, JSON.stringify(existing)).toMatchObject({ ok: true, result: { admission: 'existing' } });
    }
    if (transport === 'direct' && !signedSaved) expect(await execute({ ...managedCreation, managedId: 'different-managed-creation' })).toMatchObject({
      ok: false, errorCode: 'currentness_conflict',
    });
    expect(storage.calls.filter(operation => operation.operation === 'admit')).toHaveLength(1);
    expect(native.effects()).toBe(0);
  });
});
