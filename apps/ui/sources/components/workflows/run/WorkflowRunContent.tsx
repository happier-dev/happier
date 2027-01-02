import type { WorkflowRunGetResultV1, WorkflowRunReplayV1 } from '@happier-dev/protocol/workflows/actionsV1';
import * as React from 'react';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { isBackendTargetKeyV2, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { SkillFromWorkRefusal } from '@/components/settings/skills/add/openSkillFromFinishedWork';
import type { PopoverAnchor } from '@/components/ui/popover';
import { useRetainedPlacement } from '@/modal/components/RetainedModalFrame';
import { useWorkflowNavigation, selectWorkflowNavigationItem } from '../navigation/workflowNavigation';
import { useWorkflowPageNavigationShown, WorkflowPageNavigation } from '../navigation/WorkflowNavigationViews';
import { useMountedScopeActionCommand } from '@/components/approvals/useMountedScopeActionCommand';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useActiveServerAccountScope, useSessionSelector } from '@/sync/domains/state/storage';
import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { normalizeResultPreview } from '@/components/workflows/presentation/resultPreview';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import type { PluginUiWaitingMachine } from '@happier-dev/plugin-ui/advanced';
import type { ManagedMachineIncludedHoursV1 } from '@/sync/ops/machines/managedMachineReadBasis';
import { isSkippedScheduleDate, presentWorkflowRunMachineWait, workflowRunEndShowsFailedSteps, workflowRunWaitingWord } from '@/components/work/status/workflowWorkStatusFacts';
import { HAPPIER_PAGE_METRICS, HappierPressable, projectWorkflowWaitV1 } from '@happier-dev/plugin-ui/presentation';
import {
    type LayoutChangeEvent,
    Platform,
    ScrollView,
    View,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    type StyleProp,
    type ViewStyle,
} from 'react-native';

import {
    type WorkflowDefinitionV1} from '@happier-dev/protocol/workflows/workflowV1';
import {
    type JsonValue} from '@happier-dev/protocol/json/strictJsonValue';
import {
    type WorkflowMaterializedLeafV1} from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import {
    isWorkflowNotSetUpCodeV1,
    WORKFLOW_NOT_SET_UP,
    WORKFLOW_RUN_MACHINE_ENDED_V1,
    WORKFLOW_TESTS_FAILED,
    type WorkflowInvocationRecoveryV1,
    type WorkflowInvocationRecoveryAvailabilityV1,
    type WorkflowRunInvocationIndexV1,
    type WorkflowRunSummaryV1,
    type WorkflowProgressEnvelopeV1,
    workflowWaitDateSettlementReasonV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { formatWorkflowInvocationElapsedLabel } from '@/components/workflows/presentation/workflowUsagePresentation';
import { describeKnownWorkflowRunFailure, resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { Typography } from '@/constants/Typography';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { HEADER_BAND_TITLE_TEXT } from '@/components/ui/layout/headerBand';
import { NavigationLargeTitleProvider } from '@/components/ui/layout/navigationTitleChrome';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { Item } from '@/components/ui/lists/Item';
import { TechnicalDetailsDisclosure, type TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RecordFacts } from '@/components/ui/lists/RecordFacts';
import { ListPresentationProvider, PageColumnProvider, useDeclaredPageColumn } from '@/components/ui/lists/listPresentation';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { Text } from '@/components/ui/text/Text';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { createScrollViewNearViewportTracker } from '@/components/widgets/nearViewport';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import {
    listWorkflowRoomWaitMachineIds,
    canResumeWorkflowRunBoundary,
    isWorkflowAttentionInvocation,
    describeWorkflowInvocationLifecycle,
    describeWorkflowInvocationAttempt,
    describeWorkflowRunState,
    isWorkflowQuestionHold,
    isWorkflowWaitForYouHold,
    isTerminalWorkflowRunState,
    isWorkflowRunStopPending,
    resolveCurrentWorkflowAttempt,
    summarizeWorkflowInvocationCoverage,
    resolveWorkflowRunPrimaryAction,
    formatWorkflowFailureRemedyLabel,
    type WorkflowFailureRemedy,
    type WorkflowInvocationLifecycleContext,
} from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { formatWorkflowWaitTime } from '@/sync/domains/workflows/workflowWaitDate';
import { t } from '@/text';
import { useWorkflowStepEmptyPoolName } from '@/components/sessions/runs/useExecutionRunEmptyPoolName';
import { useStableValueBySignature } from '@/components/sessions/transcript/items/stableValueBySignature';
import { projectWorkflowFlow, resolveWorkflowFlowScopedNodeId, type WorkflowFlowProjection } from '@/components/workflows/flow/workflowFlowProjection';
import { WorkflowFlowView } from '@/components/workflows/flow/WorkflowFlowView';
import { workflowUnreachedStepLabel } from '@/components/workflows/presentation/workflowUnreachedStepLabel';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import type { useRunUseAgain } from './useRunUseAgain';
import { WIDGET_MENU_MAX_HEIGHT_PX } from '@/components/widgets/frame/widgetFrameMenu';
import { WorkflowRunOutcomeEmphasis } from './WorkflowRunOutcomeEmphasis';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { readPressFocusReturnTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import type { CustomModalInjectedProps } from '@/modal';
import { useKeyboardCommand } from '@/keyboard/KeyboardShortcutProvider';
import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { DEFAULT_SESSION_WIDTH_PX } from '@/components/ui/panels/paneBreakpoints';
import { useWorkflowRoomWaitMachines } from './useWorkflowRoomWaitMachines';
import { compareInvocationOrder } from '@/sync/store/domains/workflowRuns';
import type { PaneMainColumnDescriptor } from '@/components/appShell/panes/mainColumn/usePaneMainColumn';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { DetailsTabHeader } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { usePaneHeaderScrollSink } from '@/components/appShell/panes/paneHeaderScroll';
import { useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { VisibleSessionStartFailureContext } from '@/components/sessions/startFailure/sessionStartFailureNotice';
import { SessionInPane } from '@/components/sessions/panes/SessionInPane';
import { useSessionInteractionSource } from '@/sync/domains/state/storage';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useDeviceType } from '@/utils/platform/responsive';
import { useUnistyles } from 'react-native-unistyles';

import { CheckReportImprove } from '../checks/CheckImproveOffer';
import { CHECK_LOOK_STEP_ID } from '../checks/viewCheck';
import { WorkflowInvocationDetail, type WorkflowInvocationDetailProps } from './WorkflowInvocationDetail';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { openRequestWaitingLabel } from '@/components/approvals/openRequestWaitingLabel';
import { WorkflowRunPublicationRequestRow } from './WorkflowRunPublicationRequestRow';
import type { WorkflowRunPublicationRequest } from './useWorkflowRunPublicationRequests';
import type { WorkflowStepOpenRequests } from './useWorkflowStepOpenRequests';
import { useWorkflowCardModal } from './useWorkflowCardModal';
import { WorkflowInvocationList, WorkflowInvocationLoading } from './WorkflowInvocationList';
import { WorkflowRunItems, workflowGoesOverItems } from './WorkflowRunItems';
import { WorkflowRunSteps } from './WorkflowRunSteps';
import { WorkflowAcceptedRunRoles } from './WorkflowRunRoles';
import {
    projectWorkflowAttentionIndexRows,
    projectWorkflowFlowRunStates,
    readWorkflowAuthoredWait,
    formatWorkflowOccurrenceLabel,
    createWorkflowInvocationStructureProjector,
    type WorkflowInvocationStructureEntry,
    type WorkflowOccurrenceCoordinate,
    type WorkflowInvocationOpenedEvidence,
} from './workflowInvocationStructure';
import type { WorkflowSuiteFilmSource } from './WorkflowSuiteReplay';
import { WorkflowSuiteResults, type WorkflowSuiteTestRow } from './WorkflowSuiteResults';
import type { WorkflowSuiteResultsRead } from './useWorkflowSuiteResults';
import { WorkflowTestFilmSection, type WorkflowTestFilmInput } from './WorkflowTestFilmSection';
import {
    countWorkflowSuiteTests,
    listWorkflowSuiteSizes,
    describeWorkflowSuiteBasis,
    describeWorkflowSuiteOutcome,
    describeWorkflowTestOutcome,
    projectWorkflowRecordedStatuses,
    projectWorkflowSuiteTests,
    readWorkflowCommandLastLine,
    type WorkflowSuiteBasis,
    type WorkflowSuiteTest,
} from './workflowSuiteResult';
import { workflowRunStyles as styles } from './workflowRunStyles';
import { WorkflowRunNeedsYouDock } from './WorkflowRunNeedsYouDock';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { readRunningReviewerRuns } from '@/components/reviews/runningReviewerProgress';
import { WorkflowRunReview, type WorkflowRunResultReview } from './WorkflowRunReview';
import { readReturnedLines } from '@/components/results/returnedLines';
import { WorkflowRunReportCard } from './WorkflowRunReportCard';
import { WorkflowRunCameBack } from './WorkflowRunCameBack';
import { WorkflowRunAnswersCard, readWorkflowRunAnswers } from './WorkflowRoundAnswers';
import { resolveWorkflowRunReport } from './workflowRunReport';
import { findQueuedWorkflowRetry, holdsOnlyInterruptedWorkflowSteps, isWorkflowRunParkedOnInterruptedSteps, listWorkflowAttentionSteps, readWorkflowPermissionHold } from './workflowRunResumption';
import { formatWorkflowValueReference } from '../presentation/workflowValuePresentation';
import { workflowStepResultShownByRunReview, projectWorkflowReviewerStatuses } from './workflowRunReviewResult';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { createWorkflowInvocationRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { artifactResourceRoute } from '@/utils/url/resourceRoute';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    formatWorkflowRunOriginLabel,
    formatWorkflowRunOutcomeLabel,
    formatWorkflowRunOutcomeLine,
    formatWorkflowRunOutcomeSentence,
    describeWorkflowSetupOutcome,
    formatWorkflowRunConsequenceSentence,
    describeWorkflowInvocationCause,
    projectWorkflowInvocationRecovery,
    projectWorkflowRunFailure,
    canOpenWorkflowRunFailureInSideChat,
    projectWorkflowRunFailedStep,
    selectWorkflowRunFailureInvocation,
    selectWorkflowRunApprovalPresentation,
    type WorkflowRunFailurePresentation,
    type WorkflowRecoveryContinuation,
} from './workflowRunDetailPresentation';
import { workflowLoopEndedWithWorkLeft } from '../presentation/workflowTriggerRunFoldPresentation';
import { describeWorkflowRunFailedStep, formatQuietSkippedRunRowSubtitle, formatWorkflowRunFailureCauseLine, resolveWorkflowRecoveryChoices, workflowRunOutcomeIsAttention } from './workflowRunDetailPresentation';

/**
 * One managed Run's detail body, shared by the exact Run route, the Automation
 * provenance wrapper and any agent-origin entry.
 *
 * Composition is outcome first: what happened, then what needs you, then the
 * timeline, then technical detail behind deliberate disclosure. Nothing here
 * derives a lifecycle — every status comes from the canonical projection the
 * caller was handed, and a control shows the durable intent it submitted rather
 * than claiming the effect already applied.
 */

const NO_PROGRESS: ReadonlyMap<string, WorkflowProgressEnvelopeV1> = new Map();
const NO_SUITE_TESTS: readonly WorkflowSuiteTest[] = Object.freeze([]);

export type WorkflowRunDetailView = 'activity' | 'flow' | 'items' | 'steps';

/**
 * The durable operations a Run accepts against its `expectedRevision`. The
 * host issues one at a time; while any is unsettled every other one is
 * withdrawn here as busy, so the person cannot race their own request.
 */
export type WorkflowRunOperationKind =
    | 'pause'
    | 'resume'
    | 'cancel'
    | 'retry'
    | 'continue'
    | 'reattach'
    | 'restore_workspace'
    | 'delete';

export type WorkflowRunContentProps = Readonly<{
    viewerCanAct?: boolean;
    /** What happens to the cloud computer being made for this waiting Run (`useWorkflowRunComputerStart`). */
    computerStart?: string | null;
    /** The hours that a computer made for only this Run uses while it is on (`readWorkflowRunOwnComputerHours`). */
    ownComputerHours?: ManagedMachineIncludedHoursV1 | null;
    /** A failed Run's computer that is still there because the Run never started on it, with the one step that ends it. */
    failedStartComputer?: Readonly<{ line: string; action?: Readonly<{ label: string; busy?: boolean; onPress: () => void }> }> | null;
    /** No map can be shown: its content is sealed from this device, there is none to show, or no version reads it any more. */
    mapUnavailable?: 'locked' | 'absent' | 'unreadable';
    /** Occurrence-owned delivery recovery and immutable cause/history, within this page's scroll owner. */
    occurrenceDetails?: React.ReactNode;
    /** The pull request start the occurrence's opened evidence names, for the origin fact. */
    originConversationTrigger?: Parameters<typeof formatWorkflowRunOriginLabel>[1];
    active?: boolean;
    serverId?: string | null;
    /** Exact Session resolved by the canonical conversation owner, including shared conversations. */
    selectedSessionId?: string | null;
    /** Phone's exact invocation route, pushed by the route owner. */
    invocationPage?: boolean;
    reviewOffersRunStop?: boolean;
    renderReviewCard?: (onDiscuss?: () => void, placement?: Readonly<{ compact: boolean; title: string; subtitle: string | null; belowResult?: React.ReactNode }>) => React.ReactNode;
    run: WorkflowRunSummaryV1;
    replay?: WorkflowRunReplayV1;
    onOpenSourceRun?: (runId: string) => void;
    /** Frozen Account-private title; null means explicitly unavailable. */
    title?: string | null;
    /** The Run's name is still being read: the title holds its loading bar, never a fallback word. */
    titlePending?: boolean;
    /** The frozen Machine's display name, as the machine owner resolves it; absent keeps the exact id. */
    machineName?: string | null;
    teamLabel?: string | null;
    starterLabel?: string | null;
    teamAccessLabel?: string | null;
    machineNamePending?: boolean;
    /** Frozen placement opened by the Run read owner; absence makes no compute-placement claim. */
    sessionPlacement?: NonNullable<WorkflowRunSummaryV1['where']>['sessionPlacement'] | null;
    /**
     * Whether the machine owner currently sees that Machine online. Absent
     * means not known here, which states nothing about contact.
     */
    machineReachable?: boolean;
    /** Last actual Machine presence observation; never the current refresh time. */
    machineLastSeenAt?: number | null;
    /** Qualified power/wake presentation from the canonical Machine status owner. */
    machineStatus?: WorkStatusPresentation;
    /** The sleeping computer this Run stands still on, and the one step that helps, from the waiting-machine owner. */
    waitingMachine?: PluginUiWaitingMachine | null;
    /** A quiet observation request, independent of durable Run controls. */
    notificationOperation?: React.ReactNode;
    /** The same start controller's pending/refusal, retained when its composer is dismissed. */
    runAgainStatus?: React.ReactNode;
    /** What the Run brought back when it answers here (a way to help). */
    resultCard?: React.ReactNode;
    /** Bypasses observationFingerprint deduplication on a skipped run ("Run again anyway"). */
    onRunAgainAnyway?: () => void;
    /** Opens a failed Run in Side Chat (Plan F UF4) for interactive debugging. */
    onOpenFailureInSideChat?: (context: Readonly<{ runId: string; errorCode: string | null; summary: string }>) => void;
    /**
     * Shown inside another pane (the Inbox's detail): the host pane is the pane, so the Run opens no
     * details column or right rail of its own, and its header is the title alone, like every other
     * detail there; the Run's controls follow in the body.
     */
    embedded?: boolean;
    /** The page around this Run already names it, leads back and holds Pause, Resume and Stop. */
    underTitle?: boolean;
    /** What that page says above this Run, in one scroll with it: on a phone there is no second place for it. */
    lead?: React.ReactNode;
    /**
     * What the Run waits for is asked in the lead itself, so the phone's bar comes only once the lead has scrolled away.
     * `title` is the question there; without it the bar names the step.
     */
    leadAsks?: Readonly<{ title?: string }>;
    /** The held step the person opened from this page: its review stands over the page, not on a page of its own. */
    reviewInPlace?: boolean;
    /** The frozen definition this Run was admitted with, when it has been read. */
    definition: WorkflowDefinitionV1 | null;
    frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
    /** What became of a suite's tests, from their owner (`useWorkflowSuiteResults`); absent when this Run is no suite. */
    suiteResults?: WorkflowSuiteResultsRead | null;
    /** The tests this Run was asked for and what it ran against, from its accepted context. */
    testBasis?: WorkflowSuiteBasis;
    /** Accepted execution identities, never today's role or engine defaults. */
    materializedLeaves?: readonly WorkflowMaterializedLeafV1[];
    /** The same for the opened piece, which keeps the Agent it began with when its step was given another one. */
    selectedPieceLeaves?: readonly WorkflowMaterializedLeafV1[];
    /** Frozen accepted-context fact, prepared by the Run read owner. */
    rolesChangedForRun?: boolean;
    /** Who changed which step while this Run went on, in words. */
    stepEdits?: ReadonlyMap<string, string>;
    /** The steps somebody took out of this Run while it went on. */
    leftOutSteps?: ReadonlySet<string>;
    onChangeSteps?: () => void;
    taskLink?: Readonly<{ title: string; onPress: () => void }>;
    inputs?: Readonly<Record<string, JsonValue>>;
    /** Names from the Session display owner for the accepted Run's observed executions. */
    sessionDisplayLabelsById?: ReadonlyMap<string, string>;
    /** A frozen source remains a source even after it is deleted. */
    hasSource?: boolean;
    /** Current source existence/access, resolved by the source owner. */
    sourceAction?: Readonly<{ kind: 'edit' | 'open'; onPress: () => void }> | null;
    /** The source action's access is still being checked: its slot is reserved, never drawn. */
    sourceActionPending?: boolean;
    /** Opens trigger editing for an editable saved source. */
    onAddTrigger?: () => void;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    invocationsLoaded: boolean;
    /** True only after the unfiltered history cursor is exhausted. */
    invocationHistoryComplete: boolean;
    selectedInvocationId: string | null;
    /** The newest attempt of the selected step; the selected one itself unless a later attempt replaced it. */
    latestAttemptInvocationId?: string | null;
    /** What the selected step is called where its own name says nothing to the reader. */
    selectedTitle?: string;
    onSelectInvocation: (invocationId: string) => void;
    onSelectStep?: (invocationId: string) => void;
    /**
     * The canonical pane or exact phone page releases selection through the
     * same route owner that made it.
     */
    onDeselectInvocation?: () => void;
    onLoadMoreInvocations?: () => void;
    /** The loaded pages' own records: what Items reads its names, steps and totals from. */
    invocationEvidenceById?: ReadonlyMap<string, WorkflowInvocationOpenedEvidence>;
    canInspectExecution?: boolean;
    loadingMoreInvocations?: boolean;
    /**
     * The next page of that window could not be loaded. Loaded rows stay; this
     * only replaces the paging action with the reason and a Retry that asks for
     * exactly the same page again.
     */
    loadMoreInvocationsFailed?: boolean;
    onLoadMoreAttention?: () => void;
    loadingMoreAttention?: boolean;
    loadMoreAttentionFailed?: boolean;
    /** True while the attention cursor still has another page: the loaded count is partial, never a total. */
    attentionHasMore?: boolean;
    view: WorkflowRunDetailView;
    onChangeView: (view: WorkflowRunDetailView) => void;
    /** Present only when the canonical availability projection permits it. */
    onPause?: () => void;
    onResume?: () => void;
    onCancel?: () => void;
    /**
     * The durable operation the host submitted whose settlement is not yet
     * authoritative. Its own control names the request ("Stopping…"); every
     * other durable control is busy until it settles.
     */
    pendingControl?: WorkflowRunOperationKind | null;
    pendingRetryInvocationId?: string | null;
    /**
     * A stop the canonical owner accepted and has not yet applied.
     *
     * This is durable intent, not transport lifetime: the server keeps an
     * admitted Run active while it marks its live invocations `cancel_requested`
     * and answers `intent: 'cancel_requested'`. Keyed to `pendingControl` the
     * label snapped back to **Stop** the moment the request returned, telling
     * the person to stop a Run that was already stopping.
     */
    cancelRequested?: boolean;
    /** Provider usage, or `null` when the provider supplied none. */
    usageLabel?: string | null;
    resultLabel?: string | null;
    /** A scheduled report awaits delivery and its destination conversation's computer is confirmed offline. */
    originReportWaitingForComputer?: Readonly<{ machineId: string; machineName: string | null }> | null;
    result?: JsonValue;
    /** The Review this Run produced and whether its final output is that Review (the screen's one reading). */
    resultReview?: WorkflowRunResultReview | null;
    /** Exact final-output producer from the encrypted terminal result owner. */
    finalOutputInvocationId?: string | null;
    finalOutputSource?: WorkflowRunGetResultV1['finalOutputSource'];
    /** Earliest failed row from the lifecycle-indexed query owner. */
    firstFailedInvocationId: string | null;
    /** Whether the authoritative lifecycle-indexed failure query has settled. */
    firstFailedInvocationResolution: 'loading' | 'resolved' | 'error';
    /** Same exact cause, step identity and recovery facts consumed by See failures. */
    failurePresentation?: WorkflowRunFailurePresentation | null;
    attentionRecovery?: WorkflowRunFailurePresentation | null;
    failureCause?: WorkflowRunGetResultV1['failureCause'];
    /** The open step stopped because its control wasn't found, in a test that can be repaired. */
    locatorRepair?: React.ReactNode;
    /** The film of the test the open step belongs to. */
    testFilm?: WorkflowTestFilmInput | null;
    /** Where the films of a suite's tests are read, one at a time; absent where the page can't read them. */
    suiteFilms?: WorkflowSuiteFilmSource | null;
    selectedInvocationProgress?: WorkflowProgressEnvelopeV1 | null;
    selectedInvocationComputerWait?: string | null;
    /** The exact prior execution related to a human Wait, resolved by the Run read owner. */
    selectedRelatedExecution?: Readonly<{
        execution: NonNullable<WorkflowProgressEnvelopeV1['execution']>;
        canInspectExecution: boolean;
    }> | null;
    selectedInvocationRecoveryAvailability?: WorkflowInvocationRecoveryAvailabilityV1 | null;
    selectedInvocationRecoveryReadPending?: boolean;
    invocationProgressById?: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    /**
     * Navigable identity for every loaded row, derived by the canonical
     * structure owner from the frozen definition plus the public index. The
     * host supplies it because it also announces selection; when a caller does
     * not, this body derives it through that same owner rather than inventing a
     * second mapping.
     */
    invocationStructure?: ReadonlyMap<string, WorkflowInvocationStructureEntry>;
    flowProjection?: WorkflowFlowProjection | null;
    loopOutcome?: import('@happier-dev/protocol/workflows/workflowProgressV1').WorkflowLoopOutcomeV1 | null;
    catalogRef?: string | null;
    invocationStructureProjector?: ReturnType<typeof createWorkflowInvocationStructureProjector>;
    onOpenSession?: (sessionId: string) => void;
    onOpenExecutionRun?: (runId: string) => void;
    isRunOwner?: boolean;
    onRespondToRequest?: WorkflowInvocationDetailProps['onRespondToRequest'];
    /**
     * Requests whose answer the host has sent and not seen settle. Their
     * controls are withdrawn so an opposite press cannot race that answer.
     */
    pendingRequestIds?: ReadonlySet<string>;
    workspaceHomeDirectory?: string | null;
    onCopyWorkspace?: (directory: string) => void;
    onOpenWorkspace?: (workspaceRefId: string, directory: string) => void;
    onRetrySameConversation?: () => void;
    onRetryFreshAgent?: () => void;
    /** Repeat an Action or structural frame with its original input; it has no conversation to choose. */
    onRetry?: () => void;
    /** Repeat the selected attempt with an input the person reviewed instead of the original. */
    onRetryWithReplacement?: (input: WorkflowRecoveryContinuation) => void;
    onReattach?: () => void;
    /**
     * The continuation the execution owner already prepared for this attempt:
     * its objective, result contract and selected recorded context. Ordinary
     * recovery therefore needs no prompt reconstruction.
     *
     * The host projects this from the same opened progress this body projects
     * its recovery from, and supplies it so the host's decision to offer
     * `onContinuePrepared` and this body's presentation cannot disagree.
     */
    preparedRecovery?: WorkflowInvocationRecoveryV1 | null;
    onContinuePrepared?: (choice: WorkflowRecoveryContinuation) => void;
    /**
     * Whether this exact attempt's unknown prior effects have been acknowledged.
     * Continuation and retry stay refused until they are; no blanket consent
     * exists and the acknowledgement never survives a change of selection.
     */
    uncertaintyAcknowledged?: boolean;
    onAcknowledgeUncertainPriorEffects?: () => void;
    onStartReviewedNewRun?: () => void;
    onRunWithAnotherAgent?: () => void;
    onRestoreWorkspace?: () => void;
    onDelete?: () => void;
    onRunAgain?: () => void;
    onRunAgainFromMenu?: () => void;
    /** Starts a new Run of this suite with only the tests that failed or could not be set up here. */
    onRunFailedTests?: () => void;
    /** Opens the Run's Machine at the page its failure's remedy names (administrator access, or its setup). */
    onOpenMachineRemedy?: (remedy: WorkflowFailureRemedy) => void;
    /** Opens the workflow this Run came from to fix the selected failed step and re-run from it (Plan D `UD4`). */
    onDebugInEditor?: () => void;
    /** Starts the next round with the same participants and this round's results as context. */
    onAnotherRound?: () => void;
    /** Where the Run again composer anchors on wide layouts: the button itself, as Run now does. */
    runAgainAnchorRef?: React.RefObject<View | null>;
    onSaveAsWorkflow?: () => void;
    saveAsWorkflowPending?: boolean;
    /** Start again with this finished Run's setup or team; each opens its editor, unsaved. */
    useAgain?: ReturnType<typeof useRunUseAgain>;
    /** A finished Run can become a Skill, or its row says why this one can't. */
    saveAsSkill?: Readonly<{ refusal: SkillFromWorkRefusal | null; onPress: (anchor?: PopoverAnchor) => void }>;
    deleteBlockedByCustody?: boolean;
    /**
     * Approvals this Run's result publication is waiting on (`useWorkflowRunPublicationRequests`). Each
     * opens that exact request in the App’s approval review.
     */
    publicationRequests?: readonly WorkflowRunPublicationRequest[];
    onOpenPublicationRequest?: (request: WorkflowRunPublicationRequest) => void;
    /** What waiting steps' own Sessions ask for, by invocation id (`useWorkflowStepOpenRequests`); opened the same way. */
    stepOpenRequests?: WorkflowStepOpenRequests;
    /**
     * True only while this mounted instance is showing the completion moment it
     * observed. Its owner is `useWorkflowCompletionMoment`, which decides the
     * haptic and this emphasis together and resolves reduced motion to the
     * final semantic state with no emphasis at all.
     */
    completionEmphasis?: boolean;
    errorLabel?: string | null;
    /**
     * Whether `errorLabel` interrupts something the person just did or reports
     * something they are waiting on. It comes from the canonical Workflow
     * problem owner so a wait does not assertively interrupt a screen reader.
     */
    errorSemantics?: 'alert' | 'status';
    errorDetails?: readonly TechnicalDetailsLine[];
    /** `errorLabel` says why the Run failed, so the outcome doesn't say it a second time. */
    errorIsFailureReason?: boolean;
    /** Re-run the screen's one canonical detail/index/attention load. */
    onReload?: () => void;
    reloadLabel?: string;
    reloadBusy?: boolean;
    selectedContentUnavailable?: boolean;
    /** The selected read has one presentation owner; Review takes placement when present. */
    selectedReadState?: React.ReactNode;
    contentContainerStyle?: StyleProp<ViewStyle>;
    testIDPrefix?: string;
}>;

/**
 * The phone review card, handed to the canonical modal owner over its exact step page.
 */
function WorkflowReviewCardModal(props: Readonly<{
    card: React.ReactNode;
    contentSized: boolean;
    headerActions?: React.ReactNode;
    headerTrailing?: React.ReactNode;
    subtitle: string | null;
}> & CustomModalInjectedProps): React.ReactElement {
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        scrollHost: props.contentSized ? 'overlay' as const : 'body' as const,
        bodyScroll: props.contentSized ? 'auto' as const : 'none' as const,
        // Hold navigation and the step's own actions are one line of the header's actions, which a phone
        // card lays out at the card's full width beneath the title (the header owner's phone rule).
        actions: props.headerTrailing
            ? <View style={[styles.actions, styles.holdPager]}>{props.headerTrailing}{props.headerActions}</View>
            : props.headerActions ?? null,
        subtitle: props.subtitle,
    }), [props.contentSized, props.headerActions, props.headerTrailing, props.subtitle]));
    return <View style={[{ ...(props.contentSized ? {} : { flex: 1 }), minHeight: 0, minWidth: 0 }, styles.reviewSheet]}>{props.card}</View>;
}

