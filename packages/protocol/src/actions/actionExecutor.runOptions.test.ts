import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { describe, expect, it, vi } from 'vitest';
import { computeActionInputApprovalDigestV1 } from './decisionAuthority.js';
import { actionStartTargetUnavailableV1 } from './executor/actionStartDiagnostics.js';

import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';
import { ApprovalProfileV1Schema, resolveProfiledActionsSettingsV1 } from './approvalProfiles.js';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import type { ApiTokenGrantV1 } from '../auth/apiTokenGrant.js';
import { createActionExecutorWithEmptyAutomationPort } from './executor/actionAutomationAdmission.testkit.js';
import { createProfileOperations } from '../profiles/profileOperations.js';
import { createProfileActionExecuteV1 } from '../profiles/profileActionsV1.js';
import { ProfileRecordV1Schema } from '../profiles/profileRecordSchemaV1.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { ExecutionRunStartInputSchema } from './specs/executionRuns.js';
import { SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import { BUILT_IN_ROLES_V1 } from '../prompts/roles/builtInRolesV1.js';
import { buildAcpConfigOptionOverridesV1 } from '../sessions/metadata/metadataOverridesV1.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import type { AgentSessionConfigurationSnapshotV1 } from '../runtime/agentSessionConfigurationV1.js';
import { ExecutionRunStartRequestSchema } from '../execution/runs/startRequest.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { projectActionWorkflowSelectionInputV1 } from './executor/agentStartAdmission.js';
import { createInMemoryReviewRecordPortV1 } from '../reviews/reviewArtifactV1.testkit.js';
import { ReviewEngineInventorySchema } from '../reviews/reviewEngines.js';
import { FIX_AN_INCIDENT_EXAMPLE_V1 } from '../workflows/builtins/taskWorkExamples.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import * as llmTaskRunnerSelection from '../llm/tasks/llmTaskRunnerSelection.js';

function createDeps(overrides: Partial<ActionExecutorDeps> = {}): ActionExecutorDeps {
  const reviews = createInMemoryReviewRecordPortV1();
  return {
    // Every host that names a saved profile supplies this reader; the fixture keeps no saved profile.
    readApprovalProfile: async id => bindApprovalProfileV1([], id),
    reviewRecords: () => reviews,
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'm1' }),
    executionRunStart: vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' })),
    executionRunList: vi.fn(async () => ({})),
    executionRunGet: vi.fn(async () => ({})),
    detachedExecutionRunSend: vi.fn(async () => ({})),
    executionRunStop: vi.fn(async () => ({})),
    executionRunAction: vi.fn(async () => ({})),
    executionRunWait: vi.fn(async () => ({})),
    sessionOpen: vi.fn(async () => ({})),
    sessionFork: vi.fn(async () => ({})),
    sessionRollback: vi.fn(async () => ({})),
    sessionSpawnNew: vi.fn(async () => ({})),
    resolveAgentStartContext: async () => START_CONTEXT,
    pathsListRecent: vi.fn(async () => ({ items: [] })),
    machinesList: vi.fn(async () => ({ items: [] })),
    serversList: vi.fn(async () => ({ items: [] })),
    reviewEnginesList: vi.fn(async () => ({ items: [] })),
    agentsBackendsList: vi.fn(async () => ({ items: [] })),
    agentsModelsList: vi.fn(async () => ({ items: [] })),
    sessionSendMessage: vi.fn(async () => ({})),
    sessionPermissionRespond: vi.fn(async () => ({})),
    sessionUserActionAnswer: vi.fn(async () => ({})),
    sessionModeSet: vi.fn(async () => ({})),
    sessionModesList: vi.fn(async () => ({ items: [] })),
    sessionTargetPrimarySet: vi.fn(async () => ({})),
    sessionTargetTrackedSet: vi.fn(async () => ({})),
    sessionList: vi.fn(async () => ({})),
    sessionActivityGet: vi.fn(async () => ({})),
    resetGlobalVoiceAgent: vi.fn(),
    ...overrides,
  };
}

/**
 * DEC-2 / INV-1: Action surface resolution fails closed (see `actionSurfaceFailClosed.test.ts`),
 * so a call site must stamp the caller it models. These execution-run tests model the present-user
 * host that owns the executor — `apps/ui/sources/sync/ops/actions/defaultActionExecutor.ts` stamps
 * `'ui'`. The internal envelope-normalization case below models the execution-run RPC dispatcher
 * (`apps/cli/src/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction.ts` stamps `'agent'`
 * together with its exact current-Session corpus), which is the only production caller of the
 * agent-only `execution.run.ensure`.
 */
const UI_CALLER = { surface: 'ui' } as const;

it.each([false, true])('starts one side question with Machine inventory only for an explicit runner (%s)', async explicit => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const machinesAgentsList = vi.fn(async () => ({ items: [] }));
  using selectRunner = vi.spyOn(llmTaskRunnerSelection, 'resolveLlmTaskRunnerV1');
  const modelSelection = { agentTargetKey, providerConnectionId: null, modelId: 'model-1' };
  const connectedServices = { v: 2 as const, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'runner-account' },
  } };
  const sessionConfigOptionOverrides = buildAcpConfigOptionOverridesV1({
    updatedAt: 1, overrides: { effort: { value: 'low', updatedAt: 1 } },
  });
  const deps = createDeps({
    machinesAgentsList,
    readSideQuestionLaunchPreferences: async () => ({ machineId: 'host-machine', runner: explicit
      ? { v: 1, modelSelection, connectedServices, sessionConfigOptionOverrides, permissionMode: 'no_tools' }
      : { v: 1, mode: 'session' },
      replay: { kind: 'side_question.v1', strategy: 'recent_messages', maxSeedChars: 12000, transcriptAccess: true } }),
  });
  const result = await createActionExecutor(deps).execute('subagents.side_question.start', {
    sessionId: 's1', question: 'Why did the main task choose this approach?',
  }, UI_CALLER);
  expect(result).toMatchObject({ ok: true, result: { runId: 'run_1' } });
  expect(machinesAgentsList).toHaveBeenCalledTimes(explicit ? 1 : 0);
  expect(deps.executionRunStart).toHaveBeenCalledExactlyOnceWith('s1', expect.objectContaining({
    intent: 'side_question', instructions: 'Why did the main task choose this approach?',
    launchOrigin: { kind: 'session' }, runClass: 'bounded', retentionPolicy: 'resumable', ioMode: 'streaming',
    permissionMode: explicit ? 'no_tools' : 'read_only',
    replay: { kind: 'side_question.v1', strategy: 'recent_messages', maxSeedChars: 12000, transcriptAccess: true },
  }), expect.objectContaining({ targetMachineId: 'host-machine' }));
  const request = vi.mocked(deps.executionRunStart!).mock.calls[0]?.[1];
  if (explicit) expect(request).toMatchObject({
    backendTarget: parseBackendTargetKeyV2(agentTargetKey), modelSelection, connectedServices, sessionConfigOptionOverrides,
  });
  else expect(request).not.toHaveProperty('backendTarget');
  expect(selectRunner).not.toHaveBeenCalled();
});

it("keeps a side question about another person's Session outside it and says where it runs", async () => {
  const deps = createDeps({
    machinesAgentsList: vi.fn(async () => ({ items: [] })),
    readSideQuestionLaunchPreferences: async () => ({ machineId: 'my-machine', detached: true,
      runner: { v: 1, modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'model-1' } },
      replay: { kind: 'side_question.v1', strategy: 'recent_messages', maxSeedChars: 12000, transcriptAccess: true } }),
  });
  const result = await createActionExecutor(deps).execute('subagents.side_question.start', { sessionId: 's1', question: 'Why?' }, UI_CALLER);
  expect(result).toMatchObject({ ok: true, result: { runId: 'run_1', machineId: 'my-machine' } });
  expect(deps.executionRunStart).toHaveBeenCalledExactlyOnceWith(null, expect.objectContaining({
    intent: 'side_question', replay: { kind: 'side_question.v1', sessionId: 's1', strategy: 'recent_messages', maxSeedChars: 12000, transcriptAccess: true },
  }), expect.objectContaining({ targetMachineId: 'my-machine' }));
  // A launch origin would name the Session to everyone who reads the Run.
  expect(vi.mocked(deps.executionRunStart!).mock.calls[0]?.[1]).not.toHaveProperty('launchOrigin');
});
const UI_RUNTIME_ACCOUNT_CONTEXT = {
  ...UI_CALLER,
  serverId: 'server_1',
  hostReviewedChild: undefined,
  sessionApprovalConsents: null,
  // The executor creates this invocation-local callback; its identity is not caller input.
  executeHostReviewedChildAction: expect.any(Function),
};
const ACTIVE_TURN_AUTHORITY = {
  kind: 'admittedSessionInputV1',
  admittedPermissionCeiling: 'read-only',
} as const;
const RUN_DISPATCHER_CALLER = {
  surface: 'agent',
  defaultSessionId: 's1',
  sessionListAccess: 'current_session',
  callerPermissionMode: 'yolo',
  causalPermissionAuthority: ACTIVE_TURN_AUTHORITY,
} as const;

const RUN_START_BASE = {
  sessionId: 's1',
  intent: 'delegate',
  backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
  instructions: 'do it',
  permissionMode: 'read_only',
  retentionPolicy: 'ephemeral',
  runClass: 'bounded',
  ioMode: 'request_response',
} as const;

it('carries the exact review after a refused Run start and accepts it on retry', async () => {
  const actionId = 'execution.run.start';
  const input = RUN_START_BASE;
  const deps = createDeps({ readActionsSettings: () => ActionsSettingsV1Schema.parse({
    v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } },
  }) });
  const executor = createActionExecutor(deps);
  const start = (requestId: string, reviewDigest?: string) => executor.execute(actionId, input, {
    serverId: 'home', runtimeAccountId: 'alice', surface: 'ui', authority: 'present_user',
    actionCaller: { kind: 'host' }, interactivePresentation: 'unavailable', actionRequestId: requestId,
    ...(reviewDigest ? { presentUserConfirmation: {
      actionId, inputDigest: computeActionInputApprovalDigestV1(actionId, ExecutionRunStartInputSchema.parse(input)), reviewDigest, requestId,
      accountId: 'alice', serverId: 'home', target: null,
    } } : {}),
  });

  const ask = await start('ask');
  const refused = await start('stale-start', 'A'.repeat(43));
  const carried = {
    review: { actionArgs: expect.objectContaining({ sessionId: 's1', instructions: input.instructions }) },
    reviewDigest: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
    executionRunStart: { runCreation: 'noRunCreated' },
  };
  expect(ask).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required', details: carried });
  expect(refused).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required', details: carried });
  if (ask.ok || refused.ok) throw new Error('Expected the Start to ask for review');
  expect(refused.details).toMatchObject(ask.details as object);
  expect(deps.executionRunStart).not.toHaveBeenCalled();
  const { reviewDigest } = refused.details as { reviewDigest: string };
  const retried = await start('confirmed-start', reviewDigest);
  expect(retried, retried.ok ? undefined : retried.errorCode).toMatchObject({ ok: true, result: { runId: 'run_1' } });
  expect(deps.executionRunStart).toHaveBeenCalledTimes(1);
});

function createRunPresetActionPort(presetId: string, fields: () => Readonly<{ agentTargetKey?: string; permission?: 'read-only' | 'yolo'; crewId?: string; model?: false;
  connectedAccounts?: unknown; approvalProfileId?: string; effort?: string; workspaceWrites?: 'allow' | 'ask' | 'deny';
  secret?: 'personal' | 'stored' | 'deleted' | 'unbound'; capabilitySelection?: unknown; codingPromptBehaviorOverrides?: unknown }>) {
  return createProfileActionExecuteV1({ operations: createProfileOperations({
    readCatalog: () => {
      const { agentTargetKey, permission, crewId, model, connectedAccounts, approvalProfileId, effort, workspaceWrites, secret, capabilitySelection, codingPromptBehaviorOverrides } = fields();
      const record = ProfileRecordV1Schema.parse({
        v: 1, id: presetId, enabled: true, promptStack: [],
        secretBindings: secret && secret !== 'unbound' ? { DEPLOY_KEY: secret === 'personal' ? 'saved-key' : formatSharedSavedSecretRefV1(secret) } : {},
        definition: { kind: 'inline', profile: {
          v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Release checklist', createdAt: 1, updatedAt: 1,
          ...(crewId ? { startsAs: { kind: 'crew', crewId } } : {}),
          ...(connectedAccounts ? { connectedAccounts } : {}),
          ...(approvalProfileId ? { approvalProfileId } : {}),
          ...(capabilitySelection ? { capabilitySelection } : {}),
          ...(codingPromptBehaviorOverrides ? { codingPromptBehaviorOverrides } : {}),
          ...(effort || workspaceWrites ? { configuration: { model: { value: null, updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 1 },
            permissionIntent: { value: null, updatedAtMs: 1 }, ...workspaceWrites && { workspaceWrites },
            options: effort ? { reasoning_effort: { value: effort, updatedAtMs: 1 } } : {} } } : {}),
          ...(secret ? { envVarRequirements: [{ name: 'DEPLOY_KEY', kind: 'secret', required: true }] } : {}),
          ...(agentTargetKey ? { preferredAgentTargetKey: agentTargetKey,
            ...(model === false ? {} : { preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey, modelId: 'preset-model' } } }),
            ...(permission ? { defaultPermissionModeByTargetKey: { [agentTargetKey]: permission } } : {}) } : {}),
        } },
      });
      return { source: 'destination', authority: 'active', controlRevision: 1,
        control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0, inventory: [] } },
        status: 'ready', records: [{ record, revision: 1 }], diagnostics: [], referenceGuardRevision: 1 };
    },
    artifactsById: () => new Map(),
    writeRecord: async () => { throw new Error('A Run must not change its Preset'); },
    deleteRecord: async () => { throw new Error('A Run must not delete its Preset'); },
  }) });
}

it.each(['ui', 'cli'] as const)('starts a Run with its Preset’s workspace limit from %s', async surface => {
  const presetId = 'read-only-workspace';
  let workspaceWrites: 'allow' | 'ask' | 'deny' = 'allow';
  const deps = createDeps({ profileActionExecute: createRunPresetActionPort(presetId,
    () => ({ agentTargetKey: START_TARGET_KEY, permission: 'yolo', workspaceWrites })) });
  const executor = createActionExecutor(deps);
  const start = () => executor.execute('execution.run.start', { ...RUN_START_BASE, intent: 'agent',
    permissionMode: 'yolo', presetId }, { ...UI_CALLER, surface });
  expect(await start()).toMatchObject({ ok: true });
  const requests = vi.mocked(deps.executionRunStart!).mock.calls;
  expect(ExecutionRunStartRequestSchema.parse(requests[0]![1])).not.toHaveProperty('workspaceWrites', 'deny');
  workspaceWrites = 'deny';
  expect(await start()).toMatchObject({ ok: true });
  expect(ExecutionRunStartRequestSchema.parse(requests[1]![1])).toMatchObject({ workspaceWrites: 'deny' });
  workspaceWrites = 'ask';
  const askStart = await start();
  expect(askStart.ok).toBe(true);
  expect(ExecutionRunStartRequestSchema.parse(requests[2]![1])).toMatchObject({ workspaceWrites: 'ask' });
});

it('explains why a Run cannot start when its Preset is no longer visible', async () => {
  const deps = createDeps({ profileActionExecute: createProfileActionExecuteV1({
    operations: createProfileOperations({
      readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'inactive', control: null,
        controlRevision: 'absent', records: [], diagnostics: [], referenceGuardRevision: 1 }),
      writeRecord: async () => { throw new Error('Run start must not write a Preset'); },
      deleteRecord: async () => { throw new Error('Run start must not delete a Preset'); },
    }),
  }) });
  const { backendTarget: _backendTarget, permissionMode: _permissionMode, ...base } = RUN_START_BASE;
  const result = await createActionExecutor(deps).execute('execution.run.start', {
    ...base, intent: 'agent', presetId: 'former-team-preset',
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });

  expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable',
    error: expect.stringMatching(/Preset is no longer available.*Choose another Preset/),
    details: { executionRunStart: { runCreation: 'noRunCreated' },
      agentStartRefusal: { reason: 'profile_unavailable' } },
  });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it.each([
  { name: 'Preset only', target: true, permission: true, expected: 'read_only' },
  { name: 'a Preset without a model', target: true, permission: true, model: false, expected: 'read_only' },
  { name: 'explicit caller fields', target: true, permission: true, explicit: true, expected: 'default' },
  { name: 'Preset missing permission', target: true, permission: false, expected: 'read_only' },
  { name: 'Preset missing backend target', target: false, permission: false, explicitPermission: 'read_only', issue: 'backendTarget' },
  { name: 'without a Preset', target: true, permission: true, omitPreset: true, issue: 'permissionMode' },
  { name: 'a Session Role', target: true, permission: true, roleId: 'session-role' },
  { name: 'a Preset that starts a Crew', target: true, permission: true, crewId: 'release-crew' },
  { name: 'a backend that is not an Agent', target: true, permission: true, otherBackend: true },
] as const)('admits a Present User Run start with $name', async testCase => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const explicitTargetKey = 'agent:happier.agent.claude/claude';
  const presetId = 'saved-run-preset';
  const deps = createDeps({
    profileActionExecute: createRunPresetActionPort(presetId, () => ({
      agentTargetKey: testCase.target ? agentTargetKey : undefined,
      permission: testCase.permission ? 'read-only' : undefined,
      ...('crewId' in testCase ? { crewId: testCase.crewId } : {}),
      ...('model' in testCase ? { model: testCase.model } : {}),
    })),
    roleActionExecute: async () => ({ roleId: 'session-role', role: BUILT_IN_ROLES_V1.builder,
      shared: false, viewOnly: false, migratedFromV0_2: false }),
  });
  const { backendTarget: _backendTarget, permissionMode: _permissionMode, ...base } = RUN_START_BASE;
  const explicit = 'explicit' in testCase;
  const result = await createActionExecutor(deps).execute('execution.run.start', {
    ...base, intent: 'agent',
    ...('omitPreset' in testCase ? {} : { presetId }),
    ...('roleId' in testCase ? { roleId: testCase.roleId } : {}),
    ...('explicitPermission' in testCase ? { permissionMode: testCase.explicitPermission } : {}),
    ...(explicit ? { backendTarget: parseBackendTargetKeyV2(explicitTargetKey), permissionMode: 'default', modelId: 'explicit-model' } : {}),
    ...('otherBackend' in testCase ? { backendTarget: parseBackendTargetKeyV2('backend:review-bot') } : {}),
  }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
  if ('roleId' in testCase) {
    expect(result).toMatchObject({ ok: false, errorCode: 'role_runs_as_mismatch', details: {
      agentStartRefusal: { code: 'role_runs_as_mismatch', roleId: testCase.roleId },
      executionRunStart: { runCreation: 'noRunCreated' },
    } });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
    return;
  }
  if ('crewId' in testCase) {
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
    return;
  }
  if ('otherBackend' in testCase) {
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: {
      agentStartRefusal: { reason: 'selection_unavailable' }, executionRunStart: { runCreation: 'noRunCreated' },
    } });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
    return;
  }
  if ('issue' in testCase) {
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters',
      details: { issues: expect.arrayContaining([expect.objectContaining({ path: [testCase.issue] })]),
        executionRunStart: { runCreation: 'noRunCreated' } } });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
    return;
  }
  expect(result).toMatchObject({ ok: true, result: { runId: 'run_1' } });
  const [sessionId, request] = vi.mocked(deps.executionRunStart!).mock.calls[0]!;
  expect(sessionId).toBe('s1');
  // The API-token route signs this request as strict JSON, which has no undefined values.
  if (testCase.name === 'Preset only') expect(() => createCanonicalJsonSigningInput(request)).not.toThrow();
  const admitted = ExecutionRunStartRequestSchema.parse(request);
  expect(admitted.childSelection).toBe('model' in testCase ? 'agentDefault' : undefined);
  expect(admitted).toMatchObject({
    launchProfileId: presetId,
    backendTarget: parseBackendTargetKeyV2(explicit ? explicitTargetKey : agentTargetKey),
    permissionMode: testCase.expected,
    ...(explicit ? { modelId: 'explicit-model' }
      : 'model' in testCase ? {} : { modelSelection: { agentTargetKey, modelId: 'preset-model' } }),
  });
});

