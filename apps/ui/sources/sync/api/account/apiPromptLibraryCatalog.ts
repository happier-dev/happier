import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import { loadPromptLibraryCatalogV1, readPromptLibraryCatalogRecordV1, type PromptLibraryCatalogSnapshotV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { applyRoleOverrideMutationV1, type RoleOverrideMutationV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema, PromptLibraryRowMutationV1Schema,
    PromptLibraryRowMutationResponseV1Schema, PromptLibraryRowReadResponseV1Schema, sealPromptLibraryContentV1,
    PromptLibraryRowsInitializationV1Schema, PromptLibraryRowsInitializationResponseV1Schema,
    type PromptLibraryCatalogKeyV1, type PromptLibraryRecordV1, type PromptLibraryRowsInitializationResponseV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy, ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { readCurrentAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { applyPromptLibraryCatalogAcknowledgedRecord, type PromptLibraryCatalogProjection } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readCatalogStackSkillHeaders } from './readCatalogStackSkillHeaders';
import { captureSavedSecretReferenceRevisionsInContext } from './apiSavedSecretCatalog';
import { listSavedSecretReferenceCatalogRefsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createScopedResolutionSingleFlight, type ScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

const promptRowsListAnswer = answerReader(PromptLibraryRowsListResponseV1Schema);
const promptRowReadAnswer = answerReader(PromptLibraryRowReadResponseV1Schema);
const promptRowMutationAnswer = answerReader(PromptLibraryRowMutationResponseV1Schema);
const promptRowsInitializationAnswer = answerReader(PromptLibraryRowsInitializationResponseV1Schema);

export type PromptLibraryAccountContext = Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>;
export type PromptLibraryRowMutationResponseV1 = ReturnType<typeof PromptLibraryRowMutationResponseV1Schema.parse>;
const catalogReads = createScopedResolutionSingleFlight<ReturnType<typeof PromptLibraryRowsListResponseV1Schema.parse>>();
// Coalesce before Account admission can stagger sibling reads. Authority
// stays with this exact captured context; neutral wire sharing remains separate.
const catalogAcquisitions = createScopedResolutionSingleFlight<PromptLibraryCatalogProjection>();
const rowReads = createScopedResolutionSingleFlight<ReturnType<typeof PromptLibraryRowReadResponseV1Schema.parse>>();
export class PromptLibraryRowOperationError extends Error {
    constructor(readonly code: string, readonly cause?: unknown) { super(code); this.name = 'PromptLibraryRowOperationError'; }
}
export function requireUpdatedPromptLibraryMutation(result: PromptLibraryRowMutationResponseV1): asserts result is Extract<PromptLibraryRowMutationResponseV1, { status: 'updated' }> {
    if (result.status !== 'updated') throw new PromptLibraryRowOperationError(result.status, result);
}
async function admit<T>(context: PromptLibraryAccountContext, usage: 'identity' | 'fresh-authority',
    operation: (mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, readPredecessorHistory?: ReadAccountScopedPredecessorHistory) => Promise<T>): Promise<T> {
    const { encryption } = await context.resolveAccountEncryption();
    const storage = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage });
    context.assertCurrent();
    return operation(storage.mode, storage.material, storage.writePolicy, storage.mode === 'e2ee' ? storage.readPredecessorHistory : undefined);
}
async function withAccount<T>(scope: ServerAccountScope, signal: AbortSignal | undefined,
    operation: (context: PromptLibraryAccountContext) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(scope.serverId, signal);
    try {
        if (context.accountId !== scope.accountId) throw new PromptLibraryRowOperationError('scope-retired');
        return await operation(context);
    } finally { context.dispose(); }
}
function failure(error: unknown, signal?: AbortSignal): PromptLibraryCatalogSnapshotV1 {
    return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
}
const PROMPT_LIBRARY_CACHE_NAMESPACE = 'prompt-library-v1';

function resolvePromptLibraryConditionalScope(context: PromptLibraryAccountContext) {
    return resolveHttpConditionalScope({
        namespace: PROMPT_LIBRARY_CACHE_NAMESPACE,
        token: context.credentials.token,
        credentials: context.credentials,
        accountId: context.accountId,
        serverId: context.serverId,
        endpointUrl: context.endpointUrl,
        request: context.readTransport ?? context.request,
    });
}

function readCatalogResource<T>(context: PromptLibraryAccountContext, path: string, parse: (value: unknown) => T,
    reads: ScopedResolutionSingleFlight<T>, signal?: AbortSignal): Promise<T> {
    return withActionAccountRequestSignal(context, signal, async signal => {
        context.assertCurrent();
        throwIfAborted(signal);
        const scope = resolvePromptLibraryConditionalScope(context);
        const cacheKey = buildHttpConditionalCacheKey(scope, path);
        const runRequest = async (
            sharedSignal: AbortSignal | undefined,
            canWriteCache: () => boolean,
            send: (init: RequestInit, consume: (response: Response) => Promise<T>) => Promise<T>,
        ): Promise<T> => {
            const cached = readConditionalHttpCache<T>(cacheKey);
            const consume = async (response: Response): Promise<T> => {
                if (response.status === 304) {
                    if (cached) {
                        const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                        if (canWriteCache() && nextEtag !== cached.etag) {
                            writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                        }
                        return cached.value;
                    }
                    deleteConditionalHttpCacheEntry(cacheKey);
                    throw new PromptLibraryRowOperationError('unreachable');
                }
                if (!response.ok) {
                    if (response.status === 401 || response.status === 403) {
                        invalidateConditionalHttpCacheForScope(scope);
                    } else if (canWriteCache() && response.status === 404) {
                        writeConditionalHttpCache(scope, cacheKey, null);
                    }
                    throw new PromptLibraryRowOperationError(response.status === 401 ? 'unauthorized'
                        : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable');
                }
                const next = parse(await response.json());
                if (canWriteCache()) {
                    const etag = response.headers?.get?.('etag')?.trim();
                    writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: next } : null);
                }
                return next;
            };
            const init: RequestInit = {
                method: 'GET',
                ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
                signal: sharedSignal,
            };
            return await send(init, consume);
        };
        const transport = context.readTransport;
        const binding = transport?.key;
        const parsed = transport && binding
            ? await reads.run(path, sharedSignal => runCoalescedConditionalHttpRequest(
                cacheKey,
                (coalescedSignal, isRequestCurrent) => runRequest(
                    coalescedSignal,
                    isRequestCurrent,
                    (init, consume) => transport.read(path, init, { retry: 'none' }, consume),
                ),
                sharedSignal,
            ), { scope: transport.scope ? [transport.scope, binding] : binding, signal })
            : await runCoalescedConditionalHttpRequest(cacheKey, (sharedSignal, isRequestCurrent) => runRequest(
                sharedSignal,
                isRequestCurrent,
                async (init, consume) => consume(await context.request(path, init, { retry: 'none' })),
            ), signal);
        throwIfAborted(signal);
        context.assertCurrent();
        return parsed;
    });
}
function readRows(context: PromptLibraryAccountContext, signal?: AbortSignal, keys?: readonly PromptLibraryCatalogKeyV1[]) {
    const path = keys ? `${PROMPT_LIBRARY_ROWS_ROUTE_V1}?keys=${encodeURIComponent(keys.join(','))}` : PROMPT_LIBRARY_ROWS_ROUTE_V1;
    return readCatalogResource(context, path, promptRowsListAnswer.parse, catalogReads, signal);
}
async function readPromptLibraryRetainedSource(context: PromptLibraryAccountContext, mode: 'plain' | 'e2ee', signal?: AbortSignal) {
    const source = await readCurrentAccountSettingsRawSnapshot(context.accountLifetime.scope, {
        credentials: context.credentials, request: context.request, signal,
        readBaseline: async () => {
            const { encryption } = await context.resolveAccountEncryption();
            const baseline = await readAccountSettingsBaseline({ credentials: context.credentials, encryption, accountMode: mode,
                request: (path, init) => context.request(path, { ...init, signal }, { retry: 'none' }) });
            return { raw: baseline.raw ?? {}, version: baseline.version };
        },
    });
    context.assertCurrent();
    return source;
}
async function acquirePromptLibraryCatalog(context: PromptLibraryAccountContext, signal?: AbortSignal): Promise<PromptLibraryCatalogProjection> {
    try {
        return await admit(context, 'identity', async (mode, material, _writePolicy, readPredecessorHistory) => {
            let source: Awaited<ReturnType<typeof readPromptLibraryRetainedSource>> | undefined;
            const catalog = await loadPromptLibraryCatalogV1({ mode, material, readPredecessorHistory, signal, readRows: () => readRows(context, signal),
                maintainSource: false, deferEmptyInitialization: true,
                skillMigration: {
                    writeRecord: input => writePromptLibraryRecordInContext(context, input, signal),
                    readArtifactHeaders: refs => readCatalogStackSkillHeaders(context, refs, signal),
                },
                transfer: {
                    readSourceSnapshot: async () => {
                        source = await readPromptLibraryRetainedSource(context, mode, signal);
                        return source;
                    },
                    initializeRecords: input => initializePromptLibraryRecordsInContext(context, input, signal),
                },
            });
            const { encryption } = await context.resolveAccountEncryption();
            const current = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage: 'identity' });
            context.assertCurrent();
            return {
                catalog: current.mode === mode ? catalog : { status: 'unavailable', reason: 'account-mode-mismatch' },
                rawSettings: source?.raw ?? {},
                sourceSettingsVersion: source?.version ?? 0,
            };
        });
    } catch (error) { return { catalog: failure(error, signal), rawSettings: {}, sourceSettingsVersion: 0 }; }
}
export function readPromptLibraryCatalogProjectionInContext(context: PromptLibraryAccountContext, signal?: AbortSignal): Promise<PromptLibraryCatalogProjection> {
    return withActionAccountRequestSignal(context, signal, async signal => {
        context.assertCurrent();
        throwIfAborted(signal);
        const transport = context.readTransport;
        const projection = await catalogAcquisitions.run(PROMPT_LIBRARY_ROWS_ROUTE_V1,
            sharedSignal => acquirePromptLibraryCatalog(context, sharedSignal), {
                scope: transport ? [context, transport.key] : context, signal,
            });
        throwIfAborted(signal);
        context.assertCurrent();
        return projection;
    }).catch((error: unknown) => {
        let cause = error;
        // A Home that refuses the sign-in ends this Account's reads; say that, not the cancellation it causes.
        try { context.assertCurrent(); } catch (retired) { cause = retired; }
        return { catalog: failure(cause, signal), rawSettings: {}, sourceSettingsVersion: 0 };
    });
}
export async function readPromptLibraryCatalogProjection(scope: ServerAccountScope, signal?: AbortSignal,
    assertCapturedAccountCurrent?: () => void,
    onRead?: (projection: PromptLibraryCatalogProjection, isAccountCurrent: () => boolean) => void): Promise<PromptLibraryCatalogProjection> {
    try {
        assertCapturedAccountCurrent?.();
        return await withAccount(scope, signal, async context => {
            assertCapturedAccountCurrent?.();
            const projection = await readPromptLibraryCatalogProjectionInContext(context, signal);
            if (!signal?.aborted) onRead?.(projection, context.accountLifetime.isCurrent);
            return projection;
        });
    }
    catch (error) { return { catalog: failure(error, signal), rawSettings: {}, sourceSettingsVersion: 0 }; }
}

