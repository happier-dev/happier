import './composedWorkflowHarnessCases.composed.testkit';
import { accountId, createDirectRunKeyFixture, machineId, openRowProgress, projectDirectory, rowFor, sealDirectAccepted, sessionId, step, workflowDaemonProcess } from './composedWorkflowHarness.composed.testkit';
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { WorkflowDefinitionV1Schema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, getActionSpec, ActionIdSchema, ConnectedServiceBindingsV2IngressSchema, openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { RoleArtifactV1Schema } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { WorkflowRunStartRequestV1Schema, type WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { prepareWorkflowRunStartV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { buildWorkflowActionContext } from './daemonRuntime';
import { createWorkflowActionContextResolver } from './workflowActionContext';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '@happier-dev/protocol/account/settings/sessionAgentStartAllowListsV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


it.each(['shared', 'private', 'default', 'private with Workflow approval', 'withdrawn'] as const)('starts a Workflow Run with the requester’s %s Preset', async access => {
  const asksBeforeStart = access === 'private with Workflow approval';
  const runId = randomUUID();
  const directory = await projectDirectory();
  const requesterAccountId = 'preset-member';
  const { encryption, prepare, accountSecret } = await createDirectRunKeyFixture('e2ee', 1, requesterAccountId);
  const { runCrypto, keyCensus } = await prepare(runId, 3);
  const targetKey = 'agent:happier.agent.codex/codex';
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-preset',
    name: 'Release Preset', createdAt: 1, updatedAt: 1, preferredAgentTargetKey: targetKey,
    ...(access === 'default' ? {} : {
      preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: targetKey, modelId: 'preset-model' } },
      defaultPermissionModeByTargetKey: { [targetKey]: 'read-only' },
    }) });
  const input = {
    cwd: directory, intent: 'agent', instructions: 'Check the release', presetId: preset.id,
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
  };
  const workflowInput = { ...input, ...(access === 'shared' ? { waitForCompletion: true } : {}) };
  const workflowProfile = ApprovalProfileV1Schema.parse({
    id: 'ask-before-run', name: 'Ask before starting a Run',
    actions: { [EXECUTION_RUN_START_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } },
  });
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [],
    defaults: asksBeforeStart ? { approvalProfileId: workflowProfile.id } : {}, blocks: [{ kind: 'action',
    id: 'start-agent', actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: Object.fromEntries(Object.entries(workflowInput)
      .map(([key, value]) => [key, { kind: 'literal', value }])) }] };
  const starts: unknown[] = [];
  let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
  const presetRefusal = { executionRunStart: { runCreation: 'noRunCreated',
    refusal: { code: 'profile_unavailable', phase: 'agent_start_context' } } };
  const presetCause = { errorCode: 'target_unavailable', diagnostic: { reason: 'profile_unavailable' } };
  let withdrawn = false;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    readApprovalProfile: id => bindApprovalProfileV1([{ id: workflowProfile.id, profile: workflowProfile }], id),
    approvalsCreate: async ({ request }) => {
      approval = ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'preset-start-approval' };
    },
    approvalsGet: async () => approval ?? null,
    // The Preset owner's response and the native launch are host boundaries.
    profileActionExecute: async (request, context) => {
      expect(context.runtimeAccountId).toBe(requesterAccountId);
      if (context.actionCaller?.kind === 'workflowRun') {
        expect(context.actionCaller.authenticatedStarterV1?.requester.accountId).toBe(requesterAccountId);
      }
      expect(request).toMatchObject({ actionId: 'launch_profiles.read', input: { id: preset.id } });
      return { ok: true, result: withdrawn ? { status: 'unavailable', reason: 'not_found' } : {
        status: 'present', profile: preset,
        location: { kind: 'artifact', artifactId: preset.id, headerVersion: 1, bodyVersion: 1, access: access === 'shared' || access === 'withdrawn' ? 'view' : 'owner' },
      } };
    },
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
    executionRunStart: async (_sessionId, request) => {
      starts.push(request);
      return { runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call' };
    },
    executionRunWait: async (_sessionId, request) => {
      expect(request.runId).toBe('preset-child');
      // Withdraw access after the host has admitted the child.
      withdrawn = true;
      return { ok: true, status: 'succeeded', result: { run: {
        runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call',
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
      } } };
    },
  });
  const directly = () => executor.execute(EXECUTION_RUN_START_ACTION_ID_V1, input, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    runtimeAccountId: requesterAccountId, serverId: 'server-1', serverIdentityId: 'server-1', executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
  });
  const direct = await directly();
  expect(direct, JSON.stringify(direct)).toMatchObject({ ok: true });
  const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, runCrypto, accountId: requesterAccountId,
    authenticatedStarterV1: { requestRef: 'preset-workflow-request', requester: { serverId: 'server-1', accountId: requesterAccountId } } });
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, accountId: requesterAccountId,
    origin: { kind: 'direct' }, acceptedEnvelope, keyCensus });
  const selectedPreset = { launchProfileId: preset.id, permissionMode: 'read_only',
    backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    ...(access === 'default' ? { childSelection: 'agentDefault' }
      : { modelSelection: { agentTargetKey: targetKey, modelId: 'preset-model' } }) };
  expect(starts).toMatchObject([selectedPreset]);
  starts.length = 0;
  withdrawn = access === 'withdrawn';
  if (withdrawn) {
    expect(await directly()).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: presetRefusal, failureCause: presetCause });
  }
  const coordinate = workflowDaemonProcess({ directory, storage, encryption, accountId: requesterAccountId,
    credentials: { token: 'preset-member-token', encryption: { type: 'legacy', secret: accountSecret } },
    action: { executor, buildContext: async execution => ({
      ...buildWorkflowActionContext(execution), serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: requesterAccountId,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
      sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
      agentStartContext: { caller: { kind: 'originless', runId: execution.runId, runDepth: execution.workDepth },
        baseline: { machineId, directory }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4,
        callerPermissionCeiling: execution.authorization.admittedPermissionCeiling },
    }), observeRun: async () => { throw new Error('An immediate Run start does not observe the child'); } },
  });
  const result = await coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness: encryption.witness, acceptedEnvelope });
  const invocation = rowFor(storage, 'start-agent', runCrypto);
  const progress = invocation && openRowProgress(storage, invocation, runCrypto);
  if (asksBeforeStart) {
    expect(result).toMatchObject({ state: 'paused', reason: 'approval_required' });
    expect(invocation).toMatchObject({ lifecycle: 'waiting_for_approval' });
    expect(approval).toMatchObject({
      status: 'open', actionId: EXECUTION_RUN_START_ACTION_ID_V1,
      executionOriginV1: { approvalProfileId: workflowProfile.id, caller: { kind: 'workflowRun', runId } },
    });
    expect(starts).toEqual([]);
  } else if (access === 'withdrawn') {
    expect(result).toMatchObject({ state: 'failed', reason: 'target_unavailable' });
    expect(progress, JSON.stringify(result)).toMatchObject({
      reason: { code: 'target_unavailable', failureCause: presetCause },
    });
    expect(starts).toEqual([]);
  } else {
    expect(result, JSON.stringify(progress)).toMatchObject({ state: 'succeeded' });
    expect(starts).toMatchObject([selectedPreset]);
    if (access === 'shared') {
      expect(withdrawn).toBe(true);
      expect(await directly()).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: presetRefusal, failureCause: presetCause });
    }
  }
});

