import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { usePageColumn } from '@/components/ui/lists/listPresentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { readSessionCrewRowTitleV1, readSessionRolesV1, type SessionCrewRowV1, type SessionCrewSourceV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { usePaneMainColumn } from '@/components/appShell/panes/mainColumn/usePaneMainColumn';
import { usePaneHeaderSlotContent } from '@/components/appShell/panes/paneHeaderSlot';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Item } from '@/components/ui/lists/Item';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { SessionAgentsLaunchMenu, type SessionCrewLaunchRows } from '@/components/sessions/agents/launch/SessionAgentsLaunchMenu';
import { useStartCrewMember } from '@/components/sessions/agents/launch/useStartCrewMember';
import { useSessionGoalControlEntry } from '@/components/sessions/workState/openSessionGoalControl';
import { SessionGoalValueRow } from '@/components/sessions/workState/SessionGoalControlContent';
import { SessionAgentStartDraftRows } from '@/components/sessions/agents/launch/SessionAgentStartDraftRows';
import { useReadRetainedComparisonReviewDraft, useSessionRetainedLauncherDraftKeys } from '@/components/sessions/agents/launch/useSessionRetainedLauncherDraftKeys';
import { createComparisonReviewExecutionRunDraftDetailsTab } from '@/components/sessions/runs/launcher/executionRunLauncherModel';
import { projectAgentStartDrafts, type AgentStartDraft } from '@/components/sessions/agents/launch/agentStartDrafts';
import { useSessionAgentLauncher, type SessionAgentLauncher } from '@/components/sessions/agents/launch/useSessionAgentLauncher';
import { SESSION_EXECUTION_RUN_LAUNCH_UNAVAILABLE_KEYS } from '@/hooks/session/useSessionExecutionRunLaunchability';
import { groupSessionSubagents } from '@/components/sessions/agents/list/groupSessionSubagents';
import { SessionSubagentGroup } from '@/components/sessions/agents/list/SessionSubagentGroup';
import {
    readSessionAgentActivityRows,
    type SessionAgentActivityRow,
} from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { useSessionAgentActivityPreviews } from '@/components/sessions/agents/presentation/useSessionAgentActivityPreviews';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import {
    createSessionTeammateLauncherDetailsTab,
    hasSessionTeammateLauncher,
    useSessionSubagentPluginTranslation,
} from '@/agents/registry/sessionSubagentUiBehavior';
import { useSessionAgentRowOriginLabels } from '@/components/sessions/agents/presentation/useSessionAgentRowOriginLabels';
import { useSessionMachineName } from '@/components/sessions/agents/presentation/useSessionMachineName';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionMachineDisplayIdentity } from '@/components/sessions/model/useSessionMachineTarget';
import { useSleepingMachine } from '@/components/settings/machines/managed/useSleepingMachine';
import { retryMachineReachability } from '@/components/workspaces/reachability/checkoutReachability';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { selectSessionViewShellSessionForRouteState, useSessionViewShellSession } from '@/components/sessions/shell/sessionViewStableSession';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { SessionListQueryHomeIdentityRefusal } from '../shell/SessionListQueryHomeIdentityRefusal';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useStorage } from '@/sync/domains/state/storage';
import { sessionNameInCrew } from '@/utils/sessions/sessionCrewNames';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { useSessionSelector, useSessionTranscriptLoaded } from '@/sync/store/hooks';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import { HappierSurfaceStateFit, HappierWorkDisclosureLine, HAPPIER_WORK_PANE_METRICS, happierPageTextMetrics, type PieceGroup } from '@happier-dev/plugin-ui/presentation';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { createScrollViewNearViewportTracker } from '@/components/widgets/nearViewport';
import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { CurrentSessionPresentationIntentResultV1 } from '@happier-dev/protocol/sessions';

import { projectSessionCrewTree } from './projectSessionCrewTree';
import type { CrewRowAccountMissing } from './SessionCrewRowAccount';
import { SessionCrewTree, type CrewMemberList, type CrewRowPlace, type CrewTreeRun } from './SessionCrewTree';
import { SessionCrewLine } from './SessionCrewLine';
import { SessionCrewStopAll } from './SessionCrewStopAll';
import { useSessionCrewOffer } from './useSessionCrewOffer';
import { SessionApprovalReviewerRow } from './roles/SessionApprovalReviewerRow';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionWorkSources } from './sessionWorkSources';
import { useSessionWorkMap } from './useSessionWorkMap';
import { showPutUnderSessionModal } from './PutUnderSessionModal';
import { SessionCrewRowSheet } from './SessionCrewRowSheet';
import { SessionWorkBoard } from './SessionWorkBoard';
import { SessionWorkFlow } from './SessionWorkFlow';
import { SessionWorkOverview } from './SessionWorkOverview';
import { SessionWorkProgress } from './SessionWorkProgress';
import { WORK_MESSAGE_FIELD_SPACE, WorkMessageField } from './WorkMessageField';
import { useWorkSelection } from './workSelection';
import { WorkPieceSection } from './WorkPieceRow';
import { groupWorkByColumn } from './workBoardEntries';
import { filterWorkProjection, isOnWorkPiece, selectWorkPieces } from './workPieces';
import { useWorkShow } from './WorkShowFilter';
import { SessionWorkMapView } from './SessionWorkMapView';
import { SessionWorkTimeline } from './SessionWorkTimeline';
import { useWorkViewPreference, type WorkViewKind } from './workViewPreference';
import { useSessionWorkMenuActions } from './sessionWorkMenuActions';
import { useSaveWorkAsTasks } from './useSaveWorkAsTasks';
import { useWorkJobPause } from './useWorkJobPause';
import { useSessionLineage } from './sessionLineage';
import { createSessionWorkMapDetailsTab, isSessionWorkMapDetailsResource } from './SessionWorkMapDetailsView';
import { WorkItemRow, WorkViewportContext, useWorkScrollViewport } from './WorkItemRow';
import { useSessionWorkUsed } from '@/components/sessions/stayInCharge/SessionWorkUsed';
import { SaveWorkAsTasksContext, WriteToLeadContext } from './WorkRowEnd';
import { readHandOverHelpers } from '@/components/sessions/stayInCharge/handOverFacts';
import { readSavedTaskHandoverSelections, readWorkSpendingJob } from './sessionWorkTaskItems';
import { openHandOver } from '@/components/sessions/stayInCharge/handOverPageState';
import { useSessionCockpitSurfaceNavigation } from '@/components/workspaceCockpit/session/SessionCockpitSurfaceNavigation';
import { WorkGoOnLine } from './WorkGoOnLine';
import { WorkSelectionBar } from './WorkSelectionBar';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { readWorkerQuestionTarget, useWorkerQuestionChoice } from './workerQuestionChoice';
import { SessionWorkPresentationContext, type SessionWorkPresentationBinding } from './sessionWorkPresentation';
import { useSessionArchivedReports } from './useSessionArchivedReports';
import { useWorkReportContentDemand } from './useWorkReportContentDemand';
import { WorkRowUnarchive } from './WorkRowUnarchive';
import { readSessionCrewTitle } from './prepareSessionCrewDraft';
import { readSessionWorkflowStepRunId } from './readSessionWorkflowStepRunId';
import { SessionStepWork } from './SessionStepWork';
import { describeWorkPaneLine } from './workPaneLine';
import { SessionWorkPlanRow } from './SessionWorkPlanRow';
import { SessionWorkStepsRow } from './SessionWorkStepsRow';
import { SessionWorkDigest } from './SessionWorkDigest';
import { deriveSessionCoordinatorV1 } from '@happier-dev/protocol/sessions/follow/sessionCoordinatorV1';
import { WorkFlatSheet, WorkSection } from './WorkSection';
import { SessionWorkComingUp } from './SessionWorkComingUp';
import { BotTemplateFinishSetup } from '@/components/sessions/bots/templates/BotTemplateFinishSetup';
import type { SessionPluginRuntimeState } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { SessionWorkPluginSections } from './SessionWorkPluginSections';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import {
    groupWorkByState, isWorkUnsettled, resolveWorkMachineNotices, resolveWorkReadPresentation, resolveWorkTitleTailStarts,
    type WorkItem, type WorkProjection, type WorkStateGroups,
} from './workProjection';

