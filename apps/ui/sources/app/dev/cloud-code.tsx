import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const CloudCodeSpecimen = retryableLazy(() => import('@/components/sessions/new/components/CloudCodeSpecimen')
    .then(module => ({ default: module.CloudCodeSpecimen })));

export default function CloudCodeDevScreen() {
    if (!isDevRouteEnabled()) return null;
    return <React.Suspense fallback={null}><CloudCodeSpecimen /></React.Suspense>;
}
