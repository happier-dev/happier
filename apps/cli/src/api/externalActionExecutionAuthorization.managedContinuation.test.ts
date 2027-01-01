import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationRecipientFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { ASK_ME_APPROVAL_PROFILE_ID, readSessionApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { commitReceivedStart } from '@/session/creation/teamAsk.testkit';
import { answerOtherComputerSignIn } from '@/testkit/http/otherComputerSignIn';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema, ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { dispatchLocalManagedMachineSetup, dispatchLocalManagedMachineAdminAccess, dispatchManagedMachineSetup, dispatchManagedMachineSetupPlan, dispatchManagedSessionStart, dispatchManagedMachineAdminAccess, isReviewedMachineSetupPlanChild,
    dispatchLocalManagedMachineAgentIsolation, dispatchManagedMachineAgentIsolation, createExternalActionMachineRpcExecution } from './externalActionExecutionAuthorization';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectApiTokenSessionSpawnAdmissionV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { encodeRequesterCredentials, updateSettings, writeStoredCredentialsForServerId, readStoredCredentialsForServerId,
    removeStoredCredentialsForServerId, readStoredCredentials, sameStoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { withCliApiToken } from '@/auth/cliApiToken';
import { createRequesterSessionCredentialCustody, readRequesterSessionCredentialsForChild } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { admitSessionSpawnNewActionInputV2, isSessionSpawnNewHomeActionInputV2, SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { projectSessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionRequesterHttpAuthorization } from './externalActionExecutionAuthorization';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ManagedAcquireInputV1Schema, MachineSetupApplyInputV1Schema, MachineSetupPlanResultV1Schema, readMachineSetupPlanChildInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AccountSettingsV2HistoryListResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectNativeJsonValueForTransport, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ApiMachineClient } from '@/api/apiMachine';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { prepareInstalledRequesterAccountActionContext, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { openManagedCreationActionCodecV1, sealManagedCreationActionCodecV1, type ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { AccountSettingsSchema } from '@happier-dev/protocol';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { projectSessionActionOriginContextV1 } from '@happier-dev/protocol/actions';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { HostReviewedParentV1Schema } from '@happier-dev/protocol/actions/actionExecutor';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { fixture as createNativeProvisioner } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { ManagedMachinePresetGetResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { projectDeploymentPreparationAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ManagedConfigurationFactsV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { createManagedMachinePresetAcquireOverrideV1, projectManagedMachinePresetForRecipientV1,
    replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import * as installationStore from '@/daemon/identity/store';
import { createMachineSetupPlanAction } from '@/machines/setup/machineSetupAction';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { AgentStartSessionCallerV1Schema } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { invokeHostReviewedChildV1, readHostAdmittedReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { BOT_TEMPLATE_SETUP_APPLY_ROLE_V1 } from '@happier-dev/protocol/bots/templates/botTemplateActionIdsV1';
import { prepareManagedMachineSetupApplyInput, projectManagedOpaqueSetupSourcesV1 } from '@happier-dev/cli-common/machines/managed';
import { type SocketRpcContent } from '@happier-dev/sync-client';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const keyPair = installationKeyPairFixture(new Uint8Array(32).fill(8));
const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(9) };
const predecessorPublicKey = nacl.box.keyPair.fromSecretKey(material.machineKey).publicKey;
const predecessorCredentials = { token: 'requester-token', encryption: { ...material, publicKey: predecessorPublicKey } };

function answerPredecessorCurrentness() {
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material, dataKeyPublicKey: predecessorPublicKey });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        expect(url).toBe('https://home.example/v1/account/encryption/currentness');
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', settingsVersion: 0,
            contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) }) };
    });
}

const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root-proof', binding: {
    serverIdentityId: 'srv_home', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 2 },
    actionId: 'machines.managed.acquire', requestId: 'creation', requestEnvelopeDigest: 'a'.repeat(43),
    machineId: 'controller', custodianAccountId: 'account', installationId: 'installation', target: { kind: 'machine', machineId: 'controller' },
    accountEncryptionMode: 'e2ee',
} });
const predecessorEncryption = { serverIdentityId: root.binding.serverIdentityId, material };
const input = { executionTarget: { serverId: 'home-profile', machineId: 'guest' }, directory: { kind: 'managed' as const },
    agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.agent', localId: 'coding' } },
    initialInput: { text: 'private instructions' } };
const continuation = { managedId: 'managed', creationRequestId: 'creation', expectedIntentRevision: 3 };

function prepareEnrolledPresetFixture() {
    const presetId = 'docker-preset';
    const controller = { machineId: 'controller', installationId: 'installation' };
    const launch = { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} };
    const retention = { kind: 'until-delete' as const };
    const enrollmentIdentity = { kind: 'existingUser', role: 'adopted' } as const;
    const projectFiles = { kind: 'none' } as const;
    const authored = sealManagedMachinePresetContentV1({ presetId, mode: 'plain', content: { v: 1, name: 'guest', launch, projectFiles } });
    const reviewedFacts = ManagedConfigurationFactsV1Schema.parse({ launch, optionStatus: 'current', prerequisites: [],
        billing: { location: 'cloud', stoppedBilling: 'unknown' }, retentionCapabilities: { supportedIntents: ['delete'] }, retention,
        wakeOnAcceptedMessage: false });
    const content = replaceManagedMachinePresetLaunchNameV1({ presetId, mode: 'plain', content: authored.content,
        launchName: launch.name, reviewedFacts, nativeResult: { kind: 'bound', resource: {
            contributionRef: launch.provider, schemaVersion: 1, value: {},
        } } });
    if (!content) throw new Error('Expected the enrolled Preset snapshot');
    const presetContent = { ...authored, content };
    const presetContentOverride = createManagedMachinePresetAcquireOverrideV1({ presetId, mode: 'plain', enrollmentIdentity,
        projection: projectManagedMachinePresetForRecipientV1({ content, recipients: authored.recipients, recipientAccountId: 'account' }) });
    if (!presetContentOverride) throw new Error('Expected the enrolled Preset projection');
    const machine = { id: continuation.managedId, homeId: 'srv_home', custodianAccountId: 'account',
        preset: { id: presetId, revision: 1, contentEncryptionMode: 'plain' }, controller, allocation: 'bound',
        creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: continuation.expectedIntentRevision,
        enrolledMachineId: 'guest', retention, wakeOnAcceptedMessage: false };
    const acquisition = { selection: { kind: 'preset', homeId: machine.homeId, id: presetId, revision: 1 }, controller,
        retention, wakeOnAcceptedMessage: false, presetContentOverride };
    const publicRead = { machine, presetContent: projectManagedMachinePresetForRecipientV1({
        content, recipients: authored.recipients, recipientAccountId: 'account' }) };
    const saved = ManagedMachinePresetGetResultV1Schema.parse({ kind: 'found', preset: { id: presetId, homeId: machine.homeId, revision: 1,
        owner: { kind: 'account', accountId: 'account' }, contentEncryptionMode: 'plain', ...presetContent } });
    return { acquisition, publicRead, saved, admission: { machine, presetContent, presetContentOverride, replayed: true } };
}