/**
 * The Session's Work tab (ORC §3.8; lab `session-A`, `session-G`, `session-S`).
 *
 * One pane for everything this Session leads: the Sessions under it (the `manager` tree), the
 * workflows and background runs it started, and the agents working inside it — read from the ONE Work
 * projection its Session host mounted, so the pane, the header strip and "never Finished" agree.
 *
 * Work answers one question, what's happening (coordination lab P1w, owner decision Y5): Managed by
 * and the Goal row, then the list by state (or its Map). How the agent is set up — Role, Instructions,
 * Memory, Context, Voice, Triggers, Roles and Notes — is the Session's Info page
 * (`SessionSetupSections`); who hears about it is People. Rows state where each item stands and open
 * its peek; they carry no answer controls (S-1). The Goal row opens FIN 04's one Goal control, the
 * composer's.
 */

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
    scroll: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
    // A flat page section (Coming up, as Session Info lays its sections) keeps the pane's own text edge: it spans the
    // pane, not the work list's inset column.
    paneEdgeSection: {
        marginHorizontal: -HAPPIER_WORK_PANE_METRICS.contentInsetPx,
    },
    timeline: { width: '100%', alignSelf: 'center' },
    content: {
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: HAPPIER_WORK_PANE_METRICS.contentInsetPx,
        paddingTop: 8,
        paddingBottom: 16,
        gap: 18,
    },
    // What it used is read like a page: its words start on the header's title, not on the list's row edge.
    usedContent: { paddingHorizontal: HAPPIER_WORK_PANE_METRICS.contentInsetPx + 12 },
    overField: { position: 'absolute', left: 0, right: 0, zIndex: 13 },
    // Nothing started stands where the list will be, in flow: the sections after it (Automations) follow it
    // instead of being pushed to the pane's floor.
    empty: {
        justifyContent: 'center',
    },
    marks: {
        flexDirection: 'row',
        gap: 8,
    },
    // The pane header's own action rhythm (PaneHeader `actions`): ⤢ · + sit as tightly as
    // its icon buttons so the live line ("2 sessions") keeps its room at the sidebar's narrowest width;
    // the line truncates before any control is dropped (lab `convo-W7`).
    viewTabs: {
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: HAPPIER_WORK_PANE_METRICS.contentInsetPx,
        paddingTop: 4,
        paddingBottom: 8,
        gap: 8,
    },
    showFilter: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 2 },
    showCount: { flex: 1, minWidth: 0, color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
    },
}));

/** Why agents cannot start here, said rather than hidden (the "+" is not drawn then). */
function resolveUnavailableText(launcher: SessionAgentLauncher, machineName: string | null): string | null {
    const reason = launcher.unavailableReason;
    if (reason === null) return null;
    if (reason === 'machineOffline') {
        return machineName
            ? t('sessionAgentActivity.roster.unavailable.machineOffline', { machine: machineName })
            : t('sessionAgentActivity.roster.unavailable.machineOfflineUnnamed');
    }
    return t(SESSION_EXECUTION_RUN_LAUNCH_UNAVAILABLE_KEYS[reason]);
}

const EMPTY_DETAILS_TAB_STATE: Readonly<Record<string, unknown>> = Object.freeze({});
const selectSessionWorkDetailsStructure = (scope: PaneScopeState | null) => {
    const details = scope?.details;
    if (!details || (!details.isOpen && Object.keys(details.tabsByKey).length === 0)) return null;
    return {
        isOpen: details.isOpen,
        root: details.root,
        groupsById: details.groupsById,
        tabsByKey: details.tabsByKey,
        focusedGroupId: details.focusedGroupId,
        maximizedGroupId: details.maximizedGroupId,
        overlay: details.overlay,
    };
};

