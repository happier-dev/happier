import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogSnapshotV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { DaemonProviderModelProjectionResponseV1, DaemonProviderModelsResponseV1, DaemonProviderConnectionsDescribeResponseV1 } from '@happier-dev/protocol/rpc/providers';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange, type HomeCredentialMutationEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { parseToken } from '@/utils/auth/parseToken';
import type { ProviderModelProjectionObservation } from '@/providers/actions/client';
import { canPublishCatalogReceipt, retainCatalogRevision } from './wholeCatalogReceiptOrdering';
import { ProviderCatalogReferences } from './providerCatalogReferences';
import { reconcileProviderCatalog } from './providerCatalogReconciliation';

/** Withdrawal evidence for a projection opened under persisted E2EE mode. */
export type ProviderCatalogCryptoAdmission = Readonly<{ contentPublicKeyFingerprint: string }>
    | Readonly<{ credentialScopeKey: string }>;

export type ProviderCatalogSnapshot = Readonly<{
    scope: ServerAccountScope; status: ProviderConnectionsCatalogSnapshotV1['status'];
    catalog: ProviderConnectionsCatalogSnapshotV1; data: ProviderConnectionsCatalogV1 | null;
    revision: number | 'absent'; stale: boolean;
    /** Local write receipts advance editor bases; remote refreshes must not overwrite an open draft. */
    acknowledgedRevision?: number;
    cryptoAdmission: ProviderCatalogCryptoAdmission | null;
}>;
const snapshots = new Map<string, ProviderCatalogSnapshot>();
const references = new ProviderCatalogReferences();
type ModelProjection = Extract<DaemonProviderModelProjectionResponseV1, { status: 'success' }>;
type ConnectionModels = Extract<DaemonProviderModelsResponseV1, { status: 'success' }>;
type ConnectionCheck = Extract<DaemonProviderConnectionsDescribeResponseV1, { status: 'success' }>;
type ConnectionCheckRow = ConnectionCheck['connections'][number];
type ProjectionObservation = Readonly<{ kind: 'projection-observation'; value: ModelProjection; request: number }>;
type ProjectionDisplay = Readonly<{ kind: 'projection'; value: ModelProjection }> | ProjectionObservation;
type ModelDisplay = ProjectionDisplay
    | Readonly<{ kind: 'connection-list'; value: ConnectionModels }>
    | Readonly<{ kind: 'connection-check'; value: ConnectionCheck; accountCatalog: ProviderConnectionsCatalogV1 | null; readRequired?: true }>;
type ModelDisplayPublication = Exclude<ModelDisplay, ProjectionObservation> | Omit<ProjectionObservation, 'request'>;
type ModelProjectionSnapshot = {
    scope: ServerAccountScope;
    data: ModelDisplay | null;
    requested: number;
    accepted: number;
    listeners: Set<() => void>;
};
// One display snapshot per exact credential/query, retired by the same credential
// lifecycle as the Account catalog. Retention creates no read or polling demand.
const modelProjections = new Map<string, ModelProjectionSnapshot>();
const listeners = new Set<() => void>();
let unsubscribeCredentials: (() => void) | null = null;

