import type {
    WorkflowBlock,
    WorkflowDefinitionV1,
} from '@happier-dev/protocol/workflows/workflowV1';
import { projectWorkflowWaitMetadataV1, workflowDefinitionInvocationBlocksV1, workflowGroupInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isWorkflowActionApprovalInvocationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { readWorkflowValuePathV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { projectWorkflowLoopItemDisplayLabelV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { isBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type {
    WorkflowInvocationPathV1,
    WorkflowProgressEnvelopeV1,
    WorkflowRunInvocationIndexV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import { classifyWorkflowInvocationCoverage, type WorkflowInvocationCoverageKind, type WorkflowRecordedStatus } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { t } from '@/text';
import {
    indexWorkflowFlowRunStates,
    resolveWorkflowFlowScopedNodeId,
    type WorkflowFlowNodeRunState,
    type WorkflowFlowProjection,
    type WorkflowFlowRunStateRepetition,
} from '@/components/workflows/flow/workflowFlowProjection';

/**
 * Navigable identity for invocation rows that have not been opened.
 *
 * The approved disclosure (FLOW §5.2) deliberately keeps authored block ids,
 * branch ids and scope paths out of the server-readable invocation index, and
 * widening it is a separate privacy decision. An authorized client, however,
 * already holds the frozen definition it read with the Run, and the index does
 * expose parent links, local member order and retry number — which is exactly
 * the coordinator's own slot mapping. Walking one against the other recovers
 * "which node, which occurrence" for every loaded row without decrypting
 * anything, without a second store and without eagerly opening private detail.
 *
 * When an exact row *has* been opened, its recorded `invocationPath` is
 * authoritative and is used instead of the derivation: this owner returns one
 * map, so Activity, Flow and the detail selection cannot disagree.
 */

export type WorkflowOccurrenceCoordinate =
    | Readonly<{ kind: 'branch'; blockId: string; branchId: string }>
    | Readonly<{ kind: 'workflow'; blockId: string }>
    | Readonly<{ kind: 'item'; blockId: string; index: number; displayLabel?: string }>
    | Readonly<{ kind: 'iteration'; blockId: string; index: number }>;

/** Shared wording for Map, Steps and conversation-row occurrence previews. */
export function formatWorkflowOccurrenceLabel(
    occurrence: readonly WorkflowOccurrenceCoordinate[],
    projection: WorkflowFlowProjection | null,
    scope: 'full' | 'repetition' = 'full',
): string | undefined {
    const workflowPath: string[] = [];
    const parts = occurrence.map((coordinate) => {
        if (coordinate.kind === 'branch') {
            return projection?.nodesById.get(resolveWorkflowFlowScopedNodeId(`${coordinate.blockId}#${coordinate.branchId}`, workflowPath))?.label
                ?? coordinate.branchId;
        }
        if (coordinate.kind === 'workflow') {
            const label = projection?.nodesById.get(resolveWorkflowFlowScopedNodeId(coordinate.blockId, workflowPath))?.label;
            workflowPath.push(coordinate.blockId);
            return label ?? t('workflows.page.blocks.menuRun');
        }
        const number = String(coordinate.index + 1);
        return coordinate.kind === 'item'
            ? coordinate.displayLabel ?? t('workflows.run.occurrenceItem', { number })
            : t('workflows.run.occurrenceRound', { number });
    }).filter((_, index) => scope === 'full' || occurrence[index]?.kind === 'item' || occurrence[index]?.kind === 'iteration');
    return parts.length === 0 ? undefined : parts.join(' · ');
}

/** Orders and groups the held index once for both Needs you and a Review link. */
export function projectWorkflowAttentionIndexRows(
    attentionRows: readonly WorkflowRunInvocationIndexV1[],
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>,
    permissionInvocationId: string | undefined,
) {
    type IndexRow = { invocation: WorkflowRunInvocationIndexV1; members: WorkflowRunInvocationIndexV1[] };
    const rows: IndexRow[] = [];
    const byNode = new Map<string, IndexRow>();
    const occurrenceOf = (invocation: WorkflowRunInvocationIndexV1) => structure.get(invocation.id)?.occurrence ?? [];
    for (const invocation of attentionRows) {
        if (invocation.id === permissionInvocationId) continue;
        const nodeId = structure.get(invocation.id)?.nodeId ?? null;
        const repeated = occurrenceOf(invocation).some((coordinate) => coordinate.kind === 'item' || coordinate.kind === 'iteration');
        // Each held approval has its own decision, even while the request is loading.
        const repeatedNodeId = repeated && invocation.lifecycle !== 'waiting_for_approval' ? nodeId : null;
        const existing = repeatedNodeId === null ? undefined : byNode.get(repeatedNodeId);
        if (existing) {
            existing.members.push(invocation);
            continue;
        }
        const row: IndexRow = { invocation, members: [invocation] };
        rows.push(row);
        if (repeatedNodeId !== null) byNode.set(repeatedNodeId, row);
    }
    for (const row of rows) {
        if (row.members.length < 2) continue;
        row.members.sort((a, b) => compareWorkflowOccurrences(occurrenceOf(a), occurrenceOf(b)));
        row.invocation = row.members[0] ?? row.invocation;
    }
    return rows;
}

export type WorkflowInvocationStructureEntry = Readonly<{
    invocationId: string;
    /**
     * The Flow node this row belongs to, or `null` when the public index cannot
     * resolve exactly one. `null` is a truthful "not known yet", never a guess.
     */
    nodeId: string | null;
    /** The authored block, `'$root'` for the structural root, or `null` when unresolved. */
    blockId: string | null;
    invocationPath?: WorkflowInvocationPathV1 | null;
    /** Scoped occurrence coordinates, outermost first. */
    occurrence: readonly WorkflowOccurrenceCoordinate[];
    /** True for a structural frame row (root, parallel branch body, loop iteration body). */
    isFrame: boolean;
    /** Structural success is not a completed executable leaf. */
    coverageKind: WorkflowInvocationCoverageKind;
}>;

type Scope = WorkflowInvocationPathV1['scope'];
type FrozenChildren = Readonly<Record<string, WorkflowDefinitionV1>>;

function scopedBlockId(blockId: string, scope: Scope): string {
    return resolveWorkflowFlowScopedNodeId(blockId, scope.flatMap((entry) => entry.kind === 'workflow' ? [entry.blockId] : []));
}

type ParallelBlock = Extract<WorkflowBlock, { kind: 'parallel' }>;
type LoopBlock = Extract<WorkflowBlock, { kind: 'loop' }>;
type IfBlock = Extract<WorkflowBlock, { kind: 'if' }>;

/** Map occurrence names and the Steps engine projection resolve the same frozen lexical item. */
export function readWorkflowLoopOccurrenceItem(params: Readonly<{
    loop: LoopBlock | undefined;
    index: number;
    inputs?: Readonly<Record<string, JsonValue>>;
    outerItem?: JsonValue;
}>): JsonValue | undefined {
    const reference = params.loop?.repetition.kind === 'items' ? params.loop.repetition.items : undefined;
    const collection = reference?.kind === 'literal' ? reference.value
        : reference?.kind === 'input' && params.inputs?.[reference.name] !== undefined
            ? readWorkflowValuePathV1(params.inputs[reference.name]!, reference.path ?? [])
            : reference?.kind === 'item' && reference.field === 'value' && params.outerItem !== undefined
                ? readWorkflowValuePathV1(params.outerItem, reference.path ?? []) : undefined;
    return Array.isArray(collection) ? collection[params.index] : undefined;
}

/**
 * What a row's *children* mean. The coordinator assigns `memberOrdinal` inside
 * exactly one of these containers, so this union is the whole mapping rule.
 */
type MemberContext =
    | Readonly<{ kind: 'list'; blocks: readonly WorkflowBlock[]; scope: Scope }>
    | Readonly<{ kind: 'conditionalBlocks'; block: IfBlock; scope: Scope }>
    | Readonly<{ kind: 'branchFrames'; block: ParallelBlock; scope: Scope }>
    | Readonly<{ kind: 'memberFrames'; block: LoopBlock; scope: Scope }>
    | Readonly<{ kind: 'loopBody'; block: LoopBlock; scope: Scope }>;

type ResolvedMember = Readonly<{
    blockId: string | null;
    isFrame: boolean;
    scope: Scope;
    children: MemberContext | null;
}>;

function toIndex(decimal: string): number | null {
    // Canonical nonnegative decimal strings; anything else is not a slot we can
    // reason about and stays unresolved rather than being coerced.
    if (!/^\d+$/.test(decimal)) return null;
    const value = Number(decimal);
    return Number.isSafeInteger(value) ? value : null;
}

function childContextForBlock(block: WorkflowBlock, scope: Scope, frozenChildren: FrozenChildren): MemberContext | null {
    switch (block.kind) {
        case 'step':
        case 'action':
        case 'code':
        case 'wait': return block.onFailure?.steps ? { kind: 'list', blocks: block.onFailure.steps, scope } : null;
        case 'workflow': {
            const child = frozenChildren[block.workflowRef];
            return child === undefined ? null : { kind: 'list', blocks: workflowDefinitionInvocationBlocksV1(child),
                scope: [...scope, { kind: 'workflow', blockId: block.id }] };
        }
        case 'parallel': return { kind: 'branchFrames', block, scope };
        case 'loop': return { kind: 'memberFrames', block, scope };
        case 'if': return { kind: 'conditionalBlocks', block, scope };
        case 'group': return { kind: 'list', blocks: workflowGroupInvocationBlocksV1(block), scope };
        case 'finish': return null;
    }
}

function resolveListMember(
    blocks: readonly WorkflowBlock[],
    ordinal: number,
    scope: Scope,
    frozenChildren: FrozenChildren,
): ResolvedMember | null {
    const block = blocks[ordinal];
    if (block === undefined) return null;
    return { blockId: block.id, isFrame: false, scope, children: childContextForBlock(block, scope, frozenChildren) };
}

const UNRESOLVED: ResolvedMember = { blockId: null, isFrame: false, scope: [], children: null };

function resolveMember(context: MemberContext, ordinal: number, frozenChildren: FrozenChildren): ResolvedMember | null {
    switch (context.kind) {
        case 'list':
            return resolveListMember(context.blocks, ordinal, context.scope, frozenChildren);
        case 'conditionalBlocks': {
            // Which branch executed is a private decision. When only one branch
            // can hold this ordinal the answer is structural; otherwise the row
            // stays unresolved until it is opened.
            const inThen = ordinal < context.block.then.length;
            const inOtherwise = ordinal < context.block.otherwise.length;
            if (inThen && inOtherwise) return UNRESOLVED;
            if (inThen) return resolveListMember(context.block.then, ordinal, context.scope, frozenChildren);
            if (inOtherwise) return resolveListMember(context.block.otherwise, ordinal, context.scope, frozenChildren);
            return null;
        }
        case 'branchFrames': {
            const branch = context.block.branches[ordinal];
            if (branch === undefined) return null;
            const scope: Scope = [
                ...context.scope,
                { kind: 'branch', blockId: context.block.id, branchId: branch.id },
            ];
            return {
                blockId: context.block.id,
                isFrame: true,
                scope,
                children: { kind: 'list', blocks: branch.blocks, scope },
            };
        }
        case 'memberFrames': {
            const scope: Scope = [
                ...context.scope,
                { kind: 'iteration', blockId: context.block.id, index: ordinal },
            ];
            return {
                blockId: context.block.id,
                isFrame: true,
                scope,
                children: { kind: 'loopBody', block: context.block, scope },
            };
        }
        case 'loopBody': {
            const body = context.block.body;
            if (ordinal < body.length) return resolveListMember(body, ordinal, context.scope, frozenChildren);
            // The evaluator continuation runs after the body and occupies the
            // slot immediately past it.
            const repetition = context.block.repetition;
            if (repetition.kind === 'evaluate' && ordinal === body.length) {
                return {
                    blockId: repetition.evaluator.id,
                    isFrame: false,
                    scope: context.scope,
                    children: null,
                };
            }
            return null;
        }
    }
}

/**
 * The Flow node id for a resolved row.
 *
 * A parallel branch frame belongs to its own branch node so an occurrence is
 * attributed precisely; every other row belongs to its authored block.
 */
export function resolveWorkflowFlowNodeIdForInvocation(params: Readonly<{
    blockId: string | null;
    scope: Scope;
    isFrame: boolean;
}>): string | null {
    if (params.blockId === null || params.blockId === '$root') return null;
    if (params.isFrame) {
        const tail = params.scope[params.scope.length - 1];
        if (tail !== undefined && tail.kind === 'branch' && tail.blockId === params.blockId) {
            return scopedBlockId(`${params.blockId}#${tail.branchId}`, params.scope);
        }
    }
    return scopedBlockId(params.blockId, params.scope);
}

/**
 * Prior results a replay reused, scoped to the loop item the caller shows.
 * Without a selected item, include inner occurrences only when their loop was itself reused.
 */
export function indexWorkflowReusedFlowNodes(
    reused: readonly WorkflowInvocationPathV1[] | undefined,
    reusedFailures: readonly WorkflowInvocationPathV1[] | undefined,
    selectedLoopIndex: (loopNodeId: string) => number | undefined = () => undefined,
): ReadonlyMap<string, 'completed' | 'failed'> {
    const nodes = new Map<string, 'completed' | 'failed'>();
    const prior = [...(reused ?? []).map(path => ({ path, lifecycle: 'completed' as const })),
        ...(reusedFailures ?? []).map(path => ({ path, lifecycle: 'failed' as const }))];
    for (const { path, lifecycle } of prior) {
        const inShownItems = path.scope.every((marker, index) => {
            if (marker.kind !== 'iteration') return true;
            const loopId = resolveWorkflowFlowNodeIdForInvocation({ blockId: marker.blockId, scope: path.scope.slice(0, index), isFrame: false });
            const selected = loopId === null ? undefined : selectedLoopIndex(loopId);
            return selected === undefined
                ? prior.some(({ path: candidate }) => candidate.blockId === marker.blockId && pluginJsonValuesEqual(candidate.scope, path.scope.slice(0, index)))
                : selected === marker.index;
        });
        if (!inShownItems) continue;
        const nodeId = resolveWorkflowFlowNodeIdForInvocation({ ...path, isFrame: true });
        if (nodeId !== null) nodes.set(nodeId, lifecycle);
    }
    return nodes;
}

function collectWorkflowBlocksById(
    blocks: readonly WorkflowBlock[], into: Map<string, WorkflowBlock>, frozenChildren: FrozenChildren,
    workflowPath: readonly string[] = [], refs: readonly string[] = [],
    defaultParticipant?: WorkflowDefinitionV1['defaults']['participant'],
    itemParticipantNodes?: Set<string>,
    acceptedItemParticipants?: ReadonlySet<string>,
    sourceRefsByNode?: Map<string, string | null>,
): void {
    const record = (block: WorkflowBlock): void => {
        const nodeId = resolveWorkflowFlowScopedNodeId(block.id, workflowPath);
        into.set(nodeId, block);
        sourceRefsByNode?.set(nodeId, refs[refs.length - 1] ?? null);
        const participant = block.kind === 'step' ? block.execution?.participant ?? defaultParticipant : undefined;
        if (block.kind === 'step' && ((participant?.kind === 'item' && (participant.path?.length ?? 0) === 0)
            || acceptedItemParticipants?.has(JSON.stringify([refs[refs.length - 1] ?? '$root', block.id])))) itemParticipantNodes?.add(nodeId);
    };
    for (const block of blocks) {
        record(block);
        if ('onFailure' in block && block.onFailure?.steps) {
            collectWorkflowBlocksById(block.onFailure.steps, into, frozenChildren, workflowPath, refs, defaultParticipant, itemParticipantNodes, acceptedItemParticipants, sourceRefsByNode);
        }
        switch (block.kind) {
            case 'step':
            case 'action':
            case 'wait': break;
            case 'workflow': {
                const child = frozenChildren[block.workflowRef];
                if (child !== undefined && !refs.includes(block.workflowRef)) {
                    collectWorkflowBlocksById(workflowDefinitionInvocationBlocksV1(child), into, frozenChildren, [...workflowPath, block.id], [...refs, block.workflowRef],
                        child.defaults.participant, itemParticipantNodes, acceptedItemParticipants, sourceRefsByNode);
                }
                break;
            }
            case 'parallel':
                for (const branch of block.branches) collectWorkflowBlocksById(branch.blocks, into, frozenChildren, workflowPath, refs, defaultParticipant, itemParticipantNodes, acceptedItemParticipants, sourceRefsByNode);
                break;
            case 'loop':
                collectWorkflowBlocksById(block.body, into, frozenChildren, workflowPath, refs, defaultParticipant, itemParticipantNodes, acceptedItemParticipants, sourceRefsByNode);
                if (block.repetition.kind === 'evaluate') record(block.repetition.evaluator);
                break;
            case 'if':
                collectWorkflowBlocksById(block.then, into, frozenChildren, workflowPath, refs, defaultParticipant, itemParticipantNodes, acceptedItemParticipants, sourceRefsByNode);
                collectWorkflowBlocksById(block.otherwise, into, frozenChildren, workflowPath, refs, defaultParticipant, itemParticipantNodes, acceptedItemParticipants, sourceRefsByNode);
                break;
            case 'group':
                collectWorkflowBlocksById(workflowGroupInvocationBlocksV1(block), into, frozenChildren, workflowPath, refs,
                    defaultParticipant, itemParticipantNodes, acceptedItemParticipants, sourceRefsByNode);
                break;
        }
    }
}

/** Resolve a private invocation's authored block through the same frozen identity owner as the map. */
export function resolveWorkflowInvocationBlock(params: Readonly<{
    definition: WorkflowDefinitionV1;
    frozenChildren?: FrozenChildren;
    invocationPath: WorkflowInvocationPathV1;
}>): WorkflowBlock | undefined {
    return resolveWorkflowInvocationBlockContext(params)?.block;
}

type CachedWorkflowBlockIndex = Readonly<{
    blocks: ReadonlyMap<string, WorkflowBlock>;
    sourceRefs: ReadonlyMap<string, string | null>;
}>;

type DefinitionBlockIndexCache = {
    empty?: CachedWorkflowBlockIndex;
    byFrozenChildren?: WeakMap<FrozenChildren, CachedWorkflowBlockIndex>;
};

const EMPTY_FROZEN_CHILDREN: FrozenChildren = Object.freeze({});
const workflowBlockIndexCache = new WeakMap<WorkflowDefinitionV1, DefinitionBlockIndexCache>();

function hasFrozenChildren(frozenChildren: FrozenChildren | undefined): frozenChildren is FrozenChildren {
    if (!frozenChildren) return false;
    for (const _key in frozenChildren) {
        if (Object.prototype.hasOwnProperty.call(frozenChildren, _key)) return true;
    }
    return false;
}

function getWorkflowBlockIndex(
    definition: WorkflowDefinitionV1,
    frozenChildren: FrozenChildren | undefined,
): CachedWorkflowBlockIndex {
    let entry = workflowBlockIndexCache.get(definition);
    if (entry === undefined) {
        entry = {};
        workflowBlockIndexCache.set(definition, entry);
    }
    if (!hasFrozenChildren(frozenChildren)) {
        if (entry.empty === undefined) {
            const blocks = new Map<string, WorkflowBlock>();
            const sourceRefs = new Map<string, string | null>();
            collectWorkflowBlocksById(
                workflowDefinitionInvocationBlocksV1(definition),
                blocks,
                EMPTY_FROZEN_CHILDREN,
                [],
                [],
                undefined,
                undefined,
                undefined,
                sourceRefs,
            );
            entry.empty = { blocks, sourceRefs };
        }
        return entry.empty;
    }
    entry.byFrozenChildren ??= new WeakMap<FrozenChildren, CachedWorkflowBlockIndex>();
    let cached = entry.byFrozenChildren.get(frozenChildren);
    if (cached === undefined) {
        const blocks = new Map<string, WorkflowBlock>();
        const sourceRefs = new Map<string, string | null>();
        collectWorkflowBlocksById(
            workflowDefinitionInvocationBlocksV1(definition),
            blocks,
            frozenChildren,
            [],
            [],
            undefined,
            undefined,
            undefined,
            sourceRefs,
        );
        cached = { blocks, sourceRefs };
        entry.byFrozenChildren.set(frozenChildren, cached);
    }
    return cached;
}

/** The frozen definition and its accepted source travel with the resolved block. */
export function resolveWorkflowInvocationBlockContext(params: Readonly<{
    definition: WorkflowDefinitionV1;
    frozenChildren?: FrozenChildren;
    sourceRef?: string | null;
    invocationPath: WorkflowInvocationPathV1;
}>): Readonly<{ block: WorkflowBlock; definition: WorkflowDefinitionV1; sourceRef: string | null }> | undefined {
    const frozenChildren = params.frozenChildren ?? EMPTY_FROZEN_CHILDREN;
    const { blocks, sourceRefs } = getWorkflowBlockIndex(params.definition, params.frozenChildren);
    const nodeId = scopedBlockId(params.invocationPath.blockId, params.invocationPath.scope);
    const block = blocks.get(nodeId);
    if (block === undefined) return undefined;
    const childRef = sourceRefs.get(nodeId) ?? null;
    const definition = childRef === null ? params.definition : frozenChildren[childRef];
    if (definition === undefined) return undefined;
    return { block, definition, sourceRef: childRef ?? params.sourceRef ?? null };
}

/** The Wait a row's frozen block carries, for a row whose progress is not opened yet. */
export function readWorkflowAuthoredWait(definition: WorkflowDefinitionV1 | null, frozenChildren: FrozenChildren | undefined,
    entry: WorkflowInvocationStructureEntry | undefined): WorkflowProgressEnvelopeV1['wait'] {
    if (definition === null || !entry?.nodeId || entry.isFrame) return undefined;
    const block = getWorkflowBlockIndex(definition, frozenChildren).blocks.get(entry.nodeId);
    return block?.kind === 'wait' ? projectWorkflowWaitMetadataV1(block) : undefined;
}

/**
 * Presentation only, never an opened-progress fact. A frozen, unambiguous
 * fieldless Wait can keep its Continue card in place while the exact read is
 * pending. Its caller must still require confirmed evidence before mutation.
 */
export function projectUnconfirmedWorkflowWaitReview(params: Readonly<{
    definition: WorkflowDefinitionV1 | null;
    frozenChildren?: FrozenChildren;
    invocation: WorkflowRunInvocationIndexV1 | null;
    structure: WorkflowInvocationStructureEntry | undefined;
}>): WorkflowProgressEnvelopeV1 | null {
    const { definition, invocation, structure } = params;
    if (!definition || !invocation || invocation.lifecycle !== 'waiting_for_review'
        || structure?.invocationId !== invocation.id || !structure.nodeId || structure.isFrame) return null;
    const { blocks } = getWorkflowBlockIndex(definition, params.frozenChildren);
    const block = blocks.get(structure.nodeId);
    if (block?.kind !== 'wait' || block.waitEndsAtFrom !== undefined) return null;
    const wait = projectWorkflowWaitMetadataV1(block);
    if (!wait && block.result !== undefined) return null;
    return {
        kind: 'happier.workflow-progress.v1', blockKind: 'wait',
        logicalInvocationRecordId: invocation.id, attempt: invocation.attempt,
        ...(wait ? { input: projectNativeJsonValueForTransport({ document: block.document, input: [] }), wait } : {}),
        ...(block.result ? { resultContract: block.result } : {}),
        invocationPath: { blockId: block.id, scope: structure.occurrence.map(entry => entry.kind === 'item'
            ? { kind: 'iteration' as const, blockId: entry.blockId, index: entry.index } : entry) },
    };
}

/**
 * The member context an *opened* row establishes for its own children. An
 * opened conditional additionally records which branch it selected, so its
 * subtree stops being ambiguous.
 */
function ownsProgressFrame(progress: WorkflowProgressEnvelopeV1): boolean {
    return progress.frame?.ownerBlockId === progress.invocationPath.blockId;
}

function selectedProgressBranch(progress: WorkflowProgressEnvelopeV1, blockKind: WorkflowBlock['kind'] | undefined): 'then' | 'otherwise' | undefined {
    return blockKind === 'if' && progress.container?.kind === 'if' ? progress.container.selected : undefined;
}

function childContextFromProgress(
    progress: WorkflowProgressEnvelopeV1,
    definition: WorkflowDefinitionV1,
    blocksById: ReadonlyMap<string, WorkflowBlock>,
    frozenChildren: FrozenChildren,
): MemberContext | null {
    const path = progress.invocationPath;
    if (path.blockId === '$root') return { kind: 'list', blocks: workflowDefinitionInvocationBlocksV1(definition), scope: [] };
    const block = blocksById.get(scopedBlockId(path.blockId, path.scope));
    if (block === undefined) return null;
    if (ownsProgressFrame(progress) && (block.kind === 'parallel' || block.kind === 'loop')) {
        if (block.kind === 'parallel') {
            const tail = path.scope[path.scope.length - 1];
            const branch = tail !== undefined && tail.kind === 'branch'
                ? block.branches.find((candidate) => candidate.id === tail.branchId)
                : undefined;
            return branch === undefined
                ? null
                : { kind: 'list', blocks: branch.blocks, scope: path.scope };
        }
        if (block.kind === 'loop') return { kind: 'loopBody', block, scope: path.scope };
        return null;
    }
    const selectedBranch = selectedProgressBranch(progress, block.kind);
    if (block.kind === 'if' && selectedBranch !== undefined) {
        const selected = selectedBranch === 'then' ? block.then : block.otherwise;
        return { kind: 'list', blocks: selected, scope: path.scope };
    }
    return childContextForBlock(block, path.scope, frozenChildren);
}

/**
 * Scope coordinates carry the authored distinction between an item occurrence
 * and a plain iteration, which the private path alone does not record.
 *
 * The frozen definition is the authority. `frameHint` is consulted only for a
 * loop the read definition cannot explain — an observed or partially readable
 * definition — where an opened row's own frame is the single remaining fact.
 */
const EMPTY_OCCURRENCE: readonly WorkflowOccurrenceCoordinate[] = Object.freeze([]);

function areInvocationScopesEqual(left: Scope, right: Scope): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        const a = left[i]!;
        const b = right[i]!;
        if (a.kind !== b.kind || a.blockId !== b.blockId) return false;
        if (a.kind === 'branch' && b.kind === 'branch') {
            if (a.branchId !== b.branchId) return false;
        } else if (a.kind === 'iteration' && b.kind === 'iteration') {
            if (a.index !== b.index) return false;
        }
    }
    return true;
}

function describeOccurrence(
    scope: Scope,
    loopsById: ReadonlyMap<string, LoopBlock>,
    frameHint?: WorkflowProgressEnvelopeV1['frame'],
    itemLabels?: ReadonlyMap<string, string>,
): readonly WorkflowOccurrenceCoordinate[] {
    if (scope.length === 0) return EMPTY_OCCURRENCE;
    const hasItemLabels = itemLabels !== undefined && itemLabels.size > 0;
    const workflowPath: string[] = [];
    const result: WorkflowOccurrenceCoordinate[] = new Array(scope.length);
    for (let position = 0; position < scope.length; position += 1) {
        const entry = scope[position]!;
        if (entry.kind === 'workflow') workflowPath.push(entry.blockId);
        if (entry.kind === 'branch' || entry.kind === 'workflow') {
            result[position] = entry;
            continue;
        }
        const loop = loopsById.get(resolveWorkflowFlowScopedNodeId(entry.blockId, workflowPath));
        const isItem = loop !== undefined
            ? loop.repetition.kind === 'items'
            : frameHint?.ownerBlockId === entry.blockId && frameHint.source.kind === 'item';
        const displayLabel = isItem && hasItemLabels ? itemLabels.get(JSON.stringify(scope.slice(0, position + 1))) : undefined;
        result[position] = isItem
            ? { kind: 'item' as const, blockId: entry.blockId, index: entry.index,
                ...(displayLabel === undefined ? {} : { displayLabel }) }
            : { kind: 'iteration' as const, blockId: entry.blockId, index: entry.index };
    }
    return result;
}

/** Walk the selected row and its loaded parents, closest first. */
export function* walkWorkflowInvocationAncestry(
    invocationId: string,
    invocationById: ReadonlyMap<string, WorkflowRunInvocationIndexV1>,
): Iterable<WorkflowRunInvocationIndexV1> {
    const seen = new Set<string>();
    let ancestor = invocationById.get(invocationId);
    while (ancestor !== undefined && !seen.has(ancestor.id)) {
        seen.add(ancestor.id);
        yield ancestor;
        ancestor = ancestor.parentRecordId === null ? undefined : invocationById.get(ancestor.parentRecordId);
    }
}

/**
 * A Run's rows as its steps draw them: an Action held for approval asks in a row of its own that no step draws, so the
 * Action's own row is the one that waits.
 */
export function projectWorkflowHeldActions<T extends WorkflowRunInvocationIndexV1>(invocations: readonly T[]): readonly T[] {
    const held = new Set<string>();
    const stepRows = invocations.filter((invocation) => {
        if (!isWorkflowActionApprovalInvocationV1(invocation)) return true;
        if (invocation.lifecycle === 'waiting_for_review' && invocation.parentRecordId !== null) held.add(invocation.parentRecordId);
        return false;
    });
    return held.size === 0 ? stepRows
        : stepRows.map((invocation) => held.has(invocation.id) ? { ...invocation, lifecycle: 'waiting_for_approval' as const } : invocation);
}

export type WorkflowInvocationOpenedEvidence = Readonly<{ index: WorkflowRunInvocationIndexV1; progress: WorkflowProgressEnvelopeV1 }>;

export type WorkflowInvocationStructureInputs = Readonly<{
    definition: WorkflowDefinitionV1 | null;
    frozenChildren?: FrozenChildren;
    /** Accepted definitions flatten selection; sidecars retain the original participant binding. */
    materializedLeaves?: readonly WorkflowMaterializedLeafV1[];
    invocations: readonly WorkflowRunInvocationIndexV1[];
    onUnopenedBranch?: (invocation: WorkflowRunInvocationIndexV1) => void;
    /** Exact rows already opened through the authorized Action; authoritative when present. */
    progressByInvocationId?: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    /** Exact opened tokens qualify additional private labels; stale retained content cannot disclose them. */
    invocationEvidenceById?: ReadonlyMap<string, WorkflowInvocationOpenedEvidence>;
    /** Home-qualified Session titles from the canonical display-name projection; no private reads. */
    sessionDisplayLabelsById?: Pick<ReadonlyMap<string, string>, 'get'>;
    resolveAgentLabel?: (targetKey: string) => string | null;
    /** Immutable accepted inputs can name cold occurrences without opening private invocation bodies. */
    inputs?: Readonly<Record<string, JsonValue>>;
    serverId?: string | null;
}>;

type WorkflowInvocationStructureObservation = Pick<WorkflowInvocationStructureInputs,
    'invocations' | 'progressByInvocationId' | 'invocationEvidenceById' | 'sessionDisplayLabelsById' | 'onUnopenedBranch'>;

type ItemFrameLabel = Readonly<{ scopeKey: string; label: string }>;

export function readCurrentWorkflowInvocationProgress(invocation: WorkflowRunInvocationIndexV1, opened: WorkflowInvocationOpenedEvidence | undefined) {
    return opened && opened.index.id === invocation.id && opened.index.runId === invocation.runId
        && opened.index.attempt === invocation.attempt && opened.index.contentRevision === invocation.contentRevision
        && opened.progress.attempt === invocation.attempt ? opened.progress : undefined;
}

/** Physical item-frame evidence is the sole private ancestor input of an opened path. */
function qualifiedItemFrameLabel(invocation: WorkflowRunInvocationIndexV1, opened: WorkflowInvocationOpenedEvidence | undefined): ItemFrameLabel | undefined {
    return itemFrameLabelFromProgress(readCurrentWorkflowInvocationProgress(invocation, opened));
}

function itemFrameLabelFromProgress(progress: WorkflowProgressEnvelopeV1 | undefined): ItemFrameLabel | undefined {
    if (!progress) return undefined;
    const frame = itemFrameFromProgress(progress);
    if (!frame || frame.label === null) return undefined;
    return { scopeKey: JSON.stringify(progress.invocationPath.scope), label: frame.label };
}

function itemFrameFromProgress(progress: WorkflowProgressEnvelopeV1) {
    const frame = progress.frame;
    if (progress.blockKind !== 'loop' || frame?.ownerBlockId !== progress.invocationPath.blockId || frame.source.kind !== 'item') return undefined;
    const scope = progress.invocationPath.scope;
    const coordinate = scope[scope.length - 1];
    if (coordinate?.kind !== 'iteration' || coordinate.blockId !== frame.ownerBlockId
        || String(coordinate.index) !== frame.source.index) return undefined;
    return { index: coordinate.index, label: frame.source.displayLabel ?? null };
}

export type WorkflowItemWorkerRef = Readonly<{ kind: 'session'; sessionId: string } | { kind: 'detached_run'; runId: string }>;

/** The conversation or Run in which a step's Agent works. */
export function readWorkflowItemWorkerRef(execution: WorkflowProgressEnvelopeV1['execution']): WorkflowItemWorkerRef | undefined {
    if (execution?.kind === 'session' || execution?.kind === 'session_ready') return { kind: 'session', sessionId: execution.sessionId };
    return execution?.kind === 'detached_run' ? { kind: 'detached_run', runId: execution.runId } : undefined;
}

/** The Items view reads only current, authorized page facts and never sees the source value or execution input. */
export function projectWorkflowItemInvocationEvidence(
    invocation: WorkflowRunInvocationIndexV1,
    opened: WorkflowInvocationOpenedEvidence | undefined,
    canInspectExecution: boolean,
) {
    const progress = readCurrentWorkflowInvocationProgress(invocation, opened);
    if (!progress || progress.blockKind === 'root') return undefined;
    const { invocationPath, blockKind, container } = progress;
    return {
        invocationPath,
        nodeId: scopedBlockId(invocationPath.blockId, invocationPath.scope),
        blockKind,
        isFrame: progress.frame !== undefined,
        itemFrame: itemFrameFromProgress(progress),
        itemCount: container?.kind === 'loop' && container.mode === 'items' ? Number(container.itemCount) : undefined,
        workerRef: canInspectExecution ? readWorkflowItemWorkerRef(progress.execution) : undefined,
    };
}

type AncestorStructureField = 'blockId' | 'scopeKey' | 'ownsFrame' | 'selectedBranch';
type StructureInvocation = WorkflowRunInvocationIndexV1 & Readonly<{ opened?: WorkflowInvocationOpenedEvidence }>;

type WorkflowInvocationStructureProjector = ((observation: WorkflowInvocationStructureObservation) => ReadonlyMap<string, WorkflowInvocationStructureEntry>) & Readonly<{
    /** null: unopened structural ancestry; otherwise only these physical item-label scopes. */
    ancestorLabelScopes: (opened: WorkflowInvocationOpenedEvidence | undefined) => readonly string[] | null;
    itemFrameLabel: typeof qualifiedItemFrameLabel;
    /** Only the private inputs childContextFromProgress consumes; root progress never maps children. */
    ancestorStructureInput: (invocation: StructureInvocation | undefined, field: AncestorStructureField) => string | boolean | undefined;
}>;

/** Index the frozen document once; both a complete outline and a mounted row's ancestry use this owner. */
export function createWorkflowInvocationStructureProjector(context: Omit<WorkflowInvocationStructureInputs,
    keyof WorkflowInvocationStructureObservation>): WorkflowInvocationStructureProjector {
    const params = context;
    const definition = params.definition;

    const blocksById = new Map<string, WorkflowBlock>();
    const frozenChildren = params.frozenChildren ?? {};
    const itemParticipantNodes = new Set<string>();
    const acceptedItemParticipants = new Set(params.materializedLeaves?.flatMap(leaf => {
        const reference = leaf.participantBindings?.reference;
        return leaf.kind === 'step' && reference?.kind === 'item' && (reference.path?.length ?? 0) === 0
            ? [JSON.stringify([leaf.sourceKey, leaf.blockId])] : [];
    }));
    if (definition !== null) collectWorkflowBlocksById(workflowDefinitionInvocationBlocksV1(definition), blocksById, frozenChildren, [], [], definition.defaults.participant, itemParticipantNodes, acceptedItemParticipants);
    const loopsById = new Map<string, LoopBlock>();
    for (const [key, block] of blocksById) if (block.kind === 'loop') loopsById.set(key, block);
    const project = (observation: WorkflowInvocationStructureObservation): ReadonlyMap<string, WorkflowInvocationStructureEntry> => {
    if (definition === null) return new Map();
    const params = { ...context, ...observation };
    const entries = new Map<string, WorkflowInvocationStructureEntry>();
    const invocationById = new Map(params.invocations.map(invocation => [invocation.id, invocation]));
    const currentProgressById = new Map<string, WorkflowProgressEnvelopeV1>();
    const itemLabelsById = new Map<string, Readonly<{ scopeKey: string; label: string }>>();
    for (const invocation of params.invocations) {
        const opened = params.invocationEvidenceById?.get(invocation.id);
        const progress = readCurrentWorkflowInvocationProgress(invocation, opened);
        if (progress === undefined) continue;
        currentProgressById.set(invocation.id, progress);
        const label = itemFrameLabelFromProgress(progress);
        if (label) itemLabelsById.set(invocation.id, label);
    }

    const record = (
        invocationId: string,
        resolved: Readonly<{ blockId: string | null; scope: Scope; isFrame: boolean; blockKind?: WorkflowProgressEnvelopeV1['blockKind'] }>,
        frameHint?: WorkflowProgressEnvelopeV1['frame'],
    ): void => {
        const block = resolved.blockId === null ? undefined : blocksById.get(scopedBlockId(resolved.blockId, resolved.scope));
        // An opened row states its own kind, including inside a called workflow.
        // The parent definition can explain only unopened parent-definition rows.
        const blockKind = resolved.blockKind ?? block?.kind;
        // A replacement can reuse the same scope. Its leaf may name only its own
        // loaded item-frame ancestry, never an older frame with matching coordinates.
        let itemLabels: Map<string, string> | undefined;
        if (itemLabelsById.size > 0 && resolved.scope.length > 0) {
            for (const ancestor of walkWorkflowInvocationAncestry(invocationId, invocationById)) {
                const label = itemLabelsById.get(ancestor.id);
                if (label) {
                    itemLabels ??= new Map<string, string>();
                    if (!itemLabels.has(label.scopeKey)) itemLabels.set(label.scopeKey, label.label);
                }
            }
        }
        let occurrence = describeOccurrence(resolved.scope, loopsById, frameHint, itemLabels);
        let acceptedItemLabel: string | undefined;
        if (occurrence.length > 0) {
            let hasItem = false;
            for (let i = 0; i < occurrence.length; i += 1) {
                if (occurrence[i]!.kind === 'item') { hasItem = true; break; }
            }
            if (hasItem) {
                let itemValue: JsonValue | undefined;
                let localInputs = params.inputs;
                const workflowPath: string[] = [];
                occurrence = occurrence.map(coordinate => {
                    if (coordinate.kind === 'workflow') {
                        workflowPath.push(coordinate.blockId);
                        // A called workflow owns its inputs. Never resolve a child against its parent's names.
                        localInputs = undefined;
                        itemValue = undefined;
                        acceptedItemLabel = undefined;
                        return coordinate;
                    }
                    if (coordinate.kind !== 'item') return coordinate;
                    const loop = loopsById.get(resolveWorkflowFlowScopedNodeId(coordinate.blockId, workflowPath));
                    itemValue = readWorkflowLoopOccurrenceItem({ loop, index: coordinate.index, inputs: localInputs, outerItem: itemValue });
                    const participant = normalizeAuthoredExecutableParticipantSelectionV1(itemValue);
                    const name = participant?.kind === 'session'
                        ? params.serverId && areServerProfileIdentifiersEquivalent(participant.session.serverId, params.serverId)
                            ? params.sessionDisplayLabelsById?.get(participant.session.sessionId) : undefined
                        : projectWorkflowLoopItemDisplayLabelV1(participant?.kind === 'model' ? participant.launch.title : itemValue);
                    acceptedItemLabel = name;
                    return name === undefined || coordinate.displayLabel !== undefined ? coordinate : { ...coordinate, displayLabel: name };
                });
            }
        }
        const nodeId = resolved.blockId === null ? null : scopedBlockId(resolved.blockId, resolved.scope);
        if (!resolved.isFrame && nodeId !== null && itemParticipantNodes.has(nodeId) && occurrence.length > 0) {
            const progress = currentProgressById.get(invocationId);
            const execution = progress?.execution;
            const label = progress?.invocationPath.blockId === resolved.blockId
                && areInvocationScopesEqual(progress.invocationPath.scope, resolved.scope)
                && (execution?.kind === 'session' || execution?.kind === 'session_ready')
                ? params.sessionDisplayLabelsById?.get(execution.sessionId) : undefined;
            // The innermost item owns the participant. Keep a recorded human
            // name while its Session inventory is unavailable; older writers
            // accidentally recorded only the participant's wire kind.
            let itemPosition = occurrence.length - 1;
            while (itemPosition >= 0 && occurrence[itemPosition]?.kind !== 'item') itemPosition -= 1;
            if (itemPosition >= 0) {
                occurrence = occurrence.map((coordinate, position) => {
                    if (position !== itemPosition || coordinate.kind !== 'item') return coordinate;
                    const recorded = coordinate.displayLabel;
                    const displayLabel = acceptedItemLabel ?? label ?? (recorded === 'session' || recorded === 'model' || recorded === 'bot' ? undefined : recorded);
                    return { kind: 'item', blockId: coordinate.blockId, index: coordinate.index,
                        ...(displayLabel === undefined ? {} : { displayLabel }) };
                });
            }
        }
        if (params.resolveAgentLabel && occurrence.length > 0) {
            const resolveAgentLabel = params.resolveAgentLabel;
            let mutated: WorkflowOccurrenceCoordinate[] | null = null;
            for (let i = 0; i < occurrence.length; i += 1) {
                const coordinate = occurrence[i]!;
                if (coordinate.kind !== 'item' || coordinate.displayLabel === undefined) continue;
                if (!isBackendTargetKeyV2(coordinate.displayLabel)) continue;
                const displayLabel = resolveAgentLabel(coordinate.displayLabel) ?? formatAgentLikeIdForDisplay(coordinate.displayLabel);
                mutated ??= [...occurrence];
                mutated[i] = { ...coordinate, displayLabel };
            }
            if (mutated) occurrence = mutated;
        }
        entries.set(invocationId, {
            invocationId,
            nodeId: block === undefined ? null : resolveWorkflowFlowNodeIdForInvocation(resolved),
            blockId: resolved.blockId,
            invocationPath: resolved.blockId === null ? null : { blockId: resolved.blockId, scope: resolved.scope },
            occurrence,
            isFrame: resolved.isFrame,
            coverageKind: classifyWorkflowInvocationCoverage(blockKind, resolved.isFrame || resolved.blockId === '$root'),
        });
    };

    // An opened row states its own path; nothing below may contradict it.
    const progressById = params.progressByInvocationId;
    if (progressById !== undefined) {
        for (const invocation of params.invocations) {
            const progress = progressById.get(invocation.id);
            if (progress === undefined) continue;
            // A row is a structural frame only when the frame it records is its
            // own block's. A leaf step may also carry the enclosing item frame,
            // which describes where it ran — not that it is a container.
            record(invocation.id, {
                blockId: progress.invocationPath.blockId,
                blockKind: progress.blockKind,
                scope: progress.invocationPath.scope,
                isFrame: progress.blockKind === 'root'
                    || ((progress.blockKind === 'parallel' || progress.blockKind === 'loop')
                        && progress.frame !== undefined
                        && progress.frame.ownerBlockId === progress.invocationPath.blockId),
            }, progress.frame);
        }
    }

    const childrenByParent = new Map<string, WorkflowRunInvocationIndexV1[]>();
    const rootInvocations = new Map<string, WorkflowRunInvocationIndexV1>();
    for (const invocation of params.invocations) {
        if (invocation.parentRecordId === null) {
            // A Resume gives the Run a new root and leaves the earlier one with its
            // members, so every attempt keeps its place. Other rows without a parent
            // (the admission review, a Run revision) hold another slot.
            if (invocation.memberOrdinal === '0') rootInvocations.set(invocation.id, invocation);
            continue;
        }
        const siblings = childrenByParent.get(invocation.parentRecordId);
        if (siblings === undefined) childrenByParent.set(invocation.parentRecordId, [invocation]);
        else siblings.push(invocation);
    }
    if (rootInvocations.size === 0) return entries;

    const rootChildren: MemberContext = { kind: 'list', blocks: workflowDefinitionInvocationBlocksV1(definition), scope: [] };
    const queue: Array<Readonly<{ invocationId: string; children: MemberContext | null }>> = [];
    for (const id of rootInvocations.keys()) {
        if (!entries.has(id)) record(id, { blockId: '$root', scope: [], isFrame: true });
        queue.push({ invocationId: id, children: rootChildren });
    }

    // Breadth-first over loaded ancestry only: a row whose parent page is not
    // loaded stays absent rather than being attached to a plausible neighbour.
    for (let head = 0; head < queue.length; head += 1) {
        const current = queue[head]!;
        const children = childrenByParent.get(current.invocationId);
        if (children === undefined || current.children === null) continue;
        for (const child of children) {
            const progress = progressById?.get(child.id);
            if (progress !== undefined) {
                queue.push({ invocationId: child.id, children: childContextFromProgress(progress, definition, blocksById, frozenChildren) });
                continue;
            }
            const ordinal = toIndex(child.memberOrdinal);
            const resolved = ordinal === null ? null : resolveMember(current.children, ordinal, frozenChildren);
            if (resolved === null) {
                // An ordinal the frozen definition cannot explain is recorded as
                // unresolved so the row still appears, without a fabricated node.
                if (!entries.has(child.id)) record(child.id, { blockId: null, scope: [], isFrame: false });
                continue;
            }
            record(child.id, resolved);
            if (child.lifecycle !== 'skipped' && resolved.children?.kind === 'conditionalBlocks'
                && resolved.children.block.then.length > 0 && resolved.children.block.otherwise.length > 0) {
                params.onUnopenedBranch?.(child);
            }
            queue.push({ invocationId: child.id, children: resolved.children });
        }
    }

    return entries;
    };
    return Object.assign(project, {
        itemFrameLabel: qualifiedItemFrameLabel,
        ancestorStructureInput(invocation: StructureInvocation | undefined, field: AncestorStructureField): string | boolean | undefined {
            const progress = invocation?.opened?.progress;
            if (!progress || invocation?.parentRecordId === null) return undefined;
            switch (field) {
                case 'blockId': return progress.invocationPath.blockId;
                case 'scopeKey': return JSON.stringify(progress.invocationPath.scope);
                case 'ownsFrame': return ownsProgressFrame(progress);
                case 'selectedBranch': return selectedProgressBranch(progress,
                    blocksById.get(scopedBlockId(progress.invocationPath.blockId, progress.invocationPath.scope))?.kind);
            }
        },
        ancestorLabelScopes(opened: WorkflowInvocationOpenedEvidence | undefined): readonly string[] | null {
            if (opened === undefined) return null;
            const { invocationPath, frame } = opened.progress;
            return describeOccurrence(invocationPath.scope, loopsById, frame).flatMap((coordinate, position) =>
                coordinate.kind === 'item' ? [JSON.stringify(invocationPath.scope.slice(0, position + 1))] : []);
        },
    });
}

export function projectWorkflowInvocationStructure(params: WorkflowInvocationStructureInputs): ReadonlyMap<string, WorkflowInvocationStructureEntry> {
    return createWorkflowInvocationStructureProjector(params)(params);
}

/**
 * Orders two occurrences of one block as their items and rounds are numbered (item 1 before item 3),
 * whatever order they were dispatched or indexed in. Occurrences outside a repetition compare equal,
 * so a stable sort keeps their recorded order.
 */
export function compareWorkflowOccurrences(
    left: readonly WorkflowOccurrenceCoordinate[],
    right: readonly WorkflowOccurrenceCoordinate[],
): number {
    if (left.length === 0 && right.length === 0) return 0;
    let leftIndex = 0;
    let rightIndex = 0;
    for (;;) {
        while (leftIndex < left.length && left[leftIndex]!.kind !== 'item' && left[leftIndex]!.kind !== 'iteration') {
            leftIndex += 1;
        }
        while (rightIndex < right.length && right[rightIndex]!.kind !== 'item' && right[rightIndex]!.kind !== 'iteration') {
            rightIndex += 1;
        }
        const leftHas = leftIndex < left.length;
        const rightHas = rightIndex < right.length;
        if (!leftHas && !rightHas) return 0;
        if (!leftHas) return -1;
        if (!rightHas) return 1;
        const leftCoord = left[leftIndex] as Extract<WorkflowOccurrenceCoordinate, { kind: 'item' | 'iteration' }>;
        const rightCoord = right[rightIndex] as Extract<WorkflowOccurrenceCoordinate, { kind: 'item' | 'iteration' }>;
        const difference = leftCoord.index - rightCoord.index;
        if (difference !== 0) return difference;
        leftIndex += 1;
        rightIndex += 1;
    }
}

/** Whether two rows are attempts of the same step, in the same item and round. */
export function isSameWorkflowOccurrence(
    left: WorkflowInvocationStructureEntry | undefined,
    right: WorkflowInvocationStructureEntry | undefined,
): boolean {
    return left !== undefined && right !== undefined && left.nodeId !== null && left.nodeId === right.nodeId
        && left.isFrame === right.isFrame && compareWorkflowOccurrences(left.occurrence, right.occurrence) === 0;
}

/** Which loop items an occurrence sits in, outermost first; loops are keyed by their Flow node. */
const EMPTY_REPETITIONS: readonly WorkflowFlowRunStateRepetition[] = Object.freeze([]);

function projectWorkflowFlowRepetitions(
    occurrence: readonly WorkflowOccurrenceCoordinate[],
): readonly WorkflowFlowRunStateRepetition[] {
    if (occurrence.length === 0) return EMPTY_REPETITIONS;
    let repetitions: WorkflowFlowRunStateRepetition[] | null = null;
    let workflowPath: string[] | null = null;
    for (let i = 0; i < occurrence.length; i += 1) {
        const coordinate = occurrence[i]!;
        if (coordinate.kind === 'workflow') {
            workflowPath ??= [];
            workflowPath.push(coordinate.blockId);
            continue;
        }
        if (coordinate.kind !== 'item' && coordinate.kind !== 'iteration') continue;
        const number = String(coordinate.index + 1);
        const label = coordinate.kind === 'item'
            ? (coordinate.displayLabel ?? t('workflows.run.occurrenceItem', { number }))
            : t('workflows.run.occurrenceRound', { number });
        repetitions ??= [];
        repetitions.push({
            loopNodeId: workflowPath ? resolveWorkflowFlowScopedNodeId(coordinate.blockId, workflowPath) : coordinate.blockId,
            index: coordinate.index,
            label,
        });
    }
    return repetitions ?? EMPTY_REPETITIONS;
}

/**
 * The run state Flow draws on each authored node: exactly the lifecycles the
 * invocation owner supplied, placed by this structure owner. It never derives a
 * lifecycle from structure or timing, and structural frames are scopes, not
 * executions of their block, so they are left out. Run detail and a Work row's
 * compact map both read it, so the two cannot place a row differently.
 */
export function projectWorkflowFlowRunStates(params: Readonly<{
    invocations: readonly WorkflowRunInvocationIndexV1[];
    structure: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    /** By invocation: what the outcome's owner recorded instead of the bare lifecycle. */
    recordedStatuses?: ReadonlyMap<string, WorkflowRecordedStatus>;
    progressByInvocationId?: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    projection?: WorkflowFlowProjection;
    /** Names a row's occurrence ("Item 3"); omitted where only the state is drawn. */
    formatOccurrence?: (occurrence: readonly WorkflowOccurrenceCoordinate[]) => string | undefined;
}>): ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]> {
    const states: WorkflowFlowNodeRunState[] = [];
    // A For-each's items read in their own order (DESIGN-15 R2/R6), not the order they were dispatched in.
    // Pre-resolve structure entries once so sorting performs O(N) Map lookups instead of O(N log N).
    const ordered: Array<{ invocation: WorkflowRunInvocationIndexV1; entry: WorkflowInvocationStructureEntry; nodeId: string }> = [];
    for (let i = 0; i < params.invocations.length; i += 1) {
        const invocation = params.invocations[i]!;
        const entry = params.structure.get(invocation.id);
        if (entry === undefined || entry.nodeId === null || entry.isFrame) continue;
        ordered.push({ invocation, entry, nodeId: entry.nodeId });
    }
    if (ordered.length > 1) {
        ordered.sort((left, right) => compareWorkflowOccurrences(left.entry.occurrence, right.entry.occurrence));
    }
    for (let i = 0; i < ordered.length; i += 1) {
        const { invocation, entry, nodeId } = ordered[i]!;
        const occurrenceLabel = params.formatOccurrence?.(entry.occurrence);
        const repetitions = projectWorkflowFlowRepetitions(entry.occurrence);
        const opened = params.progressByInvocationId?.get(invocation.id);
        const progress = opened?.attempt === invocation.attempt ? opened : undefined;
        const selectedBranch = progress?.blockKind === 'if' ? selectedProgressBranch(progress, progress.blockKind) : undefined;
        const repetition = params.projection?.nodesById.get(nodeId)?.repetition;
        const maxConcurrent = repetition?.kind === 'items'
            ? repetition.itemExecution === 'sequential' ? 1 : repetition.maxConcurrent : undefined;
        states.push({
            nodeId,
            invocationId: invocation.id,
            lifecycle: invocation.lifecycle,
            ...(params.recordedStatuses?.has(invocation.id) !== true ? {} : { statusPresentation: params.recordedStatuses.get(invocation.id) }),
            attempt: invocation.attempt,
            ...(occurrenceLabel === undefined ? {} : { occurrenceLabel }),
            ...(repetitions.length === 0 ? {} : { repetitions }),
            ...(selectedBranch === undefined ? {} : { selectedBranch }),
            ...(progress?.timing ? { timing: progress.timing } : {}),
            ...(progress?.loopProgress && repetition?.kind === 'items'
                ? { loopProgress: { ...progress.loopProgress, ...(maxConcurrent === undefined ? {} : { maxConcurrent }) } } : {}),
        });
    }
    return indexWorkflowFlowRunStates(states);
}