it.each([
  { sessionId: null, requestProfile: undefined, expected: 'builtin:external_restricted' },
  { sessionId: null, requestProfile: null, expected: null },
  { sessionId: 's1', requestProfile: undefined, expected: 'builtin:external_restricted' },
  { sessionId: null, requestProfile: undefined, expected: 'builtin:external_restricted', preset: true },
  { sessionId: null, requestProfile: undefined, unidentified: true },
] as const)('starts the Run of a Workflow under the profile its trigger chose once its person approves (Preset $preset, unidentified $unidentified, Session $sessionId, override $requestProfile)', async testCase => {
  const { sessionId, requestProfile } = testCase;
  const presetId = 'workflow-run-preset';
  const presetAgent = 'agent:happier.agent.codex/codex';
  const usesPreset = 'preset' in testCase;
  let presetReads = 0;
  let currentPresetAgent = presetAgent;
  const { backendTarget: _target, permissionMode: _permission, ...unresolvedRun } = RUN_START_BASE;
  const artifactId = 'run-approval';
  let stored: ApprovalRequestV2 | null = null;
  const deps = createDeps({
    ...(usesPreset ? { profileActionExecute: createRunPresetActionPort(presetId, () => {
      presetReads++;
      return { agentTargetKey: currentPresetAgent, permission: 'read-only' };
    }) } : {}),
    approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (!stored) throw new Error('Missing Run approval');
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async () => true,
  });
  const executor = createActionExecutor(deps);
  const account = { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' };
  const caller = { kind: 'workflowRun' as const, runId: 'workflow-1', authorization: {
    principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const,
  }, ...('unidentified' in testCase ? {} : { authenticatedStarterV1: {
    requestRef: 'workflow-1', requester: { serverId: account.serverIdentityId, accountId: account.runtimeAccountId },
  } }) };
  const result = await executor.execute('execution.run.start', {
    ...(usesPreset ? { ...unresolvedRun, presetId } : RUN_START_BASE), sessionId, intent: 'agent', cwd: '/workspace',
    ...(requestProfile === undefined ? {} : { approvalProfileId: requestProfile }),
  }, { surface: 'agent', authority: 'account_automation', actionCaller: caller, callerPermissionMode: 'read-only',
    executionRunWorkflowRunId: caller.runId, executionRunTargetMachineId: 'm1', defaultSessionId: 's1',
    causalPermissionAuthority: ACTIVE_TURN_AUTHORITY, approvalProfileId: 'builtin:external_restricted',
    ...account, actionRequestId: 'start-from-workflow',
    externalActionTarget: { kind: 'machine', machineId: 'm1' },
  });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
  if ('unidentified' in testCase) {
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(stored).toBeNull();
    return;
  }
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
  if (usesPreset) {
    expect(presetReads).toBe(1);
    expect(stored).toMatchObject({ actionArgs: { launchProfileId: presetId, permissionMode: 'read_only',
      backendTarget: parseBackendTargetKeyV2(presetAgent), modelSelection: { modelId: 'preset-model' } } });
    currentPresetAgent = 'agent:happier.agent.claude/claude';
  }
  const decision = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
    ...account, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    actionRequestId: 'decide-run-approval',
  });
  expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
  expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
  const [deliveredSession, launched] = vi.mocked(deps.executionRunStart!).mock.calls[0]!;
  expect(deliveredSession).toBe(sessionId);
  expect(launched.approvalProfileId).toBe(testCase.expected);
  if (usesPreset) {
    expect(presetReads).toBe(1);
    expect(launched).toMatchObject({ backendTarget: parseBackendTargetKeyV2(presetAgent),
      modelSelection: { agentTargetKey: presetAgent, modelId: 'preset-model' }, permissionMode: 'read_only' });
  }
});

const START_CONTEXT = {
  caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 },
  baseline: { machineId: 'm1', directory: '/workspace' },
  ledSubtreeSessionIds: [],
  workDepthLimit: 4,
  roles: {},
  callerPermissionCeiling: 'read-only',
} as const;
const START_TARGET_KEY = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } });

it.each([
  { sourceInputId: 'original-request' },
  { sourceInputId: 'worker-update-occurrence', requestLocalId: 'original-request' },
])('names the original request beside the public Run request of an Agent delegation ($sourceInputId)', async (source) => {
  const deps = createDeps();
  const response = await createActionExecutor(deps).execute('subagents.delegate.start', {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Check the outcome',
  }, {
    ...RUN_DISPATCHER_CALLER, authority: 'account_automation', actionCaller: START_CONTEXT.caller,
    sessionInputSource: { sourceSessionId: 's1', sourceTurnId: 'starting-turn', ...source, via: 'action' },
  });

  expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
  const [, request, options] = vi.mocked(deps.executionRunStart!).mock.calls[0]!;
  expect(ExecutionRunStartRequestSchema.parse(request).launchOrigin).toEqual({ kind: 'session', sessionId: 's1' });
  expect(options?.executionRunLaunchOrigin).toEqual({
    kind: 'session', sessionId: 's1', startedBy: { requestLocalId: 'original-request' },
  });
});

it.each([
  { actionId: 'execution.run.start', input: RUN_START_BASE },
  { actionId: 'subagents.delegate.start', input: { backendTargetKeys: [START_TARGET_KEY] } },
  { actionId: 'subagents.plan.start', input: { backendTargetKeys: [START_TARGET_KEY] } },
  { actionId: 'review.start', input: { scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }] } },
  { actionId: 'session.spawn_new', input: {
    executionTarget: { serverId: 'home', machineId: 'm1' }, directory: { kind: 'path', path: '/workspace' },
    agentTarget: parseBackendTargetKeyV2(START_TARGET_KEY),
  } },
] as const)('replays $actionId with the Agent’s admitted profile source', async ({ actionId, input }) => {
  for (const derived of [true, false]) {
    const artifactId = 'profile-source-approval';
    const profileId = 'custom:agent-start';
    const account = { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' };
    let stored: ApprovalRequestV2 | null = null;
    let currentDerived = derived;
    let sessionPolicyReads = 0;
    const profile = ApprovalProfileV1Schema.parse({ id: profileId, name: 'Release Review', approvalWaivedSurfaces: {
      'deployments.deploy': ['agent'],
    } });
    const readProfile = (id: string | null | undefined) => bindApprovalProfileV1([{
      id: profileId, profile, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
    }], id);
    const requesterPolicy = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      [actionId]: { approvalRequiredSurfaces: ['agent'] },
      'deployments.deploy': { approvalRequiredSurfaces: ['agent'] },
    } });
    const downstreamPolicy: unknown[] = [];
    const readPolicy = (id: string | null | undefined, teamOrGroupDerived: boolean | undefined) => {
      const { settings } = resolveProfiledActionsSettingsV1(requesterPolicy, id, {
        boundProfile: readProfile(id), approvalProfileTeamOrGroupDerived: teamOrGroupDerived,
      });
      downstreamPolicy.push(settings?.actions?.['deployments.deploy']?.approvalRequiredSurfaces ?? []);
    };
    const deps = createDeps({
      readActionApprovalProfileId: async () => {
        sessionPolicyReads++;
        return { approvalProfileId: profileId, approvalProfileTeamOrGroupDerived: currentDerived };
      },
      readApprovalProfile: readProfile,
      executionRunStart: async (_session, request, options) => {
        readPolicy(request.approvalProfileId, options?.approvalProfileTeamOrGroupDerived);
        return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
      },
      sessionSpawnNew: async args => {
        readPolicy(args.approvalProfileId, args.context?.approvalProfileTeamOrGroupDerived);
        return { type: 'success', disposition: 'created', sessionId: 'new-session',
          executionTarget: { serverId: 'home', machineId: 'm1' },
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
      },
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(stored!, request, { expectedStatus });
        if (transition.ok) stored = ApprovalRequestV2Schema.parse(request);
        return transition.ok ? { ok: true } : transition;
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const executor = createActionExecutor(deps);
    const started = await executor.execute(actionId, {
      ...(actionId === 'session.spawn_new' ? {} : { sessionId: 's1', instructions: 'Do the work' }), ...input,
    }, { ...RUN_DISPATCHER_CALLER, ...account, actionCaller: START_CONTEXT.caller, defaultSessionMachineId: 'm1',
      actionRequestId: 'start', actionsSettings: requesterPolicy });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
    expect(downstreamPolicy).toEqual([]);
    const readsAtAdmission = sessionPolicyReads;
    currentDerived = !derived;
    const decided = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
      ...account, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'decide',
    });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { execution: { ok: true } } });
    expect(downstreamPolicy).toEqual([derived ? ['agent'] : []]);
    expect(sessionPolicyReads).toBe(readsAtAdmission);
  }
});

it.each([
  { actionId: 'voice_agent.start', permissionMode: undefined, expected: 'default' },
  { actionId: 'voice_agent.start', permissionMode: 'read_only', expected: 'read_only' },
  { actionId: 'subagents.plan.start', permissionMode: undefined, expected: 'read_only' },
  { actionId: 'subagents.delegate.start', permissionMode: undefined, expected: 'workspace_write' },
] as const)('dispatches $actionId with $permissionMode as $expected', async ({ actionId, permissionMode, expected }) => {
  const requests: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
  const executor = createActionExecutor(createDeps({
    // Replace the machine transport; keep Action parsing, admission and Run validation real.
    executionRunStart: async (_sessionId, request) => {
      requests.push(ExecutionRunStartRequestSchema.parse(request));
      return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
    },
  }));
  expect(await executor.execute(actionId, {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Do the work',
    ...(permissionMode === undefined ? {} : { permissionMode }),
  }, UI_CALLER)).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
  expect(requests).toMatchObject([{ permissionMode: expected }]);
});

it.each([
  { actionId: 'subagents.delegate.start', named: undefined, expected: 'read_only' },
  { actionId: 'voice_agent.start', named: undefined, expected: 'read_only' },
  { actionId: 'subagents.delegate.start', named: 'workspace_write', expected: 'workspace_write' },
  { actionId: 'subagents.delegate.start', named: undefined, expected: 'read_only', workflow: true },
] as const)('$actionId keeps the Preset\'s read-only choice unless the caller names one ($named, Workflow $workflow)', async testCase => {
  const { actionId, named, expected } = testCase;
  const presetId = 'read-only-preset';
  const capabilitySelection = { mcp: { v: 1, managedServersEnabled: true,
    forceIncludeServerIds: ['preset-on'], forceExcludeServerIds: ['preset-off'] } };
  const explicitCapabilities = named ? { mcp: { ...capabilitySelection.mcp,
    forceIncludeServerIds: ['preset-off'], forceExcludeServerIds: ['preset-on'] } } : undefined;
  let presetReads = 0;
  const deps = createDeps({ profileActionExecute: createRunPresetActionPort(presetId, () => {
    presetReads++;
    return { agentTargetKey: START_TARGET_KEY, permission: 'read-only', capabilitySelection };
  }) });
  const executor = createActionExecutor(deps);
  const account = { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' };
  const result = await executor.execute(actionId, {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], launchProfileId: presetId, instructions: 'Do the work',
    ...(named ? { permissionMode: named, capabilitySelection: explicitCapabilities } : {}),
  }, 'workflow' in testCase
    ? { ...account, surface: 'agent', authority: 'account_automation', defaultSessionId: 's1', callerPermissionMode: 'yolo',
      actionCaller: { kind: 'workflowRun', runId: 'workflow-1', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } },
      executionRunWorkflowRunId: 'workflow-1', agentStartWorkDepth: 1 }
    : UI_CALLER);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(vi.mocked(deps.executionRunStart!).mock.calls.map(call => call[1])).toMatchObject([{
    launchProfileId: presetId, permissionMode: expected, modelSelection: { modelId: 'preset-model' },
    capabilitySelection: explicitCapabilities ?? capabilitySelection,
  }]);
  expect(presetReads).toBe(1);
});

it('carries the same Preset prompt behavior in a person and an Agent delegation', async () => {
  const presetId = 'delegation-prompt';
  const codingPromptBehaviorOverrides = { responseOptions: 'agent', planStepsGuidance: false, workingWithHelpersGuidance: false };
  const deps = createDeps({ profileActionExecute: createRunPresetActionPort(presetId, () => ({
    agentTargetKey: START_TARGET_KEY, permission: 'read-only', codingPromptBehaviorOverrides,
  })) });
  const executor = createActionExecutor(deps);
  const agent = await executor.execute('execution.run.start', { ...RUN_START_BASE, presetId }, RUN_DISPATCHER_CALLER);
  expect(agent, JSON.stringify(agent)).toMatchObject({ ok: true });
  const person = await executor.execute('subagents.delegate.start', {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], launchProfileId: presetId, instructions: 'Do the work',
  }, UI_CALLER);
  expect(person, JSON.stringify(person)).toMatchObject({ ok: true });
  expect(vi.mocked(deps.executionRunStart!).mock.calls.map(call =>
    ExecutionRunStartRequestSchema.parse(call[1]).codingPromptBehaviorOverrides))
    .toEqual([codingPromptBehaviorOverrides, codingPromptBehaviorOverrides]);
});

it.each(['preset', 'review', 'reviewer'] as const)('starts a Review Run with tool and prompt choices from the %s', async source => {
  const presetId = 'review-preset';
  const choices = {
    preset: { capabilitySelection: { mcp: { v: 1, forceIncludeServerIds: ['preset-tools'] } },
      codingPromptBehaviorOverrides: { responseOptions: 'agent' } },
    review: { capabilitySelection: { mcp: { v: 1, forceIncludeServerIds: ['review-tools'] } },
      codingPromptBehaviorOverrides: { planStepsGuidance: false } },
    reviewer: { capabilitySelection: { mcp: { v: 1, forceIncludeServerIds: ['reviewer-tools'] } },
      codingPromptBehaviorOverrides: { planStepsGuidance: true } },
  };
  const deps = createDeps({
    profileActionExecute: createRunPresetActionPort(presetId, () => ({ agentTargetKey: START_TARGET_KEY, ...choices.preset })),
    reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }),
  });
  const result = await createActionExecutor(deps).execute('review.start', {
    sessionId: 's1', scope: 'repository', instructions: 'Review the change', launchProfileId: presetId,
    ...(source !== 'preset' ? choices.review : {}),
    reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY, ...(source === 'reviewer' ? choices.reviewer : {}) }],
  }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    executionRunTargetMachineId: 'm1', expectedSessionMachineId: 'm1' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  const request = ExecutionRunStartRequestSchema.parse(vi.mocked(deps.executionRunStart!).mock.calls[0]?.[1]);
  expect(request).toMatchObject(choices[source]);
  expect(request.intentInput).toMatchObject({ reviewers: [choices[source]] });
});

it('shows the Preset\'s read-only choice in the review a person confirms before delegating', async () => {
  const presetId = 'read-only-preset';
  const deps = createDeps({ profileActionExecute: createRunPresetActionPort(presetId, () => ({ agentTargetKey: START_TARGET_KEY, permission: 'read-only' })) });
  const result = await createActionExecutor(deps).execute('subagents.delegate.start', {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], launchProfileId: presetId, instructions: 'Do the work',
  }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
    actionRequestId: 'start', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'subagents.delegate.start': { approvalRequiredSurfaces: ['ui'] } } }) });
  expect(result).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required',
    details: { review: { actionArgs: { launchProfileId: presetId, permissionMode: 'read_only' } } } });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it('delegates to a Role without an Agent of its own on the Session\'s Agent', async () => {
  const deps = createDeps();
  const result = await createActionExecutor(deps).execute('subagents.delegate.start', {
    sessionId: 's1', roleId: 'helper', instructions: 'Do the work',
  }, UI_CALLER);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { results: [{ ok: true, result: { runId: 'run_1' } }] } });
  // The Session host fills in its own Agent, as for `execution.run.start` with only a Role.
  const [, request] = vi.mocked(deps.executionRunStart!).mock.calls[0]!;
  expect(request).toMatchObject({ roleId: 'helper', intent: 'delegate' });
  expect(request.backendTarget).toBeUndefined();
});

