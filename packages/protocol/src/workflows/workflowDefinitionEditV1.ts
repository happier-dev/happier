import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { isWorkflowSeriesCondition, WorkflowAuthoredResultReferenceSchema, WorkflowBlockIdSchema, type WorkflowAuthoredResultReference } from './workflowReferenceV1.js';
import { WorkflowArtifactRevisionV1Schema, WorkflowDefinitionMetadataV1Schema } from './workflowDefinitionV1.js';
import { WorkflowDefinitionIdV1Schema } from './workflowIdsV1.js';
import { RoleOverrideV1Schema, WorkflowRoleV1Schema } from '../prompts/roles/rolesV1.js';
import {
  WorkflowBlockSchema, WorkflowDefinitionV1Schema, WorkflowInputDefinitionSchema, WorkflowStepExecutionSelectionSchema,
  WorkflowStepSchema, WorkflowActionLeafV1Schema, WorkflowInsertBlockV1Schema, WorkflowBlockNameV1Schema,
  walkWorkflowBlocks, workflowChildLists, workflowDefinitionInvocationBlocksV1, workflowGroupInvocationBlocksV1,
} from './workflowV1.js';
import type { WorkflowCondition, WorkflowAuthoredProducerRef, WorkflowLexicalScope, WorkflowValueReference } from './workflowReferenceV1.js';
import type { WorkflowActionLeafV1 } from './workflowLeafV1.js';
import { readWorkflowMetricSeriesValueTypeV1 } from './workflowMetricSeriesV1.js';
import { buildWorkflowResultFieldsContract, findInvalidWorkflowResultFieldName, isWorkflowResultFieldNameValid, projectWorkflowBlockResultFields, projectWorkflowResultFields, workflowBlockResultValuePath, WORKFLOW_IMAGE_RESULT_COUNT_FIELD, type WorkflowResultField, type WorkflowResultListItemType } from './workflowResultFieldsV1.js';
import type {
  WorkflowBlock,
  WorkflowDefinitionV1,
  WorkflowInputDefinition,
  WorkflowLeafExecutionTargetV1,
  WorkflowParallelBranch,
  WorkflowStep,
  WorkflowStepExecutionSelection,
} from './workflowV1.js';
import { mapWorkflowActionFieldReferencesV1 } from './workflowActionTextV1.js';

export { WorkflowInsertBlockV1Schema, type WorkflowInsertBlockV1 } from './workflowV1.js';
export { walkWorkflowBlocks } from './workflowV1.js';

export type WorkflowDefinitionDraftV1 = Readonly<{
  name: string;
  purpose?: WorkflowDefinitionV1['purpose'];
  pullRequests?: WorkflowDefinitionV1['pullRequests'];
  automaticLocatorRepair?: WorkflowDefinitionV1['automaticLocatorRepair'];
  inputs: readonly WorkflowInputDefinition[];
  defaults: WorkflowDefinitionV1['defaults'];
  blocks: readonly WorkflowBlock[];
  onRunFailure?: readonly WorkflowBlock[];
  alwaysAtEnd?: readonly WorkflowBlock[];
  roles?: WorkflowDefinitionV1['roles'];
  finalOutput?: WorkflowAuthoredResultReference;
  observationFingerprint?: WorkflowDefinitionV1['observationFingerprint'];
}>;

export type WorkflowBlockListRef =
  | Readonly<{ kind: 'root' }>
  | Readonly<{ kind: 'onRunFailure' }>
  | Readonly<{ kind: 'alwaysAtEnd' }>
  | Readonly<{ kind: 'groupBody'; groupId: string }>
  | Readonly<{ kind: 'groupAlways'; groupId: string }>
  | Readonly<{ kind: 'stepFailure'; stepId: string }>
  | Readonly<{ kind: 'loopBody'; loopId: string }>
  | Readonly<{ kind: 'ifThen'; ifId: string }>
  | Readonly<{ kind: 'ifOtherwise'; ifId: string }>
  | Readonly<{ kind: 'parallelBranch'; parallelId: string; branchId: string }>;

export function collectWorkflowBlockIds(draft: WorkflowDefinitionDraftV1): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft))) {
    ids.add(block.id);
    if (block.kind === 'parallel') {
      for (const branch of block.branches) ids.add(branch.id);
    }
  }
  return ids;
}

/** Authored executable leaves; containers and repeated runtime occurrences do not count. */
export function countWorkflowStepsV1(blocks: readonly WorkflowBlock[]): number {
  return walkWorkflowBlocks(blocks).filter((block) =>
    block.kind === 'step' || block.kind === 'action' || block.kind === 'workflow' || block.kind === 'wait' || block.kind === 'code' || block.kind === 'finish').length;
}

type WorkflowDraftLists = Pick<WorkflowDefinitionDraftV1, 'blocks' | 'onRunFailure' | 'alwaysAtEnd'>;

function hasPositionalWorkflowBranches(draft: WorkflowDraftLists): boolean {
  return getWorkflowDraftBlockIndex(draft).hasPositionalBranches;
}

export function findWorkflowBlock(draft: WorkflowDraftLists, blockId: string): WorkflowBlock | null {
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft))) {
    if (block.id === blockId) return block;
  }
  return null;
}

type WorkflowDraftBlockIndex = Readonly<{
  blocksById: ReadonlyMap<string, WorkflowBlock>;
  branchesById: ReadonlyMap<string, WorkflowParallelBranch>;
  placeByBlockId: ReadonlyMap<string, WorkflowBlockSlot>;
  parentBlockIdByBlockId: ReadonlyMap<string, string>;
  hasPositionalBranches: boolean;
}>;

const draftBlockIndexes = new WeakMap<WorkflowDraftLists, WorkflowDraftBlockIndex>();

/** Authored placement serves both Canvas slot previews and committed structural edits. */
export function getWorkflowDraftBlockIndex(draft: WorkflowDraftLists): WorkflowDraftBlockIndex {
  const cached = draftBlockIndexes.get(draft);
  if (cached) return cached;

  const blocksById = new Map<string, WorkflowBlock>();
  const branchesById = new Map<string, WorkflowParallelBranch>();
  const placeByBlockId = new Map<string, WorkflowBlockSlot>();
  const parentBlockIdByBlockId = new Map<string, string>();
  let hasPositionalBranches = false;
  const visitBlock = (block: WorkflowBlock, parentId: string | undefined, place?: WorkflowBlockSlot): void => {
    if (block.runWhen === 'failure' || block.runWhen === 'always') hasPositionalBranches = true;
    if (!blocksById.has(block.id)) {
      blocksById.set(block.id, block);
      if (parentId !== undefined) parentBlockIdByBlockId.set(block.id, parentId);
    }
    if (place && !placeByBlockId.has(block.id)) placeByBlockId.set(block.id, place);
    switch (block.kind) {
      case 'parallel':
        for (const branch of block.branches) {
          if (!branchesById.has(branch.id)) branchesById.set(branch.id, branch);
          visitList(branch.blocks, { kind: 'parallelBranch', parallelId: block.id, branchId: branch.id }, block.id);
        }
        break;
      case 'loop':
        visitList(block.body, { kind: 'loopBody', loopId: block.id }, block.id);
        if (block.repetition.kind === 'evaluate') visitBlock(block.repetition.evaluator, block.id);
        break;
      case 'if':
        visitList(block.then, { kind: 'ifThen', ifId: block.id }, block.id);
        visitList(block.otherwise, { kind: 'ifOtherwise', ifId: block.id }, block.id);
        break;
      case 'group':
        visitList(block.body, { kind: 'groupBody', groupId: block.id }, block.id);
        if (block.always) visitList(block.always, { kind: 'groupAlways', groupId: block.id }, block.id);
        break;
      case 'step':
      case 'action':
      case 'workflow':
      case 'wait':
      case 'code':
        if (block.onFailure?.steps) visitList(block.onFailure.steps, { kind: 'stepFailure', stepId: block.id }, block.id);
        break;
      case 'finish':
        break;
    }
  };
  const visitList = (blocks: readonly WorkflowBlock[], list: WorkflowBlockListRef, parentId?: string): void => {
    blocks.forEach((block, index) => visitBlock(block, parentId, { list, index }));
  };
  visitList(draft.blocks, { kind: 'root' });
  if (draft.onRunFailure) visitList(draft.onRunFailure, { kind: 'onRunFailure' });
  if (draft.alwaysAtEnd) visitList(draft.alwaysAtEnd, { kind: 'alwaysAtEnd' });

  const index = { blocksById, branchesById, placeByBlockId, parentBlockIdByBlockId, hasPositionalBranches };
  draftBlockIndexes.set(draft, index);
  return index;
}

export function findWorkflowStepFailureOwnerId(draft: WorkflowDraftLists, blockId: string): string | undefined {
  const index = getWorkflowDraftBlockIndex(draft);
  for (let ancestor: string | undefined = blockId; ancestor !== undefined; ancestor = index.parentBlockIdByBlockId.get(ancestor)) {
    const list = index.placeByBlockId.get(ancestor)?.list;
    if (list?.kind === 'stepFailure') return list.stepId;
  }
  return undefined;
}

/** The list a block belongs to, so Add and Move know its scope. */
export function findWorkflowBlockListRef(draft: WorkflowDraftLists, blockId: string): WorkflowBlockListRef | null {
  return getWorkflowDraftBlockIndex(draft).placeByBlockId.get(blockId)?.list ?? null;
}

export function workflowListOwnerId(ref: WorkflowBlockListRef): string | undefined {
  switch (ref.kind) {
    case 'root':
    case 'onRunFailure':
    case 'alwaysAtEnd': return undefined;
    case 'loopBody': return ref.loopId;
    case 'parallelBranch': return ref.parallelId;
    case 'ifThen':
    case 'ifOtherwise': return ref.ifId;
    case 'groupBody':
    case 'groupAlways': return ref.groupId;
    case 'stepFailure': return ref.stepId;
  }
}

