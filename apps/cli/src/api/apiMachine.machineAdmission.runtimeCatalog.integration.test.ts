import { signExternalActionMachineRpcRequestV1, verifyExternalActionMachineRequestV1, verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import type { StoredCredentials } from '@/persistence';
import { installationKeysAnswerFixture, installationRecipientFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import axios, { AxiosHeaders, type AxiosRequestConfig } from 'axios';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachineInstallationProofPayloadV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/actions/externalActionApi';
import { SOCKET_RPC_EVENTS, WorkspaceSyncSourceRoutingV1Schema, WorkspaceSyncSourceWriterTargetRoutingV1Schema, WorkspaceSyncTargetRoutingV1Schema, type WorkspaceSyncTargetRoutingV1 } from '@happier-dev/protocol/socketRpc';
import { HandoffTargetReplacementPreflightV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createWorkspaceSyncTargetContent } from '@/api/rpc/workspaceSyncTargetContent';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { adoptServerProfileHomeConnectionDescriptor, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { composeBindChildSourcePhaseTestRuntime, composeInstalledBindTargetTransport } from '@/daemon/startup/createProductionDaemonWorkspaceSyncRuntime.testkit';
import { createTrackedSessionHandoffCoordinator } from '@/daemon/actionOperations/createTrackedSessionHandoffCoordinator';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { registerMachineSessionHandoffRpcHandlers } from '@/api/machine/sessionHandoff/handlers';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createPlainSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionHandoffStartRequestSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clearCredentials, writeCredentialsDataKey } from '@/persistence';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { ProjectAccountRowV1Schema, ProjectAccountRowMutationRequestV1Schema, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

const { socketIo } = vi.hoisted(() => ({ socketIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: socketIo }));

import {
  SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
  SessionInputAdmissionResultV1Schema,
  SessionPendingEnqueueByMachineRequestV1Schema,
  type SessionInputAdmissionResultV1,
  type SessionPendingEnqueueByMachineRequestV1,
  SessionPendingExecutionRunEnqueueByMachineRequestV2Schema,
  SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2,
  API_TOKEN_FULL_GRANT_V1,
  ExternalActionMachineRpcExecutionV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  computeWorkspaceSyncPolicyDigest,
} from '@happier-dev/protocol';
import { MachineMetadataSchema, type Machine } from '@/api/types';

import { ApiMachineClient } from './apiMachine';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const identityStore = vi.hoisted(() => ({ identity: null as import('@happier-dev/protocol').MachineInstallationIdentityV1 | null }));
const workspaceTransportHomeId = 'srv_api_workspace_transport_home';

function installWorkspaceHomeFeaturesBoundary(homeId: string): void {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
    capabilities: { serverIdentity: { serverIdentityId: homeId } } })));
}
// Installation key material is the OS boundary, not an alternate signer implementation.
vi.mock('@/daemon/identity/store', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/identity/store')>(),
  readInstallationIdentityIfExistsSync: () => identityStore.identity,
}));

function readHttpHeaders(headers: AxiosRequestConfig['headers']): AxiosHeaders {
  return AxiosHeaders.from(Object.fromEntries(Object.entries(headers ?? {}).filter(([, value]) => value !== undefined)));
}

function createMachine(encryptionMode: 'plain' | 'e2ee' = 'e2ee'): Machine {
  return {
    id: 'machine-1',
    ...(encryptionMode === 'plain' ? { encryptionMode } : {
      encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'legacy' as const,
    }),
    metadata: null,
    metadataVersion: 0,
    daemonState: null,
    daemonStateVersion: 0,
  };
}

async function enqueueMachineAdmissionWithCancellation(
  client: ApiMachineClient,
  request: SessionPendingEnqueueByMachineRequestV1,
  signal: AbortSignal,
): Promise<SessionInputAdmissionResultV1> {
  return SessionInputAdmissionResultV1Schema.parse(await client.enqueueSessionPendingByMachine(
    request,
    { signal },
  ));
}

