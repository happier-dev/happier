import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import { loadProviderConnectionsCatalogV1, listProviderConnectionsCatalogSavedSecretRefsV1,
    providerConnectionsSourceNeedsCleanupV1, readRetainedProviderConnectionsCatalogV1, type ProviderConnectionImportIntentV1,
    type ProviderConnectionsCatalogImportInputV1, type ProviderConnectionsCatalogImportResultV1 } from '@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema,
    ProviderConnectionsRowMutationV1Schema, ProviderConnectionsRowMutationResponseV1Schema, sealProviderConnectionsContentV1,
    listNewProviderConnectionsSavedSecretRefsV1,
    type ProviderConnectionsCatalogV1, type ProviderConnectionsCatalogSnapshotV1, type ProviderConnectionsRowMutationV1,
    type ProviderConnectionsCatalogRowReadResultV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy, ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { applyAcknowledgedProviderCatalog, beginProviderCatalogLoad, getProviderCatalogSnapshot,
    type ProviderCatalogCryptoAdmission } from '@/sync/store/settings/providerCatalogSnapshot';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { deriveAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { readCurrentAccountSettingsRawSnapshot, readRetainedAccountSettingsRaw } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { normalizeAccountSettingsHistoryAfterTransfer } from '@/sync/engine/settings/accountSettingsHistoryRestore';
import { captureSavedSecretReferenceRevisionsInContext, SavedSecretReferenceCaptureError } from './apiSavedSecretCatalog';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProviderErrorV1, createSavedSecretProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { isLaunchUsable, whenLaunchUsable } from '@/boot/launchCurtain';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

export type ProviderCatalogMutationResponse = ReturnType<typeof ProviderConnectionsRowMutationResponseV1Schema.parse>;
export class ProviderCatalogOperationError extends Error {
    constructor(readonly code: string, readonly cause?: unknown) { super(code); this.name = 'ProviderCatalogOperationError'; }
}
async function admit<T>(context: LazyActionAccountContext, usage: 'identity' | 'fresh-authority',
    operation: (mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, readPredecessorHistory?: ReadAccountScopedPredecessorHistory) => Promise<T>): Promise<T> {
    const { encryption, identity } = await context.resolveAccountEncryption();
    const storage = await resolveAccountScopedStorageContext(context.credentials, {
        encryption, request: context.request, serverId: context.serverId, usage,
        ...(usage === 'identity' && identity ? { readIdentity: async () => identity } : {}),
    });
    context.assertCurrent();
    return operation(storage.mode, storage.material, storage.writePolicy, storage.mode === 'e2ee' ? storage.readPredecessorHistory : undefined);
}
async function withAccount<T>(scope: ServerAccountScope, signal: AbortSignal | undefined, operation: (context: LazyActionAccountContext) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(scope.serverId, signal);
    try {
        if (context.accountId !== scope.accountId) throw new ProviderCatalogOperationError('scope-retired');
        return await operation(context);
    } finally { context.dispose(); }
}
function failure(error: unknown, signal?: AbortSignal): Extract<ProviderConnectionsCatalogSnapshotV1, { status: 'unavailable' }> {
    return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
}
async function projectCatalogForCurrentMode<TCatalog extends ProviderConnectionsCatalogSnapshotV1>(
    context: LazyActionAccountContext, catalog: TCatalog, mode: 'plain' | 'e2ee',
) {
    const { encryption } = await context.resolveAccountEncryption();
    const current = await resolveAccountScopedStorageContext(context.credentials, {
        encryption, request: context.request, serverId: context.serverId, usage: 'identity',
    });
    context.assertCurrent();
    return current.mode === mode ? catalog : { status: 'unavailable', reason: 'account-mode-mismatch' } as const;
}
type ReadPublication = Readonly<{
    onReady?: (catalog: ProviderConnectionsCatalogSnapshotV1, isCurrent: () => boolean) => void;
    hasPendingCleanup?: () => boolean;
    /** This Account's previous read left its source or history cleanup pending. */
    sourceCleanupPending?: boolean;
    onCryptoAdmission?: (admission: ProviderCatalogCryptoAdmission | null) => void;
    importConnection?: never;
}>;
export type ProviderCatalogImportOptions = Omit<ReadPublication, 'importConnection'> & Readonly<{ importConnection: ProviderConnectionImportIntentV1 }>;
const PROVIDER_CONNECTIONS_CACHE_NAMESPACE = 'provider-connections-v1';
const providerRowReads = createScopedResolutionSingleFlight<ProviderConnectionsCatalogRowReadResultV1>();

function resolveProviderConnectionsConditionalScope(context: LazyActionAccountContext) {
    return resolveHttpConditionalScope({
        namespace: PROVIDER_CONNECTIONS_CACHE_NAMESPACE,
        token: context.credentials.token,
        credentials: context.credentials,
        accountId: context.accountId,
        serverId: context.serverId,
        endpointUrl: context.endpointUrl,
        request: context.readTransport ?? context.request,
    });
}

/** Raw row census only; composite SavedSecret operations must not recursively start import maintenance. */
export function readProviderCatalogRowInContext(context: LazyActionAccountContext, signal?: AbortSignal): Promise<ProviderConnectionsCatalogRowReadResultV1> {
    return withActionAccountRequestSignal(context, signal, async signal => {
        context.assertCurrent();
        throwIfAborted(signal);
        const transport = context.readTransport;
        const binding = transport?.key;
        const path = PROVIDER_CONNECTIONS_ROWS_ROUTE_V1;
        const scope = resolveProviderConnectionsConditionalScope(context);
        const cacheKey = buildHttpConditionalCacheKey(scope, path);
        const read = (
            send: (init: RequestInit, consume: (response: Response) => Promise<ProviderConnectionsCatalogRowReadResultV1>) => Promise<ProviderConnectionsCatalogRowReadResultV1>,
            signal?: AbortSignal,
        ) => runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal, isRequestCurrent) => {
            const cached = readConditionalHttpCache<ProviderConnectionsCatalogRowReadResultV1>(cacheKey);
            return send({
                method: 'GET',
                ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
                signal: sharedSignal,
            }, async response => {
                if (response.status === 304) {
                    if (cached) {
                        const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                        if (isRequestCurrent() && nextEtag !== cached.etag) {
                            writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                        }
                        return cached.value;
                    }
                    if (isRequestCurrent()) deleteConditionalHttpCacheEntry(cacheKey);
                    return { status: 'unavailable', reason: 'unreachable' };
                }
                if (!response.ok) {
                    if (response.status === 401 || response.status === 403) {
                        if (isRequestCurrent()) invalidateConditionalHttpCacheForScope(scope);
                    } else if (isRequestCurrent() && response.status === 404) {
                        writeConditionalHttpCache(scope, cacheKey, null);
                    }
                    return { status: 'unavailable', reason: response.status === 401 ? 'unauthorized'
                        : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable' };
                }
                const parsed = ProviderConnectionsRowReadResponseV1Schema.safeParse(await response.json().catch(() => null));
                if (!parsed.success) return { status: 'unavailable', reason: 'invalid-stored-content' };
                if (isRequestCurrent()) {
                    const etag = response.headers?.get?.('etag')?.trim();
                    writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed.data } : null);
                }
                return parsed.data;
            });
        }, signal);
        const pending = transport && binding
            ? providerRowReads.run(path, sharedSignal => read(
                (init, consume) => transport.read(path, init, { retry: 'none' }, consume), sharedSignal,
            ), { scope: transport.scope ? [transport.scope, binding] : binding, signal })
            : read(async (init, consume) => consume(await context.request(path, init, { retry: 'none' })), signal);
        const value = await pending.catch(error => {
            if (signal?.aborted) context.assertCurrent();
            throw error;
        });
        context.assertCurrent();
        throwIfAborted(signal);
        return value;
    });
}
async function readProviderCatalogSource(context: LazyActionAccountContext, mode: 'plain' | 'e2ee',
    signal?: AbortSignal, current = false) {
    const readBaseline = async () => {
        const { encryption } = await context.resolveAccountEncryption();
        const source = await readAccountSettingsBaseline({ credentials: context.credentials, encryption, accountMode: mode,
            request: (path, init) => context.request(path, { ...init, signal }, { retry: 'none' }) });
        return { raw: source.raw ?? {}, version: source.version };
    };
    const source = current ? await readCurrentAccountSettingsRawSnapshot(context.accountLifetime.scope, {
        credentials: context.credentials, request: context.request, signal, readBaseline,
    }) : await readBaseline();
    context.assertCurrent();
    return source;
}

