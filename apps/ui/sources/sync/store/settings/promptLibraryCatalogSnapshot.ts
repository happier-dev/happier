import type { PromptLibraryCatalogSnapshotV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema, type PromptLibraryCatalogKeyV1, type PromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { createRowInventoryReceiptOrdering } from './rowInventoryReceiptOrdering';
import type { ReachRulesV1 } from '@happier-dev/protocol/reach/reachRuleV1';

export type PromptLibraryValueV1<K extends PromptLibraryCatalogKeyV1> = Extract<PromptLibraryRecordV1, { key: K }>['value'];
export type PromptLibraryCatalogValueSnapshot<K extends PromptLibraryCatalogKeyV1> = Readonly<{
    status: 'loading' | 'ready' | 'unavailable'; value: PromptLibraryValueV1<K> | null;
    revision: number | 'absent'; sourceSettingsVersion: number | null; stale: boolean; reason?: string;
}>;
export type PromptLibraryCatalogProjection = Readonly<{
    catalog: PromptLibraryCatalogSnapshotV1; rawSettings: Readonly<Record<string, unknown>>; sourceSettingsVersion: number;
}>;
type StoredSnapshot = Readonly<{ scope: ServerAccountScope; projection: PromptLibraryCatalogProjection;
    values: ReadonlyMap<PromptLibraryCatalogKeyV1, PromptLibraryCatalogValueSnapshot<PromptLibraryCatalogKeyV1>>;
    skillRuleDrafts?: ReadonlyMap<string, ReachRulesV1>;
    skillRulesView?: PromptLibraryCatalogValueSnapshot<'skill-rules'> }>;
const snapshots = new Map<string, StoredSnapshot>();
const receiptOrdering = createRowInventoryReceiptOrdering();
const listeners = new Set<() => void>();
const rowListeners = new Map<string, Set<() => void>>();
let unsubscribeCredentialChange: (() => void) | null = null;

function teardownCredentialChangeSubscriptionIfEmpty(): void {
    if (snapshots.size > 0 || !unsubscribeCredentialChange) return;
    unsubscribeCredentialChange();
    unsubscribeCredentialChange = null;
}

function ensureCredentialChangeSubscription(): void {
    if (unsubscribeCredentialChange) return;
    unsubscribeCredentialChange = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!accountLeft) return;
        const evictedScopeKeys: string[] = [];
        for (const [scopeKey, entry] of [...snapshots]) {
            if (!areServerProfileIdentifiersEquivalent(entry.scope.serverId, event.serverId)) continue;
            snapshots.delete(scopeKey);
            receiptOrdering.clearScope(entry.scope);
            evictedScopeKeys.push(scopeKey);
        }
        teardownCredentialChangeSubscriptionIfEmpty();
        if (evictedScopeKeys.length === 0) return;
        for (const listener of [...listeners]) listener();
        for (const scopeKey of evictedScopeKeys) {
            for (const key of PromptLibraryCatalogKeyV1Schema.options) {
                const bucket = rowListeners.get(rowListenerKey(scopeKey, key));
                if (!bucket) continue;
                for (const listener of [...bucket]) listener();
            }
        }
    });
}
const admissionLossReasons = ['account-mode-mismatch', 'encryption-material-unavailable', 'unauthorized', 'forbidden',
    'account-not-found', 'account-inconsistent', 'invalid-stored-content'];
const loading = Object.freeze({ status: 'loading', value: null, revision: 'absent', sourceSettingsVersion: null, stale: true } as const);

function rowListenerKey(scopeKey: string, key: PromptLibraryCatalogKeyV1): string {
    return `${scopeKey}\0${key}`;
}

function sameValueSnapshot<K extends PromptLibraryCatalogKeyV1>(
    left: PromptLibraryCatalogValueSnapshot<K> | undefined,
    right: PromptLibraryCatalogValueSnapshot<K>,
): boolean {
    return left !== undefined
        && left.status === right.status
        && left.value === right.value
        && left.revision === right.revision
        && left.sourceSettingsVersion === right.sourceSettingsVersion
        && left.stale === right.stale
        && left.reason === right.reason;
}

