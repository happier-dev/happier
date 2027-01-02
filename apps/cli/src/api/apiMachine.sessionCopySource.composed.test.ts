import { createWorkflowRemoteSessionStartup } from '@/daemon/workflows/workflowRemoteSessionStartup';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from '@/daemon/workflows/coordinator';
import { createMachineSessionSpawnRpcHandler } from '@/session/actions/sessionLifecycleActions';
import { createSpawnedSession } from '@/session/services/createSpawnedSession';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { AdmitWorkflowSessionCopySource } from '@/daemon/workflows/workflowSessionProjectCopy';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { sealSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { WorkspaceSyncSourceExecutionV1Schema, WorkspaceSyncSourceRoutingV1Schema, WorkspaceSyncSourceWriterTargetRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { projectSessionStartCopyAdmissionInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createWorkspaceSyncTargetContent } from '@/api/rpc/workspaceSyncTargetContent';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { reloadConfiguration } from '@/configuration';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { prepareProjectOpenReceiptPersistence } from '@/daemon/actionOperations/projectOpenReceiptPersistence';
import * as installationStore from '@/daemon/identity/store';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import type { StoredCredentials } from '@/persistence';
import { registerProjectOpenRpcHandlers } from '@/rpc/handlers/projects/registerProjectOpenRpcHandlers';
import { adoptServerProfileHomeConnectionDescriptor, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { prepareEnrolledSessionProjectFiles } from '@/session/creation/prepareEnrolledSessionProjectFiles';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import type { WorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { installationKeyFingerprintsFixture, installationKeyPairFixture, installationKeysAnswerFixture, installationRecipientAnswerFixture,
  installationRecipientFixture, machineRowKeysFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

const { socketIo } = vi.hoisted(() => ({ socketIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: socketIo }));
// Two computers share this process: each reads the installation identity of the computer whose code is running.
const installed = vi.hoisted(() => ({ read: (): import('@happier-dev/protocol').MachineInstallationIdentityV1 | null => null }));
vi.mock('@/daemon/identity/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/identity/store')>(),
  readInstallationIdentityIfExistsSync: () => installed.read(),
}));

import { ApiMachineClient } from './apiMachine';

beforeEach(() => {
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
});

const homeId = 'srv_session_copy_home';
const serverUrl = 'https://session-copy-home.invalid';
const jwt = (accountId: string) => [{ alg: 'HS256', typ: 'JWT' }, { sub: accountId }]
  .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).concat('fixture-signature').join('.');

type Mode = 'plain' | 'e2ee';

/** The guest's computer holds the files; the other computer belongs to somebody else and only asks for them. */
async function withTwoComputers(mode: Mode, run: (ctx: Awaited<ReturnType<typeof build>>) => Promise<void>, workflow = false) {
  await withTempDir('happier-session-copy-', async directory => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
    onTestFinished(() => { env.restore(); reloadConfiguration(); });
    env.patch({ HAPPIER_HOME_DIR: directory, HAPPIER_ACTIVE_SERVER_ID: homeId, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: serverUrl });
    reloadConfiguration();
    await setServerProfileEndpointsById({ id: homeId, serverUrl, webappUrl: serverUrl, use: true });
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: homeId, observation: 'exact', descriptor: { v: 1,
      homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    reloadConfiguration();
    await run(await build(mode, directory, workflow));
  });
}

async function build(mode: Mode, directory: string, workflow: boolean) {
  const computer = (machineId: string, installationId: string, seed: number) => {
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(seed));
    return { machineId, installationId, keys, identity: { version: 1 as const, installationId, createdAt: 1,
      publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') } };
  };
  const source = computer('guest-computer', '22222222-2222-4222-8222-222222222222', 32);
  const receiver = computer('shared-computer', '11111111-1111-4111-8111-111111111111', 31);
  const running = new AsyncLocalStorage<typeof source>();
  installed.read = () => (running.getStore() ?? receiver).identity;

  const guest: StoredCredentials = { token: jwt('guest'), encryption: mode === 'plain' ? null
    : { type: 'dataKey', machineKey: new Uint8Array(32).fill(42), publicKey: tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(42)).publicKey,
        contentRoot: new Uint8Array(32).fill(27) } };
  const owner = { token: jwt('owner') };
  const receiverAccountId = workflow ? 'guest' : 'owner';
  const receiverRole = workflow ? 'manage' as const : 'use' as const;
  const authority = workflow ? 'account_automation' as const : 'present_user' as const;
  const runId = 'installed-run';
  let admitWorkflowSource: AdmitWorkflowSessionCopySource = () => undefined;

  // The Home: which Account read which computer, and the receiving computer's published keys.
  const reads: Array<{ bearer: string; machineId: string }> = [];
  let receiverKeys = receiver.keys;
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const machineId = String(url).split('/').at(-1)!;
    const bearer = config?.headers?.Authorization === `Bearer ${guest.token}` ? 'guest' : 'owner';
    reads.push({ bearer, machineId });
    if (machineId !== receiver.machineId) return { status: 404, data: { error: 'Machine not found' } };
    return { status: 200, data: { machine: { id: machineId, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
      storageMode: mode, installationId: receiver.installationId, ...machineRowKeysFixture(receiverKeys),
      access: { custodian: { accountId: receiverAccountId, displayName: 'Owner' }, role: receiverRole, resourceMode: mode, accessState: 'ready' } } } };
  });
  const { installationMlDsa65PublicKey: _verifier, ...sourceRecipient } = installationKeysAnswerFixture(source.keys, source.installationId);
  const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
    if (!String(url).endsWith('/admission/verify')) throw new Error(`Unexpected request: ${String(url)}`);
    return { status: 200, data: { v: 1, ok: true, destinationRecipient: sourceRecipient, destinationInstallation: {
      machineId: source.machineId, installationId: source.installationId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(source.identity) } } };
  });
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } })));
  onTestFinished(() => { get.mockRestore(); post.mockRestore(); vi.unstubAllGlobals(); });

  // The guest's computer.
  const folder = join(directory, 'guest-project');
  const copied: string[] = [];
  const opened: string[] = [];
  let transfer: (signal?: AbortSignal) => Promise<void> = async () => {};
  const adapter: Pick<WorkspaceSyncHandoffAdapter, 'prepare' | 'finalize' | 'commit'> = {
    prepare: async request => {
      opened.push(request.sourceRootPath);
      copied.push(await readFile(request.sourceRootPath, 'utf8'));
      await transfer(request.signal);
      return {} as Awaited<ReturnType<WorkspaceSyncHandoffAdapter['prepare']>>;
    },
    finalize: async () => ({}) as Awaited<ReturnType<WorkspaceSyncHandoffAdapter['finalize']>>,
    commit: async () => ({}) as Awaited<ReturnType<WorkspaceSyncHandoffAdapter['commit']>>,
  };
  const startSourceDaemon = async () => {
    const operations = createHostActionOperationRuntime({ serverId: homeId, machineId: source.machineId, resolveAccountId: async () => 'guest',
      projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence({ directory: join(directory, 'receipts'),
        keyPath: join(directory, 'receipt-key'), accountId: 'guest', machineId: source.machineId }) });
    const manager = new RpcHandlerManager({ scopePrefix: source.machineId, localMachineId: source.machineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: source.machineId,
        resolveInstallationId: () => source.installationId, resolveCustodianAccountId: async () => 'guest',
        resolveHomeServerIdentityId: async () => homeId, verifyMachineAdmission: async () => true }),
      prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
        purpose: request.purpose ?? { kind: 'external_action' }, machineId: source.machineId, serverId: homeId, serverHttpBaseUrl: serverUrl,
        ownCredentials: guest, admitsWorkflowSessionCopySource: copy => admitWorkflowSource(copy),
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: source.machineId, serverIdentityId: homeId }),
        createExecutor: () => { throw new Error('A file source must not obtain an Account executor'); } }) });
    registerProjectOpenRpcHandlers(manager, { serverId: homeId, machineId: source.machineId,
      observeSessionCopySource: operations.observeSessionCopySource,
      runtime: { serverId: homeId, serverHttpBaseUrl: serverUrl, machineId: source.machineId, accountId: 'guest',
        readCredentials: async () => guest, workspaceSyncAdapter: adapter as WorkspaceSyncHandoffAdapter } });
    return manager;
  };
  let sourceDaemon = await running.run(source, startSourceDaemon);

  // The shared computer.
  const client = runWithServerHttpBaseUrl(serverUrl, () => new ApiMachineClient(workflow ? guest.token : owner.token, { id: receiver.machineId,
    encryptionKey: new Uint8Array(32).fill(77), encryptionVariant: 'dataKey', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
  }, undefined, { resolveCurrentServerIdentityId: () => homeId }));
  const packets: unknown[] = [];
  let dropSourceAnswer = false;
  let onTheWay: (packet: Record<string, unknown>) => Record<string, unknown> = packet => packet;
  Reflect.set(client, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, raw) => {
    packets.push(raw);
    const packet = onTheWay(raw as Record<string, unknown>);
    const execution = WorkspaceSyncSourceExecutionV1Schema.parse({ method: packet.method, requestId: packet.requestId, params: packet.params,
      externalActionExecution: packet.externalActionExecution });
    const routing = WorkspaceSyncSourceRoutingV1Schema.parse(packet.workspaceSyncSourceRouting);
    // What the Home adds on its way to the guest's computer.
    const result = await running.run(source, () => sourceDaemon.handleRequest({ method: execution.method, params: execution.params,
      requestId: execution.requestId, callerAuthority: routing.sourceContext!.callerAuthority, machineAdmission: routing.sourceContext!.machineAdmission,
      callerInputAuthorization: execution.externalActionExecution.authorization, workspaceSyncSourceRouting: routing,
      workspaceSyncSourceExecution: execution }));
    if (dropSourceAnswer) {
      dropSourceAnswer = false;
      throw new Error('Socket closed before the copy acknowledgement reached the receiver');
    }
    return { ok: true, result };
  } }));
  const rpc: unknown = Reflect.get(client, 'rpcHandlerManager');
  if (!(rpc instanceof RpcHandlerManager)) throw new Error('Expected the shared computer to answer calls');

  const start = (invocationId: string, path = folder, full = false) => {
    const requestId = workflow ? readWorkflowStepSessionCreationKey(runId, invocationId) : invocationId;
    const target = { serverId: homeId, machineId: receiver.machineId };
    const input = projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse({ creationKey: requestId, executionTarget: target,
      directory: { kind: 'managed' }, permissionMode: 'default', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      sessionPlacement: { kind: 'machine', target, projectFiles: { kind: 'copy_once' },
        projectFilesSource: { target: { serverId: homeId, machineId: source.machineId }, directory: path } } }));
    const scope = readSessionStartCopySourceV1(input, requestId);
    if (!scope) throw new Error('Expected the chosen folder');
    const actionTarget = { kind: 'machine' as const, machineId: receiver.machineId };
    const crypto = resolveCliAccountScopedCryptoMaterial(guest);
    const envelope = crypto ? sealExternalActionRequestV2({ sessionStartCopy: true, input, randomBytes: tweetnacl.randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: projectExternalActionAccountMaterialV2(crypto),
      projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: { serverIdentityId: homeId, accountId: 'guest',
        authentication: { kind: 'account', tokenEpoch: 1 }, actionId: 'session.spawn_new', requestId, target: actionTarget } })
      : ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId, target: actionTarget, input,
        workspaceSyncAdmission: projectSessionStartCopyAdmissionInputV1('session.spawn_new', input, requestId) });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `home-signed-${requestId}`, binding: {
      serverIdentityId: homeId, accountId: 'guest', custodianAccountId: receiverAccountId, authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: mode, machineId: receiver.machineId, installationId: receiver.installationId, actionId: 'session.spawn_new', requestId,
      target: actionTarget, ...(full || workflow ? {} : { restrictedTarget: true }), admittedMachineRole: receiverRole,
      ...(workflow ? { workflowActionOrigin: { runId, requestId, sessionStartLeaf: { invocationId } },
        workflowSessionStartAdmission: { publisherMachineId: source.machineId, requesterOwnsPublisher: true } } : {}),
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
      workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(requestId), sourceWorkspaceRefId: scope.source.workspaceId,
        source: { machineId: source.machineId, installationId: source.installationId, actorAccountId: 'guest', custodianAccountId: 'guest',
          role: 'manage', encryptionMode: mode } } } });
    const pinned = (at: typeof source) => ({ ...installationRecipientFixture(at.keys, at.installationId),
      executorKeyPin: { machineId: at.machineId, ...installationKeyFingerprintsFixture(at.keys.publicKey) } });
    const sealed = { ...authorization, sessionProjectFilesSource: sealSessionStartCopySourceV1({ authorization, scope,
      receivingInstallation: { machineId: receiver.machineId, ...installationRecipientAnswerFixture(receiver.keys, receiver.installationId) },
      receiver: pinned(receiver), source: { machineId: source.machineId, installationId: source.installationId, ...pinned(source) },
      ...(mode === 'e2ee' ? { accountProofKeys: resolveAccountProofKeys(guest) } : {}), randomBytes: tweetnacl.randomBytes }) };
    return { scope, envelope, authorization: sealed };
  };

  /** The shared computer's Session start, from its file step to the answer it gets. */
  const bringFiles = async (started: ReturnType<typeof start>, options: { targetPath?: string; folder?: string; signal?: AbortSignal;
    exclusionCandidates?: readonly string[] } = {}) => {
    const signal = options.signal ?? new AbortController().signal;
    const scope = options.folder ? { ...started.scope, source: { ...started.scope.source, rootPath: options.folder } } : started.scope;
    const machineAdmission = { machineId: receiver.machineId, installationId: receiver.installationId, actorAccountId: 'guest',
      custodianAccountId: receiverAccountId, encryptionMode: mode, role: receiverRole };
    // The checkout owner has its own tests. Here it only prepares the folder and asks the source.
    rpc.registerHandler(RPC_METHODS.PROJECTS_OPEN, async (raw, context) => {
      const asked = OpenProjectInputV1Schema.parse(raw);
      const request = options.exclusionCandidates && asked.materialization.kind === 'sync' && asked.materialization.workspaceAction.kind === 'copy_once'
        ? { ...asked, materialization: { ...asked.materialization,
            workspaceAction: { ...asked.materialization.workspaceAction, exclusionCandidates: options.exclusionCandidates } } } : asked;
      const targetPath = request.materialization.kind === 'sync' ? request.materialization.targetPath : '';
      const { workspaceId, ...workspace } = scope.source;
      const result = await client.callWorkspaceSyncProjectSource({ machineId: source.machineId, operationId: started.authorization.binding.requestId,
        sourceWorkspace: { ...workspace, id: workspaceId, createdAtMs: 1 }, request, context: context!,
        copyTarget: { id: 'copy-target', serverId: homeId, machineId: receiver.machineId, rootPath: targetPath, createdAtMs: 1 } });
      return result.kind === 'materialized' ? { kind: 'opened', directory: targetPath, setup: 'notRequired',
        workspace: { serverId: homeId, workspaceId: 'copy-target', machineId: receiver.machineId, rootPath: targetPath } } : result;
    });
    const verifyMachineAdmissionCurrent = async () => true;
    return await running.run(receiver, () => prepareEnrolledSessionProjectFiles({
      executionTarget: { serverId: homeId, machineId: receiver.machineId }, targetDirectory: options.targetPath ?? '/members/guest/project', signal,
      sessionCopy: { scope, open: request => client.callProjectOpen({ input: request, sessionCopy: scope,
        context: { surface: 'ui', authority, machineAdmission, verifyMachineAdmissionCurrent, signal,
          externalActionExecutionAuthorization: started.authorization, originalActionEnvelope: started.envelope },
        rpcContext: { machineAdmission, verifyMachineAdmissionCurrent, signal, callerAuthority: authority, callerInputAuthorization: started.authorization } }) },
    })).catch((error: unknown) => ({ ok: false as const, error }));
  };

  /** What the guest's computer sends back to prepare the folder, seen by the shared computer's own admission. */
  const prepared: unknown[] = [];
  rpc.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE, async (_raw, context) => {
    prepared.push(context?.projectOpenCopyTarget?.rootPath);
    return { admitted: true };
  });
  const askTarget = async (started: ReturnType<typeof start>, change: { operationId?: string; targetMachineId?: string } = {}) => {
    const packet = packets.at(-1) as Record<string, unknown>;
    const requestId = started.authorization.binding.requestId;
    const source = WorkspaceSyncSourceRoutingV1Schema.parse({ ...packet.workspaceSyncSourceRouting as object, operationId: requestId,
      originalActionEnvelope: started.envelope });
    const operationId = change.operationId ?? requestId;
    const workspaceSyncSourceWriterTargetRouting = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1, source,
      sourceWriter: { machineId: source.sourceMachineId, installationId: '22222222-2222-4222-8222-222222222222' },
      target: { v: 1, phase: 'prepare', operationId, accountServerId: homeId,
        targetMachineId: change.targetMachineId ?? receiver.machineId, targetRootPath: '/members/guest/project' } });
    const method = `${receiver.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`;
    const content = createWorkspaceSyncTargetContent({ destination: receiver, method, routing: workspaceSyncSourceWriterTargetRouting,
      recipient: installationRecipientFixture(receiver.keys, receiver.installationId) });
    const callId = 'a'.repeat(32);
    const result = await running.run(receiver, async () => rpc.handleRequest({
      method,
      params: await socketRpcCodec.encodeParams(content, { v: 1, bootstrapOperationId: operationId, targetWorkspaceRefId: 'copy-target', endpointRole: 'beta',
        policyDigest: started.scope.contentPolicy.policyDigest, createIfMissing: true, seedRequestKey: 'a'.repeat(64),
        targetBootstrap: 'materialize_from_source_workspace', owner: { kind: 'copy_once', operation: { v: 1, operationId,
          controllerMachineId: source.sourceMachineId, alphaWorkspaceRefId: started.scope.source.workspaceId, betaWorkspaceRefId: 'copy-target',
          contentPolicy: started.scope.contentPolicy } } }, { method, callId }),
      callerAuthority: 'present_user', callerInputAuthorization: started.authorization,
      machineAdmission: { machineId: receiver.machineId, installationId: receiver.installationId, actorAccountId: 'guest', custodianAccountId: 'owner',
        encryptionMode: mode, role: 'use' },
      workspaceSyncSourceExecution: WorkspaceSyncSourceExecutionV1Schema.parse({ method: packet.method, requestId: packet.requestId,
        params: packet.params, externalActionExecution: { ...packet.externalActionExecution as object, authorization: started.authorization } }),
      workspaceSyncSourceWriterTargetRouting }));
    return await socketRpcCodec.decodeResult(content, { ok: true, result }, callId)
      .catch((error: unknown) => ({ errorCode: readRpcErrorCode(error) ?? String(error) }));
  };
  await writeFile(folder, 'first version');
  return { folder, start, bringFiles, askTarget, prepared, reads, copied, opened, packets, guest,
    loseNextSourceAnswer: () => { dropSourceAnswer = true; },
    onTheWay: (change: typeof onTheWay) => { onTheWay = change; },
    onTransfer: (wait: typeof transfer) => { transfer = wait; },
    setWorkflowSource: (admit: AdmitWorkflowSessionCopySource) => { admitWorkflowSource = admit; },
    guestsRunAsTheirOwnUser: (enabled: boolean) => { Reflect.set(Reflect.get(client, 'machine') as object, 'metadata',
      { agentIsolation: { enabled, memberProvisioning: 'linuxUsersV1' } }); },
    replaceReceiverInstallation: () => { receiverKeys = installationKeyPairFixture(new Uint8Array(32).fill(61)); },
    restartSource: async () => { sourceDaemon = await running.run(source, startSourceDaemon); } };
}

