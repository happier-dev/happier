import { lowerTriggerSentenceStart } from '../triggers/lowerTriggerSentenceStart';
import { WorkflowCanvasTriggerChips, WorkflowCanvasTriggerInspectorHost } from '../triggers/WorkflowTriggerSentenceLines';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { useWorkflowNavigation, selectWorkflowNavigationItem } from '../navigation/workflowNavigation';
import { useWorkflowBandFold } from './useWorkflowBandFold';
import { openWorkflowNavigationCustomizer, useWorkflowPageNavigationShown, WorkflowPageNavigation, WorkflowCompanionNavigation } from '../navigation/WorkflowNavigationViews';
import { WorkflowLiveEventsPane, type WorkflowCompanionAddTrigger, type WorkflowCompanionUndoTrigger } from '../events/WorkflowLiveEventsPane';
import { useMountedScopeActionCommand } from '@/components/approvals/useMountedScopeActionCommand';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useDeviceType, usePresentationWindowDimensions } from '@/utils/platform/responsive';
import * as React from 'react';
import { View, type LayoutChangeEvent, type TextInput } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, HAPPIER_PAGE_METRICS, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';

import { AppPaneScopeHost, type AppPaneDestinationDetails } from '@/components/appShell/panes/AppPaneScopeHost';
import { DEFAULT_MAIN_MIN_PX, DEFAULT_SESSION_WIDTH_PX } from '@/components/ui/panels/paneBreakpoints';
import { Popover } from '@/components/ui/popover/Popover';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';

const selectWorkflowEditorRightPaneOpen = (scope: PaneScopeState | null) => scope?.right.isOpen === true;
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { PaneMainHideButton } from '@/components/appShell/panes/mainColumn/PaneMainColumnControls';
import type { PaneHeaderLineSegment } from '@/components/appShell/panes/paneHeaderSlot';
import { HEADER_BAND_HORIZONTAL_PADDING_PX, HEADER_BAND_IDENTITY_MARK_PX, HEADER_BAND_SUBTITLE_TEXT, HEADER_BAND_TITLE_TEXT } from '@/components/ui/layout/headerBand';
import { InlineTextField } from '@/components/ui/text/InlineTextField';
import { inferProjectTitleFromPath } from '@/utils/path/browseSegments';
import type { PaneBuiltinAdapter } from '@/components/appShell/panes/types';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { isClipboardWriteCopied, writeResolvedClipboardTextFromUi } from '@/utils/ui/clipboard';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { KeyboardAwareScrollView } from '@/components/ui/keyboardAvoidance/KeyboardAwareScrollView';
import { glassSurfaceBackgroundColor } from '@/components/ui/glass/glassSurfacePaint';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { useOptionalAppPaneScopeLayout } from '@/components/appShell/panes/hooks/useAppPaneScopeLayout';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { RouteRemovalStepConsumer } from '@/utils/navigation/RouteRemovalStepConsumer';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import type { SessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import {
    type AuthoringComposerSeed,
} from '@/components/sessions/authoring/authoringComposerCustody';
import { Typography } from '@/constants/Typography';
import { useKeyboardShortcutHandlers } from '@/keyboard';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { t, tLoose } from '@/text';

import {
    buildWorkflowDefinitionCandidate,
    firstBlockingWorkflowIssue,
    readWorkflowBlockShape,
    resolveWorkflowExportBlockedReason,
    resolveEffectiveWorkflowStepExecution,
    resolveWorkflowIssueBlockId,
    resolveWorkflowRunBlockedReason,
    resolveWorkflowSaveBlockedReason,
    validateWorkflowEditorDraft,
    type WorkflowCommandBlockedReason,
    type WorkflowDraftValidation,
    type WorkflowExistingSessionOption,
    workflowIssuesForBlock,
} from '@/sync/domains/workflows/workflowAuthoring';
import { readSuiteRepairAgentPlace } from '@/sync/domains/workflows/workflowSuiteRepairAgent';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1, type WorkflowValidationIssue } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowDebugOccurrence } from '@/sync/domains/workflows/workflowDebugRunSeed';
import type { WorkflowDebugRerun } from '../editor/stepIo/WorkflowDebugRunBar';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { createWorkflowRunsRoute } from '../workflowsRoutes';
import { WorkflowStepAnswer } from '../run/WorkflowStepAnswer';
import { WorkflowTestRunBar } from '../editor/stepIo/WorkflowTestRunBar';
import { workflowUnreachedStepLabel } from '../presentation/workflowUnreachedStepLabel';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { WorkflowHowAndWhereCard } from '../editor/WorkflowHowAndWhereCard';
import { WorkflowSettingsPanel } from '../editor/WorkflowSettingsPanel';
import { WorkflowStepPaneHost, WorkflowStepPaneSpacer } from '../editor/stepIo/WorkflowStepPaneHost';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { WorkflowSuitePage } from '../suite/WorkflowSuitePage';
import { WorkflowSuitePlace } from '../suite/WorkflowSuitePlace';
import { countSuiteTests } from '../suite/suiteTestPresentation';
import { WorkflowSentenceView } from '../sentence/WorkflowSentenceView';
import { WorkflowWhenItRunsCard } from '../editor/WorkflowWhenItRunsCard';
import { NO_DISCLOSURE, resolveWorkflowInspectorGroupExpanded } from '../editor/workflowInspectorGroup';
import { formatWorkflowSummaryLine } from '../presentation/workflowSummaryLine';
import {
    isWorkflowProjectTarget,
    type WorkflowAuthoringTarget,
} from '@/sync/domains/workflows/workflowProjectTarget';
import type { Machine } from '@/sync/domains/state/storageTypes';

import {
    findWorkflowBlock,
    getWorkflowDraftBlockIndex,
    walkWorkflowBlocks,
    type WorkflowBlockRemoval,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { insertWorkflowStarterExample, type WorkflowEditorDraft, type WorkflowStarterExampleInsertion } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowStarterExampleSelection } from '@happier-dev/protocol/workflows/builtins/examples';
import { useWorkflowEditorHistoryAvailability, useWorkflowEditorHistoryLabels, type WorkflowEditorHistoryControls } from '../editor/useWorkflowEditorHistory';
import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import {
    resolveSessionAuthoringRuntimeDescriptorAvailability,
} from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';

import type { WorkflowBlockEditActionContext } from '../editor/workflowBlockEditActions';
import { EMPTY_WORKFLOW_ANNOUNCEMENT_STATE, type WorkflowStructuralEdit } from '../accessibility/workflowAnnouncementSelection';
import { announceWorkflowCommandRefused, useWorkflowAnnouncements } from '../accessibility/useWorkflowAnnouncements';
import { WorkflowBlockListEditor, type WorkflowDocumentPresentation } from '../editor/WorkflowBlockListEditor';
import { useWorkflowEditorComposerCustody } from '../editor/useWorkflowEditorComposerCustody';
import { useWorkflowPromptFocus } from '../editor/useWorkflowPromptFocus';
import type { ResolveSessionActionFieldOptions } from '@/components/sessions/actions/sessionActionFieldOptions';
import { WorkflowInspector } from '../editor/WorkflowInspector';
import { WorkflowResultFoot } from '../editor/WorkflowResultFoot';
import { completeWorkflowActionInputs } from '../editor/completeWorkflowActionInputs';
import { useWorkflowActionCatalog } from '../presentation/useWorkflowActionCatalog';
import { findWorkflowActionSpec } from '../presentation/workflowActionCatalog';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/actions';
import { useWorkflowSessionBinding } from '../editor/useWorkflowSessionBinding';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import type { WorkflowProjectTargetControlHandle } from '../editor/WorkflowProjectTargetControl';
import { useWorkflowWorkSettings } from '../editor/useWorkflowWorkSettings';
import { useWorkflowPlace, WorkflowStepPlaceContext, type WorkflowStepPlace } from '../editor/WorkflowProjectTargetControl';
import { workflowEditorBlockIdForRunOccurrence } from '../editor/stepIo/workflowStepOccurrence';
import { workflowBlockHasStepTab, workflowStepIoEditorTab } from '../editor/stepIo/WorkflowStepIoBlockTab';
import { WorkflowRecordFromHere } from '../editor/recordFromHere/WorkflowRecordFromHere';
import { WorkflowStepIoOverlay, type WorkflowStepIoTab, type WorkflowTestStepRequest, type WorkflowTestStepSource } from '../editor/stepIo/WorkflowStepIoOverlay';
import { useWorkflowRunWindow } from '../library/workflowLibraryReads';
import type { WorkflowRunListRow } from '@/sync/store/domains/workflowRuns';
import { isRepositoryWorkflowRun, readRepositoryWorkflowCheckout, repositoryWorkflowRunWindowId } from '../run/repositoryWorkflowRuns';
import { useWorkflowLibrarySummaries } from '../library/useWorkflowLibrarySummaries';
import {
    WorkflowSaveStatus,
    WorkflowStatusReadout,
    type WorkflowSaveConflict,
    type WorkflowSaveStatusState,
} from '../editor/WorkflowSaveStatus';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { WorkflowEditorCanvas } from '../flow/WorkflowEditorCanvas';
import { useObservedReviewTestTrial } from '@/components/reviews/keepTest/useReviewTestTrials';
import type { ReviewTestEditorTrial } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { useWorkflowEditorRun } from '../editor/useWorkflowEditorRun';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { useWorkflowTestRunPresentation } from '../editor/useWorkflowTestRunPresentation';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { projectWorkflowFlow, retainWorkflowFlowProjection, type WorkflowFlowEditTarget, type WorkflowFlowProjection } from '../flow/workflowFlowProjection';
import { useWorkflowFlowChildren } from '../flow/useWorkflowFlowChildren';
import { describeWorkflowCommandBlockedReason } from '../presentation/workflowBlockedReasonText';
import { workflowBlockCardName, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowRunAsTarget, WorkflowRunAsTargetKind } from '../run/workflowRunAsTargets';
import { WorkflowStartingComputerNotice } from '../run/WorkflowStartingComputerNotice';
import { useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { Stack } from '@/components/appShell/workspace/destinationRoute';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import type { ZoomableViewportPlace } from '@/components/ui/media/zoom/useZoomableViewport';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { collectWorkflowFieldIssueTexts, formatWorkflowIssueText, isWorkflowDefaultAgentIssue, readWorkflowIssueSettingsPart } from '../editor/workflowIssueText';
import { WorkflowSettingsOpenerContext, type WorkflowSettingsPart, type WorkflowSettingsReveal } from '../editor/workflowSettingsReveal';
import { PaneMainTopAnchor } from '@/components/ui/panels/paneMainComposerAnchor';
import { WORKFLOW_DOCUMENT_INSET_PX, WORKFLOW_PAGE_TITLE_EDGE_PX, WorkflowDocumentGridContext } from '../editor/workflowEditorStyles';

/**
 * The workflow editor page (04 §4, lab `editor-E1`, round 1115 r16).
 *
 * Identity first: the glyph mark, the name edited in place with the line the
 * workflow generates under it, one primary **Run now**, and under it the save
 * status that is its own receipt. The document opens with two cards — **When it
 * runs** (triggers) and **How and where it runs** (Where, the workflow's Agent,
 * what each step runs in, what a run asks for) — then the steps in execution order.
 *
 * A step opens as the Step I/O overlay over the dimmed editor (Plan D `UD4`): Input, Step | Settings and
 * Output side by side, one level of tabs on a phone. There is no docked settings sidebar; workflow-level settings
 * open as a transient side drawer, closed with Esc, and a sheet on phone. **Flow** is the editor scope's right
 * pane (`rightPaneBuiltinAdapter`) and Edit with an agent its details companion;
 * where each docks or overlays is `resolvePaneLayout`'s decision. On a phone
 * Flow is the **Steps | Flow** switch.
 *
 * It owns no route, no persistence and no admission: the host supplies the
 * draft and the explicit Run now / Save effects.
 */

/**
 * The editor's own pane scope: Flow's open state and width persist across
 * workflows like a preference, and the App scope's plugin tabs are not shared.
 */
export const WORKFLOW_EDITOR_PANE_SCOPE_ID = 'workflow-editor';
const WORKFLOW_FLOW_PANE_DESTINATION_ID = 'workflow-flow';

/** Starting from an example replaces nothing only while there is nothing to replace. */
function documentIsUntouched(draft: WorkflowEditorDraft): boolean {
    const [only, ...rest] = draft.blocks;
    if (only === undefined) return true;
    return rest.length === 0 && only.kind === 'step' && (only.name?.trim() ?? '') === '' && only.document.text.trim().length === 0;
}

const styles = StyleSheet.create((theme) => ({
    /**
     * The editor is a page: it sits on the paper (`surface.base`, the content material) like every
     * `ItemList` page, never on the navigation's grey canvas (lab `editor-E1`: a white page).
     */
    root: {
        flex: 1,
        backgroundColor: glassSurfaceBackgroundColor(theme.colors.surface.base, 'content', true),
    },
    pageScroll: {
        flexGrow: 1,
    },
    canvasPageShell: {
        flex: 1,
        minHeight: 0,
    },
    /** The page at every width; wide, the tool band stays put over whichever view fills the rest (lab `wc-eh`). */
    bandShell: {
        flex: 1,
        minHeight: 0,
    },
    bandLeading: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    /** The band's name edited in place: the band title's own type, the caret its only cue. */
    bandTitleInput: {
        ...HEADER_BAND_TITLE_TEXT,
        color: theme.colors.text.primary,
        padding: 0,
        minWidth: 0,
        flexShrink: 1,
    },
    /** The save line closes the facts line, one " · " after the last fact. */
    bandStatus: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
    },
    // The views' room in the band, and the views at the width they need (`useWorkflowBandFold`).
    bandViewsRoom: { flexDirection: 'row', justifyContent: 'flex-end', flexGrow: 1, flexShrink: 1, minWidth: 1 },
    bandViews: { flexShrink: 0 },
    bandSeparator: {
        ...HEADER_BAND_SUBTITLE_TEXT,
        color: theme.colors.text.secondary,
    },
    // On the band's text edge, under it, at the facts line's size.
    bandReasonText: { ...HEADER_BAND_SUBTITLE_TEXT, color: theme.colors.text.secondary, flexShrink: 1 },
    bandReason: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        paddingHorizontal: HEADER_BAND_HORIZONTAL_PADDING_PX,
        paddingBottom: theme.space.s8,
    },
    bandOutcome: {
        paddingRight: HEADER_BAND_HORIZONTAL_PADDING_PX,
        paddingBottom: theme.space.s8,
    },
    bandActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    /** Parts the view switch from the commands, as the lab's band does. */
    bandDivider: {
        width: 1,
        alignSelf: 'stretch',
        marginVertical: theme.space.s4,
        backgroundColor: theme.colors.border.default,
    },
    identityChromeOnly: {
        display: 'none',
    },
    canvasViewport: {
        flex: 1,
        minHeight: 0,
    },
    runBar: {
        position: 'absolute',
        top: theme.space.s12,
        left: theme.space.s16,
        right: theme.space.s16,
        gap: theme.space.s8,
    },
    // As wide as its words, over the middle of the drawing (lab `.wc-runbar`).
    testRunBar: {
        alignSelf: 'center',
        maxWidth: '100%',
    },
    runBarOnPage: {
        paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
        paddingBottom: theme.space.s12,
    },
    pageContent: {
        alignSelf: 'center',
        width: '100%',
        paddingBottom: theme.space.s20,
    },
    /** A Board's columns go down to the page's end. */
    wholePage: {
        flexGrow: 1,
    },
    bodyColumn: {
        alignSelf: 'center',
        width: '100%',
    },
    headerActionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    /** The save line leading the wide actions stands apart from them, as the lab's title row does (lab 1116b). */
    keyHint: {
        ...({ ...Typography.variant('micro', 'regular'), ...Typography.mono(), ...Typography.tabular() }),
        color: theme.colors.button.primary.tint,
        opacity: 0.7,
    },
    chipsHistory: {
        flexDirection: 'row',
        alignItems: 'center',
        marginLeft: 'auto',
    },
    /** The phone's Run bar of a suite: the wide primary, and which tests it runs beside it. */
    suiteRunBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    suiteRunButton: {
        flex: 1,
    },
    /** The view switch belongs to neither the header above it nor the steps below it. */
    pageTabs: {
        paddingTop: HAPPIER_PAGE_METRICS.pageTabsGapPx,
        paddingBottom: HAPPIER_PAGE_METRICS.pageTabsGapPx,
        paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
    },
    /** Steps | Flow with Undo and Redo at the row's end. */
    pageTabsRow: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    /** A phone's bar of words stands closer under the title block (lab agents-at-work `7-f-day-390`). */
    pageTabsWords: { paddingTop: theme.space.s16 },
    /** One save line above them keeps room for two; a second line fills it. */
    pageTabsUnderSaveLine: { paddingTop: 0, marginTop: -theme.space.s8 },
    pageTabsNavigation: {
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
    },
    pageTabsStatus: {
        flexShrink: 1,
        minWidth: 0,
        paddingLeft: theme.space.s12,
    },
    /** The page's first cards above the steps, one block gap apart. */
    firstCards: {
        gap: theme.space.s16,
    },
    /**
     * The steps share the header's column (lab round 1105 P1), so a card ends where the header's actions
     * do. The column itself is capped by the layout width, so a card never stretches across a wide window.
     */
    document: {
        width: '100%',
        paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx,
        paddingTop: theme.space.s16,
        gap: theme.space.s16,
    },
    /** Wide: the root list's name column on the title's edge, so its ordinals hang under the mark's gutter. */
    documentUnderTitle: {
        paddingLeft: WORKFLOW_DOCUMENT_INSET_PX,
    },
    /**
     * Wide: the Flow map's cards (WF-ACCEPT-1118B item 8) and the Sentence view's clauses, step heading and card
     * (lab 1116c, WF-ACCEPT-1119 item 3) start on the title's edge, where the Steps view's cards do.
     */
    onTitleEdge: {
        paddingLeft: WORKFLOW_PAGE_TITLE_EDGE_PX,
    },
    undoRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        flexWrap: 'wrap',
    },
    reason: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    canvasReason: {
        position: 'absolute',
        top: theme.space.s12,
        left: theme.space.s16,
        right: theme.space.s16,
        zIndex: 1,
    },
    // A phone's map starts at its top edge: there the reason stands above it.
    childReason: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s12,
        paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8 },
    canvasReasonAbove: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8 },
    action: {
        paddingHorizontal: theme.space.s4,
        borderRadius: theme.borderRadius.sm,
        borderWidth: 1,
        borderColor: 'transparent',
    },
    actionLabel: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    paneBody: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
    flowBody: {
        padding: theme.space.s12,
    },
    /** The seeded composer at the foot of the Agent tab, where the Session's own composer will sit. */
}));

/**
 * The page commands, reachable by a host for an intent it carries into the
 * page (a saved row's Run now, the unsaved-changes guard's Save). Each goes
 * through exactly the same eligibility as the visible action and the keyboard
 * shortcut, so a host can never bypass the reason the page shows.
 */
export type WorkflowEditorCommands = Readonly<{
    runNow: () => void;
    save: () => void;
    /** Reveals Runs automatically in Workflow settings (a saved row's "add a trigger" intent, 04 §5.4). */
    schedule: () => void;
    exportJson: () => void;
    /** Focuses a step's prompt through the page's one focus owner, once that prompt is mounted. */
    focusPrompt: (blockId: string) => void;
    revealIssue: (reason: string, settingsPart?: WorkflowSettingsPart) => void;
}>;

/**
 * The document column's floor (07 §3 width contract): the composer's minimum.
 * The composer has no intrinsic width of its own (its chips wrap, its field
 * flexes); its established floor is the Session main column it is built for,
 * `DEFAULT_MAIN_MIN_PX`. Passing it keeps that floor when Flow and Settings are
 * both docked, where the pane host would otherwise allow its narrower
 * three-pane default. Placement stays the resolver's.
 */
const WORKFLOW_EDITOR_MAIN_MIN_WIDTH_PX = DEFAULT_MAIN_MIN_PX;

const NO_WORKFLOW_IDS: readonly string[] = Object.freeze([]);
const selectRunsTests = (draft: WorkflowEditorDraft | null) => draft?.purpose === 'suite';

export type WorkflowEditorView = 'steps' | 'flow' | 'sentence' | 'work';

/** Desktop opens on the full Canvas; phone stays on List (Plan D UD3 / Design Lab 3). */
export function resolveDefaultWorkflowEditorView(phone: boolean): WorkflowEditorView {
    return phone ? 'steps' : 'flow';
}

type WorkflowEditorCompanion = 'events' | 'settings';

/** The page's first cards' disclosure ids, in the editor view state's disclosure map. */
const WORKFLOW_WHEN_CARD_ID = 'card:when';
const WORKFLOW_HOW_WHERE_CARD_ID = 'card:howWhere';
type WorkflowFirstCardId = typeof WORKFLOW_WHEN_CARD_ID | typeof WORKFLOW_HOW_WHERE_CARD_ID;

