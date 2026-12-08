import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const BotsSurfacesSpecimen = retryableLazy(
  () => import('@/components/dev/botsSurfaces/BotsSurfacesSpecimen'),
);

/** Static dev-only QA entry for the Bot surfaces (lab session-orchestration-1126), outside authenticated runtime mounts. */
export default function BotsSurfacesDevScreen() {
  const params = useLocalSearchParams<{ scene?: string }>();
  if (!isDevRouteEnabled()) return null;
  return (
    <React.Suspense fallback={null}>
      <BotsSurfacesSpecimen
        scene={typeof params.scene === 'string' ? params.scene : 'store'}
      />
    </React.Suspense>
  );
}