/** A list addressed by its owning block, or null when that target does not exist. */
export function getWorkflowBlockList(
  draft: WorkflowDraftLists,
  ref: WorkflowBlockListRef,
  readOwner: (id: string) => WorkflowBlock | null | undefined = id => findWorkflowBlock(draft, id),
): readonly WorkflowBlock[] | null {
  if (ref.kind === 'root') return draft.blocks;
  if (ref.kind === 'onRunFailure' || ref.kind === 'alwaysAtEnd') return draft[ref.kind] ?? [];
  const owner = readOwner(workflowListOwnerId(ref)!);
  if (ref.kind === 'loopBody') return owner?.kind === 'loop' ? owner.body : null;
  if (ref.kind === 'parallelBranch') return owner?.kind === 'parallel' ? owner.branches.find((branch) => branch.id === ref.branchId)?.blocks ?? null : null;
  if (ref.kind === 'groupBody' || ref.kind === 'groupAlways') {
    return owner?.kind === 'group' ? ref.kind === 'groupBody' ? owner.body : owner.always ?? [] : null;
  }
  if (ref.kind === 'stepFailure') return owner && supportsWorkflowFailureHandler(owner) ? owner.onFailure?.steps ?? [] : null;
  return owner?.kind === 'if' ? ref.kind === 'ifThen' ? owner.then : owner.otherwise : null;
}

export function supportsWorkflowFailureHandler(
  block: WorkflowBlock,
): block is Extract<WorkflowBlock, { kind: 'step' | 'action' | 'workflow' | 'wait' | 'code' }> {
  switch (block.kind) {
    case 'step':
    case 'action':
    case 'workflow':
    case 'wait':
    case 'code':
      return true;
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// Structural editing
// ---------------------------------------------------------------------------

/**
 * Rewrites exactly one block list and returns the same draft object when
 * nothing changed, so an edit inside one branch cannot rerender unrelated
 * siblings.
 */
function mapBlockList(
  blocks: readonly WorkflowBlock[],
  target: WorkflowBlockListRef,
  rewrite: (list: readonly WorkflowBlock[]) => readonly WorkflowBlock[],
): readonly WorkflowBlock[] {
  if (target.kind === 'root') {
    const next = rewrite(blocks);
    return next === blocks ? blocks : next;
  }

  let changed = false;
  const nextBlocks = blocks.map((block): WorkflowBlock => {
    switch (block.kind) {
      case 'step':
      case 'action':
      case 'workflow':
      case 'wait':
      case 'code': {
        const isTarget = target.kind === 'stepFailure' && target.stepId === block.id;
        if (!isTarget && !block.onFailure?.steps?.length) return block;
        const prior = block.onFailure?.steps ?? [];
        const inner = isTarget ? rewrite(prior) : mapBlockList(prior, target, rewrite);
        if (inner === prior) return block;
        changed = true;
        if (inner.length === 0) {
          // An emptied failure list leaves no empty "If it fails" lane; a chosen "then continue" stays.
          const { onFailure, ...rest } = block;
          return onFailure?.then === 'continue' ? { ...rest, onFailure: { then: 'continue' } } : rest;
        }
        return { ...block, onFailure: { then: block.onFailure?.then ?? 'stop', steps: [...inner] } };
      }
      case 'finish':
        return block;
      case 'parallel': {
        let branchChanged = false;
        const branches = block.branches.map((branch): WorkflowParallelBranch => {
          const isTarget = target.kind === 'parallelBranch'
            && target.parallelId === block.id
            && target.branchId === branch.id;
          const nextInner = isTarget
            ? rewrite(branch.blocks)
            : mapBlockList(branch.blocks, target, rewrite);
          if (nextInner === branch.blocks) return branch;
          branchChanged = true;
          return { ...branch, blocks: nextInner };
        });
        if (!branchChanged) return block;
        changed = true;
        return { ...block, branches };
      }
      case 'loop': {
        const isTarget = target.kind === 'loopBody' && target.loopId === block.id;
        const body = isTarget ? rewrite(block.body) : mapBlockList(block.body, target, rewrite);
        let repetition = block.repetition;
        if (repetition.kind === 'evaluate') {
          const owner = [repetition.evaluator];
          const mapped = mapBlockList(owner, target, rewrite);
          if (mapped !== owner && (mapped[0]?.kind === 'step' || mapped[0]?.kind === 'action')) {
            repetition = { ...repetition, evaluator: mapped[0] };
          }
        }
        if (body === block.body && repetition === block.repetition) return block;
        changed = true;
        return { ...block, body, repetition };
      }
      case 'if': {
        const thenTarget = target.kind === 'ifThen' && target.ifId === block.id;
        const otherwiseTarget = target.kind === 'ifOtherwise' && target.ifId === block.id;
        const thenBlocks = thenTarget ? rewrite(block.then) : mapBlockList(block.then, target, rewrite);
        const otherwiseBlocks = otherwiseTarget
          ? rewrite(block.otherwise)
          : mapBlockList(block.otherwise, target, rewrite);
        if (thenBlocks === block.then && otherwiseBlocks === block.otherwise) return block;
        changed = true;
        return { ...block, then: thenBlocks, otherwise: otherwiseBlocks };
      }
      case 'group': {
        const priorAlways = block.always ?? [];
        const body = target.kind === 'groupBody' && target.groupId === block.id ? rewrite(block.body) : mapBlockList(block.body, target, rewrite);
        const always = target.kind === 'groupAlways' && target.groupId === block.id ? rewrite(priorAlways) : mapBlockList(priorAlways, target, rewrite);
        if (body === block.body && always === priorAlways) return block;
        changed = true;
        return { ...block, body, ...(always === priorAlways ? {} : { always }) };
      }
    }
  });
  return changed ? nextBlocks : blocks;
}

function mapDraftBlockList<TDraft extends WorkflowDraftLists>(
  draft: TDraft, ref: WorkflowBlockListRef, rewrite: (list: readonly WorkflowBlock[]) => readonly WorkflowBlock[],
): TDraft {
  if (ref.kind === 'root' || ref.kind === 'onRunFailure' || ref.kind === 'alwaysAtEnd') {
    const key = ref.kind === 'root' ? 'blocks' : ref.kind;
    const list = draft[key] ?? [];
    const next = rewrite(list);
    return next === list ? draft : { ...draft, [key]: next };
  }
  const blocks = mapBlockList(draft.blocks, ref, rewrite);
  const onRunFailure = draft.onRunFailure && mapBlockList(draft.onRunFailure, ref, rewrite);
  const alwaysAtEnd = draft.alwaysAtEnd && mapBlockList(draft.alwaysAtEnd, ref, rewrite);
  if (blocks === draft.blocks && onRunFailure === draft.onRunFailure && alwaysAtEnd === draft.alwaysAtEnd) return draft;
  return { ...draft, blocks, ...(onRunFailure === undefined ? {} : { onRunFailure }),
    ...(alwaysAtEnd === undefined ? {} : { alwaysAtEnd }) };
}

/** Replaces one block wherever it lives, preserving untouched subtree identity. */
export function updateWorkflowBlock<TDraft extends WorkflowDraftLists>(
  draft: TDraft,
  blockId: string,
  update: (block: WorkflowBlock) => WorkflowBlock,
): TDraft {
  return rewriteWorkflowBlocks(draft, block => block.id === blockId ? update(block) : block);
}

/** Applies descendant edits before their container edits, preserving untouched subtree identity. */
export function workflowSequenceKeyV1(
  owner: string, list: 'body' | 'branch' | 'then' | 'otherwise' | 'evaluator' | 'failure' | 'always', branch?: string,
): string {
  return JSON.stringify([owner, list, branch]);
}
export function rewriteWorkflowBlocks<TDraft extends WorkflowDraftLists>(
  draft: TDraft,
  update: (block: WorkflowBlock) => WorkflowBlock,
  updateSequence?: (list: readonly WorkflowBlock[], key: string, offset: number) => readonly WorkflowBlock[],
): TDraft {
  const rewriteList = (list: readonly WorkflowBlock[], key: string, offset = 0): readonly WorkflowBlock[] => {
    const sequence = updateSequence?.(list, key, offset) ?? list;
    let listChanged = false;
    const next = sequence.map(block => {
      const replacement = update(rewriteChildren(block));
      listChanged ||= replacement !== block;
      return replacement;
    });
    return listChanged ? next : sequence;
  };

  const rewriteChildren = (block: WorkflowBlock): WorkflowBlock => {
  switch (block.kind) {
    case 'step':
    case 'action':
    case 'workflow':
    case 'wait':
    case 'code': {
      if (!block.onFailure?.steps) return block;
      const steps = rewriteList(block.onFailure.steps, workflowSequenceKeyV1(block.id, 'failure'));
      if (steps === block.onFailure.steps) return block;
      return { ...block, onFailure: { ...block.onFailure, steps: [...steps] } };
    }
    case 'finish':
      return block;
    case 'parallel': {
      let branchChanged = false;
      const branches = block.branches.map((branch): WorkflowParallelBranch => {
        const inner = rewriteList(branch.blocks, workflowSequenceKeyV1(block.id, 'branch', branch.id));
        if (inner === branch.blocks) return branch;
        branchChanged = true;
        return { ...branch, blocks: inner };
      });
      if (!branchChanged) return block;
      return { ...block, branches };
    }
    case 'loop': {
      const body = rewriteList(block.body, workflowSequenceKeyV1(block.id, 'body'));
      let repetition = block.repetition;
      if (block.repetition.kind === 'evaluate') {
        const evaluator = block.repetition.evaluator;
        const replacement = update(rewriteChildren(evaluator));
        if (replacement !== block.repetition.evaluator && (replacement.kind === 'step' || replacement.kind === 'action')) {
          repetition = { ...block.repetition, evaluator: replacement };
        }
      }
      if (body === block.body && repetition === block.repetition) return block;
      return { ...block, body, repetition };
    }
    case 'if': {
      const thenBlocks = rewriteList(block.then, workflowSequenceKeyV1(block.id, 'then'));
      const otherwiseBlocks = rewriteList(block.otherwise, workflowSequenceKeyV1(block.id, 'otherwise'));
      if (thenBlocks === block.then && otherwiseBlocks === block.otherwise) return block;
      return { ...block, then: thenBlocks, otherwise: otherwiseBlocks };
    }
    case 'group': {
      const body = rewriteList(block.body, workflowSequenceKeyV1(block.id, 'body'));
      const always = block.always && rewriteList(block.always, workflowSequenceKeyV1(block.id, 'always'), block.body.length);
      if (body === block.body && always === block.always) return block;
      return { ...block, body, ...(always === undefined ? {} : { always }) };
    }
  }
  };

  const blocks = rewriteList(draft.blocks, workflowSequenceKeyV1('$root', 'body'));
  const onRunFailure = draft.onRunFailure && rewriteList(draft.onRunFailure, workflowSequenceKeyV1('$root', 'failure'), draft.blocks.length);
  const alwaysAtEnd = draft.alwaysAtEnd && rewriteList(draft.alwaysAtEnd, workflowSequenceKeyV1('$root', 'always'), draft.blocks.length + (draft.onRunFailure?.length ?? 0));
  return blocks === draft.blocks && onRunFailure === draft.onRunFailure && alwaysAtEnd === draft.alwaysAtEnd
    ? draft : { ...draft, blocks, ...(onRunFailure === undefined ? {} : { onRunFailure }),
      ...(alwaysAtEnd === undefined ? {} : { alwaysAtEnd }) };
}

/** The editor and edit Action share the same authored-name mutation. */
export function setWorkflowBlockName<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft, blockId: string, name: string | undefined,
): TDraft {
  const normalized = WorkflowBlockNameV1Schema.parse(name);
  return updateWorkflowBlock(draft, blockId, (block) => {
    if (block.name === normalized) return block;
    const { name: _name, ...unnamed } = block;
    return normalized === undefined ? unnamed : { ...unnamed, name: normalized };
  });
}

/** Names one lane of a Side by side group; a blank name restores its "Lane {n}" caption. */
export function setWorkflowParallelBranchName<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft, parallelId: string, branchId: string, name: string | undefined,
): TDraft {
  const normalized = WorkflowBlockNameV1Schema.parse(name);
  return updateWorkflowBlock(draft, parallelId, (block) => {
    if (block.kind !== 'parallel') return block;
    let changed = false;
    const branches = block.branches.map((branch) => {
      if (branch.id !== branchId || branch.name === normalized) return branch;
      changed = true;
      const { name: _name, ...unnamed } = branch;
      return normalized === undefined ? unnamed : { ...unnamed, name: normalized };
    });
    return changed ? { ...block, branches } : block;
  });
}