/** Semantic mutations never activate or clean an inactive retained source. */
export async function readProviderCatalogForMutationInContext(context: LazyActionAccountContext,
    signal?: AbortSignal, options?: Readonly<{ allowFirstEdit: true }>): Promise<ProviderConnectionsCatalogSnapshotV1> {
    try {
        return await admit(context, 'identity', async (mode, material, _writePolicy, readPredecessorHistory) => {
            const retained = options?.allowFirstEdit ? getProviderCatalogSnapshot(context.accountLifetime.scope) : null;
            if (retained?.catalog.status === 'ready' && typeof retained.catalog.revision === 'number'
                && (retained.cryptoAdmission !== null) === (mode === 'e2ee')) {
                throwIfAborted(signal);
                return retained.catalog;
            }
            return projectCatalogForCurrentMode(context, await loadProviderConnectionsCatalogV1({ mode, material, readPredecessorHistory, signal,
                readRow: () => readProviderCatalogRowInContext(context, signal),
                ...(options?.allowFirstEdit ? {
                    deferEmptyInitialization: true,
                    transfer: {
                        needsSourceCleanup: () => false,
                        readSourceSnapshot: () => readProviderCatalogSource(context, mode, signal, true),
                    },
                } : {}),
            }), mode);
        });
    } catch (error) { return failure(error, signal); }
}
export function readProviderCatalogInContext(context: LazyActionAccountContext, signal: AbortSignal | undefined,
    publication: ProviderCatalogImportOptions): Promise<ProviderConnectionsCatalogImportResultV1>;
