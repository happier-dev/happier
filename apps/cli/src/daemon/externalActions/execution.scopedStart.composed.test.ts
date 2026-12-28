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
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, bindExternalActionExecutionAuthorizationVerifyHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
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
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandler } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { readAdmittedSessionStartValues, readRestrictedSessionBirthCarrier, readStartRoles } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { updateSettings } from '@/persistence';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import type { SessionLifecycleActionHandler } from '@/session/actions/lifecycle/sessionLifecycleTypes';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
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
  { origin: 'the app, after approving an Agent Ask', surface: 'ui', receiving: 'Restricted', observe: false, approvedAsk: true },
  { origin: 'the app, after approving an Agent Ask', surface: 'ui', receiving: 'Full', observe: false, approvedAsk: true },
  { origin: 'the app, with nothing left to confirm', surface: 'ui', receiving: 'Full', observe: false },
  { origin: 'their own CLI', surface: 'cli', receiving: 'Restricted', observe: false },
  { origin: 'their own CLI', surface: 'cli', receiving: 'Full', observe: false },
  // The person's CLI asks for the committed Session so it can publish and then return the start's final result.
  { origin: 'their own CLI, waiting for the committed Session', surface: 'cli', receiving: 'Restricted', observe: true },
  { origin: 'their own CLI, waiting for the committed Session', surface: 'cli', receiving: 'Full', observe: true },
  // A person without encryption: nothing is sealed, so only Home's signature says whose start it is.
  { origin: 'the app, on an Account without encryption,', surface: 'ui', receiving: 'Restricted', observe: false, plain: true },
  { origin: 'the app, on an Account without encryption,', surface: 'ui', receiving: 'Full', observe: false, plain: true },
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
    accountSettings: { actionsSettingsV1: { v: 1, actions: { 'session.spawn_new': { enabled: false } } } },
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
        signal: request.signal, verifiedPeerAuthority: 'present_user',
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
  const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'member-scoped-start',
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
  const authentication = { kind: 'account' as const, tokenEpoch: 0 };
  const requestId = 'member-scoped-start';
  const envelopeBinding = { serverIdentityId: homeId, accountId: starter, authentication,
    actionId: 'session.spawn_new' as const, requestId, target };
  const material = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
  const envelope = sealExternalActionRequestV2({ binding: envelopeBinding, material, writePolicy: 'invocation', input,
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
  const startValues = { roles: startingRole, gitIdentity: { name: 'Guest Commit Author', email: 'guest-author@example.test' } };
  const plainEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target, startValues,
    // A key names the Machine only as the target Home signed.
    input: byApiToken ? { directory: input.directory, agentTarget: input.agentTarget, initialInput: { text: 'Start here' }, secretReferenceOverlay: { v: 1, bindings: {
      API_KEY: { ref: 'happier:shared-secret:v1:member-secret', revision: 2 } } } } : input });
  const plainAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-plain-start', binding: {
    ...envelopeBinding, ...(byTerminal ? { authentication: { kind: 'terminal', tokenEpoch: 0 } } : {}),
    ...(byApiToken ? { startedByApiTokenId: 'member-api-token',
      verifiedPresentSessionSpawnCreationTag: projectPresentSessionSpawnFirstInputCreationTagV1(plainEnvelope.input, requestId),
      startSavedSecrets: [{ resourceId: 'member-secret', resourceRevision: 2 }] } : {}), custodianAccountId: 'requester', admittedMachineRole: 'use',
    accountEncryptionMode: 'plain', machineId: 'machine', installationId,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(plainEnvelope), restrictedTarget: true } });
  const approvedStartValues = approvedAsk ? { mcp: { servers: [pickedServer] } } : undefined;
  const authorization = sealManagedControllerActionCodecV1({
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-scoped-start', binding: {
      ...envelopeBinding, custodianAccountId: 'requester', admittedMachineRole: 'use', accountEncryptionMode: 'e2ee',
      machineId: 'machine', installationId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [],
      restrictedTarget: true } }),
    material, invocation, restrictedSessionBirth: birth, randomBytes: nacl.randomBytes,
    ...(approvedStartValues ? { startValues: approvedStartValues } : {}),
    ...await readOwnInstallationRecipient(h.f.installation)});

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
  if (receiving === 'Restricted') {
    // Nothing but the admitted start runs here, whoever asks: no file, no terminal, no Run on its own.
    const send = async (actionId: string, asked: typeof plainEnvelope | typeof envelope, executionAuthorization: typeof authorization) =>
      JSON.stringify(parseExternalActionDaemonDispatchResult(await receive({ actionId, envelope: asked, principal: { accountId: starter, authority: 'present_user', authentication },
        placement: { machineId: 'machine', target }, executionAuthorization },
      { authorization: ACTION_API_SERVER_ORIGIN, signal: h.signal, machineAdmission: admission })));
    const refused = JSON.stringify('target_requester_context');
    for (const [actionId, asked] of Object.entries({
      'daemon.filesystem.readFile': { rootPath: h.cwd, path: 'package.json' },
      'machines.terminal.open': { machineId: 'machine', cwd: h.cwd },
      'execution.run.start': { intent: 'delegate', instructions: 'Do it.', backendId: 'codex' },
    })) {
      const other = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: `other-${actionId}`, target, input: asked });
      expect(await send(actionId, other, ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-other', binding: {
        ...envelopeBinding, actionId, requestId: other.requestId, custodianAccountId: 'requester', admittedMachineRole: admission.role,
        accountEncryptionMode: plain ? 'plain' : 'e2ee', machineId: 'machine', installationId, restrictedTarget: true,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(other) } })), actionId).toContain(refused);
    }
    // An encrypted Account's start counts only with what the person's own device sealed for this computer.
    if (!plain) expect(await send('session.spawn_new', envelope, { ...authorization, requesterAccountContext: undefined })).toContain(refused);
    expect(received).toEqual([]);
  }
  const response = await receive({ actionId: 'session.spawn_new',
    envelope: plain ? plainEnvelope : envelope,
    principal: byTerminal ? { accountId: starter, authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 } }
      : { accountId: starter, authority: 'present_user', authentication },
    placement: { machineId: 'machine', target }, executionAuthorization: plain ? plainAuthorization : authorization,
  }, { authorization: ACTION_API_SERVER_ORIGIN, signal: h.signal, machineAdmission: admission });

  const parsed = parseExternalActionDaemonDispatchResult(response);
  if (parsed?.kind !== 'response') throw new Error(JSON.stringify(response));
  const outcome = plain ? parsed.prepared.response : openExternalActionResponseV2({ envelope: parsed.prepared.response, binding: envelopeBinding, request: envelope, material });
  expect({ received, ownerRuleReads }, JSON.stringify(outcome)).toEqual({ received: [plain ? 'no sealed part' : { birth, invocation, startValues: approvedStartValues }], ownerRuleReads: [] });
  expect(broughtValues).toEqual([plain ? startValues : approvedStartValues]);
  expect(broughtRoles).toEqual([plain ? startingRole : undefined]);
  if (!byApiToken) {
    expect(JSON.stringify(outcome)).toContain(launchBoundary);
    // The launch names the mode itself, so what this Machine keeps of the start holds it too.
    expect(launches).toEqual([expect.objectContaining({ permissionMode: 'read-only' })]);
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
      installationRecipient: { installationId, installationPublicKey: Buffer.from(h.f.installation.publicKey, 'base64url').toString('base64url'),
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
