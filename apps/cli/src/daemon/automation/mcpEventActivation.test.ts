import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  MCP_EVENTS_EXTENSION_ID,
  McpEventsListRequestSchema,
  McpEventsPollRequestSchema,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import {
  createDaemonMcpEventActivationOwner,
  mcpServerAdvertisesEventsExtension,
} from './mcpEventActivation';

describe('createDaemonMcpEventActivationOwner (AUDIT-W8B-W3B)', () => {
  it('stays strictly demand-driven with 0 registry acquisitions, 0 connections, and 0 polls when 0 MCP event triggers exist', async () => {
    const acquireRegistryLease = vi.fn();
    const connectServer = vi.fn();
    const owner = createDaemonMcpEventActivationOwner({
      acquireRegistryLease,
      connectServer,
    });

    await owner.reconcileDemand([]);
    await owner.reconcileDemand([
      {
        subscriptionId: 'disabled-1',
        serverId: 'github-mcp',
        eventName: 'release.published',
        mode: 'poll',
        enabled: false,
      },
    ]);

    expect(acquireRegistryLease).not.toHaveBeenCalled();
    expect(connectServer).not.toHaveBeenCalled();
    expect(owner.getOpenConnectionCount()).toBe(0);
    expect(owner.getDemandedServerCount()).toBe(0);

    await owner.dispose();
  });

  it('activates connected MCP servers for catalog discovery and reconciles demand-driven subscriptions cleanly back to 0', async () => {
    let pollCalls = 0;
    const admitted: Array<{ eventId: string; subscriptionId: string }> = [];
    const cursors = new Map<string, string | null>();
    const server = new McpServer(
      { name: 'w8b-events-server', version: '1.0.0' },
      { capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } } },
    );
    server.server.setRequestHandler(McpEventsListRequestSchema, async () => ({
      events: [
        {
          name: 'issue.opened',
          description: 'Issue opened',
          delivery: ['poll'],
        },
      ],
    }));
    server.server.setRequestHandler(McpEventsPollRequestSchema, async () => {
      pollCalls += 1;
      return {
        events: pollCalls === 1
          ? [{
            eventId: 'evt-w8b-1',
            name: 'issue.opened',
            timestamp: '2026-12-10T16:00:00.000Z',
            data: { issueNumber: 42 },
            cursor: 'cur-w8b-1',
          }]
          : [],
        cursor: 'cur-w8b-1',
        hasMore: false,
        nextPollMs: 60_000,
      };
    });

    const registry = await resolveExecutablePluginRuntimeRegistry({
      contributes: createResolvedContributionRegistry({}),
      pluginIds: [],
      mcpEvents: {
        resolveTransport: () => null,
        checkpointStore: {
          loadCursor: async (id) => cursors.get(id) ?? null,
          saveCursor: async (id, cur) => { cursors.set(id, cur); },
        },
        admitOccurrence: async (occurrence) => {
          admitted.push({ eventId: occurrence.eventId, subscriptionId: occurrence.subscriptionId });
          return { kind: 'checkpointSafe' };
        },
      },
    });

    let releaseCount = 0;
    let clientClosed = 0;
    const owner = createDaemonMcpEventActivationOwner({
      acquireRegistryLease: async () => ({
        registry,
        release: () => { releaseCount += 1; },
      }),
      connectServer: async (serverId) => {
        if (serverId !== 'github-mcp') return null;
        const client = new Client({ name: 'daemon-demand-client', version: '1.0.0' });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await server.connect(a);
        await client.connect(b);
        return {
          client,
          close: async () => {
            clientClosed += 1;
            await client.close();
          },
        };
      },
    });

    try {
      // 1. Direct connected-server activation registers transport + discovers catalog
      const probeClient = new Client({ name: 'probe-client', version: '1.0.0' });
      const [pa, pb] = InMemoryTransport.createLinkedPair();
      const probeServer = new McpServer(
        { name: 'w8b-probe-server', version: '1.0.0' },
        { capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } } },
      );
      probeServer.server.setRequestHandler(McpEventsListRequestSchema, async () => ({
        events: [{ name: 'issue.opened', description: 'Issue opened', delivery: ['poll'] }],
      }));
      await probeServer.connect(pa);
      await probeClient.connect(pb);
      expect(mcpServerAdvertisesEventsExtension(probeClient)).toBe(true);
      const discovered = await owner.activateConnectedServer({
        serverId: 'probe-mcp',
        serverTitle: 'Probe MCP',
        client: probeClient,
      });
      expect(discovered.entries).toHaveLength(1);
      expect(registry.readMcpEventCatalog?.()).toHaveLength(1);
      discovered.unregister();
      await Promise.allSettled([probeClient.close(), probeServer.close()]);

      // 2. Demand-driven reconcile opens connection, observes event, persists checkpoint
      await owner.reconcileDemand([
        {
          subscriptionId: 'trig-w8b-1',
          serverId: 'github-mcp',
          eventName: 'issue.opened',
          mode: 'poll',
          enabled: true,
        },
      ]);
      await vi.waitFor(() => {
        expect(admitted).toEqual([{ eventId: 'evt-w8b-1', subscriptionId: 'trig-w8b-1' }]);
      });
      expect(cursors.get('trig-w8b-1')).toBe('cur-w8b-1');
      expect(owner.getOpenConnectionCount()).toBe(1);
      expect(owner.getDemandedServerCount()).toBe(1);

      // 3. Dropping demand to [] tears down subscription, closes client, and releases lease
      await owner.reconcileDemand([]);
      expect(owner.getOpenConnectionCount()).toBe(0);
      expect(owner.getDemandedServerCount()).toBe(0);
      expect(clientClosed).toBe(1);
      expect(releaseCount).toBe(2);
    } finally {
      await owner.dispose();
      await registry.dispose();
      await server.close().catch(() => undefined);
    }
  });
});
