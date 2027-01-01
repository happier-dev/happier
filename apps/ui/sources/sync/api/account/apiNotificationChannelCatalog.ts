import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { homeDomainReadResponseError } from '@/sync/api/home/homeDomainHttpFailure';
import {
    buildHttpConditionalCacheKey,
    invalidateConditionalHttpCacheForScope,
    lendHttpConditionalTransportScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { NotificationChannelCatalogReadResponseV1Schema, NOTIFICATION_CHANNELS_ROUTE_V1,
    NotificationChannelCatalogRecordV1Schema, NotificationChannelCatalogMutationV1Schema,
    sealNotificationChannelCatalogContentV1, listNotificationChannelSavedSecretRefsV1,
    type NotificationChannelCatalogReadResponseV1, type NotificationChannelCatalogRecordV1,
    NotificationChannelCatalogMutationResponseV1Schema,
    type NotificationChannelCatalogMutationV1, type NotificationChannelCatalogSnapshotV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { admitProfileAccount, type ProfileAccountContext } from './apiProfileCatalog';
import { captureSavedSecretReferenceRevisionsInContext, type SavedSecretReferenceRevisionProof } from './apiSavedSecretCatalog';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { loadNotificationChannelCatalogV1 } from '@happier-dev/protocol/account/settings/notificationChannelCatalogV1';
import { classifyAccountStorageReadFailure, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { applyAcknowledgedNotificationChannelCatalog } from '@/sync/store/settings/notificationChannelCatalogSnapshot';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import type { NotificationChannelCatalogProjection } from '@/sync/store/settings/notificationChannelCatalogSnapshot';

const notificationChannelCatalogAnswer = answerReader(NotificationChannelCatalogReadResponseV1Schema);

const NOTIFICATION_CHANNELS_CACHE_NAMESPACE = 'notification-channels-v1';

export type NotificationChannelCatalogAccountContext = Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext').captureLazyActionAccountContext>>;
/** Conversion and finite Actions borrow the initiating captured transport, never an ambient Home. */
export type NotificationChannelCatalogReadContext = Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    isCurrent: () => boolean;
    accountId?: string;
    serverId?: string | null;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
}>;
export class NotificationChannelCatalogOperationError extends Error {
    constructor(readonly code: string, readonly cause?: unknown) { super(code); this.name = 'NotificationChannelCatalogOperationError'; }
}
function requireCurrent(context: NotificationChannelCatalogReadContext): void {
    if (!context.isCurrent()) throw new NotificationChannelCatalogOperationError('scope-retired');
}
function resolveNotificationChannelConditionalScope(params: Readonly<{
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
        namespace: NOTIFICATION_CHANNELS_CACHE_NAMESPACE,
        token,
        credentials: params.credentials,
        accountId,
        serverId: params.serverId,
        endpointUrl: params.endpointUrl,
        request: params.request,
    });
}
export function invalidateNotificationChannelCatalogConditionalCache(params: Readonly<{
    accountId?: string;
    serverId?: string | null;
    token?: string;
    credentials?: AuthCredentials;
    endpointUrl?: string | null;
    request?: object;
}>): void {
    const scope = resolveNotificationChannelConditionalScope(params);
    if (scope) invalidateConditionalHttpCacheForScope(scope);
}
function toNotificationChannelReadContext(
    context: Pick<NotificationChannelCatalogAccountContext, 'request' | 'accountLifetime' | 'accountId' | 'serverId' | 'credentials' | 'endpointUrl'>,
): NotificationChannelCatalogReadContext {
    return {
        request: lendHttpConditionalTransportScope(
            (path: string, init?: RequestInit) => context.request(path, init, { retry: 'none' }),
            context.request,
        ),
        isCurrent: context.accountLifetime.isCurrent,
        accountId: context.accountId,
        serverId: context.serverId,
        credentials: context.credentials,
        endpointUrl: context.endpointUrl,
    };
}
export async function readNotificationChannelCatalogRowInContext(context: NotificationChannelCatalogReadContext,
    signal?: AbortSignal): Promise<NotificationChannelCatalogReadResponseV1> {
    signal?.throwIfAborted();
    requireCurrent(context);
    const scope = resolveNotificationChannelConditionalScope(context);
    if (!scope) {
        const response = await context.request(NOTIFICATION_CHANNELS_ROUTE_V1, { method: 'GET', signal });
        requireCurrent(context);
        if (!response.ok) throw new NotificationChannelCatalogOperationError(response.status === 401 ? 'unauthorized'
            : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable',
            await homeDomainReadResponseError(response, 'Notification channel migration census is unavailable'));
        const row = notificationChannelCatalogAnswer.safeParse(await response.json());
        requireCurrent(context);
        signal?.throwIfAborted();
        if (!row.success) throw new NotificationChannelCatalogOperationError('invalid-stored-content', row.error);
        return row.data;
    }
    const cacheKey = buildHttpConditionalCacheKey(scope, NOTIFICATION_CHANNELS_ROUTE_V1);
    const data = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal, isRequestCurrent) => {
        const cached = readConditionalHttpCache<NotificationChannelCatalogReadResponseV1>(cacheKey);
        const response = await context.request(NOTIFICATION_CHANNELS_ROUTE_V1, {
            method: 'GET',
            ...(cached ? { headers: { 'If-None-Match': cached.etag } } : {}),
            signal: sharedSignal,
        });
        if (response.status === 304 && cached) {
            return cached.value;
        }
        if (!response.ok) {
            if (isRequestCurrent() && (response.status === 401 || response.status === 403 || response.status === 404)) {
                writeConditionalHttpCache(scope, cacheKey, null);
            }
            throw new NotificationChannelCatalogOperationError(response.status === 401 ? 'unauthorized'
                : response.status === 403 ? 'forbidden' : response.status === 404 ? 'unsupported' : 'unreachable',
                await homeDomainReadResponseError(response, 'Notification channel migration census is unavailable'));
        }
        const row = notificationChannelCatalogAnswer.safeParse(await response.json());
        if (!row.success) throw new NotificationChannelCatalogOperationError('invalid-stored-content', row.error);
        const etag = response.headers?.get?.('etag')?.trim();
        if (isRequestCurrent()) writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: row.data } : null);
        return row.data;
    }, signal);
    requireCurrent(context);
    signal?.throwIfAborted();
    return data;
}
export async function withNotificationChannelAccount<T>(scope: ServerAccountScope, signal: AbortSignal | undefined,
    operation: (context: NotificationChannelCatalogAccountContext) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureLazyActionAccountContext(scope.serverId, signal);
    try {
        if (context.accountId !== scope.accountId) throw new NotificationChannelCatalogOperationError('scope-retired');
        return await operation(context);
    } finally { context.dispose(); }
}
export function readNotificationChannelCatalogRow(scope: ServerAccountScope,
    signal?: AbortSignal): Promise<NotificationChannelCatalogReadResponseV1> {
    return withNotificationChannelAccount(scope, signal, context => readNotificationChannelCatalogRowInContext(
        toNotificationChannelReadContext(context), signal));
}

