import * as React from 'react';
import { readExactWorkflowRun, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { useWorkRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { normalizeWorkflowRunResultPreview } from '@/components/workflows/presentation/resultPreview';
import { resolveWorkflowProblemPresentation, resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useWorkflowRunComputerStart } from '@/components/workflows/presentation/useWorkflowRunComputerStart';
import { isDateWithoutItsProject, isSkippedScheduleDate, readWaitingOccurrence } from '@/components/workflows/run/waitingOccurrence';
import { MovedDateRow, WaitingDateRow } from '@/components/workflows/run/WaitingDateRow';
import { WaitingOccurrenceChoices } from '@/components/workflows/run/WaitingOccurrenceChoices';
import { useMovedOccurrence } from '@/components/workflows/run/useMovedOccurrence';
import { WorkflowRunRowMark } from '@/components/workflows/presentation/WorkflowRunRowMark';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { isWorkflowRunNamedBySource, WorkflowRunSourceName } from '@/components/workflows/presentation/WorkflowRunSourceName';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { describeWorkflowRunDestinationProgress, describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { workStatusWordStyle } from '@/components/work/status/workStatusTreatment';
import { WorkStatusGlyph } from '@/components/work/status/WorkStatusGlyph';
import { WorkStatusRowMark } from '@/components/work/status/WorkStatusRowMark';
import { resolveWorkStatusRowMark } from '@/components/work/status/workStatusRowMarkModel';
import { CollectionRequestPeek } from '@/components/ui/lists/collection/CollectionRequestPeek';
import type { CollectionRequestRef } from '@/components/ui/lists/collection/collectionRequestRef';
import { getStorage, useStorage, useWorkflowRun, useUser } from '@/sync/domains/state/storage';
import { resolveEditedByLabel } from '@/components/workflows/run/workflowEditedBy';
import { readQuietWorkflowRunRowSubtitle } from '@/components/workflows/run/workflowRunDetailPresentation';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { Item } from '@/components/ui/lists/Item';
import { useBareSectionRowEdge, useListPresentation } from '@/components/ui/lists/listPresentation';
import { useSectionRowBleedStyle } from '@/components/ui/lists/bareRowBleed';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { normalizeSessionListActiveColorMode, resolveSessionRowTitleColorRole, sessionRowTitleInk, type SessionListActiveColorModeV1 } from './sessionRowTitleColorRole';

import { resolveCollectionRowDensity, type SessionListRowDensity } from '../resolveSessionListDensityViewState';
import { HAPPIER_COLLECTION_ROW_METRICS, isHappierPageRowAccessoryStacked, isHappierPageRowNarrow, resolveHappierCollectionRowIdentityMetrics, resolveHappierCollectionTreeChildIndentPx } from '@happier-dev/plugin-ui/presentation';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { SESSION_LIST_SHEET_INSET_PX } from '../sessionListStyles';
import { buildSessionListIndexNodeId } from '@/sync/domains/sessionList/sessionListIndex';

import { describeSessionRowReportsAttention, SessionRowProgressChip, SessionRowReportsDisclosure } from './SessionRowReportsChip';
import { CollectionRowContent, CollectionRowLine, CollectionRowTitle, useTouchCompactRow } from '@/components/ui/lists/collection/CollectionRowContent';

export type WorkflowRunItemProps = Readonly<{
    kind: 'workflow_run';
    runId: string;
    serverId: string;
    /** Addressed History retains its editor's Home rather than reading the focused Home. */
    accountLifetime?: ServerAccountScopeLifetime | null;
    dataActive?: boolean;
    density?: SessionListRowDensity;
    selected?: boolean;
    reportsDepth?: number;
    reportsDisclosure?: 'collapsed' | 'expanded';
    reportsCount?: number;
    reportsNeedYou?: number;
    onSetReportsCollapsed?: (nodeId: string, collapsed: boolean) => void;
    /** Tree steps from the Sessions list's folders (`resolveSessionListTreeLevel`), before any report step. */
    treeLevel?: number;
    /** Opened habit History only; collection/trigger summary rows never request result bodies. */
    includeResult?: boolean;
    /** History supplies captured-Home people for its admitted rows. */
    sourceProfile?: Parameters<typeof resolveEditedByLabel>[0]['profile'];
    /** A row of Workflow History: the only place the viewer's own save reads "Edited by you". */
    inTriggerHistory?: boolean;
    /** History's heading already states how this Run ended (a spent one-time trigger): the row repeats neither
     * its outcome sentence nor why its title could not be read (R12 M12). */
    outcomeStated?: boolean;
    /** Where the person deals with a schedule's dates (its History, its Bot's page): a date whose computer is off
     * is a day with its ways on, and a moved one names both computers. */
    offersWaitingChoices?: boolean;
    /** Work-pane configuration rows use the same Item anatomy as Triggers. */
    presentation?: 'list' | 'work';
    /** Writes-here rows retain their destination, separately from the Run's origin. */
    destinationSessionId?: string;
    /** What names a Run whose own title cannot be read: the trigger or workflow it belongs to. */
    fallbackName?: string;
    /** The Account's `session.list.statusWords`: a one-line list row's state word beside its glyph. */
    statusWords?: boolean;
    /** The list's `sessionListActiveColorMode`, read once by the list for every row. */
    activeColorMode?: SessionListActiveColorModeV1;
}>;

const styles = StyleSheet.create((theme) => ({
    // The column's gutter: a Run row lies flat on the plane beside its Session siblings (lab `clflat`).
    row: { marginHorizontal: SESSION_LIST_SHEET_INSET_PX },
    // Among a bare page section's rows (a trigger's History) the Run is one of those rows: flat and full-bleed,
    // its words on their text edge, rather than a column's sheet in its gutter.
    bareSectionRow: { paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx, borderRadius: 0 },
    context: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, minWidth: 0 },
    contextText: { flexShrink: 1, minWidth: 0 },
    status: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, flexShrink: 1, minWidth: 0 },
    statusWord: { flexShrink: 1, minWidth: 0 },
    // The same quiet rail a Session report sits on (`SessionItem` `reportsConnector`).
    guide: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.subtle },
}));