/**
 * What a step added here reads by default: the result of the step immediately
 * before it in the same scope.
 *
 * The plan's "adding a second step defaults to the previous result" is a fact
 * about the insertion point, not about the block kind, so it is resolved here
 * rather than inside the context-free `createWorkflowBlock` factory. Only an
 * immediately preceding **step** produces one unambiguous result; a parallel
 * group, loop or condition needs the author to name which branch or iteration
 * they mean, so those insert with no input rather than a guessed one.
 */
export function resolvePreviousResultInputForInsertion(
  draft: WorkflowDefinitionDraftV1,
  params: Readonly<{ list: WorkflowBlockListRef; afterBlockId?: string | null; index?: number }>,
): WorkflowAuthoredResultReference | null {
  const siblings = getWorkflowBlockList(draft, params.list) ?? [];
  const anchorIndex = params.index !== undefined
    ? params.index - 1
    : params.afterBlockId == null
    ? siblings.length - 1
    : siblings.findIndex((block) => block.id === params.afterBlockId);
  const previous = anchorIndex < 0 ? undefined : siblings[anchorIndex];
  if (previous === undefined || previous.kind !== 'step') return null;
  return { kind: 'result', producer: { blockId: previous.id, scope: { kind: 'current' } }, path: [] };
}

/** How `rewriteWorkflowBlockReferences` rewrites one block's typed references; `child` rewrites nested blocks. */
export type WorkflowBlockReferenceRewrite = Readonly<{
  reference: (ref: WorkflowValueReference) => WorkflowValueReference;
  producer: (ref: WorkflowAuthoredProducerRef) => WorkflowAuthoredProducerRef;
  inputName: (name: string) => string;
  child: (block: WorkflowBlock) => WorkflowBlock;
}>;

const keep = <T,>(value: T): T => value;
const READ_ONLY_REWRITE = { producer: keep, inputName: keep, child: keep } as const;

/** Map each operand and the operands used to select its producer. */
export function createWorkflowReferenceMapper(
  rewrite: Pick<WorkflowBlockReferenceRewrite, 'reference' | 'producer'>,
): Pick<WorkflowBlockReferenceRewrite, 'reference' | 'producer'> {
  function producer(ref: WorkflowAuthoredProducerRef): WorkflowAuthoredProducerRef {
    if (ref.scope.kind === 'item') {
      const index = reference(ref.scope.index);
      if (index !== ref.scope.index) return rewrite.producer({ ...ref, scope: { ...ref.scope, index } });
    }
    return rewrite.producer(ref);
  }

  function reference(ref: WorkflowValueReference): WorkflowValueReference {
    // Let path rewrites resolve against the original producer before remapping its identity.
    const mapped = rewrite.reference(ref);
    if (mapped.kind === 'session_context' && mapped.session) {
      const session = reference(mapped.session);
      if (session.kind === 'result' || (session.kind === 'session' && session.field === 'sessionId')) {
        return session === mapped.session ? mapped : { ...mapped, session: session.kind === 'session' ? { ...session, field: 'sessionId' } : session };
      }
    }
    if (!('producer' in mapped)) return mapped;
    const source = producer(mapped.producer);
    return source === mapped.producer ? mapped : { ...mapped, producer: source };
  }

  return { reference, producer };
}

/**
 * The one map of where a block holds typed references (inputs, conditions,
 * Action fields, loop sources, conversation/workspace producers). Copy, the
 * result-field consumer list and rename-with-consumers all go through it, so a
 * new reference-bearing field is added once.
 */
export function rewriteWorkflowBlockReferences(block: WorkflowBlock, rewrite: WorkflowBlockReferenceRewrite): WorkflowBlock {
  const { reference, producer } = createWorkflowReferenceMapper(rewrite);
  const condition = (value: WorkflowCondition): WorkflowCondition => {
    if (isWorkflowSeriesCondition(value)) return { ...value, series: reference(value.series) as typeof value.series };
    switch (value.kind) {
      case 'list_changed': return { ...value, producer: producer(value.producer) };
      case 'exists': return { ...value, value: reference(value.value) };
      case 'compare': return { ...value, left: reference(value.left), right: reference(value.right) };
      case 'all':
      case 'any': return { ...value, conditions: value.conditions.map(condition) };
      case 'not': return { ...value, condition: condition(value.condition) };
    }
  };
  const guarded = 'onlyWhen' in block && block.onlyWhen !== undefined ? { onlyWhen: condition(block.onlyWhen) } : {};
  const failure = 'onFailure' in block && block.onFailure?.steps !== undefined
    ? { onFailure: { ...block.onFailure, steps: block.onFailure.steps.map(rewrite.child) } } : {};
  const leaf = (evaluator: WorkflowStep | WorkflowActionLeafV1): WorkflowStep | WorkflowActionLeafV1 => {
    const rewritten = rewrite.child(evaluator);
    return rewritten.kind === 'step' || rewritten.kind === 'action' ? rewritten : evaluator;
  };
  const selection = 'execution' in block ? block.execution : undefined;
  const execution = selection === undefined ? {} : { execution: {
    ...selection,
    ...(selection.engine && 'kind' in selection.engine && selection.engine.kind === 'input'
      ? { engine: { ...selection.engine, name: rewrite.inputName(selection.engine.name) } } : {}),
    ...(selection.participant?.kind === 'input'
      ? { participant: { ...selection.participant, name: rewrite.inputName(selection.participant.name) } } : {}),
    ...(selection.conversation?.kind === 'from_step' ? { conversation: {
      ...selection.conversation, producer: producer(selection.conversation.producer),
    } } : {}),
    ...(selection.conversation?.kind === 'input' ? { conversation: {
      ...selection.conversation, name: rewrite.inputName(selection.conversation.name),
    } } : {}),
    ...(selection.workspace?.kind === 'new_worktree' ? { workspace: {
      ...selection.workspace,
      ...(selection.workspace.source.kind === 'step' ? { source: {
        ...selection.workspace.source, producer: producer(selection.workspace.source.producer),
      } } : {}),
      ...(selection.workspace.taskStart ? { taskStart: producer(selection.workspace.taskStart) } : {}),
      ...(selection.workspace.baseRevision ? { baseRevision: {
        ...selection.workspace.baseRevision, producer: producer(selection.workspace.baseRevision.producer),
      } } : {}),
    } } : {}),
    ...(selection.workspace?.kind === 'from_step' ? { workspace: {
      ...selection.workspace, producer: producer(selection.workspace.producer),
    } } : {}),
  } };
  const rewriteMetricReaction = <T extends { notifyBlockId: string }>(reaction: T): T => ({
    ...reaction, notifyBlockId: producer({ blockId: reaction.notifyBlockId, scope: { kind: 'current' } }).blockId,
  });
  switch (block.kind) {
    case 'step': return {
      ...block, ...guarded, ...failure, ...execution,
      input: block.input.map(reference),
      ...(block.imageInputs ? { imageInputs: block.imageInputs.map(image => reference(image) as typeof image) } : {}),
      ...(block.discussionReplyTo ? { discussionReplyTo: producer(block.discussionReplyTo) } : {}),
      ...(block.metricReaction && 'notifyBlockId' in block.metricReaction
        ? { metricReaction: rewriteMetricReaction(block.metricReaction) } : {}),
    };
    case 'action': return {
      ...block, ...guarded, ...failure, ...execution,
      ...(block.metricReaction && 'notifyBlockId' in block.metricReaction
        ? { metricReaction: rewriteMetricReaction(block.metricReaction) } : {}),
      ...(block.canvasDiscussionPublication ? { canvasDiscussionPublication: {
        result: producer(block.canvasDiscussionPublication.result),
      } } : {}),
      input: Object.fromEntries(Object.entries(block.input).map(([key, value]) => [key,
        mapWorkflowActionFieldReferencesV1(value, (item) => item.kind === 'origin_session_id' ? item : reference(item))])),
    };
    case 'workflow': return { ...block, ...guarded, ...failure, ...execution,
      ...(block.metricReaction && 'notifyBlockId' in block.metricReaction
        ? { metricReaction: rewriteMetricReaction(block.metricReaction) } : {}),
      input: Object.fromEntries(Object.entries(block.input).map(([key, value]) => [key, reference(value)])),
    };
    case 'wait': return { ...block, ...guarded, ...failure, ...execution,
      ...(block.input === undefined ? {} : { input: block.input.map(reference) }),
      ...(block.waitEndsAtFrom === undefined ? {} : { waitEndsAtFrom: reference(block.waitEndsAtFrom) }) };
    case 'code': return { ...block, ...guarded, ...failure, ...execution, input: block.input.map(reference) };
    case 'finish': return { ...block, ...guarded,
      ...(block.summary === undefined ? {} : { summary: reference(block.summary) }) };
    case 'parallel': return { ...block, ...guarded, branches: block.branches.map((branch) => ({ ...branch, blocks: branch.blocks.map(rewrite.child) })) };
    case 'if': return { ...block, ...guarded, when: condition(block.when), then: block.then.map(rewrite.child), otherwise: block.otherwise.map(rewrite.child) };
    case 'group': return { ...block, ...guarded, body: block.body.map(rewrite.child),
      ...(block.always === undefined ? {} : { always: block.always.map(rewrite.child) }) };
    case 'loop': {
      const repetition = block.repetition;
      const maxIterations = 'maxIterations' in repetition && typeof repetition.maxIterations !== 'number'
        ? { ...repetition.maxIterations, name: rewrite.inputName(repetition.maxIterations.name) }
        : 'maxIterations' in repetition ? repetition.maxIterations : undefined;
      const rewritten = repetition.kind === 'count' ? { ...repetition, count: reference(repetition.count) }
        : repetition.kind === 'items' ? { ...repetition, items: reference(repetition.items) }
        : repetition.kind === 'until' ? {
          ...repetition, maxIterations: maxIterations!, stopWhen: condition(repetition.stopWhen),
          ...(typeof repetition.maxElapsedMs === 'object' ? {
            maxElapsedMs: { ...repetition.maxElapsedMs, name: rewrite.inputName(repetition.maxElapsedMs.name) },
          } : {}),
        }
        : { ...repetition, maxIterations: maxIterations!, evaluator: leaf(repetition.evaluator) };
      return { ...block, ...guarded, body: block.body.map(rewrite.child), repetition: rewritten } as WorkflowBlock;
    }
  }
}

