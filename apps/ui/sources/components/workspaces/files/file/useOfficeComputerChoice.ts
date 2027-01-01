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
export function useOfficeComputerChoice({ scope, away }: Readonly<{ scope: ServerAccountScope | null; away: string }>): readonly OfficeChoiceComputer[] {
    const inventory = useMachineListForServer(scope?.serverId ?? '', scope !== null, true, 'launch');
    const availability = usePluginAccountAvailabilityReader(scope, DOCUMENT_PREVIEWS_PLUGIN_ID, { observeOnly: true });
    const machines = useMemo(() => {
        if (!scope || !inventory) return EMPTY_MACHINES;
        const reported = availability?.readMaterializations(DOCUMENT_PREVIEWS_PLUGIN_ID);
        const switchedOff = new Set(reported?.kind === 'available' ? reported.materializations
            .filter(row => row.pluginId === DOCUMENT_PREVIEWS_PLUGIN_ID && !row.enabled).map(row => row.machineId) : []);
        return inventory.filter(machine => machine.id !== away && !switchedOff.has(machine.id));
    }, [inventory, away, scope, availability]);
    const readMachines = useCallback(() => machines, [machines]);
    const readEligible = useCallback((nowMs: number) => machines.filter(machine =>
        resolveMachinePickerPresence(machine, nowMs, scope).selectable
        && resolveMachineDestinationPurposeEligibility('session', undefined, machine, scope).eligible).map(machine => machine.id), [machines, scope]);
    const targets = useMemo(() => scope && machines.length
        ? [{ serverId: scope.serverId, machineIds: machines.map(machine => machine.id) }] : [], [scope, machines]);
    const eligible = useMachinePresenceSnapshot(readMachines, readEligible, targets, sameIds);
    const names = useMemo(() => resolveMachineDisplayNames(machines), [machines]);
    return useMemo(() => machines.filter(machine => eligible.includes(machine.id)).map(machine => ({
        machineId: machine.id,
        name: names.get(machine.id) ?? machine.id,
        ownerName: machine.isShared ? machine.access?.custodian.displayName?.trim() || null : null,
    })), [machines, names, eligible]);
}
