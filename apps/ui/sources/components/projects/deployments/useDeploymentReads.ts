import * as React from 'react';

import type { VersionComparisonInputV1, VersionComparisonResultV1 } from '@happier-dev/database-protocol';
import { readHostedDeploymentTarget } from './deploymentPresentation';
import type { DeploymentUiRollbackInput } from './deploymentActions';
import type { DeploymentEnvironmentCollectionV1, DeploymentEnvironmentHeaderV1, DeploymentPreMigrationBackupV1 } from '@happier-dev/deployments/contracts/v1';
import { selectDeploymentReceiptRetainedHistoryV1 } from '@happier-dev/deployments';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createDeploymentActivityOperationReaders } from './deploymentActivityRead';
import type {
    DeploymentReadControllerV1, DeploymentReadDemandV1, DeploymentReadLeaseV1, DeploymentReadSnapshotV1, DeploymentReadResultV1,
    DeploymentReadPageFactsV1, DeploymentReadPageLeaseV1,
    DeploymentCollectionQueryV1, DeploymentHistoryQueryV1, DeploymentAccountDomainPageQueryV1, DeploymentDataServiceQueryV1,
    DeploymentEnvironmentHealthMemberV1, DeploymentEnvironmentHistoryFilterV1, DeploymentActivityItemV1,
} from '@happier-dev/deployments';

const IDLE = Object.freeze({ status: 'idle' as const, value: null, failure: null });
const INACTIVE = Object.freeze({ mounted: false, visible: false, focused: false });
const NO_TAB_ITEMS: readonly never[] = Object.freeze([]);

/** Presentation states consume the controller's decision; they never authorize a read. */
export type DeploymentEnvironmentTabResult<T> = Readonly<{ items: readonly T[] }> & (
    | Readonly<{ status: 'loading' | 'ready' | 'empty' }>
    | Readonly<{ status: 'unavailable'; reason: string; retryable: boolean; retry(): Promise<void> }>
    | Readonly<{ status: 'denied'; reason: 'deployment_access_denied' }>
);

export function projectDeploymentEnvironmentTabResult<T>(snapshot: Pick<DeploymentReadSnapshotV1<unknown>, 'status' | 'failure'>,
    items: readonly T[], retry: () => Promise<void>, coverage?: DeploymentEnvironmentCollectionV1['coverage'],
    partialReason = 'deployment_content_unavailable'): DeploymentEnvironmentTabResult<T> {
    if (snapshot.status === 'unavailable') {
        if (snapshot.failure?.code === 'deployment_access_denied') return { status: 'denied', reason: snapshot.failure.code, items: NO_TAB_ITEMS };
        return { status: 'unavailable', items, reason: snapshot.failure?.code ?? 'deployment_unavailable',
            retryable: snapshot.failure?.retryable ?? false, retry };
    }
    if (snapshot.status !== 'ready') return { status: 'loading', items };
    if (coverage === 'partial') return { status: 'unavailable', items, reason: partialReason,
        retryable: true, retry };
    return { status: items.length ? 'ready' : 'empty', items };
}

/** The controller spends private continuation state only for explicit navigation intent. */
function useDeploymentPage<T extends DeploymentReadPageFactsV1, PageOption extends string>(
    acquire: ((initialDemand: DeploymentReadDemandV1) => DeploymentReadPageLeaseV1<T, PageOption>) | null, demand: DeploymentReadDemandV1,
    readRetained?: () => DeploymentReadSnapshotV1<T> | null,
) {
    const lease = useDeploymentLeaseBinding(acquire, demand);
    const read = useDeploymentSnapshot<T>(lease, demand, readRetained);
    // Button callers may pass a native press event. Only the explicit page option is navigation state.
    const nextPage = React.useCallback((option?: PageOption) => lease?.nextPage(typeof option === 'string' ? option : undefined), [lease]);
    const previousPage = React.useCallback(() => lease?.previousPage(), [lease]);
    const { snapshot } = read;
    return React.useMemo(() => ({ ...read, hasNextPage: snapshot.status === 'ready' && (snapshot.value?.hasNextPage ?? false),
        hasPreviousPage: snapshot.value?.hasPreviousPage ?? false, nextPage, previousPage }), [read, snapshot, nextPage, previousPage]);
}