export const SessionWorkView = React.memo((props: Readonly<{
    sessionId: string;
    scopeId: string;
    /** The Session pane's exact Home; never infer it from a same-id live cache entry. */
    serverId?: string | null;
    pluginRuntime?: SessionPluginRuntimeState;
    onOpenAutomations?: () => void;
    onOpenConnections?: () => void;
    onRevealComposer?: () => void;
}>) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const deviceType = useDeviceType();
    // Hidden Session, wide pane: the rows keep the reading column their Triggers section already takes
    // (an inspector section's page column), so one page never sets two widths.
    const columnMaxWidth = useLayoutMaxWidth(usePageColumn());
    const session = useSessionViewShellSession(props.sessionId, props.serverId);
    const sessionServerId = props.serverId ?? session?.serverId ?? null;
    const lifetime = useSessionViewerSourceAccountLifetime();
    const resolvePluginTranslation = useSessionSubagentPluginTranslation(session, lifetime?.scope ?? null);
    const router = useRouter();
    const sources = useSessionWorkSources();
    const presentationRef = React.useContext(SessionWorkPresentationContext);
    const presented = useLayoutPresentationActive();
    const projection = sources?.projection ?? null;
    const ownerMetadata = session ? readSessionOwnerMetadataView(session) : null;
    const roles = React.useMemo(() => readSessionRolesV1(ownerMetadata), [ownerMetadata]);
    const agentActivity = sources?.agentActivity ?? null;
    const subagents = agentActivity?.subagents ?? EMPTY_SUBAGENTS;

    const launcher = useSessionAgentLauncher({
        sessionId: props.sessionId,
        serverId: sessionServerId,
        scopeId: props.scopeId,
        session,
        subagents,
    });
    // FIN 04's Goal control is the composer's; "+" › Keep going until done… opens it there.
    const goalControlEntry = useSessionGoalControlEntry({ sessionId: props.sessionId, serverId: sessionServerId });
    const machineName = useSessionMachineName(props.sessionId, sessionServerId);
    const { machineReachability, machineLastSeenAt } = useSessionMachineReachability(props.sessionId, sessionServerId);
    const sleepingMachine = useSleepingMachine(sessionServerId, useSessionMachineDisplayIdentity(props.sessionId, sessionServerId).machineId || null);
    const sleepingText = sleepingMachine ? [sleepingMachine.title, sleepingMachine.reason].filter(Boolean).join(' · ') : null;
    const originLabelById = useSessionAgentRowOriginLabels({
        sessionId: props.sessionId,
        serverId: sessionServerId,
        subagents,
    });
    const sessionAgentId = React.useMemo(
        () => (session ? readSessionPresentationAgentId(session) : null),
        [session],
    );

    // Background runs and in-session agents keep their roster rows (their controls — stop, open
    // full, advanced — live on the row's menu). The projection decided which entries they are.
    const entryById = React.useMemo(() => {
        const map = new Map<string, NonNullable<typeof agentActivity>['entries'][number]>();
        for (const entry of agentActivity?.entries ?? []) map.set(entry.id, entry);
        return map;
    }, [agentActivity?.entries]);
    // Every agent-activity item of the projection as its roster row, in projection order.
    const agentRows = React.useMemo(() => {
        if (!agentActivity || !projection) return EMPTY_ROWS;
        const entries = [...projection.backgroundRuns, ...projection.agents].flatMap((item) => {
            if (item.open.kind !== 'agent_activity') return [];
            const entry = entryById.get(item.open.entryId);
            return entry ? [entry] : [];
        });
        return readSessionAgentActivityRows(entries, agentActivity.readSubagentForEntry);
    }, [agentActivity, entryById, projection]);
    const agentRowByEntryId = React.useMemo(() => {
        const map = new Map<string, SessionAgentActivityRow>();
        for (const row of agentRows) map.set(row.entry.id, row);
        return map;
    }, [agentRows]);
    // A Claude team group offers "Launch teammate" through the Agent's own launcher (native only).
    const openLauncherDetails = launcher.openDetails;
    const launchTeammate = React.useCallback((teamId: string) => {
        const tab = createSessionTeammateLauncherDetailsTab({
            session,
            teamId,
            accountScope: lifetime?.scope ?? null,
            resolvePluginTranslation,
        });
        if (tab) openLauncherDetails(tab);
    }, [lifetime?.scope, openLauncherDetails, resolvePluginTranslation, session]);
    const onLaunchTeammate = hasSessionTeammateLauncher(session, lifetime?.scope ?? null) ? launchTeammate : null;

    // List | Board | Map | Flow | Timeline are views of the same work; the choice stays for this Session on this device. Before
    // one is made a larger job starts with its Board, where a long list no longer says at a glance where things stand.
    const [chosenView, setView] = useWorkViewPreference(lifetime?.scope ?? null, props.sessionId,
        projection && selectWorkPieces(projection, 'everything').defaultView === 'board' ? 'board' : 'list');
    // Flow is there while something waits for something else.
    const hasFlow = (projection?.pieceDependencyEdges.length ?? 0) > 0;
    const preferredView = chosenView === 'flow' && !hasFlow ? 'board' : chosenView;
    const { show, filter: showFilter, count: shownCount } = useWorkShow(projection, lifetime?.scope ?? null, props.sessionId);
    const shownWork = React.useMemo(() => projection && filterWorkProjection(projection, show), [projection, show]);
    const pane = useAppPaneScope(props.scopeId, selectSessionWorkDetailsStructure);
    const details = React.useMemo(
        () => (pane.scopeState ? buildDetailsWorkspaceStateView({ ...pane.scopeState, tabState: EMPTY_DETAILS_TAB_STATE }) : undefined),
        [pane.scopeState],
    );
    const detailsGroups = details?.groups ?? (details ? [{ id: null, tabs: details.tabs, activeTabKey: details.activeTabKey }] : []);
    const expandedMapTab = details?.isOpen ? detailsGroups
        .filter(group => !details.maximizedGroupId || group.id === details.maximizedGroupId)
        .flatMap(group => group.tabs.filter(tab => tab.key === group.activeTabKey))
        .find(tab => isSessionWorkMapDetailsResource(tab.resource) && tab.resource.sessionId === props.sessionId) : undefined;
    const [recentExpanded, setRecentExpanded] = React.useState(false);

    const canExpandMap = deviceType !== 'phone';
    // The Session's Automations deep link opens the canonical builder with a one-shot token.
    const scrollRef = React.useRef<ScrollView>(null);
    const openTriggers = React.useCallback(() => {
        if (!sessionServerId) return;
        router.push({ pathname: '/session/[id]/triggers', params: { id: props.sessionId, serverId: sessionServerId,
            addTrigger: String(Date.now()) } } as never);
    }, [props.sessionId, router, sessionServerId]);
    // Rows that carry live content (a working run's mini-map) mount it only while on screen here.
    const workViewport = useWorkScrollViewport(scrollRef);
    // The Board mounts only the cards near the window of this same scroller.
    const nearViewport = React.useMemo(() => createScrollViewNearViewportTracker(scrollRef, false), []);
    // Unsent starts lead the list until their first Send (the Start row): the tabs open beside the
    // Session, and the text kept on the Session's draft when no tab shows it (a phone, a closed tab).
    const retainedDraftKeys = useSessionRetainedLauncherDraftKeys({ sessionId: props.sessionId, serverId: sessionServerId });
    const readComparisonReview = useReadRetainedComparisonReviewDraft({ sessionId: props.sessionId, serverId: sessionServerId });
    const startDrafts = React.useMemo(
        () => projectAgentStartDrafts(details, retainedDraftKeys),
        [details, retainedDraftKeys],
    );
    const openLauncherStartDraft = launcher.openStartDraft;
    const openLauncherConversation = launcher.openConversation;
    const openLauncherRun = launcher.openRun;
    const openStartDraft = React.useCallback((draft: AgentStartDraft) => {
        if (draft.tabKey === null) {
            if (draft.comparison) {
                const comparisonReview = readComparisonReview(draft.key);
                if (comparisonReview) openLauncherStartDraft(createComparisonReviewExecutionRunDraftDetailsTab(comparisonReview));
                return;
            }
            // Nothing shows it: start the same ask again, whose launcher reads the retained text back.
            if (draft.intent === null) openLauncherConversation();
            else if (draft.crewRowId) {
                const row = roles?.crew?.rows.find(candidate => candidate.rowId === draft.crewRowId);
                openLauncherRun('delegate', { crewRowId: draft.crewRowId, title: row ? readSessionCrewRowTitleV1(row) : t('agentStart.startRow.delegate') });
            } else openLauncherRun(draft.intent, draft.roleId
                ? { roleId: draft.roleId, title: t(`agentStart.startRow.${draft.intent}` as const) }
                : undefined);
            return;
        }
        const tabs = details?.groups?.flatMap(group => group.tabs) ?? details?.tabs;
        const tab = tabs?.find(candidate => candidate.key === draft.tabKey);
        if (tab) openLauncherStartDraft(tab);
    }, [details, openLauncherConversation, openLauncherRun, openLauncherStartDraft, readComparisonReview, roles]);
    const hasReports = (projection?.summary.sessions ?? 0) > 0;
    // A workflow step's checks are the workflow's (lab `session-F`): no List | Map, ⤢ or "+".
    const stepRunId = readSessionWorkflowStepRunId(session);
    // What this Session led and archived is read here, where it is shown; a closed strip never asks.
    const demandWork = presented && stepRunId === null;
    const archivedReports = useSessionArchivedReports({ sessionId: props.sessionId, serverId: sessionServerId, enabled: demandWork });
    const savedTaskReadFailed = projection?.savedTaskPiecesRead === 'failed';
    const archivedCount = projection?.archivedSessions.length ?? 0;
    // Live Sessions can appear in the list or map. Archived row content follows the list's disclosure.
    const hasCrew = roles?.crew !== undefined && stepRunId === null;
    useWorkReportContentDemand(projection?.sessions, sessionServerId, demandWork, hasCrew);
    const summary = projection?.summary ?? null;
    // The digest is a coordinator's (C1 R12): the same derived fact as the list's row mark, never a role or stored flag.
    const isCoordinator = deriveSessionCoordinatorV1({
        managedSessions: session?.managedSessions, receivedRuleCount: session?.receivedRuleCount,
    }) === true;
    const sessionItemById = React.useMemo(() => {
        const items = new Map<string, WorkItem>();
        for (const item of [...(projection?.sessions ?? []), ...(projection?.archivedSessions ?? [])]) {
            if (item.open.kind === 'session') items.set(item.open.sessionId, item);
        }
        return items;
    }, [projection]);
    const liveLine = React.useMemo(() => (summary ? describeWorkPaneLine(summary, archivedCount) : EMPTY_LINE), [archivedCount, summary]);
    const { nothingYet, holdWorkingPlace, managedUnavailable } = resolveWorkReadPresentation({
        projection, managedRuns: sources?.managedRuns ?? null, transcriptLoaded: useSessionTranscriptLoaded(props.sessionId),
        archivedLoading: archivedReports.loading,
    });
    // Keep known archived rows in List while their read restarts. Preserve the view preference.
    const view = expandedMapTab || nothingYet || (holdWorkingPlace && archivedCount > 0) ? 'list' : preferredView;
    const {
        map: workMap, leadTitle, leadAgentId, openItem, canOpenItem, readParentRunPress, showItemInTranscript,
        openSubagentPreview, readSubagentFullPress,
    } = useSessionWorkMap({
        sessionId: props.sessionId,
        serverId: sessionServerId,
        scopeId: props.scopeId,
        subagents,
        agentActivity,
        session,
        projection: shownWork,
        active: view === 'map',
    });

    const leadStartedAtMs = session?.createdAt ?? null;
    const timelineLead = React.useMemo(() => ({ key: `session:${props.sessionId}`, title: leadTitle, agentId: leadAgentId, startedAtMs: leadStartedAtMs }),
        [leadAgentId, leadStartedAtMs, leadTitle, props.sessionId]);

    // A row that waits leads to its question above the message field; everything else opens as before.
    const { show: showWorkerQuestion } = useWorkerQuestionChoice(props.sessionId);
    const { onRevealComposer } = props;
    const pressItem = React.useCallback((item: WorkItem) => {
        if (!readWorkerQuestionTarget(item, normalizeSessionAddress(sessionServerId, props.sessionId))) return openItem(item);
        showWorkerQuestion(item.key);
        onRevealComposer?.();
    }, [onRevealComposer, openItem, props.sessionId, sessionServerId, showWorkerQuestion]);
    const pressSubagent = React.useCallback((subagent: SessionSubagent) => {
        const waiting = projection?.backgroundRuns.find(item => item.status.bucket === 'needs_you'
            && item.open.kind === 'agent_activity' && item.open.subagentId === subagent.id);
        if (waiting) pressItem(waiting);
        else openSubagentPreview(subagent);
    }, [openSubagentPreview, pressItem, projection?.backgroundRuns]);

    // The invitation is for a Session that never started anything: an archived child is something it did.
    const nothingStarted = nothingYet && archivedCount === 0 && archivedReports.identityConflictServerId === null
        && archivedReports.failure === null && !hasCrew;
    const controlsAvailable = presented && stepRunId === null && !nothingYet;
    const closeDetailsTab = pane.closeDetailsTab;
    const openDetailsTab = pane.openDetailsTab;
    const selectWorkView = React.useCallback((next: WorkViewKind): CurrentSessionPresentationIntentResultV1 => {
        if (!controlsAvailable) return { status: 'unavailable' };
        if (next === view) return { status: 'unchanged' };
        if (next !== 'list' && expandedMapTab) closeDetailsTab(expandedMapTab.key);
        setView(next);
        return { status: 'applied' };
    }, [closeDetailsTab, controlsAvailable, expandedMapTab, setView, view]);
    const mainColumn = usePaneMainColumn();
    const openWide = React.useCallback((): CurrentSessionPresentationIntentResultV1 => {
        if (!controlsAvailable || !canExpandMap) return { status: 'unavailable' };
        openDetailsTab(createSessionWorkMapDetailsTab({ sessionId: props.sessionId }), { intent: 'pinned' });
        // The work takes the chat's place, and gives it back when its tab closes (also after a reload in between).
        if (mainColumn?.canHide) mainColumn.setHidden(true);
        return { status: 'applied' };
    }, [canExpandMap, controlsAvailable, mainColumn, openDetailsTab, props.sessionId]);
    const wideOpen = Boolean(expandedMapTab);
    const wasWideOpen = React.useRef(wideOpen);
    React.useEffect(() => {
        if (wasWideOpen.current && !wideOpen && mainColumn?.hidden) mainColumn.setHidden(false);
        wasWideOpen.current = wideOpen;
    }, [mainColumn, wideOpen]);
    const openMapInDetails = React.useCallback((): CurrentSessionPresentationIntentResultV1 => {
        const result = openWide();
        if (result.status === 'applied') setView('map');
        return result;
    }, [openWide, setView]);
    // One rule for every width: the switch exists only while there is live work to show; an invitation or
    // archived-only Session has nothing to switch.
    const phone = deviceType === 'phone';
    const viewTabs = (
        <SegmentedTabBar
            testIDPrefix="session-work-view"
            accessibilityLabel={t('sessionWork.view.a11y')}
            segmentSizing="equal"
            tabs={[
                { id: 'list' as const, label: t('sessionWork.view.list') },
                { id: 'board' as const, label: t('sessionWork.view.board') },
                { id: 'map' as const, label: t('sessionWork.view.map') },
                ...(hasFlow ? [{ id: 'flow' as const, label: t('sessionWork.view.flow') }] : []),
                { id: 'timeline' as const, label: t('sessionWork.view.timeline') },
            ]}
            activeTabId={view}
            onSelectTab={selectWorkView}
        />
    );
    const crewOffer = useSessionCrewOffer({
        sessionId: props.sessionId, serverId: sessionServerId, session, presented,
        roles: stepRunId === null ? roles : null, own: ownerMetadata !== null && stepRunId === null,
        name: session ? getSessionName(session, sessionServerId) : '',
        title: readSessionCrewTitle(session, roles),
    });
    const roleMenuActions = useSessionWorkMenuActions({
        sessionId: props.sessionId, serverId: sessionServerId, hasReports, crewOffer,
    });
    const { action: saveWorkAction, line: savedWorkLine } = useSaveWorkAsTasks({
        sessionId: props.sessionId, serverId: sessionServerId,
        own: ownerMetadata !== null && stepRunId === null, sources: presented ? sources : null, place: 'pane',
    });
    const canConfigureReviewer = ownerMetadata !== null && !stepRunId;
    const { action: pauseJobAction, line: pausedJobLine } = useWorkJobPause(presented && canConfigureReviewer ? sources : null);
    // Its page stands in the chat, which on a phone is another screen of the same Session.
    const cockpit = useSessionCockpitSurfaceNavigation();
    const canHandOver = session?.owner === undefined && (readHandOverHelpers(projection).length > 0 || readSavedTaskHandoverSelections(sources?.taskItems).length > 0);
    const menuActions = React.useMemo(() => canConfigureReviewer && sessionServerId
        ? [...roleMenuActions, ...(canHandOver ? [{
            id: 'handOver',
            icon: 'users' as const,
            title: t('stayInCharge.handOver'),
            inlineTestID: 'session-work-more.handOver',
            onPress: () => {
                openHandOver({ sessionId: props.sessionId, serverId: sessionServerId });
                if (deviceType === 'phone') cockpit?.switchSurface('chat');
                // Work at full width has the chat's place.
                else if (mainColumn?.hidden) mainColumn.setHidden(false);
            },
        }] : []), {
            id: 'roles.approvalReviewer',
            icon: 'shield-check' as const,
            title: t('roles.delegation.approvalReviewer'),
            inlineTestID: 'session-work-more.roles.approvalReviewer',
            onPress: () => { Modal.show({ component: ApprovalReviewerSheet, props: {
                sessionId: props.sessionId, serverId: sessionServerId, accountScope: lifetime?.scope ?? null,
            } }); },
        }]
        : roleMenuActions, [canConfigureReviewer, canHandOver, cockpit, deviceType, lifetime, mainColumn, props.sessionId, roleMenuActions, sessionServerId]);
    const spendingJob = React.useMemo(() => readWorkSpendingJob(sources?.taskItems), [sources?.taskItems]);
    const { action: usedAction, amount: usedAmount, page: usedPage, close: closeUsed } = useSessionWorkUsed({
        job: spendingJob,
        sessionId: props.sessionId, agentId: sessionAgentId, reportIds: sources?.reportIds,
        recordingPrivacyWithheld: sources?.recordingPrivacyWithheld === true,
        archivedReports, scope: canConfigureReviewer ? lifetime?.scope ?? null : null,
    });
    // The lead this Session reports to is the pane's first fact, its "Managed by" row (lab P1w); the
    // header line says what is going on under it.
    const lineage = useSessionLineage(props.sessionId, sessionServerId);
    const manager = lineage.length > 0 ? lineage[lineage.length - 1]! : null;
    const openManager = React.useCallback(() => {
        if (manager) router.push(buildScopedSessionRouteHref({ sessionId: manager.sessionId, serverId: sessionServerId }) as never);
    }, [manager, router, sessionServerId]);
    const openPutUnder = React.useCallback(() => {
        showPutUnderSessionModal({ sessionId: props.sessionId, serverId: sessionServerId });
    }, [props.sessionId, sessionServerId]);
    const headerLine = React.useMemo(
        () => ({ segments: stepRunId ? [t('sessionWork.step.drivenBy')] : liveLine.length > 0 ? liveLine : [] }),
        // Nothing started says so once, in the pane's own empty state, not again in the header line.
        [liveLine, stepRunId],
    );

    const unavailableText = launcher.unavailableReason === 'machineOffline' && sleepingText ? sleepingText : resolveUnavailableText(launcher, machineName);
    // The offline line's one Retry asks again for everything the pane reads: the machine's presence and the runs.
    const retryManagedRuns = sources?.managedRuns.retry;
    const retryOfflineWork = React.useCallback(() => {
        fireAndForget(retryMachineReachability(), { tag: 'SessionWorkView.retryMachineReachability' });
        retryManagedRuns?.();
    }, [retryManagedRuns]);
    const managedStale = sources?.managedRuns.phase === 'loaded' && sources.managedRuns.refreshFailed;
    const machineNotices = resolveWorkMachineNotices({ machineReachability, nothingYet, unavailableReason: launcher.unavailableReason, managedUnavailable, managedStale });
    // One list by state on every surface (INT r0.4 §6 I4, lab `convo-W1/W8full`, `phone-P5`).
    const previousStateGroups = React.useRef<Readonly<{ sessionId: string; serverId: string | null;
        groups: ReturnType<typeof groupWorkByState> }> | null>(null);
    const fullStateGroups = React.useMemo(() => {
        if (!projection) { previousStateGroups.current = null; return null; }
        const previous = previousStateGroups.current;
        const groups = groupWorkByState(projection, previous?.sessionId === props.sessionId && previous.serverId === sessionServerId ? previous.groups : null);
        previousStateGroups.current = { sessionId: props.sessionId, serverId: sessionServerId, groups };
        return groups;
    }, [projection, props.sessionId, sessionServerId]);
    const workingItems = fullStateGroups?.working;
    const workingAgentRows = React.useMemo(() => {
        if (!workingItems?.length) return EMPTY_ROWS;
        return workingItems.flatMap(item => {
            if (item.status.bucket !== 'working' || item.open.kind !== 'agent_activity') return [];
            const row = agentRowByEntryId.get(item.open.entryId);
            return row ? [row] : [];
        });
    }, [workingItems, agentRowByEntryId]);
    const activityPreviewById = useSessionAgentActivityPreviews({
        sessionId: props.sessionId,
        serverId: sessionServerId,
        session,
        rows: workingAgentRows,
    });
    // Use the report bodies the Work pane already demands. Never match a row by its title or Role.
    const crewReportItems = React.useMemo(() => !hasCrew || !projection ? EMPTY_ITEMS
        : [...projection.sessions, ...projection.archivedSessions], [hasCrew, projection?.sessions, projection?.archivedSessions]);
    const crewReportIds = React.useMemo(() => crewReportItems.flatMap(item =>
        item.open.kind === 'session' ? [item.open.sessionId] : []), [crewReportItems]);
    const crewReportMetadata = useStorage(useShallow(state => crewReportIds.map(id => {
        if (!sessionServerId) return null;
        const report = selectSessionViewShellSessionForRouteState(state, id, sessionServerId);
        return report ? readSessionOwnerMetadataView(report) : null;
    })), { sessions: crewReportIds });
    const crewReportsNamed = useStorage(state => crewReportIds.every(id => {
        const report = sessionServerId ? selectSessionViewShellSessionForRouteState(state, id, sessionServerId) : null;
        return report !== null && report.metadataProjection !== 'displayOnly' && readSessionOwnerMetadataView(report) !== null;
    }), { sessions: crewReportIds });
    // The Home counts this Session's reports before the App has read them; each then says which row it is.
    const liveReportCount = useSessionSelector(props.sessionId, sessionServerId, lead =>
        (lead?.managedSessions?.total ?? 0) - (lead?.managedSessions?.archived ?? 0));
    const crewReportsRead = !archivedReports.loading && crewReportsNamed
        && (projection?.sessions ?? EMPTY_ITEMS).filter(item => item.parentKey === null).length >= liveReportCount;
    const crewReportRoles = React.useMemo(() => new Map(crewReportItems.map((item, index) => [item.key, readSessionRolesV1(crewReportMetadata[index])])),
        [crewReportItems, crewReportMetadata]);
    // Each started Session has a list of its own: edited there, or the Crew it leads.
    const rosterByItemKey = React.useMemo(() => new Map([...crewReportRoles].flatMap(([key, report]) => report?.crew ? [[key, report.crew] as const] : [])),
        [crewReportRoles]);
    const rowIdByItemKey = React.useMemo(() => {
        const ids = new Map<string, string>();
        if (!hasCrew) return ids;
        for (const item of crewReportItems) {
            const rowId = crewReportRoles.get(item.key)?.startedCrewRow?.rowId;
            if (rowId) ids.set(item.key, rowId);
        }
        for (const item of projection?.backgroundRuns ?? EMPTY_ITEMS) {
            if (item.open.kind !== 'agent_activity') continue;
            const entry = entryById.get(item.open.entryId);
            if (entry?.crewRowId) ids.set(item.key, entry.crewRowId);
        }
        return ids;
    }, [crewReportItems, crewReportRoles, entryById, hasCrew, projection?.backgroundRuns]);
    const crewRoster = React.useMemo(() => !hasCrew || !roles?.crew || !fullStateGroups
        ? null
        : projectSessionCrewTree({ rows: roles.crew.rows, branchRowId: roles.crew.branchRowId, groups: fullStateGroups, rowIdByItemKey, rosterByItemKey }),
    [fullStateGroups, hasCrew, roles, rosterByItemKey, rowIdByItemKey]);
    const showsBoard = view === 'board' && projection !== null;
    // On a phone the chat is another screen: the Board carries the line to whoever leads.
    const { selecting, chooseSeveral } = useWorkSelection();
    const writesHere = phone && showsBoard && !selecting && lifetime;
    const [fieldRise, setFieldRise] = React.useState(0);
    const showsFlow = view === 'flow' && projection !== null;
    const showsTimeline = view === 'timeline' && projection !== null;
    const showsList = !(showsBoard || showsFlow || showsTimeline || (view === 'map' && workMap));
    const crewTree = showsList ? crewRoster : null;
    const [missingAccount, setMissingAccount] = React.useState<(CrewRowAccountMissing & {
        serverId: string | null; sessionId: string; accountId: string | undefined;
    })>();
    const accountId = lifetime?.scope.accountId;
    const accountMissing = missingAccount?.serverId === sessionServerId && missingAccount.sessionId === props.sessionId
        && missingAccount.accountId === accountId ? missingAccount : undefined;
    const startCrewMember = useStartCrewMember(props.sessionId, sessionServerId, (rowId, purpose) => {
        const missing = { rowId, purpose, serverId: sessionServerId, sessionId: props.sessionId, accountId,
            onSettled: () => setMissingAccount(current => current === missing ? undefined : current) };
        setMissingAccount(missing);
        selectWorkView('list');
    });
    // Only the Session's owner can start its crew. A Session row is offered until someone starts it; a Subagent row
    // takes work again each time. The key keeps the header still while other work in the pane moves.
    const startableRowsKey = crewRoster === null || ownerMetadata === null ? '[]'
        : JSON.stringify(crewRoster.roots.filter(branch => branch.row.as === 'subagent' || branch.starts.length === 0).map(branch => branch.row.rowId));
    const crewLaunch = React.useMemo((): SessionCrewLaunchRows | null => {
        const startableRowIds: readonly string[] = JSON.parse(startableRowsKey);
        const rows = roles?.crew?.rows.filter(row => startableRowIds.includes(row.rowId) && (row.as === 'subagent' || startCrewMember !== null)) ?? [];
        if (!roles?.crew || rows.length === 0) return null;
        const name = readSourceCrew(roles.crew.source)?.crewName;
        return {
            rows, serverId: sessionServerId, sessionAgentId,
            onStart: rowId => {
                const row = rows.find(candidate => candidate.rowId === rowId);
                if (row?.as === 'subagent') openLauncherRun('delegate', { crewRowId: rowId, title: readSessionCrewRowTitleV1(row) });
                else startCrewMember?.(rowId);
            },
            title: name ? t('sessionWork.crewSetup.fromNamed', { name })
                : t(rows.every(row => row.as === 'subagent') ? 'sessionWork.crewSetup.subagents' : 'sessionWork.crewSetup.crew'),
        };
    }, [openLauncherRun, roles, sessionAgentId, sessionServerId, startCrewMember, startableRowsKey]);
    // The person's own list for this Session (plan F11): the row is offered to this Session, never saved to a Crew.
    const crewScope = lifetime?.scope ?? null;
    const crewRows = roles?.crew?.rows;
    // The row belongs to one Session's own list: this one's, or a started member's.
    const openCrewRow = React.useMemo(() => ownerMetadata === null || crewScope === null ? null
        : (as: 'session' | 'subagent', { row, under, member }: Readonly<{ row?: SessionCrewRowV1; under?: CrewRowPlace; member?: CrewMemberList }> = {}) => {
            const rows = member ? member.roster.rows : crewRows ?? [];
            Modal.show({ component: SessionCrewRowSheet, props: {
                sessionId: member?.sessionId ?? props.sessionId, scope: crewScope, as, row, under,
                usedRoleIds: rows.flatMap(candidate => candidate.roleId ? [candidate.roleId] : []),
                hasChildren: row !== undefined && rows.some(candidate => candidate.parentRowId === row.rowId),
            } });
        }, [crewRows, crewScope, ownerMetadata === null, props.sessionId]);
    const addCrewRow = React.useMemo(() => openCrewRow && ((as: 'session' | 'subagent') => openCrewRow(as)), [openCrewRow]);
    const headerAction = React.useMemo(() => stepRunId ? null : (
        <View style={styles.headerActions}>
            {/* ⤢ (lab `convo-W7`): the map at full size beside the transcript, where there is room. */}
            {canExpandMap && !nothingYet ? (
                <IconButton
                    testID="session-work-expand-map"
                    iconName="arrows-out"
                    variant="plain"
                    accessibilityLabel={t('sessionWork.view.expand')}
                    tooltip={t('sessionWork.view.expand')}
                    onPress={openWide}
                />
            ) : null}
            <View collapsable={false}>
                <SessionAgentsLaunchMenu
                    launcher={launcher}
                    crew={crewLaunch}
                    onAddRow={addCrewRow}
                    onAddTrigger={openTriggers}
                    onKeepGoing={goalControlEntry.available ? goalControlEntry.open : null}
                    unavailableText={unavailableText}
                />
            </View>
        </View>
    ), [addCrewRow, canExpandMap, crewLaunch, goalControlEntry, launcher, unavailableText, nothingYet, openTriggers, openWide, stepRunId, styles.headerActions]);
    const offersChoosing = phone && projection !== null && !showsFlow && !showsTimeline;
    usePaneHeaderSlotContent(React.useMemo(
        () => {
            if (usedPage) return { subpage: { title: t('stayInCharge.usedTitle'), onBack: closeUsed, closes: true } };
            // A finger has no pointer to bring out a card's check: here several are chosen one press after the other.
            const several = offersChoosing ? [{
                id: 'chooseSeveral', icon: 'check-square' as const, title: t('stepIn.selectSeveral'), inlineTestID: 'session-work-more.chooseSeveral',
                onPress: () => { chooseSeveral(); publishPresentationNotice({ key: 'work.chooseSeveral', severity: 'info', message: t('stepIn.pressThose') }); },
            }] : [];
            const actions = [...several, ...(usedAction ? [usedAction] : []), ...menuActions];
            return { line: headerLine, action: headerAction,
                menuActions: [...(saveWorkAction ? [saveWorkAction] : []), ...(pauseJobAction ? [pauseJobAction] : []), ...actions] };
        },
        [chooseSeveral, closeUsed, headerAction, headerLine, menuActions, offersChoosing, pauseJobAction, saveWorkAction, usedAction, usedPage],
    ));
    const listed = React.useMemo(() => listWaitingFirst(crewTree?.groups ?? fullStateGroups), [crewTree, fullStateGroups]);
    // A piece's row names who is on it, so they have no second row beside it. A Crew keeps its own list whole.
    const piecesByWorkerKey = projection?.piecesByWorkerKey;
    const stateGroups = React.useMemo(() => listed && piecesByWorkerKey && piecesByWorkerKey.size > 0 && show === 'everything' && crewTree === null
        ? { ...listed, working: listed.working.filter(item => !isOnWorkPiece({ piecesByWorkerKey }, item.key)), recent: listed.recent.filter(item => !isOnWorkPiece({ piecesByWorkerKey }, item.key)) }
        : listed, [crewTree, listed, piecesByWorkerKey, show]);
    // The helpers whose rows, with their blocks, this list draws. The Crew draws everyone.
    const helperRowKeys = React.useMemo(() => crewTree || !stateGroups ? null
        : new Set(show === 'work' ? [] : [...stateGroups.needsYou, ...stateGroups.working, ...stateGroups.recent].map(({ key }) => key)), [crewTree, show, stateGroups]);
    const recentCount = stateGroups?.recent.length ?? 0;
    // Beside pieces the List has one set of groups: whoever is on none of them stands under the pieces of the same group.
    const agentsByColumn = React.useMemo(() => stateGroups && show === 'everything' && crewTree === null && projection && projection.pieces.length > 0
        ? groupWorkByColumn([...stateGroups.needsYou, ...stateGroups.working, ...stateGroups.recent]) : null, [crewTree, projection, show, stateGroups]);
    const [openColumns, setOpenColumns] = React.useState<ReadonlySet<PieceGroup>>(NO_COLUMNS);
    const shownRecent = React.useMemo(() => agentsByColumn
        ? [...agentsByColumn].flatMap(([column, items]) => readVisibleWorkItems(items, COLUMN_AGENT_ROWS, recentExpanded || openColumns.has(column)))
        : readVisibleWorkItems(stateGroups?.recent ?? EMPTY_ITEMS, RECENT_COLLAPSED_ROWS, recentExpanded), [agentsByColumn, openColumns, recentExpanded, stateGroups]);
    const recentFolds = agentsByColumn ? shownRecent.length < [...agentsByColumn.values()].reduce((count, { length }) => count + length, 0) : shownRecent.length < recentCount;
    // The digest repeats a Session row only where the lab does: one that needs you. A Working or Recent
    // row the list above already shows is not drawn twice (the Map shows no rows, so there it is).
    const listedQuietSessionIds = React.useMemo(() => {
        const ids = new Set<string>();
        if (!stateGroups || showsBoard || showsFlow || showsTimeline || (view === 'map' && workMap)) return ids;
        const bareRecentKeys = fullStateGroups && stateGroups !== fullStateGroups
            ? new Set(stateGroups.recent.map(item => item.key)) : null;
        const crewRecent = bareRecentKeys && fullStateGroups
            ? fullStateGroups.recent.filter(item => !bareRecentKeys.has(item.key)) : EMPTY_ITEMS;
        for (const item of [
            ...(fullStateGroups?.working ?? []),
            ...crewRecent,
            ...shownRecent,
        ]) {
            if (item.open.kind === 'session') ids.add(item.open.sessionId);
        }
        return ids;
    }, [fullStateGroups, shownRecent, showsBoard, showsTimeline, stateGroups, view, workMap]);
    const showAllRecent = React.useCallback((): CurrentSessionPresentationIntentResultV1 => {
        if (!presented || view !== 'list' || recentCount === 0) return { status: 'unavailable' };
        if (!recentFolds) return { status: 'unchanged' };
        setRecentExpanded(true);
        return { status: 'applied' };
    }, [presented, recentCount, recentFolds, view]);
    const recentDisclosure = React.useMemo(() => ({ expanded: recentExpanded, showAll: showAllRecent }), [recentExpanded, showAllRecent]);

    React.useLayoutEffect(() => {
        const address = normalizeSessionAddress(sessionServerId, props.sessionId);
        if (!presentationRef || !address || !presented) return;
        const binding: SessionWorkPresentationBinding = {
            address,
            apply: intent => {
                switch (intent.kind) {
                    case 'work.view.select': return selectWorkView(intent.view);
                    case 'work.recent.show_more': return showAllRecent();
                    case 'work.map.expand': return openMapInDetails();
                }
            },
        };
        presentationRef.current = binding;
        return () => {
            if (presentationRef.current === binding) presentationRef.current = null;
        };
    }, [openMapInDetails, presented, presentationRef, props.sessionId, selectWorkView, sessionServerId, showAllRecent]);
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
    const stopAll = crewTree === null && fullStateGroups && session && sessionServerId
        ? <SessionCrewStopAll sessionId={props.sessionId} serverId={sessionServerId} groups={fullStateGroups} inner={NO_CREW_ROWS} leadsCrew leadStatus={sources?.leadStatus}
            title={sessionNameInCrew(session, roles, sessionServerId)} /> : undefined;
    // Sections without agent-roster rows (Needs you, Archived, etc.) never read streaming
    // `session` or `activityPreviewById`; keep their roster prop stable so React.memo skips them.
    const stableRoster = React.useMemo<WorkRoster>(() => ({
        sessionId: props.sessionId,
        serverId: sessionServerId,
        session: null,
        sessionAgentId: null,
        rowByEntryId: agentRowByEntryId,
        activityPreviewById: EMPTY_STRING_MAP,
        originLabelById: EMPTY_STRING_MAP,
        onOpenItem: pressItem,
        onShowItemInTranscript: showItemInTranscript,
        onOpenPreview: NOOP_SUBAGENT,
        readFullPress: NO_SUBAGENT_FULL_PRESS,
        onLaunchTeammate: null,
    }), [agentRowByEntryId, pressItem, props.sessionId, sessionServerId, showItemInTranscript]);

    const liveRoster = React.useMemo<WorkRoster>(() => ({
        ...stableRoster,
        session,
        sessionAgentId,
        activityPreviewById,
        originLabelById,
        onOpenPreview: pressSubagent,
        readParentRunPress,
        readFullPress: readSubagentFullPress,
        onLaunchTeammate,
    }), [
        activityPreviewById, onLaunchTeammate, readSubagentFullPress,
        pressSubagent, originLabelById, readParentRunPress, session, sessionAgentId, stableRoster,
    ]);

    const readCrewRun = React.useCallback((item: WorkItem): CrewTreeRun | null => {
        const row = item.open.kind === 'agent_activity' ? agentRowByEntryId.get(item.open.entryId) : undefined;
        if (!row) return null;
        const { subagent } = row;
        return {
            row,
            activityPreview: item.status.bucket === 'working' ? activityPreviewById.get(subagent.id) : undefined,
            onPress: () => pressSubagent(subagent),
            readParentRunPress,
            onOpenFull: readSubagentFullPress(subagent),
        };
    }, [activityPreviewById, agentRowByEntryId, readSubagentFullPress, pressSubagent, readParentRunPress]);
    const renderCrewArchivedAction = React.useCallback((item: WorkItem) => item.open.kind === 'session' ? (
        <WorkRowUnarchive sessionId={item.open.sessionId} serverId={sessionServerId} title={item.title} />
    ) : null, [sessionServerId]);

    if (usedPage) return (
        <View style={styles.container}>
            <ScrollView testID="session-work-used-scroll" style={styles.scroll} contentContainerStyle={[styles.content, styles.usedContent, { maxWidth: columnMaxWidth }]}>
                <SaveWorkAsTasksContext.Provider value={saveWorkAction?.onPress ?? null}>{usedPage}</SaveWorkAsTasksContext.Provider>
            </ScrollView>
            {savedWorkLine}
        </View>
    );

    return (
        <View style={styles.container}>
            {machineNotices.offline ? (
                <SurfaceFreshnessLine
                    testID="session-work-machine-offline"
                    tone={sleepingMachine?.tone ?? 'warning'}
                    // The rows below are the last known state: say from when, and offer the one Retry.
                    asOf={managedStale ? sources?.managedRuns.lastSuccessfulReadAt ?? machineLastSeenAt : machineLastSeenAt}
                    action={sleepingMachine ? sleepingMachine.action : { label: t('common.retry'), onPress: retryOfflineWork }}
                    reason={sleepingText ?? (machineName
                        ? t('sessionAgentActivity.roster.machineOffline', { machine: machineName })
                        : t('sessionAgentActivity.roster.machineOfflineUnnamed'))}
                />
            ) : session?.archivedAt != null && (projection?.summary.outstanding ?? 0) > 0 ? (
                <SurfaceFreshnessLine
                    testID="session-work-lead-archived"
                    reason={t('sessionWork.leadArchived', { count: projection?.summary.outstanding ?? 0 })}
                />
            ) : null}
            {machineNotices.runsStale && sources ? (
                <SurfaceFreshnessLine
                    testID="session-work-runs-stale"
                    tone="warning"
                    asOf={sources.managedRuns.lastSuccessfulReadAt}
                    reason={t('sessionWork.runsStale')}
                    action={{ label: t('common.retry'), onPress: sources.managedRuns.retry }}
                />
            ) : null}
            {archivedReports.identityConflictServerId ? (
                <SessionListQueryHomeIdentityRefusal serverId={archivedReports.identityConflictServerId} testID="session-work-archive-home-identity" />
            ) : null}
            {archivedReports.failure || savedTaskReadFailed ? (
                <SurfaceFreshnessLine
                    testID="session-work-archive-failed"
                    tone="warning"
                    reason={t('sessionsList.queryRefreshFailedEmptyDescription')}
                    action={{
                        label: t('common.retry'),
                        onPress: () => {
                            if (archivedReports.failure) fireAndForget(archivedReports.retry(), { tag: 'SessionWorkView.retryArchivedReports' });
                            if (savedTaskReadFailed) sources?.taskItems?.items.refresh?.();
                        },
                    }}
                />
            ) : null}
            <WriteToLeadContext.Provider value={onRevealComposer ?? null}>
            <SaveWorkAsTasksContext.Provider value={saveWorkAction?.onPress ?? null}>
            {/* The views stand on their own line above the work, and stay there while it scrolls: beside the title there is
                no room for four of them and what is going on. */}
            {stepRunId || nothingYet ? null : <View style={[styles.viewTabs, { maxWidth: columnMaxWidth }]}>{viewTabs}{showFilter ? <View style={styles.showFilter}><Text variant="body" numberOfLines={1} style={styles.showCount}>{shownCount}</Text>{showFilter}</View> : null}</View>}
            <PluginUiScrollActivityProvider tracker={nearViewport}>
            <WorkViewportContext.Provider value={workViewport.viewport}>
                {showsTimeline && projection && !sources?.recordingPrivacyWithheld ? (
                    <View style={[styles.scroll, styles.timeline, { maxWidth: columnMaxWidth }]}>
                        {pausedJobLine}
                        <SessionWorkTimeline fills endSpace={writesHere ? WORK_MESSAGE_FIELD_SPACE : undefined} lead={timelineLead} live={projection.summary.outstanding > 0} projection={shownWork ?? projection}
                            sessionId={props.sessionId} serverId={sessionServerId} lifetime={presented ? lifetime ?? null : null}
                            size={phone ? 'phone' : 'pane'} onOpenItem={pressItem} canOpenItem={canOpenItem} />
                    </View>
                ) : <ScrollView
                    ref={scrollRef}
                    testID="session-work-scroll"
                    style={styles.scroll}
                    contentContainerStyle={[styles.content, { maxWidth: columnMaxWidth }, writesHere ? { paddingBottom: WORK_MESSAGE_FIELD_SPACE } : null]}
                    onScroll={(event) => { nearViewport.onScroll(event); workViewport.onScroll(); }}
                    scrollEventThrottle={100}
                    onLayout={(event) => { nearViewport.onLayout(event); workViewport.onLayout(); }}
                    onContentSizeChange={(width, height) => { nearViewport.onContentSizeChange(width, height); workViewport.onContentSizeChange(); }}
                >
                    {sources?.recordingPrivacyWithheld ? (
                        <SurfaceStateCard size="line" kind="empty" title={t('screenCapture.privacy.hiddenSessionsWhileRecording')} />
                    ) : null}
                    {stepRunId ? (
                        <>
                            {/* A workflow step (lab `session-F`): the run it is part of and why nothing is set
                                here; work the step itself started still lists inside its Work section. */}
                            <SessionStepWork runId={stepRunId} serverId={sessionServerId} machineName={machineName}>
                                {!nothingYet && stateGroups ? WORK_STATE_SECTIONS.map((section) => (
                            <WorkStateSection
                                key={section.key}
                                section={section}
                                disclosure={section.key === 'recent' ? recentDisclosure : undefined}
                                items={stateGroups[section.key]}
                                loading={false}
                                titleTailStartByKey={titleTailStartByKey}
                                roster={sectionHasRosterSegment(stateGroups[section.key], agentRowByEntryId) ? liveRoster : stableRoster}
                            />
                        )) : undefined}
                            </SessionStepWork>
                        </>
                    ) : (<>
                    {presented && session && sessionServerId ? <BotTemplateFinishSetup session={session} serverId={sessionServerId}
                        onOpenConnections={props.onOpenConnections} onRevealComposer={props.onRevealComposer}
                        onOpenAutomations={props.onOpenAutomations} /> : null}
                    {/* The top value rows (Managed by, Goal; lab P1w) lie flat on the pane (INT r0.4 §6 I4):
                        page `Item` rows on the flat sheet, on the list's inset. */}
                    <WorkFlatSheet testID="session-work-top">
                        {/* One row, always (lab P1w): its manager, which opens it; or Top level, which is where
                            Put under starts (the session menu's Put under… opens the same chooser). */}
                        <Item
                            testID="session-work-managed-by"
                            title={t('sessionWork.managedBy')}
                            detail={manager ? manager.title : t('entityDragDrop.keyboard.topLevel')}
                            detailEllipsizeMode="tail"
                            onPress={manager ? openManager : openPutUnder}
                        />
                        {/* FIN 04's slot: the Goal row opens the one Goal control, the composer's. */}
                        <SessionGoalValueRow sessionId={props.sessionId} serverId={sessionServerId} entry={goalControlEntry} testID="session-work-goal" />
                        <SessionWorkPlanRow sessionId={props.sessionId} serverId={sessionServerId} />
                        <SessionWorkStepsRow sessionId={props.sessionId} serverId={sessionServerId} />
                    </WorkFlatSheet>
                    {showsList && projection ? <SessionWorkProgress projection={projection} crew={crewTree !== null} rowKeys={helperRowKeys} used={usedAmount} /> : null}
                    {pausedJobLine}
                    {fullStateGroups ? <WorkGoOnLine groups={crewTree?.groups ?? fullStateGroups} besideCrew={crewTree !== null} /> : null}
                    {crewTree && fullStateGroups && roles && session && sessionServerId ? (
                        <SessionCrewTree
                            key={sessionServerId + ':' + props.sessionId}
                            inner={crewTree.roots}
                            groups={fullStateGroups}
                            roles={roles}
                            title={sessionNameInCrew(session, roles, sessionServerId)}
                            sessionId={props.sessionId}
                            serverId={sessionServerId}
                            presented={presented}
                            reportsRead={crewReportsRead}
                            onOpenItem={openItem}
                            onPressWaiting={pressItem}
                            readRun={readCrewRun}
                            renderArchivedAction={renderCrewArchivedAction}
                            accountMissing={accountMissing}
                            onEditRow={openCrewRow ? (row, member) => openCrewRow(row.as, { row, member }) : undefined}
                            onAddRow={openCrewRow ?? undefined}
                            leadAgentId={sessionAgentId}
                            leadStatus={sources?.leadStatus}
                            footer={crewOffer ? <SessionCrewLine offer={crewOffer} /> : undefined}
                        />
                    ) : null}
                    <SessionAgentStartDraftRows sessionId={props.sessionId} serverId={sessionServerId} drafts={startDrafts} onOpen={openStartDraft} />
                    {machineNotices.runsUnavailable ? (
                        <SurfaceStateCard testID="session-work-runs-unavailable" size="line" kind="error"
                            title={t('common.unavailable')}
                            action={sources ? { label: t('common.retry'), onPress: sources.managedRuns.retry } : undefined} />
                    ) : null}
                    {/* With no work yet the invite stands where the list will be (lab `convo-ST`). */}
                    {nothingStarted && !sources?.recordingPrivacyWithheld ? (
                        // In flow above Automations, the invite fits its content: no optical lift to fill the pane.
                        <><HappierSurfaceStateFit.Provider value="content">
                        <View style={styles.empty}>
                            {/* The invite (lab `convo-ST`, "Nothing started yet"): the Agents that can take work
                                here, one way to start and the asks. Without a way to start, the plain empty. */}
                            {launcher.unavailableReason === null ? (
                                <SurfaceStateCard
                                    testID="session-work-empty"
                                    kind="empty"
                                    icon={launcher.agentIds.length > 0 ? (
                                        <View style={styles.marks}>
                                            {launcher.agentIds.slice(0, 3).map((agentId) => (
                                                <ExecutionRunAgentMark key={agentId} agentId={agentId} size={30} />
                                            ))}
                                        </View>
                                    ) : <Icon name="tree-structure" size={28} color={theme.colors.text.secondary} />}
                                    title={t('sessionAgentActivity.roster.empty.title')}
                                    reason={machineName
                                        ? t('sessionAgentActivity.roster.empty.reason', { machine: machineName })
                                        : t('sessionAgentActivity.roster.empty.reasonUnnamed')}
                                    action={{ label: t('session.subagents.panel.newAgentConversation'), onPress: launcher.openConversation }}
                                />
                            ) : null}
                            {launcher.unavailableReason === null ? <WorkInviteAsks launcher={launcher} /> : (
                                <SurfaceStateCard
                                    testID="session-work-empty"
                                    kind="empty"
                                    icon={<Icon name="tree-structure" size={28} color={theme.colors.text.secondary} />}
                                    title={t('sessionWork.empty.title')}
                                    // One message per state: why nothing can start here, with its way out,
                                    // replaces the general description instead of stacking under it.
                                    reason={unavailableText ?? t('sessionWork.empty.reason')}
                                    action={launcher.unavailableReason === 'machineOffline' ? sleepingMachine?.action : undefined}
                                />
                            )}
                        </View>
                        </HappierSurfaceStateFit.Provider>
                        {projection ? <WorkPieceSection projection={projection} onOpenItem={pressItem} /> : null}
                    </>) : showsBoard && projection ? (<>
                        <SessionWorkOverview projection={projection} size="pane" onOpenItem={pressItem} />
                        <SessionWorkBoard projection={projection} show={show} layout={phone ? 'tabs' : 'stacked'} onOpenItem={pressItem} />
                    </>) : showsFlow && projection ? (
                        <SessionWorkFlow projection={projection} show={show} lead={timelineLead} onOpenItem={pressItem} />
                    ) : view === 'map' && workMap && projection ? (
                        <SessionWorkMapView map={workMap} projection={shownWork ?? projection} showFacts={false} agentsOnly={show === 'agents'} testIDPrefix="session-work-map" onOpenItem={openItem} canOpenItem={canOpenItem} />
                    ) : stateGroups ? (<>
                        {projection && show !== 'agents' ? <WorkPieceSection projection={projection} onOpenItem={pressItem} agents={agentsByColumn ?? undefined}
                            workingAction={agentsByColumn ? stopAll : undefined}
                            renderAgents={(column, items) => <WorkStateRows items={items} titleTailStartByKey={titleTailStartByKey}
                                collapsedRows={COLUMN_AGENT_ROWS} expanded={recentExpanded || openColumns.has(column)} agentsAside
                                onShowAll={() => setOpenColumns(open => new Set([...open, column]))} testID={`session-work-agents-${column}`}
                                roster={sectionHasRosterSegment(items, agentRowByEntryId) ? liveRoster : stableRoster} />} /> : null}
                        {show === 'work' ? null : WORK_STATE_SECTIONS.filter(({ key }) => agentsByColumn === null || key === 'archived').map((section) => (
                            <WorkStateSection
                                key={section.key}
                                section={section}
                                disclosure={section.key === 'recent' ? recentDisclosure : undefined}
                                items={stateGroups[section.key]}
                                loadArchivedRowContent={section.key === 'archived'}
                                // Workflow runs are still arriving and nothing else is shown: Working keeps
                                // its place instead of claiming nothing is going.
                                loading={section.key === 'working' && holdWorkingPlace}
                                action={section.key === 'working' ? stopAll : undefined}
                                titleTailStartByKey={titleTailStartByKey}
                                roster={sectionHasRosterSegment(stateGroups[section.key], agentRowByEntryId) ? liveRoster : stableRoster}
                            />
                        ))}
                    </>) : null}
                    {/* After the list, as the lab's coordinator Work ends (P1 `W_COORD`): what the work adds up to. */}
                    {isCoordinator ? (
                        <SessionWorkDigest sessionId={props.sessionId} serverId={sessionServerId} sessionItemById={sessionItemById} listedQuietSessionIds={listedQuietSessionIds} onOpenItem={openItem} />
                    ) : null}
                    {unavailableText && machineNotices.unavailable ? (
                        <SurfaceStateCard
                            testID="session-work-unavailable"
                            size="line"
                            kind="denied"
                            title={unavailableText}
                        />
                    ) : null}
                    {/* Plugin Work-tab sections (e.g. Work › Tasks) and Coming up share Info's inspector anatomy. */}
                    {sessionServerId ? (
                        <View collapsable={false} style={styles.paneEdgeSection}>
                            {/* Laid flat in Session Info's inspector anatomy, so the two side panes cannot drift apart. */}
                            <SidePaneInspectorSections>
                                <SessionWorkPluginSections
                                    sessionId={props.sessionId}
                                    serverId={sessionServerId}
                                    pluginRuntime={props.pluginRuntime}
                                />
                                <SessionWorkComingUp sessionId={props.sessionId} serverId={sessionServerId} onOpenAutomations={props.onOpenAutomations} />
                            </SidePaneInspectorSections>
                        </View>
                    ) : null}
                    </>)}
                </ScrollView>}
            </WorkViewportContext.Provider>
            </PluginUiScrollActivityProvider>
            </SaveWorkAsTasksContext.Provider>
            </WriteToLeadContext.Provider>
            {/* One place in the tree for both, so the line isn't mounted again (and doesn't save again) when the view changes. */}
            <View style={writesHere ? [styles.overField, { bottom: fieldRise }] : null}>{savedWorkLine}</View>
            {projection && fullStateGroups ? <WorkSelectionBar groups={fullStateGroups} pieces={projection.pieces} rise={writesHere ? fieldRise : undefined} /> : null}
            {writesHere ? <WorkMessageField sessionId={props.sessionId} lifetime={lifetime} ground={theme.colors.surface.base} onRise={setFieldRise} /> : null}
        </View>
    );
});

