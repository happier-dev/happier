import type { McpPluginItemMetadataV1, McpPluginItemV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { parseMcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { TrackedSession } from '@/daemon/types';
import { readSessionAccountId } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { ResolvedSessionMcpServer } from '@/mcp/runtimeTypes';
import { registerSessionSpawnResourceCleanup, type SpawnResourceCleanupByKey } from '@/daemon/sessions/cleanupSessionResources';
import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import { RunnerPluginMcpResultSchema, type RunnerPluginMcpOperation, type RunnerPluginMcpResult } from '@/agent/runtime/session/process/runnerPluginMcpProtocol';
import { listUncheckedPluginNames } from '@/plugins/projection/registry/builtIn/locators';
import { isCurrentTrackedSession, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { logger } from '@/ui/logger';
import { runCleanupSteps } from '@/agent/runtime/cleanupBackendRunResources';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

type Disposable = Readonly<{ dispose(): void | Promise<void> }>;
type Context = Readonly<{
  sessionId: string;
  agentId: string;
  trackedSession?: TrackedSession;
  runtimeRegistryLease?: PluginRuntimeRegistryLease;
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>;

/** The daemon retains executable custody; runners receive data and an exact
 * preparation handle over the incumbent authenticated service channel. */
export function createDaemonRunnerPluginMcp(input: Readonly<{
  acquireRegistry(): Promise<PluginRuntimeRegistryLease>;
  /** Resolve private Session birth once at preparation, including cold recovery. */
  readAllowNativeAccountState(context: Context): Promise<boolean>;
  trackedSessions: TrackedSessionMap;
  spawnResourceCleanupByKey: SpawnResourceCleanupByKey;
  signal: AbortSignal;
}>) {
  const preparations = new Map<string, Readonly<{
    sessionId: string;
    tracked: TrackedSession;
    directory: string;
    allowNativeAccountState: boolean;
    lease: PluginRuntimeRegistryLease;
    lifetime: AbortController;
    attachments: Disposable[];
    items: { value: readonly McpPluginItemV1[] };
    pending: { value: Promise<unknown> | null };
    dispose(): Promise<void>;
  }>>();
  const unavailable = () => new PluginError({ code: 'plugin_mcp_preparation_unavailable', message: 'Plugin MCP preparation is unavailable' });
  const reportCleanupFailure = (error: unknown) => {
    logger.warn('[MCP] Plugin MCP cleanup failed', readUnexpectedActionErrorDiagnosticV1(error));
  };
  const active = async (context: Context) => {
    context.signal?.throwIfAborted();
    input.signal.throwIfAborted();
    const tracked = context.trackedSession;
    if (!tracked || !await context.isCurrent()) throw unavailable();
    context.signal?.throwIfAborted();
    if (tracked.happySessionId !== context.sessionId || tracked.reportMarkerCustody?.retiring
      || tracked.stopRequestedAtMs !== undefined || !isCurrentTrackedSession(input.trackedSessions, tracked)) throw unavailable();
    return tracked;
  };
  return {
    readPreparedOAuthRemote(preparationId: string, tracked: TrackedSession, serverId: string) {
      const preparation = preparations.get(preparationId);
      if (!preparation || preparation.tracked !== tracked || preparation.lifetime.signal.aborted) return undefined;
      const remote = preparation.items.value.find(item => item.itemId === serverId)?.config.remote;
      if (remote?.auth?.kind !== 'oauth') return undefined;
      return { url: remote.url, auth: remote.auth } satisfies McpPluginItemMetadataV1['remote'];
    },
    async dispatch(operation: RunnerPluginMcpOperation, context: Context): Promise<RunnerPluginMcpResult> {
      if (operation.kind === 'mcp.plugin.close') {
        const preparation = preparations.get(operation.preparationId);
        if (preparation && (preparation.sessionId !== context.sessionId || preparation.tracked !== context.trackedSession)) throw unavailable();
        await preparation?.dispose();
        return { kind: 'mcp.plugin.closed' };
      }
      const tracked = await active(context);
      if (operation.kind === 'mcp.secret.acquire') {
        // Another person's Session never signs in to the vault as this computer's owner.
        if (!await input.readAllowNativeAccountState(context)) return { kind: 'mcp.secret.acquired',
          acquisition: { ok: false, code: 'source_unavailable', repair: 'configure' } };
        const lease = context.runtimeRegistryLease ?? await input.acquireRegistry();
        try {
          const acquisition = await lease.registry.secretSources?.acquire(operation.source, {
            signal: context.signal ? AbortSignal.any([context.signal, input.signal]) : input.signal })
            ?? { ok: false as const, code: 'source_unavailable' as const, repair: 'configure' as const };
          return { kind: 'mcp.secret.acquired', acquisition };
        } finally {
          // A runtime that fails to retire never replaces what the vault answered.
          if (!context.runtimeRegistryLease) await lease.release().catch(() => logger.warn('[MCP] Failed to release the secret source registry lease'));
        }
      }
      if (operation.kind === 'mcp.plugin.prepare') {
        if (preparations.has(operation.preparationId)) throw unavailable();
        const ownsLease = !context.runtimeRegistryLease;
        const [allowResult, leaseResult] = await Promise.allSettled([
          input.readAllowNativeAccountState(context),
          context.runtimeRegistryLease ? Promise.resolve(context.runtimeRegistryLease) : input.acquireRegistry(),
        ]);
        if (allowResult.status === 'rejected') {
          if (ownsLease && leaseResult.status === 'fulfilled') {
            await runCleanupSteps([() => leaseResult.value.release()]).catch(reportCleanupFailure);
          }
          throw allowResult.reason;
        }
        if (leaseResult.status === 'rejected') throw leaseResult.reason;
        const allowNativeAccountState = allowResult.value;
        const lease = leaseResult.value;
        const lifetime = new AbortController();
        const attachments: Disposable[] = [];
        const pending: { value: Promise<unknown> | null } = { value: null };
        let unregister: (() => void) | null = null;
        let disposePromise: Promise<void> | null = null;
        const dispose = () => {
          disposePromise ??= runCleanupSteps([
            () => lifetime.abort(),
            // Join activation/connect before collecting any late attachments.
            async () => { await pending.value?.catch(() => undefined); },
            () => runCleanupSteps(attachments.map(attachment => () => attachment.dispose())),
            () => lease.release(),
            () => unregister?.(),
            () => { preparations.delete(operation.preparationId); },
          ]);
          return disposePromise;
        };
        const items: { value: readonly McpPluginItemV1[] } = { value: [] };
        const preparation = { sessionId: context.sessionId, tracked, directory: operation.directory, allowNativeAccountState, lease, lifetime, attachments, items, pending, dispose };
        preparations.set(operation.preparationId, preparation);
        try {
          await active(context);
          unregister = registerSessionSpawnResourceCleanup({ trackingKey: tracked.trackingKey, spawnResourceCleanupByKey: input.spawnResourceCleanupByKey,
            label: operation.kind,
            isCurrentOwner: () => isCurrentTrackedSession(input.trackedSessions, tracked) && !tracked.reportMarkerCustody?.retiring,
            cleanup: () => dispose().catch(reportCleanupFailure) });
          if (!unregister || !lease.registry.projectMcpServerItems) throw unavailable();
          const projectItems = lease.registry.projectMcpServerItems;
          const projecting = (async () => {
            const items = await projectItems({ v: 1, servers: [], ...operation.catalog }, tracked.pluginProjectRefusals);
            const uncheckedPluginNames = listUncheckedPluginNames(lease.registry.contributes);
            return { items, ...(uncheckedPluginNames.length ? { uncheckedPluginNames } : {}) };
          })();
          pending.value = projecting;
          const projected = await projecting.finally(() => { pending.value = null; });
          await active(context);
          lifetime.signal.throwIfAborted();
          const result = RunnerPluginMcpResultSchema.parse({ kind: 'mcp.plugin.prepared', ...projected });
          items.value = projected.items;
          return result;
        } catch (error) {
          await dispose().catch(reportCleanupFailure);
          throw error;
        }
      }
      const preparation = preparations.get(operation.preparationId);
      if (!preparation || preparation.tracked !== tracked || preparation.sessionId !== context.sessionId) throw unavailable();
      // The HTTP request ends after delivery. It cannot own the published MCP
      // endpoint, whose lifetime is the preparation/Session. Cancellation while
      // constructing still retires this preparation before returning a result.
      const signal = AbortSignal.any([preparation.lifetime.signal, input.signal]);
      const onRequestAbort = () => preparation.lifetime.abort();
      context.signal?.addEventListener('abort', onRequestAbort, { once: true });
      try {
        if (operation.kind === 'mcp.plugin.discover') {
          // The plugin registry executes in the daemon process. The native
          // worker has no plugin discovery operation, so it cannot read a
          // requester's HOME. Never substitute daemon ambient config.
          if (!preparation.allowNativeAccountState) return {
            kind: 'mcp.plugin.discovered', detectedServers: [],
            unavailableReason: 'requester_native_discovery_unavailable',
          };
          const discovering = detectProviderMcpServers({ directory: preparation.directory, providers: [context.agentId],
            sessionId: context.sessionId, signal, runtimeRegistry: preparation.lease.registry });
          preparation.pending.value = discovering;
          const detected = await discovering.finally(() => { preparation.pending.value = null; });
          await active(context);
          signal.throwIfAborted();
          return RunnerPluginMcpResultSchema.parse({ kind: 'mcp.plugin.discovered', detectedServers: detected.servers });
        }
        if (!preparation.lease.registry.materializePluginMcpServers) throw unavailable();
        const projectRefusals = tracked.pluginProjectRefusals;
        const admitted = projectRefusals?.size ? operation.servers.filter(server => {
          const ref = parseMcpPluginItemIdV1(server.id);
          return !ref || !projectRefusals.has(ref.pluginId);
        }) : operation.servers;
        const materializing = preparation.lease.registry.materializePluginMcpServers({
          scope: { kind: 'session', sessionId: context.sessionId }, directory: preparation.directory, signal,
          requesterAccountId: readSessionAccountId(tracked),
          servers: admitted.map(server => ({ ...server, scope: { sessionId: context.sessionId, directory: preparation.directory } })),
          addDisposable: attachment => preparation.attachments.push(attachment),
        });
        preparation.pending.value = materializing;
        const servers = await materializing.finally(() => { preparation.pending.value = null; });
        await active(context);
        signal.throwIfAborted();
        return RunnerPluginMcpResultSchema.parse({ kind: 'mcp.plugin.materialized',
          servers: servers.map(({ id, name, title, transport }: ResolvedSessionMcpServer) => ({ id, name, title, transport })) });
      } catch (error) {
        await preparation.dispose().catch(reportCleanupFailure);
        throw error;
      }
      finally { context.signal?.removeEventListener('abort', onRequestAbort); }
    },
    async dispose() {
      const results = await Promise.allSettled([...preparations.values()].map(preparation => preparation.dispose()));
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'Plugin MCP preparation cleanup failed');
    },
  };
}