describe('ApiMachineClient machine admission transport', () => {
  it('does not republish an unchanged daemon projection, but publishes its next semantic edge', async () => {
    const machine = { ...createMachine(), daemonState: { status: 'running' as const, pid: 7 }, daemonStateVersion: 4 };
    const client = new ApiMachineClient('token', machine);
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (_event, raw) => {
      const payload = raw as { daemonState: string; expectedVersion: number };
      return { result: 'success', version: payload.expectedVersion + 1, daemonState: payload.daemonState };
    } });
    Reflect.set(client, 'socket', socket);

    await expect(client.updateDaemonState(state => ({ pid: 7, status: state!.status }))).resolves.toBe('unchanged');
    expect(socket.emitWithAck).not.toHaveBeenCalled();
    expect(machine.daemonStateVersion).toBe(4);

    await expect(client.updateDaemonState(state => ({ ...state!, pid: 8 })))
      .resolves.toBe('published');
    expect(machine.daemonStateVersion).toBe(5);
    expect(machine.daemonState).toMatchObject({ pid: 8 });
  });

  it.each([1, 2] as const)('accepts a delayed V%s admission ACK within the caller budget without replay', async version => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const client = new ApiMachineClient('token', createMachine());
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (_event, raw) => {
      const payload = raw as { localId: string };
      return new Promise(resolve => setTimeout(() => resolve({ v: version,
        result: { status: 'accepted', localId: payload.localId } }), 11_000));
    } });
    Reflect.set(client, 'socket', socket);
    const request = { v: version, sessionId: 'session-1', targetMachineId: 'machine-1', localId: 'first-input',
      ...(version === 2 ? { recipient: { kind: 'execution_run' as const, runId: 'run-a' } } : {}),
      content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'First turn' }, meta: {} } },
      requestedAction: { v: 1 as const, kind: 'enqueue' as const } };
    const parsed = version === 2 ? SessionPendingExecutionRunEnqueueByMachineRequestV2Schema.parse(request)
      : SessionPendingEnqueueByMachineRequestV1Schema.parse(request);
    const result = client.enqueueSessionPendingByMachine(parsed, { timeoutMs: 60_000 });
    await vi.advanceTimersByTimeAsync(11_000);
    await expect(result).resolves.toEqual({ status: 'accepted', localId: 'first-input' });
    expect(socket.emitWithAck).toHaveBeenCalledOnce();
  });

  it('emits source settlement only for its current installed Machine lifetime without re-reading installation identity on disk', async () => {
    const installationStore = await import('@/daemon/identity/store');
    const installationReads = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync');
    const previousIdentity = identityStore.identity;
    const key = installationKeyPairFixture(new Uint8Array(32).fill(7));
    identityStore.identity = { version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
      publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url') };
    onTestFinished(() => { identityStore.identity = previousIdentity; installationReads.mockRestore(); });
    const client = new ApiMachineClient('daemon-token', createMachine());
    const socket = createApiSessionSocketStub({ connected: true });
    Reflect.set(client, 'socket', socket);
    installationReads.mockClear();
    const wakes = () => socket.emit.mock.calls.filter(([event]) => event === 'usage-sources-invalidated').map(([, payload]) => payload);
    client.emitUsageSourcesInvalidated();
    expect(wakes()).toEqual([{ type: 'usage-sources-invalidated', machineId: 'machine-1',
      installationId: '11111111-1111-4111-8111-111111111111' }]);
    client.emitExecutionRunSourceUpdated('detached-run');
    expect(socket.emit.mock.calls.filter(([event]) => event === 'execution-run-updated').map(([, payload]) => payload))
      .toEqual([{ machineId: 'machine-1', installationId: '11111111-1111-4111-8111-111111111111', runId: 'detached-run' }]);
    client.emitScmDiffSummaryResultUpdated({ resultId: 'proposal', revision: 10 });
    expect(socket.emit.mock.calls.filter(([event]) => event === 'scm-diff-summary-result-updated').map(([, payload]) => payload))
      .toEqual([{ machineId: 'machine-1', installationId: '11111111-1111-4111-8111-111111111111', resultId: 'proposal', revision: 10 }]);
    expect(installationReads, 'hot emits consume in-memory admitted installationId with 0 disk reads').toHaveBeenCalledTimes(0);
    socket.emit.mockClear();
    await client.shutdown();
    client.emitUsageSourcesInvalidated();
    expect(wakes()).toEqual([]);
    client.emitExecutionRunSourceUpdated('detached-run');
    expect(socket.emit.mock.calls.filter(([event]) => event === 'execution-run-updated')).toEqual([]);
    client.emitScmDiffSummaryResultUpdated({ resultId: 'proposal', revision: 11 });
    expect(socket.emit.mock.calls.filter(([event]) => event === 'scm-diff-summary-result-updated')).toEqual([]);
  });
  it.each(['matching V2 target', 'changed V2 target', 'ordinary matching V2 input', 'ordinary changed V2 input'] as const)(
    'checks the original encrypted Project target at actual chosen-child admission: %s', async variant => {
      installWorkspaceHomeFeaturesBoundary(workspaceTransportHomeId);
      onTestFinished(() => { vi.unstubAllGlobals(); });
      const [project, encryption, signing, sourcePacket, execution, accountCipher] = await Promise.all([
        import('@happier-dev/protocol/projects/openProjectV1'), import('@happier-dev/protocol/actions/externalActionEncryption'),
        import('@happier-dev/protocol/actions/externalActionExecutionAuthorization'), import('@happier-dev/protocol/socketRpc'),
        import('@/api/externalActionExecutionAuthorization'), import('@/api/encryption'),
      ]);
      const ordinary = variant.startsWith('ordinary');
      const installed = installationKeyPairFixture();
      const writer = installationKeyPairFixture();
      const machineKey = new Uint8Array(32).fill(37);
      const previousIdentity = identityStore.identity;
      identityStore.identity = { version: 1, installationId: 'project-target-installation', createdAt: 1,
        publicKey: Buffer.from(installed.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(installed.secretKey).toString('base64url') };
      onTestFinished(() => { identityStore.identity = previousIdentity; });
      const token = [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
        Buffer.from(JSON.stringify({ sub: 'target-owner', session: 'installed-daemon-terminal',
          provenance: AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' }) })).toString('base64url'), 'fixture-signature'].join('.');
      const machineId = 'project-target';
      // The owner's own keys on this computer confirm that the borrower may manage it, so may write outside the own folder.
      const contentRoot = new Uint8Array(32).fill(41);
      await writeCredentialsDataKey({ publicKey: deriveBoxPublicKeyFromSeed(contentRoot), machineKey: contentRoot, contentRoot, token });
      onTestFinished(() => clearCredentials());
      let metadata: Record<string, unknown> = { host: machineId, platform: 'linux', homeDir: '/home/owner', happyCliVersion: 'test', happyHomeDir: '/home/owner/.happier' };
      expect(await updateMachineOwnerShareStatementV1({ contentRoot, randomBytes: tweetnacl.randomBytes,
        identity: { homeId: workspaceTransportHomeId, accountId: 'target-owner', machineId, installationId: identityStore.identity.installationId },
        change: { principal: { kind: 'account', accountId: 'borrower' }, role: 'manage' },
        port: { read: async () => ({ status: 'ready', metadata, metadataVersion: 0 }),
          compareAndSwap: async next => { metadata = next.metadata; return { status: 'applied', metadata, metadataVersion: 1 }; } } })).toBe('applied');
      const originalPath = '/project/reviewed-target';
      const contentPolicy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const input = project.OpenProjectInputV1Schema.parse({ serverId: workspaceTransportHomeId, machineId,
        source: { kind: 'workspace', workspaceId: 'actor-source-ref', checkout: { serverId: workspaceTransportHomeId,
          machineId: 'source-child', workspaceId: 'actor-source-ref', rootPath: '/source/workspace' } },
        materialization: { kind: 'sync', targetPath: originalPath, workspaceAction: { kind: 'copy_once',
          contentPolicy: { ...contentPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(contentPolicy) } } } });
      const encryptionBinding = { serverIdentityId: workspaceTransportHomeId, accountId: 'borrower', credentialId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        actionId: 'projects.open', requestId: 'original-project-target-request', target: { kind: 'machine' as const, machineId } };
      const envelope = encryption.sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: encryptionBinding, input,
        material: { type: 'dataKey', machineKey }, randomBytes: tweetnacl.randomBytes });
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-project-target-root', binding: {
        accountId: 'borrower', principalId: 'borrower', credentialId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', grant: API_TOKEN_FULL_GRANT_V1,
        custodianAccountId: 'target-owner', serverIdentityId: workspaceTransportHomeId, machineId,
        installationId: identityStore.identity.installationId, actionId: 'projects.open', requestId: envelope.requestId,
        requestEnvelopeDigest: signing.computeExternalActionRequestEnvelopeDigestV1(envelope), target: encryptionBinding.target,
        // Home binds the Machine demand and the admitted source that this envelope names.
        machineRuntimeDemand: envelope.machineRuntimeDemand,
        workspaceSyncAdmission: { relationshipId: deriveWorkspaceSyncRelationshipId(envelope.requestId),
          sourceWorkspaceRefId: 'actor-source-ref', source: { actorAccountId: 'borrower', custodianAccountId: 'source-owner',
            machineId: 'source-child', installationId: 'source-installation', role: 'use', encryptionMode: 'e2ee' } } } });
      const constraints = { models: null, permissionModes: null };
      const source = WorkspaceSyncSourceRoutingV1Schema.parse({ v: 1, phase: 'prepare', operationId: 'project-materialization',
        accountServerId: workspaceTransportHomeId, sourceMachineId: 'source-child', sourceRootPath: '/source/workspace',
        originalActionEnvelope: envelope, sourceContext: { machineAdmission: { actorAccountId: 'borrower',
          custodianAccountId: 'source-owner', machineId: 'source-child', installationId: 'source-installation', role: 'use', encryptionMode: 'e2ee' },
          callerAuthority: 'account_automation', callerInputConstraints: constraints, workspaceWrites: 'allow' } });
      const sourceMethod = `source-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
      const installedSourceContent = createWorkspaceSyncTargetContent({ destination: { machineId: 'source-parent',
        installationId: 'writer-installation' }, recipient: installationRecipientFixture(writer),
        method: sourceMethod, routing: source });
      const sealedParams = await socketRpcCodec.encodeParams(installedSourceContent, input,
        { method: sourceMethod, callId: 'a'.repeat(32) });
      const originalExecution = execution.createExternalActionMachineRpcExecution({ context: {
        externalActionExecutionAuthorization: root, externalActionTarget: root.binding.target }, effectActionId: 'projects.open',
        installationId: root.binding.installationId, method: sourceMethod, requestId: 'source-packet-request',
        params: sealedParams, workspaceSyncSourceRouting: source, privateKey: installed.secretKey });
      const packet = sourcePacket.WorkspaceSyncSourceExecutionV1Schema.parse({ method: sourceMethod,
        requestId: 'source-packet-request', params: sealedParams, externalActionExecution: originalExecution });
      const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1,
        sourceWriter: { machineId: 'source-parent', installationId: 'writer-installation' }, source,
        target: { v: 1, phase: 'preflight', operationId: source.operationId, accountServerId: workspaceTransportHomeId,
          targetMachineId: machineId, targetRootPath: variant === 'matching V2 target' ? originalPath : '/project/changed-target' } });
      const admission = { actorAccountId: 'borrower', custodianAccountId: 'target-owner', machineId,
        installationId: root.binding.installationId, role: 'manage' as const, encryptionMode: 'e2ee' as const };
      const unprefixedMethod = ordinary ? RPC_METHODS.PROJECTS_OPEN : RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT;
      const method = `${machineId}:${unprefixedMethod}`;
      const params = ordinary ? project.OpenProjectInputV1Schema.parse(variant === 'ordinary changed V2 input'
        ? { ...input, ref: 'substituted-ref' } : input)
        : HandoffTargetReplacementPreflightV1Schema.parse({ v: 1, operationId: source.operationId,
          serverId: workspaceTransportHomeId, machineId, targetPath: routing.target.targetRootPath });
      let packetVerifiedAtHome = false;
      const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (!String(url).endsWith('/account/profile')) throw new Error('Project target admission cannot read another Account graph');
        return { status: 200, data: { id: 'target-owner' } };
      });
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
        expect(String(url)).toBe(`https://project-target-home.invalid/v1/machines/${machineId}/admission/verify`);
        const body = raw as { context: typeof admission; method: string; proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'];
          callerInputAuthorization: typeof root; workspaceSyncSourceWriterTargetRouting: typeof routing; workspaceSyncSourceExecution?: typeof packet };
        expect(body.context).toEqual(admission);
        if (ordinary) {
          // Socket independently bound this Root to its exact envelope. The
          // ordinary receiver's incumbent Home proof authenticates D itself.
          expect(body).not.toHaveProperty('workspaceSyncSourceWriterTargetRouting');
          expect(verifyMachineInstallationProof({ publicKey: installed.publicKey, proof: body.proof, payload: { version: 1,
            machineId, installationId: admission.installationId, accountId: 'target-owner', rpcAdmission: { context: admission, method } } })).toBe(true);
          return { status: 200, data: { v: 1, ok: true } };
        }
        expect(body.callerInputAuthorization).toEqual(root);
        expect(body.workspaceSyncSourceWriterTargetRouting).toEqual(routing);
        expect(verifyMachineInstallationProof({ publicKey: installed.publicKey, proof: body.proof, payload: { version: 1,
          machineId, installationId: admission.installationId, accountId: 'target-owner', rpcAdmission: { context: admission,
            method, callerInputAuthorization: root, workspaceSyncSourceWriterTargetRouting: routing,
            ...(body.workspaceSyncSourceExecution ? { workspaceSyncSourceExecution: body.workspaceSyncSourceExecution } : {}) } } })).toBe(true);
        // The Home verifier cannot admit a Project relay without its original D packet.
        // Real Root issuance and current grants are exercised by the server suite.
        if (!body.workspaceSyncSourceExecution) return { status: 403, data: { error: 'access_denied' } };
        expect(body.workspaceSyncSourceExecution).toEqual(packet);
        expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: root.token, effectActionId: 'projects.open',
          target: root.binding.target, installationId: admission.installationId, event: SOCKET_RPC_EVENTS.CALL,
          method: packet.method, requestId: packet.requestId, params: packet.params, workspaceSyncSourceRouting: source,
          publicKey: installed.publicKey, signature: packet.externalActionExecution.machineSignature })).toBe(true);
        packetVerifiedAtHome = true;
        return { status: 200, data: { v: 1, ok: true } };
      });
      onTestFinished(() => { get.mockRestore(); post.mockRestore(); });
      const client = runWithServerHttpBaseUrl('https://project-target-home.invalid', () => new ApiMachineClient(token, {
        ...createMachine(), id: machineId, encryptionMode: 'e2ee', encryptionKey: machineKey, encryptionVariant: 'dataKey',
        metadata: MachineMetadataSchema.parse(metadata), metadataVersion: 1 }));
      const rpc = Reflect.get(client, 'rpcHandlerManager');
      if (!(rpc instanceof RpcHandlerManager)) throw new Error('Actual Project target ingress is unavailable');
      let entered = false;
      rpc.registerHandler(unprefixedMethod, async () => {
        entered = true;
        return { type: 'not_required' };
      });
      const content = ordinary ? { mode: 'e2ee' as const, cipher: {
        encryptRaw: async (value: unknown) => accountCipher.encodeBase64(accountCipher.encrypt(machineKey, 'dataKey', value)),
        decryptRaw: async (value: string) => accountCipher.decrypt(machineKey, 'dataKey', accountCipher.decodeBase64(value)),
      } } : createWorkspaceSyncTargetContent({ destination: { machineId, installationId: admission.installationId }, recipient: installationRecipientFixture(identityStore.identity), method, routing });
      const callId = 'b'.repeat(32);
      const reply = await rpc.handleRequest({ method, params: await socketRpcCodec.encodeParams(content, params, { method, callId }),
        machineAdmission: admission, callerAuthority: 'account_automation', callerInputConstraints: constraints,
        callerInputAuthorization: root, ...(ordinary ? { originalActionEnvelope: envelope }
          : { workspaceSyncSourceWriterTargetRouting: routing, workspaceSyncSourceExecution: packet }) });
      const result = await socketRpcCodec.decodeResult(content, { ok: true, result: reply }, callId);
      if (variant === 'matching V2 target' || variant === 'ordinary matching V2 input') {
        expect(result).toEqual({ type: 'not_required' });
        if (!ordinary) expect(packetVerifiedAtHome).toBe(true);
        expect(entered).toBe(true);
      } else {
        expect(result).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(entered).toBe(false);
      }
    });

  // The controller receives the requester's sealed credentials whoever holds it
  // (owner ruling 2026-11-23); Home's verified destination still pins the recipient.
  it.each([
    ['the requester owns the controller', 'project-owner', 'admitted'],
    ['another person owns the controller', 'hub-owner', 'admitted'],
    ['Home names another destination Machine', 'hub-owner', 'other-machine'],
  ] as const)('signs preparation SOURCE with its admitted relationship when the operation differs from the original Action request: %s', async (_case, controllerCustodian, destination) => {
    const [family, signing, projection, content] = await Promise.all([
      import('@happier-dev/protocol/actions/projectActionFamily'),
      import('@happier-dev/protocol/actions/externalActionExecutionAuthorization'),
      import('@/daemon/sessionEncryption/requesterAccountActionProjection'),
      import('@/api/rpc/workspaceSyncTargetContent'),
    ]);
    const chosenKey = installationKeyPairFixture();
    const sourceKey = installationKeyPairFixture();
    const priorIdentity = identityStore.identity;
    const identity = (installationId: string, key: typeof chosenKey) => ({ version: 1 as const, installationId, createdAt: 1,
      publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url') });
    identityStore.identity = identity('target-child-installation', chosenKey);
    onTestFinished(() => { identityStore.identity = priorIdentity; });
    const credentials = { token: [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: 'project-owner' })).toString('base64url'), 'fixture-signature'].join('.'), encryption: null };
    let received = false;
    // Home derives the relationship from the original request, never from the later operation.
    const admittedRelationshipId = deriveWorkspaceSyncRelationshipId('original-preparation-action');
    const fixture = await composeBindChildSourcePhaseTestRuntime({ socketIo, separateTargetParent: true,
      targetCredentials: credentials,
      readAdditionalHttpResponse: async url => url.endsWith('/v1/account/encryption/currentness')
        ? { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, settingsVersion: 1, updatedAt: 1 } } : undefined,
      readAdditionalHttpPostResponse: async (url, body) => {
        // Work on another person's computer takes the sign-in that Home makes for that computer.
        if (url.endsWith(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1)) {
          expect(body).toEqual({ machineId: fixture.sourceRef.machineId });
          return { status: 200, data: { token: 'sign-in-for-the-other-computer' } };
        }
        if (!url.endsWith('/admission/verify')) return undefined;
        // HTTP is the Home boundary; the real installed-Machine proof remains intact.
        const raw = body as { proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'];
          context: import('@happier-dev/protocol/socketRpc').SocketRpcMachineAdmissionContextV1;
          method: string; workspaceSyncSourceRouting: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceRoutingV1;
          callerInputAuthorization: unknown };
        expect(verifyMachineInstallationProof({ proof: raw.proof, publicKey: chosenKey.publicKey,
          payload: MachineInstallationProofPayloadV1Schema.parse({ version: 1, machineId: fixture.targetChildRef.machineId, accountId: 'project-owner',
            installationId: fixture.targetChildInstallationId, rpcAdmission: { context: raw.context, method: raw.method,
              workspaceSyncSourceRouting: raw.workspaceSyncSourceRouting,
              callerInputAuthorization: raw.callerInputAuthorization } }) })).toBe(true);
        return { status: 200, data: { v: 1, ok: true, destinationInstallation: { machineId: destination === 'admitted' ? fixture.sourceRef.machineId : 'other-machine',
          installationId: fixture.controller.installationId, installationMlDsa65PublicKey: Buffer.from(sourceKey.publicKey).toString('base64url') },
          destinationRecipient: (({ installationMlDsa65PublicKey: _named, ...recipient }) => recipient)(
            installationKeysAnswerFixture(sourceKey, fixture.controller.installationId)),
          receivingMachineAdmission: { actorAccountId: 'project-owner', custodianAccountId: controllerCustodian,
            machineId: fixture.sourceRef.machineId, installationId: fixture.controller.installationId, role: 'use', encryptionMode: 'plain' } } };
      },
      handleAdditionalSocketAck: async raw => {
        if (!raw || typeof raw !== 'object' || !('method' in raw)
          || raw.method !== `${fixture.sourceRef.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN}`) return undefined;
        if (!('workspaceSyncSourceRouting' in raw) || !('externalActionExecution' in raw) || !('params' in raw) || !('requestId' in raw)) {
          throw new Error('Missing installed SOURCE packet');
        }
        const routing = WorkspaceSyncSourceRoutingV1Schema.parse(raw.workspaceSyncSourceRouting);
        const execution = ExternalActionMachineRpcExecutionV1Schema.parse(raw.externalActionExecution);
        expect(routing.operationId).toBe('separate-preparation-operation');
        expect(routing.originalActionEnvelope?.requestId).toBe('original-preparation-action');
        expect(routing.sourceMachineId).toBe(fixture.childRef.machineId);
        expect(execution.authorization.binding.workspaceSyncAdmission?.relationshipId).toBe(admittedRelationshipId);
        expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: execution.authorization.token,
          requesterAccountContext: execution.authorization.requesterAccountContext,
          effectActionId: 'projects.script.run', target: execution.authorization.binding.target,
          installationId: fixture.targetChildInstallationId, method: raw.method, requestId: String(raw.requestId),
          params: raw.params, workspaceSyncSourceRouting: routing, publicKey: chosenKey.publicKey,
          signature: execution.machineSignature })).toBe(true);
        const receiver = await content.openWorkspaceSyncTargetContent({ ciphertext: String(raw.params),
          installation: identity(fixture.controller.installationId, sourceKey), machineId: fixture.sourceRef.machineId,
          method: raw.method, routing });
        if (!receiver) throw new Error('The installed SOURCE could not open its packet');
        const decoded = await socketRpcCodec.decodeRequestParams(receiver, raw.params, raw.method);
        expect(decoded.params).toEqual({ sourceWorkspaceRefId: fixture.childRef.id, targetWorkspaceRefId: fixture.targetChildRef.id });
        received = true;
        return { ok: true, result: await socketRpcCodec.encodeResponse(receiver, { ok: true, traversed: [] }, decoded.callId) };
      } });
    const input = family.PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse({ workspace: {
      serverId: fixture.serverId, workspaceId: fixture.childRef.id, machineId: fixture.childRef.machineId,
      rootPath: fixture.childRef.rootPath }, selection: { kind: 'named', name: 'test' } });
    const envelope = { v: 1 as const, requestId: 'original-preparation-action',
      target: { kind: 'machine' as const, machineId: fixture.targetChildRef.machineId }, input };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-preparation-root', binding: {
      accountId: 'project-owner', custodianAccountId: 'project-owner', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: fixture.serverId, machineId: fixture.targetChildRef.machineId,
      installationId: fixture.targetChildInstallationId, actionId: 'projects.script.run', requestId: envelope.requestId,
      requestEnvelopeDigest: signing.computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target,
      workspaceSyncAdmission: { relationshipId: admittedRelationshipId, sourceWorkspaceRefId: fixture.childRef.id,
        source: { actorAccountId: 'project-owner', custodianAccountId: 'owner', machineId: fixture.childRef.machineId,
          installationId: fixture.childInstallationId, role: 'use', encryptionMode: 'plain' },
        child: { projection: fixture.projection, controller: fixture.controller } } } });
    const authorization = await projection.projectRequesterAccountActionAuthorization({ authorization: root,
      serverIdentityId: fixture.serverId, bootstrap: { credentials, attribution: { accountId: 'project-owner', serverId: fixture.serverId,
        machineId: fixture.targetChildRef.machineId, installationId: fixture.targetChildInstallationId },
        serverHttpBaseUrl: 'https://bind-child-home.invalid', isCurrent: async () => true } });
    if (!authorization) throw new Error('Canonical requester Account projection was refused');
    const client = runWithServerHttpBaseUrl('https://bind-child-home.invalid', () =>
      new ApiMachineClient(credentials.token, { ...createMachine('plain'), id: fixture.targetChildRef.machineId }));
    const socket = socketIo();
    Reflect.set(socket, 'connected', true);
    Reflect.set(client, 'socket', socket);
    const prepared = client.callWorkspaceSyncProjectSource({ machineId: fixture.sourceRef.machineId,
      operationId: 'separate-preparation-operation', method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN,
      sourceWorkspace: fixture.childRef, request: { sourceWorkspaceRefId: fixture.childRef.id, targetWorkspaceRefId: fixture.targetChildRef.id },
      credentials, context: { callerInputAuthorization: authorization, originalActionEnvelope: envelope,
        callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'project-owner', custodianAccountId: 'project-owner',
          machineId: fixture.targetChildRef.machineId, installationId: fixture.targetChildInstallationId, role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true, signal: new AbortController().signal } });
    if (destination === 'admitted') {
      await expect(prepared).resolves.toEqual({ ok: true, traversed: [] });
      expect(received).toBe(true);
    } else {
      await expect(prepared).rejects.toThrow();
      expect(received).toBe(false);
    }
  });

  it.each(['folder', 'git worktree', 'source admission refused', 'encrypted requester with Can use',
    'encrypted requester with a Home sign-in refusal',
    'owned source without device confirmation', 'owned source with device confirmation',
    'owned source with a changed folder', 'owned source with a changed receiving computer',
    'owned source with changed link rows', 'owned source with a link and no requester context',
    'owned source with a one-time copy and no requester context',
    'owned source with a one-time copy and no device confirmation',
    'owned source with a one-time copy to a shared computer',
    'owned source with a one-time copy to an owned computer',
    'shared source with a one-time copy to an owned computer',
    'owned source with an Agent one-time copy to an owned computer',
    'owned source with a CLI link to an owned computer',
    'owned source with a full token one-time copy to an owned computer',
    'owned source with a full token link to an owned computer',
    'owned source with a full token Project metadata request',
    'owned source with refused destination admission'] as const)(
    'opens Project Sync across two installed computers: %s', async targetKind => {
    const { logger } = await import('@/ui/logger');
    // Retain the real logging sink while observing the canonical outer owner's
    // settlement diagnostics; no adapter or domain owner is intercepted.
    const settlementLog = vi.spyOn(logger, 'warnLocalFile');
    onTestFinished(() => settlementLog.mockRestore());
    const [projectRpc, projectProtocol, requester, execution, settings, executor, signing, headers, socketSchemas] = await Promise.all([
      import('@/rpc/handlers/projects/registerProjectOpenRpcHandlers'), import('@happier-dev/protocol/projects/openProjectV1'),
      import('@/daemon/sessionEncryption/requesterAccountActionProjection'), import('@/api/externalActionExecutionAuthorization'),
      import('@/settings/accountSettings/updateAccountSettingsV2WithRetry'), import('@/session/actions/createCliActionExecutorFromCredentials'),
      import('@happier-dev/protocol/actions/externalActionExecutionAuthorization'), import('@happier-dev/protocol/actions/externalActionApi'),
      import('@happier-dev/protocol/socketRpc'),
    ]);
    const targetKey = installationKeyPairFixture();
    const parentKey = installationKeyPairFixture();
    const priorIdentity = identityStore.identity;
    const installedIdentity = (installationId: string, key: typeof targetKey) => ({ version: 1 as const, installationId, createdAt: 1,
      publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url') });
    const targetIdentity = installedIdentity('target-child-installation', targetKey);
    const parentIdentity = installedIdentity('parent-installation', parentKey);
    identityStore.identity = targetIdentity;
    onTestFinished(() => { identityStore.identity = priorIdentity; });
    let targetTransport: Awaited<ReturnType<typeof composeInstalledBindTargetTransport>> | undefined;
    let materialization: unknown;
    const ownSource = targetKind.startsWith('owned source');
    const agentOpen = targetKind === 'owned source with an Agent one-time copy to an owned computer';
    const cliOpen = targetKind === 'owned source with a CLI link to an owned computer';
    const tokenOpen = targetKind.startsWith('owned source with a full token');
    const tokenMetadataOnly = targetKind === 'owned source with a full token Project metadata request';
    const refusedDestination = targetKind === 'owned source with refused destination admission';
    const nativeOwnOpen = agentOpen || cliOpen || tokenOpen || refusedDestination;
    const copyToOwnComputer = nativeOwnOpen || targetKind.endsWith('to an owned computer');
    const oneTimeCopy = targetKind.includes('one-time copy') || refusedDestination;
    const callerAuthority = agentOpen || tokenOpen ? 'account_automation' as const : 'present_user' as const;
    const actionCaller = agentOpen ? { kind: 'session' as const, sessionId: 'originating-session', starterDepth: 0, turnDepth: 0 }
      : { kind: 'host' as const };
    const withoutConfirmation = targetKind === 'owned source without device confirmation' || targetKind.endsWith('no device confirmation');
    const withoutContext = targetKind === 'owned source with a link and no requester context'
      || targetKind === 'owned source with a one-time copy and no requester context';
    const copyExpected = cliOpen || tokenOpen && !tokenMetadataOnly || targetKind === 'owned source with device confirmation'
      || oneTimeCopy && !withoutContext && !withoutConfirmation;
    const sourceCustodian = ownSource ? 'project-owner' : 'owner';
    const refuseSignIn = targetKind === 'encrypted requester with a Home sign-in refusal';
    const encryptedGuest = ownSource || targetKind === 'encrypted requester with Can use' || refuseSignIn || copyToOwnComputer;
    const targetCustodian = encryptedGuest && !copyToOwnComputer ? 'target-owner' : 'project-owner';
    const actorSecret = tweetnacl.randomBytes(32);
    const { createMachineContentCodec } = await import('@/api/machine/machineStoredContent');
    const targetMachineKey = tweetnacl.randomBytes(32);
    const targetMachineCodec = createMachineContentCodec({ encryptionKey: targetMachineKey, encryptionVariant: 'dataKey' });
    const { deriveAccountMachineKeyFromRecoverySecret } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
    const actorMaterial = { type: 'dataKey' as const, machineKey: deriveAccountMachineKeyFromRecoverySecret(actorSecret) };
    const makeCredentials = (accountId: string, otherComputer?: string): StoredCredentials => ({ token: [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: accountId, ...(otherComputer ? { otherComputer: { v: 1, machineId: otherComputer } } : {}) })).toString('base64url'), 'fixture-signature'].join('.'), encryption: null });
    const actorCredentials: StoredCredentials = encryptedGuest
      ? { ...makeCredentials('project-owner'), encryption: { type: 'legacy', secret: actorSecret } }
      : makeCredentials('project-owner');
    const chosenCredentials = targetCustodian === 'project-owner' ? actorCredentials : makeCredentials(targetCustodian);
    const sourceCredentials = ownSource ? actorCredentials : makeCredentials(sourceCustodian);
    const guestCredentials = encryptedGuest && !copyToOwnComputer ? makeCredentials('project-owner', 'target-child') : actorCredentials;
    const sourceGuestCredentials = makeCredentials('project-owner', 'source-parent');
    const mode = encryptedGuest ? 'e2ee' : 'plain';
    const actorRows: ProjectAccountRowV1[] = [];
    const writerRows: ProjectAccountRowV1[] = [];
    const actorRowsHttp = createProjectAccountRowsHttpBoundary(actorRows);
    const writerRowsHttp = createProjectAccountRowsHttpBoundary(writerRows);
    let root: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>;
    let sourceReceiver: RpcHandlerManager | undefined;
    let chosenRequesterPrepared = false;
    let chosenRequesterEntered = false;
    let preparingChosenRequester = false;
    const requesterAdmissionReads: Array<{ method: 'GET' | 'POST'; path: string }> = [];
    let sourcePacketReceived = false;
    let sourceAdmissionRefused = false;
    let sourceHomeVerified = false;
    let sourceRequesterPrepared = false;
    let sourceHandlerEntered = false;
    const sourceDiagnostics: Array<{ message: string; method?: string; error?: string; outcomeCode?: string; admissionPredicate?: string }> = [];
    const forbiddenParentReads: string[] = [];
    let sourceRestarting = false;
    let custodianProjectRowMutationRequests = 0;
    let signedProjectOrganizationWrites = 0;
    const custodianMutationDiagnostics: Array<{ path: string; sourcePacketReceived: boolean; signedRequester: boolean;
      workspaces: Array<{ machineId: string; rootPath: string }> }> = [];
    const settingsContent = settings.prepareAccountSettingsV2Content({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials: actorCredentials, raw: {}, envelopeKind: encryptedGuest ? 'encrypted' : 'plain' });
    const fixture = await composeBindChildSourcePhaseTestRuntime({ socketIo, separateTargetParent: true,
      ordinaryTarget: true, gitWorktreeSeed: targetKind === 'git worktree',
      remoteSeed: targetKind === 'folder' || targetKind === 'shared source with a one-time copy to an owned computer',
      withScmRuntime: targetKind === 'folder',
      withTargetChildRuntime: true, projectRowsFromHttp: true, targetCredentials: chosenCredentials,
      ...(copyToOwnComputer ? { targetMachineRpcContent: { mode: 'e2ee' as const, cipher: {
        encryptRaw: async value => {
          if (targetMachineCodec.mode !== 'e2ee') throw new Error('Expected encrypted target Machine RPC content');
          return targetMachineCodec.encodeRpc(value);
        },
        decryptRaw: async ciphertext => targetMachineCodec.decodeRpc(ciphertext),
      } } } : {}),
      ...(encryptedGuest ? { credentials: sourceCredentials } : {}),
      ...(encryptedGuest ? { requesterMachineAdmissionBoundary: {
        machineId: 'source-parent', daemonToken: sourceCredentials.token,
        isHomeCurrent: () => true,
        readInstallation: () => ({ installationId: parentIdentity.installationId, privateKey: parentKey.secretKey }),
      } } : {}),
      callWorkspaceTargetPhase: async (descriptor, context) => {
        if (!targetTransport) throw new Error('The actual installed target transport is not ready');
        return await targetTransport.call(descriptor, context);
      },
      callWorkspaceSeedExport: async (descriptor, context) => {
        if (!targetTransport) throw new Error('The actual installed seed transport is not ready');
        return await targetTransport.callSeed(descriptor, context);
      },
      readAdditionalHttpResponse: async (url, config) => {
        if (preparingChosenRequester) requesterAdmissionReads.push({ method: 'GET', path: new URL(url).pathname });
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'project-owner' } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: settingsContent, version: 1 } };
        const http = readHttpHeaders(config?.headers);
        if (encryptedGuest && url.endsWith('/v1/account/encryption') && [actorCredentials.token, guestCredentials.token, sourceGuestCredentials.token].some(token => http.get('Authorization') === `Bearer ${token}`)) {
          return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        }
        if (url.endsWith('/v1/account/encryption/currentness')) {
          const e2ee = encryptedGuest && [actorCredentials.token, guestCredentials.token, sourceGuestCredentials.token].some(token => http.get('Authorization') === `Bearer ${token}`);
          return { status: 200, data: { mode: e2ee ? 'e2ee' : 'plain', version: 1,
            signingKeyFingerprint: e2ee ? 'fixture-signing' : null,
            contentKeyFingerprint: e2ee ? computeAccountEncryptionMigrateKeyFingerprintV1(
              tweetnacl.box.keyPair.fromSecretKey(actorMaterial.machineKey).publicKey) : null,
            settingsVersion: 1, updatedAt: 1 } };
        }
        if (copyExpected && url.endsWith('/machines/target-child')) {
          const metadata = { host: 'target-child', platform: 'linux', homeDir: '/home/coder',
            username: 'coder', happyCliVersion: 'test', happyHomeDir: '/home/coder/.happier' };
          const { sealOwnResourceDataKey } = await import('@/api/encryption/resourceDataKey');
          return { status: 200, data: { machine: { id: 'target-child', active: true, installationId: targetIdentity.installationId,
            revokedAt: null, replacedByMachineId: null,
            access: { custodian: { accountId: targetCustodian, displayName: 'Target owner' },
              role: copyToOwnComputer ? 'manage' : 'use', resourceMode: copyToOwnComputer ? 'e2ee' : 'plain', accessState: 'ready' },
            dataEncryptionKey: copyToOwnComputer && actorCredentials.encryption
              ? sealOwnResourceDataKey(actorCredentials.encryption, 'machine', targetMachineKey) : MACHINE_PLAIN_DATA_KEY_MARKER,
            metadataVersion: 1, daemonStateVersion: 0, daemonState: null,
            metadata: copyToOwnComputer ? targetMachineCodec.encodeStored(metadata)
              : encodePlainMachineStoredContent(metadata) } } };
        }
        if (sourceRestarting && url.endsWith('/machines/source-parent')
          && [actorCredentials.token, sourceGuestCredentials.token].some(token => http.get('Authorization') === `Bearer ${token}`)) {
          return { status: 200, data: { machine: { id: 'source-parent', active: true,
            installationId: parentIdentity.installationId, revokedAt: null, replacedByMachineId: null,
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            access: { custodian: { accountId: 'project-owner', displayName: 'Project owner' },
              role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } } } };
        }
        if (url.endsWith('/machines/source-parent') && (http.has(headers.EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)
          || [actorCredentials.token, guestCredentials.token, sourceGuestCredentials.token].some(token => http.get('Authorization') === `Bearer ${token}`))) {
          forbiddenParentReads.push(url);
          throw Object.assign(new Error('machine_access_denied'), { response: { status: 403, data: { error: 'machine_access_denied' } } });
        }
        if (url.endsWith('/machines/source-child') && readHttpHeaders(config?.headers).has(headers.EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)) {
          forbiddenParentReads.push(url);
          throw Object.assign(new Error('receiver_proof_cannot_read_source'), { response: { status: 401 } });
        }
        return undefined;
      },
      readAdditionalHttpPostResponse: async (url, body, config) => {
        if (preparingChosenRequester) requesterAdmissionReads.push({ method: 'POST', path: new URL(url).pathname });
        if (url.endsWith(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1)) {
          const http = readHttpHeaders(config?.headers);
          if (http.get('Authorization') === `Bearer ${guestCredentials.token}` && guestCredentials !== actorCredentials) {
            if (!http.has(headers.EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) {
              return { status: 403, data: { error: 'present_user_required' } };
            }
            const admitted = root.binding.workspaceSyncAdmission?.source;
            const signed = http.get(headers.EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER) === root.token
              && http.get(headers.EXTERNAL_ACTION_EFFECT_ACTION_HEADER) === root.binding.actionId
              && http.get(headers.EXTERNAL_ACTION_RESOLVED_TARGET_HEADER) === signing.encodeExternalActionResolvedTargetV1(root.binding.target)
              && verifyExternalActionMachineRequestV1({ authorizationToken: root.token,
                effectActionId: root.binding.actionId, target: root.binding.target, installationId: targetIdentity.installationId,
                requestId: root.binding.requestId, method: 'POST', path: ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
                body, publicKey: targetKey.publicKey, signature: String(http.get(headers.EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) });
            if (!signed || !admitted || (body as { machineId?: string }).machineId !== admitted.machineId || refuseSignIn) {
              return { status: 403, data: { error: 'credential_scope_denied' } };
            }
          } else if (http.get('Authorization') !== `Bearer ${actorCredentials.token}`) {
            return { status: 403, data: { error: 'credential_scope_denied' } };
          }
          expect(body).toEqual({ machineId: 'source-parent' });
          return { status: 200, data: { token: sourceGuestCredentials.token } };
        }
        if (url.includes('/v1/account/project-rows/')) {
          const http = readHttpHeaders(config?.headers);
          if (tokenOpen && url.endsWith('/mutate')
            && ProjectAccountRowMutationRequestV1Schema.parse(body).mutations.some(row => row.key.kind === 'project-organization')) {
            expect(http.get(headers.EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toBe(root.token);
            expect(http.has('Authorization')).toBe(false);
            signedProjectOrganizationWrites += 1;
          }
          if (url.endsWith('/mutate') && http.get('Authorization') === `Bearer ${fixture.credentials.token}` && !ownSource) {
            custodianProjectRowMutationRequests += 1;
            const mutation = ProjectAccountRowMutationRequestV1Schema.parse(body);
            custodianMutationDiagnostics.push({ path: new URL(url).pathname, sourcePacketReceived,
              signedRequester: http.has(headers.EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER),
              workspaces: mutation.mutations.flatMap(row => {
                if (!row.content) return [];
                const value = cipher.open(row.key, row.content).value;
                return 'machineId' in value && value.machineId !== undefined ? [{ machineId: value.machineId, rootPath: value.rootPath }] : [];
              }) });
          }
          return await (http.get(headers.EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER) === root?.token
            || [actorCredentials.token, guestCredentials.token, sourceGuestCredentials.token].some(token => http.get('Authorization') === `Bearer ${token}`) ? actorRowsHttp : writerRowsHttp)(url, body);
        }
        if (refusedDestination && url.includes('/machines/target-child/') && url.endsWith('/admission/verify')) {
          return { status: 403, data: { error: 'Forbidden' } };
        }
        if (targetKind === 'source admission refused' && url.endsWith('/admission/verify')
          && body && typeof body === 'object' && 'method' in body
          && body.method === `source-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`) {
          sourceAdmissionRefused = true;
          return { status: 403, data: { error: 'Forbidden' } };
        }
        const isSourceReceiver = url.includes('/machines/source-parent/') && body && typeof body === 'object'
          && 'workspaceSyncSourceRouting' in body && 'method' in body
          && body.method === `source-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
        const installed = isSourceReceiver && encryptedGuest ? undefined : await targetTransport?.homeResponse(url, body).catch(error => {
          sourceDiagnostics.push({ message: 'target test Home verification failed', error: error instanceof Error ? error.message : String(error) });
          throw error;
        });
        if (installed) {
          if (url.includes('/machines/source-parent/') && body && typeof body === 'object'
            && 'workspaceSyncSourceRouting' in body) sourceHomeVerified = true;
          return installed;
        }
        if (url.endsWith('/projects.open/execution-authorization/verify')) {
          const http = readHttpHeaders(config?.headers);
          expect(verifyExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: 'projects.open',
            target: root.binding.target, installationId: fixture.targetChildInstallationId, requestId: root.binding.requestId, method: 'POST',
            path: new URL(url).pathname, body, publicKey: targetKey.publicKey,
            signature: String(http.get(headers.EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)) })).toBe(true);
          return { status: 200, data: headers.ExternalActionExecutionAuthorizationVerifyResponseV1Schema.parse({ ok: true }) };
        }
        if (!url.endsWith('/admission/verify')) return undefined;
        const raw = body as { context: import('@happier-dev/protocol/socketRpc').SocketRpcMachineAdmissionContextV1;
          method: string; proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'];
          workspaceSyncSourceRouting?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceRoutingV1;
          workspaceSyncSourceExecution?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceExecutionV1;
          callerInputAuthorization?: typeof root };
        const parent = url.includes('/machines/source-parent/');
        expect(verifyMachineInstallationProof({ proof: raw.proof, publicKey: parent ? parentKey.publicKey : targetKey.publicKey,
          payload: { version: 1, machineId: parent ? 'source-parent' : 'target-child', accountId: parent ? sourceCustodian : targetCustodian,
            installationId: parent ? 'parent-installation' : 'target-child-installation', rpcAdmission: {
              context: raw.context, method: raw.method,
              ...(raw.workspaceSyncSourceRouting ? { workspaceSyncSourceRouting: raw.workspaceSyncSourceRouting } : {}),
              ...(raw.workspaceSyncSourceExecution ? { workspaceSyncSourceExecution: raw.workspaceSyncSourceExecution } : {}),
              ...(raw.callerInputAuthorization ? { callerInputAuthorization: raw.callerInputAuthorization } : {}),
            } } })).toBe(true);
        if (parent) {
          expect(raw.callerInputAuthorization).toMatchObject(root);
          expect(raw.workspaceSyncSourceExecution).toBeDefined();
          sourceHomeVerified = true;
        }
        const { installationMlDsa65PublicKey: _key, ...parentRecipient } = installationKeysAnswerFixture(parentIdentity, parentIdentity.installationId);
        // This is the already independently verified Home response boundary;
        // genuine original-D issuance and packet validation have their SQL suite.
        return { status: 200, data: { v: 1, ok: true, ...(!parent && raw.workspaceSyncSourceRouting ? {
          destinationInstallation: { machineId: 'source-parent', installationId: parentIdentity.installationId,
            installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(parentIdentity) },
          destinationRecipient: parentRecipient,
          ...(encryptedGuest ? { receivingMachineAdmission: root.binding.workspaceSyncAdmission?.source } : {}) } : {}) } };
      },
      handleAdditionalSocketAck: async raw => {
        if (!raw || typeof raw !== 'object' || !('method' in raw)
          || raw.method !== `source-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`) return undefined;
        if (!('workspaceSyncSourceRouting' in raw) || !('externalActionExecution' in raw)
          || !('requestId' in raw) || !('params' in raw)) {
          return { ok: false, error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN };
        }
        const routing = WorkspaceSyncSourceRoutingV1Schema.parse(raw.workspaceSyncSourceRouting);
        const signed = ExternalActionMachineRpcExecutionV1Schema.parse(raw.externalActionExecution);
        expect(signed.authorization).toMatchObject(root);
        expect(signed.installationId).toBe('target-child-installation');
        expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: root.token, effectActionId: 'projects.open',
          target: root.binding.target, installationId: signed.installationId, event: SOCKET_RPC_EVENTS.CALL,
          requesterAccountContext: signed.authorization.requesterAccountContext, method: raw.method, requestId: String(raw.requestId), params: raw.params, workspaceSyncSourceRouting: routing,
          publicKey: targetKey.publicKey, signature: signed.machineSignature })).toBe(true);
        expect(routing.originalActionEnvelope).toEqual(envelope);
        expect(routing).not.toHaveProperty('sourceSessionId');
        expect(routing.sourceMachineId).toBe('source-parent');
        expect(headers.deriveWorkspaceSyncRelationshipId(routing.operationId)).toBe(root.binding.workspaceSyncAdmission?.relationshipId);
        expect(signed.authorization.requesterAccountContext !== undefined).toBe(encryptedGuest);
        const delivered = withoutContext && signed.authorization.requesterAccountContext
          ? signSourcePacket(signed, root, { method: raw.method, requestId: String(raw.requestId), params: raw.params, routing })
          : targetKind === 'owned source with a changed receiving computer' || targetKind === 'owned source with changed link rows'
          ? replaceSourceConfirmation(signed, { method: raw.method, requestId: String(raw.requestId), params: raw.params, routing }) : signed;
        const packet = socketSchemas.WorkspaceSyncSourceExecutionV1Schema.parse({ method: raw.method,
          requestId: raw.requestId, params: raw.params, externalActionExecution: delivered });
        sourcePacketReceived = true;
        if (!sourceReceiver || !routing.sourceContext) throw new Error('The actual physical SOURCE receiver is not ready');
        targetTransport = await composeInstalledBindTargetTransport(fixture, { operationId: routing.operationId,
          originalRoot: root, sourceRouting: routing, releaseReason: (copyExpected || encryptedGuest) && !oneTimeCopy ? 'relationship_committed' : 'copy_committed',
          bootstrapOperationId: encryptedGuest && !oneTimeCopy ? root.binding.workspaceSyncAdmission?.relationshipId : undefined,
          ...(encryptedGuest ? { sourceExecution: packet } : {}),
          installedIdentities: new Map([['source-parent', parentIdentity], ['target-child', targetIdentity]]) });
        return await targetTransport.withInstalledMachine('source-parent', async () => {
          await runWithServerHttpBaseUrl('https://bind-child-home.invalid', () => readProjectAccountRows({
            credentials: fixture.credentials, serverId: fixture.serverId, publication: 'installed' }));
          await fixture.settleProjects();
          try {
            return { ok: true, result: await sourceReceiver!.handleRequest({ ...raw, method: packet.method,
              requestId: packet.requestId, params: packet.params, workspaceSyncSourceExecution: packet,
              workspaceSyncSourceRouting: routing, externalActionExecution: delivered,
              ...routing.sourceContext, callerInputAuthorization: delivered.authorization }) };
          } finally {
            await runWithServerHttpBaseUrl('https://bind-child-home.invalid', () => readProjectAccountRows({
              credentials: actorCredentials, serverId: fixture.serverId, publication: 'installed' }));
            await fixture.settleProjects();
          }
        });
      } });
    const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: n => new Uint8Array(n) });
    const actorCipher = encryptedGuest ? createProjectAccountRowCipherV1({
      mode: 'e2ee', material: actorMaterial, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      randomBytes: tweetnacl.randomBytes,
    }) : cipher;
    for (const [rows, rowCipher, refs] of [[writerRows, cipher, copyExpected ? [fixture.sourceRef, fixture.targetChildRef] : [fixture.sourceRef]], [actorRows, actorCipher,
      [fixture.sourceRef, fixture.targetChildRef]]] as const) {
      for (const ref of new Map(refs.map(ref => [ref.id, ref])).values()) {
        const key = { kind: 'workspace-ref' as const, serverId: fixture.serverId, id: ref.id };
        rows.push(ProjectAccountRowV1Schema.parse({ key, revision: 0, content: rowCipher.seal({ key, value: ref }) }));
      }
    }
    const key = { kind: 'relationship-graph' as const };
    if (encryptedGuest) actorRows.push(ProjectAccountRowV1Schema.parse({
      key, revision: 0, content: actorCipher.seal({ key, value: { relationships: [] } }),
    }));
    const input = projectProtocol.OpenProjectInputV1Schema.parse({ serverId: fixture.serverId, machineId: fixture.targetChildRef.machineId,
      source: { kind: 'workspace', workspaceId: fixture.sourceRef.id, checkout: { serverId: fixture.serverId,
        workspaceId: fixture.sourceRef.id, machineId: fixture.sourceRef.machineId, rootPath: fixture.sourceRef.rootPath } },
      materialization: { kind: 'sync', targetPath: fixture.targetChildRef.rootPath, workspaceAction: encryptedGuest && !oneTimeCopy ? { kind: 'create_relationship', mode: 'keep_both_in_sync', flushBeforeCommit: true,
        contentPolicy: fixture.prepareInput.action.kind === 'copy_once' ? fixture.prepareInput.action.contentPolicy : undefined }
        : fixture.prepareInput.action } });
    const envelope = headers.ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'original-public-project-open',
      target: { kind: 'machine', machineId: fixture.targetChildRef.machineId }, input });
    const accountAuthentication = { kind: 'account' as const, tokenEpoch: 1 };
    const tokenPrincipal = { principalId: 'project-owner', credentialId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      grant: API_TOKEN_FULL_GRANT_V1 };
    root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-verified-original-project-root', binding: {
      accountId: 'project-owner', custodianAccountId: targetCustodian,
      ...(tokenOpen ? tokenPrincipal : { authentication: accountAuthentication }),
      ...(agentOpen ? { sessionActionOrigin: { v: 1, caller: actionCaller, sourceTurnId: 'originating-turn',
        requestId: envelope.requestId, callerPermissionMode: 'default' },
        sessionActionSource: { machineId: fixture.sourceRef.machineId, installationId: fixture.controller.installationId } } : {}),
      accountEncryptionMode: mode, serverIdentityId: fixture.serverId, machineId: fixture.targetChildRef.machineId,
      installationId: fixture.targetChildInstallationId, actionId: 'projects.open', requestId: envelope.requestId,
      workspaceSyncAdmission: { relationshipId: headers.deriveWorkspaceSyncRelationshipId(envelope.requestId!),
        // Without Manage, work on another person's Machine needs that person's isolation, which this vector doesn't set up.
        sourceWorkspaceRefId: fixture.sourceRef.id, source: { actorAccountId: 'project-owner', custodianAccountId: sourceCustodian,
          machineId: fixture.sourceRef.machineId, installationId: fixture.controller.installationId, role: 'manage', encryptionMode: 'plain' } },
      requestEnvelopeDigest: signing.computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target } });
    const preparedSync = encryptedGuest && !nativeOwnOpen ? await (await import('@/workspaces/sync/workspaceSyncRequestDevice')).prepareWorkspaceSyncRequestOnDevice({
      credentials: actorCredentials, serverId: fixture.serverId, serverHttpBaseUrl: 'https://bind-child-home.invalid',
      actionId: 'projects.open', actionInput: input, requestId: root.binding.requestId,
    }) : undefined;
    const publicMethod = `${fixture.targetChildRef.machineId}:${RPC_METHODS.PROJECTS_OPEN}`;
    const invocation = encryptedGuest && !tokenOpen ? (await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1')).projectExternalActionRequesterInvocationV1({
      actionId: 'projects.open', account: { accountId: 'project-owner', serverId: fixture.serverId },
      target: root.binding.target, authentication: accountAuthentication,
      context: { actionCaller, surface: agentOpen ? 'agent' : 'cli', authority: callerAuthority },
      requesterPolicy: { requestId: root.binding.requestId, input, settings: { v: 1, actions: {} }, settingsVersion: 1, settingsWithheld: true,
        projectRows: await (await import('@/workspaces/activation/projectRequestDevice')).readProjectRequestRowsOnDevice({
          credentials: actorCredentials, serverId: fixture.serverId, serverHttpBaseUrl: 'https://bind-child-home.invalid',
          machineId: fixture.targetChildRef.machineId,
        }, { actionId: 'projects.open', input }) },
    }) : undefined;
    if (invocation && 'ok' in invocation) throw new Error(invocation.error);
    const { openExternalActionRequesterAccountContextV1, sealExternalActionRequesterAccountContextV1 } =
      await import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1');
    const { encodeRequesterCredentials } = await import('@/persistence');
    const { resolveAccountProofKeys } = await import('@/auth/accountProofKeys');
    const credentials = await encodeRequesterCredentials(guestCredentials);
    const sealAtTarget = (authorization: typeof root, openInput: typeof input, confirmationInput?: typeof input, rows = preparedSync?.rows) =>
      sealExternalActionRequesterAccountContextV1({ authorization, credentials,
        purpose: { kind: 'machine_rpc', method: `${openInput.machineId}:${RPC_METHODS.PROJECTS_OPEN}`, params: openInput },
        ...(rows ? { workspaceSyncRows: rows } : {}),
        ...(confirmationInput ? { workspaceSyncOpenInput: confirmationInput } : {}),
        ...(confirmationInput || copyToOwnComputer ? { accountProofKeys: resolveAccountProofKeys(actorCredentials) } : {}),
        ...(invocation ? { invocation } : {}),
        ...installationRecipientFixture(targetKey), randomBytes: tweetnacl.randomBytes });
    const confirmationInput = targetKind === 'owned source with a changed folder' && input.source.kind === 'workspace' && input.source.checkout
      ? { ...input, source: { ...input.source, checkout: { ...input.source.checkout, rootPath: join(fixture.sourcePath, 'other') } } }
      : ownSource && !withoutConfirmation && !nativeOwnOpen ? input : undefined;
    const sealed = tokenOpen ? root : sealAtTarget(root, input, confirmationInput);
    const replaceSourceConfirmation = (signed: ReturnType<typeof ExternalActionMachineRpcExecutionV1Schema.parse>, call: {
      method: string; requestId: string; params: unknown; routing: ReturnType<typeof WorkspaceSyncSourceRoutingV1Schema.parse>;
    }) => {
      if (!preparedSync) throw new Error('Expected the prepared workspace rows');
      const changedRows = targetKind === 'owned source with changed link rows';
      const otherInput = changedRows ? input : { ...input, machineId: 'other-target' };
      const target = { kind: 'machine' as const, machineId: otherInput.machineId };
      const otherRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, binding: { ...root.binding,
        machineId: otherInput.machineId, target, requestEnvelopeDigest: signing.computeExternalActionRequestEnvelopeDigestV1({ ...envelope,
          target, input: projectNativeJsonValueForTransport(otherInput) }) } });
      const rows = changedRows ? { ...preparedSync.rows,
        workspaceRefs: preparedSync.rows.workspaceRefs.map(ref => ref.id === fixture.sourceRef.id
          ? { ...ref, label: 'A different source label' } : ref) } : preparedSync.rows;
      const confirmed = openExternalActionRequesterAccountContextV1({ authorization: sealAtTarget(otherRoot, otherInput, otherInput, rows),
        purpose: { kind: 'machine_rpc', method: `${otherInput.machineId}:${RPC_METHODS.PROJECTS_OPEN}`, params: otherInput },
        machineId: otherInput.machineId, installationId: otherRoot.binding.installationId, serverIdentityId: fixture.serverId,
        installationXWing: installationXWingFixture(targetKey.secretKey), includeInvocation: true });
      const proof = confirmed?.provenRequest.proof;
      if (!proof) throw new Error('Expected the other Open to be confirmed');
      const controller = { machineId: fixture.sourceRef.machineId, installationId: fixture.controller.installationId };
      const authorization = sealExternalActionRequesterAccountContextV1({ authorization: root, credentials,
        purpose: { kind: 'workspace_sync_prepare', controller, request: input },
        workspaceSyncRows: preparedSync.rows, forwardedWorkspaceSyncOpenProof: proof,
        ...installationRecipientFixture(parentKey), randomBytes: tweetnacl.randomBytes });
      return signSourcePacket(signed, authorization, call);
    };
    const signSourcePacket = (signed: ReturnType<typeof ExternalActionMachineRpcExecutionV1Schema.parse>, authorization: typeof root, call: {
      method: string; requestId: string; params: unknown; routing: ReturnType<typeof WorkspaceSyncSourceRoutingV1Schema.parse>;
    }) => ({ ...signed, authorization, machineSignature: signExternalActionMachineRpcRequestV1({
        authorizationToken: root.token, effectActionId: signed.effectActionId, target: signed.target, installationId: signed.installationId,
        event: SOCKET_RPC_EVENTS.CALL, method: call.method, requestId: call.requestId, params: call.params,
        requesterAccountContext: authorization.requesterAccountContext, workspaceSyncSourceRouting: call.routing,
        privateKey: targetKey.secretKey,
      }) });
    const makeReceiver = (machineId: string, installationId: string, key: typeof targetKey, credentials: StoredCredentials) =>
      new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: (message, fields) => {
        if (machineId !== fixture.sourceRef.machineId) return;
        const value = fields && typeof fields === 'object' ? fields : {};
        const error = 'error' in value ? value.error : undefined;
        sourceDiagnostics.push({ message, ...('method' in value && typeof value.method === 'string' ? { method: value.method } : {}),
          ...('outcomeCode' in value && typeof value.outcomeCode === 'string' ? { outcomeCode: value.outcomeCode } : {}),
          ...('admissionPredicate' in value && typeof value.admissionPredicate === 'string' ? { admissionPredicate: value.admissionPredicate } : {}),
          ...(error instanceof Error ? { error: error.message } : {}) });
      },
        authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId, resolveInstallationId: () => installationId,
          resolveCustodianAccountId: async () => machineId === fixture.sourceRef.machineId ? sourceCustodian : targetCustodian,
          readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
          verifyMachineAdmission: ({ callerInputAuthorization, ...admitted }) => verifyMachineRpcAdmissionCurrent({ ...admitted, privateKey: key.secretKey,
            daemonToken: credentials.token, serverHttpBaseUrl: 'https://bind-child-home.invalid',
            // Ordinary chosen-child ingress verifies its Root through the real
            // requester owner below, just as ApiMachine's admission callback.
            ...(admitted.workspaceSyncSourceRouting ? { workspaceSyncSourceReceiver: fixture.controller,
              ...(callerInputAuthorization ? { callerInputAuthorization } : {}) } : {}) }) }),
        prepareRequesterAccountContext: async args => {
          const chosen = machineId === fixture.targetChildRef.machineId;
          if (chosen) { chosenRequesterEntered = true; preparingChosenRequester = true; }
          try {
          const prepared = await requester.prepareRequesterAccountActionContext({ ...args,
          purpose: args.purpose ?? { kind: 'external_action' }, machineId, installationId, installationPrivateKey: key.secretKey,
          serverId: fixture.serverId, serverIdentityId: fixture.serverId, serverHttpBaseUrl: 'https://bind-child-home.invalid',
          ...(encryptedGuest ? { isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true } : {}),
          ownCredentials: credentials, isCurrent: args.verifyWorkspaceSyncPrepareCurrent ?? (() => execution.verifyExternalActionExecutionAuthorizationCurrent({ authorization: root,
            effectActionId: 'projects.open', target: root.binding.target, installationId, privateKey: key.secretKey,
            serverHttpBaseUrl: 'https://bind-child-home.invalid' })),
          createExecutor: admitted => executor.createCliActionExecutorFromCredentials({ credentials: admitted.credentials,
            serverId: fixture.serverId, serverApiUrl: admitted.serverHttpBaseUrl, machineId,
            externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: key.secretKey }),
          });
          if (chosen) chosenRequesterPrepared = prepared !== null;
          else sourceRequesterPrepared = prepared !== null;
          return prepared;
          } finally { if (chosen) preparingChosenRequester = false; }
        } });
    sourceReceiver = makeReceiver(fixture.sourceRef.machineId, fixture.controller.installationId, parentKey, fixture.credentials);
    if (ownSource && !copyExpected) {
      const registerSourceHandler = sourceReceiver.registerHandler.bind(sourceReceiver);
      vi.spyOn(sourceReceiver, 'registerHandler').mockImplementation((method, handler) => {
        registerSourceHandler(method, (params, context) => {
          if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN) sourceHandlerEntered = true;
          return handler(params, context);
        });
      });
    }
    const chosenTarget = makeReceiver(fixture.targetChildRef.machineId, fixture.targetChildInstallationId, targetKey, chosenCredentials);
    const targetClient = runWithServerHttpBaseUrl('https://bind-child-home.invalid', () =>
      new ApiMachineClient(chosenCredentials.token, { ...createMachine('plain'), id: fixture.targetChildRef.machineId }));
    const targetSocket = socketIo();
    Reflect.set(targetSocket, 'connected', true);
    Reflect.set(targetClient, 'socket', targetSocket);
    const operationSnapshots: import('@happier-dev/protocol/actions').ActionOperationSnapshotV1[] = [];
    const openOperations = createHostActionOperationRuntime({ serverId: fixture.serverId,
      machineId: fixture.targetChildRef.machineId, resolveAccountId: async () => 'project-owner',
      generateOperationId: () => 'source-refused-open',
      publishSnapshot: snapshot => { operationSnapshots.push(snapshot); } });
    for (const [rpc, machineId, credentials, adapter] of [
      [sourceReceiver, fixture.sourceRef.machineId, fixture.credentials, fixture.parent.handoffAdapter],
      [chosenTarget, fixture.targetChildRef.machineId, chosenCredentials, fixture.targetChild!.handoffAdapter],
    ] as const) projectRpc.registerProjectOpenRpcHandlers(rpc, { serverId: fixture.serverId, machineId,
      ...(targetKind === 'source admission refused' && machineId === fixture.targetChildRef.machineId
        ? { observeExecution: openOperations.observeExecution } : {}), runtime: {
      serverId: fixture.serverId, machineId, serverHttpBaseUrl: 'https://bind-child-home.invalid',
      accountId: machineId === fixture.sourceRef.machineId ? sourceCustodian : targetCustodian, readCredentials: async () => credentials,
      ...(encryptedGuest ? { readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' as const } }) } : {}),
      workspaceSyncAdapter: adapter, requesterMachineRpcSigning: { installationId: machineId === fixture.sourceRef.machineId
        ? fixture.controller.installationId : fixture.targetChildInstallationId, privateKey: machineId === fixture.sourceRef.machineId
        ? parentKey.secretKey : targetKey.secretKey },
      ...(machineId === fixture.targetChildRef.machineId ? { callWorkspaceSource: async request => {
        try {
          materialization = await targetClient.callWorkspaceSyncProjectSource({ ...request, credentials: chosenCredentials });
          return materialization;
        } catch (error) {
          const { parseActionExecuteFailure } = await import('@happier-dev/protocol/actions/actionExecutionResult');
          const failure = parseActionExecuteFailure(error);
          sourceDiagnostics.push({ message: 'source transport did not return',
            error: JSON.stringify(failure?.failureCause ?? (error instanceof Error ? error.message : String(error))) });
          throw error;
        }
      } } : {}),
    } });
    const machineAdmission = { actorAccountId: 'project-owner', custodianAccountId: targetCustodian,
      machineId: fixture.targetChildRef.machineId, installationId: fixture.targetChildInstallationId,
      role: targetCustodian === 'project-owner' ? 'manage' as const : 'use' as const, encryptionMode: 'plain' as const };
    const response = await (async () => {
      if (!tokenOpen) return chosenTarget.handleRequest({ method: publicMethod, requestId: 'public-project-transport', params: input,
        originalActionEnvelope: envelope, callerInputAuthorization: sealed, callerAuthority, machineAdmission,
        sessionActionOrigin: root.binding.sessionActionOrigin });
      const signal = new AbortController().signal;
      const current = async () => execution.verifyExternalActionExecutionAuthorizationCurrent({ authorization: root,
        effectActionId: 'projects.open', target: root.binding.target, installationId: fixture.targetChildInstallationId,
        privateKey: targetKey.secretKey, serverHttpBaseUrl: 'https://bind-child-home.invalid' });
      expect(await current()).toBe(true);
      const projected = await execution.projectExternalActionRequesterHttpAuthorization({ authorization: root,
        serverId: fixture.serverId, serverIdentityId: fixture.serverId, serverHttpBaseUrl: 'https://bind-child-home.invalid',
        target: root.binding.target, installationId: fixture.targetChildInstallationId, privateKey: targetKey.secretKey,
        rootAdmitted: true, resolvedTargetAdmitted: true, isCurrent: current, signal });
      if (!projected || !actorCredentials.encryption) throw new Error('Expected the admitted token and its opened Account');
      // Start at the installed Action ingress's handoff after opening the request.
      const authorization = Object.defineProperties({ ...projected }, Object.getOwnPropertyDescriptors(projected));
      const admitted = await requester.prepareApiTokenDeploymentAccountProjection(authorization, signal,
        tokenMetadataOnly ? { metadataOnly: true }
          : { openedOwnAccountRoot: { encryption: actorCredentials.encryption } });
      if (!admitted) throw new Error('Expected the requester Account projection');
      onTestFinished(admitted.dispose);
      if (tokenMetadataOnly) {
        const projectedOpen = await requester.projectInstalledProjectOpenAuthorization({
          authorization, admission: machineAdmission, installedAccountId: 'project-owner',
          readCredentials: async () => { throw new Error('Project metadata does not open installed Account credentials'); },
          signal,
        });
        expect(projectedOpen.requesterAccountProjection?.projectAccountRowCipher?.seal).toBeUndefined();
        expect(projectedOpen.requesterAccountProjection?.sealRequesterAccountContext).toBeUndefined();
        return;
      }
      const context = { signal, callerAuthority, machineAdmission, verifyMachineAdmissionCurrent: current,
        callerInputAuthorization: authorization, originalActionEnvelope: envelope,
        callerInputConstraints: { models: tokenPrincipal.grant.models, permissionModes: tokenPrincipal.grant.permissionModes } };
      return chosenTarget.invokeLocal(RPC_METHODS.PROJECTS_OPEN, input, { signal, admissionResult: { ok: true },
        localActionContext: { ...context, authority: callerAuthority, externalActionExecutionAuthorization: authorization },
        rpcContext: context });
    })();
    if (tokenMetadataOnly) {
      expect(signedProjectOrganizationWrites).toBe(0);
      expect(sourcePacketReceived).toBe(false);
      await expect(readFile(join(fixture.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    if (refuseSignIn) {
      expect(response).toMatchObject({ kind: 'refused', code: 'credential_scope_denied', effectAttempted: false });
      expect(sourcePacketReceived).toBe(false);
      await expect(readFile(join(fixture.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    if (refusedDestination) {
      expect(response).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
      expect(chosenRequesterPrepared).toBe(false);
      expect(sourcePacketReceived).toBe(false);
      await expect(readFile(join(fixture.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    if (!tokenOpen) expect(chosenRequesterPrepared, JSON.stringify({ response, forbiddenParentReads,
      chosenRequesterEntered, requesterAdmissionReads })).toBe(true);
    if (targetKind === 'source admission refused') {
      expect(sourceAdmissionRefused).toBe(true);
      expect(sourcePacketReceived).toBe(false);
      expect(response).toMatchObject({ kind: 'refused', code: 'peer_unavailable', effectAttempted: false });
      expect(operationSnapshots.at(-1)).toMatchObject({ operationId: 'source-refused-open', state: 'failed',
        cancellation: 'unsupported', error: { errorCode: 'peer_unavailable', effectAttempted: false } });
      expect(custodianProjectRowMutationRequests).toBe(0);
      await expect(readFile(join(fixture.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    expect(sourcePacketReceived, JSON.stringify({ response, forbiddenParentReads, sourceDiagnostics,
      settlements: settlementLog.mock.calls.filter(([message]) => message === '[Project Open] Settlement failed') })).toBe(true);
    expect(sourceHomeVerified, JSON.stringify({ response, sourceDiagnostics, materialization })).toBe(true);
    expect(custodianProjectRowMutationRequests, JSON.stringify({ response, sourceDiagnostics, custodianMutationDiagnostics,
      target: targetTransport?.observed.rpcDiagnostics })).toBe(0);
    expect(forbiddenParentReads, JSON.stringify({ response, sourceDiagnostics,
      phaseOutcomes: targetTransport?.observed.phaseOutcomes })).toEqual([]);
    if (ownSource && !copyExpected) {
      expect(sourceHandlerEntered, JSON.stringify({ response, sourceDiagnostics })).toBe(false);
      expect(response, JSON.stringify({ response, sourceDiagnostics })).toMatchObject({
        kind: 'refused', effectAttempted: false,
        failureCause: { errorCode: 'account_key_proof_required' },
      });
      expect(sourceRequesterPrepared).toBe(false);
      expect(sourceDiagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
        outcomeCode: 'account_key_proof_required',
      })]));
      expect(targetTransport?.observed.phaseOutcomes).toEqual([]);
      await expect(readFile(join(fixture.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    if (encryptedGuest && !copyExpected) {
      // This installed fixture has no native member on the chosen computer.
      // Its target authority can refuse the folder after SOURCE admits the
      // request, and the requester's staged link must stay disabled.
      expect(materialization, JSON.stringify({ response, sourceDiagnostics, target: targetTransport?.observed.rpcDiagnostics,
        phaseOutcomes: targetTransport?.observed.phaseOutcomes,
        settlementDiagnostics: settlementLog.mock.calls.filter(([message]) => message === '[Project Open] Source Sync settlement failed') }))
        .toMatchObject({ kind: 'refused', code: 'workspace_sync_child_unavailable' });
      expect(response).toMatchObject({ kind: 'refused', code: 'workspace_sync_child_unavailable' });
      expect(targetTransport?.observed.phaseOutcomes).toEqual([
        expect.objectContaining({ phase: 'prepare', error: 'The qualified Project target Workspace is unavailable' }),
        expect.objectContaining({ phase: 'release', result: { ok: true, released: false } }),
      ]);
      const stagedLink = actorRows.find(row => row.key.kind === 'relationship-graph');
      expect(stagedLink?.content && actorCipher.open(stagedLink.key, stagedLink.content).value).toMatchObject({
        relationships: [{ relationshipId: root.binding.workspaceSyncAdmission!.relationshipId, enabled: false }],
      });
      await expect(readFile(join(fixture.targetPath, 'payload.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    expect(materialization, JSON.stringify({ response, sourceDiagnostics, target: targetTransport?.observed.rpcDiagnostics,
      phaseOutcomes: targetTransport?.observed.phaseOutcomes,
      settlementDiagnostics: settlementLog.mock.calls.filter(([message]) => message === '[Project Open] Source Sync settlement failed') })).toMatchObject({ kind: 'materialized' });
    expect(response).toMatchObject({ kind: 'opened', workspace: { machineId: fixture.targetChildRef.machineId, rootPath: fixture.targetPath } });
    expect(targetTransport?.observed.releaseReasons).toEqual([copyExpected && !oneTimeCopy ? 'relationship_committed' : 'copy_committed']);
    expect(await readFile(join(fixture.targetPath, 'payload.txt'), 'utf8')).toBe('before quiesce');
    if (tokenOpen) {
      const row = actorRows.find(row => row.key.kind === 'project-organization');
      expect(signedProjectOrganizationWrites).toBeGreaterThan(0);
      expect(row?.content && actorCipher.open(row.key, row.content).value).toMatchObject({ hidden: false });
    }
    if (!copyExpected) {
      for (const probe of [fixture.probeSource, fixture.probeTarget]) {
        const loan = await probe();
        expect(loan).not.toHaveProperty('kind');
        if (!('kind' in loan)) await loan.release();
      }
    }
    expect(forbiddenParentReads).toEqual([]);
    expect(await readFile(join(fixture.sourcePath, 'payload.txt'), 'utf8')).toBe('before quiesce');

    if (cliOpen) {
      const relationshipId = root.binding.workspaceSyncAdmission!.relationshipId;
      expect(fixture.parent.handoffAdapter.resolvePrivateExecution?.({ relationshipId })).not.toBeNull();
      sourceRestarting = true;
      await targetTransport!.withInstalledMachine(fixture.sourceRef.machineId, async () => {
        await fixture.restartSourceParent();
        await fixture.settleProjects(fixture.sourceRef.machineId);
        await writeFile(join(fixture.sourcePath, 'payload.txt'), 'edited after restart');
        await fixture.parentManagedWorkspaceSync.flush(relationshipId);
        expect(await readFile(join(fixture.targetPath, 'payload.txt'), 'utf8')).toBe('edited after restart');
        expect((await fixture.parentManagedWorkspaceSync.listRelationships({})).relationships).toContainEqual(
          expect.objectContaining({ definition: expect.objectContaining({ relationshipId }),
            status: expect.objectContaining({ state: 'watching' }) }));
      });
    }
  });

  it('refuses an owned child Session handoff before quiescence when Home cannot admit it', async () => {
    const priorIdentity = identityStore.identity;
    const key = installationKeyPairFixture();
    identityStore.identity = { version: 1, installationId: 'child-installation', createdAt: 1,
      publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url') };
    onTestFinished(() => { identityStore.identity = priorIdentity; vi.unstubAllGlobals(); });
    const sessionId = 'owned-child-session';
    const sessionResponse = V2SessionByIdResponseSchema.parse({ session: {
      id: sessionId, seq: 0, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
      encryptionMode: 'plain', dataEncryptionKey: null, metadataVersion: 1, metadataLayoutVersion: 1,
      metadata: JSON.stringify({ v: 1 }), share: null,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: { machineId: 'source-child', path: '/child/custom' } }),
      agentState: null, agentStateVersion: 1,
    } });
    let readSourceSession = false;
    const ownedHomeId = 'srv_owned_child_home';
    installWorkspaceHomeFeaturesBoundary(ownedHomeId);
    const fixture = await composeBindChildSourcePhaseTestRuntime({ socketIo, serverId: ownedHomeId,
      homeTarget: resolveHomeTargetFromDescriptor({ authority: 'saved_profile',
        profile: { id: configuration.activeServerId, serverUrl: 'https://owned-session-home.invalid', webappUrl: 'https://owned-session-home.invalid' },
        descriptor: { v: 1, homeServerIdentityId: ownedHomeId, canonicalServerUrl: 'https://owned-session-home.invalid', revision: 1,
          endpoints: [{ kind: 'https', url: 'https://owned-session-home.invalid' }] } }),
      readAdditionalHttpResponse: async url => {
        if (url.endsWith(`/v2/sessions/${sessionId}`)) { readSourceSession = true; return { status: 200, data: sessionResponse }; }
        if (url.endsWith('/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        return undefined;
      },
      readAdditionalHttpPostResponse: async (url, raw) => {
        if (!url.endsWith('/machines/source-child/admission/verify')) return undefined;
        const body = raw as { context: import('@happier-dev/protocol/socketRpc').SocketRpcMachineAdmissionContextV1;
          method: string; proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
        expect(verifyMachineInstallationProof({ payload: { version: 1, machineId: 'source-child', installationId: 'child-installation',
          accountId: 'owner', rpcAdmission: { context: body.context, method: body.method } }, proof: body.proof, publicKey: key.publicKey })).toBe(true);
        // The predecessor has no admission/verify owner. Exercise the real public verifier's HTTP404 refusal.
        return { status: 404, data: {} };
      },
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: fixture.managedChild.homeId } } })));
    const coordinate = createTrackedSessionHandoffCoordinator({ expectedAccountServerId: fixture.serverId,
      readCredentials: async () => fixture.credentials, workspaceSyncAdapter: fixture.child.handoffAdapter });
    const source = new RpcHandlerManager({ scopePrefix: fixture.childRef.machineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: received => authorizeMachineRpcRequest(received, { machineId: fixture.childRef.machineId,
        resolveInstallationId: () => fixture.childInstallationId, resolveCustodianAccountId: async () => 'owner',
        verifyMachineAdmission: received => verifyMachineRpcAdmissionCurrent({ ...received, privateKey: key.secretKey,
          daemonToken: fixture.credentials.token, serverHttpBaseUrl: 'https://owned-session-home.invalid' }) }) });
    await withTempDir('happier-owned-child-session-handoff-', async activeServerDir => {
      // Session stop is the native process boundary; the real Agent exporter remains installed and unreachable on refusal.
      const stopSession = vi.fn(async () => 'failed' as const);
      registerMachineSessionHandoffRpcHandlers({ rpcHandlerManager: source, coordinateSessionHandoff: coordinate,
        runtimeConfig: { activeServerDir }, stopSessionForHandoff: stopSession });
      const request = SessionHandoffStartRequestSchema.parse({ sessionId, sourceMachineId: fixture.childRef.machineId,
        targetMachineId: fixture.targetRef.machineId, targetPath: fixture.targetRef.rootPath, accountServerId: fixture.serverId,
        sessionStorageMode: 'persisted', preferredTransportStrategies: ['server_routed_stream'], workspaceAction: fixture.prepareInput.action });
      const response = await source.handleRequest({ method: `${fixture.childRef.machineId}:${RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3}`,
        requestId: 'owned-child-old-home', params: request, callerAuthority: 'present_user',
        machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: fixture.childRef.machineId,
          installationId: fixture.childInstallationId, role: 'manage', encryptionMode: 'plain' } });
      expect(response).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(readSourceSession).toBe(false);
      expect(stopSession).not.toHaveBeenCalled();
      expect(await readFile(join(fixture.sourcePath, 'payload.txt'), 'utf8')).toBe('before quiesce');
      for (const probe of [fixture.probeSource, fixture.probeTarget]) {
        const loan = await probe();
        expect(loan).not.toHaveProperty('kind');
        if (!('kind' in loan)) await loan.release();
      }
    });
  });
  it.each(['same-home', 'foreign-home'] as const)('keeps daemon-local profile qualifiers separate from the verified physical Home: %s', async scenario => {
    await withTempDir('happier-workspace-guest-profile-', async homeDir => {
      const environment = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
      const priorIdentity = identityStore.identity;
      const key = installationKeyPairFixture();
      const homeId = 'srv_immutable_physical_home';
      const guestProfileId = 'guest-local-profile';
      const homeUrl = 'https://physical-home.invalid';
      environment.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: guestProfileId,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      identityStore.identity = { version: 1, installationId: 'target-child-installation', createdAt: 1,
        publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url') };
      let restoreApiSpy: (() => void) | undefined;
      const parentBearers: unknown[] = [];
      let refuseParent = false;
      let emitted = false;
      const get = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 },
          statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
        parentBearers.push(readHttpHeaders(options?.headers).get('Authorization'));
        if (refuseParent) throw Object.assign(new Error('Physical Machine authorization revoked'), {
          isAxiosError: true, response: { status: 401 },
        });
        return { status: 200, data: { machine: { id: 'physical-parent', active: true, installationId: 'parent-installation',
          dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadata: null, metadataVersion: 0,
          daemonState: null, daemonStateVersion: 0, devcontainerChild: null } },
          statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
      });
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
        expect(String(url)).toContain('/v1/machines/target-child/admission/verify');
        const body = raw as { context: import('@happier-dev/protocol/socketRpc').SocketRpcMachineAdmissionContextV1; method: string;
          proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
        expect(verifyMachineInstallationProof({ payload: { version: 1, machineId: 'target-child', installationId: 'target-child-installation',
          accountId: 'owner', rpcAdmission: { context: body.context, method: body.method } }, proof: body.proof, publicKey: key.publicKey })).toBe(true);
        return { status: 200, data: { v: 1, ok: true }, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
      });
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: scenario === 'same-home' ? homeId : 'srv_foreign_immutable_home' } } })));
      try {
        await setServerProfileEndpointsById({ id: guestProfileId, serverUrl: homeUrl, webappUrl: homeUrl, use: true });
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: guestProfileId, observation: 'exact',
          descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: homeUrl, revision: 1,
            endpoints: [{ kind: 'https', url: homeUrl }] } });
        reloadConfiguration();
        const guestHome = await resolveCliHomeTarget({ kind: 'saved_profile', profileRef: guestProfileId });
        expect(guestHome).toMatchObject({ profileId: guestProfileId, homeServerIdentityId: homeId });
        const credentials = { token: [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
          Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url'), 'fixture-signature'].join('.'), encryption: null };
        let activeCredentials = credentials;
        const { ApiClient } = await import('./api');
        const createApi = vi.spyOn(ApiClient, 'create');
        restoreApiSpy = () => createApi.mockRestore();
        const ownedApi = await ApiClient.create(credentials);
        const client = await ownedApi.machineSyncClient({ ...createMachine('plain'), id: 'target-child' });
        const qualifier = homeId;
        const request = HandoffTargetReplacementPreflightV1Schema.parse({ v: 1, operationId: 'profile-preflight', serverId: qualifier,
          machineId: 'target-child', targetPath: '/child/workspace' });
        const routing = { v: 1, phase: 'preflight', operationId: request.operationId, accountServerId: qualifier,
          targetMachineId: request.machineId, targetRootPath: request.targetPath } satisfies Omit<WorkspaceSyncTargetRoutingV1, 'targetContext'>;
        const content = { mode: 'plain' as const };
        Reflect.set(client, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, raw) => {
          if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) throw new Error('Missing qualified TARGET request');
          expect(raw.method).toBe(`physical-parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`);
          const decoded = await socketRpcCodec.decodeRequestParams(content, raw.params, raw.method);
          expect(decoded.params).toEqual(request);
          expect(raw).toMatchObject({ workspaceSyncTargetRouting: { accountServerId: qualifier, targetMachineId: 'target-child' } });
          emitted = true;
          return { ok: true, result: await socketRpcCodec.encodeResponse(content, { type: 'not_required' }, decoded.callId) };
        } }));
        const admission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'target-child',
          installationId: 'target-child-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
        const target = new RpcHandlerManager({ scopePrefix: 'target-child', encryptionMode: 'plain', logger: () => {},
          authorizeRequest: received => authorizeMachineRpcRequest(received, { machineId: 'target-child',
            resolveInstallationId: () => 'target-child-installation', resolveCustodianAccountId: async () => 'owner',
            resolveHomeServerIdentityId: async () => homeId,
            verifyMachineAdmission: received => verifyMachineRpcAdmissionCurrent({ ...received, privateKey: key.secretKey,
              daemonToken: credentials.token, serverHttpBaseUrl: homeUrl }) }) });
        target.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, async (_raw, received) =>
          await client.callWorkspaceSyncTargetPhase({ machineId: 'physical-parent', credentials: activeCredentials, request, routing,
            method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT,
            context: buildActionExecutorContextForRpc({ ...received, serverId: qualifier }) }));
        const invoke = () => target.handleRequest({ method: `target-child:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`,
          params: request, machineAdmission: admission, callerAuthority: 'present_user' });
        if (scenario === 'same-home') {
          await expect(invoke()).resolves.toEqual({ type: 'not_required' });
          await expect(invoke()).resolves.toEqual({ type: 'not_required' });
          expect(emitted).toBe(true);
          expect(createApi).toHaveBeenCalledOnce();
          const originalBearer = 'Bearer ' + credentials.token;
          expect(parentBearers).toEqual([originalBearer, originalBearer]);
          activeCredentials = { ...credentials, token: credentials.token.replace('fixture-signature', 'rotated-signature') };
          const rotatedBearer = 'Bearer ' + activeCredentials.token;
          await expect(invoke()).resolves.toEqual({ type: 'not_required' });
          expect(createApi).toHaveBeenCalledTimes(2);
          expect(parentBearers.at(-1)).toBe(rotatedBearer);

          refuseParent = true;
          emitted = false;
          await expect(invoke()).resolves.toMatchObject({ error: expect.any(String) });
          expect(parentBearers.slice(2)).toEqual([rotatedBearer, rotatedBearer]);
          expect(emitted).toBe(false);
        } else {
          await expect(invoke()).resolves.toMatchObject({ error: 'Workspace source authority is unavailable' });
          expect(parentBearers).toEqual([]);
          expect(emitted).toBe(false);
        }
      } finally {
        restoreApiSpy?.();
        get.mockRestore(); post.mockRestore(); vi.unstubAllGlobals(); identityStore.identity = priorIdentity;
        environment.restore(); reloadConfiguration();
      }
    });
  });

  it.each(['owner', 'company'])('uses the installed target child socket and %s controller codec without borrowing source Session hosting', async parentAccountId => {
    installWorkspaceHomeFeaturesBoundary(workspaceTransportHomeId);
    const key = installationKeyPairFixture();
    const parentKey = installationKeyPairFixture();
    const parentIdentity = { version: 1 as const, installationId: 'parent-installation', createdAt: 1,
      publicKey: Buffer.from(parentKey.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(parentKey.secretKey).toString('base64url') };
    const priorIdentity = identityStore.identity;
    identityStore.identity = { version: 1, installationId: 'target-child-installation', createdAt: 1,
      publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url') };
    const childIdentity = identityStore.identity;
    const { installationMlDsa65PublicKey, ...recipient } = installationKeysAnswerFixture(parentIdentity, parentIdentity.installationId);
    const physicalEndpoint = { machineId: 'parent', installationId: parentIdentity.installationId, installationMlDsa65PublicKey, recipient };
    const credentials = { token: [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url'), 'fixture-signature'].join('.'), encryption: null };
    const client = new ApiMachineClient(credentials.token, { ...createMachine('plain'), id: 'target-child' });
    const admission = { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'target-child',
      installationId: 'target-child-installation', role: 'use' as const, encryptionMode: 'plain' as const };
    const request = HandoffTargetReplacementPreflightV1Schema.parse({ v: 1, operationId: 'move-target', serverId: workspaceTransportHomeId,
      machineId: 'target-child', targetPath: '/child/workspace' });
    const routing = { v: 1, phase: 'preflight', operationId: request.operationId, accountServerId: request.serverId,
      targetMachineId: request.machineId, targetRootPath: request.targetPath } satisfies Omit<WorkspaceSyncTargetRoutingV1, 'targetContext'>;
    const receiver = new RpcHandlerManager({ scopePrefix: 'parent', localMachineId: 'parent',
      encryptionKey: new Uint8Array(32).fill(19), encryptionVariant: 'dataKey', logger: () => {},
      authorizeRequest: received => authorizeMachineRpcRequest(received, { machineId: 'parent',
        resolveInstallationId: () => parentIdentity.installationId, resolveCustodianAccountId: async () => parentAccountId,
        verifyMachineAdmission: received => verifyMachineRpcAdmissionCurrent({ ...received, privateKey: parentKey.secretKey,
          workspaceSyncTargetReceiver: { machineId: 'parent', installationId: parentIdentity.installationId, accountId: parentAccountId },
          daemonToken: 'parent-token', serverHttpBaseUrl: 'https://home.invalid' }) }) });
    let refuseTarget = false;
    receiver.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, async (raw, context) => {
      expect(raw).toEqual(request);
      expect(context?.machineAdmission).toEqual(admission);
      if (refuseTarget) throw new RpcError('The chosen child target root is unavailable', 'workspace_sync_child_unavailable');
      return { type: 'not_required' };
    });
    let emitted = false;
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, raw) => {
      if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) throw new Error('Missing TARGET socket request');
      expect(raw.method).toBe(`parent:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`);
      expect(raw).toMatchObject({ workspaceSyncTargetRouting: { v: 1, phase: 'preflight', operationId: 'move-target',
        accountServerId: workspaceTransportHomeId, targetMachineId: 'target-child',
        targetContext: { machineAdmission: admission, callerAuthority: 'present_user' } } });
      expect(raw).not.toHaveProperty('authorization');
      expect(raw).not.toHaveProperty('sessionActionOrigin');
      expect(raw).not.toHaveProperty('machineAdmission');
      emitted = true;
      identityStore.identity = parentIdentity;
      try { return { ok: true, result: await receiver.handleRequest({ ...raw, method: raw.method, machineAdmission: admission,
        callerAuthority: 'present_user' }) }; }
      finally { identityStore.identity = childIdentity; }
    } });
    Reflect.set(client, 'socket', socket);
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => { throw new Error('No general parent Machine codec'); });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      const receivingParent = String(url).includes('/parent/');
      expect(String(url)).toContain(`/v1/machines/${receivingParent ? 'parent' : 'target-child'}/admission/verify`);
      const body = raw as { context: typeof admission; method: string; proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      expect(body.context).toEqual(admission);
      expect(verifyMachineInstallationProof({ payload: { version: 1, machineId: receivingParent ? 'parent' : 'target-child',
        installationId: receivingParent ? parentIdentity.installationId : 'target-child-installation', accountId: receivingParent ? parentAccountId : 'owner',
        rpcAdmission: { context: body.context, method: body.method,
          ...('workspaceSyncTargetRouting' in body ? { workspaceSyncTargetRouting: WorkspaceSyncTargetRoutingV1Schema.parse(body.workspaceSyncTargetRouting) } : {}) } },
        proof: body.proof, publicKey: receivingParent ? parentKey.publicKey : key.publicKey })).toBe(true);
      const current = !receivingParent || 'workspaceSyncTargetRouting' in body
        && WorkspaceSyncTargetRoutingV1Schema.parse(body.workspaceSyncTargetRouting).targetRootPath === request.targetPath;
      return { status: current ? 200 : 403, data: { v: 1, ok: current }, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() } };
    });
    const target = new RpcHandlerManager({ scopePrefix: 'target-child', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: received => authorizeMachineRpcRequest(received, { machineId: 'target-child',
        resolveInstallationId: () => childIdentity.installationId, resolveCustodianAccountId: async () => 'owner',
        resolveHomeServerIdentityId: async () => workspaceTransportHomeId,
        verifyMachineAdmission: received => verifyMachineRpcAdmissionCurrent({ ...received, privateKey: key.secretKey,
          daemonToken: credentials.token, serverHttpBaseUrl: 'https://home.invalid' }) }) });
    target.registerHandler(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, async (_raw, received) => {
      const context = buildActionExecutorContextForRpc({ ...received, serverId: workspaceTransportHomeId });
      await expect(client.callWorkspaceSyncTargetPhase({ machineId: 'parent', physicalEndpoint, credentials, context,
        request: { ...request, targetPath: '/unrelated' }, routing: { ...routing, targetRootPath: '/unrelated' },
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT })).rejects.toBeDefined();
      return await client.callWorkspaceSyncTargetPhase({ machineId: 'parent', physicalEndpoint, credentials, context, request,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT,
        routing, signal: received?.signal });
    });
    try {
      // The requester's own native Account Action re-enters D's actual Home
      // admission before reaching its separate physical controller.
      await expect(target.invokeLocal(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, request, {
        rpcContext: { machineAdmission: admission, callerAuthority: 'present_user',
          verifyMachineAdmissionCurrent: () => verifyMachineRpcAdmissionCurrent({ context: admission,
            method: `target-child:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`,
            privateKey: key.secretKey, daemonToken: credentials.token, serverHttpBaseUrl: 'https://home.invalid' }) } }))
        .resolves.toEqual({ type: 'not_required' });
      expect(emitted).toBe(true);
      refuseTarget = true;
      await expect(target.invokeLocal(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, request, {
        rpcContext: { machineAdmission: admission, callerAuthority: 'present_user',
          verifyMachineAdmissionCurrent: () => verifyMachineRpcAdmissionCurrent({ context: admission,
            method: `target-child:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT}`,
            privateKey: key.secretKey, daemonToken: credentials.token, serverHttpBaseUrl: 'https://home.invalid' }) } }))
        .rejects.toMatchObject({ rpcErrorCode: 'workspace_sync_child_unavailable' });
    } finally { get.mockRestore(); post.mockRestore(); vi.unstubAllGlobals(); identityStore.identity = priorIdentity; }
  });

  it.each([
    { kind: 'shared-api-without-isolation', targetAccountId: 'target-owner', sourceAccountId: 'source-owner', parentAccountId: 'target-owner', callerAuthority: 'account_automation' },
    { kind: 'requester-owned', targetAccountId: 'borrower', sourceAccountId: 'borrower', parentAccountId: 'company', callerAuthority: 'present_user' },
  ] as const)('admits the requester-owned TARGET hop and refuses a borrowed child without isolation ($kind)', async ({ kind, targetAccountId, sourceAccountId, parentAccountId, callerAuthority }) => {
    installWorkspaceHomeFeaturesBoundary(workspaceTransportHomeId);
    const child = installationKeyPairFixture();
    const parent = installationKeyPairFixture();
    const priorIdentity = identityStore.identity;
    const childIdentity = { version: 1 as const, installationId: 'chosen-child-installation', createdAt: 1,
      publicKey: Buffer.from(child.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(child.secretKey).toString('base64url') };
    const parentIdentity = { version: 1 as const, installationId: 'target-parent-installation', createdAt: 1,
      publicKey: Buffer.from(parent.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(parent.secretKey).toString('base64url') };
    identityStore.identity = childIdentity;
    const credentials = { token: [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: targetAccountId })).toString('base64url'), 'fixture-signature'].join('.'), encryption: null };
    const sourceAdmission = { actorAccountId: 'borrower', custodianAccountId: sourceAccountId, machineId: 'source-child',
      installationId: 'source-child-installation', role: 'use' as const, encryptionMode: kind === 'requester-owned' ? 'plain' as const : 'e2ee' as const };
    const targetAdmission = { ...sourceAdmission, custodianAccountId: targetAccountId, machineId: 'chosen-child',
      installationId: childIdentity.installationId };
    const constraints = kind === 'shared-api-without-isolation' ? { models: null, permissionModes: null } : undefined;
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-issued-joint-target-boundary', binding: {
      accountId: 'borrower', ...(kind === 'requester-owned'
        ? { authentication: { kind: 'account', tokenEpoch: 7 }, accountEncryptionMode: 'plain' }
        : { principalId: 'borrower', credentialId: 'pat', grant: API_TOKEN_FULL_GRANT_V1 }),
      custodianAccountId: sourceAdmission.custodianAccountId, serverIdentityId: workspaceTransportHomeId,
      machineId: sourceAdmission.machineId, installationId: sourceAdmission.installationId,
      actionId: 'session.handoff', requestId: 'joint-target-operation', requestEnvelopeDigest: 'A'.repeat(43),
      target: { kind: 'machine', machineId: sourceAdmission.machineId }, handoffAdmission: { sessionId: 'source-session',
        sourceMachineId: sourceAdmission.machineId, sourceInstallationId: sourceAdmission.installationId,
        targetMachineId: targetAdmission.machineId, targetInstallationId: targetAdmission.installationId },
    } });
    const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse({ v: 1,
      sourceWriter: { machineId: 'physical-source-parent', installationId: 'physical-source-installation' },
      source: { v: 1, phase: 'prepare', operationId: root.binding.requestId, accountServerId: workspaceTransportHomeId,
        sourceMachineId: sourceAdmission.machineId, sourceRootPath: '/source/workspace', sourceSessionId: 'source-session',
        sourceContext: { machineAdmission: sourceAdmission, callerAuthority,
          ...(constraints ? { callerInputConstraints: constraints } : {}), workspaceWrites: 'allow' } },
      target: { v: 1, phase: 'preflight', operationId: root.binding.requestId, accountServerId: workspaceTransportHomeId,
        targetMachineId: targetAdmission.machineId, targetRootPath: '/chosen/workspace' },
    });
    const targetRouting = WorkspaceSyncTargetRoutingV1Schema.parse({ ...routing.target,
      targetContext: { machineAdmission: targetAdmission, callerAuthority,
        ...(constraints ? { callerInputConstraints: constraints } : {}), workspaceWrites: 'allow' } });
    const physicalEndpoint = { machineId: 'target-parent', installationId: parentIdentity.installationId,
      installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(parentIdentity) };
    const { installationMlDsa65PublicKey: _publicKey, ...destinationRecipient } = installationKeysAnswerFixture(parentIdentity, parentIdentity.installationId);
    const request = HandoffTargetReplacementPreflightV1Schema.parse({ v: 1, operationId: root.binding.requestId,
      serverId: workspaceTransportHomeId, machineId: targetAdmission.machineId, targetPath: routing.target.targetRootPath });
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT;
    let forwarded = false;
    let physicalReceiverReached = false;
    // This is an already-verified Home response vector, not evidence that the
    // issuer grants this purpose. The real issuer has its own server tests.
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
      const body = raw as { context: typeof targetAdmission; method: string;
        callerInputAuthorization: typeof root; workspaceSyncSourceWriterTargetRouting: typeof routing;
        workspaceSyncTargetRouting?: typeof targetRouting; proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      const receivingParent = String(url).includes('/target-parent/');
      const signer = receivingParent ? { machineId: physicalEndpoint.machineId, installationId: parentIdentity.installationId }
        : { machineId: targetAdmission.machineId, installationId: childIdentity.installationId };
      expect(body.context).toEqual(targetAdmission);
      expect(body.callerInputAuthorization).toEqual(root);
      expect(body.workspaceSyncSourceWriterTargetRouting).toEqual(routing);
      expect(verifyMachineInstallationProof({ payload: { version: 1, ...signer, accountId: receivingParent ? parentAccountId : targetAccountId, rpcAdmission: {
        context: body.context, method: body.method, callerInputAuthorization: root,
        workspaceSyncSourceWriterTargetRouting: routing,
        ...(body.workspaceSyncTargetRouting ? { workspaceSyncTargetRouting: body.workspaceSyncTargetRouting } : {}),
      } }, proof: body.proof, publicKey: receivingParent ? parent.publicKey : child.publicKey })).toBe(true);
      if (receivingParent || body.method === `${physicalEndpoint.machineId}:${method}`) {
        expect(body.workspaceSyncTargetRouting).toEqual(targetRouting);
      }
      return { status: 200, data: { v: 1, ok: true, destinationInstallation: physicalEndpoint, destinationRecipient } };
    });
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
      throw new Error('A chosen TARGET child must not borrow the physical parent Account codec');
    });
    const receiver = new RpcHandlerManager({ scopePrefix: physicalEndpoint.machineId, localMachineId: physicalEndpoint.machineId,
      encryptionKey: new Uint8Array(32).fill(19), encryptionVariant: 'dataKey', logger: () => {},
      authorizeRequest: received => authorizeMachineRpcRequest(received, { machineId: physicalEndpoint.machineId,
        resolveInstallationId: () => parentIdentity.installationId, resolveCustodianAccountId: async () => parentAccountId,
        verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: parent.secretKey,
          workspaceSyncTargetReceiver: { machineId: physicalEndpoint.machineId, installationId: parentIdentity.installationId, accountId: parentAccountId },
          daemonToken: credentials.token, serverHttpBaseUrl: 'https://home.invalid' }) }) });
    receiver.registerHandler(method, async (params, context) => {
      expect(params).toEqual(request);
      expect(context).toMatchObject({ machineAdmission: targetAdmission, callerInputAuthorization: root,
        workspaceSyncSourceWriterTargetRouting: routing, workspaceSyncTargetRouting: targetRouting });
      physicalReceiverReached = true;
      // The API sender must publish the independently verified recipient; the
      // endpoint cannot be guessed from an untrusted handler result.
      return { type: 'not_required' };
    });
    const client = new ApiMachineClient(credentials.token, { ...createMachine('plain'), id: targetAdmission.machineId });
    Reflect.set(client, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, raw) => {
      if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string'
        || !('params' in raw) || !('requestId' in raw) || typeof raw.requestId !== 'string'
        || !('externalActionExecution' in raw)) throw new Error('The actual installed child did not sign its TARGET hop');
      expect(raw.method).toBe(`${physicalEndpoint.machineId}:${method}`);
      expect(raw).toMatchObject({ workspaceSyncSourceWriterTargetRouting: routing, workspaceSyncTargetRouting: targetRouting });
      const execution = ExternalActionMachineRpcExecutionV1Schema.parse(raw.externalActionExecution);
      expect(execution).toMatchObject({ authorization: root, installationId: childIdentity.installationId });
      expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: root.token, effectActionId: execution.effectActionId,
        target: execution.target, installationId: execution.installationId, event: SOCKET_RPC_EVENTS.CALL,
        method: raw.method, requestId: raw.requestId, params: raw.params, workspaceSyncSourceWriterTargetRouting: routing,
        publicKey: child.publicKey, signature: execution.machineSignature })).toBe(true);
      forwarded = true;
      identityStore.identity = parentIdentity;
      try {
        return { ok: true, result: await receiver.handleRequest({ ...raw, method: raw.method, requestId: raw.requestId, machineAdmission: targetAdmission,
          externalActionExecution: execution,
          callerAuthority, callerInputConstraints: constraints, callerInputAuthorization: root,
          workspaceSyncSourceWriterTargetRouting: routing, workspaceSyncTargetRouting: targetRouting }) };
      } finally { identityStore.identity = childIdentity; }
    } }));
    const chosen = new RpcHandlerManager({ scopePrefix: targetAdmission.machineId, localMachineId: targetAdmission.machineId,
      encryptionKey: new Uint8Array(32).fill(23), encryptionVariant: 'dataKey', logger: () => {},
      authorizeRequest: received => authorizeMachineRpcRequest(received, { machineId: targetAdmission.machineId,
        resolveInstallationId: () => childIdentity.installationId, resolveCustodianAccountId: async () => targetAccountId,
        resolveHomeServerIdentityId: async () => workspaceTransportHomeId,
        verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input, privateKey: child.secretKey,
          daemonToken: credentials.token, serverHttpBaseUrl: 'https://home.invalid' }) }) });
    chosen.registerHandler(method, async (params, context) => client.callWorkspaceSyncTargetPhase({
      machineId: physicalEndpoint.machineId, credentials, method, request: params, routing: routing.target,
      context: buildActionExecutorContextForRpc({ ...context, serverId: workspaceTransportHomeId }), signal: context?.signal,
    }));
    const incomingMethod = `${targetAdmission.machineId}:${method}`;
    const content = createWorkspaceSyncTargetContent({ destination: { machineId: targetAdmission.machineId,
      installationId: childIdentity.installationId }, recipient: installationRecipientFixture(childIdentity), method: incomingMethod, routing });
    const callId = 'c'.repeat(32);
    try {
      const result = await chosen.handleRequest({ method: incomingMethod,
        params: await socketRpcCodec.encodeParams(content, request, { method: incomingMethod, callId }),
        machineAdmission: targetAdmission, callerAuthority, callerInputConstraints: constraints,
        callerInputAuthorization: root, workspaceSyncSourceWriterTargetRouting: routing });
      const decoded = await socketRpcCodec.decodeResult(content, { ok: true, result }, callId);
      if (kind === 'requester-owned') {
        expect(decoded).toEqual({ type: 'not_required', physicalEndpoint: { ...physicalEndpoint, recipient: destinationRecipient } });
        expect(forwarded).toBe(true);
        expect(physicalReceiverReached).toBe(true);
      } else {
        // On another person's child, someone without Manage writes only inside their own
        // member folder; this vector deliberately supplies no such folder.
        expect(decoded).toMatchObject({ errorCode: 'machine_manage_required' });
        expect(forwarded).toBe(false);
        expect(physicalReceiverReached).toBe(false);
      }
    } finally { get.mockRestore(); post.mockRestore(); vi.unstubAllGlobals(); identityStore.identity = priorIdentity; }
  });

  it.each([1, 2] as const)('signs the exact V%s machine admission payload with the original input proof', async (version) => {
    const key = installationKeyPairFixture(new Uint8Array(32).fill(7));
    identityStore.identity = {
      version: 1, installationId: '11111111-1111-4111-8111-111111111111', createdAt: 1,
      publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url'),
    };
    const authorization = { v: 1 as const, token: 'verified-home-proof', binding: {
      serverIdentityId: 'home', accountId: 'account', principalId: 'account',
      credentialId: '11111111-1111-4111-8111-111111111111', machineId: 'machine-1',
      custodianAccountId: 'account', installationId: '11111111-1111-4111-8111-111111111111',
      actionId: 'session.message.send', requestId: 'rpc-input', requestEnvelopeDigest: 'A'.repeat(43),
      target: { kind: 'session' as const, sessionId: 'session-1' }, grant: API_TOKEN_FULL_GRANT_V1,
    } };
    const request = {
      v: version, sessionId: 'session-1', targetMachineId: 'machine-1', localId: 'bound-input',
      content: { t: 'encrypted' as const, c: 'ciphertext' }, requestedAction: { v: 1 as const, kind: 'enqueue' as const },
      ...(version === 2 ? { recipient: { kind: 'execution_run' as const, runId: 'run-1' } } : {}),
    };
    const parsedRequest = version === 2
      ? SessionPendingExecutionRunEnqueueByMachineRequestV2Schema.parse(request)
      : SessionPendingEnqueueByMachineRequestV1Schema.parse(request);
    const client = new ApiMachineClient('daemon-token', createMachine());
    let emitted: unknown;
    const emitWithAck = vi.fn(async (_event: string, payload: unknown) => {
      emitted = payload;
      return { v: version, result: { status: 'accepted', localId: 'bound-input' } };
    });
    Reflect.set(client, 'socket', { connected: true, timeout: () => ({ emitWithAck }) });
    await expect(client.enqueueSessionPendingByMachine(parsedRequest, { callerInputAuthorization: authorization }))
      .resolves.toEqual({ status: 'accepted', localId: 'bound-input' });
    expect(emitted).toMatchObject({ externalAction: { authorization } });
    const proof = ExternalActionMachineRpcExecutionV1Schema.parse(
      (emitted as Record<string, unknown>).externalAction,
    );
    const event = version === 1 ? SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1 : SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2;
    const signatureInput = { authorizationToken: authorization.token, effectActionId: proof.effectActionId,
      target: proof.target, installationId: proof.installationId, event, method: event,
      requestId: authorization.binding.requestId, params: parsedRequest,
      publicKey: key.publicKey, signature: proof.machineSignature };
    expect(verifyExternalActionMachineRpcRequestV1(signatureInput)).toBe(true);
    expect(verifyExternalActionMachineRpcRequestV1({ ...signatureInput, params: { ...parsedRequest, localId: 'tampered' } })).toBe(false);
    identityStore.identity = null;
    emitWithAck.mockClear();
    // The local cause is named: this host has no installation key to sign the root's event.
    await expect(client.enqueueSessionPendingByMachine(parsedRequest, { callerInputAuthorization: authorization }))
      .resolves.toMatchObject({ status: 'rejected', code: 'session_input_unauthorized',
        failureCause: { phase: 'session.message.machine_admission_installation' } });
    expect(emitWithAck).not.toHaveBeenCalled();
    // A root signed for another Machine is a different cause under the same published code.
    identityStore.identity = { version: 1, installationId: authorization.binding.installationId, createdAt: 1,
      publicKey: Buffer.from(key.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(key.secretKey).toString('base64url') };
    await expect(client.enqueueSessionPendingByMachine(parsedRequest, { callerInputAuthorization: {
      ...authorization, binding: { ...authorization.binding, machineId: 'another-machine' } } }))
      .resolves.toMatchObject({ status: 'rejected', code: 'session_input_unauthorized',
        failureCause: { phase: 'session.message.machine_admission_root_machine' } });
    expect(emitWithAck).not.toHaveBeenCalled();
  });

  it('dispatches target admission only through V2 and rejects an old acknowledgement', async () => {
    const client = new ApiMachineClient('token', createMachine());
    const emitWithAck = vi.fn().mockResolvedValue({ v: 1, result: { status: 'accepted', localId: 'target-input' } });
    Reflect.set(client, 'socket', { connected: true, timeout: () => ({ emitWithAck }) });
    const request = SessionPendingExecutionRunEnqueueByMachineRequestV2Schema.parse({
      v: 2, sessionId: 'session-1', targetMachineId: 'machine-1',
      recipient: { kind: 'execution_run', runId: 'run-a' }, localId: 'target-input',
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Target input' }, meta: {} } },
      requestedAction: { v: 1, kind: 'enqueue' },
    });
    await expect(client.enqueueSessionPendingByMachine(request)).resolves.toMatchObject({
      status: 'outcomeUnknown', localId: 'target-input',
    });
    expect(emitWithAck).toHaveBeenCalledWith(SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2, request);
    emitWithAck.mockResolvedValue({ v: 2, result: { status: 'accepted', localId: 'target-input' } });
    await expect(client.enqueueSessionPendingByMachine(request)).resolves.toEqual({ status: 'accepted', localId: 'target-input' });
  });
  it('returns a definite rejection when the socket is known disconnected before emit', async () => {
    const client = new ApiMachineClient('token', createMachine());
    const emitWithAck = vi.fn();
    Reflect.set(client, 'socket', { connected: false, emitWithAck });
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse({
      v: 1,
      sessionId: 'session-1',
      targetMachineId: 'machine-1',
      localId: 'plugin-input-v1:disconnected-before-emit',
      content: {
        t: 'plain',
        v: { role: 'user', content: { type: 'text', text: 'plugin prompt' }, meta: {} },
      },
      requestedAction: { v: 1, kind: 'steer_if_active' },
    });

    await expect(client.enqueueSessionPendingByMachine(request)).resolves.toEqual({
      status: 'rejected',
      code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.message.machine_admission_disconnected', errorClass: 'Error', errorCode: null, httpStatus: null },
    });
    expect(emitWithAck).not.toHaveBeenCalled();
  });

  it.each([
    ['operation has timed out', 'machine_socket_ack_timeout'],
    ['socket has been disconnected', 'machine_socket_disconnected'],
  ])('preserves uncertain custody after native ACK failure: %s', async (message, code) => {
    const client = new ApiMachineClient('token', createMachine());
    // Socket.IO is the network boundary; its native errors are not typed.
    const emitWithAck = vi.fn().mockRejectedValue(new Error(message));
    Reflect.set(client, 'socket', { connected: true, timeout: () => ({ emitWithAck }) });
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse({
      v: 1, sessionId: 'session-1', targetMachineId: 'machine-1', localId: 'first-input',
      content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'First turn' }, meta: {} } },
      requestedAction: { v: 1, kind: 'enqueue' },
    });
    await expect(client.enqueueSessionPendingByMachine(request)).resolves.toEqual({
      status: 'outcomeUnknown', localId: 'first-input', code,
    });
    expect(emitWithAck).toHaveBeenCalledTimes(1);
  });

  it('settles the socket acknowledgement on caller cancellation without serializing the signal', async () => {
    const client = new ApiMachineClient('token', createMachine());
    let acknowledge!: (value: unknown) => void;
    const emitWithAck = vi.fn((_event: string, _payload: unknown) => new Promise<unknown>((resolve) => {
      acknowledge = resolve;
    }));
    Reflect.set(client, 'socket', {
      connected: true,
      timeout: vi.fn(() => ({ emitWithAck })),
    });
    const cancellation = new AbortController();
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse({
      v: 1,
      sessionId: 'session-1',
      targetMachineId: 'machine-1',
      localId: 'plugin-input-v1:cancelled-machine-ack',
      content: {
        t: 'plain',
        v: {
          role: 'user',
          content: { type: 'text', text: 'plugin prompt' },
          meta: {},
        },
      },
      requestedAction: { v: 1, kind: 'steer_if_active' },
    });

    const pending = enqueueMachineAdmissionWithCancellation(client, request, cancellation.signal);
    await vi.waitFor(() => expect(emitWithAck).toHaveBeenCalledOnce());

    try {
      cancellation.abort();
      await expect(pending).resolves.toEqual({
        status: 'outcomeUnknown',
        localId: request.localId,
        code: 'machine_admission_cancelled_after_emit',
      });
      const [event, payload] = emitWithAck.mock.calls[0] ?? [];
      expect(event).toBe(SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1);
      expect(payload).toEqual(request);
      expect(payload).not.toHaveProperty('signal');
    } finally {
      acknowledge({
        v: 1,
        result: { status: 'accepted', localId: request.localId },
      });
      await pending.catch(() => undefined);
    }
  });

  it('rejects cancellation before emit with no possible server effect', async () => {
    const client = new ApiMachineClient('token', createMachine());
    const emitWithAck = vi.fn();
    Reflect.set(client, 'socket', {
      connected: true,
      timeout: vi.fn(() => ({ emitWithAck })),
    });
    const cancellation = new AbortController();
    cancellation.abort();
    const request = SessionPendingEnqueueByMachineRequestV1Schema.parse({
      v: 1,
      sessionId: 'session-1',
      targetMachineId: 'machine-1',
      localId: 'plugin-input-v1:cancelled-before-emit',
      content: {
        t: 'plain',
        v: { role: 'user', content: { type: 'text', text: 'plugin prompt' }, meta: {} },
      },
      requestedAction: { v: 1, kind: 'steer_if_active' },
    });

    await expect(enqueueMachineAdmissionWithCancellation(
      client,
      request,
      cancellation.signal,
    )).resolves.toEqual({
      status: 'rejected',
      code: 'session_input_cancelled',
    });
    expect(emitWithAck).not.toHaveBeenCalled();
  });
});
