import { expect, it, vi } from 'vitest';
import { EXECUTION_RUN_START_ACTION_ID_V1, SESSION_WORK_STATE_GET_ACTION_ID_V1 } from '../actions/actionIds.js';
import { ExecutionRunStartInputSchema } from '../actions/specs/executionRuns.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2Schema } from '../connect/connectedServiceBindings.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { materializeWorkflowAcceptedSnapshotV1 } from './materializeWorkflowAcceptedSnapshotV1.js';
import { readArmedWorkflowSignInNeedsV1, readWorkflowRunLaunchSelectionsV1, readWorkflowRunSignInNeedsV1, readWorkflowStartContentProbesV1 } from './workflowRunLaunchProfilesV1.js';
import { describeWorkflowStepSignInRefusalV1, readWorkflowStepRefusedNameV1, listBackgroundRunOwnAgentTargetsV1, listWorkflowRunLentAccountsV1, readWorkflowLentBrokeredModelsV1, readGuestWorkflowDirectModelsV1, readWorkflowStepTeamModelV1, readBackgroundRunAccountsV1, readBackgroundRunSignInNeedsV1, readWorkflowRunPoolAccountsV1, readWorkflowStepAccountsV1, replaceWorkflowRunPoolsV1, readBackgroundRunSignInRefusalV1, selectWorkflowStepSignInGrantsV1, WorkflowRunSignInsV1Schema } from './workflowRunSignInsV1.js';

import { WorkflowApprovedOperationV1Schema } from '../actions/approvedOperationV1.js';
import { BrokeredWorkflowTeamModelSelectionV1Schema } from '../sessions/creation/enrolledWorkflowRunStepV1.js';
import { buildSessionWorkSuggestionTargetV1 } from './builtins/sessionWorkSuggestion.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';

it('lends only the source account bound to the approved schedule, including approval without a preview', () => {
  const actionId = 'happier.sentry/actions/sentry/scan-issues';
  const { valid, normalizedDefinition: inlineDefinition } =
    validateWorkflowDefinition(buildSessionWorkSuggestionTargetV1({
      sessions: [{ sessionId: 'session', itemId: 'task' }],
      sources: [{ actionId, sourceRead: { instance: { instance: { sourceInstanceId: 'guest-scope' } } } }],
    }).definition);
  if (!valid || !inlineDefinition) throw new Error('Expected the saved weekly Workflow definition');
  const service = { pluginId: 'happier.sentry', localId: 'sentry-account' };
  const sibling = { service, accountId: 'another-selection' };
  const guest = { service, accountId: 'guest-selection' };
  const approved = (account: typeof guest) => WorkflowApprovedOperationV1Schema.parse({
    parent: { actionId: 'workflow.trigger.add', input: {} },
    approvedBy: { accountId: 'guest' },
    steps: [
      { actionId: SESSION_WORK_STATE_GET_ACTION_ID_V1, input: { sessionId: 'session' } },
      { actionId, input: { v: 1, instance: { binding: { purpose: 'sentry-account-use', account } }, page: {} } },
    ],
  });
  const definition = { inlineDefinition, actionApprovals: [
    { triggerId: 'other-schedule', operation: approved(sibling) },
    { triggerId: 'weekly', operation: approved(guest) },
  ] };
  const needs = readArmedWorkflowSignInNeedsV1({ definition, triggerId: 'weekly' });
  expect(listWorkflowRunLentAccountsV1(needs.connectedServices, undefined, needs.fixedReadAccounts)).toEqual([guest]);
});

const agent = (localId: string) => ({ kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId } });
const bindings = (binding: Record<string, unknown>) => ({ v: 2, bindingsByServiceId: { 'happier.agent.claude/anthropic': binding } });
const work = { connected: { source: 'connected', selection: 'profile', profileId: 'work' }, pool: { source: 'connected', selection: 'group', groupId: 'pool' } };

it('carries a lent brokered Team model without pinning a resource revision', () => {
  const selection = {
    kind: 'team_credential_provider_model' as const,
    agentTargetKey: 'agent-key', teamId: 'team', resourceId: 'shared-models',
    expectedResourceRevision: 7, modelId: 'model-a', deliveryMode: 'brokered' as const,
  };
  const result = readWorkflowLentBrokeredModelsV1([{ teamCredentialModel: selection }]);
  expect(result).toEqual([{
    kind: selection.kind, agentTargetKey: selection.agentTargetKey, teamId: selection.teamId,
    resourceId: selection.resourceId, modelId: selection.modelId, deliveryMode: selection.deliveryMode,
  }]);
  expect(BrokeredWorkflowTeamModelSelectionV1Schema.safeParse(result[0]).success).toBe(true);
  expect(BrokeredWorkflowTeamModelSelectionV1Schema.safeParse({ ...result[0], expectedResourceRevision: 7 }).success).toBe(false);
});

