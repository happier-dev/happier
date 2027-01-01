import type {
    ExternalAgentObservationLeafFactV1,
    ExternalAgentObservationLinkEvidenceBatchV1,
    ExternalAgentObservationLinkKeyV1,
    ExternalAgentObservationReconcileResultV1,
    ExternalAgentObservationResourceDescriptorV1,
    ExternalAgentObservationResourceKeyV1,
    ExternalAgentObservationWatchFileChangesV1,
} from '@happier-dev/protocol';
import type {
    AgentExternalSessionObservationObserveResourceRequest,
} from '@happier-dev/plugin-sdk/sessions/external';
import type {
    AgentExternalSessionSource,
    AgentExternalSessionsReadAccountingRequest,
    AgentExternalSessionsResolvedIdentity,
} from '@happier-dev/plugin-sdk/sessions/external';
import type { Disposable } from '@happier-dev/plugin-sdk';
import { isCanonicalAbsolutePathInsideRoot } from '@happier-dev/cli-common/path';
import { lstat } from 'node:fs/promises';
import { dirname, sep } from 'node:path';
import {
    startDirectoryTopologyWatchers,
    type DirectoryTopologyWatchTarget,
} from '@/integrations/watcher/startDirectoryTopologyWatcher';
import { startFileWatcher } from '@/integrations/watcher/startFileWatcher';

export type ExternalSessionObservationResourceIdentity = Readonly<{
    pluginId: string;
    agentLocalId: string;
    occurrenceId: string;
    resourceKey: ExternalAgentObservationResourceKeyV1;
    retirementSignal?: AbortSignal;
}>;

export type ExternalSessionObservationDemand = Readonly<{
    passiveEvent: boolean;
    persistedPolicy: boolean;
    fallbackDemand: boolean;
    transcriptDemand?: boolean;
}>;

export type ExternalSessionObservationLinkIdentity = Readonly<{
    sessionId: string;
    linkGeneration: string;
    linkKey: ExternalAgentObservationLinkKeyV1;
    linkedSource: AgentExternalSessionsResolvedIdentity;
    changeObservation?:
        ExternalAgentObservationResourceDescriptorV1['changeObservation'];
    watchFileChanges?: ExternalAgentObservationWatchFileChangesV1;
}>;

type LinkRecord = {
    identity: ExternalSessionObservationLinkIdentity;
    resource: ResourceRecord;
    demand: ExternalSessionObservationDemand;
    onFacts: (facts: readonly ExternalAgentObservationLeafFactV1[]) => void;
};

export type ExternalSessionAccountingSourceDemand = Readonly<{
    resource: ExternalSessionObservationResourceIdentity;
    source: AgentExternalSessionSource;
    changeObservation: ExternalAgentObservationResourceDescriptorV1['changeObservation'];
    watchFileChanges?: ExternalAgentObservationWatchFileChangesV1;
    onChange(input: Readonly<{
        reason: 'file_changed' | 'topology_changed' | 'source_changed';
        changedFile?: string;
        changedNativeSessionIds?: readonly string[];
        changedNativeInferences?: AgentExternalSessionsReadAccountingRequest['changedNativeInferences'];
    }>): void;
}>;

type AccountingRecord = {
    active: boolean;
    demand: ExternalSessionAccountingSourceDemand;
    watchedFiles: Set<string>;
    unreadChanges: Set<string> | null;
};

type LinkRedescription = Readonly<{
    resource: ExternalSessionObservationResourceIdentity;
    link: ExternalSessionObservationLinkIdentity;
}>;

type LinkRedescriptionResult =
    Readonly<{
        original: LinkRecord;
        result: LinkRedescription | null;
    }>;

type ObserverRecord = {
    active: boolean;
    abortController: AbortController;
    observer: Disposable | null;
    observerReleased: boolean;
    startPromise: Promise<void>;
    stopPromise: Promise<void> | null;
    resource: ResourceRecord;
};

type FileWatcherRecord = {
    active: boolean;
    file: string;
    disposed: boolean;
    dispose: () => void;
    ready: Promise<void>;
    resource: ResourceRecord;
};

type TopologyWatcherBatchRecord = {
    active: boolean;
    directories: readonly string[];
    disposed: boolean;
    dispose: () => void;
    resource: ResourceRecord;
    state: 'starting' | 'ready' | 'failed';
    ready: Promise<void>;
    settleReady(): void;
};

type TopologyWatcherLifecycle = Readonly<{
    onReady(): void;
    onUnavailable(error: unknown): void;
}>;

type ObservationEvidenceReconcileResult = Extract<
    ExternalAgentObservationReconcileResultV1,
    Readonly<{ purpose: 'observation_evidence' }>
>;

const RESOURCE_REDESCRIPTION_TOPOLOGY = 1;
const RESOURCE_REDESCRIPTION_INITIAL = 4;

type ResourceReconciliationResult =
    | Readonly<{ state: 'reconciled'; requestedLinkKeys: number }>
    | Readonly<{ state: 'not-demanded' }>
    | Readonly<{ state: 'unavailable' }>
    | Readonly<{ state: 'stale-resource' }>
    | Readonly<{ state: 'disposed' }>;

type ResourceRecord = {
    key: string;
    identity: ExternalSessionObservationResourceIdentity;
    changeObservation:
        ExternalAgentObservationResourceDescriptorV1['changeObservation'] | null;
    active: boolean;
    links: Set<LinkRecord>;
    accounting: Set<AccountingRecord>;
    linksByLinkKey: Map<ExternalAgentObservationLinkKeyV1, Set<LinkRecord>>;
    observer: ObserverRecord | null;
    fileWatchersByPath: Map<string, FileWatcherRecord>;
    fileWatchDemandPromise: Promise<void> | null;
    topologyWatcherBatch: TopologyWatcherBatchRecord | null;
    topologyWatcherRecoveryPending: boolean;
    reconciliationAbortController: AbortController | null;
    redescriptionAbortController: AbortController | null;
    reconcilingLinkKeys: Set<ExternalAgentObservationLinkKeyV1>;
    pendingReconciliationLinkKeys: Set<ExternalAgentObservationLinkKeyV1>;
    reconciliationPromise: Promise<ResourceReconciliationResult> | null;
    redescriptionPromise: Promise<void> | null;
    pendingResourceRedescriptionReasons: number;
    pendingChangedFiles: Set<string>;
    retirementListener: (() => void) | null;
    observationLifetime: AbortController;
};

type ExternalSessionObservationReconcilerParams = Readonly<{
    acquireObserver: (input: Readonly<{
        resource: ExternalSessionObservationResourceIdentity;
        managedEndpointSource: AgentExternalSessionSource;
    }> & Pick<
        AgentExternalSessionObservationObserveResourceRequest,
        'signal' | 'emit' | 'requestReconcile' | 'requestTranscriptRefresh'
    >) => Disposable | Promise<Disposable>;
    requestTranscriptRefresh?: (input: Readonly<{
        sessionId: string;
        resource: Readonly<{
            linkGeneration: string;
            occurrenceId: string;
        }>;
    }>) => unknown | Promise<unknown>;
    isTranscriptRefreshDemanded?: (input: Readonly<{
        sessionId: string;
        resource: Readonly<{
            linkGeneration: string;
            occurrenceId: string;
        }>;
    }>) => boolean;
    reconcileResource?: (input: Readonly<{
        purpose: 'observation_evidence' | 'resource_descriptors';
        resource: ExternalSessionObservationResourceIdentity;
        links: readonly ExternalSessionObservationLinkIdentity[];
        signal: AbortSignal;
        observation?: Readonly<{ lifetime: AbortSignal; changedFiles?: readonly string[] }>;
    }>) => ExternalAgentObservationReconcileResultV1
        | Promise<ExternalAgentObservationReconcileResultV1>;
    watchFile?: (
        file: string,
        onChange: (file: string) => void,
        options: Readonly<{
            emitInitial: false;
            onWatcherAttached?: () => void;
        }>,
    ) => () => void;
    watchTopologyDirectory?: (
        directory: string,
        onStructuralChange: (changedPath?: string) => void,
    ) => () => void;
    watchTopologyDirectories?: (
        targets: readonly DirectoryTopologyWatchTarget[],
        lifecycle: TopologyWatcherLifecycle,
    ) => () => void;
}>;

