import type { ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';
import { TriageIssueCompletionScope } from './issueCompletion.js';
import type { TriageIssueCommentOfferV1 } from '@happier-dev/triage-sources/ui';
import * as React from 'react';
import { presentTriageStartEntryV1, readTriageStartTaskSourceLabelV1 } from '../../sessions/startPresentation.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import type { TriageJobEditing } from './job/JobEditing.js';
import { isPluginError, readPluginErrorRequestIdV1, type PluginError } from '@happier-dev/plugin-sdk';
import { PendingApprovalLine } from '../../sessions/pullRequestGlance/PendingApprovalLine.js';
import { useShownReviewFactsV1 } from '../../reviews/decisionPending.js';
import { PullRequestFailureDetails } from '../../sessions/pullRequestGlance/PullRequestReadFailure.js';

import { presentRetiredTriageSourceConnection, presentTriageSourceConnectionFailure } from '../configuration/sourceConnectionFailure.js';
import { deriveTriageDetailMountInstanceKey } from './mountKey.js';
import {
  Action,
  AutomationsSection,
  Banner,
  Button,
  DetailsPaneFooter,
  HAPPIER_PAGE_METRICS,
  BrandMark,
  EmptyState,
  ErrorState,
  HappierBreadcrumb,
  Heading,
  Icon,
  IconButton,
  Menu,
  Popover,
  Row,
  ScrollArea,
  Stack,
  Status,
  SurfaceState,
  Tabs,
  TargetedSurface,
  Text,
  useSessionStates,
  usePluginHostApi,
  usePluginSurfaceVisible,
  usePluginUiEphemeralSharedScope,
  usePluginTranslation,
  useSurfaceContext,
  useDetailPageLead,
  WorkflowRunsForSubject,
  type ComposerRefV1,
  type CollectionDetailHeader,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import type {
  SavedJobTrackerDestination,
  TriageConfiguredSourceInstanceV1,
  TriageEntryRefV1,
  TriageDetailSurfaceInputV1,
  TriageLinkedSessionProjectionV1,
  TriageSourceWorkflowSubjectV1,
  TriageSourceEntrySnapshotV1,
  TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
import { createTriageConfigureSourceOfferV1, isInternalTaskReferenceV1, isTriageSourceConnectedAccountInstanceV1, readTriageResourceIntent } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, TriageResolveResourceActionResultV1Schema } from '../../actions/resolveResourceProtocol.js';
import { readInternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { InternalTaskPageDetail } from '../../internalTasks/detail.js';
import { readTriageTaskClaimReleaseV1 } from '../../internalTasks/claimRelease.js';
import { TriageTaskChoicesNotice } from '../TaskChoicesNotice.js';
import { isOutsideTaskSubjectV1 } from '../../internalTasks/identity.js';
import { INTERNAL_TASK_STATES_V1, internalTaskRef, type IssueFixBlock, type IssueTaskWork } from '../../internalTasks/source.js';
import { projectTriageEntrySessionLinkDisplay } from '../../sessions/entrySessionLinks.js';
import { selectTriageSendRecipientV1 } from '../../sessions/entryStartChoices.js';
import { readTriageOwnedTaskProjectV1 } from '../../sessions/existingSessionEligibility.js';
import { useTriageLinkEntryOnly } from './useLinkEntryOnly.js';
import { useDetailTaskLinks } from './useDetailTaskLinks.js';
import { useLinkedSessionOpen } from './useLinkedSessionOpen.js';
import { useTaskPageMerge } from './useReturnedTaskMerge.js';
import { buildTriageFailedCheckEvidence } from '../../sessions/failedCheckFix.js';
import { TriageFailedCheckReadiness } from '../header/failedCheckFixLead.js';
import { useTriageCommentFixOwner } from '../header/useCommentFix.js';
import { TriageFailedCheckFixProvider, useTriageFailedCheckFixOwner } from '../header/useFailedCheckFix.js';
import { TriageLinkedTasks } from './linkedTasks.js';
import { readTodoClaimedSessionIdV1, selectTodoStatusSessionsV1, TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 } from '@happier-dev/plugin-sdk/protocol';
import { TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 } from '../../sourceResourceFailure.js';
import { readTriageComparisonSource, readTriageStoryIssueState } from './readComparison.js';
import type { OpenAutomationEventRequest, PluginUiHostApi, PluginUiTargetedContributionOperationV1 } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1, TriageReadSourceSessionLinksResultV1Schema, normalizeTriageSourceSessionLinksCoverageV1 } from '../../actions/sessionLinksProtocol.js';
import {
  applyTriageActionLaunchModeV1, planTriageOfferedActionsV1, readTriageActionButtonLaunchModeV1,
  readTriageActionLaunchModeV1, readTriageActionTitleKeyV1, type TriageActionDeliveryV1, type TriageActionV1,
} from '../../settings/actions.js';
import { createReviewCommentLinkedIssueIdV1 } from '@happier-dev/plugin-sdk/reviews';
import {
  TriageEvidenceDisclosureProvider,
  TriageActivityAgentProvider,
  TriageActivityTimeline,
  TriagePostMutationCompletionProvider,
  TriageDetailPanelNavigationProvider,
  TriageCommentFixProvider,
  TriageStoryLoadingLines,
  useTriageAssigneeDirectory,
  useTriageAssigneeNames,
  useTriageSelfAssigneeLabel,
  type TriageDetailPanelNavigationV1,
  type TriageSourcePanelActionsV1,
  type TriageDetailPrimaryWriteV1,
  type TriageDetailStatusOfferV1,
} from '@happier-dev/triage-sources/ui';

import {
  triageEntryRowKey,
  type TriageListLaneV1,
  type TriageListRowV1,
} from '../../projection/listWindow.js';
import { buildTriageEntryAttachmentPresentation } from '../../composer/mutationPlan.js';
import { readTriageActionFieldHeadV1 } from './actionFieldHead.js';
import { buildTriageEntryDetailLaunchInput, type TriageFixIssueRefV1 } from '../../composer/entryDetailLaunchInput.js';
import { openTriageEntryDetails } from '../../composer/openEntryDetails.js';
import { useTriageTierBEvidenceInsertion } from '../../composer/tierBEvidenceInsertion.js';
import type { TriageMountedActionsV1 } from '../actions/useTriageActions.js';
import {
  readTriagePinActionLabelV1,
  readTriageRowMarkV1,
  type TriageRowPinHandlersV1,
} from '../list/rows.js';
import type { TriageListDisplayRowV1 } from '../marks/pinnedRows.js';
import {
  TriageEntryActionButton,
  TriageEntryActionControls,
  TriageEntryActionHeadSlot,
  readTriageActionIntentV1,
  resolveTriageReviewPreparationV1,
  type TriageEntryActionHeadPlaceV1,
  type TriageEntryActionRequestV1,
  type TriageEntryActionControlsPropsV1,
  type TriageReviewPreparationV1,
} from '../header/entryActionControls.js';
import { describeTriageEntrySessionPhaseV1, isTriageReviewOfMovedPullRequestV1, readTriageEntrySessionNoticeSessionV1, readTriageEntrySessionTaskChoicesV1, type TriageEntrySessionNoticeV1 } from '../header/sessionStartOutcome.js';
import {
  isTriageReviewChooserBusyV1,
  planTriageEntryTaskTakeV1,
  useTriageEntrySessionStart,
  type TriageEntrySessionStartRequestV1,
} from '../header/useEntrySessionStart.js';
import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1 } from '../header/newSessionSeedCommand.js';
import { TriagePullRequestReviewChooser, type TriagePullRequestReviewChooserPropsV1 } from '../header/PullRequestReviewChooser.js';
import type { TriageActionTargetV1 } from '../state/actionTarget.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { isTriageTrackerAccessRefusedV1 } from '../../sourceResourceFailure.js';
import { presentInternalTaskReadFailure } from '../../internalTasks/readFailure.js';
import { projectTriageDetailHeaderV1, readTriageDetailReadingLineV1, readTriageDetailLeadV1, readTriageDetailContextSegmentsV1, type TriageDetailHeaderV1 } from './header.js';
import { TriageCameBack, TriageIssueAnswer, TriageIssueStillOpen } from './delivery.js';
import { projectTriageDeliveryFacts, projectTaskReturnValue, selectTriageTaskReturnForPullRequest, type TriageWhereItStands } from './deliveryFacts.js';
import { TriageDetailHeaderFacts } from './headerFacts.js';
import {
  readTriageSourceDetailContributionV1,
  readTriageSourceDescriptorV1,
  readTriageSourcePrepareReviewWorkspaceOperationV1,
  readTriageSourceGetOperationV1,
  sourceDeclaresAssignment,
} from './sourceSurface.js';
import { isMachineUnreachable, readTriageMachineUnreachableNoticeV1 } from '../shell/windowState.js';
import { useTriageEntryDetail } from './useTriageEntryDetail.js';
import { TriageLinkedSessions, TriageLinkedSessionsAttention } from './linkedSessions.js';
import { TriageDetailWholeBody, TriageSessionPanel } from './sessionPanel.js';
import { TRIAGE_FOOT_ROOM_STYLE_V1, TriageDetailPageLeadProvider, TriageDetailPanelMount, TriageDetailTabbedBody, type TriageDetailActionsNavigationV1, type TriageDetailSourceMountV1, type TriageDetailTabSelectionV1 } from './body.js';
import { TriageAgentStep, TriagePermissionCard, type TriageAgentEntryV1 } from './storyRail.js';
import { describeTriageAgentStatusV1, describeTriageStoppedTask, readTriageTaskWorkerStopWord } from './agentState.js';
import { readTriageActivityNextV1, readTriageActivitySessionEventsV1, TriageActivityNext } from './activityAgent.js';
import { readTriageSessionTitle } from './sessionTitle.js';
import { TriageFixPullRequests } from './fixPullRequests.js';
import { useTriageDetailFixPullRequest } from './useTriageDetailFixPullRequest.js';
import { isTriageFixPullRequestsEmpty } from './useTriageFixPullRequests.js';
import { planTriageDetailTabsV1 } from './tabs.js';
import { projectPullRequestStatusFactsV1 } from '../../sessions/pullRequestGlance/glanceModel.js';
import { TRIAGE_DETAIL_ACTIONS_PANEL_V1, describeTriageSourceFailureV1, formatTriageTimestampV1 } from '@happier-dev/triage-protocol/v1';
import { projectTriageTaskWriteFields, projectTriageTaskWriteRow, readTriageTaskWriteEdition, useTriageTaskWriteState } from './taskWrite.js';
import { TriageEditTaskScope, type TriageEditTaskPlacementV1 } from './taskFields.js';
import type { TriageDetailRefresh } from './useTriagePostMutationRow.js';
import { readTaskSteps } from './taskSteps.js';
import { TriageTaskStory, TriageTaskTopScope, type TriageTaskTopV1 } from './taskStory.js';
import { createTriageTaskPersonTake } from './taskPersonTake.js';
import type { TriageJobMenuItem } from './job/useJobStory.js';
import { TriageTaskLeadNotice, TriageTaskPauseBanner, TriageTaskPauseShareHint } from './taskPause.js';
import { useTriageTaskPause } from './useTaskPause.js';
import { useTriageTaskLeadNotice } from './useTaskLeadNotice.js';
import { TASK_ALLOW_ACTION, TASK_DELETE_ACTION, TASK_PAUSE_ACTION, taskLifecycleLabel, taskPauseSubtitle } from './useTaskLifecycle.js';
import { openTriageLinkedEntry, openTriageTasksList } from '../navigation/openLinkedEntry.js';
import { stageTriageOwnTaskDelete, type TriageOwnTaskDeleteArrival } from '../taskDraftHandoff.js';
import { readInternalTaskStartBlockV1 } from '../../internalTasks/taskStart.js';
import { useTriagePluralCount } from '../pluralCount.js';
import { readTriageTaskWaitLabelV1 } from './job/jobWords.js';
import { jobInventoryTaskKey } from './job/jobModel.js';
import { TaskWriteNotice } from './TaskWriteNotice.js';
import { internalTaskLocalRefV1 } from '../../internalTasks/identity.js';
import { readTaskGiveClaimV1, readTaskGiveRefusalV1, TaskBaseNotice, TaskGiveNotice } from './taskGive.js';
import { buildTriageTaskHandoverFactsV1, readTriageReturnedTaskReviewOnPress } from '../../internalTasks/handover.js';
import { mergeAbortSignals } from '@happier-dev/plugin-sdk/async';
import { readTriageActionPromptV1 } from '../../sessions/actionResolution.js';
import { writeTriageTaskHandoverTextV1 } from '../../internalTasks/handoverText.js';
import { TriageTaskOrigin } from './taskOrigin.js';
import { TriageJobIssueScope } from './job/jobIssues.js';
import { TriageTaskOrigins, TriageTaskOriginText, type TriageTaskOriginFactV1, type TriageTaskOriginsV1 } from './taskDiscussionLink.js';
import { readTriageTaskShareRefV1 } from './taskProperties.js';
import { TriageJobPath } from './job/JobPath.js';
import { TriageJobStartScope, useTriageJobLead } from './job/JobStart.js';
import { useTriageJob } from './job/useTriageJob.js';
import { selectTriagePhaseTopReturn } from './job/jobModel.js';
import { readTriageStartedTaskGroup, selectAgentState } from '../list/useListSessionActivity.js';
import { TriageJobNoticeSeat } from './job/JobNotice.js';
import { readTriageJobYes } from './job/jobYes.js';
import type { TriageTaskInventory } from './job/useTriageTaskInventory.js';
import { useHostTaskOwnWork, useHostTaskShareSheet } from '@happier-dev/plugin-ui/hostApi';
import { TriageSourceMark } from '../list/sourceMark.js';
import type { TriageListWindowErrorV1 } from '../../projection/listWindowStore.js';

/**
 * The mounted detail region: the aggregate's common header, and beneath it the
 * source's own detail body.
 *
 * This is the piece that turned a list into a product. Every part of it already
 * existed — the selection reducer, the strict input builder, the six packaged
 * source detail renderers — and nothing mounted them, so a reader could see
 * rows and open none of them.
 *
 * The split is exactly `core/SURFACE.md` §2.2's. The header owns title, source
 * and kind, scope, state, the observing connection, attention and the bounded
 * Session relationship; the source body owns provider-native facts and its own
 * tabs. Neither renders the other's, and this file mounts the source through the
 * shared `TargetedSurface` — it holds no renderer, artifact, catalog or mount
 * lifecycle of its own, because the physical host owns all four.
 *
 * `core/SURFACE.md` §2.3 governs what a refusal is allowed to say: a renderer
 * the host could not mount is named as an unavailable renderer beside the facts
 * the aggregate already holds. It is never reported as a source read failure, a
 * loading state or an empty detail.
 */

type PublicationLaunch = Pick<NonNullable<TriageDetailPanelNavigationV1['publication']>,
  'open' | 'initialReviewId' | 'initialCommentIds' | 'initialRoundOrdinal' | 'initialVerdict'>;

export type TriageDetailRegionProps = Readonly<{
  onlyFix?: boolean;
  returnedTask?: TriageEntryRefV1;
  takeReturnedReview?: () => boolean;
  takeCreatedTaskStart?: TriageEntryActionControlsPropsV1['takeCreatedTaskStart'];
  /** Head slot supplied only by an ordinary launch detail. */
  headActionPlace?: TriageEntryActionHeadPlaceV1;
  /** Opening and subsequent exact reads belong to the shell's one read owner. */
  exactRead?: import('./postMutationReobservation.js').TriageExactEntryReadV1 | null;
  taskInventory?: TriageTaskInventory;
  trackerDestination?: SavedJobTrackerDestination | undefined;
  exactReadFailure?: Readonly<{ stale: boolean; homeOffline: boolean; failure?: PluginError; sourceFailure?: TriageSourceFailureV1 }>;
  /** What the Task's list row already says of its worker, until this page has read the Task itself. */
  listedAgent?: Readonly<{ displayName: string; brand?: Readonly<{ pluginId: string }> }> | undefined;
  manageSources?: () => void;
  sourceBinding?: Readonly<{ sourceInstanceId: string; configurationRowId: string }>;
  /** The mounted Account's configured instance for this exact selection. */
  admittedInstance?: TriageConfiguredSourceInstanceV1;
  availabilityFailure?: TriageSourceFailureV1;
  sourcePanelActions?: TriageSourcePanelActionsV1;
  tabSelection: TriageDetailTabSelectionV1;
  sessionSelection: Readonly<{
    value: string | null;
    onChange(sessionId: string): void;
    onAvailableSessionsChange(sessions: readonly TriageLinkedSessionProjectionV1[], loadMore: (() => void) | null): void;
    onLoadMore(): void;
  }>;
  headerHosted?: boolean;
  /** Tells a host that draws this detail's header where its Task came from; `null` when it has no such place. */
  onOriginChange?: (origin: TriageTaskOriginsV1 | null) => void;
  /**
   * The detail is the page (a phone): the Collection hands the detail's one primary a pinned footer through the
   * shared `DetailsPaneFooter`, so the entry's actions end the column instead of scrolling with the header.
   */
  pushed?: boolean;
  row: TriageListRowV1;
  /** The selection remains, but its row is no longer in the current window. */
  lastKnown?: boolean;
  /** Reobserves the shell-owned selected snapshot used by both identity and body. */
  completePostMutation: TriageDetailRefresh;
  onTaskGraphChanged?: TriageDetailRefresh;
  ownDelete?: TriageOwnTaskDeleteArrival | undefined;
  /** Bumped once per press of the page's refresh; the open entry's Activity re-reads its source on each bump. */
  refreshGeneration?: number;
  onFixPullRequestsRetryChange?: (retry: (() => void) | null) => void;
  onRetryFixPullRequests?: () => void;
  lanes: readonly TriageListLaneV1[];
  /**
   * The device projection's rows: where the linked fix PR's observation is
   * found, and the pull requests a reader can link (r0.42).
   */
  rows: readonly TriageListRowV1[];
  /** The device projection is still reading `rows` (its first read or a refresh): more may arrive. */
  rowsLoading?: boolean;
  /** The configured connection's display label, when the aggregate knows one. */
  connectionLabel: string | null;
  /**
   * The one aggregate action target, resolved by the shell.
   *
   * It arrives as a prop rather than being derived from `row` because the ONE
   * target reader reads the reducer's `selection` (`ui/state/actionTarget.ts`),
   * and only the shell holds it: a row carries no `sectionId`, and rebuilding a
   * target from the row here would be a second target reader that could act on a
   * different entry than the surface's published context claims.
   */
  target: TriageActionTargetV1;
  /**
   * The CONFIGURED action catalog, read once by the shell.
   *
   * It arrives as a prop for the same reason `target` does: one mount, one
   * read. A hook here would give the detail region its own copy of durable
   * Account configuration, so the editor and the pressed controls could show
   * different sets of the same actions between two settled writes.
   */
  actions: TriageMountedActionsV1;
  /**
   * The Composer this detail was opened FROM, or `null` for an app-origin open.
   *
   * It is the exact address the shell retained from its own closed launch input
   * and never a lookup: `core/COMPOSER.md` §2.1 makes the originating draft a
   * fact of the open, not of whichever Composer happens to be mounted. It stops
   * here — the mounted source is handed a disclosure callback, never this value
   * — because a source that held the address would become a second Composer
   * writer with its own read, token and revision rules.
   */
  originComposer: ComposerRefV1 | null;
  fixIssue?: TriageFixIssueRefV1;
  /** The already-projected row and the sole mounted mark handlers. */
  pin: TriageDetailPinActionV1;
  /** Opens the list page's one actions editor on an action; a detail outside that page offers no "Edit action…". */
  onEditAction?: (actionId: string) => void;
  /** Findings selected by a host Review route when it opens this PR detail. */
  publicationLaunch?: PublicationLaunch;
  /** Clears the selection; the stacked composition returns to the list. */
  onClose?: (() => void) | undefined;
}>;

/**
 * The entry's context as one quiet line: where it lives, where it stands and which connection is reading it —
 * the row's own context, said once under the title rather than again as a label/value form. What the entry IS
 * is its glyph's job (shared with its row), so the kind is not said again in words.
 */
export { readTriageDetailContextLineV1 } from './header.js';

/** The header and the entry actions scroll as one block above the source body, never over it. */
/** The Collection's hosted title, drawn where the story leads with it (a pushed detail); nothing elsewhere. */
function TriageDetailPageTitle(): React.ReactElement {
  return <>{useDetailPageLead()}</>;
}

const DETAIL_HEADER_SCROLL_STYLE_V1 = Object.freeze({ flexGrow: 0, flexShrink: 1, maxHeight: '45%' as const });
/** The pinned footer a pushed detail ends its column with: the entry's action controls. */
export const TRIAGE_DETAIL_FOOTER_TEST_ID_V1 = 'triage-detail-footer';
/** The open task (the task editor, or the source's own changes), shown in place of the entry's story. */
export const TRIAGE_DETAIL_TASK_EDITOR_TEST_ID_V1 = 'triage-detail-task-editor';
/** A task's story, which scrolls between the facts above it and the pinned actions below. */
export const TRIAGE_DETAIL_TASK_SCROLL_TEST_ID_V1 = 'triage-detail-task-scroll';
/** The story while a task holds its place: still mounted, so its tab, scroll and source state come back on Cancel. */
const DETAIL_PARKED_STYLE_V1 = Object.freeze({ display: 'none' as const });
/** The entry's reason leading the inline identity's facts line, when it adds information. */
export const TRIAGE_DETAIL_REASON_TEST_ID_V1 = 'triage-detail-reason';
const DETAIL_FILL_STYLE_V1 = Object.freeze({ flex: 1, minWidth: 0, minHeight: 0 });
/** Notes stands clear of the properties above it, as a job's count does. */
const DETAIL_TASK_AIR_STYLE_V1 = Object.freeze({ paddingTop: 12 });
/** The story's clip stands in the page's gutter, so a fill or a focus ring that hangs over the page's edge is drawn whole. */
const DETAIL_TASK_SCROLL_STYLE_V1 = Object.freeze({ ...DETAIL_FILL_STYLE_V1, marginLeft: -10 });
const DETAIL_TASK_SCROLL_CONTENT_STYLE_V1 = Object.freeze({ paddingLeft: 10 });
const DETAIL_TASK_SCROLL_FOOTED_CONTENT_STYLE_V1 = Object.freeze({ ...DETAIL_TASK_SCROLL_CONTENT_STYLE_V1, ...TRIAGE_FOOT_ROOM_STYLE_V1 });
/** The editor's clip stands in both gutters: an open row's frame and its fields reach past the page's edges. */
const DETAIL_TASK_EDITOR_STYLE_V1 = Object.freeze({ ...DETAIL_FILL_STYLE_V1, marginHorizontal: -16 });
const DETAIL_TASK_EDITOR_CONTENT_STYLE_V1 = Object.freeze({ paddingHorizontal: 16 });
const DETAIL_TASK_EDITOR_FOOTED_CONTENT_STYLE_V1 = Object.freeze({ ...DETAIL_TASK_EDITOR_CONTENT_STYLE_V1, ...TRIAGE_FOOT_ROOM_STYLE_V1 });
/** A body that scrolls itself (the Session's chat) keeps its room outside, above the foot's line. */
const DETAIL_ABOVE_FOOT_STYLE_V1 = Object.freeze({ ...DETAIL_FILL_STYLE_V1, ...TRIAGE_FOOT_ROOM_STYLE_V1 });
const DETAIL_TITLE_STYLE_V1 = Object.freeze({ flex: 1, minWidth: 0 });

const EMPTY_SESSIONS: readonly TriageLinkedSessionProjectionV1[] = Object.freeze([]);
const NO_ENTRY_ACTIONS: readonly TriageActionV1[] = Object.freeze([]);

export type TriageDetailHeaderViewProps = Readonly<{
  /** Where a Task came from, for its line. */
  origin?: TriageTaskOriginsV1 | null;
  /** The Collection's host band already renders identity, actions and Close. */
  headerHosted?: boolean;
  header: TriageDetailHeaderV1;
  headActionPlace?: TriageEntryActionHeadPlaceV1;
  /** Where the entry stands, below its facts. */
  stands?: TriageWhereItStands;
  /** Retires linked-Session press state when the selected entry/connection changes. */
  instanceKey?: string;
  /** Clears the selection; the stacked composition returns to the list. */
  onClose?: (() => void) | undefined;
  /**
   * These facts are the last ones the aggregate held for this entry, not
   * current ones.
   *
   * It is set exactly when the window no longer lists the selected entry
   * (`ui/shell/lastKnownRow.ts`). Every fact below is then still the entry's
   * own — which is the whole point, because the alternative was a cause with no
   * subject — but none of it has been re-read, so it is stated as past rather
   * than presented as present. Nothing is invented to fill the gap: the source's
   * own detail is not read at all from a retained row, and the facts an
   * admitted contribution would have named are simply absent.
   */
  lastKnown?: boolean;
  /** The detail is the page on a phone: the facts cells go two to a row. */
  narrow?: boolean;
  /** Visible direct Pin/Unpin for the selected entry. */
  pin?: TriageDetailPinActionV1;
  linkedSessionsAttention?: boolean;
  linkedSessionsPageState?: 'idle' | 'loading' | 'failed';
  linkedSessionStates?: ReadonlyMap<string, import('@happier-dev/plugin-ui').SessionStateReadV1>;
  onLoadMoreLinkedSessions?: () => void;
  onSelectLinkedSession?: (sessionId: TriageLinkedSessionProjectionV1['sessionId']) => void;
  /**
   * Whether the header lists the linked Sessions. A tabbed detail shows them
   * as the Overview story's agent step instead, so they appear once.
   */
  showLinkedSessions?: boolean;
}>;

export type TriageDetailPinActionV1 = Readonly<{
  row: TriageListDisplayRowV1;
  handlers: TriageRowPinHandlersV1;
}>;

function renderEntrySessionNotice(
  notice: TriageEntrySessionNoticeV1 | null,
  text: ReturnType<typeof usePluginTranslation>,
  failure = notice?.failure,
  openHostingSignIn?: (signIn: NonNullable<TriageEntrySessionNoticeV1['hostingSignIn']>) => void,
) {
  if (notice === null) return null;
  const label = text(notice.labelKey, notice.label, notice.labelParams);
  const code = notice.failureCode ?? (notice.retrySameStart ? failure?.codes[0] : undefined);
  if (code !== undefined && (notice.taskTakeRefused || notice.retrySameStart || notice.failureDetails !== undefined || notice.failure !== undefined)) {
    return <ActionFailureDetails code={code} details={notice.failureDetails} requestId={failure?.requestId}
      showReason={!notice.retrySameStart && !notice.taskTakeRefused} inline={{ fallback: label, diagnostics: failure?.codes }} />;
  }
  if (notice.failureCode !== undefined) return <ActionFailureDetails code={notice.failureCode} message={label} />;
  // A failure's codes sit behind the line's own quiet Details, so the sentence leads and nothing below outweighs it (N13).
  const details = failure === undefined || failure.codes.length === 0 ? undefined : [...new Set(failure.codes),
    ...(failure.requestId === undefined ? [] : [`${text('plugins.triage.sourceFailure.requestId', 'Request ID')}: ${failure.requestId}`])].join('\n');
  if (notice.tone === 'attention') {
    const signIn = notice.hostingSignIn;
    return <SurfaceState kind="warning" size="line" title={label} details={details}
      {...(signIn === undefined || openHostingSignIn === undefined ? {} : { action: {
        label: text('plugins.triage.surface.session.repositoryHostingSignIn', 'Choose account'),
        onPress: () => openHostingSignIn(signIn),
      } })} />;
  }
  return details === undefined ? <Status tone={notice.tone} label={label} />
    : <ErrorState layout="line" title={label} details={details} />;
}

/**
 * The transient action/review controller for exactly one entry and observing
 * connection.
 *
 * Its caller keys this component with the same canonical entry+instance key as
 * the source body. The common header around it stays mounted as §2.2 requires,
 * while every in-flight/busy/review state from A is retired before B's controls
 * render. Keeping the hooks inside this boundary is load-bearing: a keyed JSX
 * wrapper around hooks owned by the parent would remount no state at all.
 */
type TriagePrAutomationLinks = Readonly<{
  scope: Readonly<{
    repository: NonNullable<TriageEntrySessionStartRequestV1['repository']>;
    number: number;
    lifecycleEvent: OpenAutomationEventRequest['eventRef'];
  }>;
  sessionIds: readonly string[];
  needsAttention: boolean;
}>;

function TriagePrSessionAutomations({ links, serverId, label, close }: Readonly<{
  links: TriagePrAutomationLinks;
  serverId: string;
  label: string;
  close(): void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { sessions } = useSessionStates(links.sessionIds, { includeActivity: false });
  return (
    <Popover open triggerHidden trigger={label} triggerAccessibilityLabel={label} contentAccessibilityLabel={label}
      sheet={{ title: label }} onOpenChange={open => { if (!open) close(); }}>
      <Stack gap="small">
        {links.sessionIds.map(sessionId =>
          <AutomationsSection key={sessionId} subject={{ kind: 'session', serverId, sessionId }}
            subjectName={readTriageSessionTitle(sessions.get(sessionId), text)}
            pullRequestScope={links.scope} testID={`triage-pr-automations:${sessionId}`} />)}
        {links.needsAttention ? <TriageLinkedSessionsAttention /> : null}
      </Stack>
    </Popover>
  );
}

type TriageDetailFixBlock =
  | Exclude<IssueFixBlock, { reason: 'task_choices' }>
  | Readonly<{ reason: 'task_choices'; tasks: readonly Pick<IssueTaskWork, 'address' | 'title' | 'facts'>[] }>;

function TriageEntryScopedActionRegion(props: Readonly<{
  onlyFix?: boolean;
  owningTask?: ReviewStartInput['owningTask'];
  takeReturnedReview?: () => boolean;
  takeCreatedTaskStart?: TriageEntryActionControlsPropsV1['takeCreatedTaskStart'];
  target: TriageActionTargetV1;
  actions: TriageMountedActionsV1;
  canStartWork: boolean;
  workflowSubject: TriageSourceWorkflowSubjectV1 | null;
  snapshot?: TriageSourceEntrySnapshotV1;
  display: TriageEntrySessionStartRequestV1['display'];
  startWorkspaceRefId?: string;
  ownedTaskProject?: TriageEntrySessionStartRequestV1['ownedTaskProject'];
  presentation: TriageEntrySessionStartRequestV1['presentation'];
  lastKnownLocator?: NonNullable<TriageEntrySessionStartRequestV1['lastKnownLocator']>;
  repository?: NonNullable<TriageEntrySessionStartRequestV1['repository']>;
  reviewWorkspace?: NonNullable<TriageEntrySessionStartRequestV1['reviewWorkspace']>;
  sourceContributions?: TriageEntrySessionStartRequestV1['sourceContributions'];
  reviewPreparation: TriageReviewPreparationV1;
  review?: TriageEntryActionControlsPropsV1['review'];
  reviewTask?: TriageDetailPanelNavigationV1['reviewTask'];
  agentAtWork: boolean;
  fixBlock: Readonly<Record<TriageActionDeliveryV1, TriageDetailFixBlock | null>>;
  archivedTake?: import('../../actions/taskTakeProtocol.js').TriageArchivedOutsideTaskTakeV1;
  fixIssue?: TriageFixIssueRefV1;
  onOpenTask: ReturnType<typeof useDetailTaskLinks>['openTask'];
  /** A job leads with its own start or next phase; `null` leaves the row to its other controls. */
  jobLead?: Parameters<typeof useTriageJobLead>[0];
  worked?: TriageEntryActionControlsPropsV1['worked'];
  startWithheld?: boolean;
  /** The one step that stands where the start stood (a finished Task's Open again). */
  leadAction?: React.ReactElement;
  /** The ordinary draft for this Task, opened with this sentence; nothing starts until it is sent. */
  investigate?: true;
  hideStart?: boolean;
  startDisabledReason?: string | undefined;
  comparisonRead?: Readonly<{
    operation: PluginUiTargetedContributionOperationV1;
    instance: TriageDetailSurfaceInputV1['instance'];
  }>;
  linkedSessionIds: readonly string[];
  linkedSessions: readonly TriageLinkedSessionProjectionV1[];
  linkedSessionTitle(sessionId: string): string | undefined;
  pullRequestAutomation?: TriageSourceEntrySnapshotV1['pullRequestAutomation'];
  taskSessionId?: string;
  /** Whether the reader opened this entry; it decides which action leads. */
  viewerIsAuthor: boolean;
  /** Whether the reader is Responsible for this entry. */
  viewerIsResponsible: boolean;
  /** The Task's own text, for somebody who takes it into a Session of their own. */
  taskNotes?: string;
  taskHowTested?: string;
  /**
   * The source's own write controls (merge, close, reviewers…). They stay one visible press away beside Ask and open
   * as an inline section under the action row: a form never rides inside a menu.
   */
  sourceActions?: React.ReactNode;
  sourceChangesOpen: boolean;
  actionsNavigation: TriageDetailActionsNavigationV1;
  /** Source-owned offer for the header composer; the source retains write/confirmation custody. */
  sourcePrimaryWrite?: TriageDetailPrimaryWriteV1;
  /** The exact PR and source connection across workspace approval navigation. */
  reviewKey?: string;
  taskKey?: string;
  taskWorkVersion?: number;
  /** What the source calls itself ("GitHub"), naming that control. */
  sourceLabel?: string | null;
  /** The entry's own state control leading the action row (a task's Status button). */
  /** The pinned phone band: one row, the rest in ⋯ (`TriageEntryActionControls.compact`). */
  compact?: boolean;
  headActionPlace?: TriageEntryActionHeadPlaceV1;
  headReopen?: NonNullable<TriageEntryActionControlsPropsV1['overflowItems']>[number];
  leading?: (verbs: React.ReactNode) => React.ReactNode;
  /** A task with no code repository: the seeded Fix reads Start (lab t1). */
  withoutRepository?: boolean;
  /** A Happier Task's worker, live or just returned: the attempt a new one replaces, and what its request says. */
  handover?: Readonly<{ attempt: NonNullable<TriageEntrySessionStartRequestV1['replaceAttempt']>;
    released: boolean;
    original: Parameters<typeof buildTriageTaskHandoverFactsV1>[0];
    earlier: Parameters<typeof buildTriageTaskHandoverFactsV1>[1];
    links: Parameters<typeof buildTriageTaskHandoverFactsV1>[2];
  }>;
  /** Opens the task's title-and-notes editor from the row's ⋯ (where no Notes chapter offers it). */
  editTask?: TriageEditTaskPlacementV1['edit'];
  pauseTaskId?: typeof TASK_ALLOW_ACTION | typeof TASK_PAUSE_ACTION;
  pauseTask?: { label: string; subtitle?: string; disabled: boolean; onPress(): void };
  markTaskDone?: NonNullable<TriageEditTaskPlacementV1['markDone']>;
  jobMenu?: readonly TriageJobMenuItem[];
  deleteTask?: { icon?: 'error'; label: string; subtitle?: string; disabled: boolean; onPress(): void };
  /** Publishes the row's agent Start/Send for the story's agent chapter (one start controller, two places). */
  onAgentEntry?: (entry: TriageAgentEntryV1 | null) => void;
  onReviewEntry?: (entry: Readonly<{ start(): void }> | null) => void;
  /** A press here linked a Session the page has not read yet. */
  onSessionLinked: () => void;
  onTaskUndone: TriageDetailRefresh;
  /** Starts choosing a Happier Task to link; absent where the entry takes none. */
  onLinkTask?: () => void;
  onStartByItself?: () => void;
  /** Opens the page's actions editor on one action (the start chevron's "Edit action…"). */
  onEditAction?: (actionId: string) => void;
  /** Place the controls without moving the selected entry's pending action owner. */
  children(controls: React.ReactElement): React.ReactElement;
}>): React.ReactElement {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const controller = useTriageEntrySessionStart({ reviewKey: props.reviewKey, taskKey: props.taskKey });
  React.useLayoutEffect(() => {
    if (props.taskWorkVersion !== undefined) controller.reconcileTaskStart(props.taskWorkVersion);
  }, [controller, props.taskWorkVersion]);
  const moved = controller.phase.kind === 'settled' && isTriageReviewOfMovedPullRequestV1(controller.phase.result)
    ? controller.phase.result : null;
  const readAgain = React.useRef(props.onTaskUndone);
  React.useLayoutEffect(() => { readAgain.current = props.onTaskUndone; }, [props.onTaskUndone]);
  // The next press reviews the commits that are there now.
  React.useEffect(() => { if (moved !== null) void readAgain.current().catch(() => undefined); }, [moved]);
  const startSession = React.useRef(controller.start);
  const { compose, send } = props.fixBlock;
  const fixBlock = React.useRef({ compose, send });
  React.useLayoutEffect(() => {
    startSession.current = controller.start;
    fixBlock.current = { compose, send };
  }, [controller.start, compose, send]);
  // A Happier task can be shared through the host's own ShareSheet; an older host without it offers nothing.
  const shareSheet = useHostTaskShareSheet();
  const ownWork = useHostTaskOwnWork();
  const viewerScope = useSurfaceContext().accountScope;
  const shareRef = props.target.kind === 'entry' ? readTriageTaskShareRefV1(props.target.entryRef, viewerScope) : null;
  // Only a colleague's Task has somebody to keep one's own agents from.
  const ownWorkRef = props.viewerIsResponsible && shareRef !== null && shareRef.ownerAccountId !== shareRef.scope.accountId ? shareRef : null;
  const busy = controller.phase.kind === 'resolving' || controller.phase.kind === 'choosing'
    || controller.phase.kind === 'starting';
  const openOrchestrationDraft = () => {
    if (props.target.kind !== 'entry') return;
    const target = props.target;
    const action: TriageActionV1 = {
      actionId: 'orchestrate-issue', label: text('plugins.triage.surface.orchestrate.title', 'Orchestrate this'), enabled: true,
      appliesTo: ['issue'], profileId: null, workspaceMode: 'repository',
      target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
    };
    void controller.start({
      action,
      entryRef: target.entryRef, display: props.display,
      sourceInstance: { source: target.entryRef.source, sourceInstanceId: target.sourceInstanceId },
      presentation: props.presentation,
      ...(props.lastKnownLocator === undefined ? {} : { lastKnownLocator: props.lastKnownLocator }),
      ...(props.repository === undefined ? {} : { repository: props.repository }),
    });
  };
  const [comparisonFailure, setComparisonFailure] = React.useState<TriageNewSessionFailureV1 | null>();
  const [readingComparison, setReadingComparison] = React.useState(false);
  const reading = React.useRef(false);
  const mounted = React.useRef(true);
  const lifetime = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    mounted.current = true;
    return () => {
      controller.abort();
      mounted.current = false;
    };
  }, []);
  const readComparison = React.useCallback(async () => {
    const read = props.comparisonRead;
    if (read === undefined || props.target.kind !== 'entry') return undefined;
    return readTriageComparisonSource({ host, read, entryRef: props.target.entryRef,
      ...(props.lastKnownLocator === undefined ? {} : { lastKnownLocator: props.lastKnownLocator }) });
  }, [host, props.comparisonRead, props.lastKnownLocator, props.target]);
  const [automateRead, setAutomateRead] = React.useState<'reading' | 'unavailable' | TriageNewSessionFailureV1>();
  const [automateSessionLinks, setAutomateSessionLinks] = React.useState<TriagePrAutomationLinks>();
  const automateLabel = text('plugins.triage.surface.automate', 'Automate');
  const automate = async () => {
    if (automateRead === 'reading' || props.target.kind !== 'entry' || !props.comparisonRead
        || !props.repository || !props.pullRequestAutomation) return;
    const { entryRef, sourceInstanceId } = props.target;
    const instance = props.comparisonRead.instance;
    const { number, eventLocalId, repositoryInput } = props.pullRequestAutomation;
    const lifecycleEvent = { pluginId: entryRef.source.pluginId, localId: eventLocalId };
    setAutomateRead('reading');
    try {
      // Automate needs the full relation ordered by link time. The detail's
      // small, cursor-ordered preview cannot decide between these two hosts.
      const links = normalizeTriageSourceSessionLinksCoverageV1(TriageReadSourceSessionLinksResultV1Schema.parse(
        await host.executeAction(TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1, { v: 1, entryRef, sourceInstanceId }),
      ));
      if (!mounted.current) return;
      const needsAttention = links.kind !== 'complete' || links.nextCursor !== undefined;
      if (links.links.length > 0 || needsAttention) {
        setAutomateSessionLinks({ scope: { repository: props.repository, number, lifecycleEvent }, needsAttention,
          sessionIds: [...links.links].sort((a, b) => b.linkedAtMs - a.linkedAtMs).map(link => link.sessionId) });
      } else if (isTriageSourceConnectedAccountInstanceV1(instance)) {
        const connectedAccount = instance.binding.account;
        await host.openAutomationEvent({
          eventRef: lifecycleEvent, connectedAccount,
          setupInput: { ...repositoryInput, credentialRef: connectedAccount },
          initialFilter: { v: 1, all: [{ field: '/pullRequest/number', op: 'eq', value: number }] },
        });
      } else {
        setAutomateRead('unavailable');
        return;
      }
      if (mounted.current) setAutomateRead(undefined);
    } catch (error) {
      if (mounted.current) setAutomateRead(projectTriageNewSessionFailureV1(error) ?? 'unavailable');
    }
  };
  const offerAutomate = props.workflowSubject === 'pullRequest' && viewerScope !== undefined && viewerScope !== null
    && props.comparisonRead !== undefined && props.repository !== undefined && props.pullRequestAutomation !== undefined
    && (props.linkedSessions.length > 0 || isTriageSourceConnectedAccountInstanceV1(props.comparisonRead.instance));
  const resolveStartRequest = React.useCallback(async (request: TriageEntryActionRequestV1, options?: Readonly<{ replaces?: boolean; signal?: AbortSignal }>) => {
    const mountSignal = lifetime.current?.signal;
    if (mountSignal === undefined || mountSignal.aborted || options?.signal?.aborted) return null;
    // The pressed action travels WHOLE: its mode, its profile, its prompt, its
    // delivery and its arm are all read by the one controller below. This is
    // the last place a press could have re-decided any of them, and it does
    // not — it only adds the facts this screen holds and the record cannot.
    const workflowSubject = props.workflowSubject;
    if (workflowSubject === null) return { kind: 'unavailable' as const };
    const prefetchedComparison = request.action.target.kind === 'reviewStart'
      ? readComparison().catch(() => undefined)
      : undefined;
    const [executable, comparisonCandidate] = await Promise.all([
      props.actions.resolveForExecution(
        request.action.actionId,
        [workflowSubject],
      ),
      prefetchedComparison,
    ]);
    if (!mounted.current) return null;
    // Said beside the control that was pressed, never swallowed.
    if (executable.status === 'missing') return { kind: 'missing' as const };
    if (executable.status === 'unavailable') {
      return { kind: 'catalogUnavailable' as const, failure: executable.failure };
    }
    // The person's launch for this press (the split's Start now / Add instructions…) over the record's own delivery.
    const isHandover = request.handover === true || (options?.replaces === true && props.handover !== undefined);
    const handoverProfile = isHandover ? executable.taskDefaults?.handoverProfile : undefined;
    const configuredAction = handoverProfile === undefined ? executable.action : { ...executable.action, profileId: handoverProfile };
    const namedAgent = request.action.profileId === configuredAction.profileId ? request.fixButton?.agentTarget : undefined;
    const launchMode = isHandover ? 'review' : request.fixButton === undefined || request.launchMode !== undefined ? request.launchMode
      : namedAgent === undefined ? 'review'
      : readTriageActionButtonLaunchModeV1(executable.action, executable.shippedFix === true);
    const action = launchMode === undefined ? configuredAction : applyTriageActionLaunchModeV1(configuredAction, launchMode);
    if (action === null) return { kind: 'missing' as const };
    // The link index's order carries no Session recency. Follow the reader's
    // selected Session, or the most recently active linked Session.
    const teamModelFromSessionId = action.profileId === null && readTriageActionIntentV1(action) === 'fix'
      ? props.taskSessionId ?? props.linkedSessions.reduce<TriageLinkedSessionProjectionV1 | undefined>(
          (latest, session) => !latest || (session.updatedAtMs ?? -1) > (latest.updatedAtMs ?? -1) ? session : latest,
          undefined,
        )?.sessionId
      : undefined;
    let comparisonSource;
    if (action.target.kind === 'reviewStart') {
      if (prefetchedComparison !== undefined) {
        comparisonSource = comparisonCandidate;
      } else {
        try { comparisonSource = await readComparison(); } catch { /* Findings-only review remains available. */ }
      }
      if (!mounted.current) return null;
    }
    if (mountSignal.aborted || options?.signal?.aborted) return null;
    const createdStart = request.createdStart;
    const takesIssue = !isInternalTaskReferenceV1(request.entryRef)
      && planTriageEntryTaskTakeV1(action, { entryRef: request.entryRef, workflowSubject, presentation: props.presentation }) != null;
    const taskVersion = createdStart === undefined ? props.snapshot?.version : createdStart.expectedVersion;
    const handover = props.handover;
    // A plain Start never replaces a live worker.
    const replaceAttempt = handover !== undefined && (request.handover === true || options?.replaces === true || handover.released)
      ? handover.attempt : undefined;
    const plannedTake = planTriageEntryTaskTakeV1(action, {
      entryRef: request.entryRef, workflowSubject, presentation: props.presentation,
      ...(taskVersion === undefined ? {} : { taskVersion }),
      ...(replaceAttempt === undefined ? {} : { replaceAttempt }),
    });
    let openingText = request.openingText;
    if (handover !== undefined && plannedTake != null && 'expectedVersion' in plannedTake
      && (request.handover === true || options?.replaces === true)) {
      const cancellation = mergeAbortSignals([mountSignal, options?.signal]);
      try {
        const earlierSessionId = handover.earlier?.by.sessionId;
        const promptId = executable.taskDefaults?.handoverPrompt;
        const [review, earlierSession, prompt] = await Promise.all([
          readTriageReturnedTaskReviewOnPress(host, handover.earlier, cancellation.signal),
          earlierSessionId === undefined ? undefined
            : host.readSession(earlierSessionId, { signal: cancellation.signal, includeActivity: false }).catch(() => null),
          promptId === undefined ? null : readTriageActionPromptV1(host, promptId, undefined, { signal: cancellation.signal }),
        ]);
        if (mountSignal.aborted || options?.signal?.aborted) return null;
        const sessionTitle = earlierSession && earlierSession.sessionId === earlierSessionId ? earlierSession.title?.trim() : undefined;
        openingText = writeTriageTaskHandoverTextV1(text,
          buildTriageTaskHandoverFactsV1(handover.original, handover.earlier, handover.links, review, sessionTitle));
        if (prompt?.status === 'resolved') openingText = [openingText, prompt.text].filter(Boolean).join('\n\n');
        else if (prompt !== null) {
          void host.notify(text('plugins.triage.surface.actions.promptReadFailed',
            'Could not read Prompt Library entries.'), { severity: 'warning' }).catch(() => undefined);
        }
      } finally {
        cancellation.dispose();
      }
    }
    const startRequest = {
      // The person stays on the issue they took on: its page shows the work, and Open Session leads there.
      ...(createdStart === undefined && !takesIssue ? {} : { finalOpen: 'suppressed' as const }),
      ...(isInternalTaskReferenceV1(request.entryRef) ? {
        pageOwned: true as const,
        ...(props.startWorkspaceRefId === undefined ? {} : { startWorkspaceRefId: props.startWorkspaceRefId }),
        ...(props.ownedTaskProject === undefined ? {} : { ownedTaskProject: props.ownedTaskProject }),
      } : workflowSubject === 'issue' || workflowSubject === 'errorIssue' ? { pageOwned: readTriageActionFieldHeadV1({
        action, entryRef: request.entryRef, workflowSubject, presentation: props.presentation,
        item: props.snapshot?.designation ?? props.presentation.label,
      }, text) } : {}),
      ...(taskVersion === undefined ? {} : { taskVersion }),
      ...(!takesIssue || createdStart !== undefined || props.archivedTake === undefined ? {} : {
        take: { kind: 'outside' as const, title: props.presentation.label, archivedTake: props.archivedTake },
      }),
      ...(request.fixButton === undefined ? {} : { fixButton: request.launchMode === undefined ? 'button' as const : 'menu' as const }),
      ...(namedAgent === undefined ? {} : { resolvedAgentTarget: namedAgent }),
      ...(replaceAttempt === undefined ? {} : { replaceAttempt }),
      ...(createdStart?.participant.kind === 'agent' ? { resolvedAgentTarget: createdStart.participant.agentTarget } : {}),
      ...(createdStart?.participant.kind === 'crew' ? { crew: {
        crewId: createdStart.participant.crewId,
        ...(createdStart.participant.crewRowId === undefined ? {} : { crewRowId: createdStart.participant.crewRowId }),
      } } : {}),
      ...(openingText === undefined ? {} : { openingText }),
      action,
      ...(action.target.kind === 'reviewStart' && props.owningTask ? { owningTask: props.owningTask } : {}),
      savedAction: executable.action,
      text,
      ...(request.failedCheckRepair === true ? { failedCheckRepair: true as const } : {}),
      workflowSubject,
      ...(request.forgeEvidence === undefined ? {} : { forgeEvidence: request.forgeEvidence }),
      entryRef: request.entryRef,
      display: props.display,
      // The entry attachment's two halves. Identity is the connection this
      // entry was read through; the presentation is the bounded immutable
      // fallback the host freezes, built by the one composer-side owner so an
      // entry a delivery attaches and an entry the picker attaches are the
      // same record.
      sourceInstance: { source: request.entryRef.source, sourceInstanceId: request.sourceInstanceId },
      presentation: props.presentation,
      ...(props.lastKnownLocator === undefined ? {} : { lastKnownLocator: props.lastKnownLocator }),
      // The entry's own forge repository, exactly as its source declared it.
      // It travels from the observation the reader is looking at, so launch
      // placement joins on the same answer the screen is showing rather than
      // re-reading the entry.
      ...(props.repository === undefined ? {} : { repository: props.repository }),
      ...(props.reviewWorkspace === undefined ? {} : { reviewWorkspace: props.reviewWorkspace }),
      ...(props.sourceContributions === undefined ? {} : { sourceContributions: props.sourceContributions }),
      ...(comparisonSource === undefined ? {} : { comparisonSource }),
      ...(teamModelFromSessionId === undefined ? {} : { teamModelFromSessionId }),
    };
    return { kind: 'ready' as const, request: presentTriageStartEntryV1(startRequest, readTriageStartTaskSourceLabelV1(text)),
      handedOver: plannedTake != null && 'expectedVersion' in plannedTake
        && plannedTake.replaceAttempt !== undefined && handover?.released === false };
  }, [host, props, readComparison, text]);
  // Whether the last press took the Task from a worker, kept for its outcome: by then the Task names the new one.
  const [handedOver, setHandedOver] = React.useState(false);
  const reviewBusy = isTriageReviewChooserBusyV1(controller.reviewChooserPhase);
  const pendingReview = controller.review;
  const resolveEntryAction = React.useCallback(async (request: TriageEntryActionRequestV1, signal?: AbortSignal) => {
    const resolved = await resolveStartRequest(request, signal === undefined ? undefined : { signal });
    if (signal?.aborted) return null;
    if (resolved?.kind !== 'ready') return resolved;
    if (resolved.request.action.target.kind === 'agent') {
      const { delivery } = resolved.request.action.target;
      const sendsNow = delivery === 'send';
      const take = planTriageEntryTaskTakeV1(resolved.request.action, resolved.request);
      if (take === null && sendsNow) return { kind: 'unavailable' as const };
      const block = take && 'kind' in take && take.kind === 'outside' ? fixBlock.current[delivery] : null;
      // Several Tasks of this issue are the person's choice, before a field is opened for one of them.
      if (block?.reason === 'task_choices') return { kind: 'severalTasks' as const,
        tasks: block.tasks.map(({ address, title, facts }) => ({ id: triageEntryRowKey(address), title, facts,
          open: () => { void props.onOpenTask(address); } })) };
      // Work already on it leads the page by itself.
      if (block !== null && sendsNow) return null;
    }
    setHandedOver(resolved.handedOver);
    // The page can be replaced during the read. Its present controller then owns the start.
    if (startSession.current !== controller.start) {
      startSession.current(resolved.request);
      return null;
    }
    return resolved;
  }, [controller.start, props.onOpenTask, resolveStartRequest]);
  const onAction = React.useCallback(async (request: TriageEntryActionRequestV1) => {
    // The Session for this Review is already made: only its form is asked for. New commits need new code.
    if (request.action.target.kind === 'reviewStart' && pendingReview?.actionId === request.action.actionId
      && props.owningTask?.taskId === pendingReview.owningTask?.taskId
      && props.owningTask?.ownerAccountId === pendingReview.owningTask?.ownerAccountId
      && (props.snapshot?.reviewRevision?.headSha ?? pendingReview.review.observed.headSha) === pendingReview.review.observed.headSha) {
      controller.requestReviewForm();
      return null;
    }
    return controller.resolveAndStart(() => resolveEntryAction(request));
  }, [controller, pendingReview, props.owningTask, props.snapshot, resolveEntryAction]);
  const failedChecks = props.sourcePrimaryWrite?.failedChecks;
  const readFixAction = () => props.workflowSubject !== 'pullRequest' ? null
    : planTriageOfferedActionsV1(props.actions.actions, props.workflowSubject)
      .find(action => readTriageActionIntentV1(action) === 'fix') ?? null;
  const fixAction = failedChecks === undefined ? null : readFixAction();
  const fixTitleKey = fixAction === null ? null : readTriageActionTitleKeyV1(fixAction);
  const locatorUrl = props.lastKnownLocator?.webUrl;
  const fixTarget = props.target;
  const failedCheckFix = useTriageFailedCheckFixOwner(failedChecks === undefined || fixTarget.kind !== 'entry' ? null : {
    failure: failedChecks, entryRef: fixTarget.entryRef, sourceInstanceId: fixTarget.sourceInstanceId,
    ...(locatorUrl === undefined ? {} : { pullRequestUrl: locatorUrl }),
    action: fixAction,
    ...(fixAction === null ? {} : { words: fixTitleKey === null ? fixAction.label : text(fixTitleKey, fixAction.label) }),
    resolveAndStart: controller.resolveAndStart,
    async resolveChoice(seed, signal) {
      if (fixAction === null) return 'missing';
      if (props.startDisabledReason !== undefined) return props.startDisabledReason;
      return resolveEntryAction({
        action: fixAction, entryRef: fixTarget.entryRef, sourceInstanceId: fixTarget.sourceInstanceId,
        launchMode: 'review', failedCheckRepair: true, forgeEvidence: buildTriageFailedCheckEvidence(seed, text),
      }, signal);
    },
  });
  const commentFix = useTriageCommentFixOwner(props.workflowSubject !== 'pullRequest' || fixTarget.kind !== 'entry' ? null : {
    entryRef: fixTarget.entryRef, sourceInstanceId: fixTarget.sourceInstanceId,
    ...(locatorUrl === undefined ? {} : { pullRequestUrl: locatorUrl }),
    resolveAndStart: controller.resolveAndStart,
    async resolveChoice(words, forgeEvidence) {
      if (props.startDisabledReason !== undefined) return props.startDisabledReason;
      const action = readFixAction();
      return action === null ? { kind: 'missing' } : resolveEntryAction({
        action, entryRef: fixTarget.entryRef, sourceInstanceId: fixTarget.sourceInstanceId,
        launchMode: 'review', openingText: words, forgeEvidence,
      });
    },
  });
  const prepareSend: NonNullable<TriageEntryActionControlsPropsV1['sendControl']>['prepare'] = async (request, options) => {
    if (isInternalTaskReferenceV1(request.entryRef) && planTriageEntryTaskTakeV1(request.action, {
      entryRef: request.entryRef, workflowSubject: props.workflowSubject, presentation: props.presentation,
      ...(props.snapshot?.version === undefined ? {} : { taskVersion: props.snapshot.version }),
    }) !== undefined) {
      const resolved = await resolveStartRequest(request, { replaces: true, signal: options.signal });
      if (options.signal.aborted || !mounted.current) return null;
      if (resolved?.kind !== 'ready') return resolved;
      if (planTriageEntryTaskTakeV1(resolved.request.action, resolved.request) === null) return { kind: 'unavailable' };
      const action = resolved.request.action;
      const launchMode = readTriageActionLaunchModeV1(action);
      setHandedOver(resolved.handedOver && launchMode === 'start');
      const titleKey = readTriageActionTitleKeyV1(action);
      return controller.prepareAction({ ...resolved.request, launchMode, destinationChoice: 'existingSession',
        sendPresentation: { actionLabel: titleKey === null ? action.label : text(titleKey, action.label),
          untitledSession: text('plugins.triage.surface.actions.untitledSession', 'Untitled Session') },
      }, options);
    }
    // The displayed action narrows the chooser. Resolve the executable action only once a person picks.
    const selected = await selectTriageSendRecipientV1(host, {
      action: request.action, repository: props.repository, ownedTaskProject: props.ownedTaskProject,
    }, options)
      .catch((error: unknown) => ({ kind: 'unavailable' as const, ...(isPluginError(error) ? { failure: error } : {}) }));
    if (options.signal.aborted || !mounted.current || selected.kind === 'cancelled') return null;
    if (selected.kind === 'unavailable') return selected;
    if (selected.kind !== 'sessionAddress') return { kind: 'unavailable' };
    const resolved = await resolveStartRequest(request);
    if (options.signal.aborted || !mounted.current) return null;
    if (resolved?.kind !== 'ready') return resolved;
    const action = resolved.request.action;
    const titleKey = readTriageActionTitleKeyV1(action);
    return controller.prepareAction({ ...resolved.request, destinationChoice: 'existingSession',
      sendPresentation: {
        actionLabel: titleKey === null ? action.label : text(titleKey, action.label),
        untitledSession: text('plugins.triage.surface.actions.untitledSession', 'Untitled Session'),
      } }, options, selected.session);
  };
  const walk = React.useCallback(() => {
    if (reading.current || props.target.kind !== 'entry') return;
    const target = props.target;
    reading.current = true;
    setReadingComparison(true);
    setComparisonFailure(undefined);
    void (async () => {
      try {
        const comparison = await readComparison();
        if (!mounted.current) return;
        if (comparison?.kind !== 'pullRequest') { setComparisonFailure(null); return; }
        const action: TriageActionV1 = {
          actionId: 'walk-comparison', label: text('plugins.triage.surface.walkthrough', 'Walk through'), enabled: true,
          appliesTo: ['pullRequest'], profileId: null, workspaceMode: 'reference_only',
          target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
        };
        // The entry stays mounted across source re-admission, which can replace its launch controller.
        startSession.current({
          action, entryRef: target.entryRef, display: props.display,
          sourceInstance: { source: target.entryRef.source, sourceInstanceId: target.sourceInstanceId },
          presentation: props.presentation,
          comparisonDestination: { kind: 'scmReview', comparison, view: 'walkthrough' },
          linkedSessionIds: props.linkedSessionIds,
          ...(props.lastKnownLocator === undefined ? {} : { lastKnownLocator: props.lastKnownLocator }),
          ...(props.repository === undefined ? {} : { repository: props.repository }),
        });
      } catch (error) {
        if (mounted.current) setComparisonFailure(projectTriageNewSessionFailureV1(error) ?? null);
      } finally {
        reading.current = false;
        if (mounted.current) setReadingComparison(false);
      }
    })();
  }, [props, readComparison]);

  const startedSessionId = controller.phase.kind === 'settled'
    && (controller.phase.result.type === 'linked' || controller.phase.result.type === 'opened')
    ? controller.phase.result.sessionId : null;
  const reportSessionLinked = React.useRef(() => {});
  React.useLayoutEffect(() => {
    reportSessionLinked.current = () => {
      if (startedSessionId !== null && !props.linkedSessionIds.includes(startedSessionId)) props.onSessionLinked();
    };
  });
  // Asked once per started Session: a link beyond the first page of Sessions must not be read for again and again.
  React.useEffect(() => { reportSessionLinked.current(); }, [startedSessionId]);
  // A send names the Session it went to (N13), read through the host's one Session state owner.
  const leadInstead = useTriageJobLead(props.jobLead);
  const linkOnly = useTriageLinkEntryOnly({
    entry: props.target.kind === 'entry' ? { entryRef: props.target.entryRef, sourceInstanceId: props.target.sourceInstanceId } : null,
    display: props.display, onLinked: props.onSessionLinked,
  });
  const noticeSessionId = linkOnly.outcome?.sessionId ?? readTriageEntrySessionNoticeSessionV1(controller.phase)?.sessionId
    ?? (startedSessionId ?? undefined);
  const noticeSessionIds = React.useMemo(() => noticeSessionId === undefined ? [] : [noticeSessionId], [noticeSessionId]);
  const noticeSessionState = useSessionStates(noticeSessionIds, { includeActivity: false }).sessions.get(noticeSessionId ?? '')?.state ?? null;
  const sessionName = noticeSessionState === null
    ? text('plugins.triage.surface.session.selectedSessionName', 'the selected Session')
    : noticeSessionState.title?.trim() || text('session.untitled', 'Untitled session');
  // A start in flight is said by the control that was pressed (busy at its own width), never a line under the row (N31).
  const giveResult = props.target.kind !== 'entry' || !isInternalTaskReferenceV1(props.target.entryRef) ? undefined
    : controller.phase.kind === 'settled' ? controller.phase.result
      : controller.phase.kind === 'handoffSettled' ? controller.phase.result.result : undefined;
  const giveClaim = readTaskGiveClaimV1(giveResult);
  const giveRefusal = readTaskGiveRefusalV1(giveResult);
  const given = giveResult !== undefined && (giveRefusal !== null || giveClaim !== null);
  const missingBase = controller.baseUnavailable;
  const starting = controller.phase.kind === 'resolving' || controller.phase.kind === 'starting';
  const lateTaskChoices = readTriageEntrySessionTaskChoicesV1(controller.phase);
  const unusedSession = useLinkedSessionOpen();
  const renderTaskChoices: NonNullable<TriagePullRequestReviewChooserPropsV1['renderTaskChoices']> = choices => (
    <TriageTaskChoicesNotice tasks={choices.map(({ task, title }) => {
      const address = internalTaskRef(task.taskId, task.ownerAccountId, viewerScope?.accountId ?? '');
      const id = triageEntryRowKey(address);
      const block = props.fixBlock.compose;
      const facts = block?.reason === 'task_choices' ? block.tasks.find(item => triageEntryRowKey(item.address) === id)?.facts : undefined;
      return { id, title, ...(facts === undefined ? {} : { facts }), open: () => { void props.onOpenTask(address); } };
    })} />
  );
  const notice = lateTaskChoices === null ? describeTriageEntrySessionPhaseV1(controller.phase, { sessionName }) : null;
  const sessionFailure = lateTaskChoices !== null ? undefined : notice?.failure ?? (controller.phase.kind === 'unavailable'
    ? controller.phase.failure : controller.configuredResult?.failure);
  const retainedNotice = controller.phase.kind === 'unavailable'
    && controller.phase.reason === 'priorHandoffOutcomeUnknown'
    && controller.configuredResult?.handoff.kind === 'uncertain'
    ? describeTriageEntrySessionPhaseV1({ kind: 'handoffSettled', result: controller.configuredResult }, { sessionName }) : null;

  const entryActions = props.workflowSubject === null ? null : <TriageEntryActionControls
        onlyFix={props.onlyFix === true}
        target={props.target}
        actions={props.canStartWork ? props.actions.actions : NO_ENTRY_ACTIONS}
        accountCatalogReadable={props.actions.read.kind !== 'unreadable'}
        onRetryCatalog={props.canStartWork && props.actions.unavailableReason !== null ? props.actions.retry : undefined}
        retrySameStartNotice={notice?.retrySameStart === true || retainedNotice?.retrySameStart === true}
        workflowSubject={props.workflowSubject}
        viewerIsAuthor={props.viewerIsAuthor}
        reviewPreparation={props.reviewPreparation}
        {...(props.review === undefined ? {} : { review: props.review })}
        agentAtWork={props.agentAtWork}
        leadInstead={props.leadAction ?? leadInstead}
        {...(props.investigate !== true ? {} : { investigate: {
          label: text('plugins.triage.surface.session.investigate', 'Investigate'),
          words: text('plugins.triage.tasks.investigateWords', 'Look into this and tell me what you find.'),
        } })}
        {...(props.worked === undefined ? {} : { worked: props.worked })}
        startWithheld={props.startWithheld}
        hideStart={props.hideStart}
        startDisabledReason={props.startDisabledReason}
        {...(props.workflowSubject !== 'errorIssue' || props.target.kind !== 'entry' ? {} : {
          taskDraft: { title: props.presentation.label, originError: { entryRef: props.target.entryRef,
            display: { title: props.presentation.label, scopeLabel: props.display.scopeLabel } },
            ...(props.taskSessionId === undefined ? {} : { linkSession: props.taskSessionId }) },
        })}
        onAction={onAction}
        takeReturnedReview={props.takeReturnedReview}
        takeCreatedTaskStart={props.takeCreatedTaskStart}
        starting={starting || reviewBusy}
        sendControl={{ prepare: prepareSend, onSettled: controller.settleAction }}
        {...(props.workflowSubject === 'issue' ? { onLinkOnly: linkOnly.link } : {})}
        {...(props.onLinkTask === undefined ? {} : { onLinkTask: props.onLinkTask })}
        {...(props.onStartByItself === undefined ? {} : { onStartByItself: props.onStartByItself })}
        {...(ownWork === null || ownWorkRef === null ? {} : {
          onWorkOnOwn: () => { ownWork.open({ taskRef: ownWorkRef, title: props.presentation.label,
            ...(props.taskNotes ? { notes: props.taskNotes } : {}),
            ...(props.taskHowTested ? { howTested: props.taskHowTested } : {}) }); },
        })}
        {...(props.onEditAction === undefined ? {} : { onEditAction: props.onEditAction })}
        {...(props.leading === undefined ? {} : { leading: props.leading })}
        {...(props.compact === true ? { compact: true } : {})}
        {...(props.headActionPlace === undefined ? {} : { headActionPlace: props.headActionPlace })}
        {...(props.headReopen === undefined ? {} : { headReopen: props.headReopen })}
        {...(props.withoutRepository === true ? { withoutRepository: true } : {})}
        {...(props.sourcePrimaryWrite === undefined ? {} : { sourceWrite: props.sourcePrimaryWrite })}
        {...(props.sourceLabel === undefined || props.sourceLabel === null ? {} : { sourceLabel: props.sourceLabel })}
        overflowItems={[
          ...(props.editTask === undefined || props.editTask === null ? [] : [{
            id: 'edit-task',
            icon: 'edit' as const,
            label: props.editTask.label,
            disabled: props.editTask.disabled,
            onPress: props.editTask.open,
          }]),
          ...(props.jobMenu ?? []),
          ...(shareSheet === null || shareRef === null ? [] : [{
            id: 'share-task', icon: 'people' as const,
            label: text('plugins.triage.tasks.share', 'Share…'),
            onPress: () => { shareSheet.open({ taskRef: shareRef }); },
          }]),
          ...(props.markTaskDone === undefined ? [] : [{ id: 'mark-task-done', icon: 'done' as const, ...props.markTaskDone }]),
          ...(props.pauseTask === undefined ? [] : [{
            id: props.pauseTaskId ?? TASK_PAUSE_ACTION, icon: props.pauseTaskId === undefined ? 'pause' as const : 'run' as const,
            ...props.pauseTask,
          }]),
          ...(props.canStartWork && props.workflowSubject === 'issue' && props.snapshot !== undefined ? [{
            id: 'orchestrate', icon: 'workflow' as const,
            label: text('plugins.triage.surface.orchestrate.title', 'Orchestrate this'),
            disabled: busy,
            onPress: openOrchestrationDraft,
          }] : []),
          ...(offerAutomate ? [{
            id: 'automate', icon: 'robot' as const,
            label: automateLabel,
            disabled: automateRead === 'reading',
            onPress: () => { void automate(); },
          }] : []),
          ...(props.workflowSubject === 'pullRequest' && props.comparisonRead !== undefined ? [{
            id: 'walkthrough', icon: 'book' as const,
            label: text('plugins.triage.surface.walkthrough', 'Walk through'),
            disabled: readingComparison,
            onPress: walk,
          }] : []),
          // The source's own changes are a rarer operation than the row's actions: they live in its one ⋯, and the
          // section under the row is their state (lab c7: one action row).
          ...(props.sourceActions === undefined ? [] : [{
            id: 'source-changes', icon: 'edit' as const,
            label: text('plugins.triage.surface.detail.sourceChanges', 'Change on {source}', {
              source: props.sourceLabel ?? text('plugins.triage.surface.detail.sourceFallback', 'the source'),
            }),
            disabled: false,
            onPress: props.sourceChangesOpen ? props.actionsNavigation.close : props.actionsNavigation.open,
          }]),
          ...(props.deleteTask === undefined ? [] : [{ id: TASK_DELETE_ACTION, icon: 'delete' as const, apart: true as const, ...props.deleteTask }]),
        ]}
        {...(props.onAgentEntry === undefined ? {} : { onAgentEntry: props.onAgentEntry })}
        {...(props.onReviewEntry === undefined ? {} : { onReviewEntry: props.onReviewEntry })}
      />;
  const controls = props.onlyFix ? <Stack gap="small">
    {entryActions}
    {renderEntrySessionNotice(notice, text, sessionFailure, signIn => { void host.openConnectedAccounts(signIn); })}
    {renderEntrySessionNotice(retainedNotice, text)}
    {controller.phase.kind === 'waitingForApproval' ? <PendingApprovalLine /> : null}
  </Stack> : (
    <Stack gap="small">
      {entryActions}
      {automateSessionLinks === undefined || !viewerScope ? null : <TriagePrSessionAutomations
        links={automateSessionLinks} serverId={viewerScope.serverId} label={automateLabel}
        close={() => setAutomateSessionLinks(undefined)} />}
      {automateRead === undefined || automateRead === 'reading' ? null : <ActionFailureDetails
        {...(automateRead === 'unavailable' ? {} : { requestId: automateRead.requestId })} inline={{
          fallback: text('plugins.triage.surface.automateUnavailable', 'Automations could not open for this pull request.'),
          diagnostics: automateRead === 'unavailable' ? [] : automateRead.codes,
        }} />}
      {/* Making the pull request's checkout and its Session can take a minute, so this wait says what it is for. */}
      {controller.phase.kind === 'starting' && controller.phase.review === true ? (
        <Status tone="muted" labelKey="plugins.triage.surface.reviewChooser.preparing"
          label="Getting the pull request’s code and a session ready. This can take a minute." />
      ) : null}
      {controller.review === null ? null : (
        <TriagePullRequestReviewChooser
          pending={controller.review}
          task={props.reviewTask}
          fixIssue={props.fixIssue}
          linkedSessionTitle={props.linkedSessionTitle}
          renderTaskChoices={renderTaskChoices}
          formRequest={controller.reviewFormRequest}
          takeFormRequest={controller.takeReviewFormRequest}
          phase={controller.reviewChooserPhase}
          requestForm={controller.requestReviewForm}
          onPhaseChange={controller.setReviewChooserPhase}
          onFinished={controller.finishReview}
        />
      )}
      {lateTaskChoices === null ? null : <>
        {renderTaskChoices(lateTaskChoices.choices)}
        <Button titleKey="plugins.triage.tasks.give.openUnused" title="Open the unused Session" variant="secondary" size="small"
          busy={unusedSession.busySessionId === lateTaskChoices.sessionId}
          onPress={() => { void unusedSession.open(lateTaskChoices.sessionId, lateTaskChoices.serverId ?? viewerScope?.serverId); }} />
        {unusedSession.failedSessionId === lateTaskChoices.sessionId ? <Status tone="danger"
          labelKey="plugins.triage.surface.detail.sessionOpenFailed" label="This Session could not be opened." /> : null}
      </>}
      {/* The Review form is what comes next; an unopened Session is not a problem while it waits. */}
      {missingBase !== undefined && props.target.kind === 'entry' ? <TaskBaseNotice
        predecessor={{ entryRef: { source: props.target.entryRef.source, ...internalTaskLocalRefV1(missingBase.predecessor.taskId,
          missingBase.predecessor.ownerAccountId === viewerScope?.accountId ? undefined : missingBase.predecessor.ownerAccountId) },
          ...(missingBase.title === undefined ? {} : { name: missingBase.title }) }}
        missingOnComputer={giveResult?.type === 'creationFailed'}
        {...(props.canStartWork ? { recovery: {
          useProject: controller.retryWithProjectBase,
          chooseBranch: controller.chooseBaseBranch,
        } } : {})} />
        : given && props.target.kind === 'entry' ? <TaskGiveNotice key={JSON.stringify(giveClaim ?? [noticeSessionId, giveRefusal])}
        result={giveResult}
        handedOver={handedOver} existing={controller.phase.kind === 'handoffSettled'} sessionName={sessionName}
        entry={{ entryRef: props.target.entryRef, sourceInstanceId: props.target.sourceInstanceId,
          ...(props.lastKnownLocator === undefined ? {} : { lastKnownLocator: props.lastKnownLocator }) }}
        onUndone={() => { void props.onTaskUndone().catch(() => undefined); }} />
        : controller.review !== null && sessionFailure === undefined ? null : renderEntrySessionNotice(notice, text, sessionFailure, (signIn) => { void host.openConnectedAccounts(signIn); })}
      {giveClaim !== null && notice?.labelKey === 'plugins.triage.surface.session.handoffUnavailable.composerUnavailable'
        ? renderEntrySessionNotice(notice, text, sessionFailure) : null}
      {renderEntrySessionNotice(retainedNotice, text)}
      {linkOnly.outcome === null ? null : linkOnly.outcome.status === 'linked' ? <Status tone="muted"
        label={text('plugins.triage.surface.session.linkedOnly', 'Linked to {session}. Nothing was sent.', { session: sessionName })} />
        : renderEntrySessionNotice({ tone: 'warning', labelKey: 'plugins.triage.surface.session.linkOnlyFailed',
          label: 'This could not be linked to {session}. Try again.', labelParams: { session: sessionName },
          ...(linkOnly.outcome.failure === undefined ? {} : { failure: linkOnly.outcome.failure }) }, text)}
      {controller.phase.kind === 'waitingForApproval' ? <PendingApprovalLine /> : null}
      {sessionFailure === undefined || missingBase !== undefined || (notice !== null && (notice.retrySameStart || notice.failureCode === undefined || notice.failureDetails !== undefined)) ? null : (
        <PullRequestFailureDetails codes={sessionFailure.codes} requestId={sessionFailure.requestId} />
      )}
      {comparisonFailure === undefined ? null : comparisonFailure === null ? <Status tone="warning"
        labelKey="plugins.triage.surface.comparisonUnavailable"
        label="This source cannot open a comparison for this pull request." /> : <ActionFailureDetails
        requestId={comparisonFailure.requestId} inline={{
          fallback: comparisonFailure.codes.includes(TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1)
            ? text('plugins.triage.internal.contentWithheld', TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1)
            : text('plugins.triage.surface.comparisonUnavailable', 'This source cannot open a comparison for this pull request.'),
          diagnostics: comparisonFailure.codes,
        }} />}
    </Stack>
  );
  // Around the page too: on a phone the readiness line up there offers the same step.
  return <TriageFailedCheckFixProvider value={failedCheckFix}>
    <TriageCommentFixProvider value={commentFix}>{props.children(controls)}</TriageCommentFixProvider>
  </TriageFailedCheckFixProvider>;
}