export function readProviderCatalogInContext(context: LazyActionAccountContext, signal?: AbortSignal,
    publication?: ReadPublication): Promise<ProviderConnectionsCatalogSnapshotV1>;
export async function readProviderCatalogInContext(context: LazyActionAccountContext, signal?: AbortSignal,
    publication?: ReadPublication | ProviderCatalogImportOptions): Promise<ProviderConnectionsCatalogSnapshotV1 | ProviderConnectionsCatalogImportResultV1> {
    try {
        return await admit(context, 'identity', async (mode, material, _writePolicy, readPredecessorHistory) => {
            publication?.onCryptoAdmission?.(providerCatalogCryptoAdmission(context, material));
            const scope = { serverId: context.serverId, accountId: context.accountId };
            const project = <TCatalog extends ProviderConnectionsCatalogSnapshotV1>(catalog: TCatalog) =>
                projectCatalogForCurrentMode(context, catalog, mode);
            const readSource = () => readProviderCatalogSource(context, mode, signal);
            const hasPersonalReferences = (catalog: ProviderConnectionsCatalogV1) =>
                listProviderConnectionsCatalogSavedSecretRefsV1(catalog)
                    .some(reference => parseSavedSecretRefV1(reference.secretId).kind === 'personal');
            const prepareSource = async (source: Awaited<ReturnType<typeof readSource>>) => {
                const retained = readRetainedProviderConnectionsCatalogV1(source.raw);
                if (retained.status === 'ready' && hasPersonalReferences(retained.catalog)) {
                    throw new ProviderCatalogOperationError('saved-secret-import-pending');
                }
                return source;
            };
            const sourceCleanupPending = publication?.sourceCleanupPending === true;
            const loadInput: Omit<ProviderConnectionsCatalogImportInputV1, 'importConnection'> = { mode, material, readPredecessorHistory, signal,
                readRow: () => readProviderCatalogRowInContext(context, signal),
                ...(!publication?.importConnection ? { deferEmptyInitialization: true } : {}),
                hasPendingCleanup: publication?.hasPendingCleanup,
                ...(publication?.onReady && !publication.importConnection && !isLaunchUsable() ? {
                    beforeActivation: async catalog => {
                        if (isLaunchUsable()) return true;
                        const projection = await project(catalog);
                        const pending = publication.hasPendingCleanup?.();
                        publication.onReady?.(projection, context.accountLifetime.isCurrent);
                        if (pending || projection.status === 'unavailable') return false;
                        await whenLaunchUsable();
                        throwIfAborted(signal);
                        context.assertCurrent();
                        return true;
                    },
                } : {}),
                ...(publication?.onReady ? { onReadyBeforeCleanup: async ready => {
                    publication.onReady!(await project(ready), context.accountLifetime.isCurrent);
                } } : {}),
                transfer: {
                    sourceCleanupPending,
                    needsSourceCleanup: () => providerConnectionsSourceNeedsCleanupV1({
                        rawSettings: readRetainedAccountSettingsRaw(scope), cleanupPending: sourceCleanupPending }),
                    readSourceSnapshot: async purpose => {
                        const source = await readProviderCatalogSource(context, mode, signal, true);
                        return purpose === 'cleanup' ? prepareSource(source) : source;
                    },
                    prepareActivationSource: prepareSource,
                    initializeCatalog: input => writeProviderCatalogInContext(context, input, signal),
                    replaceSource: async input => {
                        context.assertCurrent();
                        const result = await context.mutateRawSettings(() => ({ ...input.raw }), {
                            expectedSettingsVersion: input.expectedVersion, rebaseOnConflict: false, observeOutcome: true,
                        });
                        context.assertCurrent(); return result;
                    },
                    normalizeHistory: async input => normalizeAccountSettingsHistoryAfterTransfer({
                        credentials: context.credentials, encryption: (await context.resolveAccountEncryption()).encryption,
                        settingsScope: scope, destinationAuthority: input,
                        requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
                    }),
                },
            };
            if (publication?.importConnection) {
                const intent = publication.importConnection;
                const imported = await loadProviderConnectionsCatalogV1({ ...loadInput, importConnection: {
                    ...intent,
                    isCurrent: () => {
                        context.assertCurrent();
                        return context.accountLifetime.isCurrent() && intent.isCurrent();
                    },
                    commitCatalog: input => {
                        context.assertCurrent();
                        return intent.commitCatalog(input);
                    },
                } });
                if (imported.status !== 'applied' && imported.status !== 'unchanged') return imported;
                const projected = await project(imported.catalog);
                if (projected.status !== 'ready') return { status: 'unavailable' as const, reason: projected.reason };
                try { publication.onReady?.(projected, context.accountLifetime.isCurrent); }
                catch { /* A projection failure cannot erase the verified authoritative winner. */ }
                return { ...imported, catalog: projected };
            }
            return project(await loadProviderConnectionsCatalogV1(loadInput));
        });
    } catch (error) { return failure(error, signal); }
}
export async function readProviderCatalog(scope: ServerAccountScope, signal?: AbortSignal,
    assertCapturedAccountCurrent?: () => void, publication?: ReadPublication): Promise<ProviderConnectionsCatalogSnapshotV1> {
    try {
        assertCapturedAccountCurrent?.();
        return await withAccount(scope, signal, context => {
            assertCapturedAccountCurrent?.(); return readProviderCatalogInContext(context, signal, publication);
        });
    } catch (error) { return failure(error, signal); }
}
export type ProviderCatalogWriteInput = Readonly<{ catalog: ProviderConnectionsCatalogV1; expectedRevision: number | 'absent'; sourceSettingsVersion?: number;
    savedSecretRevisions?: ProviderConnectionsRowMutationV1['savedSecretRevisions']; pendingResourceIds?: readonly string[] }>;
