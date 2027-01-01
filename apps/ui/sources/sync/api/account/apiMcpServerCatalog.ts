import { McpServerCatalogRowMutationResponseV1AnswerSchema } from '@happier-dev/protocol/mcp/servers/catalogSchemasV1';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { homeDomainReadResponseError } from '@/sync/api/home/homeDomainHttpFailure';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    lendHttpConditionalTransportScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import {
    MCP_SERVER_CATALOG_ROWS_ROUTE_V1,
    McpServerCatalogRowReadResponseV1Schema,
    McpServerCatalogRowMutationV1Schema,
    sealMcpServerCatalogContentV1,
    listMcpServerCatalogSavedSecretRefsV1,
    type McpServerCatalogV1,
    type McpServerCatalogRowMutationV1,
    type McpServerCatalogRowMutationResponseV1,
    type McpServerCatalogRowReadResponseV1,
} from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { loadMcpServerCatalogV1, commitMcpServerCatalogMutationV1,
    type McpServerCatalogSnapshotV1, type McpServerCatalogMutationV1,
    type McpServerCatalogMutationResponseV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy, ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readAccountSettingsBaseline } from '@/sync/engine/settings/accountSettingsBaseline';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import { captureSavedSecretReferenceRevisionsInContext } from './apiSavedSecretCatalog';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { applyAcknowledgedMcpServerCatalog } from '@/sync/store/settings/mcpServerCatalogSnapshot';

export type McpServerCatalogAccountContext = Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>;

export class McpServerCatalogOperationError extends Error {
    constructor(readonly code: string, readonly cause?: unknown) {
        super(code);
        this.name = 'McpServerCatalogOperationError';
    }
}

const MCP_SERVER_CATALOG_CACHE_NAMESPACE = 'mcp-server-catalog-v1';

function resolveMcpServerCatalogConditionalScope(params: Readonly<{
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
        namespace: MCP_SERVER_CATALOG_CACHE_NAMESPACE,
        token,
        credentials: params.credentials,
        accountId,
        serverId: params.serverId,
        endpointUrl: params.endpointUrl,
        request: params.request,
    });
}

const mcpServerCatalogRowReadResponseV1Answer = answerReader(McpServerCatalogRowReadResponseV1Schema);
/** Transport-only inventory read: conversion and secret census must not activate a source. */
export async function fetchMcpServerCatalogRowV1(input: Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    signal?: AbortSignal;
    assertCurrent?: () => void;
    accountId?: string;
    serverId?: string | null;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
}>): Promise<McpServerCatalogRowReadResponseV1> {
    input.assertCurrent?.();
    const scope = resolveMcpServerCatalogConditionalScope(input);
    if (!scope) {
        const response = await input.request(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { method: 'GET', signal: input.signal });
        input.assertCurrent?.();
        if (!response.ok) throw new McpServerCatalogOperationError(response.status === 401 ? 'unauthorized'
            : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable',
            await homeDomainReadResponseError(response, 'MCP catalog migration census is unavailable'));
        const result = mcpServerCatalogRowReadResponseV1Answer.parse(await response.json());
        input.assertCurrent?.();
        return result;
    }
    const cacheKey = buildHttpConditionalCacheKey(scope, MCP_SERVER_CATALOG_ROWS_ROUTE_V1);
    const result = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal, isRequestCurrent) => {
        const cached = readConditionalHttpCache<McpServerCatalogRowReadResponseV1>(cacheKey);
        const response = await input.request(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, {
            method: 'GET',
            ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
            signal: sharedSignal,
        });
        if (response.status === 304) {
            if (cached) {
                const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                if (isRequestCurrent() && nextEtag !== cached.etag) {
                    writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                }
                return cached.value;
            }
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new McpServerCatalogOperationError('unreachable');
        }
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                invalidateConditionalHttpCacheForScope(scope);
            } else if (isRequestCurrent() && response.status === 404) {
                writeConditionalHttpCache(scope, cacheKey, null);
            }
            throw new McpServerCatalogOperationError(response.status === 401 ? 'unauthorized'
                : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable',
                await homeDomainReadResponseError(response, 'MCP catalog migration census is unavailable'));
        }
        const parsed = mcpServerCatalogRowReadResponseV1Answer.parse(await response.json());
        if (isRequestCurrent()) {
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
        }
        return parsed;
    }, input.signal);
    input.assertCurrent?.();
    return result;
}

