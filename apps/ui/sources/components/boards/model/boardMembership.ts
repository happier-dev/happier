import {
    buildWorkBoardItemKeyV1,
    readWorkBoardItemKeyV1,
    WORK_BOARD_SECTIONS_V1,
    type BoardItemRefV1,
    type WorkBoardMembershipV1,
    type WorkBoardSectionV1,
    type WorkBoardV1,
} from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import type { WorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';

export type BoardFilterRunRead = Readonly<Pick<WorkflowRunWindow, 'status' | 'failure'> & { retry: () => unknown }>;

/** One item on a board, once, whatever brought it in. */
export type BoardMember = Readonly<{
    key: string;
    ref: BoardItemRefV1;
    /** Added by hand (it can be removed); otherwise a section or the filter keeps it on the board. */
    picked: boolean;
    /** A section or the filter holds it (it may also be picked): it stays on the board without the pick. */
    sourced: boolean;
    /** False when its Home or source cannot serve it here: shown as unavailable, never deleted. */
    available: boolean;
}>;

export type BoardMembership = Readonly<{
    members: readonly BoardMember[];
    /** Every chosen source proves its membership; pending or undetermined candidates prevent pruning. */
    complete: boolean;
    /** Hidden sourced Sessions remain live for layout pruning and return to their place when unlinked. */
    representedSessionKeys?: readonly string[];
    /** Visit-local source projection shared by membership and cards, never persisted in the Board. */
    taskItems?: ReadonlyMap<string, PluginWorkItemV1 | null>;
    refreshTaskItems?: () => void;
    /** The Work Items owner answered with incomplete source coverage. */
    taskItemsComplete?: boolean;
    /** The Run read a filter or a section waits for or could not finish. */
    filterRunRead?: BoardFilterRunRead;
}>;

/** Answered filter candidates whose membership remains unknown, never a negative match. */
export type BoardUndeterminedMembership = Readonly<{
    count: number;
    reasons: readonly Readonly<{
        kind: 'session' | 'workflow_run';
        reason: 'project_association_unavailable' | 'filter_facts_unavailable';
        count: number;
    }>[];
}>;
export const NO_UNDETERMINED_BOARD_MEMBERSHIP: BoardUndeterminedMembership = Object.freeze({ count: 0, reasons: Object.freeze([]) });
const UNREAD_RUNS: BoardUndeterminedMembership = Object.freeze({ count: 1,
    reasons: Object.freeze([Object.freeze({ kind: 'workflow_run' as const, reason: 'filter_facts_unavailable' as const, count: 1 })]) });

/** What qualifies the Board's counts: after a failed Run read they are a floor, though nobody knows how many Runs are missing. */
export function readBoardCountQualifier(membership: Readonly<{
    undetermined: BoardUndeterminedMembership; filterRunRead?: BoardFilterRunRead;
}>): BoardUndeterminedMembership {
    return membership.undetermined.count === 0 && membership.filterRunRead?.status === 'failed' ? UNREAD_RUNS : membership.undetermined;
}

/**
 * The live inputs of a board's source, each from its existing owner: Needs you from the Inbox model,
 * Running now from FIN's active run window, My machines from the machine list, and the inline filter
 * from the Sessions list query. `null` is "not answered yet"; a source the board does not use is
 * simply absent.
 */
export type BoardMembershipSources = Readonly<{
    isHomeMounted: (serverId: string) => boolean;
    sections: Readonly<Partial<Record<WorkBoardSectionV1, readonly BoardItemRefV1[] | null>>>;
    /** An answered page is still incomplete while its canonical source has more pages or has failed. */
    sectionComplete?: Readonly<Partial<Record<WorkBoardSectionV1, boolean>>>;
    /** Readiness is separate from authoritative membership for layout pruning. */
    sectionSettled?: Readonly<Partial<Record<WorkBoardSectionV1, boolean>>>;
    /** Unloaded pages or unreadable candidates on a bounded section keep membership counts as a floor ("N+"). */
    sectionUndetermined?: Readonly<Partial<Record<WorkBoardSectionV1, BoardUndeterminedMembership>>>;
    /** Mounting a Home does not imply that an Account-scoped source serves it. */
    isSourceAvailable?: (ref: BoardItemRefV1) => boolean;
    filtered: readonly BoardItemRefV1[] | null | undefined;
    /** False while some Home has not answered the filter yet; the answered Homes' Sessions still show. */
    filterComplete?: boolean;
    filterSettled?: boolean;
    filterUndetermined?: BoardUndeterminedMembership;
    taskItemsComplete?: boolean;
    taskItemsSettled?: boolean;
    /** Live links from the admitted plugin projection; unresolved tasks represent no Sessions. */
    linkedSessionsForTask?: (ref: Extract<BoardItemRefV1, { kind: 'task' }>) => readonly BoardItemRefV1[] | null;
}>;

/** What is on a board now: sections in their fixed order, then the filter, then what was added by hand. */
export function projectBoardMembership(board: WorkBoardV1, sources: BoardMembershipSources): BoardMembership & Readonly<{
    /** All selected readers have answered; zero members is empty only when undetermined is also zero. */
    settled: boolean;
    undetermined: BoardUndeterminedMembership;
}> {
    const pickedKeyList = board.source.picked.map(buildWorkBoardItemKeyV1);
    const pickedKeys = new Set(pickedKeyList);
    const chosenSections = new Set(board.source.sections ?? []);
    const byKey = new Map<string, BoardMember>();
    let complete = sources.taskItemsComplete !== false;
    let settled = sources.taskItemsSettled !== false;
    const available = (ref: BoardItemRefV1) => sources.isHomeMounted(ref.qualifiedId.serverId)
        && sources.isSourceAvailable?.(ref) !== false;
    const add = (ref: BoardItemRefV1, sourced: boolean, precomputedKey?: string) => {
        const key = precomputedKey ?? buildWorkBoardItemKeyV1(ref);
        if (byKey.has(key)) return;
        byKey.set(key, {
            key,
            ref,
            picked: pickedKeys.has(key),
            sourced,
            available: available(ref),
        });
    };
    for (const section of WORK_BOARD_SECTIONS_V1) {
        if (!chosenSections.has(section)) continue;
        const refs = sources.sections[section];
        if (!refs || sources.sectionSettled?.[section] === false) settled = false;
        if (sources.sectionComplete?.[section] === false) complete = false;
        if (!refs) {
            complete = false;
            continue;
        }
        refs.forEach((ref) => add(ref, true));
    }
    if (board.source.filter) {
        if (!sources.filtered || sources.filterSettled === false) settled = false;
        if (!sources.filtered || sources.filterComplete === false) complete = false;
        sources.filtered?.forEach((ref) => add(ref, true));
    }
    for (let i = 0; i < board.source.picked.length; i += 1) {
        add(board.source.picked[i]!, false, pickedKeyList[i]);
    }
    // A placed card whose Home or source is unavailable cannot be answered by its section or filter here; its
    // qualified position key still names it, so it stays on the board as unavailable rather than vanishing.
    for (const key of Object.keys(board.positionsByItemRef)) {
        if (byKey.has(key)) continue;
        const ref = readWorkBoardItemKeyV1(key);
        if (ref && !available(ref)) add(ref, true);
    }
    const represented = new Set<string>();
    for (const member of byKey.values()) {
        if (member.ref.kind !== 'task' || !member.available) continue;
        for (const linked of sources.linkedSessionsForTask?.(member.ref) ?? []) {
            if (linked.kind === 'session') represented.add(buildWorkBoardItemKeyV1(linked));
        }
    }
    const members = [...byKey.values()].filter(member => member.ref.kind !== 'session' || member.picked || !represented.has(member.key));
    const undeterminedSources: BoardUndeterminedMembership[] = [];
    for (const section of WORK_BOARD_SECTIONS_V1) {
        if (!chosenSections.has(section)) continue;
        const sectionUndetermined = sources.sectionUndetermined?.[section];
        if (sectionUndetermined && sectionUndetermined.count > 0) undeterminedSources.push(sectionUndetermined);
    }
    if (board.source.filter && sources.filterUndetermined && sources.filterUndetermined.count > 0) {
        undeterminedSources.push(sources.filterUndetermined);
    }
    const undetermined: BoardUndeterminedMembership = undeterminedSources.length === 0
        ? NO_UNDETERMINED_BOARD_MEMBERSHIP
        : undeterminedSources.length === 1
            ? undeterminedSources[0]!
            : (() => {
                const counts = new Map<string, BoardUndeterminedMembership['reasons'][number]>();
                for (const source of undeterminedSources) {
                    for (const reason of source.reasons) {
                        const key = `${reason.kind}:${reason.reason}`;
                        counts.set(key, { ...reason, count: (counts.get(key)?.count ?? 0) + reason.count });
                    }
                }
                const reasons = [...counts.values()];
                return { count: reasons.reduce((sum, reason) => sum + reason.count, 0), reasons };
            })();
    return { members, complete: complete && undetermined.count === 0, settled, undetermined,
        taskItemsComplete: sources.taskItemsComplete,
        ...(represented.size > 0 ? { representedSessionKeys: [...represented] } : {}) };
}

/** One visit's membership producer. Source phases and equal page carriers do not replace unchanged
 * members; a changed fact replaces only its own member, preserving the canvas's retained identity. */
export function createBoardMembershipProjection() {
    let previous: readonly BoardMember[] = [];
    return (board: WorkBoardV1, sources: BoardMembershipSources) => {
        const next = projectBoardMembership(board, sources);
        const byKey = new Map(previous.map(member => [member.key, member]));
        const members = next.members.map(member => {
            const retained = byKey.get(member.key);
            return retained && retained.picked === member.picked && retained.sourced === member.sourced
                && retained.available === member.available ? retained : member;
        });
        if (members.length !== previous.length || members.some((member, index) => member !== previous[index])) previous = members;
        return { ...next, members: previous };
    };
}

/**
 * The membership a save prunes positions against (`pruneWorkBoardPositionsV1`). While a source has
 * not answered, every saved position is treated as live, so a slow section never costs a card its place.
 */
export function resolveBoardPruneMembership(
    board: WorkBoardV1,
    membership: BoardMembership,
    isHomeMounted: (serverId: string) => boolean,
): WorkBoardMembershipV1 {
    const positionKeys = Object.keys(board.positionsByItemRef);
    const liveItemKeys = membership.complete
        ? [...membership.members.filter((member) => member.sourced).map((member) => member.key), ...(membership.representedSessionKeys ?? [])]
        : [...new Set([...membership.members.map((member) => member.key), ...positionKeys])];
    const unavailableServerIds = new Set<string>();
    const checkedServerIds = new Set<string>();
    const memberServerIdByKey = new Map<string, string>();
    for (const member of membership.members) {
        memberServerIdByKey.set(member.key, member.ref.qualifiedId.serverId);
    }
    const checkServerId = (serverId: string | undefined) => {
        if (!serverId || checkedServerIds.has(serverId)) return;
        checkedServerIds.add(serverId);
        if (!isHomeMounted(serverId)) unavailableServerIds.add(serverId);
    };
    for (const key of positionKeys) {
        const serverId = memberServerIdByKey.get(key) ?? readWorkBoardItemKeyV1(key)?.qualifiedId.serverId;
        checkServerId(serverId);
    }
    for (const ref of board.source.picked) {
        checkServerId(ref.qualifiedId.serverId.trim());
    }
    return { liveItemKeys, unavailableServerIds: [...unavailableServerIds] };
}