/**
 * §2.2's common header, rendered once for both the states it has.
 *
 * The mounted detail and a selection the window has stopped listing show the
 * same facts about the same entry and differ only in whether they are current,
 * so they are one renderer with one marker rather than two blocks that drift.
 */
/**
 * The entry's kind glyph in the row's own tone, beside the detail title. It stands on its own (no tile): the
 * same mark the row wears, read through the row's mark owner.
 */
function TriageDetailKindMark(props: Readonly<{ header: TriageDetailHeaderV1 }>): React.ReactElement {
  const mark = readTriageRowMarkV1(props.header.markFacts, props.header.workflowSubject, props.header.kindGlyph);
  return <Icon name={mark.name} tone={mark.tone} />;
}

function renderManageSourcesAction(onPress: (() => unknown) | undefined): React.ReactElement | undefined {
  return onPress === undefined ? undefined
    : <Button titleKey="plugins.triage.surface.sources.manage" title="Manage sources" variant="secondary" onPress={onPress} />;
}

/** The same failure body for an entry with only a route reference and one with retained facts. */
export function TriageDetailReadFailure(props: Readonly<{
  failure?: PluginError;
  sourceFailure?: TriageSourceFailureV1;
  rosterFailure?: TriageListWindowErrorV1;
  lastReadAtMs?: number | null;
  retry: () => unknown;
  manageSources?: () => void;
  /** The page already says what can't be read: only the way back and the reason's details follow. */
  brief?: true;
  /** The page still shows what it read before: one line above it, never a page state in its place. */
  retained?: true;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { locale, accountEncryptionMode } = useSurfaceContext();
  const { failure, sourceFailure, rosterFailure, lastReadAtMs } = props;
  const code = sourceFailure?.code ?? failure?.code ?? rosterFailure?.code;
  // One message per failure code, from the one presenter: never a second, later read that rewords it (N29).
  const connectionFailure = presentTriageSourceConnectionFailure(code, text);
  const layout = props.retained === true ? 'line' : undefined;
  const details = [...new Set([
    code,
    ...(failure?.diagnostics ?? []).map(diagnostic => diagnostic.code),
    ...(rosterFailure?.diagnostics ?? []),
    sourceFailure?.requestId ?? (failure === undefined ? rosterFailure?.requestId : readPluginErrorRequestIdV1(failure)),
    sourceFailure?.detail ?? failure?.data.message,
  ].filter(Boolean))].join('\n');
  if (connectionFailure !== undefined) {
    return <ErrorState testID="triage-detail-read-failure" kind="unavailable" layout={layout} {...connectionFailure}
      details={details}
      action={renderManageSourcesAction(props.manageSources)} />;
  }
  const refusal = presentInternalTaskReadFailure(code, text, accountEncryptionMode);
  const machineUnreachable = isMachineUnreachable(sourceFailure ?? failure ?? rosterFailure ?? {});
  const machineNotice = machineUnreachable ? readTriageMachineUnreachableNoticeV1(text) : null;
  const canRetry = machineUnreachable || (failure?.data.retryable ?? rosterFailure?.retryable) !== false;
  const age = lastReadAtMs == null ? null : text('plugins.triage.surface.detail.lastRead', 'Last read {age}.', {
    age: formatTriageTimestampV1(locale, lastReadAtMs, 'relative', Date.now()),
  });
  const retry = canRetry ? <Button titleKey="plugins.triage.surface.actions.retry" title="Retry" variant="secondary" onPress={props.retry} /> : undefined;
  if (code === 'plugin_activation_failed') {
    const title = text('plugins.triage.surface.detail.accountError.title', 'These details could not be read');
    return <ActionFailureDetails code={code}
      requestId={sourceFailure?.requestId ?? (failure === undefined ? rosterFailure?.requestId : readPluginErrorRequestIdV1(failure))}
      detail={sourceFailure?.detail ?? failure?.data.message}
      inline={{
        fallback: title,
        withReason: reason => [age, reason].filter(Boolean).join(' '),
        diagnostics: [...(failure?.diagnostics ?? []).map(diagnostic => diagnostic.code), ...(rosterFailure?.diagnostics ?? [])],
        retry: { onRetry: canRetry ? props.retry : undefined },
        state: { testID: 'triage-detail-read-failure', layout: props.brief === true ? 'line' : layout,
          ...(props.brief === true || props.retained === true ? {} : { title }) },
      }} />;
  }
  const recovery = canRetry
    ? text('plugins.triage.surface.detail.accountError.description', "This entry's details are unavailable right now. Try again when the connection is available.")
    : text('plugins.triage.surface.detail.accountError.permanent', "The source refused this entry's details. Details below say why.");
  // A Home answers a stranger to an app the same way as a removed app.
  const description = code === 'deployment_unavailable' || code === 'deployment_access_denied'
    ? text('plugins.triage.surface.detail.accountError.notShared', 'It may have been deleted, or it isn’t shared with you.')
    : sourceFailure === undefined ? recovery : describeTriageSourceFailureV1(sourceFailure, recovery, text);
  if (props.retained === true) {
    const named = machineNotice?.title ?? refusal?.title;
    return <ErrorState testID="triage-detail-read-failure" kind="unavailable" layout={layout} title={named ?? [age, description].filter(Boolean).join(' ')}
      description={named === undefined ? undefined : refusal?.description}
      details={details} onRetry={canRetry ? props.retry : undefined} />;
  }
  return <Stack gap="small">
    {props.brief === true ? retry === undefined ? null : <Row>{retry}</Row> : <ErrorState
      titleKey={machineNotice === null && refusal === null ? 'plugins.triage.surface.detail.accountError.title' : undefined}
      title={machineNotice?.title ?? refusal?.title ?? 'These details could not be read'}
      description={machineUnreachable ? text('plugins.triage.surface.detail.machineUnreachable.description', 'Happier could not reach a computer to read this. The page reads again by itself as soon as one is back.')
        : refusal === null ? [age, description].filter(Boolean).join(' ') : refusal.description}
      action={retry}
    />}
    {sourceFailure !== undefined ? <ActionFailureDetails code={sourceFailure.code} requestId={sourceFailure.requestId}
      detail={sourceFailure.detail} showReason={false} />
    : failure !== undefined ? <PullRequestFailureDetails
      codes={[failure.code, ...(failure.diagnostics ?? []).map(diagnostic => diagnostic.code)]}
      requestId={readPluginErrorRequestIdV1(failure)} detail={failure.data.message} />
    : rosterFailure === undefined ? null : <PullRequestFailureDetails
      codes={[rosterFailure.code, ...(rosterFailure.diagnostics ?? [])]} requestId={rosterFailure.requestId} />}
  </Stack>;
}

export function TriageRetainedDetailReadFailure(props: Readonly<{
  readFailure: NonNullable<TriageDetailRegionProps['exactReadFailure']>;
  lastReadAtMs?: number | null;
  retry: () => unknown;
  manageSources?: () => void;
}>): React.ReactElement {
  const { readFailure, lastReadAtMs, retry, manageSources } = props;
  if (readFailure.homeOffline) {
    return <Status tone="warning" labelKey="plugins.triage.surface.detail.lastKnown" label="These are the last facts this page held for this entry, and they may be out of date." />;
  }
  return <TriageDetailReadFailure failure={readFailure.failure} sourceFailure={readFailure.sourceFailure}
    lastReadAtMs={lastReadAtMs} retry={retry} manageSources={manageSources} retained />;
}

/** One identity/action presentation, consumed by both inline and host-owned detail containers. */
export function renderTriageDetailHeaderV1(input: Readonly<{
  header: TriageDetailHeaderV1;
  text: PluginTranslate;
  locale: string;
  nowMs: number;
  pin?: TriageDetailPinActionV1;
  host: PluginUiHostApi;
  /** Where a Task came from, once its detail has said it (`onOriginChange`). */
  origin?: TriageTaskOriginsV1 | null;
}>): CollectionDetailHeader {
  const issue = input.origin?.issue;
  const issueFact = issue && ('onPress' in issue ? issue : issue.text);
  // Separate facts, so the host header wraps between them and never inside an address or a branch name.
  const subtitle = readTriageDetailContextSegmentsV1(input.header, input.text, input, input.origin?.discussion, issueFact).map(fact => typeof fact === 'string' || 'onPress' in fact ? fact
    : { key: triageEntryRowKey(fact.opens), text: fact.text, place: true as const, onPress: () => { void openTriageLinkedEntry(input.host, fact.opens); } });
  // A reason that adds information, else the source's speaking status, leads the line as one word with its dot
  // (owner decision 4, polish-1130; lab p7Issues/issue).
  const lead = readTriageDetailLeadV1(input.header);
  return {
    title: input.header.title,
    ...(input.header.breadcrumb === null ? {} : { breadcrumb: input.header.breadcrumb }),
    // The state pill on the action row says the entry's state, so the title stands on the text edge with the facts
    // line and the pills; only a detail without one keeps the kind mark (round 2, decision 21).
    ...(input.header.stateLabel === null ? { leading: <TriageDetailKindMark header={input.header} /> } : {}),
    ...(lead === null ? {} : { subtitleAttention: lead }),
    ...(subtitle.length === 0 ? {} : {
      subtitle,
      subtitleLeading: <TriageSourceMark source={{ pluginId: input.origin?.issue?.source.pluginId ?? input.header.sourcePluginId }} />,
    }),
    actions: <TriageDetailHeaderActions header={input.header} pin={input.pin} />,
  };
}

export function TriageInlineDetailIdentity({ identity, controls }: Readonly<{
  identity: CollectionDetailHeader;
  controls?: React.ReactNode;
}>): React.ReactElement {
  return <>
    <Row gap="small" align="center" style={DETAIL_TITLE_ROW_STYLE_V1}>
      {identity.leading}
      <Stack grow><Heading level={2} value={identity.title} /></Stack>
      {identity.breadcrumb === undefined ? controls : null}
    </Row>
    {identity.subtitle === undefined && identity.subtitleAttention === undefined ? null : (
      <Row gap="xsmall" align="center">
        {identity.subtitleAttention === undefined ? null : (
          <Status tone={identity.subtitleAttention.tone} label={identity.subtitleAttention.text} presentation="inline"
            testID={TRIAGE_DETAIL_REASON_TEST_ID_V1} />
        )}
        {identity.subtitleLeading}
        {identity.subtitle === undefined ? null : <TriageInlineDetailFacts subtitle={identity.subtitle} />}
      </Row>
    )}
  </>;
}

/** The issue a job has in its tracker, the facts in one line, then where a Task came from; the first and the last lead there. */
function TriageInlineDetailFacts({ subtitle }: Readonly<{ subtitle: NonNullable<CollectionDetailHeader['subtitle']> }>): React.ReactElement {
  const facts = typeof subtitle === 'string' ? [subtitle] : subtitle;
  const linked = (kind: string) => facts.find((fact): fact is TriageTaskOriginFactV1 => typeof fact !== 'string' && fact.key.startsWith(kind));
  const origin = linked('discussion:');
  const issue = linked('issue:');
  const words = facts.filter(fact => fact !== origin && fact !== issue).map(fact => typeof fact === 'string' ? fact : fact.text).join(' · ');
  if (origin === undefined && issue === undefined) return <Stack grow><Text variant="micro" tone="secondary" value={words} numberOfLines={1} /></Stack>;
  return <Row gap="xsmall" align="center" wrap>
    {issue === undefined ? null : <TriageTaskOriginText origin={issue} />}
    {words === '' ? null : <Text variant="micro" tone="secondary" value={`${issue === undefined ? '' : '· '}${words}${origin === undefined ? '' : ' ·'}`} numberOfLines={1} />}
    {origin === undefined ? null : <TriageTaskOriginText origin={origin} />}
  </Row>;
}

/** The title keeps its line's height where no control stands beside it (a phone's band holds them). */
const DETAIL_TITLE_ROW_STYLE_V1 = Object.freeze({ minHeight: HAPPIER_PAGE_METRICS.controlHeightPx });

/**
 * A deep-linked entry that the list has not listed yet (F10): the route already names its kind, so the detail draws the
 * geometry the listed entry will have — the change request's facts strip, the action row's place and the kind's tab
 * row over the reading lines — in the same frame the listed detail uses. The entry's arrival fills them in place, and
 * nothing is inserted above the story. The controls themselves wait for the entry, whose display facts a start needs.
 */
export function TriageDetailRouteReading(props: Readonly<{
  workflowSubject: Parameters<typeof planTriageDetailTabsV1>[0]['workflowSubject'];
  entryTabs: Parameters<typeof planTriageDetailTabsV1>[0]['entryTabs'];
  reading: string;
  pushed: boolean;
  tabSelection: TriageDetailTabSelectionV1;
}>): React.ReactElement {
  const { workflowSubject, entryTabs } = props;
  const composition = React.useMemo(() => planTriageDetailTabsV1({ workflowSubject, entryTabs, fixPullRequest: null }),
    [workflowSubject, entryTabs]);
  const facts = React.useMemo(() => ({
    attention: null,
    sourceLabel: null,
    pullRequestFacts: workflowSubject === 'pullRequest' ? projectPullRequestStatusFactsV1(null, undefined, { reading: true }) : null,
  }), [workflowSubject]);
  const readingLines = (
    <Stack gap="small">
      <Text variant="micro" tone="neutral" value={props.reading} />
      <TriageStoryLoadingLines label={props.reading} />
    </Stack>
  );
  return (
    <Stack style={DETAIL_FILL_STYLE_V1}>
      <Stack gap="medium" style={DETAIL_FILL_STYLE_V1}>
        <ScrollArea clipContentOverflow style={DETAIL_HEADER_SCROLL_STYLE_V1}>
          <Stack gap="small">
            <TriageDetailHeaderFacts header={facts} narrow={props.pushed} />
            {workflowSubject === null ? null : <Stack style={ROUTE_ACTION_ROW_STYLE_V1} />}
          </Stack>
        </ScrollArea>
        <Stack style={DETAIL_FILL_STYLE_V1}>
          {composition.kind !== 'tabs' ? readingLines : (
            <TriageDetailTabbedBody pushed={props.pushed} tabs={composition.tabs}
              sessionTab={composition.sessionTab} tabSelection={props.tabSelection} entry={null} reading={readingLines} fixPullRequest={null} overviewTail={null} fallback={null} />
          )}
        </Stack>
      </Stack>
    </Stack>
  );
}

/** The action row's place while its controls wait for the entry: one small control's height. */
const ROUTE_ACTION_ROW_STYLE_V1 = Object.freeze({ height: HAPPIER_PAGE_METRICS.smallControlHeightPx });

export function TriageDetailHeaderView(props: TriageDetailHeaderViewProps): React.ReactElement {
  const text = usePluginTranslation();
  const surfaceContext = useSurfaceContext();
  const header = props.header;
  const identity = renderTriageDetailHeaderV1({ header, text, locale: surfaceContext.locale, nowMs: Date.now(), pin: props.pin, host: usePluginHostApi(), origin: props.origin ?? null });
  const presenceCopy = header.presence === 'absent'
    ? header.happierTask
      ? text('plugins.triage.surface.detail.taskDeleted', 'You can’t open this Task. It may be deleted, or not shared with you.')
      : text('plugins.triage.surface.detail.entryAbsent', 'This entry is no longer at the source.')
    : null;
  const controls = props.headerHosted ? null : (
    <Row gap="xsmall" align="center">
      {identity.actions}
      {props.headActionPlace === undefined ? null : <TriageEntryActionHeadSlot place={props.headActionPlace} />}
      {props.onClose === undefined ? null : <IconButton icon={<Icon name="close" tone="secondary" />} accessibilityLabel={text('plugins.triage.surface.close', 'Close')} onPress={props.onClose} />}
    </Row>
  );
  return (
    <>
      {props.headerHosted || identity.breadcrumb === undefined ? null : (
        // The entry's place leads the header, its actions on the same row (lab merged-detail-pr), as in the host band.
        <Row gap="small" align="center">
          <Stack grow>
            <HappierBreadcrumb
              items={identity.breadcrumb.map((label, index) => ({ key: String(index), label }))}
              separator={<Icon name="forward" size="small" tone="secondary" />}
              renderLabel={(item) => <Text variant="micro" tone="secondary" value={item.label} numberOfLines={1} />}
            />
          </Stack>
          {controls}
        </Row>
      )}
      {props.headerHosted ? null : <TriageInlineDetailIdentity identity={identity} controls={controls} />}
      <TriageDetailHeaderFacts header={header} narrow={props.narrow === true} {...(props.stands === undefined ? {} : { stands: props.stands })} />
      {props.lastKnown === true ? <Status tone="muted" labelKey="plugins.triage.surface.detail.lastKnown" label="These are the last facts this page held for this entry, and they may be out of date." /> : null}
      {presenceCopy === null ? null : <Status tone="warning" label={presenceCopy} />}
      {props.showLinkedSessions === false ? null : <TriageLinkedSessions key={props.instanceKey} sessions={header.linkedSessions} hasMore={header.linkedSessionsHasMore} attention={props.linkedSessionsAttention} pageState={props.linkedSessionsPageState} states={props.linkedSessionStates} onLoadMore={props.onLoadMoreLinkedSessions} onSelect={props.onSelectLinkedSession} />}
    </>
  );
}

/** The same selected-entry actions in either the inline identity row or the host band. */
function TriageDetailHeaderActions(props: Readonly<{ header: TriageDetailHeaderV1; pin?: TriageDetailPinActionV1 }>): React.ReactElement {
  const text = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const pinLabel = props.pin === undefined
    ? null
    : readTriagePinActionLabelV1(props.pin.row, text);
  const pinBusy = props.pin !== undefined && props.pin.handlers.busyKey === props.pin.row.key;
  const onSetPinned = React.useCallback(() => {
    if (props.pin !== undefined) props.pin.handlers.onSetPinned(props.pin.row);
  }, [props.pin]);
  const webUrl = props.header.webUrl;
  const openAtSource = React.useCallback(
    () => (webUrl === null ? undefined : hostApi.openExternalLink(webUrl)),
    [hostApi, webUrl],
  );

  return (
    <Row gap="xsmall" align="center">
      {props.pin === undefined || pinLabel === null ? null : (
        <IconButton
          icon={<Icon name="pin" tone={props.pin.row.pinned ? 'accent' : 'secondary'} />}
          accessibilityLabel={pinLabel}
          selected={props.pin.row.pinned}
          busy={pinBusy}
          disabled={props.pin.handlers.unavailableReason !== null}
          onPress={onSetPinned}
        />
      )}
      {webUrl === null ? null : (
        <IconButton
          icon={<Icon name="external" tone="secondary" />}
          accessibilityLabel={text('plugins.triage.surface.detail.openAtSource', 'Open at the source')}
          onPress={openAtSource}
        />
      )}
    </Row>
  );
}

const NO_JOB_MENU: readonly TriageJobMenuItem[] = [];

type PublicationReport = NonNullable<TriageDetailPanelNavigationV1['publication']>['published'];

function useTriageIssueJobChoice(linkSubjectKey: string, work: readonly IssueTaskWork[]) {
  const text = usePluginTranslation();
  const [jobPickerKey, setJobPickerKey] = React.useState<string | null>(null);
  const [jobChoice, setJobChoice] = React.useState<Readonly<{ entry: string; task: string }> | null>(null);
  const selectedWork = (jobChoice?.entry === linkSubjectKey
    ? work.find(({ address }) => triageEntryRowKey(address) === jobChoice.task)
    : undefined) ?? work[0];
  const chooseJob = text('plugins.triage.surface.detail.chooseJob', 'Choose a job');
  const jobPicker = work.length < 2 || selectedWork === undefined ? null : (
    <Menu testID="triage-choose-issue-job" trigger={selectedWork.jobTitle ?? selectedWork.title} triggerAppearance="control"
      triggerAccessibilityLabel={chooseJob}
      open={jobPickerKey === linkSubjectKey} onOpenChange={open => setJobPickerKey(open ? linkSubjectKey : null)}
      items={work.map(({ address, jobTitle, title }) => ({
        id: triageEntryRowKey(address), label: jobTitle ?? title, ...(jobTitle === undefined ? {} : { subtitle: title }),
      }))}
      onSelect={(task) => { setJobPickerKey(null); setJobChoice({ entry: linkSubjectKey, task }); }} />
  );
  return { selectedWork, jobPicker };
}

/** A qualified issue address can name authorized Tasks even when the tracker cannot supply its story. */
export function TriageIssueWorkWithoutTracker(props: Readonly<{
  entryRef: TriageEntryRefV1;
  fallback: React.ReactElement;
  recovery?: React.ReactNode;
  narrow?: boolean;
  onClose?: (() => void) | undefined;
}>): React.ReactElement {
  const context = useSurfaceContext();
  const text = usePluginTranslation();
  const links = useDetailTaskLinks({ entry: null, unavailableIssueRef: props.entryRef });
  const { selectedWork, jobPicker } = useTriageIssueJobChoice(triageEntryRowKey(props.entryRef), links.work);
  const sessionIds = React.useMemo(() => selectedWork?.sessionIds ?? [], [selectedWork]);
  const sessions = React.useMemo(() => sessionIds.map(sessionId => ({ sessionId })), [sessionIds]);
  const reads = useSessionStates(sessionIds, { includeActivity: true, includeWaitingAnswer: true }).sessions;
  const readableSessions = sessions.filter(({ sessionId }) => reads.get(sessionId)?.state != null);
  const liveSessionId = readableSessions[0]?.sessionId;
  const live = liveSessionId === undefined ? undefined : reads.get(liveSessionId);
  if (selectedWork === undefined) return props.fallback;
  const source = readTriageSourceDescriptorV1(context, props.entryRef.source, text)?.displayName;
  const events = readTriageActivitySessionEventsV1(readableSessions, reads, text);
  const returned = selectedWork.returned === null ? null : projectTaskReturnValue({
    returnAgent: sessionId => reads.get(sessionId)?.state?.agent,
  }, selectedWork.returned, undefined, []);
  return (
    <ScrollArea style={DETAIL_FILL_STYLE_V1}>
      <Stack gap="medium">
        <Stack gap="small">
        <Row justify="space-between" align="flex-start">
          <Heading>{selectedWork.title}</Heading>
          {props.onClose === undefined ? null : <IconButton icon={<Icon name="close" tone="secondary" />}
            accessibilityLabel={text('plugins.triage.surface.close', 'Close')} onPress={props.onClose} />}
        </Row>
        <Text tone="secondary" value={source === undefined ? text('plugins.triage.surface.detail.trackerUnavailableUnnamed', 'You can’t open this in its tracker')
          : text('plugins.triage.surface.detail.trackerUnavailable', 'You can’t open this in {source}', { source })} />
        {props.recovery}
        </Stack>
        <Row gap="small" align="center" wrap>
          {jobPicker}
          <Button title={text('plugins.triage.surface.actions.openTask', 'Open the Task')} variant="secondary" size="small"
            onPress={() => { void links.openTask(selectedWork.address); }} />
        </Row>
        <TriageCameBack returned={returned} narrow={props.narrow === true} whole />
        {liveSessionId === undefined || live === undefined ? null : <TriageAgentStep variant="card" live={live}
          liveSessionId={liveSessionId} sessions={readableSessions} hasMore={false}
          reviewEntry={{ kind: 'issue', id: createReviewCommentLinkedIssueIdV1(props.entryRef) }} />}
        {events.length === 0 ? null : <TriageActivityTimeline events={events} locale={context.locale} nowMs={Date.now()}
          accessibilityLabel={text('plugins.triage.surface.detail.tab.activity', 'Activity')} empty={null} />}
      </Stack>
    </ScrollArea>
  );
}

export function TriageDetailRegion(props: TriageDetailRegionProps): React.ReactElement {
  const context = useSurfaceContext();
  const hostApi = usePluginHostApi();
  const text = usePluginTranslation();
  // The ONE Triage consumer of a source disclosure, mounted for exactly as long
  // as this detail is: it binds the retained origin address and owns the single
  // revision-checked transaction the disclosed candidate becomes.
  const insertion = useTriageTierBEvidenceInsertion(props.originComposer);
  const sharedScope = usePluginUiEphemeralSharedScope();
  const row = props.row;
  const rowKey = triageEntryRowKey(row.entryRef);
  const [origin, setOrigin] = React.useState<TriageTaskOriginsV1 | null>(null);
  const { onOriginChange } = props;
  const reportOrigin = React.useCallback((next: TriageTaskOriginsV1 | null) => { setOrigin(next); onOriginChange?.(next); }, [onOriginChange]);
  const sessionSelection = props.sessionSelection;
  const selectedSessionId = sessionSelection.value;
  const tabSelection = props.tabSelection;
  const selectInlineSession = sessionSelection.onChange;
  const selectPanelSession = sessionSelection.onChange;
  const lookup = readTriageSourceDetailContributionV1(context, row.entryRef.source);

  // Which connection this row is showing, and the observation made through it,
  // read from the ONE owner both this region and a bulk selection's per-entry
  // payload consult (`ui/window/selectedObservation.ts`). A second reader here
  // is how a detail opens — or a bulk action attaches — an entry under a
  // connection the row is not showing.
  const selected = React.useMemo(
    () => readTriageSelectedObservationV1(row),
    [row],
  );
  const { sourceInstanceId: boundInstanceId, configurationRowId } = props.sourceBinding ?? {};
  const selection = React.useMemo(() => (
    selected === null
      ? null
      : { entryRef: row.entryRef, sourceInstanceId: selected.sourceInstanceId,
          ...(boundInstanceId === selected.sourceInstanceId ? { sourceInstanceRowId: configurationRowId } : {}) }
  ), [row.entryRef, selected, boundInstanceId, configurationRowId]);
  const observation = selected?.observation ?? null;
  const readFailure = observation === null ? row.observations.flatMap(candidate => (
    candidate.outcome.kind === 'unresolved' ? [candidate.outcome.failure] : []
  ))[0] : undefined;
  const primaryWriteKey = selected === null ? null : deriveTriageDetailMountInstanceKey(row.entryRef, selected.sourceInstanceId);
  const initialSourceChanges = React.useMemo<Readonly<{
    key: string | null; publishing: boolean; fromOverview?: boolean | undefined; published?: PublicationReport;
  }> & PublicationLaunch>(() => ({
    key: primaryWriteKey, open: false, publishing: false,
    ...(props.publicationLaunch === undefined ? {} : {
      ...props.publicationLaunch, publishing: props.publicationLaunch.open, fromOverview: true,
    }),
  }), [primaryWriteKey, props.publicationLaunch]);
  const [sourceChanges, setSourceChanges] = React.useState(initialSourceChanges);
  if (sourceChanges.key !== primaryWriteKey) setSourceChanges(initialSourceChanges);
  const sourceChangesOpen = sourceChanges.key === primaryWriteKey && sourceChanges.open;
  const actionsNavigation = React.useMemo<TriageDetailActionsNavigationV1>(() => ({
    open: () => { setSourceChanges(current => ({ ...current, key: primaryWriteKey, open: true })); },
    close: () => { setSourceChanges(({ published }) => ({ key: primaryWriteKey, open: false, publishing: false, published })); },
  }), [primaryWriteKey]);
  // The Review card on Overview opens the Publish step that another panel holds and shows what it published,
  // so the frame keeps both.
  const publishing = sourceChanges.key === primaryWriteKey && sourceChanges.publishing;
  const { fromOverview, published, initialCommentIds, initialReviewId, initialRoundOrdinal, initialVerdict } = sourceChanges;
  const publication = React.useMemo<NonNullable<TriageDetailPanelNavigationV1['publication']>>(() => ({
    open: publishing, fromOverview, published,
    ...(initialCommentIds === undefined ? {} : { initialCommentIds }),
    ...(initialReviewId === undefined ? {} : { initialReviewId }),
    ...(initialRoundOrdinal === undefined ? {} : { initialRoundOrdinal }),
    ...(initialVerdict === undefined ? {} : { initialVerdict }),
    onOpenChange: (next, change) => {
      setSourceChanges(({ open }) => ({ key: primaryWriteKey, open, publishing: next, ...change }));
    },
  }), [fromOverview, initialCommentIds, initialReviewId, initialRoundOrdinal, initialVerdict, primaryWriteKey, published, publishing]);
  const actionsPanelNavigation = React.useMemo<TriageDetailPanelNavigationV1>(() => ({
    panels: ['overview'], select: actionsNavigation.close, publication,
  }), [actionsNavigation, publication]);
  const [primaryWriteRecord, setPrimaryWriteRecord] = React.useState<Readonly<{
    key: string | null; value: TriageDetailPrimaryWriteV1 | null;
  }> | null>(null);
  const sourcePrimaryWrite = primaryWriteRecord?.key === primaryWriteKey ? primaryWriteRecord.value : null;
  const offerPrimaryWrite = React.useCallback((value: TriageDetailPrimaryWriteV1 | null) => {
    setPrimaryWriteRecord((current) => value === null && current?.key !== primaryWriteKey
      ? current : { key: primaryWriteKey, value });
  }, [primaryWriteKey]);
  // The change request's live status for the header's facts, kept per mounted connection like the write it sits beside.
  const [statusRecord, setStatusRecord] = React.useState<Readonly<{
    key: string | null; value: TriageDetailStatusOfferV1 | null;
  }> | null>(null);
  const sourceStatus = statusRecord?.key === primaryWriteKey ? statusRecord.value : null;
  const offerStatus = React.useCallback((value: TriageDetailStatusOfferV1 | null) => {
    setStatusRecord((current) => value === null && current?.key !== primaryWriteKey
      ? current : { key: primaryWriteKey, value });
  }, [primaryWriteKey]);
  const [commentOffer, setCommentOffer] = React.useState<Readonly<{
    key: string | null; offer: TriageIssueCommentOfferV1 | null;
  }> | null>(null);
  const offerIssueComment = React.useCallback((offer: TriageIssueCommentOfferV1 | null) => {
    setCommentOffer(current => offer === null && current?.key !== primaryWriteKey ? current : { key: primaryWriteKey, offer });
  }, [primaryWriteKey]);
  const evidenceDisclosure = React.useMemo(() => ({ ...insertion, panelActions: props.sourcePanelActions, offerIssueComment,
    primaryWrite: { value: sourcePrimaryWrite, offer: offerPrimaryWrite, offerStatus },
  }), [insertion, offerIssueComment, offerPrimaryWrite, offerStatus, props.sourcePanelActions, sourcePrimaryWrite]);

  const taskWrite = useTriageTaskWriteState(row.entryRef);
  const displayedRow = React.useMemo(() => projectTriageTaskWriteRow(row, taskWrite, context.accountScope?.accountId),
    [row, taskWrite.pending, taskWrite.confirmed, context.accountScope?.accountId]);
  // Action visibility follows the last settled facts so preparing an action cannot unmount its own control.
  const settledRow = taskWrite.pending === null ? displayedRow : projectTriageTaskWriteRow(row, { ...taskWrite, pending: null }, context.accountScope?.accountId);
  const localTaskEdition = isInternalTaskReferenceV1(row.entryRef)
    ? readTriageTaskWriteEdition(taskWrite, selection?.sourceInstanceId) : null;
  const observedDetail = useTriageEntryDetail(
    props.lastKnown === true || selection === null || observation === null ? null
      : { selection, observation, ...(props.exactRead?.detailData === undefined ? {} : { detailData: props.exactRead.detailData }) },
    props.refreshGeneration,
    localTaskEdition === null ? null : { baseVersion: localTaskEdition.baseVersion, version: localTaskEdition.answer.version },
  );
  const exactReadFailure = props.exactReadFailure === undefined ? undefined
    : { kind: 'unreachable' as const, ...props.exactReadFailure, retry: props.completePostMutation };
  const retainDetail = exactReadFailure?.stale === true && observedDetail?.kind === 'ready';
  const detail = exactReadFailure !== undefined
    ? retainDetail ? observedDetail : exactReadFailure
    : props.lastKnown === true ? null
    : props.exactRead === null ? { kind: 'reading' as const } : observedDetail;
  const linkedSessions = detail?.kind === 'ready' ? detail.linkedSessions : EMPTY_SESSIONS;
  const linkedSessionsHasMore = detail?.kind === 'ready'
    ? detail.linkedSessionsNextCursor !== undefined
    : false;
  const sourceDescriptor = props.lastKnown === true ? null : readTriageSourceDescriptorV1(context, row.entryRef.source, text);
  const sourceSetup = detail?.kind === 'unavailable' && sourceDescriptor !== null
    ? createTriageConfigureSourceOfferV1(row.entryRef.source.pluginId, sourceDescriptor) : undefined;
  const manageUnavailableSource = sourceSetup === undefined ? props.manageSources : async () => {
    try { await hostApi.openSurface(sourceSetup.destination); }
    catch (error: unknown) { await presentTriageMountedUiActionFailure(hostApi, error, text); }
  };
  // The header's change facts read the source's own live status offer, the value its write carries: never a second read.
  const detailSourceStatus = sourceStatus?.kind === 'detail' ? sourceStatus : undefined;
  const pullRequestStatus = sourceStatus?.kind === 'current' || sourceStatus?.kind === 'stale' ? sourceStatus.value : null;
  // A source need not offer live PR status. Only the detail's own pending read, or the source saying its status read is
  // still out, holds these cells open; "not available" only once that read settled without the fact (N28).
  const statusReading = sourceStatus?.kind === 'reading' || (sourceStatus === null && detail?.kind === 'reading');
  // The source's page arrives after the detail around it; until it speaks, an unknown fact is only not known yet.
  const statusOffered = sourceStatus !== null;
  const detailFailed = (exactReadFailure !== undefined && !retainDetail) || readFailure !== undefined || detail?.kind === 'unreachable'
    || detail?.kind === 'refused' || detail?.kind === 'unavailable';
  const header = React.useMemo(() => projectTriageDetailHeaderV1({
    row: displayedRow,
    lanes: props.lanes,
    connectionLabel: props.connectionLabel,
    sourceDescriptor,
    linkedSessions,
    linkedSessionsHasMore,
    pullRequestStatus,
    sourceStatus: detailSourceStatus,
    statusOffered,
    pullRequestStatusReading: statusReading,
    pullRequestDetailFailed: detailFailed,
    taskList: props.taskInventory?.list,
    text,
  }), [detailFailed, detailSourceStatus, linkedSessions, linkedSessionsHasMore, props.connectionLabel, props.lanes, props.taskInventory?.list, pullRequestStatus, displayedRow, sourceDescriptor, statusOffered, statusReading, text]);

  const completePostMutation = props.completePostMutation;
  const onTaskGraphChanged = props.onTaskGraphChanged;
  const refreshTask = React.useCallback(async () => { await Promise.all([completePostMutation(), onTaskGraphChanged?.()]); },
    [completePostMutation, onTaskGraphChanged]);
  const refreshLinkedSessions = detail?.kind === 'ready' ? detail.refreshLinkedSessions : undefined;
  const rereadLinkedSessions = React.useCallback(() => { refreshLinkedSessions?.(); }, [refreshLinkedSessions]);

  /**
   * The header's action controls, and the one press path they lead to.
   *
   * This mount is the point of the whole unit: the controls, the start
   * controller and the orchestrator behind them all existed and nothing rendered
   * them, so the product's headline feature had never been pressable. It lives
   * here because this is the one component that holds both halves — the shell
   * supplies the selection-derived target, and only this component has read the
   * source's declared descriptor and its admitted operation roles.
   *
   * The controls are absent until the entry's workflow subject and a present
   * observation are both known. Offering actions before the descriptor
   * answers would flash a control set chosen for the wrong subject, and a start
   * needs the display facts the link freezes from that observation.
   */
  const prepareReviewWorkspaceOperation = readTriageSourcePrepareReviewWorkspaceOperationV1(
    context,
    row.entryRef.source,
  );
  const display = React.useMemo(() => (
    observation === null
      ? null
      : projectTriageEntrySessionLinkDisplay(observation)
  ), [observation]);
  const workflowSubject = header.workflowSubject;
  const subjectRuns = detail?.kind === 'ready' && (workflowSubject === 'issue' || workflowSubject === 'pullRequest')
    ? <WorkflowRunsForSubject subject={row.entryRef}
        start={observation && selection ? { sourceInstanceId: selection.sourceInstanceId,
          sourceInstanceRowId: selection.sourceInstanceRowId, lastKnownLocator: observation.locator } : undefined} /> : null;
  const snapshot = readTriageSelectedObservationV1(settledRow)?.observation.snapshot;
  const { fields: taskFields, version: taskVersion } = projectTriageTaskWriteFields(taskWrite, selected?.sourceInstanceId ?? '',
    props.exactRead?.taskVersion, props.exactRead?.taskFields);
  const job = useTriageJob({ entryRef: isInternalTaskReferenceV1(row.entryRef) ? row.entryRef : null,
    inventory: props.taskInventory,
    ...(props.trackerDestination === undefined ? {} : { trackerDestination: props.trackerDestination }) });
  // The opened Task is the whole job, and its tracker made an issue of it.
  const jobRoot = job.parent === null ? job.model?.root : undefined;
  const trackedJob = jobRoot?.outsideRef !== undefined && jobRoot.outsideRef.source.pluginId === job.tracker?.pluginId ? jobRoot : undefined;
  const trackedJobRef = trackedJob?.outsideRef;
  const trackedJobRefs = React.useMemo(() => trackedJobRef === undefined ? undefined : [trackedJobRef], [trackedJobRef]);
  const taskAccess = job.task?.access;
  const taskSubject = job.task?.outsideRef;
  const sharedIssue = taskAccess !== undefined && taskAccess !== 'owner' && taskSubject?.kindId === 'issue' ? taskSubject : undefined;
  const prepareJobAccept = React.useRef<TriageJobEditing['prepareOwnAccept']>(undefined);
  const prepareAccept = (signal: AbortSignal) => {
    const piece = job.job?.pieces.find(({ key }) => key === job.key);
    const yes = job.job !== null && piece !== undefined ? readTriageJobYes(text, job.job, piece) : undefined;
    return prepareJobAccept.current?.(yes, signal);
  };
  const locator = observation?.locator;
  // Which tabs this entry's kind declares, joined with its linked fix PR's
  // (r0.42). The link is owned by `useTriageFixPullRequests`; an issue or error
  // group retains the linked PR's declared tabs even while its mount is unavailable.
  const declaredKind = sourceDescriptor?.kinds.find((kind) => kind.id === row.entryRef.kindId);
  const trackerUnavailable = !isInternalTaskReferenceV1(row.entryRef)
    && isOutsideTaskSubjectV1(workflowSubject ?? declaredKind?.workflowSubject)
    && isTriageTrackerAccessRefusedV1(readFailure);
  const taskLinks = useDetailTaskLinks({
    entry: trackerUnavailable || observation === null || isInternalTaskReferenceV1(row.entryRef) ? null
      : { entryRef: row.entryRef, locator: observation.locator, workflowSubject },
    hasLinkedSession: detail?.kind === 'ready' && header.linkedSessions.length > 0,
    pullRequestMerged: props.exactRead != null && props.lastKnown !== true && header.pullRequestFacts?.merge.kind === 'merged',
  });
  // One Task of this issue that somebody works on, or that waits to be looked at: its work leads the page instead of Fix.
  const workedSession = useLinkedSessionOpen();
  const linkSubjectKey = triageEntryRowKey(row.entryRef);
  const [choosingTaskKey, setChoosingTaskKey] = React.useState<string | null>(null);
  const { selectedWork, jobPicker } = useTriageIssueJobChoice(linkSubjectKey, taskLinks.work);
  const scopedWork = taskLinks.work.length > 1 ? selectedWork : undefined;
  const blockingTask = taskLinks.fixBlock === null || taskLinks.fixBlock.reason === 'task_choices' ? null : taskLinks.fixBlock.task;
  const workedTask = scopedWork !== undefined && blockingTask !== null
    && triageEntryRowKey(scopedWork.address) !== triageEntryRowKey(blockingTask.address) ? null : blockingTask;
  const canLinkTask = workflowSubject === 'issue' && observation?.locator.webUrl !== undefined && !isInternalTaskReferenceV1(row.entryRef);
  const linkedTasksStep = !canLinkTask ? null : (
    <TriageLinkedTasks key={linkSubjectKey} links={taskLinks} accountScope={context.accountScope} choosing={choosingTaskKey === linkSubjectKey}
      onChoosingChange={(choosing) => setChoosingTaskKey(choosing ? linkSubjectKey : null)} />
  );
  const fixDisplay = React.useMemo(() => (
    snapshot === undefined ? null : { title: snapshot.title, scopeLabel: snapshot.scopeLabel }
  ), [snapshot]);
  const fixPullRequest = useTriageDetailFixPullRequest({
    context,
    row,
    rows: props.rows,
    workflowSubject,
    display: fixDisplay,
    instance: detail?.kind === 'ready' ? detail.input.instance
      : detail?.kind === 'reading' && props.exactRead != null ? props.admittedInstance : undefined,
    refreshGeneration: props.refreshGeneration,
    demandFixMount: tabSelection.value !== 'overview'
      && tabSelection.value !== 'activity'
      && tabSelection.value !== 'session',
  });
  const fixState = fixPullRequest.state;
  const fixRetry = fixState?.kind === 'reading' ? null : fixState?.retry ?? null;
  const reportFixRetry = props.onFixPullRequestsRetryChange;
  React.useLayoutEffect(() => {
    reportFixRetry?.(fixRetry);
    return () => reportFixRetry?.(null);
  }, [fixRetry, reportFixRetry]);
  const fixTabs = fixPullRequest.detailTabs;
  const fixFacts = fixPullRequest.facts;
  const entryFacts = snapshot?.facts;
  const composition = React.useMemo(() => planTriageDetailTabsV1({
    workflowSubject,
    entryTabs: declaredKind?.detailTabs,
    ...(entryFacts === undefined ? {} : { entryFacts }),
    fixPullRequest: fixTabs === undefined ? null : { detailTabs: fixTabs, ...(fixFacts === undefined ? {} : { facts: fixFacts }) },
  }), [declaredKind, entryFacts, fixFacts, fixTabs, workflowSubject]);
  // The fix's checks, as its source sums them for the Checks tab: said again beside the Fix chapter's name (lab c8).
  const fixChecksSummary = composition.kind !== 'tabs' ? undefined
    : composition.tabs.find((tab) => tab.kind === 'shared' && tab.id === 'checks' && tab.from === 'fixPullRequest')?.summary;
  // One public Session read feeds the permission card, agent step and mounted
  // command titles. Only changed titles propagate back into the shell's commands.
  const taskDetailData = detail?.kind === 'ready' && isInternalTaskReferenceV1(row.entryRef) ? detail.input.detailData : undefined;
  const taskReview = React.useMemo(() => readInternalTaskDetailDataV1(taskDetailData), [taskDetailData]);
  const phaseReturn = job.parent === null || job.model === null ? undefined : selectTriagePhaseTopReturn(job.model);
  const ownMerge = taskReview?.state === 'ready_for_review' && taskReview.acceptance?.pullRequest === 'open'
    ? taskReview.acceptance : undefined;
  const phaseMerge = phaseReturn?.acceptance?.pullRequest === 'open' ? phaseReturn.acceptance : undefined;
  const { mergeFailure } = useTaskPageMerge(row.entryRef,
    taskReview === null || props.lastKnown === true || props.taskInventory?.failed === true
      || (ownMerge !== undefined && taskReview.access === 'view') ? undefined : job.lastRead,
    ownMerge === undefined ? phaseReturn?.ref : row.entryRef, (ownMerge ?? phaseMerge)?.returnVersion, props.rows);
  const claimedSessionId = readTodoClaimedSessionIdV1(taskReview?.claim);
  const hasEarlierWork = taskReview?.hasEarlierWork;
  const savedJobLeadSessionId = taskReview?.savedJobLeadSessionId;
  const workSessions = React.useMemo<readonly TriageLinkedSessionProjectionV1[]>(() => {
    if (scopedWork === undefined) return header.linkedSessions;
    return scopedWork.sessionIds.map(sessionId => header.linkedSessions.find(session => session.sessionId === sessionId)
      ?? { sessionId });
  }, [header.linkedSessions, scopedWork]);
  const linkedSessionIds = React.useMemo(() => workSessions.map((session) => session.sessionId), [workSessions]);
  const statusSessionIds = React.useMemo(() =>
    selectTodoStatusSessionsV1(claimedSessionId, () => linkedSessionIds, hasEarlierWork, savedJobLeadSessionId),
  [claimedSessionId, linkedSessionIds, hasEarlierWork, savedJobLeadSessionId]);
  const liveSessionId = statusSessionIds[0] ?? null;
  const canFollowUnlinkedWorker = taskLinks.fixBlock !== null && taskLinks.fixBlock.reason !== 'task_choices'
    && taskLinks.fixBlock.archivedTakeEligible !== false;
  const holder = workedTask?.claim?.attemptBinding.sessionId;
  const workedTaskSessionId = holder !== undefined && (canFollowUnlinkedWorker || linkedSessionIds.includes(holder))
    ? holder : undefined;
  const refreshedWorkedSessionLinks = React.useRef(new Set<string>());
  React.useEffect(() => {
    if (refreshLinkedSessions === undefined || workedTaskSessionId === undefined) return;
    const key = JSON.stringify([linkSubjectKey, workedTaskSessionId]);
    if (refreshedWorkedSessionLinks.current.has(key) || linkedSessionIds.includes(workedTaskSessionId)) return;
    // The start writes the link before taking the Task. A link outside this page still gets just one reread.
    refreshedWorkedSessionLinks.current.add(key);
    rereadLinkedSessions();
  }, [linkSubjectKey, linkedSessionIds, refreshLinkedSessions, rereadLinkedSessions, workedTaskSessionId]);
  const tookOnNote = !canFollowUnlinkedWorker || workedTask?.ownership !== 'own' || snapshot?.assigneeLabel !== null || header.sourceLabel === null ? undefined
    : text('plugins.triage.surface.detail.agent.tookOn', 'You took this on in Happier. In {source} nobody has it.', { source: header.sourceLabel });
  const sessionReadIds = React.useMemo(() => {
    const added = [liveSessionId, workedTaskSessionId].filter((id): id is string =>
      id != null && !linkedSessionIds.includes(id));
    return added.length === 0 ? linkedSessionIds : [...new Set([...linkedSessionIds, ...added])];
  }, [linkedSessionIds, liveSessionId, workedTaskSessionId]);
  const claimedRunId = taskReview?.claim?.attemptBinding.runId;
  const taskClaimRunIdsBySession = React.useMemo(() =>
    claimedSessionId === undefined || claimedRunId === undefined ? undefined : new Map([[claimedSessionId, [claimedRunId]]]),
  [claimedSessionId, claimedRunId]);
  const linkedSessionStates = useSessionStates(sessionReadIds, {
    taskClaimRunIdsBySession,
    includeActivity: tabSelection.value === 'activity',
    includeArchivedStop: isInternalTaskReferenceV1(row.entryRef) ? true : undefined,
    includeWaitingAnswer: true,
  }).sessions;
  const workerState = workedTaskSessionId === undefined ? undefined : linkedSessionStates.get(workedTaskSessionId);
  const archivedTake = taskLinks.fixBlock?.reason === 'task_claimed'
    && taskLinks.fixBlock.archivedTakeEligible !== false && workedTask?.ownership === 'own'
    && workedTask.claim !== undefined && workedTask.version !== undefined
    && workerState?.status === 'ready' && workerState.state?.lifecycle === 'archived'
    ? { task: { taskId: workedTask.address.entryId, ownerAccountId: workedTask.ownerAccountId },
      expectedVersion: workedTask.version, replaceAttempt: workedTask.claim.attemptBinding }
    : undefined;
  const fixBlock = archivedTake === undefined ? taskLinks.fixBlock : null;
  const sendFixBlock = blockingTask !== null && workedTask === null
    ? { reason: 'task_choices' as const, tasks: taskLinks.work }
    : fixBlock;
  const canOpenWorkedTask = workedTask !== null && archivedTake === undefined;
  const workedSessionId = canOpenWorkedTask
    ? workedTaskSessionId ?? (canFollowUnlinkedWorker ? liveSessionId : null) : null;
  const worked = !canOpenWorkedTask ? undefined : workedSessionId === null
    ? { title: text('plugins.triage.surface.actions.openTask', 'Open the Task'), busy: false,
      open: () => { void taskLinks.openTask(workedTask.address); } }
    : { title: text('plugins.triage.surface.actions.openSession', 'Open Session'), busy: workedSession.busySessionId !== null,
      open: () => { void workedSession.open(workedSessionId); } };
  const liveSession = linkedSessionStates.get(liveSessionId ?? '') ?? { status: 'unavailable' as const, state: null };
  const issueWorkerId = workflowSubject === 'issue' ? workedSessionId : null;
  const issueWorker = issueWorkerId === null ? undefined : linkedSessionStates.get(issueWorkerId);
  // Whose work the story shows: whoever has the Task now, otherwise its last worker. A former worker names the work and
  // leads to its chat; only the present one says how the Task is going.
  const workSessionId = liveSessionId ?? [taskReview?.assignedAgent?.sessionId, taskReview?.earlierResult?.by.sessionId, ...linkedSessionIds]
    .find(sessionId => sessionId !== undefined && linkedSessionIds.includes(sessionId));
  const workSession = linkedSessionStates.get(workSessionId ?? '') ?? liveSession;
  // During the initial Task read, the list can still name the assigned agent.
  const listedAgent = taskDetailData === undefined && detail?.kind === 'reading' && isInternalTaskReferenceV1(row.entryRef) ? props.listedAgent : undefined;
  const startedTaskGroup = React.useMemo(() => {
    if (taskReview?.state !== 'started' || claimedSessionId === undefined || liveSession.state === null) return null;
    return readTriageStartedTaskGroup(selectAgentState(liveSession.state), snapshot?.taskReadiness);
  }, [taskReview?.state, claimedSessionId, liveSession.state, snapshot?.taskReadiness]);
  const returnedSessionId = taskReview?.state === 'ready_for_review' ? workSessionId : undefined;
  const pause = taskReview?.pause;
  const pauseActor = pause?.limitReached === true ? undefined : pause?.by;
  const pausePersonId = pauseActor?.kind === 'person' ? pauseActor.accountId : undefined;
  const acceptedBy = taskReview?.acceptance?.by;
  const acceptedPersonId = acceptedBy?.kind === 'person' && acceptedBy.accountId !== context.accountScope?.accountId ? acceptedBy.accountId : undefined;
  const namedPersonIds = [pausePersonId, acceptedPersonId].filter((id): id is string => id !== undefined);
  const pauseSelfName = useTriageSelfAssigneeLabel(context.accountScope?.accountId);
  const pauseDirectory = useTriageAssigneeDirectory({
    scope: context.accountScope, happier: namedPersonIds.length > 0,
    ...(namedPersonIds.length === 0 ? {} : { assignedIds: namedPersonIds }),
  });
  const pauseNames = useTriageAssigneeNames(pauseSelfName, pauseDirectory);
  const pauseByName = pausePersonId !== undefined ? pauseNames?.get(pausePersonId)
    : pauseActor?.kind === 'session' ? linkedSessionStates.get(pauseActor.sessionId)?.state?.agent?.displayName : undefined;
  const acceptedByName = acceptedPersonId !== undefined ? pauseNames?.get(acceptedPersonId)
    : acceptedBy?.kind === 'session' ? linkedSessionStates.get(acceptedBy.sessionId)?.state?.agent?.displayName : undefined;
  const taskStartBlock = readInternalTaskStartBlockV1(snapshot?.taskReadiness);
  const waitingToStart = taskStartBlock !== undefined && taskStartBlock !== 'on_hold';
  const count = useTriagePluralCount();
  const waitingLabel = waitingToStart ? readTriageTaskWaitLabelV1(snapshot?.taskReadiness, text, count) : undefined;
  const startDisabledReason = taskStartBlock === 'on_hold'
    ? text('plugins.triage.tasks.hold.startDisabled', 'New work is paused') : waitingLabel;
  const [pausedHereKey, setPausedHereKey] = React.useState<string | null>(null);
  const ownedTaskProject = readTriageOwnedTaskProjectV1(row.entryRef, taskReview, context.accountScope?.accountId);
  const ownsTask = ownedTaskProject !== undefined;
  const canWriteTask = ownsTask || taskReview?.access === 'edit' || taskReview?.access === 'admin';
  const canStartEntryWork = !isInternalTaskReferenceV1(row.entryRef) || canWriteTask;
  const canAllowTask = canWriteTask && (pause?.taskId === row.entryRef.entryId || ownsTask
    || taskReview?.pauseAccess === 'edit' || taskReview?.pauseAccess === 'admin');
  const terminalTask = snapshot?.state.presentation === 'resolved' || snapshot?.state.presentation === 'closed'
    || (snapshot?.taskReadiness?.ready === false && snapshot.taskReadiness.reason === 'task_terminal');
  const settleJobDeletion = React.useRef<TriageJobEditing['settleDeletion']>(undefined);
  const taskLeadNotice = useTriageTaskLeadNotice(rowKey);
  const taskPause = useTriageTaskPause({
    before: async () => settleJobDeletion.current?.(),
    entryRef: row.entryRef, taskId: pause?.taskId ?? row.entryRef.entryId,
    ...(snapshot?.version === undefined ? {} : { version: snapshot.version }),
    onApplied: result => { void taskLeadNotice.onApplied(result); return refreshTask(); },
  });
  const openingDelete = React.useRef<AbortController | null>(null);
  const [deleteOpening, setDeleteOpening] = React.useState(false);
  const visible = usePluginSurfaceVisible();
  React.useLayoutEffect(() => {
    setDeleteOpening(false);
    return () => {
      openingDelete.current?.abort();
      openingDelete.current = null;
    };
  }, [rowKey, context.accountScope?.accountId, context.accountScope?.serverId, visible]);
  const stepBackForDelete = async () => {
    const { accountScope } = context;
    const { lastRead, key, path } = job;
    if (openingDelete.current !== null || !visible || accountScope == null || lastRead === undefined || key === null) return;
    const read = lastRead.todos.find(task => jobInventoryTaskKey(task, lastRead.scope.accountId) === key);
    const parent = path.at(-1)?.ref ?? null;
    // An unreadable parent is not the Tasks list.
    if (read === undefined || (read.parentId !== undefined && parent?.entryId !== read.parentId)) return;
    const attempt = new AbortController();
    openingDelete.current = attempt;
    setDeleteOpening(true);
    let discard: (() => void) | null = null;
    try {
      if (await settleJobDeletion.current?.(read.title) === false || attempt.signal.aborted) return;
      discard = stageTriageOwnTaskDelete(sharedScope, { account: accountScope, task: row.entryRef, parent, title: read.title });
      if (discard === null) return;
      const result = await (parent === null ? openTriageTasksList(hostApi, row.entryRef) : openTriageLinkedEntry(hostApi, parent));
      if (result.kind !== 'opened') discard();
      if (result.kind === 'refused') {
        void presentTriageMountedUiActionFailure(hostApi, result.reason === 'unavailable' ? result.error : result, text);
      }
    } catch (error) {
      discard?.();
      void presentTriageMountedUiActionFailure(hostApi, error, text);
    } finally {
      if (openingDelete.current === attempt) {
        openingDelete.current = null;
        setDeleteOpening(false);
      }
    }
  };
  const allowControl = {
    action: taskPause.action, disabled: taskPause.busy,
    controller: {
      prepare: ({ signal }: Readonly<{ signal: AbortSignal }>) => taskPause.prepare({ hold: null }, signal),
      onSettled: taskPause.onSettled,
    },
  };
  const pauseContent = taskReview === null ? undefined : (workingInside: number) => (
    <>
      {pause === undefined ? null
        : <TriageTaskPauseBanner at={pause.at} working={workingInside} limitReached={pause.limitReached === true}
          {...(pauseByName == null ? {} : { byName: pauseByName })}
          {...(pause.reason === undefined ? {} : { reason: pause.reason })}
          {...(pause.taskId === row.entryRef.entryId ? {} : { inheritedFrom: pause.title ?? null })}
          {...(pausePersonId !== undefined && pausePersonId === context.accountScope?.accountId && pause.taskId === row.entryRef.entryId ? { onSayWhy: async (reason: string) =>
            await taskPause.apply({ hold: { reason } }) === null } : {})}
          {...(canAllowTask ? { allow: allowControl } : {})} />}
      {pause !== undefined && pausedHereKey === rowKey && taskReview.access === 'owner' ? <TriageTaskPauseShareHint
        unfinishedDescendantIds={props.taskInventory?.failed || props.taskInventory?.list === undefined ? undefined : job.unfinishedDescendantIds} /> : null}
      {taskLeadNotice.failure === null ? null : <TriageTaskLeadNotice failure={taskLeadNotice.failure}
        leadName={linkedSessionStates.get(taskLeadNotice.failure.leadSessionId)?.state?.title?.trim()} busy={taskLeadNotice.busy} />}
      <TaskWriteNotice result={taskPause.failure} />
    </>
  );
  const claimRelease = claimedSessionId === undefined || taskReview?.claim === undefined ? null
    : readTriageTaskClaimReleaseV1(taskReview.claim, row.entryRef.entryId, linkedSessionStates.get(claimedSessionId)?.state?.taskClaimFacts)?.reason ?? null;
  const activeClaim = claimedSessionId !== undefined && claimRelease === null ? taskReview?.claim?.attemptBinding : undefined;
  const assignedSessionId = taskReview?.assignedAgent?.sessionId;
  const questionSessionId = claimedSessionId !== undefined
    ? activeClaim?.sessionId ?? null
    : assignedSessionId !== undefined && statusSessionIds.includes(assignedSessionId) ? assignedSessionId : liveSessionId;
  // Who a new worker takes the Task from: the one that has it, or the one whose result waits for a decision.
  const handoverAttempt = taskReview?.claim?.attemptBinding
    ?? (taskReview?.state === 'ready_for_review' ? taskReview.earlierResult?.by : undefined);
  const handover = handoverAttempt === undefined || snapshot === undefined ? undefined : {
    attempt: handoverAttempt, released: claimRelease !== null,
    original: props.exactRead?.taskFields ?? { title: snapshot.title, body: taskReview?.notes },
    earlier: taskReview?.earlierResult,
    links: taskReview?.links ?? [],
  };
  // Somebody has begun: what comes next is known once the Task is read, and it's seldom another Start.
  const startedStillReading = isInternalTaskReferenceV1(row.entryRef) && detail?.kind === 'reading'
    && snapshot?.state.presentation === 'active' && snapshot.state.stage === 'started';
  const assignedAgent = taskReview?.assignedAgent === undefined ? listedAgent?.displayName
    : linkedSessionStates.get(taskReview.assignedAgent.sessionId ?? '')?.state?.agent?.displayName ?? text('plugins.triage.surface.column.agent', 'Agent');
  const assignedAgentBrand = (linkedSessionStates.get(assignedSessionId ?? '')?.state?.agent ?? listedAgent)?.brand?.pluginId;
  const agentAtWork = activeClaim !== undefined && startedTaskGroup !== null
    ? startedTaskGroup === 'working' || startedTaskGroup === 'needs_you'
    : activeClaim !== undefined
      || statusSessionIds.some((sessionId) => {
      const state = linkedSessionStates.get(sessionId)?.state;
      const status = state == null ? null : describeTriageAgentStatusV1(state);
      return status !== null && ['working', 'permission', 'action', 'input'].includes(status.kind);
    });
  const liveState = liveSession.state;
  const titledLinkedSessions = React.useMemo(() => workSessions.flatMap(session => {
    const read = linkedSessionStates.get(session.sessionId);
    if (scopedWork !== undefined && read?.state == null) return [];
    return [{ ...session, displayTitle: readTriageSessionTitle(read, text) }];
  }), [workSessions, linkedSessionStates, scopedWork, text]);
  const reviewEntry = React.useMemo(() => (
    workflowSubject === 'pullRequest'
      ? { kind: 'pullRequest' as const, ...(locator?.webUrl === undefined ? {} : { url: locator.webUrl }) }
      : { kind: 'issue' as const, id: createReviewCommentLinkedIssueIdV1(row.entryRef) }
  ), [locator, row.entryRef, workflowSubject]);
  // The Activity's Happier half (lab c7): the linked Sessions' latest activity as events, then the live agent card and
  // the source's "Next:", handed to the one Activity owner so they sit in the stream before the source's composer.
  const activitySessionEvents = React.useMemo(
    () => readTriageActivitySessionEventsV1(workSessions, linkedSessionStates, text),
    [workSessions, linkedSessionStates, text],
  );
  const agentNeedsReader = liveState !== null && liveState.workStatus.bucket === 'needs_you';
  const activityNext = readTriageActivityNextV1(sourcePrimaryWrite, agentNeedsReader);
  const refreshGeneration = props.refreshGeneration ?? 0;
  // The rail says what the agent is doing before its card (lab c7 "Codex is waiting for you"), in the card's own words.
  const liveAgentStatus = liveSession.state === null ? null : describeTriageAgentStatusV1(liveSession.state);
  const activityTailHeading = liveSession.state?.agent === undefined || liveAgentStatus === null ? undefined
    : text('plugins.triage.surface.detail.activity.agentState', '{agent} · {state}', {
      agent: liveSession.state.agent.displayName,
      state: text(liveAgentStatus.labelKey, liveAgentStatus.label, liveAgentStatus.labelParams),
    });
  const admittedReview = detail?.kind === 'ready' ? detail.input.admittedReview : undefined;
  const reviewId = admittedReview?.reviewId;
  const activityAgent = React.useMemo(() => ({
    events: activitySessionEvents,
    refreshGeneration,
    tail: liveSessionId === null || workSessions.length === 0 ? null : (
      <TriageAgentStep
        onSelectSession={selectInlineSession}
        variant="card"
        liveSessionId={liveSessionId}
        sessions={workSessions}
        hasMore={false}
        live={liveSession}
        reviewEntry={reviewEntry} reviewId={reviewId}
      />
    ),
    next: activityNext === null ? null : <TriageActivityNext sentence={activityNext} text={text} />,
    ...(activityTailHeading === undefined ? {} : { tailHeading: activityTailHeading }),
  }), [activityNext, activityTailHeading, activitySessionEvents, workSessions, liveSession, liveSessionId, refreshGeneration, reviewEntry, reviewId, selectInlineSession, text]);
  const companionInput = detail?.kind === 'ready' && header.linkedSessions.length > 0
    ? buildTriageEntryDetailLaunchInput({
        entryRef: detail.input.observation.entryRef,
        sourceInstance: detail.input.instance.instance,
      })
    : undefined;
  const admittedSurface = lookup.kind === 'admitted' ? lookup.surface : null;
  const entryMount = React.useMemo<TriageDetailSourceMountV1 | null>(() => (
    detail?.kind === 'ready' && admittedSurface !== null
      ? {
          surface: admittedSurface,
          input: detail.input,
          instanceKey: deriveTriageDetailMountInstanceKey(row.entryRef, detail.input.instance.instance.sourceInstanceId),
        }
      : null
  ), [admittedSurface, detail, row.entryRef]);
  // The same Review of the commit shown that the header's lead reads.
  const observedHead = snapshot?.reviewRevision?.headSha;
  const shownReview = React.useMemo(() => admittedReview === undefined ? undefined
    : { ...admittedReview, ...(observedHead === undefined ? {} : { observedHead }) }, [admittedReview, observedHead]);
  const currentReview = useShownReviewFactsV1(workflowSubject === 'pullRequest' ? shownReview : undefined).current;
  const viewerAccountId = context.accountScope?.accountId;
  const { state: fixLinks, primarySnapshot, primaryUrl } = fixPullRequest;
  const taskReturns = taskLinks.returns;
  const pullRequestUrl = locator?.webUrl;
  const reviewTask = workflowSubject === 'pullRequest' && pullRequestUrl !== undefined
    ? selectTriageTaskReturnForPullRequest(taskReturns, pullRequestUrl, observedHead)?.task : undefined;
  const issueEndings = detail?.kind === 'ready' ? taskLinks.issueEndings : undefined;
  const delivery = React.useMemo(() => projectTriageDeliveryFacts({
    header, readFailed: detailFailed, fixes: fixLinks,
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(pullRequestUrl === undefined ? {} : { pullRequestUrl }),
    ...(primarySnapshot === undefined ? {} : { primaryFixSnapshot: primarySnapshot }),
    ...(primaryUrl === undefined ? {} : { primaryFixUrl: primaryUrl }),
    taskReturns, ...(issueEndings === undefined ? {} : { issueEndings }),
    ...(scopedWork === undefined ? {} : { selectedTaskReturn: scopedWork.returned }),
    returnAgent: (sessionId) => linkedSessionStates.get(sessionId)?.state?.agent,
    ...(sourceStatus === null ? {} : { statusOfferKind: sourceStatus.kind }),
    ...(currentReview === undefined ? {} : { happierReview: { ...currentReview, ...(viewerAccountId === undefined ? {} : { viewerAccountId }) } }),
  }), [currentReview, detailFailed, fixLinks, header, linkedSessionStates, primarySnapshot, primaryUrl, pullRequestUrl, snapshot, sourceStatus,
    taskReturns, issueEndings, scopedWork, viewerAccountId]);
  const sourceCompletionDraft = delivery.sourceCompletionDraft ?? (delivery.sourceCompletionFixUrl === undefined ? undefined
    : text('plugins.triage.stands.fixedIn', 'Fixed in {url}.', { url: delivery.sourceCompletionFixUrl }));
  const fixPullRequestStep = fixPullRequest.state === null ? null : (
    <TriageFixPullRequests state={fixPullRequest.state} pickable={fixPullRequest.pickable}
      {...(props.onRetryFixPullRequests === undefined ? {} : { onRetry: props.onRetryFixPullRequests })}
      {...(fixChecksSummary === undefined ? {} : { checksSummary: fixChecksSummary })}
      {...(workflowSubject === 'issue' ? { chapter: 2 } : {})}
      {...(fixPullRequest.navigation === null ? {} : { onOpenPrimary: () => { void fixPullRequest.navigation?.open(); } })}
      onOpenOther={(entryRef) => {
        const key = triageEntryRowKey(entryRef);
        const candidate = fixLinks?.kind === 'ready'
          ? fixLinks.candidates.find(item => triageEntryRowKey(item.entryRef) === key) : undefined;
        if (candidate?.sourceContext === undefined) { void openTriageLinkedEntry(hostApi, entryRef); return; }
        void openTriageEntryDetails({ hostApi, entryRef, fixIssue: fixPullRequest.fixIssue,
          sourceInstance: { source: entryRef.source, sourceInstanceId: candidate.sourceContext.sourceInstanceId } });
      }}
      returned={delivery.whatCameBack} stands={delivery.whereItStands} narrow={props.pushed === true} />
  );
  // An ending without a pull request is an answer: it takes the Fix step's place until there is a fix to show.
  const answered = workflowSubject !== 'pullRequest' && delivery.whatCameBack?.commentDraft !== undefined;
  const fixPullRequestsEmpty = isTriageFixPullRequestsEmpty(fixPullRequest.state);
  const noFixYet = fixPullRequest.state === null || fixPullRequest.state.kind === 'reading'
    || (fixPullRequest.state.kind === 'ready' && fixPullRequest.state.candidates.length === 0);
  const mergedFix = delivery.whereItStands.some(step => step.key === 'merged' && step.state === 'done');
  const repository = selected?.repository;
  const actionPresentation = React.useMemo(() => (
    snapshot === undefined
      ? null
      : buildTriageEntryAttachmentPresentation({
          entryRef: row.entryRef,
          title: snapshot.title,
          scopeLabel: snapshot.scopeLabel,
        })
  ), [row.entryRef, snapshot]);
  const reviewWorkspace = React.useMemo(() => {
    if (
      prepareReviewWorkspaceOperation === undefined
      || detail?.kind !== 'ready'
      || observation === null
      || snapshot?.reviewRevision === undefined
      || locator === undefined
    ) return undefined;
    return {
      operation: prepareReviewWorkspaceOperation,
      preparation: {
        instance: detail.input.instance,
        entryRef: row.entryRef,
        lastKnownLocator: locator,
        observed: {
          ...snapshot.reviewRevision,
          observedAtMs: observation.observedAtMs,
        },
      },
    };
  }, [detail, locator, observation, prepareReviewWorkspaceOperation, row.entryRef, snapshot]);
  // Durable input readiness belongs here; a sparse list revision is acquired on press by the
  // shared Session-start fact reader, rather than waiting for a list field that may never arrive.
  const reviewPreparation = resolveTriageReviewPreparationV1({
    sourceCanPrepare: prepareReviewWorkspaceOperation !== undefined,
    entryReady: detail?.kind === 'ready',
  });
  const getOperation = readTriageSourceGetOperationV1(context, row.entryRef.source);
  const comparisonRead = React.useMemo(() => getOperation !== undefined && detail?.kind === 'ready'
    ? { operation: getOperation, instance: detail.input.instance } : undefined, [detail, getOperation]);
  const reportLinkedSessions = sessionSelection.onAvailableSessionsChange;
  const loadMoreLinkedSessions = scopedWork === undefined && detail?.kind === 'ready'
    && header.linkedSessionsHasMore && detail.linkedSessionsPageState !== 'loading'
    ? detail.loadMoreLinkedSessions : null;
  // Publish only the current controller callback. Its cursor, rows and failure/retry
  // state stay with useTriageEntryDetail, including when this mount retires.
  React.useLayoutEffect(() => { reportLinkedSessions(titledLinkedSessions, loadMoreLinkedSessions); }, [titledLinkedSessions, loadMoreLinkedSessions, reportLinkedSessions]);
  React.useLayoutEffect(() => () => { reportLinkedSessions([], null); }, [reportLinkedSessions]);
  // The source's actions form lives inline. Cancel returns through this frame's navigation, just as a tabbed form does.
  const sourceActions = composition.kind === 'tabs' && declaredKind?.detailActions === true && entryMount !== null ? (
    <TriagePostMutationCompletionProvider onComplete={completePostMutation}>
    <TriageEvidenceDisclosureProvider disclosure={evidenceDisclosure}>
    <TriageDetailPanelNavigationProvider navigation={actionsPanelNavigation}>
      <TriageDetailPanelMount
        mount={{
          ...entryMount,
          instanceKey: deriveTriageDetailMountInstanceKey(
            row.entryRef,
            entryMount.input.instance.instance.sourceInstanceId,
            'actions',
          ),
        }}
        panel={TRIAGE_DETAIL_ACTIONS_PANEL_V1}
        fallback={null}
      />
    </TriageDetailPanelNavigationProvider>
    </TriageEvidenceDisclosureProvider>
    </TriagePostMutationCompletionProvider>
  ) : undefined;
  // Source re-admission can withdraw its descriptor while a comparison read is pending.
  // Keep the selected entry's controller in place; only its controls wait for the descriptor.
  const actionRegionAvailable = display !== null && actionPresentation !== null && selected !== null;
  const actionRegionShown = workflowSubject !== null && actionRegionAvailable;
  const viewerIsAuthor = observation?.viewer.involvement.includes('author') === true;
  const viewerIsResponsible = observation?.viewer.involvement.includes('assignee') === true;
  // Pushed (the detail is the page), the actions pin to the foot; why the entry is here is a fact, so it stays with
  // the title and facts above the story rather than riding in the thumb bar.
  // Somebody asked to take the Task answers at the foot, wide and phone; the other actions stay in the header then.
  const [personFoot, setPersonFoot] = React.useState<React.ReactNode | null>(null);
  const answering = personFoot !== null && tabSelection.value === 'overview' && !publishing;
  // A pushed phone detail on its Session tab gives the chat the page: the entry's facts step aside (the host band's
  // identity and the pinned actions stay), and return with any other tab.
  const sessionFocus = props.pushed === true && tabSelection.value === 'session';
  // A task's Overview is one calm story around the source's own detail (work-loop R3 detail:A): Notes, Blocked by,
  // Sub-tasks, then the agent's work, which the header's Session list therefore leaves to it.
  const isTask = declaredKind?.task === true;
  // The action row's agent Start/Send, published by its one start controller, offered again in the empty agent chapter.
  const [jobMenu, setJobMenu] = React.useState<readonly TriageJobMenuItem[]>(NO_JOB_MENU);
  const [agentEntry, setAgentEntry] = React.useState<TriageAgentEntryV1 | null>(null);
  // The action row's manual Review start, lent to the source's Overview for a pull request whose Review was skipped.
  const [manualReviewStart, setManualReviewStart] = React.useState<Readonly<{ start(): void }> | null>(null);
  const taskAcceptedBy = acceptedBy === undefined ? undefined : { you: acceptedBy.kind === 'person' && acceptedPersonId === undefined,
    ...(acceptedByName == null ? {} : { name: acceptedByName }) };
  const returnedAgent = linkedSessionStates.get(taskReview?.earlierResult?.by.sessionId ?? '')?.state?.agent;
  // Action-local state (including prompt typing) must not rerender the source's detail body: the body is built here,
  // under the task's edit owner, and handed to the action region's placement as an already-made element.
  const personTaskRef = readTriageTaskShareRefV1(row.entryRef, context.accountScope);
  const returnedOwner = props.returnedTask && readTriageTaskShareRefV1(props.returnedTask, context.accountScope);
  const returnedPrResource = canWriteTask && personTaskRef !== null && taskReview?.state === 'ready_for_review'
    && taskReview.earlierResult?.pullRequestUrl !== undefined ? readTriageResourceIntent(taskReview.earlierResult.pullRequestUrl) : undefined;
  const returnedPrReview = returnedPrResource?.kind === 'pullRequest' && selected !== null && personTaskRef !== null
    ? planTriageOfferedActionsV1(props.actions.actions, 'pullRequest')
      .find(action => action.target.kind === 'reviewStart' && action.enabled) : undefined;
  const returnedPrReviewButton = returnedPrReview === undefined || returnedPrResource === undefined || selected === null || personTaskRef === null
    ? null : <TriageEntryActionButton action={returnedPrReview} entryRef={row.entryRef} sourceInstanceId={selected.sourceInstanceId}
      blocked={false} primary={false} withoutRepository={false} onPress={() => {
        void (async () => {
          try {
            const resolved = TriageResolveResourceActionResultV1Schema.parse(
              await hostApi.executeAction(TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1, { v: 1, resource: returnedPrResource }),
            );
            if (resolved.kind === 'resolved' && (await openTriageEntryDetails({
              hostApi, entryRef: resolved.entryRef, sourceInstance: resolved.sourceInstance,
              returnedTask: { source: row.entryRef.source, ...internalTaskLocalRefV1(personTaskRef.taskId, personTaskRef.ownerAccountId) },
            })).kind !== 'refused') return;
          } catch { /* The same entry-action failure is used when the PR cannot be opened. */ }
          await presentTriageMountedUiActionFailure(hostApi, null, text);
        })();
      }} />;
  const ask = taskReview?.ask;
  const hasAsk = ask !== undefined;
  const personHasTask = hasAsk && (ask.answer === undefined
    || (ask.answer === 'taken' && taskReview?.state === 'started'));
  // Where a Happier Task offers Start. A Task with a worker changes hands only through "Hand over…", and a finished
  // one is opened again first, so neither offers a plain Start; while a person is asked or has it, Start waits in the menu.
  const taskStart = !isInternalTaskReferenceV1(row.entryRef) ? 'first'
    : waitingToStart || terminalTask || startedStillReading || (handover !== undefined && !handover.released) ? 'none'
      : personHasTask ? 'menu' : 'first';
  const storyAgentEntry = !canStartEntryWork
    || (isInternalTaskReferenceV1(row.entryRef) && taskStart === 'none' && handover === undefined) ? null : agentEntry;
  const sourceInstanceId = selected?.sourceInstanceId;
  const taskTitle = snapshot?.title;
  const attachmentTitle = actionPresentation?.label;
  const takeAndDeliver = React.useMemo(() => (
    !hasAsk || sourceInstanceId === undefined || display === null || taskTitle === undefined || attachmentTitle === undefined
      ? undefined
      : createTriageTaskPersonTake({ entryRef: row.entryRef, sourceInstanceId, display, title: attachmentTitle }, taskTitle)
  ), [hasAsk, row.entryRef, sourceInstanceId, display, taskTitle, attachmentTitle]);
  // Beside a list, a Task's own card stands between its title and its properties; the page then scrolls as one, however
  // long the card is, as a pushed detail's title and facts already do.
  const topLeadsPage = (top: TriageTaskTopV1) => props.pushed !== true && top.card !== null && top.kind !== null && tabSelection.value === 'overview';
  // The host's own top of a Task: what a person was asked to do, or the agent's Session while it works.
  const personTop = taskReview === null || personTaskRef === null || snapshot === undefined || props.exactRead?.taskVersion === undefined ? null : {
    taskRef: personTaskRef, title: snapshot.title, state: INTERNAL_TASK_STATES_V1.find(state => state === taskReview.state),
    done: taskReview.state === 'completed', version: props.exactRead.taskVersion,
    responsible: props.exactRead.taskFields?.assigneeIds?.[0],
    ...(taskReview.group === true ? { group: true as const } : {}),
    canChooseSavedLead: taskReview.canChooseSavedLead, onLeadChanged: completePostMutation,
    hasAgentClaim: activeClaim !== undefined, canEdit: canWriteTask, onFoot: setPersonFoot,
    ...(activeClaim === undefined ? {} : { claim: activeClaim }),
    ...(taskReview.claim === undefined || activeClaim !== undefined ? {} : { releasedClaim: taskReview.claim.attemptBinding }),
    linkedSessionIds,
    ...(takeAndDeliver === undefined ? {} : { takeAndDeliver }),
  };
  const renderDetailBody = (task: TriageEditTaskPlacementV1, top: TriageTaskTopV1, footed: boolean) => {
  const sourceCompletion = delivery.suggestSourceCompletion ? task.sourceCompletion ?? null : null;
    const headInStory = props.pushed === true || topLeadsPage(top);
    // A task's whole-body source detail becomes the story's Notes chapter; any other source keeps its whole detail.
    // The story scrolls in the room the facts and the pinned actions leave, however tall those are: a source that keeps
    // its whole detail scrolls itself, but a task's chapters are Triage's own.
    const wrapWholeSurface = (notes: React.ReactElement) => !isTask ? <>{notes}{subjectRuns}</> : (
      <ScrollArea clipContentOverflow style={DETAIL_TASK_SCROLL_STYLE_V1} contentContainerStyle={footed ? DETAIL_TASK_SCROLL_FOOTED_CONTENT_STYLE_V1 : DETAIL_TASK_SCROLL_CONTENT_STYLE_V1}
        testID={TRIAGE_DETAIL_TASK_SCROLL_TEST_ID_V1}>
      <Stack gap={job.model === null ? 'xlarge' : 'medium'} style={job.model === null && !headInStory ? DETAIL_TASK_AIR_STYLE_V1 : undefined}>
      {headInStory ? <Tabs.Lead /> : null}
      {/* The Task's own blockers stand by name in its chapter; only what holds the job around it is said here. */}
      {waitingLabel === undefined || (task.relations.blockedBy?.open ?? 0) > 0
        || (taskReview?.state !== 'unstarted' && taskReview?.state !== 'backlog') ? null
        : <Text variant="meta" tone="secondary" value={waitingLabel} />}
      <TriageTaskStory
        task={task}
        top={top}
        reviewAction={returnedPrReviewButton}
        notes={<Stack gap="small"><TriageTaskOrigin entryRef={row.entryRef} refreshGeneration={props.refreshGeneration} />{notes}</Stack>}
        entryRef={row.entryRef}
        {...(selected === null ? {} : { sourceInstanceId: selected.sourceInstanceId })}
        jobRead={job}
        narrow={props.pushed === true}
        onJobMenu={setJobMenu}
        ownDelete={props.ownDelete}
        prepareOwnAccept={prepareJobAccept}
        refreshOwnYes={refreshTask}
        settleJobDeletion={settleJobDeletion}
        onApplied={completePostMutation}
        review={taskReview}
        steps={taskReview === null ? undefined : readTaskSteps(taskReview, {
          createdAtMs: snapshot?.createdAtMs, completedAtMs: snapshot?.completedAtMs,
          savedJobTitle: job.job?.root.leadSessionId === undefined ? undefined : job.job.root.title,
          viewerIsAuthor, viewerAccountId: context.accountScope?.accountId,
          personName: id => task.assigneeNames?.get(id) ?? pauseNames?.get(id),
          agentName: id => linkedSessionStates.get(id)?.state?.agent?.displayName,
        })}
        mergeFailure={ownMerge === undefined ? null : mergeFailure}
        phaseMergeFailure={ownMerge === undefined ? mergeFailure : null}
        {...(pauseContent === undefined ? {} : { pause: pauseContent })}
        agentAtWork={agentAtWork}
        claimRelease={claimRelease}
        questionSessionId={questionSessionId}
        {...(taskReview?.ask === undefined || personTop === null ? {} : { person: { ...personTop, ask: taskReview.ask } })}
        acceptedBy={taskAcceptedBy}
        returnedBy={returnedAgent?.displayName}
        // The agent section holds a place only for work to show or an agent entry to offer, so the story draws no
        // hairline over an empty section.
        renderAgentStep={() => header.linkedSessions.length === 0 && storyAgentEntry === null ? null : (
          <TriageAgentStep
            entry={storyAgentEntry}
            {...(returnedSessionId === undefined ? {} : { returnedSessionId })}
            canHandOver={handover !== undefined && task.edit !== null && !task.edit.disabled}
            onSelectSession={selectInlineSession}
            sessions={header.linkedSessions}
            hasMore={header.linkedSessionsHasMore}
            live={workSession}
            sessionStates={linkedSessionStates}
            reviewEntry={reviewEntry} reviewId={reviewId}
            {...(detail?.kind === 'ready' ? {
              attention: detail.linkedSessionsAttention,
              pageState: detail.linkedSessionsPageState,
              onLoadMore: sessionSelection.onLoadMore,
            } : {})}
          />
        )}
        workflowRuns={taskReview?.startedByWorkflowRunId === undefined ? subjectRuns : <>
          <WorkflowRunsForSubject runId={taskReview.startedByWorkflowRunId} />
          {subjectRuns}
        </>}
      />
      </Stack>
      </ScrollArea>
    );
    const reading = readTriageDetailReadingLineV1(text, header.kindLabel, header.sourceLabel, context.locale);
    return <Stack style={DETAIL_FILL_STYLE_V1}>
      {retainDetail ? <TriageRetainedDetailReadFailure readFailure={exactReadFailure} lastReadAtMs={header.lastReadAtMs}
        retry={completePostMutation} manageSources={props.manageSources} /> : null}
      {readFailure !== undefined ? (
        <TriageDetailReadFailure sourceFailure={readFailure}
          lastReadAtMs={header.lastReadAtMs} retry={completePostMutation} manageSources={props.manageSources} />
      ) : observation === null && detail?.kind !== 'unreachable' ? (
        header.presence === 'absent' ? null : <Stack gap="small">
          <EmptyState
            titleKey="plugins.triage.surface.detail.noConnection.title"
            title="No connection to open this through"
            descriptionKey="plugins.triage.surface.detail.noConnection.description"
            description="No configured connection currently observes this entry, so there is nothing to read it with."
          />
          {props.availabilityFailure === undefined ? null : <ActionFailureDetails
            code={props.availabilityFailure.code} detail={props.availabilityFailure.detail}
            requestId={props.availabilityFailure.requestId} showReason={false} />}
        </Stack>
      ) : detail === null || detail.kind === 'reading' ? (() => {
        const readingLines = (
          <Stack gap="small">
            <Text variant="micro" tone="neutral" value={reading} />
            <TriageStoryLoadingLines label={reading} />
          </Stack>
        );
        // The entry's kind already declares its tabs: their row stands over the reading lines from first paint. It is
        // the same tabbed body the settled read fills (same providers, same key), so the row and its page navigation
        // stay one instance and nothing is inserted above the story when the read lands (F10).
        return composition.kind !== 'tabs' || selected === null ? readingLines : (
          <TriagePostMutationCompletionProvider onComplete={completePostMutation}>
            <TriageActivityAgentProvider value={activityAgent}>
            <TriageEvidenceDisclosureProvider disclosure={evidenceDisclosure}>
              <TriageDetailTabbedBody
                pushed={props.pushed}
                key={deriveTriageDetailMountInstanceKey(row.entryRef, selected.sourceInstanceId)}
                tabs={composition.tabs}
                sessionTab={composition.sessionTab}
                tabSelection={tabSelection}
                entry={null}
                reading={readingLines}
                fixPullRequest={null}
                overviewTail={fixPullRequestStep}
                fallback={null}
              />
            </TriageEvidenceDisclosureProvider>
            </TriageActivityAgentProvider>
          </TriagePostMutationCompletionProvider>
        );
      })() : detail.kind === 'unavailable' ? (
        <EmptyState {...presentRetiredTriageSourceConnection(text)} action={renderManageSourcesAction(manageUnavailableSource)} />
      ) : detail.kind === 'unreachable' ? (
        <TriageDetailReadFailure failure={detail.failure} sourceFailure={exactReadFailure?.sourceFailure}
          lastReadAtMs={header.lastReadAtMs} retry={detail.retry} manageSources={props.manageSources} />
      ) : detail.kind === 'refused' ? (
        <Banner
          tone="warning"
          title={text('plugins.triage.surface.detail.prepareError.title', 'These details could not be prepared')}
          description={text('plugins.triage.surface.detail.prepareError.description', 'What Happier holds for this entry does not fit what a source detail is allowed to receive, so it was not handed over.')}
        />
      ) : lookup.kind !== 'admitted' ? (
        <EmptyState
          titleKey="plugins.triage.surface.detail.noDetail.title"
          title="This source has no detail view"
          descriptionKey="plugins.triage.surface.detail.noDetail.description"
          description="The source that owns this entry does not currently contribute a detail surface."
        />
      ) : composition.kind === 'tabs' && entryMount !== null ? (
        <TriagePostMutationCompletionProvider onComplete={completePostMutation}>
          <TriageActivityAgentProvider value={activityAgent}>
          <TriageEvidenceDisclosureProvider disclosure={evidenceDisclosure}>
            <TriageDetailTabbedBody
              pushed={props.pushed}
              footed={footed}
              key={entryMount.instanceKey}
              tabs={composition.tabs}
              sessionTab={composition.sessionTab}
              tabSelection={tabSelection}
              companionInput={companionInput}
              {...(sourceActions === undefined ? {} : { actionsNavigation })}
              entry={entryMount}
              fixPullRequest={fixPullRequest.mount}
              fixPullRequestNavigation={fixPullRequest.navigation}
              fixPullRequestsEmpty={fixPullRequestsEmpty}
              {...(manualReviewStart === null ? {} : { reviewAnyway: manualReviewStart.start })}
              publication={publication}
              reviewTask={reviewTask}
              overviewLead={(
                <>
                  {liveState === null || liveSessionId === null ? null : liveState.pendingPermissions.map((request) => (
                    <TriagePermissionCard
                      key={request.requestId}
                      sessionId={liveSessionId}
                      state={liveState}
                      request={request}
                    />
                  ))}
                  <TriageCameBack returned={workflowSubject === 'pullRequest' || (scopedWork !== undefined && !answered)
                    ? delivery.whatCameBack : null} narrow={props.pushed === true} />
                </>
              )}
              overviewTail={(
                <>
                  {isTask ? <TriageTaskOrigin entryRef={row.entryRef} refreshGeneration={props.refreshGeneration} /> : null}
                  {/* A task read through a tabbed source (a GitHub issue on Tasks) keeps its relations after the
                      source's own chapters, as sections. */}
                  {task.relations.blockedBy?.list('section') ?? null}
                  {task.relations.subTasks?.list('section') ?? null}
                  {answered && noFixYet ? null : fixPullRequestStep}
                  {!answered ? null : <TriageIssueAnswer returned={delivery.whatCameBack} narrow={props.pushed === true}
                    {...(workflowSubject === 'issue' ? { chapter: noFixYet ? 2 : 3 } : {})} close={sourceCompletion?.('secondary')} closeNotice={task.sourceCompletionNotice} fieldsOnly={task.sourceCompletionNeedsFields}
                    {...(snapshot?.authorLabel == null || row.content?.outcome.viewer?.involvement.includes('author') === true ? {} : { askedBy: snapshot.authorLabel })} />}
                  {answered || sourceCompletion === null ? null : <TriageIssueStillOpen close={sourceCompletion('primary')} closeNotice={task.sourceCompletionNotice} merged={mergedFix} narrow={props.pushed === true}
                    draft={task.sourceCompletionNeedsFields ? undefined : sourceCompletionDraft}
                    {...(snapshot?.designation === undefined ? {} : { issue: snapshot.designation })}
                    {...(workflowSubject === 'issue' ? { chapter: 3 } : {})} />}
                  <TriageAgentStep
                    number={workflowSubject === 'issue' && (answered ? !noFixYet : sourceCompletion !== null) ? 4 : 3}
                    {...(workflowSubject === 'pullRequest' || issueWorkerId !== null ? {} : { entry: agentEntry })}
                    {...(tookOnNote === undefined ? {} : { note: tookOnNote })}
                    onSelectSession={selectInlineSession}
                    sessions={workSessions}
                    hasMore={scopedWork === undefined && header.linkedSessionsHasMore}
                    liveSessionId={issueWorkerId ?? undefined}
                    live={issueWorker ?? liveSession}
                    sessionStates={linkedSessionStates}
                    reviewEntry={reviewEntry} reviewId={reviewId}
                    {...(detail.kind === 'ready' ? {
                      attention: detail.linkedSessionsAttention,
                      pageState: detail.linkedSessionsPageState,
                      onLoadMore: sessionSelection.onLoadMore,
                    } : {})}
                  />
                  {linkedTasksStep}
                  {subjectRuns}
                </>
              )}
              {...(header.linkedSessions.length === 0 ? {} : {
                session: <TriageSessionPanel sessions={header.linkedSessions} entryRef={row.entryRef} onUnlinked={rereadLinkedSessions}
                  canUnlink={!isTask || task.edit !== null}
                  sourceInstanceId={selected?.sourceInstanceId}
                  selectedSessionId={selectedSessionId} onSelectSession={selectPanelSession} />,
              })}
              fallback={(
                <EmptyState
                  titleKey="plugins.triage.surface.detail.mountError.title"
                  title="This source's detail view is unavailable"
                  descriptionKey="plugins.triage.surface.detail.mountError.description"
                  description="Happier couldn't open the source's own view of this entry. The summary above is what this list already knows about it."
                />
              )}
            />
          </TriageEvidenceDisclosureProvider>
          </TriageActivityAgentProvider>
        </TriagePostMutationCompletionProvider>
      ) : (
        <TriageDetailWholeBody
          pushed={props.pushed}
          key={deriveTriageDetailMountInstanceKey(row.entryRef, detail.input.instance.instance.sourceInstanceId)}
          sessions={header.linkedSessions}
          entryRef={row.entryRef}
          companionInput={companionInput}
          onUnlinked={rereadLinkedSessions}
          canUnlink={!isTask || task.edit !== null}
          tabSelection={tabSelection}
          selectedSessionId={selectedSessionId}
          onSelectSession={selectPanelSession}
        >
        {wrapWholeSurface(
        <TriagePostMutationCompletionProvider onComplete={completePostMutation}>
          <TriageEvidenceDisclosureProvider disclosure={evidenceDisclosure}>
            {isInternalTaskReferenceV1(row.entryRef) ? <InternalTaskPageDetail key={deriveTriageDetailMountInstanceKey(row.entryRef, detail.input.instance.instance.sourceInstanceId)}
              input={detail.input} quotesAtTop={top.kind === 'quotes'} quoteAuthors={task.linkedDiscussion?.read?.quoteAuthorAccounts} /> : <TargetedSurface
              surface={lookup.surface}
              input={detail.input}
              // A task's source detail is its Notes chapter: one reading line while it loads (delta check 38).
              {...(isTask ? { size: 'line' as const } : {})}
            // Remounts on entry and on connection, and on nothing else: a refresh
            // that re-reads the same selection must not throw away the tab, scroll
            // and parser state the source body is holding.
            //
            // The entry half is the CANONICAL reference, through the one encoder
            // the fold and the pinned-row join already share. `entryId` alone is
            // not the entry: GitLab issue #5 and merge request !5 in one project
            // differ only by `kindId`, and two sources can answer for the same
            // number in different scopes. A key that named only the number folded
            // those into one mount identity, and spelling the join here a second
            // time would be a second encoder for one key.
              instanceKey={deriveTriageDetailMountInstanceKey(row.entryRef, detail.input.instance.instance.sourceInstanceId)}
              fallback={(
                <EmptyState
                // §2.3: the host's mount lifecycle is not source-domain status.
                titleKey="plugins.triage.surface.detail.mountError.title"
                title="This source's detail view is unavailable"
                descriptionKey="plugins.triage.surface.detail.mountError.description"
                description="Happier couldn't open the source's own view of this entry. The summary above is what this list already knows about it."
                />
              )}
            />}
          </TriageEvidenceDisclosureProvider>
        </TriagePostMutationCompletionProvider>
        )}
        </TriageDetailWholeBody>
      )}
      </Stack>;
  };
  const renderDetail = (actionRegion: React.ReactElement | null, task: TriageEditTaskPlacementV1, detailBody: React.ReactElement, top: TriageTaskTopV1,
    pinned: boolean, headActionEnabled: boolean) => {
  if (props.onlyFix) return <>{actionRegion}</>;
  // One open task takes the story's place: the task editor, or the source's own changes opened from the action row's ⋯
  // (publishing or changing at the source is one task, not a form stacked over the PR's tabs). A task's own story
  // holds its editor in the Notes chapter instead.
  const openTask = task.form !== null && !(isTask && composition.kind === 'whole') ? task.form
    : actionRegionShown && sourceChangesOpen && sourceActions !== undefined ? (
      // The section's own way out stands at its top, whatever the source draws inside (CONFIRM-274-A): each change
      // there confirms on its own, so leaving is "Done", the action editor's word for the same close. The Publish step
      // has its own bar, whose Cancel is the one way out.
      <Stack gap="small">
        {publishing ? null : <Row justify="flex-end">
          <Button titleKey="plugins.triage.surface.actions.close" title="Done" variant="plain" size="small"
            onPress={actionsNavigation.close} />
        </Row>}
        {sourceActions}
      </Stack>
    ) : null;
  // Pushed, the title and facts ride at the top of the story that scrolls: a tabbed detail's and a Task's. A source that
  // keeps its whole detail scrolls itself, so there, and beside the list, they keep their band.
  const headerInStory = (props.pushed === true || topLeadsPage(top)) && (composition.kind === 'tabs' || isTask) && entryMount !== null && openTask === null;
  // On a phone an open task has the page: the title and facts scroll away with it instead of squeezing it.
  const headerInTask = props.pushed === true && openTask !== null;
  // While the Publish step is open its bar holds the page's actions.
  const publishTask = publishing && openTask !== null;
  const headerContents = (
    <>
      {headerInStory || headerInTask ? null : <TriageJobPath path={job.path} job={job.model !== null} />}
      <TriageDetailHeaderView
        headerHosted={props.headerHosted}
        header={header}
        headActionPlace={props.headActionPlace}
        origin={origin}
        stands={delivery.whereItStands}
        {...(selected === null ? {} : {
          instanceKey: deriveTriageDetailMountInstanceKey(row.entryRef, selected.sourceInstanceId),
        })}
        pin={props.pin}
        onClose={props.onClose}
        showLinkedSessions={openTask === null && composition.kind === 'whole' && !isTask}
        linkedSessionStates={linkedSessionStates}
        narrow={props.pushed === true}
        onSelectLinkedSession={selectInlineSession}
        {...(detail?.kind === 'ready' ? {
          linkedSessionsAttention: detail.linkedSessionsAttention,
          linkedSessionsPageState: detail.linkedSessionsPageState,
          onLoadMoreLinkedSessions: sessionSelection.onLoadMore,
        } : {})}
      />
      {jobPicker}
      {props.pushed === true ? null : top.card}
      {pinned || publishTask ? null : actionRegion}
      {/* The task's Status keeps its own width at the start of the facts (lab t1 phone), never a bar. */}
      {sessionFocus || (actionRegionShown && !pinned && !headActionEnabled) || task.lead === null ? null : task.lead()}
      {sessionFocus || !pinned || sourcePrimaryWrite?.failedChecks === undefined ? null
        : <TriageFailedCheckReadiness write={sourcePrimaryWrite} sourceLabel={header.sourceLabel ?? undefined} flush />}
      {sessionFocus ? null : task.controls}
      {composition.kind === 'whole' && delivery.suggestSourceCompletion ? <>{task.sourceCompletion?.('primary')}{task.sourceCompletionNotice}</> : null}
      {/* Without an action row there is no ⋯ to open the source's changes from: they stay under the facts. */}
      {sessionFocus || actionRegionShown ? null : sourceActions}
    </>
  );
  const headerLead = (
    <Stack gap="medium">
      <TriageJobPath path={job.path} job={job.model !== null} />
      <TriageDetailPageTitle />
      <Stack gap="small">{headerContents}</Stack>
    </Stack>
  );
  return props.lastKnown === true ? (
    <Stack gap="small">
      <TriageDetailHeaderView headerHosted={props.headerHosted} header={header} pin={props.pin}
        onClose={props.onClose} lastKnown />
      {jobPicker}
      {actionRegion}
      {detail?.kind === 'unreachable' || readFailure !== undefined ? detailBody : <EmptyState
        titleKey="plugins.triage.surface.entryNotLoaded.heading"
        title="These details are not loaded"
        descriptionKey="plugins.triage.surface.entryNotLoaded.lastKnown"
        description="These are the last details this page loaded. The entry's current state has not been confirmed."
      />}
    </Stack>
  ) : (
    <TriageJobIssueScope trackerRefs={trackedJobRefs}>
    <Stack gap="none" style={DETAIL_FILL_STYLE_V1}>
    {/* Said once for the whole detail: on a phone each tab draws its own copy of the header above its story. */}
    <TriageTaskOrigins discussion={task.linkedDiscussion} trackedJob={trackedJob}
      {...(sharedIssue === undefined ? {} : { sharedIssue })} place={job.tracker?.place} onChange={reportOrigin} />
    <TriageJobNoticeSeat foot={answering && openTask === null ? <DetailsPaneFooter testID={TRIAGE_DETAIL_FOOTER_TEST_ID_V1}>{personFoot}</DetailsPaneFooter> : pinned && !publishTask ? <DetailsPaneFooter testID={TRIAGE_DETAIL_FOOTER_TEST_ID_V1}>{actionRegion}</DetailsPaneFooter> : null}>
    {/* The Collection's detail body owns the edge (given `detailHeader`); the footer below spans the detail. */}
    <Stack gap="medium" style={(answering || pinned) && sessionFocus && openTask === null ? DETAIL_ABOVE_FOOT_STYLE_V1 : DETAIL_FILL_STYLE_V1}>
      {headerInStory || headerInTask ? null : (
      <ScrollArea clipContentOverflow style={DETAIL_HEADER_SCROLL_STYLE_V1}>
      <Stack gap="small">{headerContents}</Stack>
      </ScrollArea>
      )}
      {/* An open task takes the story's place (the header keeps at most part of the pane), and Cancel or Save gives
          it back. The story stays mounted behind it, so the tab, scroll and source state it held return unchanged. */}
      <Stack style={openTask === null ? DETAIL_FILL_STYLE_V1 : DETAIL_PARKED_STYLE_V1}>
        {/* A pushed (phone) detail's title and facts lead the story and scroll away with it (lab merged-detail-*-phone). */}
        <TriageDetailPageLeadProvider lead={headerInStory ? headerLead : null}>
          {detailBody}
        </TriageDetailPageLeadProvider>
      </Stack>
      {openTask === null ? null : (
        <ScrollArea style={DETAIL_TASK_EDITOR_STYLE_V1}
          contentContainerStyle={pinned && !publishTask ? DETAIL_TASK_EDITOR_FOOTED_CONTENT_STYLE_V1 : DETAIL_TASK_EDITOR_CONTENT_STYLE_V1}
          testID={TRIAGE_DETAIL_TASK_EDITOR_TEST_ID_V1}>
          <Stack gap="medium">{headerInTask ? headerLead : null}{openTask}</Stack>
        </ScrollArea>
      )}
    </Stack>
    </TriageJobNoticeSeat>
    </Stack>
    </TriageJobIssueScope>
  );
  };
  if (trackerUnavailable) {
    if (props.onlyFix) return <></>;
    const recovery = { sourceFailure: readFailure, retry: completePostMutation, manageSources: props.manageSources };
    return <TriageIssueWorkWithoutTracker entryRef={row.entryRef} onClose={props.onClose} narrow={props.pushed === true}
      fallback={<TriageDetailReadFailure {...recovery} />} recovery={<TriageDetailReadFailure {...recovery} brief />} />;
  }
  // The task's edit owner wraps the whole detail (keyed per entry instance): its Status leads the action row, its
  // relations are the story's chapters and its editor sits in the Notes chapter, so neither the action region nor the
  // story holds a second copy of its state.
  return (
    <TriageEditTaskScope key={`task-fields:${selected === null ? 'unavailable' : deriveTriageDetailMountInstanceKey(row.entryRef, selected.sourceInstanceId)}`}
      stoppedWord={startedTaskGroup === 'stopped' && liveSession.state !== null ? describeTriageStoppedTask(readTriageTaskWorkerStopWord(liveSession.state), text) : undefined}
      taskFields={taskFields}
      taskVersion={taskVersion}
      {...(!canWriteTask || personTaskRef === null || display === null || actionPresentation === null || selected === null ? {} : {
        changeRequest: {
          entry: { entryRef: row.entryRef, display, presentation: actionPresentation,
            sourceInstance: { source: row.entryRef.source, sourceInstanceId: selected.sourceInstanceId } },
          anchorTask: { source: row.entryRef.source, ...internalTaskLocalRefV1(personTaskRef.taskId, personTaskRef.ownerAccountId) },
          task: { taskId: personTaskRef.taskId, ...(personTaskRef.ownerAccountId === undefined ? {} : { ownerAccountId: personTaskRef.ownerAccountId }),
            ...(snapshot?.completedAtMs === undefined ? {} : { completedAt: snapshot.completedAtMs }) },
        },
      })}
      {...(taskReview === null ? {} : { reportDetail: taskReview })}
      taskFieldChoices={props.exactRead?.taskFieldChoices}
      {...(assignedAgent === undefined ? {} : { assignedAgent })}
      {...(assignedAgentBrand === undefined ? {} : { assignedAgentMark: <BrandMark pluginId={assignedAgentBrand} size="small" externallyLabelled /> })}
      row={settledRow} {...(detail?.kind === 'ready' ? { instance: detail.input.instance } : {})}
      linkedSessionIds={linkedSessionIds} relationRows={props.rows} relationRowsLoading={props.rowsLoading === true}
      taskInventory={props.taskInventory} readParentKeys={job.readParentKeys} parentNamed={job.path.length > 0} prepareAccept={prepareAccept}
      disabled={detail?.kind !== 'ready'} reading={detail?.kind === 'reading'} onApplied={completePostMutation}>{(task) => {
      // A Task by itself, not a job or a part of one: its menu is the one the page's own head draws.
      const taskPersonId = taskFields?.assigneeIds?.[0];
      const reopenSessionId = task.askForChange?.offered ? task.askForChange.sessionId : undefined;
      const reopenAgentName = reopenSessionId === undefined ? undefined : linkedSessionStates.get(reopenSessionId)?.state?.agent?.displayName;
      const ordinaryTask = isTask && job.model === null && (!isInternalTaskReferenceV1(row.entryRef) || task.relations.subTasks === null);
      return <TriageTaskTopScope task={task} review={taskReview} entryRef={row.entryRef} reviewAction={returnedPrReviewButton} requestChangesPrompt={props.actions.read.value.taskDefaults?.requestChangesPrompt} own={ordinaryTask && job.path.length === 0 && isInternalTaskReferenceV1(row.entryRef) && !hasAsk}
        running={activeClaim === undefined || personTop === null || pause !== undefined ? undefined : personTop}
        unstarted={taskStart === 'first' && (taskReview?.state === 'unstarted' || taskReview?.state === 'backlog') && taskReview.hasEarlierWork !== true && linkedSessionIds.length === 0}
        narrow={props.pushed === true}
        agentName={returnedAgent?.displayName} reopenAgentName={reopenAgentName} assigneeName={taskPersonId === undefined || taskPersonId === context.accountScope?.accountId ? undefined : task.assigneeNames?.get(taskPersonId) ?? undefined}
        acceptedBy={taskAcceptedBy} mergeFailure={ownMerge === undefined ? null : mergeFailure}
        agentMark={returnedAgent?.brand === undefined ? null : <BrandMark pluginId={returnedAgent.brand.pluginId} size="small" externallyLabelled />}>{(top) => {
      const openedFromDiscussion = props.headActionPlace !== undefined && task.linkedDiscussion !== undefined;
      const headActionEnabled = openedFromDiscussion && ordinaryTask && taskStart !== 'first' && !answering;
      const reopen = task.reopen;
      const askReopen = top.ask.reopen;
      const pinned = props.pushed === true && actionRegionAvailable && !answering && !headActionEnabled;
      const detailBody = <TriageIssueCompletionScope key={primaryWriteKey} suggested={delivery.suggestSourceCompletion}
        draft={sourceCompletionDraft} issue={snapshot?.designation} sourceUrl={locator?.webUrl}
        sourceName={header.sourceLabel ?? ''}
        comment={commentOffer?.key === primaryWriteKey ? commentOffer.offer : null}
        transition={task.storyClose} readIssue={async signal => {
          if (comparisonRead === undefined) return 'unknown';
          return readTriageStoryIssueState({ host: hostApi, read: comparisonRead, entryRef: row.entryRef,
            ...(locator === undefined ? {} : { lastKnownLocator: locator }), signal });
        }}>
        {renderDetailBody(task, top, answering || pinned)}
      </TriageIssueCompletionScope>;
      const jobChat = job.shown.model === null ? undefined : job.activity.get(job.shown.model.root.key);
      const inJobStart = (page: React.ReactNode) => (
        <TriageJobStartScope model={job.shown.model} isPhase={job.shown.parent !== null} sourceInstanceId={selected?.sourceInstanceId ?? ''} canStart={selected !== null && canStartEntryWork && task.edit !== null}
          disabledReason={startDisabledReason} configuredActions={props.actions}
          settleDeletion={() => settleJobDeletion.current?.(undefined, { keepUnrelatedNotice: true })}
          refreshStartModel={job.refreshStartModel}>{page}</TriageJobStartScope>
      );
      if (display === null || actionPresentation === null || selected === null) return inJobStart(renderDetail(null, task, detailBody, top, pinned, headActionEnabled));
      const actionKey = deriveTriageDetailMountInstanceKey(row.entryRef, selected.sourceInstanceId);
      // Custody belongs to the selected entry, not the header/footer where its controls happen to be placed.
      // A key cannot retain a component moved between those parents during a resize.
      return inJobStart(
        <TriageEntryScopedActionRegion
          key={actionKey}
          onlyFix={props.onlyFix === true}
          takeCreatedTaskStart={detail?.kind === 'ready' ? props.takeCreatedTaskStart : undefined}
          {...(workflowSubject !== 'pullRequest' || !returnedOwner ? {} : {
            owningTask: { taskId: returnedOwner.taskId, ownerAccountId: returnedOwner.ownerAccountId },
            takeReturnedReview: detail?.kind === 'ready' ? props.takeReturnedReview : undefined,
          })}
          reviewKey={workflowSubject === 'pullRequest' ? actionKey : undefined}
          reviewTask={reviewTask}
          taskKey={isInternalTaskReferenceV1(row.entryRef) ? actionKey : undefined}
          taskWorkVersion={taskReview?.claim !== undefined || taskReview?.earlierResult !== undefined
            ? props.exactRead?.taskVersion : undefined}
          target={props.target}
          actions={props.actions}
          canStartWork={canStartEntryWork}
          {...(ownedTaskProject === undefined ? {} : { ownedTaskProject })}
          {...(taskReview?.startWorkspaceRefId === undefined ? {} : { startWorkspaceRefId: taskReview.startWorkspaceRefId })}
          workflowSubject={workflowSubject}
          {...(snapshot === undefined ? {} : { snapshot })}
          display={display}
          presentation={actionPresentation}
          linkedSessionIds={linkedSessionIds}
          onSessionLinked={rereadLinkedSessions}
          onTaskUndone={completePostMutation}
          {...(canLinkTask && composition.kind === 'tabs' ? { onLinkTask: () => {
            // The choice stands in the story, so a press from another tab goes there first.
            tabSelection.onChange('overview');
            setChoosingTaskKey(linkSubjectKey);
          } } : {})}
          linkedSessions={header.linkedSessions}
          linkedSessionTitle={sessionId => linkedSessionStates.get(sessionId)?.state?.title?.trim() || undefined}
          {...(snapshot?.pullRequestAutomation === undefined ? {} : { pullRequestAutomation: snapshot.pullRequestAutomation })}
          {...(selectedSessionId === null ? {} : { taskSessionId: selectedSessionId })}
          {...(comparisonRead === undefined ? {} : { comparisonRead })}
          {...(locator === undefined ? {} : { lastKnownLocator: locator })}
          {...(repository === undefined ? {} : { repository })}
          {...(reviewWorkspace === undefined ? {} : { reviewWorkspace })}
          sourceContributions={context.targetedContributions}
          reviewPreparation={reviewPreparation}
          {...(shownReview === undefined ? {} : { review: shownReview })}
          agentAtWork={agentAtWork}
          fixBlock={{ compose: fixBlock, send: sendFixBlock }}
          archivedTake={archivedTake}
          fixIssue={props.fixIssue}
          onOpenTask={taskLinks.openTask}
          {...(worked === undefined || (props.onlyFix && workedSessionId === null) ? {} : { worked })}
          {...(handover === undefined || task.edit === null || task.edit.disabled ? {} : { handover })}
          hideStart={waitingToStart}
          startDisabledReason={startDisabledReason}
          jobLead={task.complete != null || startedStillReading ? null
            : job.shown.model !== null ? { model: job.shown.model, isPhase: job.path.length > 0,
              ...(jobChat?.readable === true ? { leadSessionId: jobChat.sessionId } : {}) }
            : isInternalTaskReferenceV1(row.entryRef) && terminalTask ? null
              : taskStart !== 'first' || (isInternalTaskReferenceV1(row.entryRef) && task.relations.subTasks !== null) ? null : undefined}
          {...(headActionEnabled || reopen == null || task.relations.subTasks !== null ? {} : { leadAction: askReopen !== null ? <Button variant="secondary" size="small" icon={<Icon name="refresh" size="small" />}
            title={text('plugins.triage.tasks.reopen', 'Open again')} disabled={reopen.disabled} onPress={askReopen.press} /> : <Action.Control
            action={reopen.action} controller={reopen.controller} variant="secondary" size="small" icon="refresh"
            title={text('plugins.triage.tasks.reopen', 'Open again')} disabled={reopen.disabled} /> })}
          {...(headActionEnabled && reopen != null && task.relations.subTasks === null ? {
            headReopen: {
              id: 'reopen-task', icon: 'refresh' as const,
              label: text('plugins.triage.tasks.reopen', 'Open again'), disabled: reopen.disabled,
              ...(askReopen !== null ? { onPress: askReopen.press } : {
                action: {
                  action: reopen.action,
                  prepare: (_id, options) => reopen.controller.prepare(options),
                  onSettled: execution => reopen.controller.onSettled(execution),
                },
              }),
            },
          } : {})}
          startWithheld={taskStart === 'none'}
          sourceChangesOpen={sourceChangesOpen}
          actionsNavigation={actionsNavigation}
          {...(sourcePrimaryWrite === null ? {} : { sourcePrimaryWrite })}
          viewerIsAuthor={viewerIsAuthor}
          viewerIsResponsible={viewerIsResponsible}
          {...(props.exactRead?.taskFields?.body ? { taskNotes: props.exactRead.taskFields.body } : {})}
          {...(props.exactRead?.taskFields?.howTested ? { taskHowTested: props.exactRead.taskFields.howTested } : {})}
          sourceLabel={header.sourceLabel}
          {...(sourceActions === undefined ? {} : { sourceActions })}
          {...(pinned || headActionEnabled || task.lead === null ? {} : { leading: task.lead })}
          compact={pinned}
          {...(headActionEnabled ? { headActionPlace: props.headActionPlace } : {})}
          withoutRepository={isTask && repository === undefined}
          {...(hostApi.openAssignmentStart === undefined || !sourceDeclaresAssignment(row, () => sourceDescriptor) ? {} : {
            onStartByItself: () => { void hostApi.openAssignmentStart?.().catch(() => {}); },
          })}
          {...(ordinaryTask ? { investigate: true as const } : {})}
          editTask={isTask && composition.kind === 'whole' && !ordinaryTask ? null : task.edit}
          {...(pause === undefined
            ? canWriteTask && !terminalTask ? { pauseTask: { label: taskLifecycleLabel(text, TASK_PAUSE_ACTION), subtitle: taskPauseSubtitle(text), disabled: taskPause.busy,
              onPress: () => { setPausedHereKey(rowKey); void taskPause.apply({ hold: {} }); } } } : {}
            : canAllowTask ? { pauseTaskId: TASK_ALLOW_ACTION,
              pauseTask: { label: taskLifecycleLabel(text, TASK_ALLOW_ACTION), disabled: taskPause.busy,
                onPress: () => { void taskPause.apply({ hold: null }); } } } : {})}
          jobMenu={jobMenu}
          {...(task.markDone == null || task.relations.subTasks !== null ? {} : { markTaskDone: task.markDone })}
          {...(ownsTask ? { deleteTask: { ...(job.model?.root.groupTask === true || job.parent?.phases.some(phase => phase.task !== null && phase.key === job.key)
            ? { icon: 'error' as const, label: job.path.length > 0 ? text('plugins.triage.tasks.job.deletePhase', 'Delete the phase') : text('plugins.triage.tasks.job.deleteJob', 'Delete the job'), subtitle: text('plugins.triage.tasks.job.tasksStay', 'Its Tasks stay') }
            : { label: taskLifecycleLabel(text, TASK_DELETE_ACTION) }), disabled: deleteOpening || job.key === null || job.pending || sharedScope === null,
            onPress: () => { void stepBackForDelete(); } } } : {})}
          onAgentEntry={setAgentEntry}
          onReviewEntry={setManualReviewStart}
          {...(props.onEditAction === undefined ? {} : { onEditAction: props.onEditAction })}
        >{(actionRegion) => renderDetail(actionRegion, task, detailBody, top, pinned, headActionEnabled)}</TriageEntryScopedActionRegion>
      );
      }}</TriageTaskTopScope>;
    }}</TriageEditTaskScope>
  );
}
