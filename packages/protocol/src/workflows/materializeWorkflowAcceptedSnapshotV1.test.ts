import { readRoleInlineInstructionsV1, roleInstructionsFromTextV1 } from '../prompts/roles/roleInstructionsV1.js';
import { describe, expect, it, vi } from 'vitest';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { admitAgentStartV1, type AgentStartContextV1 } from '../account/settings/admitAgentStartV1.js';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { AutomationRunCauseSchema } from '../automations/automationRunCause.js';
import { deriveAutomationOccurrenceKeyV1 } from '../automations/automationOccurrenceV1.js';
import type { ActionCaller, ActionExecutorContext } from '../actions/executor/types.js';
import { resolveActionCurrentSessionScopeFailure } from '../actions/executor/sessionListAccess.js';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1, readCompleteActionSpecV1 } from '../actions/actionCatalog.js';
import { ActionIdSchema, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { describeApprovalActionFields } from '../actions/actionApprovalPresentation.js';
import { databaseActionLocalIdV1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';
import { getActionSpec, listActionSpecsForSurface } from '../actions/actionSpecs.js';
import { MACHINE_VITALS_GET_ACTION_ID_V1, MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1 } from '../actions/specs/machineVitalsActionIdsV1.js';
import { resolveActionSurfaceAvailability } from '../actions/actionSurfaceAvailability.js';
import { createActionExecutor } from '../actions/actionExecutor.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';
import { sameStrictJsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { compilePluginJsonSchema } from '../plugins/actions/jsonSchemaValidation.js';
import { PluginManifestV2LoadSchema } from '../plugins/manifest/load.js';
import { listWorkflowActionInputIssueFieldsV1 } from './workflowValidationIssueV1.js';
import { formatInlineReferenceTokenV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import historicalReviewAndConvergeV1 from './fixtures/historicalReviewAndConvergeV1.json';
import { PLAN_WITH_A_PANEL_WORKFLOW_V1 } from './builtins/planWithAPanel.js';
import { REPOSITORY_REVIEW_WORKFLOW_V1 } from './builtins/repositoryReview.js';
import { buildReviewStepsWorkflowV1, REVIEW_AND_CONVERGE_WORKFLOW_V1 } from './builtins/reviewAndConverge.js';
import { bindWorkflowLeafInputsV1, materializeWorkflowAcceptedSnapshotV1, materializeWorkflowDefinitionAuthorityV1, readWorkflowAcceptedAgentStartLeavesV1, readWorkflowRunLeafStartRequestV1, type MaterializeWorkflowAcceptedSnapshotV1Input } from './materializeWorkflowAcceptedSnapshotV1.js';
import { projectWorkflowRunOriginSelectionV1, readWorkflowRunSignInNeedsV1 } from './workflowRunLaunchProfilesV1.js';
import { projectWorkflowRetainedRuntimeSelectionV1 } from './workflowProgressV1.js';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from './workflowV1.js';
import { WorkflowAcceptedSnapshotV1Schema } from './workflowDefinitionV1.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import { ConnectedServiceBindingsV2Schema } from '../connect/connectedServiceBindings.js';
import { actionStartTargetUnavailableV1 } from '../actions/executor/actionStartDiagnostics.js';
import { sessionModelSelectionV2TeamBindingIntent } from '../providers/selection/v2.js';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '../providers/catalog/reasoningEffort.js';
import { morningDigest } from './builtins/morningDigest.js';
import { ActionSessionAddressV1Schema } from '../actions/sessionAddressV1.js';

const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
const context = {
  source: { kind: 'inline' as const }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' as const },
  workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } },
  origin: { kind: 'direct' as const }, authorization: { principal: { kind: 'host' as const } },
};
const definition = { version: 1, defaults: { agentTarget }, blocks: [{ kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] } }] };
const available = async () => true;
it('rejects a Morning digest lead from a foreign Home at admission', async () => {
  const accepted = await materializeWorkflowAcceptedSnapshotV1({
    definition: morningDigest,
    context: { ...context, inputs: { leads: [{ serverId: 'foreign-home', sessionId: 'lead' }] } },
    admission: { kind: 'user' },
    effects: {
      resolveTargetAvailability: available,
      readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
      resolveSessionTarget: async value => {
        const address = ActionSessionAddressV1Schema.safeParse(value);
        return address.success && address.data.serverId === 'home'
          ? { address: address.data, machineId: 'machine' }
          : null;
      },
    },
  });
  expect(accepted).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});

it('binds object fields at admission and keeps native result fields deferred', () => {
  const parsed = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, inputs: [{ name: 'principal', valueType: 'json', required: true }],
    blocks: [{ kind: 'action', id: 'link', actionId: 'example.preview/actions/link', input: { provider: { kind: 'object', fields: {
      credentialPrincipal: { kind: 'input', name: 'principal' },
      providerIdentity: { kind: 'result', producer: { blockId: 'branch' }, path: ['providerIdentity'] },
      providerEnvironment: { kind: 'literal', value: { kind: 'native', selection: { branchId: 'preview' } } },
    } } } }] });
  const leaf = parsed.blocks[0]!;
  if (leaf.kind !== 'action') throw new Error('Expected Action leaf');
  expect(bindWorkflowLeafInputsV1(parsed, leaf, { inputs: { principal: { kind: 'account', accountId: 'owner' } } }, 'run')).toEqual([
    { provider: { credentialPrincipal: { kind: 'account', accountId: 'owner' }, providerIdentity: { kind: 'unresolved' },
      providerEnvironment: { kind: 'native', selection: { branchId: 'preview' } } } },
  ]);
});
// The authenticated Session lookup is a network boundary; selection and authority stay real.
const originSessionTarget = { address: { serverId: 'home', sessionId: 'origin' }, machineId: 'machine' };
const resolveOriginSessionTarget: NonNullable<MaterializeWorkflowAcceptedSnapshotV1Input['effects']['resolveSessionTarget']> = async value =>
  value === 'origin' || sameStrictJsonValue(value, originSessionTarget.address) ? originSessionTarget : null;
const finiteWorkspace = { workspaceId: 'workspace-a', serverId: 'home', machineId: 'machine-a', rootPath: '/project' };
function finiteInput(actionId: 'projects.script.run' | 'projects.compute.exec') {
  const workspace = { kind: 'literal' as const, value: finiteWorkspace };
  return actionId === 'projects.script.run'
    ? { workspace, selection: { kind: 'literal' as const, value: { kind: 'named', name: 'test' } } }
    : { workspace, executable: { kind: 'literal' as const, value: '/tools/echo' },
      argv: { kind: 'literal' as const, value: [] }, cwd: { kind: 'literal' as const, value: '/project' } };
}
async function finiteContract(actionId: 'projects.script.run' | 'projects.compute.exec') {
  const spec = getActionSpec(actionId);
  if (!spec.outputSchema) throw new Error('finite work requires its canonical result contract');
  const published = actionSpecToActionDefinitionV1(spec);
  return {
    inputSchema: published.inputSchema,
    outputSchema: published.outputSchema ?? {},
  };
}
function materialize(overrides: Partial<MaterializeWorkflowAcceptedSnapshotV1Input> = {}) {
  return materializeWorkflowAcceptedSnapshotV1({ definition, context, admission: { kind: 'user' }, effects: { resolveTargetAvailability: available }, ...overrides });
}

it('pins the exact shell text from a direct Run and refuses supplied commands without direct authority', async () => {
  const actionId = 'machines.command.run';
  const measure = './bench --suite "price page"';
  const commandDefinition = { version: 1, inputs: [{ name: 'measure', valueType: 'string', required: true }],
    blocks: [{ kind: 'action', id: 'shell', actionId, input: { command: { kind: 'input', name: 'measure' } } }] };
  const admittedContext = { ...context, inputs: { measure } };
  const approval = describeApprovalActionFields({
    actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    actionArgs: {
      runId: '344a1e73-9fd5-46a9-8287-daee97bad1d2',
      source: { kind: 'inline', definition: commandDefinition },
      inputs: admittedContext.inputs,
    },
  });
  const inputSummary = approval.rows.find(field => field.path === 'inputs');
  expect(JSON.parse(inputSummary?.value ?? 'null')).toEqual({ measure });
  const effects = { resolveTargetAvailability: available,
    readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId))) };
  const accepted = await materialize({ definition: commandDefinition, context: admittedContext, effects });
  expect(accepted).toMatchObject({ ok: true, snapshot: { inputs: { measure },
    materializedLeaves: [{ blockId: 'shell', actionInput: { command: measure } }] } });
  if (!accepted.ok) throw new Error('Expected the direct command to be admitted');
  const replay = { snapshot: accepted.snapshot };
  await expect(materialize({ definition: commandDefinition, context: admittedContext, effects, replay }))
    .resolves.toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ actionInput: { command: measure } }] } });
  await expect(materialize({ definition: commandDefinition, context: { ...context, inputs: { measure: './different' } }, effects, replay }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'shell' } });
  await expect(materialize({ definition: commandDefinition, context: admittedContext, effects,
    testStepPath: { blockId: 'shell', scope: [] } }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'shell' } });
  for (const actionCaller of [
    { kind: 'plugin', pluginId: 'channels', originSurface: 'background' },
    { kind: 'plugin', pluginId: 'board', originSurface: 'ui' },
  ] as const) {
    await expect(materialize({ definition: commandDefinition, context: { ...admittedContext, actionCaller }, effects }))
      .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'shell' } });
  }
  await expect(materialize({ definition: commandDefinition, context: { ...context, inputs: { measure: 'invalid\0command' } }, effects }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'shell' } });
  const admitLeaf = async () => { throw new Error('command input must be refused first'); };
  await expect(materialize({ definition: commandDefinition, context: admittedContext, effects,
    admission: { kind: 'trigger', workDepth: 0, admitLeaf } }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'shell' } });
  await expect(materialize({ definition: commandDefinition, effects,
    context: { ...admittedContext, actionCaller: { kind: 'session', sessionId: 'origin', starterDepth: 1, turnDepth: 1 } },
    admission: { kind: 'agent', admitLeaf } }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'shell' } });
  const parent = { version: 1, blocks: [{ kind: 'workflow', id: 'child', workflowRef: 'builtin:child',
    input: { measure: { kind: 'literal', value: measure } } }] };
  await expect(materialize({ definition: parent,
    effects: { ...effects, readWorkflowDefinition: async () => ({ definition: commandDefinition }) } }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'shell' } });
});

it('admits a scheduled experiment with the reviewed script in its saved measurement step', async () => {
  const { bindReviewedExperimentCommandsV1, IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1 } = await import('./builtins/improveThroughExperiments.js');
  const recipe = IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1;
  const baseline = recipe.blocks.find(block => block.id === 'baseline-repeats');
  if (baseline?.kind !== 'loop') throw new Error('Expected the experiment baseline loop');
  const step = baseline.body[0];
  if (step?.kind !== 'action') throw new Error('Expected the baseline measurement');
  const authored = { ...recipe, blocks: [{ ...step, input: { command: step.input.command! } }], finalOutput: undefined };
  const measure = './bench --suite "price page"';
  const fixed = { objective: 'Faster checkout', conditions: [], mode: 'keep_trying', maxTries: 3, maxElapsedMs: 300_000 };
  const { validateWorkflowDefinition } = await import('./workflowValidationV1.js');
  const complete = bindReviewedExperimentCommandsV1(recipe, { ...fixed, measurement: measure });
  expect(validateWorkflowDefinition(complete.definition).issues.filter(issue => issue.severity !== 'warning')).toEqual([]);
  const saved = bindReviewedExperimentCommandsV1(authored, { ...fixed, measurement: measure });
  expect(saved.inputs).toEqual(fixed);
  const cause = AutomationRunCauseSchema.parse({
    kind: 'trigger', triggerId: 'schedule', triggerRevision: 1, triggerKind: 'schedule',
    occurrenceKey: 'A'.repeat(43), occurredAt: 1, evidence: { scheduledFor: 1 },
  });
  const admit = (definition: WorkflowDefinitionV1, inputs: typeof saved.inputs) => materialize({
    definition,
    context: { ...context, inputs,
      actionCaller: { kind: 'automationRun', runId: 'run', automationId: 'automation', cause } },
    admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('Expected a command-only graph'); } },
    effects: { resolveTargetAvailability: available, readActionContract: async actionId =>
      freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) },
  });
  await expect(admit(authored, { ...fixed, measurement: measure })).resolves.toMatchObject({
    ok: false, error: { code: 'invalid_input', blockId: 'baseline' },
  });
  const result = await admit(saved.definition, saved.inputs);
  expect(result, result.ok ? undefined : JSON.stringify(result.error)).toMatchObject({ ok: true, snapshot: { definition: { blocks: [
    { id: 'baseline', input: { command: { kind: 'literal', value: measure } } },
  ] } } });
});

it('names only Target when Run SQL is given a malformed saved connection', async () => {
  const actionId = DATABASE_STATEMENT_RUN_ACTION_ID_V1;
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    new URL('../../../../apps/cli/assets/bundled-plugin-manifests/database-workbench.json', import.meta.url)));
  const declaration = manifest.contributes.actions.find(action => action.id === databaseActionLocalIdV1(actionId));
  if (!declaration?.inputSchema || !declaration.resultSchema) throw new Error('Expected the bundled Run SQL contract');
  const { inputSchema, resultSchema } = declaration;
  const refused = await materialize({
    definition: { version: 1, blocks: [{ kind: 'action', id: 'sql', actionId, input: {
      target: { kind: 'literal', value: { kind: 'connection', ownerAccountId: 'owner', connectionId: 123 } },
      operation: { kind: 'literal', value: 'statement.run' },
      mode: { kind: 'literal', value: 'read' },
      statement: { kind: 'literal', value: { sql: 'SELECT 1' } },
    } }] },
    effects: { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema, outputSchema: resultSchema }) },
  });
  if (refused.ok || refused.error.code !== 'invalid_input') throw new Error('Expected invalid Run SQL input');
  expect(listWorkflowActionInputIssueFieldsV1(refused.error.issues?.map(issue => issue.path) ?? [], 'workflow')).toEqual(['target']);
});

it.each([
  { name: 'Action engine override', actionId: 'execution.run.start', provider: 'override' },
  { name: 'shared Review model', actionId: 'review.start', provider: 'shared' },
])('sends the sign-ins used by native admission for $name', async ({ actionId, provider }) => {
  const otherAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
  const model = (target: typeof agentTarget, id: string) => ({
    agentTargetKey: buildBackendTargetKeyV2(target), providerConnectionId: id, modelId: 'example',
  });
  const actionInput = actionId === 'review.start'
    ? { instructions: 'Review the change', reviewers: [{ kind: 'engine', engineId: buildBackendTargetKeyV2(agentTarget) }],
      modelSelection: model(agentTarget, provider) }
    : { intent: 'delegate', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      backendTarget: agentTarget, modelSelection: model(agentTarget, 'authored') };
  const source = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [{
    kind: 'action', id: 'start', actionId,
    input: Object.fromEntries(Object.entries(actionInput).map(([field, value]) => [field, { kind: 'literal', value }])),
    ...(actionId === 'execution.run.start' ? { execution: { agentTarget: otherAgent,
      modelSelection: { v: 1, ref: model(otherAgent, provider), updatedAt: 1 } } } : {}),
  }] });
  const accepted = await materialize({ definition: source, effects: { resolveTargetAvailability: available,
    readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
  } });
  if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
  const sent = readWorkflowRunSignInNeedsV1({ request: { source }, savedSources: [] });
  const admitted = readWorkflowRunSignInNeedsV1({ acceptedStarts: accepted.agentStartLeaves });
  expect(admitted.providerConnectionIds).toEqual(new Set([provider]));
  expect(sent.providerConnectionIds).toEqual(admitted.providerConnectionIds);
});