function useDeploymentLeaseBinding<L extends DeploymentReadLeaseV1<unknown>>(
    acquire: ((initialDemand: DeploymentReadDemandV1) => L) | null, demand: DeploymentReadDemandV1,
) {
    const currentDemand = React.useRef(demand);
    React.useLayoutEffect(() => { currentDemand.current = demand; }, [demand]);
    const [binding, setBinding] = React.useState<Readonly<{
        acquire: typeof acquire; lease: L | null;
    }> | null>(null);
    // Acquire only after commit: abandoned/StrictMode renders own no demand.
    React.useEffect(() => {
        if (!acquire) {
            setBinding(current => current === null ? null : null);
            return;
        }
        const lease = acquire(currentDemand.current);
        setBinding({ acquire, lease });
        return () => { lease.release(); };
    }, [acquire]);
    // A changed resource cannot briefly disclose the previous resource's body.
    return binding?.acquire === acquire ? binding.lease : null;
}

/** React owns presentation demand; the shared controller owns all records and reads. */
function useDeploymentSnapshot<T>(lease: DeploymentReadLeaseV1<T> | null, demand: DeploymentReadDemandV1,
    readRetained?: () => DeploymentReadSnapshotV1<T> | null) {
    const { mounted, visible, focused, healthEnvironmentIds } = demand;
    React.useEffect(() => {
        lease?.setDemand({ mounted, visible, focused, healthEnvironmentIds });
    }, [lease, mounted, visible, focused, healthEnvironmentIds]);
    const subscribe = React.useCallback((listener: () => void) => lease?.subscribe(listener) ?? (() => {}), [lease]);
    const getSnapshot = React.useCallback(() => lease?.getSnapshot() ?? readRetained?.() ?? IDLE, [lease, readRetained]);
    const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const refresh = React.useCallback(() => lease?.refresh({ supersede: true }) ?? Promise.resolve(), [lease]);
    return React.useMemo(() => ({ snapshot, refresh, getSnapshot }), [snapshot, refresh, getSnapshot]);
}

function useDeploymentLease<T>(acquire: ((initialDemand: DeploymentReadDemandV1) => DeploymentReadLeaseV1<T>) | null, demand: DeploymentReadDemandV1) {
    return useDeploymentSnapshot(useDeploymentLeaseBinding(acquire, demand), demand);
}

export function useDeploymentVersionComparisonRead<T>(
    controller: DeploymentReadControllerV1 | null, environmentId: string | null, source: string | null,
    comparison: VersionComparisonInputV1 | null, read: (input: VersionComparisonInputV1, signal: AbortSignal) => Promise<DeploymentReadResultV1<T>>,
    demand: DeploymentReadDemandV1,
) {
    const acquire = React.useMemo(() => controller && environmentId && source && comparison
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireVersionComparison(environmentId, source, comparison, read, initialDemand)
        : null, [controller, environmentId, source, comparison, read]);
    return useDeploymentLease(acquire, demand);
}

type ComparisonSnapshots = ReadonlyMap<string, DeploymentReadSnapshotV1<VersionComparisonResultV1>>;

export function useDeploymentVersionComparisonReads(
    controller: DeploymentReadControllerV1 | null, environmentId: string | null, source: string | null,
    comparisons: ReadonlyMap<string, VersionComparisonInputV1>,
    read: (input: VersionComparisonInputV1, signal: AbortSignal) => Promise<DeploymentReadResultV1<VersionComparisonResultV1>>,
    demand: DeploymentReadDemandV1,
) {
    const acquire = React.useMemo(() => {
        if (!controller || !environmentId || !source || !comparisons.size) return null;
        return (initialDemand: DeploymentReadDemandV1): DeploymentReadLeaseV1<ComparisonSnapshots> => {
            const leases = [...comparisons].map(([key, comparison]) =>
                [key, controller.acquireVersionComparison(environmentId, source, comparison, read, initialDemand)] as const);
            let snapshot: DeploymentReadSnapshotV1<ComparisonSnapshots> = IDLE;
            return {
                getSnapshot() {
                    const entries = leases.map(([key, lease]) => [key, lease.getSnapshot()] as const);
                    if (entries.some(([key, next]) => snapshot.value?.get(key) !== next)) {
                        snapshot = { status: 'ready', value: new Map(entries), failure: null };
                    }
                    return snapshot;
                },
                subscribe(listener) {
                    const stops = leases.map(([, lease]) => lease.subscribe(listener));
                    return () => { for (const stop of stops) stop(); };
                },
                async refresh(options) {
                    await Promise.all(leases.map(([, lease]) => lease.refresh(options)));
                },
                setDemand(nextDemand) { for (const [, lease] of leases) lease.setDemand(nextDemand); },
                release() { for (const [, lease] of leases) lease.release(); },
            };
        };
    }, [controller, environmentId, source, comparisons, read]);
    return useDeploymentLease(acquire, demand);
}

