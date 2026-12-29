import * as React from 'react';
import type { MachineManagedServicesSummaryV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { readMachineUpdateFacts } from '@/components/machines/updates/machineFleetUpdates';
import type { MachineUpdatesPageEntry } from '@/components/machines/security/useMachineUpdatesPage';
import { useMachineField } from '@/sync/store/hooks';

import { useMachinePageOnline } from './machinePagePresence';

export type MachinePageTabCount = Readonly<{
  count: string;
  countTone?: 'danger' | 'warning';
}>;

const NO_COUNTS: ReadonlyMap<string, MachinePageTabCount> = new Map();

/**
 * What the Machine page's tabs count (lab mOv "Services 9", "Security • 3"), from facts the Machine publishes: its
 * services quietly, or how many fail as the needs-you count; the Security fixes it knows of as needing the person. An
 * offline Machine's last answer is not today's, and nothing reported counts nothing.
 */
export function machinePageTabCounts(
  input: Readonly<{
    online: boolean | null;
    isShared?: boolean;
    managedServices: MachineManagedServicesSummaryV1 | null;
    updates: MachineUpdatesPageEntry['observation'];
    /** Unknown until the person opens and acquires this Machine's inventory. */
    inventoryAttentionCount?: number | null;
  }>,
): ReadonlyMap<string, MachinePageTabCount> {
  if (input.online !== true) return NO_COUNTS;
  const counts = new Map<string, MachinePageTabCount>();
  const services = input.isShared ? null : input.managedServices;
  if (services && services.failing > 0)
    counts.set('services', {
      count: String(services.failing),
      countTone: 'danger',
    });
  else if (services && services.running > 0)
    counts.set('services', { count: String(services.running) });
  // Security counts things to fix, as its To fix section does (lab siaGrade "Security • 2"): waiting security updates
  // are one fix however many packages they are, a needed restart another. Checks only the Security read decides
  // (SSH, firewall, routes) are not known here and add nothing.
  const facts = readMachineUpdateFacts(input.updates);
  const fixes = ((facts.security ?? 0) > 0 ? 1 : 0) + (facts.restartNeeded ? 1 : 0);
  if (fixes > 0)
    counts.set('security', { count: String(fixes), countTone: 'warning' });
  if (input.inventoryAttentionCount != null && input.inventoryAttentionCount > 0)
    counts.set('tools', { count: String(input.inventoryAttentionCount), countTone: 'warning' });
  return counts;
}

/** The page's tab counts, read from the two published fields they come from. */
export function useMachinePageTabCounts(
  serverId: string,
  machineId: string,
  isShared: boolean,
  inventoryAttentionCount: number | null = null,
): ReadonlyMap<string, MachinePageTabCount> {
  const online = useMachinePageOnline();
  const enabled = online === true && machineId.length > 0;
  const managedServices = useMachineField(
    machineId,
    'daemonState',
    'managedServices',
    { enabled, serverId },
  );
  const setup = useMachineField(machineId, 'daemonState', 'setup', {
    enabled,
    serverId,
  });
  const updates = setup?.updates ?? null;
  return React.useMemo(
    () =>
      machinePageTabCounts({
        online,
        isShared,
        managedServices: managedServices ?? null,
        updates,
        inventoryAttentionCount,
      }),
    [inventoryAttentionCount, isShared, managedServices, online, updates],
  );
}

/** Retain only the opened inventory's scalar, scoped to this page's routed Account and Machine. No acquisition. */
export function useMachinePageInventoryAttentionCount(serverId: string, machineId: string, accountId: string | null) {
  const target = JSON.stringify([serverId, machineId, accountId]);
  const [held, setHeld] = React.useState<{ target: string; count: number | null }>(() => ({ target, count: null }));
  if (held.target !== target) setHeld({ target, count: null });
  const publish = React.useCallback((count: number) => {
    setHeld(current => current.target !== target || current.count === count ? current : { target, count });
  }, [target]);
  return { count: held.target === target ? held.count : null, publish };
}