export type PromptLibraryRecordWriteInput = Readonly<{ record: PromptLibraryRecordV1; expectedRevision: number | 'absent'; sourceSettingsVersion?: number;
    savedSecretRevisions?: readonly Readonly<{resourceId:string;expectedRevision:number}>[];pendingResourceIds?:readonly string[] }>;
/** Raw destination read for reference census; it never activates or cleans retained sources. */
export async function readPromptLibraryRowInContext(context: PromptLibraryAccountContext, key: PromptLibraryCatalogKeyV1,
    signal?: AbortSignal) {
    return readCatalogResource(context, `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${encodeURIComponent(key)}`,
        promptRowReadAnswer.parse, rowReads, signal);
}

type PromptLibraryCatalogRowsReadOptions = Readonly<{ signal?: AbortSignal; activateMissing?: true }>;
type PromptLibraryCatalogRowsRead = Readonly<{
    projection: PromptLibraryCatalogProjection; isAccountCurrent: () => boolean;
}> | null;

/** Read only demanded active rows, with the same Account admission and envelope decoder as the catalog. */
export function readPromptLibraryCatalogRowsProjectionInContext(context: PromptLibraryAccountContext, keys: readonly PromptLibraryCatalogKeyV1[],
    options?: PromptLibraryCatalogRowsReadOptions): Promise<PromptLibraryCatalogRowsRead> {
    const { signal, activateMissing } = options ?? {};
    return admit(context, 'identity', async (mode, material, _writePolicy, readPredecessorHistory) => {
        let absent = false;
        let source: Awaited<ReturnType<typeof readPromptLibraryRetainedSource>> | undefined;
        const requestedKeys = [...new Set(keys)].sort();
        const catalog = await loadPromptLibraryCatalogV1({
            mode, material, readPredecessorHistory, signal,
            ...(activateMissing ? { transferKeys: requestedKeys, deferEmptyInitialization: true, transfer: {
                readSourceSnapshot: async () => {
                    source = await readPromptLibraryRetainedSource(context, mode, signal);
                    return source;
                },
                initializeRecords: input => initializePromptLibraryRecordsInContext(context, input, signal),
            } } : {}),
            readRows: async () => {
                if (requestedKeys.length > 1) {
                    const result = await readRows(context, signal, requestedKeys);
                    if (result.status === 'listed') {
                        const rows = result.rows.filter(row => requestedKeys.includes(row.key));
                        const foundKeys = new Set(rows.map(row => row.key));
                        absent = requestedKeys.some(key => !foundKeys.has(key));
                        return { ...result, rows };
                    }
                    return result;
                }
                const [key] = requestedKeys;
                if (key === undefined) return { status: 'listed', rows: [] };
                const row = await readPromptLibraryRowInContext(context, key, signal);
                if (row.status === 'absent') {
                    absent = true;
                    return { status: 'listed', rows: [] };
                }
                if (row.status !== 'present' && row.status !== 'deleted') return row;
                return { status: 'listed', rows: [{ key, revision: row.revision, content: row.status === 'present' ? row.content : null }] };
            },
        });
        const { encryption } = await context.resolveAccountEncryption();
        const current = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage: 'identity' });
        context.assertCurrent();
        const projection: PromptLibraryCatalogProjection = { catalog: current.mode === mode ? catalog
            : { status: 'unavailable', reason: 'account-mode-mismatch' },
            rawSettings: source?.raw ?? {}, sourceSettingsVersion: source?.version ?? 0 };
        // The mixed catalog wake hands absent rows back to its full owner.
        return absent && !activateMissing && current.mode === mode ? null : { projection, isAccountCurrent: context.accountLifetime.isCurrent };
    }).catch(error => ({ projection: { catalog: failure(error, signal), rawSettings: {}, sourceSettingsVersion: 0 }, isAccountCurrent: () => true }));
}