export function useDeploymentCollection(controller: DeploymentReadControllerV1 | null, demand: DeploymentReadDemandV1,
    query: DeploymentCollectionQueryV1 = {}, visibleHealthOnly = false) {
    const [healthIdsKey, setHealthIdsKey] = React.useState('[]');
    const healthEnvironmentIds = React.useMemo(() => JSON.parse(healthIdsKey) as string[], [healthIdsKey]);
    const setHealthEnvironmentIds = React.useCallback((ids: readonly string[]) => {
        setHealthIdsKey(JSON.stringify([...new Set(ids)].sort()));
    }, []);
    const environmentIds = query.environmentIds === undefined ? undefined : [...new Set(query.environmentIds)].sort();
    const environmentIdsKey = JSON.stringify(environmentIds);
    const previewPullRequestIds = query.previewPullRequestIds === undefined ? undefined : [...new Set(query.previewPullRequestIds)].sort();
    const previewPullRequestIdsKey = JSON.stringify(previewPullRequestIds);
    const read = React.useMemo(() => {
        if (!controller) return null;
        const position: DeploymentCollectionQueryV1 = { cursor: query.cursor, machineId: query.machineId, environmentIds,
            includeTotal: query.includeTotal, includeDeleted: query.includeDeleted, includeDatabaseMoveCandidates: query.includeDatabaseMoveCandidates,
            namesOnly: query.namesOnly,
            previewRepositoryId: query.previewRepositoryId, previewPullRequestIds,
            previewTemplateEnvironmentId: query.previewTemplateEnvironmentId, previewRepository: query.previewRepository,
            findPreview: query.findPreview, allPages: query.allPages };
        return {
            acquire: (initialDemand: DeploymentReadDemandV1) => controller.acquireCollection(position, initialDemand),
            readRetained: () => controller.getCollectionSnapshot(position),
        };
        // The canonical set key preserves the lease across equivalent inline vectors.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [controller, query.cursor, query.machineId, query.includeTotal, query.includeDeleted, query.includeDatabaseMoveCandidates, query.namesOnly, environmentIdsKey,
        query.previewRepositoryId, previewPullRequestIdsKey, query.previewTemplateEnvironmentId, query.previewRepository,
        query.findPreview, query.allPages]);
    const page = useDeploymentPage(read?.acquire ?? null,
        visibleHealthOnly ? { ...demand, healthEnvironmentIds } : demand, read?.readRetained);
    return React.useMemo(() => ({ ...page, setHealthEnvironmentIds }), [page, setHealthEnvironmentIds]);
}

const NO_ENVIRONMENT_TITLES: ReadonlyMap<string, string> = new Map();

/** The mounted reader updates one selection. Its controller owns the admitted overlap. */
/** Undefined while they load; null when they couldn't be read. */
export function useDeploymentNamedEnvironments(controller: DeploymentReadControllerV1 | null, environmentIds: readonly string[],
    demand: DeploymentReadDemandV1): DeploymentEnvironmentCollectionV1['items'] | null | undefined {
    const currentIds = React.useRef(environmentIds);
    React.useLayoutEffect(() => { currentIds.current = environmentIds; }, [environmentIds]);
    const acquire = React.useMemo(() => controller
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireEnvironmentTitles(currentIds.current, initialDemand)
        : null, [controller]);
    const lease = useDeploymentLeaseBinding(acquire, demand);
    React.useLayoutEffect(() => { lease?.select(environmentIds); }, [lease, environmentIds]);
    const { snapshot } = useDeploymentSnapshot(lease, demand);
    return snapshot.status === 'ready' || snapshot.status === 'loading' || snapshot.status === 'idle' ? snapshot.value?.items : null;
}