const INVITE_ASKS = ['review', 'plan', 'delegate'] as const;

/**
 * The invite's other ways to start (lab `convo-ST`, "Or ask for a Review · Plan · Delegate"): each ask
 * this Session's backends can take, opening the same composer-first start as the "+" menu.
 */
const WorkInviteAsks = React.memo(function WorkInviteAsks(props: Readonly<{ launcher: SessionAgentLauncher }>) {
    const { launcher } = props;
    const asks = INVITE_ASKS.filter((intent) => launcher.intents.includes(intent));
    if (asks.length === 0) return null;
    return (
        <Text testID="session-work-invite-asks" style={inviteStyles.line}>
            {`${t('sessionWork.invite.orAskFor')} `}
            {asks.map((intent, index) => (
                <React.Fragment key={intent}>
                    {index > 0 ? <Text style={inviteStyles.separator}>{' · '}</Text> : null}
                    <Text
                        testID={`session-work-invite-ask:${intent}`}
                        accessibilityRole="link"
                        style={inviteStyles.link}
                        onPress={() => launcher.openRun(intent)}
                    >
                        {t(`executionRuns.newRun.intents.${intent}`)}
                    </Text>
                </React.Fragment>
            ))}
        </Text>
    );
});

const inviteStyles = StyleSheet.create((theme) => ({
    line: {
        ...Typography.default(),
        ...happierPageTextMetrics('sectionDescription'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
        marginTop: -8,
    },
    separator: {
        color: theme.colors.text.tertiary,
    },
    link: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
}));

type WorkStateSectionSpec = Readonly<{
    key: keyof WorkStateGroups;
    /** "In progress" holds what works and what waits for the person; "Recent" is what has settled. */
    title: () => string;
    countMode: 'quiet' | 'none';
    /** Rows shown before "Show N more" (lab `convo-W2`: Recent stays short); null shows every row. */
    collapsedRows: number | null;
}>;

const RECENT_COLLAPSED_ROWS = 4;
/** How many of those on no piece stand under a group's pieces before one press shows the rest. */
const COLUMN_AGENT_ROWS = 3;
const NO_COLUMNS: ReadonlySet<PieceGroup> = new Set();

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

/** What a state section needs to draw each item through its own row. */
export type WorkRoster = Readonly<{
    sessionId: string;
    serverId: string | null;
    session: Session | null;
    sessionAgentId: string | null;
    rowByEntryId: ReadonlyMap<string, SessionAgentActivityRow>;
    activityPreviewById: ReadonlyMap<string, string>;
    originLabelById: ReadonlyMap<string, string>;
    onOpenItem: (item: WorkItem) => void;
    onShowItemInTranscript: (item: WorkItem) => void;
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

function readVisibleWorkItems(items: readonly WorkItem[], collapsedRows: number | null, expanded: boolean): readonly WorkItem[] {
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
const WorkStateRows = React.memo(function WorkStateRows(props: Readonly<{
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
    const { rowByEntryId } = roster;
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
                ) : groupSessionSubagents(segment.rows).map((group) => (
                    <SessionSubagentGroup
                        key={`${segment.key}:${group.key}`}
                        sessionId={roster.sessionId}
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

function ApprovalReviewerSheet(props: CustomModalInjectedProps & Readonly<{
    sessionId: string; serverId: string; accountScope: ServerAccountScope | null;
}>) {
    const chrome = React.useMemo(() => ({ kind: 'card' as const, title: t('roles.delegation.approvalReviewer'), phonePresentation: 'sheet' as const }), []);
    useModalCardChrome(props.setChrome, chrome);
    return <SessionApprovalReviewerRow sessionId={props.sessionId} serverId={props.serverId} accountScope={props.accountScope} />;
}

/** The saved Crew behind a list, whether it is still that Crew or was edited in a Session. */
function readSourceCrew(source: SessionCrewSourceV1) {
    return source.kind === 'crew' ? source : source.kind === 'session_edit' ? source.crew : undefined;
}

const EMPTY_ITEMS: readonly WorkItem[] = Object.freeze([]);
const NO_CREW_ROWS: React.ComponentProps<typeof SessionCrewStopAll>['inner'] = Object.freeze([]);
const EMPTY_SUBAGENTS: readonly SessionSubagent[] = Object.freeze([]);
const EMPTY_LINE: ReturnType<typeof describeWorkPaneLine> = [];
const EMPTY_ROWS: ReturnType<typeof readSessionAgentActivityRows> = Object.freeze([]);
const EMPTY_STRING_MAP: ReadonlyMap<string, string> = new Map();
const NOOP_SUBAGENT = () => {};
const NO_SUBAGENT_FULL_PRESS = () => null;

function sectionHasRosterSegment(
    items: readonly WorkItem[],
    rowByEntryId: ReadonlyMap<string, SessionAgentActivityRow>,
): boolean {
    for (const item of items) {
        if (item.open.kind === 'agent_activity' && rowByEntryId.has(item.open.entryId)) return true;
    }
    return false;
}
