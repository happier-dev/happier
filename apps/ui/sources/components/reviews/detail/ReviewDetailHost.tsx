import { readReviewTryItTurnsV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { HappierDisclosureToggle, useListMultiSelectionController, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';
import { View, type ScrollView } from 'react-native';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  openReviewArtifactV1,
  resolveReviewSourceSessionIdV1,
  readReviewRoundRangeV1,
  describeReviewRoundQualityV1,
  REVIEW_ARTIFACT_KIND_V1,
  type ReviewArtifactV1,
  type ReviewRunReferenceV1,
} from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewNewRoundRefusalV1, ReviewNewRoundScopeV1 } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';

import { buildImplementReviewFindingsWorkflowV1, groupReviewImplementationFindingsV1 } from '@happier-dev/protocol/workflows/builtins/implementReviewFindings';
import { isWindowsAbsoluteWorkspacePathV1 } from '@happier-dev/protocol/workspaces/readWorkspacePathSpellingV1';
import { toWorkflowRunDefinition } from '@/sync/domains/workflows/workflowAuthoring';

import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { latestReviewFindingStateTransitionV1, type ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewHumanActionStateV1, ReviewVerdictKindV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { readReviewReviewerSlotV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { Redirect, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { UnboundSessionHomeScopeCard } from '@/components/sessions/access/UnboundSessionHomeScopeCard';
import { artifactViewRoute, reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { showApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useScopedSharingRead, useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { readReviewRoundRequests } from '@/sync/api/reviews/detail';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { alertActionExecutionFailure, presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { captureScmComparisonForSession } from '@/sync/ops/scmDiffSummary/generate';
import { useOpenResource } from '@/utils/url/openResource';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatReviewCommentAnchor, resolveReviewCommentBodyPromptDefault } from '../content';
import { formatCodeCommitShortOid } from '@/components/projects/files/code/codeEntryHistoryPresentation';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { useReviewDetail } from '../useReviewDetail';
import { openedReviewDetailContent } from '@/sync/engine/reviews/detail';
import { getReviewDetailSnapshot, reviewDetailKey } from '@/sync/store/domains/reviews/detail';
import { closeReviewRound } from '@/sync/ops/reviews/closeReviewRound';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import type { OpenedArtifactViewContent } from '@/sync/engine/artifacts/syncArtifacts';
import { HomeReachabilityGate, useFailureExplainedByUnreachableHome } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { ReviewReadFailure } from '../ReviewReadFailure';
import { readSignInTeamId } from '@/components/teams/entry/teamAuthenticationFailure';
import { useReviewHumanActions } from '../useReviewHumanActions';
import { useReviewHistory } from '../useReviewHistory';
import { useReviewComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { ReviewFindingPageBody, ReviewFindingRow, ReviewFindingTaskProjectionDemand, ReviewFindingUnsavedChoice, REVIEW_FINDING_DECISIONS, reviewFindingDecisionGlyph, reviewFindingDecisionLabel } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { formatReviewFindingLocation, reviewSeverityLabel } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import type { ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { SelectionActionBar, SELECTION_ACTION_BAR_RESERVE_PX } from '@/components/ui/selection/SelectionActionBar';
import { useReviewFindingsModel, type ReviewFindingDecisionTarget, type ReviewFindingsMember } from '../finding/useReviewFindingsModel';
import { ReviewQuestions, ReviewFollowUpDock } from '../finding/ReviewQuestions';
import { projectDirectReviewRoundEnd, readRunningDirectReviewRun } from './projectDirectReviewRoundEnd';
import { useFindingReviewers } from './useFindingReviewers';
import { useReviewQuestionRuns, type ReviewQuestionRunReference, type ReviewRoundRunRead } from './useReviewQuestionRuns';
import { useUnlinkedReviewRun } from './useUnlinkedReviewRun';
import { ReviewRunQuestionOffers } from './ReviewRunQuestionOffers';
import { isExecutionRunActive } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ExecutionRunRow } from '@/components/sessions/runs/ExecutionRunRow';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { resolveExecutionRunAgentMarkId } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { projectReviewRoundReviewers, REVIEW_CREW_WORDS, reviewCommentEngineName, reviewCrewWorkLabel, reviewRoundCrew, reviewRoundScorerCount, reviewRoundReviewerIdentity, reviewRoundReviewerAnswerLabel, reviewRoundReviewerOutcomeLabel, reviewRoundReviewerStateLabel, reviewRoundReviewerWaitingLabel,
  reviewRosterOf, projectRoundReviewerSteps, reviewRoundReviewerRowCount, reviewRoundFailureReason, reviewRoundUnfinishedReviewers, reviewerProgressFacts, reviewerSignInRoute, type ReviewRoundReviewer, type ReviewRoundReviewerRead, type ReviewRoundReviewerStep } from '../reviewRoundReviewers';
import { useReviewRoundSignInRoutes } from '../useReviewRoundSignInRoutes';
import type { ReviewRetriedReviewer } from './useReviewNewRound';
import { joinList } from '@/utils/text/joinList';
import { resolveExecutionRunSelectionLabel, resolveRunNativeModelLabel } from '@/components/sessions/runs/resolveExecutionRunSelectionLabel';
import type { ReviewSubjectKindV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { filterReviewChangesComments, reviewChangesCommentEngineIds } from './reviewChangesComments';
import { ReviewEarlierOpenFindings } from './ReviewEarlierOpenFindings';
import { ReviewOneByOne, type ReviewWalkMessage } from '@/components/reviews/oneByOne/ReviewOneByOne';
import { clearRetainedWalkMessage } from '@/components/reviews/oneByOne/useWalkMessage';
import { ReviewLeaveKindOffer } from '@/components/reviews/oneByOne/ReviewLeaveKind';
import { ReviewFindingAskField } from '@/components/sessions/reviews/findings/ReviewFindingThread';
import { ReviewWholeFileLink } from '@/components/reviews/oneByOne/ReviewWholeFileLink';
import { reviewWalkRowIds } from '@/components/reviews/oneByOne/reviewWalk';
import { ReviewFindingsList, ReviewFindingsLoading, type ReviewFindingsRowSelection } from './ReviewFindingsList';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ReviewCommentReadControls } from '../ReviewCommentReadControls';
import { ReviewerSignInLink } from '../ReviewerSignInLink';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { Typography } from '@/constants/Typography';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { useArtifactOperations } from '@/components/artifacts/useArtifactOperations';
import { useArtifactAudience } from '@/components/artifacts/useArtifactAudience';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { FindingSuggestionReasons } from './FindingSuggestionReasons';
import { presentReviewImplementationDestination } from './ReviewImplementationOptions';
import { readLastReviewCheckFix, rememberAcceptedReviewCheckFix } from '@/sync/domains/state/authoringMemoryPersistence';
import { useWorkflowComposerStart } from '@/components/workflows/run/useWorkflowComposerStart';
import { useWorkflowRunComposerModal } from '@/components/workflows/run/useWorkflowRunComposerModal';
import { presentWorkflowRunPlacementSelection } from '@/components/workflows/run/presentWorkflowRunPlacementSelection';
import { countReviewDoubleCheck, countReviewReviewerFindings, reviewFindingCheckerVerdict, reviewFindingDecidedNote, reviewFindingFacts, reviewFindingSuggestions, reviewHistoryFacts, type ReviewFindingCheckerVerdict, type ReviewReviewerFindingCount } from './reviewFindingFacts';
import { projectReviewActivity, projectReviewFindingActivity, type ReviewActivityEvent } from './reviewActivity';
import { projectReviewRoundFindingChecks, type RoundFindingCheckWindow } from './reviewRoundFindingChecks';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { useSessionRunControlAccess } from '@/components/sessions/shell/sessionViewStableSession';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useReviewCompare } from './useReviewCompare';
import { useReviewSavedTestDelivery } from '../keepTest/ReviewSavedTests';
import type { SavedReviewTest } from '../keepTest/useReviewSavedTests';
import { useReviewNewRound } from './useReviewNewRound';
import type { ReviewRoundChoice } from './ReviewRoundPicker';
import { projectTryItExpectations, testersOf, type TryItSelection } from '../tryIt/tryItReport';
import { tryItFact } from '../tryIt/tryItWords';
import { AppMapReview } from '../tryIt/appMap/AppMapReview';
import { presentRequiredPeopleWaiting } from './reviewRequiredPeople';
import { presentReviewFindingCheck, reviewFindingChecksFact, type ReviewFindingCheckView } from './reviewFindingCheckWords';
import { projectReviewGlance, reviewHeadFacts, type ReviewRoundCounts } from './reviewGlance';
import { reviewSubjectFact, reviewSubjectIcon } from '../list/reviewSubjectLabel';
import { reviewStateLabel } from '../list/reviewStateLabel';
import { projectReviewFindingRoots } from '../finding/reviewFindingRoots';
import { useOpenExecutionRunDetails } from '@/components/sessions/runs/useOpenExecutionRunDetails';
import { Item } from '@/components/ui/lists/Item';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { ItemList } from '@/components/ui/lists/ItemList';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { createPagePinnedBarSlot, PagePinnedBarHost, PagePinnedBarSlotContext } from '@/components/ui/layout/PagePinnedBarSlot';
import { PageHeader, type PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { useDeviceType } from '@/utils/platform/responsive';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { useSessionOpenRequests, useWorkflowRun } from '@/sync/store/hooks';
import { useArtifactBody } from '@/components/artifacts/useArtifactBody';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useTranscriptSessionIdentity } from '@/components/sessions/transcript/references/useTranscriptSessionIdentity';
import { useReviewImproveRun } from './useReviewImproveRun';
import { ReviewHandedOver, ReviewPersonHandedOver, useReviewHandoverHistory } from '../handover/ReviewHandedOver';
import { useReviewPersonHandover } from '../handover/reviewPersonHandover';
import type { ReviewHandoverAttempt } from '../handover/reviewHandover';
import { ReviewLimitReached, ReviewRoundThreads, type ReviewWayOn } from './ReviewLimitReached';
import { countOpenReviewFindings, isOpenReviewFinding, reviewFindingNeedsDecision } from '../finding/reviewFindingRoots';
import { presentReviewFindingsError } from '../finding/reviewFindingsError';
import { projectReviewRoundThreads } from './reviewRoundThreads';
import { projectReviewImproveGlance, projectReviewImproveState, reviewImproveLeftWork } from './reviewImprove';
import { readRunningReviewerRuns, readRunningTesters, type RunningReviewerRun } from '../runningReviewerProgress';
import { refreshWorkflowRunsByIds } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useWorkflowInlineRunControls, useWorkflowInlineRunInvocations } from '@/components/workflows/run/useWorkflowInlineRunControls';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { formatReviewRequesterByline, reviewRequesterPrincipal } from '../reviewRequesterPresentation';
import { useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { withInlineCode } from '@/components/ui/text/InlineCode';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { NavigationChromeTitle } from '@/components/ui/layout/navigationTitleChrome';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { ReviewTryItFindingLink } from '../tryIt/ReviewTryItFindingLink';
import { readTryItStepRouteParam, writeTryItStepRouteParam } from '../tryIt/tryItStepRoute';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { readReviewNextCode } from './useReviewCheckout';
import { ReviewTryItShortcuts } from '../tryIt/ReviewTryItShortcuts';
import { readFindingTryItSteps, saysWhatWasTried, useReviewTryIt } from '../tryIt/useReviewTryIt';
import { useTryItFeaturePages } from '../tryIt/useTryItFeaturePages';
import { ReviewTryItAdded } from '../tryIt/ReviewTryItAdded';
import { ReviewTryItChosen } from '../tryIt/ReviewTryItChosen';
import { useAddedTryItExpectations, type RunningTester } from '../tryIt/useAddedTryItExpectations';
import { useHowToTryOffer } from '../howToTry/useHowToTryOffer';
import { ReviewPagePluginContent } from '../plugins/ReviewPluginContent';
import type { PluginReviewPageSelection } from '@/components/plugins/pages/pluginPageRoute';

import {
  ReviewDetailState,
  ReviewDetailView,
  ReviewQualityLines,
  type ReviewDetailParticipant,
  type ReviewDetailRound,
  type ReviewDetailRoundGroup,
  type ReviewDetailTab,
  type ReviewDetailTabId,
} from './ReviewDetailView';

/** Whether an opened Artifact is a Review: its header names the Review kind. */
export function isReviewArtifact(
  artifact: Pick<DecryptedArtifact, 'header' | 'rawHeader'>,
): boolean {
  return (artifact.rawHeader ?? artifact.header)?.kind === REVIEW_ARTIFACT_KIND_V1;
}

const ReviewFindingCodeCorner = React.lazy(() => import('../finding/ReviewFindingBody').then(module => ({ default: module.ReviewFindingCodeCorner })));
const ReviewChangesHost = React.lazy(() => import('../ReviewChangesHost').then(module => ({ default: module.ReviewChangesHost })));
const ReviewTryItReport = React.lazy(() => import('../tryIt/ReviewTryItReport').then(module => ({ default: module.ReviewTryItReport })));
const ReviewRequestChangesPanel = React.lazy(() => import('./ReviewRequestChangesPanel')
  .then(module => ({ default: module.ReviewRequestChangesPanel })));
const ReviewSubmitPanel = React.lazy(() => import('./ReviewSubmitPanel').then(module => ({ default: module.ReviewSubmitPanel })));
const ReviewPeopleEditor = React.lazy(() => import('./ReviewPeopleEditor').then(module => ({ default: module.ReviewPeopleEditor })));
const ReviewActivityFeed = React.lazy(() => import('./ReviewActivityFeed').then(module => ({ default: module.ReviewActivityFeed })));
const ReviewActivityLoading = React.lazy(() => import('./ReviewActivityFeed').then(module => ({ default: module.ReviewActivityLoading })));

type ReviewRecordRound = ReviewArtifactV1['rounds'][number];

/** A reviewer's Agent mark: its run's Agent once read, else the Agent its recorded name is; otherwise its name stands alone. */
function ReviewerMark(props: Readonly<{ reviewer: Pick<ReviewRoundReviewer, 'agentId' | 'run'>; size?: number }>) {
  const { theme } = useUnistyles();
  const agentId = props.reviewer.run ? resolveExecutionRunAgentMarkId(props.reviewer.run.backendTarget, theme) : props.reviewer.agentId;
  return agentId ? <AgentIcon agentId={agentId} size={props.size ?? ICON_SIZE.sm} /> : null;
}

/**
 * The opened record's rounds as the page draws them: who reviewed, each by name with how it ended (its findings once
 * it finished), from the round's one per-reviewer reading (`projectReviewRoundReviewers`). How the round as a whole
 * ended is said once, by the glance and the notice line, so the row does not repeat it.
 */
export function projectRound(
  round: ReviewRecordRound,
  reads?: ReadonlyMap<string, ReviewRoundReviewerRead>,
  roster?: ReturnType<typeof reviewRosterOf>,
  precomputed?: Readonly<{
    reviewers: readonly ReviewRoundReviewer[];
    unfinished: readonly ReviewRetriedReviewer[];
  }>,
  findingWindow?: RoundFindingCheckWindow & Readonly<{ reviewerCounts?: ReadonlyMap<string, ReviewReviewerFindingCount> | null }>,
): ReviewDetailRound {
  const coverage = round.subjectCoverage;
  const facts = { ordinal: round.ordinal, state: round.state,
    ...(coverage ? { size: { fileCount: coverage.totalFiles,
      ...(coverage.lineChanges ? { lineChanges: coverage.lineChanges } : {}) } } : {}),
    ...(findingWindow ? { findingChecks: projectReviewRoundFindingChecks(round, findingWindow, roster) } : {}) };
  const findingCounts = findingWindow?.reviewerCounts;
  // A round only people review has no agent or engine row; its people row says who was asked.
  if (round.reviewerIds.length === 0) return { ...facts, groups: [] };
  const reviewers = precomputed ? precomputed.reviewers : projectReviewRoundReviewers(round, reads, roster);
  if (reviewers.length === 0) return { ...facts, groups: [] };
  const unfinishedList = precomputed ? precomputed.unfinished : reviewRoundUnfinishedReviewers(round, reviewers);
  const unfinished = new Set(unfinishedList.map(reviewer => reviewer.reviewerId));
  // Places alone ("Reviewer 1 · Reviewer 2") repeat the count above them; the row names reviewers only when the round
  // recorded a name or a reviewer has an outcome to say.
  const saysMore = reviewers.some(reviewer => reviewer.named || reviewer.outcome !== null);
  // The round's one cause is the glance's fact; a reviewer that ended for that same cause only says it didn't finish.
  const roundCause = round.state === 'failed' ? reviewRoundFailureReason(reviewers) : null;
  // A finished reviewer's numbers: what it reported, and as a checker how many of its answers found the finding true.
  const countedOf = (reviewer: ReviewRoundReviewer): string | null => {
    const count = reviewer.outcome === 'completed' ? findingCounts?.get(reviewer.reviewerId) : undefined;
    return count ? joinHappierFacts(count.answered > 0 ? t('reviewWalkthrough.detail.reviewerVerified', { verified: count.verified, total: count.answered }) : null,
      count.found.size > 0 ? t('reviewWalkthrough.detail.findingsCount', { count: count.found.size }) : null) || null : null;
  };
  const participantOf = (reviewer: ReviewRoundReviewer, inStep = false): ReviewDetailParticipant => ({
    id: reviewer.reviewerId,
    // Under its step's row a reviewer goes by its name alone; the row already names the step (J5 N5).
    label: inStep ? reviewer.nameInStep ?? reviewer.name : reviewer.name,
    mark: reviewer.run || reviewer.agentId ? <ReviewerMark reviewer={reviewer} /> : null,
    // An older one-reviewer round that didn't finish says so on its card too, as its notice and Runs do (U8 R6 P11).
    state: reviewer.outcome === null ? unfinished.has(reviewer.reviewerId) ? reviewRoundReviewerOutcomeLabel('partial') : null
      : reviewer.outcome === 'completed' && reviewer.findingsCount !== null
        ? t('reviewWalkthrough.detail.findingsCount', { count: reviewer.findingsCount })
        : countedOf(reviewer) ?? (roundCause !== null && reviewer.outcome === 'failed' && reviewer.reason === roundCause
          ? reviewRoundReviewerOutcomeLabel('failed') : reviewRoundReviewerStateLabel(reviewer)),
    tone: reviewer.outcome === 'failed' ? 'failed'
      : reviewRoundReviewerWaitingLabel(reviewer) !== null || reviewer.outcome === 'partial' || unfinished.has(reviewer.reviewerId) ? 'attention' : null,
  });
  // Only a reviewer that failed marks its row as failed; one that answered in part marks it as partial.
  const endedAs = (members: readonly ReviewRoundReviewer[]) => members.some(reviewer => reviewer.outcome === 'failed') ? 'failed'
    : members.some(reviewer => reviewer.outcome === 'partial' || unfinished.has(reviewer.reviewerId)) ? 'partial' : 'done';
  // A finding two reviewers of a step reported is one finding of that step. A reviewer that didn't finish may have saved
  // only some of its findings, so its step has no number either.
  const stepFindings = (members: readonly ReviewRoundReviewer[]): string | null => {
    if (members.some(reviewer => reviewer.outcome !== 'completed')) return null;
    const found = new Set(members.flatMap(reviewer => [...findingCounts?.get(reviewer.reviewerId)?.found ?? []]));
    return found.size > 0 ? t('reviewWalkthrough.detail.findingsCount', { count: found.size }) : null;
  };
  // What the step did: its testers tried the app, a later step that answered findings checked them, and the first step or
  // one that reported findings reviewed. A later step that did neither yet is only counted.
  const stepTitle = (step: number, members: readonly ReviewRoundReviewer[]): string => {
    const crew = reviewRoundCrew(round, members.map(reviewer => reviewer.reviewerId));
    const counts = members.flatMap(reviewer => findingCounts?.get(reviewer.reviewerId) ?? []);
    if (crew === 'reviewers') {
      if (step > 0 && counts.some(count => count.answered > 0)) return t('reviewWalkthrough.detail.stepDoubleChecks', { step: step + 1 });
      if (step === 0 || counts.some(count => count.found.size > 0)) return t('reviewWalkthrough.detail.stepReviews', { step: step + 1 });
    }
    return t(REVIEW_CREW_WORDS.step[crew], { step: step + 1, count: members.length });
  };
  // A round run in steps draws one row per step (lab detail-rounds), from the step each roster slot was admitted in.
  const steps = new Map<number, ReviewRoundReviewer[]>();
  for (const reviewer of reviewers) {
    const step = readReviewReviewerSlotV1(reviewer.reviewerId)?.stepIndex;
    if (step === undefined) { steps.clear(); break; }
    steps.set(step, [...(steps.get(step) ?? []), reviewer]);
  }
  if (steps.size > 1) return { ...facts,
    groups: [...steps.entries()].sort(([a], [b]) => a - b).map(([step, members]) => ({
      id: `step:${step + 1}`,
      title: stepTitle(step, members),
      status: members.some(reviewer => reviewer.outcome === 'running' || (reviewer.outcome === null && round.state === 'running')) ? 'running'
        : endedAs(members),
      detail: stepFindings(members),
      participants: members.map(reviewer => participantOf(reviewer, true)),
    })) };
  return {
    ...facts,
    groups: [
      {
        id: 'reviewers',
        title: t(REVIEW_CREW_WORDS.count[reviewRoundCrew(round)], {
          count: round.reviewerIds.length,
        }),
        status:
          round.state === 'running'
            ? 'running'
            : round.state === 'failed'
              ? 'failed'
              : round.state === 'partial' || round.state === 'cancelled'
                ? endedAs(reviewers) === 'failed' ? 'failed' : 'partial'
                : 'done',
        participants: !saysMore ? [] : reviewers.map(reviewer => participantOf(reviewer)),
      },
    ],
  };
}

/** How many of a running round's reviewers have ended (lab detail-running "1 of 2 reviewers done"). */
function reviewersDoneOf(reviewers: readonly ReviewRoundReviewer[] | undefined) {
  return reviewers ? { done: reviewers.filter(reviewer => reviewer.outcome !== null && reviewer.outcome !== 'running').length,
    total: reviewers.length } : undefined;
}

/** The row and page show the person's own decision alongside the opened round's findings. */
function reviewFindingFixedWords(row: DetailFindingRow, comment: ReviewCommentV1 | undefined): string | undefined {
  if (hasCheckedFindingFix(row)) return t('reviewWalkthrough.detail.fixedChecked');
  // What a later round found again isn't fixed: the row says where it stands, and its history keeps the Fixed.
  if (!row.fixed || row.foundAgain) return undefined;
  // The originating round may name the implementation commit as history.
  if (row.isFindingOriginRound && row.fixCommit) {
    return t('reviewWalkthrough.detail.fixedIn', { sha: formatCodeCommitShortOid(row.fixCommit) });
  }
  const resolution = comment && latestReviewFindingStateTransitionV1(comment);
  return resolution?.toState === 'resolved' && resolution.transitionedBy.kind === 'user'
    ? t('reviewWalkthrough.detail.fixed')
    : undefined;
}

type DetailFindingRow = ReturnType<typeof useReviewFindingsModel>['rows'][number];
type ImplementableFindings = ReturnType<ReturnType<typeof useReviewFindingsModel>['implement']['eligible']>;

function hasCheckedFindingFix(row: DetailFindingRow): boolean {
  return row.fixed && !row.foundAgain && row.fixCheck?.kind === 'checked';
}

/** What was marked fixed stays so when a round finds it again; the row then offers to open it. */
function isFixedButFoundAgain(row: Pick<DetailFindingRow, 'fixed' | 'appearance'>): boolean {
  return row.fixed && row.appearance === 'still_there';
}
type FindingRowProps = React.ComponentProps<typeof ReviewFindingRow>;
type FindingHistory = NonNullable<FindingRowProps['seenBefore']>;
type FindingConversation = ReturnType<typeof useReviewFindingsModel>['openedConversation'];

function createFindingExpansion(openRowId: string | null, history: FindingHistory) {
  const listeners = new Map<string, Set<() => void>>();
  let conversation: FindingConversation = null;
  return {
    subscribe(rowId: string, listener: () => void) {
      const rowListeners = listeners.get(rowId) ?? new Set<() => void>();
      rowListeners.add(listener);
      listeners.set(rowId, rowListeners);
      return () => {
        rowListeners.delete(listener);
        if (rowListeners.size === 0) listeners.delete(rowId);
      };
    },
    get(rowId: string) {
      return openRowId === rowId ? history : undefined;
    },
    getConversation(rowId: string) {
      return openRowId === rowId && conversation?.rowId === rowId ? conversation : null;
    },
    update(rowId: string | null, nextHistory: FindingHistory, nextConversation: FindingConversation) {
      if (rowId === openRowId && nextHistory === history && nextConversation === conversation) return;
      const previous = openRowId;
      openRowId = rowId;
      history = nextHistory;
      conversation = nextConversation;
      if (previous !== null && previous !== rowId) {
        for (const listener of listeners.get(previous) ?? []) listener();
      }
      if (rowId !== null) {
        for (const listener of listeners.get(rowId) ?? []) listener();
      }
    },
  };
}

/** "by you, 4m ago · History": who decided the opened finding, opening its earlier decisions and fixes in place. */
function ReviewFindingDecisionHistory(props: Readonly<{
  comment: ReviewCommentV1;
  viewerAccountId: string | null;
  serverId: string | null;
  names: ReadonlyMap<string, string> | null;
}>) {
  const [open, setOpen] = React.useState(false);
  const { renderCaret, renderLabel, focusColor } = useCoreDisclosureToggleBinding();
  const note = reviewFindingDecidedNote(props.comment, props.viewerAccountId);
  const events = React.useMemo(() => open ? projectReviewFindingActivity(props.comment) : NO_ACTIVITY,
    [open, props.comment]);
  const actors = React.useMemo(() => events.flatMap(({ actor }) => actor?.kind === 'account' && actor.accountId !== props.viewerAccountId
    ? [{ kind: 'account' as const, accountId: actor.accountId }] : []), [events, props.viewerAccountId]);
  const { names } = useSharePrincipalNames(open ? actors : null, props.serverId, props.names ?? undefined);
  if (!note) return null;
  return <>
    <HappierDisclosureToggle label={joinHappierFacts(note, t('common.history'))} open={open}
      onPress={() => setOpen(value => !value)} caret={renderCaret(open)} renderLabel={renderLabel} focusColor={focusColor}
      testID={`review-finding-decision-history:${props.comment.id}`} />
    {open ? <React.Suspense fallback={<ReviewActivityLoading />}>
      <ReviewActivityFeed events={events} viewerAccountId={props.viewerAccountId} names={names} accessibilityLabel={t('common.history')} ofOneFinding />
    </React.Suspense> : null}
  </>;
}

const NO_FINDING_FACTS: readonly string[] = Object.freeze([]);
const NO_TESTER_SESSIONS: readonly string[] = Object.freeze([]);
const ReviewDetailFindingRow = React.memo(function ReviewDetailFindingRow(props: Readonly<{
  row: DetailFindingRow;
  reviewId: string;
  serverId: string | null;
  divided: boolean;
  roundOrdinal: number;
  scopeAttribution: Parameters<typeof reviewFindingFacts>[0]['scopeAttribution'];
  besidePreExisting: boolean;
  historyFacts: readonly string[];
  expansion: ReturnType<typeof createFindingExpansion>;
  comment: ReviewCommentV1 | undefined;
  viewerAccountId: string | null;
  names: ReadonlyMap<string, string> | null;
  checkerVerdict: ReviewFindingCheckerVerdict | undefined;
  titleForComment: (commentId: string) => string | undefined;
  onOpenFinding: (commentId: string) => void;
  suggestionReviewers: Parameters<typeof reviewFindingSuggestions>[1];
  check: ReviewFindingCheckView | null;
  pendingQuestion: FindingRowProps['pendingQuestion'];
  selection: ReviewFindingsRowSelection | undefined;
  onDecide: FindingRowProps['onDecide'];
  unsavedChoice: FindingRowProps['unsavedChoice'];
  onReopen: FindingRowProps['onReopen'];
  onAsk: FindingRowProps['onAsk'];
  onCreateTask: FindingRowProps['onCreateTask'];
  onToggleExpanded: FindingRowProps['onToggleExpanded'];
}>) {
  const { row, expansion } = props;
  const subscribe = React.useCallback((listener: () => void) => expansion.subscribe(row.rowId, listener), [expansion, row.rowId]);
  const getSnapshot = React.useCallback(() => expansion.get(row.rowId), [expansion, row.rowId]);
  const seenBefore = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const getConversation = React.useCallback(() => expansion.getConversation(row.rowId), [expansion, row.rowId]);
  const conversation = React.useSyncExternalStore(subscribe, getConversation, getConversation);
  const expanded = seenBefore !== undefined;
  const context = React.useMemo(() => props.serverId
    ? { reviewId: props.reviewId, commentId: row.rowId, serverId: props.serverId } : undefined,
  [props.reviewId, props.serverId, row.rowId]);
  const facts = React.useMemo(() => [...reviewFindingFacts({ appearance: row.appearance, reworded: row.reworded, reopened: row.reopened && !row.fixed,
    roundOrdinal: props.roundOrdinal, scopeAttribution: props.scopeAttribution, besidePreExisting: props.besidePreExisting, checkerVerdict: props.checkerVerdict, fixCheck: row.fixCheck }), ...props.historyFacts],
  [row.fixCheck, row.appearance, row.reworded, row.reopened, row.fixed, props.roundOrdinal, props.scopeAttribution, props.besidePreExisting, props.checkerVerdict, props.historyFacts]);
  const suggestions = expanded ? reviewFindingSuggestions(props.comment, props.suggestionReviewers) : [];
  return <ReviewFindingRow rowId={row.rowId} finding={row.finding} currentBodyMarkdown={row.currentBodyMarkdown}
    reviewContext={context} seenBefore={seenBefore} excerptOf={props.comment?.anchor.kind === 'doc_passage' ? props.comment : undefined} attribution={row.attribution} reviewers={row.reviewers}
    original={row.original} density="page" divided={props.divided} decision={row.decision}
    decisionEditable={row.decisionEditable} decisionDisabled={!row.decidable} decisionNote={null}
    decisionHistory={expanded && props.comment ? <>
      <FindingSuggestionReasons findingId={row.rowId} suggestions={suggestions} showGuidance={row.decision === 'undecided' && row.decisionEditable !== false && row.decidable}
        titleForComment={props.titleForComment} onOpenFinding={props.onOpenFinding} />
      <ReviewTryItFindingLink comment={props.comment} serverId={props.serverId} />
      <ReviewFindingDecisionHistory key={props.comment.id} comment={props.comment}
        viewerAccountId={props.viewerAccountId} serverId={props.serverId} names={props.names} />
    </> : null}
    resolution={reviewFindingFixedWords(row, props.comment) ?? null} onDecide={props.onDecide} unsavedChoice={props.unsavedChoice}
    onReopen={isFixedButFoundAgain(row) ? props.onReopen : undefined}
    followUp={row.followUp ?? conversation?.followUp ?? null} threadEntries={row.threadEntries} pendingQuestion={props.pendingQuestion}
    expanded={expanded} onToggleExpanded={props.onToggleExpanded} askContext={row.askContext ?? conversation?.askContext ?? null}
    onAsk={props.onAsk} onCreateTask={props.onCreateTask} facts={facts} check={props.check} selection={props.selection} />;
});

const VERDICT_KEYS = {
  approve: 'reviewWalkthrough.detail.verdictApproved',
  request_changes: 'reviewWalkthrough.detail.verdictChangesRequested',
  comment: 'reviewWalkthrough.detail.verdictCommented',
} as const satisfies Record<ReviewVerdictKindV1, string>;

const EMPTY_PRINCIPALS: readonly PrincipalRefV1[] = Object.freeze([]);
const NO_ACTIVITY: readonly ReviewActivityEvent[] = Object.freeze([]);

/** Every person the opened Review names, resolved in the page's existing principal batch. */
export function humanPrincipals(human: ReviewHumanActionStateV1 | null, requesterAccountId: string | null, viewerAccountId: string | null): readonly PrincipalRefV1[] {
  if (!human && !requesterAccountId) return EMPTY_PRINCIPALS;
  const byKey = new Map<string, PrincipalRefV1>();
  if (requesterAccountId) {
    const principal: PrincipalRefV1 = { kind: 'account', accountId: requesterAccountId };
    byKey.set(sharePrincipalKey(principal), principal);
  }
  for (const request of human?.requests ?? []) byKey.set(sharePrincipalKey(request.principal), request.principal);
  for (const verdict of human?.verdicts ?? []) {
    const principal: PrincipalRefV1 = { kind: 'account', accountId: verdict.accountId };
    byKey.set(sharePrincipalKey(principal), principal);
  }
  return [...byKey.values()].filter(principal => principal.kind !== 'account' || principal.accountId !== viewerAccountId);
}

/**
 * The round's people: each requested reviewer with its own mark, Required or Optional, and what they did in
 * this round, plus retained verdict authors whose original request is no longer present. A verdict belongs
 * to its round; a person who answered an earlier round and not this one reads
 * "asked again". An earlier round only says who didn't answer. Eligibility to answer is the Review owner's `needsYou`, never re-derived here.
 */
export function projectPeople(input: Readonly<{
  human: ReviewHumanActionStateV1;
  round: number;
  names: ReadonlyMap<string, string> | null;
  viewerAccountId: string | null;
}>): ReviewDetailRoundGroup | null {
  const requests = input.human.requests.filter(request => request.roundOrdinal === input.round);
  const verdicts = input.human.verdicts.filter(verdict => verdict.roundOrdinal === input.round);
  if (requests.length === 0 && verdicts.length === 0) return null;
  const current = input.human.roundOrdinal === input.round;
  const waitingForViewer = current && input.human.needsYou.requestedVerdict;
  const waitingFor = current ? presentRequiredPeopleWaiting(input.human, input.names) : null;
  const presentPerson = (principal: PrincipalRefV1) => {
    const presented = presentSharePrincipal({ ref: principal, name: input.names?.get(sharePrincipalKey(principal)) ?? null,
      viewerAccountId: input.viewerAccountId });
    return {
      label: principal.kind === 'account' && principal.accountId === input.viewerAccountId
        ? t('reviewWalkthrough.detail.you') : presented.displayName,
      mark: presented.avatar ? <Avatar id={presented.avatar.id} imageUrl={presented.avatar.imageUrl ?? null} size={18} /> : null,
    };
  };
  const participants: ReviewDetailParticipant[] = requests.map(request => {
    const accountId = request.principal.kind === 'account' ? request.principal.accountId : null;
    const verdict = accountId ? verdicts.find(item => item.accountId === accountId) : undefined;
    const earlier = accountId ? input.human.verdicts.some(item => item.accountId === accountId && item.roundOrdinal < input.round) : false;
    const isViewer = accountId !== null && accountId === input.viewerAccountId;
    // A viewer the round waits for reads it once, on the row ("Waiting for you"), not again beside "You".
    const state = verdict ? t(VERDICT_KEYS[verdict.verdict])
      : isViewer && waitingForViewer ? null
        : request.awaitingRequiredResponse && !current ? t('reviewWalkthrough.detail.didNotAnswer')
        : earlier ? t('reviewWalkthrough.detail.askedAgain')
          : request.awaitingRequiredResponse ? t('reviewWalkthrough.detail.asked') : null;
    return {
      id: request.id,
      ...presentPerson(request.principal),
      qualifier: joinHappierFacts(request.requiredByPolicy ? t('reviewWalkthrough.requiredPeople.byRule')
        : request.required ? null : t('reviewWalkthrough.detail.optional'),
        request.needsAccess ? t('reviewWalkthrough.detail.needsAccess') : null) || null,
      body: verdict?.body,
      state,
      tone: verdict?.verdict === 'request_changes' ? 'attention' : null,
    };
  });
  for (const verdict of verdicts) {
    if (requests.some(request => request.principal.kind === 'account' && request.principal.accountId === verdict.accountId)) continue;
    participants.push({
      id: `verdict:${input.round}:${verdict.accountId}`,
      ...presentPerson({ kind: 'account', accountId: verdict.accountId }),
      state: t(VERDICT_KEYS[verdict.verdict]),
      body: verdict.body,
      tone: verdict.verdict === 'request_changes' ? 'attention' : null,
    });
  }
  return {
    id: 'people',
    title: t('reviewWalkthrough.detail.people'),
    detail: waitingForViewer ? t('reviewWalkthrough.detail.waitingForYou') : waitingFor?.label ?? null,
    detailTone: waitingForViewer ? 'attention' : null,
    // An earlier round somebody never answered isn't ticked off.
    status: waitingForViewer || waitingFor || (!current && requests.some(request => request.awaitingRequiredResponse)) ? 'waiting' : 'done',
    participants,
  };
}


/**
 * Known Reviews enter here with an existing Artifact or their id. The Review detail read bundles any
 * missing record, then joins it with metadata and people. The round's Changes come from its sealed
 * capture through the shared SCM review body; its runs open their own results.
 */
type ReviewDetailHostProps = Readonly<({ artifact: DecryptedArtifact; reviewId?: string }
  | { reviewId: string; artifact?: DecryptedArtifact | null }) & {
  serverId?: string;
  task?: TaskResourceAddressV1;
  openedContent?: OpenedArtifactViewContent;
  addressedScope?: ServerAccountScope;
  bodyState?: 'ready' | 'loading' | 'missing' | 'failed';
  onRetry?: () => void;
  pluginPageSelection?: PluginReviewPageSelection | null;
  focusThreadId?: string;
  /** The step a tester tried to open the QA tab at, as the address carries it. */
  step?: string;
  /** The address asks for that step before and after the change. */
  comparing?: boolean;
  /** The address asks for the undecided findings one at a time instead of the page. */
  oneByOne?: boolean;
  onDeleted?: () => void;
  /**
   * `embedded`: the Review is a section of another page (a pull request, FINALISE B3). It draws the round's quality
   * line and findings with the page's own rows, decisions, questions and paging, without the page's header and tabs.
   */
  presentation?: 'page' | 'embedded';
  /** The round to open on (a pull request's bound round); otherwise the last. */
  roundOrdinal?: number;
  /** The page's address holds the round: a round the person chooses goes there and comes back as `roundOrdinal`. */
  onChooseRound?: (ordinal: number) => void;
  observedHead?: string;
  renderNewRoundOffer?: (offer: Readonly<{ reviewedHead?: string; refusal?: ReviewNewRoundRefusalV1 | null; pending?: boolean;
    onReview: (scope: ReviewNewRoundScopeV1) => void }>) => React.ReactNode;
  /** `embedded`: the findings, or the state that stands in for them, are drawn; the page may show what follows them. */
  onSettled?: () => void;
}>;

/** Tell the embedding page in the same frame, so what it draws under the findings arrives with them. */
function useSettledReport(settled: boolean, onSettled: (() => void) | undefined): void {
  React.useLayoutEffect(() => { if (settled) onSettled?.(); }, [onSettled, settled]);
}

export function ReviewDetailHost(props: ReviewDetailHostProps): React.ReactElement {
  const router = useRouter();
  const reviewId = props.artifact?.id ?? props.reviewId ?? '';
  const artifactScope = useActiveServerAccountScope(props.artifact?.sourceServerId ?? null);
  const { binding: addressed, resolution } = useServerCredentialAccountScopeBinding(props.serverId);
  const scope = props.serverId === undefined
    ? props.addressedScope ?? (props.artifact ? artifactScope : undefined)
    : addressed?.scope ?? null;
  const needsRecord = typeof props.artifact?.body !== 'string';
  const revalidatingRecord = Boolean(props.artifact?.reviewContentValidator && !props.openedContent);
  const detail = useReviewDetail(reviewId, { scope,
    includeRecord: needsRecord || revalidatingRecord, openedContent: props.openedContent });
  const artifact = detail.data?.artifact !== undefined && (needsRecord || revalidatingRecord)
    ? detail.data.artifact : props.artifact;
  const record = React.useMemo((): ReviewArtifactV1 | null => {
    if (needsRecord || revalidatingRecord && detail.data?.record !== undefined) return detail.data?.record ?? null;
    if (typeof artifact?.body !== 'string') return null;
    try {
      return openReviewArtifactV1({ artifactId: artifact.id, header: artifact.rawHeader ?? artifact.header ?? {}, body: artifact.body });
    } catch {
      return null;
    }
  }, [needsRecord, revalidatingRecord, detail.data?.record, artifact?.body, artifact?.header, artifact?.id, artifact?.rawHeader]);
  const [tab, setTab] = React.useState<ReviewDetailTabId>(props.step ? 'qa' : 'findings');
  const presented = useLayoutPresentationActive();
  const commentServerId = detail.scope?.serverId;
  const commentAccountId = detail.scope?.accountId;
  const pendingContent = React.useMemo(() => (needsRecord || revalidatingRecord) && commentServerId && commentAccountId && reviewId
    ? openedReviewDetailContent({ serverId: commentServerId, accountId: commentAccountId }, reviewId)
    : undefined, [needsRecord, revalidatingRecord, commentServerId, commentAccountId, reviewId]);
  const openingRecord = needsRecord && (detail.status === 'idle' || detail.status === 'loading');
  const comments = useReviewComments({
    scope: detail.scope,
    reviewId: record?.reviewId ?? (openingRecord ? reviewId : null),
    openedContent: props.openedContent ?? pendingContent,
    enabled: presented && tab !== 'runs',
    loadAll: (tab === 'findings' || tab === 'qa') && props.presentation !== 'embedded' && !props.focusThreadId,
    addressedCommentId: props.focusThreadId,
  });
  // A link can name a Home this device doesn't know, is signed out of or can't read: that Home settles, never loads.
  const homeUnbound = props.serverId !== undefined && resolution.kind !== 'bound' && resolution.kind !== 'resolving';
  useSettledReport(homeUnbound || (!artifact && Boolean(detail.error ?? detail.data)), props.onSettled);
  if (homeUnbound) {
    return <UnboundSessionHomeScopeCard resolution={resolution} serverId={props.serverId} testIDPrefix="review-detail" />;
  }
  if (!artifact) {
    // Not found and not shared read alike, as on the Artifact page; a Team that asks for its sign-in is named below.
    if (detail.error?.code === 'review_not_found' && !readSignInTeamId(detail.error.details)) {
      return <ReviewDetailState kind="missing" reason={t('artifacts.notFoundReason')}
        onBackToArtifacts={props.presentation === 'embedded' ? undefined : () => router.push('/artifacts' as never)} />;
    }
    const failure = detail.error ?? detail.data?.recordFailure;
    return failure ? <ReviewReadFailure testID="review-detail:failed" failure={failure} onRetry={detail.refresh} serverId={detail.scope?.serverId} />
      : <ReviewDetailState kind={detail.data ? 'missing' : 'loading'} />;
  }
  return <ServerCredentialAccountScopeBindingProvider serverId={detail.scope?.serverId ?? null} state={detail.bindingState}>
    <OpenedReviewDetailHost {...props} artifact={artifact} detail={detail}
    record={record} tab={tab} setTab={setTab} presented={presented} comments={comments}
    bodyState={typeof artifact.body === 'string' ? 'ready' : detail.status === 'error' ? 'failed'
      : detail.data ? 'missing' : props.bodyState ?? 'loading'} onRetry={props.onRetry ?? detail.refresh} />
  </ServerCredentialAccountScopeBindingProvider>;
}

function OpenedReviewDetailHost(props: Omit<ReviewDetailHostProps, 'artifact' | 'bodyState' | 'onRetry'> & Readonly<{
  artifact: DecryptedArtifact;
  detail: ReturnType<typeof useReviewDetail>;
  record: ReviewArtifactV1 | null;
  tab: ReviewDetailTabId;
  setTab: (tab: ReviewDetailTabId) => void;
  presented: boolean;
  comments: ReturnType<typeof useReviewComments>;
  bodyState: 'ready' | 'loading' | 'missing' | 'failed';
  onRetry: () => void;
}>): React.ReactElement {
  const { artifact, record, detail, tab, setTab: showTab, presented, comments, step, task } = props;
  const router = useRouter();
  // Changes and Walkthrough are two tabs on one retained comparison; it keeps the view it was left in.
  const [changesView, setChangesView] = React.useState<'files' | 'walkthrough'>(tab === 'walkthrough' ? 'walkthrough' : 'files');
  const setTab = React.useCallback((next: ReviewDetailTabId) => {
    showTab(next);
    if (next === 'changes' || next === 'walkthrough') setChangesView(next === 'changes' ? 'files' : 'walkthrough');
    // The address names a step only while it is shown, so a reload stays here and the same step can be opened again.
    if (next !== 'qa' && step) router.setParams({ step: undefined, compare: undefined });
  }, [router, showTab, step]);
  const scope = detail.scope;
  const noticeServerIds = React.useMemo(() => {
    const id = artifact.sourceServerId ?? scope?.serverId;
    return id ? [id] : [];
  }, [artifact.sourceServerId, scope?.serverId]);
  const readFailure = detail.error ?? detail.data?.recordFailure;
  const homeNotice = <HomeReachabilityGate variant="line" presentation="inline"
    relevantServerIds={noticeServerIds}>
    {readFailure ? <ReviewReadFailure testID="review-detail:metadata-failure" size="line"
      failure={readFailure} onRetry={detail.refresh} /> : null}
  </HomeReachabilityGate>;
  const homeUnreachable = useFailureExplainedByUnreachableHome(noticeServerIds);
  const review = detail.data?.review ?? null;
  const human = detail.data?.human ?? null;
  const personPending = Boolean(scope) && !detail.data && (detail.status === 'idle' || detail.status === 'loading');
  const lastOrdinal = record?.rounds.at(-1)?.ordinal ?? 1;
  const [selected, setSelected] = React.useState<number | null>(null);
  const selectedRound = selected ?? props.roundOrdinal ?? lastOrdinal;
  const openOneByOne = React.useCallback(() => {
    router.push(reviewViewRoute(artifact.id, { serverId: scope?.serverId, task, roundOrdinal: selectedRound, oneByOne: true }) as never);
  }, [router, artifact.id, scope?.serverId, selectedRound, task]);
  const embedded = props.presentation === 'embedded';
  const [openFinding, setOpenFinding] = React.useState<string | null>(props.focusThreadId ?? null);
  const correctionKey = props.task && detail.lifetime
    ? JSON.stringify([scope?.serverId, scope?.accountId, artifact.id, selectedRound, props.task.ownerAccountId, props.task.taskId]) : null;
  const [openedSubmit, setOpenedSubmit] = React.useState<Readonly<
    { scope: ServerAccountScope; human: ReviewHumanActionStateV1 } | { correctionKey: string }
  > | null>(null);
  const submitDraft = openedSubmit && 'human' in openedSubmit && openedSubmit.human.reviewId === artifact.id
    && areServerAccountScopesEqual(openedSubmit.scope, scope) ? openedSubmit : null;
  const correctionOpen = correctionKey !== null && openedSubmit && 'correctionKey' in openedSubmit && openedSubmit.correctionKey === correctionKey;
  const openSubmit = () => {
    if (scope && human && !submitDraft) setOpenedSubmit({ scope, human });
  };
  const [peopleOpen, setPeopleOpen] = React.useState(false);
  const selectionKey = JSON.stringify([scope?.serverId, scope?.accountId, artifact.id, selectedRound]);
  const canEdit = readArtifactAccessCapabilities(artifact).canEdit;
  const draftRound = submitDraft?.human.roundOrdinal;
  const canSendDraft = human && human.roundOrdinal === draftRound && lastOrdinal <= human.roundOrdinal
    && (canEdit || human.needsYou.canSubmitVerdict);
  const [changesReviewer, setChangesReviewer] = React.useState<Readonly<{ key: string; engineId: string | null }>>({ key: selectionKey, engineId: null });
  const selectedChangesReviewer = changesReviewer.key === selectionKey ? changesReviewer.engineId : null;
  const requester = reviewRequesterPrincipal(record?.requestedBy, scope?.serverId);
  const requesterAccountId = requester?.accountId ?? null;
  const principals = React.useMemo(() => humanPrincipals(human, requesterAccountId, scope?.accountId ?? null), [human, requesterAccountId, scope?.accountId]);
  // The Review's own read names its owner, also to somebody who shares no Team with them any more.
  const ownerNames = React.useMemo(() => artifact.ownerAccountId && artifact.ownerDisplayName
    ? new Map([[sharePrincipalKey({ kind: 'account', accountId: artifact.ownerAccountId }), artifact.ownerDisplayName]])
    : undefined, [artifact.ownerAccountId, artifact.ownerDisplayName]);
  const { names: currentNames } = useSharePrincipalNames(!embedded && !personPending && principals.length > 0 ? principals : null, scope?.serverId ?? null, ownerNames);
  // The Review's own read says whom the current round asked; an earlier round's requests are read when it is opened.
  const earlierRound = useScopedSharingRead(!embedded && human && selectedRound < human.roundOrdinal
    ? JSON.stringify([artifact.id, selectedRound]) : null, scope?.serverId ?? null,
  (readScope, signal) => readReviewRoundRequests(readScope, artifact.id, selectedRound, signal));
  const earlierRequests = earlierRound.value;
  const earlierHuman = React.useMemo(() => human && earlierRequests ? { ...human, requests: [...earlierRequests] } : null, [earlierRequests, human]);
  const earlierPrincipals = React.useMemo(() => humanPrincipals(earlierHuman, null, scope?.accountId ?? null), [earlierHuman, scope?.accountId]);
  const { names } = useSharePrincipalNames(earlierPrincipals.length > 0 ? earlierPrincipals : null, scope?.serverId ?? null, currentNames ?? undefined);
  const humanActions = useReviewHumanActions(scope, human);
  const storedRound = record?.rounds.find((item) => item.ordinal === selectedRound) ?? record?.rounds.at(-1);
  const isDocumentReview = storedRound?.subject?.kind === 'document' || review?.subjectKind === 'document';
  const { binding } = useServerCredentialAccountScopeBinding(scope?.serverId);
  const runningWorkflowRunId = storedRound?.state === 'running'
    ? reviewRoundWorkflowRunId(storedRound, detail.data?.review.workflowRunId) : null;
  const [reviewerRuns, setReviewerRuns] = React.useState<WorkflowReviewerRuns>();
  const liveReviewers = reviewerRuns?.runId === runningWorkflowRunId && reviewerRuns?.lifetime === binding ? reviewerRuns : undefined;
  const reviewerOutcomes = React.useMemo(() => {
    if (!liveReviewers?.tryItOutcomes.length) return storedRound?.reviewerOutcomes;
    const outcomes = new Map(storedRound?.reviewerOutcomes?.map(outcome => [outcome.reviewerId, outcome]));
    for (const outcome of liveReviewers.tryItOutcomes) outcomes.set(outcome.reviewerId, outcome);
    return [...outcomes.values()];
  }, [liveReviewers?.tryItOutcomes, storedRound?.reviewerOutcomes]);
  const hasTester = reviewerOutcomes?.some(outcome => saysWhatWasTried(outcome.tryIt)) ?? false;
  const reportedTryItIds = React.useMemo(() => new Set(reviewerOutcomes?.flatMap(({ tryIt }) =>
    tryIt?.scenarios.map(({ scenarioId }) => scenarioId) ?? [])), [reviewerOutcomes]);
  const addedTryIt = useAddedTryItExpectations({ lifetime: binding, reviewId: artifact.id, roundOrdinal: storedRound?.ordinal ?? selectedRound,
    ended: storedRound !== undefined && storedRound.state !== 'running', enabled: canEdit && !embedded && presented,
    testers: liveReviewers?.testers, reportedIds: reportedTryItIds });
  const hasQa = hasTester || addedTryIt.canAdd || addedTryIt.expectations.length > 0;
  // Only a captured comparison has a Walkthrough (a Document, or an older round, has none).
  const hasWalkthrough = Boolean(storedRound?.comparisonCapture);
  // A round nobody tried the app for has no QA tab, whatever the address or the round before it said.
  const activeTab = (tab === 'qa' && !hasQa) || (isDocumentReview && (tab === 'changes' || tab === 'walkthrough'))
    ? 'findings' : tab === 'walkthrough' && !hasWalkthrough ? 'changes' : tab;
  const showsChanges = activeTab === 'changes' || activeTab === 'walkthrough';
  const roster = React.useMemo(() => record ? reviewRosterOf(record.rounds) : undefined, [record]);
  const directRun = canEdit && storedRound?.state === 'running' && !runningWorkflowRunId
    ? storedRound.runs.find(run => run.kind === 'execution') : undefined;
  const canRecoverFromDirectRun = !runningWorkflowRunId && readRunningDirectReviewRun(storedRound) !== undefined;
  const liveReviewerRuns = liveReviewers?.runs;
  const reviewerReferences = React.useMemo(() => {
    if (!liveReviewerRuns?.length) return storedRound?.runs;
    const storedRunIds = new Set(storedRound?.runs.map(ref => ref.runId));
    return [...storedRound?.runs ?? [], ...liveReviewerRuns.flatMap(({ source }) => storedRunIds.has(source.runId) ? [] : [{
      kind: 'execution' as const, runId: source.runId,
      ...('sessionId' in source ? { sessionId: source.sessionId } : { machineId: source.machineId }),
    }])];
  }, [liveReviewerRuns, storedRound?.runs]);
  // One scoped native Run read serves progress, questions, Stop and terminal recovery.
  const questionRuns = useReviewQuestionRuns({ runs: reviewerReferences, round: storedRound, roster, accountLifetime: binding,
    canFollowUp: canEdit,
    enabled: presented && (activeTab === 'findings' || canRecoverFromDirectRun
      || runningWorkflowRunId !== null
      || (storedRound?.state === 'running' && (!showsChanges || directRun !== undefined))),
    includeStructured: !showsChanges });
  const questionRunsLoading = questionRuns.state.kind === 'loading' && questionRuns.members.length === 0;
  // A record that can't be read asks for no findings; its own notice stands instead. A reviewer's questions and overview
  // stand around the findings, so they count as well.
  useSettledReport((!record || comments.status === 'loaded' || comments.status === 'failed')
    && !questionRunsLoading, props.onSettled);
  const round = React.useMemo(() => canRecoverFromDirectRun
    ? projectDirectReviewRoundEnd(storedRound, questionRuns.runs) : storedRound,
  [canRecoverFromDirectRun, storedRound, questionRuns.runs]);
  const presentedRecord = React.useMemo(() => record && round && round !== storedRound
    ? { ...record, rounds: record.rounds.map(item => item === storedRound ? round : item) }
    : record, [record, round, storedRound]);
  const qualityAggregation = useScopedAccountSetting(scope, 'reviewQualityAggregation');
  const roundQuality = React.useMemo(() => describeReviewRoundQualityV1(round, qualityAggregation), [round, qualityAggregation]);
  // Show all names each scored reviewer through the round section's name owner (`reviewRoundReviewerIdentity`): its
  // recorded name, else the name the score kept, else its place ("Reviewer 2").
  const qualityReviewers = React.useMemo(() => round ? roundQuality.reviewers.map(reviewer => {
    const identity = reviewRoundReviewerIdentity(round, reviewer.reviewerId, roster);
    return { ...reviewer, displayName: identity.named ? identity.name : reviewer.displayName ?? identity.name };
  }) : roundQuality.reviewers, [roster, round, roundQuality.reviewers]);
  const capture = round?.comparisonCapture ?? null;
  const asksOnPullRequest = !task && !embedded && Boolean(detail.lifetime) && capture?.input.source.kind === 'pullRequest';
  // Request changes carries the chosen findings, so whoever may ask for them may choose; deciding them stays with Can edit.
  const canSelect = !embedded && (canEdit || correctionKey !== null || asksOnPullRequest);
  const selectionStore = useListMultiSelectionController({ scopeKey: selectionKey, rows: 'collection', enabled: canSelect });
  useListSelectionBarPresence(canEdit && !embedded ? selectionStore : null);
  // Selection is a mode behind Select (lab `detail-bulk`): rows show only their status glyph until it starts.
  const selecting = React.useSyncExternalStore(selectionStore.subscribe, () => {
    const selection = selectionStore.getSnapshot();
    return selection.scopeKey === selectionKey && selection.isSelectionMode;
  });
  const { openResource } = useOpenResource({ serverId: scope?.serverId, expectedAccountId: scope?.accountId });
  const openPullRequestPublication = asksOnPullRequest && capture
    ? async () => {
      const lifetime = detail.lifetime;
      if (!lifetime?.isCurrent()) return;
      const commentIds = Array.from(selectionStore.getSnapshot().selectedKeys);
      const result = await captureScmComparisonForSession({
        machineId: capture.target.machineId,
        serverId: lifetime.scope.serverId,
        scope: lifetime.scope,
        comparisonSessionId: resolveReviewSourceSessionIdV1(capture),
        shouldContinue: () => lifetime.isCurrent(),
        input: { ...capture.input, projection: { kind: 'index', limit: 1 } },
      });
      if (!lifetime.isCurrent()) return;
      if (!result.success) {
        alertActionExecutionFailure({ ok: false, errorCode: result.errorCode ?? 'result_unavailable', error: result.error });
        return;
      }
      const url = result.comparison.pullRequest?.url;
      if (!url || !await openResource({ kind: 'pullRequest', url,
        publishReview: { reviewId: artifact.id, commentIds, roundOrdinal: selectedRound, verdict: 'requestChanges' } })) {
        alertActionExecutionFailure({ ok: false, errorCode: 'result_unavailable' });
      }
    } : undefined;
  const audienceResource = React.useMemo(() => ({ artifactId: artifact.id, header: {}, ownerAccountId: artifact.ownerAccountId,
    access: artifact.access, ...(artifact.publicAudience ? { publicAudience: artifact.publicAudience } : {}) }),
  [artifact.access, artifact.id, artifact.ownerAccountId, artifact.publicAudience]);
  const audience = useArtifactAudience(embedded ? null : audienceResource, props.addressedScope?.serverId ?? artifact.sourceServerId);
  const lastRoundPeople = React.useMemo(
    () => human ? projectPeople({ human, round: lastOrdinal, names, viewerAccountId: scope?.accountId ?? null }) : null,
    [human, lastOrdinal, names, scope?.accountId],
  );
  const newRoundPeople = React.useMemo(() => {
    if (!canEdit || !human) return [];
    return lastRoundPeople?.participants.flatMap(person => {
      const request = human.requests.find(request => request.id === person.id);
      return request ? [{ id: person.id, label: person.label, mark: person.mark,
        continuity: 'asked_again' as const, required: request.required }] : [];
    }) ?? [];
  }, [canEdit, human, lastRoundPeople]);
  const previousRound = presentedRecord?.rounds.at(-1);
  const documentSubject = previousRound?.subject;
  const documentId = canEdit && binding && previousRound?.state !== 'running' ? documentSubject?.artifactId : undefined;
  const documentHead = useArtifactBody(documentId ?? '', null, {
    readPolicy: 'addressed', lifetime: binding ?? undefined, readMissing: documentId !== undefined,
  });
  const newestVersion = documentHead.result?.artifact.bodyVersion;
  const nextSubject = React.useMemo(() => documentSubject && newestVersion !== undefined
    ? { ...documentSubject, bodyVersion: newestVersion } : undefined, [documentSubject, newestVersion]);
  const newRound = useReviewNewRound({ scope, record: presentedRecord, canEdit,
    people: newRoundPeople, observedHead: props.observedHead, subject: nextSubject });
  // A Review that fixes and reviews again works between its rounds too: its Workflow says so, or why it stopped.
  const latestRound = round?.ordinal === lastOrdinal ? round : undefined;
  const roundRunId = !embedded && presented && latestRound && latestRound.state !== 'running'
    ? reviewRoundWorkflowRunId(latestRound, detail.data?.review.workflowRunId) : null;
  const improveRunRead = useReviewImproveRun({ roundRunId, lifetime: binding,
    startedByViewer: requesterAccountId !== null && requesterAccountId === scope?.accountId });
  const { runId: improveRunId, row: improveRun, unreadable: correctionUnreadable, refresh: readCorrectionAgain } = improveRunRead;
  const improve = React.useMemo(() => projectReviewImproveState({ detail: improveRun?.detail, summary: improveRun?.summary, round: latestRound,
      hasFindings: (detail.data?.review.counts.total ?? 0) > 0 }),
  [detail.data?.review.counts.total, improveRun?.detail, improveRun?.summary, latestRound]);
  const continuationMachineId = improve === 'limit' && canEdit && improveRunRead.continuationSourceRunId
    ? improveRun?.detail?.run.machineId ?? null : null;
  const { reachability: continuationMachineReachability } = useMachinePresenceSummary(scope?.serverId, continuationMachineId, binding);
  const workerSessionId = detail.data?.review.sourceSessionId ?? '';
  const { agentId: workerAgentId } = useTranscriptSessionIdentity(presented && workerSessionId ? workerSessionId : null, scope?.serverId ?? null);
  const workerName = workerAgentId ? resolveAgentCatalogTitle(workerAgentId) : t('newSession.wizardSection.agent');
  const decide = React.useCallback((target: ReviewFindingDecisionTarget, decision: 'accept' | 'reject' | 'defer') =>
    comments.decide(target.comment.id, decision), [comments.decide]);
  const keepQuestion = React.useCallback((target: ReviewFindingDecisionTarget, body: string, clientMutationId?: string) =>
    comments.reply(target.comment.id, body, clientMutationId), [comments.reply]);
  const reopen = React.useCallback((target: ReviewFindingDecisionTarget) => comments.reopen(target.comment.id), [comments.reopen]);
  const openedFinding = React.useMemo(() => openFinding === null ? undefined
    : comments.comments.find(comment => comment.id === openFinding), [comments.comments, openFinding]);
  const openedReviewers = useFindingReviewers({ finding: openedFinding, round: storedRound, roster, accountLifetime: binding,
    enabled: presented && canEdit && activeTab === 'findings' });
  // The settled round already credits each engine reviewer to its Run. Index that roster once, without
  // loading Runs on open or repeating a round lookup for each finding.
  const suggestionReviewers = React.useMemo(() => {
    const indexed = new Map<string, { name: string | null; order: number }>();
    let order = 0;
    for (const round of record?.rounds ?? []) {
      const outcomes = new Map(round.reviewerOutcomes?.map(outcome => [outcome.reviewerId, outcome]));
      for (const reviewerId of round.reviewerIds) {
        const runId = outcomes.get(reviewerId)?.runId;
        if (!runId) continue;
        const reviewer = reviewRoundReviewerIdentity(round, reviewerId, roster);
        indexed.set(runId, { name: reviewer.named ? reviewer.name : null, order: order++ });
      }
    }
    return indexed;
  }, [record, roster]);
  const findingRound = React.useMemo(() => round && record ? { round: { reviewId: record.reviewId,
    roundOrdinal: round.ordinal, startedAt: round.startedAt, reviewerIds: round.reviewerIds, state: round.state,
    comparisonCapture: round.comparisonCapture, reviewedHead: round.reviewedHead, comparisonId: round.comparisonId,
    reviewerDisplayNames: round.reviewerDisplayNames, reviewerAgentIds: round.reviewerAgentIds,
    reviewerEngineIds: round.reviewerEngineIds }, comments: comments.comments,
    roster, rounds: record.rounds, implementationRunIds: record.implementationRunIds } : undefined,
  [comments.comments, record, roster, round]);
  const directRead = directRun ? questionRuns.runs.get(directRun.runId) : undefined;
  const sourceSessionId = detail.data?.review.sourceSessionId;
  const unlinked = useUnlinkedReviewRun({ lifetime: binding, reviewId: record?.reviewId ?? artifact.id, ordinal: storedRound?.ordinal,
    sessionId: canEdit && presented && storedRound?.state === 'running' && !runningWorkflowRunId
      && (!directRun || directRead?.unavailableReason) ? sourceSessionId ?? directRun?.sessionId : undefined });
  const controlRun = unlinked.kind === 'running' ? unlinked.run : directRead?.run && !directRead.unavailableReason
    && (isExecutionRunActive(directRead.run) || directRead.run.lifecycle?.state === 'recovering') ? directRun : undefined;
  const canControlDirectSessionRun = useSessionRunControlAccess(controlRun?.sessionId ?? null, scope?.serverId);
  const stoppableDirectRun = controlRun && (controlRun.sessionId == null || canControlDirectSessionRun) ? controlRun : undefined;
  const roundAbandoned = canEdit && round?.state === 'running' && round.ordinal === lastOrdinal && !runningWorkflowRunId
    && unlinked.kind !== 'running' && (round.runs.length > 0 ? round.runs.every(run => {
      const read = questionRuns.runs.get(run.runId);
      return read?.unavailableReason === 'run_missing' && unlinked.kind === 'ended'
        || (read?.run && !read.unavailableReason && !isExecutionRunActive(read.run) && read.run.lifecycle?.state !== 'recovering');
    }) : unlinked.kind === 'ended' || (!sourceSessionId && !round.subject && !round.comparisonCapture));
  const stoppableWorkflowRunId = runningWorkflowRunId ?? (improve === 'working' ? improveRunId : null);
  const stopTargetKey = presented ? (
    canEdit && stoppableWorkflowRunId ? JSON.stringify([selectionKey, stoppableWorkflowRunId])
      : stoppableDirectRun && binding ? JSON.stringify([selectionKey, stoppableDirectRun])
      : roundAbandoned && binding ? JSON.stringify([selectionKey, 'round']) : null
  ) : null;
  const [stopControl, setStopControl] = React.useState<Readonly<{ key: string; action: PageHeaderPrimaryAction }> | null>(null);
  const setStopAction = React.useCallback((action: PageHeaderPrimaryAction | null) => {
    if (stopTargetKey === null) return;
    setStopControl(current => action ? { key: stopTargetKey, action } : current?.key === stopTargetKey ? null : current);
  }, [stopTargetKey]);
  // Its reviewer ended on an accepted Stop; until the page reads the ended round, this is still that Stop.
  const [acceptedStopKey, setAcceptedStopKey] = React.useState<string | null>(null);
  const acceptStop = React.useCallback(() => setAcceptedStopKey(selectionKey), [selectionKey]);
  const stopAction = stopTargetKey === null || stopControl?.key !== stopTargetKey ? null
    : stopControl.action && roundAbandoned && acceptedStopKey === selectionKey
      ? { ...stopControl.action, title: t('workflows.run.stopping'), disabled: true } : stopControl.action;
  // Which of a running round's reviewers ended or wait for approval, from the same Workflow run Stop acts on.
  const [reviewerSteps, setReviewerSteps] = React.useState<ReviewerSteps>();
  const liveRunByReviewer = React.useMemo(() => new Map(liveReviewerRuns?.flatMap(({ reviewerId, source }) => {
    const run = questionRuns.runs.get(source.runId)?.run;
    return run?.status === 'running' ? [[reviewerId, run] as const] : [];
  })), [liveReviewerRuns, questionRuns.runs]);
  // A tester works in a Session of its own, and what that asks is known without opening it.
  const workingTesters = presented && round?.state === 'running' ? liveReviewers?.testers : undefined;
  const testerRequests = useSessionOpenRequests(scope?.serverId, workingTesters?.map(tester => tester.sessionId) ?? NO_TESTER_SESSIONS);
  const requestByReviewer = React.useMemo(() => new Map(workingTesters?.flatMap(({ reviewerId, sessionId }) => {
    const request = testerRequests.get(sessionId);
    return request ? [[reviewerId, request] as const] : [];
  })), [testerRequests, workingTesters]);
  const selectedRoundProjection = React.useMemo(() => {
    if (!round) return undefined;
    const reviewers = projectReviewRoundReviewers(round, questionRuns.runs, roster, reviewerSteps, liveRunByReviewer, requestByReviewer);
    const unfinished = reviewRoundUnfinishedReviewers(round, reviewers);
    return { reviewers, unfinished };
  }, [questionRuns.runs, liveRunByReviewer, requestByReviewer, reviewerSteps, roster, round]);
  const handoverTask = task ?? detail.data?.review.owningTask ?? undefined;
  const findings = useReviewFindingsModel<ReviewFindingsMember>({ members: questionRuns.members, record: findingRound, openedReviewers, task: handoverTask,
    reviewerCount: round?.reviewerIds.length ?? 0, scope, accountLifetime: binding,
    serverId: scope?.serverId ?? null, sessionId: null, canAct: canEdit, pending: comments.pending,
    onDecideComment: decide, onUndoDecision: comments.undoDecision, onReplyComment: keepQuestion, onRefreshComments: comments.refresh,
    onReopenComment: reopen, onBulkDecideComments: comments.decideMany });
  const commentById = React.useMemo(() => new Map(comments.comments.map(comment => [comment.id, comment])), [comments.comments]);
  const askPeople = React.useMemo(() => canEdit && humanActions.setReviewers ? <TextLinkButton size="meta"
    testID="review-detail:people:ask" label={t('reviewWalkthrough.detail.askPeople')} disabled={!humanActions.ready}
    onPress={() => setPeopleOpen(true)} /> : null, [canEdit, humanActions.ready, humanActions.setReviewers]);
  // Only the selected round's runs are read; other rounds name their reviewers from their own record. The reviewers'
  // projection stays apart from the People row, so a People read or an editor control landing re-projects nothing.
  const projectedRounds = React.useMemo(() => presentedRecord?.rounds.map(item => projectRound(
    item,
    item.ordinal === round?.ordinal ? questionRuns.runs : undefined,
    roster,
    item.ordinal === round?.ordinal ? selectedRoundProjection : undefined,
  )) ?? [], [questionRuns.runs, presentedRecord, roster, round?.ordinal, selectedRoundProjection]);
  const findingCounts = React.useMemo(() => round && round.state !== 'running' && comments.status === 'loaded' && !comments.cursor
    ? countReviewReviewerFindings(comments.comments, round) : null, [comments.comments, comments.cursor, comments.status, round]);
  const findingWindow = React.useMemo(() => ({
    comments: findings.rows.flatMap(row => {
      const comment = commentById.get(row.rowId);
      return comment ? [comment] : [];
    }),
    threadComments: comments.comments,
    complete: comments.status === 'loaded' && !comments.cursor && findings.unavailableFindings.length === 0,
    reviewerCounts: findingCounts,
  }), [commentById, comments.comments, comments.cursor, comments.status, findingCounts, findings.rows, findings.unavailableFindings.length]);
  // Only the opened round uses the findings read, so arrivals don't project the other rounds again.
  const countedRounds = React.useMemo(() => round && selectedRoundProjection && (findingWindow.comments.length > 0 || findingWindow.reviewerCounts)
    ? projectedRounds.map(item => item.ordinal === round.ordinal
      ? projectRound(round, undefined, roster, selectedRoundProjection, findingWindow) : item)
    : projectedRounds,
  [findingWindow, projectedRounds, roster, round, selectedRoundProjection]);
  const rounds = React.useMemo(() => countedRounds.map(item => {
    // The People row keeps its place (FINALISE B2): held while its read is on its way, and saying so when nobody was
    // asked, so the tabs under it never move when the read lands.
    const opensEarlier = item.ordinal === selectedRound && human !== null && item.ordinal < human.roundOrdinal;
    const people = personPending || (opensEarlier && earlierRound.resolving) ? { id: 'people', title: t('reviewWalkthrough.detail.people'), status: 'waiting' as const,
      participants: [], pending: true }
      : !human ? null
      : (item.ordinal === lastOrdinal ? lastRoundPeople
        : projectPeople({ human: opensEarlier && earlierHuman ? earlierHuman : human, round: item.ordinal, names, viewerAccountId: scope?.accountId ?? null }))
        ?? { id: 'people', title: t('reviewWalkthrough.detail.people'), status: 'waiting' as const, participants: [],
          // Unread, an earlier round doesn't claim that nobody was asked.
          note: opensEarlier && !earlierHuman ? undefined : t('reviewWalkthrough.detail.peopleNone'),
          action: askPeople && item.ordinal === human.roundOrdinal ? askPeople : undefined };
    return people ? { ...item, groups: [...item.groups, people] } : item;
  }), [askPeople, countedRounds, earlierHuman, earlierRound.resolving, human, lastOrdinal, lastRoundPeople, names, personPending, scope?.accountId, selectedRound]);
  const retryReviewers = round?.ordinal === lastOrdinal ? newRound.retry : null;
  const unfinishedReviewers = React.useMemo(
    () => (round?.state !== 'partial' ? [] : selectedRoundProjection?.unfinished ?? []),
    [round?.state, selectedRoundProjection],
  );
  // A reviewer its usage limit, sign-in or model stopped goes on with another Agent or model, in the latest round only.
  const retriedCrew = round ? reviewRoundCrew(round, unfinishedReviewers.map(reviewer => reviewer.reviewerId)) : 'reviewers';
  const stopTitle = improve === 'working' ? t('common.stop') : t(REVIEW_CREW_WORDS.stop[round ? reviewRoundCrew(round) : 'reviewers']);
  const stoppedEngines = round?.ordinal === lastOrdinal ? selectedRoundProjection?.reviewers.filter(reviewer => reviewer.engineStopped) ?? [] : [];
  const signInRoutes = useReviewRoundSignInRoutes(artifact.id, round, selectedRoundProjection?.reviewers, binding);
  // The reason above names the first reviewer's cause, so its sign-in stands beside that reason.
  const failedSignInRoute = round?.state === 'failed' ? signInRoutes.values().next().value : null;
  const changeStoppedEngine = newRound.changeEngine && stoppedEngines.length > 0 ? () => { void newRound.changeEngine?.(stoppedEngines); } : null;
  const firstRound = record?.rounds[0];
  const handOver = presented && !isDocumentReview && !embedded && canEdit && scope && binding && record && round && round.ordinal === lastOrdinal
    && round.state !== 'running' && !improveRunRead.running && !detail.data?.review.owningTaskRefusal
    ? { title: record.title, round, rounds: record.rounds,
      firstWorkflowRunId: firstRound ? reviewRoundWorkflowRunId(firstRound, detail.data?.review.workflowRunId) : null }
    : undefined;
  const handoverHistory = useReviewHandoverHistory(handOver ? scope : null, record?.reviewId ?? null, handOver?.round.ordinal ?? null, handoverTask, binding);
  const personHandover = useReviewPersonHandover({ lifetime: presented && !embedded ? binding : null, review, task: handoverTask,
    round: round && round.ordinal === lastOrdinal ? round.ordinal : null });
  const handoverAttempt = React.useRef<ReviewHandoverAttempt | null>(null);
  const handoverPresentation = React.useMemo(() => ({ selectionKey, presented }), [selectionKey, presented]);
  const handoverAuthority = React.useRef<Readonly<{
    presentation: typeof handoverPresentation;
    history: typeof handoverHistory;
    canGive: boolean;
  }> | null>(null);
  const canHandOver = Boolean(handOver);
  const canGiveNow = handoverHistory.canGive && personHandover.canGive && !improveRunRead.unknown;
  React.useLayoutEffect(() => {
    handoverAuthority.current = canHandOver ? { presentation: handoverPresentation, history: handoverHistory, canGive: canGiveNow } : null;
    return () => { handoverAuthority.current = null; };
  }, [canGiveNow, canHandOver, handoverHistory, handoverPresentation]);
  const readHandover = () => {
    const current = handoverAuthority.current;
    return current?.presentation === handoverPresentation && binding?.isCurrent() === true ? current : null;
  };
  const retryingGive = () => Boolean(handoverTask && scope && record && handOver
    && handoverAttempt.current?.recordAddress === JSON.stringify([scope.serverId, scope.accountId, record.reviewId, handOver.round.ordinal]));
  const canGive = () => {
    const current = readHandover();
    return current !== null && (current.canGive || retryingGive());
  };
  // Where the round ended with work left, the page says who has it now.
  const handedOver = handOver && scope && improve && reviewImproveLeftWork(improve)
    ? { scope, history: handoverHistory, round: handOver.round.ordinal, worker: workerName } : null;
  const handoverMenu = handOver && scope ? {
    id: 'hand-over', testID: 'review-detail:hand-over',
    title: retryingGive() ? t('common.retry') : handoverHistory.sessionId ? t('runs.openSession')
      : handoverHistory.failed ? t('common.retry') : t('reviewImprove.handOverInComposer'),
    disabled: !retryingGive() && !handoverHistory.sessionId && (handoverHistory.loading || (!handoverHistory.failed && !canGiveNow)),
    loading: !handoverHistory.sessionId && handoverHistory.loading,
    onSelect: () => {
      const current = readHandover();
      if (!current) return;
      const { history } = current;
      if (retryingGive()) {
        return giveAway?.();
      }
      if (history.sessionId) {
        router.push(buildScopedSessionRouteHref({ sessionId: history.sessionId, serverId: scope.serverId }) as never);
      } else if (history.failed) {
        if (!history.loading) history.retry();
      } else if (current.canGive) {
        return findings.openHandoverDraft(handOver, canGive);
      }
    },
  } satisfies PageHeaderMenuAction : null;
  const askedAccountIds = React.useMemo(() => (human?.requests ?? []).flatMap(({ principal }) => principal.kind === 'account' ? [principal.accountId] : []), [human?.requests]);
  const giveAway = handOver && record ? () => findings.withHandover(handOver, canGive, async (handover, lifetime) => {
    const { openReviewHandover } = await import('../handover/ReviewHandoverWindow');
    if (!canGive()) return;
    openReviewHandover({ lifetime, handover, reviewId: record.reviewId, roundOrdinal: handOver.round.ordinal, rounds: handOver.rounds,
      workerAgentId, canGive, task: handoverTask, attempt: handoverAttempt, askedAccountIds, givePerson: personHandover.give });
  }) : undefined;
  const findingsError = presentReviewFindingsError(findings, correctionKey ? () => setOpenedSubmit({ correctionKey }) : undefined);
  const retryApply = isDocumentReview ? null : findings.implement.retryInSession;
  const { dismissHomeUnreachable } = findings;
  React.useEffect(() => homeUnreachable ? dismissHomeUnreachable : undefined, [dismissHomeUnreachable, homeUnreachable]);
  React.useEffect(() => homeUnreachable ? readCorrectionAgain : undefined, [homeUnreachable, readCorrectionAgain]);
  // While the page already says its Home can't be reached, the action it cost doesn't say it again.
  const findingsErrorNotice = findingsError && !(homeUnreachable && findings.failedToReachHome) ? <SurfaceStateCard testID="review-detail:findings-error" kind="error" size="line" {...findingsError}
    // A message the Session hasn't confirmed is kept there: Retry sends that one again, never a second one.
    action={retryApply ? { testID: 'review-detail:implement-retry', label: t('common.retry'), onPress: () => {
      void retryApply().then(sessionId => {
        if (!sessionId || !scope) return;
        if (props.oneByOne) clearRetainedWalkMessage(detail.lifetime, selectionKey);
        router.push(buildScopedSessionRouteHref({ sessionId, serverId: scope.serverId }) as never);
      });
    } } : findingsError.action} /> : null;
  const findingsApprovalNotice = findings.approval.approvalPending && findings.approval.approvalId && scope
    ? <ActionApprovalPendingNotice testID="review-detail:approval" message={t('approvals.title')}
        onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(findings.approval.approvalId!)}?serverId=${encodeURIComponent(scope.serverId)}`)} /> : null;
  // What the walk goes through is fixed when it opens, so it opens once every finding is here. Later reads, and one that
  // fails, leave the open walk where it is: its findings stay as they were last known.
  const [openedWalk, setOpenedWalk] = React.useState<string | null>(null);
  const walkOpen = openedWalk === selectionKey && findings.rows.length > 0;
  if (props.oneByOne && !isDocumentReview && openedWalk !== selectionKey && comments.status === 'loaded' && !comments.cursor) setOpenedWalk(selectionKey);
  const findingById = React.useMemo(() => new Map(findings.rows.map(row => [row.rowId, row])), [findings.rows]);
  const tryItRound = React.useMemo(() => round?.state === 'running' && liveReviewers?.tryItOutcomes.length
    ? { ...round, reviewerOutcomes } : round, [liveReviewers?.tryItOutcomes, reviewerOutcomes, round]);
  const tryIt = useReviewTryIt({ outcomes: tryItRound?.reviewerOutcomes, reviewers: selectedRoundProjection?.reviewers, rows: findings.rows, commentById });
  const showFeaturePages = presented && activeTab === 'qa' && tryIt.features.length > 0;
  const capturedSessionId = resolveReviewSourceSessionIdV1(capture ?? undefined);
  const featurePages = useTryItFeaturePages({
    lifetime: binding,
    checkout: showFeaturePages && capture && !capturedSessionId
      ? { machineId: capture.target.machineId, rootPath: capture.input.cwd, workspaceId: capture.target.project?.workspaceRefId } : null,
    sessionId: showFeaturePages ? capturedSessionId ?? (capture ? undefined : workerSessionId || undefined)
      ?? tryIt.testers.flatMap(({ report }) => readReviewTryItTurnsV1(report))[0]?.sessionId ?? null : null,
  });
  const findingChecks = countedRounds.find(item => item.ordinal === round?.ordinal)?.findingChecks;
  // A read that changes one finding leaves the other rows' checks, and so those rows, as they were.
  const previousChecks = React.useRef<ReadonlyMap<string, ReviewFindingCheckView | null>>(new Map());
  const checkViews = React.useMemo(() => previousChecks.current = new Map([...findingChecks?.byFindingId ?? []].map(([id, check]) =>
    [id, retainDeep(previousChecks.current.get(id), presentReviewFindingCheck(check, suggestionReviewers, scope?.serverId ?? null))] as const)), [findingChecks, scope?.serverId, suggestionReviewers]);
  // Part of the findings can't say how many were verified, so the count waits until all of them are here.
  const doubleCheck = React.useMemo(() => round && comments.status === 'loaded' && !comments.cursor ? countReviewDoubleCheck(findings.rows.flatMap(row => {
    const comment = row.appearance === 'looks_addressed' || row.appearance === 'not_rechecked' ? undefined : commentById.get(row.rowId);
    return comment ? [comment] : [];
  }), round) : null, [commentById, comments.cursor, comments.status, findings.rows, round]);
  const verified = doubleCheck?.verified, checkedTotal = doubleCheck?.total;
  // Built from the numbers, so rows that come back unchanged leave the glance as it was.
  const checksFact = reviewFindingChecksFact(findingChecks, suggestionReviewers);
  const headFacts = React.useMemo(() => reviewHeadFacts({ checks: checksFact, appCheck: tryIt.fact,
    doubleCheck: verified === undefined || checkedTotal === undefined ? null : { verified, total: checkedTotal } }),
  [checkedTotal, checksFact, tryIt.fact, verified]);
  // The reviewers' overview paragraphs close the Findings tab, below the findings and what the reviewers assumed.
  // A sole reviewer whose overview is the round's summary already said it under the verdict, unless the checks speak there.
  const saidUnderVerdict = questionRuns.members.length === 1 && headFacts.length === 0 ? round?.summary?.trim() : undefined;
  const overviewMembers = questionRuns.members.filter(({ overviewMarkdown }) => {
    const overview = overviewMarkdown.trim();
    return overview !== '' && overview !== saidUnderVerdict;
  });
  // Where the checks speak under the verdict, the round's own summary leads the overviews, unless a reviewer wrote the same.
  const roundSummary = headFacts.length > 0 ? round?.summary?.trim() : undefined;
  const overviews = [
    ...(roundSummary && questionRuns.members.every(member => member.overviewMarkdown.trim() !== roundSummary)
      ? [{ key: 'round-summary', testID: 'review-detail:overview:round', title: t('reviewWalkthrough.detail.round', { round: selectedRound }), markdown: roundSummary }] : []),
    ...overviewMembers.map(member => ({ key: member.reviewerContentKey, testID: `review-detail:overview:${member.runId}`,
      title: member.reviewerLabel, markdown: member.overviewMarkdown })),
  ];
  // An embedded Review leaves the reviewers' prose to the Review page; its findings lead.
  const reviewOverview = !embedded && overviews.length > 0;
  // Findings still on their way, or another page of them, have no number yet; none carries none, like Runs.
  const findingsCount = comments.status === 'loaded' && !comments.cursor ? findings.rows.length || null : null;
  const tabs = React.useMemo((): readonly ReviewDetailTab[] => [
    { id: 'findings', count: findingsCount },
    ...(hasQa ? [{ id: 'qa' as const, count: tryIt.needsPerson || null }] : []),
    ...(isDocumentReview ? [] : [{ id: 'changes' as const }]),
    ...(!isDocumentReview && hasWalkthrough ? [{ id: 'walkthrough' as const }] : []),
    // A tab with nothing under it carries no count ("Runs", never "Runs 0").
    { id: 'runs', count: (round ? reviewRoundReviewerRowCount(round) : 0) || null },
    { id: 'activity' },
  ], [findingsCount, hasQa, hasWalkthrough, isDocumentReview, round, tryIt.needsPerson]);
  const checkerVerdicts = React.useMemo(() => new Map(comments.comments.map(comment => [comment.id, reviewFindingCheckerVerdict(comment)])), [comments.comments]);
  const titleForComment = React.useCallback((id: string) => {
    const target = commentById.get(id);
    return target?.reviewId === artifact.id && !target.parentCommentId ? target.finding?.title : undefined;
  }, [artifact.id, commentById]);
  const previousFindingListRows = React.useRef<React.ComponentProps<typeof ReviewFindingsList>['rows']>([]);
  const findingListRows = React.useMemo(() => {
    const next = findings.rows.map(row => ({ rowId: row.rowId, title: row.finding.title,
      severity: row.finding.severity, decision: row.decision, fixed: hasCheckedFindingFix(row), checkerVerdict: checkerVerdicts.get(row.rowId) }));
    const rows = retainKeyedRows(previousFindingListRows.current, next, row => row.rowId);
    previousFindingListRows.current = rows;
    return rows;
  }, [checkerVerdicts, findings.rows]);
  const fixedCount = React.useMemo(() => comments.cursor ? undefined : findings.rows.filter(hasCheckedFindingFix).length,
    [comments.cursor, findings.rows]);
  const openedFindingComment = openFinding && findingById.has(openFinding) ? commentById.get(openFinding) : undefined;
  const seenBefore = useReviewHistory({ reviewId: record?.reviewId ?? artifact.id,
    findingIdentity: openedFindingComment?.findingIdentity ?? '' },
  { scope, enabled: presented && activeTab === 'findings' && openedFindingComment !== undefined });
  const { status: seenBeforeStatus, error: seenBeforeError, data: seenBeforeData, refresh: refreshSeenBefore } = seenBefore;
  const findingHistory = React.useMemo<FindingHistory>(() => ({
    history: { status: seenBeforeStatus, error: homeUnreachable ? null : seenBeforeError, data: seenBeforeData },
    onRetry: () => void refreshSeenBefore(),
    href: match => reviewViewRoute(match.reviewId, { thread: match.commentId, serverId: scope?.serverId }),
  }), [homeUnreachable, scope?.serverId, refreshSeenBefore, seenBeforeData, seenBeforeError, seenBeforeStatus]);
  // The host still owns which finding is open. Only that row observes inline history and its reviewer's field.
  const [expansion] = React.useState(() => createFindingExpansion(openFinding, findingHistory));
  React.useLayoutEffect(() => expansion.update(openFinding, findingHistory, findings.openedConversation),
    [expansion, findingHistory, findings.openedConversation, openFinding]);
  // A Hunt finding's standing across runs ("also in 4 earlier runs") is a fact on its row, read with the Findings.
  const history = useReviewHistory({ reviewId: record?.reviewId ?? artifact.id, workflowId: review?.workflowId },
    { scope, enabled: presented && activeTab === 'findings' && Boolean(review?.workflowId) });
  const historyFactsByIdentity = React.useMemo(() => new Map(history.data?.items.map(item =>
    [item.findingIdentity, reviewHistoryFacts(item)] as const) ?? []), [history.data]);
  const activityEvents = React.useMemo(() => activeTab !== 'activity' || !presentedRecord ? NO_ACTIVITY : projectReviewActivity({
    rounds: presentedRecord.rounds, comments: comments.comments, verdicts: human?.verdicts ?? [],
    runReads: questionRuns.runs,
  }), [activeTab, comments.comments, human?.verdicts, questionRuns.runs, presentedRecord]);
  const allRoundComments = React.useMemo(() => filterReviewChangesComments(comments.comments,
    { roundOrdinal: selectedRound, reviewerId: null }), [comments.comments, selectedRound]);
  const changesRound = React.useMemo(() => ({ roundOrdinal: selectedRound, reviewerEngineIds: round?.reviewerEngineIds,
    reviewerAgentIds: round?.reviewerAgentIds }), [selectedRound, round?.reviewerEngineIds, round?.reviewerAgentIds]);
  const changesReviewers = React.useMemo(() => [...new Set(allRoundComments.flatMap(comment =>
    reviewChangesCommentEngineIds(comment, changesRound)))], [allRoundComments, changesRound]);
  const roundComments = React.useMemo(() => selectedChangesReviewer === null ? allRoundComments
    : filterReviewChangesComments(allRoundComments, { ...changesRound, reviewerId: selectedChangesReviewer }),
  [allRoundComments, selectedChangesReviewer, changesRound]);
  const viewCommands = useCurrentUiContextLocalCommands(embedded ? [] : [
    { key: 'review.detail.tab', title: t('runPage.review.findings'), description: 'Open a Review tab with {tab: findings | qa | changes | walkthrough | runs | activity}. qa is there when a reviewer tried the app, walkthrough when the round kept its comparison.', invoke: input => {
      if (!isJsonObject(input)) return false;
      const next = tabs.find(item => item.id === input.tab);
      if (!next) return false;
      setTab(next.id);
    } },
    { key: 'review.detail.round', title: t('reviewWalkthrough.detail.rounds'), description: 'Open a saved Review round with {ordinal: number}.', invoke: input => {
      if (!isJsonObject(input) || typeof input.ordinal !== 'number' || !record?.rounds.some(round => round.ordinal === input.ordinal)) return false;
      (props.onChooseRound ?? setSelected)(input.ordinal); setOpenFinding(null); setPeopleOpen(false);
    } },
    { key: 'review.detail.filter_reviewer', title: t('reviewWalkthrough.start.whoReviews'), description: 'Filter Changes comments by reviewer engine with {engineId: string}, or show all with {engineId: null}.', invoke: input => {
      if (!isJsonObject(input) || (input.engineId !== null && (typeof input.engineId !== 'string' || !changesReviewers.includes(input.engineId)))) return false;
      setChangesReviewer({ key: selectionKey, engineId: input.engineId });
    } },
    { key: 'review.detail.open_finding', title: t('runPage.review.findings'), description: 'Open a finding with {commentId: string}, or close it with {commentId: null}.', invoke: input => {
      if (!isJsonObject(input) || (input.commentId !== null && (typeof input.commentId !== 'string' || !findingById.has(input.commentId)))) return false;
      setTab('findings'); setOpenFinding(input.commentId);
    } },
    { key: 'review.detail.selection', title: t('runPage.review.findings'), description: 'Select canonical finding roots with {rowIds: string[]}. An empty array clears selection.', invoke: input => {
      if (!isJsonObject(input) || !Array.isArray(input.rowIds)) return false;
      const ids: string[] = [];
      for (const id of input.rowIds) { if (typeof id !== 'string' || !findingById.has(id)) return false; ids.push(id); }
      selectionStore.setSelectedKeys(ids);
    } },
  ], { unbound: 'local' });
  const selectChangesView = React.useCallback((view: 'files' | 'walkthrough') => {
    void viewCommands.invoke('review.detail.tab', { tab: view === 'files' ? 'changes' : view });
  }, [viewCommands]);
  const openComment = React.useCallback((commentId: string) => { void viewCommands.invoke('review.detail.open_finding', { commentId }); }, [viewCommands]);
  const implementation = useWorkflowComposerStart({
    accountLifetime: binding,
    onStarted: ({ run }, serverId) => router.push(createWorkflowRunRoute(run.id, serverId)),
  });
  const startImplementation = implementation.start;
  const implementationComposer = useWorkflowRunComposerModal({
    open: implementation.composerProps !== null, props: implementation.composerProps, accountLifetime: binding, waitForStart: true,
  });
  const implementRows = React.useCallback(async (eligible: ImplementableFindings,
    edited?: Readonly<{ rowIds: readonly string[]; text: string; preview?: ReviewWalkMessage['preview'] }>) => {
    if (!scope || (!edited && eligible.length === 0)) return;
    const rowIds = eligible.map(row => row.rowId);
    const workspace = capture ? { machineId: capture.target.machineId, path: capture.input.cwd }
      : eligible[0] ? commentById.get(eligible[0].rowId)?.workspace : undefined;
    const folders = groupReviewImplementationFindingsV1(eligible,
      workspace && isWindowsAbsoluteWorkspacePathV1(workspace.path) ? 'win32' : 'posix');
    const destination = await findings.implement.chooseDestination(() => presentReviewImplementationDestination({
      serverId: scope.serverId, title: t('runPage.review.implementFixes', { count: eligible.length }),
      source: capture?.input.source, folderCount: folders.length, initialCheckFix: readLastReviewCheckFix(scope),
      sessionOnly: edited !== undefined,
    }).result);
    if (edited) {
      if (!destination) return false;
      const target = destination.kind === 'existingSession'
        ? { kind: 'session' as const, sessionId: destination.sessionId }
        : { kind: 'newSession' as const };
      const sent = await findings.implement.send({ ...edited, destination: target });
      if (sent && target.kind === 'session') {
        router.push(buildScopedSessionRouteHref({ sessionId: target.sessionId, serverId: scope.serverId }) as never);
      }
      return sent;
    }
    if (destination?.kind === 'existingSession') {
      // The Agent now works, and asks its questions, in that Session: open it, as New session already does.
      if (await findings.implement.runInSession(destination.sessionId, rowIds)) {
        router.push(buildScopedSessionRouteHref({ sessionId: destination.sessionId, serverId: scope.serverId }) as never);
      }
    }
    else if (destination?.kind === 'newSession') {
      if (!binding?.isCurrent() || !record) {
        if (!destination.checkFix) await findings.implement.runInNewSession(rowIds);
        return;
      }
      rememberAcceptedReviewCheckFix(scope, destination.checkFix);
      if (!destination.perFolder && !destination.checkFix) {
        await findings.implement.runInNewSession(rowIds);
        return;
      }
      const project = workspace ? { machineId: workspace.machineId, directory: workspace.path }
        : await presentWorkflowRunPlacementSelection(binding).result;
      if (!project || !binding.isCurrent()) return;
      const definition = buildImplementReviewFindingsWorkflowV1({
        reviewId: record.reviewId, groups: destination.perFolder ? folders : [folders.flat()], checkFix: destination.checkFix,
      });
      startImplementation({
        name: t('reviewWalkthrough.detail.implementWorkflow'), description: '', definition,
        source: { kind: 'inline', definition: toWorkflowRunDefinition(definition) },
      }, { project });
    }
  }, [binding, capture, commentById, findings.implement, record, router, scope, startImplementation]);
  const prepareWalkMessage = React.useCallback(async (rowIds: readonly string[]): Promise<ReviewWalkMessage | null> => {
    const draft = await findings.implement.prepareDraft(rowIds);
    if (!draft) return null;
    const placement = draft.seed.placement;
    return {
      text: draft.prompt,
      folder: placement?.kind === 'exactTarget' ? placement.directory ?? null : null,
      preview: draft.preview,
    };
  }, [findings.implement.prepareDraft]);
  const sendWalkMessage = React.useCallback((destination: 'start' | 'elsewhere', rowIds: readonly string[], text: string, preview?: ReviewWalkMessage['preview']) =>
    destination === 'start'
      ? findings.implement.send({ text, rowIds, preview, destination: { kind: 'newSession' } })
      : implementRows(findings.implement.eligible(rowIds), { rowIds, text, preview }).then(sent => sent === true),
  [findings.implement.eligible, findings.implement.send, implementRows]);
  // A phone pushes an opened finding as its own page (lab `detail-finding-390`: back to the Review, "High · 3 of 6");
  // wider layouts open it in place. On the pushed page the row stays open, and Back is the way out.
  const phone = useDeviceType() === 'phone';
  const [pinnedBar] = React.useState(createPagePinnedBarSlot);
  const pushedFindingId = phone && props.focusThreadId && findingById.has(props.focusThreadId) ? props.focusThreadId : null;
  // Its answers wait in the bottom bar, so one that wasn't saved brings the page back to where that is said.
  const findingPageScroller = React.useRef<ScrollView>(null);
  const pushedChoiceUnsaved = pushedFindingId !== null && findings.unsavedChoiceByRowId.has(pushedFindingId);
  React.useEffect(() => { if (pushedChoiceUnsaved) findingPageScroller.current?.scrollTo({ y: 0, animated: false }); }, [pushedChoiceUnsaved]);
  const [handledFindingReveal, setHandledFindingReveal] = React.useState<{ key: string }>();
  const linkedFindingReveal = React.useMemo(() => {
    if (!props.focusThreadId) return undefined;
    const request = {
      key: props.focusThreadId,
      onlyAtStart: true,
      onHandled: () => setHandledFindingReveal(request),
    };
    return request;
  }, [artifact.id, props.focusThreadId]);
  const openedFindingRef = React.useRef(openFinding);
  React.useLayoutEffect(() => { openedFindingRef.current = openFinding; }, [openFinding]);
  const toggleFinding = React.useCallback((commentId: string) => {
    if (pushedFindingId === commentId) return;
    if (phone && openedFindingRef.current !== commentId) { router.push(reviewViewRoute(artifact.id, { thread: commentId, serverId: scope?.serverId, task, roundOrdinal: selectedRound }) as never); return; }
    const next = openedFindingRef.current === commentId ? null : commentId;
    if (embedded) {
      // The embedded row supplies its own mounted finding ID. This is local expansion.
      setOpenFinding(next);
      return;
    }
    void viewCommands.invoke('review.detail.open_finding', { commentId: next });
  }, [artifact.id, embedded, phone, pushedFindingId, router, scope?.serverId, selectedRound, task, viewCommands]);
  const openDuplicateFinding = React.useCallback((commentId: string) => {
    router.push(reviewViewRoute(artifact.id, { thread: commentId, serverId: scope?.serverId, task, roundOrdinal: selectedRound }) as never);
  }, [artifact.id, router, scope?.serverId, selectedRound, task]);
  React.useEffect(() => { setOpenFinding(props.focusThreadId ?? null); }, [artifact.id, props.focusThreadId]);
  const focusedStep = React.useMemo(() => readTryItStepRouteParam(step, artifact.id), [artifact.id, step]);
  const openedStep = React.useRef(focusedStep);
  React.useEffect(() => {
    if (openedStep.current === focusedStep) return;
    openedStep.current = focusedStep;
    if (!focusedStep) return;
    setSelected(null);
    setTab('qa');
  }, [focusedStep, setTab]);
  const openTryItFinding = React.useCallback((commentId: string) => { (phone ? openDuplicateFinding : openComment)(commentId); }, [openComment, openDuplicateFinding, phone]);
  const closeTryIt = React.useCallback(() => setTab('findings'), [setTab]);
  const [savedIn, savedRound, savedSince, savedOn, savedAt] = [record?.reviewId, round?.ordinal, round?.startedAt, capture?.target.machineId, capture?.input.cwd];
  const savedTestsSource = React.useMemo(() => savedIn === undefined || savedRound === undefined || savedSince === undefined ? undefined : {
    reviewId: savedIn, roundOrdinal: savedRound, roundStartedAt: savedSince,
    checkout: savedOn === undefined || savedAt === undefined ? null : { machineId: savedOn, directory: savedAt },
  }, [savedAt, savedIn, savedOn, savedRound, savedSince]);
  const savedTests = useReviewSavedTestDelivery({ source: savedTestsSource, lifetime: binding,
    isActive: presented && activeTab === 'qa' && hasTester });
  const { onSaved: onTestSaved } = savedTests;
  const openKeepTests = React.useCallback((one?: Readonly<{ onlyKey: string; preferredReviewerId: string; attempt: number }>) => {
    if (!binding || !record || !round) return;
    const request = { reviewId: record.reviewId, roundOrdinal: round.ordinal, testers: tryIt.testers, ...one, lifetime: binding, onSaved: onTestSaved,
      checkout: capture ? { machineId: capture.target.machineId, directory: capture.input.cwd } : null };
    fireAndForget(import('../keepTest/ReviewTestSheet').then(sheet => sheet.showReviewTestSheet(request)), { tag: 'reviews.keepTest.open' });
  }, [binding, capture, onTestSaved, record, round, tryIt.testers]);
  const keepTest = React.useCallback((onlyKey: string, preferredReviewerId: string, attempt: number) => openKeepTests({ onlyKey, preferredReviewerId, attempt }), [openKeepTests]);
  const keepAllTests = React.useCallback(() => openKeepTests(), [openKeepTests]);
  const openSavedTest = React.useCallback((route: SavedReviewTest['openRoute']) => router.push(route), [router]);
  const triedReports = React.useMemo(() => round?.reviewerOutcomes?.flatMap(({ tryIt }) => tryIt ? [tryIt] : []) ?? [],
    [round?.reviewerOutcomes]);
  const howToTry = useHowToTryOffer({ enabled: activeTab === 'qa' && triedReports.length > 0, reports: triedReports, canEdit, lifetime: binding,
    machineId: capture?.target.machineId ?? null, directory: capture?.input.cwd ?? null });
  const tryItCode = React.useMemo(() => review && round ? { label: reviewSubjectFact(review.subjectKind, capture?.input.source)?.text ?? (artifact?.title || t('detailsSurface.review.title')),
    commit: round.reviewedHead ? formatCodeCommitShortOid(round.reviewedHead) : null } : null, [artifact?.title, capture, review, round]);
  const tryItRounds = React.useMemo(() => record && round ? { current: round.ordinal, earlier: record.rounds.filter(item => item.ordinal < round.ordinal).map(item => ({
    ordinal: item.ordinal, finishedAt: item.finishedAt ?? null, commit: item.reviewedHead ? formatCodeCommitShortOid(item.reviewedHead) : null, outcomes: item.reviewerOutcomes ?? [] })) } : undefined, [record, round]);
  const { compare: tryItCompare, approval: compareApprovalId } = useReviewCompare({ lifetime: binding, reviewId: record?.reviewId ?? null, round: round ?? null, canEdit });
  const linkToTryItStep = React.useMemo(() => scope && round ? ({ address, reviewerId }: TryItSelection, compare: boolean) => reviewViewRoute(artifact.id, { roundOrdinal: round.ordinal, compare,
    // This device's own id for a Home means nothing on another one.
    serverId: resolvePortableServerIdentityForRoutingId(scope.serverId) ?? undefined,
    step: writeTryItStepRouteParam({ reviewId: artifact.id, roundOrdinal: round.ordinal, reviewerId, ...address }) }) : undefined, [artifact.id, round, scope]);
  const submitVerdict = humanActions.submitVerdict;
  const submit = React.useCallback(async (input: Readonly<{ verdict: ReviewVerdictKindV1; body: string | undefined }>) => {
    if (!submitDraft || !canSendDraft || !submitVerdict) return { ok: false as const, message: t('common.unavailable') };
    const result = await submitVerdict(input.verdict, input.body, submitDraft.human);
    if (result.ok) {
      setOpenedSubmit(current => current === submitDraft ? null : current);
      return { ok: true as const };
    }
    const conflict = result.errorCode === 'review_verdict_revision_mismatch';
    if (conflict) {
      const refreshed = getReviewDetailSnapshot(reviewDetailKey(submitDraft.scope, submitDraft.human.reviewId));
      if (refreshed.status === 'ready' && refreshed.data?.human.roundOrdinal === draftRound) {
        const human = refreshed.data.human;
        setOpenedSubmit(current => current === submitDraft ? { scope: submitDraft.scope, human } : current);
      }
    }
    return { ok: false as const, message: resolveActionExecutionErrorMessage(result,
      conflict ? t('approvals.databaseConflictFailure') : t('common.error')) };
  }, [canSendDraft, draftRound, submitDraft, submitVerdict]);
  const setReviewers = humanActions.setReviewers;
  const savePeople = React.useCallback(async (reviewers: Parameters<NonNullable<typeof setReviewers>>[0]) => {
    if (!setReviewers) return { ok: false as const, message: t('common.error') };
    const result = await setReviewers(reviewers);
    if (result.ok) { setPeopleOpen(false); return { ok: true as const }; }
    return { ok: false as const, message: resolveActionExecutionErrorMessage(result, t('common.error')) };
  }, [setReviewers]);

  const requesterByline = formatReviewRequesterByline(requester, names, scope?.accountId);
  const meta = React.useMemo(() => {
    if (!record) return [];
    const subjectFact = review ? reviewSubjectFact(review.subjectKind, round?.comparisonCapture?.input.source, round?.subject?.bodyVersion) : null;
    const commit = round?.reviewedHead ? formatCodeCommitShortOid(round.reviewedHead) : null;
    const projectedRound = projectedRounds.find(item => item.ordinal === round?.ordinal);
    const steps = projectedRound?.groups.filter(group => group.id.startsWith('step:')).length ?? 0;
    const size = projectedRound?.size;
    const files = size ? t('scmComparison.fileCount', { count: size.fileCount }) : null;
    const lines = size?.lineChanges;
    const sizeText = files && lines ? `${files}, +${lines.additions} −${lines.deletions}` : files;
    return [
      // What it read: a branch Review by its refs ("04996b5 vs main", U8 R5 L1), a PR or repository by its subject word.
      ...(subjectFact ? [{ key: 'subject', ...subjectFact }] : []),
      ...(sizeText ? [{ key: 'size', text: sizeText }] : []),
      // The commit it read, unless the refs above already name it.
      ...(commit && !subjectFact?.text.includes(commit) ? [{ key: 'commit', text: commit, mono: true }] : []),
      // The round is its own fact, because it is also the way to the others.
      { key: 'round', text: t('reviewWalkthrough.detail.round', { round: selectedRound }) },
      ...(steps > 1 ? [{ key: 'steps', text: t('reviewWalkthrough.detail.roundSteps', { count: steps }) }] : []),
      ...(requesterByline === null ? [] : [{ key: 'requester', text: requesterByline }]),
      // Who it reaches, once it reaches anyone (the Artifact audience owner's words); a private Review says nothing.
      ...(audience?.shared ? [{ key: 'audience', icon: 'users' as const, text: audience.team
        ? t('artifacts.browser.facts.sharedWithTeam', { team: audience.team }) : t('artifacts.browser.facts.shared') }] : []),
    ];
  }, [audience?.shared, audience?.team, projectedRounds, record, requesterByline, review, round, selectedRound]);
  // What each round would open on: the code it ran on, how its App check ended, and the findings it was the first to have.
  const roundChoices = React.useMemo((): readonly ReviewRoundChoice[] => {
    if (!record || record.rounds.length < 2) return [];
    const allRead = comments.status === 'loaded' && !comments.cursor;
    let known = 0;
    return record.rounds.map(item => {
      const upToHere = allRead ? projectReviewFindingRoots(record.reviewId, comments.comments, item.ordinal).roots.length : 0;
      const found = upToHere - known;
      known = upToHere;
      return { ordinal: item.ordinal, at: item.finishedAt ?? item.startedAt, line: joinHappierFacts(
        item.state === 'completed' ? null : reviewStateLabel(item.state),
        item.reviewedHead ? formatCodeCommitShortOid(item.reviewedHead) : null,
        tryItFact(projectTryItExpectations(testersOf(item.reviewerOutcomes ?? []))),
        found > 0 ? t('reviewWalkthrough.detail.findingsCount', { count: found }) : null) };
    });
  }, [comments.comments, comments.cursor, comments.status, record]);
  const openReviewRun = useOpenReviewRun(scope);
  const waitingReviewer = round?.state === 'running'
    ? selectedRoundProjection?.reviewers.find(reviewer => reviewRoundReviewerWaitingLabel(reviewer) !== null) : undefined;
  const allFindingsRead = comments.status === 'loaded' && !comments.cursor;
  const openCounts = React.useMemo(() => allFindingsRead ? countOpenReviewFindings(findings.rows) : null, [allFindingsRead, findings.rows]);
  // What the ways on from the limit act on: a finding still marked fixed is opened again first.
  const openThreadIds = React.useMemo(() => allFindingsRead
    ? findings.rows.flatMap(row => isOpenReviewFinding(row) && !row.fixed ? [row.rowId] : []) : null,
  [allFindingsRead, findings.rows]);
  const limitReached = improve === 'limit' && round ? openThreadIds?.length ?? null : null;
  // Whoever opens the last round reads who has it; the Run and its limit can be the starter's alone.
  const handedToPerson = record && (personHandover.holder || personHandover.failed || personHandover.reading) ? {
    person: personHandover, rounds: record.rounds.length, worker: workerAgentId ? workerName : null, openCount: openThreadIds?.length ?? null,
    message: detail.data?.handoverMessage, canEdit,
  } : null;
  const roundThreads = React.useMemo(() => (improve === 'limit' || improve === 'working') && record
    ? { threads: projectReviewRoundThreads({ reviewId: record.reviewId, rounds: record.rounds, rows: findings.rows, commentById, fixing: improve === 'working' }),
      rounds: record.rounds.map(item => item.ordinal) } : null,
  [improve, record, findings.rows, commentById]);
  // The sentence says where the findings stand; the verdict asked of this person has the primary and the People row.
  const humanNeed = human?.roundOrdinal === round?.ordinal ? human?.needsYou : undefined;
  const awaited = React.useMemo(() => presentRequiredPeopleWaiting(human, names), [human, names]);
  // The opened round's own counts, from the findings listed under it: known once every one of them is read. The only round's
  // are the Review's.
  const roundCounts = React.useMemo((): ReviewRoundCounts | null => {
    if (comments.status === 'loaded' && !comments.cursor && findings.unavailableFindings.length === 0) {
      const toDecide = findings.rows.filter(row => reviewFindingNeedsDecision(row));
      return { total: findings.rows.length, needsDecision: toDecide.length,
        blockersToDecide: toDecide.filter(row => row.finding.severity === 'blocker').length };
    }
    return review && record?.rounds.length === 1
      ? { total: review.counts.total, needsDecision: review.counts.needsDecision, blockersToDecide: review.counts.blockingCount ?? 0 } : null;
  }, [comments.cursor, comments.status, findings.rows, findings.unavailableFindings, record?.rounds.length, review]);
  const glance = React.useMemo(
    () => (improve && round ? projectReviewImproveGlance(improve, { worker: workerName, roundOrdinal: round.ordinal, openCounts,
      unfinishedNames: (selectedRoundProjection?.unfinished ?? []).map(reviewer => reviewer.name) })
      : record ? projectReviewGlance(round, review, { countsOnChips: true, fixedCount, needsYou: humanNeed, waitingFor: awaited, roundCounts, foundAgainCount: openCounts?.foundAgain, headFacts, checksBlocked: tryIt.checksBlocked,
      failureReason: round?.state === 'failed' ? reviewRoundFailureReason(selectedRoundProjection?.reviewers) : null,
      waiting: waitingReviewer ? reviewRoundReviewerWaitingLabel(waitingReviewer) : null,
      reviewersDone: round?.state === 'running' ? reviewersDoneOf(selectedRoundProjection?.reviewers) : undefined }) : null),
    [awaited, fixedCount, headFacts, humanNeed, improve, openCounts, workerName, record, review, round, roundCounts, selectedRoundProjection, tryIt.checksBlocked, waitingReviewer],
  );

  const listSelection = React.useMemo(
    () => canSelect ? { store: selectionStore, pending: comments.pending } : undefined,
    [canSelect, comments.pending, selectionStore],
  );
  const reviewId = record?.reviewId ?? artifact.id;
  const serverIdForRow = scope?.serverId ?? null;
  const implementationRunIds = record?.implementationRunIds;
  const viewerAccountId = scope?.accountId ?? null;
  const { onAsk, onCreateTask, onDecide, onReopen, pendingQuestionByRowId, unsavedChoiceByRowId } = findings;
  const besidePreExisting = React.useMemo(() => findings.rows.some(row => commentById.get(row.rowId)?.scopeAttribution === 'pre_existing'),
    [commentById, findings.rows]);
  const renderFindingRow = React.useCallback((rowId: string, divided: boolean, selection?: ReviewFindingsRowSelection) => {
    const row = findingById.get(rowId);
    const comment = commentById.get(rowId);
    return row ? <ReviewDetailFindingRow row={row} reviewId={reviewId} serverId={serverIdForRow}
      divided={divided} expansion={expansion} onDecide={onDecide} unsavedChoice={unsavedChoiceByRowId.get(rowId)} onReopen={canEdit ? onReopen : undefined} pendingQuestion={pendingQuestionByRowId[row.rowId] ?? null}
      onToggleExpanded={toggleFinding} onAsk={onAsk} onCreateTask={canEdit ? onCreateTask : undefined}
      roundOrdinal={selectedRound} scopeAttribution={comment?.scopeAttribution} besidePreExisting={besidePreExisting}
      comment={comment} viewerAccountId={viewerAccountId} names={names}
      checkerVerdict={checkerVerdicts.get(rowId)} titleForComment={titleForComment} onOpenFinding={openDuplicateFinding}
      suggestionReviewers={suggestionReviewers} check={checkViews.get(rowId) ?? null}
      historyFacts={comment?.findingIdentity ? historyFactsByIdentity.get(comment.findingIdentity) ?? NO_FINDING_FACTS : NO_FINDING_FACTS}
      selection={selection} /> : null;
  }, [besidePreExisting, canEdit, checkViews, checkerVerdicts, commentById, expansion, findingById, historyFactsByIdentity, names, onAsk, onCreateTask, onDecide, onReopen,
    openDuplicateFinding, pendingQuestionByRowId, reviewId, selectedRound, serverIdForRow, suggestionReviewers, titleForComment, toggleFinding, unsavedChoiceByRowId, viewerAccountId]);

  const offersNewRound = newRound.available && !improveRunRead.running && !improveRunRead.unknown && improve !== 'limit';
  const startTryItAgain = offersNewRound && latestRound ? newRound.tryAgain : null;
  const tryItAgain = React.useMemo(() => startTryItAgain && latestRound && scope ? { round: latestRound.ordinal + 1, starting: newRound.starting,
    code: readReviewNextCode(latestRound, scope.serverId, props.observedHead), start: startTryItAgain } : null,
  [latestRound, newRound.starting, props.observedHead, scope, startTryItAgain]);
  const allImplementable = React.useMemo(() => findings.implement.eligible(), [findings.implement.eligible]);
  if (!record) {
    // The row is known, its body is not (yet): the chrome keeps the Artifact's own title through these states, never the
    // route's "Artifacts" (G3b); the page header takes over once the record opens.
    const state = detail.data?.recordFailure ? <ReviewReadFailure testID="review-detail:failed"
        failure={detail.data.recordFailure} artifact={artifact} onRetry={detail.refresh} />
      : props.bodyState === 'loading' ? <ReviewDetailState kind="loading" />
      : props.bodyState === 'failed' ? <ReviewDetailState kind="failed" onRetry={props.onRetry} />
      : <ReviewDetailState kind="missing" reason={t('reviewWalkthrough.detail.unreadable')} />;
    return <><NavigationChromeTitle title={artifact.title || t('detailsSurface.review.title')} />{state}</>;
  }
  // Until the Review owner's first read lands, the page stands on its record (title, scores, reviewers, findings); the
  // glance and the People row hold their lines (FINALISE B2) and person actions wait for metadata.
  const canSubmit = Boolean(human && (canEdit || human.needsYou.canSubmitVerdict) && human.roundOrdinal === selectedRound && submitVerdict);
  // Submitting leads while the round waits for this person; afterwards changing that answer waits under "…".
  const submitLeads = canSubmit && human?.needsYou.requestedVerdict === true;
  const canEditPeople = canEdit && human?.roundOrdinal === selectedRound && setReviewers !== undefined;
  const peopleEditor = canEditPeople && peopleOpen && scope && human
    ? <React.Suspense fallback={<ReviewFindingsLoading />}><ReviewPeopleEditor key={selectionKey} scope={scope}
        names={names} initialReviewers={human.requests
          .filter(request => request.roundOrdinal === selectedRound)
          .map(({ principal, required, requiredByPolicy }) => ({ principal, required, requiredByPolicy }))}
        onCancel={() => setPeopleOpen(false)} onSubmit={savePeople} /></React.Suspense> : null;
  const peopleApprovalNotice = humanActions.approval.approvalPending && humanActions.approval.approvalId && scope
    ? <ActionApprovalPendingNotice testID="review-detail:people-approval" message={t('approvals.title')}
        onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(humanActions.approval.approvalId!)}?serverId=${encodeURIComponent(scope.serverId)}`)} /> : null;
  const requiredGroupNotice = human?.roundOrdinal === selectedRound
    && human.requests.some(request => request.blockedReason === 'required_group_archived')
    ? <SurfaceStateCard testID="review-detail:required-group-archived" kind="warning" size="line"
        title={t('reviewWalkthrough.detail.requiredGroupArchived')}
        action={canEditPeople && humanActions.ready ? {
          testID: 'review-detail:required-group-archived:action', label: t('reviewWalkthrough.detail.editRequirements'),
          onPress: () => setPeopleOpen(true),
        } : undefined} /> : null;
  // One primary (lab `detail-findings`): Submit review when the Review asks it of you; otherwise "Fix N findings"
  // once a finding is accepted and not yet fixed. While findings still wait for a decision and none is accepted there
  // is no primary (the glance names the next step); New round leads only once the round is settled.
  // A Document's findings stand at its sentences, and what should be different is asked for there: no folder to fix them in.
  const documentHref = round?.subject
    ? artifactViewRoute(round.subject.artifactId, { serverId: scope?.serverId, bodyVersion: round.subject.bodyVersion,
        reviewAddress: { reviewId, roundOrdinal: round.ordinal } }) : null;
  const documentAction = documentHref && round?.subject ? { title: t('documentReview.see', { version: round.subject.bodyVersion }), testID: 'review-detail:document',
    onPress: () => router.push(documentHref as never) } : null;
  const offerImplementation = (eligible: ImplementableFindings) => eligible.length > 0 ? {
    title: findings.implement.busy ? t('session.planOutput.sending') : t('runPage.review.implementFixes', { count: eligible.length }),
    testID: 'review-detail:implement-primary', disabled: findings.implement.destinationDisabled,
    onPress: async () => { await implementRows(eligible); },
  } satisfies PageHeaderPrimaryAction : null;
  const implementAction = !isDocumentReview && canEdit && !improveRunRead.running && improve !== 'limit' && !comments.cursor
    ? offerImplementation(allImplementable) : null;
  // A finding marked fixed that the latest round found again leads to its repair: open it again, or go to the first of several.
  const fixedAgainIds = canEdit && !homeUnreachable && round?.ordinal === lastOrdinal && improve !== 'working' && openCounts?.stillFixed
    && (improve !== null || roundCounts?.needsDecision === openCounts.foundAgain) ? findings.rows.flatMap(row => row.fixed && isOpenReviewFinding(row) ? [row.rowId] : []) : [];
  const reopenAction = fixedAgainIds.length === 0 ? null : { testID: 'review-detail:reopen-primary',
    ...(fixedAgainIds.length === 1 ? { title: t('files.reviewComments.durable.reopen'), onPress: () => findings.onReopen(fixedAgainIds[0]!) }
      : { title: t('reviewWalkthrough.detail.tryIt.openFinding'), onPress: () => openTryItFinding(fixedAgainIds[0]!) }) };
  const newRoundAction = offersNewRound
    ? { title: t('reviewWalkthrough.detail.newRound'), loading: newRound.starting,
    onPress: () => { void newRound.open(); } } : null;
  const { continuationSourceRunId } = improveRunRead;
  // The four ways on stand on the page itself, so the head and its menu don't offer them a second time.
  const openWorker = workerSessionId && scope ? () => {
    router.push(buildScopedSessionRouteHref({ sessionId: workerSessionId, serverId: scope.serverId }) as never);
  } : undefined;
  const waysOn: readonly ReviewWayOn[] = !limitReached ? [] : [
    ...(newRound.available && !homeUnreachable && continuationSourceRunId && continuationMachineId && continuationMachineReachability === 'reachable' ? [{
      id: 'again', testID: 'review-detail:another-round', icon: 'arrows-clockwise' as const, title: t('reviewImprove.anotherRound'),
      line: t('reviewImprove.anotherRoundLine', { name: workerName, count: limitReached }), busy: newRound.continuing,
      onPress: () => newRound.continueOnce(continuationSourceRunId, continuationMachineId).then(readCorrectionAgain),
    }] : []),
    ...(giveAway ? [{ id: 'give', testID: 'review-detail:improve-hand-over', icon: 'arrow-right' as const, title: t('reviewImprove.giveAway'), line: t('reviewImprove.giveAwayLine'),
      disabled: improveRunRead.unknown, onPress: giveAway }] : []),
    ...(openWorker ? [{ id: 'mine', testID: 'review-detail:improve-worker', icon: 'hand' as const, title: t('reviewImprove.takeOver'),
      line: t('reviewImprove.takeOverLine', { name: workerName }), onPress: openWorker }] : []),
    ...(canEdit && !homeUnreachable && openThreadIds ? [{ id: 'leave', testID: 'review-detail:leave-open', icon: 'check' as const, title: t('reviewImprove.leaveOpen', { count: limitReached }),
      line: t('reviewImprove.leaveOpenLine'), onPress: () => findings.onDecideMany(openThreadIds, 'reject') }] : []),
  ];
  const newRoundNotice = <>
    {newRound.startResult}
    {newRound.startFailure && scope ? <SurfaceStateCard testID="review-detail:new-round-failed" kind="error" size="line"
      title={t('reviewWalkthrough.detail.newRoundFailed', { round: newRound.startFailure.roundOrdinal })}
      reason={newRound.startFailure.message} action={{ testID: 'review-detail:new-round-failed:run',
        label: t('reviewWalkthrough.detail.workflowRun'), onPress: () => {
          router.push(createWorkflowRunRoute(newRound.startFailure!.runId, scope.serverId));
        } }} /> : null}
    {handOver && correctionUnreadable !== null ? <SurfaceStateCard testID="review-detail:hand-over-waits" kind="warning" size="line"
      title={t('reviewImprove.handOverWaits')}
      // The page already names a Home that doesn't answer, with its retry.
      {...(homeUnreachable ? {} : {
        action: { testID: 'review-detail:hand-over-waits:retry', label: t('common.retry'), onPress: readCorrectionAgain } })} /> : null}
  </>;
  // Only the admitted Review can settle decisions across finding pages.
  const settledNewRoundAction = review?.counts.needsDecision === 0 ? newRoundAction : null;
  // Wait for findings before choosing the primary, so Implement does not replace a premature New round (U8 R5 B6).
  // Runs does not demand the findings page.
  const findingsKnown = !scope || activeTab === 'runs' || comments.status === 'loaded' || comments.status === 'failed';
  // A reviewer that waits for the person leads to its own request, else to its Run, where they answer; Stop then waits under "…".
  const waitingRequest = waitingReviewer?.openRequest;
  const openWaitingRun = waitingRequest ? () => openSessionRequest(waitingRequest) : waitingReviewer ? openReviewRun(round?.runs.find(item => item.runId === waitingReviewer.runId),
    waitingReviewer.runId ? null : runningWorkflowRunId) : null;
  const answerAction = waitingReviewer && openWaitingRun ? { title: reviewRoundReviewerAnswerLabel(waitingReviewer), testID: 'review-detail:waiting-run',
    onPress: openWaitingRun } : null;
  const primaryAction = submitLeads ? { title: t('reviewWalkthrough.detail.submitReview'), onPress: openSubmit }
    : answerAction ? answerAction
    : stopAction ? stopAction
    : personPending || !findingsKnown ? null
    : reopenAction ?? implementAction ?? documentAction ?? settledNewRoundAction;
  // A finding's standing words: its round status and captured scope, then (a Hunt's) its standing across runs.
  const findingFacts = (row: (typeof findings.rows)[number]) => {
    const comment = commentById.get(row.rowId);
    return [...reviewFindingFacts({ appearance: row.appearance, reworded: row.reworded, reopened: row.reopened && !row.fixed, roundOrdinal: selectedRound, scopeAttribution: comment?.scopeAttribution, besidePreExisting, checkerVerdict: checkerVerdicts.get(row.rowId),
      fixCheck: row.fixCheck }),
      ...(comment?.findingIdentity ? historyFactsByIdentity.get(comment.findingIdentity) ?? [] : [])];
  };
  const findingsReadFailed = comments.status === 'failed' || comments.loadMoreFailed;
  if (props.oneByOne && documentHref) return <Redirect href={documentHref as never} />;
  if (props.oneByOne && !isDocumentReview && canEdit && !embedded && !pushedFindingId) {
    const leave = () => {
      if (router.canGoBack()) router.back();
      else router.replace(reviewViewRoute(artifact.id, { serverId: scope?.serverId, task, roundOrdinal: selectedRound }) as never);
    };
    const walkTitle = record.title || t('detailsSurface.review.title');
    // The answers move on to the next card, so a choice that wasn't saved is said above whichever one is shown.
    const unsavedChoices = [...findings.unsavedChoiceByRowId].map(([rowId, choice]) => <ReviewFindingUnsavedChoice key={rowId} choice={choice}
      of={rowId === openFinding ? undefined : findingById.get(rowId)?.finding.title} />);
    const commentsFailure = findingsReadFailed && !homeUnreachable ? <ReviewCommentReadControls comments={comments} retryTestID="review-detail:comments-retry"
      moreTestID="review-findings-load-more-comments" /> : null;
    if (!walkOpen && (comments.status !== 'loaded' || comments.cursor)) return <ItemList testID="review-one:loading">
      <PageHeader title={walkTitle} alwaysShowBack />
      <ItemGroup surface="none" header="none"><BareSectionContent>{homeNotice}{commentsFailure}</BareSectionContent></ItemGroup>
      {findingsReadFailed ? null : <ReviewFindingsLoading />}
    </ItemList>;
    const conversationOf = (row: (typeof findings.rows)[number]) => {
      const opened = findings.openedConversation?.rowId === row.rowId ? findings.openedConversation : null;
      return { followUp: row.followUp ?? opened?.followUp ?? null, askContext: row.askContext ?? opened?.askContext ?? null };
    };
    const acceptedRowIds = findings.implement.eligible().map(row => row.rowId);
    const newerRound = record.rounds.filter(item => item.ordinal > selectedRound && (item.state === 'completed' || item.state === 'partial')).at(-1)?.ordinal;
    return <>
      <ReviewOneByOne key={selectionKey} title={walkTitle} round={lastOrdinal > 1 ? t('reviewWalkthrough.detail.round', { round: selectedRound }) : undefined}
        rows={findings.rows} onShow={setOpenFinding} offline={homeUnreachable} notice={homeUnreachable || readFailure || findingsApprovalNotice ? <>{homeNotice}{findingsApprovalNotice}</> : null}
        failure={unsavedChoices.length > 0 || commentsFailure || findingsErrorNotice || findings.implement.openPendingSession ? <>
          {unsavedChoices}{commentsFailure}{findingsErrorNotice}
          {findings.implement.openPendingSession ? <TextLinkButton testID="review-fix.open-session" size="meta"
            label={t('runs.openSession')} disabled={findings.implement.busy} onPress={findings.implement.openPendingSession} /> : null}
        </> : null}
        onDecide={findings.onDecide} onDecideMany={findings.onDecideMany} onUndo={findings.onUndoDecision}
        onOpenFinding={openDuplicateFinding} onDone={leave}
        askable={rowId => { const row = findingById.get(rowId); const followUp = row ? conversationOf(row).followUp : null; return followUp === null ? null : true; }}
        talking={rowId => (findingById.get(rowId)?.threadEntries.length ?? 0) > 0 || findings.pendingQuestionByRowId[rowId] !== undefined}
        findingFacts={rowId => { const row = findingById.get(rowId); return row ? findingFacts(row) : []; }}
        acceptedRowIds={acceptedRowIds} prepare={prepareWalkMessage} send={sendWalkMessage}
        draftLifetime={detail.lifetime} draftKey={selectionKey}
        newer={newerRound === undefined ? undefined : { from: selectedRound, round: newerRound, onLook: () => { void viewCommands.invoke('review.detail.round', { ordinal: newerRound }); } }}
        sendBlocked={findings.implement.busy || findings.implement.decisionsPending || retryApply !== null} sending={findings.implement.busy}
        renderAsk={rowId => {
          const row = findingById.get(rowId);
          const { followUp, askContext } = row ? conversationOf(row) : { followUp: null, askContext: null };
          return followUp?.available && askContext ? <ReviewFindingAskField onCard rowId={rowId} askContext={askContext} onAsk={message => findings.onAsk(rowId, message)} /> : null;
        }}
        renderSmall={rowId => { const row = findingById.get(rowId); return row ? <React.Suspense fallback={null}><ReviewFindingCodeCorner finding={row.finding} excerptOf={commentById.get(rowId)} /></React.Suspense> : null; }}
        withLeaveKind={(left, card) => <ReviewLeaveKindOffer left={left} offline={homeUnreachable} workspaceOf={rowId => {
          const workspace = commentById.get(rowId)?.workspace;
          return workspace && scope ? { serverId: scope.serverId, machineId: workspace.machineId, rootPath: workspace.path } : null;
        }}>{card}</ReviewLeaveKindOffer>}
        renderFinding={(rowId, asking, arrange) => {
          const row = findingById.get(rowId);
          if (!row) return null;
          const comment = commentById.get(rowId);
          const { followUp, askContext } = conversationOf(row);
          const suggestions = reviewFindingSuggestions(comment, suggestionReviewers);
          return <ReviewFindingPageBody rowId={rowId} finding={row.finding} currentBodyMarkdown={row.currentBodyMarkdown}
            reviewContext={scope ? { reviewId: record.reviewId, commentId: rowId, serverId: scope.serverId } : undefined}
            excerptOf={comment} check={checkViews.get(rowId)} arrange={arrange} seenBefore={findingHistory} attribution={null} reviewers={[]} original={row.original} density="page" divided={false}
            decision={row.decision} decisionEditable={row.decisionEditable} decisionDisabled={!row.decidable} decisionNote={null}
            decisionHistory={(comment && (suggestions.length > 0 || readFindingTryItSteps(comment).length > 0)) || (capture && row.finding.filePath) ? <>
              <FindingSuggestionReasons findingId={rowId} suggestions={suggestions} showGuidance={row.decision === 'undecided' && row.decidable}
                titleForComment={titleForComment} onOpenFinding={openDuplicateFinding} />
              {capture && scope && row.finding.filePath ? <ReviewWholeFileLink path={row.finding.filePath} capture={capture} serverId={scope.serverId} reviewId={record.reviewId} roundOrdinal={selectedRound} /> : null}
              {comment ? <ReviewTryItFindingLink comment={comment} serverId={serverIdForRow} onCard /> : null}
            </> : null}
            onDecide={findings.onDecide} followUp={asking ? followUp : null} threadEntries={row.threadEntries} pendingQuestion={findings.pendingQuestionByRowId[rowId] ?? null}
            expanded onToggleExpanded={toggleFinding} askContext={askContext} onAsk={findings.onAsk} ask={message => findings.onAsk(rowId, message)} />;
        }} />
      {implementationComposer}
    </>;
  }
  if (pushedFindingId) {
    const index = findings.rows.findIndex(row => row.rowId === pushedFindingId);
    const row = findings.rows[index]!;
    const conversation = findings.openedConversation?.rowId === row.rowId ? findings.openedConversation : null;
    const location = formatReviewFindingLocation(row.finding);
    const facts = findingFacts(row);
    const check = checkViews.get(row.rowId);
    const comment = commentById.get(row.rowId);
    const suggestions = reviewFindingSuggestions(comment, suggestionReviewers);
    const reopenBar = canEdit && isFixedButFoundAgain(row);
    const resolution = reviewFindingFixedWords(row, comment);
    const decisionBar = reopenBar || (row.decision !== null && row.decisionEditable !== false);
    // The pushed finding is its own page (lab `detail-finding-390`): its title is the page title under its severity
    // and place in the Review, its facts line names where and who, and its decision waits in the bottom bar. The
    // clarification field is on this page, so its scroller follows the software keyboard (plan 04 C merged B).
    return (
      <View style={{ flex: 1 }}>
        {canEdit && scope && decisionBar ? <ReviewFindingTaskProjectionDemand scope={scope} /> : null}
        <ItemList ref={findingPageScroller} testID="review-detail:finding-page" pageColumn="wide" keyboardAware>
          <PageHeader title={row.finding.title} titleStatement alwaysShowTitle navigationTitle={t('detailsSurface.review.title')}
            testID="review-detail:finding-page:header"
            kicker={joinHappierFacts(reviewSeverityLabel(row.finding.severity),
              // Its place is known once every finding is loaded.
              comments.cursor ? null : t('reviewWalkthrough.detail.findingPosition', { index: index + 1, total: findings.rows.length }))}
            // A fixed finding says so on its own page, as its row does; found again, it says the decision its bar doesn't offer.
            meta={[...(resolution ? [{ key: 'fixed', icon: 'check-circle' as const, text: resolution }]
              : isFixedButFoundAgain(row) && row.decision !== null ? [{ key: 'decision', icon: reviewFindingDecisionGlyph(row.decision), text: reviewFindingDecisionLabel(row.decision) }] : []),
              ...(location ? [{ key: 'location', text: location, mono: true }] : []),
              ...(row.attribution ? [{ key: 'attribution', text: row.attribution.label }] : []),
              ...(check ? [{ key: 'check', text: check.word, ...(check.kind === 'tried' && check.evidence.kind === 'tryIt' ? { icon: 'check' as const } : {}) }] : []),
              ...facts.map(fact => ({ key: `fact:${fact}`, text: fact }))]} />
          {/* A section of its own, so the body starts a section gap under the facts line (U8 R5 C2). */}
          <ItemGroup surface="none"><BareSectionContent><View style={styles.findingPage}>
            {homeNotice}
            <ReviewFindingPageBody rowId={row.rowId} finding={row.finding} currentBodyMarkdown={row.currentBodyMarkdown}
              reviewContext={scope ? { reviewId: record.reviewId, commentId: row.rowId, serverId: scope.serverId } : undefined}
              seenBefore={findingHistory} excerptOf={isDocumentReview ? comment : undefined} check={check}
              attribution={row.attribution} reviewers={row.reviewers} original={row.original} density="page" divided={false}
              decision={row.decision} decisionEditable={row.decisionEditable} decisionDisabled={!row.decidable}
              decisionNote={null}
              decisionHistory={comment ? <>
                <FindingSuggestionReasons findingId={row.rowId} suggestions={suggestions} showGuidance={row.decision === 'undecided' && row.decisionEditable !== false && row.decidable}
                  titleForComment={titleForComment} onOpenFinding={openDuplicateFinding} />
                <ReviewTryItFindingLink comment={comment} serverId={serverIdForRow} />
                <ReviewFindingDecisionHistory key={comment.id} comment={comment}
                  viewerAccountId={viewerAccountId} serverId={serverIdForRow} names={names} />
              </> : null}
              onDecide={findings.onDecide} unsavedChoice={findings.unsavedChoiceByRowId.get(row.rowId)} followUp={row.followUp ?? conversation?.followUp ?? null} threadEntries={row.threadEntries}
              pendingQuestion={findings.pendingQuestionByRowId[row.rowId] ?? null} expanded onToggleExpanded={toggleFinding}
              askContext={row.askContext ?? conversation?.askContext ?? null} onAsk={findings.onAsk} ask={message => findings.onAsk(row.rowId, message)} />
          </View></BareSectionContent></ItemGroup>
          {findingsErrorNotice}
          {decisionBar ? <View style={{ height: SELECTION_ACTION_BAR_RESERVE_PX }} /> : null}
        </ItemList>
        {decisionBar ? <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.reviewDecision} testID="review-detail:decision-bar" visible
          // Three equal answers: one that doesn't fit whole waits in ⋯, never cut.
          overflowBehavior="more"
          accessibilityLabel={row.finding.title}
          actions={reopenBar ? [{ id: 'reopen', label: t('files.reviewComments.durable.reopen'), emphasis: 'secondary',
            renderIcon: (color: string, size: number) => <Icon name="arrow-counter-clockwise" size={size} color={color} />,
            testID: 'review-detail:decision:reopen', onPress: () => findings.onReopen(row.rowId) }] : [...REVIEW_FINDING_DECISIONS.map(decision => ({ id: decision, label: reviewFindingDecisionLabel(decision),
            emphasis: 'secondary' as const, selected: row.decision === decision, testID: `review-detail:decision:${decision}`,
            renderIcon: (color: string, size: number) => <Icon name={reviewFindingDecisionGlyph(decision)} size={size} color={color} />,
            disabled: !row.decidable, onPress: () => findings.onDecide(row.rowId, decision) })),
          ...(canEdit ? [{ id: 'create-task', label: t('runPage.review.createTask'), placement: 'menu' as const,
            renderIcon: (color: string, size: number) => <Icon name="check-square" size={size} color={color} />,
            testID: 'review-detail:decision:create-task', onPress: () => { void findings.onCreateTask(row.rowId); } }] : [])]} /> : null}
      </View>
    );
  }
  const hasQuestions = questionRuns.offers.length > 0 || findings.questions.length > 0;
  const followUpDock = findings.dockMembers.length > 0 && findings.questions.length > 0 && openFinding === null ? <ReviewFollowUpDock
    sessionId={findings.dockMembers[0]?.sessionId ?? null} serverId={scope?.serverId ?? null} accountLifetime={binding}
    draftRunId={findings.dockMembers[0]?.runId ?? null} members={findings.dockMembers}
    recipient={findings.dockRecipient} followUp={findings.followUp} onSend={findings.askReviewers} /> : null;
  // A settled round without findings leads with what its reviewers wrote; under findings each overview waits folded.
  const overviewLeads = findings.rows.length === 0 && comments.status !== 'idle' && comments.status !== 'loading';
  const findingsEmptyLine = <SurfaceStateCard testID="review-detail:findings-empty" kind="empty" size="line"
    title={t(round?.state === 'running' ? 'reviewWalkthrough.detail.findingsNoneYet'
      // A round that never finished can't say its code has no findings.
      : round?.state === 'failed' || round?.state === 'cancelled' ? 'reviewWalkthrough.detail.findingsNoneSaved'
        : 'reviewWalkthrough.detail.findingsEmpty')} />;
  // While the page already says its Home can't be reached, the read that needs it doesn't say it again.
  const commentReadControls = findingsReadFailed && homeUnreachable ? null : <ReviewCommentReadControls comments={comments} retryTestID="review-detail:comments-retry"
    moreTestID="review-findings-load-more-comments" />;
  // The walk opens as its own page and reads every finding there, so another page's section offers it while more wait
  // behind "Load more": also when only those still need a decision.
  const oneByOneOffered = !isDocumentReview && canEdit && (embedded || !comments.cursor) && (reviewWalkRowIds(findings.rows).length > 0
    || (embedded && comments.cursor != null && selectedRound === lastOrdinal && (review?.counts.needsDecision ?? 0) > 0));
  // The findings, as the page's Findings tab and an embedded Review both draw them.
  const findingsBody = (
      <>
        {/* A reviewer's question leads (lab detail-findings): answering it can change every finding under it. */}
        {hasQuestions ? <ItemGroup testID="review-detail:questions" surface="none"
          title={t('session.reviewFindings.questionsTitle')}>
          {questionRuns.offers.length > 0 ? <ReviewRunQuestionOffers key={selectionKey}
            offers={questionRuns.offers} binding={binding} canAnswer={canEdit} /> : null}
          <ReviewQuestions questions={findings.questions} multiReviewer={(round?.reviewerIds.length ?? 0) > 1}
            canAnswer={findings.canFollowUp} onAnswer={findings.setReplyToQuestion} />
          {/* Why a question can't be answered now stands with the question, not at the foot of the page. */}
          {followUpDock && !findings.followUp.available ? <BareSectionContent><View style={styles.questionNote}>{followUpDock}</View></BareSectionContent> : null}
        </ItemGroup> : null}
        {/* Known findings stay, the opened one too, while they are read again. */}
        {findings.rows.length === 0 && (comments.status === 'idle' || comments.status === 'loading') ? <ReviewFindingsLoading embedded={embedded} followsSection={hasQuestions} />
          : findings.rows.length > 0 ? <ReviewFindingsList rows={findingListRows} embedded={embedded} followsSection={hasQuestions} hasMore={comments.cursor != null}
              revealRequest={!phone && linkedFindingReveal?.key === openFinding && linkedFindingReveal !== handledFindingReveal
                ? linkedFindingReveal : undefined}
              selection={comments.cursor ? undefined : listSelection}
              onOneByOne={oneByOneOffered ? openOneByOne : undefined}
              renderRow={renderFindingRow} />
            // A settled round that found nothing says so in one line (the glance already says "Nothing to fix").
            // A running round that found nothing yet says so too (U8 R6 RN2). A failed round says it
            // too, under the verdict that says it failed, so the tab never stands blank.
            // Inside another page the card's "Nothing to fix" already says it, right above.
            : findings.unavailableFindings.length === 0 && comments.status === 'loaded' && !comments.cursor
              && !(embedded && round?.state === 'completed')
              // In a bare section of its own, so the line starts where the findings' titles would.
              ? embedded ? findingsEmptyLine : <ItemGroup surface="none">{findingsEmptyLine}</ItemGroup> : null}
        {findings.unavailableFindings.map(comment => {
          // A finding this page can't draw names its place and why, and offers what can still be done: read it again when
          // its words couldn't be read, or see the code it points at when it was saved without its details.
          const testID = `review-detail:unavailable-finding:${comment.id}`;
          const redacted = Boolean(comment.flags.redacted || comment.tombstone);
          const words = redacted ? undefined : resolveReviewCommentBodyPromptDefault(comment.body);
          const location = formatReviewCommentAnchor(comment);
          const title = redacted ? t('reviewWalkthrough.detail.findingRedacted')
            : words === undefined ? t('reviewWalkthrough.detail.findingUnreadable')
              : location ? t('reviewWalkthrough.detail.findingNoDetailsAt', { location }) : t('reviewWalkthrough.detail.findingNoDetails');
          const action = redacted ? undefined
            : words === undefined ? { label: t('common.retry'), testID: `${testID}:action`, onPress: () => void comments.refresh() }
              // Only the Review's own page has Changes to go to.
              : location && scope && !embedded && !isDocumentReview ? { label: t('reviewWalkthrough.detail.showInChanges'), testID: `${testID}:action`,
                onPress: () => { void viewCommands.invoke('review.detail.tab', { tab: 'changes' }); } } : undefined;
          return <SurfaceStateCard key={comment.id} testID={testID} kind="warning" size="line" title={title}
            {...(words ? { reason: words } : {})} {...(action ? { action } : {})} />;
        })}
        {commentReadControls}
        {/* After this Hunt's own findings: what an earlier one left open and this one didn't report. While it works it still may. */}
        {!embedded && !comments.cursor && comments.status === 'loaded' && round && round.state !== 'running'
          ? <ReviewEarlierOpenFindings items={history.data?.items} scope={scope} /> : null}
        {!embedded && canEdit && selecting && !comments.cursor ? <View style={{ height: SELECTION_ACTION_BAR_RESERVE_PX }} /> : null}
        {questionRunsLoading
          ? <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /> : null}
        {questionRuns.state.kind === 'unavailable' && !(canRecoverFromDirectRun && questionRuns.state.reason === 'read_failed')
          ? <SurfaceStateCard testID="review-detail:questions-unavailable"
          kind={questionRuns.state.reason === 'read_failed' ? 'error' : 'unavailable'} size="line"
          title={questionRuns.state.reason === 'temporarily_unavailable' ? t('session.reviewFindings.questionsMachineUnavailable')
            : questionRuns.state.reason === 'run_missing' ? t('session.reviewFindings.questionsRunMissing')
              : t('surfaceState.couldNotOpen', { name: t('session.reviewFindings.questionsTitle') })}
          action={{ label: t(questionRuns.state.reason === 'run_missing' ? 'surfaceState.checkAgain' : 'common.retry'),
            onPress: questionRuns.retry }} /> : null}
        {/* What the reviewers took as given, after the findings that rest on it (lab detail-findings). */}
        {findings.assumptions.length > 0 ? <ItemGroup testID="review-detail:assumptions" surface="none"
          title={t('session.reviewFindings.assumptionsTitle')}
          description={t('reviewWalkthrough.detail.assumptionsDescription')}>
          <BareSectionContent><View style={styles.assumptions}>
            {findings.assumptions.map(({ member, assumption }) => <Text key={`${member.reviewerContentKey ?? member.runId}:${assumption.id}`} selectable variant="body"
              testID={`review-detail:assumption:${assumption.id}`} style={styles.assumption}>
              {(round?.reviewerIds.length ?? 0) > 1 ? `${member.reviewerLabel} · ` : null}{withInlineCode(assumption.text, Typography.variant('body').fontSize)}
            </Text>)}
          </View></BareSectionContent>
        </ItemGroup> : null}
        {/* Each reviewer's overview, at the foot after the findings it explains (lab decision 5): it restates the verdict and
            names what it covered or withheld, so it never stands between the person and the findings (J5 D2). */}
        {reviewOverview && !overviewLeads ? <ItemGroup title={t('settings.overview')}>
          {overviews.map(overview => <CountedDisclosureItem key={overview.key} testID={overview.testID} title={overview.title}>
            <SectionContentRow showDivider={false}>
              <MarkdownView markdown={overview.markdown} agentTexMath textStyle={styles.prose} />
            </SectionContentRow>
          </CountedDisclosureItem>)}
        </ItemGroup> : null}
        {reviewOverview && overviewLeads ? overviews.map(overview => <ItemGroup key={overview.key}
          testID={overview.testID} title={overview.title} surface="none">
          {/* Review prose, set like the finding page body: on the title's edge, at the review body size. */}
          <BareSectionContent><MarkdownView markdown={overview.markdown} agentTexMath textStyle={styles.prose} /></BareSectionContent>
        </ItemGroup>) : null}
        {findings.followUp.available ? followUpDock : null}
        {findingsErrorNotice}
        {findingsApprovalNotice}
      </>
  );
  if (embedded) {
    // A section of another page (FINALISE B3): that page owns the heading; the round's quality line and findings follow.
    return <View testID="review-detail:embedded">
      {homeNotice}
      {requiredGroupNotice}
      {peopleApprovalNotice}
      {peopleEditor ? <ItemGroup testID="review-detail:people-editor" title={t('reviewWalkthrough.detail.people')}
        titleAccessory={<Text variant="meta">{t('reviewWalkthrough.detail.round', { round: selectedRound })}</Text>}>
        {peopleEditor}</ItemGroup> : null}
      {newRoundNotice}
      {newRound.available && props.renderNewRoundOffer ? props.renderNewRoundOffer({
        reviewedHead: newRound.baselineHead, refusal: newRound.rangeRefusal, pending: newRound.starting,
        onReview: scope => { void newRound.open(scope); },
      }) : null}
      {scope && newRound.approval.approvalPending && newRound.approval.approvalId ? <ActionApprovalPendingNotice
        testID="review-detail:new-round-approval" message={t('approvals.title')}
        onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(newRound.approval.approvalId!)}?serverId=${encodeURIComponent(scope.serverId)}`)} /> : null}
      {roundQuality.quality || roundQuality.unavailableReason === 'partial' ? <ReviewQualityLines quality={roundQuality.quality ?? null}
        range={round ? readReviewRoundRangeV1(round) : undefined}
        reviewers={qualityReviewers} total={round ? reviewRoundScorerCount(round) : 0} /> : null}
      {canEdit && scope && openFinding != null ? <ReviewFindingTaskProjectionDemand scope={scope} /> : null}
      {findingsBody}
    </View>;
  }
  // Select mode's one bottom bar (lab `detail-bulk`): the decision verbs for the selected findings, pinned over the
  // page's bottom; applying the decided fixes stays the header's primary, and the rare actions wait under "…".
  const bulkBar = canEdit && !comments.cursor ? <ReviewFindingBulkBar store={selectionStore} pending={comments.pending}
    scope={scope} onDecide={findings.onDecideMany} onCreateTask={findings.createTask} /> : null;
  const runStop = stopTargetKey && stoppableWorkflowRunId
      ? <ReviewRunStop key={stopTargetKey} runId={stoppableWorkflowRunId} title={stopTitle} sourceServerId={artifact.sourceServerId} onAction={setStopAction}
        // Only the first round is surely its requester's own, so only there does an unknown Workflow run mean there is none.
        ownRun={runningWorkflowRunId !== null && round?.ordinal === 1 && requesterAccountId !== null && requesterAccountId === scope?.accountId}
        round={record && runningWorkflowRunId !== null && round?.ordinal === lastOrdinal ? { reviewId: record.reviewId, roundOrdinal: round.ordinal, runs: round.runs } : null} />
      : stopTargetKey && stoppableDirectRun && binding
        ? <ReviewExecutionRunStop key={stopTargetKey} run={stoppableDirectRun} title={stopTitle} lifetime={binding} onAction={setStopAction} onStopped={acceptStop} />
        : stopTargetKey && roundAbandoned && binding && record && round
          ? <ReviewRoundClose key={stopTargetKey} title={stopTitle} round={{ reviewId: record.reviewId, roundOrdinal: round.ordinal, runs: round.runs }}
            scope={binding.scope} onAction={setStopAction} />
          : null;
  // Only a round of nothing but testers can go through a whole app, and a link into its report opens the report.
  const mayExplore = !embedded && !isDocumentReview && !capture && !focusedStep && round !== undefined
    && round.reviewerIds.length > 0 && round.reviewerIds.every(id => round.tryItReviewerIds?.includes(id));
  // A person's own Stop has no cause beyond what the page already says.
  const explorationEnd = !round || !glance || round.state === 'running' || round.state === 'completed' ? null
    : round.state === 'partial' ? reviewRoundFailureReason(selectedRoundProjection?.reviewers) ?? glance.sentence : joinHappierFacts(...(round.state === 'cancelled' ? [] : [glance.sentence]), ...glance.facts);
  return (
    <ReviewArtifactPageContent artifact={artifact} addressedScope={props.addressedScope} onDeleted={props.onDeleted}
      reviewId={artifact.id} serverId={artifact.sourceServerId ?? scope?.serverId ?? null}
      accountLifetime={detail.lifetime} task={task} selection={props.pluginPageSelection}>{(menu, operations) => {
    const headerMenu: readonly PageHeaderMenuAction[] = [...(canSubmit && !submitLeads && !submitDraft ? [{ id: 'submit', testID: 'review-detail:submit-menu',
        title: t('reviewWalkthrough.detail.submitReview'), onSelect: openSubmit }] : []),
        ...((correctionKey && !correctionOpen) || openPullRequestPublication ? [{ id: 'request-changes', testID: 'review-detail:request-changes',
          title: t('reviewWalkthrough.detail.requestChanges'),
          onSelect: openPullRequestPublication ?? (() => { if (correctionKey) setOpenedSubmit({ correctionKey }); }) }] : []),
        ...((submitLeads || reopenAction) && implementAction ? [{ id: 'implement', testID: 'review-detail:implement-menu', title: implementAction.title,
        disabled: implementAction.disabled, onSelect: implementAction.onPress }] : []),
        ...(answerAction && stopAction ? [{ id: 'stop', testID: stopAction.testID, title: stopAction.title,
        disabled: stopAction.disabled, loading: stopAction.loading, onSelect: async () => { await stopAction.onPress(); } }] : []),
        ...(newRoundAction && primaryAction !== newRoundAction ? [{ id: 'new-round', testID: 'review-detail:new-round',
        title: newRoundAction.title, onSelect: newRoundAction.onPress }] : []),
        ...(handoverMenu ? [handoverMenu] : []),
        ...(canEditPeople ? [{ id: 'edit-reviewers', testID: 'review-detail:edit-reviewers', title: t('reviewWalkthrough.detail.people'),
          disabled: !humanActions.ready, onSelect: () => setPeopleOpen(true) }] : []),
        ...(documentAction && primaryAction !== documentAction ? [{ id: 'document', testID: documentAction.testID, title: documentAction.title,
        onSelect: documentAction.onPress }] : []),
        ...(isDocumentReview ? [] : [{ id: 'copy-fix-prompt', testID: 'review-detail:copy-fix-prompt', title: t('reviewWalkthrough.detail.copyFixPrompt'),
        disabled: findings.implement.destinationDisabled, onSelect: async () => { await findings.implement.copyPrompt(selectionStore.getSnapshot().selectedKeys.size > 0
          ? [...selectionStore.getSnapshot().selectedKeys] : undefined); } }]),
        ...(operations.canShare ? [{ id: 'share', testID: 'review-detail:share', title: t('artifacts.browser.actions.share'),
          onSelect: async () => { await operations.share(); } }] : []),
        ...menu,
        ...(operations.canManage ? [{ id: 'delete', testID: 'review-detail:delete', title: t('artifacts.delete'), destructive: true,
          loading: operations.deleting, onSelect: async () => { await operations.remove(); } }] : [])];
    // Asking someone never shares the Review; the row that says who still needs access leads to where it is given.
    const shownRounds = operations.canShare && human?.requests.some(request => request.roundOrdinal === lastOrdinal && request.needsAccess)
      ? rounds.map(item => item.ordinal !== lastOrdinal ? item : { ...item, groups: item.groups.map(group => group.id !== 'people' ? group
        : { ...group, action: <TextLinkButton size="meta" testID="review-detail:people:share" label={t('artifacts.browser.actions.share')}
          onPress={() => { void operations.share(); }} /> }) }) : rounds;
    // While they work, only a tester's own first words say what it is on its way through.
    const testing = binding && round?.state === 'running' ? liveReviewers?.testers ?? [] : [];
    const roundsAtWork = testing.length === 0 || !binding || !round ? shownRounds : shownRounds.map(item => item.ordinal !== round.ordinal ? item
      : { ...item, groups: item.groups.map(group => {
        const own = testing.filter(tester => group.id === 'reviewers' || group.participants.some(participant => participant.id === tester.reviewerId));
        return own.length === 0 ? group : { ...group, under: own.map(tester => <ReviewTryItChosen key={`${tester.sessionId}:${round.ordinal}`}
          lifetime={binding} sessionId={tester.sessionId} startedAt={round.startedAt} />) };
      }) });
    return (
    <PagePinnedBarSlotContext.Provider value={phone ? pinnedBar : null}>
    <View style={{ flex: 1 }}>
    {canEdit && scope && activeTab === 'findings' && openFinding != null
      ? <ReviewFindingTaskProjectionDemand scope={scope} /> : null}
    <AppMapReview enabled={mayExplore} active={presented} lifetime={binding} reviewId={artifact.id} title={record.title || t('detailsSurface.review.title')} round={tryItRound}
      workflowRunId={round ? reviewRoundWorkflowRunId(round, detail.data?.review.workflowRunId ?? null) : null}
      nameOf={id => selectedRoundProjection?.reviewers.find(reviewer => reviewer.reviewerId === id)?.name ?? ''}
      stop={stopAction} stopWatch={runStop} stopped={explorationEnd}>
    <ReviewDetailView
      title={record.title || t('detailsSurface.review.title')}
      subjectIcon={review ? reviewSubjectIcon(review, record.rounds.at(-1)?.comparisonCapture?.input.source.kind) : undefined}
      meta={meta}
      primaryAction={primaryAction}
      headerSelection={{ store: selectionStore, present: keys => {
        if (keys.size === 0) return { primaryAction, menu: headerMenu };
        const eligible = findings.implement.eligible([...keys]);
        const selectedImplement = implementAction ? offerImplementation(eligible) : null;
        const selectedPrimary = submitLeads || answerAction || stopAction || personPending || !findingsKnown
          ? primaryAction : selectedImplement ?? documentAction ?? settledNewRoundAction;
        return { primaryAction: selectedPrimary, menu: headerMenu.flatMap(item => item.id === 'implement'
          ? selectedImplement ? [{ ...item, title: selectedImplement.title, onSelect: selectedImplement.onPress }] : []
          : item.id === 'copy-fix-prompt' ? [{ ...item, disabled: eligible.length === 0 || findings.implement.destinationDisabled }]
          : item.id === 'new-round' && selectedPrimary === newRoundAction ? [] : [item]) };
      } }}
      qualityReviewerCount={round ? reviewRoundScorerCount(round) : 0}
      qualityAction={retryReviewers && unfinishedReviewers.length > 0 ? <TextLinkButton size="meta"
        testID="review-detail:partial:retry"
        // The same Agent and model would stop again on its limit or sign-in; the press opens the round where another one is picked.
        label={stoppedEngines.length > 0 && stoppedEngines.length === unfinishedReviewers.length ? t('reviewWalkthrough.detail.chooseAnotherModel')
          : unfinishedReviewers.length === 1 ? t('reviewWalkthrough.detail.retryReviewer', { name: unfinishedReviewers[0]!.name })
          : t(REVIEW_CREW_WORDS.retry[retriedCrew], { count: unfinishedReviewers.length })}
        onPress={() => retryReviewers(unfinishedReviewers)} /> : null}
      notice={<>
        {homeNotice}
        {requiredGroupNotice}
        {newRoundNotice}
        {scope && newRound.approval.approvalPending && newRound.approval.approvalId ? <ActionApprovalPendingNotice
        testID="review-detail:new-round-approval" message={t('approvals.title')}
        onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(newRound.approval.approvalId!)}?serverId=${encodeURIComponent(scope.serverId)}`)} /> : null}
        {peopleApprovalNotice}
        {runStop}</>}
      menu={headerMenu}
      detailPending={personPending}
      glance={glance!}
      // Where the limit's rounds are still being read, the card waits for its place under them.
      glanceAction={limitReached !== null && roundThreads ? <ReviewLimitReached {...roundThreads} waysOn={waysOn} handedOver={handedOver} handedToPerson={handedToPerson} onOpen={openComment} /> : improve ? <>
        {handedToPerson && (improve !== 'limit' || openThreadIds) ? <ReviewPersonHandedOver {...handedToPerson} /> : null}
        {improve === 'working' && roundThreads ? <ReviewRoundThreads {...roundThreads} nextRound={lastOrdinal + 1} onOpen={openComment} /> : null}
        <View style={styles.failedActions}>
        {openWorker ? <TextLinkButton size="meta" testID="review-detail:improve-worker"
          label={t('reviewImprove.openWorker', { name: workerName })} onPress={openWorker} /> : null}
        {giveAway && handedOver && personHandover.canGive ? <ReviewHandedOver {...handedOver}><TextLinkButton size="meta" testID="review-detail:improve-hand-over" disabled={improveRunRead.unknown}
          label={t('reviewImprove.handOver')} onPress={() => { void giveAway(); }} /></ReviewHandedOver> : null}
        </View>
      </> : handedToPerson ? <ReviewPersonHandedOver {...handedToPerson} />
      : round?.state === 'failed' || round?.state === 'cancelled' ? <View style={styles.failedActions}>
        {failedSignInRoute ? <ReviewerSignInLink testID="review-detail:failed-sign-in" route={failedSignInRoute} /> : null}
        {changeStoppedEngine ? <TextLinkButton size="meta" testID="review-detail:failed-change-model"
          label={t('reviewWalkthrough.detail.chooseAnotherModel')} onPress={changeStoppedEngine} /> : null}
        {newRound.startAgain ? <TextLinkButton size="meta" testID="review-detail:failed-start-again"
          label={t('reviewWalkthrough.detail.startAgain')} onPress={() => { void newRound.startAgain?.(); }} /> : null}
        <ReviewRunLink testID="review-detail:failed-run" run={round.runs.find(item => item.kind === 'execution')}
          scope={scope} workflowRunId={reviewRoundWorkflowRunId(round, detail.data?.review.workflowRunId ?? null)} />
      </View> : null}
      quality={roundQuality.quality}
      qualityRange={round ? readReviewRoundRangeV1(round) : undefined}
      qualityUnavailableReason={roundQuality.unavailableReason}
      qualityReviewers={qualityReviewers}
      rounds={roundsAtWork}
      roundChoices={roundChoices}
      selectedRound={selectedRound}
      onSelectRound={ordinal => { void viewCommands.invoke('review.detail.round', { ordinal }); }}
      submit={correctionOpen && detail.lifetime && props.task ? (
        <React.Suspense fallback={<ReviewFindingsLoading />}><ReviewRequestChangesPanel key={correctionKey} reviewId={artifact.id} roundOrdinal={selectedRound}
          lifetime={detail.lifetime} task={props.task} selection={selectionStore} findings={findingById}
          onClose={() => setOpenedSubmit(null)} /></React.Suspense>
      ) : submitDraft ? (
        <React.Suspense fallback={<ReviewFindingsLoading />}><ReviewSubmitPanel roundOrdinal={submitDraft.human.roundOrdinal}
          initialVerdict={submitDraft.human.verdicts.find(item => item.roundOrdinal === submitDraft.human.roundOrdinal && item.accountId === viewerAccountId)}
          blockedReason={canSendDraft ? undefined : t('common.unavailable')}
          onCancel={() => setOpenedSubmit(null)} onSubmit={submit} /></React.Suspense>
      ) : null}
      editor={peopleEditor}
      changes={isDocumentReview ? null : <React.Suspense fallback={<SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />}>
      {scope ? (
        <>
        {changesReviewers.length > 1 ? <View style={{ paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() }}>
          <SegmentedTabBar role="radiogroup" presentation="pills" segmentSizing="content"
            accessibilityLabel={t('reviewWalkthrough.start.whoReviews')}
            overflow={{ label: t('reviewWalkthrough.start.whoReviews') }}
            tabs={[{ id: 'all', label: t('common.all'), testID: 'review-changes:reviewer:all' },
              ...changesReviewers.map((engineId, index) => ({ id: `reviewer:${engineId}`,
                label: reviewCommentEngineName(engineId, index), testID: `review-changes:reviewer:${engineId}` }))]}
            activeTabId={selectedChangesReviewer === null ? 'all' : `reviewer:${selectedChangesReviewer}`}
            onSelectTab={id => { void viewCommands.invoke('review.detail.filter_reviewer', { engineId: id === 'all' ? null : id.slice('reviewer:'.length) }); }} />
        </View> : null}
        {selectedChangesReviewer !== null && comments.cursor != null ? <SurfaceStateCard
          testID="review-detail:changes-filtered-within-loaded" kind="empty" size="line"
          title={t('reviewWalkthrough.collection.filteredWithinLoaded')} /> : null}
        <ReviewChangesHost active={showsChanges} viewsAreTabs reviewId={record.reviewId} roundOrdinal={selectedRound} scope={scope} capture={capture}
          comments={roundComments} view={changesView} onSelectView={selectChangesView} onOpenComment={openComment} />
        </>
      ) : null}
      </React.Suspense>}
      tabs={tabs}
      tabsTrailing={activeTab === 'qa' && hasTester && !phone ? <ReviewTryItShortcuts testID="review-try-it:shortcuts" /> : null}
      activeTab={activeTab}
      onSelectTab={tab => { void viewCommands.invoke('review.detail.tab', { tab }); }}
    >
      {activeTab === 'findings' ? findingsBody : null}
      {activeTab === 'qa' && scope && compareApprovalId ? <ActionApprovalPendingNotice
        testID="review-detail:compare-approval" message={t('approvals.title')}
        onOpenApproval={() => router.push(`/inbox/approvals/${encodeURIComponent(compareApprovalId)}?serverId=${encodeURIComponent(scope.serverId)}`)} /> : null}
      {activeTab === 'qa' ? <ReviewTryItAdded key={`added:${selectedRound}`} added={addedTryIt} /> : null}
      {activeTab === 'qa' && hasTester && round ? <React.Suspense fallback={<ReviewFindingsLoading />}>
        <ReviewTryItReport key={round.ordinal} title={record.title || t('detailsSurface.review.title')} testers={tryIt.testers} features={tryIt.features} featurePages={featurePages?.faces} featureRead={featurePages} findings={tryIt.findings}
          focus={focusedStep?.roundOrdinal === round.ordinal ? focusedStep : null} isActive={presented} lifetime={binding} code={tryItCode} rounds={tryItRounds} again={tryItAgain} compare={tryItCompare} opensCompare={props.comparing} linkTo={linkToTryItStep}
          onDecide={findings.onDecide} onOpenFinding={openTryItFinding} onClose={closeTryIt}
          onKeepTest={binding && tryItRound === round ? keepTest : undefined} savedTests={savedTests.tests} onDrawn={savedTests.onDrawn} onOpenTest={openSavedTest} onKeepAll={binding && tryItRound === round ? keepAllTests : undefined} howToTry={howToTry} />
      </React.Suspense> : null}
      {activeTab === 'runs' && round ? <ReviewRoundRuns round={round} scope={scope} reads={questionRuns.runs} roster={roster}
        reviewers={selectedRoundProjection?.reviewers} unfinishedReviewers={selectedRoundProjection?.unfinished}
        signInRoutes={signInRoutes}
        workflowRunId={detail.data?.review.workflowRunId ?? null}
        subjectKind={review?.subjectKind ?? null} onRetry={retryReviewers}
        onChangeEngine={round.ordinal === lastOrdinal ? newRound.changeEngine : null} /> : null}
      {activeTab === 'runs' && scope && implementationRunIds?.length ? <ItemGroup title={t('reviewWalkthrough.detail.implementWorkflow')}>
        {implementationRunIds.map(runId => <Item key={runId} testID={`review-detail:implementation-run:${runId}`} title={t('reviewWalkthrough.detail.implementWorkflow')}
          onPress={() => router.push(createWorkflowRunRoute(runId, scope.serverId))} />)}
      </ItemGroup> : null}
      {activeTab === 'activity' ? <React.Suspense fallback={<ReviewFindingsLoading />}>
        {comments.status === 'idle' || comments.status === 'loading' ? <ReviewActivityLoading />
          : <ReviewActivityFeed events={activityEvents} viewerAccountId={scope?.accountId ?? null} names={names} />}
        {commentReadControls}
      </React.Suspense> : null}
    </ReviewDetailView>
    </AppMapReview>
    {savedTests.reader}
    {activeTab === 'findings' ? bulkBar : null}
    {phone ? <PagePinnedBarHost slot={pinnedBar} testID="review-detail:pinned-bar" /> : null}
    {implementationComposer}
    {presented && binding && record && round && runningWorkflowRunId && round.reviewerIds.length > 0
      ? <ReviewRunReviewerSteps key={runningWorkflowRunId} runId={runningWorkflowRunId} reviewId={record.reviewId} round={round}
        lifetime={binding} onSteps={setReviewerSteps} onRuns={setReviewerRuns} /> : null}
    </View>
    </PagePinnedBarSlotContext.Provider>
    ); }}</ReviewArtifactPageContent>
  );
}