it('refuses one Preset for several Agents instead of leaving it out', async () => {
  const deps = createDeps({ profileActionExecute: createRunPresetActionPort('one-agent', () => ({ agentTargetKey: START_TARGET_KEY, permission: 'read-only' })) });
  expect(await createActionExecutor(deps).execute('subagents.delegate.start', { sessionId: 's1', launchProfileId: 'one-agent',
    backendTargetKeys: [START_TARGET_KEY, 'agent:happier.agent.claude/claude'], permissionMode: 'read_only', instructions: 'Do the work',
  }, UI_CALLER)).toMatchObject({ ok: false, errorCode: 'execution_run_profile_requires_single_engine' });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it.each([
  { preset: { secret: 'personal' as const }, started: true },
  { preset: { connectedAccounts: [{ purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'auth' },
    choice: { account: 'own' } }] }, started: false },
])('keeps or refuses what a Preset without an Agent sets up for a Role Run (started $started)', async ({ preset, started }) => {
  const deps = createDeps({
    profileActionExecute: createRunPresetActionPort('any-agent', () => preset),
    roleActionExecute: async () => ({ roleId: 'helper', shared: false, viewOnly: false, migratedFromV0_2: false,
      role: { ...BUILT_IN_ROLES_V1.builder, runsAs: { kind: 'background_run', intent: 'delegate' }, engine: undefined } }),
    sessionStatusGet: async () => ({ session: { id: 's1', machineId: 'm1' } }),
    readCrewRunSetupConnectedServiceFacts: async () => ({ purposes: [], resources: [] }),
  });
  const { backendTarget: _backendTarget, ...base } = RUN_START_BASE;
  const result = await createActionExecutor(deps).execute('execution.run.start', { ...base, presetId: 'any-agent', roleId: 'helper' },
    { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
  if (started) expect(vi.mocked(deps.executionRunStart!).mock.calls[0]?.[1], JSON.stringify(result)).toMatchObject({
    secretReferenceOverlay: { v: 1, bindings: { DEPLOY_KEY: { ref: 'saved-key' } } } });
  else {
    expect(result).toMatchObject({ ok: false, errorCode: 'connected_services_default_unavailable' });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
  }
});

const PRESET_ACCOUNT_SERVICE = { pluginId: 'test.accounts', localId: 'auth' };
const PRESET_ACCOUNT_PURPOSE = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'auth' };

it.each([
  { actionId: 'execution.run.start', sessionId: 's1' },
  { actionId: 'execution.run.start', sessionId: null },
  { actionId: 'subagents.delegate.start', sessionId: 's1' },
  { actionId: 'review.start', sessionId: 's1' },
] as const)('$actionId (Session $sessionId) uses the account, effort and Saved Secret its Preset names, or refuses', async ({ actionId, sessionId }) => {
  const presetId = 'client-work';
  const listSecrets = vi.fn(async () => { throw new Error('A start must not list Saved Secrets'); });
  const account = { service: PRESET_ACCOUNT_SERVICE, accountId: 'client-account' };
  const start = async (preset: Readonly<{ connectedAccounts?: unknown; effort?: string; secret?: 'personal' | 'stored' | 'deleted' | 'unbound' }>,
    options: Readonly<{ reader?: false; caller?: Record<string, unknown>; token?: readonly string[] }> = {}) => {
    const deps = createDeps({
      profileActionExecute: createRunPresetActionPort(presetId, () => ({ agentTargetKey: START_TARGET_KEY, permission: 'read-only', ...preset })),
      ...(actionId === 'review.start' ? {} : { sessionStatusGet: async () => ({ session: { id: 's1', machineId: 'm1' } }) }),
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }),
      personalSavedSecretActionExecute: listSecrets,
      ...(options.reader === false ? {} : { readCrewRunSetupConnectedServiceFacts: async ({ machineId }) => {
        expect(machineId).toBe('m1');
        return { purposes: [{ purpose: PRESET_ACCOUNT_PURPOSE, service: PRESET_ACCOUNT_SERVICE, teamResource: null, target: null }], resources: [] };
      } }),
    });
    const result = await (options.token ? createActionExecutorWithEmptyAutomationPort(deps) : createActionExecutor(deps)).execute(actionId, {
      sessionId, presetId: actionId === 'execution.run.start' ? presetId : undefined, instructions: 'Do the work',
      ...(actionId === 'execution.run.start' ? { intent: 'agent', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' }
        : actionId === 'review.start' ? { scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY, launchProfileId: presetId }] }
          : { launchProfileId: presetId, backendTargetKeys: [START_TARGET_KEY] }),
      ...options.caller,
    }, options.token ? { ...tokenContext(actionId, {}, options.token), executionRunTargetMachineId: 'm1',
      ...(actionId === 'review.start' ? { expectedSessionMachineId: 'm1' } : {}) } : { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, executionRunTargetMachineId: 'm1',
      ...(actionId === 'review.start' ? { expectedSessionMachineId: 'm1' } : {}) });
    return { result, requests: vi.mocked(deps.executionRunStart!).mock.calls.map(call => ExecutionRunStartRequestSchema.parse(call[1])) };
  };
  const personal = [{ purpose: PRESET_ACCOUNT_PURPOSE, choice: { account: 'personal', target: { kind: 'account', account } } }];

  // A token that may not read Saved Secrets can't reach one through a Preset.
  const token = await start({ secret: 'stored' }, { token: [actionId] });
  expect(JSON.stringify(token.result)).toMatch(/credential_scope_denied.*action_not_granted/u);
  expect(token.requests).toEqual([]);
  for (const withoutStored of [{}, { secret: 'personal' }] as const) {
    const tokenStart = await start(withoutStored, { token: [actionId] });
    expect(tokenStart.requests, JSON.stringify(tokenStart.result)).toHaveLength(1);
  }

  const named = await start({ connectedAccounts: personal });
  expect(named.result, JSON.stringify(named.result)).toMatchObject({ ok: true });
  expect(JSON.stringify(named.requests[0]?.connectedServices)).toContain('client-account');

  const effort = (value: string) => ({ overrides: { reasoning_effort: { value } } });
  const thorough = await start({ effort: 'high' });
  expect(thorough.requests, JSON.stringify(thorough.result)).toMatchObject([{ sessionConfigOptionOverrides: effort('high') }]);
  const quick = await start({ effort: 'high' }, { caller: { sessionConfigOptionOverrides: { v: 1, updatedAt: 2, overrides: { reasoning_effort: { value: 'low', updatedAt: 2 } } } } });
  expect(quick.requests, JSON.stringify(quick.result)).toMatchObject([{ sessionConfigOptionOverrides: effort('low') }]);

  // The caller's own choice replaces the Preset's account.
  const native = await start({ connectedAccounts: personal }, { caller: { connectedServices: null } });
  expect(native.requests).toHaveLength(1);
  expect(JSON.stringify(native.requests)).not.toContain('client-account');

  for (const refused of [
    await start({ connectedAccounts: personal }, { reader: false }),
    await start({ connectedAccounts: [{ purpose: PRESET_ACCOUNT_PURPOSE, choice: { account: 'team', resourceId: 'withdrawn' } }] }),
  ]) {
    expect(refused.requests).toEqual([]);
    expect(JSON.stringify(refused.result)).toMatch(/connected_services_default_unavailable|resource_unavailable/u);
  }

  // The start carries the Preset's reference only, as a Session start does. The launch opens the current
  // secret or says that it is gone, so nobody's list is read and nobody is asked about reading it.
  for (const [secret, carried] of [['personal', { secretReferenceOverlay: { v: 1, bindings: { DEPLOY_KEY: { ref: 'saved-key' } } } }],
    ['stored', { presetSecretReferences: { DEPLOY_KEY: formatSharedSavedSecretRefV1('stored') } }],
    ['deleted', { presetSecretReferences: { DEPLOY_KEY: formatSharedSavedSecretRefV1('deleted') } }]] as const) {
    const started = await start({ secret });
    expect(started.result, JSON.stringify(started.result)).toMatchObject({ ok: true });
    expect(started.requests).toMatchObject([carried]);
    expect(started.requests[0]).not.toHaveProperty('requiredMachineSecretNames');
    expect(JSON.stringify(started.result)).not.toContain(formatSharedSavedSecretRefV1(secret));
  }

  // A secret the caller names itself keeps its exact revision, and without one the start is refused.
  const own = { ref: formatSharedSavedSecretRefV1('own') };
  const picked = await start({ secret: 'stored' }, { caller: { secretReferenceOverlay: { v: 1, bindings: { DEPLOY_KEY: { ...own, revision: 3 } } } } });
  expect(picked.requests, JSON.stringify(picked.result)).toMatchObject([{ secretReferenceOverlay: { v: 1, bindings: { DEPLOY_KEY: { ...own, revision: 3 } } } }]);
  expect(picked.requests[0]).not.toHaveProperty('presetSecretReferences');
  const unrevised = await start({ secret: 'stored' }, { caller: { secretReferenceOverlay: { v: 1, bindings: { DEPLOY_KEY: own } } } });
  expect(unrevised.result).toMatchObject({ ok: false });
  expect(unrevised.requests).toEqual([]);

  expect(listSecrets).not.toHaveBeenCalled();

  // Only the Machine knows whether its environment has a secret the Preset requires and does not store.
  const unbound = await start({ secret: 'unbound' });
  expect(unbound.requests).toMatchObject([{ requiredMachineSecretNames: ['DEPLOY_KEY'] }]);
  expect(unbound.requests[0]?.intentInput ?? {}).not.toHaveProperty('requiredMachineSecretNames');
});

it.each([
  { actionId: 'execution.run.start', input: { presetId: 'other-rules', intent: 'delegate', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' } },
  { actionId: 'subagents.delegate.start', input: { launchProfileId: 'other-rules', backendTargetKeys: [START_TARGET_KEY] } },
  { actionId: 'voice_agent.start', input: { launchProfileId: 'other-rules', backendTargetKeys: [START_TARGET_KEY] } },
  { actionId: 'review.start', input: { scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY, launchProfileId: 'other-rules' }] } },
  { actionId: 'session.spawn_new', input: { profileId: 'other-rules', executionTarget: { serverId: 'home', machineId: 'm1' }, directory: { kind: 'path', path: '/workspace' } } },
] as const)('asks a person when the Preset an Agent names for $actionId brings another approval profile', async ({ actionId, input }) => {
  const start = async (presetProfile: string, caller: Record<string, unknown> = {}) => {
    let stored: ApprovalRequestV2 | null = null; let asks = 0;
    const deps = createDeps({
      profileActionExecute: createRunPresetActionPort('other-rules', () => ({ agentTargetKey: START_TARGET_KEY, permission: 'read-only', approvalProfileId: presetProfile })),
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }),
      readSessionStartAgentRouting: key => key === START_TARGET_KEY ? { key, target: parseBackendTargetKeyV2(START_TARGET_KEY) as never } : undefined,
      approvalsCreate: async ({ request }) => { asks++; stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'ask' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request, expectedStatus }) => {
        const transition = decideApprovalRequestTransition(stored!, request, { expectedStatus });
        if (transition.ok) stored = ApprovalRequestV2Schema.parse(request);
        return transition.ok ? { ok: true } : transition;
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const executor = createActionExecutor(deps), account = { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' };
    const result = await executor.execute(actionId, { ...(actionId === 'session.spawn_new' ? {} : { sessionId: 's1', instructions: 'Do the work' }), ...input },
      { surface: 'agent', authority: 'account_automation', actionCaller: START_CONTEXT.caller, defaultSessionId: 's1', callerPermissionMode: 'read-only',
        causalPermissionAuthority: ACTIVE_TURN_AUTHORITY, approvalProfileId: 'custom:current', actionRequestId: 'start', ...account,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }), ...caller });
    const started = () => vi.mocked(deps.executionRunStart!).mock.calls.length + vi.mocked(deps.sessionSpawnNew!).mock.calls.length;
    return { executor, account, result, started, asks: () => asks };
  };
  const changed = await start('custom:other');
  expect(changed.started(), JSON.stringify(changed.result)).toBe(0);
  expect(changed.result, JSON.stringify(changed.result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  // Once a person agrees it starts, without a second question.
  const decided = await changed.executor.execute('approval.request.decide', { artifactId: 'ask', decision: 'approve' },
    { ...changed.account, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'decide' });
  expect(changed.started(), JSON.stringify(decided)).toBe(1);
  expect(changed.asks()).toBe(1);

  const same = await start('custom:current');
  expect(same.started(), JSON.stringify(same.result)).toBe(1);
  const person = await start('custom:other', { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
  expect(person.started(), JSON.stringify(person.result)).toBe(1);
  expect([same.asks(), person.asks()]).toEqual([0, 0]);
});

it('sets up the Agent that runs a review engine, and leaves an engine without one alone', async () => {
  const otherKey = 'agent:happier.agent.claude/claude';
  const start = async (reviewer: Record<string, unknown>, review: Record<string, unknown> = {}, workspaceWrites: 'allow' | 'deny' = 'allow') => {
    const deps = createDeps({ profileActionExecute: createRunPresetActionPort('runner', () => ({
      agentTargetKey: START_TARGET_KEY, permission: 'read-only', workspaceWrites })),
      reviewEnginesList: async () => ({ items: [START_TARGET_KEY, otherKey, 'backend:review-bot'].map(targetKey => ({ targetKey, label: targetKey, enabled: true })) }) });
    const result = await createActionExecutor(deps).execute('review.start', { sessionId: 's1', scope: 'repository', instructions: 'Review', ...review,
      reviewers: [{ kind: 'engine', ...reviewer }] }, UI_CALLER);
    return { result, request: vi.mocked(deps.executionRunStart!).mock.calls.map(call => ExecutionRunStartRequestSchema.parse(call[1]))[0] };
  };
  const onRunner = await start({ engineId: otherKey, runnerAgentTarget: parseBackendTargetKeyV2(START_TARGET_KEY), launchProfileId: 'runner' });
  expect(onRunner.request, JSON.stringify(onRunner.result)).toMatchObject({ modelSelection: { agentTargetKey: START_TARGET_KEY, modelId: 'preset-model' } });
  const restricted = await start({ engineId: otherKey, runnerAgentTarget: parseBackendTargetKeyV2(START_TARGET_KEY),
    launchProfileId: 'runner' }, {}, 'deny');
  expect(restricted.request, JSON.stringify(restricted.result)).toMatchObject({ workspaceWrites: 'deny' });
  const inherited = await start({ engineId: 'backend:review-bot' }, { launchProfileId: 'runner' });
  expect(inherited.request, JSON.stringify(inherited.result)).toMatchObject({ launchProfileId: 'runner' });
  expect(inherited.request?.modelSelection).toBeUndefined();
  const own = await start({ engineId: 'backend:review-bot', launchProfileId: 'runner' });
  expect(own.result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
  expect(own.request).toBeUndefined();
});

it.each([undefined, 'read_only', 'yolo'] as const)('retains the admitted caller ceiling for Voice with %s', async permissionMode => {
  const deps = createDeps();
  const result = await createActionExecutor(deps).execute('voice_agent.start', {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Do the work',
    ...(permissionMode === undefined ? {} : { permissionMode }),
  }, RUN_DISPATCHER_CALLER);
  if (permissionMode === 'yolo') {
    expect(result).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
  } else {
    expect(result).toMatchObject({ ok: true });
    expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]).toMatchObject({ permissionMode: 'read_only' });
  }
});

it.each(['review.start', 'subagents.plan.start', 'subagents.delegate.start'] as const)(
  'preserves an explicit approval profile selection through %s fan-out', async actionId => {
    const requests: unknown[] = [];
    const executor = createActionExecutor(createDeps({
      agentsBackendsList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }),
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }),
      executionRunStart: async (_sessionId, request) => {
      requests.push(ExecutionRunStartRequestSchema.parse(request));
      return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
    } }));
    expect(await executor.execute(actionId, { sessionId: 's1', instructions: 'Inspect the change',
      ...(actionId === 'review.start' ? { scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }] } : { backendTargetKeys: [START_TARGET_KEY] }),
      approvalProfileId: 'custom:proposal',
    }, { ...UI_CALLER, approvalProfileId: 'builtin:apply-safe' })).toMatchObject({ ok: true });
    expect(requests).toEqual([expect.objectContaining({ approvalProfileId: 'custom:proposal' })]);
  },
);

it.each([
  { selection: undefined, expected: 'builtin:apply-safe' },
  { selection: 'custom:proposal', expected: 'custom:proposal' },
  { selection: null, expected: null },
])('binds the Run approval profile reference at admission ($selection)', async ({ selection, expected }) => {
  const requests: unknown[] = [];
  const executor = createActionExecutor(createDeps({ executionRunStart: async (_sessionId, request) => {
    requests.push(ExecutionRunStartRequestSchema.parse(request));
    return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
  } }));
  expect(await executor.execute('execution.run.start', {
    ...RUN_START_BASE, ...(selection !== undefined ? { approvalProfileId: selection } : {}),
  }, { ...UI_CALLER, approvalProfileId: 'builtin:apply-safe' })).toMatchObject({ ok: true });
  expect(requests).toMatchObject([{ approvalProfileId: expected }]);
});

it.each([
  { inherited: undefined, selection: undefined, expected: undefined },
  { inherited: undefined, selection: null, expected: null },
  { inherited: null, selection: undefined, expected: null },
])('preserves the attached Run profile choice for the Session owner ($inherited, $selection)', async ({ inherited, selection, expected }) => {
  const requests: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
  const executor = createActionExecutor(createDeps({ executionRunStart: async (_sessionId, request) => {
    const signedInput = createCanonicalJsonSigningInput(request);
    requests.push(ExecutionRunStartRequestSchema.parse(JSON.parse(signedInput)));
    return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
  } }));
  expect(await executor.execute('execution.run.start', {
    ...RUN_START_BASE, ...(selection === undefined ? {} : { approvalProfileId: selection }),
  }, { ...UI_CALLER, approvalProfileId: inherited })).toMatchObject({ ok: true });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.approvalProfileId).toBe(expected);
});

it.each([
  { actionId: 'execution.run.start', surface: 'ui' },
  { actionId: 'review.start', surface: 'cli' },
  { actionId: 'subagents.plan.start', surface: 'agent' },
  { actionId: 'subagents.delegate.start', surface: 'plugin' },
  { actionId: 'voice_agent.start', surface: 'mcp' },
] as const)(
  'inherits Session selections per concrete child through $actionId on $surface', async ({ actionId, surface }) => {
    const target = parseBackendTargetKeyV2(START_TARGET_KEY);
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'session-account' },
    } };
    const context = { ...START_CONTEXT, baseline: { ...START_CONTEXT.baseline, configuration: {
      agentTarget: target, profileId: 'session-launch', connectedServices,
    } } };
    const received: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
    const deps = createDeps({ resolveAgentStartContext: async () => context,
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex' }] }),
      executionRunStart: async (_sessionId, input) => {
        received.push(ExecutionRunStartRequestSchema.parse(input));
        return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
      } });
    const input = actionId === 'execution.run.start' ? { ...RUN_START_BASE, modelSelection: {
      agentTargetKey: START_TARGET_KEY, providerConnectionId: null, modelId: 'chosen-model',
    } } : { sessionId: 's1', instructions: 'Do the work', modelId: 'chosen-model',
      ...(actionId === 'review.start' ? { scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }] } : { backendTargetKeys: [START_TARGET_KEY] }) };
    const result = await createActionExecutor(deps).execute(actionId, input, { ...RUN_DISPATCHER_CALLER, surface,
      actionCaller: context.caller, agentStartContext: context });
    expect(result).toMatchObject({ ok: true });
    expect(received).toMatchObject([{ connectedServices, launchProfileId: 'session-launch' }]);
    expect(received[0]?.modelSelection?.modelId ?? received[0]?.modelId).toBe('chosen-model');
  },
);

it('does not turn an omitted attached Review selection into an explicit Account-default choice', async () => {
  const connectedServices = { v: 2 as const, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'session-account' },
  } };
  const context = { ...START_CONTEXT, baseline: { ...START_CONTEXT.baseline, configuration: {
    agentTarget: parseBackendTargetKeyV2(START_TARGET_KEY), connectedServices,
  } } };
  const received: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
  const deps = createDeps({ resolveAgentStartContext: async () => context,
    reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex' }] }),
    executionRunStart: async (_id, input) => {
      received.push(ExecutionRunStartRequestSchema.parse(input));
      return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
    } });
  expect(await createActionExecutor(deps).execute('review.start', {
    sessionId: 's1', scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }], instructions: 'Review',
  }, { ...RUN_DISPATCHER_CALLER, actionCaller: context.caller, agentStartContext: context })).toMatchObject({ ok: true });
  expect(received).toHaveLength(1);
  expect(received[0]).not.toHaveProperty('connectedServices');
  expect(received[0]).not.toHaveProperty('childSelection');
});

it.each(['execution.run.start', 'subagents.delegate.start'] as const)(
  'uses the other Agent’s default when the Session requests an unconfigured child through %s', async actionId => {
    const target = parseBackendTargetKeyV2(START_TARGET_KEY);
    const lead = parseBackendTargetKeyV2('agent:happier.agent.claude/claude');
    const context = { ...START_CONTEXT, baseline: { ...START_CONTEXT.baseline, configuration: { agentTarget: lead } } };
    const received: unknown[] = [];
    const deps = createDeps({ resolveAgentStartContext: async () => context,
      executionRunStart: async (_id, input) => {
        received.push(input);
        return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
      } });
    const action = createActionExecutor(deps);
    const caller = { ...RUN_DISPATCHER_CALLER, actionCaller: context.caller, agentStartContext: context };
    const input = actionId === 'execution.run.start' ? { ...RUN_START_BASE, backendTarget: target }
      : { sessionId: 's1', instructions: 'Do the work', backendTargetKeys: [START_TARGET_KEY] };

    expect(await action.execute(actionId, input, caller)).toMatchObject({ ok: true });
    expect(received[0]).toMatchObject({ childSelection: 'agentDefault' });
    expect(await action.execute(actionId, { ...input, connectedServices: 'native' }, caller)).toMatchObject({ ok: true });
    expect(received[1]).toMatchObject({ connectedServices: null });
    expect(received[1]).not.toHaveProperty('childSelection');
  },
);

