import * as React from 'react';
import type { ReviewRoundReviewerOutcomeV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewTryItReportV1, ReviewTryItStepRefV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { resolveExecutionRunSelectionLabel, resolveRunNativeModelLabel } from '@/components/sessions/runs/resolveExecutionRunSelectionLabel';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';

import type { ReviewRoundReviewer } from '../reviewRoundReviewers';
import type { TryItFinding, TryItTester } from './tryItReport';
import { countTryIt, projectTryItExpectations } from './tryItReport';
import { tryItFact } from './tryItWords';

/** A tester that carried out no step still says what it couldn't cover. */
export function saysWhatWasTried(report: ReviewTryItReportV1 | undefined): report is ReviewTryItReportV1 {
  return report !== undefined && (report.steps.length > 0 || report.notCovered.length > 0);
}

/** The tried steps a finding is proven by. */
export function readFindingTryItSteps(comment: Pick<ReviewCommentV1, 'evidence'> | undefined): readonly ReviewTryItStepRefV1[] {
  return comment?.evidence?.flatMap(({ kind, ...step }) => kind === 'tryIt' ? [step as ReviewTryItStepRefV1] : []) ?? [];
}

type FindingRow = Readonly<{ rowId: string; finding: Readonly<{ title: string }>; decision: TryItFinding['decision']; decisionEditable?: boolean; decidable: boolean }>;

function readReviewerModel(reviewer: ReviewRoundReviewer | undefined): string | null {
  return reviewer?.run ? resolveExecutionRunSelectionLabel(reviewer.run.resolvedSelection, () => null, null,
    resolveRunNativeModelLabel(reviewer.run.backendTarget, undefined, reviewer.run.resolvedSelection)) : null;
}

/** The round's testers and the findings their steps prove; a page render that changes neither keeps both as they were. */
export function useReviewTryIt(input: Readonly<{
  outcomes: readonly ReviewRoundReviewerOutcomeV1[] | undefined;
  reviewers: readonly ReviewRoundReviewer[] | undefined;
  rows: readonly FindingRow[];
  commentById: ReadonlyMap<string, ReviewCommentV1>;
}>) {
  const { commentById, outcomes, reviewers, rows } = input;
  const previousTesters = React.useRef<readonly TryItTester[]>([]);
  const testers = React.useMemo(() => {
    const byId = new Map(reviewers?.map(reviewer => [reviewer.reviewerId, reviewer]));
    return previousTesters.current = retainKeyedRows(previousTesters.current, outcomes?.flatMap((outcome): TryItTester[] => {
      const reviewer = byId.get(outcome.reviewerId);
      return saysWhatWasTried(outcome.tryIt) ? [{ rowId: outcome.reviewerId, name: reviewer?.name ?? outcome.reviewerId, agentId: reviewer?.agentId ?? null, model: readReviewerModel(reviewer),
        finishedAt: reviewer?.finishedAt ?? null, report: outcome.tryIt }] : [];
    }) ?? [], tester => tester.rowId);
  }, [outcomes, reviewers]);
  const previousFindings = React.useRef<readonly TryItFinding[]>([]);
  const findings = React.useMemo(() => previousFindings.current = retainKeyedRows(previousFindings.current, testers.length === 0 ? [] : rows.flatMap((row): TryItFinding[] => {
    const steps = readFindingTryItSteps(commentById.get(row.rowId));
    return steps.length === 0 ? [] : [{ rowId: row.rowId, title: row.finding.title, decision: row.decisionEditable === false ? null : row.decision,
      decidable: row.decidable, steps }];
  }), finding => finding.rowId), [commentById, rows, testers]);
  const { fact, needsPerson } = React.useMemo(() => {
    const expectations = projectTryItExpectations(testers);
    const counts = countTryIt(expectations);
    return { fact: tryItFact(expectations), needsPerson: counts.failed + counts.could_not_do };
  }, [testers]);
  return { testers, findings, fact, needsPerson };
}
