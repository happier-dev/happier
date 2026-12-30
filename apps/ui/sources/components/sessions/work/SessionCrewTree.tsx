import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readSessionCrewRowTitleV1, type SessionCrewRosterV1, type SessionCrewRowV1, type SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { HappierWorkStatusWord, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { resolveSessionSubagentFullRoute } from '@/components/sessions/agents/navigation/resolveSessionSubagentFullRoute';
import { useOpenSessionAgents } from '@/components/sessions/agents/navigation/useOpenSessionAgents';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { SessionSubagentRow, type ReadParentRunPress } from '@/components/sessions/agents/list/SessionSubagentRow';
import { useSessionSubagentMenu } from '@/components/sessions/agents/actions/useSessionSubagentMenu';
import { SessionCrewRowMark } from '@/components/sessions/agents/launch/SessionCrewRowMark';
import { resolveSessionAgentActivityPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item, type ItemProps } from '@/components/ui/lists/Item';
import { useProjectCrewReferences, type CrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { useSessionAgentActivity } from '@/hooks/session/useSessionAgentActivity';
import { useSessionRunListAnswered } from '@/hooks/session/useSessionRunningExecutionRuns';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/store/hooks';
import type { AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { CrewRowProblem } from '@/components/settings/crews/CrewRosterRow';
import { acceptsCrewChildren } from '@/components/settings/crews/crewRows';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { isWorkflowTriggerSetAttachedToSession } from '@/sync/domains/workflows/workflowTriggerSession';
import { t } from '@/text';
import { sessionCrewName } from '@/utils/sessions/sessionCrewNames';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinList } from '@/utils/text/joinList';

import { SessionCrewRowAccount, type CrewRowAccountMissing } from './SessionCrewRowAccount';
import { useSessionCrewSourcePresentation } from './SessionCrewSetupRow';
import { SessionCrewStandstillLine, SessionCrewStopAll } from './SessionCrewStopAll';
import { useSessionCrewRowStart } from './useSessionCrewRowStart';
import type { SessionCrewTreeRow, SessionCrewTreeStart } from './projectSessionCrewTree';
import { hasSessionWorkEvent, useSessionWorkSources } from './sessionWorkSources';
import type { WorkItem, WorkStateGroups } from './workProjection';
import { useWorkHelperPause } from './WorkHelperPause';
import { useWorkRowDraft, WorkRowDraft } from './WorkRowDraft';
import { WorkRowEnd } from './WorkRowEnd';
import { WorkRowPieces } from './WorkRowPieces';
import { canChooseWorkItem } from './workBoardEntries';
import { WorkRowChoice } from './WorkRowChoice';
import { describeWorkStopState, useWorkStopView, WorkStopLine } from './WorkStopLine';
import { WorkFlatSheet, WorkSection } from './WorkSection';
import { describeGoOnFailure, useWorkStops, type WorkStopView } from './workStops';

/** Where a row sits in the tree: its depth and the elbow guide `Item` draws in its indent (UI SYSTEM 15:38 ruling). */
type TreePlace = Readonly<{ depth: number; continues: readonly boolean[]; last: boolean }>;

const MARK_SIZE = ICON_SIZE.sm;
const NOTHING_READ: StorageSubscriptionScope = Object.freeze({});
/** The check over a mark: where it stands at the first level, how far each level goes in, and the height of a row's own two lines. */
const CHECK_INSET = 14;
const TREE_STEP = 24;
const CHECK_LINE = 46;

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

const NO_STARTERS: readonly SessionCrewRowV1[] = [];
const NO_EDITS: ListEdits = {};
const LEAD_PLACE: TreePlace = { depth: 0, continues: [], last: true };

/** A row's state word in the one work-status tone (amber when it needs you), as every Work row draws it. */
function StatusWord({ word, tone }: Readonly<{ word: string; tone: WorkItem['status']['tone'] }>) {
    const theme = useWorkTheme();
    return word ? <HappierWorkStatusWord tone={tone} numberOfLines={1} theme={theme} host={WORK_HOST}>{word}</HappierWorkStatusWord> : null;
}

/** Working states a word tells better than the ring: nothing moves in them. */
const HELD_STATES: ReadonlySet<string> = new Set(['waiting', 'queued', 'stopping', 'starting']);

/**
 * How a row of the Crew stands, at one look: the ring while it works, a check once it is done, a square when it was
 * stopped. What needs the person, went wrong or waits says so in its word.
 */
function CrewRowSign({ status, settled, paused, testID }: Readonly<{ status: WorkItem['status']; settled?: boolean; paused?: boolean; testID: string }>) {
    const { theme } = useUnistyles();
    const icon = status.tone !== 'neutral' ? null
        : paused && status.bucket !== 'working' ? { name: 'pause' as const, color: theme.colors.text.secondary }
        : status.state === 'stopped' || status.state === 'cancelled' ? { name: 'stop' as const, color: theme.colors.text.secondary }
            : settled || status.bucket === 'finished' ? { name: 'check-circle' as const, color: theme.colors.state.success.foreground } : null;
    if (icon) return <Icon testID={testID} name={icon.name} size={ICON_SIZE.xs} color={icon.color} accessibilityLabel={status.word} />;
    if (status.tone === 'neutral' && status.bucket === 'working' && !HELD_STATES.has(status.state)) {
        return <View testID={testID} accessible accessibilityLabel={status.word}><WorkStatusRowMark status={status} testIDSuffix={testID} /></View>;
    }
    return <StatusWord word={status.word} tone={status.tone} />;
}

/** What it does now, in place of its job. A stopped one does nothing. */
function readCrewRowLine(item: WorkItem, job: string | undefined): string | undefined {
    if (item.status.state === 'stopped') return undefined;
    if (item.steps) return t('stepIn.step', item.steps);
    return joinHappierFacts(...item.facts.filter(fact => fact !== item.place)) || job || undefined;
}

/** Under a row: its pieces, and what its Stop left to do. */
function CrewRowBelow({ item, name, stopView, pause, draft }: Readonly<{ item: WorkItem; name: string; stopView: WorkStopView | null; pause: React.ReactNode; draft: React.ReactNode }>) {
    const { goOn, goOnOutcomes, standstill, stoppedHelpers } = useWorkStops();
    const pieces = <WorkRowPieces itemKey={item.key} inset={false} still={item.status.state === 'stopped' || stopView?.kind === 'no_answer'} />;
    if (stopView?.kind === 'no_answer' || stopView?.kind === 'refused') {
        return <WorkStopLine item={item} name={name} view={stopView} inset={false}>{pieces}</WorkStopLine>;
    }
    // While everything stands still the heading goes on with everyone.
    const goesOnAlone = standstill?.standsStill !== true && stoppedHelpers.some(helper => helper.key === item.key);
    const failure = goesOnAlone ? describeGoOnFailure(goOnOutcomes.get(item.key)) : null;
    return <View style={styles.below}>
        {pieces}
        {pause}
        {failure ? <Text variant="meta" style={styles.failure}>{failure}</Text> : null}
        {goesOnAlone ? <RoundButton testID={`session-crew-go-on:${item.key}`} size="small" display="secondary" title={t('stepIn.goOn', { name })}
            onPress={() => fireAndForget(goOn([item.key]), { tag: 'SessionCrewTree.goOn' })} /> : null}
        {draft}
    </View>;
}

/** A Subagent the open Session runs, as its roster holds it: what it does now and what its gestures do. */
export type CrewTreeRun = Readonly<{
    row: SessionAgentActivityRow;
    /** What it is doing now, in place of its job while it works. */
    activityPreview?: string;
    onPress: () => void;
    readParentRunPress?: ReadParentRunPress;
    onOpenFull: (() => void) | null;
}>;

type CrewTreeControls = Readonly<{
    serverId: string;
    sessionId: string;
    /** The Agent of the Session these rows belong to, for work that names no Agent of its own. */
    leadAgentId?: string | null;
    /** Whether every report of this Session is read, so a Session row without a start is known to have none. */
    reportsRead: boolean;
    onOpenItem: (item: WorkItem) => void;
    /** Leads to the question a helper waits with; its open button still opens the helper. */
    onPressWaiting: (item: WorkItem) => void;
    readRun: (item: WorkItem) => CrewTreeRun | null;
    renderArchivedAction: (item: WorkItem) => React.ReactNode;
    /** Opens a row that hasn't started, to change or remove it here. Only its own Session's list offers it. */
    onEditRow?: (row: SessionCrewRowV1, member?: CrewMemberList) => void;
    /** Adds a row beneath someone in the tree. */
    onAddRow?: (as: SessionCrewRowV1['as'], place: Readonly<{ under: CrewRowPlace; member?: CrewMemberList }>) => void;
}>;

/** A started member whose own list holds the rows of its branch. */
export type CrewMemberList = Readonly<{ sessionId: string; roster: SessionCrewRosterV1 }>;
/** Whom a new row stands under; without a `rowId` that is the Session whose list takes it. */
export type CrewRowPlace = Readonly<{ name: string; rowId?: string }>;
/** One list's own gestures: this Session's, or a started member's. */
type ListEdits = Readonly<{
    onEditRow?: (row: SessionCrewRowV1) => void;
    onAddRow?: (as: SessionCrewRowV1['as'], under: CrewRowPlace) => void;
}>;

const ACCOUNT_AUTOMATIONS = { scope: 'account_all' } as const;

/** How many Automations are on for each started member: one read of the Account's own, never one for each row. */
function useMemberAutomationCount(demanded: boolean): (sessionId: string) => number {
    const { sets } = useWorkflowTriggerSets(demanded ? ACCOUNT_AUTOMATIONS : null, useSessionViewerSourceAccountLifetime(), { demanded });
    return React.useCallback(sessionId => sets.reduce((count, set) => set.enabled && isWorkflowTriggerSetAttachedToSession(set, sessionId)
        ? count + set.triggers.filter(trigger => trigger.enabled).length : count, 0), [sets]);
}

function automationFact(count: number) {
    return count > 0 ? t('crews.automationCount', { count }) : undefined;
}

/** Every row of the drawn tree that nobody started: the ones whose Crew can still be missing. */
function unstartedRows(branches: readonly SessionCrewTreeRow[]): readonly SessionCrewRowV1[] {
    return branches.flatMap(({ row, starts, children }) => starts.length === 0
        ? [row, ...unstartedRows(children)] : starts.flatMap(start => unstartedRows(start.children)));
}

/** "+" on someone in the tree: a Session or a Subagent beneath them (plan F11). */
function CrewAddUnder({ under, testID, onAdd }: Readonly<{ under: CrewRowPlace; testID: string; onAdd: NonNullable<ListEdits['onAddRow']> }>) {
    const [open, setOpen] = React.useState(false);
    return <DropdownMenu open={open} onOpenChange={setOpen} matchTriggerWidth={false} selectedId={null}
        items={[{ id: 'session', title: t('crews.addSession') }, { id: 'subagent', title: t('crews.addSubagent') }]}
        onSelect={id => { setOpen(false); onAdd(id === 'session' ? 'session' : 'subagent', under); }}
        trigger={({ toggle }) => <IconButton testID={testID} iconName="plus" variant="plain"
            accessibilityLabel={t('crews.addUnder', { name: under.name })} onPress={toggle} />} />;
}

export function SessionCrewTree(props: CrewTreeControls & Readonly<{
    inner: readonly SessionCrewTreeRow[];
    /** Everything this Session leads, by state: what its one stop ends. */
    groups: WorkStateGroups;
    roles: SessionRolesV1;
    title: string;
    presented: boolean;
    /** The lead's own state word, from the same Work status owner as every row. */
    leadStatus?: WorkItem['status'] | null;
    /** The member the person just tried to start without an account of their own. */
    accountMissing?: CrewRowAccountMissing;
    /** The tree's closing line: Update crew, when this session's rows changed (lab updateCrew:a). */
    footer?: React.ReactNode;
}>) {
    const leadAgentTargetKey = useSessionSelector(props.sessionId, props.serverId, readCrewStartingAgentTargetKey);
    const crewIds = [...new Set(unstartedRows(props.inner).flatMap(row => row.setup?.kind === 'crew' ? [row.setup.crewId] : []))];
    const resolution = useServerCredentialAccountScopeResolution(props.presented && crewIds.length > 0 ? props.serverId : null);
    const crewReferences = useProjectCrewReferences(resolution.kind === 'bound' ? resolution.scope : null, crewIds);
    const started = props.inner.filter(branch => branch.starts.length > 0);
    const notStarted = useNotStarted(props.inner.filter(branch => branch.starts.length === 0), props);
    const wentOver = useWorkWentOver(props, notStarted.length > 0);
    const pending = wentOver ? [] : notStarted;
    const automationCount = useMemberAutomationCount(props.presented && started.some(branch => branch.row.as === 'session'));
    const { onAddRow } = props;
    const [expanded, setExpanded] = React.useState(true);
    const { crew, title: listTitle, provenance } = useSessionCrewSourcePresentation(props.roles, props.sessionId, props.serverId);
    // A member's own tree starts at that member; only the Session that started the Crew leads it.
    const leadsCrew = props.roles.crew?.branchRowId === undefined;
    return (
        // Lab agentsPanel:a draws a Crew's heading alone, and Info says which Crew it is; any other list says where it comes from.
        <WorkSection testID="session-crew-tree" title={listTitle} count={crew ? 0 : provenance ?? 0}
            action={<SessionCrewStopAll sessionId={props.sessionId} serverId={props.serverId} title={props.title} leadsCrew={leadsCrew} inner={props.inner} groups={props.groups} leadStatus={props.leadStatus} />}>
            <SessionCrewStandstillLine />
            <WorkFlatSheet>
            <ExpandableItem
                testID="session-crew-lead"
                expanded={expanded}
                onExpandedChange={setExpanded}
                header={({ headerProps }) => (
                    <Item {...headerProps} title={props.title} titleStyle={styles.name}
                        titleQualifier={leadsCrew && props.title !== t('crews.lead') ? t('crews.lead') : undefined}
                        titleQualifierWhole
                        treeHasChildren={expanded && started.length > 0}
                        icon={<AgentMarkGlyph agentId={props.leadAgentId ?? null} size={MARK_SIZE} />}
                        subtitle={props.leadStatus?.state === 'stopped' ? undefined : props.roles.startedCrewRow?.job || undefined} density="compact"
                        // Its chat stands beside this list and shows that it works.
                        rightElement={props.leadStatus && (props.leadStatus.bucket !== 'working' || props.leadStatus.tone !== 'neutral')
                            ? <CrewRowSign testID="session-crew-lead-sign" status={props.leadStatus} /> : undefined} />
                )}
            >
                {expanded ? started.map((branch, index) => (
                    <CrewBranch key={branch.row.rowId} {...props} branch={branch} crewReferences={crewReferences} automationCount={automationCount} crewName={crew}
                        place={childPlace(LEAD_PLACE, index, started.length)} />
                )) : null}
            </ExpandableItem>
            {pending.length > 0 ? <CrewPendingRows rows={pending} serverId={props.serverId} place={LEAD_PLACE} sessionAgentId={props.leadAgentId ?? null} sessionAgentTargetKey={leadAgentTargetKey} crewReferences={crewReferences}
                source={crew ? { name: crew, provenance } : undefined}
                accountMissing={props.accountMissing} onEditRow={props.onEditRow} onAddRow={onAddRow && ((as, under) => onAddRow(as, { under }))} /> : null}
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

/**
 * Another lead took this work over, as the line in this chat says, and nobody is led from here any more. Who has
 * started since is only known at the new lead, so nothing is claimed here.
 */
function useWorkWentOver({ sessionId, serverId, groups }: Readonly<{ sessionId: string; serverId: string; groups: WorkStateGroups }>, asked: boolean): boolean {
    const reads = asked && ![...groups.needsYou, ...groups.working, ...groups.recent].some(item => item.kind === 'session');
    const scope = React.useMemo<StorageSubscriptionScope>(() => reads ? { sessions: [sessionId], sessionMessages: [sessionId] } : NOTHING_READ, [reads, sessionId]);
    const messageIds = useStorage(state => reads
        ? readStoredSessionTranscriptForAddress(state, normalizeSessionAddress(serverId, sessionId))?.messageIdsOldestFirst : undefined, scope);
    return React.useMemo(() => {
        const transcript = messageIds && readStoredSessionTranscriptForAddress(getStorage().getState(), normalizeSessionAddress(serverId, sessionId));
        return transcript ? hasSessionWorkEvent(messageIds, transcript.messagesById, event => event.kind === 'lead_changed') : false;
    }, [messageIds, serverId, sessionId]);
}

function readCrewStartingAgentTargetKey(session: Session | null): string | null {
    if (!session) return null;
    const target = resolveAgentExecutionTargetFromSessionMetadata(readSessionOwnerMetadataView(session));
    return target ? buildBackendTargetKeyV2(target) : null;
}

/** "Writer and Scout haven't started": one sentence at the tree's edge with the Crew they come from, opening to their rows. */
function CrewPendingRows({ rows, starters = NO_STARTERS, source, ...shared }: ListEdits & Readonly<{
    rows: readonly SessionCrewTreeRow[]; serverId: string; place: TreePlace; crewReferences: CrewReferences;
    /** The named Crew these rows come from, and where its list was changed since. */
    source?: Readonly<{ name: string; provenance?: string }>;
    accountMissing?: CrewRowAccountMissing;
    /** The Agent of the Session that starts them, and the rows between it and these, nearest first. */
    sessionAgentId: string | null; sessionAgentTargetKey: string | null; starters?: readonly SessionCrewRowV1[];
}>) {
    const { place, accountMissing } = shared;
    const [expanded, setExpanded] = React.useState(false);
    // A start that was just refused shows its row, and what to do there.
    const refusedHere = rows.some(({ row }) => row.rowId === accountMissing?.rowId);
    React.useEffect(() => { if (refusedHere) setExpanded(true); }, [refusedHere]);
    const sentence = t('sessionWork.crewSetup.pending', {
        names: joinList(rows.map(({ row }) => readSessionCrewRowTitleV1(row))),
    });
    return (
        <ExpandableItem
            testID="session-crew-pending"
            expanded={expanded}
            onExpandedChange={setExpanded}
            header={({ headerProps }) => <Item {...headerProps} {...treeRowProps(place)} title={sentence} density="compact"
                subtitle={source && joinHappierFacts(t('sessionWork.crewSetup.fromNamed', { name: source.name }), source.provenance)} />}
        >
            {expanded ? rows.map(({ row, children }, index) => {
                const own = childPlace(place, index, rows.length);
                return (
                    <React.Fragment key={row.rowId}>
                        <CrewPendingRow {...shared} row={row} starters={starters} place={own} />
                        {children.length > 0 ? <CrewPendingRows {...shared} rows={children} starters={[row, ...starters]} place={childPlace(own, 0, 1)} /> : null}
                    </React.Fragment>
                );
            }) : null}
        </ExpandableItem>
    );
}

/** Someone who has not started: what they are for, and why they can't start when their Role or Setup is gone. */
function CrewPendingRow({ row, starters, serverId, sessionAgentId, sessionAgentTargetKey, place, onEditRow, onAddRow, crewReferences, accountMissing }: ListEdits & Readonly<{
    row: SessionCrewRowV1; starters: readonly SessionCrewRowV1[]; serverId: string; sessionAgentId: string | null; sessionAgentTargetKey: string | null; place: TreePlace; crewReferences: CrewReferences;
    accountMissing?: CrewRowAccountMissing;
}>) {
    const { problem, automationCount } = useSessionCrewRowStart(row, starters, serverId, sessionAgentTargetKey, crewReferences);
    const edit = onEditRow ? () => onEditRow(row) : undefined;
    const testID = `session-crew-pending-row:${row.rowId}`;
    const title = readSessionCrewRowTitleV1(row);
    return <Item {...treeRowProps(place)} testID={testID} title={title} titleMeta={automationFact(automationCount)} titleStyle={styles.name} subtitle={row.job || undefined} density="compact"
        icon={<SessionCrewRowMark row={row} starters={starters} serverId={serverId} sessionAgentId={sessionAgentId} size={MARK_SIZE} />}
        bottomElement={problem ? <CrewRowProblem testID={`${testID}.problem`} text={problem.text}
            action={edit ? { label: problem.fix, onPress: edit } : undefined} />
            : accountMissing?.rowId === row.rowId ? <SessionCrewRowAccount testID={`${testID}.account`} missing={accountMissing} serverId={serverId} /> : undefined}
        bottomElementInset="text" bottomElementOutsidePressable
        rightElement={onAddRow && acceptsCrewChildren(row) ? <CrewAddUnder testID={`${testID}.add`} under={{ name: title, rowId: row.rowId }} onAdd={onAddRow} /> : undefined}
        rightElementOutsidePressable
        onPress={edit} />;
}

type CrewBranchControls = CrewTreeControls & Readonly<{ crewReferences: CrewReferences; automationCount: (sessionId: string) => number;
    /** The named Crew the rows around this one come from. */
    crewName?: string;
}>;

function CrewBranch(props: CrewBranchControls & Readonly<{
    branch: SessionCrewTreeRow;
    presented: boolean;
    place: TreePlace;
}>) {
    const { starts } = props.branch;
    return starts.map((start, index) => (
        <CrewStart key={start.item.key} {...props} start={start}
            place={starts.length === 1 ? props.place : { ...props.place, last: props.place.last && index === starts.length - 1 }} />
    ));
}

function CrewStart(props: CrewBranchControls & Readonly<{
    branch: SessionCrewTreeRow;
    start: SessionCrewTreeStart;
    presented: boolean;
    place: TreePlace;
}>) {
    const { item, waiting, runHelpers, children, roster } = props.start;
    const { row } = props.branch;
    const title = readSessionCrewRowTitleV1(row);
    const job = row.job;
    const [expanded, setExpanded] = React.useState(false);
    const started = children.filter(child => child.starts.length > 0);
    const pending = children.filter(child => !started.includes(child));
    const run = item.open.kind === 'agent_activity' ? props.readRun(item) : null;
    const stopView = useWorkStopView(item);
    const { standstill, stoppedHelpers } = useWorkStops();
    const pieces = useSessionWorkSources()?.projection.piecesByWorkerKey.get(item.key);
    const pieceCount = pieces?.length ?? 0;
    const allDone = item.settled === true && pieceCount > 1 && pieces!.every(piece => piece.group === 'done');
    const helperPause = useWorkHelperPause(item, { name: title, onOpen: () => props.onOpenItem(item), inset: false });
    const draft = useWorkRowDraft(item);
    const shownPause = item.status.state !== 'stopped' && !stopView && helperPause.paused;
    const hasBelow = pieceCount > 1 || helperPause.line !== null || draft !== '' || stopView?.kind === 'no_answer' || stopView?.kind === 'refused'
        || (standstill?.standsStill !== true && stoppedHelpers.some(helper => helper.key === item.key));
    const header = {
        title, titleStyle: styles.name, subtitle: shownPause ? helperPause.text ?? undefined
            : allDone ? t('stepIn.allDone', { count: pieceCount }) : readCrewRowLine(item, job), density: 'compact' as const,
        icon: <AgentMarkGlyph agentId={item.agentId ?? (run ? resolveSessionAgentActivityPresentation({ ...run.row, sessionAgentId: props.leadAgentId }).agentId : null)} size={MARK_SIZE} />,
        // "Builder › 2": what this row started, seen without opening it (lab agentsPanel:a), and the Automations on it.
        // Beside a longer word the name keeps its place first.
        titleQualifierWhole: !shownPause,
        titleQualifier: joinHappierFacts(shownPause ? t('stayInCharge.newPaused') : item.place ? t('stepIn.onComputer', { name: item.place }) : undefined,
            started.length > 0 ? t('crews.childCount', { count: started.length }) : undefined,
            item.open.kind === 'session' && item.status.state !== 'archived' ? automationFact(props.automationCount(item.open.sessionId)) : undefined) || undefined,
        ...treeRowProps(props.place),
        ...(hasBelow ? {
            bottomElement: <CrewRowBelow item={item} name={title} stopView={stopView} pause={item.status.state === 'stopped' ? null : helperPause.line}
                draft={draft ? <WorkRowDraft itemKey={item.key} words={draft} onOpen={() => props.onOpenItem(item)} /> : null} />,
            bottomElementInset: 'text' as const, bottomElementOutsidePressable: true,
        } : {}),
    };
    const status = stopView ? <StatusWord {...describeWorkStopState(stopView)} />
        : <CrewRowSign testID={`session-crew-sign:${item.key}`} status={item.status} settled={item.settled} paused={shownPause} />;
    const end = <WorkRowEnd item={item} name={title} onOpen={() => props.onOpenItem(item)} actions={helperPause.actions} />;
    /** The row with its check over the mark; while "Choose several" is on, a press chooses. */
    const choosable = (draw: (own: typeof header & { selected: boolean }, choose: (() => void) | undefined) => React.ReactNode) => (
        <WorkRowChoice itemKey={item.key} name={title} canChoose={canChooseWorkItem(item)} inset={CHECK_INSET + props.place.depth * TREE_STEP} line={hasBelow ? CHECK_LINE : undefined}>
            {row => draw({ ...header, selected: row.chosen, icon: row.shown ? <View style={styles.noMark} /> : header.icon }, row.choose)}
        </WorkRowChoice>
    );
    if (item.open.kind !== 'session') {
        return <>
            {choosable((own, choose) => waiting ? <Item {...own} rightElement={<View style={styles.end}>{status}{end}</View>} rightElementOutsidePressable testID={`session-crew-status:${item.key}`} onPress={choose ?? (() => props.onPressWaiting(item))} />
                : run ? <CrewRunRow {...own} run={run} choose={choose} sessionId={props.sessionId} serverId={props.serverId} rightElement={status} />
                    : <Item {...own} rightElement={<View style={styles.end}>{status}{end}</View>} rightElementOutsidePressable onPress={choose ?? (() => props.onOpenItem(item))} />)}
            {runHelpers?.map(helper => {
                const child = props.readRun(helper);
                return child ? <SessionSubagentRow key={helper.key}
                    sessionId={props.sessionId} serverId={props.serverId} sessionAgentId={props.leadAgentId}
                    level={props.place.depth + 1} row={child.row} activityPreview={child.activityPreview}
                    readParentRunPress={child.readParentRunPress}
                    onPress={child.onPress} onOpenFull={child.onOpenFull} /> : null;
            })}
        </>;
    }
    const sessionId = item.open.sessionId;
    if (item.status.state === 'archived') {
        return <Item {...header} rightElement={props.renderArchivedAction(item)} rightElementOutsidePressable onPress={() => props.onOpenItem(item)} />;
    }
    const { onEditRow, onAddRow } = props;
    const member = roster && { sessionId, roster };
    const edits: ListEdits = member ? {
        onEditRow: onEditRow && (pendingRow => onEditRow(pendingRow, member)),
        onAddRow: onAddRow && ((as, under) => onAddRow(as, { under, member })),
    } : NO_EDITS;
    // A member's branch says its Crew where that is another than this list's.
    const memberCrew = member ? sessionCrewName({ crew: member.roster }) : undefined;
    const source = memberCrew && memberCrew !== props.crewName ? { name: memberCrew } : undefined;
    return (
        <ExpandableItem
            testID={`session-crew-branch:${item.key}`}
            expanded={expanded}
            onExpandedChange={setExpanded}
            header={({ headerProps }) => choosable((own, choose) => (
                <Item
                    {...headerProps}
                    {...own}
                    {...(choose ? { onPress: choose } : {})}
                    testID={waiting ? `session-crew-status:${item.key}` : `session-crew-open:${item.key}`}
                    rightElementOutsidePressable
                    rightElement={expanded ? <View style={styles.end}>
                        {edits.onAddRow ? <CrewAddUnder testID={`session-crew-add:${item.key}`} under={{ name: title }} onAdd={edits.onAddRow} /> : null}
                        <IconButton
                            testID={`session-crew-open-session:${item.key}`}
                            iconName="arrow-square-out"
                            variant="plain"
                            accessibilityLabel={t('common.open')}
                            onPress={() => props.onOpenItem(item)}
                        />
                        {end}
                    </View> : <View style={styles.end}>
                        {waiting ? <Pressable testID={`session-crew-question:${item.key}`} accessibilityRole="button"
                            accessibilityLabel={t('sessionWork.row.a11y', { title, status: item.status.word })} hitSlop={8}
                            onPress={() => props.onPressWaiting(item)}>{status}</Pressable> : status}
                        <DisclosureCaret expanded={expanded} />
                        {end}
                    </View>}
                />
            ))}
        >
            {expanded ? <>
                {started.map((branch, index) => <CrewBranch key={branch.row.rowId} {...props} branch={branch} crewName={memberCrew ?? props.crewName}
                    place={childPlace(props.place, index, started.length + (props.presented ? 1 : 0))} />)}
                {props.presented ? <CrewBranchActivity sessionId={sessionId} agentId={item.agentId} serverId={props.serverId} reportsRead={props.reportsRead} pending={pending}
                    place={props.place} before={started.length} crewReferences={props.crewReferences} edits={edits} source={source} /> : null}
            </> : null}
        </ExpandableItem>
    );
}

/** The tree's row over a running or finished Subagent, with the roster row's own operations. */
function CrewRunRow({ run, choose, sessionId, serverId, ...header }: Readonly<{ run: CrewTreeRun; choose: (() => void) | undefined; sessionId: string; serverId: string }>
    & Pick<ItemProps, 'title' | 'titleStyle' | 'subtitle' | 'density' | 'icon' | 'treeGuide' | 'rightElement' | 'selected'>) {
    const { subagent } = run.row;
    const { anchorRef, gestures, menu } = useSessionSubagentMenu({ sessionId, serverId, subagent, onOpenFull: run.onOpenFull });
    return <>
        <View ref={anchorRef} collapsable={false}>
            <Item {...header} {...gestures} testID={`session-subagent-row:${subagent.id}`} subtitle={run.activityPreview ?? header.subtitle} onPress={choose ?? run.onPress} />
        </View>
        {menu}
    </>;
}

/** Only an opened branch mounts the narrow owner. The Work pane already owns the lead's activity. */
function CrewBranchActivity(props: Readonly<{
    sessionId: string; agentId: string | null; serverId: string; reportsRead: boolean; pending: readonly SessionCrewTreeRow[]; crewReferences: CrewReferences;
    edits: ListEdits; source?: Readonly<{ name: string }>;
    /** The opened row's place, and how many of its children were drawn above these. */
    place: TreePlace; before: number;
}>) {
    const { sessionId, serverId, pending } = props;
    const session = useSessionViewShellSession(sessionId, serverId);
    const activity = useSessionAgentActivity({ sessionId, serverId, session });
    const open = useOpenSessionAgents({ target: { sessionId, serverId } });
    const router = useRouter();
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
        const subagent = activity.readSubagentForEntry(entry.id);
        const row = resolveSessionAgentActivityPresentation({ entry, subagent, sessionAgentId: props.agentId });
        const route = row.attention && subagent ? resolveSessionSubagentFullRoute({ sessionId, serverId, subagent }) : null;
        const onPress = route ? () => router.push(route as never) : row.attention ? undefined : open;
        return <Item key={entry.id} testID={`session-crew-activity:${entry.id}`} {...treeRowProps(childPlace(props.place, props.before + index, count))}
            title={authored ? readSessionCrewRowTitleV1(authored) : row.title} titleStyle={styles.name} titleLines={2}
            icon={<AgentMarkGlyph agentId={row.agentId} iconName={row.iconName} size={MARK_SIZE} />}
            subtitle={authored?.job || joinHappierFacts(...row.facts)}
            rightElement={<StatusWord word={row.attention?.label ?? row.statusLabel} tone={row.statusTone} />}
            density="compact" onPress={onPress} />;
    });
    return <>{rows}{unstarted.length > 0 ? <CrewPendingRows rows={unstarted} serverId={serverId} sessionAgentId={props.agentId} sessionAgentTargetKey={readCrewStartingAgentTargetKey(session)}
        place={childPlace(props.place, count - 1, count)} crewReferences={props.crewReferences} source={props.source} {...props.edits} /> : null}</>;
}

const styles = StyleSheet.create(theme => ({
    noMark: { width: MARK_SIZE, height: MARK_SIZE },
    // Beside facts a label steps back; here the label is the member, and the sentence about who has not started is not.
    name: { color: theme.colors.text.primary },
    end: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    below: { alignItems: 'flex-start', gap: theme.space.s8, paddingTop: theme.space.s4 },
    failure: { color: theme.colors.text.secondary },
}));