it.each(['plain', 'e2ee'] as const)('brings a guest\'s folder to a shared computer once, read with the guest\'s own sign-in (%s)', async mode => {
  await withTwoComputers(mode, async ctx => {
    const started = ctx.start('first-start');
    const first = await ctx.bringFiles(started);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, directory: '/members/guest/project' });
    expect(ctx.copied).toEqual(['first version']);
    expect(ctx.opened).toEqual([ctx.folder]);
    // The shared computer's owner never asks for the guest's computer.
    expect(ctx.reads).toEqual([{ bearer: 'guest', machineId: 'shared-computer' }]);
    expect(JSON.stringify(ctx.packets)).not.toContain('requesterAccountContext');

    await writeFile(ctx.folder, 'second version');
    expect(await ctx.bringFiles(started)).toMatchObject({ ok: true });
    await ctx.restartSource();
    expect(await ctx.bringFiles(started)).toMatchObject({ ok: true });
    expect((await ctx.bringFiles(started, { targetPath: '/members/guest/another' })).ok).toBe(false);
    expect(ctx.copied).toEqual(['first version']);
  });
});

it.each(['plain', 'e2ee'] as const)('refuses what the guest did not seal before opening a folder (%s)', async mode => {
  await withTwoComputers(mode, async ctx => {
    const secret = `${ctx.folder}-private`;
    await writeFile(secret, 'never asked for');
    const started = ctx.start('sealed-start');
    expect((await ctx.bringFiles(started, { folder: secret })).ok).toBe(false);

    const other = ctx.start('other-start', secret);
    ctx.onTheWay(packet => {
      const execution = packet.externalActionExecution as { authorization: object };
      return { ...packet, externalActionExecution: { ...execution, authorization: { ...execution.authorization,
        sessionProjectFilesSource: other.authorization.sessionProjectFilesSource } } };
    });
    expect((await ctx.bringFiles(started)).ok).toBe(false);
    ctx.onTheWay(packet => packet);

    // The same packet may not ask which names the folder's Git rules leave out.
    expect((await ctx.bringFiles(started, { exclusionCandidates: ['private-notes.txt'] })).ok).toBe(false);

    ctx.replaceReceiverInstallation();
    expect((await ctx.bringFiles(started)).ok).toBe(false);
    expect(ctx.opened).toEqual([]);
  });
});