function onCredentialChange(event: HomeCredentialMutationEvent): void {
    for (const [key, snapshot] of modelProjections) {
        if (!areServerProfileIdentifiersEquivalent(snapshot.scope.serverId, event.serverId)) continue;
        withdrawModelProjection(key, snapshot);
    }
    for (const snapshot of [...snapshots.values()]) {
        if (!snapshot.data || !snapshot.cryptoAdmission
            || !areServerProfileIdentifiersEquivalent(snapshot.scope.serverId, event.serverId)) continue;
        let reason: 'unauthorized' | 'encryption-material-unavailable' | null = null;
        if (event.kind === 'credentials_removed' || !event.credentials) reason = 'unauthorized';
        else {
            try {
                if (parseToken(event.credentials.token) !== snapshot.scope.accountId) reason = 'unauthorized';
            } catch { reason = 'unauthorized'; }
            if (!reason && 'credentialScopeKey' in snapshot.cryptoAdmission) {
                if (resolveAuthCredentialsScopeKey(event.credentials) !== snapshot.cryptoAdmission.credentialScopeKey) {
                    reason = 'encryption-material-unavailable';
                }
            } else if (!reason && 'contentPublicKeyFingerprint' in snapshot.cryptoAdmission) {
                try {
                    const material = resolveAccountScopedCryptoMaterialFromCredentials(event.credentials);
                    const admitted = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
                    if (admitted.contentPublicKeyFingerprint !== snapshot.cryptoAdmission.contentPublicKeyFingerprint) {
                        reason = 'encryption-material-unavailable';
                    }
                } catch { reason = 'encryption-material-unavailable'; }
            }
        }
        if (reason) applyProviderCatalogSnapshot(snapshot.scope, { status: 'unavailable', reason }, true);
    }
    syncCredentialSubscription();
}

