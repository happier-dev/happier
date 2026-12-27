import * as React from 'react';

import type { RegistryUpdateCheckState } from '@/registries/useRegistryUpdateCheck';

import type { ManagedInventoryRow as InstalledRow } from '../inventory/useManagedInventory';
import { buildStoreUpdates, type StoreUpdatesView } from './storeUpdatesModel';
import type { StorePluginUpdateEntry } from './useStorePluginUpdates';

export function useStoreUpdates(rows: readonly InstalledRow[], check: RegistryUpdateCheckState,
  inventoryReady: boolean, plugins: readonly StorePluginUpdateEntry[]): StoreUpdatesView {
  return React.useMemo(() => buildStoreUpdates(rows, check.results,
    { checkedAt: inventoryReady ? check.checkedAt : null, attemptedAt: check.attemptedAt, failed: check.failed, basis: check.basis }, plugins),
    [rows, check.results, check.checkedAt, check.attemptedAt, check.failed, check.basis, inventoryReady, plugins]);
}
