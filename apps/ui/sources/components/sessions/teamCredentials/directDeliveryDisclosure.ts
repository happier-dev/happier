import * as React from 'react';
import { presentMachineAuthorityV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import { useMachineField } from '@/sync/store/hooks';
import { t } from '@/text';

/** Who can read a sign-in delivered to the target: its owner, or also the others who use that computer. */
export type DirectDeliveryDisclosure = 'owner' | 'owner_and_others';
export type DirectDeliveryDisclosureTranslationKey =
    | 'teams.credentials.directUse.ownerVisibility'
    | 'teams.credentials.directUse.sharedUserVisibility';

/** Only separate users observed effective keep others out; an unknown target or setup never claims that. */
export function presentDirectDeliveryDisclosure(target: Readonly<{
    platform: string | null;
    isolationPolicy: unknown;
    isolation: Parameters<typeof presentMachineAuthorityV1>[0]['isolation'];
}> | null): DirectDeliveryDisclosure {
    const authority = presentMachineAuthorityV1(target ?? {});
    const separate = authority.separateUsers.placement === 'member' && authority.isolation?.kind === 'effective';
    return authority.deliveredMaterial.sharedUserPeerVisible && !separate ? 'owner_and_others' : 'owner';
}

export const UNKNOWN_DIRECT_DELIVERY_TARGET = presentDirectDeliveryDisclosure(null);

/** The selected target's disclosure from facts the Machine record already holds; no read of its own. */
export function useDirectDeliveryDisclosure(machineId: string | null | undefined, serverId: string | null | undefined): DirectDeliveryDisclosure {
    const options = { serverId: serverId ?? null, enabled: Boolean(machineId) };
    const platform = useMachineField(machineId ?? '', 'metadata', 'platform', options);
    const isolationPolicy = useMachineField(machineId ?? '', 'metadata', 'agentIsolation', options);
    const isolation = useMachineField(machineId ?? '', 'daemonState', 'agentIsolation', options);
    return React.useMemo(
        () => machineId ? presentDirectDeliveryDisclosure({ platform, isolationPolicy, isolation }) : UNKNOWN_DIRECT_DELIVERY_TARGET,
        [machineId, platform, isolationPolicy, isolation],
    );
}

/** One sentence for every place that hands a sign-in to a computer. */
export function describeDirectDeliveryVisibility(
    readers: DirectDeliveryDisclosure = UNKNOWN_DIRECT_DELIVERY_TARGET,
    translate: (key: DirectDeliveryDisclosureTranslationKey) => string = t,
): string {
    return translate(readers === 'owner'
        ? 'teams.credentials.directUse.ownerVisibility'
        : 'teams.credentials.directUse.sharedUserVisibility');
}
