import { buildPromptLibraryPhysicalKeyV1, parsePromptLibraryPhysicalKeyV1, type PromptLibraryCatalogKeyV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PROMPT_LIBRARY_RETAINED_ROOTS_V1, readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readPromptLibraryCatalogProjection, readPromptLibraryCatalogRowsProjection,
    type PromptLibraryAccountContext } from '@/sync/api/account/apiPromptLibraryCatalog';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { accountCatalogSettingsSourceChanged, subscribeAccountCatalogInvalidation } from './accountCatalogInvalidation';
import { homeAccountChangeRowsAlreadyHeld } from '@/sync/runtime/orchestration/homeAccountChange';
import { homeAccountChangeAffectsPrivateAccountRows } from '@/sync/runtime/orchestration/changesPlanner';
import { applyPromptLibraryCatalogSnapshot, beginPromptLibraryCatalogLoad, getPromptLibraryCatalogSnapshot,
    applyPromptLibraryCatalogRowsSnapshot, beginPromptLibraryCatalogRowsLoad, getAcknowledgedPromptLibraryCatalogValue,
    invalidatePromptLibraryCatalogsForServer, getPromptLibraryCatalogValue, type PromptLibraryCatalogProjection,
    type PromptLibraryCatalogValueSnapshot } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope; finite?: true; row?: PromptLibraryCatalogKeyV1 }>;
