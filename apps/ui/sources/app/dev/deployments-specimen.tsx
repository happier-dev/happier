import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const DeploymentsSpecimen = retryableLazy(async () => ({
  default: (await import('@/components/dev/deployments/DeploymentsSpecimen')).DeploymentsSpecimen,
}));

/**
 * Static dev-only QA entry for Project → Deployments over fixture data, outside authenticated mounts: the same
 * specimen as `/dev/deployments`, with its `?tabs=` and `?state=` scenes (`?tabs=dns-mismatch&deploymentTab=domains`).
 */
export default function DeploymentsSpecimenDevScreen() {
  const params = useLocalSearchParams<{ state?: string; receipt?: string; tabs?: string }>();
  if (!isDevRouteEnabled()) return null;
  return (
    <React.Suspense fallback={null}>
      <DeploymentsSpecimen state={params.state ?? 'populated'} receipt={params.receipt ?? 'succeeded'} tabs={params.tabs} />
    </React.Suspense>
  );
}
