import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const AddHomeSheetSpecimen = retryableLazy(() => import('@/components/dev/addHomeSheet/AddHomeSheetSpecimen'));

/** Dev-only specimen of the Add a Home flow sheet's result and desktop-only rows. */
export default function AddHomeSheetDevScreen() {
    if (!isDevRouteEnabled()) return null;
    return <React.Suspense fallback={null}><AddHomeSheetSpecimen /></React.Suspense>;
}
