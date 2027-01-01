import { isLocalServiceInventoryTargetV1, projectLocalServiceMachineSummaryV1, type LocalServiceMachineSummaryV1, type LocalServiceSessionProgramSummaryV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { LocalServiceLauncherSnapshotV1Schema, type LocalServiceLauncherScopeV1, type LocalServiceLauncherSnapshotV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { listenerResourceId, type ListenerInventory, type ListenerSocket, type ListenerSocketSnapshot } from '@happier-dev/deployment-protocol/v1/machineServiceAdapters';

import type { RpcHandlerContext } from '@/api/rpc/types';
import { createParkWatch, type ParkWatchResult } from '@/daemon/lifecycle/parkWatch';
import { logger } from '@/ui/logger';
import { getHostWorktreePortsOwner, type WorktreePortsOwner } from '@/workspaces/execution/worktreePorts';

import { assertLocalServiceReadCustody } from '../credentialAdmission';
import type { LocalServiceInventoryLabelSource } from './labels';
import { projectScannedListenerSocket, type LocalServiceInventoryRegistry } from './registry';
import type { NormalizedLocalServiceInventorySnapshot } from './scanner';

export type LocalServiceInventoryWatchResult = ParkWatchResult<NormalizedLocalServiceInventorySnapshot> & Readonly<{
    /** The snapshot the caller holds (`sinceGeneratedAt`), when this owner still has it. */
    base?: NormalizedLocalServiceInventorySnapshot;
}>;

/** The Machine list is its owner's: a read that arrived over a transport passes its `ingress` and is judged here. */
export type LocalServiceInventoryRoutes = Readonly<{
    /** In-process source for an already admitted bundled Machine service. */
    listenerInventory: ListenerInventory;
    getSummary?(ingress?: RpcHandlerContext): Promise<LocalServiceMachineSummaryV1>;
    /** Latest observation, including silent timestamp updates, without awaiting a new scan. */
    readCurrentSnapshot(): NormalizedLocalServiceInventorySnapshot;
    getSnapshot(ingress?: RpcHandlerContext): Promise<NormalizedLocalServiceInventorySnapshot>;
    refreshSnapshot(ingress?: RpcHandlerContext): Promise<NormalizedLocalServiceInventorySnapshot>;
    /**
     * Park until the inventory changes (the push half of local-service freshness).
     *
     * This is the only production consumer of the registry's event producer. A caller keeps one
     * watch outstanding for as long as its surface is mounted and re-arms on each answer, so the
     * client never runs a refresh timer. `sinceGeneratedAt` closes the gap between the caller's
     * snapshot read and its first watch: a snapshot produced after the one the caller holds is
     * answered immediately instead of waiting for the next change.
     */
    watchSnapshot(input?: Readonly<{
        sinceGeneratedAt?: number;
        /** Retain producer demand until cancellation, across material value replies. */
        observationOnly?: boolean;
        launcherScopes?: readonly LocalServiceLauncherScopeV1[];
        signal?: AbortSignal;
    }>, ingress?: RpcHandlerContext): Promise<LocalServiceInventoryWatchResult>;
    watchSessionProgramSummary(input: Readonly<{
        sessionId: string;
        includePrograms?: true;
        held?: LocalServiceSessionProgramSummaryV1;
        signal?: AbortSignal;
    }>, ingress?: RpcHandlerContext): Promise<ParkWatchResult<LocalServiceSessionProgramSummaryV1>>;
    /** The same parked owner, restricted to the caller's already-admitted launcher projection. */
    watchLauncherSnapshot(input: Readonly<{
        targets: LocalServiceLauncherSnapshotV1['targets'];
        worktreePorts?: LocalServiceLauncherSnapshotV1['worktreePorts'];
        readSnapshot(): Promise<LocalServiceLauncherSnapshotV1>;
        launcherScopes?: readonly LocalServiceLauncherScopeV1[];
        signal?: AbortSignal;
    }>): Promise<ParkWatchResult<LocalServiceLauncherSnapshotV1>>;
    /** Live count of parked watchers. The scan loop follows this rather than running unconditionally. */
    watcherCount(): number;
    patchLabel(input: Readonly<{
        inventoryId: string;
        label: Readonly<{ text: string }>;
        source: LocalServiceInventoryLabelSource;
        now: number;
    }>): Promise<Readonly<{ ok: true } | { ok: false; reason: 'unknown_inventory_entry' }>>;
}>;

export function createLocalServiceInventoryRoutes(input: Readonly<{
    registry: LocalServiceInventoryRegistry;
    /** Whose Machine this is; without it no read that arrived over a transport is answered. */
    accountId?: string;
    machineId?: string;
    worktreePorts?: Pick<WorktreePortsOwner, 'subscribe'>;
    getSummary?: () => LocalServiceMachineSummaryV1;
    refreshSnapshot?: () => Promise<NormalizedLocalServiceInventorySnapshot>;
    /**
     * Bring the snapshot up to date when a reader arrives without a parked watch. The scan loop
     * follows watchers, so a plain snapshot read is the one path that can otherwise observe an
     * inventory nobody has scanned. Coalesced by the same single flight as `refreshSnapshot`.
     */
    ensureFreshSnapshot?: () => Promise<void>;
    ensureFreshListeners?: () => Promise<void>;
    isInventoryEnabled?: () => boolean;
    /** Fired whenever the parked-watcher count changes, so the runtime can follow demand. */
    onWatcherCountChanged?: (count: number) => void;
    observeLauncherScopes?: (scopes: readonly LocalServiceLauncherScopeV1[], signal?: AbortSignal) => Promise<() => void>;
}>): LocalServiceInventoryRoutes & Readonly<{ hasLifecycleDemand(): boolean; hasListenerDemand(): boolean }> {
    const watches = createParkWatch({ onWatcherCountChanged: input.onWatcherCountChanged });
    const listenerWatches = createParkWatch({ onWatcherCountChanged: input.onWatcherCountChanged });
    const listenerSnapshots = new WeakMap<NonNullable<ReturnType<LocalServiceInventoryRegistry['readListenerScan']>>,
        Readonly<{ source: NormalizedLocalServiceInventorySnapshot; result: ListenerSocketSnapshot }>>();
    const readListenerSnapshot = (): ListenerSocketSnapshot => {
        const scan = input.registry.readListenerScan();
        if (!scan || input.isInventoryEnabled?.() === false) return null;
        const source = input.registry.getSnapshot();
        const cached = listenerSnapshots.get(scan);
        if (cached?.source === source) return cached.result;
        const sockets = new Map<string, ListenerSocket>();
        for (const entry of scan.entries) {
            const scannedSocket = projectScannedListenerSocket(entry);
            if (!scannedSocket) continue;
            const name = input.registry.readScannedEntryLabels(entry).find(label => label.source === 'user')?.text.trim();
            const socket = name ? { ...scannedSocket, name } : scannedSocket;
            const id = listenerResourceId(socket);
            const existing = sockets.get(id);
            if (!existing) sockets.set(id, socket);
            else if (existing.pid !== socket.pid) sockets.set(id, { ...existing, pid: undefined });
        }
        const result = { sockets, complete: scan.coverage === 'complete' };
        listenerSnapshots.set(scan, { source, result });
        return result;
    };
    let subscribedLaunchers = 0;
    const readFor = async <T>(ingress: RpcHandlerContext | undefined, read: () => T | Promise<T>): Promise<T> => {
        if (!ingress) return await read();
        const scope = { accountId: input.accountId, machineId: input.machineId ?? '', context: ingress };
        await assertLocalServiceReadCustody(scope, 'machine_inventory');
        const value = await read();
        // A caller that left while the read was running gets no answer.
        await assertLocalServiceReadCustody(scope, 'machine_inventory');
        return value;
    };

    return {
        listenerInventory: {
            async read() {
                await input.ensureFreshListeners?.();
                return readListenerSnapshot();
            },
            observe(listener) {
                const unsubscribe = input.registry.subscribe(() => listener(readListenerSnapshot()));
                const releaseDemand = listenerWatches.retainDemand();
                return () => { unsubscribe(); releaseDemand(); };
            },
        },
        getSummary: ingress => readFor(ingress, input.getSummary ?? (() => projectLocalServiceMachineSummaryV1(input.registry.getSnapshot()))),
        readCurrentSnapshot: input.registry.getSnapshot,
        getSnapshot: ingress => readFor(ingress, async () => {
            await input.ensureFreshSnapshot?.();
            return input.registry.getSnapshot();
        }),
        refreshSnapshot: ingress => readFor(ingress, async () =>
            input.refreshSnapshot ? await input.refreshSnapshot() : input.registry.getSnapshot()),
        watchSnapshot: (request = {}, ingress) => readFor(ingress, async () => {
            if (request.signal?.aborted) return { changed: false };
            const release = request.launcherScopes?.length
                ? await input.observeLauncherScopes?.(request.launcherScopes, request.signal) : undefined;
            try {
                if (request.observationOnly) {
                    // The same parking owner counts this mounted lifetime. Material
                    // events wake value readers, never release the consumer's demand.
                    return await watches.parkWatch({
                        isNewer: () => false,
                        subscribe: () => () => {},
                        read: input.registry.getSnapshot,
                        signal: request.signal,
                    });
                }
                const held = input.registry.getSnapshot();
                const base = held.generatedAt === request.sinceGeneratedAt ? held : undefined;
                if (input.ensureFreshSnapshot) await input.ensureFreshSnapshot();
                const result = await watches.parkWatch({
                    isNewer: () => typeof request.sinceGeneratedAt === 'number'
                        && input.registry.getSnapshot().generatedAt > request.sinceGeneratedAt,
                    subscribe: input.registry.subscribe,
                    read: input.registry.getSnapshot,
                    signal: request.signal,
                });
                return result.changed && base ? { ...result, base } : result;
            } finally { release?.(); }
        }),
        async watchSessionProgramSummary(request, ingress) {
            const guest = await assertLocalServiceReadCustody(
                { accountId: input.accountId, machineId: input.machineId ?? '', context: ingress },
                { sessionProgramSummaryId: request.sessionId },
            ) !== undefined;
            // Whoever asks for the programs and holds no answer yet gets what runs now. The count
            // and every later watch stay passive and never scan.
            if (request.includePrograms && !request.held) await input.ensureFreshSnapshot?.();
            let previousPrograms: ReturnType<typeof input.registry.getSnapshot>['backgroundPrograms'];
            let previousFailures: ReturnType<typeof input.registry.getSnapshot>['recordedProgramFailures'];
            let previousRefreshUnavailable: boolean | undefined;
            let previousEntries: ReturnType<typeof input.registry.getSnapshot>['entries'] | undefined;
            let summary: LocalServiceSessionProgramSummaryV1 = {
                runningCount: 0, ports: [], ...(request.includePrograms ? { programs: [] } : {}),
            };
            const isNewer = () => {
                const { backgroundPrograms: programs, recordedProgramFailures, entries: inventoryEntries,
                    refreshState } = input.registry.getSnapshot();
                const refreshUnavailable = refreshState === 'error';
                const failures = guest ? undefined : recordedProgramFailures;
                // A guest opens ports from the launcher list, so only the ports listed there count for them.
                const entries = guest ? inventoryEntries : undefined;
                if (programs !== previousPrograms || failures !== previousFailures || entries !== previousEntries
                    || refreshUnavailable !== previousRefreshUnavailable) {
                    previousRefreshUnavailable = refreshUnavailable;
                    previousPrograms = programs;
                    previousFailures = failures;
                    previousEntries = entries;
                    const listedIds = entries && new Set(entries.filter(entry => isLocalServiceInventoryTargetV1(entry)).map(entry => entry.id));
                    let runningCount = 0;
                    let exitedCount = 0;
                    let hasUnlistedProgram = false;
                    const ports = new Set<number>();
                    const projectedPrograms: LocalServiceSessionProgramSummaryV1['programs'] =
                        request.includePrograms ? [] : undefined;
                    for (const program of programs ?? []) {
                        if (program.sessionId !== request.sessionId) continue;
                        runningCount += 1;
                        const programPorts = listedIds ? program.ports.filter(port => listedIds.has(port.inventoryId)) : program.ports;
                        hasUnlistedProgram ||= programPorts.length === 0;
                        for (const port of programPorts) ports.add(port.port);
                        projectedPrograms?.push({ id: program.id, label: program.label,
                            ...(program.pid === undefined ? {} : { pid: program.pid }),
                            ports: programPorts.map(({ inventoryId, port }) => ({ inventoryId, port })),
                        });
                    }
                    for (const failure of failures ?? []) {
                        if (failure.sessionId === request.sessionId) exitedCount += 1;
                    }
                    summary = {
                        // The guest notice compares this count with the Session's visible ports.
                        runningCount: guest ? ports.size + Number(hasUnlistedProgram) : runningCount,
                        ...(exitedCount > 0 ? { exitedCount } : {}),
                        ...(refreshUnavailable ? { refreshUnavailable: true } : {}),
                        ports: [...ports].sort((a, b) => a - b),
                        ...(projectedPrograms ? { programs: projectedPrograms.sort((a, b) => a.id.localeCompare(b.id)) } : {}),
                    };
                }
                return !sameStrictJsonValue(summary, request.held);
            };
            return watches.parkWatch({
                passive: true,
                isNewer,
                subscribe: listener => input.registry.subscribe(() => { if (isNewer()) listener(); }),
                read: () => summary,
                signal: request.signal,
            });
        },
        async watchLauncherSnapshot(request) {
            if (request.signal?.aborted) return { changed: false };
            // Declaration enrollment may wait for Home. The cached native lifecycle
            // projection can already answer and must be able to park independently.
            const scopeObservation = request.launcherScopes?.length
                ? input.observeLauncherScopes?.(request.launcherScopes, request.signal).catch(error => {
                    logger.debug('[DAEMON RUN] Launcher declaration observation failed', error);
                }) : undefined;
            let releasePorts: (() => void) | undefined;
            let wakePorts: (() => void) | undefined;
            let dirty = false;
            const changed = () => { dirty = true; wakePorts?.(); };
            const releaseInventory = input.registry.subscribe(changed);
            // Lifecycle events can update an enrolled projection before its
            // first read parks. The mounted scan loop still follows parked demand.
            subscribedLaunchers += 1;
            const wireComparison = { omitUndefinedObjectMembers: true } as const;
            try {
                while (!request.signal?.aborted) {
                    dirty = false;
                    // The held projection has crossed schema parsing and JSON transport.
                    // Compare the same facts the client can actually receive and echo.
                    const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await request.readSnapshot());
                    if (!sameStrictJsonValue(snapshot.targets, request.targets, wireComparison)
                        || !sameStrictJsonValue(snapshot.worktreePorts, request.worktreePorts, wireComparison)) {
                        return { changed: true, snapshot };
                    }
                    // The admitted projection supplies the root, never the caller's echoed baseline.
                    // No opted-in selected root means no assignment-owner subscription or work.
                    if (!releasePorts && snapshot.worktreePorts) {
                        releasePorts = await (input.worktreePorts ?? getHostWorktreePortsOwner())
                            .subscribe({ rootPath: snapshot.worktreePorts.rootPath }, changed);
                        // Root resolution is asynchronous: catch a change before enrollment once.
                        dirty = true;
                    }
                    const result = await watches.parkWatch({
                        isNewer: () => dirty,
                        subscribe(listener) {
                            wakePorts = listener;
                            return () => { wakePorts = undefined; };
                        },
                        read: () => undefined,
                        signal: request.signal,
                    });
                    if (!result.changed) return { changed: false };
                    // Unrelated Machine activity stays inside the owner. Only a material
                    // change to this requester's projection can settle the remote watch.
                }
                return { changed: false };
            } finally {
                releaseInventory();
                subscribedLaunchers -= 1;
                releasePorts?.();
                void scopeObservation?.then(release => release?.());
            }
        },
        watcherCount() {
            return watches.watcherCount();
        },
        hasListenerDemand() {
            return listenerWatches.watcherCount() > 0;
        },
        hasLifecycleDemand() {
            return subscribedLaunchers > 0 || watches.watcherCount() > 0;
        },
        async patchLabel(patch) {
            return input.registry.applyLabelPatch({
                inventoryId: patch.inventoryId,
                text: patch.label.text,
                source: patch.source,
                updatedAt: patch.now,
            });
        },
    };
}