// The full page alone owns Artifact sharing and deletion.
function ReviewArtifactPageContent(props: Omit<React.ComponentProps<typeof ReviewPagePluginContent>, 'children'> & Readonly<{
  artifact: DecryptedArtifact;
  addressedScope?: ServerAccountScope;
  onDeleted?: (artifactId: string) => void;
  children: (menu: readonly PageHeaderMenuAction[], operations: ReturnType<typeof useArtifactOperations>) => React.ReactNode;
}>) {
  const { artifact, addressedScope, onDeleted, children, ...page } = props;
  const operations = useArtifactOperations(artifact, onDeleted, addressedScope);
  return <ReviewPagePluginContent {...page}>{menu => children(menu, operations)}</ReviewPagePluginContent>;
}

function ReviewFindingBulkBar(props: Readonly<{
  store: ListMultiSelectionStore;
  pending: Readonly<Record<string, ReviewTriageStatus>>;
  scope: ServerAccountScope | null;
  onDecide: ReturnType<typeof useReviewFindingsModel>['onDecideMany'];
  onCreateTask: (rowIds: readonly string[]) => Promise<boolean>;
}>) {
  const selection = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot);
  const selectedRowIds = React.useMemo(() => [...selection.selectedKeys], [selection.selectedKeys]);
  const busy = selectedRowIds.some(id => props.pending[id] !== undefined);
  return <>
    {selection.isSelectionMode && selectedRowIds.length > 0 && props.scope
      ? <ReviewFindingTaskProjectionDemand scope={props.scope} /> : null}
    <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.reviewFindings} testID="review-detail:selection" visible={selection.isSelectionMode}
      label={t('sessionsList.selectionSelectedCount', { count: selectedRowIds.length })}
      count={selectedRowIds.length}
      dismiss={{ label: t('common.cancel'), presentation: 'glyph', disabled: busy, onPress: props.store.exit }}
      actions={[
        ...REVIEW_FINDING_DECISIONS.map(decision => ({ id: decision, label: reviewFindingDecisionLabel(decision),
          emphasis: decision === 'accept' ? 'primary' as const : 'secondary' as const,
          testID: `review-detail:bulk:${decision}`, disabled: busy || selectedRowIds.length === 0,
          renderIcon: (color: string, size: number) => <Icon name={reviewFindingDecisionGlyph(decision)} size={size} color={color} />,
          onPress: () => { void props.onDecide(selectedRowIds, decision); } })),
        { id: 'needs_refinement', label: reviewFindingDecisionLabel('undecided'), emphasis: 'secondary',
          testID: 'review-detail:bulk:needs_refinement', disabled: busy || selectedRowIds.length === 0,
          renderIcon: (color: string, size: number) => <Icon name={reviewFindingDecisionGlyph('undecided')} size={size} color={color} />,
          onPress: () => { void props.onDecide(selectedRowIds, 'needs_refinement'); } },
        { id: 'create-task', label: t('runPage.review.createTask'), emphasis: 'secondary', placement: 'menu',
          testID: 'review-detail:bulk:create-task', disabled: busy || selectedRowIds.length === 0,
          renderIcon: (color: string, size: number) => <Icon name="check-square" size={size} color={color} />,
          onPress: () => { void props.onCreateTask(selectedRowIds); } },
      ]} />
  </>;
}

