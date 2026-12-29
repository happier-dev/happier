import * as React from 'react';
import type { ReviewRoundReviewerOutcomeV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewTryItStepRefV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';

import type { ReviewRoundReviewer } from '../reviewRoundReviewers';
import type { TryItFinding, TryItTester } from './reviewTryItReport';
import { countTryIt, projectTryItExpectations } from './reviewTryItReport';

/** The tried steps a finding is proven by. */
export function readFindingTryItSteps(comment: Pick<ReviewCommentV1, 'evidence'> | undefined): readonly ReviewTryItStepRefV1[] {
  return comment?.evidence?.flatMap(({ kind, ...step }) => kind === 'tryIt' ? [step as ReviewTryItStepRefV1] : []) ?? [];
}

type FindingRow = Readonly<{ rowId: string; finding: Readonly<{ title: string }>; decision: TryItFinding['decision']; decisionEditable?: boolean; decidable: boolean }>;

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
      return outcome.tryIt && outcome.tryIt.steps.length > 0 ? [{ rowId: outcome.reviewerId, name: reviewer?.name ?? outcome.reviewerId, agentId: reviewer?.agentId ?? null,
        finishedAt: reviewer?.finishedAt ?? null, report: outcome.tryIt }] : [];
    }) ?? [], tester => tester.rowId);
  }, [outcomes, reviewers]);
  const previousFindings = React.useRef<readonly TryItFinding[]>([]);
  const findings = React.useMemo(() => previousFindings.current = retainKeyedRows(previousFindings.current, testers.length === 0 ? [] : rows.flatMap((row): TryItFinding[] => {
    const steps = readFindingTryItSteps(commentById.get(row.rowId));
    return steps.length === 0 ? [] : [{ rowId: row.rowId, title: row.finding.title, decision: row.decisionEditable === false ? null : row.decision,
      decidable: row.decidable, steps }];
  }), finding => finding.rowId), [commentById, rows, testers]);
  const needsPerson = React.useMemo(() => {
    const counts = countTryIt(projectTryItExpectations(testers));
    return counts.failed + counts.could_not_do;
  }, [testers]);
  return { testers, findings, needsPerson };
}
