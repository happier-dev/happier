import type { preparePrivateWorkflowRunStartV1, PrivateWorkflowRunStartReviewV1, WorkflowRepeatedEffectV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { canCopyWorkflowProjectFilesForCauseV1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import * as React from 'react';
import { useWorkflowRunAgentReadiness } from './useWorkflowRunAgentReadiness';
import { workflowRunFileKey } from './workflowFileInputs';
import { WorkflowRunReuseChoiceView } from './WorkflowRunReuseChoice';
import { OnlyYou } from '../repeat/OnlyYou';
import { monthName } from '../repeat/repeatDates';
import { readWholeRepeatResultMonth } from '../repeat/repeatResult';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { formatWorkflowVisibilityTeamFailure, resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierInputField, HappierPageSectionContext, type HappierPageSection } from '@happier-dev/plugin-ui/presentation';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { isJsonObject, sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type {
  RoleOverrideV1} from '@happier-dev/protocol/prompts/roles/rolesV1';
import type {
  WorkflowDefinitionV1} from '@happier-dev/protocol/workflows/workflowV1';
import type {
  WorkflowAcceptedSnapshotV1,
  WorkflowMaterializedLeafV1,
  WorkflowReplayAgentOverrideV1,
} from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import {
  workflowDefinitionInvocationBlocksV1,
  workflowInputToFieldHint,
  type WorkflowInputDefinition,
  type WorkflowValidationIssue,
} from '@happier-dev/protocol/workflows/workflowV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { InputOptionsConsumerV1 } from '@happier-dev/protocol/inputs';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import {
  actionInputOptionValueKey,
  isSameActionInputOptionValue,
  readActionInputOptionValue,
  type ActionInputOption,
  type ActionInputOptionValue,
} from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { AgentInput } from '@/components/sessions/agentInput';
import { WORKFLOW_CONTROL_ICON } from '@/components/sessions/agentInput/controls/agentInputControlRegistry';
import {
  registerComposerFocusTarget,
  requestRegisteredComposerFocus,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { createExecutionRunStartContentChip } from '@/components/sessions/runs/launcher/executionRunStartChips';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { addProjectFromFolder } from '@/components/projects/activation/addProjectFromFolder';
import { readOptionSourceEmptyState } from '@/components/widgets/add/optionSourceEmptyState';
import { inputTypeOptionsSourceId } from '@happier-dev/protocol/inputs/inputTypes';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import { ActionInputOptionsNotice } from '@/components/sessions/actions/ActionInputOptionsNotice';
import { WithInputPickerValueLabel } from '@/components/sessions/actions/InputPickerValueLabel';
import { InputTypePickerHostProvider } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { useExecutableParticipantLabel, useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { ExecutableParticipantPickerBody } from '@/components/sessions/authoring/ExecutableParticipantPickerBody';
import { useInlineExecutableParticipantPicker } from '@/components/sessions/authoring/useInlineExecutableParticipantPicker';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { PluginContextualResourceStoreProvider } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PhoneDetailsStartContext } from '@/components/appShell/panes/details/PhoneDetailsStartSheet';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { Item } from '@/components/ui/lists/Item';
import { formatSessionAuthoringEngineLabel } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { useRoleDisplayName } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { readAuthoredSessionModelRef } from '@/sync/domains/teams/teamCredentialProviderModelSelection';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { useMachineListForServer, useServerScopedMachineLabel } from '@/sync/domains/state/storage';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { WorkflowYesNoChoice } from '@/components/workflows/presentation/WorkflowYesNoChoice';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useKeyboardShortcutHandlers } from '@/keyboard';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { useDeviceType } from '@/utils/platform/responsive';
import { t, tLoose } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
  buildWorkflowRunStartInputs,
  firstBlockingWorkflowIssue,
  projectWorkflowRunInputFields,
  readPreviousMonthDefault,
  readWorkflowBlockShape,
  type WorkflowRunInputFieldState,
  toWorkflowRunDefinition,
} from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import {
  findWorkflowMainInput,
  isWorkflowChoiceInput,
  isWorkflowPersonInput,
  resolveWorkflowInputCopy,
  isWorkflowBrowserSizeInput,
  resolveWorkflowInputTitle,
} from '../presentation/workflowBuiltinInputPresentation';
import { formatWorkflowExecutionLiteral } from '../presentation/workflowValuePresentation';
import { formatWorkflowInputValue } from '@/sync/domains/workflows/workflowInputText';
import { REVIEW_WORKFLOW_IMPROVE_EVALUATIONS_INPUT_V1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { WorkflowBrowserSizeField } from './WorkflowBrowserSizeField';
import { describePeriod, WorkflowMonthField } from './WorkflowMonthField';
import {
  describeWorkflowCommandBlockedReason,
  describeWorkflowInputRepair,
} from '@/components/workflows/presentation/workflowBlockedReasonText';
import {
  WorkflowAcceptedRunRoles,
  WorkflowRunRoles,
  workflowRunChangedRoles,
  workflowUsedRoleIds,
  useWorkflowRunRoleSelections,
} from './WorkflowRunRoles';
import { useWorkflowRunRolePrefill } from './useWorkflowRunRolePrefill';
import { useWorkflowRunSignInPurposes } from './useWorkflowRunSignInPurposes';
import { readCodeStepsWithTools } from '@/sync/domains/workflows/workflowCodeStepTools';
import { useWorkflowRunVisibility } from './useWorkflowRunVisibility';
import { formatWorkflowRunTargetReviewSummary, projectWorkflowRunTargetReview } from './workflowRunTargetReview';
import type { WorkflowTestStepRequest } from '../editor/stepIo/WorkflowStepIoOverlay';
import { useWorkflowTestStepResults } from '../editor/stepIo/useWorkflowTestStepResults';
import { createWorkflowTestStepResultPlanner, filterWorkflowTestStepMockOutputs } from '../editor/stepIo/workflowStepOccurrence';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { workflowBlockCardName, workflowStepNamesPreview } from '@/sync/domains/workflows/workflowBlockLabel';
import {
  countWorkflowStepsV1,
  walkWorkflowBlocks,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachinePoolProjections } from '@/sync/engine/machines/useMachinePoolProjections';
import { useWorkflowRequesterDisclosure, WorkflowRequesterDisclosureView, useWorkflowMachineAccessClass } from '../presentation/WorkflowRequesterDisclosure';
import { RequesterDisclosureExplanation, RequesterDisclosureFoot } from '@/components/machines/managed/RequesterDisclosure';
import type { WorkflowRunNowRequest, WorkflowRunNowRetainedRequest } from './useWorkflowRunNowController';
import { readSessionProjectFilesCopySourceOperandV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { useWorkflowPlace } from '../editor/WorkflowProjectTargetControl';
import { isWorkflowTriggerProject, readWorkflowAuthoringTarget, readWorkflowRunMachineId } from '@/sync/domains/workflows/workflowProjectTarget';
import { WorkflowRunComputerLine } from '../presentation/WorkflowRunComputerLine';
import { readWorkflowRunPoolPlacement, readWorkflowRunPresetPlacement } from '../presentation/workflowRunComputer';
import { resolveAgentInputColumn } from '@/components/sessions/agentInput/layout/agentInputColumn';
import { WorkflowStartComputerOffline } from './WorkflowStartComputerOffline';
import { WorkflowRefusalMachineLink } from './WorkflowRefusalMachineLink';
import { WorkflowStartDetailsLead } from './WorkflowStartDetailsLead';
import type { WorkflowRunPendingComputer } from './resolveWorkflowRunPresetMachine';
import { WorkflowPendingRunApprovalNotice, WorkflowPendingRunStopButton, WorkflowStartingLine } from './WorkflowStartingLine';
import { useApprovalAccountLabel } from '@/components/approvals/useApprovalAccountLabel';
import type { WorkflowPendingRunApproval, WorkflowPendingRunStop } from './useWorkflowRunNowController';
import { isReviewerChoiceInput, useReviewerInputOptions } from './reviewerInputOptions';
import { defaultPullRequestReviewComposition, readManualReviewSession, readWorkflowReviewCompositionInputs, WorkflowReviewCompositionControl } from './WorkflowReviewCompositionControl';
import { createWorkflowTestChoiceChip, WORKFLOW_START_TESTS_CHIP_KEY } from './workflowTestChoiceChip';
import { offersWorkflowTestChoice, type WorkflowTestChoice } from './workflowTestChoice';
import { useWorkflowSuiteLastRun } from './useWorkflowSuiteLastRun';
import type { RepositoryWorkflowCheckout } from './repositoryWorkflowRuns';
import { useCalledWorkflowNames } from '../presentation/useCalledWorkflowNames';
import type { WorkflowTestSelectionRequestV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import {
  createWorkflowStartPlacementChips,
  WORKFLOW_START_WHERE_CHIP_KEY,
} from './workflowStartPlacementChips';
import {
  getWorkflowStartVisibilityChipPlacement,
  getWorkflowStepTargetsChipPlacement,
} from '../workflowComposerControlPlacements';

const styles = StyleSheet.create((theme) => ({
  root: { minWidth: 0 },
  // The request's label and status sit in the composer's own column, so they share
  // the card's edges on every host and width (New centres that column on a wide page).
  column: { width: '100%', alignItems: 'center' },
  columnInner: { width: '100%' },
  footer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: theme.space.s8,
    paddingBottom: theme.space.s12,
    paddingTop: theme.space.s8,
  },
  status: {
    flex: 1,
    minWidth: 0,
    minHeight: theme.space.s16,
    justifyContent: 'center',
    gap: theme.space.s4,
  },
  summary: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    paddingVertical: theme.space.s12,
    paddingBottom: theme.space.s8,
  },
  mainLabel: {
    ...Typography.variant('meta'),
    color: theme.colors.text.primary,
    paddingTop: theme.space.s12,
  },
  start: { alignItems: 'flex-end', gap: theme.space.s4 },
  rootFill: { flexGrow: 1 },
  footerAtFoot: { marginTop: 'auto' },
  /** A window's own foot says the status, so what is left here keeps no room while it says nothing. */
  footerInWindow: { paddingBottom: 0 },
  statusInWindow: { minHeight: 0 },
  footerStacked: { flexDirection: 'column', alignItems: 'stretch' },
  statusStacked: { flex: 0 },
  shortcut: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
  keyHint: {
    ...{
      ...Typography.variant('micro', 'regular'),
      ...Typography.mono(),
      ...Typography.tabular(),
    },
    color: theme.colors.text.secondary,
  },
  fields: { gap: theme.space.s12, padding: theme.space.s12 },
  /** The surface around the fields owns their left and right edge. */
  flushFields: { paddingHorizontal: 0 },
  inputFields: { gap: theme.space.s12 },
  hiddenFields: { display: 'none' },
  /** A segmented choice is as wide as its words, starting at the field edge. */
  choice: { flexDirection: 'row' },
  /** The window's fixed foot: on whose computer it runs, above the actions. */
  windowFoot: { gap: theme.space.s12 },
  reuse: { paddingTop: theme.space.s16, paddingBottom: theme.space.s8 },
  secondary: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  required: {
    ...Typography.variant('meta'),
    color: theme.colors.text.destructive,
  },
  /** Readiness, not an error: quiet warning tone, aligned with the composer card's content edge. */
  readiness: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  readinessText: {
    color: theme.colors.state.warning.textForeground,
    flexShrink: 1,
  },
  // Popover and sheet content carries its own ink; a bare Text has no colour and reads black on dark.
  body: { color: theme.colors.text.primary },
  // The request is typed in the composer; its readiness leads the Inputs fields at their own rhythm.
  mainReadiness: {
    paddingHorizontal: theme.space.s12,
    paddingTop: theme.space.s12,
  },
  visibilityStatus: { color: theme.colors.text.secondary, flexShrink: 1 },
}));

/**
 * The review rows ("Agent and model", "Each step runs in") start on the column's one gutter, where the title,
 * description and Request label start, rather than a row inset in from it (FIN-DESIGN-ACCEPT-9 X3).
 */
const REVIEW_ROWS_ON_COLUMN_EDGE: HappierPageSection = { rowDividerColor: 'transparent', rowInsetPx: 0, framed: false };

const EMPTY_RAW_TEXT: Readonly<Record<string, string>> = {};
const NO_POOL_SCOPES: Parameters<typeof useMachinePoolProjections>[0] = [];
const EMPTY_VALUES: Readonly<Record<string, JsonValue>> = {};
const EMPTY_AUTOCOMPLETE_KINDS: React.ComponentProps<
  typeof AgentInput
>['autocompleteKinds'] = [];
const EMPTY_AUTOCOMPLETE_SUGGESTIONS: React.ComponentProps<
  typeof AgentInput
>['autocompleteSuggestions'] = async () => [];

const NO_TEST_RUN_IDS: readonly string[] = [];
const NO_REUSE_INPUTS: readonly WorkflowRunReuseInput[] = [];
const NO_REUSE_FILES: readonly WorkflowRunReuseFile[] = [];
const NO_FILE_READS: ReadonlyMap<string, WorkflowRunFileRead> = new Map();

type ResolvedTestStep = Pick<WorkflowTestStepRequest, 'mockOutputs' | 'lastResults'>;

export type WorkflowRunReuseChoice = 'repeat' | 'last' | 'first' | 'changed' | 'private';

export type WorkflowRunRepeatAudience = Readonly<{
  visibleTeamId: string | null;
  teamLabel: string | null;
  discussion: Extract<WorkflowRunSummaryV1['origin'], { kind: 'direct' }>['discussion'];
  sessionIds: readonly string[];
}>;

/** What one input was then and is in this start, in words. */
export type WorkflowRunReuseInput = Readonly<{ name: string; title: string; then: string; now: string }>;

type WorkflowRunArtifactReplacements = NonNullable<Parameters<typeof preparePrivateWorkflowRunStartV1>[0]['artifactReplacements']>;
/** `null` leaves the step that reads the file out. */
type WorkflowRunFileReplacement = WorkflowRunArtifactReplacements[string][string];
/** What reading one edition answered; only `ready` says that it is there. */
export type WorkflowRunFileRead = Readonly<{ state: 'ready' | 'gone' | 'failed'; title?: string; savedAt?: number; retry: () => void }>;

/** A file the first Run read, and the other one this start reads instead. */
export type WorkflowRunReuseFile = Readonly<{
  key: string;
  name: string;
  accepted: Readonly<{ artifactId: string; bodyVersion: number }>;
  /** Every step that reads it. */
  reads: readonly Readonly<{ sourceKey: string; blockId: string }>[];
  /** Reading the edition from then; absent until it has an answer. */
  read: WorkflowRunFileRead | undefined;
  /** An exact repeat only takes the file from then. */
  replaceable: boolean;
  /** Absent while it takes the edition from then. */
  replacement: WorkflowRunFileReplacement | undefined;
  /** Reading the edition this start takes; absent until it has an answer. */
  takes: WorkflowRunFileRead | undefined;
}>;

export type WorkflowRunReuseReview = Readonly<{
  choice: WorkflowRunReuseChoice;
  onChangeChoice: (choice: WorkflowRunReuseChoice) => void;
  repeatAvailable: boolean;
  /** Its steps were changed while it ran: it repeats with its `last` or its `first` ones, never exactly. Null ones aren't known yet. */
  changedSteps: Readonly<Record<'last' | 'first', WorkflowDefinitionV1 | null>> | null;
  acceptedInputs: Readonly<Record<string, JsonValue>>;
  acceptedAudience: WorkflowRunRepeatAudience;
  changedSessionIds: (inputs: Readonly<Record<string, JsonValue>>) => readonly string[];
  effects: readonly WorkflowRepeatedEffectV1[];
  runId: string;
  /** When it ended. */
  ranAt: number | null;
  /** Other files than the ones from then; `null` while an earlier request, which holds its own, is unsettled. */
  artifactReplacements: WorkflowRunArtifactReplacements | null;
  onReplaceArtifacts: (next: WorkflowRunArtifactReplacements) => void;
  /** Why it can't start with these replacements: a step that stays reads what a file left out would have given. */
  replacementsRefusal: Extract<PrivateWorkflowRunStartReviewV1, { kind: 'unavailable' }> | null;
  /** The inputs one file read takes its edition from. */
  fileInputNames: (read: Readonly<{ sourceKey: string; blockId: string }>) => readonly string[];
  /** Everything these choices leave out besides the file reads themselves. */
  omittedBlocks: readonly Readonly<{ blockId: string; name: string }>[];
  /** Prepared without `artifactReplacements`, so it names the files from then. */
  privateStart: Omit<Extract<PrivateWorkflowRunStartReviewV1, { kind: 'ready' }>, 'prepared'>
    | Extract<PrivateWorkflowRunStartReviewV1, { kind: 'unavailable' }>;
}>;

export type WorkflowRunComposerProps = Readonly<{
  reuseReview?: WorkflowRunReuseReview;
  /** The window this stands in alone: its question and its answers go in the window's head and foot. */
  reviewWindow?: Readonly<{ onClose: () => void; setChrome: NonNullable<CustomModalInjectedProps['setChrome']> }>;
  inputs: readonly WorkflowInputDefinition[];
  /** Discovery reopens this admitted descriptor; local field bags cannot grant a source read. */
  optionsConsumer?: Extract<InputOptionsConsumerV1, { kind: 'workflow' }>;
  values: Readonly<Record<string, JsonValue | undefined>>;
  onChangeValues: (
    next: Readonly<Record<string, JsonValue | undefined>>,
  ) => void;
  rawTextValues?: Readonly<Record<string, string>>;
  onChangeRawTextValues?: (next: Readonly<Record<string, string>>) => void;
  onRun: (
    inputs: Readonly<Record<string, JsonValue>> | undefined,
    roleOverrides?: readonly RoleOverrideV1[],
    visibleTeamId?: string,
    /** The committed repository folder after applying any unfinished text buffer. */
    directory?: string,
    /** Which tests of a suite, when the person asked for less than all. */
    testSelection?: WorkflowTestSelectionRequestV1,
    resolvedTestStep?: ResolvedTestStep,
    workflowStartFormDisclosure?: WorkflowRunNowRequest['workflowStartFormDisclosure'],
    settings?: WorkflowRunStartRequestV1['settings'],
  ) => void;
  definition?: WorkflowDefinitionV1;
  /** A draft can fail validation before it can produce a definition. */
  draftIssue?: Readonly<{ issue: WorkflowValidationIssue; draft: WorkflowEditorDraft }> | null;
  sourceArtifactId?: string | null;
  /** The file this starts, when it stands in a repository; the same object for as long as it is the same file. */
  repositoryCheckout?: RepositoryWorkflowCheckout | null;
  privateTestStep?: boolean;
  testStep?: WorkflowTestStepRequest;
  /** Accepted repeat facts: their presence makes targets and Roles read-only. */
  materializedLeaves?: readonly WorkflowMaterializedLeafV1[];
  frozenChildren?: WorkflowAcceptedSnapshotV1['frozenChildren'];
  agentOverride?: WorkflowReplayAgentOverrideV1;
  /** The Run this start repeats: what goes along is what that Run brought. */
  replayRunId?: string;
  /** Accepted Review inputs still travel through submission. */
  reviewImproveWithoutRoundLimit?: boolean;
  roleOverrides?: readonly RoleOverrideV1[];
  onChangeRoleOverrides?: (overrides: readonly RoleOverrideV1[]) => void;
  visibleTeamId?: string;
  onChangeVisibleTeamId?: (teamId: string) => void;
  onCancel: () => void;
  pending?: boolean;
  /** The cloud computer a pending start waits for (`WorkflowRunNowController.pendingComputer`). */
  pendingComputer?: WorkflowRunPendingComputer | null;
  pendingApproval?: WorkflowPendingRunApproval | null;
  pendingStop?: WorkflowPendingRunStop | null;
  /** Admission is unresolved after a lost reply, rather than refused. */
  reconciling?: boolean;
  /**
   * Why the last Start was refused, from the canonical Workflow problem owner.
   */
  startProblem?: (Pick<WorkflowProblemPresentation, 'message' | 'technicalDetails' | 'startRecovery' | 'machineLink' | 'inputField'>
    & Partial<Pick<WorkflowProblemPresentation, 'accessibilitySemantics' | 'declinedByAccountId' | 'approval'>>) | null;
  startDisabled?: boolean;
  /** Why this start can't work whatever else is filled in: said first, before any press. */
  startRefusal?: string;
  /** No folder is chosen where this start needs one: said in the readiness line, beside a missing input or Team. */
  startNeedsFolder?: boolean;
  /**
   * The request this surface already sent while its admission is unsettled
   * (`WorkflowRunNowController.retainedRequest`). Start re-sends exactly it,
   * so the review shows its values read-only instead of the editable ones.
   */
  retainedRequest?: WorkflowRunNowRetainedRequest | null;
  /** The opening launcher requests focus once its caller input and Start are ready. */
  autoFocusComposer?: boolean;
  /** Opened by a press on Run now: that press is the yes, so it starts by itself when there is nothing to fill in or choose. */
  startWhenNothingToChoose?: boolean;
  /** Opened to choose tests of a suite: the sheet waits for Start, with that choice already open. */
  choosingTests?: boolean;
  /** A host with its own gutter (the Start pane and phone sheet) sets the column's side inset; defaults to the conversation's. */
  contentPaddingHorizontal?: number;
  /** A host whose section sizes the card (Docked) passes `null`, as it does to its own composer. */
  maxWidthCap?: number | null;
  /** Hangs from the control that already names the run key (Run now): Start does not repeat it. */
  triggerNamesShortcut?: boolean;
  testIDPrefix?: string;
  workflowName?: string;
  /** Host-owned placement facts beneath the shared workflow identity. */
  leadContent?: React.ReactNode;
  /**
   * The page the review hangs from already shows the workflow's mark, name and summary (Run now in the
   * editor): the review draws no second identity lead (FIN-DESIGN-ACCEPT-2 F13).
   */
  identityOnPage?: boolean;
  preview?: string;
  includesUnsavedEdits?: boolean;
  notice?: string;
  testRun?: boolean;
  machineId?: string | null;
  directory?: string | null;
  /** An editable start's folder owner; repository Review inputs project this same directory. */
  onChangeDirectory?: (directory: string) => void;
  machineName?: string | null;
  machineHomeDir?: string | null;
  executionTarget?: WorkflowRunNowRequest['executionTarget'];
  serverId?: string | null;
  /** Exact invoking Session, used by the shared declared context-default owner. */
  originSession?: ActionSessionAddressV1;
  /** Placement comes from the host, including New's phone floating composer. */
  surfaceGroup?: React.ComponentProps<typeof AgentInput>['surfaceGroup'];
  /** The existing Where and folder controls for an editable Workflow start. */
  startPlacement?: Omit<Parameters<typeof createWorkflowStartPlacementChips>[0], 'placeLabels'>;
  onStartPlacementRecovered?: () => void;
  extraActionChips?: readonly AgentInputExtraActionChip[];
  /** The composer's own status row: a machine being created for this task (D23) shows its progress here. */
  statusBadges?: React.ComponentProps<typeof AgentInput>['statusBadges'];
  /** The host's own status-row actions (a docked composer's new draft, collapse and close): kept in every mode. */
  statusTrailingActions?: React.ComponentProps<typeof AgentInput>['statusTrailingActions'];
  /** The host's own status line (a docked draft's "New session"): kept in every mode. */
  connectionStatus?: React.ComponentProps<typeof AgentInput>['connectionStatus'];
  /** A card in the composer's status region: the machine this task is creating. */
  statusCard?: React.ComponentProps<typeof AgentInput>['statusCard'];
  workflowChip?: AgentInputExtraActionChip;
  /** Retained, but never submitted, when the selection has no text input. */
  retainedText?: string;
  authoringControls?: Pick<
    React.ComponentProps<typeof AgentInput>,
    | 'machineName'
    | 'machinePopover'
    | 'currentPath'
    | 'folderChipState'
    | 'onRemoveFolder'
    | 'pathPopover'
  >;
  /** Catalog-facing input copy (built-ins); authored workflows name their inputs themselves. */
  /** The host's own Agent and model picker for this draft, shown on the review's Agent row in place of its summary. */
  agentControl?: React.ReactNode;
  /** Demand-mounted choice from the shared executable participant picker. */
  pickAgentParticipant?: React.ComponentProps<
    typeof InputTypePickerHostProvider
  >['pickAgentParticipant'];
}>;

function WorkflowRunAgentSummary(props: Readonly<{
  definition: WorkflowDefinitionV1; testID: string; serverId?: string | null;
}>) {
  const values = React.useMemo(() => resolveWorkflowStepSelectionV1({
    defaults: props.definition.defaults, purpose: 'authoring',
  }).selection, [props.definition.defaults]);
  const presentEngine = useRoleEnginePresentation(props.serverId);
  const modelId = readAuthoredSessionModelRef(values)?.modelId;
  const engine = values.agentTarget ? presentEngine({ agentTargetKey: buildBackendTargetKeyV2(values.agentTarget),
    ...(modelId ? { modelId } : {}) }) : null;
  const engineChoice = readWorkflowEngineChoiceV1(props.definition.defaults);
  const roleName = useRoleDisplayName(engineChoice && 'roleId' in engineChoice ? engineChoice.roleId : null,
    props.definition.roles, props.serverId ?? undefined);
  const summary = formatSessionAuthoringEngineLabel({ values,
    engine: engineChoice, workflowInputs: props.definition.inputs, workflowRoles: props.definition.roles, roleName,
    agentLabel: engine?.label ?? t('workflows.input.unavailable') });
  return <Item testID={props.testID} title={t('workflows.page.sections.agentTitle')}
    subtitle={summary} showChevron={false} subtitleLines={0} />;
}

function WorkflowApprovalDeclineReason({ serverId, decidingAccountId, fallback }: Readonly<{
  serverId: string | null;
  decidingAccountId: string;
  fallback: string;
}>) {
  const decider = useApprovalAccountLabel(serverId, decidingAccountId, 'sentence');
  return decider ? `${t('detailPages.approval.requester.declinedBy')} ${decider}` : fallback;
}

/** One start presentation; FIN owns defaults, validation and the admitted input map. */
export function WorkflowRunComposer(
  props: WorkflowRunComposerProps,
): React.ReactElement {
  const { theme } = useUnistyles();
  const shortcutLabel = useKeyboardShortcutLabel('workflow.run');
  const router = useRouter();
  const invitationApproval = props.startProblem?.approval;
  // The key is said once: not beside a trigger that already names it, and not on a phone, which has no keys.
  const phone = useDeviceType() === 'phone';
  // In the phone Start sheet the one primary sits at the sheet's foot at full width (lab flows PSPEC),
  // as the opinion sheet's does; every other host keeps Start at the action size under the composer.
  const phoneSheet = React.useContext(PhoneDetailsStartContext) !== null;
  const runShortcut =
    phone || props.triggerNamesShortcut === true ? undefined : shortcutLabel;
  const prefix = props.testIDPrefix ?? 'workflow-run-inputs';
  const notice = props.notice ?? (props.testRun ? t('workflows.testRun.notice') : undefined);
  const acceptedRepeat = props.materializedLeaves !== undefined;
  // Replay admission validates the immutable accepted bindings, not today's authored defaults or catalog.
  const wholeNewStart = props.testStep === undefined && props.retainedRequest == null;
  const definitionIssue = React.useMemo(() => {
    if (acceptedRepeat) return null;
    if (props.draftIssue !== undefined) return props.draftIssue?.issue ?? null;
    return props.definition ? firstBlockingWorkflowIssue(validateWorkflowDefinition(props.definition,
      wholeNewStart ? { forStart: true } : {})) : null;
  }, [acceptedRepeat, props.definition, props.draftIssue, wholeNewStart]);
  const roleIds = React.useMemo(
    () => (props.definition ? workflowUsedRoleIds(props.definition) : []),
    [props.definition],
  );
  // While an earlier request is unsettled, the review is that request: its inputs, Roles and Team.
  const retained = props.retainedRequest ?? null;
  const reuseReview = props.reuseReview;
  const reviewWindow = props.reviewWindow;
  const changedRepeat = reuseReview?.choice === 'changed';
  const startsPrivately = reuseReview?.choice === 'private';
  const repeatSteps = reuseReview?.choice === 'last' || reuseReview?.choice === 'first' ? reuseReview.choice : undefined;
  const exactInputs = reuseReview?.choice === 'repeat' ? reuseReview.acceptedInputs : undefined;
  const reviewedDefinition = retained?.reviewedDefinition ?? props.definition;
  const reviewCompositionInputs = React.useMemo(() => readWorkflowReviewCompositionInputs(reviewedDefinition), [reviewedDefinition]);
  const { showsWorkflowAgent, hasSteps } = React.useMemo(() => reviewedDefinition
    ? readWorkflowBlockShape(reviewedDefinition) : { showsWorkflowAgent: false, hasSteps: false }, [reviewedDefinition]);
  const reviewedMachineId = retained?.project?.machineId ?? props.machineId;
  const startTarget = props.startPlacement?.pool ?? props.startPlacement?.target;
  // The work runs on the computer its placement names, also while the folder is on another one.
  const reviewedRunMachineId = readWorkflowRunMachineId(retained?.project ?? startTarget) ?? props.machineId;
  const agentReadinessCause = useWorkflowRunAgentReadiness({
    definition: definitionIssue === null ? reviewedDefinition : undefined,
    materializedLeaves: props.materializedLeaves,
    frozenChildren: props.frozenChildren,
    agentOverride: props.agentOverride,
    machineId: reviewedRunMachineId,
    serverId: props.serverId,
    enabled: retained === null,
  });
  const suppliedMachineName = props.machineName ?? props.authoringControls?.machineName;
  const scopedMachineName = useServerScopedMachineLabel(props.serverId, suppliedMachineName ? null : reviewedMachineId);
  const reviewedProject = retained?.project ?? (reviewedMachineId && props.directory
    ? { machineId: reviewedMachineId, directory: props.directory } : null);
  // One Where: the composer's chip already says it and changes it; the review row stands in only without one.
  const presented = useLayoutPresentationActive();
  const startPlacement = props.startPlacement;
  const projectTarget = startPlacement?.target;
  const conversation = reviewedDefinition?.defaults.conversation;
  const startPlacementTarget = React.useMemo(() => projectTarget && isWorkflowTriggerProject(projectTarget)
    ? readWorkflowAuthoringTarget(projectTarget, conversation) : projectTarget, [projectTarget, conversation]);
  const placementRefusal = retained === null && startPlacement?.onChange !== undefined
    && props.startProblem?.startRecovery === 'choose_own_machine' ? props.startProblem : null;
  const canChooseOwnMachine = placementRefusal !== null;
  const hasWhereChip = startPlacement !== undefined;
  const scopedPlacementMachines = useMachineListForServer(startPlacement?.accountLifetime?.scope.serverId ?? props.serverId ?? '',
    hasWhereChip && startPlacement?.onChange !== undefined && startPlacement.machines === undefined, presented);
  const onStartPlacementRecovered = props.onStartPlacementRecovered;
  const startPlace = useWorkflowPlace({ target: startPlacement?.pool ?? startPlacementTarget,
    machineName: startPlacement?.machineName ?? scopedMachineName, machineHomeDir: startPlacement?.machineHomeDir, conversation });
  // The files are read from their own computer when the Run starts, so its being away is said before the press.
  const copyPlacement = startTarget && 'sessionPlacement' in startTarget ? startTarget.sessionPlacement : undefined;
  const copySource = retained === null && copyPlacement ? readSessionProjectFilesCopySourceOperandV1({
    // A Pool's computer isn't known yet; only the files it will get matter here.
    placement: copyPlacement.kind === 'pool' ? { ...copyPlacement, kind: 'managed' } : copyPlacement,
    projectFiles: startPlace.preset?.projectFiles })?.input : undefined;
  // The start's admission owner refuses this copy again; here it is only said before the press, for a receiver already chosen.
  const copyReceiver = copyPlacement?.kind === 'machine' ? copyPlacement.target : undefined;
  const copyReceiverAccess = useWorkflowMachineAccessClass(copyReceiver?.serverId, copyReceiver?.machineId);
  const copyRefused = copySource !== undefined && copyReceiver !== undefined
    && (copySource.serverId !== copyReceiver.serverId || copySource.machineId !== copyReceiver.machineId)
    && !canCopyWorkflowProjectFilesForCauseV1({ causeKind: 'manual', invokedByOwner: true, restricted: copyReceiverAccess === 'restricted' });
  const startRefusal = props.startRefusal ?? (copyRefused ? t('workflows.start.copyNeedsFullAccess') : undefined);
  // A saved cloud computer or a Pool gets its computer at the start; only a computer already chosen can be offline.
  const runsOnMachineId = retained === null && !canChooseOwnMachine && copyPlacement?.kind !== 'preset' && copyPlacement?.kind !== 'pool'
    ? reviewedRunMachineId : null;
  const placeMachineLabel = startPlace.machineName;
  const placeFolderLabel = startPlace.folderLabel;
  const placeInProjectFolder = startPlace.projectFolder !== undefined;
  const startPlacementChips = React.useMemo(() => {
    if (!startPlacement) return [];
    const chips = createWorkflowStartPlacementChips({
      ...startPlacement,
      target: startPlacementTarget,
      machineName: startPlacement.machineName ?? scopedMachineName,
      placeLabels: { machine: placeMachineLabel, folder: placeFolderLabel, projectFolder: placeInProjectFolder },
      machines: startPlacement.machines ?? scopedPlacementMachines ?? undefined,
      ...(canChooseOwnMachine ? {
        ownedMachinesOnly: true,
        pool: null,
        onChangePool: undefined,
      } : {}),
      ...(startPlacement.onChange ? {
        onChange: (target) => {
          const changedMachine = readWorkflowRunMachineId(target) !== readWorkflowRunMachineId(startPlacement.target);
          if (canChooseOwnMachine && !changedMachine) return;
          startPlacement.onChange?.(target);
          if (changedMachine) onStartPlacementRecovered?.();
        },
      } : {}),
    });
    return canChooseOwnMachine ? chips.filter(chip => chip.key === WORKFLOW_START_WHERE_CHIP_KEY) : chips;
  }, [startPlacement, startPlacementTarget, canChooseOwnMachine, onStartPlacementRecovered, placeFolderLabel, placeInProjectFolder, placeMachineLabel, scopedMachineName, scopedPlacementMachines]);
  const whereSummary = useWorkflowPlace({ target: readWorkflowAuthoringTarget(reviewedProject, conversation),
    machineName: suppliedMachineName ?? scopedMachineName, machineHomeDir: props.machineHomeDir, conversation }).summary
    ?? t('workflows.page.inspector.whereMissing');
  const reviewedExecutionTarget = retained ? retained.input.executionTarget : props.executionTarget;
  const screenWidth = useWindowWidth();
  const column = resolveAgentInputColumn({
    screenWidth,
    ...(props.contentPaddingHorizontal === undefined
      ? {}
      : { contentPaddingHorizontal: props.contentPaddingHorizontal }),
    ...(props.maxWidthCap === undefined ? {} : { maxWidthCap: props.maxWidthCap }),
  });
  const columnStyle = [
    styles.column,
    { paddingHorizontal: column.paddingHorizontal },
  ];
  const columnInnerStyle = [
    styles.columnInner,
    column.maxWidth === undefined ? null : { maxWidth: column.maxWidth },
  ];
  const retainedSource = retained?.input.source;
  const visibility = useWorkflowRunVisibility(
    acceptedRepeat || props.privateTestStep ? null : props.sourceArtifactId,
    { selectedTeamId: props.visibleTeamId, onChange: props.onChangeVisibleTeamId },
  );
  const requesterDisclosure = useWorkflowRequesterDisclosure({
    machineId: reviewedRunMachineId,
    serverId: props.serverId,
    retention: 'run',
  });
  const visibleTeamId =
    retainedSource !== undefined
      ? retainedSource.kind === 'catalog' || retainedSource.kind === 'repo'
        ? null
        : (retainedSource.visibleTeamId ?? null)
      : visibility.resolution?.ok
        ? visibility.resolution.visibleTeamId
        : null;
  const selectedTeam = visibility.teams.find(
    (team) => team.id === visibleTeamId,
  );
  const visibilityLabel = selectedTeam
    ? t('workflows.start.visibility.visibleTo', {
        team: selectedTeam.name ?? selectedTeam.id,
      })
    : t('workflows.start.visibility.chooseTeam');
  const roleDraft = useWorkflowRunRolePrefill(
    !acceptedRepeat && roleIds.length > 0 ? props.sourceArtifactId : null,
    { overrides: props.roleOverrides, onChange: props.onChangeRoleOverrides },
    props.definition?.roles,
  );
  const roleOverrides = retained
    ? (retained.input.roleOverrides ?? props.roleOverrides ?? [])
    : (props.roleOverrides ?? roleDraft.overrides);
  // A start already handed over also names the Agent each open Role resolved to; nobody changed those.
  const changedRoleCount = retained || acceptedRepeat
    ? roleOverrides.filter(override => workflowRunChangedRoles([override], reviewedDefinition?.roles)).length
    : roleOverrides.length;
  const roles = useWorkflowRunRoleSelections(props.definition, roleIds, roleOverrides, {
    enabled: !acceptedRepeat && roleIds.length > 0,
    start: retained === null ? {
      serverId: props.serverId,
      machineId: props.startPlacement?.pool ? null : (reviewedRunMachineId ?? null),
      originSession: props.originSession,
    } : undefined,
  });
  const startRoleOverrides = roles.startOverrides;
  const roleStartStatus = roles.startPending && roleDraft.status === 'ready' ? 'loading' : roleDraft.status;
  const targetReview = React.useMemo(() => projectWorkflowRunTargetReview({
    definition: reviewedDefinition, materializedLeaves: props.materializedLeaves, executionTarget: reviewedExecutionTarget,
    roleSelection: roles.catalog.status === 'ready' ? {
      workflowRoles: reviewedDefinition?.roles, runOverrides: startRoleOverrides,
      settingsRoles: Object.fromEntries(roles.catalog.entries.map(entry => [entry.roleId, entry.role])),
      settingsOverrides: Object.fromEntries(roles.catalog.entries.flatMap(entry =>
        entry.override ? [[entry.roleId, entry.override] as const] : [])),
    } : undefined,
  }), [reviewedDefinition, props.materializedLeaves, reviewedExecutionTarget, roles.catalog, startRoleOverrides]);
  // A test or suite of Actions alone runs none of its steps in a Session.
  const sayWhereStepsRun = reviewedDefinition?.purpose === undefined || hasSteps || targetReview.length > 0;
  const [localRawTextValues, setLocalRawTextValues] = React.useState<
    Readonly<Record<string, string>>
  >({});
  // On a Pool the folder is that of the computer the Run gets, so there is nothing to change or ask for.
  const repositoryReview = reviewCompositionInputs?.kind === 'repository' ? reviewCompositionInputs : null;
  const pullRequestReview = reviewCompositionInputs?.kind === 'pullRequest' ? reviewCompositionInputs : null;
  const ownsPlacementDirectory = Boolean(props.onChangeDirectory || props.startPlacement?.pool);
  const directoryInput = retained === null && (ownsPlacementDirectory || (!acceptedRepeat && props.directory))
    ? repositoryReview?.cwd : undefined;
  const rawTextValues = retained || exactInputs !== undefined
    ? EMPTY_RAW_TEXT
    : (props.rawTextValues ?? localRawTextValues);
  const setRawTextValues = props.onChangeRawTextValues ?? setLocalRawTextValues;
  const authoredValues = retained
    ? (retained.input.inputs ?? EMPTY_VALUES)
    : exactInputs ?? props.values;
  const acceptedStepInputs = repeatSteps !== undefined && Object.keys(rawTextValues).length === 0
    && sameStrictJsonValue(authoredValues, reuseReview?.acceptedInputs) ? reuseReview?.acceptedInputs : undefined;
  const values = React.useMemo(() => directoryInput ? {
    ...authoredValues,
    [directoryInput]: (ownsPlacementDirectory ? props.directory : authoredValues[directoryInput] ?? props.directory) ?? '',
  } : authoredValues, [authoredValues, directoryInput, ownsPlacementDirectory, props.directory]);
  const shownRequesterDisclosure = canChooseOwnMachine ? null : requesterDisclosure;
  const scopedRequesterMachineId = shownRequesterDisclosure?.signIn === 'scoped' ? shownRequesterDisclosure.machineId : null;
  const { replayRunId, agentOverride } = props;
  const retainedReplay = retainedSource?.kind === 'inline' ? retainedSource.replay : undefined;
  // Chosen steps that aren't read yet are shown, and can't start: nothing is asked about them.
  const stepsUnread = repeatSteps !== undefined && props.startDisabled === true;
  const codeStepsWithTools = React.useMemo(() => scopedRequesterMachineId && reviewedDefinition
    ? readCodeStepsWithTools(reviewedDefinition) : undefined, [scopedRequesterMachineId, reviewedDefinition]);
  const changeValues = React.useCallback((next: WorkflowRunComposerProps['values']) => {
    if (!directoryInput || !ownsPlacementDirectory) { props.onChangeValues(next); return; }
    const directory = next[directoryInput];
    if (typeof directory === 'string' && directory !== props.directory) props.onChangeDirectory?.(directory);
    const inputs = { ...next };
    delete inputs[directoryInput];
    props.onChangeValues(inputs);
  }, [directoryInput, ownsPlacementDirectory, props.directory, props.onChangeDirectory, props.onChangeValues]);
  const changeReviewCompositionValues = React.useCallback((next: WorkflowRunComposerProps['values']) => {
    changeValues(pullRequestReview ? { ...values, ...next } : next);
    const buffers = { ...rawTextValues };
    const names = pullRequestReview ? [pullRequestReview.composition]
      : repositoryReview ? [repositoryReview.reviewers, repositoryReview.instructions, repositoryReview.cwd, repositoryReview.steps] : [];
    for (const name of names) {
      if (name !== undefined) delete buffers[name];
    }
    setRawTextValues(buffers);
  }, [changeValues, pullRequestReview, rawTextValues, repositoryReview, setRawTextValues, values]);
  const fields = React.useMemo(() => {
    const projected = projectWorkflowRunInputFields({
      inputs: props.inputs, definition: props.definition, values, rawTextValues, originSession: props.originSession,
      startsByHandAt: Date.now(),
    });
    if (!pullRequestReview || retained || values[pullRequestReview.composition] !== undefined
      || rawTextValues[pullRequestReview.composition] !== undefined) return projected;
    const session = readManualReviewSession(projected.find(field => field.definition.name === pullRequestReview.session)?.value);
    if (!session) return projected;
    return projected.map(field => field.definition.name === pullRequestReview.composition && field.value === undefined
      ? projectWorkflowRunInputFields({
        inputs: [field.definition], values: { [field.definition.name]: defaultPullRequestReviewComposition(session) },
      })[0]!
      : field);
  }, [props.inputs, props.definition, values, props.originSession, pullRequestReview, rawTextValues, retained]);
  const reviewCompositionValues = React.useMemo(
    () => reviewCompositionInputs === null ? EMPTY_VALUES : buildWorkflowRunStartInputs(fields) ?? EMPTY_VALUES,
    [fields, reviewCompositionInputs],
  );
  // Nothing in the review can change while it re-sends the retained request.
  const locked = props.pending === true || retained !== null || exactInputs !== undefined;
  // The line says which request it re-sends: this Run, Run again, or Another round.
  const retainedLine =
    retained?.unresolved !== true
      ? null
      : retainedSource?.kind === 'inline' && retainedSource.replay
        ? retainedSource.replay.intent === 'another_round'
          ? t('workflows.start.retry.anotherRound')
          : t('workflows.start.retry.runAgain')
        : t('workflows.start.retry.start');
  // Host-bound inputs (the previous round, a trigger id, a diff fingerprint) are never asked; they keep their defaults.
  const { reviewImproveWithoutRoundLimit } = props;
  const reuseStart = reuseReview?.privateStart;
  const artifactReplacements = reuseReview?.artifactReplacements;
  const fileInputNames = reuseReview?.fileInputNames;
  // One owner for a file's edition: a new start takes it from the files of the review, a repeat with other inputs from its inputs.
  const fileInputs = React.useMemo(() => new Set(startsPrivately && artifactReplacements && fileInputNames && reuseStart?.kind === 'ready'
    ? reuseStart.acceptedFileEditions.flatMap(fileInputNames) : []), [artifactReplacements, fileInputNames, reuseStart, startsPrivately]);
  const personFields = React.useMemo(
    () => fields.filter(({ definition }) => isWorkflowPersonInput(definition) && !fileInputs.has(definition.name)
      && !(reviewImproveWithoutRoundLimit && (definition.name === 'reviewInput' || definition.name === REVIEW_WORKFLOW_IMPROVE_EVALUATIONS_INPUT_V1))),
    [fields, fileInputs, reviewImproveWithoutRoundLimit],
  );
  const refusedInput = personFields.find((field) => field.definition.name === props.startProblem?.inputField);
  const mainName = findWorkflowMainInput(props.inputs)?.name;
  const main =
    personFields.find((field) => field.definition.name === mainName && field.definition.name !== directoryInput) ?? null;
  // Each participant input is its own composer chip (dpRev 4); the other inputs share Inputs.
  const participantFields = React.useMemo(
    () => personFields.filter((field) => field !== main && isParticipantInput(field.definition)),
    [personFields, main],
  );
  const remaining = personFields.filter((field) => field !== main && !isParticipantInput(field.definition)
    && field.definition.name !== directoryInput
    && field.definition.name !== repositoryReview?.reviewers && field.definition.name !== repositoryReview?.steps
    && field.definition.name !== pullRequestReview?.composition);
  const compositionField = pullRequestReview && fields.find(field => field.definition.name === pullRequestReview.composition);
  const participantValues = React.useMemo(
    () => participantFields.map((field) => field.value),
    [participantFields],
  );
  const participantLabels = useExecutableParticipantLabels(participantValues, props.serverId ?? null);
  const missingFields = fields.filter(
    (field) => field.errorCode === 'missing_required_input',
  );
  const missing = missingFields.length;
  // The composer's own input (the Request) is said once, by the readiness row: the Inputs chip counts only its own fields.
  const inputsMissingFields = missingFields.filter((field) => remaining.includes(field));
  const blocked = exactInputs === undefined && acceptedStepInputs === undefined ? fields.find((field) => field.blocking) ?? null : null;
  // A suite runs all its tests until the person asks for less. A repeat and a single step keep what they came from.
  const choosesTests = !acceptedRepeat && !repeatSteps && props.privateTestStep !== true && reviewedDefinition?.purpose === 'suite'
    && offersWorkflowTestChoice(reviewedDefinition, Boolean(props.sourceArtifactId ?? props.repositoryCheckout));
  const accountLifetime = useWorkflowAccountLifetime();
  const [chosenTests, setChosenTests] = React.useState<WorkflowTestChoice>(undefined);
  const testChoice = retained ? retained.input.testSelection : choosesTests ? chosenTests : undefined;
  const noTestChosen = testChoice?.kind === 'exact' && testChoice.tests.length === 0;
  const lastSuiteRun = useWorkflowSuiteLastRun({ definition: reviewedDefinition, accountLifetime,
    sourceArtifactId: props.sourceArtifactId ?? null, repositoryCheckout: props.repositoryCheckout ?? null, enabled: choosesTests && retained === null });
  const calledTestNames = useCalledWorkflowNames(choosesTests ? reviewedDefinition ?? null : null, accountLifetime);
  // A retained request was reviewed when it was first sent; the canonical admission owner re-checks it.
  const testStep = props.testStep;
  const resultSelection = testStep?.resultSelection;
  const acceptedReuseInputs = reuseReview?.acceptedInputs;
  const submittedInputs = React.useMemo(() => (reuseReview ? retained?.input.inputs : undefined) ?? exactInputs ?? acceptedStepInputs
    ?? buildWorkflowRunStartInputs(fields) ?? (changedRepeat || repeatSteps ? EMPTY_VALUES : undefined),
  [acceptedStepInputs, changedRepeat, exactInputs, fields, repeatSteps, retained, reuseReview]);
  const signInPurposes = useWorkflowRunSignInPurposes(props.serverId, React.useMemo(() => scopedRequesterMachineId && reviewedDefinition && !stepsUnread ? {
    request: { source: { kind: 'inline' as const, definition: toWorkflowRunDefinition(reviewedDefinition),
      ...(retainedReplay ? { replay: retainedReplay } : replayRunId ? { replay: repeatSteps ? { runId: replayRunId, steps: repeatSteps } : { runId: replayRunId, agentOverride } } : {}) }, roleOverrides: [...startRoleOverrides],
      inputs: repeatSteps ? submittedInputs : Object.fromEntries(Object.entries(values).flatMap(([name, value]) => value === undefined ? [] : [[name, value] as const])) },
    machineId: scopedRequesterMachineId, directory: reviewedProject?.directory,
  } : null, [scopedRequesterMachineId, reviewedDefinition, stepsUnread, retainedReplay, replayRunId, repeatSteps, agentOverride, startRoleOverrides, submittedInputs, values, reviewedProject?.directory]));
  const changedReady = React.useMemo(() => changedRepeat && blocked === null
    && !sameStrictJsonValue(submittedInputs, reuseReview.acceptedInputs),
  [blocked, changedRepeat, reuseReview, submittedInputs]);
  const repeatAudience = React.useMemo<WorkflowRunRepeatAudience | null>(() => {
    if (!reuseReview || reuseReview.choice === 'private') return null;
    if (repeatSteps) return { ...reuseReview.acceptedAudience,
      sessionIds: reuseReview.changedSessionIds(submittedInputs ?? reuseReview.acceptedInputs) };
    if (reuseReview.choice !== 'changed') return reuseReview.acceptedAudience;
    return changedReady && submittedInputs !== undefined ? { ...reuseReview.acceptedAudience,
      sessionIds: reuseReview.changedSessionIds(submittedInputs) } : null;
  }, [changedReady, repeatSteps, reuseReview, submittedInputs]);
  const selection = React.useMemo(() => {
    if (resultSelection === undefined || testStep === undefined) return undefined;
    const planner = createWorkflowTestStepResultPlanner(resultSelection.draft, testStep.fromOccurrencePath);
    return {
      key: JSON.stringify(submittedInputs ?? {}),
      plan: (read: Parameters<typeof planner.plan>[1]) => planner.plan(submittedInputs, read),
      pins: testStep.mockOutputs,
    };
  }, [resultSelection, submittedInputs, testStep?.fromOccurrencePath, testStep?.mockOutputs]);
  const selectedResults = useWorkflowTestStepResults({
    enabled: selection !== undefined && blocked === null && retained === null,
    selection,
    runIds: resultSelection?.runIds ?? NO_TEST_RUN_IDS,
    retained: testStep?.lastResults,
    lifetime: resultSelection?.lifetime ?? null,
  });
  const resultReason = blocked !== null || selection === undefined ? null
    : selectedResults.unavailable !== null ? formatWorkflowProblemMessage(selectedResults.unavailable.failure)
      : selectedResults.searching ? t('common.loading')
        : selectedResults.missing.length > 0 && resultSelection !== undefined
          ? t('workflows.run.stepIo.testNeedsResult', { steps: joinList(selectedResults.missing.map(id => {
            const block = findWorkflowBlock(resultSelection.draft, id);
            return block === null ? id : workflowBlockCardName(block);
          })) }) : null;
  const reuseInputs = React.useMemo(() => {
    if (acceptedReuseInputs === undefined) return NO_REUSE_INPUTS;
    return personFields.flatMap(({ definition, value }): WorkflowRunReuseInput[] => {
      const period = typeof definition.defaultFrom === 'object';
      // Other structured values have no words of their own; the Inputs chip shows them.
      const size = isWorkflowBrowserSizeInput(definition);
      if (definition.inputType || (definition.valueType === 'json' && !period && !size)) return [];
      const describe = (input: JsonValue | undefined) => input === undefined ? '' : period ? describePeriod(input)
        : (size ? formatWorkflowExecutionLiteral(input, definition.name) : null) ?? formatWorkflowInputValue(input, definition.valueType);
      const then = describe(acceptedReuseInputs[definition.name]);
      const now = describe(value);
      return period || then !== now ? [{ name: definition.name, title: resolveWorkflowInputTitle(definition), then, now }] : [];
    });
  }, [acceptedReuseInputs, personFields]);
  // What reading the editions from then answered, for as long as this review is open.
  const [fileReads, setFileReads] = React.useState<ReadonlyMap<string, WorkflowRunFileRead>>(NO_FILE_READS);
  const onFileRead = React.useCallback((key: string, read: WorkflowRunFileRead) => setFileReads(current => new Map(current).set(key, read)), []);
  const reuseFiles = React.useMemo(() => {
    if (reuseStart?.kind !== 'ready' || !artifactReplacements) return NO_REUSE_FILES;
    const files = new Map<string, WorkflowRunReuseFile>();
    for (const { sourceKey, blockId, name, request: { artifactId, revision } } of reuseStart.acceptedFileEditions) {
      if (changedRepeat && fileInputNames?.({ sourceKey, blockId }).length) continue;
      // Steps that read one edition are one choice.
      const key = workflowRunFileKey(artifactId, revision.bodyVersion);
      const replacement = startsPrivately ? artifactReplacements[sourceKey]?.[blockId] : undefined;
      files.set(key, { key, name, accepted: { artifactId, bodyVersion: revision.bodyVersion }, read: fileReads.get(key), replaceable: startsPrivately,
        reads: [...(files.get(key)?.reads ?? []), { sourceKey, blockId }], replacement,
        takes: fileReads.get(replacement ? workflowRunFileKey(replacement.artifactId, replacement.revision.bodyVersion) : key) });
    }
    return [...files.values()];
  }, [artifactReplacements, changedRepeat, fileInputNames, fileReads, reuseStart, startsPrivately]);
  const onReplaceArtifacts = reuseReview?.onReplaceArtifacts;
  const onReplaceFiles = React.useCallback<React.ComponentProps<typeof WorkflowRunReuseChoiceView>['onReplaceFiles']>(changes => {
    const next: Record<string, Record<string, WorkflowRunFileReplacement>> = Object.fromEntries(Object.entries(artifactReplacements ?? {}).map(([key, blocks]) => [key, { ...blocks }]));
    for (const { file, by } of changes) for (const { sourceKey, blockId } of file.reads) {
      const blocks = next[sourceKey] ??= {};
      if (by === 'without') blocks[blockId] = null;
      else if (by !== 'then') blocks[blockId] = { artifactId: by.artifactId, revision: { headerVersion: by.headerVersion, bodyVersion: by.bodyVersion } };
      else delete blocks[blockId];
    }
    onReplaceArtifacts?.(next);
  }, [artifactReplacements, onReplaceArtifacts]);
  const filesTaken = retained === null ? reuseFiles.filter(file => file.replacement !== null) : NO_REUSE_FILES;
  const fileMissing = filesTaken.some(file => file.takes?.state === 'gone');
  const fileFailed = filesTaken.some(file => file.takes?.state === 'failed');
  const filesUnread = filesTaken.some(file => file.takes === undefined);
  const disabled =
    props.pending === true || props.pendingStop?.requested === true ||
    (retained === null &&
      (props.startDisabled === true ||
        startRefusal !== undefined ||
        (changedRepeat && !changedReady) ||
        props.startNeedsFolder === true ||
        fileMissing || fileFailed || filesUnread ||
        noTestChosen ||
        canChooseOwnMachine ||
        agentReadinessCause !== null ||
        blocked !== null ||
        resultReason !== null ||
        definitionIssue !== null ||
        (!acceptedRepeat && roleStartStatus !== 'ready') ||
        visibility.status !== 'ready' ||
        !visibility.resolution?.ok));
  const hasMainInput = main !== null;
  const [focusRef] = React.useState(() => Symbol('workflow-run-input'));
  const focusRequestRef = React.useRef<(() => void) | null>(null);
  const focusCurrentRef = React.useRef(false);
  focusCurrentRef.current = hasMainInput && !locked && presented;
  const onComposerFocusRequestChange = React.useCallback(
    (request: (() => void) | null) => {
      focusRequestRef.current = request;
    },
    [],
  );
  React.useEffect(() => {
    if (!hasMainInput) return;
    return registerComposerFocusTarget(focusRef, {
      isCurrent: () => focusCurrentRef.current,
      focusComposer: () => {
        if (!focusCurrentRef.current || !focusRequestRef.current) return false;
        focusRequestRef.current();
        return true;
      },
    });
  }, [focusRef, hasMainInput]);
  const initialFocusApplied = React.useRef(false);
  React.useEffect(() => {
    if (
      !props.autoFocusComposer ||
      disabled ||
      !presented ||
      !hasMainInput ||
      initialFocusApplied.current
    )
      return;
    initialFocusApplied.current = requestRegisteredComposerFocus(focusRef);
  }, [disabled, focusRef, hasMainInput, presented, props.autoFocusComposer]);
  // A Team still to choose is one more thing Start needs: it is said in the one readiness line, as "Team needed to
  // start", beside a missing input ("Request and Team needed to start") or once nothing earlier holds Start.
  const teamUnavailable = retained === null && visibility.selectionUnavailable;
  const teamMissing = retained === null && visibility.status === 'ready' && !visibility.resolution?.ok && !teamUnavailable;
  const teamTitle = teamMissing ? t('workflows.start.visibility.team') : null;
  const machineMissing = retained === null && props.startDisabled === true && props.startPlacement?.onChange !== undefined
    && !props.startPlacement.target && !props.startPlacement.pool;
  const placeTitles = [
    ...(machineMissing ? [t('newSession.wizardSection.machine')] : []),
    ...(retained === null && props.startNeedsFolder === true ? [t('newSession.wizardSection.folder')] : []),
    ...(teamTitle === null ? [] : [teamTitle]),
    ...(retained === null && noTestChosen ? [t('workflows.start.tests.atLeastOne')] : []),
  ];
  const missingInput = blocked?.minimumItemsNeeded !== undefined
    ? t('workflows.start.minimumItems', { name: resolveWorkflowInputTitle(blocked.definition), count: blocked.minimumItemsNeeded })
    : blocked?.errorCode === 'missing_required_input' ? resolveWorkflowInputTitle(blocked.definition) : null;
  const neededToStart = missingInput !== null ? joinList([missingInput, ...placeTitles]) : null;
  const earlierReason =
    !acceptedRepeat && roleDraft.status !== 'ready'
      ? roleDraft.status === 'failed'
        ? t('workflows.start.rolesPrefillFailed')
        : t('common.loading')
      : definitionIssue !== null
        ? describeWorkflowCommandBlockedReason({
            reason: 'definition_invalid',
            blockingIssue: definitionIssue,
            draft: props.draftIssue?.draft,
          })
        : agentReadinessCause;
  const needed = neededToStart ?? (blocked === null && earlierReason === null && placeTitles.length > 0 ? joinList(placeTitles) : null);
  const reason =
    retained !== null
      ? retainedLine
      : placementRefusal?.message ?? startRefusal ?? (fileMissing && !startsPrivately ? t('repeatResult.reuse.exactNeedsFile') : null)
        ?? (fileFailed ? t('sessionWork.cameBack.couldNotOpen.file') : filesUnread ? t('common.loading') : null) ?? (teamUnavailable
        ? t('teams.errors.notFound')
        : needed !== null
          ? t('workflows.start.addToStart', { name: needed })
          : blocked !== null
            ? t('workflows.issue.invalid_input')
            : (resultReason ?? earlierReason ?? props.startProblem?.message ?? null));
  // Hosted in a composer whose chip names the workflow (New, docked or full page): the chips already say the
  // workflow, its Machine, folder and Agent, so this owner adds only what they don't (owner 08).
  const composerHosted = props.workflowChip !== undefined;
  // 07 §3: an untouched missing value is readiness, not an error. It never interrupts as an alert.
  const readinessOnly =
    placementRefusal === null && (
      retained !== null || startRefusal === undefined && (
      agentReadinessCause !== null ||
      needed !== null || fileMissing || fileFailed || filesUnread ||
      (roleDraft.status === 'loading' && blocked === null))
    );
  // A refused Start is a sentence to read whole: it keeps its own line under the card. A hosted composer's status
  // line holds only what Start still needs, beside its other short facts.
  const reasonInStatusLine = composerHosted && reason !== props.startProblem?.message && reason !== startRefusal
    && selectedResults.unavailable === null;
  const neededMarked = retained === null && placementRefusal === null && startRefusal === undefined && needed !== null;
  const hostStatusBadges = props.statusBadges;
  const statusBadges = React.useMemo(() => {
    if (!reasonInStatusLine || reason === null) return hostStatusBadges;
    const readiness: AgentInputStatusBadge = {
      key: 'workflow-start-readiness', label: reason, testID: `${prefix}-reason`,
      tone: readinessOnly ? 'neutral' : 'warning',
      ...(neededMarked ? { icon: (tint: string) => <Icon name="warning" size={ICON_SIZE.xs} color={tint} /> } : {}),
    };
    return [...(hostStatusBadges ?? []), readiness];
  }, [neededMarked, reasonInStatusLine, hostStatusBadges, prefix, readinessOnly, reason]);
  const visibilityProblem = visibility.error instanceof WorkflowActionError
    ? resolveWorkflowProblemPresentation(visibility.error)
    : null;
  const visibilityHint =
    retained !== null || visibility.status === 'ready'
      ? undefined
      : visibility.status === 'failed'
        ? visibilityProblem?.message ?? formatWorkflowVisibilityTeamFailure(visibility.teamFailure?.error?.code)
        : t('common.loading');
  const canRetryVisibility = visibility.teamFailure
    ? visibility.teamFailure.error?.retryable === true : !visibilityProblem || visibilityProblem.repair === 'retry';
  const changeText = React.useCallback(
    (name: string, text: string) => {
      if (locked) return;
      // Raw buffers survive intermediate numbers and malformed JSON. Only FIN parses them.
      setRawTextValues({ ...rawTextValues, [name]: text });
    },
    [locked, rawTextValues, setRawTextValues],
  );
  const changeValue = React.useCallback(
    (name: string, value: JsonValue | undefined) => {
      if (locked) return;
      const next = { ...rawTextValues };
      delete next[name];
      setRawTextValues(next);
      changeValues({ ...values, [name]: value });
    },
    [changeValues, locked, values, rawTextValues, setRawTextValues],
  );
  const submit = React.useCallback(() => {
    if (disabled) return;
    const inputs = submittedInputs;
    const directory = directoryInput && ownsPlacementDirectory ? inputs?.[directoryInput] : undefined;
    const resolvedTestStep = resultSelection !== undefined && testStep !== undefined ? {
        mockOutputs: filterWorkflowTestStepMockOutputs({
          draft: resultSelection.draft,
          fromOccurrencePath: testStep.fromOccurrencePath,
          pins: [...testStep.mockOutputs, ...selectedResults.results],
        }),
        lastResults: selectedResults.results,
    } : undefined;
    const signIn = shownRequesterDisclosure?.signIn;
    if (shownRequesterDisclosure && (signIn === 'scoped' || signIn === 'full')) {
      props.onRun(inputs, startRoleOverrides, visibleTeamId ?? undefined,
        typeof directory === 'string' ? directory : undefined, testChoice, resolvedTestStep, {
          machineId: shownRequesterDisclosure.machineId,
          requesterDisclosure: {
            custodianAccountId: shownRequesterDisclosure.custodianAccountId,
            effectiveAccessClass: signIn === 'scoped' ? 'restricted' : 'full',
          },
        });
    } else if (resolvedTestStep !== undefined) props.onRun(inputs, startRoleOverrides, visibleTeamId ?? undefined,
      typeof directory === 'string' ? directory : undefined, testChoice, resolvedTestStep);
    else if (testChoice !== undefined) props.onRun(inputs, startRoleOverrides, visibleTeamId ?? undefined,
      typeof directory === 'string' ? directory : undefined, testChoice);
    else if (typeof directory === 'string') props.onRun(inputs, startRoleOverrides, visibleTeamId ?? undefined, directory);
    else if (visibleTeamId !== null)
      props.onRun(inputs, startRoleOverrides, visibleTeamId);
    else if (props.definition) props.onRun(inputs, startRoleOverrides);
    else props.onRun(inputs);
  }, [
    disabled,
    directoryInput,
    ownsPlacementDirectory,
    props.definition,
    props.onRun,
    resultSelection,
    shownRequesterDisclosure,
    selectedResults.results,
    startRoleOverrides,
    submittedInputs,
    testChoice,
    testStep,
    visibleTeamId,
  ]);
  useKeyboardShortcutHandlers({ 'workflow.run': submit });
  // Only this sheet can choose a Machine Pool, so whoever has one gets that choice.
  const offersPools = props.startWhenNothingToChoose === true && props.startPlacement?.onChangePool !== undefined;
  const poolScopes = React.useMemo(() => offersPools && props.serverId ? [{ serverId: props.serverId, machines: scopedPlacementMachines ?? [] }]
    : NO_POOL_SCOPES, [offersPools, props.serverId, scopedPlacementMachines]);
  const pools = useMachinePoolProjections(poolScopes)[0];
  // Where every Run makes its own computer, this sheet is the one place that says what that costs before the press.
  const freshComputer = retained === null ? readWorkflowRunPresetPlacement(startTarget) : null;
  // On a Pool, its steps may get new computers: the same place says what those can cost.
  const costPlacement = freshComputer ?? (retained === null ? readWorkflowRunPoolPlacement(startTarget) : null);
  const settling = visibility.status === 'loading' || startPlace.presetLoading || (!acceptedRepeat && roleStartStatus === 'loading')
    || (pools !== undefined && !pools.ready && pools.featureStatus !== 'error' && pools.status !== 'error');
  const nothingToChoose = !disabled && retained === null && props.startProblem == null
    && personFields.length === 0
    && (visibility.teams.length === 0 || (visibility.teams.length === 1 && selectedTeam !== undefined
      && selectedTeam.sessionCreationPolicy !== 'team_required'))
    && (pools === undefined || (pools.ready && pools.pools.length === 0))
    // The computer and folder are known.
    && (props.startPlacement?.pool != null || (!!props.machineId && !!props.directory?.trim()))
    // What the sheet has to say first: a notice, a further choice, or whose computer this is.
    && !props.notice && !props.extraActionChips?.length && requesterDisclosure === null
    && (freshComputer === null || startPlace.preset !== null && startPlace.preset.workflowRunEndEffect === undefined);
  const openingPressSettled = React.useRef(props.startWhenNothingToChoose !== true || props.choosingTests === true);
  React.useEffect(() => {
    if (openingPressSettled.current || settling) return;
    // Decided once: a sheet that turned out to need the person never starts by itself later.
    openingPressSettled.current = true;
    if (nothingToChoose) submit();
  }, [nothingToChoose, settling, submit]);
  const summary = React.useMemo(() => {
    if (!props.definition)
      return (
        props.preview ??
        props.workflowName ??
        t('workflows.start.preview')
      ).replace(/\s*\n\s*/g, ' → ');
    if (props.definition.purpose === 'suite') return t('workflowSuites.page.testCount', { count: listWorkflowSuiteTestsV1(props.definition).length });
    const first = props.definition.blocks[0];
    const last = props.definition.blocks.at(-1);
    const route = first
      ? [
          workflowBlockCardName(first),
          ...(last && last !== first
            ? [workflowBlockCardName(last)]
            : []),
        ].join(' → ')
      : '';
    // One step's name is the composer's own text: the route line adds only the count.
    if (!last || last === first) return t('workflows.examples.stepCount', { count: countWorkflowStepsV1(props.definition.blocks) });
    return [
      t('workflows.examples.stepCount', {
        count: countWorkflowStepsV1(props.definition.blocks),
      }),
      route,
    ]
      .filter(Boolean)
      .join(' · ');
  }, [props.definition, props.preview, props.workflowName]);
  // A caller without a description passes the step names; the summary already says the route, so the lead
  // keeps only a real description.
  const stepNamesPreview = React.useMemo(
    () => props.definition && workflowStepNamesPreview(props.definition.blocks),
    [props.definition],
  );
  // The identity lead names the workflow; the fixed chip identifies its saved definition.
  const workflowLabel = [
    t('workflows.start.workflow'),
    ...(props.sourceArtifactId && !props.includesUnsavedEdits
      ? [t('workflows.page.saveStatus.saved')]
      : []),
  ].join(' · ');
  // Start keeps its own word while it works: the spinner replaces it in place and the line beside it
  // says "Starting…", so the pressed button never changes width (DESIGN-16 D11).
  const startLabel =
    retained?.unresolved === true
      ? t('workflows.start.retry.action')
      : t('workflows.start.start');
  const chips = React.useMemo<readonly AgentInputExtraActionChip[]>(
    () => [
      ...(props.workflowChip
        ? [props.workflowChip]
        : [
            createExecutionRunStartContentChip({
              key: 'workflow-start-definition',
              icon: WORKFLOW_CONTROL_ICON,
              label: workflowLabel,
              controlId: 'workflow',
              placementId: 'workflow',
              pending: true,
              title: t('workflows.start.workflow'),
              testID: `${prefix}-workflow-chip`,
              renderContent: (
                <View style={styles.fields}>
                  <Text style={styles.body}>
                    {props.preview ??
                      props.workflowName ??
                      t('workflows.start.preview')}
                  </Text>
                </View>
              ),
            }),
          ]),
      ...participantFields.map((field, index) => {
        const definition = field.definition;
        const title = resolveWorkflowInputTitle(definition);
        return createExecutionRunStartContentChip({
          key: `workflow-start-input:${definition.name}`,
          icon: 'users',
          controlId: 'workflowInputs',
          placementId: `workflowInputs:${definition.name}`,
          pending: true,
          // The chip reads as who was picked; before a pick, what is needed (dpRev 4).
          label:
            participantLabels[index] ??
            (field.errorCode === 'missing_required_input'
              ? t('workflows.start.inputNeeded', { name: title })
              : title),
          title,
          testID: `${prefix}-${definition.name}-chip`,
          revision: JSON.stringify([field.value, locked]),
          renderContent: (
            <WorkflowRunInputs
              fields={[field]}
              values={values}
              rawTextValues={rawTextValues}
              onChangeText={changeText}
              onChangeValue={changeValue}
              pending={locked}
              machineId={props.machineId ?? null}
              directory={props.directory ?? undefined}
              serverId={props.serverId ?? null}
              prefix={prefix}
              optionsConsumer={props.optionsConsumer}
              pickAgentParticipant={props.pickAgentParticipant}
            />
          ),
        });
      }),
      ...(remaining.length === 0 && inputsMissingFields.length === 0
        ? []
        : [
            createExecutionRunStartContentChip({
              key: 'workflow-start-inputs',
              icon: 'sliders-horizontal',
              controlId: 'workflowInputs',
              placementId: 'workflowInputs',
              pending: true,
              label:
                inputsMissingFields.length === 1
                  ? t('workflows.start.neededNamed', {
                      name: resolveWorkflowInputTitle(inputsMissingFields[0]!.definition),
                    })
                  : inputsMissingFields.length > 1
                    ? t('workflows.start.needed', { count: inputsMissingFields.length })
                    // The month that was filled in is the one thing to check before Start, so the chip reads it.
                    : remaining.length === 1 && remaining[0]!.value !== undefined && readPreviousMonthDefault(remaining[0]!.definition) !== null
                      ? describePeriod(remaining[0]!.value) : t('workflows.start.inputs'),
              title: t('workflows.start.inputs'),
              testID: `${prefix}-inputs-chip`,
              revision: JSON.stringify([values, rawTextValues, locked]),
              renderContent: (
                <View>
                  {main?.errorCode === 'missing_required_input' ? (
                    <View style={styles.mainReadiness}>
                      <FieldItem label={resolveWorkflowInputTitle(main.definition)}>
                        {/* The footer says it once in the readiness tone; here it is the field's state, as for its siblings. */}
                        <Text style={styles.secondary}>
                          {t('workflows.start.required')}
                        </Text>
                      </FieldItem>
                    </View>
                  ) : null}
                  <WorkflowRunInputs
                    fields={remaining}
                    values={values}
                    rawTextValues={rawTextValues}
                    onChangeText={changeText}
                    onChangeValue={changeValue}
                    pending={locked}
                    machineId={props.machineId ?? null}
                    directory={props.directory ?? undefined}
                    serverId={props.serverId ?? null}
                    prefix={prefix}
                    optionsConsumer={props.optionsConsumer}
                    pickAgentParticipant={props.pickAgentParticipant}
                  />
                </View>
              ),
            }),
          ]),
      ...startPlacementChips,
      ...(choosesTests && reviewedDefinition ? [createWorkflowTestChoiceChip({
        definition: reviewedDefinition, calledNames: calledTestNames, lastRun: lastSuiteRun,
        choice: testChoice, onChange: setChosenTests, locked, testID: `${prefix}-tests-chip`,
      })] : []),
      ...(props.extraActionChips ?? []),
      ...(visibility.teams.length === 0
        ? []
        : [
            createExecutionRunStartContentChip({
              key: 'workflow-start-visibility',
              icon: 'users',
              label: visibilityLabel,
              controlId: 'sessionAccess',
              pending: true,
              placement: getWorkflowStartVisibilityChipPlacement(),
              title: t('session.access.title'),
              testID: `${prefix}-visibility-chip`,
              revision: `${visibleTeamId ?? ''}:${locked}`,
              renderContent: (
                <View style={styles.fields}>
                  {visibility.teams.length === 1 && visibleTeamId !== null ? (
                    <Text style={styles.body}>{visibilityLabel}</Text>
                  ) : (
                    <WorkflowRunVisibilityChoice
                      teams={visibility.teams}
                      selectedId={visibleTeamId}
                      onSelect={visibility.onChange}
                      pending={locked}
                    />
                  )}
                  <Text style={styles.secondary}>
                    {t('workflows.start.visibility.transcripts')}
                  </Text>
                </View>
              ),
            }),
          ]),
      ...(!props.definition ||
      (roleIds.length === 0 &&
        roleOverrides.length === 0 &&
        !props.materializedLeaves?.some((leaf) => leaf.role))
        ? []
        : [
            createExecutionRunStartContentChip({
              key: 'workflow-start-roles',
              icon: 'users',
              title: t('workflows.start.rolesTitle'),
              controlId: 'workflowRoles',
              placementId: 'workflowRoles',
              pending: true,
              label:
                changedRoleCount > 0
                  ? t('workflows.start.rolesChanged', {
                      count: changedRoleCount,
                    })
                  : t('workflows.start.rolesYour'),
              testID: `${prefix}-roles-chip`,
              revision: JSON.stringify([roleOverrides, locked]),
              renderContent: (
                <View style={styles.fields}>
                  {acceptedRepeat ? (
                    <WorkflowAcceptedRunRoles
                      leaves={props.materializedLeaves ?? []}
                    />
                  ) : roleDraft.status !== 'ready' && retained === null ? (
                    <View>
                      <Text
                        accessibilityRole={
                          roleDraft.status === 'failed' ? 'alert' : undefined
                        }
                        style={styles.body}
                      >
                        {roleDraft.status === 'failed'
                          ? t('workflows.start.rolesPrefillFailed')
                          : t('common.loading')}
                      </Text>
                      {roleDraft.status === 'failed' ? (
                        <RoundButton
                          size="small"
                          title={t('common.retry')}
                          onPress={roleDraft.retry}
                        />
                      ) : null}
                    </View>
                  ) : (
                    <WorkflowRunRoles
                      roles={roles}
                      serverId={props.serverId}
                      machineId={reviewedRunMachineId ?? null}
                      directory={props.directory ?? null}
                      overrides={roleOverrides}
                      onChange={roleDraft.onChange}
                      pending={locked}
                      prefix={prefix}
                    />
                  )}
                </View>
              ),
            }),
          ]),
      ...(targetReview.length === 0
        ? []
        : [
            createExecutionRunStartContentChip({
              key: 'workflow-start-targets',
              icon: 'stack',
              controlId: 'workflowTargets',
              placement: getWorkflowStepTargetsChipPlacement(),
              pending: true,
              // The chip names what the steps run in, beside "Workflow" ("A session" said nothing there, DESIGN-15 R11).
              label: [
                ...new Set(
                  targetReview.map((leaf) =>
                    leaf.executionTarget.kind === 'session'
                      ? t('workflows.start.targetsSessions')
                      : t('workflows.start.targetsBackground'),
                  ),
                ),
              ].join(' · '),
              title: t('workflows.start.targetsTitle'),
              testID: `${prefix}-targets-chip`,
              renderContent: (
                <View style={styles.fields}>
                  {targetReview.map((leaf) => {
                    const block =
                      leaf.sourceKey === '$root' && props.definition
                        ? walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(props.definition)).find(
                            (candidate) => candidate.id === leaf.blockId,
                          )
                        : null;
                    return (
                      <FieldItem
                        key={JSON.stringify([leaf.sourceKey, leaf.blockId])}
                        label={
                          block
                            ? workflowBlockCardName(block)
                            : t('workflows.start.workflow')
                        }
                      >
                        <Text style={styles.body}>
                          {leaf.executionTarget.kind === 'session'
                            ? t('workflows.page.sections.aSession')
                            : t('workflows.page.sections.aBackgroundRun')}
                        </Text>
                      </FieldItem>
                    );
                  })}
                </View>
              ),
            }),
          ]),
    ],
    [
      changeText,
      changeValue,
      main,
      missing,
      missingFields,
      inputsMissingFields,
      participantFields,
      participantLabels,
      prefix,
      startPlacementChips,
      choosesTests,
      reviewedDefinition,
      calledTestNames,
      lastSuiteRun,
      testChoice,
      canChooseOwnMachine,
      props.extraActionChips,
      props.machineId,
      props.directory,
      props.pending,
      props.preview,
      props.serverId,
      props.optionsConsumer,
      props.pickAgentParticipant,
      values,
      locked,
      props.workflowChip,
      props.workflowName,
      rawTextValues,
      remaining,
      acceptedRepeat,
      props.definition,
      props.materializedLeaves,
      targetReview,
      roleDraft.onChange,
      roleDraft.retry,
      roleDraft.status,
      roleIds,
      roleOverrides,
      roles,
      visibility.teams,
      visibility.onChange,
      visibilityLabel,
      visibleTeamId,
      workflowLabel,
    ],
  );
  const [machinePickerRequest, setMachinePickerRequest] = React.useState(0);
  const startControl = canChooseOwnMachine ? (
    <View style={styles.start}>
      <RoundButton
        testID={`${prefix}-choose-own-machine`}
        size={phoneSheet ? 'normal' : 'small'}
        title={t('workflows.start.chooseOwnMachine')}
        accessibilityHint={placementRefusal?.message}
        onPress={() => setMachinePickerRequest(request => request + 1)}
      />
    </View>
  ) : (
    <View style={styles.start}>
      <RoundButton
        testID={`${prefix}-run`}
        size={phoneSheet ? 'normal' : 'small'}
        title={startLabel}
        accessibilityLabel={startLabel}
        shortcutCommandId="workflow.run"
        leading={<Icon name={retained?.unresolved === true ? 'arrow-clockwise' : 'play'}
          size={ICON_SIZE.xs} color={disabled ? theme.colors.text.tertiary : theme.colors.button.primary.tint} />}
        disabled={props.pendingApproval != null || (disabled && props.pending !== true)}
        loading={props.pending && props.pendingApproval == null}
        accessibilityHint={reason ?? visibilityHint}
        onPress={submit}
      />
      {runShortcut ? (
        <View testID={`${prefix}-shortcut`} style={styles.shortcut}
          accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Text style={styles.keyHint}>{runShortcut}</Text>
          <Text style={styles.secondary}>{t('workflows.start.shortcutStarts')}</Text>
        </View>
      ) : null}
    </View>
  );
  const declinedReason = reason !== null && reason === props.startProblem?.message && props.startProblem.declinedByAccountId !== undefined;
  const onlyYou = startsPrivately || (repeatAudience !== null && repeatAudience.visibleTeamId === null && repeatAudience.discussion === undefined && repeatAudience.sessionIds.length === 0);
  const reviewQuestion = React.useMemo(() => {
    if (!reviewWindow) return null;
    if (!reuseReview) return { title: t('workflowSuites.runWindow.title', { name: props.workflowName ?? t('workflows.start.workflow') }),
      subtitle: t('workflowSuites.runWindow.thisRunOnly') };
    const { choice, acceptedInputs } = reuseReview;
    const period = props.inputs.map(input => typeof input.defaultFrom === 'object' ? acceptedInputs[input.name] : undefined).find(isJsonObject);
    const month = period && typeof period.startDate === 'string' && typeof period.endDate === 'string'
      ? readWholeRepeatResultMonth({ startDate: period.startDate, endDate: period.endDate }) : null;
    const workflow = props.workflowName ?? t('workflows.start.workflow');
    // Where the steps changed, the heading stays the same for every row, so choosing one doesn't move the rows under the
    // pointer. The row, the line below the heading and the button say what happens.
    if (choice === 'private') return { title: reuseReview.repeatAvailable && reuseReview.changedSteps ? t('repeatResult.again') : t('repeatResult.reuse.freshTitle', { name: workflow }),
      subtitle: t('repeatResult.reuse.freshBody') };
    const name = month ? monthName(`${month}-01`) : workflow;
    return choice === 'changed' ? { title: t('repeatResult.reuse.changedTitle', { name }), subtitle: t('repeatResult.reuse.changedBody') }
      : choice !== 'repeat' ? { title: t('repeatResult.again'), subtitle: t(onlyYou ? 'repeatResult.reuse.stepsOnlyYouBody' : 'repeatResult.reuse.stepsBody') }
      : { title: t('repeatResult.reuse.repeatTitle', { name }), subtitle: t(onlyYou ? 'repeatResult.reuse.onlyYouBody' : 'repeatResult.reuse.exactBody') };
  }, [onlyYou, props.inputs, props.workflowName, reuseReview, reviewWindow]);
  const submitRef = React.useRef(submit);
  submitRef.current = submit;
  const windowStatus = declinedReason ? null : reason !== null && reason === props.startProblem?.message && refusedInput
    ? `${resolveWorkflowInputTitle(refusedInput.definition)} · ${reason}` : reason;
  const windowStatusTone = readinessOnly || props.startProblem?.accessibilitySemantics === 'status' ? undefined : 'danger' as const;
  const windowPrimary = !reuseReview || startsPrivately || retained?.unresolved === true ? startLabel : t('repeatResult.reuse.repeatIt');
  const windowPrimaryDisabled = props.pendingApproval != null || (disabled && props.pending !== true);
  const windowPrimaryLoading = props.pending === true && props.pendingApproval == null;
  const windowHint = reason ?? visibilityHint;
  React.useEffect(() => {
    if (!reviewWindow || !reviewQuestion) return;
    reviewWindow.setChrome({ kind: 'card', header: 'question', title: reviewQuestion.title, subtitle: reviewQuestion.subtitle,
      footer: <View style={styles.windowFoot}>
        {/* One press starts it there, so this stays in view with the button, however long the review is. On a phone it
            takes the line of "Only you get it", which the question's subtitle says too. */}
        {shownRequesterDisclosure ? <RequesterDisclosureFoot model={shownRequesterDisclosure} testID={`${prefix}-runs-on`} /> : null}
        <ModalCardFooterActions phoneCancel note={null} cancel={{ onPress: reviewWindow.onClose, testID: `${prefix}-cancel` }} lead={windowStatus === null && onlyYou && !(phone && shownRequesterDisclosure) ? <OnlyYou text={t('repeatResult.reuse.onlyYouGet')} /> : undefined}
        status={windowStatus} statusTestID={`${prefix}-reason-text`} {...(windowStatusTone ? { statusTone: windowStatusTone } : {})}>
        {canChooseOwnMachine ? <RoundButton testID={`${prefix}-choose-own-machine`} title={t('workflows.start.chooseOwnMachine')} accessibilityHint={windowHint}
          onPress={() => setMachinePickerRequest(request => request + 1)} />
          : <RoundButton testID={`${prefix}-run`} title={windowPrimary} accessibilityLabel={windowPrimary} shortcutCommandId="workflow.run"
            disabled={windowPrimaryDisabled} loading={windowPrimaryLoading} accessibilityHint={windowHint} onPress={() => submitRef.current()} />}
        </ModalCardFooterActions>
      </View> });
  }, [canChooseOwnMachine, onlyYou, phone, prefix, reviewQuestion, reviewWindow, shownRequesterDisclosure, windowHint, windowPrimary, windowPrimaryDisabled, windowPrimaryLoading, windowStatus, windowStatusTone]);
  const reuseChoiceDisabled = props.pending === true || retained !== null || props.pendingApproval != null;
  const workflowSource = props.sourceArtifactId ? 'artifact' : parseWorkflowDefinitionRefV1(props.optionsConsumer?.workflow)?.kind;
  return (
    <View testID={prefix} style={[styles.root, phoneSheet ? styles.rootFill : null]}>
      <View testID={`${prefix}-${main === null ? 'preview' : 'main'}`}>
        <View style={columnStyle}>
          <View style={columnInnerStyle}>
            {/* Hosted, the workflow's chip is its identity and the chip's popover previews it (description,
                steps, inputs); a second header above the composer would repeat it (owner 08). */}
            {(props.definition || reuseReview) && props.workflowName && !composerHosted && props.identityOnPage !== true && reviewWindow === undefined ? <WorkflowStartDetailsLead
              name={props.workflowName} description={main === null || props.preview === stepNamesPreview ? undefined : props.preview} summary={summary} suite={props.definition?.purpose === 'suite'}
              source={workflowSource === 'artifact' ? t('workflows.start.library')
                : workflowSource === 'builtin' ? t('workflows.start.builtin')
                  : workflowSource === 'plugin' ? t('workflows.plugins.fromPlugins') : undefined}
              inputs={personFields.map(field => resolveWorkflowInputTitle(field.definition))}>
              {hasWhereChip ? null : props.leadContent}
            </WorkflowStartDetailsLead> : null}
            {reuseReview ? <View style={styles.reuse}><WorkflowRunReuseChoiceView review={reuseReview} audience={repeatAudience}
              onlyYou={onlyYou} inputs={reuseInputs} files={reuseFiles} onFileRead={onFileRead} onReplaceFiles={onReplaceFiles} onLeave={props.onCancel}
              canChangeInputs={personFields.length + fileInputs.size > 0} serverId={props.serverId ?? undefined} disabled={reuseChoiceDisabled} /></View> : null}
            {/* Hosted, the composer's own chips already say where and with what this starts. */}
            {reviewedDefinition && !composerHosted ? <HappierPageSectionContext.Provider value={REVIEW_ROWS_ON_COLUMN_EDGE}>
              {hasWhereChip ? null : <Item testID={`${prefix}-review-where`} title={t('workflows.page.sections.whereTitle')}
                subtitle={whereSummary} showChevron={false} subtitleLines={0} />}
              {!acceptedRepeat && showsWorkflowAgent
                ? props.agentControl !== undefined && retained === null
                  ? <Item testID={`${prefix}-review-agent`} title={t('workflows.page.sections.agentTitle')}
                      showChevron={false} rightElementOutsidePressable accessoryLayout="adaptive" rightElement={props.agentControl} />
                  : <WorkflowRunAgentSummary definition={reviewedDefinition} serverId={props.serverId}
                    testID={`${prefix}-review-agent`} /> : null}
              {!sayWhereStepsRun ? null : <Item testID={`${prefix}-review-target`} title={t('workflows.page.sections.eachStepRunsIn')}
                subtitle={formatWorkflowRunTargetReviewSummary(targetReview, reviewedExecutionTarget)}
                showChevron={false} subtitleLines={0} />}
            </HappierPageSectionContext.Provider> : null}
            {reviewCompositionInputs ? <HappierPageSectionContext.Provider value={REVIEW_ROWS_ON_COLUMN_EDGE}>
              <WorkflowReviewCompositionControl inputs={reviewCompositionInputs} values={reviewCompositionValues}
              onChangeValues={changeReviewCompositionValues} machineId={reviewedMachineId} directory={props.directory}
              serverId={props.serverId} disabled={locked || acceptedRepeat} testID={`${prefix}-review-composition`}
              title={compositionField ? resolveWorkflowInputTitle(compositionField.definition) : undefined} />
            </HappierPageSectionContext.Provider> : null}
            {main === null ? ((props.definition || reuseReview) && props.workflowName ? null : (
              <Text
                testID={`${prefix}-summary`}
                selectable
                numberOfLines={1}
                style={styles.summary}
              >
                {summary}
              </Text>
            )) : composerHosted ? null : (
              <Text testID={`${prefix}-main-label`} style={styles.mainLabel}>
                {resolveWorkflowInputTitle(main.definition)}
              </Text>
            )}
          </View>
        </View>
        <PluginContextualResourceStoreProvider>
          <AgentInput
            placementContext="workflow"
            // A Run review card is narrower than its window: its chips wrap rather than clip under Start
            // on a phone (FIN QA-DESIGN-R3), as a step card's do.
            hostActionBarLayout="wrap"
            panelPresentation="document"
            trailingAccessory={reviewWindow === undefined ? startControl : undefined}
            {...(props.contentPaddingHorizontal === undefined
              ? {}
              : { contentPaddingHorizontal: props.contentPaddingHorizontal })}
            surfaceGroup={props.surfaceGroup}
            {...(canChooseOwnMachine ? undefined : props.authoringControls)}
            value={
              main === null
                ? (props.retainedText ?? props.preview ??
                  props.workflowName ??
                  t('workflows.start.preview'))
                : (rawTextValues[main.definition.name] ??
                  formatWorkflowInputValue(main.value))
            }
            displayUnboundReferences={main !== null}
            onChangeText={main === null ? undefined : (text) => changeText(main.definition.name, text)}
            placeholder={
              main === null
                ? t('workflows.start.preview')
                : (main.definition.presentation?.placeholder === undefined
                  ? main.definition.description ?? resolveWorkflowInputTitle(main.definition)
                  : resolveWorkflowInputCopy(main.definition.presentation.placeholder))
            }
            inputAccessibilityLabel={
              main === null
                ? t('workflows.start.preview')
                : resolveWorkflowInputTitle(main.definition)
            }
            inputAccessibilityHint={
              main?.blocking ? (reason ?? undefined) : undefined
            }
            disabled={locked}
            onComposerFocusRequestChange={onComposerFocusRequestChange}
            voiceAffordance="none"
            autocompleteKinds={EMPTY_AUTOCOMPLETE_KINDS}
            autocompleteSuggestions={EMPTY_AUTOCOMPLETE_SUGGESTIONS}
            extraActionChips={chips}
            openActionChipRequest={canChooseOwnMachine && machinePickerRequest > 0 ? {
              chipKey: WORKFLOW_START_WHERE_CHIP_KEY,
              key: String(machinePickerRequest),
            } : props.choosingTests === true && choosesTests ? TESTS_CHIP_OPEN : null}
            statusBadges={statusBadges}
            statusTrailingActions={props.statusTrailingActions}
            connectionStatus={props.connectionStatus}
            statusCard={props.statusCard}
            {...(props.maxWidthCap === undefined ? {} : { maxWidthCap: props.maxWidthCap })}
          />
        </PluginContextualResourceStoreProvider>
        {reviewWindow !== undefined ? shownRequesterDisclosure ? <View style={columnStyle}><View style={columnInnerStyle}>
          <RequesterDisclosureExplanation model={{ ...shownRequesterDisclosure, signInPurposes, codeStepsWithTools }} />
        </View></View> : null
          : <WorkflowRequesterDisclosureView model={shownRequesterDisclosure && { ...shownRequesterDisclosure, signInPurposes, codeStepsWithTools }} />}
      </View>
      <View style={[columnStyle, phoneSheet ? styles.footerAtFoot : null]}>
        <View
          testID={`${prefix}-footer`}
          style={[columnInnerStyle, styles.footer, phoneSheet ? styles.footerStacked : null, reviewWindow ? styles.footerInWindow : null]}
        >
          <View testID={`${prefix}-status`} style={[styles.status, phoneSheet ? styles.statusStacked : null, reviewWindow ? styles.statusInWindow : null]}>
            {/* What Start still needs sits directly under the composer card, before the facts about the Run
                (FIN-DESIGN-ACCEPT-10 P6). */}
            {reason === null || reasonInStatusLine || (reviewWindow !== undefined && !declinedReason) ? null : (
              <View
                testID={`${prefix}-reason`}
                style={styles.readiness}
                {...(readinessOnly
                  ? {}
                  : props.startProblem?.accessibilitySemantics === 'status'
                    ? { accessibilityLiveRegion: 'polite' as const }
                    : { accessibilityRole: 'alert' as const })}
              >
                {neededMarked ? (
                  <Icon
                    name="warning"
                    size={ICON_SIZE.xs}
                    color={theme.colors.state.warning.foreground}
                  />
                ) : null}
                <Text
                  testID={`${prefix}-reason-text`}
                  style={
                    retained !== null || (readinessOnly && neededMarked)
                      ? styles.readinessText
                      : readinessOnly
                        ? styles.secondary
                        : props.startProblem?.accessibilitySemantics === 'status'
                          ? styles.secondary
                          : styles.required
                  }
                >
                  {reason === props.startProblem?.message && props.startProblem.declinedByAccountId ? (
                    <WorkflowApprovalDeclineReason
                      serverId={props.serverId ?? null}
                      decidingAccountId={props.startProblem.declinedByAccountId}
                      fallback={reason}
                    />
                  ) : reason === props.startProblem?.message && refusedInput
                    ? [resolveWorkflowInputTitle(refusedInput.definition), ' · ', reason]
                    : reason}
                </Text>
              </View>
            )}
            {invitationApproval ? (
              <ActionApprovalPendingNotice presentation="line" testID={`${prefix}-start-problem-approval`}
                message={t('approvals.waitingForYou')}
                onOpenApproval={() => router.pushRetainingCurrent(buildApprovalHref(invitationApproval.artifactId, invitationApproval.serverId))} />
            ) : null}
            {retained === null && selectedResults.unavailable !== null ? (
              <RoundButton size="small" title={t('common.retry')} onPress={selectedResults.unavailable.retry} />
            ) : null}
            {props.startProblem?.machineLink ? (
              <WorkflowRefusalMachineLink link={props.startProblem.machineLink} onLeave={props.onCancel}
                testID={`${prefix}-start-problem-machine`} />
            ) : null}
            {/* A host's own composer already says it for its draft; after a refused press the refusal says it. */}
            {runsOnMachineId && !composerHosted && !props.pending && !props.startProblem ? <WorkflowStartComputerOffline use="run" testID={`${prefix}-computer-offline`}
              serverId={startPlacement?.accountLifetime?.scope.serverId ?? props.serverId ?? ''} machineId={runsOnMachineId} /> : null}
            {costPlacement && !props.pending ? <WorkflowRunComputerLine testID={`${prefix}-computer-cost`} placement={costPlacement} /> : null}
            {copySource ? <WorkflowStartComputerOffline use="copy" testID={`${prefix}-copy-source-offline`}
              serverId={copySource.serverId} machineId={copySource.machineId} /> : null}
            {notice ? (
              <Text style={styles.secondary}>{notice}</Text>
            ) : null}
            {props.reconciling ? (
              <Text
                testID={`${prefix}-reconciling`}
                accessibilityLiveRegion="polite"
                style={styles.secondary}
              >
                {t('workflows.start.stillStarting')}
              </Text>
            ) : null}
            {props.pendingApproval ? (
              <WorkflowPendingRunApprovalNotice approval={props.pendingApproval} testID={`${prefix}-approval`} />
            ) : props.pending && !props.reconciling ? (
              <WorkflowStartingLine
                testID={`${prefix}-starting`}
                style={styles.secondary}
                serverId={props.serverId ?? null}
                computer={props.pendingComputer ?? null}
                machineId={readWorkflowRunMachineId(retained?.project) ?? null}
                stop={props.pendingStop}
              />
            ) : props.pendingStop ? <WorkflowPendingRunStopButton {...props.pendingStop} kind="request" /> : null}
            {props.includesUnsavedEdits ? (
              <Text testID={`${prefix}-unsaved`} style={styles.secondary}>
                {t('workflows.start.unsaved')}
              </Text>
            ) : null}
            {/* "Runs on your machines" is only true on the person's own Machine; a shared Machine says
                whose it is in the disclosure above instead. */}
            {visibility.shared && !canChooseOwnMachine && requesterDisclosure === null ? (
              <Text testID={`${prefix}-own-machines`} style={styles.secondary}>
                {t('workflows.start.visibility.machines')}
              </Text>
            ) : null}
            {selectedTeam?.sessionCreationPolicy === 'team_required' ? (
              <Text
                testID={`${prefix}-team-required`}
                accessibilityLiveRegion="polite"
                style={styles.secondary}
              >
                {t('workflows.start.visibility.requiredSessionsEditable')}
              </Text>
            ) : null}
            {retained !== null ? null : visibility.status !== 'ready' ? (
              <View style={styles.readiness}>
                <Text
                  role={
                    visibility.status === 'failed' ? visibilityProblem?.accessibilitySemantics ?? 'alert' : undefined
                  }
                  style={styles.visibilityStatus}
                >
                  {visibilityHint}
                </Text>
                {visibility.status === 'failed' && canRetryVisibility ? (
                  <RoundButton
                    testID={`${prefix}-visibility-retry`}
                    size="small"
                    title={t('common.retry')}
                    onPress={visibility.retry}
                  />
                ) : null}
              </View>
            ) : null}
            {props.startProblem?.technicalDetails ? (
              <TechnicalDetailsDisclosure title={t('workflows.run.technicalDetails')}
                testID={`${prefix}-start-problem-details`}
                lines={props.startProblem.technicalDetails} />
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
}

function WorkflowRunVisibilityChoice(
  props: Readonly<{
    teams: readonly Readonly<{ id: string; name: string | null }>[];
    selectedId: string | null;
    onSelect: (id: string) => void;
    pending: boolean;
  }>,
) {
  const [open, setOpen] = React.useState(false);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      selectedId={props.selectedId}
      items={props.teams.map((team) => ({
        id: team.id,
        title: team.name ?? team.id,
        disabled: props.pending,
      }))}
      itemTrigger={{
        title: t('workflows.start.visibility.chooseTeam'),
        itemProps: { disabled: props.pending },
      }}
      onSelect={(id) => {
        props.onSelect(id);
        setOpen(false);
      }}
    />
  );
}

/** A choice, several choices, or a value a custom picker returned (already validated by its host). */
function readWorkflowSelection(value: unknown): JsonValue | undefined {
  if (!Array.isArray(value)) return readActionInputOptionValue(value);
  return value.flatMap((item) => {
    const option = readActionInputOptionValue(item);
    return option === undefined ? [] : [option];
  });
}

/** One request per mount: closing the list leaves the start as it is. */
const TESTS_CHIP_OPEN = { chipKey: WORKFLOW_START_TESTS_CHIP_KEY, key: 'choosing-tests' } as const;

function isParticipantInput(definition: WorkflowInputDefinition): boolean {
  return (
    definition.inputType !== undefined &&
    'hostType' in definition.inputType &&
    definition.inputType.hostType === 'agentParticipant'
  );
}

/** A chosen participant reads as its session or model; other choice fields keep their option labels. */
function WithParticipantLabel(
  props: Readonly<{
    participant: boolean;
    value: unknown;
    serverId: string | null;
    children: (valueLabel: string | undefined) => React.ReactElement;
  }>,
): React.ReactElement {
  return props.participant && props.value !== undefined ? (
    <ParticipantLabel value={props.value} serverId={props.serverId}>
      {props.children}
    </ParticipantLabel>
  ) : (
    props.children(undefined)
  );
}

function ParticipantLabel(
  props: Readonly<{
    value: unknown;
    serverId: string | null;
    children: (valueLabel: string | undefined) => React.ReactElement;
  }>,
): React.ReactElement {
  return props.children(
    useExecutableParticipantLabel(props.value, props.serverId),
  );
}

/** The one choice a Session the start fills in rests on, before the Sessions a person may name instead. */
const ORIGIN_SESSION_VALUE = null;

function WithReviewerOptions(
  props: Readonly<{
    value: unknown;
    options: readonly ActionInputOption[];
    serverId: string | null;
    children: (options: readonly ActionInputOption[]) => React.ReactElement;
  }>,
): React.ReactElement {
  return props.children(
    useReviewerInputOptions(props.value, props.options, props.serverId),
  );
}

const NO_SERVERS: readonly string[] = [];

/** Only mounted while Inputs is open; option reads stay local to this leaf. */
export function WorkflowRunInputs(
  props: Readonly<{
    fields: readonly WorkflowRunInputFieldState[];
    values: WorkflowRunComposerProps['values'];
    rawTextValues: Readonly<Record<string, string>>;
    /** The schedule's next date, so a month taken from it can be named. */
    nextRunAt?: number | null;
    onChangeText: (name: string, text: string) => void;
    onChangeValue: (name: string, value: JsonValue | undefined) => void;
    pending: boolean;
    machineId: string | null;
    directory?: string;
    serverId: string | null;
    prefix: string;
    /** The fields stand on their surface's own text edge. */
    flush?: boolean;
    optionsConsumer?: WorkflowRunComposerProps['optionsConsumer'];
    pickAgentParticipant?: WorkflowRunComposerProps['pickAgentParticipant'];
    /** Catalog-facing copy; input names and option values remain the authored contract. */
  }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const accountLifetime = useWorkflowAccountLifetime();
  // A host that names no Account resolves the Home's own, as the input picker does for Browse.
  const homeBindings = useServerCredentialAccountScopeBindings(accountLifetime === undefined && props.serverId ? [props.serverId] : NO_SERVERS);
  const participantLifetime = accountLifetime ?? homeBindings.values().next().value;
  const selectTheme = usePluginUiTheme(theme);
  const participantPicker = useInlineExecutableParticipantPicker();
  // Every Run form (composer, trigger, Run again) shows only what a person is asked for.
  const fields = React.useMemo(
    () =>
      props.fields.filter(
        (field) => isWorkflowPersonInput(field.definition),
      ),
    [props.fields],
  );
  // Who does the work is chosen in place, without a Browse first: one picker at a time, for what the run
  // still needs or for the one input this form was opened on.
  const unanswered = props.pending || !participantLifetime || props.pickAgentParticipant ? undefined
    : fields.find((field) => isParticipantInput(field.definition) && (field.definition.required || fields.length === 1)
      && field.value === undefined && !field.filledByOriginSession)?.definition;
  const pick = props.pickAgentParticipant ?? participantPicker.pick;
  const pickAgentParticipant: NonNullable<WorkflowRunComposerProps['pickAgentParticipant']> = (request) => pick({ ...request, directory: props.directory,
    needsNewAgent: fields.some((field) => field.needsNewAgent && field.definition.name === request.field) });
  const requests = fields.map(({ definition }) => ({
    field: workflowInputToFieldHint(definition, resolveWorkflowInputCopy),
    draftInput: props.values,
    ...(props.optionsConsumer ? { consumer: props.optionsConsumer } : {}),
  }));
  const {
    resolveOptions,
    state: optionsState,
    retry,
  } = useInputFieldOptions({
    requests,
    machineId: props.machineId,
    sessionId: null,
    serverId: props.serverId,
    accountLifetime,
    enabled: fields.some(
      (field) =>
        field.definition.optionsSourceId !== undefined ||
        field.definition.inputType !== undefined,
    ),
  });
  // A folder added from its empty field: chosen once the field's own list offers it, unless something else was meanwhile.
  const [addedFolder, setAddedFolder] = React.useState<Readonly<{ input: string; workspaceId: string }> | null>(null);
  const addedIndex = addedFolder ? fields.findIndex((field) => field.definition.name === addedFolder.input) : -1;
  const addedHint = requests[addedIndex]?.field;
  const addedOption = addedFolder && addedHint ? resolveOptions(addedHint).find((option) =>
    isJsonObject(option.value) && option.value.id === addedFolder.workspaceId) : undefined;
  React.useEffect(() => {
    if (!addedFolder || !addedOption) return;
    setAddedFolder(null);
    if (fields[addedIndex]?.value !== undefined) return;
    const value = readWorkflowSelection(addedOption.value);
    if (value !== undefined) props.onChangeValue(addedFolder.input, addedHint?.widget === 'multiselect' ? [value] : value);
  }, [addedFolder, addedOption]);
  const addFolder = (input: string) => {
    if (!participantLifetime) return;
    fireAndForget(addProjectFromFolder({ lifetime: participantLifetime, machineId: props.machineId, title: t('projects.open.aFolder'),
      onAdded: (workspace) => {
        setAddedFolder({ input, workspaceId: workspace.workspaceId });
        // The Home's own push may come later than this answer.
        fireAndForget(sync.refreshProjectAccountRows(undefined, { fresh: true }).finally(() => retry()), { tag: 'WorkflowRunInputs.addedFolder' });
      } }), { tag: 'WorkflowRunInputs.addProject' });
  };
  return (
    <InputTypePickerHostProvider
      enabled={fields.some((field) => field.definition.inputType !== undefined)}
      {...resolveOptions.pickerContext}
      pickAgentParticipant={pickAgentParticipant}
    >
      <CoreCollectionScope>
        <View style={[styles.fields, props.flush ? styles.flushFields : undefined]}>
          {participantPicker.body}
          {/* The input port owns this pending request. Retain its field while Browse is visible. */}
          <View style={[styles.inputFields, participantPicker.body ? styles.hiddenFields : undefined]}
            accessibilityElementsHidden={participantPicker.body !== null}
            importantForAccessibility={participantPicker.body ? 'no-hide-descendants' : 'auto'}>
          {fields.map((field, index) => {
            const definition = field.definition;
            const hint = requests[index]!.field;
            const title = hint.title;
            const id = `${props.prefix}-${definition.name}`;
            const repair =
              field.errorCode === 'missing_required_input'
                ? t('workflows.start.required')
                : describeWorkflowInputRepair({
                    valueType: definition.valueType,
                    errorCode: field.errorCode,
                    needsNewAgent: field.needsNewAgent,
                  });
            // A choice or yes/no control already shows its default selected, so only a field that cannot show it says it.
            const controlShowsDefault = isWorkflowChoiceInput(definition) || definition.valueType === 'boolean';
            const state =
              props.values[definition.name] === undefined &&
              props.rawTextValues[definition.name] === undefined &&
              !field.filledByOriginSession
                ? definition.default === undefined
                  // What a choice left open means is said while it is open.
                  ? isWorkflowChoiceInput(definition) && !definition.required && hint.description
                    ? `${t('workflows.start.optional')} · ${hint.description}`
                    : t('workflows.start.optional')
                  : controlShowsDefault
                    ? hint.description
                    : t('workflows.start.defaultValue', { value: formatWorkflowInputValue(definition.default) })
                : hint.description;
            const choiceSupportingText = repair && hint.description
              ? `${repair} · ${hint.description}`
              : repair ?? state;
            if (participantLifetime && definition === unanswered) {
              return (
                <FieldItem key={definition.name} label={title} supportingText={choiceSupportingText}>
                  <ExecutableParticipantPickerBody
                    inPlace
                    accountLifetime={participantLifetime}
                    multiple={hint.widget === 'multiselect'}
                    machineId={props.machineId}
                    directory={props.directory}
                    needsNewAgent={field.needsNewAgent}
                    onResolve={(choice) => {
                      if (choice !== null) props.onChangeValue(definition.name, readWorkflowSelection(choice));
                    }}
                  />
                </FieldItem>
              );
            }
            if (readPreviousMonthDefault(definition) !== null)
              return <WorkflowMonthField key={definition.name} testID={id} hint={hint} field={field} nextRunAt={props.nextRunAt ?? null}
                problem={repair} disabled={props.pending} theme={selectTheme} onChange={value => props.onChangeValue(definition.name, value)} />;
            if (isWorkflowBrowserSizeInput(definition))
              return (
                <FieldItem key={definition.name} label={resolveWorkflowInputTitle(definition)} supportingText={repair ?? hint.description}>
                  {/* The test's own size again is no choice of its own, so a later change of the test still counts. */}
                  <WorkflowBrowserSizeField testID={id} value={field.value} disabled={props.pending}
                    onChange={size => props.onChangeValue(definition.name, sameStrictJsonValue(size, definition.default) ? undefined : size)} />
                </FieldItem>
              );
            if (isWorkflowChoiceInput(definition)) {
              const listed = resolveOptions(hint);
              const available = field.filledByOriginSession
                ? [{ value: ORIGIN_SESSION_VALUE, label: t('workflows.page.inspector.originSession') }, ...listed]
                : listed;
              const fieldValue = field.value === undefined && field.filledByOriginSession
                ? ORIGIN_SESSION_VALUE : field.value;
              const optionState = optionsState(hint);
              if (hint.inputType && 'hostType' in hint.inputType && hint.inputType.hostType === 'session'
                && optionState.status === 'ready' && !optionState.nextCursor && available.length === 0 && fieldValue === undefined) {
                return <FieldItem key={definition.name} label={title} supportingText={tLoose('workflows.examples.noSessions')}>{null}</FieldItem>;
              }
              const selected = readWorkflowSelection(fieldValue);
              const emptyAction = props.pending ? undefined : readOptionSourceEmptyState(hint.optionsSourceId
                ?? (hint.inputType && 'hostType' in hint.inputType ? inputTypeOptionsSourceId(hint.inputType) : undefined)).action;
              const choice = (options: readonly ActionInputOption[]) => (
                <FieldItem
                  key={definition.name}
                  label={title}
                  supportingText={choiceSupportingText}
                >
                  <WithParticipantLabel
                    participant={isParticipantInput(definition)}
                    value={field.value}
                    serverId={props.serverId}
                  >
                    {(participantLabel) => (
                      <WithInputPickerValueLabel inputType={participantLabel === undefined ? hint.inputType : undefined} value={fieldValue}
                        optionCount={options.length} optionsStatus={optionState.status} scope={participantLifetime?.scope}>
                        {(pickedLabel) => (
                      <HappierInputField<ActionInputOptionValue>
                        frame="none"
                        field={hint}
                        value={fieldValue}
                        valueLabel={participantLabel ?? pickedLabel}
                        selection={selected}
                        options={options}
                        optionsStatus={optionState.status}
                        optionsNotice={<ActionInputOptionsNotice state={optionState} retry={() => retry()} />}
                        optionsEmptyAction={emptyAction && <RoundButton testID={`${id}-empty`} size="small" display="secondary"
                          title={emptyAction.label}
                          // Leaving for Projects would lose this unsaved form.
                          onPress={() => emptyAction.adds === 'project' && participantLifetime ? addFolder(definition.name)
                            : router.push(emptyAction.href as Parameters<typeof router.push>[0])} />}
                        isEqual={isSameActionInputOptionValue}
                        keyForOption={(option) =>
                          actionInputOptionValueKey(option.value)
                        }
                        theme={selectTheme}
                        disabled={props.pending}
                        testID={id}
                        onChange={(value) =>
                          props.onChangeValue(
                            definition.name,
                            value === ORIGIN_SESSION_VALUE && field.filledByOriginSession
                              ? undefined
                              : readWorkflowSelection(value),
                          )
                        }
                      />
                        )}
                      </WithInputPickerValueLabel>
                    )}
                  </WithParticipantLabel>
                </FieldItem>
              );
              return isReviewerChoiceInput(definition) ? (
                <WithReviewerOptions key={definition.name} value={field.value} options={available} serverId={props.serverId}>
                  {choice}
                </WithReviewerOptions>
              ) : (
                choice(available)
              );
            }
            // A yes/no input is one more field in this stack: its label, the choice beneath it and its
            // state under that, on the same edge as its sibling fields (a page row's inset would step it in).
            if (definition.valueType === 'boolean')
              return (
                <FieldItem
                  key={definition.name}
                  label={title}
                  supportingText={repair ?? state}
                >
                  <View style={styles.choice}>
                    <WorkflowYesNoChoice
                      accessibilityLabel={title}
                      value={typeof field.value === 'boolean' ? field.value : undefined}
                      {...(definition.required ? {} : { unsetLabel: t('workflows.page.blocks.notSet') })}
                      onChange={(value) => props.onChangeValue(definition.name, value)}
                      disabled={props.pending}
                      testIDPrefix={id}
                    />
                  </View>
                </FieldItem>
              );
            const value =
              props.rawTextValues[definition.name] ??
              (definition.valueType === 'json' && field.value !== undefined
                ? JSON.stringify(field.value)
                : formatWorkflowInputValue(field.value));
            // A missing required value is readiness, said as supporting text; only a value the person
            // typed that cannot be used is an error on the field (07 §3: untouched fields never show errors).
            const missingRequired =
              field.errorCode === 'missing_required_input';
            return (
              <FieldItem
                key={definition.name}
                label={title}
                supportingText={missingRequired ? (repair ?? state) : state}
              >
                <FieldTextInput
                  testID={id}
                  value={value}
                  accessibilityLabel={title}
                  placeholder={hint.placeholder}
                  error={missingRequired ? null : repair}
                  multiline={definition.valueType !== 'number'}
                  monospace={definition.valueType === 'json'}
                  inputMode={
                    definition.valueType === 'number' ? 'decimal' : undefined
                  }
                  editable={!props.pending}
                  onChangeText={(text) =>
                    props.onChangeText(definition.name, text)
                  }
                />
              </FieldItem>
            );
          })}
          </View>
        </View>
      </CoreCollectionScope>
    </InputTypePickerHostProvider>
  );
}