it.each(['with its own Agent', 'without an Agent'] as const)('starts an App-saved Workflow with a private Preset %s', async selection => {
  const directory = await projectDirectory();
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const workflowAgent = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const workflowAgentKey = buildBackendTargetKeyV2(workflowAgent);
  const presetAgent = selection === 'with its own Agent' ? buildConfiguredAcpAgentSelectionV1('private-review-agent').agentTarget : undefined;
  const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'release-preset',
    name: 'Release Preset', createdAt: 1, updatedAt: 1,
    ...(presetAgent ? { preferredAgentTargetKey: buildBackendTargetKeyV2(presetAgent) } : {}) });
  const connectedServices = ConnectedServiceBindingsV2IngressSchema.parse({ v: 2, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'workflow-account' },
  } });
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {
    agentTarget: workflowAgent, modelSelection: { v: 2, updatedAt: 1,
      ref: { source: 'native', agentTargetKey: workflowAgentKey, modelId: 'workflow-model' } },
    connectedServices, acpSessionModeId: 'plan',
    sessionConfigOptionOverrides: { v: 1, updatedAt: 1, overrides: { indexing: { value: false, updatedAt: 1 } } },
  }, blocks: [{ kind: 'action', id: 'start-agent', actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: {
    intent: { kind: 'literal', value: 'agent' },
    instructions: { kind: 'literal', value: 'Check the release' },
    presetId: { kind: 'literal', value: preset.id },
    retentionPolicy: { kind: 'literal', value: 'ephemeral' },
    runClass: { kind: 'literal', value: 'bounded' },
    ioMode: { kind: 'literal', value: 'request_response' },
  } }] });
  const starts: unknown[] = [];
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    profileActionExecute: async (request, context) => {
      expect(context.runtimeAccountId).toBe(accountId);
      expect(request).toMatchObject({ actionId: 'launch_profiles.read', input: { id: preset.id } });
      return { ok: true, result: { status: 'present', profile: preset,
        location: { kind: 'artifact', artifactId: preset.id, headerVersion: 1, bodyVersion: 1, access: 'owner' } } };
    },
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
    executionRunStart: async (_sessionId, request) => {
      starts.push(request);
      return { runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call' };
    },
  });
  const { encryption, admissionCensus } = await createDirectRunKeyFixture('plain');
  const stores = new Map<string, WorkflowRunStorageTestkit>();
  const externalActionTarget = { kind: 'machine', machineId, project: { machineId, directory } } as const;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage: { execute: (operation, options) => stores.get(operation.runId)!.execute(operation, options) },
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Release check' } }) },
    resolveEncryption: async () => encryption,
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))),
    } }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
      workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
  });
  const start = async (label: string, request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'metadata'>) => {
    const runId = randomUUID();
    const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
    stores.set(runId, storage);
    await expect(owner.execute({
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
      input: WorkflowRunStartRequestV1Schema.parse({ runId, ...request }),
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
        runtimeAccountId: accountId, serverId: 'server-1', serverIdentityId: 'server-1', externalActionTarget },
    })).resolves.toMatchObject({ admission: 'created', run: { id: runId } });
    starts.length = 0;
    const coordinate = workflowDaemonProcess({ directory, storage, encryption, accountId,
      credentials: { token: 'preset-owner-token', encryption: null },
      action: { executor, buildContext: async execution => ({
        ...buildWorkflowActionContext(execution), serverId: 'server-1', serverIdentityId: 'server-1', runtimeAccountId: accountId,
        externalActionTarget, sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        agentStartContext: { caller: { kind: 'originless', runId: execution.runId, runDepth: execution.workDepth },
          baseline: { machineId, directory }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 4,
          callerPermissionCeiling: execution.authorization.admittedPermissionCeiling },
      }), observeRun: async () => { throw new Error('An immediate Run start does not observe the child'); } },
    });
    const result = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
      accountCurrentness: encryption.witness, acceptedEnvelope: storage.acceptedEnvelope()! });
    const invocation = rowFor(storage, 'start-agent');
    const progress = invocation && openRowProgress(storage, invocation);
    expect(result, `${label}: ${JSON.stringify(progress)}`).toMatchObject({ state: 'succeeded' });
    expect.soft(starts, label).toMatchObject([presetAgent
      ? { launchProfileId: preset.id, backendTarget: presetAgent, childSelection: 'agentDefault' }
      : { launchProfileId: preset.id, backendTarget: workflowAgent, agentModeId: 'plan',
        sessionConfigOptionOverrides: { overrides: { indexing: { value: false } } },
        modelSelection: { agentTargetKey: workflowAgentKey, modelId: 'workflow-model' }, connectedServices }]);
    if (presetAgent) {
      expect.soft(starts[0], label).not.toHaveProperty('modelSelection');
      expect.soft(starts[0], label).not.toHaveProperty('connectedServices');
      expect.soft(starts[0], label).not.toHaveProperty('agentModeId');
      expect.soft(starts[0], label).not.toHaveProperty('sessionConfigOptionOverrides');
    }
    return { runId, storage, invocation, progress };
  };

  const original = await start('First admission', { source: { kind: 'saved', definitionId, revision } });
  if (!presetAgent) return;
  const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: original.runId },
    envelope: parseWorkflowStoredContentEnvelopeV1(original.storage.acceptedEnvelope()!) });
  if (accepted.kind !== 'available' || !original.invocation || !original.progress) {
    throw new Error('The saved Workflow Run did not retain its snapshot and Start run attempt');
  }
  const prepared = prepareWorkflowRunStartV1({ definition: accepted.content.authoredDefinition,
    acceptedContext: accepted.content, replay: { runId: original.runId } });
  await start('Run again', { source: prepared.source, inputs: prepared.inputs, metadata: prepared.metadata });
  await start('Test Step', { source: { kind: 'inline', sourceArtifactId: definitionId, definition,
    testStep: { fromOccurrencePath: original.progress.invocationPath,
      seed: { seededFromRunId: original.runId, sourceAttemptId: original.invocation.id } } } });
});

