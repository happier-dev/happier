import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { sameWorkflowResultFieldOrderV1 } from '@happier-dev/protocol/workflows/workflowAuthoringEqualityV1';
import { getWorkflowBlockList, getWorkflowDraftBlockIndex, type WorkflowBlockListRef } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowChildLists, type WorkflowActionFieldBindingV1, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowStoreVersionResultV1 } from '@happier-dev/protocol/workflows/workflowStoreActionsV1';

import { t } from '@/text';

import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from './workflowAuthoring';
import { listUnnamedWorkflowCalls, workflowBlockReferenceLabel } from './workflowBlockLabel';
import type { WorkflowEditorDraft } from './workflowEditorDraft';

export type WorkflowDraftBlockDifference = Readonly<{
  blockId: string;
  /** The block's name as the editor shows it. */
  label: string;
  /** `changed`: in both, differently; `onlyLocal`: only in the person's edits; `onlyCurrent`: only in the other version. */
  kind: 'changed' | 'onlyLocal' | 'onlyCurrent';
  names?: readonly WorkflowDraftNameDifference[];
  fields?: readonly WorkflowDraftContentDifference[];
  /** A block with detailed rows also changed in a way those rows do not show. */
  otherChanges?: true;
}>;

export type WorkflowDraftContentDifference = Readonly<{
  target: Readonly<{ kind: 'prompt' | 'references' | 'reference'; input?: string }>;
  local: string;
  current: string;
}> | Readonly<{
  target: Readonly<{ kind: 'actionParameter'; input: string }>;
  local: WorkflowActionFieldBindingV1 | undefined;
  current: WorkflowActionFieldBindingV1 | undefined;
}>;
type StoreComparison = NonNullable<WorkflowStoreVersionResultV1['comparison']>;
type AutomationRecipe = StoreComparison['automations']['local'][number];
/** The workflows a Store copy carries beside its root, on each side of the comparison. */
export type WorkflowStoreComparisonMembers = StoreComparison['members'];
export type WorkflowDraftAutomationDifference = Readonly<{
  name: string;
  kind: WorkflowDraftBlockDifference['kind'];
  local?: AutomationRecipe;
  current?: AutomationRecipe;
}>;

export type WorkflowDraftNameDifference = Readonly<{
  /** `name`: the block's own name; `laneName`: a Side by side lane's name, by its 1-based position. */
  target: Readonly<{ kind: 'name' }> | Readonly<{ kind: 'laneName'; position: number }>;
  local: string;
  current: string;
}>;

export type WorkflowDraftDifferences = Readonly<{
  name: boolean;
  description?: Readonly<{ local: string; current: string }>;
  /** Anything outside the blocks: inputs, defaults, roles, the final output. */
  settings: boolean;
  /** In the person's edits' order, then what only the other version has, in its order. */
  blocks: readonly WorkflowDraftBlockDifference[];
  automations?: readonly WorkflowDraftAutomationDifference[];
  members?: readonly Readonly<{ key: string; definitionId: string; label: string;
    kind: WorkflowDraftBlockDifference['kind']; differences?: WorkflowDraftDifferences }>[];
}>;