/** Copies one authored subtree, remapping only typed references to copied identities. */
export function copyWorkflowBlocks(
  blocks: readonly WorkflowBlock[],
  takenIds: ReadonlySet<string>,
  inputs: ReadonlyMap<string, string> = new Map(),
): Readonly<{
  blocks: readonly WorkflowBlock[];
  remapResult: (ref: WorkflowAuthoredResultReference) => WorkflowAuthoredResultReference;
  remapReference: (ref: WorkflowValueReference) => WorkflowValueReference;
}> {
  const occupied = new Set(takenIds);
  const ids = new Map<string, string>();
  const sourceBlocks = walkWorkflowBlocks(blocks);
  for (const block of sourceBlocks) {
    for (const id of [block.id, ...(block.kind === 'parallel' ? block.branches.map((branch) => branch.id) : [])]) {
      let next = id;
      for (let suffix = 2; occupied.has(next); suffix += 1) next = `${id}-${suffix}`;
      occupied.add(next);
      ids.set(id, next);
    }
  }
  const walkResultPath = createWorkflowResultPathWalker(sourceBlocks);
  const producer = (ref: WorkflowAuthoredProducerRef): WorkflowAuthoredProducerRef => ({ ...ref,
    blockId: ids.get(ref.blockId) ?? ref.blockId,
    scope: ref.scope.kind === 'item'
      ? { ...ref.scope, loopBlockId: ids.get(ref.scope.loopBlockId) ?? ref.scope.loopBlockId }
      : ref.scope.kind === 'previous_iteration'
        ? { ...ref.scope, loopBlockId: ids.get(ref.scope.loopBlockId) ?? ref.scope.loopBlockId } : ref.scope,
  });
  const result = <T extends WorkflowResultPathReference>(ref: T): T => {
    const path = [...ref.path];
    walkResultPath(ref, (id, index) => { path[index] = ids.get(id) ?? id; });
    return { ...ref, path };
  };
  const reference = (ref: WorkflowValueReference): WorkflowValueReference => {
    switch (ref.kind) {
      case 'input': return { ...ref, name: inputs.get(ref.name) ?? ref.name };
      case 'result':
      case 'loop_trailing_count': return result(ref);
      default: return ref;
    }
  };
  const copy = (block: WorkflowBlock): WorkflowBlock => {
    const rewritten = rewriteWorkflowBlockReferences(block, {
      reference, producer, inputName: (name) => inputs.get(name) ?? name, child: copy,
    });
    const id = ids.get(block.id)!;
    return rewritten.kind === 'parallel'
      ? { ...rewritten, id, branches: rewritten.branches.map((branch) => ({ ...branch, id: ids.get(branch.id)! })) }
      : { ...rewritten, id };
  };
  const mapper = createWorkflowReferenceMapper({ reference, producer });
  return { blocks: blocks.map(copy),
    remapResult: ref => mapper.reference(ref) as WorkflowAuthoredResultReference, remapReference: mapper.reference };
}

/** A place that reads a named result field: a block, or the workflow's final output. */
export type WorkflowResultFieldConsumer = Readonly<{ blockId: string }> | Readonly<{ finalOutput: true }>
  | Readonly<{ observationFingerprint: true }>;

type WorkflowResultPathReference = Extract<WorkflowValueReference, { kind: 'result' | 'loop_trailing_count' }>;

function createWorkflowResultPathWalker(blocks: Iterable<WorkflowBlock>) {
  const producers = new Map<string, WorkflowBlock | WorkflowParallelBranch>();
  for (const block of blocks) {
    producers.set(block.id, block);
    if (block.kind === 'parallel') for (const branch of block.branches) producers.set(branch.id, branch);
  }
  return (ref: WorkflowResultPathReference, visitChild?: (id: string, index: number) => void) => {
    const target = resolveWorkflowResultPathTarget(producers.get(ref.producer.blockId), ref.path, visitChild);
    if (!target || target.pathIndex === ref.path.length) return null;
    const { block, pathIndex: valueStart } = target;
    let pathIndex = valueStart;
    const valuePath = workflowBlockResultValuePath(block);
    for (const segment of valuePath) {
      const actual = ref.path[pathIndex];
      if (actual === WORKFLOW_IMAGE_RESULT_COUNT_FIELD && pathIndex === ref.path.length - 1) return null;
      if (actual !== segment) {
        return { producerBlockId: block.id, field: String(actual), pathIndex, outsideAnswer: true as const };
      }
      pathIndex++;
    }
    const field = ref.path[pathIndex];
    return typeof field === 'string' ? { producerBlockId: block.id, field, pathIndex } : null;
  };
}

export function findWorkflowResultPathProducer(
  blocks: readonly WorkflowBlock[],
  id: string | number | undefined,
): WorkflowBlock | WorkflowParallelBranch | undefined {
  for (const block of blocks) {
    if (block.id === id) return block;
    if (block.kind === 'parallel') {
      const branch = block.branches.find(branch => branch.id === id);
      if (branch !== undefined) return branch;
    }
  }
  return undefined;
}

/** Locate the authored output that owns the remaining path segments. */
export function resolveWorkflowResultPathTarget(
  producer: WorkflowBlock | WorkflowParallelBranch | undefined,
  path: readonly (string | number)[],
  visitChild?: (id: string, index: number) => void,
): { block: WorkflowBlock; pathIndex: number } | null {
  let pathIndex = 0;
  const selectChild = (blocks: readonly WorkflowBlock[]) => {
    const index = pathIndex++;
    const selected = findWorkflowResultPathProducer(blocks, path[index]);
    if (selected !== undefined) visitChild?.(selected.id, index);
    return selected;
  };
  while (producer !== undefined && pathIndex < path.length) {
    if (!('kind' in producer)) {
      producer = selectChild(producer.blocks);
      continue;
    }
    switch (producer.kind) {
      case 'loop': {
        const iteration = path[pathIndex++];
        if (typeof iteration !== 'number' && iteration !== 'last') return null;
        if (producer.repetition.kind === 'items' && path[pathIndex++] !== 'results') return null;
        producer = selectChild(producer.body);
        break;
      }
      case 'parallel': {
        const index = path[pathIndex++];
        if ((typeof index !== 'number' && index !== 'last') || path[pathIndex++] !== 'results') return null;
        producer = index === 'last' ? producer.branches.at(-1) : producer.branches[index];
        break;
      }
      case 'if':
        producer = selectChild([...producer.then, ...producer.otherwise]);
        break;
      case 'group':
        producer = selectChild(workflowGroupInvocationBlocksV1(producer));
        break;
      default:
        return { block: producer, pathIndex };
    }
  }
  return producer !== undefined && 'kind' in producer ? { block: producer, pathIndex } : null;
}

export function resolveWorkflowBranchLeafResultPathTarget(
  branch: WorkflowParallelBranch,
  path: readonly (string | number)[],
): ReturnType<typeof resolveWorkflowResultPathTarget> {
  let members = 0;
  const target = resolveWorkflowResultPathTarget(branch, path, () => { members += 1; });
  // A nested loop or parallel occurrence needs another scope marker.
  return target?.pathIndex === members ? target : null;
}

export function resolveWorkflowDraftResultPathTarget(
  draft: WorkflowDraftLists,
  producerId: string,
  path: readonly (string | number)[],
): ReturnType<typeof resolveWorkflowResultPathTarget> {
  const { blocksById, branchesById } = getWorkflowDraftBlockIndex(draft);
  return resolveWorkflowResultPathTarget(blocksById.get(producerId) ?? branchesById.get(producerId), path);
}

/** Type a single declared input read without a projection. */
export function readWorkflowAuthoredInputType(
  input: WorkflowInputDefinition | undefined,
  path?: readonly (string | number)[],
): WorkflowResultListItemType | undefined {
  if (input === undefined || input.multiple || path?.length) return undefined;
  switch (input.valueType) {
    case 'string': return 'text';
    case 'number':
    case 'boolean': return input.valueType;
    default: return undefined;
  }
}

/** Type an authored comparison operand that reads a result or counts a run of matching results. */
export function readWorkflowAuthoredComparisonField(
  reference: WorkflowResultPathReference,
  target?: NonNullable<ReturnType<typeof resolveWorkflowResultPathTarget>>,
  projection = target === undefined ? null : projectWorkflowBlockResultFields(target.block),
): Pick<WorkflowResultField, 'type' | 'choices' | 'itemType'> | undefined {
  if (reference.kind === 'loop_trailing_count') return { type: 'number' };
  if (target === undefined) return undefined;
  const { block, pathIndex } = target;
  const path = reference.path.slice(pathIndex);
  if (path.length === 1 && path[0] === WORKFLOW_IMAGE_RESULT_COUNT_FIELD && workflowBlockResultValuePath(block).length > 0) {
    return { type: 'number' };
  }
  if (block.kind === 'action') {
    const type = readWorkflowMetricSeriesValueTypeV1(block.actionId, path);
    if (type !== undefined) return { type };
  }
  if (projection?.kind !== 'fields') return undefined;
  const selector = path.at(-1);
  if (typeof selector === 'number' || selector === 'last') {
    const listPath = path.slice(0, -1);
    const list = projection.fields.find(field => field.type === 'list' && sameStrictJsonValue(field.path, listPath));
    if (list?.itemType !== undefined) return { type: list.itemType };
  }
  return projection.fields.find(field => sameStrictJsonValue(field.path, path));
}