export async function readPromptLibraryCatalogRowsProjection(scope: ServerAccountScope, keys: readonly PromptLibraryCatalogKeyV1[],
    options?: PromptLibraryCatalogRowsReadOptions): Promise<PromptLibraryCatalogRowsRead> {
    try {
        return await withAccount(scope, options?.signal, context => readPromptLibraryCatalogRowsProjectionInContext(context, keys, options));
    } catch (error) { return { projection: { catalog: failure(error, options?.signal), rawSettings: {}, sourceSettingsVersion: 0 }, isAccountCurrent: () => true }; }
}

/** One admitted Account's sealed row content and saved-secret reference proofs. */
async function sealPromptLibraryRecordInAdmission(context: PromptLibraryAccountContext, mode: 'plain' | 'e2ee',
    material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, input: Pick<PromptLibraryRecordWriteInput, 'record' | 'savedSecretRevisions' | 'pendingResourceIds'>,
    signal?: AbortSignal) {
    const references=input.record.key==='registry-sources'?listSavedSecretReferenceCatalogRefsV1({profileRecords:[],registrySources:input.record.value}).map(ref=>ref.secretId):[];
    const proofs=references.length?await captureSavedSecretReferenceRevisionsInContext(context,{references:references.filter(ref=>parseSavedSecretRefV1(ref).kind==='shared_resource'),
        savedSecretRevisions:input.savedSecretRevisions,pendingResourceIds:input.pendingResourceIds,signal}):null;
    return { content: sealPromptLibraryContentV1({ mode, material, writePolicy, record: input.record, randomBytes: getRandomBytes }),
        ...(proofs?{referencedSavedSecretIds:references,savedSecretRevisions:proofs.savedSecretRevisions}:{}) };
}
/** Preparation is shared by the sole row writer and atomic credential promotion. */
export function preparePromptLibraryRecordMutationInContext(context: PromptLibraryAccountContext, input: PromptLibraryRecordWriteInput, signal?:AbortSignal) {
    return admit(context, 'fresh-authority', async (mode, material, writePolicy) => {
        if (input.expectedRevision === 'absent' && input.sourceSettingsVersion === undefined) throw new PromptLibraryRowOperationError('source-currentness-unavailable');
        const mutation = PromptLibraryRowMutationV1Schema.parse({ expectedRevision: input.expectedRevision,
            ...await sealPromptLibraryRecordInAdmission(context, mode, material, writePolicy, input, signal),
            ...(input.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: input.sourceSettingsVersion }) });
        context.assertCurrent();
        return mutation;
    });
}
/** A subsequent read must not join a pre-write request, even when the issued mutation's response is lost. */
function invalidatePromptLibraryReads(context: PromptLibraryAccountContext): void {
    invalidateConditionalHttpCacheForScope(resolvePromptLibraryConditionalScope(context));
    catalogAcquisitions.invalidate(context);
    const transport = context.readTransport;
    if (transport) {
        const scope = transport.scope ? [transport.scope, transport.key] : transport.key;
        catalogReads.invalidate(scope);
        rowReads.invalidate(scope);
    }
}
/**
 * First activation writes every absent row in one Account write: one admission (encryption currentness),
 * one request and one change publication instead of one of each per row.
 */
