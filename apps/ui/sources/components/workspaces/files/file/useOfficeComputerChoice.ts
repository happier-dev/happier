import { DOCUMENT_PREVIEWS_PLUGIN_ID } from '@happier-dev/plugins-document-previews/action-ids';
import { useCallback, useMemo } from 'react';

import { resolveMachineDestinationPurposeEligibility } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { resolveMachinePickerPresence } from '@/sync/domains/machines/identity/resolveMachinePickerPresence';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServer } from '@/sync/store/hooks';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';

export type OfficeChoiceComputer = Readonly<{ machineId: string; name: string; ownerName: string | null }>;

const EMPTY_MACHINES: readonly Machine[] = [];
const sameIds = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((id, index) => id === right[index]);

/** The person's computers that are on now and can take a Session, without the one that is off and those known to have Office files switched off. */
export function useOfficeComputerChoice({ scope, away = null, ownOnly = false, preferredMachineId, pluginId = DOCUMENT_PREVIEWS_PLUGIN_ID }: Readonly<{
    scope: ServerAccountScope | null;
    away?: string | null;
    /** Leaves out computers others share with the person. */
    ownOnly?: boolean;
    /** Within ownOnly, put this computer first if it can be preferred for Open. */
    preferredMachineId?: string;
    /** What the computer has to have on. */
    pluginId?: string;
}>): readonly OfficeChoiceComputer[] {
    const inventory = useMachineListForServer(scope?.serverId ?? '', scope !== null, true, 'launch');
    const availability = usePluginAccountAvailabilityReader(scope, pluginId, { observeOnly: true });
    const machines = useMemo(() => {
        if (!scope || !inventory) return EMPTY_MACHINES;
        const reported = availability?.readMaterializations(pluginId);
        const switchedOff = new Set(reported?.kind === 'available' ? reported.materializations
            .filter(row => row.pluginId === pluginId && !row.enabled).map(row => row.machineId) : []);
        return inventory.filter(machine => machine.id !== away && !(ownOnly && machine.isShared) && !switchedOff.has(machine.id));
    }, [inventory, away, ownOnly, pluginId, scope, availability]);
    const readMachines = useCallback(() => machines, [machines]);
    const readEligible = useCallback((nowMs: number) => machines.filter(machine =>
        resolveMachinePickerPresence(machine, nowMs, scope).selectable
        && resolveMachineDestinationPurposeEligibility('session', undefined, machine, scope).eligible).map(machine => machine.id), [machines, scope]);
    const targets = useMemo(() => scope && machines.length
        ? [{ serverId: scope.serverId, machineIds: machines.map(machine => machine.id) }] : [], [scope, machines]);
    const eligible = useMachinePresenceSnapshot(readMachines, readEligible, targets, sameIds);
    const names = useMemo(() => resolveMachineDisplayNames(machines), [machines]);
    return useMemo(() => {
        const offered = machines.filter(machine => eligible.includes(machine.id));
        if (ownOnly) {
            const firstNonRestricted = offered.findIndex(machine => machine.accessClass !== 'restricted');
            const preferred = offered.findIndex(machine => machine.id === preferredMachineId
                && (firstNonRestricted === -1 || machine.accessClass !== 'restricted'));
            const first = preferred === -1 ? firstNonRestricted : preferred;
            if (first > 0) offered.unshift(...offered.splice(first, 1));
        }
        return offered.map(machine => ({
            machineId: machine.id,
            name: names.get(machine.id) ?? machine.id,
            ownerName: machine.isShared ? machine.access?.custodian.displayName?.trim() || null : null,
        }));
    }, [machines, names, eligible, ownOnly, preferredMachineId]);
}