function compareContent(local: WorkflowBlock, current: WorkflowBlock) {
  const fields: WorkflowDraftContentDifference[] = [];
  const compareDocument = <Document extends { text: string; references: readonly { token: string; ref: string }[] }>(
    left: Document, right: Document, input?: string,
  ) => {
    const target = input === undefined ? {} : { input };
    if (left.text !== right.text) fields.push({ target: { kind: 'prompt', ...target }, local: left.text, current: right.text });
    if (!pluginJsonValuesEqual(left.references, right.references)) fields.push({ target: { kind: 'references', ...target },
      local: left.references.map(reference => `${reference.token} · ${reference.ref}`).join('\n'),
      current: right.references.map(reference => `${reference.token} · ${reference.ref}`).join('\n') });
    return [{ ...left, text: '', references: [] }, { ...right, text: '', references: [] }] as const;
  };
  if ((local.kind === 'step' || local.kind === 'wait') && (current.kind === 'step' || current.kind === 'wait')) {
    const [before, after] = compareDocument(local.document, current.document);
    return { fields, local: { ...local, document: before }, current: { ...current, document: after } };
  }
  if (local.kind === 'workflow' && current.kind === 'workflow' && local.workflowRef !== current.workflowRef) {
    fields.push({ target: { kind: 'reference' }, local: local.workflowRef, current: current.workflowRef });
    return { fields, local: { ...local, workflowRef: '' }, current: { ...current, workflowRef: '' } };
  }
  if (local.kind === 'action' && current.kind === 'action') {
    const localInput = { ...local.input };
    const currentInput = { ...current.input };
    for (const name of new Set([...Object.keys(local.input), ...Object.keys(current.input)])) {
      const binding = Object.hasOwn(local.input, name) ? local.input[name] : undefined;
      const other = Object.hasOwn(current.input, name) ? current.input[name] : undefined;
      if (binding?.kind === 'text' && other?.kind === 'text' && pluginJsonValuesEqual(binding.input, other.input)) {
        const [before, after] = compareDocument(binding.document, other.document, name);
        localInput[name] = { ...binding, document: before };
        currentInput[name] = { ...other, document: after };
      } else if (!pluginJsonValuesEqual(binding, other)) {
        fields.push({ target: { kind: 'actionParameter', input: name }, local: binding, current: other });
        delete localInput[name];
        delete currentInput[name];
      }
    }
    return { fields, local: { ...local, input: localInput }, current: { ...current, input: currentInput } };
  }
  return { fields, local, current };
}

function automationDifferences(local: readonly AutomationRecipe[], current: readonly AutomationRecipe[]): readonly WorkflowDraftAutomationDifference[] {
  const remaining = [...current];
  const differences: WorkflowDraftAutomationDifference[] = [];
  const unmatched = local.filter(recipe => {
    const equal = remaining.findIndex(other => pluginJsonValuesEqual(recipe, other));
    if (equal === -1) return true;
    remaining.splice(equal, 1);
    return false;
  });
  for (const recipe of unmatched) {
    const index = remaining.findIndex(other => other.name === recipe.name);
    const other = index === -1 ? undefined : remaining.splice(index, 1)[0];
    differences.push({ name: recipe.name, kind: other ? 'changed' : 'onlyLocal', local: recipe,
      ...(other ? { current: other } : {}) });
  }
  for (const recipe of remaining) differences.push({ name: recipe.name, kind: 'onlyCurrent', current: recipe });
  return differences;
}

/** Child membership and order are compared by the block index. Keep the container's own settings. */
function ownFields(block: WorkflowBlock): unknown {
  const childLists = new Set<unknown>(workflowChildLists(block).map(({ blocks }) => blocks));
  const evaluator = block.kind === 'loop' && block.repetition.kind === 'evaluate' ? block.repetition.evaluator : undefined;
  return JSON.parse(
    JSON.stringify(block, (_key, value: unknown) => value === evaluator && evaluator !== undefined
      ? evaluator.id : childLists.has(value) ? [] : value),
  );
}

/** A block's own fields without the names already shown in their own rows. */
function unnamedFields(block: WorkflowBlock): unknown {
  const { name: _name, ...rest } = block;
  return ownFields((rest.kind === 'parallel'
    ? { ...rest, branches: rest.branches.map(({ name: _lane, ...branch }) => branch) } : rest) as WorkflowBlock);
}

/**
 * The names a Store comparison already carries for the workflows one side calls without naming the step, by block:
 * that side's own title, or the other's when it has none. Nothing is read for them.
 */
export function readComparedWorkflowNames(
  definition: Parameters<typeof listUnnamedWorkflowCalls>[0], members: WorkflowStoreComparisonMembers, side: 'local' | 'current',
): Readonly<Record<string, string>> {
  if (members.length === 0) return {};
  const byId = new Map(members.map(member => [member.definitionId, member]));
  return Object.fromEntries(listUnnamedWorkflowCalls(definition).flatMap(({ blockId, ref }) => {
    const member = byId.get(ref);
    const title = (member?.[side] ?? member?.[side === 'local' ? 'current' : 'local'])?.title;
    return title ? [[blockId, title] as const] : [];
  }));
}