it('does not read again after the shared computer broke the transfer off', async () => {
  await withTwoComputers('plain', async ctx => {
    const started = ctx.start('broken-start');
    ctx.onTransfer(async () => { throw Object.assign(new Error('The other computer closed the transfer'), { code: 'peer_unavailable' }); });
    expect((await ctx.bringFiles(started)).ok).toBe(false);
    ctx.onTransfer(async () => {});
    await writeFile(ctx.folder, 'second version');
    expect((await ctx.bringFiles(started)).ok).toBe(false);
    await ctx.restartSource();
    expect((await ctx.bringFiles(started)).ok).toBe(false);
    expect(ctx.copied).toEqual(['first version']);
  });
});

it('lets the guest\'s computer prepare a folder on a Full computer only for the start that is running', async () => {
  await withTwoComputers('plain', async ctx => {
    const started = ctx.start('full-start', ctx.folder, true);
    const other = ctx.start('full-other', ctx.folder, true);
    ctx.guestsRunAsTheirOwnUser(false);
    const answers: unknown[] = [];
    let ownUser: unknown;
    ctx.onTransfer(async () => {
      answers.push(await ctx.askTarget(started), await ctx.askTarget(other), await ctx.askTarget(started, { operationId: 'another-request' }),
        await ctx.askTarget(started, { targetMachineId: 'another-computer' }));
      // Where guests run as their own user, the computer's own user writes nothing for them.
      ctx.guestsRunAsTheirOwnUser(true);
      ownUser = await ctx.askTarget(started);
      ctx.guestsRunAsTheirOwnUser(false);
    });
    const first = await ctx.bringFiles(started);
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true });
    const refused = expect.objectContaining({ errorCode: expect.any(String) });
    expect(answers, JSON.stringify(answers)).toEqual([{ admitted: true }, refused, refused, refused]);
    expect(ownUser).toMatchObject({ errorCode: 'agent_isolation_unavailable' });
    // The start has its files. The same signed start opens no second copy.
    expect(await ctx.askTarget(started)).toEqual(refused);
    expect(ctx.prepared).toEqual(['/members/guest/project']);
  });
});