it.each(Object.entries({
  'webhooks.call': { url: 'https://workflow.example.test/', body: { ready: true } },
  'machines.command.run': { command: 'echo ready' },
}))('materializes saved %s steps and excludes them from direct UI dispatch', async (id, input) => {
  const actionId = ActionIdSchema.parse(id);
  const saved = {
    version: 1, defaults: {}, blocks: [{
      kind: 'action', id: 'effect', actionId,
      input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])),
    }],
  };
  const validation = validateWorkflowDefinition(saved);
  expect(validation).toMatchObject({ valid: true });
  const executor = createActionExecutor({});
  expect(await materialize({ definition: saved, definitionValidation: validation, effects: {
    resolveTargetAvailability: available,
    readActionContract: async requestedId => freezeWorkflowActionContractV1(await readCompleteActionSpecV1({
      actionId: requestedId,
      read: async request => {
        const result = await executor.execute('action.spec.get', request, {
          surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        });
        if (!result.ok) throw new Error(result.errorCode);
        return result.result;
      },
    })),
  } })).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{
    blockId: 'effect', actionId, actionInput: input,
  }] } });
  expect(listActionSpecsForSurface('ui').map(spec => spec.id)).not.toContain(actionId);
  expect(resolveActionSurfaceAvailability({ actionId, surface: 'ui' })).toMatchObject({
    available: false, reason: 'unsupported_surface',
  });
});

it.each(['session.status.get', 'session.events.get', 'session.history.get'] as const)(
  'names the %s step when the Workflow placement cannot read its Session', async actionId => {
  const effects = {
    resolveTargetAvailability: available,
    readActionContract: async (id: string) => freezeWorkflowActionContractV1(
      actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
  };
  const draft = { version: 1, defaults: {}, blocks: [
    { kind: 'action', id: 'read-pending', actionId, input: {
      sessionId: { kind: 'literal', value: 'origin' },
      ...(actionId === 'session.status.get' ? { live: { kind: 'literal', value: true } } : {}),
    } },
  ] };
  const shared = { context: { ...context, origin: { kind: 'direct' as const, originSessionId: 'origin' } },
    effects, sessionContentPlacement: 'unavailable' as const };
  const expected = { ok: false, error: { code: 'placement_requires_session_machine', blockId: 'read-pending' } };
  expect(await materializeWorkflowDefinitionAuthorityV1({ ...shared, definition: draft })).toMatchObject(expected);
  expect(await materialize({ ...shared, definition: draft })).toMatchObject(expected);
  expect(await materialize({ ...shared, definition: { ...draft, blocks: [
    { kind: 'finish', id: 'route', outcome: 'no_work', summary: { kind: 'literal', value: 'Ask a person' } },
  ] } })).toMatchObject({ ok: true });
  expect(await materialize({ definition: draft, context: shared.context, effects })).toMatchObject({ ok: true });
});

it('admits current vitals and vitals history for a second computer in a held Run', async () => {
  const secondMachineId = '406ca7e8-1865-4c48-811a-78db8699b029';
  const machineId = { kind: 'input', name: 'vitalsComputer' };
  const result = await materialize({
    definition: { version: 1, defaults: {}, inputs: [{ name: 'vitalsComputer', valueType: 'string', required: true }], blocks: [
      { kind: 'action', id: 'current-vitals', actionId: MACHINE_VITALS_GET_ACTION_ID_V1,
        input: { machineId, view: { kind: 'literal', value: 'summary' } } },
      { kind: 'action', id: 'vitals-history', actionId: MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1,
        input: { machineId, range: { kind: 'literal', value: '1h' } } },
    ] },
    context: { ...context, inputs: { vitalsComputer: secondMachineId } },
    holdsOnlyRunKey: true,
    sessionContentPlacement: 'unavailable',
    effects: { resolveTargetAvailability: available, readActionContract: async (id: string) =>
      freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
  });
  expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
    { blockId: 'current-vitals', actionInput: { machineId: secondMachineId, view: 'summary' } },
    { blockId: 'vitals-history', actionInput: { machineId: secondMachineId, range: '1h' } },
  ] } });
});

it('names the step a Restricted start cannot run, also inside the Workflow another one runs', async () => {
  const action = { kind: 'action', id: 'open-pr', actionId: 'projects.sources.list', input: { serverId: { kind: 'literal', value: 'home' } } };
  const preset = { kind: 'step', id: 'own-preset', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' },
    execution: { executionTarget: { kind: 'session' }, profileId: 'private-session-preset' } };
  const child = { kind: 'workflow', id: 'child', workflowRef: '11111111-1111-4111-8111-111111111111', input: {} };
  let childBlocks: readonly unknown[] = [definition.blocks[0], preset];
  const readWorkflowDefinition = async () => ({ definition: { ...definition, blocks: childBlocks } });
  const start = (blocks: readonly unknown[]) => ({ definition: { ...definition, blocks }, sessionContentPlacement: 'restricted' as const,
    effects: { resolveTargetAvailability: available, readWorkflowDefinition, readActionContract: async (id: string) =>
      freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) } });
  for (const [blocks, blockId] of [
    [[definition.blocks[0], preset], 'own-preset'],
    [[{ kind: 'loop', id: 'twice', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [preset] }], 'own-preset'],
    [[child], 'own-preset'],
  ] as const) {
    expect(await materialize(start(blocks))).toEqual({ ok: false, error: { code: 'placement_cannot_read_private_session_preset', blockId } });
  }
  // An Action runs there as well, also in the Workflow another one runs.
  childBlocks = [definition.blocks[0], action];
  await expect(materialize(start([definition.blocks[0], action]))).resolves.toMatchObject({ ok: true });
  await expect(materialize(start([child]))).resolves.toMatchObject({ ok: true });
});

it('admits a managed fresh Session without borrowing the Workflow Run directory', async () => {
  const defaults = { ...definition.defaults, conversation: { kind: 'fresh', directory: { kind: 'managed' } } };
  await expect(materialize({ definition: { ...definition, defaults } })).resolves.toMatchObject({
    ok: true,
    agentStartLeaves: [{ facts: { directory: { kind: 'managed' } } }],
    snapshot: { materializedLeaves: [{ selection: { conversation: defaults.conversation } }] },
  });
  const detached = { ...definition.blocks[0], execution: { executionTarget: { kind: 'detached_run' } } };
  await expect(materialize({ definition: { ...definition, defaults, blocks: [detached] } })).resolves.toMatchObject({
    ok: false, error: { code: 'target_unavailable', blockId: detached.id },
  });
});

it('refuses an effective detached step in a managed in-place Session Run', async () => {
  const mixedDefinition = { ...definition, blocks: [...definition.blocks,
    { ...definition.blocks[0], id: 'background', execution: { executionTarget: { kind: 'detached_run' } } }] };
  await expect(materialize({ definition: mixedDefinition })).resolves.toMatchObject({
    ok: true, snapshot: { materializedLeaves: [
      { blockId: 'work', executionTarget: { kind: 'session' } },
      { blockId: 'background', executionTarget: { kind: 'detached_run' } },
    ] },
  });
  await expect(materialize({ definition: mixedDefinition, context: { ...context,
    workspaceTarget: { ...context.workspaceTarget, sessionPlacement: { kind: 'in_place', workspace: {
      v: 2, kind: 'managed', serverId: 'home', workspaceId: 'guest', managedId: 'sandbox',
      controller: { machineId: context.machineId, installationId: 'installation' }, rootPath: '/project',
    } } },
  } })).resolves.toMatchObject({ ok: false,
    error: { code: 'target_unavailable', blockId: 'background', errorCode: 'workflow_in_place_not_available' } });
});

it('admits complete Action contracts beyond the unrelated Automation field ceiling', async () => {
  const outputSchema = { type: 'string', description: 'x'.repeat(512 * 1024 + 1) };
  const result = await materialize({ definition: { version: 1, defaults: {}, blocks: [
    { kind: 'action', id: 'read', actionId: 'workflow.definition.get', input: {
      definitionId: { kind: 'literal', value: 'definition-1' },
    } },
  ] }, effects: { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema: {}, outputSchema }) } });
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(result.error.code);
  expect(result.snapshot.materializedLeaves[0]?.actionContract?.outputSchema).toEqual(outputSchema);
});

it.each(['happier.agent.codex/codex', 'external.review/assistant'])('retains selected connected services through a run Role Engine override (%s)', async agentTargetKey => {
  const connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
    [agentTargetKey === 'happier.agent.codex/codex' ? 'happier.agent.codex/openai-codex' : 'external.review/auth']: {
      source: 'connected', selection: 'group', groupId: 'codex-pool' },
  } });
  const result = await materialize({ definition: { ...definition, defaults: {}, blocks: [{ kind: 'step', id: 'review',
    document: { text: 'fixture', references: [], attachments: [] },
    execution: { roleId: 'custom', connectedServices } }] },
    roleSelection: { settingsRoles: { custom: { name: 'Reviewer', instructions: roleInstructionsFromTextV1(''),
      engine: { agentTargetKey: 'happier.agent.claude/claude' }, runsAs: { kind: 'session' },
      workspaceWrites: 'deny', secondOpinion: 'off', enabled: true } } },
    roleOverrides: [{ roleId: 'custom', engine: { agentTargetKey, modelId: 'chosen' },
      runsAs: { kind: 'background_run', intent: 'review' } }],
  });
  expect(result, JSON.stringify(result.ok ? { ok: true } : result.error)).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(result.error.code);
  const accepted = WorkflowAcceptedSnapshotV1Schema.parse(result.snapshot);
  expect(accepted.materializedLeaves).toMatchObject([{ role: { engine: { agentTargetKey, modelId: 'chosen' } },
    selection: { connectedServices }, executionTarget: { kind: 'detached_run' } }]);
  const [leaf] = await readWorkflowAcceptedAgentStartLeavesV1(accepted);
  if (!leaf) throw new Error('Missing admitted Role Agent leaf');
  expect(readWorkflowRunLeafStartRequestV1(leaf)).toMatchObject({ kind: 'workflow_run_leaf', leaf: { facts: { connectedServices } } });
});

const policyContext: AgentStartContextV1 = {
  caller: { kind: 'session', sessionId: 'origin', starterDepth: 1, turnDepth: 1 },
  baseline: { machineId: 'machine', directory: '/project', configuration: { agentTarget, permissionMode: 'default' } },
  ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'yolo',
};
const policyActionContext: ActionExecutorContext = {
  surface: 'agent', serverId: 'home', defaultSessionId: 'origin', sessionListAccess: 'current_session',
  actionCaller: { kind: 'session', sessionId: 'origin', starterDepth: 1, turnDepth: 1 }, agentStartContext: policyContext,
};
const admitOriginSessionAuthority: NonNullable<MaterializeWorkflowAcceptedSnapshotV1Input['effects']['admitSessionAuthority']> = async target =>
  await resolveActionCurrentSessionScopeFailure('reviews.comments.list', {
    sessionId: target.address.sessionId, serverId: target.address.serverId,
  }, policyActionContext, { sessionId: 'current_session' }, {
    // Own-Session authority is proved without a remote led-subtree observation.
    sessionList: async () => { throw new Error('unexpected_led_subtree_read'); },
  }) === null;