const targetFor = (scope: ServerAccountScope): Target => ({ key: `prompt-library:${serverAccountScopeKeySuffix(scope)}`, serverId: scope.serverId, scope });
const rowTargetFor = (scope: ServerAccountScope, row: PromptLibraryCatalogKeyV1): Target => {
    const target = targetFor(scope);
    return { ...target, key: `${target.key}:${row}`, row };
};
const PROMPT_LIBRARY_LEGACY_SETTINGS_KEYS: readonly string[] = [
    ...new Set(Object.values(PROMPT_LIBRARY_RETAINED_ROOTS_V1).filter((root): root is string => root !== null)),
];
const publicationGuards = new Map<string, () => void>();
// Demand pending on the existing single-flight loader, consumed by its next pass.
// null requires a full activation/maintenance pass; numeric hints permit skipping a received revision.
const pendingRows = new Map<string, Map<PromptLibraryCatalogKeyV1, number | undefined> | null>();
const loader = createScopedSnapshotLoader<Target>({
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    load: async ({ key, scope, finite, row }, context) => {
        const guard = publicationGuards.get(key);
        try { guard?.(); } catch { return; }
        const demand = pendingRows.get(key);
        pendingRows.delete(key);
        if (row) {
            const revision = demand?.get(row);
            const projection = revision === undefined ? null : getPromptLibraryCatalogSnapshot(scope);
            if (projection && revision !== undefined) {
                const received = readPromptLibraryCatalogRecordV1({ ...projection, key: row });
                if (received.status === 'ready' && typeof received.revision === 'number' && received.revision >= revision) {
                    applyPromptLibraryCatalogSnapshot(scope, projection, context.isCurrent(), [row]);
                    return;
                }
            }
            beginPromptLibraryCatalogRowsLoad(scope, [row]);
            const read = await readPromptLibraryCatalogRowsProjection(scope, [row], { signal: context.signal, activateMissing: true });
            if (read && !context.signal.aborted && read.isAccountCurrent()) {
                applyPromptLibraryCatalogRowsSnapshot(scope, [row], read.projection, true, !context.isCurrent());
            }
            return;
        }
        if (demand) {
            const keys = [...demand].filter(([row, revision]) => {
                const received = getAcknowledgedPromptLibraryCatalogValue(scope, row);
                return revision === undefined || typeof received.revision !== 'number' || received.revision < revision;
            }).map(([row]) => row);
            if (keys.length === 0) {
                const projection = getPromptLibraryCatalogSnapshot(scope);
                if (projection) applyPromptLibraryCatalogSnapshot(scope, projection, context.isCurrent(), [...demand.keys()]);
                return;
            }
            const read = await readPromptLibraryCatalogRowsProjection(scope, keys, { signal: context.signal });
            // Row reads publish directly rather than through readWithMaintenance.
            // A canceled reader's late success or refusal belongs to no consumer.
            if (context.signal.aborted) return;
            try { guard?.(); } catch { return; }
            if (read) {
                if (!read.isAccountCurrent()) return;
                applyPromptLibraryCatalogRowsSnapshot(scope, keys, read.projection, true, !context.isCurrent());
                return;
            }
        }
        // Acquiring missing catalog rows does not invalidate already admitted rows.
        // The wake and credential owners withdraw freshness when authority changes.
        const catalog = getPromptLibraryCatalogSnapshot(scope)?.catalog;
        if (catalog?.status !== 'ready' && catalog?.status !== 'partial') beginPromptLibraryCatalogLoad(scope);
        if (finite) {
            // Finite Actions use this same acquisition without the observer's retained-source cleanup.
            const projection = await readPromptLibraryCatalogProjection(scope, context.signal, guard);
            if (context.signal.aborted) return;
            try { guard?.(); } catch { return; }
            applyPromptLibraryCatalogSnapshot(scope, projection, context.isCurrent());
            return;
        }
        return context.readWithMaintenance<PromptLibraryCatalogProjection>({
            read: publication => readPromptLibraryCatalogProjection(scope, undefined, guard, publication),
            publish: (projection, current, isAccountCurrent) => {
                try { guard?.(); } catch { return; }
                // A wake lapses freshness, not the captured Account's right to
                // retain readable data while the coalesced current read runs.
                const accountCurrent = isAccountCurrent ? isAccountCurrent() : current;
                applyPromptLibraryCatalogSnapshot(scope, projection, accountCurrent, undefined, !current);
            },
            getPublication: () => getPromptLibraryCatalogSnapshot(scope),
        });
    },
    shouldLoadOnObserve: ({ scope, row }) => row
        ? !isPromptLibraryCatalogRowHeldCurrent(scope, row)
        : getPromptLibraryCatalogSnapshot(scope)?.catalog.status !== 'ready',
    invalidateServer: invalidatePromptLibraryCatalogsForServer,
    invalidateTarget: ({ key, scope, row }, reason) => {
        const rows = pendingRows.get(key);
        if (row) {
            if (reason !== 'reload') pendingRows.set(key, null);
            beginPromptLibraryCatalogRowsLoad(scope, [row]);
        } else if (rows) beginPromptLibraryCatalogRowsLoad(scope, [...rows.keys()]);
        else beginPromptLibraryCatalogLoad(scope);
    },
    // Reach must follow remote edits while unrelated historical changes are
    // still being materialized. Reuse the same scoped, coalesced catalog read.
    observeCatchUpPending: true,
    // Exact focused-Home wakes identify catalog rows or their retained Settings source.
    // Content-free wakes still revalidate through the existing lifecycle owner.
    matchesWake: event => event.entityIds === undefined ? homeAccountChangeAffectsPrivateAccountRows(event)
        : accountCatalogSettingsSourceChanged(event, PROMPT_LIBRARY_LEGACY_SETTINGS_KEYS) || event.entityIds.some(id => parsePromptLibraryPhysicalKeyV1(id) !== null),
    prepareWake: (event, { key, scope, row }) => {
        if (homeAccountChangeRowsAlreadyHeld(event,
            id => row ? id === buildPromptLibraryPhysicalKeyV1(row) : parsePromptLibraryPhysicalKeyV1(id) !== null,
            id => {
                const catalogKey = parsePromptLibraryPhysicalKeyV1(id);
                const revision = catalogKey ? getAcknowledgedPromptLibraryCatalogValue(scope, catalogKey).revision : undefined;
                return typeof revision === 'number' ? revision : undefined;
            })) return false;
        let keys: readonly PromptLibraryCatalogKeyV1[];
        if (row) {
            if (event.entityIds === undefined || !event.entityIds.includes(buildPromptLibraryPhysicalKeyV1(row))) {
                const rowLegacyRoot = PROMPT_LIBRARY_RETAINED_ROOTS_V1[row];
                const hasUnversionedDemand = event.entityIds === undefined ? event.source !== 'catch-up-pending'
                    : accountCatalogSettingsSourceChanged(event, rowLegacyRoot ? [rowLegacyRoot] : []) && typeof getAcknowledgedPromptLibraryCatalogValue(scope, row).revision !== 'number';
                if (hasUnversionedDemand) pendingRows.set(key, null);
                return hasUnversionedDemand;
            }
            keys = [row];
        } else {
            const catalog = getPromptLibraryCatalogSnapshot(scope)?.catalog;
            if ((catalog?.status !== 'ready' && catalog?.status !== 'partial') || accountCatalogSettingsSourceChanged(event, PROMPT_LIBRARY_LEGACY_SETTINGS_KEYS)
                || (event.entityIds === undefined && event.source !== 'catch-up-pending')) {
                pendingRows.set(key, null);
                return true;
            }
            // Reach can bypass held historical materialization. A registry edit
            // of an already active row does not change retained source authority.
            keys = event.source === 'catch-up-pending' ? ['skill-rules']
                : (event.entityIds ?? []).flatMap(id => { const parsed = parsePromptLibraryPhysicalKeyV1(id); return parsed ? [parsed] : []; });
            if (keys.some(row => {
                if (row === 'skill-rules') return false;
                if (row !== 'registry-sources') return true;
                const received = getAcknowledgedPromptLibraryCatalogValue(scope, row);
                return typeof received.revision !== 'number' || received.value === null;
            })) {
                pendingRows.set(key, null);
                return true;
            }
        }
        const required = keys.filter(row => {
            const revision = event.entityRevisions?.[buildPromptLibraryPhysicalKeyV1(row)];
            const received = getAcknowledgedPromptLibraryCatalogValue(scope, row);
            return revision === undefined || typeof received.revision !== 'number' || received.revision < revision;
        });
        if (required.length === 0) return false;
        if (pendingRows.has(key) && pendingRows.get(key) === null) return true;
        const rows = pendingRows.get(key) ?? new Map<PromptLibraryCatalogKeyV1, number | undefined>();
        for (const row of required) {
            const revision = event.entityRevisions?.[buildPromptLibraryPhysicalKeyV1(row)];
            const previous = rows.get(row);
            rows.set(row, !rows.has(row) ? revision
                : revision === undefined || previous === undefined ? undefined : Math.max(previous, revision));
        }
        pendingRows.set(key, rows);
        return true;
    },
    onCredentialMutation: (_event, { key, scope }) => {
        pendingRows.delete(key);
        applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'unavailable', reason: 'unauthorized' }, rawSettings: {}, sourceSettingsVersion: 0 }, true);
        return true;
    },
});
export function retainAcknowledgedPromptLibraryCatalog(scope: ServerAccountScope, row: PromptLibraryCatalogKeyV1): void {
    loader.retain(rowTargetFor(scope, row)).release();
}
export function observePromptLibraryCatalog(scope: ServerAccountScope, row?: PromptLibraryCatalogKeyV1): () => void {
    return loader.observe(row ? rowTargetFor(scope, row) : targetFor(scope));
}
/** Finite readers borrow current foreground acquisition without starting its retained-source cleanup. */
export async function readPromptLibraryCatalogInCapturedAccount(account: PromptLibraryAccountContext,
    signal?: AbortSignal, key: PromptLibraryCatalogKeyV1 = 'folders'): Promise<PromptLibraryCatalogProjection> {
    return withActionAccountRequestSignal(account, signal, async signal => {
        throwIfAborted(signal);
        account.assertCurrent();
        const scope = { serverId: account.serverId, accountId: account.accountId };
        if (!isPromptLibraryCatalogRowHeldCurrent(scope, key)) {
            const target = key === 'registry-sources' ? rowTargetFor(scope, key) : { ...targetFor(scope), finite: true } as const;
            await loader.refresh(target, signal);
        }
        throwIfAborted(signal);
        account.assertCurrent();
        const projection = getPromptLibraryCatalogSnapshot(scope);
        if (!projection) throw new Error('Artifact folder catalog is unavailable');
        return projection;
    });
}
/**
 * A held row stays current until its retained wake, credential or observer-gap
 * invalidation marks it stale, so a use of the catalog never re-reads it.
 */
