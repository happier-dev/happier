import { describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { MACHINE_ACCESS_LOSS_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { registerMachineAccessLossReceiver, type CleanupRequesterMachineTerminals } from './registerMachineAccessLossReceiver';
import { createStablePluginUiResourceWatchOwner } from '@/plugins/runtime/invocation/services/uiResourceWatch';
import { createAgentIsolationMemberOperations, type AgentIsolationMemberOperations } from '../agentIsolation/createAgentIsolationMemberOperations';
import { deriveAgentIsolationMemberIdentity } from '../agentIsolation/provisioning';
import { writeAgentIsolationMemberBinding } from '../agentIsolation/memberBindings';
import { createHostActionOperationRuntime } from '../actionOperations/createHostActionOperationRuntime';
import type { ManagedServiceNativeLifecycleV1 } from '@happier-dev/plugin-sdk/managed-services';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createManagedActivityInventory, type LiveWorkInventoryV1 } from '../lifecycle/managedActivity';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { listWorkflowRequesterCredentialScopes, retainWorkflowRequesterCredentials, settleWorkflowRequesterCredentialRetirement } from '../workflows/requesterCustody';
import { requesterSessionCredentialPath } from '../sessionEncryption/requesterSessionCustody';
import { createWorkflowRunStorageTestkit } from '../workflows/workflowRunStorage.testkit';
import {
  authorizeResolvedProjectExecLaunchForHost,
  createProjectNativeToolchainIoForHost,
} from '@/plugins/runtime/invocation/services/exec';

function createProjectServiceOwner() {
  return createManagedServicesOwner({
    processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
    dependencies: Object.freeze({}) as never,
    resolveScope: scope => scope,
  });
}

async function startRequesterWorker(
  owner: ReturnType<typeof createProjectServiceOwner>,
  nativeLifecycle?: ManagedServiceNativeLifecycleV1,
) {
  const root = process.cwd();
  return await owner.superviseProject({
    kind: 'workspace',
    workspace: { id: 'workspace-a', serverId: 'home', machineId: 'machine-a', rootPath: root, createdAtMs: 1 },
    declaration: { workspaceRefId: 'workspace-a', selection: { kind: 'manifest', name: 'worker' } },
    requester: { serverId: 'home', accountId: 'bob', machineId: 'machine-a', installationId: 'installation-a' },
    cwd: root,
    serviceId: 'project:workspace-a:manifest:worker',
    specIdentity: 'reviewed-worker-effect',
    isCurrent: () => true,
    processSpec: {
      mode: nativeLifecycle ? {
        kind: 'native',
        instance: { adapter: { pluginId: 'acme.native', localId: 'compose' }, nativeResourceId: 'exact-requester-native-project' },
        lifecycle: nativeLifecycle,
      } : { kind: 'managedSpawn', endpointNone: true },
      startupTimeoutMs: 1_000,
    },
    authorizeLaunch: ({ signal }) => authorizeResolvedProjectExecLaunchForHost({
      signal,
      assertCurrent() {},
      projectLaunch: {
        status: 'ready', reviewedEffectDigest: 'reviewed-worker-effect',
        toolchain: { selection: { kind: 'host' }, root, platform: process.platform,
          io: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }) },
      },
      launch: { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: root, env: {}, release() {} },
    }),
  });
}