it('lists the Direct Team models a guest opens for a Workflow once each, and refuses what no Session there takes', () => {
  const agentTarget = agent('claude');
  const ref = { source: 'team_resource' as const, agentTargetKey: buildBackendTargetKeyV2(agentTarget), teamId: 'team',
    resourceId: 'shared-models', expectedResourceRevision: 7, modelId: 'model-a' };
  const choice = (deliveryMode: 'brokered' | 'direct' | 'vendor-native', changed: Partial<typeof ref> | { teamId: null } = {}) =>
    ({ agentTarget, useAgentDefault: false, modelRef: { ...ref, ...changed, deliveryMode } });
  expect(readGuestWorkflowDirectModelsV1([{ agentTarget, useAgentDefault: true }, choice('brokered')])).toEqual([]);
  const { source: _source, ...selection } = ref;
  const direct = { kind: 'team_credential_provider_model', ...selection, deliveryMode: 'direct' };
  expect(readGuestWorkflowDirectModelsV1([choice('brokered'), choice('direct'), choice('direct'), choice('direct', { modelId: 'model-b' })]))
    .toEqual([direct, { ...direct, modelId: 'model-b' }]);
  // A Session on that computer takes no native sign-in, and a personal loan isn't carried into a Workflow.
  for (const refused of [choice('vendor-native'), choice('direct', { teamId: null })]) {
    expect(() => readGuestWorkflowDirectModelsV1([choice('direct'), refused])).toThrow(expect.objectContaining({
      ok: false, errorCode: 'team_credential_provider_binding_unavailable',
      error: 'The Team model “model-a” is unavailable for this step.', effectAttempted: false,
    }));
  }
});

it('gives a step only the opened Team model it names', () => {
  const selection = { kind: 'team_credential_provider_model' as const, agentTargetKey: 'agent:happier.agent.claude/claude', teamId: 'team',
    resourceId: 'shared-models', expectedResourceRevision: 7, modelId: 'model-a', deliveryMode: 'direct' as const };
  const payload = { v: 1 as const, domain: 'happier.team-credential-direct-material' as const, homeServerIdentityId: 'home', teamId: 'team',
    resourceId: 'shared-models', resourceRevision: 7, recipientAccountId: 'guest', sourceVersion: 'source',
    sourceMember: { kind: 'provider_credential_slot' as const, connectionId: 'connection', credentialSlotId: 'apiKey' },
    material: { kind: 'provider_api_key' as const, value: 'fixture-key', runtimeBinding: {
      provider: { identity: { pluginId: 'acme.models', localId: 'models' }, definitionRevision: 1 },
      endpoints: [{ endpointTemplateId: 'responses', normalizedUrl: 'https://provider.test/v1', protocol: 'openai-responses' as const, publicHeaders: {},
        credentialTransport: { id: 'bearer', protocols: ['openai-responses' as const], uses: ['runtime' as const],
          destination: { kind: 'httpHeader' as const, name: 'authorization', format: 'bearer' as const } } }] } } };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [], teamModels: [{ selection, payload }] });
  expect(readWorkflowStepTeamModelV1(selection, signIns)).toEqual({ model: selection, payload });
  expect(readWorkflowStepTeamModelV1({ ...selection, modelId: 'model-b' }, signIns)).toBeUndefined();
  expect(readWorkflowStepTeamModelV1({ ...selection, expectedResourceRevision: 8 }, signIns)).toBeUndefined();
  expect(readWorkflowStepTeamModelV1(selection, undefined)).toBeUndefined();
  const { expectedResourceRevision: _revision, ...reference } = selection;
  expect(readWorkflowStepTeamModelV1({ ...selection, deliveryMode: 'brokered' }, undefined)).toEqual({ model: { ...reference, deliveryMode: 'brokered' } });
});

it('recovers the Team model admitted for a pool without keeping a credential in the snapshot', () => {
  const agentTarget = agent('claude');
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const selection = { kind: 'team_credential_provider_model', agentTargetKey, teamId: 'team',
    resourceId: 'shared-models', expectedResourceRevision: 7, modelId: 'model-a', deliveryMode: 'brokered' };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [], pools: [{
    service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, groupId: 'pool', poolName: 'Research',
    models: [{ agentTargetKey, selection }],
  }] });
  expect(signIns.pools).toEqual([expect.objectContaining({ poolName: 'Research', models: [{ agentTargetKey, selection }] })]);
  expect(signIns.accounts).toEqual([]);
});

