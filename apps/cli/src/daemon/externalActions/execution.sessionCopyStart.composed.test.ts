import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { resetAccountEncryptionCurrentnessHttpCacheForTests } from '@/api/client/accountEncryptionCurrentness';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC } from '@happier-dev/protocol/machines/machineAccessV1';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, deriveWorkspaceSyncRelationshipId, ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionResponseV2, projectExternalActionAccountMaterialV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { readSessionStartCopySourceV1, readStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { sealExternalActionRequesterAccountContextV1, sealSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectSessionSpawnNewActionInputV2, SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { WorkspaceSyncSourceExecutionV1Schema, WorkspaceSyncSourceRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { projectSessionStartCopyAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import type { ApiMachineClient } from '@/api/apiMachine';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { prepareProjectOpenReceiptPersistence } from '@/daemon/actionOperations/projectOpenReceiptPersistence';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import * as installationStore from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { encodeRequesterCredentials, encodeStoredCredentials, updateSettings } from '@/persistence';
import { registerProjectOpenRpcHandlers } from '@/rpc/handlers/projects/registerProjectOpenRpcHandlers';
import { createScmBackendRegistry } from '@/scm/registry';
import type { SessionSpawnDirectTargetTransport } from '@/session/actions/cliActionDeps/types';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import type { PrivateProjectSyncNetwork } from '@/workspaces/activation/privateProjectSyncEffect';
import type { WorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { createWorkspaceRootOwnershipManager } from '@/workspaces/sync/workspaceSyncRootOwnership';
import { installationKeyFingerprintsFixture, installationKeyPairFixture, installationKeysAnswerFixture, installationRecipientAnswerFixture,
  installationRecipientFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { executeExternalAction } from './executeExternalAction';
import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { prepareWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { placeWorkflowPoolRunV1, readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { dispatchInstalledWorkflowSessionStart } from '@/api/installedWorkflowActionAuthorization';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { createCliAccountScopedCryptoMaterialSnapshot, resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { matchesCommittedWorkflowSessionCopySource, resolveWorkflowSessionProjectCopyPlacement,
  type AdmitWorkflowSessionCopySource } from '@/daemon/workflows/workflowSessionProjectCopy';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH, type WorkflowRunStorageOperation } from '@/daemon/workflows/workflowRunStorageClient';
import { createEncryptedWorkflowRunKeyCensusFixture, createPlainWorkflowRunKeyCensusFixture,
  createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import type { StoredCredentials } from '@/persistence';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
// Two computers share this process: the guest's own one reads its own installation identity.
const installed = vi.hoisted(() => ({ read: (): import('@happier-dev/protocol').MachineInstallationIdentityV1 | null => null }));
vi.mock('@/daemon/identity/store', async importOriginal => {
  const actual = await importOriginal<typeof import('@/daemon/identity/store')>();
  return { ...actual, readInstallationIdentityIfExistsSync: (...args: Parameters<typeof actual.readInstallationIdentityIfExistsSync>) =>
    installed.read() ?? actual.readInstallationIdentityIfExistsSync(...args) };
});

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const homeId = 'srv_session_copy_start';
let homes = 0;
const sourceMachineId = 'guest-laptop';
const signIn = (sub: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 0,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null });

/**
 * A guest presses Start in the App with "copy once" onto another person's computer. The signed request enters that
 * computer's own receiver; the guest's computer answers through its own receiver. Home, the sockets, the copy engine
 * and the Agent's process are the boundaries.
 */
async function createSharedComputer(kind: 'Project on a server' | 'folder', access: 'Full' | 'Restricted' = 'Full', workflow?: Readonly<{ mode: 'plain' | 'e2ee'; credentials: StoredCredentials; presentStart?: 'shared' | 'sameAccount' }>) {
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); boundary.control = null; installed.read = () => null; resetServerFeaturesClientForTests();
    resetInMemoryAccountSettingsContextForTests(); resetAccountEncryptionCurrentnessHttpCacheForTests(); });
  // Each case has its own Home address: the process keeps what it observed about an Account per Home.
  const serverUrl = `https://session-home-${++homes}.test`;
  const workflowCredentials = workflow?.credentials;
  let beforeTransfer: ((directory: string) => void) | undefined;
  const owner = workflow?.presentStart === 'shared' ? signIn('requester') : workflowCredentials ?? signIn('requester');
  const guest = workflowCredentials ?? signIn('member');
  const sourceAccountId = workflow?.presentStart === 'shared' ? 'member' : workflowCredentials ? 'requester' : 'member';
  const role = workflowCredentials && workflow?.presentStart !== 'shared' ? 'manage' as const : 'use' as const;
  const mode = workflow?.mode ?? 'plain';
  const currentness = createAccountEncryptionCurrentnessRequestFixture(guest);
  const writePolicy = mode === 'e2ee'
    ? admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }) : admitAccountWritePolicy({ mode });
  let admitWorkflowSource: AdmitWorkflowSessionCopySource | undefined;
  const restrictedSignIn = (installationId: string) => ({ encryption: null, token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester',
    sid: 'restricted-sign-in', provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
    restrictedMachine: { v: 1, homeId, machineId: 'machine', installationId } })).toString('base64url')}.signature` });
  let machine: ApiMachineClient | undefined;
  let session: ReturnType<typeof V2SessionByIdResponseSchema.parse>['session'] | undefined;
  let failLaunch = false;
  const launches: Array<{ directory: string; files: string[]; notes: string }> = [];
  const transport: SessionSpawnDirectTargetTransport = { machineId: 'machine',
    readMachineMetadataSnapshot: () => {
      if (!machine) throw new Error('Missing installed Machine');
      return machine.getMachineMetadataSnapshot();
    },
    prepare: (request, options) => prepareSessionCreationTarget({ request, signal: options?.signal }),
    spawnedSession: {
      spawn: async request => {
        const files = await readdir(request.directory);
        launches.push({ directory: request.directory, files,
          notes: files.includes('notes.md') ? await readFile(join(request.directory, 'notes.md'), 'utf8') : '' });
        if (failLaunch) throw new Error('The Agent process did not come up');
        const id = `copied-session-${launches.length}`;
        const metadata = { ...buildCommittedLaunchMetadata({ options: request, directory: request.directory }),
          ...(request.sessionCreationCorrespondence ? { sessionCreationCorrespondenceV1: request.sessionCreationCorrespondence } : {}) };
        const fields = buildSessionMetadataEnvelopeCreateFields({ credentials: guest, metadata, agentState: null, accountEncryptionMode: mode,
          writePolicy, ...(guest.encryption?.type === 'legacy'
            ? { storedContentMode: 'e2ee', encryptionKey: guest.encryption.secret, encryptionVariant: 'legacy', preparedFinalSessionId: id }
            : { storedContentMode: 'plain' }) });
        session = V2SessionByIdResponseSchema.parse({ session: { ...createSessionNotificationContextFixture(id), encryptionMode: mode,
          metadataLayoutVersion: fields.metadataLayoutVersion, metadataVersion: 0, metadata: fields.sharedMetadata.ciphertext,
          ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, displayProjectionV1: fields.displayProjectionV1 } }).session;
        return { type: 'success', sessionId: id,
          sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
      },
      resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
    } };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    requesterCredentials: owner, externalActionAccountId: 'requester', ordinaryAccountSession: true, serverUrl, homeServerIdentityId: homeId,
    additionalAccountCredentials: [guest],
    ...(workflowCredentials ? { accountActionCredentials: owner, accountActionEncryptionMode: mode, readAdditionalHttpResponse: async (url, config) => {
      const bearer = Object.entries(config?.headers ?? {}).find(([name]) => name.toLowerCase() === 'authorization')?.[1];
      if (bearer !== `Bearer ${owner.token}` && (!workflow?.presentStart || bearer !== `Bearer ${guest.token}`)) return undefined;
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return currentness();
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (path === '/v2/account/settings' && mode === 'e2ee') return { status: 200, data: { version: 0,
        content: sealAccountSettingsV2RawContent({ credentials: owner, raw: {}, envelopeKind: 'encrypted',
          randomBytes: nacl.randomBytes, writePolicy }) } };
      return undefined;
    } } : {}),
    ...(access === 'Restricted' ? { accountActionCredentials: owner, installedSignIn: restrictedSignIn } : {}),
    machineRpcMethods: [RPC_METHODS.CAPABILITIES_DETECT, RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, RPC_METHODS.PROJECTS_OPEN],
    agentIsolationEnabled: false, machineAccess: { custodianAccountId: 'requester', role },
    resolveSessionSpawnDirectTargetTransport: () => transport,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  machine = h.machine;
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => ['/v1/features', '/v1/features/authenticated'].includes(new URL(args[0] instanceof Request ? args[0].url : args[0]).pathname)
    ? Response.json(FeaturesResponseSchema.parse({ features: workflow?.presentStart
      ? { workflows: { enabled: true }, automations: { enabled: true } } : {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } })) : homeFetch(...args));
  resetServerFeaturesClientForTests();
  const serverId = configuration.activeServerId;
  await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [serverId]: {
    ...settings.servers?.[serverId], id: serverId, name: 'Session Home', serverUrl, webappUrl: serverUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact',
    homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
      endpoints: [{ kind: 'https', url: serverUrl }] },
  } } }));

  // The guest's computer.
  const keys = installationKeyPairFixture(new Uint8Array(32).fill(32));
  const sourceInstallation = { machineId: sourceMachineId, installationId: '22222222-2222-4222-8222-222222222222' };
  const sourceIdentity = { version: 1 as const, installationId: sourceInstallation.installationId, createdAt: 1,
    publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
  const atSource = new AsyncLocalStorage<true>();
  installed.read = () => atSource.getStore() ? sourceIdentity : null;
  // A Restricted computer keeps the copied folder below its own home.
  vi.stubEnv('HOME', h.f.directory);
  const folder = join(h.f.directory, 'guest-notes');
  await mkdir(folder);
  await writeFile(join(folder, 'notes.md'), 'first version');
  const copied: string[] = [];
  let sourceOnline = true;
  const adapter: Pick<WorkspaceSyncHandoffAdapter, 'prepare' | 'finalize' | 'commit' | 'preparePrivateExecution'> = {
    // A Restricted computer opens the new folder's own side first; only the transfer itself is replaced here.
    preparePrivateExecution: async request => {
      const nativeSync = await request.createNativeSync({ network: {} as PrivateProjectSyncNetwork,
        configuration: { serverId: homeId, machineId: 'machine', accountId: sourceAccountId, snapshot: request.snapshot, agent: { executablePath: process.execPath } },
        ...(request.placeCopyOnDaemon ? { daemonFiles: { stateDirectory: join(h.f.directory, 'copy-state'),
          rootOwnershipManager: createWorkspaceRootOwnershipManager({ lockDirectory: join(h.f.directory, 'copy-locks') }) } } : {}) });
      return { ...request, nativeSync };
    },
    prepare: async request => {
      beforeTransfer?.(request.targetRootPath);
      copied.push(request.targetRootPath);
      await mkdir(request.targetRootPath, { recursive: true });
      await writeFile(join(request.targetRootPath, 'notes.md'), await readFile(join(folder, 'notes.md'), 'utf8'));
      return {} as Awaited<ReturnType<WorkspaceSyncHandoffAdapter['prepare']>>;
    },
    finalize: async () => ({}) as Awaited<ReturnType<WorkspaceSyncHandoffAdapter['finalize']>>,
    commit: async () => ({}) as Awaited<ReturnType<WorkspaceSyncHandoffAdapter['commit']>>,
  };
  const sourceDaemon = await atSource.run(true, async () => {
    const receipts = join(h.f.directory, 'guest-receipts');
    const operations = createHostActionOperationRuntime({ serverId: homeId, machineId: sourceMachineId, resolveAccountId: async () => sourceAccountId,
      projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence({ directory: receipts, keyPath: join(h.f.directory, 'guest-receipt-key'),
        accountId: sourceAccountId, machineId: sourceMachineId }) });
    const manager = new RpcHandlerManager({ scopePrefix: sourceMachineId, localMachineId: sourceMachineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: sourceMachineId,
        resolveInstallationId: () => sourceInstallation.installationId, resolveCustodianAccountId: async () => sourceAccountId,
        resolveHomeServerIdentityId: async () => homeId, verifyMachineAdmission: async () => true }),
      prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
        purpose: request.purpose ?? { kind: 'external_action' }, machineId: sourceMachineId, serverId: homeId, serverHttpBaseUrl: serverUrl,
        ownCredentials: guest, admitsWorkflowSessionCopySource: request => admitWorkflowSource?.(request), resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: sourceMachineId, serverIdentityId: homeId }),
        createExecutor: () => { throw new Error('A file source must not obtain an Account executor'); } }) });
    registerProjectOpenRpcHandlers(manager, { serverId: homeId, machineId: sourceMachineId, observeSessionCopySource: operations.observeSessionCopySource,
      runtime: { serverId: homeId, serverHttpBaseUrl: serverUrl, machineId: sourceMachineId, accountId: sourceAccountId,
        readCredentials: async () => guest, workspaceSyncAdapter: adapter as WorkspaceSyncHandoffAdapter } });
    return manager;
  });
  const packets: unknown[] = [];
  Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: async (event, raw) => {
    const packet = raw as Record<string, unknown>;
    if (event === 'machine-update-metadata') return { result: 'success', metadata: packet.metadata, version: Number(packet.expectedVersion) + 1 };
    packets.push(raw);
    if (!sourceOnline) return { ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable', effectAttempted: false,
      machineAvailabilityDiagnostic: MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC };
    const execution = WorkspaceSyncSourceExecutionV1Schema.parse({ method: packet.method, requestId: packet.requestId, params: packet.params,
      externalActionExecution: packet.externalActionExecution });
    const routing = WorkspaceSyncSourceRoutingV1Schema.parse(packet.workspaceSyncSourceRouting);
    return { ok: true, result: await atSource.run(true, () => sourceDaemon.handleRequest({ method: execution.method, params: execution.params,
      requestId: execution.requestId, callerAuthority: workflowCredentials && !workflow?.presentStart ? 'account_automation' : 'present_user', machineAdmission: routing.sourceContext!.machineAdmission,
      callerInputAuthorization: execution.externalActionExecution.authorization, workspaceSyncSourceRouting: routing,
      workspaceSyncSourceExecution: execution })) };
  } }));

  await h.machine.updateMachineMetadata(metadata => {
    if (!metadata) throw new Error('Missing installed Machine metadata');
    return MachinePublishedMetadataV1Schema.parse({ ...metadata, isolationPolicyV1: { agentNativeSandboxEnabled: false, configuredSandboxes: {},
      workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } } });
  });
  // On a Restricted computer the Machine client holds that computer's own sign-in.
  if (access === 'Restricted') Reflect.set(h.machine, 'token', restrictedSignIn(h.f.installation.installationId).token);

  // The shared computer's receiver.
  const ingress = h.daemon.externalActionIngressOwner;
  if (!ingress) throw new Error('Missing installed external Action ingress');
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine RPC receiver');
  registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager: manager });
  // The same wiring as the daemon's own, with the copy engine at the boundary.
  const isolation = { enabled: false };
  registerProjectOpenRpcHandlers(manager, { serverId: homeId, machineId: 'machine', runtime: { serverId: homeId, serverHttpBaseUrl: serverUrl,
    machineId: 'machine', accountId: 'requester', registry: createScmBackendRegistry([]), readCredentials: async () => workflow?.presentStart ? owner : workflowCredentials ?? null,
    readAgentIsolation: () => isolation, workspaceSyncAdapter: adapter as WorkspaceSyncHandoffAdapter,
    privateCheckout: { prepareNativeOperation: input => h.machine.prepareNativeOperation(input) },
    callWorkspaceSource: request => h.machine.callWorkspaceSyncProjectSource(request) } });
  const admission = { actorAccountId: sourceAccountId, custodianAccountId: 'requester', machineId: 'machine',
    installationId: h.f.installation.installationId, role, encryptionMode: mode };
  const invokeNative = (request: Parameters<typeof machineRpc.callExactMachineRpc>[0]) => request.method === RPC_METHODS.CAPABILITIES_DETECT
    ? Promise.resolve({ protocolVersion: 1, results: { 'cli.acme.project-launch/agent': { ok: true, checkedAt: 1, data: {
      installed: true, version: '1.0', latestVersion: null, update: { supported: false, command: null },
      signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
      install: { available: false, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] } } } })
    : manager.invokeLocal(request.method, request.prepareRequest ? request.prepareRequest() : request.request, { signal: request.signal,
      verifiedPeerAuthority: 'present_user', rpcContext: { machineAdmission: admission, verifyMachineAdmissionCurrent: async () => h.f.isHomeCurrent() } });
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(invokeNative);
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(invokeNative);

  const workspace = { v: 2 as const, kind: 'managed' as const, serverId: homeId, workspaceId: 'server-project', managedId: 'attached-workspace',
    controller: sourceInstallation, rootPath: folder };
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    const asGuest = args[1]?.headers?.Authorization === `Bearer ${guest.token}`;
    if (path === '/v1/account/profile' && asGuest) return { status: 200, data: { id: sourceAccountId } };
    if (path === '/v1/machines/machine' && asGuest && (!workflowCredentials || workflow?.presentStart)) return { status: 200, data: { machine: { id: 'machine', metadata: null, metadataVersion: 0,
      daemonState: null, daemonStateVersion: 0, storageMode: 'plain', ...installationRecipientAnswerFixture(h.f.installation, h.f.installation.installationId),
      access: { custodian: { accountId: 'requester', displayName: 'Owner' }, role, resourceMode: mode, accessState: 'ready' } } } };
    if (session && path === `/v2/sessions/${session.id}`) return { status: 200, data: { session } };
    return get(...args);
  });
  const key = { kind: 'workspace-ref' as const, serverId: homeId, id: workspace.workspaceId };
  const projectRows = createProjectAccountRowsHttpBoundary(workflow?.presentStart ? [] : [{ key, revision: 1, content: createProjectAccountRowCipherV1({ mode: 'plain',
    material: null, randomBytes: nacl.randomBytes }).seal({ key, value: { v: 2, kind: 'managed', id: workspace.workspaceId, serverId: homeId,
    managedId: workspace.managedId, controller: workspace.controller, rootPath: workspace.rootPath, createdAtMs: 1 } }) }]);
  const { installationMlDsa65PublicKey: _verifier, ...sourceRecipient } = installationKeysAnswerFixture(keys, sourceInstallation.installationId);
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('session.spawn_new')) return { status: 200, data: { ok: true } };
    if (path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
    if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
    // The shared computer asks with its own key for the guest's computer.
    if (path === '/v1/machines/machine/admission/verify' && typeof args[1] === 'object' && args[1] && 'workspaceSyncSourceRouting' in args[1]) return { status: 200, data: { v: 1, ok: true, destinationRecipient: sourceRecipient,
      destinationInstallation: { ...sourceInstallation, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(sourceIdentity) } } };
    if (path.startsWith('/v1/account/project-rows/')) return projectRows(String(args[0]), args[1]);
    return post(...args);
  });

  const ownRecipient = await readOwnInstallationRecipient(h.f.installation);
  /** What the App signs for one press on Start. New Session always sends where the chat is filed, also when nothing is chosen. */
  const sign = (requestId: string) => {
    const target = { serverId: homeId, machineId: 'machine' };
    const input = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey: requestId, executionTarget: target,
      directory: { kind: 'managed' }, organizationPlacement: { folderId: null, tagIds: [] },
      sessionPlacement: { kind: 'machine', target, projectFiles: { kind: 'copy_once' }, projectFilesSource: kind === 'folder'
        ? { target: { serverId: homeId, machineId: sourceMachineId }, directory: folder } : { kind: 'managed', workspace } },
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } }, memoryEnabled: false,
      configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1, selectionSource: 'inherited' },
        permissionIntent: { value: null, updatedAtMs: 1 }, options: {} } }));
    const scope = readSessionStartCopySourceV1(input, requestId);
    if (!scope) throw new Error('Expected the chosen files');
    const actionTarget = { kind: 'machine' as const, machineId: 'machine' };
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target: actionTarget, input,
      workspaceSyncAdmission: projectSessionStartCopyAdmissionInputV1('session.spawn_new', input, requestId) });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `home-signed-${requestId}`, binding: {
      serverIdentityId: homeId, accountId: 'member', custodianAccountId: 'requester', admittedMachineRole: 'use',
      authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId,
      machineId: 'machine', installationId: h.f.installation.installationId, target: actionTarget, ...(access === 'Restricted' ? { restrictedTarget: true } : {}),
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(requestId), sourceWorkspaceRefId: scope.source.workspaceId,
        source: { ...sourceInstallation, actorAccountId: 'member', custodianAccountId: 'member', role: 'manage', encryptionMode: 'plain' } } } });
    const own = installationRecipientAnswerFixture(h.f.installation, h.f.installation.installationId);
    const withSource = { ...root, sessionProjectFilesSource: sealSessionStartCopySourceV1({ authorization: root, scope,
      receivingInstallation: { machineId: 'machine', ...own },
      receiver: { ...ownRecipient, executorKeyPin: { machineId: 'machine',
        ...installationKeyFingerprintsFixture(Buffer.from(h.f.installation.publicKey, 'base64url')) } } as never,
      source: { ...sourceInstallation, ...installationRecipientFixture(keys, sourceInstallation.installationId),
        executorKeyPin: { machineId: sourceMachineId, ...installationKeyFingerprintsFixture(keys.publicKey) } },
      randomBytes: nacl.randomBytes }) };
    // A Restricted computer never receives the guest's sign-in.
    if (access === 'Restricted') return { envelope, authorization: withSource };
    const authorization = sealExternalActionRequesterAccountContextV1({ authorization: withSource, credentials: encodeStoredCredentials(guest),
      purpose: { kind: 'external_action' }, ...ownRecipient, randomBytes: nacl.randomBytes,
      invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, presentUserConfirmation: {
        actionId: 'session.spawn_new', requestId, accountId: 'member', serverId: homeId, target: actionTarget,
        inputDigest: computeActionInputApprovalDigestV1('session.spawn_new', input) } } });
    return { envelope, authorization };
  };
  const start = async ({ envelope, authorization }: ReturnType<typeof sign>) => {
    const result = await executeExternalAction({ ...ingress, actionId: 'session.spawn_new', envelope, executionAuthorization: authorization,
      principal: { accountId: 'member', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
      currentMachineId: 'machine', currentAccountId: 'requester', currentInstallationId: h.f.installation.installationId,
      verifyExecutionAuthorization: async () => true, machineAdmission: admission, signal: h.signal });
    if (result.kind !== 'response' || !('execution' in result.response)) throw new Error(JSON.stringify(result));
    return result.response.execution;
  };
  const signRun = async (runId: string, placement: 'direct' | 'pool') => {
    const actionId = 'workflow.run.start';
    const receiver = { serverId: homeId, machineId: 'machine' };
    const source = { directory: folder, target: { serverId: homeId, machineId: sourceMachineId } };
    const fileSelection = { projectFiles: { kind: 'copy_once' } as const, projectFilesSource: source };
    const project = placement === 'pool' ? placeWorkflowPoolRunV1(receiver, fileSelection)
      : { machineId: receiver.machineId, directory: folder, sessionPlacement: { kind: 'machine' as const, target: receiver, ...fileSelection } };
    const target = { kind: 'machine' as const, machineId: receiver.machineId, project };
    const input = { runId, source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
    }, blocks: [
      { kind: 'step', id: 'start', execution: { conversation: { kind: 'fresh' } },
        document: { text: 'Start in the copied folder.', references: [], attachments: [] } },
    ] } } };
    const scope = readStartCopySourceV1(actionId, input, runId, target);
    if (!scope) throw new Error('Missing copy source');
    const authentication = { kind: 'account' as const, tokenEpoch: 0 };
    const binding = { serverIdentityId: homeId, accountId: sourceAccountId, authentication, actionId, requestId: runId, target };
    const accountMaterial = resolveCliAccountScopedCryptoMaterial(guest);
    const material = accountMaterial ? projectExternalActionAccountMaterialV2(accountMaterial) : null;
    const envelope = material ? sealExternalActionRequestV2({
      binding, input, material, writePolicy: 'invocation', sessionStartCopy: true,
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes: nacl.randomBytes,
    }) : ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: runId, target, input,
      workspaceSyncAdmission: projectSessionStartCopyAdmissionInputV1(actionId, input, runId, target) });
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `home-signed-${runId}`, binding: {
      ...binding, custodianAccountId: 'requester', admittedMachineRole: role, accountEncryptionMode: mode,
      machineId: 'machine', installationId: h.f.installation.installationId,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(envelope.v === 2 ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
      workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(runId), sourceWorkspaceRefId: scope.source.workspaceId,
        source: { ...sourceInstallation, actorAccountId: sourceAccountId, custodianAccountId: sourceAccountId,
          role: 'manage', encryptionMode: mode } } } });
    const own = installationRecipientAnswerFixture(h.f.installation, h.f.installation.installationId);
    const executorKeyPin = mode === 'e2ee' ? { machineId: 'machine',
      ...installationKeyFingerprintsFixture(Buffer.from(h.f.installation.publicKey, 'base64url')) } : undefined;
    const withSource = { ...root, sessionProjectFilesSource: sealSessionStartCopySourceV1({ authorization: root, scope,
      receivingInstallation: { machineId: 'machine', ...own }, receiver: { ...ownRecipient, executorKeyPin },
      source: { ...sourceInstallation, ...installationRecipientFixture(keys, sourceInstallation.installationId),
        ...(mode === 'e2ee' ? { executorKeyPin: { machineId: sourceMachineId, ...installationKeyFingerprintsFixture(keys.publicKey) } } : {}) },
      ...(mode === 'e2ee' ? { accountProofKeys: resolveAccountProofKeys(guest) } : {}), randomBytes: nacl.randomBytes }) };
    const authorization = sealExternalActionRequesterAccountContextV1({ authorization: withSource, credentials: await encodeRequesterCredentials(guest),
      purpose: { kind: 'external_action' }, ...ownRecipient, executorKeyPin,
      ...(mode === 'e2ee' ? { accountProofKeys: resolveAccountProofKeys(guest) } : {}), randomBytes: nacl.randomBytes,
      invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, presentUserConfirmation: {
        actionId, requestId: runId, accountId: sourceAccountId, serverId: homeId, target,
        inputDigest: computeActionInputApprovalDigestV1(actionId, input) } } });
    const execute = (signal?: AbortSignal) => executeExternalAction({ ...ingress, actionId, envelope,
      executionAuthorization: authorization, principal: { accountId: sourceAccountId, authority: 'present_user', authentication },
      currentMachineId: 'machine', currentAccountId: 'requester', currentInstallationId: h.f.installation.installationId,
      externalActionMachineRequestPrivateKey: Buffer.from(h.f.installation.privateKey, 'base64url'),
      verifyExecutionAuthorization: async () => true, machineAdmission: admission, signal: signal ?? h.signal });
    return Object.assign(execute, {
      readResponse(answer: Awaited<ReturnType<typeof execute>>) {
        return answer.kind === 'response' && answer.response.v === 2 && envelope.v === 2 && material
          ? openExternalActionResponseV2({ envelope: answer.response, request: envelope, binding, material }) : answer;
      },
    });
  };
  return { sign, start, signRun, prepareTarget: transport.prepare, currentness,
    machine: h.machine,
    setBeforeTransfer: (f: ((directory: string) => void) | undefined) => { beforeTransfer = f; },
    waitForOperation: h.machine.waitForActionOperationCompletion.bind(h.machine), launches, copied, packets, folder, serverUrl, serverId, ingress, admission, signal: h.signal,
    receiverInstallation: h.f.installation, sourceInstallation,
    sourceKeys: keys, setWorkflowSourceAdmission: (admit: AdmitWorkflowSessionCopySource) => { admitWorkflowSource = admit; },
    failLaunches: (value: boolean) => { failLaunch = value; }, sourceGoesOffline: () => { sourceOnline = false; } };
}

// The owner turned separate users off, so a guest's Session on a Restricted computer brings its files too.
it.each([['Full', 'Project on a server'], ['Full', 'folder'], ['Restricted', 'folder']] as const)('starts a guest\'s Session on a %s computer with the files of their %s', async (access, kind) => {
  const ctx = await createSharedComputer(kind, access);
  const first = ctx.sign('first-start');
  ctx.failLaunches(true);
  const unlaunched = await ctx.start(first);
  expect(unlaunched.ok).toBe(false);
  expect(ctx.launches, JSON.stringify(unlaunched)).toEqual([{ directory: expect.any(String), files: ['notes.md'], notes: 'first version' }]);

  ctx.failLaunches(false);
  await writeFile(join(ctx.folder, 'notes.md'), 'second version');
  const again = await ctx.start(first);
  if (access === 'Full') {
    // The same request again finds its folder, and asks the guest's computer for nothing new.
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true });
    expect(ctx.launches[1]).toEqual(ctx.launches[0]);
  } else {
    // A Restricted computer opens no folder that is already there.
    expect(again.ok, JSON.stringify(again)).toBe(false);
    expect(ctx.launches).toHaveLength(1);
  }
  expect(ctx.copied).toHaveLength(1);

  const second = await ctx.start(ctx.sign('second-start'));
  expect(second, JSON.stringify(second)).toMatchObject({ ok: true });
  expect(ctx.launches.at(-1)).toMatchObject({ files: ['notes.md'], notes: 'second version' });
  expect(ctx.launches.at(-1)!.directory).not.toBe(ctx.launches[0]!.directory);
}, 120_000);

it('names the guest\'s computer when it is off, and starts nothing', async () => {
  const ctx = await createSharedComputer('folder');
  ctx.sourceGoesOffline();
  const refused = await ctx.start(ctx.sign('offline-start'));
  expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, details: { unavailableMachine: {
    machineId: sourceMachineId, diagnostic: { reason: 'machine_offline' } } } });
  expect(ctx.launches).toEqual([]);
}, 120_000);

it.each(['plain', 'e2ee'] as const)('opens a Workflow step’s own folder before starting its %s Session', async mode => {
  const accountId = 'requester';
  const secret = new Uint8Array(32).fill(7);
  const credentials: StoredCredentials = { ...signIn(accountId), encryption: mode === 'e2ee' ? { type: 'legacy', secret } : null };
  const ctx = await createSharedComputer('folder', 'Full', { credentials, mode });
  const material = createCliAccountScopedCryptoMaterialSnapshot(credentials);
  const { data: currentness } = await ctx.currentness();
  const executionTarget = { serverId: homeId, machineId: 'machine' };
  const target = { kind: 'machine' as const, machineId: executionTarget.machineId };
  const projectFiles = { kind: 'copy_once' } as const;
  const project = { machineId: sourceMachineId, directory: ctx.folder, checkoutRootPath: ctx.folder };
  const sessionPlacement = resolveWorkflowSessionProjectCopyPlacement({ project, projectFiles, leadMachineId: sourceMachineId, target: executionTarget });
  if (!sessionPlacement) throw new Error('Expected the Workflow copy placement');
  const placement = sessionPlacement;
  const agentTarget = { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } } as const;
  const definition = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'start',
    execution: { conversation: { kind: 'fresh' } }, document: { text: 'Start in the copied folder.', references: [], attachments: [] } }] };
  const workflowAuthorization = { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } as const;
  const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', authoredDefinition: definition, definition,
    materializedLeaves: [{ sourceKey: '$root', blockId: 'start', kind: 'step', selection: { agentTarget, connectedServices: null },
      authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' } }],
    frozenChildren: {}, workDepth: 0, metadata: null, inputs: {}, machineId: sourceMachineId, executionTarget: { kind: 'session' },
    workspaceTarget: { project, projectFiles }, source: { kind: 'inline' }, origin: { kind: 'direct' }, authorization: workflowAuthorization });
  const receiverKeys = installationRecipientAnswerFixture(ctx.receiverInstallation, ctx.receiverInstallation.installationId);
  const sourceKeys = installationRecipientAnswerFixture(ctx.sourceKeys, ctx.sourceInstallation.installationId);
  const machineRow = (id: string, keys: typeof receiverKeys) => ({
    id, ...keys, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    storageMode: 'plain', access: { custodian: { accountId, displayName: 'Requester' }, role: 'manage', resourceMode: mode, accessState: 'ready' },
    ...(material ? { installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({
      target: { homeId, accountId, machineId: id, installationId: keys.installationId,
        installationMlDsa65PublicKey: Buffer.from(keys.installationMlDsa65PublicKey, 'base64url'),
        installationXWingPublicKey: Buffer.from(keys.installationXWingPublicKey, 'base64url') },
      contentRoot: material.material.contentRoot!, randomBytes: nacl.randomBytes,
    }) } : {}),
  });
  const machines = new Map([[target.machineId, machineRow(target.machineId, receiverKeys)], [sourceMachineId, machineRow(sourceMachineId, sourceKeys)]]);
  const get = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    const id = /^\/v1\/machines\/([^/]+)$/u.exec(path)?.[1];
    const machine = id && machines.get(id);
    return machine ? { status: 200, data: { machine } } : get(...args);
  });

  const scopes: Parameters<AdmitWorkflowSessionCopySource>[0]['scope'][] = [];
  const post = vi.mocked(axios.post).getMockImplementation()!;
  async function dispatchStep(runId: string) {
    const invocationId = 'copy-step';
    const creationKey = readWorkflowStepSessionCreationKey(runId, invocationId);
    const preparedTarget = await ctx.prepareTarget({ directory: { kind: 'managed' },
      sessionCreationTag: deriveWorkflowSessionCreationTag(homeId, runId, creationKey) });
    if (!preparedTarget.ok) throw new Error('Expected the receiver to prepare the Workflow target directory');
    const plainCensus = createPlainWorkflowRunKeyCensusFixture({ runId, accountId });
    const witness = { mode: 'e2ee' as const, version: currentness.version, contentKeyFingerprint: currentness.contentKeyFingerprint! };
    const census = material ? await createEncryptedWorkflowRunKeyCensusFixture({ accountId, runId, witness,
      recoverySecret: secret, randomBytes: nacl.randomBytes }) : plainCensus;
    const { runCrypto, recipientKeyEnvelopes } = await prepareWorkflowRunDataKeyV1({ accountId, census, randomBytes: nacl.randomBytes,
      encryption: material ? { kind: 'available', witness, material } : { kind: 'available', witness: { mode: 'plain', version: currentness.version, contentKeyFingerprint: null } } });
    const ownerEnvelope = recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    const seal = runCrypto.mode === 'plain' ? runCrypto : { ...runCrypto, randomBytes: nacl.randomBytes };
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: sourceMachineId, accountId, origin: { kind: 'direct' }, state: 'running',
      keyCensus: { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...seal, binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted,
      })) });
    const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...seal,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'root', sequence: '0',
        parentRecordId: null, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
        attempt: '0', logicalInvocationRecordId: 'root' },
    }));
    await storage.execute({ operation: 'initialize', runId, expectedRevision: 0,
      checkpointEnvelope: '{}', rootInvocation: { id: 'root', contentEnvelope: rootEnvelope } });
    const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'start', scope: [] },
      attempt: '0', logicalInvocationRecordId: invocationId,
      workspace: { descriptor: { machineId: target.machineId, directory: preparedTarget.directory,
        checkoutRootPath: preparedTarget.directory }, sessionCreationKey: creationKey },
    };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...seal,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: invocationId, sequence: '1',
        parentRecordId: 'root', memberOrdinal: '0', attempt: '0' }, progress,
    }));
    await storage.execute({ operation: 'invocations.admit', runId, parentAttempt: 0, expectedRevision: storage.run().revision,
      checkpointEnvelope: '{}', invocations: [{ id: invocationId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', contentEnvelope }] });
    await storage.execute({ operation: 'invocations.fact', runId, invocationId, invocationAttempt: '0',
      expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'admitting', contentEnvelope });
    ctx.setWorkflowSourceAdmission(request => {
      scopes.push(request.scope);
      const row = storage.rowById(request.invocationId);
      return request.accountId === accountId && matchesCommittedWorkflowSessionCopySource({
        request, invocation: row && { index: row.index, progress }, placement,
      }) ? {} : undefined;
    });
    let minted: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
    let sentEnvelope: ReturnType<typeof ExternalActionRequestEnvelopeSchema.parse> | undefined;
    const relays: Promise<unknown>[] = [];
    vi.mocked(axios.post).mockImplementation((...args) => {
      const [url, raw, config] = args;
      const path = new URL(String(url)).pathname;
      if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) return storage.execute(raw as WorkflowRunStorageOperation).then(data => ({ status: 200, data }));
      if (path !== '/v1/actions/session.spawn_new' && path !== bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new')) {
        return post(...args);
      }
      const relay = (async () => {
        expect(config?.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' });
        const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(raw);
        if (path.endsWith('/execution-authorization')) {
          const { envelope, workflowActionOrigin } = body;
          expect(body.machineId).toBe(sourceMachineId);
          expect(workflowActionOrigin).toEqual({ runId, requestId: creationKey, sessionStartLeaf: { invocationId } });
          expect(envelope.v).toBe(mode === 'plain' ? 1 : 2);
          expect(envelope.requestId).toBe(creationKey);
          const copy = envelope.workspaceSyncAdmission;
          if (!copy) throw new Error('Sender omitted its workspace copy admission');
          expect(copy.sourceMachineId).toBe(sourceMachineId);
          minted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `home-signed-${creationKey}`, binding: {
            serverIdentityId: homeId, accountId, custodianAccountId: accountId, admittedMachineRole: 'manage',
            authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: mode, actionId: 'session.spawn_new',
            requestId: creationKey, machineId: target.machineId, installationId: receiverKeys.installationId, target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), workflowActionOrigin,
            workflowSessionStartAdmission: { publisherMachineId: sourceMachineId, requesterOwnsPublisher: true },
            ...(envelope.v === 2 ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
            workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(creationKey), sourceWorkspaceRefId: copy.sourceWorkspaceRefId,
              source: { ...ctx.sourceInstallation, actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: mode } },
          } });
          sentEnvelope = envelope;
          return { status: 200, data: minted };
        }
        expect(body.machineId).toBe(target.machineId);
        expect(body.envelope).toEqual(sentEnvelope);
        const authorization = body.executionAuthorization;
        expect(authorization).toMatchObject({ ...minted, sessionProjectFilesSource: expect.any(Object) });
        if (!authorization) throw new Error('Sender omitted authorization');
        const receiverPrivateKey = Buffer.from(ctx.receiverInstallation.privateKey, 'base64url');
        const result = await executeExternalAction({ ...ctx.ingress, actionId: 'session.spawn_new',
          envelope: body.envelope, executionAuthorization: authorization,
          principal: { accountId, authority: 'account_automation', authentication: { kind: 'account', tokenEpoch: 0 },
            workflowActionOrigin: authorization.binding.workflowActionOrigin },
          currentMachineId: target.machineId, currentAccountId: accountId, currentInstallationId: receiverKeys.installationId,
          verifyExecutionAuthorization: input => verifyExternalActionExecutionAuthorizationCurrent({ ...input,
            serverHttpBaseUrl: ctx.serverUrl, installationId: receiverKeys.installationId,
            privateKey: receiverPrivateKey }),
          externalActionMachineRequestPrivateKey: receiverPrivateKey,
          machineAdmission: ctx.admission, signal: ctx.signal,
        });
        expect(result.kind, JSON.stringify(result)).toBe('response');
        if (result.kind !== 'response') throw new Error('Receiver refused before returning an Action response');
        return { status: 200, data: result.response };
      })();
      relays.push(relay);
      return relay;
    });
    const result = await dispatchInstalledWorkflowSessionStart({
      credentials, target, input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({
        executionTarget, creationKey, sessionPlacement: placement, directory: { kind: 'managed' }, agentTarget,
      })),
      context: { surface: 'agent', authority: 'account_automation', actionRequestId: creationKey, executionRunWorkflowRunId: runId,
        actionCaller: { kind: 'workflowRun', runId, authorization: workflowAuthorization } },
      sessionStartLeaf: { invocationId }, machineId: sourceMachineId, installationId: ctx.sourceInstallation.installationId,
      privateKey: ctx.sourceKeys.secretKey, serverId: ctx.serverId, serverIdentityId: homeId, serverHttpBaseUrl: ctx.serverUrl,
    });
    // The sender translates transport exceptions; report a failed boundary assertion at its own line.
    await Promise.all(relays);
    expect(relays, JSON.stringify(result)).toHaveLength(2);
    const acceptedOperation = result.ok ? ActionOperationAcceptedResultSchema.safeParse(result.result) : undefined;
    if (!acceptedOperation?.success) return { result, creationKey, directory: preparedTarget.directory };
    const operation = await ctx.waitForOperation({ accountId, machineId: target.machineId }, acceptedOperation.data.operationId);
    expect(operation).toMatchObject({ actionId: 'session.spawn_new', requestId: creationKey });
    const settled = operation && readActionOperationTerminalResultV1(operation);
    if (!settled) throw new Error('Workflow Session launch did not settle');
    return { result: settled, creationKey, directory: preparedTarget.directory };
  }

  const started = await dispatchStep('52bd37c4-99c6-41cf-90a5-3a1be2b1e031');
  expect(started.result, JSON.stringify(started.result)).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'copied-session-1' } });
  expect(scopes).toEqual([expect.objectContaining({ creationKey: started.creationKey, target: executionTarget,
    source: expect.objectContaining({ machineId: sourceMachineId, rootPath: ctx.folder }) })]);
  expect(started.directory).not.toBe(ctx.folder);
  expect(ctx.copied).toEqual([started.directory]);
  expect(ctx.launches).toEqual([{ directory: ctx.copied[0], files: ['notes.md'], notes: 'first version' }]);

  const packetsBeforeRefusal = ctx.packets.length;
  ctx.sourceGoesOffline();
  const refused = await dispatchStep('52bd37c4-99c6-41cf-90a5-3a1be2b1e032');
  expect(refused.result, JSON.stringify(refused.result)).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false });
  expect(ctx.packets.slice(packetsBeforeRefusal)).toContainEqual(expect.objectContaining({
    workspaceSyncSourceRouting: expect.objectContaining({ operationId: refused.creationKey, sourceMachineId, sourceRootPath: ctx.folder }),
  }));
  expect(ctx.copied).toHaveLength(1);
  expect(ctx.launches).toHaveLength(1);
  expect(scopes).toHaveLength(1);
}, 120_000);

it.each(['direct', 'pool'] as const)('opens one folder per present %s Workflow start through receiver ingress', async placement => {
  const accountId = 'member';
  const ctx = await createSharedComputer('folder', 'Full', { mode: 'plain', credentials: signIn(accountId), presentStart: 'shared' });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  const runs = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
  const makeStart = async () => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine', accountId, origin: { kind: 'direct' } });
    runs.set(runId, storage);
    return { start: await ctx.signRun(runId, placement), storage, runId };
  };
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('workflow.run.start')) return { status: 200, data: { ok: true } };
    if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      const body = args[1] as WorkflowRunStorageOperation;
      const run = 'runId' in body && typeof body.runId === 'string' && runs.get(body.runId);
      if (run) return { status: 200, data: await run.execute(body) };
    }
    return post(...args);
  });
  const first = await makeStart();
  const firstAnswer = await first.start();
  expect(first.storage.acceptedEnvelope(), JSON.stringify(firstAnswer)).not.toBeNull();
  expect(ctx.copied).toHaveLength(1);
  const retry = await first.start();
  expect(retry).toMatchObject({ kind: 'response' });
  expect(ctx.copied).toHaveLength(1);
  const second = await makeStart();
  const secondAnswer = await second.start();
  expect(second.storage.acceptedEnvelope(), JSON.stringify(secondAnswer)).not.toBeNull();
  expect(ctx.copied).toHaveLength(2);
  expect(ctx.copied[0]).not.toBe(ctx.copied[1]);
  for (const [press, directory] of [[first, ctx.copied[0]!], [second, ctx.copied[1]!]] as const) {
    const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: press.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(press.storage.acceptedEnvelope()),
    });
    expect(accepted).toMatchObject({ kind: 'available', content: { workspaceTarget: { project: { directory } } } });
  }
  await expect(readFile(join(ctx.copied[1]!, 'notes.md'), 'utf8')).resolves.toBe('first version');
}, 120_000);

it.each(['direct', 'pool'] as const)('copies a present encrypted %s Run’s folder before admission', async placement => {
  const accountId = 'requester';
  const secret = new Uint8Array(32).fill(7);
  const credentials: StoredCredentials = { ...signIn(accountId), encryption: { type: 'legacy', secret } };
  const ctx = await createSharedComputer('folder', 'Full', { mode: 'e2ee', credentials, presentStart: 'sameAccount' });
  const runId = randomUUID();
  const { data: currentness } = await ctx.currentness();
  const witness = { mode: 'e2ee' as const, version: currentness.version, contentKeyFingerprint: currentness.contentKeyFingerprint! };
  const keyCensus = await createEncryptedWorkflowRunKeyCensusFixture({
    accountId, runId, witness, recoverySecret: secret, randomBytes: nacl.randomBytes,
  });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine', accountId, origin: { kind: 'direct' }, keyCensus });
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('workflow.run.start')) return { status: 200, data: { ok: true } };
    if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      const body = args[1] as WorkflowRunStorageOperation;
      if (body.operation === 'admit') expect(ctx.copied).toHaveLength(1);
      return { status: 200, data: await storage.execute(body) };
    }
    return post(...args);
  });
  const start = await ctx.signRun(runId, placement);
  const answer = await start();
  expect(storage.acceptedEnvelope(), JSON.stringify(start.readResponse(answer))).not.toBeNull();
  expect(ctx.copied).toHaveLength(1);
  await expect(readFile(join(ctx.copied[0]!, 'notes.md'), 'utf8')).resolves.toBe('first version');
}, 120_000);

it.each(['during copy', 'after transfer'] as const)('Stop %s leaves no Workflow Run or launch', async when => {
  const accountId = 'member';
  const ctx = await createSharedComputer('folder', 'Full', { mode: 'plain', credentials: signIn(accountId), presentStart: 'shared' });
  const runId = randomUUID();
  const storage = createWorkflowRunStorageTestkit({ runId, machineId: 'machine', accountId, origin: { kind: 'direct' } });
  const stop = new AbortController();
  const post = vi.mocked(axios.post).getMockImplementation()!;
  let interruptedDirectory: string | undefined;
  let completedTransfer = false;
  if (when === 'during copy') ctx.setBeforeTransfer(directory => {
    interruptedDirectory = directory;
    stop.abort();
  });
  if (when === 'after transfer') {
    const open = ctx.machine.callProjectOpen.bind(ctx.machine);
    vi.spyOn(ctx.machine, 'callProjectOpen').mockImplementation(async request => {
      const result = await open(request);
      if (result.kind === 'opened' && !completedTransfer) {
        completedTransfer = true;
        stop.abort();
      }
      return result;
    });
  }
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === bindExternalActionExecutionAuthorizationVerifyHttpPathV1('workflow.run.start')) return { status: 200, data: { ok: true } };
    if (path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
      const body = args[1] as WorkflowRunStorageOperation;
      return { status: 200, data: await storage.execute(body) };
    }
    return post(...args);
  });
  const start = await ctx.signRun(runId, 'direct');
  await start(stop.signal).catch(error => {
    if (!stop.signal.aborted) throw error;
  });
  expect(stop.signal.aborted, JSON.stringify(storage.operations())).toBe(true);
  expect(storage.operations()).not.toContain('admit');
  expect(storage.rows()).toEqual([]);
  expect(ctx.launches).toEqual([]);
  if (when === 'during copy') {
    expect(interruptedDirectory).toBeDefined();
    await expect(stat(interruptedDirectory!)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(ctx.copied).toEqual([interruptedDirectory]);
  } else {
    expect(completedTransfer).toBe(true);
    expect(ctx.copied).toHaveLength(1);
    await expect(stat(join(ctx.copied[0]!, 'notes.md'))).resolves.toBeDefined();
    const replay = await start();
    expect(replay).toMatchObject({ kind: 'response' });
    expect(ctx.copied).toHaveLength(1);
    expect(storage.acceptedEnvelope(), JSON.stringify(replay)).not.toBeNull();
  }
}, 120_000);
