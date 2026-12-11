import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AutomationEligibleEventCatalogEntryV1 } from '@happier-dev/protocol/daemon/automationEligibleEvents';

import {
  createMcpClientSep3415Transport,
  type Sep3415ClientTransport,
  type Sep3415SubscriptionSpec,
} from '@/mcp/events/sep3415EventObserver';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';

export { mcpServerAdvertisesEventsExtension } from '@/mcp/events/sep3415EventObserver';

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
    transport?: Sep3415ClientTransport;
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
    transport?: Sep3415ClientTransport;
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
    unregister: () => void;
    close: () => Promise<void>;
  };

  let demandLease: DaemonMcpEventRegistryHandle | null = null;
  const managedConnections = new Map<string, ManagedServerConnection>();
  const retirement = new AbortController();
  let pendingDemand: Promise<void> | null = null;

  async function releaseConnection(serverId: string): Promise<void> {
    const conn = managedConnections.get(serverId);
    if (!conn) return;
    managedConnections.delete(serverId);
    conn.unregister();
    await conn.close().catch(() => undefined);
  }

  async function reconcile(enabledSpecs: readonly Sep3415SubscriptionSpec[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const demandedServerIds = new Set(enabledSpecs.map((spec) => spec.serverId));
    if (enabledSpecs.length > 0 && demandLease === null) {
      demandLease = await acquireLease();
    }
    const lease = demandLease;
    if (!lease) return;

    let connectionFailure: { cause: unknown } | undefined;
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
        for (const outcome of settled) {
          if (outcome.status === 'rejected') {
            connectionFailure ??= { cause: outcome.reason };
            continue;
          }
          const { serverId, connected } = outcome.value;
          if (!connected) continue;
          const close = async () => {
            if (connected.close) await connected.close();
            else await connected.client.close();
          };
          if (signal.aborted) {
            await close().catch(() => undefined);
            continue;
          }
          const transport = connected.transport ?? createMcpClientSep3415Transport(connected.client);
          const unregister = lease.registry.registerMcpEventTransport?.(serverId, transport) ?? (() => {});
          managedConnections.set(serverId, { unregister, close });
        }
      }
    }

    try {
      signal.throwIfAborted();
      await lease.registry.reconcileMcpEventSubscriptions?.(enabledSpecs);
      if (connectionFailure) throw connectionFailure.cause;
    } finally {
      const staleServerIds = [...managedConnections.keys()].filter((id) => !demandedServerIds.has(id));
      await Promise.all(staleServerIds.map((id) => releaseConnection(id)));
      if (enabledSpecs.length === 0) {
        demandLease = null;
        lease.release();
      }
    }
  }

  return Object.freeze({
    async activateConnectedServer(params) {
      const lease = await acquireLease();
      const transport = params.transport ?? createMcpClientSep3415Transport(params.client);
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
      // Activation and stored-definition invalidation can reconcile together.
      if (retirement.signal.aborted || (enabledSpecs.length === 0 && !demandLease && !pendingDemand)) return;
      const reconciliationSignal = signal ? AbortSignal.any([signal, retirement.signal]) : retirement.signal;
      const reconcileNext = () => reconcile(enabledSpecs, reconciliationSignal);
      const work = (pendingDemand?.then(reconcileNext, reconcileNext) ?? reconcileNext()).finally(() => {
        if (pendingDemand === work) pendingDemand = null;
      });
      pendingDemand = work;
      await work;
    },

    getOpenConnectionCount(): number {
      return demandLease?.registry.getMcpEventOpenConnectionCount?.() ?? 0;
    },

    getDemandedServerCount(): number {
      return managedConnections.size;
    },

    async dispose(): Promise<void> {
      retirement.abort();
      await pendingDemand?.catch(() => undefined);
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
