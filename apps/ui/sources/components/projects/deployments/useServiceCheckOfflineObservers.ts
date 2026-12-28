import * as React from 'react';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { MACHINE_SERVICES_ROLE_ID } from '@happier-dev/plugins-machine-services/health-results';
import { isSyncedCoreMachineRoleOff } from '@/sync/domains/machines/roles/machineRoles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServerSelection, useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { describeMachinePresenceSummary } from '@/utils/sessions/machinePresenceLine';
import { serviceCheckEnabled, NO_OFFLINE_OBSERVERS, type WatchedServiceCheck } from './serviceCheckPresentation';

const readChecksOff = (machine: Machine | null) => isSyncedCoreMachineRoleOff(machine, MACHINE_SERVICES_ROLE_ID);
const readMachinesWithChecksOff = (machines: readonly Machine[]) => machines.filter(readChecksOff).map(machine => machine.id).join('\n');

/** The Machines that check nothing now: offline, or with the role that runs checks switched off. */
export function useServiceCheckIdleObservers(rows: readonly WatchedServiceCheck[], scope: ServerAccountScope | null): ReadonlySet<string> {
  const offline = useServiceCheckOfflineObservers(rows, scope);
  const off = useMachineListForServerSelection(rows.length > 0 ? scope?.serverId ?? null : null, readMachinesWithChecksOff);
  return React.useMemo(() => off === '' || off === undefined ? offline : new Set([...offline, ...off.split('\n')]), [off, offline]);
}

/** The Machine's name while the role that runs checks is off there, for the row that says so; null otherwise. */
export function useServiceCheckRoleOffName(serverId: string | null, machineId: string | null): string | null {
  const off = useServerScopedMachine(serverId, machineId, readChecksOff);
  const name = useServerScopedMachineLabel(serverId, off ? machineId : null);
  return off ? name : null;
}

/** The Machine presence owner's verdict supplies the stale-check decision on both list and detail. */
export function useServiceCheckOfflineObservers(
  rows: readonly WatchedServiceCheck[],
  scope: ServerAccountScope | null,
  includePaused = false,
): ReadonlySet<string> {
  const machineIds = React.useMemo(
    () => [...new Set(rows.flatMap((row) =>
      (includePaused || serviceCheckEnabled(row)) && row.definitionFacts.kind === 'available' && row.definitionFacts.observerMachineId !== null
        ? [row.definitionFacts.observerMachineId] : []))].sort(),
    [rows, includePaused],
  );
  const summaries = useMachinePresenceSummaries(scope?.serverId ?? null, machineIds);
  return React.useMemo(() => {
    if (machineIds.length === 0) return NO_OFFLINE_OBSERVERS;
    const offline = machineIds.filter((_, index) => {
      const summary = summaries[index];
      return summary?.machineIsKnown === true && describeMachinePresenceSummary(summary).status === 'offline';
    });
    return offline.length === 0 ? NO_OFFLINE_OBSERVERS : new Set(offline);
  }, [machineIds, summaries]);
}
