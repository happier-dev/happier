import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { readSessionCrewRowTitleV1, type SessionCrewRowV1, type SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { HappierWorkStatusWord, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { useOpenSessionAgents } from '@/components/sessions/agents/navigation/useOpenSessionAgents';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { useSessionSubagentMenu } from '@/components/sessions/agents/actions/useSessionSubagentMenu';
import { SessionCrewRowMark } from '@/components/sessions/agents/launch/SessionCrewRowMark';
import { resolveSessionAgentActivityPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item, type ItemProps } from '@/components/ui/lists/Item';
import { useSessionAgentActivity } from '@/hooks/session/useSessionAgentActivity';
import { useSessionRunListAnswered } from '@/hooks/session/useSessionRunningExecutionRuns';
import type { AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { SessionCrewTreeRow, SessionCrewTreeStart } from './projectSessionCrewTree';
import type { WorkItem } from './workProjection';
import { WorkFlatSheet, WorkSection } from './WorkSection';


/** Where a row sits in the tree: its depth and the elbow guide `Item` draws in its indent (UI SYSTEM 15:38 ruling). */
type TreePlace = Readonly<{ depth: number; continues: readonly boolean[]; last: boolean }>;

const MARK_SIZE = ICON_SIZE.sm;

function treeRowProps(place: TreePlace) {
    return place.depth === 0 ? {} : {
        treeGuide: { continues: place.continues, last: place.last },
    };
}

/** The place of the `index`th of `count` siblings under a row at `parent`. */
function childPlace(parent: TreePlace, index: number, count: number): TreePlace {
    return {
        depth: parent.depth + 1,
        continues: parent.depth === 0 ? [] : [...parent.continues, !parent.last],
        last: index === count - 1,
    };
}

const LEAD_PLACE: TreePlace = { depth: 0, continues: [], last: true };

/** A row's state word in the one work-status tone (amber when it needs you), as every Work row draws it. */
function StatusWord({ word, tone }: Readonly<{ word: string; tone: WorkItem['status']['tone'] }>) {
    const theme = useWorkTheme();
    return word ? <HappierWorkStatusWord tone={tone} numberOfLines={1} theme={theme} host={WORK_HOST}>{word}</HappierWorkStatusWord> : null;
}

/** A Subagent the open Session runs, as its roster holds it: what it does now and what its gestures do. */
export type CrewTreeRun = Readonly<{
    row: SessionAgentActivityRow;
    /** What it is doing now, in place of its job while it works. */
    activityPreview?: string;
    onPress: () => void;
    onOpenFull: () => void;
    onOpenAdvanced: (() => void) | null;
}>;

type CrewTreeControls = Readonly<{
    serverId: string;
    sessionId: string;
    /** The Agent of the Session these rows belong to, for work that names no Agent of its own. */
    leadAgentId?: string | null;
    /** Whether every report of this Session is read, so a Session row without a start is known to have none. */
    reportsRead: boolean;
    onOpenItem: (item: WorkItem) => void;
    readRun: (item: WorkItem) => CrewTreeRun | null;
    renderArchivedAction: (item: WorkItem) => React.ReactNode;
}>;

type EditRow = (row: SessionCrewRowV1) => void;

export function SessionCrewTree(props: CrewTreeControls & Readonly<{
    inner: readonly SessionCrewTreeRow[];
    roles: SessionRolesV1;
    title: string;
    presented: boolean;
    /** The lead's own state word, from the same Work status owner as every row. */
    leadStatus?: WorkItem['status'] | null;
    /** Opens a row that hasn't started, to change or remove it here. Only this session's own list offers it. */
    onEditRow?: EditRow;
    /** The tree's closing line: Update crew, when this session's rows changed (lab updateCrew:a). */
    footer?: React.ReactNode;
}>) {
    const started = props.inner.filter(branch => branch.starts.length > 0);
    const pending = useNotStarted(props.inner.filter(branch => branch.starts.length === 0), props);
    const [expanded, setExpanded] = React.useState(true);
    return (
        // Lab agentsPanel:a draws the Crew heading alone; Info says which Crew this is.
        <WorkSection testID="session-crew-tree" title={t('sessionWork.crewSetup.crew')} count={0}>
            <WorkFlatSheet>
            <ExpandableItem
                testID="session-crew-lead"
                expanded={expanded}
                onExpandedChange={setExpanded}
                header={({ headerProps }) => (
                    <Item {...headerProps} title={props.title} titleStyle={styles.name}
                        // A member's own tree starts at that member; only the Session that started the Crew leads it.
                        titleQualifier={props.roles.crew?.branchRowId === undefined ? t('crews.lead') : undefined}
                        treeHasChildren={expanded && started.length > 0}
                        icon={<AgentMarkGlyph agentId={props.leadAgentId ?? null} size={MARK_SIZE} />}
                        subtitle={props.roles.startedCrewRow?.job || undefined} density="compact"
                        rightElement={props.leadStatus ? <StatusWord word={props.leadStatus.word} tone={props.leadStatus.tone} /> : undefined} />
                )}
            >
                {expanded ? started.map((branch, index) => (
                    <CrewBranch key={branch.row.rowId} {...props} branch={branch} parentKey={null}
                        place={childPlace(LEAD_PLACE, index, started.length)} />
                )) : null}
            </ExpandableItem>
            {pending.length > 0 ? <CrewPendingRows rows={pending} serverId={props.serverId} place={LEAD_PLACE} onEditRow={props.onEditRow} /> : null}
            {props.footer}
            </WorkFlatSheet>
        </WorkSection>
    );
}

/**
 * Who has not started. Sessions are known by their relation, once every report is read; whether a Subagent ran is
 * known only from its Session's Run list. Until each answers nothing is claimed about it.
 */
function useNotStarted(rows: readonly SessionCrewTreeRow[], address: Readonly<{ sessionId: string; serverId: string; reportsRead: boolean; enabled?: boolean }>) {
    const listAnswered = useSessionRunListAnswered({ sessionId: address.sessionId, serverId: address.serverId, enabled: address.enabled ?? true });
    return rows.filter(({ row }) => row.as === 'session' ? address.reportsRead : listAnswered);
}

/** "Writer and Scout haven't started": one sentence at the tree's edge, opening to their rows. */
function CrewPendingRows({ rows, serverId, place, onEditRow }: Readonly<{ rows: readonly SessionCrewTreeRow[]; serverId: string; place: TreePlace; onEditRow?: EditRow }>) {
    const [expanded, setExpanded] = React.useState(false);
    const sentence = t('sessionWork.crewSetup.pending', {
        names: joinList(rows.map(({ row }) => readSessionCrewRowTitleV1(row))),
    });
    return (
        <ExpandableItem
            testID="session-crew-pending"
            expanded={expanded}
            onExpandedChange={setExpanded}
            header={({ headerProps }) => <Item {...headerProps} {...treeRowProps(place)} title={sentence} density="compact" />}
        >
            {expanded ? rows.map(({ row, children }, index) => {
                const own = childPlace(place, index, rows.length);
                return (
                    <React.Fragment key={row.rowId}>
                        <Item {...treeRowProps(own)} testID={`session-crew-pending-row:${row.rowId}`} title={readSessionCrewRowTitleV1(row)} titleStyle={styles.name} subtitle={row.job || undefined} density="compact"
                            icon={<SessionCrewRowMark row={row} serverId={serverId} size={MARK_SIZE} />}
                            onPress={onEditRow ? () => onEditRow(row) : undefined} />
                        {children.length > 0 ? <CrewPendingRows rows={children} serverId={serverId} place={childPlace(own, 0, 1)} onEditRow={onEditRow} /> : null}
                    </React.Fragment>
                );
            }) : null}
        </ExpandableItem>
    );
}

function CrewBranch(props: CrewTreeControls & Readonly<{
    branch: SessionCrewTreeRow;
    parentKey: string | null;
    presented: boolean;
    place: TreePlace;
}>) {
    const starts = props.branch.starts.filter(({ item }) => item.parentKey === props.parentKey);
    return starts.map((start, index) => (
        <CrewStart key={start.item.key} {...props} start={start}
            place={starts.length === 1 ? props.place : { ...props.place, last: props.place.last && index === starts.length - 1 }} />
    ));
}

function CrewStart(props: CrewTreeControls & Readonly<{
    branch: SessionCrewTreeRow;
    start: SessionCrewTreeStart;
    presented: boolean;
    place: TreePlace;
}>) {
    const { item, statusOnly } = props.start;
    const { row, children } = props.branch;
    const title = readSessionCrewRowTitleV1(row);
    const job = row.job;
    const [expanded, setExpanded] = React.useState(false);
    const started = children.filter(child => child.starts.some(start => start.item.parentKey === item.key));
    const pending = children.filter(child => !started.includes(child));
    const run = item.open.kind === 'agent_activity' ? props.readRun(item) : null;
    const header = {
        title, titleStyle: styles.name, subtitle: job || undefined, density: 'compact' as const,
        icon: <AgentMarkGlyph agentId={item.agentId ?? (run ? resolveSessionAgentActivityPresentation({ ...run.row, sessionAgentId: props.leadAgentId }).agentId : null)} size={MARK_SIZE} />,
        // "Builder › 2": what this row started, seen without opening it (lab agentsPanel:a).
        titleMeta: started.length > 0 ? t('crews.childCount', { count: started.length }) : undefined,
        ...treeRowProps(props.place),
    };
    const status = <StatusWord word={item.status.word} tone={item.status.tone} />;
    if (item.open.kind !== 'session') {
        return !statusOnly ? run ? <CrewRunRow {...header} run={run} sessionId={props.sessionId} serverId={props.serverId} rightElement={status} />
            : <Item {...header} rightElement={status} onPress={() => props.onOpenItem(item)} />
            : <Item {...header} rightElement={status} testID={`session-crew-status:${item.key}`} />;
    }
    const sessionId = item.open.sessionId;
    if (item.status.state === 'archived') {
        return <Item {...header} rightElement={props.renderArchivedAction(item)} rightElementOutsidePressable onPress={() => props.onOpenItem(item)} />;
    }
    return (
        <ExpandableItem
            testID={`session-crew-branch:${item.key}`}
            expanded={expanded}
            onExpandedChange={setExpanded}
            header={({ headerProps }) => (
                <Item
                    {...headerProps}
                    {...header}
                    testID={statusOnly ? `session-crew-status:${item.key}` : `session-crew-open:${item.key}`}
                    rightElementOutsidePressable={expanded && !statusOnly}
                    rightElement={expanded && !statusOnly ? (
                        <IconButton
                            testID={`session-crew-open-session:${item.key}`}
                            iconName="arrow-square-out"
                            variant="plain"
                            accessibilityLabel={t('common.open')}
                            onPress={() => props.onOpenItem(item)}
                        />
                    ) : <View style={styles.end}>{status}<DisclosureCaret expanded={expanded} /></View>}
                />
            )}
        >
            {expanded ? <>
                {started.map((branch, index) => <CrewBranch key={branch.row.rowId} {...props} branch={branch} parentKey={item.key}
                    place={childPlace(props.place, index, started.length + (props.presented ? 1 : 0))} />)}
                {props.presented ? <CrewBranchActivity sessionId={sessionId} agentId={item.agentId} serverId={props.serverId} reportsRead={props.reportsRead} pending={pending}
                    place={props.place} before={started.length} /> : null}
            </> : null}
        </ExpandableItem>
    );
}

/** The tree's row over a running or finished Subagent, with the roster row's own operations. */
function CrewRunRow({ run, sessionId, serverId, ...header }: Readonly<{ run: CrewTreeRun; sessionId: string; serverId: string }>
    & Pick<ItemProps, 'title' | 'titleStyle' | 'subtitle' | 'density' | 'icon' | 'treeGuide' | 'rightElement'>) {
    const { subagent } = run.row;
    const { anchorRef, gestures, menu } = useSessionSubagentMenu({ sessionId, serverId, subagent, onOpenFull: run.onOpenFull, onOpenAdvanced: run.onOpenAdvanced });
    return <>
        <View ref={anchorRef} collapsable={false}>
            <Item {...header} {...gestures} testID={`session-subagent-row:${subagent.id}`} subtitle={run.activityPreview ?? header.subtitle} onPress={run.onPress} />
        </View>
        {menu}
    </>;
}

/** Only an opened branch mounts the narrow owner. The Work pane already owns the lead's activity. */
function CrewBranchActivity(props: Readonly<{
    sessionId: string; agentId: string | null; serverId: string; reportsRead: boolean; pending: readonly SessionCrewTreeRow[];
    /** The opened row's place, and how many of its children were drawn above these. */
    place: TreePlace; before: number;
}>) {
    const { sessionId, serverId, pending } = props;
    const session = useSessionViewShellSession(sessionId, serverId);
    const activity = useSessionAgentActivity({ sessionId, serverId, session });
    const open = useOpenSessionAgents({ target: { sessionId, serverId } });
    const pendingById = new Map(pending.map(node => [node.row.rowId, node]));
    const started = new Set<string>();
    for (const entry of activity.entries) {
        const node = entry.crewRowId === undefined ? undefined : pendingById.get(entry.crewRowId);
        if (node?.row.as === 'subagent') started.add(node.row.rowId);
    }
    const unstarted = useNotStarted(pending.filter(node => !started.has(node.row.rowId)),
        { sessionId, serverId, reportsRead: props.reportsRead, enabled: session !== null && session.metadataProjection !== 'displayOnly' });
    const count = props.before + activity.entries.length + (unstarted.length > 0 ? 1 : 0);
    const rows = activity.entries.map((entry: AgentActivityEntry, index) => {
        const node = entry.crewRowId === undefined ? undefined : pendingById.get(entry.crewRowId);
        const authored = node?.row.as === 'subagent' ? node.row : undefined;
        const row = resolveSessionAgentActivityPresentation({ entry, subagent: activity.readSubagentForEntry(entry.id), sessionAgentId: props.agentId });
        return <Item key={entry.id} testID={`session-crew-activity:${entry.id}`} {...treeRowProps(childPlace(props.place, props.before + index, count))}
            title={authored ? readSessionCrewRowTitleV1(authored) : row.title} titleStyle={styles.name}
            icon={<AgentMarkGlyph agentId={row.agentId} iconName={row.iconName} size={MARK_SIZE} />}
            subtitle={authored?.job || joinHappierFacts(...row.facts)}
            rightElement={<StatusWord word={row.attention?.label ?? row.statusLabel} tone={row.statusTone} />}
            density="compact" onPress={row.attention ? undefined : open} />;
    });
    return <>{rows}{unstarted.length > 0 ? <CrewPendingRows rows={unstarted} serverId={serverId}
        place={childPlace(props.place, count - 1, count)} /> : null}</>;
}

const styles = StyleSheet.create(theme => ({
    // Beside facts a label steps back; here the label is the member, and the sentence about who has not started is not.
    name: { color: theme.colors.text.primary },
    end: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
}));