function isPromptLibraryCatalogRowHeldCurrent(scope: ServerAccountScope, key: PromptLibraryCatalogKeyV1): boolean {
    const row = getPromptLibraryCatalogValue(scope, key);
    return row.status === 'ready' && !row.stale;
}
/** A use (Send, slash suggestions, launch) reads the held row and acquires the catalog only when it is not current. */
export async function readCurrentPromptLibraryCatalogValue<K extends PromptLibraryCatalogKeyV1>(scope: ServerAccountScope,
    key: K): Promise<PromptLibraryCatalogValueSnapshot<K>> {
    if (!isPromptLibraryCatalogRowHeldCurrent(scope, key)) await loader.refresh(targetFor(scope));
    return getPromptLibraryCatalogValue(scope, key);
}
/** Explicit retry and post-acknowledgement settlement: always reads. */
export function refreshPromptLibraryCatalog(scope: ServerAccountScope): Promise<void> { return loader.refresh(targetFor(scope)); }
export function invalidatePromptLibraryCatalogProjection(scope: ServerAccountScope): Promise<void> {
    const target = targetFor(scope);
    pendingRows.delete(target.key);
    return loader.invalidate(target);
}
/** Durable receipts use uncancelled reads, but never borrow authority from a replacement Account lifetime. */
export function invalidatePromptLibraryCatalogAfterAcknowledgedMutation(scope: ServerAccountScope, assertCapturedAccountCurrent: () => void): Promise<void> {
    try { assertCapturedAccountCurrent(); } catch { return Promise.resolve(); }
    const target = targetFor(scope);
    pendingRows.delete(target.key);
    publicationGuards.set(target.key, assertCapturedAccountCurrent);
    return loader.invalidate(target).finally(() => {
        if (publicationGuards.get(target.key) === assertCapturedAccountCurrent) publicationGuards.delete(target.key);
    });
}
export function resetPromptLibraryCatalogEngineForTests(): void { loader.resetForTests(); publicationGuards.clear(); pendingRows.clear(); }
