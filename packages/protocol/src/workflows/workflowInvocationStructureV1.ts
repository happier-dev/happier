import { workflowSequenceKeyV1 } from './workflowDefinitionEditV1.js';
import type { WorkflowLexicalScope } from './workflowReferenceV1.js';
import type { WorkflowBlock, WorkflowDefinitionV1, WorkflowLeafV1 } from './workflowV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, workflowGroupInvocationBlocksV1, workflowRootHandlerStartV1 } from './workflowV1.js';
import { isTerminalWorkflowInvocationLifecycleV1, readWorkflowInvocationDefinitionPinV1, type WorkflowCheckpointEnvelopeV1, type WorkflowProgressEnvelopeV1, type WorkflowRunInvocationIndexV1, type WorkflowRunSequenceCursorV1 } from './workflowProgressV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { readWorkflowValuePathV1 } from './workflowReferenceV1.js';
import type { WorkflowMaterializedLeafV1, WorkflowResolvedInputsV1, WorkflowRunExecutionSeedV1 } from './workflowDefinitionV1.js';
import { projectWorkflowRunEditedLeafV1, projectWorkflowRunStepSettingsV1, initializeWorkflowRunSequenceCursorV1, readWorkflowRunLegacySequenceBoundaryV1, selectWorkflowRunSequenceCursorV1, selectWorkflowRunSequenceRevisionV1, type createWorkflowRunRevisionHistoryV1 } from './workflowRunRevisionV1.js';

/** Reconstructed interpreter context; never persisted as a second scope stack. */
export type WorkflowScopeFrameV1 = {
  parent?: WorkflowScopeFrameV1;
  structuralKey?: string;
  blocks: readonly WorkflowBlock[];
  memberSlots?: readonly number[];
  scope: WorkflowProgressEnvelopeV1['invocationPath']['scope'];
  loop?: NonNullable<WorkflowLexicalScope['loop']> & Readonly<{ ownerKey: string; index: number }>;
  item?: Readonly<{ value: JsonValue; index: number; position: number; count: number }>;
};

export function readWorkflowSequenceMemberV1(
  blocks: readonly WorkflowBlock[],
  memberOrdinal: string | number,
  offset = 0,
): WorkflowBlock | undefined {
  return blocks[Number(memberOrdinal) + offset];
}

export function readWorkflowMemberSlotV1(frame: Pick<WorkflowScopeFrameV1, 'memberSlots'>, position: number): number {
  return frame.memberSlots?.[position] ?? position;
}

export function readWorkflowMemberPositionV1(frame: WorkflowScopeFrameV1, slot: number): number {
  return frame.memberSlots?.indexOf(slot) ?? slot;
}

export type WorkflowInvocationBindingRowV1 = Readonly<{
  index: WorkflowRunInvocationIndexV1;
  progress: WorkflowProgressEnvelopeV1;
}>;
/** A seed's parent links describe its source Run's structure. The stored index keeps the physical producer. */
export function projectWorkflowSeedInvocationBindingV1(
  fact: NonNullable<WorkflowRunExecutionSeedV1['source']>['facts'][number],
  seededFromRunId: string,
): WorkflowInvocationBindingRowV1 {
  return {
    index: { ...fact.index, runId: seededFromRunId },
    progress: { ...fact.progress, kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: fact.index.id },
  };
}