export function useDeploymentEnvironmentTitles(controller: DeploymentReadControllerV1 | null, environmentIds: readonly string[],
    demand: DeploymentReadDemandV1): ReadonlyMap<string, string> {
    const items = useDeploymentNamedEnvironments(controller, environmentIds, demand);
    return React.useMemo(() => {
        if (!items?.length || environmentIds.length === 0) return NO_ENVIRONMENT_TITLES;
        const requested = new Set(environmentIds);
        return new Map(items.flatMap(({ environment, title }) => requested.has(environment.id) ? [[environment.id, title] as const] : []));
    }, [environmentIds, items]);
}

export function useDeploymentDomainPage(controller: DeploymentReadControllerV1 | null, demand: DeploymentReadDemandV1,
    query: DeploymentAccountDomainPageQueryV1 = {}) {
    const domainIds = query.domainIds === undefined ? undefined : [...new Set(query.domainIds)].sort();
    const domainIdsKey = JSON.stringify(domainIds);
    const acquire = React.useMemo(() => {
        if (!controller) return null;
        const position: DeploymentAccountDomainPageQueryV1 = { cursor: query.cursor, limit: query.limit,
            ...(domainIds === undefined ? {} : { domainIds }) };
        return (initialDemand: DeploymentReadDemandV1) => controller.acquireDomainPage(position, initialDemand);
        // The canonical set key preserves the lease across equivalent inline vectors.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [controller, query.cursor, query.limit, domainIdsKey]);
    return useDeploymentPage(acquire, demand);
}

export function useDeploymentDataServicePage(controller: DeploymentReadControllerV1 | null, demand: DeploymentReadDemandV1,
    query: DeploymentDataServiceQueryV1 = {}) {
    const acquire = React.useMemo(() => controller ? (initialDemand: DeploymentReadDemandV1) => controller.acquireDataServicePage(query, initialDemand) : null,
        [controller, query.cursor, query.limit, query.environmentId, query.database, query.operationalFacts]);
    return useDeploymentPage(acquire, demand);
}

/** Navigation consumes the owner's stable summary, never folds receipt rows itself. */
export function useDeploymentActivity(controller: DeploymentReadControllerV1 | null, demand: DeploymentReadDemandV1) {
    const acquire = React.useMemo(() => controller ? (initialDemand: DeploymentReadDemandV1) => controller.acquireActivity(initialDemand) : null, [controller]);
    return useDeploymentLease(acquire, demand);
}

export function useDeploymentChangesRead(controller: DeploymentReadControllerV1 | null, demand: DeploymentReadDemandV1) {
    const lease = useDeploymentLeaseBinding(controller?.acquireChanges ?? null, demand);
    return useDeploymentSnapshot(lease, demand, controller?.getChangesSnapshot);
}

export function useDeploymentChip(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    deploymentId: string | null, demand: DeploymentReadDemandV1) {
    const acquire = React.useMemo(() => controller && environmentId && deploymentId
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireReceiptChip(environmentId, deploymentId, initialDemand) : null,
    [controller, environmentId, deploymentId]);
    return useDeploymentLease(acquire, demand);
}

/** The Environment record alone, for consumers that only name it (an API token's grant). */
export function useDeploymentEnvironmentRecord(controller: DeploymentReadControllerV1 | null, environmentId: string | null, demand: DeploymentReadDemandV1) {
    return useEnvironmentRead(controller, environmentId, demand, false);
}

/** One Environment's record with its health aggregate, without the page's registry update check or health notices. */
export function useDeploymentEnvironmentHealthRecord(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    demand: DeploymentReadDemandV1) {
    return useEnvironmentRead(controller, environmentId, demand, true);
}

function useEnvironmentRead(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    demand: DeploymentReadDemandV1, health: boolean | string) {
    return useDeploymentSnapshot(useEnvironmentLease(controller, environmentId, demand, health), demand);
}

function useEnvironmentLease(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    demand: DeploymentReadDemandV1, health: boolean | string) {
    const acquire = React.useMemo(() => controller && environmentId
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireEnvironment(environmentId, initialDemand, { health }) : null,
    [controller, environmentId, health]);
    return useDeploymentLeaseBinding(acquire, demand);
}

/** Names and retained captures consume the same exact record leases as detail pages. */
export type DeploymentReferenceResult<T> =
    | Readonly<{ status: 'loading'; value: null }>
    | Readonly<{ status: 'ready'; value: T }>
    | Readonly<{ status: 'unavailable'; value: T | null; reason: string; retryable: boolean }>;

export type DeploymentRetainedBackupSummary = Readonly<{
    deploymentId: string;
    targetLinkId: string;
    backupId: string;
    /** Native capture time is the retained label; snapshots have no user-authored name. */
    label: string;
    /** Historical evidence; prepare verifies that the native snapshot is still usable. */
    capture: DeploymentPreMigrationBackupV1;
}>;

function referenceResult<T>(snapshot: Pick<DeploymentReadSnapshotV1<unknown>, 'status' | 'failure'>,
    value: T | null, absentReason: string): DeploymentReferenceResult<T> {
    if (snapshot.status === 'unavailable') return { status: 'unavailable', value,
        reason: snapshot.failure?.code ?? 'deployment_unavailable', retryable: snapshot.failure?.retryable ?? false };
    if (snapshot.status !== 'ready') return { status: 'loading', value: null };
    return value === null ? { status: 'unavailable', value: null, reason: absentReason, retryable: false }
        : { status: 'ready', value };
}

/** Receipt ids come from the existing Environment history page or the restore input.
 * An optional snapshot id selects that exact retained capture; no older receipt search.
 * After prepare, consume its source/destination/safetyBackup evidence directly. */
export function useEnvironmentBackupSummary(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    receiptId: string | null, demand: DeploymentReadDemandV1, backupId?: string | null) {
    const read = useReceiptRead(controller, environmentId, receiptId, demand);
    return projectEnvironmentBackupSummary(read, Boolean(controller && environmentId && receiptId), backupId);
}

export function projectEnvironmentBackupSummary(read: ReturnType<typeof useReceiptRead>, hasReceipt: boolean,
    backupId?: string | null) {
    const receipt = read.snapshot.value;
    const capture = receipt?.content?.ownServer?.preMigrationBackup;
    const summary: DeploymentRetainedBackupSummary | null = receipt && capture
        && (backupId == null || capture.source.snapshot.snapshotId === backupId)
        ? { deploymentId: receipt.deployment.id, targetLinkId: receipt.deployment.targetLinkId,
            backupId: capture.source.snapshot.snapshotId, label: capture.source.snapshot.time, capture } : null;
    const result: DeploymentReferenceResult<DeploymentRetainedBackupSummary> = !hasReceipt
        ? { status: 'unavailable', value: null, reason: 'backup_receipt_required', retryable: false }
        : referenceResult(read.snapshot, summary, 'backup_required');
    return { result, retry: read.refresh };
}

/** Native current facts only. OPS-P50's unpublished monitor kinds are not inferred from notices. */
export function useDeploymentEnvironmentChecks(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    demand: DeploymentReadDemandV1) {
    const read = useEnvironmentRead(controller, environmentId, demand, true);
    const feed = read.snapshot.value?.healthFeed;
    const items = feed?.members ?? NO_TAB_ITEMS;
    let result: DeploymentEnvironmentTabResult<DeploymentEnvironmentHealthMemberV1>;
    if (read.snapshot.status !== 'ready') result = projectDeploymentEnvironmentTabResult(read.snapshot, items, read.refresh);
    else if (feed?.status === 'loading') result = { status: 'loading', items };
    else if (!feed || feed.status === 'partial' || feed.status === 'unavailable') {
        const failure = feed?.members.find(member => member.failure)?.failure;
        result = projectDeploymentEnvironmentTabResult({ status: 'unavailable', failure: failure ?? null }, items, read.refresh);
    } else result = projectDeploymentEnvironmentTabResult(read.snapshot, items, read.refresh);
    return { result, retry: read.refresh, feed: feed ?? null };
}

export function useDeploymentEnvironmentDomains(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    demand: DeploymentReadDemandV1, query: Readonly<{ cursor?: string }> = {}) {
    const acquire = React.useMemo(() => controller && environmentId
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireDomains(environmentId, query, initialDemand) : null,
    [controller, environmentId, query.cursor]);
    const read = useDeploymentPage(acquire, demand);
    return { ...read, result: projectDeploymentEnvironmentTabResult(read.snapshot, read.snapshot.value?.items ?? NO_TAB_ITEMS,
        read.refresh, read.snapshot.value?.coverage),
        retry: read.refresh };
}

/** Configuration belongs to the Environment; retained status belongs to the selected receipt. */
export function useDeploymentEnvironmentBackups(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    demand: DeploymentReadDemandV1, receiptId: string | null = null) {
    const read = useEnvironmentRead(controller, environmentId, demand, false);
    const retained = useEnvironmentBackupSummary(controller, environmentId, receiptId, demand);
    const backup = read.snapshot.value?.content?.backup;
    const items = React.useMemo(() => backup === undefined ? NO_TAB_ITEMS : [backup], [backup]);
    const retry = React.useCallback(() => Promise.all([read.refresh(), retained.retry()]).then(() => {}),
        [read.refresh, retained.retry]);
    return { result: projectDeploymentEnvironmentTabResult(read.snapshot, items, retry), retry,
        environmentRead: read, statusRead: retained.result };
}

export function useDeploymentEnvironment(controller: DeploymentReadControllerV1 | null, environmentId: string | null, demand: DeploymentReadDemandV1) {
    const lease = useEnvironmentLease(controller, environmentId, demand, true);
    const read = useDeploymentSnapshot(lease, demand);
    return { ...read, joinRefresh: () => lease?.refresh({ pendingOnly: true }),
        healthFeed: read.snapshot.value?.healthFeed ?? null };
}

const NO_HISTORY_QUERY: DeploymentHistoryQueryV1 = Object.freeze({});

export function useDeploymentHistory(controller: DeploymentReadControllerV1 | null, environmentId: string | null, demand: DeploymentReadDemandV1,
    query: DeploymentHistoryQueryV1 = NO_HISTORY_QUERY) {
    const { cursor, limit, state, actorAccountId, operation, attemptsOnly, headersOnly } = query;
    // The read owner applies the narrowing before paging; each distinct query is its own keyed page lease.
    const acquire = React.useMemo(() => controller && environmentId
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireHistory(environmentId, { ...(cursor === undefined ? {} : { cursor }),
            ...(limit === undefined ? {} : { limit }),
            ...(state === undefined ? {} : { state }), ...(actorAccountId === undefined ? {} : { actorAccountId }),
            ...(operation === undefined ? {} : { operation }), ...(attemptsOnly ? { attemptsOnly } : {}),
            ...(headersOnly ? { headersOnly } : {}) }, initialDemand) : null,
    [controller, environmentId, cursor, limit, state, actorAccountId, operation, attemptsOnly, headersOnly]);
    const read = useDeploymentPage(acquire, demand);
    return { ...read, result: projectDeploymentEnvironmentTabResult(read.snapshot, read.snapshot.value?.items ?? NO_TAB_ITEMS,
        read.refresh, read.snapshot.value?.coverage) };
}

/** The full History tab borrows a mixed page. Redacted readers retain their receipt-only view. */
export function useDeploymentEnvironmentHistory(input: Readonly<{
    controller: DeploymentReadControllerV1;
    environmentId: string;
    environment: DeploymentEnvironmentHeaderV1 | null;
    machineIds: readonly string[];
    lifetime: ServerAccountScopeLifetime | null;
    demand: DeploymentReadDemandV1;
    filters: DeploymentEnvironmentHistoryFilterV1;
    headersOnly: boolean;
}>) {
    const { controller, environmentId, environment, machineIds, lifetime, demand, headersOnly } = input;
    const { state, actorAccountId, operation } = input.filters;
    const mixed = Boolean(environment && lifetime && !headersOnly && machineIds.length > 0);
    const legacy = useDeploymentHistory(mixed ? null : controller, environmentId, demand, {
        state, actorAccountId, operation: operation === 'restore' ? undefined : operation, ...(headersOnly ? { headersOnly: true } : {}),
    });
    const acquire = React.useMemo(() => mixed && environment && lifetime
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireEnvironmentHistory(environment,
            { state, actorAccountId, operation }, machineIds, signal => createDeploymentActivityOperationReaders(lifetime, signal), initialDemand)
        : null, [mixed, controller, environment, lifetime, machineIds, state, actorAccountId, operation]);
    const read = useDeploymentPage(acquire, demand);
    const receipts = React.useMemo(() => legacy.result.items.map(receipt =>
        ({ kind: 'receipt' as const, id: `receipt:${receipt.id}`, receipt })), [legacy.result.items]);
    type Row = Extract<DeploymentActivityItemV1, { kind: 'operation' }> | typeof receipts[number];
    const page = read.snapshot.value;
    // Offline Computers can withhold restore rows while Home receipts remain readable.
    const onlyOfflineMachines = page && page.items.length > 0 && page.unavailableSources.length > 0
        && page.unavailableSources.every(source => source.kind === 'machine' && source.code === 'machine_rpc_unavailable');
    const result = mixed
        ? projectDeploymentEnvironmentTabResult<Row>(read.snapshot, page?.items ?? NO_TAB_ITEMS,
            read.refresh, onlyOfflineMachines ? undefined : page?.coverage, page?.unavailableSources[0]?.code)
        : { ...legacy.result, items: receipts };
    return { ...(mixed ? read : legacy), result, restoreFilter: mixed };
}

export function useDeploymentAttemptHistory(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    demand: DeploymentReadDemandV1) {
    return useDeploymentHistory(controller, environmentId, demand, { attemptsOnly: true });
}

/** Exact Receipt and its observation, without Environment or retained-history demand. */
export function useReceiptRead(controller: DeploymentReadControllerV1 | null, environmentId: string | null, deploymentId: string | null,
    demand: DeploymentReadDemandV1) {
    const acquire = React.useMemo(() => controller && environmentId && deploymentId
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireReceipt(environmentId, deploymentId, initialDemand) : null,
    [controller, environmentId, deploymentId]);
    return useDeploymentLease(acquire, demand);
}

export function useDeploymentReceipt(controller: DeploymentReadControllerV1 | null, environmentId: string | null, deploymentId: string | null,
    demand: DeploymentReadDemandV1, options?: Readonly<{ health?: false }>) {
    const read = useReceiptRead(controller, environmentId, deploymentId, demand);
    const environment = useEnvironmentRead(controller, environmentId, demand, options?.health ?? deploymentId ?? false);
    const acquireHistory = React.useMemo(() => controller && environmentId && deploymentId
        ? (initialDemand: DeploymentReadDemandV1) => controller.acquireRetainedHistory(environmentId, initialDemand) : null,
    [controller, environmentId, deploymentId]);
    const historyLease = useDeploymentLeaseBinding(acquireHistory, demand);
    const history = useDeploymentSnapshot<ReturnType<typeof selectDeploymentReceiptRetainedHistoryV1>>(historyLease, demand);
    const detail = environment.snapshot.value;
    const runtime = detail?.runtimeTargetLink;
    const targetLinks = detail?.targetLinks;
    const controllerMachineId = detail?.environment.controllerMachineId;
    const retention = detail?.content?.retainPreviousDeployments;
    const receipt = read.snapshot.value?.deployment;
    const content = read.snapshot.value?.content;
    const placement = read.snapshot.value?.facts?.placement;
    React.useLayoutEffect(() => {
        historyLease?.setContext(receipt && runtime && targetLinks && retention !== undefined && placement
            ? { receipt, content, runtime, controllerMachineId, targetLinks: targetLinks.map(row => row.targetLink),
                retainPreviousDeployments: retention, placement }
            : null);
    }, [historyLease, receipt, content, runtime, controllerMachineId, targetLinks, retention, placement]);
    return useDeploymentReceiptProjection(read, environment, history,
        history.snapshot.status === 'ready' ? history.snapshot.value : null);
}

export function useDeploymentReceiptWithContext(read: ReturnType<typeof useReceiptRead>,
    environment: ReturnType<typeof useEnvironmentRead>, history: ReturnType<typeof useDeploymentAttemptHistory>) {
    const detail = environment.snapshot.value;
    const runtime = detail?.runtimeTargetLink;
    const value = read.snapshot.value;
    const selection = React.useMemo(() => value?.facts && detail?.content && runtime && history.snapshot.status === 'ready' && history.snapshot.value
        ? selectDeploymentReceiptRetainedHistoryV1({ receipt: value.deployment, content: value.content, items: history.snapshot.value.items,
            complete: !history.snapshot.value.hasNextPage && history.snapshot.value.coverage !== 'partial',
            runtime, controllerMachineId: detail.environment.controllerMachineId, targetLinks: detail.targetLinks.map(row => row.targetLink),
            retainPreviousDeployments: detail.content.retainPreviousDeployments, placement: value.facts.placement }) : null,
    [value, detail, runtime, history.snapshot]);
    return useDeploymentReceiptProjection(read, environment, history, selection);
}

function useDeploymentReceiptProjection(read: ReturnType<typeof useReceiptRead>, environment: ReturnType<typeof useEnvironmentRead>,
    history: Readonly<{ snapshot: DeploymentReadSnapshotV1<unknown>; refresh: () => Promise<void> }>,
    selection: ReturnType<typeof selectDeploymentReceiptRetainedHistoryV1> | null) {
    const detail = environment.snapshot.value;
    const value = read.snapshot.value;
    const snapshot = React.useMemo(() => !value?.facts || !selection ? read.snapshot
        : { ...read.snapshot, value: { ...value, facts: { ...value.facts, ...selection } } },
    [read.snapshot, value, selection]);
    return { ...read, snapshot, retainedHistory: history.snapshot, environmentSnapshot: environment.snapshot, healthFeed: detail?.healthFeed ?? null,
        refresh: React.useCallback(() => Promise.all([read.refresh(), environment.refresh(), history.refresh()]).then(() => {}),
            [read.refresh, environment.refresh, history.refresh]) };
}

export type EnvironmentRollbackMenuResult =
    | Readonly<{ status: 'idle' | 'loading' | 'empty' }>
    | Readonly<{ status: 'unavailable'; reason: string; retryable: boolean }>
    | Readonly<{ status: 'ready'; target: NonNullable<NonNullable<NonNullable<ReturnType<typeof useDeploymentReceipt>['snapshot']['value']>['facts']>['retainedRollbackTarget']>;
        input: DeploymentUiRollbackInput }>;

/** Menus share the receipt owner's retained target. Closed menus acquire no record or history leases.
 * Submit the returned operands through the existing rollback Action/review/receipt lifecycle. */
export function useEnvironmentRollbackMenu(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    receiptId: string | null, open: boolean) {
    const read = useDeploymentReceipt(open ? controller : null, open ? environmentId : null, open ? receiptId : null,
        open ? { mounted: true, visible: true, focused: true } : INACTIVE, { health: false });
    let result: EnvironmentRollbackMenuResult;
    const failed = [read.snapshot, read.environmentSnapshot, read.retainedHistory].find(snapshot => snapshot.status === 'unavailable');
    if (!open) result = { status: 'idle' };
    else if (!environmentId || !receiptId) result = { status: 'empty' };
    else if (failed) result = { status: 'unavailable', reason: failed.failure?.code ?? 'deployment_unavailable',
        retryable: failed.failure?.retryable ?? false };
    else if (read.snapshot.status !== 'ready' || read.environmentSnapshot.status !== 'ready' || read.retainedHistory.status !== 'ready') result = { status: 'loading' };
    else {
        const facts = read.snapshot.value?.facts;
        const target = facts?.retainedRollbackTarget;
        const hosted = target && readHostedDeploymentTarget(read.environmentSnapshot.value, undefined,
            { operation: 'vercel.rollback', priorDeploymentId: target.deploymentId }, { priorDeployment: target.hostedPrior });
        result = target ? { status: 'ready', target, input: { environmentId, deploymentId: target.deploymentId, ...hosted } }
            : facts?.retainedPreviousCount === null ? { status: 'unavailable', reason: 'deployment_content_unavailable', retryable: true }
                : { status: 'empty' };
    }
    return { result, retry: read.refresh };
}
