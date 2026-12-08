import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const BotsShellSpecimen = retryableLazy(
  () => import('@/components/dev/botsShell/BotsShellSpecimen'),
);

/** Static dev-only QA entry for the Bots shell surfaces (lab session-orchestration-1126), outside authenticated mounts. */
export default function BotsShellDevScreen() {
  if (!isDevRouteEnabled()) return null;
  return (
    <React.Suspense fallback={null}>
      <BotsShellSpecimen />
    </React.Suspense>
  );
}