it('projects the exact brokered Team model resolved for a pool into the lent carrier', () => {
  const selection = { kind: 'team_credential_provider_model' as const, agentTargetKey: 'agent-key', teamId: 'team',
    resourceId: 'shared-models', expectedResourceRevision: 7, modelId: 'model-a', deliveryMode: 'brokered' as const };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [], pools: [{
    service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, groupId: 'pool', poolName: 'Research',
    models: [{ agentTargetKey: 'agent-key', selection }],
  }] });
  expect(readWorkflowLentBrokeredModelsV1([], signIns.pools)).toEqual([{
    kind: selection.kind, agentTargetKey: selection.agentTargetKey, teamId: selection.teamId,
    resourceId: selection.resourceId, modelId: selection.modelId, deliveryMode: selection.deliveryMode,
  }]);
});

it('requests the personal Provider without asking for the Agent default', () => {
  const backendTarget = agent('claude');
  const modelSelection = { agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: 'pc_personal', modelId: 'model-a' };
  const input = { backendTarget, modelSelection };
  expect(readBackgroundRunSignInNeedsV1(input)).toMatchObject({
    agentTargets: new Map(), connectedServices: [], providerConnectionIds: new Set(['pc_personal']),
  });
  expect(readBackgroundRunSignInRefusalV1(input, undefined)).toBeNull();
});

it('requests a personal Provider alongside the named account and Pool, preserving an account refusal', () => {
  const backendTarget = agent('claude');
  const modelSelection = { agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: 'pc_personal', modelId: 'model-a' };
  const connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
    'happier.agent.claude/anthropic': work.connected, 'happier.agent.codex/openai-codex': work.pool,
  } });
  const input = { backendTarget, modelSelection, connectedServices };
  expect(readBackgroundRunSignInNeedsV1(input)).toMatchObject({
    agentTargets: new Map(), connectedServices: [connectedServices], providerConnectionIds: new Set(['pc_personal']),
  });
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [{
    account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: work.connected.profileId },
    content: { refusal: 'connected_service_credential_reconnect_required', label: 'Work account' },
  }] });
  expect(readBackgroundRunSignInRefusalV1(input, signIns)).toMatchObject({ ok: false, code: 'connected_service_credential_reconnect_required', label: 'Work account' });
});

it('requests the requester’s named Agent default alongside an explicitly chosen account', () => {
  const backendTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.pi', localId: 'pi' } };
  const agentTargetKey = buildBackendTargetKeyV2(backendTarget);
  const start = ExecutionRunStartInputSchema.parse({
    sessionId: null, cwd: '/repo', backendTarget, intent: 'delegate', instructions: 'Investigate.',
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    connectedServices: ['openai-codex:profile:explicit-pin', 'claude-subscription'],
  });
  const claudeSubscription = 'happier.agent.claude/claude-subscription';
  expect(start.connectedServicesDefaultServiceIds).toEqual([claudeSubscription]);
  expect(readBackgroundRunSignInNeedsV1(start)).toMatchObject({
    agentTargets: new Map([[agentTargetKey, backendTarget]]), connectedServices: [start.connectedServices],
    defaultServiceIdsByAgentTargetKey: new Map([[agentTargetKey, new Set([claudeSubscription])]]),
  });
  expect(readBackgroundRunSignInNeedsV1({ ...start, connectedServicesDefaultServiceIds: undefined }).agentTargets.size).toBe(0);
});

it('launches with the requester’s named defaults and preserves explicit account choices', () => {
  const backendTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.pi', localId: 'pi' } };
  const agentTargetKey = buildBackendTargetKeyV2(backendTarget);
  const start = ExecutionRunStartInputSchema.parse({
    sessionId: null, cwd: '/repo', backendTarget, intent: 'delegate', instructions: 'Investigate.',
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    connectedServices: ['openai-codex:profile:explicit-pin', 'claude-subscription'],
  });
  const codex = 'happier.agent.codex/openai-codex';
  const claudeSubscription = 'happier.agent.claude/claude-subscription';
  const requesterDefault = { ...work.connected, profileId: 'requester-claude' };
  const lent = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: { [agentTargetKey]: {
    v: 2, bindingsByServiceId: {
      [codex]: { ...work.connected, profileId: 'requester-codex' },
      [claudeSubscription]: requesterDefault,
      'happier.agent.claude/anthropic': { ...work.connected, profileId: 'unasked-claude' },
    },
  } }, accounts: [] });
  expect(readBackgroundRunAccountsV1({ ...start, agentTargetKey }, lent)).toEqual({
    v: 2, bindingsByServiceId: {
      [codex]: { ...work.connected, profileId: 'explicit-pin' },
      [claudeSubscription]: requesterDefault,
    },
  });
});

