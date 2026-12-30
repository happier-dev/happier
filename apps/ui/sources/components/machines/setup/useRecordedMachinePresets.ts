import * as React from 'react';

import { useInstalledScope } from '@/components/store/catalog/storeAccountAdmission';
import { useManagedSetup } from '@/components/store/inventory/managedOperationalInventory';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';

/**
 * The presets a Machine's published setup names, for whoever can't read its plan: a person who only uses it, or anyone
 * while it is offline. The inventory owner decides what that person may see.
 */
export function useRecordedMachinePresets(input: Readonly<{
  serverId: string;
  machineId: string;
  scope: ServerAccountScope | null;
  presented: boolean;
}>) {
  const { machineId, scope, presented } = input;
  const serverIdentityId = getServerProfileById(input.serverId)?.serverIdentityId ?? null;
  // Without its Home's identity no exact Machine can be named, so nothing is admitted.
  const query = React.useMemo(() => ({
    scope: serverIdentityId ? scope : null, machine: serverIdentityId ? { serverIdentityId, machineId } : null, projectKey: null,
  }), [machineId, scope, serverIdentityId]);
  const demand = React.useMemo(() => ({ presented }), [presented]);
  return useManagedSetup(query, demand, useInstalledScope(query));
}
