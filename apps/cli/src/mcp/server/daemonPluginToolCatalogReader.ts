import { isDeepStrictEqual } from 'node:util';
import { readDaemonPluginCatalog } from '@/daemon/controlClient';
import { DaemonPluginCatalogProjectionSchema, type DaemonPluginCatalogProjection } from '@/plugins/daemon/catalogProjection';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { DaemonPluginToolCatalogUnavailableError } from '../pluginToolCatalogError';

export type DaemonPluginToolCatalogRead = ((signal?: AbortSignal) => Promise<readonly ProjectedPluginToolCatalogEntry[]>) & Readonly<{
    subscribeChanges?: (listener: () => void) => () => void;
}>;

/** Read the daemon's raw projection before applying any MCP surface or turn policy. */
export function createDaemonPluginToolCatalogReader(params: Readonly<{
    subscribeChanges?: (listener: (projection: DaemonPluginCatalogProjection) => void) => (() => void) | undefined;
    getConnectionEpoch?: () => number | undefined;
    isSignalReady?: () => boolean | undefined;
    getLifetimeSignal: () => AbortSignal | null | undefined;
}>) {
    let latestProjection: DaemonPluginCatalogProjection | undefined;
    let catalog: Readonly<{ tools: readonly ProjectedPluginToolCatalogEntry[];
        projection: DaemonPluginCatalogProjection | undefined; connectionEpoch: number | undefined; signalReady: boolean }> | undefined;
    let readingCatalog: Promise<void> | undefined;
    let unsubscribe: (() => void) | undefined;
    let lifetime: AbortSignal | null | undefined;
    let disposed = false;
    const listeners = new Set<() => void>();
    const dispose = () => {
        disposed = true;
        listeners.clear();
        unsubscribe?.();
        lifetime?.removeEventListener('abort', dispose);
    };
    const subscribe = () => {
        if (unsubscribe || disposed) return;
        unsubscribe = params.subscribeChanges?.(projection => {
            if (latestProjection?.runtimeId === projection.runtimeId
                && latestProjection.contributionRegistryProjectionRevision >= projection.contributionRegistryProjectionRevision) return;
            latestProjection = projection;
            for (const listener of listeners) listener();
        });
        // Native handlers are registered before their runtime exists. Bind its
        // existing lifetime at first use, not during that earlier registration.
        lifetime = params.getLifetimeSignal();
        if (lifetime?.aborted) dispose();
        else lifetime?.addEventListener('abort', dispose, { once: true });
    };
    const canRetainCatalog = () => !disposed && Boolean(unsubscribe && params.getConnectionEpoch);
    const isCatalogCurrent = () => catalog?.projection !== undefined && canRetainCatalog()
        && catalog.signalReady && params.isSignalReady?.() === true
        && catalog.connectionEpoch === params.getConnectionEpoch?.()
        && (catalog.projection === latestProjection || isDeepStrictEqual(catalog.projection, latestProjection));
    const awaitCatalogRead = (pending: Promise<void>, signal?: AbortSignal) => {
        if (!signal) return pending;
        return new Promise<void>((resolve, reject) => {
            const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
            signal.addEventListener('abort', abort, { once: true });
            void pending.then(
                () => { signal.removeEventListener('abort', abort); resolve(); },
                (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); },
            );
            if (signal.aborted) abort();
        });
    };
    const read = async (signal?: AbortSignal): Promise<readonly ProjectedPluginToolCatalogEntry[]> => {
        signal?.throwIfAborted();
        subscribe();
        lifetime?.throwIfAborted();
        while (!isCatalogCurrent()) {
            signal?.throwIfAborted();
            if (!readingCatalog) {
                const hintAtStart = latestProjection;
                const connectionEpoch = params.getConnectionEpoch?.();
                const signalReady = params.isSignalReady?.() === true;
                // Catalog work is shared by concurrent RPC callers. Only the
                // containing lifetime can cancel its producer. A cancelled turn must not
                // retire discovery or another caller's shared catalog work;
                // each request's signal cancels that request's wait below.
                const producerSignal = params.getLifetimeSignal() ?? undefined;
                readingCatalog = (async () => {
                    const response = await readDaemonPluginCatalog({ selection: 'tools', ...(producerSignal ? { signal: producerSignal } : {}) }).catch(() => ({ kind: 'unavailable' as const }));
                    if (response.kind !== 'available') throw new DaemonPluginToolCatalogUnavailableError();
                    const parsed = DaemonPluginCatalogProjectionSchema.safeParse(response.projection);
                    const projection = parsed.success ? parsed.data : undefined;
                    catalog = { tools: response.tools, projection, connectionEpoch, signalReady };
                    // A read supersedes a hint observed before it, not one that
                    // arrived while it was pending. The latter needs a fresh read.
                    if (latestProjection === hintAtStart || projection?.runtimeId === latestProjection?.runtimeId
                        && projection !== undefined && latestProjection !== undefined
                        && projection.contributionRegistryProjectionRevision >= latestProjection.contributionRegistryProjectionRevision) {
                        latestProjection = projection;
                    }
                })().finally(() => { readingCatalog = undefined; });
            }
            await awaitCatalogRead(readingCatalog, signal);
            signal?.throwIfAborted();
            lifetime?.throwIfAborted();
            // Incumbent daemons without this signal contract retain the original
            // per-request freshness behavior. No guessed revision or TTL.
            if (!canRetainCatalog() || !catalog?.projection || !catalog.signalReady) break;
        }
        if (!catalog) throw new DaemonPluginToolCatalogUnavailableError();
        return catalog.tools;
    };
    // The function is forwarded by Session and child-context projections; its
    // publisher must travel with that existing canonical read owner.
    const publishedRead: DaemonPluginToolCatalogRead = Object.assign(read, {
        subscribeChanges(listener: () => void) {
            subscribe();
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    });
    return { read: publishedRead, dispose };
}
