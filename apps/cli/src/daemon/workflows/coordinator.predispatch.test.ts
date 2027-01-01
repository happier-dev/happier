import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createActionExecutor, type ActionExecuteFailure } from '@happier-dev/protocol/actions';
import { createWorkflowAccountRunActionOwner, openWorkflowAcceptedSnapshotStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1, type WorkflowAccountRunActionDeps } from '@happier-dev/protocol';
import { resolveBuiltinWorkflowDefinitionV1,
  type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { WorkflowActionOutputSchemasV1, WorkflowRunGetResultV1Schema, WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDeployInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTeardownNothingDeployedInputV1Schema, DeploymentTeardownRequestInputV1Schema } from '@happier-dev/protocol/deployments/deploymentTeardownRequestV1';
import { buildOwnServerDeploymentReceipt } from '@/deployments/targets/ownServer/buildReceipt';
import { withOwnServerBuildFixture } from '@/deployments/targets/ownServer/buildReceipt.testkit';
import { createOwnServerDeploymentExecutor } from '@/deployments/targets/ownServer/ownServerDeploymentExecutor';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowCoordinator } from './coordinator';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { DurableWorkflowCoordinatorStore } from './production';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

it('keeps nothing-deployed teardown empty-only when its schema is materialized', () => {
  const input = { serverId: 'home', environmentId: 'preview', expectedRevision: 1, requestKey: 'close',
    targetLinkId: 'target', expectedTargetLinkRevision: 1, reason: 'previewClosed',
    nothingDeployed: true, removeEnvironment: true };
  expect(DeploymentTeardownNothingDeployedInputV1Schema.safeParse(input).success).toBe(true);
  expect(DeploymentTeardownNothingDeployedInputV1Schema.safeParse({ ...input, volumes: [] }).success).toBe(true);
  expect(DeploymentTeardownNothingDeployedInputV1Schema.safeParse({ ...input,
    volumes: [{ machineId: 'machine-a', name: 'preview_pg_data', disposition: 'keep' }] }).success).toBe(false);
});

