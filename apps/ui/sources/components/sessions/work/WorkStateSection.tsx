import * as React from 'react';
import { HappierWorkDisclosureLine } from '@happier-dev/plugin-ui/presentation';

import { groupSessionSubagents } from '@/components/sessions/agents/list/groupSessionSubagents';
import { SessionSubagentGroup } from '@/components/sessions/agents/list/SessionSubagentGroup';
import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

import type { useSessionWorkMap } from './useSessionWorkMap';
import { useWorkReportContentDemand } from './useWorkReportContentDemand';
import { groupWorkByColumn } from './workBoardEntries';
import { WorkItemRow } from './WorkItemRow';
import { isOnWorkPiece, type WorkPieceFilter } from './workPieces';
import { isWorkUnsettled, resolveWorkTitleTailStarts, type WorkItem, type WorkProjection, type WorkStateGroups } from './workProjection';
import { WorkRowUnarchive } from './WorkRowUnarchive';
import { WorkSection } from './WorkSection';

type WorkStateSectionSpec = Readonly<{
    key: keyof WorkStateGroups;
    /** "In progress" holds what works and what waits for the person; "Recent" is what has settled. */
    title: () => string;
    countMode: 'quiet' | 'none';
    /** Rows shown before "Show N more" (lab `convo-W2`: Recent stays short); null shows every row. */
    collapsedRows: number | null;
}>;

export const RECENT_COLLAPSED_ROWS = 4;
/** How many of those on no piece stand under a group's pieces before one press shows the rest. */
export const COLUMN_AGENT_ROWS = 3;

/** One list of what goes on: a helper that waits for the person leads it, and its own row says so. */
function listWaitingFirst(groups: WorkStateGroups | null): WorkStateGroups | null {
    return groups && groups.needsYou.length > 0
        ? { ...groups, needsYou: EMPTY_ITEMS, working: [...groups.needsYou, ...groups.working] } : groups;
}

export const WORK_STATE_SECTIONS: readonly WorkStateSectionSpec[] = [
    { key: 'working', title: () => t('inbox.actionOperations.sections.inProgress'), countMode: 'quiet', collapsedRows: null },
    { key: 'recent', title: () => t('sessionWork.states.recent'), countMode: 'none', collapsedRows: RECENT_COLLAPSED_ROWS },
    // Sessions this one led and archived: after everything live, short, each with its Unarchive.
    { key: 'archived', title: () => t('sessionWork.states.archived'), countMode: 'quiet', collapsedRows: 3 },
];

/** What the List shows of a Session's work: the helpers by state, or beside pieces under the pieces of the same group. A Crew keeps its own list whole. */
export function useWorkListGroups(projection: WorkProjection | null, show: WorkPieceFilter, groups: WorkStateGroups | null, whole: boolean) {
    const listed = React.useMemo(() => listWaitingFirst(groups), [groups]);
    // A piece's row names who is on it, so they have no second row beside it.
    const piecesByWorkerKey = projection?.piecesByWorkerKey;
    const stateGroups = React.useMemo(() => listed && piecesByWorkerKey && piecesByWorkerKey.size > 0 && show === 'everything' && !whole
        ? { ...listed, working: listed.working.filter(item => !isOnWorkPiece({ piecesByWorkerKey }, item.key)), recent: listed.recent.filter(item => !isOnWorkPiece({ piecesByWorkerKey }, item.key)) }
        : listed, [listed, piecesByWorkerKey, show, whole]);
    // Beside pieces the List has one set of groups: whoever is on none of them stands under the pieces of the same group.
    const agentsByColumn = React.useMemo(() => stateGroups && show === 'everything' && !whole && projection && projection.pieces.length > 0
        ? groupWorkByColumn([...stateGroups.needsYou, ...stateGroups.working, ...stateGroups.recent]) : null, [projection, show, stateGroups, whole]);
    // Rows named from one stem keep the words that tell them apart when the pane truncates them.
    const titleTailStartByKey = React.useMemo(() => {
        const items = stateGroups ? WORK_STATE_SECTIONS.flatMap((section) => stateGroups[section.key]) : [];
        const starts = resolveWorkTitleTailStarts(items.map((item) => item.title));
        const byKey = new Map<string, number>();
        items.forEach((item, index) => {
            const start = starts[index];
            if (start != null) byKey.set(item.key, start);
        });
        return byKey;
    }, [stateGroups]);
    return { stateGroups, agentsByColumn, titleTailStartByKey };
}

