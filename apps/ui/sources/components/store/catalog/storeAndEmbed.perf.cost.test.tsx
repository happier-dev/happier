import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as contributionIdentity from '@happier-dev/protocol/providers/contribution-identity';
import { ApiTokenEmbedConfigChangedV1Schema } from '@happier-dev/protocol/embed';
import type { AcpBackendDefinitionV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';
import type { McpServerCatalogEntryV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { MarketplaceCatalogDiscoveryV1 } from '@happier-dev/protocol/marketplace';

import { act, createRenderCommitCounter, renderHook, renderScreen, standardCleanup, useRenderCommitCounter } from '@/dev/testkit';
import * as agentCatalogProjection from '@/agents/backendCatalog/agentCatalogProjection';
import { projectStoreDiscover } from '../discover/storeDiscoverModel';
import { presentInventoryRows } from '../inventory/inventoryRows';
import type { InstalledAgentRow } from './storeInstalled';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { watchEmbedConfiguration } from '@/embed/runtime/watchEmbedConfiguration';
import { storage } from '@/sync/domains/state/storage';

vi.mock('@/components/settings/mcpServers/useMcpServersSettings', () => ({
  useMcpServerCatalogForServer: () => ({ value: { servers: mockMcpServers } }),
}));
vi.mock('@/sync/store/useAcpCatalog', () => ({
  useAcpCatalogData: () => ({ definitions: mockAgentDefinitions }),
}));
vi.mock('@/sync/store/useProviderCatalog', () => ({
  useProviderCatalogSelection: (selector: (snap: unknown) => unknown) => selector({ data: { connections: mockProviderConnections } }),
}));
vi.mock('@/sync/store/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
  return {
    ...actual,
    useActiveServerAccountScopeLifetime: () => ({ scope: { serverId: 'srv_w27f', accountId: 'acct_w27f' } }),
  };
});

// Minimal mocks for RegistryPetListing's non-storage neighbors so we isolate the accountPetsById subscription.
const petListingRenderCounter = { count: 0 };
vi.mock('../StorePetListing', () => ({
  StorePetListing: (props: { name: string }) => {
    petListingRenderCounter.count += 1;
    return React.createElement('StorePetListingMock', props);
  },
}));
vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
  useLayoutPresentationActive: () => true,
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: () => true,
}));
vi.mock('@/registries/useRegistryItem', () => ({
  useRegistryItem: () => ({
    loading: false,
    error: null,
    status: null,
    refresh: () => {},
    item: {
      summary: {
        kind: 'pet',
        sourceId: 'src-pets',
        itemId: 'pet-target',
        title: 'Target Pet',
        description: 'A pet',
        version: '1.0.0',
      },
      payload: { kind: 'pet', pet: {} },
    },
  }),
}));
vi.mock('@/registries/useRegistrySourceRevision', () => ({
  useRegistrySourceDescriptor: () => ({ title: 'Pets Catalog' }),
}));
vi.mock('@/components/pets/source/usePetImport', () => ({
  usePetImport: () => async () => ({ ok: true }),
  usePetAddUndo: () => ({ progress: 0, onUndo: null }),
}));
vi.mock('@/components/pets/source/usePetSelectionAction', () => ({
  usePetSelectionAction: () => async () => {},
}));
vi.mock('@/components/pets/add/usePetSettingsOpeners', () => ({
  usePetSettingsOpeners: () => ({ pets: () => {}, features: () => {} }),
}));

let mockMcpServers: McpServerCatalogEntryV1[] = [];
let mockAgentDefinitions: AcpBackendDefinitionV1[] = [];
let mockProviderConnections: Array<{ source: { kind: 'contribution'; contributionKey: string } }> = [];

const { useMcpAdded, useAgentAdded, useProviderAdded } = await import('./storeAdded');
const { StorePetListingController } = await import('../StorePetListingController');

afterEach(() => {
  standardCleanup();
  petListingRenderCounter.count = 0;
  mockMcpServers = [];
  mockAgentDefinitions = [];
  mockProviderConnections = [];
});

