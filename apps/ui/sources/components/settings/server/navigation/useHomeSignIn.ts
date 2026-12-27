import * as React from 'react';

import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { buildHomeRecoveryHref } from './serverSettingsRouteParams';

/** Signing back in to one saved Home from a mounted screen: its recovery page, then back to where the person was. */
export function useHomeSignIn(): (profileRef: string) => void {
    const router = useRouter();
    const returnTo = usePathname();
    return React.useCallback((profileRef: string) => {
        router.push(buildHomeRecoveryHref({ profileRef, returnTo }));
    }, [returnTo, router]);
}
