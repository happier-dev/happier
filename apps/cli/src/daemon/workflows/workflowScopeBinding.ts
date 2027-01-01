import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { findWorkflowResultPathProducer, resolveWorkflowBranchLeafResultPathTarget } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { selectWorkflowLexicalScope } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { readWorkflowMemberPositionV1, readWorkflowMemberSlotV1, readWorkflowSequenceMemberV1, resolveWorkflowInvocationStructureV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import type { WorkflowAuthoredProducerRef, WorkflowScopeFrameV1, WorkflowInvocationBindingRowV1, WorkflowInvocationBindingParamsV1, WorkflowBlock, WorkflowParallelBranch, WorkflowStep, WorkflowValueReference, WorkflowDefinitionV1, WorkflowResolvedInputsV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowCoordinatorInvocation, WorkflowCoordinatorStore } from './coordinator';
import { resolveWorkflowValueReference, WorkflowInputResolutionError } from './input';
export type WorkflowScopeFrame = WorkflowScopeFrameV1;

type ProducerInvocation = Pick<WorkflowCoordinatorInvocation, 'key' | 'path' | 'lifecycle'>;
type ProducerStore<T extends ProducerInvocation> = Readonly<{
  readCurrent: (params: Parameters<WorkflowCoordinatorStore['readCurrent']>[0]) => T | undefined | Promise<T | undefined>;
}>;
export type WorkflowProducerBinding<T extends ProducerInvocation = WorkflowCoordinatorInvocation> = Readonly<{
  resolve: (producer: WorkflowAuthoredProducerRef) => Promise<T | undefined>;
}>;
/** What a running step can read: the producing invocation and the block it was started from. */
export type WorkflowStepProducerBinding<T extends ProducerInvocation = WorkflowCoordinatorInvocation> = WorkflowProducerBinding<T> & Readonly<{
  resolveBranchMock: (producer: WorkflowAuthoredProducerRef, path: readonly (string | number)[]) =>
    Promise<{ row: T; block: WorkflowBlock; path: readonly (string | number)[] } | undefined>;
  resolveWithBlock: (producer: WorkflowAuthoredProducerRef) => Promise<{ row: T | undefined; block: WorkflowBlock | WorkflowParallelBranch | undefined }>;
}>;

export type WorkflowInvocationBindingRow = WorkflowInvocationBindingRowV1;
type WorkflowInvocationBindingParams = WorkflowInvocationBindingParamsV1;

/** One frozen ancestry walk for result contracts, lexical frames and admission ownership. */
export async function resolveWorkflowInvocationStructure(params: WorkflowInvocationBindingParams & Readonly<{
  keyOfInvocation: (row: WorkflowInvocationBindingRow) => string;
}>): Promise<Readonly<{
  step: WorkflowStep;
  definition: WorkflowDefinitionV1;
  sourceKey: string;
  frame: WorkflowScopeFrame;
  inheritedConversationOwnerRecordId: string;
  rootConversationOwnerRecordId: string;
  inputs: WorkflowResolvedInputsV1;
}> | undefined> {
  const resolved = await resolveWorkflowInvocationStructureV1(params);
  return resolved?.leaf.kind === 'step' ? { step: resolved.leaf, definition: resolved.definition, sourceKey: resolved.sourceKey, frame: resolved.frame,
    inheritedConversationOwnerRecordId: resolved.inheritedConversationOwnerRecordId,
    rootConversationOwnerRecordId: resolved.rootConversationOwnerRecordId, inputs: resolved.inputs } : undefined;
}

type WorkflowSequenceFrame = Omit<WorkflowScopeFrame, 'parent'> &
  ({ parent: WorkflowSequenceFrame; enclosingOrdinal: number } | { parent?: undefined; enclosingOrdinal?: undefined });

type WorkflowSequenceLocation = WorkflowInvocationPathV1 & Readonly<{
  parentKey?: string;
  memberOrdinal: string;
}>;

/** Visit earlier members in authored order within each visible frame, starting with this piece. */
export function* workflowStepsBeforeInvocation(
  invocation: WorkflowSequenceLocation,
  frame: WorkflowSequenceFrame,
): IterableIterator<WorkflowSequenceLocation> {
  let scope = invocation.scope;
  let before = readWorkflowMemberPositionV1(frame, Number(invocation.memberOrdinal));
  for (;;) {
    for (let ordinal = 0; ordinal < before; ordinal++) {
      const block = readWorkflowSequenceMemberV1(frame.blocks, ordinal)!;
      yield { blockId: block.id, scope, memberOrdinal: String(readWorkflowMemberSlotV1(frame, ordinal)),
        ...(frame.structuralKey ? { parentKey: frame.structuralKey } : {}) };
    }
    if (!frame.parent) return;
    const enclosingSlot = frame.enclosingOrdinal;
    frame = frame.parent;
    before = readWorkflowMemberPositionV1(frame, enclosingSlot);
    scope = frame.scope;
  }
}

export async function readWorkflowProducerAtLocation<T extends ProducerInvocation>(
  store: ProducerStore<T>,
  location: WorkflowSequenceLocation & { runId: string },
): Promise<T | undefined> {
  return await store.readCurrent(location);
}

/** Locate a named producer's sequence member and optional exported branch. */
function findWorkflowProducerSlot(
  blocks: readonly WorkflowBlock[],
  blockId: string,
): { ordinal: number; branchOrdinal?: number } | undefined {
  const ordinal = blocks.findIndex(block => block.id === blockId);
  if (ordinal >= 0) return { ordinal };
  for (const [index, block] of blocks.entries()) {
    if (block.kind !== 'parallel') continue;
    const branchOrdinal = block.branches.findIndex(branch => branch.id === blockId);
    if (branchOrdinal >= 0) return { ordinal: index, branchOrdinal };
  }
  return undefined;
}

/** Address an exported leaf without opening its structural branch row. */
export function resolveWorkflowBranchLeafOccurrence(
  blocks: readonly WorkflowBlock[],
  address: WorkflowInvocationPathV1,
  path: readonly (string | number)[],
): { block: WorkflowBlock; pathIndex: number; occurrencePath: WorkflowInvocationPathV1 } | undefined {
  const slot = findWorkflowProducerSlot(blocks, address.blockId);
  if (slot?.branchOrdinal === undefined) return undefined;
  const parallel = blocks[slot.ordinal];
  if (parallel?.kind !== 'parallel') return undefined;
  const branch = parallel.branches[slot.branchOrdinal]!;
  const target = resolveWorkflowBranchLeafResultPathTarget(branch, path);
  if (!target) return undefined;
  return { ...target, occurrencePath: {
    blockId: target.block.id, scope: [...address.scope, { kind: 'branch', blockId: parallel.id, branchId: branch.id }],
  } };
}

/** Read one named structural slot, including a branch's exported body frame. */
export async function resolveWorkflowProducerInFrame<T extends ProducerInvocation>(params: Readonly<{
  runId: string;
  store: ProducerStore<T>;
  frame: WorkflowScopeFrame;
  blockId: string;
}>): Promise<T | undefined> {
  const { frame, store, runId, blockId } = params;
  const slot = findWorkflowProducerSlot(frame.blocks, blockId);
  if (!slot) return undefined;
  const memberId = readWorkflowSequenceMemberV1(frame.blocks, slot.ordinal)!.id;
  const owner = await readWorkflowProducerAtLocation(store, { runId, blockId: memberId, scope: frame.scope,
    ...(frame.structuralKey ? { parentKey: frame.structuralKey } : {}), memberOrdinal: String(readWorkflowMemberSlotV1(frame, slot.ordinal)) });
  if (!owner || slot.branchOrdinal === undefined) return owner;
  return await store.readCurrent({ runId, blockId: memberId, scope: frame.scope,
    parentKey: owner.key, memberOrdinal: String(slot.branchOrdinal) });
}

/** Load only the immediately named body slot of the same exact loop occurrence. */
export async function readWorkflowLoopBodyFrame<T extends ProducerInvocation>(params: Readonly<{
  runId: string;
  store: ProducerStore<T>;
  frame: WorkflowScopeFrame;
  index: number;
  completed?: true;
}>): Promise<WorkflowScopeFrame | undefined> {
  const { frame, index, runId, store } = params;
  if (!frame.loop || index < 0) return undefined;
  const body = await store.readCurrent({ runId, blockId: frame.loop.blockId,
    scope: frame.scope, parentKey: frame.loop.ownerKey, memberOrdinal: String(index) });
  return body && (!params.completed || body.lifecycle === 'completed') ? { ...frame, structuralKey: body.key, scope: body.path.scope,
    loop: { ...frame.loop, index } } : undefined;
}

/** The root frontier at which a result or workspace reference, including its item selection, can be read. */
export function findWorkflowRootReferenceCompletionIndex(
  blocks: readonly WorkflowBlock[],
  reference: WorkflowValueReference | undefined,
): number {
  let completionIndex = -1;
  while (reference?.kind === 'result' || reference?.kind === 'workspace') {
    const { producer } = reference;
    const selection = selectWorkflowLexicalScope([{ blocks }], producer.scope);
    if (selection.kind === 'item' && producer.scope.kind === 'item') {
      completionIndex = Math.max(completionIndex, blocks.indexOf(selection.loop));
      reference = producer.scope.index;
    } else {
      return Math.max(completionIndex, findWorkflowProducerSlot(blocks, producer.blockId)?.ordinal ?? -1);
    }
  }
  return completionIndex;
}

export function createWorkflowProducerBinding<T extends ProducerInvocation>(params: Readonly<{
  runId: string;
  store: ProducerStore<T>;
  frame: WorkflowScopeFrame;
  inputs?: WorkflowResolvedInputsV1;
  /** Test Step can supply an exact loop result even without historical frame rows. */
  readLoopMock?: (path: WorkflowCoordinatorInvocation['path']) => T | undefined;
  resolveIndex?: (reference: WorkflowValueReference) => Promise<unknown>;
}>): WorkflowStepProducerBinding<T> {
  const resolve = async <R>(
    producer: WorkflowAuthoredProducerRef,
    project: (row: T | undefined, blocks?: readonly WorkflowBlock[]) => R,
    readMock: ((address: WorkflowInvocationPathV1, blocks: readonly WorkflowBlock[]) => T | undefined) | undefined = params.readLoopMock,
    mockOnly = false,
  ): Promise<R> => {
    const levels: WorkflowScopeFrame[] = [];
    for (let frame: WorkflowScopeFrame | undefined = params.frame; frame; frame = frame.parent) levels.unshift(frame);
    const selection = selectWorkflowLexicalScope(levels, producer.scope);
    if (selection.kind === 'invalid') throw new WorkflowInputResolutionError(selection.code);
    const selectedFrame = levels[selection.levelIndex]!;
    let frame: WorkflowScopeFrame | undefined = selectedFrame;
    if (selection.kind === 'previous_iteration') {
      const index = selectedFrame.loop!.index - 1;
      if (index < 0) return project(undefined);
      const mock = readMock?.({
        blockId: producer.blockId,
        scope: [...selectedFrame.parent!.scope, { kind: 'iteration', blockId: selection.loopBlockId, index }],
      }, selectedFrame.blocks);
      if (mock !== undefined || mockOnly) return project(mock, selectedFrame.blocks);
      frame = await readWorkflowLoopBodyFrame({ ...params, frame, index });
    }
    if (selection.kind === 'item' && producer.scope.kind === 'item') {
      const missing = () => { throw new WorkflowInputResolutionError('missing_reference'); };
      let index: unknown;
      try {
        index = params.resolveIndex ? await params.resolveIndex(producer.scope.index)
          : await resolveWorkflowValueReference(producer.scope.index, {
            inputs: params.inputs ?? {}, item: params.frame.item, resolveResult: missing, resolveWorkspace: missing,
          });
      } catch (error) {
        if (error instanceof WorkflowInputResolutionError) return project(undefined);
        throw error;
      }
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return project(undefined);
      const mock = readMock?.({
        blockId: producer.blockId,
        scope: [...selectedFrame.scope, { kind: 'iteration', blockId: selection.loop.id, index }],
      }, selection.loop.body);
      if (mock !== undefined || mockOnly) return project(mock, selection.loop.body);
      const owner = await resolveWorkflowProducerInFrame({ ...params, frame: selectedFrame, blockId: selection.loop.id });
      if (owner?.lifecycle !== 'completed') return project(undefined);
      frame = await readWorkflowLoopBodyFrame({ ...params, index, completed: true, frame: {
        parent: selectedFrame, blocks: selection.loop.body, scope: selectedFrame.scope,
        loop: { kind: 'items', blockId: selection.loop.id, ownerKey: owner.key, index },
      } });
    }
    if (mockOnly) return project(readMock?.({ blockId: producer.blockId, scope: selectedFrame.scope }, selectedFrame.blocks), selectedFrame.blocks);
    const row = frame ? await resolveWorkflowProducerInFrame({ ...params, frame, blockId: producer.blockId }) : undefined;
    return project(selection.kind !== 'item' || row?.lifecycle === 'completed' ? row : undefined, frame?.blocks);
  };
  return {
    resolve: producer => resolve(producer, row => row),
    resolveBranchMock: async (producer, path) => {
      if (!params.readLoopMock || path.length === 0) return undefined;
      // The lexical owner supplies the exact loop address. The export only adds its lane.
      const readMock = params.readLoopMock;
      let target: { block: WorkflowBlock; pathIndex: number } | undefined;
      return await resolve(producer, row => row === undefined || target === undefined ? undefined : {
        row, block: target.block, path: path.slice(target.pathIndex),
      }, (address, blocks) => {
        const leaf = resolveWorkflowBranchLeafOccurrence(blocks, address, path);
        if (!leaf) return undefined;
        target = leaf;
        return readMock(leaf.occurrencePath);
      }, true);
    },
    resolveWithBlock: producer => resolve(producer, (row, blocks) => ({
      row, block: blocks === undefined ? undefined : findWorkflowResultPathProducer(blocks, producer.blockId),
    })),
  };
}
