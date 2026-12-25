import * as React from 'react';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import { openProviderAddModal } from '@/components/settings/providers/add/openProviderAddModal';
import { useProviderPickerMachineIsShared } from '@/providers/hooks/useProviderModelProjection';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';

import type { SessionModelBrowseScope } from './SessionModelSourceScope';

/**
 * The Home and computer a picker may add a provider for. Null offers no entry: on somebody else's computer, or
 * while either isn't known, the dialog would add to whichever computer the Provider settings last showed.
 */
export function useAddProviderTargetForPicker(
    serverId: string | null | undefined, machineId: string | null | undefined,
): MachineAdministrationTargetV1 | null {
    const shared = useProviderPickerMachineIsShared(serverId, machineId);
    const serverIdentityId = serverId ? resolvePortableServerIdentityForRoutingId(serverId) : null;
    return React.useMemo(() => !shared && serverIdentityId && machineId ? { serverIdentityId, machineId } : null,
        [machineId, serverIdentityId, shared]);
}

/**
 * "Add provider" from a place that chooses what a message runs through: the settings' own Add dialog over the
 * composer. The new source comes back to be browsed; closing the dialog changes nothing.
 */
export function openAddProviderForPicker(input: Readonly<{
    target: MachineAdministrationTargetV1;
    onAdded: (scope: SessionModelBrowseScope) => void;
}>): void {
    openProviderAddModal({ initialTarget: input.target,
        onCreated: ({ connectionId, label }) => input.onAdded({ connectionId, label, added: true }) });
}
