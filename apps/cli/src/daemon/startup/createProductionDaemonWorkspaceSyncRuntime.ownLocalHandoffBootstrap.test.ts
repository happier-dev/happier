import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createPlainProjectAccountRowsSnapshotFixture } from '@/workspaces/projectAccountRowsFixture.testkit';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import nacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createDaemonWorkspaceSyncRuntime, type DaemonWorkspaceSyncRuntimeDependencies } from './createDaemonWorkspaceSyncRuntime';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { computeWorkspaceSyncPolicyDigest, createDefaultWorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import type { RpcHandlerContext, RpcHandlerMap, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createTrackedSessionHandoffCoordinator } from '@/daemon/actionOperations/createTrackedSessionHandoffCoordinator';
import { createProductionDaemonWorkspaceSyncRuntime } from './createProductionDaemonWorkspaceSyncRuntime';
import { createWorkspaceSyncTargetAuthority, type WorkspaceSyncTargetAuthority } from '@/workspaces/sync/workspaceSyncTargetAuthority';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import {
  registerMachineWorkspaceSyncRpcHandlers,
  resolvePrivateWorkspaceSyncTargetExecution,
} from '@/api/machine/rpcHandlers.workspaceSync';
import { createPrivateWorkspaceSyncSourceSeedPreparation } from './workspaceSyncPrivateExecution';
import { createWorkspaceSyncExecutionRegistry } from '@/workspaces/sync/workspaceSyncExecutionRegistry';
import { deriveWorkspaceSyncRelationshipId } from '@/workspaces/sync/workspaceSyncRelationshipIdentity';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { getActiveProjectAccountRowsSnapshot, withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import type { ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { createWorkspaceSyncRelationshipOwner } from '@/workspaces/sync/workspaceSyncRelationshipOwner';

const SERVER_ID = 'srv_' + 'a'.repeat(32);

function makeHandoffRoot(overrides?: Partial<{
  sourceMachineId: string;
  sourceInstallationId: string;
  targetMachineId: string;
  targetInstallationId: string;
}>) {
  const sourceMachineId = overrides?.sourceMachineId ?? 'source-own-local';
  const sourceInstallationId = overrides?.sourceInstallationId ?? 'source-inst-1';
  const targetMachineId = overrides?.targetMachineId ?? 'target-guest-1';
  const targetInstallationId = overrides?.targetInstallationId ?? 'target-inst-1';
  return ExternalActionExecutionAuthorizationV1Schema.parse({
    v: 1,
    token: 'home-minted-session-handoff-root',
    binding: {
      accountId: 'requester-1',
      authentication: { kind: 'account', tokenEpoch: 1 },
      serverIdentityId: SERVER_ID,
      machineId: sourceMachineId,
      installationId: sourceInstallationId,
      custodianAccountId: 'requester-1',
      actionId: 'session.handoff',
      requestId: 'handoff-req-1',
      requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: sourceMachineId },
      handoffAdmission: {
        sessionId: 'sess-1',
        sourceMachineId,
        targetMachineId,
        sourceInstallationId,
        targetInstallationId,
      },
    },
  });
}

describe('ownLocal session.handoff target bootstrap signing (BL221 P03/P05)', () => {
  it('publishes newly materialized installed copy endpoints before a Home wake', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-handoff-copy-rows-'));
    withdrawActiveProjectAccountRowsSnapshot();
    const transport = mockProjectAccountRowsHttpBoundary([]);
    onTestFinished(async () => {
      vi.restoreAllMocks();
      withdrawActiveProjectAccountRowsSnapshot();
      await rm(happyHomeDir, { recursive: true, force: true });
    });
    let mutate!: Parameters<typeof createWorkspaceSyncRelationshipOwner>[0]['mutateProjectSnapshot'];
    const runtime = await createProductionDaemonWorkspaceSyncRuntime({
      releaseChannel: 'publicdev',
      happyHomeDir, activeServerDir: happyHomeDir, activeServerId: SERVER_ID,
      localMachineId: 'source-own-local', credentials: { token: 'requester-token', encryption: null },
    }, {
      createRelationshipOwner: options => {
        mutate = options.mutateProjectSnapshot;
        return createWorkspaceSyncRelationshipOwner(options);
      },
    });
    onTestFinished(() => runtime.stop());
    const source = { id: 'new-source-ref', serverId: SERVER_ID, machineId: 'source-own-local',
      rootPath: join(happyHomeDir, 'new-source'), createdAtMs: 1 };
    expect(await mutate(snapshot => ({ ...snapshot, workspaceRefs: [...snapshot.workspaceRefs, source] })))
      .toMatchObject({ status: 'applied' });
    expect(getActiveProjectAccountRowsSnapshot()?.workspaceRefs).toEqual([source]);
    expect(transport.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual(['list', 'mutate']);
  });

  it('passes Home-minted session.handoff source root into workspaceSyncContext when ownLocal has no foreign requester', async () => {
    const root = makeHandoffRoot({ sourceMachineId: 'target-guest-1', targetMachineId: 'target-guest-1' });
    const server = createServer((req, res) => {
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
              machineId?: string;
              envelope?: unknown;
            };
            if (!body.envelope || !body.machineId) {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
              return;
            }
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body.envelope);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
              v: 1,
              token: 'home-preflight-child',
              binding: {
                ...root.binding,
                machineId: body.machineId,
                installationId: 'target-inst-1',
                target: { kind: 'machine', machineId: body.machineId },
                requestId: envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                handoffPreflight: {
                  rootRequestId: root.binding.requestId,
                  rootRequestEnvelopeDigest: root.binding.requestEnvelopeDigest,
                },
              },
            }));
          } catch (error) {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: String(error) }));
          }
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.includes('/v1/machines/')) {
        const id = decodeURIComponent((req.url ?? '').split('/').pop() ?? 'machine');
        res.end(JSON.stringify({
          machine: {
            id,
            active: true,
            activeAt: 1,
            createdAt: 1,
            updatedAt: 1,
            metadata: encodePlainMachineStoredContent({ host: 'h', platform: 'linux', happyCliVersion: 'test', homeDir: '/h', happyHomeDir: '/h/.happier' }),
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          },
        }));
        return;
      }
      if (req.url?.includes('/account/encryption')) {
        res.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        return;
      }
      res.end(JSON.stringify({ id: 'requester-1', encryptionMode: 'plain' }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => {
      server.closeAllConnections();
      return new Promise<void>(resolve => server.close(() => resolve()));
    });
    const homeUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const observedContexts: Array<RpcHandlerContext | undefined> = [];
    const workspaceSyncAdapter: WorkspaceSyncHandoffAdapter = {
      prepare: vi.fn(async (_input, _authority, context) => {
        observedContexts.push(context);
        throw Object.assign(new Error('stop_after_context_check'), { code: 'workspace_sync_prepare_failed' });
      }),
      prepareBetween: vi.fn(async () => { throw new Error('Unexpected preparation between two Machines'); }),
      finalize: vi.fn(async () => { throw new Error('Prepare must succeed before finalize'); }),
      commit: vi.fn(async () => { throw new Error('Prepare must succeed before commit'); }),
      abort: vi.fn(async () => undefined),
    };

    const sourceKeyPair = installationKeyPairFixture();
    const run = async (targetMachineId: string, withRoot: boolean) => {
      const coordinator = createTrackedSessionHandoffCoordinator({
        expectedAccountServerId: SERVER_ID,
        readCredentials: async () => ({ token: 'requester-token', encryption: null }),
        resolveWorkspaceAccountServerId: async () => SERVER_ID,
        resolveSource: async () => ({
          ok: true,
          sourceMachineId: targetMachineId,
          sourceRootPath: '/src',
          sessionStorageMode: 'persisted',
        }),
        resolveWorkspaceTransferRoot: async () => ({ repositoryRoot: '/src', sessionRelativeCwd: '' }),
        refreshProjectSnapshot: async () => ({
          source: 'network',
          accountMode: 'plain',
          scopeKey: SERVER_ID,
          graphRevision: 1,
          loadedAtMs: 1,
          workspaceRefs: [
            { id: 'ws-src', serverId: SERVER_ID, machineId: targetMachineId, rootPath: '/src', createdAtMs: 1 },
            { id: 'ws-tgt', serverId: SERVER_ID, machineId: targetMachineId, rootPath: '/target', createdAtMs: 1 },
          ],
          relationships: [{
            v: 1,
            relationshipId: 'rel-1',
            controllerMachineId: targetMachineId,
            alphaWorkspaceRefId: 'ws-src',
            betaWorkspaceRefId: 'ws-tgt',
            mode: 'keep_synced',
            enabled: true,
            contentPolicy: createDefaultWorkspaceContentPolicyV1(),
            createdAtMs: 1,
            updatedAtMs: 1,
          }],
          organizations: [],
          rows: [],
        }),
        workspaceSyncAdapter,
        callMachine: vi.fn(async ({ method }) => {
          if (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET) {
            return { protocolVersion: 3, atomicTargetResume: true, targetCleanup: true };
          }
          if (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3) {
            return { ok: true, capture: 'not_required' };
          }
          return { ok: true };
        }),
      });
      return await runWithServerHttpBaseUrl(homeUrl, () => coordinator({
        operationId: 'op-1',
        actionInput: {
          sessionId: 'sess-1',
          targetMachineId,
          accountServerId: SERVER_ID,
          targetPath: '/target',
          workspaceAction: {
            kind: 'linked_workspace',
          },
        },
        start: async () => { throw new Error('stop_before_start'); },
        signal: new AbortController().signal,
        publishOwnerUpdate: vi.fn(),
        context: withRoot ? { externalActionExecutionAuthorization: root } : undefined,
      }));
    };

    const r0 = await run('target-guest-1', true);
    expect(observedContexts[0]?.localActionContext?.externalActionExecutionAuthorization, JSON.stringify(r0)).toEqual(root);

    await run('foreign-guest-2', true);
    expect(observedContexts[1]).toBeUndefined();

    await run('target-guest-1', false);
    expect(observedContexts[2]).toBeUndefined();
  });

  it('attaches signed session.handoff.prepare_target externalAction on ownLocal copy_once (P03) and create_relationship (P05) prepare/release RPCs', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-bl221-cli-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    onTestFinished(() => {
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
    });

    const sourceDir = join(happyHomeDir, 'src-repo');
    await mkdir(sourceDir, { recursive: true });
    await writeFile(join(sourceDir, 'hello.txt'), 'world', 'utf8');

    const { installationId } = await readOrCreateInstallationIdentity();
    const root = makeHandoffRoot({ sourceInstallationId: installationId });
    const policy = createDefaultWorkspaceContentPolicyV1();
    const policyDigest = computeWorkspaceSyncPolicyDigest(policy);
    const sourceRef: WorkspaceRefV1 = { id: 'ws-src', serverId: SERVER_ID, machineId: 'source-own-local', rootPath: sourceDir, createdAtMs: 1 };
    const targetRef: WorkspaceRefV1 = { id: 'ws-tgt', serverId: SERVER_ID, machineId: 'target-guest-1', rootPath: '/srv/happier/members/u/tgt', createdAtMs: 1 };
    const foreignRef: WorkspaceRefV1 = { id: 'ws-foreign', serverId: SERVER_ID, machineId: 'foreign-guest-2', rootPath: '/srv/happier/members/u/foreign', createdAtMs: 1 };

    const snapshot = {
      source: 'network',
      accountMode: 'plain',
      scopeKey: SERVER_ID,
      graphRevision: 1,
      loadedAtMs: 1,
      workspaceRefs: [sourceRef, targetRef, foreignRef],
      relationships: [],
      organizations: [],
      rows: [],
    } satisfies ActiveProjectAccountRowsSnapshot;

    const rpcCalls: Array<{ machineId: string; method: string; externalAction?: unknown }> = [];
    const callMachineRpc = vi.fn(async (params: { machineId: string; method: string; externalAction?: unknown }) => {
      rpcCalls.push({ machineId: params.machineId, method: params.method, externalAction: params.externalAction });
      if (params.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE) {
        return {
          v: 1,
          state: 'ready',
          bootstrapOperationId: 'op',
          targetWorkspaceRefId: params.machineId === 'target-guest-1' ? targetRef.id : foreignRef.id,
          policyDigest,
          created: true,
          rootFingerprint: '0'.repeat(64),
          targetWorkspace: params.machineId === 'target-guest-1' ? targetRef : foreignRef,
        };
      }
      if (params.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE) {
        return { ok: true, released: true };
      }
      throw new Error(`unexpected rpc ${params.method}`);
    });

    let capturedTargetAuthority: WorkspaceSyncTargetAuthority | undefined;
    let capturedOwnerOptions: Parameters<typeof import('@/workspaces/sync/workspaceSyncRelationshipOwner').createWorkspaceSyncRelationshipOwner>[0] | undefined;
    const runtime = await createProductionDaemonWorkspaceSyncRuntime({
      releaseChannel: 'publicdev',
      happyHomeDir,
      activeServerDir: happyHomeDir,
      activeServerId: SERVER_ID,
      localMachineId: 'source-own-local',
      credentials: { token: 'requester-token', encryption: null },
    }, {
      getProjectSnapshot: () => snapshot,
      subscribeProjectSnapshot: () => () => undefined,
      refreshProjectRows: async () => snapshot,
      callMachineRpc: callMachineRpc as never,
      createTargetAuthority: deps => {
        capturedTargetAuthority = createWorkspaceSyncTargetAuthority(deps);
        return capturedTargetAuthority;
      },
      createRelationshipOwner: options => {
        capturedOwnerOptions = options;
        return {
          prepareCreate: vi.fn(),
          materializeEndpoints: vi.fn(),
          retireRelationship: vi.fn(),
        } as never;
      },
    });
    onTestFinished(() => runtime.stop());
    expect(capturedTargetAuthority).toBeDefined();

    // 1. P03 copy_once via targetAuthority.prepareBootstrapAtTarget / releaseBootstrapAtTarget with ownLocal context
    const ctx: RpcHandlerContext = {
      signal: new AbortController().signal,
      localActionContext: { externalActionExecutionAuthorization: root },
    };
    const copyOwner = (operationId: string, betaWorkspaceRefId: string) => ({
      kind: 'copy_once' as const,
      operation: {
        v: 1 as const,
        operationId,
        controllerMachineId: 'source-own-local',
        alphaWorkspaceRefId: sourceRef.id,
        betaWorkspaceRefId,
        contentPolicy: policy,
      },
    });
    await capturedTargetAuthority!.prepareBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: 'op-p03',
      owner: copyOwner('op-p03', targetRef.id),
      targetWorkspaceRefId: targetRef.id,
      targetMachineId: targetRef.machineId,
      endpointRole: 'beta',
      policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'materialize_from_source_workspace',
    }, ctx);
    await capturedTargetAuthority!.releaseBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: 'op-p03',
      targetWorkspaceRefId: targetRef.id,
      targetMachineId: targetRef.machineId,
      reason: 'copy_committed',
    }, ctx);

    expect(rpcCalls).toHaveLength(2);
    for (const expectedMethod of [
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
      RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE,
    ]) {
      expect(rpcCalls.find(c => c.method === expectedMethod)).toMatchObject({
        machineId: 'target-guest-1',
        method: expectedMethod,
        externalAction: expect.objectContaining({
          effectActionId: 'session.handoff.prepare_target',
          installationId,
          context: expect.objectContaining({
            externalActionExecutionAuthorization: root,
            externalActionTarget: root.binding.target,
          }),
        }),
      });
    }

    // 2. Negative: foreign target machine must NOT attach externalAction from target-guest-1's root
    rpcCalls.length = 0;
    await capturedTargetAuthority!.prepareBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: 'op-foreign',
      owner: copyOwner('op-foreign', foreignRef.id),
      targetWorkspaceRefId: foreignRef.id,
      targetMachineId: foreignRef.machineId,
      endpointRole: 'beta',
      policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'materialize_from_source_workspace',
    }, ctx);
    expect(rpcCalls[0]?.externalAction).toBeUndefined();

    // 3. P05 create_relationship: prepareRequesterTarget returns ownLocal handoff context and commitRelationshipTarget releases with signed externalAction
    rpcCalls.length = 0;
    const relationship = {
      v: 1 as const,
      relationshipId: 'rel-p05',
      serverId: SERVER_ID,
      controllerMachineId: 'source-own-local',
      alphaWorkspaceRefId: sourceRef.id,
      betaWorkspaceRefId: targetRef.id,
      mode: 'keep_synced' as const,
      enabled: false,
      contentPolicy: policy,
      createdAtMs: 1,
      updatedAtMs: 1,
    };
    const requesterTarget = await capturedOwnerOptions?.prepareRequesterTarget?.(relationship, {
      context: ctx,
      targetBootstrap: 'materialize_from_source_workspace',
    });
    expect(requesterTarget).toEqual({ context: ctx, cleanupContext: ctx });
    await capturedOwnerOptions?.commitRelationshipTarget?.(relationship, requesterTarget);
    expect(rpcCalls[0]).toMatchObject({
      machineId: 'target-guest-1',
      method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE,
      externalAction: expect.objectContaining({
        effectActionId: 'session.handoff.prepare_target',
        installationId,
      }),
    });

    // 4. Negative: raw call without context must NOT attach externalAction
    rpcCalls.length = 0;
    await capturedTargetAuthority!.prepareBootstrapAtTarget({
      v: 1,
      bootstrapOperationId: 'op-raw',
      owner: copyOwner('op-raw', targetRef.id),
      targetWorkspaceRefId: targetRef.id,
      targetMachineId: targetRef.machineId,
      endpointRole: 'beta',
      policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'materialize_from_source_workspace',
    });
    expect(rpcCalls[0]?.externalAction).toBeUndefined();
  });

  it('BL221e selects the installed relationship owner only for the installed source requester', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-bl221-owner-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    onTestFinished(() => {
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
    });
    const { installationId } = await readOrCreateInstallationIdentity();
    const ownRoot = makeHandoffRoot({ sourceInstallationId: installationId });
    const foreignRoot = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...ownRoot,
      binding: { ...ownRoot.binding, accountId: 'foreign-requester' },
    });
    let selectOwner: DaemonWorkspaceSyncRuntimeDependencies['resolveHandoffRelationshipOwner'];
    const runtime = await createProductionDaemonWorkspaceSyncRuntime({
      releaseChannel: 'publicdev',
      happyHomeDir,
      activeServerDir: happyHomeDir,
      activeServerId: SERVER_ID,
      localMachineId: 'source-own-local',
      credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: 'requester-1' })).toString('base64url')}.fixture`, encryption: null },
    }, {
      getProjectSnapshot: () => createPlainProjectAccountRowsSnapshotFixture({ graphRevision: 1, loadedAtMs: 1, scopeKey: SERVER_ID,
        workspaceRefs: [], relationships: [], organizations: [], rows: [] }),
      subscribeProjectSnapshot: () => () => undefined,
      createDaemonRuntime: deps => {
        selectOwner = deps.resolveHandoffRelationshipOwner;
        return createDaemonWorkspaceSyncRuntime(deps);
      },
    });
    onTestFinished(() => runtime.stop());
    const request = {
      operationId: 'handoff-op-p05', accountServerId: SERVER_ID, sourceSessionId: 'sess-1',
      sourceMachineId: 'source-own-local', targetMachineId: 'target-guest-1',
      sourceRootPath: '/source', targetRootPath: '/target',
      action: { kind: 'create_relationship', mode: 'keep_synced',
        contentPolicy: createDefaultWorkspaceContentPolicyV1(), flushBeforeCommit: true },
    } as const;
    const context = (root: typeof ownRoot): RpcHandlerContext => ({
      signal: new AbortController().signal,
      localActionContext: { externalActionExecutionAuthorization: root },
    });
    const installedOwner = await selectOwner!(request);
    await expect(selectOwner!(request, context(foreignRoot))).rejects.toMatchObject({
      code: 'workspace_sync_requester_link_unavailable',
    });
    await expect(selectOwner!(request, context(ownRoot))).resolves.toBe(installedOwner);
  });

  it('BL221e admits Home-stamped bootstrap prepare and release through target RPC ingress only with requester capture (BL221b)', async () => {
    const sourceRoot = makeHandoffRoot();
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...sourceRoot,
      binding: { ...sourceRoot.binding, target: { kind: 'session', sessionId: 'sess-1' } },
    });
    const policy = createDefaultWorkspaceContentPolicyV1();
    const policyDigest = computeWorkspaceSyncPolicyDigest(policy);
    const registry = createWorkspaceSyncExecutionRegistry();
    const handoffOpId = 'handoff-op-p05';
    const relId = deriveWorkspaceSyncRelationshipId(handoffOpId);
    const targetRef: WorkspaceRefV1 = { id: 'ws-tgt', serverId: SERVER_ID, machineId: 'target-guest-1', rootPath: '/srv/happier/members/u/tgt', createdAtMs: 1 };
    const sourceRef: WorkspaceRefV1 = { id: 'ws-src', serverId: SERVER_ID, machineId: 'source-own-local', rootPath: '/src', createdAtMs: 1 };

    const retainCapture = (operationId: string, action: { kind: 'copy_once'; contentPolicy: typeof policy } | { kind: 'create_relationship'; mode: 'keep_synced'; contentPolicy: typeof policy; flushBeforeCommit: true }) => {
      registry.retain({
        input: {
          operationId,
          accountServerId: SERVER_ID,
          action,
          sourceMachineId: 'source-own-local',
          sourceWorkspaceRefId: sourceRef.id,
          sourceRootPath: sourceRef.rootPath,
          targetMachineId: 'target-guest-1',
          targetWorkspaceRefId: targetRef.id,
          targetRootPath: targetRef.rootPath,
        },
        execution: {
          assertTransferCurrent: async () => undefined,
          credentials: { token: 'requester-token', encryption: null },
          accountRowsCustody: { serverId: SERVER_ID, accountId: 'requester-1', serverHttpBaseUrl: 'http://127.0.0.1:1', isCurrent: async () => true },
          executionIdentity: {
            kind: 'isolated',
            requester: { accountId: 'requester-1', machineId: 'target-guest-1', installationId: 'target-inst-1', serverId: SERVER_ID },
            linuxUser: { username: 'hpm-u', uid: 997, gid: 982, homeDir: '/srv/happier/members/u', workspaceRoot: '/srv/happier/members/u' },
          } as never,
          nativeSync: {} as never,
          release: async () => undefined,
        },
      });
    };

    const boundary = {
      machineId: 'target-guest-1',
      resolveInstallationId: () => 'target-inst-1',
      resolveCustodianAccountId: async () => 'custodian-owner',
      resolveHomeServerIdentityId: async () => SERVER_ID,
      readAgentIsolation: () => ({ enabled: true, mode: 'linuxUsersV1' } as never),
      verifyMachineAdmission: async () => true,
      resolvePrivateWorkspaceSyncTargetExecution: (admission: Parameters<typeof resolvePrivateWorkspaceSyncTargetExecution>[1]) =>
        resolvePrivateWorkspaceSyncTargetExecution({
          resolvePrivateExecution: q => registry.resolve(q),
          listPrivateExecutions: () => registry.list(),
        }, admission),
    };

    const machineAdmission = {
      actorAccountId: 'requester-1',
      custodianAccountId: 'custodian-owner',
      machineId: 'target-guest-1',
      installationId: 'target-inst-1',
      encryptionMode: 'plain' as const,
      role: 'use' as const,
    };

    const copyPrepareParams = {
      v: 1 as const,
      bootstrapOperationId: 'handoff-op-p03',
      owner: {
        kind: 'copy_once' as const,
        operation: { v: 1 as const, operationId: 'handoff-op-p03', controllerMachineId: 'source-own-local', alphaWorkspaceRefId: sourceRef.id, betaWorkspaceRefId: targetRef.id, contentPolicy: policy },
      },
      targetWorkspaceRefId: targetRef.id,
      endpointRole: 'beta' as const,
      policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'materialize_from_source_workspace' as const,
    };

    const rpc = new RpcHandlerManager({
      scopePrefix: machineAdmission.machineId, localMachineId: machineAdmission.machineId,
      encryptionMode: 'plain', encryptionKey: new Uint8Array(32), encryptionVariant: 'dataKey', logger: () => {},
      authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source),
    });
    const prepare = RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE;
    const release = RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE;
    for (const method of [prepare, release]) {
      rpc.registerHandler(method, (_params, context) => ({
        operationId: context?.workspaceSyncPrivateExecution?.input.operationId,
      }));
    }
    const invoke = (method: string, params: unknown, options?: Partial<Parameters<typeof rpc.handleRequest>[0]>,
      source: Parameters<typeof rpc.handleRequest>[2] = 'authenticated_home_socket') =>
      rpc.handleRequest({
        method: `${machineAdmission.machineId}:${method}`, params,
        machineAdmission, callerAuthority: 'present_user', callerInputAuthorization: root, ...options,
      }, undefined, source);

    // 1. Negative: without member capture, Can use target MUST fail closed with requesterWorkspaceCaptureRequired()
    const withoutCapture = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      params: copyPrepareParams,
      machineAdmission,
      callerInputAuthorization: root,
    }, boundary);
    expect(withoutCapture).toMatchObject({ ok: false, errorCode: 'machine_manage_required' });
    expect(await invoke(prepare, copyPrepareParams)).toMatchObject({
      errorCode: 'machine_manage_required', effectAttempted: false,
    });

    // 2. Positive (P03 copy_once): with member capture, prepare & release both return ok: true + workspaceSyncPrivateExecution
    retainCapture('handoff-op-p03', { kind: 'copy_once', contentPolicy: policy });
    const p03Prepare = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      params: copyPrepareParams,
      machineAdmission,
      callerInputAuthorization: root,
    }, boundary);
    expect(p03Prepare).toMatchObject({ ok: true, workspaceSyncPrivateExecution: expect.objectContaining({ input: expect.objectContaining({ operationId: 'handoff-op-p03' }) }) });

    const p03Release = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE}`,
      params: { v: 1, bootstrapOperationId: 'handoff-op-p03', targetWorkspaceRefId: targetRef.id, reason: 'copy_committed' },
      machineAdmission,
      callerInputAuthorization: root,
    }, boundary);
    expect(p03Release).toMatchObject({ ok: true, workspaceSyncPrivateExecution: expect.objectContaining({ input: expect.objectContaining({ operationId: 'handoff-op-p03' }) }) });

    const refused = { errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false };
    expect(await invoke(prepare, copyPrepareParams, {
      machineAdmission: { ...machineAdmission, actorAccountId: 'different-requester' },
    })).toMatchObject(refused);
    expect(await invoke(prepare, copyPrepareParams, {
      machineAdmission: { ...machineAdmission, installationId: 'rotated-installation' },
    })).toMatchObject(refused);
    expect(await invoke(prepare, copyPrepareParams, {
      callerInputAuthorization: makeHandoffRoot({ targetMachineId: 'different-target' }),
    })).toMatchObject(refused);
    if (!('authentication' in root.binding)) throw new Error('Expected an Account root');
    const { authentication: _authentication, ...apiBinding } = root.binding;
    const apiRoot = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...root, binding: { ...apiBinding, principalId: 'requester-1', credentialId: 'api-token', grant: API_TOKEN_FULL_GRANT_V1 },
    });
    expect(await invoke(prepare, copyPrepareParams, {
      callerAuthority: 'account_automation', callerInputAuthorization: apiRoot,
    }, 'local_session_channel')).toMatchObject(refused);
    expect(await invoke(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT, copyPrepareParams, {
      callerAuthority: 'account_automation', callerInputAuthorization: apiRoot,
    })).toMatchObject(refused);
    expect.soft(await invoke(prepare, copyPrepareParams)).toEqual({ operationId: 'handoff-op-p03' });
    expect.soft(await invoke(release, {
      v: 1, bootstrapOperationId: 'handoff-op-p03', targetWorkspaceRefId: targetRef.id, reason: 'copy_committed',
    })).toEqual({ operationId: 'handoff-op-p03' });

    // 3. Positive (P05 create_relationship): bootstrapOperationId is derived relationshipId, resolves retained handoff capture
    retainCapture(handoffOpId, { kind: 'create_relationship', mode: 'keep_synced', contentPolicy: policy, flushBeforeCommit: true });
    const p05Prepare = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      params: {
        v: 1,
        bootstrapOperationId: relId,
        owner: { kind: 'relationship', relationshipId: relId },
        transientRelationship: {
          v: 1, relationshipId: relId, controllerMachineId: 'source-own-local',
          alphaWorkspaceRefId: sourceRef.id, betaWorkspaceRefId: targetRef.id,
          mode: 'keep_synced', enabled: true, contentPolicy: policy, createdAtMs: 1, updatedAtMs: 1,
        },
        targetWorkspaceRefId: targetRef.id,
        endpointRole: 'beta',
        policyDigest,
        createIfMissing: true, seedRequestKey: 'a'.repeat(64),
        targetBootstrap: 'materialize_from_source_workspace',
      },
      machineAdmission,
      callerInputAuthorization: root,
    }, boundary);
    expect(p05Prepare).toMatchObject({ ok: true, workspaceSyncPrivateExecution: expect.objectContaining({ input: expect.objectContaining({ operationId: handoffOpId }) }) });
    if (!p05Prepare.ok) throw new Error('Expected P05 bootstrap admission');
    await p05Prepare.workspaceSyncPrivateExecution?.bindRelationship?.(relId);
    expect(registry.findByRelationshipId(relId)?.input.operationId).toBe(handoffOpId);
  });

  it('uses Bearer token (not external-action headers) for GET /v1/machines/:targetMachineId codec read on session.handoff source root target bootstrap (BL221b)', async () => {
    const root = makeHandoffRoot();
    const observedHeaders: Array<Record<string, string | string[] | undefined>> = [];
    const server = createServer((req, res) => {
      if (req.url?.includes('/v1/machines/target-guest-1')) {
        observedHeaders.push({ ...req.headers });
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => {
      server.closeAllConnections();
      return new Promise<void>(resolve => server.close(() => resolve()));
    });
    const homeUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const keyPair = installationKeyPairFixture();

    await callExactMachineRpc({
      credentials: { token: 'requester-bearer-token', encryption: null },
      serverUrl: homeUrl,
      machineId: 'target-guest-1',
      method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
      request: { v: 1 },
      timeoutMs: 2_000,
      externalAction: {
        context: { externalActionExecutionAuthorization: root, externalActionTarget: root.binding.target },
        effectActionId: 'session.handoff.prepare_target',
        installationId: 'source-inst-1',
        privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
      },
    }).catch(() => undefined);

    expect(observedHeaders).toHaveLength(1);
    expect(observedHeaders[0]?.authorization).toBe('Bearer requester-bearer-token');
    expect(observedHeaders[0]?.['x-happier-external-action-authorization']).toBeUndefined();
  });

  it('executes real rpcHandlers.workspaceSync BOOTSTRAP_PREPARE -> prepareSourceSeed for Can use P03/P05 without peer_unavailable (BL221c Break 2A)', async () => {
    const root = makeHandoffRoot();
    const policy = createDefaultWorkspaceContentPolicyV1();
    const policyDigest = computeWorkspaceSyncPolicyDigest(policy);
    const requesterCredentials = { token: 'requester-own-bearer', encryption: null };
    const registry = createWorkspaceSyncExecutionRegistry();

    let boundContext: RpcHandlerContext | undefined;
    const measuredSeedBytes: number[] = [];
    const rpcCalls: Array<{ credentials: unknown; machineId: string; method: string; request: unknown }> = [];
    const signedSeedCalls: unknown[] = [];
    const openedCarriers: unknown[] = [];
    const seedAdmission = { homeId: SERVER_ID, accountId: 'requester-1', grantId: 'seed-grant' };
    let carrierClosed = false;

    const prepareSourceSeed = createPrivateWorkspaceSyncSourceSeedPreparation({
      targetMachineId: 'target-guest-1',
      credentials: requesterCredentials,
      getTargetPhaseContext: () => boundContext,
      onPreparedSizeBytes: sizeBytes => {
        measuredSeedBytes.push(sizeBytes);
        throw new Error('progress observer disconnected');
      },
    }, {
      openMachineCarrierTunnel: (async (req: unknown) => {
        openedCarriers.push(req);
        return { localPort: 44123, observedPath: 'direct' as const, finiteAdmission: seedAdmission, close: async () => { carrierClosed = true; } };
      }) as never,
      callWorkspaceSeedExport: async (_req, context) => {
        signedSeedCalls.push(context);
        if (!context.workspaceSyncSourceWriterTargetRouting || !context.workspaceSyncTargetRouting) {
          throw Object.assign(new Error('Workspace seed authority is unavailable'), { code: 'peer_unavailable' });
        }
        return { success: true };
      },
      callMachineRpc: async req => {
        rpcCalls.push({ credentials: req.credentials, machineId: req.machineId, method: req.method, request: req.request });
        if (req.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE) {
          return {
            success: true,
            transferId: 'handoff-op-p03-seed',
            sizeBytes: 16,
            manifestHash: 'sha256:seed-manifest',
            endpointCandidates: [{
              kind: 'http',
              url: 'http://exporter.invalid:9999/seed',
              authorizationToken: 'seed-auth-token',
              expiresAt: Date.now() + 60_000,
            }],
          };
        }
        return { success: true };
      },
    });

    registry.retain({
      input: {
        operationId: 'handoff-op-p03-seed',
        accountServerId: SERVER_ID,
        sourceSessionId: 'sess-1',
        action: { kind: 'copy_once', contentPolicy: policy },
        sourceMachineId: 'source-own-local',
        sourceWorkspaceRefId: 'ws-src',
        sourceRootPath: '/src',
        targetMachineId: 'target-guest-1',
        targetWorkspaceRefId: 'ws-tgt',
        targetRootPath: '/srv/happier/members/u/tgt',
      },
      execution: {
        credentials: requesterCredentials,
        accountRowsCustody: { serverId: SERVER_ID, accountId: 'requester-1', serverHttpBaseUrl: 'https://home.invalid', isCurrent: async () => true },
        executionIdentity: {
          kind: 'isolated',
          separationRequired: true,
          requester: { serverId: 'profile-1', accountId: 'requester-1', machineId: 'target-guest-1', installationId: 'target-inst-1' },
        },
        bindTargetPhaseContext: ctx => { boundContext = ctx; },
        nativeSync: {
          prepareBootstrapHere: async (req: Parameters<WorkspaceSyncTargetAuthority['prepareBootstrapHere']>[0]) => {
            const seed = await prepareSourceSeed({
              operationId: req.bootstrapOperationId,
              sourceMachineId: 'source-own-local',
              sourceWorkspaceRefId: 'ws-src',
              seedRequestKey: req.seedRequestKey,
              contentPolicy: policy,
            });
            expect(measuredSeedBytes).toEqual([16]);
            const payload = await seed.openPayload({ transferId: req.bootstrapOperationId });
            expect(new URL(payload.endpointCandidates[0]!.url).origin).toBe('http://127.0.0.1:44123');
            expect(payload.envelope).toEqual({ format: 'finite_manifest_v1', admission: seedAdmission });
            await payload.dispose();
            await seed.dispose();
            return {
              v: 1 as const,
              bootstrapOperationId: req.bootstrapOperationId,
              targetWorkspaceRefId: req.targetWorkspaceRefId,
              policyDigest: req.policyDigest,
              state: 'ready' as const,
              created: true,
              rootFingerprint: 'a'.repeat(64),
            };
          },
        } as never,
        assertTransferCurrent: async () => undefined,
        release: async () => undefined,
      },
    });

    const handlers: RpcHandlerMap = new Map();
    const registrar: RpcHandlerRegistrar = {
      registerHandler: (method, handler) => { handlers.set(method, handler); },
    };
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: registrar });

    const machineAdmission = {
      actorAccountId: 'requester-1',
      custodianAccountId: 'custodian-owner',
      machineId: 'target-guest-1',
      installationId: 'target-inst-1',
      encryptionMode: 'plain' as const,
      role: 'use' as const,
    };
    const prepareParams = {
      v: 1 as const,
      bootstrapOperationId: 'handoff-op-p03-seed',
      owner: {
        kind: 'copy_once' as const,
        operation: {
          v: 1 as const,
          operationId: 'handoff-op-p03-seed',
          controllerMachineId: 'source-own-local',
          alphaWorkspaceRefId: 'ws-src',
          betaWorkspaceRefId: 'ws-tgt',
          contentPolicy: policy,
        },
      },
      targetWorkspaceRefId: 'ws-tgt',
      endpointRole: 'beta' as const,
      policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'materialize_from_source_workspace' as const,
    };

    const auth = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      params: prepareParams,
      machineAdmission,
      callerInputAuthorization: root,
    }, {
      machineId: 'target-guest-1',
      resolveInstallationId: () => 'target-inst-1',
      resolveCustodianAccountId: async () => 'custodian-owner',
      resolveHomeServerIdentityId: async () => SERVER_ID,
      readAgentIsolation: () => ({ enabled: true, mode: 'linuxUsersV1' } as never),
      verifyMachineAdmission: async () => true,
      resolvePrivateWorkspaceSyncTargetExecution: admission =>
        resolvePrivateWorkspaceSyncTargetExecution({
          resolvePrivateExecution: q => registry.resolve(q),
          listPrivateExecutions: () => registry.list(),
        }, admission),
    });
    expect(auth).toMatchObject({ ok: true });
    if (!auth.ok) throw new Error('expected ok');

    const handler = handlers.get(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE);
    expect(handler).toBeDefined();
    const prepared = await handler!(prepareParams, {
      signal: new AbortController().signal,
      machineAdmission,
      callerInputAuthorization: root,
      workspaceSyncPrivateExecution: auth.workspaceSyncPrivateExecution,
    });
    expect(prepared).toMatchObject({ state: 'ready', bootstrapOperationId: 'handoff-op-p03-seed' });
    expect(signedSeedCalls).toEqual([]);
    expect(openedCarriers).toHaveLength(1);
    expect(carrierClosed).toBe(true);
    expect(rpcCalls.map(c => ({ credentials: c.credentials, machineId: c.machineId, method: c.method }))).toEqual([
      { credentials: requesterCredentials, machineId: 'source-own-local', method: RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE },
      { credentials: requesterCredentials, machineId: 'source-own-local', method: RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE },
    ]);
  });

  it('admits session.handoff source root BOOTSTRAP_PREPARE/RELEASE on owner own second machine and shared Manage target without member capture (BL221c Break 2B)', async () => {
    const root = makeHandoffRoot();
    const policy = createDefaultWorkspaceContentPolicyV1();
    const policyDigest = computeWorkspaceSyncPolicyDigest(policy);
    const emptyRegistry = createWorkspaceSyncExecutionRegistry();

    const prepareParams = {
      v: 1 as const,
      bootstrapOperationId: 'handoff-op-own-or-manage',
      owner: {
        kind: 'copy_once' as const,
        operation: {
          v: 1 as const,
          operationId: 'handoff-op-own-or-manage',
          controllerMachineId: 'source-own-local',
          alphaWorkspaceRefId: 'ws-src',
          betaWorkspaceRefId: 'ws-tgt',
          contentPolicy: policy,
        },
      },
      targetWorkspaceRefId: 'ws-tgt',
      endpointRole: 'beta' as const,
      policyDigest,
      createIfMissing: true, seedRequestKey: 'a'.repeat(64),
      targetBootstrap: 'materialize_from_source_workspace' as const,
    };
    const releaseParams = {
      v: 1 as const,
      bootstrapOperationId: 'handoff-op-own-or-manage',
      targetWorkspaceRefId: 'ws-tgt',
      reason: 'copy_committed' as const,
    };

    const makeBoundary = (custodianAccountId: string) => ({
      machineId: 'target-guest-1',
      resolveInstallationId: () => 'target-inst-1',
      resolveCustodianAccountId: async () => custodianAccountId,
      resolveHomeServerIdentityId: async () => SERVER_ID,
      readAgentIsolation: () => ({ enabled: true, mode: 'linuxUsersV1' } as never),
      verifyMachineAdmission: async () => true,
      resolvePrivateWorkspaceSyncTargetExecution: (admission: Parameters<typeof resolvePrivateWorkspaceSyncTargetExecution>[1]) =>
        resolvePrivateWorkspaceSyncTargetExecution({
          resolvePrivateExecution: q => emptyRegistry.resolve(q),
          listPrivateExecutions: () => emptyRegistry.list(),
        }, admission),
    });

    // 1. Owner's own second machine (actor === custodian, role: manage, no member capture)
    const ownAdmission = {
      actorAccountId: 'requester-1',
      custodianAccountId: 'requester-1',
      machineId: 'target-guest-1',
      installationId: 'target-inst-1',
      encryptionMode: 'plain' as const,
      role: 'manage' as const,
    };
    const ownPrepare = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      params: prepareParams,
      machineAdmission: ownAdmission,
      callerInputAuthorization: root,
    }, makeBoundary('requester-1'));
    expect(ownPrepare).toMatchObject({ ok: true });

    const ownRelease = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE}`,
      params: releaseParams,
      machineAdmission: ownAdmission,
      callerInputAuthorization: root,
    }, makeBoundary('requester-1'));
    expect(ownRelease).toMatchObject({ ok: true });

    // 2. Shared Manage grantee (actor !== custodian, role: manage, no member capture)
    const manageAdmission = {
      actorAccountId: 'requester-1',
      custodianAccountId: 'custodian-owner',
      machineId: 'target-guest-1',
      installationId: 'target-inst-1',
      encryptionMode: 'plain' as const,
      role: 'manage' as const,
    };
    const managePrepare = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      params: prepareParams,
      machineAdmission: manageAdmission,
      callerInputAuthorization: root,
    }, makeBoundary('custodian-owner'));
    expect(managePrepare).toMatchObject({ ok: true });

    const manageRelease = await authorizeMachineRpcRequest({
      method: `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE}`,
      params: releaseParams,
      machineAdmission: manageAdmission,
      callerInputAuthorization: root,
    }, makeBoundary('custodian-owner'));
    expect(manageRelease).toMatchObject({ ok: true });
  });

  it('does not throw root_target_mismatch in callExactMachineRpc when session.handoff source root has requesterAccountProjection on BOOTSTRAP_PREPARE/RELEASE (BL221d Blocking #1)', async () => {
    const root = makeHandoffRoot();
    const sealSpy = vi.fn(async () => root);
    const rootWithProjection = {
      ...root,
      requesterAccountProjection: {
        sealRequesterAccountContext: sealSpy,
      },
    };
    const machineKeyPair = nacl.box.keyPair();
    const emittedMethods: string[] = [];
    const server = createServer((req, res) => {
      if (req.url?.includes('/v1/machines/')) {
        const id = decodeURIComponent((req.url ?? '').split('/').pop() ?? 'machine');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          machine: {
            id,
            active: true,
            activeAt: 1,
            createdAt: 1,
            updatedAt: 1,
            installationId: 'target-inst-1',
            installationPublicKey: Buffer.from(machineKeyPair.publicKey).toString('base64'),
            metadata: encodePlainMachineStoredContent({ host: 'h', platform: 'linux', happyCliVersion: 'test', homeDir: '/h', happyHomeDir: '/h/.happier' }),
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
            storageMode: 'plain',
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          },
        }));
        return;
      }
      if (req.url?.includes('/account/encryption')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        return;
      }
      res.writeHead(404).end('{}');
    });
    const io = new Server(server, { path: '/v1/updates' });
    io.on('connection', socket => {
      socket.on(SOCKET_RPC_EVENTS.CALL, async (req: { method: string; params: unknown }, ack: (res: unknown) => void) => {
        emittedMethods.push(req.method);
        const opened = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, req.params, req.method);
        ack({ ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, { ok: true }, opened.callId) });
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => new Promise<void>(resolve => io.close(() => resolve())));
    const homeUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const keyPair = installationKeyPairFixture();

    // 1. Valid session.handoff source root on BOOTSTRAP_PREPARE & RELEASE emits RPC cleanly without root_target_mismatch
    const prepareRes = await callExactMachineRpc({
      credentials: { token: 'requester-bearer-token', encryption: null },
      serverUrl: homeUrl,
      machineId: 'target-guest-1',
      method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
      request: { v: 1 },
      timeoutMs: 2_000,
      externalAction: {
        context: { externalActionExecutionAuthorization: rootWithProjection as never, externalActionTarget: root.binding.target },
        effectActionId: 'session.handoff.prepare_target',
        installationId: 'source-inst-1',
        privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
      },
    });
    expect(prepareRes).toEqual({ ok: true });
    const releaseRes = await callExactMachineRpc({
      credentials: { token: 'requester-bearer-token', encryption: null },
      serverUrl: homeUrl,
      machineId: 'target-guest-1',
      method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE,
      request: { v: 1 },
      timeoutMs: 2_000,
      externalAction: {
        context: { externalActionExecutionAuthorization: rootWithProjection as never, externalActionTarget: root.binding.target },
        effectActionId: 'session.handoff.prepare_target',
        installationId: 'source-inst-1',
        privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
      },
    });
    expect(releaseRes).toEqual({ ok: true });
    expect(emittedMethods).toEqual([
      `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE}`,
      `target-guest-1:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE}`,
    ]);
    expect(sealSpy).not.toHaveBeenCalled();

    // 2. Negative: wrong method (REPLACEMENT_PREFLIGHT) MUST still throw root_target_mismatch
    await expect(callExactMachineRpc({
      credentials: { token: 'requester-bearer-token', encryption: null },
      serverUrl: homeUrl,
      machineId: 'target-guest-1',
      method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT,
      request: { v: 1 },
      timeoutMs: 2_000,
      externalAction: {
        context: { externalActionExecutionAuthorization: rootWithProjection as never, externalActionTarget: root.binding.target },
        effectActionId: 'session.handoff.prepare_target',
        installationId: 'source-inst-1',
        privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
      },
    })).rejects.toMatchObject({ reason: 'root_target_mismatch' });

    // 3. Negative: wrong target machine MUST still throw root_target_mismatch
    await expect(callExactMachineRpc({
      credentials: { token: 'requester-bearer-token', encryption: null },
      serverUrl: homeUrl,
      machineId: 'foreign-guest-2',
      method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
      request: { v: 1 },
      timeoutMs: 2_000,
      externalAction: {
        context: { externalActionExecutionAuthorization: rootWithProjection as never, externalActionTarget: root.binding.target },
        effectActionId: 'session.handoff.prepare_target',
        installationId: 'source-inst-1',
        privateKey: Buffer.from(keyPair.secretKey).toString('base64url'),
      },
    })).rejects.toMatchObject({ reason: 'root_target_mismatch' });
  });

  it('routes refreshProjectSnapshot & materializeRemoteSeed safely for owner own second machine vs shared Manage target on session.handoff source root (BL221d Blocking #2 & #3)', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-bl221d-cli-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    onTestFinished(() => {
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
    });

    const root = makeHandoffRoot();
    const policy = createDefaultWorkspaceContentPolicyV1();
    const sourceRef: WorkspaceRefV1 = { id: 'ws-src', serverId: SERVER_ID, machineId: 'source-own-local', rootPath: '/src', createdAtMs: 1 };
    const targetRef: WorkspaceRefV1 = { id: 'ws-tgt', serverId: SERVER_ID, machineId: 'target-guest-1', rootPath: join(happyHomeDir, 'tgt'), createdAtMs: 1 };
    const snapshot = {
      source: 'network',
      accountMode: 'plain',
      workspaceRefs: [sourceRef, targetRef],
      relationships: [],
      organizations: [],
      rows: [],
      graphRevision: 'absent',
      loadedAtMs: 0,
      scopeKey: 'requester-1',
    } satisfies ActiveProjectAccountRowsSnapshot;

    const refreshCalls: Array<Record<string, unknown>> = [];
    const rpcCalls: Array<{ machineId: string; method: string; request: unknown }> = [];
    let capturedDeps: Parameters<typeof createWorkspaceSyncTargetAuthority>[0] | undefined;

    const runtime = await createProductionDaemonWorkspaceSyncRuntime({
      releaseChannel: 'publicdev',
      happyHomeDir,
      activeServerDir: happyHomeDir,
      activeServerId: SERVER_ID,
      localMachineId: 'target-guest-1',
      credentials: { token: 'installed-custodian-token', encryption: null },
      openMachineCarrierTunnel: (async () => ({ localPort: 44124, observedPath: 'direct' as const, close: async () => undefined })) as never,
      requestDirectTransferPayloadFile: async () => undefined,
    }, {
      getProjectSnapshot: () => snapshot,
      subscribeProjectSnapshot: () => () => undefined,
      refreshProjectRows: (async (args: Record<string, unknown>) => {
        refreshCalls.push(args);
        if ('authorization' in args && args.authorization) {
          throw Object.assign(new Error('Requester projection unavailable for authorization'), { code: 'project_requester_authority_unavailable' });
        }
        return snapshot;
      }) as never,
      callMachineRpc: (async (req: { machineId: string; method: string; request: unknown }) => {
        rpcCalls.push({ machineId: req.machineId, method: req.method, request: req.request });
        if (req.method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE) {
          return {
            success: true,
            transferId: 'op-own-second',
            sizeBytes: 12,
            manifestHash: 'sha256:own',
            endpointCandidates: [{ kind: 'http', url: 'http://exporter.invalid:9999/seed', authorizationToken: 'tok', expiresAt: Date.now() + 60_000 }],
          };
        }
        return { success: true };
      }) as never,
      materializeSeedExport: (async () => ({ created: true, rootFingerprint: 'b'.repeat(64) })) as never,
      createTargetAuthority: deps => {
        capturedDeps = deps;
        return createWorkspaceSyncTargetAuthority(deps);
      },
    });
    onTestFinished(() => runtime.stop());
    expect(capturedDeps).toBeDefined();

    const ownCtx: RpcHandlerContext = {
      signal: new AbortController().signal,
      callerInputAuthorization: root,
      machineAdmission: {
        actorAccountId: 'requester-1',
        custodianAccountId: 'requester-1',
        machineId: 'target-guest-1',
        installationId: 'target-inst-1',
        encryptionMode: 'plain',
        role: 'manage',
      },
    };
    const sharedManageCtx: RpcHandlerContext = {
      signal: new AbortController().signal,
      callerInputAuthorization: root,
      machineAdmission: {
        actorAccountId: 'requester-1',
        custodianAccountId: 'custodian-owner',
        machineId: 'target-guest-1',
        installationId: 'target-inst-1',
        encryptionMode: 'plain',
        role: 'manage',
      },
    };

    // Blocking #2a: Owner's own second machine uses installed credentials (not refreshRows({ authorization }))
    const refreshSnapshot = capturedDeps?.refreshProjectSnapshot;
    if (!refreshSnapshot) throw new Error('Expected the Workspace Sync snapshot reader');
    const ownSnap = await refreshSnapshot(ownCtx.signal, ownCtx);
    expect(ownSnap).toBe(snapshot);
    expect(refreshCalls).toHaveLength(1);
    expect(refreshCalls[0]).not.toHaveProperty('authorization');

    // Blocking #2b: Shared Manage target fails closed without calling refreshProjectRows
    await expect(refreshSnapshot(sharedManageCtx.signal, sharedManageCtx))
      .rejects.toMatchObject({ code: 'project_requester_authority_unavailable' });
    expect(refreshCalls).toHaveLength(1);

    // Blocking #3a: Owner's own second machine materializes remote seed AND releases export in finally
    const materialized = await capturedDeps!.bootstrap!.materializeRemoteSeed!({
      operationId: 'op-own-second',
      sourceMachineId: 'source-own-local',
      sourceWorkspaceRefId: 'ws-src',
      seedRequestKey: 'a'.repeat(64),
      canonicalRoot: targetRef.rootPath,
      contentPolicy: policy,
      materializationReceiptPath: join(happyHomeDir, 'receipt.json'),
      originalTargetExists: false,
      targetFence: { state: 'missing', identity: null },
      context: ownCtx,
    });
    expect(materialized).toMatchObject({ created: true });
    expect(rpcCalls.map(c => c.method)).toEqual([
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
    ]);

    // Blocking #3b: Shared Manage target fails closed before calling source with custodian credentials
    rpcCalls.length = 0;
    await expect(capturedDeps!.bootstrap!.materializeRemoteSeed!({
      operationId: 'op-shared-manage',
      sourceMachineId: 'source-own-local',
      sourceWorkspaceRefId: 'ws-src',
      seedRequestKey: 'a'.repeat(64),
      canonicalRoot: targetRef.rootPath,
      contentPolicy: policy,
      materializationReceiptPath: join(happyHomeDir, 'receipt-2.json'),
      originalTargetExists: false,
      targetFence: { state: 'missing', identity: null },
      context: sharedManageCtx,
    })).rejects.toMatchObject({ code: 'target_bootstrap_offline' });
    expect(rpcCalls).toEqual([]);
  });
});
