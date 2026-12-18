import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const ConnectFamilySpecimen = retryableLazy(() => import('@/components/dev/connectFamily/ConnectFamilySpecimen'));

/** Dev-only specimen of the connect family's picture and the terminal connect surface's states. */
export default function ConnectFamilyDevScreen() {
    if (!isDevRouteEnabled()) return null;
    return <React.Suspense fallback={null}><ConnectFamilySpecimen /></React.Suspense>;
}