it.each([
  { selection: 'cs:happier.agent.codex/openai-codex:profile:work', profile: 'work' },
  { selection: 'openai-codex:profile:work', profile: 'work' },
  { selection: 'default', error: 'invalid_parameters' },
  { selection: 'default', error: 'invalid_parameters', perTarget: true },
  { selection: 'native' },
  { selection: 'cs:shared', error: 'connected_service_auth_ambiguous' },
  { selection: 'cs:profile:', error: 'invalid_parameters' },
  { selection: 'cs:missing', error: 'connected_service_auth_not_found' },
])('interprets the helper account $selection before starting the Run (per target: $perTarget)', async ({ selection, profile, error, perTarget }) => {
  const serviceId = 'happier.agent.codex/openai-codex';
  const context = { ...START_CONTEXT, baseline: { ...START_CONTEXT.baseline, configuration: {
    agentTarget: parseBackendTargetKeyV2(START_TARGET_KEY),
    connectedServices: { v: 2 as const, bindingsByServiceId: {
      [serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'parent' },
    } },
  } } };
  const received: unknown[] = [];
  const deps = createDeps({
    resolveAgentStartContext: async () => context,
    spawnConnectedServicesList: async () => ({
      supportedServiceIds: [serviceId],
      items: [{ serviceId, profiles: [{ profileId: 'work' }, { profileId: 'shared' }],
        accountGroups: [{ groupId: 'shared' }] }],
    }),
    executionRunStart: async (_id, input) => {
      received.push(input);
      return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
    },
  });
  const result = await createActionExecutor(deps).execute('subagents.delegate.start', {
    sessionId: 's1', instructions: 'Do the work',
    backendTargetKeys: [START_TARGET_KEY],
    ...(perTarget ? { connectedServicesByBackendTargetKey: { [START_TARGET_KEY]: selection } } : { connectedServices: selection }),
  }, { ...RUN_DISPATCHER_CALLER, actionCaller: context.caller, agentStartContext: context });
  if (error) {
    expect(result.ok ? 'accepted' : result.errorCode).toBe(error);
    const path = perTarget ? ['connectedServicesByBackendTargetKey', START_TARGET_KEY] : ['connectedServices'];
    expect(result).toMatchObject({ ok: false, errorCode: error, details: { issues: [
      expect.objectContaining({ path, message: expect.stringContaining(selection),
        expected: expect.stringContaining('"<serviceId>:<profileId>"') }),
    ] } });
    if (selection === 'default') {
      expect(result).toMatchObject({ details: { issues: [expect.objectContaining({
        message: expect.stringMatching(/leave .* field out.*"openai-codex"/i),
        expected: expect.not.stringContaining('"default"'),
      })] } });
    }
    expect(received).toHaveLength(0);
    return;
  }
  expect(result).toMatchObject({ ok: true });
  expect(received).toHaveLength(1);
  if (profile) {
    expect(received[0]).toMatchObject({ connectedServices: { v: 2, bindingsByServiceId: {
      [serviceId]: { source: 'connected', selection: 'profile', profileId: profile },
    } } });
  } else {
    expect(received[0]).toMatchObject({ connectedServices: null });
  }
});

it.each(['execution.run.start', 'review.start', 'subagents.delegate.start'] as const)(
  'leaves the model, Provider and sign-ins of its own Session to the Run host through %s', async actionId => {
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'profile' as const, profileId: 'session-account' },
    } };
    const provider = { agentTargetKey: START_TARGET_KEY, providerConnectionId: 'pc_session', modelId: 'provider-model' };
    const context = { ...START_CONTEXT, baseline: { ...START_CONTEXT.baseline, configuration: {
      agentTarget: parseBackendTargetKeyV2(START_TARGET_KEY), connectedServices, modelSelection: { v: 1 as const, updatedAt: 1, ref: provider },
    } } };
    const received: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
    const deps = createDeps({ resolveAgentStartContext: async () => context,
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex' }] }),
      executionRunStart: async (_id, input) => {
        received.push(ExecutionRunStartRequestSchema.parse(input));
        return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
      } });
    const start = async (selection: Readonly<Record<string, unknown>>, caller: Readonly<Record<string, unknown>> = {}) => await createActionExecutor(deps).execute(actionId,
      actionId === 'execution.run.start' ? { ...RUN_START_BASE, ...selection } : { sessionId: 's1', instructions: 'Do the work', ...selection,
        ...(actionId === 'review.start' ? { scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }] } : { backendTargetKeys: [START_TARGET_KEY] }) },
      { ...RUN_DISPATCHER_CALLER, actionCaller: context.caller, agentStartContext: context, ...caller });
    // Sign-ins on their own would read as another choice at the host and lose the Session's Provider.
    expect(await start({})).toMatchObject({ ok: true });
    expect(received[0]).not.toHaveProperty('connectedServices');
    expect(await start({ connectedServices: 'native' })).toMatchObject({ ok: true });
    expect(received[1]).toMatchObject({ connectedServices: null });
    // A caller limited to named models still can't leave the model open.
    expect(JSON.stringify(await start({}, { callerInputConstraints: { models: [], permissionModes: null } }))).toContain('model_not_granted');
    expect(received).toHaveLength(2);
  },
);

it.each(['execution.run.start', 'review.start', 'subagents.delegate.start', 'subagents.plan.start'] as const)(
  'keeps the Provider of the caller when its Agent names only a model through %s', async actionId => {
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'native' as const },
    } };
    const provider = { agentTargetKey: START_TARGET_KEY, providerConnectionId: 'pc_caller', modelId: 'caller-model' };
    const context = { ...START_CONTEXT, baseline: { ...START_CONTEXT.baseline, configuration: {
      agentTarget: parseBackendTargetKeyV2(START_TARGET_KEY), connectedServices, modelSelection: provider,
    } } };
    const received: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
    const deps = createDeps({ resolveAgentStartContext: async () => context,
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex' }] }),
      executionRunStart: async (_id, input) => {
        received.push(ExecutionRunStartRequestSchema.parse(input));
        return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
      } });
    const start = async (selection: Readonly<Record<string, unknown>>) => await createActionExecutor(deps).execute(actionId,
      actionId === 'execution.run.start' ? { ...RUN_START_BASE, ...selection } : { sessionId: 's1', instructions: 'Do the work', ...selection,
        ...(actionId === 'review.start' ? { scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }] } : { backendTargetKeys: [START_TARGET_KEY] }) },
      { ...RUN_DISPATCHER_CALLER, actionCaller: context.caller, agentStartContext: context });
    expect(await start({ modelId: 'other-model' })).toMatchObject({ ok: true });
    expect(received[0]).toMatchObject({ connectedServices, modelSelection: { ...provider, modelId: 'other-model' } });
    // A Provider or a sign-in the Agent names itself wins.
    const named = { ...provider, providerConnectionId: 'pc_named', modelId: 'other-model' };
    expect(await start({ modelId: 'other-model', modelSelection: named })).toMatchObject({ ok: true });
    expect(received[1]).toMatchObject({ modelSelection: named });
    expect(await start({ modelId: 'other-model', connectedServices: 'native' })).toMatchObject({ ok: true });
    expect(received[2]).toMatchObject({ modelId: 'other-model', connectedServices: null });
    expect(received[2]).not.toHaveProperty('modelSelection');
    // The reset word names no model.
    expect(await start({ modelId: 'default' })).toMatchObject({ ok: true });
    expect(received[3]).not.toHaveProperty('modelSelection');
    // A Provider named beside the model is that model's Provider.
    if (actionId === 'review.start') return;
    expect(await start({ modelId: 'other-model', providerConnectionId: 'pc_named' })).toMatchObject({ ok: true });
    expect(received[4]).toMatchObject({ modelSelection: named });
    expect(await start({ modelId: 'other-model', providerConnectionId: 'pc_named', modelSelection: named })).toMatchObject({ ok: true });
    expect(received[5]).toMatchObject({ modelSelection: named });
    // Two different Providers, or a Provider without a model, name no one choice.
    for (const unclear of [{ modelId: 'other-model', providerConnectionId: 'pc_else', modelSelection: named }, { providerConnectionId: 'pc_named' }]) {
      expect(await start(unclear)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    }
    expect(received).toHaveLength(6);
  },
);

it.each([undefined, 'agentDefault'] as const)('preserves authored choice for a detached engine-only Review (%s)', async childSelection => {
  const received: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
  const deps = createDeps({
    reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex' }] }),
    executionRunStart: async (_id, input) => {
      received.push(ExecutionRunStartRequestSchema.parse(input));
      return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
    },
  });
  expect(await createActionExecutor(deps).execute('review.start', {
    target: { kind: 'detached' }, scope: 'repository', instructions: 'Review',
    reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY, ...(childSelection ? { childSelection } : {}) }],
  }, UI_CALLER)).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
  expect(received).toHaveLength(1);
  expect(received[0]?.childSelection).toBe(childSelection);
  expect(received[0]?.backendTarget).toEqual(parseBackendTargetKeyV2(START_TARGET_KEY));
});

it.each([false, true])('keeps mixed-Agent fan-out inheritance local to each child: native=%s', async native => {
  const target = parseBackendTargetKeyV2(START_TARGET_KEY);
  const otherKey = 'agent:external.agent/worker';
  const connectedServices = { v: 2 as const, bindingsByServiceId: {
    'happier.agent.codex/openai-codex': { source: 'connected' as const, selection: 'group' as const,
      groupId: 'session-pool', profileId: 'active-member' },
  } };
  const context = { ...START_CONTEXT, baseline: { ...START_CONTEXT.baseline, configuration: {
    agentTarget: target, connectedServices, profileId: 'session-launch',
  } } };
  const received: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
  const deps = createDeps({ resolveAgentStartContext: async () => context, executionRunStart: async (_id, input) => {
    received.push(ExecutionRunStartRequestSchema.parse(input));
    return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
  } });
  const result = await createActionExecutor(deps).execute('subagents.delegate.start', {
    sessionId: 's1', instructions: 'Do the work', modelId: 'chosen-model', backendTargetKeys: [START_TARGET_KEY, otherKey],
    ...(native ? { connectedServicesByBackendTargetKey: { [START_TARGET_KEY]: null } } : {}),
  }, { ...RUN_DISPATCHER_CALLER, actionCaller: context.caller, agentStartContext: context });
  expect(result).toMatchObject({ ok: true });
  expect(received).toHaveLength(2);
  const own = received.find(input => buildBackendTargetKeyV2(input.backendTarget) === START_TARGET_KEY);
  expect(own).toMatchObject({ launchProfileId: 'session-launch', connectedServices: native ? null : {
    v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
      source: 'connected', selection: 'group', groupId: 'session-pool',
    } },
  } });
  if (!native) expect(own?.connectedServices?.bindingsByServiceId['happier.agent.codex/openai-codex']).not.toHaveProperty('profileId');
  const other = received.find(input => buildBackendTargetKeyV2(input.backendTarget) === otherKey);
  expect(other).not.toHaveProperty('connectedServices');
  expect(other).not.toHaveProperty('launchProfileId');
});

it('offers only repository reviewers that accept a transcript in incident setup', async () => {
  const field = FIX_AN_INCIDENT_EXAMPLE_V1.inputs.find(input => input.name === 'reviewEngine');
  if (!field?.optionsSourceId) throw new Error('missing_incident_reviewer_options');
  const rows = [
    { engineId: 'repository-reader', label: 'Repository reader', reviewScopes: ['repository'], sessionTranscript: true },
    { engineId: 'repository-diff', label: 'Repository diff', reviewScopes: ['repository'], sessionTranscript: false },
    { engineId: 'worktree-reader', label: 'Worktree reader', reviewScopes: ['worktree'], sessionTranscript: true },
  ];
  const deps = createDeps({ reviewEnginesList: async ({ scope }) => ({
    items: rows.filter(row => !scope || row.reviewScopes.includes(scope)).map(row => ({
      engineId: row.engineId, value: row.engineId, label: row.label, enabled: true,
      capabilities: { structuredNarration: false, ...(row.sessionTranscript ? { sessionTranscript: true } : {}) },
    })),
  }) });
  const result = await createActionExecutor(deps).execute('action.options.resolve', {
    optionsSourceId: field.optionsSourceId, draftInput: { sessionId: null, machineId: 'm1' },
  }, { ...UI_CALLER, defaultSessionId: null, executionRunTargetMachineId: 'm1' });
  expect(result).toMatchObject({ ok: true, result: { options: [{ value: 'repository-reader' }] } });
});

it('admits a scalar review engine and qualified Team selection through canonical target identity', async () => {
  const deps = createDeps({ reviewEnginesList: async () => ({ items: [{ value: 'claude', label: 'Claude' }] }),
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'm1' }) });
  const selection = { kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: 'resource-1',
    expectedResourceRevision: 3, deliveryMode: 'brokered',
    agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' }), modelId: 'team-model' } as const;
  const result = await createActionExecutor(deps).execute('review.start', {
    sessionId: 's1', scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'claude' }], instructions: 'Review', modelId: 'team-model', teamCredentialModel: selection,
  }, UI_CALLER);
  expect(result).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
  expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]).toMatchObject({ teamCredentialModel: selection });
});

it.each([{}, { modelId: 'custom-native' }, { modelSelection: null },
  { modelSelection: { agentTargetKey: START_TARGET_KEY, providerConnectionId: 'connection-1', modelId: 'model-1' } }])(
  'admits attached child choices without a separate inheritance capability: %j', async (selection) => {
    const deps = createDeps({ executionRunCheckProtocolV2: undefined });
    expect(await createActionExecutor(deps).execute('execution.run.start', {
      ...RUN_START_BASE, ...selection,
    }, UI_CALLER)).toMatchObject({ ok: true });
    expect(deps.executionRunStart).toHaveBeenCalledWith('s1', expect.objectContaining(selection),
      expect.objectContaining({ approvalProfileTeamOrGroupDerived: false }));
  },
);

it('admits fully explicit native selections without an inheritance capability', async () => {
  const deps = createDeps({ executionRunCheckProtocolV2: undefined });
  expect(await createActionExecutor(deps).execute('execution.run.start', {
    ...RUN_START_BASE, modelId: 'custom-native', connectedServices: null,
  }, UI_CALLER)).toMatchObject({ ok: true });
  expect(deps.executionRunStart).toHaveBeenCalledOnce();
});

it.each(['review.start', 'subagents.plan.start', 'subagents.delegate.start', 'voice_agent.start'] as const)(
  'refuses a credential-bearing model tuple at %s ingress before any host effect', async (actionId) => {
    const deps = createDeps();
    const result = await createActionExecutor(deps).execute(actionId, {
      sessionId: 's1', instructions: 'Use this model',
      ...(actionId === 'review.start' ? { scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }] } : { backendTargetKeys: [START_TARGET_KEY] }),
      modelSelection: { agentTargetKey: START_TARGET_KEY, providerConnectionId: null, modelId: 'native-model', accessToken: 'must-not-cross' },
    }, UI_CALLER);
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
  },
);

it.each(['execution.run.start', 'review.start', 'subagents.plan.start', 'subagents.delegate.start', 'voice_agent.start'] as const)(
  'preserves a Workflow native reset through %s to the receiving host instead of inheriting', async (actionId) => {
    const received: unknown[] = [];
    const deps = createDeps({ reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
      executionRunStart: async (_sessionId, input) => {
      received.push(ExecutionRunStartRequestSchema.parse(input));
      return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
    } });
    const input = projectActionWorkflowSelectionInputV1(actionId, actionId === 'execution.run.start'
      ? RUN_START_BASE
      : { sessionId: 's1', instructions: 'Use native settings',
          ...(actionId === 'review.start' ? { scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }] } : { backendTargetKeys: [START_TARGET_KEY] }) },
      { modelSelection: null });
    expect(await createActionExecutor(deps).execute(actionId, input, UI_CALLER)).toMatchObject(
      actionId === 'execution.run.start' ? { ok: true } : { ok: true, result: { results: [{ ok: true }] } },
    );
    expect(received).toMatchObject([{ modelSelection: null }]);
  },
);

it.each((['subagents.plan.start', 'subagents.delegate.start', 'voice_agent.start', 'review.start'] as const).flatMap(actionId => [
  { actionId, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const },
  { actionId, agentTarget: { kind: 'agent', identity: { pluginId: 'acme.review', localId: 'reviewer' } } as const },
  { actionId, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' },
    definitionId: 'review / exact:definition' } as const },
]))(
  'round-trips $agentTarget through $actionId options, admission and strict Run dispatch', async ({ actionId, agentTarget }) => {
    const key = buildBackendTargetKeyV2(agentTarget);
    const received: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
    const deps = createDeps({
      // The machine transport is the only replaced boundary. Real Action options,
      // admission and fan-out must produce the strict current Agent target.
      executionRunStart: async (_sessionId, input) => {
        AgentExecutionTargetV1Schema.parse(input.backendTarget);
        received.push(ExecutionRunStartRequestSchema.parse(input));
        return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
      },
      reviewEnginesList: async () => ({ items: [{ targetKey: key, label: 'Plugin reviewer' }] }),
      agentsBackendsList: async () => ({ items: [{ targetKey: key, label: 'Plugin reviewer', enabled: true,
        identity: agentTarget.identity }] }),
    });
    const executor = createActionExecutor(deps);
    const fieldPath = actionId === 'review.start' ? 'reviewers' : 'backendTargetKeys';
    const options = await executor.execute('action.options.resolve', { actionId, fieldPath, sessionId: 's1' }, UI_CALLER);
    expect(options).toMatchObject({ ok: true, result: { options: [{ value: key }] } });
    const result = await executor.execute(actionId, { sessionId: 's1', instructions: 'Review the plan',
      ...(actionId === 'review.start' ? { scope: 'repository' } : {}),
      [fieldPath]: actionId === 'review.start' ? [{ kind: 'engine', engineId: key }] : [key] }, { ...UI_CALLER, agentStartContext: START_CONTEXT });
    expect(result).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
    expect(received.map(request => request.backendTarget)).toEqual([agentTarget]);
  },
);