export type WorkflowEditorBodyProps = Readonly<{
    saveStepIssues?: Readonly<{ draft: WorkflowEditorDraft; issues: readonly WorkflowValidationIssue[] }>;
    triggerEvents?: NonNullable<Parameters<typeof validateWorkflowEditorDraft>[1]>['triggerEvents'];
    replacedTriggerEvents?: NonNullable<Parameters<typeof validateWorkflowEditorDraft>[1]>['replacedTriggerEvents'];
    /** How the workflow starts, so each step can say which approval profile it really gets. */
    approvals?: WorkflowStepPlace['approvals'];
    accountLifetime?: import('@/sync/domains/scope/serverAccountScope').ServerAccountScopeLifetime | null;
    /**
     * The draft, read by slice: each part of the page subscribes to what it shows, so a keystroke
     * re-renders that field and its real dependants only. Edits go out through `onChange`.
     */
    draftStore: WorkflowEditorDraftStore;
    highlightedBlockIds?: readonly string[];
    /** The header's quiet **Edit with an agent** (07 §3); absent where the editor cannot offer it. */
    onEditWithAgent?: () => void;
    /** This workflow's agent chat is open beside it, so its button reads as on. */
    agentChatOpen?: boolean;
    onChange: (next: WorkflowEditorDraft, label?: string, committed?: boolean, edit?: WorkflowStructuralEdit) => void;
    onBlockRemoved?: (removal: WorkflowBlockRemoval) => void;
    /** The Host commits the inserted definition, source trigger and placement in one history edit. */
    onUseExample?: (insertion: WorkflowStarterExampleInsertion) => void;
    history?: WorkflowEditorHistoryControls;
    onCommitChange?: () => void;
    /** The one exact Machine this workflow runs on; `null` stays visibly unresolved. */
    machineName: string | null;
    /**
     * Host placement is deliberately separate from the portable definition.
     * Supplying the Machines and a change handler makes it editable through
     * the canonical Where owner; otherwise it is shown read-only.
     */
    projectTarget?: WorkflowAuthoringTarget | null;
    projectMachines?: readonly Machine[];
    onChangeProjectTarget?: (target: WorkflowAuthoringTarget) => void;
    selectedBlockId: string | null;
    onSelectBlock: (blockId: string | null) => void;
    onCustomizeBlock: (blockId: string) => void;
    /** The person's open/closed settings groups (`WorkflowEditorViewState.inspectorGroupDisclosure`). */
    inspectorGroupDisclosure?: ReadonlyMap<string, boolean>;
    onChangeInspectorGroup?: (groupId: string, expanded: boolean) => void;
    /** The phone's Steps | Flow switch. Wide layouts show Flow as a pane instead. */
    view: WorkflowEditorView;
    /** What came in: only for a Workflow that takes issues as they arrive. */
    assignmentWork?: React.ReactElement;
    /** What one card of that work shows beside it. */
    workBeside?: Pick<AppPaneDestinationDetails, 'pane' | 'onClose'>;
    /** Whether it starts by itself now, and the change of that. Only for a saved Workflow with a trigger. */
    ownSwitch?: Readonly<{ off: boolean; pending: boolean; change: () => void }>;
    onChangeView: (view: WorkflowEditorView) => void;
    /** "Each step runs in": the run default and each class's availability. Supply both or neither. */
    executionTarget?: WorkflowRunAsTargetKind;
    runAsTargets?: readonly WorkflowRunAsTarget[];
    onChangeExecutionTarget?: (kind: WorkflowRunAsTargetKind) => void;
    /** Explicit, separate effects. Omit one to hide it in a host that cannot offer it. */
    /** `choosingTests`: the person asked to choose which tests of this suite run. */
    onRunNow?: (choosingTests?: boolean) => void;
    /** Runs the saved revision for real without replacing or saving this draft. */
    onTestRun?: () => void;
    testRunPending?: boolean;
    /** This editor's latest test run, whose step outputs the Step I/O overlay shows when no Run is debugged. */
    testRunId?: string | null;
    reviewTestTrial?: ReviewTestEditorTrial;
    onReviewTestProven?: (definition: WorkflowDefinitionV1) => void;
    testRunDefinition?: WorkflowDefinitionV1 | null;
    testStepSource?: WorkflowTestStepSource | undefined;
    /** The Step I/O overlay's Test step: the host's one test-run start, with this device's pins as mock outputs. */
    onTestStep?: (request: WorkflowTestStepRequest) => void;
    testStepPending?: boolean;
    /** A catalog's Session-scoped Run action uses the canonical Session chooser. */
    runNowAction?: React.ReactNode;
    runNowAnchorRef?: React.RefObject<View | null>;
    /** The header's save line (leading the actions on wide pages): what Run review opens below, so it never covers it. */
    runNowPlacementRef?: React.RefObject<View | null>;
    testRunAnchorRef?: React.RefObject<View | null>;
    onSave?: () => void;
    /** The host's guarded exit, shared with its menu and surrounding navigation. */
    onBack?: () => void;
    /** Read-only catalog documents duplicate through the host's definition seed owner. */
    onDuplicate?: () => void;
    headerMeta?: React.ComponentProps<typeof PageHeader>['meta'];
    onImportJson?: () => void;
    onExportJson?: () => void;
    /**
     * Authored description beside the Workflow name. The host owns the
     * value. Without a change handler, the description is read-only.
     */
    description?: string;
    onChangeDescription?: (next: string) => void;
    /** A draft opened from a Run (Save as workflow) returns to it (07 S20). */
    onBackToRun?: () => void;
    /** Review context and portability disclosures inside this page's one scroll. */
    reviewNotice?: React.ReactNode;
    createOwnerField?: React.ReactNode;
    /**
     * The Run this editor is debugging ("Debug in editor", Plan D `UD4`): the one Run whose status the canvas
     * shows and whose outputs the step overlay reads, and the occurrence a re-run starts from. Absent, those
     * readers use the workflow's most recent Run.
     */
    debugRun?: (Readonly<{ runId: string }> & WorkflowDebugOccurrence) | null;
    onSelectDebugOccurrence?: (occurrence: WorkflowDebugOccurrence) => void;
    /** Starts the debugged Run again from its step; absent where this Run can't be started again here. */
    debugRerun?: WorkflowDebugRerun | null;
    /** Rare operations for the header `⋯`, in order (Delete workflow last). */
    menuActions?: readonly PageHeaderMenuAction[];
    /** True while the matching command is in flight, so it cannot be submitted twice. */
    runPending?: boolean;
    savePending?: boolean;
    /** Where the explicit Save stands (the host's save owner decides it). */
    saveStatus?: WorkflowSaveStatusState;
    saveConflict?: WorkflowSaveConflict | null;
    onSaveAsCopy?: () => void;
    /**
     * Automation metadata owns the wrapper's visible name. The copied workflow
     * definition still uses this body, but suppresses its otherwise duplicate
     * identity rather than introducing a second recipe editor.
     */
    showNameField?: boolean;
    focusNameOnMount?: boolean;
    /** Host-owned catalogs and target facts consumed by the shared Session controls. */
    authoringFacts?: SessionAuthoringControlFacts;
    /**
     * Existing Sessions a step may continue, as the host's canonical Session
     * candidacy and machine-target owners project them.
     */
    existingSessions?: readonly WorkflowExistingSessionOption[];
    sessionOptionsStatus?: React.ComponentProps<typeof WorkflowInspector>['sessionOptionsStatus'];
    onRetrySessionOptions?: () => void;
    /** Every continuable Session on any Machine (the authoring host's): enables the web Session drop onto a step. */
    sessionDropCandidates?: readonly WorkflowExistingSessionOption[];
    sessionBindingScope?: EntityDragScopeV1 | null;
    onSessionOptionsDemandChange?: (demanded: boolean) => void;
    mountedDraftActions?: import('@/sync/ops/actions/workflowAuthoringAction').WorkflowMountedDraftActions;
    /**
     * Where every step prompt addresses reference/file search and portable
     * attachment pickers.
     */
    composerScope: AuthoringComposerScope;
    /**
     * Exact live documents handed over with the draft — the New Session chip's
     * composer — adopted once by their steps' composer custody.
     */
    composerSeeds?: readonly AuthoringComposerSeed[];
    /** The page's canonical validation, including the facts only its live composers hold. */
    onValidationChange?: (validation: WorkflowDraftValidation, readCurrent: () => WorkflowDraftValidation) => void;
    /** Lets a host invoke a page command under the page's own eligibility. */
    commandsRef?: React.Ref<WorkflowEditorCommands | null>;
    /**
     * The workflow's triggers (04 §5.4): the one summary the header chip shows, and the Runs
     * automatically section Workflow settings opens with. The chip reveals that section.
     */
    triggersSummary?: string;
    /** The saved triggers are switched off as a whole. */
    triggersOff?: boolean;
    /** What a wait-mode "before an Action" trigger makes the Result decide (05 S4); absent when none is set. */
    resultDecides?: string | null;
    triggersSection?: React.ReactNode;
    /** How the trigger set's Runs queue (More settings' Priority and Concurrency limit); absent without triggers. */
    triggerDispatch?: React.ComponentProps<typeof WorkflowHowAndWhereCard>['triggerDispatch'];
    /** The same triggers as the Sentence view's When clause (round 1116c). */
    triggersSentence?: React.ReactNode;
    /** Live events' "Add to this workflow" (D11): adds that event's start to the triggers above; absent when they are not this person's to change. */
    onAddTriggerWhen?: WorkflowCompanionAddTrigger;
    /** Whether the row an add created is still one of the triggers (Undo takes it away), from the trigger editor. */
    hasTriggerRow?: (clientId: string) => boolean;
    canUndoAddedTrigger?: (clientId: string) => boolean;
    onUndoAddedTrigger?: WorkflowCompanionUndoTrigger;
    /** The document's reading presentation (04 §4.11), for a read-only workflow. */
    documentPresentation?: WorkflowDocumentPresentation;
    /** Options for Action-step fields with an `optionsSourceId`, for the workflow's Where Machine. */
    resolveActionFieldOptions?: ResolveSessionActionFieldOptions;
    /** This workflow's saved reference, which a Run a workflow step cannot call. */
    currentWorkflowRef?: string | null;
    /** The file these steps are saved in; `null` for a new one, which its first Save names. */
    repositoryWorkflowRef?: string | null;
    /** The page's schedule notice already says why a called file can't start. */
    calledFileProblemSaid?: boolean;
    repositoryBranch?: string | null;
    pinWorkflowId?: string;
    testIDPrefix?: string;
}>;

/**
 * Page facts travel with the words on either side of each "·", so the separator
 * never sits alone on a line (DESIGN-9 M4).
 */
function joinWorkflowMeta(parts: readonly (string | undefined)[]): string {
    return parts.filter((part): part is string => part !== undefined && part.length > 0).join('\u00A0·\u00A0');
}

/**
 * Steps | Flow with Undo and Redo at the row's end. With neither (a phone whose pages live in the bottom
 * bar, before the first edit) the row is not drawn, so it leaves no empty band under the header (QA-WAVE-1115).
 */
function WorkflowEditorPageTabs(props: Readonly<{
    navigation: React.ComponentProps<typeof WorkflowPageNavigation>['navigation'];
    phone: boolean;
    onSelect: (id: string) => void;
    history: WorkflowEditorHistoryControls | undefined;
    /** The save line, where the page draws no header above these views. */
    status?: React.ReactNode;
    /** On a phone the views are one bar of words close under the name. */
    words?: boolean;
    /** The header above ends on one save line. */
    underSaveLine?: boolean;
    testIDPrefix: string;
}>): React.ReactElement | null {
    const navigationShown = useWorkflowPageNavigationShown(props.navigation, props.phone);
    const labels = useWorkflowEditorHistoryLabels(props.history);
    // A phone's Undo and Redo ride its navigation bar (`navigationTrailing`), so they never stand alone here.
    const historyShown = !props.phone && props.history !== undefined && (labels.undoLabel !== null || labels.redoLabel !== null);
    if (!navigationShown && !historyShown) return props.status ? <View style={styles.pageTabs}>{props.status}</View> : null;
    return (
        <View testID={`${props.testIDPrefix}-page-tabs`} style={[styles.pageTabs, styles.pageTabsRow, props.phone && props.words ? props.underSaveLine ? styles.pageTabsUnderSaveLine : styles.pageTabsWords : null]}>
            {/* The tab bar spans what it is given (its More needs the room), so it takes the row's remainder and the
                pair keeps the row's end, on the cards' edge, instead of being pushed past it (WF-ACCEPT-1118B item 3). */}
            <View style={styles.pageTabsNavigation}>
                <WorkflowPageNavigation {...(props.words ? { presentation: 'words' as const } : {})} navigation={props.navigation} phone={props.phone} onSelect={props.onSelect} testIDPrefix={`${props.testIDPrefix}-view`} />
            </View>
            {props.status ? <View style={styles.pageTabsStatus}>{props.status}</View> : null}
            {props.phone ? null : <WorkflowEditorHistoryIcons testIDPrefix={props.testIDPrefix} history={props.history} />}
        </View>
    );
}

/** Undo and Redo as icon buttons. They subscribe to the history's labels, so an edit re-renders only them. */
function WorkflowEditorHistoryIcons(props: Readonly<{ testIDPrefix: string; history: WorkflowEditorHistoryControls | undefined }>): React.ReactElement | null {
    const labels = useWorkflowEditorHistoryLabels(props.history);
    if (props.history === undefined || (labels.undoLabel === null && labels.redoLabel === null)) return null;
    const undoLabel = labels.undoLabel === null ? t('workflows.editor.undo') : t('workflows.editor.undoAction', { change: labels.undoLabel });
    const redoLabel = labels.redoLabel === null ? t('workflows.editor.redo') : t('workflows.editor.redoAction', { change: labels.redoLabel });
    return (
        <View style={styles.chipsHistory}>
            <IconButton testID={`${props.testIDPrefix}-undo`} accessibilityLabel={undoLabel} tooltip={undoLabel}
                iconName="arrow-arc-left" variant="plain" disabled={labels.undoLabel === null} onPress={props.history.undo} />
            <IconButton testID={`${props.testIDPrefix}-redo`} accessibilityLabel={redoLabel} tooltip={redoLabel}
                iconName="arrow-arc-right" variant="plain" disabled={labels.redoLabel === null} onPress={props.history.redo} />
        </View>
    );
}

/** The commandless composition's labelled Undo / Redo pair, subscribed like the icons. */
function WorkflowEditorHistoryActions(props: Readonly<{ testIDPrefix: string; history: WorkflowEditorHistoryControls | undefined }>): React.ReactElement | null {
    const labels = useWorkflowEditorHistoryLabels(props.history);
    if (props.history === undefined || (labels.undoLabel === null && labels.redoLabel === null)) return null;
    return (
        <View style={styles.undoRow}>
            <RoundButton testID={`${props.testIDPrefix}-undo`} size="small" display="inverted"
                title={labels.undoLabel === null ? t('workflows.editor.undo') : t('workflows.editor.undoAction', { change: labels.undoLabel })}
                disabled={labels.undoLabel === null} onPress={props.history.undo} />
            <RoundButton testID={`${props.testIDPrefix}-redo`} size="small" display="inverted"
                title={labels.redoLabel === null ? t('workflows.editor.redo') : t('workflows.editor.redoAction', { change: labels.redoLabel })}
                disabled={labels.redoLabel === null} onPress={props.history.redo} />
        </View>
    );
}

const readDraftId = (draft: WorkflowEditorDraft) => draft.draftId;
const hasPluginActionBlocks = (draft: WorkflowEditorDraft) => {
    for (const block of getWorkflowDraftBlockIndex(draft).blocksById.values()) {
        if (block.kind === 'action' && parseQualifiedPluginActionId(block.actionId) !== null) return true;
    }
    return false;
};
const readDraftName = (draft: WorkflowEditorDraft) => draft.name;
const readWholeDraft = (draft: WorkflowEditorDraft) => draft;
/** While its fact is not shown, a reader keeps the value it last showed. */
const keepShownValue = (): boolean => true;
/** Equal content keeps the previous value (and identity). */
const sameRetainedValue = <T,>(left: T, right: T): boolean => retainDeep(left, right) === left;

/** One validation per draft, shared by every reader of that draft (commands, list, settings, Flow). */
type ReadWorkflowEditorValidation = (draft: WorkflowEditorDraft) => WorkflowDraftValidation;

/**
 * The page's validation for one draft: the canonical owner, plus the facts only this page holds —
 * staged composer bytes a stored definition cannot carry, and targets its catalogs cannot run.
 */
export function validateWorkflowEditorPage(draft: WorkflowEditorDraft, input: Readonly<{
    stagedAttachments: ReturnType<ReturnType<typeof useWorkflowEditorComposerCustody>['readStagedAttachments']>;
    authoringFacts: SessionAuthoringControlFacts | undefined;
    triggerEvents?: NonNullable<Parameters<typeof validateWorkflowEditorDraft>[1]>['triggerEvents'];
    replacedTriggerEvents?: NonNullable<Parameters<typeof validateWorkflowEditorDraft>[1]>['replacedTriggerEvents'];
}>): WorkflowDraftValidation {
    const targetIssues: WorkflowValidationIssue[] = [];
    // Device-local staged bytes cannot reach a stored definition, and the
    // portable document cannot carry them either. Rather than letting Save
    // drop them, the host reads the live composers it owns and raises the
    // canonical issue the save owner already refuses on.
    for (const staged of input.stagedAttachments) {
        targetIssues.push({
            code: 'unsupported_persisted_attachment' as const,
            path: `/blocks/${staged.blockId}/document/attachments/${staged.index}/content`,
            blockId: staged.blockId,
            message: t('workflows.issue.unsupported_persisted_attachment'),
            severity: 'error' as const,
        });
    }
    if (resolveSessionAuthoringRuntimeDescriptorAvailability({
        values: draft.defaults,
        facts: input.authoringFacts,
    }) === 'unavailable') {
        targetIssues.push({
            code: 'target_unavailable' as const,
            path: '/defaults/runtimeDescriptorV1',
            message: t('workflows.issue.target_unavailable'),
            severity: 'error' as const,
        });
    }
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft))) {
        if (block.kind !== 'step') continue;
        if (resolveSessionAuthoringRuntimeDescriptorAvailability({
            values: resolveEffectiveWorkflowStepExecution(draft, block),
            facts: input.authoringFacts,
        }) !== 'unavailable') continue;
        targetIssues.push({
            code: 'target_unavailable' as const,
            path: `/blocks/${block.id}/execution/runtimeDescriptorV1`,
            blockId: block.id,
            message: t('workflows.issue.target_unavailable'),
            severity: 'error' as const,
        });
    }
    return validateWorkflowEditorDraft(draft, {
        triggerEvents: input.triggerEvents,
        replacedTriggerEvents: input.replacedTriggerEvents,
        targetValidation: input.authoringFacts === undefined ? 'unavailable' : 'checked',
        targetIssues,
    });
}

/** The page commands' readiness, as the facts the header and its controls show. */
export function readWorkflowCommandFacts(draft: WorkflowEditorDraft, validation: WorkflowDraftValidation, input: Readonly<{
    documentEditable: boolean; targetResolved: boolean; runPending: boolean | undefined;
    runStep?: WorkflowDocumentPresentation['step'];
}>) {
    const blockingIssue = firstBlockingWorkflowIssue(validation);
    const blockingIssueBlockId = blockingIssue === null ? null : resolveWorkflowIssueBlockId(draft, blockingIssue);
    const blockingIssueBlock = blockingIssueBlockId === null ? null : findWorkflowBlock(draft, blockingIssueBlockId);
    const blockingIssueNeedsDefaultAgent = blockingIssue !== null && isWorkflowDefaultAgentIssue(blockingIssue, draft);
    const describe = (reason: WorkflowCommandBlockedReason | null) => describeWorkflowCommandBlockedReason({ reason, blockingIssue, draft });
    const runBlockedReason = resolveWorkflowRunBlockedReason({
        draft, validation, targetResolved: input.targetResolved,
        ...(input.runPending === undefined ? {} : { pending: input.runPending }),
    });
    // A Run may contain problems outside the fields it accepts. Only the open limits share the authoring Save gate.
    const runLimitIssue = input.runStep === undefined ? undefined : validation.issues.find(issue => {
        if (issue.severity !== 'error') return false;
        const issueBlockId = resolveWorkflowIssueBlockId(draft, issue);
        // A new step is this person's own from end to end, so it must be whole before the Run gets it.
        if (issueBlockId !== null && input.runStep?.(issueBlockId)?.ownNew !== undefined) return true;
        const match = /\/repetition\/(maxIterations|maxElapsedMs)(?:\/|$)|\/(timeoutMs)$/.exec(issue.path);
        if (match === null) return false;
        const field = match[1] === 'maxIterations' ? 'maxIterations' : match[1] === 'maxElapsedMs' ? 'maxElapsedMs' : 'timeLimit';
        return issueBlockId !== null && input.runStep?.(issueBlockId)?.openFields?.has(field) === true;
    });
    const saveValidation = input.documentEditable ? validation : runLimitIssue === undefined ? null : {
        ...validation, valid: false, issues: [runLimitIssue],
    };
    const saveBlockedReason = saveValidation === null ? null : resolveWorkflowSaveBlockedReason({ draft, validation: saveValidation });
    const exportBlockedReason = resolveWorkflowExportBlockedReason({ validation });
    let errorCount = 0;
    let countedDefaultAgent = false;
    for (const issue of validation.issues) {
        if (issue.severity !== 'error') continue;
        if (isWorkflowDefaultAgentIssue(issue, draft)) {
            if (countedDefaultAgent) continue;
            countedDefaultAgent = true;
        }
        errorCount++;
    }
    return {
        errorCount,
        blockingIssue,
        blockingIssueBlockId,
        blockingIssueStepName: blockingIssueNeedsDefaultAgent || blockingIssueBlock === null ? undefined : workflowBlockCardName(blockingIssueBlock),
        blockingIssueNeedsDefaultAgent,
        blockingIssueSettingsPart: blockingIssue === null ? null : readWorkflowIssueSettingsPart(blockingIssue, draft),
        // The announcer and Flow say the issue as the step says it (DESIGN-5 P3).
        blockingIssueText: blockingIssue === null ? null : formatWorkflowIssueText(blockingIssue, draft),
        runBlockedReason, saveBlockedReason, exportBlockedReason,
        runReason: describe(runBlockedReason),
        saveReason: describeWorkflowCommandBlockedReason({ reason: saveBlockedReason, blockingIssue: runLimitIssue ?? blockingIssue, draft }),
        exportReason: describe(exportBlockedReason),
    };
}

