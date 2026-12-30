import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import {
    MACHINE_ADMINISTRATION_SELECTION_KEYS_V1,
} from '@/sync/domains/machines/administration/selectionPreferences';
import {
    isMachineAdministrationCandidateSelectable,
    machineAdministrationTargetsEqual,
    readMachineAdministrationTargetRouteParams,
} from '@/sync/domains/machines/administration/targetSelection';
import {
    useMachineAdministrationTargetRows,
    useMachineAdministrationTargetSelection,
    useOpenTargetSelectionChoices,
    type MachineAdministrationTargetSelectionV1,
} from '@/sync/domains/machines/administration/useTargetSelection';
import {
    captureActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileForPortableIdentity } from '@/sync/domains/server/serverProfiles';

export type ProviderTargetIntent = 'provider-grant';

/**
 * One machine a Provider route may address, carrying the full Administration
 * identity rather than a bare machine id. Two server profiles can expose the
 * same machine id, so `target` is what identifies the row and `serverId` is the
 * device-local routing id every request for that row must use.
 */
export type ProviderSettingsMachineRowV1 = Readonly<{
    target: MachineAdministrationTargetV1;
    serverId: string;
    displayName: string;
    /** Only a live, online candidate can be serviced by a daemon request. */
    online: boolean;
}>;

export type ProviderSettingsTargetV1 = Readonly<{
    /** Canonical Machine Administration controller, for the shared selector. */
    selection: MachineAdministrationTargetSelectionV1;
    /** Exact machine the user selected, once it currently resolves. */
    machineId: string | null;
    /** Exact Home for Account settings, independent of Machine execution availability. */
    serverId: string | null;
    /** The selected Home's Account address, independent of Machine availability. */
    accountServerId: string | null;
    /** Address to forward when opening another page for the same connection. */
    connectionRouteTarget: Readonly<{ serverId?: string; machine?: MachineAdministrationTargetV1 }>;
    /** Explicit missing or ambiguous selected Homes must never adopt the active Account. */
    accountAddressAvailable: boolean;
    /** Canonical permission to compose active-Account settings with this target. */
    selectedTargetServerMatchesActiveAccount: boolean;
    /**
     * Every Administration candidate observed under the selected target's
     * server identity. A Provider connection is Account-scoped to one server,
     * so a candidate from another server profile is never a peer of it and is
     * excluded here rather than collapsed onto the selected server's routing.
     */
    machineRows: readonly ProviderSettingsMachineRowV1[];
    /**
     * Re-resolves the selected target immediately before an effect, so a
     * rendered snapshot can never authorize work against a different machine
     * or a different Account. Returns `null` once the selection has moved away
     * from the target the calling render was built for, or once the Account
     * lifetime that render belonged to has retired — a machine id and server
     * identity are both reused by the next Account on the same server, so only
     * that lifetime can refuse an Account-A callback resolved after the switch.
     */
    resolveCurrentTarget: (intent?: ProviderTargetIntent) => Readonly<{ machineId: string; serverId: string }> | null;
    /** The selected Machine is addressable for a grant through Home. */
    machineGrantTargetReady: boolean;
}>;

const NO_MACHINE_ROWS: readonly ProviderSettingsMachineRowV1[] = Object.freeze([]);

/**
 * Stable row key for a Provider machine. Machine ids are only unique within one
 * server identity, so every projection, request map, and rendered row keys on
 * the whole tuple.
 */
export function providerSettingsMachineRowKey(target: MachineAdministrationTargetV1): string {
    return `${target.serverIdentityId}\u0000${target.machineId}`;
}

function useProviderSettingsMachineRows(
    pickerRows: MachineAdministrationTargetSelectionV1['pickerRows'],
    serverIdentityId: string | null,
): readonly ProviderSettingsMachineRowV1[] {
    return React.useMemo(() => {
        if (!serverIdentityId) return NO_MACHINE_ROWS;
        const rows = (pickerRows ?? [])
            .filter((row) => areServerProfileIdentifiersEquivalent(row.candidate.target.serverIdentityId, serverIdentityId))
            .map((row) => Object.freeze({
                target: row.candidate.target,
                serverId: row.serverId,
                displayName: row.candidate.displayName,
                online: isMachineAdministrationCandidateSelectable(row.candidate),
            }));
        return rows.length === 0 ? NO_MACHINE_ROWS : Object.freeze(rows);
    }, [pickerRows, serverIdentityId]);
}

export function useProviderSettingsMachineChoices(
    selection: MachineAdministrationTargetSelectionV1,
    scope: ServerAccountScope | null,
) {
    const choices = useOpenTargetSelectionChoices(selection, {
        enabled: scope !== null,
        ...(scope ? { accountScope: scope } : {}),
    });
    const rows = useProviderSettingsMachineRows(choices.pickerRows, scope?.serverId ?? null);
    return { rows, selectTarget: choices.selectTarget };
}

/** A saved placement reads its own row. The open placement chooser reads the Home's choices. */
export function useProviderGatewayMachineRows(scope: ServerAccountScope | null, machineId: string | null, open: boolean) {
    const { pickerRows } = useMachineAdministrationTargetRows({
        enabled: scope !== null && (open || machineId !== null),
        accountScope: scope ?? undefined,
        onlyMachineId: open ? undefined : machineId ?? undefined,
        managedInventoryDemand: open,
    });
    return useProviderSettingsMachineRows(pickerRows, scope?.serverId ?? null);
}