function notifyCatalogListeners(scopeKey: string, changedKeys?: Iterable<PromptLibraryCatalogKeyV1>): void {
    for (const listener of [...listeners]) listener();
    const keys = changedKeys ?? PromptLibraryCatalogKeyV1Schema.options;
    for (const key of keys) {
        const bucket = rowListeners.get(rowListenerKey(scopeKey, key));
        if (!bucket) continue;
        for (const listener of [...bucket]) listener();
    }
}

export function subscribePromptLibraryCatalogSnapshots(listener: () => void): () => void {
    listeners.add(listener); return () => { listeners.delete(listener); };
}
export function subscribePromptLibraryCatalogRow(scope: ServerAccountScope, key: PromptLibraryCatalogKeyV1, listener: () => void): () => void {
    const scopeKey = serverAccountScopeKeySuffix(scope);
    const bucketKey = rowListenerKey(scopeKey, key);
    let previous = getPromptLibraryCatalogValue(scope, key);
    const wrapped = () => {
        const next = getPromptLibraryCatalogValue(scope, key);
        if (previous === next) return;
        previous = next;
        listener();
    };
    let bucket = rowListeners.get(bucketKey);
    if (!bucket) {
        bucket = new Set();
        rowListeners.set(bucketKey, bucket);
    }
    bucket.add(wrapped);
    return () => {
        const current = rowListeners.get(bucketKey);
        if (!current) return;
        current.delete(wrapped);
        if (current.size === 0) rowListeners.delete(bucketKey);
    };
}
export function getPromptLibraryCatalogValue<K extends PromptLibraryCatalogKeyV1>(scope: ServerAccountScope | null | undefined, key: K): PromptLibraryCatalogValueSnapshot<K> {
    const snapshot = scope ? snapshots.get(serverAccountScopeKeySuffix(scope)) : undefined;
    // Each entry is produced at the same validated key below; the generic preserves caller narrowing.
    return (key === 'skill-rules' ? snapshot?.skillRulesView ?? snapshot?.values.get(key) ?? loading
        : snapshot?.values.get(key) ?? loading) as PromptLibraryCatalogValueSnapshot<K>;
}
/** Mutation bases remain received rows; drafts are display projections, never CAS authority. */
export function getAcknowledgedPromptLibraryCatalogValue<K extends PromptLibraryCatalogKeyV1>(scope: ServerAccountScope | null | undefined, key: K): PromptLibraryCatalogValueSnapshot<K> {
    return (scope ? snapshots.get(serverAccountScopeKeySuffix(scope))?.values.get(key) ?? loading : loading) as PromptLibraryCatalogValueSnapshot<K>;
}
function withSkillRuleDrafts(snapshot: StoredSnapshot, drafts = snapshot.skillRuleDrafts): StoredSnapshot {
    const base = snapshot.values.get('skill-rules') as PromptLibraryCatalogValueSnapshot<'skill-rules'> | undefined;
    if (!base?.value || !drafts?.size) return { ...snapshot, skillRuleDrafts: drafts, skillRulesView: base };
    const rules = [...base.value.rules.filter(rule => !drafts.has(rule.skillId)),
        ...[...drafts].flatMap(([skillId, rules]) => rules.map(rule => ({ ...rule, skillId })))];
    const value = { ...base.value, rules };
    const previousValue = snapshot.skillRulesView?.value;
    const nextValue = previousValue && sameStrictJsonValue(previousValue, value) ? previousValue : value;
    const next: PromptLibraryCatalogValueSnapshot<'skill-rules'> = { ...base, value: nextValue };
    const view = sameValueSnapshot(snapshot.skillRulesView, next) ? snapshot.skillRulesView! : next;
    return { ...snapshot, skillRuleDrafts: drafts, skillRulesView: view };
}
/** The existing catalog publishes one item's pending reach to every mounted consumer. */
export function publishPromptLibrarySkillRulesDraft(scope: ServerAccountScope, skillId: string, rules: ReachRulesV1 | null): void {
    const key = serverAccountScopeKeySuffix(scope);
    const previous = snapshots.get(key);
    if (!previous || !previous.values.get('skill-rules')?.value) return;
    const drafts = new Map(previous.skillRuleDrafts);
    if (rules === null) drafts.delete(skillId); else drafts.set(skillId, rules);
    const next = withSkillRuleDrafts(previous, drafts);
    snapshots.set(key, next);
    ensureCredentialChangeSubscription();
    if (next.skillRulesView === previous.skillRulesView) return;
    notifyCatalogListeners(key, ['skill-rules']);
}
export function getPromptLibraryCatalogSnapshot(scope: ServerAccountScope): PromptLibraryCatalogProjection | null {
    return snapshots.get(serverAccountScopeKeySuffix(scope))?.projection ?? null;
}
/** A received CAS confirms this row, not the freshness of the rest of the catalog. */
export function applyPromptLibraryCatalogAcknowledgedRecord(scope: ServerAccountScope, record: PromptLibraryRecordV1,
    revision: number, current: boolean): void {
    if (!current) return;
    const scopeKey = serverAccountScopeKeySuffix(scope);
    const previous = snapshots.get(scopeKey);
    const catalog = previous?.projection.catalog;
    if (!receiptOrdering.admit(scope, record.key, revision)) return;
    const values = new Map(previous?.values);
    values.set(record.key, { status: 'ready', value: record.value,
        revision, sourceSettingsVersion: null, stale: false });
    const nextCatalog: PromptLibraryCatalogSnapshotV1 = catalog?.status === 'ready' || catalog?.status === 'partial'
        ? { ...catalog, rows: [...catalog.rows.filter(row => row.record.key !== record.key), { record, revision }],
            tombstones: catalog.tombstones.filter(row => row.key !== record.key),
            diagnostics: catalog.diagnostics.filter(row => row.key !== record.key) }
        : { status: 'partial', rows: [{ record, revision }], tombstones: [], diagnostics: [] };
    snapshots.set(scopeKey, withSkillRuleDrafts({ scope, values, skillRuleDrafts: previous?.skillRuleDrafts,
        skillRulesView: previous?.skillRulesView, projection: { catalog: nextCatalog,
        rawSettings: previous?.projection.rawSettings ?? {}, sourceSettingsVersion: previous?.projection.sourceSettingsVersion ?? 0 } }));
    ensureCredentialChangeSubscription();
    notifyCatalogListeners(scopeKey, [record.key]);
}
/** Account admission and read freshness are separate: stale data can display, but grants no row write authority. */
export function applyPromptLibraryCatalogSnapshot(scope: ServerAccountScope, projection: PromptLibraryCatalogProjection, current: boolean,
    changedKeys?: readonly PromptLibraryCatalogKeyV1[], stale = false,
    rowSettingsVersion = projection.sourceSettingsVersion): void {
    if (!current) return;
    const scopeKey = serverAccountScopeKeySuffix(scope);
    const previous = snapshots.get(scopeKey);
    const before = previous?.projection.catalog;
    const incoming = projection.catalog;
    if ((before?.status === 'ready' || before?.status === 'partial') && (incoming.status === 'ready' || incoming.status === 'partial')) {
        // A read started before a received CAS can enrich siblings, but cannot roll that row back.
        const newerRows = before.rows.filter(row => {
            const key = row.record.key;
            const readRevision = incoming.rows.find(next => next.record.key === key)?.revision
                ?? incoming.tombstones.find(next => next.key === key)?.revision
                ?? incoming.diagnostics.find(next => next.key === key)?.revision;
            return typeof readRevision === 'number' && row.revision > readRevision;
        });
        if (newerRows.length) {
            const keys = new Set(newerRows.map(row => row.record.key));
            projection = { ...projection, catalog: { ...incoming,
                rows: [...incoming.rows.filter(row => !keys.has(row.record.key)), ...newerRows],
                tombstones: incoming.tombstones.filter(row => !keys.has(row.key)),
                diagnostics: incoming.diagnostics.filter(row => !keys.has(row.key)) } };
        }
    }
    if (projection.catalog.status === 'unavailable' && projection.catalog.reason === 'scope-retired') {
        receiptOrdering.clearScope(scope);
        return;
    }
    if (projection.catalog.status === 'unavailable' && admissionLossReasons.includes(projection.catalog.reason)) {
        receiptOrdering.clearScope(scope);
    } else if (projection.catalog.status === 'ready' || projection.catalog.status === 'partial') {
        for (const row of projection.catalog.rows) receiptOrdering.retain(scope, row.record.key, row.revision);
        for (const row of projection.catalog.tombstones) receiptOrdering.retain(scope, row.key, row.revision);
        for (const row of projection.catalog.diagnostics) {
            if (typeof row.revision === 'number') receiptOrdering.retain(scope, row.key, row.revision);
        }
    }
    const values = new Map<PromptLibraryCatalogKeyV1, PromptLibraryCatalogValueSnapshot<PromptLibraryCatalogKeyV1>>();
    const actualChangedKeys: PromptLibraryCatalogKeyV1[] = [];
    let changed = !previous;
    for (const key of PromptLibraryCatalogKeyV1Schema.options) {
        const old = previous?.values.get(key);
        if (changedKeys && !changedKeys.includes(key)) {
            if (old) values.set(key, old);
            continue;
        }
        const read = readPromptLibraryCatalogRecordV1({ catalog: projection.catalog, key, rawSettings: projection.rawSettings });
        let next: PromptLibraryCatalogValueSnapshot<PromptLibraryCatalogKeyV1>;
        if (read.status === 'ready') {
            if (typeof old?.revision === 'number' && typeof read.revision === 'number' && old.revision > read.revision) {
                values.set(key, old);
                continue;
            }
            const value = old?.value && sameStrictJsonValue(old.value, read.record.value) ? old.value : read.record.value;
            next = { status: stale ? 'loading' : 'ready', value, revision: read.revision,
                sourceSettingsVersion: read.authority === 'inactive' ? rowSettingsVersion : null, stale,
                ...(stale ? { reason: 'loading' } : {}) };
        } else {
            const withdraw = admissionLossReasons.includes(read.reason);
            next = { status: read.reason === 'loading' ? 'loading' : 'unavailable', value: withdraw ? null : old?.value ?? null,
                revision: old?.revision ?? 'absent', sourceSettingsVersion: old?.sourceSettingsVersion ?? null,
                stale: true, reason: read.reason };
        }
        if (sameValueSnapshot(old, next)) next = old!;
        if (next !== old) {
            changed = true;
            actualChangedKeys.push(key);
        }
        values.set(key, next);
    }
    const nextSnapshot = withSkillRuleDrafts({ scope, projection, values, skillRuleDrafts: values.get('skill-rules')?.value ? previous?.skillRuleDrafts : undefined,
        skillRulesView: previous?.skillRulesView });
    snapshots.set(scopeKey, nextSnapshot);
    ensureCredentialChangeSubscription();
    if (nextSnapshot.skillRulesView !== previous?.skillRulesView && !actualChangedKeys.includes('skill-rules')) {
        changed = true;
        actualChangedKeys.push('skill-rules');
    }
    if (!changed) return;
    notifyCatalogListeners(scopeKey, !previous ? undefined : actualChangedKeys);
}
/** Targeted refreshes retain sibling authority and never start catalog maintenance. */
export function beginPromptLibraryCatalogRowsLoad(scope: ServerAccountScope, keys: readonly PromptLibraryCatalogKeyV1[]): void {
    const scopeKey = serverAccountScopeKeySuffix(scope);
    const previous = snapshots.get(scopeKey);
    if (!previous) return;
    const values = new Map(previous.values);
    const actualChangedKeys: PromptLibraryCatalogKeyV1[] = [];
    for (const key of keys) {
        const old = values.get(key);
        if (!old || old.status === 'loading' && old.stale && old.reason === 'loading') continue;
        values.set(key, { ...old, status: 'loading', stale: true, reason: 'loading' });
        actualChangedKeys.push(key);
    }
    if (actualChangedKeys.length === 0) return;
    snapshots.set(scopeKey, withSkillRuleDrafts({ ...previous, values }));
    ensureCredentialChangeSubscription();
    notifyCatalogListeners(scopeKey, actualChangedKeys);
}
export function applyPromptLibraryCatalogRowsSnapshot(scope: ServerAccountScope, keys: readonly PromptLibraryCatalogKeyV1[],
    projection: PromptLibraryCatalogProjection, current: boolean, stale = false): void {
    if (!current) return;
    const previous = getPromptLibraryCatalogSnapshot(scope);
    const base = previous?.catalog.status === 'ready' || previous?.catalog.status === 'partial' ? previous.catalog : null;
    const incoming = projection.catalog;
    if (incoming.status === 'unavailable' && (incoming.reason === 'scope-retired' || admissionLossReasons.includes(incoming.reason))) {
        // Admission loss withdraws the complete Account projection, even on a single-row read.
        applyPromptLibraryCatalogSnapshot(scope, projection, current);
        return;
    }
    if (incoming.status === 'loading' || (incoming.status === 'unavailable' && !base)) {
        applyPromptLibraryCatalogSnapshot(scope, { ...projection, rawSettings: previous?.rawSettings ?? {},
            sourceSettingsVersion: previous?.sourceSettingsVersion ?? 0 }, current, keys, stale);
        return;
    }
    // A failed targeted read belongs to the requested rows. Healthy siblings retain their admitted data.
    const received = incoming.status === 'unavailable' ? { rows: [], tombstones: [],
        diagnostics: keys.map(key => ({ key, revision: getAcknowledgedPromptLibraryCatalogValue(scope, key).revision,
            reason: incoming.reason })) } : incoming;
    const rows = [...(base?.rows ?? []).filter(row => !keys.includes(row.record.key)),
        ...received.rows.filter(row => keys.includes(row.record.key))];
    const tombstones = [...(base?.tombstones ?? []).filter(row => !keys.includes(row.key)),
        ...received.tombstones.filter(row => keys.includes(row.key))];
    const diagnostics = [...(base?.diagnostics ?? []).filter(row => !keys.includes(row.key)),
        ...received.diagnostics.filter(row => keys.includes(row.key))];
    // A demanded row cannot establish the exhaustive base or its retained Settings authority; its own first write needs the version it was read at.
    applyPromptLibraryCatalogSnapshot(scope, { rawSettings: previous?.rawSettings ?? {}, sourceSettingsVersion: previous?.sourceSettingsVersion ?? 0, catalog: { ...base,
        status: !base || diagnostics.length ? 'partial' : base.status, rows, tombstones, diagnostics } }, current, keys, stale, projection.sourceSettingsVersion);
}
export function beginPromptLibraryCatalogLoad(scope: ServerAccountScope): void {
    const previous = getPromptLibraryCatalogSnapshot(scope);
    applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'loading' }, rawSettings: previous?.rawSettings ?? {},
        sourceSettingsVersion: previous?.sourceSettingsVersion ?? 0 }, true);
}
export function invalidatePromptLibraryCatalogsForServer(serverId: string): void {
    for (const snapshot of snapshots.values()) if (snapshot.scope.serverId === serverId) beginPromptLibraryCatalogLoad(snapshot.scope);
}
export function resetPromptLibraryCatalogSnapshotsForTests(): void {
    snapshots.clear();
    receiptOrdering.reset();
    listeners.clear();
    rowListeners.clear();
    unsubscribeCredentialChange?.();
    unsubscribeCredentialChange = null;
}