/** Projects unadmitted authored occurrences from the interpreter's retained frontier and definition pins. */
export async function readWorkflowRunRemainingPiecesV1(params: Readonly<{
  definition: WorkflowDefinitionV1;
  checkpoint: WorkflowCheckpointEnvelopeV1 | null;
  readEditedSequence?: ReturnType<typeof createWorkflowRunRevisionHistoryV1>['readEditedSequence'];
  structureRevision?: number;
  insertedIds?: ReadonlySet<string>;
  inputs: WorkflowResolvedInputsV1;
  readMember: (parentId: string, blockId: string, ordinal: string) => Promise<WorkflowInvocationBindingRowV1 | undefined>;
  listMembers: (parentId: string) => Promise<readonly WorkflowRunInvocationIndexV1[]>;
  readInvocation: (id: string) => Promise<WorkflowInvocationBindingRowV1 | undefined>;
}>): Promise<ReadonlyMap<string, number | null>> {
  const blocks = workflowDefinitionInvocationBlocksV1(params.definition);
  const remaining = new Map<string, number | null>(walkWorkflowBlocks(blocks).map(block => [block.id, 0]));

  for (const id of params.insertedIds ?? []) remaining.set(id, 0);

  function add(id: string, count: number | null) {
    const current = remaining.get(id);
    if (current === undefined) return;
    const total = count === null || current === null ? null : current + count;
    remaining.set(id, total !== null && Number.isSafeInteger(total) ? total : null);
  }

  function unknown(sequence: readonly WorkflowBlock[]) {
    for (const block of walkWorkflowBlocks(sequence)) add(block.id, null);
  }

  async function visitSequence(sequence: readonly WorkflowBlock[], multiplier: number,
    parentId?: string, frontier?: number, offset = 0, conditional = false, sequenceKey?: string, cursor?: WorkflowRunSequenceCursorV1) {
    if (multiplier === 0) return;
    const edited = sequenceKey && params.structureRevision
      ? params.readEditedSequence?.(params.structureRevision, sequenceKey, sequence, offset) : undefined;
    if (edited) {
      const rows = new Map(parentId === undefined ? [] :
        (await params.listMembers(parentId)).map(row => [Number(row.memberOrdinal), row]));
      if (edited.firstMove !== undefined) {
        const byId = new Map(edited.members.map(member => [member.block.id, member]));
        const settled = new Map<number, WorkflowRunInvocationIndexV1>();
        const held = new Set<number>();
        const opened = new Map<number, WorkflowInvocationBindingRowV1>();
        for (const [slot, index] of rows) {
          if (isTerminalWorkflowInvocationLifecycleV1(index.lifecycle)) {
            settled.set(slot, index);
            continue;
          }
          const row = await params.readInvocation(index.id);
          if (!row) continue;
          opened.set(slot, row);
          if (index.attempt !== '0' || (index.lifecycle !== 'pending' && index.lifecycle !== 'waiting_for_capacity')
            || readWorkflowInvocationDefinitionPinV1(row.progress, index.lifecycle) !== undefined) held.add(slot);
        }
        const { reopened, ahead } = selectWorkflowRunSequenceCursorV1(edited, {
          cursor: cursor ?? initializeWorkflowRunSequenceCursorV1(edited, rows, held, frontier ?? offset),
          retained: rows, held,
        });
        for (const id of [...reopened, ...ahead]) {
          const member = byId.get(id)!;
          if (settled.has(member.slot)) continue;
          const row = opened.get(member.slot);
          if (!row && (conditional || rows.has(member.slot))) unknown([member.block]);
          else await visitBlock(member.block, multiplier, row);
        }
        return;
      }
      const passed = readWorkflowRunLegacySequenceBoundaryV1(edited.members, rows, frontier ?? offset);
      const { revision } = selectWorkflowRunSequenceRevisionV1(edited, passed, rows);
      for (const [position, member] of edited.members.entries()) {
        const index = rows.get(member.slot);
        if ((!index && (position <= passed || member.introducedAt > revision))
          || (index && isTerminalWorkflowInvocationLifecycleV1(index.lifecycle))) continue;
        const row = index && await params.readInvocation(index.id);
        if (!row && (conditional || index)) unknown([member.block]);
        else await visitBlock(member.block, multiplier, row);
      }
      return;
    }
    for (const [position, block] of sequence.entries()) {
      if (frontier !== undefined && position < frontier) continue;
      const row = parentId !== undefined && (frontier === undefined || position === frontier)
        ? await params.readMember(parentId, block.id, String(position + offset)) : undefined;
      if (!row && conditional) unknown([block]);
      else await visitBlock(block, multiplier, row);
    }
  }

  async function visitFrame(body: readonly WorkflowBlock[], row: WorkflowInvocationBindingRowV1 | undefined, sequenceKey: string) {
    if (row && isTerminalWorkflowInvocationLifecycleV1(row.index.lifecycle)) return;
    const container = row?.progress.container;
    if (container?.closing) return;
    await visitSequence(body, 1, row?.index.id, container?.kind === 'body' && !container.sequenceCursor ? Number(container.nextBlockOrdinal) : 0, 0, false, sequenceKey,
      container?.kind === 'body' ? container.sequenceCursor : undefined);
  }

  async function visitBlock(block: WorkflowBlock, multiplier: number, row?: WorkflowInvocationBindingRowV1) {
    const parentId = row?.index.id;
    const container = row?.progress.container;
    if ('onFailure' in block && block.onFailure?.steps) {
      // Failure handlers can run while the leaf itself has already settled.
      if (row?.index.lifecycle === 'failed') await visitSequence(block.onFailure.steps, 1, parentId, undefined, 0, true);
      else if (!row || !isTerminalWorkflowInvocationLifecycleV1(row.index.lifecycle)) unknown(block.onFailure.steps);
    }
    if (row && isTerminalWorkflowInvocationLifecycleV1(row.index.lifecycle) || container?.closing) return;
    if ((!row || row.index.lifecycle === 'pending' || row.index.lifecycle === 'waiting_for_capacity')
      && (('onlyWhen' in block && block.onlyWhen !== undefined) || block.runWhen === 'failure')) {
      unknown([block]);
      return;
    }

    switch (block.kind) {
      case 'step':
      case 'action':
        if (!row || readWorkflowInvocationDefinitionPinV1(row.progress, row.index.lifecycle) === undefined) {
          add(block.id, multiplier);
        }
        break;
      case 'wait':
      case 'workflow':
      case 'code':
      case 'finish':
        if (!row || (row.index.lifecycle === 'waiting_for_capacity' && row.index.attempt === '0')
          || (params.insertedIds?.has(block.id)
          && readWorkflowInvocationDefinitionPinV1(row.progress, row.index.lifecycle) === undefined)) add(block.id, multiplier);
        break;
      case 'if':
        if (container?.kind !== 'if') {
          unknown([block]);
          for (const selected of ['then', 'otherwise'] as const) {
            await visitSequence(block[selected], multiplier, undefined, undefined, 0, true, workflowSequenceKeyV1(block.id, selected));
          }
        } else await visitSequence(block[container.selected], 1, parentId, container.sequenceCursor ? undefined : Number(container.nextBlockOrdinal),
          0, false, workflowSequenceKeyV1(block.id, container.selected), container.sequenceCursor);
        break;
      case 'group':
        await visitSequence(workflowGroupInvocationBlocksV1(block), multiplier, parentId);
        break;
      case 'parallel':
        for (const [ordinal, branch] of block.branches.entries()) {
          const sequenceKey = workflowSequenceKeyV1(block.id, 'branch', branch.id);
          if (parentId === undefined) await visitSequence(branch.blocks, multiplier, undefined, undefined, 0, false, sequenceKey);
          else await visitFrame(branch.blocks, await params.readMember(parentId, block.id, String(ordinal)), sequenceKey);
        }
        break;
      case 'loop': {
        const { repetition, body } = block;
        const sequenceKey = workflowSequenceKeyV1(block.id, 'body');
        const visitFuture = (count: number, conditional = false) =>
          visitSequence(body, count, undefined, undefined, 0, conditional, sequenceKey);
        if (repetition.kind === 'until' || repetition.kind === 'evaluate') {
          unknown([block]);
          if (params.insertedIds?.size) await visitFuture(1, true);
          break;
        }
        const loop = container?.kind === 'loop' ? container : undefined;
        const reference = repetition.kind === 'count' ? repetition.count : repetition.items;
        const input = reference.kind === 'input' ? params.inputs[reference.name] : undefined;
        const authoredValue = reference.kind === 'literal' ? reference.value
          : reference.kind === 'input' && input !== undefined ? readWorkflowValuePathV1(input, reference.path ?? []) : undefined;
        const total = loop?.mode === 'count' ? Number(loop.count)
          : loop?.mode === 'items' ? Number(loop.itemCount)
            : Array.isArray(authoredValue) && repetition.kind === 'items' ? authoredValue.length
              : repetition.kind === 'count' ? authoredValue : undefined;
        if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
          unknown(body);
          if (params.insertedIds?.size) await visitFuture(1, true);
          break;
        }
        if (parentId === undefined || !loop) {
          await visitFuture(multiplier * total);
        } else if (repetition.kind === 'count') {
          const index = Number(loop.nextMemberIndex);
          if (index >= total) break;
          await visitFrame(body, await params.readMember(parentId, block.id, String(index)), sequenceKey);
          await visitFuture(total - index - 1);
        } else if (repetition.execution === 'sequential') {
          // The items frontier advances when the frame starts, before its first leaf.
          // In a sequential loop any earlier frame has already settled.
          const next = Number(loop.nextMemberIndex);
          if (next > 0) await visitFrame(body, await params.readMember(parentId, block.id, String(next - 1)), sequenceKey);
          await visitFuture(total - next);
        } else {
          // Parallel item frames can start and finish out of order. Use the retained
          // roster to distinguish unopened indices from the ones already settled.
          const members = await params.listMembers(parentId);
          for (const member of members) {
            if (isTerminalWorkflowInvocationLifecycleV1(member.lifecycle)) continue;
            const frame = await params.readInvocation(member.id);
            if (frame) await visitFrame(body, frame, sequenceKey);
            else unknown(body);
          }
          await visitFuture(total - members.length);
        }
        break;
      }
    }
  }

  const checkpoint = params.checkpoint;
  const rootId = checkpoint?.rootRecordId;
  const cursor = checkpoint?.frontier.sequenceCursor;
  await visitSequence(params.definition.blocks, 1, rootId, cursor ? undefined : checkpoint?.frontier.nextBlockOrdinal ?? 0,
    0, false, workflowSequenceKeyV1('$root', 'body'), cursor);
  // Run handlers can begin outside the normal sequence frontier.
  const onFailure = params.definition.onRunFailure ?? [];
  await visitSequence(onFailure, 1, rootId, undefined, params.definition.blocks.length, true);
  await visitSequence(params.definition.alwaysAtEnd ?? [], 1, rootId, undefined,
    workflowRootHandlerStartV1(params.definition, 'alwaysAtEnd'));
  return remaining;
}