function providerCatalogCryptoAdmission(context: LazyActionAccountContext, material: AccountScopedContentCryptoMaterial | null): ProviderCatalogCryptoAdmission | null {
    if (!material) return null;
    if (material.type === 'contentRoot') return { credentialScopeKey: resolveAuthCredentialsScopeKey(context.credentials) };
    return { contentPublicKeyFingerprint: deriveAccountScopedCryptoMaterialSnapshot(context.credentials, context.serverId).contentPublicKeyFingerprint };
}
export function prepareProviderCatalogMutationInContext(context: LazyActionAccountContext, input: ProviderCatalogWriteInput,
    signal?: AbortSignal): Promise<ProviderConnectionsRowMutationV1> {
    return prepareProviderCatalogWrite(context, input, signal).then(prepared => prepared.mutation);
}
function prepareProviderCatalogWrite(context: LazyActionAccountContext, input: ProviderCatalogWriteInput, signal?: AbortSignal,
    retainPlainBindings = false) {
    return admit(context, 'fresh-authority', async (mode, material, writePolicy) => {
        const bindings = listProviderConnectionsCatalogSavedSecretRefsV1(input.catalog);
        const references = [...new Set(bindings.map(reference => reference.secretId))];
        const retained = retainPlainBindings && mode === 'plain' && typeof input.expectedRevision === 'number'
            ? getProviderCatalogSnapshot(context.accountLifetime.scope) : null;
        const previous = retained?.cryptoAdmission === null && retained.catalog.status === 'ready'
            && retained.catalog.revision === input.expectedRevision ? retained.catalog.catalog : null;
        const referencesToCapture = previous ? listNewProviderConnectionsSavedSecretRefsV1(previous, bindings) : references;
        const captures = await captureSavedSecretReferenceRevisionsInContext(context, { references: referencesToCapture, signal,
            savedSecretRevisions: input.savedSecretRevisions, pendingResourceIds: input.pendingResourceIds }).catch(error => {
                // The shared Saved Secret capture refuses before the Provider
                // row write. Preserve that domain failure through Action dispatch.
                if (error instanceof SavedSecretReferenceCaptureError) {
                    // The capture runs before the row write is sent, so neither refusal attempted an effect.
                    if (error.refusal.kind === 'home') throw createActionExecuteFailureError({
                        ...homeDomainActionFailureFromDomainFailure('secrets.shared.list', error.refusal.failure), effectAttempted: false });
                    const details = createSavedSecretProviderErrorV1(error.refusal.reason);
                    throw createActionExecuteFailureError({ ok: false, errorCode: details.code, error: details.code,
                        effectAttempted: false, details });
                }
                throw error;
            });
        context.assertCurrent();
        const mutation = ProviderConnectionsRowMutationV1Schema.parse({ expectedRevision: input.expectedRevision,
            content: sealProviderConnectionsContentV1({ mode, material, writePolicy, catalog: input.catalog, randomBytes: getRandomBytes }),
            referencedSavedSecretIds: references, savedSecretRevisions: captures.savedSecretRevisions,
            ...(input.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: input.sourceSettingsVersion }) });
        return { mutation, cryptoAdmission: providerCatalogCryptoAdmission(context, material) };
    });
}
export async function writeProviderCatalogInContext(context: LazyActionAccountContext, input: ProviderCatalogWriteInput,
    signal?: AbortSignal): Promise<ProviderCatalogMutationResponse> {
    const { mutation, cryptoAdmission } = await prepareProviderCatalogWrite(context, input, signal, true).catch((error: unknown) => {
        // Nothing was sent yet: a Home that does not answer is said as that, not as a mistake in the form.
        if (classifyAccountStorageReadFailure(error, signal) !== 'unreachable') throw error;
        throw createProviderErrorV1('provider_catalog_unavailable', { failureCause: {
            phase: 'providers.connections.save', errorClass: 'Error', errorCode: SERVER_UNREACHABLE_ERROR_CODE, httpStatus: null,
        } });
    });
    context.assertCurrent();
    const cacheScope = resolveProviderConnectionsConditionalScope(context);
    invalidateConditionalHttpCacheForScope(cacheScope);
    let response: Response;
    let issued = false;
    try {
        response = await context.request(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mutation), signal,
        }, { retry: 'none', onIssued: () => { issued = true; } });
    } catch (error) {
        const disposition = classifyHttpMutationRequestFailure({ error, issued, signal });
        if (disposition === 'not_dispatched') throw error;
        throw new ProviderCatalogOperationError(disposition, error);
    } finally { invalidateConditionalHttpCacheForScope(cacheScope); }
    const payload: unknown = await response.json().catch(() => null);
    if (response.status === 503 && payload && typeof payload === 'object'
        && 'error' in payload && (payload.error === 'database_transaction_conflict_exhausted'
            || payload.error === 'database_transaction_timeout')) {
        // Keep the server's transaction refusal; an intentional retry still uses catalog CAS.
        throw createProviderErrorV1('provider_catalog_unavailable', { failureCause: {
            phase: 'providers.connections.save', errorClass: 'Error', errorCode: payload.error, httpStatus: response.status,
        } });
    }
    const result = ProviderConnectionsRowMutationResponseV1Schema.safeParse(payload);
    if (!result.success) throw new ProviderCatalogOperationError(response.ok ? 'outcome_unknown' : `provider_catalog_http_${response.status}`);
    if (result.data.status === 'updated') {
        try {
            applyAcknowledgedProviderCatalog(context.accountLifetime.scope, input.catalog, result.data.revision,
                context.accountLifetime.isCurrent(), cryptoAdmission);
        } catch { /* Display publication cannot retract the durable row receipt. */ }
    } else if (result.data.status === 'conflict' && context.accountLifetime.isCurrent()) {
        const scope = context.accountLifetime.scope;
        if (getProviderCatalogSnapshot(scope)?.revision === input.expectedRevision) {
            try { beginProviderCatalogLoad(scope, true); }
            catch { /* Display invalidation cannot replace the Home's conflict. */ }
        }
    }
    return result.data;
}
export function writeProviderCatalog(scope: ServerAccountScope, input: ProviderCatalogWriteInput, signal?: AbortSignal): Promise<ProviderCatalogMutationResponse> {
    return withAccount(scope, signal, context => writeProviderCatalogAndPublishInContext(context, input, signal));
}
export async function writeProviderCatalogAndPublishInContext(context: LazyActionAccountContext, input: ProviderCatalogWriteInput,
    signal?: AbortSignal): Promise<ProviderCatalogMutationResponse> {
    const result = await writeProviderCatalogInContext(context, input, signal);
    if (result.status === 'updated') {
        try {
            const { retainAcknowledgedProviderCatalog } = await import('@/sync/engine/settings/providerCatalogEngine');
            if (context.accountLifetime.isCurrent()) retainAcknowledgedProviderCatalog(context.accountLifetime.scope);
        }
        catch { /* A projection failure cannot erase the durable row receipt. */ }
        // A schedule that holds one of these connections must not go on with it as it was.
        void import('@/sync/domains/workflows/renewTriggersAfterKeyChange')
            .then(({ renewTriggersAfterWorkflowSave }) => renewTriggersAfterWorkflowSave(context.accountLifetime.scope)).catch(() => undefined);
    }
    return result;
}
