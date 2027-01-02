import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { randomUUID } from 'node:crypto';
import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions';
import { createActionAutomationInvocationV1 } from '@happier-dev/protocol/actions/executor/actionSettlement';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { enrollPresetRecipient } from '../../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { createLegacyAccountEncryptionCurrentnessFixture } from '../../../../ui/sources/dev/testkit/fixtures/accountEncryptionCurrentness';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { parseExternalActionDaemonDispatchResult } from '@happier-dev/protocol/actions/externalActionApi';
import { executeRequesterActionOperationV1 } from '@happier-dev/protocol/actions/operations/requesterReadV1';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { sealManagedControllerActionCodecV1, type RestrictedSessionBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectRequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { projectPresentSessionSpawnFirstInputCreationTagV1, SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1, projectDiscussionModelParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandler } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { readAdmittedSessionStartValues, readRestrictedSessionBirthCarrier, readStartRoles } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { updateSettings } from '@/persistence';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import type { SessionLifecycleActionHandler } from '@/session/actions/lifecycle/sessionLifecycleTypes';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The listener and Home HTTP/socket are boundaries. Ingress, installation
// custody, the CLI Action executor and Session preparation stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43131, stop: async () => {} };
} }));

const launchBoundary = 'FIXTURE_LAUNCH_BOUNDARY';

/**
 * The Machine owner is 'requester' in this fixture; 'member' is the other,
 * post-quantum person. Their packet is sealed by the production sealer and is
 * opened by the owner's real ingress.
 */
