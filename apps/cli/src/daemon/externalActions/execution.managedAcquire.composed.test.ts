import { installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import axios from 'axios';
import nacl from 'tweetnacl';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { fixture as nativeFixture, roleResult } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { ApiMachineClient } from '@/api/apiMachine';
import * as installationStore from '@/daemon/identity/store';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { createMachineSetupAction, createMachineSetupPlanAction } from '@/machines/setup/machineSetupAction';
import { configuration } from '@/configuration';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { encodeStoredCredentials, updateSettings } from '@/persistence';
import { ManagedAcquireInputV1Schema, MachineSetupApplyResultV1Schema, MachineSetupReportInputV1Schema,
  MachineSetupResolveInputV1Schema, MachineSetupResolveResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import type { MachineSetupSourceV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { buildManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema,
  projectExternalActionDeploymentPreparationEnvelopeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { sealExternalActionRequesterAccountContextV1, sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { ACTION_OPERATION_RPC_METHODS_V2, ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1,
  ActionOperationRevisionEphemeralV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The private listener is an OS boundary; the installed ingress/factory and
// managed adapter/driver beneath it are production implementations.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));

it.each([false, true])('continues normal UI Create confirmation without a review digest through the installed daemon and real guest Setup/Session receivers (setup=%s)', async withSetup => {
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetServerFeaturesClientForTests(); boundary.control = null; });
  const homeId = 'srv_managed_confirmed';
  const serverUrl = 'https://session-home.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null };
  const installedCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
  const unavailable = async (): Promise<never> => { throw new Error('No provider credential is needed to rejoin this enrolled guest'); };
  const providerAuthority = createManagedProviderOperationAuthority({ materializationBaseDir: '/unused-managed-credential-boundary',
    purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
      selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
      projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
    }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
    createRedactionLease: () => ({ add() {}, close() {} }) });
  // The controller qualifies a Preset's installed provider before it opens the enrolled guest.
  const native = nativeFixture({ credentialPurposes: [] });
  const nativeManifest = native.manifest;
  native.retire();
  const provisioner = nativeManifest.contributes.machineProvisioners[0]!;
  const pluginId = 'acme.project-launch';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
      agents: [{ id: 'agent', title: 'Fixture Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
      machineProvisioners: [{ ...provisioner, billing: { location: 'local', stoppedBilling: 'not-billed' } }],
      actions: nativeManifest.contributes.actions,
    } }), files: {
      'agent.mjs': 'export function factory() { throw new Error("The Session starts on the enrolled computer"); }',
      'daemon.mjs': `import { factory } from './agent.mjs';
        export function activate(api) {
          api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
          ${nativeManifest.contributes.actions.map(({ id }) => `api.actions.register(${JSON.stringify(id)}, async () => (${JSON.stringify(roleResult(id))}));`).join('\n')}
        }`,
    },
  }, undefined, {
    additionalPluginIds: ['happier.agent.codex'],
    credentials: installedCredentials, accountActionCredentials: installedCredentials, requesterCredentials: installedCredentials,
    externalActionAccountId: 'requester', ordinaryAccountSession: true, homeServerIdentityId: homeId,
    machineAccess: { custodianAccountId: 'requester', role: 'manage' }, managedProviderOperationAuthority: providerAuthority,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  const serverId = configuration.activeServerId;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([h.signal, lifetime.signal]);
  onTestFailed(() => lifetime.abort());
  onTestFinished(() => lifetime.abort());
  await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [serverId]: {
    ...settings.servers?.[serverId], id: serverId, name: 'Managed Home', serverUrl, webappUrl: serverUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }] },
  } } }));
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('The installed daemon must expose its actual native ingress');
  const guestKeys = installationKeyPairFixture(new Uint8Array(32).fill(73));
  const guestInstallation = { version: 1 as const, installationId: 'guest-installation', createdAt: 1,
    publicKey: Buffer.from(guestKeys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(guestKeys.secretKey).toString('base64url') };
  const installation = new AsyncLocalStorage<typeof guestInstallation>();
  const readInstalledIdentity = installationStore.readInstallationIdentityIfExistsSync;
  // Installation files are the OS boundary for two physical daemon fixtures.
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(() => installation.getStore() ?? readInstalledIdentity());
  const marker = join(h.f.directory, 'setup-effect-marker');
  const setup = { scripts: [{ body: `printf 'setup\\n' >> ${JSON.stringify(marker)}`, affects: 'none' as const }] };
  const sources: MachineSetupSourceV1 = [{ kind: 'accountPreset', presetId: 'preset', presetRevision: 1, contentEncryptionMode: 'plain', setup }, { kind: 'direct', setup: {} }];
  let parentPublished!: (snapshot: ActionOperationSnapshotV1) => void;
  const parentPublication = new Promise<ActionOperationSnapshotV1>(resolve => { parentPublished = resolve; });
  let setupPublished!: (snapshot: ActionOperationSnapshotV1) => void;
  const setupPublication = new Promise<ActionOperationSnapshotV1>(resolve => { setupPublished = resolve; });
  const observePublication = (machineId: string, event: string, [payload]: unknown[]) => {
    if (event !== ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1) return;
    const publication = ActionOperationRevisionEphemeralV1Schema.parse(payload);
    expect(publication.machineId).toBe(machineId);
    if (publication.content.t !== 'plain' || publication.content.v.state !== 'succeeded') return;
    const snapshot = publication.content.v;
    if (machineId === 'machine' && snapshot.actionId === 'machines.managed.acquire') parentPublished(snapshot);
    if (machineId === 'guest' && snapshot.actionId === 'machines.setup.apply') setupPublished(snapshot);
  };
  // These are the actual Machine producers' network boundaries. Waiting for
  // their terminal push retains fixture credentials until publication settles.
  Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true,
    emit: (event, args) => observePublication('machine', event, args) }));
  const guestMachine = installation.run(guestInstallation, () => {
    const machine = new ApiMachineClient(installedCredentials.token, { id: 'guest', encryptionMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadataVersion: 0, daemonStateVersion: 0, daemonState: null, metadata: { host: 'guest', platform: 'linux', homeDir: h.f.directory,
        happyHomeDir: h.f.directory, happyCliVersion: 'test', setup: { version: 1, revision: 3, sources, exclusions: [] } } }, undefined,
      { resolveCurrentServerIdentityId: () => homeId });
    Reflect.set(machine, 'socket', createApiSessionSocketStub({ connected: true,
      emit: (event, args) => observePublication('guest', event, args),
      emitWithAck: (event, payload) => {
        if (event !== 'machine-update-metadata') return resolveApiSessionSocketDefaultAck(event, payload);
        if (!payload || typeof payload !== 'object' || !('expectedVersion' in payload)
          || typeof payload.expectedVersion !== 'number' || !('metadata' in payload)) throw new Error('Invalid Machine metadata write');
        return { result: 'success', version: payload.expectedVersion + 1, metadata: payload.metadata };
      } }));
    machine.setRPCHandlers({ spawnSession: unavailable, stopSession: async () => true, requestShutdown() {} });
    return machine;
  });
  onTestFinished(() => guestMachine.shutdown());
  const guestRpc: unknown = Reflect.get(guestMachine, 'rpcHandlerManager');
  if (!(guestRpc instanceof RpcHandlerManager)) throw new Error('Missing actual guest native handlers');
  let nativeStarts = 0;
  const artifacts: string[] = [];
  const dispatched: string[] = [];
  const setupReports: string[] = [];
  let setupOperationId: string | undefined;
  const nativeTerminalOutcomes: unknown[] = [];
  const childResults: unknown[] = [];
  const homeRequests: string[] = [];
  let rejectChildFailure!: (error: Error) => void;
  const childFailure = new Promise<never>((_resolve, reject) => { rejectChildFailure = reject; });
  void childFailure.catch(() => {});
  onTestFailed(() => console.error('Managed acquire boundary outcomes', JSON.stringify({ dispatched, childResults, homeRequests, setupReports, nativeStarts, artifacts })));
  onTestFailed(() => console.error('Managed acquire native terminal outcomes', JSON.stringify(nativeTerminalOutcomes)));
  const guest = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: '',
    mode: 'plain', ctx: null, serverId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl,
    machineActionDirectTargetTransport: { machineId: 'guest', invoke: (method, request, options) => guestRpc.invokeLocal(method, request, options),
      machineSetupApply: async request => {
        const target = request.input.targets[0];
        expect(request.input.targets).toHaveLength(1);
        if (!target) throw new Error('The actual managed continuation must have one guest Setup target');
        // Match the installed daemon's native-leaf port. Generic Machine RPC
        // is a separate authenticated ingress, not this already admitted leaf.
        const result = await createMachineSetupAction({ apiMachine: guestMachine, machineId: 'guest', homeId, installation: guestInstallation })({ ...request, input: target });
        const terminals = guestMachine.getFiniteTerminalSessions();
        nativeTerminalOutcomes.push(...(terminals?.list().map(terminal => ({ ...terminal,
          output: terminals.readBytes({ terminalId: terminal.terminalId, byteOffset: 0, maxBytes: 4096, maxChunks: 20 }),
        })) ?? []));
        return result;
      },
    },
  }, {
    runActionOperation: request => guestMachine.runActionOperation(request),
    machineSetupPlan: createMachineSetupPlanAction({ apiMachine: guestMachine, machineId: 'guest', homeId, installation: guestInstallation }),
    approvalsCreate: async ({ request }) => { artifacts.push(request.actionId); return { artifactId: 'unexpected-child-ask' }; },
    // This is the guest's native Agent-process boundary, not a child Action.
    sessionSpawnNew: async request => {
      nativeStarts++;
      expect(request.executionTarget.machineId).toBe('guest');
      return { type: 'success', disposition: 'created', sessionId: 'new-session', executionTarget: request.executionTarget,
        organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
    },
  }).executor;
  const launch = { provider: { pluginId, localId: provisioner.id }, schemaVersion: 1, name: 'enrolled', choices: {} };
  const enrollmentIdentity = { kind: 'existingUser', role: 'adopted' } as const;
  const resource = { contributionRef: { pluginId, localId: provisioner.id }, schemaVersion: 1, value: { guest: 'existing' } };
  const presetContent = { v: 1, name: 'enrolled', launch, enrollmentIdentity, setup,
    reviewedFacts: buildManagedConfigurationFactsV1({ choicesSchema: PluginJsonValueV2Schema, launch,
      controller: { machineId: 'machine', installationId: h.f.installation.installationId },
      optionStatus: 'current', billing: { location: 'unknown', stoppedBilling: 'unknown' }, prerequisites: [],
      retentionCapabilities: { supportedIntents: ['start', 'delete'] }, setup,
      preset: { id: 'preset', revision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } }) };
  // Home keeps a Preset's private content beside its row, never inside it.
  const custody = withSetup ? { presetContent: { content: { t: 'plain', v: { ...presetContent, nativeResult: { kind: 'bound', resource } } }, recipients: [] } } : {};
  const acquisition = ManagedAcquireInputV1Schema.parse({
    ...(withSetup ? { selection: { kind: 'preset', homeId, id: 'preset', revision: 1 },
      controller: { machineId: 'machine', installationId: h.f.installation.installationId }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      // The original confirmation must review the same saved Setup the guest will apply.
      presetContentOverride: { content: { t: 'plain', v: presetContent } } }
      : { enrollmentIdentity, selection: { kind: 'one-off', homeId, controller: { machineId: 'machine', installationId: h.f.installation.installationId },
      launch,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } }),
    agentStart: { directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
  });
  let enrolled = ManagedMachineV1Schema.parse({ id: 'managed', homeId, custodianAccountId: 'requester',
    ...(withSetup ? { preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' }, machineSetup: { state: 'pending' } } : { launch, resource }),
    controller: { machineId: 'machine', installationId: h.f.installation.installationId },
    allocation: 'bound',
    creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0, enrolledMachineId: 'guest',
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'confirmed-acquire', target, input: acquisition });
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'native-acquire-root', installationRecipient: installationRecipientAnswerFixture(guestKeys, h.f.installation.installationId), binding: {
    serverIdentityId: homeId, accountId: 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'plain', actionId: 'machines.managed.acquire', requestId: envelope.requestId,
    machineId: 'machine', installationId: h.f.installation.installationId, target,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, credentials: encodeStoredCredentials(credentials),
    purpose: { kind: 'external_action' }, ...await readOwnInstallationRecipient(h.f.installation), randomBytes: nacl.randomBytes,
    invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, presentUserConfirmation: {
      actionId: 'machines.managed.acquire', requestId: envelope.requestId, accountId: 'requester', serverId: homeId, target,
      inputDigest: computeActionInputApprovalDigestV1('machines.managed.acquire', acquisition),
    } } });
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(
      FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId },
        // The Home names the CLI its guests run; acquisition freezes that before it creates anything.
        guestCli: { source: 'public-release', line: '0.3', channel: 'publicdev' } } }));
    return await homeFetch(...args);
  });
  const readHome = vi.mocked(axios.get).getMockImplementation();
  const writeHome = vi.mocked(axios.post).getMockImplementation();
  if (!readHome || !writeHome) throw new Error('Missing installed Home HTTP boundary');
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    homeRequests.push(`GET ${path}`);
    if (path === '/v1/machines/guest') return { status: 200, data: { machine: {
      id: 'guest', installationId: guestInstallation.installationId, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      access: { custodian: { accountId: 'requester', displayName: 'Requester' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      metadataVersion: 0, daemonStateVersion: 0, daemonState: null,
      metadata: encodePlainMachineStoredContent({ host: 'guest', platform: 'linux', homeDir: h.f.directory,
        happyHomeDir: h.f.directory, happyCliVersion: 'test', setup: { version: 1, revision: 3, sources, exclusions: [] } }),
    } } };
    return readHome(...args);
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    homeRequests.push(`POST ${path}`);
    if (path.endsWith('/verify')) return { status: 200, data: { ok: true } };
    if (path === '/v1/machines/managed/controller/admit') return { status: 200, data: { machine: enrolled, ...custody, replayed: true } };
    if (path === '/v1/machines/managed/controller/current') return { status: 200, data: { machine: enrolled } };
    if (path === '/v1/machines/managed/controller/context') return { status: 200, data: { ...(withSetup ? { machine: enrolled } : {}), ...custody, requestId: envelope.requestId,
      enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(guestKeys, 'guest-installation') } } };
    if (path === '/v1/machines/setup/resolve') {
      const creation = { managedId: enrolled.id, preset: { id: 'preset', revision: 1 } };
      const requested = MachineSetupResolveInputV1Schema.parse(args[1]);
      return { status: 200, data: MachineSetupResolveResultV1Schema.parse('purpose' in requested ? { purpose: requested.purpose, creation } : { creation, sources: [
        { kind: 'accountPresetOpaque', presetId: 'preset', presetRevision: 1, contentEncryptionMode: 'plain',
          presetContent: { content: { t: 'plain', v: presetContent }, recipientEnvelope: null } }, { kind: 'direct', setup: {} }] }) };
    }
    if (path === '/v1/machines/setup/report') {
      const report = MachineSetupReportInputV1Schema.parse(args[1]);
      setupReports.push(report.state);
      enrolled = ManagedMachineV1Schema.parse({ ...enrolled, machineSetup: { state: report.state, operation: report.operation,
        ...(report.errorCode ? { errorCode: report.errorCode } : {}) } });
      return { status: 200, data: { ok: true } };
    }
    if (path === '/v1/actions/session.spawn_new' || path === '/v1/actions/machines.setup.plan' || path === '/v1/actions/machines.setup.apply') {
      const childAction = path === '/v1/actions/session.spawn_new' ? 'session.spawn_new'
        : path === '/v1/actions/machines.setup.plan' ? 'machines.setup.plan' : 'machines.setup.apply';
      dispatched.push(childAction);
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
      if (!request.managedContinuation) throw new Error('The actual factory must retain its creation continuation');
      // Home answers JSON, so an absent projection is absent rather than undefined.
      const deploymentPreparationAdmission = projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({
        actionId: childAction, envelope: request.envelope });
      const child = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'guest-child', installationRecipient: installationRecipientAnswerFixture(guestKeys, 'guest-installation'), binding: { ...root.binding,
        actionId: childAction, target: request.envelope.target, machineId: 'guest', installationId: 'guest-installation',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        ...(deploymentPreparationAdmission ? { deploymentPreparationAdmission } : {}),
        managedContinuation: { ...request.managedContinuation, controller: enrolled.controller,
          acquireRequestEnvelopeDigest: root.binding.requestEnvelopeDigest } } });
      const result = await installation.run(guestInstallation, () => executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: childAction, envelope: request.envelope, executionAuthorization: child,
        principal: { accountId: 'requester', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
        currentMachineId: 'guest', currentAccountId: 'requester', currentServerId: serverId, currentServerHttpBaseUrl: serverUrl,
        currentInstallationId: 'guest-installation', externalActionMachineRequestPrivateKey: guestKeys.secretKey,
        verifyExecutionAuthorization: async () => true, resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor: guest,
        prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
          purpose: { kind: 'external_action' }, machineId: 'guest', installationId: 'guest-installation', installationPrivateKey: guestKeys.secretKey,
          serverId, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl, ownCredentials: credentials,
          isCurrent: async () => true, createExecutor: () => guest }), signal,
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'guest',
          installationId: guestInstallation.installationId, role: 'manage', encryptionMode: 'plain' },
      }));
      childResults.push(result.kind === 'response' ? result.response : result);
      if (result.kind !== 'response' || !result.response.execution.ok) {
        rejectChildFailure(new Error(`Actual guest child failed: ${JSON.stringify(result.kind === 'response' ? result.response : result)}`));
      }
      expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response', response: { execution: { ok: true,
        ...(childAction === 'session.spawn_new' ? { result: { type: 'success' } } : {}) } } });
      if (result.kind !== 'response') throw new Error('The real guest receiver refused the continuation');
      if (childAction === 'machines.setup.apply') {
        const response = ExternalActionResponseEnvelopeV1Schema.parse(result.response);
        if (!response.execution.ok) throw new Error('Setup did not accept the actual guest operation');
        const operation = MachineSetupApplyResultV1Schema.parse(response.execution.result);
        setupOperationId = operation.operationId;
        const manager: unknown = Reflect.get(guestMachine, 'rpcHandlerManager');
        if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing guest Setup operation owner');
        // The HTTP boundary may deliver acceptance after native settlement;
        // wait on the actual operation, never substitute its child result.
        const settled = await installation.run(guestInstallation, () => manager.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get,
          { operationId: operation.operationId, waitForTerminal: true }, { signal, callerAuthority: 'present_user',
            machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'guest',
              installationId: guestInstallation.installationId, role: 'manage', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true }));
        childResults.push({ setupOperation: settled });
        expect(settled, JSON.stringify(settled)).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
      }
      return { status: 200, data: result.response };
    }
    return writeHome(...args);
  });
  const result = await executeExternalAction({ ...owner, actionId: 'machines.managed.acquire', envelope, executionAuthorization: authorization,
    principal: { accountId: 'requester', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
    currentMachineId: 'machine', currentAccountId: 'requester', currentInstallationId: h.f.installation.installationId,
    verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
      privateKey: h.f.installation.privateKey, installationId: h.f.installation.installationId, serverHttpBaseUrl: serverUrl }),
    signal });
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: { managedId: 'managed' } } } });
  if (result.kind !== 'response') throw new Error('The actual source factory did not accept acquisition');
  const response = ExternalActionResponseEnvelopeV1Schema.parse(result.response);
  if (!response.execution.ok) throw new Error('The actual source factory refused acquisition');
  const accepted = response.execution.result;
  if (!accepted || typeof accepted !== 'object' || Array.isArray(accepted) || !('operation' in accepted)
    || !accepted.operation || typeof accepted.operation !== 'object' || Array.isArray(accepted.operation)
    || !('operationId' in accepted.operation)) throw new Error('Missing actual operation acceptance');
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed operation observer');
  const settled = await Promise.race([childFailure, manager.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get, { operationId: accepted.operation.operationId, waitForTerminal: true }, {
    signal, callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester',
      machineId: 'machine', installationId: h.f.installation.installationId, role: 'manage', encryptionMode: 'plain' },
    verifyMachineAdmissionCurrent: async () => h.f.isHomeCurrent(),
  })]);
  expect(settled, JSON.stringify({ settled, dispatched, childResults, setupReports, nativeStarts })).toMatchObject({ kind: 'found', operation: { state: 'succeeded' } });
  expect(nativeStarts).toBe(1);
  expect(artifacts).toEqual([]);
  expect(dispatched).toEqual(withSetup ? ['machines.setup.plan', 'machines.setup.plan', 'machines.setup.apply', 'session.spawn_new'] : ['session.spawn_new']);
  const publishedParent = await Promise.race([parentPublication, childFailure]);
  expect(publishedParent).toMatchObject({ operationId: accepted.operation.operationId, state: 'succeeded' });
  if (settled && typeof settled === 'object' && 'operation' in settled && settled.operation && typeof settled.operation === 'object') {
    expect(publishedParent.revision).toBe(Reflect.get(settled.operation, 'revision'));
  }
  if (withSetup) expect(await Promise.race([setupPublication, childFailure])).toMatchObject({ operationId: setupOperationId, state: 'succeeded' });
  expect(setupReports).toEqual(withSetup ? ['running', 'succeeded'] : []);
  if (withSetup) expect(await readFile(marker, 'utf8')).toBe('setup\n');
}, 120_000);