/** Borrow the caller's exact Account lifetime, without importing or cleaning retained Settings. */
export function readMcpServerCatalogRowInContext(context: McpServerCatalogAccountContext,
    signal?: AbortSignal): Promise<McpServerCatalogRowReadResponseV1> {
    return fetchMcpServerCatalogRowV1({
        signal,
        assertCurrent: context.assertCurrent,
        accountId: context.accountId,
        serverId: context.serverId,
        credentials: context.credentials,
        endpointUrl: context.endpointUrl,
        request: lendHttpConditionalTransportScope(
            (path: string, init?: RequestInit) => context.request(path, init, { retry: 'none' }),
            context.request,
        ),
    });
}

async function admit<T>(context: McpServerCatalogAccountContext, usage: 'identity' | 'fresh-authority',
    operation: (mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null, writePolicy: AdmittedAccountWritePolicy, readPredecessorHistory?: ReadAccountScopedPredecessorHistory) => Promise<T>): Promise<T> {
    const { encryption } = await context.resolveAccountEncryption();
    const storage = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage });
    context.assertCurrent();
    return operation(storage.mode, storage.material, storage.writePolicy, storage.mode === 'e2ee' ? storage.readPredecessorHistory : undefined);
}

async function withAccount<T>(scope: ServerAccountScope, signal: AbortSignal | undefined,
    operation: (context: McpServerCatalogAccountContext) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(scope.serverId, signal);
    try {
        if (context.accountId !== scope.accountId) throw new McpServerCatalogOperationError('scope-retired');
        return await operation(context);
    } finally { context.dispose(); }
}

export function classifyMcpServerCatalogReadFailure(error: unknown, signal?: AbortSignal):
    Extract<McpServerCatalogSnapshotV1, { status: 'unavailable' }> {
    const reason = classifyAccountStorageReadFailure(error, signal);
    return { status: 'unavailable', reason: reason === 'failed' && error instanceof McpServerCatalogOperationError
        && error.code === 'invalid-reference' ? error.code : reason };
}

async function checkMcpServerCatalogAccountMode(context: McpServerCatalogAccountContext, mode: 'plain' | 'e2ee',
    snapshot: McpServerCatalogSnapshotV1): Promise<McpServerCatalogSnapshotV1> {
    const { encryption } = await context.resolveAccountEncryption();
    const current = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request, serverId: context.serverId, usage: 'identity' });
    context.assertCurrent();
    return current.mode === mode ? snapshot : { status: 'unavailable', reason: 'account-mode-mismatch' };
}

type ReadPublication = Readonly<{
    onReady?: (snapshot: McpServerCatalogSnapshotV1, isAccountCurrent: () => boolean) => void;
    hasPendingCleanup?: () => boolean;
}>;

export async function readMcpServerCatalogInContext(context: McpServerCatalogAccountContext, signal?: AbortSignal,
    publication?: ReadPublication): Promise<McpServerCatalogSnapshotV1> {
    try {
        return await admit(context, 'identity', async (mode, material, _writePolicy, readPredecessorHistory) => {
            const snapshot = await checkMcpServerCatalogAccountMode(context, mode, await loadMcpServerCatalogV1({
                mode, material, readPredecessorHistory, signal, readRow: () => readMcpServerCatalogRowInContext(context, signal),
            }));
            if (snapshot.status === 'ready') publication?.onReady?.(snapshot, context.accountLifetime.isCurrent);
            return snapshot;
        });
    } catch (error) { return classifyMcpServerCatalogReadFailure(error, signal); }
}