/** Read the list of the nearest enclosing For each, even through a nested Repeat. */
export function resolveWorkflowItemsReferenceInScope(
  draft: WorkflowDraftLists,
  levels: readonly WorkflowLexicalScope[],
): WorkflowValueReference | undefined {
  const scope = levels.filter(level => level.loop?.kind === 'items').at(-1);
  if (scope?.loop === undefined) return undefined;
  const loop = getWorkflowDraftBlockIndex(draft).blocksById.get(scope.loop.blockId);
  return loop?.kind === 'loop' && loop.repetition.kind === 'items' ? loop.repetition.items : undefined;
}

export function readWorkflowAuthoredItemType(
  draft: WorkflowDraftLists,
  source: WorkflowValueReference | undefined,
): WorkflowResultListItemType | undefined {
  if (source?.kind === 'literal' && Array.isArray(source.value) && source.value.length > 0) {
    const type = typeof source.value[0];
    if ((type === 'string' || type === 'number' || type === 'boolean')
      && source.value.every(item => typeof item === type)) return type === 'string' ? 'text' : type;
  }
  if (source?.kind === 'result') {
    const target = resolveWorkflowDraftResultPathTarget(draft, source.producer.blockId, source.path);
    const field = readWorkflowAuthoredComparisonField(source, target ?? undefined);
    if (field?.type === 'list') return field.itemType;
  }
  return undefined;
}

/** Resolve an authored result path through container outputs to its leaf field. */
export function createWorkflowResultFieldLocator(
  blocks: readonly WorkflowBlock[],
): (reference: WorkflowValueReference) => Readonly<{ producerBlockId: string; field: string; pathIndex: number; outsideAnswer?: true }> | null {
  const walkResultPath = createWorkflowResultPathWalker(walkWorkflowBlocks(blocks));
  return (ref) => ref.kind === 'result' || ref.kind === 'loop_trailing_count' ? walkResultPath(ref) : null;
}

function readsResultField(locate: ReturnType<typeof createWorkflowResultFieldLocator>, producerBlockId: string, field: string) {
  return (ref: WorkflowValueReference): number | null => {
    const location = locate(ref);
    return location?.producerBlockId === producerBlockId && !location.outsideAnswer && location.field === field ? location.pathIndex : null;
  };
}

/** Every block and workflow output that reads a field of the producer result. */
export function listWorkflowResultFieldConsumers(
  draft: WorkflowDefinitionDraftV1,
  producerBlockId: string,
  field: string,
): readonly WorkflowResultFieldConsumer[] {
  const blocks = workflowDefinitionInvocationBlocksV1(draft);
  const reads = readsResultField(createWorkflowResultFieldLocator(blocks), producerBlockId, field);
  const consumers: WorkflowResultFieldConsumer[] = [];
  for (const block of walkWorkflowBlocks(blocks)) {
    let found = false;
    rewriteWorkflowBlockReferences(block, { ...READ_ONLY_REWRITE, reference: (ref) => { if (reads(ref) !== null) found = true; return ref; } });
    if (found) consumers.push({ blockId: block.id });
  }
  const root = createWorkflowReferenceMapper({ producer: keep, reference: ref => {
    if (reads(ref) !== null) readsField = true;
    return ref;
  } });
  let readsField = false;
  if (draft.finalOutput !== undefined) {
    root.reference(draft.finalOutput);
    if (readsField) consumers.push({ finalOutput: true });
  }
  readsField = false;
  if (draft.observationFingerprint !== undefined) {
    root.reference(draft.observationFingerprint);
    if (readsField) consumers.push({ observationFingerprint: true });
  }
  return consumers;
}

/**
 * Renames one named result field and every reference that reads it, as one
 * edit (04 §6.1 "Rename everywhere"). Returns the same draft when the producer
 * has no such named field or the new name is taken.
 */
export function renameWorkflowResultField<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  producerBlockId: string,
  from: string,
  to: string,
): TDraft {
  const name = to.trim();
  const producerBlock = findWorkflowBlock(draft, producerBlockId);
  if (producerBlock === null || (producerBlock.kind !== 'step' && producerBlock.kind !== 'wait' && producerBlock.kind !== 'code')) return draft;
  if (producerBlock.kind === 'step' && producerBlock.decisionMode !== undefined) return draft;
  const projection = projectWorkflowResultFields(producerBlock.kind === 'code' ? producerBlock.output : producerBlock.result);
  if (projection.kind !== 'fields' || !isWorkflowResultFieldNameValid(name) || name === from
    || !projection.fields.some((field) => field.name === from)
    || projection.fields.some((field) => field.name === name)) return draft;
  const result = buildWorkflowResultFieldsContract(
    projection.fields.map((field) => field.name === from ? { ...field, name } : field),
    { closed: projection.closed },
  );
  const reads = readsResultField(createWorkflowResultFieldLocator(workflowDefinitionInvocationBlocksV1(draft)), producerBlockId, from);
  const rename = (ref: WorkflowValueReference): WorkflowValueReference => {
    const index = reads(ref);
    return index !== null && (ref.kind === 'result' || ref.kind === 'loop_trailing_count')
      ? { ...ref, path: ref.path.map((segment, position) => position === index ? name : segment) } : ref;
  };
  const consumers = listWorkflowResultFieldConsumers(draft, producerBlockId, from);
  const root = createWorkflowReferenceMapper({ reference: rename, producer: keep });
  let next = updateWorkflowBlock(draft, producerBlockId, (block) => (
    block.kind === 'code' ? { ...block, output: result }
      : (block.kind === 'step' || block.kind === 'wait') ? { ...block, result }
        : block
  ));
  for (const consumer of consumers) {
    if ('blockId' in consumer) {
      next = updateWorkflowBlock(next, consumer.blockId, (block) => rewriteWorkflowBlockReferences(block, { ...READ_ONLY_REWRITE, reference: rename }));
    } else if ('finalOutput' in consumer && next.finalOutput !== undefined) {
      next = { ...next, finalOutput: root.reference(next.finalOutput) as WorkflowAuthoredResultReference };
    } else if ('observationFingerprint' in consumer && next.observationFingerprint !== undefined) {
      next = { ...next, observationFingerprint: root.reference(next.observationFingerprint) };
    }
  }
  return next;
}

export function duplicateWorkflowBlock<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft, blockId: string,
): Readonly<{ draft: TDraft; blockId: string | null }> {
  if (hasPositionalWorkflowBranches(draft)) return { draft, blockId: null };
  const source = findWorkflowBlock(draft, blockId);
  const list = findWorkflowBlockListRef(draft, blockId);
  if (source === null || list === null) return { draft, blockId: null };
  const copy = copyWorkflowBlocks([source], collectWorkflowBlockIds(draft)).blocks[0]!;
  return { draft: insertPreparedWorkflowBlock(draft, { list, block: copy, afterBlockId: blockId }), blockId: copy.id };
}

/**
 * A place between the blocks of one list, as a structured canvas draws it: `index` 0 is before the
 * first block and `index` = length is after the last, counted in the list as it stands.
 */
export type WorkflowBlockSlot = Readonly<{ list: WorkflowBlockListRef; index: number }>;

export function insertWorkflowBlock<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  params: Readonly<{ list: WorkflowBlockListRef; block: WorkflowBlock; afterBlockId?: string | null; index?: number }>,
): TDraft {
  return hasPositionalWorkflowBranches(draft) ? draft : insertPreparedWorkflowBlock(draft, params);
}

function insertPreparedWorkflowBlock<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  params: Readonly<{ list: WorkflowBlockListRef; block: WorkflowBlock; afterBlockId?: string | null; index?: number }>,
): TDraft {
  return mapDraftBlockList(draft, params.list, (list) => {
    const anchor = params.index !== undefined
      ? Math.min(Math.max(params.index, 0), list.length)
      : params.afterBlockId == null
      ? list.length
      : list.findIndex((block) => block.id === params.afterBlockId) + 1;
    const position = anchor <= 0 && params.index === undefined ? list.length : anchor;
    return [...list.slice(0, position), params.block, ...list.slice(position)];
  });
}

function prepareWorkflowBlockMove(draft: WorkflowDraftLists, blockId: string, slot: WorkflowBlockSlot): Readonly<{
  block: WorkflowBlock;
  index: number;
}> | null {
  const draftIndex = getWorkflowDraftBlockIndex(draft);
  if (draftIndex.hasPositionalBranches || !draftIndex.placeByBlockId.has(blockId)) return null;
  const block = draftIndex.blocksById.get(blockId);
  const destination = getWorkflowBlockList(draft, slot.list, id => draftIndex.blocksById.get(id));
  if (!block || !destination || !Number.isSafeInteger(slot.index) || slot.index < 0 || slot.index > destination.length) return null;

  // A container cannot move into one of its own lists.
  for (let ownerId = workflowListOwnerId(slot.list); ownerId !== undefined; ownerId = draftIndex.parentBlockIdByBlockId.get(ownerId)) {
    if (ownerId === blockId) return null;
  }
  if (destination[slot.index]?.id === blockId || destination[slot.index - 1]?.id === blockId) return null;
  const source = draftIndex.placeByBlockId.get(blockId)!;
  const inDestination = destination[source.index]?.id === blockId;
  return { block, index: inDestination && source.index < slot.index ? slot.index - 1 : slot.index };
}

/** Previews the same move the edit owner can apply, without writing the draft. */
export function canMoveWorkflowBlockToSlot(draft: WorkflowDraftLists, blockId: string, slot: WorkflowBlockSlot): boolean {
  return prepareWorkflowBlockMove(draft, blockId, slot) !== null;
}

/** Move the existing ID to an authored slot so its references and the report survive. */
export function moveWorkflowBlockToSlot<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
  slot: WorkflowBlockSlot,
): TDraft {
  const move = prepareWorkflowBlockMove(draft, blockId, slot);
  return move === null ? draft : insertPreparedWorkflowBlock(detachWorkflowBlock(draft, blockId), { list: slot.list, ...move });
}

/**
 * Removes a block and reports the references that became invalid, so the editor
 * can show them for repair instead of silently retargeting them to a
 * neighbouring step.
 */
/**
 * Exactly where a removed block sat, so an Undo can put it back rather than
 * append it. It is a coordinate, not a snapshot of the whole draft: restoring
 * therefore composes with any edit made in between instead of reverting it.
 */
export type WorkflowBlockRemoval = Readonly<{
  list: WorkflowBlockListRef;
  index: number;
  block: WorkflowBlock;
}>;