/** What a state section needs to draw each item through its own row. */
export type WorkRoster = Readonly<{
    /** Null in a folder, which no Session owns: it has no helpers of its own. */
    sessionId: string | null;
    serverId: string | null;
    session: Session | null;
    sessionAgentId: string | null;
    rowByEntryId: ReadonlyMap<string, SessionAgentActivityRow>;
    activityPreviewById: ReadonlyMap<string, string>;
    originLabelById: ReadonlyMap<string, string>;
    onOpenItem: (item: WorkItem) => void;
    onShowItemInTranscript?: (item: WorkItem) => void;
    onOpenPreview: (subagent: SessionSubagent) => void;
    readParentRunPress?: ReturnType<typeof useSessionWorkMap>['readParentRunPress'];
    readFullPress: (subagent: SessionSubagent) => (() => void) | null;
    onLaunchTeammate: ((teamId: string) => void) | null;
}>;

type WorkStateSegment =
    | Readonly<{ kind: 'item'; item: WorkItem }>
    | Readonly<{ kind: 'roster'; key: string; rows: readonly SessionAgentActivityRow[] }>;

/**
 * Background runs and in-session agents keep their roster menus, and consecutive roster items stay
 * grouped under one team line.
 */
function segmentWorkItems(
    items: readonly WorkItem[],
    rowByEntryId: ReadonlyMap<string, SessionAgentActivityRow>,
): readonly WorkStateSegment[] {
    const segments: WorkStateSegment[] = [];
    let rosterRows: SessionAgentActivityRow[] | null = null;
    for (const item of items) {
        const row = item.open.kind === 'agent_activity' ? rowByEntryId.get(item.open.entryId) : undefined;
        if (row) {
            if (!rosterRows) {
                rosterRows = [];
                segments.push({ kind: 'roster', key: `roster:${item.key}`, rows: rosterRows });
            }
            rosterRows.push(row);
            continue;
        }
        rosterRows = null;
        segments.push({ kind: 'item', item });
    }
    return segments;
}

/** Only rows exposed by the archive disclosure use names and facts from Session content. */
function ArchivedWorkRowDemand({ items, serverId }: Readonly<{ items: readonly WorkItem[]; serverId: string | null }>) {
    const presented = useLayoutPresentationActive();
    useWorkReportContentDemand(items, serverId, presented);
    return null;
}

export function readVisibleWorkItems(items: readonly WorkItem[], collapsedRows: number | null, expanded: boolean): readonly WorkItem[] {
    if (collapsedRows === null || expanded) return items;
    const shown = Math.max(collapsedRows, items.map(isWorkUnsettled).lastIndexOf(true) + 1);
    return items.length > shown ? items.slice(0, shown) : items;
}

/** Exported for the dev specimen, which mounts a state section with fixture rows. */
export const WorkStateSection = React.memo(function WorkStateSection(props: Readonly<{
    section: WorkStateSectionSpec;
    items: readonly WorkItem[];
    loading: boolean;
    loadArchivedRowContent?: boolean;
    titleTailStartByKey: ReadonlyMap<string, number>;
    roster: WorkRoster;
    /** One operation on everyone in it, beside its heading. */
    action?: React.ReactNode;
    disclosure?: Readonly<{ expanded: boolean; showAll: () => void }>;
}>) {
    const { section, items, roster } = props;
    const [localExpanded, setExpanded] = React.useState(false);
    const showAll = React.useCallback(() => setExpanded(true), []);
    return items.length > 0 || props.loading ? (
        <WorkSection
            testID={`session-work-state-${section.key}`}
            title={section.title()}
            count={items.length}
            countMode={section.countMode}
            loading={props.loading}
            action={props.action}
        >
            <WorkStateRows items={items} archived={section.key === 'archived'} loadArchivedRowContent={props.loadArchivedRowContent}
                titleTailStartByKey={props.titleTailStartByKey} roster={roster} collapsedRows={section.collapsedRows}
                expanded={props.disclosure?.expanded ?? localExpanded} onShowAll={props.disclosure?.showAll ?? showAll}
                testID={`session-work-state-${section.key}`} />
        </WorkSection>
    ) : null;
});