function stringArraysEqual(
    left: readonly string[] | undefined,
    right: readonly string[] | undefined,
): boolean {
    const a = left ?? [];
    const b = right ?? [];
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) return false;
    }
    return true;
}

function watchFileChangesEqual(
    left: ExternalAgentObservationWatchFileChangesV1 | undefined,
    right: ExternalAgentObservationWatchFileChangesV1 | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return stringArraysEqual(left.files, right.files)
        && left.refreshOnDirectoryChanges === right.refreshOnDirectoryChanges
        && stringArraysEqual(left.topologyDirectories, right.topologyDirectories);
}

function resourceIdentityKey(identity: ExternalSessionObservationResourceIdentity): string {
    return JSON.stringify([
        identity.pluginId,
        identity.agentLocalId,
        identity.occurrenceId,
        identity.resourceKey,
    ]);
}

function isObserverDemanded(demand: ExternalSessionObservationDemand): boolean {
    return (
        demand.passiveEvent
        || demand.persistedPolicy
        || demand.transcriptDemand === true
    );
}

function isReconciliationDemanded(demand: ExternalSessionObservationDemand): boolean {
    return demand.fallbackDemand;
}

function isStatusEvidenceDemanded(
    demand: ExternalSessionObservationDemand,
): boolean {
    return (
        demand.passiveEvent
        || demand.persistedPolicy
        || isReconciliationDemanded(demand)
    );
}

function isAnyObservationDemanded(demand: ExternalSessionObservationDemand): boolean {
    return isObserverDemanded(demand) || isReconciliationDemanded(demand);
}

/**
 * Reconciles External Sessions observation demand into leaf-owned physical observers.
 *
 * Agent leaves own opaque resource/link correlation and evidence meaning. This host
 * owner pools physical observers, admits only current link keys, and fences every
 * projection by plugin and Happier-link generation. Keys and resource state remain
 * process-local and are never persisted or logged here.
 */
