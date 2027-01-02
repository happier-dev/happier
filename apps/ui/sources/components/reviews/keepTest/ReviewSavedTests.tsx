import * as React from 'react';

import { useWorkflowCheckoutProject } from '@/components/workflows/library/WorkflowCheckoutProject';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { TryItExpectation } from '../tryIt/tryItReport';
import { useReviewSavedTests, type SavedReviewTest } from './useReviewSavedTests';

/** The round whose expectations may already be saved, and the checkout its tests go to. */
export type ReviewSavedTestsSource = Readonly<{
  reviewId: string;
  roundOrdinal: number;
  roundStartedAt: number;
  checkout: Readonly<{ machineId: string; directory: string }> | null;
  useTests?: typeof useReviewSavedTests;
}>;

/** The saved test of each expectation that has one, by the expectation's key. */
export type SavedTestsByExpectation = ReadonlyMap<string, SavedReviewTest>;

/**
 * Reads which of a report's expectations are already saved as tests, once for the whole report and only after it is
 * drawn. It draws nothing: the report hears about it only when there is one, or when one is gone. Behind another page
 * the last answer stays, and coming back reads it again.
 */
export const ReviewSavedTests = React.memo(function ReviewSavedTests(props: Readonly<{
  source: ReviewSavedTestsSource;
  lifetime: ServerAccountScopeLifetime;
  expectations: readonly TryItExpectation[];
  isActive: boolean;
  onChange: (saved: SavedTestsByExpectation | null) => void;
}>) {
  const { expectations, isActive, lifetime, onChange } = props;
  const { checkout, useTests = useReviewSavedTests, ...round } = props.source;
  const [drawn, setDrawn] = React.useState(false);
  React.useEffect(() => setDrawn(true), []);
  const { project } = useWorkflowCheckoutProject(checkout, lifetime.scope);
  const enabled = drawn && isActive;
  const savedTestOf = useTests({ ...round, project, accountLifetime: lifetime, enabled });
  React.useEffect(() => {
    if (!enabled) return;
    const saved = new Map<string, SavedReviewTest>();
    for (const expectation of expectations) {
      const test = savedTestOf(expectation);
      if (test) saved.set(expectation.key, test);
    }
    onChange(saved.size > 0 ? saved : null);
  }, [enabled, expectations, onChange, savedTestOf]);
  return null;
});
