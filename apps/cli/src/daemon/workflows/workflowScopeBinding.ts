import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { findWorkflowResultPathProducer } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { selectWorkflowLexicalScope } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { readWorkflowSequenceMemberV1, resolveWorkflowInvocationStructureV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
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
  let before = Number(invocation.memberOrdinal);
  for (;;) {
    for (let ordinal = 0; ordinal < before; ordinal++) {
      const block = readWorkflowSequenceMemberV1(frame.blocks, ordinal)!;
      yield { blockId: block.id, scope, memberOrdinal: String(ordinal),
        ...(frame.structuralKey ? { parentKey: frame.structuralKey } : {}) };
    }
    if (!frame.parent) return;
    before = frame.enclosingOrdinal;
    frame = frame.parent;
    scope = frame.scope;
  }
}

export async function readWorkflowProducerAtLocation<T extends ProducerInvocation>(
  store: ProducerStore<T>,
  location: WorkflowSequenceLocation & { runId: string },
): Promise<T | undefined> {
  return await store.readCurrent(location);
}

/** Read the authored member at its exact slot in this frame. */
async function readWorkflowProducerAtOrdinal<T extends ProducerInvocation>(params: Readonly<{
  runId: string;
  store: ProducerStore<T>;
  frame: WorkflowScopeFrame;
  ordinal: number;
}>): Promise<T | undefined> {
  const { runId, store, frame, ordinal } = params;
  return await readWorkflowProducerAtLocation(store, { runId, blockId: readWorkflowSequenceMemberV1(frame.blocks, ordinal)!.id, scope: frame.scope,
    ...(frame.structuralKey ? { parentKey: frame.structuralKey } : {}), memberOrdinal: String(ordinal) });
}

/** Read one named structural slot, including a branch's exported body frame. */
export async function resolveWorkflowProducerInFrame<T extends ProducerInvocation>(params: Readonly<{
  runId: string;
  store: ProducerStore<T>;
  frame: WorkflowScopeFrame;
  blockId: string;
}>): Promise<T | undefined> {
  const { frame, store, runId, blockId } = params;
  const ordinal = frame.blocks.findIndex((block) => block.id === blockId);
  if (ordinal >= 0) {
    return await readWorkflowProducerAtOrdinal({ runId, store, frame, ordinal });
  }
  for (let index = 0; index < frame.blocks.length; index += 1) {
    const block = readWorkflowSequenceMemberV1(frame.blocks, index)!;
    if (block.kind !== 'parallel') continue;
    const branchOrdinal = block.branches.findIndex((branch) => branch.id === blockId);
    if (branchOrdinal < 0) continue;
    const owner = await readWorkflowProducerAtOrdinal({ runId, store, frame, ordinal: index });
    if (!owner) return undefined;
    return await store.readCurrent({ runId, blockId: block.id, scope: frame.scope,
      parentKey: owner.key, memberOrdinal: String(branchOrdinal) });
  }
  return undefined;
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
      return Math.max(completionIndex, blocks.findIndex(block => block.id === producer.blockId));
    }
  }
  return completionIndex;
}

export function createWorkflowProducerBinding<T extends ProducerInvocation>(params: Readonly<{
  runId: string;
  store: ProducerStore<T>;
  frame: WorkflowScopeFrame;
  inputs?: WorkflowResolvedInputsV1;
  readItemMock?: (path: WorkflowCoordinatorInvocation['path']) => T | undefined;
  resolveIndex?: (reference: WorkflowValueReference) => Promise<unknown>;
}>): WorkflowProducerBinding<T> & Readonly<{
  resolveWithBlock: (producer: WorkflowAuthoredProducerRef) => Promise<{ row: T | undefined; block: WorkflowBlock | WorkflowParallelBranch | undefined }>;
}> {
  const resolve = async <R>(producer: WorkflowAuthoredProducerRef, project: (row: T | undefined, blocks?: readonly WorkflowBlock[]) => R): Promise<R> => {
    const levels: WorkflowScopeFrame[] = [];
    for (let frame: WorkflowScopeFrame | undefined = params.frame; frame; frame = frame.parent) levels.unshift(frame);
    const selection = selectWorkflowLexicalScope(levels, producer.scope);
    if (selection.kind === 'invalid') throw new WorkflowInputResolutionError(selection.code);
    const selectedFrame = levels[selection.levelIndex]!;
    let frame: WorkflowScopeFrame | undefined = selectedFrame;
    if (selection.kind === 'previous_iteration') {
      frame = await readWorkflowLoopBodyFrame({ ...params, frame, index: frame.loop!.index - 1 });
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
      // A Test Step can supply this exact result without any historical loop rows.
      const mock = params.readItemMock?.({
        blockId: producer.blockId,
        scope: [...selectedFrame.scope, { kind: 'iteration', blockId: selection.loop.id, index }],
      });
      if (mock !== undefined) return project(mock, selection.loop.body);
      const owner = await resolveWorkflowProducerInFrame({ ...params, frame: selectedFrame, blockId: selection.loop.id });
      if (owner?.lifecycle !== 'completed') return project(undefined);
      frame = await readWorkflowLoopBodyFrame({ ...params, index, completed: true, frame: {
        parent: selectedFrame, blocks: selection.loop.body, scope: selectedFrame.scope,
        loop: { kind: 'items', blockId: selection.loop.id, ownerKey: owner.key, index },
      } });
    }
    const row = frame ? await resolveWorkflowProducerInFrame({ ...params, frame, blockId: producer.blockId }) : undefined;
    return project(selection.kind !== 'item' || row?.lifecycle === 'completed' ? row : undefined, frame?.blocks);
  };
  return {
    resolve: producer => resolve(producer, row => row),
    resolveWithBlock: producer => resolve(producer, (row, blocks) => ({
      row, block: blocks === undefined ? undefined : findWorkflowResultPathProducer(blocks, producer.blockId),
    })),
  };
}