/** The document: the one region that reads the whole draft, so its rows resolve their own edits. */
const WorkflowEditorBlockList = React.memo(function WorkflowEditorBlockList(props: Omit<React.ComponentProps<typeof WorkflowBlockListEditor>, 'draft' | 'blocks' | 'validation' | 'onUseExample'> & Readonly<{
    draftStore: WorkflowEditorDraftStore;
    readValidation: ReadWorkflowEditorValidation;
    presented?: boolean;
    onUseExample: React.ComponentProps<typeof WorkflowBlockListEditor>['onUseExample'];
    /** The workflow's place, for a step card's Workspace chip. */
    stepPlace: WorkflowStepPlace;
}>) {
    const { draftStore, readValidation, presented, onUseExample, stepPlace, ...list } = props;
    const draft = useWorkflowEditorSelector(draftStore, readWholeDraft, Object.is, presented);
    return (
        <WorkflowStepPlaceContext.Provider value={stepPlace}>
            <WorkflowBlockListEditor {...list} draft={draft} readDraft={draftStore.get} blocks={draft.blocks} validation={readValidation(draft)}
                {...(documentIsUntouched(draft) && onUseExample !== undefined ? { onUseExample } : {})} />
        </WorkflowStepPlaceContext.Provider>
    );
});

type WorkflowEditorInspectorProps = Omit<React.ComponentProps<typeof WorkflowInspector>, 'draft' | 'readDraft' | 'validation'> & Readonly<{
    draftStore: WorkflowEditorDraftStore;
    readValidation: ReadWorkflowEditorValidation;
    /** Issues keep a group open only once the page reveals them. */
    revealValidation: boolean;
}>;

/** Workflow settings and Step options read the whole draft only while they are shown. */
function WorkflowEditorInspector(props: WorkflowEditorInspectorProps) {
    const { draftStore, readValidation, revealValidation, ...inspector } = props;
    const draft = useWorkflowEditorSelector(draftStore, readWholeDraft);
    const validation = readValidation(draft);
    return <WorkflowInspector {...inspector} draft={draft} readDraft={draftStore.get} validation={revealValidation
        ? validation
        : { ...validation, issues: validation.issues.filter(issue => issue.severity === 'warning') }} />;
}

const readHeaderMeta = <Fact,>(facts: readonly Fact[]): readonly Fact[] | undefined => facts.length === 0 ? undefined : facts;

/** The page's identity: the editable name and the header around it. Only it reads the name. */
function WorkflowEditorIdentity(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    testIDPrefix: string;
    hasPageCommands: boolean;
    chromeOptions: Readonly<{ headerTitle: string; headerShown?: boolean }>;
    backControl: React.ComponentProps<typeof NavigationBackChromeProvider>['control'];
    entityItem: React.ComponentProps<typeof WorkspaceDestinationRow>['entityItem'];
    header: Omit<React.ComponentProps<typeof PageHeader>, 'title' | 'titleEditor' | 'description' | 'descriptionEditor'>;
    titleEditor: Omit<NonNullable<React.ComponentProps<typeof PageHeader>['titleEditor']>, 'value'> | null;
    /** When it runs, as the summary line's first part; `null` when nothing starts it automatically. */
    summaryTrigger: string | null;
    /** The header already says when it starts, as its own fact: no sentence of its steps above it. */
    startsShown: boolean;
    /** A read-only page's facts ("Built-in"), after the summary line. */
    readOnlyFacts: readonly string[] | null;
    /**
     * Wide editors draw the identity as the tool band (lab workflow-canvas-v2 `wc-eh`): one pane band with the
     * mark, the name over its facts line (project · Machine · the save line), then the view switch and the
     * actions. The canvas, list and sentence keep the rest of the height. Absent, the page header.
     */
    band?: Readonly<{ facts: readonly PaneHeaderLineSegment[]; status: React.ReactNode; outcome: React.ReactNode; fix: React.ReactNode; onTitleLayout: (event: LayoutChangeEvent) => void; reason: string | null; views: React.ReactNode; actions: React.ReactNode }> | null;
    /** Navigation chrome only: a phone held sideways gives its height to the Canvas. */
    chromeOnly: boolean;
    /** A suite's own page says how many tests it has, not how its steps follow each other. */
    suite: boolean;
}>) {
    const name = useWorkflowEditorSelector(props.draftStore, readDraftName);
    // The trigger owner's sentence leads the line, "When you press Run now" included (lab round 1116).
    const trigger = props.summaryTrigger;
    const summary = useWorkflowEditorSelector(props.draftStore, (draft) => props.band || props.startsShown ? null
        : props.suite ? countSuiteTests(draft) === 0 ? null : joinWorkflowMeta([t('workflowSuites.page.testCount', { count: countSuiteTests(draft) }), trigger ?? undefined])
            : formatWorkflowSummaryLine(draft, { trigger }));
    const description = joinWorkflowMeta([summary ?? undefined, ...(props.readOnlyFacts ?? [])]);
    const title = name.trim().length > 0 ? name : t(props.suite ? 'workflowSuites.page.newSuite' : 'workflows.page.untitled');
    const { band, titleEditor } = props;
    const { theme } = useUnistyles();
    // The reason under the band starts on the name's edge: past the mark, and Back where the page has one.
    const [bandMarkWidth, setBandMarkWidth] = React.useState(HEADER_BAND_IDENTITY_MARK_PX);
    return (
        <>
        {props.hasPageCommands ? <Stack.Screen options={props.chromeOptions} /> : null}
        <NavigationBackChromeProvider control={props.backControl}>
        <WorkspaceDestinationRow href={null} existingMenu entityTitle={name} entityItem={props.entityItem}>
        {band ? (
            <PaneHeader
                testID={props.header.testID}
                title={title}
                leading={<WorkflowEditorBandMark onWidth={setBandMarkWidth} />}
                {...(titleEditor === null ? {} : {
                    titleControl: <InlineTextField editor={{ ...titleEditor, value: name }} style={styles.bandTitleInput} oneLine />,
                })}
                line={{ segments: band.facts }}
                lineEnd={band.status === null ? null : (
                    <View style={styles.bandStatus}>
                        {band.facts.length === 0 ? null : <Text style={styles.bandSeparator}>{' · '}</Text>}
                        {band.status}
                    </View>
                )}
                toolbar={band.views}
                onBandLineLayout={band.onTitleLayout}
                // What starts it is read whole; `useWorkflowBandFold` folds the quiet commands for it.
                identityKeepsWidth={props.startsShown}
                actions={band.actions}
            />
        ) : null}
        {band?.outcome ? (
            <View testID={`${props.testIDPrefix}-save-outcome`} style={[styles.bandOutcome, { paddingLeft: HEADER_BAND_HORIZONTAL_PADDING_PX + bandMarkWidth + theme.space.s8 }]}>{band.outcome}</View>
        ) : null}
        {band?.fix || band?.reason ? (
            <View style={[styles.bandReason, { paddingLeft: HEADER_BAND_HORIZONTAL_PADDING_PX + bandMarkWidth + theme.space.s8 }]}>
                {band.fix}
                {band.fix && band.reason ? <Text style={styles.bandReasonText}>{' · '}</Text> : null}
                {band.reason ? <Text testID={`${props.testIDPrefix}-save-reason`} accessibilityRole="alert" style={styles.bandReasonText}>{band.reason}</Text> : null}
            </View>
        ) : null}
        {band ? null : (
            // Out of sight it still gives the navigation bar its Back, menu and Run now.
            <View style={props.chromeOnly ? styles.identityChromeOnly : null}><PageHeader
                {...props.header}
                title={title}
                {...(description.length === 0 ? {} : { description })}
                {...(titleEditor === null ? {} : { titleEditor: { ...titleEditor, value: name } })}
            /></View>
        )}
        </WorkspaceDestinationRow>
        </NavigationBackChromeProvider>
        </>
    );
}

/** The band's leading slot: Back where the page has one (no Workflows column beside it), then the workflow's mark. */
function WorkflowEditorBandMark(props: Readonly<{ onWidth: (width: number) => void }>): React.ReactElement {
    const { theme } = useUnistyles();
    const BackControl = useNavigationBackControl();
    return (
        <View style={styles.bandLeading} onLayout={(event) => props.onWidth(Math.round(event.nativeEvent.layout.width))}>
            {BackControl ? <BackControl style={null} /> : null}
            <Icon name="tree-structure" size={HEADER_BAND_IDENTITY_MARK_PX} color={theme.colors.text.secondary} />
        </View>
    );
}

/**
 * Reads the pane host's fit for Flow beside a details companion. When Flow was just opened beside one
 * and the host folds it to the rail (three columns do not fit), the details companion closes so Flow
 * shows: the newer companion replaces the older and the document never yields its column.
 */
function WorkflowEditorCompanionFit(props: Readonly<{
    flowOpen: boolean;
    foldedRef: React.MutableRefObject<boolean>;
    requestedRef: React.MutableRefObject<boolean>;
    onFlowFolded: () => void;
}>) {
    const right = useOptionalAppPaneScopeLayout()?.layout.right ?? null;
    const folded = props.flowOpen && right === 'hidden';
    const { foldedRef, requestedRef, onFlowFolded } = props;
    React.useEffect(() => {
        foldedRef.current = folded;
        if (!requestedRef.current || !props.flowOpen) return;
        requestedRef.current = false;
        if (folded) onFlowFolded();
    }, [folded, foldedRef, onFlowFolded, props.flowOpen, requestedRef]);
    return null;
}

/** The pane host names the workflow beside a hidden main column; only this shell reads the name for it. */
function WorkflowEditorPaneScopeHost(props: Omit<React.ComponentProps<typeof AppPaneScopeHost>, 'mainColumn'> & Readonly<{
    draftStore: WorkflowEditorDraftStore;
}>) {
    const { draftStore, ...host } = props;
    const { theme } = useUnistyles();
    const name = useWorkflowEditorSelector(draftStore, readDraftName);
    const workflowName = name.trim().length > 0 ? name : t('workflows.page.untitled');
    const hideLabel = t('panes.mainColumn.hideWorkflow');
    const showLabel = t('panes.mainColumn.showWorkflow');
    const markColor = theme.colors.text.secondary;
    // Pane identity is shared with every mounted composer. A prompt or selection
    // change must not publish another identity for the unchanged workflow.
    const mainColumn = React.useMemo(() => ({
        hideLabel, showLabel,
        identity: { mark: <Icon name="tree-structure" size={ICON_SIZE.sm} color={markColor} />, name: workflowName },
    }), [hideLabel, markColor, showLabel, workflowName]);
    return <AppPaneScopeHost {...host} mainColumn={mainColumn} />;
}

type WorkflowEditorFlowContentProps = Readonly<{
    draftStore: WorkflowEditorDraftStore;
    /** The checkout of a repository file, whose called files are read there. */
    repositoryProject: WorkflowEditorBodyProps['projectTarget'] | null;
    calledFileProblemSaid: boolean | undefined;
    readValidation: ReadWorkflowEditorValidation;
    presented: boolean;
    testIDPrefix: string;
    selectedBlockId: string | null;
    documentEditable: boolean;
    onSelectBlock: (blockId: string | null) => void;
    /** The editor's one step opener (the Step I/O overlay): the Canvas edits a step in place through it. */
    onOpenStep: (target: WorkflowFlowEditTarget) => void;
    /** Canvas controls for the current editor and document. */
    canvas: Omit<React.ComponentProps<typeof WorkflowEditorCanvas>, 'draftStore' | 'projection' | 'definition'
        | 'selectedBlockId' | 'onSelectBlock' | 'onEditStep' | 'issueTexts' | 'stepsMissingDefaultAgent' | 'testIDPrefix'>;
    revealIssues?: boolean;
}>;

type WorkflowEditorFlowFacts = Readonly<{
    drawn: WorkflowDefinitionV1; issueTexts: Record<string, string>; pageIssueText: string; stepsMissingDefaultAgent: Record<string, true>;
}>;

/** Flow: mounted only while shown, it reads the normalized definition and its nested children. */
function WorkflowEditorFlowContent(props: WorkflowEditorFlowContentProps) {
    const facts = useWorkflowEditorSelector(props.draftStore, (draft) => {
        const validation = props.readValidation(draft);
        const issueTexts: Record<string, string> = {};
        let pageIssueText = '';
        const stepsMissingDefaultAgent: Record<string, true> = {};
        for (const issue of validation.issues) {
            if (issue.severity !== 'error') continue;
            const blockId = resolveWorkflowIssueBlockId(draft, issue);
            if (blockId !== null && props.canvas.onOpenSettings !== undefined && isWorkflowDefaultAgentIssue(issue, draft)) {
                stepsMissingDefaultAgent[blockId] = true;
                continue;
            }
            const text = formatWorkflowIssueText(issue, draft);
            if (blockId === null) pageIssueText ||= text;
            else issueTexts[blockId] ??= text;
        }
        return { drawn: validation.normalizedDefinition ?? buildWorkflowDefinitionCandidate(draft), issueTexts, pageIssueText, stepsMissingDefaultAgent };
    }, sameFlowFacts, props.presented);
    // While a step is written in the pane below, the map follows the typing without holding it up.
    const followingFacts = React.useDeferredValue(facts);
    return <WorkflowEditorFlowMap {...props} incomingFacts={props.canvas.openBlockId == null ? facts : followingFacts} />;
}

const WorkflowEditorFlowMap = React.memo(function WorkflowEditorFlowMap(props: WorkflowEditorFlowContentProps & Readonly<{ incomingFacts: WorkflowEditorFlowFacts }>) {
    const { incomingFacts, testIDPrefix } = props;
    // An edit rebuilds the whole definition; every part it left alone keeps its identity, so its card is not drawn again.
    const [shown] = React.useState((): { facts?: typeof incomingFacts; projection?: WorkflowFlowProjection } => ({}));
    const facts = shown.facts = retainDeep(shown.facts, incomingFacts);
    // A mid-edit or brand-new draft still draws its candidate map so its cards can say what each step needs.
    const editableLists = props.documentEditable;
    const { drawn } = facts;
    const flowChildren = useWorkflowFlowChildren(drawn, true, undefined, props.repositoryProject);
    const childProblem = props.calledFileProblemSaid ? null : flowChildren.problem;
    const flowProjection = React.useMemo(
        () => shown.projection = retainWorkflowFlowProjection(shown.projection,
            // A called workflow is one card (lab canvas): its own steps are edited, and drawn, on its own page.
            projectWorkflowFlow(drawn, {}, {}, { editableLists, cardNames: true })),
        [drawn, editableLists, shown],
    );
    // On the Canvas a card says what stops its own block; only an issue with no card is said for the page.
    const shownIssue = props.revealIssues !== true ? '' : facts.pageIssueText
        || (Object.entries(facts.issueTexts).find(([blockId]) => !flowProjection.nodes.some((node) => node.nodeId === blockId))?.[1] ?? '');
    const blockingIssue = shownIssue === '' ? null : (
        <Text testID={`${testIDPrefix}-flow-unavailable`} accessibilityRole="alert" style={styles.reason}>
            {shownIssue}
        </Text>
    );
    const openSettings = props.canvas.onOpenSettings;
    const showDefaultAgent = props.revealIssues === true && openSettings !== undefined
        && Object.keys(facts.stepsMissingDefaultAgent).length !== 0;
    return (
        <>
            {/* On the Canvas the reason floats in the map's top inset, so revealing it never pushes the map down. A phone's has none. */}
            {showDefaultAgent || blockingIssue !== null ? (
                <View style={props.canvas.touchViewport ? styles.canvasReasonAbove : styles.canvasReason} pointerEvents={showDefaultAgent ? 'box-none' : 'none'}>
                    {showDefaultAgent ? <WorkflowStatusReadout testID={`${testIDPrefix}-flow-defaults-repair`} link
                        text={t('workflows.issue.chooseWorkflowAgent')} onPress={() => openSettings('defaults')} /> : null}
                    {blockingIssue}
                </View>
            ) : null}
            {childProblem === null ? null : (
                <View style={styles.childReason}>
                    <Text accessibilityRole="alert" style={styles.reason} testID={`${testIDPrefix}-flow-child-error`}>
                        {childProblem.message}
                    </Text>
                    <RoundButton size="small" display="secondary" onPress={flowChildren.retry} title={t('common.retry')} testID={`${testIDPrefix}-flow-child-retry`} />
                </View>
            )}
            <WorkflowEditorCanvas {...props.canvas} draftStore={props.draftStore} projection={flowProjection}
                definition={drawn} selectedBlockId={props.selectedBlockId} onSelectBlock={props.onSelectBlock}
                {...(props.revealIssues === true ? { issueTexts: facts.issueTexts, stepsMissingDefaultAgent: facts.stepsMissingDefaultAgent } : {})}
                onEditStep={(target) => {
                    props.onSelectBlock(target.blockId);
                    props.onOpenStep(target);
                }}
                testIDPrefix={`${testIDPrefix}-flow`} />
        </>
    );
});
const sameFlowFacts = (
    left: Readonly<{ drawn: unknown; issueTexts: unknown; pageIssueText: string; stepsMissingDefaultAgent: unknown }>,
    right: Readonly<{ drawn: unknown; issueTexts: unknown; pageIssueText: string; stepsMissingDefaultAgent: unknown }>,
) => left.pageIssueText === right.pageIssueText
    && retainDeep(left.stepsMissingDefaultAgent, right.stepsMissingDefaultAgent) === left.stepsMissingDefaultAgent
    && retainDeep(left.issueTexts, right.issueTexts) === left.issueTexts
    && retainDeep(left.drawn, right.drawn) === left.drawn;

/** The save line reads the local draft only to show it beside a conflicting save. */
function WorkflowEditorSaveStatus(props: Omit<React.ComponentProps<typeof WorkflowSaveStatus>, 'localDraft'> & Readonly<{ draftStore: WorkflowEditorDraftStore }>) {
    const { draftStore, ...status } = props;
    const localDraft = useWorkflowEditorSelector(draftStore, readWholeDraft, status.state.kind === 'conflict' ? Object.is : keepShownValue);
    return <WorkflowSaveStatus {...status} localDraft={localDraft} />;
}

/** The Step companion's header names the selected step, reading only that step's label. */
function sameWorkflowValidation(left: WorkflowDraftValidation, right: WorkflowDraftValidation): boolean {
    if (left === right) return true;
    if (left.valid !== right.valid
        || (left.normalizedDefinition !== undefined) !== (right.normalizedDefinition !== undefined)
        || left.targetValidation !== right.targetValidation
        || left.issues.length !== right.issues.length) return false;
    for (let i = 0; i < left.issues.length; i += 1) {
        const a = left.issues[i]!;
        const b = right.issues[i]!;
        if (a.code !== b.code || a.path !== b.path || a.blockId !== b.blockId
            || a.severity !== b.severity || a.message !== b.message) return false;
    }
    return true;
}

/** A host that gates on validation hears each change before paint. */
function WorkflowEditorValidationPublisher(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    readValidation: ReadWorkflowEditorValidation;
    onValidationChange: NonNullable<WorkflowEditorBodyProps['onValidationChange']>;
}>) {
    const validation = useWorkflowEditorSelector(props.draftStore, props.readValidation, sameWorkflowValidation);
    const readCurrent = useEventCallback(() => props.readValidation(props.draftStore.get()));
    const { onValidationChange } = props;
    const lastPublishedRef = React.useRef<WorkflowDraftValidation | null>(null);
    React.useLayoutEffect(() => {
        if (lastPublishedRef.current !== null && sameWorkflowValidation(lastPublishedRef.current, validation)) return;
        lastPublishedRef.current = validation;
        onValidationChange(validation, readCurrent);
    }, [onValidationChange, readCurrent, validation]);
    return null;
}