export type WorkflowInvocationBindingParamsV1 = Readonly<{
  definition: WorkflowDefinitionV1;
  frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
  invocation: WorkflowInvocationBindingRowV1;
  readInvocation: (recordId: string) => Promise<WorkflowInvocationBindingRowV1 | undefined>;
  inputs?: WorkflowResolvedInputsV1;
}>;

/** The retained correspondence belongs to this exact slot's same-conversation attempt lineage. */
export async function resolveWorkflowRetainedConversationAttemptV1(params: Readonly<{
  invocation: WorkflowInvocationBindingRowV1;
  readInvocation: WorkflowInvocationBindingParamsV1['readInvocation'];
}>): Promise<WorkflowInvocationBindingRowV1 | undefined> {
  let row = params.invocation;
  const seen = new Set([row.index.id]);
  while (true) {
    if (row.progress.blockKind !== 'step' || row.index.attempt !== row.progress.attempt) return undefined;
    if (row.progress.execution?.kind === 'session' || row.progress.execution?.kind === 'session_ready'
      || row.progress.execution?.kind === 'detached_run') return row;
    const previousId = row.progress.previousAttemptRecordId;
    if (row.progress.recovery?.conversation !== 'same_conversation' || !previousId || seen.has(previousId)) return undefined;
    const previous = await params.readInvocation(previousId);
    if (!previous || previous.index.id !== previousId || previous.index.lifecycle !== 'superseded'
      // Causal recovery replaces enclosing frames too. Their physical ids
      // change; this leaf's logical slot and exact attempt lineage do not.
      || previous.index.runId !== row.index.runId
      || previous.index.memberOrdinal !== row.index.memberOrdinal
      || BigInt(previous.index.attempt) + 1n !== BigInt(row.index.attempt)
      || previous.progress.logicalInvocationRecordId !== row.progress.logicalInvocationRecordId
      || previous.progress.blockKind !== row.progress.blockKind
      || !sameStrictJsonValue(previous.progress.invocationPath, row.progress.invocationPath)) return undefined;
    seen.add(previousId);
    row = previous;
  }
}