it.each(['machine_unavailable', 'RPC_FORBIDDEN', 'invalid_input'] as const)(
  'retains typed preparation failure %s and replays preview close only on explicit Retry', async errorCode => {
    const machineId = 'preview-machine', accountId = 'account-1';
    const runs = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
    const storage: WorkflowAccountRunActionDeps['storage'] = { execute: async (operation, options) => {
      const id = String(operation.runId);
      let run = runs.get(id);
      if (!run && operation.operation === 'get' && operation.prepareAdmission) {
        return { run: null, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId: id, accountId }) };
      }
      if (!run && operation.operation === 'admit') {
        run = createWorkflowRunStorageTestkit({ runId: id, accountId, machineId, origin: { kind: 'direct' } });
        runs.set(id, run);
      }
      if (!run) throw Object.assign(new Error('Missing Run'), { code: 'run_not_found' });
      return run.execute(operation, options);
    } };
    const owner = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => accountId,
      definitions: { get: async () => { throw new Error('Replay must retain accepted close'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
      randomBytes: () => { throw new Error('Plain Account'); },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
        readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
    });
    const input = DeploymentTeardownRequestInputV1Schema.parse({ serverId: 'home', environmentId: 'preview',
      reason: 'previewClosed', machines: [machineId], volumes: [{ machineId, name: 'preview_pg_data', disposition: 'delete', confirmation: 'preview_pg_data' }] });
    const definition = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'close', actionId: 'deployments.teardown',
      input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])) }] };
    const context = { surface: 'cli' as const, authority: 'present_user' as const, callerPermissionMode: 'default' as const,
      serverId: 'home', externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory: '/repo' } } };
    const runId = randomUUID();
    await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
      source: { kind: 'inline', definition } }), context });
    let offline = true, preparations = 0, teardownDispatches = 0;
    const failure = { ok: false, errorCode, error: errorCode, effectAttempted: false,
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error',
        errorCode: errorCode === 'invalid_input' ? 'invalid_input' : 'machine_unavailable', httpStatus: 403 } } satisfies ActionExecuteFailure;
    // Only the deployment transport is replaced: the Action preparer, Workflow
    // coordinator, accepted-snapshot replay and storage readers remain real.
    const transport: NonNullable<Parameters<typeof createActionExecutor>[0]['deploymentAction']> = async id => {
      if (id === 'deployments.environments.get') {
        preparations++;
        return offline ? failure : { ok: true, environment: createDeploymentEnvironmentHeaderV1({ id: 'preview' }), targetLinks: [] };
      }
      teardownDispatches++;
      return { ok: true, environmentId: 'preview', revision: 1, nothingDeployed: true, environmentRemoved: true };
    };
    const execute = async (id: string) => {
      const persisted = await storage.execute({ operation: 'get', runId: id });
      const envelope = (persisted as { acceptedEnvelope: string }).acceptedEnvelope;
      const snapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: id } });
      const store = createInMemoryWorkflowCoordinatorStore();
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), deploymentAction: transport,
        resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(transport) });
      const coordinator = createWorkflowCoordinator({ store, executeStep: async () => { throw new Error('No Agent step'); },
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
        action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true, serverId: 'home' }),
          observeRun: async () => { throw new Error('No Agent Run'); } } });
      if (snapshot.kind !== 'available') throw new Error(snapshot.kind);
      const result = await coordinator.run({ ...snapshot.content, runId: id });
      return { result, row: store.list().find(row => row.blockId === 'close') };
    };
    const first = await execute(runId);
    expect(first.result).toMatchObject({ state: 'failed', reason: failure.failureCause.errorCode });
    expect(first.row).toMatchObject({ lifecycle: 'failed', failureCause: failure.failureCause });
    if (errorCode !== 'invalid_input') expect(first.row?.reasonMessage).toMatch(/offline.*Retry/i);
    expect(first.row?.execution).toBeUndefined();
    expect(teardownDispatches).toBe(0);
    // The persisted parent transition is the storage boundary of the executor.
    const original = runs.get(runId)!;
    await original.execute({ operation: 'transition', runId, expectedRevision: original.run().revision,
      state: 'failed', custodyState: 'settled',
      checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: randomUUID(),
          nextSequence: '2', frontier: { nextBlockOrdinal: 1, paused: false } } })) });
    const preparedBeforeReconnect = preparations;
    offline = false;
    expect(original.run().state).toBe('failed');
    expect(preparations).toBe(preparedBeforeReconnect);
    const detail = WorkflowRunGetResultV1Schema.parse(await owner.execute({ actionId: 'workflow.run.get', input: { runId }, context }));
    const retryId = randomUUID();
    await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId: retryId,
      source: { kind: 'inline', definition: detail.authoredDefinition, replay: { runId } } }), context });
    const retry = await execute(retryId);
    expect(retry.result).toMatchObject({ state: 'succeeded' });
    expect(retry.row?.execution).toMatchObject({ input });
    expect(preparations).toBe(preparedBeforeReconnect + 1);
    expect(teardownDispatches).toBe(1);
  });

