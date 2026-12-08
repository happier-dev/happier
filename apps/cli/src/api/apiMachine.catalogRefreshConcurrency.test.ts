import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  completed: [] as string[],
}));

function makeRefresher(name: string, shouldFail = false) {
  return vi.fn(async () => {
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 20));
    state.inFlight -= 1;
    if (shouldFail) throw new Error(`${name}_failed`);
    state.completed.push(name);
  });
}

vi.mock('@/settings/profiles/hydrateProfileCatalog', () => ({
  refreshDemandedActiveProfileCatalog: makeRefresher('profiles', true),
  refreshDemandedActiveApprovalProfileCatalog: makeRefresher('approvalProfiles'),
  readApprovalProfileCatalogInvalidation: vi.fn(),
}));
vi.mock('@/providers/settings/hydrate', () => ({
  refreshDemandedActiveProviderConnectionsCatalog: makeRefresher('providerConnections'),
}));
vi.mock('@/settings/mcp/hydrateMcpServerCatalog', () => ({
  refreshDemandedActiveMcpServerCatalog: makeRefresher('mcpServers'),
}));
vi.mock('@/agent/acp/catalog/hydrateAcpCatalog', () => ({
  refreshDemandedActiveAcpCatalog: makeRefresher('acp'),
}));
vi.mock('@/settings/connectedAccounts/hydrateConnectedAccountCatalog', () => ({
  refreshDemandedActiveConnectedAccountCatalogs: makeRefresher('connectedAccounts'),
}));
vi.mock('@/settings/connected/hydrateConnectedMetadataCatalog', () => ({
  refreshDemandedActiveConnectedMetadataCatalog: makeRefresher('connectedMetadata'),
}));
vi.mock('@/settings/notifications/hydrateNotificationChannelCatalog', () => ({
  refreshDemandedActiveNotificationChannelCatalog: makeRefresher('notificationChannels'),
}));

import { ApiMachineClient } from './apiMachine';
import type { Machine } from '@/api/types';

describe('ApiMachineClient refreshAllDemandedAccountCatalogs concurrency & isolation', () => {
  it('fans out all demanded account catalogs concurrently (maxInFlight > 1) and isolates sibling failures', async () => {
    const machine: Machine = {
      id: 'machine-1',
      encryptionKey: new Uint8Array(32).fill(1),
      encryptionVariant: 'legacy',
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    };
    const client = new ApiMachineClient('token-1', machine);
    Reflect.set(client, 'refreshDemandedPromptLibraryCatalog', makeRefresher('promptLibrary'));

    const refreshAll = Reflect.get(client, 'refreshAllDemandedAccountCatalogs') as (input: {
      token: string;
      signal: AbortSignal;
      serverHttpBaseUrl: string;
    }) => Promise<void>;

    await expect(refreshAll.call(client, {
      token: 'token-1',
      signal: new AbortController().signal,
      serverHttpBaseUrl: 'http://127.0.0.1:9999',
    })).rejects.toThrow('profiles_failed');

    expect(state.maxInFlight).toBeGreaterThan(1);
    expect(state.completed.sort()).toEqual([
      'acp',
      'approvalProfiles',
      'connectedAccounts',
      'connectedMetadata',
      'mcpServers',
      'notificationChannels',
      'promptLibrary',
      'providerConnections',
    ]);
  });
});
