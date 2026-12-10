import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AutomationEligibleEventCatalogEntryV1 } from '@happier-dev/protocol/daemon/automationEligibleEvents';
import { MCP_EVENTS_EXTENSION_ID } from '@happier-dev/protocol/mcp/protocol2026V1';

import {
  createMcpClientSep3415Transport,
  type Sep3415ClientTransport,
  type Sep3415SubscriptionSpec,
} from '@/mcp/events/sep3415EventObserver';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';

export type DaemonMcpEventRegistryHandle = Readonly<{
  registry: Pick<
    ResolvedExecutablePluginRuntimeRegistry,
    | 'registerMcpEventTransport'
    | 'discoverMcpEventCatalog'
    | 'readMcpEventCatalog'
    | 'reconcileMcpEventSubscriptions'
    | 'getMcpEventOpenConnectionCount'
  >;
  release: () => void;
}>;

export type DaemonMcpEventActivationOwnerOptions = Readonly<{
  acquireRegistryLease?: () => Promise<DaemonMcpEventRegistryHandle>;
  connectServer?: (serverId: string, signal?: AbortSignal) => Promise<Readonly<{
    client: Client;
    close?: () => Promise<void> | void;
  }> | null>;
}>;

export type DaemonMcpEventActivationOwner = Readonly<{
  /**
   * Registers an already-connected MCP SDK client on the active plugin runtime
   * registry and discovers its SEP-3415 event catalog into the canonical
   * `AutomationEligibleEventsCatalogV1`.
   */
  activateConnectedServer(params: Readonly<{
    serverId: string;
    serverTitle?: string;
    client: Client;
    signal?: AbortSignal;
  }>): Promise<Readonly<{
    entries: readonly AutomationEligibleEventCatalogEntryV1[];
    unregister: () => void;
  }>>;
  /**
   * Strictly demand-driven subscription reconciliation:
   * - 0 connections, 0 registry acquisitions, and 0 timers when 0 specs are active.
   * - Opens and registers transports only for demanded server IDs.
   * - Unregisters and closes daemon-opened clients when demand drops to 0.
   */
  reconcileDemand(
    specs: readonly Sep3415SubscriptionSpec[],
    signal?: AbortSignal,
  ): Promise<void>;
  getOpenConnectionCount(): number;
  getDemandedServerCount(): number;
  dispose(): Promise<void>;
}>;

/**
 * Returns true when an MCP server's negotiated capabilities advertise the
 * published SEP-3415 Events Beta extension (`io.modelcontextprotocol/events`).
 */
export function mcpServerAdvertisesEventsExtension(client: Pick<Client, 'getServerCapabilities'>): boolean {
  const caps = client.getServerCapabilities() as Record<string, unknown> | undefined;
  if (!caps || typeof caps !== 'object') return false;
  const experimental = caps.experimental as Record<string, unknown> | undefined;
  if (experimental && typeof experimental === 'object' && MCP_EVENTS_EXTENSION_ID in experimental) {
    return true;
  }
  const extensions = caps.extensions as Record<string, unknown> | undefined;
  if (extensions && typeof extensions === 'object' && MCP_EVENTS_EXTENSION_ID in extensions) {
    return true;
  }
  return 'events' in caps && Boolean(caps.events);
}

/**
 * Canonical daemon activation owner for MCP SEP-3415 event catalog discovery
 * and demand-driven subscription reconciliation.
 */