/** The selected leaf's own Session grants decide Discuss; Run write access never grants chat. */
/** The modal body for a Run's quiet settings; the card's own close dismisses it. */
function RunDetailsSheet(props: Readonly<{ content: React.ReactNode }>): React.ReactElement {
    return <View style={styles.sheetBody}>{props.content}</View>;
}

type WorkflowSelectedDetailInput = Omit<WorkflowInvocationDetailProps,
    'continuationText' | 'onChangeContinuationText' | 'replacementText' | 'onChangeReplacementText'>;

function WorkflowSelectedDetail(props: Readonly<{
    detail: WorkflowSelectedDetailInput;
    sessionId: string | null;
    serverId?: string | null;
    active: boolean;
    phone: boolean;
    inlineHeader: boolean;
    title: string;
    subtitle: string | null;
    headerActions?: React.ReactNode;
    headerTrailing?: React.ReactNode;
    /** The same hold navigation for a page's own inline header, which also names the next hold. */
    inlineHeaderTrailing?: React.ReactNode;
    onClose?: () => void;
    identity: string;
    recoveryTexts: Map<string, Readonly<{ continuation?: string; replacement?: string }>>;
    renderReviewCard?: WorkflowRunContentProps['renderReviewCard'];
    focusReturnRef: React.RefObject<FocusReturnTarget>;
}>): React.ReactElement | null {
    const [recoveryText, setRecoveryText] = React.useState(() => props.recoveryTexts.get(props.identity));
    const changeRecoveryText = (field: 'continuation' | 'replacement', next: string) => {
        const updated = { ...props.recoveryTexts.get(props.identity), [field]: next };
        props.recoveryTexts.set(props.identity, updated);
        setRecoveryText(updated);
    };
    const detail: WorkflowInvocationDetailProps = { ...props.detail,
        continuationText: recoveryText?.continuation,
        replacementText: recoveryText?.replacement,
        onChangeContinuationText: next => changeRecoveryText('continuation', next),
        onChangeReplacementText: next => changeRecoveryText('replacement', next),
    };
    const source = useSessionInteractionSource(props.sessionId ?? '', props.serverId);
    const interaction = deriveTranscriptInteractionFromSession(source ?? {});
    const executeCommand = useKeyboardCommand();
    // A step shown on its own inside a host pane goes back to its run on the title line, when the host
    // hands one over (a Work peek); a page's own chrome otherwise owns Back.
    const BackControl = useNavigationBackControl();
    const layoutActive = useLayoutPresentationActive();
    const active = props.active && layoutActive;
    const [reviewDismissed, setReviewDismissed] = React.useState(false);
    const [focusRequested, setFocusRequested] = React.useState(false);
    const discuss = React.useCallback(() => {
        setReviewDismissed(true);
        setFocusRequested(true);
    }, []);
    const card = props.renderReviewCard?.(props.sessionId !== null && interaction.canSendMessages ? discuss : undefined,
        { compact: props.phone, title: props.title, subtitle: props.subtitle,
            // In a pane the facts scroll with the value, so the decision stays pinned under them.
            ...(props.phone ? {} : { belowResult: <WorkflowInvocationDetail {...detail} resultShownAbove insideReviewCard /> }) }) ?? null;
    const reviewShown = card !== null && !reviewDismissed;
    const reviewOpen = props.phone && active && reviewShown;
    // The held review is one mounted card whether it sits in the step's pane or in the phone's sheet, so a
    // width change keeps its unsubmitted text, selection and focus (QA-LAYOUT J18).
    const renderCard = React.useCallback(() => card, [card]);
    const retainedCard = useRetainedPlacement<null>(renderCard);
    const cardSlot = React.useMemo(() => retainedCard.mount(null), [retainedCard.mount]);
    const paneHeaderScroll = usePaneHeaderScrollSink();
    // A step without its own conversation ends the page: its last facts scroll clear of the phone's floating chrome.
    const { theme } = useUnistyles();
    const chromeClearance = useFloatingChromeClearance();
    const inspectorClearance = props.sessionId === null && chromeClearance > 0
        ? { paddingBottom: theme.space.s16 + chromeClearance } : null;
    const reportInspectorScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        paneHeaderScroll?.reportTopDistance(event.nativeEvent.contentOffset.y);
    }, [paneHeaderScroll]);
    useWorkflowCardModal({
        open: reviewOpen, component: WorkflowReviewCardModal,
        props: card === null ? null : { card: cardSlot, contentSized: props.detail.progress?.blockKind === 'wait',
            headerActions: props.headerActions, headerTrailing: props.headerTrailing, subtitle: props.subtitle }, identity: props.identity,
        title: props.title, subtitle: props.subtitle ?? undefined, testID: `${props.detail.testIDPrefix}-review-modal`,
        phonePresentation: 'sheet',
        focusReturnRef: props.focusReturnRef,
        onRequestClose: () => {
            setReviewDismissed(true);
            // A hold with no conversation has nothing below its tray but the Run: closing it is back on the Run.
            if (props.sessionId === null) props.onClose?.();
        },
    });
    React.useEffect(() => {
        if (!focusRequested || reviewOpen || !active) return;
        executeCommand('composer.focus');
        setFocusRequested(false);
    }, [executeCommand, focusRequested, active, reviewOpen]);
    const reopenReview = reviewDismissed && card !== null ? <HappierPressable
        testID={`${props.detail.testIDPrefix}-open-review`} accessibilityRole="button"
        disabled={!active}
        onPress={() => setReviewDismissed(false)} style={[styles.actionTarget, styles.reopenReview]}>
        <Text style={styles.action}>{t('workflows.run.openReview')}</Text>
    </HappierPressable> : null;
    // A hold with no conversation belongs over the Run, not an empty step page.
    // Keep this owner mounted for sheet dismissal/reopening and draft continuity.
    // The card renders here, the one position its pane and its sheet share; dismissing the review retires it.
    const withRetainedCard = (content: React.ReactNode) => <>
        <React.Fragment key="content">{content}</React.Fragment>
        {reviewShown ? retainedCard.body : null}
    </>;
    if (props.phone && props.sessionId === null && card !== null) return withRetainedCard(null);
    return withRetainedCard(<FloatingChromeClearedFrame
        style={{ flex: 1, minHeight: 0, minWidth: 0 }}
        enabled={Platform.OS === 'web' && !props.phone && (reviewShown || props.sessionId !== null)}>
        {props.phone ? <PaneHeader testID={`${props.detail.testIDPrefix}-selected-header`}
            // The step's name wraps whole: it is what tells this step from its siblings.
            title={props.title} subtitle={props.subtitle} size="large" titleNumberOfLines={null} onClose={props.onClose}
            actions={reviewOpen ? undefined : props.headerActions} lineTrailing={reviewOpen ? undefined : props.headerTrailing} /> : null}
        {!props.phone && props.inlineHeader ? <DetailsTabHeader
            testID={`${props.detail.testIDPrefix}-selected-header`} title={props.title}
            leading={BackControl ? <BackControl style={null} /> : undefined}
            actions={props.headerActions} metaTrailing={props.inlineHeaderTrailing}
            meta={props.subtitle ? [{ key: 'invocation', text: props.subtitle }] : undefined} /> : null}
        {reopenReview}
        {/* The held result stays bounded above its own conversation, with the composer at the pane's foot. */}
        {!props.phone && reviewShown ? <View testID={`${props.detail.testIDPrefix}-inspector`} accessibilityLabel={props.title}
            style={[props.sessionId === null ? styles.scroll : [styles.inspectorAboveConversation, styles.reviewAboveConversation], styles.reviewRegion]}>
            {cardSlot}
        </View> : <ScrollView testID={`${props.detail.testIDPrefix}-inspector`} accessibilityLabel={props.title}
            // The inspector is the body under the step's header: its scroll drives that header's shade.
            onScroll={paneHeaderScroll ? reportInspectorScroll : undefined} scrollEventThrottle={16}
            style={props.sessionId === null ? styles.scroll : styles.inspectorAboveConversation}
            contentContainerStyle={[styles.inspectorContent, inspectorClearance]}>
            <WorkflowInvocationDetail {...detail} />
        </ScrollView>}
        {props.sessionId === null ? null : <VisibleSessionStartFailureContext.Provider value={
            detail.recovery.failureCause?.kind === 'reported_failure' && detail.recovery.failureCause.providerKeyRefused
                && detail.recovery.failureCause.headline ? detail.recovery.failureCause.runtimeIssue ?? null : null
        }><SessionInPane sessionId={props.sessionId}
            serverId={props.serverId} active={active && !reviewOpen} composer
            composerPlaceholder={t('workflows.run.stepComposerPlaceholder')} /></VisibleSessionStartFailureContext.Provider>}
    </FloatingChromeClearedFrame>);
}

/**
 * The paging control for this body's two inline paging sites.
 *
 * A continuation that failed is not a lost window: every row already read
 * stays, and only the action becomes its reason plus a Retry for exactly the
 * same page. A page in flight withdraws the action rather than letting a second
 * press ask again.
 */
function WorkflowRunPagingAction(props: Readonly<{
    testIDPrefix: string;
    onLoadMore: () => void;
    loading: boolean;
    failed: boolean;
}>): React.ReactElement {
    if (props.failed) {
        // The one shared inline notice (OWNER-UI-1115B A2), announced because it appears after the rows.
        return (
            <View style={styles.section}>
                <SurfaceStateCard
                    testID={`${props.testIDPrefix}-load-more-error`}
                    size="line"
                    kind="error"
                    title={t('workflows.loadFailedBody')}
                    accessibilitySemantics="alert"
                    action={{
                        label: t('workflows.retry'),
                        onPress: props.onLoadMore,
                        disabled: props.loading,
                        testID: `${props.testIDPrefix}-load-more-retry`,
                    }}
                />
            </View>
        );
    }
    return (
        <HappierPressable
            testID={`${props.testIDPrefix}-load-more`}
            accessibilityRole="button"
            disabled={props.loading}
            onPress={props.onLoadMore}
            style={({ pressed }) => [styles.actionTarget, pressed ? styles.pressed : null]}
        >
            <Text style={styles.action}>
                {props.loading ? t('common.loading') : t('workflows.run.loadMore')}
            </Text>
        </HappierPressable>
    );
}

const ITEMS_WIDTH_STYLE = { maxWidth: HAPPIER_PAGE_METRICS.columnMaxWidthPx.dashboard } as const;

