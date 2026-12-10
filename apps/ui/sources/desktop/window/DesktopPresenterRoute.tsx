import type { ReactNode } from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import { t } from '@/text';
import { getDesktopHostAvailabilitySnapshot } from '@/utils/platform/desktopHost';

/** These presenter windows require the native host, which the web Demo does not install. */
export function DesktopPresenterRoute({ children }: Readonly<{ children: ReactNode }>) {
    const windows = getDesktopHostAvailabilitySnapshot()?.windows;
    if (windows?.kind === 'unavailable' && windows.reason === DEMO_UNAVAILABLE) {
        return <SurfaceStateCard kind="unavailable" title={t('common.demo.notInDemo')} diagnosticCode={windows.reason} />;
    }
    return children;
}