it('preserves account lending for Runs inside Sessions and Runs on Team Providers', () => {
  const backendTarget = agent('claude');
  const agentTargetKey = buildBackendTargetKeyV2(backendTarget);
  const model = { agentTargetKey, modelId: 'model-a' };
  const base = { backendTarget, connectedServices: bindings(work.connected) };
  for (const { input, providerConnectionIds } of [
    { input: { ...base, sessionId: 'session', modelSelection: { ...model, providerConnectionId: 'pc_personal' } }, providerConnectionIds: ['pc_personal'] },
    { input: { ...base, teamCredentialModel: { ...model, kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'provider', expectedResourceRevision: 1, deliveryMode: 'brokered' } }, providerConnectionIds: [] },
  ]) {
    expect(readBackgroundRunSignInNeedsV1(input)).toMatchObject({
      agentTargets: new Map(), connectedServices: [base.connectedServices], providerConnectionIds: new Set(providerConnectionIds),
    });
    expect(readBackgroundRunSignInRefusalV1(input, undefined)).toMatchObject({ ok: false, code: 'connected_account_not_lendable' });
  }
});

it.each(['implicit', 'step', 'defaults'] as const)('collects loop continuation sign-ins with a %s Session target', targetSource => {
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'mine' };
  const modelSelection = { v: 1, updatedAt: 1, ref: {
    agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: 'model-a', providerConnectionId: 'pc_personal',
  } };
  const connectedServices = bindings(work.connected);
  const executionTarget = { kind: 'session' };
  const defaults = targetSource === 'defaults' ? { executionTarget } : {};
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults, blocks: [{
    kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [{
      kind: 'step', id: 'continue-work', document: { text: 'Continue the work' }, execution: {
        conversation: { kind: 'from_step', producer: { blockId: 'work', scope: { kind: 'previous_iteration', loopBlockId: 'rounds' } } },
        agentTarget, modelSelection, connectedServices,
        ...(targetSource === 'step' ? { executionTarget } : {}),
      },
    }, { kind: 'step', id: 'work', document: { text: 'Do the work' } }],
  }] });
  expect(readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition } }, savedSources: [] })).toMatchObject({
    restrictedOwnAgentStarts: [{ definitionId: 'mine' }],
    startAgentTargets: new Map([[buildBackendTargetKeyV2(agentTarget), agentTarget]]),
    stepAgentDefinitionIds: new Set(['mine']),
    connectedServices: [connectedServices],
    providerConnectionIds: new Set(['pc_personal']),
  });
});

it.each([
  { name: 'Provider only', provider: true, fallback: false },
  { name: 'named accounts', accounts: true, fallback: false },
  { name: 'neither', fallback: true },
  { name: 'mixed steps with the same Agent', provider: true, anotherStep: true, fallback: true },
  { name: 'own Agent with a Provider', provider: true, ownAgent: true, fallback: false },
  { name: 'Preset model for a different Agent', presetModel: 'different', fallback: true },
  { name: 'Preset account for an undeclared purpose', presetAccount: true, fallback: true },
  { name: 'Preset model for the same Agent', presetModel: 'same', fallback: false },
])('collects the default account its Workflow starts need ($name)', async ({ provider, accounts, anotherStep, ownAgent, presetModel, presetAccount, fallback }) => {
  const agentTarget = ownAgent
    ? { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'mine' }
    : agent('claude');
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const modelSelection = { v: 1, updatedAt: 1, ref: { agentTargetKey, modelId: 'model-a', providerConnectionId: 'pc_personal' } };
  const codex = { pluginId: 'happier.agent.codex', localId: 'codex' };
  const preset = presetModel || presetAccount ? LaunchProfileV2Schema.parse({
    v: SESSION_PRESET_BODY_VERSION, id: 'guest-preset', name: 'Guest Preset', createdAt: 1, updatedAt: 1,
    preferredModelSelection: presetModel ? { ...modelSelection, ref: { ...modelSelection.ref,
      agentTargetKey: presetModel === 'same' ? agentTargetKey : buildBackendTargetKeyV2({ kind: 'agent', identity: codex }),
    } } : undefined,
    connectedAccounts: presetAccount ? [{
      purpose: { consumer: codex, purpose: 'workspace-access-token' },
      choice: { account: 'personal', target: { kind: 'account', account: {
        service: { pluginId: codex.pluginId, localId: 'openai-codex-access-token' }, accountId: 'codex-work',
      } } },
    }] : undefined,
  }) : undefined;
  const launchProfiles = preset ? [preset] : [];
  const named = bindings(work.connected);
  const step = (id: string, execution: Record<string, unknown>) => ({ kind: 'step', id, document: { text: 'Go' }, execution });
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
    step('work', { agentTarget, ...(preset ? { profileId: preset.id } : {}), ...(provider ? { modelSelection } : {}), ...(accounts ? { connectedServices: named } : {}) }),
    ...(anotherStep ? [step('keep', { agentTarget })] : []),
  ] });
  const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
    effects: { resolveTargetAvailability: async () => true, readLaunchProfile: async () => preset ?? null,
      readSetupConnectedServiceFacts: async () => ({ purposes: [{
        purpose: { consumer: agentTarget.identity, purpose: 'model_upstream_api_key' },
        service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, target: null, teamResource: null,
      }] }),
    },
    context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
  for (const needs of [
    readWorkflowRunSignInNeedsV1({ acceptedStarts: accepted.agentStartLeaves }),
    readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition } }, savedSources: [], launchProfiles }),
    readArmedWorkflowSignInNeedsV1({ definition: { inlineDefinition: definition }, launchProfiles }),
  ]) {
    expect([...needs.agentTargets.keys()]).toEqual(fallback ? [agentTargetKey] : []);
    expect([...needs.startAgentTargets.values()]).toEqual([agentTarget]);
    if (!preset) {
      expect(needs.providerConnectionIds).toEqual(new Set(provider ? ['pc_personal'] : []));
      expect(needs.connectedServices).toEqual(accounts ? [named] : []);
    }
  }
});