type WorkflowBlockRemovalResult<TDraft> = Readonly<{
  draft: TDraft;
  removed: WorkflowBlock | null;
  removal: WorkflowBlockRemoval | null;
}>;

type WorkflowRemovableBlocks = WorkflowDraftLists & Pick<WorkflowDefinitionDraftV1, 'finalOutput' | 'observationFingerprint'>;

export function removeWorkflowBlock<TDraft extends WorkflowRemovableBlocks>(
  draft: TDraft,
  blockId: string,
): WorkflowBlockRemovalResult<TDraft> {
  return hasPositionalWorkflowBranches(draft) ? { draft, removed: null, removal: null } : removePreparedWorkflowBlock(draft, blockId);
}

function removePreparedWorkflowBlock<TDraft extends WorkflowRemovableBlocks>(
  draft: TDraft,
  blockId: string,
): WorkflowBlockRemovalResult<TDraft> {
  const removed = findWorkflowBlock(draft, blockId);
  if (removed === null) return { draft, removed: null, removal: null };
  const listRef = findWorkflowBlockListRef(draft, blockId);
  if (listRef === null) return { draft, removed: null, removal: null };

  let removedIndex = -1;
  const updated = mapDraftBlockList(draft, listRef, (list) => {
    const index = list.findIndex((block) => block.id === blockId);
    if (index < 0) return list;
    removedIndex = index;
    return [...list.slice(0, index), ...list.slice(index + 1)];
  });
  const removal: WorkflowBlockRemoval | null = removedIndex < 0
    ? null
    : { list: listRef, index: removedIndex, block: removed };
  let next = updated;
  if (next.finalOutput?.producer.blockId === blockId) {
    const { finalOutput: _dropped, ...rest } = next;
    next = rest as TDraft;
  }
  const observation = next.observationFingerprint;
  if (observation !== undefined && 'producer' in observation && observation.producer?.blockId === blockId) {
    const { observationFingerprint: _dropped, ...rest } = next;
    next = rest as TDraft;
  }
  return { draft: next, removed, removal };
}

/**
 * Puts a removed block back at its recorded position.
 *
 * The index is clamped to the list's current length, because the author may
 * have added or removed siblings before pressing Undo; restoring must not throw
 * away that work or fail. The editor's draft history owns restoring any
 * definition-level reference cleared by the removal.
 */
export function restoreWorkflowBlock<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  removal: WorkflowBlockRemoval,
): TDraft {
  if (hasPositionalWorkflowBranches(draft) || findWorkflowBlock(draft, removal.block.id) !== null) return draft;
  return mapDraftBlockList(draft, removal.list, (list) => {
    const position = Math.min(Math.max(removal.index, 0), list.length);
    return [...list.slice(0, position), removal.block, ...list.slice(position)];
  });
}

/**
 * Takes a block out of its list without touching anything else the author
 * chose.
 *
 * Relocation and deletion are different intents: deleting a producer must clear
 * a `finalOutput` that named it, while moving the same block elsewhere must
 * not. Reusing the deletion helper for a move silently erased that selection,
 * so the two now have separate primitives and `removeWorkflowBlock` stays the
 * only destructive one.
 */
function detachWorkflowBlock<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
): TDraft {
  const listRef = findWorkflowBlockListRef(draft, blockId);
  if (listRef === null) return draft;
  return mapDraftBlockList(draft, listRef, (list) => {
    const index = list.findIndex((block) => block.id === blockId);
    return index < 0 ? list : [...list.slice(0, index), ...list.slice(index + 1)];
  });
}

export type WorkflowBlockMoveDirection = 'up' | 'down' | 'in' | 'out';

/**
 * Keyboard- and screen-reader-reachable reordering. `in` nests a block into the
 * container immediately above it; `out` lifts it to the enclosing list right
 * after that container. Ids never change, so references survive the move and an
 * invalid one stays visible for repair.
 */
export function moveWorkflowBlock<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
  direction: WorkflowBlockMoveDirection,
): TDraft {
  return hasPositionalWorkflowBranches(draft) ? draft : movePreparedWorkflowBlock(draft, blockId, direction);
}

function movePreparedWorkflowBlock<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
  direction: WorkflowBlockMoveDirection,
): TDraft {
  const listRef = findWorkflowBlockListRef(draft, blockId);
  if (listRef === null) return draft;
  const block = findWorkflowBlock(draft, blockId);
  if (block === null) return draft;

  if (direction === 'up' || direction === 'down') {
    return mapDraftBlockList(draft, listRef, (list) => {
      const index = list.findIndex((entry) => entry.id === blockId);
      const target = direction === 'up' ? index - 1 : index + 1;
      if (index < 0 || target < 0 || target >= list.length) return list;
      const next = [...list];
      next[index] = list[target]!;
      next[target] = list[index]!;
      return next;
    });
  }

  if (direction === 'in') {
    const siblings = getWorkflowBlockList(draft, listRef) ?? [];
    const previous = siblings[siblings.findIndex(entry => entry.id === blockId) - 1];
    if (!previous || previous.kind === 'step') return draft;
    const destination = resolveDefaultChildListRef(previous);
    if (destination === null) return draft;
    return insertPreparedWorkflowBlock(detachWorkflowBlock(draft, blockId), { list: destination, block });
  }

  const containerId = workflowListOwnerId(listRef);
  if (containerId === undefined) return draft;
  const outerList = findWorkflowBlockListRef(draft, containerId);
  if (outerList === null) return draft;
  return insertPreparedWorkflowBlock(detachWorkflowBlock(draft, blockId), {
    list: outerList,
    block,
    afterBlockId: containerId,
  });
}

function resolveDefaultChildListRef(container: WorkflowBlock): WorkflowBlockListRef | null {
  switch (container.kind) {
    case 'parallel': {
      const branch = container.branches[0];
      return branch === undefined
        ? null
        : { kind: 'parallelBranch', parallelId: container.id, branchId: branch.id };
    }
    case 'loop':
      return { kind: 'loopBody', loopId: container.id };
    case 'if':
      return { kind: 'ifThen', ifId: container.id };
    case 'group':
      return { kind: 'groupBody', groupId: container.id };
    case 'step':
    case 'action':
    case 'workflow':
    case 'wait':
    case 'code':
    case 'finish':
      return null;
  }
}

// ---------------------------------------------------------------------------
// Block creation
// ---------------------------------------------------------------------------

/**
 * Stable ids are assigned at object creation, before validation or save, so a
 * structured block never enters the optional-id dialect the Protocol rejects.
 */
export function createWorkflowBlockId(prefix: string, takenIds: ReadonlySet<string>): string {
  let ordinal = 1;
  while (takenIds.has(`${prefix}-${ordinal}`)) ordinal += 1;
  return `${prefix}-${ordinal}`;
}

export type WorkflowBlockKind = 'step' | 'code' | 'finish' | 'group' | 'parallel' | 'loop' | 'if';

export function createWorkflowBlock(
  kind: WorkflowBlockKind,
  takenIds: ReadonlySet<string>,
): WorkflowBlock {
  const assigned = new Set(takenIds);
  const nextId = (prefix: string): string => {
    const id = createWorkflowBlockId(prefix, assigned);
    assigned.add(id);
    return id;
  };
  const emptyStep = (): WorkflowStep => ({
    kind: 'step',
    id: nextId('step'),
    document: { text: '', references: [], attachments: [] },
    input: [],
    result: { kind: 'text' },
  });

  switch (kind) {
    case 'step':
      return emptyStep();
    case 'code':
      return {
        kind: 'code',
        id: nextId('code'),
        name: 'Check (JavaScript)',
        code: 'return { outcome: "no_work", summary: "Nothing to do" };',
        timeoutMs: 30_000,
        input: [],
      };
    case 'finish':
      return {
        kind: 'finish',
        id: nextId('finish'),
        name: 'Nothing to do',
        outcome: 'no_work',
      };
    case 'group':
      return { kind: 'group', id: nextId('group'), body: [emptyStep()] };
    case 'parallel': {
      const id = nextId('parallel');
      return {
        kind: 'parallel',
        id,
        // Structured parallel blocks carry their failure policy explicitly.
        failurePolicy: 'fail_stop',
        branches: [
          { id: nextId('branch'), blocks: [emptyStep()] },
          { id: nextId('branch'), blocks: [emptyStep()] },
        ],
      };
    }
    case 'loop': {
      const id = nextId('loop');
      return {
        kind: 'loop',
        id,
        repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
        body: [emptyStep()],
      };
    }
    case 'if': {
      const id = nextId('if');
      return {
        kind: 'if',
        id,
        when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [emptyStep()],
        otherwise: [],
      };
    }
  }
}

/** What a new step-kind block starts from: the Action or workflow it calls, or nothing (Wait). */
export type WorkflowLeafBlockSeed =
  /** `name` is for an Action a reader cannot name from the id alone, such as a plugin's. */
  | Readonly<{ kind: 'action'; actionId: string; name?: string }>
  | Readonly<{ kind: 'workflow'; workflowRef: string }>
  | Readonly<{ kind: 'wait' }>;

/**
 * The step kinds beside the Agent step (U4): an Action call, a nested
 * workflow, or a Wait for you. Each is created complete enough to parse, with
 * its fields unbound; the author binds them next. An Action leaf never names a
 * `workflow.run.*` Action — composition is the Workflow leaf.
 */
export function createWorkflowLeafBlock(seed: WorkflowLeafBlockSeed, takenIds: ReadonlySet<string>): WorkflowBlock {
  switch (seed.kind) {
    case 'action':
      return WorkflowActionLeafV1Schema.parse({
        kind: 'action', id: createWorkflowBlockId('action', takenIds), actionId: seed.actionId, input: {}, ...(seed.name ? { name: seed.name } : {}),
      });
    case 'workflow':
      return {
        kind: 'workflow', id: createWorkflowBlockId('workflow', takenIds),
        workflowRef: WorkflowDefinitionIdV1Schema.parse(seed.workflowRef), input: {},
      };
    case 'wait':
      return {
        kind: 'wait', id: createWorkflowBlockId('wait', takenIds),
        document: { text: '', references: [], attachments: [] },
      };
  }
}

export function createWorkflowParallelBranch(takenIds: ReadonlySet<string>): WorkflowParallelBranch {
  const assigned = new Set(takenIds);
  const branchId = createWorkflowBlockId('branch', assigned);
  assigned.add(branchId);
  return {
    id: branchId,
    blocks: [{
      kind: 'step',
      id: createWorkflowBlockId('step', assigned),
      document: { text: '', references: [], attachments: [] },
      input: [],
      result: { kind: 'text' },
    }],
  };
}