/**
 * The round's reviewers (lab `detail-runs`): a "Reviewers" section, each row its mark, name and (once its run was read)
 * model, how it ended (rose when it didn't finish), its findings and duration in the meta column, and Retry on one that
 * didn't finish. A running
 * reviewer its Machine answered for is the shared Run row. The Workflow that ran them is the section's own link, so the
 * tab's count is the rows it draws.
 */
function reviewRoundWorkflowRunId(round: ReviewArtifactV1['rounds'][number], originalWorkflowRunId?: string | null): string | null {
  return round.runs.find(run => run.kind === 'workflow')?.runId ?? (round.ordinal === 1 ? originalWorkflowRunId ?? null : null);
}

/** Opens the run behind a verdict (the one that failed or waits): its Workflow run, else its reviewer's own; null when neither can open. */
function useOpenReviewRun(scope: ServerAccountScope | null) {
  const router = useRouter();
  const openRunDetails = useOpenExecutionRunDetails();
  return (run: ReviewRecordRound['runs'][number] | undefined, workflowRunId: string | null): (() => void) | null => {
    if (!scope) return null;
    if (workflowRunId) return () => router.push(createWorkflowRunRoute(workflowRunId, scope.serverId));
    return run?.kind === 'execution' ? () => { void openRunDetails({ sessionId: run.sessionId ?? null, serverId: scope.serverId,
      machineId: run.machineId, runId: run.runId }); } : null;
  };
}

