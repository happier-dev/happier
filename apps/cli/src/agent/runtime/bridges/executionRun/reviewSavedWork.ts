import { readRetainedReviewFindings } from '@/agent/reviews/normalize/readRetainedReviewFindings';

import type { ExecutionRunState } from './executionRunTypes';

export function readRetryableSavedReviewWorkCwd(run: ExecutionRunState): string | undefined {
  if (!run.reviewWorkPreparedCwd || run.intent !== 'review' || run.runClass !== 'bounded'
    || run.retentionPolicy !== 'resumable' || run.status === 'running') return undefined;
  if (run.status === 'succeeded' && readRetainedReviewFindings(run)?.reviewOutcome !== 'partial') return undefined;
  return run.reviewWorkPreparedCwd;
}