describe('materializeWorkflowAcceptedSnapshotV1', () => {
  it.each([{ authored: '', selected: undefined }, { authored: 'high', selected: 'high' }])(
    'projects the admitted Workflow effort $authored',
    async ({ authored, selected }) => {
      const result = await materialize({ definition: { ...definition, defaults: { agentTarget,
        sessionConfigOptionOverrides: { v: 1, updatedAt: 0, overrides: {
          [PROVIDER_REASONING_EFFORT_OPTION_ID]: { value: authored, updatedAt: 0 },
        } },
      } } });
      if (!result.ok) throw new Error(result.error.code);
      const [step] = await readWorkflowAcceptedAgentStartLeavesV1(result.snapshot);
      expect(step?.engine).toEqual({ agentTargetKey: 'agent:happier.agent.codex/codex',
        ...(selected === undefined ? {} : { effort: selected }),
      });
    },
  );
  it('consumes the owner-validated root without reparsing it while still validating a newly resolved child', async () => {
    let prepared = false;
    const authored = new Proxy({ ...definition, blocks: [...definition.blocks,
      { kind: 'workflow', id: 'child', workflowRef: 'builtin:keep-going', input: {} }] }, {
      get(target, key, receiver) {
        if (prepared) throw new Error('root_definition_reparsed');
        return Reflect.get(target, key, receiver);
      },
    });
    const definitionValidation = validateWorkflowDefinition(authored);
    expect(definitionValidation.valid).toBe(true);
    prepared = true;
    const result = await materialize({ definition: authored, definitionValidation,
      effects: { resolveTargetAvailability: available,
        readWorkflowDefinition: async () => ({ sourceKey: 'builtin:keep-going', definition: { blocks: [] } }) },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'child' } });
    const accepted = await materialize({ definition: authored, definitionValidation,
      effects: { resolveTargetAvailability: available,
        readWorkflowDefinition: async () => ({ sourceKey: 'builtin:keep-going', definition: {
          blocks: [{ kind: 'wait', id: 'approve', document: { text: 'Continue', references: [], attachments: [] } }],
        } }) },
    });
    expect(accepted).toMatchObject({ ok: true, snapshot: {
      authoredDefinition: { version: 1, inputs: [] },
      frozenChildren: { 'builtin:keep-going': { version: 1, inputs: [] } },
    } });
    const invalid = validateWorkflowDefinition({ blocks: [] });
    expect(await materialize({ definition: { blocks: [] }, definitionValidation: invalid }))
      .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('preserves a context refusal for a deferred Action leaf instead of blaming its definition', async () => {
    const refusal = actionStartTargetUnavailableV1(undefined, 'agent_start_context', 'caller_depth_unavailable');
    const result = await materialize({ definition: { ...definition, blocks: [definition.blocks[0],
      { kind: 'action', id: 'review', actionId: 'review.start', input: {
        instructions: { kind: 'literal', value: 'Review' },
        reviewers: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
      } }] }, effects: { resolveTargetAvailability: available,
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      admission: { kind: 'agent', admitLeaf: async leaf => leaf.blockId === 'review'
        ? { ok: false, refusal: refusal.details }
        : admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), policyContext) },
    });
    expect(result).toMatchObject({ ok: false, error: { ...refusal.details, blockId: 'review' } });
  });

  it('returns a typed refusal instead of throwing for admitted direct Team parent custody', async () => {
    const connectedServices = ConnectedServiceBindingsV2Schema.parse({ v: 2, bindingsByServiceId: {
      'external.auth/subscription': { source: 'team_resource', resourceId: 'team-pool', deliveryMode: 'direct',
        disclosedMember: { service: { pluginId: 'external.auth', localId: 'subscription' }, accountId: 'member' } },
    } });
    await expect(materialize({ definition: { ...definition, defaults: { agentTarget } },
      roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' }, defaultConnectedServices: connectedServices },
    })).resolves.toMatchObject({ ok: false, error: { code: 'execution_run_child_choice_required', blockId: 'work' } });
  });
  it('does not inherit another Run parent approval while replaying its accepted program', async () => {
    const original = await materialize();
    if (!original.ok) throw new Error(original.error.code);
    const accepted = { ...original.snapshot, approvedOperation: {
      parent: { actionId: 'machines.setup.apply', input: { machineId: 'machine', setup: {} } },
      approvedBy: { accountId: 'person' },
      steps: [{ actionId: 'machines.setup.apply', input: { machineId: 'machine', setup: {} } }],
    } };
    const restored = WorkflowAcceptedSnapshotV1Schema.parse(JSON.parse(JSON.stringify(accepted)));
    expect(restored.approvedOperation).toEqual(accepted.approvedOperation);
    const replayed = await materialize({ replay: { snapshot: restored }, context: { ...restored, metadata: undefined } });
    expect(replayed.ok).toBe(true);
    if (!replayed.ok) throw new Error(replayed.error.code);
    expect(replayed.snapshot.approvedOperation).toBeUndefined();
  });
  it('retains the accepted request cause through storage and replay after another requester arrives', async () => {
    const attribution = { requestRef: 'accepted-input', requester: { serverId: 'home', accountId: 'bob' },
      persona: { serverId: 'home', sessionId: 'release-bot' }, origin: null };
    const result = await materialize({ context: { ...context,
      origin: { kind: 'direct', originSessionId: 'release-bot', actionRequestAttributionV1: attribution } } });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.code);
    attribution.requester.accountId = 'carol';
    const stored = WorkflowAcceptedSnapshotV1Schema.parse(JSON.parse(JSON.stringify(result.snapshot)));
    expect(stored.origin).toMatchObject({ actionRequestAttributionV1: { requestRef: 'accepted-input', requester: { accountId: 'bob' } } });
    const replayed = await materialize({ replay: { snapshot: stored }, context: { ...context,
      origin: { kind: 'direct', originSessionId: 'release-bot', actionRequestAttributionV1: attribution } } });
    expect(replayed.ok).toBe(true);
    if (!replayed.ok) throw new Error(replayed.error.code);
    expect(replayed.snapshot.origin).toEqual(stored.origin);
  });

  it('refuses Discussion context for a Session or originless admission instead of substituting Session history', async () => {
    for (const origin of [{ kind: 'direct' as const }, { kind: 'direct' as const, originSessionId: 'session-origin' }]) {
      expect(await materialize({ context: { ...context, origin },
        definition: { ...definition, blocks: [{ ...definition.blocks[0],
          input: [{ kind: 'discussion_context', scope: 'addressing_message' }] }] } }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    }
  });

  it('admits a sequential For-each Action using the discovered native Action contract', async () => {
    const executor = createActionExecutor({  });
    const action = await readCompleteActionSpecV1({ actionId: 'workflow.starters.list', read: async input => {
      const discovered = await executor.execute('action.spec.get', input, {
        surface: 'cli', authority: 'account_automation',
      });
      expect(discovered.ok).toBe(true);
      if (!discovered.ok) throw new Error(discovered.errorCode);
      return discovered.result;
    } });
    const actionContract = {
      inputSchema: StrictJsonValueSchema.parse(action.inputSchema),
      outputSchema: StrictJsonValueSchema.parse(action.outputSchema),
    };
    const result = await materialize({
      definition: { version: 1, inputs: [], defaults: {}, blocks: [{
        kind: 'loop', id: 'loop-1',
        repetition: { kind: 'items', items: { kind: 'literal', value: ['first', 'second'] }, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [{ kind: 'action', id: 'action-1', name: 'Read templates', actionId: 'workflow.starters.list', input: {} }],
      }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => actionContract },
    });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{
      blockId: 'action-1', actionId: 'workflow.starters.list', actionInput: {}, actionContract,
    }] } });
    const listed = await executor.execute('workflow.starters.list', {}, { surface: 'cli', authority: 'account_automation' });
    expect(listed.ok).toBe(true);
    if (!listed.ok) throw new Error(listed.errorCode);
    expect(compilePluginJsonSchema(action.outputSchema!)(listed.result)).toBe(true);
  });

  it.each(['projects.script.run', 'projects.compute.exec'] as const)('freezes the accepted Machine into %s without implicit pool reselection', async (actionId) => {
    const acceptedMachine = 'machine-a';
    const result = await materialize({
      definition: { version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'finite', actionId, input: finiteInput(actionId) }] },
      context: { ...context, machineId: acceptedMachine,
        workspaceTarget: { project: { ...context.workspaceTarget.project, machineId: acceptedMachine } } },
      effects: { resolveTargetAvailability: available,
        readActionContract: async () => finiteContract(actionId) },
    });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{
      actionInput: { choice: { kind: 'primary' } },
    }] } });
    if (!result.ok) throw new Error(result.error.code);
    const replay = await materialize({ definition: result.snapshot.definition, replay: { snapshot: result.snapshot },
      context: { ...context, machineId: 'machine-b',
        workspaceTarget: { project: { ...context.workspaceTarget.project, machineId: 'machine-b' } } },
      effects: { resolveTargetAvailability: available, readActionContract: async () => finiteContract(actionId) },
    });
    expect(replay).toMatchObject({ ok: true, snapshot: { machineId: acceptedMachine, materializedLeaves: [{
      actionInput: { choice: { kind: 'primary' } },
    }] } });
  });

  it.each(['projects.script.run', 'projects.compute.exec'] as const)('keeps a distinct accepted worker exact for %s', async (actionId) => {
    const result = await materialize({
      definition: { version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'finite', actionId, input: finiteInput(actionId) }] },
      context: { ...context, machineId: 'worker-a',
        workspaceTarget: { project: { ...context.workspaceTarget.project, machineId: 'worker-a' } } },
      effects: { resolveTargetAvailability: available, readActionContract: async () => finiteContract(actionId) },
    });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{
      actionInput: { choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-a' } } },
    }] } });
  });

  it('defers the finite default until a referenced workspace has actually resolved', async () => {
    const actionId = 'projects.script.run';
    const result = await materialize({
      definition: { version: 1, defaults: { agentTarget }, blocks: [definition.blocks[0], {
        kind: 'action', id: 'finite', actionId, input: { ...finiteInput(actionId),
          workspace: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
        },
      }] },
      context: { ...context, machineId: finiteWorkspace.machineId,
        workspaceTarget: { project: { ...context.workspaceTarget.project, machineId: finiteWorkspace.machineId } } },
      effects: { resolveTargetAvailability: available, readActionContract: async () => finiteContract(actionId) },
    });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.snapshot.materializedLeaves[1]?.actionInput?.workspace).toEqual({ kind: 'unresolved' });
    expect(result.snapshot.materializedLeaves[1]?.actionInput).not.toHaveProperty('choice');
  });

  it.each([
    { kind: 'primary' },
    { kind: 'workers', destination: { kind: 'machine', machineId: 'machine-b' } },
  ])('retains an explicit finite target choice in the accepted snapshot: %j', async (choice) => {
    const result = await materialize({
      definition: { version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'finite', actionId: 'projects.script.run',
        input: { ...finiteInput('projects.script.run'), choice: { kind: 'literal', value: choice } } }] },
      context: { ...context, machineId: finiteWorkspace.machineId,
        workspaceTarget: { project: { ...context.workspaceTarget.project, machineId: finiteWorkspace.machineId } } },
      effects: { resolveTargetAvailability: available,
        readActionContract: async () => finiteContract('projects.script.run') },
    });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ actionInput: { choice } }] } });
  });

  it('freezes native continuation and launch environment into the accepted leaf', async () => {
    const spawn = { conversation: { kind: 'fresh' }, environmentVariables: { OPENAI_API_KEY: 'retained-value' },
      providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-session' } };
    const result = await materialize({ definition: { ...definition, defaults: { ...definition.defaults, ...spawn } } });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ selection: spawn }] } });
    if (!result.ok) return;
    expect(WorkflowAcceptedSnapshotV1Schema.parse(result.snapshot).materializedLeaves[0]?.selection).toMatchObject(spawn);
  });
  it('checks the existing Agent-start environment policy for a Workflow launch environment', async () => {
    const result = await materialize({ definition: { ...definition, defaults: { ...definition.defaults,
      conversation: { kind: 'fresh' }, environmentVariables: { TOKEN: 'retained-value' } } },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(
        { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowEnvironmentVariables: false },
        { kind: 'workflow_run_leaf', leaf }, policyContext,
      ) },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority',
      cause: { code: 'policy_denied_field', field: 'environmentVariables' } } });
  });
  const SESSION_LAUNCH_CHOICES = {
    title: 'Nightly review', organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-1'] }, primaryTeamId: 'team-1',
    memoryEnabled: false, secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: 'happier:shared-secret:v1:shared-1', revision: 7 } } },
    teamCredentialBindings: [{ v: 1, slot: { kind: 'connected_service_purpose', purpose: {
      consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'repository_api' } },
      resourceId: 'resource-2', expectedResourceRevision: 3, deliveryMode: 'direct' }],
  } as const;
  it('freezes every New Session choice from defaults and step into a Session leaf', async () => {
    const { title, ...defaultChoices } = SESSION_LAUNCH_CHOICES;
    const result = await materialize({ definition: { ...definition, defaults: { ...definition.defaults, ...defaultChoices },
      blocks: [{ ...definition.blocks[0], execution: { title } }] } });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ selection: SESSION_LAUNCH_CHOICES }] } });
    if (!result.ok) return;
    expect(WorkflowAcceptedSnapshotV1Schema.parse(result.snapshot).materializedLeaves[0]?.selection).toMatchObject(SESSION_LAUNCH_CHOICES);
  });
  it('keeps saved-secret bindings on a background leaf, which its run launch honours', async () => {
    const { secretReferenceOverlay } = SESSION_LAUNCH_CHOICES;
    const result = await materialize({ definition: { ...definition, defaults: { ...definition.defaults, secretReferenceOverlay } },
      context: { ...context, executionTarget: { kind: 'detached_run' } } });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ executionTarget: { kind: 'detached_run' },
      selection: { secretReferenceOverlay } }] } });
  });
  it('retains the selected Team model of a detached Workflow step', async () => {
    const ref = { source: 'team_resource' as const, agentTargetKey: buildBackendTargetKeyV2(agentTarget),
      modelId: 'team-model', teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 2,
      deliveryMode: 'brokered' as const };
    const binding = sessionModelSelectionV2TeamBindingIntent({ v: 2, updatedAt: 1, ref });
    const result = await materialize({
      definition: { ...definition, defaults: { agentTarget, modelSelection: null, teamCredentialBindings: [binding] } },
      context: { ...context, executionTarget: { kind: 'detached_run' } },
    });
    if (!result.ok) throw new Error(result.error.code);
    const [leaf] = WorkflowAcceptedSnapshotV1Schema.parse(result.snapshot).materializedLeaves;
    expect(leaf!.executionTarget.kind).toBe('detached_run');
    expect(projectWorkflowRetainedRuntimeSelectionV1(leaf!.selection).modelSelection).toMatchObject({ v: 2, ref });
  });
  it.each([
    { environmentVariables: { TOKEN: 'retained-value' } },
    { providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-session' } },
    { transcriptStorage: 'direct' },
    { terminal: null },
    { windowsRemoteSessionLaunchMode: null },
    { windowsRemoteSessionConsole: null },
    { windowsTerminalWindowName: null },
    ...(['title', 'organizationPlacement', 'primaryTeamId', 'memoryEnabled', 'teamCredentialBindings'] as const)
      .map(field => ({ [field]: SESSION_LAUNCH_CHOICES[field] })),
  ])('refuses Session-only launch configuration on a detached leaf: %j', async (spawn) => {
    expect(await materialize({ definition: { ...definition, defaults: { ...definition.defaults, conversation: { kind: 'fresh' }, ...spawn } },
      context: { ...context, executionTarget: { kind: 'detached_run' } },
    })).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'work' } });
  });
  it.each(['existing_session', 'origin_session', 'shared_run'] as const)('admits existing Session restart intent while refusing other reused launch configuration (%s)', async (kind) => {
    const conversation = kind === 'existing_session' ? { kind, sessionId: 'origin', machineId: 'machine' } : { kind };
    for (const spawn of [
      { environmentVariables: { TOKEN: 'retained-value' } },
      { providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-session' } },
    ]) {
      const result = await materialize({ definition: { ...definition, blocks: [{ ...definition.blocks[0], execution: { conversation, ...spawn } }] },
        context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } },
      });
      expect(result).toMatchObject(kind === 'existing_session'
        ? { ok: true, snapshot: { materializedLeaves: [{ selection: spawn }] } }
        : { ok: false, error: { code: 'target_unavailable', blockId: 'work' } });
    }
  });
  it('refuses native continuation when reusing an earlier step conversation', async () => {
    expect(await materialize({ definition: { ...definition, blocks: [definition.blocks[0], { ...definition.blocks[0], id: 'follow',
      execution: { conversation: { kind: 'from_step', producer: { blockId: 'work', scope: { kind: 'current' } } },
        providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-session' } },
    }] } })).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'follow' } });
  });
  it('refuses fresh-launch configuration on an implicit shared conversation', async () => {
    expect(await materialize({ definition: { ...definition, defaults: { ...definition.defaults,
      providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-session' } },
    } })).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'work' } });
  });
  it('keeps launch defaults on Agent leaves without projecting them onto a human Wait', async () => {
    const result = await materialize({ definition: { ...definition,
      defaults: { ...definition.defaults, conversation: { kind: 'fresh' },
        environmentVariables: { TOKEN: 'retained-value' } },
      blocks: [definition.blocks[0], { kind: 'wait', id: 'approve', document: { text: 'Approve', references: [], attachments: [] } }],
    } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.materializedLeaves[0]?.selection.environmentVariables).toEqual({ TOKEN: 'retained-value' });
    expect(result.snapshot.materializedLeaves[1]?.selection.environmentVariables).toBeUndefined();
    expect(validateWorkflowDefinition(result.snapshot.definition).valid).toBe(true);
  });
  it.each(['origin_session', 'existing_session', 'fresh'] as const)('charges start capacity only for a new Agent (%s)', async kind => {
    const conversation = kind === 'existing_session'
      ? { kind, sessionId: 'origin', machineId: 'machine' } : { kind };
    expect(await materialize({ definition: { ...definition, defaults: { ...definition.defaults, conversation } },
      context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } },
    })).toMatchObject({ ok: true, snapshot: { requiresMachineStartCapacity: kind === 'fresh',
      targetSessionIds: kind === 'fresh' ? [] : ['origin'] } });
  });

  it.each(['session', 'detached_run'] as const)('charges Machine start capacity when a Session trigger starts a %s', async kind => {
    const evidence = { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'parentTurnCompleted' as const,
      sourceSessionId: 'origin', sourceTurnId: 'turn', occurredAt: 1 };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'sessionLifecycle',
      triggerId: 'trigger', triggerRevision: 0, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'trigger', evidence }),
      occurredAt: 1, evidence: { event: evidence.event, sourceSessionId: evidence.sourceSessionId,
        sourceTurnId: evidence.sourceTurnId, policy: { kind: 'everyMatch' } } });
    await expect(materialize({
      definition: { ...definition, defaults: { ...definition.defaults, conversation: { kind: 'fresh' } } },
      context: { ...context, executionTarget: { kind }, origin: { kind: 'direct', originSessionId: 'origin' },
        actionCaller: { kind: 'automationRun', runId: 'run', automationId: 'automation', cause } },
      admission: { kind: 'trigger', workDepth: 0, admitLeaf: async (leaf, { permissionCeiling }) =>
        admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
          ...policyContext,
          caller: { kind: 'originless', runId: 'run', runDepth: 0, runOriginSessionId: 'origin' },
          callerPermissionCeiling: permissionCeiling,
        }) },
    })).resolves.toMatchObject({ ok: true, snapshot: { requiresMachineStartCapacity: true,
      materializedLeaves: [{ executionTarget: { kind } }] } });
  });

  it('freezes the selected Review engine for a Role that inherits its Agent', async () => {
    const reviewers = [
      { kind: 'engine' as const, engineId: 'claude', roleId: 'reviewer' },
      { kind: 'engine' as const, engineId: 'codex' },
    ];
    const child = buildReviewStepsWorkflowV1({ sessionId: 'origin', reviewers, engines: {}, cwd: '/project',
      scope: 'changes', instructions: 'Review the changes', then: 'report' },
    { reviewId: '7d20a27c-8adb-49e6-a7a8-3d44bebee2d8', roundOrdinal: 1 });
    const result = await materialize({
      definition: child.definition,
      context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' }, inputs: child.inputs },
      effects: {
        resolveTargetAvailability: available,
        resolveSessionTarget: resolveOriginSessionTarget,
        readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId))),
      },
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const reviewer = result.snapshot.materializedLeaves.find(
      leaf => leaf.actionId === 'review.start' && leaf.role?.roleId === 'reviewer',
    );
    expect(reviewer).toMatchObject({
      role: {
        roleId: 'reviewer',
        workspaceWrites: 'deny',
        engine: { agentTargetKey: 'agent:happier.agent.claude/claude' },
      },
    });
  });

  it.each(['implicit steps', 'selected steps', 'fix'] as const)(
    'reserves Review start capacity in the reviewer child only (%s)', async variant => {
      const reviewers = [{ kind: 'engine' as const, engineId: 'agent:happier.agent.codex/codex', cwd: '/project',
        includeSessionTranscript: false }];
      const focus = 'Review the staged greeting return value.';
      const steps = [{ kind: 'review' as const, reviewers, instructions: focus }];
      const then = variant === 'fix' ? 'fix' as const : 'report' as const;
      const effects: MaterializeWorkflowAcceptedSnapshotV1Input['effects'] = {
        resolveTargetAvailability: available,
        resolveSessionTarget: resolveOriginSessionTarget,
        readActionContract: async actionId => {
          const published = actionSpecToActionDefinitionV1(getActionSpec(actionId));
          return { inputSchema: published.inputSchema, outputSchema: published.outputSchema ?? {} };
        },
      };
      const origin = { kind: 'direct' as const, originSessionId: 'origin' };
      const child = buildReviewStepsWorkflowV1({ sessionId: 'origin', reviewers, steps, engines: {}, cwd: '/project',
        scope: 'changes', instructions: focus, then }, { reviewId: '7d20a27c-8adb-49e6-a7a8-3d44bebee2d8', roundOrdinal: 1 });
      await expect(materialize({ definition: child.definition, effects,
        context: { ...context, origin, inputs: child.inputs },
      })).resolves.toMatchObject({ ok: true, snapshot: { requiresMachineStartCapacity: true } });
      await expect(materialize({ definition: REVIEW_AND_CONVERGE_WORKFLOW_V1, effects,
        context: { ...context, origin, inputs: { reviewSession: originSessionTarget.address, reviewers, focus, then,
          ...(variant === 'selected steps' ? { steps } : {}) } },
      })).resolves.toMatchObject({ ok: true, snapshot: { requiresMachineStartCapacity: false } });
    },
  );

  it.each(['default steps', 'explicit steps', 'repository review'] as const)(
    'admits the selected Session reviewer for %s', async variant => {
      const reviewer = { address: { serverId: 'home', sessionId: 'reviewer' }, machineId: 'machine' };
      const reviewers = [{ kind: 'session' as const, session: reviewer.address }];
      const focus = 'Find the arithmetic regression.';
      const admittedSessions: string[] = [];
      const effects: MaterializeWorkflowAcceptedSnapshotV1Input['effects'] = {
        resolveTargetAvailability: available,
        resolveSessionTarget: async value => sameStrictJsonValue(value, reviewer.address)
          ? reviewer : resolveOriginSessionTarget(value),
        admitSessionAuthority: async target => { admittedSessions.push(target.address.sessionId); return true; },
        readActionContract: async actionId => {
          const published = actionSpecToActionDefinitionV1(getActionSpec(actionId));
          return { inputSchema: published.inputSchema, outputSchema: published.outputSchema ?? {} };
        },
      };
      const repository = variant === 'repository review';
      const selectedSteps = variant === 'explicit steps';
      const accepted = await materialize({
        definition: repository ? REPOSITORY_REVIEW_WORKFLOW_V1 : REVIEW_AND_CONVERGE_WORKFLOW_V1,
        context: { ...context, origin: { kind: 'direct',
          discussion: { discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'request', throughSeq: 1 } },
          inputs: repository ? { reviewers, cwd: '/project', instructions: focus } : {
            reviewers, reviewSession: originSessionTarget.address, focus,
            ...(selectedSteps ? { steps: [{ kind: 'review', reviewers, instructions: focus }] } : {}),
          } },
        effects,
      });
      expect(accepted).toMatchObject({ ok: true, snapshot: { materializedLeaves: expect.arrayContaining([
        expect.objectContaining({ blockId: selectedSteps ? 'review-steps' : 'review',
          sessionAuthorityBindings: expect.arrayContaining([{ targets: [reviewer] }]) }),
      ]) } });
      expect(new Set(admittedSessions)).toEqual(new Set(repository ? ['reviewer'] : ['origin', 'reviewer']));
    },
  );

  it('freezes the deduplicated destination sessions across structural and nested leaves', async () => {
    const target = { kind: 'existing_session', sessionId: 'destination', machineId: 'machine' };
    const accepted = await materialize({
      definition: { ...definition, blocks: [
        { ...definition.blocks[0], execution: { conversation: { kind: 'origin_session' } } },
        { kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop', branches: [
          { id: 'branch', blocks: [{ ...definition.blocks[0], id: 'writes', execution: { conversation: target } }] },
        ] },
        { kind: 'workflow', id: 'nested', workflowRef: 'builtin:child', input: {} },
      ] },
      context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } },
      effects: { resolveTargetAvailability: available, readWorkflowDefinition: async () => ({
        sourceKey: 'builtin:child', definition: { ...definition, defaults: { ...definition.defaults, conversation: target } },
      }) },
    });
    expect(accepted).toMatchObject({ ok: true, snapshot: { targetSessionIds: ['origin', 'destination'] } });
  });

  it('keeps the approved memory choice through a scheduled start, storage and Run again', async () => {
    const selection = (memoryEnabled: boolean) => projectWorkflowRunOriginSelectionV1({
      agentTargetKey: 'agent:happier.agent.codex/codex', roleIds: [], memoryEnabled,
    });
    const first = await materialize({ context: { ...context, source: { kind: 'automation', automationId: 'automation' } },
      admission: { kind: 'trigger', workDepth: 0, admitLeaf: async (leaf, facts) => admitAgentStartV1(
        DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, { ...policyContext,
          caller: { kind: 'originless', runId: 'run', runDepth: 0 }, callerPermissionCeiling: facts.permissionCeiling }) },
      roleSelection: selection(false) });
    if (!first.ok) throw new Error(first.error.code);
    const snapshot = WorkflowAcceptedSnapshotV1Schema.parse(JSON.parse(JSON.stringify(first.snapshot)));
    expect(snapshot.materializedLeaves[0]?.selection.memoryEnabled).toBe(false);
    expect(await materialize({ replay: { snapshot }, roleSelection: selection(true) })).toMatchObject({
      ok: true, snapshot: { materializedLeaves: [{ selection: { memoryEnabled: false } }] },
    });
  });

  it('replays frozen roles, children, placement and targets rather than today\'s graph', async () => {
    const role = { roleId: 'frozen_builder', name: 'Builder', instructions: roleInstructionsFromTextV1('Do not write'),
      runsAs: { kind: 'background_run' as const, intent: 'delegate' as const },
      engine: { agentTargetKey: 'happier.agent.codex/codex' }, workspaceWrites: 'deny' as const,
      enabled: true, secondOpinion: 'off' as const };
    const authored = { ...definition, defaults: { roleId: 'frozen_builder' }, blocks: [
      definition.blocks[0], { kind: 'workflow', id: 'nested', workflowRef: 'builtin:child', input: {} },
    ] };
    const original = await materialize({ definition: authored, roleSelection: { settingsRoles: { frozen_builder: role } },
      effects: { resolveTargetAvailability: available, readWorkflowDefinition: async () => ({
        definition: { ...definition, blocks: [{ ...definition.blocks[0], id: 'child', document: { text: 'Frozen child', references: [], attachments: [] } }] },
        sourceKey: 'builtin:child',
      }) } });
    expect(original, JSON.stringify(original)).toMatchObject({ ok: true });
    if (!original.ok) throw new Error(original.error.code);
    const replay = await materialize({ definition: original.snapshot.definition,
      ...{ replay: { snapshot: original.snapshot } },
      context: { ...context, machineId: 'other', workspaceTarget: { project: { machineId: 'other', directory: '/other', checkoutRootPath: '/other' } } },
      roleSelection: { settingsRoles: { frozen_builder: { ...role, workspaceWrites: 'allow' } } },
      effects: { resolveTargetAvailability: available, readWorkflowDefinition: async () => ({
        definition: { ...definition, blocks: [{ ...definition.blocks[0], id: 'changed' }] }, sourceKey: 'builtin:child',
      }) } });
    expect(replay).toMatchObject({ ok: true, snapshot: {
      workspaceTarget: original.snapshot.workspaceTarget, machineId: original.snapshot.machineId,
      frozenChildren: original.snapshot.frozenChildren, materializedLeaves: original.snapshot.materializedLeaves,
    } });
    if (!replay.ok) throw new Error(replay.error.code);
    expect(replay.agentStartLeaves[0]?.workspaceWrites).toBe('deny');
  });

  it.each(['native', 'team_resource'] as const)('replays a %s picker model and its credential application', async source => {
    const modelSelection = { v: 2 as const, updatedAt: 1, ref: source === 'native'
      ? { source, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-a' }
      : { source, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-a',
        teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 2, deliveryMode: 'brokered' as const } };
    const original = await materialize({ definition: { ...definition, defaults: { agentTarget,
      modelSelection: { v: 2, updatedAt: 1, ref: { source: 'native',
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'model-a' } },
    } } });
    if (!original.ok) throw new Error(original.error.code);
    const binding = sessionModelSelectionV2TeamBindingIntent(modelSelection, {
      executionMachineId: 'machine', application: { agentTargetKey: 'agent:happier.agent.codex/codex',
        implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
        endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
    });
    const teamCredentialBindings = source === 'team_resource' ? [binding] : undefined;
    const replay = await materialize({ replay: { snapshot: original.snapshot, agentOverride: {
      sourceKey: '$root', blockId: 'work', agentTarget, modelSelection: source === 'native' ? modelSelection : null,
      ...(teamCredentialBindings ? { teamCredentialBindings } : {}),
    } } });
    expect(replay).toMatchObject({ ok: true });
    if (!replay.ok) throw new Error(replay.error.code);
    expect(replay.snapshot.materializedLeaves[0]?.selection.modelSelection).toEqual(source === 'native' ? modelSelection : null);
    expect(replay.snapshot.materializedLeaves[0]?.selection.teamCredentialBindings).toEqual(teamCredentialBindings);
    expect(replay.agentStartLeaves[0]).toMatchObject({
      engine: { modelId: 'model-a' },
      facts: { modelSelection: { v: 2, ref: modelSelection.ref } },
    });
  });

  it('inherits a split Team model in a native Session spawn Action and in replay', async () => {
    const modelSelection = { v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const,
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model',
      teamId: 'team-a', resourceId: 'resource-a', expectedResourceRevision: 2, deliveryMode: 'brokered' as const } };
    const binding = sessionModelSelectionV2TeamBindingIntent(modelSelection);
    const contract = actionSpecToActionDefinitionV1(getActionSpec('session.spawn_new'));
    const accepted = await materialize({ definition: { version: 1,
      defaults: { agentTarget, modelSelection: null, teamCredentialBindings: [binding] },
      blocks: [{ kind: 'action', id: 'spawn', actionId: 'session.spawn_new', input: {
        executionTarget: { kind: 'literal', value: { serverId: 'server', machineId: 'machine' } },
        directory: { kind: 'literal', value: { kind: 'path', path: '/project' } },
      } }] }, effects: { resolveTargetAvailability: available,
      readActionContract: async () => ({ inputSchema: contract.inputSchema, outputSchema: contract.outputSchema ?? {} }) },
    });
    const expected = { ok: true, snapshot: { materializedLeaves: [{ actionInput: { teamCredentialBindings: [binding] } }] },
      agentStartLeaves: [{ engine: { modelId: 'team-model' }, facts: { modelSelection: { ref: modelSelection.ref } } }] };
    expect(accepted).toMatchObject(expected);
    if (!accepted.ok) throw new Error(accepted.error.code);
    expect(accepted.snapshot.materializedLeaves[0]?.actionInput).not.toHaveProperty('modelSelection');
    expect(await materialize({ replay: { snapshot: accepted.snapshot } })).toMatchObject(expected);
  });

  it('rebinds edited inputs and only one explicit Agent override while rechecking current policy', async () => {
    const authored = { ...definition, inputs: [{ name: 'request', valueType: 'string', required: true }], blocks: [
      definition.blocks[0], { kind: 'action', id: 'record', actionId: 'session.goal.set', input: { objective: { kind: 'input', name: 'request' } } },
    ] };
    const effects = { resolveTargetAvailability: available, readActionContract: async () => ({
      inputSchema: { type: 'object', properties: { objective: { type: 'string' } }, required: ['objective'] }, outputSchema: {},
    }) };
    const original = await materialize({ definition: authored, context: { ...context, inputs: { request: 'Before' } }, effects });
    if (!original.ok) throw new Error(original.error.code);
    const override = { sourceKey: '$root', blockId: 'work', agentTarget: { kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
    const replayInput = { definition: original.snapshot.definition, context: { ...context, inputs: { request: 'After' } },
      replay: { snapshot: original.snapshot, agentOverride: override }, effects };
    expect(await materialize(replayInput)).toMatchObject({ ok: true, snapshot: {
      inputs: { request: 'After' }, materializedLeaves: [
        { blockId: 'work', selection: { agentTarget: override.agentTarget } },
        { blockId: 'record', actionInput: { objective: 'After' } },
      ],
    } });
    expect(await materialize({ ...replayInput, admission: { kind: 'agent', admitLeaf: async leaf => admitAgentStartV1(
      { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowBackendTargetOverride: false },
      { kind: 'workflow_run_leaf', leaf }, policyContext,
    ) } })).toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'work',
      cause: { code: 'policy_denied_field', field: 'agentTarget' } } });
    expect(await materialize({ ...replayInput, replay: { snapshot: original.snapshot,
      agentOverride: { ...override, blockId: 'missing' } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });
  it('keeps a from-step conversation target when its one Agent engine is overridden', async () => {
    const original = await materialize({ definition: { ...definition, blocks: [definition.blocks[0],
      { ...definition.blocks[0], id: 'follow', execution: { conversation: {
        kind: 'from_step', producer: { blockId: 'work', scope: { kind: 'current' } },
      } } },
    ] } });
    if (!original.ok) throw new Error(original.error.code);
    const explicit = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const replay = await materialize({ replay: { snapshot: original.snapshot,
      agentOverride: { sourceKey: '$root', blockId: 'follow', roleId: 'other_agent' } },
      roleSelection: { settingsRoles: { other_agent: { name: 'Other', instructions: roleInstructionsFromTextV1('Other role'),
        runsAs: { kind: 'background_run', intent: 'delegate' }, engine: { agentTargetKey: 'happier.agent.claude/claude' },
        workspaceWrites: 'allow', secondOpinion: 'off', enabled: true } } } });
    expect(replay).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
        { blockId: 'work', selection: { agentTarget }, executionTarget: { kind: 'session' } },
        { blockId: 'follow', selection: { agentTarget: explicit, conversation: original.snapshot.materializedLeaves[1]?.selection.conversation },
          executionTarget: { kind: 'session' } },
      ] } });
    if (!replay.ok) throw new Error(replay.error.code);
    expect(replay.snapshot.materializedLeaves[1]?.selection.profileId).toBeUndefined();
  });
  it('replays the frozen nested Action engine instead of its unprojected authored payload', async () => {
    const explicit = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const original = await materialize({ definition: { ...definition, blocks: [
      { kind: 'workflow', id: 'nested', workflowRef: 'builtin:child', input: {} },
    ] }, effects: { resolveTargetAvailability: available,
      readWorkflowDefinition: async () => ({ sourceKey: 'builtin:child', definition: { ...definition, blocks: [
        { kind: 'action', id: 'review', actionId: 'review.start', execution: { agentTarget: explicit },
          input: { instructions: { kind: 'literal', value: 'Review the changes' }, reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }] } } },
      ] } }), readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }),
    } });
    if (!original.ok) throw new Error(original.error.code);
    const replay = await materialize({ replay: { snapshot: original.snapshot } });
    expect(replay).toMatchObject({ ok: true, snapshot: { materializedLeaves: original.snapshot.materializedLeaves },
      agentStartLeaves: [{ engine: { agentTargetKey: 'agent:happier.agent.claude/claude' } }] });
  });
  it.each([
    { name: 'manual', frozenStartedBy: 'trigger', expectedStartedBy: 'user', cause: { kind: 'manual', invokedAt: 1 } },
    { name: 'schedule', frozenStartedBy: 'user', expectedStartedBy: 'trigger', cause: AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerId: 'trigger-1', triggerRevision: 1, triggerKind: 'schedule', occurrenceKey: 'A'.repeat(43),
      occurredAt: 1, evidence: { scheduledFor: 1 },
    }) },
  ] as const)('prioritizes an explicit $name Automation cause over a conflicting bounded plugin starter', async scenario => {
    const actionCaller = { kind: 'plugin', pluginId: 'acme.starter', startedBy: scenario.frozenStartedBy,
      initiatingCaller: { kind: 'automationRun', runId: 'automation-run', automationId: 'automation-1', cause: scenario.cause },
    } satisfies ActionCaller;
    const result = await materialize({ context: { ...context, actionCaller } });
    expect(result).toMatchObject({ ok: true, snapshot: { startedBy: scenario.expectedStartedBy } });
  });
  it('freezes the admitting starter independently of origin Session and depth', async () => {
    const user = await materialize({ context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } } });
    const agent = await materialize({ admission: { kind: 'agent', admitLeaf: async (leaf) =>
      admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, policyContext) } });
    const trigger = await materialize({ admission: { kind: 'trigger', workDepth: 0, admitLeaf: async (leaf) =>
      admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, policyContext) } });
    expect(user).toMatchObject({ ok: true, snapshot: { startedBy: 'user' } });
    expect(agent).toMatchObject({ ok: true, snapshot: { startedBy: 'agent' } });
    expect(trigger).toMatchObject({ ok: true, snapshot: { startedBy: 'trigger' } });
    if (!user.ok) throw new Error(user.error.code);
    const missing = { ...user.snapshot };
    Reflect.deleteProperty(missing, 'startedBy');
    expect(WorkflowAcceptedSnapshotV1Schema.safeParse(missing).success).toBe(false);
  });
  it('requires frozen workspace intent even for authored inheritance', async () => {
    const accepted = await materialize();
    if (!accepted.ok) throw new Error(accepted.error.code);
    expect(accepted.snapshot.materializedLeaves[0]?.authoredWorkspace).toEqual({ kind: 'inherit' });
    const incomplete = structuredClone(accepted.snapshot);
    Reflect.deleteProperty(incomplete.materializedLeaves[0]!, 'authoredWorkspace');
    expect(WorkflowAcceptedSnapshotV1Schema.safeParse(incomplete).success).toBe(false);
  });
  it.each(['workDepth', 'authoredDefinition', 'materializedLeaves', 'frozenChildren', 'metadata'] as const)(
    'requires every producer-frozen field when opening an accepted snapshot: %s', async (field) => {
    const accepted = await materialize();
    if (!accepted.ok) throw new Error(accepted.error.code);
    expect(WorkflowAcceptedSnapshotV1Schema.safeParse(accepted.snapshot).success).toBe(true);
    const incomplete = { ...accepted.snapshot };
    Reflect.deleteProperty(incomplete, field);
    expect(WorkflowAcceptedSnapshotV1Schema.safeParse(incomplete).success, field).toBe(false);
    const noOverrides = { ...accepted.snapshot };
    Reflect.deleteProperty(noOverrides, 'roleOverrides');
    expect(WorkflowAcceptedSnapshotV1Schema.safeParse(noOverrides).success).toBe(true);
  });
  it('rechecks current policy and leaf depth at claim while preserving the frozen firing depth', async () => {
    const claim = (workDepth: number, allowBackendTargetOverride: boolean) => materialize({
      admission: { kind: 'trigger', workDepth, admitLeaf: async (leaf, facts) => admitAgentStartV1(
        { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowBackendTargetOverride }, { kind: 'workflow_run_leaf', leaf }, {
          ...policyContext, caller: { kind: 'originless', runId: 'run', runDepth: workDepth },
          callerPermissionCeiling: facts.permissionCeiling,
        }) },
    });
    expect(await claim(3, true)).toMatchObject({ ok: true, snapshot: { workDepth: 3 } });
    expect(await claim(3, false)).toMatchObject({ ok: false,
      error: { code: 'policy_denied_field', field: 'agentTarget', blockId: 'work' } });
    expect(await claim(4, true)).toMatchObject({ ok: false,
      error: { code: 'work_depth_exceeded', blockId: 'work' } });
  });

  it.each([
    ['Review panel', WorkflowDefinitionV1Schema.parse(historicalReviewAndConvergeV1),
      { reviewers: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }] }, 'review'],
    ['Plan with a panel', PLAN_WITH_A_PANEL_WORKFLOW_V1, { request: 'Plan the change', engines: ['agent:happier.agent.codex/codex'] }, 'plan'],
  ] as const)('admits an agent start of %s with accepted engine choices', async (_name, authored, inputs, actionBlockId) => {
    const result = await materialize({ definition: authored,
      context: { ...context, actionCaller: policyActionContext.actionCaller,
        authorization: { principal: { kind: 'session', sessionId: 'origin' } }, inputs, origin: { kind: 'direct', originSessionId: 'origin' } },
      roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
        availableAgentTargetKeys: ['agent:happier.agent.codex/codex'] },
      effects: { resolveTargetAvailability: available,
        // The catalog boundary supplies contracts; the real role, binding and admission owners run below it.
        resolveSessionTarget: resolveOriginSessionTarget,
        admitSessionAuthority: admitOriginSessionAuthority,
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        { kind: 'workflow_run_leaf', leaf }, { ...policyContext,
          roles: facts.role ? { [facts.role.roleId]: facts.role } : {} }) },
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, snapshot: { workDepth: 2 } });
    if (!result.ok) throw new Error(result.error.code);
    const reread = await readWorkflowAcceptedAgentStartLeavesV1(result.snapshot);
    expect(reread.filter((leaf) => leaf.blockId === actionBlockId)).toMatchObject([
      { facts: { agentTarget }, engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } },
    ]);
  });
  it.each(['session.spawn_new', 'execution.run.start'] as const)(
    'freezes the Roles of each known item for %s', async actionId => {
      const session = actionId === 'session.spawn_new';
      const roleIds = ['team_builder', 'team_reviewer'];
      const reference = { kind: 'happier.workflowInput' as const, ref: 'workflowInput:0', label: 'Item' };
      const token = formatInlineReferenceTokenV1(reference);
      const item = { kind: 'item', field: 'value' } as const;
      const literal = (value: import('../json/strictJsonValue.js').JsonValue) => ({ kind: 'literal' as const, value });
      const contract = freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId)));
      if (!contract) throw new Error('Expected the Workflow Action contract');
      const target = session ? {
        executionTarget: literal({ serverId: 'home', machineId: 'machine' }),
        agentTarget: literal(agentTarget),
        directory: literal({ kind: 'path', path: '/project' }),
      } : {
        backendTarget: literal(agentTarget), intent: literal('delegate'), retentionPolicy: literal('ephemeral'),
        runClass: literal('bounded'), ioMode: literal('request_response'),
      };
      for (const roleId of [item, { kind: 'text', input: [item],
        document: { text: `team_${token}`, references: [{ ...reference, token }] } }]) {
        const accepted = await materialize({
          definition: { version: 1, defaults: {}, roles: roleIds.map(id => ({
            roleId: id, name: id, instructions: roleInstructionsFromTextV1(`Instructions for ${id}`),
            engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) },
            runsAs: session ? { kind: 'session' } : { kind: 'background_run', intent: 'delegate' },
          })), inputs: [{ name: 'roles', valueType: 'json', required: true }], blocks: [{
            kind: 'loop', id: 'loop',
            repetition: { kind: 'items', items: { kind: 'input', name: 'roles' }, execution: 'sequential', failurePolicy: 'fail_stop' },
            body: [{ kind: 'action', id: 'start', actionId, input: { ...target, roleId } }],
          }] },
          context: { ...context, inputs: { roles: roleId === item ? roleIds : ['builder', 'reviewer'] } },
          effects: { resolveTargetAvailability: available, readActionContract: async () => contract },
        });
        expect(accepted, accepted.ok ? undefined : JSON.stringify(accepted.error)).toMatchObject({ ok: true });
        if (!accepted.ok) throw new Error(accepted.error.code);
        const snapshot = WorkflowAcceptedSnapshotV1Schema.parse(accepted.snapshot);
        const frozen = snapshot.materializedLeaves.find(leaf => leaf.blockId === 'start')?.inputRoles;
        expect(frozen).toMatchObject(Object.fromEntries(roleIds.map(id => [id, {
          roleId: id, instructions: roleInstructionsFromTextV1(`Instructions for ${id}`),
        }])));
        const starts = await readWorkflowAcceptedAgentStartLeavesV1(snapshot);
        expect(starts.map(start => start.roleId)).toEqual(roleIds);
      }
    },
  );

  it('checks every known item-loop Action engine against current Agent authority', async () => {
    const result = await materialize({ definition: WorkflowDefinitionV1Schema.parse(historicalReviewAndConvergeV1),
      context: { ...context, actionCaller: policyActionContext.actionCaller,
        authorization: { principal: { kind: 'session', sessionId: 'origin' } },
        inputs: { reviewers: ['agent:happier.agent.codex/codex', 'agent:happier.agent.claude/claude']
          .map(engineId => ({ kind: 'engine', engineId })) },
        origin: { kind: 'direct', originSessionId: 'origin' } },
      roleSelection: { defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
        availableAgentTargetKeys: ['agent:happier.agent.codex/codex', 'agent:happier.agent.claude/claude'] },
      effects: { resolveTargetAvailability: available,
        resolveSessionTarget: resolveOriginSessionTarget,
        admitSessionAuthority: admitOriginSessionAuthority,
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        { kind: 'workflow_run_leaf', leaf }, { ...policyContext, roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          allowLists: { v: 1, allowedRoleIds: null, allowedAgentTargetKeys: ['agent:happier.agent.codex/codex'] } }) },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'review',
      cause: { code: 'policy_denied_field', field: 'agentTarget' } } });
  });
  it.each(['explicit', 'default', 'child'] as const)('refuses an originless %s origin-session leaf at admission', async (placement) => {
    const originLeaf = { ...definition.blocks[0], execution: { conversation: { kind: 'origin_session' } } };
    const child = { ...definition, blocks: [originLeaf] };
    const authored = placement === 'child' ? { ...definition, blocks: [{ kind: 'workflow', id: 'nested', workflowRef: 'builtin:child', input: {} }] }
      : placement === 'default' ? { ...definition, defaults: { ...definition.defaults, conversation: { kind: 'origin_session' } } }
        : child;
    const effects = { resolveTargetAvailability: available,
      readWorkflowDefinition: async () => ({ definition: child, sourceKey: 'builtin:child' }) };
    expect(await materialize({ definition: authored, effects })).toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'work' } });
    expect(await materialize({ definition: authored, effects, context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } } }))
      .toMatchObject({ ok: true });
    // Definition authority has no future Run origin to bind yet.
    expect(await materializeWorkflowDefinitionAuthorityV1({ definition: authored, effects, context }))
      .toMatchObject({ ok: true });
  });

  it('refuses a report-only schedule when a saved child now uses an existing Session', async () => {
    const childRef = 'builtin:child';
    const root = { ...definition, blocks: [{ kind: 'workflow', id: 'nested', workflowRef: childRef, input: {} }] };
    const from = (conversation: unknown) => ({ ...definition,
      blocks: [{ ...definition.blocks[0], execution: { conversation } }],
    });
    let child = from({ kind: 'fresh' });
    const origin = { kind: 'direct' as const, originSessionId: 'origin' };
    const admission = { kind: 'trigger' as const, workDepth: 0,
      admitLeaf: async () => ({ ok: true as const, stamped: { workDepth: 1 } }) };
    const readSession = vi.fn(resolveOriginSessionTarget);
    const resolveTargetAvailability = vi.fn<MaterializeWorkflowAcceptedSnapshotV1Input['effects']['resolveTargetAvailability']>(available);
    const claim = (reportOnly?: true) => materialize({ definition: root, admission: { ...admission, ...(reportOnly ? { reportOnly } : {}) },
      context: { ...context, origin }, effects: { resolveTargetAvailability, resolveSessionTarget: readSession,
        readWorkflowDefinition: async () => ({ definition: child, sourceKey: childRef }) } });

    expect(await claim()).toMatchObject({ ok: true });
    expect(resolveTargetAvailability).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ sessionIds: ['origin'] }));
    expect(await claim(true)).toMatchObject({ ok: true, snapshot: { origin, targetSessionIds: [] } });
    expect(resolveTargetAvailability).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ sessionIds: [] }));
    resolveTargetAvailability.mockClear();
    for (const conversation of [
      { kind: 'origin_session' },
      { kind: 'existing_session', machineId: 'machine', sessionId: 'another-session' },
    ]) {
      child = from(conversation);
      expect(await claim(true)).toMatchObject({ ok: false, error: { code: 'session_trigger_project_mismatch' } });
    }
    expect(readSession).not.toHaveBeenCalled();
    expect(resolveTargetAvailability).not.toHaveBeenCalled();
  });

  it('refuses report-only admission after resolving a Session Action input binding', async () => {
    const actionId = ActionIdSchema.parse('session.message.send');
    const actionDef = { version: 1 as const, inputs: [{ name: 'route', valueType: 'json' as const, required: true,
      inputType: { hostType: 'session' as const } }], blocks: [{ kind: 'action' as const, id: 'send', actionId,
      input: { sessionId: { kind: 'input' as const, name: 'route', path: ['id'] }, message: { kind: 'literal' as const, value: 'hello' } } }] };
    const result = await materialize({ definition: actionDef, context: { ...context, inputs: { route: { id: 's1' } },
      origin: { kind: 'direct', originSessionId: 'origin' } }, admission: { kind: 'trigger', workDepth: 0, reportOnly: true,
        admitLeaf: async () => ({ ok: true as const, stamped: { workDepth: 1 } }) }, effects: {
      resolveTargetAvailability: available,
      readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(actionId))),
    } });
    expect(result).toMatchObject({ ok: false, error: { code: 'session_trigger_project_mismatch' } });
  });

  it('retains lexical workspace intent separately from flattened leaf defaults', async () => {
    const workspace = { kind: 'new_worktree', source: { kind: 'workflow' } };
    const result = await materialize({ definition: { ...definition, defaults: { agentTarget, workspace }, blocks: [
      definition.blocks[0], { ...definition.blocks[0], id: 'explicit', execution: { workspace } },
    ] } });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
      { authoredWorkspace: { kind: 'inherit' } }, { authoredWorkspace: workspace },
    ] } });
  });
  it.each(['until', 'evaluate'] as const)('freezes input-bound %s rounds before effects and rejects invalid bounds', async (kind) => {
    const loop = { kind: 'loop', id: 'rounds', body: definition.blocks, repetition: {
      kind, maxIterations: { kind: 'input', name: 'rounds' },
      ...(kind === 'until' ? { stopWhen: { kind: 'exists', value: { kind: 'literal', value: true } } }
        : { history: 'none', evaluator: { ...definition.blocks[0], id: 'judge', result: { kind: 'decision', decisions: ['continue', 'done', 'stuck'] } } }),
    } };
    const authored = { ...definition, inputs: [{ name: 'rounds', valueType: 'number', required: true }], blocks: [loop] };
    const result = await materialize({ definition: authored, context: { ...context, inputs: { rounds: 3 } } });
    expect(result).toMatchObject({ ok: true, snapshot: { definition: { blocks: [{ repetition: { maxIterations: 3 } }] },
      authoredDefinition: { blocks: [{ repetition: { maxIterations: { kind: 'input', name: 'rounds' } } }] } } });
    expect(await materialize({ definition: { ...authored, inputs: [{ name: 'rounds', valueType: 'number', required: false, default: 2 }] } }))
      .toMatchObject({ ok: true, snapshot: { definition: { blocks: [{ repetition: { maxIterations: 2 } }] } } });
    for (const rounds of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      let effect = false;
      expect(await materialize({ definition: authored, context: { ...context, inputs: { rounds } }, effects: {
        resolveTargetAvailability: async () => { effect = true; return true; },
      } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
      expect(effect).toBe(false);
    }
    expect(await materialize({ definition: { ...authored, inputs: [{ name: 'rounds', valueType: 'string', required: true }] },
      context: { ...context, inputs: { rounds: '3' } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });
  it('preserves a cleared ACP mode for frozen execution and authority comparisons', async () => {
    const authored = { ...definition, defaults: { agentTarget, acpSessionModeId: null } };
    const result = await materialize({ definition: authored });
    expect(result).toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ selection: { acpSessionModeId: null } }] } });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.agentStartLeaves[0]?.facts.agentModeId).toBeNull();
    expect(result.snapshot.definition.blocks[0]).toMatchObject({ execution: { acpSessionModeId: null } });
    expect(await materialize({ definition: authored, admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(
      { ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowAgentModeOverride: false }, { kind: 'workflow_run_leaf', leaf }, {
        ...policyContext, baseline: { ...policyContext.baseline, configuration: { ...policyContext.baseline.configuration, agentModeId: 'code' } },
      }) } })).toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'work',
        cause: { code: 'policy_denied_field', field: 'agentModeId' } } });
  });

  it('accepts and replays the published native Action contract rather than substituting today\'s schema', async () => {
    const published = actionSpecToActionDefinitionV1(getActionSpec('session.goal.set'));
    const contract = { inputSchema: published.inputSchema, outputSchema: published.outputSchema ?? {} };
    const authored = { version: 1, blocks: [{ kind: 'action', id: 'goal', actionId: published.id,
      input: { sessionId: { kind: 'literal', value: 'origin' }, objective: { kind: 'literal', value: 'Finish' } } }] };
    const original = await materialize({ definition: authored,
      effects: { resolveTargetAvailability: available, readActionContract: async () => contract } });
    expect(original, JSON.stringify(original)).toMatchObject({ ok: true,
      snapshot: { materializedLeaves: [{ actionInput: { sessionId: 'origin', objective: 'Finish' }, actionContract: contract }] } });
    if (!original.ok) throw new Error(original.error.code);
    const replay = await materialize({ definition: original.snapshot.definition, replay: { snapshot: original.snapshot },
      effects: { resolveTargetAvailability: available, readActionContract: async () => {
        throw new Error('Replay must retain the accepted published contract');
      } } });
    expect(replay, JSON.stringify(replay)).toMatchObject({ ok: true,
      snapshot: { materializedLeaves: original.snapshot.materializedLeaves } });
  });

  it('prepares another round with today\'s round contract, so a Review keeps working after an update', async () => {
    const contract = (output: string) => ({ inputSchema: {}, outputSchema: { type: 'object', properties: { [output]: {} }, additionalProperties: false } });
    const original = await materialize({ definition: { version: 1, blocks: [
      { kind: 'action', id: 'prepare', actionId: 'review.prepare_round', input: { reviewInput: { kind: 'literal', value: { reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: 'Review' } }, reviewRound: { kind: 'literal', value: { reviewId: 'review', roundOrdinal: 1 } } } },
      { kind: 'action', id: 'goal', actionId: 'session.goal.set', input: { sessionId: { kind: 'literal', value: 'origin' }, objective: { kind: 'literal', value: 'Finish' } } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => contract('before') } });
    if (!original.ok) throw new Error(original.error.code);
    const replayed = async (anotherRound: boolean) => {
      const replay = await materialize({ definition: original.snapshot.definition, replay: { snapshot: original.snapshot, anotherRound },
        effects: { resolveTargetAvailability: available, readActionContract: async () => contract('today') } });
      if (!replay.ok) throw new Error(replay.error.code);
      return replay.snapshot.materializedLeaves.map(leaf => leaf.actionContract?.outputSchema);
    };
    const [before, today] = [contract('before').outputSchema, contract('today').outputSchema];
    expect(await replayed(true)).toEqual([today, before]);
    expect(await replayed(false)).toEqual([before, before]);
  });

  it('requires an explicit side-effect opt-in to retry an Action without a retry-safe contract', async () => {
    const published = actionSpecToActionDefinitionV1(getActionSpec('session.goal.set'));
    const contract = { inputSchema: published.inputSchema, outputSchema: published.outputSchema ?? {} };
    const block = { kind: 'action', id: 'goal', actionId: published.id,
      input: { sessionId: { kind: 'literal', value: 'origin' }, objective: { kind: 'literal', value: 'Finish' } } };
    const effects = { resolveTargetAvailability: available, readActionContract: async () => contract };
    await expect(materialize({ definition: { version: 1, blocks: [{ ...block, retry: { maxAttempts: 2 } }] }, effects }))
      .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'goal' } });
    await expect(materialize({ definition: { version: 1, blocks: [
      { ...block, retry: { maxAttempts: 2, allowSideEffects: true } },
    ] }, effects })).resolves.toMatchObject({ ok: true });
  });

  it('requires an explicit side-effect opt-in to admit a Code retry', async () => {
    const block = { kind: 'code', id: 'check', code: 'return { passed: true };', output: { kind: 'json', schema: { type: 'object' } } };
    await expect(materialize({ definition: { version: 1, blocks: [{ ...block, retry: { maxAttempts: 2 } }] } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'check' } });
    await expect(materialize({ definition: { version: 1, blocks: [
      { ...block, retry: { maxAttempts: 2, allowSideEffects: true } },
    ] } })).resolves.toMatchObject({ ok: true });
  });

  it('refuses a native-invalid goal against its published Action contract', async () => {
    const spec = getActionSpec('session.goal.set');
    const published = actionSpecToActionDefinitionV1(spec);
    const input = { sessionId: 'origin', objective: '' };
    expect(spec.inputSchema.safeParse(input).success).toBe(false);
    const result = await materialize({ definition: { version: 1, blocks: [{ kind: 'action', id: 'goal', actionId: published.id,
      input: { sessionId: { kind: 'literal', value: input.sessionId }, objective: { kind: 'literal', value: input.objective } } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => ({
        inputSchema: published.inputSchema, outputSchema: published.outputSchema ?? {},
      }) } });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'goal' } });
  });

  it.each([
    { gate: 'authored', bindField: false, blockPath: '0' },
    { gate: 'frozen', bindField: true, blockPath: 'readiness' },
  ])('identifies an unknown Action input field at the $gate gate', async ({ bindField, blockPath }) => {
    const published = actionSpecToActionDefinitionV1(getActionSpec('projects.readiness.read'));
    await expect(materialize({
      context: { ...context, inputs: { extra: true } },
      definition: { version: 1, inputs: [{ name: 'extra', valueType: 'boolean', required: true }],
        blocks: [{ kind: 'action', id: 'readiness', actionId: published.id,
          input: { serverId: { kind: 'literal', value: 'server-1' }, machineId: { kind: 'literal', value: 'machine-1' },
            projectId: { kind: 'literal', value: 'project-1' }, environments: { kind: 'literal', value: [] },
            unexpectedField: bindField ? { kind: 'input', name: 'extra' } : { kind: 'literal', value: true } } }] },
      effects: {
        resolveTargetAvailability: available,
        readActionContract: async () => ({ inputSchema: published.inputSchema, outputSchema: published.outputSchema ?? {} }),
      },
    })).resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', issues: [
      { code: 'unknown_field', path: `/blocks/${blockPath}/input/unexpectedField` },
    ] } });
  });

  it('validates literal Action payloads even when their JSON contains unresolved-shaped data', async () => {
    const result = await materialize({ definition: { version: 1, blocks: [{ kind: 'action', id: 'goal', actionId: 'session.goal.set',
      input: { objective: { kind: 'literal', value: { kind: 'unresolved' } } } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => ({
        inputSchema: { type: 'object', properties: { objective: { type: 'string' } }, required: ['objective'] }, outputSchema: {},
      }) } });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'goal' } });
  });

  it('preserves a bound root input null as an actual Action selection clear', async () => {
    const result = await materialize({ context: { ...context, inputs: { services: null } },
      definition: { ...definition, inputs: [{ name: 'services', valueType: 'json', required: true }], blocks: [{ kind: 'action', id: 'review', actionId: 'review.start',
        input: { instructions: { kind: 'literal', value: 'Review the changes' }, reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }] }, connectedServices: { kind: 'input', name: 'services' } } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, agentStartLeaves: [{ facts: { connectedServices: null } }],
      snapshot: { materializedLeaves: [{ actionInput: { connectedServices: null } }] } });
  });

  it('admits known Action start authority while leaving dynamic nonauthority payloads for invocation', async () => {
    const result = await materialize({ definition: { ...definition, blocks: [definition.blocks[0], { kind: 'action', id: 'review', actionId: 'review.start',
      input: { reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }] },
        instructions: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] } } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, policyContext) } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, snapshot: { workDepth: 2 }, agentStartLeaves: [{}, { kind: 'action', engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }] });
  });

  it('freezes an explicit Engine arm into the actual native Action invocation input', async () => {
    const explicit = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const result = await materialize({ definition: { ...definition, blocks: [{ kind: 'action', id: 'review', actionId: 'review.start',
      execution: { agentTarget: explicit },
      input: { instructions: { kind: 'literal', value: 'Review the changes' }, reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }] }, modelId: { kind: 'literal', value: 'native-model' } } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, agentStartLeaves: [{ engine: { agentTargetKey: 'agent:happier.agent.claude/claude' } }],
      snapshot: { materializedLeaves: [{ actionInput: { reviewers: [{ kind: 'engine', engineId: 'agent:happier.agent.claude/claude' }] } }] } });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.snapshot.materializedLeaves[0]?.actionInput?.modelId).toBeUndefined();
    expect(result.agentStartLeaves[0]?.facts?.modelSelection).toBeUndefined();
    expect(result.snapshot.materializedLeaves[0]?.actionInput?.reviewers).toEqual([
      { kind: 'engine', engineId: 'agent:happier.agent.claude/claude' },
    ]);
  });

  it('refuses inline input tokens with absent or nondecimal bindings at the token path', async () => {
    for (const opaque of ['1', '-1', '0.5', 'bogus']) {
      const result = await materialize({ definition: { ...definition, blocks: [{ ...definition.blocks[0],
        document: { text: 'Review @analysis', references: [{ kind: 'happier.workflowInput', ref: `workflowInput:${opaque}`, token: '@analysis' }], attachments: [] },
        input: [{ kind: 'literal', value: 'analysis' }],
      }] } });
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', issues: [
        { path: '/blocks/0/document/references/0/ref', code: 'invalid_input', blockId: 'work' },
      ] } });
    }
  });

  it('round-trips inline bindings and refuses a moved producer at the token path', async () => {
    const producer = { ...definition.blocks[0], id: 'analyze' };
    const consumer = { ...definition.blocks[0], document: { text: 'Review @analysis',
      references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '@analysis' }], attachments: [] },
      input: [{ kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] }] };
    const result = await materialize({ definition: JSON.parse(JSON.stringify({ ...definition, blocks: [producer, consumer] })) });
    expect(result).toMatchObject({ ok: true, snapshot: { definition: { blocks: [
      { id: 'analyze' }, { document: consumer.document, input: consumer.input },
    ] } } });
    const moved = await materialize({ definition: { ...definition, blocks: [consumer, producer] } });
    expect(moved).toMatchObject({ ok: false, error: { code: 'invalid_input', issues: expect.arrayContaining([
      { path: '/blocks/0/document/references/0/ref', code: 'invalid_reference_scope', blockId: 'work', severity: 'error', message: expect.any(String) },
    ]) } });
  });

  it('applies the canonical 64 mention bound to inline tokens without a second Workflow limit', async () => {
    const references = Array.from({ length: 64 }, (_, index) => ({ kind: 'happier.workflowInput', ref: `workflowInput:${index}`, token: `@input${index}` }));
    const block = { ...definition.blocks[0], document: { text: references.map((entry) => entry.token).join(' '), references, attachments: [] },
      input: references.map((_entry, index) => ({ kind: 'literal', value: index })) };
    expect(await materialize({ definition: { ...definition, blocks: [block] } })).toMatchObject({ ok: true });
    expect(await materialize({ definition: { ...definition, blocks: [{ ...block, document: {
      ...block.document, references: [...references, { kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '@input0' }],
    } }] } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('admits reused Sessions without an Engine but refuses detached Agent creation without one', async () => {
    for (const conversation of [{ kind: 'origin_session' as const }, { kind: 'existing_session' as const, sessionId: 'existing', machineId: 'machine' }]) {
      expect(await materialize({ definition: { ...definition, defaults: { conversation } },
        context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } } }))
        .toMatchObject({ ok: true, agentStartLeaves: [], snapshot: { materializedLeaves: [{ executionTarget: { kind: 'session' } }] } });
    }
    expect(await materialize({ definition: { ...definition, defaults: {} }, context: { ...context, executionTarget: { kind: 'detached_run' } } }))
      .toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'work' } });
  });

  it('refuses malformed inline role overrides with their canonical input path', async () => {
    const result = await materialize({ roleOverrides: [{ roleId: 'custom' }, { roleId: 'custom' }] });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input', issues: [{ path: '/roleOverrides/1/roleId', code: 'invalid_input' }] } });
  });

  it('requires the frozen origin for context in root or nested definitions before any effect', async () => {
    const contextual = { ...definition, blocks: [{ ...definition.blocks[0], input: [{ kind: 'session_context', recentTurns: 0 }] }] };
    expect(await materialize({ definition: contextual })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await materialize({ definition: contextual, context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } } })).toMatchObject({ ok: true });
    const nested = { ...definition, blocks: [{ kind: 'workflow', id: 'nested', workflowRef: 'builtin:nested', input: {} }] };
    expect(await materialize({ definition: nested, effects: { resolveTargetAvailability: available,
      readWorkflowDefinition: async () => ({ definition: contextual, sourceKey: 'builtin:nested' }) } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });
  it('keeps opaque literal data independent of origin binding', async () => {
    expect(await materialize({ definition: { ...definition, blocks: [{ ...definition.blocks[0],
      input: [{ kind: 'literal', value: { kind: 'session_context', recentTurns: 1 } }] }] } })).toMatchObject({ ok: true });
  });
  it('keeps an authored Preset clear when the Workflow selects a Role', async () => {
    const role = { name: 'Custom', instructions: roleInstructionsFromTextV1('Work'), engine: { agentTargetKey: 'agent:happier.agent.codex/codex' },
      runsAs: { kind: 'session' as const }, workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, enabled: true };
    const result = await materialize({ definition: { ...definition, defaults: { roleId: 'custom', profileId: null } },
      roleSelection: { settingsRoles: { custom: role } },
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf },
        { ...policyContext, roles: facts.role ? { custom: facts.role } : {} }) } });
    expect(result).toMatchObject({ ok: true, agentStartLeaves: [{ facts: { profileId: null } }] });
  });

  it('freezes an explicit origin Session binding and refuses the same binding without an origin', async () => {
    const authored = { version: 1, blocks: [{ kind: 'action', id: 'goal', actionId: 'session.goal.set',
      input: { objective: { kind: 'literal', value: 'Finish' }, sessionId: { kind: 'origin_session_id' } } }] };
    const spec = getActionSpec('session.goal.set');
    const authoringEffects = { resolveTargetAvailability: available, readActionContract: async () => ({
      inputSchema: StrictJsonValueSchema.parse(zodSchemaToJsonSchemaObject(spec.inputSchema, { target: 'draft-7' })),
      outputSchema: {},
    }) };
    expect(await materializeWorkflowDefinitionAuthorityV1({ definition: authored, context, effects: authoringEffects }))
      .toMatchObject({ ok: true, materializedLeaves: [{ actionInput: { objective: 'Finish', sessionId: { kind: 'unresolved' } } }] });
    const effects = { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) };
    expect(await materialize({ definition: authored, context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } }, effects }))
      .toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ actionInput: { objective: 'Finish', sessionId: 'origin' } }] } });
    expect(await materialize({ definition: authored, effects })).toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'goal' } });
    const implicit = { version: 1, blocks: [{ ...authored.blocks[0], input: { objective: { kind: 'literal', value: 'Finish' } } }] };
    expect(await materialize({ definition: implicit, context: { ...context, origin: { kind: 'direct', originSessionId: 'origin' } }, effects }))
      .toMatchObject({ ok: true, snapshot: { materializedLeaves: [{ actionInput: { objective: 'Finish' } }] } });
  });

  it('preserves explicit null clears for authority comparisons instead of inheriting caller selections', async () => {
    const result = await materialize({ definition: { ...definition, defaults: { agentTarget, connectedServices: null } },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1({ ...DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, allowConnectedServicesOverride: false },
        { kind: 'workflow_run_leaf', leaf }, { ...policyContext, baseline: { ...policyContext.baseline,
          configuration: { ...policyContext.baseline.configuration, connectedServices: { v: 2, bindingsByServiceId: {} } } } }) } });
    expect(result).toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'work',
      cause: { code: 'policy_denied_field', field: 'connectedServices' } } });
    const user = await materialize({ definition: { ...definition, defaults: { agentTarget, connectedServices: null } } });
    expect(user).toMatchObject({ ok: true, agentStartLeaves: [{ facts: { connectedServices: null } }] });
  });

  it('keeps resolved roles paired with their definition when root and child ids collide', async () => {
    const pin = (instructions: string) => ({ roleId: 'custom', name: 'Custom', instructions: roleInstructionsFromTextV1(instructions), runsAs: { kind: 'session' as const },
      engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } });
    const child = { ...definition, defaults: { roleId: 'custom' }, roles: [pin('child')] };
    const admittedInstructions: string[] = [];
    const result = await materialize({ definition: { ...definition, defaults: { roleId: 'custom' }, roles: [pin('root')],
      blocks: [definition.blocks[0], { kind: 'workflow', id: 'child', workflowRef: 'builtin:child', input: {} }] },
      effects: { resolveTargetAvailability: available, readWorkflowDefinition: async () => ({ definition: child, sourceKey: 'builtin:child' }) },
      admission: { kind: 'agent', admitLeaf: async (leaf, facts) => {
        admittedInstructions.push(facts.role ? readRoleInlineInstructionsV1(facts.role.instructions) : 'missing');
        return admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, { ...policyContext,
          roles: facts.role ? { custom: facts.role } : {} });
      } },
    });
    expect(result.ok).toBe(true);
    expect(admittedInstructions).toEqual(['root', 'child']);
  });

  it('refuses a saved Review whose reviewer is a task Role before freezing it', async () => {
    const roleId = 'task_reviewer';
    const result = await materialize({
      definition: { ...definition, blocks: [{ kind: 'action', id: 'review', actionId: 'review.start',
        input: { instructions: { kind: 'literal', value: 'Review the changes' },
          reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: buildBackendTargetKeyV2(agentTarget), roleId }] } } }] },
      roleSelection: { settingsRoles: { [roleId]: { name: 'Task reviewer', enabled: true, workspaceWrites: 'deny',
        secondOpinion: 'off', instructions: roleInstructionsFromTextV1('Report the adjudication'),
        runsAs: { kind: 'background_run', intent: 'task' } } } },
      effects: { resolveTargetAvailability: available,
        readActionContract: async () => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec('review.start'))) },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'role_runs_as_mismatch', roleId, blockId: 'review' } });
  });

  it('checks run-machine availability of the actual Action Agent targets', async () => {
    const result = await materialize({ definition: { ...definition, blocks: [{ kind: 'action', id: 'review', actionId: 'review.start',
      input: { instructions: { kind: 'literal', value: 'Review the changes' }, reviewers: { kind: 'literal', value: [{ kind: 'engine', engineId: 'agent:happier.agent.claude/claude' }] } } }] },
      effects: { readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }),
        resolveTargetAvailability: async (leaf) => leaf.selection.agentTarget?.identity.localId !== 'claude' } });
    expect(result).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'review' } });
  });

  it.each([
    ['the Fix step itself', 'review.apply', undefined, undefined, undefined, 'default'],
    ['a Fix step that declares read-only', 'review.apply', undefined, undefined, 'read-only', 'read-only'],
    ['a review that fixes', 'review.start', { kind: 'literal', value: 'fix' }, undefined, undefined, 'default'],
    ['a review that only reports', 'review.start', { kind: 'literal', value: 'report' }, undefined, undefined, 'read-only'],
    ['a review without the choice', 'review.start', undefined, undefined, undefined, 'read-only'],
    ['fix chosen in an input', 'review.start', { kind: 'input', name: 'then' }, 'fix', undefined, 'default'],
    ['report chosen in an input', 'review.start', { kind: 'input', name: 'then' }, 'report', undefined, 'read-only'],
    ['report as the input default', 'review.start', { kind: 'input', name: 'then' }, undefined, undefined, 'read-only'],
    ['a choice an earlier step makes', 'review.start', { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
      undefined, undefined, 'default'],
  ] as const)('gives the Run the permission of %s, beside a read-only reviewer', async (_name, actionId, then, chosen, declared, expected) => {
    const child = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
      inputs: [{ name: 'then', valueType: 'string', required: false, default: 'report' }],
      blocks: [
        { ...definition.blocks[0]!, execution: { agentTarget, permissionMode: 'read-only' } },
        { kind: 'action', id: 'review', actionId, ...(declared ? { execution: { permissionMode: declared } } : {}), input: actionId === 'review.apply'
          ? { reviewId: { kind: 'literal', value: 'review' }, sessionId: { kind: 'literal', value: 'origin' } }
          : { instructions: { kind: 'literal', value: 'Review once' }, reviewers: { kind: 'literal', value: [
            { kind: 'engine', engineId: 'agent:happier.agent.codex/codex' }, { kind: 'engine', engineId: 'agent:happier.agent.claude/claude' },
          ] }, ...(then ? { then } : {}) } },
      ] });
    const parent = { version: 1, defaults: {}, blocks: [{ kind: 'workflow', id: 'nested', workflowRef: 'builtin:child',
      input: chosen ? { then: { kind: 'literal', value: chosen } } : {} }] };
    for (const source of ['direct', 'nested'] as const) {
      const result = await materialize({
        definition: source === 'direct' ? child : parent,
        context: { ...context, inputs: source === 'direct' && chosen ? { then: chosen } : {} },
        effects: { resolveTargetAvailability: available, resolveSessionTarget: resolveOriginSessionTarget,
          readWorkflowDefinition: async () => ({ definition: child, sourceKey: 'builtin:child' }),
          readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      });
      expect(result, result.ok ? undefined : JSON.stringify(result.error)).toMatchObject({ ok: true, snapshot: {
        authorization: { admittedPermissionCeiling: expected },
        materializedLeaves: expect.arrayContaining([expect.objectContaining({ blockId: 'work',
          selection: expect.objectContaining({ permissionMode: 'read-only' }) })]) } });
    }
  });

  it('refuses an Agent-started Wait-only run without inventing an admission leaf', async () => {
    const result = await materialize({ definition: { version: 1, blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Choose', references: [], attachments: [] } }] },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, policyContext) },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'target_unavailable' } });
  });

  it('checks every bound Review fan-out target instead of replacing it with Workflow defaults', async () => {
    const result = await materialize({ definition: { ...definition, blocks: [{ kind: 'action', id: 'review', actionId: 'review.start',
      input: {
        instructions: { kind: 'literal', value: 'Review the changes' },
        reviewRound: { kind: 'literal', value: { reviewId: 'retained-review', roundOrdinal: 1 } },
        reviewers: { kind: 'literal', value: [
          { kind: 'engine', engineId: 'agent:happier.agent.codex/codex' },
          { kind: 'engine', engineId: 'agent:happier.agent.claude/claude' },
        ] },
      } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
        ...policyContext, allowLists: { v: 1, allowedRoleIds: null, allowedAgentTargetKeys: ['agent:happier.agent.codex/codex'] },
      }) } });
    expect(result).toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'review',
      cause: { code: 'policy_denied_field', field: 'agentTarget' } } });
  });

  it('retains a known Action fan-out member beside its future selection across accepted snapshot reads', async () => {
    const result = await materialize({ definition: { ...definition, blocks: [definition.blocks[0],
      { kind: 'action', id: 'review', actionId: 'review.start', input: {
        reviewRound: { kind: 'literal', value: { reviewId: 'retained-round', roundOrdinal: 1 } },
        instructions: { kind: 'literal', value: 'Review the changes' }, reviewers: { kind: 'list', items: [
          { kind: 'literal', value: { kind: 'engine', engineId: 'agent:happier.agent.codex/codex' } },
          { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
        ] },
      } }] }, effects: { resolveTargetAvailability: available,
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        readWorkflowRunLeafStartRequestV1(leaf), { ...policyContext,
          allowLists: { v: 1, allowedRoleIds: null, allowedAgentTargetKeys: ['agent:happier.agent.codex/codex'] },
        }) },
    });
    expect(result).toMatchObject({ ok: true, snapshot: { workDepth: 2 } });
    if (!result.ok) throw new Error(result.error.code);
    const expected = [
      { kind: 'workflow_run_leaf', leaf: { engine: { agentTargetKey: 'agent:happier.agent.codex/codex' }, facts: { agentTarget } } },
      { kind: 'workflow_run_leaf', selection: 'deferred', leaf: { facts: { agentTarget: { kind: 'unresolved' } } } },
    ];
    expect(result.agentStartLeaves.filter(leaf => leaf.blockId === 'review').map(readWorkflowRunLeafStartRequestV1)).toMatchObject(expected);
    expect((await readWorkflowAcceptedAgentStartLeavesV1(result.snapshot)).filter(leaf => leaf.blockId === 'review')
      .map(readWorkflowRunLeafStartRequestV1)).toMatchObject(expected);
  });

  it.each(['action', 'defaults'] as const)('preserves the known %s permission ceiling while a human Action target remains deferred', async (source) => {
    const options: Partial<MaterializeWorkflowAcceptedSnapshotV1Input> = {
      definition: { version: 1, ...(source === 'defaults' ? { defaults: { permissionMode: 'yolo' } } : {}), blocks: [
        { kind: 'wait', id: 'target', document: { text: 'Choose the Agent', references: [], attachments: [] } },
        { kind: 'action', id: 'start', actionId: 'execution.run.start', input: {
          backendTarget: { kind: 'result', producer: { blockId: 'target', scope: { kind: 'current' } }, path: [] },
          intent: { kind: 'literal', value: 'delegate' },
          retentionPolicy: { kind: 'literal', value: 'ephemeral' }, runClass: { kind: 'literal', value: 'bounded' },
          ioMode: { kind: 'literal', value: 'request_response' },
          ...(source === 'action' ? { permissionMode: { kind: 'literal', value: 'yolo' } } : {}),
        } },
      ] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
    };
    expect(await materialize(options)).toMatchObject({ ok: true, snapshot: { authorization: { admittedPermissionCeiling: 'yolo' } },
      agentStartLeaves: [{ kind: 'action', facts: { agentTarget: { kind: 'unresolved' }, permissionMode: 'yolo' } }] });
    expect(await materialize({ ...options, admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(
      DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), { ...policyContext, callerPermissionCeiling: 'default' }) } }))
      .toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'start' } });
  });

  it.each(['action', 'defaults'] as const)('preserves the known %s Session spawn ceiling while its Agent target remains deferred', async (source) => {
    const input = {
      executionTarget: { kind: 'literal', value: { serverId: 'server', machineId: 'machine' } },
      directory: { kind: 'literal', value: { kind: 'path', path: '/project' } },
      agentTarget: { kind: 'result', producer: { blockId: 'target', scope: { kind: 'current' } }, path: [] },
      ...(source === 'action' ? { permissionMode: { kind: 'literal', value: 'yolo' } } : {}),
    };
    const options: Partial<MaterializeWorkflowAcceptedSnapshotV1Input> = {
      definition: { version: 1, ...(source === 'defaults' ? { defaults: { permissionMode: 'yolo' } } : {}), blocks: [
        { kind: 'wait', id: 'target', document: { text: 'Choose the Agent', references: [], attachments: [] } },
        { kind: 'action', id: 'spawn', actionId: 'session.spawn_new', input },
      ] }, effects: { resolveTargetAvailability: available,
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
    };
    expect(await materialize(options)).toMatchObject({ ok: true, snapshot: { authorization: { admittedPermissionCeiling: 'yolo' } },
      agentStartLeaves: [{ kind: 'action', facts: { agentTarget: { kind: 'unresolved' },
        machineId: 'machine', directory: '/project', permissionMode: 'yolo' } }] });
    expect(await materialize({ ...options, admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(
      DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), { ...policyContext, callerPermissionCeiling: 'default' }) } }))
      .toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'spawn' } });
    expect(await materialize({ ...options, definition: { version: 1, blocks: [
      { kind: 'wait', id: 'target', document: { text: 'Choose the Agent', references: [], attachments: [] } },
      { kind: 'action', id: 'spawn', actionId: 'session.spawn_new', input: {
        ...input, permissionMode: { kind: 'literal', value: 'not-a-permission-mode' },
      } },
    ] } })).toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'spawn' } });
  });

  it('preserves known Session spawn authority while its directory remains deferred', async () => {
    const options: Partial<MaterializeWorkflowAcceptedSnapshotV1Input> = {
      definition: { version: 1, blocks: [
        { kind: 'wait', id: 'directory', document: { text: 'Choose a directory', references: [], attachments: [] } },
        { kind: 'action', id: 'spawn', actionId: 'session.spawn_new', input: {
          executionTarget: { kind: 'literal', value: { serverId: 'server', machineId: 'machine' } },
          directory: { kind: 'result', producer: { blockId: 'directory', scope: { kind: 'current' } }, path: [] },
          agentTarget: { kind: 'literal', value: agentTarget }, permissionMode: { kind: 'literal', value: 'yolo' },
        } },
      ] }, effects: { resolveTargetAvailability: async (leaf) => leaf.actionId !== undefined || leaf.executionTarget.kind === 'session',
        readActionContract: async () => ({ inputSchema: { type: 'object' }, outputSchema: {} }) },
    };
    expect(await materialize(options)).toMatchObject({ ok: true, snapshot: { authorization: { admittedPermissionCeiling: 'yolo' } },
      agentStartLeaves: [{ kind: 'action', runsAs: { kind: 'session' }, facts: { agentTarget,
        machineId: 'machine', directory: { kind: 'unresolved' }, permissionMode: 'yolo' } }] });
    expect(await materialize({ ...options, admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(
      DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, readWorkflowRunLeafStartRequestV1(leaf), { ...policyContext, callerPermissionCeiling: 'default' }) } }))
      .toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'spawn' } });
  });

  it('freezes inline override engine, profile permission, instructions and stamped depth before sealing', async () => {
    // Use the canonical Role editor target key when the Preset tests exact target defaults.
    const codexKey = buildBackendTargetKeyV2(agentTarget);
    const claudeKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
    const role = { roleId: 'custom', name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review carefully'), runsAs: { kind: 'session' as const },
      engine: { agentTargetKey: codexKey }, workspaceWrites: 'allow' as const, secondOpinion: 'off' as const, enabled: true };
    const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'profile', name: 'Profile', createdAt: 0, updatedAt: 0,
      defaultPermissionModeByTargetKey: { [codexKey]: 'yolo' } });
    const result = await materialize({ definition: { ...definition, defaults: { roleId: 'custom', profileId: 'profile' }, roles: [{ roleId: 'custom', engine: { agentTargetKey: claudeKey } }] },
      roleSelection: { settingsRoles: { custom: role } },
      roleOverrides: [{ roleId: 'custom', engine: { agentTargetKey: codexKey, modelId: 'override' } }],
      effects: { resolveTargetAvailability: available, readLaunchProfile: async () => profile },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, { ...policyContext, roles: { custom: role } }) },
    });
    expect(result, result.ok ? undefined : JSON.stringify(result.error)).toMatchObject({ ok: true, snapshot: { workDepth: 2, authorization: { admittedPermissionCeiling: 'yolo' },
      materializedLeaves: [{ role: { name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review carefully'), changedAt: 'run' } }] } });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.snapshot.definition.blocks[0]).toMatchObject({ execution: { agentTarget, permissionMode: 'yolo', modelSelection: { ref: { modelId: 'override' } } } });
    role.instructions = roleInstructionsFromTextV1('Changed after admission');
    expect(result.snapshot.materializedLeaves[0]?.role?.instructions).toEqual(roleInstructionsFromTextV1('Review carefully'));
  });

  it('validates each distinct child once and derives the ceiling and policy from its materialized leaves', async () => {
    const child = { ...definition, defaults: { agentTarget, permissionMode: 'yolo' }, blocks: [{ ...definition.blocks[0], id: 'child' }] };
    const reads: string[] = [];
    const result = await materialize({ definition: { version: 1, defaults: {}, blocks: [
      { kind: 'workflow', id: 'a', workflowRef: 'builtin:child', input: {} },
      { kind: 'workflow', id: 'b', workflowRef: 'builtin:child', input: {} },
    ] }, effects: { resolveTargetAvailability: available, readWorkflowDefinition: async (ref) => { reads.push(ref.kind); return { definition: child, sourceKey: 'builtin:child' }; } },
      admission: { kind: 'agent', admitLeaf: async (leaf) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, { ...policyContext, callerPermissionCeiling: 'default' }) },
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'definition_exceeds_authority', blockId: 'child',
      cause: { code: 'permission_exceeds_ceiling' } } });
    expect(reads).toEqual(['builtin']);
  });

  it('refuses unavailable engines and Actions with the exact block and never calls admission for a user', async () => {
    expect(await materialize({ effects: { resolveTargetAvailability: async () => false } })).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'work' } });
    expect(await materialize({ definition: { version: 1, blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Done' } } }] },
      effects: { resolveTargetAvailability: available, readActionContract: async () => null } })).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'notify' } });
    expect(await materialize()).toMatchObject({ ok: true, snapshot: { workDepth: 0 } });
  });

  it('preserves a frozen trigger cause depth and refuses a leaf at the owner depth limit', async () => {
    const triggered = { ...context, source: { kind: 'automation' as const, automationId: 'automation' } };
    const run = (workDepth: number) => materialize({ context: triggered, admission: { kind: 'trigger', workDepth,
      admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, { ...policyContext,
        caller: { kind: 'originless', runId: 'run', runDepth: workDepth }, callerPermissionCeiling: facts.permissionCeiling }) } });
    expect(await run(3)).toMatchObject({ ok: true, snapshot: { workDepth: 3 } });
    expect(await run(4)).toMatchObject({ ok: false, error: { code: 'work_depth_exceeded', blockId: 'work' } });
  });

  it('refuses cyclic children and semantically invalid child programs before admission', async () => {
    const nested = { version: 1, blocks: [{ kind: 'workflow', id: 'nested', workflowRef: 'builtin:child', input: {} }] };
    expect(await materialize({ definition: nested, effects: { resolveTargetAvailability: available,
      readWorkflowDefinition: async () => ({ definition: nested, sourceKey: 'builtin:child' }) } })).toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'nested' } });
    expect(await materialize({ definition: nested, effects: { resolveTargetAvailability: available,
      readWorkflowDefinition: async () => ({ definition: { ...definition, finalOutput: { kind: 'result', producer: { blockId: 'missing', scope: { kind: 'current' } }, path: [] } }, sourceKey: 'builtin:child' }) } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('refuses detached nonportable Launch Profiles rather than silently dropping authored behavior', async () => {
    const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'profile', name: 'Profile', createdAt: 0, updatedAt: 0,
      extraEnvironmentVariables: [{ name: 'CUSTOM', value: 'value' }] });
    expect(await materialize({ definition: { ...definition, defaults: { agentTarget, profileId: 'profile' } },
      context: { ...context, executionTarget: { kind: 'detached_run' } },
      effects: { resolveTargetAvailability: available, readLaunchProfile: async () => profile } })).toMatchObject({ ok: false, error: { code: 'target_unavailable', blockId: 'work' } });
  });

  it('W5-BE-08: memoizes resolveSessionTarget per admission pass when the same Session address is bound across defaults, authority, and steps', async () => {
    let resolveSessionTargetCalls = 0;
    const authored = {
      version: 1,
      inputs: [
        { name: 'targetSession', valueType: 'json', required: true, inputType: { hostType: 'session' } },
      ],
      defaults: { conversation: { kind: 'input', name: 'targetSession' } },
      blocks: [
        { kind: 'step', id: 'first', document: { text: 'First', references: [], attachments: [] } },
        { kind: 'step', id: 'second', document: { text: 'Second', references: [], attachments: [] } },
      ],
    };
    const result = await materialize({
      definition: authored,
      context: {
        ...context,
        inputs: { targetSession: originSessionTarget.address },
        origin: { kind: 'direct', originSessionId: 'origin' },
      },
      effects: {
        resolveTargetAvailability: available,
        resolveSessionTarget: async (value) => {
          resolveSessionTargetCalls += 1;
          return resolveOriginSessionTarget(value);
        },
        admitSessionAuthority: admitOriginSessionAuthority,
      },
    });
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      snapshot: {
        materializedLeaves: [
          { blockId: 'first', selection: { conversation: { kind: 'existing_session', sessionId: 'origin', machineId: 'machine' } } },
          { blockId: 'second', selection: { conversation: { kind: 'existing_session', sessionId: 'origin', machineId: 'machine' } } },
        ],
      },
    });
    expect(resolveSessionTargetCalls).toBe(1);
  });
});


