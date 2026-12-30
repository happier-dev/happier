import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { accountSettingsParse, createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol';
import { setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionCreationTargetPreparationResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { configuration } from '@/configuration';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionDeps } from './createCliActionDeps';
import { resolveCliAgentStartContextV1 } from './resolveCliAgentStartContextV1';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { inheritedCodexInput } from './sessionSpawnNew.agent.testkit';
import { createSessionRoleContext } from '../roles/sessionRoleContext';
import { createRoleSourceReader } from '../roles/roleSources';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { resetActiveAccountSettingsSnapshotForTests } from '../../settings/accountSettings/activeAccountSettingsSnapshot';
import type { ExecutionRunAppliedParentSelection, ExecutionRunAppliedParentSelectionReader } from '../../agent/runtime/bridges/executionRun/runtime/openInputs';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { HELPER_QUIET_REPORT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';

const network = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: network.io }));

afterEach(() => { vi.restoreAllMocks(); network.io.mockReset(); resetActiveAccountSettingsSnapshotForTests(); });

it.each([false, true])('admits cont6 inherited MCP spawn and carries a Bot quiet choice (observed=%s)', async observed => {
  const sessionId = 'cmvd7yezo007vmcol3pu0sjus';
  const serverId = 'stack_agent-qa-orc__id_default';
  const machineId = '230d042f-545c-4245-b269-b3ac209add77';
  const backendTarget = resolveBackendTargetFromSessionMetadata({ flavor: 'codex' });
  if (!backendTarget) throw new Error('Missing native Agent target fixture');
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'qa-owner' })).toString('base64url')}.signature`;
  const metadata = { machineId, path: '/tmp', flavor: 'codex' };
  let selectionAvailable = true;
  let backendAvailable = true;
  let roleSourceAvailable = true;
  let botPausedAt: number | null = null;
  const guestRequester = { serverId, accountId: 'qa-guest' };
  let isBot = false;
  const teamModel = {
    kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: 'shared-codex-model',
    expectedResourceRevision: 7, deliveryMode: 'brokered',
    agentTargetKey: inheritedCodexInput.modelSelection.ref.agentTargetKey, modelId: 'shared-codex',
  } as const;
  let useTeamModel = false;
  const pool = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
    source: 'connected', selection: 'group', groupId: 'lead-pool',
  } } } as const;
  let savedPlainModel: string | null | undefined;
  const readMetadata = () => ({ ...metadata, ...(useTeamModel && savedPlainModel !== null ? {
    modelSelectionIntentV2: { v: 2, updatedAt: 1, ref: savedPlainModel !== undefined
      ? { source: 'native', agentTargetKey: teamModel.agentTargetKey, modelId: savedPlainModel }
      : { source: 'team_resource', teamId: teamModel.teamId, resourceId: teamModel.resourceId,
          expectedResourceRevision: teamModel.expectedResourceRevision, deliveryMode: teamModel.deliveryMode,
          agentTargetKey: teamModel.agentTargetKey, modelId: teamModel.modelId } },
  } : {}) });
  const readSharedMetadata = () => isBot ? { ...readMetadata(), bot: { kind: 'bot' } } : readMetadata();
  const readOwnerMetadata = () => isBot ? { ...readSharedMetadata(), work: { settings: {
    [HELPER_QUIET_REPORT_SETTING_ID]: { afterMinutes: 3 },
  } } } : readMetadata();
  const readAppliedChildSelection = (): ExecutionRunAppliedParentSelection => selectionAvailable
    ? { status: 'applied', backendTarget, connectedServices: useTeamModel ? pool : null,
      ...(useTeamModel ? { modelId: teamModel.modelId, teamCredentialModel: teamModel }
        : { modelId: inheritedCodexInput.modelSelection.ref.modelId, modelSelection: inheritedCodexInput.modelSelection.ref }) }
    : { status: 'unavailable' };
  const roles = createSessionRoleContext({ readMetadata: () => metadata,
    readOrganization: async () => ({ manager: null, origin: null }),
    readRoleSources: createRoleSourceReader({ accountId: 'qa-owner', readRawAccountSettings: async () => {
      if (!roleSourceAvailable) throw new Error('Settings storage unavailable');
      return {};
    } }),
    readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }), readAppliedChildSelection,
  });
  // Home Session/settings/catalog reads are external; native selection, role resolution
  // and CLI admission stay real through the production composition.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: {
      session: createSessionRecordFixture({ id: sessionId, metadata: JSON.stringify(readSharedMetadata()), encryptionMode: 'plain', botPausedAt }),
    } };
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (path === '/v1/account/encryption') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
    throw new Error(`Unexpected Home read: ${path}`);
  });
  const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId,
    mode: 'plain', ctx: null, serverId, serverHttpBaseUrl: 'https://spawn-owner.test',
    getCurrentSessionMetadata: () => backendAvailable ? readOwnerMetadata() : { machineId, path: metadata.path },
    getCurrentSessionBackendTarget: () => backendAvailable ? backendTarget : null,
    getCurrentSessionWorkDepth: () => 0, getCurrentTurnWorkDepth: id => id === 'cont6-turn-2' ? 0 : undefined,
    getSessionRoleContext: () => roles,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
  });
  // The native Session launch and optional plugin notification are system boundaries.
  const sessionSpawnNew = vi.fn<ActionExecutorDeps['sessionSpawnNew']>(async () => ({
    type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
  }));
  const executor = createActionExecutor({ sessionSpawnNew, resolveAgentStartContext: deps.resolveAgentStartContext,
    prepareSessionSpawnNewInput: deps.prepareSessionSpawnNewInput,
    ...(observed ? { observeActionExecution: async () => {} } : {}),
  } as unknown as ActionExecutorDeps);
  const bridge = createActionToolExecutorBridge({ surface: 'agent', defaultSessionMachineId: machineId,
    resolveCallerPermissionMode: () => 'default',
    resolveActiveTurnPermissionWitness: () => ({ turnId: 'cont6-turn-2',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      ...(isBot ? { actionRequestAttributionV1: {
        requestRef: 'bot-guest-turn', requester: guestRequester, persona: { serverId, sessionId }, origin: null,
      } } : {}),
    }),
    executor: { execute: (id, value, context) => executor.execute(id, value, { ...context,
      serverId, runtimeAccountId: 'qa-owner',
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    }) },
  });
  const invoke = (value: unknown) => bridge.executeActionByToolName('action_execute', {
    actionId: 'session.spawn_new', input: value,
  }, sessionId);
  const expected = { ok: true, result: { type: 'pending', outcome: 'accepted' } };
  botPausedAt = 1_800_000_000_000;
  const paused = await invoke(inheritedCodexInput);
  expect(paused, JSON.stringify(paused)).toMatchObject({ ok: false, errorCode: 'bot_paused' });
  expect(sessionSpawnNew).not.toHaveBeenCalled();
  botPausedAt = null;

  const inherited = await invoke(inheritedCodexInput);
  expect(inherited, JSON.stringify(inherited)).toMatchObject(expected);
  const child = sessionSpawnNew.mock.calls[0]?.[0];
  expect(child).toMatchObject({
    executionTarget: { serverId, machineId },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    manager: { sessionId },
  });
  expect(SessionSpawnNewInputV2Schema.safeParse({ ...inheritedCodexInput,
    executionTarget: child?.executionTarget, agentTarget: child?.agentTarget, manager: child?.manager,
  }).success).toBe(true);
  const explicit = { ...inheritedCodexInput, executionTarget: { serverId, machineId },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
  expect(await invoke(explicit)).toMatchObject(expected);
  sessionSpawnNew.mockClear();
  useTeamModel = true;
  const initialInput = { text: 'Write the helper report.' };
  const teamChild = await invoke({ creationKey: 'same-agent-team-child', directory: inheritedCodexInput.directory, initialInput });
  expect(teamChild, JSON.stringify(teamChild)).toMatchObject(expected);
  expect(sessionSpawnNew.mock.calls[0]?.[0]).toMatchObject({ initialInput, modelSelection: { v: 2, ref: {
    source: 'team_resource', teamId: teamModel.teamId, resourceId: teamModel.resourceId,
    expectedResourceRevision: teamModel.expectedResourceRevision, deliveryMode: teamModel.deliveryMode,
    agentTargetKey: teamModel.agentTargetKey, modelId: teamModel.modelId,
  } } });
  expect(sessionSpawnNew.mock.calls[0]?.[0]?.connectedServices).toBeUndefined();
  for (const [creationKey, modelId] of [
    ['same-agent-pool-child', teamModel.modelId],
    ['same-agent-default-pool-child', null],
  ] as const) {
    savedPlainModel = modelId;
    sessionSpawnNew.mockClear();
    const poolChild = await invoke({ creationKey, directory: inheritedCodexInput.directory, initialInput });
    expect(poolChild, JSON.stringify(poolChild)).toMatchObject(expected);
    expect(sessionSpawnNew.mock.calls[0]?.[0], creationKey).toMatchObject({ initialInput, connectedServices: pool, modelSelection: { ref: {
      agentTargetKey: teamModel.agentTargetKey, modelId: teamModel.modelId, providerConnectionId: null,
    } } });
  }
  useTeamModel = false;
  sessionSpawnNew.mockClear();

  const helper = { directory: inheritedCodexInput.directory, initialInput };
  const control = await invoke({ ...helper, creationKey: 'same-agent-default-quiet' });
  expect(control, JSON.stringify(control)).toMatchObject(expected);
  expect(sessionSpawnNew.mock.lastCall?.[0].context?.sessionCreationDefaults?.quietReport)
    .toMatchObject({ status: 'available', source: 'default', value: { afterMinutes: 10 } });

  isBot = true;
  const botHelper = await invoke({ ...helper, creationKey: 'same-agent-bot-quiet' });
  expect(botHelper, JSON.stringify(botHelper)).toMatchObject(expected);
  expect(sessionSpawnNew.mock.lastCall?.[0]).toMatchObject({
    executionTarget: { serverId, machineId },
    manager: { sessionId },
    context: {
      actionRequestAttributionV1: { requester: guestRequester },
      sessionCreationDefaults: { quietReport: { status: 'available', source: 'bot', value: { afterMinutes: 3 } } },
    },
  });
  isBot = false;
  sessionSpawnNew.mockClear();

  for (const malformed of [{ ...inheritedCodexInput, agentTarget: null },
    { ...inheritedCodexInput, agentTarget: backendTarget },
    { ...inheritedCodexInput, executionTarget: {} }, { ...inheritedCodexInput, unknown: true }]) {
    expect(await invoke(malformed)).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  }
  expect(sessionSpawnNew).not.toHaveBeenCalled();
  roleSourceAvailable = false;
  await expect(invoke(inheritedCodexInput)).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable',
    details: { code: 'target_unavailable', reason: 'role_source_incomplete' } });
  expect(sessionSpawnNew).not.toHaveBeenCalled();
  roleSourceAvailable = true;
  selectionAvailable = false;
  const missingAppliedEngine = await invoke(inheritedCodexInput);
  expect.soft(missingAppliedEngine).toMatchObject({ ok: false, errorCode: 'target_unavailable',
    details: { code: 'target_unavailable', reason: 'engine_unavailable' } });
  expect(sessionSpawnNew).not.toHaveBeenCalled();

  backendAvailable = false;
  await expect(invoke(inheritedCodexInput)).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable',
    details: { code: 'target_unavailable', reason: 'caller_agent_unavailable' } });
  expect(sessionSpawnNew).not.toHaveBeenCalled();
});

it('admits a J6 Account-default child without inheriting the unavailable parent route or exceeding the turn ceiling', async () => {
  const sessionId = 'c111111111111111111111111';
  const machineId = '230d042f-545c-4245-b269-b3ac209add77';
  const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
  const metadata = { machineId, path: '/tmp', flavor: 'claude' };
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'j6-owner' })).toString('base64url')}.signature`;
  const parentBindings = { v: 2, bindingsByServiceId: {
    'acme.github/github': { source: 'team_resource', deliveryMode: 'direct', resourceId: 'fixture-resource',
      disclosedMember: { service: { pluginId: 'acme.github', localId: 'github' }, accountId: 'fixture-account' } },
  } } as const;
  let appliedSelection: ExecutionRunAppliedParentSelection = {
    status: 'applied', backendTarget, modelId: 'applied-model', connectedServices: parentBindings,
  };
  const readAppliedChildSelection = vi.fn<ExecutionRunAppliedParentSelectionReader>(() => appliedSelection);
  const roles = createSessionRoleContext({
    readMetadata: () => metadata,
    readOrganization: async () => ({ manager: null, origin: null }),
    readRoleSources: createRoleSourceReader({}),
    readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }),
    readAppliedChildSelection,
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: {
      session: createSessionRecordFixture({ id: sessionId, metadata: JSON.stringify(metadata), encryptionMode: 'plain' }),
    } };
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (path === '/v1/account/encryption') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
    throw new Error(`Unexpected Home read: ${path}`);
  });
  const deps = createCliActionDeps({ token, credentials: { token, encryption: null }, sessionId,
    mode: 'plain', ctx: null, serverId: 'j6-home', serverHttpBaseUrl: 'https://spawn-owner.test',
    getCurrentSessionMetadata: () => metadata, getCurrentSessionBackendTarget: () => backendTarget,
    getCurrentSessionWorkDepth: () => 0, getCurrentTurnWorkDepth: () => 0, getSessionRoleContext: () => roles,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
  });
  const { resolveExecutionRunChildSelection } = await import('@/agent/runtime/bridges/executionRun/runtime/openInputs');
  const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async (_sessionId, input) => {
    const selection = resolveExecutionRunChildSelection({
      ...input, lifecycle: 'attached', parent: appliedSelection, backendTarget,
    });
    if (input.childSelection === 'agentDefault') expect(selection.connectedServices).toBeUndefined();
    return { runId: 'native-admission', callId: 'call', sidechainId: 'sidechain' };
  });
  const executionRunEnsureOrStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunEnsureOrStart']>>(
    async () => ({ ok: true, runId: 'native-admission', created: true }),
  );
  const executor = createActionExecutor({ executionRunStart, executionRunEnsureOrStart,
    resolveAgentStartContext: deps.resolveAgentStartContext,
    executionRunCheckProtocolV2: async () => ({ ok: true }),
    reviewEnginesList: async () => ({ items: [{ value: 'agent:happier.agent.claude/claude', label: 'Claude' }] }),
  } as ActionExecutorDeps);
  const bridge = createActionToolExecutorBridge({ surface: 'agent', defaultSessionMachineId: machineId,
    resolveCallerPermissionMode: () => 'yolo',
    resolveActiveTurnPermissionWitness: () => ({ turnId: 'j6-turn',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } }),
    executor: { execute: (id, value, context) => executor.execute(id, value, { ...context,
      serverId: 'j6-home', runtimeAccountId: 'j6-owner',
      actionCaller: { kind: 'session', sessionId, starterDepth: 1, turnDepth: 2 },
    }) },
  });
  const invoke = (selection: Record<string, unknown>,
    actionId: 'execution.run.start' | 'execution.run.ensure_or_start' = 'execution.run.start') => {
    const start = { intent: 'agent', backendTarget,
      instructions: 'Confirm the explicit child selection reaches the Agent.', permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', ...selection };
    return bridge.executeActionByToolName('action_execute', {
      actionId, input: actionId === 'execution.run.start' ? { sessionId, ...start } : { sessionId, start },
    }, sessionId);
  };
  const accepted = { ok: true, result: { runId: 'native-admission' } };
  const control = await invoke({ childSelection: 'agentDefault' });
  expect(control, JSON.stringify(control.ok ? null : { errorCode: control.errorCode, details: control.details })).toMatchObject(accepted);
  expect(readAppliedChildSelection).not.toHaveBeenCalled();

  const connectedServices = { v: 2, bindingsByServiceId: {
    'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'group', groupId: 'review-pool' },
  } } as const;
  const readySelection = appliedSelection;
  for (const actionId of ['execution.run.start', 'execution.run.ensure_or_start'] as const) {
    expect(await invoke({ connectedServices }, actionId), actionId).toMatchObject(accepted);
    const parentWait = Promise.withResolvers<'waiting for the parent'>();
    const parentReady = Promise.withResolvers<ExecutionRunAppliedParentSelection>();
    appliedSelection = { status: 'unavailable', reason: 'not_registered' };
    readAppliedChildSelection.mockImplementation(options => {
      if (!options?.waitForReady) return appliedSelection;
      parentWait.resolve('waiting for the parent');
      return parentReady.promise;
    });
    try {
      const admission = invoke({ connectedServices }, actionId);
      const first = await Promise.race([admission, parentWait.promise]);
      expect.soft(first, actionId).toMatchObject(accepted);
      parentReady.resolve(appliedSelection);
      expect.soft(await admission, actionId).toMatchObject(accepted);
      const routedStart = actionId === 'execution.run.start' ? executionRunStart.mock.lastCall?.[1]
        : executionRunEnsureOrStart.mock.lastCall?.[1].start;
      expect.soft(routedStart, actionId).toMatchObject({ connectedServices });
    } finally {
      parentReady.resolve(appliedSelection);
      appliedSelection = readySelection;
      readAppliedChildSelection.mockImplementation(() => appliedSelection);
      executionRunStart.mockClear();
      executionRunEnsureOrStart.mockClear();
    }
  }
  // A Role with no model of its own runs on the Session's model, so it takes the Session's level too.
  appliedSelection = { ...appliedSelection, reasoningEffort: { optionId: 'reasoning_effort', value: 'low' } };
  const effortOf = async (selection: Record<string, unknown>) => {
    executionRunStart.mockClear();
    const started = await invoke({ connectedServices: null, roleId: 'planner', intent: 'plan', ...selection });
    expect(started, JSON.stringify(started)).toMatchObject(accepted);
    const run = executionRunStart.mock.calls[0]![1];
    const { reasoningEffort } = resolveExecutionRunChildSelection({ ...run, lifecycle: 'attached', parent: appliedSelection, backendTarget });
    return { modelId: run.modelId, effort: run.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value ?? reasoningEffort?.value };
  };
  expect(await effortOf({})).toEqual({ modelId: 'applied-model', effort: 'low' });
  expect(await effortOf({ configOptions: { reasoning_effort: 'high' } })).toEqual({ modelId: 'applied-model', effort: 'high' });
  expect(await effortOf({ modelId: 'other-model' })).toEqual({ modelId: 'other-model', effort: undefined });
  executionRunStart.mockClear();
  // Exact projection emitted by the current daemon for a direct Team route.
  appliedSelection = { status: 'unavailable' };
  const explicit = await invoke({ childSelection: 'agentDefault' });
  expect(explicit, JSON.stringify(explicit.ok ? null : { errorCode: explicit.errorCode, details: explicit.details })).toMatchObject(accepted);
  expect(executionRunStart.mock.calls[0]?.[1]).toMatchObject({
    childSelection: 'agentDefault', permissionMode: 'read_only',
  });
  expect(executionRunStart.mock.calls[0]?.[2]).toMatchObject({ workDepth: 3,
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
  });
  executionRunStart.mockClear();
  expect(await invoke({ childSelection: 'agentDefault', permissionMode: 'yolo' })).toMatchObject({
    ok: false, errorCode: 'permission_exceeds_ceiling',
  });
  for (const selection of [{}, { connectedServices: null }, { childSelection: 'agentDefault', roleId: 'second_opinion' }]) {
    expect(await invoke(selection)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { executionRunStart: { runCreation: 'noRunCreated',
        refusal: { code: 'engine_unavailable', phase: 'agent_start_context' } } } });
  }
  expect(executionRunStart).not.toHaveBeenCalled();

  appliedSelection = { status: 'unavailable', reason: 'direct_custody' };
  const choiceRequired = { ok: false, errorCode: 'execution_run_child_choice_required',
    details: { executionRunStart: { runCreation: 'noRunCreated' }, childChoice: { parentRouteCompatibility: 'incompatible' } } };
  expect(await invoke({})).toMatchObject(choiceRequired);
  // Choosing a model alone still asks to inherit the credential route.
  expect(await invoke({ modelId: 'applied-model' })).toMatchObject(choiceRequired);
  const runParentUnavailable = { ok: false, errorCode: 'target_unavailable',
    details: { executionRunStart: { runCreation: 'noRunCreated',
      refusal: { code: 'caller_agent_unavailable', phase: 'agent_start_context' } } } };
  expect(await invoke({ connectedServices: null })).toMatchObject(runParentUnavailable);
  const invokeSibling = (actionId: string, input: unknown) => bridge.executeActionByToolName('action_execute', {
    actionId, input,
  }, sessionId);
  const engineId = 'agent:happier.agent.claude/claude';
  const delegated = await invokeSibling('subagents.delegate.start', {
    sessionId, backendTargetKeys: [engineId, 'agent:happier.agent.codex/codex'],
    instructions: 'Delegate to these Agents.', permissionMode: 'read_only',
  });
  expect(delegated, JSON.stringify(delegated)).toMatchObject({ ok: true, result: { results: [choiceRequired, choiceRequired] } });
  const reviewed = await invokeSibling('review.start', { sessionId, scope: 'repository', instructions: 'Review the repository.',
    reviewRound: { reviewId: 'custody-review', roundOrdinal: 1 },
    reviewers: [{ kind: 'engine', engineId, modelId: 'applied-model' }],
  });
  expect(reviewed, JSON.stringify(reviewed)).toMatchObject({ ok: true, result: { results: [choiceRequired] } });
  // A Role and a new Session name the same cause as a plain Run, not a missing Agent.
  for (const refused of [await invokeSibling('session.spawn_new', inheritedCodexInput), await invoke({ roleId: 'second_opinion' })]) {
    expect(refused).toMatchObject({ ok: false, errorCode: 'execution_run_child_choice_required',
      error: expect.stringContaining("Team credential that can't be passed on") });
  }
  for (const reason of ['not_registered', 'validation_failed'] as const) {
    appliedSelection = { status: 'unavailable', reason };
    expect(await invoke({})).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { executionRunStart: { runCreation: 'noRunCreated',
        refusal: { code: 'engine_unavailable', phase: 'agent_start_context' } } } });
  }
  expect(executionRunStart).not.toHaveBeenCalled();
  appliedSelection = { status: 'unavailable', reason: 'direct_custody' };
  expect(await invoke({ childSelection: 'agentDefault' })).toMatchObject(accepted);
});