it('resolves or refuses Voice model authoring with a configuration snapshot before spawning', async () => {
  const executorDeps = createDeps({
    resolveSessionSpawnAgentInventorySelection: () => ({ agentId: 'codex', backendTargetKey: START_TARGET_KEY }),
    agentsModelsList: async () => ({ items: [
      { label: 'Muse Spark Contributor', value: 'muse-spark-contributor' },
      { label: 'Muse Spark Standard', value: 'muse-spark-standard' },
    ] }),
    sessionSpawnNew: vi.fn(async () => ({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' })),
  });
  const executor = createActionExecutor(executorDeps);
  const context = { surface: 'voice', authority: 'present_user' } as const;
  const input = {
    creationKey: 'voice-named-model',
    executionTarget: { serverId: 'server-1', machineId: 'm1' },
    directory: { kind: 'path', path: '/workspace' },
    agentTarget: parseBackendTargetKeyV2(START_TARGET_KEY),
    configuration: {
      mode: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: null, updatedAtMs: 0 },
      model: { value: null, updatedAtMs: 1 },
      options: {},
    },
  };
  const candidates = [{ label: 'Muse Spark Contributor', value: 'muse-spark-contributor' },
    { label: 'Muse Spark Standard', value: 'muse-spark-standard' }];
  const spawn = (spokenModelName: string, configuration: AgentSessionConfigurationSnapshotV1 = input.configuration) =>
    executor.execute('session.spawn_new', { ...input, spokenModelName, configuration }, context);

  const named = await spawn('Muse Spark Contributor');
  expect(named, JSON.stringify(named)).toMatchObject({ ok: true });
  expect(vi.mocked(executorDeps.sessionSpawnNew).mock.calls[0]?.[0]).toMatchObject({
    modelSelection: { ref: { modelId: 'muse-spark-contributor' } },
  });
  expect(await spawn('Muse Spark')).toMatchObject({ ok: false, errorCode: 'provider_model_ambiguous', details: { candidates } });
  const unknown = await spawn('Banana Thunder');
  expect(unknown).toMatchObject({ ok: false, errorCode: 'provider_model_not_found', details: { candidates } });
  expect(await spawn('Muse Spark Contributor', { ...input.configuration, model: { value: 'muse-spark-standard', updatedAtMs: 1 } }))
    .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  expect(executorDeps.sessionSpawnNew).toHaveBeenCalledTimes(1);

  const pick = candidates[1];
  const retry = await executor.execute('session.spawn_new', {
    ...input,
    creationKey: 'voice-chosen-model',
    modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: START_TARGET_KEY, providerConnectionId: null, modelId: pick.value } },
  }, context);
  expect(retry, JSON.stringify(retry)).toMatchObject({ ok: true });
  expect(vi.mocked(executorDeps.sessionSpawnNew).mock.calls[1]?.[0]).toMatchObject({
    modelSelection: { ref: { modelId: pick.value } },
  });
});

it('round-trips the contributed Agent option into session creation and a direct execution run', async () => {
  const identity = { pluginId: 'acme.review', localId: 'reviewer' };
  const key = buildBackendTargetKeyV2({ kind: 'agent', identity });
  const deps = createDeps({
    agentsBackendsList: async () => ({ items: [{ targetKey: key, label: 'Plugin reviewer', enabled: true }] }),
    sessionSpawnNew: vi.fn(async () => ({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' })),
  });
  const executor = createActionExecutor(deps);
  expect(await executor.execute('action.options.resolve', {
    actionId: 'session.spawn_new', fieldPath: 'agentTarget',
  }, UI_CALLER)).toMatchObject({ ok: true, result: { options: [{ value: key }] } });
  const target = parseBackendTargetKeyV2(key);
  expect(target).toEqual({ kind: 'agent', identity });
  const spawnResult = await executor.execute('session.spawn_new', {
    creationKey: 'contributed-option-roundtrip',
    executionTarget: { serverId: 'server-1', machineId: 'm1' },
    directory: { kind: 'path', path: '/workspace' },
    organizationPlacement: { sectionId: null, tagIds: [] },
    agentTarget: target,
  }, { ...UI_CALLER, authority: 'present_user' });
  expect(spawnResult.ok, JSON.stringify(spawnResult)).toBe(true);
  expect(vi.mocked(deps.sessionSpawnNew).mock.calls[0]?.[0]).toMatchObject({ agentTarget: target });
  expect(await executor.execute('execution.run.start', {
    ...RUN_START_BASE, backendTarget: target,
  }, UI_CALLER)).toMatchObject({ ok: true });
  expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]).toMatchObject({ backendTarget: target });
});

it.each(['subagents.plan.start', 'subagents.delegate.start'] as const)(
  'preserves Agent-default choice through %s to the strict Run start consumer', async (actionId) => {
    const received: unknown[] = [];
    const deps = createDeps({ executionRunStart: async (_sessionId, input) => {
      const request = ExecutionRunStartRequestSchema.parse(input);
      received.push(request.childSelection);
      return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
    } });
    expect(await createActionExecutor(deps).execute(actionId, {
      sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Do the work',
      childSelection: 'agentDefault',
    }, UI_CALLER)).toMatchObject({ ok: true });
    expect(received).toEqual(['agentDefault']);
  },
);

it.each(['subagents.plan.start', 'subagents.delegate.start'] as const)(
  'preserves both report chip values through %s fan-out', async (actionId) => {
    for (const notifyParentOnCompletion of [true, false]) {
      const deps = createDeps();
      const result = await createActionExecutor(deps).execute(actionId, {
        sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Do the work',
        notifyParentOnCompletion,
      }, UI_CALLER);
      expect(result).toMatchObject({ ok: true });
      const request = ExecutionRunStartRequestSchema.parse(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]);
      expect(request).toMatchObject({ notifyParentOnCompletion });
      expect(request).not.toHaveProperty('intentInput.notifyParentOnCompletion');
    }
  },
);

it.each(['subagents.plan.start', 'subagents.delegate.start'] as const)(
  'rejects a malformed report value before %s dispatch', async (actionId) => {
    const deps = createDeps();
    expect(await createActionExecutor(deps).execute(actionId, {
      sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Do the work',
      notifyParentOnCompletion: 'false',
    }, UI_CALLER)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(deps.executionRunStart).not.toHaveBeenCalled();
  },
);

it('compares actual selections and carries admitted depth only as host context', async () => {
  const deps = createDeps();
  const executor = createActionExecutor(deps);
  const result = await executor.execute('execution.run.start', RUN_START_BASE, {
    ...RUN_DISPATCHER_CALLER,
    sessionAgentSpawnPolicyV1: { allowBackendTargetOverride: false },
    agentStartContext: { ...START_CONTEXT, baseline: {
      ...START_CONTEXT.baseline, configuration: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    }, caller: { ...START_CONTEXT.caller, starterDepth: 2 } },
  });
  expect(result).toMatchObject({ ok: true });
  expect(deps.executionRunStart).toHaveBeenCalledWith('s1', expect.not.objectContaining({ workDepth: expect.anything() }), expect.objectContaining({ workDepth: 3 }));
});

it('carries the place admitted by the lead to the Run start effect', async () => {
  const deps = createDeps();
  const result = await createActionExecutor(deps).execute('execution.run.start', RUN_START_BASE, {
    ...RUN_DISPATCHER_CALLER,
    agentStartContext: { ...START_CONTEXT, workCapacityV1: { freePlaces: 1 } },
  });
  expect(result).toMatchObject({ ok: true });
  const [, request, options] = vi.mocked(deps.executionRunStart).mock.calls[0]!;
  expect(options?.workCapacityShareV1).toBe(1);
  expect(request).not.toHaveProperty('workCapacityShareV1');
});

it.each(['agent_start_context_unavailable', 'role_source_incomplete'] as const)('fails closed when the host cannot resolve an agent start baseline: %s', async reason => {
  const deps = createDeps({ resolveAgentStartContext: async () => reason === 'agent_start_context_unavailable'
    ? null : actionStartTargetUnavailableV1(undefined, 'agent_start_context', reason) });
  const result = await createActionExecutor(deps).execute('execution.run.start', RUN_START_BASE, RUN_DISPATCHER_CALLER);
  expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: {
    executionRunStart: { v: 1, runCreation: 'noRunCreated',
      refusal: { code: reason, phase: 'agent_start_context' } },
  } });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it.each(['execution.run.start', 'subagents.plan.start', 'subagents.delegate.start', 'review.start'] as const)(
  'carries the Session’s named Account default through %s when overrides are allowed', async (actionId) => {
    const deps = createDeps({
      reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }),
    });
    const connectedServices = 'openai-codex';
    const input = actionId === 'execution.run.start' ? { ...RUN_START_BASE, connectedServices }
      : actionId === 'review.start' ? { sessionId: 's1', scope: 'repository', instructions: 'Review',
          reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY, connectedServices }] }
      : { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Plan',
          connectedServicesByBackendTargetKey: { [START_TARGET_KEY]: connectedServices } };
    const outcome = await createActionExecutor(deps).execute(actionId, input, {
      ...RUN_DISPATCHER_CALLER, actionCaller: START_CONTEXT.caller, agentStartContext: START_CONTEXT,
    });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    expect(deps.executionRunStart).toHaveBeenCalledWith('s1', expect.objectContaining({
      connectedServicesDefaultServiceIds: ['happier.agent.codex/openai-codex'],
    }), expect.anything());
  },
);

it.each(['person', 'automation'] as const)('carries a named Account default for a Role Run started by %s', async initiator => {
  const role = { roleId: 'scout', name: 'Scout', instructions: 'Inspect', enabled: true,
    engine: { agentTargetKey: START_TARGET_KEY }, runsAs: { kind: 'background_run', intent: 'task' },
    workspaceWrites: 'deny', secondOpinion: 'off' } as const;
  const deps = createDeps({ executionRunCheckProtocolV2: async () => ({ ok: true }) });
  const connectedServicesDefaultServiceIds = ['happier.agent.codex/openai-codex'];
  const { backendTarget: _backendTarget, ...start } = RUN_START_BASE;
  const outcome = await createActionExecutor(deps).execute('execution.run.start', {
    ...start, roleId: role.roleId, connectedServicesDefaultServiceIds,
  }, {
    surface: initiator === 'person' ? 'ui' : 'rpc',
    authority: initiator === 'person' ? 'present_user' : 'account_automation',
    defaultSessionId: 's1', agentStartContext: { ...START_CONTEXT, roles: { [role.roleId]: role } },
  });
  expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
  expect(deps.executionRunStart).toHaveBeenCalledWith('s1', expect.objectContaining({
    roleId: role.roleId, connectedServicesDefaultServiceIds,
  }), expect.anything());
});

it('admits a named Account default as an override before dispatch from a Session', async () => {
  const deps = createDeps();
  const result = await createActionExecutor(deps).execute('execution.run.start', {
    ...RUN_START_BASE, connectedServices: 'openai-codex',
  }, { ...RUN_DISPATCHER_CALLER, sessionAgentSpawnPolicyV1: { allowConnectedServicesOverride: false } });
  expect(result).toMatchObject({
    ok: false,
    errorCode: 'policy_denied_field',
    details: { agentStartRefusal: { field: 'connectedServices' } },
  });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it('admits the actual per-engine connected-service selections before fan-out dispatch', async () => {
  const deps = createDeps();
  const result = await createActionExecutor(deps).execute('subagents.plan.start', {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Plan',
    connectedServicesByBackendTargetKey: { [START_TARGET_KEY]: { v: 2, bindingsByServiceId: {
      'happier.service.codex/subscription': { source: 'native' },
    } } },
  }, { ...RUN_DISPATCHER_CALLER, sessionAgentSpawnPolicyV1: { allowConnectedServicesOverride: false } });
  expect(result).toMatchObject({ ok: false, errorCode: 'policy_denied_field', details: { field: 'connectedServices' } });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it.each([
  ['execution.run.start', RUN_START_BASE],
  ['review.start', { sessionId: 's1', scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: 'review' }],
  ['subagents.plan.start', { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'plan' }],
  ['subagents.delegate.start', { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'delegate' }],
  ['voice_agent.start', { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'assist' }],
] as const)('refuses %s before dispatch at the Account work depth limit', async (actionId, input) => {
  const deps = createDeps();
  const executor = createActionExecutor(deps);
  const result = await executor.execute(actionId, input, {
    ...RUN_DISPATCHER_CALLER,
    agentStartContext: { ...START_CONTEXT, caller: { ...START_CONTEXT.caller, turnDepth: 4 } },
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'work_depth_exceeded' });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it.each([undefined, 'caller-model'])('uses the Role model unless the caller names one (%s), and refuses a Role with incompatible runs-as', async callerModel => {
  const deps = createDeps({ executionRunCheckProtocolV2: async () => ({ ok: true }) });
  const modelId = callerModel ?? 'role-model';
  const executor = createActionExecutor(deps);
  const role = {
    roleId: 'reviewer', name: 'Reviewer', instructions: 'Inspect', enabled: true,
    engine: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'role-model' },
    runsAs: { kind: 'background_run', intent: 'review' },
    workspaceWrites: 'deny', secondOpinion: 'off',
  } as const;
  const result = await executor.execute('execution.run.start', {
    ...RUN_START_BASE, roleId: 'reviewer', ...(callerModel ? { modelId: callerModel } : {}),
  }, { ...RUN_DISPATCHER_CALLER, agentStartContext: { ...START_CONTEXT, roles: { reviewer: role },
    baseline: { ...START_CONTEXT.baseline, configuration: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      modelSelection: { agentTargetKey: role.engine.agentTargetKey, providerConnectionId: 'conn-1', modelId: 'base-model' },
    } },
  } });
  expect(result).toMatchObject({ ok: true });
  expect(deps.executionRunStart).toHaveBeenCalledWith('s1', expect.objectContaining({
    intent: 'review', modelId,
    modelSelection: { agentTargetKey: role.engine.agentTargetKey, providerConnectionId: 'conn-1', modelId },
  }), expect.anything());
  const mismatch = await executor.execute('execution.run.start', {
    ...RUN_START_BASE, roleId: 'reviewer',
  }, { ...RUN_DISPATCHER_CALLER, agentStartContext: {
    ...START_CONTEXT, roles: { reviewer: { ...role, runsAs: { kind: 'session' } } },
  } });
  expect(mismatch).toMatchObject({ ok: false, errorCode: 'role_runs_as_mismatch' });
});

it.each(['execution.run.start', 'review.start', 'subagents.plan.start', 'subagents.delegate.start'] as const)(
  'refuses role-bound %s on a target without run-scoped binding support', async (actionId) => {
    const deps = createDeps({
      profileActionExecute: createRunPresetActionPort('launch-profile', () => ({ agentTargetKey: START_TARGET_KEY, permission: 'read-only' })),
      executionRunCheckProtocolV2: async () => ({ ok: false, errorCode: 'execution_run_protocol_unsupported', error: 'execution_run_protocol_unsupported' }),
      reviewEnginesList: async () => ({ items: [{ id: START_TARGET_KEY, enabled: true }] }),
    });
    const input = actionId === 'execution.run.start' ? RUN_START_BASE
      : actionId === 'review.start' ? { sessionId: 's1', scope: 'repository', reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }], instructions: 'Review' }
      : { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Task' };
    for (const binding of [{ roleId: 'scout' }, { launchProfileId: 'launch-profile' }]) {
      expect(await createActionExecutor(deps).execute(actionId, { ...input, ...binding }, {
        ...UI_CALLER, authority: 'present_user', defaultSessionId: 's1',
      })).toMatchObject({ ok: false, errorCode: 'execution_run_protocol_unsupported' });
    }
    expect(deps.executionRunStart).not.toHaveBeenCalled();
  },
);

it.each(['execution.run.start', 'review.start', 'subagents.plan.start', 'subagents.delegate.start'] as const)(
  'binds the resolved role through %s without replacing the execution Profile', async (actionId) => {
    // A Review takes only a role that reviews; every other start takes a task role here.
    const intent = actionId === 'review.start' ? 'review' : 'task';
    const role = { roleId: 'bounded-worker', name: 'Bounded worker', instructions: 'Resolved role instructions', enabled: true,
      engine: { agentTargetKey: START_TARGET_KEY, modelId: 'role-model', effort: 'high' },
      runsAs: { kind: 'background_run', intent },
      workspaceWrites: 'deny', secondOpinion: 'off' } as const;
    const profileSourceCustody = { kind: 'development', registeredRootId: 'execution-profile-root' } as const;
    const engine = { engineId: 'codex', value: START_TARGET_KEY, label: 'Codex', enabled: true,
      capabilities: { structuredNarration: false } };
    const deps = createDeps({ executionRunCheckProtocolV2: async () => ({ ok: true }),
      reviewEnginesList: vi.fn(async () => ReviewEngineInventorySchema.parse({ items: [engine],
        selectionItems: [{ ...engine, profileId: 'example.execution-profile', profileSourceCustody }] })) });
    const input = actionId === 'execution.run.start' ? RUN_START_BASE
      : actionId === 'review.start' ? { sessionId: 's1', scope: 'repository', reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: 'Review' }
      : { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Task' };
    const result = await createActionExecutor(deps).execute(actionId, { ...input, roleId: role.roleId,
      profileId: 'example.execution-profile', profileSourceCustody }, {
      ...RUN_DISPATCHER_CALLER, agentStartContext: { ...START_CONTEXT, roles: { [role.roleId]: role } },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]).toMatchObject({
      roleId: role.roleId, intent, modelId: 'role-model',
      profileId: 'example.execution-profile', profileSourceCustody,
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });
    expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[2]).toMatchObject({ workspaceWrites: 'deny' });
  },
);

it.each(['missing', 'disabled'] as const)('refuses an unavailable %s role before dispatch', async (roleId) => {
  const deps = createDeps();
  const result = await createActionExecutor(deps).execute('execution.run.start', { ...RUN_START_BASE, roleId }, {
    ...RUN_DISPATCHER_CALLER, agentStartContext: { ...START_CONTEXT, roles: { disabled: {
      roleId: 'disabled', name: 'Disabled', instructions: '', enabled: false, engine: { agentTargetKey: START_TARGET_KEY },
      runsAs: { kind: 'background_run', intent: 'task' }, workspaceWrites: 'deny', secondOpinion: 'off',
    } } },
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'role_target_unavailable' });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

it('binds a present-user role start without imposing the agent depth or override policy', async () => {
  const role = { roleId: 'scout', name: 'Scout', instructions: 'Inspect', enabled: true,
    engine: { agentTargetKey: START_TARGET_KEY, modelId: 'scout-model' },
    runsAs: { kind: 'background_run', intent: 'task' }, workspaceWrites: 'deny', secondOpinion: 'off' } as const;
  const deps = createDeps({ executionRunCheckProtocolV2: async () => ({ ok: true }) });
  expect(await createActionExecutor(deps).execute('execution.run.start', { ...RUN_START_BASE, roleId: 'scout' }, {
    ...UI_CALLER, authority: 'present_user', defaultSessionId: 's1', sessionAgentSpawnPolicyV1: { allowModelOverride: false },
    agentStartContext: { ...START_CONTEXT, caller: { ...START_CONTEXT.caller, turnDepth: 9 }, roles: { scout: role } },
  })).toMatchObject({ ok: true });
  expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]).toMatchObject({ roleId: 'scout', intent: 'task', modelId: 'scout-model' });
  expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[2]).toMatchObject({ workDepth: 0, workspaceWrites: 'deny' });
});

it.each(['allowed', 'model_denied', 'depth_denied', 'permission_denied'] as const)(
  'binds an Account automation role under its actual authority: %s', async scenario => {
    const role = { roleId: 'approval_reviewer', name: 'Approval reviewer', instructions: 'Assess one request', enabled: true,
      engine: { agentTargetKey: START_TARGET_KEY, modelId: 'review-model' },
      runsAs: { kind: 'background_run', intent: 'task' }, workspaceWrites: 'deny', secondOpinion: 'off' } as const;
    const deps = createDeps();
    const result = await createActionExecutor(deps).execute('execution.run.start', {
      ...RUN_START_BASE, roleId: role.roleId, permissionMode: scenario === 'permission_denied' ? 'yolo' : 'no_tools',
    }, { surface: 'rpc', authority: 'account_automation', defaultSessionId: 's1',
      ...(scenario === 'model_denied' ? { sessionAgentSpawnPolicyV1: { allowModelOverride: false } } : {}),
      agentStartContext: { ...START_CONTEXT, roles: { [role.roleId]: role },
        caller: { ...START_CONTEXT.caller, turnDepth: scenario === 'depth_denied' ? 4 : 0 } },
    });
    if (scenario !== 'allowed') {
      const errorCode = { model_denied: 'policy_denied_field', depth_denied: 'work_depth_exceeded',
        permission_denied: 'permission_exceeds_ceiling' }[scenario];
      expect(result).toMatchObject({ ok: false, errorCode });
      expect(deps.executionRunStart).not.toHaveBeenCalled();
      return;
    }
    expect(result).toMatchObject({ ok: true });
    expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]).toMatchObject({ roleId: role.roleId,
      intent: 'task', modelId: 'review-model', permissionMode: 'no_tools' });
    expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[2]).toMatchObject({ workDepth: 1, workspaceWrites: 'deny' });
  },
);

