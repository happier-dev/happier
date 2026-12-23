import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema, AcpCatalogRowMutationV1Schema,
    AcpCatalogRowMutationResponseV1Schema, AcpCatalogRecordV1Schema, openAcpCatalogContentV1, ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1, sealAcpCatalogContentV1,
    readFreshAcpCatalogSourceV1, listAcpCatalogSavedSecretRefsV1, rewriteAcpCatalogSavedSecretRefsV1,
    type AcpCatalogRecordV1, type AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { openAccountScopedStoredContentWithHistory, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { prepareAcpCatalogTransferV2, readAcpCatalogTransferSourceV2 } from '@happier-dev/protocol/acp/catalog/transferAcpCatalogV2';
import type { AcpCatalogCleanupV1 } from '@happier-dev/protocol/acp/catalog/catalogMutationsV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { readCurrentAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { ServerFetch } from '@/sync/http/client';
import { captureSavedSecretReferenceRevisionsInContext, type SavedSecretReferenceRevisionProof } from './apiSavedSecretCatalog';
import { sealAccountSettingsCleanup } from '@/sync/engine/settings/sealAccountSettingsCleanup';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import { normalizeAccountSettingsHistoryAfterTransfer } from '@/sync/engine/settings/accountSettingsHistoryRestore';
import { applyAcknowledgedAcpCatalog, getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';

export type AcpCatalogAccountContext = Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>;
export type AcpCatalogProjection = Readonly<{ catalog: AcpCatalogSnapshotV1;
    source?: Readonly<{ raw: Readonly<Record<string, unknown>>; version: number; mode: 'plain' | 'e2ee' }> }>;
type AcpCatalogReadPublication = Readonly<{
    onReady: (projection: AcpCatalogProjection, isAccountCurrent: () => boolean) => void;
}>;
type AcpCatalogWireMutationResponseV1 = ReturnType<typeof AcpCatalogRowMutationResponseV1Schema.parse>;
export type AcpCatalogRowMutationResponseV1 = Exclude<AcpCatalogWireMutationResponseV1, { status: 'updated' }>
    | (Extract<AcpCatalogWireMutationResponseV1, { status: 'updated' }> & Readonly<{ cleanup?: AcpCatalogCleanupV1 }>);
export class AcpCatalogOperationError extends Error {
    constructor(readonly code: string, readonly cause?: unknown) { super(code); this.name = 'AcpCatalogOperationError'; }
}
async function admit<T>(context: AcpCatalogAccountContext, usage: 'identity' | 'fresh-authority',
    operation: (mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, readPredecessorHistory?: ReadAccountScopedPredecessorHistory) => Promise<T>): Promise<T> {
    const { encryption } = await context.resolveAccountEncryption();
    const storage = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage });
    context.assertCurrent();
    return operation(storage.mode, storage.material, storage.writePolicy, storage.mode === 'e2ee' ? storage.readPredecessorHistory : undefined);
}
async function withAccount<T>(scope: ServerAccountScope, signal: AbortSignal | undefined,
    operation: (context: AcpCatalogAccountContext) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(scope.serverId, signal);
    try {
        if (context.accountId !== scope.accountId) throw new AcpCatalogOperationError('scope-retired');
        return await operation(context);
    } finally { context.dispose(); }
}
function failure(error: unknown, signal?: AbortSignal): AcpCatalogProjection {
    const reason = classifyAccountStorageReadFailure(error, signal);
    return { catalog: { status: 'unavailable', reason: reason === 'unreachable' && error instanceof AcpCatalogOperationError
        ? error.code : reason } };
}
const ACP_CATALOG_CACHE_NAMESPACE = 'acp-catalog-v1';

function resolveAcpCatalogConditionalScope(params: Readonly<{
    accountId?: string;
    serverId?: string | null;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
    request?: object;
}>): ResolvedHttpConditionalScope | null {
    const token = params.token ?? params.credentials?.token;
    const accountId = params.accountId;
    if (!token && !accountId) return null;
    return resolveHttpConditionalScope({
        namespace: ACP_CATALOG_CACHE_NAMESPACE,
        token,
        credentials: params.credentials,
        accountId,
        serverId: params.serverId,
        endpointUrl: params.endpointUrl,
        request: params.request,
    });
}

