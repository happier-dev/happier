import { basename, relative, sep } from 'node:path';
import { currentWorkspaceSource, runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { runWithScmCommandOperation } from '@/scm/commandOperation';
import type { ScmBackendRegistry } from '@/scm/registry';
import { resolveScmSelectionOutcome } from '@/scm/resolveScmSelection';
import { runWithScmBackendRegistryLease } from '@/scm/scmBackendCatalog';

import type { ScmWorkspaceWatchUnavailable } from '@happier-dev/protocol/scm';
export type { ScmWorkspaceWatchUnavailable } from '@happier-dev/protocol/scm';

export type StartScmWorkspaceWatchOptions = Readonly<{
    /** The admitted request's source; the watch outlives that request's async context. */
    source?: WorkspaceSource;
    directory: string;
    registry?: ScmBackendRegistry;
    onChange: () => void;
    onUnavailable: (reason: ScmWorkspaceWatchUnavailable) => void;
    onReady?: () => void;
}>;

function failure(code: string, message: string): Error {
    return Object.assign(new Error(message), { code });
}

type WatchedInputKind = 'config' | 'ignore' | 'status';

/** One observation lifetime. Demand and sharing belong to the daemon's subscription owner. */
export function startScmWorkspaceWatch(options: StartScmWorkspaceWatchOptions): () => void {
    const source = options.source ?? currentWorkspaceSource();
    let active = true;
    let disposeTree: () => void = () => undefined;
    const metadata = new Map<string, Readonly<{ kind: WatchedInputKind; stop: () => void }>>();
    const lifetimeController = new AbortController();
    let finish: () => void = () => undefined;
    const lifetime = new Promise<void>(resolve => { finish = resolve; });
    const dispose = () => {
        if (!active) return;
        active = false;
        lifetimeController.abort();
        disposeTree();
        for (const entry of metadata.values()) entry.stop();
        metadata.clear();
        finish();
    };
    const unavailable = (error: unknown) => {
        if (!active) return;
        const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
            ? error.code : typeof error === 'object' && error !== null && 'errorCode' in error && typeof error.errorCode === 'string'
                ? error.errorCode : 'WATCH_UNAVAILABLE';
        const message = error instanceof Error ? error.message : 'Native workspace observation is unavailable.';
        dispose();
        options.onUnavailable({ code, message });
    };

    // Later refreshes run from watcher callbacks; keep them on the watch's source.
    void runWithScmCommandOperation(lifetimeController.signal, () => runWithWorkspaceSource(source,
        () => runWithScmBackendRegistryLease(options.registry, async registry => {
        const requestedDirectory = await source.realpath(options.directory);
        if (!active) return;
        const outcome = await resolveScmSelectionOutcome({ cwd: requestedDirectory, workingDirectory: requestedDirectory, registry });
        if (!active) return;
        if (outcome.kind === 'undetermined') throw outcome.error;
        if (outcome.kind === 'not_a_repository') throw failure('NOT_REPOSITORY', 'Workspace observation requires a source-control repository.');
        const { context, selection } = outcome;
        const integration = selection.backend.workspaceIntegration;
        if (!selection.backend.ignoredPaths || !integration?.watchInputs) {
            throw failure('FEATURE_UNSUPPORTED', 'This source-control backend does not support workspace observation.');
        }
        const directory = requestedDirectory;
        let ignored: ReadonlySet<string> = new Set();
        let watchedIgnored = ignored;
        let workspaceFileNames = new Set<string>();
        const relativePath = (path: string) => relative(directory, path).split(sep).join('/');
        const isIgnored = (path: string) => {
            let candidate = relativePath(path);
            if (integration.isAdministrativeWorkspacePath?.({ relativePath: candidate })) return true;
            while (candidate) {
                if (ignored.has(candidate)) return true;
                const separator = candidate.lastIndexOf('/');
                if (separator < 0) break;
                candidate = candidate.slice(0, separator);
            }
            return false;
        };
        const readIgnored = async () => {
            // Reuse the backend selected for this watch lifetime instead of re-running
            // full repository detection across all SCM backends on every metadata or directory event.
            const result = await runWithWorkspaceSource(source, () => runWithScmCommandOperation(
                lifetimeController.signal,
                () => selection.backend.ignoredPaths!({
                    context: { ...context, signal: lifetimeController.signal },
                    request: { cwd: directory },
                    signal: lifetimeController.signal,
                }),
            ));
            if (!active) return;
            if (!result.success || !result.paths) {
                throw failure('COMMAND_FAILED', 'Source-control ignore rules are unavailable.');
            }
            const next = new Set(result.paths.map(path => path.replaceAll('\\', '/').replace(/\/+$/u, '')));
            const changed = next.size !== ignored.size || [...next].some(path => !ignored.has(path));
            if (changed) ignored = next;
        };
        let refreshInFlight = false;
        let refreshPending = false;
        let reconcileMetadataPending = false;
        const sourceChanged = (path?: string) => {
            if (!active) return;
            if (path && workspaceFileNames.has(basename(path))) {
                scheduleRefresh(true);
            } else if (!path || !isIgnored(path)) options.onChange();
        };
        const replaceTree = async () => {
            if (!active) return;
            disposeTree();
            watchedIgnored = ignored;
            const ready = new Promise<void>(resolveReady => {
                disposeTree = source.watchTree([{
                    directory,
                    ...(process.platform === 'darwin' || process.platform === 'win32' ? {} : {
                        shouldWatchDirectory: path => !isIgnored(path),
                    }),
                    onBeforeDirectoryChange: async (changedPath) => {
                        if (changedPath && isIgnored(changedPath)) return;
                        await readIgnored();
                    },
                    onStructuralChange: sourceChanged,
                    onFileChange: sourceChanged,
                }], { onReady: resolveReady, onUnavailable: unavailable });
            });
            await Promise.race([ready, lifetime]);
        };
        const reconcileMetadata = async () => {
            const inputs = await runWithWorkspaceSource(source, () => integration.watchInputs!({ context }));
            if (!active) return;
            workspaceFileNames = new Set(inputs.workspaceFileNames);
            const desired = new Map<string, WatchedInputKind>();
            for (const path of inputs.statusPaths ?? []) desired.set(path, 'status');
            for (const path of inputs.ignorePaths ?? []) desired.set(path, 'ignore');
            for (const path of inputs.paths) desired.set(path, 'config');
            for (const [path, entry] of metadata) {
                if (desired.get(path) !== entry.kind) {
                    metadata.delete(path);
                    entry.stop();
                }
            }
            const attachments: Promise<void>[] = [];
            for (const [path, kind] of desired) {
                if (!active) return;
                if (metadata.has(path)) continue;
                const onFileChange = kind === 'status'
                    ? () => { if (active) options.onChange(); }
                    : kind === 'ignore'
                        ? () => { scheduleRefresh(false); }
                        : () => { scheduleRefresh(true); };
                const attached = new Promise<void>(resolveAttached => {
                    const stop = source.watchFile(path, onFileChange, {
                        emitInitial: false,
                        recovery: 'events',
                        onWatcherAttached: resolveAttached,
                        onWatcherUnavailable: unavailable,
                    });
                    metadata.set(path, { kind, stop });
                });
                attachments.push(attached);
            }
            await Promise.race([Promise.all(attachments), lifetime]);
        };
        function scheduleRefresh(reconcileMetadataNeeded: boolean) {
            if (!active) return;
            if (reconcileMetadataNeeded) reconcileMetadataPending = true;
            if (refreshInFlight) {
                refreshPending = true;
                return;
            }
            refreshInFlight = true;
            void (async () => {
                try {
                    do {
                        refreshPending = false;
                        const shouldReconcileMetadata = reconcileMetadataPending;
                        reconcileMetadataPending = false;
                        await readIgnored();
                        if (!active) return;
                        if (shouldReconcileMetadata) {
                            await reconcileMetadata();
                            if (!active) return;
                        }
                        if (ignored !== watchedIgnored) await replaceTree();
                        if (active) options.onChange();
                    } while (active && (refreshPending || reconcileMetadataPending));
                } catch (error) {
                    unavailable(error);
                } finally {
                    refreshInFlight = false;
                    if (active && (refreshPending || reconcileMetadataPending)) {
                        scheduleRefresh(reconcileMetadataPending);
                    }
                }
            })();
        }
        await readIgnored();
        if (!active) return;
        await reconcileMetadata();
        await replaceTree();
        if (active) options.onReady?.();
        await lifetime;
    }, { includeHostingProviders: false }))).catch(unavailable);
    return dispose;
}