/** Live frames and frozen-row reconstruction share this ownership table. */
export function workflowBodyOwnsConversation(owner: Extract<WorkflowBlock, { kind: 'parallel' | 'loop' }>): boolean {
  return owner.kind === 'parallel'
    || (owner.repetition.kind === 'items' && owner.repetition.execution === 'parallel');
}

type WorkflowInvocationStructureParamsV1 = WorkflowInvocationBindingParamsV1 & Readonly<{
  keyOfInvocation: (row: WorkflowInvocationBindingRowV1) => string;
  revisions?: Pick<ReturnType<typeof createWorkflowRunRevisionHistoryV1>, 'loadThrough' | 'readSequenceCatalog'>;
  structureRevision?: number;
  rootSequenceCursor?: WorkflowRunSequenceCursorV1;
  /** Admission may narrow ancestry lifetime; completed result sources are not ancestors. */
  isAncestryCurrent?: (row: WorkflowInvocationBindingRowV1) => boolean;
}>;
export function resolveWorkflowCalledPurposeV1(
  caller: WorkflowDefinitionV1['purpose'], child: WorkflowDefinitionV1['purpose'],
): WorkflowDefinitionV1['purpose'] {
  return child ?? (caller ? 'test' : undefined);
}

type WorkflowInvocationStructureV1<TBlock extends WorkflowBlock> = Readonly<{
  leaf: TBlock;
  definition: WorkflowDefinitionV1;
  effectivePurpose: WorkflowDefinitionV1['purpose'];
  sourceKey: string;
  frame: WorkflowScopeFrameV1;
  inheritedConversationOwnerRecordId: string;
  rootConversationOwnerRecordId: string;
  rootConversationOwnerWorkspace: WorkflowProgressEnvelopeV1['workspace'];
  inputs: WorkflowResolvedInputsV1;
}>;

/** Resolves the frozen leaf of an already admitted invocation, including its pinned settings. */
export async function resolveWorkflowRunAdmittedLeafV1(params: WorkflowInvocationStructureParamsV1 & Readonly<{
  materializedLeaves: readonly WorkflowMaterializedLeafV1[];
  revisions: Pick<ReturnType<typeof createWorkflowRunRevisionHistoryV1>, 'loadThrough' | 'readChanges' | 'readSequenceCatalog'>;
}>): Promise<(WorkflowInvocationStructureV1<WorkflowLeafV1> & Readonly<{
  materializedLeaf?: WorkflowMaterializedLeafV1;
  definitionRevision?: WorkflowProgressEnvelopeV1['definitionRevision'];
  inserted?: true;
  agentEdited?: boolean;
}>) | undefined> {
  const definitionRevision = readWorkflowInvocationDefinitionPinV1(params.invocation.progress, params.invocation.index.lifecycle);
  const revision = Number(definitionRevision ?? 0);
  if (revision > 0 && !await params.revisions.loadThrough(revision)) return undefined;
  const resolved = await resolveWorkflowInvocationStructureV1({ ...params, structureRevision: revision });
  if (!resolved) return undefined;
  const { sourceKey, leaf } = resolved;
  const birthLeaf = params.materializedLeaves.find(candidate =>
    candidate.sourceKey === sourceKey && candidate.blockId === leaf.id && candidate.kind === leaf.kind);
  if (revision === 0) {
    return { ...resolved, definitionRevision, materializedLeaf: birthLeaf };
  }
  const { settings, leaf: edit, insertedLeaf, agentEdited } = params.revisions.readChanges(revision, sourceKey, leaf.id);
  const materializedLeaf = insertedLeaf ?? birthLeaf;
  const projected = settings && (leaf.kind === 'step' || leaf.kind === 'action')
    ? projectWorkflowRunStepSettingsV1(leaf, settings)
    : leaf;
  return { ...resolved, leaf: projected, definitionRevision, ...(insertedLeaf ? { inserted: true } : {}),
    ...(agentEdited === undefined ? {} : { agentEdited }),
    materializedLeaf: materializedLeaf && edit ? projectWorkflowRunEditedLeafV1(materializedLeaf, edit) : materializedLeaf };
}

