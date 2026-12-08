import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

const NotchPanelSpecimen = retryableLazy(async () => ({
    default: (await import('@/components/dev/notch/NotchPanelSpecimen')).NotchPanelSpecimen,
}));

/**
 * Static dev-only QA entry for the desktop notch's open panel on its plane, outside authenticated mounts, so a
 * headless browser can render every state without a signed-in Account. `?only=list|items|ask|bot|idle|...`.
 */
export default function NotchPanelDevScreen() {
    const params = useLocalSearchParams<{ only?: string }>();
    if (!isDevRouteEnabled()) return null;
    return (
        <React.Suspense fallback={null}>
            <NotchPanelSpecimen only={typeof params.only === 'string' ? params.only : null} />
        </React.Suspense>
    );
}
