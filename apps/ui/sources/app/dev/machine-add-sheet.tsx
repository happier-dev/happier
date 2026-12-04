import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const MachineAddSheetSpecimen = retryableLazy(() => import('@/components/dev/machineAddSheet/MachineAddSheetSpecimen'));

/** Dev-only specimen of the Connect a machine flow sheet's arrival, a state a browser stack cannot produce on demand. */
export default function MachineAddSheetDevScreen() {
    if (!isDevRouteEnabled()) return null;
    return <React.Suspense fallback={null}><MachineAddSheetSpecimen /></React.Suspense>;
}