/** Captured row transport preserves absent versus tombstone for complete reference censuses. */
export async function readAcpCatalogRow(input: Readonly<{
    request: ServerFetch;
    assertCurrent: () => void;
    signal?: AbortSignal;
    accountId?: string;
    serverId?: string | null;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
}>) {
    input.assertCurrent();
    const scope = resolveAcpCatalogConditionalScope(input);
    if (!scope) {
        const response = await input.request(ACP_CATALOG_ROWS_ROUTE_V1, { method: 'GET', signal: input.signal }, { retry: 'none' });
        input.assertCurrent();
        if (!response.ok) throw new AcpCatalogOperationError(response.status === 401 ? 'unauthorized'
            : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable');
        const row = AcpCatalogRowReadResponseV1Schema.parse(await response.json());
        input.assertCurrent();
        return row;
    }
    const cacheKey = buildHttpConditionalCacheKey(scope, ACP_CATALOG_ROWS_ROUTE_V1);
    const row = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal, isRequestCurrent) => {
        const cached = readConditionalHttpCache<ReturnType<typeof AcpCatalogRowReadResponseV1Schema.parse>>(cacheKey);
        const response = await input.request(ACP_CATALOG_ROWS_ROUTE_V1, {
            method: 'GET',
            ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
            signal: sharedSignal,
        }, { retry: 'none' });
        if (response.status === 304) {
            if (cached) {
                const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                if (isRequestCurrent() && nextEtag !== cached.etag) {
                    writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                }
                return cached.value;
            }
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new AcpCatalogOperationError('unreachable');
        }
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                invalidateConditionalHttpCacheForScope(scope);
            } else if (isRequestCurrent() && response.status === 404) {
                writeConditionalHttpCache(scope, cacheKey, null);
            }
            throw new AcpCatalogOperationError(response.status === 401 ? 'unauthorized'
                : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable');
        }
        const parsed = AcpCatalogRowReadResponseV1Schema.parse(await response.json());
        if (isRequestCurrent()) {
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
        }
        return parsed;
    }, input.signal);
    input.assertCurrent();
    return row;
}
export function readAcpCatalogRowInContext(context: AcpCatalogAccountContext, signal?: AbortSignal) {
    return readAcpCatalogRow({
        request: context.request,
        assertCurrent: context.assertCurrent,
        signal,
        accountId: context.accountId,
        serverId: context.serverId,
        credentials: context.credentials,
        endpointUrl: context.endpointUrl,
    });
}
/** Reads never write: characterized predecessor data is a captured projection, not destination authority. */
export async function readAcpCatalogInContext(context: AcpCatalogAccountContext, signal?: AbortSignal,
    publication?: AcpCatalogReadPublication,
    inventoryReads?: Readonly<{
        settings: ReturnType<AcpCatalogAccountContext['readRawSettingsSnapshot']>;
        row?: ReturnType<typeof readAcpCatalogRowInContext>;
    }>): Promise<AcpCatalogProjection> {
    try {
        return await admit(context, 'identity', async (mode, material, _writePolicy, readPredecessorHistory) => {
            const row = await (inventoryReads?.row ?? readAcpCatalogRowInContext(context, signal));
            let catalog: AcpCatalogSnapshotV1;
            let capturedSource: AcpCatalogProjection['source'];
            if (row.status === 'present') {
                const opened = await openAccountScopedStoredContentWithHistory({ mode, content: row.content, readPredecessorHistory,
                    kind: ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1 },
                    predecessorHistory => openAcpCatalogContentV1({ mode, material, content: row.content, predecessorHistory }));
                context.assertCurrent();
                catalog = opened.status === 'opened' ? { status: 'ready', record: opened.record, revision: row.revision }
                    : { ...opened, revision: row.revision };
            } else if (row.status === 'absent') {
                // A passive projection: Sync has normally just admitted this document. Writes stay CAS-bound to its version.
                const baseline = await (inventoryReads?.settings ?? readCurrentAccountSettingsRawSnapshot({ serverId: context.serverId, accountId: context.accountId },
                    { credentials: context.credentials, request: context.request, signal, readBaseline: async () => {
                        const { encryption } = await context.resolveAccountEncryption();
                        const read = await readAccountSettingsBaseline({ credentials: context.credentials, encryption, accountMode: mode,
                            request: (path, init) => context.request(path, init, { retry: 'none' }) });
                        // `raw` is null only for an empty document; unreadable content throws.
                        return { raw: read.raw ?? {}, version: read.version };
                    } }));
                context.assertCurrent();
                const rawSettings = baseline.raw;
                capturedSource = { raw: rawSettings, version: baseline.version, mode };
                const source = readFreshAcpCatalogSourceV1(rawSettings);
                if (source.status === 'ready') catalog = { status: 'ready', record: source.record, revision: 'absent', source: 'fresh', sourceSettingsVersion: baseline.version };
                else {
                    const transfer = prepareAcpCatalogTransferV2({ rawSettings, sourceSettingsVersion: baseline.version });
                    catalog = transfer.status === 'ready' ? { status: 'ready', record: transfer.record, revision: 'absent', source: 'predecessor', sourceSettingsVersion: transfer.sourceSettingsVersion }
                        : transfer.status === 'partial' ? { status: 'partial', record: transfer.record, reason: transfer.reason,
                            diagnostics: transfer.diagnostics, revision: 'absent' }
                        : transfer.status === 'unavailable' ? transfer : source;
                }
            } else if (row.status === 'deleted') catalog = { status: 'ready', record: { v: 1, definitions: [] }, revision: row.revision };
            else catalog = { status: 'unavailable', reason: row.status };
            const { encryption } = await context.resolveAccountEncryption();
            const current = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage: 'identity' });
            context.assertCurrent();
            if (current.mode !== mode) return { catalog: { status: 'unavailable', reason: 'account-mode-mismatch' } };
            const projection = { catalog, ...(capturedSource ? { source: capturedSource } : {}) };
            if (publication && catalog.status === 'ready' && typeof catalog.revision === 'number') {
                publication.onReady(projection, context.accountLifetime.isCurrent);
            }
            return projection;
        });
    } catch (error) { return failure(error, signal); }
}
export async function readAcpCatalog(scope: ServerAccountScope, signal?: AbortSignal,
    publication?: AcpCatalogReadPublication): Promise<AcpCatalogProjection> {
    try { return await withAccount(scope, signal, context => readAcpCatalogInContext(context, signal, publication)); }
    catch (error) { return failure(error, signal); }
}
async function normalizeAcpCatalogHistoryInContext(context: AcpCatalogAccountContext, revision: number): Promise<AcpCatalogCleanupV1> {
    try {
        const { encryption } = await context.resolveAccountEncryption();
        const maintenance = await normalizeAccountSettingsHistoryAfterTransfer({ credentials: context.credentials, encryption,
            settingsScope: context.accountLifetime.scope,
            destinationAuthority: { activeTransferredRoots: ['acpCatalogSettingsV1'], activePrivateCatalogRevisions: { acp: revision } },
            requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent } });
        return maintenance.status === 'complete' ? { status: 'complete' } : { status: 'cleanup-pending', reason: 'history-incomplete' };
    } catch {
        return { status: 'cleanup-pending', reason: 'history-incomplete' };
    }
}
export type AcpCatalogRecordWriteInput = Readonly<{ record: AcpCatalogRecordV1; expectedRevision: number | 'absent'; sourceSettingsVersion?: number;
    savedSecretRevisions?: readonly SavedSecretReferenceRevisionProof[]; pendingResourceIds?: readonly string[] }>;