/** The way from a failed verdict to the run behind it. */
function ReviewRunLink(props: Readonly<{ testID: string; run: ReviewRecordRound['runs'][number] | undefined;
  scope: ServerAccountScope | null; workflowRunId: string | null }>) {
  const open = useOpenReviewRun(props.scope)(props.run, props.workflowRunId);
  return open ? <TextLinkButton size="meta" testID={props.testID} label={t('runs.openRun')} onPress={open} /> : null;
}

/** The request a tester's Session asks, over the page, which still stands there once it is answered. */
const openSessionRequest = ({ artifactId, serverId }: NonNullable<ReviewRoundReviewer['openRequest']>): void => {
  showApprovalReview({ artifactId, serverId, onDismissed: () => {} });
};

export function ReviewRoundRuns(props: Readonly<{
  round: ReviewRecordRound;
  scope: ServerAccountScope | null;
  reads?: ReadonlyMap<string, ReviewRoundRunRead>;
  /** The Review's roster, so a reviewer has the same name here as in every other round. */
  roster?: ReturnType<typeof reviewRosterOf>;
  /** Precomputed reviewer rows for this round when the host already projected them. */
  reviewers?: readonly ReviewRoundReviewer[];
  signInRoutes?: ReadonlyMap<string, string>;
  /** Precomputed unfinished reviewers for this round when the host already projected them. */
  unfinishedReviewers?: readonly ReviewRetriedReviewer[];
  /** The original Workflow run, for older first rounds without a reference. */
  workflowRunId?: string | null;
  /** What the round read, for the section's line ("Each read the whole repository."). */
  subjectKind?: ReviewSubjectKindV1 | null;
  /** Retry reviewers that did not finish, as a new round with only them (the latest round only). */
  onRetry?: ((reviewers: readonly ReviewRetriedReviewer[]) => void) | null;
  /** Give reviewers their Agent or model stopped another one, in a new round (the latest round only). */
  onChangeEngine?: ((reviewers: readonly ReviewRetriedReviewer[]) => void) | null;
}>) {
  const router = useRouter();
  const openRunDetails = useOpenExecutionRunDetails();
  const { theme } = useUnistyles();
  const { scope } = props;
  const settled = props.round.state !== 'running';
  const reviewers = React.useMemo(
    () => props.reviewers ?? projectReviewRoundReviewers(props.round, props.reads, props.roster),
    [props.reads, props.reviewers, props.roster, props.round],
  );
  const unfinished = React.useMemo(
    () => new Set((props.unfinishedReviewers ?? reviewRoundUnfinishedReviewers(props.round, reviewers)).map(reviewer => reviewer.reviewerId)),
    [props.round, props.unfinishedReviewers, reviewers],
  );
  const runsById = new Map(props.round.runs.map(run => [run.runId, run]));
  const workflowRunId = reviewRoundWorkflowRunId(props.round, props.workflowRunId);
  const workflowHref = scope && workflowRunId ? createWorkflowRunRoute(workflowRunId, scope.serverId) : null;
  const rowCount = reviewRoundReviewerRowCount(props.round);
  const crew = reviewRoundCrew(props.round);
  if (rowCount === 0) {
    return (
      <SurfaceStateCard
        testID="review-detail:runs:empty"
        kind="empty"
        size="line"
        title={
          props.round.state === 'running'
            ? t('reviewWalkthrough.detail.glanceRunning')
            : reviewStateLabel(props.round.state)
        }
        {...(workflowHref ? { action: { label: t('reviewWalkthrough.detail.workflowRun'), testID: 'review-detail:runs:workflow',
          onPress: () => router.push(workflowHref as never) } } : {})}
      />
    );
  }
  // A reviewer's own Run opens its details through the Runs owner: its Session's Run page, else the Run on its Machine
  // (a detached reviewer has no Session), from the exact Home, Machine and Run the round recorded.
  const openRun = (reference: ReviewRecordRound['runs'][number] | undefined) => scope && reference?.kind === 'execution'
    ? () => { void openRunDetails({ sessionId: reference.sessionId ?? null, serverId: scope.serverId,
      machineId: reference.machineId, runId: reference.runId }); } : null;
  return (
    // The short link stays on the title row on phones too (section-header action anatomy, U8 R5 P9).
    <ItemGroup testID="review-detail:runs" title={t(REVIEW_CREW_WORDS.title[crew])} actionLayout="trailing"
      description={reviewCrewWorkLabel(crew, props.subjectKind)}
      // The Workflow run they ran in, as a verb so it reads as a way there wherever the header places it.
      action={workflowHref ? <TextLinkButton testID="review-detail:runs:workflow" label={t('runs.openRun')}
        onPress={() => router.push(workflowHref as never)} /> : undefined}>
      {settled ? reviewers.map(reviewer => {
        const open = openRun(reviewer.runId ? runsById.get(reviewer.runId) : undefined);
        const duration = reviewer.startedAt !== undefined && reviewer.finishedAt !== undefined
          ? formatElapsedDuration(reviewer.finishedAt - reviewer.startedAt) : null;
        const model = reviewer.run ? resolveExecutionRunSelectionLabel(reviewer.run.resolvedSelection, () => null, null,
          resolveRunNativeModelLabel(reviewer.run.backendTarget, undefined, reviewer.run.resolvedSelection),
          reviewer.run.requestedConfiguration?.reasoningEffort) : null;
        const didntFinish = unfinished.has(reviewer.reviewerId);
        // The same Agent and model would stop again on its limit or sign-in, so that row offers another one instead.
        const changesEngine = reviewer.engineStopped === true && Boolean(props.onChangeEngine);
        const runAgain = !didntFinish ? null : changesEngine ? props.onChangeEngine : props.onRetry;
        const failure = reviewer.failure ? presentActionExecutionFailure(reviewer.failure) : null;
        const signInRoute = props.signInRoutes ? props.signInRoutes.get(reviewer.reviewerId)
          : reviewerSignInRoute(reviewer, props.round.runs, scope?.serverId);
        return <Item key={reviewer.reviewerId} testID={`review-detail:run:${reviewer.runId ?? reviewer.reviewerId}`}
          // The mark is the reviewer's, so it stands level with the name also when a reason runs over several lines.
          title={joinHappierFacts(reviewer.name, model)} icon={<ReviewerMark reviewer={reviewer} size={20} />} contentAlign="start"
          // How it ended and, when it didn't finish, why ("Didn't finish · Usage limit reached"), from the outcome owner.
          subtitle={failure ? reviewer.reason ?? failure.reason : joinHappierFacts(reviewer.outcome === null ? unfinished.has(reviewer.reviewerId)
            ? reviewRoundReviewerOutcomeLabel('partial') : null : reviewRoundReviewerStateLabel(reviewer), reviewer.outcome === 'failed' ? null : reviewer.reason) || undefined}
          // The details are a control of their own, so they stand under the row's press, inside its card.
          {...(failure || signInRoute ? { bottomElement: <ItemGroupRowPositionBoundary><View style={styles.runActions}>
            {signInRoute ? <ReviewerSignInLink testID={`review-detail:run-sign-in:${reviewer.reviewerId}`} route={signInRoute} /> : null}
            {failure ? <TechnicalDetailsDisclosure title={t('approvals.technicalDetails')}
              testID={`review-detail:run-details:${reviewer.reviewerId}`} lines={reviewer.failure!.error === reviewer.failure!.errorCode
                || reviewer.failure!.error === reviewer.reason ? failure.technicalDetails
                : [{ key: 'message', label: t('approvals.failureTechnicalLabels.reason'), value: reviewer.failure!.error }, ...failure.technicalDetails]} /> : null}</View></ItemGroupRowPositionBoundary>,
            bottomElementInset: 'text' as const, bottomElementOutsidePressable: true } : {})}
          // Its findings and how long it took sit in the row's right-aligned meta column (lab `detail-runs`).
          detail={joinHappierFacts(reviewer.findingsCount === null ? null
            : t('reviewWalkthrough.detail.findingsCount', { count: reviewer.findingsCount }), duration) || undefined}
          // The round's row and this one say the same thing in the same tone: failed or only in part.
          {...(didntFinish ? { subtitleStyle: { color: reviewer.outcome === 'failed'
            ? theme.colors.state.danger.textForeground : theme.colors.state.warning.textForeground } } : {})}
          // Lab `detail-runs`: a reviewer that didn't finish offers Retry at its row's end.
          {...(runAgain ? { rightElementOutsidePressable: true, rightElement: <RoundButton size="small" display="secondary"
            testID={`review-detail:run-${changesEngine ? 'change-model' : 'retry'}:${reviewer.reviewerId}`}
            title={t(changesEngine ? 'reviewWalkthrough.detail.chooseAnotherModel' : 'common.retry')}
            accessibilityLabel={changesEngine ? joinHappierFacts(reviewer.name, t('reviewWalkthrough.detail.chooseAnotherModel'))
              : t('reviewWalkthrough.detail.retryReviewer', { name: reviewer.name })}
            onPress={() => runAgain([reviewer])} /> } : {})}
          {...(open ? { onPress: open } : {})} />;
      }) : reviewers.map(reviewer => {
        // A running reviewer: its read run as the shared Run row, else its name, how long it has run, and the way to
        // its run (its own when referenced, else the Workflow that runs it), lab `detail-running` (U8 R6 RN1).
        const reference = reviewer.runId ? runsById.get(reviewer.runId) : undefined;
        const onPress = openRun(reference) ?? (workflowHref ? () => router.push(workflowHref as never) : undefined);
        const testID = `review-detail:run:${reviewer.runId ?? reviewer.reviewerId}`;
        const { openRequest } = reviewer;
        if (reviewer.run && reference?.kind === 'execution') {
          const read = reviewer.run;
          const duration = read.finishedAtMs !== undefined ? formatElapsedDuration(read.finishedAtMs - read.startedAtMs) : null;
          return (
            <View key={reviewer.reviewerId} testID={testID}>
              <ExecutionRunRow run={read} serverId={scope?.serverId ?? null} machineId={reference.machineId} onPress={onPress}
                subtitle={joinHappierFacts(...reviewerProgressFacts([{ name: null, progress: reviewer.progress }]), reviewer.findingsCount === null ? null
                  : t('reviewWalkthrough.detail.findingsCount', { count: reviewer.findingsCount }), duration) || undefined} />
            </View>
          );
        }
        return (
          <Item
            key={reviewer.reviewerId}
            testID={testID}
            title={reviewer.name}
            icon={<ReviewerMark reviewer={reviewer} size={20} />}
            // One that already ended says how; Retry waits until the round settles.
            subtitle={reviewer.outcome !== 'running' || reviewer.waitsFor ? reviewRoundReviewerStateLabel(reviewer) ?? undefined
              : joinHappierFacts(t('reviewWalkthrough.detail.runningSince', {
                time: formatMoment(reviewer.startedAt ?? props.round.startedAt, Date.now()) }),
              ...reviewerProgressFacts([{ name: null, progress: reviewer.progress }]))}
            {...(unfinished.has(reviewer.reviewerId) ? { subtitleStyle: { color: theme.colors.state.danger.textForeground } }
              : openRequest ? { subtitleStyle: { color: theme.colors.state.warning.textForeground } } : {})}
            {...(openRequest ? { rightElementOutsidePressable: true, rightElement: <RoundButton size="small" display="secondary"
              testID={`review-detail:run-open-approval:${reviewer.reviewerId}`} title={reviewRoundReviewerAnswerLabel(reviewer)}
              accessibilityLabel={joinHappierFacts(reviewer.name, reviewRoundReviewerAnswerLabel(reviewer))}
              onPress={() => openSessionRequest(openRequest)} /> } : {})}
            {...(onPress ? { onPress } : {})}
          />
        );
      })}
    </ItemGroup>
  );
}