/** The outer resource transaction owns the write; this producer only prepares its row packet. */
export function prepareNotificationChannelCatalogMutationInContext(context: ProfileAccountContext, input: Readonly<{
    record: NotificationChannelCatalogRecordV1;
    expectedRevision: number | 'absent';
    sourceSettingsVersion?: number;
    expectedMode?: 'plain' | 'e2ee';
    savedSecretRevisions?: readonly SavedSecretReferenceRevisionProof[];
    pendingResourceIds?: readonly string[];
    settingsMutation?: NotificationChannelCatalogMutationV1['settingsMutation'];
}>, signal?: AbortSignal): Promise<NotificationChannelCatalogMutationV1> {
    return admitProfileAccount(context, async (captured, mode, material, writePolicy) => {
        signal?.throwIfAborted();
        if (input.expectedMode !== undefined && input.expectedMode !== mode) {
            throw new NotificationChannelCatalogOperationError('account-mode-mismatch');
        }
        const record = NotificationChannelCatalogRecordV1Schema.parse(input.record);
        const proofs = await captureSavedSecretReferenceRevisionsInContext(captured, {
            references: listNotificationChannelSavedSecretRefsV1(record), savedSecretRevisions: input.savedSecretRevisions,
            pendingResourceIds: input.pendingResourceIds, signal,
        });
        signal?.throwIfAborted();
        captured.assertCurrent();
        const sourceSettingsVersion = input.expectedRevision === 'absent'
            ? input.sourceSettingsVersion ?? input.settingsMutation?.expectedSettingsVersion ?? (await context.readRawSettingsSnapshot()).version
            : input.sourceSettingsVersion;
        captured.assertCurrent();
        return NotificationChannelCatalogMutationV1Schema.parse({ expectedRevision: input.expectedRevision,
            content: sealNotificationChannelCatalogContentV1({ record, mode, material, writePolicy, randomBytes: getRandomBytes }),
            ...(sourceSettingsVersion === undefined ? {} : { sourceSettingsVersion }),
            ...(input.settingsMutation === undefined ? {} : { settingsMutation: input.settingsMutation }),
            savedSecretRevisions: proofs.referencedSavedSecretIds.map((resourceRef, index) => ({ resourceRef,
                revision: proofs.savedSecretRevisions[index]!.expectedRevision })),
        });
    });
}