describe('W27-F UI Store, Inventory & Embed cost contracts', () => {
  it('indexes MCP, Agent, and Provider installed membership in O(M + N) instead of O(N * M) scans/Zod parses', async () => {
    const installedCount = 25;
    const catalogCount = 50;

    let mcpOriginReads = 0;
    mockMcpServers = Array.from({ length: installedCount }, (_, i) => {
      const origin = {
        kind: 'registry' as const,
        provenance: { sourceId: 'src-mcp', itemId: `mcp-${i}`, format: 'happier-catalog' as const, sourceUrl: 'https://example.test', importedAt: 1 },
      };
      const entry = { id: `srv-${i}`, name: `mcp-${i}` } as unknown as McpServerCatalogEntryV1;
      Object.defineProperty(entry, 'origin', {
        enumerable: true,
        get() {
          mcpOriginReads += 1;
          return origin;
        },
      });
      return entry;
    });

    let agentOriginReads = 0;
    mockAgentDefinitions = Array.from({ length: installedCount }, (_, i) => {
      const origin = {
        kind: 'registry' as const,
        provenance: { sourceId: 'src-agent', itemId: `agent-${i}`, format: 'happier-catalog' as const, sourceUrl: 'https://example.test', importedAt: 1 },
      };
      const def = { id: `def-${i}`, name: `agent-${i}` } as unknown as AcpBackendDefinitionV1;
      Object.defineProperty(def, 'origin', {
        enumerable: true,
        get() {
          agentOriginReads += 1;
          return origin;
        },
      });
      return def;
    });

    mockProviderConnections = Array.from({ length: installedCount }, (_, i) => ({
      source: { kind: 'contribution' as const, contributionKey: `acme.provider/conn-${i}` },
    }));

    const canonSpy = vi.spyOn(contributionIdentity, 'canonicalizeProviderContributionKeyV1');
    const hook = await renderHook(() => ({
      mcpAdded: useMcpAdded(true),
      agentAdded: useAgentAdded(true),
      providerAdded: useProviderAdded(true),
    }));

    try {
      const { mcpAdded, agentAdded, providerAdded } = hook.getCurrent();
      for (let i = 0; i < catalogCount; i += 1) {
        expect(mcpAdded({ kind: 'mcpServer', sourceId: 'src-mcp', itemId: `mcp-${i}`, title: `MCP ${i}` })).toBe(i < installedCount);
        expect(agentAdded({ kind: 'agent', sourceId: 'src-agent', itemId: `agent-${i}`, title: `Agent ${i}` })).toBe(i < installedCount);
        expect(providerAdded(`acme.provider/conn-${i}`)).toBe(i < installedCount);
      }

      // O(M) indexing reads each installed entry's origin once (25), NOT N * M (1,250).
      expect(mcpOriginReads).toBeLessThanOrEqual(installedCount * 2);
      expect(agentOriginReads).toBeLessThanOrEqual(installedCount * 2);
      // O(M + N) canonicalizes each installed key once + each queried key once (75), NOT 2 * N * M (2,500+).
      expect(canonSpy.mock.calls.length).toBeLessThanOrEqual(installedCount + catalogCount + 5);
    } finally {
      await hook.unmount();
      canonSpy.mockRestore();
    }
  });

  it('resolves agent catalog entries once per presentInventoryRows call instead of once per agent row', () => {
    const scope = { serverId: 'srv_w27f', accountId: 'acct_w27f' };
    const spy = vi.spyOn(agentCatalogProjection, 'getResolvedAgentCatalogEntries');
    const rows: InstalledAgentRow[] = Array.from({ length: 20 }, (_, i) => ({
      kind: 'agent',
      subject: 'machineAgent',
      key: `agent:m-${i}`,
      scope,
      native: `agent-${i}`,
      machineIds: ['m1'],
    }));
    try {
      spy.mockClear();
      const map = presentInventoryRows(rows, { scope, machine: null, projectKey: null }, []);
      expect(map.size).toBe(20);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('places each Store Discover item once per projectStoreDiscover pass instead of rebuilding every item for jobs and categories separately', () => {
    let referenceReads = 0;
    const itemCount = 40;
    const items = Array.from({ length: itemCount }, (_, i) => {
      const ref = { type: 'registryItem' as const, kind: 'skill' as const, sourceId: 'src-1', itemId: `item-${i}` };
      const item = { id: `d-${i}`, title: `Item ${i}`, description: `Desc ${i}` };
      Object.defineProperty(item, 'reference', {
        enumerable: true,
        get() {
          referenceReads += 1;
          return ref;
        },
      });
      return item as unknown as MarketplaceCatalogDiscoveryV1['items'][number];
    });
    const discovery: MarketplaceCatalogDiscoveryV1 = {
      featured: { item: 'd-0', reason: 'Featured' },
      items,
      jobs: [{
        id: 'job-1',
        title: 'Job 1',
        description: 'Desc',
        glyph: 'spark',
        groups: [{ title: 'G1', items: items.slice(0, 10).map(item => item.id) }],
      }],
      categories: [{
        id: 'cat-1',
        title: 'Cat 1',
        items: items.slice(10).map(item => item.id),
      }],
    };
    const projected = projectStoreDiscover([{ sourceId: 'src-1', discovery }], []);
    expect(projected.featured?.item.id).toBe('d-0');
    expect(projected.jobs).toHaveLength(1);
    expect(projected.sections.length).toBeGreaterThan(0);
    // Each item's reference is accessed at most 3x during single placement (kind + JSON.stringify + object literal),
    // NOT 6x+ from duplicate placeAll() calls across jobs + categories + featured.
    expect(referenceReads).toBeLessThanOrEqual(itemCount * 3);
  });

  it('does not re-render StorePetListingController when unrelated accountPetsById entries change', async () => {
    const makePet = (id: string, sourceId: string, itemId: string) => ({
      accountPetId: id,
      origin: { kind: 'registry' as const, sourceId, itemId },
      manifest: { id, displayName: id },
    });

    await act(async () => {
      storage.setState({ accountPetsById: {} as never });
    });

    const screen = await renderScreen(
      <StorePetListingController reference={{ kind: 'registry', sourceId: 'src-pets', itemId: 'pet-target' }} size="page" removed={null} />,
    );
    try {
      expect(petListingRenderCounter.count).toBeGreaterThan(0);
      petListingRenderCounter.count = 0;

      // Mutate unrelated pets 8 times: must cause 0 re-renders of the opened target pet listing.
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          storage.setState({
            accountPetsById: {
              [`other-${i}`]: makePet(`other-${i}`, 'src-other', `other-pet-${i}`),
            } as never,
          });
        });
      }
      expect(petListingRenderCounter.count).toBe(0);

      // Adding the actual target pet must still update the listing.
      await act(async () => {
        storage.setState({
          accountPetsById: {
            'target-1': makePet('target-1', 'src-pets', 'pet-target'),
          } as never,
        });
      });
      expect(petListingRenderCounter.count).toBe(1);
    } finally {
      await screen.unmount();
      await act(async () => {
        storage.setState({ accountPetsById: {} as never });
      });
    }
  });

  it('skips Zod parsing in watchEmbedConfiguration for unrelated high-frequency ephemeral socket events', () => {
    let listener: ((value: unknown) => void) | null = null;
    const onMessageSpy = vi.spyOn(apiSocket, 'onMessage').mockImplementation((event, cb) => {
      if (event === 'ephemeral') listener = cb as (value: unknown) => void;
      return () => { listener = null; };
    });
    const parseSpy = vi.spyOn(ApiTokenEmbedConfigChangedV1Schema, 'safeParse');

    const detach = watchEmbedConfiguration({
      request: async () => new Response(null, { status: 200 }),
      parentOrigin: 'https://host.example',
      ancestorOrigins: [],
      isCurrent: () => false,
      onConfiguration: () => {},
    });

    try {
      expect(listener).not.toBeNull();
      parseSpy.mockClear();
      for (let i = 0; i < 40; i += 1) {
        listener!({ type: 'transcript-stream-segment-delta', sessionId: 's1', delta: `chunk-${i}` });
      }
      expect(parseSpy).toHaveBeenCalledTimes(0);

      // Genuine matching event still runs full schema validation.
      listener!({ type: 'api-token-embed-config-changed' });
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      detach();
      onMessageSpy.mockRestore();
      parseSpy.mockRestore();
    }
  });
});