export async function readMcpServerCatalog(scope: ServerAccountScope, signal?: AbortSignal,
    assertCapturedAccountCurrent?: () => void, publication?: ReadPublication): Promise<McpServerCatalogSnapshotV1> {
    try {
        assertCapturedAccountCurrent?.();
        return await withAccount(scope, signal, context => {
            assertCapturedAccountCurrent?.();
            return readMcpServerCatalogInContext(context, signal, publication);
        });
    } catch (error) { return classifyMcpServerCatalogReadFailure(error, signal); }
}

export type McpServerCatalogWriteInput = Readonly<{
    catalog: McpServerCatalogV1; expectedRevision: number | 'absent'; sourceSettingsVersion?: number;
    expectedMode?: 'plain' | 'e2ee'; savedSecretRevisions?: McpServerCatalogRowMutationV1['savedSecretRevisions'];
    pendingResourceIds?: readonly string[];
    /** The catalog an authored change starts from; only references it already held may stay unresolved. */
    previousCatalog?: McpServerCatalogV1;
}>;

/** Composite resource transactions use this same crypto/reference producer, without a separate write. */
export function prepareMcpServerCatalogMutationInContext(context: McpServerCatalogAccountContext,
    input: McpServerCatalogWriteInput, signal?: AbortSignal): Promise<McpServerCatalogRowMutationV1> {
    return admit(context, 'fresh-authority', async (mode, material, writePolicy) => {
        if (input.expectedMode !== undefined && input.expectedMode !== mode) throw new McpServerCatalogOperationError('account-mode-mismatch');
        const catalog = input.catalog;
        const references = [...new Set(listMcpServerCatalogSavedSecretRefsV1(catalog).map(reference => reference.secretId))];
        const held = input.previousCatalog
            && new Set(listMcpServerCatalogSavedSecretRefsV1(input.previousCatalog).map(reference => reference.secretId));
        const transferring = input.expectedRevision === 'absent' && input.sourceSettingsVersion !== undefined;
        const carried = new Set(references.filter(reference =>
            parseSavedSecretRefV1(reference).kind === 'personal' && (transferring || held?.has(reference))));
        const captured = await captureSavedSecretReferenceRevisionsInContext(context, {
            references: references.filter(reference => !carried.has(reference)),
            savedSecretRevisions: input.savedSecretRevisions, pendingResourceIds: input.pendingResourceIds, signal,
        });
        const proofs = { ...captured, referencedSavedSecretIds: [...captured.referencedSavedSecretIds, ...carried] };
        context.assertCurrent();
        return McpServerCatalogRowMutationV1Schema.parse({ expectedRevision: input.expectedRevision,
            content: sealMcpServerCatalogContentV1({ catalog, mode, material, writePolicy, randomBytes: getRandomBytes }),
            ...(input.sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion: input.sourceSettingsVersion }), ...proofs });
    });
}

export async function writeMcpServerCatalogInContext(context: McpServerCatalogAccountContext,
    input: McpServerCatalogWriteInput, signal?: AbortSignal): Promise<McpServerCatalogRowMutationResponseV1> {
    const mutation = await prepareMcpServerCatalogMutationInContext(context, input, signal);
    context.assertCurrent();
    const cacheScope = resolveMcpServerCatalogConditionalScope({
        accountId: context.accountId,
        serverId: context.serverId,
        credentials: context.credentials,
        endpointUrl: context.endpointUrl,
        request: context.request,
    });
    if (cacheScope) invalidateConditionalHttpCacheForScope(cacheScope);
    let response: Response;
    try {
        response = await context.request(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { method: 'POST', signal,
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mutation) }, { retry: 'none' });
    } catch (error) { throw new McpServerCatalogOperationError(classifyHttpMutationRequestFailure({ error, issued: true, signal }), error); }
    finally { if (cacheScope) invalidateConditionalHttpCacheForScope(cacheScope); }
    const parsed = McpServerCatalogRowMutationResponseV1AnswerSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new McpServerCatalogOperationError(response.ok ? 'outcome_unknown' : `mcp_catalog_http_${response.status}`);
    if (parsed.data.status === 'updated') {
        try { applyAcknowledgedMcpServerCatalog(context.accountLifetime.scope, input.catalog,
            parsed.data.revision, context.accountLifetime.isCurrent()); }
        catch { /* Display publication cannot retract the durable row receipt. */ }
    }
    return parsed.data;
}

