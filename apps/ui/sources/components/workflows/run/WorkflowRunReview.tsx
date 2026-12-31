import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { View } from 'react-native';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { countOpenReviewFindings, projectReviewFindingRoots, readReviewFindingStanding } from '@/components/reviews/finding/reviewFindingRoots';
import type { ReviewDetailGlance } from '@/components/reviews/detail/ReviewDetailView';
import { projectReviewImproveGlance, projectReviewImproveState, reviewImproveLeftWork } from '@/components/reviews/detail/reviewImprove';
import { ReviewEarlierOpenFindings } from '@/components/reviews/detail/ReviewEarlierOpenFindings';
import { reviewHistoryFacts } from '@/components/reviews/detail/reviewFindingFacts';
import { ReviewSummaryHost } from '@/components/reviews/summary/ReviewSummaryHost';
import type { ReviewSummaryRow } from '@/components/reviews/summary/ReviewSummary';
import { useReviewHistory } from '@/components/reviews/useReviewHistory';
import { useReviewList } from '@/components/reviews/useReviewList';
import { useReviewDetail } from '@/components/reviews/useReviewDetail';
import { useRunningReviewerRuns, type RunningReviewerRun } from '@/components/reviews/runningReviewerProgress';
import { projectReviewRoundReviewers, reviewerProgressFacts, reviewRoundUnfinishedReviewers, type ReviewRoundReviewer } from '@/components/reviews/reviewRoundReviewers';
import { readReviewFindingDecision } from '@/components/sessions/reviews/findings/reviewFindingComment';
import { formatReviewFindingLocation } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import { useReviewComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { REVIEW_CARD_VISIBLE_FINDINGS } from '@/components/sessions/reviews/messages/reviewFindingsMessageDisplay';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { resolveReviewEngineTarget } from '@/sync/domains/reviews/reviewEngineCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { artifactResourceRoute } from '@/utils/url/resourceRoute';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { workflowRunReviewIsResult } from './workflowRunReviewResult';

/** A finding's engine by name: the Review engine option's target through the backend label owner. */
function reviewEngineLabel(engineId: string): string {
  return resolveExecutionRunBackendLabel(resolveReviewEngineTarget(engineId)) ?? engineId;
}

/**
 * The Review whose round belongs to this Workflow Run. The Run page and its embedded summary use the same authorized list key.
 */
function readProducedReview(list: ReturnType<typeof useReviewList>, omitEmptyFailure: boolean) {
  const review = list.items?.[0] ?? null;
  return omitEmptyFailure && review?.state === 'failed' && review.counts.total === 0 ? null : review;
}

export function useWorkflowRunProducedReview(runId: string, scope: ServerAccountScope | null, enabled: boolean,
  omitEmptyFailure = false) {
  return readProducedReview(useReviewList({ workflowRunId: runId, limit: 1 }, { scope, enabled }), omitEmptyFailure);
}

/** The Review linked to the Run, and whether its final output is that Review. */
export type WorkflowRunResultReview = Readonly<{
    reviewId: string;
    workflowId?: string | null;
    isResult: boolean;
    /** Settled outcomes for this Run's own round, even after another Run retries the Review. */
    reviewers?: readonly ReviewRoundReviewer[];
    /** How a Run that fixed and reviewed again ended, in the Review page's own words and from the same findings. */
    glance?: ReviewDetailGlance;
    /** Its last round found again what had been marked fixed, so the Run's own "nothing left" isn't true. */
    foundAgain?: true;
}>;

/**
 * The Run page uses the Review's Workflow Run association and reads the matching round's receipts from the sealed record.
 */
export function useWorkflowRunResultReview(params: Readonly<{
    runId: string | null;
    scope: ServerAccountScope | null;
    result: JsonValue | undefined;
    detail?: Pick<WorkflowRunGetResultV1, 'acceptedContext' | 'result' | 'run'>;
    summary?: Pick<WorkflowRunSummaryV1, 'state'> | null;
    enabled: boolean;
}>): WorkflowRunResultReview | null {
    const review = useWorkflowRunProducedReview(params.runId ?? '', params.scope,
        params.enabled && params.runId !== null);
    const reviewId = params.runId !== null ? review?.reviewId ?? null : null;
    const workflowId = review?.workflowId ?? null;
    const detail = useReviewDetail(reviewId ?? '', { scope: params.scope,
        enabled: params.enabled && reviewId !== null, includeRecord: true });
    const record = detail.data?.record;
    const round = React.useMemo(() => record?.rounds.filter(round => round.runs.some(run => run.kind === 'workflow' && run.runId === params.runId)).at(-1),
        [record, params.runId]);
    const improve = React.useMemo(() => {
        const state = projectReviewImproveState({ detail: params.detail, summary: params.summary, round, hasFindings: true });
        return state === 'working' ? null : state;
    }, [params.detail, params.summary, round]);
    const comments = useReviewComments({ scope: params.scope, reviewId, enabled: params.enabled && improve !== null });
    const openCounts = React.useMemo(() => {
        if (!improve || !record || !round || reviewId === null || comments.status !== 'loaded' || comments.cursor) return null;
        const context = { ...round, reviewId, roundOrdinal: round.ordinal };
        return countOpenReviewFindings(projectReviewFindingRoots(reviewId, comments.comments, round.ordinal).rows
            .map(({ comment }) => readReviewFindingStanding(comment, context, record.rounds)));
    }, [improve, record, round, reviewId, comments.status, comments.cursor, comments.comments]);
    return React.useMemo(() => {
        if (reviewId === null) return null;
        const reviewers = round && round.state !== 'running' ? projectReviewRoundReviewers(round, undefined) : undefined;
        return { reviewId, workflowId, reviewers,
            ...(improve && round && reviewers ? { glance: projectReviewImproveGlance(improve, { worker: '', roundOrdinal: round.ordinal, openCounts,
                unfinishedNames: reviewRoundUnfinishedReviewers(round, reviewers).map(reviewer => reviewer.name) }) } : {}),
            ...(improve && !reviewImproveLeftWork(improve) && openCounts?.foundAgain ? { foundAgain: true as const } : {}),
            isResult: workflowRunReviewIsResult({ reviewId, result: params.result }) };
    }, [reviewId, workflowId, round, improve, openCounts, params.result]);
}

const NO_RUNNING_REVIEWERS: readonly RunningReviewerRun[] = [];

/**
 * The linked Review's findings so far (lab `hunts-running`), drawn with the shared Review summary.
 * Runs without an admitted round association have no summary.
 */
export function WorkflowRunReview(
  props: Readonly<{
    runId: string;
    scope: ServerAccountScope | null;
    enabled: boolean;
    /** Resolved Review identity from the parent Run reader so the embedded summary skips a second list query. */
    reviewId?: string | null;
    workflowId?: string | null;
    /** What the Run page knows of how its fixes and rounds ended; without it the Review's own counts speak. */
    glance?: ReviewDetailGlance;
    /** The run page's own header opens this Review (its result), so the summary offers no second way in. */
    openedFromHeader?: boolean;
    /** The Run settled on its own page: what earlier runs left open and this one didn't report stands under its findings. */
    showEarlierOpen?: boolean;
    /** The reviewers this Run still waits for (`readRunningReviewerRuns`): the verdict says how far their own tools are. */
    runningReviewers?: readonly RunningReviewerRun[];
    style?: StyleProp<ViewStyle>;
    testID?: string;
    /** A transcript fold retains its ordinary Run entry when this Run produced no Review. */
    fallback?: React.ReactNode;
    /** The Run states the failure. Its transcript Review contributes findings and holds the slot while the link loads. */
    transcriptPlaceholder?: React.ReactElement;
    workflowTranscript?: boolean;
    footerAction?: React.ReactNode;
    /** The producing Run's retained cause, used only if the linked Review failed. */
    workflowFailureCode?: string | null;
  }>,
): React.ReactElement | null {
  const router = useRouter();
  const { binding } = useServerCredentialAccountScopeBinding(props.scope?.serverId);
  const reviewerRuns = useRunningReviewerRuns(binding, props.enabled && props.runningReviewers || NO_RUNNING_REVIEWERS);
  const progress = React.useMemo(() => reviewerProgressFacts([...reviewerRuns.values()].map(run => ({
    name: resolveExecutionRunBackendLabel(run.backendTarget), progress: run.reviewProgress }))), [reviewerRuns]);
  const hasProvidedReviewId = props.reviewId !== undefined;
  const list = useReviewList(
    { workflowRunId: props.runId, limit: 1 },
    { scope: props.scope, enabled: props.enabled && !hasProvidedReviewId },
  );
  const review = hasProvidedReviewId
    ? null
    : readProducedReview(list, props.workflowTranscript === true);
  const reviewId = hasProvidedReviewId ? props.reviewId : review?.reviewId ?? null;
  const workflowId = props.workflowId !== undefined ? props.workflowId : review?.workflowId ?? null;
  const comments = useReviewComments({
    scope: props.scope,
    reviewId,
    enabled: props.enabled && reviewId !== null,
  });
  const history = useReviewHistory(
    { reviewId: reviewId ?? '', workflowId: workflowId ?? undefined },
    {
      scope: props.scope,
      enabled: props.enabled && reviewId !== null && Boolean(workflowId),
    },
  );
  const roots = React.useMemo(
    () => projectReviewFindingRoots(reviewId ?? '', comments.comments).rows,
    [comments.comments, reviewId],
  );
  const historyByIdentity = React.useMemo(
    () =>
      new Map(
        history.data?.items.map(
          (item) => [item.findingIdentity, reviewHistoryFacts(item)] as const,
        ) ?? [],
      ),
    [history.data],
  );
  const rows = React.useMemo(
    (): readonly ReviewSummaryRow[] =>
      roots.slice(0, REVIEW_CARD_VISIBLE_FINDINGS).map((row) => {
        const facts = row.comment.findingIdentity
          ? (historyByIdentity.get(row.comment.findingIdentity) ?? [])
          : [];
        return {
          rowId: row.rowId,
          severity: row.finding.severity,
          title: row.finding.title,
          location: formatReviewFindingLocation(row.finding),
          reviewer:
            (row.comment.engineId
              ? reviewEngineLabel(row.comment.engineId)
              : null) ?? '',
          decision: readReviewFindingDecision(
            row.comment.reviewTriageStatus,
            row.comment.state,
            comments.pending[row.rowId],
          ),
          // One standing per row, in the history owner's order (lab `hunts-running`); the rest is on the Review page.
          meta: facts[0] ?? null,
        };
      }),
    [comments.pending, historyByIdentity, roots],
  );
  const reviewers = React.useMemo(
    () =>
      [
        ...new Set(
          roots.flatMap((row) =>
            row.comment.engineId ? [row.comment.engineId] : [],
          ),
        ),
      ].map((backendId) => ({
        backendId,
        label: reviewEngineLabel(backendId),
      })),
    [roots],
  );
  if (!reviewId) {
    if (!hasProvidedReviewId && props.enabled && list.items === null && list.error === null && props.transcriptPlaceholder) {
      return props.transcriptPlaceholder;
    }
    return <>{props.fallback}</>;
  }
  const open = () =>
    router.push(
      artifactResourceRoute(
        { kind: 'artifact', artifactId: reviewId },
        props.scope?.serverId,
      ) as never,
    );
  const hidden = roots.length - rows.length;
  return (
    <View testID={props.testID} style={props.style}>
      <ReviewSummaryHost
        reviewId={reviewId}
        scope={props.scope}
        workflowFailureCode={props.workflowFailureCode}
        workflowTranscript={props.workflowTranscript}
        progress={progress}
        settledGlance={props.glance}
        subject={null}
        rows={rows}
        reviewers={reviewers}
        more={
          hidden > 0
            ? {
                label: t('reviewWalkthrough.finished.andMore', {
                  count: hidden,
                }),
                onPress: open,
              }
            : null
        }
        {...(props.openedFromHeader ? {} : { onOpenReview: open })}
        footerAction={props.footerAction}
      />
      {props.showEarlierOpen ? <ReviewEarlierOpenFindings items={history.data?.items} scope={props.scope} /> : null}
    </View>
  );
}