// Exact author input from QA-R27's completed action_execute tool, with no
// credential material. Host authority is supplied separately below.
const input = SessionSpawnNewInputV2Schema.parse({
  creationKey: 'reading-note-child-46793491-3e20-4ef6-b1d4-7b8f58c6d878',
  executionTarget: { serverId: 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN', machineId: '8dab5e53-7434-44cb-8094-f01d45482713' },
  directory: { kind: 'path', path: '/home/happier' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
  modelSelection: { v: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'claude-haiku-4-5' }, updatedAt: 1792181902614 },
  connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'beee2181-b6ad-463c-8c96-5922f24555cd' } } },
  memoryEnabled: false, permissionMode: 'read-only', manager: { sessionId: 'cmvbeu0ig0040m203zcysq5v8' },
  initialInput: { text: 'Reply exactly: The reading note is ready. No tools, files, shell or external services.' },
});

it.each(['missing-capability', 'malformed-preparation', 'target-refused'] as const)('distinguishes %s for the actual Agent child input through the real tool and Action owners', async scenario => {
  const { serverId, machineId } = input.executionTarget;
  const parentId = input.manager!.sessionId;
  const serverUrl = 'https://df99-home.test';
  const previousServerId = configuration.activeServerId;
  Object.assign(configuration, { activeServerId: serverId });
  onTestFinished(() => Object.assign(configuration, { activeServerId: previousServerId }));
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'df99-account' })).toString('base64url')}.signature`, encryption: null };
  const parentMetadata = buildCommittedLaunchMetadata({ options: { machineId }, directory: '/home/happier' });
  const settings = accountSettingsParse({ memoryUpkeepInNewBots: false, actionsSettingsV1: setActionApprovalOverride({
    settings: { v: 1, actions: {} }, actionId: 'session.spawn_new', surface: 'agent', approvalRequired: false,
  }) });
  const startContext = resolveCliAgentStartContextV1({ sessionId: parentId, machineId, directory: '/home/happier',
    backendTarget: input.agentTarget, metadata: {}, starterDepth: 0, turnDepth: 0, callerPermissionMode: 'read-only', settings, roles: {} });
  if (!startContext || 'ok' in startContext || startContext.caller.kind !== 'session') throw new Error('Missing real Session Agent-start context');
  const requests: string[] = [];
  // Home HTTP and the remote Machine socket are system boundaries. The success vector
  // is DF96's real Linux target preparation, validated by its strict consumer;
  // it must not inspect the test controller's filesystem for a remote path.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(path);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: {
      id: machineId, managedMachineRef: null, active: true, activeAt: Date.now(),
      revokedAt: null, replacedByMachineId: null,
      metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      operationProtocolCapabilities: {}, operationProtocolCapabilitiesRevision: 1,
    } } };
    throw new Error(`Unexpected HTTP boundary ${path}`);
  });
  const prepare = async (event: string, packet: unknown) => {
    expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
    // It can wait for a person's administrator password, so no transport deadline ends it.
    expect(packet).toMatchObject({ method: `${machineId}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`, timeoutMs: null });
    if (scenario === 'target-refused') return { ok: false, error: 'root_target_mismatch', errorCode: 'machine_target_not_current' };
    return { ok: true, result: scenario === 'malformed-preparation' ? undefined
      : SessionCreationTargetPreparationResultV1Schema.parse({ ok: true, directory: '/home/happier',
        directoryKind: 'path', directoryCreationRequired: false, checkout: null }) };
  };
  network.io.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: prepare,
    emit: (event, [packet, callback]) => {
      if (typeof callback === 'function') void prepare(event, packet).then(value => callback(value));
    } }));
  const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: parentId,
    mode: 'plain', ctx: null, rawSession: {}, serverId, serverHttpBaseUrl: serverUrl,
    getCurrentSessionMetadata: () => parentMetadata,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
  });
  const executor = createActionExecutor(deps);
  const hostContext = { serverId, runtimeAccountId: 'df99-account', agentStartContext: startContext,
    actionCaller: startContext.caller } satisfies ActionExecutorContext;
  const bridge = createActionToolExecutorBridge({ surface: 'agent', defaultSessionMachineId: machineId,
    actionsSettings: settings.actionsSettingsV1,
    resolveCallerPermissionMode: () => 'read-only',
    resolveActiveTurnPermissionWitness: () => ({ turnId: 'df99-turn',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } }),
    executor: { execute: (id, value, context) => executor.execute(id, value, { ...context, ...hostContext }) },
  });
  const result = await runWithServerHttpBaseUrl(serverUrl, () => bridge.executeActionByToolName('action_execute', {
    actionId: 'session.spawn_new', input,
  }, parentId));
  const expected = scenario === 'missing-capability' ? {
    type: 'error', code: 'update_required', retryable: false,
    details: { kind: 'update_required', operation: 'session.spawn_new', component: 'daemon', reason: 'session_roles_snapshot_update_required' },
  } : scenario === 'target-refused' ? {
    type: 'error', code: 'spawn_failed', retryable: true,
    launchError: { kind: 'launch_error', code: 'machine_target_not_current' },
    failureCause: { phase: 'session.target_preparation', errorCode: 'machine_target_not_current' },
  } : {
    type: 'error', code: 'incompatible_target', retryable: false,
    incompatibleTarget: { reason: 'target_preparation_invalid_result' },
  };
  expect(result, JSON.stringify({ result, requests })).toMatchObject({ ok: false, errorCode: expected.code, details: expected });
  if (result.ok) throw new Error('Missing strict spawn failure');
  expect(SessionSpawnNewResultV1Schema.parse(result.details)).toEqual(result.details);
  if (scenario === 'missing-capability') expect(requests).toContain(`/v1/machines/${machineId}`);
});