it.each([
  { label: 'Session keeps the default Role', actionId: null, source: 'default' },
  { label: 'Review uses its own reviewer and the default Preset saved secret', actionId: REVIEW_START_ACTION_ID_V1, source: 'secret' },
  { label: 'Review refuses the default Preset missing secret', actionId: REVIEW_START_ACTION_ID_V1, source: 'missing-secret' },
  { label: 'Delegate uses its own permission and the default Preset saved secret', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'secret' },
  { label: 'Delegate refuses the default Preset missing secret', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'missing-secret' },
  { label: 'Review with a plain default Preset', actionId: REVIEW_START_ACTION_ID_V1, source: 'plain' },
  { label: 'Delegate with a plain default Preset', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'plain' },
  { label: 'Review refuses its own Session Preset even when it matches the default', actionId: REVIEW_START_ACTION_ID_V1, source: 'review-preset' },
  { label: 'Delegate refuses its own Session Preset', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'step-preset' },
  { label: 'Delegate refuses a Session Role bound from a Workflow engine input', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'bound-role' },
  { label: 'Delegate refuses its own Session Role', actionId: SUBAGENTS_DELEGATE_START_ACTION_ID_V1, source: 'step-role' },
] as const)('starts an App-saved Workflow with a default Session Preset: $label', async ({ actionId, source }) => {
  const directory = await projectDirectory();
  const runId = randomUUID();
  const definitionId = randomUUID();
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const serverId = 'server-1';
  const address = { serverId, sessionId };
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const roleId = 'release-role';
  const modelId = 'release-model';
  const roleInstructions = 'Keep the release checklist current.';
  const role = RoleArtifactV1Schema.parse({
    name: 'Release Role', instructions: roleInstructionsFromTextV1(roleInstructions),
    runsAs: { kind: 'session' }, engine: { agentTargetKey }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true,
  });
  const secretName = 'RELEASE_TOKEN';
  const secretId = 'release-saved-secret';
  const secretValue = 'fixture-release-value';
  const preset = { ...LaunchProfileV2Schema.parse({
    v: SESSION_PRESET_BODY_VERSION, id: 'release-preset', name: 'Release Preset', createdAt: 1, updatedAt: 1,
    preferredAgentTargetKey: agentTargetKey,
    preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey, modelId } },
    ...(source === 'secret' || source === 'missing-secret' ? { envVarRequirements: [{ name: secretName, required: true }] } : {}),
    ...(source !== 'plain' && source !== 'bound-role' ? { startsAs: { kind: 'role', roleId } } : {}),
  }), ...(source === 'secret' ? { secretBindings: { [secretName]: secretId } } : {}) };
  const input = actionId === REVIEW_START_ACTION_ID_V1
    ? { target: { kind: 'detached' }, cwd: directory, scope: 'repository', instructions: 'Review the release.',
      reviewers: [{ kind: 'engine', engineId: 'codex', ...(source === 'review-preset' ? { launchProfileId: preset.id } : {}) }],
      permissionMode: 'read_only', then: 'report' }
    : { sessionId, permissionMode: 'read_only', instructions: 'Check the release.', backendTargetKeys: [agentTargetKey],
      ...(source === 'step-preset' ? { launchProfileId: preset.id } : {}),
      ...(source === 'step-role' ? { roleId } : {}) };
  const definition = WorkflowDefinitionV1Schema.parse({
    version: 1,
    inputs: source === 'bound-role' ? [{ name: 'engine', valueType: 'json', required: true }] : [],
    defaults: {
      ...(source === 'step-preset' || source === 'step-role' ? {} : { profileId: preset.id }),
    },
    blocks: [actionId === null ? step('launch') : { kind: 'action', id: 'launch', actionId,
      input: {
        ...Object.fromEntries(Object.entries(input).map(([field, value]) => [field, { kind: 'literal', value }])),
        ...(source === 'bound-role' ? { roleId: { kind: 'input', name: 'engine', path: ['role'] } } : {}),
      } }],
  });

  // Exercise the real Account Workflow owner and Action executor. Storage, catalog and launch are transport boundaries.
  const { encryption, admissionCensus } = await createDirectRunKeyFixture('plain');
  const storage = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, keyCensus: admissionCensus(runId) });
  const externalActionTarget = { kind: 'machine', machineId, project: { machineId, directory } } as const;
  const owner = createWorkflowRunActionOwner({
    resolveAccountId: async () => accountId,
    storage,
    definitions: { get: async () => ({ definitionId, revision, definition, metadata: { title: 'Release check' } }) },
    resolveEncryption: async () => encryption,
    resolveMaterializationContext: async () => ({ effects: {
      resolveTargetAvailability: async () => true,
      resolveSessionTarget: async target => target === sessionId
        || (target && typeof target === 'object' && !Array.isArray(target)
          && target.sessionId === sessionId && target.serverId === serverId)
        ? { address, machineId } : null,
      admitSessionAuthority: async target => target.address.sessionId === sessionId,
      readLaunchProfile: async id => id === preset.id ? preset : null,
      readRoleSelection: async id => id === roleId ? { settingsRoles: { [roleId]: role } } : {},
      readActionContract: async action => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(action)))),
    } }),
    admitProjectWorkspace: async () => ({ ok: true, prepareWorkspace: async () => ({ ok: true,
      workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }) }),
  });
  const admit = () => owner.execute({
    actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    input: WorkflowRunStartRequestV1Schema.parse({ runId, source: { kind: 'saved', definitionId, revision },
      ...(source === 'bound-role' ? { inputs: { engine: { role: roleId } } } : {}) }),
    context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'safe-yolo',
      runtimeAccountId: accountId, serverId, serverIdentityId: serverId, externalActionTarget },
  });
  if (source === 'step-role' || source === 'step-preset' || source === 'bound-role') {
    await expect(admit()).rejects.toMatchObject({ code: 'role_runs_as_mismatch', effectAttempted: false,
      details: { blockId: 'launch', roleId } });
    return;
  }
  await expect(admit()).resolves.toMatchObject({ admission: 'created', run: { id: runId } });

  const acceptedEnvelope = storage.acceptedEnvelope()!;
  if (actionId === null) {
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope),
    })).toMatchObject({ kind: 'available', content: { materializedLeaves: [
      { blockId: 'launch', selection: { profileId: preset.id }, role: { roleId, runsAs: { kind: 'session' } } },
    ] } });
    return;
  }

  const reviewRecords = createInMemoryReviewRecordPortV1();
  const { assertRequiredMachineSecrets, resolveSecretReferenceOverlayEnvironment } = await import('@/settings/secrets/secretReferenceOverlay');
  const backgroundStarts: Array<{ sessionId: string | null; request: unknown; secretEnvironment: Readonly<Record<string, string>> }> = [];
  let launchRefusal: unknown;
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    profileActionExecute: async request => {
      expect(request).toMatchObject({ actionId: 'launch_profiles.read', input: { id: preset.id } });
      return { ok: true, result: { status: 'present', profile: preset,
        location: { kind: 'artifact', artifactId: preset.id, headerVersion: 1, bodyVersion: 1, access: 'owner' } } };
    },
    roleActionExecute: async ({ input }) => {
      expect(input).toMatchObject({ roleId });
      return { roleId, role, shared: false, viewOnly: false, migratedFromV0_2: false };
    },
    reviewRecords: () => reviewRecords,
    reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
    executionRunStart: async (targetSessionId, request) => {
      // Run the launch's production secret resolution against a fixture Machine and Saved Secret store.
      try {
        assertRequiredMachineSecrets(request.requiredMachineSecretNames ?? [], {});
        const secretEnvironment = request.secretReferenceOverlay ? resolveSecretReferenceOverlayEnvironment({
          secretReferenceOverlay: request.secretReferenceOverlay,
          accountSettings: {},
          settingsSecretsReadKeys: [],
          savedSecretMaterializer: {
            readSharedResourceRevisionRefusal: () => null,
            resolve: ref => ref === secretId ? { status: 'ready', value: secretValue } : { status: 'missing' },
          },
        }) : {};
        backgroundStarts.push({ sessionId: targetSessionId, request, secretEnvironment });
      } catch (error) {
        launchRefusal = error;
        throw error;
      }
      return { runId: 'preset-child', callId: 'preset-call', sidechainId: 'preset-call' };
    },
  });
  const buildActionContext = createWorkflowActionContextResolver(async () => ({
    agentStartPolicySnapshot: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4,
      allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
  }) as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>);
  const coordinate = workflowDaemonProcess({ directory, storage, encryption, accountId,
    credentials: { token: 'preset-owner-token', encryption: null },
    action: { executor, buildContext: async execution => ({
      ...await buildActionContext(execution), serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
    }), observeRun: async () => ({ kind: 'observation_pending', code: 'execution_run_observation_unavailable' }) },
  });
  const result = await coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision,
    accountCurrentness: encryption.witness, acceptedEnvelope });
  const invocation = rowFor(storage, 'launch');
  const progress = invocation && openRowProgress(storage, invocation);
  const outcome = JSON.stringify({ result, progress });
  if (source === 'missing-secret') {
    expect(launchRefusal, outcome).toMatchObject({ code: 'provider_secret_missing', requirementName: secretName });
    expect(backgroundStarts).toEqual([]);
    return;
  }
  if (source === 'review-preset') {
    expect(result, outcome).toMatchObject({ state: 'failed', reason: 'role_runs_as_mismatch' });
    expect(backgroundStarts).toEqual([]);
    return;
  }
  expect(backgroundStarts, outcome).toMatchObject([{
    sessionId: actionId === REVIEW_START_ACTION_ID_V1 ? null : sessionId,
    request: { intent: actionId === REVIEW_START_ACTION_ID_V1 ? 'review' : 'delegate', backendTarget: agentTarget,
      permissionMode: 'read_only', launchProfileId: preset.id, modelSelection: { agentTargetKey, modelId } },
  }]);
  expect(backgroundStarts[0]?.request).not.toHaveProperty('roleId');
  if (source === 'secret') expect(backgroundStarts[0]?.secretEnvironment).toEqual({ [secretName]: secretValue });
});