function syncCredentialSubscription(): void {
    // Private display data can outlive its last mounted observer. Its admission ends
    // synchronously with the incumbent credential write, not a later render or GET.
    const retainsPrivateData = modelProjections.size > 0 || [...snapshots.values()].some(snapshot => snapshot.data && snapshot.cryptoAdmission);
    if (retainsPrivateData && !unsubscribeCredentials) unsubscribeCredentials = subscribeHomeCredentialChange(onCredentialChange);
    if (!retainsPrivateData && unsubscribeCredentials) {
        unsubscribeCredentials();
        unsubscribeCredentials = null;
    }
}
export function subscribeProviderCatalogSnapshots(listener: () => void): () => void {
    listeners.add(listener); return () => { listeners.delete(listener); };
}
export function getProviderCatalogSnapshot(scope: ServerAccountScope | null | undefined): ProviderCatalogSnapshot | null {
    return scope ? snapshots.get(serverAccountScopeKeySuffix(scope)) ?? null : null;
}
export function readProviderCatalogConnection(scope: ServerAccountScope | null | undefined,
    connectionId: string): ReturnType<ProviderCatalogReferences['connection']> {
    return scope ? references.connection(serverAccountScopeKeySuffix(scope), connectionId) : null;
}
export function readProviderCatalogSourceProjectionInput(scope: ServerAccountScope | null | undefined,
    connectionId: string): ReturnType<ProviderCatalogReferences['sourceProjectionInput']> {
    return scope ? references.sourceProjectionInput(serverAccountScopeKeySuffix(scope), connectionId) : null;
}
export function readProviderCatalogModel(scope: ServerAccountScope | null | undefined,
    connectionId: string, modelId: string): ReturnType<ProviderCatalogReferences['model']> {
    return scope ? references.model(serverAccountScopeKeySuffix(scope), connectionId, modelId) : null;
}
function modelProjectionKey(scope: ServerAccountScope, credentialKey: string, queryKey: string): string {
    return JSON.stringify([serverAccountScopeKeySuffix(scope), credentialKey, queryKey]);
}
export function getProviderModelProjectionSnapshot(scope: ServerAccountScope, credentialKey: string, queryKey: string): ProjectionDisplay | null {
    const data = modelProjections.get(modelProjectionKey(scope, credentialKey, queryKey))?.data;
    return data?.kind === 'projection' || data?.kind === 'projection-observation' ? data : null;
}
export function getProviderConnectionModelsSnapshot(scope: ServerAccountScope, credentialKey: string, queryKey: string): ConnectionModels | null {
    const data = modelProjections.get(modelProjectionKey(scope, credentialKey, queryKey))?.data;
    return data?.kind === 'connection-list' ? data.value : null;
}
export function providerConnectionCheckQueryKey(machineId: string, connectionId?: string): string {
    return JSON.stringify(['connection-check', machineId, connectionId ?? null]);
}
export function getProviderConnectionCheckSnapshot(scope: ServerAccountScope, credentialKey: string, queryKey: string): ConnectionCheck | null {
    const data = modelProjections.get(modelProjectionKey(scope, credentialKey, queryKey))?.data;
    return data?.kind === 'connection-check' ? data.value : null;
}
/** Reuse for a new reader only when the latest check succeeded and still satisfies demand. */
export function getReusableProviderConnectionCheckSnapshot(scope: ServerAccountScope, credentialKey: string, queryKey: string): ConnectionCheck | null {
    const snapshot = modelProjections.get(modelProjectionKey(scope, credentialKey, queryKey));
    if (!snapshot || snapshot.requested !== snapshot.accepted) return null;
    const data = snapshot.data;
    return data?.kind === 'connection-check' && !data.readRequired ? data.value : null;
}
export function isProviderConnectionCheckReadRequired(scope: ServerAccountScope, credentialKey: string, queryKey: string): boolean {
    const data = modelProjections.get(modelProjectionKey(scope, credentialKey, queryKey))?.data;
    return data?.kind === 'connection-check' && data.readRequired === true;
}
function ensureModelProjectionSnapshot(scope: ServerAccountScope, key: string): ModelProjectionSnapshot {
    let snapshot = modelProjections.get(key);
    if (!snapshot) {
        snapshot = { scope, data: null, requested: 0, accepted: 0, listeners: new Set() };
        modelProjections.set(key, snapshot);
        syncCredentialSubscription();
    }
    return snapshot;
}
function withdrawModelProjection(key: string, snapshot: ModelProjectionSnapshot): void {
    const changed = snapshot.data !== null;
    snapshot.data = null;
    snapshot.accepted = ++snapshot.requested;
    if (snapshot.listeners.size === 0) modelProjections.delete(key);
    if (changed) for (const listener of [...snapshot.listeners]) listener();
}
export function subscribeProviderModelProjectionSnapshot(scope: ServerAccountScope, credentialKey: string, queryKey: string, listener: () => void): () => void {
    const key = modelProjectionKey(scope, credentialKey, queryKey);
    const snapshot = ensureModelProjectionSnapshot(scope, key);
    snapshot.listeners.add(listener);
    return () => {
        snapshot.listeners.delete(listener);
        if (snapshot.listeners.size === 0 && snapshot.data === null && snapshot.accepted >= snapshot.requested
            && modelProjections.get(key) === snapshot) {
            modelProjections.delete(key);
            syncCredentialSubscription();
        }
    };
}
/** A mounted reader superseded this query; other observers still own its display. */
export function releaseProviderModelProjectionSnapshot(scope: ServerAccountScope, credentialKey: string, queryKey: string): void {
    const key = modelProjectionKey(scope, credentialKey, queryKey);
    const snapshot = modelProjections.get(key);
    if (!snapshot || snapshot.listeners.size > 0) return;
    modelProjections.delete(key);
    syncCredentialSubscription();
}
/** Each caller revalidates through its own Action; only admitted successes enter the shared display snapshot. */
export function beginProviderModelProjectionRead(scope: ServerAccountScope, credentialKey: string, queryKey: string) {
    const publish = beginModelDisplayRead(scope, credentialKey, queryKey);
    return (value: ModelProjection, source?: ProviderModelProjectionObservation['source']) => {
        if (source === undefined) {
            publish({ kind: 'projection', value });
            return;
        }
        const display = getProviderModelProjectionSnapshot(scope, credentialKey, queryKey);
        const previous = display?.value;
        if (source === null) {
            // Accounts that already answered this query once are read again behind their settled rows.
            if (display?.kind !== 'projection') publish({ kind: 'projection-observation', value: {
                ...(previous ?? value), pendingAccountSources: value.pendingAccountSources } });
            return;
        }
        const combined = previous?.combinedProjection;
        const connectionId = 'connectionId' in source ? source.connectionId : undefined;
        const matchesSource = (id: string | null | undefined, target: ModelProjection['groups'][number]['connectedAccountTarget']) =>
            'connectedAccountTarget' in source ? sameStrictJsonValue(target, source.connectedAccountTarget) : !target && id === connectionId;
        let groups: ModelProjection['groups'] = [...(previous?.groups ?? [])];
        // A failure can report its reason while cached rows stay visible until the inventory settles.
        if (value.groups.length > 0 || value.hiddenSources?.length) {
            const matchesGroup = (group: ModelProjection['groups'][number]) => matchesSource(group.connectionId, group.connectedAccountTarget);
            const index = groups.findIndex(matchesGroup);
            const existing = groups.filter(matchesGroup);
            const replacements = value.groups.map(group => existing.find(prior => sameStrictJsonValue(prior, group)) ?? group);
            groups = groups.filter(group => !matchesGroup(group));
            const firstManaged = connectionId ? groups.findIndex(group => group.connectedAccountTarget) : -1;
            groups.splice(index >= 0 ? index : firstManaged >= 0 ? firstManaged : groups.length, 0, ...replacements);
        }
        publish({ kind: 'projection-observation', value: {
            ...value,
            groups,
            ...(combined ? { combinedProjection: connectionId ? {
                ...combined, savedConnections: { status: 'success', groupCount: groups.filter(group => !group.connectedAccountTarget).length },
            } : combined } : {}),
            ...(previous?.pendingAccountSources ? { pendingAccountSources: previous.pendingAccountSources.filter(target =>
                !matchesSource(undefined, target)) } : {}),
            hiddenSources: [...(previous?.hiddenSources ?? []).filter(hidden => hidden.connectionId !== connectionId),
                ...(value.hiddenSources ?? [])],
            refreshFailures: [...(previous?.refreshFailures ?? []).filter(failure =>
                !matchesSource(failure.connectionId, failure.error.connectedAccountTarget)), ...(value.refreshFailures ?? [])],
        } });
    };
}
export function beginProviderConnectionModelsRead(scope: ServerAccountScope, credentialKey: string, queryKey: string): (data: ConnectionModels) => void {
    const publish = beginModelDisplayRead(scope, credentialKey, queryKey);
    return value => publish({ kind: 'connection-list', value });
}
export function beginProviderConnectionCheckRead(scope: ServerAccountScope, credentialKey: string, queryKey: string) {
    const publish = beginModelDisplayRead(scope, credentialKey, queryKey);
    const target = modelProjections.get(modelProjectionKey(scope, credentialKey, queryKey));
    if (target?.data?.kind === 'connection-check' && target.data.readRequired) {
        const { readRequired: _readRequired, ...data } = target.data;
        target.data = data;
    }
    const accountCatalog = getProviderCatalogSnapshot(scope)?.data ?? null;
    // Keys are produced by providerConnectionCheckQueryKey in this module.
    const [, machineId] = JSON.parse(queryKey) as readonly [string, string, string | null];
    const complete = (value: ConnectionCheck) => {
        const catalog = getProviderCatalogSnapshot(scope)?.data ?? null;
        const reply = value;
        value = reconcileConnectionCheck(reply, accountCatalog, catalog);
        const readRequired = hasRetiredConnectionCheck(reply, value, catalog);
        const observations = new Map(value.connections.map(row => [row.connectionId, row]));
        const collection = modelProjections.get(modelProjectionKey(scope, credentialKey, providerConnectionCheckQueryKey(machineId)));
        const peerQueries = new Map<string, ProviderConnectionId | null>([[providerConnectionCheckQueryKey(machineId), null],
            ...[...observations.keys()].map(connectionId => [providerConnectionCheckQueryKey(machineId, connectionId), connectionId] as const)]);
        const peers = [...peerQueries].flatMap(([peerKey, connectionId]) => {
            const peer = modelProjections.get(modelProjectionKey(scope, credentialKey, peerKey));
            return peer && (peer.data === null || peer.data.kind === 'connection-check') ? [{ peer, connectionId }] : [];
        });
        // Check timestamps order endpoint history within an observation identity.
        // Current source/credential identity comes from the admitted daemon read;
        // publication below rejects replies retired by a newer peer observation.
        for (const { peer } of peers) {
            if (peer.data?.kind !== 'connection-check') continue;
            for (const row of peer.data.value.connections) {
                const connectionId = row.connectionId;
                const previous = observations.get(connectionId);
                if (previous && isNewerConnectionCheck(row, previous)) observations.set(connectionId, row);
            }
        }
        value = mergeConnectionChecks(value, observations);
        if (!publish({ kind: 'connection-check', value, accountCatalog: catalog, ...(readRequired ? { readRequired: true } : {}) })) return;
        const accountConnectionIds = catalog ? new Set(catalog.connections.map(row => row.id)) : null;
        for (const { peer, connectionId } of peers) {
            if (peer === target || (peer.data !== null && peer.data.kind !== 'connection-check')) continue;
            const previous = peer.data;
            const observed = connectionId === null ? null : observations.get(connectionId);
            const merged = previous ? mergeConnectionChecks(previous.value, observations, peer === collection, accountConnectionIds)
                : { ...value, connections: (connectionId === null ? value.connections : observed ? [observed] : [])
                    .filter(row => !accountConnectionIds || accountConnectionIds.has(row.connectionId)) };
            if (merged === previous?.value) continue;
            peer.data = { ...previous, kind: 'connection-check', value: merged, accountCatalog: catalog };
            // This accepted observation supersedes collection reads admitted
            // before it; a later full read can still remove an omitted row.
            peer.accepted = ++peer.requested;
            for (const listener of [...peer.listeners]) listener();
        }
    };
    return Object.assign(complete, {
        observeConnection(row: ConnectionCheckRow, accountBasis: ConnectionCheck): void {
            const catalog = getProviderCatalogSnapshot(scope)?.data;
            if (!accountCatalog || !catalog || readProviderCatalogConnection(scope, row.connectionId)?.revision !== row.revision
                || (catalog !== accountCatalog && !sameStrictJsonValue(
                    connectionCheckAccountFacts(accountCatalog, row.connectionId), connectionCheckAccountFacts(catalog, row.connectionId),
                ))) return;
            // Keep the remaining Machine rows and collections while this bulk read is in flight.
            const previous = target?.data?.kind === 'connection-check' ? target.data.value : null;
            const value = mergeConnectionChecks(previous ?? { ...accountBasis, connections: [] },
                new Map([[row.connectionId, row]]), true);
            if (value !== previous) publish({ kind: 'connection-check', value, accountCatalog: catalog }, 'observation');
        },
    });
}