function nameDifferences(local: WorkflowBlock, current: WorkflowBlock,
  labelOf: Readonly<Record<'local' | 'current', (block: WorkflowBlock) => string>>): readonly WorkflowDraftNameDifference[] {
  const differences: WorkflowDraftNameDifference[] = [];
  if (local.name !== current.name) {
    differences.push({ target: { kind: 'name' }, local: labelOf.local(local), current: labelOf.current(current) });
  }
  if (local.kind === 'parallel' && current.kind === 'parallel') {
    const currentLanes = new Map(current.branches.map((branch, index) => [branch.id, { branch, position: index + 1 }]));
    local.branches.forEach((branch, index) => {
      const other = currentLanes.get(branch.id);
      if (other === undefined || branch.name === other.branch.name) return;
      const caption = (name: string | undefined, position: number) => name?.trim() || t('workflows.page.inspector.lane', { position });
      const position = index + 1;
      differences.push({ target: { kind: 'laneName', position },
        local: caption(branch.name, position), current: caption(other.branch.name, other.position) });
    });
  }
  return differences;
}

/** Everything the definition holds outside its authored block lists, as JSON. */
function settingsOf(draft: WorkflowEditorDraft): unknown {
  const { blocks: _blocks, onRunFailure: _failure, alwaysAtEnd: _always, ...settings } = buildWorkflowDefinitionCandidate(draft);
  return JSON.parse(JSON.stringify({ ...settings, inputs: draft.inputs }));
}

const withoutFailureHandler = (block: WorkflowBlock): WorkflowBlock =>
  'onFailure' in block ? { ...block, onFailure: undefined } : block;