export function createDaemonMcpEventActivationOwner(
  options: DaemonMcpEventActivationOwnerOptions = {},
): DaemonMcpEventActivationOwner {
  const acquireLease = options.acquireRegistryLease ?? (async (): Promise<DaemonMcpEventRegistryHandle> => {
    const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
    return {
      registry: lease.registry,
      release: () => lease.release(),
    };
  });

  type ManagedServerConnection = {
    transport: Sep3415ClientTransport;
    unregister: () => void;
    close: () => Promise<void>;
  };

  let demandLease: DaemonMcpEventRegistryHandle | null = null;
  const managedConnections = new Map<string, ManagedServerConnection>();

  async function releaseConnection(serverId: string): Promise<void> {
    const conn = managedConnections.get(serverId);
    if (!conn) return;
    managedConnections.delete(serverId);
    conn.unregister();
    await conn.close().catch(() => undefined);
  }

  return Object.freeze({
    async activateConnectedServer(params) {
      const lease = await acquireLease();
      const transport = createMcpClientSep3415Transport(params.client);
      const unregisterTransport = lease.registry.registerMcpEventTransport?.(params.serverId, transport) ?? (() => {});
      let released = false;
      const unregister = () => {
        if (released) return;
        released = true;
        unregisterTransport();
        lease.release();
      };
      try {
        const entries = await lease.registry.discoverMcpEventCatalog?.({
          serverId: params.serverId,
          ...(params.serverTitle ? { serverTitle: params.serverTitle } : {}),
          ...(params.signal ? { signal: params.signal } : {}),
        }) ?? [];
        return { entries, unregister };
      } catch (error) {
        unregister();
        throw error;
      }
    },

    async reconcileDemand(specs, signal) {
      const enabledSpecs = specs.filter((spec) => spec.enabled !== false);
      // Fast path: strictly 0 registry acquisitions, 0 connections, 0 timers when idle.
      if (enabledSpecs.length === 0 && demandLease === null && managedConnections.size === 0) {
        return;
      }

      const demandedServerIds = new Set(enabledSpecs.map((spec) => spec.serverId));
      if (enabledSpecs.length > 0 && demandLease === null) {
        demandLease = await acquireLease();
      }
      const lease = demandLease;
      if (!lease) return;

      // Connect and register transports only for newly demanded servers.
      if (options.connectServer) {
        const connectServer = options.connectServer;
        const missingServerIds = [...demandedServerIds].filter((serverId) => !managedConnections.has(serverId));
        if (missingServerIds.length > 0) {
          const settled = await Promise.allSettled(
            missingServerIds.map(async (serverId) => ({
              serverId,
              connected: await connectServer(serverId, signal),
            })),
          );
          let firstError: unknown;
          let hasError = false;
          for (const outcome of settled) {
            if (outcome.status === 'rejected') {
              if (!hasError) {
                hasError = true;
                firstError = outcome.reason;
              }
              continue;
            }
            const { serverId, connected } = outcome.value;
            if (!connected || managedConnections.has(serverId)) continue;
            const transport = createMcpClientSep3415Transport(connected.client);
            const unregister = lease.registry.registerMcpEventTransport?.(serverId, transport) ?? (() => {});
            managedConnections.set(serverId, {
              transport,
              unregister,
              close: async () => {
                if (connected.close) {
                  await connected.close();
                } else {
                  await connected.client.close();
                }
              },
            });
          }
          if (hasError) throw firstError;
        }
      }

      await lease.registry.reconcileMcpEventSubscriptions?.(enabledSpecs);

      // Tear down any daemon-opened server connections that are no longer demanded.
      const staleServerIds = [...managedConnections.keys()].filter((id) => !demandedServerIds.has(id));
      await Promise.all(staleServerIds.map((id) => releaseConnection(id)));

      if (enabledSpecs.length === 0 && demandLease === lease) {
        demandLease = null;
        lease.release();
      }
    },

    getOpenConnectionCount(): number {
      return demandLease?.registry.getMcpEventOpenConnectionCount?.() ?? 0;
    },

    getDemandedServerCount(): number {
      return managedConnections.size;
    },

    async dispose(): Promise<void> {
      if (demandLease) {
        await demandLease.registry.reconcileMcpEventSubscriptions?.([]).catch(() => undefined);
      }
      await Promise.all([...managedConnections.keys()].map((id) => releaseConnection(id)));
      if (demandLease) {
        const lease = demandLease;
        demandLease = null;
        lease.release();
      }
    },
  });
}