function isNewerConnectionCheck(row: ConnectionCheckRow, reply: ConnectionCheckRow): boolean {
    return row.probeObservationIdentity === reply.probeObservationIdentity
        && (row.runtime.checkedAt ?? -Infinity) > (reply.runtime.checkedAt ?? -Infinity);
}

function mergeConnectionChecks(current: ConnectionCheck,
    observations: ReadonlyMap<ProviderConnectionId, ConnectionCheckRow>, includeMissing = false,
    accountConnectionIds: ReadonlySet<ProviderConnectionId> | null = null): ConnectionCheck {
    let changed = false;
    const unmatched = includeMissing ? new Map(observations) : null;
    const connections = current.connections.map(row => {
        const next = observations.get(row.connectionId);
        if (!next) return row;
        unmatched?.delete(row.connectionId);
        if (isNewerConnectionCheck(row, next) || sameStrictJsonValue(row, next)) return row;
        changed = true;
        return next;
    });
    if (unmatched) {
        for (const [id, row] of unmatched) {
            if (accountConnectionIds && !accountConnectionIds.has(id)) continue;
            connections.push(row);
            changed = true;
        }
    }
    return changed ? { ...current, connections } : current;
}

function connectionCheckAccountFacts(catalog: ProviderConnectionsCatalogV1, connectionId: ProviderConnectionId) {
    const connection = catalog.connections.find(row => row.id === connectionId);
    if (!connection) return null;
    // Display edits advance the saved row without changing an endpoint check.
    const { displayName: _name, displayNameMode: _mode, revision: _revision, updatedAt: _updatedAt, ...source } = connection;
    return { source, accountGrants: catalog.accountGrants.filter(row => row.connectionId === connectionId),
        machineGrants: catalog.machineGrants.filter(row => row.connectionId === connectionId),
        bindings: catalog.secretBindingsByConnectionId[connectionId] ?? null };
}