// ---------------------------------------------------------------------------
// Draft lifecycle
// ---------------------------------------------------------------------------

export function setWorkflowStepText<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
  text: string,
): TDraft {
  return updateWorkflowBlock(draft, blockId, (block) => {
    if (block.kind !== 'step' || block.document.text === text) return block;
    return { ...block, document: { ...block.document, text } };
  });
}

/** An Action has no Agent: of an Agent step's settings it takes only its own approval profile. */
function acceptsWorkflowStepExecutionField(
  block: WorkflowBlock,
  field: string,
): block is Extract<WorkflowBlock, { kind: 'step' | 'action' }> {
  return block.kind === 'step' || (block.kind === 'action' && field === 'approvalProfileId');
}

/**
 * Applies a step override. Passing `undefined` for a field removes the
 * override so the step inherits again; passing `null` records an explicit
 * "automatic/none" choice, and a value equal to the current default stays an
 * explicit override.
 */
export function setWorkflowStepExecutionField<TDraft extends WorkflowDefinitionDraftV1, TField extends keyof WorkflowStepExecutionSelection>(
  draft: TDraft,
  blockId: string,
  field: TField,
  value: WorkflowStepExecutionSelection[TField] | undefined,
): TDraft {
  return updateWorkflowBlock(draft, blockId, (block) => {
    if (!acceptsWorkflowStepExecutionField(block, field)) return block;
    const execution = block.execution ?? {};
    const hadField = Object.hasOwn(execution, field);
    if (value === undefined) {
      if (!hadField) return block;
      const { [field]: _removed, ...rest } = execution;
      if (Object.keys(rest).length === 0) {
        const { execution: _dropped, ...blockRest } = block;
        return blockRest as typeof block;
      }
      return { ...block, execution: rest as WorkflowStepExecutionSelection };
    }
    if (hadField && execution[field] === value) return block;
    return { ...block, execution: { ...execution, [field]: value } };
  });
}

function acceptsWorkflowStepTimeout(block: WorkflowBlock): block is Extract<WorkflowBlock, { kind: 'step' | 'action' | 'code' }> {
  return block.kind === 'step' || block.kind === 'action' || block.kind === 'code';
}

/**
 * Records the step's authored result-wait deadline exactly as chosen, or
 * removes the key so the saved definition carries no deadline at all. The
 * draft never supplies a default duration: omission means no workflow-authored
 * deadline. A value that is not yet a number is kept as the unresolved number
 * the canonical validator rejects, so the page states the repair instead of
 * silently dropping what was typed.
 */
export function setWorkflowStepTimeout<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
  timeoutMs: number | undefined,
): TDraft {
  return updateWorkflowBlock(draft, blockId, (block) => {
    if (!acceptsWorkflowStepTimeout(block)) return block;
    if (timeoutMs === undefined) {
      if (!Object.hasOwn(block, 'timeoutMs')) return block;
      const { timeoutMs: _dropped, ...rest } = block;
      return rest as WorkflowBlock;
    }
    if (Object.is(block.timeoutMs, timeoutMs)) return block;
    return { ...block, timeoutMs };
  });
}

/**
 * A block's own "Only run when" condition, or removal so it always runs. An
 * If block's condition is its structure (`when`), not this guard.
 */
export function setWorkflowBlockOnlyWhen<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
  condition: WorkflowCondition | undefined,
): TDraft {
  return updateWorkflowBlock(draft, blockId, (block) => {
    if (block.kind === 'if') return block;
    if (condition === undefined) {
      if (!Object.hasOwn(block, 'onlyWhen')) return block;
      const { onlyWhen: _dropped, ...rest } = block;
      return rest as WorkflowBlock;
    }
    return block.onlyWhen === condition ? block : { ...block, onlyWhen: condition };
  });
}

/** "Review before continuing" on an Agent step or Action: on is `true`, off is omission. */
export function setWorkflowLeafPauseForReview<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  blockId: string,
  pauseForReview: boolean,
): TDraft {
  return updateWorkflowBlock(draft, blockId, (block) => {
    if (block.kind !== 'step' && block.kind !== 'action' && block.kind !== 'code') return block;
    if (!pauseForReview) {
      if (!Object.hasOwn(block, 'pauseForReview')) return block;
      const { pauseForReview: _dropped, ...rest } = block;
      return rest as WorkflowBlock;
    }
    return block.pauseForReview === true ? block : { ...block, pauseForReview: true };
  });
}

/**
 * An Agent step's own "Runs in" class, or removal so it follows the workflow
 * default again (U5 precedence: an explicit step choice first).
 */
export function setWorkflowStepExecutionTarget<TDraft extends Pick<WorkflowDefinitionV1, 'blocks'>>(
  draft: TDraft,
  blockId: string,
  target: WorkflowLeafExecutionTargetV1['kind'] | undefined,
): TDraft {
  return updateWorkflowBlock(draft, blockId, (block) => {
    if (block.kind !== 'step') return block;
    const execution = block.execution ?? {};
    if (target === undefined) {
      if (!Object.hasOwn(execution, 'executionTarget')) return block;
      const { executionTarget: _dropped, ...rest } = execution;
      if (Object.keys(rest).length === 0) {
        const { execution: _emptied, ...blockRest } = block;
        return blockRest as WorkflowStep;
      }
      return { ...block, execution: rest };
    }
    if (execution.executionTarget?.kind === target) return block;
    return { ...block, execution: { ...execution, executionTarget: { kind: target } } };
  });
}

export function setWorkflowDefaultField<TDraft extends WorkflowDefinitionDraftV1, TField extends keyof WorkflowStepExecutionSelection>(
  draft: TDraft,
  field: TField,
  value: WorkflowStepExecutionSelection[TField] | undefined,
): TDraft {
  const hadField = Object.hasOwn(draft.defaults, field);
  if (value === undefined) {
    if (!hadField) return draft;
    const { [field]: _removed, ...rest } = draft.defaults;
    return { ...draft, defaults: rest as WorkflowStepExecutionSelection };
  }
  if (hadField && draft.defaults[field] === value) return draft;
  return { ...draft, defaults: { ...draft.defaults, [field]: value } };
}

export function setWorkflowFinalOutput<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  finalOutput: WorkflowAuthoredResultReference | null,
): TDraft {
  if (finalOutput === null) {
    if (draft.finalOutput === undefined) return draft;
    const { finalOutput: _dropped, ...rest } = draft;
    return rest as TDraft;
  }
  return { ...draft, finalOutput };
}

export function setWorkflowInputs<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  inputs: readonly WorkflowInputDefinition[],
): TDraft {
  if (draft.inputs === inputs) return draft;
  const previous = draft.inputs;
  if (previous.length !== inputs.length) return { ...draft, inputs };
  const changed = previous.flatMap((field, index) => field.name === inputs[index]?.name ? [] : [index]);
  if (changed.length !== 1) return { ...draft, inputs };
  const index = changed[0]!;
  const from = previous[index]!.name;
  const to = inputs[index]!.name;
  if (previous.some((field, i) => i !== index && (field.name === from || field.name === to))) {
    return { ...draft, inputs };
  }
  const inputName = (name: string) => name === from ? to : name;
  const reference = (ref: WorkflowValueReference): WorkflowValueReference =>
    ref.kind === 'input' && ref.name === from ? { ...ref, name: to } : ref;
  const child = (block: WorkflowBlock): WorkflowBlock => rewriteWorkflowBlockReferences(block, {
    reference, producer: keep, inputName, child,
  });
  const root = createWorkflowReferenceMapper({ reference, producer: keep });
  return { ...draft, inputs, blocks: draft.blocks.map(child),
    ...(draft.observationFingerprint === undefined ? {} : { observationFingerprint: root.reference(draft.observationFingerprint) }),
    ...(draft.finalOutput === undefined ? {} : { finalOutput: root.reference(draft.finalOutput) as WorkflowAuthoredResultReference }),
    ...(draft.onRunFailure ? { onRunFailure: draft.onRunFailure.map(child) } : {}),
    ...(draft.alwaysAtEnd ? { alwaysAtEnd: draft.alwaysAtEnd.map(child) } : {}) };
}

/** Assign only missing ids, then delegate every structural decision to the canonical schema. */
function materializeInsertedBlock(input: unknown, takenIds: ReadonlySet<string>) {
  const parsed = WorkflowInsertBlockV1Schema.safeParse(input);
  if (!parsed.success) return parsed;
  const assigned = new Set(takenIds);
  const identities: { value: Record<string, unknown>; prefix: string }[] = [];
  const pending: { raw: unknown; prefix: string }[] = [{ raw: parsed.data, prefix: parsed.data.kind }];
  while (pending.length > 0) {
    const { raw, prefix } = pending.pop()!;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const value = raw as Record<string, unknown>;
    identities.push({ value, prefix });
    const children: { raw: unknown; prefix: string }[] = [];
    const appendBlocks = (blocks: unknown): void => {
      if (!Array.isArray(blocks)) return;
      for (const block of blocks) {
        if (block && typeof block === 'object' && 'kind' in block && typeof block.kind === 'string') {
          children.push({ raw: block, prefix: block.kind });
        }
      }
    };
    if (value.kind === 'parallel' && Array.isArray(value.branches)) {
      for (const branch of value.branches) children.push({ raw: branch, prefix: 'branch' });
    } else if (prefix === 'branch') {
      appendBlocks(value.blocks);
    }
    if (value.kind !== 'parallel' && prefix !== 'branch') {
      for (const { blocks } of workflowChildLists(value, false)) appendBlocks(blocks);
    }
    if (value.kind === 'loop') {
      if (value.repetition && typeof value.repetition === 'object' && 'evaluator' in value.repetition) {
        appendBlocks([value.repetition.evaluator]);
      }
    }
    for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]!);
  }
  // Reserve every explicit identity before allocating any omitted one.
  for (const { value } of identities) if (typeof value.id === 'string') assigned.add(value.id);
  for (const { value, prefix } of identities) {
    if (value.id !== undefined) continue;
    const id = createWorkflowBlockId(prefix, assigned);
    assigned.add(id);
    value.id = id;
  }
  return WorkflowBlockSchema.safeParse(parsed.data);
}
export const WorkflowBlockListRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('root') }),
  z.strictObject({ kind: z.literal('onRunFailure') }),
  z.strictObject({ kind: z.literal('alwaysAtEnd') }),
  z.strictObject({ kind: z.literal('groupBody'), groupId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('groupAlways'), groupId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('stepFailure'), stepId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('loopBody'), loopId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('ifThen'), ifId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('ifOtherwise'), ifId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('parallelBranch'), parallelId: WorkflowBlockIdSchema, branchId: WorkflowBlockIdSchema }),
]));

