import * as React from 'react';

import { useWorkflowCheckoutProject } from '@/components/workflows/library/WorkflowCheckoutProject';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { TryItExpectation } from '../tryIt/tryItReport';
import { useReviewSavedTests, type OnReviewTestSaved, type SavedTestsByExpectation } from './useReviewSavedTests';

/** The round whose expectations may already be saved, and the checkout its tests go to. */
export type ReviewSavedTestsSource = Readonly<{
  reviewId: string;
  roundOrdinal: number;
  roundStartedAt: number;
  checkout: Readonly<{ machineId: string; directory: string }> | null;
}>;

/** Hold the reader with the open Review, including while its QA tab is away. */
export function useReviewSavedTestDelivery({ source, lifetime, isActive }: Readonly<{
  source: ReviewSavedTestsSource | undefined;
  lifetime: ServerAccountScopeLifetime | null;
  isActive: boolean;
}>) {
  const opening = React.useMemo(() => ({ source, lifetime }), [source, lifetime]);
  const [drawn, setDrawn] = React.useState<{ opening: typeof opening; expectations: readonly TryItExpectation[] }>();
  const onDrawn = React.useCallback((expectations: readonly TryItExpectation[]) => {
    setDrawn(previous => previous?.opening === opening && previous.expectations === expectations
      ? previous : { opening, expectations });
  }, [opening]);
  const [answer, setAnswer] = React.useState<{ opening: typeof opening; tests: SavedTestsByExpectation }>();
  const onChange = React.useCallback((tests: SavedTestsByExpectation) => setAnswer({ opening, tests }), [opening]);
  const [written, setWritten] = React.useState<typeof answer>();
  const onSaved = React.useCallback<OnReviewTestSaved>((key, test) => {
    if (!lifetime?.isCurrent()) return;
    setWritten(prior => ({ opening, tests: new Map(prior?.opening === opening ? prior.tests : []).set(key, test) }));
  }, [lifetime, opening]);
  return {
    reader: source && lifetime && drawn?.opening === opening ? <ReviewSavedTests source={source} lifetime={lifetime}
      expectations={drawn.expectations} isActive={isActive} onChange={onChange} written={written?.opening === opening ? written.tests : undefined} /> : null,
    tests: answer?.opening === opening && lifetime?.isCurrent() ? answer.tests : undefined,
    onDrawn,
    onSaved,
  };
}

const ReviewSavedTests = React.memo(function ReviewSavedTests({ source, lifetime, expectations, isActive, onChange, written }: Readonly<{
  source: ReviewSavedTestsSource;
  lifetime: ServerAccountScopeLifetime;
  expectations: readonly TryItExpectation[];
  isActive: boolean;
  onChange: (saved: SavedTestsByExpectation) => void;
  written?: SavedTestsByExpectation;
}>) {
  const { checkout, ...round } = source;
  const { project } = useWorkflowCheckoutProject(checkout, lifetime.scope);
  const tests = useReviewSavedTests({ ...round, project, accountLifetime: lifetime, expectations, written, enabled: isActive });
  React.useEffect(() => {
    if (isActive) onChange(tests);
  }, [isActive, onChange, tests]);
  return null;
});
