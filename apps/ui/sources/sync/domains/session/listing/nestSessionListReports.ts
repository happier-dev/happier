import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { readWorkflowStepSessionTitleOrdinalV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { buildSessionListIndexNodeId, isSessionListShortcutOccurrence, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import type { SessionListRenderableSession } from './sessionListRenderable';
import { areSessionListRowParentContextsEqual, type SessionListRowParentContextFacts } from './sessionListRowContext';

type WorkItem = Exclude<SessionListIndexItem, { type: 'header' }>;
type SessionItem = Extract<WorkItem, { type: 'session' }>;

export type OlderSessionRows = ReadonlyMap<string, Readonly<{ rows: readonly SessionItem[] }>>;
export const OLDER_SESSION_AGE_MS = 24 * 60 * 60 * 1_000;
export const EMPTY_OLDER_SESSION_ROWS: OlderSessionRows = new Map();

export function areOlderSessionRowsEqual(
    previous: OlderSessionRows | null,
    next: OlderSessionRows | null,
): boolean {
    if (previous === next) return true;
    if (!previous || !next || previous.size !== next.size) return false;
    for (const [key, nextGroup] of next) {
        const prevGroup = previous.get(key);
        if (!prevGroup || prevGroup.rows.length !== nextGroup.rows.length) return false;
        for (let i = 0; i < nextGroup.rows.length; i += 1) {
            if (prevGroup.rows[i] !== nextGroup.rows[i]) return false;
        }
    }
    return true;
}

export type OlderSessionIntrinsicFact =
    | Readonly<{ kind: 'excluded' }>
    | Readonly<{ kind: 'too_recent'; settledAt: number }>
    | Readonly<{ kind: 'eligible'; settledAt: number }>;

export type OlderSessionIntrinsicScreening = Readonly<{
    /**
     * Pre-screened session items (with preserving headers only where needed) belonging to groups
     * with >=2 intrinsically eligible older rows at screening time.
     */
    eligibleItems: readonly SessionListIndexItem[];
    /** Intrinsic settledAt by node id for every eligible item. */
    settledAtByNodeId: ReadonlyMap<string, number>;
    /** Earliest timestamp when any currently-<24h inactive settled row could age into eligibility. */
    earliestFutureEligibilityMs: number;
}>;

const EMPTY_SETTLED_AT_BY_NODE_ID: ReadonlyMap<string, number> = new Map();
export const EMPTY_OLDER_SESSION_INTRINSIC_SCREENING: OlderSessionIntrinsicScreening = Object.freeze({
    eligibleItems: Object.freeze([]),
    settledAtByNodeId: EMPTY_SETTLED_AT_BY_NODE_ID,
    earliestFutureEligibilityMs: Number.POSITIVE_INFINITY,
});

/**
 * Intrinsic older-row screening independent of active selection and MRU focus order.
 * Allows session switches to skip re-evaluating status facts across every listed row.
 */
export function buildOlderSessionIntrinsicScreening(input: Readonly<{
    items: readonly SessionListIndexItem[];
    nowMs: number;
    readIntrinsicFacts: (item: SessionItem, nowMs: number) => OlderSessionIntrinsicFact;
}>): OlderSessionIntrinsicScreening {
    let earliestFutureEligibilityMs = Number.POSITIVE_INFINITY;
    const grouped = new Map<string, { header?: Extract<SessionListIndexItem, { type: 'header' }>; rows: Array<{ item: SessionItem; nodeId: string; settledAt: number }> }>();
    let currentHeader: Extract<SessionListIndexItem, { type: 'header' }> | undefined;
    let headerKey: string | undefined;

    for (const item of input.items) {
        if (item.type === 'header') {
            currentHeader = item;
            headerKey = item.groupKey ?? buildSessionListIndexNodeId(item);
            continue;
        }
        if (item.type !== 'session' || isSessionListShortcutOccurrence(item)) continue;
        const key = item.groupKey ?? headerKey;
        if (key === undefined || item.reportsParent) continue;
        const fact = input.readIntrinsicFacts(item, input.nowMs);
        if (fact.kind === 'too_recent') {
            const eligibleAt = fact.settledAt + OLDER_SESSION_AGE_MS;
            if (eligibleAt < earliestFutureEligibilityMs) earliestFutureEligibilityMs = eligibleAt;
            continue;
        }
        if (fact.kind !== 'eligible') continue;
        let bucket = grouped.get(key);
        if (!bucket) {
            bucket = { header: item.groupKey === undefined ? currentHeader : undefined, rows: [] };
            grouped.set(key, bucket);
        }
        bucket.rows.push({ item, nodeId: buildSessionListIndexNodeId(item), settledAt: fact.settledAt });
    }

    const eligibleItems: SessionListIndexItem[] = [];
    const settledAtByNodeId = new Map<string, number>();
    for (const bucket of grouped.values()) {
        if (bucket.rows.length < 2) continue;
        if (bucket.header) eligibleItems.push(bucket.header);
        for (const entry of bucket.rows) {
            eligibleItems.push(entry.item);
            settledAtByNodeId.set(entry.nodeId, entry.settledAt);
        }
    }

    if (eligibleItems.length === 0 && earliestFutureEligibilityMs === Number.POSITIVE_INFINITY) {
        return EMPTY_OLDER_SESSION_INTRINSIC_SCREENING;
    }
    return { eligibleItems, settledAtByNodeId, earliestFutureEligibilityMs };
}

/**
 * Projects the rows a group can place behind its older-work disclosure. While
 * hovered, hold the previous membership but immediately release any row that
 * has become protected, so a selection or a new request cannot stay hidden.
 */
export function projectOlderSessionRows(input: Readonly<{
    items: readonly SessionListIndexItem[];
    nowMs: number;
    readFacts: (item: SessionItem, nowMs: number) => Readonly<{
        settledAt: number | null;
        lastFocusedAt: number | null;
        active: boolean;
        needsYou: boolean;
        selected: boolean;
    }>;
    frozen?: OlderSessionRows;
}>): OlderSessionRows {
    const groups = new Map<string, { rows: SessionItem[] }>();
    const held = input.frozen && new Map([...input.frozen].map(([key, group]) =>
        [key, new Set(group.rows.map(buildSessionListIndexNodeId))]));
    let headerKey: string | undefined;
    for (const item of input.items) {
        if (item.type === 'header') {
            headerKey = item.groupKey ?? buildSessionListIndexNodeId(item);
            continue;
        }
        if (item.type !== 'session' || isSessionListShortcutOccurrence(item)) continue;
        const key = item.groupKey ?? headerKey;
        if (key === undefined || item.reportsParent) continue;
        if (held && !held.get(key)?.has(buildSessionListIndexNodeId(item))) continue;
        const { settledAt, lastFocusedAt, active, needsYou, selected } = input.readFacts(item, input.nowMs);
        if (active || needsYou || selected || settledAt === null || !Number.isFinite(settledAt)) continue;
        if (Math.max(settledAt, lastFocusedAt ?? settledAt) + OLDER_SESSION_AGE_MS > input.nowMs) continue;
        const group = groups.get(key);
        if (group) group.rows.push(item);
        else groups.set(key, { rows: [item] });
    }
    for (const [key, group] of groups) {
        if (group.rows.length < 2) groups.delete(key);
    }
    return groups.size === 0 ? EMPTY_OLDER_SESSION_ROWS : groups;
}

/** A Session that another Session or its Run started, rather than a person, a trigger or a Workflow. */
export function isAgentStartedSession(row: Pick<SessionListRenderableSession, 'origin'> | null | undefined): boolean {
    return row?.origin?.kind === 'session' || row?.origin?.kind === 'execution_run';
}

/** Only an admitted Agent start makes the origin Session the Run's list parent. */
export function resolveWorkflowRunParentSessionId(summary: Pick<WorkflowRunSummaryV1, 'origin' | 'startedBy'> | null | undefined): string | null {
    return summary?.startedBy === 'agent' ? summary.origin.originSessionId ?? null : null;
}

/** One parent-work tree: a report displays under its lead's group; workflow steps belong only to their Run. */
export function nestSessionListReports(
    items: SessionListIndexItem[],
    resolveSessionRow: (serverId: string | null, sessionId: string) => Readonly<Pick<SessionListRenderableSession, 'manager' | 'origin'> & Partial<Pick<SessionListRenderableSession, 'createdAt' | 'lockedDisplayTitle'>> & {
        metadata?: Pick<NonNullable<SessionListRenderableSession['metadata']>, 'bot' | 'machineId' | 'workspaceId'> | null;
    }> | null,
    resolveRunOriginSession?: (serverId: string, runId: string) => string | null,
): SessionListIndexItem[] {
    const byKey = new Map<string, WorkItem>();
    const groups = new Map<WorkItem, number>();
    let group = 0;
    let previousGroupKey: string | undefined;
    for (const item of items) {
        if (item.type === 'header') { group += 1; previousGroupKey = undefined; continue; }
        if (isSessionListShortcutOccurrence(item)) continue;
        if (previousGroupKey !== item.groupKey) group += 1;
        previousGroupKey = item.groupKey;
        groups.set(item, group);
        byKey.set(buildSessionListIndexNodeId(item), item);
    }
    const parentByItem = new Map<WorkItem, WorkItem>();
    const children = new Map<WorkItem, WorkItem[]>();
    const orphanSteps = new Set<WorkItem>();
    const sessionKey = (serverId: string | undefined, sessionId: string) => buildSessionListIndexNodeId({ type: 'session', serverId, sessionId });
    for (const item of byKey.values()) {
        let parent: WorkItem | undefined;
        if (item.type === 'session') {
            const row = resolveSessionRow(item.serverId ?? null, item.sessionId);
            if (row?.origin?.kind === 'run_step') {
                parent = item.serverId && row.origin.runId ? byKey.get(buildSessionListIndexNodeId({
                    type: 'workflow_run', serverId: item.serverId, runId: row.origin.runId,
                })) : undefined;
                if (!parent) orphanSteps.add(item);
            } else {
                const lead = readSessionManagerSessionIdV1(row);
                const candidate = lead ? byKey.get(sessionKey(item.serverId, lead)) : undefined;
                // The place a person gave an Agent's Session, a pin or a Section of its own, is where it stays.
                const placed = isAgentStartedSession(row) && (item.groupKind === 'pinned'
                    || item.groupKind === 'folder' && item.folderId != null && candidate?.type === 'session' && candidate.folderId !== item.folderId);
                if (candidate && candidate !== item && !placed) parent = candidate;
            }
        } else if (item.groupKind !== 'attention') {
            // Promoted Runs stay visible in Needs you rather than disappearing
            // into their origin Session's ordinary group; their steps still nest.
            const origin = resolveRunOriginSession?.(item.serverId, item.runId);
            const candidate = origin ? byKey.get(sessionKey(item.serverId, origin)) : undefined;
            // A Run cannot be nested under one of its own steps.
            const candidateOrigin = candidate?.type === 'session'
                ? resolveSessionRow(candidate.serverId ?? null, candidate.sessionId)?.origin : null;
            if (candidate && !(candidateOrigin?.kind === 'run_step' && candidateOrigin.runId === item.runId)) parent = candidate;
        }
        if (parent) {
            parentByItem.set(item, parent);
            const siblings = children.get(parent) ?? [];
            siblings.push(item);
            children.set(parent, siblings);
        }
    }
    // Break a transient manager cycle at its first observed member, before
    // walking the original groups. Appending it after the final header would
    // silently move the whole cycle into another group.
    const checkedParents = new Set<WorkItem>();
    for (const item of byKey.values()) {
        const path: WorkItem[] = [];
        const pathPositions = new Map<WorkItem, number>();
        let current: WorkItem | undefined = item;
        while (current && !checkedParents.has(current)) {
            const cycleAt = pathPositions.get(current);
            if (cycleAt !== undefined) {
                const root = path[cycleAt]!;
                if (!orphanSteps.has(root) && !(root.type === 'session'
                    && resolveSessionRow(root.serverId ?? null, root.sessionId)?.origin?.kind === 'run_step')) {
                    parentByItem.delete(root);
                }
                break;
            }
            pathPositions.set(current, path.length);
            path.push(current);
            current = parentByItem.get(current);
        }
        for (const member of path) checkedParents.add(member);
    }
    // A Run's steps read in the order of the workflow, not of who worked last.
    for (const [parent, steps] of children) {
        if (parent.type !== 'workflow_run' || steps.length < 2) continue;
        const places = new Map(steps.map(step => {
            const row = step.type === 'session' ? resolveSessionRow(step.serverId ?? null, step.sessionId) : null;
            return [step, { ordinal: readWorkflowStepSessionTitleOrdinalV1(readSessionDisplayTitleField(row).value), createdAt: row?.createdAt ?? 0 }] as const;
        }));
        const numbered = [...places.values()].every(place => place.ordinal !== null);
        steps.sort((left, right) => {
            const a = places.get(left)!, b = places.get(right)!;
            return (numbered ? a.ordinal! - b.ordinal! : 0) || a.createdAt - b.createdAt;
        });
    }
    const output: SessionListIndexItem[] = [];
    const visited = new Set<WorkItem>();
    const emit = (item: WorkItem, depth: number, groupOwner: WorkItem = item, edge: Readonly<{ first: boolean; last: boolean }> | null = null) => {
        if (visited.has(item) || orphanSteps.has(item)) return;
        visited.add(item);
        const movedGroup = depth > 0 && groups.get(item) !== groups.get(groupOwner);
        const reports = children.get(item) ?? [];
        const parent = reports.length > 0;
        // A Run owns its step Sessions. A Session lead folds reports started by an Agent by default.
        const childRows = parent && item.type === 'session'
            ? reports.flatMap(child => child.type === 'session' ? [resolveSessionRow(child.serverId ?? null, child.sessionId)] : []) : [];
        const defaultCollapsed = parent && (item.type === 'workflow_run'
            || resolveSessionRow(item.serverId ?? null, item.sessionId)?.metadata?.bot?.kind === 'bot'
            || childRows.length > 0 && childRows.every(isAgentStartedSession));
        const lead = depth > 0 ? parentByItem.get(item) : undefined;
        const parentNodeId = lead ? buildSessionListIndexNodeId(lead) : undefined;
        const leadRow = item.type === 'session' && lead?.type === 'session'
            ? resolveSessionRow(lead.serverId ?? null, lead.sessionId) : null;
        const parentContext: SessionListRowParentContextFacts | undefined = lead?.type === 'session' && leadRow ? {
            serverId: lead.serverId ?? null,
            project: lead.projectKey ?? null,
            fallbackGroupKey: lead.projectKey ? null : lead.fallbackGroupDisplay?.groupKey ?? null,
            machineId: leadRow.metadata?.machineId ?? null,
            workspaceId: leadRow.metadata?.workspaceId ?? null,
        } : undefined;
        const { reportsDepth: _oldDepth, reportsFirst: _oldFirst, reportsLast: _oldLast,
            reportsParentNodeId: _oldParentNodeId, reportsDefaultCollapsed: _oldDefault,
            reportsParent: _oldParent, reportsCollapsed: _oldCollapsed, ...branch } = item;
        const rest = branch.type === 'session'
            ? (({ reportsParentContext: _oldParentContext, ...fields }) => fields)(branch)
            : branch;
        const first = edge?.first === true;
        const last = edge?.last === true;
        output.push(!movedGroup && (item.reportsDepth ?? 0) === depth
            && item.reportsParentNodeId === parentNodeId
            && (item.reportsFirst === true) === first && (item.reportsLast === true) === last
            && (item.reportsDefaultCollapsed === true) === defaultCollapsed
            && (item.reportsParent === true) === parent && item.reportsCollapsed === undefined
            && (item.type !== 'session' || areSessionListRowParentContextsEqual(item.reportsParentContext, parentContext)) ? item : {
            ...rest,
            ...(depth > 0 ? { reportsDepth: depth } : {}),
            ...(parentNodeId ? { reportsParentNodeId: parentNodeId } : {}),
            ...(first ? { reportsFirst: true as const } : {}),
            ...(last ? { reportsLast: true as const } : {}),
            ...(item.type === 'session' && parentContext ? { reportsParentContext: parentContext } : {}),
            ...(parent ? { reportsParent: true as const } : {}),
            ...(defaultCollapsed ? { reportsDefaultCollapsed: true as const } : {}),
            ...(movedGroup ? {
                groupKey: groupOwner.groupKey, groupKind: groupOwner.groupKind,
                section: groupOwner.section, folderDepth: groupOwner.folderDepth,
                folderProjectGroupKey: groupOwner.type === 'session' ? groupOwner.folderProjectGroupKey : undefined,
            } : {}),
        });
        reports.forEach((child, index) => emit(child, depth + 1, groupOwner,
            { first: index === 0, last: index === reports.length - 1 }));
    };
    for (const item of items) {
        if (item.type === 'header') output.push(item);
        else if (isSessionListShortcutOccurrence(item)) output.push(item);
        else if (!parentByItem.has(item)) emit(item, 0);
    }
    return output.length === items.length && output.every((item, i) => item === items[i]) ? items : output;
}