/** One frozen ancestry walk for result contracts, lexical frames and admission ownership. */
export function resolveWorkflowInvocationStructureV1(params: WorkflowInvocationStructureParamsV1 & Readonly<{
  includeStructuralFrames: true;
}>): Promise<WorkflowInvocationStructureV1<WorkflowBlock> | undefined>;
export function resolveWorkflowInvocationStructureV1(params: WorkflowInvocationStructureParamsV1 & Readonly<{
  includeStructuralFrames?: false;
}>): Promise<WorkflowInvocationStructureV1<WorkflowLeafV1> | undefined>;
export async function resolveWorkflowInvocationStructureV1(params: WorkflowInvocationStructureParamsV1 & Readonly<{
  includeStructuralFrames?: boolean;
}>): Promise<WorkflowInvocationStructureV1<WorkflowBlock> | undefined> {
  if (params.isAncestryCurrent?.(params.invocation) === false) return undefined;
  const ancestry: WorkflowInvocationBindingRowV1[] = [params.invocation];
  const seen = new Set([params.invocation.index.id]);
  while (ancestry[0]!.index.parentRecordId !== null) {
    const parentId = ancestry[0]!.index.parentRecordId!;
    if (seen.has(parentId)) return undefined;
    const parent = await params.readInvocation(parentId);
    if (!parent || parent.index.id !== parentId || parent.index.runId !== params.invocation.index.runId
      || params.isAncestryCurrent?.(parent) === false) return undefined;
    seen.add(parentId);
    ancestry.unshift(parent);
  }
  const root = ancestry.shift();
  if (root?.progress.blockKind !== 'root' || root.progress.invocationPath.blockId !== '$root') return undefined;
  if (!root) return undefined;
  let historicalBlock: WorkflowBlock | undefined;
  const sequence = async (
    parts: readonly { key: string; blocks: readonly WorkflowBlock[]; offset?: number }[],
    cursor: WorkflowRunSequenceCursorV1 | undefined, next: WorkflowInvocationBindingRowV1 | undefined,
  ): Promise<Pick<WorkflowScopeFrameV1, 'blocks' | 'memberSlots'> | undefined> => {
    historicalBlock = undefined;
    const revision = Math.max(params.structureRevision ?? 0, Number(cursor?.revision ?? 0));
    if (!cursor && (!revision || !params.revisions)) return { blocks: parts.flatMap(part => part.blocks) };
    if (revision > 0 && params.revisions && !await params.revisions.loadThrough(revision)) return undefined;
    const members = parts.flatMap(({ key, blocks, offset = 0 }, part) => {
      const catalog = params.revisions?.readSequenceCatalog(revision, key, blocks, offset)
        ?? blocks.map((block, index) => ({ block, slot: offset + index }));
      if (part > 0 || !cursor) return catalog;
      const byId = new Map(catalog.map(member => [member.block.id, member]));
      const ordered = [...cursor.passed, ...cursor.ahead].flatMap(id => byId.get(id) ?? []);
      // A retained detail can address a member omitted before this frame reached it.
      // Its slot remains addressable, outside the sequence used for earlier results.
      if (next && !ordered.some(member => String(member.slot) === next.index.memberOrdinal)) {
        historicalBlock = catalog.find(member => String(member.slot) === next.index.memberOrdinal)?.block;
      }
      return ordered;
    });
    return { blocks: members.map(member => member.block), memberSlots: members.map(member => member.slot) };
  };
  const rootMembers = await sequence([
    { key: workflowSequenceKeyV1('$root', 'body'), blocks: params.definition.blocks },
    { key: workflowSequenceKeyV1('$root', 'failure'), blocks: params.definition.onRunFailure ?? [], offset: params.definition.blocks.length },
    { key: workflowSequenceKeyV1('$root', 'always'), blocks: params.definition.alwaysAtEnd ?? [],
      offset: workflowRootHandlerStartV1(params.definition, 'alwaysAtEnd') },
  ], params.rootSequenceCursor, ancestry[0]);
  if (!rootMembers) return undefined;
  let frame: WorkflowScopeFrameV1 = { ...rootMembers, scope: root.progress.invocationPath.scope };
  let definition = params.definition;
  let effectivePurpose = definition.purpose;
  let sourceKey = '$root';
  let inheritedConversationOwnerRecordId = root.index.id;
  let rootConversationOwner = root;
  let bodyOwner: Extract<WorkflowBlock, { kind: 'loop' | 'parallel' }> | undefined;
  let bodyOwnerKey: string | undefined;
  let itemValues: readonly JsonValue[] | undefined;
  let inputs = params.inputs ?? {};
  for (let position = 0; position < ancestry.length; position += 1) {
    const { index, progress } = ancestry[position]!;
    if (progress.frame) {
      if (!bodyOwner || progress.blockKind !== bodyOwner.kind || progress.frame.ownerBlockId !== bodyOwner.id || progress.invocationPath.blockId !== bodyOwner.id) return undefined;
      const source = progress.frame.source;
      let members: Pick<WorkflowScopeFrameV1, 'blocks' | 'memberSlots'> | undefined;
      const cursor = progress.container?.kind === 'body' ? progress.container.sequenceCursor : undefined;
      if (bodyOwner.kind === 'parallel') {
        if (source.kind !== 'branch') return undefined;
        const branch = bodyOwner.branches[Number(index.memberOrdinal)];
        if (!branch || branch.id !== source.branchId) return undefined;
        members = sourceKey === '$root'
          ? await sequence([{ key: workflowSequenceKeyV1(bodyOwner.id, 'branch', branch.id), blocks: branch.blocks }],
            cursor, ancestry[position + 1])
          : { blocks: branch.blocks };
      } else {
        if (source.kind !== (bodyOwner.repetition.kind === 'items' ? 'item' : 'iteration')
          || source.index !== index.memberOrdinal) return undefined;
        const parts = [{ key: workflowSequenceKeyV1(bodyOwner.id, 'body'), blocks: bodyOwner.body }];
        const evaluator = bodyOwner.repetition.kind === 'evaluate' ? [bodyOwner.repetition.evaluator] : [];
        members = sourceKey === '$root'
          ? await sequence([...parts, { key: workflowSequenceKeyV1(bodyOwner.id, 'evaluator'), blocks: evaluator, offset: bodyOwner.body.length }],
            cursor, ancestry[position + 1])
          : { blocks: [...bodyOwner.body, ...evaluator] };
      }
      if (!members) return undefined;
      const loop = bodyOwner.kind === 'loop' && source.kind !== 'branch' && bodyOwnerKey
        ? { blockId: bodyOwner.id, kind: bodyOwner.repetition.kind,
            ...(bodyOwner.repetition.kind === 'items' ? { execution: bodyOwner.repetition.execution } : {}),
            ownerKey: bodyOwnerKey, index: Number(source.index) } : undefined;
      frame = { parent: frame, structuralKey: params.keyOfInvocation(ancestry[position]!),
        ...members, scope: progress.invocationPath.scope, ...(loop ? { loop } : {}),
        ...(source.kind === 'item' && itemValues?.[Number(source.index)] !== undefined
          ? { item: { value: itemValues[Number(source.index)]!, index: Number(source.index),
            position: Number(source.index) + 1, count: itemValues.length } }
          : source.kind !== 'item' && frame.item ? { item: frame.item } : {}) };
      if (workflowBodyOwnsConversation(bodyOwner)) inheritedConversationOwnerRecordId = index.id;
      if (params.includeStructuralFrames && position === ancestry.length - 1) {
        return { leaf: bodyOwner, definition, effectivePurpose, sourceKey, frame, inheritedConversationOwnerRecordId,
          rootConversationOwnerRecordId: rootConversationOwner.index.id, rootConversationOwnerWorkspace: rootConversationOwner.progress.workspace, inputs };
      }
      bodyOwner = undefined;
      bodyOwnerKey = undefined;
      itemValues = undefined;
      continue;
    }
    if (bodyOwner) return undefined;
    const block = readWorkflowSequenceMemberV1(frame.blocks, readWorkflowMemberPositionV1(frame, Number(index.memberOrdinal))) ?? historicalBlock;
    historicalBlock = undefined;
    if (!block || block.kind !== progress.blockKind || block.id !== progress.invocationPath.blockId) return undefined;
    if (position === ancestry.length - 1) return params.includeStructuralFrames
      || block.kind === 'step' || block.kind === 'action' || block.kind === 'wait' || block.kind === 'workflow' || block.kind === 'code' || block.kind === 'finish'
      ? { leaf: block, definition, effectivePurpose, sourceKey, frame, inheritedConversationOwnerRecordId,
          rootConversationOwnerRecordId: rootConversationOwner.index.id, rootConversationOwnerWorkspace: rootConversationOwner.progress.workspace, inputs } : undefined;
    const next = ancestry[position + 1]!;
    const handler = 'onFailure' in block ? block.onFailure?.steps : undefined;
    if (handler && readWorkflowSequenceMemberV1(handler, next.index.memberOrdinal)?.id === next.progress.invocationPath.blockId
      && sameStrictJsonValue(progress.invocationPath.scope, next.progress.invocationPath.scope)) {
      frame = { parent: frame, structuralKey: params.keyOfInvocation(ancestry[position]!),
        blocks: handler, scope: progress.invocationPath.scope, ...(frame.item ? { item: frame.item } : {}) };
    } else if (block.kind === 'group') {
      frame = { parent: frame, structuralKey: params.keyOfInvocation(ancestry[position]!),
        blocks: workflowGroupInvocationBlocksV1(block), scope: progress.invocationPath.scope,
        ...(frame.item ? { item: frame.item } : {}) };
    } else if (block.kind === 'if') {
      if (progress.container?.kind !== 'if') return undefined;
      const { selected, sequenceCursor } = progress.container;
      const members = sourceKey === '$root'
        ? await sequence([{ key: workflowSequenceKeyV1(block.id, selected), blocks: block[selected] }], sequenceCursor, next)
        : { blocks: block[selected] };
      if (!members) return undefined;
      frame = { parent: frame, structuralKey: params.keyOfInvocation(ancestry[position]!), ...members,
        scope: progress.invocationPath.scope, ...(frame.item ? { item: frame.item } : {}) };
    } else if (block.kind === 'parallel' || block.kind === 'loop') {
      bodyOwner = block;
      bodyOwnerKey = params.keyOfInvocation(ancestry[position]!);
      if (params.inputs !== undefined && progress.container?.kind === 'loop' && progress.container.mode === 'items') {
        const source = progress.container.source;
        const reference = source.kind === 'definition' ? source.reference : undefined;
        const result = source.kind === 'result' ? await params.readInvocation(source.recordId) : undefined;
        const inputValue = reference?.kind === 'input' ? inputs[reference.name] : undefined;
        const value = reference?.kind === 'literal' ? reference.value : reference?.kind === 'input' && inputValue !== undefined
          ? readWorkflowValuePathV1(inputValue, reference.path ?? [])
          : source.kind === 'result' && result?.progress.result !== undefined
            ? readWorkflowValuePathV1(result.progress.result, source.path) : undefined;
        itemValues = Array.isArray(value) ? value : undefined;
      }
    } else if (block.kind === 'workflow') {
      const child = params.frozenChildren?.[block.workflowRef];
      if (!child) return undefined;
      definition = child;
      effectivePurpose = resolveWorkflowCalledPurposeV1(effectivePurpose, child.purpose);
      sourceKey = block.workflowRef;
      inputs = progress.container?.kind === 'body' ? progress.container.frameInputs ?? {} : {};
      // A called definition has its own lexical root and conversation owner.
      frame = { structuralKey: params.keyOfInvocation(ancestry[position]!), blocks: workflowDefinitionInvocationBlocksV1(child),
        scope: [...progress.invocationPath.scope, { kind: 'workflow', blockId: block.id }] };
      inheritedConversationOwnerRecordId = index.id;
      rootConversationOwner = ancestry[position]!;
    } else return undefined;
  }
  return undefined;
}

