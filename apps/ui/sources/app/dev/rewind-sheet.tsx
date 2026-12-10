import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';

const RewindSheetSpecimen = retryableLazy(() => import('@/components/dev/rewindSheet/RewindSheetSpecimen'));

/** Dev-only specimen of the transcript rewind sheet in states a fixture Session cannot reach without a vendor turn. */
export default function RewindSheetDevScreen() {
    if (!isDevRouteEnabled()) return null;
    return <React.Suspense fallback={null}><RewindSheetSpecimen /></React.Suspense>;
}