it('reuses already-frozen normalized actionContract schemas without structuredClone', async () => {
  const actionContract = freezeWorkflowActionContractV1(
    actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse('session.message.send'))),
  )!;
  const actionDef = {
    version: 1 as const,
    defaults: { agentTarget },
    blocks: [
      {
        kind: 'action' as const,
        id: 'notify',
        actionId: 'session.message.send',
        input: {
          sessionId: { kind: 'literal' as const, value: 's1' },
          message: { kind: 'literal' as const, value: 'hi' },
        },
      },
    ],
  };
  const cloneSpy = vi.spyOn(globalThis, 'structuredClone');
  try {
    const result = await materializeWorkflowAcceptedSnapshotV1({
      definition: actionDef,
      admission: { kind: 'user' },
      context,
      effects: {
        resolveTargetAvailability: available,
        readActionContract: async () => actionContract,
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const leaf = result.snapshot.materializedLeaves.find((l) => l.blockId === 'notify');
    expect(leaf?.actionContract?.inputSchema).toBe(actionContract.inputSchema);
    expect(cloneSpy.mock.calls.some(([arg]) => arg !== null && typeof arg === 'object' && 'inputSchema' in arg)).toBe(false);
  } finally {
    cloneSpy.mockRestore();
  }
});

it.each([2, 9])('stores equal Action schemas once in a %i-step program and opens them for replay', async stepCount => {
  const {
    openWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1,
    parseWorkflowStoredContentEnvelopeV1,
  } = await import('./workflowStoredContentV1.js');
  const { SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('../actions/actionIds.js');
  const spawn = freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(SESSION_SPAWN_NEW_ACTION_ID_V1)))!;
  const source = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {},
    blocks: [{ kind: 'action', id: 'spawn', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
      input: { directory: { kind: 'literal', value: { kind: 'path', path: '/project' } },
        executionTarget: { kind: 'literal', value: { serverId: 'server', machineId: 'machine' } },
        agentTarget: { kind: 'literal', value: agentTarget } } },
    ...Array.from({ length: stepCount - 1 }, (_, index) => ({
      kind: 'action', id: `use-${index}`, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
      input: { directory: { kind: 'literal', value: { kind: 'path', path: '/project' } },
        executionTarget: { kind: 'literal', value: { serverId: 'server', machineId: 'machine' } },
        agentTarget: { kind: 'literal', value: agentTarget },
        title: { kind: 'result', producer: { blockId: 'spawn', scope: { kind: 'current' } }, path: ['sessionId'] } },
    }))],
  });
  const result = await materializeWorkflowAcceptedSnapshotV1({ definition: source, context, admission: { kind: 'user' },
    effects: { resolveTargetAvailability: available, readActionContract: async () => spawn },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  const binding = { v: 1 as const, purpose: 'accepted_snapshot' as const, accountId: 'owner', runId: 'run' };
  const acceptedEnvelope = sealWorkflowRunAcceptedEnvelopesV1({ ...binding, mode: 'plain', acceptedSnapshot: result.snapshot }).acceptedEnvelope;
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ binding, mode: 'plain',
    envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
  expect(opened).toEqual({ kind: 'available', content: result.snapshot });
  // Each Action contributes the same large input schema. The nine-step payload
  // should still hold one copy, alongside the authored program and bindings.
  const schemaBytes = Buffer.byteLength(JSON.stringify(spawn.inputSchema));
  expect(schemaBytes).toBeGreaterThan(0);
  expect(Buffer.byteLength(acceptedEnvelope)).toBeLessThan(2 * schemaBytes);
});

