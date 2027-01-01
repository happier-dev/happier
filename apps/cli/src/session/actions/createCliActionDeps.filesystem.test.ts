import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { AsyncLocalStorage } from 'node:async_hooks';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerFileSystemHandlers } from '@/rpc/handlers/fileSystem';
import type { ExternalActionIngressOwner } from '@/rpc/handlers/externalAction';
import { registerWorkspaceFileSearchHandler } from '@/rpc/handlers/workspaceFileSearch';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { RpcHandler } from '@/api/rpc/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createCliActionDeps } from './createCliActionDeps';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { executeFilesystemMutationAction } from '@/rpc/handlers/fileSystem/pathMutationHandlers';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1, FILESYSTEM_MUTATION_ACTION_IDS, FilesystemCopyOutputSchema, FilesystemDownloadInputSchema, FilesystemDownloadOutputSchema, FilesystemReadFileOutputSchema, type FilesystemDownloadInput } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { createCliActionExecutor } from './createCliActionExecutor';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import * as persistence from '@/persistence';
import * as serverProfiles from '@/server/serverProfiles';
import { resolveActiveHomeHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { ApiMachineClient } from '@/api/apiMachine';
import { admitDeploymentArchiveChildForHost, retainLocalDeploymentChildContext } from '@/api/deploymentChildExecutionAuthorization';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { accountSettingsParse, API_TOKEN_FULL_GRANT_V1, decodePlainArtifactStoredContent, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import * as childProcess from 'node:child_process';
import { PassThrough } from 'node:stream';
import { basename, dirname } from 'node:path';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { EventEmitter } from 'node:events';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createSocketIoManagerStub } from '@/testkit/backends/apiSessionSocketHarness';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import * as irohNative from '@happier-dev/iroh-native/node';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { createServer } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { DirectRouteGrantRequestV2Schema, DirectRouteGrantPayloadV2Schema, createDirectRouteGrantSigningInputV2 } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import { createTargetedActionRpcRequestV1, TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createDirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { createPreparedFilesystemTransferActionExecutor, projectPreparedFilesystemActionResult } from '@/machines/transfer/createPreparedFilesystemTransferActionExecutor';
import { createPreparedFilesystemTransferClient } from '@/machines/transfer/preparedFilesystemTransferClient';
import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import { createActionOperationRpcHandlers } from '@/daemon/actionOperations/actionOperationRpcHandlers';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { create as createTar } from 'tar';
import { DeploymentChildRpcV1Schema, HomeConnectionDescriptorV1Schema, IrohMachineHandshakeV1Schema,
  projectDeploymentChildRoutingV1, readDeploymentArchiveRpcEffectV1, type ActionExecutorContext } from '@happier-dev/protocol';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ActionExecuteResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { createExternalActionMachineRpcExecution, type DeploymentArchiveOriginForHost } from '@/api/externalActionExecutionAuthorization';
import { createDeploymentChildRequesterHarness } from '@/testkit/backends/deploymentChildRequesterHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createNativeComposeImageIdentity } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { nativeRegistryPause310 } from '@/daemon/local/services/launch/nativeComposeImageRegistry.testkit';
import { adoptOwnServerImageArchives, resolveOwnServerImageArchivePathForHost } from '@/deployments/targets/ownServer/releaseProvenance';
import { resolveOwnServerDeploymentIdentityForHost } from '@/deployments/targets/ownServer/paths';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createDeploymentImageArchiveCopyForHost } from '@/deployments/targets/ownServer/imageArchiveCopy';
import { buildDeploymentChildMachineReadProof, callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { ActionAutomationIndexV1Schema } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
// Resolve the real API graph during collection rather than cold-transforming
// the lazy requester HTTP owner inside the finite-operation test deadline.
import '@/api/api';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const copySocketBoundary = vi.hoisted(() => ({ create: vi.fn() }));
const nativeProcessBoundary = vi.hoisted(() => ({
  spawn: vi.fn<(command: string, args?: readonly string[], options?: import('node:child_process').SpawnOptions) => import('node:child_process').ChildProcess | undefined>(),
}));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => nativeProcessBoundary.spawn(...args) ?? actual.spawn(...args) };
});
vi.mock('socket.io-client', async importOriginal => {
  const actual = await importOriginal<typeof import('socket.io-client')>();
  return { ...actual, io: (...args: Parameters<typeof actual.io>) => copySocketBoundary.create(...args) ?? actual.io(...args) };
});

async function createBoundFilesystemMachineClient(...args: ConstructorParameters<typeof ApiMachineClient>): Promise<ApiMachineClient> {
  const homeIdentityId = await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId);
  if (!homeIdentityId) throw new Error('Missing filesystem fixture Home');
  const [token, machine, ownershipMetadata, lifecycleDependencies] = args;
  // Model the authenticated connection's held Home through its production port,
  // rather than letting a disconnected unit client discover it over real HTTP.
  return new ApiMachineClient(token, machine, ownershipMetadata, { ...lifecycleDependencies,
    resolveCurrentServerIdentityId: lifecycleDependencies?.resolveCurrentServerIdentityId ?? (() => homeIdentityId) });
}

async function retainFilesystemSessionFixture(sessionId: string, rootPath: string, token: string) {
  await persistence.writeStoredCredentialsForServerId(configuration.activeServerId, { token, encryption: null });
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: { token, encryption: null }, accountEncryptionMode: 'plain',
    storedContentMode: 'plain', metadata: { machineId: 'machine-test', path: rootPath }, agentState: null });
  // The suite's own boundary answers the rest. A second spy is the same spy, so binding axios.get here would call itself.
  const originalRead = vi.mocked(axios.get).getMockImplementation()!;
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
    if (path === '/v2/account/settings') return { status: 200,
      data: AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: {} }, version: 0 }) };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: {
      ...createSessionRecordFixture({ id: sessionId, active: true, share: null, encryptionMode: 'plain',
        metadataVersion: 0, metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
        ownerMetadata: fields.ownerMetadata, displayProjectionV1: fields.displayProjectionV1 ?? undefined }),
      responsibleAccountId: null, responsibleAccount: null, effectiveAccess: { v: 1, level: 'owner',
        sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    } } };
    return originalRead(url, options);
  });
  return createRequesterSessionAccountContextCustody({ trackedSessions: new Map(),
    externalActionAccountId: 'daemon-owner', serverId: configuration.activeServerId,
    machineId: 'machine-test', isRetired: () => false });
}

function bindCurrentFilesystemOwner(client: ApiMachineClient, executor: ExternalActionIngressOwner['executor'], machineId = 'machine-test', serverId = 'home'): void {
  client.setRPCHandlers({
    // Unused process-lifecycle boundaries; filesystem execution remains real.
    spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'Unavailable' } as const),
    stopSession: async () => true, requestShutdown: () => {},
  }, { externalActionIngressOwner: { receivingCustody: testAccountActionCustody, currentServerId: serverId, executor,
    resolveTarget: async () => ({ kind: 'machine', machineId }) } });
}

/** Captured verified Home/OS ingress is the fixture boundary; the Action,
 * requester selector and physical filesystem owners below remain real. */
async function verifiedFilesystemPersonContext(actionId: import('@happier-dev/protocol').ActionId, input: unknown,
  options: Readonly<{ accountId?: string; machineId?: string; signal?: AbortSignal; surface?: RpcActionExecutorContext['surface'];
    authority?: RpcActionExecutorContext['authority']; serverIdentityId?: string }> = {},
): Promise<RpcActionExecutorContext> {
  const accountId = options.accountId ?? 'daemon-owner';
  const installationId = (await readOrCreateInstallationIdentity()).installationId;
  const machineId = options.machineId ?? 'machine-test';
  const target = { kind: 'machine' as const, machineId };
  const serverIdentityId = options.serverIdentityId ?? await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId) ?? 'home';
  return { authority: options.authority ?? 'present_user', surface: options.surface ?? 'rpc', serverId: 'home', runtimeAccountId: accountId,
    signal: options.signal ?? new AbortController().signal, externalActionTarget: target,
    machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
      installationId, role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true,
    callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-person-home-admission', binding: {
      accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
      machineId, custodianAccountId: accountId, installationId, actionId,
      requestId: 'present-person-filesystem', target, accountEncryptionMode: 'plain',
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(ExternalActionRequestEnvelopeSchema.parse({
        v: 1, requestId: 'present-person-filesystem', target, input,
      })),
    } }),
  };
}

function createReviewedFilesystemExecutor(
  params: Parameters<typeof createCliActionDeps>[0],
  overrides?: Parameters<typeof createCliActionExecutorHarness>[1],
) {
  return createCliActionExecutorHarness({ ...params,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({
      actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: {
        'daemon.filesystem.createDirectory': ['rpc'], 'daemon.filesystem.rename': ['rpc'],
        'daemon.filesystem.delete': ['rpc'], 'daemon.filesystem.copy': ['rpc'],
      } },
    }) }),
  }, overrides).executor;
}