it('never lets a Restricted start use the shared computer\'s own user', async () => {
  await withTwoComputers('plain', async ctx => {
    const started = ctx.start('restricted-start');
    let answer: unknown;
    ctx.onTransfer(async () => { answer = await ctx.askTarget(started); });
    await ctx.bringFiles(started);
    expect(answer).toMatchObject({ errorCode: 'agent_isolation_unavailable' });
    expect(ctx.prepared).toEqual([]);
  });
});

it.each(['plain', 'e2ee'] as const)('copies an active Workflow folder to the same person once and uses a new folder for Try again (%s)', async mode => {
  await withTwoComputers(mode, async ctx => {
    const started = ctx.start('first-workflow-step');
    const retried = ctx.start('retried-workflow-step');
    const targetPath = '/members/guest/workflow';
    const retryPath = '/members/guest/workflow-retried';
    const admit = vi.fn<AdmitWorkflowSessionCopySource>(() => undefined);
    ctx.setWorkflowSource(admit);
    expect((await ctx.bringFiles(started, { targetPath })).ok).toBe(false);
    expect(ctx.opened).toEqual([]);
    expect(admit).toHaveBeenCalledWith({ accountId: 'guest', runId: 'installed-run', invocationId: 'first-workflow-step',
      requestId: started.authorization.binding.requestId, scope: started.scope });
    admit.mockImplementation(copy => copy.scope.source.rootPath === ctx.folder
      && (copy.requestId === started.authorization.binding.requestId || copy.requestId === retried.authorization.binding.requestId) ? {} : undefined);

    ctx.loseNextSourceAnswer();
    expect((await ctx.bringFiles(started, { targetPath })).ok).toBe(false);
    expect(ctx.copied).toEqual(['first version']);
    await writeFile(ctx.folder, 'second version');
    expect(await ctx.bringFiles(started, { targetPath })).toMatchObject({ ok: true, directory: targetPath });
    expect((await ctx.bringFiles(started, { targetPath: retryPath })).ok).toBe(false);
    expect(await ctx.bringFiles(retried, { targetPath: retryPath })).toMatchObject({ ok: true, directory: retryPath });
    expect(ctx.copied).toEqual(['first version', 'second version']);
  }, true);
});

