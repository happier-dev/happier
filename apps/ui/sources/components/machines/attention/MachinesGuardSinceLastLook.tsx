import * as React from 'react';

import { GuardActionRow, selectLatestGuardAction } from '@/components/navigation/shell/sidebarFooter/MachinesPopoverAttention';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import type { MachineGuardActionEntry } from '@/sync/domains/machines/resources/useMachineAttention';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { useMachinesRailSeen, writeMachinesRailSeen } from '@/sync/domains/state/machineAdministrationUiState';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

/**
 * "Since you last looked" on the Machines page: a finger or a key opens the page without the rail's hover
 * preview, so the page says what the guard did. Being shown here is the look; it stays until the page is left.
 */
export const MachinesGuardSinceLastLook = React.memo(function MachinesGuardSinceLastLook(props: Readonly<{
    entries: readonly MachineGuardActionEntry[];
}>) {
    usePreferredLanguage();
    const presented = useLayoutPresentationActive();
    const scope = selectActiveServerAccountScopeForServer(useActiveServerAccountScope(), useActiveServerSnapshot().serverId);
    const seen = useMachinesRailSeen(scope);
    const visitKey = scope && presented ? serverAccountScopeKeySuffix(scope) : null;
    // What was seen before this visit, read before this visit records itself.
    const seenBeforeRef = React.useRef({ visitKey, at: seen.guardSeenAt });
    if (seenBeforeRef.current.visitKey !== visitKey) seenBeforeRef.current = { visitKey, at: seen.guardSeenAt };
    const latest = visitKey ? selectLatestGuardAction(props.entries, seenBeforeRef.current.at) : null;
    const shownAt = latest?.action.at ?? 0;
    React.useEffect(() => {
        if (shownAt > seen.guardSeenAt) writeMachinesRailSeen(scope, { ...seen, guardSeenAt: shownAt });
    }, [scope, seen, shownAt]);
    if (!latest) return null;
    return (
        <ItemGroup title={t('machineAttention.groups.sinceYouLastLooked')} surface="none">
            <GuardActionRow entry={latest.entry} action={latest.action} />
        </ItemGroup>
    );
});