/** Stop for a round that runs, wherever it is shown: its Workflow run, or its one reader's own. Null in `onAction` while nothing can be stopped. */
export function ReviewRoundStop(props: Readonly<{ reviewId: string; round: ReviewRecordRound; workflowRunId: string | null | undefined; sourceServerId: string | undefined;
  sourceSessionId?: string | null; title: string; lifetime: ServerAccountScopeLifetime; onAction: (action: PageHeaderPrimaryAction | null) => void }>) {
  const { round, title, lifetime, onAction } = props;
  const runId = reviewRoundWorkflowRunId(round, props.workflowRunId);
  const linked = round.runs.find(item => item.kind === 'execution');
  const reads = useReviewQuestionRuns({ runs: round.runs, round, accountLifetime: lifetime,
    enabled: !runId && Boolean(linked) && round.state === 'running', includeStructured: false, canFollowUp: false });
  const unavailable = linked ? reads.runs.get(linked.runId)?.unavailableReason : null;
  const unlinked = useUnlinkedReviewRun({ lifetime, reviewId: props.reviewId, ordinal: round.ordinal,
    sessionId: !runId && (!linked || unavailable) && round.state === 'running' ? props.sourceSessionId ?? linked?.sessionId : undefined });
  const run = unlinked.kind === 'running' ? unlinked.run : unavailable ? undefined : linked;
  const canControl = useSessionRunControlAccess(run?.sessionId ?? null, props.sourceServerId);
  if (runId) return <ReviewRunStop key={runId} runId={runId} title={title} sourceServerId={props.sourceServerId} ownRun={false} onAction={onAction}
    round={{ reviewId: props.reviewId, roundOrdinal: round.ordinal, runs: round.runs }} />;
  return run && (run.sessionId == null || canControl)
    ? <ReviewExecutionRunStop key={run.runId} run={run} title={title} lifetime={lifetime} onAction={onAction} /> : null;
}

