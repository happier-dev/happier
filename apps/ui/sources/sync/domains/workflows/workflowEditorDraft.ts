import { collectWorkflowBlockIds, copyWorkflowBlocks, createWorkflowBlock, createWorkflowLeafBlock, findWorkflowBlockListRef, getWorkflowBlockList, insertWorkflowBlock, resolvePreviousResultInputForInsertion, setWorkflowFinalOutput, workflowListOwnerId, type WorkflowBlockKind, type WorkflowBlockListRef, type WorkflowLeafBlockSeed } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowInputDefinition, type WorkflowStepExecutionSelection } from '@happier-dev/protocol/workflows/workflowV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { WorkflowStarterExampleSelection, WorkflowStarterSessionTarget } from '@happier-dev/protocol/workflows/builtins/examples';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { WorkflowDefinitionEditabilityV1 } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import type { WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { RegistryItemPointerV1 } from '@happier-dev/protocol/registries';
import type { z } from '@happier-dev/protocol/zodRuntimePolicy';
import type { WorkflowStoreApplyInputV1Schema, WorkflowStoreSetupV1 } from '@happier-dev/protocol/workflows/workflowStoreActionsV1';
import { findLast } from '@/utils/findLast';
import type { WorkflowCaptureMetadata } from './workflowCaptureMetadata';

/** An unfinished default belongs to the editor buffer until it parses into its declared type. */
export type WorkflowEditorInput = WorkflowInputDefinition & Readonly<{ unresolvedDefaultText?: string }>;

export type WorkflowStoreUpdateDraftIntent = Omit<z.infer<typeof WorkflowStoreApplyInputV1Schema>, 'setup'>;

export type WorkflowEditorDraft = Omit<WorkflowDefinitionV1, 'version' | 'inputs'> & Readonly<WorkflowCaptureMetadata & {
  draftId: string;
  name: string;
  inputs: readonly WorkflowEditorInput[];
  editability?: WorkflowDefinitionEditabilityV1;
  /** Where an unsaved Store copy came from; its first Save writes it, later ones leave the saved record alone. */
  storeCopy?: WorkflowDefinitionMetadataV1['storeCopy'];
  /** The pinned publication and private member IDs the editor will use at first Save. */
  storeBundle?: Readonly<{ source: RegistryItemPointerV1; update?: WorkflowStoreUpdateDraftIntent } & Pick<WorkflowStoreSetupV1, 'memberIds' | 'promptIds'>>;
}>;

/** Every editor Add entry point uses the same scope-aware creation and previous-result default. */
export function insertWorkflowEditorBlock(draft: WorkflowEditorDraft, params: Readonly<{
  request: Readonly<{ kind: WorkflowBlockKind }> | WorkflowLeafBlockSeed;
  list: WorkflowBlockListRef;
  afterBlockId?: string;
  /** A canvas slot's place in the list (`WorkflowBlockSlot`); wins over `afterBlockId`. */
  index?: number;
}>): Readonly<{ draft: WorkflowEditorDraft; block: WorkflowBlock }> {
  const { request, list, afterBlockId, index } = params;
  const takenIds = collectWorkflowBlockIds(draft);
  const created = request.kind === 'action' || request.kind === 'workflow' || request.kind === 'wait'
    ? createWorkflowLeafBlock(request, takenIds)
    : createWorkflowBlock(request.kind, takenIds);
  const position = { list, ...(index !== undefined ? { index } : afterBlockId === undefined ? {} : { afterBlockId }) };
  const previousResult = created.kind === 'step' ? resolvePreviousResultInputForInsertion(draft, position) : null;
  const block: WorkflowBlock = previousResult === null || created.kind !== 'step'
    ? created : { ...created, input: [previousResult] };
  return { draft: insertWorkflowBlock(draft, { ...position, block }), block };
}

