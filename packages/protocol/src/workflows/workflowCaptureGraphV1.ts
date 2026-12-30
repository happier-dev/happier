import type { AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import type { AuthoredExecutableParticipantSelectionV1 } from '../discussions/executableParticipants.js';
import { projectNativeJsonValueForTransport, type JsonValue } from '../json/strictJsonValue.js';
import type { WorkflowValueReference } from './workflowReferenceV1.js';
import type { WorkflowBlock, WorkflowInputDefinition, WorkflowStep } from './workflowV1.js';

export type WorkflowCaptureGraphStepV1 = {
  messageId: string;
  role: 'input' | 'step' | 'exclude';
  dependsOnMessageIds: string[];
  instruction?: string;
  perRun: boolean;
  inputName?: string;
  participantInputName?: string;
  participant?: AuthoredExecutableParticipantSelectionV1;
  agentTarget?: AgentExecutionTargetV1;
};

/** Input dependencies are expanded in the dependency order established by the source. */
export function expandWorkflowCaptureDependenciesV1(steps: readonly WorkflowCaptureGraphStepV1[]): void {
  const expandedDependencies = new Map<string, readonly string[]>();
  const stepByMessage = new Map(steps.map(step => [step.messageId, step]));
  for (const step of steps) {
    const dependencies = [...new Set(step.dependsOnMessageIds.flatMap(id => [id,
      ...(stepByMessage.get(id)?.role === 'input' ? expandedDependencies.get(id) ?? [] : []),
    ]))];
    step.dependsOnMessageIds = dependencies;
    expandedDependencies.set(step.messageId, dependencies);
  }
}

/** The block that does the step at this place (from 1) among the captured steps. */
export function workflowCaptureStepBlockIdV1(place: number): string {
  return `step_${place}`;
}

export function projectWorkflowCaptureBlocksV1(
  steps: readonly WorkflowCaptureGraphStepV1[],
  inputDefinitions: WorkflowInputDefinition[],
  inputs: Record<string, JsonValue>,
  groupParticipantReplies = true,
): WorkflowBlock[] {
  const executable = steps.filter(step => step.role === 'step');
  const executableDependencies = new Set(executable.flatMap(step => step.dependsOnMessageIds));
  const blocks: WorkflowBlock[] = [];
  const references = new Map<string, WorkflowValueReference>();
  steps.forEach(step => { if (step.inputName) references.set(step.messageId, { kind: 'input', name: step.inputName }); });
  const depths = new Map<string, number>();
  const siblingsByLevel = new Map<number, typeof executable>();
  const executableIndexByMessageId = new Map<string, number>();
  for (let i = 0; i < executable.length; i += 1) {
    const step = executable[i]!;
    executableIndexByMessageId.set(step.messageId, i + 1);
    let depth = 0;
    for (const id of step.dependsOnMessageIds) {
      const parentDepth = depths.get(id);
      if (parentDepth !== undefined && parentDepth + 1 > depth) depth = parentDepth + 1;
    }
    depths.set(step.messageId, depth);
    const bucket = siblingsByLevel.get(depth);
    if (bucket) bucket.push(step);
    else siblingsByLevel.set(depth, [step]);
  }
  const levels = [...siblingsByLevel.keys()].sort((a, b) => a - b);
  let participantGroupIndex = 0;
  for (const level of levels) {
    const siblings = siblingsByLevel.get(level)!;
    // Interchangeable replies can share an editable roster. A reply used as
    // an exact dependency keeps its own participant and result.
    const rolesByKey = new Map<string, typeof siblings>();
    for (const step of siblings) {
      const exactReply = !groupParticipantReplies || executableDependencies.has(step.messageId) ? step.messageId : null;
      const key = JSON.stringify([step.instruction, step.perRun, step.dependsOnMessageIds, exactReply]);
      const role = rolesByKey.get(key);
      if (role) role.push(step);
      else rolesByKey.set(key, [step]);
    }
    const roles = [...rolesByKey.values()];
    const parallel = roles.length > 1;
    const groupId = `exchange_${level + 1}`;
    const leaves = roles.map((role, branchIndex): WorkflowBlock => {
      const step = role[0]!;
      const index = executableIndexByMessageId.get(step.messageId)!;
      const id = workflowCaptureStepBlockIdV1(index);
      const multiple = role.length > 1;
      const participantName = step.agentTarget ? undefined
        : multiple ? ++participantGroupIndex === 1 ? 'participants' : `participants_${participantGroupIndex}` : `participant_${index}`;
      if (participantName) {
        role.forEach(member => { member.participantInputName = participantName; });
        const participantValue = multiple
          ? role.every(member => member.participant) ? projectNativeJsonValueForTransport(role.map(member => member.participant)) : undefined
          : step.participant ? projectNativeJsonValueForTransport(step.participant) : undefined;
        inputDefinitions.push({ name: participantName, valueType: 'json', ...(multiple ? { multiple: true } : {}),
          required: step.perRun, inputType: { hostType: 'agentParticipant' },
          ...(!step.perRun && participantValue !== undefined ? { default: participantValue } : {}) });
        if (participantValue !== undefined) inputs[participantName] = participantValue;
      }
      const outerLevels = Number(parallel) + Number(multiple);
      const input = step.dependsOnMessageIds.flatMap(messageId => {
        const ref = references.get(messageId);
        if (!ref) return [];
        return [ref.kind === 'result' && outerLevels ? { ...ref, producer: { ...ref.producer, scope: { kind: 'outer' as const, levels: outerLevels } } } : ref];
      });
      const roleId = parallel ? `role_${index}` : groupId;
      if (!multiple) references.set(step.messageId, {
        kind: 'result', producer: { blockId: parallel ? groupId : id, scope: { kind: 'current' } },
        path: parallel ? [branchIndex, 'results', id] : [],
      });
      const leaf: WorkflowStep = { kind: 'step', id, document: { text: step.instruction!, references: [], attachments: [] },
        execution: step.agentTarget ? { agentTarget: step.agentTarget }
          : { participant: multiple ? { kind: 'item', field: 'value' } : { kind: 'input', name: participantName! } },
        input, result: { kind: 'text' } };
      return multiple ? { kind: 'loop', id: roleId, repetition: { kind: 'items', items: { kind: 'input', name: participantName! },
        execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [leaf] } : leaf;
    });
    blocks.push(...(parallel ? [{ kind: 'parallel' as const, id: groupId, failurePolicy: 'collect_outcomes' as const,
      branches: leaves.map(leaf => ({ id: `branch_${leaf.id}`, blocks: [leaf] })) }] : leaves));
  }
  return blocks;
}