async function initializePromptLibraryRecordsInContext(context: PromptLibraryAccountContext,
    input: Readonly<{ records: readonly PromptLibraryRecordV1[]; sourceSettingsVersion: number }>,
    signal?: AbortSignal): Promise<PromptLibraryRowsInitializationResponseV1> {
    const body = await admit(context, 'fresh-authority', async (mode, material, writePolicy) => {
        const rows = [];
        for (const record of input.records) rows.push({ key: record.key, ...await sealPromptLibraryRecordInAdmission(context, mode, material, writePolicy, { record }, signal) });
        const initialization = PromptLibraryRowsInitializationV1Schema.parse({ sourceSettingsVersion: input.sourceSettingsVersion, rows });
        context.assertCurrent();
        return initialization;
    });
    invalidatePromptLibraryReads(context);
    let response: Response;
    try {
        response = await context.request(PROMPT_LIBRARY_ROWS_ROUTE_V1, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
        }, { retry: 'none' });
    } catch (error) {
        throw new PromptLibraryRowOperationError(classifyHttpMutationRequestFailure({ error, issued: true, signal }), error);
    } finally { invalidatePromptLibraryReads(context); }
    const parsed = promptRowsInitializationAnswer.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new PromptLibraryRowOperationError(response.ok ? 'outcome_unknown' : `prompt_library_row_http_${response.status}`);
    return parsed.data;
}
/** Every screen/Action uses the same captured Account CAS; ambiguity is never replayed blindly. */
export function writePromptLibraryRecordInContext(context: PromptLibraryAccountContext, input: PromptLibraryRecordWriteInput,
    signal?: AbortSignal): Promise<PromptLibraryRowMutationResponseV1> {
    return (async () => {
        let mutation: Awaited<ReturnType<typeof preparePromptLibraryRecordMutationInContext>>;
        try {
            mutation = await preparePromptLibraryRecordMutationInContext(context, input, signal);
            context.assertCurrent();
        } catch (error) {
            if (error instanceof PromptLibraryRowOperationError) throw error;
            const classified = failure(error, signal);
            // No row mutation was issued. Keep known preparation refusals in
            // the same typed boundary used to retain earlier effect receipts.
            if (classified.status === 'unavailable' && classified.reason !== 'unreachable' && classified.reason !== 'failed')
                throw new PromptLibraryRowOperationError(classified.reason, error);
            throw error;
        }
        invalidatePromptLibraryReads(context);
        let response: Response;
        try {
            response = await context.request(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${encodeURIComponent(input.record.key)}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mutation), signal,
            }, { retry: 'none' });
        } catch (error) {
            throw new PromptLibraryRowOperationError(classifyHttpMutationRequestFailure({ error, issued: true, signal }), error);
        } finally { invalidatePromptLibraryReads(context); }
        const parsed = promptRowMutationAnswer.safeParse(await response.json().catch(() => null));
        if (!parsed.success) throw new PromptLibraryRowOperationError(response.ok ? 'outcome_unknown' : `prompt_library_row_http_${response.status}`);
        return parsed.data;
    })();
}
export function writePromptLibraryRecord(scope: ServerAccountScope, input: PromptLibraryRecordWriteInput,
    signal?: AbortSignal): Promise<PromptLibraryRowMutationResponseV1> {
    return withAccount(scope, signal, context => writePromptLibraryRecordAndPublishInContext(context, input, signal));
}
/** Authoring Actions borrow their admitted Account and the same post-receipt publication owner. */
export async function writePromptLibraryRecordAndPublishInContext(context: PromptLibraryAccountContext,
    input: PromptLibraryRecordWriteInput, signal?: AbortSignal): Promise<PromptLibraryRowMutationResponseV1> {
    const { invalidatePromptLibraryCatalogAfterAcknowledgedMutation, retainAcknowledgedPromptLibraryCatalog } =
        await import('@/sync/engine/settings/promptLibraryCatalogEngine');
    const result = await writePromptLibraryRecordInContext(context, input, signal);
    if (result.status === 'updated' || result.status === 'conflict') {
        try {
            context.assertAccountCurrent();
            const scope = { serverId: context.serverId, accountId: context.accountId };
            if (result.status === 'updated') {
                applyPromptLibraryCatalogAcknowledgedRecord(scope, input.record, result.revision, true);
                retainAcknowledgedPromptLibraryCatalog(scope, input.record.key);
            } else {
                fireAndForget(invalidatePromptLibraryCatalogAfterAcknowledgedMutation(scope, context.assertAccountCurrent),
                    { tag: 'promptLibraryCatalog.afterAcknowledgedMutation' });
            }
        }
        catch { /* Projection failure cannot erase the received CAS outcome. */ }
    }
    return result;
}

