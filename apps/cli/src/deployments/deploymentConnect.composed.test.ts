import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { buildDeploymentConnectWorkflowDefinition } from '@happier-dev/deployments';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createTestWorkflowCoordinator, createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';

function fixture(options: {
  dataDeployOutcome?: 'succeeded' | 'failed' | 'running_unverified';
  consumerDeployOutcome?: 'succeeded' | 'failed' | 'running_unverified';
  withMachineSetup?: boolean;
  withRepositoryUpdate?: boolean;
  refuseSourceRequester?: boolean;
} = {}) {
  const {
    dataDeployOutcome = 'succeeded',
    consumerDeployOutcome = 'succeeded',
    withMachineSetup = false,
    withRepositoryUpdate = false,
    refuseSourceRequester = false,
  } = options;
  const calls: { id: string; input: Record<string, unknown> }[] = [];
  const store = createInMemoryWorkflowCoordinatorStore();
  const authored = buildDeploymentConnectWorkflowDefinition({
    serverId: 'home',
    requestId: 'connect-1',
    ...(withRepositoryUpdate ? {
      repositoryUpdate: {
        ref: 'main',
        composePath: 'compose.yaml',
        service: 'postgres',
        containerPort: 5432,
        hostAddress: '100.81.1.12',
        hostPort: 15432,
      },
    } : {}),
    dataUpdate: {
      serverId: 'home',
      environmentId: 'env-db',
      expectedRevision: 3,
      contentArtifactId: 'artifact-db',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
      patch: {
        ownServer: {
          serviceExports: [{
            key: 'postgres', service: 'postgres', containerPort: 5432, scheme: 'postgres',
            exposure: 'loopback', transport: { kind: 'iroh' },
          }],
        },
      },
    },
    ...(withMachineSetup ? {
      machineSetupApply: {
        homeId: 'home',
        machineId: 'machine-db',
        targets: [{
          homeId: 'home',
          machineId: 'machine-db',
          desiredRevision: 2,
          recipePlans: [],
          sources: [{ kind: 'direct', setup: {} }],
        }],
      },
    } : {}),
    bindings: {
      serverId: 'home',
      environmentId: 'env-app',
      expectedRevision: 5,
      remove: [],
      set: [
        { purpose: 'variable', name: 'DATABASE_URL', phase: 'runtime',
          source: { kind: 'reference', environmentId: 'env-db', export: 'postgres', via: 'auto' } },
        { purpose: 'variable', name: 'POSTGRES_PASSWORD', phase: 'runtime',
          source: { kind: 'secret', ref: 'happier:shared-secret:v1:db-pass-1', resourceRevision: 2 } },
      ],
    },
    dataDeploy: { serverId: 'home', environmentId: 'env-db', targetLinkId: 'link-db' },
    consumerDeploy: { serverId: 'home', environmentId: 'env-app', targetLinkId: 'link-app' },
  });

  const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async (id, raw) => {
    const input = raw as Record<string, unknown>;
    calls.push({ id, input });
    if (id === 'deployments.environments.update') {
      if (refuseSourceRequester) return { ok: false, errorCode: 'access_denied', error: 'access_denied' };
      return { ok: true, environmentId: 'env-db', revision: 4 };
    }
    if (id === 'deployments.bindings.set') return { ok: true, environmentId: 'env-app', revision: 6 };
    if (id === 'deployments.deploy') {
      const envId = input.environmentId;
      if (envId === 'env-db') {
        if (dataDeployOutcome === 'failed') return { ok: false, errorCode: 'deployment_failed', error: 'deployment_failed' };
        return { ok: true, environmentId: 'env-db', revision: 4, deploymentId: 'dep-db-1', deploymentRevision: 2, state: dataDeployOutcome };
      }
      if (envId === 'env-app') {
        if (consumerDeployOutcome === 'failed') return { ok: false, errorCode: 'deployment_failed', error: 'deployment_failed' };
        return { ok: true, environmentId: 'env-app', revision: 6, deploymentId: 'dep-app-1', deploymentRevision: 2, state: consumerDeployOutcome };
      }
    }
    throw new Error(`Unexpected deployment transport: ${id}`);
  };

  const machineSetupApply: NonNullable<ActionExecutorDeps['machineSetupApply']> = async ({ input }) => {
    calls.push({ id: 'machines.setup.apply', input: input as Record<string, unknown> });
    return { operationId: 'op-setup-1' };
  };

  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    deploymentAction,
    machineSetupApply,
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction, async ({ environmentId }) => ({
      ok: true, environment: { id: environmentId, projectSourceId: 'source-app', purpose: 'standard' },
    })),
  });

  const run = () => createTestWorkflowCoordinator({
    store,
    executeStep: async () => { throw new Error('Connect starts no Agent'); },
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'controller', directory: '/repo', checkoutRootPath: '/repo' } }),
    action: {
      executor,
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: 'home', bypassApprovals: true }),
      observeRun: async () => { throw new Error('Connect starts no child Run'); },
      observeOperation: async () => ActionOperationSnapshotV1Schema.parse({
        version: 1, title: 'Apply Setup', operationId: 'op-setup-1', revision: 2, actionId: 'machines.setup.apply',
        state: 'succeeded', scope: { accountId: 'account', machineId: 'machine-db' }, requestId: 'setup-req',
        createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported', result: { exitCode: 0 },
      }),
    },
  }).run({
    runId: 'connect-run',
    definition: authored.definition,
    inputs: authored.inputs,
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
    executionTarget: { kind: 'detached_run' },
  });

  return { calls, run, store };
}

