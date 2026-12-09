import type { NotificationChannelCatalogSnapshotV1, NotificationChannelRecordV1,
    NotificationChannelCatalogDiagnosticV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { canPublishCatalogReceipt, retainCatalogRevision } from './wholeCatalogReceiptOrdering';

const WITHDRAW_REASONS: ReadonlySet<string> = new Set([
    'account-not-found', 'account-inconsistent', 'account-mode-mismatch', 'encryption-material-unavailable',
    'invalid-stored-content', 'unauthorized', 'forbidden',
]);

function sameChannelCatalogValue(
    left: NotificationChannelCatalogValueSnapshot,
    right: NotificationChannelCatalogValueSnapshot,
): boolean {
    return left.status === right.status
        && left.channels === right.channels
        && left.diagnostics === right.diagnostics
        && left.revision === right.revision
        && left.stale === right.stale
        && left.reason === right.reason;
}

export type NotificationChannelCatalogProjection = Readonly<{
    catalog: NotificationChannelCatalogSnapshotV1;
    rawSettings: Readonly<Record<string, unknown>>;
    sourceSettingsVersion: number;
}>;
export type NotificationChannelCatalogValueSnapshot = Readonly<{
    status: 'loading' | 'ready' | 'partial' | 'unavailable';
    channels: readonly NotificationChannelRecordV1[];
    diagnostics: readonly NotificationChannelCatalogDiagnosticV1[];
    revision: number | 'absent'; stale: boolean; reason?: string;
}>;
type StoredSnapshot = Readonly<{ scope: ServerAccountScope; projection: NotificationChannelCatalogProjection;
    value: NotificationChannelCatalogValueSnapshot }>;
const snapshots = new Map<string, StoredSnapshot>();
const listeners = new Set<() => void>();
const loading: NotificationChannelCatalogValueSnapshot = Object.freeze({ status: 'loading', channels: Object.freeze([]),
    diagnostics: Object.freeze([]), revision: 'absent', stale: true });
export function subscribeNotificationChannelCatalogSnapshots(listener: () => void): () => void {
    listeners.add(listener); return () => { listeners.delete(listener); };
}
export function getNotificationChannelCatalogSnapshot(scope: ServerAccountScope): NotificationChannelCatalogProjection | null {
    return snapshots.get(serverAccountScopeKeySuffix(scope))?.projection ?? null;
}
export function getNotificationChannelCatalogValue(scope: ServerAccountScope | null | undefined): NotificationChannelCatalogValueSnapshot {
    return scope ? snapshots.get(serverAccountScopeKeySuffix(scope))?.value ?? loading : loading;
}
export function applyAcknowledgedNotificationChannelCatalog(scope: ServerAccountScope, channels: readonly NotificationChannelRecordV1[],
    revision: number, current: boolean): void {
    const previous = getNotificationChannelCatalogSnapshot(scope);
    const catalog = previous?.catalog;
    const cleanup = catalog?.status === 'ready' || catalog?.status === 'partial' ? catalog.cleanup : undefined;
    applyNotificationChannelCatalogSnapshot(scope, {
        catalog: { status: 'ready', channels, revision, diagnostics: [], ...(cleanup ? { cleanup } : {}) },
        rawSettings: previous?.rawSettings ?? {},
        sourceSettingsVersion: previous?.sourceSettingsVersion ?? 0,
    }, current);
}
export function applyNotificationChannelCatalogSnapshot(scope: ServerAccountScope, projection: NotificationChannelCatalogProjection, current: boolean): void {
    const catalog = projection.catalog;
    if (!current || catalog.status === 'unavailable' && catalog.reason === 'scope-retired') return;
    const key = serverAccountScopeKeySuffix(scope);
    const old = snapshots.get(key)?.value;
    let next: NotificationChannelCatalogValueSnapshot;
    if (catalog.status === 'ready' || catalog.status === 'partial') {
        if (!canPublishCatalogReceipt({ current, revision: catalog.revision, retainedRevision: old?.revision })) return;
        const channels = old && (old.channels === catalog.channels
            || sameStrictJsonValue(old.channels as unknown as JsonValue, catalog.channels as unknown as JsonValue))
            ? old.channels : catalog.channels;
        const diagnostics = old && (old.diagnostics === catalog.diagnostics
            || sameStrictJsonValue(old.diagnostics as unknown as JsonValue, catalog.diagnostics as unknown as JsonValue))
            ? old.diagnostics : catalog.diagnostics;
        next = { status: catalog.status, channels, diagnostics, revision: retainCatalogRevision(catalog, old?.revision), stale: catalog.status !== 'ready' };
    } else {
        const reason = catalog.status === 'loading' ? 'loading' : catalog.reason;
        const withdraw = WITHDRAW_REASONS.has(reason);
        next = { status: catalog.status, channels: withdraw ? loading.channels : old?.channels ?? loading.channels,
            diagnostics: withdraw ? loading.diagnostics : old?.diagnostics ?? loading.diagnostics,
            revision: retainCatalogRevision(catalog, old?.revision), stale: true, reason };
    }
    if (old && sameChannelCatalogValue(old, next)) next = old;
    snapshots.set(key, { scope, projection, value: next });
    if (next !== old) for (const listener of [...listeners]) listener();
}
export function beginNotificationChannelCatalogLoad(scope: ServerAccountScope): void {
    const old = getNotificationChannelCatalogSnapshot(scope);
    applyNotificationChannelCatalogSnapshot(scope, { catalog: { status: 'loading' }, rawSettings: old?.rawSettings ?? {},
        sourceSettingsVersion: old?.sourceSettingsVersion ?? 0 }, true);
}
export function invalidateNotificationChannelCatalogsForServer(serverId: string): void {
    for (const snapshot of snapshots.values()) if (snapshot.scope.serverId === serverId) beginNotificationChannelCatalogLoad(snapshot.scope);
}
export function resetNotificationChannelCatalogSnapshotsForTests(): void { snapshots.clear(); listeners.clear(); }