export type WorkflowEditorViewState = Readonly<{
  /** The one selected block, shared by Steps, Flow and the inspector. */
  selectedBlockId: string | null;
  /**
   * Settings groups the person opened or closed themselves (04 §5.2). Absent
   * groups follow the inspector's open rule; a recorded choice lasts for the
   * draft's lifetime and is never written into the definition.
   */
  inspectorGroupDisclosure: ReadonlyMap<string, boolean>;
}>;

export const EMPTY_WORKFLOW_EDITOR_VIEW_STATE: WorkflowEditorViewState = {
  selectedBlockId: null,
  inspectorGroupDisclosure: new Map<string, boolean>(),
};

export function createWorkflowEditorDraft(params: Readonly<{
  draftId: string;
  name?: string;
  defaults?: WorkflowStepExecutionSelection;
  blocks?: readonly WorkflowBlock[];
}>): WorkflowEditorDraft {
  const draft: WorkflowEditorDraft = {
    draftId: params.draftId,
    name: params.name ?? '',
    inputs: [],
    defaults: params.defaults ?? {},
    blocks: params.blocks ?? [],
  };
  if (params.blocks !== undefined) return draft;
  const firstStep = createWorkflowBlock('step', new Set<string>());
  return setWorkflowFinalOutput({ ...draft, blocks: [firstStep] }, {
    kind: 'result', producer: { blockId: firstStep.id, scope: { kind: 'current' } }, path: [],
  });
}

const lastRootStepResult = (draft: WorkflowEditorDraft): Parameters<typeof setWorkflowFinalOutput>[1] | null => {
  const last = findLast(draft.blocks, (block) => block.kind === 'step');
  return last === undefined ? null : { kind: 'result', producer: { blockId: last.id, scope: { kind: 'current' } }, path: [] };
};

/**
 * A Workflow reports its last step until the person picks another result: when an edit changes which root step is
 * last, a Result that was reporting the previous last step's whole result moves with it. Any other choice stays.
 */
export function followLastWorkflowStep(before: WorkflowEditorDraft, after: WorkflowEditorDraft): WorkflowEditorDraft {
  if (before.blocks === after.blocks) return after;
  const previous = lastRootStepResult(before);
  const next = lastRootStepResult(after);
  if (previous === null || next === null || next.producer.blockId === previous.producer.blockId
    || !pluginJsonValuesEqual(before.finalOutput, previous)
    || (after.finalOutput !== undefined && !pluginJsonValuesEqual(after.finalOutput, previous))) return after;
  return setWorkflowFinalOutput(after, next);
}

export type WorkflowStarterExampleInsertion = Readonly<{
  draft: WorkflowEditorDraft;
  before: WorkflowEditorDraft;
  rootIds: readonly string[];
  inputNames: readonly string[];
  replacedPlaceholder: boolean;
  trigger?: AutomationTriggerDefinitionInput;
  sessionTarget?: WorkflowStarterSessionTarget;
}>;

