import type { Client } from "@/mcp/sdk/client";
import {
  createMcpClientSep3415Transport,
  type Sep3415ClientTransport,
  type Sep3415SubscriptionSpec,
} from '@/mcp/events/sep3415EventObserver';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { MCP_EVENT_SOURCE_UNAVAILABLE } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

type DaemonMcpEventRegistry = Required<Pick<
  ResolvedExecutablePluginRuntimeRegistry,
  'registerMcpEventTransport' | 'reconcileMcpEventSubscriptions' | 'getMcpEventOpenConnectionCount'
>>;

export type DaemonMcpEventActivationOwnerOptions = Readonly<{
  registry: DaemonMcpEventRegistry;
  connectServer: (serverId: string, signal?: AbortSignal) => Promise<Readonly<{
    client: Client;
    transport?: Sep3415ClientTransport;
    close?: () => Promise<void> | void;
  }> | null>;
}>;

export type DaemonMcpEventActivationOwner = Readonly<{
  /**
   * Strictly demand-driven subscription reconciliation:
   * - 0 connections and 0 timers when 0 specs are active.
   * - Registers a transport only for demanded server IDs; the observer's first request opens its connection,
   *   and the observer's own retry opens it again after a failure.
   * - Unregisters and closes daemon-opened clients when demand drops to 0.
   */
  reconcileDemand(
    specs: readonly Sep3415SubscriptionSpec[],
    signal?: AbortSignal,
  ): Promise<void>;
  /** Whether the server's connection has been opened. */
  hasConnection(serverId: string): boolean;
  getOpenConnectionCount(): number;
  getDemandedServerCount(): number;
  dispose(): Promise<void>;
}>;

/**
 * Reconciles demand-driven MCP SEP-3415 subscriptions on the daemon.
 */
export function createDaemonMcpEventActivationOwner(
  options: DaemonMcpEventActivationOwnerOptions,
): DaemonMcpEventActivationOwner {
  const { connectServer, registry } = options;

  type ServerConnection = NonNullable<Awaited<ReturnType<DaemonMcpEventActivationOwnerOptions['connectServer']>>>;
  type ManagedServerConnection = {
    isOpen: () => boolean;
    close: () => Promise<void>;
  };

  let hasDemand = false;
  const managedConnections = new Map<string, ManagedServerConnection>();
  const retirement = new AbortController();
  let pendingDemand: Promise<void> | null = null;

  function manageServer(serverId: string, demandSignal: AbortSignal): ManagedServerConnection {
    const released = new AbortController();
    const signal = AbortSignal.any([demandSignal, released.signal]);
    const listListeners = new Set<() => void>();
    let open: Sep3415ClientTransport | undefined;
    let pending: Promise<Sep3415ClientTransport> | undefined;
    let closeConnection: (() => Promise<void> | void) | undefined;

    let stopWatchingList: (() => void) | undefined;

    function watchList(): void {
      if (listListeners.size === 0) return;
      stopWatchingList ??= open?.onListChanged?.(() => { for (const listener of [...listListeners]) listener(); });
    }

    async function connect(): Promise<Sep3415ClientTransport> {
      signal.throwIfAborted();
      const connected: ServerConnection | null = await connectServer(serverId, signal);
      if (!connected) throw new Error(MCP_EVENT_SOURCE_UNAVAILABLE);
      const close = () => connected.close ? connected.close() : connected.client.close();
      if (signal.aborted) {
        await close();
        throw signal.reason;
      }
      closeConnection = close;
      open = connected.transport ?? createMcpClientSep3415Transport(connected.client);
      watchList();
      return open;
    }
    /** Every trigger of the server shares one attempt; the next one after a failure starts anew. */
    const use = (requestSignal?: AbortSignal): Promise<Sep3415ClientTransport> => {
      if (open) return Promise.resolve(open);
      pending ??= connect().finally(() => { pending = undefined; });
      return raceWithAbort(pending, requestSignal);
    };
    const unregister = registry.registerMcpEventTransport(serverId, {
      listEvents: async (params, requestSignal) => (await use(requestSignal)).listEvents(params, requestSignal),
      pollEvents: async (params, requestSignal) => (await use(requestSignal)).pollEvents(params, requestSignal),
      async openEventStream(params, handlers, requestSignal) {
        const transport = await use(requestSignal);
        if (!transport.openEventStream) throw new Error(MCP_EVENT_SOURCE_UNAVAILABLE);
        return await transport.openEventStream(params, handlers, requestSignal);
      },
      onListChanged(listener) {
        listListeners.add(listener);
        watchList();
        return () => {
          listListeners.delete(listener);
          if (listListeners.size > 0) return;
          stopWatchingList?.();
          stopWatchingList = undefined;
        };
      },
      publishCatalogObservation: async (events, requestSignal) => open?.publishCatalogObservation?.(events, requestSignal),
    });
    return {
      isOpen: () => open !== undefined,
      async close() {
        released.abort();
        unregister();
        await pending?.catch(() => undefined);
        await closeConnection?.();
      },
    };
  }

  async function releaseConnection(serverId: string): Promise<void> {
    const conn = managedConnections.get(serverId);
    if (!conn) return;
    managedConnections.delete(serverId);
    await conn.close().catch(() => undefined);
  }

  async function reconcile(enabledSpecs: readonly Sep3415SubscriptionSpec[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const demandedServerIds = new Set(enabledSpecs.map((spec) => spec.serverId));
    hasDemand = enabledSpecs.length > 0;

    for (const serverId of demandedServerIds) {
      if (!managedConnections.has(serverId)) managedConnections.set(serverId, manageServer(serverId, signal));
    }

    try {
      await registry.reconcileMcpEventSubscriptions(enabledSpecs);
    } finally {
      const staleServerIds = [...managedConnections.keys()].filter((id) => !demandedServerIds.has(id));
      await Promise.all(staleServerIds.map((id) => releaseConnection(id)));
    }
  }

  return Object.freeze({
    async reconcileDemand(specs, signal) {
      const enabledSpecs = specs.filter((spec) => spec.enabled !== false);
      // Activation and stored-definition invalidation can reconcile together.
      if (retirement.signal.aborted || (enabledSpecs.length === 0 && !hasDemand && !pendingDemand)) return;
      const reconciliationSignal = signal ? AbortSignal.any([signal, retirement.signal]) : retirement.signal;
      const reconcileNext = () => reconcile(enabledSpecs, reconciliationSignal);
      const work = (pendingDemand?.then(reconcileNext, reconcileNext) ?? reconcileNext()).finally(() => {
        if (pendingDemand === work) pendingDemand = null;
      });
      pendingDemand = work;
      await work;
    },

    hasConnection(serverId) {
      return managedConnections.get(serverId)?.isOpen() === true;
    },

    getOpenConnectionCount(): number {
      return registry.getMcpEventOpenConnectionCount();
    },

    getDemandedServerCount(): number {
      return managedConnections.size;
    },

    async dispose(): Promise<void> {
      retirement.abort();
      await pendingDemand?.catch(() => undefined);
      if (hasDemand) {
        hasDemand = false;
        await registry.reconcileMcpEventSubscriptions([]).catch(() => undefined);
      }
      await Promise.all([...managedConnections.keys()].map((id) => releaseConnection(id)));
    },
  });
}
