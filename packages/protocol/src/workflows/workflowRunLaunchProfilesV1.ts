import { workflowStepWritesIntoExistingSessionV1 } from '../actions/approvalProfiles.js';
import { isSessionSpawnNewActionIdV1 } from '../actions/actionIds.js';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '../discussions/executableParticipants.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { readWorkflowFullReplayRequestV1, type WorkflowRunStartRequestV1 } from './actionsV1.js';
import { resolveBuiltinWorkflowDefinitionV1 } from './builtins/catalog.js';
import { bindWorkflowLeafInputsV1 } from './materializeWorkflowAcceptedSnapshotV1.js';
import { WorkflowDefinitionArtifactBodyV1ReadSchema } from './workflowDefinitionV1.js';
import { parseWorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import { collectWorkflowLeavesV1 } from './workflowDestinationsV1.js';
import { readWorkflowValuePathV1 } from './workflowReferenceV1.js';
import type { WorkflowRunSavedSourceV1 } from './workflowRunSourcesV1.js';
import { resolveWorkflowStepSelectionV1 } from './workflowStepSelectionV1.js';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from './workflowV1.js';

/** Only launch operands can disclose a Preset. Other input values, even ones shaped like a Preset choice, cannot. */
export function readWorkflowRunLaunchProfileIdsV1(input: Readonly<{
  request: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs'>;
  savedSources: readonly WorkflowRunSavedSourceV1[];
}>): ReadonlySet<string> {
  const { source } = input.request;
  const ids = new Set<string>();
  if (readWorkflowFullReplayRequestV1(source)) return ids;

  const saved = new Map<string, WorkflowDefinitionV1>();
  for (const { artifactId, body } of input.savedSources) {
    try {
      const row = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(JSON.parse(body));
      if (row.success) saved.set(artifactId, row.data.definition);
    } catch { /* The receiving materializer reports an unreadable definition. */ }
  }
  const read = (ref: string) => {
    const address = parseWorkflowDefinitionRefV1(ref);
    return address?.kind === 'artifact' ? saved.get(address.artifactId)
      : address?.kind === 'builtin' ? resolveBuiltinWorkflowDefinitionV1(address.id)?.definition : undefined;
  };
  const root = source.kind === 'inline' ? WorkflowDefinitionV1Schema.safeParse(source.definition).data
    : source.kind === 'saved' ? saved.get(source.definitionId)
    : source.kind === 'catalog' ? read(source.workflow)
    : undefined;
  if (!root) return ids;

  const add = (value: unknown) => { if (typeof value === 'string' && value) ids.add(value); };
  const visit = (definition: WorkflowDefinitionV1, supplied: Readonly<Record<string, JsonValue>>, parents: ReadonlySet<WorkflowDefinitionV1>) => {
    const inputs = { ...Object.fromEntries(definition.inputs.flatMap(field => field.default === undefined ? [] : [[field.name, field.default]])), ...supplied };
    const existing = new Set<string>();
    for (const leaf of collectWorkflowLeavesV1(definition)) {
      if (leaf.kind === 'finish') continue;
      if (leaf.kind === 'workflow') {
        const child = read(leaf.workflowRef);
        if (child && child !== definition && !parents.has(child)) {
          for (const values of bindWorkflowLeafInputsV1(definition, leaf, { inputs }, 'definition')) {
            visit(child, values, new Set([...parents, definition]));
          }
        }
      }
      const participant = leaf.execution?.participant ?? definition.defaults.participant;
      if (participant && leaf.kind === 'step') {
        const values = participant.kind === 'input' ? [inputs[participant.name]]
          : participant.roster !== undefined ? inputs[participant.roster]
          : bindWorkflowLeafInputsV1(definition, { id: leaf.id, input: { value: { kind: 'item', field: 'value' } } },
            { inputs }, 'definition').map(bound => bound.value);
        if (Array.isArray(values)) for (const value of values) {
          const selected = normalizeAuthoredExecutableParticipantSelectionV1(value === undefined
            ? undefined : readWorkflowValuePathV1(value, participant.path ?? []));
          if (selected?.kind === 'agent' && selected.choice.kind === 'preset') add(selected.choice.presetId);
          if (selected?.kind === 'session') existing.add(leaf.id);
        }
        continue;
      }
      if (leaf.kind === 'action' && isSessionSpawnNewActionIdV1(leaf.actionId) && Object.hasOwn(leaf.input, 'profileId')) {
        const binding = leaf.input.profileId!;
        for (const { profileId } of bindWorkflowLeafInputsV1(definition, { id: leaf.id, input: { profileId: binding } },
          { inputs }, 'definition')) add(profileId);
        continue;
      }
      const { selection } = resolveWorkflowStepSelectionV1({ defaults: definition.defaults, step: leaf.execution, purpose: 'authoring' });
      if (leaf.kind === 'step' && workflowStepWritesIntoExistingSessionV1(selection.conversation, producer => existing.has(producer))) {
        existing.add(leaf.id);
      } else {
        add(selection.profileId);
      }
    }
  };
  visit(root, input.request.inputs ?? {}, new Set());
  return ids;
}