/** Role Actions use the same closed semantic operation and sole row CAS as library authoring. */
export async function mutatePromptLibraryRoleOverrideInContext(context: PromptLibraryAccountContext,
    mutation: RoleOverrideMutationV1, signal?: AbortSignal): Promise<void> {
    const projection = await readPromptLibraryCatalogProjectionInContext(context, signal);
    const read = readPromptLibraryCatalogRecordV1({ catalog: projection.catalog, key: 'role-overrides', rawSettings: projection.rawSettings });
    if (read.status !== 'ready' || read.record.key !== 'role-overrides') throw new PromptLibraryRowOperationError(
        read.status === 'unavailable' ? read.reason : 'invalid-stored-content');
    const result = await writePromptLibraryRecordAndPublishInContext(context, {
        record: { key: 'role-overrides', value: { v: 1, ...applyRoleOverrideMutationV1({ overrides: read.record.value.overrides }, mutation) } },
        expectedRevision: read.revision,
        ...(read.authority === 'inactive' ? { sourceSettingsVersion: projection.sourceSettingsVersion } : {}),
    }, signal);
    requireUpdatedPromptLibraryMutation(result);
}
export function mutatePromptLibraryRoleOverride(scope: ServerAccountScope, mutation: RoleOverrideMutationV1,
    signal?: AbortSignal): Promise<void> {
    return withAccount(scope, signal, context => mutatePromptLibraryRoleOverrideInContext(context, mutation, signal));
}