/**
 * A running Review's Stop: its Workflow run's own Stop through the inline run controls owner (as "Stop reviewing" on a
 * Session's run fold), lifted to the page as its primary. It reads the run once when the store doesn't hold it yet.
 */
function ReviewRunStop(props: Readonly<{ runId: string; title: string; sourceServerId: string | undefined; ownRun: boolean;
  round: ClosableReviewRound | null; onAction: (action: PageHeaderPrimaryAction | null) => void }>) {
  const { binding: lifetime } = useServerCredentialAccountScopeBinding(props.sourceServerId);
  const run = useWorkflowRun(props.runId, { scope: lifetime?.scope ?? null, enabled: Boolean(lifetime) })?.summary ?? null;
  const known = run !== null;
  const [answered, setAnswered] = React.useState(false);
  React.useEffect(() => {
    if (known || !lifetime) return;
    const controller = new AbortController();
    void refreshWorkflowRunsByIds([props.runId], { accountLifetime: lifetime, fence: lifetime, signal: controller.signal })
      .then(() => { if (!controller.signal.aborted) setAnswered(true); }, () => undefined);
    return () => controller.abort();
  }, [known, lifetime, props.runId]);
  React.useEffect(() => () => props.onAction(null), [props.onAction]);
  // An ended run whose computer still has to finish it is not over yet; a read without an answer says nothing.
  const over = run ? isTerminalAutomationRunStateV3(run.state) && run.workflowCustodyState !== 'pending' : answered && props.ownRun;
  if (over && lifetime && props.round) return <ReviewRoundClose title={props.title} round={props.round} scope={lifetime.scope} onAction={props.onAction} />;
  return run && lifetime ? <ReviewRunStopControl title={props.title} run={run} lifetime={lifetime} onAction={props.onAction} /> : null;
}