/** Where two drafts of one Workflow differ, in the editor's own terms (its names, steps and settings). */
export function listWorkflowDraftDifferences(
  local: WorkflowEditorDraft,
  current: WorkflowEditorDraft,
  descriptions?: Readonly<{ local: string | undefined; current: string | undefined }>,
  bundle?: StoreComparison,
  /** The workflows either side may call; a member is compared without a bundle of its own. */
  members: WorkflowStoreComparisonMembers = bundle?.members ?? [],
): WorkflowDraftDifferences {
  const localNames = readComparedWorkflowNames(local, members, 'local');
  const currentNames = readComparedWorkflowNames(current, members, 'current');
  const labelOf = {
    local: (block: WorkflowBlock) => workflowBlockReferenceLabel(block, localNames[block.id]),
    current: (block: WorkflowBlock) => workflowBlockReferenceLabel(block, currentNames[block.id]),
  };
  const localIndex = getWorkflowDraftBlockIndex(local);
  const currentIndex = getWorkflowDraftBlockIndex(current);
  const movedIds = new Set<string>();
  const comparedLists = new Set<WorkflowBlockListRef>();
  for (const id of localIndex.blocksById.keys()) {
    if (!currentIndex.blocksById.has(id)) continue;
    const localList = localIndex.placeByBlockId.get(id)?.list;
    const currentList = currentIndex.placeByBlockId.get(id)?.list;
    if (!pluginJsonValuesEqual(localList ?? null, currentList ?? null)) {
      movedIds.add(id);
      continue;
    }
    if (!localList || !currentList || comparedLists.has(localList)) continue;
    comparedLists.add(localList);
    const localMembers = getWorkflowBlockList(local, localList, ownerId => localIndex.blocksById.get(ownerId)) ?? [];
    const currentMembers = getWorkflowBlockList(current, currentList, ownerId => currentIndex.blocksById.get(ownerId)) ?? [];
    const localIds = new Set(localMembers.map(block => block.id));
    const currentOrder = new Map(currentMembers
      .filter(block => localIds.has(block.id))
      .map((block, index) => [block.id, index]));
    // Keep a longest ordered sequence of surviving siblings: moving one step
    // changes that step, rather than every sibling shifted by the move.
    const shared = localMembers.filter(block => currentOrder.has(block.id));
    const tails: number[] = [];
    const previous: number[] = [];
    shared.forEach((block, index) => {
      const position = currentOrder.get(block.id)!;
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (currentOrder.get(shared[tails[middle]!]!.id)! < position) low = middle + 1;
        else high = middle;
      }
      previous[index] = low === 0 ? -1 : tails[low - 1]!;
      tails[low] = index;
    });
    const stableIds = new Set<string>();
    for (let index = tails.at(-1) ?? -1; index !== -1; index = previous[index]!) {
      stableIds.add(shared[index]!.id);
    }
    for (const block of shared) if (!stableIds.has(block.id)) movedIds.add(block.id);
  }
  const blocks: WorkflowDraftBlockDifference[] = [];
  for (const block of localIndex.blocksById.values()) {
    const other = currentIndex.blocksById.get(block.id);
    const moved = movedIds.has(block.id);
    if (other === undefined)
      blocks.push({
        blockId: block.id,
        label: labelOf.local(block),
        kind: 'onlyLocal',
      });
    else {
      const ownFieldsEqual = pluginJsonValuesEqual(ownFields(block), ownFields(other));
      // Compare only the leaf's own result. Its failure handler and other child blocks are compared by id.
      const resultOrderChanged = () => ('result' in block || block.kind === 'code')
        && !sameWorkflowResultFieldOrderV1([withoutFailureHandler(block)], [withoutFailureHandler(other)]);
      if (!moved && ownFieldsEqual && !resultOrderChanged()) continue;
      const names = nameDifferences(block, other, labelOf);
      const content = compareContent(block, other);
      const hasDetails = names.length > 0 || content.fields.length > 0;
      const otherChanges = hasDetails && (moved
        || !pluginJsonValuesEqual(unnamedFields(content.local), unnamedFields(content.current))
        || resultOrderChanged());
      blocks.push({
        blockId: block.id,
        label: labelOf.local(block),
        kind: 'changed',
        ...(names.length ? { names } : {}),
        ...(content.fields.length ? { fields: content.fields } : {}),
        ...(otherChanges ? { otherChanges: true } : {}),
      });
    }
  }
  for (const block of currentIndex.blocksById.values()) {
    if (!localIndex.blocksById.has(block.id))
      blocks.push({
        blockId: block.id,
        label: labelOf.current(block),
        kind: 'onlyCurrent',
      });
  }
  const localDescription = descriptions?.local ?? '';
  const currentDescription = descriptions?.current ?? '';
  return {
    name: local.name !== current.name,
    ...(localDescription !== currentDescription
      ? { description: { local: localDescription, current: currentDescription } } : {}),
    settings: !pluginJsonValuesEqual(settingsOf(local), settingsOf(current)),
    blocks,
    ...(bundle ? { automations: automationDifferences(bundle.automations.local, bundle.automations.current),
      members: bundle.members.flatMap((member): NonNullable<WorkflowDraftDifferences['members']> => {
        const label = member.local?.title ?? member.current?.title ?? '';
        if (!member.local || !member.current) return [{ key: member.key, definitionId: member.definitionId, label,
          kind: member.local ? 'onlyLocal' as const : 'onlyCurrent' as const }];
        const differences = listWorkflowDraftDifferences(
          buildWorkflowEditorDraftFromDefinition({ draftId: member.key, name: member.local.title, definition: member.local.definition }),
          buildWorkflowEditorDraftFromDefinition({ draftId: member.key, name: member.current.title, definition: member.current.definition }),
          { local: member.local.description ?? '', current: member.current.description ?? '' }, undefined, members);
        const automations = automationDifferences(member.local.automations, member.current.automations);
        return differences.name || differences.description || differences.settings || differences.blocks.length || automations.length
          ? [{ key: member.key, definitionId: member.definitionId, label, kind: 'changed' as const, differences: { ...differences, automations } }] : [];
      }) } : {}),
  };
}
