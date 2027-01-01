import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import axios from 'axios';
import nacl from 'tweetnacl';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import type { ApiMachineClient } from '@/api/apiMachine';
import { createMachineSessionDirectTargetTransport } from '@/rpc/handlers/sessionServerStartLifecycleAdapter';
import { configuration } from '@/configuration';
import { updateSettings } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { fixture as nativeFixture, roleResult } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, parseExternalActionDaemonDispatchResultV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { projectApiTokenSessionSpawnAdmissionV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { TEAM_PRESET_WITHOUT_OWN_COMPUTER_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { ManagedConfigurationFactsV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { CLOUD_ACCOUNT_NOT_CONNECTED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { projectExternalActionRequesterInvocationV1, sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import type { RpcHandler } from '@/api/rpc/types';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The listener, the Home and the provider's computer are boundaries. Ingress, the
// Action executor, the managed adapter and the acquisition owner stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43133, stop: async () => {} };
} }));

const asks = { v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: ['ui'] } } };
const allows = { v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['ui'] } };

/** 'member' starts with their Team's Preset; its controller belongs to 'owner', who shares nothing else with them. */
it.each([
  { name: "follows the member's own rules when the owner asks first", ownerActions: asks, memberActions: allows, placement: 'remote', outcome: 'handed over' },
  { name: "asks the provider for a new computer by the member's own rules", ownerActions: asks, memberActions: allows, placement: 'remote', outcome: 'provider_unavailable' },
  { name: "follows the member's own rules when only the member asks first", ownerActions: allows, memberActions: asks, placement: 'remote', outcome: 'action_interactive_review_required' },
  { name: "refuses a Preset that would run on the owner's own computer", ownerActions: allows, memberActions: allows, placement: 'controller-local', outcome: 'requester_account_material_unavailable' },
  { name: "is refused when it doesn't bring the member's own rules", ownerActions: allows, memberActions: null, placement: 'remote', outcome: 'requester_prepare_unavailable' },
  { name: "says that the Preset's cloud account isn't connected", ownerActions: allows, memberActions: allows, placement: 'remote', outcome: 'credential_unavailable' },
] as const)("a member's start with a Team Preset $name", async ({ ownerActions, memberActions, placement, outcome }) => {
  resetServerFeaturesClientForTests();
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; resetActiveAccountSettingsSnapshotForTests(); resetServerFeaturesClientForTests(); });
  const homeId = 'srv_team_preset_start';
  const serverUrl = 'https://session-home.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
  const unused = async (): Promise<never> => { throw new Error('This start needs no connected account of the owner'); };
  const providerAuthority = createManagedProviderOperationAuthority({ materializationBaseDir: '/unused-team-preset-start',
    purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unused, subscribe: () => ({ dispose() {} }) },
      selectTarget: unused, resolveTarget: unused, materializeAccount: unused, projectTargetAccounts: unused,
      assertTargetAccountMaterializable: unused,
    }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
    createRedactionLease: () => ({ add() {}, close() {} }) });
  const native = nativeFixture({ credentialPurposes: [] });
  const nativeManifest = native.manifest;
  native.retire();
  const provisioner = nativeManifest.contributes.machineProvisioners[0]!;
  const pluginId = 'acme.project-launch';
  const newComputer = outcome === 'provider_unavailable';
  const needsCloudAccount = outcome === 'credential_unavailable';
  let machine: ApiMachineClient | undefined;
  let launchedHere = 0;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
      agents: [{ id: 'agent', title: 'Fixture Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
      machineProvisioners: [{ ...provisioner, sessionPlacement: { kind: placement }, billing: { location: 'cloud', stoppedBilling: 'unknown' } }],
      actions: nativeManifest.contributes.actions.map(action => needsCloudAccount && action.id === 'acquire'
        ? { ...action, hostAccess: ['cloud-api'] } : action),
      ...(needsCloudAccount ? { connectedAccountDescriptors: [{ id: 'cloud', title: 'Cloud', authentication: { defaultModeId: 'token',
        modes: [{ id: 'token', kind: 'manual', outcomeReconciliation: 'none',
          fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }] }] } }] } : {}),
    }, ...(needsCloudAccount ? { hostAccess: { required: [{ id: 'cloud-api', capability: 'connectedAccounts', reason: 'Creates the computer',
      scope: { serviceRefs: ['cloud'], operations: ['use'], materializationKinds: ['environment'] } }], optional: [] } } : {}) }), files: {
      'agent.mjs': 'export function factory() { throw new Error("The Session starts on the acquired computer"); }',
      'daemon.mjs': `import { factory } from './agent.mjs';
        export function activate(api) {
          api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
          ${nativeManifest.contributes.actions.map(({ id }) => `api.actions.register(${JSON.stringify(id)}, async () => (${JSON.stringify(id === 'acquire' && newComputer ? { kind: 'rejected', code: 'provider_unavailable' } : roleResult(id))}));`).join('\n')}
          ${needsCloudAccount ? `const unused = async () => { throw new Error('No cloud account is connected'); };
          api.connectedAccounts.register('cloud', { authentication: { modes: { token: { kind: 'manual', complete: unused } } },
            refresh: unused, revoke: unused, status: unused, materialize: unused });` : ''}
        }`,
    },
  }, undefined, {
    credentials, accountActionCredentials: credentials, requesterCredentials: credentials,
    externalActionAccountId: 'owner', ordinaryAccountSession: true, homeServerIdentityId: homeId,
    machineAccess: { custodianAccountId: 'owner', role: 'manage' }, managedProviderOperationAuthority: providerAuthority,
    accountSettings: { actionsSettingsV1: ownerActions },
    resolveSessionSpawnDirectTargetTransport: () => createMachineSessionDirectTargetTransport({ machineId: 'machine',
      readMachineMetadataSnapshot: () => {
        if (!machine) throw new Error('Missing installed Machine');
        return machine.getMachineMetadataSnapshot();
      },
      spawnLifecycleHandler: async () => { launchedHere++; return { type: 'error', errorCode: 'launched_here', errorMessage: 'launched_here' }; } }),
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }) }),
  });
  machine = h.machine;
  const serverId = configuration.activeServerId;
  await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [serverId]: {
    ...settings.servers?.[serverId], id: serverId, name: 'Team Home', serverUrl, webappUrl: serverUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }] },
  } } }));
  // The daemon already holds its own person's Settings when the member's start arrives.
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({ actionsSettingsV1: ownerActions }),
    scopeKey: runWithServerHttpBaseUrl(serverUrl, () => resolveAccountSettingsScopeKey(credentials)),
    rawSettings: { actionsSettingsV1: ownerActions }, settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [] });
  const fixtureFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => String(input) === `${serverUrl}/v1/features`
    ? Promise.resolve(Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId },
      guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } } }))) : fixtureFetch(input, init));
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action ingress');

  const target = { kind: 'machine' as const, machineId: 'machine' };
  const controller = { machineId: 'machine', installationId: h.f.installation.installationId };
  const launch = { provider: { pluginId, localId: provisioner.id }, schemaVersion: 1, name: 'Team computer', choices: {} };
  const presetId = 'team-preset';
  const content = sealManagedMachinePresetContentV1({ presetId, mode: 'plain', content: { v: 1, name: launch.name, launch } });
  const presetMetadata = { id: presetId, homeId, revision: 1, owner: { kind: 'team' as const, teamId: 'team' }, controller,
    teamAcquireDelegated: true, contentEncryptionMode: 'plain' as const, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false };
  const enrolledContent = { ...content, content: replaceManagedMachinePresetLaunchNameV1({ presetId, mode: 'plain',
    content: content.content, launchName: launch.name,
    reviewedFacts: ManagedConfigurationFactsV1Schema.parse({ launch, optionStatus: 'current', prerequisites: [],
      billing: { location: 'cloud', stoppedBilling: 'unknown' }, retentionCapabilities: { supportedIntents: ['delete'] },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }),
    nativeResult: { kind: 'bound', resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: 'native' } } } })! };
  const guest = ManagedMachineV1Schema.parse({ id: 'team-guest', homeId, custodianAccountId: 'owner', controller,
    preset: { id: presetId, revision: 1, contentEncryptionMode: 'plain' }, enrolledMachineId: 'guest', allocation: 'bound',
    creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
  const { enrolledMachineId: _enrolled, ...unallocated } = guest;
  const requested = ManagedMachineV1Schema.parse({ ...unallocated, allocation: 'unsubmitted' });
  const acquisition = { selection: { kind: 'preset' as const, homeId, id: presetId, revision: 1 }, controller };
  const input = SessionSpawnNewInputV2Schema.parse({ creationKey: 'member-preset-start',
    executionTarget: { serverId: homeId, machineId: 'machine' }, directory: { kind: 'managed' },
    sessionPlacement: { kind: 'preset', homeId, presetId, projectFiles: { kind: 'none' } },
    agentTarget: { kind: 'agent', identity: { pluginId, localId: 'agent' } }, memoryEnabled: false,
    configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
      permissionIntent: { value: null, updatedAtMs: 1 }, options: {} } });
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'member-preset-start', target, input,
    sessionSpawnAdmission: projectApiTokenSessionSpawnAdmissionV1(input, { managedPresetAcquisition: acquisition }) });
  const principal = { accountId: 'member', authority: 'present_user' as const, authentication: { kind: 'account' as const, tokenEpoch: 0 } };
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-preset-start', binding: {
    serverIdentityId: homeId, accountId: 'member', custodianAccountId: 'owner', authentication: principal.authentication,
    accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: envelope.requestId, ...controller, target,
    restrictedTarget: true, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    sessionPresetAcquisition: { ...acquisition, admission: { preset: presetMetadata, presetContent: content, delegated: true } },
  } });
  // What the member's own app projects from the member's Settings before it seals the packet.
  const invocation = projectExternalActionRequesterInvocationV1({ actionId: 'session.spawn_new', target,
    account: { accountId: 'member', serverId: homeId }, authentication: principal.authentication,
    context: { actionCaller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
      sessionCreationDefaults: { context: {}, authoredChoices: {}, managedPresetAcquisition: acquisition } },
    ...(memberActions ? { requesterPolicy: { requestId: envelope.requestId!, input, settings: ActionsSettingsV1Schema.parse(memberActions), settingsVersion: 1, settingsWithheld: true } } : {}) });
  if (!invocation || 'ok' in invocation) throw new Error(`The member's app could not project its start: ${JSON.stringify(invocation)}`);
  const executionAuthorization = sealManagedControllerActionCodecV1({ authorization: root, invocation,
    material: { type: 'dataKey', machineKey: nacl.randomBytes(32) }, randomBytes: nacl.randomBytes,
    ...await readOwnInstallationRecipient(h.f.installation) });

  const guestInstallationPublicKey = Buffer.from(installationKeyPairFixture().publicKey).toString('base64url');
  const homePaths: string[] = [];
  const handovers: unknown[] = [];
  const reports: unknown[] = [];
  const post = vi.mocked(axios.post).getMockImplementation();
  if (!post) throw new Error('Missing Home boundary');
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    homePaths.push(path);
    const availability = readBundledPluginAvailabilityHttpFixture(path, args[1]);
    if (availability !== undefined) return { status: 200, data: availability };
    if (path.endsWith('/verify')) return { status: 200, data: { ok: true } };
    if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
    if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
    if (path === '/v1/machines/presets/get') return { status: 200, data: { kind: 'found', preset: { ...presetMetadata, ...content } } };
    if (newComputer && path.endsWith('/controller/admit')) return { status: 200, data: { machine: requested, presetContent: content, replayed: false } };
    if (path.endsWith('/controller/submit')) return { status: 200, data: { machine: { ...requested, allocation: 'may-exist' }, submitted: true } };
    if (path.endsWith('/controller/report')) {
      reports.push(args[1]);
      return { status: 200, data: { machine: { ...requested, allocation: 'may-exist' } } };
    }
    if (path.endsWith('/controller/admit')) return { status: 200, data: { machine: guest, presetContent: enrolledContent, replayed: true } };
    if (path.endsWith('/controller/current')) return { status: 200, data: { machine: guest } };
    if (path.endsWith('/controller/context')) return { status: 200, data: { machine: guest, requestId: envelope.requestId, presetContent: enrolledContent,
      enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture({ publicKey: guestInstallationPublicKey }, 'guest-installation') } } };
    if (path === '/v1/actions/session.spawn_new') {
      handovers.push(args[1]);
      return { status: 503, data: { error: 'fixture_guest_unavailable' } };
    }
    return post(...args);
  });
  // Reading the owner's Before rules at all would let them decide the member's start.
  const request = vi.spyOn(axios, 'request');
  const sendRequest = request.getMockImplementation();
  const ownerRuleReads: string[] = [];
  request.mockImplementation(async config => {
    if (new URL(String(config.url)).pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
      ownerRuleReads.push(String(config.method));
      return { status: 503, data: { error: 'source_unavailable' } };
    }
    if (sendRequest) return await sendRequest(config);
    throw new Error(`Unexpected Home request ${String(config.url)}`);
  });

  // The member's request reaches this Machine through the Home's relay, like every start.
  let dispatch: RpcHandler | undefined;
  registerExternalActionRpcHandler({ registerHandler: (method, handler) => {
    if (method === EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1) dispatch = handler;
  } }, { ...owner, machineId: 'machine', resolveAccountId: async () => 'owner', resolveInstallationId: () => controller.installationId,
    verifyExecutionAuthorization: async () => true });
  const reply = await dispatch!({ actionId: 'session.spawn_new', envelope, executionAuthorization,
    principal, placement: { machineId: 'machine', target } }, { authorization: ACTION_API_SERVER_ORIGIN, signal: h.signal,
    machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', ...controller, role: 'use', encryptionMode: 'plain' } });
  const relayed = parseExternalActionDaemonDispatchResultV1(reply);
  const result = relayed?.kind === 'response' ? { kind: 'response', response: relayed.prepared.response } : reply;

  const seen = JSON.stringify({ result, homePaths, ownerRuleReads });
  expect(ownerRuleReads, seen).toEqual([]);
  expect(launchedHere, seen).toBe(0);
  if (outcome === 'handed over') {
    expect(handovers, seen).toEqual([expect.objectContaining({ envelope: expect.objectContaining({
      target: { kind: 'machine', machineId: 'guest' }, input: expect.objectContaining({ creationKey: 'member-preset-start' }) }),
      managedContinuation: expect.objectContaining({ managedId: 'team-guest' }) })]);
    return;
  }
  if (newComputer) {
    // The fixture provider answers its one acquisition with a typed refusal.
    expect(reports, seen).toEqual([expect.objectContaining({ managedId: 'team-guest', presetContent: { t: 'plain',
      v: expect.objectContaining({ nativeResult: { kind: 'rejected', code: 'provider_unavailable' } }) } })]);
    expect(result, seen).toMatchObject({ response: { execution: { ok: false, errorCode: outcome } } });
    return;
  }
  // Without the member's rules the packet itself isn't valid, so nothing decides in their place.
  expect(result, seen).toMatchObject(memberActions ? { kind: 'response', response: { execution: { ok: false, errorCode: outcome } } }
    : { kind: 'invalid_request', failureCause: { nativeErrorReason: outcome } });
  if (placement === 'controller-local') expect(result, seen).toMatchObject({ response: { execution: {
    failureCause: { nativeErrorReason: TEAM_PRESET_WITHOUT_OWN_COMPUTER_REASON_V1 }, effectAttempted: false } } });
  if (needsCloudAccount) expect(result, seen).toMatchObject({ response: { execution: { failureCause: { nativeErrorReason: CLOUD_ACCOUNT_NOT_CONNECTED } } } });
  expect(homePaths.filter(path => path.endsWith('/controller/admit')), seen).toEqual([]);
  expect(handovers).toEqual([]);
}, 120_000);