it.each([
  { name: 'explicit', launchProfileId: 'run-preset', expected: ['run-preset'] },
  { name: 'inherited', launchProfileId: undefined, expected: ['workflow-preset'] },
  { name: 'attached inherited', sessionId: 'open-session', launchProfileId: undefined, expected: ['workflow-preset'] },
  { name: 'attached and therefore unused', sessionId: 'open-session', launchProfileId: 'run-preset', expected: [] },
])('collects the $name detached Run Preset for a guest launch', ({ sessionId = null, launchProfileId, expected }) => {
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { profileId: 'workflow-preset' }, blocks: [{
    kind: 'action', id: 'check', actionId: EXECUTION_RUN_START_ACTION_ID_V1, input: {
      sessionId: { kind: 'literal', value: sessionId },
      backendTarget: { kind: 'literal', value: agent('claude') },
      ...(launchProfileId ? { launchProfileId: { kind: 'literal', value: launchProfileId } } : {}),
    },
  }] });
  const selections = readWorkflowRunLaunchSelectionsV1({ request: { source: { kind: 'inline', definition } }, savedSources: [] });
  expect(selections.map(selection => selection.profileId)).toEqual(expected);
});

const modelChoices = ['none', 'Provider', 'native', 'null'] as const;
const presetChoices = ['none', 'null', 'Provider', 'other Agent', 'native'] as const;
const signInCases = [];
for (const model of modelChoices) {
  for (const role of ['none', 'Provider', 'native'] as const) {
    // The Workflow schema lets a step choose either a Role or a model.
    if (role !== 'none' && model !== 'none') continue;
    for (const accounts of ['named', 'null', 'absent'] as const) {
      signInCases.push({ model, role, accounts, preset: 'unattached' as const, presetAccount: false });
      for (const preset of presetChoices) {
        for (const presetAccount of [false, true]) signInCases.push({ model, role, accounts, preset, presetAccount });
      }
    }
  }
}

it.each(signInCases)(
  'covers the admitted default for model=$model role=$role accounts=$accounts preset=$preset presetAccount=$presetAccount',
  async ({ model, role, accounts, preset, presetAccount }) => {
    const agentTarget = agent('claude');
    const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
    const codexKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } });
    const selection = (agentTargetKey: string, providerConnectionId: string | null) => ({
      v: 1, updatedAt: 1, ref: { agentTargetKey, modelId: 'matrix-model', providerConnectionId },
    });
    const models = {
      none: undefined, null: null, Provider: selection(agentTargetKey, 'pc_model'),
      native: selection(agentTargetKey, null), 'other Agent': selection(codexKey, 'pc_other'),
    };
    const purpose = { consumer: agentTarget.identity, purpose: 'model_upstream_api_key' };
    const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
    const profile = preset === 'unattached' ? undefined : LaunchProfileV2Schema.parse({
      v: SESSION_PRESET_BODY_VERSION, id: 'matrix-preset', name: 'Matrix Preset', createdAt: 1, updatedAt: 1,
      preferredAgentTargetKey: preset === 'other Agent' ? undefined : agentTargetKey, preferredModelSelection: models[preset],
      connectedAccounts: presetAccount ? [{ purpose, choice: {
        account: 'personal', target: { kind: 'account', account: { service, accountId: 'preset-sign-in' } },
      } }] : undefined,
    });
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1, defaults: {},
      roles: role === 'none' ? [] : [{
        roleId: 'matrix-role', name: 'Matrix Role', instructions: [], runsAs: { kind: 'session' },
        engine: { agentTargetKey, modelId: 'role-model', providerConnectionId: role === 'Provider' ? 'pc_role' : undefined },
      }],
      blocks: [{ kind: 'step', id: 'work', document: { text: 'Go' }, execution: {
        ...(role === 'none' ? { agentTarget, modelSelection: models[model] } : { roleId: 'matrix-role' }),
        profileId: profile?.id,
        connectedServices: accounts === 'named' ? bindings(work.connected) : accounts === 'null' ? null : undefined,
      } }],
    });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
      definition, admission: { kind: 'user' },
      effects: {
        readLaunchProfile: async () => profile ?? null, resolveTargetAvailability: async () => true,
        readSetupConnectedServiceFacts: async () => ({ purposes: [{ purpose, service, target: null, teamResource: null }] }),
      },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const start = accepted.snapshot.materializedLeaves[0]?.selection;
    if (!start?.agentTarget) throw new Error('Expected the receiver to admit a step with an Agent');
    const admittedAgentKey = buildBackendTargetKeyV2(start.agentTarget);
    const defaultBinding = ConnectedServiceBindingsV2Schema.parse(bindings({ ...work.connected, profileId: 'agent-default' }));
    const receiverUsesDefault = readWorkflowStepAccountsV1(start, { defaultsByAgentTargetKey: { [admittedAgentKey]: defaultBinding } }) === defaultBinding;
    const { agentTargets } = readWorkflowRunSignInNeedsV1({
      request: { source: { kind: 'inline', definition } }, savedSources: [], launchProfiles: profile ? [profile] : [],
    });
    if (!profile) expect([...agentTargets.keys()]).toEqual(receiverUsesDefault ? [admittedAgentKey] : []);
    else if (receiverUsesDefault) expect(agentTargets.has(admittedAgentKey)).toBe(true);
  },
);