export async function writeMcpServerCatalogAndPublishInContext(context: McpServerCatalogAccountContext,
    input: McpServerCatalogWriteInput, signal?: AbortSignal): Promise<McpServerCatalogRowMutationResponseV1> {
    const result = await writeMcpServerCatalogInContext(context, input, signal);
    if (result.status === 'updated') {
        try {
            const { retainAcknowledgedMcpServerCatalog } = await import('@/sync/engine/settings/mcpServerCatalogEngine');
            if (context.accountLifetime.isCurrent()) retainAcknowledgedMcpServerCatalog(context.accountLifetime.scope);
        } catch { /* Display publication cannot erase the durable authoring receipt. */ }
    }
    return result;
}

export function writeMcpServerCatalog(scope: ServerAccountScope, input: McpServerCatalogWriteInput,
    signal?: AbortSignal): Promise<McpServerCatalogRowMutationResponseV1> {
    return withAccount(scope, signal, context => writeMcpServerCatalogAndPublishInContext(context, input, signal));
}

export function requireUpdatedMcpServerCatalogMutation(result: McpServerCatalogRowMutationResponseV1):
    asserts result is Extract<McpServerCatalogRowMutationResponseV1, { status: 'updated' }> {
    if (result.status !== 'updated') throw new McpServerCatalogOperationError(result.status, result);
}

export async function mutateMcpServerCatalogInContext(context: McpServerCatalogAccountContext,
    input: Readonly<{ expectedRevision: number | 'absent'; change: McpServerCatalogMutationV1; pluginItemIds?: readonly string[];
        capturedSnapshot?: McpServerCatalogSnapshotV1 }>,
    signal?: AbortSignal): Promise<McpServerCatalogMutationResponseV1> {
    const captured = input.capturedSnapshot;
    const canReuseCaptured = captured?.status === 'ready' && captured.authority === 'active'
        && captured.revision !== 'absent' && captured.revision === input.expectedRevision;
    let snapshot: McpServerCatalogSnapshotV1;
    let sourceSettingsVersion: number | undefined;
    if (canReuseCaptured) {
        snapshot = captured;
    } else {
        snapshot = await readMcpServerCatalogInContext(context, signal);
        if (snapshot.status === 'ready' && snapshot.revision === 'absent' && input.expectedRevision === 'absent') {
            const { encryption } = await context.resolveAccountEncryption();
            const mode = await context.resolveAccountMode(signal);
            sourceSettingsVersion = (await readAccountSettingsBaseline({ credentials: context.credentials,
                encryption, accountMode: mode, request: (path, init) => context.request(path, { ...init, signal }, { retry: 'none' }) })).version;
            context.assertCurrent();
        }
    }
    if (snapshot.status !== 'ready' || snapshot.authority !== 'active'
        || (snapshot.revision === 'absent' && sourceSettingsVersion === undefined)) {
        throw new McpServerCatalogOperationError(snapshot.status === 'unavailable' ? snapshot.reason : 'authority-not-confirmed');
    }
    if (snapshot.revision !== input.expectedRevision) return { status: 'conflict', revision: snapshot.revision === 'absent' ? -1 : snapshot.revision };
    return commitMcpServerCatalogMutationV1({ catalog: snapshot.catalog, revision: snapshot.revision, change: input.change,
        ctx: { nowMs: Date.now(), newId: randomUUID, pluginItemIds: input.pluginItemIds },
        scope: { serverId: context.serverId, accountId: context.accountId },
        writeCatalog: value => writeMcpServerCatalogAndPublishInContext(context, {
            ...value, previousCatalog: snapshot.catalog, ...(value.expectedRevision === 'absent' ? { sourceSettingsVersion } : {}),
        }, signal) });
}