export function WorkflowRunContent(props: WorkflowRunContentProps): React.ReactElement {
    const viewerCanAct = props.viewerCanAct !== false;
    const inInvocationAttentionWindow = viewerCanAct ? undefined : false;
    const testIDPrefix = props.testIDPrefix ?? 'workflow-run';
    const { theme } = useUnistyles();
    const presentEngine = useRoleEnginePresentation(props.serverId, { recorded: true });
    const readConfiguredAgentTitle = React.useCallback((agentTargetKey: string) =>
        presentEngine({ agentTargetKey }).configuredAgentTitle, [presentEngine]);
    const [technicalOpen, setTechnicalOpen] = React.useState(false);
    const [notifyOpen, setNotifyOpen] = React.useState(false);
    const operationPending = props.pendingControl !== null && props.pendingControl !== undefined;
    const readingWidthStyle = useLayoutMaxWidthStyle();
    // The items' picture and Board take the page's width.
    const maxWidthStyle = props.view === 'items' ? ITEMS_WIDTH_STYLE : readingWidthStyle;
    const declaredColumn = useDeclaredPageColumn();
    const outlineColumnStyle = React.useMemo(() => [styles.outlineColumn, maxWidthStyle], [maxWidthStyle]);
    /**
     * Wide layouts keep the selected detail in a neighbouring inspector beside
     * the outline; compact ones present it through the canonical modal (UX
     * §3.2, §4.5). Both read the same selection and the same reviewed buffers.
     */
    const sidePanesAvailable = useDetailsPaneAvailable();
    const detailsPaneAvailable = sidePanesAvailable && props.embedded !== true;
    const phone = useDeviceType() === 'phone';
    const pageSectionStyle = phone ? styles.pageSectionSheet : styles.pageSection;
    const accountLifetime = useWorkflowAccountLifetime();
    const standaloneScope = useActiveServerAccountScope(props.serverId ?? null, accountLifetime === undefined);
    const navigationScope = accountLifetime === undefined ? standaloneScope : accountLifetime?.scope ?? null;
    const presentsAnotherAccount = navigationScope?.accountId !== props.run.ownerAccountId;
    const presentStepEngine = React.useCallback<ReturnType<typeof useRoleEnginePresentation>>((engine, size) => {
        const presentation = presentEngine(engine, size);
        if (!presentsAnotherAccount || !engine || presentation.configuredAgentTitle || !isBackendTargetKeyV2(engine.agentTargetKey)) return presentation;
        // An Agent its owner set up is in nobody else's catalog, which doesn't make it unavailable.
        const target = parseBackendTargetKeyV2(engine.agentTargetKey);
        const setUpByOwner = target.kind === 'backend' ? target.sourceKind === 'configured' : target.definitionId !== undefined;
        return setUpByOwner ? { ...presentation, label: formatAgentLikeIdForDisplay(engine.agentTargetKey) } : presentation;
    }, [presentEngine, presentsAnotherAccount]);
    // The Review the embedded summary shows: when the Run's final output names it, that Review is the Run's result,
    // opened from the header, and no step pane prints its raw record (U8 R4 R1, R2).
    const producedReviewId = props.resultReview?.reviewId ?? null;
    const finalOutputIsReview = props.resultReview?.isResult === true;
    const reviewers = React.useMemo(() => projectWorkflowReviewerStatuses(props.resultReview?.reviewers), [props.resultReview?.reviewers]);
    const router = useRouter();
    const selectPage = React.useCallback((id: string) => {
        if (id === 'flow' || id === 'items' || id === 'steps' || id === 'activity') props.onChangeView(id);
    }, [props.onChangeView]);
    const itemsScrollRef = React.useRef<ScrollView | null>(null);
    const itemsScrollTracker = React.useMemo(() => createScrollViewNearViewportTracker(itemsScrollRef, false), []);
    const goesOverItems = React.useMemo(() => workflowGoesOverItems(props.definition, props.frozenChildren), [props.definition, props.frozenChildren]);
    // Every view of a Run that can never be read is the same header, so there is nothing to switch between.
    const viewsShown = props.mapUnavailable !== 'unreadable' || props.invocations.length > 0;
    const navigation = useWorkflowNavigation({ pageKind: 'workflowRun', runItemsAvailable: goesOverItems, identity: props.run.id, scope: navigationScope,
        activeId: props.view,
        // Under another page's title the pages stand in the page: a bar of their own would lie over that page's foot.
        phone, phoneStepOpen: props.underTitle === true, presented: props.active !== false && viewsShown,
        selectPage });
    const executeNavigation = useMountedScopeActionCommand(navigationScope);
    // The navigation owner's one answer to whether page tabs show, so a row with nothing in it never keeps its space.
    const navigationShown = useWorkflowPageNavigationShown(navigation, phone, props.underTitle === true) && viewsShown;
    // One identity for the page tabs, so live progress does not re-render them.
    const selectNavigation = React.useCallback((id: string) => selectWorkflowNavigationItem(executeNavigation, navigation.model, id),
        [executeNavigation, navigation.model]);
    /**
     * Where focus returns when the compact modal closes: the exact row or node
     * whose press selected the invocation. Recorded at the press, because by
     * the time the modal opens the selection has already moved.
     */
    const detailFocusReturnRef = React.useRef<FocusReturnTarget>(null);
    const { onSelectInvocation, onSelectStep = onSelectInvocation } = props;
    const selectInvocation = React.useCallback((invocationId: string, event?: unknown) => {
        detailFocusReturnRef.current = readPressFocusReturnTarget(event);
        onSelectInvocation(invocationId);
    }, [onSelectInvocation]);
    const selectStep = React.useCallback((invocationId: string, event?: unknown) => {
        detailFocusReturnRef.current = readPressFocusReturnTarget(event);
        onSelectStep(invocationId);
    }, [onSelectStep]);
    /**
     * Half-written recovery text, owned above the selected detail.
     *
     * The buffers are keyed by the exact invocation, so they can never be shown
     * against a different attempt, and they outlive the detail's presentation:
     * a resize that moves the detail between the inspector and the modal, or a
     * Run change, cannot lose someone's own words. This is the one reviewed
     * buffer, not a second recovery store, and nothing here is persisted.
     */
    const [recoveryTexts] = React.useState(() => new Map<string, Readonly<{ continuation?: string; replacement?: string }>>());

    // Whether the lead, with the question it asks, has scrolled out above the page.
    const leadHeightRef = React.useRef(0);
    const [leadPassed, setLeadPassed] = React.useState(false);
    const measureLead = React.useCallback((event: LayoutChangeEvent) => { leadHeightRef.current = event.nativeEvent.layout.height; }, []);
    const followLead = React.useCallback((offset: number) => setLeadPassed(leadHeightRef.current > 0 && offset >= leadHeightRef.current), []);
    // Another view starts at its top; one that goes back to where it was reports that scroll itself.
    React.useLayoutEffect(() => setLeadPassed(false), [props.view]);
    const activityListRef = React.useRef<VirtualizedListRef | null>(null);
    const activityScrollOffsetRef = React.useRef(0);
    const flowScrollRef = React.useRef<ScrollView | null>(null);
    const flowScrollOffsetRef = React.useRef(0);
    const captureActivityScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        activityScrollOffsetRef.current = event.nativeEvent.contentOffset.y;
        followLead(event.nativeEvent.contentOffset.y);
    }, [followLead]);
    const captureFlowScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        flowScrollOffsetRef.current = event.nativeEvent.contentOffset.y;
        followLead(event.nativeEvent.contentOffset.y);
    }, [followLead]);
    const captureStepsScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        followLead(event.nativeEvent.contentOffset.y);
    }, [followLead]);
    React.useLayoutEffect(() => {
        // The Map now keeps its scroll container while a different Run loads.
        if (flowScrollOffsetRef.current <= 0) return;
        flowScrollOffsetRef.current = 0;
        flowScrollRef.current?.scrollTo({ y: 0, animated: false });
    }, [props.run.id, props.serverId]);
    React.useEffect(() => {
        if (props.view !== 'activity' || activityScrollOffsetRef.current <= 0) return;
        void activityListRef.current?.scrollToOffset({
            offset: activityScrollOffsetRef.current,
            animated: false,
        });
    }, [props.view]);
    React.useEffect(() => {
        if (props.view !== 'flow' || flowScrollOffsetRef.current <= 0) return;
        flowScrollRef.current?.scrollTo({
            y: flowScrollOffsetRef.current,
            animated: false,
        });
    }, [props.view]);
    const flowProjection = React.useMemo(
        () => props.flowProjection !== undefined ? props.flowProjection
            : props.definition === null ? null : projectWorkflowFlow(props.definition, props.frozenChildren, undefined, { presentation: 'run' }),
        [props.definition, props.flowProjection, props.frozenChildren],
    );
    const structureProgressById = React.useMemo(() => {
        if (props.selectedInvocationId === null || props.selectedInvocationProgress == null) return props.invocationProgressById;
        if (props.invocationProgressById?.get(props.selectedInvocationId) === props.selectedInvocationProgress) return props.invocationProgressById;
        const progress = new Map(props.invocationProgressById);
        progress.set(props.selectedInvocationId, props.selectedInvocationProgress);
        return progress;
    }, [props.invocationProgressById, props.selectedInvocationId, props.selectedInvocationProgress]);
    const runningReviewers = React.useMemo(() => producedReviewId === null ? undefined : readRunningReviewerRuns(props.invocations.map(
        ({ id, lifecycle }) => ({ lifecycle, progress: structureProgressById?.get(id) })), props.run.machineId),
    [producedReviewId, props.invocations, props.run.machineId, structureProgressById]);
    const structureProjector = React.useMemo(() => props.invocationStructureProjector
        ?? createWorkflowInvocationStructureProjector({ definition: props.definition,
            frozenChildren: props.frozenChildren, materializedLeaves: props.materializedLeaves,
            inputs: props.inputs, serverId: props.serverId,
            resolveAgentLabel: targetKey => presentEngine({ agentTargetKey: targetKey }).label }),
    [presentEngine, props.invocationStructureProjector, props.definition, props.frozenChildren, props.materializedLeaves, props.inputs, props.serverId]);
    const derivedStructure = React.useMemo(
        () => (props.invocationStructure !== undefined
            ? props.invocationStructure
            : structureProjector({
                invocations: props.invocations,
                ...(structureProgressById === undefined
                    ? {}
                    : { progressByInvocationId: structureProgressById }),
            })),
        [structureProjector, structureProgressById, props.invocationStructure, props.invocations],
    );
    const stopPending = isWorkflowRunStopPending({ ...props.run, cancelRequested: props.cancelRequested });
    const runEnded = isTerminalWorkflowRunState(props.run.state) && !stopPending;
    const suiteResults = props.suiteResults ?? null;
    const selection = props.testBasis?.selection;
    const suiteTests = React.useMemo(() => props.definition === null || suiteResults === null ? NO_SUITE_TESTS
        : projectWorkflowSuiteTests({ definition: props.definition, settled: runEnded, memberResults: suiteResults.results,
            selection, invocations: props.invocations, structure: derivedStructure }),
    [derivedStructure, props.definition, props.invocations, runEnded, selection, suiteResults]);
    const suiteSizes = React.useMemo(() => props.definition === null || suiteTests.length === 0 ? undefined : listWorkflowSuiteSizes(props.definition), [props.definition, suiteTests]);
    const suiteCounts = React.useMemo(() => countWorkflowSuiteTests(suiteTests), [suiteTests]);
    const showsSuiteResults = suiteTests.length > 0 || suiteResults?.retry !== undefined;
    const roomWaitMachines = useWorkflowRoomWaitMachines(listWorkflowRoomWaitMachineIds(props.invocations, structureProgressById),
        props.serverId ?? undefined);
    const queuedRetry = findQueuedWorkflowRetry(props);
    const machineWait = presentWorkflowRunMachineWait(props.run.state,
        { reachable: props.machineReachable, name: props.machineName ?? props.run.machineId,
            namePending: props.machineNamePending, start: props.computerStart }, props.run.startWaitReason);
    const retryContinues = props.pendingRetryInvocationId != null || queuedRetry !== undefined;
    const resumingInvocationId = props.pendingRetryInvocationId ?? (machineWait === null ? queuedRetry?.id : undefined);
    const resumingLabel = resumingInvocationId === undefined ? null : t('session.resuming');
    const projectedStatuses = React.useMemo(() => {
        const recorded = projectWorkflowRecordedStatuses({ definition: props.definition, reviewers,
            tests: suiteTests, invocations: props.invocations, structure: derivedStructure, progressById: structureProgressById,
            frozenChildren: props.frozenChildren, roomWaitMachines, inAttentionWindow: inInvocationAttentionWindow });
        if (!props.stepOpenRequests?.size && (resumingInvocationId === undefined || resumingLabel === null)) return recorded;
        const statuses = new Map(recorded);
        // The step's Session asks for this request, which names what it waits for better than its lifecycle does.
        for (const [id, { actionId }] of props.stepOpenRequests ?? []) {
            const status = describeWorkflowInvocationLifecycle('waiting_for_approval');
            statuses.set(id, { ...status, label: openRequestWaitingLabel(actionId) ?? status.label, named: false });
        }
        if (resumingInvocationId !== undefined && resumingLabel !== null) statuses.set(resumingInvocationId, {
            ...describeWorkflowInvocationLifecycle('running'), label: resumingLabel, named: true,
        });
        return statuses;
    }, [derivedStructure, inInvocationAttentionWindow, props.definition, props.frozenChildren, props.invocations, props.stepOpenRequests, resumingInvocationId, resumingLabel,
        reviewers, roomWaitMachines, structureProgressById, suiteTests]);
    // Rows keep their identity through live updates that change no recorded status.
    const recordedStatuses = useStableValueBySignature(projectedStatuses,
        [...projectedStatuses].map(([id, status]) => `${id}:${status.label}:${status.sessionStarting === true}`).join('|'));
    const permissionHold = readWorkflowPermissionHold({ run: props.run, pendingRetryInvocationId: props.pendingRetryInvocationId, queuedRetry });
    const attentionRows = React.useMemo(
        () => listWorkflowAttentionSteps({ runState: props.run.state, invocations: props.invocations, coverageOf: (id) => derivedStructure.get(id)?.coverageKind,
            pendingRetryInvocationId: props.pendingRetryInvocationId, cancelRequested: props.cancelRequested, queuedRetry }),
        [derivedStructure, props.invocations, props.run.state, props.cancelRequested, props.pendingRetryInvocationId, queuedRetry],
    );
    const attentionCount = attentionRows.length + (permissionHold && !attentionRows.some(row => row.id === permissionHold.invocationId) ? 1 : 0);
    const approvalPresentation = React.useMemo(() => selectWorkflowRunApprovalPresentation({
        requests: props.publicationRequests ?? [], stepRequests: props.stepOpenRequests, waitingInvocations: attentionRows,
        progressByInvocationId: structureProgressById,
    }), [props.publicationRequests, props.stepOpenRequests, attentionRows, structureProgressById]);
    const attentionIndexRows = React.useMemo(
        () => projectWorkflowAttentionIndexRows(attentionRows, derivedStructure, permissionHold?.invocationId),
        [attentionRows, derivedStructure, permissionHold?.invocationId],
    );
    const [waitKindSelection, setWaitKindSelection] = React.useState<{ runId: string; kind: string | null } | null>(null);
    const attentionByKind = React.useMemo(() => {
        const counts = new Map<string, number>();
        const rows = attentionIndexRows.map((row) => {
            const nodeId = derivedStructure.get(row.invocation.id)?.nodeId;
            const opened = structureProgressById?.get(row.invocation.id);
            const waitKind = opened?.wait?.waitKind ?? (nodeId ? flowProjection?.nodesById.get(nodeId)?.waitKind : undefined);
            if (waitKind !== undefined) counts.set(waitKind, (counts.get(waitKind) ?? 0) + row.members.length);
            const waitEndsAt = row.invocation.lifecycle !== 'waiting_for_review' ? undefined
                : (opened?.wait ?? readWorkflowAuthoredWait(props.definition, props.frozenChildren, derivedStructure.get(row.invocation.id)))?.waitEndsAt;
            return { ...row, waitKind, until: waitEndsAt === undefined ? undefined : t('workflows.review.waitUntil', { time: formatWorkflowWaitTime(waitEndsAt) }) };
        });
        return { rows, counts };
    }, [attentionIndexRows, derivedStructure, flowProjection, props.definition, props.frozenChildren, structureProgressById]);
    const selectedWaitKind = waitKindSelection?.runId === props.run.id && waitKindSelection.kind !== null
        && attentionByKind.counts.has(waitKindSelection.kind) ? waitKindSelection.kind : null;
    const activeAttentionIndexRows = selectedWaitKind === null ? attentionByKind.rows
        : attentionByKind.rows.filter(({ waitKind }) => waitKind === selectedWaitKind);
    const visiblePermissionHold = selectedWaitKind === null ? permissionHold : null;
    const hasKinds = attentionByKind.counts.size > 0;
    const waitKindFilters = hasKinds ? [
        { kind: null, testKey: 'all', label: t('workflows.review.allWaitKinds'), count: attentionCount },
        ...[...attentionByKind.counts].map(([kind, count]) => ({ kind, testKey: `kind:${kind}`, label: kind, count })),
    ].map(({ kind, testKey, label, count }) => ({ id: testKey, testID: `${testIDPrefix}-wait-kind-${testKey}`,
        label, count: String(count), selected: kind === selectedWaitKind,
        onToggle: () => setWaitKindSelection({ runId: props.run.id, kind }) })) : [];
    /**
     * Activity lists the work inside the Run. The Run's own root row repeats what the header and
     * outcome already say, and Map and Steps never show it either.
     */
    const activityInvocations = React.useMemo(
        // The visible window leads with held rows for Needs you; a log reads in the order the work ran.
        () => props.invocations.filter((invocation) => derivedStructure.get(invocation.id)?.blockId !== '$root').sort(compareInvocationOrder),
        [derivedStructure, props.invocations],
    );
    const coverage = React.useMemo(() => summarizeWorkflowInvocationCoverage(props.invocations, {
        kindsByInvocationId: new Map([...derivedStructure].map(([id, entry]) => [id, entry.coverageKind])),
        historyComplete: props.invocationsLoaded && props.invocationHistoryComplete,
        runState: props.run.state,
        cancelRequested: props.cancelRequested,
        knownFailure: props.firstFailedInvocationId != null,
        permissionInvocationId: permissionHold?.invocationId,
    }), [derivedStructure, permissionHold?.invocationId, props.firstFailedInvocationId, props.invocationHistoryComplete, props.invocations, props.invocationsLoaded, props.run.state, props.cancelRequested]);

    const finishedSteps = React.useMemo(() => {
        const finishedByNode = new Map<string, boolean>();
        for (const row of props.invocations) {
            const entry = derivedStructure.get(row.id);
            if (entry?.coverageKind !== 'executable' || entry.nodeId === null || row.lifecycle === 'superseded') continue;
            finishedByNode.set(entry.nodeId, (finishedByNode.get(entry.nodeId) ?? true) && row.lifecycle === 'completed');
        }
        return [...finishedByNode.values()].filter(Boolean).length;
    }, [derivedStructure, props.invocations]);

    /**
     * Row identity comes from the authored definition, not from whether the
     * private detail has already been opened. A row the frozen definition
     * cannot place keeps the explicit unavailable treatment; the structural
     * root frame says what it is rather than borrowing that phrase.
     */
    const invocationLabel = React.useCallback((invocation: WorkflowRunInvocationIndexV1): string | null => {
        const entry = derivedStructure.get(invocation.id);
        if (entry === undefined) return null;
        if (entry.nodeId !== null && flowProjection !== null) {
            const node = flowProjection.nodesById.get(entry.nodeId);
            if (node !== undefined) return node.label;
        }
        return entry.blockId === '$root' ? props.title ?? t('workflows.run.untitled') : null;
    }, [derivedStructure, flowProjection, props.title]);

    /**
     * Where one occurrence sits, in words: lane, nested workflow, item or round. The Map already
     * draws the lane and nesting around its node, so it asks only for the repetition (`Item 2`).
     */
    const formatOccurrence = React.useCallback((
        occurrence: readonly WorkflowOccurrenceCoordinate[],
        scope: 'full' | 'repetition' = 'full',
    ): string | undefined => {
        return formatWorkflowOccurrenceLabel(occurrence, flowProjection, scope);
    }, [flowProjection]);
    const formatMapOccurrence = React.useCallback((occurrence: readonly WorkflowOccurrenceCoordinate[]) => (
        formatOccurrence(occurrence, 'repetition')
    ), [formatOccurrence]);
    const invocationOccurrenceLabel = React.useCallback((invocation: WorkflowRunInvocationIndexV1) => (
        formatOccurrence(derivedStructure.get(invocation.id)?.occurrence ?? []) ?? null
    ), [derivedStructure, formatOccurrence]);
    /** A top-level step's mark is the Agent its accepted selection names, never today's default. */
    const agentMarkForNode = React.useCallback((node: { nodeId: string; blockId: string }): React.ReactNode | null => {
        if (node.nodeId !== node.blockId) return null;
        const agentTarget = props.materializedLeaves?.find((leaf) => leaf.sourceKey === '$root' && leaf.blockId === node.blockId)
            ?.selection.agentTarget;
        return agentTarget == null ? null : presentStepEngine({ agentTargetKey: resolveBackendTargetKeyV2(agentTarget) }, ICON_SIZE.sm).icon;
    }, [presentStepEngine, props.materializedLeaves]);
    const overflowActions = React.useMemo((): ItemAction[] => {
        const actions: ItemAction[] = [];
        if (props.useAgain?.onPreset !== undefined) actions.push({
            id: `${testIDPrefix}-use-again-preset`,
            title: t('crews.useAgainPreset'),
            subtitle: t('crews.useAgainPresetHint'),
            icon: 'sliders-horizontal',
            onPress: props.useAgain.onPreset,
        });
        if (props.useAgain?.onCrew !== undefined) actions.push({
            id: `${testIDPrefix}-use-again-crew`,
            title: t('crews.useAgainCrew'),
            subtitle: t('crews.useAgainCrewHint'),
            icon: 'users',
            onPress: props.useAgain.onCrew,
        });
        if (props.hasSource === true && props.onSaveAsWorkflow !== undefined) actions.push({
            id: `${testIDPrefix}-save-as-workflow`,
            title: t('workflows.run.saveAsNewWorkflow'),
            icon: 'copy',
            disabled: props.saveAsWorkflowPending === true,
            onPress: props.onSaveAsWorkflow,
        });
        if (props.onChangeSteps !== undefined) actions.push({
            id: `${testIDPrefix}-change-steps`,
            title: t('workflows.run.stepsEdit.action'),
            icon: 'pencil-simple',
            onPress: props.onChangeSteps,
        });
        const saveAsSkill = props.saveAsSkill;
        if (saveAsSkill !== undefined) actions.push({
            id: `${testIDPrefix}-save-as-skill`,
            title: t('crews.useAgainSkill'),
            subtitle: saveAsSkill.refusal === null ? undefined : t(`crews.skill.reasons.${saveAsSkill.refusal}`),
            icon: 'book-open',
            disabled: saveAsSkill.refusal !== null,
            onPress: (_event, selection) => saveAsSkill.onPress(selection?.anchor),
        });
        if (props.onAddTrigger !== undefined) actions.push({
            id: `${testIDPrefix}-add-trigger`,
            title: t('workflows.run.addTrigger'),
            icon: 'clock',
            onPress: props.onAddTrigger,
        });
        // Observation preferences and ids are rare: the page's composition is the outcome and what needs
        // the person, so they live behind ⋯ (lab run-A has neither at the page's foot).
        if (props.notificationOperation != null) actions.push({
            id: `${testIDPrefix}-notifications`,
            title: t('sessionWork.notify.setup'),
            icon: 'bell',
            onPress: () => setNotifyOpen(true),
        });
        actions.push({
            id: `${testIDPrefix}-technical-toggle`,
            title: t('workflows.run.technicalDetails'),
            icon: 'info',
            selected: technicalOpen,
            onPress: () => setTechnicalOpen((open) => !open),
        });
        if (props.onDelete !== undefined) actions.push({
            id: `${testIDPrefix}-delete-history`,
            title: t('workflows.run.deleteHistory'),
            icon: 'trash',
            destructive: true,
            disabled: operationPending,
            onPress: props.onDelete,
        });
        return actions;
    }, [
        operationPending,
        props.hasSource,
        props.onChangeSteps,
        props.notificationOperation,
        props.onDelete,
        props.onSaveAsWorkflow,
        props.onAddTrigger,
        props.saveAsSkill,
        props.useAgain,
        props.saveAsWorkflowPending,
        technicalOpen,
        testIDPrefix,
    ]);
    const flowRunStates = React.useMemo(() => {
        if ((props.view !== 'flow' && props.view !== 'steps') || flowProjection === null) return undefined;
        // Which authored node a row belongs to is the structure owner's answer,
        // so an occurrence stays selectable before its private detail has ever
        // been opened.
        return projectWorkflowFlowRunStates({
            invocations: props.invocations,
            structure: derivedStructure,
            progressByInvocationId: structureProgressById,
            projection: flowProjection,
            formatOccurrence: formatMapOccurrence,
            recordedStatuses,
        });
    }, [derivedStructure, flowProjection, formatMapOccurrence, props.invocations, props.view, structureProgressById, recordedStatuses]);

    /**
     * The terminal primary action (UX §3.3).
     *
     * Both arms navigate to an exact invocation the canonical structure owner
     * already resolved — the authored `finalOutput` producer, or the first
     * failed row — rather than to "the latest row". When the Run is terminal and
     * no selected final result exists, the absence is stated instead of implied.
     */
    const controlsAround = props.underTitle === true;
    const canResume = canResumeWorkflowRunBoundary({ run: props.run, canEdit: props.onResume !== undefined });
    const machineLabel = props.machineName ?? props.run.machineId;
    const setupMachine = React.useMemo(() => (props.run.machineId && props.machineName
        ? { id: props.run.machineId, name: props.machineName } : null), [props.machineName, props.run.machineId]);
    const invocationStatusContext = React.useMemo<WorkflowInvocationLifecycleContext>(() => ({ runStopPending: stopPending,
        inAttentionWindow: inInvocationAttentionWindow,
        machineReachable: props.machineReachable, machineName: props.machineName ?? props.run.machineId, machineStatus: props.machineStatus }),
    [stopPending, inInvocationAttentionWindow, props.machineReachable, props.machineName, props.machineStatus, props.run.machineId]);
    // A Stop in progress and an unresolved failure lookup both defer the settled outcome.
    const hasSettledOutcome = isTerminalWorkflowRunState(props.run.state)
        && !stopPending && props.firstFailedInvocationResolution === 'resolved';
    const purpose = props.definition?.purpose;
    // A test Run names the very step that stopped it, never the Setup group or the test around that step.
    const stoppedLeafId = purpose === undefined || props.run.state !== 'failed' ? undefined
        : suiteTests.find((test) => test.status === 'failed')?.stoppedInvocationId
            ?? props.invocations.find((row) => row.lifecycle === 'failed' && derivedStructure.get(row.id)?.coverageKind === 'executable')?.id;
    const terminalOutcome = React.useMemo((): Readonly<{
        kind: 'open_result'; invocationId: string; sourceRunId?: string;
    } | {
        kind: 'see_failures'; invocationId: string;
    } | {
        kind: 'result_absent';
    }> | null => {
        if (!hasSettledOutcome) return null;
        if (props.firstFailedInvocationId !== null) {
            return { kind: 'see_failures', invocationId: stoppedLeafId ?? props.failurePresentation?.invocationId
                ?? selectWorkflowRunFailureInvocation({ invocations: props.invocations, structure: derivedStructure,
                    firstFailedInvocationId: props.firstFailedInvocationId })?.id ?? props.firstFailedInvocationId };
        }
        if (props.run.state === 'failed') return null;
        // Only a Run that finished has a result to open or steps to inspect as its answer; a stopped,
        // expired or uncertain Run leads with its own recovery (07 §6.1), never Inspect steps.
        if (props.run.state !== 'succeeded') return null;
        const producerBlockId = props.definition?.finalOutput?.producer.blockId ?? null;
        if (producerBlockId === null
            || props.resultLabel === null
            || props.resultLabel === undefined) return { kind: 'result_absent' };
        // The producing row is a fact the canonical Run owner reports with the
        // result; this consumer opens exactly that row. Deriving it from history
        // would pick an attempt nobody selected — a retried step has several
        // completed rows for one block — so its absence leaves the outcome
        // without a navigation action rather than pointing somewhere plausible.
        if (props.finalOutputSource) return { kind: 'open_result', invocationId: props.finalOutputSource.recordId,
            sourceRunId: props.finalOutputSource.runId };
        return props.finalOutputInvocationId === undefined || props.finalOutputInvocationId === null
            ? null
            : { kind: 'open_result', invocationId: props.finalOutputInvocationId };
    }, [derivedStructure, hasSettledOutcome, props.definition, props.failurePresentation, props.finalOutputInvocationId, props.finalOutputSource, props.firstFailedInvocationId, props.invocations, props.resultLabel, props.run.state, stoppedLeafId]);
    // A finished Run's Report reads its authored final output under the outcome (Plan D UD4); a Run whose answer
    // is a Review keeps WorkflowRunReview in that place. It reads only the Run's own result, never a step body.
    const runReport = React.useMemo(() => (
        hasSettledOutcome && props.run.state === 'succeeded' && !finalOutputIsReview
            ? resolveWorkflowRunReport({ definition: props.definition, result: props.result, catalogRef: props.catalogRef }) : null
    ), [finalOutputIsReview, hasSettledOutcome, props.catalogRef, props.definition, props.result, props.run.state]);
    // How its loop ended is the page's outcome already, unless a failed step took that place.
    const showsReport = runReport !== null && (!runReport.loopEnd || (coverage.knownFailure && runReport.value !== null));
    const runReportReference = React.useMemo(() => (runReport !== null && props.definition?.finalOutput
        ? formatWorkflowValueReference(props.definition, props.definition.finalOutput) : null), [props.definition, runReport]);

    // A Run that ended without a result still leads with the answers that arrived.
    const runAnswers = React.useMemo(() => (props.run.state === 'succeeded' || !isTerminalWorkflowRunState(props.run.state) ? []
        : readWorkflowRunAnswers({ definition: props.definition, invocations: props.invocations, progressById: structureProgressById,
            structure: derivedStructure, projection: flowProjection })),
    [derivedStructure, flowProjection, props.definition, props.invocations, props.run.state, structureProgressById]);

    // A terminal Run's actions and primary depend on its first failure (See failures leads, or Run again).
    // That lookup settles after the page, so until then none is offered: the outcome is decided once, and
    // nothing arrives, swaps or changes tone after the page is read (an interrupted Run's primary never
    // depends on it, so only its cause line waits).
    const outcomeUndecided = isTerminalWorkflowRunState(props.run.state) && !stopPending
        && props.firstFailedInvocationResolution === 'loading';
    const onResume = outcomeUndecided ? undefined : props.onResume;
    const onRunAgain = outcomeUndecided ? undefined : props.onRunAgain;
    const onAnotherRound = outcomeUndecided ? undefined : props.onAnotherRound;
    // Where every test of the suite failed, Run workflow again already asks for exactly these. After a Run of
    // some tests it asks for the whole suite, so the ones left out count here.
    const failedTests = suiteCounts.failed + suiteCounts.not_set_up;
    const onRunFailedTests = runEnded && suiteCounts.known && failedTests > 0 && failedTests < suiteTests.length && onRunAgain !== undefined
        ? props.onRunFailedTests : undefined;


    /** The row's authored block kind, from the frozen definition through the structure owner. */
    const invocationBlockKind = React.useCallback((invocation: WorkflowRunInvocationIndexV1): string | null => {
        const nodeId = derivedStructure.get(invocation.id)?.nodeId ?? null;
        return nodeId === null ? null : flowProjection?.nodesById.get(nodeId)?.kind ?? null;
    }, [derivedStructure, flowProjection]);
    const activityPresentation = React.useMemo(() => ({
        scope: navigationScope,
        definition: props.definition,
        projection: flowProjection,
        project: structureProjector,
        recordedStatuses,
    }), [navigationScope, props.definition, flowProjection, structureProjector, recordedStatuses]);
    const attentionWaitsForYou = React.useCallback((invocation: WorkflowRunInvocationIndexV1) => (
        isWorkflowWaitForYouHold(invocation.lifecycle, { blockKind: invocationBlockKind(invocation) })
    ), [invocationBlockKind]);
    const asksQuestion = (invocation: WorkflowRunInvocationIndexV1) =>
        !props.stepOpenRequests?.has(invocation.id) && isWorkflowQuestionHold(invocation.lifecycle, structureProgressById?.get(invocation.id));
    const firstAttention = attentionRows[0];
    const onlyInterruptedSteps = holdsOnlyInterruptedWorkflowSteps({ attentionSteps: attentionRows, permissionHold, invocations: props.invocations,
        coverageOf: (id) => derivedStructure.get(id)?.coverageKind });
    const parkedOnInterruptedSteps = isWorkflowRunParkedOnInterruptedSteps(props.run.state, onlyInterruptedSteps);
    const outcomeRun = React.useMemo(() => parkedOnInterruptedSteps ? { ...props.run, state: 'interrupted' as const } : props.run,
        [parkedOnInterruptedSteps, props.run]);
    // Only a date ends this wait, so the Run says until when and asks nobody; the date arrives with the steps.
    const dateWaitInvocation = props.invocations.find(({ lifecycle, waitDateOnly }) => lifecycle === 'waiting_for_review' && waitDateOnly === true);
    const dateWait = props.run.state !== 'waiting_for_review' || attentionCount > 0 || props.run.attentionRequired
        || (dateWaitInvocation === undefined && props.invocationsLoaded) ? null
        : { until: dateWaitInvocation === undefined ? null : (structureProgressById?.get(dateWaitInvocation.id)?.wait
            ?? readWorkflowAuthoredWait(props.definition, props.frozenChildren, derivedStructure.get(dateWaitInvocation.id)))?.waitEndsAt ?? null };
    const datedWaits = React.useMemo(() => {
        const settled = props.run.state !== 'succeeded' ? [] : props.invocations.flatMap(({ id, lifecycle }) => {
            const wait = structureProgressById?.get(id)?.wait;
            const reason = workflowWaitDateSettlementReasonV1(lifecycle, wait);
            return reason === undefined || wait?.waitEndsAt === undefined ? [] : [{ reason, at: wait.waitEndsAt }];
        });
        return { settled: settled.length, unansweredAt: settled.flatMap(({ reason, at }) => reason === 'wait_expired' ? [at] : []) };
    }, [props.invocations, props.run.state, structureProgressById]);
    // One primary per view: while a hold is open beside the Run, its own card carries the primary,
    // so the index's Review stays bordered; with nothing open, the first hold is the page's next step.
    // A phone page keeps what needs you in a dock in thumb reach instead of a section above the Map (phone-P1).
    const phoneDock = viewerCanAct && phone && props.embedded !== true && (attentionIndexRows.length > 0
        || permissionHold !== null && props.onOpenSession !== undefined);
    const [dockHeightPx, setDockHeightPx] = React.useState(0);
    // The page ends above the phone's floating bottom chrome instead of under it.
    const chromeClearance = useFloatingChromeClearance();
    const firstAttentionLabel = firstAttention === undefined ? null : invocationLabel(firstAttention);
    const firstAttentionOccurrence = firstAttention === undefined ? null : invocationOccurrenceLabel(firstAttention);
    const failureInvocation = props.firstFailedInvocationResolution === 'resolved'
        ? selectWorkflowRunFailureInvocation({ invocations: props.invocations, structure: derivedStructure,
            firstFailedInvocationId: props.firstFailedInvocationId, runState: props.run.state }) ?? firstAttention ?? null
        : null;
    const failurePresentation = React.useMemo(() => props.failurePresentation !== undefined ? props.failurePresentation
        : projectWorkflowRunFailure({
            run: props.run, invocation: failureInvocation,
            progress: failureInvocation === null ? null : structureProgressById?.get(failureInvocation.id) ?? null,
            recoveryAvailability: failureInvocation?.id === props.selectedInvocationId ? props.selectedInvocationRecoveryAvailability : null,
            recoveryReadPending: failureInvocation?.id === props.selectedInvocationId && props.selectedInvocationRecoveryReadPending === true,
            structure: derivedStructure, projection: flowProjection,
            readConfiguredAgentTitle,
            machineName: props.machineName,
            machineHomeDirectory: props.workspaceHomeDirectory ?? null,
            ...(machineLabel === null || props.machineReachable === undefined ? {} : { machine: { name: machineLabel,
                reachable: props.machineReachable, lastSeenAt: props.machineLastSeenAt ?? null } }),
            invocations: props.invocations, invocationHistoryComplete: props.invocationHistoryComplete,
        }), [props.failurePresentation, props.run, failureInvocation, structureProgressById, props.selectedInvocationId,
            props.selectedInvocationRecoveryAvailability, props.selectedInvocationRecoveryReadPending, derivedStructure, flowProjection, props.workspaceHomeDirectory,
            props.machineReachable, machineLabel, props.machineName, props.machineLastSeenAt, props.invocations, props.invocationHistoryComplete, readConfiguredAgentTitle]);
    // One dominant action per state (UX §1, §3.3): the lifecycle owner resolves it, every other eligible
    // action stays secondary. A failed Run leads with Run again next to its failure, or with the Machine
    // setting its typed refusal names when running again unchanged would fail the same way.
    const failureRemedy = props.run.state === 'failed' && props.onOpenMachineRemedy !== undefined
        ? failurePresentation?.recovery.remedy ?? null : null;
    // A Run on a sleeping computer goes on with this press; an interrupted one keeps it, busy, until its computer is up.
    const startMachine = props.waitingMachine != null && (props.waitingMachine.action !== undefined || props.run.state === 'interrupted')
        ? props.waitingMachine : null;
    const failureChoices = failurePresentation == null ? null : resolveWorkflowRecoveryChoices(failurePresentation.recovery, props);
    const failureStepBeside = !phone && failurePresentation != null && props.selectedInvocationId === failurePresentation.invocationId;
    const primaryAction = resolveWorkflowRunPrimaryAction({
        state: props.run.state,
        terminalOutcome: terminalOutcome?.kind ?? null,
        canResume,
        canRunAgain: onRunAgain !== undefined,
        canStop: props.run.availability.cancel && props.onCancel !== undefined && props.cancelRequested !== true,
        remedy: failureRemedy,
        // The open step's card offers the way on (Resume, Start fresh), so that leads and Stop stays bordered.
        resumeChoicesPending: props.machineReachable === false || (failureStepBeside && failureChoices?.choiceOffered === true),
        canStartMachine: startMachine !== null,
    });
    // The failure is already open beside the Run: its step carries the way forward as the pane's primary, so
    // the header's stays visible but bordered, and See failures would only point at the step already showing.
    const failureOpen = terminalOutcome?.kind === 'see_failures'
        && props.selectedInvocationId === terminalOutcome.invocationId;
    // One primary per page: the first hold's Review leads only when the header has no primary of its own.
    const primaryReviewId = props.selectedInvocationId === null && primaryAction === null
        ? activeAttentionIndexRows[0]?.invocation.id : undefined;
    // The outcome names the failed step by its number; its title sits on a line of its own (WAVE-ACCEPT-1118D c1).
    // The Run's pages land before its separate first-failure lookup settles; until then the headline names the failed
    // row the Map already marks, never "No step finished." beside it (LABPARITY-ACCEPT-F fix 2).
    const settlingFailureInvocation = failurePresentation == null && props.firstFailedInvocationResolution !== 'resolved'
        && (props.run.state === 'failed' || props.run.state === 'interrupted')
        ? selectWorkflowRunFailureInvocation({ invocations: props.invocations, structure: derivedStructure,
            firstFailedInvocationId: props.invocations.find(row => row.lifecycle === 'failed')?.id ?? null, runState: props.run.state })
        : null;
    const failedStepFacts = failurePresentation != null
        ? { step: failurePresentation.step, lifecycle: failurePresentation.invocationLifecycle }
        : settlingFailureInvocation === null ? null : {
            step: projectWorkflowRunFailedStep({ invocation: settlingFailureInvocation, structure: derivedStructure, projection: flowProjection }),
            lifecycle: settlingFailureInvocation.lifecycle,
        };
    const failedStep = props.run.state === 'failed' || props.run.state === 'interrupted'
        ? describeWorkflowRunFailedStep(failedStepFacts?.step ?? null) : null;
    const failedStepLabel = failedStep?.reference ?? null;
    /** Which step stopped a test and why, down to the command's own last words. */
    const readStop = (invocationId: string): Readonly<{ step: string | null; cause: string | null }> | null => {
        const invocation = props.invocations.find((row) => row.id === invocationId);
        const progress = structureProgressById?.get(invocationId) ?? null;
        const failure = invocation === undefined ? null : projectWorkflowRunFailure({ run: props.run, invocation, progress,
            structure: derivedStructure, projection: flowProjection, machineName: props.machineName, readConfiguredAgentTitle,
            machineHomeDirectory: props.workspaceHomeDirectory ?? null });
        return failure === null ? null : { step: failure.step?.name ?? null,
            cause: readWorkflowCommandLastLine(progress?.result) ?? formatWorkflowRunFailureCauseLine(failure) };
    };
    const describeStop = (invocationId: string): string | null => {
        const stop = readStop(invocationId);
        return [stop?.step, stop?.cause].filter(Boolean).join(' · ') || null;
    };
    const testStop = stoppedLeafId === undefined ? null : readStop(stoppedLeafId);
    // The failed step's card says its cause and when its choices appear while that step is open beside the Run; the
    // page says them when no pane shows that card: on a phone, with nothing open, or with another step open.
    // Stop stays the page's own next step.
    // Only a stopped step's recovery card says when its choices appear; a hold open beside the Run does not, so the
    // page keeps the recovery owner's one wait line at every width (FIN-DESIGN-ACCEPT-5 K).
    const besideLifecycle = failureStepBeside ? props.invocations.find(row => row.id === props.selectedInvocationId)?.lifecycle : undefined;
    const failureCardSaysRecovery = besideLifecycle === 'failed' || besideLifecycle === 'outcome_uncertain';
    // The failed attempt's cause belongs under the Run status at every width, also beside its own open card.
    // While interruption history is loading, the aggregate code cannot explain which attempt stopped the Run.
    const interruptedFailurePending = props.run.state === 'interrupted' && props.firstFailedInvocationResolution === 'loading';
    const runProblem = (failurePresentation == null && !interruptedFailurePending) || props.run.errorCode === WORKFLOW_RUN_MACHINE_ENDED_V1
        ? resolveWorkflowRunProblemPresentation(props.run, props.failureCause, props.machineName) : null;
    const machineEndedReason = runProblem?.code === WORKFLOW_RUN_MACHINE_ENDED_V1 ? runProblem.message : null;
    const stoppedOrigin = props.run.state === 'paused' && failurePresentation?.recovery.failureCause?.kind === 'reported_failure'
        && failurePresentation.recovery.failureCause.code === 'held_by_person';
    // The service and address an app asked for with no prepared answer stands on the Run itself, not on a test.
    const unansweredRequest = props.run.errorCode === 'browser_request_unanswered'
        ? [...structureProgressById?.values() ?? []].find((progress) => progress.reason?.code === 'browser_request_unanswered')?.reason?.message
        : undefined;
    const unansweredReason = unansweredRequest ? t('workflowSuites.unanswered', { request: unansweredRequest }) : null;
    const skippedDate = isSkippedScheduleDate(props.run);
    const resuming = resumingLabel !== null;
    const outcomeWord = resumingLabel ?? (skippedDate ? t('workflows.runState.skipped') : formatWorkflowRunOutcomeLabel({
        loopOutcome: props.loopOutcome,
        catalogRef: props.catalogRef,
        state: outcomeRun.state,
        errorCode: props.run.errorCode,
        startWaitReason: props.run.startWaitReason,
        workflowCustodyState: props.run.workflowCustodyState,
        cancelRequested: props.cancelRequested,
        machineReachable: props.machineReachable,
        machineName: props.machineName ?? props.run.machineId,
        machineStatus: props.machineStatus,
        machineNamePending: props.machineNamePending,
        computerStart: props.computerStart,
        coverage,
        historyComplete: props.invocationHistoryComplete,
        inAttentionWindow: props.run.attentionRequired === true || attentionRows.length > 0,
        dateWait,
        viewerCanAct,
        waitingOnlyForYou: attentionRows.length > 0 ? attentionRows.every(attentionWaitsForYou) : undefined,
        waitsForAnswer: attentionRows.length > 0 && attentionRows.every(asksQuestion),
    }));
    const consequence = React.useMemo(() => formatWorkflowRunConsequenceSentence({
        run: props.run,
        definition: props.definition,
        frozenChildren: props.frozenChildren,
        invocations: props.invocations,
        structure: derivedStructure,
        historyComplete: props.invocationsLoaded && props.invocationHistoryComplete,
        machineReachable: props.machineReachable,
    }), [derivedStructure, props.definition, props.frozenChildren, props.invocationHistoryComplete, props.invocations,
        props.invocationsLoaded, props.machineReachable, props.run]);
    const outcomeIsAttention = !resuming && workflowRunOutcomeIsAttention({
        ...props.run, dateWait, cancelRequested: props.cancelRequested, coverage,
        inAttentionWindow: props.run.attentionRequired === true || attentionRows.length > 0,
    });
    // Only the person ends this wait, and its computer uses hours until then.
    const computerHoursUntil = !props.ownComputerHours || props.cancelRequested ? null
        : props.run.state === 'paused' ? 'resume' : outcomeIsAttention ? 'answer' : null;
    const outcomePresentation = describeWorkflowRunState(resuming ? 'running' : outcomeRun, {
        word: outcomeWord,
        cancelRequested: props.cancelRequested,
        machineReachable: props.machineReachable,
        machineName: props.machineName ?? props.run.machineId,
        machineStatus: props.machineStatus,
        viewerCanAct,
        approvalOnly: props.run.state === 'running' && coverage.approvalOnly,
        // A live Run whose own outcome is not a hold keeps its calm mark even when a separate item asks for attention.
        inAttentionWindow: !resuming && (isTerminalWorkflowRunState(props.run.state) ? props.run.attentionRequired : outcomeIsAttention),
        outcome: coverage.knownFailure && workflowRunEndShowsFailedSteps(props.run.state) ? 'completed_with_failures'
            : props.run.state !== 'succeeded' ? undefined
            : workflowLoopEndedWithWorkLeft(props.loopOutcome) ? 'exhausted' : undefined,
    });
    // A Run made only of Machine setup steps says what they installed instead of counting steps.
    const runSetupOutcome = React.useMemo(() => {
        if (props.definition === null) return null;
        const leaves = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(props.definition)).filter((block) => block.kind === 'action'
            || block.kind === 'step' || block.kind === 'wait' || block.kind === 'workflow');
        return leaves.every((block) => block.kind === 'action')
            ? describeWorkflowSetupOutcome({ blocks: leaves.flatMap((block) => (block.kind === 'action' ? [block] : [])),
                machine: setupMachine })
            : null;
    }, [props.definition, setupMachine]);
    const runningInvocation = props.run.state === 'running' && (firstAttention === undefined || onlyInterruptedSteps)
        ? activityInvocations.find(invocation => invocation.lifecycle === 'running'
            && derivedStructure.get(invocation.id)?.coverageKind === 'executable')
        : undefined;
    const runningExecution = runningInvocation === undefined ? undefined
        : structureProgressById?.get(runningInvocation.id)?.execution;
    const runningSession = runningExecution?.kind === 'session' ? runningExecution : undefined;
    const waitingForPool = useSessionSelector(runningSession?.sessionId ?? '', props.serverId, session => {
        const cause = session?.lastRuntimeIssue?.failureCause;
        return runningSession !== undefined && session?.latestTurnStatus === 'failed'
            && cause?.code === POOL_WITHOUT_ACCOUNT
            && cause.poolWaitingInputLocalIds?.includes(runningSession.localInputId) === true;
    });
    const runningStep = runningInvocation === undefined ? null : invocationLabel(runningInvocation);
    const runningOccurrence = runningInvocation === undefined ? null : invocationOccurrenceLabel(runningInvocation);
    const runningStepLabel = runningStep === null ? null : runningOccurrence === null ? runningStep : `${runningStep} · ${runningOccurrence}`;
    const runningStatus = runningInvocation === undefined ? undefined : recordedStatuses.get(runningInvocation.id);
    const sessionStarting = runningStatus?.sessionStarting && outcomeWord === t('workflows.runState.running')
        ? runningStatus.label : null;
    // A Run held only on a Wait for you that Needs you already names says so in its status word alone, rather than
    // "Waiting for you — X is waiting for you." beside the row naming X (U8 R4 A1).
    const holdNamedBelow = props.run.state === 'waiting_for_review' && firstAttention !== undefined
        && attentionWaitsForYou(firstAttention);
    // An assigned Machine wait is already a complete status sentence.
    const machineWaitIsWhole = outcomeWord === machineWait;
    const readerSeesHold = !viewerCanAct && outcomeIsAttention;
    const outcomeLine = formatWorkflowRunOutcomeLine({
        word: outcomeWord,
        sentence: resuming || readerSeesHold || holdNamedBelow || machineWaitIsWhole || skippedDate ? outcomeWord : machineEndedReason ?? formatWorkflowRunOutcomeSentence({
            loopOutcome: props.loopOutcome,
            catalogRef: props.catalogRef,
            dateWait,
            datedWaits,
            run: outcomeRun,
            cancelRequested: props.cancelRequested,
            coverage,
            finishedSteps,
            historyComplete: props.invocationHistoryComplete,
            failure: parkedOnInterruptedSteps && firstAttentionLabel !== null ? { step: firstAttentionLabel, lifecycle: 'needs_attention' }
                : failedStepLabel === null ? null : { step: failedStepLabel, lifecycle: failedStepFacts?.lifecycle },
            setup: runSetupOutcome,
            runningStep: runningStepLabel,
            attention: !viewerCanAct || onlyInterruptedSteps || firstAttention === undefined || firstAttentionLabel === null ? null : {
                step: firstAttentionOccurrence === null ? firstAttentionLabel : `${firstAttentionLabel} · ${firstAttentionOccurrence}`,
                waitForYou: attentionWaitsForYou(firstAttention) || asksQuestion(firstAttention),
                waitsForApproval: firstAttention.lifecycle === 'waiting_for_approval' && !asksQuestion(firstAttention),
                reviewCount: props.run.state === 'waiting_for_review' && firstAttention.lifecycle === 'waiting_for_review'
                    && coverage.coverage === 'complete'
                    ? attentionRows.reduce((count, row) => count + (row.lifecycle === 'waiting_for_review' && !attentionWaitsForYou(row) ? 1 : 0), 0)
                    : undefined,
            },
            ...(machineLabel === null || (props.machineReachable === undefined && props.machineName == null) ? {} : {
                machine: {
                    name: machineLabel,
                    reachable: props.machineReachable,
                    status: props.machineStatus,
                },
            }),
        }),
    });
    // A test Run is read by its tests: how many failed, how many never got ready, and whether anything ran at all.
    const stoppedStep = testStop?.step ?? failedStepFacts?.step?.name ?? null;
    const testHeadline = stopPending || resuming || outcomeIsAttention || props.run.hasFailedSteps && workflowRunEndShowsFailedSteps(props.run.state) ? null
        : purpose === 'test' ? describeWorkflowTestOutcome({ run: props.run, stoppedStep })
            : suiteResults === null ? null : describeWorkflowSuiteOutcome({ run: props.run, counts: suiteCounts, stoppedStep });
    const headlineWord = testHeadline?.word ?? sessionStarting ?? outcomeWord;
    const headlineLine = testHeadline !== null
        ? testHeadline.sentence === '' ? testHeadline.word : t('workflows.run.outcomeLine', testHeadline)
        : sessionStarting === null ? outcomeLine : formatWorkflowRunOutcomeLine({
            word: sessionStarting, sentence: runningStepLabel ?? sessionStarting,
        });
    const pausedRoot = props.run.state === 'paused' && structureProgressById
        ? resolveCurrentWorkflowAttempt(props.invocations.filter(invocation =>
            invocation.parentRecordId === null && invocation.memberOrdinal === '0'), undefined, () => true)
        : undefined;
    const pausedRootReason = pausedRoot ? structureProgressById?.get(pausedRoot.id)?.reason : undefined;
    const resumeRefusal = pausedRootReason
        ? describeKnownWorkflowRunFailure(pausedRootReason.code, pausedRootReason.message, props.machineName)?.message
        : undefined;
    const failureReason = props.errorIsFailureReason ? null
        : machineEndedReason !== null ? (testHeadline === null ? null : machineEndedReason)
        : unansweredReason !== null ? unansweredReason
        : resumeRefusal !== undefined ? resumeRefusal
        // Each test's row says its own cause.
        : suiteCounts.failed + suiteCounts.not_set_up > 0 ? runProblem?.message ?? null
        : testStop !== null ? testStop.cause
        : runProblem?.message ?? (stoppedOrigin ? t('errors.sessionHeldByPerson')
        : ((props.run.state !== 'failed' && props.run.state !== 'interrupted') || failurePresentation == null
            // A cause this device can't open was still recorded.
            || props.mapUnavailable === 'locked'
            ? null : formatWorkflowRunFailureCauseLine(failurePresentation)));
    const failureReasonPending = failureReason === null && machineEndedReason === null && !props.errorIsFailureReason
        && (props.run.state === 'failed' || props.run.state === 'interrupted')
        && props.firstFailedInvocationResolution === 'loading';
    const testRow = (test: WorkflowSuiteTest): WorkflowSuiteTestRow => {
        const entry = test.invocationId === null ? undefined : derivedStructure.get(test.invocationId);
        return {
            ...test,
            name: flowProjection?.nodesById.get(test.blockId)?.label ?? t('workflows.page.blocks.menuRun'),
            rowName: test.rowIndex === null ? null : (entry && formatOccurrence(entry.occurrence, 'repetition'))
                ?? test.rowLabel ?? t('workflowSuites.row', { number: test.rowIndex + 1 }),
            cause: test.stoppedInvocationId === null ? null : describeStop(test.stoppedInvocationId),
            elapsed: formatWorkflowInvocationElapsedLabel(test.invocationId === null ? undefined
                : structureProgressById?.get(test.invocationId)?.timing),
        };
    };
    const failureHandlerRan = React.useMemo(() => {
        if (props.run.state !== 'failed' || !props.definition?.onRunFailure?.length) return false;
        const handlers = new Set(props.definition.onRunFailure.map(block => block.id));
        return props.invocations.some(invocation => {
            if (invocation.lifecycle !== 'completed' || invocation.parentRecordId === null
                || derivedStructure.get(invocation.parentRecordId)?.blockId !== '$root') return false;
            const blockId = derivedStructure.get(invocation.id)?.blockId;
            return blockId != null && handlers.has(blockId);
        });
    }, [props.run.state, props.definition, props.invocations, derivedStructure]);
    const primaryFailureId = failedStep === null ? null : failurePresentation?.invocationId ?? null;
    const handlerFailures = React.useMemo(() => {
        if (!isTerminalWorkflowRunState(props.run.state) || !flowProjection || !structureProgressById?.size) return [];
        return props.invocations.flatMap(invocation => {
            if (invocation.lifecycle !== 'failed' || invocation.id === primaryFailureId) return [];
            const progress = structureProgressById.get(invocation.id);
            const entry = derivedStructure.get(invocation.id);
            if (!entry?.nodeId || entry.isFrame) return [];
            const node = flowProjection.nodesById.get(entry.nodeId);
            if (!node) return [];
            let parentId = node.parentNodeId;
            while (parentId !== null) {
                const parent = flowProjection.nodesById.get(parentId);
                if (!parent) return [];
                if (parent.kind === 'stepFailure' || parent.kind === 'groupAlways' || parent.kind === 'onRunFailure' || parent.kind === 'alwaysAtEnd') {
                    const failure = projectWorkflowRunFailure({ run: props.run, invocation, progress: progress ?? null,
                        structure: derivedStructure, projection: flowProjection, machineName: props.machineName, readConfiguredAgentTitle,
                        machineHomeDirectory: props.workspaceHomeDirectory ?? null });
                    const cause = failure && formatWorkflowRunFailureCauseLine(failure);
                    return [{ invocationId: invocation.id, blockId: node.blockId, label: node.label,
                        cause: cause ?? t('workflows.runState.failed') }];
                }
                parentId = parent.parentNodeId;
            }
            return [];
        });
    }, [props.run, props.invocations, flowProjection, structureProgressById, derivedStructure, props.machineName, props.workspaceHomeDirectory, primaryFailureId, readConfiguredAgentTitle]);
    const runQueued = props.run.state === 'queued';
    // Until a Run starts, its creation timestamp only records admission.
    const waitsToStart = runQueued || (props.run.state === 'claimed' && machineWaitIsWhole);
    const startedAtMs = waitsToStart ? Number.NaN : Date.parse(props.run.createdAt);
    // Only the server's own terminal-transition instant ends the range; `updatedAt` also moves for
    // later custody and delivery bookkeeping, so it never stands in for a finish.
    const finishedAtMs = props.run.finishedAt == null ? Number.NaN : Date.parse(props.run.finishedAt);
    const replay = props.replay;
    const isReplay = replay !== undefined;
    const onOpenSourceRun = props.onOpenSourceRun;
    const openReplaySource = React.useMemo(() => replay === undefined || onOpenSourceRun === undefined
        ? undefined : () => onOpenSourceRun(replay.sourceRunId), [replay, onOpenSourceRun]);
    const originLabel = formatWorkflowRunOriginLabel(props.run.origin, props.originConversationTrigger);
    const sourceSessionId = props.run.origin.kind === 'direct'
        ? props.run.origin.originSessionId ?? null
        : null;
    const onOpenSession = props.onOpenSession;
    // "From a session" is itself the way back to that session; the page never repeats it as a second line.
    const openOrigin = React.useMemo(() => sourceSessionId === null || onOpenSession === undefined ? undefined
        : () => onOpenSession(sourceSessionId), [onOpenSession, sourceSessionId]);
    const headerMeta = React.useMemo((): PageHeaderMetaFact[] => [
        ...(isReplay ? [{ key: 'replay', text: t('workflows.map.replayed'), testID: `${testIDPrefix}-replayed`,
            ...(openReplaySource === undefined ? {} : { onPress: openReplaySource }) }] : []),
        // A Run you started yourself is the default and says nothing; a schedule or a session is
        // the distinguishing fact. "Started directly · … · Started 12:00" said "started" twice.
        ...(props.run.origin.kind === 'direct' && !props.run.origin.originSessionId ? []
            : [{ key: 'origin', text: originLabel, icon: 'tree-structure' as const, testID: `${testIDPrefix}-origin`,
                ...(openOrigin === undefined ? {} : { onPress: openOrigin, accessibilityLabel: t('workflows.run.openSourceSession') }) }]),
        ...(props.taskLink ? [{ key: 'task', text: props.taskLink.title, icon: 'check-square' as const,
            testID: `${testIDPrefix}-task`, onPress: props.taskLink.onPress }] : []),
        ...(props.machineNamePending ? [{ key: 'machine', text: t('common.machine'), pending: true,
            testID: `${testIDPrefix}-machine-name-pending` }]
            : props.machineName ? [{ key: 'machine', text: props.machineName, icon: 'desktop' as const }] : []),
        ...(!Number.isFinite(startedAtMs) ? [] : Number.isFinite(finishedAtMs)
            // The end is read against the start: a same-day range names its day once ("Oct 11, 17:56 – 18:54").
            ? [{ key: 'time', text: t('workflows.run.timeRange', { start: formatAsOfTime(startedAtMs), end: formatAsOfTime(finishedAtMs, startedAtMs) }) }]
            : [{ key: 'time', text: t('workflows.run.startedAt', { time: formatAsOfTime(startedAtMs) }) }]),
        ...(props.rolesChangedForRun ? [{ key: 'roles', text: t('workflows.run.rolesChangedForRun') }] : []),
        ...(props.stepEdits?.size ? [{ key: 'steps', text: t('workflows.run.stepsEdit.changedMeta') }] : []),
        ...(props.teamLabel ? [{ key: 'team', text: props.teamLabel, icon: 'users' as const,
            testID: `${testIDPrefix}-team` }] : []),
        ...(props.starterLabel ? [{ key: 'starter', text: `${t('workflows.destination.display.startedBy')} ${props.starterLabel}`,
            icon: 'user-circle' as const, testID: `${testIDPrefix}-starter` }] : []),
    ], [finishedAtMs, isReplay, openReplaySource, openOrigin, originLabel, props.machineName, props.machineNamePending,
        props.rolesChangedForRun, props.stepEdits?.size, props.starterLabel, props.taskLink, props.teamLabel, startedAtMs, testIDPrefix]);
    const embeddedHeaderMeta = React.useMemo(
        () => headerMeta.filter(fact => !fact.pending).map((fact) => ({
            key: fact.key, text: fact.text, ...(fact.testID === undefined ? {} : { testID: fact.testID }),
            ...(fact.key === 'task' ? { icon: fact.icon, onPress: fact.onPress } : {}),
        })),
        [headerMeta],
    );
    const selectedInvocation = props.selectedInvocationId === null
        ? null
        : props.invocations.find((invocation) => invocation.id === props.selectedInvocationId) ?? null;
    const currentWork = React.useMemo(() => {
        if (isTerminalWorkflowRunState(props.run.state)) return null;
        const executableRows = props.invocations.filter((row) => derivedStructure.get(row.id)?.coverageKind === 'executable');
        return executableRows.find((row) => isWorkflowAttentionInvocation(row, derivedStructure.get(row.id)?.coverageKind, props.run.state, props.cancelRequested))
            ?? executableRows.find((row) => describeWorkflowInvocationLifecycle(row.lifecycle).marker.kind === 'activity')
            ?? executableRows.find((row) => row.lifecycle === 'waiting_for_review' && row.waitDateOnly === true)
            ?? null;
    }, [derivedStructure, props.invocations, props.run.state, props.cancelRequested]);
    const selectedPoolName = useWorkflowStepEmptyPoolName(props.run, props.selectedInvocationProgress, navigationScope?.serverId);
    const recovery = React.useMemo(() => {
        const projected = selectedInvocation !== null && selectedInvocation.id === failurePresentation?.invocationId
            ? failurePresentation.recovery : projectWorkflowInvocationRecovery({
            run: props.run,
            invocation: selectedInvocation,
            progress: props.selectedInvocationProgress ?? null,
            readConfiguredAgentTitle, ownPoolName: selectedPoolName,
            recoveryAvailability: props.selectedInvocationRecoveryAvailability ?? null,
            recoveryReadPending: props.selectedInvocationRecoveryReadPending === true,
            machineName: props.machineName,
            ...(machineLabel === null || props.machineReachable === undefined ? {} : { machine: {
                name: machineLabel, reachable: props.machineReachable,
                lastSeenAt: props.machineLastSeenAt ?? null,
            } }),
            machineHomeDirectory: props.workspaceHomeDirectory ?? null,
            invocations: props.invocations,
            invocationHistoryComplete: props.invocationHistoryComplete,
        });
        // A test only knows that something inside it stopped; the step that did has the reason.
        const code = projected.failureCause?.kind === 'reported_failure' ? projected.failureCause.code : null;
        if (projected.failureCause?.kind === 'reported_failure' && (code === WORKFLOW_NOT_SET_UP || code === WORKFLOW_TESTS_FAILED)) {
            const stopped = suiteTests.find((test) => test.invocationId === selectedInvocation?.id)?.stoppedInvocationId;
            const stop = stopped == null ? null : describeStop(stopped);
            if (stop !== null) return { ...projected, failureCause: { ...projected.failureCause, headline: stop } };
        }
        // A test's command says what is missing in its own last line; "The command failed." only repeats the mark.
        const commandLine = purpose === undefined ? null : readWorkflowCommandLastLine(props.selectedInvocationProgress?.result);
        if (commandLine !== null && projected.failureCause?.kind === 'reported_failure') {
            return { ...projected, failureCause: { ...projected.failureCause, headline: commandLine } };
        }
        return props.preparedRecovery === undefined || props.preparedRecovery === projected.preparedRecovery
            ? projected
            : { ...projected, preparedRecovery: props.preparedRecovery };
    }, [failurePresentation, props.invocationHistoryComplete, props.invocations, props.machineLastSeenAt, machineLabel, props.machineName, props.machineReachable, props.preparedRecovery, props.run, selectedInvocation, props.selectedInvocationProgress, props.selectedInvocationRecoveryAvailability,
        props.selectedInvocationRecoveryReadPending, props.workspaceHomeDirectory, purpose, suiteTests, structureProgressById, derivedStructure, flowProjection, readConfiguredAgentTitle, selectedPoolName]);
    // When a frame describes the failure, use the same recovery offer as its interrupted step.
    const attentionRecovery = props.attentionRecovery ?? (selectedInvocation !== null
        && selectedInvocation.id !== failurePresentation?.invocationId
        && attentionRows.some(row => row.id === selectedInvocation.id)
        ? { invocationId: selectedInvocation.id, recovery } : null);
    const attentionChoices = props.run.state === 'interrupted' && (failureChoices?.noChoices === true || failureChoices?.awaitingChoices === true)
        && failureChoices.waitLine === null && attentionRecovery !== null
        ? resolveWorkflowRecoveryChoices(attentionRecovery.recovery, props) : null;
    const attentionLeads = attentionChoices?.awaitingChoices === true || attentionChoices?.choiceOffered === true
        || (attentionChoices !== null && (attentionRecovery?.recovery.canRetrySameConversation === true
            || attentionRecovery?.recovery.canRetryFreshAgent === true));
    const failureRecovery = attentionLeads ? attentionRecovery?.recovery : failurePresentation?.recovery;
    const recoveryChoices = attentionLeads ? attentionChoices : failureChoices;
    // Lead to the step when its choices are not already open.
    const recoveryStepId = attentionLeads ? attentionRecovery?.invocationId : failurePresentation?.invocationId;
    const conversationChoice = !retryContinues && props.run.state === 'interrupted' && !failureCardSaysRecovery && recoveryChoices?.awaitingChoices !== true
        && (failureRecovery?.canRetrySameConversation === true || failureRecovery?.canRetryFreshAgent === true);
    // A Wait has nothing to recover: it ends with an answer or at its date, whether its computer is there or not.
    const heldByWait = dateWait !== null
        || (props.run.state === 'waiting_for_review' && attentionRows.length > 0 && attentionRows.every(attentionWaitsForYou));
    // A sleeping computer comes back with Start, so nothing else says what the Run waits for.
    const failureRecoveryInstruction = retryContinues || ((heldByWait || props.waitingMachine != null) && failureRecovery?.usageLimitWait == null) ? null
        : (failureCardSaysRecovery ? null : failureRecovery?.usageLimitWait ?? recoveryChoices?.waitLine)
        ?? (!conversationChoice && recoveryChoices?.noChoices === true && primaryAction === 'stop' ? t('workflows.recovery.nextStop') : null);
    const recoveryStepToOpen = conversationChoice && failureRecoveryInstruction === null && !heldByWait && props.waitingMachine == null
        && recoveryStepId !== undefined && recoveryStepId !== props.selectedInvocationId ? recoveryStepId : null;
    // Going on comes before giving up: Stop steps back while the page leads to the step's choices.
    const stopIsPrimary = primaryAction === 'stop' && recoveryStepToOpen === null;
    // That line already names the away Machine and when choices appear, so the page does not say contact was lost
    // a second time beside it (FIN-DESIGN-ACCEPT-4 G).
    const failureSaysReconnect = failureRecoveryInstruction != null && failureRecovery?.usageLimitWait == null
        && failureRecoveryInstruction === recoveryChoices?.waitLine;
    const selectedWorkspace = recovery.workspace;
    // The step's name or nothing: an id tells a person nothing.
    const workspaceSourceLabel = selectedWorkspace?.sourceBlockId == null ? null
        : flowProjection?.nodesById.get(selectedWorkspace.sourceBlockId)?.label ?? null;
    const selectedNodeId = props.selectedInvocationId === null ? null : derivedStructure.get(props.selectedInvocationId)?.nodeId ?? null;
    const selectedInvocationCause = describeWorkflowInvocationCause({
        lifecycle: selectedInvocation?.lifecycle ?? null,
        reasonCode: props.selectedInvocationProgress?.reason?.code ?? null,
        reasonDetails: props.selectedInvocationProgress?.reason?.details,
        blockLabel: selectedNodeId === null ? null : flowProjection?.nodesById.get(selectedNodeId)?.label ?? null,
        blockKind: props.selectedInvocationProgress?.blockKind,
        execution: props.selectedInvocationProgress?.execution,
        wait: props.selectedInvocationProgress?.wait,
        poolCapacityWait: props.selectedInvocationProgress?.poolCapacityWait,
        roomWaitMachines,
        machine: machineLabel === null ? null : { name: machineLabel, reachable: props.machineReachable },
    }) ?? props.selectedInvocationComputerWait ?? null;

    /**
     * The state's actions sit in the header beside the Run's own controls (lab run-A): secondary
     * ones first, the one primary last before `⋯`. On a phone page they wrap under the outcome, so
     * the primary leads there instead of landing alone on the second line. Inspect steps is withdrawn
     * while Steps is open, since it would only point at the view already showing.
     */
    // Beside an open failure the pane's own Run again is the primary, so the header keeps its one bordered. Only the header
    // has the failed tests of a suite, so there it leads and the pane offers no second one.
    // An open repair is the one decision of the page, so nothing in the header leads beside it.
    const locatorRepairOpen = props.locatorRepair != null;
    const headerPrimaryAction = primaryAction === 'run_again' && locatorRepairOpen || (primaryAction === 'run_again' && onRunFailedTests === undefined || primaryAction === 'remedy')
        && (failureOpen && detailsPaneAvailable || failurePresentation?.recovery.repairGuidance != null) ? null : primaryAction;
    const onOpenMachineRemedy = props.onOpenMachineRemedy;
    const remedyAction = primaryAction === 'remedy' && failureRemedy !== null && onOpenMachineRemedy !== undefined ? (
        <ToolbarButton
            key="remedy"
            testID={`${testIDPrefix}-remedy-${failureRemedy}`}
            onPress={() => onOpenMachineRemedy(failureRemedy)}
            label={formatWorkflowFailureRemedyLabel(failureRemedy)}
            {...(headerPrimaryAction === 'remedy' ? { tone: 'primary' as const } : {})}
            size="md"
        />
    ) : null;
    const startMachineAction = startMachine ? (
        <ToolbarButton
            key="start-machine"
            testID={`${testIDPrefix}-machine-start`}
            disabled={startMachine.action === undefined}
            busy={startMachine.action === undefined}
            onPress={startMachine.action?.onPress}
            label={startMachine.action?.label ?? t('workflows.recovery.retry')}
            {...(headerPrimaryAction === 'start_machine' ? { tone: 'primary' as const } : {})}
            size="md"
        />
    ) : null;
    const resumeAction = canResume && !controlsAround ? (
        <ToolbarButton
            key="resume"
            testID={`${testIDPrefix}-resume`}
            disabled={operationPending}
            busy={operationPending}
            onPress={onResume}
            label={props.run.state === 'interrupted' ? t('common.continue') : t('workflows.run.resume')}
            {...(primaryAction === 'resume' ? { tone: 'primary' as const } : {})}
            size="md"
        />
    ) : null;
    const runAgainAction = onRunAgain !== undefined ? (
        <View key="run-again" ref={props.runAgainAnchorRef} collapsable={false}>
            <ToolbarButton
                testID={`${testIDPrefix}-run-again`}
                onPress={onRunAgain}
                label={t('workflows.run.runAgain')}
                {...(headerPrimaryAction === 'run_again' && onRunFailedTests === undefined ? { tone: 'primary' as const } : {})}
                size="md"
            />
        </View>
    ) : null;
    const runFailedAction = onRunFailedTests !== undefined ? (
        <ToolbarButton
            key="run-failed-tests"
            testID={`${testIDPrefix}-run-failed-tests`}
            onPress={onRunFailedTests}
            label={t('workflows.start.tests.runFailed')}
            {...(headerPrimaryAction === 'run_again' ? { tone: 'primary' as const } : {})}
            size="md"
        />
    ) : null;
    const anotherRoundAction = onAnotherRound !== undefined ? (
        <ToolbarButton
            key="another-round"
            testID={`${testIDPrefix}-another-round`}
            disabled={operationPending}
            onPress={onAnotherRound}
            label={t('workflows.start.anotherRound')}
            size="md"
        />
    ) : null;
    // The Review the Run produced is its answer (its final output names it, or it declares none): Open review is the
    // outcome, where Open result or Inspect steps would otherwise sit (U8 R4 R2, R6 R4b).
    const resultIsReview = (terminalOutcome?.kind === 'open_result' || terminalOutcome?.kind === 'result_absent')
        && finalOutputIsReview;
    const openArtifact = (artifactId: string) => router.push(artifactResourceRoute({ kind: 'artifact', artifactId },
        navigationScope?.serverId) as never);
    const outcomeAction = resultIsReview && producedReviewId !== null ? (
        <ToolbarButton
            key="open-result"
            testID={`${testIDPrefix}-open-result`}
            onPress={() => openArtifact(producedReviewId)}
            label={t('reviewWalkthrough.detail.openReview')}
            tone="primary"
            size="md"
        />
    ) : terminalOutcome?.kind === 'result_absent' && props.view !== 'steps' ? (
        <ToolbarButton
            key="inspect-steps"
            testID={`${testIDPrefix}-inspect-steps`}
            onPress={() => selectWorkflowNavigationItem(executeNavigation, navigation.model, 'steps')}
            label={t('workflows.run.inspectSteps')}
            size="md"
        />
    // A Report can link to its producer in another Run or to the document it saved.
    ) : terminalOutcome?.kind === 'open_result' && (terminalOutcome.sourceRunId !== undefined
        || runReport === null || runReport.savedArtifactId !== undefined) ? (
        <ToolbarButton
            key="open-result"
            testID={`${testIDPrefix}-open-result`}
            onPress={(event) => {
                if (runReport?.savedArtifactId !== undefined) {
                    openArtifact(runReport.savedArtifactId);
                } else if (terminalOutcome.sourceRunId !== undefined) {
                    router.push(createWorkflowInvocationRoute(terminalOutcome.sourceRunId, terminalOutcome.invocationId, navigationScope?.serverId) as never);
                } else {
                    selectInvocation(terminalOutcome.invocationId, event);
                }
            }}
            label={t('workflows.run.openResult')}
            tone="primary"
            size="md"
        />
    ) : terminalOutcome?.kind === 'see_failures' && !failureOpen ? (
        <ToolbarButton
            key="see-failures"
            testID={`${testIDPrefix}-see-failures`}
            onPress={(event) => selectInvocation(terminalOutcome.invocationId, event)}
            label={t(isWorkflowNotSetUpCodeV1(props.run.errorCode) ? 'workflowSuites.seeWhatStopped' : 'workflows.run.seeFailures')}
            {...(headerPrimaryAction === 'outcome' ? { tone: 'primary' as const } : {})}
            size="md"
        />
    ) : null;
    const primaryElement = headerPrimaryAction === 'outcome' ? outcomeAction
        : headerPrimaryAction === 'resume' ? resumeAction
            : headerPrimaryAction === 'run_again' ? runFailedAction ?? runAgainAction
                : headerPrimaryAction === 'remedy' ? remedyAction
                    : headerPrimaryAction === 'start_machine' ? startMachineAction : null;
    const phonePage = phone && props.embedded !== true;
    // One primary in the page (lab P1). On a phone page, and beside an open details pane where the header has a
    // narrow column, Run again and Another round fold into `⋯` unless one of them is the state's primary; a
    // phone page folds Open workflow there too, so no lone bordered button sits under the view switch.
    // `detailsPaneAvailable` already excludes an embedded Run.
    const compactActions = phonePage || (detailsPaneAvailable && props.selectedInvocationId !== null);
    // Run workflow again never folds where the state shows it as its action (07 §6.1, M15): a failed Run (the
    // way forward beside the failure) and, on a phone page's own row, a Completed one with a result to open.
    const besidePane = compactActions && !phonePage;
    // A suite with only some red tests goes on with those, so there the whole suite is what folds.
    const runAgainIsStateAction = runFailedAction === null && (primaryAction === 'run_again' || props.run.state === 'failed'
        || (terminalOutcome?.kind === 'open_result' && !besidePane));
    const runAgainFolded = compactActions && runAgainAction !== null && !runAgainIsStateAction;
    const anotherRoundFolded = compactActions && anotherRoundAction !== null;
    const secondaryElements = [resumeAction, runAgainFolded ? null : runAgainAction, runFailedAction, anotherRoundFolded ? null : anotherRoundAction, outcomeAction,
        remedyAction, startMachineAction]
        .filter((element) => element !== null && element !== primaryElement);
    const sourceFolded = phonePage;
    const dockStep = activeAttentionIndexRows[0]?.invocation;
    const dockRequest = dockStep && approvalPresentation.byInvocationId.get(dockStep.id);
    const opensPermissionSession = visiblePermissionHold !== null && props.onOpenSession !== undefined;
    // The dock has no row beside it, so for a step's own request it says what the row would say.
    const dockAsks = dockStep && !opensPermissionSession && props.stepOpenRequests?.has(dockStep.id)
        ? [invocationLabel(dockStep), recordedStatuses.get(dockStep.id)?.label].filter(Boolean).join(' · ') : undefined;
    // The phone's dock already opens this Hold when it has no separate Session or approval to open.
    const dockOpensCurrentWork = phoneDock && currentWork?.id === dockStep?.id
        && !opensPermissionSession && !(dockRequest && props.onOpenPublicationRequest);
    const showCurrentWork = !isTerminalWorkflowRunState(props.run.state)
        && (!sourceFolded || (currentWork !== null && !dockOpensCurrentWork));
    const showViewActions = showCurrentWork || (!sourceFolded
        && (viewsShown || props.sourceAction != null || props.sourceActionPending === true));
    const showViewSwitch = navigationShown || showViewActions;
    const stopAvailable = props.run.availability.cancel && props.onCancel !== undefined && !controlsAround;
    const pauseAvailable = props.run.availability.pause && props.onPause !== undefined && !controlsAround;
    // The Wait card owns the paired Stop while it can act. During an exact read the Run header keeps Stop.
    const stopInReview = stopAvailable && props.reviewOffersRunStop === true;
    const stopLabel = props.pendingControl === 'cancel' ? t('workflows.run.stopping')
        : props.cancelRequested === true ? t('workflows.run.stopAgain') : t('workflows.run.stop');
    const menuReplay = runAgainFolded ? onRunAgain : props.onRunAgainFromMenu;
    const stateMenuActions: ItemAction[] = [
        ...(menuReplay ? [{ id: `${testIDPrefix}-run-again`, title: t('workflows.run.runAgain'),
            icon: 'play' as const, onPress: menuReplay }] : []),
        ...(anotherRoundFolded && onAnotherRound ? [{ id: `${testIDPrefix}-another-round`, title: t('workflows.start.anotherRound'),
            icon: 'arrows-clockwise' as const, disabled: operationPending, onPress: onAnotherRound }] : []),
        ...(stopInReview && props.onCancel ? [{ id: `${testIDPrefix}-cancel`, title: stopLabel, icon: 'stop' as const,
            destructive: true, disabled: operationPending, onPress: props.onCancel }] : []),
        ...(sourceFolded && props.sourceAction ? [{ id: `${testIDPrefix}-${props.sourceAction.kind}-workflow`,
            title: props.sourceAction.kind === 'edit' ? t('workflows.run.editWorkflow') : t('workflows.run.openWorkflow'),
            icon: props.sourceAction.kind === 'edit' ? 'pencil-simple' as const : 'tree-structure' as const,
            onPress: props.sourceAction.onPress }] : []),
        ...(sourceFolded && !props.sourceAction && props.sourceActionPending !== true && props.hasSource !== true && props.onSaveAsWorkflow ? [{ id: `${testIDPrefix}-save-as-workflow`,
            title: t('workflows.run.saveAsWorkflow'), icon: 'copy' as const, disabled: props.saveAsWorkflowPending === true,
            onPress: props.onSaveAsWorkflow }] : []),
    ];
    const menuActions = stateMenuActions.length === 0 ? overflowActions : [...stateMenuActions, ...overflowActions];
    const outcomeActions = (
        <>{phonePage ? [primaryElement, ...secondaryElements] : [...secondaryElements, primaryElement]}</>
    );

    const stopControl = stopAvailable && !stopInReview ? (
        // Stop is bordered and neutral: a healthy run is never tinted (07 §3).
        <ToolbarButton
            key="stop"
            testID={`${testIDPrefix}-cancel`}
            disabled={operationPending}
            busy={operationPending}
            onPress={props.onCancel}
            destructive
            {...(stopIsPrimary ? { tone: 'primary' as const } : {})}
            icon={<Icon name="stop" size={ICON_SIZE.sm}
                color={stopIsPrimary ? theme.colors.button.primary.tint : theme.colors.text.secondary} />}
            label={stopLabel}
            size="md"
        />
    ) : null;
    // Keep Stop fixed on an active phone Run when Pause at boundary changes to Resume.
    // An interruption that can go on, or a sleeping computer to start, leads with that primary action.
    const stopLeads = phonePage && primaryAction !== 'start_machine' && !(props.run.state === 'interrupted' && primaryAction === 'resume');
    const stateControls = (
        <>
            {stopLeads ? stopControl : null}
            {outcomeActions}
            {pauseAvailable ? (
                // Pause is the quiet one beside the bordered Stop (lab run-A): two outlines side by side would
                // say the two are equals. It reads what it does, "Pause after this step" (07 §2.3 item 6).
                <SectionActionButton
                    testID={`${testIDPrefix}-pause`}
                    disabled={operationPending}
                    loading={operationPending}
                    onPress={props.onPause}
                    icon="pause-circle"
                    title={t('workflows.run.pauseAtBoundary')}
                />
            ) : null}
            {stopLeads ? null : stopControl}
        </>
    );
    const overflowControl = menuActions.length === 0 ? null : (
        <ItemRowActions
            title={t('common.moreActions')}
            overflowTriggerAccessibilityLabel={t('common.moreActions')}
            actions={menuActions}
            compactThreshold={Number.POSITIVE_INFINITY}
            compactActionIds={[]}
            overflowTriggerTestID={`${testIDPrefix}-overflow`}
            overflowMaxHeightCap={WIDGET_MENU_MAX_HEIGHT_PX}
        />
    );
    // A phone's navigation bar keeps only `⋯`; the state's own actions (Run again, See failures, Stop) stay
    // in the page under the outcome they answer, so the failed page's next step is never behind a menu (lab P1).
    const hasStateControls = resumeAction !== null || remedyAction !== null || startMachineAction !== null
        || (onRunAgain !== undefined && !runAgainFolded) || runFailedAction !== null || (onAnotherRound !== undefined && !anotherRoundFolded)
        || (terminalOutcome !== null && (terminalOutcome.kind !== 'result_absent' || props.view !== 'steps' || resultIsReview))
        || pauseAvailable
        || (stopAvailable && !stopInReview);
    const pageStateControls = phone && props.embedded !== true && hasStateControls;
    const runControls = (
        <View style={[styles.headerControls, outcomeUndecided ? styles.headerControlsHeld : null]}>
            {pageStateControls || props.underTitle === true ? null : stateControls}
            {overflowControl}
        </View>
    );

    // On a wide window the page's lines start under its title, after its mark.
    const titleEdge = phone || props.underTitle === true ? null : styles.onTitleEdge;
    // What the Run gave back, under its outcome. A phone's group brings the page's own edges itself.
    const outcomeSectionStyle = phone ? styles.section : [styles.section, pageSectionStyle, titleEdge];
    // The problem and its repair read as one line: the sentence, then its inline action.
    const problemLine = (
        <View style={styles.problemLine}>
        {props.errorLabel === null || props.errorLabel === undefined ? null : (
            <Text
                testID={`${testIDPrefix}-error`}
                style={[styles.provenance, styles.problemText]}
                // The canonical problem owner already decided whether
                // this interrupts or reports; consumers discarded it and
                // a failed Stop or Retry reached nobody using a reader.
                accessibilityRole={(props.errorSemantics ?? 'alert') === 'alert' ? 'alert' : 'text'}
                accessibilityLiveRegion={(props.errorSemantics ?? 'alert') === 'alert' ? 'assertive' : 'polite'}
                role={props.errorSemantics ?? 'alert'}
            >
                {props.errorLabel}
            </Text>
        )}
        {props.errorDetails?.length ? (
            <TechnicalDetailsDisclosure testID={`${testIDPrefix}-error-details`}
                title={t('approvals.technicalDetails')} lines={props.errorDetails} />
        ) : null}
        {props.onReload === undefined ? null : (
            <ToolbarButton
                testID={`${testIDPrefix}-reload`}
                label={props.reloadLabel ?? t('common.retry')}
                onPress={props.onReload}
                busy={props.reloadBusy}
                disabled={props.reloadBusy}
                size="md"
            />
        )}
        </View>
    );
    const header = (
        <View style={styles.root}>
            {props.lead == null ? null : <View onLayout={measureLead}>{props.lead}</View>}
            {props.embedded === true ? (
                // Inside a host pane (a Work peek, the Inbox's detail) the Run wears the pane's band
                // header, as a peeked Session does (lab session-D): mark, name and facts on the band,
                // the pane's own controls at its end, and the Run's controls on the row beneath.
                <DetailsTabHeader
                    testID={`${testIDPrefix}-header`}
                    title={props.title ?? t('workflows.contentUnavailable')}
                    {...(props.titlePending === true ? { titleControl: <SkeletonTitle line="title"
                        lineHeight={HEADER_BAND_TITLE_TEXT.lineHeight} testID={`${testIDPrefix}-title-pending`} /> } : {})}
                    columnMaxWidthPx={maxWidthStyle.maxWidth}
                    leading={<Icon name="tree-structure" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                    meta={embeddedHeaderMeta}
                    metaLeading={props.machineNamePending ? <SkeletonTitle line="meta"
                        lineHeight={Typography.variant('meta').lineHeight} testID={`${testIDPrefix}-machine-name-pending`} /> : undefined}
                    controls={<View testID={`${testIDPrefix}-controls`}>{runControls}</View>}
                />
            ) : (
                // On a phone the title hangs from the bar that named the page (lab P1), not the page's top rhythm.
                <PageColumnProvider value={props.view === 'items' ? 'dashboard' : declaredColumn}>
                <NavigationLargeTitleProvider largeTitle={phone && props.underTitle !== true}>
                <PageHeader
                    testID={`${testIDPrefix}-header`}
                    title={props.title ?? t('workflows.contentUnavailable')}
                    titlePending={props.titlePending === true}
                    alwaysShowTitle={props.underTitle !== true}
                    actionsPlacement={props.underTitle === true ? 'page' : undefined}
                    // A phone gives the title the full width; the origin fact keeps the workflow glyph (lab P1).
                    leading={phone || props.underTitle === true ? undefined : (
                        <PageHeaderMarkIcon name="tree-structure" />
                    )}
                    meta={headerMeta}
                    actions={runControls}
                    // The Run's controls hang from the title's line, top right, with its facts beneath at full width
                    // (lab run-A); a narrow main beside an open details pane never drops them under the title.
                    {...(phone || props.underTitle === true ? {} : { actionsLayout: 'hang' as const })}
                />
                </NavigationLargeTitleProvider>
                </PageColumnProvider>
            )}
            <View
                testID={`${testIDPrefix}-outcome-region`}
                style={[styles.outcome, titleEdge]}
                accessibilityRole="summary"
            >
                <WorkflowRunOutcomeEmphasis testID={`${testIDPrefix}-outcome-emphasis`}
                    active={props.completionEmphasis === true} onTitleEdge={titleEdge !== null} />
                {/* The headline names the state; the attention card explains its concrete request. */}
                <View style={styles.outcomeLine}>
                    <View style={styles.outcomeMark}>
                        <WorkflowRunStateMark presentation={outcomePresentation} testID={`${testIDPrefix}-outcome-mark`} />
                    </View>
                    {/* The status word and its sentence change in place with one cross-fade (07 §M1). */}
                    <WordCrossFade wordKey={headlineWord} style={styles.outcomeSentenceSlot}>
                    <Text testID={`${testIDPrefix}-outcome`} style={styles.outcomeSentence}>
                        {/* The status word leads in the heading weight; the sentence after it reads as
                            prose (lab run-A). The semantic tone also colours the leading mark. */}
                        {headlineLine.startsWith(headlineWord) ? <>
                            <Text style={[styles.outcomeWord, outcomePresentation.variant === 'neutral' ? null
                                : { color: theme.colors.state[outcomePresentation.variant].textForeground }]}>{headlineWord}</Text>
                            {headlineLine.slice(headlineWord.length)}
                        </> : headlineLine}
                    </Text>
                    </WordCrossFade>
                </View>
                {props.teamAccessLabel ? <Text testID={`${testIDPrefix}-access`} style={[styles.provenance, styles.outcomeDetail]}>
                    {props.teamAccessLabel}
                </Text> : null}
                {props.waitingMachine?.reason ? <Text testID={`${testIDPrefix}-machine-reason`} style={[styles.provenance, styles.outcomeDetail]}>
                    {props.waitingMachine.reason}
                </Text> : null}
                {/* The failed step the outcome names by its number, by its title (WAVE-ACCEPT-1118D c1). */}
                {failedStep?.title && testHeadline === null ? <Text testID={`${testIDPrefix}-failed-step-title`} numberOfLines={1}
                    style={[styles.provenance, styles.outcomeDetail]}>{failedStep.title}</Text> : null}
                {failureHandlerRan ? <Text style={[styles.provenance, styles.outcomeDetail]}>
                    {t('workflows.run.failureHandlerRan')}
                </Text> : null}
                {/* The quiet second line: what keeps going and what waits on it (lab run-A). */}
                {resuming || consequence === null ? null : <Text testID={`${testIDPrefix}-consequence`} style={[styles.provenance, styles.outcomeDetail]}>
                    {consequence}
                </Text>}
                {computerHoursUntil === null ? null : <Text testID={`${testIDPrefix}-computer-hours`} style={[styles.provenance, styles.outcomeDetail]}>
                    {t('cloudComputers.staysOnForRun', { until: computerHoursUntil,
                        payer: props.ownComputerHours?.teamId ? 'team' : props.ownComputerHours?.kind ? 'own' : 'unknown' })}
                </Text>}
                {/* What ended the Run stands directly under its state, before what else can be done with it. */}
                {props.errorIsFailureReason ? problemLine : null}
                {waitingForPool && <Text testID={`${testIDPrefix}-pool-wait-reason`} style={[styles.provenance, styles.outcomeDetail]}>
                    {t('connectedServices.diagnostics.body.no_eligible_group_member')}
                </Text>}
                {failureReason ? <Text testID={`${testIDPrefix}-failure-reason`} style={[styles.provenance, styles.outcomeDetail]}>
                    {failureReason}
                </Text> : failureReasonPending ? (
                    // The cause's own line, held while the first failure resolves, so it fills in without moving the page.
                    <Text testID={`${testIDPrefix}-failure-reason-pending`} style={[styles.provenance, styles.outcomeDetail]}
                        accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{'\u00A0'}</Text>
                ) : null}
                {handlerFailures.map(failure => (
                    <Text key={failure.invocationId} testID={`${testIDPrefix}-handler-failure-${failure.blockId}`}
                        style={[styles.provenance, styles.outcomeDetail]}>
                        {failure.label} · {failure.cause}
                    </Text>
                ))}
                {failureRecoveryInstruction ? <Text testID={`${testIDPrefix}-failure-next`} style={[styles.provenance, styles.outcomeDetail]}>
                    {failureRecoveryInstruction}
                </Text> : null}
                {recoveryStepToOpen === null ? null : (
                    <View style={[styles.headerControls, styles.outcomeDetail]}>
                        <ToolbarButton testID={`${testIDPrefix}-failure-choices`} tone="primary" size="md"
                            label={t('workflows.recovery.seeHowToContinue')}
                            onPress={(event) => selectStep(recoveryStepToOpen, event)} />
                    </View>
                )}
                {props.failedStartComputer ? <View style={styles.outcomeStateLine}><SurfaceStateCard testID={`${testIDPrefix}-computer-left`} size="line" lineLayout="notice"
                    kind={props.failedStartComputer.action ? 'warning' : 'loading'} title={props.failedStartComputer.line}
                    {...(props.failedStartComputer.action ? { action: { testID: `${testIDPrefix}-computer-left-end`, ...props.failedStartComputer.action } } : {})} /></View> : null}
                {/* Contact loss is all that is known; resume choices come from
                    the recovery owner once the current state is. */}
                {props.machineReachable === false && (!props.machineStatus || props.machineStatus.bucket === 'offline') && !isTerminalWorkflowRunState(props.run.state)
                    // A Run that never started on that Machine lost nothing, and its outcome line says what it waits for.
                    && !waitsToStart
                    // Waiting for a date, that line already says the Run goes on once this computer is back.
                    && dateWait === null
                    && !failureSaysReconnect
                    // A selected step that stopped says when its choices appear, in its recovery card (DESIGN-17 R1).
                    && !(selectedInvocation?.lifecycle === 'failed' || selectedInvocation?.lifecycle === 'outcome_uncertain') ? (
                    <Text testID={`${testIDPrefix}-machine-unavailable`} style={styles.provenance}>
                        {/* Its cause first, so "choices will appear" never reads without a reason. */}
                        {props.machineName ? t('workflows.run.machineUnavailable', { machine: props.machineName }) : null}
                        {props.machineName && !heldByWait ? ' ' : null}{heldByWait && props.machineName ? null : t('workflows.run.machineUnavailableBody')}
                    </Text>
                ) : null}

                {props.usageLabel === null || props.usageLabel === undefined ? null : (
                    <Text testID={`${testIDPrefix}-usage`} style={styles.metric}>{props.usageLabel}</Text>
                )}
                {/* One final-output row: either the selected result, or its
                    explicit absence once the Run has settled. Never both. */}
                {/* A prose result reads as one quiet line under the outcome (lab run-A); a structured result
                    is read in its result pane, which Open result opens, never printed above the Map. */}
                {props.resultLabel === null || props.resultLabel === undefined
                    || normalizeResultPreview(props.resultLabel).kind === 'json' ? null : (
                    <Text testID={`${testIDPrefix}-result`} style={styles.metric} numberOfLines={2}>{readReturnedLines(props.resultLabel, 'all')}</Text>
                )}

                {props.originReportWaitingForComputer ? (
                    <Text testID={`${testIDPrefix}-origin-report-waiting-for-computer`} accessibilityLiveRegion="polite" style={styles.provenance}>
                        {t('workflows.run.report.title')} · {props.originReportWaitingForComputer.machineName === null
                            ? t('workflows.run.waitsForMachineOnlineUnknown')
                            : t('workflows.run.waitsForMachineOnline', { machine: props.originReportWaitingForComputer.machineName })}
                    </Text>
                ) : null}

                {props.resultCard}
                {pageStateControls ? (
                    <View testID={`${testIDPrefix}-page-controls`} style={styles.headerControls}>{stateControls}</View>
                ) : phone && props.embedded !== true && outcomeUndecided ? <View style={styles.headerControlsHeld} /> : null}
                {props.run.state === 'skipped' ? (
                    <View testID={`${testIDPrefix}-quiet-skipped`} style={styles.headerControls}>
                        {testHeadline === null ? <Text testID={`${testIDPrefix}-quiet-skipped-summary`} style={styles.metric}>
                            {formatQuietSkippedRunRowSubtitle({
                                skippedReason: props.run.skippedReason ?? props.run.errorCode,
                                skippedSummary: props.run.skippedSummary,
                                observedAgentTurns: props.run.observedAgentTurns,
                                stepProgress: props.run.stepProgress,
                                stepProgressCurrentness: props.run.stepProgressCurrentness,
                                sessionPlacement: props.sessionPlacement,
                                machineLabel: props.machineName,
                            })}
                        </Text> : null}
                        {props.onRunAgainAnyway ? (
                            <ToolbarButton
                                testID={`${testIDPrefix}-run-again-anyway`}
                                label={t('workflows.run.runAgainAnyway')}
                                onPress={props.onRunAgainAnyway}
                            />
                        ) : null}
                    </View>
                ) : null}
                {canOpenWorkflowRunFailureInSideChat(props.run.state, failurePresentation) && props.onOpenFailureInSideChat ? (
                    <View testID={`${testIDPrefix}-failure-side-chat-row`} style={styles.headerControls}>
                        <ToolbarButton
                            testID={`${testIDPrefix}-open-failure-side-chat`}
                            icon={<Icon name="sparkle" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
                            label={t('sideChat.openInSideChat')}
                            onPress={() => props.onOpenFailureInSideChat?.({
                                runId: props.run.id,
                                errorCode: props.run.errorCode ?? null,
                                summary: props.resultLabel ?? props.run.errorCode ?? 'Workflow run failed',
                            })}
                        />
                    </View>
                ) : null}
                {props.runAgainStatus}
                {/* The durable receipt, so the request survives its own
                    transport and names what it is waiting on. */}
                {machineLabel !== null && props.cancelRequested === true && !isTerminalWorkflowRunState(props.run.state) ? (
                    <Text testID={`${testIDPrefix}-cancel-requested`} style={styles.provenance}>
                        {t('workflows.run.stopRequested', {
                            machine: machineLabel,
                        })}
                    </Text>
                ) : null}
                {/* A terminal outcome and unresolved stop confirmation are separate owner facts. */}
                {props.deleteBlockedByCustody && (props.run.state === 'cancelled' || !stopPending) ? (
                    <Text testID={`${testIDPrefix}-custody-pending`} style={styles.provenance}>
                        {machineLabel !== null && props.machineReachable === false
                            ? t('workflows.recovery.deleteNeedsMachine', { machine: machineLabel })
                            : t('workflows.recovery.waitingForStop')}
                    </Text>
                ) : null}
                {/* A publication that waits on its approval names it and opens it, also once the Run is terminal. */}
                {approvalPresentation.unassigned.length === 0
                    || props.onOpenPublicationRequest === undefined ? null : (
                    <ListPresentationProvider value="page" pageInsets="contained">
                        <ItemGroup header="none" constrainToContentWidth={false}>
                            {approvalPresentation.unassigned.map((request) => (
                                <WorkflowRunPublicationRequestRow
                                    key={request.artifactId}
                                    testID={`${testIDPrefix}-publication-request-${request.artifactId}`}
                                    artifactId={request.artifactId}
                                    serverId={props.serverId}
                                    onOpen={() => props.onOpenPublicationRequest?.(request)}
                                />
                            ))}
                        </ItemGroup>
                    </ListPresentationProvider>
                )}
                {props.errorIsFailureReason ? null : problemLine}
            </View>

            {!viewerCanAct || attentionCount === 0 || (phoneDock && !hasKinds) ? null : (
                <View
                    testID={`${testIDPrefix}-needs-you`}
                    style={[styles.section, pageSectionStyle, titleEdge]}
                    // A still-paged window cannot promise a total: the loaded
                    // rows are stated as loaded so a reader never mistakes them
                    // for every intervention that remains.
                    accessibilityLabel={props.attentionHasMore === true
                        ? `${String(attentionCount)} ${t('workflows.a11y.needsYouLoaded')}`
                        : t('workflows.a11y.needsYou', { count: attentionCount })}
                >
                    <View style={[styles.sectionHeading, phone ? styles.headingOnTextEdge : null]}>
                        <Text style={styles.sectionTitle}>{t('workflows.run.needsYou')}</Text>
                        <Text style={styles.sectionCount}>{props.attentionHasMore === true
                            ? `${String(attentionCount)} ${t('workflows.run.needsYouLoadedCount')}`
                            : String(attentionCount)}</Text>
                    </View>
                    <SelectionListFilterChips filters={waitKindFilters} placement="row" edge="page" />
                    {/* What needs the person is an index of rows on the page's one neutral sheet (lab
                        run-A): the amber stays on the hand, the held step on the Map and the review card. */}
                    <ListPresentationProvider value="page" pageInsets="contained">
                        <ItemGroup header="none" constrainToContentWidth={false}>
                            {visiblePermissionHold ? (
                                <Item
                                    title={t('workflows.run.attentionWaitRow', { step: visiblePermissionHold.label })}
                                    subtitle={visiblePermissionHold.laneLabel}
                                    icon={<Icon name="hand" size={ICON_SIZE.sm} color={theme.colors.state.warning.foreground} />}
                                    showChevron={false}
                                    rightElement={props.onOpenSession === undefined ? undefined : (
                                        <ToolbarButton
                                            testID={`${testIDPrefix}-needs-you-${visiblePermissionHold.invocationId}`}
                                            onPress={() => props.onOpenSession?.(visiblePermissionHold.sessionId)}
                                            label={t('runs.openSession')}
                                            size="md"
                                        />
                                    )}
                                />
                            ) : null}
                            {activeAttentionIndexRows.map(({ invocation, members, waitKind, until }) => {
                                const request = approvalPresentation.byInvocationId.get(invocation.id);
                                const step = invocationLabel(invocation) ?? t('workflows.contentUnavailable');
                                const reviewing = members.some((member) => member.id === props.selectedInvocationId);
                                const entry = derivedStructure.get(invocation.id);
                                // One row per step: a For-each's held items read as their count, and Review
                                // opens the first (DESIGN-15 R6), rather than one identical sentence per item.
                                const where = entry === undefined ? undefined : members.length > 1
                                    ? [formatOccurrence(entry.occurrence.filter((coordinate) => coordinate.kind !== 'item' && coordinate.kind !== 'iteration')),
                                        t('workflows.run.attentionItemCount', { count: members.length })].filter(Boolean).join(' \u00b7 ')
                                    : formatOccurrence(entry.occurrence);
                                return (
                                    <Item
                                        key={invocation.id}
                                        testID={`${testIDPrefix}-needs-you-step-${invocation.id}`}
                                        // Under "Needs you" a Wait for you is named by its step: the heading already says it waits for
                                        // the person (U8 R4 A1). A held result still says it waits for a review.
                                        title={invocation.lifecycle !== 'waiting_for_review' || attentionWaitsForYou(invocation) ? step
                                            : t('workflows.run.attentionReviewRow', { step })}
                                        subtitle={invocation.lifecycle === 'waiting_for_review' ? [until, waitKind, where].filter(Boolean).join(' · ') || undefined
                                            : [(recordedStatuses.get(invocation.id) ?? describeWorkflowInvocationLifecycle(invocation.lifecycle)).label, where].filter(Boolean).join(' · ')}
                                        icon={<Icon name="hand" size={ICON_SIZE.sm} color={theme.colors.state.warning.foreground} />}
                                        showChevron={false}
                                        selected={reviewing}
                                        rightElement={request && props.onOpenPublicationRequest ? (
                                            <ToolbarButton
                                                testID={`${testIDPrefix}-needs-you-${invocation.id}`}
                                                onPress={() => props.onOpenPublicationRequest?.(request)}
                                                label={t('inbox.work.detail.openApproval')}
                                                accessibilityLabel={`${t('inbox.work.detail.openApproval')}: ${step}`}
                                                size="md"
                                            />
                                        ) : reviewing
                                            // The open review is a state of the selected row, not a second button (lab 1105 R1).
                                            ? <Text testID={`${testIDPrefix}-needs-you-${invocation.id}`} variant="body"
                                                style={{ color: theme.colors.text.secondary }}>{t('workflows.run.reviewing')}</Text>
                                            : <ToolbarButton
                                                testID={`${testIDPrefix}-needs-you-${invocation.id}`}
                                                onPress={(event) => selectInvocation(invocation.id, event)}
                                                tone={invocation.id === primaryReviewId ? 'primary' : 'default'}
                                                label={t('workflows.run.review')}
                                                accessibilityLabel={`${t('workflows.run.review')}: ${step}`}
                                                size="md"
                                            />
                                        }
                                    />
                                );
                            })}
                        </ItemGroup>
                    </ListPresentationProvider>
                    {props.onLoadMoreAttention === undefined ? null : (
                        <WorkflowRunPagingAction
                            testIDPrefix={`${testIDPrefix}-needs-you`}
                            onLoadMore={props.onLoadMoreAttention}
                            loading={props.loadingMoreAttention === true}
                            failed={props.loadMoreAttentionFailed === true}
                        />
                    )}
                </View>
            )}

            {!showsSuiteResults ? null : <WorkflowSuiteResults
                tests={suiteTests.map(testRow)} counts={suiteCounts} settled={runEnded}
                facts={props.testBasis === undefined ? [] : describeWorkflowSuiteBasis(props.testBasis, suiteTests)}
                sizes={suiteSizes}
                replay={!props.suiteFilms || props.definition === null ? null : { film: props.suiteFilms, record: {
                    runId: props.run.id, definition: props.definition, invocations: props.invocations, structure: derivedStructure,
                    progressById: structureProgressById ?? NO_PROGRESS, statuses: recordedStatuses, labelOf: invocationLabel, causeOf: (id) => readStop(id)?.cause ?? null } }}
                onReplay={props.onDeselectInvocation}
                selectedInvocationId={props.selectedInvocationId} onSelect={selectInvocation} onRetry={suiteResults?.retry}
                testIDPrefix={`${testIDPrefix}-suite`}
                style={[styles.section, pageSectionStyle, titleEdge]} />}

            {/* A Workflow without tests still says which file and which code a pull request's Run used. */}
            {props.testBasis === undefined || showsSuiteResults ? null : (
                <View style={[styles.section, pageSectionStyle, titleEdge]}>
                    <ListPresentationProvider value="page" pageInsets="contained">
                        <ItemGroup header="none" surface="none" constrainToContentWidth={false}>
                            <RecordFacts testID={`${testIDPrefix}-basis`} facts={describeWorkflowSuiteBasis(props.testBasis, [])} />
                        </ItemGroup>
                    </ListPresentationProvider>
                </View>
            )}

            {!showsReport ? null : <WorkflowRunReportCard report={runReport} referenceLabel={runReportReference}
                improve={{ serverId: props.serverId ?? null, ...(props.run.where ? { target: props.run.where } : {}) }}
                {...(navigationScope ? { results: { serverId: navigationScope.serverId, runId: props.run.id, enabled: props.active !== false } } : {})}
                testIDPrefix={`${testIDPrefix}-report`} phone={phone}
                style={outcomeSectionStyle} />}

            {runAnswers.length === 0 ? null : <WorkflowRunAnswersCard answers={runAnswers}
                testIDPrefix={`${testIDPrefix}-answers`} phone={phone}
                style={outcomeSectionStyle} />}

            {navigationScope ? <WorkflowRunCameBack serverId={navigationScope.serverId} runId={props.run.id} enabled={props.active !== false}
                phone={phone} testID={`${testIDPrefix}-came-back`} style={[outcomeSectionStyle, phone && !showViewSwitch ? styles.sectionBeforeView : null]} /> : null}

            {/* A run that starts a Review (a Hunt) shows that Review itself: its findings so far (lab `hunts-running`). */}
            {/* A phone page without its view switch row gives the summary the page's section gap before the Map (U8 R4 R3). */}
            {producedReviewId ? <WorkflowRunReview runId={props.run.id} scope={navigationScope} enabled={props.active !== false}
                reviewId={producedReviewId} workflowId={props.resultReview?.workflowId ?? null}
                glance={props.resultReview?.glance}
                workflowFailureCode={props.run.errorCode}
                openedFromHeader={resultIsReview}
                showEarlierOpen={isTerminalWorkflowRunState(props.run.state)}
                runningReviewers={runningReviewers}
                testID={`${testIDPrefix}-review`} style={[styles.section, pageSectionStyle, titleEdge,
                    phone && !showViewSwitch ? styles.sectionBeforeView : null]} /> : null}

            {/* The view switch: Map · Steps · Activity (07 §2.1, §3 control table). `flow` stays the
                route's view id; the person reads the one map as Map. */}
            {/* A phone keeps its pages in the bottom bar and folds a settled Run's source action into ⋯: with neither
                here, the row is absent rather than an empty band above the view. */}
            {showViewSwitch ? (
            <View testID={`${testIDPrefix}-view-switch`} style={[styles.viewSwitch, phone ? styles.viewSwitchPhone : styles.viewSwitchOnMark]}>
                {/* A phone's pages usually live in the bottom bar; no wrapper, so an absent strip leaves no gap. */}
                {!viewsShown ? null : phone ? <WorkflowPageNavigation navigation={navigation} phone inPage={props.underTitle === true}
                    testIDPrefix={`${testIDPrefix}-view`}
                    onSelect={selectNavigation} /> : <View style={styles.viewTabs}>
                    <WorkflowPageNavigation navigation={navigation} phone={false}
                        testIDPrefix={`${testIDPrefix}-view`}
                        onSelect={selectNavigation} />
                </View>}
                {/* A phone folds the source action into ⋯, so a settled Run's phone page has no row here to reserve. */}
                {showViewActions ? <View style={[styles.viewActions, phone ? styles.viewActionsPhone : styles.viewActionsTrailing]}>
                    {/* A quiet way back to what is happening now; the source action stays the bordered one (lab run-A). */}
                    {showCurrentWork ? <SectionActionButton testID={`${testIDPrefix}-show-current-work`}
                        title={t('workflows.run.showCurrentWork')} icon="target"
                        disabled={currentWork === null}
                        onPress={(event) => { if (currentWork !== null) selectStep(currentWork.id, event); }} /> : null}
                    {sourceFolded ? null : props.sourceAction ? <ToolbarButton
                        testID={`${testIDPrefix}-${props.sourceAction.kind}-workflow`}
                        label={props.sourceAction.kind === 'edit' ? t('workflows.run.editWorkflow') : t('workflows.run.openWorkflow')}
                        size="md" onPress={props.sourceAction.onPress}
                    /> : props.sourceActionPending === true ? (
                        <View testID={`${testIDPrefix}-source-action-reserved`} style={styles.reservedSlot}
                            aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                            <ToolbarButton label={t('workflows.run.editWorkflow')} size="md" disabled onPress={() => {}} />
                        </View>
                    ) : props.hasSource !== true && props.onSaveAsWorkflow ? <ToolbarButton
                        testID={`${testIDPrefix}-save-as-workflow`}
                        label={t('workflows.run.saveAsWorkflow')} size="md"
                        onPress={props.onSaveAsWorkflow} disabled={props.saveAsWorkflowPending === true}
                        busy={props.saveAsWorkflowPending === true}
                    /> : null}
                </View> : null}
            </View>
            ) : null}
        </View>
    );

    const selectedPieceLeaves = props.selectedPieceLeaves ?? props.materializedLeaves;
    /**
     * The one selected detail, built once and handed to whichever presentation
     * the layout selects. A different attempt is a different review — the
     * reviewed continuation and its disclosure never carry across — which the
     * modal presenter honours through `identity` and the inspector through
     * `key`.
     */
    const selectedDetail = React.useMemo(() => {
        const entry = props.selectedInvocationId === null ? undefined : derivedStructure.get(props.selectedInvocationId);
        let sourceKey = '$root';
        let definition = props.definition;
        // The occurrence's call path identifies the accepted sidecar. Child
        // workflows may reuse block ids; an unscoped id must not name a role.
        for (const coordinate of entry?.occurrence ?? []) {
            if (coordinate.kind !== 'workflow') continue;
            const call = definition === null ? undefined : walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
                .find((block) => block.id === coordinate.blockId && block.kind === 'workflow');
            if (call?.kind !== 'workflow') { definition = null; break; }
            sourceKey = call.workflowRef;
            definition = props.frozenChildren?.[sourceKey] ?? null;
        }
        const leaf = definition === null || entry === undefined ? undefined
            : selectedPieceLeaves?.find((candidate) => candidate.sourceKey === sourceKey && candidate.blockId === entry.blockId);
        const block = definition === null || entry === undefined ? undefined
            : walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).find((candidate) => candidate.id === entry.blockId);
        // Every accepted leaf carries the resolved default Agent; only an Agent step runs it.
        const agentTarget = leaf?.kind === 'step' ? leaf.selection.agentTarget : null;
        const targetKey = agentTarget == null ? null : resolveBackendTargetKeyV2(agentTarget);
        const identity = (leaf?.role ? roleDisplayName(leaf.role) : null) ?? (targetKey === null ? null : presentEngine({ agentTargetKey: targetKey }).label ?? formatAgentLikeIdForDisplay(targetKey));
        const attempt = selectedInvocation?.attempt ?? props.selectedInvocationProgress?.attempt;
        // The state and its execution time are said once, here (DESIGN-16 D5): "Attempt 1 · Completed · 5 min".
        // The time is the opened progress's own execution timing, never the index's admission timestamps.
        const lifecycle = selectedInvocation?.lifecycle;
        const recorded = selectedInvocation === null ? undefined : recordedStatuses.get(selectedInvocation.id);
        const parts = [block?.kind === 'wait' ? undefined : identity, entry === undefined ? undefined : formatOccurrence(entry.occurrence),
            block?.kind === 'wait' || attempt === undefined ? undefined : describeWorkflowInvocationAttempt(attempt).label,
            // A held result's card says its state on its own line; the header doesn't say it again.
            recorded?.detail ?? recorded?.label ?? (lifecycle === undefined || (lifecycle === 'waiting_for_review' && block?.kind !== 'wait' && props.renderReviewCard !== undefined) ? undefined
                : selectedInvocation !== null && attentionWaitsForYou(selectedInvocation)
                    ? viewerCanAct ? t('workflows.review.waitTitle') : workflowRunWaitingWord()
                    : describeWorkflowInvocationLifecycle(lifecycle, { ...invocationStatusContext, blockKind: props.selectedInvocationProgress?.blockKind ?? block?.kind }).label),
            formatWorkflowInvocationElapsedLabel(props.selectedInvocationProgress?.timing) ?? undefined];
        return {
            subtitle: parts.filter((part): part is string => Boolean(part)).join(' \u00b7 ') || null,
            waitPrompt: block?.kind === 'wait' ? block.document.text : null,
            // A finished Setup step names what it installed, from the input this Run froze.
            setupOutcome: block?.kind === 'action' && lifecycle === 'completed'
                ? describeWorkflowSetupOutcome({ blocks: [block], machine: setupMachine }) : null,
            machineSetupStep: block?.kind === 'action' && block.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1,
            startsReview: block?.kind === 'action' && block.actionId === REVIEW_START_ACTION_ID_V1,
            checkLook: sourceKey === '$root' && block?.kind === 'step'
                && (block.metricReaction !== undefined || (definition?.homeViewCheck !== undefined && block.id === CHECK_LOOK_STEP_ID)),
        };
    }, [attentionWaitsForYou, derivedStructure, formatOccurrence, invocationStatusContext, presentEngine, props.definition, props.frozenChildren, setupMachine, viewerCanAct,
        selectedPieceLeaves, props.selectedInvocationId, props.selectedInvocationProgress?.attempt,
        props.selectedInvocationProgress?.blockKind, props.selectedInvocationProgress?.timing, selectedInvocation, recordedStatuses]);
    const selectedDetailSubtitle = selectedDetail.subtitle;
    // A step with no recovery choice still has a way forward on this page: the action the Run itself offers
    // (Stop while it is open, Run again once it has ended, else the workflow it came from). The card names
    // that action instead of ending on what cannot be done.
    const noChoicesNext: WorkflowInvocationDetailProps['noChoicesNext'] =
        props.run.availability.cancel && props.onCancel !== undefined ? 'stop'
            // The same replay the card offers as its button, so the card never says "run it again" without one; while the
            // header shows Run workflow again the card says only why (DESIGN-ACCEPT-7 NF-10).
            : onRunAgain !== undefined ? runAgainFolded && onRunFailedTests === undefined ? 'run_again' : null
                : props.sourceAction ? 'open_workflow' : null;
    // A running Run gets past a failed attempt by itself, and a held one offers the step's choices once it is
    // interrupted, so the card doesn't say to stop either.
    // A test is not something to resume: it is run again.
    const goesOn = retryContinues || props.waitingMachine != null || props.run.state === 'running' || props.run.state === 'waiting_for_review'
        || parkedOnInterruptedSteps || purpose !== undefined;
    const stepTitle = selectedInvocation === null ? undefined : invocationLabel(selectedInvocation) ?? undefined;
    const origin = props.run.origin;
    const checkIdentity = React.useMemo(() => selectedDetail.checkLook && origin.kind === 'automation' && origin.cause?.kind === 'trigger'
        ? props.definition?.homeViewCheck ?? { automationId: origin.automationId, triggerId: origin.cause.triggerId }
        : null, [selectedDetail.checkLook, origin, props.definition?.homeViewCheck]);
    const detailProps = React.useMemo((): WorkflowSelectedDetailInput | null => (
        props.selectedInvocationId === null ? null : {
            onSelectInvocation: selectInvocation,
            ...(props.latestAttemptInvocationId == null || props.latestAttemptInvocationId === props.selectedInvocationId ? {}
                : { onSelectLatestAttempt: () => selectStep(props.latestAttemptInvocationId!) }),
            progress: props.selectedInvocationProgress ?? null,
            finalResult: props.selectedInvocationId === props.finalOutputInvocationId && props.result !== undefined
                ? { value: props.result } : null,
            recovery,
            resultAction: checkIdentity && origin.kind === 'automation' && selectedInvocation?.lifecycle === 'completed'
                ? <CheckReportImprove check={checkIdentity} serverId={props.serverId}
                    evidence={createWorkflowInvocationRoute({ kind: 'occurrence', automationId: origin.automationId, runId: props.run.id },
                        props.selectedInvocationId, props.serverId)} />
                : undefined,
            locatorRepair: props.locatorRepair,
            testFilm: props.testFilm == null ? null : <WorkflowTestFilmSection {...props.testFilm} runId={props.run.id}
                title={stepTitle ?? t('workflows.run.untitled')} testIDPrefix={testIDPrefix} />,
            lifecycle: selectedInvocation?.lifecycle ?? null,
            investigationSubject: props.serverId ? { kind: 'workflowRun', serverId: props.serverId, runId: props.run.id } : null,
            waitPrompt: selectedDetail.waitPrompt,
            workspaceSourceLabel,
            definition: props.definition,
            cause: selectedInvocationCause,
            machine: machineLabel === null || props.machineReachable === undefined ? null : {
                name: machineLabel,
                reachable: props.machineReachable,
            },
            operationPending,
            // One filled action per page: while the header leads with Stop or Run again, the pane's matching way
            // forward stays bordered (DESIGN-ACCEPT-5 NF-10: two filled "Run workflow again").
            recoveryPrimaryDisplay: primaryAction === 'stop' || headerPrimaryAction === 'run_again' ? 'secondary' : 'default',
            noChoicesNext,
            goesOn,
            stepTitle,
            setupOutcome: selectedDetail.setupOutcome,
            machineSetupStep: selectedDetail.machineSetupStep,
            // The embedded Review already shows this step's result, so its raw record stays out of the pane (U8 R4 R1).
            ...(workflowStepResultShownByRunReview({ producedReviewId, finalOutputIsReview,
                finalOutputInvocationId: props.finalOutputInvocationId, selectedInvocationId: props.selectedInvocationId,
                selectedStartsReview: selectedDetail.startsReview,
                selectedResult: props.selectedInvocationProgress?.result }) ? { resultShownAbove: true } : {}),
            // The Run's own replay, offered on the failed step that has no recovery choice of its own, and only while the
            // header does not already show it: the page offers Run workflow again once (DESIGN-ACCEPT-7 NF-10).
            ...(onRunAgain === undefined || !runAgainFolded || onRunFailedTests !== undefined ? {} : { onRunAgain }),
            ...(props.onOpenMachineRemedy === undefined ? {} : { onOpenMachineRemedy: props.onOpenMachineRemedy }),
            ...(props.onDebugInEditor === undefined ? {} : { onDebugInEditor: props.onDebugInEditor }),
            testIDPrefix,
            ...(props.selectedContentUnavailable === undefined
                ? {}
                : { contentUnavailable: props.selectedContentUnavailable }),
            contentReadState: props.renderReviewCard === undefined ? props.selectedReadState : null,
            isRunOwner: props.isRunOwner,
            ...(props.onRespondToRequest === undefined
                ? {}
                : { onRespondToRequest: props.onRespondToRequest }),
            ...(props.pendingRequestIds === undefined
                ? {}
                : { pendingRequestIds: props.pendingRequestIds }),
            ...(props.onCopyWorkspace === undefined ? {} : { onCopyWorkspace: props.onCopyWorkspace }),
            ...(props.onOpenWorkspace === undefined ? {} : { onOpenWorkspace: props.onOpenWorkspace }),
            ...(props.onReattach === undefined ? {} : { onReattach: props.onReattach }),
            ...(props.onRetrySameConversation === undefined
                ? {}
                : { onRetrySameConversation: props.onRetrySameConversation }),
            ...(props.onRetryFreshAgent === undefined
                ? {}
                : { onRetryFreshAgent: props.onRetryFreshAgent }),
            ...(props.onRetry === undefined ? {} : { onRetry: props.onRetry }),
            ...(props.onRetryWithReplacement === undefined
                ? {}
                : { onRetryWithReplacement: props.onRetryWithReplacement }),
            ...(props.onContinuePrepared === undefined
                ? {}
                : { onContinuePrepared: props.onContinuePrepared }),
            ...(props.uncertaintyAcknowledged === undefined
                ? {}
                : { uncertaintyAcknowledged: props.uncertaintyAcknowledged }),
            ...(props.onAcknowledgeUncertainPriorEffects === undefined
                ? {}
                : { onAcknowledgeUncertainPriorEffects: props.onAcknowledgeUncertainPriorEffects }),
            ...(props.onStartReviewedNewRun === undefined
                ? {}
                : { onStartReviewedNewRun: props.onStartReviewedNewRun }),
            ...(props.onRunWithAnotherAgent === undefined ? {} : { onRunWithAnotherAgent: props.onRunWithAnotherAgent }),
            ...(props.onRestoreWorkspace === undefined ? {} : { onRestoreWorkspace: props.onRestoreWorkspace }),
        }
    ), [
        operationPending,
        primaryAction,
        headerPrimaryAction,
        noChoicesNext,
        goesOn,
        stepTitle,
        onRunAgain,
        runAgainFolded,
        onRunFailedTests,
        checkIdentity,
        origin,
        props.locatorRepair,
        props.testFilm,
        props.onOpenMachineRemedy,
        props.onDebugInEditor,
        selectedDetail.setupOutcome,
        selectedDetail.machineSetupStep,
        selectedDetail.startsReview,
        producedReviewId,
        finalOutputIsReview,
        props.onAcknowledgeUncertainPriorEffects,
        props.onContinuePrepared,
        props.onCopyWorkspace,
        props.onOpenWorkspace,
        props.onReattach,
        props.isRunOwner,
        props.onRespondToRequest,
        props.onRestoreWorkspace,
        props.onRetry,
        props.onRetryFreshAgent,
        props.onRetrySameConversation,
        props.onRetryWithReplacement,
        props.onStartReviewedNewRun,
        props.onRunWithAnotherAgent,
        props.pendingRequestIds,
        props.selectedContentUnavailable,
        props.selectedReadState,
        props.renderReviewCard,
        props.selectedInvocationId,
        props.selectedInvocationProgress,
        props.finalOutputInvocationId,
        props.result,
        props.uncertaintyAcknowledged,
        recovery,
        selectedDetail.waitPrompt,
        selectedInvocation?.lifecycle,
        selectedInvocationCause,
        machineLabel,
        props.machineReachable,
        props.serverId,
        props.run.id,
        selectInvocation,
        selectStep,
        props.latestAttemptInvocationId,
        testIDPrefix,
        workspaceSourceLabel,
        props.definition,
    ]);
    const selectedDetailTitle = selectedInvocation === null
        ? t('workflows.run.untitled')
        : props.selectedTitle ?? invocationLabel(selectedInvocation) ?? t('workflows.run.untitled');

    const selectedExecution = props.selectedInvocationProgress?.execution;
    const headerExecution = props.selectedRelatedExecution?.execution ?? selectedExecution;
    const headerExecutionInspectable = props.selectedRelatedExecution?.canInspectExecution ?? recovery.canInspectExecution;
    const selectedHeaderActions = headerExecutionInspectable && headerExecution !== undefined
        ? headerExecution.kind === 'detached_run' && props.onOpenExecutionRun !== undefined
            ? <IconButton testID={`${testIDPrefix}-selected-open-execution`} variant="plain" iconName="arrows-out"
                accessibilityLabel={t('workflows.run.openExecution')} tooltip={t('workflows.run.openExecution')}
                onPress={() => props.onOpenExecutionRun?.(headerExecution.runId)} />
            : (headerExecution.kind === 'session' || headerExecution.kind === 'session_ready') && props.onOpenSession !== undefined
                ? <IconButton testID={`${testIDPrefix}-selected-open-execution`} variant="plain" iconName="arrows-out"
                    accessibilityLabel={t('workflows.run.openConversation')} tooltip={t('workflows.run.openConversation')}
                    onPress={() => props.onOpenSession?.(headerExecution.sessionId)} />
                : null
        : null;
    const selectedAttentionIndex = attentionRows.findIndex((row) => row.id === props.selectedInvocationId);
    const previousHold = attentionRows[selectedAttentionIndex - 1];
    const nextHold = selectedAttentionIndex < 0 ? undefined : attentionRows[selectedAttentionIndex + 1];
    const nextHoldReading = nextHold === undefined ? null : t('workflows.run.nextHoldOccurrence', {
        step: [invocationLabel(nextHold), invocationOccurrenceLabel(nextHold)].filter(Boolean).join(' · ') || t('workflows.contentUnavailable'),
    });
    const holdPosition = <Text style={styles.provenance}>{t('workflows.run.holdsPosition', { current: selectedAttentionIndex + 1, total: attentionRows.length, more: props.attentionHasMore === true })}</Text>;
    // Hold navigation in a one-line band (a pane's header, a phone sheet or step header) is one pager,
    // ‹ 1 of 2 ›, whose › says where it goes; it never wraps over the result beneath it. A page's own
    // inline header has the room to name the next hold too, wrapping rather than cut off.
    const holdNavigation = (named: boolean) => selectedAttentionIndex < 0 || attentionRows.length < 2 ? null : <View style={[styles.actions, styles.holdNavigation, named ? null : styles.holdPager]}>
        {named ? holdPosition : null}
        {nextHoldReading === null || !named ? null : <Text style={[styles.provenance, styles.holdNavigationNext]}>{nextHoldReading}</Text>}
        <RoundButton testID={`${testIDPrefix}-previous-hold`} size="mini" display="secondary" title="‹"
            accessibilityLabel={t('workflows.run.previousHold')} disabled={previousHold === undefined}
            onPress={() => { if (previousHold !== undefined) selectInvocation(previousHold.id); }} />
        {named ? null : holdPosition}
        <RoundButton testID={`${testIDPrefix}-next-hold`} size="mini" display="secondary" title="›"
            accessibilityLabel={!named && nextHoldReading !== null ? nextHoldReading : t('workflows.run.nextHold')} disabled={nextHold === undefined}
            onPress={() => { if (nextHold !== undefined) selectInvocation(nextHold.id); }} />
    </View>;
    const selectedHeaderTrailing = holdNavigation(false);
    const selectedInlineHeaderTrailing = holdNavigation(true);
    const selectedKind = props.selectedInvocationProgress?.blockKind;
    const selectedSessionId = (selectedKind !== undefined && selectedKind !== 'step') || selectedExecution?.kind === 'detached_run' ? null
        : props.selectedSessionId !== undefined ? props.selectedSessionId
            : selectedExecution?.kind === 'session' ? selectedExecution.sessionId : null;
    const standaloneInspector = !detailsPaneAvailable && props.invocationPage === true;
    const showRunWithInspector = phone && selectedSessionId === null && props.renderReviewCard !== undefined;
    // A standalone detail can replace the Run toolbar even when its review offers no Stop.
    const inspectorActions = standaloneInspector && !showRunWithInspector
        ? <>{selectedHeaderActions}{stopControl}</> : selectedHeaderActions;
    const inspector = detailProps === null || props.selectedInvocationId === null ? null : <WorkflowSelectedDetail
        key={props.selectedInvocationId} detail={detailProps} recoveryTexts={recoveryTexts} sessionId={selectedSessionId}
        serverId={props.serverId} active={props.active !== false} phone={phone}
        inlineHeader={standaloneInspector}
        title={selectedDetailTitle} subtitle={selectedDetailSubtitle} identity={props.selectedInvocationId}
        headerActions={inspectorActions} headerTrailing={selectedHeaderTrailing} inlineHeaderTrailing={selectedInlineHeaderTrailing}
        onClose={props.onDeselectInvocation}
        renderReviewCard={props.renderReviewCard} focusReturnRef={detailFocusReturnRef}
    />;
    // The selected step is one mounted detail whether it docks beside the Run or fills a phone's page, so a
    // width change keeps a review's unsubmitted text, its selection and focus (QA-LAYOUT J18).
    const renderInspector = React.useCallback(() => inspector, [inspector]);
    const retainedInspector = useRetainedPlacement<null>(renderInspector);
    const inspectorSlot = React.useMemo(() => retainedInspector.mount(null), [retainedInspector.mount]);

    const footer = (
        <View style={styles.root}>
            {/* What started the Run, as page sections. Wide, the column owns the text edge and they stand on it. A phone
                gives them the page's own anatomy: sheets on the sheet edge, titles on the text edge with the header's
                Back (NF-32). */}
            {props.occurrenceDetails == null ? null : <View style={phone ? null : styles.pageSection}>
                <ListPresentationProvider value="page" pageInsets={phone ? 'standard' : 'contained'}>{props.occurrenceDetails}</ListPresentationProvider>
            </View>}
            {technicalOpen ? (
            <View testID={`${testIDPrefix}-technical`} style={[styles.section, styles.pageSection]}>
                <Text style={styles.sectionLabel}>{t('workflows.run.technicalDetails')}</Text>
                    <>
                        <View style={styles.detailRow}>
                            <Text style={styles.detailKey}>{t('workflows.run.technical.runId')}</Text>
                            <Text testID={`${testIDPrefix}-run-id`} style={styles.detailValue} numberOfLines={1} selectable>
                                {props.run.id}
                            </Text>
                        </View>
                        {props.rolesChangedForRun && props.materializedLeaves !== undefined
                            ? <WorkflowAcceptedRunRoles leaves={props.materializedLeaves} /> : null}
                        {props.selectedInvocationId === null ? null : (
                            <View style={styles.detailRow}>
                                <Text style={styles.detailKey}>{t('workflows.run.technical.invocationId')}</Text>
                                <Text testID={`${testIDPrefix}-invocation-id`} style={styles.detailValue} numberOfLines={1} selectable>
                                    {props.selectedInvocationId}
                                </Text>
                            </View>
                        )}
                        {props.run.machineId === null ? null : (
                            <View style={styles.detailRow}>
                                <Text style={styles.detailKey}>{t('workflows.run.technical.machine')}</Text>
                                <Text testID={`${testIDPrefix}-machine`} style={styles.detailValue} numberOfLines={1} selectable>
                                    {machineLabel}
                                </Text>
                            </View>
                        )}
                        {/* The name identifies; the exact id still distinguishes. */}
                        {props.run.machineId === null || props.machineName === undefined
                            || props.machineName === null
                            || props.machineName === props.run.machineId ? null : (
                            <View style={styles.detailRow}>
                                <Text style={styles.detailKey}>{t('workflows.run.technical.machineId')}</Text>
                                <Text testID={`${testIDPrefix}-machine-id`} style={styles.detailValue} numberOfLines={1} selectable>
                                    {props.run.machineId}
                                </Text>
                            </View>
                        )}
                        <View style={styles.detailRow}>
                            <Text style={styles.detailKey}>{t('workflows.run.technical.revision')}</Text>
                            <Text testID={`${testIDPrefix}-revision`} style={styles.detailValue} numberOfLines={1} selectable>
                                {String(props.run.revision)}
                            </Text>
                        </View>
                    </>
            </View>
            ) : null}
            {/* The page's last content (the Map, or technical details when open) scrolls clear of the dock,
                which already rides above the floating bottom chrome, or else of that chrome itself. */}
            {phoneDock ? <View style={{ height: dockHeightPx }} />
                : chromeClearance > 0 ? <View style={{ height: chromeClearance }} /> : null}
        </View>
    );

    // Observation preferences open as their own card from ⋯ (the same canonical card every Run sheet uses).
    const notifyContent = React.useMemo(() => props.notificationOperation == null ? null
        : { content: <View testID={`${testIDPrefix}-notifications`}>{props.notificationOperation}</View> },
    [props.notificationOperation, testIDPrefix]);
    useWorkflowCardModal({
        open: notifyOpen && notifyContent !== null,
        component: RunDetailsSheet,
        props: notifyContent,
        title: t('sessionWork.notify.setup'),
        testID: `${testIDPrefix}-notifications-modal`,
        onRequestClose: () => setNotifyOpen(false),
        phonePresentation: 'sheet',
    });

    // Complete history distinguishes work the Run skipped from later work a failure prevented.
    const notStartedLabel = workflowUnreachedStepLabel(props.run.state, {
        historyComplete: props.invocationsLoaded === true && props.invocationHistoryComplete === true,
        // A test's steps say it in the word their test's row says it.
        ...(purpose === undefined ? {} : { notReached: t('workflowSuites.word.notRun') }),
    });

    // The queued Run's header already says what it waits for. No invocation can
    // load or fail to open while the Machine has yet to accept its content.
    const waitingForRunContent = runQueued
        && props.run.workflowCustodyState === 'pending' && props.definition === null;
    // Nor does a Run that ended before it started, or could not be read: its header says why.
    const headerOnly = waitingForRunContent || ((props.mapUnavailable === 'absent' || props.mapUnavailable === 'unreadable')
        && (props.view === 'flow' || activityInvocations.length === 0));
    const awaitingMap = props.view === 'flow' && !props.invocationsLoaded && activityInvocations.length === 0;
    const mapReady = flowProjection !== null && props.invocationsLoaded;
    const invocationRowInset = phone ? styles.documentInsetPhone : styles.documentInset;
    // Show the accepted Run immediately, while its map waits for the first step
    // states (DESIGN-15 R12). An unread held step must never say "Not started".
    const outline = props.view === 'items' && goesOverItems && props.invocationsLoaded && props.invocationEvidenceById !== undefined ? (
        <PluginUiScrollActivityProvider tracker={itemsScrollTracker}>
            <ScrollView ref={itemsScrollRef} testID={`${testIDPrefix}-items`} style={styles.scroll}
                onScroll={itemsScrollTracker.onScroll} scrollEventThrottle={32} onLayout={itemsScrollTracker.onLayout} onContentSizeChange={itemsScrollTracker.onContentSizeChange}
                contentContainerStyle={[styles.root, outlineColumnStyle, props.contentContainerStyle]}>
                {header}
                <View style={pageSectionStyle}><WorkflowRunItems invocations={props.invocations}
                    invocationEvidenceById={props.invocationEvidenceById} canInspectExecution={props.canInspectExecution === true}
                    invocationStatusContext={invocationStatusContext} flowProjection={flowProjection} agentMarkForNode={agentMarkForNode}
                    historyComplete={props.invocationHistoryComplete === true} runEnded={isTerminalWorkflowRunState(props.run.state)}
                    notStartedLabel={notStartedLabel} phone={phone} onOpenItem={selectInvocation} testID={`${testIDPrefix}-items`} /></View>
                {props.onLoadMoreInvocations === undefined ? null : <WorkflowRunPagingAction
                    testIDPrefix={`${testIDPrefix}-items`} onLoadMore={props.onLoadMoreInvocations}
                    loading={props.loadingMoreInvocations === true} failed={props.loadMoreInvocationsFailed === true} />}
                {footer}
            </ScrollView>
        </PluginUiScrollActivityProvider>
    ) : props.view === 'steps' && props.definition !== null && props.invocationsLoaded ? (
        <ScrollView testID={`${testIDPrefix}-steps`} style={styles.scroll} onScroll={captureStepsScroll} scrollEventThrottle={32}
            contentContainerStyle={[styles.root, outlineColumnStyle, props.contentContainerStyle]}>
            {header}
            <View style={phone ? pageSectionStyle : [pageSectionStyle, styles.documentInset]}><WorkflowRunSteps runId={props.run.id} machineId={props.run.machineId} serverId={props.serverId}
                recordedStatuses={recordedStatuses}
                invocationStatusContext={invocationStatusContext}
                notStartedLabel={notStartedLabel}
                {...(replay === undefined ? {} : { reusedInvocations: replay.reused, reusedFailures: replay.reusedFailures })}
                definition={props.definition} invocations={props.invocations} structure={derivedStructure}
                flowProjection={flowProjection ?? undefined} flowRunStates={flowRunStates}
                progressById={structureProgressById}
                materializedLeaves={props.materializedLeaves}
                presentEngine={presentStepEngine}
                stepEdits={props.stepEdits}
                leftOutSteps={props.leftOutSteps}
                inputs={props.inputs}
                sessionDisplayLabelsById={props.sessionDisplayLabelsById}
                frozenChildren={props.frozenChildren}
                selectedInvocationId={props.selectedInvocationId} onSelectInvocation={selectInvocation} onSelectStep={selectStep}
                occurrenceLabel={(entry) => formatOccurrence(entry.occurrence) ?? null}
                testIDPrefix={`${testIDPrefix}-steps`} /></View>
            {props.onLoadMoreInvocations === undefined ? null : <WorkflowRunPagingAction
                testIDPrefix={`${testIDPrefix}-steps`} onLoadMore={props.onLoadMoreInvocations}
                loading={props.loadingMoreInvocations === true} failed={props.loadMoreInvocationsFailed === true} />}
            {footer}
        </ScrollView>
    ) : headerOnly || (props.view === 'flow' && props.mapUnavailable) ? (
        <ScrollView testID={testIDPrefix} style={styles.scroll} contentContainerStyle={[styles.root, outlineColumnStyle, props.contentContainerStyle]}>
            {header}
            {headerOnly ? null : <View style={pageSectionStyle}>
                <SurfaceStateCard testID={`${testIDPrefix}-flow-unavailable`} kind="unavailable" size="line"
                    title={t('workflows.contentUnavailable')} />
            </View>}
            {footer}
        </ScrollView>
    ) : props.view === 'activity' || (!mapReady && !awaitingMap) ? (
        <WorkflowInvocationList
            invocationStatusContext={invocationStatusContext}
            listRef={activityListRef}
            onScroll={captureActivityScroll}
            testIDPrefix={`${testIDPrefix}-invocations`}
            invocations={activityInvocations}
            loaded={props.invocationsLoaded}
            // A phone list has no step open beside it, so the opening selection never rests on a row.
            selectedInvocationId={phone ? null : props.selectedInvocationId}
            onSelectInvocation={selectInvocation}
            presentation={activityPresentation}
            rowInsetStyle={invocationRowInset}
            compact={phone}
            ListHeaderComponent={header}
            ListFooterComponent={footer}
            contentContainerStyle={[outlineColumnStyle, props.contentContainerStyle]}
            {...(props.onLoadMoreInvocations === undefined
                ? {}
                : { onLoadMore: props.onLoadMoreInvocations })}
            {...(props.loadingMoreInvocations === undefined
                ? {}
                : { loadingMore: props.loadingMoreInvocations })}
            {...(props.loadMoreInvocationsFailed === undefined
                ? {}
                : { loadMoreFailed: props.loadMoreInvocationsFailed })}
        />
    ) : (
        <ScrollView
            ref={flowScrollRef}
            testID={testIDPrefix}
            style={styles.scroll}
            contentContainerStyle={[styles.root, outlineColumnStyle, props.contentContainerStyle]}
            onScroll={captureFlowScroll}
            scrollEventThrottle={32}
        >
            {header}
            {mapReady ? <>
                {/* Older occurrences stay selectable without leaving the Map. */}
                {props.onLoadMoreInvocations === undefined ? null : (
                    <WorkflowRunPagingAction
                        testIDPrefix={`${testIDPrefix}-flow`}
                        onLoadMore={props.onLoadMoreInvocations}
                        loading={props.loadingMoreInvocations === true}
                        failed={props.loadMoreInvocationsFailed === true}
                    />
                )}
                {/* The map shares the header's text edge, so mark, outcome, tabs and cards line up (lab run-A). */}
                <View style={pageSectionStyle}><WorkflowFlowView
                    invocationStatusContext={invocationStatusContext}
                    testIDPrefix={`${testIDPrefix}-flow`}
                    projection={flowProjection}
                    selectedNodeId={props.selectedInvocationId === null
                        ? null
                        : derivedStructure.get(props.selectedInvocationId)?.nodeId ?? null}
                    selectedInvocationId={props.selectedInvocationId}
                    onSelectOccurrence={selectInvocation}
                    onSelectStep={selectStep}
                    agentMarkForNode={agentMarkForNode}
                    {...(notStartedLabel === undefined ? {} : { notStartedLabel })}
                    {...(flowRunStates === undefined ? {} : { runStates: flowRunStates })}
                    {...(replay === undefined ? {} : { reusedInvocations: replay.reused, reusedFailures: replay.reusedFailures })}
                    runSucceeded={props.run.state === 'succeeded' && props.invocationHistoryComplete === true}
                    leftOutSteps={props.leftOutSteps}
                /></View>
            </> : <WorkflowInvocationLoading testID={`${testIDPrefix}-invocations-loading`} rowInsetStyle={invocationRowInset} />}
            {footer}
        </ScrollView>
    );

    const hideWorkflowLabel = t('panes.mainColumn.hideWorkflow');
    const showWorkflowLabel = t('panes.mainColumn.showWorkflow');
    const runName = props.title ?? t('workflows.contentUnavailable');
    const runMarkColor = theme.colors.text.secondary;
    const runPaneState = viewerCanAct && (props.run.attentionRequired === true || attentionRows.length > 0) ? 'attention'
        : resuming || props.run.state === 'running' ? 'working' : undefined;
    // Publish only changes to the displayed pane facts, not local-control or inventory churn.
    const runMainColumn = React.useMemo<PaneMainColumnDescriptor>(() => ({
        hideLabel: hideWorkflowLabel,
        showLabel: showWorkflowLabel,
        identity: {
            mark: <Icon name="tree-structure" size={ICON_SIZE.sm} color={runMarkColor} />,
            name: runName,
            state: runPaneState,
        },
    }), [hideWorkflowLabel, showWorkflowLabel, runMarkColor, runName, runPaneState]);

    // One question stands on the page once: in the lead while that is in view, else in the bar.
    const dockShown = phoneDock && (props.leadAsks === undefined || leadPassed);
    const dockProgress = phoneDock && !opensPermissionSession && dockStep?.lifecycle === 'waiting_for_review'
        ? structureProgressById?.get(dockStep.id) : undefined;
    const dockWait = dockStep && dockProgress?.wait ? projectWorkflowWaitV1({ index: dockStep, progress: dockProgress }) : null;
    const main = <View style={styles.outline}>{outline}
        {dockShown ? <WorkflowRunNeedsYouDock testIDPrefix={`${testIDPrefix}-needs-you-dock`}
            count={activeAttentionIndexRows.length + (visiblePermissionHold === null ? 0 : 1)}
            steps={[...(visiblePermissionHold === null ? [] : [visiblePermissionHold.label]),
                ...activeAttentionIndexRows.map(({ invocation }) => invocationLabel(invocation)).filter((label): label is string => label !== null)]}
            wait={dockWait}
            question={dockAsks ?? (dockProgress?.blockKind === 'wait' ? props.leadAsks?.title : undefined)}
            until={dockWait === null ? undefined : activeAttentionIndexRows[0]?.until}
            actionLabel={opensPermissionSession ? t('runs.openSession') : dockAsks !== undefined ? t('inbox.work.detail.openApproval') : undefined}
            onReview={(event) => {
                if (visiblePermissionHold !== null && props.onOpenSession) props.onOpenSession(visiblePermissionHold.sessionId);
                else if (dockRequest && props.onOpenPublicationRequest) props.onOpenPublicationRequest(dockRequest);
                else if (dockStep) selectInvocation(dockStep.id, event);
            }} onHeight={setDockHeightPx} primary={primaryAction === null} /> : null}
    </View>;
    // The detail renders beside whichever presentation shows it, at the one position every presentation shares.
    const withRetainedInspector = (content: React.ReactNode, presented: boolean) => <>
        <React.Fragment key="content">{content}</React.Fragment>
        {presented ? retainedInspector.body : null}
    </>;
    if (standaloneInspector && inspector !== null) {
        return withRetainedInspector(showRunWithInspector ? <>{main}{inspectorSlot}</> : inspectorSlot, true);
    }
    // The page the person is on stays under the tray.
    if (props.reviewInPlace === true && showRunWithInspector && inspector !== null) return withRetainedInspector(<>{main}{inspectorSlot}</>, true);
    if (!detailsPaneAvailable) return withRetainedInspector(main, false);
    return withRetainedInspector(<DetailsPaneHost main={main}
        mainColumn={runMainColumn}
        // A step is read and discussed at a Session's width; the Run keeps the rest of the page.
        detailsPreferredWidthPx={DEFAULT_SESSION_WIDTH_PX}
        onMainColumnControlsChange={navigation.onMainColumnControlsChange}
        details={inspector === null ? null : { content: inspectorSlot, header: { title: selectedDetailTitle, subtitle: selectedDetailSubtitle,
            actions: selectedHeaderActions, lineTrailing: selectedHeaderTrailing }, accessibilityLabel: selectedDetailTitle }}
        onCloseDetails={() => props.onDeselectInvocation?.()} />, inspector !== null);
}