/** Account observations can retire a check, but cannot manufacture an unchecked Machine observation. */
function reconcileConnectionCheck(value: ConnectionCheck, previous: ProviderConnectionsCatalogV1 | null,
    next: ProviderConnectionsCatalogV1 | null): ConnectionCheck {
    if (!previous || !next || previous === next) return value;
    const connections = value.connections.filter(row => sameStrictJsonValue(
        connectionCheckAccountFacts(previous, row.connectionId), connectionCheckAccountFacts(next, row.connectionId),
    ));
    return connections.length === value.connections.length ? value : { ...value, connections };
}

/**
 * Deletions need no Machine work. Changed sources/grants/bindings retire
 * their check and ask currently mounted consumers for one new observation.
 */
function hasRetiredConnectionCheck(previous: ConnectionCheck, value: ConnectionCheck, catalog: ProviderConnectionsCatalogV1 | null): boolean {
    if (value === previous) return false;
    const currentIds = new Set(catalog?.connections.map(row => row.id));
    const retainedIds = new Set(value.connections.map(row => row.connectionId));
    return previous.connections.some(row => currentIds.has(row.connectionId) && !retainedIds.has(row.connectionId));
}

function reconcileConnectionChecks(scope: ServerAccountScope, catalog: ProviderConnectionsCatalogV1 | null): void {
    for (const projection of modelProjections.values()) {
        if (projection.data?.kind !== 'connection-check'
            || serverAccountScopeKeySuffix(projection.scope) !== serverAccountScopeKeySuffix(scope)) continue;
        const previous = projection.data.value;
        const value = reconcileConnectionCheck(previous, projection.data.accountCatalog, catalog);
        const readRequired = hasRetiredConnectionCheck(previous, value, catalog);
        projection.data = { ...projection.data, value, accountCatalog: catalog, ...(readRequired ? { readRequired: true } : {}) };
        if (value !== previous) {
            // The retired source also retires reads admitted against it. Reuse
            // the query's existing admission ordering, as credential withdrawal does.
            projection.accepted = ++projection.requested;
            for (const listener of [...projection.listeners]) listener();
        }
    }
}
function beginModelDisplayRead(scope: ServerAccountScope, credentialKey: string, queryKey: string):
    (publication: ModelDisplayPublication, connectionObservation?: 'observation') => boolean {
    const key = modelProjectionKey(scope, credentialKey, queryKey);
    const target = ensureModelProjectionSnapshot(scope, key);
    const request = ++target.requested;
    return (publication, connectionObservation) => {
        // A later successful revalidation wins over an older delayed reply.
        // Cancellation/failure of a newer borrower does not discard a still-valid answer.
        if (modelProjections.get(key) !== target || request < target.accepted) return false;
        let data: ModelDisplay;
        if (publication.kind === 'projection-observation') {
            // Borrowers of the same Machine read share its observations. Only a published
            // observation or terminal answer can supersede an earlier observation.
            if (target.listeners.size === 0 || request === target.accepted
                || (target.data?.kind === 'projection-observation' && request < target.data.request)) return false;
            data = { ...publication, request };
        } else {
            if (connectionObservation) {
                if (request !== target.requested || request === target.accepted) return false;
            } else {
                target.accepted = request;
            }
            data = publication;
        }
        if (target.data && sameStrictJsonValue(target.data, data)) return true;
        target.data = data;
        for (const listener of [...target.listeners]) listener();
        return true;
    };
}
export function applyAcknowledgedProviderCatalog(scope: ServerAccountScope, data: ProviderConnectionsCatalogV1, revision: number,
    current: boolean, cryptoAdmission: ProviderCatalogCryptoAdmission | null): void {
    const previous = getProviderCatalogSnapshot(scope);
    if (!canPublishCatalogReceipt({ current, revision, retainedRevision: previous?.revision })) return;
    data = reconcileProviderCatalog(previous?.data ?? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, data);
    const next: ProviderCatalogSnapshot = { scope, status: 'ready', catalog: { status: 'ready', revision, catalog: data },
        data, revision, acknowledgedRevision: revision, stale: false, cryptoAdmission };
    if (previous && sameStrictJsonValue(previous, next)) return;
    if (data !== previous?.data) references.apply(serverAccountScopeKeySuffix(scope), data);
    snapshots.set(serverAccountScopeKeySuffix(scope), next);
    reconcileConnectionChecks(scope, data);
    syncCredentialSubscription();
    for (const listener of [...listeners]) listener();
}
export function applyProviderCatalogSnapshot(scope: ServerAccountScope, catalog: ProviderConnectionsCatalogSnapshotV1, current: boolean,
    cryptoAdmission: ProviderCatalogCryptoAdmission | null = null): void {
    if (!current || (catalog.status === 'unavailable' && catalog.reason === 'scope-retired')) return;
    const key = serverAccountScopeKeySuffix(scope);
    const old = snapshots.get(key);
    if ((catalog.status === 'ready' || catalog.status === 'partial')
        && !canPublishCatalogReceipt({ current, revision: catalog.revision, retainedRevision: old?.revision })) return;
    const withdraw = catalog.status === 'unavailable' && ['account-mode-mismatch', 'encryption-material-unavailable',
        'unauthorized', 'forbidden', 'unsupported', 'account-not-found', 'account-inconsistent', 'invalid-stored-content'].includes(catalog.reason);
    if (withdraw) {
        for (const [modelKey, projection] of modelProjections) {
            if (serverAccountScopeKeySuffix(projection.scope) === key) withdrawModelProjection(modelKey, projection);
        }
        syncCredentialSubscription();
    }
    const candidate = catalog.status === 'ready' || catalog.status === 'partial' ? catalog.catalog : withdraw ? null : old?.data ?? null;
    const data = reconcileProviderCatalog(old?.data ?? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, candidate);
    const admitted = catalog.status === 'ready' || catalog.status === 'partial' ? { ...catalog, catalog: data! } : catalog;
    const next: ProviderCatalogSnapshot = { scope: old?.scope ?? scope, catalog: admitted, status: catalog.status, data,
        revision: retainCatalogRevision(catalog, old?.revision),
        ...(data && old?.acknowledgedRevision !== undefined ? { acknowledgedRevision: old.acknowledgedRevision } : {}),
        stale: catalog.status !== 'ready',
        cryptoAdmission: !data ? null : catalog.status === 'ready' || catalog.status === 'partial'
            ? cryptoAdmission : old?.cryptoAdmission ?? null };
    if (old && sameStrictJsonValue(old, next)) return;
    if (data !== old?.data) references.apply(key, data);
    snapshots.set(key, next);
    reconcileConnectionChecks(scope, data);
    syncCredentialSubscription();
    for (const listener of [...listeners]) listener();
}
/** Refresh is transport work; only explicit invalidation withdraws retained admission. */
export function beginProviderCatalogLoad(scope: ServerAccountScope, invalidate = false): void {
    if (!invalidate && getProviderCatalogSnapshot(scope)) return;
    applyProviderCatalogSnapshot(scope, { status: 'loading' }, true);
}
export function resetProviderCatalogSnapshotsForTests(): void {
    snapshots.clear(); references.clear(); modelProjections.clear(); listeners.clear(); syncCredentialSubscription();
}