describe('managed continuation through the ordinary public Action transport', () => {
    beforeEach(async () => {
        // Each case keeps one profile for this Home: a second one makes a pinned Home ambiguous.
        const activeServerId: string = configuration.activeServerId;
        await updateSettings(settings => ({ ...settings, servers: {
            ...Object.fromEntries(Object.entries(settings.servers ?? {}).filter(([id]) => id !== activeServerId)),
            'home-profile': { id: 'home-profile', name: 'Home', serverUrl: 'https://home.example', webappUrl: 'https://home.example',
                createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
                homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: 'https://home.example',
                    revision: 1, endpoints: [{ kind: 'https', url: 'https://home.example' }] } },
        } }));
    });
    afterEach(() => vi.restoreAllMocks());

    it.each(['own', 'account-owned-source', 'foreign', 'foreign-surface-stamp', 'foreign-session-stamp', 'undeclared'] as const)(
        'inherits a managed creation review only from its original requester (%s)', async custody => {
        const currentness = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => currentness.close());
        const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`, encryption: null };
        const machine = new ApiMachineClient(credentials.token, { id: 'guest', encryptionMode: 'plain', metadataVersion: 0,
            daemonState: null, daemonStateVersion: 0, metadata: { host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/users/worker', happyHomeDir: '/users/worker/.happier',
                setup: { version: 1, revision: 3, sources: [{ kind: 'direct', setup: {} }], exclusions: [] } } });
        Reflect.set(machine, 'socket', createApiSessionSocketStub({ connected: true }));
        const artifacts: string[] = [];
        const askRequests: unknown[] = [];
        const executor = createCliActionExecutorHarness({ token: credentials.token, credentials, mode: 'plain', ctx: null,
            sessionId: '', serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example',
            actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({
                actionsSettingsV1: { v: 1, actions: { 'machines.setup.plan': { approvalRequiredSurfaces: ['ui'] } } },
            }) }),
        }, { machineSetupPlan: createMachineSetupPlanAction({ apiMachine: machine, homeId: 'srv_home', machineId: 'guest' }),
            // Approval Artifact storage is an external boundary; policy, native
            // custody, issuer and the receiving Setup implementation remain real.
            approvalsCreate: async ({ request }) => { artifacts.push(request.actionId); askRequests.push(request); return { artifactId: 'child-ask' }; },
        }).executor;
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account' } };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
            if (url.endsWith('/v2/account/settings/history')) return { status: 200,
                data: AccountSettingsV2HistoryListResponseSchema.parse({ snapshots: [] }) };
            expect(url).toBe('https://home.example/v1/account/encryption/currentness');
            return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 0,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        });
        vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { ok: true } });
        // Model the SOURCE-signed packet at the Home/network boundary. A
        // foreign plain SOURCE can lie about both parent custody and input;
        // neither assertion is authority for the guest's own Account.
        const parent = { ...root, binding: { ...root.binding, accountEncryptionMode: 'plain' as const } };
        const target = { kind: 'machine' as const, machineId: 'guest' };
        const planInput = getActionSpec('machines.setup.plan').inputSchema.parse({ homeId: 'srv_home', machineId: 'guest' });
        // Only a preset creation carries setup, and its private content never reaches the public review.
        // A one-off creation declares no setup child, so its review can't cover one.
        const reviewedController = custody === 'account-owned-source' ? {} : { controller: { machineId: 'controller', installationId: 'installation' } };
        const creation = { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
        const reviewedParent = HostReviewedParentV1Schema.parse({ actionId: 'machines.managed.acquire', input: ManagedAcquireInputV1Schema.parse(custody === 'undeclared'
            ? { enrollmentIdentity: { kind: 'existingUser', role: 'adopted' }, selection: { kind: 'one-off', homeId: 'srv_home',
                launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} }, ...reviewedController, ...creation } }
            : { selection: { kind: 'preset', homeId: 'srv_home', id: custody === 'foreign' ? 'substituted' : 'reviewed', revision: 1 },
                ...reviewedController, ...creation }) });
        const envelope = sealManagedCreationActionCodecV1({ authorization: parent, actionId: 'machines.setup.plan', continuation,
            ...(custody.startsWith('foreign') ? {} : { reviewedParent }),
            // Every stamp in this box is the SOURCE's claim about the guest Account.
            invocation: { caller: { kind: 'host' }, surface: custody === 'foreign-surface-stamp' ? 'cli' : 'ui', authority: 'present_user',
                ...(custody === 'foreign-session-stamp' ? { defaultSessionId: 'guest-account-session' } : {}),
                ...(custody === 'foreign' ? { reviewedParent, presentUserConfirmation: { actionId: 'machines.setup.plan',
                    inputDigest: computeActionInputApprovalDigestV1('machines.setup.plan', planInput),
                    requestId: 'creation', accountId: 'account', serverId: 'srv_home', target } } : {}) },
            envelope: ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'creation', target,
                input: planInput }),
            recipient: { machineId: 'guest', ...installationRecipientAnswerFixture(keyPair, 'guest-installation') },
            kem: installationXWingFixture(keyPair.secretKey).kem, randomBytes: nacl.randomBytes });
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...parent, binding: { ...parent.binding,
            actionId: 'machines.setup.plan', target, machineId: 'guest', installationId: 'guest-installation',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            managedContinuation: { ...continuation, ...(custody === 'account-owned-source' ? {} : { controller: { machineId: 'controller', installationId: 'installation' } }),
                acquireRequestEnvelopeDigest: parent.binding.requestEnvelopeDigest } } });
        const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'machines.setup.plan', envelope, executionAuthorization: authorization,
            principal: { accountId: 'account', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 2 } },
            currentMachineId: 'guest', currentAccountId: 'account', currentServerId: 'home-profile', currentServerHttpBaseUrl: 'https://home.example',
            currentInstallationId: 'guest-installation', externalActionMachineRequestPrivateKey: keyPair.secretKey,
            verifyExecutionAuthorization: async () => true, resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
            prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
                purpose: { kind: 'external_action' }, machineId: 'guest', installationId: 'guest-installation',
                installationPrivateKey: keyPair.secretKey, serverId: 'home-profile', serverIdentityId: 'srv_home',
                serverHttpBaseUrl: 'https://home.example', ownCredentials: credentials, isCurrent: async () => true, createExecutor: () => executor }),
        });
        if (custody === 'account-owned-source') {
            // The native SOURCE codec requires its parent controller pair.
            // Account-owned creation uses the existing local Account origin.
            expect(result).toMatchObject({ kind: 'invalid_request', errorCode: 'invalid_envelope' });
            expect(artifacts).toEqual([]);
            return;
        }
        // Without an inherited review the person who pressed the App button reviews this child in place.
        // It never runs first, and it leaves no waiting Ask behind.
        expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response', response: { execution: custody === 'own'
            ? { ok: true, result: { desiredRevision: 3 } }
            : { ok: false, errorCode: 'action_interactive_review_required', effectAttempted: false } } });
        expect(artifacts).toEqual([]);
        // A named requesting Session opens the delegated decision path, which an
        // Ask without one refuses; another Account's packet cannot choose it.
        expect(JSON.stringify(askRequests)).not.toContain('guest-account-session');
    });

    it.each([
        { actionId: 'machines.setup.plan', mode: 'e2ee', foreign: true },
        { actionId: 'session.spawn_new', mode: 'e2ee', foreign: true },
        { actionId: 'session.spawn_new', mode: 'plain', foreign: false, presetSurface: 'ui' },
        { actionId: 'session.spawn_new', mode: 'plain', foreign: false, presetSurface: 'ui', missingAgent: true },
        { actionId: 'session.spawn_new', mode: 'plain', foreign: false, presetSurface: 'ui', noPlacement: true },
        { actionId: 'session.spawn_new', mode: 'plain', foreign: false, presetSurface: 'ui', changedStart: true },
        { actionId: 'session.spawn_new', mode: 'plain', foreign: false, presetSurface: 'cli' },
        { actionId: 'session.spawn_new', mode: 'plain', foreign: false, presetSurface: 'mcp' },
        { actionId: 'session.spawn_new', mode: 'plain', foreign: false, presetSurface: 'agent' },
        { actionId: 'machines.setup.plan', mode: 'e2ee', foreign: false },
        { actionId: 'machines.setup.plan', mode: 'plain', foreign: false },
        { actionId: 'machines.setup.plan', mode: 'e2ee', foreign: false, workflowRoot: true },
        { actionId: 'machines.setup.plan', mode: 'plain', foreign: false, workflowRoot: true },
    ] as const)('receives a $actionId child with $mode custody (foreign=$foreign, Workflow=$workflowRoot, Preset=$presetSurface, missing Agent=$missingAgent, changed Start=$changedStart, no placement=$noPlacement)', async testCase => {
        const { actionId, mode, foreign } = testCase;
        const presetSurface = 'presetSurface' in testCase ? testCase.presetSurface : undefined;
        const unreviewedHost = presetSurface === 'cli' || presetSurface === 'mcp';
        const unreviewed = unreviewedHost || presetSurface === 'agent';
        const missingAgent = 'missingAgent' in testCase;
        const changedStart = 'changedStart' in testCase;
        const installReviewed = missingAgent && presetSurface === 'ui';
        const fixture = presetSurface ? prepareEnrolledPresetFixture() : null;
        const installAction = SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action;
        const sessionActionOrigin = presetSurface === 'agent' ? SessionActionRpcOriginV1Schema.parse({
            v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'agent-turn', callerPermissionMode: 'yolo',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
            agentStartAdmission: { workDepth: 1 }, requestId: 'creation',
        }) : undefined;
        const authentication = { kind: unreviewedHost ? 'terminal' as const : 'account' as const, tokenEpoch: 2 };
        const authority = presetSurface && presetSurface !== 'ui' ? 'account_automation' as const : 'present_user' as const;
        const currentness = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => currentness.close());
        const secret = new Uint8Array(32).fill(61);
        const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`,
            encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret } };
        const parent = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding, authentication,
            custodianAccountId: foreign ? 'company' : 'account', accountEncryptionMode: mode,
            ...(sessionActionOrigin ? { sessionActionOrigin, sessionActionSource: { machineId: 'agent-host', installationId: 'agent-installation' } } : {}),
            ...('workflowRoot' in testCase ? { actionId: 'workflow.run.start', requestId: 'workflow-request',
                target: { kind: 'machine', machineId: 'controller', project: { machineId: 'controller', directory: '/repo' } } } : {}) } });
        const ownMaterial = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(secret) };
        const contentKeyFingerprint = mode === 'plain' ? null
            : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: mode,
                    material: { type: 'legacy', secret } }).contentPublicKeyFingerprint);
        const purposeCatalog = sealConnectedAccountCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode,
            material: mode === 'plain' ? null : { type: 'legacy', secret },
            record: { key: 'purposes', value: { v: 1, bindings: [] } } });
        const guest = new ApiMachineClient(credentials.token, { id: 'guest', encryptionMode: 'plain', metadataVersion: 0,
            daemonState: null, daemonStateVersion: 0, metadata: { host: 'worker', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/users/worker', happyHomeDir: '/users/worker/.happier', setup: { version: 1, revision: 3,
                    sources: [{ kind: 'direct', setup: {} }], exclusions: [] } } });
        // Socket.IO connectivity is the genuine system boundary; metadata and
        // its setup projection remain owned by the real ApiMachineClient.
        Reflect.set(guest, 'socket', createApiSessionSocketStub({ connected: true }));
        expect(await guest.getMachineSetupDesiredSnapshot()).toMatchObject({ status: 'ready' });
        const setupExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            machineSetupPlan: createMachineSetupPlanAction({ homeId: 'srv_home', machineId: 'guest', apiMachine: guest }) });
        const preparedDirectories: unknown[] = [];
        const asks: string[] = [];
        const installs: string[] = [];
        const spawnExecutor = createCliActionExecutorHarness({ token: credentials.token, credentials,
            ...(presetSurface ? { actionsSettingsProvider: createActionSettingsProvider({
                accountSettings: AccountSettingsSchema.parse({
                    actionsSettingsV1: { v: 1,
                        actions: missingAgent
                            ? { [installAction]: { approvalRequiredSurfaces: ['ui'] } }
                            : { 'session.spawn_new': { approvalRequiredSurfaces: ['ui', 'cli', 'mcp', 'agent'] } },
                    },
                }),
            }) } : {}),
            ...(mode === 'plain' ? { mode: 'plain' as const, ctx: null }
                : { mode: 'e2ee' as const, ctx: { encryptionVariant: 'legacy' as const, encryptionKey: secret } }), sessionId: '', serverId: 'home-profile', serverIdentityId: 'srv_home',
            serverHttpBaseUrl: 'https://home.example', sessionSpawnDirectTargetTransport: { machineId: 'guest',
                readMachineMetadataSnapshot: () => guest.getMachineMetadataSnapshot(),
                // The actual directory/Agent process boundary is unavailable in
                // this test; all Session authoring and Action admission is real.
                prepare: async request => {
                    preparedDirectories.push(request.directory);
                    return missingAgent
                        ? { ok: true, directory: '/managed/project', directoryKind: 'managed', directoryCreationRequired: false, checkout: null }
                        : { ok: false, code: 'invalid_directory' };
                },
                spawnedSession: { spawn: async () => {
                    if (!installReviewed) throw new Error('Unexpected native spawn');
                    return { type: 'success', sessionId: 'created', sessionCreationOutcome: {
                        disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] },
                    } };
                },
                    resolveSpawnSessionByNonce: async () => { throw new Error('Unexpected native spawn lookup'); } } } }, {
            // The asking Session's own record is Home storage; it names no approval profile.
            ...(sessionActionOrigin ? { readActionApprovalProfileId: async () => undefined,
                resolveAgentStartContext: async () => ({ caller: AgentStartSessionCallerV1Schema.parse(sessionActionOrigin.caller),
                    baseline: { machineId: 'agent-host', directory: '/workspace' }, ledSubtreeSessionIds: [], roles: {},
                    workDepthLimit: 4, callerPermissionCeiling: 'yolo' as const }) } : {}),
            ...(missingAgent ? {
                // A missing executable comes from the Machine's inventory transport.
                machinesAgentsList: async () => ({ items: [{
                    agentId: 'codex', title: 'Codex', installed: false, version: null, latestVersion: null,
                    update: { supported: false, command: null },
                    signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true },
                    install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
                }] }),
                machineAgentInstallStart: async ({ agentId, consent }) => {
                    expect(consent).toEqual({ vendorRecipe: true });
                    installs.push(agentId);
                    return { ok: true, jobId: 'install-job' };
                },
                machineAgentInstallRead: async () => ({ ok: true, events: [], steps: [], progress: [], nextCursor: 0,
                    done: true, outcome: { kind: 'succeeded', version: '1.0.0' } }),
            } : {}),
        }).executor;
        const executor = actionId === 'machines.setup.plan' ? setupExecutor : spawnExecutor;
        const homeDefaultsRequest = bindHomeDomainActionHttpRequestV1('home.governance.get', { projection: 'session_defaults' });
        const accountRequests = vi.spyOn(axios, 'request').mockImplementation(async request => {
            if (request.url === `https://home.example${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`) {
                return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
            }
            expect(request.url).toBe(`https://home.example${homeDefaultsRequest.path}`);
            expect(request.method).toBe(homeDefaultsRequest.method);
            expect(request.data).toEqual(homeDefaultsRequest.body);
            return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
        });
        const read = vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (fixture && url.endsWith('/v1/machines/controller')) return { status: 200, data: { machine: {
                id: 'controller', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
                access: { custodian: { accountId: 'account', displayName: 'Controller' }, role: 'manage', resourceMode: mode, accessState: 'ready' },
            } } };
            if (sessionActionOrigin && url.includes('/v2/sessions/agent-session')) return { status: 404, data: { error: 'not_found' } };
            if (sessionActionOrigin && url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
            if (sessionActionOrigin && /\/v2\/sessions(?:\/archived)?\?/u.test(url)) return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
            if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account' } };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
            if (url.endsWith('/v1/account/entity-rows/connected-accounts/purposes')) return { status: 200,
                data: { status: 'present', revision: 1, content: purposeCatalog } };
            expect(url).toBe('https://home.example/v1/account/encryption/currentness');
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode, version: 1,
                settingsVersion: 0, contentKeyFingerprint, updatedAt: 1 }) };
        });
        const keys: Uint8Array[] = [];
        const receivedInputs: unknown[] = [];
        let preparedAccount: string | undefined;
        let receiverResult: unknown;
        let boundaryFailure: string | undefined;
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (url.endsWith('/verify')) return { status: 200, data: { ok: true } };
            // Home storage records the Ask and then refuses it, so no answer can start anything.
            if (fixture && url.endsWith('/v2/sessions/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
            if (fixture && url.endsWith('/v1/artifacts/read')) return artifactReadResponse(body, () => null);
            if (fixture && url.endsWith('/v1/artifacts')) {
                const stored = JSON.stringify(decodePlainArtifactStoredContent(String(readCarrierMutation(body).body))).replaceAll('\\', '');
                asks.push(/"actionId":"([^"]+)"/u.exec(stored)?.[1] ?? 'unreadable');
                return { status: 503, data: { error: 'unavailable' } };
            }
            // The owner's saved Preset, which a Start without a person's review reads for its authorship.
            if (fixture && url.endsWith('/v1/machines/presets/get')) return { status: 200, data: fixture.saved };
            if (fixture && url.endsWith('/controller/admit')) return { status: 200, data: fixture.admission };
            if (fixture && url.endsWith('/v1/machines/managed/actions/get')) return { status: 200, data: fixture.publicRead };
            if (fixture && url.endsWith('/controller/current')) return { status: 200, data: { machine: fixture.admission.machine } };
            if (url.endsWith('/controller/context')) return { status: 200, data: { requestId: 'creation',
                enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(keyPair, 'guest-installation') } } };
            expect(url).toBe(`https://home.example/v1/actions/${actionId}`);
            try {
            const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...parent, token: 'home-child-root', installationRecipient: installationRecipientAnswerFixture(keyPair, 'guest-installation'), binding: {
                ...parent.binding, custodianAccountId: 'account', accountEncryptionMode: mode, actionId, machineId: 'guest', installationId: 'guest-installation', target: carrier.envelope.target,
                requestId: carrier.envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(carrier.envelope),
                managedContinuation: { ...continuation, controller: { machineId: 'controller', installationId: 'installation' },
                    acquireRequestEnvelopeDigest: parent.binding.requestEnvelopeDigest } } });
            const codec = openManagedCreationActionCodecV1({ authorization, envelope: carrier.envelope, machineId: 'guest',
                installationId: 'guest-installation', serverIdentityId: 'srv_home', installationXWing: installationXWingFixture(keyPair.secretKey), includeInvocation: true });
            if (carrier.envelope.managedCreationCodec || !presetSurface) expect(codec).not.toBeNull();
            if (presetSurface) {
                expect(codec?.reviewedParent?.actionId).toBe(presetSurface === 'ui' ? 'machines.managed.acquire' : undefined);
                expect(codec?.sessionCreationTag).toBeUndefined();
            }
            if (foreign) {
                expect(codec?.material).not.toBeNull();
                if (!codec?.material) throw new Error('Foreign child requires its established codec material');
                keys.push(codec.material.machineKey);
                expect(codec.material.machineKey).not.toEqual(ownMaterial.machineKey);
                expect(codec.material.machineKey).not.toEqual(material.machineKey);
            } else if (codec) expect(codec.material).toBeNull();
            receivedInputs.push(carrier.envelope.v === 1 ? carrier.envelope.input : openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: carrier.envelope,
                binding: authorization.binding, material: codec?.material ?? ownMaterial })?.input);
            const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope: carrier.envelope,
                principal: { accountId: 'account', authority, authentication, ...(sessionActionOrigin ? { sessionActionOrigin } : {}) },
                ...(unreviewedHost ? { surface: presetSurface } : {}),
                currentMachineId: 'guest', currentAccountId: 'account', currentServerId: 'home-profile',
                currentServerHttpBaseUrl: 'https://home.example', currentInstallationId: 'guest-installation', executionAuthorization: authorization,
                externalActionMachineRequestPrivateKey: keyPair.secretKey, verifyExecutionAuthorization: async () => true,
                ...(sessionActionOrigin ? { resolveEncryption: async () => ({ serverIdentityId: 'srv_home', material: ownMaterial }) } : {}),
                resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor,
                prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
                    purpose: { kind: 'external_action' }, machineId: 'guest', installationId: 'guest-installation',
                    installationPrivateKey: keyPair.secretKey, serverId: 'home-profile', serverIdentityId: 'srv_home',
                    serverHttpBaseUrl: 'https://home.example', ownCredentials: credentials, isCurrent: async () => true,
                    createExecutor: context => { preparedAccount = context.authorization.binding.accountId;
                        expect(context.credentials.encryption).toEqual(credentials.encryption); return executor; } }),
            });
            receiverResult = { kind: result.kind, ...(result.kind === 'invalid_request' ? { errorCode: result.errorCode } : {}) };
            expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response' });
            if (result.kind !== 'response') throw new Error('Child receiver refused');
            return { status: 200, data: result.response };
            } catch (error) { boundaryFailure = error instanceof Error ? error.message : String(error); throw error; }
        });
        const dispatch = { continuation, authorization: parent, installationId: 'installation', privateKey: keyPair.secretKey,
            ...(mode === 'e2ee' && !foreign ? {
                credentials, encryption: { serverIdentityId: parent.binding.serverIdentityId, material: ownMaterial },
            } : {}),
            serverHttpBaseUrl: 'https://home.example', invocation: { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const } };
        const sessionInput = admitSessionSpawnNewActionInputV2(SessionSpawnNewActionInputV2Schema.parse({ executionTarget: input.executionTarget, directory: input.directory,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            connectedServices: { v: 2, bindingsByServiceId: {} } }));
        if (isSessionSpawnNewHomeActionInputV2(sessionInput)) throw new Error('Expected a Start addressed to the guest Machine');
        const invoke = (includeInvocation = true, surface: 'ui' | 'cli' = 'ui') => actionId === 'machines.setup.plan'
            ? dispatchManagedMachineSetupPlan({ ...dispatch, ...(includeInvocation ? { invocation: { ...dispatch.invocation, surface } } : { invocation: undefined }), serverId: 'home-profile', input: { homeId: 'srv_home', machineId: 'guest' } })
            : dispatchManagedSessionStart({ ...dispatch, ...(includeInvocation ? { invocation: { ...dispatch.invocation, surface } } : { invocation: undefined }), input: sessionInput });
        const expected = actionId === 'machines.setup.plan' ? { ok: true, result: { desiredRevision: 3 } }
            : { ok: false, errorCode: 'spawn_failed', details: { type: 'error', code: 'spawn_failed', retryable: false,
                launchError: { code: 'invalid_directory' } } };
        if (presetSurface && fixture) {
            const acquire = ManagedAcquireInputV1Schema.parse({
                ...fixture.acquisition,
                agentStart: { directory: { kind: 'managed' }, agentTarget: sessionInput.agentTarget,
                    // Delivering a reviewed first message needs the daemon's live transport, which this fixture lacks.
                    ...(presetSurface === 'ui' ? {} : { initialInput: { text: 'Start in the enrolled guest' } }), creationKey: 'manual-creation',
                    ...(!sessionActionOrigin ? { agentInstallConsent: { vendorRecipe: true } } : {}),
                    ...('noPlacement' in testCase ? {} : { sessionPlacement: { kind: 'preset', homeId: 'srv_home', presetId: 'docker-preset', projectFiles: { kind: 'none' } } }) },
            });
            await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
                [configuration.activeServerId]: { ...settings.servers!['home-profile']!, id: configuration.activeServerId },
            } }));
            vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
                expect(String(url)).toBe('https://home.example/v1/features');
                return Response.json({ features: {}, capabilities: {
                    serverIdentity: { serverIdentityId: 'srv_home' },
                    guestCli: { source: 'public-release', line: '0.3', channel: 'publicdev' },
                } });
            });
            let started: Awaited<ReturnType<typeof dispatchManagedSessionStart>> | undefined;
            const unavailable = async (): Promise<never> => { throw new Error('Unexpected provider credential operation'); };
            const native = createNativeProvisioner({ privateNative: true, credentialPurposes: [] });
            const managedMachineAction = createDaemonManagedMachineActionAdapter({
                credentials, machineId: 'controller', serverId: 'home-profile', serverBaseUrl: 'https://home.example',
                resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'controller', serverIdentityId: 'srv_home' }),
                installationIdentity: { installationId: 'installation', privateKey: keyPair.secretKey },
                acquireRuntimeRegistryLease: async () => ({ registry: native.runtimeRegistry, source: 'active', durableRevision: 1, release: async () => {} }),
                managedProviderOperationAuthority: createManagedProviderOperationAuthority({
                    materializationBaseDir: tmpdir(),
                    purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
                        store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
                        selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
                        projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
                    }),
                    requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 0,
                    createRedactionLease: () => ({ add() {}, close() {} }),
                }),
                preflightSessionStart: async () => true,
                observeRecordedApprovalExecution: unavailable,
                executeSessionStart: async (start, context, machine) => {
                    started = await dispatchManagedSessionStart({ ...dispatch, context,
                        signal: context.signal,
                        continuation: { managedId: machine.id, creationRequestId: 'creation', expectedIntentRevision: machine.intentRevision },
                        input: changedStart ? { ...start, initialInput: { text: 'Different instructions after review' } } : start,
                    });
                    return started;
                },
            });
            const controllerExecutor = createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                actionAutomations: createEmptyActionAutomationPort('account'),
                readActionsSettings: () => createActionSettingsProvider({
                    accountSettings: AccountSettingsSchema.parse(presetSurface === 'ui' ? {} : {
                        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: {
                            'machines.managed.acquire': ['cli', 'mcp', 'agent'], 'session.spawn_new': ['cli', 'mcp', 'agent'],
                        } },
                    }),
                }).getActionsSettings(),
                managedMachineAction,
            });
            const startContext = {
                surface: presetSurface, authority, actionCaller: sessionActionOrigin?.caller ?? dispatch.invocation.caller,
                ...(sessionActionOrigin ? projectSessionActionOriginContextV1(sessionActionOrigin) : {}),
                serverId: 'home-profile', serverIdentityId: 'srv_home', runtimeAccountId: 'account',
                actionRequestId: 'creation', externalActionTarget: parent.binding.target,
            };
            const admission = { externalActionExecutionAuthorization: sessionActionOrigin ? { ...parent, requesterHttpProjection: {
                    accountId: 'account', serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example.test',
                    accountEncryptionMode: mode, isCurrent: async () => true,
                    createRequestHeaders: async () => ({ Authorization: 'Bearer requester' }),
                } } : parent,
            };
            const context = presetSurface === 'ui'
                // The App binds the person's Confirm before Home signs the admission.
                ? { ...bindPresentUserActionConfirmationV1('machines.managed.acquire', acquire, startContext), ...admission }
                : { ...startContext, ...admission };
            const operations = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'account',
                generateOperationId: () => 'acquire' });
            const acquired = await operations.observeExecution({ actionId: 'machines.managed.acquire', input: acquire, actionRequestId: 'creation',
                execute: operation => controllerExecutor.execute('machines.managed.acquire', acquire, { ...context, ...operation }) });
            expect(acquired, JSON.stringify(acquired)).toMatchObject({ ok: true, result: { managedId: continuation.managedId } });
            const terminal = await operations.handlers.getV2({ operationId: 'acquire', waitForTerminal: true });
            const evidence = JSON.stringify({ started, terminal, receiverResult, preparedAccount, boundaryFailure });
            if (unreviewed) {
                // Nobody reviewed this Start: the guest asks for it and prepares nothing.
                expect(started, evidence).not.toMatchObject({ ok: true, result: { type: 'success' } });
                expect(asks, evidence).toEqual(['session.spawn_new']);
            } else {
                expect(started, evidence).toMatchObject(changedStart
                    ? { ok: false, errorCode: 'action_interactive_review_required', details: {
                        review: { actionArgs: { initialInput: { text: 'Different instructions after review' } } }, reviewDigest: expect.any(String),
                    } }
                    : installReviewed ? { ok: true, result: { type: 'success', sessionId: 'created' } } : expected);
                expect(asks).toEqual([]);
            }
            expect(installs).toEqual(installReviewed ? ['codex'] : []);
            expect(preparedDirectories).toEqual((unreviewed || changedStart) && !missingAgent ? [] : [{ kind: 'managed' }]);
            return;
        }
        const first = await invoke();
        expect(first, JSON.stringify({ first, receiverResult, preparedAccount, boundaryFailure,
            accountReads: read.mock.calls.map(([url]) => url),
            accountRequests: accountRequests.mock.calls.map(([request]) => ({ method: request.method, url: request.url })) })).toMatchObject(expected);
        expect(await invoke()).toMatchObject(expected);
        expect(keys).toHaveLength(foreign ? 2 : 0);
        if (foreign) expect(keys[0]).not.toEqual(keys[1]);
        expect(preparedAccount).toBe('account');
        expect(read.mock.calls.every(([url]) => !url.includes('/v1/machines/'))).toBe(true);
        if (actionId === 'session.spawn_new') {
            expect(preparedDirectories).toEqual([{ kind: 'managed' }, { kind: 'managed' }]);
            // The existing Session creation-namespace owner refuses an
            // unstamped UI host at account_automation authority, before Ask or
            // native I/O. The identical decoded input remains valid for the
            // explicit human invocation; this is not a malformed input refusal.
            expect(await invoke(false)).toEqual({ ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters', requestId: 'creation' });
            expect(preparedDirectories).toHaveLength(2);
            expect(receivedInputs[2]).toEqual(receivedInputs[0]);
            expect(await invoke()).toMatchObject(expected);
            expect(preparedDirectories).toHaveLength(3);
            expect(await invoke(true, 'cli')).toMatchObject(expected);
            expect(preparedDirectories).toHaveLength(4);
        }
    });

    it('carries the collection choice to the managed guest', async () => {
        const parent = { ...root, binding: { ...root.binding, custodianAccountId: 'company', accountEncryptionMode: 'plain' as const } };
        const target = { kind: 'machine' as const, machineId: 'guest' };
        const decision = { status: 'available', value: { afterMinutes: null }, source: 'member', lock: null, groupConflict: false } as const;
        const received: (ExternalActionRequesterInvocationV1 | undefined)[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (url.endsWith('/controller/context')) return {
                status: 200,
                data: { requestId: 'creation',
                    enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(keyPair, 'guest-installation') } },
            };
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...parent, binding: {
                ...parent.binding, custodianAccountId: 'account', actionId: 'session.spawn_new', machineId: target.machineId,
                installationId: 'guest-installation', target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                managedContinuation: { ...continuation, controller: { machineId: 'controller', installationId: 'installation' },
                    acquireRequestEnvelopeDigest: parent.binding.requestEnvelopeDigest },
            } });
            received.push(openManagedCreationActionCodecV1({ authorization, envelope, machineId: target.machineId,
                installationId: 'guest-installation', serverIdentityId: 'srv_home',
                installationXWing: installationXWingFixture(keyPair.secretKey), includeInvocation: true })?.invocation);
            return { status: 409, data: { code: 'action_not_admitted', requestId: 'creation' } };
        });
        await dispatchManagedSessionStart({ input, continuation, authorization: parent,
            invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
                sessionCreationDefaults: { context: {}, authoredChoices: {}, sessionMessageCollect: decision } },
            installationId: 'installation', privateKey: keyPair.secretKey, serverHttpBaseUrl: 'https://home.example' });
        expect(received[0]?.sessionCreationDefaults).toEqual({
            context: {}, authoredChoices: {}, sessionMessageCollect: decision,
        });
    });

    it('opens an Ask me start on a newly made managed computer, which asks', async () => {
        const parent = { ...root, binding: { ...root.binding, custodianAccountId: 'company', accountEncryptionMode: 'plain' as const } };
        const target = { kind: 'machine' as const, machineId: 'guest' };
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        let opened: { start: unknown; invocation: ExternalActionRequesterInvocationV1 | undefined } | undefined;
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (url.endsWith('/controller/context')) return {
                status: 200,
                data: { requestId: 'creation',
                    enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(keyPair, 'guest-installation') } },
            };
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...parent, binding: {
                ...parent.binding, custodianAccountId: 'account', actionId: 'session.spawn_new', machineId: target.machineId,
                installationId: 'guest-installation', target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                managedContinuation: { ...continuation, controller: { machineId: 'controller', installationId: 'installation' },
                    acquireRequestEnvelopeDigest: parent.binding.requestEnvelopeDigest },
            } });
            opened = { start: 'input' in envelope ? envelope.input : undefined, invocation: openManagedCreationActionCodecV1({ authorization, envelope,
                machineId: target.machineId, installationId: 'guest-installation', serverIdentityId: 'srv_home',
                installationXWing: installationXWingFixture(keyPair.secretKey), includeInvocation: true })?.invocation };
            return { status: 409, data: { code: 'action_not_admitted', requestId: 'creation' } };
        });
        const sent = await dispatchManagedSessionStart({ input: { ...input, agentTarget, creationKey: SessionCreationKeyV1Schema.parse('creation'), startSettings: { approvalInvolvement: 'ask' } },
            continuation, authorization: parent,
            invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
                sessionCreationDefaults: { context: {}, authoredChoices: {} } },
            installationId: 'installation', privateKey: keyPair.secretKey, serverHttpBaseUrl: 'https://home.example' });
        if (!opened?.invocation) throw new Error(JSON.stringify(sent));
        // The new computer runs what it opened, and nothing else says how much this Session asks.
        const { caller, ...context } = opened.invocation;
        let metadata: Awaited<ReturnType<typeof commitReceivedStart>> | undefined;
        const received = await createActionExecutor({ sessionSpawnNew: async birth => {
            metadata = await commitReceivedStart(birth, { ...context, actionCaller: caller });
            return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' };
        } }).execute('session.spawn_new', opened.start, { ...context, actionCaller: caller, serverId: 'srv_home' });
        expect(metadata, JSON.stringify([received, opened.start])).toMatchObject({ approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID });
        expect(readSessionApprovalInvolvementV1({ approvalProfileId: metadata!.approvalProfileId, permissionMode: metadata!.permissionMode })).toBe('ask');
    });

    it('uses an installation-sealed fresh child codec rather than requester or controller Account material', async () => {
        const parent = { ...root, binding: { ...root.binding, custodianAccountId: 'company', accountEncryptionMode: 'plain' as const } };
        let delivered: unknown;
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (url === 'https://home.example/v1/machines/managed/controller/context') return { status: 200, data: {
                requestId: 'creation', enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(keyPair, 'guest-installation') },
            } };
            delivered = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope;
            return { status: 409, data: { code: 'action_not_admitted', requestId: 'creation' } };
        });
        await dispatchManagedSessionStart({ input: { ...input, initialTriggers: undefined }, continuation, authorization: parent,
            installationId: 'installation', privateKey: keyPair.secretKey, serverHttpBaseUrl: 'https://home.example' });
        expect(delivered).toMatchObject({ v: 1, input: { initialInput: input.initialInput } });
        await dispatchManagedSessionStart({ input: { ...input, initialTriggers: undefined }, continuation, authorization: parent,
            invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
            installationId: 'installation', privateKey: keyPair.secretKey, serverHttpBaseUrl: 'https://home.example' });
        expect(delivered).toHaveProperty('managedCreationCodec.kind', 'installation_sealed_v1');
    });

    it.each(['machines.setup.plan', 'machines.setup.remove'] as const)(
        'opens the unchanged %s root Plan through canonical Machine transport with retained requester custody and refuses changed operands', async rootActionId => {
        const currentness = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => currentness.close());
        let role: 'manage' | 'use' = 'manage';
        vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
            if (url === 'https://home.example/v1/machines/guest') {
                expect(config?.headers).toMatchObject({ Authorization: 'Bearer requester-token' });
                return { status: 200, data: { machine: { id: 'guest', kind: 'persistent', storageMode: 'plain',
                    ...installationKeysAnswerFixture(keyPair, 'guest-installation'),
                    installationId: 'guest-installation', installationPublicKey: Buffer.from(keyPair.ed25519PublicKey).toString('base64'),
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                    access: { custodian: { accountId: 'guest-owner', displayName: 'Guest owner' }, role,
                        resourceMode: 'plain', accessState: 'ready' } } } };
            }
            if (url === 'https://home.example/v1/account/profile') return { status: 200, data: { id: 'account' } };
            if (url === 'https://home.example/v2/account/settings') return { status: 200,
                data: { content: { t: 'plain', v: {} }, version: 1 } };
            expect(url).toBe('https://home.example/v1/account/encryption/currentness');
            return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null,
                contentKeyFingerprint: null, updatedAt: 1 } };
        });
        const sourceMachineId = rootActionId === 'machines.setup.remove' ? 'guest' : 'controller';
        const sourceInstallationId = rootActionId === 'machines.setup.remove' ? 'guest-installation' : 'installation';
        const target = { kind: 'machine' as const, machineId: sourceMachineId };
        const child = { homeId: 'srv_home', machineId: 'guest', mode: 'effects' as const,
            sources: [{ kind: 'direct' as const, setup: { scripts: [{ body: 'echo reviewed' }] } }],
            ...(rootActionId === 'machines.setup.remove' ? { removeItemKeys: [] } : {}) };
        const rootInput = rootActionId === 'machines.setup.remove'
            ? { homeId: 'srv_home', machineId: sourceMachineId, sources: child.sources,
                removeItemKeys: [], desiredRevision: 3, removalPlans: [] }
            : { homeId: 'srv_home', machineId: sourceMachineId, targets: [child] };
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'plan', target,
            input: getActionSpec(rootActionId).inputSchema.parse(rootInput) });
        expect(readMachineSetupPlanChildInputV1({ rootActionId, rootInput: envelope.input,
            machineId: child.machineId, input: child })).toEqual(child);
        const originalEnvelope = structuredClone(envelope);
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
            actionId: rootActionId, machineId: sourceMachineId, installationId: sourceInstallationId,
            custodianAccountId: rootActionId === 'machines.setup.remove' ? 'guest-owner' : root.binding.custodianAccountId,
            requestId: envelope.requestId, accountEncryptionMode: 'plain',
            target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) =>
            answerOtherComputerSignIn(url, body, config) ?? { status: 200, data: { ok: true } });
        const admitted = await admitRequesterAccountActionContext({ authorization, serverIdentityId: 'srv_home',
            serverId: 'home-profile', credentials: { token: 'requester-token', encryption: null },
            serverHttpBaseUrl: 'https://home.example', isCurrent: async () => true });
        if (!admitted) throw new Error('Requester custody was not established');
        onTestFinished(() => admitted.dispose());
        const request = { authorization: admitted.authorization, envelope, actionId: 'machines.setup.plan', machineId: 'guest',
            params: child, method: RPC_METHODS.MACHINE_SETUP_PLAN };
        expect(await isReviewedMachineSetupPlanChild(request)).toBe(true);
        expect(await isReviewedMachineSetupPlanChild({ ...request, params: { ...child, homeId: 'other' } })).toBe(false);
        expect(await isReviewedMachineSetupPlanChild({ ...request, params: { ...child,
            sources: [{ ...child.sources[0]!, setup: { scripts: [{ body: 'echo changed' }] } }] } })).toBe(false);
        expect(await isReviewedMachineSetupPlanChild({ ...request, envelope: { ...envelope,
            input: { ...rootInput, homeId: 'other' } } })).toBe(false);
        expect(await isReviewedMachineSetupPlanChild({ ...request, actionId: 'machines.setup.apply' })).toBe(false);
        const packets: unknown[] = [];
        const transportTokens: unknown[] = [];
        currentness.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL, (packet, acknowledge) => {
            packets.push(packet);
            transportTokens.push(socket.handshake.auth.token);
            acknowledge({ ok: true, result: { desiredRevision: 3, sources: child.sources, exclusions: [], support: [], recipePlans: [] } });
        }));
        // Distinct daemon custody makes a missing requester selection observable;
        // no transport/domain owner is replaced beneath these public dependencies.
        const daemonCredentials = { token: 'daemon-owner-token', encryption: null };
        // Setup Plan can be hosted with only receiving requester custody. The
        // transport owns selecting it; public daemon credentials are optional.
        const deps = createCliActionDeps({ token: daemonCredentials.token,
            ...(rootActionId === 'machines.setup.plan' ? {} : { credentials: daemonCredentials }), sessionId: '', mode: 'plain', ctx: null,
            serverId: 'home-profile', serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example',
            externalActionMachineInstallationId: sourceInstallationId, externalActionMachineRequestPrivateKey: keyPair.secretKey });
        const invoke = (input = child) => runWithServerHttpBaseUrl('https://home.example', () => deps.machineSetupPlan!({ input, context: {
            surface: 'rpc', authority: 'present_user', serverId: 'home-profile',
            externalActionExecutionAuthorization: admitted.authorization, externalActionTarget: target, originalActionEnvelope: envelope } }));
        await expect(invoke({ ...child, sources: [{ ...child.sources[0]!, setup: { scripts: [{ body: 'echo changed' }] } }] }))
            .resolves.toMatchObject({ ok: false, errorCode: 'machine_target_not_current',
                details: { target: { homeId: 'srv_home', machineId: 'guest' } } });
        expect(packets).toEqual([]);
        expect(await invoke()).toMatchObject({ desiredRevision: 3 });
        expect(packets).toEqual([expect.objectContaining({ originalActionEnvelope: envelope,
            method: `guest:${RPC_METHODS.MACHINE_SETUP_PLAN}`,
            externalActionExecution: expect.objectContaining({ installationId: sourceInstallationId,
                authorization: expect.objectContaining({ requesterAccountContext: expect.any(Object) }) }) })]);
        expect(transportTokens).toEqual([admitted.credentials.token]);
        expect(envelope).toEqual(originalEnvelope);
        role = 'use';
        await expect(invoke()).resolves.toMatchObject({ ok: false, errorCode: 'machine_target_not_current',
            details: { target: { homeId: 'srv_home', machineId: 'guest' } } });
        expect(packets).toHaveLength(1);
        expect(envelope).toEqual(originalEnvelope);
    });

    it.each([['machines.setup.plan', 'plain'], ['machines.setup.plan', 'e2ee'],
        ['machines.setup.remove', 'plain'], ['machines.setup.remove', 'e2ee']] as const)(
        'delivers the unchanged %s root Plan to real receiving setup owners (%s)', async (rootActionId, mode) => {
        const currentness = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => currentness.close());
        const secret = new Uint8Array(32).fill(48);
        const credentials = { token: 'requester-token', encryption: mode === 'e2ee'
            ? { type: 'legacy' as const, secret } : null };
        // Only Home HTTP and the installed key file are substituted. Recipient
        // custody, root opening, RPC/Action admission and ApiMachine Plan stay real.
        vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account' } };
            if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
            expect(url).toBe('https://home.example/v1/account/encryption/currentness');
            return { status: 200, data: { mode, version: 1, settingsVersion: 0,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        });
        vi.spyOn(axios, 'post').mockImplementation(async url => {
            if (url.endsWith('/admission/verify')) return { status: 200, data: { v: 1, ok: true } };
            expect(url).toMatch(/\/verify$/u);
            return { status: 200, data: { ok: true } };
        });
        const targets = ['guest', 'second'].map(machineId => ({ homeId: 'srv_home', machineId, mode: 'effects' as const,
            sources: [{ kind: 'direct' as const, setup: { scripts: [{ body: `echo ${machineId}`, affects: 'none' as const }],  } }],
            ...(rootActionId === 'machines.setup.remove' ? { removeItemKeys: [] } : {}) }));
        const installed = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync');
        const rootMaterial = { type: 'dataKey' as const, machineKey: rootActionId === 'machines.setup.remove'
            ? nacl.randomBytes(32) : deriveAccountMachineKeyFromRecoverySecret(secret) };
        for (const [index, child] of targets.entries()) {
            const keys = installationKeyPairFixture(new Uint8Array(32).fill(51 + index));
            const installation = { version: 1 as const, createdAt: 1, installationId: `${child.machineId}-installation`,
                publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
            installed.mockReturnValue(installation);
            const sourceMachineId = rootActionId === 'machines.setup.remove' ? child.machineId : 'controller';
            const sourceInstallationId = rootActionId === 'machines.setup.remove' ? installation.installationId : 'installation';
            const target = { kind: 'machine' as const, machineId: sourceMachineId };
            const binding = { serverIdentityId: 'srv_home', accountId: 'account',
                authentication: { kind: 'account' as const, tokenEpoch: 2 }, actionId: rootActionId,
                requestId: `native-plan-${mode}`, target };
            const input = getActionSpec(rootActionId).inputSchema.parse(rootActionId === 'machines.setup.remove'
                ? { homeId: 'srv_home', machineId: child.machineId, sources: child.sources,
                    desiredRevision: 3, removeItemKeys: [], removalPlans: [] }
                : { homeId: 'srv_home', machineId: 'controller', targets });
            expect(readMachineSetupPlanChildInputV1({ rootActionId, rootInput: input,
                machineId: child.machineId, input: child })).toEqual(child);
            const envelope = mode === 'plain' ? ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: binding.requestId, target, input })
                : sealExternalActionRequestV2({ writePolicy: rootActionId === 'machines.setup.remove' ? 'invocation'
                    : admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input,
                    material: rootMaterial, randomBytes: nacl.randomBytes });
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
                ...binding, machineId: sourceMachineId, installationId: sourceInstallationId,
                custodianAccountId: rootActionId === 'machines.setup.remove' ? 'guest-owner' : root.binding.custodianAccountId,
                accountEncryptionMode: mode, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
            const machine = new ApiMachineClient('guest-owner-token', { id: child.machineId, encryptionMode: 'plain', metadataVersion: 0,
                daemonState: null, daemonStateVersion: 0, metadata: { host: 'worker', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/users/worker', happyHomeDir: '/users/worker/.happier',
                    setup: { version: 1, revision: 3, sources: [{ kind: 'direct', setup: {} }], exclusions: [] } } });
            Reflect.set(machine, 'socket', createApiSessionSocketStub({ connected: true }));
            const before = await machine.getMachineSetupDesiredSnapshot();
            expect(before).toMatchObject({ status: 'ready', policy: { revision: 3 } });
            const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                machineSetupPlan: createMachineSetupPlanAction({ homeId: 'srv_home', machineId: child.machineId, apiMachine: machine }) });
            const diagnostics: unknown[] = [];
            const rpc = new RpcHandlerManager({ scopePrefix: child.machineId, localMachineId: child.machineId, encryptionMode: 'plain',
                logger: (_message, detail) => { diagnostics.push(detail); },
                authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: child.machineId,
                    resolveCustodianAccountId: async () => 'guest-owner', resolveInstallationId: () => installation.installationId,
                    verifyMachineAdmission: request => verifyMachineRpcAdmissionCurrent({ ...request, privateKey: keys.secretKey,
                        daemonToken: 'guest-owner-token', serverHttpBaseUrl: 'https://home.example' }) }),
                prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
                    purpose: request.purpose ?? { kind: 'external_action' }, machineId: child.machineId, serverId: 'home-profile',
                    serverHttpBaseUrl: 'https://home.example',
                    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: child.machineId, serverIdentityId: 'srv_home' }),
                    createExecutor: () => executor }) });
            registerActionSpecRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: executor,
                actionIds: ['machines.setup.plan'], targetMachineId: child.machineId, defaultMachineTarget: true });
            // The guest's own Machine got the root with its one-request key.
            const { invocationTransportKey } = mode === 'e2ee' && rootActionId === 'machines.setup.remove'
                ? sealExternalActionRequesterAccountContextV1({ authorization, purpose: { kind: 'external_action' }, transportMaterial: rootMaterial,
                    credentials: { token: credentials.token }, ...installationRecipientFixture(keys), randomBytes: nacl.randomBytes }) : authorization;
            const received = { ...authorization, ...(invocationTransportKey ? { invocationTransportKey } : {}) };
            const receive = async (params = child, role: 'manage' | 'use' = 'manage') => {
                const method = `${child.machineId}:${RPC_METHODS.MACHINE_SETUP_PLAN}`;
                const sealed = sealExternalActionRequesterAccountContextV1({ authorization: received,
                    purpose: { kind: 'machine_rpc', method: RPC_METHODS.MACHINE_SETUP_PLAN, params,
                        recipient: { machineId: child.machineId, installationId: installation.installationId } },
                    credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
                    ...installationRecipientFixture(keys), randomBytes: nacl.randomBytes });
                const execution = createExternalActionMachineRpcExecution({ context: {
                    externalActionExecutionAuthorization: sealed, externalActionTarget: target }, effectActionId: 'machines.setup.plan',
                    installationId: sourceInstallationId, method, requestId: 'native-plan-child', params,
                    privateKey: rootActionId === 'machines.setup.remove' ? keys.secretKey : keyPair.secretKey });
                if (!execution) throw new Error('Missing exact source signature');
                return rpc.handleRequest({ method, params, requestId: 'native-plan-child', originalActionEnvelope: envelope,
                    callerAuthority: 'present_user', callerInputAuthorization: sealed,
                    workspaceSyncSourceExecution: { method, params: StrictJsonValueSchema.parse(params), requestId: 'native-plan-child',
                        originalActionEnvelope: envelope, externalActionExecution: execution },
                    machineAdmission: { actorAccountId: 'account', custodianAccountId: 'guest-owner', machineId: child.machineId,
                        installationId: installation.installationId, role, encryptionMode: 'plain' } });
            };
            if (mode === 'e2ee' && rootActionId === 'machines.setup.plan') {
                // The root stays sealed to the person's Account, whose keys never go to someone else's Machine.
                expect(await receive()).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
                continue;
            }
            expect(await receive(), JSON.stringify(diagnostics)).toMatchObject({ desiredRevision: 3, sources: child.sources, recipePlans: [] });
            expect(await receive({ ...child, sources: [{ ...child.sources[0]!, setup: { scripts: [{ body: 'echo changed', affects: 'none' }],  } }] }))
                .toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
            expect(await receive(child, 'use')).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
            expect(await machine.getMachineSetupDesiredSnapshot()).toEqual(before);
        }
    });

    it.each(['action_not_admitted', 'action_outcome_unknown', 'target_not_local', 'target_unavailable'] as const)('preserves managed child correlation for %s and refuses a mismatched reply', async code => {
        const response = (id: string) => {
            const refusal = projectExternalActionHttpError(code, id);
            return { status: refusal.statusCode, data: { ...refusal.payload,
                ...(code === 'action_not_admitted' ? { failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null } } : {}),
                ...(code === 'target_not_local' ? { phase: 'target_installation' } : {}),
                ...(code === 'target_unavailable' ? { diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } : {}),
                ...(code === 'action_outcome_unknown' ? { diagnostic: { reason: 'daemon_rpc_refused', errorCode: 'RPC_FORBIDDEN' } } : {}) } };
        };
        vi.spyOn(axios, 'post').mockResolvedValueOnce(response(root.binding.requestId)).mockResolvedValueOnce(response('other-request'));
        answerPredecessorCurrentness();
        const request = { input, continuation, authorization: root, credentials: predecessorCredentials, encryption: predecessorEncryption, installationId: 'installation',
            privateKey: keyPair.secretKey, serverHttpBaseUrl: 'https://home.example', targetMachineId: 'guest' };
        expect(await dispatchManagedSessionStart(request))
            .toMatchObject({ ok: false, errorCode: code,
                ...(code === 'action_not_admitted' ? { failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null } } : {}),
                details: code === 'target_unavailable'
                ? { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' }
                : { requestId: root.binding.requestId,
                ...(code === 'target_not_local' ? { phase: 'target_installation' } : {}),
                ...(code === 'action_outcome_unknown' ? { diagnostic: { reason: 'daemon_rpc_refused', errorCode: 'RPC_FORBIDDEN' } } : {}) } });
        expect(await dispatchManagedSessionStart(request)).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    });

    it.each(['setup', 'adminAccess', 'isolationPreview', 'isolationSet'] as const)('originates %s for a genuine local host creation through the existing exact Account signer and refuses borrowed origins', async kind => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', tokenEpoch: 2,
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
        const installedProfile = `local-creation-${randomUUID()}`;
        onTestFinished(() => removeStoredCredentialsForServerId(installedProfile));
        await writeStoredCredentialsForServerId(installedProfile, { token, encryption: null });
        const credentials = await readStoredCredentialsForServerId(installedProfile);
        if (!credentials) throw new Error('Expected persisted local terminal credentials');
        const setup = MachineSetupApplyInputV1Schema.parse({ homeId: 'srv_home', machineId: 'guest', targets: [{ homeId: 'srv_home', machineId: 'guest', sources: [
            // Apply names a preset's setup by revision; its private content never travels in the Action.
            { kind: 'accountPresetOpaque', presetId: 'preset', presetRevision: 4, contentEncryptionMode: 'plain' as const },
            { kind: 'direct', setup: {} },
        ], desiredRevision: 0, recipePlans: [] }] });
        const isolation = { serverId: 'srv_home', machineId: 'guest', enabled: true };
        const isolationSet = { ...isolation, expectedMetadataVersion: 0, expectedPolicy: { enabled: false }, expectedPlanDigest: 'reviewed-isolation' };
        const adminAccess = { serverId: 'srv_home', machineId: 'guest', expectedMetadataVersion: 0,
            expectedAdminAccess: { version: 1 as const, mode: 'none' as const },
            adminAccess: { version: 1 as const, mode: 'preauthorized' as const }, comparison: 'field' as const };
        const actionId = kind === 'setup' ? 'machines.setup.apply' : kind === 'adminAccess' ? 'machines.setup.adminAccess.set'
            : kind === 'isolationPreview' ? 'machines.agentIsolation.preview' : 'machines.agentIsolation.set';
        const localInput = kind === 'setup' ? setup : kind === 'adminAccess' ? adminAccess : kind === 'isolationPreview' ? isolation : isolationSet;
        const isIsolation = kind === 'isolationPreview' || kind === 'isolationSet';
        const result = kind === 'setup' ? { operationId: 'actual-setup' }
            : kind === 'adminAccess' ? { status: 'applied', policy: adminAccess.adminAccess, metadataVersion: 1 }
            : kind === 'isolationSet' ? { kind: 'accepted', operationId: 'actual-isolation', metadataVersion: 1,
                status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } }
            : { kind: 'unavailable', status: { kind: 'unavailable', code: 'provisioning_unavailable' } };
        const machine = { id: 'guest', kind: 'persistent', active: true, installationId: 'guest-installation', revokedAt: null,
            replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian: { accountId: 'account', displayName: 'Account' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
        vi.spyOn(axios, 'get').mockImplementation(async url => url.endsWith('/v1/account/encryption')
            ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
            : url.endsWith('/v1/machines/guest') ? { status: 200, data: { machine } } : { status: 200, data: [machine] });
        let delivered = 0;
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
            expect(config?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
            const carrier = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (isIsolation && url.endsWith('/execution-authorization')) expect(carrier.managedContinuation).toEqual(continuation);
            else expect(carrier).not.toHaveProperty('managedContinuation');
            expect(carrier.envelope).toMatchObject({ v: 1, requestId: 'creation', target: { kind: 'machine', machineId: 'guest' }, input: localInput });
            if (url.endsWith('/execution-authorization')) return { status: 200, data: { v: 1, token: 'exact-local-setup-root', installationRecipient: installationRecipientAnswerFixture(keyPair, 'guest-installation'), binding: {
                accountId: 'account', custodianAccountId: 'account', authentication: { kind: 'terminal', tokenEpoch: 2 }, accountEncryptionMode: 'plain',
                serverIdentityId: 'srv_home', machineId: 'guest', installationId: 'guest-installation', actionId,
                requestId: 'creation', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(carrier.envelope), target: carrier.envelope.target,
                ...(kind === 'setup' ? { deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1(actionId, setup) } : {}),
                ...(isIsolation ? { managedContinuation: { ...continuation, controller: { machineId: 'controller', installationId: 'installation' },
                    acquireRequestEnvelopeDigest: root.binding.requestEnvelopeDigest } } : {}),
            } } };
            expect(url).toBe(`https://home.example/v1/actions/${actionId}`);
            if (!carrier.executionAuthorization) throw new Error('Missing exact local setup authorization');
            expect(carrier.executionAuthorization.token).toBe('exact-local-setup-root');
            delivered++;
            return { status: 200, data: { v: 1, actionId, requestId: 'creation', execution: { ok: true, result } } };
        });
        const args = { credentials,
            custodianAccountId: 'account', serverHttpBaseUrl: 'https://home.example',
            isCurrent: async () => sameStoredCredentials(credentials, await readStoredCredentialsForServerId(installedProfile)),
            context: { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
                actionRequestId: 'creation', serverIdentityId: 'srv_home', signal: new AbortController().signal } };
        const invoke = (value: Omit<Parameters<typeof dispatchLocalManagedMachineSetup>[0], 'input'>) => {
            if (kind === 'setup') return dispatchLocalManagedMachineSetup({ ...value, input: setup });
            if (kind === 'adminAccess') return dispatchLocalManagedMachineAdminAccess({ ...value, input: adminAccess, homeId: 'srv_home' });
            return kind === 'isolationPreview'
                ? dispatchLocalManagedMachineAgentIsolation({ ...value, input: isolation, homeId: 'srv_home',
                    actionId: 'machines.agentIsolation.preview', managedContinuation: continuation })
                : dispatchLocalManagedMachineAgentIsolation({ ...value, input: isolationSet, homeId: 'srv_home',
                    actionId: 'machines.agentIsolation.set', managedContinuation: continuation });
        };
        expect(await invoke(args)).toEqual({ ok: true, result });
        expect(delivered).toBe(1);
        post.mockClear();
        expect(await invoke({ ...args, custodianAccountId: 'other-account' })).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        expect(await invoke({ ...args, context: { ...args.context, surface: 'agent',
            actionCaller: { kind: 'session', sessionId: 'source', starterDepth: 0, turnDepth: 0 } } })).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        if (kind === 'setup') {
            for (const context of [
                { ...args.context, serverIdentityId: 'other-home' },
                { ...args.context, runtimeAccountId: 'other-account' },
                { ...args.context, actionRequestId: undefined },
                { ...args.context, runtimeRunId: 'agent-run' },
                { ...args.context, executionRunWorkflowRunId: 'workflow-run' },
                { ...args.context, externalActionExecutionAuthorization: root },
            ]) expect(await invoke({ ...args, context })).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            await withCliApiToken(`hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`, async () => {
                const apiCredentials = await readStoredCredentials();
                if (!apiCredentials) throw new Error('Expected invocation API token credentials');
                expect(await invoke({ ...args, credentials: apiCredentials })).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            });
            const custodyDir = await mkdtemp(join(tmpdir(), 'happier-local-creation-custody-'));
            onTestFinished(() => rm(custodyDir, { recursive: true, force: true }));
            const sessionId = `borrowed-${randomUUID()}`;
            const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: custodyDir, sessionId, credentials,
                attribution: { serverId: configuration.activeServerId, accountId: 'account', machineId: 'controller', installationId: 'installation' } });
            vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', sessionId);
            try {
                const requesterCredentials = await readRequesterSessionCredentialsForChild(custody.path);
                if (!requesterCredentials) throw new Error('Expected real private requester credential custody');
                expect(await invoke({ ...args, credentials: requesterCredentials })).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            } finally { vi.unstubAllEnvs(); }
        }
        expect(post).not.toHaveBeenCalled();
        await removeStoredCredentialsForServerId(installedProfile);
        expect(await invoke(args)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(post).not.toHaveBeenCalled();
    });

    it('executes an admitted Agent setup child as an ordinary Machine Action', async () => {
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', tokenEpoch: 2,
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
        const profile = `reviewed-setup-${randomUUID()}`;
        onTestFinished(() => removeStoredCredentialsForServerId(profile));
        await writeStoredCredentialsForServerId(profile, { token, encryption: null });
        const credentials = await readStoredCredentialsForServerId(profile);
        if (!credentials) throw new Error('Expected stored terminal credentials');
        const target = { kind: 'machine' as const, machineId: 'guest' };
        const setup = MachineSetupApplyInputV1Schema.parse({ homeId: 'srv_home', machineId: 'guest', targets: [{
            homeId: 'srv_home', machineId: 'guest', sources: [{ kind: 'direct', setup: {} }], desiredRevision: 0, recipePlans: [],
        }] });
        const templateRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'template-root', installationRecipient: installationRecipientAnswerFixture(keyPair, 'guest-installation'), binding: {
            serverIdentityId: 'srv_home', accountId: 'account', custodianAccountId: 'account',
            authentication: { kind: 'terminal', tokenEpoch: 2 }, accountEncryptionMode: 'plain',
            actionId: 'template.instantiate', requestId: 'copy-request', requestEnvelopeDigest: 'a'.repeat(43),
            machineId: 'guest', installationId: 'guest-installation', target,
        } });
        const machine = { id: 'guest', kind: 'persistent', active: true, installationId: 'guest-installation', revokedAt: null,
            replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian: { accountId: 'account', displayName: 'Account' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
        vi.spyOn(axios, 'get').mockImplementation(async url => url.endsWith('/v1/account/encryption')
            ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
            : url.endsWith('/v1/machines/guest') ? { status: 200, data: { machine } }
                : { status: 200, data: [machine] });
        const delivered: string[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
            expect(config?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(request.envelope).toMatchObject({ requestId: 'copy-request', target, input: setup });
            if (url.endsWith('/execution-authorization')) {
                delivered.push('mint');
                return { status: 200, data: { v: 1, token: 'ordinary-setup-root', installationRecipient: installationRecipientAnswerFixture(keyPair, 'guest-installation'), binding: {
                    serverIdentityId: 'srv_home', accountId: 'account', custodianAccountId: 'account',
                    authentication: { kind: 'terminal', tokenEpoch: 2 }, accountEncryptionMode: 'plain',
                    machineId: 'guest', installationId: 'guest-installation', actionId: 'machines.setup.apply',
                    requestId: 'copy-request', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope), target,
                    // Home signs which Machines a setup reaches.
                    deploymentPreparationAdmission: projectDeploymentPreparationAdmissionV1('machines.setup.apply', setup),
                } } };
            }
            expect(request.executionAuthorization?.token).toBe('ordinary-setup-root');
            delivered.push('apply');
            return { status: 200, data: { v: 1, actionId: 'machines.setup.apply', requestId: 'copy-request',
                execution: { ok: true, result: { operationId: 'actual-setup' } } } };
        });
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            actionCaller: { kind: 'session' as const, sessionId: 'source', starterDepth: 0, turnDepth: 0 },
            serverIdentityId: 'srv_home', runtimeAccountId: 'account', actionRequestId: 'copy-request',
            signal: new AbortController().signal, externalActionTarget: target,
            externalActionExecutionAuthorization: templateRoot,
            verifiedExternalActionRequester: { authorization: templateRoot, isCurrent: async () => true } };
        const result = await invokeHostReviewedChildV1({ parent: { actionId: 'template.instantiate', input: {} }, context,
            child: { action: 'machines.setup.apply', role: BOT_TEMPLATE_SETUP_APPLY_ROLE_V1,
                input: projectNativeJsonValueForTransport(setup) },
            admittedReview: { action: 'machines.setup.apply', role: BOT_TEMPLATE_SETUP_APPLY_ROLE_V1, surface: 'agent' },
            execute: async (_input, childContext) => {
                expect(readHostAdmittedReviewedChildV1(childContext)).toMatchObject({ actionId: 'machines.setup.apply', input: setup });
                return dispatchLocalManagedMachineSetup({ input: setup, context: childContext, credentials,
                    custodianAccountId: 'account', serverHttpBaseUrl: 'https://home.example', isCurrent: async () => true });
            } });
        expect(result).toEqual({ ok: true, result: { operationId: 'actual-setup' } });
        expect(delivered).toEqual(['mint', 'apply']);
    });

    it('seals setup for the exact joined guest using the existing creation proof without Session admission', async () => {
        const retainedCreationSetup = { preset: { id: 'preset', revision: 4, contentEncryptionMode: 'e2ee' as const },
            setup: { scripts: [{ body: '\r\necho retained\r\n', affects: 'none' as const }] } };
        const plan = MachineSetupPlanResultV1Schema.parse({ desiredRevision: 3,
            sources: projectManagedOpaqueSetupSourcesV1([{ kind: 'accountPreset', presetId: 'preset', presetRevision: 4,
                contentEncryptionMode: 'e2ee', setup: retainedCreationSetup.setup }, { kind: 'direct', setup: {} }]),
            exclusions: [], support: [], recipePlans: [] });
        const setup = await prepareManagedMachineSetupApplyInput({ target: { homeId: 'srv_home', machineId: 'guest' },
            creation: retainedCreationSetup,
            // Plan is a daemon transport response; the shared producer stays real.
            readPlan: async () => ({ ok: true, result: plan }) });
        if ('ok' in setup) throw new Error(`Setup preparation failed: ${setup.errorCode}`);
        const sources = setup.targets[0]!.sources;
        expect(JSON.stringify(sources)).not.toContain('echo retained');
        const effectsInput = { homeId: 'srv_home', machineId: 'guest', sources: setup.targets[0]!.sources, mode: 'effects' as const };
        let opened: unknown;
        const actions: string[] = [];
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
            const actionId = String(url).endsWith('/machines.setup.plan') ? 'machines.setup.plan' : 'machines.setup.apply';
            expect(url).toBe(`https://home.example/v1/actions/${actionId}`);
            actions.push(actionId);
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(request.managedContinuation).toEqual(continuation);
            expect(request.envelope.requestId).toBe('creation');
            expect(request.envelope).not.toHaveProperty('sessionSpawnAdmission');
            expect(config?.headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
            const binding = { serverIdentityId: 'srv_home', accountId: 'account', authentication: { kind: 'account' as const, tokenEpoch: 2 },
                actionId, requestId: 'creation', target: { kind: 'machine' as const, machineId: 'guest' } };
            if (request.envelope.v !== 2) throw new Error('Expected sealed setup');
            opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request.envelope, binding, material })?.input;
            if (actionId === 'machines.setup.plan') expect(opened).toEqual(actions.length === 1
                ? { homeId: 'srv_home', machineId: 'guest' } : effectsInput);
            return { status: 200, data: prepareExternalActionResponseV2({ binding, request: request.envelope, material,
                randomBytes: length => new Uint8Array(length).fill(4), executedMachineId: 'guest',
                execution: { ok: true, result: actionId === 'machines.setup.plan'
                    ? { desiredRevision: 3, sources: actions.length === 1 ? [setup.targets[0]!.sources[1]] : sources,
                        exclusions: [], support: [], ...(actions.length === 1 ? {} : { recipePlans: [] }) }
                    : { operationId: 'setup-operation' } } }).response };
        });
        answerPredecessorCurrentness();
        const dispatch = { serverId: 'home-profile', continuation, authorization: root,
            serverHttpBaseUrl: 'https://home.example', installationId: 'installation', privateKey: keyPair.secretKey,
            credentials: predecessorCredentials, encryption: predecessorEncryption };
        expect(await dispatchManagedMachineSetupPlan({ ...dispatch, input: { homeId: 'srv_home', machineId: 'guest' } }))
            .toMatchObject({ ok: true, result: { desiredRevision: 3 } });
        const effectsDispatch = { ...dispatch, input: effectsInput, retainedCreationSetup };
        expect(await dispatchManagedMachineSetupPlan(effectsDispatch)).toMatchObject({ ok: true, result: { recipePlans: [] } });
        expect(await dispatchManagedMachineSetup({ ...dispatch, input: setup }))
            .toMatchObject({ ok: true, result: { operationId: 'setup-operation' } });
        expect(opened).toEqual(setup);
        expect(actions).toEqual(['machines.setup.plan', 'machines.setup.plan', 'machines.setup.apply']);
        expect(await dispatchManagedMachineSetupPlan({ ...dispatch, input: { ...effectsInput, mode: 'check' } })).toMatchObject({ ok: false });
        const presetSource = sources[0];
        if (presetSource?.kind !== 'accountPresetOpaque') throw new Error('Expected the sealed Preset source');
        expect(await dispatchManagedMachineSetupPlan({ ...effectsDispatch, input: { ...effectsInput, sources: [
            { ...presetSource, presetRevision: 5 }, sources[1]!,
        ] } })).toMatchObject({ ok: false });
        expect(actions).toHaveLength(3);
    });

    it('carries the captured Voice automation ceiling through signed managed setup', async () => {
        const setup = MachineSetupApplyInputV1Schema.parse({ homeId: 'srv_home', machineId: 'guest', targets: [{ homeId: 'srv_home', machineId: 'guest', sources: [
            // Apply names a preset's setup by revision; its private content never travels in the Action.
            { kind: 'accountPresetOpaque', presetId: 'preset', presetRevision: 4, contentEncryptionMode: 'plain' as const },
            { kind: 'direct', setup: {} },
        ], desiredRevision: 0, recipePlans: [] }] });
        let capturedHeaders: unknown;
        vi.spyOn(axios, 'post').mockImplementation(async (_url, body, config) => {
            capturedHeaders = config?.headers;
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { status: 200, data: { v: 1, actionId: 'machines.setup.apply', requestId: request.envelope.requestId,
                execution: { ok: true, result: { operationId: 'setup-operation' } } } };
        });
        await expect(dispatchManagedMachineSetup({ input: setup, serverId: 'home-profile', continuation,
            authorization: { ...root, binding: { ...root.binding, accountEncryptionMode: 'plain' } },
            authority: 'account_automation', serverHttpBaseUrl: 'https://home.example',
            installationId: 'installation', privateKey: keyPair.secretKey })).resolves.toMatchObject({ ok: true });
        expect(capturedHeaders).toMatchObject({ [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
    });

    it('qualifies a real local profile to its exact Home before sealing guest input and admission facts', async () => {
        answerPredecessorCurrentness();
        let emittedRequestId: string | undefined;
        let openedInput: unknown;
        let admissionFacts: unknown;
        const canonicalInput = { ...input, executionTarget: { ...input.executionTarget, serverId: root.binding.serverIdentityId } };
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
            expect(url).toBe('https://home.example/v1/actions/session.spawn_new');
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(request.managedContinuation).toEqual(continuation);
            emittedRequestId = request.envelope.requestId;
            expect(request.envelope.v).toBe(2);
            if (request.envelope.v !== 2) throw new Error('Expected sealed request');
            expect(JSON.stringify(request)).not.toContain('private instructions');
            expect(config?.headers).toMatchObject({ [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token });
            const binding = { serverIdentityId: root.binding.serverIdentityId, accountId: root.binding.accountId,
                authentication: { kind: 'account' as const, tokenEpoch: 2 }, actionId: 'session.spawn_new',
                requestId: request.envelope.requestId, target: { kind: 'machine' as const, machineId: 'guest' } };
            openedInput = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: request.envelope, binding, material })?.input;
            admissionFacts = request.envelope.sessionSpawnAdmission;
            return { status: 200, data: prepareExternalActionResponseV2({ binding, request: request.envelope,
                material, randomBytes: length => new Uint8Array(length).fill(4), executedMachineId: 'guest',
                execution: { ok: true, result: projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId: 'real-session',
                    executionTarget: canonicalInput.executionTarget, organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'accepted', localId: 'first-message' } }) } }).response };
        });
        await expect(dispatchManagedSessionStart({ input, continuation, authorization: root,
            serverHttpBaseUrl: 'https://home.example', installationId: 'installation', privateKey: keyPair.secretKey,
            credentials: predecessorCredentials, encryption: predecessorEncryption })).resolves.toMatchObject({ ok: true, result: { sessionId: 'real-session' } });
        // Keep this outside the HTTP boundary: an assertion thrown inside an
        // HTTP adapter is correctly treated as a transport failure by callers.
        expect(emittedRequestId).toBe(root.binding.requestId);
        expect(openedInput).toEqual(canonicalInput);
        expect(admissionFacts).toEqual(projectApiTokenSessionSpawnAdmissionV1(canonicalInput));
    });

    it('refuses encrypted continuation without real material before transmitting, while keyless Plain uses V1', async () => {
        const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(request.envelope.v).toBe(1);
            return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: request.envelope.requestId,
                execution: { ok: true, result: projectSessionSpawnNewActionResultV1({ type: 'success', disposition: 'created', sessionId: 'plain-session',
                    executionTarget: { ...input.executionTarget, serverId: root.binding.serverIdentityId },
                    organizationPlacement: { folderId: null, tagIds: [] },
                    initialInput: { status: 'accepted', localId: 'first-message' } }) } } };
        });
        const args = { input, continuation, authorization: root, serverHttpBaseUrl: 'https://home.example',
            installationId: 'installation', privateKey: keyPair.secretKey };
        await expect(dispatchManagedSessionStart(args)).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        const { accountEncryptionMode: _mode, ...unknownMode } = root.binding;
        const retry = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root,
            binding: { ...unknownMode, actionId: 'machines.managed.bootstrap.retry', requestId: 'retry' } });
        await expect(dispatchManagedMachineAgentIsolation({ ...args, actionId: 'machines.agentIsolation.preview',
            input: { serverId: 'srv_home', machineId: 'guest', enabled: true }, serverId: 'home-profile',
            authorization: retry })).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        expect(post).not.toHaveBeenCalled();
        await expect(dispatchManagedSessionStart({ ...args, authorization: { ...root,
            binding: { ...root.binding, accountEncryptionMode: 'plain' } } })).resolves.toMatchObject({ ok: true, result: { sessionId: 'plain-session' } });
    });

    it('preserves a signed child dispatch refusal and its phase', async () => {
        answerPredecessorCurrentness();
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 403,
            data: { error: 'credential_scope_denied', authorizationRefusal: 'effect_family' } });
        await expect(dispatchManagedSessionStart({ input, continuation, authorization: root,
            serverHttpBaseUrl: 'https://home.example', installationId: 'installation', privateKey: keyPair.secretKey,
            credentials: predecessorCredentials, encryption: predecessorEncryption })).resolves.toMatchObject({
            ok: false, errorCode: 'action_forbidden', error: 'action_forbidden (home_signed_authorization_rejected:effect_family)',
            failureCause: { phase: 'home.authorization.effect_family', httpStatus: 403 },
        });
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('refuses a saved target from another Home before transmitting or rewriting it to the root Home', async () => {
        await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
            'other-profile': { id: 'other-profile', name: 'Other', serverUrl: 'https://other.example', webappUrl: 'https://other.example',
                createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
                homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_other', canonicalServerUrl: 'https://other.example',
                    revision: 1, endpoints: [{ kind: 'https', url: 'https://other.example' }] } },
        } }));
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 409, data: { error: 'target_unavailable' } });
        await expect(dispatchManagedSessionStart({ input: { ...input,
            executionTarget: { ...input.executionTarget, serverId: 'other-profile' } }, continuation, authorization: root,
            serverHttpBaseUrl: 'https://home.example', installationId: 'installation', privateKey: keyPair.secretKey,
            credentials: predecessorCredentials, encryption: predecessorEncryption })).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(post).not.toHaveBeenCalled();
    });
});
