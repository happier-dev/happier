import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { isOwnSessionReviewCountActionV1 } from '@happier-dev/protocol/actions/contributedActionMachineAdmissionV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { reviewScopeForInput } from '@happier-dev/protocol/reviews/reviewEngines';
import { ExecutionRunAgentModelPicker } from './ExecutionRunAgentModelPicker';
import { ExecutionRunEngineRunnerPicker } from './ExecutionRunEngineRunnerPicker';
import { nameReviewLauncherAgentDefaults, presentReviewLauncherReviewer, readReviewLauncherEstimateReviewer, readReviewLauncherReviewerPickerSelection, readReviewLauncherReviewerReason, reviewLauncherReviewerNeedsSignIn } from './reviewLauncherReviewerPresentation';
import { readSessionModelRefProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { ExecutionRunStartResponseAnswerSchema, readExecutionRunStartRunCreation } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createActionExecuteFailureError, isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { resolveExecutionRunImplicitRoleIdV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { resolveExecutionRunNotifyParentDefaultV1 } from '@happier-dev/protocol/execution/runs/executionRunNotifyParentDefaultV1';
import type { DiscussionSelectionSourceV1 } from '@happier-dev/protocol/discussions/content';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/sessions/userMessageRpc';
import * as React from 'react';
import { readableMessageText } from '@/components/sessions/transcript/messageDisplayText';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationFocusSignal, useDestinationInstance } from '@/components/appShell/workspace/destinationInstanceContext';
import { allSignals, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { buildRolesRailPickerOption } from '@/components/roles/rail/buildRolesRailPickerOption';
import { ContextualStartComposerBody, ContextualStartWhere, useContextualStartComposer, type ContextualStartSource, type ContextualStartAdmissibleSet } from '@/components/sessions/authoring/ContextualStartComposer';
import { ContextualStartLead } from '@/components/sessions/authoring/ContextualStartLead';
import { isWorkflowProjectTarget, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { leafFolderName } from '@/utils/path/pathUtils';
import { useRoleRailCatalog } from '@/components/roles/rail/useRoleRailItems';
import { useDaemonScopedMachineCapabilitiesCache } from '@/hooks/server/useDaemonScopedMachineCapabilitiesCache';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useSessionManagedDefaults } from '@/hooks/session/useSessionManagedDefaults';
import { describeUnreadFixedReviewRounds } from '@/components/settings/levels/leveledSettingWords';
import { REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1, resolveReviewImproveFixRoundsV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { SESSION_EXECUTION_RUN_LAUNCH_UNAVAILABLE_KEYS, useSessionExecutionRunLaunchability } from '@/hooks/session/useSessionExecutionRunLaunchability';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { extractExecutionRunsBackendsFromMachineCapabilitiesState, resolveExecutionRunsCapabilityRead } from '@/sync/domains/executionRuns/extractExecutionRunsBackendsFromMachineCapabilities';
import { appendMountedComposerDraft } from '@/sync/ops/actions/appendMountedComposerDraft';
import { createRepositoryComposerDocumentOwner } from '@/components/sessions/composer/repositoryComposerDocumentOwner';
import {
    promoteAcceptedComposerDocument,
    type ComposerDraftFieldCurrentness,
    type MutableComposerDocumentOwner,
} from '@/components/sessions/composer/composerDocumentOwner';
import {
    ParticipantComposerSubmissionHeld,
    SessionParticipantComposer,
    type ParticipantComposerPreparedSubmission,
} from '@/components/sessions/participants/composer/SessionParticipantComposer';
import { reconcileStructuredInputMentionsWithText, type ComposerStructuredInputMention } from '@/components/sessions/agentInput/structuredInputMentions';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { ExecutionRunAgentMark } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { useSleepingMachine } from '@/components/settings/machines/managed/useSleepingMachine';
import { useExecutionRunMachineName } from '@/components/sessions/runs/details/useExecutionRunMachineName';
import { readMachineAvailabilityReason } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { isMachineUnreachableFailureCode, presentActionExecutionFailure, readActionExecutionFailureRecord, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveActionInputValidationError } from '@/sync/domains/actions/resolveActionInputValidationError';
import { Typography } from '@/constants/Typography';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSessionBrowserContextRuntimeContext } from '@/components/sessions/browser/sessionBrowserContextRuntime';
import {
    getSessionInputFailureLabelKey,
} from '@/components/sessions/pending/pendingMessageVisualState';
import { Text } from '@/components/ui/text/Text';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { randomUUID } from '@/platform/randomUUID';
import {
    sessionExecutionRunList,
} from '@/sync/ops/sessionExecutionRuns';
import {
    captureSessionDraftLaunchCurrentness,
    clearSessionDraftLaunchCurrentness,
    readSessionDraftLaunchCapture,
    writeExistingSessionDraft,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { sync } from '@/sync/sync';
import { describePermissionChoice, getPermissionModeLabel } from '@/sync/domains/permissions/permissionModeOptions';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { t } from '@/text';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { canonicalJson } from '@happier-dev/protocol/plugins/data/collectionContractV1';
import { patchHappierActionInputPath } from '@happier-dev/plugin-ui/presentation';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { readReviewLauncherDocument, readReviewLauncherReviewers, readReviewLauncherSteps, selectReviewLauncherEngines, selectReviewLauncherRetryReviewers, reviewLauncherEngineConfiguration, updateReviewLauncherEngineConfiguration, updateReviewLauncherReviewerInput, appendReviewLauncherEngineMember, isReviewLauncherRoleReviewer, reviewLauncherRoleRowId } from './reviewLauncherSelection';
import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import { ExecutionRunLauncherOptions, ExecutionRunProfileOptionFields } from './ExecutionRunLauncherOptions';
import {
    resolveExecutionRunLaunchTitle,
    resolveExecutionRunLauncherActionId,
    resolveExecutionRunTargetFieldPath,
    type ExecutionRunIntent,
    type ExecutionRunInputRecovery,
    type ExecutionRunReviewPresentation,
} from './executionRunLauncherModel';
import { createExecutionRunReportChip, createExecutionRunStartContentChip } from './executionRunStartChips';
import { getExecutionRunStartChipDefinition } from './executionRunStartChipPlacements';
import { ExecutionRunRouteChoiceContent } from './ExecutionRunRouteChoiceContent';
import { resolveExecutionRunRouteChoice } from './resolveExecutionRunRouteChoice';
import { ExecutionRunProfilePicker } from './ExecutionRunProfilePicker';
import { choiceRunsAgent, isFreshExecutionRunBackendChoice, type ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import { presentMachineAgentSetupListRow } from '@/components/sessions/agentPicker/machineAgentSetupRow';
import { MachineAgentSetupPane } from '@/components/machines/agents/MachineAgentSetupPane';
import { useExecutionRunTeamCredentialModel } from './useExecutionRunTeamCredentialModel';
import { ExecutionRunDraftSelectionContext } from './ExecutionRunDraftSelectionContext';
import { resolveExecutionRunIntentTitle } from '@/components/sessions/runs/resolveExecutionRunIntentTitle';
import { useExecutionRunLauncherOptionsModel } from './useExecutionRunLauncherOptionsModel';
import { applyRememberedReviewOptions, projectUnsentReviewInput, readAcceptedReviewOptionMemory, readRememberedReviewOptions, resolveReviewLauncherProfile } from './reviewLauncherOptionMemory';
import { isReviewWorkingTreeDraft } from '@/components/reviews/start/readReviewComparisonNames';
import { useReviewStartFeatures } from '@/components/reviews/start/useReviewStartFeatures';
import { useReviewStartProjectMemoryKey } from '@/components/reviews/start/useReviewCreationAudience';
import { readLastReviewOptions, rememberAcceptedReviewOptions } from '@/sync/domains/state/authoringMemoryPersistence';
import { resolveRowlessExecutionRunStartOptions } from './resolveRowlessExecutionRunStartOptions';
import { settleReviewInputSelection, useReviewExecutionRunLaunchOptions, type ReviewInputSelection, type ReviewInputSelectionProjection } from './useReviewExecutionRunLaunchOptions';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { readMountedComposerPresentationSnapshot, requestRegisteredComposerFocus, requestRegisteredComposerSubmit } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ReviewStartFooterReason } from './ReviewStartFooterReason';
import { readSessionOwnLeveledSettingV1, StoredSessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { CurrentUiContextVoiceInvocationOutcome } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import { useDiscussionWorkflowProject } from '@/components/discussions/useDiscussionWorkflowProject';
import { useProjectAccountWorkspaceRef } from '@/sync/domains/workspaces/projectAccountRows';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useExecutionRunLaunchContext } from './useExecutionRunLaunchContext';
import { useExactModelChoice } from '@/components/sessions/modelPicker/useExactModelChoice';
import { useExecutionRunChildChoice } from './useExecutionRunChildChoice';
import {
    applyExecutionRunChildSelection,
    applyExecutionRunModelPickerSelection,
    clearExecutionRunChildSelection,
    readExecutionRunOptionValues,
    setExecutionRunOptionValue,
    readExecutionRunChildChoice,
    readExecutionRunFanoutMembers,
    type ExecutionRunChildSelection,
    type ExecutionRunFanoutMember,
} from './executionRunChildChoice';
import { ExecutionRunExactModelRow } from './ExecutionRunExactModelRow';
import { SessionCrewRowMark } from '@/components/sessions/agents/launch/SessionCrewRowMark';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { followExecutionRunCrewRowSetup, readExecutionRunCrewRowId, useExecutionRunCrewRow } from './executionRunCrewRow';
import { describeCrewRowStartRefusal } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { executionRunLauncherDraftKey } from '@/components/sessions/agents/launch/agentStartDrafts';
import { ExecutionRunChildChoiceCard } from './ExecutionRunChildChoiceCard';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { useExecutionRunLauncherDraft } from './useExecutionRunLauncherDraft';
import { useComparisonReviewDraft, type ComparisonReviewDraftInput } from './useComparisonReviewDraft';
import { describeNewSessionStart } from '@/components/sessions/new/hooks/screenModel/newSessionLaunchStatusBadges';
import { useReviewEngineInventory } from './useReviewEngineInventory';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { ComparisonReviewFailure } from './ComparisonReviewFields';
import { ReviewStartBody } from './ReviewStartBody';
import { reviewStartHeadWords, type ReviewStartSheetHead } from './reviewStartSheetChrome';
import type { ReviewTryItService } from '@/components/reviews/start/ReviewTryItApp';
import { isReviewTryItStep, isRunQaReviewInput, isStartedReviewStep } from '@/components/reviews/start/reviewTryItDraft';
import { reviewLauncherNeedsTryItApp, reviewLauncherRunsOnlyTryIt, settleReviewLauncherTryItApp } from './reviewLauncherSelection';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { useRevealSelectedRow } from '@/components/ui/lists/collection/useRevealSelectedRow';
import { ReviewStartBranchBase, useReviewStartBranchFacts } from '@/components/reviews/start/ReviewStartBranchBase';
import { ReviewChangeTypeSchema, reviewReviewerIdForSelectionV1, reviewReviewerIdsForStartV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunProfileEstimateSchema } from '@happier-dev/protocol/plugins/contributions/executionRunProfiles';
import { observeActionOperationByRequestId } from '@/sync/domains/actionOperations/observeActionOperationByRequestId';
import { armDetachedRunNotifications } from '@/sync/ops/actions/personalRunFollow';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { requestActionOperationStop } from '@/components/inbox/actionOperations/requestActionOperationStop';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { ReviewEngineOptionsPluginContent } from '@/components/reviews/plugins/ReviewPluginContent';
import { canReviewLauncherImprove, compileReviewLauncherInput, readReviewLauncherFixRounds, isReviewLauncherReviewerUnavailable, readReviewInventoryItemForReviewer, readReviewLauncherFileChangers, reviewLauncherRolesStartApart } from './reviewLauncherSelection';
import { buildReviewStartWorkflowDraftSeed } from './reviewStartWorkflowDraft';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from '@/components/sessions/agentInput/composerContentInset';
import { useMachineListForServer, useStorage } from '@/sync/domains/state/storage';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { isForeignMachineRestricted } from '@/sync/domains/machines/canManageMachine';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';

type DraftIdentity = Readonly<{ correlationId: string; inputLocalId: string }>;

function createDraftIdentity(): DraftIdentity {
    return { correlationId: randomUUID(), inputLocalId: randomUUID() };
}

export type ExecutionRunStartedPresentation = ExecutionRunReviewPresentation & Readonly<{
    /** The Run's intent in the person's words — what its tab and header are titled by. */
    title: string | null;
    detachedWorkspace?: Readonly<{ machineId: string; cwd: string }>;
}>;

const UNAVAILABLE_REASON_KEYS = SESSION_EXECUTION_RUN_LAUNCH_UNAVAILABLE_KEYS;
const RUN_SESSION_ADMISSIBLE: ContextualStartAdmissibleSet = { who: ['newAgent'], machine: 'fixed', folder: 'fixed' };
const RUN_DETACHED_ADMISSIBLE: ContextualStartAdmissibleSet = { ...RUN_SESSION_ADMISSIBLE, folder: 'select' };
const RUN_DETACHED_MACHINE_ADMISSIBLE: ContextualStartAdmissibleSet = { ...RUN_DETACHED_ADMISSIBLE, machine: 'select' };
/** The Agent field's own choice for a crew row: whatever the row is set up with. */
const CREW_ROW_SETUP_OPTION_ID = 'crew-row-setup';
const NO_CHILD_INPUT: Record<string, unknown> = {};
const EMPTY_REVIEW_ENGINE_OPTIONS = Object.freeze({});
const NO_TRY_IT_SERVICES: readonly ReviewTryItService[] = [];

/**
 * A fresh start of one refused target with its chosen selection. `waiting` are the other refused
 * targets still owed their own question; `startedRunId` is a Run already started by this launch.
 */
type BoundedStartRetry = Readonly<{
    selection: ExecutionRunChildSelection;
    targetKeys: readonly string[];
    waiting: readonly ExecutionRunFanoutMember[];
    startedRunId: string | null;
    reviewInput?: Record<string, unknown>;
}>;

/**
 * The start's fields, reading from the top, with the box that starts it always in sight. A Details pane's form scrolls
 * itself over its docked box (lab presets-crews-final `review-pane`); a flow sheet's stands on the sheet's one gutter
 * inside the frame's scroll, which takes a phone's question head with it, and its frame pins the Start.
 */
function StartForm(props: Readonly<{ sheetHosted: boolean; dock: React.ReactNode; children: React.ReactNode }>) {
    const styles = stylesheet;
    const sheetGutterPx = useFlowSheetGutterPx();
    return props.sheetHosted
        ? <View testID="execution-run-start-form" style={[styles.root, { paddingHorizontal: sheetGutterPx }]}>{props.children}{props.dock}</View>
        : <View style={styles.pane}>
            <ScrollView testID="execution-run-start-form" style={styles.scroll} contentContainerStyle={styles.root}
                keyboardShouldPersistTaps="handled">{props.children}</ScrollView>
            <KeyboardStickyFooter testID="execution-run-start-dock" style={styles.dock}>{props.dock}</KeyboardStickyFooter>
        </View>;
}

/** What stopped a start: its typed refusal, or the Home that never answered. The failure owner words both. */
function readStartFailure(cause: unknown): ActionExecuteFailure | null {
    const refusal = readActionFailureEnvelope(cause);
    const unreachable = refusal ? null : readServerUnreachableFetchCode(cause);
    return unreachable ? { ok: false, errorCode: unreachable, error: unreachable } : refusal;
}

/** A quote and the question under it, as the Agent reads them. */
function withSelectionContext(quote: string | null, question: Readonly<{ text: string; mentions: readonly ComposerStructuredInputMention[] }>) {
    const text = quote ? `${quote}\n\n${question.text}` : question.text;
    return { text, mentions: reconcileStructuredInputMentionsWithText({ previousText: question.text, nextText: text, mentions: question.mentions }) };
}

/** A review's scope fields: What to review (ReviewStartSubject) asks these, Advanced asks the rest. */
function isReviewScopeFieldPath(path: string): boolean {
    return path === 'changeType' || path === 'base' || path.startsWith('base.');
}

const stylesheet = StyleSheet.create((theme) => ({
    // The view owns its gutter and its one scroll, so the Details pane and the phone Start sheet frame
    // it the same way (lab flRun `review`/`reviewP`): the start reads from the top, under the header.
    pane: {
        flex: 1,
        minHeight: 0,
    },
    scroll: {
        flex: 1,
    },
    reviewProfiles: { padding: theme.space.s12, paddingBottom: 0 },
    dock: {
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s12,
    },
    // The footer's Machine chip with its state word (lab `start-unavailable`: "MacBook Pro · Offline").
    footerWhere: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1 },
    footerState: { color: theme.colors.text.tertiary },
    sheetFooter: { gap: theme.space.s8 },
    root: {
        flexGrow: 1,
        gap: theme.space.s12,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s8,
        paddingBottom: theme.space.s16,
    },
    // The participant composer brings the transcript column's gutter; inside the form it hangs that
    // gutter so its card shares the one edge with the lead, Who answers and the foot.
    composerHang: {
        marginHorizontal: -COMPOSER_CONTENT_HORIZONTAL_INSET,
    },
    memberTitle: {
        color: theme.colors.text.primary,
        paddingHorizontal: theme.space.s12,
        paddingTop: theme.space.s12,
    },
    // The options popover gives its content no inset of its own.
    setupPanel: { padding: theme.space.s8 },
    foot: {
        color: theme.colors.text.secondary,
        ...Typography.variant('meta'),
    },
}));

export const SessionInteractiveExecutionRunDraftView = React.memo((props: Readonly<{
    sessionId: string | null;
    workspace?: Readonly<{ machineId: string; cwd: string; workspaceId?: string }>;
    serverId?: string | null;
    onRunStarted: (
        runId: string,
        recovery?: ExecutionRunInputRecovery,
        presentation?: ExecutionRunStartedPresentation,
    ) => void;
    /** A modal host closes after a Review is accepted, before navigation to its Artifact. */
    onStartAccepted?: () => void;
    /**
     * Host-provided text. Without a `launchOrigin` it seeds the composer. With a Discussion
     * `launchOrigin` it is the selected messages: shown as the draft's context (never as text the
     * person writes their question around) and sent to the agent ahead of the prompt.
     */
    initialText?: string;
    /** Host context seeds the existing Run draft; retained edits still win on reopen. */
    initialActionInput?: Readonly<Record<string, unknown>>;
    comparisonReview?: ComparisonReviewDraftInput | null;
    /** Host selection authors through this form without starting a Review. */
    reviewSelectionProjection?: ReviewInputSelectionProjection;
    capturedSubjectLabel?: string | undefined;
    selectionIsCurrent?: () => boolean;
    onLaunchSelection?: (selection: ReviewInputSelection) => void;
    launchOrigin?: DiscussionSelectionSourceV1 & Readonly<{ draftCorrelationId: string }>;
    autoFocusComposer?: boolean;
    /**
     * What the first message starts (lab `convo-S1`–`S3`): a review, a plan or a delegated task
     * through their canonical Actions, or — without an intent — a plain conversation that stays
     * open beside the Session. Either way nothing exists until the first Send.
     */
    intent?: ExecutionRunIntent | null;
    /** A conversation the person opened as a handed-off task: it starts the same way and says so in a task's words. */
    asTask?: boolean;
    /** The Agent a start without a Session of its own begins with, when it can run there. */
    preferredAgentTargetKey?: string | null;
    /**
     * A role the start begins with (Second opinion: a review run by `second_opinion`). The person
     * can still change it from the start's Role chip or engine popover.
     */
    roleId?: string | null;
    /** The Subagent row of this Session's crew a delegated task starts as. Its own Setup runs until the person picks an Agent. */
    crewRowId?: string | null;
    /** The Session's Run QA sheet, whose unsent work is kept apart from the ordinary Review's. */
    runQa?: boolean;
    /** What the tab calls this start ("Second opinion"); the heading says the same, never a second name. */
    heading?: string | null;
    /**
     * A sheet hosts this Review start (lab `start-sheet`): its band names it, and its footer carries the Machine,
     * Save as workflow, Cancel and the Start primary, which sends the composer's draft through its own submission.
     */
    sheet?: Readonly<{ onFooterChange: (footer: React.ReactNode) => void; onCancel: () => void;
        /** What the sheet's head says follows the steps: a review, a review with testers, or Run QA. */
        onHeadChange?: (head: ReviewStartSheetHead) => void }>;
}>) => {
    const router = useRouter();
    const mounted = useMountedRef();
    const reviewCancelRef = React.useRef<AbortController | null>(null);
    const destinationFocus = useDestinationFocusSignal();
    const isDestinationFocused = useDestinationInstance(destination => destination?.isFocused);
    const layoutPresentation = useLayoutPresentationSignal();
    const launcherPresentation = React.useMemo(() => allSignals(destinationFocus, layoutPresentation), [destinationFocus, layoutPresentation]);
    const intent = props.intent ?? null;
    const optionsIntent: ExecutionRunIntent = intent ?? 'delegate';
    const wordsIntent = intent ?? (props.asTask ? 'delegate' as const : null);
    const styles = stylesheet;
    const selectionContext = props.launchOrigin ? props.initialText?.trim() || null : null;
    const composerInitialText = props.launchOrigin ? undefined : props.initialText;
    const { theme } = useUnistyles();
    const explicitServerId = props.serverId?.trim() || null;
    const preferredServerId = usePreferredServerIdForSession({
        serverId: explicitServerId,
        sessionId: props.sessionId ?? '',
    });
    const serverId = props.sessionId === null ? explicitServerId : preferredServerId;
    const [chosenWorkspace, setChosenWorkspace] = React.useState<typeof props.workspace>();
    const choosingReviewWorkspace = intent === 'review' && props.sessionId === null && !props.workspace && !props.comparisonReview;
    // A Review started outside a Session opens where New Session would, until the person chooses its place.
    const { binding: placeLifetime } = useServerCredentialAccountScopeBinding(choosingReviewWorkspace ? serverId : null);
    const startingPlace = useDiscussionWorkflowProject(placeLifetime, choosingReviewWorkspace).target;
    const startingWorkspace = React.useMemo(() => startingPlace && isWorkflowProjectTarget(startingPlace)
        ? { machineId: startingPlace.machineId, cwd: startingPlace.directory } : undefined, [startingPlace]);
    const workspace: typeof props.workspace = chosenWorkspace ?? props.workspace ?? startingWorkspace;
    const selectingReviewInput = props.reviewSelectionProjection !== undefined;
    const choosingDetachedWorkspace = props.sessionId === null && !props.comparisonReview && !selectingReviewInput;
    const choosingReviewSelectionWorkspace = choosingReviewWorkspace && selectingReviewInput;
    const reviewMachines = useMachineListForServer(serverId ?? '', choosingReviewSelectionWorkspace);
    const runtimeSessionId = selectingReviewInput ? null : props.sessionId;
    const credentialSelectionOnly = props.reviewSelectionProjection === 'executionRunLaunch';
    // A repository Hunt workflow keeps who reviews, the steps, the Focus and the folder; what follows is the workflow's own.
    const repositoryComposition = props.reviewSelectionProjection === 'composition' && props.initialActionInput?.scope === 'repository';
    const launcher = useExecutionRunLaunchContext(props.sessionId, serverId, workspace, runtimeSessionId === null);
    const { session, accountBinding, accountLifetime, exactSettings, settings, profileCatalogReady, acpCatalogSnapshot, enabledAgentIds, defaultBackend,
        backendTarget, inheritedModelSelection, inheritedConnectedAccountModel, inheritedOptionValues, inheritedTeamCredentialModel, resolveInheritedModelLabel, inheritedRoutePresentation, inheritedConnectedServicesSelection, machineId, machineReachable, machineReachability, bringsOwnAgents, startAction, startSharedSessionDraft, detachedProtocol, detachedWakeMachineName } = launcher;
    const wakesDetachedMachine = !selectingReviewInput && detachedWakeMachineName !== null;
    const sharedSession = session != null && isSessionAccessRecipient(session.access, session.accessLevel);
    const usesSessionSelection = !intent && sharedSession;
    const sharedMetadata = React.useMemo(() => usesSessionSelection
        ? StoredSessionSharedMetadataV1Schema.safeParse(session?.metadata).data : undefined, [session?.metadata, usesSessionSelection]);
    const sharedAgent = sharedMetadata?.agentPresentation;
    const [mountedComposerRef, setMountedComposerRef] = React.useState<Extract<ComposerRefV1, { kind: 'participantMessage' | 'newSession' }> | null>(null);
    const initialComposerFocusApplied = React.useRef(false);
    const sessionLaunchability = useSessionExecutionRunLaunchability(
        runtimeSessionId ?? '',
        runtimeSessionId === null ? null : session,
        serverId,
    );
    const readsMachineInventory = Boolean(machineId && !wakesDetachedMachine);
    const { state: machineCapabilitiesState, refresh: refreshMachineCapabilities } = useDaemonScopedMachineCapabilitiesCache({
        machineId,
        enabled: readsMachineInventory,
        ...(serverId ? { serverId } : {}),
        request: { requests: [{ id: 'tool.executionRuns', ...(runtimeSessionId ? { params: { sessionId: runtimeSessionId } } : {}) }] },
    });
    const executionRunsEnabled = useFeatureEnabled('execution.runs', { scopeKind: 'spawn', serverId });
    const startsUnreadMachine = intent !== 'review'
        && (wakesDetachedMachine || (runtimeSessionId !== null && sessionLaunchability.startsUnreadMachine));
    const canLaunchExecutionRuns = runtimeSessionId === null
        ? executionRunsEnabled === true && (wakesDetachedMachine || (machineReachable && detachedProtocol?.result.ok === true))
        : sessionLaunchability.canLaunchExecutionRuns || startsUnreadMachine;
    const launchUnavailableReason = runtimeSessionId === null
        ? executionRunsEnabled !== true ? 'notEnabled' : !wakesDetachedMachine && machineReachability === 'unreachable' ? 'machineOffline' : null
        : sessionLaunchability.launchUnavailableReason;
    const executionRunsBackends = runtimeSessionId === null
        ? wakesDetachedMachine ? null : extractExecutionRunsBackendsFromMachineCapabilitiesState(machineCapabilitiesState) ?? {}
        : sessionLaunchability.executionRunsBackends;
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        sections: DAEMON_AGENT_CATALOG_SECTIONS,
        machineId,
        serverId: serverId ?? null,
        enabled: readsMachineInventory,
    });
    // Which Agents the Machine really has; the New Session picker reads the same inventory.
    const machineAgents = useMachineAgents({ machineId, serverId, load: readsMachineInventory });
    const browserContextRuntime = useSessionBrowserContextRuntimeContext();
    const [phase, setPhase] = React.useState<'idle' | 'starting' | 'reconciling' | 'unresolved' | 'unconfirmed'>('idle');
    const [attemptFixRounds, setAttemptFixRounds] = React.useState<number>();
    const startingText = wakesDetachedMachine ? describeNewSessionStart(detachedWakeMachineName) : t('sessionDrafts.executionRunStart.starting');
    const [error, setError] = React.useState<string | ActionExecuteFailure | null>(null);
    const failurePresentation = error && typeof error !== 'string' ? presentActionExecutionFailure(error,
        t('common.requestFailed'), { reviewStart: intent === 'review' }) : null;
    const projectDraftWorkspace = props.sheet && intent === 'review' && props.sessionId === null && !selectingReviewInput
        && props.workspace && !readReviewLauncherSteps(props.initialActionInput ?? {}).some(step => isReviewTryItStep(step) && step.tryIt.exploreApp)
        ? props.workspace : null;
    const projectDraftKey = useReviewStartProjectMemoryKey(accountLifetime?.scope ?? null, projectDraftWorkspace
        ? { kind: 'detached', machineId: projectDraftWorkspace.machineId, directory: projectDraftWorkspace.cwd } : null);
    const retainProjectInput = useEventCallback((draft: Record<string, unknown>) => projectUnsentReviewInput(draft, resolveReviewProfile));
    const launcherDraftKey = executionRunLauncherDraftKey({
        intent,
        roleId: props.roleId,
        crewRowId: props.crewRowId,
        discussionCorrelationId: props.launchOrigin?.draftCorrelationId,
        comparisonReview: props.comparisonReview ?? undefined,
        runQa: props.runQa ?? (projectDraftWorkspace !== null && !props.comparisonReview && isRunQaReviewInput(props.initialActionInput)),
    });
    const launcherDraft = useExecutionRunLauncherDraft({
        lifetime: accountLifetime,
        sessionId: selectingReviewInput ? null : props.sessionId,
        draftKey: launcherDraftKey,
        projectDraft: projectDraftKey ? { projectKey: projectDraftKey, retainInput: retainProjectInput } : undefined,
        actionId: resolveExecutionRunLauncherActionId(optionsIntent),
        comparisonReview: props.comparisonReview ?? undefined,
        correlationId: props.launchOrigin?.draftCorrelationId,
        createDefaultInput: () => {
            const defaults = buildExecutionRunActionDraftInputForUi({
                actionId: resolveExecutionRunLauncherActionId(optionsIntent),
                sessionId: props.sessionId,
                // A review asks who reviews; it never silently picks the Session's own Agent.
                defaultBackendTarget: intent === 'review' ? null : backendTarget,
                defaultBackendId: defaultBackend?.defaultBackendId ?? null,
                instructions: '',
                // The Report chip sends the Account's existing default explicitly.
                extra: {
                    ...props.initialActionInput,
                    ...(props.comparisonReview?.preselectedEngineIds && !props.initialActionInput?.reviewers
                        ? { reviewers: props.comparisonReview.preselectedEngineIds.map(engineId => ({ kind: 'engine', engineId })) } : {}),
                    ...(props.sessionId === null && props.workspace ? { cwd: props.workspace.cwd } : {}),
                    ...(props.roleId ? { roleId: props.roleId } : {}),
                    ...(props.crewRowId ? { crewRowId: props.crewRowId } : {}),
                    notifyParentOnCompletion: props.sessionId === null ? false : resolveExecutionRunNotifyParentDefaultV1({
                        runClass: intent ? 'bounded' : 'long_lived',
                        accountDefault: settings.executionRunsNotifyParentOnCompletionDefault,
                    }),
                },
            });
            if (!props.crewRowId) return defaults;
            // The row decides its Agent and permission; a default sent here would replace them.
            const { permissionMode: _permission, ...rest } = followExecutionRunCrewRowSetup(defaults);
            return rest;
        },
    });
    const { identity, setIdentity, actionInput, setActionInput: setNormalizedActionInput, setUserActionInput: setActionInput } = launcherDraft;
    const improvingReview = intent === 'review' && !selectingReviewInput && props.sessionId !== null
        && actionInput.then === 'improve' && canReviewLauncherImprove(actionInput);
    const improveDefaults = useSessionManagedDefaults({ session, serverId: serverId ?? '', enabled: improvingReview });
    const roundsDraft = actionInput.automaticFixRounds;
    const requestedRounds = roundsDraft === undefined ? undefined
        : readReviewLauncherFixRounds(roundsDraft) ?? REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1;
    const automaticFixRounds = improvingReview
        ? resolveReviewImproveFixRoundsV1(improveDefaults.read.context, requestedRounds,
            readSessionOwnLeveledSettingV1(improveDefaults.ownerMetadata, 'automaticFixRounds')) : undefined;
    const fixedRounds = automaticFixRounds?.ok === true && automaticFixRounds.lock !== null;
    const invalidFixRounds = improvingReview && !fixedRounds && requestedRounds !== undefined
        && (!Number.isSafeInteger(requestedRounds) || requestedRounds < 0 || requestedRounds > REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1);
    const displayedFixRounds = automaticFixRounds?.ok ? automaticFixRounds.rounds : undefined;
    const fixRoundsText = invalidFixRounds ? String(roundsDraft)
        : displayedFixRounds === undefined || displayedFixRounds === REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1 ? '' : String(displayedFixRounds);
    const submittedFixRounds = improvingReview && !fixedRounds ? requestedRounds : undefined;
    const reviewInventory = useReviewEngineInventory({
        scope: reviewScopeForInput(actionInput),
        actionInput,
        enabled: intent === 'review',
        deferUntilStart: wakesDetachedMachine,
        sessionId: props.sessionId,
        machineId: machineId ?? undefined,
        machineReachable,
        serverId,
        accountBinding,
    });
    const readReviewInventory = reviewInventory.read;
    const reviewEngineInventory = reviewInventory.status === 'ready' ? reviewInventory.inventory : undefined;
    const reviewProfileRefusal = React.useMemo(() => {
        if (intent !== 'review' || !reviewEngineInventory) return null;
        const reviewers = readReviewLauncherSteps(actionInput).flatMap(step => step.reviewers);
        const refused = reviewers.find(reviewer => isReviewLauncherReviewerUnavailable(reviewEngineInventory, reviewer));
        if (refused?.kind !== 'engine') return null;
        const noneCanRun = !reviewers.some(reviewer => reviewer.kind !== 'person' && !isReviewLauncherReviewerUnavailable(reviewEngineInventory, reviewer));
        const code = readReviewInventoryItemForReviewer(reviewEngineInventory, refused)?.unavailableCode;
        return code ? { error: code, failure: { ok: false as const, error: code, errorCode: code }, noneCanRun }
            : { error: t('common.unavailable'), noneCanRun };
    }, [actionInput, intent, reviewEngineInventory]);
    const comparisonReview = useComparisonReviewDraft({
        sessionId: props.sessionId,
        machineId: machineId ?? undefined,
        serverId,
        comparisonReview: props.comparisonReview ?? null,
        actionInput,
        setActionInput,
        reviewInventory,
    });
    const options = useExecutionRunLauncherOptionsModel({
        sessionId: props.sessionId,
        intent: optionsIntent,
        actionInput,
        setActionInput: setNormalizedActionInput,
        setUserActionInput: setActionInput,
        singleTarget: intent !== 'review',
        enabledAgentIds,
        executionRunsBackends,
        reviewEngines: reviewEngineInventory?.items,
        acpCatalogSnapshot,
        initialBackendTarget: backendTarget,
        preferredAgentTargetKey: props.preferredAgentTargetKey,
        inheritedModelSelection,
        inheritedTeamCredentialModel,
        inheritedRoutePresentation,
        inheritedConnectedServicesSelection,
        fallbackAgentId: defaultBackend?.defaultAgentId ?? null,
        machineCapabilitiesState,
        mergedBackendProjectionById: daemonMergedProjection.inputs?.mergedBackendProjectionById ?? null,
        mergedProviderProjectionById: daemonMergedProjection.inputs?.mergedProviderProjectionById ?? null,
        machineAgents: machineAgents.agents,
        bringsOwnAgents,
        startsUnreadMachine,
        backendEnabledByTargetKey: settings.backendEnabledByTargetKey,
    });
    const reviewProjectDirectory = workspace?.cwd ?? (session ? readSessionOwnerMetadataView(session)?.path : null);
    const sharesProjectDraftKey = projectDraftWorkspace !== null
        && projectDraftWorkspace.machineId === machineId && projectDraftWorkspace.cwd === reviewProjectDirectory;
    const selectedReviewProjectKey = useReviewStartProjectMemoryKey(accountLifetime?.scope ?? null,
        intent !== 'review' || selectingReviewInput || sharesProjectDraftKey ? null : props.sessionId !== null ? { kind: 'session', session }
            : machineId && reviewProjectDirectory ? { kind: 'detached', machineId, directory: reviewProjectDirectory } : null);
    const reviewProjectKey = sharesProjectDraftKey ? projectDraftKey : selectedReviewProjectKey;
    const reviewMemoryScope = accountLifetime?.scope;
    const rememberedReviewOptions = React.useMemo(() => reviewMemoryScope && reviewProjectKey
        ? readLastReviewOptions(reviewMemoryScope, reviewProjectKey) : undefined, [reviewMemoryScope, reviewProjectKey]);
    const resolveReviewProfile = React.useCallback((reviewer: Parameters<typeof resolveReviewLauncherProfile>[0]) =>
        resolveReviewLauncherProfile(reviewer, options.backendChoices, options.profileChoices, reviewEngineInventory),
    [options.backendChoices, options.profileChoices, reviewEngineInventory]);
    const rememberableReviewOptions = React.useCallback((reviewer: Parameters<typeof resolveReviewLauncherProfile>[0]) =>
        rememberedReviewOptions ? readRememberedReviewOptions(rememberedReviewOptions, resolveReviewProfile(reviewer)) : undefined,
    [rememberedReviewOptions, resolveReviewProfile]);
    const crewRowId = readExecutionRunCrewRowId(intent, actionInput);
    const crewRow = useExecutionRunCrewRow({ crewRowId, session, serverId, scope: accountBinding?.scope ?? null,
        sessionAgentTitle: options.initialBackendChoice?.title ?? null });
    const sessionAgentId = session ? readSessionPresentationAgentId(session) : null;
    const crewRowRefusal = crewRowId && error && typeof error !== 'string' ? describeCrewRowStartRefusal(error.errorCode, error.details) : null;
    // A Review asked only of people starts no Run.
    const startsRun = intent !== 'review' || reviewReviewerIdsForStartV1({
        reviewers: readReviewLauncherReviewers(actionInput), steps: readReviewLauncherSteps(actionInput).filter(isStartedReviewStep),
    }).length > 0;
    // The sheet keeps an unconfirmed Review's request, so the same press finds it. Another Run in a Session isn't kept: its Runs show it.
    const unconfirmed = error && typeof error !== 'string' && isActionOutcomeUnknownErrorCodeV1(error.errorCode);
    const failureReason = unconfirmed && intent === 'review' ? t('sessionDrafts.executionRunStart.reviewUnconfirmed')
        : unconfirmed && props.sessionId !== null ? t('sessionDrafts.executionRunStart.submittedUnknown') : crewRowRefusal ?? failurePresentation?.reason ?? null;
    const errorMessage = typeof error === 'string' ? error : failureReason;
    // Start sits in the sheet's footer, so a refusal below the fold would leave the press unanswered.
    const errorRef = useRevealSelectedRow<View>(errorMessage, true);
    const childChoice = useExecutionRunChildChoice();
    const reviewOptions = useReviewExecutionRunLaunchOptions({
        launcher,
        sessionId: props.sessionId,
        serverId,
        backendChoices: options.backendChoices,
        modelAgentTargetKey: options.modelAgentTargetKey,
        actionInput,
        setActionInput,
        inheritedSelection: options.inheritedDraftTeamCredentialModel,
        onSelectionChange: () => setError(null),
        busy: phase !== 'idle' && phase !== 'unconfirmed',
    });
    const { teamCredential, secretState: secretOverlayState } = reviewOptions;
    const machine = useExecutionRunMachineName(session, serverId, workspace?.machineId);
    const sleepingMachine = useSleepingMachine(serverId ?? null, machine.machineId);
    const runIdRef = React.useRef<string | null>(null);
    const notifiedRunIdRef = React.useRef<string | null>(null);
    const submitInFlightRef = React.useRef(false);
    const startedTitleRef = React.useRef<string | null>(null);
    const notifyRunStarted = React.useCallback((runId: string, recovery?: ExecutionRunInputRecovery) => {
        if (notifiedRunIdRef.current === runId) return;
        notifiedRunIdRef.current = runId;
        const presentation: ExecutionRunStartedPresentation = { title: startedTitleRef.current,
            ...(props.sessionId === null && chosenWorkspace ? { detachedWorkspace: chosenWorkspace } : {}) };
        props.onRunStarted(runId, recovery, presentation);
    }, [chosenWorkspace, props.onRunStarted, props.sessionId]);

    const findCorrelatedRun = React.useCallback(async (): Promise<string | null> => {
        // Detached external starts carry no Session correlation contract. An unknown
        // outcome remains explicitly unresolved instead of guessing from another Run.
        if (props.sessionId === null) return null;
        setPhase('reconciling');
        const listed = await sessionExecutionRunList(
            props.sessionId,
            {},
            serverId ? { serverId } : undefined,
        );
        if (!('runs' in listed)) return null;
        const matches = listed.runs.filter((run) => {
            const launchOrigin = run.launchOrigin;
            if (
                !launchOrigin
                || launchOrigin.kind === 'external'
                || launchOrigin.draftCorrelationId !== identity.correlationId
            ) {
                return false;
            }
            return props.launchOrigin
                ? launchOrigin.kind === 'discussion'
                    && launchOrigin.serverId === props.launchOrigin.serverId
                    && launchOrigin.discussionId === props.launchOrigin.discussionId
                    && launchOrigin.messageIds.length === props.launchOrigin.messageIds.length
                    && launchOrigin.messageIds.every((messageId, index) => messageId === props.launchOrigin?.messageIds[index])
                : launchOrigin.kind === 'session'
                    && launchOrigin.sessionId === props.sessionId;
        });
        return matches.length === 1 ? matches[0]!.runId : null;
    }, [identity.correlationId, props.launchOrigin, props.sessionId, serverId]);

    const { items: roles, status: rolesStatus } = useRoleRailCatalog();
    const reviewFileChangers = React.useMemo(() => intent === 'review'
        ? readReviewLauncherFileChangers(actionInput, options.backendChoices, roles) : null, [actionInput, intent, options.backendChoices, roles]);
    const reviewSessionRoute = React.useMemo(() => backendTarget ? {
        agentTargetKey: buildBackendTargetKeyV2(backendTarget),
        selection: inheritedConnectedAccountModel ?? inheritedModelSelection, label: resolveInheritedModelLabel(inheritedModelSelection),
        connectedServices: inheritedConnectedServicesSelection, teamCredentialModel: inheritedTeamCredentialModel,
    } : undefined, [backendTarget, inheritedConnectedAccountModel, inheritedModelSelection, inheritedConnectedServicesSelection, inheritedTeamCredentialModel, resolveInheritedModelLabel]);
    const [tryItServices, setTryItServices] = React.useState<readonly ReviewTryItService[]>(NO_TRY_IT_SERVICES);
    const reviewTryIt = React.useMemo(() => ({ services: tryItServices, onServicesChange: setTryItServices }), [tryItServices]);
    const shownTryItApp = tryItServices[0]?.url ?? null;
    const shownTryItAppName = tryItServices[0]?.name;
    const reviewStartsApart = React.useMemo(() => intent === 'review'
        && reviewLauncherRolesStartApart(settleReviewLauncherTryItApp(actionInput, shownTryItApp)),
    [actionInput, intent, shownTryItApp]);
    const reviewInheritedModel = React.useMemo(() => intent === 'review'
        ? { ...(reviewSessionRoute ?? { selection: null, label: null }), rolesStartApart: reviewStartsApart, inventory: reviewEngineInventory,
            engineRoles: new Map(roles.flatMap(role => role.agentTargetKey ? [[role.roleId, role.engineLabel] as const] : [])) } : undefined,
    [intent, reviewEngineInventory, reviewSessionRoute, reviewStartsApart, roles]);

    // A folder review that composes a Workflow needs the requester's own computer when the selected one is Restricted.
    const reviewWorkspaceMachineId = !selectingReviewInput && props.sessionId === null && startsRun && reviewStartsApart
        ? workspace?.machineId : undefined;
    const reviewWorkspaceScope = reviewWorkspaceMachineId ? accountLifetime?.scope : undefined;
    const reviewMachineSubscription = React.useMemo(() => ({
        machines: reviewWorkspaceMachineId ? [reviewWorkspaceMachineId] : [],
        machineListByServerId: resolveSessionListHomeSubscriptionKeys(reviewWorkspaceScope?.serverId),
    }), [reviewWorkspaceMachineId, reviewWorkspaceScope?.serverId]);
    const reviewOnForeignRestrictedComputer = useStorage(state => Boolean(reviewWorkspaceMachineId && reviewWorkspaceScope
        && isForeignMachineRestricted(resolveMachineForActiveServerFromState(state, reviewWorkspaceMachineId, reviewWorkspaceScope),
            reviewWorkspaceScope.accountId)), reviewMachineSubscription);
    const reviewAccountMode = useAccountEncryptionMode({
        enabled: reviewOnForeignRestrictedComputer,
        binding: reviewOnForeignRestrictedComputer ? accountLifetime : null,
    });
    const reviewKind = intent !== 'review' ? null : reviewLauncherRunsOnlyTryIt(actionInput) ? 'qa' as const
        : readReviewLauncherSteps(actionInput).some(isReviewTryItStep) ? 'reviewAndTry' as const : 'review' as const;
    // What reviewers, or testers alone, are asked when the person writes nothing.
    const reviewsDocument = intent === 'review' && readReviewLauncherDocument(actionInput) !== null;
    const choosesFeatures = !selectingReviewInput && !reviewsDocument
        && (reviewKind === 'qa' || reviewKind === 'reviewAndTry');
    const wholeWorkingTree = isReviewWorkingTreeDraft(actionInput);
    const reviewComparison = React.useMemo(() => props.comparisonReview ?? (wholeWorkingTree && reviewProjectDirectory
        ? { cwd: reviewProjectDirectory, comparison: { kind: 'workingTree' as const } } : null),
    [props.comparisonReview, reviewProjectDirectory, wholeWorkingTree]);
    const featureSelection = useReviewStartFeatures({
        account: accountLifetime, presentation: launcherPresentation, comparison: reviewComparison, sessionId: props.sessionId,
        subject: !choosesFeatures ? null
            : (workspace || props.sessionId === null) && machineId && reviewProjectDirectory
                ? { kind: 'detached', machineId, directory: reviewProjectDirectory }
                : { kind: 'session', session },
    });
    const defaultReviewInstructions = t(reviewsDocument ? 'documentReview.instructions' : reviewKind === 'qa' ? 'reviewWalkthrough.start.tryIt.defaultInstructions' : 'reviewWalkthrough.dialog.defaultInstructions');
    const reviewFailure = reviewProfileRefusal?.failure ?? comparisonReview.fields.failure;
    const reviewError = reviewProfileRefusal?.error ?? comparisonReview.fields.error;
    const chooseWho = t(reviewKind === 'qa' ? 'reviewWalkthrough.start.tryIt.testerNeeded' : 'agentStart.chips.reviewerNeeded');
    const tryItBlock = reviewLauncherNeedsTryItApp(actionInput, shownTryItApp) ? t('reviewWalkthrough.start.tryIt.notReady') : null;
    const reviewRefusalWords = (startsRun && reviewInventory.status === 'error') || reviewProfileRefusal?.noneCanRun
        ? (reviewFailure ? presentActionExecutionFailure(reviewFailure).reason : reviewError) ?? t('common.requestFailed') : null;
    const retryReviewInventory = reviewProfileRefusal ? reviewInventory.refresh : comparisonReview.fields.onRetry;
    // One Retry asks again for everything this start still has no answer to.
    const retryUnansweredReads = useEventCallback(() => {
        retryReviewInventory?.();
        if (detachedProtocol?.lost) detachedProtocol.refresh();
        if (readsMachineInventory && resolveExecutionRunsCapabilityRead(machineCapabilitiesState) === 'unreadable') refreshMachineCapabilities();
    });
    const retryUnanswered = retryReviewInventory || detachedProtocol?.lost ? retryUnansweredReads : undefined;
    const reviewStartBlock = intent !== 'review' || selectingReviewInput ? null
        // A sleeping Machine names no running app either, so its testers need the address typed.
        : automaticFixRounds?.ok === false ? describeUnreadFixedReviewRounds(automaticFixRounds.issue)
        : invalidFixRounds ? t('workflows.editor.wholeNumberRequired')
        : reviewAccountMode === 'e2ee' ? t('workflows.problem.reviewWorkflowNeedsOwnMachine')
        : reviewOnForeignRestrictedComputer && reviewAccountMode === null ? reviewRefusalWords ?? t('runPage.launcher.checking')
        : wakesDetachedMachine ? tryItBlock
        : startsRun && reviewInventory.status !== 'ready' && reviewInventory.status !== 'error'
            ? t('runPage.launcher.checking')
            : reviewRefusalWords ?? tryItBlock
                ?? (props.comparisonReview != null && !comparisonReview.plan.canStart ? chooseWho : null);
    const reviewStartBlocked = reviewStartBlock !== null;
    /**
     * A review, plan or delegated task: the first message is its instructions, started through the
     * canonical Action (several reviewers fan out there). The captured message is accepted only once
     * the Action returns a Run; a refusal leaves the draft as it was.
     */
    const submitBoundedStartRef = React.useRef<((
        boundedIntent: ExecutionRunIntent,
        submission: ParticipantComposerPreparedSubmission,
        retry?: BoundedStartRetry,
    ) => Promise<void>) | undefined>(undefined);
    const submitBoundedStart = React.useCallback(async (
        boundedIntent: ExecutionRunIntent,
        submission: ParticipantComposerPreparedSubmission,
        retry?: BoundedStartRetry,
    ) => {
        if (submitInFlightRef.current) throw new Error(t('common.loading'));
        if (!retry && reviewStartBlocked) throw new ParticipantComposerSubmissionHeld();
        const targetFieldPath = resolveExecutionRunTargetFieldPath(boundedIntent);
        const draftInput: Record<string, unknown> = {
            ...comparisonReview.launchInput,
            instructions: submission.text,
            ...(secretOverlayState.overlay ? { secretReferenceOverlay: secretOverlayState.overlay } : {}),
        };
        const { automaticFixRounds: retryFixRounds, ...retryReviewInput } = retry?.reviewInput ?? {};
        const compiled = boundedIntent === 'review' ? compileReviewLauncherInput(
            settleReviewLauncherTryItApp(applyRememberedReviewOptions(draftInput, rememberableReviewOptions), shownTryItApp, shownTryItAppName), submission.text,
            props.sessionId && serverId ? { sessionId: props.sessionId, serverId } : null,
            readReviewLauncherFixRounds(retryFixRounds) ?? submittedFixRounds, featureSelection.chosen) : draftInput;
        const drafted = boundedIntent === 'review' && !selectingReviewInput
            ? nameReviewLauncherAgentDefaults(compiled, options.backendChoices, reviewInheritedModel) : compiled;
        // A chosen default or model is a fresh start of the one refused target it answers (D9).
        const input = retry
            ? applyExecutionRunChildSelection(boundedIntent === 'review'
                ? selectReviewLauncherRetryReviewers({ ...retryReviewInput, ...drafted,
                    reviewers: retryReviewInput.reviewers ?? drafted.reviewers }, retry.targetKeys)
                : { ...drafted, [targetFieldPath]: retry.targetKeys }, retry.selection)
            : drafted;
        const selectionCapture = launcherDraft.captureSelection();
        const validationError = resolveActionInputValidationError({
            sessionId: props.sessionId,
            input,
            spec: options.actionSpec as never,
            fields: options.fields as never,
        });
        if (validationError) {
            setError(validationError);
            throw new ParticipantComposerSubmissionHeld();
        }
        if (!accountLifetime?.isCurrent() || !secretOverlayState.readiness.ok || !teamCredential.available) {
            throw new Error(t('common.unavailable'));
        }
        submitInFlightRef.current = true;
        if (boundedIntent === 'review') featureSelection.finish();
        childChoice.begin();
        setError(null);
        setAttemptFixRounds(boundedIntent === 'review' ? readReviewLauncherFixRounds(input.automaticFixRounds) ?? displayedFixRounds : undefined);
        setPhase('starting');
        // A comparison and a selection belong to their page; a plain Review start outlives it, except for Cancel.
        const reviewCancel = boundedIntent === 'review' && !props.comparisonReview && !props.reviewSelectionProjection ? new AbortController() : null;
        reviewCancelRef.current = reviewCancel;
        let someStarted = false;
        const presentation = launcherPresentation;
        let stayedAtLaunch = presentation.get();
        const stopWatchingLaunch = boundedIntent === 'review' ? presentation.subscribe(() => {
            if (!presentation.get()) stayedAtLaunch = false;
        }) : undefined;
        const canOpenStartedReview = () => stayedAtLaunch && mounted.current && accountLifetime.isCurrent()
            && presentation.get() && (isDestinationFocused?.() ?? true);
        try {
            if (props.reviewSelectionProjection) {
                const selection = await settleReviewInputSelection({
                    launcher,
                    draft: input,
                    operationId: identity.correlationId,
                    isCurrent: props.selectionIsCurrent ?? accountLifetime.isCurrent,
                    projection: props.reviewSelectionProjection,
                });
                setPhase('idle');
                if (selection) props.onLaunchSelection?.(selection);
                else setError(t('common.unavailable'));
                return;
            }
            const comparisonSubmission = { input, instructions: submission.text, operationId: identity.correlationId };
            const comparisonStart = props.comparisonReview && boundedIntent === 'review'
                ? wakesDetachedMachine
                    ? await launcher.withAdmittedStart(options.actionId, input, identity.correlationId, async (start, signal) => {
                        const engines = await readReviewInventory(signal);
                        if (!engines.ok) throw createActionExecuteFailureError(readActionFailureEnvelope(engines) ?? {
                            ok: false, error: engines.error, errorCode: engines.errorCode ?? 'review_engines_unavailable',
                        });
                        return comparisonReview.submit({ ...comparisonSubmission, readyInventory: engines.inventory,
                            authority: { scope: accountLifetime.scope, signal },
                            start: (_actionId, preparedInput) => start(preparedInput) });
                    })
                    : await comparisonReview.submit({ ...comparisonSubmission, start: startAction })
                : null;
            if (comparisonStart && !comparisonStart.actionResult) {
                const { comparison } = comparisonStart;
                const failure = readActionFailureEnvelope(comparison);
                if (failure) throw createActionExecuteFailureError(failure);
                throw new Error(comparison.ok ? t('common.requestFailed') : comparison.error);
            }
            const result = comparisonStart?.actionResult ?? await startAction(options.actionId, input, identity.correlationId,
                undefined, reviewCancel?.signal);
            const reviewStart = boundedIntent === 'review' ? readReviewStartActionResultV1(result, {
                reviewers: readReviewLauncherReviewers(input), steps: readReviewLauncherSteps(input).filter(isStartedReviewStep),
            }) : null;
            if (reviewStart && reviewProjectKey) {
                const memory = readAcceptedReviewOptionMemory(input, reviewStart, resolveReviewProfile);
                if (Object.keys(memory).length > 0) {
                    try {
                        rememberAcceptedReviewOptions(accountLifetime.scope, reviewProjectKey, memory);
                    } catch {
                        // Device memory is best effort once the Review has started.
                    }
                }
            }
            const members = readExecutionRunFanoutMembers(result);
            if (props.sessionId === null && machineId && reviewStart?.kind !== 'workflow') {
                const owner = readServerAccountScopeOwnerLifetime(accountLifetime);
                for (const { runId } of members) {
                    if (runId) void armDetachedRunNotifications({ kind: 'execution_run', machineId, runId }, owner).catch(() => {});
                }
            }
            // A target whose Agent can't follow this Session asks D9's question, with host proof that
            // nothing started for it. Members that started keep their Runs and members of unknown
            // outcome stay unknown: the draft keeps only the refused targets, so neither starts again.
            // Each refused target asks its own question, one at a time: a choice is addressed to the one
            // Agent it names, so it resubmits that target alone while the others wait their turn.
            const startedRunId = members.find((member) => member.runId !== null)?.runId ?? retry?.startedRunId ?? null;
            someStarted = startedRunId !== null;
            const refused = [...members.filter((member) => member.choice !== null), ...(retry?.waiting ?? [])];
            if (refused.length > 0) {
                const [next, ...waiting] = refused;
                if (retry || refused.length < members.length) {
                    const refusedKeys = refused.map((member) => member.key);
                    setActionInput((previous) => ({ ...(boundedIntent === 'review'
                        ? { ...previous, reviewers: selectReviewLauncherRetryReviewers(retry?.reviewInput ?? drafted, refusedKeys).reviewers }
                        : { ...previous, [targetFieldPath]: refusedKeys }),
                        ...(comparisonStart?.capturedComparisonId ? { comparisonId: comparisonStart.capturedComparisonId } : {}),
                    }));
                }
                childChoice.offer(next!.choice, (selection) => submitBoundedStartRef.current?.(
                    boundedIntent, submission, { selection, targetKeys: [next!.key], waiting, startedRunId,
                        ...(boundedIntent === 'review' ? { reviewInput: retry?.reviewInput ?? drafted } : {}) }) ?? Promise.resolve());
                throw new ParticipantComposerSubmissionHeld();
            }
            if (reviewStart && reviewStart.kind !== 'outcome_unknown' && reviewStart.reviewRound
                && (reviewStart.kind === 'workflow' || reviewStart.runs.length > 0 || reviewStart.failed.length === 0)) {
                launcherDraft.clearAcceptedSelection(selectionCapture, submission.onOutboundHandoff());
                setPhase('idle');
                if (canOpenStartedReview()) {
                    props.onStartAccepted?.();
                    router.push(reviewViewRoute(reviewStart.reviewRound.reviewId, serverId ? { serverId } : undefined) as never);
                }
                return;
            }
            // Several reviewers start as one group (`display.groupId`); its pane shows them all, so
            // any member that started opens it, and the start is accepted. Members that didn't
            // start are said out loud, not dropped; only a start where none did is refused.
            const runId = startedRunId;
            if (!runId) {
                const failure = readActionFailureEnvelope(readActionExecutionFailureRecord(result));
                if (failure) throw createActionExecuteFailureError(failure);
                throw new Error(resolveActionExecutionFailureMessage(result, t('common.requestFailed'),
                    { reviewStart: boundedIntent === 'review' }) ?? t('common.requestFailed'));
            }
            const notStarted = members.filter((member) => member.runId === null).map((member) => (
                options.backendChoices.find((choice) => choice.targetKey === member.key || choice.backendId === member.key)?.title ?? member.key
            ));
            launcherDraft.clearAcceptedSelection(selectionCapture, submission.onOutboundHandoff());
            setPhase('idle');
            if (boundedIntent === 'review' && !canOpenStartedReview()) return;
            props.onRunStarted(runId, undefined, {
                title: resolveExecutionRunLaunchTitle({
                    intent: boundedIntent,
                    instructions: submission.displayText ?? submission.text,
                }),
                ...(props.sessionId === null && chosenWorkspace ? { detachedWorkspace: chosenWorkspace } : {}),
                ...(notStarted.length > 0 ? { reviewersNotStarted: notStarted } : {}),
                ...(comparisonStart?.comparison.ok ? {
                    comparisonId: comparisonStart.comparison.comparisonId,
                    reviewRunIds: comparisonStart.comparison.reviewRunIds,
                    narrationError: comparisonStart.comparison.narrationError,
                    walkthrough: comparisonStart.walkthrough,
                } : {}),
            });
        } catch (cause) {
            setPhase('idle');
            if (reviewCancel && !reviewCancel.signal.aborted && !mounted.current && !someStarted && readServerAccountScopeOwnerLifetime(accountLifetime).isCurrent()) {
                // The page that would show this is gone, so the App says it.
                const failure = readStartFailure(cause);
                alertActionFailure({ title: t('reviewWalkthrough.start.notStartedTitle'), code: failure?.errorCode ?? null, requestId: failure?.requestId,
                    reason: failure ? presentActionExecutionFailure(failure).reason : t('common.requestFailed') });
                throw new ParticipantComposerSubmissionHeld();
            }
            if (cause instanceof ParticipantComposerSubmissionHeld) throw cause;
            const failureLabelKey = getSessionInputFailureLabelKey(cause);
            setError(readStartFailure(cause) ?? (failureLabelKey
                ? t(failureLabelKey)
                : cause instanceof Error ? cause.message : t('common.requestFailed')));
            throw new ParticipantComposerSubmissionHeld();
        } finally {
            stopWatchingLaunch?.();
            submitInFlightRef.current = false;
        }
    }, [accountLifetime, childChoice.begin, childChoice.offer, chosenWorkspace, featureSelection.chosen, featureSelection.finish, comparisonReview.submit, comparisonReview.launchInput, isDestinationFocused, launcher, launcherPresentation, machineId, mounted, startAction, identity.correlationId, options.actionId, options.actionSpec, options.backendChoices, options.fields, props.comparisonReview, props.reviewSelectionProjection, props.selectionIsCurrent, props.onLaunchSelection, props.onRunStarted, props.onStartAccepted, props.sessionId, submittedFixRounds, displayedFixRounds, readReviewInventory, reviewEngineInventory, reviewInheritedModel, selectingReviewInput, reviewStartBlocked, reviewProjectKey, resolveReviewProfile, rememberableReviewOptions, shownTryItApp, shownTryItAppName, router, secretOverlayState.overlay, secretOverlayState.readiness.ok, teamCredential.available, wakesDetachedMachine]);

    submitBoundedStartRef.current = submitBoundedStart;

    const submitConversationStartRef = React.useRef<((submission: ParticipantComposerPreparedSubmission, childSelection?: ExecutionRunChildSelection) => Promise<void>) | undefined>(undefined);
    const submitConversationStart = React.useCallback(async (submission: ParticipantComposerPreparedSubmission,
        childSelection?: ExecutionRunChildSelection) => {
        if (submitInFlightRef.current) {
            throw new Error(t('common.loading'));
        }
        const selectionCapture = launcherDraft.captureSelection();
        const sharedStart = usesSessionSelection && accountLifetime && props.sessionId !== null
            ? { scope: accountLifetime.scope, address: { kind: 'session' as const, sessionId: props.sessionId },
                userAttemptId: identity.correlationId }
            : null;
        const structuredInput = readHappierStructuredInputV1FromMeta(submission.metaOverrides);
        const startOptions = usesSessionSelection
            ? { ok: true as const, options: { intent: 'delegate' as const, retentionPolicy: 'resumable' as const,
                runClass: 'long_lived' as const, ioMode: 'streaming' as const } }
            : options.selectedBackendChoice
            ? resolveRowlessExecutionRunStartOptions({
                choice: options.selectedBackendChoice,
                conversation: {
                    sessionId: props.sessionId,
                    text: selectionContext ? `${selectionContext}\n\n${submission.text}` : submission.text,
                    localInputId: submission.localId,
                    ...(structuredInput ? { structuredInput } : {}),
                },
                input: {
                    ...actionInput,
                    ...(secretOverlayState.overlay
                        ? { secretReferenceOverlay: secretOverlayState.overlay }
                        : {}),
                },
            })
            : { ok: false as const };
        submitInFlightRef.current = true;
        childChoice.begin();
        setError(null);
        setPhase('starting');
        let handedOff = false;
        let startIssued = false;
        let runDraftPromotion: Readonly<{
            owner: MutableComposerDocumentOwner;
            acceptedCurrentness: ComposerDraftFieldCurrentness;
        }> | null = null;
        try {
            if (!startOptions.ok || !accountLifetime?.isCurrent()
                || !usesSessionSelection && (!secretOverlayState.readiness.ok || !teamCredential.available)) {
                throw new Error(t('common.unavailable'));
            }
            let runId = runIdRef.current;
            if (!runId) {
                const intentTitle = resolveExecutionRunIntentTitle(readableMessageText(submission.displayText ?? submission.text));
                startedTitleRef.current = intentTitle;
                const launchOrigin = props.launchOrigin
                    ? { ...props.launchOrigin, draftCorrelationId: identity.correlationId }
                    : props.sessionId === null ? undefined : { kind: 'session' as const, sessionId: props.sessionId, draftCorrelationId: identity.correlationId };
                const startInput = {
                    ...startOptions.options,
                    ...(intentTitle ? { display: { title: intentTitle } } : {}),
                    // Each attempt carries its own correlation so a lost response can be
                    // reconciled; a Discussion launch keeps its selection provenance.
                    ...(launchOrigin ? { launchOrigin } : {}),
                };
                // A reopened draft can observe its issued start, but cannot replay it.
                const recovering = sharedStart && readSessionDraftLaunchCapture(sharedStart);
                const started = recovering
                    ? null
                    : sharedStart
                        ? await startSharedSessionDraft(startInput, identity.correlationId, () => {
                            captureSessionDraftLaunchCurrentness(sharedStart);
                        })
                        : await startAction('execution.run.start',
                            childSelection ? applyExecutionRunChildSelection(startInput, childSelection) : startInput,
                            identity.correlationId, launchOrigin);
                startIssued = true;
                const knownNoRun = started && !started.ok
                    && readExecutionRunStartRunCreation(started.details) === 'noRunCreated';
                const parsedStart = started?.ok ? ExecutionRunStartResponseAnswerSchema.safeParse(started.result) : null;
                if (parsedStart?.success) {
                    runId = parsedStart.data.runId;
                } else if (knownNoRun) {
                    if (sharedStart) clearSessionDraftLaunchCurrentness(sharedStart);
                } else {
                    runId = await findCorrelatedRun();
                }
                if (!runId) {
                    // The Agent can't follow this Session's route (D9): the draft stays and the
                    // chooser asks for its default or an exact model; that choice is a fresh start.
                    if (knownNoRun && !usesSessionSelection && childChoice.offer(readExecutionRunChildChoice(started), (selection) => submitConversationStartRef.current?.(submission, selection) ?? Promise.resolve())) {
                        setPhase('idle');
                        throw new ParticipantComposerSubmissionHeld();
                    }
                    // An unknown outcome is not a failure: the Run may already exist. A kept request finds it; without
                    // one the copy warns that another Start may create a second conversation.
                    const kept = !knownNoRun && launcher.keepsUnconfirmedStart();
                    setPhase(knownNoRun ? 'idle' : kept ? 'unconfirmed' : 'unresolved');
                    setError(knownNoRun ? started : t(kept ? 'sessionDrafts.executionRunStart.unconfirmed' : 'sessionDrafts.executionRunStart.unresolved'));
                    throw new ParticipantComposerSubmissionHeld();
                }
                runIdRef.current = runId;
                if (props.sessionId === null && machineId) {
                    const owner = readServerAccountScopeOwnerLifetime(accountLifetime);
                    void armDetachedRunNotifications({ kind: 'execution_run', machineId, runId }, owner).catch(() => {});
                }
            }

            if (props.sessionId === null) {
                if (!accountLifetime.isCurrent()) throw new ParticipantComposerSubmissionHeld();
                handedOff = true;
                launcherDraft.clearAcceptedSelection(selectionCapture, submission.onOutboundHandoff());
                notifyRunStarted(runId);
                setPhase('idle');
                return;
            }

            // Until the message is accepted, the Run's own draft holds all of it, the quote included.
            const runInputAttempt = {
                scope: accountLifetime.scope,
                address: { kind: 'run' as const, sessionId: props.sessionId, runId },
                userAttemptId: submission.localId,
            };
            const unsent = withSelectionContext(selectionContext, submission.draft);
            writeExistingSessionDraft({
                scope: accountLifetime.scope,
                sessionId: props.sessionId,
                runId,
                patch: {
                    text: unsent.text,
                    mentions: unsent.mentions,
                    attachments: [...submission.draft.attachments],
                },
            });
            captureSessionDraftLaunchCurrentness(runInputAttempt);
            const runDraftOwner = createRepositoryComposerDocumentOwner({
                scope: accountLifetime.scope,
                scopeLifetime: accountLifetime,
                ref: { kind: 'participantMessage', sessionId: props.sessionId, instanceId: identity.inputLocalId },
                address: runInputAttempt.address,
                isCurrent: accountLifetime.isCurrent,
            });
            const acceptedCurrentness = runDraftOwner.captureCurrentness();
            runDraftPromotion = { owner: runDraftOwner, acceptedCurrentness };

            // The selected messages travel ahead of the prompt so the agent reads both; the transcript
            // shows only what the person wrote, and the Run header shows the context as its chip.
            const outboundText = selectionContext ? `${selectionContext}\n\n${submission.text}` : submission.text;
            const outboundDisplayText = selectionContext ? submission.displayText ?? submission.text : submission.displayText;
            await sync.submitMessage(
                props.sessionId,
                outboundText,
                outboundDisplayText,
                submission.metaOverrides,
                {
                    ...(serverId ? { serverId } : {}),
                    recipient: { kind: 'execution_run', runId },
                    ...(submission.requestedAction ? { requestedAction: submission.requestedAction } : {}),
                    localId: submission.localId,
                    callerSurface: 'participant_composer',
                    onOutboundHandoff: () => {
                        handedOff = true;
                        clearSessionDraftLaunchCurrentness(runInputAttempt);
                        if (sharedStart) clearSessionDraftLaunchCurrentness(sharedStart);
                        const residual = submission.onOutboundHandoff();
                        launcherDraft.clearAcceptedSelection(selectionCapture, residual);
                        promoteAcceptedComposerDocument({
                            residual: {
                                text: residual.text,
                                structuredInputMentions: residual.mentions,
                                composerAttachments: residual.attachments,
                            },
                            destination: runDraftOwner,
                            destinationAcceptedCurrentness: acceptedCurrentness,
                        });
                    },
                },
            );
            notifyRunStarted(runId);
            setPhase('idle');
        } catch (cause) {
            const failureLabelKey = getSessionInputFailureLabelKey(cause);
            const actionFailure = readStartFailure(cause);
            const message = failureLabelKey ? t(failureLabelKey)
                : cause instanceof Error ? cause.message : t('errors.failedToSendMessage');
            if (runIdRef.current) {
                const inputFailure = cause instanceof ParticipantComposerSubmissionHeld ? undefined
                    : actionFailure
                        ?? (failureLabelKey && cause !== null && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
                            ? { ok: false as const, errorCode: cause.code, error: cause.code }
                            : message);
                const current = submission.readCurrentDraft();
                const originalInput = pluginJsonValuesEqual(submission.draft, current);
                if (!handedOff && runDraftPromotion && !originalInput) {
                    const unsent = withSelectionContext(selectionContext, current);
                    promoteAcceptedComposerDocument({
                        residual: {
                            text: unsent.text,
                            structuredInputMentions: unsent.mentions,
                            composerAttachments: current.attachments,
                        },
                        destination: runDraftPromotion.owner,
                        destinationAcceptedCurrentness: runDraftPromotion.acceptedCurrentness,
                    });
                }
                notifyRunStarted(runIdRef.current, handedOff ? undefined : {
                    retryInputLocalId: submission.localId,
                    ...(inputFailure === undefined ? {} : { inputFailure }),
                    ...(props.sessionId === null ? { initialText: current.text } : {}) });
                setPhase('idle');
            } else if (!startIssued) {
                // The refusal happened before any start reached the Home, so nothing can
                // exist to reconcile and the draft stays editable. Only a start that was
                // actually issued keeps the unresolved recovery the try block chose.
                setPhase('idle');
            }
            if (cause instanceof ParticipantComposerSubmissionHeld) throw cause;
            setError(actionFailure ?? message);
            throw new ParticipantComposerSubmissionHeld();
        } finally {
            submitInFlightRef.current = false;
        }
    }, [accountLifetime, actionInput, childChoice.begin, childChoice.offer, startAction, startSharedSessionDraft, findCorrelatedRun, identity, machineId, notifyRunStarted, options.selectedBackendChoice, props.launchOrigin, props.sessionId, secretOverlayState.overlay, secretOverlayState.readiness.ok, selectionContext, serverId, teamCredential.available, usesSessionSelection]);

    submitConversationStartRef.current = submitConversationStart;

    const submitPreparedMessage = React.useCallback(
        (submission: ParticipantComposerPreparedSubmission) => (intent
            ? submitBoundedStart(intent, submission)
            : submitConversationStart(submission)),
        [intent, submitBoundedStart, submitConversationStart],
    );

    const editable = phase === 'idle' || phase === 'unconfirmed';
    const canSendMessages = props.sessionId === null ? accountLifetime?.isCurrent() === true
        : session !== null && deriveTranscriptInteractionFromSession(session).canSendMessages;
    const capabilityRead = launchUnavailableReason !== null || canLaunchExecutionRuns === true ? 'answered'
        : detachedProtocol?.lost ? 'unreadable'
        : runtimeSessionId === null && machineReachable && detachedProtocol === null ? 'reading'
        : executionRunsBackends && Object.keys(executionRunsBackends).length > 0 ? 'answered'
        : resolveExecutionRunsCapabilityRead(machineCapabilitiesState);
    const machineOffline = launchUnavailableReason === 'machineOffline' || (capabilityRead !== 'answered' && machineReachability === 'unreachable');
    const sleeping = machineOffline ? sleepingMachine : null;
    const checkingCapabilities = !machineOffline && capabilityRead === 'reading';
    const blockedReason = machineOffline
        ? sleeping?.title ?? t('agentStart.offline', { machine: machine.name })
        : launchUnavailableReason !== null ? t(UNAVAILABLE_REASON_KEYS[launchUnavailableReason])
        : checkingCapabilities ? t('runPage.launcher.checking')
        : capabilityRead === 'unreadable' ? t('machineAgents.unknown')
        : canLaunchExecutionRuns !== true ? t('runPage.launcher.unavailableReason')
        : null;
    // The reviewers' read got no answer either: the notice above already says why, with its Retry.
    const lostReadWords = detachedProtocol?.lost && !machineOffline ? reviewRefusalWords ?? blockedReason : null;
    const reviewerNeeded = options.targetRequirement !== null ? chooseWho : null;
    const unavailableReason = (!usesSessionSelection && (exactSettings === null || !profileCatalogReady))
        || (props.sessionId !== null && !session) ? t('common.loading')
        : sharedSession && intent ? t('runPage.launcher.ownerOnly')
        : !canSendMessages ? t('errors.permissionDenied')
        : canLaunchExecutionRuns !== true ? lostReadWords ?? blockedReason ?? t('runPage.launcher.unavailableReason')
        : usesSessionSelection ? null
        : reviewerNeeded ?? reviewStartBlock
            ?? (!secretOverlayState.readiness.ok ? t('secrets.catalog.operationFailed')
                : !teamCredential.available ? t('newSession.temporaryComputer.blocked.modelUnavailable')
                : options.selectedProfileId !== '' && (options.selectedProfileChoice?.disabled !== false || !options.selectedProfileMatchesSelectedBackend)
                    ? t('common.unavailable') : null);
    const unavailable = unavailableReason !== null;
    React.useEffect(() => {
        if (!props.autoFocusComposer || !mountedComposerRef || unavailable || !editable || initialComposerFocusApplied.current) return;
        initialComposerFocusApplied.current = requestRegisteredComposerFocus(mountedComposerRef);
    }, [editable, mountedComposerRef, props.autoFocusComposer, unavailable]);
    const appliedHostSeed = React.useRef(composerInitialText);
    const hostSeedTail = React.useRef(Promise.resolve());
    React.useEffect(() => {
        if (appliedHostSeed.current === composerInitialText || !composerInitialText || !editable || !mountedComposerRef || !accountLifetime?.isCurrent()) return;
        hostSeedTail.current = hostSeedTail.current.then(async () => {
            if (appliedHostSeed.current === composerInitialText || !accountLifetime.isCurrent()) return;
            if (await appendMountedComposerDraft({ scope: accountLifetime.scope, ref: mountedComposerRef, text: composerInitialText })) {
                appliedHostSeed.current = composerInitialText;
            } else if (accountLifetime.isCurrent()) setError(t('common.unavailable'));
        });
    }, [accountLifetime, composerInitialText, editable, mountedComposerRef]);

    // The role this start runs (lab `convo-S1/S2`): the one chosen here, else the role the run-start
    // owner gives its intent (a review is the Reviewer's). Only a chosen role travels as `roleId`; the
    // target Session's admission resolves it and stamps its engine.
    const engineConfiguration = intent === 'review' ? reviewLauncherEngineConfiguration(actionInput) : actionInput;
    // A Role that runs as its own Session can't take background work, so it isn't offered.
    const offeredRoles = React.useMemo(() => roles.filter(item => item.runsAs?.kind !== 'session'), [roles]);
    const chosenRoleId = typeof engineConfiguration.roleId === 'string' ? engineConfiguration.roleId : null;
    const roleValue = chosenRoleId ?? resolveExecutionRunImplicitRoleIdV1(intent) ?? null;
    const roleItem = roleValue ? roles.find((item) => item.roleId === roleValue) ?? null : null;
    const chosenRoleAgentTargetKey = chosenRoleId ? roleItem?.agentTargetKey ?? null : null;
    const selectedChoices = React.useMemo(
        () => options.backendChoices.filter((choice) => options.selectedBackendTargetKeys.includes(choice.targetKey)),
        [options.backendChoices, options.selectedBackendTargetKeys],
    );
    const onSelectBackend = options.onSelectBackend;
    /**
     * Who answers. A role with its own engine wins at admission, so picking another Agent (or adding a
     * reviewer on one) leaves that role rather than showing a choice the run would not keep.
     */
    const selectBackend = React.useCallback((targetKey: string) => {
        setError(null);
        const choice = options.backendChoices.find((candidate) => candidate.targetKey === targetKey);
        const adding = !options.selectedBackendTargetKeys.includes(targetKey);
        onSelectBackend(targetKey);
        if (intent !== 'review' && chosenRoleAgentTargetKey && choice && adding && !choiceRunsAgent(choice, chosenRoleAgentTargetKey)) {
            setActionInput((previous) => {
                const { roleId: _roleId, ...next } = previous;
                return next;
            });
        }
    }, [intent, chosenRoleAgentTargetKey, onSelectBackend, options.backendChoices, options.selectedBackendTargetKeys]);
    const chooseRole = React.useCallback((roleId: string) => {
        setError(null);
        const item = roles.find((candidate) => candidate.roleId === roleId);
        // A role on its own Agent moves the shared Who selection to that Agent.
        const roleAgent = item?.agentTargetKey;
        const follow = roleAgent
            ? options.backendChoices.find((choice) => isFreshExecutionRunBackendChoice(choice) && choiceRunsAgent(choice, roleAgent))
            : undefined;
        setActionInput(previous => {
            if (intent === 'review') {
                const selected = follow ? selectReviewLauncherEngines(previous, [follow.reviewEngineId ?? follow.backendId], options.backendChoices) : previous;
                return updateReviewLauncherEngineConfiguration(selected, configuration => ({ ...configuration, roleId }));
            }
            return { ...previous, roleId, ...(follow ? { backendTargetKeys: [follow.targetKey] } : {}) };
        });
    }, [intent, options.backendChoices, roles]);
    const describeRoleConsequence = React.useCallback((item: RoleRailItem) => {
        const roleAgent = item.agentTargetKey;
        if (!roleAgent || selectedChoices.length === 0) return null;
        if (selectedChoices.every((choice) => choiceRunsAgent(choice, roleAgent))) return null;
        return t('agentStart.role.replaces', { agent: selectedChoices.map((choice) => choice.title).join(' + ') });
    }, [selectedChoices]);
    const openRoleSettings = React.useCallback(() => { router.push('/settings/roles' as never); }, [router]);
    const rolesRail = React.useMemo(() => buildRolesRailPickerOption({
        value: roleValue,
        roles: offeredRoles,
        onChange: chooseRole,
        describeConsequence: describeRoleConsequence,
        onManageRoles: openRoleSettings,
    }), [chooseRole, describeRoleConsequence, offeredRoles, openRoleSettings, roleValue]);

    // The shared Who rows and their demanded model details consume the same launch choices.
    const selectedChoice = options.selectedBackendChoice;
    const { draftModelSelection } = options;
    // One exact-model chooser serves both asks: D9's after a refusal (the refused Agent's default or an
    // exact model), and the Run's own model from the route chip. The route's list loads once asked for.
    const pendingChildChoice = childChoice.choice;
    const pendingFixRounds = phase === 'starting' || pendingChildChoice ? attemptFixRounds : undefined;
    const shownFixRoundsText = pendingFixRounds === undefined ? fixRoundsText
        : pendingFixRounds === REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1 ? '' : String(pendingFixRounds);
    const childChoiceAgent = pendingChildChoice
        ? options.backendChoices.find((choice) => choiceRunsAgent(choice, pendingChildChoice.agentTargetKey)) ?? null
        : null;
    const [routeModelDemanded, setRouteModelDemanded] = React.useState(false);
    const demandRouteModel = React.useCallback(() => setRouteModelDemanded(true), []);
    const modelChoiceAgent = pendingChildChoice ? childChoiceAgent : intent === 'review' ? null : selectedChoice;
    const inheritedDraftOptionValues = options.inheritedDraftSelection || options.inheritedDraftTeamCredentialModel ? inheritedOptionValues : undefined;
    const draftOptionValues = React.useMemo(() => ({ ...inheritedDraftOptionValues, ...readExecutionRunOptionValues(actionInput) }),
        [actionInput, inheritedDraftOptionValues]);
    const chooseDraftOptionValue = React.useCallback((optionId: string, value: string) => {
        setError(null);
        setActionInput((previous) => setExecutionRunOptionValue(previous, optionId, value));
    }, [setActionInput]);
    const sessionMetadata = session ? readSessionOwnerMetadataView(session) : null;
    const reviewDirectory = workspace?.cwd ?? sessionMetadata?.path ?? null;
    const exactModelTargetKey = pendingChildChoice?.agentTargetKey
        ?? (modelChoiceAgent ? buildBackendTargetKeyV2(modelChoiceAgent.backendTarget) : null);
    const chooseChild = childChoice.choose;
    const startWithChild = React.useCallback((selection: ExecutionRunChildSelection) => {
        // A failure is already said under the composer by the start itself.
        chooseChild(selection).catch(() => undefined);
    }, [chooseChild]);
    // The models Teams share for the refused Agent; choosing one is that fresh start.
    const childTeamCredential = useExecutionRunTeamCredentialModel({ sessionId: props.sessionId, serverId, machineId,
        modelAgentTargetKey: pendingChildChoice?.agentTargetKey, hasBackendChoices: options.backendChoices.length > 0,
        actionInput: NO_CHILD_INPUT, setActionInput, onChoose: startWithChild });
    const exactModelChoice = useExactModelChoice({
        agentTargetKey: exactModelTargetKey,
        agentId: modelChoiceAgent?.agentId ?? null,
        machineId,
        cwd: reviewDirectory,
        serverId,
        selected: pendingChildChoice ? null : draftModelSelection ?? options.inheritedDraftSelection,
        teamModelChoice: (pendingChildChoice ? childTeamCredential : teamCredential).pickerProps,
        ...(!pendingChildChoice ? {
            modelOptionOverrides: draftOptionValues, onSelectOptionControlValue: chooseDraftOptionValue } : {}),
        title: pendingChildChoice ? t('session.agentContinuation.childChoice.chooseModel') : t('agentInput.model.title'),
        fallbackLabel: t('runPage.menu.selectionChoose'),
        enabled: pendingChildChoice !== null || routeModelDemanded,
    });
    const openExactModel = exactModelChoice.open;
    const chooseChildModel = React.useCallback(() => openExactModel((ref) => {
        if (ref) startWithChild(ref);
    }), [openExactModel, startWithChild]);
    const chooseDraftModel = React.useCallback(() => openExactModel((ref) => {
        if (!exactModelTargetKey) return;
        setError(null);
        setActionInput((previous) => applyExecutionRunModelPickerSelection(previous, exactModelTargetKey, ref));
    }), [openExactModel, exactModelTargetKey, setActionInput]);
    const exactModelPresentation = exactModelChoice.presentation;
    const exactModelSubtitle = [exactModelPresentation.subtitle, exactModelPresentation.detail].filter(Boolean).join(' · ');

    const reportToSession = actionInput.notifyParentOnCompletion === true;
    const onPatch = options.onPatch;
    const patchDraft = React.useCallback((patch: Record<string, unknown>) => {
        setError(null);
        onPatch(patch);
    }, [onPatch]);
    const sheetHosted = props.sheet !== undefined && intent === 'review';
    // A Review's own form asks its walkthrough, report and launch settings (ReviewStartOptions); its box asks none again.
    const reviewForm = intent === 'review' && !credentialSelectionOnly;
    const chipRevision = sheetHosted ? undefined : JSON.stringify([actionInput, editable]);
    const renderOptions = React.useCallback((
        sections: React.ComponentProps<typeof ExecutionRunLauncherOptions>['sections'],
        includeFieldPath?: (path: string) => boolean,
    ) => (
        <ExecutionRunLauncherOptions
            profileChoices={options.profileChoices}
            selectedProfileId={options.selectedProfileId}
            selectedPermissionMode={options.selectedPermissionMode}
            permissionModeOptions={options.visiblePermissionModeOptions}
            fields={options.fields}
            input={engineConfiguration}
            editable={editable}
            resolveFieldOptions={options.resolveFieldOptions}
            actionId={options.actionId}
            accountLifetime={accountLifetime}
            sections={sections}
            {...(includeFieldPath ? { includeFieldPath } : {})}
            onSelectProfile={(choice) => {
                setError(null);
                options.onSelectProfile(choice);
            }}
            onPatch={patchDraft}
        />
    ), [accountLifetime, editable, engineConfiguration, options, patchDraft]);

    // RT4: a new Run follows the session's route and model unless the draft chooses its own. On a
    // phone the composer's rail scrolls and shows whole chips only, so a chip with a long label
    // sits past its edge: there the chip keeps just its glyph and the words move beside "Starts
    // when you send". A wide window has room for the labelled chip and says it once.
    const routeInFoot = useIsMobileLayoutWidth();
    const routeFollowed = options.inheritedDraftRoutePresentation !== null;
    const hasSelectedBackend = options.selectedBackendChoice !== null;
    const routeChoice = React.useMemo(() => intent !== 'review' && hasSelectedBackend
        ? resolveExecutionRunRouteChoice({
            inherits: routeFollowed,
            inheritedSelection: options.targetMatchesParent ? inheritedModelSelection ?? null : null,
            inheritedTeamCredentialModel: options.targetMatchesParent ? inheritedTeamCredentialModel : null,
            inheritedRoutePresentation: options.targetMatchesParent ? inheritedRoutePresentation ?? null : null,
            inheritedModelLabel: options.targetMatchesParent ? resolveInheritedModelLabel(inheritedModelSelection ?? null) : null,
        })
        : null,
    [hasSelectedBackend, inheritedModelSelection, inheritedTeamCredentialModel, inheritedRoutePresentation, intent, options.targetMatchesParent, resolveInheritedModelLabel, routeFollowed]);

    const seededProject = useProjectAccountWorkspaceRef(workspace?.workspaceId ?? null, serverId ?? undefined);
    const capturedScopeLabel = props.comparisonReview?.scopeLabel ?? props.capturedSubjectLabel ?? seededProject?.label ?? undefined;
    const reviewScopeField = intent === 'review' && capturedScopeLabel === undefined && actionInput.scope !== 'repository'
        ? options.fields.find(field => field.path === 'changeType') : undefined;

    // A phone sheet's footer holds only its actions, so the Machine stays in the body there.
    const phoneSheet = useIsBottomSheet();
    const startChips = React.useMemo<ReadonlyArray<AgentInputExtraActionChip>>(() => {
        const chips: AgentInputExtraActionChip[] = [];
        const disabled = !editable;
        if (options.visiblePermissionModeOptions.length > 1) {
            const selected = options.visiblePermissionModeOptions.find((option) => option.value === options.selectedPermissionMode);
            chips.push(createExecutionRunStartContentChip({
                ...getExecutionRunStartChipDefinition('permissions'), pending: true,
                // A stored choice the picker does not offer is named as it is; only a start with none reads "Permissions".
                label: selected?.label ?? describePermissionChoice(options.selectedPermissionMode)?.label
                    ?? (options.selectedPermissionMode || t('executionRuns.newRun.sections.permissions')),
                testID: 'execution-run-start-permissions-chip',
                disabled,
                revision: chipRevision,
                renderContent: () => renderOptions(['permissions']),
            }));
        }
        if (routeChoice) {
            const inherits = routeFollowed;
            const hasModelField = options.fields.some((field) => field.path === 'modelId' && field.visible !== false);
            chips.push(createExecutionRunStartContentChip({
                ...getExecutionRunStartChipDefinition('route'), pending: true,
                icon: inherits ? 'arrow-elbow-down-right' : 'path',
                label: routeChoice.label,
                testID: 'execution-run-start-route-chip',
                iconOnly: routeInFoot,
                disabled,
                revision: `${chipRevision}:${routeChoice.label}:${routeChoice.inheritDetail ?? ''}:${exactModelSubtitle}`,
                renderContent: () => (
                    <ExecutionRunRouteChoiceContent
                        inherits={inherits}
                        canInherit={options.targetMatchesParent}
                        inheritDetail={routeChoice.inheritDetail}
                        onInherit={() => {
                            setError(null);
                            setActionInput(clearExecutionRunChildSelection);
                        }}
                        chooseContent={hasModelField ? (
                            <ExecutionRunExactModelRow
                                subtitle={exactModelSubtitle}
                                {...(exactModelPresentation.accessibilityLabel ? { accessibilityLabel: exactModelPresentation.accessibilityLabel } : {})}
                                onDemand={demandRouteModel}
                                onPress={chooseDraftModel}
                            />
                        ) : null}
                    />
                ),
            }));
        }
        if (props.sessionId !== null && !reviewForm) chips.push(createExecutionRunReportChip({
            pending: true,
            value: reportToSession,
            disabled,
            onChange: (next) => onPatch({ notifyParentOnCompletion: next }),
        }));
        // The route chip owns a Run's model (exact source and model); a review has no route chip.
        const isAdvancedFieldPath = (path: string) => path !== 'permissionMode' && !isReviewScopeFieldPath(path)
            && !(path === 'modelId' && intent !== 'review');
        const hasAdvancedFields = options.fields.some((field) => field.visible !== false && isAdvancedFieldPath(field.path)
            && !['backendTargetKeys', 'reviewers', 'instructions', 'notifyParentOnCompletion', 'secretReferenceOverlay', 'teamCredentialModel', 'teamCredentialSessionBindingConsent'].includes(field.path));
        if (!reviewForm && (options.profileChoices.length > 0 || hasAdvancedFields || (intent === 'review' && teamCredential.picker))) {
            chips.push(createExecutionRunStartContentChip({
                ...getExecutionRunStartChipDefinition('advanced'), pending: true,
                label: t('agentStart.chips.advanced'),
                testID: 'execution-run-start-advanced-chip',
                disabled,
                revision: chipRevision,
                renderContent: () => (
                    <View style={{ gap: theme.space.s16 }}>
                        {renderOptions(['profiles', 'fields'], isAdvancedFieldPath)}
                        {intent === 'review' ? teamCredential.picker : null}
                    </View>
                ),
            }));
        }
        return chips;
    }, [reviewForm, props.sessionId, chipRevision, editable, routeChoice, routeFollowed, routeInFoot, intent, onPatch, onSelectBackend, roleItem?.name, roleValue, rolesRail, rolesStatus, options.backendChoices, options.fields, options.profileChoices.length, options.selectedBackendTargetKeys, options.selectedPermissionMode, options.targetMatchesParent, options.targetRequirement, options.visiblePermissionModeOptions, renderOptions, reportToSession, teamCredential.picker, exactModelSubtitle, exactModelPresentation.accessibilityLabel, demandRouteModel, chooseDraftModel]);

    const leadAgentIds = intent === 'review'
        ? options.backendChoices.filter((choice) => options.selectedBackendTargetKeys.includes(choice.targetKey)).map((choice) => choice.agentId)
        : selectedChoice ? [selectedChoice.agentId] : [];
    // A review is about the changes in this folder (the scope chip says which), not about the machine. Happier's
    // own folder for a no-folder Session is named by an id, so the sentence says "this folder" for it.
    const reviewFolder = (reviewDirectory !== null && reviewDirectory === sessionMetadata?.path
        && readSessionDirectoryKind(sessionMetadata) === 'managed' ? null : leafFolderName(reviewDirectory))
        ?? t('agentStart.thisFolder');
    const conversationPermissionLabel = !intent && props.sessionId !== null && options.selectedPermissionMode
        ? getPermissionModeLabel(executionRunPermissionIntentV1(options.selectedPermissionMode)) : null;
    // A Review's button says what it does, so its line only names the first thing still missing for it. A selection
    // starts nothing, so nobody has to accept charges for it.
    const reviewStartNeeds = blockedReason ? null : reviewerNeeded ?? reviewStartBlock;
    // A sheet's own footer already says what is missing, beside its Start button.
    const sheetSaysNeeds = props.sheet?.onFooterChange !== undefined && props.sheet.onCancel !== undefined;
    const startFoot = intent === 'review' ? reviewStartNeeds !== null ? (sheetSaysNeeds ? null : reviewStartNeeds)
        : reviewFileChangers && !blockedReason ? t('agentStart.changesFiles', { agent: reviewFileChangers }) : null : [
        routeInFoot ? routeChoice?.label : null,
        conversationPermissionLabel ? `${t('agentInput.permissionMode.title')} · ${conversationPermissionLabel}` : null,
        t('agentStart.startsWhenYouSend', { count: 1 }),
    ].filter(Boolean).join(' · ');

    const childParentSelection = pendingChildChoice?.parentModelSelection ?? inheritedModelSelection ?? null;
    const childParentDetail = pendingChildChoice
        ? resolveExecutionRunRouteChoice({
            inherits: true,
            inheritedSelection: childParentSelection,
            inheritedTeamCredentialModel,
            inheritedRoutePresentation: inheritedRoutePresentation ?? null,
            inheritedModelLabel: resolveInheritedModelLabel(childParentSelection),
        }).inheritDetail
        : null;

    const whereTarget = React.useMemo(() => {
        // Keep the chosen Machine available to the folder picker even when it has no default folder.
        return machineId && reviewDirectory !== null ? { machineId, directory: reviewDirectory } : null;
    }, [machineId, reviewDirectory]);
    const saveReviewAsWorkflow = React.useCallback((): CurrentUiContextVoiceInvocationOutcome => {
        if (!accountLifetime?.isCurrent() || !mountedComposerRef || !serverId) return { ok: false, code: 'stale_surface' };
        const snapshot = readMountedComposerPresentationSnapshot({ ref: mountedComposerRef, scope: accountLifetime.scope });
        if (!snapshot) return { ok: false, code: 'stale_surface' };
        if (invalidFixRounds) {
            const message = t('workflows.editor.wholeNumberRequired');
            setError(message);
            return { ok: false, code: 'invalid_parameters', message };
        }
        try {
            const instructions = snapshot.text.trim() || defaultReviewInstructions;
            const seed = buildReviewStartWorkflowDraftSeed({
                input: launcher.prepareStartInput('review.start', settleReviewLauncherTryItApp(applyRememberedReviewOptions({
                    ...comparisonReview.launchInput,
                    ...(secretOverlayState.overlay ? { secretReferenceOverlay: secretOverlayState.overlay } : {}),
                }, rememberableReviewOptions), shownTryItApp, shownTryItAppName)),
                instructions,
                effectiveFixRounds: displayedFixRounds,
                sourceSession: props.sessionId ? { sessionId: props.sessionId, serverId } : null,
                name: resolveExecutionRunLaunchTitle({ intent: 'review', instructions }),
                project: whereTarget?.directory ? whereTarget : undefined,
                executionTarget: props.sessionId === null ? 'detached_run' : 'session',
            });
            const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed(seed, accountLifetime);
            setError(null);
            router.push({ pathname: '/workflows/new', params: { definitionDraftSeedId, serverId } });
            return { ok: true };
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : t('common.requestFailed'));
            return { ok: false, code: 'internal_error' };
        }
    }, [accountLifetime, mountedComposerRef, serverId, launcher.prepareStartInput, comparisonReview.launchInput,
        secretOverlayState.overlay, rememberableReviewOptions, shownTryItApp, shownTryItAppName, props.sessionId, whereTarget, router, invalidFixRounds, displayedFixRounds]);
    const reviewDraftCommands = useCurrentUiContextLocalCommands(intent === 'review' && !selectingReviewInput && editable ? [{
        key: 'review.start.save_as_workflow',
        title: t('workflows.run.saveAsWorkflow'),
        description: 'review.start.save_as_workflow — Open the mounted Review draft as an editable Hunt without starting it.',
        invoke: () => saveReviewAsWorkflow(),
    }] : [], { unbound: 'local' });
    const saveMountedReviewAsWorkflow = useEventCallback(() => { void reviewDraftCommands.invoke('review.start.save_as_workflow'); });
    const chooseContextualWorkspace = React.useCallback((target: WorkflowAuthoringTarget) => {
        if (!isWorkflowProjectTarget(target) || (workspace?.machineId === target.machineId && workspace.cwd === target.directory)) return;
        setChosenWorkspace({ machineId: target.machineId, cwd: target.directory });
        if (intent === 'review') setActionInput(previous => {
            const base = previous.base;
            return base && typeof base === 'object' && 'kind' in base && base.kind === 'branch'
                ? { ...previous, base: { kind: 'branch', baseBranch: '' } }
                : previous;
        });
    }, [intent, setActionInput, workspace?.machineId, workspace?.cwd]);
    const contextualSource = React.useMemo<ContextualStartSource>(() => ({
        enabled: accountLifetime !== null,
        busy: !editable,
        loading: checkingCapabilities || (machineId !== null && reviewInventory.status === 'loading'),
        sections: [{ category: 'newAgent', section: { kind: 'static', id: 'new-agents', options: [...(crewRowId ? [{
            id: CREW_ROW_SETUP_OPTION_ID, testID: 'contextual-start-agent:crew-row',
            label: crewRow?.setupLabel ?? t('common.default'),
            ...(crewRow?.engineLabel ? { subtitle: crewRow.engineLabel } : {}),
            icon: crewRow ? <SessionCrewRowMark row={crewRow.row} serverId={serverId} sessionAgentId={sessionAgentId} size={16} /> : undefined,
            onSelect: () => {
                setError(null);
                setActionInput(followExecutionRunCrewRowSetup);
            },
        }] : []), ...options.backendChoices.map(choice => {
            // The shared Agent-picker rule: a not-ready Agent reads placed and marked, and its row opens the
            // Machine's setup (the detail below) rather than choosing it. A chosen one stays a choice.
            const setup = choice.setup && !options.selectedBackendTargetKeys.includes(choice.targetKey) ? choice.setup : null;
            const reason = readReviewLauncherReviewerReason({ kind: 'engine', engineId: choice.reviewEngineId ?? choice.backendId },
                choice, reviewInheritedModel);
            return {
                id: choice.targetKey, testID: `contextual-start-agent:${choice.agentId}`,
                label: choice.title, disabled: choice.disabled, pick: isFreshExecutionRunBackendChoice(choice) && !reason,
                ...(choice.searchOnly ? { searchOnly: true } : {}),
                ...(reason ? { subtitle: reason } : {}),
                icon: <SessionAgentCatalogIdentityIcon agentId={choice.agentId} machineId={machineId} serverId={serverId} size={ICON_SIZE.md} />,
                ...(choice.setup ? presentMachineAgentSetupListRow(choice.setup) : {}),
                ...(intent !== 'review' && selectedChoice?.targetKey === choice.targetKey
                    && (draftModelSelection || options.inheritedDraftSelection || teamCredential.selected)
                    ? { subtitle: (draftModelSelection ? null : resolveInheritedModelLabel(options.inheritedDraftSelection))
                        ?? exactModelPresentation.subtitle } : {}),
                ...(setup ? {} : { onSelect: () => selectBackend(choice.targetKey) }),
            };
        })] } }],
        selectedIds: new Set(crewRowId && options.selectedBackendTargetKeys.length === 0 ? [CREW_ROW_SETUP_OPTION_ID] : options.selectedBackendTargetKeys),
        where: { accountLifetime, target: whereTarget, machineName: choosingReviewWorkspace && !workspace ? null : machine.name,
            machines: choosingReviewSelectionWorkspace ? reviewMachines ?? undefined : undefined,
            machinePoolPurpose: choosingDetachedWorkspace ? intent === 'review' ? 'review' : 'run' : undefined,
            machineHomeDir: session ? readSessionOwnerMetadataView(session)?.homeDir : null,
            testIDPrefix: 'run-start', choose: chooseContextualWorkspace },
    }), [accountLifetime, checkingCapabilities, reviewInventory.status, choosingDetachedWorkspace, choosingReviewSelectionWorkspace, choosingReviewWorkspace, crewRow, crewRowId, draftModelSelection, editable, exactModelPresentation.subtitle, intent, machine.name, reviewMachines,
        options.backendChoices, options.inheritedDraftSelection, options.selectedBackendTargetKeys, selectBackend, machineId,
        selectedChoice?.targetKey, serverId, session, reviewInheritedModel, resolveInheritedModelLabel, setActionInput, teamCredential.selected, whereTarget, workspace, chooseContextualWorkspace]);
    const contextualComposer = useContextualStartComposer(contextualSource,
        choosingDetachedWorkspace || choosingReviewWorkspace ? RUN_DETACHED_MACHINE_ADMISSIBLE
            : props.sessionId === null && !props.comparisonReview ? RUN_DETACHED_ADMISSIBLE : RUN_SESSION_ADMISSIBLE);
    const setupDetails = React.useMemo(() => options.backendChoices.flatMap(choice => {
        const setup = choice.setup && !options.selectedBackendTargetKeys.includes(choice.targetKey) ? choice.setup : null;
        return setup && serverId && machineId ? [[choice.targetKey, () => <View style={styles.setupPanel}><MachineAgentSetupPane agent={setup.agent} serverId={serverId}
            machineId={machineId} machineName={machine.name}
            {...(intent === 'review' ? { onInstallationChecked: reviewInventory.refresh } : {})} /></View>] as const] : [];
    }), [intent, machine.name, machineId, options.backendChoices, options.selectedBackendTargetKeys, reviewInventory.refresh, serverId]);
    const agentPickerInput = intent === 'review' ? null : actionInput;
    const agentDetails = React.useMemo(() => new Map<string, () => React.ReactNode>([...setupDetails, ...intent === 'review' ? [] : options.backendChoices.flatMap(choice => choice.setup && !options.selectedBackendTargetKeys.includes(choice.targetKey) ? [] : [[choice.targetKey, () =>
        <ExecutionRunAgentModelPicker choice={choice} sessionId={props.sessionId} machineId={machineId} cwd={reviewDirectory}
            serverId={serverId} actionInput={agentPickerInput ?? EMPTY_REVIEW_ENGINE_OPTIONS}
            connectedServices={options.selectedBackendChoice?.targetKey === choice.targetKey
                ? options.inheritedDraftConnectedServicesSelection ?? undefined : undefined}
            selected={[draftModelSelection, options.inheritedDraftSelection].find(ref => ref && choiceRunsAgent(choice, ref.agentTargetKey)) ?? null}
            inheritedTeamCredentialModel={options.inheritedDraftTeamCredentialModel
                && choiceRunsAgent(choice, options.inheritedDraftTeamCredentialModel.agentTargetKey) ? options.inheritedDraftTeamCredentialModel : null}
            inheritedOptionValues={inheritedDraftOptionValues}
            selectBackend={selectBackend} setActionInput={setActionInput} />] as const])]),
    [agentPickerInput, inheritedDraftOptionValues, draftModelSelection, intent, machineId, options.backendChoices, options.inheritedDraftSelection, options.selectedBackendTargetKeys,
        options.inheritedDraftConnectedServicesSelection, options.inheritedDraftTeamCredentialModel, options.selectedBackendChoice?.targetKey,
        props.sessionId, reviewDirectory, selectBackend, serverId, setActionInput, setupDetails]);

    const reviewStepDetails = React.useCallback<NonNullable<React.ComponentProps<typeof ReviewStartBody>['stepDetails']>>((input, setInput) => {
        const reviewers = readReviewLauncherReviewers(input);
        const details = new Map<string, () => React.ReactNode>(setupDetails);
        for (const [index, reviewer] of reviewers.entries()) {
            if (reviewer.kind !== 'engine') continue;
            const resolution = resolveReviewProfile(reviewer);
            const { choice, item, profile: profileChoice, predicateContext } = resolution;
            if (!choice) continue;
            const remembered = reviewer.options === undefined ? rememberableReviewOptions(reviewer) : undefined;
            const optionValues = reviewer.options ?? remembered ?? EMPTY_REVIEW_ENGINE_OPTIONS;
            const engineInput = reviewLauncherEngineConfiguration({ ...input, reviewers: [reviewer] });
            const pickerSelection = readReviewLauncherReviewerPickerSelection(reviewer, choice, reviewInheritedModel);
            const setEngineInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>> = update => setInput(previous =>
                updateReviewLauncherReviewerInput(previous, index, update));
            const profileId = item?.profileId;
            const profile = parseQualifiedPluginContributionKey(profileId);
            // A tool with more than one kind of review (DeepSec's repository security audit) asks which on its own row.
            const engineProfiles = options.profileChoices.filter(candidate => candidate.compatibleAgentIds.includes(choice.backendId));
            const member = presentReviewLauncherReviewer(reviewer, index, reviewers, choice, reviewInheritedModel);
            // Only a numbered panel member needs its name over the detail; a lone reviewer's row already says it.
            const renderDetail = () => <>{member.label !== choice.title ? <Text variant="label" emphasis="semiBold"
                style={styles.memberTitle} testID="review-runner-member-title">{member.label}</Text> : null}
                {choice.reviewInventoryItem?.runnerAgents?.length ? <ExecutionRunEngineRunnerPicker engine={choice}
                sessionId={props.sessionId} serverId={serverId} machineId={machineId} cwd={reviewDirectory}
                actionInput={engineInput} optionsInputHints={profileChoice?.optionsInputHints} {...pickerSelection} setActionInput={setEngineInput}
                onAddMember={choice.reviewInventoryItem.runnerSelection === 'perMember'
                    ? () => setInput(previous => appendReviewLauncherEngineMember(previous, index)) : undefined} />
                : <ExecutionRunAgentModelPicker choice={choice}
                sessionId={props.sessionId} serverId={serverId} machineId={machineId} cwd={reviewDirectory} actionInput={engineInput}
                {...pickerSelection}
                signInNeeded={reviewLauncherReviewerNeedsSignIn(reviewer, choice, reviewInheritedModel)
                    ? t('machineAgents.blockSignedOut', { agent: choice.title, machine: machine.name }) : undefined}
                selectBackend={() => undefined} setActionInput={setEngineInput} />}
                {engineProfiles.length > 1 ? <View style={styles.reviewProfiles}><ExecutionRunProfilePicker choices={engineProfiles}
                    selectedId={reviewer.profileId ?? profileId ?? ''} editable={editable} sectionLabel={t('agentStart.chips.scope')}
                    resolveAccessibilityLabel={title => t('executionRuns.newRun.a11y.selectProfile', { profile: title })}
                    onSelect={picked => setEngineInput(({ profileId: _profileId, profileSourceCustody: _custody, ...previous }) =>
                        picked.id === choice.reviewInventoryItem?.profileId ? previous
                            : { ...previous, profileId: picked.id, profileSourceCustody: picked.sourceCustody })} /></View> : null}
                {profileChoice ? <ExecutionRunProfileOptionFields profile={profileChoice}
                    options={optionValues} editable={editable} predicateContext={predicateContext}
                    onPatch={patch => setEngineInput(previous => ({ ...previous, options: projectNativeJsonValueForTransport({
                        ...(previous.options && typeof previous.options === 'object' ? previous.options : optionValues),
                        ...patch,
                    }) }))}
                    onUseDefaults={() => setEngineInput(previous => ({ ...previous, options: {} }))} /> : null}
                {profile && profileId && serverId ? <ReviewEngineOptionsPluginContent pluginId={profile.pluginId}
                    engineId={reviewer.engineId} profileId={profileId} options={optionValues}
                    serverId={serverId} /> : null}</>;
            // A Role's row holds the options of its own reviewer; the Agent's row stays free for another.
            details.set(isReviewLauncherRoleReviewer(reviewer, roles) ? reviewLauncherRoleRowId(reviewer.roleId) : choice.targetKey, renderDetail);
            details.set(reviewReviewerIdForSelectionV1(index), renderDetail);
        }
        return details;
    }, [roles, options.profileChoices, setupDetails, resolveReviewProfile, rememberableReviewOptions, reviewInheritedModel, machine.name,
        props.sessionId, serverId, machineId, reviewDirectory, editable]);

    const reviewCounts = React.useMemo<NonNullable<React.ComponentProps<typeof ReviewStartBody>['counts']>>(() => {
        if (intent !== 'review' || !accountLifetime || !machineId || !reviewDirectory) return [];
        const { serverId, accountId } = accountLifetime.scope;
        return readReviewLauncherSteps({ reviewers: actionInput.reviewers, steps: actionInput.steps })
            .flatMap((step, stepIndex) => step.reviewers.flatMap((reviewer, index) => {
                if (reviewer.kind !== 'engine') return [];
                const choice = options.backendChoices.find(candidate => (candidate.reviewEngineId ?? candidate.backendId) === reviewer.engineId);
                const item = readReviewInventoryItemForReviewer(reviewEngineInventory, reviewer, choice?.reviewInventoryItem);
                if (!choice || !item?.enabled || !item.profileId) return [];
                const profile = options.profileChoices.find(candidate => candidate.id === item.profileId && candidate.available
                    && (!item.profileSourceCustody || pluginSourceCustodyV1Equal(candidate.sourceCustody, item.profileSourceCustody)));
                const identity = parseQualifiedPluginContributionKey(profile?.id);
                if (!identity || !profile?.estimateAction) return [];
                const action = { pluginId: identity.pluginId, localId: profile.estimateAction };
                const estimateReviewer = readReviewLauncherEstimateReviewer(reviewer, choice, item, reviewInheritedModel);
                const input = { cwd: reviewDirectory, options: reviewer.options ?? rememberableReviewOptions(reviewer) ?? {},
                    ...(estimateReviewer ? { reviewer: estimateReviewer } : {}) };
                return [{
                    id: reviewReviewerIdForSelectionV1(index, stepIndex),
                    engine: item.label,
                    requestKey: canonicalJson(projectNativeJsonValueForTransport([serverId, accountId, machineId, action, input])),
                    run: async signal => {
                        const requestId = randomUUID();
                        const observation = new AbortController();
                        let issued = false;
                        const stop = () => {
                            if (!issued) return;
                            // The form's invocation can retire before the Action's operation is published.
                            const lifetime = readServerAccountScopeOwnerLifetime(accountLifetime);
                            const retirement = lifetime.onRetire(() => observation.abort());
                            void observeActionOperationByRequestId({
                                serverId, accountId, machineId, signal: observation.signal,
                                requestIdentity: { actionId: buildQualifiedPluginContributionKey(action), requestId },
                                requesterScopedLookup: true,
                                waitForPublication: true,
                                onUpdate: operation => {
                                    observation.abort();
                                    if (!isActionOperationTerminal(operation.state)) {
                                        void requestActionOperationStop({ serverId, snapshot: operation }, { expectedAccountId: accountId, confirmed: true })
                                            .catch(() => undefined);
                                    }
                                },
                            }).finally(() => retirement.dispose());
                        };
                        signal.addEventListener('abort', stop, { once: true });
                        try {
                            signal.throwIfAborted();
                            const account = await captureLazyActionAccountContext(serverId, signal, undefined, accountLifetime.scope);
                            const result = await account.runPrepared(() => executeOriginalAccountMachineAction({
                                account, actionId: ACTION_INVOKE_ACTION_ID_V1, requestId, machineId,
                                authority: 'present_user', signal,
                                input: { action, requiredReadOnly: true, input },
                                ...(props.sessionId && isOwnSessionReviewCountActionV1(action) ? { reviewCountSessionId: props.sessionId } : {}),
                                onTransportIssued: () => { issued = true; },
                            })).finally(() => account.dispose());
                            if (!result.ok) {
                                if (result.effectAttempted === false) observation.abort();
                                throw new Error(presentActionExecutionFailure(result, t('reviewWalkthrough.start.countFailed')).reason);
                            }
                            observation.abort();
                            const estimate = ExecutionRunProfileEstimateSchema.safeParse(result.result);
                            if (!estimate.success) throw new Error(t('reviewWalkthrough.start.countFailed'));
                            return estimate.data;
                        } finally {
                            signal.removeEventListener('abort', stop);
                        }
                    },
                }];
            }));
    }, [intent, accountLifetime, machineId, props.sessionId, reviewDirectory, actionInput.reviewers, actionInput.steps, options.backendChoices,
        options.profileChoices, reviewEngineInventory, reviewInheritedModel, rememberableReviewOptions]);

    // What to review, first in every Review start (the sheet, or a Session's pane: lab reviews-1117 `entries`, one form):
    // the action's change areas and the checkout's branch against the base chosen beside it (lab `start-branch`), from
    // the checkout summary the start reads.
    const branchFacts = useReviewStartBranchFacts({ sessionId: reviewScopeField ? props.sessionId : null, serverId,
        workspace: reviewScopeField ? workspace : undefined });
    const renderBranchBase = React.useCallback((base: string | null, onChange: (branch: string) => void) => (
        <ReviewStartBranchBase sessionId={props.sessionId} serverId={serverId} workspace={workspace}
            head={branchFacts.head} value={base} onChange={onChange} disabled={!editable} />
    ), [branchFacts.head, editable, props.sessionId, serverId, workspace]);
    const capturedScopeDetail = props.comparisonReview?.scopeDetail;
    const reviewSubject = React.useMemo<React.ComponentProps<typeof ReviewStartBody>['subject']>(() => {
        if (intent === 'review' && capturedScopeLabel !== undefined) {
            return { options: [], capturedComparison: { label: capturedScopeLabel, detail: capturedScopeDetail } };
        }
        if (!reviewScopeField) return null;
        const subjects = (reviewScopeField.options ?? []).flatMap(option => {
            const parsed = ReviewChangeTypeSchema.safeParse(option.value);
            // `all` reviews the same changes as `uncommitted`, so the start offers them once.
            return parsed.success && parsed.data !== 'all' ? [parsed.data] : [];
        });
        // Comparing with a commit asks the action's own base-commit field, the one input that names it (plan 04 §D).
        // The field shows only once a commit is the base, so it can't decide whether to offer that choice.
        const baseCommitPath = 'base.baseCommit';
        const baseCommit = options.fields.find(field => field.path === baseCommitPath);
        const commit = {
            renderBase: () => renderOptions(['fields'], path => path === baseCommitPath),
            onChange: baseCommit && !baseCommit.disabled ? (value: string) =>
                patchDraft(patchHappierActionInputPath(engineConfiguration, baseCommitPath, value)) : undefined,
        };
        return { options: subjects, changes: branchFacts.changes, commit,
            branch: props.sessionId !== null || workspace ? { head: branchFacts.head, defaultBase: branchFacts.defaultBase, renderBase: renderBranchBase } : null };
    }, [branchFacts.changes, branchFacts.defaultBase, branchFacts.head, capturedScopeLabel, capturedScopeDetail,
        engineConfiguration, intent, options.fields, patchDraft, props.sessionId, renderBranchBase, renderOptions, reviewScopeField, workspace]);
    // The sheet's Start and the pane composer's send are the same start, so they say the same words.
    const submitLabel = selectingReviewInput && props.sessionId === null ? t('common.continue')
        : reviewKind === 'qa' ? t('reviewWalkthrough.start.tryIt.runQa')
        : wordsIntent === 'review' ? t('runPage.launcher.start.review', { count: 1 })
        : wordsIntent ? t(`runPage.launcher.start.${wordsIntent}` as const) : t('common.send');
    // The sheet draws no composer input: step Focus is its one focus input. The composer stays the submission owner,
    // and a step without its own Focus gets the start's default instructions (U8 R2 E1).
    const startFromFooter = useEventCallback(() => {
        if (!accountLifetime?.isCurrent() || !mountedComposerRef) return;
        void requestRegisteredComposerSubmit({ ref: mountedComposerRef, scope: accountLifetime.scope,
            ...(sheetHosted ? { options: { inputTextOverride: defaultReviewInstructions } } : {}) });
    });
    // The composer's chips live in the form's own Advanced: one Advanced, no second set. The form already asks
    // every Review field the person chooses (what, who, Focus, Then, walkthrough, narrator, keys), and each reviewer's
    // row its model, account and which of its reviews to run, so only report back joins it (U8 R2 SB1).
    const reviewMore = reviewForm && props.sessionId !== null ? { label: t('agentStart.reportToSession'), content:
        <Item title={t('agentStart.reportToSession')} mode="info" showChevron={false}
            rightElement={<Switch testID="review-start-report-switch" value={reportToSession} disabled={!editable}
                onValueChange={next => onPatch({ notifyParentOnCompletion: next })} accessibilityLabel={t('agentStart.reportToSession')} />} /> } : null;
    // Every review start asks who writes its walkthrough, from the one walkthrough plan (U8 R3 E2).
    const reviewNarrator = React.useMemo(() => ({ plan: comparisonReview.fields.plan,
        onSelect: comparisonReview.fields.onSelectNarrator }), [comparisonReview.fields]);
    const sheetFooterChange = props.sheet?.onFooterChange;
    const closeSheet = props.sheet?.onCancel;
    const sheetCancel = React.useMemo(() => closeSheet && (() => {
        reviewCancelRef.current?.abort();
        closeSheet();
    }), [closeSheet]);
    const sheetHeadChange = props.sheet?.onHeadChange;
    const headMachine = machine.name;
    // A plain review's lead names the folder it reads; with testers it says what the sheet's head says.
    // Testers alone on the whole repository have no changes to try: they go through the app.
    const headKind = reviewKind === 'qa' && actionInput.scope === 'repository' ? 'app' as const : reviewKind;
    const testersWords = headKind === 'qa' || headKind === 'app' || headKind === 'reviewAndTry' ? reviewStartHeadWords({ kind: headKind, machine: headMachine }) : null;
    React.useLayoutEffect(() => { if (headKind) sheetHeadChange?.({ kind: reviewsDocument ? 'document' : headKind, machine: headMachine }); }, [headKind, headMachine, reviewsDocument, sheetHeadChange]);
    // The sheet's Machine is its footer's one chip beside Start, on every width (plan 04 Start anatomy; lab `start-sheet`).
    // A folder the person chooses, with its checkout, leads the body: the footer has room for one chip. A host's selector
    // (a Hunt's) keeps the whole place in its body, beside the choices it returns (U8 R9 B2). With no starting place the
    // Machine is the first thing to choose, so it leads the body before its folder.
    const folderFixed = contextualComposer.admissible.folder === 'fixed';
    const machineInFooter = sheetHosted && (folderFixed
        || (!selectingReviewInput && !(choosingReviewWorkspace && startingWorkspace === undefined)));
    const startAgainLabel = t(phase === 'unconfirmed' ? 'sessionDrafts.executionRunStart.startAgain' : 'sessionDrafts.startAnother');
    const footerStartDisabled = unavailable || !editable || !mountedComposerRef;
    const offlineExplainedInFooter = sheetHosted && editable && machineOffline && !sleeping && unavailableReason === blockedReason;
    const offlineInventoryFailure = offlineExplainedInFooter && reviewInventory.status === 'error' && !reviewProfileRefusal
        && (isMachineUnreachableFailureCode(reviewInventory.failure?.errorCode)
            || readMachineAvailabilityReason(reviewInventory.failure?.details) === 'machine_offline');
    const footerWhereModel = React.useMemo(() => ({ where: contextualComposer.where, admissible: contextualComposer.admissible,
        source: { enabled: contextualSource.enabled, busy: contextualSource.busy } }),
    [contextualComposer.where, contextualComposer.admissible, contextualSource.enabled, contextualSource.busy]);
    const footerMachineOffline = machineOffline;
    // A reason a new read can clear has its Retry beside it, the same one as on the notice above.
    const footerRetry = unavailableReason !== null && (unavailableReason === reviewRefusalWords || unavailableReason === lostReadWords)
        ? retryUnanswered : undefined;
    const footerMachine = React.useMemo(() => machineInFooter ? <View style={styles.footerWhere}>
        <ContextualStartWhere model={footerWhereModel} presentation="chip" part={folderFixed ? undefined : 'machine'} />
        {footerMachineOffline ? <Text testID="review-start-footer-machine-offline" variant="meta" style={styles.footerState}>{t('status.offline')}</Text> : null}
    </View> : null, [machineInFooter, folderFixed, footerWhereModel, footerMachineOffline, styles.footerWhere, styles.footerState]);
    React.useLayoutEffect(() => {
        if (!sheetFooterChange || !sheetCancel) return;
        // A phone keeps the chip and Start on one row (lab `start-sheet` 390); Save as workflow waits in Advanced there.
        sheetFooterChange(<View style={styles.sheetFooter}>
            {editable && footerStartDisabled ? <ReviewStartFooterReason reason={unavailableReason ?? t('common.loading')} onRetry={footerRetry} /> : null}
            <ModalCardFooterActions lead={footerMachine} leadBeside
                cancel={phoneSheet ? undefined : { onPress: sheetCancel, testID: 'review-execution-run-launch-cancel' }}>
                {/* The link holds its own start alignment; its wrapper takes the footer's centre line. */}
                {selectingReviewInput || phoneSheet || reviewsDocument ? null : <View><TextLinkButton testID="review-start-footer-save-as-workflow" size="meta"
                    label={t('workflows.run.saveAsWorkflow')} disabled={!editable} onPress={saveMountedReviewAsWorkflow} /></View>}
                {/* A host selection settles through the same composer submission; it returns the input and starts nothing. */}
                <RoundButton testID={selectingReviewInput ? 'review-start-footer-use-selection' : 'review-start-footer-start'}
                    title={submitLabel}
                    disabled={footerStartDisabled} loading={phase === 'starting'} onPress={startFromFooter} />
            </ModalCardFooterActions>
        </View>);
    }, [sheetFooterChange, sheetCancel, footerMachine, phoneSheet, selectingReviewInput, reviewsDocument, editable,
        saveMountedReviewAsWorkflow, footerStartDisabled, phase, submitLabel, startFromFooter, unavailableReason, footerRetry, styles.sheetFooter]);
    React.useEffect(() => () => sheetFooterChange?.(null), [sheetFooterChange]);

    const startQuestion = <View style={sheetHosted ? undefined : styles.composerHang}><SessionParticipantComposer
                inputHidden={sheetHosted}
                // The draft identity rotates as a live prop. Keying on it would remount the
                // composer and discard the text, references and staged attachments the
                // person authored but has not sent anywhere.
                key={JSON.stringify([serverId, accountBinding?.accountId, props.sessionId, launcherDraftKey])}
                sessionId={selectingReviewInput ? null : props.sessionId}
                workspace={workspace ?? (selectingReviewInput && machineId && session
                    ? { machineId, cwd: readSessionOwnerMetadataView(session)?.path ?? '' } : undefined)}
                serverId={serverId}
                canSendMessages={canSendMessages}
                placeholder={reviewKind === 'qa' ? t('reviewWalkthrough.start.tryIt.whatToCheck') : intent === 'review' ? t('agentStart.placeholders.review') : undefined}
                // Work with a name starts from a button that says it (lab `review-pane`: Start review); a plain message sends.
                submitLabel={wordsIntent ? submitLabel : undefined}
                submitAccessibilityLabel={submitLabel}
                emptyInputText={intent === 'review' ? defaultReviewInstructions : undefined}
                disabled={!editable}
                isSendDisabled={unavailable || !editable}
                recipient={null}
                browserContextState={browserContextRuntime?.composerContext.state ?? null}
                initialText={composerInitialText}
                initialLocalId={identity.inputLocalId}
                draftOccurrenceId={identity.inputLocalId}
                launcherDraftKey={launcherDraftKey}
                onDraftDocumentEdit={launcherDraft.onDocumentEdit}
                onComposerRefAvailable={setMountedComposerRef}
                submitPreparedMessage={submitPreparedMessage}
                attachmentsEnabled={!intent}
                expressionAttachmentDelivery="draft"
                extraActionChips={usesSessionSelection ? [] : startChips}
            /></View>;
    return (
        <StartForm sheetHosted={sheetHosted} dock={<>
            {phase === 'starting' || phase === 'reconciling' ? (
                <Text testID="execution-run-conversation-phase" style={{ color: theme.colors.text.secondary }}>
                    {phase === 'starting'
                        ? startingText
                        : t('sessionDrafts.executionRunStart.reconciling')}
                </Text>
            ) : null}
            {errorMessage ? <View ref={errorRef}>{failurePresentation && error && typeof error !== 'string' ? (
                <SurfaceStateCard testID="execution-run-conversation-error" kind="error" size="line"
                    title={t('common.error')} reason={errorMessage ?? failurePresentation.reason} diagnosticCode={error.errorCode}
                    diagnosticDetail={failurePresentation.technicalDetails.filter(detail => detail.key !== 'code')
                        .map(detail => `${detail.label}: ${detail.value}`).join('\n') || undefined}
                    accessibilitySemantics="alert" />
            ) : (
                <Text testID="execution-run-conversation-error" style={{ color: theme.colors.status?.error ?? theme.colors.text.primary }}>
                    {errorMessage}
                </Text>
            )}</View> : null}
            <PoliteAccessibilityStatus
                statusTestID="execution-run-conversation-accessibility-status"
                transitionKey={errorMessage ? `error:${errorMessage}` : `phase:${phase}`}
                announcement={failurePresentation ? '' : errorMessage ?? (phase === 'starting'
                    ? startingText
                    : phase === 'reconciling'
                        ? t('sessionDrafts.executionRunStart.reconciling')
                        : '')}
            />
            {phase === 'unresolved' || phase === 'unconfirmed' ? (
                <HappierPressable
                    accessibilityRole="button"
                    accessibilityLabel={startAgainLabel}
                    testID={phase === 'unconfirmed' ? 'execution-run-conversation-start-again' : 'execution-run-conversation-start-another'}
                    disabled={phase === 'unconfirmed' && footerStartDisabled}
                    onPress={phase === 'unconfirmed' ? startFromFooter : () => {
                        runIdRef.current = null;
                        notifiedRunIdRef.current = null;
                        if (usesSessionSelection && accountLifetime && props.sessionId !== null) {
                            clearSessionDraftLaunchCurrentness({ scope: accountLifetime.scope,
                                address: { kind: 'session', sessionId: props.sessionId }, userAttemptId: identity.correlationId });
                        }
                        if (props.sessionId !== null) setIdentity(createDraftIdentity());
                        setError(null);
                        setPhase('idle');
                    }}
                    style={({ pressed }) => ({
                        alignSelf: 'flex-start',
                        paddingVertical: theme.space.s8,
                        paddingHorizontal: theme.space.s10,
                        borderRadius: 10,
                        backgroundColor: theme.colors.surface.inset,
                        opacity: pressed ? motionTokens.press.opacity : 1,
                    })}
                >
                    <Text style={{ color: theme.colors.text.primary }}>{startAgainLabel}</Text>
                </HappierPressable>
            ) : null}
            {usesSessionSelection ? (
                <Text testID="execution-run-session-selection" style={styles.foot}>
                    {[sharedAgent?.label
                        ?? (backendTarget ? resolveExecutionRunBackendLabel(backendTarget, acpCatalogSnapshot) : sharedAgent?.agentId),
                        sharedAgent?.modelId,
                        sharedAgent?.permissionMode ? getPermissionModeLabel(sharedAgent.permissionMode) : null,
                    ].filter(Boolean).join(' · ')}
                </Text>
            ) : null}
            {startQuestion}
            {startFoot && !usesSessionSelection ? <Text testID="execution-run-start-foot" style={styles.foot}>{startFoot}</Text> : null}
        </>}>
            {/* What this start is, right above the composer where the answer will appear (lab S1/S3).
                An Ask Agent draft leads with the lead and the selected context instead (collab lab R1). */}
            {props.launchOrigin && selectionContext ? (
                <ExecutionRunDraftSelectionContext
                    sessionId={props.sessionId}
                    serverId={serverId}
                    origin={props.launchOrigin}
                    contextText={selectionContext}
                    agentId={options.selectedBackendChoice?.agentId ?? null}
                />
            ) : selectingReviewInput || sheetHosted ? null : (
                // A value-returning selector's sheet band already names it; this lead would repeat it.
                <ContextualStartLead testID="execution-run-start-lead"
                    marks={leadAgentIds.length > 0 ? leadAgentIds.slice(0, 3).map((agentId) => (
                        <ExecutionRunAgentMark key={agentId} agentId={agentId} size={28} />
                    )) : crewRow ? <SessionCrewRowMark row={crewRow.row} serverId={serverId} sessionAgentId={sessionAgentId} size={28} tile /> : null}
                    title={props.heading ?? (reviewKind === 'qa' && testersWords ? testersWords.title : wordsIntent ? t(`runPage.launcher.titles.${wordsIntent}` as const) : t('agentStart.titles.conversation'))}
                    description={testersWords ? testersWords.description : wordsIntent === 'review'
                        ? t('runPage.launcher.descriptions.review', { folder: reviewFolder })
                        : crewRow?.row.job ? crewRow.row.job
                        : wordsIntent
                        ? t(`runPage.launcher.descriptions.${wordsIntent}` as const, { machine: machine.name })
                        : t('agentStart.descriptions.conversation', { machine: machine.name })} />
            )}
            {/* Until a folder is chosen no Machine is being read, so there is nothing to say yet. */}
            {blockedReason && !offlineExplainedInFooter && !(lostReadWords !== null && reviewRefusalWords !== null) && !(choosingReviewWorkspace && !workspace && launchUnavailableReason === null) ? (
                <SurfaceStateCard
                    testID="execution-run-start-blocked"
                    size="line"
                    kind={checkingCapabilities ? 'loading' : sleeping?.tone === 'neutral' ? 'empty' : machineOffline || capabilityRead === 'unreadable' ? 'warning' : 'denied'}
                    title={blockedReason}
                    reason={sleeping?.reason}
                    action={sleeping?.action ?? (lostReadWords !== null ? { label: t('common.retry'), onPress: retryUnansweredReads } : undefined)}
                    diagnosticCode={detachedProtocol?.result.ok === false && !checkingCapabilities ? detachedProtocol.result.errorCode : null}
                />
            ) : null}
            {pendingChildChoice ? (
                <View>
                    <ExecutionRunChildChoiceCard
                        choice={pendingChildChoice}
                        agentTitle={childChoiceAgent?.title ?? t('session.agentContinuation.childChoice.agentFallback')}
                        parentDetail={childParentDetail}
                        starting={phase === 'starting'}
                        onUseDefault={() => startWithChild('agentDefault')}
                        onChooseModel={chooseChildModel}
                        onCancel={childChoice.cancel}
                    />
                </View>
            ) : null}
            {(choosingReviewWorkspace || sheetHosted || (intent === 'review' && choosingDetachedWorkspace)) && !(machineInFooter && (folderFixed || reviewsDocument))
                ? <ContextualStartWhere model={contextualComposer} part={machineInFooter ? 'folder' : undefined}
                    hideOfflineOutcome={offlineExplainedInFooter} /> : null}
            {intent === 'review' && !offlineInventoryFailure ? <ComparisonReviewFailure
                error={reviewError}
                failure={reviewFailure}
                onRetry={retryUnanswered} /> : null}
            {usesSessionSelection ? null : intent === 'review' && !credentialSelectionOnly ? <ReviewStartBody input={actionInput}
                onChange={setActionInput} source={contextualSource} choices={options.backendChoices} counts={reviewCounts}
                inheritedModel={reviewInheritedModel} inventory={reviewEngineInventory}
                consumerSessionId={props.sessionId} session={session} stepDetails={reviewStepDetails}
                roles={roles} ownTargetKey={options.initialBackendChoice?.targetKey ?? null}
                transcriptAvailable={props.sessionId !== null} fixable={props.sessionId !== null || (selectingReviewInput && !repositoryComposition)} focusInComposer={!sheetHosted}
                automaticFixRounds={improvingReview ? {
                    text: shownFixRoundsText,
                    noLimit: shownFixRoundsText.trim() === '',
                    invalid: pendingFixRounds === undefined && invalidFixRounds,
                    onChange: !fixedRounds && pendingFixRounds === undefined
                        ? text => setActionInput(previous => ({ ...previous, automaticFixRounds: text })) : undefined,
                } : undefined}
                walkthrough={comparisonReview.fields.walkthrough} walkthroughOffered={!repositoryComposition}
                disabled={!editable} credentials={reviewOptions.controls}
                onSaveAsWorkflow={sheetHosted && (!phoneSheet || selectingReviewInput) ? undefined : saveMountedReviewAsWorkflow}
                subject={reviewsDocument ? null : reviewSubject} more={reviewMore} tryIt={!repositoryComposition && !reviewsDocument ? reviewTryIt : undefined}
                featureSelection={choosesFeatures ? featureSelection : undefined}
                narrator={reviewNarrator} /> : <ContextualStartComposerBody model={contextualComposer}
                // A crew row's Role is part of the row, so this start offers no other.
                whoAccessory={crewRowId ? undefined : { label: roleItem?.name ?? (rolesStatus === 'loading' ? t('common.loading') : roleValue ?? t('roles.rail.title')),
                    render: close => rolesRail.renderDetailContent?.({ onRequestClose: close }) ?? null }}
                details={agentDetails}
                whoContent={intent === 'review' && credentialSelectionOnly ? teamCredential.picker : null} />}
            {!usesSessionSelection && (intent !== 'review' || credentialSelectionOnly) ? reviewOptions.controls : null}
        </StartForm>
    );
});
