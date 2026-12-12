import * as React from 'react';

import { selectMachineCollectionMembership } from '@/components/settings/machines/collection/machineCollectionModel';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { selectMachineFleet } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServerSelection } from '@/sync/store/hooks';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';

import { useMachineUpdatesPage } from '../security/useMachineUpdatesPage';
import {
  countFleetMachinesWithUpdates,
  orderFleetUpdatesRows,
  readFleetUpdatesRow,
  summarizeFleetUpdates,
  type FleetMachine,
  type FleetUpdatesRow,
  type FleetUpdatesSummary,
} from './machineFleetUpdates';

const identity = (machines: readonly Machine[]) => machines;

/**
 * The Machines collection's members. An ended creation stays in Archive and a sandbox belongs
 * to its host. The visible enrolled list stands in until the managed inventory first answers.
 */
function useFleetUpdateFacts(serverId: string) {
  const visible = useMachineListForServerSelection(serverId, identity);
  const managedServerIds = React.useMemo(() => [serverId], [serverId]);
  const managed = useManagedMachineInventory(managedServerIds, undefined, undefined, true);
  const managedMachines = managed.firstAnswerPending ? null : managed.machinesByServerId[serverId];
  const members = React.useMemo(() => managedMachines === null
    ? visible
    : selectMachineFleet(selectMachineCollectionMembership(visible, managedMachines).currentEnrolled), [managedMachines, visible]);
  const previous = React.useRef<{ machineIds: readonly string[]; online: readonly (boolean | null)[] } | null>(null);
  const { machineIds, online } = React.useMemo(() => {
    const machineIds = retainShallow(previous.current?.machineIds, members.map(machine => machine.id));
    const online = retainShallow(previous.current?.online, members.map(machine => isMachineOnline(machine)));
    previous.current = { machineIds, online };
    return previous.current;
  }, [members]);
  const entries = useMachineUpdatesPage({ serverId, machineIds, enabled: machineIds.length > 0 });
  return { members, online, entries };
}

/** The Machines column's badge reads only the update-available count. */
export function useFleetUpdateAvailabilityCount(serverId: string): number {
  const { entries, online } = useFleetUpdateFacts(serverId);
  return React.useMemo(() => countFleetMachinesWithUpdates(online, entries), [entries, online]);
}

/** The open fleet page orders the rows that need a look first. */
export function useFleetUpdates(serverId: string): Readonly<{
  machines: readonly FleetMachine[];
  rows: readonly FleetUpdatesRow[];
  summary: FleetUpdatesSummary;
}> {
  const { members, online, entries } = useFleetUpdateFacts(serverId);
  const previous = React.useRef<readonly FleetMachine[] | null>(null);
  const machines = React.useMemo(() => {
    const names = resolveMachineDisplayNames(members);
    previous.current = retainKeyedRows(
      previous.current,
      members.map((machine, index) => ({
        machineId: machine.id,
        name: names.get(machine.id) ?? machine.id,
        online: online[index] ?? null,
        installationId: machine.installationId ?? null,
        platform: machine.metadata?.platform ?? null,
        // An offline Machine's last-seen time stands still, so it keeps the row stable until the Machine returns.
        offlineSince: online[index] === false ? readMachineActivity(machine).activeAt ?? null : null,
      })),
      (row) => row.machineId,
    );
    return previous.current;
  }, [members, online]);
  const rows = React.useMemo(
    () => orderFleetUpdatesRows(machines.map((machine, index) => readFleetUpdatesRow(machine, entries[index]))),
    [entries, machines],
  );
  const summary = React.useMemo(() => summarizeFleetUpdates(rows), [rows]);
  return { machines, rows, summary };
}