it.each(['model', 'binding'] as const)('uses the authored Team %s instead of the saved Agent default', source => {
  const agentTarget = agent('claude');
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const team = { teamId: 'team', resourceId: 'shared', expectedResourceRevision: 1, deliveryMode: 'brokered' as const };
  const selection = source === 'model'
    ? { modelSelection: { v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const, ...team, agentTargetKey, modelId: 'team-model' } } }
    : { teamCredentialBindings: [{ v: 1 as const, slot: { kind: 'provider_model' as const }, ...team,
      providerModelSelection: { agentTargetKey, modelId: 'team-model' } }] };
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
    blocks: [{ kind: 'step', id: 'work', document: { text: 'Go' }, execution: { agentTarget, ...selection } }] });
  const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition } }, savedSources: [] });
  expect(needs.agentTargets.has(agentTargetKey)).toBe(false);
  expect(readWorkflowStepAccountsV1({ agentTarget, ...selection }, {
    defaultsByAgentTargetKey: { [agentTargetKey]: ConnectedServiceBindingsV2Schema.parse(bindings(work.pool)) },
  })).toBeUndefined();
});

it('names only the Agents and accounts chosen by actual starts', () => {
  const step = (id: string, execution: Record<string, unknown>) => ({ kind: 'step', id, document: { text: 'Go' }, execution });
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: { agentTarget: agent('claude') },
    blocks: [step('one', { roleId: 'my-planner', connectedServices: bindings(work.connected) }), step('two', { connectedServices: bindings(work.pool) })] });
  // A Role names its Agent by key only.
  const role = (roleId: string, agentTargetKey: string) => ({ roleId, name: roleId, instructions: [], engine: { agentTargetKey }, runsAs: { kind: 'background_run', intent: 'task' } });
  const saved = { version: 1, inputs: [], defaults: {}, blocks: [step('three', { agentTarget: agent('other') })],
    roles: [role('helper', buildBackendTargetKeyV2(agent('helper'))), role('reviewer', 'happier.agent.claude/reviewer'), role('broken', 'not a key')] };
  const needs = readWorkflowRunSignInNeedsV1({ request: { source: { kind: 'inline', definition }, inputs: { engine: { agentTarget: agent('picked') }, second: { role: 'my-critic' } } },
    // This Role goes along, so its Agent's accounts do too.
    roles: { changes: { status: 'ready', overrides: {} }, leftOut: [], own: { status: 'ready', entries: [{ roleId: 'my-planner', role: { name: 'Planner', instructions: [],
      engine: { agentTargetKey: buildBackendTargetKeyV2(agent('planner')) }, runsAs: { kind: 'background_run', intent: 'task' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true } }] } },
    savedSources: [{ artifactId: '00000001-0000-4000-8000-000000000000', revision: { headerVersion: 1, bodyVersion: 1 }, header: {},
      body: JSON.stringify({ definition: saved }), access: 'owner' }] });
  expect([...needs.agentTargets.keys()]).toEqual([]);
  expect([...needs.startAgentTargets.keys()].sort()).toEqual(['claude', 'planner'].map(id => buildBackendTargetKeyV2(agent(id))));
  expect([...needs.roleIds]).toEqual(['my-planner']);
  // A Pool names no account by itself. The one it uses now goes along, see below.
  expect(listWorkflowRunLentAccountsV1([...needs.connectedServices, ...needs.connectedServices]))
    .toEqual([{ service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' }]);
});

it('looks up the default of a background Run only when it names no account, and refuses one it can\'t lend', () => {
  const key = buildBackendTargetKeyV2(agent('claude'));
  const start = { backendTarget: agent('claude') };
  const named = { ...start, connectedServices: bindings(work.connected) };
  expect(readBackgroundRunSignInNeedsV1(start)).toEqual({ connectedServices: [], roleIds: new Set(), providerConnectionIds: new Set(), agentTargets: new Map([[key, agent('claude')]]) });
  expect(readBackgroundRunSignInNeedsV1(named)).toMatchObject({ connectedServices: [bindings(work.connected)], agentTargets: new Map() });
  expect([...readBackgroundRunSignInNeedsV1({ ...start, runnerAgentTarget: agent('other') }).agentTargets.keys()]).toEqual([buildBackendTargetKeyV2(agent('other'))]);
  // "No account" is a choice, so no default replaces it.
  expect(readBackgroundRunSignInNeedsV1({ ...start, connectedServices: null })).toEqual({ connectedServices: [], roleIds: new Set(), providerConnectionIds: new Set(), agentTargets: new Map() });
  const signIns = (content: Record<string, unknown>, defaults = {}) => WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: defaults,
    accounts: [{ account: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' }, content }] });
  const lent = { kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1, values: { apiKey: 'fixture' } } };
  expect(readBackgroundRunSignInRefusalV1(named, signIns(lent))).toBeNull();
  expect(readBackgroundRunSignInRefusalV1(start, undefined)).toBeNull();
  expect(readBackgroundRunSignInRefusalV1(named, signIns({ refusal: 'access_only_expired' }))).toMatchObject({ ok: false, code: 'access_only_expired' });
  expect(readBackgroundRunSignInRefusalV1(start, signIns({ refusal: 'access_only_expired' }, { [key]: bindings(work.connected) }))).toMatchObject({ ok: false, code: 'access_only_expired' });
  expect(readBackgroundRunSignInRefusalV1({ ...start, connectedServices: bindings(work.pool) }, undefined)).toMatchObject({ ok: false, code: 'connected_account_not_lendable' });
});

it('sends an own Agent into a Session with only the accounts the Run asks for', () => {
  const own = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'mine' };
  const start = { sessionId: 's', backendTarget: own };
  expect(listBackgroundRunOwnAgentTargetsV1(start)).toEqual([own]);
  expect(readBackgroundRunSignInNeedsV1(start)).toEqual({ connectedServices: [], roleIds: new Set(), providerConnectionIds: new Set(), agentTargets: new Map() });
  expect(readBackgroundRunSignInNeedsV1({ ...start, connectedServices: bindings(work.connected) }).connectedServices).toEqual([bindings(work.connected)]);
  // The Agent's default goes along only when the Run asks for it.
  expect([...readBackgroundRunSignInNeedsV1({ ...start, childSelection: 'agentDefault' }).agentTargets.values()]).toEqual([own]);
});

it('starts a Run with the accounts it names, else with the default of its Agent, and a Pool as the account it used', () => {
  const key = buildBackendTargetKeyV2(agent('claude'));
  const signIns = (chosen: typeof work.connected | typeof work.pool) => WorkflowRunSignInsV1Schema.parse({ accounts: [], defaultsByAgentTargetKey: { [key]: bindings(chosen) },
    pools: [{ service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, groupId: work.pool.groupId, accountId: 'work' }] });
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key }, signIns(work.connected))).toEqual(bindings(work.connected));
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key }, signIns(work.pool))).toEqual(bindings(work.connected));
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key, connectedServices: null }, signIns(work.connected))).toBeNull();
  expect(readBackgroundRunAccountsV1({ agentTargetKey: 'agent:other/other' }, signIns(work.connected))).toBeUndefined();
  expect(readBackgroundRunAccountsV1({ agentTargetKey: key, connectedServices: ConnectedServiceBindingsV2Schema.parse(bindings(work.pool)) }, undefined)).toEqual(bindings(work.pool));
});

