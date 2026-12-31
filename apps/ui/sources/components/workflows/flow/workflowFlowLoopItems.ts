import type { WorkflowInvocationLifecycleV1, WorkflowInvocationPathV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { describeWorkflowInvocationLifecycle, indexCurrentWorkflowInvocationSlots, type WorkflowInvocationLifecycleContext } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { projectWorkflowItemInvocationEvidence, walkWorkflowInvocationAncestry, type WorkflowInvocationOpenedEvidence, type WorkflowItemWorkerRef } from '@/components/workflows/run/workflowInvocationStructure';

import type { WorkflowFlowNode, WorkflowFlowNodeRunState, WorkflowFlowProjection } from './workflowFlowProjection';

/** An occurrence's status through the shared Work status owner (INT I3): the map's ring and the item filter. */
export function resolveWorkflowFlowOccurrenceStatus(
    state: Pick<WorkflowFlowNodeRunState, 'lifecycle' | 'statusPresentation'>,
    blockKind: WorkflowFlowNode['kind'],
    context: WorkflowInvocationLifecycleContext | undefined,
) {
    return resolveWorkStatusTone({
        kind: 'workflow_step',
        facts: { ...context, lifecycle: state.lifecycle,
            // A Wait only its date ends says so itself, quietly: it asks nobody.
            ...(state.lifecycle === 'waiting_for_review' && state.statusPresentation?.variant === 'neutral' ? { inAttentionWindow: false } : {}),
            word: describeWorkflowInvocationLifecycle(state.lifecycle, { ...context, blockKind }).label },
    });
}

/** What a loop item is doing for the person: the one rollup behind the selector and its filter. */
export type WorkflowFlowLoopItemStatus = 'needsYou' | 'failed' | 'running' | null;
export type WorkflowFlowLoopItemFilter = 'all' | Exclude<WorkflowFlowLoopItemStatus, null>;

export function classifyWorkflowFlowOccurrence(
    state: Pick<WorkflowFlowNodeRunState, 'lifecycle' | 'statusPresentation'>,
    blockKind: WorkflowFlowNode['kind'],
    context: WorkflowInvocationLifecycleContext | undefined,
): WorkflowFlowLoopItemStatus {
    const { tone, bucket } = resolveWorkflowFlowOccurrenceStatus(state, blockKind, context);
    if (tone === 'attention') return 'needsYou';
    if (tone === 'danger') return 'failed';
    return bucket === 'working' ? 'running' : null;
}

export type WorkflowFlowLoopItem = Readonly<{
    index: number;
    label: string;
    status: WorkflowFlowLoopItemStatus;
    /** The item's most pressing state, drawn on its row in the selector. */
    lifecycle: WorkflowInvocationLifecycleV1;
    blockKind: WorkflowFlowNode['kind'];
}>;

export type WorkflowFlowLoopView = Readonly<{
    items: readonly WorkflowFlowLoopItem[];
    /** What the filter narrowed the choices to; every item when the filter has nothing left. */
    visibleItems: readonly WorkflowFlowLoopItem[];
    selectedIndex: number;
    filter: WorkflowFlowLoopItemFilter;
    counts: Readonly<Record<Exclude<WorkflowFlowLoopItemFilter, 'all'>, number>>;
}>;

const STATUS_RANK: Readonly<Record<NonNullable<WorkflowFlowLoopItemStatus>, number>> = { needsYou: 0, failed: 1, running: 2 };
const SETTLED_RANK = 3;
const rankOf = (status: WorkflowFlowLoopItemStatus) => status === null ? SETTLED_RANK : STATUS_RANK[status];

export type WorkflowRunItem = Readonly<{
    index: number;
    path: WorkflowInvocationPathV1;
    label: string | null;
    lifecycle: WorkflowInvocationLifecycleV1;
    stepLifecycle: WorkflowInvocationLifecycleV1 | null;
    /** Existing activity/Map selection address, using the current step attempt when available. */
    invocationId: string;
    stepNodeId: string | null;
    workerRefs: readonly WorkflowItemWorkerRef[];
}>;

export type WorkflowRunItemGroup = Readonly<{
    runId: string;
    path: WorkflowInvocationPathV1;
    total: number;
    unknownCount: number;
    unreadIndexes: ReadonlySet<number>;
    completedCount: number;
    items: readonly WorkflowRunItem[];
}>;

/** Projects the loaded invocation pages for an open Items view. Reading more remains the caller's existing page action. */
export function projectWorkflowRunItems(params: Readonly<{
    invocations: readonly WorkflowRunInvocationIndexV1[];
    invocationEvidenceById: ReadonlyMap<string, WorkflowInvocationOpenedEvidence>;
    canInspectExecution: boolean;
    invocationStatusContext?: WorkflowInvocationLifecycleContext;
}>): readonly WorkflowRunItemGroup[] {
    type Step = Readonly<{
        invocation: WorkflowRunInvocationIndexV1;
        nodeId: string;
        workerRef: WorkflowItemWorkerRef | undefined;
        status: WorkflowFlowLoopItemStatus;
    }>;
    type Item = {
        frame: WorkflowRunInvocationIndexV1;
        index: number;
        path: WorkflowInvocationPathV1;
        label: string | null;
        step?: Step;
        workers: Map<string, WorkflowItemWorkerRef>;
    };
    type Group = { runId: string; path: WorkflowInvocationPathV1; total: number; items: Item[]; unreadIndexes: Set<number> };

    const currentById = new Map<string, WorkflowRunInvocationIndexV1>();
    const groups = new Map<string, Group>();
    const frames: Item[] = [];
    const unopened: WorkflowRunInvocationIndexV1[] = [];
    const steps: Step[] = [];
    for (const invocation of indexCurrentWorkflowInvocationSlots(params.invocations).values()) {
        if (invocation.lifecycle === 'superseded') continue;
        currentById.set(invocation.id, invocation);
        const evidence = projectWorkflowItemInvocationEvidence(invocation, params.invocationEvidenceById.get(invocation.id), params.canInspectExecution);
        if (!evidence) {
            unopened.push(invocation);
            continue;
        }
        const { itemCount, itemFrame, invocationPath } = evidence;
        if (itemCount !== undefined) {
            groups.set(invocation.id, { runId: invocation.runId, path: invocationPath, total: itemCount, items: [], unreadIndexes: new Set() });
        } else if (itemFrame) {
            frames.push({ frame: invocation, index: itemFrame.index, label: itemFrame.label, path: invocationPath, workers: new Map() });
        } else if (!evidence.isFrame) {
            steps.push({ invocation, nodeId: evidence.nodeId, workerRef: evidence.workerRef,
                status: classifyWorkflowFlowOccurrence(invocation, evidence.blockKind, params.invocationStatusContext) });
        }
    }
    if (groups.size === 0) return [];

    // An item loop's direct child slots are its item frames, even when their progress cannot be opened.
    for (const invocation of unopened) {
        const group = invocation.parentRecordId === null ? undefined : groups.get(invocation.parentRecordId);
        const index = Number(invocation.memberOrdinal);
        if (group && index < group.total) group.unreadIndexes.add(index);
    }
    const itemsById = new Map<string, Item>();
    for (const item of frames) {
        if (item.frame.parentRecordId === null) continue;
        const group = groups.get(item.frame.parentRecordId);
        if (!group) continue;
        group.items.push(item);
        itemsById.set(item.frame.id, item);
    }
    for (const step of steps) {
        for (const ancestor of walkWorkflowInvocationAncestry(step.invocation.id, currentById)) {
            const item = itemsById.get(ancestor.id);
            if (!item) continue;
            const previous = item.step;
            const rank = (entry: Step) => item.frame.lifecycle === 'failed' && entry.invocation.lifecycle === 'failed' ? -1 : rankOf(entry.status);
            if (!previous || rank(step) < rank(previous) || (rank(step) === rank(previous)
                && BigInt(step.invocation.sequence) > BigInt(previous.invocation.sequence))) item.step = step;
            if (step.workerRef) item.workers.set(workerRefKey(step.workerRef), step.workerRef);
        }
    }
    return Array.from(groups.values(), group => ({
        runId: group.runId, path: group.path, total: group.total, unknownCount: group.total - group.items.length, unreadIndexes: group.unreadIndexes,
        completedCount: group.items.filter(item => item.frame.lifecycle === 'completed').length,
        items: group.items.sort((left, right) => left.index - right.index).map(({ frame, index, label, path, step, workers }) => {
            const currentWorker = step?.workerRef;
            if (currentWorker) workers.delete(workerRefKey(currentWorker));
            return { index, label, path, lifecycle: frame.lifecycle, invocationId: step?.invocation.id ?? frame.id,
                stepLifecycle: step?.invocation.lifecycle ?? null, stepNodeId: step?.nodeId ?? null,
                workerRefs: currentWorker ? [currentWorker, ...workers.values()] : Array.from(workers.values()) };
        }),
    }));
}

function workerRefKey(ref: WorkflowItemWorkerRef): string {
    return ref.kind === 'session' ? `session:${ref.sessionId}` : `run:${ref.runId}`;
}

/**
 * A repeated body's item selection: which of the loop's items the Map draws. It decides from the run
 * states the Run already holds, so a loop's items cost one pass over loaded occurrences and no body read.
 * Outer loops resolve first, so a nested loop lists only what ran under the outer item on show.
 */
export function resolveWorkflowFlowLoopScope(params: Readonly<{
    projection: WorkflowFlowProjection;
    runStates: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>;
    /** The view's chosen item per loop node; the first most-pressing item otherwise. */
    picks: ReadonlyMap<string, number>;
    filters: ReadonlyMap<string, WorkflowFlowLoopItemFilter>;
    /** A newly opened occurrence must be visible even when the previous item filter excludes it. */
    following?: WorkflowFlowNodeRunState['repetitions'];
    classify: (state: WorkflowFlowNodeRunState, node: WorkflowFlowNode) => WorkflowFlowLoopItemStatus;
}>): Readonly<{
    runStates: ReadonlyMap<string, readonly WorkflowFlowNodeRunState[]>;
    loops: ReadonlyMap<string, WorkflowFlowLoopView>;
}> {
    type LoopMember = Readonly<{
        state: WorkflowFlowNodeRunState;
        own: NonNullable<WorkflowFlowNodeRunState['repetitions']>[number];
    }>;
    const statesByLoop = new Map<string, LoopMember[]>();
    for (const states of params.runStates.values()) {
        for (let s = 0; s < states.length; s += 1) {
            const state = states[s]!;
            const repetitions = state.repetitions;
            if (!repetitions || repetitions.length === 0) continue;
            for (let r = 0; r < repetitions.length; r += 1) {
                const repetition = repetitions[r]!;
                const members = statesByLoop.get(repetition.loopNodeId);
                if (members === undefined) statesByLoop.set(repetition.loopNodeId, [{ state, own: repetition }]);
                else members.push({ state, own: repetition });
            }
        }
    }
    const selected = new Map<string, number>();
    const loops = new Map<string, WorkflowFlowLoopView>();
    for (const node of params.projection.nodes) {
        if (node.kind !== 'loop') continue;
        const members = statesByLoop.get(node.nodeId);
        if (members === undefined) continue;
        const scopedMembers = selected.size === 0
            ? members
            : members.filter(member => isInSelectedOuterItems(member.state, node.nodeId, selected));
        const view = resolveLoopView({
            members: scopedMembers,
            projection: params.projection,
            pick: params.picks.get(node.nodeId),
            filter: params.filters.get(node.nodeId) ?? 'all',
            followsOccurrence: params.following?.some(repetition => repetition.loopNodeId === node.nodeId) === true,
            classify: params.classify,
        });
        if (view === null) continue;
        loops.set(node.nodeId, view);
        selected.set(node.nodeId, view.selectedIndex);
    }
    if (loops.size === 0) return { runStates: params.runStates, loops };
    const runStates = new Map<string, readonly WorkflowFlowNodeRunState[]>();
    for (const [nodeId, states] of params.runStates) {
        runStates.set(nodeId, states.filter(state => isInSelectedItems(state, selected)));
    }
    return { runStates, loops };
}

/** Keep what the Map settled on, so a Run's progress doesn't change the item under the reader. */
export function retainWorkflowFlowLoopPicks(
    picks: ReadonlyMap<string, number>,
    loops: ReadonlyMap<string, WorkflowFlowLoopView>,
): ReadonlyMap<string, number> {
    let next: Map<string, number> | undefined;
    for (const [loopNodeId, view] of loops) {
        if ((next ?? picks).get(loopNodeId) === view.selectedIndex) continue;
        next ??= new Map(picks);
        next.set(loopNodeId, view.selectedIndex);
    }
    return next ?? picks;
}

function isInSelectedOuterItems(state: WorkflowFlowNodeRunState, loopNodeId: string, selected: ReadonlyMap<string, number>): boolean {
    const repetitions = state.repetitions;
    if (!repetitions) return true;
    for (let i = 0; i < repetitions.length; i += 1) {
        const repetition = repetitions[i]!;
        if (repetition.loopNodeId === loopNodeId) continue;
        const chosen = selected.get(repetition.loopNodeId);
        if (chosen !== undefined && chosen !== repetition.index) return false;
    }
    return true;
}

function isInSelectedItems(state: WorkflowFlowNodeRunState, selected: ReadonlyMap<string, number>): boolean {
    const repetitions = state.repetitions;
    if (!repetitions) return true;
    for (let i = 0; i < repetitions.length; i += 1) {
        const repetition = repetitions[i]!;
        const chosen = selected.get(repetition.loopNodeId);
        if (chosen !== undefined && chosen !== repetition.index) return false;
    }
    return true;
}

function resolveLoopView(params: Readonly<{
    members: readonly Readonly<{ state: WorkflowFlowNodeRunState; own: NonNullable<WorkflowFlowNodeRunState['repetitions']>[number] }>[];
    projection: WorkflowFlowProjection;
    pick: number | undefined;
    filter: WorkflowFlowLoopItemFilter;
    followsOccurrence: boolean;
    classify: (state: WorkflowFlowNodeRunState, node: WorkflowFlowNode) => WorkflowFlowLoopItemStatus;
}>): WorkflowFlowLoopView | null {
    // A retried step keeps its earlier attempts; only the latest says how the item is doing.
    type LatestEntry = Readonly<{ state: WorkflowFlowNodeRunState; label: string }>;
    const latestByItem = new Map<number, Map<string, LatestEntry>>();
    for (let m = 0; m < params.members.length; m += 1) {
        const { state, own } = params.members[m]!;
        let latest = latestByItem.get(own.index);
        if (latest === undefined) latestByItem.set(own.index, latest = new Map());
        const repetitions = state.repetitions;
        let key: string;
        if (!repetitions || repetitions.length === 0) {
            key = `${state.nodeId}\u0000`;
        } else if (repetitions.length === 1) {
            key = `${state.nodeId}\u0000${repetitions[0]!.index}`;
        } else {
            key = `${state.nodeId}\u0000${repetitions[0]!.index}`;
            for (let r = 1; r < repetitions.length; r += 1) key += `,${repetitions[r]!.index}`;
        }
        const before = latest.get(key);
        if (before === undefined || Number(before.state.attempt ?? '0') < Number(state.attempt ?? '0')) {
            latest.set(key, { state, label: own.label });
        }
    }
    if (latestByItem.size === 0) return null;
    const items: WorkflowFlowLoopItem[] = [];
    for (const [index, latest] of latestByItem) {
        let representative: LatestEntry | undefined;
        let status: WorkflowFlowLoopItemStatus = null;
        for (const entry of latest.values()) {
            const stateStatus = params.classify(entry.state, params.projection.nodesById.get(entry.state.nodeId)!);
            if (representative === undefined || rankOf(stateStatus) < rankOf(status)) {
                representative = entry;
                status = stateStatus;
            }
        }
        items.push({ index, label: representative!.label, status, lifecycle: representative!.state.lifecycle,
            blockKind: params.projection.nodesById.get(representative!.state.nodeId)!.kind });
    }
    items.sort((left, right) => left.index - right.index);
    const counts = { needsYou: 0, failed: 0, running: 0 };
    for (const item of items) if (item.status !== null) counts[item.status] += 1;
    const followedItem = params.followsOccurrence ? items.find(item => item.index === params.pick) : undefined;
    const filter = params.filter !== 'all' && (counts[params.filter] === 0
        || (followedItem !== undefined && followedItem.status !== params.filter)) ? 'all' : params.filter;
    const visibleItems = filter === 'all' ? items : items.filter(item => item.status === filter);
    const pickVisible = visibleItems.some(item => item.index === params.pick);
    const selectedIndex = pickVisible ? params.pick! : visibleItems.reduce((best, item) =>
        rankOf(item.status) < rankOf(best.status) ? item : best).index;
    return { items, visibleItems, selectedIndex, filter, counts };
}