/**
 * One Provider Settings target owner. Every Provider route reads the same
 * Account-portable Machine Administration selection, so index, detail,
 * authoring, model management, writes, and refresh all address the exact
 * machine the user chose rather than each screen re-deriving its own.
 */
export function useProviderSettingsTarget(
    options?: Readonly<{ rows?: 'choices' | 'selected'; initialTarget?: MachineAdministrationTargetV1 }>,
): ProviderSettingsTargetV1 {
    const route = useLocalSearchParams<{ machineId?: string | string[]; serverIdentityId?: string | string[]; serverId?: string | string[] }>();
    const routeServerId = (Array.isArray(route.serverId) ? route.serverId[0] : route.serverId)?.trim() || undefined;
    const addressedHome = useServerCredentialAccountScopeBinding(routeServerId);
    const addressedScope = addressedHome.binding?.scope;
    const routeTarget = React.useMemo(() => readMachineAdministrationTargetRouteParams(route),
        [route.machineId, route.serverIdentityId]);
    const initialTarget = options?.initialTarget ?? routeTarget;
    const selection = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.providers,
        initialTarget || options?.rows || addressedScope
            ? {
                ...(addressedScope ? { accountScope: addressedScope } : {}),
                ...(initialTarget ? { initialTarget } : {}),
                ...(options?.rows ? { rows: options.rows } : {}),
            }
            : undefined,
    );
    const selectedTarget = selection.selectedTarget && (!routeServerId
        || (addressedScope && areServerProfileIdentifiersEquivalent(selection.selectedTarget.serverIdentityId, addressedScope.serverId)))
        ? selection.selectedTarget : null;
    const connectionRouteTarget = React.useMemo(() => ({
        serverId: routeServerId, machine: selectedTarget ?? undefined,
    }), [routeServerId, selectedTarget]);
    const executionTarget = React.useMemo(() => {
        const resolvedTarget = selection.resolveExecutionTarget();
        return selectedTarget !== null
            && resolvedTarget !== null
            && machineAdministrationTargetsEqual(selectedTarget, resolvedTarget.target)
            ? resolvedTarget
            : null;
    }, [selectedTarget, selection]);
    // The sole active-Account lifetime fences captured execution callbacks and owns unselected Home reads.
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const activeServerId = accountLifetime?.isCurrent() ? accountLifetime.scope.serverId : null;
    const selectedServerIdentityId = selectedTarget?.serverIdentityId
        ?? (routeServerId ? addressedScope?.serverId ?? null : activeServerId);
    const pickerRows = selection.pickerRows;
    const machineRows = useProviderSettingsMachineRows(pickerRows, selectedServerIdentityId);
    // Identity, not object identity: the candidate projection rebuilds on every
    // machine heartbeat, and a resolver that churned with it would restart the
    // mutation scope — discarding the result of a write already in flight.
    const expectedMachineId = selectedTarget?.machineId ?? null;
    const resolveExecutionTarget = selection.resolveExecutionTarget;
    // The sole active-Account lifetime, not a Provider-owned epoch. It is
    // stable while one Account is mounted, so binding the resolver to it does
    // not restart an in-flight mutation scope.
    const accountProfile = !routeServerId && selectedTarget
        ? resolveServerProfileForPortableIdentity(selectedTarget.serverIdentityId)
        : null;
    const accountServerId = routeServerId ? addressedScope?.serverId ?? null
        : accountProfile ? accountProfile.kind === 'resolved' ? accountProfile.profile.id : null
            : activeServerId;
    const selectedTargetServerMatchesActiveAccount = routeServerId
        ? Boolean(accountServerId && activeServerId && areServerProfileIdentifiersEquivalent(accountServerId, activeServerId))
        : selection.selectedTarget === null ? activeServerId !== null : selection.selectedTargetServerMatchesActiveAccount;
    const accountAddressAvailable = accountServerId !== null;
    const resolveCurrentTarget = React.useCallback((intent?: ProviderTargetIntent) => {
        if (accountLifetime && !accountLifetime.isCurrent()) return null;
        const resolvedTarget = resolveExecutionTarget(intent ? { intent } : undefined);
        if (
            !selectedServerIdentityId
            || !expectedMachineId
            || !resolvedTarget
            || resolvedTarget.target.serverIdentityId !== selectedServerIdentityId
            || resolvedTarget.target.machineId !== expectedMachineId
        ) {
            return null;
        }
        return {
            machineId: resolvedTarget.machine.id,
            serverId: resolvedTarget.serverId,
        };
    }, [accountLifetime, expectedMachineId, resolveExecutionTarget, selectedServerIdentityId]);

    return React.useMemo(() => ({
        selection,
        machineId: executionTarget?.machine.id ?? null,
        serverId: executionTarget?.serverId ?? accountServerId,
        accountServerId,
        accountAddressAvailable,
        connectionRouteTarget,
        selectedTargetServerMatchesActiveAccount,
        machineRows,
        resolveCurrentTarget,
        machineGrantTargetReady: resolveCurrentTarget('provider-grant') !== null,
    }), [accountAddressAvailable, accountServerId, connectionRouteTarget, executionTarget, machineRows, resolveCurrentTarget, selectedTargetServerMatchesActiveAccount, selection]);
}