it('uses the admitted plugin contract on replay after the plugin publishes a different schema', async () => {
  const {
    openWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1,
    parseWorkflowStoredContentEnvelopeV1,
  } = await import('./workflowStoredContentV1.js');
  const actionId = 'example.preview/actions/link';
  const schema = { type: 'string', const: 'admitted' };
  const admittedContract = {
    inputSchema: { type: 'object', properties: { value: schema }, required: ['value'], additionalProperties: false },
    outputSchema: schema,
    secretInputPaths: [],
  };
  const source = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {},
    blocks: ['first', 'second'].map(id => ({
      kind: 'action', id, actionId, input: { value: { kind: 'literal', value: 'admitted' } },
    })),
  });
  const result = await materializeWorkflowAcceptedSnapshotV1({ definition: source, context, admission: { kind: 'user' },
    effects: { resolveTargetAvailability: available, readActionContract: async () => admittedContract },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  const binding = { v: 1 as const, purpose: 'accepted_snapshot' as const, accountId: 'owner', runId: 'run' };
  const mode = { mode: 'e2ee' as const, runDataKey: new Uint8Array(32).fill(1), randomBytes: (length: number) => new Uint8Array(length).fill(2) };
  const { acceptedEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ ...binding, ...mode, acceptedSnapshot: result.snapshot });
  const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...mode, binding,
    envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
  if (opened.kind !== 'available') throw new Error(opened.kind);

  const changed = { type: 'number' };
  const effects = { resolveTargetAvailability: available, readActionContract: async () => ({
    inputSchema: { ...admittedContract.inputSchema, properties: { value: changed } }, outputSchema: changed,
  }) };
  const replay = await materializeWorkflowAcceptedSnapshotV1({
    definition: opened.content.definition, context, admission: { kind: 'user' }, replay: { snapshot: opened.content }, effects,
  });
  expect(replay).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
    { actionId, actionInput: { value: 'admitted' }, actionContract: admittedContract },
    { actionId, actionInput: { value: 'admitted' }, actionContract: admittedContract },
  ] } });
  await expect(materializeWorkflowAcceptedSnapshotV1({ definition: source, context, admission: { kind: 'user' }, effects }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input', blockId: 'first' } });
});