it.each([
  { name: 'unavailable Environment', errorCode: 'deployment_unavailable', hosted: false, state: 'interrupted', lifecycle: 'failed' },
  { name: 'a Team-hosted Environment with a shared key', errorCode: 'deployment_access_denied', hosted: true,
    state: 'interrupted', lifecycle: 'failed' },
  { name: 'a Team-hosted Environment when Home does not answer', errorCode: 'outcome_unknown', hosted: true,
    state: 'outcome_uncertain', lifecycle: 'outcome_uncertain' },
])('settles a scheduled Deploy for $name', async ({ errorCode, hosted, state, lifecycle }) => {
  const machineId = 'runner';
  const serverId = 'srv_deployment_home';
  const accountId = 'runner-account';
  const environmentId = 'private-environment';
  const targetLinkId = 'selected-target';
  const hostedCredential = { resourceId: 'broker:shared-saved-secret', resourceRevision: 1 };
  const path = `/v1/deployments/environments/${environmentId}`;
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
    provenance: { v: 1, kind: 'account', authority: 'account_automation' },
  })).toString('base64url')}.signature`;
  const submissions: unknown[] = [];
  const hostedEnvironment = hosted ? createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId,
    owner: { kind: 'team', teamId: 'team' }, controllerMachineId: null, buildMachineId: undefined, runtimeTargetLinkId: targetLinkId }) : undefined;
  const targetLinks = hosted ? [createDeploymentTargetLinkHeaderV1({ id: targetLinkId, environmentId,
    targetKind: 'vercel', state: 'configured', machines: [], members: [], activeDeploymentId: undefined,
    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } } })] : [];
  const home = vi.spyOn(axios, 'request').mockImplementation(async ({ url, method, data }) => {
    const requestedPath = new URL(String(url)).pathname;
    if (method?.toUpperCase() === 'POST' && hosted) {
      expect(requestedPath).toBe(path + '/deploy');
      submissions.push(data);
      if (state === 'outcome_uncertain') throw new axios.AxiosError('socket hang up', 'ECONNRESET');
      return { status: 403, data: { ok: false, error: 'deployment_access_denied' } };
    }
    expect(method?.toUpperCase()).toBe('GET');
    expect(requestedPath).toBe(path);
    if (!hosted) return { status: 404, data: { ok: false, error: 'deployment_unavailable' } };
    return { status: 200, data: {
      ok: true, environment: hostedEnvironment, targetLinks,
    } };
  });
  const reads = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    expect(path).toBe('/v1/account/encryption');
    return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
  });
  onTestFinished(() => { home.mockRestore(); reads.mockRestore(); });
  const executor = createCliActionExecutorFromCredentials({
    credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
    serverId, serverIdentityId: serverId, serverApiUrl: 'https://scheduled-deploy.test', machineId,
  });
  const store = createInMemoryWorkflowCoordinatorStore();
  const coordinator = createTestWorkflowCoordinator({
    store,
    executeStep: async () => { throw new Error('No Agent step'); },
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
    action: {
      executor,
      buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true, serverId }),
      observeRun: async () => { throw new Error('A refused Deploy launches no Run'); },
      observeOperation: async () => { throw new Error('A refused Deploy launches no operation'); },
    },
  });
  const run = {
    runId: randomUUID(),
    definition: {
      version: 1 as const, inputs: [], defaults: {},
      blocks: [{ kind: 'action' as const, id: 'deploy', actionId: 'deployments.deploy', input: {
        serverId: { kind: 'literal' as const, value: serverId },
        environmentId: { kind: 'literal' as const, value: environmentId },
        targetLinkId: { kind: 'literal' as const, value: targetLinkId },
        ...(hosted ? {
          hostedCredential: { kind: 'literal' as const, value: hostedCredential },
          commitSha: { kind: 'literal' as const, value: 'a'.repeat(40) },
        } : {}),
      } }],
    },
    inputs: {},
    automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule',
      triggerRevision: 1, occurredAt: 1, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 1 } }),
    executionTarget: { kind: 'detached_run' as const },
    authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
  };
  await expect(coordinator.run(run)).resolves.toMatchObject({ state, reason: errorCode });
  expect(store.list().find(row => row.blockId === 'deploy')).toMatchObject({
    lifecycle, reason: errorCode,
  });
  const requests = home.mock.calls.length;
  if (!hosted) expect(requests).toBe(1);
  await expect(coordinator.run(run)).resolves.toMatchObject({ state, reason: errorCode });
  expect(home).toHaveBeenCalledTimes(requests);
  expect(submissions).toEqual(hosted ? [expect.objectContaining({ environmentId, targetLinkId, hostedCredential })] : []);
});

it('settles pre-effect deployments.deploy target refusal as failed/interrupted without replay instead of outcome_uncertain', async () => {
  const machineId = 'deploy-machine';
  const accountId = 'account-1';
  const runId = randomUUID();
  const rootRecordId = randomUUID();
  const input = DeploymentDeployInputV1Schema.parse({
    serverId: 'home',
    environmentId: 'prod-env',
    targetLinkId: 'prod-target',
    expectedRevision: 8,
    expectedTargetLinkRevision: 1,
    requestKey: 'move-deploy-rate-limited',
    contentArtifactId: 'candidate',
    contentHeaderVersion: 1,
    contentBodyVersion: 1,
    services: ['web'],
  });
  const definition = {
    version: 1 as const,
    inputs: [],
    defaults: {},
    blocks: [{
      kind: 'action' as const,
      id: 'deploy',
      actionId: 'deployments.deploy',
      input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal' as const, value }])),
    }],
  };
  const details = {
    kind: 'deploymentImageResolutionFailure',
    service: 'web',
    reference: 'postgres:17',
    reason: 'deployment_image_rate_limited',
  } as const;
  const failureCause = {
    phase: 'deployment.native.image.registry.deployment_image_rate_limited',
    errorClass: 'Error',
    errorCode: 'deployment_image_rate_limited',
    httpStatus: null,
  } as const;
  const preEffectRefusal: ActionExecuteFailure = {
    ok: false,
    errorCode: 'native_failed',
    error: 'The registry rate limit prevented resolving image postgres:17 for service web.',
    effectAttempted: false,
    details,
    failureCause,
  };
  let deployCalls = 0;
  const transport: NonNullable<Parameters<typeof createActionExecutor>[0]['deploymentAction']> = async id => {
    if (id === 'deployments.environments.get') {
      return {
        ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: input.environmentId, revision: 8 }),
        targetLinks: [createDeploymentTargetLinkHeaderV1({ id: input.targetLinkId, environmentId: input.environmentId })],
      };
    }
    deployCalls++;
    return preEffectRefusal;
  };
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    deploymentAction: transport,
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(transport),
  });
  const boundary = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' } });
  const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
  const owner = createWorkflowAccountRunActionOwner({ storage: { execute: async (operation, options) => {
    if (operation.operation === 'get' && operation.prepareAdmission && !boundary.acceptedEnvelope()) {
      return { run: null, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId, accountId }) };
    }
    return boundary.execute(operation, options);
  } }, resolveAccountId: async () => accountId,
  definitions: { get: async () => { throw new Error('No external Workflow definition'); } },
  resolveEncryption: async () => ({ kind: 'available', witness }),
  normalizeAbsolutePath: path => path.startsWith('/') ? path : null,
  randomBytes: () => { throw new Error('Plain Account'); },
  resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true,
    readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } }),
  prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } }),
  observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
    runId, credentials: { token: 'test-token', encryption: null }, machineId, progress,
    getRun: async () => { throw new Error('Pre-effect refusal launched no work'); },
  }) });
  const caller = { surface: 'cli' as const, authority: 'present_user' as const, callerPermissionMode: 'default' as const,
    serverId: 'home', externalActionTarget: { kind: 'machine' as const, machineId, project: { machineId, directory: '/repo' } } };
  await owner.execute({ actionId: 'workflow.run.start', input: WorkflowRunStartRequestV1Schema.parse({ runId,
    source: { kind: 'inline', definition } }), context: caller });
  const envelope = boundary.acceptedEnvelope();
  if (!envelope) throw new Error('Expected the admitted Deploy Workflow');
  const snapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ envelope: parseWorkflowStoredContentEnvelopeV1(envelope),
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId } });
  if (snapshot.kind !== 'available') throw new Error(snapshot.kind);
  const checkpoint = { kind: 'happier.workflow-checkpoint.v1' as const, rootRecordId, nextSequence: '1',
    frontier: { nextBlockOrdinal: 0, paused: false } };
  const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint }));
  const root = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
      sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'root', invocationPath: { blockId: '$root', scope: [] },
      attempt: '0', logicalInvocationRecordId: rootRecordId } }));
  await boundary.execute({ operation: 'initialize', runId, expectedRevision: boundary.run().revision,
    checkpointEnvelope, rootInvocation: { id: rootRecordId, contentEnvelope: root } });
  const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, machineId, parentAttempt: 0,
    rootRecordId, checkpoint, revision: boundary.run().revision, encryption: { witness, runCrypto: { mode: 'plain' } },
    authoredDefinition: snapshot.content.authoredDefinition, definition: snapshot.content.definition, storage: boundary });
  const coordinator = createWorkflowCoordinator({
    store,
    rootInvocationRecordId: rootRecordId,
    executeStep: async () => { throw new Error('No Agent step'); },
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
    action: {
      executor,
      buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true, serverId: 'home' }),
      observeRun: async () => { throw new Error('No Agent Run'); },
      observeOperation: async () => { throw new Error('No operation launched on pre-effect refusal'); },
    },
  });
  const runInput = { ...snapshot.content, runId };
  const first = await coordinator.run(runInput);
  expect(first).toMatchObject({ state: 'interrupted', reason: 'native_failed' });
  const failed = boundary.rows().find(row => row.index.lifecycle === 'failed');
  if (!failed) throw new Error('Expected the retained Deploy invocation');
  expect(deployCalls).toBe(1);
  // Re-entering the same Run never auto-replays the failed attempt.
  expect(await coordinator.run(runInput)).toMatchObject({ state: 'interrupted', reason: 'native_failed' });
  expect(deployCalls).toBe(1);
  await boundary.execute({ operation: 'transition', runId, expectedRevision: boundary.run().revision,
    state: 'interrupted', checkpointEnvelope: boundary.checkpointEnvelope() });
  const exact = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await owner.execute({
    actionId: 'workflow.run.invocations.get', input: { runId, invocationId: failed.index.id }, context: caller }));
  expect(exact.invocation).toMatchObject({ index: { lifecycle: 'failed' },
    progress: { reason: { code: 'native_failed', message: preEffectRefusal.error, failureCause }, result: details },
    recoveryAvailability: { retry: { kind: 'available', causalInvocationIds: [failed.index.id] } } });
  expect(deployCalls).toBe(1);
});

const settledRestoreRefusal = {
  ok: false,
  errorCode: 'deployment_source_unavailable',
  error: 'deployment_source_unavailable (restore)',
  details: {
    serverId: 'home', environmentId: 'prod-env', targetLinkId: 'prod-target', deploymentId: 'join-deploy',
    logsAvailable: false, failure: { code: 'deployment_source_unavailable', phase: 'restore' },
  },
} satisfies ActionExecuteFailure;

it.each<[label: string, failure: Error | ActionExecuteFailure, lifecycle?: 'outcome_uncertain' | 'failed']>([
  ['the connection closes before the reply', new Error('Connection closed before the Deploy reply')],
  ['missing effectAttempted', { ok: false, errorCode: 'native_failed', error: 'rate limited' } satisfies ActionExecuteFailure],
  ['effectAttempted true', { ok: false, errorCode: 'native_failed', error: 'rate limited', effectAttempted: true } satisfies ActionExecuteFailure],
  ['action_failed with effectAttempted false', { ok: false, errorCode: 'action_failed', error: 'action_failed', effectAttempted: false } satisfies ActionExecuteFailure],
  ['outcome_unknown with effectAttempted false', { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', effectAttempted: false } satisfies ActionExecuteFailure],
  ['settled missing-folder restore', settledRestoreRefusal, 'failed'],
  ['restore with no settled receipt', { ok: false, errorCode: settledRestoreRefusal.errorCode,
    error: settledRestoreRefusal.error } satisfies ActionExecuteFailure],
])('classifies the Deploy Workflow step for %s and never replays', async (_label, failure, lifecycle = 'outcome_uncertain') => {
  const machineId = 'deploy-machine';
  const input = DeploymentDeployInputV1Schema.parse({
    serverId: 'home',
    environmentId: 'prod-env',
    targetLinkId: 'prod-target',
    expectedRevision: 8,
    expectedTargetLinkRevision: 1,
    requestKey: 'move-deploy-ambiguous',
    contentArtifactId: 'candidate',
    contentHeaderVersion: 1,
    contentBodyVersion: 1,
    services: ['web'],
  });
  const definition = {
    version: 1 as const,
    inputs: [],
    defaults: {},
    blocks: [{
      kind: 'action' as const,
      id: 'deploy',
      actionId: 'deployments.deploy',
      input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal' as const, value }])),
    }],
  };
  let deployCalls = 0;
  const transport: NonNullable<Parameters<typeof createActionExecutor>[0]['deploymentAction']> = async id => {
    if (id === 'deployments.environments.get') {
      return {
        ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: input.environmentId, revision: 8 }),
        targetLinks: [createDeploymentTargetLinkHeaderV1({ id: input.targetLinkId, environmentId: input.environmentId })],
      };
    }
    deployCalls++;
    if (failure instanceof Error) throw failure;
    return failure;
  };
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    deploymentAction: transport,
    resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(transport),
  });
  const store = createInMemoryWorkflowCoordinatorStore();
  const coordinator = createTestWorkflowCoordinator({
    store,
    executeStep: async () => { throw new Error('No Agent step'); },
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
    action: {
      executor,
      buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true, serverId: 'home' }),
      observeRun: async () => { throw new Error('No Agent Run'); },
      observeOperation: async () => { throw new Error('No operation snapshot'); },
    },
  });
  const runInput = {
    runId: randomUUID(),
    definition,
    inputs: {},
    executionTarget: { kind: 'session' as const },
    authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
    originSessionId: 'origin',
  };
  const first = await coordinator.run(runInput);
  expect(store.list().find(row => row.blockId === 'deploy')).toMatchObject({ lifecycle,
    ...(lifecycle === 'failed' ? { reason: settledRestoreRefusal.errorCode, result: settledRestoreRefusal.details } : {}),
  });
  if (lifecycle === 'outcome_uncertain') expect(first.state).toBe('outcome_uncertain');
  else expect(first).toMatchObject({ state: 'failed', reason: settledRestoreRefusal.errorCode });
  expect(deployCalls).toBe(1);
  expect(await coordinator.run(runInput)).toMatchObject({ state: first.state });
  expect(deployCalls).toBe(1);
});


it('retains a terminal native build failure from Deploy without authorizing replay', async () => {
  await withOwnServerBuildFixture(async ({ host, request, receipt, environment, nativeRequests }) => {
    receipt.deployment.state = 'queued';
    const admittedRequest = { ...request, receipt: { ...request.receipt, state: 'queued' as const } };
    const target = createOwnServerDeploymentExecutor({
      ...host,
      machineId: environment.environment.controllerMachineId!,
      dispatchMember: async () => { throw new Error('A failed build cannot reach activation'); },
      dispatchBuild: deploy => buildOwnServerDeploymentReceipt(host, deploy),
    });
    let outcome: ActionExecuteFailure | undefined;
    const transport: NonNullable<Parameters<typeof createActionExecutor>[0]['deploymentAction']> = async id => {
      if (id === 'deployments.environments.get') {
        return { ok: true, environment: environment.environment, targetLinks: environment.targetLinks.map(item => item.targetLink) };
      }
      const result = await target.execute(admittedRequest);
      if (result.ok) throw new Error('Expected the native build to fail');
      outcome = result;
      return result;
    };
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      deploymentAction: transport,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(transport),
    });
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createTestWorkflowCoordinator({
      store,
      executeStep: async () => { throw new Error('No Agent step'); },
      resolveWorkspace: async () => ({ ok: true, workspace: { machineId: host.machineId, directory: '/repo', checkoutRootPath: '/repo' } }),
      action: {
        executor,
        buildContext: async execution => ({ ...buildWorkflowActionContext(execution), bypassApprovals: true, serverId: host.serverId }),
        observeRun: async () => { throw new Error('No Agent Run'); },
        observeOperation: async () => { throw new Error('The receiving Deploy returns directly'); },
      },
    });
    const authored = resolveBuiltinWorkflowDefinitionV1('improve-through-experiments')?.definition;
    const visitor = authored?.blocks.find(block => block.id === 'visitor-experiment');
    if (visitor?.kind !== 'group') throw new Error('Expected the visitor experiment group');
    const authoredRounds = visitor.body.find(block => block.id === 'visitor-rounds');
    const finish = visitor.always?.find(block => block.id === 'visitor-finish');
    if (authoredRounds?.kind !== 'loop' || finish?.kind !== 'action') throw new Error('Expected the visitor loop and its cleanup');
    const round = authoredRounds.body[0];
    if (round?.kind !== 'group') throw new Error('Expected the visitor round group');
    const authoredDeploy = round.body.find(block => block.id === 'visitor-deploy');
    if (authoredDeploy?.kind !== 'action') throw new Error('Expected the visitor Deploy');
    const literal = (value: string | number | Record<string, string>) => ({ kind: 'literal' as const, value });
    const blocks: WorkflowBlock[] = [{
      ...visitor,
      onlyWhen: undefined,
      body: [{ ...authoredRounds, onlyWhen: undefined,
        repetition: { kind: 'until', maxIterations: 1, stopWhen: { kind: 'exists', value: literal('done') } },
        body: [{ ...round, body: [{ ...authoredDeploy, onlyWhen: undefined,
          input: Object.fromEntries(Object.entries(request.input).map(([key, value]) => [key, { kind: 'literal' as const, value }])),
        }], always: undefined }],
      }],
      always: [{ ...finish, onlyWhen: undefined, input: { ...finish.input,
        address: literal({ kind: 'visitors', serverId: host.serverId, environmentId: environment.environment.id, key: 'signup' }),
        endsAtMs: literal(2_000_000_000_000),
      } }],
    }];
    const runInput = {
      runId: randomUUID(),
      definition: { version: 1, inputs: [], defaults: {}, blocks } satisfies WorkflowDefinitionV1,
      inputs: {},
      executionTarget: { kind: 'session' as const },
      authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
      originSessionId: 'origin',
    };
    const first = await coordinator.run(runInput);
    const row = store.list().find(row => row.blockId === 'visitor-deploy');
    expect(receipt.deployment.state, JSON.stringify({ outcome, first, reason: row?.reason })).toBe('failed');
    expect(outcome).toMatchObject({ errorCode: 'native_build_failed', effectAttempted: true,
      details: { deploymentId: receipt.deployment.id, failure: { phase: 'build' } } });
    expect(row).toMatchObject({
      lifecycle: 'failed', reason: 'native_build_failed', failureCause: outcome?.failureCause, result: outcome?.details,
    });
    expect(first).toMatchObject({ state: 'failed', reason: 'native_build_failed' });
    expect(store.list().find(row => row.blockId === 'visitor-finish')).toMatchObject({ lifecycle: 'completed' });
    // The executor can lose its claim after the group is saved and before the Home settles the Run.
    await expect(coordinator.run(runInput)).resolves.toMatchObject({ state: 'failed', reason: 'native_build_failed' });
    expect(nativeRequests.filter(request => request.args[0] === 'buildx' && request.args[1] === 'bake'
      && !request.args.includes('--print'))).toHaveLength(1);
    expect(nativeRequests.some(request => request.args.includes('up'))).toBe(false);
  }, { failBuild: true });
});