it.each([[false, false], [true, false], [true, true]])('keeps delegated Session compute separate from requester-policy continuation (agentStart=%s, sourceAdmitted=%s)', async (hasContinuation, sourceAdmitted) => {
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });
  const homeId = 'srv_managed_session_identity';
  const serverUrl = 'https://session-home.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'controller-owner', tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
  const unavailable = async (): Promise<never> => { throw new Error('No native provider is reached at the refused Home preset read'); };
  const providerAuthority = createManagedProviderOperationAuthority({ materializationBaseDir: '/unused-managed-session-identity',
    purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
      selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
      projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
    }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
    createRedactionLease: () => ({ add() {}, close() {} }) });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    credentials, accountActionCredentials: credentials, requesterCredentials: credentials,
    externalActionAccountId: 'controller-owner', ordinaryAccountSession: true, homeServerIdentityId: homeId,
    machineAccess: { custodianAccountId: 'controller-owner', role: 'manage' }, managedProviderOperationAuthority: providerAuthority,
    accountSettings: { actionsSettingsV1: { v: 1, actions: {
      'machines.managed.acquire': { approvalRequiredSurfaces: ['agent'] },
    } } },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  // The controller's Home features read is the same network boundary as its other Home reads.
  const controllerFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const request = args[0];
    const url = new URL(typeof request === 'string' ? request : request instanceof URL ? request.href : request.url);
    if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: homeId }, guestCli: { source: 'public-release', line: '0.3', channel: 'stable' },
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } });
    return controllerFetch(...args);
  });
  const serverId = configuration.activeServerId;
  await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [serverId]: {
    ...settings.servers?.[serverId], id: serverId, name: 'Managed Session Home', serverUrl, webappUrl: serverUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }] },
  } } }));
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action ingress');
  const operationOutcomes: ActionOperationSnapshotV1[] = [];
  Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true, emit: (event, [payload]) => {
    if (event !== ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1) return;
    const publication = ActionOperationRevisionEphemeralV1Schema.parse(payload);
    if (publication.content.t === 'plain') operationOutcomes.push(publication.content.v);
  } }));
  const target = { kind: 'machine' as const, machineId: 'machine' };
  const input = ManagedAcquireInputV1Schema.parse({ selection: { kind: 'preset', homeId, id: 'delegated-preset', revision: 1 },
    controller: { machineId: 'machine', installationId: h.f.installation.installationId },
    ...(hasContinuation ? { agentStart: { directory: { kind: 'managed' }, agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } } } } : {}),
  });
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'member-session-acquire', target, input });
  const sessionActionOrigin = { v: 1 as const,
    caller: { kind: 'session' as const, sessionId: 'member-session', starterDepth: 0, turnDepth: 0 },
    sourceTurnId: 'member-turn', requestId: envelope.requestId!, callerPermissionMode: 'default' as const,
    // The member's source host admitted this Agent start with the member's policy before Home signed it.
    ...(sourceAdmitted ? { agentStartAdmission: { workDepth: 1, workspaceWrites: 'deny' as const } } : {}) };
  const principal = { accountId: 'team-member', authority: 'account_automation' as const,
    authentication: { kind: 'account' as const, tokenEpoch: 0 }, sessionActionOrigin };
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-member-session-acquire', binding: {
    serverIdentityId: homeId, accountId: principal.accountId, authentication: principal.authentication,
    sessionActionOrigin, custodianAccountId: 'controller-owner',
    sessionActionSource: { machineId: 'source-machine', installationId: 'source-installation' },
    accountEncryptionMode: 'plain', actionId: 'machines.managed.acquire', requestId: envelope.requestId,
    machineId: 'machine', installationId: h.f.installation.installationId, target, admittedMachineRole: 'use', managedAcquireDelegation: true,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const authorization = sealManagedControllerActionCodecV1({ authorization: root,
    material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(41) },
    ...await readOwnInstallationRecipient(h.f.installation), randomBytes: nacl.randomBytes });
  const writeHome = vi.mocked(axios.post).getMockImplementation();
  if (!writeHome) throw new Error('Missing canonical Home HTTP boundary');
  const homePaths: string[] = [];
  const readHome = vi.mocked(axios.get).getMockImplementation();
  if (!readHome) throw new Error('Missing canonical Home read boundary');
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    homePaths.push(`GET ${path}`);
    if (path === '/v1/account/profile') return { status: 200, data: { id: 'controller-owner' } };
    // The custodian's Action automation index is a Home read with no rows here.
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
    // A controller credential cannot read the member's source Session policy.
    if (path === '/v2/sessions/member-session') return { status: 403, data: { error: 'forbidden' } };
    return readHome(...args);
  });
  onTestFailed(() => { if (!hasContinuation || sourceAdmitted) expect(homePaths, JSON.stringify(homePaths)).toContain('POST /v1/machines/presets/get'); });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    homePaths.push(`POST ${path}`);
    if (path.endsWith('/verify')) return { status: 200, data: { ok: true } };
    // A legitimate Home refusal after preflight discriminates requester custody
    // from the unrelated controller credential without executing a provider.
    if (path === '/v1/machines/presets/get') return { status: 200, data: { kind: 'refused', code: 'credential_unavailable' } };
    return writeHome(...args);
  });
  const invoke = (caller = principal, proof = authorization, current = true) => executeExternalAction({ ...owner,
    actionId: 'machines.managed.acquire', envelope, executionAuthorization: proof, principal: caller,
    currentMachineId: 'machine', currentAccountId: 'controller-owner', currentInstallationId: h.f.installation.installationId,
    verifyExecutionAuthorization: async () => current, signal: h.signal });
  expect(await invoke({ ...principal, sessionActionOrigin: { ...sessionActionOrigin,
    caller: { ...sessionActionOrigin.caller, sessionId: 'unrelated-source-session' } } }))
    .toMatchObject({ kind: 'invalid_request', errorCode: 'invalid_envelope' });
  expect(await invoke(principal, authorization, false)).toMatchObject({ kind: 'invalid_request', errorCode: 'invalid_envelope' });
  if (sourceAdmitted) {
    // The stamp counts only as part of the Home-signed origin, never as a caller claim.
    const { agentStartAdmission: _stamp, ...unstamped } = sessionActionOrigin;
    expect(await invoke({ ...principal, sessionActionOrigin: unstamped }))
      .toMatchObject({ kind: 'invalid_request', errorCode: 'invalid_envelope' });
  }
  const { managedAcquireDelegation: _delegation, ...ordinaryBinding } = root.binding;
  const ordinary = sealManagedControllerActionCodecV1({ authorization: { ...root, binding: ordinaryBinding },
    material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(41) },
    ...await readOwnInstallationRecipient(h.f.installation), randomBytes: nacl.randomBytes });
  expect(await invoke(principal, ordinary)).toMatchObject({ kind: 'response', response: { execution: {
    ok: false, errorCode: 'approval_context_unavailable',
  } } });
  expect(homePaths).not.toContain('POST /v1/machines/presets/get');
  const result = await invoke();
  // The signed source admission replaces the controller's refusal; a stamped
  // continuation proceeds like delegated compute to the Home preset read, and
  // the controller never re-admits with a read of the member's Session policy.
  if (hasContinuation && !sourceAdmitted) {
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response', response: { execution: {
      ok: false, errorCode: 'approval_context_unavailable',
    } } });
    expect(homePaths).not.toContain('GET /v2/sessions/member-session');
    expect(homePaths).not.toContain('POST /v1/machines/presets/get');
    expect(operationOutcomes).toEqual([]);
    return;
  }
  expect(result, JSON.stringify({ result, operationOutcomes })).toMatchObject({ kind: 'response', response: { execution: {
    ok: true, result: { status: 'accepted' },
  } } });
  if (result.kind !== 'response') throw new Error('The installed ingress did not accept delegated compute');
  const response = ExternalActionResponseEnvelopeV1Schema.parse(result.response);
  if (!response.execution.ok) throw new Error('The installed executor refused delegated compute');
  const accepted = response.execution.result;
  if (!accepted || typeof accepted !== 'object' || Array.isArray(accepted)
    || !('operationId' in accepted)) throw new Error('Missing installed operation acceptance');
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed operation observer');
  // Observe through the real read handler in the same member scope Home admitted.
  // Foreign requester operations are not published to the custodian's socket.
  const settled = await manager.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get,
    { operationId: accepted.operationId, waitForTerminal: true }, { signal: h.signal,
      rpcContext: { machineAdmission: { actorAccountId: root.binding.accountId, custodianAccountId: root.binding.custodianAccountId,
        machineId: root.binding.machineId, installationId: root.binding.installationId, role: 'use', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => h.f.isHomeCurrent() },
    });
  // A stamped continuation passes the controller's Session-start preflight on the
  // signed source admission alone and reaches the same Home preset read.
  expect(homePaths.filter(path => path === 'POST /v1/machines/presets/get'), JSON.stringify({ homePaths, settled })).toHaveLength(1);
  expect(homePaths).not.toContain('GET /v2/sessions/member-session');
  expect(settled).toMatchObject({ kind: 'found', operation: { state: 'failed', error: { errorCode: 'credential_unavailable' } } });
}, 120_000);