type WorkflowSelectionEdit<TKind extends string, TSelection extends object, TTarget extends object> = {
  [TField in keyof TSelection]-?: { kind: TKind; field: TField; value?: TSelection[TField] } & TTarget
}[keyof TSelection];
type WorkflowSelectionEditSchema<TKind extends string, TTarget extends object> = z.ZodMiniType<
  WorkflowSelectionEdit<TKind, WorkflowStepExecutionSelection, TTarget>,
  WorkflowSelectionEdit<TKind, z.input<typeof WorkflowStepExecutionSelectionSchema>, TTarget>>;

/** One strict variant per selection field; each caller states its concrete edit type, so no generic conditional is cast. */
function selectionEditUnion(kind: 'set_default' | 'set_step_setting') {
  return z.union(Object.entries(WorkflowStepExecutionSelectionSchema.shape).map(([field, value]) => z.strictObject({
    kind: z.literal(kind), field: z.literal(field), value,
    ...(kind === 'set_step_setting' ? { blockId: WorkflowBlockIdSchema } : {}),
  })));
}

export const WorkflowDefinitionEditOpV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('insert_block'), list: WorkflowBlockListRefV1Schema, block: WorkflowInsertBlockV1Schema, afterBlockId: zMini.optional(WorkflowBlockIdSchema) }),
  z.strictObject({ kind: z.literal('replace_block'), blockId: WorkflowBlockIdSchema, block: WorkflowBlockSchema }),
  z.strictObject({ kind: z.literal('remove_block'), blockId: WorkflowBlockIdSchema }),
  z.strictObject({ kind: z.literal('move_block'), blockId: WorkflowBlockIdSchema, direction: z.enum(['up', 'down', 'in', 'out']) }),
  z.strictObject({ kind: z.literal('move_block'), blockId: WorkflowBlockIdSchema,
    slot: z.strictObject({ list: WorkflowBlockListRefV1Schema, index: z.int().check(z.nonnegative()) }) }),
  z.strictObject({ kind: z.literal('set_step_prompt'), blockId: WorkflowBlockIdSchema, text: z.string() }),
  z.strictObject({ kind: z.literal('set_block_name'), blockId: WorkflowBlockIdSchema, name: WorkflowBlockNameV1Schema }),
  selectionEditUnion('set_step_setting') as WorkflowSelectionEditSchema<'set_step_setting', { blockId: string }>,
  z.strictObject({ kind: z.literal('set_step_setting'), blockId: WorkflowBlockIdSchema, field: z.literal('timeoutMs'), value: WorkflowStepSchema.shape.timeoutMs }),
  selectionEditUnion('set_default') as WorkflowSelectionEditSchema<'set_default', object>,
  z.strictObject({ kind: z.literal('set_inputs'), inputs: z.array(WorkflowInputDefinitionSchema) }),
  z.strictObject({ kind: z.literal('upsert_role'), role: WorkflowRoleV1Schema }),
  z.strictObject({ kind: z.literal('remove_role'), roleId: RoleOverrideV1Schema.shape.roleId }),
  z.strictObject({ kind: z.literal('set_final_output'), finalOutput: zMini.nullable(WorkflowAuthoredResultReferenceSchema) }),
  z.strictObject({ kind: z.literal('rename'), name: z.string().check(z.trim(), z.minLength(1)) }),
  z.strictObject({ kind: z.literal('rename_result_field'), blockId: WorkflowBlockIdSchema, from: z.string().check(z.minLength(1)), to: z.string().check(z.trim(), z.minLength(1), z.refine(isWorkflowResultFieldNameValid)) }),
]));
export type WorkflowDefinitionEditOpV1 = z.infer<typeof WorkflowDefinitionEditOpV1Schema>;

export const WorkflowDefinitionEditRequestV1Schema = lazyZodSchema(() => z.strictObject({
  definitionId: WorkflowDefinitionIdV1Schema,
  expectedRevision: WorkflowArtifactRevisionV1Schema,
  ops: z.array(WorkflowDefinitionEditOpV1Schema).check(z.minLength(1)),
}));
export const WorkflowDefinitionEditResultV1Schema = lazyZodSchema(() => z.strictObject({
  definition: WorkflowDefinitionV1Schema,
  revision: WorkflowArtifactRevisionV1Schema,
  metadata: WorkflowDefinitionMetadataV1Schema,
  changedBlockIds: z.array(WorkflowBlockIdSchema),
}));
export type WorkflowDefinitionEditRequestV1 = z.infer<typeof WorkflowDefinitionEditRequestV1Schema>;
export type WorkflowDefinitionEditResultV1 = z.infer<typeof WorkflowDefinitionEditResultV1Schema>;

export type WorkflowDefinitionEditsResultV1<TDraft extends WorkflowDefinitionDraftV1> =
  | Readonly<{ ok: true; draft: TDraft; changedBlockIds: readonly string[] }>
  | Readonly<{ ok: false; issue: { opIndex: number; code: 'unknown_block_id' | 'invalid_target' } }>;

/** One atomic document edit owner for both the editor and the saved-definition Action. */
export function applyWorkflowDefinitionEditsV1<TDraft extends WorkflowDefinitionDraftV1>(
  draft: TDraft,
  ops: readonly WorkflowDefinitionEditOpV1[],
): WorkflowDefinitionEditsResultV1<TDraft> {
  const firstStructuralOp = ops.findIndex(op => op.kind === 'insert_block' || op.kind === 'replace_block'
    || op.kind === 'remove_block' || op.kind === 'move_block');
  if (firstStructuralOp >= 0 && hasPositionalWorkflowBranches(draft)) {
    return { ok: false, issue: { opIndex: firstStructuralOp, code: 'invalid_target' } };
  }
  let next = draft;
  const changed = new Set<string>();
  for (const [opIndex, op] of ops.entries()) {
    const fail = (code: 'unknown_block_id' | 'invalid_target'): WorkflowDefinitionEditsResultV1<TDraft> => ({ ok: false, issue: { opIndex, code } });
    const target = 'blockId' in op ? findWorkflowBlock(next, op.blockId) : null;
    if ('blockId' in op && !target) return fail('unknown_block_id');
    const before = next;
    switch (op.kind) {
      case 'insert_block': {
        const list = getWorkflowBlockList(next, op.list);
        if (!list || (op.afterBlockId !== undefined && !list.some((block) => block.id === op.afterBlockId))) return fail('invalid_target');
        const block = materializeInsertedBlock(op.block, collectWorkflowBlockIds(next));
        if (!block.success || walkWorkflowBlocks([block.data]).some(entry => entry.runWhen !== undefined)) return fail('invalid_target');
        next = insertPreparedWorkflowBlock(next, { list: op.list, block: block.data, afterBlockId: op.afterBlockId });
        for (const inserted of walkWorkflowBlocks([block.data])) changed.add(inserted.id);
        break;
      }
      case 'replace_block':
        if (findWorkflowBlockListRef(next, op.blockId) === null
          && op.block.kind !== 'step' && op.block.kind !== 'action') return fail('invalid_target');
        if (walkWorkflowBlocks([op.block]).some(block => block.runWhen !== undefined
          || ((block.kind === 'step' || block.kind === 'wait') && findInvalidWorkflowResultFieldName(block.result) !== null))) return fail('invalid_target');
        next = updateWorkflowBlock(next, op.blockId, () => op.block);
        for (const replaced of walkWorkflowBlocks([op.block])) changed.add(replaced.id);
        break;
      case 'remove_block': {
        const removal = removePreparedWorkflowBlock(next, op.blockId);
        if (!removal.removed) return fail('invalid_target');
        next = removal.draft;
        break;
      }
      case 'move_block':
        next = 'slot' in op ? moveWorkflowBlockToSlot(next, op.blockId, op.slot)
          : movePreparedWorkflowBlock(next, op.blockId, op.direction);
        if (next === before) return fail('invalid_target');
        changed.add(op.blockId);
        break;
      case 'set_step_prompt':
        if (target?.kind !== 'step') return fail('invalid_target');
        next = setWorkflowStepText(next, op.blockId, op.text);
        if (next !== before) changed.add(op.blockId);
        break;
      case 'set_block_name':
        next = setWorkflowBlockName(next, op.blockId, op.name);
        if (next !== before) changed.add(op.blockId);
        break;
      case 'set_step_setting':
        if (!target || !(op.field === 'timeoutMs'
          ? acceptsWorkflowStepTimeout(target) : acceptsWorkflowStepExecutionField(target, op.field))) return fail('invalid_target');
        next = op.field === 'timeoutMs'
          ? setWorkflowStepTimeout(next, op.blockId, op.value)
          : setWorkflowStepExecutionField(next, op.blockId, op.field, op.value);
        if (next !== before) changed.add(op.blockId);
        break;
      case 'set_default': next = setWorkflowDefaultField(next, op.field, op.value); break;
      case 'set_inputs': next = setWorkflowInputs(next, op.inputs); break;
      case 'upsert_role': {
        const roles = next.roles ?? [];
        const existingIndex = roles.findIndex(role => role.roleId === op.role.roleId);
        next = { ...next, roles: existingIndex === -1 ? [...roles, op.role]
          : roles.map((role, index) => index === existingIndex ? op.role : role) };
        break;
      }
      case 'remove_role': {
        const roles = next.roles ?? [];
        if (!roles.some(role => role.roleId === op.roleId)) return fail('invalid_target');
        next = { ...next, roles: roles.filter(role => role.roleId !== op.roleId) };
        break;
      }
      case 'set_final_output': next = setWorkflowFinalOutput(next, op.finalOutput); break;
      case 'rename': next = { ...next, name: op.name }; break;
      case 'rename_result_field': {
        const consumers = listWorkflowResultFieldConsumers(next, op.blockId, op.from);
        next = renameWorkflowResultField(next, op.blockId, op.from, op.to);
        if (next === before) return fail('invalid_target');
        changed.add(op.blockId);
        for (const consumer of consumers) if ('blockId' in consumer) changed.add(consumer.blockId);
        break;
      }
    }
  }
  if (changed.size === 0) return { ok: true, draft: next, changedBlockIds: [] };
  const surviving = new Set(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(next)).map((block) => block.id));
  return { ok: true, draft: next, changedBlockIds: [...changed].filter((id) => surviving.has(id)) };
}