export function createExternalSessionObservationReconciler(
    params: ExternalSessionObservationReconcilerParams,
) {
    const resourcesByKey = new Map<string, ResourceRecord>();
    const linksBySessionId = new Map<string, LinkRecord>();
    const watchFile = params.watchFile
        ? (
            file: string,
            onChange: (file: string) => void,
        ) => ({
            dispose: params.watchFile!(file, onChange, { emitInitial: false }),
            ready: Promise.resolve(),
        })
        : (
            file: string,
            onChange: (file: string) => void,
        ) => {
            let readySettled = false;
            let settleReady = () => {};
            let rejectReady = (_error: unknown) => {};
            const ready = new Promise<void>((resolve, reject) => {
                settleReady = () => {
                    if (readySettled) return;
                    readySettled = true;
                    resolve();
                };
                rejectReady = (error) => {
                    if (readySettled) return;
                    readySettled = true;
                    reject(error);
                };
            });
            const dispose = startFileWatcher(file, onChange, {
                emitInitial: false,
                onWatcherAttached: settleReady,
                onWatcherUnavailable: rejectReady,
            });
            return {
                ready,
                dispose: () => {
                    settleReady();
                    dispose();
                },
            };
        };
    const watchTopologyDirectories = params.watchTopologyDirectories
        ?? (
            params.watchTopologyDirectory
                ? (
                    targets: readonly DirectoryTopologyWatchTarget[],
                    lifecycle: TopologyWatcherLifecycle,
                ) => {
                    const disposers: Array<() => void> = [];
                    try {
                        for (const target of targets) {
                            disposers.push(params.watchTopologyDirectory!(
                                target.directory,
                                target.onStructuralChange,
                            ));
                        }
                    } catch (error) {
                        for (const dispose of disposers) {
                            dispose();
                        }
                        throw error;
                    }
                    lifecycle.onReady();
                    let released = false;
                    return () => {
                        if (released) return;
                        released = true;
                        for (const dispose of disposers) {
                            dispose();
                        }
                    };
                }
                : (
                    targets: readonly DirectoryTopologyWatchTarget[],
                    lifecycle: TopologyWatcherLifecycle,
                ) => startDirectoryTopologyWatchers(targets, lifecycle)
        );
    let disposed = false;
    let disposalPromise: Promise<void> | null = null;

    const isCurrentLink = (link: LinkRecord): boolean => (
        link.resource.active
        && resourcesByKey.get(link.resource.key) === link.resource
        && linksBySessionId.get(link.identity.sessionId) === link
        && link.resource.links.has(link)
    );

    const notifyAccounting = (
        resource: ResourceRecord,
        input: Parameters<ExternalSessionAccountingSourceDemand['onChange']>[0],
    ): void => {
        if (disposed || !resource.active || resourcesByKey.get(resource.key) !== resource) return;
        for (const record of resource.accounting) {
            if (!record.active) continue;
            const { changedFile } = input;
            if (changedFile && !record.watchedFiles.has(changedFile)) {
                const roots = record.demand.watchFileChanges?.topologyDirectories ?? [];
                let parent = dirname(changedFile);
                while (!roots.includes(parent) && dirname(parent) !== parent) parent = dirname(parent);
                if (roots.includes(parent)) void notifyUnknownPath(resource, record, changedFile);
                continue;
            }
            deliverAccountingChange(record, input, !changedFile);
        }
    };

    const deliverAccountingChange = (
        record: AccountingRecord,
        change: Parameters<ExternalSessionAccountingSourceDemand['onChange']>[0],
        readAll: boolean,
    ): void => {
        if (readAll) record.unreadChanges = null;
        else if (change.changedFile) record.unreadChanges?.add(change.changedFile);
        try {
            record.demand.onChange(change);
        } catch {
            // A consumer cannot prevent the shared source invalidation.
        }
    };

    /**
     * A name this demand does not know. Agents write tool output and temporary
     * files beside their logs all the time, and discovering a source again lists
     * its whole tree. A single file is therefore a named change; only a folder, a
     * link or the loss of a folder with known files can move other files.
     */
    const notifyUnknownPath = async (resource: ResourceRecord, record: AccountingRecord, changedFile: string): Promise<void> => {
        const kind = await lstat(changedFile).then(
            info => info.isFile() ? 'file' : 'structure',
            (error: NodeJS.ErrnoException) => error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'gone' : 'structure');
        if (disposed || !record.active || !resource.active) return;
        const lostFolder = kind === 'gone' && [...record.watchedFiles].some(file => file.startsWith(changedFile + sep));
        deliverAccountingChange(record,
            { reason: kind === 'structure' || lostFolder ? 'topology_changed' : 'file_changed', changedFile }, lostFolder);
    };

    const notifyAccountingForObservation = (
        resource: ResourceRecord,
        nativeSessionId: string | undefined,
        options: Parameters<AgentExternalSessionObservationObserveResourceRequest['requestReconcile']>[1],
    ): void => {
        if (options?.accounting === false) return;
        notifyAccounting(resource, {
            reason: 'source_changed',
            ...(nativeSessionId ? { changedNativeSessionIds: [nativeSessionId] } : {}),
            ...(nativeSessionId && options?.accountingInferenceId
                ? { changedNativeInferences: [{ nativeSessionId, inferenceId: options.accountingInferenceId }] }
                : {}),
        });
    };

    const routeBatch = (
        resource: ResourceRecord,
        batch: ExternalAgentObservationLinkEvidenceBatchV1['items']
            | ObservationEvidenceReconcileResult['outcomes'],
        admittedLinkKeys?: ReadonlySet<ExternalAgentObservationLinkKeyV1>,
        requiresAuthoritativeDescriptor = false,
    ): void => {
        if (
            disposed
            || !resource.active
            || resourcesByKey.get(resource.key) !== resource
        ) {
            return;
        }

        for (const entry of batch) {
            if (admittedLinkKeys && !admittedLinkKeys.has(entry.linkKey)) {
                continue;
            }
            const matchingLinks = resource.linksByLinkKey.get(entry.linkKey);
            if (!matchingLinks) {
                continue;
            }
            for (const link of [...matchingLinks]) {
                if (
                    !isCurrentLink(link)
                    || (
                        requiresAuthoritativeDescriptor
                        && link.identity.changeObservation === undefined
                    )
                ) {
                    continue;
                }
                try {
                    link.onFacts(entry.facts);
                } catch {
                    // One projection consumer must not block sibling Happier links.
                }
            }
        }
    };

    const releaseObserver = async (observer: ObserverRecord): Promise<void> => {
        if (!observer.observer || observer.observerReleased) {
            return;
        }
        await observer.observer.dispose();
        observer.observerReleased = true;
    };

    const releaseFileWatcher = (watcher: FileWatcherRecord): void => {
        if (watcher.disposed) return;
        watcher.disposed = true;
        watcher.active = false;
        watcher.dispose();
    };

    const stopFileWatchers = (resource: ResourceRecord): void => {
        for (const watcher of resource.fileWatchersByPath.values()) {
            releaseFileWatcher(watcher);
        }
        resource.fileWatchersByPath.clear();
    };

    const releaseTopologyWatcherBatch = (
        watcher: TopologyWatcherBatchRecord,
    ): void => {
        if (watcher.disposed) return;
        watcher.disposed = true;
        watcher.active = false;
        watcher.settleReady();
        watcher.dispose();
    };

    const stopTopologyWatcherBatch = (resource: ResourceRecord): void => {
        const watcher = resource.topologyWatcherBatch;
        resource.topologyWatcherBatch = null;
        if (watcher) {
            releaseTopologyWatcherBatch(watcher);
        }
    };

    const stopTopologyWatchers = (resource: ResourceRecord): void => {
        stopTopologyWatcherBatch(resource);
        resource.topologyWatcherRecoveryPending = false;
    };

    const desiredFileWatchPaths = (resource: ResourceRecord): Set<string> => {
        const desired = new Set<string>();
        if (resource.identity.retirementSignal?.aborted) {
            return desired;
        }
        for (const link of resource.links) {
            if (
                !isCurrentLink(link)
                || !isObserverDemanded(link.demand)
                || resource.changeObservation !== 'watch_file_changes'
            ) {
                continue;
            }
            for (const file of link.identity.watchFileChanges?.files ?? []) {
                desired.add(file);
            }
        }
        for (const record of resource.accounting) {
            if (!record.active || record.demand.changeObservation !== 'watch_file_changes') continue;
            const directories = new Set(record.demand.watchFileChanges?.topologyDirectories);
            for (const file of record.watchedFiles) {
                // The production topology owner already attaches every admitted
                // directory. Keep exact-file observation for uncovered paths
                // and legacy injected watcher boundaries that lack content events.
                let parent = dirname(file);
                let covered = false;
                while (!params.watchTopologyDirectory && !params.watchFile
                    && resource.topologyWatcherBatch?.state !== 'failed') {
                    if (directories.has(parent)) { covered = true; break; }
                    const ancestor = dirname(parent);
                    if (ancestor === parent) break;
                    parent = ancestor;
                }
                if (!covered) desired.add(file);
            }
        }
        return desired;
    };

    const reconcileFileWatchDemand = async (
        resource: ResourceRecord,
    ): Promise<void> => {
        if (resource.fileWatchDemandPromise) {
            await resource.fileWatchDemandPromise;
            // A caller can add demand after an empty pass already settled but
            // before its finally clears the promise. Re-read current demand.
            return reconcileFileWatchDemand(resource);
        }
        const isCurrent = () => !disposed && resource.active && resourcesByKey.get(resource.key) === resource;
        const reconciliation = (async () => {
            while (isCurrent()) {
                const desired = desiredFileWatchPaths(resource);
                for (const [file, watcher] of resource.fileWatchersByPath) {
                    if (desired.has(file)) continue;
                    resource.fileWatchersByPath.delete(file);
                    releaseFileWatcher(watcher);
                }
                for (const file of desired) {
                    if (!isCurrent()) break;
                    const existing = resource.fileWatchersByPath.get(file);
                    if (existing) {
                        await existing.ready;
                        continue;
                    }
                    const watcher: FileWatcherRecord = {
                        active: true, file, disposed: false, dispose: () => {},
                        ready: Promise.resolve(), resource,
                    };
                    resource.fileWatchersByPath.set(file, watcher);
                    const watched = watchFile(file, () => {
                        if (!isCurrent() || !watcher.active || watcher.disposed
                            || resource.fileWatchersByPath.get(file) !== watcher) return;
                        notifyAccounting(resource, { reason: 'file_changed', changedFile: file });
                        requestFileChangeRedescription(resource, file);
                    });
                    watcher.dispose = watched.dispose;
                    watcher.ready = watched.ready;
                    if (!isCurrent() || !watcher.active || resource.fileWatchersByPath.get(file) !== watcher) {
                        releaseFileWatcher(watcher);
                    }
                    // Admission already requires attachment readiness. Consume
                    // that existing I/O boundary per file instead of queuing
                    // the whole corpus's sync stats and async allocations.
                    await watcher.ready;
                }
                const current = desiredFileWatchPaths(resource);
                if (isCurrent() && current.size === desired.size && [...current].every(file => desired.has(file))) return;
                // Demand may change while attachment yields. Join one resource
                // pass and converge on its current demand before acknowledging.
            }
            stopFileWatchers(resource);
        })();
        resource.fileWatchDemandPromise = reconciliation;
        try { await reconciliation; }
        finally {
            if (resource.fileWatchDemandPromise === reconciliation) resource.fileWatchDemandPromise = null;
        }
    };

    const desiredTopologyWatchPaths = (resource: ResourceRecord): Set<string> => {
        const desired = new Set<string>();
        if (resource.identity.retirementSignal?.aborted) {
            return desired;
        }
        for (const link of resource.links) {
            if (
                !isCurrentLink(link)
                || !isObserverDemanded(link.demand)
                || resource.changeObservation !== 'watch_file_changes'
            ) {
                continue;
            }
            for (
                const directory
                of link.identity.watchFileChanges?.topologyDirectories ?? []
            ) {
                desired.add(directory);
            }
        }
        for (const record of resource.accounting) {
            if (!record.active || record.demand.changeObservation !== 'watch_file_changes') continue;
            for (const directory of record.demand.watchFileChanges?.topologyDirectories ?? []) desired.add(directory);
        }
        return desired;
    };

    const reconcileTopologyWatchDemand = (resource: ResourceRecord): void => {
        if (
            disposed
            || !resource.active
            || resourcesByKey.get(resource.key) !== resource
        ) {
            stopTopologyWatchers(resource);
            return;
        }
        const paths = desiredTopologyWatchPaths(resource);
        const desired = [...paths].filter(directory => {
            // These attachments are recursive. A demanded ancestor already
            // covers the descendant, including future directory creation.
            // Walk parents (rather than testing string prefixes) so siblings
            // and Windows drive roots retain independent observation.
            let ancestor = directory;
            while (true) {
                const parent = dirname(ancestor);
                if (parent === ancestor) return true;
                if (paths.has(parent)) return false;
                ancestor = parent;
            }
        }).sort();
        if (desired.length === 0) {
            stopTopologyWatchers(resource);
            return;
        }
        const current = resource.topologyWatcherBatch;
        if (
            current
            && current.directories.length === desired.length
            && current.directories.every(
                (directory, index) => directory === desired[index],
            )
            && current.state !== 'failed'
        ) {
            return;
        }
        stopTopologyWatcherBatch(resource);
        if (current?.state !== 'failed') {
            resource.topologyWatcherRecoveryPending = false;
        }
        let markReady = () => {};
        let markUnavailable = (_error: unknown) => {};
        const ready = new Promise<void>((resolve, reject) => { markReady = resolve; markUnavailable = reject; });
        void ready.catch(() => {});
        const watcher: TopologyWatcherBatchRecord = {
            active: true,
            directories: desired,
            disposed: false,
            dispose: () => {},
            resource,
            state: 'starting',
            ready,
            settleReady: markReady,
        };
        resource.topologyWatcherBatch = watcher;
        const lifecycle: TopologyWatcherLifecycle = {
            onReady: () => {
                if (
                    disposed
                    || !watcher.active
                    || watcher.disposed
                    || resource.topologyWatcherBatch !== watcher
                    || !resource.active
                ) {
                    return;
                }
                watcher.state = 'ready';
                markReady();
                if (!resource.topologyWatcherRecoveryPending) {
                    return;
                }
                resource.topologyWatcherRecoveryPending = false;
                requestTopologyResourceRedescription(resource);
            },
            onUnavailable: (error) => {
                if (
                    disposed
                    || !watcher.active
                    || watcher.disposed
                    || watcher.state === 'failed'
                    || resource.topologyWatcherBatch !== watcher
                    || !resource.active
                ) {
                    return;
                }
                watcher.state = 'failed';
                markUnavailable(error);
                resource.topologyWatcherRecoveryPending = true;
                releaseTopologyWatcherBatch(watcher);
                // Source-wide demand no longer has per-file attachments while
                // the directory owner is live. Restore that established owner
                // on failure without retrying topology or adding a timer.
                void reconcileFileWatchDemand(resource).catch(() => undefined);
            },
        };
        let disposeTopologyWatch: () => void;
        try {
            disposeTopologyWatch = watchTopologyDirectories(
                desired.map((directory) => ({
                    directory,
                    onFileChange: (changedPath) => {
                        if (disposed || !watcher.active || watcher.disposed
                            || resource.topologyWatcherBatch !== watcher || !resource.active) return;
                        if (changedPath && resource.fileWatchersByPath.has(changedPath)) return;
                        notifyAccounting(resource, changedPath
                            ? { reason: 'file_changed', changedFile: changedPath }
                            : { reason: 'source_changed' });
                        // A previously unrelated rollout can be rewritten into
                        // a demanded root family, so all links must be rechecked.
                        if (changedPath) requestFileChangeRedescription(resource, changedPath);
                        else requestTopologyResourceRedescription(resource);
                    },
                    onStructuralChange: (changedPath) => {
                        if (
                            disposed
                            || !watcher.active
                            || watcher.disposed
                            || resource.topologyWatcherBatch !== watcher
                            || !resource.active
                        ) {
                            return;
                        }
                        if (
                            changedPath
                            && resource.fileWatchersByPath.has(changedPath)
                        ) {
                            return;
                        }
                        notifyAccounting(resource, { reason: 'topology_changed', ...(changedPath ? { changedFile: changedPath } : {}) });
                        requestTopologyResourceRedescription(resource);
                    },
                })),
                lifecycle,
            );
        } catch (error) {
            lifecycle.onUnavailable(error);
            return;
        }
        watcher.dispose = disposeTopologyWatch;
        if (watcher.disposed) {
            disposeTopologyWatch();
        }
        if (
            disposed
            || !watcher.active
            || !resource.active
            || resource.topologyWatcherBatch !== watcher
        ) {
            releaseTopologyWatcherBatch(watcher);
        }
    };

    const stopObserver = (resource: ResourceRecord): Promise<void> => {
        const observer = resource.observer;
        if (!observer) {
            return Promise.resolve();
        }
        if (observer.stopPromise) {
            return observer.stopPromise;
        }

        observer.active = false;
        observer.abortController.abort();
        const stopPromise = (async () => {
            await observer.startPromise.catch(() => undefined);
            await releaseObserver(observer);
            if (resource.observer === observer) {
                resource.observer = null;
            }
        })();
        observer.stopPromise = stopPromise;
        void stopPromise.catch(() => {
            if (observer.stopPromise === stopPromise) {
                observer.stopPromise = null;
            }
        });
        return stopPromise;
    };

    const hasObserverDemand = (resource: ResourceRecord): boolean => {
        if ([...resource.accounting].some((record) => record.active && record.demand.changeObservation === 'observe_resource')) return true;
        for (const link of resource.links) {
            if (
                isCurrentLink(link)
                && isObserverDemanded(link.demand)
                && link.identity.changeObservation === 'observe_resource'
                && resource.changeObservation === 'observe_resource'
            ) {
                return true;
            }
        }
        return false;
    };

    const ensureObserver = async (resource: ResourceRecord): Promise<void> => {
        let currentObserver = resource.observer;
        if (currentObserver && !currentObserver.active) {
            // A retained inactive observer means its disposal is still in flight or
            // an earlier attempt rejected. The physical observer is still this
            // host's to release: attaching a replacement over that record would
            // make it unreachable and it could never be disposed. Finish the exact
            // cleanup first — a repeated failure surfaces to this caller instead of
            // leaking the observer.
            await stopObserver(resource);
            currentObserver = resource.observer;
        }
        if (currentObserver) {
            // Either the observer already serves this resource, or a concurrent
            // pass installed the replacement while the retained cleanup ran.
            await currentObserver.startPromise;
            return;
        }
        if (
            !resource.active
            || resourcesByKey.get(resource.key) !== resource
            || !hasObserverDemand(resource)
        ) {
            return;
        }

        const observer: ObserverRecord = {
            active: true,
            abortController: new AbortController(),
            observer: null,
            observerReleased: false,
            startPromise: Promise.resolve(),
            stopPromise: null,
            resource,
        };
        resource.observer = observer;
        const managedEndpointSource = [...resource.links]
            .find((link) => isCurrentLink(link))
            ?.identity.linkedSource.source
            ?? [...resource.accounting].find((record) => record.active)?.demand.source;
        if (!managedEndpointSource) {
            resource.observer = null;
            return;
        }
        observer.startPromise = Promise.resolve()
            .then(() => params.acquireObserver({
                resource: resource.identity,
                managedEndpointSource,
                signal: observer.abortController.signal,
                emit: (batch) => {
                    if (
                        !observer.active
                        || resource.observer !== observer
                        || !resource.active
                    ) {
                        return;
                    }
                    routeBatch(resource, batch.items, undefined, true);
                    notifyAccounting(resource, { reason: 'source_changed' });
                },
                requestReconcile: (nativeSessionId, options) => {
                    if (
                        !observer.active
                        || resource.observer !== observer
                        || !resource.active
                    ) {
                        return;
                    }
                    requestObservedResourceReconciliation(resource);
                    requestObservedResourceTranscriptRefresh(resource);
                    notifyAccountingForObservation(resource, nativeSessionId, options);
                },
                requestTranscriptRefresh: (linkKey, nativeSessionId, options) => {
                    if (
                        !observer.active
                        || resource.observer !== observer
                        || !resource.active
                    ) {
                        return;
                    }
                    requestTranscriptRefreshForLinkKey(resource, linkKey);
                    notifyAccountingForObservation(resource, nativeSessionId, options);
                },
            }))
            .then(async (acquiredObserver) => {
                observer.observer = acquiredObserver;
                if (
                    disposed
                    || !observer.active
                    || resource.observer !== observer
                    || !resource.active
                    || resourcesByKey.get(resource.key) !== resource
                ) {
                    await releaseObserver(observer);
                }
            })
            .catch((error: unknown) => {
                if (
                    resource.observer === observer
                    && (!observer.observer || observer.observerReleased)
                ) {
                    // Only a record with nothing left to release may be dropped.
                    // When the staleness release above rejected, the acquired
                    // physical observer is still un-disposed and still this
                    // host's to release: clearing the record here would make it
                    // unreachable and it could never be disposed. Retaining it
                    // leaves the exact retained-inactive record that
                    // `stopObserver` and `ensureObserver` already retry.
                    resource.observer = null;
                }
                throw error;
            });
        await observer.startPromise;
    };

    const getOrCreateResource = (
        identity: ExternalSessionObservationResourceIdentity,
        changeObservation?:
            ExternalAgentObservationResourceDescriptorV1['changeObservation'],
    ): ResourceRecord | null => {
        const key = resourceIdentityKey(identity);
        const existing = resourcesByKey.get(key);
        if (existing) {
            if (
                changeObservation !== undefined
                && existing.changeObservation !== null
                && existing.changeObservation !== changeObservation
            ) {
                return null;
            }
            if (changeObservation !== undefined) {
                existing.changeObservation = changeObservation;
            }
            return existing;
        }
        if (identity.retirementSignal?.aborted) {
            return null;
        }

        const resource: ResourceRecord = {
            key,
            identity,
            changeObservation: changeObservation ?? null,
            active: true,
            links: new Set(),
            accounting: new Set(),
            linksByLinkKey: new Map(),
            observer: null,
            fileWatchersByPath: new Map(),
            fileWatchDemandPromise: null,
            topologyWatcherBatch: null,
            topologyWatcherRecoveryPending: false,
            reconciliationAbortController: null,
            redescriptionAbortController: null,
            reconcilingLinkKeys: new Set(),
            pendingReconciliationLinkKeys: new Set(),
            reconciliationPromise: null,
            redescriptionPromise: null,
            pendingResourceRedescriptionReasons: 0,
            pendingChangedFiles: new Set(),
            retirementListener: null,
            observationLifetime: new AbortController(),
        };
        const retirementSignal = identity.retirementSignal;
        if (retirementSignal) {
            const retire = () => {
                // Abort-triggered retirement is owner-driven cleanup, not a caller
                // promise: the daemon turns an unhandled rejection into
                // `requestShutdown('exception')`, so one plugin observer whose
                // disposal failed must not take the daemon down. The failure is not
                // discarded — a rejected deactivation leaves this resource in
                // `resourcesByKey` with its observer unreleased, so the reconciler's
                // owned `dispose()` retries the exact same cleanup and surfaces the
                // failure to that caller.
                void deactivateResource(resource, {
                    releaseLogicalLinksBeforeCleanup: true,
                }).catch(() => undefined);
            };
            resource.retirementListener = retire;
            retirementSignal.addEventListener('abort', retire, { once: true });
        }
        resourcesByKey.set(key, resource);
        return resource;
    };

    const addLinkToResource = (link: LinkRecord): void => {
        link.resource.links.add(link);
        const matchingLinks = link.resource.linksByLinkKey.get(link.identity.linkKey);
        if (matchingLinks) {
            matchingLinks.add(link);
        } else {
            link.resource.linksByLinkKey.set(link.identity.linkKey, new Set([link]));
        }
    };

    const removeLinkFromResource = (link: LinkRecord): void => {
        link.resource.links.delete(link);
        const matchingLinks = link.resource.linksByLinkKey.get(link.identity.linkKey);
        matchingLinks?.delete(link);
        if (matchingLinks?.size === 0) {
            link.resource.linksByLinkKey.delete(link.identity.linkKey);
        }
    };

    const releaseResourceLogicalLinks = (resource: ResourceRecord): void => {
        for (const record of resource.accounting) { record.active = false; record.watchedFiles.clear(); }
        resource.accounting.clear();
        for (const link of resource.links) {
            if (linksBySessionId.get(link.identity.sessionId) === link) {
                linksBySessionId.delete(link.identity.sessionId);
            }
        }
        resource.links.clear();
        resource.linksByLinkKey.clear();
    };

    const deactivateResource = async (
        resource: ResourceRecord,
        options?: Readonly<{ releaseLogicalLinksBeforeCleanup?: boolean }>,
    ): Promise<void> => {
        resource.active = false;
        resource.observationLifetime.abort();
        resource.reconciliationAbortController?.abort();
        resource.redescriptionAbortController?.abort();
        stopFileWatchers(resource);
        stopTopologyWatchers(resource);
        if (resource.identity.retirementSignal && resource.retirementListener) {
            resource.identity.retirementSignal.removeEventListener(
                'abort',
                resource.retirementListener,
            );
            resource.retirementListener = null;
        }
        // Generation retirement ends logical authority immediately. Physical
        // observer disposal remains owned by this retained resource and stays
        // bounded by the generation-bound observation lease, but it must not
        // block a replacement generation from claiming the same Happier
        // Session. Ordinary demand detachment keeps its previous sequencing so
        // the same active generation cannot overlap two physical observers.
        if (options?.releaseLogicalLinksBeforeCleanup) {
            releaseResourceLogicalLinks(resource);
        }
        await stopObserver(resource);
        await resource.reconciliationPromise?.catch(() => undefined);
        if (resourcesByKey.get(resource.key) === resource) {
            resourcesByKey.delete(resource.key);
        }
        releaseResourceLogicalLinks(resource);
        if (!resource.redescriptionPromise) {
            resource.pendingResourceRedescriptionReasons = 0;
        }
        resource.pendingChangedFiles.clear();
    };

    const observationFor = (resource: ResourceRecord, changedFiles = [...resource.pendingChangedFiles],
        full = resource.pendingResourceRedescriptionReasons !== 0 || resource.redescriptionAbortController !== null) => {
        const unobserved = full || resource.topologyWatcherBatch?.state !== 'ready'
            || params.watchTopologyDirectory !== undefined || params.watchFile !== undefined
            || params.watchTopologyDirectories !== undefined;
        return { lifetime: resource.observationLifetime.signal, ...(unobserved ? {} : { changedFiles }) };
    };

    const reconcileObserverDemand = async (resource: ResourceRecord): Promise<void> => {
        if (resource.changeObservation === null) {
            stopFileWatchers(resource);
            stopTopologyWatchers(resource);
            await stopObserver(resource);
            return;
        }
        await reconcileFileWatchDemand(resource);
        reconcileTopologyWatchDemand(resource);
        if (!params.watchTopologyDirectory && !params.watchTopologyDirectories) {
            await resource.topologyWatcherBatch?.ready.catch(() => undefined);
            // Keep the established degraded-topology contract: live exact-file
            // watches still work while the topology owner awaits reconciliation.
            if (resource.topologyWatcherBatch?.state === 'failed') await reconcileFileWatchDemand(resource);
        }
        if (hasObserverDemand(resource)) {
            await ensureObserver(resource);
            return;
        }
        await stopObserver(resource);
    };

    /**
     * `retainResource` is set when the caller is about to attach a replacement
     * link to this exact pooled resource. Deactivating it in that window would
     * release the shared observer and every file/topology watcher, drop the
     * pending redescription reasons, and abort in-flight reconciliation, only
     * for the replacement to reacquire them — losing every change observed
     * across the gap. The caller reconciles observer demand once the
     * replacement link is attached.
     */
    const detachLink = async (
        link: LinkRecord,
        options?: Readonly<{ retainResource?: boolean; skipObserverReconcile?: boolean }>,
    ): Promise<void> => {
        if (!options?.retainResource && !options?.skipObserverReconcile && link.resource.links.size === 1 && link.resource.accounting.size === 0) {
            await deactivateResource(link.resource);
            return;
        }
        if (linksBySessionId.get(link.identity.sessionId) === link) {
            linksBySessionId.delete(link.identity.sessionId);
        }
        removeLinkFromResource(link);
        if (options?.retainResource || options?.skipObserverReconcile) return;
        await reconcileObserverDemand(link.resource);
    };

    const resolveStartedLinkState = (link: LinkRecord) => {
        if (disposed) {
            return { state: 'disposed' } as const;
        }
        if (!isCurrentLink(link)) {
            return { state: 'superseded' } as const;
        }
        if (
            isObserverDemanded(link.demand)
            && link.identity.changeObservation !== undefined
            && link.identity.changeObservation !== 'reconcile_only'
        ) {
            return { state: 'observing' } as const;
        }
        return { state: 'reconcile-only' } as const;
    };

    function requestResourceReconciliation(
        resource: ResourceRecord,
        requestedLinkKeys: ReadonlySet<ExternalAgentObservationLinkKeyV1>,
        request: 'read' | 'invalidation' = 'read',
    ): Promise<ResourceReconciliationResult> {
        if (disposed) {
            return Promise.resolve({ state: 'disposed' });
        }
        if (!resource.active || resourcesByKey.get(resource.key) !== resource) {
            return Promise.resolve({ state: 'not-demanded' });
        }

        for (const linkKey of requestedLinkKeys) {
            // In-flight evidence can satisfy a concurrent read, but not a
            // newer invalidation. The pending set coalesces those invalidations.
            if (request === 'invalidation' || !resource.reconcilingLinkKeys.has(linkKey)) {
                resource.pendingReconciliationLinkKeys.add(linkKey);
            }
        }
        if (resource.reconciliationPromise) {
            return resource.reconciliationPromise;
        }
        if (resource.pendingReconciliationLinkKeys.size === 0) {
            return Promise.resolve({ state: 'not-demanded' });
        }
        const reconcileResource = params.reconcileResource;
        if (!reconcileResource) {
            resource.pendingReconciliationLinkKeys.clear();
            return Promise.resolve({ state: 'unavailable' });
        }

        const abortController = new AbortController();
        resource.reconciliationAbortController = abortController;
        const reconciliationPromise: Promise<ResourceReconciliationResult> = (async (
        ): Promise<ResourceReconciliationResult> => {
            let reconciledLinkKeys = 0;
            while (resource.pendingReconciliationLinkKeys.size > 0) {
                const currentLinkKeys = new Set(resource.pendingReconciliationLinkKeys);
                resource.pendingReconciliationLinkKeys.clear();
                resource.reconcilingLinkKeys = currentLinkKeys;

                const links = [...currentLinkKeys].map((linkKey) => {
                    const currentLink = [...(resource.linksByLinkKey.get(linkKey) ?? [])]
                        .find(isCurrentLink);
                    return currentLink
                        ? currentLink.identity
                        : null;
                }).filter((link): link is ExternalSessionObservationLinkIdentity => link !== null);
                const admittedLinkKeys = new Set(links.map((link) => link.linkKey));
                if (links.length === 0) {
                    resource.reconcilingLinkKeys.clear();
                    continue;
                }
                const batch = await reconcileResource({
                    purpose: 'observation_evidence',
                    resource: resource.identity,
                    links,
                    signal: abortController.signal,
                    observation: observationFor(resource),
                });

                if (
                    disposed
                    || abortController.signal.aborted
                    || !resource.active
                    || resourcesByKey.get(resource.key) !== resource
                ) {
                    return { state: 'stale-resource' };
                }
                if (batch.purpose !== 'observation_evidence') {
                    throw new TypeError(
                        'External Agent observation evidence reconciliation returned a mismatched purpose',
                    );
                }
                routeBatch(resource, batch.outcomes, admittedLinkKeys);
                reconciledLinkKeys += admittedLinkKeys.size;
                resource.reconcilingLinkKeys.clear();
            }
            return {
                state: 'reconciled',
                requestedLinkKeys: reconciledLinkKeys,
            };
        })().finally(() => {
            resource.reconcilingLinkKeys.clear();
            if (resource.reconciliationAbortController === abortController) {
                resource.reconciliationAbortController = null;
            }
            if (resource.reconciliationPromise === reconciliationPromise) {
                resource.reconciliationPromise = null;
            }
        });
        resource.reconciliationPromise = reconciliationPromise;
        return reconciliationPromise;
    }

    function requestObservedResourceReconciliation(resource: ResourceRecord): void {
        const requestedLinkKeys = new Set<ExternalAgentObservationLinkKeyV1>();
        for (const link of resource.links) {
            if (
                isCurrentLink(link)
                && isStatusEvidenceDemanded(link.demand)
            ) {
                requestedLinkKeys.add(link.identity.linkKey);
            }
        }
        void requestResourceReconciliation(resource, requestedLinkKeys, 'invalidation').catch(() => undefined);
    }

    function requestTranscriptRefreshForLink(link: LinkRecord): void {
        if (
            !isCurrentLink(link)
            || link.identity.changeObservation === undefined
            || !params.requestTranscriptRefresh
        ) {
            return;
        }
        const input = {
            sessionId: link.identity.sessionId,
            resource: {
                linkGeneration: link.identity.linkGeneration,
                occurrenceId: link.resource.identity.occurrenceId,
            },
        };
        if (params.isTranscriptRefreshDemanded?.(input) !== true) return;
        void Promise.resolve(params.requestTranscriptRefresh(input))
            .catch(() => undefined);
    }

    function requestTranscriptRefreshForLinkKey(
        resource: ResourceRecord,
        linkKey: ExternalAgentObservationLinkKeyV1,
    ): void {
        if (
            disposed
            || !resource.active
            || resourcesByKey.get(resource.key) !== resource
        ) {
            return;
        }
        for (const link of resource.linksByLinkKey.get(linkKey) ?? []) {
            requestTranscriptRefreshForLink(link);
        }
    }

    function requestObservedResourceTranscriptRefresh(resource: ResourceRecord): void {
        if (
            disposed
            || !resource.active
            || resourcesByKey.get(resource.key) !== resource
        ) {
            return;
        }
        for (const link of resource.links) {
            requestTranscriptRefreshForLink(link);
        }
    }

    async function reconcileLink(input: Readonly<{
        resource: ExternalSessionObservationResourceIdentity;
        link: ExternalSessionObservationLinkIdentity;
        demand: ExternalSessionObservationDemand;
        onFacts: (facts: readonly ExternalAgentObservationLeafFactV1[]) => void;
        awaitObserverAdmission?: boolean;
    }>, internalOptions?: Readonly<{ skipObserverReconcile?: boolean }>) {
        if (disposed) {
            return { state: 'disposed' } as const;
        }

        const existingLink = linksBySessionId.get(input.link.sessionId) ?? null;
        if (!isAnyObservationDemanded(input.demand)) {
            if (
                existingLink
                && existingLink.identity.linkGeneration === input.link.linkGeneration
                && existingLink.identity.linkKey === input.link.linkKey
            ) {
                await detachLink(existingLink, internalOptions);
            }
            return { state: 'not-demanded' } as const;
        }
        if (input.resource.retirementSignal?.aborted) {
            if (existingLink) {
                await detachLink(existingLink, internalOptions);
            }
            return { state: 'superseded' } as const;
        }

        const nextResourceKey = resourceIdentityKey(input.resource);
        if (
            existingLink
            && existingLink.identity.linkGeneration === input.link.linkGeneration
            && existingLink.identity.linkKey === input.link.linkKey
            && existingLink.resource.key === nextResourceKey
        ) {
            if (
                input.link.changeObservation !== undefined
                && existingLink.resource.changeObservation !== null
                && existingLink.resource.changeObservation
                    !== input.link.changeObservation
            ) {
                await detachLink(existingLink, internalOptions);
                return { state: 'disposition-mismatch' } as const;
            }
            if (
                existingLink.resource.changeObservation === null
                && input.link.changeObservation !== undefined
            ) {
                existingLink.resource.changeObservation =
                    input.link.changeObservation;
            }
            // Grouping-only demand for this same link and occurrence reuses its
            // hydrated descriptor. Clearing it here would drop the file watcher
            // until redescription and lose changes after follow has been admitted.
            if (input.link.changeObservation !== undefined || existingLink.identity.changeObservation === undefined) {
                existingLink.identity = input.link;
            }
            const passiveStatusJoinedTranscript =
                existingLink.identity.changeObservation !== undefined
                && existingLink.demand.transcriptDemand === true
                && !isStatusEvidenceDemanded(existingLink.demand)
                && (input.demand.passiveEvent || input.demand.persistedPolicy);
            existingLink.demand = input.demand;
            existingLink.onFacts = input.onFacts;
            let initialRedescription: Promise<void> | null = null;
            if (
                existingLink.identity.changeObservation === undefined
                && (
                    input.awaitObserverAdmission
                    || isObserverDemanded(input.demand)
                )
            ) {
                existingLink.resource.pendingResourceRedescriptionReasons
                    |= RESOURCE_REDESCRIPTION_INITIAL;
                initialRedescription =
                    requestResourceRedescription(existingLink.resource);
            }
            if (!internalOptions?.skipObserverReconcile) {
                await reconcileObserverDemand(existingLink.resource);
                if (
                    passiveStatusJoinedTranscript
                    && isCurrentLink(existingLink)
                    && isStatusEvidenceDemanded(existingLink.demand)
                ) {
                    // Transcript admission already described this observer. Read
                    // status for the joining link even if its files stay quiet.
                    void requestResourceReconciliation(
                        existingLink.resource,
                        new Set([existingLink.identity.linkKey]),
                    ).catch(() => undefined);
                }
            }
            if (input.awaitObserverAdmission && initialRedescription) {
                await initialRedescription;
                const admittedLink =
                    linksBySessionId.get(input.link.sessionId) ?? null;
                if (
                    !admittedLink
                    || admittedLink.identity.linkGeneration
                        !== input.link.linkGeneration
                    || admittedLink.identity.linkKey !== input.link.linkKey
                ) {
                    return { state: 'superseded' } as const;
                }
                return resolveStartedLinkState(admittedLink);
            }
            return resolveStartedLinkState(existingLink);
        }

        const existingResource = resourcesByKey.get(nextResourceKey);
        if (
            existingResource
            && input.link.changeObservation !== undefined
            && existingResource.changeObservation !== null
            && existingResource.changeObservation !== input.link.changeObservation
        ) {
            if (existingLink) {
                await detachLink(existingLink, internalOptions);
            }
            return { state: 'disposition-mismatch' } as const;
        }

        if (existingLink) {
            await detachLink(existingLink, {
                retainResource: existingLink.resource.key === nextResourceKey,
                ...(internalOptions?.skipObserverReconcile ? { skipObserverReconcile: true } : {}),
            });
        }

        const nextResource = getOrCreateResource(
            input.resource,
            input.link.changeObservation,
        );
        if (!nextResource) {
            return { state: 'disposition-mismatch' } as const;
        }
        const nextLink: LinkRecord = {
            identity: input.link,
            resource: nextResource,
            demand: input.demand,
            onFacts: input.onFacts,
        };
        linksBySessionId.set(input.link.sessionId, nextLink);
        addLinkToResource(nextLink);
        let initialRedescription: Promise<void> | null = null;
        if (
            input.link.changeObservation === undefined
            && (
                input.awaitObserverAdmission
                || isObserverDemanded(input.demand)
            )
        ) {
            nextResource.pendingResourceRedescriptionReasons
                |= RESOURCE_REDESCRIPTION_INITIAL;
            initialRedescription = requestResourceRedescription(nextResource);
        }

        if (!internalOptions?.skipObserverReconcile) {
            await reconcileObserverDemand(nextResource);
        }
        if (input.awaitObserverAdmission && initialRedescription) {
            await initialRedescription;
            const admittedLink =
                linksBySessionId.get(input.link.sessionId) ?? null;
            if (
                !admittedLink
                || admittedLink.identity.linkGeneration
                    !== input.link.linkGeneration
                || admittedLink.identity.linkKey !== input.link.linkKey
            ) {
                return { state: 'superseded' } as const;
            }
            return resolveStartedLinkState(admittedLink);
        }
        return resolveStartedLinkState(nextLink);
    }

    function requestFileChangeRedescription(
        resource: ResourceRecord,
        changedFile: string,
    ): void {
        if (
            disposed
            || !resource.active
            || resourcesByKey.get(resource.key) !== resource
            || resource.identity.retirementSignal?.aborted
        ) {
            return;
        }
        if (
            resource.pendingChangedFiles.has(changedFile)
        ) {
            return;
        }
        resource.pendingChangedFiles.add(changedFile);
        requestResourceRedescription(resource);
    }

    function requestTopologyResourceRedescription(
        resource: ResourceRecord,
    ): void {
        if (
            disposed
            || !resource.active
            || resourcesByKey.get(resource.key) !== resource
            || resource.identity.retirementSignal?.aborted
        ) {
            return;
        }
        resource.pendingResourceRedescriptionReasons
            |= RESOURCE_REDESCRIPTION_TOPOLOGY;
        requestResourceRedescription(resource);
    }

    function requestResourceRedescription(
        resource: ResourceRecord,
    ): Promise<void> {
        if (resource.redescriptionPromise) {
            return resource.redescriptionPromise;
        }
        const redescriptionPromise = (async () => {
            // Grouping is authority-free. Defer to the next event-loop turn so
            // sequential and bounded-concurrent admission microtasks join one
            // resource pass. This is scheduling only: no deadline, retry timer,
            // polling cadence, or independent lifecycle is introduced.
            await new Promise<void>((resolve) => {
                setImmediate(resolve);
            });
            while (
                resource.pendingResourceRedescriptionReasons !== 0
                || resource.pendingChangedFiles.size > 0
            ) {
                const redescriptionReasons =
                    resource.pendingResourceRedescriptionReasons;
                const topologyRedescription = (
                    redescriptionReasons & RESOURCE_REDESCRIPTION_TOPOLOGY
                ) !== 0;
                resource.pendingResourceRedescriptionReasons
                    &= ~redescriptionReasons;
                const changedPaths = [...resource.pendingChangedFiles];
                const changedFiles = new Set(changedPaths);
                resource.pendingChangedFiles.clear();
                const knownFiles = new Set([...resource.links].flatMap(link => link.identity.watchFileChanges?.files ?? []));
                const redescribeWholeResource = redescriptionReasons !== 0 || changedPaths.some(file => !knownFiles.has(file));
                const currentLinks = [...resource.links].filter((link) => {
                    if (!isCurrentLink(link) || !isObserverDemanded(link.demand)) {
                        return false;
                    }
                    return redescribeWholeResource
                        || link.identity.watchFileChanges?.files.some(
                            (file) => changedFiles.has(file),
                        ) === true;
                });
                const reconcileResource = params.reconcileResource;
                if (currentLinks.length === 0) {
                    continue;
                }
                if (!reconcileResource) {
                    requestObservedResourceReconciliation(resource);
                    continue;
                }
                const redescribed = await (async () => {
                        const abortController = new AbortController();
                        resource.redescriptionAbortController = abortController;
                        try {
                            const linksByLinkKey = new Map<
                                ExternalAgentObservationLinkKeyV1,
                                LinkRecord[]
                            >();
                            for (const link of currentLinks) {
                                const matching = linksByLinkKey.get(
                                    link.identity.linkKey,
                                );
                                if (matching) {
                                    matching.push(link);
                                } else {
                                    linksByLinkKey.set(
                                        link.identity.linkKey,
                                        [link],
                                    );
                                }
                            }
                            const requestedLinks = [...linksByLinkKey.values()]
                                .map((matching) => matching[0]!);
                            const result = await reconcileResource!({
                                purpose: 'resource_descriptors',
                                resource: resource.identity,
                                links: requestedLinks.map((link) => link.identity),
                                signal: abortController.signal,
                                observation: observationFor(resource, changedPaths, redescriptionReasons !== 0),
                            });
                            if (
                                result.purpose !== 'resource_descriptors'
                                || result.outcomes.length !== requestedLinks.length
                            ) {
                                throw new TypeError(
                                    'External Agent resource descriptor reconciliation returned a mismatched result',
                                );
                            }
                            const redescribed: LinkRedescriptionResult[] = [];
                            for (
                                const [index, outcome]
                                of result.outcomes.entries()
                            ) {
                                const requested = requestedLinks[index]!;
                                const outcomeLinkKey = outcome.kind === 'described'
                                    ? outcome.descriptor.linkKey
                                    : outcome.linkKey;
                                if (outcomeLinkKey !== requested.identity.linkKey) {
                                    throw new TypeError(
                                        'External Agent resource descriptor reconciliation returned a foreign link',
                                    );
                                }
                                const originals = linksByLinkKey.get(
                                    outcomeLinkKey,
                                ) ?? [];
                                if (outcome.kind === 'unavailable') {
                                    for (const original of originals) {
                                        redescribed.push({
                                            original,
                                            result: null,
                                        });
                                    }
                                    continue;
                                }
                                const descriptor = outcome.descriptor;
                                for (const original of originals) {
                                    redescribed.push({
                                        original,
                                        result: {
                                            resource: {
                                                ...resource.identity,
                                                resourceKey:
                                                    descriptor.resourceKey,
                                            },
                                            link: {
                                                ...original.identity,
                                                linkKey: descriptor.linkKey,
                                                changeObservation:
                                                    descriptor.changeObservation,
                                                ...(descriptor.changeObservation
                                                    === 'watch_file_changes'
                                                    ? {
                                                        watchFileChanges:
                                                            descriptor
                                                                .watchFileChanges,
                                                    }
                                                    : {
                                                        watchFileChanges:
                                                            undefined,
                                                    }),
                                            },
                                        },
                                    });
                                }
                            }
                            return redescribed;
                        } finally {
                            if (
                                resource.redescriptionAbortController
                                === abortController
                            ) {
                                resource.redescriptionAbortController = null;
                            }
                        }
                    })();
                const affectedResources = new Set<ResourceRecord>();
                const observerReconcileResources = new Set<ResourceRecord>();
                const evidenceLinkKeysByResource = new Map<
                    ResourceRecord,
                    Set<ExternalAgentObservationLinkKeyV1>
                >();
                const recordEvidenceLink = (link: LinkRecord): void => {
                    if (!isCurrentLink(link) || !isStatusEvidenceDemanded(link.demand)) return;
                    let linkKeys = evidenceLinkKeysByResource.get(link.resource);
                    if (!linkKeys) {
                        linkKeys = new Set();
                        evidenceLinkKeysByResource.set(link.resource, linkKeys);
                    }
                    linkKeys.add(link.identity.linkKey);
                };
                for (const entry of redescribed) {
                    if (
                        disposed
                        || !isCurrentLink(entry.original)
                    ) {
                        continue;
                    }
                    if (!entry.result) {
                        const changedCurrentPath =
                            entry.original.identity.watchFileChanges?.files.some(
                                (file) => changedFiles.has(file),
                            ) === true;
                        if (changedCurrentPath) {
                            affectedResources.add(entry.original.resource);
                            recordEvidenceLink(entry.original);
                            requestTranscriptRefreshForLink(entry.original);
                        }
                        continue;
                    }
                    const watchFileChanges = entry.result.link.watchFileChanges;
                    const changedRedescribedPath =
                        watchFileChanges?.files.some(
                            (file) => changedFiles.has(file),
                        ) === true;
                    const originalFiles =
                        entry.original.identity.watchFileChanges?.files ?? [];
                    const redescribedFiles =
                        watchFileChanges?.files ?? [];
                    const exactFileSetChanged = (
                        originalFiles.length !== redescribedFiles.length
                        || originalFiles.some(
                            (file) => !redescribedFiles.includes(file),
                        )
                    );
                    const directoryContentsChanged = watchFileChanges?.refreshOnDirectoryChanges
                        && (topologyRedescription || watchFileChanges.topologyDirectories?.some(
                            (directory) => changedPaths.some((file) => isCanonicalAbsolutePathInsideRoot(directory, file)),
                        ));
                    if (
                        changedRedescribedPath
                        || directoryContentsChanged
                        || (topologyRedescription && exactFileSetChanged)
                    ) {
                        // Admit the demanded refresh after successful re-description
                        // while the original link is still current. Reconciliation
                        // below may rotate the physical resource and retire that
                        // record before the new link can be used for admission.
                        requestTranscriptRefreshForLink(entry.original);
                    }
                    const originalResource = entry.original.resource;
                    const nextResourceKey = resourceIdentityKey(entry.result.resource);
                    const descriptorUnchanged =
                        originalResource.key === nextResourceKey
                        && entry.original.identity.linkGeneration === entry.result.link.linkGeneration
                        && entry.original.identity.linkKey === entry.result.link.linkKey
                        && entry.original.identity.changeObservation === entry.result.link.changeObservation
                        && watchFileChangesEqual(
                            entry.original.identity.watchFileChanges,
                            entry.result.link.watchFileChanges,
                        );
                    if (!descriptorUnchanged) {
                        await reconcileLink({
                            resource: entry.result.resource,
                            link: entry.result.link,
                            demand: entry.original.demand,
                            onFacts: entry.original.onFacts,
                        }, { skipObserverReconcile: true });
                        observerReconcileResources.add(originalResource);
                    }
                    const current = linksBySessionId.get(entry.result.link.sessionId);
                    if (!current || !isCurrentLink(current)) continue;
                    if (!descriptorUnchanged) {
                        observerReconcileResources.add(current.resource);
                    }
                    affectedResources.add(current.resource);
                    recordEvidenceLink(current);
                }
                // Coalesce watcher/observer demand reconciliation to once per
                // affected resource instead of O(N) per-link tear-down/re-attach.
                for (const affected of observerReconcileResources) {
                    if (affected.links.size === 0 && affected.accounting.size === 0) {
                        await deactivateResource(affected);
                    } else {
                        await reconcileObserverDemand(affected);
                    }
                }
                for (const [affected, linkKeys] of evidenceLinkKeysByResource) {
                    if (!topologyRedescription && linkKeys.size > 0) {
                        void requestResourceReconciliation(affected, linkKeys, 'invalidation').catch(() => undefined);
                    }
                }
                if (
                    topologyRedescription
                    && (
                        resource.pendingResourceRedescriptionReasons
                        & RESOURCE_REDESCRIPTION_TOPOLOGY
                    ) !== 0
                ) {
                    for (const affected of affectedResources) {
                        if (affected !== resource) {
                            requestTopologyResourceRedescription(affected);
                        }
                    }
                    if (!resource.active) {
                        resource.pendingResourceRedescriptionReasons
                            &= ~RESOURCE_REDESCRIPTION_TOPOLOGY;
                    }
                }
            }
        })().finally(() => {
            if (resource.redescriptionPromise === redescriptionPromise) {
                resource.redescriptionPromise = null;
            }
            if (
                disposed
                || !resource.active
                || resourcesByKey.get(resource.key) !== resource
            ) {
                resource.pendingResourceRedescriptionReasons = 0;
                resource.pendingChangedFiles.clear();
                return;
            }
            if (
                resource.pendingResourceRedescriptionReasons !== 0
                || resource.pendingChangedFiles.size > 0
            ) {
                requestResourceRedescription(resource);
            }
        });
        resource.redescriptionPromise = redescriptionPromise;
        void redescriptionPromise.catch(() => undefined);
        return redescriptionPromise;
    }

    return {
        reconcileLink,

        async registerAccountingSource(input: ExternalSessionAccountingSourceDemand): Promise<Disposable & Readonly<{
            observation: Readonly<{ lifetime: AbortSignal }>;
            readObservation(): Readonly<{ lifetime: AbortSignal; changedFiles?: readonly string[] }>;
        }>> {
            if (disposed || input.resource.retirementSignal?.aborted) {
                throw new Error('External accounting observation authority is retired');
            }
            const resource = getOrCreateResource(input.resource, input.changeObservation);
            if (!resource || !resource.active) throw new Error('External accounting observation resource is unavailable');
            const record: AccountingRecord = {
                active: true,
                demand: { ...input, ...(input.watchFileChanges ? { watchFileChanges: {
                    files: [], topologyDirectories: input.watchFileChanges.topologyDirectories,
                } } : {}) },
                watchedFiles: new Set(input.watchFileChanges?.files),
                unreadChanges: null,
            };
            resource.accounting.add(record);
            const release = async (): Promise<void> => {
                if (!record.active) return;
                record.active = false;
                resource.accounting.delete(record);
                record.watchedFiles.clear();
                record.unreadChanges?.clear();
                record.unreadChanges = null;
                if (resource.links.size === 0 && resource.accounting.size === 0) {
                    await deactivateResource(resource);
                } else {
                    await reconcileObserverDemand(resource);
                }
            };
            try {
                await reconcileObserverDemand(resource);
                if (!record.active || !resource.active) throw new Error('External accounting observation authority retired during admission');
            } catch (error) {
                await release();
                throw error;
            }
            return Object.freeze({ dispose: release,
                observation: Object.freeze({ lifetime: resource.observationLifetime.signal }),
                readObservation() {
                    // Each demand consumes its own invalidations. Linked follow
                    // and another source alias cannot acknowledge them for it.
                    if (!record.active) return { lifetime: resource.observationLifetime.signal };
                    const current = observationFor(resource, record.unreadChanges ? [...record.unreadChanges] : [], record.unreadChanges === null);
                    record.unreadChanges = new Set();
                    return current;
                } });
        },

        async reconcileResource(
            identity: ExternalSessionObservationResourceIdentity,
        ): Promise<ResourceReconciliationResult> {
            if (disposed) {
                return { state: 'disposed' };
            }

            const resource = resourcesByKey.get(resourceIdentityKey(identity));
            if (!resource?.active) {
                return { state: 'not-demanded' };
            }

            const requestedLinkKeys = new Set<ExternalAgentObservationLinkKeyV1>();
            for (const link of resource.links) {
                if (isCurrentLink(link) && isReconciliationDemanded(link.demand)) {
                    requestedLinkKeys.add(link.identity.linkKey);
                }
            }
            if (requestedLinkKeys.size === 0) {
                return { state: 'not-demanded' };
            }
            return requestResourceReconciliation(resource, requestedLinkKeys);
        },

        async removeLink(input: ExternalSessionObservationLinkIdentity) {
            const existingLink = linksBySessionId.get(input.sessionId) ?? null;
            if (
                !existingLink
                || existingLink.identity.linkGeneration !== input.linkGeneration
                || existingLink.identity.linkKey !== input.linkKey
            ) {
                return { removed: false } as const;
            }
            await detachLink(existingLink);
            return { removed: true } as const;
        },

        async dispose() {
            if (disposalPromise) {
                return disposalPromise;
            }
            if (disposed && resourcesByKey.size === 0) {
                return;
            }
            disposed = true;
            const pendingDisposal: Promise<void> = Promise.all(
                [...resourcesByKey.values()].map((resource) => deactivateResource(resource)),
            ).then(() => undefined);
            disposalPromise = pendingDisposal;
            try {
                await pendingDisposal;
            } finally {
                if (disposalPromise === pendingDisposal) {
                    disposalPromise = null;
                }
            }
        },
    };
}