it.each(['no_tools', 'read_only'] as const)('preserves the exact Run tool restriction for an Agent caller: %s', async permissionMode => {
  const deps = createDeps();
  const result = await createActionExecutor(deps).execute('execution.run.start',
    { ...RUN_START_BASE, permissionMode }, RUN_DISPATCHER_CALLER);
  expect(result).toMatchObject({ ok: true });
  expect(vi.mocked(deps.executionRunStart).mock.calls[0]?.[1]).toMatchObject({ permissionMode });
});

it('applies the Account agent-start policy to execution.run.start before dispatch', async () => {
  const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
  const executor = createActionExecutor(createDeps({ executionRunStart }));
  const result = await executor.execute('execution.run.start', {
    ...RUN_START_BASE, modelId: 'model-1',
  }, {
    ...RUN_DISPATCHER_CALLER,
    sessionAgentSpawnPolicyV1: { v: 1, allowModelOverride: false },
  });
  expect(result).toMatchObject({ ok: false, errorCode: 'policy_denied_field' });
  expect(executionRunStart).not.toHaveBeenCalled();
});

it('threads the host-stamped Workflow start request identity only as execution-run call context', async () => {
  const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
  const executor = createActionExecutor(createDeps({ executionRunStart }));
  const actionCaller = {
    kind: 'workflowRun' as const,
    runId: 'workflow-1',
    authorization: {
      admittedPermissionCeiling: 'safe-yolo' as const,
      principal: { kind: 'host' as const },
    },
  };

  const result = await executor.execute('execution.run.start', {
    ...RUN_START_BASE,
    intent: 'agent',
    instructions: undefined,
    initialInput: { kind: 'deferred_session_pending' },
    retentionPolicy: 'resumable',
    runClass: 'long_lived',
  }, {
    ...RUN_DISPATCHER_CALLER,
    actionCaller,
    actionRequestId: 'workflow-input-v2:stable:execution-run-start',
  });
  expect(executionRunStart).toHaveBeenCalledOnce();
  expect(result).toEqual(expect.objectContaining({ ok: true }));

  expect(executionRunStart).toHaveBeenCalledWith(
    's1',
    expect.objectContaining({
      initialInput: { kind: 'deferred_session_pending' },
    }),
    expect.objectContaining({
      actionCaller,
      actionRequestId: 'workflow-input-v2:stable:execution-run-start',
    }),
  );
  expect(executionRunStart.mock.calls[0]?.[1]).not.toHaveProperty('actionRequestId');
});

const EXECUTION_RUN_WAIT_SUCCEEDED = {
  ok: true,
  status: 'succeeded',
  result: {
    run: {
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      intent: 'task',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      status: 'succeeded',
      startedAtMs: 1,
      finishedAtMs: 2,
      output: { summary: 'structured output', count: 0 },
    },
    latestToolResult: false,
    structuredMeta: { kind: 'execution_result', payload: { accepted: false, count: 0 } },
  },
} as const;