it('lends for a Pool the account it uses when the Run starts, once, and keeps to that account', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
  const choices = [work.pool, work.pool, { ...work.pool, groupId: 'empty' }, work.connected].map(binding => ConnectedServiceBindingsV2Schema.parse(bindings(binding)));
  const [pool, , empty] = choices;
  const readPoolAccount = vi.fn(async ({ groupId }: { groupId: string }) => groupId === 'pool' ? { kind: 'personal' as const, accountId: 'spare' }
    : { kind: 'empty' as const, poolName: 'Night shift' });
  const { personal: pools, empty: emptyPools } = await readWorkflowRunPoolAccountsV1(choices, readPoolAccount);
  expect(readPoolAccount.mock.calls).toEqual([[{ service, groupId: 'pool' }], [{ service, groupId: 'empty' }]]);
  expect(pools).toEqual([{ service, groupId: 'pool', accountId: 'spare' }]);
  expect(listWorkflowRunLentAccountsV1(choices, pools)).toEqual([{ service, accountId: 'spare' }, { service, accountId: 'work' }]);
  const content = { kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1, values: { apiKey: 'fixture' } } };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, pools: [...pools, ...emptyPools], accounts: [{ account: { service, accountId: 'spare' }, content }] });
  expect(replaceWorkflowRunPoolsV1(pool!, signIns.pools)).toEqual(bindings({ ...work.connected, profileId: 'spare' }));
  const lent = selectWorkflowStepSignInGrantsV1(signIns, pool);
  if (!lent.ok) throw new Error(lent.code);
  expect(lent.selected.map(({ credential }) => credential)).toEqual([{ kind: 'connectedService', service, accountId: 'spare' }]);
  expect(readBackgroundRunSignInRefusalV1({ connectedServices: bindings(work.pool) }, signIns)).toBeNull();
  // A Pool without an account to use stops its own step only, by its name.
  const refused = selectWorkflowStepSignInGrantsV1(signIns, empty);
  expect(refused).toEqual({ ok: false, code: 'no_eligible_member', label: 'Night shift' });
  expect(selectWorkflowStepSignInGrantsV1({ pools: signIns.pools }, empty, { requireSealedGrants: false })).toEqual(refused);
  expect(selectWorkflowStepSignInGrantsV1({ pools: signIns.pools }, pool, { requireSealedGrants: false }))
    .toEqual({ ok: true, selected: [] });
  if (!refused.ok) expect(readWorkflowStepRefusedNameV1(describeWorkflowStepSignInRefusalV1(refused))).toBe('Night shift');
  // One that isn't there keeps the reason of an account that can't come along.
  expect(selectWorkflowStepSignInGrantsV1({ ...signIns, pools }, empty)).toEqual({ ok: false, code: 'connected_account_not_lendable' });
});

