import { useCallback, useMemo } from 'react';

import { resolveMachineDestinationPurposeEligibility } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { resolveMachinePickerPresence } from '@/sync/domains/machines/identity/resolveMachinePickerPresence';
import { useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServer } from '@/sync/store/hooks';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';

export type OfficeChoiceComputer = Readonly<{ machineId: string; name: string; ownerName: string | null }>;

const EMPTY_MACHINES: readonly Machine[] = [];
const sameIds = (left: readonly string[], right: readonly string[]) => left.length === right.length && left.every((id, index) => id === right[index]);

/** The person's computers that are on now and can take a Session, without the one that is off. */
export function useOfficeComputerChoice({ scope, away }: Readonly<{ scope: ServerAccountScope | null; away: string }>): readonly OfficeChoiceComputer[] {
    const inventory = useMachineListForServer(scope?.serverId ?? null, scope !== null, true, 'launch');
    const machines = useMemo(() => scope ? inventory?.filter(machine => machine.id !== away) ?? EMPTY_MACHINES : EMPTY_MACHINES, [inventory, away, scope]);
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