describe('createActionExecutor run options parity (model + effort)', () => {
  it.each(['execution.run.get', 'execution.run.stop'] as const)(
    'uses the addressed MCP Machine for detached %s', async (actionId) => {
      const explicitMachine = 'addressed-machine';
      const fallbackMachine = 'installed-machine';
      // Both configured Machines are reachable. Only the addressed one owns this Run.
      const unavailable = { ok: false, code: 'execution_run_target_unavailable' } as const;
      const executor = createActionExecutor(createDeps({
        executionRunCheckProtocolV2: async (_sessionId, _requirement, options) => ({
          ok: true, exactMachineId: options?.targetMachineId ?? fallbackMachine,
        }),
        executionRunGet: async (_sessionId, _request, options) => options?.targetMachineId === explicitMachine
          ? EXECUTION_RUN_WAIT_SUCCEEDED.result : unavailable,
        executionRunStop: async (_sessionId, _request, options) => options?.exactMachineId === explicitMachine
          ? { ok: true, status: 'cancelled' } : unavailable,
      }));
      const result = await executor.execute(actionId, { sessionId: null, runId: 'run_1' }, {
        surface: 'mcp',
        authority: 'account_automation',
        serverId: 'server_1',
        executionRunTargetMachineId: fallbackMachine,
        externalActionTarget: { kind: 'machine', machineId: explicitMachine },
      });
      expect(result).toMatchObject({
        ok: true,
        result: actionId === 'execution.run.get' ? { run: { runId: 'run_1' } } : { status: 'cancelled' },
      });
    },
  );

  it('retains the transport issuance witness on an admitted Stop without putting it in RPC input', async () => {
    let issued = false;
    let receivedInput: unknown;
    // ExecutionRunStop is the host transport boundary; Action admission remains real.
    const executor = createActionExecutor(createDeps({ executionRunStop: async (_sessionId, input, opts) => {
      receivedInput = input;
      opts?.onTransportIssued?.();
      return { ok: false, error: 'Connection lost', errorCode: 'transport_failed' };
    } }));
    const result = await executor.execute('execution.run.stop', { sessionId: 's1', runId: 'run-1' }, {
      surface: 'ui', authority: 'present_user', serverId: 'home-1',
      onTransportIssued: () => { issued = true; },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'transport_failed' });
    expect(issued).toBe(true);
    expect(receivedInput).toEqual({ runId: 'run-1' });
  });

  it('preserves the mounted host Session correlation and exact Machine on an immediate start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));
    const launchOrigin = { kind: 'session', sessionId: 's1', draftCorrelationId: 'draft_1' } as const;
    const context = { ...UI_CALLER, defaultSessionId: 's1', executionRunTargetMachineId: 'mounted_machine', executionRunLaunchOrigin: launchOrigin };

    await expect(executor.execute('execution.run.start', {
      ...RUN_START_BASE,
      launchOrigin: { kind: 'session', sessionId: 'forged', draftCorrelationId: 'forged' },
    }, context)).resolves.toMatchObject({ ok: true });

    expect(executionRunStart).toHaveBeenCalledWith('s1', expect.objectContaining({ launchOrigin }),
      expect.objectContaining({ targetMachineId: 'mounted_machine' }));
  });

  it('threads modelId + sessionConfigOptionOverrides on execution.run.start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));
    const overrides = buildAcpConfigOptionOverridesV1({
      updatedAt: 1,
      overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
    });

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, modelId: 'gpt-5.5', sessionConfigOptionOverrides: overrides },
      { ...UI_CALLER, defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    expect(executionRunStart).toHaveBeenCalledWith(
      's1', expect.objectContaining({ modelId: 'gpt-5.5', sessionConfigOptionOverrides: overrides }),
      expect.objectContaining({ approvalProfileTeamOrGroupDerived: false }),
    );
  });

  it('preserves a host-stamped Discussion launch origin as provenance only', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));
    const launchOrigin = {
      kind: 'discussion',
      serverId: 'home-1',
      discussionId: 'discussion_1',
      messageIds: ['message_1'],
      draftCorrelationId: 'draft_1',
    } as const;

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      {
        ...UI_CALLER,
        defaultSessionId: 's1',
        sessionInputSource: launchOrigin,
      },
    )).resolves.toMatchObject({ ok: true });

    expect(executionRunStart).toHaveBeenCalledWith(
      's1', expect.objectContaining({ launchOrigin }),
      expect.objectContaining({ approvalProfileTeamOrGroupDerived: false }),
    );
  });

  it('resolves the four execution-run Session scope forms at the canonical Action boundary', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));
    const { sessionId: _sessionId, ...startWithoutScope } = RUN_START_BASE;

    await executor.execute('execution.run.start' as any, {
      ...RUN_START_BASE,
      sessionId: 'session_explicit',
    }, { ...UI_CALLER, defaultSessionId: 'session_context' });
    await executor.execute('execution.run.start' as any, startWithoutScope, { ...UI_CALLER, defaultSessionId: 'session_context' });
    await executor.execute('execution.run.start' as any, {
      ...RUN_START_BASE,
      sessionId: null,
    }, { ...UI_CALLER, defaultSessionId: 'session_context' });
    await executor.execute('execution.run.start' as any, startWithoutScope, { ...UI_CALLER });

    expect(executionRunStart.mock.calls.map(([scope]) => scope)).toEqual([
      'session_explicit',
      'session_context',
      null,
      null,
    ]);
    expect(executionRunStart.mock.calls.every(([, request]) => !Object.hasOwn(request, 'sessionId'))).toBe(true);
    expect(executionRunCheckProtocolV2.mock.calls.map(([scope]) => scope)).toEqual([null, null]);
    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith(null, expect.objectContaining({ detachedScope: true }), undefined);
  });

  it('proves no Run was created when start preparation throws before entering transport', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      resolveServerIdForSessionId: () => {
        throw new Error('server lookup failed');
      },
    }));

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'action_failed',
      error: 'server lookup failed',
      failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null },
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated', errorClass: 'Error' } },
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('rejects a whitespace-only execution-run Session scope before V2 preflight or start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, sessionId: '   ' },
      { ...UI_CALLER, defaultSessionId: 'session_context', serverId: 'server_1' },
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' },
        issues: [{ code: 'custom', path: ['sessionId'] }] },
    });
    expect(executionRunCheckProtocolV2).not.toHaveBeenCalled();
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('refuses start-and-wait before starting a run when its host has no waiter', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const deps = createDeps({ executionRunStart });
    delete deps.executionRunWait;
    const result = await createActionExecutor(deps).execute(
      'execution.run.start',
      { ...RUN_START_BASE, waitForCompletion: true },
      { ...UI_CALLER, defaultSessionId: 's1' },
    );
    expect(executionRunStart).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  });

  it('preserves explicit detached scope and composes start-and-wait through the incumbent waiter', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunWait = vi.fn(async () => EXECUTION_RUN_WAIT_SUCCEEDED);
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      executionRunWait,
      executionRunCheckProtocolV2,
    }));

    const res = await executor.execute(
      'execution.run.start' as any,
      {
        ...RUN_START_BASE,
        sessionId: null,
        waitForCompletion: true,
        waitTimeoutSeconds: 12,
      },
      { ...UI_CALLER, defaultSessionId: 's1', serverId: 'server_1' },
    );

    expect(res).toEqual({
      ok: true,
      result: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
        wait: EXECUTION_RUN_WAIT_SUCCEEDED,
      },
    });
    expect(executionRunStart).toHaveBeenCalledWith(
      null,
      expect.not.objectContaining({
        sessionId: expect.anything(),
        waitForCompletion: expect.anything(),
        waitTimeoutSeconds: expect.anything(),
      }),
      expect.objectContaining({ approvalProfileTeamOrGroupDerived: false, serverId: 'server_1', originSessionId: 's1', surface: 'ui' }),
    );
    expect(executionRunWait).toHaveBeenCalledWith(
      null,
      { runId: 'run_1', timeoutSeconds: 12 },
      { serverId: 'server_1', originSessionId: 's1', surface: 'ui',
        runtimeAccountContext: { ...UI_RUNTIME_ACCOUNT_CONTEXT, defaultSessionId: 's1' } },
    );
    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith(
      null,
      {
        detachedScope: true,
        startAndWait: true,
        exactInputResults: false,
        runScopedAgentBindings: false,
        secretReferenceOverlay: false,
      },
      { serverId: 'server_1', originSessionId: 's1', surface: 'ui',
        runtimeAccountContext: { ...UI_RUNTIME_ACCOUNT_CONTEXT, defaultSessionId: 's1' } },
    );
  });

  it('preserves a client observation timeout and lets a later wait read the same admitted Run', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunWait = vi.fn()
      .mockResolvedValueOnce({ ok: false, code: 'observation_timeout', message: 'Execution-run observation deadline reached' })
      .mockResolvedValueOnce(EXECUTION_RUN_WAIT_SUCCEEDED);
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunWait }));
    const caller = { ...UI_CALLER, defaultSessionId: 's1' };

    await expect(executor.execute('execution.run.start', {
      ...RUN_START_BASE, waitForCompletion: true, waitTimeoutSeconds: 1,
    }, caller)).resolves.toMatchObject({
      ok: true,
      result: { runId: 'run_1', wait: { ok: false, code: 'observation_timeout' } },
    });
    await expect(executor.execute('execution.run.wait', { sessionId: 's1', runId: 'run_1' }, caller))
      .resolves.toEqual({ ok: true, result: EXECUTION_RUN_WAIT_SUCCEEDED });
    expect(executionRunStart).toHaveBeenCalledOnce();
  });

  it('keeps a successful start identity when caller cancellation ends only its composed wait', async () => {
    const caller = new AbortController();
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunWait = vi.fn(async (_sessionId: string | null, _request: unknown, opts?: { signal?: AbortSignal }) => {
      expect(opts?.signal).toBe(caller.signal);
      caller.abort();
      opts?.signal?.throwIfAborted();
    });
    const executionRunStop = vi.fn(async () => ({ ok: true }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      executionRunWait,
      executionRunStop,
      executionRunCheckProtocolV2,
    }));

    await expect(executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, waitForCompletion: true },
      { ...UI_CALLER, defaultSessionId: 's1', signal: caller.signal },
    )).resolves.toEqual({
      ok: true,
      result: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
        wait: { ok: false, code: 'cancelled' },
      },
    });
    expect(executionRunStart).toHaveBeenCalledTimes(1);
    expect(executionRunStop).not.toHaveBeenCalled();
  });

  it('preserves the canonical get result through the direct public waiter', async () => {
    const executionRunWait = vi.fn(async () => EXECUTION_RUN_WAIT_SUCCEEDED);
    const executor = createActionExecutor(createDeps({ executionRunWait }));

    await expect(executor.execute(
      'execution.run.wait' as any,
      { sessionId: 's1', runId: 'run_1' },
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: true,
      result: EXECUTION_RUN_WAIT_SUCCEEDED,
    });
  });

  it('publishes a direct waiter timeout through the strict Action result schema', async () => {
    const observationTimeout = {
      ok: true as const,
      status: 'running' as const,
      disposition: 'observation_timeout' as const,
      runId: 'run_1',
      timeoutMs: 1_000,
      observedAtMs: 2_000,
      deadlineAtMs: 1_500,
    };
    const executionRunWait = vi.fn(async () => observationTimeout);
    const executor = createActionExecutor(createDeps({ executionRunWait }));

    await expect(executor.execute(
      'execution.run.wait' as any,
      { sessionId: 's1', runId: 'run_1' },
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({ ok: true, result: observationTimeout });
  });

  it('unwraps the incumbent Session start service envelope before composing start-and-wait', async () => {
    const executionRunStart = vi.fn(async () => ({
      ok: true as const,
      data: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
        producerMetadata: { version: 2 },
      },
    }));
    const executionRunWait = vi.fn(async () => EXECUTION_RUN_WAIT_SUCCEEDED);
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const, exactMachineId: 'machine_1' }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      executionRunWait,
      executionRunCheckProtocolV2,
    }));

    await expect(executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, waitForCompletion: true },
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: true,
      result: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
        producerMetadata: { version: 2 },
        wait: EXECUTION_RUN_WAIT_SUCCEEDED,
      },
    });
    expect(executionRunWait).toHaveBeenCalledWith(
      's1',
      { runId: 'run_1' },
      { exactMachineId: 'machine_1' },
    );
  });

  it.each(['absent', 'notEvaluated'] as const)('identifies the %s Action Automation owner before an external detached start dispatches', async capability => {
    const { notEvaluatedActionAutomationPortV1 } = await import('./executor/actionAutomationAdmission.js');
    const starts: unknown[] = [];
    const executor = createActionExecutor(createDeps({
      ...(capability === 'notEvaluated' ? { actionAutomations: notEvaluatedActionAutomationPortV1 } : {}),
      executionRunStart: async (_sessionId, input) => {
        starts.push(input);
        return { runId: 'unexpected', callId: 'unexpected', sidechainId: 'unexpected' };
      },
    }));
    const result = await executor.execute('execution.run.start', { ...RUN_START_BASE, sessionId: null }, {
      surface: 'api', authority: 'account_automation', executionRunTargetMachineId: 'm1',
      externalActionTarget: { kind: 'machine', machineId: 'm1' },
      externalActionCredential: { accountId: 'account', principalId: 'principal', credentialId: 'credential',
        grant: { v: 1, actions: { families: [], ids: ['execution.run.start'] },
          targets: { sessions: [], machines: ['m1'] }, approve: false, origins: [], models: null,
          permissionModes: null, create: null } },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false,
      failureCause: { phase: 'action.automations.admission', errorClass: 'Error', errorCode: 'target_unavailable',
        httpStatus: null, nativeErrorReason: 'action_automation_owner_unavailable' },
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } });
    expect(starts).toEqual([]);
  });

  it.each(['returned', 'serialized', 'wrapped'] as const)('retains the detached Run refusal cause and no-effect evidence from a %s RPC failure', async transport => {
    const failureCause = {
      phase: 'providers.team_credential.model_catalog', errorClass: 'Error',
      errorCode: 'provider_model_not_found', httpStatus: null,
    } as const;
    const details = { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } as const;
    const executor = createActionExecutor(createDeps({
      // The Machine RPC reply is the boundary; admission and failure projection stay real.
      executionRunStart: async () => {
        const failure = { ok: false, code: 'target_unavailable', message: 'target_unavailable',
          failureCause, effectAttempted: false, details, privateProviderBody: 'PRIVATE_PROVIDER_BODY' };
        return transport === 'serialized'
          ? { errorCode: 'target_unavailable', error: 'target_unavailable', failureCause, effectAttempted: false, details }
          : transport === 'wrapped' ? { ok: true, data: failure } : failure;
      },
    }));
    const result = await executor.execute('execution.run.start', { ...RUN_START_BASE, sessionId: null },
      { ...UI_CALLER, executionRunTargetMachineId: 'm1' });
    expect(result).toEqual({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
      failureCause, effectAttempted: false, details: { executionRunStart: { ...details.executionRunStart,
        ...(transport === 'serialized' ? { errorClass: 'RpcError' } : {}) } } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_PROVIDER_BODY');
  });

  it('projects the incumbent Session start service failure as a failed Action result', async () => {
    const executionRunStart = vi.fn(async () => ({
      ok: false as const,
      code: 'execution_run_not_allowed',
      message: 'Execution runs disabled',
    }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'execution_run_not_allowed',
      error: 'Execution runs disabled',
      details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } },
    });
  });

  it('treats a complete returned Run identity as success even when the service envelope claims failure', async () => {
    const executionRunStart = vi.fn(async () => ({
      ok: false as const,
      code: 'execution_run_failed',
      message: 'contradictory failure',
      runId: 'run_1',
      callId: 'call_1',
      sidechainId: 'call_1',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
    }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toMatchObject({
      ok: true,
      result: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
      },
    });
  });

  it('treats a partial returned Run identity as outcomeUnknown even when failure details claim no run', async () => {
    const executionRunStart = vi.fn(async () => ({
      ok: false as const,
      code: 'execution_run_failed',
      message: 'contradictory partial identity',
      runId: 'run_1',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
    }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'execution_run_failed',
      error: 'contradictory partial identity',
      details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } },
    });
  });

  it('applies identity precedence inside a successful service wrapper before reading its nested failure', async () => {
    const executionRunStart = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        data: {
          ok: false,
          code: 'execution_run_failed',
          runId: 'run_1',
          callId: 'call_1',
          sidechainId: 'call_1',
          details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          ok: false,
          code: 'execution_run_failed',
          runId: 'run_2',
          details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
        },
      });
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: true,
      result: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
      },
    });
    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'execution_run_failed',
      error: 'execution_run_failed',
      details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } },
    });
  });

  it('preserves owner-proven no-run evidence and defaults malformed or missing start evidence to outcomeUnknown', async () => {
    const executionRunStart = vi.fn()
      .mockResolvedValueOnce({
        ok: false,
        code: 'execution_run_budget_exceeded',
        message: 'No budget',
        details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
      })
      .mockResolvedValueOnce({
        ok: false,
        code: 'execution_run_failed',
        message: 'Malformed evidence',
        details: { executionRunStart: { v: 1, runCreation: 'noRunCreated', retryable: true } },
      });
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toMatchObject({
      ok: false,
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
    });
    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toMatchObject({
      ok: false,
      details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } },
    });
  });

  it('keeps the returned start identity when wait observation throws after start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunWait = vi.fn(async () => {
      throw new Error('wait transport lost');
    });
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      executionRunWait,
      executionRunCheckProtocolV2,
    }));

    await expect(executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, waitForCompletion: true },
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: true,
      result: {
        runId: 'run_1',
        callId: 'call_1',
        sidechainId: 'call_1',
        wait: { ok: false, code: 'execution_run_failed' },
      },
    });
  });

  it('treats a successful start envelope without a complete run identity as outcome unknown', async () => {
    const executionRunStart = vi.fn(async () => ({ ok: true as const, data: {} }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    await expect(executor.execute(
      'execution.run.start' as any,
      RUN_START_BASE,
      { ...UI_CALLER, defaultSessionId: 's1' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'execution_run_failed',
      error: 'execution_run_invalid_response',
      details: { executionRunStart: { v: 1, runCreation: 'outcomeUnknown' } },
    });
  });

  it('normalizes internal execution-run service envelopes only at the public Action boundary', async () => {
    const executionRunList = vi.fn(async () => ({
      ok: true as const,
      data: { runs: [] },
    }));
    const detachedExecutionRunSend = vi.fn(async () => ({ ok: true as const }));
    const executionRunEnsure = vi.fn(async () => ({
      ok: true as const,
      data: {},
    }));
    const executionRunGet = vi.fn(async () => ({
      ok: false as const,
      code: 'execution_run_not_allowed',
      message: 'Execution runs disabled',
    }));
    const executor = createActionExecutor(createDeps({
      executionRunList,
      detachedExecutionRunSend,
      executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunEnsure,
      executionRunGet,
    }));

    await expect(executor.execute(
      'execution.run.list' as any,
      { sessionId: 's1' },
      RUN_DISPATCHER_CALLER,
    )).resolves.toEqual({ ok: true, result: { runs: [] } });
    await expect(executor.execute(
      'execution.run.send' as any,
      { sessionId: null, runId: 'run_1', message: 'Continue' },
      RUN_DISPATCHER_CALLER,
    )).resolves.toEqual({ ok: true, result: { ok: true } });
    await expect(executor.execute(
      'execution.run.ensure' as any,
      { sessionId: 's1', runId: 'run_1' },
      RUN_DISPATCHER_CALLER,
    )).resolves.toEqual({ ok: true, result: { ok: true } });
    await expect(executor.execute(
      'execution.run.get' as any,
      { sessionId: 's1', runId: 'run_1' },
      RUN_DISPATCHER_CALLER,
    )).resolves.toEqual({
      ok: false,
      errorCode: 'execution_run_not_allowed',
      error: 'Execution runs disabled',
    });
  });

  it.each(['execution.run.get', 'execution.run.list', 'execution.run.stop'] as const)(
    'preserves serialized execution-run RPC failures before validating %s success output', async (actionId) => {
      // These dependencies are the Machine RPC transport boundary. Both reply
      // shapes are emitted by RpcHandlerManager, including untyped exceptions.
      for (const reply of [
        { error: 'Machine unavailable', errorCode: 'RPC_CLIENT_NOT_AVAILABLE', effectAttempted: false,
          details: { field: 'machineId' } },
        { error: 'Unknown error' },
      ]) {
        const executor = createActionExecutor(createDeps({
          executionRunGet: async () => reply,
          executionRunList: async () => reply,
          executionRunStop: async () => reply,
        }));
        await expect(executor.execute(actionId, {
          sessionId: null, ...(actionId === 'execution.run.list' ? {} : { runId: 'run_1' }),
        }, UI_CALLER)).resolves.toMatchObject({
          ok: false,
          errorCode: 'errorCode' in reply ? reply.errorCode : 'action_failed',
          error: reply.error,
          ...('details' in reply ? { details: reply.details, effectAttempted: false } : {}),
        });
      }
    },
  );

  it.each(['execution.run.get', 'execution.run.stop'] as const)('still rejects malformed %s RPC replies through the declared success schema', async actionId => {
    const executor = createActionExecutor(createDeps({
      executionRunGet: async () => ({ error: 'Malformed reply', errorCode: 7 }),
      executionRunStop: async () => ({ error: 'Malformed reply', errorCode: 7 }),
    }));
    await expect(executor.execute(actionId, { sessionId: null, runId: 'run_1' }, UI_CALLER))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });

  it('requires and threads active-turn authority for every Agent existing-run effect', async () => {
    const detachedExecutionRunSend = vi.fn(async () => ({ ok: true, data: {} }));
    const executionRunEnsure = vi.fn(async () => ({ ok: true, data: {} }));
    const executionRunEnsureOrStart = vi.fn(async () => ({
      ok: true,
      data: { runId: 'run_1', created: false },
    }));
    const executionRunStreamStart = vi.fn(async () => ({
      ok: true,
      data: { streamId: 'stream_1' },
    }));
    const executionRunAction = vi.fn(async () => ({ ok: true, data: {} }));
    const executor = createActionExecutor(createDeps({
      detachedExecutionRunSend,
      executionRunCheckProtocolV2: async () => ({ ok: true }),
      executionRunEnsure,
      executionRunEnsureOrStart,
      executionRunStreamStart,
      executionRunAction,
    }));

    const effects = [
      ['execution.run.send', { sessionId: null, runId: 'run_1', message: 'continue' }, detachedExecutionRunSend],
      ['execution.run.ensure', { sessionId: 's1', runId: 'run_1' }, executionRunEnsure],
      ['execution.run.ensure_or_start', { sessionId: 's1', runId: 'run_1' }, executionRunEnsureOrStart],
      ['execution.run.stream.start', { sessionId: 's1', runId: 'run_1', message: 'continue' }, executionRunStreamStart],
      ['execution.run.action', { sessionId: 's1', runId: 'run_1', actionId: 'task.commit', input: {} }, executionRunAction],
    ] as const;

    for (const [actionId, input, dependency] of effects) {
      await expect(executor.execute(actionId, input, {
        surface: 'agent',
        defaultSessionId: 's1',
        sessionListAccess: 'current_session',
        callerPermissionMode: 'yolo',
      })).resolves.toMatchObject({
        ok: false,
        errorCode: 'causal_permission_authority_invalid',
      });
      expect(dependency).not.toHaveBeenCalled();

      const result = await executor.execute(actionId, input, RUN_DISPATCHER_CALLER);
      expect(result, `${actionId}: ${JSON.stringify(result)}`).toMatchObject({ ok: true });
      expect(dependency).toHaveBeenCalledWith(
        input.sessionId,
        expect.anything(),
        expect.objectContaining({
          causalPermissionAuthority: ACTIVE_TURN_AUTHORITY,
          effectiveCallerPermissionMode: 'read-only',
        }),
      );
      dependency.mockClear();
    }
  });

  it('threads the admitted origin only through nested execution.run.action', async () => {
    const executionRunAction = vi.fn(async () => ({ ok: true, data: {} }));
    const executor = createActionExecutor(createDeps({
      executionRunAction,
      executionRunCheckProtocolV2: async () => ({ ok: true }),
    }));
    const actionCaller = { kind: 'plugin', pluginId: 'example.plugin' } as const;

    await expect(executor.execute('execution.run.action', {
      sessionId: 's1',
      runId: 'run_1',
      actionId: 'task.commit',
      input: {},
    }, {
      ...RUN_DISPATCHER_CALLER,
      authority: 'account_automation',
      actionCaller,
      serverId: 'server_1',
      runtimeAccountId: 'account_1',
      actionRequestId: 'request_1',
      defaultSessionMachineId: 'machine_1',
    })).resolves.toMatchObject({ ok: true });

    expect(executionRunAction).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ runId: 'run_1', actionId: 'task.commit' }),
      expect.objectContaining({
        serverId: 'server_1',
        authority: 'account_automation',
        actionCaller,
        runtimeAccountId: 'account_1',
        actionRequestId: 'request_1',
        defaultSessionMachineId: 'machine_1',
        causalPermissionAuthority: ACTIVE_TURN_AUTHORITY,
        effectiveCallerPermissionMode: 'read-only',
      }),
    );
  });

  it('threads a Workflow Run mediated source through detached continuation admission', async () => {
    const detachedExecutionRunSend = vi.fn(async () => ({ ok: true, data: {} }));
    const permissionRequestStore = Object.freeze({ kind: 'workflow-invocation-b' });
    const executor = createActionExecutor(createDeps({
      detachedExecutionRunSend,
      executionRunCheckProtocolV2: async () => ({ ok: true }),
    }));
    const sourceAuthority = {
      mediatorPluginId: 'happier.channels',
      sourceRef: 'channels:binding:binding-1',
      sourceRevisionOrEpoch: '4:7',
      remoteApprovalMaxScope: 'session' as const,
    };

    const result = await executor.execute('execution.run.send', {
      sessionId: null,
      runId: 'run_1',
      message: 'continue',
      localInputId: 'workflow-input-b',
    }, {
      surface: 'agent',
      authority: 'account_automation',
      executionRunTargetMachineId: 'machine_1',
      executionRunPermissionRequestStore: permissionRequestStore,
      actionCaller: {
        kind: 'workflowRun',
        runId: 'workflow-run-1',
        authorization: {
          admittedPermissionCeiling: 'read-only',
          principal: { kind: 'host' },
          sourceAuthority,
        },
      },
    });
    expect(result).toMatchObject({ ok: true });

    expect(detachedExecutionRunSend).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ runId: 'run_1', message: 'continue', localInputId: 'workflow-input-b' }),
      expect.objectContaining({
        effectiveCallerPermissionMode: 'read-only',
        permissionRequestStore,
        causalPermissionAuthority: {
          kind: 'admittedSessionInputV1',
          admittedPermissionCeiling: 'read-only',
          sourceAuthority: {
            kind: 'mediatedExternal',
            ...sourceAuthority,
            admittedPermissionCeiling: 'read-only',
          },
        },
      }),
    );
  });

  it('fails closed before detached start when the exact target lacks the V2 execution-run capability', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({
      ok: false as const,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
    }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, sessionId: null, waitForCompletion: true },
      { ...UI_CALLER, defaultSessionId: 's1', serverId: 'server_1' },
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
    });
    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith(
      null,
      {
        detachedScope: true,
        startAndWait: true,
        exactInputResults: false,
        runScopedAgentBindings: false,
        secretReferenceOverlay: false,
      },
      { serverId: 'server_1', originSessionId: 's1', surface: 'ui',
        runtimeAccountContext: { ...UI_RUNTIME_ACCOUNT_CONTEXT, defaultSessionId: 's1' } },
    );
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('fails closed before a V2 start when capability negotiation is unavailable', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2: undefined }));

    for (const input of [
      { ...RUN_START_BASE, sessionId: null },
      { ...RUN_START_BASE, sessionId: 'session_explicit', waitForCompletion: true },
    ]) {
      await expect(executor.execute(
        'execution.run.start' as any,
        input,
        { ...UI_CALLER, defaultSessionId: 's1', serverId: 'server_1' },
      )).resolves.toEqual({
        ok: false,
        errorCode: 'execution_run_protocol_unsupported',
        error: 'execution_run_protocol_unsupported',
        details: {
          executionRunStart: { v: 1, runCreation: 'noRunCreated' },
        },
      });
    }
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('requires exact V2 overlay support even for an immediate Session-scoped start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({
      ok: false as const,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
    }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));

    await expect(executor.execute(
      'execution.run.start' as any,
      {
        ...RUN_START_BASE,
        sessionId: 's1',
        secretReferenceOverlay: {
          v: 1,
          bindings: { API_KEY: { ref: 'happier:shared-secret:v1:resource', revision: 3 } },
        },
      },
      { ...UI_CALLER, defaultSessionId: 's1', serverId: 'server_1' },
    )).resolves.toEqual({
      ok: false,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
      details: {
        executionRunStart: { v: 1, runCreation: 'noRunCreated' },
        updateRequired: {
          kind: 'update_required',
          operation: 'execution.run.start',
          component: 'daemon',
          reason: 'execution_run_secret_reference_overlay_update_required',
        },
      },
    });
    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith(
      's1',
      {
        detachedScope: false,
        startAndWait: false,
        exactInputResults: false,
        runScopedAgentBindings: false,
        secretReferenceOverlay: true,
      },
      { serverId: 'server_1', surface: 'ui',
        runtimeAccountContext: { ...UI_RUNTIME_ACCOUNT_CONTEXT, defaultSessionId: 's1' } },
    );
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('preserves the V2 capability owner\'s exact-machine routing through detached start-and-wait', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunWait = vi.fn(async () => EXECUTION_RUN_WAIT_SUCCEEDED);
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const, exactMachineId: 'machine_2' }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      executionRunWait,
      executionRunCheckProtocolV2,
    }));

    await expect(executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, sessionId: null, waitForCompletion: true },
      { ...UI_CALLER, defaultSessionId: 's1', serverId: 'server_1' },
    )).resolves.toEqual(expect.objectContaining({ ok: true }));

    expect(executionRunStart).toHaveBeenCalledWith(
      null,
      expect.any(Object),
      expect.objectContaining({ approvalProfileTeamOrGroupDerived: false, serverId: 'server_1', originSessionId: 's1', exactMachineId: 'machine_2', surface: 'ui' }),
    );
    expect(executionRunWait).toHaveBeenCalledWith(
      null,
      { runId: 'run_1' },
      { serverId: 'server_1', originSessionId: 's1', exactMachineId: 'machine_2', surface: 'ui',
        runtimeAccountContext: { ...UI_RUNTIME_ACCOUNT_CONTEXT, defaultSessionId: 's1' } },
    );
  });

  it('passes a host-stamped detached target to V2 preflight before dispatch uses its exact machine', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const, exactMachineId: 'machine_exact' }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));

    await expect(executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, sessionId: null },
      {
        ...UI_CALLER,
        serverId: 'server_1',
        // The mount host, not Action input, vouches for this selection.
        executionRunTargetMachineId: 'machine_mounted',
      },
    )).resolves.toEqual(expect.objectContaining({ ok: true }));

    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith(
      null,
      {
        detachedScope: true,
        startAndWait: false,
        exactInputResults: false,
        runScopedAgentBindings: false,
        secretReferenceOverlay: false,
      },
      { serverId: 'server_1', targetMachineId: 'machine_mounted', surface: 'ui',
        runtimeAccountContext: { ...UI_RUNTIME_ACCOUNT_CONTEXT, executionRunTargetMachineId: 'machine_mounted' } },
    );
    expect(executionRunStart).toHaveBeenCalledWith(
      null,
      expect.any(Object),
      expect.objectContaining({ approvalProfileTeamOrGroupDerived: false, serverId: 'server_1', targetMachineId: 'machine_mounted', exactMachineId: 'machine_exact', surface: 'ui' }),
    );
  });

  it('merges the configOptions shorthand into sessionConfigOptionOverrides and strips it', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, configOptions: { reasoning_effort: 'high' } },
      { ...UI_CALLER, defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    const request = executionRunStart.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(request.configOptions).toBeUndefined();
    const overrides = request.sessionConfigOptionOverrides as { overrides: Record<string, { value: unknown }> };
    expect(overrides.overrides.reasoning_effort.value).toBe('high');
  });

  it('fails closed when configOptions conflicts with sessionConfigOptionOverrides', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));
    const overrides = buildAcpConfigOptionOverridesV1({
      updatedAt: 1,
      overrides: { reasoning_effort: { updatedAt: 1, value: 'low' } },
    });

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, sessionConfigOptionOverrides: overrides, configOptions: { reasoning_effort: 'high' } },
      { ...UI_CALLER, defaultSessionId: 's1' },
    );

    expect(res).toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' },
        issues: [{ code: 'conflicting_selection', path: ['configOptions', 'reasoning_effort'] }] },
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('threads modelId + merged effort into every delegate.start per-target run request', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'subagents.delegate.start' as any,
      {
        sessionId: 's1',
        backendTargetKeys: ['agent:codex', 'agent:claude'],
        instructions: 'do it',
        permissionMode: 'read_only',
        modelId: 'gpt-5.5',
        configOptions: { reasoning_effort: 'high' },
      },
      { ...UI_CALLER, defaultSessionId: 's1', callerPermissionMode: 'workspace_write' },
    );

    expect(res.ok).toBe(true);
    expect(executionRunStart).toHaveBeenCalledTimes(2);
    for (const call of executionRunStart.mock.calls) {
      const request = call[1] as Record<string, unknown>;
      expect(request.modelId).toBe('gpt-5.5');
      const overrides = request.sessionConfigOptionOverrides as { overrides: Record<string, { value: unknown }> };
      expect(overrides.overrides.reasoning_effort.value).toBe('high');
    }
  });

  it('capability-gates and forwards one value-free Saved Secret overlay through delegate.start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({ ok: true as const, exactMachineId: 'machine_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));
    const secretReferenceOverlay = {
      v: 1 as const,
      bindings: {
        OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:secret-1', revision: 7 },
      },
    };

    const result = await executor.execute('subagents.delegate.start' as any, {
      sessionId: 's1',
      backendTargetKeys: ['agent:codex'],
      instructions: 'do it',
      permissionMode: 'read_only',
      secretReferenceOverlay,
    }, { ...UI_CALLER, defaultSessionId: 's1', callerPermissionMode: 'workspace_write' });

    expect(result.ok).toBe(true);
    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith('s1', expect.objectContaining({
      secretReferenceOverlay: true,
    }), undefined);
    expect(executionRunStart).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ secretReferenceOverlay }),
      expect.objectContaining({ exactMachineId: 'machine_1' }),
    );
  });

  it('starts no delegate run when the exact target cannot consume a Saved Secret overlay', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({
      ok: false as const,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
    }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));

    const result = await executor.execute('subagents.delegate.start' as any, {
      sessionId: 's1',
      backendTargetKeys: ['agent:codex'],
      instructions: 'do it',
      permissionMode: 'read_only',
      secretReferenceOverlay: {
        v: 1,
        bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:secret-1', revision: 7 } },
      },
    }, { ...UI_CALLER, defaultSessionId: 's1', callerPermissionMode: 'workspace_write' });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'execution_run_protocol_unsupported',
      details: {
        executionRunStart: { v: 1, runCreation: 'noRunCreated' },
        updateRequired: { kind: 'update_required' },
      },
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('threads one exact Team credential model selection into the selected delegate run', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({
      ok: true as const,
      exactMachineId: 'machine-team-capable',
    }));
    const executor = createActionExecutor(createDeps({ executionRunStart, executionRunCheckProtocolV2 }));
    const teamCredentialModel = {
      kind: 'team_credential_provider_model' as const,
      resourceId: 'resource-1',
      teamId: 'team-1',
      expectedResourceRevision: 4,
      deliveryMode: 'brokered' as const,
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
      modelId: 'team-model',
    };
    const teamCredentialSessionBindingConsent = {
      v: 1 as const,
      sessionId: 's1',
      teamId: teamCredentialModel.teamId,
      resourceId: teamCredentialModel.resourceId,
      expectedResourceRevision: teamCredentialModel.expectedResourceRevision,
    };

    const result = await executor.execute('subagents.delegate.start' as any, {
      sessionId: 's1',
      backendTargetKeys: ['agent:happier.agent.codex/codex'],
      instructions: 'do it',
      permissionMode: 'read_only',
      modelId: teamCredentialModel.modelId,
      teamCredentialModel,
      teamCredentialSessionBindingConsent,
    }, { ...UI_CALLER, defaultSessionId: 's1', callerPermissionMode: 'workspace_write' });

    expect(result.ok).toBe(true);
    expect(executionRunStart).toHaveBeenCalledTimes(1);
    expect(executionRunStart).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        modelId: teamCredentialModel.modelId,
        teamCredentialModel,
        teamCredentialSessionBindingConsent,
      }),
      expect.objectContaining({ approvalProfileTeamOrGroupDerived: false, exactMachineId: 'machine-team-capable' }),
    );
    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith(
      's1',
      {
        detachedScope: false,
        startAndWait: false,
        exactInputResults: false,
        runScopedAgentBindings: true,
        secretReferenceOverlay: false,
      },
      undefined,
    );
    const runRequest = executionRunStart.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(runRequest).not.toHaveProperty('intentInput.teamCredentialSessionBindingConsent');
  });

  it.each([
    ['review.start', {
      sessionId: 's1',
      scope: 'repository',
      reviewers: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }],
      instructions: 'review it',
      teamCredentialModel: {
        kind: 'team_credential_provider_model',
        resourceId: 'resource-1',
        teamId: 'team-1',
        expectedResourceRevision: 4,
        deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'team-model',
      },
    }],
    ['subagents.plan.start', {
      sessionId: 's1',
      backendTargetKeys: ['agent:happier.agent.codex/codex'],
      instructions: 'plan it',
      teamCredentialModel: {
        kind: 'team_credential_provider_model',
        resourceId: 'resource-1',
        teamId: 'team-1',
        expectedResourceRevision: 4,
        deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'team-model',
      },
    }],
    ['subagents.delegate.start', {
      sessionId: 's1',
      backendTargetKeys: ['agent:happier.agent.codex/codex'],
      instructions: 'do it',
      permissionMode: 'read_only',
      teamCredentialModel: {
        kind: 'team_credential_provider_model',
        resourceId: 'resource-1',
        teamId: 'team-1',
        expectedResourceRevision: 4,
        deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'team-model',
      },
    }],
  ] as const)('starts zero runs when %s cannot prove Team-binding capability', async (actionId, input) => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executionRunCheckProtocolV2 = vi.fn(async () => ({
      ok: false as const,
      errorCode: 'execution_run_protocol_unsupported',
      error: 'execution_run_protocol_unsupported',
    }));
    const executor = createActionExecutor(createDeps({
      executionRunStart,
      executionRunCheckProtocolV2,
      reviewEnginesList: vi.fn(async () => ({ items: [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }] })),
    }));

    await expect(executor.execute(
      actionId,
      input,
      { ...UI_CALLER, defaultSessionId: 's1', callerPermissionMode: 'workspace_write' },
    )).resolves.toMatchObject({
      ok: false,
      errorCode: 'execution_run_protocol_unsupported',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
    });
    expect(executionRunCheckProtocolV2).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ runScopedAgentBindings: true }),
      undefined,
    );
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('starts no delegate run when an exact Team selection is ambiguous or targets another backend', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));
    const teamCredentialModel = {
      kind: 'team_credential_provider_model' as const,
      resourceId: 'resource-1',
      teamId: 'team-1',
      expectedResourceRevision: 4,
      deliveryMode: 'brokered' as const,
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
      modelId: 'team-model',
    };

    for (const backendTargetKeys of [
      ['agent:happier.agent.codex/codex', 'agent:happier.agent.claude/claude'],
      ['agent:happier.agent.claude/claude'],
    ]) {
      const result = await executor.execute('subagents.delegate.start' as any, {
        sessionId: 's1',
        backendTargetKeys,
        instructions: 'do it',
        permissionMode: 'read_only',
        modelId: teamCredentialModel.modelId,
        teamCredentialModel,
      }, { ...UI_CALLER, defaultSessionId: 's1', callerPermissionMode: 'workspace_write' });
      expect(result).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    }
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('normalizes a simple-string connectedServices selection on execution.run.start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, connectedServices: 'openai-codex:group:happier' },
      { ...UI_CALLER, defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    const request = executionRunStart.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(request.connectedServices).toEqual({
      v: 2,
      bindingsByServiceId: {
        'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'happier' },
      },
    });
  });

  it('normalizes the global native shorthand to an explicit account-default opt-out', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, connectedServices: 'native' },
      { ...UI_CALLER, defaultSessionId: 's1' },
    );

    expect(res.ok).toBe(true);
    const request = executionRunStart.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(request.connectedServices).toBeNull();
  });

  it('fails closed and starts no run when connectedServices is malformed', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'execution.run.start' as any,
      { ...RUN_START_BASE, connectedServices: 'not-a-service:bogus:x' },
      { ...UI_CALLER, defaultSessionId: 's1' },
    );

    expect(res).toMatchObject({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
      details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' },
        issues: expect.arrayContaining([{ code: 'invalid_union', path: ['connectedServices'] }]) },
    });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('normalizes per-target simple-string connectedServices on delegate.start', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const executor = createActionExecutor(createDeps({ executionRunStart }));

    const res = await executor.execute(
      'subagents.delegate.start' as any,
      {
        sessionId: 's1',
        backendTargetKeys: ['agent:codex'],
        instructions: 'do it',
        permissionMode: 'read_only',
        connectedServicesByBackendTargetKey: { 'agent:codex': 'openai-codex:native' },
      },
      { ...UI_CALLER, defaultSessionId: 's1', callerPermissionMode: 'workspace_write' },
    );

    expect(res.ok).toBe(true);
    const request = executionRunStart.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(request.connectedServices).toEqual({
      v: 2,
      bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' } },
    });
  });
});