it('gives a step its account, or the reason that account could not be lent', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
  const content = { kind: 'connectedService' as const, authenticationModeId: 'api-key', credentialRevision: `csr_${'a'.repeat(22)}`, payload: { v: 1 as const, values: { apiKey: 'fixture' } } };
  const signIns = WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: {}, accounts: [
    { account: { service, accountId: 'work' }, content }, { account: { service, accountId: 'old' }, content: { refusal: 'access_only_expired' } }] });
  const select = (profileId: string) => selectWorkflowStepSignInGrantsV1(signIns, { v: 2, bindingsByServiceId: {
    'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId } } });
  const lent = select('work');
  if (!lent.ok) throw new Error(lent.code);
  expect(await lent.selected[0]?.open()).toEqual(content);
  expect(select('old')).toEqual({ ok: false, code: 'access_only_expired' });
  expect(select('never-sent')).toEqual({ ok: false, code: 'connected_account_not_lendable' });
  expect(selectWorkflowStepSignInGrantsV1(undefined, null)).toEqual({ ok: true, selected: [] });
  // The Agent's own sign-in on that computer is a choice too, and lends nothing.
  const choose = (binding: Record<string, unknown>) => selectWorkflowStepSignInGrantsV1(signIns, ConnectedServiceBindingsV2Schema.parse(bindings(binding)));
  expect(choose({ source: 'native' })).toEqual({ ok: true, selected: [] });
  // A Pool that wasn't read and a Team's account don't go along, so their step stops instead of starting without the account it names.
  for (const binding of [work.pool, { ...work.pool, profileId: 'work' }, { source: 'team_resource', resourceId: 'shared', deliveryMode: 'brokered' },
    { source: 'team_resource', resourceId: 'shared', deliveryMode: 'direct', disclosedMember: { service, accountId: 'work' } }]) {
    expect.soft(choose(binding), JSON.stringify(binding)).toEqual({ ok: false, code: 'connected_account_not_lendable' });
  }
});

it('looks for content left behind by a Review step too', () => {
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  expect(readWorkflowStartContentProbesV1({ savedSources: [], cwd: '/project', agentTargets: [agentTarget], request: { source: { kind: 'inline', definition: {
    version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'review', actionId: 'review.start', input: {
      reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'codex' }] } } }],
  } } } })).toEqual([{ cwd: '/project', leafPath: ['review'] }, { agentTarget, cwd: '/project' }]);
});
