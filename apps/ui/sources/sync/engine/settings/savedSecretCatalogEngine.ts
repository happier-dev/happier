import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { readSavedSecretCatalogInContext, readSavedSecretCatalogMetadataInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { classifyAccountStorageReadFailure } from '@/sync/encryption/accountStorageContext';
import { createScopedSnapshotLoader, type ScopedLoadTarget } from '@/sync/engine/scope/scopedSnapshotLoader';
import { materializeSavedSecretResources } from '@/sync/engine/settings/materializeSavedSecretResources';
import type { ScopedSnapshotError } from '@/sync/domains/scope/scopedSnapshotFacts';
import { hasLegacySavedSecretSource } from '@/sync/domains/settings/legacySavedSecretSource';
import { readRetainedAccountSettingsRaw } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import type { SavedSecretLegacyImportResult, SavedSecretLegacyImportState } from '@/sync/domains/settings/savedSecretTypes';
import type { SavedSecretCatalogEntryV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { sync } from '@/sync/sync';
import { subscribeAccountCatalogInvalidation } from '@/sync/engine/settings/accountCatalogInvalidation';
import { homeAccountChangeAffectsSavedSecretCatalog } from '@/sync/runtime/orchestration/changesPlanner';
import {
    applySavedSecretCatalogFailure,
    applySavedSecretCatalogPage,
    beginSavedSecretCatalogLoad,
    getSavedSecretCatalogSnapshot,
    invalidateSavedSecretCatalog,
    invalidateSavedSecretCatalogMaterial,
    invalidateSavedSecretCatalogsForServer,
    removeDeletedSavedSecretCatalogResource,
    applyAcknowledgedSavedSecretCatalogEntry,
} from '@/sync/store/settings/savedSecretCatalogSnapshot';

type Target = ScopedLoadTarget & Readonly<{ scope: ServerAccountScope }>;
type CatalogProjection =
    | Readonly<{ ok: true; materialized: Awaited<ReturnType<typeof materializeSavedSecretResources>>;
        includesMaterial: boolean; legacyImport?: SavedSecretLegacyImportState; observedAt: number }>
    | Readonly<{ ok: false; error: ScopedSnapshotError }>;

const targetFor = (scope: ServerAccountScope): Target => ({
    key: `saved-secrets:${scope.serverId.length}:${scope.serverId}${scope.accountId.length}:${scope.accountId}`,
    serverId: scope.serverId,
    scope,
});

/** Material consumers share the same loader and snapshot as metadata-only pickers. */
const materialDemand = new Map<string, number>();
const referenceCensusDemand = new Map<string, number>();
function retainDemand(demand: Map<string, number>, scope: ServerAccountScope): () => void {
    const key = targetFor(scope).key;
    demand.set(key, (demand.get(key) ?? 0) + 1);
    return () => {
        const remaining = (demand.get(key) ?? 1) - 1;
        if (remaining > 0) demand.set(key, remaining);
        else demand.delete(key);
    };
}

/** Undefined until Sync has opened the document: the import owner then reads it before the list says anything. */
function holdsLegacySource(scope: ServerAccountScope): boolean | undefined {
    const settings = readRetainedAccountSettingsRaw(scope);
    if (settings === undefined) return undefined;
    try { return hasLegacySavedSecretSource(settings); }
    // An ambiguous document is the import's to refuse with its typed reason.
    catch { return true; }
}

type LegacyImportRun = Readonly<{ result: SavedSecretLegacyImportResult; materialChanged: boolean }>;
/** A reread during an import waits for that import's answer, so a list that said "importing" always hears the end. */
const legacyImports = new Map<string, Promise<LegacyImportRun>>();

function storageFailure(error: unknown): CatalogProjection {
    // The Demo's refusal is a settled answer, not an unreachable Home; it keeps its typed code to the presenter.
    if (isDemoUnavailable(error)) return { ok: false, error: { kind: 'unsupported', code: DEMO_UNAVAILABLE, retryable: false } };
    const code = classifyAccountStorageReadFailure(error);
    const kind = code === 'unauthorized' || code === 'forbidden' || code === 'unsupported' || code === 'unreachable'
        ? code : 'invalid';
    return { ok: false, error: { kind, code, retryable: kind === 'unreachable' } };
}

const loader = createScopedSnapshotLoader<Target>({
    load: async ({ scope }, context) => {
        // Maintenance belongs to the foreground read that acquired this demand.
        // A one-shot refresh may release its caller before maintenance settles.
        const includeMaterial = materialDemand.has(targetFor(scope).key);
        const includeReferenceCensus = referenceCensusDemand.has(targetFor(scope).key);
        beginSavedSecretCatalogLoad(scope);
        return context.readWithMaintenance<CatalogProjection>({
            read: async publication => {
                const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
                try {
                    account = await captureLazyActionAccountContext(scope.serverId);
                    if (account.accountId !== scope.accountId) throw new Error('action_account_scope_changed');
                    const captured = account;
                    await sync.awaitBootstrapForegroundAcquisition();
                    captured.assertCurrent();
                    // A reader that shows no values still lists every secret the Account holds, so one that
                    // still sits in Account Settings starts the same import. The document says whether any does.
                    const holdsLegacy = holdsLegacySource(scope);
                    const mode = includeMaterial || holdsLegacy !== false
                        ? await captured.resolveAccountMode(context.signal) : null;
                    const assertCurrentMode = async () => {
                        const { mode: currentMode } = await captured.readBorrowedAccountEncryptionCurrentness(context.signal);
                        captured.assertCurrent();
                        if (currentMode !== mode) throw new Error('account-mode-mismatch');
                    };
                    const project = async (legacyImport?: SavedSecretLegacyImportState): Promise<CatalogProjection> => {
                        if (!includeMaterial) {
                            const outcome = await readSavedSecretCatalogMetadataInContext(captured, context.signal);
                            captured.assertCurrent();
                            if (!outcome.ok) return { ok: false, error: {
                                kind: outcome.failure.kind === 'conflict' || outcome.failure.kind === 'outcome_unknown'
                                    ? 'unknown' : outcome.failure.kind,
                                retryable: outcome.failure.retryable, code: outcome.failure.code,
                            } };
                            return { ok: true, includesMaterial: false, ...(legacyImport ? { legacyImport } : {}), materialized: {
                                entries: outcome.resources.filter(row => row.materialStatus !== 'resource_corrupt'),
                                corruptEntries: outcome.resources.filter(row => row.materialStatus === 'resource_corrupt'),
                                materializedSecrets: [],
                                materialErrors: {},
                                contents: new Map(),
                            }, observedAt: Date.now() };
                        }
                        const outcome = await readSavedSecretCatalogInContext(captured, context.signal, includeReferenceCensus ? { includeReferenceCensus: true } : undefined);
                        if (!outcome.ok) return { ok: false, error: {
                            kind: outcome.failure.kind === 'conflict' || outcome.failure.kind === 'outcome_unknown'
                                ? 'unknown' : outcome.failure.kind,
                            retryable: outcome.failure.retryable,
                            code: outcome.failure.code,
                        } };
                        try {
                            // Resource material is independent of legacy Settings admission.
                            const encryption = outcome.resources.some(resource => 'resourceId' in resource && resource.encryptionMode === 'e2ee')
                                ? (await captured.resolveAccountEncryption().catch(() => null))?.encryption ?? null
                                : null;
                            const materialized = await materializeSavedSecretResources({
                                resources: outcome.resources,
                                decryptDataKeyEnvelope: async (encryptedDataKey, dataKeyPurpose) => encryption
                                    ? encryption.decryptEncryptionKey(encryptedDataKey, { ...scope, dataKeyPurpose }) : null,
                            });
                            await assertCurrentMode();
                            return { ok: true, materialized, includesMaterial: true, ...(legacyImport ? { legacyImport } : {}), observedAt: Date.now() };
                        } catch (error) {
                            return storageFailure(error);
                        }
                    };
                    // Wakes may withdraw publication authority, but never prevent the
                    // foreground read from reaching materials. The loader owns its reread.
                    const foreground = await project(holdsLegacy ? { status: 'running' } : undefined);
                    if (!foreground.ok) return foreground;
                    if (holdsLegacy !== undefined || foreground.includesMaterial) publication.onReady(foreground, captured.accountLifetime.isCurrent);
                    if (mode === null) return foreground;
                    if (holdsLegacy === false && publication.hasPendingCleanup()) return foreground;
                    const { key } = targetFor(scope);
                    const running = legacyImports.get(key);
                    const run = running ?? (async (): Promise<LegacyImportRun> => {
                        let materialChanged = false;
                        try {
                            const { importLegacySavedSecretsInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
                            const result = await importLegacySavedSecretsInContext(captured, mode, scope, undefined, undefined, 'current-read',
                                () => { materialChanged = true; });
                            return { result, materialChanged };
                        } catch {
                            // Pending approval/import cannot withdraw valid foreground material.
                            return { result: { status: 'pending', reason: 'source-unavailable' }, materialChanged };
                        }
                    })().finally(() => { legacyImports.delete(key); });
                    if (!running) legacyImports.set(key, run);
                    const { result, materialChanged } = await run;
                    // Without an old secret there is nothing a person could be missing.
                    const legacyImport = holdsLegacy === false && result.status === 'pending' ? undefined : result;
                    captured.assertCurrent();
                    if (materialChanged || running) return await project(legacyImport);
                    // Import diagnostics do not change resource material. Keep the
                    // same final mode proof without issuing another material read.
                    await assertCurrentMode();
                    return { ...foreground, legacyImport };
                } catch (error) {
                    return storageFailure(error);
                } finally {
                    // Maintenance retains the same captured Account, including its watches.
                    account?.dispose();
                }
            },
            publish: (projection, current) => {
                // An acknowledged mutation already corrected the retained projection.
                // A pre-mutation read must not resurrect deleted rows, even as stale data.
                if (!current) return;
                if (!projection.ok) {
                    applySavedSecretCatalogFailure({ scope, error: projection.error });
                    throw new Error(`Saved Secret material catalog read failed: ${projection.error.kind}`);
                }
                applySavedSecretCatalogPage({ scope, ...projection.materialized,
                    includesMaterial: projection.includesMaterial,
                    ...(projection.legacyImport ? { legacyImport: projection.legacyImport } : {}),
                    observedAt: projection.observedAt, current });
            },
            getPublication: () => getSavedSecretCatalogSnapshot(scope),
        });
    },
    shouldLoadOnObserve: ({ scope }) => {
        const snapshot = getSavedSecretCatalogSnapshot(scope);
        return !snapshot || snapshot.stale || (snapshot.data === null && snapshot.status !== 'loading');
    },
    // Like the other Account catalogs, a released observation keeps its Home wake and credential invalidation, so a
    // return to a page hidden through Activity reads nothing unless the material changed. Finite reads keep none:
    // a 401 they receive still settles as the retired Home scope, and a legacy import they run still publishes.
    subscribeRetainedInvalidation: subscribeAccountCatalogInvalidation,
    retainFiniteReads: false,
    invalidateServer: invalidateSavedSecretCatalogsForServer,
    invalidateTarget: ({ scope }) => invalidateSavedSecretCatalog(scope),
    // Resources and legacy Settings own this material. Artifact receipts also
    // wake Profile bodies, but do not change Saved Secrets or their source.
    // Coarse secondary wakes retain revalidation when no exact domains exist.
    matchesWake: event => event.savedSecretResourcesRefreshStarted !== true
        && homeAccountChangeAffectsSavedSecretCatalog(event),
    prepareWake: (event, { scope, key }) => {
        if (event.settingsDocumentChange !== 'only' || materialDemand.has(key)) return true;
        const snapshot = getSavedSecretCatalogSnapshot(scope);
        // A pending material read can outlive its last observer. Let the loader
        // retire that publication before deciding the next read's actual demand.
        if (snapshot?.status === 'loading' || snapshot?.status === 'refreshing') return true;
        invalidateSavedSecretCatalogMaterial(scope);
        return false;
    },
});

export function observeSavedSecretCatalog(scope: ServerAccountScope, options?: Readonly<{ includeMaterial?: boolean; includeReferenceCensus?: boolean }>): () => void {
    const includeMaterial = options?.includeMaterial !== false;
    const upgrade = includeMaterial && !materialDemand.has(targetFor(scope).key)
        && getSavedSecretCatalogSnapshot(scope)?.includesMaterial === false;
    const releaseMaterial = includeMaterial ? retainDemand(materialDemand, scope) : () => {};
    const censusUpgrade = options?.includeReferenceCensus === true
        && !referenceCensusDemand.has(targetFor(scope).key)
        && getSavedSecretCatalogSnapshot(scope)?.includesMaterial === true;
    const releaseCensus = options?.includeReferenceCensus === true ? retainDemand(referenceCensusDemand, scope) : () => {};
    const releaseObservation = loader.observe(targetFor(scope));
    if (upgrade || censusUpgrade) fireAndForget(loader.invalidate(targetFor(scope)), { tag: 'savedSecretCatalog.materialDemand' });
    let released = false;
    return () => {
        if (released) return;
        released = true;
        releaseMaterial();
        releaseCensus();
        releaseObservation();
    };
}

/** Join the catalog producer without requesting resource bodies. */
export async function awaitSavedSecretCatalogMetadata(scope: ServerAccountScope): Promise<void> {
    await loader.refresh(targetFor(scope));
}

export async function refreshSavedSecretCatalog(scope: ServerAccountScope, options?: Readonly<{ includeMaterial?: boolean }>): Promise<void> {
    // Mutation completions also use this entry point. A read begun before the
    // write must not satisfy their reload; the loader owns the trailing reread.
    const releaseMaterial = options?.includeMaterial !== false ? retainDemand(materialDemand, scope) : () => {};
    try { await loader.invalidate(targetFor(scope)); }
    finally { releaseMaterial(); }
}

export function invalidateSavedSecretCatalogProjection(scope: ServerAccountScope): Promise<void> {
    return loader.invalidate(targetFor(scope));
}
/** Invalidate older reads before publishing the exact receipt; the loader owns revalidation. */
export function applySavedSecretCatalogEntryAcknowledgement(scope: ServerAccountScope, entry: SavedSecretCatalogEntryV1,
    current: boolean): void {
    if (!current) return;
    const revalidation = loader.invalidate(targetFor(scope));
    fireAndForget(revalidation, { tag: 'savedSecretCatalog.afterAcknowledgedMutation' });
    try { applyAcknowledgedSavedSecretCatalogEntry(scope, entry, current); }
    catch { /* A display subscriber cannot retract the durable resource receipt. */ }
}

/** Reconcile the receipt first; revalidation retains that fact on transport failure. */
export async function applySavedSecretCatalogDeletion(scope: ServerAccountScope, resourceId: string,
    expectedRevision?: number, current = true): Promise<void> {
    if (!current) return;
    const revalidation = loader.invalidate(targetFor(scope));
    removeDeletedSavedSecretCatalogResource(scope, resourceId, expectedRevision, current);
    // The loader publishes its own read failure; it cannot undo a committed deletion.
    fireAndForget(revalidation, { tag: 'savedSecretCatalog.afterAcknowledgedDeletion' });
}

export function resetSavedSecretCatalogEngineForTests(): void {
    loader.resetForTests();
    materialDemand.clear();
    referenceCensusDemand.clear();
}