export function requireUpdatedAcpCatalogMutation(result: AcpCatalogRowMutationResponseV1): asserts result is Extract<AcpCatalogRowMutationResponseV1, { status: 'updated' }> {
    if (result.status !== 'updated') throw new AcpCatalogOperationError(result.status, result);
}
/** Only explicit mutations demand personal material; the original source and exact S2 ACK retain CAS custody. */
async function prepareAcpCatalogSourceForMutationInContext(context: AcpCatalogAccountContext,
    projection: AcpCatalogProjection,
    expectation: Readonly<{ expectedRevision?: number | 'absent'; sourceSettingsVersion?: number }>, signal?: AbortSignal,
): Promise<Readonly<{ projection: AcpCatalogProjection; references?: ReadonlyMap<string, string>; sourceSettingsVersion?: number }>> {
    const { catalog, source } = projection;
    if (catalog.status !== 'unavailable' || catalog.reason !== 'saved-secret-unavailable' || !source) return { projection };
    if (expectation.expectedRevision !== undefined && expectation.expectedRevision !== 'absent') throw new AcpCatalogOperationError('conflict');
    if ((expectation.expectedRevision === 'absent' || expectation.sourceSettingsVersion !== undefined)
        && expectation.sourceSettingsVersion !== source.version) {
        throw new AcpCatalogOperationError('settings-conflict');
    }
    const original = readAcpCatalogTransferSourceV2({ rawSettings: source.raw, sourceSettingsVersion: source.version });
    if (original.status !== 'ready' || original.references.length === 0) return { projection };
    const { importLegacySavedSecretsInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
    const imported = await importLegacySavedSecretsInContext(context, source.mode, context.accountLifetime.scope, undefined, source);
    context.assertCurrent();
    if (imported.status !== 'complete') throw new AcpCatalogOperationError(imported.reason === 'changed' ? 'settings-conflict' : 'saved-secret-unavailable', imported);
    if (imported.sourceSettingsVersion === undefined) throw new AcpCatalogOperationError('source-stale');
    const current = await readAcpCatalogInContext(context, signal);
    context.assertCurrent();
    if (current.catalog.status === 'ready' && current.catalog.revision !== 'absent') throw new AcpCatalogOperationError('conflict');
    if (current.source?.version !== imported.sourceSettingsVersion) throw new AcpCatalogOperationError('settings-conflict');
    const references = new Map<string, string>();
    for (const reference of imported.verifiedReferences ?? []) {
        if (reference.source.kind === 'personal-saved-secret') references.set(reference.source.secretId, reference.resourceRef);
    }
    return { projection: current, references, sourceSettingsVersion: imported.sourceSettingsVersion };
}
/** Pure preparation borrows the admitted Account and never activates or transfers a source. */
export function prepareAcpCatalogMutationInContext(context: AcpCatalogAccountContext, input: AcpCatalogRecordWriteInput,
    signal?: AbortSignal): Promise<ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>> {
    return admit(context, 'fresh-authority', async (mode, material, writePolicy) => {
        const { catalog, source } = await readAcpCatalogInContext(context, signal);
        context.assertCurrent();
        if (catalog.status !== 'ready') throw new AcpCatalogOperationError(catalog.status === 'loading' ? 'loading' : catalog.reason);
        if (catalog.revision !== input.expectedRevision) throw new AcpCatalogOperationError('conflict');
        if (input.expectedRevision === 'absent' && (catalog.revision !== 'absent'
            || catalog.sourceSettingsVersion !== input.sourceSettingsVersion || !source)) throw new AcpCatalogOperationError('settings-conflict');
        if (input.expectedRevision !== 'absent' && input.sourceSettingsVersion !== undefined) throw new AcpCatalogOperationError('invalid-stored-content');
        if (catalog.revision === 'absent' && catalog.source === 'predecessor'
            && !areAccountSettingsJsonValuesEqual(input.record, catalog.record)) throw new AcpCatalogOperationError('source-transfer-required');
        const references = listAcpCatalogSavedSecretRefsV1(input.record).map(reference => reference.secretId);
        const proofs = await captureSavedSecretReferenceRevisionsInContext(context, { references,
            savedSecretRevisions: input.savedSecretRevisions, pendingResourceIds: input.pendingResourceIds, signal });
        let settingsCleanup: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>['settingsCleanup'];
        if (catalog.revision === 'absent' && source && Object.hasOwn(source.raw, 'acpCatalogSettingsV1')) {
            const nextSettings = { ...source.raw };
            delete nextSettings.acpCatalogSettingsV1;
            settingsCleanup = sealAccountSettingsCleanup(mode, material, writePolicy, source.version, nextSettings);
        }
        const mutation = AcpCatalogRowMutationV1Schema.parse({ expectedRevision: input.expectedRevision, ...proofs,
            content: sealAcpCatalogContentV1({ mode, material, writePolicy, record: input.record, randomBytes: getRandomBytes }),
            ...(catalog.revision === 'absent' ? { source: catalog.source, sourceSettingsVersion: catalog.sourceSettingsVersion,
                ...(settingsCleanup ? { settingsCleanup } : {}) } : {}) });
        context.assertCurrent();
        return mutation;
    });
}
async function postAcpCatalogMutationInContext(context: AcpCatalogAccountContext,
    mutation: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>, record: AcpCatalogRecordV1, signal?: AbortSignal): Promise<AcpCatalogRowMutationResponseV1> {
    context.assertCurrent();
    const cacheScope = resolveAcpCatalogConditionalScope({
        accountId: context.accountId,
        serverId: context.serverId,
        credentials: context.credentials,
        endpointUrl: context.endpointUrl,
        request: context.request,
    });
    if (cacheScope) invalidateConditionalHttpCacheForScope(cacheScope);
    let response: Response;
    try {
        response = await context.request(ACP_CATALOG_ROWS_ROUTE_V1, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mutation), signal,
        }, { retry: 'none' });
    } catch (error) {
        throw new AcpCatalogOperationError(classifyHttpMutationRequestFailure({ error, issued: true, signal }), error);
    } finally {
        if (cacheScope) invalidateConditionalHttpCacheForScope(cacheScope);
    }
    const body: unknown = await response.json().catch(() => null);
    const rollback = readHomeDomainConfirmedRollbackV1(response.status, body);
    if (rollback) throw new AcpCatalogOperationError(rollback.code);
    const parsed = AcpCatalogRowMutationResponseV1Schema.safeParse(body);
    if (!parsed.success) throw new AcpCatalogOperationError(response.ok || response.status >= 500 ? 'outcome_unknown' : `acp_catalog_http_${response.status}`);
    if (parsed.data.status === 'updated') {
        try {
            applyAcknowledgedAcpCatalog(context.accountLifetime.scope, AcpCatalogRecordV1Schema.parse(record),
                parsed.data.revision, context.accountLifetime.isCurrent());
        } catch { /* Display publication cannot retract the durable row receipt. */ }
        if (!mutation.settingsCleanup) return parsed.data;
        const cleanup = await normalizeAcpCatalogHistoryInContext(context, parsed.data.revision);
        return { ...parsed.data, cleanup };
    }
    return parsed.data;
}
export async function writeAcpCatalogRecordInContext(context: AcpCatalogAccountContext, input: AcpCatalogRecordWriteInput,
    signal?: AbortSignal): Promise<AcpCatalogRowMutationResponseV1> {
    if (input.expectedRevision === 'absent') {
        const prepared = await prepareAcpCatalogSourceForMutationInContext(context, await readAcpCatalogInContext(context, signal), input, signal);
        const { catalog } = prepared.projection;
        if (prepared.references) {
            input = { ...input, record: rewriteAcpCatalogSavedSecretRefsV1(input.record, prepared.references),
                sourceSettingsVersion: prepared.sourceSettingsVersion };
        }
        if (catalog.status === 'ready' && catalog.revision === 'absent' && catalog.source === 'predecessor') {
            if (catalog.sourceSettingsVersion !== input.sourceSettingsVersion) throw new AcpCatalogOperationError('settings-conflict');
            const exact = await prepareAcpCatalogMutationInContext(context, { record: catalog.record, expectedRevision: 'absent',
                sourceSettingsVersion: catalog.sourceSettingsVersion }, signal);
            const transferred = await postAcpCatalogMutationInContext(context, exact, catalog.record, signal);
            if (transferred.status !== 'updated') return transferred;
            if (areAccountSettingsJsonValuesEqual(input.record, catalog.record)) return transferred;
            try {
                context.assertCurrent();
                const delta = await prepareAcpCatalogMutationInContext(context, { ...input, expectedRevision: transferred.revision,
                    sourceSettingsVersion: undefined }, signal);
                return await postAcpCatalogMutationInContext(context, delta, input.record, signal);
            } catch (error) {
                if ((error instanceof AcpCatalogOperationError && error.code === 'scope-retired')
                    || (error instanceof Error && 'code' in error && error.code === 'action_account_scope_changed')) {
                    throw new AcpCatalogOperationError('scope-retired', { revision: transferred.revision, reason: 'scope-retired' });
                }
                throw error;
            }
        }
    }
    return postAcpCatalogMutationInContext(context, await prepareAcpCatalogMutationInContext(context, input, signal), input.record, signal);
}
export async function writeAcpCatalogRecordAndPublishInContext(context: AcpCatalogAccountContext, input: AcpCatalogRecordWriteInput,
    signal?: AbortSignal): Promise<AcpCatalogRowMutationResponseV1> {
    const result = await writeAcpCatalogRecordInContext(context, input, signal);
    if (result.status === 'updated') {
        try {
            const { retainAcknowledgedAcpCatalog, invalidateAcpCatalogAfterAcknowledgedMutation } =
                await import('@/sync/engine/settings/acpCatalogEngine');
            const scope = context.accountLifetime.scope;
            if (context.accountLifetime.isCurrent()) {
                const catalog = getAcpCatalogSnapshot(scope)?.catalog;
                if (catalog?.status === 'ready' && typeof catalog.revision === 'number' && catalog.revision >= result.revision) {
                    retainAcknowledgedAcpCatalog(scope);
                } else {
                    fireAndForget(invalidateAcpCatalogAfterAcknowledgedMutation(scope, context.assertAccountCurrent),
                        { tag: 'acpCatalog.afterAcknowledgedMutation' });
                }
            }
        } catch { /* A failed projection refresh cannot retract the durable row receipt. */ }
    }
    return result;
}
export function writeAcpCatalogRecord(scope: ServerAccountScope, input: AcpCatalogRecordWriteInput,
    signal?: AbortSignal): Promise<AcpCatalogRowMutationResponseV1> {
    return withAccount(scope, signal, context => writeAcpCatalogRecordAndPublishInContext(context, input, signal));
}
/** Existing ACP Action mutations retain their semantic callback and replace only its persistence owner. */
export async function updateAcpCatalogInContext(context: AcpCatalogAccountContext,
    input: Readonly<{ mutate: (current: unknown) => unknown; signal?: AbortSignal;
        expectedRevision?: AcpCatalogRecordWriteInput['expectedRevision']; sourceSettingsVersion?: number }>): Promise<Readonly<{
            revision: number; cleanup?: AcpCatalogCleanupV1;
        }> | undefined> {
    if (input.sourceSettingsVersion !== undefined && input.expectedRevision !== 'absent') throw new AcpCatalogOperationError('invalid-stored-content');
    const prepared = await prepareAcpCatalogSourceForMutationInContext(context, await readAcpCatalogInContext(context, input.signal), input, input.signal);
    const { catalog } = prepared.projection;
    if (catalog.status !== 'ready') throw new AcpCatalogOperationError(catalog.status === 'loading' ? 'loading' : catalog.reason);
    if (input.expectedRevision !== undefined && input.expectedRevision !== catalog.revision) {
        throw new AcpCatalogOperationError('conflict', { status: 'conflict', revision: catalog.revision });
    }
    if (input.expectedRevision === 'absent' && (catalog.revision !== 'absent'
        || (prepared.references ? prepared.sourceSettingsVersion : input.sourceSettingsVersion) !== catalog.sourceSettingsVersion)) throw new AcpCatalogOperationError('settings-conflict');
    const current = { v: 2, backends: catalog.record.definitions };
    const next = input.mutate(current);
    if (next === current) return;
    if (!next || typeof next !== 'object' || Array.isArray(next) || Reflect.get(next, 'v') !== 2) throw new AcpCatalogOperationError('invalid-stored-content');
    const record = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: Reflect.get(next, 'backends') });
    const result = await writeAcpCatalogRecordAndPublishInContext(context, { record, expectedRevision: catalog.revision,
        ...(catalog.revision === 'absent' ? { sourceSettingsVersion: catalog.sourceSettingsVersion } : {}) }, input.signal);
    requireUpdatedAcpCatalogMutation(result);
    return { revision: result.revision, ...(result.cleanup ? { cleanup: result.cleanup } : {}) };
}