it.each([
  { origin: 'the app, after the person confirmed', surface: 'ui', receiving: 'Restricted', observe: false },
  // An Agent for a Discussion brings that Discussion's key. Nothing starts when the key is for another one, or is missing.
  { origin: 'the app, for a Discussion', surface: 'ui', receiving: 'Restricted', observe: false, keyFor: 'their-discussion' },
  { origin: 'the app, for a Discussion', surface: 'ui', receiving: 'Full', observe: false, keyFor: 'their-discussion' },
  { origin: 'the app, with another Discussion\'s key,', surface: 'ui', receiving: 'Restricted', observe: false, keyFor: 'another-discussion' },
  { origin: 'the app, for a Discussion without its key,', surface: 'ui', receiving: 'Restricted', observe: false, keyFor: null },
  { origin: 'the app, for a Discussion that reserved another Agent,', surface: 'ui', receiving: 'Restricted', observe: false, keyFor: 'their-discussion', reservedAgent: 'another-agent' },
  { origin: 'the app, after approving an Agent Ask', surface: 'ui', receiving: 'Restricted', observe: false, approvedAsk: true },
  { origin: 'the app, after approving an Agent Ask', surface: 'ui', receiving: 'Full', observe: false, approvedAsk: true },
  { origin: 'the app, with nothing left to confirm', surface: 'ui', receiving: 'Full', observe: false },
  { origin: 'their encrypted Agent under Allow', surface: 'agent', receiving: 'Restricted', observe: false, agentAllow: true },
  { origin: 'their encrypted Agent under Allow', surface: 'agent', receiving: 'Full', observe: false, agentAllow: true },
  { origin: 'a read-only Agent that omits its mode', surface: 'agent', receiving: 'Restricted', observe: false, agentAllow: true, omittedMode: true },
  { origin: 'a read-only Agent that omits its mode', surface: 'agent', receiving: 'Full', observe: false, agentAllow: true, omittedMode: true },
  { origin: 'a read-only Agent on a plain Account that omits its mode', surface: 'agent', receiving: 'Full', observe: false, agentAllow: true, omittedMode: true, plain: true },
  { origin: 'their own CLI', surface: 'cli', receiving: 'Restricted', observe: false },
  { origin: 'their own CLI', surface: 'cli', receiving: 'Full', observe: false },
  // The person's CLI asks for the committed Session so it can publish and then return the start's final result.
  { origin: 'their own CLI, waiting for the committed Session', surface: 'cli', receiving: 'Restricted', observe: true },
  { origin: 'their own CLI, waiting for the committed Session', surface: 'cli', receiving: 'Full', observe: true },
  // A person without encryption: nothing is sealed, so only Home's signature says whose start it is.
  { origin: 'the app, on a plain Account with guidance off,', surface: 'ui', receiving: 'Restricted', observe: false, plain: true, guidance: false },
  { origin: 'the app, on a plain Account with guidance on,', surface: 'ui', receiving: 'Restricted', observe: false, plain: true, guidance: true },
  { origin: 'the app, on an encrypted Account with readable choices,', surface: 'ui', receiving: 'Restricted', observe: false, plain: true, guidance: false, encryptedBinding: true },
  { origin: 'the app, on an Account without encryption,', surface: 'ui', receiving: 'Full', observe: false, plain: true },
  // Its device reserved the place in the Discussion with this launch. The Home compares it when the Session is created.
  { origin: 'the app, for a Discussion on an Account without encryption,', surface: 'ui', receiving: 'Restricted', observe: false, plain: true, inDiscussion: true },
  { origin: 'their own API key', surface: 'api', receiving: 'Restricted', observe: false, plain: true },
  { origin: 'their own API key', surface: 'api', receiving: 'Full', observe: false, plain: true },
  // The owner chose Restricted for this computer: their own start brings what it needs, exactly like the guest's.
  { origin: 'the app, as its own owner,', surface: 'ui', receiving: 'Restricted', observe: false, own: true },
  { origin: 'their own CLI, as its own owner,', surface: 'cli', receiving: 'Restricted', observe: true, own: true },
  { origin: 'the app, as its own owner without encryption,', surface: 'ui', receiving: 'Restricted', observe: false, plain: true, own: true },
  { origin: 'their own API key, as its own owner,', surface: 'api', receiving: 'Restricted', observe: false, plain: true, own: true },
  // Their own computer is usually connected as a paired terminal, and that is where their Agent runs.
  { origin: 'their Agent, on a computer paired as a terminal,', surface: 'agent', receiving: 'Restricted', observe: false, plain: true, terminal: true },
  { origin: 'their Agent, on a computer paired as a terminal,', surface: 'agent', receiving: 'Full', observe: false, plain: true, terminal: true },
] as const)("hands a person's start from $origin to the launch on a $receiving Machine whose owner switched starts off",
  async ({ surface, receiving, observe, ...row }) => {
  const plain = 'plain' in row;
  const starter = 'own' in row ? 'requester' : 'member';
  const codingPromptBehaviorV1 = 'guidance' in row ? accountSettingsParse({
    codingPromptBehaviorV1: { v: 1, planStepsGuidance: row.guidance },
  }).codingPromptBehaviorV1 : undefined;
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });
  const homeId = 'srv_scoped_start';
  const serverUrl = 'https://session-home.test';
  const ownerCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
  const restrictedSignIn = (installationId: string) => ({ encryption: null, token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
    sid: 'restricted-sign-in', provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
    restrictedMachine: { v: 1, homeId, machineId: 'machine', installationId } })).toString('base64url')}.signature` });
  let machine: ApiMachineClient | undefined;
  const byApiToken = surface === 'api';
  const byTerminal = byApiToken || 'terminal' in row;
  const received: unknown[] = [];
  const broughtRoles: unknown[] = [];
  const broughtValues: unknown[] = [];
  const launches: unknown[] = [];
  const launch: SessionLifecycleActionHandler = async (request, context) => {
    launches.push(request);
    const authorization = context?.localActionContext?.externalActionExecutionAuthorization;
    received.push(authorization ? readRestrictedSessionBirthCarrier(authorization) ?? 'no sealed part' : 'no admitted start');
    broughtRoles.push(authorization && readStartRoles(authorization));
    broughtValues.push(authorization && readAdmittedSessionStartValues(authorization));
    if (byApiToken) return { type: 'success', sessionId: 'member-session', sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
    return { type: 'error', errorCode: launchBoundary, errorMessage: launchBoundary };
  };
  const transport = createMachineSessionDirectTargetTransport({ machineId: 'machine',
    readMachineMetadataSnapshot: () => {
      if (!machine) throw new Error('Missing installed Machine');
      return machine.getMachineMetadataSnapshot();
    },
    spawnLifecycleHandler: launch });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    requesterCredentials: ownerCredentials, accountActionCredentials: ownerCredentials,
    externalActionAccountId: 'requester', ordinaryAccountSession: true, homeServerIdentityId: homeId,
    ...(receiving === 'Restricted' ? { installedSignIn: restrictedSignIn } : {}),
    accountSettings: { actionsSettingsV1: { v: 1, actions: { 'session.spawn_new': { enabled: false } } },
      ...('guidance' in row ? { codingPromptBehaviorV1: { v: 1, planStepsGuidance: !row.guidance } } : {}) },
    machineRpcMethods: [RPC_METHODS.CAPABILITIES_DETECT],
    agentIsolationEnabled: false, machineAccess: { custodianAccountId: 'requester', role: 'manage' },
    resolveSessionSpawnDirectTargetTransport: () => transport,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  machine = h.machine;
  const serverId = configuration.activeServerId;
  await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [serverId]: {
    ...settings.servers?.[serverId], id: serverId, name: 'Session Home', serverUrl, webappUrl: serverUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }] },
  } } }));
  const handedToHome: unknown[] = [];
  Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
    if (event === SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1) {
      const message = SessionPendingEnqueueByMachineRequestV1Schema.parse(payload);
      handedToHome.push({ sessionId: message.sessionId, content: message.content, signedBy: message.externalAction?.authorization.token });
      return { v: 1, result: { status: 'accepted', localId: message.localId } };
    }
    if (event !== 'machine-update-metadata' || !payload || typeof payload !== 'object'
      || !('metadata' in payload) || !('expectedVersion' in payload) || typeof payload.expectedVersion !== 'number')
      throw new Error(`Unexpected Machine publication ${event}`);
    return { result: 'success', metadata: payload.metadata, version: payload.expectedVersion + 1 };
  } }));
  await h.machine.updateMachineMetadata(metadata => {
    if (!metadata) throw new Error('Missing installed Machine metadata');
    return MachinePublishedMetadataV1Schema.parse({ ...metadata, isolationPolicyV1: { agentNativeSandboxEnabled: false, configuredSandboxes: {},
      workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } } });
  });
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action ingress');
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine RPC receiver');
  registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager: manager });
  const installationId = h.f.installation.installationId;
  const admission = { actorAccountId: starter, custodianAccountId: 'requester',
    machineId: 'machine', installationId, role: starter === 'member' ? 'use' as const : 'manage' as const, encryptionMode: 'plain' as const };
  const invokeNative = (request: Parameters<typeof machineRpc.callExactMachineRpc>[0]) =>
    // Capability discovery runs in the member's OS context; only its answer crosses the transport.
    request.method === RPC_METHODS.CAPABILITIES_DETECT
      ? Promise.resolve({ protocolVersion: 1, results: { 'cli.acme.project-launch/agent': {
        ok: false, checkedAt: 1, error: { code: 'unknown-capability', message: 'Capability is not registered' } } } })
      : manager.invokeLocal(request.method, request.prepareRequest ? request.prepareRequest() : request.request, {
        signal: request.signal, verifiedPeerAuthority: 'agentAllow' in row ? 'account_automation' : 'present_user',
        rpcContext: { machineAdmission: admission, verifyMachineAdmissionCurrent: async () => h.f.isHomeCurrent() } });
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(invokeNative);
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(invokeNative);
  const post = vi.mocked(axios.post).getMockImplementation();
  if (!post) throw new Error('Missing Home boundary');
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('session.spawn_new')
      || path === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('action.operations.get')) return { status: 200, data: { ok: true } };
    if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
    if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
    return post(...args);
  });
  const get = vi.mocked(axios.get).getMockImplementation();
  if (byApiToken) vi.mocked(axios.get).mockImplementation(async (...args) => {
    if (new URL(String(args[0])).pathname === '/v2/sessions/member-session') return { status: 200, data: {
      session: createSessionRecordFixture({ id: 'member-session', encryptionMode: 'plain', metadataLayoutVersion: 1, active: true,
        metadata: JSON.stringify({ v: 1 }), ownerMetadata: { t: 'plain', v: { v: 1 } }, dataEncryptionKey: null, share: null }),
      restrictedRuntimeAdmission: { v: 1 }, accessKey: { machineEnvelope: null } } };
    if (!get) throw new Error('Missing Home boundary');
    return get(...args);
  });
  // The owner has a Before rule on starts. Reading it at all would decide the member's start with it.
  const ownerRuleReads: string[] = [];
  const request = vi.spyOn(axios, 'request');
  const sendRequest = request.getMockImplementation();
  request.mockImplementation(async config => {
    if (new URL(String(config.url)).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
      ownerRuleReads.push(String(config.method));
      return { status: 503, data: { error: 'source_unavailable' } };
    }
    if (sendRequest) return await sendRequest(config);
    throw new Error(`Unexpected Home request ${String(config.url)}`);
  });

  const approvedAsk = 'approvedAsk' in row;
  const pickedSkill = 'release-check-skill';
  const pickedServer = { id: 'release-tools', name: 'Release tools' };
  const participant = { discussionId: 'their-discussion', participantSlotId: 'reviewer-slot' };
  const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'member-scoped-start',
    ...('keyFor' in row || 'inDiscussion' in row ? { discussionParticipant: participant } : {}),
    executionTarget: { serverId, machineId: 'machine' }, directory: { kind: 'path', path: h.cwd },
    agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } }, memoryEnabled: false,
    ...(observe ? { observeSessionCommit: true } : {}),
    ...(approvedAsk ? { capabilitySelection: {
      skills: { v: 1, forceIncludeSkillIds: [pickedSkill], forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
      mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [pickedServer.id], forceExcludeServerIds: [] },
    } } : {}),
    configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
      // As a Preset that only reads leaves it, when the start itself names no mode.
      permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} } });
  const target = { kind: 'machine' as const, machineId: 'machine' };
  // On a Restricted computer the daemon and its Machine client hold the same sign-in: that computer's own.
  if (receiving === 'Restricted') Reflect.set(h.machine, 'token', restrictedSignIn(installationId).token);
  // On a Full one, the same registration the Machine client builds from this ingress owner.
  const handlers = new Map<string, RpcHandler>();
  registerExternalActionRpcHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
    ...owner, machineId: 'machine', resolveAccountId: async () => 'requester', resolveInstallationId: () => installationId,
    resolveRestrictedMachineScope: () => undefined,
    verifyExecutionAuthorization: async () => true,
    // The owner's own Account is encrypted. Their share record admitted this person before the call got here.
    receivingCustody: { ...testAccountActionCustody, admitPlainOwnAccount: async () => { throw new CliAccountModeDowngradeUnverifiedError(); } } });
  const receive: RpcHandler = receiving === 'Full' ? handlers.get(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)!
    : (params, context) => manager.handleRequest({ method: `machine:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`, params, requestId: randomUUID(),
      authorization: context?.authorization, machineAdmission: context?.machineAdmission }, undefined, 'authenticated_home_socket');
  if ('agentAllow' in row) {
    // Home supplies the installation's public identity, signs the sender's actual request,
    // and relays it. Both endpoints of the encrypted Action stay real.
    const { census: { signedXWingRecipient, recipientEd25519Pk } } = await enrollPresetRecipient(homeId, 'requester', 72, nacl.randomBytes);
    if (!signedXWingRecipient || !recipientEd25519Pk) throw new Error('Missing enrolled owner');
    const installationMlDsa65PublicKey = readInstallationMlDsa65PublicKey(h.f.installation);
    const installationXWingPublicKey = await readInstallationXWingPublicKey(h.f.installation);
    if (!installationXWingPublicKey) throw new Error('Missing installation wrapping key');
    const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: new Uint8Array(32).fill(72),
      accountMlDsa65Pk: signedXWingRecipient.binding.mlDsa65Pk, randomBytes: nacl.randomBytes,
      payload: { v: 1, homeId, accountId: 'requester', machineId: 'machine', installationId,
        installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk: installationXWingPublicKey } });
    if (!installationBinding) throw new Error('Missing signed installation');
    const plainAccount = 'plain' in row;
    const sourceInstallation = installationKeyPairFixture();
    const secret = new Uint8Array(32).fill(23);
    const authentication = { kind: 'terminal' as const, tokenEpoch: 0 };
    const sourceToken = `e30.${Buffer.from(JSON.stringify({ sub: starter, tokenEpoch: 0,
      provenance: { v: 1, kind: authentication.kind, authority: 'account_automation' } })).toString('base64url')}.signature`;
    const access = { custodian: { accountId: 'requester', displayName: 'Owner' }, role: 'use', resourceMode: 'plain',
      accessState: 'ready', ...(plainAccount ? { sessionStart: 'scoped' } : {}) };
    const machineRow = { id: 'machine', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null, access };
    const caller = { kind: 'session' as const, sessionId: 'asking-agents-private-session', starterDepth: 1, turnDepth: 1 };
    const callerPermissionMode = 'omittedMode' in row ? 'read-only' as const : 'default' as const;
    const origin = { v: 1 as const, caller, sourceTurnId: 'source-turn', callerPermissionMode, requestId: 'agent-allow-start' };
    const lookup = vi.mocked(axios.get).getMockImplementation();
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      const { pathname } = new URL(String(args[0]));
      if (pathname === `/v2/sessions/${caller.sessionId}`) {
        throw Object.assign(new Error('Session not found'), { isAxiosError: true, response: { status: 404, data: { error: 'Session not found' } } });
      }
      if (args[1]?.headers?.Authorization === `Bearer ${sourceToken}`) {
        if (pathname === '/v1/account/profile') return { status: 200, data: { id: starter, timestamp: 1, firstName: null, lastName: null, avatar: null, github: null } };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: plainAccount ? 'plain' : 'e2ee', updatedAt: 1 } };
        if (pathname === '/v1/account/encryption/currentness' && plainAccount) return {
          status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion: 0 }),
        };
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
          ...createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', settingsVersion: 0,
            contentKeyFingerprint: createLegacyAccountEncryptionCurrentnessFixture({ secret }).contentKeyFingerprint }), accountScopedWriteV2At: 1 } };
        if (pathname === '/v2/account/settings') return { status: 200, data: { version: 0,
          content: plainAccount ? { t: 'plain', v: { usageLimitRecoveryPreference: 'ask', usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } } } : null } };
        if (pathname === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: { status: 'absent' } };
        if (pathname === '/v1/machines') return { status: 200, data: [machineRow] };
        if (pathname === '/v1/machines/machine') return { status: 200, data: { machine: { ...machineRow, storageMode: 'plain',
          installationId, installationPublicKey: Buffer.from(h.f.installation.publicKey, 'base64url').toString('base64'), installationMlDsa65PublicKey, accessClass: receiving === 'Restricted' ? 'restricted' : 'full',
          dataEncryptionKey: encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: null }))) } } };
      }
      if (!lookup) throw new Error(`Unexpected Home GET ${pathname}`);
      return lookup(...args);
    });
    const dispatch = vi.mocked(axios.post).getMockImplementation();
    const mintRequests: unknown[] = [];
    vi.mocked(axios.post).mockImplementation(async (...args) => {
      const { pathname } = new URL(String(args[0]));
      if (pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return { status: 200, data: { status: 'listed', rows: [], coverage: 'complete' } };
      if (pathname.endsWith('/session.spawn_new/execution-authorization')) {
        const minted = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
        mintRequests.push(minted);
        return { status: 200, data: { v: 1, token: 'home-admitted-agent-start', binding: {
          serverIdentityId: homeId, accountId: starter, authentication, machineId: 'machine', installationId,
          custodianAccountId: 'requester', admittedMachineRole: 'use', accountEncryptionMode: plainAccount ? 'plain' : 'e2ee',
          actionId: 'session.spawn_new', requestId: minted.envelope.requestId, target: minted.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(minted.envelope),
          ...(minted.envelope.v === 2 && minted.envelope.machineRuntimeDemand ? { machineRuntimeDemand: minted.envelope.machineRuntimeDemand } : {}),
          restrictedTarget: true, ...(!plainAccount ? { restrictedSessionSpawnCodec: true } : {}),
          restrictedSpawnBeforeActionSelection: minted.restrictedSpawnBeforeActionSelection },
          installationRecipient: { installationId, installationMlDsa65PublicKey, installationXWingPublicKey, installationBinding,
            custodianRecipient: { recipientEd25519Pk, signedXWingRecipient },
            accessClass: receiving === 'Restricted' ? 'restricted' : 'full' } } };
      }
      if (pathname.endsWith('/session.spawn_new')) {
        const relayed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
        expect(relayed.executionAuthorization?.binding).not.toHaveProperty('sessionActionOrigin');
        const reply = parseExternalActionDaemonDispatchResult(await receive({
          actionId: 'session.spawn_new', envelope: relayed.envelope,
          principal: { accountId: starter, authority: 'account_automation', authentication },
          placement: { machineId: 'machine', target }, executionAuthorization: relayed.executionAuthorization,
        }, { authorization: ACTION_API_SERVER_ORIGIN, signal: h.signal, machineAdmission: admission }));
        if (reply?.kind !== 'response') throw new Error(JSON.stringify(reply));
        return { status: 200, data: reply.prepared.response };
      }
      if (!dispatch) throw new Error(`Unexpected Home POST ${pathname}`);
      return dispatch(...args);
    });
    const context = { surface: 'agent' as const, authority: 'account_automation' as const, actionCaller: caller,
      defaultSessionId: caller.sessionId, callerPermissionMode: origin.callerPermissionMode,
      agentStartWorkspaceWrites: 'deny' as const, agentStartWorkDepth: 2, actionRequestId: origin.requestId };
    const send = (admittedInput: unknown, admittedContext: Parameters<typeof createActionAutomationInvocationV1>[0]['context']) =>
      machineRpc.dispatchRequesterSessionSpawnNewRpc({
        credentials: { token: sourceToken, encryption: plainAccount ? null : { type: 'legacy', secret }, credentialProvenance: 'stored_session' },
        serverId, serverUrl, serverIdentityId: homeId, input: admittedInput,
        ...(!plainAccount ? { scopedSessionSource: { machineId: 'source-machine', installationId: 'source-installation',
          privateKey: sourceInstallation.secretKey, origin } } : {}),
        context: { ...admittedContext, actionAutomationAdmission: createActionAutomationInvocationV1({
          actionId: 'session.spawn_new', context: admittedContext,
          selection: { status: 'ready', subjects: [], before: [], after: [] }, port: createEmptyActionAutomationPort(starter) }) },
      });
    const execute = async () => {
      if (!('omittedMode' in row)) return send(input, context);
      // The Home answers the transport calls. The source executor, sender, and receiving executor run the actual Action.
      const core = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        sessionSpawnNew: async args => {
          if (!args.context || !args.admittedInput) throw new Error('Missing admitted start');
          const result = await send(args.admittedInput, args.context);
          if (!result?.ok || !('type' in result.result)) throw new Error(JSON.stringify(result));
          return result.result;
        },
      });
      return core.execute('session.spawn_new', { creationKey: input.creationKey, executionTarget: input.executionTarget,
        directory: input.directory, agentTarget: input.agentTarget }, {
        ...context, serverId, runtimeAccountId: starter, externalActionTarget: target,
        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }), approvalProfileId: null,
        sessionApprovalConsents: { sessionId: caller.sessionId, rows: [] },
        ...(!plainAccount ? { scopedRequesterSessionStart: { sourceMachineId: 'source-machine', origin } } : {}),
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
        agentStartContext: { caller, baseline: { machineId: 'source-machine', directory: '/work' },
          ledSubtreeSessionIds: [], roles: {}, callerPermissionCeiling: 'read-only', workDepthLimit: null },
      });
    };
    const outcome = await execute();
    expect(mintRequests, JSON.stringify({ outcome,
      gets: vi.mocked(axios.get).mock.calls.map(([url]) => url), posts: vi.mocked(axios.post).mock.calls.map(([url]) => url),
    })).toEqual([expect.objectContaining({ startsWithoutSignIn: true, ...(!plainAccount ? { sessionActionOrigin: origin } : {}) })]);
    expect(launches, JSON.stringify(outcome)).toEqual([expect.objectContaining({ permissionMode: 'read-only' })]);
    if (plainAccount) {
      expect(broughtValues).toEqual([expect.objectContaining({ automaticUsageLimitWait: false })]);
      return;
    }
    expect(received).toEqual([expect.objectContaining({ invocation: expect.objectContaining({
      caller: { kind: 'host' }, surface: 'cli', authority: 'account_automation',
      callerPermissionMode, ...(!('omittedMode' in row) ? { workspaceWrites: 'deny' } : {}),
    }) })]);
    expect(JSON.stringify(received)).not.toContain(caller.sessionId);
    expect(broughtValues).toEqual([expect.objectContaining({ agentStartWorkDepth: 2 })]);
    return;
  }
  const authentication = { kind: 'account' as const, tokenEpoch: 0 };
  const requestId = 'member-scoped-start';
  const envelopeBinding = { serverIdentityId: homeId, accountId: starter, authentication,
    actionId: 'session.spawn_new' as const, requestId, target };
  const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
  // The person's device reserved the account by its own name. The start for this computer carries it in another form.
  const participantLaunch = projectDiscussionModelParticipantLaunchV1({ ...input,
    ...('reservedAgent' in row ? { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'acme.project-launch', localId: row.reservedAgent } } } : {}),
    connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'their-account' } } } });
  const salt = createDiscussionParticipantLaunchSaltV1();
  const envelope = sealExternalActionRequestV2({ binding: envelopeBinding, material, writePolicy: 'invocation', input,
    ...('keyFor' in row ? { reservedDiscussionParticipantLaunch: { launch: participantLaunch, salt, reserved: {
      kind: 'sealed', agentIdentity: participantLaunch.agentTarget.identity, launch: encodeBase64(nacl.randomBytes(32)),
      tag: discussionParticipantLaunchTagV1(participantLaunch, salt) } } } : {}),
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes });
  const contentRoot = nacl.randomBytes(32);
  const sessionDataKey = nacl.randomBytes(32);
  const birth: RestrictedSessionBirthV1 = { sessionId: 'member-session', sessionDataKey: encodeBase64(sessionDataKey),
    dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', contentRoot,
      dataKey: sessionDataKey, randomBytes: nacl.randomBytes })),
    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'contentRoot', contentRoot }, randomBytes: nacl.randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), ownerMetadata: { v: 1 } }) };
  const proof = approvedAsk ? bindPresentUserActionConfirmationV1('session.spawn_new', input, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    runtimeAccountId: starter, serverId, serverIdentityId: homeId, actionRequestId: requestId, externalActionTarget: target,
  }).presentUserConfirmation : undefined;
  const invocation = { ...(proof ? { presentUserConfirmation: proof } : {}), surface: surface === 'api' ? 'ui' as const : surface, authority: 'present_user' as const, caller: { kind: 'host' as const },
    // A guest's start brings the choices their Agent follows. They were already asked about the start itself where they made it:
    // a saved "Ask first" for starting Sessions never makes this computer ask again.
    ...(starter === 'member' ? { requesterPolicy: { actionId: 'session.spawn_new' as const, requestId, approvalRequired: true,
      actionChoices: { settingsVersion: 4, settings: normalizeActionsSettingsV1({ v: 1, actions: { 'session.archive': { disabledSurfaces: ['agent'] },
        'session.spawn_new': { approvalRequiredSurfaces: ['ui', 'cli', 'agent'] } } }) } } } : {}) };
  // Without encryption the start values go along readable, beside the input Home signed.
  const startingRole = projectRequesterRolesV1({ roleIds: 'reviewer', overrides: { status: 'ready', overrides: { reviewer: { roleId: 'reviewer',
    instructionsOverride: [{ kind: 'inline', id: 'own', scope: 'session', text: 'My review rules' }] } } }, inventory: { status: 'ready', diagnostics: [], entries: [] } });
  const startValues = { roles: startingRole, gitIdentity: { name: 'Guest Commit Author', email: 'guest-author@example.test' },
    // Their own device's answer for helpers. The request also says that it is plain, which isn't kept.
    sessionHelperAdmissionV1: { workDepth: 1, agentTargetKeys: ['agent:acme.project-launch/lead'] },
    ...('inDiscussion' in row ? { discussionParticipantLaunch: participantLaunch } : {}) };
  const plainEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target,
    startValues: { ...startValues, accountMode: 'plain', ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}) },
    // A key names the Machine only as the target Home signed.
    input: byApiToken ? { directory: input.directory, agentTarget: input.agentTarget, initialInput: { text: 'Start here' }, secretReferenceOverlay: { v: 1, bindings: {
      API_KEY: { ref: 'happier:shared-secret:v1:member-secret', revision: 2 } } } } : input });
  const plainAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-plain-start', binding: {
    ...envelopeBinding, ...(byTerminal ? { authentication: { kind: 'terminal', tokenEpoch: 0 } } : {}),
    ...(byApiToken ? { startedByApiTokenId: 'member-api-token',
      verifiedPresentSessionSpawnCreationTag: projectPresentSessionSpawnFirstInputCreationTagV1(plainEnvelope.input, requestId),
      startSavedSecrets: [{ resourceId: 'member-secret', resourceRevision: 2 }] } : {}), custodianAccountId: 'requester', admittedMachineRole: 'use',
    accountEncryptionMode: 'encryptedBinding' in row ? 'e2ee' : 'plain', machineId: 'machine', installationId,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(plainEnvelope), restrictedTarget: true } });
  const approvedStartValues = approvedAsk ? { mcp: { servers: [pickedServer] } }
    : 'keyFor' in row && row.keyFor ? { discussion: { discussionId: row.keyFor, dataKey: encodeBase64(nacl.randomBytes(32)) } } : undefined;
  const authorization = sealManagedControllerActionCodecV1({
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-scoped-start', binding: {
      ...envelopeBinding, custodianAccountId: 'requester', admittedMachineRole: 'use', accountEncryptionMode: 'e2ee',
      machineId: 'machine', installationId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [],
      restrictedTarget: true } }),
    material, invocation, restrictedSessionBirth: birth, randomBytes: nacl.randomBytes,
    ...(approvedStartValues ? { startValues: approvedStartValues } : {}),
    ...await readOwnInstallationRecipient(h.f.installation)});

  if (receiving === 'Restricted') {
    // The Session start admits neither file and terminal access nor a separate Run.
    // Plain Runs can reach their own admission owner without an encrypted carrier.
    const send = async (actionId: string, asked: typeof plainEnvelope | typeof envelope, executionAuthorization: typeof authorization) =>
      parseExternalActionDaemonDispatchResult(await receive({ actionId, envelope: asked, principal: { accountId: starter, authority: 'present_user', authentication },
        placement: { machineId: 'machine', target }, executionAuthorization },
      { authorization: ACTION_API_SERVER_ORIGIN, signal: h.signal, machineAdmission: admission }));
    const refused = JSON.stringify('target_requester_context');
    for (const [actionId, asked] of Object.entries({
      'daemon.filesystem.readFile': { rootPath: h.cwd, path: 'package.json' },
      'machines.terminal.open': { machineId: 'machine', cwd: h.cwd },
      [EXECUTION_RUN_START_ACTION_ID_V1]: { intent: 'delegate', instructions: 'Do it.', backendId: 'codex' },
    })) {
      const other = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: `other-${actionId}`, target, input: asked });
      const result = await send(actionId, other, ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-other', binding: {
        ...envelopeBinding, actionId, requestId: other.requestId, custodianAccountId: 'requester', admittedMachineRole: admission.role,
        accountEncryptionMode: plain ? 'plain' : 'e2ee', machineId: 'machine', installationId, restrictedTarget: true,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(other) } }));
      if (plain && actionId === EXECUTION_RUN_START_ACTION_ID_V1) {
        expect(result, actionId).toMatchObject({ kind: 'response', prepared: { response: {
          execution: { ok: false, errorCode: 'not_authenticated', effectAttempted: false },
        } } });
      } else {
        expect(JSON.stringify(result), actionId).toContain(refused);
      }
    }
    // An encrypted Account's start counts only with what the person's own device sealed for this computer.
    if (!plain) expect(JSON.stringify(await send('session.spawn_new', envelope, { ...authorization, requesterAccountContext: undefined }))).toContain(refused);
    expect(received).toEqual([]);
  }
  const response = await receive({ actionId: 'session.spawn_new',
    envelope: plain ? plainEnvelope : envelope,
    principal: byTerminal ? { accountId: starter, authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 } }
      : { accountId: starter, authority: 'present_user', authentication },
    placement: { machineId: 'machine', target }, executionAuthorization: plain ? plainAuthorization : authorization,
  }, { authorization: ACTION_API_SERVER_ORIGIN, signal: h.signal, machineAdmission: admission });

  const parsed = parseExternalActionDaemonDispatchResult(response);
  if ('encryptedBinding' in row) {
    expect(parsed).toMatchObject({ kind: 'response', prepared: { response: { execution: {
      ok: false, errorCode: 'requester_account_context_unavailable', details: { phase: 'target_requester_context' },
    } } } });
    expect(launches).toEqual([]);
    expect(broughtValues).toEqual([]);
    return;
  }
  if (parsed?.kind !== 'response') throw new Error(JSON.stringify(response));
  const outcome = plain ? parsed.prepared.response : openExternalActionResponseV2({ envelope: parsed.prepared.response, binding: envelopeBinding, request: envelope, material });
  if ('reservedAgent' in row) {
    expect(outcome).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(launches).toEqual([]);
    return;
  }
  if ('keyFor' in row && row.keyFor !== participant.discussionId) {
    expect(outcome).toMatchObject({ ok: false, errorCode: 'discussion_participant_launch_unavailable', effectAttempted: false });
    expect({ received, launches }).toEqual({ received: [], launches: [] });
    return;
  }
  expect({ received, ownerRuleReads }, JSON.stringify(outcome)).toEqual({ received: [plain ? 'no sealed part' : { birth, invocation, startValues: approvedStartValues,
    ...('keyFor' in row ? { discussion: { participant, launch: expect.objectContaining({ kind: 'sealed' }) } } : {}) }], ownerRuleReads: [] });
  expect(broughtValues).toEqual([plain ? { ...startValues, ...(codingPromptBehaviorV1 ? { codingPromptBehaviorV1 } : {}) } : approvedStartValues]);
  expect(broughtRoles).toEqual([plain ? startingRole : undefined]);
  if (!byApiToken) {
    expect(JSON.stringify(outcome)).toContain(launchBoundary);
    // The launch names the mode itself, so what this Machine keeps of the start holds it too.
    expect(launches).toEqual([expect.objectContaining({ permissionMode: 'read-only', ...('inDiscussion' in row
      ? { originKind: 'discussion', discussionParticipant: participant, discussionParticipantLaunch: participantLaunch } : {}) })]);
  }
  else {
    // The launch waits for exactly the secret their key named; Home seals it when this Machine asks.
    expect(JSON.stringify(launches)).toContain('happier:shared-secret:v1:member-secret');
    // Their first message goes into the new Session with the start Home signed.
    expect(outcome).toMatchObject({ execution: { ok: true, result: { sessionId: 'member-session', initialInput: { status: 'accepted' } } } });
    expect(handedToHome).toEqual([{ sessionId: 'member-session', signedBy: 'home-admitted-plain-start',
      content: { t: 'plain', v: expect.objectContaining({ content: { type: 'text', text: 'Start here' } }) } }]);
  }

  // Their app follows a start they made on somebody else's computer until it ends. That is the only thing they may ask about here.
  const followed = starter === 'member' && await executeRequesterActionOperationV1({ actionId: 'action.operations.get',
    input: { serverId: homeId, machineId: 'machine', operationId: 'not-one-of-theirs' }, accountId: starter, accountEncryptionMode: plain ? 'plain' : 'e2ee',
    serverIdentityId: homeId, tokenEpoch: 0, requestId: 'member-follows-start', randomBytes: nacl.randomBytes,
    request: async (path, body) => {
      if (path.endsWith('/execution-authorization')) return { status: 200, value: { v: 1, token: 'home-admitted-operation-read', binding: {
        serverIdentityId: homeId, accountId: starter, authentication, actionId: 'action.operations.get', requestId: 'member-follows-start', target,
        custodianAccountId: 'requester', accountEncryptionMode: plain ? 'plain' : 'e2ee', machineId: 'machine', installationId,
        requesterOperationRead: true, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope) },
      installationRecipient: { installationId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(h.f.installation),
        installationXWingPublicKey: await readInstallationXWingPublicKey(h.f.installation) } } };
      const answer = await receive({ actionId: 'action.operations.get', envelope: body.envelope,
        principal: { accountId: starter, authority: 'present_user', authentication }, placement: { machineId: 'machine', target },
        executionAuthorization: body.executionAuthorization },
      { authorization: ACTION_API_SERVER_ORIGIN, signal: h.signal, machineAdmission: admission });
      const answered = parseExternalActionDaemonDispatchResult(answer);
      if (answered?.kind !== 'response') throw new Error(JSON.stringify(answered ?? answer));
      return { status: 200, value: answered.prepared.response };
    } });
  if (followed) expect(followed, JSON.stringify(followed)).toMatchObject({ ok: true, result: { kind: 'not_found' } });
}, 120_000);
