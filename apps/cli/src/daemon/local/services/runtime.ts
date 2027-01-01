import { resolveCliFeatureDecision, type CliServerFeaturesSnapshot } from '@/features/featureDecisionService';
import { startSingleFlightIntervalLoop, type SingleFlightIntervalLoopHandle } from '@/daemon/lifecycle/singleFlightIntervalLoop';
import { listSessionMarkers } from '@/daemon/sessionRegistry';
import { logger } from '@/ui/logger';
import type { SessionHeldAgentProcesses } from './sessionHeldAgents';
import { hasUncertainLocalServiceNativeCustodyV1, isLocalServiceStateRunningV1, type LocalServiceLaunchTargetV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { projectLocalServiceMachineSummaryV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import type { LocalServiceMachineSummaryV1 } from '@happier-dev/protocol/local/services/inventory';
import { DEFAULT_LOCAL_SERVICE_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/localServiceCapabilities';
import type { FeatureDecision } from '@happier-dev/protocol';
import { isLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';
import type { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import type { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { invalidateProcessLaunchDiscovery, subscribeProcessLaunchDiscovery } from '@/processes/launchNotification';
import type { HappierProcessRootSource } from '@/daemon/processes/roots/listHappierProcessRoots';
import type { TerminalPtySessionManager } from '@/terminal/pty/sessions';
import { localServiceFactsSnapshot, resolveLocalServiceOwnership } from '@/daemon/processes/ownership/resolveLocalServiceOwnership';
import { waitForChangeOrDeadline } from '@/daemon/lifecycle/waitForChangeOrDeadline';
import { isDeepStrictEqual } from 'node:util';

import { createLocalServiceInventoryAnnotationsFileStore } from './inventory/annotationsFile';
import {
    createLocalServiceInventoryRegistry,
    indexSessionRunnerChildPids,
    projectSessionBackgroundPrograms,
    stopSessionBackgroundProgram,
    type LocalServiceInventoryAnnotationStore,
    type LocalServiceInventoryRegistry,
    type LocalServiceInventoryScanScope,
} from './inventory/registry';
import type { ProcessTreeTerminationInput, ProcessTreeTerminationResult } from '@/processes/terminate/terminateProcessTree';
import { createLocalServiceInventoryRoutes, type LocalServiceInventoryRoutes } from './inventory/routes';
import {
    createLocalServicePreviewRegistry,
    registerLocalServicePreview,
    refreshManagedLocalServicePreviewOccurrences,
    unregisterLocalServicePreview,
    type LocalServicePreviewRegistry,
} from './preview/registry';
import { createLocalServicePreviewRoutes, type LocalServicePreviewRoutes } from './preview/routes';
import type { LocalServicePreviewServerInput } from './preview/serverRoutes';
import { createLocalServiceActionRoutes, type LocalServiceActionRoutes } from './actions/routes';
import {
    createTerminateDetectedService,
} from './actions/terminate';
import { createOsProcessControl } from './actions/osProcessControl';
import { createLocalServiceLauncherFeed, type LocalServiceRunTargetsProvider } from './launch/feed';
import { createLocalServiceDeclarationWatch } from './launch/declarationWatch';
import { isWorkspacePathWithin } from './inventory/provenance';
import {
    createLocalServiceLauncherLeafRoutes,
    createLocalServiceLauncherHistoryStore,
} from './launch/leaves';
import { createLocalServiceLauncherRoutes, type LocalServiceLauncherRoutes } from './launch/routes';
import { createProjectServiceDeclarationStarter, type ProjectServiceDeclarationStarterInput } from './launch/projectDeclarations';
import {
    normalizeLocalServiceScan,
    type LocalServiceInventoryDiagnostic,
    type LocalServiceListenerFact,
    type NormalizedLocalServiceInventorySnapshot,
} from './inventory/scanner';
import type {
    LocalServiceWorkspaceFact,
} from './inventory/provenance';
import {
    mergeLocalServiceWorkspaceFacts,
    resolveLocalServiceWorkspaceFactsFromSessionMarkers,
    readSessionWorkspacePaths,
    type LocalServiceWorkspaceFactsSnapshot,
} from './inventory/workspaces';
import {
    getSharedTerminalProcessRegistry,
    type TerminalProcessRegistry,
} from './inventory/terminalRegistry';
import { discoverLocalServiceRunTargets, type LocalServiceRunTargetDiscoveryOptions } from './launch/runTargets';
import type { scanPlatformLocalServices, LocalServicesScanResult } from './inventory/platform/scan';
import type { LocalPageTitleEnricher } from './inventory/pageTitle';
import {
    createLocalServiceEndpointEnricher,
    type LocalServiceEndpointEnricher,
} from './inventory/endpoint';
import {
    createHostedWebStaticAssetLifecycle,
    type HostedWebStaticAssetLifecycle,
    type HostedWebStaticAssetLifecycleContribution,
    type HostedWebStaticAssetLifecycleOptions,
    type HostedWebStaticAssetLifecycleSyncResult,
} from './plugins/staticAssets/lifecycle';

type LocalServicesScanner = (options?: Parameters<typeof scanPlatformLocalServices>[0]) => Promise<LocalServicesScanResult>;

type LocalServiceWorkspaceFactsSource = readonly LocalServiceWorkspaceFact[] | LocalServiceWorkspaceFactsSnapshot;
type LocalServiceWorkspaceFactsProvider = (
    /** Whose Account rows qualify accepted Projects; the daemon's own when absent. */
    account?: LocalServiceRunTargetDiscoveryOptions['projectDefinitionAccount'],
) => Promise<LocalServiceWorkspaceFactsSource> | LocalServiceWorkspaceFactsSource;

export type LocalServicesDaemonRuntime = Readonly<{
    inventoryRegistry: LocalServiceInventoryRegistry;
    previewRegistry: LocalServicePreviewRegistry;
    /**
     * The shared terminal->port registration store. Daemon startup hands this same
     * instance to the terminal RPC handlers so spawn-time registration writes to the
     * exact store the scanner queries.
     */
    terminalRegistry: TerminalProcessRegistry;
    inventoryRoutes: LocalServiceInventoryRoutes;
    launcherRoutes: LocalServiceLauncherRoutes;
    previewRoutes: LocalServicePreviewRoutes;
    actionRoutes: LocalServiceActionRoutes;
    /** Existing native listener execution, after the containing Action's approval. */
    terminateDetectedService: ReturnType<typeof createTerminateDetectedService>;
    /** Actual starter installation only; host-port currentness and feature admission remain with the host. */
    hasProjectServiceStarter(): boolean;
    refreshInventoryNow(request?: Readonly<{ stage: 'native'; signal?: AbortSignal } | { stage: 'presentation' }>): Promise<NormalizedLocalServiceInventorySnapshot>;
    getSummary(): LocalServiceMachineSummaryV1;
    /** Passive projection observer; only live inventory readers demand periodic scans. */
    subscribeSummary(subscriber: (summary: LocalServiceMachineSummaryV1) => void): () => void;
    syncHostedWebStaticAssets(
        contributions: readonly HostedWebStaticAssetLifecycleContribution[],
    ): Promise<HostedWebStaticAssetLifecycleSyncResult>;
    hostedWebStaticAssetsSnapshot(): HostedWebStaticAssetLifecycleSyncResult;
    stopHostedWebStaticAssets(): Promise<void>;
    stop(): Promise<void>;
}>;

function markSnapshotEntriesStale(
    snapshot: NormalizedLocalServiceInventorySnapshot,
): NormalizedLocalServiceInventorySnapshot['entries'] {
    return snapshot.entries.map((entry) => (
        entry.state === 'gone'
            ? entry
            : { ...entry, state: 'stale' as const }
    ));
}

/**
 * The gate's own account of why this refresh did not scan. `enabled` here means the feature id
 * resolved enabled but the daemon-local gate refused, which is the deterministic test injection.
 */
function inventoryGateDiagnostic(decision: FeatureDecision): LocalServiceInventoryDiagnostic {
    return {
        code: decision.state === 'enabled'
            ? 'local_services_inventory_feature_disabled'
            : `local_services_inventory_${decision.blockerCode}`,
        severity: 'info',
    };
}

function disabledInventorySnapshot(input: Readonly<{
    previous: NormalizedLocalServiceInventorySnapshot;
    machineId: string;
    now: number;
    diagnostic: LocalServiceInventoryDiagnostic;
}>): NormalizedLocalServiceInventorySnapshot {
    return {
        ...input.previous,
        machineId: input.previous.machineId === 'unknown' ? input.machineId : input.previous.machineId,
        generatedAt: input.now,
        refreshState: 'idle',
        entries: markSnapshotEntriesStale(input.previous),
        diagnostics: [input.diagnostic],
    };
}

const LOCAL_SERVICE_LISTENER_SCAN_FAILURE_CODES = new Set([
    'darwin_lsof_scan_failed',
    'linux_procfs_scan_failed',
    'windows_netstat_scan_failed',
]);
function hasAuthoritativeListenerFacts(input: Readonly<{
    listeners: readonly LocalServiceListenerFact[];
    diagnostics: readonly LocalServiceInventoryDiagnostic[];
}>): boolean {
    if (input.listeners.length > 0) return true;
    return !input.diagnostics.some((diagnostic) => (
        LOCAL_SERVICE_LISTENER_SCAN_FAILURE_CODES.has(diagnostic.code)
    ));
}

function nonAuthoritativeInventorySnapshot(input: Readonly<{
    previous: Omit<NormalizedLocalServiceInventorySnapshot, 'entries'>;
    machineId: string;
    now: number;
    diagnostics: readonly LocalServiceInventoryDiagnostic[];
}>): Omit<NormalizedLocalServiceInventorySnapshot, 'entries'> {
    return {
        ...input.previous,
        machineId: input.previous.machineId === 'unknown' ? input.machineId : input.previous.machineId,
        generatedAt: input.now,
        refreshState: 'error',
        diagnostics: input.diagnostics,
    };
}

function emptyHostedWebStaticAssetSnapshot(): HostedWebStaticAssetLifecycleSyncResult {
    return Object.freeze({
        active: Object.freeze([]),
        diagnostics: Object.freeze([]),
    });
}

function hostedWebStaticAssetsUnavailableSnapshot(
    contributions: readonly HostedWebStaticAssetLifecycleContribution[],
): HostedWebStaticAssetLifecycleSyncResult {
    return Object.freeze({
        active: Object.freeze([]),
        diagnostics: Object.freeze(contributions.map((contribution) => Object.freeze({
            severity: 'error' as const,
            code: 'static_asset_server_start_failed' as const,
            pluginId: contribution.pluginId,
            contributionId: contribution.contributionId,
            diagnostics: Object.freeze(['hosted_web_static_asset_lifecycle_unavailable']),
        }))),
    });
}

async function readDaemonSessionWorkspaceFacts(machineId: string): Promise<readonly LocalServiceWorkspaceFact[]> {
    return resolveLocalServiceWorkspaceFactsFromSessionMarkers(await listSessionMarkers(), machineId);
}

export function createLocalServicesDaemonRuntime(params: Readonly<{
    machineId: string;
    serverId?: string;
    accountId?: string;
    projectDefinitionAccount?: import('./launch/runTargets').LocalServiceRunTargetDiscoveryOptions['projectDefinitionAccount'];
    previewServer?: LocalServicePreviewServerInput;
    processEnv?: NodeJS.ProcessEnv;
    inventoryEnabled?: () => boolean;
    /**
     * Provider for the daemon's server-features snapshot. `localServices.inventory` is now
     * server-represented, so the inventory gate must respect the server decision (mirrors the
     * connected-service quotas daemon gate). The runtime refreshes this on each inventory tick
     * and caches the latest result; when it returns undefined or fails the decision is
     * fail-closed and the daemon does not scan. Ignored when `inventoryEnabled` is supplied
     * (tests inject a deterministic gate directly).
     */
    resolveServerFeaturesSnapshot?: () => Promise<CliServerFeaturesSnapshot | undefined> | CliServerFeaturesSnapshot | undefined;
    scan?: LocalServicesScanner;
    /** Restart-durable store for user labels and forget-suppressions; defaults to the daemon's home-dir file. */
    inventoryAnnotations?: LocalServiceInventoryAnnotationStore;
    now?: () => number;
    pageTitleEnricher?: LocalPageTitleEnricher;
    endpointEnricher?: LocalServiceEndpointEnricher;
    refreshIntervalMs?: number;
    staleAfterMs?: number;
    startLoop?: boolean;
    onError?: (error: unknown) => void;
    workspaceFacts?: LocalServiceWorkspaceFactsProvider;
    terminalRegistry?: TerminalProcessRegistry;
    readRecordedProgramFailures?: TerminalPtySessionManager['readRecordedProgramFailures'];
    processOwnershipRuntime?: ReturnType<typeof createProcessOwnershipRuntime>;
    /** Each tracked Session's holder and held Agent; they are never listed as that Session's programs. */
    sessionHeldAgents?: () => readonly SessionHeldAgentProcesses[];
    readEndedProcessRoots?: () => readonly HappierProcessRootSource[];
    /** The daemon's tracked Session map also identifies its lifecycle notifications. */
    sessionProcessSource?: object;
    /** Active Session lifetimes seed the scan even when they have no sockets. */
    activeSessionProcessPids?: () => readonly number[];
    internalProcessPids?: () => readonly number[];
    internalEndpointUrls?: () => readonly string[];
    runTargets?: LocalServiceRunTargetsProvider;
    projectServiceStarter?: ProjectServiceDeclarationStarterInput;
    projectManagedServices?: Pick<ReturnType<typeof createManagedServicesOwner>, 'listProjectServices' | 'resolveProjectService' | 'resolveProjectServiceDeclaration' | 'readProcessRoots'>
        & Partial<Pick<ReturnType<typeof createManagedServicesOwner>, 'activity' | 'restoreProjectServices'>>;
    resolveSessionWorkspacePaths?: (sessionId: string) => Promise<readonly string[]> | readonly string[];
    hostedWebStaticAssets?: Omit<HostedWebStaticAssetLifecycleOptions, 'registerPreview' | 'unregisterPreview'>;
    /** Optional process-tree termination seam for tests; defaults to canonical `terminateProcessTree`. */
    stopBackgroundProgramTree?: (input: ProcessTreeTerminationInput) => Promise<ProcessTreeTerminationResult>;
}>): LocalServicesDaemonRuntime {
    // User labels and "forget" decisions are the only inventory state a scan cannot rediscover, so
    // they outlive the process (tunnels audit §4.8). Tests inject their own store; a test that
    // injects a deterministic `scan` gets no persistence at all rather than writing to a real home.
    const inventoryAnnotations: LocalServiceInventoryAnnotationStore | undefined = params.inventoryAnnotations
        ?? (params.scan ? undefined : createLocalServiceInventoryAnnotationsFileStore());
    const inventoryRegistry = createLocalServiceInventoryRegistry(
        inventoryAnnotations ? { annotations: inventoryAnnotations } : {},
    );
    // Shared daemon-process terminal->port registry: the same instance the PTY session
    // manager writes to on spawn. The scanner consults it for deterministic, attributed
    // workspace scoping. Defaults to the process singleton; tests inject a fresh one.
    const terminalRegistry = params.terminalRegistry ?? getSharedTerminalProcessRegistry();
    const processEnv = params.processEnv ?? process.env;
    const now = params.now ?? (() => Date.now());
    const previewRegistry = createLocalServicePreviewRegistry(() => {
        // Record this change through the same publisher as scans and managed
        // activity, so the next unchanged scan cannot announce it a second time.
        void publishInventorySnapshot(undefined, true).catch(params.onError ?? (error => {
            logger.debug('[DAEMON RUN] Preview inventory publication failed', error);
        }));
    });
    const scan: LocalServicesScanner = params.scan ?? (async options => {
        const { scanPlatformLocalServices } = await import('./inventory/platform/scan');
        return scanPlatformLocalServices(options);
    });
    const endpointCancellation = new AbortController();
    const endpointEnricher = params.endpointEnricher ?? (params.scan ? null : createLocalServiceEndpointEnricher({
        now, signal: endpointCancellation.signal,
    }));
    const workspaceFacts = params.workspaceFacts
        ?? (params.scan ? undefined : async () => await readDaemonSessionWorkspaceFacts(params.machineId));
    const readWorkspaceFacts = async (
        account?: LocalServiceRunTargetDiscoveryOptions['projectDefinitionAccount'],
    ): Promise<LocalServiceWorkspaceFactsSnapshot> => {
        const source = await workspaceFacts?.(account);
        return source && 'facts' in source ? source : { facts: source ?? [], acceptedWorkspaceRefs: [], diagnostics: [] };
    };
    const staleAfterMs = params.staleAfterMs ?? DEFAULT_LOCAL_SERVICE_CAPABILITIES.inventory.staleAfterMs;
    // `localServices.inventory` is server-represented (default-allow): the server is the gate.
    // Detailed scans refresh the server-features snapshot. The socket-only loop reuses
    // it while inventory is enabled and retries on its normal cadence when disabled or
    // unresolved. With no snapshot the gate fails closed and the daemon does not scan.
    let cachedServerFeaturesSnapshot: CliServerFeaturesSnapshot | undefined;
    const resolveDecision = (): FeatureDecision => resolveCliFeatureDecision({
        featureId: 'localServices.inventory',
        env: processEnv,
        ...(cachedServerFeaturesSnapshot ? { serverSnapshot: cachedServerFeaturesSnapshot } : {}),
    });
    const isInventoryEnabled = params.inventoryEnabled ?? (() => resolveDecision().state === 'enabled');
    const summarySubscribers = new Set<(summary: LocalServiceMachineSummaryV1) => void>();
    let summary: LocalServiceMachineSummaryV1 = { v: 1, state: 'unknown' };
    let publishedLauncherTargets: readonly LocalServiceLaunchTargetV1[] = [];
    const publishInventorySummary = (snapshot: NormalizedLocalServiceInventorySnapshot): void => {
        const inventory = projectLocalServiceMachineSummaryV1(snapshot);
        // Endpoint-free managed services only exist in the launcher projection.
        const next = inventory.state !== 'ready' ? inventory : {
            ...inventory,
            runningCount: inventory.runningCount + publishedLauncherTargets.filter(target =>
                target.source === 'managed_service' && target.endpointKind === 'none'
                && isLocalServiceStateRunningV1(target.serviceState) && !hasUncertainLocalServiceNativeCustodyV1(target)).length,
        };
        if (summary.state === next.state && (
            summary.state !== 'ready' || next.state !== 'ready' || summary.runningCount === next.runningCount
        )) return;
        summary = next;
        for (const subscriber of summarySubscribers) subscriber(summary);
    };
    const unsubscribeInventorySummary = inventoryRegistry.subscribe(() => publishInventorySummary(inventoryRegistry.getSnapshot()));
    // Refresh the cached server-features snapshot from the daemon-supplied provider. Best-effort:
    // a thrown/failed provider keeps the previous snapshot (or none), so the gate stays fail-closed
    // rather than flapping. Skipped entirely when a deterministic `inventoryEnabled` gate is set.
    const refreshServerFeaturesSnapshot = async (): Promise<void> => {
        if (params.inventoryEnabled || !params.resolveServerFeaturesSnapshot) return;
        try {
            const next = await params.resolveServerFeaturesSnapshot();
            if (next) cachedServerFeaturesSnapshot = next;
        } catch (error) {
            params.onError?.(error);
        }
    };
    const previewRoutes = createLocalServicePreviewRoutes({
        get machineId() { return params.machineId; },
        serverId: params.serverId,
        accountId: params.accountId,
        server: params.previewServer,
        registry: previewRegistry,
        inventoryRegistry,
        projectManagedServices: params.projectManagedServices,
        ...(endpointEnricher ? { endpointEnricher } : {}),
        signal: endpointCancellation.signal,
        now,
    });
    const hostedWebStaticAssets: HostedWebStaticAssetLifecycle | null = params.hostedWebStaticAssets
        ? createHostedWebStaticAssetLifecycle({
            ...params.hostedWebStaticAssets,
            registerPreview: async (resource, occurrence) => {
                const registered = registerLocalServicePreview(previewRegistry, resource, occurrence);
                if (!registered.ok) throw new Error(registered.reasonCode);
                // Activation owns publication. Snapshot readers only observe its result.
                const published = await previewRoutes.openOrCreate({
                    machineId: params.machineId,
                    ...(resource.sessionId ? { sessionId: resource.sessionId } : {}),
                    launchTargetId: resource.previewId,
                });
                if (!published.ok) throw new Error(published.reasonCode);
                return registered;
            },
            unregisterPreview: async (previewId) => {
                try {
                    const result = await previewRoutes.revoke({ machineId: params.machineId, previewId });
                    if (!result.ok) throw new Error(result.reasonCode);
                } catch (error) {
                    // The static asset lifecycle closes the listener even if Home is unavailable.
                    unregisterLocalServicePreview(previewRegistry, previewId);
                    throw error;
                }
            },
        })
        : null;

    let lastWorkspaceFacts: Readonly<{
        facts: readonly LocalServiceWorkspaceFact[];
        diagnostics: readonly LocalServiceInventoryDiagnostic[];
    }> | undefined;
    const runInventoryRefresh = async (
        scope: LocalServiceInventoryScanScope,
        onNative: (snapshot: NormalizedLocalServiceInventorySnapshot) => void,
    ): Promise<NormalizedLocalServiceInventorySnapshot> => {
        const previous = inventoryRegistry.getSnapshot();
        const publish = async (snapshot: Parameters<typeof inventoryRegistry.replaceSnapshot>[0], scanUnavailable?: true) => {
            if (scope !== 'listeners') return await publishInventorySnapshot(snapshot, false, { scanScope: scope, scanUnavailable });
            inventoryRegistry.replaceSnapshot(snapshot, { scanScope: scope, scanUnavailable });
            return inventoryRegistry.getSnapshot();
        };
        const publishNonAuthoritativeInventory = async (diagnostics: readonly LocalServiceInventoryDiagnostic[], generatedAt: number) => {
            const { entries, ...previous } = inventoryRegistry.getSnapshot();
            const snapshot = nonAuthoritativeInventorySnapshot({ previous, machineId: params.machineId, now: generatedAt, diagnostics });
            onNative({ ...snapshot, entries });
            return await publish(snapshot, true);
        };
        if (scope !== 'listeners' || !isInventoryEnabled()) await refreshServerFeaturesSnapshot();
        let generatedAt = now();
        const decision = resolveDecision();
        if (!isInventoryEnabled()) {
            const diagnostic = inventoryGateDiagnostic(decision);
            // A gate that never resolved is not an answer about this machine's services. `unknown`
            // means the server-features probe did not complete — a 1.5 s fetch on an event loop this
            // daemon can stall for tens of seconds — so nothing was scanned and nothing is known.
            // Publishing that as a settled `idle` inventory is the same false negative the scan
            // boundary used to produce: a surface that confidently reports no services while they
            // are running. A decided gate (the server turned the product off) IS an answer and stays
            // authoritative.
            if (decision.state === 'unknown' && !params.inventoryEnabled) {
                return await publishNonAuthoritativeInventory([diagnostic], generatedAt);
            }
            const snapshot = disabledInventorySnapshot({
                previous,
                machineId: params.machineId,
                now: generatedAt,
                diagnostic,
            });
            onNative(snapshot);
            return await publish(snapshot, true);
        }

        // Finish Account/workspace transports before measuring native sockets.
        if (scope === 'full' && workspaceFacts) {
            try {
                const source = await readWorkspaceFacts();
                declarationWatch.updateWorkspaceFacts(source);
                lastWorkspaceFacts = source;
            } catch (error) {
                lastWorkspaceFacts = { facts: [], diagnostics: [{
                    code: 'local_services_workspace_facts_failed',
                    severity: 'warning',
                    message: error instanceof Error ? error.message : String(error),
                }] };
            }
        }
        // Passive summaries use native classifications and ownership. Preserve the
        // latest workspace facts until a detailed consumer requests their refresh.
        const daemonWorkspaces = lastWorkspaceFacts?.facts ?? [];
        const workspaceDiagnostics = lastWorkspaceFacts?.diagnostics ?? [];
        const sessionProcessPids = params.activeSessionProcessPids?.() ?? [];
        const internalProcessPids = [...params.internalProcessPids?.() ?? [process.pid], ...sessionProcessPids];
        let result = await scan({ includeProcessFacts: false });
        if (scope === 'listeners') {
            generatedAt = now();
            if (!hasAuthoritativeListenerFacts(result)) return await publishNonAuthoritativeInventory(result.diagnostics, generatedAt);
            const snapshot = normalizeLocalServiceScan({
                machineId: params.machineId, now: generatedAt,
                previous: { ...previous, entries: inventoryRegistry.readListenerScan()?.entries ?? [] },
                listeners: result.listeners, processes: result.processes, workspaces: [], ownership: [],
                staleAfterMs, internalProcessPids, internalEndpointUrls: params.internalEndpointUrls?.(),
            });
            onNative(snapshot);
            return await publish({ ...snapshot, diagnostics: result.diagnostics });
        }
        const sessionTerminals = terminalRegistry.listSessionTerminals();
        const processSeeds = new Set([...sessionProcessPids, ...sessionTerminals.flatMap(terminal => terminal.pids)]);
        for (const root of params.readEndedProcessRoots?.() ?? []) {
            if ((root.owner.kind === 'terminal' || root.owner.kind === 'session') && root.owner.sessionId) processSeeds.add(root.pid);
        }
        if (result.readProcessFacts) {
            result = { ...result, processes: await result.readProcessFacts([...processSeeds]) };
        }
        generatedAt = now();
        if (!hasAuthoritativeListenerFacts(result)) {
            return await publishNonAuthoritativeInventory([...result.diagnostics, ...workspaceDiagnostics], generatedAt);
        }
        const ownership = params.processOwnershipRuntime
            ? await params.processOwnershipRuntime.resolveSnapshot(localServiceFactsSnapshot(result.processes, generatedAt), result.listeners)
            : undefined;
        if (ownership?.status === 'unavailable') {
            return await publishNonAuthoritativeInventory([...result.diagnostics, ...workspaceDiagnostics, {
                code: 'local_services_process_ownership_unavailable', severity: 'warning', message: ownership.reason,
            }], generatedAt);
        }
        const ownedProcesses = ownership?.rows ?? resolveLocalServiceOwnership({
            processes: result.processes, now: generatedAt, terminalRegistry, listeners: result.listeners,
        });
        const processRoleCatalog = readProcessRoleCatalog();
        const sessionHeldAgents = params.sessionHeldAgents?.();
        const sessionRunnerChildPids = indexSessionRunnerChildPids({
            processRoots: ownership?.roots, ownership: ownedProcesses, processes: result.processes,
            sessionHeldAgents, processRoleCatalog,
        });
        const snapshot = normalizeLocalServiceScan({
            machineId: params.machineId,
            now: generatedAt,
            previous,
            listeners: result.listeners,
            processes: result.processes,
            processRoleCatalog,
            socketOwnerReadFailures: result.socketOwnerReadFailures,
            workspaces: mergeLocalServiceWorkspaceFacts(daemonWorkspaces, result.workspaces),
            terminalRegistry,
            ownership: ownedProcesses,
            staleAfterMs,
            internalProcessPids: [...internalProcessPids, ...sessionRunnerChildPids],
            internalEndpointUrls: params.internalEndpointUrls?.(),
        });
        const backgroundPrograms = projectSessionBackgroundPrograms({
            accountId: params.accountId,
            terminalRegistry, snapshot, processes: result.processes, ownership: ownedProcesses,
            processRoots: ownership?.roots, processBirthClock: ownership?.processBirthClock,
            processRoleCatalog, now: generatedAt,
            sessionHeldAgents, sessionRunnerChildPids,
        });
        let snapshotWithDiagnostics: NormalizedLocalServiceInventorySnapshot = {
            ...snapshot,
            ...(backgroundPrograms.length > 0 ? { backgroundPrograms } : {}),
            diagnostics: [...result.diagnostics, ...workspaceDiagnostics],
        };
        onNative(snapshotWithDiagnostics);
        // Inventory observes native listeners. Protocol detection belongs to the
        // selected Preview Open and its containing cancellation lifetime.
        if (params.pageTitleEnricher) {
            // This optional caller explicitly requests HTTP presentation. The
            // daemon installs no page-title enricher for ordinary inventory.
            if (endpointEnricher) snapshotWithDiagnostics = await endpointEnricher.enrich(snapshotWithDiagnostics);
            const { enrichLocalServiceInventoryPageTitles } = await import('./inventory/pageTitle');
            snapshotWithDiagnostics = await enrichLocalServiceInventoryPageTitles({
                snapshot: snapshotWithDiagnostics,
                enricher: params.pageTitleEnricher,
            });
        }
        return await publish(snapshotWithDiagnostics);
    };

    // Single-flight + coalesce manual refreshes onto one in-flight scan. The periodic loop
    // tick and the RPC manual-refresh route (`refreshSnapshot`) share this guard, so concurrent
    // callers await the same machine-wide
    // `lsof`/`/proc`/`netstat` scan and resolve to the same snapshot instead of stacking a
    // second scan on a busy daemon.
    type InventoryRefreshFlight = {
        scope: LocalServiceInventoryScanScope;
        nativePending: boolean;
        native: Promise<NormalizedLocalServiceInventorySnapshot>;
        full: Promise<NormalizedLocalServiceInventorySnapshot>;
    };
    let currentRefresh: InventoryRefreshFlight | null = null;
    const scanDepth: Record<LocalServiceInventoryScanScope, number> = { listeners: 0, summary: 1, full: 2 };
    const observeNative = async (pending: Promise<NormalizedLocalServiceInventorySnapshot>, signal?: AbortSignal) => {
        if (signal) {
            await waitForChangeOrDeadline({ signal, waitForChange: () => pending.then(() => undefined) });
            signal.throwIfAborted();
        }
        return await pending;
    };
    const refreshInventory = (
        request?: Parameters<LocalServicesDaemonRuntime['refreshInventoryNow']>[0],
        scope: LocalServiceInventoryScanScope = 'full',
    ): Promise<NormalizedLocalServiceInventorySnapshot> => {
        const signal = request?.stage === 'native' ? request.signal : undefined;
        if (signal?.aborted) return Promise.reject(signal.reason);
        if (currentRefresh) {
            if (scanDepth[scope] > scanDepth[currentRefresh.scope]) {
                const successor = () => refreshInventory(request, scope);
                const fresh = currentRefresh.full.then(successor, successor);
                return request?.stage === 'native' ? observeNative(fresh, signal) : fresh;
            }
            if (request?.stage !== 'native') return currentRefresh.full;
            if (currentRefresh.nativePending) return observeNative(currentRefresh.native, signal);
            // HTTP presentation is not a fresh socket observation for a later Guard caller.
            // Wait for the existing publisher, then enter its ordinary successor scan.
            const successor = () => {
                signal?.throwIfAborted();
                return refreshInventoryNow({ stage: 'native' });
            };
            return observeNative(currentRefresh.full.then(successor, successor), signal);
        }
        let resolveNative!: (snapshot: NormalizedLocalServiceInventorySnapshot) => void;
        let rejectNative!: (error: unknown) => void;
        const native = new Promise<NormalizedLocalServiceInventorySnapshot>((resolve, reject) => {
            resolveNative = resolve; rejectNative = reject;
        });
        // Ordinary inventory callers need not subscribe to the intermediate native stage.
        void native.catch(() => undefined);
        const flight: InventoryRefreshFlight = { scope, nativePending: true, native, full: Promise.resolve().then(async () => {
            try {
                return await runInventoryRefresh(scope, snapshot => {
                    flight.nativePending = false;
                    resolveNative(snapshot);
                });
            } catch (error) {
                const nativeFailed = flight.nativePending;
                if (nativeFailed) {
                    flight.nativePending = false;
                    rejectNative(error);
                }
                const { entries: _visibleEntries, ...previous } = inventoryRegistry.getSnapshot();
                inventoryRegistry.replaceSnapshot(nonAuthoritativeInventorySnapshot({
                    previous,
                    machineId: params.machineId,
                    now: now(),
                    diagnostics: [{ code: 'local_services_inventory_scan_failed', severity: 'error' }],
                }), { scanScope: scope, scanUnavailable: true });
                (params.onError ?? ((error) => logger.debug('[DAEMON RUN] Local-service inventory refresh failed', error)))(error);
                // Full readers consume the scan owner's typed failure alongside independent
                // declarations. Native-only consumers still reject: no socket facts were read.
                if (nativeFailed) return inventoryRegistry.getSnapshot();
                throw error;
            } finally {
                if (currentRefresh === flight) currentRefresh = null;
            }
        }) };
        currentRefresh = flight;
        // A native-only reader returns before presentation; its remaining full phase still
        // publishes through the existing owner. Its catch above reports failures once.
        void flight.full.catch(() => undefined);
        return request?.stage === 'native' ? observeNative(flight.native, signal) : flight.full;
    };

    const refreshInventoryNow: LocalServicesDaemonRuntime['refreshInventoryNow'] = request => refreshInventory(request);

    const scanIntervalMs = params.refreshIntervalMs ?? DEFAULT_LOCAL_SERVICE_CAPABILITIES.inventory.refreshIntervalMs;
    const ensureFreshInventory = async (scope: 'full' | 'listeners' = 'full'): Promise<void> => {
        const observedAt = inventoryRegistry.readObservationAt(scope);
        const needsListenerDecision = scope === 'listeners' && !isInventoryEnabled();
        const narrowerRefresh = scope === 'full' && currentRefresh && currentRefresh.scope !== 'full';
        if (!needsListenerDecision && !narrowerRefresh && observedAt !== undefined && now() - observedAt < scanIntervalMs) return;
        await refreshInventory(undefined, scope);
    };

    const loop: SingleFlightIntervalLoopHandle | null = params.startLoop === false
        ? null
        : startSingleFlightIntervalLoop({
            intervalMs: scanIntervalMs,
            task: async () => {
                if (inventoryRoutes.watcherCount() > 0) await refreshInventoryNow();
                else if (inventoryRoutes.hasListenerDemand()) await refreshInventory(undefined, 'listeners');
            },
            onError: params.onError ?? ((error) => logger.debug('[DAEMON RUN] Local-service inventory refresh failed', error)),
            unref: true,
        });
    const updateInventoryDemand = (): void => {
        const full = inventoryRoutes.watcherCount() > 0;
        if (full || inventoryRoutes.hasListenerDemand()) loop?.resume();
        else loop?.pause();
        declarationWatch.setDemand(full);
    };

    let processRefreshPending = false;
    const unsubscribeProcessDiscovery = subscribeProcessLaunchDiscovery(source => {
        if (!source || (source !== terminalRegistry && source !== params.sessionProcessSource) || processRefreshPending
            || (summarySubscribers.size === 0 && !inventoryRoutes.hasLifecycleDemand())) return;
        processRefreshPending = true;
        const refresh = () => {
            processRefreshPending = false;
            if (endpointCancellation.signal.aborted) return;
            void refreshInventory(undefined, inventoryRoutes.hasLifecycleDemand() ? 'full' : 'summary').catch(params.onError ?? (error => {
                logger.debug('[DAEMON RUN] Session program inventory refresh failed', error);
            }));
        };
        // Finish a snapshot already in flight before reading the invalidated facts.
        if (currentRefresh) void currentRefresh.full.then(refresh, refresh);
        else queueMicrotask(refresh);
    });

    const inventoryRoutes = createLocalServiceInventoryRoutes({
        registry: inventoryRegistry,
        accountId: params.accountId,
        get machineId() { return params.machineId; },
        getSummary: () => summary,
        refreshSnapshot: refreshInventoryNow,
        ensureFreshSnapshot: ensureFreshInventory,
        ensureFreshListeners: () => ensureFreshInventory('listeners'),
        isInventoryEnabled,
        onWatcherCountChanged: updateInventoryDemand,
        async observeLauncherScopes(scopes, signal) {
            const paths = (await Promise.all(scopes.map(scope => scannedLauncherFeed.resolveWorkspaceScope(scope))))
                .flatMap(roots => roots ?? []);
            const source = await readWorkspaceFacts();
            if (signal?.aborted) return () => {};
            const roots = selectRequestedRoots(source, paths).filter(root =>
                source.acceptedWorkspaceRefs.some(ref => isWorkspacePathWithin(ref.rootPath, root)));
            return declarationWatch.observePackageRoots(roots);
        },
    });
    const selectRequestedRoots = (source: LocalServiceWorkspaceFactsSnapshot, roots?: readonly string[]) => {
        const knownRoots = [...new Set([
            ...source.facts.map(fact => fact.path), ...source.acceptedWorkspaceRefs.map(ref => ref.rootPath),
        ])].filter(Boolean);
        // Scope narrows the workspace authority already supplied by the daemon;
        // a caller-selected path must not enroll another filesystem root.
        return roots ? [...new Set(roots.flatMap(root => knownRoots.flatMap(known =>
            isWorkspacePathWithin(known, root) ? [root] : isWorkspacePathWithin(root, known) ? [known] : [])))] : knownRoots;
    };
    const defaultRunTargetsProvider: LocalServiceRunTargetsProvider = async (roots, options) => {
        // A guest's own Session without their sign-in here: only its folder, which this Machine recorded.
        if (options?.projectDefinitionAccount === null) return await discoverLocalServiceRunTargets({ acceptedWorkspaceRefs: [], ...options, roots: roots ?? [] });
        // A requester's own Session read names its Account; every other read is the daemon's.
        const account = options?.projectDefinitionAccount ?? params.projectDefinitionAccount;
        const source = await readWorkspaceFacts(options?.projectDefinitionAccount);
        const requestedRoots = selectRequestedRoots(source, roots);
        return await discoverLocalServiceRunTargets({ ...options, roots: requestedRoots,
            ...(account ? { projectDefinitionAccount: account } : {}),
            acceptedWorkspaceRefs: source.acceptedWorkspaceRefs.filter(ref => requestedRoots.some(root =>
                isWorkspacePathWithin(root, ref.rootPath) || isWorkspacePathWithin(ref.rootPath, root))) });
    };
    const runTargetsProvider = params.runTargets ?? defaultRunTargetsProvider;
    const resolveSessionWorkspacePaths = params.resolveSessionWorkspacePaths ?? (sessionId => readSessionWorkspacePaths(sessionId, params.machineId));
    // Terminate-detected (LSV-2): the daemon owns the only path that signals a process it did
    // not spawn. The capability is on by default, off without a Home answer, and resolved against the server
    // feature decision (`localServices.actions.terminate`) wherever the daemon advertises or
    // executes the action.
    const isTerminateEnabled = (): boolean => resolveCliFeatureDecision({
        featureId: 'localServices.actions.terminate',
        env: processEnv,
        ...(cachedServerFeaturesSnapshot ? { serverSnapshot: cachedServerFeaturesSnapshot } : {}),
    }).state === 'enabled';

    const launcherHistory = createLocalServiceLauncherHistoryStore();
    let startOperations: Readonly<{ store: Parameters<NonNullable<LocalServiceLauncherRoutes['bindStartOperations']>>[0];
        accountId: string }> | undefined;
    let unsubscribeStartOperations: (() => void) | undefined;
    const readStartOperations = () => startOperations?.store.list({ accountId: startOperations.accountId,
        machineId: params.machineId, states: ['accepted', 'running'] }).items ?? [];
    const scannedLauncherFeed = createLocalServiceLauncherFeed({
        get machineId() { return params.machineId; },
        accountId: params.accountId,
        inventoryRegistry,
        previewRegistry,
        projectManagedServices: params.projectManagedServices,
        startOperations: readStartOperations,
        history: launcherHistory,
        runTargets: runTargetsProvider,
        onRunTargetsError: params.onError,
        terminateDetectedEnabled: isTerminateEnabled,
        resolveSessionWorkspacePaths,
        now,
    });
    let declarationObservationFailure: LocalServiceInventoryDiagnostic | undefined;
    let publishedWorktreePortDefinitions = scannedLauncherFeed.getObservedWorktreePortDefinitions();
    const publishInventorySnapshot = async (
        snapshot?: Parameters<typeof inventoryRegistry.replaceSnapshot>[0],
        previewRegistrationChanged = false,
        scan?: Parameters<typeof inventoryRegistry.replaceSnapshot>[1],
    ): Promise<NormalizedLocalServiceInventorySnapshot> => {
        // Scan ticks project admitted declarations and endpoint-free managed occurrences. Reuse
        // the real launcher projection so suppressing observation metadata cannot hide those
        // changes, or give a second implementation authority over its material fields.
        // Compare the same native input on both paths. Visible inventory omits
        // forgotten listeners; switching to it here would manufacture a change
        // when the next unchanged native scan includes those listeners again.
        // The shared watch also serves Workspace readers, whose package changes must wake it.
        const launcher = await scannedLauncherFeed.getSnapshot({ discovery: 'cached' },
            snapshot?.entries ?? inventoryRegistry.readScannedEntries());
        // A registration's direct binding can change without changing a launcher
        // row (for example its initial path). Preview readers still need that wake.
        const portDefinitions = scannedLauncherFeed.getObservedWorktreePortDefinitions();
        const invalidate = previewRegistrationChanged || publishedWorktreePortDefinitions !== portDefinitions
            || !isDeepStrictEqual(publishedLauncherTargets, launcher.targets);
        publishedLauncherTargets = launcher.targets;
        publishedWorktreePortDefinitions = portDefinitions;
        // Only native scans replace listener facts. The registry's public snapshot
        // omits forgotten entries and cannot replace its retained scan authority.
        if (snapshot) {
            const recordedProgramFailures = params.accountId && isInventoryEnabled()
                ? params.readRecordedProgramFailures?.(params.accountId) : undefined;
            inventoryRegistry.replaceSnapshot({ ...snapshot, recordedProgramFailures, diagnostics: [
                ...snapshot.diagnostics.filter(item => item.code !== 'local_services_declaration_observation_unavailable'),
                ...(declarationObservationFailure ? [declarationObservationFailure] : []),
            ] }, { ...scan, invalidate });
        } else if (invalidate) inventoryRegistry.invalidate(previewRegistrationChanged ? 'preview' : undefined);
        return inventoryRegistry.getSnapshot();
    };
    const declarationWatch = createLocalServiceDeclarationWatch({
        readWorkspaceFacts,
        async onChanged(roots, signal, options) {
            await scannedLauncherFeed.refreshRunTargets(roots, signal, options);
            if (signal.aborted) return;
            declarationObservationFailure = undefined;
            const { entries: _visibleEntries, ...snapshot } = inventoryRegistry.getSnapshot();
            const diagnostics = snapshot.diagnostics.filter(item => item.code !== 'local_services_declaration_observation_unavailable');
            await publishInventorySnapshot(diagnostics.length !== snapshot.diagnostics.length ? { ...snapshot, diagnostics } : undefined);
        },
        onError(error, diagnostic) {
            params.onError?.(error);
            declarationObservationFailure = diagnostic;
            const { entries: _visibleEntries, ...snapshot } = inventoryRegistry.getSnapshot();
            if (!isDeepStrictEqual(snapshot.diagnostics.find(item => item.code === diagnostic.code), diagnostic)) {
                inventoryRegistry.replaceSnapshot({ ...snapshot,
                    diagnostics: [...snapshot.diagnostics.filter(item => item.code !== diagnostic.code), diagnostic] });
            }
        },
    });
    updateInventoryDemand();
    const unsubscribeManagedServiceActivity = params.projectManagedServices?.activity?.subscribe(() => {
        // Native custody changes already have an authoritative supervisor fact. Reproject
        // it through the same publisher and wake the existing Machine watch without a scan.
        void refreshManagedLocalServicePreviewOccurrences(previewRegistry)
            .then(() => publishInventorySnapshot())
            .catch(params.onError ?? (error => {
                logger.debug('[DAEMON RUN] Managed service inventory publication failed', error);
            }));
    });
    // The launcher folds inventory entries into its targets but never watches, so it is the one
    // reader that could observe an unscanned inventory once the loop follows watchers. It demands
    // freshness through the same coalescing single flight instead of owning a second cadence.
    const launcherFeed: typeof scannedLauncherFeed = {
        ...scannedLauncherFeed,
        async getSnapshot(request) {
            // Exact managed custody is read from its supervisor, not listener evidence.
            // Ordinary launch targets still require the canonical fresh inventory scan.
            if (request?.projection !== 'managed_bindings' && request?.discovery !== 'cached') await ensureFreshInventory();
            const snapshot = await scannedLauncherFeed.getSnapshot(request);
            if (request?.projection !== 'managed_bindings' && request?.discovery !== 'cached') await publishInventorySnapshot();
            return snapshot;
        },
    };
    // Launcher leaf actions (LSV-1): openPreview/registerPreview reuse the canonical launcher
    // feed + private-preview owner; history.clear empties the daemon-owned launcher history.
    const launcherLeafRoutes = createLocalServiceLauncherLeafRoutes({
        get machineId() { return params.machineId; }, accountId: params.accountId, serverId: params.serverId,
        feed: launcherFeed,
        previewRoutes,
        history: launcherHistory,
    });
    const declarationStarter = params.projectServiceStarter ? createProjectServiceDeclarationStarter(params.projectServiceStarter) : undefined;
    const launcherRoutes = createLocalServiceLauncherRoutes({
        feed: launcherFeed,
        history: launcherHistory,
        leaves: launcherLeafRoutes,
        ...declarationStarter,
        bindStartOperations(store, accountId) {
            unsubscribeStartOperations?.();
            const binding = { store, accountId };
            startOperations = binding;
            const publish = () => {
                // An unrelated operation must not discover Services nobody has opened.
                // The existing published projection also carries the terminal clearing edge.
                if (!publishedLauncherTargets.some(target => target.state === 'starting')
                    && !readStartOperations().some(operation => operation.actionId === 'localServices.launcher.start'
                        && operation.domainRef?.kind === 'projectService' && operation.domainRef.purpose === 'start')) return;
                void publishInventorySnapshot().catch(params.onError ?? (error => {
                    logger.debug('[DAEMON RUN] Service Start inventory publication failed', error);
                }));
            };
            const unsubscribe = store.subscribe(publish);
            unsubscribeStartOperations = unsubscribe;
            return () => {
                unsubscribe();
                if (startOperations !== binding) return;
                startOperations = undefined;
                unsubscribeStartOperations = undefined;
                publish();
            };
        },
    });
    // The executor itself layers identity-tuple TOCTOU revalidation, graceful-then-force
    // signalling, and post-release verification over the real OS process-control adapter.
    // It re-resolves the listener through the coalescing `refreshInventoryNow` above, not the
    // raw platform `scan`: a terminate would otherwise stack its own machine-wide scans on top
    // of the inventory loop's instead of awaiting the in-flight one.
    const terminateDetectedService = createTerminateDetectedService(
        createOsProcessControl({ refreshInventory: () => refreshInventoryNow({ stage: 'native' }),
            ...(params.processOwnershipRuntime ? { processOwnershipRuntime: params.processOwnershipRuntime } : {}) }),
    );
    const actionRoutes = createLocalServiceActionRoutes({
        get machineId() { return params.machineId; },
        accountId: params.accountId,
        inventoryRegistry,
        previewRegistry,
        projectManagedServices: params.projectManagedServices,
        launcherHistory,
        restartManagedService: declarationStarter?.restartManagedService,
        prepareRestartManagedService: declarationStarter?.prepareRestartManagedService,
        terminateEnabled: isTerminateEnabled,
        verifyConfirmationNonce: isLocalServiceActionConfirmationNonceV1,
        terminateDetectedService,
        stopBackgroundProgram: async ({ request, program }) => {
            const stopped = await stopSessionBackgroundProgram({
                program,
                force: request.force === true,
                ...(params.stopBackgroundProgramTree ? { terminateTree: params.stopBackgroundProgramTree } : {}),
            });
            if (!stopped.ok) {
                return { status: stopped.reasonCode === 'unsafe_pid' ? 'denied' : 'failed', reasonCode: stopped.reasonCode };
            }
            invalidateProcessLaunchDiscovery(terminalRegistry);
            return { status: 'succeeded' };
        },
    });
    return {
        inventoryRegistry,
        previewRegistry,
        terminalRegistry,
        inventoryRoutes,
        launcherRoutes,
        previewRoutes,
        actionRoutes,
        terminateDetectedService,
        hasProjectServiceStarter: () => declarationStarter !== undefined && !endpointCancellation.signal.aborted,
        refreshInventoryNow,
        getSummary: () => summary,
        subscribeSummary(subscriber) {
            summarySubscribers.add(subscriber);
            subscriber(summary);
            return () => {
                summarySubscribers.delete(subscriber);
            };
        },
        syncHostedWebStaticAssets: async (contributions) => {
            if (!hostedWebStaticAssets) {
                return hostedWebStaticAssetsUnavailableSnapshot(contributions);
            }
            return await hostedWebStaticAssets.sync(contributions);
        },
        hostedWebStaticAssetsSnapshot: () => (
            hostedWebStaticAssets?.snapshot() ?? emptyHostedWebStaticAssetSnapshot()
        ),
        stopHostedWebStaticAssets: async () => {
            await hostedWebStaticAssets?.stop();
        },
        async stop() {
            endpointCancellation.abort();
            declarationWatch.setDemand(false);
            loop?.stop();
            unsubscribeManagedServiceActivity?.();
            unsubscribeStartOperations?.();
            startOperations = undefined;
            unsubscribeInventorySummary();
            unsubscribeProcessDiscovery();
            summarySubscribers.clear();
            try {
                await hostedWebStaticAssets?.stop();
            } catch (error) {
                (params.onError ?? ((reason) => {
                    logger.debug('[DAEMON RUN] Hosted-web static asset shutdown failed', reason);
                }))(error);
            }
        },
    };
}
import { readProcessRoleCatalog } from '@/processes/classification/processRoleCatalog';