describe('run start readiness admission', () => {
  const fact = (overrides: Record<string, unknown>) => ({
    agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: null,
    update: { supported: false, command: null },
    signIn: { status: 'signedIn', loginSupport: 'login_terminal' },
    platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null },
    dependencies: [], ...overrides,
  });
  const start = async (machineFact: Record<string, unknown>, route: 'native' | 'connected' = 'native') => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const machinesAgentsList = vi.fn(async () => ({ items: [fact(machineFact)] }));
    const deps = createDeps({ executionRunStart, machinesAgentsList,
      agentsConnectedDefaultRoutesRead: vi.fn(async () => ({ codex: route })) });
    const result = await createActionExecutor(deps).execute('subagents.delegate.start', {
      sessionId: 's1', instructions: 'Do the work', backendTargetKeys: [START_TARGET_KEY],
    }, { ...RUN_DISPATCHER_CALLER, actionCaller: START_CONTEXT.caller, agentStartContext: START_CONTEXT });
    return { result, starts: executionRunStart.mock.calls.length, machineIds: machinesAgentsList.mock.calls.map(call => (call as any)[0]?.machineId) };
  };

  it('starts no run on an Agent the Session Machine has not installed, with the typed launch code', async () => {
    const missing = await start({ installed: false });
    expect(missing.starts).toBe(0);
    expect(missing.machineIds).toEqual(['m1']);
    expect(missing.result).toMatchObject({ result: { results: [{ ok: false, errorCode: 'agent_cli_missing' }] } });
  });

  it('keeps the run-start failure contract on execution.run.start: no Run created, typed code', async () => {
    const executionRunStart = vi.fn(async () => ({ runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' }));
    const deps = createDeps({ executionRunStart, machinesAgentsList: vi.fn(async () => ({ items: [fact({ installed: false })] })) });
    const result = await createActionExecutor(deps).execute('execution.run.start', RUN_START_BASE,
      { ...RUN_DISPATCHER_CALLER, actionCaller: START_CONTEXT.caller, agentStartContext: START_CONTEXT });
    expect(result).toMatchObject({ ok: false, errorCode: 'agent_cli_missing',
      details: { executionRunStart: { runCreation: 'noRunCreated' } } });
    expect(executionRunStart).not.toHaveBeenCalled();
  });

  it('leaves authentication to launch, including signed-out native inventory without a connected default', async () => {
    expect((await start({})).starts).toBe(1);
    expect((await start({ signIn: { status: 'signedOut', loginSupport: 'login_terminal' } })).starts).toBe(1);
    expect((await start({ signIn: { status: 'signedOut', loginSupport: 'login_terminal' } }, 'connected')).starts).toBe(1);
  });
});

const HAND_WRITTEN_SECRET = { presetSecretReferences: { KEY: formatSharedSavedSecretRefV1('own') } };
const HAND_WRITTEN_START = { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Do the work' };
const HAND_WRITTEN_REVIEW = { sessionId: 's1', instructions: 'Review', scope: 'repository' };
it.each([
  { name: 'a Run', actionId: 'execution.run.start', input: { ...RUN_START_BASE, ...HAND_WRITTEN_SECRET } },
  { name: 'a Run or its reuse', actionId: 'execution.run.ensure_or_start', input: { sessionId: 's1', start: { ...RUN_START_BASE, sessionId: undefined, ...HAND_WRITTEN_SECRET } } },
  { name: 'a delegation', actionId: 'subagents.delegate.start', input: { ...HAND_WRITTEN_START, ...HAND_WRITTEN_SECRET } },
  { name: 'a plan', actionId: 'subagents.plan.start', input: { ...HAND_WRITTEN_START, ...HAND_WRITTEN_SECRET } },
  { name: 'a voice Agent', actionId: 'voice_agent.start', input: { ...HAND_WRITTEN_START, ...HAND_WRITTEN_SECRET } },
  { name: 'a reviewer', actionId: 'review.start', input: { ...HAND_WRITTEN_REVIEW, reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY, ...HAND_WRITTEN_SECRET }] } },
  { name: 'all reviewers', actionId: 'review.start', input: { ...HAND_WRITTEN_REVIEW, reviewers: [{ kind: 'engine', engineId: START_TARGET_KEY }], ...HAND_WRITTEN_SECRET } },
] as const)('starts $name with a secret written as its Preset\'s only for a token that may list secrets', async ({ actionId, input }) => {
  const start = async (ids: readonly string[] | 'the person') => {
    const executionRunEnsureOrStart = vi.fn(async () => ({}));
    const deps = createDeps({ executionRunEnsureOrStart, reviewEnginesList: async () => ({ items: [{ targetKey: START_TARGET_KEY, label: 'Codex', enabled: true }] }) });
    const result = await createActionExecutorWithEmptyAutomationPort(deps).execute(actionId, input, {
      ...(ids === 'the person' ? { surface: actionId === 'execution.run.ensure_or_start' ? 'rpc' as const : 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } } : tokenContext(actionId, {}, ids)),
      executionRunTargetMachineId: 'm1', ...(actionId === 'review.start' ? { expectedSessionMachineId: 'm1' } : {}) });
    return { result, starts: [...vi.mocked(deps.executionRunStart!).mock.calls, ...executionRunEnsureOrStart.mock.calls] as unknown as readonly (readonly unknown[])[] };
  };
  const refused = await start([actionId]);
  expect(JSON.stringify(refused.result)).toMatch(/credential_scope_denied.*action_not_granted/u);
  expect(refused.starts).toEqual([]);
  for (const caller of [[actionId, 'secrets.list'], 'the person'] as const) {
    const allowed = await start(caller);
    expect(allowed.starts, JSON.stringify(allowed.result)).toHaveLength(1);
    expect((allowed.starts[0]![1] as { intentInput?: object }).intentInput ?? {}).not.toHaveProperty('presetSecretReferences');
  }
});

const MODE_LIMITED_PRESET_ID = 'mode-limited-preset';
it.each([
  { name: 'a Run naming a wider mode', permissionMode: 'yolo', limit: ['read-only'], refused: true },
  { name: 'a delegation leaving the mode to its default', actionId: 'subagents.delegate.start', limit: ['read-only'], refused: true },
  { name: 'a Preset setting the mode', actionId: 'subagents.delegate.start', preset: true, limit: ['safe-yolo'], refused: true },
  { name: 'a Preset setting an allowed mode', actionId: 'subagents.delegate.start', preset: true, limit: ['read-only'], started: 'read_only' },
  { name: 'a delegation by default', actionId: 'subagents.delegate.start', limit: ['acceptEdits'], started: 'workspace_write' },
  { name: 'a Run without tools', permissionMode: 'no_tools', limit: ['yolo'], started: 'no_tools' },
  { name: 'an unlimited token', permissionMode: 'yolo', limit: null, started: 'yolo' },
] as const)('keeps $name inside the API token permission modes', async testCase => {
  const actionId = 'actionId' in testCase ? testCase.actionId : 'execution.run.start';
  const deps = createDeps({ profileActionExecute: createRunPresetActionPort(MODE_LIMITED_PRESET_ID,
    () => ({ agentTargetKey: START_TARGET_KEY, permission: 'read-only' })) });
  const result = await createActionExecutorWithEmptyAutomationPort(deps).execute(actionId, actionId === 'execution.run.start'
    ? { ...RUN_START_BASE, permissionMode: 'permissionMode' in testCase ? testCase.permissionMode : undefined }
    : { sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Do the work',
      ...('preset' in testCase ? { launchProfileId: MODE_LIMITED_PRESET_ID } : {}) }, tokenContext(actionId, { permissionModes: testCase.limit }));
  if ('refused' in testCase) {
    expect(JSON.stringify(result)).toContain('permission_mode_not_granted');
    expect(deps.executionRunStart).not.toHaveBeenCalled();
    return;
  }
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(vi.mocked(deps.executionRunStart!).mock.calls.map(call => call[1])).toMatchObject([{ permissionMode: testCase.started }]);
});

it('narrows a Plan Run with an Ask workspace limit to read-only before checking the token grant', async () => {
  const deps = createDeps({ profileActionExecute: createRunPresetActionPort(MODE_LIMITED_PRESET_ID,
    () => ({ agentTargetKey: START_TARGET_KEY, permission: 'yolo', workspaceWrites: 'ask' })) });
  const { permissionMode: _mode, ...start } = RUN_START_BASE;
  const result = await createActionExecutorWithEmptyAutomationPort(deps).execute('execution.run.start', {
    ...start, intent: 'plan', presetId: MODE_LIMITED_PRESET_ID,
  }, tokenContext('execution.run.start', { permissionModes: ['read-only'] }));
  expect(result).toMatchObject({ ok: true });
  expect(vi.mocked(deps.executionRunStart!).mock.calls.map(call => call[1]))
    .toMatchObject([{ permissionMode: 'read_only', workspaceWrites: 'ask' }]);
});

it.each([
  { name: 'needs the mode itself on ensure-or-start', actionId: 'execution.run.ensure_or_start', errorCode: 'invalid_parameters' },
  { name: 'reads the named mode on ensure-or-start', actionId: 'execution.run.ensure_or_start', permissionMode: 'yolo', errorCode: 'permission_mode_not_granted' },
] as const)('refuses a read-only API token before the Run starts: $name', async testCase => {
  const executionRunEnsureOrStart = vi.fn(async () => ({}));
  const deps = createDeps({ executionRunEnsureOrStart, profileActionExecute: createRunPresetActionPort(MODE_LIMITED_PRESET_ID,
    () => ({ agentTargetKey: START_TARGET_KEY, permission: 'yolo' })) });
  const { permissionMode: _mode, sessionId, ...start } = { ...RUN_START_BASE, intent: 'plan' };
  const result = await createActionExecutorWithEmptyAutomationPort(deps).execute(testCase.actionId, testCase.actionId === 'execution.run.start'
    ? { ...start, sessionId, presetId: MODE_LIMITED_PRESET_ID }
    : { sessionId, start: { ...start, launchProfileId: MODE_LIMITED_PRESET_ID,
      ...('permissionMode' in testCase ? { permissionMode: testCase.permissionMode } : {}) } },
  tokenContext(testCase.actionId, { permissionModes: ['read-only'] }));
  expect(result).toMatchObject({ ok: false, errorCode: testCase.errorCode });
  expect(deps.executionRunStart).not.toHaveBeenCalled();
  expect(executionRunEnsureOrStart).not.toHaveBeenCalled();
});

it.each([
  { commitModelId: 'granted-model', started: true },
  { commitModelId: 'other-model' },
  { commitModelId: undefined },
] as const)('keeps the Voice commit model $commitModelId inside the API token models', async testCase => {
  const deps = createDeps();
  const result = await createActionExecutorWithEmptyAutomationPort(deps).execute('voice_agent.start', {
    sessionId: 's1', backendTargetKeys: [START_TARGET_KEY], instructions: 'Talk', chatModelId: 'granted-model',
    ...(testCase.commitModelId ? { commitModelId: testCase.commitModelId } : {}),
  }, tokenContext('voice_agent.start', { models: [{ agentTargetKey: START_TARGET_KEY, providerConnectionId: null, modelId: 'granted-model' }] }));
  if ('started' in testCase) {
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { results: [{ ok: true }] } });
    expect(deps.executionRunStart).toHaveBeenCalledOnce();
    return;
  }
  expect(JSON.stringify(result)).toContain('model_not_granted');
  expect(deps.executionRunStart).not.toHaveBeenCalled();
});

function tokenContext(actionId: string, limits: Partial<Pick<ApiTokenGrantV1, 'models' | 'permissionModes'>>,
  ids: readonly string[] = [actionId]): ActionExecutorContext {
  return { surface: 'api', authority: 'account_automation', defaultSessionId: 's1',
    serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
    externalActionCredential: { accountId: 'account', principalId: 'token', credentialId: 'token', grant: {
      v: 1, actions: { families: [], ids: [...ids] }, targets: { sessions: ['s1'], machines: [] }, approve: false,
      origins: [], models: null, permissionModes: null, create: null, ...limits,
    } } };
}