describe('Machine access-loss installation custody receiver', () => {
  function fixture(mode: 'plain' | 'e2ee' = 'plain', readLiveWorkInventory?: () => Promise<LiveWorkInventoryV1>,
    createMembers?: (resolveInstallationId: () => string) => AgentIsolationMemberOperations,
    cleanupRequesterMachineResources?: CleanupRequesterMachineTerminals, happyHomeDir?: string) {
    let installationId = 'installation-a';
    let current = true;
    let checks = 0;
    const machineAdmission = { actorAccountId: 'alice', custodianAccountId: 'alice',
      machineId: 'machine-a', installationId, role: 'manage' as const, encryptionMode: mode };
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine-a',
      ...(mode === 'plain' ? { encryptionMode: 'plain' as const }
        : { encryptionMode: 'e2ee' as const, encryptionKey: new Uint8Array(32).fill(23), encryptionVariant: 'dataKey' as const }),
      logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'machine-a', resolveCustodianAccountId: async () => 'alice',
        resolveInstallationId: () => installationId,
        // Current Home admission is the replaced network boundary; all
        // transport parsing, receiver custody and authorization logic stay real.
        verifyMachineAdmission: async (input) => {
          checks += 1;
          return current && (input.custodySubjectAccountId === undefined || input.custodySubjectAccountId === 'bob');
        },
      }) });
    registerMachineAccessLossReceiver(rpc, { machineId: 'machine-a',
      serverId: 'home', readLiveWorkInventory,
      resolveInstallationId: () => installationId,
      memberOperations: createMembers?.(() => installationId),
      cleanupRequesterMachineResources, happyHomeDir, readHomeServerIdentityId: async () => 'home-identity',
    });
    const request = { method: `machine-a:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`,
      params: { v: 1, subjectAccountId: 'bob' }, authorization: MACHINE_ACCESS_LOSS_SERVER_ORIGIN, machineAdmission };
    return { rpc, request, revoke: () => { current = false; },
      replace: () => { installationId = 'replacement'; }, readAdmissionChecks: () => checks };
  }

  it.each(['plain', 'e2ee'] as const)('settles known-empty interactive custody over %s transport', async (mode) => {
    const { rpc, request } = fixture(mode);
    expect(await rpc.handleRequest(request)).toEqual({ kind: 'settled' });
  });

  it('closes the withdrawn requester logs even when member retirement cannot settle', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-access-loss-watch-'));
    const watches = createStablePluginUiResourceWatchOwner({ isPluginConsumerCurrent: () => false, readPluginOccurrenceId: () => null });
    const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => 'alice' });
    const unused = (): never => { throw new Error('Unavailable member target cannot execute native setup'); };
    let disposed = 0;
    try {
      await watches.openHost({ accountId: 'bob', subscriptionId: 'logs', resource: {
        hostRead: 'machines.services.logs', input: { serverId: 'home', machineId: 'machine-a', serviceId: 'service' },
        expectedGeneration: 'generation', sourceRevision: 'source',
      }, async bind() { return { digest: `sha256:${'a'.repeat(64)}`, dispose() { disposed++; } }; } });
      const { rpc, request } = fixture('plain', undefined, () => createAgentIsolationMemberOperations({
        observeExecution: operations.observeExecution, operations, serverId: 'home', activeServerDir: directory,
        readActivityInventory: () => null, captureMetadataPort: unused, target: () => null,
        effects: { platform: 'linux', installedCli: '/opt/happier/cli/current/happier',
          readRoots: () => [], readSessionsToReplace: () => 0, publishStatus: unused,
          elevation: { installationId: 'installation-a', installedCli: '/opt/happier/cli/current/happier', readPolicy: unused, observe: unused },
          backend: { observe: unused, apply: unused } },
      }), async ({ requesterAccountId }) => {
        await watches.retireHostAccount(requesterAccountId);
        return { kind: 'settled' };
      });
      expect(await rpc.handleRequest(request)).toEqual({ kind: 'incomplete' });
      expect(disposed).toBe(1);
    } finally { watches.retire(); await rm(directory, { recursive: true, force: true }); }
  });

  describe('member retirement on a Home access-loss delivery (no transport request id, as the Home forwards it)', () => {
    const members = (directory: string, operations: ReturnType<typeof createHostActionOperationRuntime>) =>
      (resolveInstallationId: () => string) => {
        const unused = (): never => { throw new Error('No native setup expected'); };
        return createAgentIsolationMemberOperations({
          observeExecution: operations.observeExecution, operations, serverId: 'home', activeServerDir: directory,
          readActivityInventory: () => createManagedActivityInventory({ producers: [] }), captureMetadataPort: unused,
          target: () => ({ homeServerIdentityId: 'home', machineId: 'machine-a', installationId: resolveInstallationId(),
            custodianAccountId: 'alice', encryptionMode: 'plain' }),
          effects: { platform: 'linux', installedCli: '/opt/happier/cli/current/happier',
            readRoots: () => [], readSessionsToReplace: () => 0, publishStatus: unused,
            elevation: { installationId: 'installation-a', installedCli: '/opt/happier/cli/current/happier', readPolicy: unused, observe: unused },
            backend: { observe: unused, apply: unused } },
        });
      };
    const settledResources: CleanupRequesterMachineTerminals = async () => ({ kind: 'settled' });

    it('settles when this Machine holds no member for the withdrawn person (no separate users)', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'happier-access-loss-no-member-'));
      try {
        const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => 'alice' });
        const { rpc, request } = fixture('plain', undefined, members(directory, operations), settledResources);
        expect(await rpc.handleRequest(request)).toEqual({ kind: 'settled' });
      } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it.skipIf(process.platform !== 'linux')('keeps a real member subject incomplete rather than retiring it without an identified request', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'happier-access-loss-member-'));
      try {
        await writeAgentIsolationMemberBinding(directory, { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home',
          requester: { serverId: 'home', accountId: 'bob', machineId: 'machine-a', installationId: 'installation-a' } }),
          agentUid: 2402, agentGid: 2402 });
        const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => 'alice' });
        const { rpc, request } = fixture('plain', undefined, members(directory, operations), settledResources);
        expect(await rpc.handleRequest(request)).toEqual({ kind: 'incomplete' });
        // A request that carries its identity reaches the operation; a failed native retirement stays incomplete.
        expect(await rpc.handleRequest({ ...request, requestId: 'rpc_00000000-0000-4000-8000-000000000001' }))
          .toEqual({ kind: 'incomplete' });
      } finally { await rm(directory, { recursive: true, force: true }); }
    });
  });

  it.skipIf(process.platform !== 'linux')('joins a re-dispatch to the member retirement already waiting for the natural boundary', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-access-loss-join-'));
    try {
      await writeAgentIsolationMemberBinding(directory, { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home',
        requester: { serverId: 'home', accountId: 'bob', machineId: 'machine-a', installationId: 'installation-a' } }),
        agentUid: 2403, agentGid: 2403 });
      // The withdrawn person's admitted work is still running; each retirement execution observes it once.
      let reads = 0;
      let active = true;
      const listeners = new Set<() => void>();
      const inventory = createManagedActivityInventory({ producers: [{
        read: () => {
          reads += 1;
          return { coverage: 'complete' as const, items: active ? [{ category: 'terminal' as const, ownerRef: 'bob-work', state: 'active' as const,
            attribution: { serverId: 'home', accountId: 'bob', machineId: 'machine-a', installationId: 'installation-a' } }] : [] };
        },
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      }] });
      const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => 'alice' });
      const unused = (): never => { throw new Error('No native setup expected'); };
      const { rpc, request } = fixture('plain', undefined, resolveInstallationId => createAgentIsolationMemberOperations({
        observeExecution: operations.observeExecution, operations, serverId: 'home', activeServerDir: directory,
        readActivityInventory: () => inventory, captureMetadataPort: unused,
        target: () => ({ homeServerIdentityId: 'home', machineId: 'machine-a', installationId: resolveInstallationId(),
          custodianAccountId: 'alice', encryptionMode: 'plain' }),
        effects: { platform: 'linux', installedCli: '/opt/happier/cli/current/happier',
          readRoots: () => [], readSessionsToReplace: () => 0, publishStatus: unused,
          elevation: { installationId: 'installation-a', installedCli: '/opt/happier/cli/current/happier', readPolicy: unused, observe: unused },
          backend: { observe: unused, apply: unused } },
      }), async () => ({ kind: 'settled' }));
      const first = rpc.handleRequest({ ...request, requestId: 'rpc_00000000-0000-4000-8000-00000000000a' });
      await vi.waitFor(() => expect(reads).toBe(1));
      const second = rpc.handleRequest({ ...request, requestId: 'rpc_00000000-0000-4000-8000-00000000000b' });
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(reads).toBe(1);
      active = false;
      for (const listener of listeners) listener();
      // No native setup is runnable here, so the joined retirement stays incomplete for the Home to re-dispatch.
      expect(await Promise.all([first, second])).toEqual([{ kind: 'incomplete' }, { kind: 'incomplete' }]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('reads the reconnect census without verifying back and refuses the next request after withdrawal', async () => {
    let checksAtIngress = -1;
    const current = fixture('plain', async () => {
      checksAtIngress = current.readAdmissionChecks();
      current.revoke();
      return { coverage: 'complete', items: [] };
    });
    const census = { ...current.request, params: { v: 1, kind: 'requesters' } };
    expect(await current.rpc.handleRequest(census)).toEqual({ kind: 'requesters', accountIds: [], coverage: 'complete' });
    expect(current.readAdmissionChecks()).toBe(checksAtIngress);
    expect(await current.rpc.handleRequest(census)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });

  it('leaves an admitted requester Project worker running after authenticated access loss', async () => {
    const owner = createProjectServiceOwner();
    const worker = await startRequesterWorker(owner);
    const { rpc, request } = fixture();
    try {
      expect(await rpc.handleRequest(request)).toEqual({ kind: 'settled' });
      expect(worker.snapshot().state).toBe('running');
      expect(owner.listProjectServices()).toEqual([worker]);
    } finally {
      await owner.dispose();
    }
  });

  it('recovers sessionless native work from the actual live inventory without a live Session', async () => {
    const owner = createProjectServiceOwner();
    const worker = await startRequesterWorker(owner);
    const inventory = createManagedActivityInventory({ producers: [owner.activity] });
    const { rpc, request } = fixture('plain', inventory.read);
    try {
      const census = { ...request, params: { v: 1, kind: 'requesters' } };
      expect(await rpc.handleRequest(census)).toEqual({ kind: 'requesters', accountIds: ['bob'], coverage: 'complete' });
      expect(worker.snapshot().state).toBe('running');
      expect(await rpc.handleRequest(request)).toEqual({ kind: 'settled' });
      expect(worker.snapshot().state).toBe('running');
      expect(await rpc.handleRequest(census)).toEqual({ kind: 'requesters', accountIds: ['bob'], coverage: 'complete' });
    } finally {
      inventory.dispose();
      await owner.dispose();
    }
  });

  it('skips Environment services in startup requester reconciliation without incomplete coverage', async () => {
    const owner = createProjectServiceOwner();
    let stops = 0;
    const service = await owner.superviseProject({ kind: 'environment', serverId: 'home', machineId: 'machine-a',
      environmentId: 'production', environmentInstanceId: 'production-a', deploymentId: 'deploy-a', composeService: 'web',
      serviceId: 'production-a/web', specIdentity: 'deploy-a', isCurrent: () => true,
      release: { environmentId: 'production', environmentInstanceId: 'production-a', deploymentId: 'deploy-a',
        machineId: 'machine-a', installationId: 'installation-a', rootPath: process.cwd(), manifestFingerprint: 'exact-a',
        assertCurrent: async () => {}, commit: async () => {}, abort: async () => {} },
      nativeEffects: { keys: [{ kind: 'composeProject', dockerEndpoint: 'local', projectName: 'production-a' }] },
      releaseObservation: async () => {},
      processSpec: { mode: { kind: 'native', builtinLifecycle: {
        inspect: async () => ({ phase: 'running', readiness: 'ready', endpoint: null }),
        stop: async () => { stops++; return { status: 'stopped' }; },
      } } },
    });
    const inventory = createManagedActivityInventory({ producers: [owner.activity] });
    const { rpc, request } = fixture('plain', inventory.read);
    try {
      expect(await rpc.handleRequest({ ...request, params: { v: 1, kind: 'requesters' } }))
        .toEqual({ kind: 'requesters', accountIds: [], coverage: 'complete' });
      expect(await rpc.handleRequest(request)).toEqual({ kind: 'settled' });
      expect(service.snapshot().nativePhase).toBe('running');
      expect(owner.listProjectServices()).toEqual([service]);
      expect(stops).toBe(0);
    } finally { inventory.dispose(); await owner.dispose(); }
  });

  it('keeps incomplete attribution visible while returning only exact-installation live requester subjects', async () => {
    const attribution = { serverId: 'home', accountId: 'bob', machineId: 'machine-a', installationId: 'installation-a' };
    const { rpc, request } = fixture('plain', async () => ({ coverage: 'unknown', items: [
      { category: 'terminal', ownerRef: 'terminal', state: 'active', attribution },
      { category: 'finite', ownerRef: 'operation', state: 'unknown', attribution },
      { category: 'service', ownerRef: 'other-installation', state: 'active', attribution: { ...attribution, accountId: 'cara', installationId: 'retired' } },
      { category: 'finite', ownerRef: 'retained-output', state: 'settled', attribution: { ...attribution, accountId: 'history-only' } },
      { category: 'input', ownerRef: 'unattributed', state: 'active', attribution: { kind: 'unknown' } },
    ] }));
    const census = { ...request, params: { v: 1, kind: 'requesters' } };
    expect(await rpc.handleRequest(census)).toEqual({ kind: 'requesters', accountIds: ['bob'], coverage: 'unknown' });
    expect(await rpc.handleRequest({ ...census, authorization: undefined })).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });

  it('completes an admitted census under its captured installation and refuses the next request after replacement', async () => {
    let replace = () => {};
    const current = fixture('plain', async () => {
      replace();
      return { coverage: 'complete', items: [{ category: 'terminal', ownerRef: 'terminal', state: 'active',
        attribution: { serverId: 'home', accountId: 'bob', machineId: 'machine-a', installationId: 'installation-a' } }] };
    });
    replace = current.replace;
    const census = { ...current.request, params: { v: 1, kind: 'requesters' } };
    expect(await current.rpc.handleRequest(census))
      .toEqual({ kind: 'requesters', accountIds: ['bob'], coverage: 'complete' });
    expect(await current.rpc.handleRequest(census)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });

  it.skipIf(process.platform !== 'linux').each(['live', 'retained'] as const)(
    'keeps retained member subjects when installation changes during the admitted %s census read', async phase => {
      const directory = await mkdtemp(join(tmpdir(), 'happier-access-loss-census-'));
      const member = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home',
        requester: { serverId: 'home', accountId: 'retained-member', machineId: 'machine-a', installationId: 'installation-a' } }),
        agentUid: 2401, agentGid: 2401 };
      const unused = (): never => { throw new Error('Read-only census must not execute setup or cleanup'); };
      const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => 'alice' });
      let replace = () => {};
      let nativeReads = 0;
      let targetReads = 0;
      try {
        await writeAgentIsolationMemberBinding(directory, member);
        const current = fixture('plain', async () => {
          if (phase === 'live') replace();
          return { coverage: 'complete', items: [] };
        }, resolveInstallationId => createAgentIsolationMemberOperations({
          observeExecution: operations.observeExecution, operations, serverId: 'home',
          readActivityInventory: () => null, activeServerDir: directory, captureMetadataPort: unused,
          target: () => {
            targetReads++;
            return { homeServerIdentityId: 'home', machineId: 'machine-a', installationId: resolveInstallationId(),
              custodianAccountId: 'alice', encryptionMode: 'plain' };
          },
          effects: { platform: 'linux', installedCli: '/opt/happier/cli/current/happier',
            readRoots: () => [], readSessionsToReplace: () => 0, publishStatus: unused,
            elevation: { installationId: 'installation-a', installedCli: '/opt/happier/cli/current/happier', readPolicy: unused, observe: unused },
            // Native account observation is the OS boundary. The committed
            // private binding remains a recovery subject if its user is gone.
            backend: { observe: async step => {
              nativeReads++;
              if (phase === 'retained') replace();
              return { stepId: step.id, status: 'drifted', facts: { present: false } };
            }, apply: unused },
          },
        }));
        replace = current.replace;
        const census = { ...current.request, params: { v: 1, kind: 'requesters' } };
        expect(await current.rpc.handleRequest(census))
          .toEqual({ kind: 'requesters', accountIds: ['retained-member'], coverage: 'unknown' });
        expect(nativeReads).toBe(1);
        expect(targetReads).toBe(1);
        expect(await current.rpc.handleRequest(census)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
        expect(nativeReads).toBe(1);
        expect(targetReads).toBe(1);
      } finally { await rm(directory, { recursive: true, force: true }); }
    });

  describe('the sign-in a saved trigger keeps here for somebody else', () => {
    const machine = { serverId: 'home', machineId: 'machine-a', installationId: 'installation-a' };
    const triggerId = AutomationTriggerIdSchema.parse('bob-trigger');
    async function savedTriggers(run: 'none' | 'admitted' = 'none') {
      const directory = await mkdtemp(join(tmpdir(), 'happier-access-loss-trigger-'));
      const app = fastify();
      const origin = 'http://access-loss-trigger.test';
      const kit = createWorkflowRunStorageTestkit({ runId: 'admitted', machineId: machine.machineId, state: 'running', origin: {
        kind: 'automation', automationId: 'bob-automation', cause: { kind: 'trigger', triggerId, triggerRevision: 0, triggerKind: 'schedule',
          occurrenceKey: AutomationOccurrenceKeyV1Schema.parse(Buffer.alloc(32, 7).toString('base64url')), occurredAt: 1, evidence: { scheduledFor: 1 } } } });
      let running = run === 'admitted';
      app.get('/v1/account/profile', async request => ({ id: request.headers.authorization?.slice('Bearer '.length) }));
      app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null }));
      app.post(WORKFLOW_RUN_STORAGE_HTTP_PATH, async () => ({ runs: running ? [kit.run()] : [] }));
      await app.ready();
      const restore = installAxiosFastifyAdapter({ app, origin });
      const retain = async (accountId: string, scopeId: string, automationId?: string) => await retainWorkflowRequesterCredentials({
        happyHomeDir: directory, scopeId, ...(automationId ? { automationId } : {}), attribution: { ...machine, accountId },
        credentials: { token: accountId, encryption: null } });
      await retain('bob', triggerId, 'bob-automation');
      await retain('bob', 'bob-direct-run');
      await retain('cara', 'cara-trigger', 'cara-automation');
      const kept = async () => {
        const scopes = await listWorkflowRequesterCredentialScopes({ ...machine, happyHomeDir: directory });
        if (scopes.status !== 'ready') throw new Error(scopes.reason);
        return scopes.bindings.map(scope => scope.sessionId).sort();
      };
      return { directory, kept, finishRun: async () => {
        running = false;
        for (const scopeId of [triggerId, 'bob-direct-run']) {
          await settleWorkflowRequesterCredentialRetirement({ ...machine, happyHomeDir: directory, scopeId, serverHttpBaseUrl: origin });
        }
      }, receiver: () => fixture('plain', async () => ({ coverage: 'complete', items: [] }), undefined, undefined, directory),
      atHome: async <T>(work: () => Promise<T>) => await runWithServerHttpBaseUrl(origin, work),
      close: async () => { restore(); await app.close(); await rm(directory, { recursive: true, force: true }); } };
    }

    it('is deleted when their access ends while this computer is on, and nobody else\'s is', async () => {
      const saved = await savedTriggers();
      try {
        const { rpc, request } = saved.receiver();
        expect(await saved.atHome(() => rpc.handleRequest({ ...request, params: { ...request.params, remainingRole: 'use' } })))
          .toEqual({ kind: 'settled' });
        expect(await saved.kept()).toEqual(['bob-direct-run', 'bob-trigger', 'cara-trigger']);
        expect(await saved.atHome(() => rpc.handleRequest(request))).toEqual({ kind: 'settled' });
        expect(await saved.kept()).toEqual(['cara-trigger']);
      } finally { await saved.close(); }
    });

    it('does not say it is gone when this computer could not remove it', async () => {
      const saved = await savedTriggers();
      const stored = dirname(requesterSessionCredentialPath({ happyHomeDir: saved.directory, sessionId: triggerId,
        attribution: { serverId: machine.serverId }, scope: 'workflow_trigger' }));
      try {
        const { rpc, request } = saved.receiver();
        await chmod(stored, 0o000);
        expect(await saved.atHome(() => rpc.handleRequest(request))).toEqual({ kind: 'incomplete' });
        await chmod(stored, 0o700);
        expect(await saved.kept()).toEqual(['bob-direct-run', 'bob-trigger', 'cara-trigger']);
      } finally { await chmod(stored, 0o700); await saved.close(); }
    });

    it('is deleted when their access becomes Restricted', async () => {
      const saved = await savedTriggers();
      try {
        const { rpc, request } = saved.receiver();
        expect(await saved.atHome(() => rpc.handleRequest({ ...request, params: { ...request.params, remainingClass: 'restricted' } })))
          .toEqual({ kind: 'settled' });
        expect(await saved.kept()).toEqual(['cara-trigger']);
      } finally { await saved.close(); }
    });

    it('names its person at the reconnect, so access that ended meanwhile deletes it', async () => {
      const saved = await savedTriggers();
      try {
        const { rpc, request } = saved.receiver();
        expect(await saved.atHome(() => rpc.handleRequest({ ...request, params: { v: 1, kind: 'requesters' } })))
          .toEqual({ kind: 'requesters', accountIds: ['bob', 'cara'], coverage: 'complete' });
        // Asking deletes nothing; only the Home's word that access ended does.
        expect(await saved.kept()).toEqual(['bob-direct-run', 'bob-trigger', 'cara-trigger']);
        expect(await saved.atHome(() => rpc.handleRequest(request))).toEqual({ kind: 'settled' });
        expect(await saved.kept()).toEqual(['cara-trigger']);
      } finally { await saved.close(); }
    });

    // The Home ends the sign-in itself once this settles, so it may not settle before that Run ended.
    it.each([{}, { remainingClass: 'restricted' }])('stays for a Run that already started and goes when that Run ends (%o)', async remaining => {
      const saved = await savedTriggers('admitted');
      try {
        const { rpc, request } = saved.receiver();
        let settled = false;
        const outcome = saved.atHome(() => rpc.handleRequest({ ...request, params: { ...request.params, ...remaining } }))
          .finally(() => { settled = true; });
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(settled).toBe(false);
        expect(await saved.kept()).toEqual(['bob-direct-run', 'bob-trigger', 'cara-trigger']);
        await saved.finishRun();
        expect(await outcome).toEqual({ kind: 'settled' });
        expect(await saved.kept()).toEqual(['cara-trigger']);
      } finally { await saved.close(); }
    });
  });

  it('refuses forged and no-longer-current loss delivery without stopping Project work', async () => {
    const owner = createProjectServiceOwner();
    const worker = await startRequesterWorker(owner);
    const { rpc, request, revoke } = fixture();
    try {
      expect(await rpc.handleRequest({ ...request, authorization: undefined }))
        .toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      revoke();
      expect(await rpc.handleRequest(request)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      expect(worker.snapshot().state).toBe('running');
    } finally {
      await owner.dispose();
    }
  });
  it('refuses public/local/peer calls and author-supplied identity fields', async () => {
    const { rpc, request } = fixture();
    for (const refused of [
      { ...request, authorization: undefined },
      { ...request, authorization: { ...request.authorization, forged: true } },
      { ...request, machineAdmission: undefined },
      { ...request, machineAdmission: { ...request.machineAdmission, actorAccountId: 'bob' } },
      { ...request, machineAdmission: { ...request.machineAdmission, machineId: 'machine-b' } },
      { ...request, machineAdmission: { ...request.machineAdmission, installationId: 'replacement' } },
      { ...request, params: { ...request.params, serverId: 'another-home' } },
    ]) expect(await rpc.handleRequest(refused)).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
    expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS, {
      ...request.params, authorization: request.authorization, machineAdmission: request.machineAdmission,
    }, { verifiedPeerAuthority: 'present_user' })).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
  });
});