it('stops the source transfer with its Workflow claim and does not proceed to Session startup', async () => {
  await withTwoComputers('plain', async ctx => {
    const started = ctx.start('stopped-workflow-step');
    const claim = new AbortController();
    ctx.setWorkflowSource(() => ({ signal: claim.signal }));
    const entered = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    ctx.onTransfer(async signal => {
      entered.resolve();
      if (!signal) throw new Error('Expected the source copy lifetime');
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          interrupted.resolve();
          reject(signal.reason);
        }, { once: true });
      });
    });
    const spawn = vi.fn();
    const startup = ctx.bringFiles(started).then(result => {
      if (result.ok) spawn();
      return result;
    });
    await entered.promise;
    claim.abort(new Error('Workflow stopped'));
    await interrupted.promise;
    expect((await startup).ok).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  }, true);
});

it('cancels the retained receiver start when the person stops after the last Project byte', async () => {
  await withTwoComputers('plain', async ctx => {
    const started = ctx.start('stop-after-copy');
    const target = started.scope.target;
    const creationKey = SessionCreationKeyV1Schema.parse(started.authorization.binding.requestId);
    const claim = new AbortController();
    ctx.setWorkflowSource(() => ({ signal: claim.signal }));
    const copied = Promise.withResolvers<void>();
    const placeFolder = Promise.withResolvers<void>();
    const spawn = vi.fn(async () => ({ type: 'error' as const, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'runner boundary reached' }));
    const handleSpawn = createMachineSessionSpawnRpcHandler({ handlers: { spawnSession: spawn } });
    const receiver = createHostActionOperationRuntime({
      machineId: target.machineId, serverId: target.serverId, resolveAccountId: async () => 'guest',
      supportsCoreCancellation: () => true,
      generateOperationId: () => 'retained-copy-start',
    });
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
    const input = { executionTarget: target, directory: { kind: 'managed' as const }, creationKey, agentTarget };
    const context = { surface: 'rpc' as const, authority: 'account_automation' as const,
      actionRequestId: creationKey, executionRunWorkflowRunId: 'installed-run' };
    const deps: Parameters<typeof createWorkflowRemoteSessionStartup>[0] & {
      cancel: (address: { operationId: string }) => Promise<unknown>;
    } = {
      accountId: 'guest',
      dispatch: async () => await receiver.observeExecution({
        actionId: 'session.spawn_new', input, response: 'admission', actionRequestId: creationKey, actionContext: context,
        execute: async operation => {
          await createSpawnedSession({
            credentials: ctx.guest, machineId: target.machineId, accountEncryptionCurrentness: null,
            directory: '/members/guest/project', accountSettings: {},
            agentTarget,
            authorizeRequest: () => ({}), signal: operation.signal,
            prepareSessionIsolation: async () => {
              const result = await ctx.bringFiles(started, { signal: operation.signal });
              if (!result.ok) throw new Error('Receiver did not finish its Project copy');
              copied.resolve();
              await placeFolder.promise;
              return undefined;
            },
            directTransport: {
              spawn: (request, options) => handleSpawn(request, options),
              resolveSpawnSessionByNonce: async () => ({ status: 'unsupported' }),
            },
          });
          return { ok: false, errorCode: 'test_unexpected_start', error: 'Test expected Stop' };
        },
      }),
      observe: async ({ operationId }, mode, signal) => await receiver.handlers.getV2({
        operationId, ...(mode !== 'get' ? { waitForTerminal: true } : {}),
      }, { signal }),
      cancel: async ({ operationId }) => await receiver.handlers.cancel({ operationId }),
      discover: async () => null,
    };
    const start = createWorkflowRemoteSessionStartup(deps);
    const observed = start({ invocationId: 'stop-after-copy', input, context: { ...context, signal: claim.signal } });
    const stopObserved = observed.catch(error => error);
    try {
      await Promise.race([copied.promise, observed]);
      expect(ctx.copied).toEqual(['first version']);
      claim.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      await stopObserved;
    } finally {
      placeFolder.resolve();
    }
    await expect(receiver.handlers.getV2({ operationId: 'retained-copy-start', waitForTerminal: true }))
      .resolves.toMatchObject({ kind: 'found', operation: { state: 'cancelled' } });
    expect(spawn).not.toHaveBeenCalled();
  }, true);
});
