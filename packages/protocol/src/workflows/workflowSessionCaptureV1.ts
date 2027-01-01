import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { ActionSessionAddressV1Schema } from '../actions/sessionAddressV1.js';
import { projectPortableSessionSetupV1 } from '../artifacts/portableStartArtifactsV1.js';
import { buildBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SessionSetupBodyV1Schema } from '../sessions/creation/sessionSetupBodyV1.js';
import { z } from '../zodRuntimePolicy.js';
import { expandWorkflowCaptureDependenciesV1, projectWorkflowCaptureBlocksV1, workflowCaptureStepBlockIdV1,
  type WorkflowCaptureGraphStepV1 } from './workflowCaptureGraphV1.js';
import { WorkflowDefinitionTitleV1Schema } from './workflowDefinitionTitleV1.js';
import { WorkflowInputNameSchema } from './workflowReferenceV1.js';
import {
  WorkflowSessionCaptureItemIdV1Schema, WorkflowSessionCaptureItemKindV1Schema,
  WorkflowSessionCapturePrivateInputKindV1Schema, WorkflowSessionCaptureProvenanceV1Schema,
  type WorkflowSessionCaptureSourcesV1,
} from './workflowSessionCaptureSourcesV1.js';
import { WorkflowDefinitionV1Schema, type WorkflowInputDefinition } from './workflowV1.js';

const roleSchema = lazyZodSchema(() => z.enum(['input', 'step', 'exclude']));
const itemIds = () => z.array(WorkflowSessionCaptureItemIdV1Schema);
const sessionSource = () => ({ kind: z.literal('session'), session: ActionSessionAddressV1Schema });
const choiceSchema = lazyZodSchema(() => z.strictObject({
  id: WorkflowSessionCaptureItemIdV1Schema,
  role: roleSchema,
  dependsOnIds: z.optional(itemIds()),
  instruction: z.optional(z.string()),
}));
export const WorkflowSessionCaptureRequestV1Schema = lazyZodSchema(() => z.union([
  z.strictObject(sessionSource()),
  z.strictObject({
    ...sessionSource(),
    itemIds: itemIds().check(z.minLength(1), z.refine(ids => new Set(ids).size === ids.length)),
    name: WorkflowDefinitionTitleV1Schema,
    choices: z.optional(z.array(choiceSchema).check(z.refine(choices => new Set(choices.map(choice => choice.id)).size === choices.length))),
  }),
]));
export type WorkflowSessionCaptureRequestV1 = z.infer<typeof WorkflowSessionCaptureRequestV1Schema>;

const unresolvedSchema = lazyZodSchema(() => z.strictObject({
  id: z.optional(WorkflowSessionCaptureItemIdV1Schema),
  reason: z.union([WorkflowSessionCapturePrivateInputKindV1Schema,
    z.enum(['agent_required', 'missing_dependency', 'dependency_cycle', 'no_steps', 'instruction_required'])]),
  dependencyId: z.optional(WorkflowSessionCaptureItemIdV1Schema),
  inputName: z.optional(WorkflowInputNameSchema),
}));
export const WorkflowSessionCaptureResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  kind: z.literal('session'),
  status: z.enum(['ready', 'needs_review']),
  name: WorkflowDefinitionTitleV1Schema,
  definition: z.nullable(WorkflowDefinitionV1Schema),
  steps: z.array(z.strictObject({
    id: WorkflowSessionCaptureItemIdV1Schema,
    kind: WorkflowSessionCaptureItemKindV1Schema,
    role: roleSchema, text: z.string(), dependsOnIds: itemIds(),
    instruction: z.optional(z.string()),
    inputName: z.optional(WorkflowInputNameSchema), participantInputName: z.optional(WorkflowInputNameSchema),
    blockId: z.optional(z.string()),
  })),
  inputs: z.record(z.string(), StrictJsonValueSchema),
  unresolved: z.array(unresolvedSchema),
  provenance: WorkflowSessionCaptureProvenanceV1Schema,
}).check(z.refine(value => value.status === 'ready'
  ? value.definition !== null && value.unresolved.length === 0 : value.unresolved.length > 0))));
export type WorkflowSessionCaptureResultV1 = z.infer<typeof WorkflowSessionCaptureResultV1Schema>;

type DraftRequest = Extract<WorkflowSessionCaptureRequestV1, { itemIds: string[] }>;
type SourceItem = WorkflowSessionCaptureSourcesV1['items'][number];
type Unresolved = WorkflowSessionCaptureResultV1['unresolved'];
type SelectedStep = WorkflowCaptureGraphStepV1 & { source: SourceItem };

/** The edited recorded edges can refer forward. A stable traversal handles those edges without inventing any. */
function orderSelectedSteps(steps: readonly SelectedStep[], unresolved: Unresolved): SelectedStep[] | null {
  const kept = steps.filter(step => step.role !== 'exclude');
  const byId = new Map(kept.map(step => [step.messageId, step]));
  const dependents = new Map<string, SelectedStep[]>();
  const pending = new Map<string, number>();
  for (const step of kept) {
    pending.set(step.messageId, step.dependsOnMessageIds.length);
    for (const dependencyId of step.dependsOnMessageIds) {
      if (!byId.has(dependencyId)) {
        unresolved.push({ id: step.messageId, reason: 'missing_dependency', dependencyId });
        continue;
      }
      const users = dependents.get(dependencyId);
      if (users) users.push(step);
      else dependents.set(dependencyId, [step]);
    }
  }
  if (unresolved.length > 0) return null;
  const ordered = kept.filter(step => !pending.get(step.messageId));
  for (const step of ordered) {
    for (const user of dependents.get(step.messageId) ?? []) {
      const remaining = pending.get(user.messageId)! - 1;
      pending.set(user.messageId, remaining);
      if (remaining === 0) ordered.push(user);
    }
  }
  if (ordered.length === kept.length) return ordered;
  unresolved.push({ reason: 'dependency_cycle' });
  return null;
}

