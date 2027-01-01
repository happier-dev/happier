import * as React from 'react';
import { buildTriageEntryRouteSegmentV1, isInternalTaskReferenceV1, readTriageEntryRouteSegmentV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import type { TodoReadinessV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { buildTaskAddressKeyV1, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import type { WorkSpendingLimitV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';

import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { BoardTaskItems } from '@/components/boards/model/boardTaskItems';
import { useBoardTaskItems } from '@/components/boards/model/useBoardTaskItems';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { useOptionalSessionSurfacePresenceSignal } from '@/components/sessions/shell/sessionSurfacePresence';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import { readWorkPieceKey, type WorkPieceSource } from './workPieces';
import { readWorkSessionKey } from './workProjection';

const EMPTY_REFS: readonly BoardItemRefV1[] = Object.freeze([]);
/** A saved job this chat leads, at the version the reader saw: what `tasks.internal.edit` needs to give it to another chat. */
export type SavedTaskHandoverSelection = TaskResourceAddressV1 & Readonly<{ expectedVersion: number; title: string }>;
const EMPTY_HANDOVER_SELECTIONS: readonly SavedTaskHandoverSelection[] = Object.freeze([]);
const NO_PRESENCE_SUBSCRIPTION = () => () => {};

/** `works`: this Session holds the Task or brought it back, itself and not through a background Run. */
export type SessionTaskLink = Readonly<{ key: string; title: string; href: string; works?: true }>;
/** The Session is shown on its own Task's page, which already names the Task. */
export const OnTaskPageContext = React.createContext(false);
export const NO_SESSION_TASK_LINKS: readonly SessionTaskLink[] = Object.freeze([]);

export type PresentedSessionTaskItems = Readonly<{
    sessionId: string;
    scope: ServerAccountScope;
    items: BoardTaskItems;
    links: readonly SessionTaskLink[];
    outsideEntry?: TriageEntryRefV1;
}>;

export const PresentedSessionTaskItemsContext = React.createContext<PresentedSessionTaskItems | null>(null);

/** Read the matching Session's published Task items without opening another Work Items subscription. */
export function useSharedSessionTaskItems(
    scope: ServerAccountScope | null | undefined,
    sessionId: string | undefined,
): PresentedSessionTaskItems | null {
    const shared = React.useContext(PresentedSessionTaskItemsContext);
    return shared && shared.sessionId === sessionId && areServerAccountScopesEqual(shared.scope, scope) ? shared : null;
}

/** One live Work Items subscription for the lead and its admitted reports, in the same Home and Account. */
export function usePresentedSessionTaskItems(
    scope: ServerAccountScope | null | undefined,
    sessionId: string | undefined,
    reportIds: readonly string[],
    enabled: boolean,
    includeNativeTaskFacts?: true,
): PresentedSessionTaskItems | null {
    const presence = useOptionalSessionSurfacePresenceSignal();
    const readPresented = () => enabled && presence?.get().presented === true;
    const presented = React.useSyncExternalStore(enabled ? presence?.subscribe ?? NO_PRESENCE_SUBSCRIPTION : NO_PRESENCE_SUBSCRIPTION,
        readPresented, readPresented);
    const inAppScope = useAppShellPluginUiProjection(view => areServerAccountScopesEqual(view.accountLifetime?.scope, scope), presented);
    const serverId = scope?.serverId ?? null;
    const sessions = React.useMemo<readonly BoardItemRefV1[]>(() => presented && serverId && sessionId
        ? [sessionId, ...reportIds].map(id => ({ kind: 'session', qualifiedId: { id, serverId } }))
        : EMPTY_REFS, [presented, reportIds, serverId, sessionId]);
    const items = useBoardTaskItems(serverId, EMPTY_REFS, sessions, inAppScope && sessions.length > 0, includeNativeTaskFacts, sessionId);
    return React.useMemo(() => scope && sessionId && enabled
        ? { sessionId, scope, items, links: projectSessionTaskLinks(items, sessionId, scope.serverId),
            outsideEntry: projectSessionOutsideEntry(items, sessionId, scope.serverId) }
        : null,
        [enabled, items, scope, sessionId]);
}

/** The outside address already linked to this Session or carried by one of its Tasks. */
export function projectSessionOutsideEntry(items: BoardTaskItems, sessionId: string, serverId: string): TriageEntryRefV1 | undefined {
    let found: TriageEntryRefV1 | undefined;
    let address: string | undefined;
    for (const ref of items.linkedRefs) {
        if (ref.kind !== 'task' || ref.pluginId !== TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
            || !areServerProfileIdentifiersEquivalent(ref.qualifiedId.serverId, serverId)) continue;
        const item = items.items.get(buildWorkBoardItemKeyV1(ref));
        if (!item?.linkedSessions.some(link => link.sessionId === sessionId
            && areServerProfileIdentifiersEquivalent(link.serverId, serverId))) continue;
        const sourceId = item.source ? ref.qualifiedId.id : item.task?.sourceItemId;
        const entry = sourceId ? readTriageEntryRouteSegmentV1(sourceId) : null;
        if (!entry || isInternalTaskReferenceV1(entry)) continue;
        const entryAddress = buildTriageEntryRouteSegmentV1(entry);
        if (address !== undefined && address !== entryAddress) return undefined;
        found = entry;
        address = entryAddress;
    }
    return found;
}

export function readWorkItemTaskHref(pluginId: string, page: NonNullable<PluginWorkItemV1['page']>): string {
    return buildPluginAppPageRoutePath({ pluginId, localId: page.pageId, subPath: page.subPath });
}

export function projectSessionTaskLinks(items: BoardTaskItems, sessionId: string, serverId: string): readonly SessionTaskLink[] {
    if (items.linkedRefs.length === 0) return NO_SESSION_TASK_LINKS;
    return items.linkedRefs.flatMap((ref): SessionTaskLink[] => {
        if (ref.kind !== 'task') return [];
        const key = buildWorkBoardItemKeyV1(ref);
        const item = items.items.get(key);
        if (!item?.page || item.source || !item.linkedSessions.some(link => link.sessionId === sessionId
            && areServerProfileIdentifiersEquivalent(link.serverId, serverId))) return [];
        const worker = item.task?.claim ?? item.task?.returnedBy;
        const works = worker?.sessionId === sessionId && worker.runId === undefined;
        return [{ key, title: item.title, href: readWorkItemTaskHref(ref.pluginId, item.page), ...(works ? { works } : {}) }];
    });
}

/** The one Task this Session works for: its chat begins with it, so the header doesn't name it again. None where there are several. */
export function readTaskWorkedFor(links: readonly SessionTaskLink[]): SessionTaskLink | null {
    const [task, another] = links.filter(link => link.works);
    return task && !another ? task : null;
}

function readTaskPause(taskId: string, state: string | undefined, readiness: TodoReadinessV1 | undefined, accountId: string): Pick<WorkPieceSource, 'pause' | 'pauseReason' | 'pausedByMe'> {
    if (state !== 'backlog' && state !== 'unstarted') return {};
    return readTaskHold(taskId, readiness, accountId);
}

/** Whether new work waits for this very Task. A hold of the Task above it is that Task's own to allow: then neither. A reached limit holds it in its owner's name, though nobody paused it. */
function readTaskHold(taskId: string, readiness: TodoReadinessV1 | undefined, accountId: string, limitReached = false): Pick<WorkPieceSource, 'pause' | 'pauseReason' | 'pausedByMe'> {
    if (readiness?.ready !== false || readiness.reason !== 'on_hold') return { pause: 'open' };
    if (readiness.taskId !== taskId) return {};
    const { by, reason } = readiness.hold;
    return { pause: 'held', ...(reason ? { pauseReason: reason } : {}), ...(!limitReached && by.kind === 'person' && by.accountId === accountId ? { pausedByMe: true } : {}) };
}

function isSpendingLimitHold({ workSpendingLimitReachedAt, hold }: Pick<NonNullable<PluginWorkItemV1['task']>, 'workSpendingLimitReachedAt' | 'hold'>): boolean {
    return workSpendingLimitReachedAt !== undefined && hold?.at === workSpendingLimitReachedAt;
}

export type SavedJobPause = Readonly<{ address: TaskResourceAddressV1; title: string; heldBySpendingLimit: boolean }> & ReturnType<typeof readTaskHold>;
const NO_JOB_PAUSES: readonly SavedJobPause[] = Object.freeze([]);

/** The saved jobs this chat leads that still have work, and whether their new work is held. Only their owner reads who leads them. */
export function readSavedJobPauses(taskItems: Pick<PresentedSessionTaskItems, 'items' | 'scope' | 'sessionId'> | null | undefined): readonly SavedJobPause[] {
    if (!taskItems || taskItems.items.linkedRefs.length === 0) return NO_JOB_PAUSES;
    const { items: { items, linkedRefs }, scope, sessionId } = taskItems;
    return linkedRefs.flatMap((ref): SavedJobPause[] => {
        const item = items.get(buildWorkBoardItemKeyV1(ref));
        const task = item?.task;
        if (!task || task.savedTaskHandover?.leadSessionId !== sessionId || (task.readiness?.ready === false && task.readiness.reason === 'task_terminal')) return [];
        const limitReached = isSpendingLimitHold(task);
        const pause = readTaskHold(task.address.taskId, task.readiness, scope.accountId, limitReached);
        return pause.pause === undefined ? [] : [{ address: task.address, title: item.title,
            heldBySpendingLimit: pause.pause === 'held' && limitReached, ...pause }];
    });
}

/** Task facts shared by the Work view and a fresh list read for Save as tasks. */
type SessionWorkTaskFacts = NonNullable<PluginWorkItemV1['task']> & Readonly<{
    title: string;
    href?: string;
}>;

export function projectSessionWorkTaskPiece(
    { address, title, parent, blockedBy, state, readiness, claim, returnedBy, steps, finishedAtMs, assigneeSessionId, href }: SessionWorkTaskFacts,
    sessionId: string,
    accountId: string,
): WorkPieceSource {
    const worker = claim ?? returnedBy;
    return {
        ref: { kind: 'task', ...address },
        title,
        ...(parent === undefined ? {} : { phase: { key: parent.itemId, title: parent.title } }),
        ...(blockedBy === undefined ? {} : { blockedBy }),
        ...(steps === undefined ? {} : { taskSteps: steps }),
        ...(finishedAtMs === undefined ? {} : { finishedAtMs }),
        classification: { state, readiness },
        ...readTaskPause(address.taskId, state, readiness, accountId),
        ...(worker === undefined ? {} : worker.sessionId === sessionId && worker.runId
            ? { workerRunId: worker.runId }
            : { workerKeys: [readWorkSessionKey(worker.sessionId)],
                ...(claim === undefined ? {} : { takenBySessionKey: readWorkSessionKey(claim.sessionId) }) }),
        ...(assigneeSessionId === undefined ? {} : { assignedKey: readWorkSessionKey(assigneeSessionId) }),
        ...(href === undefined ? {} : { href }),
    };
}

/** What a change of one Task has to name: the version the reader saw, and the return that waits for a person's Accept. */
export type TaskPieceBasis = Readonly<{
    address: TaskResourceAddressV1;
    version: number;
    state: NonNullable<PluginWorkItemV1['task']>['state'];
    claimed: boolean;
    /** Whoever has it, or brought it back last: what a new agent takes over from. */
    attempt?: NonNullable<PluginWorkItemV1['task']>['claim'];
    returnToAccept?: number;
}>;

/** The Tasks shown as pieces, under the keys of those pieces. A Home that doesn't say the version offers no change. */
export function readTaskPieceBases(taskItems: PresentedSessionTaskItems | null | undefined): ReadonlyMap<string, TaskPieceBasis> {
    const bases = new Map<string, TaskPieceBasis>();
    for (const item of taskItems?.items.items.values() ?? []) {
        const task = item?.task;
        if (!task || task.version === undefined || task.group) continue;
        bases.set(readWorkPieceKey({ kind: 'task', ...task.address }), {
            address: task.address, version: task.version, state: task.state, claimed: task.claim !== undefined,
            ...(task.claim ?? task.returnedBy ? { attempt: task.claim ?? task.returnedBy } : {}),
            ...(task.returnToAccept === undefined ? {} : { returnToAccept: task.returnToAccept }),
        });
    }
    return bases;
}

function readLedJobs({ sessionId, items: { items, linkedRefs } }: PresentedSessionTaskItems) {
    return linkedRefs.flatMap(ref => {
        const item = items.get(buildWorkBoardItemKeyV1(ref));
        const task = item?.task;
        const handover = task?.savedTaskHandover;
        return item && task && handover?.leadSessionId === sessionId ? [{ task, title: item.title, expectedVersion: handover.expectedVersion }] : [];
    });
}

export function readSavedTaskHandoverSelections(
    taskItems: PresentedSessionTaskItems | null | undefined,
): readonly SavedTaskHandoverSelection[] {
    if (!taskItems || taskItems.items.linkedRefs.length === 0) return EMPTY_HANDOVER_SELECTIONS;
    return readLedJobs(taskItems).map(({ task, title, expectedVersion }) => ({ ...task.address, expectedVersion, title }));
}

/** The Tasks of one saved job: itself and everything saved under it, by address. */
export function readSavedJobTaskKeys(taskItems: PresentedSessionTaskItems, job: TaskResourceAddressV1): ReadonlySet<string> {
    const { items, linkedRefs } = taskItems.items;
    const tasks = new Map(linkedRefs.flatMap(ref => {
        const task = items.get(buildWorkBoardItemKeyV1(ref))?.task;
        return task ? [[ref.qualifiedId.id, task] as const] : [];
    }));
    const root = buildTaskAddressKeyV1(job);
    return new Set([...tasks.values()].flatMap(task => {
        const seen = new Set<string>();
        for (let above: typeof task | undefined = task; above; above = above.parent ? tasks.get(above.parent.itemId) : undefined) {
            const key = buildTaskAddressKeyV1(above.address);
            if (key === root) return [buildTaskAddressKeyV1(task.address)];
            if (seen.has(key)) break;
            seen.add(key);
        }
        return [];
    }));
}

/** The saved job this chat leads, as its Task says it now. */
export type WorkSpendingJob = Readonly<{
    address: TaskResourceAddressV1;
    title: string;
    /** Only the job's owner may change its limit. */
    mine: boolean;
    limit: WorkSpendingLimitV1 | null;
    /** This limit was reached and acted once. */
    reached: boolean;
    /** The limit holds new work, and nobody has allowed it again. */
    held: boolean;
}>;

/** Undefined while the saved jobs aren't known; null when this chat leads none. Of several, the one that has a limit. */
export function readWorkSpendingJob(taskItems: PresentedSessionTaskItems | null | undefined): WorkSpendingJob | null | undefined {
    if (!taskItems) return undefined;
    const jobs = readLedJobs(taskItems);
    const led = jobs.find(({ task }) => task.workSpendingLimit) ?? jobs[0];
    if (!led) return taskItems.items.complete ? null : undefined;
    const { task, title } = led;
    // Work saved as a single Task has nothing beneath it that a limit could hold back.
    if (!task.group) return undefined;
    const reachedAt = task.workSpendingLimitReachedAt;
    return { address: task.address, title, mine: task.address.ownerAccountId === taskItems.scope.accountId, limit: task.workSpendingLimit ?? null, reached: reachedAt !== undefined,
        held: isSpendingLimitHold(task) };
}

export function projectSessionWorkTaskPieces(taskItems: PresentedSessionTaskItems | null): readonly WorkPieceSource[] | undefined {
    if (!taskItems || taskItems.items.linkedRefs.length === 0) return undefined;
    const { items, linkedRefs } = taskItems.items;
    return linkedRefs.flatMap((ref): WorkPieceSource[] => {
        if (ref.kind !== 'task') return [];
        const item = items.get(buildWorkBoardItemKeyV1(ref));
        if (!item) return [];
        const href = item.page === undefined ? undefined : readWorkItemTaskHref(ref.pluginId, item.page);
        if (item.task && !(item.task.group && item.task.parent === undefined)) {
            const { parent, group, ...task } = item.task;
            const parentTask = parent && items.get(buildWorkBoardItemKeyV1({
                ...ref, qualifiedId: { ...ref.qualifiedId, id: parent.itemId },
            }))?.task;
            const piece = projectSessionWorkTaskPiece({
                ...task,
                ...(parentTask === undefined ? { parent } : {}),
                title: item.title, state: task.state ?? item.category ?? undefined, href,
            }, taskItems.sessionId, taskItems.scope.accountId);
            if (group) return [{ ...piece, flowGroup: true }];
            const origin = ref.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 && task.sourceItemId
                ? readTriageEntryRouteSegmentV1(task.sourceItemId) : null;
            return [{
                ...piece,
                ...(origin ? { savedFrom: { kind: 'source' as const, entryRef: origin } } : {}),
                ...(parentTask?.group && parentTask.parent && parent ? {
                    phase: { key: readWorkPieceKey({ kind: 'task', ...parentTask.address }), title: parent.title },
                } : {}),
            }];
        }
        if (ref.pluginId !== TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 || !item.source) return [];
        const entryRef = readTriageEntryRouteSegmentV1(ref.qualifiedId.id);
        const here = item.linkedSessions.filter(link => areServerProfileIdentifiersEquivalent(link.serverId, taskItems.scope.serverId));
        if (entryRef === null || !here.some(link => link.sessionId === taskItems.sessionId)) return [];
        return [{
            ref: { kind: 'source', entryRef }, title: item.title, href,
            classification: { state: item.category ?? undefined },
            workerKeys: here.filter(link => link.sessionId !== taskItems.sessionId).map(link => readWorkSessionKey(link.sessionId)),
            ...(item.source.unavailable ? { sourceUnavailable: { tracker: item.source.tracker, reason: item.source.reason } } : {}),
        }];
    });
}