export function WorkflowEditorBody(props: WorkflowEditorBodyProps): React.ReactElement {
    const dragRuntime = useEntityDragDropRuntime();
    const refreshDropMeasurements = React.useCallback(() => { void dragRuntime.refreshMeasurements(); }, [dragRuntime]);
    const testIDPrefix = props.testIDPrefix ?? 'workflow-editor';
    const { draftStore, onRunNow, onSave, onExportJson, runPending, savePending } = props;
    // The page itself reads only the facts it decides on; handlers read the draft when they run.
    const readDraft = draftStore.get;
    const draftId = useWorkflowEditorSelector(draftStore, readDraftId);
    const documentEditable = props.documentPresentation?.editable !== false;
    const needsActionCatalog = useWorkflowEditorSelector(draftStore, hasPluginActionBlocks);
    const actionCatalog = useWorkflowActionCatalog(props.composerScope, 'workflowStep', {
        enabled: (documentEditable || props.documentPresentation?.add !== undefined) && needsActionCatalog,
        ...(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }),
    });
    const readActionInputHints = (actionId: string) => findWorkflowActionSpec(actionId, actionCatalog.specs, { authored: true })?.inputHints;
    const structuralEdit = React.useRef<WorkflowStructuralEdit | undefined>(undefined);
    const takeStructuralEdit = React.useCallback(() => {
        const edit = structuralEdit.current;
        structuralEdit.current = undefined;
        return edit;
    }, []);
    const onChange: WorkflowBlockEditActionContext['onChange'] = useEventCallback((next, label, committed, edit) => {
        if (edit !== undefined) structuralEdit.current = edit;
        props.onChange(completeWorkflowActionInputs(next, readActionInputHints, readDraft()), label, committed, edit);
    });
    const completeOpenedDraft = useEventCallback(() => {
        const draft = readDraft();
        const completed = completeWorkflowActionInputs(draft, readActionInputHints);
        if (completed !== draft) props.onChange(completed);
    });
    React.useEffect(() => {
        if (documentEditable) completeOpenedDraft();
    }, [actionCatalog.specs, completeOpenedDraft, documentEditable, draftId, draftStore]);
    const sessionDrop = useWorkflowSessionBinding({
        draftActions: props.mountedDraftActions,
        context: { scope: props.sessionBindingScope ?? null, get draft() { return readDraft(); }, editable: documentEditable,
            whereMachineId: props.projectTarget?.machineId ?? null, candidates: props.sessionDropCandidates ?? props.existingSessions ?? [] },
        onChange, whereName: props.machineName,
        machineName: machineId => {
            const machine = props.projectMachines?.find(candidate => candidate.id === machineId);
            return machine ? getMachineDisplayName(machine) : machineId;
        },
    });
    // Demand can admit an unopened Session while the pointer/keyboard target is
    // stationary. Refresh its existing admission when that projection arrives.
    React.useEffect(() => { dragRuntime.refresh(); }, [dragRuntime, props.sessionDropCandidates, props.existingSessions]);
    /**
     * Whether this composition owns page commands at all.
     *
     * It is derived from the effects the host actually offers rather than from a
     * separate mode flag, so the two cannot disagree: the neutral editor routes
     * offer Run now / Save / Schedule and get the pinned surface plus this page's
     * scroll, while the Automation wrappers offer none, keep their own single
     * scroll owner, and receive the authored document alone.
     */
    const hasPageCommands = onRunNow !== undefined
        || onSave !== undefined
        || props.onImportJson !== undefined
        || onExportJson !== undefined;
    const maxWidthStyle = useLayoutMaxWidthStyle();
    // Placement follows the pane host, not the window: a phone has no side
    // slots, so its panes become `@/modal` and the Steps | Flow switch.
    const detailsPaneAvailable = useDetailsPaneAvailable();
    // Where the tool band ends: the Step I/O overlay opens under it, so the band stays in view (lab wc `io-*`).
    const [bandBottomPx, setBandBottomPx] = React.useState(0);
    const measureBand = React.useCallback((event: LayoutChangeEvent) => {
        const { y, height } = event.nativeEvent.layout;
        const bottom = Math.round(y + height);
        setBandBottomPx((current) => current === bottom ? current : bottom);
    }, []);
    const hostedDestination = useDestinationInstanceKey() !== null;
    // The editable name lives in the page; navigation chrome names the kind only ("Workflow", P12).
    // Declared here, its route leaf, so the retained phone bar and the Expo stack read the same title.
    const chromeTitle = t('workflows.page.chromeTitle');
    const chromeOptions = React.useMemo(() => ({ headerTitle: chromeTitle, headerShown: true }), [chromeTitle]);
    // A phone step page is a page of its own with its own Back line (lab io-agent 390), so the route header steps aside.
    const stepPageChromeOptions = React.useMemo(() => ({ headerTitle: chromeTitle, headerShown: false }), [chromeTitle]);
    const inheritedBackControl = useNavigationBackControl();
    const { present: appShellPresent, columnVisible } = useAppShellColumn();
    // Hosted destinations have no Expo header; their existing Back belongs in the page-header slot.
    const router = useRouter();
    const backNavigation = useNavigation();
    const { onBack: onEditorBack } = props;
    const pageBackControl = usePageBackControl('workflow-back', () => onEditorBack
        ? onEditorBack()
        : safeRouterBack({ router, navigation: backNavigation, fallbackHref: '/workflows' }));
    const whereRef = React.useRef<WorkflowProjectTargetControlHandle | null>(null);
    const drawerWhereRef = React.useRef<WorkflowProjectTargetControlHandle | null>(null);
    const [detailsCompanion, setDetailsCompanion] = React.useState<WorkflowEditorCompanion | null>(null);
    const [settingsReveal, setSettingsReveal] = React.useState<WorkflowSettingsReveal | null>(null);
    const openSettingsDrawer = React.useCallback((part: WorkflowSettingsPart) => {
        // The settings take the column beside the page down to its foot, where an open step's pane lies.
        setSettingsPopover(null);
        setSettingsReveal({ part });
        setDetailsCompanion('settings');
    }, []);
    const openSuiteSettings = React.useCallback(() => openSettingsDrawer('suite'), [openSettingsDrawer]);
    const openReportSettings = React.useCallback(() => openSettingsDrawer('reports'), [openSettingsDrawer]);
    const phoneNavigation = useDeviceType() === 'phone';
    const windowSize = usePresentationWindowDimensions(phoneNavigation);
    const runsTests = useWorkflowEditorSelector(draftStore, selectRunsTests);
    // A suite opens on its own page. "Edit steps" shows this whole editor instead, until its way back is taken.
    const [suiteStepsDraftId, setSuiteStepsDraftId] = React.useState<string | null>(null);
    const editsSuiteSteps = runsTests && hasPageCommands && suiteStepsDraftId === draftId;
    const suitePage = runsTests && hasPageCommands && !editsSuiteSteps;
    const editSuiteSteps = React.useCallback(() => setSuiteStepsDraftId(draftId), [draftId]);
    const backToSuitePage = React.useCallback(() => {
        setSuiteStepsDraftId(null);
        setDetailsCompanion(null);
    }, []);
    // A suite that was never saved has one thing to press: its first Save makes it. Run takes that place afterwards.
    const createsSuite = suitePage && (props.savePending === true || onSave !== undefined && documentEditable)
        && (props.repositoryWorkflowRef === undefined ? (props.currentWorkflowRef ?? null) === null : props.repositoryWorkflowRef === null);
    const shownView = suitePage ? 'suite' : props.view;
    const stepsHidden = shownView !== 'steps';
    /** Field-level issues stay silent until an explicit Run or Save is refused (B3). */
    const [issuesRevealed, setIssuesRevealed] = React.useState(false);
    /**
     * The step open in the pane over the page's foot (Plan D `UD4`): one opener for every block control and the canvas,
     * the centre tab it opens on, and the control focus returns to when it closes.
     */
    const [settingsPopover, setSettingsPopover] = React.useState<Readonly<{
        blockId: string;
        /** The control that opened it: focus returns here. */
        anchorRef: React.RefObject<View | null>;
        tab: WorkflowStepIoTab;
    }> | null>(null);
    const [stepIoExpanded, setStepIoExpanded] = React.useState(false);
    /**
     * The one prompt being edited. Every other prompt is its static picture, so a long workflow
     * mounts one live composer, not one per step; pressing, tabbing into or focusing a prompt
     * (Add, Edit step, the first issue) makes it this one. Custody keeps each document, its
     * exact references and caret across the switch.
     */
    const [editingBlockId, setEditingBlockId] = React.useState<string | null>(null);
    const { registerPromptRef, requestPromptFocus } = useWorkflowPromptFocus();

    const { blockIds, showsWorkflowAgent, hasSteps, usesApprovalProfile } = useWorkflowEditorSelector(draftStore, readWorkflowBlockShape, sameRetainedValue);
    // A suite's repairs use the same Agent, so "Who runs it" stays even when each of its own steps chose one.
    const repairsUseWorkflowAgent = useWorkflowEditorSelector(draftStore, readSuiteRepairAgentPlace) === 'whoRunsIt';
    /**
     * Custody of every step's live prompt document, held here rather than in the
     * recursive list that re-parents the rows. Moving a block between parents is
     * then pure presentation, and only deleting it ends its document.
     */
    const composerCustody = useWorkflowEditorComposerCustody({
        readDraft, draftId, blockIds, scope: props.composerScope,
        editable: documentEditable, onChange: props.onChange, onSelect: props.onSelectBlock,
        openFields: blockId => props.documentPresentation?.step?.(blockId)?.openFields,
        ownNew: blockId => props.documentPresentation?.step?.(blockId)?.ownNew,
        focusPrompt: requestPromptFocus,
        ...(props.composerSeeds === undefined ? {} : { seeds: props.composerSeeds }),
    });
    const stagedAttachmentKey = React.useSyncExternalStore(
        composerCustody.observe,
        composerCustody.readStagedAttachmentKey,
        composerCustody.readStagedAttachmentKey,
    );
    // One validation per draft for every reader; a new staged attachment or catalog re-validates.
    const readLocalValidation = React.useMemo((): ReadWorkflowEditorValidation => {
        let last: Readonly<{ draft: WorkflowEditorDraft; validation: WorkflowDraftValidation }> | null = null;
        return (draft) => {
            if (last?.draft === draft) return last.validation;
            const validation = validateWorkflowEditorPage(draft, {
                stagedAttachments: composerCustody.readStagedAttachments(), authoringFacts: props.authoringFacts,
                triggerEvents: props.triggerEvents, replacedTriggerEvents: props.replacedTriggerEvents,
            });
            last = { draft, validation };
            return validation;
        };
        // The staged key is the custody's change signal for `readStagedAttachments`.
    }, [composerCustody, props.authoringFacts, props.triggerEvents, props.replacedTriggerEvents, stagedAttachmentKey]);
    const { saveStepIssues } = props;
    const hasSaveStepIssues = useWorkflowEditorSelector(draftStore, draft => saveStepIssues?.draft === draft);
    // A refusal informs the submitted draft's step displays. Retry still validates the current draft locally.
    const readValidation = React.useMemo((): ReadWorkflowEditorValidation => {
        if (saveStepIssues === undefined) return readLocalValidation;
        return draft => {
            const validation = readLocalValidation(draft);
            return draft === saveStepIssues.draft ? { ...validation, issues: [...saveStepIssues.issues, ...validation.issues] } : validation;
        };
    }, [readLocalValidation, saveStepIssues]);
    const hasMissingEventValues = useWorkflowEditorSelector(draftStore, draft => !!props.replacedTriggerEvents?.length
        && readLocalValidation(draft).issues.some(issue => issue.code === 'missing_required_input' && issue.path.endsWith('/event')));
    const revealIssues = !hasPageCommands || issuesRevealed || hasSaveStepIssues || hasMissingEventValues;
    const resolveBlockLabel = React.useCallback((blockId: string): string => {
        const block = findWorkflowBlock(readDraft(), blockId);
        return block === null ? blockId : workflowBlockReferenceLabel(block);
    }, [readDraft]);

    const projectUnresolved = props.projectTarget === null
        || (props.projectTarget !== undefined && typeof props.projectTarget.directory === 'string' && props.projectTarget.directory.trim().length === 0);
    // Every page command answers the same owner, so a disabled control can name
    // its cause instead of going silently inert. The page reads these facts, not the draft.
    const targetResolved = !projectUnresolved || !documentEditable;
    const commandFacts = useWorkflowEditorSelector(draftStore, (draft) => readWorkflowCommandFacts(draft, readLocalValidation(draft), {
        documentEditable, targetResolved, runPending,
        ...(!documentEditable && onSave !== undefined ? { runStep: props.documentPresentation?.step } : {}),
    }), sameRetainedValue);
    const { blockingIssue, blockingIssueBlockId, runBlockedReason, errorCount, runReason, saveReason, exportReason } = commandFacts;
    const runDisabled = runBlockedReason !== null;
    // With no steps there is nothing to run, so Run now draws disabled (lab states-v-empty, UI refinements 11-18);
    // every other reason keeps it pressable so the press can name the repair.
    const runUnavailable = runPending === true || runBlockedReason === 'steps_required';
    const saveDisabled = savePending === true || commandFacts.saveBlockedReason !== null;
    const exportDisabled = commandFacts.exportBlockedReason !== null;

    useWorkflowAnnouncements({
        state: React.useMemo(() => ({
            // Defaults come from the canonical empty state, so the editor never
            // restates run-window fields it does not own.
            ...EMPTY_WORKFLOW_ANNOUNCEMENT_STATE,
            blockIds,
            selectedBlockId: props.selectedBlockId,
            blockingIssue: blockingIssue === null ? null : blockingIssueBlockId === null
                ? { code: blockingIssue.code, reason: commandFacts.blockingIssueText ?? '' }
                : { code: blockingIssue.code, blockId: blockingIssueBlockId, reason: commandFacts.blockingIssueText ?? '' },
        }), [blockIds, blockingIssue, blockingIssueBlockId, commandFacts.blockingIssueText, props.selectedBlockId]),
        resolveBlockLabel,
        takeStructuralEdit,
    });

    // Eligibility is enforced at the handler, not only on the pressable, so a
    // command that cannot make progress stays inert however it is reached —
    // press, keyboard shortcut or a host-supplied action. A refused command is
    // not a silent no-op: it announces the same repairable reason the page
    // already shows beside the control.
    const refuse = React.useCallback((reason: string | null, settingsPart?: WorkflowSettingsPart) => {
        if (reason === null) return;
        setIssuesRevealed(true);
        announceWorkflowCommandRefused(reason);
        if (settingsPart !== undefined) {
            openSettingsDrawer(settingsPart);
            return;
        }
        // When the cause lives in a step, focus lands on that step's prompt so
        // the repair is where the person already is, not somewhere to search for.
        const blockId = blockingIssueBlockId;
        if (blockId !== null && findWorkflowBlock(readDraft(), blockId)?.kind === 'step') {
            props.onSelectBlock(blockId);
            requestPromptFocus(blockId);
        }
    }, [blockingIssueBlockId, openSettingsDrawer, props.onSelectBlock, readDraft, requestPromptFocus]);
    /**
     * The page's first cards (owner 2026-11-15): open for a new workflow, closed once it is saved, and
     * otherwise as the person left them (the editor view state's disclosure, like settings groups). A
     * Where the workflow still needs keeps its card open. A phone starts with the steps: its cards rest closed
     * for a new workflow too, and a card kept open for Where folds its other settings to one line.
     */
    const [localCardDisclosure, setLocalCardDisclosure] = React.useState<ReadonlyMap<string, boolean>>(NO_DISCLOSURE);
    const cardDisclosure = props.onChangeInspectorGroup === undefined ? localCardDisclosure : props.inspectorGroupDisclosure ?? NO_DISCLOSURE;
    const { onChangeInspectorGroup } = props;
    const setCardExpanded = React.useCallback((cardId: WorkflowFirstCardId, expanded: boolean) => {
        if (onChangeInspectorGroup !== undefined) onChangeInspectorGroup(cardId, expanded);
        else setLocalCardDisclosure((current) => new Map(current).set(cardId, expanded));
    }, [onChangeInspectorGroup]);
    // A Run's own steps have no saved Workflow behind them, yet nothing about them is new.
    const newWorkflow = (props.currentWorkflowRef === null || props.currentWorkflowRef === undefined) && props.documentPresentation?.step === undefined;
    // Read once: a page that opened wide keeps its cards, and what is being typed in them, when it narrows.
    const [startsWithSteps] = React.useState(phoneNavigation);
    const openAtRest = newWorkflow && !startsWithSteps;
    const whenExpanded = resolveWorkflowInspectorGroupExpanded({
        attention: false, recorded: cardDisclosure.get(WORKFLOW_WHEN_CARD_ID), initialValueSet: openAtRest,
    });
    const whereMissing = documentEditable && projectUnresolved && props.onChangeProjectTarget !== undefined;
    const howWhereChosen = resolveWorkflowInspectorGroupExpanded({
        attention: false, recorded: cardDisclosure.get(WORKFLOW_HOW_WHERE_CARD_ID), initialValueSet: openAtRest,
    });
    const howWhereExpanded = whereMissing || howWhereChosen;
    // A closed Steps card opens before its Where picker.
    const pendingWherePickerRef = React.useRef(false);
    React.useEffect(() => {
        if (!howWhereExpanded || !pendingWherePickerRef.current || whereRef.current === null) return;
        pendingWherePickerRef.current = false;
        whereRef.current.openPicker();
    }, [howWhereExpanded]);
    const revealWhere = React.useCallback(() => {
        // Steps and a suite's page show Where in place. The other views use the settings drawer.
        if (shownView !== 'steps' && shownView !== 'suite') {
            openSettingsDrawer('defaults');
        } else if (whereRef.current !== null) {
            whereRef.current.openPicker();
        } else {
            pendingWherePickerRef.current = true;
            setCardExpanded(WORKFLOW_HOW_WHERE_CARD_ID, true);
        }
    }, [openSettingsDrawer, setCardExpanded, shownView]);
    const requestRun = React.useCallback((choosingTests: boolean) => {
        if (runBlockedReason === 'target_required' && props.onChangeProjectTarget !== undefined) {
            revealWhere();
            if (shownView !== 'steps' && shownView !== 'suite' && runReason !== null) announceWorkflowCommandRefused(runReason);
            return;
        }
        if (runDisabled) { refuse(runReason); return; }
        if (choosingTests) onRunNow?.(true);
        else onRunNow?.();
    }, [onRunNow, props.onChangeProjectTarget, refuse, revealWhere, runBlockedReason, runDisabled, runReason, shownView]);
    const submitRun = React.useCallback(() => requestRun(false), [requestRun]);
    const nameInputRef = React.useRef<TextInput | null>(null);
    // Save asked for a name: the page shows why until there is one, and the caret waits in the title.
    const [saveAskedForName, setSaveAskedForName] = React.useState(false);
    const nameRequired = commandFacts.saveBlockedReason === 'name_required';
    const nameRequiredReason = saveAskedForName && nameRequired ? saveReason : null;
    const submitSave = React.useCallback(() => {
        if (savePending !== true && nameRequired && saveReason !== null) {
            setSaveAskedForName(true);
            announceWorkflowCommandRefused(saveReason);
            nameInputRef.current?.focus();
            return;
        }
        if (saveDisabled) { refuse(saveReason); return; }
        onSave?.();
    }, [nameRequired, onSave, refuse, saveDisabled, savePending, saveReason]);
    // Triggers are part of this page's draft (04 §5.4): "schedule" opens When it runs, never a handoff.
    const submitSchedule = React.useCallback(() => setCardExpanded(WORKFLOW_WHEN_CARD_ID, true), [setCardExpanded]);
    const submitExport = React.useCallback(() => {
        if (exportDisabled) { refuse(exportReason); return; }
        onExportJson?.();
    }, [exportDisabled, exportReason, onExportJson, refuse]);

    React.useImperativeHandle(props.commandsRef, () => ({
        runNow: submitRun,
        save: submitSave,
        schedule: submitSchedule,
        exportJson: submitExport,
        focusPrompt: requestPromptFocus,
        revealIssue: refuse,
    }), [refuse, requestPromptFocus, submitExport, submitRun, submitSave, submitSchedule]);

    // Both shortcuts call the same gated owners as the visible actions: a
    // repeat while the command is pending is ignored, and a shortcut pressed
    // while the command is blocked announces the reason instead of vanishing.
    useKeyboardShortcutHandlers(React.useMemo(() => {
        const handlers: Partial<Record<'workflow.save' | 'workflow.run', () => void>> = {};
        if (onSave !== undefined) handlers['workflow.save'] = submitSave;
        if (onRunNow !== undefined) handlers['workflow.run'] = submitRun;
        return handlers;
    }, [onRunNow, onSave, submitRun, submitSave]));

    React.useEffect(() => {
        if (props.focusNameOnMount === true) nameInputRef.current?.focus();
    }, [props.focusNameOnMount, draftId]);
    const useExample = React.useCallback((example: WorkflowStarterExampleSelection) => {
        const insertion = insertWorkflowStarterExample(readDraft(), example, tLoose(example.titleKey));
        if (props.onUseExample) props.onUseExample(insertion);
        else {
            if (insertion.trigger !== undefined) throw new Error('workflow_starter_trigger_host_required');
            onChange(insertion.draft, t('workflows.editor.history.example'));
        }
        props.onSelectBlock(insertion.rootIds[0] ?? null);
        nameInputRef.current?.focus();
    }, [onChange, props.onSelectBlock, props.onUseExample, readDraft]);
    const renameWorkflow = React.useCallback((name: string) => {
        onChange({ ...readDraft(), name }, t('workflows.editor.history.renameWorkflow'), false);
    }, [onChange, readDraft]);

    const { theme } = useUnistyles();
    // The page ends above the phone's floating tab bar instead of under it.
    const chromeClearance = useFloatingChromeClearance();
    const runKeyHint = useKeyboardShortcutLabel('workflow.run');
    const pane = useAppPaneScope(WORKFLOW_EDITOR_PANE_SCOPE_ID, selectWorkflowEditorRightPaneOpen);
    const flowOpen = pane.scopeState;
    // Close an open Canvas pane when the pane host can no longer show it.
    const closeFlowPane = pane.closeRight;
    React.useEffect(() => { if ((!detailsPaneAvailable || suitePage) && flowOpen) closeFlowPane(); }, [closeFlowPane, detailsPaneAvailable, flowOpen, suitePage]);
    const closeSettings = React.useCallback(() => setDetailsCompanion(null), []);
    const liveEventsAnchorRef = React.useRef<View | null>(null);
    const shownCompanion = detailsCompanion;
    const settingsOpen = shownCompanion !== null;
    const activeScope = useActiveServerAccountScope();
    const navigationScope = props.accountLifetime === undefined ? activeScope : props.accountLifetime?.scope ?? null;
    const writeClipboard = useClipboardWriteResult(navigationScope, { enabled: documentEditable });
    const copyBlockYaml = useEventCallback(async (block: WorkflowEditorDraft['blocks'][number]) => {
        const lifetime = props.accountLifetime;
        let copied = false;
        try {
            const outcome = await writeResolvedClipboardTextFromUi(async () => {
                const { serializeWorkflowBlockYamlV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
                const yaml = await serializeWorkflowBlockYamlV1(block);
                return lifetime?.isCurrent() === false ? undefined : yaml;
            }, writeClipboard);
            copied = isClipboardWriteCopied(outcome);
        } catch {
            // A serialization or clipboard refusal is reported at the copy control's notice owner.
        }
        if (lifetime?.isCurrent() === false) return;
        publishPresentationNotice({ key: 'workflow:block-yaml', severity: copied ? 'info' : 'error',
            message: copied ? t('common.copied') : t('items.failedToCopyToClipboard') });
    });
    // This Workflow's own Runs, in the Runs list narrowed to it. A draft and a repository's file have no saved id to ask by.
    const runsOf = props.currentWorkflowRef ?? null;
    const openRuns = React.useCallback(() => {
        if (runsOf !== null) router.push(createWorkflowRunsRoute(runsOf));
    }, [router, runsOf]);
    const assignmentWorkAvailable = props.assignmentWork !== undefined;
    const selectPage = React.useCallback((id: string) => {
        if (id === 'runs' && assignmentWorkAvailable) openRuns();
        if (id === 'steps' || id === 'flow' || id === 'sentence' || (id === 'work' && assignmentWorkAvailable)) props.onChangeView(id);
    }, [assignmentWorkAvailable, openRuns, props.onChangeView]);
    // Reads the step-options opener declared below at press time, never during render.
    // Below three-column width the newer companion replaces the older (F3): a details companion folds an
    // open Flow to the rail (the pane host's rule), and Flow chosen then closes the details companion.
    // The pane host decides what fits; these refs carry its answer to the press that follows.
    const flowFoldedRef = React.useRef(false);
    const flowRequestedBesideRef = React.useRef(false);
    const selectCompanion = useEventCallback((id: string) => {
        if (id === 'flow') {
            if (flowOpen && shownCompanion !== null && flowFoldedRef.current) { setDetailsCompanion(null); return; }
            if (flowOpen) { pane.closeRight(); return; }
            flowRequestedBesideRef.current = shownCompanion !== null;
            pane.openRight();
            return;
        }
        if (id === 'events') {
            if (shownCompanion !== 'events') setSettingsPopover(null);
            setDetailsCompanion((current) => (current === 'events' ? null : 'events'));
            return;
        }
    });
    const closeCompanion = React.useCallback(() => {
        if (shownCompanion !== null) closeSettings();
        else pane.closeRight();
    }, [shownCompanion, closeSettings, pane.closeRight]);
    const activeCompanions = React.useMemo(() => [...(shownCompanion !== null ? [shownCompanion] : []),
        ...(detailsPaneAvailable && flowOpen ? ['flow'] : [])], [shownCompanion, detailsPaneAvailable, flowOpen]);
    const settingsBlockKind = useWorkflowEditorSelector(draftStore, (draft) => settingsPopover === null ? null
        : findWorkflowBlock(draft, settingsPopover.blockId)?.kind ?? null);
    // Recording stands in the open step's place, and stays when that step is deleted meanwhile: what was recorded isn't lost.
    const [recordingFrom, setRecordingFrom] = React.useState<string | null>(null);
    const leaveRecordingRef = React.useRef<(() => void) | null>(null);
    const recordingShown = settingsPopover !== null && settingsPopover.blockId === recordingFrom;
    const settingsPopoverShown = settingsPopover !== null && (recordingShown || settingsBlockKind !== null);
    // Without room for a pane, Workflow settings are a page of their own, as a step is.
    const settingsPageShown = !detailsPaneAvailable && shownCompanion === 'settings' && !settingsPopoverShown;
    const phoneStepOpen = phoneNavigation && settingsPopoverShown;
    const bandFold = useWorkflowBandFold([assignmentWorkAvailable, props.ownSwitch !== undefined, props.ownSwitch?.off === true].join());
    const navigation = useWorkflowNavigation({ pageKind: 'workflowEditor', identity: draftId, scope: navigationScope,
        activeId: props.view, assignmentWorkAvailable,
        phone: phoneNavigation, presented: hasPageCommands && !suitePage, phoneStepOpen, canvasCompanionAvailable: detailsPaneAvailable,
        selectPage, companion: { activeId: activeCompanions[0] ?? null, activeIds: activeCompanions, select: selectCompanion, close: closeCompanion } });
    const executeNavigation = useMountedScopeActionCommand(navigationScope);
    const selectNavigation = React.useCallback((id: string) => selectWorkflowNavigationItem(executeNavigation, navigation.model, id),
        [executeNavigation, navigation.model]);

    // Once every issue is repaired the readout goes quiet again.
    React.useEffect(() => {
        if (errorCount === 0) setIssuesRevealed(false);
    }, [errorCount]);

    // The workflow's place, read by a step's Workspace in its options and from its card's chip.
    const workSettings = useWorkflowWorkSettings(props.projectTarget, navigationScope);
    const stepPlace = React.useMemo<WorkflowStepPlace>(() => ({
        target: props.projectTarget,
        machineName: props.machineName,
        ...(props.projectMachines === undefined ? {} : { machines: props.projectMachines }),
        ...(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }),
        ...(props.approvals === undefined ? {} : { approvals: props.approvals }),
        workSettings,
        ...(props.executionTarget === undefined ? {} : { executionTarget: props.executionTarget }),
    }), [props.projectTarget, props.machineName, props.projectMachines, props.accountLifetime, props.approvals, props.executionTarget, workSettings]);

    // One inspector content for both subjects; only the subject and its
    // presentation differ (04 §5.2). Issues keep a group open only once the
    // page reveals them, so a pristine draft stays quiet.
    const inspectorBaseProps = React.useMemo(() => ({
        draftStore,
        workflowDefinitionId: props.currentWorkflowRef ?? undefined,
        readValidation,
        revealValidation: revealIssues,
        onChange,
        documentEditable,
        ...(props.inspectorGroupDisclosure === undefined ? {} : { groupDisclosure: props.inspectorGroupDisclosure }),
        ...(props.onChangeInspectorGroup === undefined ? {} : { onChangeGroupDisclosure: props.onChangeInspectorGroup }),
        ...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts }),
        ...(props.existingSessions === undefined ? {} : { existingSessions: props.existingSessions }),
        onSessionOptionsDemandChange: props.onSessionOptionsDemandChange,
        sessionOptionsStatus: props.sessionOptionsStatus,
        onRetrySessionOptions: props.onRetrySessionOptions,
        ...(sessionDrop === undefined ? {} : { bindExistingSession: sessionDrop.bind }),
        ...(props.executionTarget === undefined ? {} : { executionTarget: props.executionTarget }),
        ...(props.runAsTargets === undefined ? {} : { runAsTargets: props.runAsTargets }),
        // A step's Workspace picks a checkout of the workflow's place.
        place: stepPlace,
        ...(props.description === undefined ? {} : { description: props.description }),
        ...(props.onChangeDescription === undefined ? {} : { onChangeDescription: props.onChangeDescription }),
    }), [
        props.currentWorkflowRef,
        stepPlace,
        props.description,
        props.onChangeDescription,
        documentEditable,
        draftStore,
        readValidation,
        revealIssues,
        onChange,
        props.authoringFacts,
        props.existingSessions,
        props.onSessionOptionsDemandChange,
        props.sessionOptionsStatus,
        props.onRetrySessionOptions,
        sessionDrop,
        props.executionTarget,
        props.inspectorGroupDisclosure,
        props.onChangeInspectorGroup,
        props.runAsTargets,
    ]);
    const buildSettingsProps = React.useCallback((blockId: string): WorkflowEditorInspectorProps => ({
        ...inspectorBaseProps,
        subject: { kind: 'block', blockId },
        // The Step I/O overlay's Settings tab: label-left rows in a pane, the overlay's header naming the step.
        presentation: 'pane',
        openFields: props.documentPresentation?.step?.(blockId)?.openFields,
        ...(props.documentPresentation?.step?.(blockId)?.ownNew === 'whole' ? { documentEditable: true, withoutErrorBranch: true } : {}),
        testIDPrefix: `${testIDPrefix}-inspector`,
    }), [inspectorBaseProps, props.documentPresentation, testIDPrefix]);

    const closeSettingsPopover = React.useCallback(() => setSettingsPopover(null), []);
    // The one step opener (Plan D `UD4`): every block control and the canvas open the Step I/O overlay here. Step
    // options controls open its Settings tab; a step opened to edit opens its Step tab.
    const openInspector = React.useCallback((
        blockId: string,
        anchorRef: React.RefObject<View | null>,
        tab?: WorkflowStepIoTab,
    ) => {
        props.onCustomizeBlock(blockId);
        // Every block kind has Step options (04 §5.2): a step's, a leaf's or a container's.
        const block = findWorkflowBlock(readDraft(), blockId);
        if (block === null) return;
        // The overlay's Step tab holds the step's one live composer while it is open; the card shows its picture.
        setEditingBlockId((current) => current === blockId ? null : current);
        // A Code step's code is edited nowhere else, so its options open there.
        setSettingsPopover({ blockId, anchorRef, tab: tab ?? (block.kind === 'code' ? 'step' : 'settings') });
        // The step's pane takes the page's foot at full width, the column of Workflow settings or Live events included.
        setDetailsCompanion(null);
    }, [props.onCustomizeBlock, readDraft]);
    // The Canvas edits in place through the same opener: a step opens on its Step tab, a container on Settings.
    // Its Edit control is the map's own, so focus returns to the Canvas frame rather than to a List control.
    const canvasStepAnchorRef = React.useRef<View | null>(null);
    // A phone shows a step in place of the Canvas; closing it returns to the same spot.
    const canvasViewRef = React.useRef<ZoomableViewportPlace | null>(null);
    const openedDebugRun = React.useRef<string | null>(null);
    const debugRunId = props.debugRun?.runId;
    const debugBlockId = props.debugRun == null ? null : workflowEditorBlockIdForRunOccurrence(props.debugRun.fromOccurrencePath);
    React.useEffect(() => {
        if (debugRunId === undefined || debugBlockId === null || openedDebugRun.current === debugRunId) return;
        openedDebugRun.current = debugRunId;
        openInspector(debugBlockId, canvasStepAnchorRef, 'output');
    }, [debugRunId, debugBlockId, openInspector]);
    // A whole step opened (a phone's step card, a Canvas card, the overlay's previous and next) starts where it is written.
    const openStep = React.useCallback((blockId: string, anchorRef: React.RefObject<View | null>) => {
        const kind = findWorkflowBlock(readDraft(), blockId)?.kind;
        openInspector(blockId, anchorRef, workflowBlockHasStepTab(kind) ? 'step' : 'settings');
    }, [openInspector, readDraft]);
    const openCanvasStep = React.useCallback((target: WorkflowFlowEditTarget) => openStep(target.blockId, canvasStepAnchorRef), [openStep]);
    // The List repairs an issue on the step's own card; a map card has nothing to edit, so there it opens the step.
    const focusFirstIssue = React.useCallback(() => {
        if (commandFacts.blockingIssueSettingsPart !== null) {
            openSettingsDrawer(commandFacts.blockingIssueSettingsPart);
            return;
        }
        const blockId = blockingIssueBlockId;
        if (blockId === null) return;
        props.onSelectBlock(blockId);
        if (!detailsPaneAvailable || shownView === 'flow' || shownView === 'suite') openStep(blockId, canvasStepAnchorRef);
        else requestPromptFocus(blockId);
    }, [blockingIssueBlockId, commandFacts.blockingIssueSettingsPart, detailsPaneAvailable, openSettingsDrawer, openStep, props.onSelectBlock, requestPromptFocus, shownView]);
    // The List names every repair; from a suite's page that is its steps' editor.
    const openIssueList = React.useCallback(() => {
        if (suitePage) editSuiteSteps();
        props.onChangeView('steps');
    }, [editSuiteSteps, props.onChangeView, suitePage]);
    // The overlay's previous and next steps reopen it through the same opener, focus still returning to its first anchor.
    const openStepIoBlock = React.useCallback((blockId: string) => {
        if (settingsPopover !== null) openStep(blockId, settingsPopover.anchorRef);
    }, [openStep, settingsPopover]);

    // Undo and Redo are icon buttons: at the end of the chip line when wide (04 §4.1), at the document
    // foot on a phone. Only the commandless composition keeps the labelled pair.
    const historyActions = <WorkflowEditorHistoryActions testIDPrefix={testIDPrefix} history={props.history} />;

    // The mounted editor shares one inspected Run across Output, Canvas and in-place test results.
    // A read-only or built-in workflow reads on the same Canvas, its editing affordances off (plan D UD3).
    const canvasPage = shownView === 'flow';
    const desktopCanvasFullBleed = canvasPage && !phoneNavigation;
    const layoutActive = useLayoutPresentationActive();
    const canvasAvailable = hasPageCommands && !suitePage && !phoneStepOpen && (canvasPage || (detailsPaneAvailable && flowOpen));
    const canvasShown = layoutActive && canvasAvailable;
    const testRunId = props.testRunId ?? null;
    const explicitRunId = testRunId ?? props.debugRun?.runId ?? null;
    const repositoryCheckout = React.useMemo(() => readRepositoryWorkflowCheckout(props.repositoryWorkflowRef, props.repositoryBranch, props.projectTarget),
        [props.projectTarget, props.repositoryBranch, props.repositoryWorkflowRef]);
    const repositorySource = repositoryCheckout !== null;
    const latestRunDemanded = settingsPopoverShown || (canvasShown && (explicitRunId === null || repositorySource));
    // A pick belongs to the Workflow and to the test or debugged Run it was made beside, not to the page of recent Runs.
    const pickContext = JSON.stringify([props.testRunId ?? null, props.debugRun?.runId ?? null, repositoryCheckout ?? props.currentWorkflowRef ?? null]);
    const [pickedRun, setPickedRun] = React.useState<Readonly<{ runId: string; context: string }> | null>(null);
    const pickedRunId = pickedRun?.context === pickContext ? pickedRun.runId : null;
    const latestRunObserved = latestRunDemanded || pickedRunId !== null;
    const latestRunIds = React.useMemo(() => latestRunObserved && props.currentWorkflowRef ? [props.currentWorkflowRef] : NO_WORKFLOW_IDS,
        [props.currentWorkflowRef, latestRunObserved]);
    const latestRunSummary = useWorkflowLibrarySummaries(latestRunIds,
        { ...(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }), demanded: latestRunDemanded });
    const savedRuns = props.currentWorkflowRef ? latestRunSummary.summaries?.get(props.currentWorkflowRef) : undefined;
    const includeRepositoryRun = React.useCallback(({ summary }: WorkflowRunListRow) =>
        repositoryCheckout !== null && isRepositoryWorkflowRun(repositoryCheckout, summary), [repositoryCheckout]);
    const repositoryWindow = useWorkflowRunWindow(repositoryCheckout === null ? 'all' : repositoryWorkflowRunWindowId(repositoryCheckout), {
        ...(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }),
        enabled: repositorySource, demanded: latestRunObserved || suitePage, includeRow: includeRepositoryRun,
    });
    const repositoryRuns = React.useMemo(() => repositoryWindow.rows.flatMap(({ id, summary }) =>
        summary ? [{ ...summary, runId: id }] : []), [repositoryWindow.rows]);
    const sourceRuns = repositorySource ? repositoryRuns : savedRuns?.recent;
    const latestRunId = repositorySource ? repositoryRuns[0]?.runId ?? null : savedRuns?.lastRun?.runId ?? null;
    const runContinuation = (prefix: string) => {
        if (!repositorySource) return null;
        const failed = repositoryWindow.status === 'failed';
        if (!repositoryWindow.hasMore && !failed) return null;
        const loading = repositoryWindow.loadingMore;
        return <RoundButton size="small" display="secondary" disabled={loading}
            testID={`${prefix}-load-more-runs`}
            title={loading ? t('common.loading') : failed || repositoryWindow.loadMoreFailed ? t('workflows.retry') : t('automations.detail.loadMoreRuns')}
            onPress={() => { void (failed ? repositoryWindow.retry() : repositoryWindow.loadMore()); }} />;
    };
    const listedRunChoices = React.useMemo(() => {
        const choices: Array<{ id: string; title: string; subtitle?: string }> = [];
        if (props.testRunId != null) choices.push({ id: props.testRunId, title: t('workflows.testRun.title') });
        const debugRunId = props.debugRun?.runId;
        if (debugRunId != null && debugRunId !== props.testRunId) {
            choices.push({ id: debugRunId, title: t('workflows.run.debugRun.title') });
        }
        sourceRuns?.forEach((run, index) => {
            if (run.runId === debugRunId || run.runId === props.testRunId) return;
            choices.push({ id: run.runId,
                title: run.runId === latestRunId ? t('workflows.run.stepIo.lastRun')
                    : t('workflows.run.stepIo.earlierRun', { number: index + 1 }),
                subtitle: readWorkflowRunWorkStatusFacts(run).word,
            });
        });
        return choices;
    }, [latestRunId, props.debugRun?.runId, props.testRunId, sourceRuns]);
    const selectRun = React.useCallback((runId: string) => {
        setPickedRun({ runId, context: pickContext });
    }, [pickContext]);
    const stepIoRunId = pickedRunId ?? explicitRunId ?? latestRunId;
    const testRunSelected = testRunId !== null && testRunId === stepIoRunId;
    const testRun = useWorkflowEditorRun(testRunId, props.accountLifetime);
    const otherRun = useWorkflowEditorRun(
        !testRunSelected && (settingsPopoverShown || canvasShown || testRunId !== null) ? stepIoRunId : null,
        props.accountLifetime,
    );
    const inspectedRun = testRunSelected ? testRun : otherRun;
    // Newer Runs can push the picked one off the listed page. It has no place in that list any more, so its start names it.
    const pickedRunUnlisted = pickedRunId !== null && !listedRunChoices.some(run => run.id === pickedRunId);
    const unlistedRun = pickedRunUnlisted ? inspectedRun.run : undefined;
    const unlistedRunTitle = unlistedRun === undefined || unlistedRun.state === 'queued' ? t('workflows.run.title')
        : t('workflows.run.startedAt', { time: formatAsOfTime(Date.parse(unlistedRun.createdAt)) });
    const unlistedRunState = unlistedRun === undefined ? undefined : readWorkflowRunWorkStatusFacts(unlistedRun).word;
    const runChoices = React.useMemo(() => !pickedRunUnlisted || pickedRunId === null ? listedRunChoices
        : [...listedRunChoices, { id: pickedRunId, title: unlistedRunTitle, ...(unlistedRunState === undefined ? {} : { subtitle: unlistedRunState }) }],
    [listedRunChoices, pickedRunId, pickedRunUnlisted, unlistedRunState, unlistedRunTitle]);
    const inspectedRunTitle = runChoices.find(run => run.id === stepIoRunId)?.title
        ?? (stepIoRunId !== null && stepIoRunId === latestRunId ? t('workflows.run.stepIo.lastRun') : undefined);
    // Only the Home's own answer that this Run is gone or closed to the person ends the pick; a failed read can be retried.
    const readFailure = inspectedRun.history.failure;
    const pickedRunGone = pickedRunUnlisted && readFailure instanceof WorkflowActionError
        && (readFailure.code === 'run_not_found' || readFailure.code === 'run_access_denied');
    React.useEffect(() => {
        if (pickedRunGone) setPickedRun(null);
    }, [pickedRunGone]);
    const reviewTry = React.useMemo(() => {
        if (!props.reviewTestTrial || !props.testRunId || !props.testRunDefinition || props.testStepSource !== undefined) return null;
        const ids = props.reviewTestTrial.failedCheckBlockIds;
        return { id: props.testRunId, title: '', definition: props.testRunDefinition,
            decidedBy: new Set(ids), stepOf: new Map(ids.map(id => [id, id])) };
    }, [props.reviewTestTrial, props.testRunDefinition, props.testRunId, props.testStepSource]);
    const observedReviewTrial = useObservedReviewTestTrial({ tried: testRunSelected ? reviewTry : null,
        run: inspectedRun.run, history: inspectedRun.history, lifetime: inspectedRun.lifetime });
    const onReviewTestProven = props.onReviewTestProven;
    React.useEffect(() => {
        if (reviewTry && (observedReviewTrial?.outcome === 'passed' || observedReviewTrial?.outcome === 'failed' && observedReviewTrial.reachedCheck)) {
            onReviewTestProven?.(reviewTry.definition);
        }
    }, [observedReviewTrial, onReviewTestProven, reviewTry]);
    const [runBarHeight, setRunBarHeight] = React.useState(0);
    const shownRun = explicitRunId !== null && explicitRunId === stepIoRunId ? inspectedRun.run : undefined;
    const unreachedLabel = shownRun === undefined || !isTerminalWorkflowRunState(shownRun.state) ? undefined
        : workflowUnreachedStepLabel(shownRun.state, { historyComplete: !inspectedRun.history.pending && inspectedRun.history.failure === null });
    // A test that still runs, or a debugged Run until Exit, is what the Canvas draws: no places to add between its steps.
    const onlyRun = shownRun !== undefined && (stepIoRunId === props.debugRun?.runId || !isTerminalWorkflowRunState(shownRun.state));
    const canvasRunShown = React.useMemo(() => shownRun === undefined ? undefined
        : { ...(unreachedLabel === undefined ? {} : { unreachedLabel }), ...(onlyRun ? { onlyRun: true as const } : {}) },
    [shownRun === undefined, onlyRun, unreachedLabel]);
    const inspectedLifetime = inspectedRun.lifetime;
    const { attempt: runReadAttempt, retry: rereadRun, reportFailure: reportRunReadFailure } = inspectedRun.history;
    // A step that waits for a person is answered where it is drawn: on its Canvas card and under its phone card.
    const renderStepAnswer = React.useMemo(() => inspectedLifetime === null || stepIoRunId === null ? undefined
        : (invocationId: string, itemLabel: string | undefined) => <WorkflowStepAnswer key={invocationId} runId={stepIoRunId} invocationId={invocationId}
            lifetime={inspectedLifetime} history={{ attempt: runReadAttempt, retry: rereadRun, reportFailure: reportRunReadFailure }} itemLabel={itemLabel} />,
    [stepIoRunId, inspectedLifetime, reportRunReadFailure, rereadRun, runReadAttempt]);
    const { run: testRunSummary, detail: testRunDetail, lifetime: testRunLifetime } = testRun;
    const testRunBar = testRunSummary === undefined || testRunLifetime === null
        || (!testRunSelected && isTerminalWorkflowRunState(testRunSummary.state)) ? null : (
        <WorkflowTestRunBar key={testRunSummary.id} testID={`${testIDPrefix}-test-run-bar`} run={testRunSummary}
            canEdit={testRunDetail?.callerAccess.canEdit === true} accountLifetime={testRunLifetime}
            floats={desktopCanvasFullBleed} definition={testRunDetail?.definition ?? null}
            frozenChildren={testRunDetail?.acceptedContext?.frozenChildren}
            onOpenRun={() => router.pushRetainingCurrent(createWorkflowRunRoute(testRunSummary.id, testRunLifetime.scope.serverId) as never)} />
    );
    // The shown Run's bar floats over the wide Canvas and names the Run, so the zoom need not (lab `run-running`, `run-debug`).
    const debugNoticeFloats = desktopCanvasFullBleed && props.debugRun != null && props.reviewNotice != null;
    const pageNotice = props.debugRun == null || props.reviewNotice == null ? props.reviewNotice : <View style={styles.runBarOnPage}>{props.reviewNotice}</View>;
    const runBarFloats = desktopCanvasFullBleed && testRunBar !== null || debugNoticeFloats;
    const runDefinition = inspectedRun.detail?.definition ?? (testRunSelected ? props.testRunDefinition ?? null : null);
    const testRunPresentation = useWorkflowTestRunPresentation({ runId: testRunSelected && !stepsHidden ? stepIoRunId : null,
        definition: runDefinition, editable: documentEditable,
        history: inspectedRun.history, lifetime: inspectedRun.lifetime, renderAnswer: renderStepAnswer });
    const documentPresentation = testRunSelected ? testRunPresentation : props.documentPresentation;
    const stepIoRunSlots = settingsPopover === null ? null : props.documentPresentation?.step?.(settingsPopover.blockId) ?? null;
    const stepIoEditable = documentEditable || stepIoRunSlots?.ownNew === 'whole';
    const pinWorkflowId = props.pinWorkflowId ?? props.currentWorkflowRef;
    const stepIoPinScope = React.useMemo(() => pinWorkflowId && navigationScope
        ? { scope: navigationScope, workflowId: pinWorkflowId } : null, [navigationScope, pinWorkflowId]);
    const stepIoValueContext = React.useMemo(() => props.triggerEvents === undefined ? undefined : { triggerEvents: props.triggerEvents }, [props.triggerEvents]);
    const recordingProject = props.projectTarget && isWorkflowProjectTarget(props.projectTarget) && !projectUnresolved ? props.projectTarget : null;
    const stepLayerTopInsetPx = !phoneNavigation && hasPageCommands && !suitePage ? bandBottomPx : 0;
    const cancelRecording = React.useCallback(() => setRecordingFrom(null), []);
    const settingsPopoverNode = settingsPopover === null || !settingsPopoverShown ? null
        : recordingShown && recordingProject !== null && props.accountLifetime ? (<>
        {/* The browser's and the device's Back leave it as Cancel does. */}
        <RouteRemovalStepConsumer active keepsPage consume={() => { leaveRecordingRef.current?.(); return true; }} />
        <WorkflowRecordFromHere
            draftStore={draftStore}
            blockId={settingsPopover.blockId}
            project={recordingProject}
            lifetime={props.accountLifetime}
            compact={!detailsPaneAvailable}
            topInsetPx={stepLayerTopInsetPx}
            onChange={onChange}
            onCancel={cancelRecording}
            onKept={() => { setRecordingFrom(null); closeSettingsPopover(); }}
            leaveRef={leaveRecordingRef}
            testID={`${testIDPrefix}-recording`}
        />
    </>) : settingsBlockKind === null ? null : (<>
        {/* A phone's step is a page of its own: the browser's and the device's Back close it as its Back line does. */}
        <RouteRemovalStepConsumer active={!detailsPaneAvailable} keepsPage
            consume={() => { closeSettingsPopover(); return true; }} />
        <WorkflowStepIoOverlay
            // One overlay per step: opening another starts its tabs and pushed pages fresh.
            key={settingsPopover.blockId}
            draftStore={draftStore}
            {...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts })}
            blockId={settingsPopover.blockId}
            initialTab={settingsPopover.tab}
            openRequest={settingsPopover}
            expansion={{ expanded: stepIoExpanded, onChange: setStepIoExpanded }}
            onChange={onChange}
            {...(props.onCommitChange === undefined ? {} : { onCommitChange: props.onCommitChange })}
            onInsertPromptValue={composerCustody.insertPromptValue}
            editable={stepIoEditable}
            {...(stepIoEditable && revealIssues && settingsBlockKind === 'code' ? {
                readInputIssues: (draft: WorkflowEditorDraft) => collectWorkflowFieldIssueTexts(
                    workflowIssuesForBlock(readValidation(draft), settingsPopover.blockId, draft), draft),
            } : {})}
            {...(stepIoRunSlots?.openFields === undefined ? {} : { stepNote: stepIoRunSlots.state })}
            outputNote={props.documentPresentation?.outputNote}
            stepActions={stepIoRunSlots?.actions}
            compact={!detailsPaneAvailable}
            anchorRef={settingsPopover.anchorRef}
            renderStepTab={workflowStepIoEditorTab(settingsBlockKind, {
                draftStore,
                blockId: settingsPopover.blockId,
                onChange,
                ...(props.onCommitChange === undefined ? {} : { onCommitChange: props.onCommitChange }),
                readValidation,
                revealIssues,
                composerCustody,
                composerScope: props.composerScope,
                readInspector: () => buildSettingsProps(settingsPopover.blockId),
                projectTarget: props.projectTarget,
                machineLabel: props.machineName,
                ...(props.resolveActionFieldOptions === undefined ? {} : { resolveActionFieldOptions: props.resolveActionFieldOptions }),
                editable: stepIoEditable,
                openFields: stepIoRunSlots?.openFields,
                openEngines: stepIoRunSlots?.openEngines,
                heldReferencesOnly: stepIoRunSlots?.ownNew === 'openFields',
                testIDPrefix: `${testIDPrefix}-step-io`,
            })}
            settings={({ onShowResult }) => (
                <WorkflowEditorInspector
                    {...buildSettingsProps(settingsPopover.blockId)}
                    onDone={closeSettingsPopover}
                    onShowResult={onShowResult}
                    onOpenBlock={openStepIoBlock}
                />
            )}
            {...(stepIoValueContext === undefined ? {} : { valueContext: stepIoValueContext })}
            runId={stepIoRunId}
            runChoices={runChoices}
            runContinuation={runContinuation(`${testIDPrefix}-step-io`)}
            runSelectionIncomplete={repositorySource && (repositoryWindow.status !== 'loaded' || repositoryWindow.hasMore)}
            onSelectRun={selectRun}
            runDefinition={runDefinition}
            runDetail={inspectedRun.detail ?? null}
            runLifetime={inspectedRun.lifetime}
            runHistory={inspectedRun.history}
            debugCut={props.debugRun?.runId === stepIoRunId ? props.debugRun ?? null : null}
            {...(props.onSelectDebugOccurrence === undefined ? {} : { onSelectDebugOccurrence: props.onSelectDebugOccurrence })}
            debugRerun={props.debugRerun ?? null}
            canSeedRun={props.currentWorkflowRef != null && (testRunSelected || props.debugRun?.runId === stepIoRunId
                || inspectedRun.detail?.run.sourceArtifactId === props.currentWorkflowRef)}
            useRecordedEventForTest={props.repositoryWorkflowRef != null}
            testStepSource={testRunSelected ? props.testStepSource : undefined}
            pinScope={stepIoPinScope}
            {...(props.onTestStep === undefined ? {} : { onTestStep: props.onTestStep })}
            testStepPending={props.testStepPending === true}
            {...(documentEditable && props.accountLifetime ? { recordFromHere: { hasProject: recordingProject !== null, onRecord: setRecordingFrom } } : {})}
            onClose={closeSettingsPopover}
            onOpenBlock={openStepIoBlock}
            blockEdits={!documentEditable ? undefined : { readDraft, onChange, onSelect: props.onSelectBlock,
                ...(props.onBlockRemoved === undefined ? {} : { onBlockRemoved: props.onBlockRemoved }) }}
            onCopyBlockYaml={copyBlockYaml}
            testIDPrefix={testIDPrefix}
        />
    </>);
    // Over the foot of the page the open step leaves the rest of it in use; otherwise it takes the page's place.
    const stepCoversPage = settingsPopoverShown && (recordingShown || stepIoExpanded || !detailsPaneAvailable);
    // The open step keeps its mark while another part of the page is pressed.
    const openBlockId = settingsPopoverShown && !recordingShown ? settingsPopover?.blockId ?? null : null;
    const markedBlockId = openBlockId ?? props.selectedBlockId;
    // While a step is open, the List shows the one pressed in the same pane, where its one live composer is.
    const requestEditBlock = useEventCallback((blockId: string) => {
        if (settingsPopover !== null && openBlockId !== null) openInspector(blockId, settingsPopover.anchorRef, 'step');
        else setEditingBlockId(blockId);
    });
    const selectListBlock = useEventCallback((blockId: string | null) => {
        props.onSelectBlock(blockId);
        if (blockId !== null && openBlockId !== null && blockId !== openBlockId) openStepIoBlock(blockId);
    });

    const listPresented = !hasPageCommands || !stepsHidden;
    // The workflow's Result: the spine's last node at the document's foot (round 1116).
    const resultFoot = React.useMemo(() => (
        <WorkflowResultFoot draftStore={draftStore} onChange={onChange} editable={documentEditable} decides={props.resultDecides ?? null}
            onOpenWorkflowSettings={hasPageCommands ? openReportSettings : undefined} presented={listPresented} testIDPrefix={testIDPrefix} />
    ), [documentEditable, draftStore, hasPageCommands, listPresented, onChange, openReportSettings, props.resultDecides, testIDPrefix]);
    const blockListProps = React.useMemo(() => ({
            onCopyBlockYaml: copyBlockYaml,
            draftStore,
            readValidation,
            highlightedBlockIds: props.highlightedBlockIds,
            openBlockId,
            list: { kind: 'root' as const },
            depth: 0,
            selectedBlockId: markedBlockId,
            composerScope: props.composerScope,
            composerCustody,
            onChange,
            onSelect: selectListBlock,
            onBlockRemoved: props.onBlockRemoved,
            onCustomize: openInspector,
            onCommitChange: props.onCommitChange,
            onUseExample: documentEditable ? useExample : undefined,
            registerPromptRef,
            requestPromptFocus,
            editingBlockId,
            onRequestEditBlock: requestEditBlock,
            ...(documentPresentation === undefined ? {} : { presentation: documentPresentation }),
            // The page's commands own when issues speak; a composition without
            // them (the Automation wrapper) keeps its incumbent always-on text.
            revealIssues,
            ...(props.resolveActionFieldOptions === undefined ? {} : { resolveActionFieldOptions: props.resolveActionFieldOptions }),
            ...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts }),
            ...(sessionDrop === undefined ? {} : { sessionDrop }),
            ...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef }),
            stepPlace,
            testIDPrefix,
    }) satisfies React.ComponentProps<typeof WorkflowEditorBlockList>, [
        composerCustody,
        copyBlockYaml,
        draftStore,
        editingBlockId,
        onChange,
        openInspector,
        props.authoringFacts,
        props.composerScope,
        props.currentWorkflowRef,
        documentPresentation,
        props.highlightedBlockIds,
        props.onCommitChange,
        props.onBlockRemoved,
        selectListBlock,
        props.resolveActionFieldOptions,
        markedBlockId,
        openBlockId,
        requestEditBlock,
        readValidation,
        registerPromptRef,
        requestPromptFocus,
        revealIssues,
        sessionDrop,
        stepPlace,
        testIDPrefix,
        documentEditable,
        useExample,
    ]);
    const blockList = <WorkflowEditorBlockList {...blockListProps} presented={listPresented} rootFoot={resultFoot} rootAddRow
        {...(!detailsPaneAvailable ? { onOpenStep: openStep } : {})} />;

    // The Sentence view (round 1116c): the same draft, triggers, Where, step cards and Result owners.
    const sentenceContent = shownView !== 'sentence' ? null : (
        <WorkflowDocumentGridContext.Provider value={phoneNavigation ? 'compact' : 'wide'}>
            <WorkflowSentenceView
                draftStore={draftStore}
                onChange={onChange}
                documentEditable={documentEditable}
                selectedBlockId={props.selectedBlockId}
                onSelectBlock={props.onSelectBlock}
                requestPromptFocus={requestPromptFocus}
                onOpenNestedStep={openStep}
                onOpenWorkflowSettings={hasPageCommands ? openReportSettings : undefined}
                {...(props.triggersSentence === undefined ? {} : { whenClause: props.triggersSentence })}
                place={{
                    target: props.projectTarget,
                    machineName: props.machineName,
                    ...(props.projectMachines === undefined ? {} : { machines: props.projectMachines }),
                    ...(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }),
                    ...(documentEditable && props.onChangeProjectTarget !== undefined ? { onChange: props.onChangeProjectTarget } : {}),
                }}
                composerScope={props.composerScope}
                {...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef })}
                // The one card reads as the lab's sentence card at every width: its number on the heading line,
                // the card the column's full width (the document's compact grid).
                renderStepCard={(blockId) => (
                    <WorkflowDocumentGridContext.Provider value="compact">
                        <WorkflowEditorBlockList {...blockListProps} onlyBlockId={blockId} />
                    </WorkflowDocumentGridContext.Provider>
                )}
                renderOptionsCard={() => <WorkflowHowAndWhereCard {...howAndWhereCardProps} gutter={false} />}
                testIDPrefix={testIDPrefix}
            />
        </WorkflowDocumentGridContext.Provider>
    );

    // The Canvas reads the same triggers, Result and inspected Run as the List and the step overlay.
    const canvasResult = canvasShown ? (
        <WorkflowResultFoot draftStore={draftStore} onChange={onChange} editable={documentEditable} decides={props.resultDecides ?? null}
            presentation="canvas" onOpenWorkflowSettings={hasPageCommands ? openReportSettings : undefined} presented={!stepCoversPage} testIDPrefix={`${testIDPrefix}-canvas`} />
    ) : null;
    const flowContent = canvasShown ? (
        <WorkflowEditorFlowContent draftStore={draftStore}
            repositoryProject={props.repositoryWorkflowRef === undefined ? null : props.projectTarget}
            calledFileProblemSaid={props.calledFileProblemSaid} readValidation={readValidation} presented={!stepCoversPage}
            testIDPrefix={testIDPrefix}
            selectedBlockId={markedBlockId} documentEditable={documentEditable} onSelectBlock={props.onSelectBlock}
            onOpenStep={openCanvasStep}
            revealIssues={revealIssues}
            canvas={{
                openBlockId,
                onChange,
                onCopyBlockYaml: copyBlockYaml,
                ...(props.onCommitChange === undefined ? {} : { onCommitChange: props.onCommitChange }),
                ...(props.composerScope === undefined ? {} : { composerScope: props.composerScope }),
                ...(props.currentWorkflowRef === undefined ? {} : { currentWorkflowRef: props.currentWorkflowRef }),
                ...(props.highlightedBlockIds === undefined ? {} : { highlightedBlockIds: props.highlightedBlockIds }),
                ...(props.authoringFacts === undefined ? {} : { authoringFacts: props.authoringFacts }),
                triggers: props.triggersSentence == null ? null : <WorkflowCanvasTriggerChips>{props.triggersSentence}</WorkflowCanvasTriggerChips>,
                onOpenSettings: openSettingsDrawer,
                editable: documentEditable,
                ...(props.documentPresentation?.step === undefined ? {} : { readStepSlots: props.documentPresentation.step }),
                ...(props.documentPresentation?.add === undefined ? {} : { add: props.documentPresentation.add }),
                ...(props.documentPresentation?.move === undefined ? {} : { move: props.documentPresentation.move }),
                touchViewport: phoneNavigation,
                keptView: canvasViewRef,
                ...(props.onBlockRemoved === undefined ? {} : { onBlockRemoved: props.onBlockRemoved }),
                result: canvasResult,
                runId: stepIoRunId,
                runContinuation: runContinuation(`${testIDPrefix}-flow`),
                ...(inspectedRunTitle === undefined || (runBarFloats && (testRunSelected || stepIoRunId === props.debugRun?.runId)) ? {} : { runTitle: inspectedRunTitle }),
                ...(canvasRunShown === undefined ? {} : { runShown: canvasRunShown }),
                topInsetPx: runBarFloats ? runBarHeight : 0,
                runDefinition,
                runFrozenChildren: inspectedRun.detail?.acceptedContext?.frozenChildren,
                runAccountLifetime: inspectedRun.lifetime ?? undefined,
                runHistory: { retryAttempt: inspectedRun.history.attempt, reportFailure: inspectedRun.history.reportFailure },
                renderStepAnswer,
                dragScope: props.sessionBindingScope ?? null,
            }} />
    ) : null;

    const duplicateButton = props.onDuplicate === undefined ? null : (
        <RoundButton testID={`${testIDPrefix}-duplicate`} display="secondary"
            title={t('common.duplicate')} onPress={props.onDuplicate} />
    );
    // Wide editors with page commands draw the tool band (lab workflow-canvas-v2 `wc-eh`); phones keep the page header.
    const toolBand = !phoneNavigation && hasPageCommands && !suitePage;
    // A single repair can lead directly to its step. Several repairs lead to the List that names them.
    const onlyIssueText = errorCount === 1
        ? joinWorkflowMeta([commandFacts.blockingIssueStepName, commandFacts.blockingIssueText ?? undefined]) : null;
    const validityNode = !issuesRevealed || errorCount === 0
        || (canvasShown && errorCount === 1 && commandFacts.blockingIssueNeedsDefaultAgent) ? null : (
        <WorkflowStatusReadout testID={`${testIDPrefix}-validity`} link={errorCount > 1 || toolBand}
            text={onlyIssueText !== null && !toolBand ? onlyIssueText : t('workflows.page.issuesToFix', { count: errorCount, saveBlocked: onSave !== undefined && commandFacts.saveBlockedReason !== null })}
            onPress={errorCount === 1 ? focusFirstIssue : openIssueList} />
    );
    // The wide band says what to fix on the line under it, where it has room whatever stands in the band.
    const fixUnderBand = toolBand && props.onDuplicate === undefined ? validityNode : null;
    // A phone and a suite's page have no line under a band, so their save line itself says a name is missing.
    const saveReadout = (phoneNavigation || !toolBand) && nameRequiredReason !== null ? (
        <WorkflowStatusReadout testID={`${testIDPrefix}-name-required`} text={suitePage ? t('workflowSuites.page.name') : nameRequiredReason} onPress={() => nameInputRef.current?.focus()} />
    ) : fixUnderBand === null ? validityNode : null;
    // Run now is the page's one primary and Save is the status line's own action (07 §3 "One primary per view",
    // lab `editor-E1`), at every width. A phone has no bar of its own: the shell's tab bar keeps the bottom (owner 25).
    const saveStatusNode = props.onDuplicate !== undefined ? null : (
        <WorkflowEditorSaveStatus
            draftStore={draftStore}
            localDescription={props.description}
            readout={saveReadout}
            state={props.saveConflict && props.saveStatus?.kind !== 'checkingAutomations'
                ? { kind: 'conflict', conflict: props.saveConflict } : (props.saveStatus ?? { kind: 'notSaved' })}
            {...(onSave === undefined || createsSuite ? {} : { onSave: submitSave })}
            {...(props.onChangeProjectTarget === undefined ? {} : { onChooseWhere: revealWhere })}
            {...(props.history === undefined ? {} : { onUndo: props.history.undo })}
            onSaveAsCopy={props.onSaveAsCopy ?? (() => {})}
            testIDPrefix={testIDPrefix}
            hideReason={toolBand}
            alignStart={phoneNavigation || toolBand}
        />
    );

    const backToRun = props.onBackToRun === undefined ? null : (
        <HappierPressable
            testID={`${testIDPrefix}-back-to-run`}
            accessibilityRole="button"
            accessibilityLabel={t('workflows.page.backToRun')}
            onPress={props.onBackToRun}
            style={(state) => [styles.action, state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
        >
            <Text style={styles.actionLabel}>{t('workflows.page.backToRun')}</Text>
        </HappierPressable>
    );
    // Beside an open pane, or in a pane too narrow for the band's one row (`useWorkflowBandFold`: the Workflows column
    // open at 1024), the header compacts (lab `editor-L1`/`L2`): Edit with an agent keeps its
    // place as its icon, so the title, its actions and the one primary stay on one line.
    // Over the Canvas the settings float and take no room from the header, so it keeps its words (lab io-wfset).
    const headerCompact = !phoneNavigation && ((settingsOpen && !desktopCanvasFullBleed) || flowOpen || bandFold.fold !== 'full');
    // Too narrow for the commands as icons as well, the band folds into two: the views with Undo and Redo take the page's tab row
    // under it, and Test run waits in `⋯` as on a phone. No name is cut, whatever the language.
    const bandFolded = toolBand && (bandFold.fold === 'folded' || bandFold.fold === 'narrow');
    const testRunBeside = toolBand && !bandFolded;
    // It stands beside Run now as long as the title keeps its least width.
    const switchBeside = toolBand && bandFold.fold !== 'narrow';
    const testRunPending = props.testRunPending ?? runPending;
    // A phone's bar holds one primary: Undo and Redo lead "…", so an edit never pushes Run now out of it (FINAL-1211).
    const phoneHistory = phoneNavigation && hasPageCommands ? props.history : undefined;
    const { canUndo, canRedo } = useWorkflowEditorHistoryAvailability(phoneHistory);
    const { ownSwitch } = props;
    const switchTitle = t(ownSwitch?.off ? 'workflows.page.goOn' : 'workflows.page.pause');
    const pageMenuActions: readonly PageHeaderMenuAction[] = [
        ...(ownSwitch === undefined || switchBeside || (phoneNavigation && assignmentWorkAvailable) ? [] : [{ id: 'switch', title: switchTitle,
            testID: `${testIDPrefix}-switch`, disabled: ownSwitch.pending, onSelect: ownSwitch.change }]),
        ...(!phoneNavigation || ownSwitch === undefined || !assignmentWorkAvailable || onRunNow === undefined ? [] : [{ id: 'run-now',
            title: t('workflows.editor.runNow'), testID: `${testIDPrefix}-run-now`, disabled: runUnavailable, onSelect: submitRun }]),
        ...(phoneHistory === undefined ? [] : [
            { id: 'undo', title: t('workflows.editor.undo'), testID: `${testIDPrefix}-undo`, category: 'history', disabled: !canUndo, onSelect: phoneHistory.undo },
            { id: 'redo', title: t('workflows.editor.redo'), testID: `${testIDPrefix}-redo`, category: 'history', disabled: !canRedo, onSelect: phoneHistory.redo },
        ]),
        // The wide band has Runs beside Edit with an agent; elsewhere `⋯` opens them.
        ...(runsOf === null || toolBand || assignmentWorkAvailable ? [] : [{ id: 'runs', title: t('workflows.tabs.runs'), testID: `${testIDPrefix}-runs`, onSelect: openRuns }]),
        // On a phone Test run is an occasional check in `⋯`, its launcher anchored to that menu. The wide band
        // draws it as the bordered secondary beside Run now (lab `wc-eh`).
        ...(props.onTestRun !== undefined && !testRunBeside ? [{ id: 'test-run', title: t('workflows.testRun.title'),
            testID: `${testIDPrefix}-test-run`, disabled: testRunPending === true,
            onSelect: props.onTestRun }] : []),
        ...(onRunNow !== undefined && runsTests && !createsSuite ? [{ id: 'choose-tests', title: t('workflows.start.tests.choose'),
            testID: `${testIDPrefix}-choose-tests`, disabled: runUnavailable, onSelect: () => requestRun(true) }] : []),
        ...(suitePage ? [{ id: 'edit-steps', title: t('workflowSuites.page.editSteps'), testID: `${testIDPrefix}-edit-steps`, onSelect: editSuiteSteps }]
            // Wide, the way back stands in the band.
            : editsSuiteSteps && !toolBand ? [{ id: 'suite-page', title: t('workflowSuites.page.suitePage'), testID: `${testIDPrefix}-suite-page`, onSelect: backToSuitePage }] : []),
        // Workflow settings: the transient drawer (a sheet on a phone), closed with Esc.
        { id: 'workflow-settings', title: t('workflows.run.stepIo.workflowSettings'), testID: `${testIDPrefix}-workflow-settings`,
            onSelect: () => {
                setSettingsReveal(null);
                if (shownCompanion !== 'settings') setSettingsPopover(null);
                setDetailsCompanion((current) => current === 'settings' ? null : 'settings');
            } },
        // Folded, the tab row's own More holds these.
        ...(toolBand && !bandFolded ? [
            ...navigation.placements.overflow.map(item => ({
                id: `view:${item.id}`, title: item.title, disabled: Boolean(item.disabledReason),
                checked: navigation.model.activeId === item.id, onSelect: async () => { await selectNavigation(item.id); },
            })),
            { id: 'customize-views', title: t('navigationPlacement.customizeTabs'),
                onSelect: () => openWorkflowNavigationCustomizer(navigation.model) },
        ] : []),
        ...(props.menuActions ?? []),
    ];
    const pageMenu = pageMenuActions.length === 0 ? null : props.onTestRun === undefined || testRunBeside ? (
        <PageHeaderMenu testID={`${testIDPrefix}-menu`} actions={pageMenuActions} />
    ) : (
        <View ref={props.testRunAnchorRef} collapsable={false}>
            <PageHeaderMenu testID={`${testIDPrefix}-menu`} actions={pageMenuActions} />
        </View>
    );
    const menu = backToRun === null ? pageMenu : <>{backToRun}{pageMenu}</>;
    const runNowButton = createsSuite ? (
        <RoundButton testID={`${testIDPrefix}-save`} title={t('workflowSuites.page.create')} shortcutCommandId="workflow.save"
            loading={savePending === true} preserveFocusOnPress onPress={submitSave} />
    ) : props.runNowAction ?? (onRunNow === undefined ? null : (
        <View ref={props.runNowAnchorRef} collapsable={false}>
        <RoundButton
            testID={`${testIDPrefix}-run-now`}
            title={t('workflows.editor.runNow')}
            accessibilityLabel={t('workflows.editor.runNow')}
            {...(runReason === null ? {} : { accessibilityHint: runReason })}
            disabled={runUnavailable}
            leading={<Icon name="play" size={14} color={theme.colors.button.primary.tint} />}
            /* In the band the key reads in Run now's tooltip and held-key hint, as the band's other commands do (lab `wc-eh`). */
            {...(runKeyHint === undefined || toolBand ? {} : { trailing: <Text style={styles.keyHint}>{runKeyHint}</Text> })}
            shortcutCommandId="workflow.run"
            preserveFocusOnPress
            onPress={submitRun}
        />
        </View>
    ));

    // On a phone a suite's Run is the bar at the bottom (lab `qsuite`), so the navigation bar draws none.
    const suiteRunBar = suitePage && phoneNavigation && runNowButton !== null;
    // A phone's bar has room for one: where issues start it by themselves that is Pause, and Run now waits in `⋯`.
    const phoneRunNowAction = phoneNavigation && hasPageCommands && ownSwitch !== undefined && assignmentWorkAvailable ? {
        title: switchTitle, onPress: ownSwitch.change, disabled: ownSwitch.pending, testID: `${testIDPrefix}-switch`,
        presentation: 'secondary' as const,
    } : phoneNavigation && !suiteRunBar && hasPageCommands && onRunNow !== undefined && props.runNowAction === undefined ? {
        title: t('workflows.editor.runNow'), onPress: submitRun, disabled: runUnavailable, testID: `${testIDPrefix}-run-now`,
        preserveFocusOnPress: true,
    } : undefined;
    const phonePageControls = phoneNavigation && (props.runNowAction !== undefined && !suiteRunBar || duplicateButton !== null)
        ? <>{duplicateButton}{suiteRunBar ? null : props.runNowAction ?? null}</> : null;

    const validationPublisher = props.onValidationChange === undefined ? null : (
        <WorkflowEditorValidationPublisher draftStore={draftStore} readValidation={readLocalValidation} onValidationChange={props.onValidationChange} />
    );
    const nameEditable = props.showNameField !== false && documentEditable;
    // Where issues start it by themselves, a phone's Work and Runs say that in the one line under the name: a Workflow
    // that rests saved adds no second line there.
    const restsSaved = phoneNavigation && ownSwitch !== undefined && assignmentWorkAvailable && Boolean(props.triggersSummary)
        && (shownView === 'work' || navigation.model.activeId === 'runs') && saveReadout === null
        && !props.saveConflict && props.saveStatus?.kind === 'saved' && props.saveStatus.discarded !== true;
    // The save line (or, without one, what to fix). Without a Run now beside it, run review opens below it.
    const headerStatus = restsSaved || (saveStatusNode ?? validityNode) === null ? null : (
        <View ref={props.runNowPlacementRef} collapsable={false}>
            {saveStatusNode ?? validityNode}
        </View>
    );
    // A phone held sideways has no height for the page's head above the Canvas. Save joins the views' row; the name and
    // the owner wait on the List and upright, and come back here when a save asks for the name.
    const canvasAlone = canvasPage && phoneNavigation && windowSize.width > windowSize.height && documentEditable
        && hasPageCommands && phonePageControls === null && props.onBackToRun === undefined
        && nameRequiredReason === null;
    const place = useWorkflowPlace({ target: props.projectTarget, machineName: props.machineName });
    const placeProject = place.code === null ? null : place.code.kind === 'directory' ? inferProjectTitleFromPath(place.code.value) : place.code.label;
    // A phone says the same place under the name that the wide band does.
    // Where issues start it by themselves, that is what its line says; where it runs stands on the List's own card.
    const startsLine = ownSwitch === undefined || !assignmentWorkAvailable || !props.triggersSummary ? null
        : ownSwitch.off ? t('workflows.page.paused') : t('workflows.page.onWhen', { when: lowerTriggerSentenceStart(props.triggersSummary) });
    const phonePlaceFacts = !phoneNavigation || !hasPageCommands || suitePage ? [] : startsLine !== null ? [{ key: 'starts', text: startsLine, testID: `${testIDPrefix}-starts` }] : [
        ...(placeProject === null ? [] : [{ key: 'project', text: placeProject, testID: `${testIDPrefix}-place-project` }]),
        ...(place.machineName === null ? [] : [{ key: 'machine', text: place.machineName, testID: `${testIDPrefix}-place-machine` }]),
    ];
    const bandFacts: readonly PaneHeaderLineSegment[] = !toolBand ? [] : startsLine !== null ? [startsLine] : [
        ...(placeProject === null ? [] : [placeProject]),
        ...(place.machineName === null ? [] : [{ text: place.machineName, shrink: true as const }]),
        // The band names the computer itself, so a host's own fact doesn't say it again.
        ...(props.headerMeta ?? []).filter((fact) => fact.text !== place.machineName).map((fact): PaneHeaderLineSegment => fact.pending
            ? { text: fact.text, pending: true } : fact.onPress === undefined || fact.icon === undefined ? fact.text
                : { text: fact.text, icon: fact.icon, onPress: fact.onPress, accessibilityLabel: fact.accessibilityLabel, testID: fact.testID, shrink: true }),
    ];
    // A read-only page tells its facts in its summary line; one that leads somewhere stays a link of its own.
    const readOnlyLinks = props.headerMeta?.filter((fact) => fact.pending === true || fact.onPress !== undefined);
    const testRunButton = props.onTestRun === undefined ? null : (
        <View ref={props.testRunAnchorRef} collapsable={false}>
            <RoundButton testID={`${testIDPrefix}-test-run`} display="secondary" title={t('workflows.testRun.title')}
                leading={<Icon name="flask" size={ICON_SIZE.sm} color={theme.colors.text.primary} />}
                disabled={testRunPending === true} onPress={props.onTestRun} />
        </View>
    );
    // A Workflow changed elsewhere, or saved without its trigger, says so in sentences with their own answers, which the
    // band's one facts line can't hold: the whole status stands under the band.
    const standsUnderBand = saveStatusNode !== null && (Boolean(props.saveConflict) || props.saveStatus?.kind === 'failed'
        && (props.saveStatus.workflowSaved === true || props.saveStatus.recovery !== undefined));
    const band = !toolBand ? null : {
        facts: bandFacts,
        onTitleLayout: bandFold.onTitleLayout,
        status: standsUnderBand ? null : headerStatus,
        outcome: standsUnderBand ? headerStatus : null,
        fix: props.saveConflict ? null : fixUnderBand,
        // The band has one facts line: a save that failed, that needs a name first or has one thing to fix, says why under
        // the band, never as a second line inside it.
        reason: props.saveConflict ? null : nameRequiredReason ?? (validityNode === null ? null : onlyIssueText)
            ?? (saveStatusNode !== null && ((props.saveStatus?.kind === 'failed' && props.saveStatus.workflowSaved !== true) || props.saveStatus?.kind === 'saved')
                ? props.saveStatus.reason ?? null : null),
        // The view switch takes the band's free room and stands against the commands (lab `wc-eh`).
        views: bandFolded ? null : (
            <View testID={`${testIDPrefix}-band-room`} style={styles.bandViewsRoom} onLayout={bandFold.onRoomLayout}>
                <View testID={`${testIDPrefix}-band-views`} style={styles.bandViews} onLayout={bandFold.onViewsLayout}>
                    <WorkflowPageNavigation navigation={navigation} phone={false} onSelect={selectNavigation}
                        presentation="band" testIDPrefix={`${testIDPrefix}-view`} />
                </View>
            </View>
        ),
        // The band is the editor page's header: its buttons stand at the page control height, as `PageHeader`'s do.
        actions: (
            <RoundButtonSizeScope size="normal" presentation="inline"><View style={styles.bandActions}>
                {bandFolded ? null : <>
                    <WorkflowEditorHistoryIcons testIDPrefix={testIDPrefix} history={props.history} />
                    <View style={styles.bandDivider} />
                </>}
                {!editsSuiteSteps ? null : (
                    <RoundButton testID={`${testIDPrefix}-suite-page`} display="ghost" title={t('workflowSuites.page.suitePage')}
                        leading={<Icon name="stack" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} onPress={backToSuitePage} />
                )}
                {/* Beside an open pane the band compacts: Edit with an agent keeps its place as its icon. */}
                {props.onEditWithAgent === undefined ? null : headerCompact ? (
                    <IconButton testID={`${testIDPrefix}-edit-with-agent`} accessibilityLabel={t('workflows.authoring.edit')}
                        tooltip={t('workflows.authoring.edit')} iconName="sparkle" variant="plain" selected={props.agentChatOpen === true} onPress={props.onEditWithAgent} />
                ) : (
                    <RoundButton testID={`${testIDPrefix}-edit-with-agent`} display="ghost" title={t('workflows.authoring.edit')}
                        leading={<Icon name="sparkle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                        selected={props.agentChatOpen === true} style={props.agentChatOpen === true ? { backgroundColor: theme.colors.surface.selected } : undefined}
                        onPress={props.onEditWithAgent} />
                )}
                {runsOf === null || assignmentWorkAvailable ? null : headerCompact ? (
                    <IconButton testID={`${testIDPrefix}-runs`} accessibilityLabel={t('workflows.tabs.runs')}
                        tooltip={t('workflows.tabs.runs')} iconName="clock-counter-clockwise" variant="plain" onPress={openRuns} />
                ) : (
                    <RoundButton testID={`${testIDPrefix}-runs`} display="ghost" title={t('workflows.tabs.runs')}
                        leading={<Icon name="clock-counter-clockwise" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} onPress={openRuns} />
                )}
                {menu}
                {duplicateButton}
                {testRunBeside ? testRunButton : null}
                {switchBeside && ownSwitch !== undefined ? <RoundButton testID={`${testIDPrefix}-switch`} display="secondary" title={switchTitle}
                    disabled={ownSwitch.pending} onPress={ownSwitch.change} /> : null}
                {runNowButton}
                <PaneMainHideButton />
            </View></RoundButtonSizeScope>
        ),
    };
    const identity = (
        <WorkflowEditorIdentity
            draftStore={draftStore}
            testIDPrefix={testIDPrefix}
            hasPageCommands={hasPageCommands}
            chromeOptions={!detailsPaneAvailable && settingsPopoverShown || settingsPageShown ? stepPageChromeOptions : chromeOptions}
            backControl={columnVisible ? null : hasPageCommands && (hostedDestination || appShellPresent) ? pageBackControl : inheritedBackControl}
            entityItem={props.currentWorkflowRef && props.accountLifetime?.scope ? {
                kind: 'workflow', scope: props.accountLifetime.scope, workflowId: props.currentWorkflowRef,
            } : null}
            header={{
                testID: `${testIDPrefix}-header`,
                // Wide, the controls hang from the title's line and the summary runs under both at the full width
                // (lab 1116b/1116c), so the save line changing never re-wraps it (WF-ACCEPT-1119B fix 3). A phone
                // recomposes (DESIGN.md "Phones recompose", owner 11-15 H2): the name and its summary keep the full
                // width and the controls the page still draws (a built-in's Duplicate and session chooser) wrap
                // beneath them, as the run page does.
                // A suite's one short line stands right under its name, beside the controls.
                ...(phoneNavigation ? {} : { actionsLayout: suitePage ? 'inline' as const : 'hang' as const }),
                // The save line is the header's status slot: wide, it sits under the actions at their width, its
                // two lines reserved, so "Saved" against "Unsaved changes · Save" or a conflict sentence never
                // changes the title's wrap or drops the controls off the title's line (FIN-DESIGN-ACCEPT-2 F5).
                // On a phone the actions live in the navigation bar (owner 25), so the line takes its own line
                // under the summary, in one place whatever the name's width (FIN-DESIGN-ACCEPT-4 A). A page
                // without a save line (a built-in's Duplicate) still says what to fix.
                ...(!hasPageCommands || canvasAlone ? {} : { status: headerStatus }),
                alwaysShowTitle: true,
                // Beside a companion the header is measured against the main column it shares (F5):
                // the name keeps one line, as the chips keep one row.
                ...(headerCompact ? { titleLines: 1 as const } : {}),
                meta: readHeaderMeta([...phonePlaceFacts, ...(documentEditable ? (props.headerMeta ?? []).filter(fact => phonePlaceFacts.every(own => own.text !== fact.text)) : readOnlyLinks ?? [])]),
                // A phone's page gives its width to the editable name (lab `editor-P1`: no mark); wide
                // pages lead with the workflow's mark, its steps' ordinals hanging under it.
                ...(phoneNavigation ? {} : { leading: <PageHeaderMarkIcon name={suitePage ? 'stack' : 'tree-structure'} /> }),
                // A phone's navigation bar carries what it can describe (Run now, the menu); a host-drawn
                // control (a built-in's session chooser) and Duplicate stay on the page's title row.
                ...(phoneRunNowAction === undefined ? {} : { primaryAction: phoneRunNowAction }),
                // A suite's Run stands beside its name on every wide window, never folded into a navigation bar.
                ...(phonePageControls === null && !(suitePage && !phoneNavigation) ? {} : { actionsPlacement: 'page' as const }),
                actions: !hasPageCommands ? menu : phoneNavigation ? (phonePageControls === null ? menu : (
                    <View style={styles.headerActionRow}>{menu}{phonePageControls}</View>
                )) : (
                    <View style={styles.headerActionRow}>
                        {/* Edit with an agent is the labelled secondary (lab editor-E1); beside an open pane it
                            keeps its place as its icon. */}
                        {props.onEditWithAgent === undefined ? null : headerCompact ? (
                            <IconButton
                                testID={`${testIDPrefix}-edit-with-agent`}
                                accessibilityLabel={t('workflows.authoring.edit')}
                                tooltip={t('workflows.authoring.edit')}
                                iconName="sparkle"
                                variant="plain"
                                selected={props.agentChatOpen === true}
                                onPress={props.onEditWithAgent}
                            />
                        ) : (
                            <RoundButton
                                testID={`${testIDPrefix}-edit-with-agent`}
                                display="inverted"
                                title={t('workflows.authoring.edit')}
                                leading={<Icon name="sparkle" size={14} color={theme.colors.text.secondary} />}
                                selected={props.agentChatOpen === true}
                                style={props.agentChatOpen === true ? { backgroundColor: theme.colors.surface.selected } : undefined}
                                onPress={props.onEditWithAgent}
                            />
                        )}
                        {suitePage ? <WorkflowEditorHistoryIcons testIDPrefix={testIDPrefix} history={props.history} /> : null}
                        {menu}
                        {duplicateButton}
                        {runNowButton}
                    </View>
                ),
            }}
            // The line under the title says what the workflow does, generated from it (owner 2026-11-15);
            // the description itself is edited in Workflow settings.
            summaryTrigger={props.triggersSection === undefined || props.triggersSummary === undefined ? null : props.triggersSummary}
            startsShown={startsLine !== null}
            readOnlyFacts={documentEditable ? null : props.headerMeta?.filter((fact) => !readOnlyLinks?.includes(fact)).map((fact) => fact.text) ?? null}
            band={band}
            chromeOnly={canvasAlone}
            suite={suitePage}
            titleEditor={!nameEditable ? null : {
                controlRef: nameInputRef,
                placeholder: t(suitePage ? 'workflowSuites.page.name' : 'workflows.page.untitled'),
                accessibilityLabel: t('workflows.page.nameLabel'),
                onChangeText: renameWorkflow,
                onCommit: props.onCommitChange,
                testID: `${testIDPrefix}-name`,
            }}
        />
    );

    // How and where it runs: the Steps view's card, and the Sentence view's Workflow options card.
    const howAndWhereCardProps = {
        draftStore, onChange, documentEditable, showsWorkflowAgent: showsWorkflowAgent || repairsUseWorkflowAgent, hasSteps, usesApprovalProfile, approvals: props.approvals, workSettings,
        accountLifetime: props.accountLifetime, whereRef, projectTarget: props.projectTarget, machineName: props.machineName,
        projectMachines: props.projectMachines, onChangeProjectTarget: props.onChangeProjectTarget,
        ...(props.saveStatus?.kind === 'triggerPlacementRequired' ? { whereSaveReason: props.saveStatus.reason } : {}),
        executionTarget: props.executionTarget, runAsTargets: props.runAsTargets, onChangeExecutionTarget: props.onChangeExecutionTarget,
        authoringFacts: props.authoringFacts,
        ...(props.existingSessions === undefined ? {} : { existingSessions: props.existingSessions }),
        sessionOptionsStatus: props.sessionOptionsStatus,
        onRetrySessionOptions: props.onRetrySessionOptions,
        onSessionOptionsDemandChange: props.onSessionOptionsDemandChange,
        ...(sessionDrop === undefined ? {} : { bindExistingSession: sessionDrop.bind }),
        ...(props.currentWorkflowRef === null || props.currentWorkflowRef === undefined ? {} : { workflowDefinitionId: props.currentWorkflowRef }),
        ...(props.triggerDispatch === undefined ? {} : { triggerDispatch: props.triggerDispatch }),
        ...(props.description === undefined ? {} : { description: props.description }),
        ...(props.onChangeDescription === undefined ? {} : { onChangeDescription: props.onChangeDescription }),
        testIDPrefix,
    } satisfies Omit<React.ComponentProps<typeof WorkflowHowAndWhereCard>, 'expanded' | 'onExpandedChange'>;
    // Workflow settings: the same owners in four tabs, with their own Where handle and ids.
    const settingsPanel = shownCompanion !== 'settings' ? null : (
        <WorkflowSettingsPanel
            presentation={detailsPaneAvailable ? 'pane' : 'page'}
            settings={{ ...howAndWhereCardProps, whereRef: drawerWhereRef }}
            reveal={settingsReveal}
            {...(runBlockedReason === 'target_required' && runReason !== null ? {
                defaultsNotice: <WorkflowStatusReadout testID={`${testIDPrefix}-settings-drawer-run-reason`} text={runReason} />,
            } : {})}
            onRename={renameWorkflow}
            {...(props.onCommitChange === undefined ? {} : { onCommitName: props.onCommitChange })}
            {...(runsOf === null ? {} : { onOpenRuns: openRuns })}
            onClose={closeSettings}
            stackedLabels={phoneNavigation}
            topInsetPx={stepLayerTopInsetPx}
            testIDPrefix={`${testIDPrefix}-settings-drawer`}
        />
    );

    // The page's first cards (owner 2026-11-15): When it runs (the trigger owner's section, where the
    // host has one) and How and where it runs. Both read as one sentence while closed.
    const firstCards = (
        <View style={styles.firstCards}>
            {props.triggersSection === undefined ? null : (
                <WorkflowWhenItRunsCard
                    {...(props.currentWorkflowRef == null ? {} : { workflowDefinitionId: props.currentWorkflowRef })}
                    summary={props.triggersSummary ?? ''}
                    off={props.triggersOff}
                    expanded={whenExpanded}
                    onExpandedChange={(expanded) => setCardExpanded(WORKFLOW_WHEN_CARD_ID, expanded)}
                    testIDPrefix={testIDPrefix}
                >
                    {props.triggersSection}
                </WorkflowWhenItRunsCard>
            )}
            <WorkflowHowAndWhereCard
                {...howAndWhereCardProps}
                expanded={phoneNavigation && whereMissing ? howWhereChosen : howWhereExpanded}
                whereStaysOpen={phoneNavigation && whereMissing}
                onExpandedChange={(expanded) => setCardExpanded(WORKFLOW_HOW_WHERE_CARD_ID, expanded)}
            />
        </View>
    );

    // A composition without page commands (the authored Automation wrapper,
    // retired with U-16) keeps its own single scroll owner and receives the
    // identity, the first cards and the document without a page or panes.
    if (!hasPageCommands) {
        return (
            <View testID={testIDPrefix} style={{ gap: theme.space.s16 }}>
                {props.showNameField === false && props.onBackToRun === undefined ? null : identity}
                <WorkflowDocumentGridContext.Provider value={phoneNavigation ? 'compact' : 'wide'}>{firstCards}</WorkflowDocumentGridContext.Provider>
                <WorkflowDocumentGridContext.Provider value={phoneNavigation ? 'compact' : 'wide'}>{blockList}</WorkflowDocumentGridContext.Provider>
                {historyActions}
                {settingsPopoverNode}
                {validationPublisher}
            </View>
        );
    }

    const suiteRepository = props.repositoryWorkflowRef === undefined || !props.accountLifetime || !props.projectTarget
        || !isWorkflowProjectTarget(props.projectTarget) ? undefined : {
            project: props.projectTarget, accountLifetime: props.accountLifetime,
            ...(props.repositoryWorkflowRef === null ? {} : { workflow: props.repositoryWorkflowRef }),
        };
    const suitePageContent = !suitePage ? null : (
        <View style={styles.document}>
            <WorkflowSuitePage
                draftStore={draftStore}
                readValidation={readValidation}
                revealIssues={issuesRevealed}
                onChange={onChange}
                onBlockRemoved={props.onBlockRemoved}
                onSelectBlock={props.onSelectBlock}
                onOpenStep={openStep}
                onEditSteps={editSuiteSteps}
                onOpenSuiteSettings={openSuiteSettings}
                editable={documentEditable}
                authoringFacts={props.authoringFacts}
                composerScope={props.composerScope}
                currentWorkflowRef={props.currentWorkflowRef}
                accountLifetime={props.accountLifetime}
                repositoryRuns={repositorySource ? repositoryWindow : null}
                {...(suiteRepository === undefined ? {} : { repository: suiteRepository })}
                place={<WorkflowSuitePlace draftStore={draftStore} onChange={onChange} editable={documentEditable} whereRef={whereRef} testIDPrefix={testIDPrefix} project={suiteRepository?.project}
                    target={{ accountLifetime: props.accountLifetime, target: props.projectTarget, machineName: props.machineName,
                        machineHomeDir: props.composerScope.kind === 'machine' ? props.composerScope.machineHomeDir : null,
                        ...(props.projectMachines === undefined ? {} : { machines: props.projectMachines }),
                        ...(documentEditable && props.onChangeProjectTarget !== undefined ? { onChange: props.onChangeProjectTarget } : {}) }} />}
                startingPlace={navigationScope && props.projectTarget?.machineId && typeof props.projectTarget.directory === 'string'
                    ? { serverId: navigationScope.serverId, machineId: props.projectTarget.machineId, directory: props.projectTarget.directory } : null}
                triggers={props.triggersSentence ?? props.triggersSection}
                {...(onRunNow === undefined || createsSuite ? {} : { onRunNow: submitRun })}
                testIDPrefix={testIDPrefix}
            />
        </View>
    );
    // The List stays mounted, out of reach, while another view shows.
    const stepsPresentation = (
        <View
            testID={`${testIDPrefix}-steps-presentation`}
            style={[styles.document, phoneNavigation ? null : styles.documentUnderTitle, stepsHidden ? { display: 'none' } : null]}
            {...(stepsHidden ? {
                accessibilityElementsHidden: true,
                importantForAccessibility: 'no-hide-descendants' as const,
                pointerEvents: 'none' as const,
            } : {})}
        >
            <WorkflowDocumentGridContext.Provider value={phoneNavigation ? 'compact' : 'wide'}>
                {firstCards}
                {blockList}
            </WorkflowDocumentGridContext.Provider>
        </View>
    );
    const pageTabsNode = phoneStepOpen || suitePage ? null : (
        <WorkflowEditorPageTabs words={assignmentWorkAvailable} underSaveLine={headerStatus !== null && saveReadout === null} navigation={navigation} phone={phoneNavigation} onSelect={selectNavigation}
            history={props.history} status={canvasAlone ? headerStatus : null} testIDPrefix={testIDPrefix} />
    );
    // Canvas takes the remaining height below the editor controls. List and Sentence scroll with
    // the phone header and view tabs, or beneath the wide tool band.
    const page = (
        <View testID={`${testIDPrefix}-band-shell`} style={styles.bandShell} onLayout={phoneNavigation ? undefined : bandFold.onShellLayout}>
            {toolBand ? <PaneMainTopAnchor><View onLayout={measureBand}>{identity}{bandFolded ? pageTabsNode : null}</View></PaneMainTopAnchor> : null}
            <WorkflowEditorCompanionFit flowOpen={flowOpen} foldedRef={flowFoldedRef} requestedRef={flowRequestedBesideRef}
                onFlowFolded={closeSettings} />
            {canvasPage ? (
                <View testID={`${testIDPrefix}-scroll`} style={[styles.canvasPageShell,
                    phoneNavigation && chromeClearance > 0 ? { paddingBottom: chromeClearance } : null]}>
                    {toolBand ? null : identity}
                    <View style={[styles.bodyColumn, maxWidthStyle]}>
                        {canvasAlone ? null : props.createOwnerField}
                        {runBarFloats || testRunBar === null ? null : <View style={styles.runBarOnPage}>{testRunBar}</View>}
                        {debugNoticeFloats ? null : pageNotice}
                        {toolBand ? null : pageTabsNode}
                        {stepsPresentation}
                    </View>
                    <View ref={canvasStepAnchorRef} style={styles.canvasViewport}>
                        {flowContent}
                        {runBarFloats ? <View style={styles.runBar} pointerEvents="box-none"
                            onLayout={event => setRunBarHeight(event.nativeEvent.layout.height)}>
                            {testRunBar === null ? null : <View style={styles.testRunBar}>{testRunBar}</View>}
                            {debugNoticeFloats ? props.reviewNotice : null}
                        </View> : null}
                    </View>
                </View>
            ) : (
                <KeyboardAwareScrollView
                    testID={`${testIDPrefix}-scroll`}
                    onScroll={refreshDropMeasurements}
                    onLayout={refreshDropMeasurements}
                    style={styles.pageScroll}
                    contentContainerStyle={[styles.pageContent, shownView === 'work' ? styles.wholePage : null, chromeClearance > 0 ? { paddingBottom: theme.space.s20 + chromeClearance } : null]}
                    contentInsetAdjustmentBehavior="automatic"
                    automaticallyAdjustKeyboardInsets
                    keyboardShouldPersistTaps="handled"
                >
                    {toolBand ? null : identity}
                    {/* The header measures the pane for Back's gutter; only the document is column-capped. */}
                    {/* A Board takes the page's whole width. */}
                    <View style={[styles.bodyColumn, shownView === 'work' ? styles.wholePage : maxWidthStyle]}>
                        {props.createOwnerField}
                        {testRunBar === null ? null : <View style={styles.runBarOnPage}>{testRunBar}</View>}
                        {pageNotice}
                        {toolBand ? null : pageTabsNode}
                        {suitePageContent ?? stepsPresentation}
                        {shownView === 'work' ? props.assignmentWork : null}
                        {sentenceContent === null ? null : <View style={[styles.document, phoneNavigation ? null : styles.onTitleEdge]}>{sentenceContent}</View>}
                        <WorkflowStepPaneSpacer />
                    </View>
                </KeyboardAwareScrollView>
            )}
            {!suiteRunBar ? null : (
                <PagePinnedBar testID={`${testIDPrefix}-suite-run-bar`}>
                    <View style={styles.suiteRunBar}>
                        <View style={styles.suiteRunButton}>{runNowButton}</View>
                        {onRunNow === undefined || createsSuite ? null : (
                            <IconButton testID={`${testIDPrefix}-suite-choose-tests`} iconName="sliders-horizontal" variant="plain"
                                accessibilityLabel={t('workflows.start.tests.choose')} disabled={runUnavailable} onPress={() => requestRun(true)} />
                        )}
                    </View>
                </PagePinnedBar>
            )}
        </View>
    );

    const flowAdapter: PaneBuiltinAdapter = {
        destinationIds: [WORKFLOW_FLOW_PANE_DESTINATION_ID],
        defaultDestinationId: WORKFLOW_FLOW_PANE_DESTINATION_ID,
        render: () => (
            <View testID={`${testIDPrefix}-flow-pane`} style={styles.paneBody}>
                <PaneHeader
                    testID={`${testIDPrefix}-flow-pane-header`}
                    title={t('workflows.page.flow')}
                    subtitle={t('workflows.page.flowSubtitle')}
                    onClose={pane.closeRight}
                />
                <ItemList>
                    <View ref={shownView === 'flow' ? undefined : canvasStepAnchorRef} style={styles.flowBody}>{flowContent}</View>
                </ItemList>
            </View>
        ),
    };
    const companionDetails: AppPaneDestinationDetails | null = !detailsPaneAvailable || shownCompanion === null ? null : {
        pane: (
            <View testID={`${testIDPrefix}-${shownCompanion}-pane`} style={styles.paneBody}>
                {shownCompanion === 'events' ? <WorkflowLiveEventsPane testID={`${testIDPrefix}-live-events`} active
                    onAddTrigger={props.onAddTriggerWhen ?? null} hasTriggerRow={props.hasTriggerRow ?? null} canUndoAddedTrigger={props.canUndoAddedTrigger}
                    onUndoAddedTrigger={props.onUndoAddedTrigger} onClose={closeSettings} /> : null}
                {settingsPanel}
            </View>
        ),
        onClose: closeSettings,
        companion: true,
        // Over the Canvas the panel floats and the map keeps its width under it (lab io-wfset); beside the List it docks.
        ...(desktopCanvasFullBleed ? { overPage: true as const } : {}),
    };

    return (
        <View testID={testIDPrefix} style={styles.root} ref={liveEventsAnchorRef} collapsable={false}>
            <WorkflowStepPaneHost topInsetPx={stepLayerTopInsetPx}>
            {navigationScope && props.currentWorkflowRef
                ? <WorkflowStartingComputerNotice serverId={navigationScope.serverId} workflow={props.currentWorkflowRef} /> : null}
            <WorkflowCanvasTriggerInspectorHost canvasAvailable={canvasAvailable}>
              <WorkflowEditorPaneScopeHost
                draftStore={draftStore}
                scopeId={WORKFLOW_EDITOR_PANE_SCOPE_ID}
                onMainColumnControlsChange={navigation.onMainColumnControlsChange}
                // A suite's page has nothing beside it: its Canvas and live events belong to "Edit steps".
                rightSidebarAdapter={suitePage ? { available: false, render: () => null } : { available: true, render: () => null, renderActionRail: () => <WorkflowCompanionNavigation model={navigation.model} onSelect={id => selectWorkflowNavigationItem(executeNavigation, navigation.model, id, 'side')} /> }}
                main={<WorkflowSettingsOpenerContext.Provider value={openSettingsDrawer}>{page}</WorkflowSettingsOpenerContext.Provider>}
                rightPaneBuiltinAdapter={suitePage ? undefined : flowAdapter}
                destinationDetails={companionDetails ?? (detailsPaneAvailable && shownView === 'work' && props.workBeside ? { ...props.workBeside, companion: true } : null)}
                // A companion beside the document, not the files drawer: the Run's narrower default.
                detailsPreferredWidthPx={DEFAULT_SESSION_WIDTH_PX}
                mainMinWidthPx={WORKFLOW_EDITOR_MAIN_MIN_WIDTH_PX}
              />
            </WorkflowCanvasTriggerInspectorHost>
            {validationPublisher}
            {/* Back leaves the suite's steps for its page, then the page. */}
            <RouteRemovalStepConsumer active={editsSuiteSteps && !settingsPopoverShown} keepsPage consume={() => { backToSuitePage(); return true; }} />
            {/* A step open over the page leads to the workflow's settings as the page itself does. */}
            <WorkflowSettingsOpenerContext.Provider value={openSettingsDrawer}>{settingsPopoverNode}</WorkflowSettingsOpenerContext.Provider>
            {!settingsPageShown ? null : <>
                {/* The browser's and the device's Back close the settings page as its Back line does. */}
                <RouteRemovalStepConsumer active keepsPage consume={() => { closeSettings(); return true; }} />
                {settingsPanel}
            </>}
            {!detailsPaneAvailable && shownCompanion === 'events' ? (
                // A phone opens Live events from More as the shared sheet, over the page it adds to.
                // The pane draws its own head, as beside the editor, so its list and its bar of actions fit the sheet's height.
                <Popover open anchorRef={liveEventsAnchorRef} boundaryRef={null} placement="auto-vertical" phonePresentation="sheet"
                    sheetHeader="none" sheetMaterial="solid" accessibilityLabel={t('workflows.events.liveEvents')} onRequestClose={closeSettings}
                    portal={{ web: { target: 'body' }, native: true, matchAnchorWidth: false }}>
                    {({ maxHeight }) => <View style={{ height: maxHeight }}>
                        <WorkflowLiveEventsPane testID={`${testIDPrefix}-live-events`} active presentation="sheet"
                            onAddTrigger={props.onAddTriggerWhen ?? null} hasTriggerRow={props.hasTriggerRow ?? null} canUndoAddedTrigger={props.canUndoAddedTrigger}
                            onUndoAddedTrigger={props.onUndoAddedTrigger} onClose={closeSettings} />
                    </View>}
                </Popover>
            ) : null}
            </WorkflowStepPaneHost>
        </View>
    );
}