type Address = WorkflowProgressEnvelopeV1['invocationPath'];
type Scope = Address['scope'];
export type WorkflowAuthoredOccurrencePositionV1 = 'before' | 'enclosing' | 'selected' | 'inside' | 'after';

export type WorkflowAuthoredOccurrenceV1 = Readonly<{
  block: WorkflowBlock;
  definition: WorkflowDefinitionV1;
  order: readonly number[];
  parent: Address;
  ordinal: string;
  parallelFrame?: boolean;
  inCleanup: boolean;
}>;

export function compareWorkflowAuthoredOccurrenceOrderV1(left: readonly number[], right: readonly number[]): WorkflowAuthoredOccurrencePositionV1 {
  const size = Math.min(left.length, right.length);
  for (let index = 0; index < size; index++) {
    if (left[index] !== right[index]) return left[index]! < right[index]! ? 'before' : 'after';
  }
  return left.length === right.length ? 'selected' : left.length < right.length ? 'enclosing' : 'inside';
}

export function compareWorkflowAuthoredOccurrencesV1(
  left: WorkflowAuthoredOccurrenceV1,
  right: WorkflowAuthoredOccurrenceV1,
): WorkflowAuthoredOccurrencePositionV1 {
  return compareWorkflowAuthoredOccurrenceOrderV1(left.order, right.order);
}

