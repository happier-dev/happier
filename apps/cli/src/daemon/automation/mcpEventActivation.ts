import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import {
  createMcpClientSep3415Transport,
  type Sep3415ClientTransport,
  type Sep3415SubscriptionSpec,
} from '@/mcp/events/sep3415EventObserver';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

type DaemonMcpEventRegistry = Pick<
  ResolvedExecutablePluginRuntimeRegistry,
  'registerMcpEventTransport' | 'reconcileMcpEventSubscriptions' | 'getMcpEventOpenConnectionCount'
>;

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
 * Reconciles demand-driven MCP SEP-3415 subscriptions on the daemon.
 */
export function createDaemonMcpEventActivationOwner(
  options: DaemonMcpEventActivationOwnerOptions,
): DaemonMcpEventActivationOwner {
  const { connectServer, registry } = options;

  type ManagedServerConnection = {
    unregister: () => void;
    close: () => Promise<void>;
  };

  let hasDemand = false;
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
    hasDemand = enabledSpecs.length > 0;

    let connectionFailure: { cause: unknown } | undefined;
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
        const unregister = registry.registerMcpEventTransport(serverId, transport);
        managedConnections.set(serverId, { unregister, close });
      }
    }

    try {
      signal.throwIfAborted();
      await registry.reconcileMcpEventSubscriptions(enabledSpecs);
      if (connectionFailure) throw connectionFailure.cause;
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