export type NotificationChannelCatalogMutationResponse = ReturnType<typeof NotificationChannelCatalogMutationResponseV1Schema.parse>;
export type NotificationChannelCatalogWriteInput = Parameters<typeof prepareNotificationChannelCatalogMutationInContext>[1];
export async function writeNotificationChannelCatalogInContext(context: NotificationChannelCatalogAccountContext,
    input: NotificationChannelCatalogWriteInput, signal?: AbortSignal): Promise<NotificationChannelCatalogMutationResponse> {
    const mutation = await prepareNotificationChannelCatalogMutationInContext(context, input, signal);
    context.assertCurrent();
    const invalidate = () => invalidateNotificationChannelCatalogConditionalCache({
        accountId: context.accountId,
        serverId: context.serverId,
        credentials: context.credentials,
        endpointUrl: context.endpointUrl,
        request: context.request,
    });
    invalidate();
    let response: Response;
    try { response = await context.request(NOTIFICATION_CHANNELS_ROUTE_V1, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mutation), signal }, { retry: 'none' }); }
    catch (error) {
        invalidate();
        throw new NotificationChannelCatalogOperationError(classifyHttpMutationRequestFailure({ error, issued: true, signal }), error);
    }
    invalidate();
    const receipt = NotificationChannelCatalogMutationResponseV1Schema.safeParse(await response.json().catch(() => null));
    if (!receipt.success) throw new NotificationChannelCatalogOperationError(response.ok ? 'outcome_unknown'
        : response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : 'unreachable');
    if (receipt.data.status === 'updated') {
        try { applyAcknowledgedNotificationChannelCatalog(context.accountLifetime.scope, input.record.channels,
            receipt.data.revision, context.accountLifetime.isCurrent()); }
        catch { /* Display publication cannot retract the durable row receipt. */ }
    }
    return receipt.data;
}
export function requireUpdatedNotificationChannelCatalog(receipt: NotificationChannelCatalogMutationResponse):
    asserts receipt is Extract<NotificationChannelCatalogMutationResponse, { status: 'updated' }> {
    if (receipt.status !== 'updated') throw new NotificationChannelCatalogOperationError(receipt.status, receipt);
}
function catalogFailure(error: unknown, signal?: AbortSignal): NotificationChannelCatalogSnapshotV1 {
    return { status: 'unavailable', reason: classifyAccountStorageReadFailure(error, signal) };
}
type NotificationChannelCatalogReadPublication = Readonly<{
    onReady?: (projection: NotificationChannelCatalogProjection, isAccountCurrent: () => boolean) => void;
}>;

export async function readNotificationChannelCatalogProjectionInContext(context: NotificationChannelCatalogAccountContext,
    signal?: AbortSignal, publication?: NotificationChannelCatalogReadPublication): Promise<NotificationChannelCatalogProjection> {
    try {
        return await admitProfileAccount(context, async (_context, mode, material, _writePolicy, readPredecessorHistory) => {
            const catalog = await loadNotificationChannelCatalogV1({ mode, material, readPredecessorHistory, signal,
                readRow: () => readNotificationChannelCatalogRowInContext(toNotificationChannelReadContext(context), signal),
            });
            const { encryption } = await context.resolveAccountEncryption();
            const current = await resolveAccountScopedStorageContext(context.credentials, {
                encryption, request: context.request, serverId: context.serverId, usage: 'identity',
            });
            context.assertCurrent();
            const projection: NotificationChannelCatalogProjection = {
                catalog: current.mode === mode ? catalog : { status: 'unavailable', reason: 'account-mode-mismatch' },
                rawSettings: {}, sourceSettingsVersion: 0,
            };
            publication?.onReady?.(projection, context.accountLifetime.isCurrent);
            return projection;
        });
    } catch (error) {
        return { catalog: catalogFailure(error, signal), rawSettings: {}, sourceSettingsVersion: 0 };
    }
}
export async function readNotificationChannelCatalogProjection(scope: ServerAccountScope, signal?: AbortSignal,
    assertCapturedAccountCurrent?: () => void, publication?: NotificationChannelCatalogReadPublication): Promise<NotificationChannelCatalogProjection> {
    try {
        assertCapturedAccountCurrent?.();
        return await withNotificationChannelAccount(scope, signal, context => {
            assertCapturedAccountCurrent?.();
            return readNotificationChannelCatalogProjectionInContext(context, signal, publication);
        });
    } catch (error) { return { catalog: catalogFailure(error, signal), rawSettings: {}, sourceSettingsVersion: 0 }; }
}
export async function publishAcknowledgedNotificationChannelCatalog(context: NotificationChannelCatalogAccountContext): Promise<void> {
    try {
        const { retainAcknowledgedNotificationChannelCatalog } = await import('@/sync/engine/settings/notificationChannelCatalogEngine');
        if (context.accountLifetime.isCurrent()) retainAcknowledgedNotificationChannelCatalog(context.accountLifetime.scope);
    } catch { /* Display publication cannot erase the durable receipt for this Account. */ }
}