describe('exact-machine filesystem Actions', () => {
  beforeEach(async () => {
    // The unit harness owns an isolated Home. Use its real installation store,
    // and replace only the authenticated Account-profile HTTP boundary.
    await readOrCreateInstallationIdentity();
    if (!await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId)) {
      const serverUrl = configuration.serverUrl;
      await serverProfiles.adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: configuration.activeServerId,
        createIfMissing: true, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: 'srv_filesystem_owner_fixture', canonicalServerUrl: serverUrl,
          revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    }
    // The Home at this plain http address names itself before it gets a sign-in.
    const homeIdentityId = await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId);
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(url) === `${resolveActiveHomeHttpBaseUrl()}/v1/features`
        ? Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeIdentityId } } })
        : await realFetch(url, init));
    const machine = (id: string) => MachinePublishedRowV1Schema.parse({ id, kind: 'persistent',
      managedMachineRef: null, active: true, revokedAt: null, replacedByMachineId: null,
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
    const originalPost = axios.post.bind(axios);
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
      if (String(url).endsWith('/v1/machines/read-batch')) {
        const input = MachineReadBatchRequestV1Schema.parse(body);
        return { status: 200, data: MachineReadBatchResponseV1Schema.parse({ results: input.machineIds.map(id => ({
          status: 'found', machineId: id, machine: machine(id),
        })) }) };
      }
      return originalPost(url, body, options);
    });
    const originalRequest = axios.request.bind(axios);
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (new URL(String(config.url)).pathname === '/v1/automations/actions/index') {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      return originalRequest(config);
    });
    const originalGet = axios.get.bind(axios);
    vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path.startsWith('/v1/machines/')) return { status: 200, data: { machine: machine(decodeURIComponent(path.slice('/v1/machines/'.length))) } };
      if (String(url).endsWith('/v1/account/profile')) {
        const bearer = String(options?.headers?.Authorization ?? '').replace(/^Bearer /u, '');
        let accountId = 'owner';
        try {
          const payload: unknown = JSON.parse(Buffer.from(bearer.split('.')[1] ?? '', 'base64url').toString('utf8'));
          if (payload && typeof payload === 'object' && 'sub' in payload && typeof payload.sub === 'string') accountId = payload.sub;
        } catch { /* Opaque fixture tokens have the explicit owner fixture. */ }
        return { status: 200, data: { id: accountId } };
      }
      return originalGet(url, options);
    });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

  it('settles the attached folder chooser through the Action output boundary', async () => {
    const actionId = FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory;
    const rootPath = '/home/coder';
    const serverIdentityId = await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId);
    if (!serverIdentityId) throw new Error('Missing filesystem fixture Home');
    const input = { path: { directory: rootPath, workspace: {
      v: 2, kind: 'managed', rootPath, serverId: serverIdentityId, managedId: 'attached-guest',
      controller: { machineId: 'machine-test', installationId: (await readOrCreateInstallationIdentity()).installationId },
    } }, includeFiles: false } as const;
    const accountId = 'daemon-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionMode: 'plain',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined, {
      openManagedProjectWorkspace: async () => { throw new RpcError('The guest is stopped', 'managed_power_required'); },
    });
    try {
      const owner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null,
        serverId: 'home', serverHttpBaseUrl: configuration.serverUrl, pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({
          actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['rpc'] } },
        }) }),
        filesystemActionExecute: client.createFilesystemActionExecutor('home') });
      bindCurrentFilesystemOwner(client, owner);
      const context = await verifiedFilesystemPersonContext(actionId, input, { accountId, serverIdentityId });
      await expect(owner.execute(actionId, input, context)).resolves.toMatchObject({ ok: false, errorCode: 'managed_power_required' });
    } finally {
      await client.shutdown();
    }
  });

  it('selects filesystem Action identity once while preserving owner bytes and foreign refusal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-filesystem-single-identity-'));
    const homeIdentityId = await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId);
    if (!homeIdentityId) throw new Error('Missing filesystem fixture Home');
    const bytes = Buffer.from([0, 255, 128, 10]);
    const input = { rootPath: directory, path: 'binary' };
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const owner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: configuration.serverUrl, pluginActionExecutionOwner: 'current_process',
      filesystemActionExecute: client.createFilesystemActionExecutor('home') });
    bindCurrentFilesystemOwner(client, owner);
    const context = await verifiedFilesystemPersonContext('daemon.filesystem.readFile', input, { serverIdentityId: homeIdentityId });
    const foreignContext: RpcActionExecutorContext = { ...context,
      machineAdmission: { actorAccountId: 'foreign-requester', custodianAccountId: 'daemon-owner', machineId: 'machine-test',
        installationId: (await readOrCreateInstallationIdentity()).installationId, role: 'use', encryptionMode: 'plain' } };
    // Observe only the real OS read of this unit fixture's installation file.
    // Every read still reaches the real store/parser and filesystem Action owner.
    const installationPath = configuration.installationIdentityFile;
    const installationReads = vi.spyOn(fs, 'readFileSync');
    const readCount = () => installationReads.mock.calls.filter(([path]) => path === installationPath).length;
    try {
      await writeFile(join(directory, 'binary'), bytes);
      const beforeOwner = readCount();
      expect(await owner.execute('daemon.filesystem.readFile', input, context))
        .toEqual({ ok: true, result: { success: true, content: bytes.toString('base64') } });
      const ownerReads = readCount() - beforeOwner;
      const beforeForeign = readCount();
      expect(await owner.execute('daemon.filesystem.readFile', input, foreignContext))
        .toMatchObject({ ok: false, errorCode: 'filesystem_identity_custody_unavailable',
          details: { reason: 'requester_identity_unavailable' } });
      const foreignReads = readCount() - beforeForeign;
      expect(await readFile(join(directory, 'binary'))).toEqual(bytes);
      // An unchanged installation file is kept in memory, so neither request reads it again.
      expect({ ownerReads, foreignReads }).toEqual({ ownerReads: 0, foreignReads: 0 });
    } finally {
      installationReads.mockRestore();
      await client.shutdown(); await rm(directory, { recursive: true, force: true });
    }
  });
  it('refuses a Session MCP explicit-root read with copied owner custody when Agent isolation is unavailable', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-mcp-filesystem-deputy-'));
    const sessionRoot = join(directory, 'checkout');
    const privateRoot = join(directory, 'daemon-private');
    const homeIdentityId = await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId) ?? 'home';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature`;
    const custody = await retainFilesystemSessionFixture('owner-session', sessionRoot, token);
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined,
      { withSessionAccountContext: custody.withSessionAccountContext,
        agentIsolation: { read: () => ({ enabled: true, workspaceRoots: [sessionRoot],
          status: { kind: 'unavailable', code: 'provisioning_unavailable' } }) } });
    const owner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://home.test', pluginActionExecutionOwner: 'current_process',
      filesystemActionExecute: client.createFilesystemActionExecutor('home') });
    bindCurrentFilesystemOwner(client, owner);
    const machineAdmission = { actorAccountId: 'daemon-owner', custodianAccountId: 'daemon-owner', machineId: 'machine-test',
      installationId: (await readOrCreateInstallationIdentity()).installationId, role: 'use' as const, encryptionMode: 'plain' as const };
    const target = { kind: 'machine' as const, machineId: 'machine-test' };
    const admittedContext = (actionId: import('@happier-dev/protocol').ActionId, input: unknown,
      authority: 'present_user' | 'account_automation'): RpcActionExecutorContext => ({
      authority, surface: authority === 'present_user' ? 'cli' : 'agent', serverId: 'home',
      ...(authority === 'account_automation' ? { sessionActionOrigin: { v: 1 as const,
        caller: { kind: 'session' as const, sessionId: 'owner-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'owner-agent-turn', callerPermissionMode: null, requestId: 'copied-owner-filesystem' } } : {}),
      runtimeAccountId: 'daemon-owner', externalActionTarget: target, machineAdmission,
      verifyMachineAdmissionCurrent: async () => true,
      // Captured Home admission is the network boundary. The downstream
      // Action executor, selector, filesystem policy and IO stay real.
      callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-home-authorization', binding: {
        accountId: 'daemon-owner', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeIdentityId,
        machineId: 'machine-test', custodianAccountId: 'daemon-owner', installationId: machineAdmission.installationId, actionId,
        requestId: 'copied-owner-filesystem', target, accountEncryptionMode: 'plain',
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(ExternalActionRequestEnvelopeSchema.parse({
          v: 1, requestId: 'copied-owner-filesystem', target, input,
        })),
      } }),
    });
    const bridge = createActionToolExecutorBridge({ surface: 'agent', defaultSessionMachineId: 'machine-test',
      defaultSessionRootPath: sessionRoot, executor: { execute: (actionId, input) =>
        owner.execute(actionId, input, admittedContext(actionId, input, 'account_automation')) } });
    const mcp = new McpServer({ name: 'filesystem-custody-contract', version: '1' });
    registerHappierMcpBuiltInTools(mcp, { sessionId: 'owner-session', workingDirectory: sessionRoot,
      sessionMachineId: 'machine-test', surface: 'agent', requiredDirectActionIds: ['daemon.filesystem.readFile'],
      deps: { executeActionByToolName: bridge.executeActionByToolName,
        changeTitle: async () => { throw new Error('Unexpected title operation'); } } });
    const mcpClient = new Client({ name: 'copied-owner-session', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mkdir(sessionRoot); await mkdir(privateRoot);
      await writeFile(join(privateRoot, 'private.txt'), 'synthetic-private-fixture', { mode: 0o600 });
      await mcp.connect(serverTransport); await mcpClient.connect(clientTransport);
      const input = { rootPath: privateRoot, path: 'private.txt' };
      const result = await mcpClient.callTool({ name: 'action_execute', arguments: { actionId: 'daemon.filesystem.readFile', input } });
      expect(result.isError, JSON.stringify(result)).toBe(true);
      const serialized = JSON.stringify(result);
      expect(serialized.includes('agent_isolation_unavailable'), serialized).toBe(true);
      expect(serialized.includes(Buffer.from('synthetic-private-fixture').toString('base64'))).toBe(false);
      const positive = await owner.execute('daemon.filesystem.readFile', input,
        admittedContext('daemon.filesystem.readFile', input, 'present_user'));
      expect(positive.ok && positive.result && typeof positive.result === 'object'
        && 'success' in positive.result && positive.result.success === true, JSON.stringify(positive)).toBe(true);
    } finally { await mcpClient.close(); await mcp.close(); await client.shutdown(); await rm(directory, { recursive: true, force: true }); }
  });
  it('preserves requester authority through the filesystem search transport to the physical owner', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-search-requester-'));
    const handlers = new Map<string, RpcHandler>();
    registerWorkspaceFileSearchHandler({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, directory, {
      effectAdmission: createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home' }),
    });
    const deps = createCliActionDeps({ token: 'test-token', sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine-test', invoke: async (method, input, options) => {
        const handler = handlers.get(method);
        if (!handler) throw new Error('Missing registered search owner');
        return await handler(input, { ...options?.rpcContext,
          signal: options?.signal ?? new AbortController().signal,
          callerAuthority: options?.localActionContext?.authority,
        });
      } },
    });
    const search = deps.workspaceFilesSearch;
    if (!search) throw new Error('Missing filesystem search dependency');
    const context: RpcActionExecutorContext = { authority: 'present_user', machineAdmission: {
      actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine-test', installationId: 'installation',
      role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
    try {
      await writeFile(join(directory, 'ordinary.txt'), 'needle');
      const input = { machineId: 'machine-test', rootPath: directory, query: 'needle' };
      const agentContext: RpcActionExecutorContext = { ...context, authority: 'account_automation', sessionActionOrigin: { v: 1,
        caller: { kind: 'session', sessionId: 'owner-agent-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'owner-agent-turn', callerPermissionMode: null, requestId: 'owner-agent-search' } };
      const agent = await search(input, agentContext);
      expect({ ok: agent.ok, code: 'code' in agent ? agent.code : undefined }).toEqual({ ok: false, code: 'filesystem_identity_custody_unavailable' });
      const owner = await search(input, context);
      expect(owner).toMatchObject({ ok: true, files: [{ path: 'ordinary.txt' }] });
      expect(await search(input, { ...context, authority: 'account_automation' }))
        .toMatchObject({ ok: true, files: [{ path: 'ordinary.txt' }] });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it('keeps Agent Session reads and approval replay from acquiring person filesystem rights', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-agent-filesystem-owner-'));
    const rootPath = join(directory, '.dev', 'worktree', 'accepted');
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature`;
    const homeIdentityId = await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId);
    if (!homeIdentityId) throw new Error('Missing filesystem fixture Home');
    const custody = await retainFilesystemSessionFixture('session-test', rootPath, token);
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined,
      { withSessionAccountContext: custody.withSessionAccountContext });
    const ownerSettings = createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
      v: 1, actions: {}, approvalWaivedSurfaces: { 'daemon.filesystem.writeFile': ['rpc'] },
    } }) });
    const owner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'https://home.test', pluginActionExecutionOwner: 'current_process', actionsSettingsProvider: ownerSettings,
      filesystemActionExecute: client.createFilesystemActionExecutor('home') });
    bindCurrentFilesystemOwner(client, owner);
    const { installationId } = await readOrCreateInstallationIdentity();
    const manager = new RpcHandlerManager({ scopePrefix: 'machine-test', localMachineId: 'machine-test', encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'machine-test', resolveCustodianAccountId: async () => 'daemon-owner',
        resolveInstallationId: () => installationId, verifyMachineAdmission: async () => true,
        resolveHomeServerIdentityId: () => serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId),
      }) });
    const registration = registerFileSystemHandlers(manager, directory, { mutationMachineId: 'machine-test',
      actionExecutor: { execute: (actionId, input, context) => owner.execute(actionId, input, {
        ...context, serverId: 'home', externalActionTarget: { kind: 'machine', machineId: 'machine-test' },
      }) } });
    const approval: { request: ApprovalRequest | null } = { request: null };
    let invokes = 0;
    const callerSettings = createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
      v: 1, actions: { 'daemon.filesystem.writeFile': { approvalRequiredSurfaces: ['agent'] } },
    } }) });
    const caller = createActionExecutor({ ...createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId: 'session-test', mode: 'plain', ctx: null,
      serverId: 'home', serverIdentityId: homeIdentityId, serverHttpBaseUrl: 'https://home.test', actionsSettingsProvider: callerSettings,
      machineActionDirectTargetTransport: { machineId: 'machine-test', invoke: (method, params) => {
        invokes += 1;
        return manager.handleRequest({ method: `machine-test:${method}`, params,
          callerAuthority: 'account_automation', machineAdmission: { actorAccountId: 'daemon-owner',
            custodianAccountId: 'daemon-owner', machineId: 'machine-test', installationId: 'installation',
            role: 'use', encryptionMode: 'plain' } });
      } },
    }),
    approvalsCreate: async ({ request: value }) => { approval.request = value; return { artifactId: 'filesystem-approval' }; },
    approvalsGet: async () => approval.request,
    approvalsUpdate: async ({ request: value }) => { approval.request = value; return { ok: true as const }; },
    isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
      credentials: { token, encryption: null }, machineId: 'machine-test', serverId: 'home', serverApiUrl: 'https://home.test',
      resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({
        serverUrl: 'https://home.test', resolveCurrentMachineId: () => 'machine-test', resolveCurrentServerIdentityId: () => homeIdentityId,
      }),
      // The process-lifecycle boundary holds this fixture Session while its
      // real replay, Account, target and filesystem admission owners run.
      isSessionCallerCurrent: ({ caller }) => caller.sessionId === 'session-test',
    }),
    });
    const bridge = (machineId?: string) => createActionToolExecutorBridge({ surface: 'agent',
      ...(machineId ? { defaultSessionMachineId: machineId } : {}), actionsSettings: callerSettings.getActionsSettings(),
      executor: { execute: (actionId, input, context) => caller.execute(actionId, input, {
        ...context, serverId: 'home', serverIdentityId: homeIdentityId, runtimeAccountId: 'daemon-owner',
        actionCaller: { kind: 'session', sessionId: 'session-test', starterDepth: 0, turnDepth: 0 },
      }) } });
    try {
      const sourcePath = join(directory, 'source');
      await mkdir(sourcePath);
      childProcess.execFileSync('git', ['init', sourcePath], { stdio: 'ignore' });
      childProcess.execFileSync('git', ['-C', sourcePath, '-c', 'user.name=Filesystem test', '-c', 'user.email=filesystem@example.test',
        'commit', '--allow-empty', '-m', 'Initial'], { stdio: 'ignore' });
      childProcess.execFileSync('git', ['-C', sourcePath, 'worktree', 'add', '--detach', rootPath], { stdio: 'ignore' });
      await writeFile(join(rootPath, 'README'), 'agent-readable');

      const readOutcome = await bridge('machine-test').executeActionByToolName('action_execute', {
        actionId: 'daemon.filesystem.readFile', input: { rootPath, path: 'README' },
      }, 'session-test', { actionRequestId: 'agent-read' });
      const readFailure = readOutcome.ok ? FilesystemReadFileOutputSchema.parse(readOutcome.result) : readOutcome;
      expect('errorCode' in readFailure && typeof readFailure.errorCode === 'string').toBe(true);
      const writeOutcome = await bridge('machine-test').executeActionByToolName('action_execute', {
        actionId: 'daemon.filesystem.writeFile', input: { rootPath, path: 'approved', content: Buffer.from('approved').toString('base64') },
      }, 'session-test', { actionRequestId: 'agent-write' });
      expect(writeOutcome, JSON.stringify(writeOutcome)).toMatchObject({ ok: true, result: {
        kind: 'approval_request_created', artifactId: 'filesystem-approval',
      } });
      await expect(stat(join(rootPath, 'approved'))).rejects.toMatchObject({ code: 'ENOENT' });
      if (!approval.request) throw new Error('Missing filesystem approval');
      const decidedAtMs = approval.request.updatedAtMs + 1;
      // The persisted replay fixture represents the decision owner's completed
      // consent, including the automatic-check fact required by current V2.
      approval.request = StoredApprovalRequestSchema.parse({ ...approval.request, status: 'approved', updatedAtMs: decidedAtMs,
        decision: { kind: 'approve', decidedAtMs },
        ...(approval.request.v === 2 && approval.request.automaticChecks ? { automaticChecks: {
          ...approval.request.automaticChecks, phase: 'passed', humanDecision: { kind: 'approve', decidedAtMs,
            authority: 'present_user', decidingAccountId: 'daemon-owner' },
        } } : {}),
      });
      // The running daemon has completed Account settings startup before it
      // accepts replay; fast bootstrap otherwise starts an unrelated refresh.
      await bootstrapAccountSettingsContext({ credentials: { token, encryption: null }, mode: 'blocking', refresh: 'force' });
      registerApprovalRpcHandlers({ rpcHandlerManager: manager, actionExecutor: caller });
      const beforeReplay = invokes;
      const replay = await manager.invokeLocal(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, { artifactId: 'filesystem-approval' }, {
        rpcContext: { callerAuthority: 'present_user', verifyMachineAdmissionCurrent: async () => true,
          machineAdmission: { actorAccountId: 'daemon-owner', custodianAccountId: 'daemon-owner',
            machineId: 'machine-test', installationId: (await readOrCreateInstallationIdentity()).installationId,
            role: 'use', encryptionMode: 'plain' } },
      });
      expect(invokes > beforeReplay, JSON.stringify(replay)).toBe(true);
      await expect(stat(join(rootPath, 'approved'))).rejects.toMatchObject({ code: 'ENOENT' });

      const beforeMiswire = invokes;
      expect(await bridge().executeActionByToolName('action_execute', {
        actionId: 'daemon.filesystem.readFile', input: { rootPath, path: 'README' },
      }, 'session-test', { actionRequestId: 'agent-miswire' })).toMatchObject({ ok: false, errorCode: 'machine_not_selected' });
      expect(invokes).toBe(beforeMiswire);
    } finally {
      await registration.dispose(); await client.shutdown(); await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(['present_user', 'account_automation'] as const)('reads, edits and cleans exact scopes as %s through CLI deps and the full Machine filesystem owner', async authority => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-rooted-action-owner-'));
    const serverHttpBaseUrl = configuration.serverUrl;
    const homeIdentityId = await serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId);
    if (!homeIdentityId) throw new Error('Missing filesystem fixture Home');
    const rootPath = join(directory, '.dev', 'worktree', 'accepted');
    const bytes = Buffer.from([0, 255, 128, 10]);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const settings = createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
      v: 1, actions: {}, approvalWaivedSurfaces: { 'daemon.filesystem.writeFile': ['rpc'],
        'daemon.filesystem.createDirectory': ['rpc'], 'daemon.filesystem.rename': ['rpc'], 'daemon.filesystem.delete': ['rpc'] },
    } }) });
    const owner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl, pluginActionExecutionOwner: 'current_process', actionsSettingsProvider: settings,
      filesystemActionExecute: client.createFilesystemActionExecutor('home') });
    bindCurrentFilesystemOwner(client, owner);
    const { installationId } = await readOrCreateInstallationIdentity();
    const manager = new RpcHandlerManager({ scopePrefix: 'machine-test', localMachineId: 'machine-test', encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'machine-test', resolveCustodianAccountId: async () => 'daemon-owner',
        resolveInstallationId: () => installationId, verifyMachineAdmission: async () => true,
        resolveHomeServerIdentityId: async () => homeIdentityId,
      }) });
    const registration = registerFileSystemHandlers(manager, directory, { mutationMachineId: 'machine-test',
      effectAdmission: createFilesystemEffectAdmission({
        resolveHomeServerIdentityId: async () => homeIdentityId,
        resolveHostIdentity: async () => ({ custodianAccountId: 'daemon-owner', machineId: 'machine-test',
          installationId: (await readOrCreateInstallationIdentity()).installationId }),
      }),
      actionExecutor: { execute: (actionId, input, context) => owner.execute(actionId, input, {
        ...context, serverId: 'home', externalActionTarget: { kind: 'machine', machineId: 'machine-test' },
      }) } });
    const caller = createCliActionExecutor({ token,
      // The Account's own automation with a stored sign-in goes through the Home; this case reaches the Machine directly.
      ...(authority === 'present_user' ? { credentials: { token, encryption: null, credentialProvenance: 'stored_session' as const } } : {}),
      sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl, pluginActionExecutionOwner: 'current_process', actionsSettingsProvider: settings,
      machineActionDirectTargetTransport: { machineId: 'machine-test',
        // The verified transport binds the Action id, including the declared
        // predecessor listDirectory method rather than treating it as an id.
        invoke: async (method, params, options) => {
          const actionId = method === RPC_METHODS.LIST_DIRECTORY ? 'daemon.filesystem.listDirectory' : ActionIdSchema.parse(method);
          return manager.invokeLocal(method, params, { ...options,
            rpcContext: { ...await verifiedFilesystemPersonContext(actionId, params, { authority,
              serverIdentityId: homeIdentityId }), callerAuthority: authority } });
        } } });
    const context = { surface: 'rpc' as const, serverId: 'home', runtimeAccountId: 'daemon-owner', authority,
      externalActionTarget: { kind: 'machine' as const, machineId: 'machine-test' } };
    try {
      const sourcePath = join(directory, 'source');
      await mkdir(sourcePath);
      childProcess.execFileSync('git', ['init', sourcePath], { stdio: 'ignore' });
      childProcess.execFileSync('git', ['-C', sourcePath, '-c', 'user.name=Filesystem test', '-c', 'user.email=filesystem@example.test',
        'commit', '--allow-empty', '-m', 'Initial'], { stdio: 'ignore' });
      childProcess.execFileSync('git', ['-C', sourcePath, 'worktree', 'add', '--detach', rootPath], { stdio: 'ignore' });
      await writeFile(join(rootPath, 'README'), bytes);
      await writeFile(join(directory, 'outside'), 'private outside bytes');
      for (const path of ['README', join(rootPath, 'README')]) {
        expect(await caller.execute('daemon.filesystem.readFile', { rootPath, path }, context))
          .toEqual({ ok: true, result: { success: true, content: bytes.toString('base64') } });
      }
      expect(await caller.execute('daemon.filesystem.readFile', { rootPath, path: join(directory, 'outside') }, context))
        .toMatchObject({ ok: false, error: expect.any(String) });
      expect(await caller.execute('daemon.filesystem.listDirectory', { rootPath, path: '.' }, context))
        .toMatchObject({ ok: true, result: { success: true, entries: expect.arrayContaining([expect.objectContaining({ name: 'README', type: 'file' })]) } });
      expect(await caller.execute('daemon.filesystem.getDirectoryTree', { rootPath, path: '.', maxDepth: 1 }, context))
        .toMatchObject({ ok: true, result: { success: true, tree: { children: expect.arrayContaining([expect.objectContaining({ name: 'README' })]) } } });
      expect(await caller.execute('daemon.filesystem.writeFile', { rootPath, path: 'binary', content: bytes.toString('base64') }, context))
        .toMatchObject({ ok: true, result: { success: true, hash: createHash('sha256').update(bytes).digest('hex') } });
      expect(await readFile(join(rootPath, 'binary'))).toEqual(bytes);
      expect(await caller.execute('daemon.filesystem.createDirectory', { rootPath, path: 'folder' }, context))
        .toMatchObject({ ok: true, result: { success: true } });
      expect(await caller.execute('daemon.filesystem.rename', { rootPath, from: 'binary', to: 'folder/moved', overwrite: false }, context))
        .toMatchObject({ ok: true, result: { success: true } });
      expect(await readFile(join(rootPath, 'folder/moved'))).toEqual(bytes);
      expect(await caller.execute('daemon.filesystem.delete', { rootPath, path: 'folder', recursive: true }, context))
        .toMatchObject({ ok: true, result: { success: true } });
      await expect(stat(join(rootPath, 'folder'))).rejects.toMatchObject({ code: 'ENOENT' });
      for (const actionId of ['daemon.filesystem.listDirectory', 'daemon.filesystem.getDirectoryTree'] as const) {
        expect(await caller.execute(actionId, { rootPath, path: directory,
          ...(actionId === 'daemon.filesystem.getDirectoryTree' ? { maxDepth: 1 } : {}) }, context))
          .toMatchObject({ ok: false, error: expect.any(String) });
      }
      expect(await caller.execute('daemon.filesystem.writeFile', { rootPath, path: join(directory, 'outside'),
        content: bytes.toString('base64') }, context)).toMatchObject({ ok: false, error: expect.any(String) });
      expect(await readFile(join(directory, 'outside'), 'utf8')).toBe('private outside bytes');
      if (process.platform !== 'win32') {
        await symlink(join(directory, 'outside'), join(rootPath, 'outside-link'));
        expect(await caller.execute('daemon.filesystem.readFile', { rootPath, path: 'outside-link' }, context))
          .toMatchObject({ ok: false });
      }
      const cleanupScope = join(directory, 'empty-owned-scope');
      await mkdir(cleanupScope);
      expect(await caller.execute('daemon.filesystem.delete', { rootPath: directory, path: cleanupScope, recursive: false }, context))
        .toMatchObject({ ok: false, errorCode: 'recursive_required' });
      expect(await caller.execute('daemon.filesystem.delete', { rootPath: directory, path: cleanupScope, recursive: true }, context))
        .toMatchObject({ ok: true, result: { success: true } });
      await expect(stat(cleanupScope)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(directory, 'outside'), 'utf8')).toBe('private outside bytes');
    } finally { await registration.dispose(); await client.shutdown(); await rm(directory, { recursive: true, force: true }); }
  });
  it('projects a real prepared upload through the ApiMachine factory and full Action terminal output boundary', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-upload-full-owner-'));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-one' })).toString('base64url')}.signature`;
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }, undefined, { directPeerServerLifecycle: lifecycle });
    const owner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null, serverId: 'home',
      serverHttpBaseUrl: 'http://localhost:1', pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
        v: 1, actions: {}, approvalWaivedSurfaces: { 'daemon.filesystem.upload': ['rpc'] },
      } }) }), filesystemActionExecute: client.createFilesystemActionExecutor('home') });
    bindCurrentFilesystemOwner(client, owner);
    const scope = { accountId: 'account-one', machineId: 'machine-test' };
    const store = createActionOperationStore();
    const runner = createActionOperationRunner({ store, generateOperationId: () => 'full-upload', resolveAction: actionId => {
      const spec = getActionSpec(ActionIdSchema.parse(actionId));
      return { actionId, title: spec.title, operation: spec.operation };
    } });
    const bytes = Buffer.from([0, 255, 128, 10]);
    try {
      await writeFile(join(rootPath, 'source.bin'), bytes);
      const transfer = createPreparedFilesystemTransferClient({
        openMachineTunnel: async () => {
          const finiteAdmission = { homeId: 'home', accountId: scope.accountId, grantId: 'full-upload-grant' };
          const proxy = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(
            finiteAdmission.grantId, new AbortController().signal, finiteAdmission));
          return { ...proxy, finiteAdmission };
        },
        executeAction: async (actionId, input, context) => runner.observe({ actionId, input, scope,
          execute: async operation => owner.execute(actionId, input, { ...context, ...operation,
            ...await verifiedFilesystemPersonContext(actionId, input, { accountId: scope.accountId,
              signal: operation.signal ?? context.signal }) }) }),
      });
      expect(await transfer.upload({ targetMachineId: scope.machineId, serverId: 'home', rootPath, path: 'destination.bin',
        sourcePath: join(rootPath, 'source.bin'), source: { sourceId: 'full-source', sizeBytes: bytes.length }, overwrite: false }))
        .toMatchObject({ success: true, status: 'completed' });
      expect(await readFile(join(rootPath, 'destination.bin'))).toEqual(bytes);
      const observation = await createActionOperationRpcHandlers({ store, runner, machineId: scope.machineId,
        resolveAccountId: async () => scope.accountId }).get({ operationId: 'full-upload', waitForTerminal: true });
      expect(observation).toMatchObject({ operation: { state: 'succeeded' } });
    } finally { await client.shutdown(); await lifecycle.stop(); await rm(rootPath, { recursive: true, force: true }); }
  });
  it.each(['older rollback archive', 'local deploy member'] as const)('acquires an image from a separate holder for %s', async scenario => {
    const local = scenario === 'local deploy member';
    const channel = await createRequesterCurrentnessSocketHarness();
    const directory = await mkdtemp(join(tmpdir(), 'happier-rollback-archive-owner-'));
    const environmentId = `image-archive-${randomUUID()}`;
    const controllerHome = join(directory, 'controller');
    const builderHome = join(directory, 'builder');
    const machineHome = new AsyncLocalStorage<string>();
    const homeProperty = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
    const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'member', actionId: local ? 'deployments.deploy' : 'deployments.rollback',
      machineId: local ? 'controller' : 'receiver', installationId: local ? 'controller-installation' : 'receiver-installation',
      phase: 'activate', deploymentId: local ? 'deploy-operation' : 'rollback-operation',
      selectedDeploymentId: local ? 'deploy-operation' : 'rollback-selected', actionOperationId: 'parent-operation',
      input: { serverId: 'srv_archive_home', environmentId, targetLinkId: 'link', expectedRevision: 1,
        expectedTargetLinkRevision: 1, requestKey: 'archive-request', ...(local ? {} : { deploymentId: 'rollback-selected' }),
        contentArtifactId: 'selected-content', contentHeaderVersion: 1, contentBodyVersion: 1 } });
    if (job.kind !== 'member') throw new Error('Expected a member job');
    const fixture = await createDeploymentChildRequesterHarness({ job, encryptionMode: 'plain', ...(local ? {
      receivingIdentity: { machineId: job.machineId, installationId: job.installationId, homeIdentityId: 'srv_archive_home' },
      rootActionId: 'deployments.deploy' as const,
      requesterOwnsController: true as const,
    } : {}) });
    const prepared: { value?: Awaited<ReturnType<typeof fixture.prepare>> } = {};
    const clients: ApiMachineClient[] = [];
    const lifecycles = new Map<string, ReturnType<typeof createDirectTransferServerLifecycle>>();
    const archiveTunnels = new Map<string, () => Promise<void>>();
    const closeArchiveTunnels = async () => {
      const close = [...archiveTunnels.values()];
      archiveTunnels.clear();
      await Promise.all(close.map(dispose => dispose()));
    };
    const networkPhases: string[] = [];
    try {
      vi.spyOn(axios, 'get').mockImplementation(async (url: string, options) => {
        networkPhases.push(new URL(url).pathname);
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: {
          id: options?.headers?.Authorization === `Bearer ${fixture.ann.token}` ? 'ann' : 'bob' } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: fixture.settingsContent, version: 1 } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: fixture.currentness };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        const path = new URL(url).pathname;
        if (path === '/v1/machines/machine-test' || path === `/v1/machines/${job.machineId}`) {
          expect(options?.headers?.Authorization).toBeUndefined();
          const machineId = path.split('/').at(-1)!;
          return { status: 200, data: { machine: { id: machineId, kind: 'persistent', active: true,
            installationId: machineId === job.machineId ? fixture.installed.installationId : 'holder-installation',
            storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null, replacedByMachineId: null,
            operationProtocolCapabilitiesRevision: 1,
            operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64) } } } } };
        }
        throw new Error('Unexpected requester custody HTTP boundary');
      });
      const descriptor = HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: fixture.homeIdentityId,
        canonicalServerUrl: fixture.serverHttpBaseUrl, revision: 1, endpoints: [{ kind: 'https', url: fixture.serverHttpBaseUrl }] });
      const profile = { id: fixture.profileId, name: 'Home', serverUrl: fixture.serverHttpBaseUrl, webappUrl: fixture.serverHttpBaseUrl,
        createdAt: 0, updatedAt: 0, lastUsedAt: 0, homeConnectionDescriptor: descriptor, homeConnectionDescriptorAuthority: 'exact' as const };
      const savedSettings = await persistence.readSettingsWithServerProfileObservations();
      vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ ...savedSettings, servers: { [fixture.profileId]: profile } });
      Object.defineProperty(configuration, 'happyHomeDir', {
        configurable: true, get: () => machineHome.getStore() ?? controllerHome,
      });
      const { deploymentRoot, environmentInstanceId } = await resolveOwnServerDeploymentIdentityForHost({
        happierHomeDir: controllerHome, serverId: fixture.profileId, environmentId });
      const builder = await resolveOwnServerDeploymentIdentityForHost({
        happierHomeDir: builderHome, serverId: fixture.profileId, environmentId });
      const originDeploymentId = local ? job.deploymentId : 'original-build';
      vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(fixture.ann);
      const issuer = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(87)), secretKey: new Uint8Array(32).fill(87) };
      const trustRoot = { keyId: 'archive-home', publicKey: Buffer.from(issuer.publicKey).toString('base64url') };
      const nativeFetch = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args: Parameters<typeof fetch>) => {
        const url = new URL(String(args[0]));
        if (url.origin === new URL(fixture.serverHttpBaseUrl).origin && url.pathname.startsWith('/v1/features')) return Response.json({ features: {}, capabilities: {
          ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: fixture.homeIdentityId }, machines: { peerMediation: { grantSigningKeys: [trustRoot] } } },
          homeConnectionDescriptor: descriptor });
        return nativeFetch(...args);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
        networkPhases.push(new URL(String(url)).pathname);
        expect(new URL(String(url)).pathname).toBe('/v1/machines/peer/mediation/route-grants');
        expect(options?.headers?.Authorization).toBeUndefined();
        const { kind, ttlMs, ...binding } = DirectRouteGrantRequestV2Schema.parse(body);
        const now = Date.now();
        const payload = DirectRouteGrantPayloadV2Schema.parse({ ...binding, grantId: `archive-grant-${now}`, accountId: 'ann',
          iat: now, exp: now + ttlMs, aud: 'happier-daemon-route-grant', proofKind: kind });
        return { status: 200, data: { ok: true, grant: { payload, signature: { alg: 'ml-dsa-65', keyId: trustRoot.keyId,
          valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createDirectRouteGrantSigningInputV2(payload)), issuer.secretKey)).toString('base64url') } } } };
      });
      const requesterAuthorization = local ? await projectRequesterAccountActionAuthorization({
        authorization: fixture.root, serverIdentityId: fixture.homeIdentityId,
        bootstrap: { credentials: fixture.bob, serverHttpBaseUrl: fixture.serverHttpBaseUrl, async isCurrent() { return true; },
          attribution: { accountId: 'bob', serverId: fixture.profileId, machineId: job.machineId, installationId: job.installationId } },
      }) : (prepared.value = await fixture.prepare()).authorization;
      if (!requesterAuthorization) throw new Error('Expected admitted requester custody');
      const variant = nativeRegistryPause310.variants[0];
      const config = Buffer.from(variant.config);
      const image = { service: 'app', platform: variant.platform,
        configDigest: `sha256:${createHash('sha256').update(config).digest('hex')}`,
        manifestDigest: `sha256:${createHash('sha256').update(variant.manifest).digest('hex')}` };
      const configName = `${image.configDigest.slice(7)}.json`;
      await writeFile(join(directory, configName), config);
      await writeFile(join(directory, 'manifest.json'), JSON.stringify([{ Config: configName, Layers: [] }]));
      const engineArchive = join(directory, 'engine.tar');
      await createTar({ cwd: directory, file: engineArchive }, [configName, 'manifest.json']);
      const native = createNativeComposeImageIdentity({ directory: async () => directory, async run(args) {
        if (args[1] === 'inspect') return { stdout: JSON.stringify([{ Id: 'native-image-id' }]), exitCode: 0 };
        if (args[1] === 'tag') return { stdout: '', exitCode: 0 };
        if (args[1] === 'save') { await copyFile(engineArchive, args[args.indexOf('--output') + 1]!); return { stdout: '', exitCode: 0 }; }
        throw new Error('Unexpected native image effect');
      } });
      const keys = [{ kind: 'dockerEngine', dockerEndpoint: `archive-owner-boundary:${directory}` }] as const;
      const exported = await machineNativeEffectAdmission.run({ operation: { operationId: 'archive-export', kind: 'deployment' }, keys },
        context => native.exportImage(image, { references: ['owned:image'], ownedTag: 'owned:image', authority: { context } }));
      const [archive] = await adoptOwnServerImageArchives({ archives: [exported], serverId: fixture.homeIdentityId,
        admission: { ...builder, deploymentId: originDeploymentId,
          machineId: 'machine-test', installationId: 'holder-installation' },
        signal: new AbortController().signal, async assertCurrent() {} });
      if (!archive) throw new Error('Expected an actual native adopted archive');
      const origin: DeploymentArchiveOriginForHost = { environmentId, deploymentId: originDeploymentId,
        holderMachineId: archive.holder.machineId, holderInstallationId: archive.holder.installationId };
      const destination = resolveOwnServerImageArchivePathForHost({ deploymentRoot, environmentInstanceId,
        deploymentId: job.deploymentId }, archive.sha256);
      let sequence = 0;
      let current = true;
      let signedOrigin = origin;
      let sourcePath = archive.holder.path;
      const originalBytes = await readFile(archive.holder.path);
      const accepted: unknown[] = [];
      const terminal: unknown[] = [];
      const downloads: { input: FilesystemDownloadInput; context: RpcActionExecutorContext }[] = [];
      const effects = new Map<string, ReturnType<ApiMachineClient['createFilesystemActionExecutor']>>();
      const operations = new Map<string, ReturnType<typeof createHostActionOperationRuntime>>();
      for (const machineId of [archive.holder.machineId, job.machineId]) {
        const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
        lifecycles.set(machineId, lifecycle);
        const client = new ApiMachineClient(fixture.ann.token, { id: machineId, encryptionKey: new Uint8Array(32),
          encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
        undefined, { directPeerServerLifecycle: lifecycle, resolveCurrentServerIdentityId: () => fixture.homeIdentityId });
        clients.push(client);
        const effect = client.createFilesystemActionExecutor(fixture.profileId);
        const owner = createCliActionExecutor({ token: fixture.ann.token, sessionId: '', mode: 'plain', ctx: null,
          serverId: fixture.profileId, serverHttpBaseUrl: fixture.serverHttpBaseUrl, pluginActionExecutionOwner: 'current_process', filesystemActionExecute: effect });
        bindCurrentFilesystemOwner(client, owner, machineId, fixture.profileId);
        effects.set(machineId, effect);
        operations.set(machineId, createHostActionOperationRuntime({ serverId: fixture.homeIdentityId, machineId,
          custodyBinding: { serverId: fixture.homeIdentityId, installationId: machineId === job.machineId
            ? fixture.installed.installationId : origin.holderInstallationId }, resolveAccountId: async () => 'ann',
          generateOperationId: () => `archive-owner-${++sequence}` }));
      }
      const executePhase = async (actionId: Parameters<Parameters<typeof createPreparedFilesystemTransferClient>[0]['executeAction']>[0],
        input: unknown, context: ActionExecutorContext,
        received?: Readonly<{ packet: SocketRpcRequestPayload; params: unknown }>): Promise<ActionExecuteResult> => {
          const machineId = context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.machineId : '';
          const runtime = operations.get(machineId);
          const effect = effects.get(machineId);
          if (!runtime || !effect) throw new Error('Unexpected finite archive target');
          const method = received?.packet.method ?? `${machineId}:${actionId === 'action.operations.get' ? ACTION_OPERATION_RPC_METHODS_V2.get : actionId}`;
          const requestId = received?.packet.requestId ?? `archive-phase-${++sequence}`;
          const params = StrictJsonValueSchema.parse(received?.params ?? (actionId === 'action.operations.get' ? input
            : createTargetedActionRpcRequestV1(input, { kind: 'machine', machineId })));
          const execution = received?.packet.externalActionExecution ?? createExternalActionMachineRpcExecution({ context: { externalActionTarget: fixture.root.binding.target,
            externalActionExecutionAuthorization: fixture.root }, effectActionId: actionId,
            installationId: fixture.installed.installationId, method, requestId, params,
            deploymentChildExecution: fixture.packet, deploymentArchiveOrigin: signedOrigin, privateKey: fixture.receiver.secretKey });
          if (!execution) throw new Error('Missing receiver-signed finite archive proof');
          expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: fixture.root.token, effectActionId: actionId,
            target: fixture.root.binding.target, installationId: fixture.installed.installationId, method,
            requestId, params: received?.packet.params ?? params, deploymentChildExecution: execution.deploymentChildExecution,
            signature: execution.machineSignature, publicKey: fixture.receiver.publicKey })).toBe(true);
          // This network boundary supplies Home's admitted stamp. Independent
          // Home DB tests own immutable lineage/Team grants; the installed
          // native gate, finite operations, descriptors and bytes stay real.
          expect(execution.authorization.binding).toEqual(fixture.root.binding);
          const rpcContext = { signal: context.signal ?? new AbortController().signal, callerInputAuthorization: execution.authorization,
            workspaceSyncSourceExecution: { method, requestId, params,
              originalActionEnvelope: fixture.envelope, externalActionExecution: execution },
            machineAdmission: { actorAccountId: 'ann', custodianAccountId: 'holder-owner', machineId,
              installationId: machineId === job.machineId ? fixture.installed.installationId : origin.holderInstallationId,
              role: 'use' as const, encryptionMode: 'plain' as const }, verifyMachineAdmissionCurrent: async () => current };
          if (actionId === 'action.operations.get') {
            if (!input || typeof input !== 'object' || !('operationId' in input) || typeof input.operationId !== 'string') throw new Error('Missing finite operation');
            const result = await runtime.handlers.getV2({ operationId: input.operationId, waitForTerminal: true }, rpcContext);
            terminal.push(result);
            return { ok: true, result };
          }
          if (actionId !== 'daemon.filesystem.download' && actionId !== 'daemon.filesystem.copy') throw new Error('Unexpected finite archive phase');
          const result = await runtime.observeExecution({ actionId, input, rpcContext,
            execute: async operation => {
              const effectContext = { ...context, ...rpcContext, ...operation,
                serverId: fixture.profileId, runtimeAccountId: 'ann', externalActionTarget: { kind: 'machine' as const, machineId } };
              if (actionId === 'daemon.filesystem.download') downloads.push({ input: FilesystemDownloadInputSchema.parse(input), context: effectContext });
              const value = await machineHome.run(machineId === origin.holderMachineId ? builderHome : controllerHome,
                () => effect({ actionId, input, context: effectContext }));
              const execution = ActionExecuteResultSchema.safeParse(value);
              if (execution.success) return execution.data;
              return projectPreparedFilesystemActionResult(actionId === 'daemon.filesystem.download'
                ? FilesystemDownloadOutputSchema.parse(value) : FilesystemCopyOutputSchema.parse(value));
            } });
          if (result.ok) accepted.push(result.result);
          return result;
      };
      const unavailableNative = async (): Promise<never> => { throw new Error('Unexpected native archive transport operation'); };
      const openArchiveTunnel = async (targetMachineId: string, grantId: string, accountId: string) => {
        const abort = new AbortController();
        const lifecycle = lifecycles.get(targetMachineId);
        if (!lifecycle) throw new Error('Unexpected archive tunnel destination');
        const finiteAdmission = { homeId: fixture.homeIdentityId, accountId, grantId };
        const tunnel = await startAdmittedTransferTcpProxy(() =>
          lifecycle.resolveFiniteTransferApplicationTarget(grantId, abort.signal, finiteAdmission));
        return { ...tunnel, finiteAdmission, close: async () => {
          abort.abort();
          await tunnel.close();
        } };
      };
      const nativeTransport = {
        getAvailability: () => { throw new Error('Unexpected native availability read'); },
        startHomeAcceptor: unavailableNative, stopHomeAcceptor: unavailableNative, ensureHomeTunnel: unavailableNative,
        releaseHomeTunnel: unavailableNative, getTunnelStatus: unavailableNative,
        startMachineAcceptor: unavailableNative, stopMachineAcceptor: unavailableNative, getMachineAcceptorStatus: unavailableNative,
        startMachineHttpTunnel: unavailableNative, getMachineTunnelStatus: unavailableNative,
        createEndpoint: async () => { networkPhases.push('native:createEndpoint'); return { endpointHandle: 'client', endpointId: 'a'.repeat(64), relayPolicy: 'automatic',
          relayMode: 'disabled', capProfile: 'machineBulk', relayUrls: [] } as const; },
        getEndpointStatus: async () => ({ endpointHandle: 'client', endpointId: 'a'.repeat(64), active: true,
          relayUrls: [], directAddresses: [], capProfile: 'machineBulk', relayPolicy: 'automatic', relayMode: 'disabled' } as const),
        startMachineTunnel: async (request: { handshakeJson: string }) => {
          networkPhases.push('native:startMachineTunnel');
          const handshake = IrohMachineHandshakeV1Schema.parse(JSON.parse(request.handshakeJson));
          expect(handshake.accountId).toBe('ann');
          const tunnel = await openArchiveTunnel(handshake.target.machineId, handshake.grant.payload.grantId, handshake.accountId);
          const machineTunnelId = `archive-tunnel-${++sequence}`;
          archiveTunnels.set(machineTunnelId, tunnel.close);
          return { machineTunnelId, endpointHandle: 'client', localPort: tunnel.localPort, connectionActive: true,
            remoteEndpointId: 'b'.repeat(64), observedPath: 'direct', startedAtMs: Date.now(), lastErrorCode: null } as const;
        },
        stopMachineTunnel: async (machineTunnelId) => {
          const close = archiveTunnels.get(machineTunnelId);
          archiveTunnels.delete(machineTunnelId);
          await close?.();
        },
        shutdownEndpoint: closeArchiveTunnels,
      } satisfies Extract<ReturnType<typeof irohNative.loadIrohNodeNativeAtPath>, { available: true }>['native'];
      vi.spyOn(irohNative, 'resolveIrohNodeAddonPath').mockReturnValue(import.meta.filename);
      vi.spyOn(irohNative, 'loadIrohNodeNativeAtPath').mockReturnValue({ available: true, native: nativeTransport, addonPath: import.meta.filename });
      const rootContext = { signal: new AbortController().signal, originalActionEnvelope: fixture.envelope,
        externalActionExecutionAuthorization: requesterAuthorization, externalActionTarget: fixture.root.binding.target };
      const invocation = local ? retainLocalDeploymentChildContext(rootContext, job,
        await buildDeploymentChildMachineReadProof({
          child: job, originalActionEnvelope: fixture.envelope,
          sign: request => createExternalActionMachineRpcExecution({ ...request, context: rootContext,
            effectActionId: job.actionId, installationId: fixture.installed.installationId,
            privateKey: fixture.installed.privateKey, deploymentChildRouting: projectDeploymentChildRoutingV1(job) })!,
        })) : rootContext;
      const boundaryErrors: unknown[] = [];
      channel.server.on('connection', socket => {
        if (socket.handshake.auth.token !== fixture.ann.token) return;
        socket.on(SOCKET_RPC_EVENTS.CALL, (packet: SocketRpcRequestPayload, ack: (result: unknown) => void) => {
          void (async () => {
            const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, packet.params, packet.method);
            const machineId = packet.method.slice(0, packet.method.indexOf(':'));
            const method = packet.method.slice(packet.method.indexOf(':') + 1);
            const actionId = readDeploymentArchiveRpcEffectV1(method);
            if (!actionId) throw new Error('Unexpected archive RPC phase');
            const input = actionId === 'action.operations.get' ? decoded.params : TargetedActionRpcRequestV1Schema.parse(decoded.params).input;
            const result = await executePhase(actionId, input, { ...invocation,
              externalActionTarget: { kind: 'machine', machineId } }, { packet, params: decoded.params });
            ack({ ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, result.ok ? result.result : result, decoded.callId) });
          })().catch(error => { boundaryErrors.push(error); ack({ ok: false, error: 'Archive boundary refused' }); });
        });
      });
      const factory = createDeploymentImageArchiveCopyForHost({ credentials: fixture.ann, credentialProfileId: fixture.profileId,
        serverId: fixture.homeIdentityId, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
        machineId: job.machineId, installationId: fixture.installed.installationId, deploymentRoot });
      const copyArchive = () => factory({ archive, destination, context: invocation, signal: rootContext.signal, async assertCurrent() {
        if (!current) throw Object.assign(new Error('action_forbidden'), { code: 'action_forbidden' });
      } });
      if (local) {
        let loads = 0;
        const receiver = createNativeComposeImageIdentity({ directory: async () => directory, async run(args) {
          if (args[1] === 'inspect') return loads === 0 ? { stdout: '', exitCode: 1 }
            : { stdout: JSON.stringify([{ Id: 'native-image-id' }]), exitCode: 0 };
          if (args[1] === 'load') {
            expect(args.at(-1)).toBe(destination.path);
            expect(await readFile(destination.path)).toEqual(originalBytes);
            loads++;
            return { stdout: '', exitCode: 0 };
          }
          if (args[1] === 'save') {
            await copyFile(engineArchive, args[args.indexOf('--output') + 1]!);
            return { stdout: '', exitCode: 0 };
          }
          throw new Error('Unexpected receiver image operation');
        } });
        const acquired = await machineNativeEffectAdmission.run({
          operation: { operationId: 'archive-import', kind: 'deployment' }, keys,
        }, context => receiver.acquire(image, { references: ['owned:image'], authority: { context },
          acquisition: { operation: 'deploy', archives: [{ image, sha256: archive.sha256, sizeBytes: archive.sizeBytes, acquire: copyArchive }] },
          async pull() { throw new Error('The deployment has no registry copy'); },
        }));
        expect(acquired).toMatchObject({ config: { os: 'linux' } });
        expect(loads).toBe(1);
        expect(boundaryErrors).toEqual([]);
        expect(downloads).toEqual([expect.objectContaining({ input: expect.objectContaining({ path: archive.holder.path }) })]);
        expect(terminal).toEqual([
          expect.objectContaining({ operation: expect.objectContaining({ actionId: 'daemon.filesystem.copy', state: 'succeeded' }) }),
        ]);
        return;
      }
      const copied = await copyArchive().catch((error: unknown) => { throw new Error(JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown factory failure',
        cause: error instanceof Error ? error.cause : undefined,
        acceptedCount: accepted.length, terminalCount: terminal.length, networkPhases,
        boundaryErrors: boundaryErrors.map(value => value instanceof Error ? { message: value.message,
          frames: value.stack?.split('\n').filter(frame => /^\s+at /u.test(frame) && /\/src\//u.test(frame)) }
          : 'Unknown boundary failure') })); });
      expect(copied).toEqual({ path: destination.path, dispose: expect.any(Function) });
      expect(boundaryErrors).toEqual([]);
      const transfer = createPreparedFilesystemTransferClient({ executeAction: executePhase,
        openMachineTunnel: async ({ targetMachineId }) => await openArchiveTunnel(targetMachineId, `archive-control-${++sequence}`, 'ann') });
      const copy = () => transfer.copy({ source: { machineId: archive.holder.machineId, rootPath: archive.holder.rootPath,
        path: sourcePath, serverId: fixture.profileId },
        destination: { ...destination, serverId: fixture.profileId, machineId: job.machineId }, overwrite: false, recursive: false });
      expect(await readFile(destination.path)).toEqual(originalBytes);
      expect(accepted).toEqual([expect.objectContaining({ status: 'accepted', entryTree: expect.any(Object) }),
        expect.objectContaining({ status: 'accepted', prepared: expect.objectContaining({ manifest: expect.any(Object) }) })]);
      const sourceReceipt = FilesystemDownloadOutputSchema.parse(accepted[0]);
      if (!sourceReceipt.success || sourceReceipt.status !== 'accepted') throw new Error('Missing accepted archive export');
      const receiver = await admitDeploymentArchiveChildForHost({ context: invocation,
        machineId: job.machineId, installationId: fixture.installed.installationId });
      const sourceTerminal = await callExactMachineRpc({ credentials: fixture.ann, machineId: archive.holder.machineId,
        serverUrl: fixture.serverHttpBaseUrl, method: ACTION_OPERATION_RPC_METHODS_V2.get,
        request: { operationId: sourceReceipt.operationId, waitForTerminal: true }, timeoutMs: null,
        externalAction: { context: invocation, effectActionId: 'action.operations.get', installationId: fixture.installed.installationId,
          privateKey: fixture.installed.privateKey, deploymentArchive: { origin, receiver } } });
      expect(sourceTerminal).toMatchObject({ operation: { actionId: 'daemon.filesystem.download', state: 'succeeded' } });
      expect(terminal).toEqual([expect.objectContaining({ operation: expect.objectContaining({ actionId: 'daemon.filesystem.copy', state: 'succeeded' }) }),
        expect.objectContaining({ operation: expect.objectContaining({ actionId: 'daemon.filesystem.download', state: 'succeeded' }) })]);
      const dial = vi.spyOn(nativeTransport, 'startMachineTunnel');
      dial.mockRejectedValueOnce(new irohNative.IrohNativeOperationError('transport-unavailable', 'Direct and relay transport unavailable'));
      await expect(copyArchive()).rejects.toMatchObject({ code: 'machine_carrier_unavailable' });
      dial.mockRejectedValueOnce(new irohNative.IrohNativeOperationError('endpoint-identity-mismatch', 'Wrong authenticated endpoint'));
      await expect(copyArchive()).rejects.toMatchObject({ code: 'identity_mismatch' });
      const beforeRefusal = accepted.length;
      signedOrigin = { ...origin, deploymentId: 'unrelated-build' };
      expect(await copy()).toMatchObject({ success: false, errorCode: 'filesystem_transfer_custody_required' });
      signedOrigin = { ...origin, holderInstallationId: 'replaced-holder' };
      expect(await copy()).toMatchObject({ success: false, errorCode: 'action_forbidden' });
      signedOrigin = origin;
      sourcePath = engineArchive;
      expect(await copy()).toMatchObject({ success: false, errorCode: 'filesystem_transfer_custody_required' });
      // The archive's hash is known only from the sealed receipt. The right step with another hash gets nothing.
      sourcePath = join(archive.holder.rootPath, `${'0'.repeat(64)}.tar`);
      expect(await copy()).toMatchObject({ success: false });
      sourcePath = archive.holder.path;
      // The Home alone names the caller. A step it makes up in the name of the computer's present owner opens no other file.
      const [ownDownload] = downloads;
      const step = ownDownload?.context.workspaceSyncSourceExecution;
      const proof = step?.externalActionExecution.deploymentChildExecution;
      if (!ownDownload?.context.machineAdmission || !step || !proof) throw new Error('Missing archive download');
      const authorization = { ...fixture.root, binding: { ...fixture.root.binding, accountId: 'ann', custodianAccountId: 'ann',
        machineId: origin.holderMachineId, installationId: origin.holderInstallationId } };
      const ownerContext = { ...ownDownload.context, authority: 'present_user' as const, callerAuthority: 'present_user' as const,
        callerInputAuthorization: authorization, externalActionExecutionAuthorization: authorization,
        machineAdmission: { ...ownDownload.context.machineAdmission, custodianAccountId: 'ann', role: 'manage' as const },
        workspaceSyncSourceExecution: { ...step, externalActionExecution: { ...step.externalActionExecution, authorization,
          deploymentChildExecution: { ...proof, externalActionExecution: { ...proof.externalActionExecution, authorization } } } } };
      const opensForOwner = async (path: string) => {
        const abort = new AbortController();
        let opened = false;
        await machineHome.run(builderHome, () => effects.get(origin.holderMachineId)!({ actionId: 'daemon.filesystem.download', input: { ...ownDownload.input, path },
          context: { ...ownerContext, signal: abort.signal, actionRequestId: `owner-download-${++sequence}`, operationAcceptance: {
            operationId: `owner-operation-${sequence}`, accept: () => { opened = true; abort.abort(); } } } })).catch(() => undefined);
        return opened;
      };
      const otherFile = join(archive.holder.rootPath, 'private.txt');
      await writeFile(otherFile, 'private');
      expect(await opensForOwner(archive.holder.path)).toBe(true);
      expect(await opensForOwner(otherFile)).toBe(false);
      await rm(otherFile);
      await writeFile(archive.holder.path, 'substituted archive bytes');
      expect(await copy()).toMatchObject({ success: false, errorCode: 'native_failed' });
      await writeFile(archive.holder.path, originalBytes);
      current = false;
      fixture.setCurrent(false);
      await expect(copyArchive()).rejects.toMatchObject({ code: 'action_forbidden' });
      expect(accepted).toHaveLength(beforeRefusal);
      expect(await readFile(destination.path)).toEqual(originalBytes);
      await copied.dispose?.();
    } finally {
      await closeArchiveTunnels();
      await Promise.all(clients.map(client => client.shutdown()));
      await Promise.all([...lifecycles.values()].map(lifecycle => lifecycle.stop()));
      await prepared.value?.dispose(); await channel.close();
      Object.defineProperty(configuration, 'happyHomeDir', homeProperty);
      await rm(directory, { recursive: true, force: true });
      vi.restoreAllMocks();
    }
  });
  it.skipIf(process.platform !== 'linux')('retains actual local-copy recovery custody and the runner uncertain observation when native commit loses its terminal result', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-copy-unknown-owner-'));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const child = new childProcess.ChildProcess();
    const stdin = new PassThrough(); const stdout = new PassThrough(); const stderr = new PassThrough();
    child.stdin = stdin; child.stdout = stdout; child.stderr = stderr; child.kill = () => true;
    let writes = 0;
    stdin.on('data', () => {
      if (++writes === 1) stdout.write('{"v":1,"t":"workspace-confined-prepared"}\n');
      else { stdout.end(); stderr.end(); queueMicrotask(() => child.emit('close', 1, null)); }
    });
    // Replace only the native apply process; real admission, source capture,
    // complete manifest/blob staging, the factory and runner remain in use.
    nativeProcessBoundary.spawn.mockImplementation((_command, args) =>
      args?.[0] === 'workspace-confined-apply' ? child : undefined);
    const owner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'http://localhost:1', pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({
        actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'daemon.filesystem.copy': ['rpc'] } },
      }) }), filesystemActionExecute: client.createFilesystemActionExecutor('home'),
    });
    bindCurrentFilesystemOwner(client, owner);
    const store = createActionOperationStore();
    const runner = createActionOperationRunner({ store, generateOperationId: () => 'native-copy-unknown',
      resolveAction: actionId => ({ actionId, title: 'Copy', operation: {
        version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' },
      } }),
    });
    const scope = { accountId: 'daemon-owner', machineId: 'machine-test' };
    let retainedCustody: string | undefined;
    try {
      const bytes = Buffer.from([0, 255, 128]);
      await writeFile(join(rootPath, 'source.bin'), bytes);
      const result = await runner.observe({ actionId: 'daemon.filesystem.copy', scope,
        input: { rootPath, from: 'source.bin', to: 'copy.bin', overwrite: false, recursive: false },
        execute: async context => owner.execute('daemon.filesystem.copy', {
          rootPath, from: 'source.bin', to: 'copy.bin', overwrite: false, recursive: false,
        }, { ...context, ...await verifiedFilesystemPersonContext('daemon.filesystem.copy', {
          rootPath, from: 'source.bin', to: 'copy.bin', overwrite: false, recursive: false,
        }, { accountId: scope.accountId, signal: context.signal }) }),
      });
      if (!result.ok) retainedCustody = /private recovery custody is retained at (.+)$/u.exec(result.error)?.[1];
      expect(result).toMatchObject({ ok: false, errorCode: 'indeterminate' });
      expect(store.get(scope, 'native-copy-unknown')).toMatchObject({ observation: { kind: 'outcome_uncertain', code: 'indeterminate' } });
      expect(store.get(scope, 'native-copy-unknown')).not.toHaveProperty('settledAt');
      expect(retainedCustody).toBeDefined();
      const kept = await readdir(join(retainedCustody!, 'capture'));
      expect(kept).toHaveLength(1);
      expect(await readFile(join(retainedCustody!, 'capture', kept[0]!))).toEqual(bytes);
      await expect(stat(join(rootPath, 'copy.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(rootPath, 'source.bin'))).toEqual(bytes);
    } finally {
      nativeProcessBoundary.spawn.mockReset(); await client.shutdown();
      if (retainedCustody && dirname(retainedCustody) === tmpdir() && basename(retainedCustody).startsWith('filesystem-copy-')) {
        await rm(retainedCustody, { recursive: true, force: true });
      }
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'linux').each(['cancel', 'retire'] as const)('keeps local cancellation distinct from finite owner retirement after staging: %s', async mode => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-copy-cancel-owner-'));
    const client = await createBoundFilesystemMachineClient('owner-token', { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const controller = new AbortController();
    const child = new childProcess.ChildProcess();
    const stdin = new PassThrough(); const stdout = new PassThrough(); const stderr = new PassThrough();
    child.stdin = stdin; child.stdout = stdout; child.stderr = stderr; child.kill = () => true;
    let prepared = false;
    let retirement: Promise<void> | undefined;
    let materialPath: string | undefined;
    const decisions: string[] = [];
    stdin.on('data', chunk => {
      if (!prepared) {
        const request: unknown = JSON.parse(String(chunk));
        if (!request || typeof request !== 'object' || !('materialPath' in request) || typeof request.materialPath !== 'string')
          throw new Error('Missing native prepared copy material');
        materialPath = request.materialPath;
        prepared = true;
        if (mode === 'cancel') {
          controller.abort();
          stdout.write('{"v":1,"t":"workspace-confined-prepared"}\n');
        } else {
          // Retirement rejects new work, not this already-admitted copy.
          retirement = client.shutdown();
          void retirement.then(() => stdout.write('{"v":1,"t":"workspace-confined-prepared"}\n'),
            error => child.emit('error', error));
        }
      }
      else {
        const decision: unknown = JSON.parse(String(chunk));
        if (!decision || typeof decision !== 'object' || !('decision' in decision) || typeof decision.decision !== 'string')
          throw new Error('Missing native copy decision');
        decisions.push(decision.decision);
        void (async () => {
          if (decision.decision === 'commit') {
            if (!materialPath) throw new Error('Missing native prepared copy material');
            await copyFile(materialPath, join(rootPath, 'destination.bin'));
            stdout.write('{"v":1,"t":"workspace-confined-result","status":"installed"}\n');
          }
          stdout.end(); stderr.end(); queueMicrotask(() => child.emit('close', 0, null));
        })().catch(error => child.emit('error', error));
      }
    });
    nativeProcessBoundary.spawn.mockImplementation((_command, args) =>
      args?.[0] === 'workspace-confined-apply' ? child : undefined);
    bindCurrentFilesystemOwner(client, createActionExecutor(createCliActionDeps({ token: 'owner-token', sessionId: '', mode: 'plain', ctx: null })));
    try {
      await writeFile(join(rootPath, 'source.bin'), Buffer.from([0, 255, 128]));
      await writeFile(join(rootPath, 'destination.bin'), 'incumbent');
      const result = await client.createFilesystemActionExecutor('home')({ actionId: 'daemon.filesystem.copy',
        input: { rootPath, from: 'source.bin', to: 'destination.bin', overwrite: true, recursive: false },
        context: await verifiedFilesystemPersonContext('daemon.filesystem.copy', {
          rootPath, from: 'source.bin', to: 'destination.bin', overwrite: true, recursive: false,
        }, { accountId: 'owner', signal: controller.signal }),
      });
      if (retirement) await retirement;
      expect(prepared).toBe(true);
      if (mode === 'cancel') {
        expect(result, JSON.stringify(result)).toMatchObject({ success: false, errorCode: 'cancelled' });
        expect(decisions).toEqual(['abort']);
        expect(await readFile(join(rootPath, 'destination.bin'), 'utf8')).toBe('incumbent');
      } else {
        expect(result, JSON.stringify(result)).toEqual({ success: true });
        expect(decisions).toEqual(['commit']);
        expect(await readFile(join(rootPath, 'destination.bin'))).toEqual(Buffer.from([0, 255, 128]));
        expect(await client.createFilesystemActionExecutor('home')({ actionId: 'daemon.filesystem.copy',
          input: { rootPath, from: 'source.bin', to: 'next.bin', overwrite: false, recursive: false },
          context: await verifiedFilesystemPersonContext('daemon.filesystem.copy', {
            rootPath, from: 'source.bin', to: 'next.bin', overwrite: false, recursive: false,
          }, { accountId: 'owner' }),
        })).toMatchObject({ ok: false, errorCode: 'filesystem_action_owner_unavailable' });
        await expect(stat(join(rootPath, 'next.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(decisions).toEqual(['commit']);
      }
    } finally { nativeProcessBoundary.spawn.mockReset(); await (retirement ?? client.shutdown()); await rm(rootPath, { recursive: true, force: true }); }
  });

  it('does not substitute the host transport for an external requester whose signed Machine admission is unavailable', async () => {
    let sent = false;
    const deps = createCliActionDeps({ token: 'host-account', sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async () => {
        sent = true;
        return { success: true };
      } },
    });
    await expect(deps.filesystemActionExecute!({ actionId: 'daemon.filesystem.delete',
      input: { rootPath: '/selected/workspace', path: 'entry', recursive: false },
      context: { surface: 'api', authority: 'account_automation',
        externalActionTarget: { kind: 'machine', machineId: 'machine' },
        externalActionCredential: { accountId: 'external-requester', principalId: 'principal',
          credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 },
      },
    })).rejects.toMatchObject({ code: 'not_authenticated' });
    expect(sent).toBe(false);
  });

  it('keeps a foreign requester closed at the full factory while admitted owner-local effects retain their Account identity', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-filesystem-requester-'));
    const installationId = (await readOrCreateInstallationIdentity()).installationId;
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
    const client = await createBoundFilesystemMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const requesterAccounts: Array<string | undefined> = [];
    const requesterCredentials: unknown[] = [];
    const localEffects = client.createFilesystemActionExecutor('home');
    const fullOwner = createCliActionExecutor({ token, sessionId: '', mode: 'plain', ctx: null,
      serverId: 'home', serverHttpBaseUrl: 'http://localhost:1', pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({
        actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'daemon.filesystem.copy': ['rpc', 'cli'] } },
      }) }),
      filesystemActionExecute: async request => {
        requesterAccounts.push(request.context.runtimeAccountId);
        requesterCredentials.push(request.context.externalActionCredential);
        return await localEffects(request);
      },
    });
    bindCurrentFilesystemOwner(client, fullOwner);
    const manager = new RpcHandlerManager({ scopePrefix: 'machine-test', localMachineId: 'machine-test', encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'machine-test', resolveCustodianAccountId: async () => 'daemon-owner',
        resolveInstallationId: () => installationId,
        // The Home's current Machine-admission lookup is the network boundary.
        verifyMachineAdmission: async () => true,
      }),
    });
    const registration = registerFileSystemHandlers(manager, rootPath, { actionExecutor: fullOwner, mutationMachineId: 'machine-test' });
    try {
      const bytes = Buffer.from([0, 255, 128]);
      await writeFile(join(rootPath, 'source.bin'), bytes);
      const admittedRequest = { method: 'machine-test:daemon.filesystem.copy',
        params: { rootPath, from: 'source.bin', to: 'copy.bin', overwrite: false, recursive: false },
        callerAuthority: 'account_automation', machineAdmission: { actorAccountId: 'verified-requester',
          custodianAccountId: 'daemon-owner', machineId: 'machine-test', installationId,
          role: 'use', encryptionMode: 'plain' },
      } satisfies Parameters<typeof manager.handleRequest>[0];
      expect(await manager.handleRequest({ ...admittedRequest, params: {
        ...admittedRequest.params, to: 'spoof-copy.bin', surface: 'rpc', runtimeAccountId: 'daemon-owner',
      } })).toMatchObject({ errorCode: expect.any(String) });
      await expect(stat(join(rootPath, 'spoof-copy.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await manager.handleRequest(admittedRequest)).toMatchObject({
        errorCode: expect.any(String),
      });
      expect(requesterAccounts).toEqual([]);
      await expect(stat(join(rootPath, 'copy.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await manager.invokeLocal('daemon.filesystem.copy', admittedRequest.params, {
        rpcContext: { ...await verifiedFilesystemPersonContext('daemon.filesystem.copy', admittedRequest.params),
          callerAuthority: 'present_user' },
      })).toEqual({ success: true });
      expect(requesterAccounts).toEqual(['daemon-owner']);
      expect(requesterCredentials).toEqual([undefined]);
      expect(await readFile(join(rootPath, 'copy.bin'))).toEqual(bytes);
      expect(await readFile(join(rootPath, 'source.bin'))).toEqual(bytes);
    } finally {
      await registration.dispose();
      await client.shutdown();
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it('does not borrow the daemon Account waiver or approval store for an admitted foreign requester without its Account authority', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-filesystem-foreign-policy-'));
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'daemon-owner' })).toString('base64url')}.signature`;
    const client = new ApiMachineClient(token, { id: 'machine-test', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const fullOwner = createCliActionExecutor({ token, credentials: { token, encryption: null },
      sessionId: '', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'http://localhost:1',
      pluginActionExecutionOwner: 'current_process', filesystemActionExecute: client.createFilesystemActionExecutor('home'),
      actionsSettingsProvider: createActionSettingsProvider({ scopeKey: resolveAccountSettingsScopeKey({ token: token }),
        accountSettings: accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {},
          approvalWaivedSurfaces: { 'daemon.filesystem.copy': ['rpc', 'api'] } } }),
      }),
    });
    bindCurrentFilesystemOwner(client, fullOwner);
    const manager = new RpcHandlerManager({ scopePrefix: 'machine-test', localMachineId: 'machine-test', encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'machine-test', resolveCustodianAccountId: async () => 'daemon-owner', resolveInstallationId: () => 'installation',
        // Only the current Home admission lookup is a replaced network boundary.
        verifyMachineAdmission: async () => true,
      }),
    });
    const registration = registerFileSystemHandlers(manager, rootPath, { actionExecutor: fullOwner, mutationMachineId: 'machine-test' });
    const reads = vi.spyOn(axios, 'get');
    const writes = vi.spyOn(axios, 'post');
    try {
      const bytes = Buffer.from([0, 255, 128]);
      await writeFile(join(rootPath, 'source.bin'), bytes);
      const result = await manager.handleRequest({ method: 'machine-test:daemon.filesystem.copy',
        params: { rootPath, from: 'source.bin', to: 'foreign-copy.bin', overwrite: false, recursive: false },
        callerAuthority: 'account_automation', machineAdmission: { actorAccountId: 'verified-requester',
          custodianAccountId: 'daemon-owner', machineId: 'machine-test', installationId: 'installation', role: 'use', encryptionMode: 'plain' },
      });
      expect(result).toMatchObject({ errorCode: expect.any(String) });
      expect(await fullOwner.prepare('daemon.filesystem.copy', {
        rootPath, from: 'source.bin', to: 'foreign-copy.bin', overwrite: false, recursive: false,
      }, { surface: 'rpc', runtimeAccountId: 'verified-requester', authority: 'account_automation',
        externalActionTarget: { kind: 'machine', machineId: 'machine-test' },
      })).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'filesystem_requester_account_authority_unavailable' } });
      const externalRequesterContext = { surface: 'api' as const, authority: 'account_automation' as const,
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine-test' },
        externalActionCredential: { accountId: 'verified-requester', principalId: 'principal',
          credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 },
      };
      const externalInput = { rootPath, from: 'source.bin', to: 'foreign-api-copy.bin', overwrite: false, recursive: false };
      expect(await fullOwner.prepare('daemon.filesystem.copy', externalInput, externalRequesterContext))
        .toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'filesystem_requester_account_authority_unavailable' } });
      expect(await fullOwner.execute('daemon.filesystem.copy', externalInput, externalRequesterContext))
        .toMatchObject({ ok: false, errorCode: 'filesystem_requester_account_authority_unavailable' });
      await expect(stat(join(rootPath, 'foreign-copy.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(rootPath, 'foreign-api-copy.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(rootPath, 'source.bin'))).toEqual(bytes);
      expect(reads).not.toHaveBeenCalled();
      expect(writes.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith('/v1/artifacts'))).toEqual([]);
    } finally {
      reads.mockRestore(); writes.mockRestore();
      await registration.dispose(); await client.shutdown(); await rm(rootPath, { recursive: true, force: true });
    }
  });

  it('refuses generic MCP transfers without concrete byte custody before contacting the machine', async () => {
    // The credentialed public front door refuses absent custody before
    // approval/admission. The lower protocol executor does not own a driver.
    const requests = vi.spyOn(axios, 'request');
    const reads = vi.spyOn(axios, 'get');
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials: { token: 'admitted-caller', encryption: null },
        pluginActionExecutionOwner: 'current_process' });
      const input = { rootPath: '/workspace', path: 'file', destination: { destinationId: 'arbitrary' }, asZip: false };
      const context = { surface: 'mcp' as const, authority: 'account_automation' as const,
        externalActionTarget: { kind: 'machine' as const, machineId: 'machine' } };
      expect(await executor.execute('daemon.filesystem.download', input, context))
        .toMatchObject({ ok: false, errorCode: 'filesystem_transfer_custody_required' });
      expect(await executor.prepare('daemon.filesystem.download', input, context))
        .toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'filesystem_transfer_custody_required' } });
      expect(requests).not.toHaveBeenCalled();
      expect(reads).not.toHaveBeenCalled();
    } finally {
      requests.mockRestore();
      reads.mockRestore();
    }
  });
  it('admits qualified MCP copy through canonical disabled-surface policy before any endpoint call', async () => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-one', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const } satisfies persistence.StoredCredentials;
    for (const serverId of ['source', 'destination']) {
      await serverProfiles.adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, createIfMissing: true, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: `srv_${serverId}`, canonicalServerUrl: `https://${serverId}.example.test`,
          revision: 1, endpoints: [{ kind: 'https', url: `https://${serverId}.example.test` }] } });
      await persistence.writeStoredCredentialsForServerId(serverId, credentials);
    }
    const requests = vi.spyOn(axios, 'request');
    const reads = vi.spyOn(axios, 'get');
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'destination', serverApiUrl: 'https://destination.example.test',
        serverIdentityId: 'srv_destination', machineId: 'destination-machine', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
          v: 1, actions: { 'daemon.filesystem.copy': { disabledSurfaces: ['mcp'] } },
        } }) }),
      });
      const input = { kind: 'target_copy', source: { serverId: 'source', machineId: 'source-machine', rootPath: '/source', path: 'binary' },
        destination: { serverId: 'destination', machineId: 'destination-machine', rootPath: '/destination', path: 'binary' }, overwrite: false, recursive: false };
      const context = { surface: 'mcp' as const, serverId: 'destination', externalActionTarget: { kind: 'machine' as const, machineId: 'destination-machine' } };
      expect(await executor.execute('daemon.filesystem.copy', input, context)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
      expect(await executor.prepare('daemon.filesystem.copy', input, context)).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'action_disabled' } });
      expect(requests).not.toHaveBeenCalled(); expect(reads).not.toHaveBeenCalled(); expect(network).not.toHaveBeenCalled();
    } finally { requests.mockRestore(); reads.mockRestore(); network.mockRestore(); }
  });

  it('cancels a prepared concrete copy invocation before remote effects', async () => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-one', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const } satisfies persistence.StoredCredentials;
    for (const serverId of ['source', 'destination']) {
      await serverProfiles.adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, createIfMissing: true, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: `srv_${serverId}`, canonicalServerUrl: `https://${serverId}.example.test`,
          revision: 1, endpoints: [{ kind: 'https', url: `https://${serverId}.example.test` }] } });
      await persistence.writeStoredCredentialsForServerId(serverId, credentials);
    }
    const requests = vi.spyOn(axios, 'request'); const reads = vi.spyOn(axios, 'get'); const network = vi.spyOn(globalThis, 'fetch');
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'destination', serverApiUrl: 'https://destination.example.test',
        serverIdentityId: 'srv_destination', machineId: 'destination-machine', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
          v: 1, actions: {}, approvalWaivedSurfaces: { 'daemon.filesystem.copy': ['mcp'] },
        } }) }),
      });
      const input = { kind: 'target_copy', source: { serverId: 'source', machineId: 'source-machine', rootPath: '/source', path: 'binary' },
        destination: { serverId: 'destination', machineId: 'destination-machine', rootPath: '/destination', path: 'binary' }, overwrite: false, recursive: false };
      const controller = new AbortController();
      const prepared = await executor.prepare('daemon.filesystem.copy', input, { surface: 'mcp', serverId: 'destination', signal: controller.signal,
        externalActionTarget: { kind: 'machine', machineId: 'destination-machine' } });
      expect(prepared.kind).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error('Copy admission did not produce a concrete invocation');
      const readsBeforeCancellation = network.mock.calls.length;
      const requestsBeforeCancellation = requests.mock.calls.length;
      const httpReadsBeforeCancellation = reads.mock.calls.length;
      controller.abort();
      expect(await prepared.invocation.run()).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(requests.mock.calls.length).toBe(requestsBeforeCancellation); expect(reads.mock.calls.length).toBe(httpReadsBeforeCancellation);
      expect(network.mock.calls.length).toBe(readsBeforeCancellation);
    } finally { requests.mockRestore(); reads.mockRestore(); network.mockRestore(); }
  });

  it('refuses PAT address-only copy without an admitted mounted operation before source or destination effects', async () => {
    const credentials = { token: 'api-token', encryption: null, credentialProvenance: 'api_token' as const } satisfies persistence.StoredCredentials;
    const requests = vi.spyOn(axios, 'request'); const reads = vi.spyOn(axios, 'get'); const network = vi.spyOn(globalThis, 'fetch');
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials, pluginActionExecutionOwner: 'current_process' });
      const input = { kind: 'target_copy', source: { serverId: 'source', machineId: 'source-machine', rootPath: '/source', path: 'binary' },
        destination: { serverId: 'destination', machineId: 'destination-machine', rootPath: '/destination', path: 'binary' }, overwrite: false, recursive: false };
      expect(await executor.execute('daemon.filesystem.copy', input, { surface: 'mcp' })).toMatchObject({ ok: false, errorCode: 'filesystem_transfer_custody_required' });
      expect(await executor.prepare('daemon.filesystem.copy', input, { surface: 'agent' })).toMatchObject({ kind: 'settled', result: { ok: false, errorCode: 'filesystem_transfer_custody_required' } });
      expect(requests).not.toHaveBeenCalled(); expect(reads).not.toHaveBeenCalled(); expect(network).not.toHaveBeenCalled();
    } finally { requests.mockRestore(); reads.mockRestore(); network.mockRestore(); }
  });
  it.each([false, true])('keeps standalone copy approval deferred and cancels containing copy custody before effects (retained operation=%s)', async retained => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-one', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const } satisfies persistence.StoredCredentials;
    for (const serverId of ['source', 'destination']) {
      await serverProfiles.adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, createIfMissing: true, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: `srv_${serverId}`, canonicalServerUrl: `https://${serverId}.example.test`,
          revision: 1, endpoints: [{ kind: 'https', url: `https://${serverId}.example.test` }] } });
      await persistence.writeStoredCredentialsForServerId(serverId, credentials);
    }
    let artifact: Readonly<Record<string, unknown>> | undefined;
    const paths: string[] = [];
    const eligibility = vi.spyOn(axios, 'request').mockImplementation(async config => {
      const parsed = new URL(String(config.url)); paths.push(parsed.pathname);
      if (parsed.pathname === '/v1/automations/actions/index') {
        expect(config.method).toBe('GET');
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      expect(config.method).toBe('POST');
      expect(parsed.href).toBe('https://destination.example.test/v1/auth/api-tokens/list');
      expect(config.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}` });
      return { status: 200, data: { tokens: [] } };
    });
    const reads = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname; paths.push(path);
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'account-one' } };
      if (artifact && path === `/v1/artifacts/${artifact.id}`) return { status: 200, data: artifact };
      if (!artifact && path.startsWith('/v1/artifacts/')) return { status: 404, data: { error: 'Artifact not found' } };
      throw new Error(`Unexpected admission HTTP read: ${path}`);
    });
    const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, wire) => {
      const path = new URL(String(url)).pathname; paths.push(path);
      if (path === '/v1/artifacts/read') return artifactReadResponse(wire, id => artifact?.id === id ? { publicAudience: 'none', ...artifact, id } : null);
      const input = readCarrierMutation(wire);
      if (path === '/v1/artifacts') {
        artifact = { ...input, ownerAccountId: 'account-one', access: 'owner', encryptionMode: 'plain',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return { status: 200, data: { id: input.id, headerVersion: 1, bodyVersion: 1 } };
      }
      if (artifact && path === `/v1/artifacts/${artifact.id}`) {
        const headerVersion = Number(artifact.headerVersion) + 1; const bodyVersion = Number(artifact.bodyVersion) + 1;
        artifact = { ...artifact, ...input, headerVersion, bodyVersion };
        return { status: 200, data: { success: true, headerVersion, bodyVersion } };
      }
      throw new Error(`Unexpected admission HTTP write: ${path}`);
    });
    const networkPaths: string[] = [];
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      const parsed = new URL(String(url)); networkPaths.push(parsed.pathname);
      if (parsed.origin === 'https://destination.example.test'
        && (parsed.pathname === '/v1/features' || parsed.pathname === '/v1/features/authenticated')) {
        return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_destination' } } });
      }
      throw new Error(`Unexpected copy network effect: ${parsed.pathname}`);
    });
    const socket = new EventEmitter();
    socket.on(SOCKET_RPC_EVENTS.REGISTER, packet => queueMicrotask(() => socket.emit(SOCKET_RPC_EVENTS.REGISTERED, packet)));
    const networkSocket = Object.assign(socket, { io: createSocketIoManagerStub(), connected: false,
      connect: () => { networkSocket.connected = true; socket.emit('connect'); return networkSocket; },
      disconnect: () => { networkSocket.connected = false; return networkSocket; }, close: () => networkSocket });
    copySocketBoundary.create.mockReturnValue(networkSocket);
    const coordinator = getSharedBlockingApprovalCoordinator();
    const controller = new AbortController();
    const scope = { accountId: 'account-one', machineId: 'destination-machine' };
    const operationId = 'held-copy-operation';
    const operation = createActionOperationRunner({ store: createActionOperationStore(), generateOperationId: () => operationId,
      resolveAction: id => { const spec = getActionSpec(ActionIdSchema.parse(id));
        return { actionId: spec.id, title: spec.title, operation: spec.operation }; } });
    let pending: Promise<unknown> | undefined;
    let settled: unknown;
    let artifactId: string | undefined;
    try {
      const executeCopy = (signal: AbortSignal, operationAcceptance?: ActionExecutorContext['operationAcceptance']) => {
        const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'destination', serverApiUrl: 'https://destination.example.test',
        serverIdentityId: 'srv_destination', machineId: 'destination-machine', pluginActionExecutionOwner: 'current_process',
        ...(operationAcceptance ? { hostActionApprovalLifetime: { operationId: operationAcceptance.operationId, signal } } : {}),
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
          v: 1, actions: { 'daemon.filesystem.copy': { approvalRequiredSurfaces: ['mcp'] } },
        } }) }),
        });
        return executor.execute('daemon.filesystem.copy', input, { surface: 'mcp', actionRequestId: 'held-copy', signal, serverId: 'destination',
          authority: 'account_automation', actionCaller: { kind: 'host' }, operationAcceptance,
          externalActionTarget: { kind: 'machine', machineId: 'destination-machine' } });
      };
      const input = { kind: 'target_copy', source: { serverId: 'source', machineId: 'source-machine', rootPath: '/source', path: 'binary' },
        destination: { serverId: 'destination', machineId: 'destination-machine', rootPath: '/destination', path: 'binary' }, overwrite: false, recursive: false };
      pending = (retained ? operation.observe({ actionId: 'daemon.filesystem.copy', input, scope, response: 'terminal', cancellation: 'supported',
        execute: context => executeCopy(context.signal, context.operationAcceptance) }) : executeCopy(controller.signal))
        .then(result => { settled = result; return result; });
      await vi.waitFor(() => {
        expect(artifact, JSON.stringify({ settled, paths })).toBeDefined(); artifactId = String(artifact?.id);
        expect(coordinator.getLiveWaiterCount(artifactId), JSON.stringify(settled)).toBe(retained ? 1 : 0);
      });
      if (!artifact || !artifactId) throw new Error('Actual approval Artifact was not created');
      const content = decodePlainArtifactStoredContent(String(artifact.body));
      if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string') throw new Error('Approval body is unavailable');
      const request = StoredApprovalRequestSchema.parse(JSON.parse(content.body));
      expect(request.actionId).toBe('daemon.filesystem.copy');
      expect(paths.every(path => path === '/v1/account/encryption' || path === '/v1/account/encryption/currentness' || path === '/v1/account/profile' || path === '/v1/auth/api-tokens/list' || path === '/v1/automations/actions/index' || path.startsWith('/v1/artifacts'))).toBe(true);
      if (retained) operation.cancel(scope, operationId);
      else controller.abort();
      const result = await pending;
      if (retained) expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'cancelled' });
      else {
        expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
        expect(request).toMatchObject({ status: 'open', approval: { flow: 'deferred' } });
      }
      expect(paths.every(path => path === '/v1/account/encryption' || path === '/v1/account/encryption/currentness' || path === '/v1/account/profile' || path === '/v1/auth/api-tokens/list' || path === '/v1/automations/actions/index' || path.startsWith('/v1/artifacts'))).toBe(true);
      expect(networkPaths.every(path => path === '/v1/features' || path === '/v1/features/authenticated'), JSON.stringify(networkPaths)).toBe(true);
    } finally {
      controller.abort(); operation.cancel(scope, operationId); if (artifactId) coordinator.cancelApproval(artifactId);
      await pending?.catch(() => undefined);
      copySocketBoundary.create.mockReset(); eligibility.mockRestore(); reads.mockRestore(); writes.mockRestore(); network.mockRestore();
    }
  });
  it.each(['mcp', 'agent', 'cli'] as const)('uses captured Account-JWT exact Home RPC without a per-Home daemon for admitted %s copy', async surface => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-one', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const } satisfies persistence.StoredCredentials;
    for (const serverId of ['source', 'destination']) {
      await serverProfiles.adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, createIfMissing: true, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: `srv_${serverId}`, canonicalServerUrl: `https://${serverId}.example.test`,
          revision: 1, endpoints: [{ kind: 'https', url: `https://${serverId}.example.test` }] } });
      await persistence.writeStoredCredentialsForServerId(serverId, credentials);
    }
    const requests = vi.spyOn(axios, 'request');
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      expect(String(url)).toBe('https://source.example.test/v1/machines/source-machine');
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${credentials.token}` });
      return { data: { machine: { id: 'source-machine', storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        revokedAt: null, replacedByMachineId: null } } };
    });
    const socket = new EventEmitter();
    const io = createSocketIoManagerStub();
    const rpcRequests: unknown[] = [];
    const networkSocket = Object.assign(socket, { io, connected: false,
      connect: () => { networkSocket.connected = true; socket.emit('connect'); return networkSocket; },
      disconnect: () => { networkSocket.connected = false; return networkSocket; }, close: () => networkSocket,
      emitWithAck: async (_event: string, request: Readonly<{ method: string; params: unknown }>) => {
        expect(request.method).toBe('source-machine:daemon.filesystem.download');
        const opened = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, request.params, request.method);
        rpcRequests.push(opened.params);
        return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' },
          { ok: false, errorCode: 'filesystem_requester_account_authority_unavailable', error: 'Requester authority unavailable' }, opened.callId) };
      },
    });
    // Socket.IO is the actual network boundary; transport, codec, exact target
    // lookup, policy and the byte-client admission remain real.
    copySocketBoundary.create.mockReturnValue(networkSocket);
    try {
      const actionsSettingsProvider = createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
        v: 1, actions: {}, approvalWaivedSurfaces: { 'daemon.filesystem.copy': [surface] },
      } }) });
      const input = { kind: 'target_copy', source: { serverId: 'source', machineId: 'source-machine', rootPath: '/source', path: 'binary' },
        destination: { serverId: 'destination', machineId: 'destination-machine', rootPath: '/destination', path: 'binary' }, overwrite: false, recursive: false };
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'destination', serverApiUrl: 'https://destination.example.test',
        serverIdentityId: 'srv_destination', actionsSettingsProvider,
        ...(surface === 'cli' ? { externalActionClient: true } :
          { machineId: 'destination-machine', pluginActionExecutionOwner: 'current_process' }),
      });
      const result = await executor.execute('daemon.filesystem.copy', input, { surface, authority: 'account_automation', actionRequestId: 'copy-request',
        serverId: 'destination', ...(surface === 'cli' ? {} : { externalActionTarget: { kind: 'machine', machineId: 'destination-machine' } }) });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false });
      expect(rpcRequests, JSON.stringify(result)).toEqual([{ v: 1, kind: 'targeted_action_rpc', target: { kind: 'machine', machineId: 'source-machine' },
        input: { rootPath: '/source', path: 'binary', asZip: false, format: 'entry_tree', destination: { destinationId: expect.any(String) } } }]);
      expect(copySocketBoundary.create.mock.calls[0]?.[0]).toBe('https://source.example.test/');
      expect(copySocketBoundary.create.mock.calls[0]?.[1]).toMatchObject({ auth: { token: credentials.token, authorityCeiling: 'account_automation' } });
      expect(requests).not.toHaveBeenCalled();
    } finally { copySocketBoundary.create.mockReset(); requests.mockRestore(); reads.mockRestore(); }
  });
  it.each([
    { surface: 'mcp' as const, approval: false, prepare: true, portableHomeIds: true },
    { surface: 'agent' as const, approval: false, prepare: false, portableHomeIds: false },
    { surface: 'mcp' as const, approval: true, prepare: false, portableHomeIds: true },
  ])('captures each Home credential once for public $surface binary copy despite saved-file replacement (containing operation=$approval, portable Home IDs=$portableHomeIds)', async ({ surface, approval, prepare, portableHomeIds }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-public-copy-'));
    const sourceCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'source-account', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const } satisfies persistence.StoredCredentials;
    const destinationCredentials = { ...sourceCredentials, token: `header.${Buffer.from(JSON.stringify({ sub: 'destination-account', session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature` };
    for (const [serverId, credentials] of [['source', sourceCredentials], ['destination', destinationCredentials]] as const) {
      await serverProfiles.adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: serverId, createIfMissing: true, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: `srv_${serverId}`, canonicalServerUrl: `https://${serverId}.example.test`,
          revision: 1, endpoints: [{ kind: 'https', url: `https://${serverId}.example.test` }] } });
      await persistence.writeStoredCredentialsForServerId(serverId, credentials);
    }
    // Observe actual OS credential reads while keeping the profile, decoder,
    // transfer orchestration and receiving filesystem owners real.
    const credentialReads = vi.spyOn(fsPromises, 'readFile');
    const readHomes = () => credentialReads.mock.calls.flatMap(([path]) => {
      if (String(path) === join(configuration.serversDir, 'source', 'access.key')) return ['source'];
      if (String(path) === join(configuration.serversDir, 'destination', 'access.key')) return ['destination'];
      return [];
    });
    let credentialsReplaced = false;
    const replaceCredentials = async () => {
      if (credentialsReplaced) return;
      credentialsReplaced = true;
      for (const [serverId, credentials] of [['source', sourceCredentials], ['destination', destinationCredentials]] as const) {
        await persistence.writeStoredCredentialsForServerId(serverId, { ...credentials,
          token: `header.${Buffer.from(JSON.stringify({ sub: `${serverId}-replacement-account`, session: 'filesystem-terminal-fixture' })).toString('base64url')}.signature` });
      }
    };
    const reservation = createServer();
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const address = reservation.address(); if (!address || typeof address === 'string') throw new Error('Expected loopback port');
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    const lifecycle = createDirectTransferServerLifecycle({ bindPort: address.port, listenerClasses: ['loopback_http'] });
    const effect = createPreparedFilesystemTransferActionExecutor({ lifecycle, workingDirectory: directory, accessPolicy: { kind: 'restrictedRoots', roots: [directory] } });
    const store = createActionOperationStore(); let sequence = 0;
    const runner = createActionOperationRunner({ store, generateOperationId: () => `public-copy-${++sequence}`,
      resolveAction: id => {
        const spec = getActionSpec(ActionIdSchema.parse(id));
        return { actionId: spec.id, title: spec.title, operation: spec.operation };
      } });
    const signingKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(7)), secretKey: new Uint8Array(32).fill(7) };
    const endpointId = 'b'.repeat(64);
    const tunnels: Awaited<ReturnType<typeof startAdmittedTransferTcpProxy>>[] = [];
    const home = (url: string) => new URL(url).hostname.split('.')[0];
    const account = (id: string) => id === 'source' ? 'source-account' : 'destination-account';
    const token = (id: string) => id === 'source' ? sourceCredentials.token : destinationCredentials.token;
    const methods: string[] = [];
    let artifact: Readonly<Record<string, unknown>> | undefined;
    const eligibility = vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (new URL(String(config.url)).pathname === '/v1/automations/actions/index') {
        expect(config.method).toBe('GET');
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      expect(config.method).toBe('POST');
      expect(config.url).toBe('https://destination.example.test/v1/auth/api-tokens/list');
      expect(config.headers).toMatchObject({ Authorization: `Bearer ${destinationCredentials.token}` });
      return { status: 200, data: { tokens: [] } };
    });
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const parsed = new URL(String(url)); const id = home(parsed.href);
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token(id)}` });
      if (parsed.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (parsed.pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (artifact && parsed.pathname === `/v1/artifacts/${artifact.id}`) return { status: 200, data: artifact };
      // Approval publication first reads its deterministic id to join an
      // existing request; the HTTP owner returns 404 before its first create.
      if (!artifact && parsed.pathname.startsWith('/v1/artifacts/')) return { status: 404, data: { error: 'Artifact not found' } };
      if (parsed.pathname === '/v1/account/profile') return { status: 200, data: { id: account(id) } };
      expect(parsed.pathname).toBe(`/v1/machines/${id}-machine`);
      return { status: 200, data: { machine: { id: `${id}-machine`, active: true, kind: 'persistent', storageMode: 'plain',
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null, replacedByMachineId: null, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { irohMachineEndpoint: { protocolVersions: [1], endpointId } } } } };
    });
    const writes = vi.spyOn(axios, 'post').mockImplementation(async (url, value, options) => {
      const parsed = new URL(String(url)); const id = home(parsed.href);
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token(id)}` });
      if (parsed.pathname === '/v1/artifacts/read') return artifactReadResponse(value, artifactId => artifact?.id === artifactId ? { publicAudience: 'none', ...artifact, id: artifactId } : null);
      if (parsed.pathname === '/v1/artifacts') {
        const input = readCarrierMutation(value);
        artifact = { ...input, ownerAccountId: account(id), access: 'owner', encryptionMode: 'plain',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        return { status: 200, data: { id: input.id, headerVersion: 1, bodyVersion: 1 } };
      }
      if (artifact && parsed.pathname === `/v1/artifacts/${artifact.id}`) {
        const input = readCarrierMutation(value);
        const headerVersion = Number(artifact.headerVersion) + 1; const bodyVersion = Number(artifact.bodyVersion) + 1;
        artifact = { ...artifact, ...input, headerVersion, bodyVersion };
        return { status: 200, data: { success: true, headerVersion, bodyVersion } };
      }
      expect(parsed.pathname).toBe('/v1/machines/peer/mediation/route-grants');
      const { kind, ttlMs, ...binding } = DirectRouteGrantRequestV2Schema.parse(value);
      const now = Date.now();
      const payload = DirectRouteGrantPayloadV2Schema.parse({ ...binding, accountId: account(id), grantId: `${id}-grant`,
        iat: now, exp: now + ttlMs, aud: 'happier-daemon-route-grant', proofKind: kind });
      return { status: 200, data: { ok: true, grant: { payload, signature: { alg: 'ml-dsa-65', keyId: 'home-key',
        valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createDirectRouteGrantSigningInputV2(payload)), signingKey.secretKey)).toString('base64url') } } } };
    });
    const nativeFetch = globalThis.fetch;
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === '/v1/features') return Response.json({ features: {}, capabilities: {
        ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: `srv_${home(parsed.href)}` },
      } });
      if (parsed.pathname === '/v1/features/authenticated') {
        expect(init?.headers).toMatchObject({ Authorization: `Bearer ${token(home(parsed.href))}` });
        return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: `srv_${home(parsed.href)}` }, machines: { peerMediation: { grantSigningKeys: [{ keyId: 'home-key',
          publicKey: Buffer.from(signingKey.publicKey).toString('base64url') }] } } } });
      }
      return await nativeFetch(url, init);
    });
    const unavailableNative = async (): Promise<never> => { throw new Error('Unexpected native transport operation'); };
    const native = {
      getAvailability: () => { throw new Error('Unexpected native availability read'); },
      startHomeAcceptor: unavailableNative, stopHomeAcceptor: unavailableNative, ensureHomeTunnel: unavailableNative,
      releaseHomeTunnel: unavailableNative, getTunnelStatus: unavailableNative,
      startMachineAcceptor: unavailableNative, stopMachineAcceptor: unavailableNative, getMachineAcceptorStatus: unavailableNative,
      startMachineHttpTunnel: unavailableNative, getMachineTunnelStatus: unavailableNative,
      createEndpoint: vi.fn(async (request: unknown) => { expect(request).not.toHaveProperty('keyPath'); return {
        endpointHandle: 'client', endpointId: 'a'.repeat(64), relayPolicy: 'automatic', relayMode: 'disabled', capProfile: 'machineBulk', relayUrls: [],
      } as const; }),
      getEndpointStatus: async () => ({ endpointHandle: 'client', endpointId: 'a'.repeat(64), active: true, relayUrls: [], directAddresses: [], capProfile: 'machineBulk', relayPolicy: 'automatic', relayMode: 'disabled' } as const),
      startMachineTunnel: async (request: Readonly<{ handshakeJson: string }>) => {
        const handshake = IrohMachineHandshakeV1Schema.parse(JSON.parse(request.handshakeJson));
        if (handshake.flow !== 'finite_transfer') throw new Error('Unexpected Machine tunnel flow');
        // The listener hands a file only to the requester that the tunnel's grant names.
        const admission = { homeId: `srv_${handshake.accountId.replace('-account', '')}`, accountId: handshake.accountId };
        const tunnel = await startAdmittedTransferTcpProxy(() => lifecycle.resolveFiniteTransferApplicationTarget(
          handshake.grant.payload.grantId, new AbortController().signal, admission));
        tunnels.push(tunnel);
        return { machineTunnelId: `tunnel-${sequence}`, endpointHandle: 'client', localPort: tunnel.localPort,
          connectionActive: true, remoteEndpointId: endpointId, observedPath: 'direct', startedAtMs: Date.now(), lastErrorCode: null } as const;
      },
      stopMachineTunnel: vi.fn(async () => {}), shutdownEndpoint: vi.fn(async () => {}),
    } satisfies Extract<ReturnType<typeof irohNative.loadIrohNodeNativeAtPath>, { available: true }>['native'];
    // Only the native SDK boundary is substituted; signed grant/proof checks,
    // finite runtime custody, HTTP encryption and both prepared records are real.
    const addonPath = vi.spyOn(irohNative, 'resolveIrohNodeAddonPath').mockReturnValue(import.meta.filename);
    const nativeBoundary = vi.spyOn(irohNative, 'loadIrohNodeNativeAtPath').mockReturnValue({ available: true, native, addonPath: import.meta.filename });
    copySocketBoundary.create.mockImplementation((url: string, options: Readonly<{ auth: Readonly<{ token: string }> }>) => {
      const id = home(url); expect(options.auth.token).toBe(token(id));
      const socket = new EventEmitter();
      socket.on(SOCKET_RPC_EVENTS.REGISTER, packet => queueMicrotask(() => socket.emit(SOCKET_RPC_EVENTS.REGISTERED, packet)));
      const connected = Object.assign(socket, { io: createSocketIoManagerStub(), connected: false,
        connect: () => { connected.connected = true; socket.emit('connect'); return connected; },
        disconnect: () => { connected.connected = false; return connected; }, close: () => connected,
        emitWithAck: async (_event: string, request: Readonly<{ method: string; params: unknown }>) => {
          const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, request.params, request.method);
          const admitted = TargetedActionRpcRequestV1Schema.parse(decoded.params);
          const actionId = id === 'source' ? 'daemon.filesystem.download' : 'daemon.filesystem.copy';
          expect(admitted.target).toEqual({ kind: 'machine', machineId: `${id}-machine` });
          expect(request.method).toBe(`${id}-machine:${getActionSpec(actionId).bindings?.rpcMethod}`); methods.push(actionId);
          if (!approval && !prepare) await replaceCredentials();
          const result = await runner.observe({ actionId, scope: { accountId: account(id), machineId: `${id}-machine` },
            execute: context => effect({ actionId, input: admitted.input, context: { ...context, runtimeAccountId: account(id), serverId: id,
              externalActionTarget: { kind: 'machine', machineId: `${id}-machine` } } }).then(projectPreparedFilesystemActionResult) });
          return { ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, result.ok ? result.result : result, decoded.callId) };
        } });
      return connected;
    });
    const controller = new AbortController();
    const coordinator = getSharedBlockingApprovalCoordinator();
    const containingOperationId = 'public-copy-containing-operation';
    const containingScope = { accountId: 'destination-account', machineId: 'destination-machine' };
    const containingOperation = createActionOperationRunner({ store: createActionOperationStore(), generateOperationId: () => containingOperationId,
      resolveAction: id => { const spec = getActionSpec(ActionIdSchema.parse(id));
        return { actionId: spec.id, title: spec.title, operation: spec.operation }; } });
    let pending: Promise<unknown> | undefined;
    let settled: unknown;
    let artifactId: string | undefined;
    try {
      const bytes = Buffer.from([0, 255, 128, 10]); await writeFile(join(directory, 'source.bin'), bytes);
      const executorParams = { credentials: destinationCredentials,
        readCredentials: () => persistence.readStoredCredentialsForServerId('destination'), serverId: 'destination', serverApiUrl: 'https://destination.example.test',
        serverIdentityId: 'srv_destination', machineId: 'destination-machine', pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({ actionsSettingsV1: {
          v: 1, actions: approval ? { 'daemon.filesystem.copy': { approvalRequiredSurfaces: [surface] } } : {},
          ...(approval ? {} : { approvalWaivedSurfaces: { 'daemon.filesystem.copy': [surface] } }),
        } }) }) } satisfies Parameters<typeof createCliActionExecutorFromCredentials>[0];
      const executor = createCliActionExecutorFromCredentials(executorParams);
      const input = { kind: 'prepared_transfer', source: { kind: 'file', serverId: portableHomeIds ? 'srv_source' : 'source', machineId: 'source-machine', rootPath: directory, path: 'source.bin',
        sourceId: 'actual-file', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') },
        destination: { serverId: portableHomeIds ? 'srv_destination' : 'destination', machineId: 'destination-machine', rootPath: directory, path: 'copied.bin' }, overwrite: false, recursive: false };
      const context = { surface, authority: 'account_automation' as const, serverId: portableHomeIds ? 'srv_destination' : 'destination',
        actionRequestId: 'public-binary-copy', signal: controller.signal,
        externalActionTarget: { kind: 'machine' as const, machineId: 'destination-machine' } };
      const wrongHome = await executor.execute('daemon.filesystem.copy', { ...input,
        destination: { ...input.destination, serverId: 'srv_foreign' } }, context);
      expect(wrongHome, JSON.stringify(wrongHome))
        .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(await executor.execute('daemon.filesystem.copy', input, { ...context, serverId: 'srv_foreign' }))
        .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      credentialReads.mockClear();
      if (prepare) {
        const prepared = await executor.prepare('daemon.filesystem.copy', input, context);
        expect(prepared.kind).toBe('ready');
        if (prepared.kind !== 'ready') throw new Error('Copy admission did not produce a concrete invocation');
        await replaceCredentials();
        pending = prepared.invocation.run();
      } else {
        pending = (approval ? containingOperation.observe({ actionId: 'daemon.filesystem.copy', input, scope: containingScope, response: 'terminal',
          execute: operationContext => {
            if (!operationContext.operationAcceptance) throw new Error('Containing copy operation was not admitted');
            const mounted = createCliActionExecutorFromCredentials({ ...executorParams,
              hostActionApprovalLifetime: { operationId: operationContext.operationAcceptance.operationId, signal: operationContext.signal } });
            return mounted.execute('daemon.filesystem.copy', input, { ...context, signal: operationContext.signal,
              operationAcceptance: operationContext.operationAcceptance, actionCaller: { kind: 'host' } });
          } }) : executor.execute('daemon.filesystem.copy', input, context))
          .then(result => { settled = result; return result; });
      }
      if (approval) {
        await vi.waitFor(() => {
          expect(artifact, JSON.stringify(settled)).toBeDefined(); artifactId = String(artifact?.id);
          expect(coordinator.getLiveWaiterCount(artifactId), JSON.stringify(settled)).toBe(1);
        });
        expect(methods).toEqual([]); expect(native.createEndpoint).not.toHaveBeenCalled();
        if (!artifact || !artifactId) throw new Error('Actual blocking copy Artifact is unavailable');
        const content = decodePlainArtifactStoredContent(String(artifact.body));
        if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string') throw new Error('Approval body is unavailable');
        StoredApprovalRequestSchema.parse(JSON.parse(content.body));
        await replaceCredentials();
        // The person uses the real decision Action so it settles automatic
        // consent before releasing the original invocation's retained custody.
        const decider = createCliActionExecutorFromCredentials({ ...executorParams, readCredentials: async () => destinationCredentials });
        const decision = await decider.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
          surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        });
        expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
      }
      const result = await pending;
      // Unchanged sign-in files are kept in memory, and after their replacement this copy doesn't read them again.
      expect(readHomes(), JSON.stringify(result)).toEqual([]);
      if (approval) {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'approval_result_held' });
        const content = decodePlainArtifactStoredContent(String(artifact?.body));
        if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string') {
          throw new Error('Executed approval body is unavailable');
        }
        expect(StoredApprovalRequestSchema.parse(JSON.parse(content.body)))
          .toMatchObject({ status: 'executed', execution: { ok: true } });
      } else {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true, status: 'completed' } });
      }
      expect(await readFile(join(directory, 'copied.bin'))).toEqual(bytes);
      expect(credentialsReplaced).toBe(true);
      expect(methods).toEqual(['daemon.filesystem.download', 'daemon.filesystem.copy']);
      expect(native.shutdownEndpoint).toHaveBeenCalledTimes(2);
    } finally {
      controller.abort(); containingOperation.cancel(containingScope, containingOperationId);
      if (artifactId) coordinator.cancelApproval(artifactId); await pending?.catch(() => undefined);
      copySocketBoundary.create.mockReset(); credentialReads.mockRestore(); eligibility.mockRestore(); reads.mockRestore(); writes.mockRestore(); network.mockRestore(); nativeBoundary.mockRestore(); addonPath.mockRestore();
      await Promise.all(tunnels.map(tunnel => tunnel.close()));
      await lifecycle.stop(); await rm(directory, { recursive: true, force: true });
    }
  });
  it('fails closed on a predecessor method table without falling back to the unrooted alias', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-filesystem-predecessor-'));
    const manager = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain' });
    // The observed predecessor only has renamePath and does not consume rootPath.
    manager.registerHandler('renamePath', async ({ from, to }: { from: string; to: string }) => {
      await rename(join(rootPath, from), join(rootPath, to));
      return { success: true };
    });
    try {
      const bytes = Buffer.from([0, 255, 128]);
      await writeFile(join(rootPath, 'source.bin'), bytes);
      const executor = createReviewedFilesystemExecutor({ token: 'admitted-daemon', sessionId: '', mode: 'plain', ctx: null,
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: (method, request, options) => manager.invokeLocal(method, request, options) },
      });
      expect(await executor.execute(ActionIdSchema.parse('daemon.filesystem.rename'), {
        rootPath, from: 'source.bin', to: 'moved.bin', overwrite: false,
      }, {
        surface: 'rpc', authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'machine' },
      })).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
      expect(await readFile(join(rootPath, 'source.bin'))).toEqual(bytes);
      await expect(stat(join(rootPath, 'moved.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it('reaches the registered daemon filesystem owner without redispatching the full executor', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-filesystem-deps-'));
    const { installationId } = await readOrCreateInstallationIdentity();
    const manager = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain',
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'machine', resolveCustodianAccountId: async () => 'daemon-owner',
        resolveInstallationId: () => installationId,
        resolveHomeServerIdentityId: () => serverProfiles.resolveServerProfileHomeIdentityId(configuration.activeServerId),
        verifyMachineAdmission: async () => true,
      }) });
    const machineOwner = createReviewedFilesystemExecutor({ token: 'admitted-daemon', sessionId: '', mode: 'plain', ctx: null }, {
      filesystemActionExecute: request => {
        const actionId = FILESYSTEM_MUTATION_ACTION_IDS.find(id => id === request.actionId);
        if (!actionId) return Promise.resolve({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' });
        return executeFilesystemMutationAction({ actionId, input: request.input, workingDirectory: rootPath,
          accessPolicy: { kind: 'osUser' }, getAdditionalAllowedReadDirs: () => [], getAdditionalAllowedWriteDirs: () => [] });
      },
    });
    const registration = registerFileSystemHandlers(manager, rootPath, { mutationMachineId: 'machine', actionExecutor: {
      execute: (actionId, input, context) => machineOwner.execute(actionId, input, {
        ...context, serverId: 'home', externalActionTarget: { kind: 'machine', machineId: 'machine' },
      }),
    } });
    try {
      const bytes = Buffer.from([0, 128, 255, 10]);
      await writeFile(join(rootPath, 'source.bin'), bytes);
      const executor = createReviewedFilesystemExecutor({ token: 'admitted-daemon', sessionId: '', mode: 'plain', ctx: null,
        machineActionDirectTargetTransport: { machineId: 'machine', invoke: async (method, request, options) =>
          manager.invokeLocal(method, request, { ...options, rpcContext: {
            ...await verifiedFilesystemPersonContext(ActionIdSchema.parse(method), request, { machineId: 'machine', authority: 'account_automation' }),
            callerAuthority: 'account_automation',
          } }) },
      });
      expect(await executor.execute(ActionIdSchema.parse('daemon.filesystem.copy'), {
        rootPath, from: 'source.bin', to: 'copy.bin', overwrite: false, recursive: false,
      }, {
        surface: 'rpc', authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'machine' },
      })).toEqual({ ok: true, result: { success: true },
        automationNotices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }] });
      expect(await readFile(join(rootPath, 'copy.bin'))).toEqual(bytes);
      expect(await readFile(join(rootPath, 'source.bin'))).toEqual(bytes);
    } finally {
      await registration.dispose();
      await rm(rootPath, { recursive: true, force: true });
    }
  });

  it.each([
    { success: false, error: 'Destination already exists' },
    { success: false, error: 'Method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND },
  ] as const)('preserves the declared root and domain failure through the admitted machine transport: %j', async result => {
    const calls: Array<Readonly<{ method: string; request: unknown }>> = [];
    const executor = createReviewedFilesystemExecutor({ token: 'admitted-daemon', sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async (method, request) => {
        calls.push({ method, request });
        return result;
      } },
    });
    const input = { rootPath: '/selected/workspace', from: 'source.bin', to: 'target.bin', overwrite: false };
    expect(await executor.execute(ActionIdSchema.parse('daemon.filesystem.rename'), input, {
      surface: 'rpc', authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'machine' },
    })).toEqual({ ok: false, error: result.error, errorCode: 'errorCode' in result ? result.errorCode : 'action_failed', details: result,
      automationNotices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }] });
    expect(calls).toEqual([{ method: 'daemon.filesystem.rename', request: input }]);
  });

  it('keeps malformed Machine refusals at the strict filesystem output boundary', async () => {
    const executor = createReviewedFilesystemExecutor({ token: 'admitted-daemon', sessionId: '', mode: 'plain', ctx: null,
      // Only the Machine transport is replaced; admission, refusal classification
      // and the filesystem Action's strict output schema remain real.
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: async () => ({
        error: 'Method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND, unexpected: true,
      }) },
    });
    expect(await executor.execute('daemon.filesystem.readFile', { rootPath: '/selected/workspace', path: 'file' }, {
      surface: 'rpc', authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'machine' },
    })).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });

  it('refuses to reuse an admitted transport for another machine', async () => {
    let sent = false;
    const executor = createReviewedFilesystemExecutor({ token: 'admitted-daemon', sessionId: '', mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'admitted', invoke: async () => { sent = true; return { success: true }; } },
    });
    expect(await executor.execute(ActionIdSchema.parse('daemon.filesystem.createDirectory'), { rootPath: '/selected/workspace', path: 'new' }, {
      surface: 'rpc', authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'different' },
    })).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    expect(sent).toBe(false);
  });
});
