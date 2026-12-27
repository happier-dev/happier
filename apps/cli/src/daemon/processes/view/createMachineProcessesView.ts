import type { MachineProcessesAssociatedListInputV1, MachineProcessesSessionSummaryInputV1,
    MachineProcessesSessionSummaryResultV1, MachineProcessesGetInputV1, MachineProcessesGetResultV1,
    MachineProcessesCheckInputV1, MachineProcessesCheckResultV1, MachineProcessesWatchInputV1, MachineProcessesWatchResultV1, ProcessRowV1, NotHappierRowV1,
    MachineProcessesScopedWatchInputV1, MachineProcessesScopedWatchResultV1, MachineProcessesScopedDetailV1,
    MachineProcessesScopedUnavailableReasonV1, SessionProcessSummaryV1 } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readScopedProcessTotal, toScopedDetail } from './projectScopedMachineProcesses';
import { parkWatch } from '@/daemon/lifecycle/parkWatch';
import { subscribeProcessLaunchDiscovery } from '@/processes/launchNotification';
import { MACHINE_WATCH_WINDOW_MS } from '@happier-dev/protocol/rpc/machineWatchWindow';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import type { MachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import type { LocalServiceInventoryRoutes } from '@/daemon/local/services/inventory/routes';
import type { NormalizedLocalServiceInventorySnapshot } from '@/daemon/local/services/inventory/scanner';
import type { ProcessRoleCatalog } from '@/processes/classification/processRoleCatalog';
import type { ProcessCensusField, ProcessStartIdentity } from '@/processes/census/processCensus';
import { compareProcessPrincipals } from '@/processes/ownership/principal';
import { readProcessOwnershipBootTimeMs } from '../roots/listHappierProcessRoots';
import type { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import type { createLeftBehindPass } from '../leftBehind/leftBehindPass';
import { equalProcessStart, processOwnerKey } from '../ownership/types';
import { createProcessRequesterRootSource, processOwnerRequesterKey } from '../ownership/resolveProcessOwnerRequester';
import { createProcessMetrics, type ProcessMetrics } from './processMetrics';
import { decodeProcessRef, processRef } from './processRef';
import { indexProcessDiscovery, indexProcessPorts, processEnvironmentReadKey, projectMachineProcesses, resolveMachineProcessesUnavailableReason, type ProcessEnvironmentReadTarget, type ProcessRequester, type ReadProcessRequesterIdentities, type ProcessesProjectionInput, type ProcessesProjectionOptions, type ProcessOwnershipRead, type ProcessRequesterDisplayIdentities } from './projectMachineProcesses';

export type MachineProcessesViewOptions = Readonly<{
    processOwnershipRuntime: ReturnType<typeof createProcessOwnershipRuntime>;
    leftBehind: Pick<ReturnType<typeof createLeftBehindPass>, 'observe' | 'confirmed'>;
    machineVitals: Pick<MachineVitalsSampler, 'demand' | 'demandWatch' | 'subscribe' | 'subscribeSampling' | 'isMonitoringOff' | 'state' | 'observation' | 'latest' | 'host'>;
    platform: 'linux' | 'darwin' | 'win32'; selfPid?: number; bootTimeMs?: number;
    allProcessesVisible(): boolean;
    requesterForOwner: ProcessesProjectionOptions['requesterForOwner'];
    onRequesterEvidenceUnavailable?: ProcessesProjectionOptions['onRequesterEvidenceUnavailable'];
    readRequesterIdentities?: ReadProcessRequesterIdentities;
    localServiceRoutes?: Pick<LocalServiceInventoryRoutes, 'readCurrentSnapshot' | 'getSnapshot' | 'watchSnapshot'>;
    roleCatalog?: ProcessRoleCatalog;
    readCeiling?: ProcessesProjectionOptions['readCeiling'];
}>;

/** All scopes projected together on this discovery contribute to the same Home read. */
function batchDiscoveryRequesterIdentities(read: ReadProcessRequesterIdentities): ReadProcessRequesterIdentities {
    type Identity = NonNullable<ReturnType<ProcessRequesterDisplayIdentities['get']>>;
    const requested = new Map<string, Promise<Identity | undefined>>();
    let pending: { accountIds: Set<string>; result: Promise<ProcessRequesterDisplayIdentities> } | undefined;
    return async accountIds => {
        const reads = accountIds.map(accountId => {
            const existing = requested.get(accountId);
            if (existing) return existing;
            if (!pending) {
                const batch = new Set<string>();
                pending = { accountIds: batch, result: Promise.resolve().then(() => {
                    pending = undefined;
                    return read([...batch]);
                }) };
            }
            pending.accountIds.add(accountId);
            const result = pending.result.then(identities => identities.get(accountId));
            requested.set(accountId, result);
            return result;
        });
        const identities = new Map<string, Identity>();
        for (const identity of await Promise.all(reads)) if (identity) identities.set(identity.accountId, identity);
        return identities;
    };
}

/** The view consumes ownership and the Left-behind pass; it never owns another census or ownership rule. */
export function createMachineProcessesView(options: MachineProcessesViewOptions) {
    const metrics = createProcessMetrics();
    let ports: NormalizedLocalServiceInventorySnapshot | undefined;
    let indexedPorts = indexProcessPorts();
    const retainPorts = (snapshot: NormalizedLocalServiceInventorySnapshot | undefined) => {
        if (snapshot === ports) return;
        ports = snapshot;
        indexedPorts = indexProcessPorts(snapshot);
    };
    let bootTimeMs = options.bootTimeMs;
    let latestRead: ProcessOwnershipRead | undefined;
    let latestDiscoveryAtMs: number | undefined;
    let latestMetricAtMs: number | undefined;
    const listeners = new Set<() => void>();
    const allProcessListeners = new Set<() => void>();
    let releaseLive: ((rearming: boolean) => void) | undefined;
    let unsubscribeSampling: (() => void) | undefined;
    let metricError: MachineProcessesScopedUnavailableReasonV1 | undefined;
    type Discovery = ReturnType<typeof indexProcessDiscovery>;
    let discovery: Discovery | undefined;
    const currentMetrics = new Map<number, ProcessMetrics>();
    let readDiscoveryIdentities: ReadProcessRequesterIdentities | undefined;
    type Scope = Readonly<{
        discovery: NonNullable<typeof discovery>;
        candidates: readonly number[];
        sessionMembers: readonly number[];
        identities: ProcessRequesterDisplayIdentities | undefined;
    }>;
    type ScopedDemand = { kind: MachineProcessesScopedWatchInputV1['kind']; scopes: readonly Scope[]; resolve: () => Promise<void> };
    const scopes = new Map<string, Promise<Scope>>();
    const demands = new Map<() => void, ScopedDemand>();
    const broadListeners = new Set<() => void>();
    let unsubscribeVitals: (() => void) | undefined;
    let activeController: AbortController | undefined;
    let portsController: AbortController | undefined;
    const detailListeners = new Set<() => void>();
    let publishPorts: (() => void) | undefined;
    let ticking: Promise<void> | undefined;
    let discoveryDirty = false;
    let disposed = false;
    const watches = new Set<AbortController>();
    // Native daemon handles support unref; shared UI ambient types also expose numeric handles.
    let metricExpiry: (ReturnType<typeof setTimeout> & Readonly<{ unref?: () => void }>) | undefined;
    const clearMetrics = () => { metrics.reset(); currentMetrics.clear(); metricError = undefined; };
    function matchMetricAttribution(previous: Discovery | undefined, next: Discovery | undefined) {
        if (!previous || !next) return () => false;
        const previousRoots = createProcessRequesterRootSource(previous.byOwner, options.requesterForOwner);
        const nextRoots = createProcessRequesterRootSource(next.byOwner, options.requesterForOwner);
        return (pid: number, metric: ProcessMetrics) => {
            const before = previous.ownership.get(pid);
            const after = next.ownership.get(pid);
            if (!before || !after || processRef(pid, after.start) !== metric.ref) return false;
            if (!before.owner || !after.owner) return before.owner === after.owner;
            return processOwnerRequesterKey(before.owner) === processOwnerRequesterKey(after.owner)
                && previousRoots.requesterFor(before.owner)?.accountId === nextRoots.requesterFor(after.owner)?.accountId;
        };
    }
    const retainDiscovery = (read: ProcessOwnershipRead) => {
        if (read !== latestRead) {
            const next = read.status === 'ok' ? indexProcessDiscovery(read) : undefined;
            if (currentMetrics.size > 0) {
                const matches = matchMetricAttribution(discovery, next);
                for (const [pid, metric] of currentMetrics) {
                    if (matches(pid, metric)) continue;
                    currentMetrics.delete(pid);
                    metrics.retire(pid, metric.ref);
                }
            }
            discovery = next;
            readDiscoveryIdentities = options.readRequesterIdentities && batchDiscoveryRequesterIdentities(options.readRequesterIdentities);
            scopes.clear();
        }
        latestRead = read;
        latestMetricAtMs = read.status === 'ok' ? read.snapshot.capturedAtMs : undefined;
        latestDiscoveryAtMs = latestMetricAtMs ?? Date.now();
    };
    const discoveryExpired = () => latestDiscoveryAtMs !== undefined
        && Date.now() - latestDiscoveryAtMs >= MACHINE_WATCH_WINDOW_MS;
    const prepare = async () => {
        if (options.platform === 'linux' && bootTimeMs === undefined) bootTimeMs = await readProcessOwnershipBootTimeMs(options.platform);
    };
    const capture = async (freshness: 'shared' | 'fresh') => {
        // Discovery needs detached markers, fences and group peers across the
        // host, but executable paths only serve macOS application grouping.
        // CPU samples have their own visible-demand metrics owner below.
        const fields: readonly ProcessCensusField[] = ['argv', 'cwd', 'ownershipEnvironment', 'cgroup', 'memory',
            ...(options.platform === 'darwin' ? ['executablePath' as const] : [])];
        const read = await options.processOwnershipRuntime.readOwners({ freshness, fields });
        options.leftBehind.observe(read);
        return read;
    };
    let ownershipCapture: Promise<Awaited<ReturnType<typeof capture>>> | undefined;
    const captureDemands = new Set<() => boolean>();
    const captureWatch = async (freshness: 'shared' | 'fresh', demanded = () => !disposed) => {
        captureDemands.add(demanded);
        try {
            // Concurrent opens share the entire discovery drain, so an older
            // read cannot consume an edge and overwrite another watch's result.
            ownershipCapture ??= (async () => {
                let captured: Awaited<ReturnType<typeof capture>>;
                do {
                    const invalidated = discoveryDirty;
                    discoveryDirty = false;
                    captured = await capture(invalidated ? 'fresh' : freshness);
                    freshness = 'fresh';
                } while (discoveryDirty && [...captureDemands].some(isDemanded => isDemanded()));
                return captured;
            })().finally(() => { ownershipCapture = undefined; });
            return await ownershipCapture;
        } finally { captureDemands.delete(demanded); }
    };
    const project = async (read: ProcessOwnershipRead, request: ProcessesProjectionInput & Readonly<{ historySince?: number }>, requester: ProcessRequester, watched = false,
        facts: Readonly<{ ports?: NormalizedLocalServiceInventorySnapshot }> = {}) => {
        const environments = new Map<string, ProcessEnvironmentReadTarget>();
        if (read.status === 'ok' && requester.canReadEnvironment) for (const { owner } of read.rows) {
            if (owner?.kind !== 'container' || owner.machineId !== request.machineId || owner.environmentId === undefined) continue;
            const target = { serverId: owner.serverId, environmentId: owner.environmentId };
            environments.set(processEnvironmentReadKey(target), target);
        }
        // Admission belongs to this disclosure, never to retained census or watch state.
        // Deduplicate by actual Home/Environment rather than by process member.
        const readableEnvironments = new Set((await Promise.all([...environments].map(async ([key, target]) => {
            try { return await requester.canReadEnvironment!(target) ? key : null; }
            catch { return null; }
        }))).filter((key): key is string => key !== null));
        const retained = read === latestRead;
        const indexed = retained ? discovery : watched && read.status === 'ok' ? indexProcessDiscovery(read) : undefined;
        let visibleMetrics: ProcessesProjectionOptions['metrics'];
        let readHistory: ProcessesProjectionOptions['history'];
        if (watched && retained) {
            visibleMetrics = currentMetrics;
            if (request.view === 'tree') {
                readHistory = ref => read === latestRead ? metrics.history(request.historySince, [ref])[ref] : undefined;
            }
        } else if (watched) {
            // The finite census can see a new attribution before the retained watch does.
            const matches = matchMetricAttribution(discovery, indexed);
            visibleMetrics = new Map([...currentMetrics].filter(([pid, metric]) => !metric.identityUnavailable && matches(pid, metric)));
            const ref = request.detailToken;
            const identity = ref ? decodeProcessRef(ref) : undefined;
            if (ref && identity && visibleMetrics.get(identity.pid)?.ref === ref) {
                const history = metrics.history(request.historySince, [ref])[ref]?.slice();
                readHistory = key => key === ref ? history : undefined;
            }
        }
        return projectMachineProcesses(read, request, requester, { ...options, readableEnvironments, allProcessesVisible: options.allProcessesVisible(),
            confirmed: options.leftBehind.confirmed(), ports: facts.ports ?? ports, bootTimeMs,
            ...(indexed ? { discovery: indexed } : {}),
            ...(watched ? { metrics: visibleMetrics, history: readHistory, capturedAtMs: latestMetricAtMs } : {}) },
            // Only the retained discovery has a retirement; a finite read of its own census asks Home each time.
            retained ? readDiscoveryIdentities : options.readRequesterIdentities);
    };
    const notify = () => { for (const listener of listeners) listener(); };
    const discover = () => {
        if (disposed || ticking || !discoveryDirty || !listeners.size) return;
        ticking = (async () => {
            const read = await captureWatch('fresh', () => !disposed && listeners.size > 0);
            if (disposed || !listeners.size) return;
            retainDiscovery(read);
            notify();
        })().finally(() => { ticking = undefined; discover(); });
        void ticking.catch(() => {});
    };
    const unsubscribeLaunches = subscribeProcessLaunchDiscovery(() => {
        discoveryDirty = true;
        discover();
    });
    async function followPorts(signal: AbortSignal, publish: () => void) {
        const routes = options.localServiceRoutes;
        if (!routes) return;
        try {
            const initial = await routes.getSnapshot();
            if (signal.aborted) return;
            const changed = ports?.generatedAt !== initial.generatedAt;
            retainPorts(initial);
            if (changed && latestRead) publish();
            while (!signal.aborted && ports) {
                const answer = await routes.watchSnapshot({ sinceGeneratedAt: ports.generatedAt, signal });
                if (signal.aborted) return;
                if (answer.changed) { retainPorts(answer.snapshot); if (latestRead) publish(); }
            }
        } catch { /* Inventory failure cannot manufacture process evidence or start a competing scanner. */ }
    }
    const demandedPids = (demand: ScopedDemand, scope: Scope) => demand.kind === 'detail' ? scope.candidates : scope.sessionMembers;
    const hasLiveProcessInScope = (demand: ScopedDemand) => demand.scopes.some(scope =>
        scope.discovery === discovery && demandedPids(demand, scope).some(pid => scope.discovery.ownership.has(pid)));
    function syncWatchDemand() {
        // An admitted park uses the existing cadence to discover work while empty.
        const hasSamplingDemand = broadListeners.size > 0 || demands.size > 0;
        if (hasSamplingDemand && !releaseLive) {
            releaseLive = options.machineVitals.demandWatch('summary', options.machineVitals.observation()?.sampledAt ?? -1);
        } else if (!hasSamplingDemand && releaseLive) {
            releaseLive(!disposed);
            releaseLive = undefined;
        }
        const hasPortDemand = [...detailListeners].some(listener => {
            const demand = demands.get(listener);
            return broadListeners.has(listener) || !!demand && hasLiveProcessInScope(demand);
        });
        if (hasPortDemand && !portsController && options.localServiceRoutes) {
            portsController = new AbortController();
            void followPorts(portsController.signal, () => publishPorts?.());
        } else if (portsController && !hasPortDemand) {
            portsController.abort();
            portsController = undefined;
        }
    }
    function subscribe(listener: () => void, scope: ProcessesProjectionInput['scope'] | ScopedDemand, detail = true) {
        listeners.add(listener);
        if (typeof scope === 'string') broadListeners.add(listener);
        else demands.set(listener, scope);
        if (scope === 'all') allProcessListeners.add(listener);
        if (detail) detailListeners.add(listener);
        if (listeners.size === 1) {
            clearTimeout(metricExpiry); metricExpiry = undefined;
            const controller = new AbortController();
            activeController = controller;
            let firstMetricObservation = true;
            let portsChangedDuringWarmup = false;
            unsubscribeVitals = options.machineVitals.subscribe(() => {
                const sample = options.machineVitals.observation();
                if (ticking || !sample || !latestRead) return;
                ticking = (async () => {
                    const vitals = options.machineVitals.state();
                    // An admitted scoped watch can need discovery even before it has a usable census.
                    const refreshDue = vitals.state === 'reporting' && demands.size > 0 && discoveryExpired();
                    if (refreshDue) {
                        const read = await captureWatch('fresh', () => !disposed && !controller.signal.aborted && listeners.size > 0);
                        if (disposed || controller.signal.aborted || !listeners.size) return;
                        retainDiscovery(read);
                        if (read.status !== 'ok') {
                            clearMetrics();
                            notify();
                            return;
                        }
                        await Promise.all([...demands.values()].map(demand => demand.resolve()));
                        if (disposed || controller.signal.aborted || !listeners.size) return;
                    }
                    const indexed = discovery;
                    if (!indexed) return;
                    const broad = broadListeners.size > 0;
                    const includeAll = allProcessListeners.size > 0;
                    const selfPid = options.selfPid ?? process.pid;
                    const metricPids = new Set<number>([selfPid]);
                    if (broad) for (const row of indexed.ownership.values()) {
                        if (row.owner || includeAll) metricPids.add(row.pid);
                    }
                    // Broad Machine watches keep their existing series. Scoped history follows disclosed detail demand.
                    const historyPids = broad ? undefined : new Set<number>();
                    let hasScopedDemand = false;
                    for (const demand of demands.values()) {
                        const detailHistory = demand.kind === 'detail' ? historyPids : undefined;
                        for (const scope of demand.scopes) {
                            if (scope.discovery !== indexed) continue;
                            for (const pid of demandedPids(demand, scope)) if (indexed.ownership.has(pid)) {
                                metricPids.add(pid);
                                detailHistory?.add(pid);
                                hasScopedDemand = true;
                            }
                        }
                    }
                    if (!broad && !hasScopedDemand) {
                        if (refreshDue) notify();
                        return;
                    }
                    const snapshot = vitals.state === 'reporting'
                        ? await options.processOwnershipRuntime.readProcessMetrics([...metricPids], includeAll)
                        : { status: 'unavailable' as const, reason: vitals.reason };
                    if (disposed || controller.signal.aborted || !listeners.size) return;
                    if (indexed !== discovery) {
                        // An open may have refreshed discovery while this metric read was in flight.
                        notify();
                        return;
                    }
                    let changed = true;
                    if (snapshot.status === 'ok') {
                        metricError = undefined;
                        const observed = new Map(snapshot.rows.map(row => [row.pid, row]));
                        const partial = new Set(snapshot.partial?.filter(item => !observed.has(item.pid) || item.missing.includes('start')).map(item => item.pid));
                        // Only positive absence or a different birth retires cached
                        // ownership. An unreadable generation remains uncertain.
                        const retained = (row: { pid: number; start: ProcessStartIdentity }) => {
                            const current = observed.get(row.pid);
                            if (current && !equalProcessStart(row.start, current.start)) return false;
                            return !!current || partial.has(row.pid);
                        };
                        const retired = new Map<number, string>();
                        const rows = [];
                        for (const pid of metricPids) {
                            const row = indexed.ownership.get(pid);
                            if (!row) continue;
                            if (retained(row)) rows.push(row);
                            else {
                                retired.set(pid, processRef(pid, row.start));
                                indexed.ownership.delete(pid);
                                currentMetrics.delete(pid);
                            }
                        }
                        const owners = new Map<string, Map<number, string>>();
                        if (!historyPids || historyPids.size > 0) {
                            for (const row of rows) {
                                if (historyPids && !historyPids.has(row.pid)) continue;
                                if (!row.owner || row.level === 'left_behind' || row.level === 'not_happier') continue;
                                const key = processOwnerKey(row.owner);
                                const refs = owners.get(key) ?? new Map<number, string>();
                                refs.set(row.pid, processRef(row.pid, row.start));
                                owners.set(key, refs);
                            }
                        }
                        const principal = observed.get(options.selfPid ?? process.pid)?.principal ?? null;
                        const prior = indexed.index.byPid;
                        const priorPrincipal = prior.get(selfPid)?.principal ?? null;
                        const identityUnavailable = new Map<number, string>();
                        for (const row of rows) {
                            const current = observed.get(row.pid);
                            const previousPrincipal = prior.get(row.pid)?.principal ?? null;
                            const principalUncertain = current && (compareProcessPrincipals(current.principal, previousPrincipal) !== 'self'
                                || compareProcessPrincipals(previousPrincipal, priorPrincipal) === 'self'
                                    && compareProcessPrincipals(current.principal, principal) !== 'self');
                            if (!partial.has(row.pid) && !principalUncertain) continue;
                            identityUnavailable.set(row.pid, processRef(row.pid, row.start));
                        }
                        const retainedSnapshot = retired.size ? { ...snapshot, rows: snapshot.rows.filter(row => !retired.has(row.pid)) } : snapshot;
                        const observedMetrics = metrics.observe(retainedSnapshot, sample.intervalMs, owners, identityUnavailable,
                            options.machineVitals.host()?.effectiveCores, historyPids ? { retired, historyPids } : undefined);
                        for (const [pid, metric] of observedMetrics) currentMetrics.set(pid, metric);
                        if (retired.size) syncWatchDemand();
                        latestMetricAtMs = snapshot.capturedAtMs;
                        // A cold or expired CPU baseline needs two observations in
                        // this active watch. Returning after the first would let
                        // transport/re-arm gaps expire that baseline on every poll.
                        let hasCpuPercent = false;
                        for (const metric of observedMetrics.values()) {
                            if (metric.cpuPercent !== undefined) {
                                hasCpuPercent = true;
                                break;
                            }
                        }
                        const needsCpuBaseline = firstMetricObservation
                            && snapshot.rows.some(row => row.cpuTimeUs !== null && !identityUnavailable.has(row.pid))
                            && !hasCpuPercent;
                        if (needsCpuBaseline && !demands.size) return;
                    } else {
                        // Publish the loss of held metrics once. Repeated failures leave this watch parked.
                        changed = currentMetrics.size > 0 || portsChangedDuringWarmup;
                        clearMetrics();
                        metricError = snapshot.reason;
                        if (!changed) for (const listener of demands.keys()) listener();
                    }
                    firstMetricObservation = false;
                    portsChangedDuringWarmup = false;
                    if (changed) notify();
                })().finally(() => { ticking = undefined; discover(); });
                void ticking.catch(() => {});
            }, 'settled');
            unsubscribeSampling = options.machineVitals.subscribeSampling(() => {
                if (!options.machineVitals.isMonitoringOff()) return;
                metricError = 'monitoring_off';
                notify();
            });
            // Inventory enrichment joins the next measured answer; it must not
            // end a cold watch before that watch has observed its CPU baseline.
            publishPorts = () => {
                if (firstMetricObservation) portsChangedDuringWarmup = true;
                else notify();
            };
            discover();
        }
        syncWatchDemand();
        return () => {
            listeners.delete(listener);
            allProcessListeners.delete(listener);
            broadListeners.delete(listener);
            demands.delete(listener);
            detailListeners.delete(listener);
            syncWatchDemand();
            if (!listeners.size && unsubscribeVitals) {
                unsubscribeVitals?.(); unsubscribeVitals = undefined;
                unsubscribeSampling?.(); unsubscribeSampling = undefined;
                activeController?.abort(); activeController = undefined;
                publishPorts = undefined;
                // The existing parked-watch boundary lets the client re-arm without
                // repeating the ownership census or losing its metrics baseline.
                if (disposed) clearMetrics();
                else {
                    metricExpiry = setTimeout(() => {
                        metricExpiry = undefined; clearMetrics(); latestRead = undefined; latestDiscoveryAtMs = undefined; discovery = undefined; readDiscoveryIdentities = undefined; scopes.clear(); latestMetricAtMs = undefined; retainPorts(undefined);
                    }, MACHINE_WATCH_WINDOW_MS);
                    metricExpiry.unref?.();
                }
            }
        };
    }
    const scopedProjectionOptions = (indexed: NonNullable<typeof discovery>, scope: Pick<Scope, 'candidates' | 'identities'>) => ({
        ...options, discovery: indexed, candidates: scope.candidates, requesterIdentities: scope.identities,
        bootTimeMs, allProcessesVisible: false, confirmed: [], metrics: currentMetrics,
    });
    function resolveScope(read: Extract<ProcessOwnershipRead, { status: 'ok' }>, indexed: NonNullable<typeof discovery>,
        request: Pick<MachineProcessesScopedWatchInputV1, 'serverId' | 'machineId'>, requester: ProcessRequester, sessionId: string,
        retain = true): Promise<Scope> {
        const candidates = indexed.bySession.get(sessionId) ?? [];
        if (candidates.length === 0 && !indexed.byOwner.has(processOwnerKey({ kind: 'session', sessionId }))) {
            return Promise.resolve({ discovery: indexed, candidates, sessionMembers: [], identities: undefined });
        }
        const key = JSON.stringify([request.serverId, request.machineId, requester.custodianAccountId, requester.accountId, sessionId]);
        const retained = retain ? scopes.get(key) : undefined;
        if (retained) return retained;
        let identities: ProcessRequesterDisplayIdentities | undefined;
        // Retained discovery shares labels by Account; an unretained read asks Home itself.
        const readIdentities = retain ? readDiscoveryIdentities : options.readRequesterIdentities;
        const resolveIdentities: ReadProcessRequesterIdentities | undefined = readIdentities
            ? async accountIds => {
                identities = await readIdentities(accountIds);
                return identities;
            }
            : undefined;
        const disclosed: number[] = [];
        const sessionMembers: number[] = [];
        const projected = projectMachineProcesses(read, { machineId: request.machineId, sessionId, scope: 'happier', view: 'tree' },
            requester, {
                ...scopedProjectionOptions(indexed, { candidates, identities }), readCeiling: undefined,
                onDisclosedMember(pid, owner, custody) {
                    disclosed.push(pid);
                    if (owner.kind === 'session' && custody === 'proven') sessionMembers.push(pid);
                },
            }, resolveIdentities);
        const admitted = Promise.resolve(projected).then(() => ({ discovery: indexed, candidates: disclosed, sessionMembers, identities }));
        if (retain) scopes.set(key, admitted);
        return admitted;
    }
    function scopedObservation(requester: ProcessRequester, scope: Scope | undefined, pids: readonly number[] | undefined,
        held: Readonly<{ read: ProcessOwnershipRead | undefined; discovery: typeof discovery }> = { read: latestRead, discovery }) {
        const read = held.read;
        if (read?.status === 'unavailable') return { state: 'unavailable' as const, reason: read.reason };
        if (options.platform === 'linux' && bootTimeMs === undefined) return { state: 'unavailable' as const, reason: 'read_failed' as const };
        const indexed = held.discovery;
        if (!read || !indexed || scope?.discovery !== indexed || !pids?.some(pid => indexed.ownership.has(pid))) return { state: 'empty' as const };
        const unavailable = options.machineVitals.isMonitoringOff() ? 'monitoring_off' : metricError;
        if (unavailable) return { state: 'unavailable' as const, reason: unavailable,
            ...(unavailable === 'monitoring_off' ? { canChangeMonitoring: requester.accountId === requester.custodianAccountId } : {}) };
        return { state: 'ready' as const, indexed, scope, read, observedAtMs: latestMetricAtMs ?? read.snapshot.capturedAtMs };
    }
    function scopedDetail(request: Extract<MachineProcessesScopedWatchInputV1, { kind: 'detail' }>, requester: ProcessRequester,
        scope: Scope | undefined): MachineProcessesScopedDetailV1 {
        const base = { kind: 'detail' as const, sessionId: request.sessionId, platform: options.platform,
            evidenceModel: options.platform === 'darwin' ? 'tree_and_marker' as const : 'fenced' as const };
        const reading = scopedObservation(requester, scope, scope?.candidates);
        // A Session in the shared process may have nothing to measure. It is running all the same, so its owner is still projected.
        const observed = reading.state === 'empty' && scope && discovery === scope.discovery && latestRead?.status === 'ok'
            ? { state: 'ready' as const, indexed: scope.discovery, scope, read: latestRead,
                observedAtMs: latestMetricAtMs ?? latestRead.snapshot.capturedAtMs }
            : reading;
        if (observed.state !== 'ready') return { ...base, ...observed };
        const selection = request.process;
        const projected = projectMachineProcesses(observed.read, { machineId: request.machineId, sessionId: request.sessionId, scope: 'happier',
            view: 'tree', detailToken: selection?.ref }, requester, {
            ...scopedProjectionOptions(observed.indexed, observed.scope), indexedPorts,
        });
        return toScopedDetail(base, projected.owners, observed.indexed, currentMetrics, observed.observedAtMs,
            selection && { ref: selection.ref, readHistory: () => metrics.history(selection.historySince, [selection.ref])[selection.ref] });
    }
    function scopedSummary(requester: ProcessRequester, scope: Scope | undefined,
        held?: Parameters<typeof scopedObservation>[3]): SessionProcessSummaryV1 {
        const observed = scopedObservation(requester, scope, scope?.sessionMembers, held);
        if (observed.state !== 'ready') return observed;
        const total = readScopedProcessTotal(observed.scope.sessionMembers, observed.indexed, currentMetrics);
        return total.state === 'measured' ? { state: 'live', observedAtMs: observed.observedAtMs, total } : { state: 'empty' };
    }
    async function refreshScopedDiscovery(retryUnavailable: boolean, readPorts: boolean, signal?: AbortSignal): Promise<boolean> {
        await prepare();
        if (disposed || signal?.aborted) return false;
        const retryDiscovery = retryUnavailable && latestRead?.status === 'unavailable';
        if (!latestRead || discoveryDirty || retryDiscovery || (latestRead.status === 'ok' && discoveryExpired())) {
            const read = await captureWatch('shared', () => !disposed && !signal?.aborted);
            if (disposed || signal?.aborted) return false;
            retainDiscovery(read);
            if (readPorts) retainPorts(options.localServiceRoutes?.readCurrentSnapshot());
        }
        return true;
    }
    function readScopedResolution(ids: readonly string[], target: Pick<MachineProcessesScopedWatchInputV1, 'machineId' | 'serverId'>,
        requester: ProcessRequester): { discovery: typeof discovery; scopes: Promise<readonly Scope[]> } {
        const indexed = discovery;
        const read = latestRead;
        return { discovery: indexed, scopes: read?.status === 'ok' && indexed
            ? Promise.all(ids.map(id => resolveScope(read, indexed, target, requester, id))) : Promise.resolve([]) };
    }
    async function listSessionSummary(request: MachineProcessesSessionSummaryInputV1 & { serverId: string }, requester: ProcessRequester,
        signal?: AbortSignal): Promise<MachineProcessesSessionSummaryResultV1> {
        const envelope = { kind: 'session-summary' as const, sessionId: request.sessionId };
        const failed = { ...envelope, result: { state: 'unavailable' as const, reason: 'read_failed' as const } };
        if (!listeners.size && metricExpiry === undefined) {
            // No watch is open or parked, so nothing would retire a retained census or its grants: like list, get
            // and check, this read uses its own and keeps neither.
            await prepare();
            if (disposed || signal?.aborted) return failed;
            const read = await capture('shared');
            if (disposed || signal?.aborted) return failed;
            const indexed = read.status === 'ok' ? indexProcessDiscovery(read) : undefined;
            const scoped = read.status === 'ok' && indexed ? await resolveScope(read, indexed, request, requester, request.sessionId, false) : undefined;
            if (disposed || signal?.aborted) return failed;
            return { ...envelope, result: scopedSummary(requester, scoped, { read, discovery: indexed }) };
        }
        if (await refreshScopedDiscovery(true, false, signal)) {
            while (!disposed && !signal?.aborted) {
                const resolution = readScopedResolution([request.sessionId], request, requester);
                const [scoped] = await resolution.scopes;
                if (disposed || signal?.aborted) break;
                if (resolution.discovery === discovery) return { ...envelope, result: scopedSummary(requester, scoped) };
            }
        }
        return failed;
    }
    function unchangedWatch(signal?: AbortSignal): { changed: false } {
        // An elapsed park can re-arm. Disposal is terminal even while the daemon can still answer RPCs.
        if (disposed && !signal?.aborted) throw new RpcError('Processes view closed', RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE);
        return { changed: false };
    }

    async function watchScoped(request: MachineProcessesScopedWatchInputV1, requester: ProcessRequester,
        signal?: AbortSignal): Promise<MachineProcessesScopedWatchResultV1> {
        if (!await refreshScopedDiscovery(request.cursor === undefined, request.kind === 'detail', signal)) return unchangedWatch(signal);
        const ids = request.kind === 'detail' ? [request.sessionId] : request.sessionIds;
        let resolution: ReturnType<typeof readScopedResolution> | undefined;
        let subscribed: (() => void) | undefined;
        let admitted: readonly Scope[] = [];
        const resolve = async () => {
            while (!disposed) {
                const indexed = discovery;
                if (!resolution || resolution.discovery !== indexed) resolution = readScopedResolution(ids, request, requester);
                const scopes = await resolution.scopes;
                if (indexed !== discovery) continue;
                admitted = scopes;
                const demand = subscribed && demands.get(subscribed);
                if (demand && demand.scopes !== scopes) {
                    demand.scopes = scopes;
                    syncWatchDemand();
                }
                return;
            }
        };
        const snapshot = () => {
            const answer = request.kind === 'detail' ? scopedDetail(request, requester, admitted[0])
                : { kind: 'summary' as const, sessions: ids.map((sessionId, index) => ({ sessionId, result: scopedSummary(requester, admitted[index]) })) };
            // A position is private to this qualified selector and the facts it
            // can display. The collection clock alone does not wake the waiter.
            const semantic = answer.kind === 'detail'
                ? answer.state === 'live' ? { ...answer, observedAtMs: undefined, process: answer.process && {
                    row: answer.process.row, sampledAt: metrics.lastSampledAt(answer.process.row.ref),
                } } : answer
                : { ...answer, sessions: answer.sessions.map(({ sessionId, result }) => ({
                    sessionId, result: result.state === 'live' ? { ...result, observedAtMs: undefined } : result,
                })) };
            const cursor = createHash('sha256').update(JSON.stringify([request.serverId, request.machineId, requester.accountId,
                ids, request.kind === 'detail' ? request.process?.ref : null, semantic])).digest('base64url');
            return { answer, cursor };
        };
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
        watches.add(controller);
        try {
            await resolve();
            if (controller.signal.aborted || disposed) return unchangedWatch(signal);
            let current = snapshot();
            const result = await parkWatch({
                isNewer: () => current.cursor !== request.cursor,
                read: () => current,
                subscribe(settle) {
                    const check = () => {
                        void resolve().then(() => {
                            if (!subscribed || controller.signal.aborted) return;
                            current = snapshot();
                            if (current.cursor !== request.cursor) settle();
                        }).catch(() => {});
                    };
                    subscribed = check;
                    const release = subscribe(check, { kind: request.kind, scopes: admitted, resolve }, request.kind === 'detail');
                    return () => { subscribed = undefined; release(); };
                },
                signal: controller.signal,
            });
            return result.changed && !controller.signal.aborted && !disposed
                ? { changed: true, ...result.snapshot } : unchangedWatch(signal);
        } finally { watches.delete(controller); signal?.removeEventListener('abort', abort); }
    }

    const scope = (requester: ProcessRequester) => requester.accountId === requester.custodianAccountId && options.allProcessesVisible() ? 'all' as const : 'happier' as const;
    async function list(request: MachineProcessesAssociatedListInputV1, requester: ProcessRequester) {
        await prepare();
        // Port presentation follows the inventory watch. Unrelated endpoint/HTTP
        // probes must not hold the custody rows (or their fresh identity checks).
        const observedPorts = options.localServiceRoutes?.readCurrentSnapshot();
        const read = await capture('shared');
        return project(read, { ...request, scope: request.scope ?? 'happier', view: request.view ?? 'tree' }, requester, false, { ports: observedPorts });
    }
    async function detailed(request: MachineProcessesGetInputV1 | MachineProcessesCheckInputV1, requester: ProcessRequester, detailToken?: string) {
        await prepare();
        const observedPorts = options.localServiceRoutes?.readCurrentSnapshot();
        const read = await capture('fresh');
        if (read.status !== 'ok') throw new Error(`Process evidence unavailable: ${read.reason}`);
        const answer = await project(read, { machineId: request.machineId, scope: scope(requester), view: 'tree', ...(detailToken ? { detailToken } : {}) }, requester, true, { ports: observedPorts });
        if (answer.state === 'unavailable') throw new Error(`Process evidence unavailable: ${answer.reason}`);
        const unreadable = new Set(read.snapshot.partial?.filter(item => ['start', 'status', 'principal'].some(fact => item.missing.includes(fact)))
            .map(item => item.pid));
        return { answer, unreadable };
    }
    function visibleRows(answer: Awaited<ReturnType<typeof project>>): Array<ProcessRowV1 | NotHappierRowV1> {
        // Get and check carry owner separately; keep their shared process row
        // within its strict schema rather than leaking Left-behind's envelope.
        const leftBehind = answer.leftBehind.map(({ owner: _owner, confirmedAtMs: _confirmedAtMs, ...row }) => row);
        return [...answer.owners.flatMap(owner => owner.members), ...leftBehind, ...(answer.notHappier?.flatMap(group => group.members) ?? [])];
    }
    return {
        list,
        listSessionSummary,
        watchScoped,
        async watch(request: MachineProcessesWatchInputV1, requester: ProcessRequester, signal?: AbortSignal): Promise<MachineProcessesWatchResultV1> {
            await prepare();
            if (signal?.aborted || disposed) return unchangedWatch(signal);
            if (request.since === undefined || request.scope === 'all' && (requester.accountId !== requester.custodianAccountId || !options.allProcessesVisible())) {
                const read = await captureWatch('shared', () => !disposed && !signal?.aborted);
                if (signal?.aborted || disposed) return unchangedWatch(signal);
                retainDiscovery(read);
                retainPorts(options.localServiceRoutes?.readCurrentSnapshot());
                const answer = await project(read, request, requester, false, { ports });
                return signal?.aborted || disposed ? unchangedWatch(signal) : { changed: true, answer };
            }
            let ownershipAtArm = latestRead;
            let since = request.since;
            const refreshForDiscovery = discoveryDirty;
            const ownershipCapturedAtMs = latestRead?.status === 'ok' ? latestRead.snapshot.capturedAtMs : undefined;
            if (discoveryDirty || ownershipCapturedAtMs === undefined || Date.now() - ownershipCapturedAtMs >= MACHINE_WATCH_WINDOW_MS) {
                const previousOwnership = discovery?.ownership;
                const vitalsUnavailable = options.machineVitals.state().state === 'unavailable' || metricError !== undefined;
                const read = await captureWatch('shared', () => !disposed && !signal?.aborted);
                if (signal?.aborted || disposed) return unchangedWatch(signal);
                retainDiscovery(read);
                if (!refreshForDiscovery && !options.machineVitals.isMonitoringOff()
                    && (!vitalsUnavailable || isDeepStrictEqual(previousOwnership, discovery?.ownership))) {
                    // Healthy sampling can collect a CPU pair. Without readings,
                    // publish discovery changes and park repeated identical censuses.
                    ownershipAtArm = latestRead;
                    since = Math.max(since, latestMetricAtMs ?? 0);
                }
            }
            if (signal?.aborted || disposed) return unchangedWatch(signal);
            const read = () => project(latestRead!, request, requester, true);
            const newer = () => !!latestRead && (latestRead.status !== 'ok'
                || resolveMachineProcessesUnavailableReason(latestRead, request, requester, { platform: options.platform,
                    bootTimeMs, allProcessesVisible: options.allProcessesVisible() }) !== undefined
                || latestRead !== ownershipAtArm
                || (latestMetricAtMs ?? latestRead.snapshot.capturedAtMs) > since);
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) controller.abort();
            watches.add(controller);
            try {
                const answer = await parkWatch({ isNewer: newer,
                    subscribe: listener => subscribe(listener, request.scope), read,
                    signal: controller.signal });
                if (!answer.changed) return unchangedWatch(signal);
                const snapshot = await answer.snapshot;
                return controller.signal.aborted || disposed ? unchangedWatch(signal) : { changed: true, answer: snapshot };
            } finally { watches.delete(controller); signal?.removeEventListener('abort', abort); }
        },
        async get(request: MachineProcessesGetInputV1, requester: ProcessRequester): Promise<MachineProcessesGetResultV1> {
            const { answer } = await detailed(request, requester, request.ref);
            const row = visibleRows(answer).find(candidate => candidate.ref === request.ref) ?? null;
            const owner = row ? answer.owners.find(candidate => candidate.members.some(member => member.ref === row.ref))?.owner
                ?? answer.leftBehind.find(candidate => candidate.ref === row.ref)?.owner : undefined;
            return { row, ...(owner ? { owner } : {}), ...(row && answer.history?.[row.ref] ? { history: [...answer.history[row.ref]] } : {}) };
        },
        async check(request: MachineProcessesCheckInputV1, requester: ProcessRequester): Promise<MachineProcessesCheckResultV1> {
            const { answer, unreadable } = await detailed(request, requester);
            const rows = visibleRows(answer);
            const rowByPid = new Map<number, ProcessRowV1 | NotHappierRowV1>();
            for (const row of rows) {
                if (!rowByPid.has(row.pid)) rowByPid.set(row.pid, row);
            }
            const ownerByRef = new Map<string, (typeof answer.owners)[number]['owner'] | (typeof answer.leftBehind)[number]['owner']>();
            for (const candidate of answer.owners) {
                for (const member of candidate.members) {
                    if (!ownerByRef.has(member.ref)) ownerByRef.set(member.ref, candidate.owner);
                }
            }
            for (const candidate of answer.leftBehind) {
                if (!ownerByRef.has(candidate.ref)) ownerByRef.set(candidate.ref, candidate.owner);
            }
            return { checks: request.refs.map(ref => {
                const decoded = decodeProcessRef(ref);
                const row = decoded ? rowByPid.get(decoded.pid) : undefined;
                if (!row) return decoded && unreadable.has(decoded.pid)
                    ? { ref, present: true, identityEqual: false, reasonCode: 'ownership_unavailable' }
                    : { ref, present: false, identityEqual: false };
                if (row.ref !== ref) return { ref, present: true, identityEqual: false };
                const owner = ownerByRef.get(ref);
                return { ref, present: true, identityEqual: true, level: 'level' in row ? row.level : 'not_happier', owner: owner ?? null, memoryBytes: row.memoryBytes, row };
            }) };
        },
        dispose() { disposed = true; for (const controller of watches) controller.abort();
            unsubscribeLaunches();
            unsubscribeVitals?.(); unsubscribeSampling?.(); releaseLive?.(false); activeController?.abort(); portsController?.abort();
            scopes.clear(); discovery = undefined; readDiscoveryIdentities = undefined;
            clearTimeout(metricExpiry); metricExpiry = undefined; clearMetrics();
            retainPorts(undefined); latestRead = undefined; latestDiscoveryAtMs = undefined; latestMetricAtMs = undefined; },
    };
}
export type MachineProcessesView = ReturnType<typeof createMachineProcessesView>;
