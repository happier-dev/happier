import * as React from 'react';

import { CheckoutUnreachableState } from '@/components/workspaces/reachability/checkoutReachability';
import type { CheckoutReachability } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** The file stays on the page while its computer is off and says what still works. */
export function OfficeComputerAwayLine(props: Readonly<{ computer: string }>) {
    const what = t('files.pane.page.computerOff', { machine: props.computer });
    return (
        <SurfaceFreshnessLine
            testID="office-computer-off"
            glyph="cloud-slash"
            emphasis={what}
            reason={`${what} ${t('files.pane.page.computerOffRead')}`}
        />
    );
}

/** A folder's file that wasn't open here yet: its bytes are on the computer that is off, so the page says so and waits for it. */
export function OfficeComputerAwayState({ reachability }: Readonly<{ reachability: CheckoutReachability }>) {
    if (reachability.gone) return <CheckoutUnreachableState reachability={reachability} testID="office-computer-off-waits" />;
    return (
        <SurfaceStateCard
            testID="office-computer-off-waits"
            kind="unavailable"
            iconName="cloud-slash"
            scene="homeOffline"
            title={t('files.pane.page.computerOff', { machine: reachability.machineName })}
            reason={t('files.pane.page.computerOffWaits')}
        />
    );
}