/** Parallel siblings have no causal order. A replay reuses only siblings that completed. */
export function compareWorkflowReplayOccurrenceV1(input: Readonly<{
  path: Address;
  occurrence: WorkflowAuthoredOccurrenceV1;
  cut: Address;
  cutOccurrence: WorkflowAuthoredOccurrenceV1;
  locate: (path: Address) => WorkflowAuthoredOccurrenceV1 | undefined;
  wasFrameCompleted: (frame: Address) => boolean;
}>): WorkflowAuthoredOccurrencePositionV1 {
  const { path, cut, occurrence, cutOccurrence, locate, wasFrameCompleted } = input;
  for (let depth = 0; depth < Math.min(path.scope.length, cut.scope.length); depth += 1) {
    const marker = path.scope[depth]!;
    const selected = cut.scope[depth]!;
    if (sameStrictJsonValue(marker, selected)) continue;
    if (marker.kind === selected.kind && marker.blockId === selected.blockId) {
      const frame = { blockId: marker.blockId, scope: path.scope.slice(0, depth + 1) };
      if (locate(frame)?.parallelFrame) return wasFrameCompleted(frame) ? 'before' : 'after';
    }
    break;
  }
  return compareWorkflowAuthoredOccurrencesV1(occurrence, cutOccurrence);
}

/** Failure handlers run only after a new destination failure. They cannot be selected as the cut. */
export function resolveWorkflowExecutionSeedTargetV1(
  locate: (path: Address) => WorkflowAuthoredOccurrenceV1 | undefined,
  path: Address,
  kind: WorkflowRunExecutionSeedV1['kind'],
): WorkflowAuthoredOccurrenceV1 | undefined {
  const target = locate(path);
  if (!target || kind === 'test_step' && (
    target.block.kind === 'parallel' || target.block.kind === 'loop'
    || target.block.kind === 'if' || target.block.kind === 'group'
  )) return undefined;
  for (let occurrence = target, currentPath = path; ;) {
    if (occurrence.definition.onRunFailure?.some(block => block.id === occurrence.block.id)) return undefined;
    const parent = locate(occurrence.parent);
    if (!parent) return target;
    if (currentPath.scope.length === occurrence.parent.scope.length && 'onFailure' in parent.block
      && parent.block.onFailure?.steps?.some(block => block.id === occurrence.block.id)) return undefined;
    currentPath = occurrence.parent;
    occurrence = parent;
  }
}