type ClosableReviewRound = Parameters<typeof closeReviewRound>[1];

/** Stop for a round nothing works on any more: there is no run to stop, so it ends the round itself. */
function ReviewRoundClose(props: Readonly<{ title: string; round: ClosableReviewRound; scope: ServerAccountScope;
  onAction: (action: PageHeaderPrimaryAction | null) => void }>) {
  const { onAction, scope, title } = props;
  const { reviewId, roundOrdinal, runs } = props.round;
  const [pending, setPending] = React.useState(false);
  const close = React.useCallback(async () => {
    setPending(true);
    try {
      presentActionExecutionResult(await closeReviewRound(scope, { reviewId, roundOrdinal, runs }));
    } finally {
      setPending(false);
    }
  }, [reviewId, roundOrdinal, runs, scope]);
  React.useEffect(() => {
    onAction({ title, icon: 'stop', presentation: 'secondary',
      testID: 'review-detail:stop', loading: pending, disabled: pending, onPress: () => { void close(); } });
  }, [close, onAction, pending, title]);
  React.useEffect(() => () => onAction(null), [onAction]);
  return null;
}

function ReviewRunStopControl(props: Readonly<{ title: string; run: WorkflowRunSummaryV1; lifetime: ServerAccountScopeLifetime;
  onAction: (action: PageHeaderPrimaryAction | null) => void }>) {
  const controls = useWorkflowInlineRunControls({ run: props.run, definition: null, acceptedContext: null,
    accountLifetime: props.lifetime, canEdit: true, onStarted: noStart });
  const { onAction, title } = props;
  const stopping = controls.pendingControl === 'cancel' || controls.cancelRequested;
  const stoppable = props.run.availability.cancel;
  const submit = controls.submitControl;
  React.useEffect(() => {
    onAction(stopping || stoppable ? { title: stopping ? t('workflows.run.stopping') : title, icon: 'stop', presentation: 'secondary',
      testID: 'review-detail:stop', disabled: stopping,
      onPress: () => { void submit('cancel'); } } : null);
  }, [onAction, stopping, stoppable, submit, title]);
  return controls.controlError ? <SurfaceStateCard
    testID="review-detail:stop-control-error" size="line" kind="error"
    accessibilitySemantics={controls.controlError.accessibilitySemantics}
    title={controls.controlError.title} reason={controls.controlError.message}
  /> : null;
}