function readPortableAgent(source: SourceItem): WorkflowCaptureGraphStepV1['agentTarget'] {
  if (source.actor?.kind !== 'agent') return undefined;
  const target = source.actor.agentTarget;
  const setup = SessionSetupBodyV1Schema.parse({ preferredAgentTargetKey: buildBackendTargetKeyV2(target) });
  return projectPortableSessionSetupV1(setup).setup.preferredAgentTargetKey ? target : undefined;
}

export function captureWorkflowSessionV1(request: DraftRequest, selected: readonly SourceItem[]): WorkflowSessionCaptureResultV1 {
  const choices = new Map(request.choices?.map(choice => [choice.id, choice]));
  const inputs: Record<string, JsonValue> = {};
  const inputDefinitions: WorkflowInputDefinition[] = [];
  const unresolved: Unresolved = [];
  let inputIndex = 0;
  let previousSessionStepId: string | undefined;
  const steps = selected.map((source): SelectedStep => {
    const choice = choices.get(source.id);
    const role = choice?.role ?? 'step';
    const chosenText = choice?.instruction ?? source.requestText;
    const inputName = role === 'input' ? `input_${++inputIndex}` : undefined;
    if (inputName) {
      inputDefinitions.push({ name: inputName, valueType: 'string', required: true });
      if (chosenText.trim()) inputs[inputName] = chosenText;
    }
    const agentTarget = role === 'step' ? readPortableAgent(source) : undefined;
    const followsSessionOrder = role === 'step' && (source.kind === 'plan_item' || source.kind === 'request');
    const defaultDependencies = followsSessionOrder && previousSessionStepId && source.dependsOnIds.length === 0
      ? [previousSessionStepId] : source.dependsOnIds;
    if (followsSessionOrder) previousSessionStepId = source.id;
    return { source, messageId: source.id, role, perRun: true,
      dependsOnMessageIds: role === 'exclude' ? [] : [...new Set(choice?.dependsOnIds ?? defaultDependencies)],
      ...(role === 'step' ? { instruction: chosenText } : {}),
      ...(inputName ? { inputName } : {}), ...(agentTarget ? { agentTarget } : {}),
    };
  });

  const ordered = orderSelectedSteps(steps, unresolved);
  const executable = steps.filter(step => step.role === 'step');
  if (executable.length === 0) unresolved.push({ reason: 'no_steps' });
  for (const step of executable) {
    if (!step.instruction?.trim()) unresolved.push({ id: step.messageId, reason: 'instruction_required' });
  }
  const graphReady = ordered !== null && unresolved.length === 0;
  const names = new Set(inputDefinitions.map(input => input.name));
  const privateInputs = new Map<string, string>();
  for (const step of executable) {
    for (const input of step.source.requiredInputs ?? []) {
      const key = JSON.stringify([input.kind, input.name]);
      let name = privateInputs.get(key);
      if (!name) {
        const preferred = WorkflowInputNameSchema.safeParse(input.name);
        const base = preferred.success && !/^participant_\d+$/u.test(preferred.data)
          ? preferred.data : input.kind;
        name = base;
        for (let suffix = 2; names.has(name); suffix += 1) name = `${base}_${suffix}`;
        names.add(name);
        privateInputs.set(key, name);
        const inputType = input.kind === 'saved_secret' ? { hostType: 'savedSecretReference' as const }
          : input.kind === 'computer' ? { hostType: 'machine' as const }
          : input.kind === 'folder' ? { hostType: 'workspace' as const } : undefined;
        inputDefinitions.push({ name, required: true,
          valueType: inputType ? 'json' : input.kind === 'consent' ? 'boolean' : 'string',
          ...(inputType ? { inputType } : {}),
        });
      }
      unresolved.push({ id: step.messageId, reason: input.kind, inputName: name });
    }
  }

  if (graphReady) expandWorkflowCaptureDependenciesV1(ordered);
  const definition = graphReady ? { version: 1 as const, defaults: {}, inputs: inputDefinitions,
    blocks: projectWorkflowCaptureBlocksV1(ordered, inputDefinitions, inputs, false) } : null;
  const blockIds = new Map(graphReady ? ordered.filter(step => step.role === 'step')
    .map((step, index) => [step.messageId, workflowCaptureStepBlockIdV1(index + 1)]) : []);
  for (const step of executable) {
    if (!step.agentTarget) unresolved.push({ id: step.messageId, reason: 'agent_required',
      ...(step.participantInputName ? { inputName: step.participantInputName } : {}) });
  }
  return WorkflowSessionCaptureResultV1Schema.parse({
    kind: 'session', status: unresolved.length ? 'needs_review' : 'ready', name: request.name, definition,
    steps: steps.map(({ source, role, dependsOnMessageIds, instruction, inputName, participantInputName }) => ({
      id: source.id, kind: source.kind, role, text: source.requestText, dependsOnIds: dependsOnMessageIds,
      ...(instruction === undefined ? {} : { instruction }),
      ...(inputName ? { inputName } : {}), ...(participantInputName ? { participantInputName } : {}),
      ...(blockIds.has(source.id) ? { blockId: blockIds.get(source.id)! } : {}),
    })),
    inputs, unresolved, provenance: { session: request.session, items: selected.map(({ id, kind }) => ({ id, kind })) },
  });
}