const rootPath: Address = { blockId: '$root', scope: [] };

/** Find any reached or authored occurrence without expanding loops or executing the definition. */
export function createWorkflowAuthoredOccurrenceLocatorV1(
  definition: WorkflowDefinitionV1,
  children: Readonly<Record<string, WorkflowDefinitionV1>>,
) {
  type ScopeIndex = Readonly<{
    entries: ReadonlyMap<string, WorkflowAuthoredOccurrenceV1>;
    frame?: WorkflowAuthoredOccurrenceV1 & { block: Extract<WorkflowBlock, { kind: 'loop' | 'parallel' }> };
  }>;
  const scopes = new Map<string, ScopeIndex | undefined>();
  const indexScope = (scope: Scope): ScopeIndex | undefined => {
    const key = JSON.stringify(scope.map(marker => marker.kind === 'branch' ? [marker.kind, marker.blockId, marker.branchId]
      : marker.kind === 'iteration' ? [marker.kind, marker.blockId, marker.index] : [marker.kind, marker.blockId]));
    if (scopes.has(key)) return scopes.get(key);
    const entries = new Map<string, WorkflowAuthoredOccurrenceV1>();
    const visit = (blocks: readonly WorkflowBlock[], ownerDefinition: WorkflowDefinitionV1, prefix: readonly number[], parent: Address,
      inheritedCleanup: boolean, cleanupStart = blocks.length) => {
      for (let ordinal = 0; ordinal < blocks.length; ordinal++) {
        const block = readWorkflowSequenceMemberV1(blocks, ordinal)!;
        const order = [...prefix, ordinal];
        const inCleanup = inheritedCleanup || ordinal >= cleanupStart || block.runWhen === 'always';
        entries.set(block.id, { block, definition: ownerDefinition, order, parent, ordinal: String(ordinal), inCleanup });
        const nestedParent = { blockId: block.id, scope };
        if (block.kind === 'if') {
          visit(block.then, ownerDefinition, [...order, 0], nestedParent, inCleanup);
          visit(block.otherwise, ownerDefinition, [...order, 1], nestedParent, inCleanup);
        } else if (block.kind === 'group') {
          visit(workflowGroupInvocationBlocksV1(block), ownerDefinition, [...order, 0], nestedParent, inCleanup, block.body.length);
        }
        if ('onFailure' in block && block.onFailure?.steps) {
          visit(block.onFailure.steps, ownerDefinition, [...order, 2], nestedParent, inCleanup);
        }
      }
    };
    let frame: ScopeIndex['frame'];
    const marker = scope.at(-1);
    if (!marker) {
      visit(workflowDefinitionInvocationBlocksV1(definition), definition, [], rootPath, false,
        workflowRootHandlerStartV1(definition, 'alwaysAtEnd'));
    } else {
      const parentScope = scope.slice(0, -1);
      const owner = indexScope(parentScope)?.entries.get(marker.blockId);
      if (!owner) {
        scopes.set(key, undefined);
        return undefined;
      }
      const { block } = owner;
      const ownerPath = { blockId: block.id, scope: parentScope };
      const framePath = { blockId: block.id, scope };
      if (marker.kind === 'workflow' && block.kind === 'workflow') {
        const child = children[block.workflowRef];
        if (child) visit(workflowDefinitionInvocationBlocksV1(child), child, [...owner.order, 0], ownerPath, owner.inCleanup,
          workflowRootHandlerStartV1(child, 'alwaysAtEnd'));
      } else if (marker.kind === 'iteration' && block.kind === 'loop') {
        const order = [...owner.order, marker.index];
        frame = { ...owner, block, order, parent: ownerPath, ordinal: String(marker.index),
          parallelFrame: block.repetition.kind === 'items' && block.repetition.execution === 'parallel' };
        visit(block.repetition.kind === 'evaluate' ? [...block.body, block.repetition.evaluator] : block.body,
          owner.definition, order, framePath, owner.inCleanup);
      } else if (marker.kind === 'branch' && block.kind === 'parallel') {
        const branch = block.branches.findIndex(branch => branch.id === marker.branchId);
        if (branch >= 0) {
          const order = [...owner.order, branch];
          frame = { ...owner, block, order, parent: ownerPath, ordinal: String(branch), parallelFrame: true };
          visit(block.branches[branch]!.blocks, owner.definition, order, framePath, owner.inCleanup);
        }
      }
    }
    const index = { entries, frame };
    scopes.set(key, index);
    return index;
  };
  return (path: Address): WorkflowAuthoredOccurrenceV1 | undefined => {
    const found = indexScope(path.scope);
    if (found?.frame?.block.id === path.blockId) return found.frame;
    return found?.entries.get(path.blockId);
  };
}