/** The rows of one group of work, each through its own row, and the way to those that are folded. */
export const WorkStateRows = React.memo(function WorkStateRows(props: Readonly<{
    items: readonly WorkItem[];
    archived?: boolean;
    loadArchivedRowContent?: boolean;
    titleTailStartByKey: ReadonlyMap<string, number>;
    roster: WorkRoster;
    collapsedRows: number | null;
    expanded: boolean;
    /** They stand beside pieces, so what is folded is named. */
    agentsAside?: boolean;
    onShowAll: () => void;
    testID: string;
}>) {
    const workTheme = useWorkTheme();
    const { collapsedRows, expanded, items, roster } = props;
    const visibleItems = React.useMemo(() => readVisibleWorkItems(items, collapsedRows, expanded), [items, collapsedRows, expanded]);
    const hiddenCount = items.length - visibleItems.length;
    const { rowByEntryId, sessionId: ownerId } = roster;
    const segments = React.useMemo(
        () => segmentWorkItems(visibleItems, rowByEntryId),
        [rowByEntryId, visibleItems],
    );
    const itemByEntryId = React.useMemo(() => new Map(items.flatMap(item => item.open.kind === 'agent_activity' ? [[item.open.entryId, item] as const] : [])), [items]);
    return (
        <>
            {props.loadArchivedRowContent ? <ArchivedWorkRowDemand items={visibleItems} serverId={roster.serverId} /> : null}
            {segments.map((segment) => (
                segment.kind === 'item' ? (
                    <WorkItemRow
                        key={segment.item.key}
                        item={segment.item}
                        titleTailStart={props.titleTailStartByKey.get(segment.item.key)}
                        trailingAccessory={props.archived && segment.item.open.kind === 'session' ? (
                            <WorkRowUnarchive sessionId={segment.item.open.sessionId} serverId={roster.serverId} title={segment.item.title} />
                        ) : undefined}
                        onOpen={roster.onOpenItem}
                        onShowInTranscript={roster.onShowItemInTranscript}
                    />
                ) : ownerId === null ? null : groupSessionSubagents(segment.rows).map((group) => (
                    <SessionSubagentGroup
                        key={`${segment.key}:${group.key}`}
                        sessionId={ownerId}
                        serverId={roster.serverId}
                        session={roster.session}
                        sessionAgentId={roster.sessionAgentId}
                        label={group.label}
                        rows={group.items}
                        workItemByEntryId={itemByEntryId}
                        activityPreviewById={roster.activityPreviewById}
                        originLabelById={roster.originLabelById}
                        onOpenPreview={roster.onOpenPreview}
                        readParentRunPress={roster.readParentRunPress}
                        readFullPress={roster.readFullPress}
                        onLaunchTeammate={roster.onLaunchTeammate}
                    />
                ))
            ))}
            {hiddenCount > 0 ? (
                <HappierWorkDisclosureLine
                    testID={`${props.testID}-more`}
                    label={props.agentsAside ? t('sessionWork.board.moreAgents', { count: hiddenCount }) : t('sessionWork.showMore', { count: hiddenCount })}
                    onPress={props.onShowAll}
                    theme={workTheme}
                    host={WORK_HOST}
                />
            ) : null}
        </>
    );
});

const EMPTY_ITEMS: readonly WorkItem[] = Object.freeze([]);

export function sectionHasRosterSegment(
    items: readonly WorkItem[],
    rowByEntryId: ReadonlyMap<string, SessionAgentActivityRow>,
): boolean {
    for (const item of items) {
        if (item.open.kind === 'agent_activity' && rowByEntryId.has(item.open.entryId)) return true;
    }
    return false;
}