/** J12: an example is one editor change, with its references kept inside its own copied blocks. */
export function insertWorkflowStarterExample(
  draft: WorkflowEditorDraft,
  example: WorkflowStarterExampleSelection,
  title?: string,
): WorkflowStarterExampleInsertion {
  if (example.triggerSeed !== undefined && example.trigger === undefined) throw new Error('workflow_starter_requires_session');
  const definition = example.definition;
  const takenIds = new Set(collectWorkflowBlockIds(draft));
  const takenInputs = new Set(draft.inputs.map((input) => input.name));
  const unique = (name: string, taken: Set<string>, separator: string) => {
    let next = name;
    for (let suffix = 2; taken.has(next); suffix += 1) next = `${name}${separator}${suffix}`;
    taken.add(next);
    return next;
  };
  const inputs = new Map(definition.inputs.map((input) => [input.name, unique(input.name, takenInputs, '_')]));
  const { blocks: invocationBlocks, remapResult, remapReference } = copyWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition), takenIds, inputs);
  const blocks = invocationBlocks.slice(0, definition.blocks.length);
  const failureEnd = definition.blocks.length + (definition.onRunFailure?.length ?? 0);
  const onRunFailure = invocationBlocks.slice(definition.blocks.length, failureEnd);
  const alwaysAtEnd = invocationBlocks.slice(failureEnd);
  const blankDraft = createWorkflowEditorDraft({ draftId: draft.draftId });
  const replacedPlaceholder = draft.blocks.length === 1 && pluginJsonValuesEqual(draft.blocks[0], blankDraft.blocks[0])
    && !draft.onRunFailure?.length && !draft.alwaysAtEnd?.length
    && draft.observationFingerprint === undefined
    && (draft.finalOutput === undefined || pluginJsonValuesEqual(draft.finalOutput, blankDraft.finalOutput));
  const base = replacedPlaceholder ? setWorkflowFinalOutput(draft, null) : draft;
  // A recipe is one structural command: preserve its positional cleanup siblings
  // together rather than admitting each root through the single-block edit guard.
  const next = { ...base, blocks: [...(replacedPlaceholder ? [] : draft.blocks), ...blocks],
    ...(definition.onRunFailure === undefined ? {} : { onRunFailure: [...(draft.onRunFailure ?? []), ...onRunFailure] }),
    ...(definition.alwaysAtEnd === undefined ? {} : { alwaysAtEnd: [...(draft.alwaysAtEnd ?? []), ...alwaysAtEnd] }),
    inputs: [...draft.inputs, ...definition.inputs.map((input) => ({ ...input, name: inputs.get(input.name)! }))] };
  const projected: WorkflowEditorDraft = { ...next,
    ...(draft.name.length === 0 && title !== undefined ? { name: title } : {}),
    ...(base.finalOutput === undefined && definition.finalOutput !== undefined ? { finalOutput: remapResult(definition.finalOutput) } : {}),
    ...(base.observationFingerprint === undefined && definition.observationFingerprint !== undefined
      ? { observationFingerprint: remapReference(definition.observationFingerprint) } : {}),
  };
  return { draft: projected, before: draft, rootIds: blocks.map((block) => block.id), inputNames: [...inputs.values()], replacedPlaceholder,
    ...(example.trigger === undefined ? {} : { trigger: example.trigger }),
    ...(example.sessionTarget === undefined ? {} : { sessionTarget: example.sessionTarget }) };
}

export function selectWorkflowBlock(
  view: WorkflowEditorViewState,
  blockId: string | null,
): WorkflowEditorViewState {
  return view.selectedBlockId === blockId ? view : { ...view, selectedBlockId: blockId };
}

export function setWorkflowInspectorGroupExpanded(
  view: WorkflowEditorViewState,
  groupId: string,
  expanded: boolean,
): WorkflowEditorViewState {
  if (view.inspectorGroupDisclosure.get(groupId) === expanded) return view;
  const next = new Map(view.inspectorGroupDisclosure);
  next.set(groupId, expanded);
  return { ...view, inspectorGroupDisclosure: next };
}

/**
 * After a removal, focus must land on a surviving meaningful control rather
 * than disappearing. Prefer the following sibling, then the previous one, then
 * the enclosing container.
 */
export function resolveSelectionAfterRemoval(params: Readonly<{
  draftBeforeRemoval: WorkflowEditorDraft;
  removedBlockId: string;
}>): string | null {
  const listRef = findWorkflowBlockListRef(params.draftBeforeRemoval, params.removedBlockId);
  if (listRef === null) return null;
  const siblings = getWorkflowBlockList(params.draftBeforeRemoval, listRef) ?? [];
  const index = siblings.findIndex((block) => block.id === params.removedBlockId);
  const next = siblings[index + 1] ?? siblings[index - 1];
  // Then the list's owner (a container, or the step whose "If it fails" this is); a top-level list has none.
  return next?.id ?? workflowListOwnerId(listRef) ?? null;
}