describe('Cross-Machine Connect composed workflow execution (P45 R26)', () => {
  it('executes dataUpdate -> bindings -> dataDeploy -> consumerDeploy in order with zero machines.setup.apply when unchanged', async () => {
    const f = fixture();
    const result = await f.run();
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(f.calls.map(c => [c.id, c.input.environmentId])).toEqual([
      ['deployments.environments.update', 'env-db'],
      ['deployments.bindings.set', 'env-app'],
      ['deployments.deploy', 'env-db'],
      ['deployments.deploy', 'env-app'],
    ]);
    expect(f.calls[1]?.input).toMatchObject({
      environmentId: 'env-app',
      expectedRevision: 5,
      set: [
        { purpose: 'variable', name: 'DATABASE_URL', source: { kind: 'reference', environmentId: 'env-db', export: 'postgres', via: 'auto' } },
        { purpose: 'variable', name: 'POSTGRES_PASSWORD', source: { kind: 'secret', ref: 'happier:shared-secret:v1:db-pass-1', resourceRevision: 2 } },
      ],
    });
  });

  it('runs machines.setup.apply between dataUpdate and bindings when Machine-level private network requirements changed', async () => {
    const f = fixture({ withMachineSetup: true });
    const result = await f.run();
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(f.calls.map(c => c.id)).toEqual([
      'deployments.environments.update',
      'machines.setup.apply',
      'deployments.bindings.set',
      'deployments.deploy',
      'deployments.deploy',
    ]);
  });

  it('stops before consumerDeploy when dataDeploy fails so consumer never deploys against an unsettled data export', async () => {
    const f = fixture({ dataDeployOutcome: 'failed' });
    const result = await f.run();
    expect(result.state).not.toBe('succeeded');
    expect(f.calls.map(c => [c.id, c.input.environmentId])).toEqual([
      ['deployments.environments.update', 'env-db'],
      ['deployments.bindings.set', 'env-app'],
      ['deployments.deploy', 'env-db'],
    ]);
  });

  it('stops at dataDeployRecovery when dataDeploy settles running_unverified without starting consumerDeploy (N3)', async () => {
    const f = fixture({ dataDeployOutcome: 'running_unverified' });
    const result = await f.run();
    expect(result.state).not.toBe('succeeded');
    expect(f.calls.map(c => [c.id, c.input.environmentId])).toEqual([
      ['deployments.environments.update', 'env-db'],
      ['deployments.bindings.set', 'env-app'],
      ['deployments.deploy', 'env-db'],
    ]);
  });

  it('still accepts consumerDeploy settling running_unverified after dataDeploy succeeded (N3)', async () => {
    const f = fixture({ dataDeployOutcome: 'succeeded', consumerDeployOutcome: 'running_unverified' });
    const result = await f.run();
    expect(result).toMatchObject({ state: 'succeeded' });
    expect(f.calls.map(c => [c.id, c.input.environmentId])).toEqual([
      ['deployments.environments.update', 'env-db'],
      ['deployments.bindings.set', 'env-app'],
      ['deployments.deploy', 'env-db'],
      ['deployments.deploy', 'env-app'],
    ]);
  });

  it('refuses a cross-person requester at the source Environment with zero downstream effects (N4)', async () => {
    const f = fixture({ withMachineSetup: true, refuseSourceRequester: true });
    const result = await f.run();
    expect(result.state).not.toBe('succeeded');
    expect(f.calls.map(c => [c.id, c.input.environmentId])).toEqual([
      ['deployments.environments.update', 'env-db'],
    ]);
  });

  it('pauses at the reviewed repositoryUpdate merge gate with zero mutations until resumed, then runs dataUpdate -> machineSetup -> bindings -> deploys', async () => {
    const f = fixture({ withRepositoryUpdate: true, withMachineSetup: true });
    const paused = await f.run();
    expect(paused).toMatchObject({ state: 'waiting_for_review' });
    expect(f.calls).toEqual([]);
    const waitRecord = f.store.list().find(record => record.blockId === 'repositoryUpdate');
    expect(waitRecord).toBeDefined();
    if (!waitRecord) throw new Error('missing_repository_update_wait');
    await f.store.commitFact({
      key: waitRecord.key,
      lifecycle: 'completed',
      result: { decision: 'merged' },
      review: { decision: { kind: 'use_result', requestedFromContentRevision: waitRecord.contentRevision! } },
    });
    const resumed = await f.run();
    expect(resumed).toMatchObject({ state: 'succeeded' });
    expect(f.calls.map(c => c.id)).toEqual([
      'deployments.environments.update',
      'machines.setup.apply',
      'deployments.bindings.set',
      'deployments.deploy',
      'deployments.deploy',
    ]);
  });
});