function ReviewExecutionRunStop(props: Readonly<{
  title: string;
  run: ReviewQuestionRunReference;
  lifetime: ServerAccountScopeLifetime;
  onAction: (action: PageHeaderPrimaryAction | null) => void;
  onStopped?: () => void;
}>) {
  const { run, lifetime, onAction, onStopped, title } = props;
  const { executeForPresentation, ready } = useMountedActionExecution(lifetime.scope, { accountLifetime: lifetime });
  const [pending, setPending] = React.useState(false);
  const stop = React.useCallback(async () => {
    setPending(true);
    let stopped = false;
    try {
      const result = await executeForPresentation('execution.run.stop', { sessionId: run.sessionId ?? null, runId: run.runId },
        { executionRunTargetMachineId: run.machineId });
      if (result) presentActionExecutionResult(result);
      stopped = result?.ok === true;
      if (stopped) onStopped?.();
    } finally {
      // An accepted Stop is over when the page reads that its round ended, which takes this control away.
      if (!stopped) setPending(false);
    }
  }, [executeForPresentation, onStopped, run.machineId, run.runId, run.sessionId]);
  React.useEffect(() => {
    onAction(ready ? { title: pending ? t('workflows.run.stopping') : title, icon: 'stop', presentation: 'secondary',
      testID: 'review-detail:stop', disabled: pending,
      onPress: () => { void stop(); } } : null);
  }, [onAction, pending, ready, stop, title]);
  React.useEffect(() => () => onAction(null), [onAction]);
  return null;
}

function noStart(): void {}

type RunningReviewProjection = ReturnType<typeof projectRoundReviewerSteps>;
type ReviewerSteps = RunningReviewProjection['steps'] | undefined;
type WorkflowReviewerRuns = Readonly<{ runId: string; lifetime: ServerAccountScopeLifetime; runs: readonly RunningReviewerRun[];
  testers: readonly RunningTester[]; tryItOutcomes: readonly RunningReviewProjection['tryItOutcomes'][number][] }>;

/**
 * A running round's reviewers that ended or wait for approval, read from its Workflow run (pushed, never polled) and
 * lifted to the page. The page hears only when a reviewer ends, starts or stops waiting, or its own tool moves on, not
 * every step the run writes.
 */
function ReviewRunReviewerSteps(props: Readonly<{ runId: string; reviewId: string; round: ReviewRecordRound;
  lifetime: ServerAccountScopeLifetime; onSteps: React.Dispatch<React.SetStateAction<ReviewerSteps>>;
  onRuns: React.Dispatch<React.SetStateAction<WorkflowReviewerRuns | undefined>> }>) {
  const { lifetime, onRuns, onSteps, reviewId, round, runId } = props;
  const { byRunId } = useWorkflowInlineRunInvocations({ runIds: [runId], accountLifetime: props.lifetime, enabled: true });
  const invocations = byRunId.get(runId);
  const machineId = useWorkflowRun(runId, { scope: props.lifetime.scope })?.summary?.machineId;
  const reviewerRuns = React.useMemo(() => readRunningReviewerRuns(
    invocations?.map(({ index, progress }) => ({ lifecycle: index.lifecycle, progress })) ?? [], machineId), [invocations, machineId]);
  const projection = React.useMemo(() => invocations && projectRoundReviewerSteps(reviewId, round, invocations),
    [invocations, reviewId, round]);
  React.useEffect(() => {
    const steps = projection?.steps;
    const stands = (step: ReviewRoundReviewerStep | undefined) => typeof step === 'object' ? step.outcome : step;
    onSteps(previous => previous?.size === steps?.size && [...steps ?? []].every(([id, step]) =>
      stands(previous?.get(id)) === stands(step)) ? previous : steps);
  }, [onSteps, projection]);
  const runningTesters = React.useMemo(() => readRunningTesters(
    invocations?.map(({ index, progress }) => ({ lifecycle: index.lifecycle, progress })) ?? [], round.tryItReviewerIds), [invocations, round.tryItReviewerIds]);
  React.useEffect(() => {
    onRuns(previous => {
      const runs = retainKeyedRows(previous?.runs ?? [], reviewerRuns, ({ reviewerId }) => reviewerId);
      const testers = retainKeyedRows(previous?.testers ?? [], runningTesters, ({ sessionId }) => sessionId);
      const tryItOutcomes = retainKeyedRows(previous?.tryItOutcomes ?? [], projection?.tryItOutcomes ?? [], ({ reviewerId }) => reviewerId);
      return previous?.runId === runId && previous.lifetime === lifetime && previous.runs === runs && previous.testers === testers
        && previous.tryItOutcomes === tryItOutcomes ? previous : { runId, lifetime, runs, testers, tryItOutcomes };
    });
  }, [lifetime, onRuns, projection, reviewerRuns, runId, runningTesters]);
  React.useEffect(() => () => { onSteps(undefined); onRuns(undefined); }, [onRuns, onSteps]);
  return null;
}

const styles = StyleSheet.create((theme) => ({
  findingPage: { gap: theme.space.s16 },
  // Each control reaches a full press target past its own line, so two of them need this much room between.
  runActions: { gap: theme.space.s16 },
  failedActions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
  // One assumption per line on the section's text edge, at the body role.
  assumptions: { gap: theme.space.s4 },
  assumption: { color: theme.colors.text.secondary },
  questionNote: { paddingTop: theme.space.s8 },
  // The review body text the finding page and review comments set their prose in.
  prose: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
  },
}));
