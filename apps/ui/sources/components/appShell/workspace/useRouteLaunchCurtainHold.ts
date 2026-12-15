import { useLaunchCurtainHold } from '@/boot/launchCurtain';
import { useActiveHomeUnavailable, useReportedHomeServerId, useRequestedHomeAdmission } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';

import { useDestinationInstanceFacts } from './destinationInstanceContext';

/** Holds only while the destination is focused, on its first load, and its Home is not known unavailable. */
export function useRouteLaunchCurtainHold(active: boolean, routeServerId: string | null = null): void {
    const destinationFocused = useDestinationInstanceFacts()?.focused !== false;
    const sceneFocused = useOptionalScreenIsFocused();
    const activeHomeUnavailable = useActiveHomeUnavailable();
    // Before the Home is applied, its restore verdict is what the page shows in place of this loading.
    const homeAdmissionUnavailable = (useRequestedHomeAdmission()?.summary ?? null) !== null;
    const reportedHomeServerId = useReportedHomeServerId();
    // Only the reported Home's own state can explain an outage for this route.
    const routeHomeUnavailable = (activeHomeUnavailable || homeAdmissionUnavailable)
        && (routeServerId === null || areServerProfileIdentifiersEquivalent(routeServerId, reportedHomeServerId));
    useLaunchCurtainHold(active && destinationFocused && sceneFocused && !routeHomeUnavailable);
}