/** Only the age leaf observes the existing shared clock; hidden rows keep a frozen snapshot. */
function WorkflowRunRowAge(props: Readonly<{
    runId: string; timestamp: number; dataActive: boolean; density: SessionListRowDensity; readablePhone: boolean; textScale: number;
}>) {
    const frozenNow = React.useRef(Date.now());
    const age = useWorkRelativeTime(props.timestamp, props.dataActive ? undefined : frozenNow.current);
    return <CollectionRowLine testID={`workflow-run-row:${props.runId}:age`}
        density={resolveCollectionRowDensity(props.density)} touchCompact={props.readablePhone} textScale={props.textScale}>{age}</CollectionRowLine>;
}

/** Read status is local; the selected result and its producer remain in the Account's sole Run body. */
function useOpenedWorkflowRunResult(input: Readonly<{
    runId: string; scopeKey: string | null; enabled: boolean; row: WorkflowRunRow | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const identity = `${input.scopeKey ?? ''}\u0000${input.runId}`;
    const [attempt, setAttempt] = React.useState(0);
    const [read, setRead] = React.useState<Readonly<{ identity: string; status: 'pending' | 'loaded' | 'failed'; problem?: string }> | null>(null);
    const revision = input.row?.summary?.revision;
    React.useEffect(() => {
        if (!input.enabled) return;
        const lifetime = input.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : input.accountLifetime;
        if (!lifetime || serverAccountScopeKeySuffix(lifetime.scope) !== input.scopeKey) return;
        let cancelled = false;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        setRead({ identity, status: 'pending' });
        void createWorkflowRunDetailActions({ accountLifetime: lifetime }).getRun(input.runId, controller.signal, { includeUsage: false }).then(detail => {
            if (cancelled || !lifetime.isCurrent()) return;
            publishOpenedWorkflowRunDetail(detail, lifetime.scope);
            setRead({ identity, status: 'loaded' });
        }).catch((error: unknown) => {
            if (cancelled || !lifetime.isCurrent()) return;
            const problem = resolveWorkflowProblemPresentation(error, 'run');
            // Home names no private content for a Run that ended before anything was sealed: it has no result, and its row says why.
            const unsealed = problem.code === 'content_unavailable'
                && readExactWorkflowRun(getStorage().getState(), workflowRunStoreKey(input.runId, lifetime.scope))?.metadata === null;
            setRead(unsealed ? { identity, status: 'loaded' } : { identity, status: 'failed', problem: problem.message });
        });
        return () => { cancelled = true; controller.abort(); retirement.dispose(); };
    }, [attempt, identity, input.accountLifetime, input.enabled, input.runId, input.scopeKey, revision]);
    const retry = React.useCallback(() => setAttempt(value => value + 1), []);
    const status = read?.identity === identity ? read.status : 'pending';
    const detail = input.row?.detail;
    const value = status === 'failed' ? undefined : detail?.result;
    // getRun's strict schema admits result and finalOutputInvocationId as one pair.
    const text = normalizeWorkflowRunResultPreview(value)?.display.replace(/\s+/gu, ' ').trim() ?? null;
    return { status, text, problem: status === 'failed' ? read?.problem ?? null : null, retry };
}

/** The Run arm of SessionItem: the same flat row anatomy, with an exact, demand-bound reader. */
export function WorkflowRunItemBody(props: WorkflowRunItemProps): React.ReactElement | null {
    const activeScope = useStorage((state) => props.accountLifetime === undefined ? state.profileScope : null);
    const scope = props.accountLifetime === undefined ? activeScope : props.accountLifetime?.scope ?? null;
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
    const inScope = scope !== null && areServerProfileIdentifiersEquivalent(scope.serverId, props.serverId);
    const dataActive = props.dataActive !== false && inScope;
    const live = useWorkflowRun(props.runId, { enabled: dataActive, scope });
    const retained = React.useRef<Readonly<{ scopeKey: string | null; serverId: string; runId: string; row: WorkflowRunRow | null }> | null>(null);
    if (dataActive || retained.current === null || retained.current.scopeKey !== scopeKey
        || retained.current.serverId !== props.serverId || retained.current.runId !== props.runId) {
        retained.current = { scopeKey, serverId: props.serverId, runId: props.runId,
            row: inScope ? live ?? readExactWorkflowRun(getStorage().getState(), workflowRunStoreKey(props.runId, scope)) : null };
    }
    // A hidden surface retains its body, never another Account's body.
    const row = inScope && retained.current.scopeKey === scopeKey ? retained.current.row : null;
    const summary = row?.summary;
    if (!row || !summary) return null;
    const run = { row, summary, scope, scopeKey, dataActive };
    if (props.fallbackName === undefined && isWorkflowRunNamedBySource(row)) {
        return <WorkflowRunSourceName run={row} accountLifetime={props.accountLifetime}>{sourceTitle =>
            <WorkflowRunRowContent {...props} {...run} fallbackName={sourceTitle ?? formatWorkflowRunDisplayName({ kind: 'unknown' })} />}</WorkflowRunSourceName>;
    }
    return <WorkflowRunRowContent {...props} {...run} />;
}

function WorkflowRunRowContent(props: WorkflowRunItemProps & Readonly<{
    row: WorkflowRunRow;
    summary: NonNullable<WorkflowRunRow['summary']>;
    scope: ServerAccountScope | null;
    scopeKey: string | null;
    dataActive: boolean;
}>) {
    const { row, summary, scope, scopeKey, dataActive } = props;
    const router = useRouter();
    const { theme } = useUnistyles();
    // The app's text size, as a Session row reads it (SessionItem): the window's own scale is 1 on web.
    const uiFontScale = useLocalSetting('uiFontScale');
    const fontScale = typeof uiFontScale === 'number' ? uiFontScale : 1;
    // Among a bare section's rows it reaches out by their bleed, so its mark stands where theirs do.
    const sectionRowBleed = useSectionRowBleedStyle();
    const pageRow = useListPresentation() === 'page';
    // A contained section (History's popover) bleeds its rows instead of calling them bare: the Run is one of them there too.
    const bareSectionRow = useBareSectionRowEdge() || (pageRow && sectionRowBleed !== null);
    // A page row's status follows the page row rule: it stays beside the name while the name keeps its label
    // column, and moves beneath it on a narrow row (a phone at a large text size). Only page rows measure.
    const [rowWidthPx, setRowWidthPx] = React.useState<number | null>(null);
    const [statusWidth, setStatusWidth] = React.useState<Readonly<{ px: number; word: string }> | null>(null);
    const onRowLayout = React.useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
        const width = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (width !== null) setRowWidthPx(current => current === width ? current : width);
    }, []);
    const runRoute = createWorkflowRunListRowRoute(row, props.serverId, scope?.accountId);
    const cachedSourceProfile = useUser(props.sourceProfile === undefined && summary?.sourceSavedBy?.kind === 'person' ? summary.sourceSavedBy.accountId : '');
    const editedBy = resolveEditedByLabel({ savedBy: summary?.sourceSavedBy, viewerAccountId: scope?.accountId,
        viewerOwnSave: props.inTriggerHistory === true ? 'you' : 'omit',
        // History compares revisions (an edit); any other Run row names who set it up.
        wording: props.inTriggerHistory === true ? 'edited' : 'setUp',
        profile: props.sourceProfile === undefined ? cachedSourceProfile : props.sourceProfile });
    const held = summary?.heldStep;
    // This row's request peek is for Workflow reviews. Child permissions are decided in the Session.
    const heldInvocationId = held?.kind === 'child_session_permission' ? undefined : held?.invocationId;
    const requestRef = React.useMemo<CollectionRequestRef | null>(() => heldInvocationId ? {
        kind: 'workflow_hold', serverId: props.serverId, runId: props.runId, invocationRecordId: heldInvocationId,
    } : null, [heldInvocationId, props.runId, props.serverId]);
    // The row reads the Machine's name and reachability only: a heartbeat that keeps presence re-renders nothing.
    const machinePresence = useMachinePresenceSummary(props.serverId, dataActive ? summary?.machineId ?? '' : '', props.accountLifetime);
    const machineReachable = machinePresence.reachability === 'unknown' ? undefined : machinePresence.reachability === 'reachable';
    const machineName = machinePresence.name;
    const computerStart = useWorkflowRunComputerStart(props.serverId, summary, dataActive && summary?.state === 'queued');
    // A date whose computer is off says since when, and for which computer, the same way everywhere.
    const waiting = readWaitingOccurrence(summary, machinePresence);
    const moved = useMovedOccurrence({ summary, machine: machinePresence, serverId: props.serverId,
        accountLifetime: props.accountLifetime, enabled: dataActive && props.offersWaitingChoices === true && waiting === null });
    const quietOutcome = readQuietWorkflowRunRowSubtitle(summary, machineName);
    const resultEnabled = props.includeResult === true && dataActive && summary != null && summary.state !== 'missed'
        && summary.workflowCustodyState !== null && isTerminalWorkflowRunState(summary.state) && quietOutcome === null;
    const result = useOpenedWorkflowRunResult({ runId: props.runId, scopeKey, enabled: resultEnabled, row, accountLifetime: props.accountLifetime });
    const readablePhone = useTouchCompactRow(props.density === 'minimal');
    const [hovered, setHovered] = React.useState(false);
    const density = props.density ?? 'default';
    const rowDensity = resolveCollectionRowDensity(density);
    // The Run's glyph takes the row's own mark size (a Session row's agent mark), so in a folder both kinds of row share
    // one icon slot and edge (owner, 2026-12-01); a larger density's avatar-sized mark does not grow a line glyph past md.
    const runMarkPx = Math.min(resolveHappierCollectionRowIdentityMetrics(rowDensity, readablePhone).markSize, ICON_SIZE.md);
    const identity = <WorkflowRunRowMark serverId={props.serverId} scope={scope}
        originSessionId={summary.origin.originSessionId} dataActive={dataActive} size={runMarkPx} />;
    // A Run is always named: its own title, else the trigger or workflow it belongs to. Why the title
    // could not be read is a quiet part of the line beneath, never the name.
    const displayName = resolveWorkflowRunDisplayName(row.metadata);
    const name = displayName.kind === 'name' ? displayName.value
        : props.fallbackName ?? formatWorkflowRunDisplayName({ kind: 'unknown' });
    const unreadable = displayName.kind === 'unavailable' ? formatWorkflowRunDisplayName(displayName) : null;
    const status = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary,
        // The line beneath already says what the Run waits for.
        waiting ? { word: waiting.since } : computerStart ? {} : { machineReachable, machineName,
            ...(isSkippedScheduleDate(summary) ? { word: t('workflows.runState.skipped') } : {}) }) });
    const word = status.word;
    const destinationProgress = props.destinationSessionId
        ? describeWorkflowRunDestinationProgress(summary.stepProgress, props.destinationSessionId, name) : [];
    // "Waiting since Monday" already says that a date started it.
    const starterLabel = waiting ? null : summary.startedBy === 'trigger' ? t('workflows.list.startedByTrigger')
        : summary.startedBy === 'agent' ? t('workflows.list.startedByAgent') : null;
    // A Writes-here row leads with the step that writes into this Session, then the Run's aggregate
    // progress; when the Run began is not what this row is for. Without a known destination step the
    // work row keeps its start time, so it never reads bare.
    const runProblem = props.outcomeStated === true && summary.state !== 'cancelled'
        ? null : resolveWorkflowRunProblemPresentation(summary, undefined, machineName);
    const context = [props.outcomeStated === true && summary.state !== 'cancelled'
        ? null : waiting?.detail ?? computerStart ?? quietOutcome ?? runProblem?.message, ...destinationProgress,
        props.presentation === 'work' && destinationProgress.length === 0 ? formatAsOfTime(Date.parse(summary.createdAt)) : null,
        describeWorkflowRunProgress(summary.stepProgress),
        props.presentation !== 'work' ? starterLabel : null, props.outcomeStated === true ? null : unreadable].filter(Boolean).join(' · ');
    // A Run without a final output keeps its own status line; "No final output selected" is the editor's phrase.
    const resultLine = !resultEnabled ? null : result.text
        // A failed Run says why it failed; that its result can't be opened never replaces the reason.
        ?? (result.status === 'failed' ? runProblem ? null : result.problem
            : result.status === 'pending' ? t('common.loading') : null);
    const presentedContext = resultLine ?? context;
    const depth = props.reportsDepth ?? 0;
    const reportsNodeId = props.reportsDisclosure
        ? buildSessionListIndexNodeId({ type: 'workflow_run', serverId: props.serverId, runId: props.runId }) : undefined;
    const reportsDisclosure = reportsNodeId && props.onSetReportsCollapsed && props.reportsCount ? (
        <SessionRowReportsDisclosure sessionId={props.runId} occurrenceId={reportsNodeId} nodeId={reportsNodeId}
            name={name} count={props.reportsCount} collapsed={props.reportsDisclosure === 'collapsed'}
            onSetCollapsed={props.onSetReportsCollapsed} />
    ) : null;
    const reportsNeedYou = props.reportsDisclosure === 'collapsed' ? props.reportsNeedYou : undefined;
    const reportsAttentionLabel = describeSessionRowReportsAttention(reportsNeedYou);
    const reportsAttention = reportsAttentionLabel ? (
        <SessionRowProgressChip sessionId={props.runId} occurrenceId={reportsNodeId} progress={null} reportsNeedYou={reportsNeedYou} />
    ) : null;
    // At the list's one-line density a Run reads as a Session row does (calm ruling 2026-11-01): its name, then
    // the calm row mark (or its age), the word only when the person asked for status words, the one decider
    // Session rows follow. Progress, origin, the word and an unreadable title stay in the spoken label and the
    // Run's page.
    const oneLine = rowDensity === 'compact';
    // A waiting date's own words keep the row's text column where the row is narrow: since when, then for which computer.
    const waitingInline = waiting !== null && pageRow && isHappierPageRowNarrow(rowWidthPx);
    const statusBeneath = pageRow && !oneLine && !waitingInline
        && isHappierPageRowAccessoryStacked({ kind: 'operation', rowWidthPx, accessoryWidthPx: statusWidth?.word === word ? statusWidth.px : null });
    const onStatusLayout = (event: { nativeEvent: { layout: { width: number } } }) => {
        const px = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (px !== null) setStatusWidth(current => current?.px === px && current.word === word ? current : { px, word });
    };
    // A narrow page row (every phone sheet, or a status moved beneath) wraps its name and context rather than
    // ellipsizing them, so they read whole beside a short status such as an age (QA-LAYOUT H1).
    const narrowRow = statusBeneath || (pageRow && !oneLine && isHappierPageRowNarrow(rowWidthPx));
    const narrowTitleLines = narrowRow ? 3 : undefined;
    const narrowContextLines = narrowRow ? 4 : undefined;
    const title = <CollectionRowTitle density={rowDensity} touchCompact={readablePhone} textScale={fontScale}
        numberOfLines={narrowTitleLines}
        // An unseen Run reads as an unread Session: semibold in primary ink, regular once seen.
        emphasis={props.selected || summary.failureUnseen === true ? 'semiBold' : undefined}
        color={sessionRowTitleInk(theme.colors, resolveSessionRowTitleColorRole({
            mode: normalizeSessionListActiveColorMode(props.activeColorMode), selected: props.selected === true,
            unread: summary.failureUnseen === true, hovered,
            isSessionActive: !isTerminalWorkflowRunState(summary.state), status,
            titleTone: status.tone !== 'neutral' ? 'emphasized' : isTerminalWorkflowRunState(summary.state) ? 'quiet' : 'normal',
        }))}>{name}</CollectionRowTitle>;
    const showWord = !oneLine || props.statusWords === true;
    const rowMark = resolveWorkStatusRowMark(status);
    // Who edited the occurrence is its own fact: a detailed row has room for a third line, so attribution takes
    // it and a long progress or result line never clips it. Tighter rows keep it on the context line.
    const attributionLine = rowDensity === 'detailed' ? editedBy : null;
    const contextLine = oneLine && resultLine === null ? null
        : [waitingInline ? word : null, presentedContext, attributionLine === null ? editedBy : null].filter(Boolean).join(' · ') || null;
    const statusContent = <View style={styles.status}>
        {props.presentation === 'work'
            ? <WorkStatusGlyph status={status} testIDSuffix={`workflow-run-${props.runId}`} animationEnabled={dataActive} />
            // Nothing works on a date whose computer is off, so it gets words and no turning mark.
            : waiting !== null && showWord ? null
            : <WorkStatusRowMark status={status} testIDSuffix={`workflow-run-${props.runId}`} animationEnabled={dataActive} />}
        {(props.presentation === 'work' || (showWord && (props.statusWords === true || waiting !== null || status.bucket !== 'working' || status.tone !== 'neutral')))
            ? <CollectionRowLine density={rowDensity} touchCompact={readablePhone} textScale={fontScale}
                style={[styles.statusWord, workStatusWordStyle(status.tone)]}>{word}</CollectionRowLine> : null}
    </View>;
    const statusControl = requestRef ? <CollectionRequestPeek request={requestRef} presented={dataActive}
        description={name} testID={`workflow-run-request-peek:${props.runId}`}>{statusContent}</CollectionRequestPeek> : statusContent;
    const age = <WorkflowRunRowAge
        runId={props.runId} timestamp={Date.parse(summary.finishedAt ?? summary.updatedAt)}
        dataActive={dataActive} density={density} readablePhone={readablePhone} textScale={fontScale} />;
    if (props.presentation === 'work') return (
        <Item testID={`workflow-run-row:${props.runId}`}
            rowRole="item"
            title={name} subtitle={[presentedContext, starterLabel, editedBy].filter(Boolean).join(' · ')}
            icon={identity}
            rightElement={statusControl}
            rightElementOutsidePressable={requestRef !== null}
            showChevron={false}
            accessibilityLabel={[name, word, presentedContext, starterLabel, editedBy].filter(Boolean).join('. ')}
            onPress={() => router.push(runRoute as never)} />
    );
    // Where the person deals with a schedule's dates, one that waits or works elsewhere is a day with its ways on. It
    // stands under its own schedule, so it isn't named again.
    if (props.offersWaitingChoices && (waiting || moved)) {
        const dateRow = { summary, serverId: props.serverId, accountLifetime: props.accountLifetime ?? null, href: runRoute,
            onPress: () => router.push(runRoute as never) };
        return waiting ? <WaitingDateRow {...dateRow} waiting={waiting} /> : moved ? <MovedDateRow {...dateRow} moved={moved}
            mark={<WorkStatusRowMark status={status} testIDSuffix={`workflow-run-${props.runId}`} animationEnabled={dataActive} />} /> : null;
    }
    // The choices stand on the row's own text edge, past its mark.
    const choicesStartPx = (bareSectionRow ? PAGE_LIST_METRICS.rowPaddingHorizontalPx : HAPPIER_COLLECTION_ROW_METRICS.padding[rowDensity])
        + resolveHappierCollectionRowIdentityMetrics(rowDensity, readablePhone).slotSize + HAPPIER_COLLECTION_ROW_METRICS.contentGap[rowDensity];
    const indentSteps = Math.max(Math.trunc(props.treeLevel ?? 0), 0) + depth;
    return <View testID={`workflow-run-sheet:${props.runId}`} style={[bareSectionRow ? sectionRowBleed : styles.row, indentSteps > 0 ? { paddingLeft: indentSteps * resolveHappierCollectionTreeChildIndentPx() } : null]}>
        <View style={depth > 0 ? styles.guide : null}>
            <CollectionRowContent density={rowDensity} touchCompact={readablePhone} sidebar={!pageRow} textScale={fontScale}
                selected={props.selected} hovered={hovered} style={bareSectionRow ? styles.bareSectionRow : undefined}
                // A page row decides by its status's own width. At the slot's small share a cut "Completed with…" would
                // measure as if it fitted, and stay beside the name.
                trailingHoldsCount={pageRow && !oneLine}
                trailingBeneath={statusBeneath} wraps={narrowRow} onLayout={pageRow && !oneLine ? onRowLayout : undefined}
                leading={reportsDisclosure}
                identity={identity}
                // A Run's title takes the ink a Session row in the same state takes: primary while it runs or
                // asks, quiet once it has stopped.
                title={oneLine && reportsAttention ? <View style={styles.context}>{title}{reportsAttention}</View> : title}
                // Only the inline status reports its natural width; beneath, it keeps the one of the same word.
                trailingProps={{ testID: `workflow-run-row:${props.runId}:status`,
                    onLayout: pageRow && !oneLine && !statusBeneath ? onStatusLayout : undefined }}
                trailing={waitingInline ? undefined : !requestRef && rowMark === 'none' && (summary.state === 'succeeded' || !(showWord && word)) ? age
                    // It waits on the person: the dot, then for how long, as on a Session row.
                    : rowMark === 'attention' && !showWord ? <View style={styles.status}>{statusControl}{age}</View> : statusControl}
                renderContainer={(content, style) => <WorkspaceDestinationRow href={runRoute} style={style}>
                    <Pressable style={style} testID={`workflow-run-row:${props.runId}`}
                    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
                    accessibilityRole="button" accessibilityState={{ selected: props.selected === true }}
                    accessibilityLabel={[name, word, presentedContext, editedBy, reportsAttentionLabel].filter(Boolean).join('. ')}
                    onPress={() => router.push(runRoute as never)}>{content}</Pressable>
                </WorkspaceDestinationRow>}>
                {contextLine !== null || (!oneLine && (starterLabel || reportsAttention)) ? <View style={styles.context}>
                    {!oneLine && (summary.startedBy === 'trigger' || summary.startedBy === 'agent')
                        ? <Icon name={summary.startedBy === 'trigger' ? 'lightning' : 'robot'} size={ICON_SIZE.xs}
                            color={theme.colors.text.tertiary} /> : null}
                    {contextLine !== null ? <CollectionRowLine density={rowDensity} touchCompact={readablePhone} textScale={fontScale} style={styles.contextText}
                        numberOfLines={narrowContextLines}>
                        {contextLine}</CollectionRowLine> : null}
                    {!oneLine ? reportsAttention : null}
                    {/* It only reads the result again: beside why the Run failed it would read as starting the Run again. */}
                    {resultEnabled && result.status === 'failed' && !runProblem ? <ToolbarButton
                        testID={`workflow-run-result:${props.runId}:retry`} label={t('workflows.retry')}
                        onPress={event => { event?.stopPropagation(); result.retry(); }} /> : null}
                </View> : null}
                {attributionLine !== null ? <CollectionRowLine testID={`workflow-run-row:${props.runId}:edited-by`}
                    density={rowDensity} touchCompact={readablePhone} textScale={fontScale}>{attributionLine}</CollectionRowLine> : null}
            </CollectionRowContent>
            {props.offersWaitingChoices && isDateWithoutItsProject(summary) ? <View style={{ paddingStart: choicesStartPx }}>
                <WaitingOccurrenceChoices summary={summary} movable serverId={props.serverId} accountLifetime={props.accountLifetime ?? null} />
            </View> : null}
        </View>
    </View>;
}
