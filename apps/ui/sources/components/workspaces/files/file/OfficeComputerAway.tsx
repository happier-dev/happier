import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { CheckoutUnreachableState } from '@/components/workspaces/reachability/checkoutReachability';
import type { CheckoutReachability } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import { presentMachineUnreachable } from '@/components/ui/surfaces/presentMachineUnreachable';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** "Off" only when that is known: a computer last seen online may be running while the Home doesn't answer. */
function describeAway({ machineName, runtime }: CheckoutReachability) {
    return runtime.unreachableFromHome
        ? { what: presentMachineUnreachable({ name: machineName }).cause, join: joinHappierFacts }
        : { what: t('files.pane.page.computerOff', { machine: machineName }), join: (what: string, then: string) => `${what} ${then}` };
}

/** The file stays on the page while its computer is off: what still works, and the way to change it where there is one. */
export function OfficeComputerAwayLine({ reachability, kept = false, onChooseComputer }: Readonly<{
    reachability: CheckoutReachability;
    /** A kept file is at the Home: a person can change it while that computer is off, an agent there can't. */
    kept?: boolean;
    onChooseComputer?: () => void;
}>) {
    const { what, join } = describeAway(reachability);
    return (
        <SurfaceFreshnessLine
            testID="office-computer-off"
            glyph="cloud-slash"
            emphasis={what}
            reason={join(what, t(kept ? 'files.pane.page.computerOffKept' : 'files.pane.page.computerOffRead'))}
            action={onChooseComputer
                ? { label: t('files.pane.page.chooseComputerToChange'), look: 'button', onPress: onChooseComputer, testID: 'office-choose-computer' }
                : undefined}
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
            title={describeAway(reachability).what}
            reason={t('files.pane.page.computerOffWaits')}
        />
    );
}
