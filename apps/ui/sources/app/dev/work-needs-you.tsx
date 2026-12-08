import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const WorkNeedsYouSpecimen = retryableLazy(
  () => import('@/components/dev/workNeedsYou/WorkNeedsYouSpecimen'),
);

/**
 * Static dev-only QA entry for Work › Needs you and its one Send (lab session-orchestration-1126 `work-W1`/`W3`),
 * outside authenticated mounts. `?scene=group|results`, `?phone=1`.
 */
export default function WorkNeedsYouDevScreen() {
  if (!isDevRouteEnabled()) return null;
  return (
    <React.Suspense fallback={null}>
      <WorkNeedsYouSpecimen />
    </React.Suspense>
  );
}
