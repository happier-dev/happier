import { getActionSpec } from '@happier-dev/protocol/actions';
import { buildReviewCommentPlainMutationTransportInputV1, type ReviewCommentResourceCryptoV1 } from '@happier-dev/protocol/reviews/comments/content';
import { buildReviewCommentPublicationTransportRequestV1, openReviewCommentPublicationTransportResponseV1, type ReviewCommentPublicationCryptoContextV1 } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import { executeReviewCommentTransportV1, type ReviewCommentTransportRequestV1 } from '@happier-dev/protocol/reviews/comments/transport';
import { clearRecoverySelectedResealHistory, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { admitAccountWritePolicy, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ReviewCommentActionIdV1, ReviewCommentBulkTransitionRequestV1, ReviewCommentClaimPublicationDispatchRequestV1 } from '@happier-dev/protocol/reviews/comments/actions';
import type { ReviewCommentAttachEvidenceRequestV1, ReviewCommentCreateRequestV1, ReviewCommentEditRequestV1, ReviewCommentRedactRequestV1, ReviewCommentReplyRequestV1, ReviewCommentSetDispositionRequestV1, ReviewCommentTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';

import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { fetchAccountEncryptionIdentity, type AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { readReviewJsonResponse } from '@/sync/api/reviews/readReviewJsonResponse';
import { AccountStorageCurrentnessUnavailableError, resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { parseToken } from '@/utils/auth/parseToken';

export type ReviewCommentUiActionExecutor = (
    actionId: ReviewCommentActionIdV1,
    input: unknown,
    options?: Readonly<{ signal?: AbortSignal }>,
) => Promise<unknown>;

export type CreateReviewCommentsHttpActionExecutorParams = Readonly<{
    request?: ServerFetch;
    readTransport?: CapturedServerReadTransport;
    accountId?: string;
    serverId?: string | null;
    credentials?: AuthCredentials;
    /**
     * Explicit principal cache partition isolating conditional GET entries across
     * distinct review-comment principals (e.g. user vs agent/workflow/api_token).
     * Pass `null` when dynamic per-request authorization/principal headers prevent safe caching.
     */
    principalScope?: string | null;
    openedReviewId?: string;
    resolveEventStorageContext?: (usage: AccountEncryptionReadUsage, signal?: AbortSignal) => Promise<ReviewCommentEventStorageContext>;
    randomBytes?: (length: number) => Uint8Array;
    resolveReviewResourceContext?: (reviewId: string, signal?: AbortSignal) => Promise<Readonly<{
        accountId: string; resource: ReviewCommentResourceCryptoV1;
    }>>;
}>;

export type ReviewCommentEventStorageContext = Readonly<{ writePolicy: AdmittedAccountWritePolicy }> & (
    | Readonly<{ accountId: string; mode: 'plain' }>
    | Readonly<{ accountId: string; mode: 'e2ee'; material?: AccountScopedContentCryptoMaterial;
        readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>; }>
);

export async function resolveReviewCommentEventStorageContext(accountId: string, credentials: AuthCredentials,
    options: Parameters<typeof resolveAccountScopedStorageContext>[1]): Promise<ReviewCommentEventStorageContext> {
    try {
        if (options.usage === 'fresh-authority') {
            const currentness = await fetchAccountEncryptionIdentity(credentials, options);
            return { accountId, mode: currentness.mode, writePolicy: admitAccountWritePolicy({
                mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null,
            }) };
        }
        return { accountId, ...await resolveAccountScopedStorageContext(credentials, options) };
    } catch (cause) {
        options.signal?.throwIfAborted();
        const code = options.usage === 'fresh-authority' && isAccountModeDowngradeUnverifiedError(cause)
            ? 'review_comment_encryption_mode_mismatch'
            : cause instanceof AccountStorageCurrentnessUnavailableError && cause.reason === 'encryption-material-unavailable'
                ? 'review_comment_encryption_material_unavailable' : null;
        if (!code) throw cause;
        throw Object.assign(new Error(code, { cause }), { code });
    }
}

function appendQueryValue(query: URLSearchParams, key: string, value: unknown): void {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
        for (const item of value) {
            appendQueryValue(query, key, item);
        }
        return;
    }
    query.append(key, String(value));
}

function withJsonBody(body: unknown): RequestInit {
    return {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    };
}

function withoutField<TObject extends object, TKey extends keyof TObject>(
    input: TObject,
    key: TKey,
): Omit<TObject, TKey> {
    const { [key]: _omitted, ...rest } = input;
    return rest;
}

const REVIEW_COMMENTS_HTTP_CACHE_NAMESPACE = 'reviews-comments-v1';
let reviewCommentConditionalInvalidationEpoch = 0;

type ReviewCommentConditionalCacheParams = Readonly<{
    accountId?: string;
    serverId?: string | null;
    credentials?: AuthCredentials;
    principalScope?: string | null;
    request?: object;
    readTransport?: CapturedServerReadTransport;
}>;

function withIfNoneMatchHeader(headers: HeadersInit | undefined, etag: string): HeadersInit {
    if (headers instanceof Headers) {
        const next = new Headers(headers);
        next.set('If-None-Match', etag);
        return next;
    }
    if (Array.isArray(headers)) {
        return [...headers, ['If-None-Match', etag]];
    }
    return { ...(headers ?? {}), 'If-None-Match': etag };
}

function resolveReviewCommentConditionalScope(
    params: ReviewCommentConditionalCacheParams,
): Readonly<{ scope: ResolvedHttpConditionalScope; principalKey: string; transportKey: string }> | null {
    if (params.principalScope === null) return null;
    // CapturedServerReadTransport omits `sharedReadKey` when per-request `prepareRequest`
    // authorization/principal headers are active; fail closed unless an explicit principalScope is supplied.
    if (params.readTransport && params.readTransport.sharedReadKey === undefined && params.principalScope === undefined) {
        return null;
    }
    const token = params.credentials?.token;
    const accountId = params.accountId ?? (token ? parseToken(token) : undefined);
    if (!accountId && !token) return null;
    const scope = resolveHttpConditionalScope({
        namespace: REVIEW_COMMENTS_HTTP_CACHE_NAMESPACE,
        token,
        credentials: params.credentials,
        accountId,
        serverId: params.serverId ?? params.readTransport?.serverId,
        request: params.readTransport ?? params.request,
    });
    const principalKey = params.principalScope ?? 'principal:user';
    const transportKey = params.readTransport?.sharedReadKey ?? params.readTransport?.key ?? '';
    return { scope, principalKey, transportKey };
}

function invalidateReviewCommentConditionalCache(params: ReviewCommentConditionalCacheParams): void {
    reviewCommentConditionalInvalidationEpoch += 1;
    const token = params.credentials?.token;
    const accountId = params.accountId ?? (token ? parseToken(token) : undefined);
    if (accountId || token) {
        invalidateConditionalHttpCacheForScope(resolveHttpConditionalScope({
            namespace: REVIEW_COMMENTS_HTTP_CACHE_NAMESPACE,
            token,
            credentials: params.credentials,
            accountId,
            serverId: params.serverId ?? params.readTransport?.serverId,
            request: params.readTransport ?? params.request,
        }));
    }
    if (params.readTransport) {
        reviewCommentReads.invalidate(params.readTransport.scope ?? params.readTransport.key);
    }
}

async function requestReviewCommentJson(
    request: ServerFetch,
    path: string,
    init?: RequestInit,
    cacheParams?: ReviewCommentConditionalCacheParams,
): Promise<unknown> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const mutating = method !== 'GET' && method !== 'HEAD' && path !== '/v1/reviews/comments/mutations/prepare';
    if (mutating && cacheParams) invalidateReviewCommentConditionalCache(cacheParams);
    try {
        const response = await request(path, init, { includeAuth: true });
        return await readReviewJsonResponse(response, 'review_comment_request_failed');
    } finally {
        if (mutating && cacheParams) invalidateReviewCommentConditionalCache(cacheParams);
    }
}

const reviewCommentReads = createScopedResolutionSingleFlight<unknown>();

function requestReviewCommentTransport(
    request: ServerFetch, transport: ReviewCommentTransportRequestV1, signal?: AbortSignal,
    readTransport?: CapturedServerReadTransport,
    cacheParams?: ReviewCommentConditionalCacheParams,
): Promise<unknown> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(transport.query ?? {})) appendQueryValue(search, key, value);
    const suffix = search.toString();
    const path = suffix ? `${transport.path}?${suffix}` : transport.path;
    const effectiveCacheParams: ReviewCommentConditionalCacheParams = {
        ...cacheParams,
        request: cacheParams?.request ?? request,
        ...(readTransport ? { readTransport } : {}),
    };
    if (transport.method === 'get') {
        const conditional = resolveReviewCommentConditionalScope(effectiveCacheParams);
        const cacheKey = conditional
            ? buildHttpConditionalCacheKey(conditional.scope, `${conditional.principalKey}\0${conditional.transportKey}\0${path}`)
            : null;
        const issueGet = async (
            effectiveSignal: AbortSignal | undefined,
            dispatch: (init: RequestInit, consume: (response: Response) => Promise<unknown>) => Promise<unknown>,
        ): Promise<unknown> => {
            if (!conditional || !cacheKey) {
                return await dispatch(
                    { method: 'GET', ...(effectiveSignal ? { signal: effectiveSignal } : {}) },
                    response => readReviewJsonResponse(response, 'review_comment_request_failed'),
                );
            }
            const cached = readConditionalHttpCache<unknown>(cacheKey);
            const startEpoch = reviewCommentConditionalInvalidationEpoch;
            const requestInit: RequestInit = {
                method: 'GET',
                ...(cached ? { headers: withIfNoneMatchHeader(undefined, cached.etag) } : {}),
                ...(effectiveSignal ? { signal: effectiveSignal } : {}),
            };
            return await dispatch(requestInit, async (response) => {
                if (response.status === 304 && cached) {
                    return cached.value;
                }
                if (!response.ok) {
                    if (response.status === 401 || response.status === 403 || response.status === 404) {
                        deleteConditionalHttpCacheEntry(cacheKey);
                    }
                    return await readReviewJsonResponse(response, 'review_comment_request_failed');
                }
                const payload = await readReviewJsonResponse(response, 'review_comment_request_failed');
                const etag = response.headers?.get?.('etag')?.trim();
                if (etag && startEpoch === reviewCommentConditionalInvalidationEpoch) {
                    writeConditionalHttpCache(conditional.scope, cacheKey, { etag, value: payload });
                } else if (!etag) {
                    deleteConditionalHttpCacheEntry(cacheKey);
                }
                return payload;
            });
        };
        if (readTransport) {
            const key = readTransport.key;
            // Share wire rows only. Each Action still opens them with its own admitted material.
            return reviewCommentReads.run(
                JSON.stringify([key, conditional?.principalKey ?? 'uncached', path]),
                sharedSignal => issueGet(sharedSignal, (init, consume) =>
                    readTransport.read(path, init, { includeAuth: true, recoveryRead: false }, consume)),
                { scope: readTransport.scope ?? key, signal },
            );
        }
        return issueGet(signal, (init, consume) => request(path, init, { includeAuth: true }).then(consume));
    }
    return requestReviewCommentJson(request, path,
        { ...(transport.body === undefined ? { method: transport.method.toUpperCase() } : withJsonBody(transport.body)),
            ...(signal ? { signal } : {}) },
        effectiveCacheParams);
}

function parseReviewCommentInput<TInput>(
    actionId: ReviewCommentActionIdV1,
    input: unknown,
): TInput {
    return getActionSpec(actionId).inputSchema.parse(input) as TInput;
}

function parseReviewCommentOutput(
    actionId: ReviewCommentActionIdV1,
    output: unknown,
): unknown {
    const outputSchema = getActionSpec(actionId).outputSchema;
    if (!outputSchema) {
        throw new Error('review_comment_output_schema_missing');
    }
    return outputSchema.parse(output);
}

async function sealReviewCommentMutationInput(params: Readonly<{
    actionId: Exclude<
        ReviewCommentActionIdV1,
        'reviews.comments.list' | 'reviews.comments.get' | 'reviews.comments.claimPublicationDispatch'
    >;
    input: Record<string, unknown>;
    context: Readonly<{ accountId: string; mode: 'plain' }>;
}>): Promise<Record<string, unknown>> {
    const context = params.context;
    const actor = { kind: 'user' as const, userId: context.accountId };
    return buildReviewCommentPlainMutationTransportInputV1({
        accountId: context.accountId,
        actor,
        actionId: params.actionId,
        input: params.input,
        mode: 'plain',
    });
}

export function createReviewCommentsHttpActionExecutor(
    params: CreateReviewCommentsHttpActionExecutorParams = {},
): ReviewCommentUiActionExecutor {
    const request = params.request ?? serverFetch;
    const resolveEventStorageContext = params.resolveEventStorageContext ?? (async (usage, signal) => {
        const credentials = await TokenStorage.getCredentials();
        if (!credentials) throw new Error('review_comment_credentials_unavailable');
        return resolveReviewCommentEventStorageContext(parseToken(credentials.token), credentials,
            { usage, signal, request: params.request, readTransport: params.readTransport });
    });
    const randomBytes = params.randomBytes ?? getRandomBytes;
    const readResourceContext = async (reviewId: string, signal?: AbortSignal) => {
        if (!params.resolveReviewResourceContext) throw Object.assign(new Error('review_comment_encryption_material_unavailable'), {
            code: 'review_comment_encryption_material_unavailable',
        });
        const { accountId, resource } = await params.resolveReviewResourceContext(reviewId, signal);
        return { accountId, mode: resource.mode, material: null, resource };
    };
    const cacheParamsFor = (resolvedAccountId?: string): ReviewCommentConditionalCacheParams => ({
        accountId: params.accountId ?? resolvedAccountId,
        serverId: params.serverId,
        credentials: params.credentials,
        principalScope: params.principalScope,
        request,
        readTransport: params.readTransport,
    });
    const execute = async (actionId: ReviewCommentActionIdV1, input: unknown, options: Parameters<ReviewCommentUiActionExecutor>[2],
        openAccountContext: (storage: ReviewCommentEventStorageContext) => Promise<ReviewCommentPublicationCryptoContextV1>) => {
        const logicalInput = parseReviewCommentInput<Record<string, unknown>>(actionId, input);
        if (actionId === 'reviews.comments.get' && typeof logicalInput.reviewId !== 'string') {
            return executeReviewCommentTransportV1({ actionId, input: logicalInput, randomBytes,
                resolveContext: async reviewId => {
                    if (reviewId) return readResourceContext(reviewId, options?.signal);
                    return openAccountContext(await resolveEventStorageContext('identity', options?.signal));
                },
                request: transport => {
                    options?.signal?.throwIfAborted();
                    return requestReviewCommentTransport(request, transport, options?.signal, params.readTransport, cacheParamsFor());
                },
            });
        }
        const { reviewId } = logicalInput;
        if (actionId === 'reviews.comments.list' && typeof reviewId === 'string' && reviewId === params.openedReviewId && params.accountId) {
            return executeReviewCommentTransportV1({ actionId, input: logicalInput, randomBytes,
                resolveContext: () => readResourceContext(reviewId, options?.signal),
                request: transport => requestReviewCommentTransport(request, transport, options?.signal, params.readTransport, cacheParamsFor()),
            });
        }
        if (typeof logicalInput.reviewId === 'string' && actionId !== 'reviews.comments.claimPublicationDispatch') {
            const context = await readResourceContext(logicalInput.reviewId, options?.signal);
            const cacheParams = cacheParamsFor(context.accountId);
            return executeReviewCommentTransportV1({ actionId, input: logicalInput, context,
                actor: { kind: 'user', userId: context.accountId }, randomBytes,
                request: transport => requestReviewCommentTransport(request, transport, options?.signal, params.readTransport, cacheParams),
            });
        }
        const storage = await resolveEventStorageContext('identity', options?.signal);
        const cacheParams = cacheParamsFor(storage.accountId);
        const actionRequest: ServerFetch = async (path, init, requestOptions) => {
            const method = (init?.method ?? 'GET').toUpperCase();
            // Prepare carries structural data only. Admit private mutation and
            // publication bytes after their crypto, at the final request port.
            if (method !== 'GET' && method !== 'HEAD' && path !== '/v1/reviews/comments/mutations/prepare') {
                const current = await resolveEventStorageContext('fresh-authority', options?.signal);
                if (current.accountId !== storage.accountId || current.mode !== storage.mode
                    || current.writePolicy.writeRule !== storage.writePolicy.writeRule) {
                    throw Object.assign(new Error('review_comment_encryption_mode_mismatch'), {
                        code: 'review_comment_encryption_mode_mismatch',
                    });
                }
            }
            options?.signal?.throwIfAborted();
            return request(path, options?.signal ? { ...init, signal: options.signal } : init, requestOptions);
        };
        const context = await openAccountContext(storage);
        if (actionId === 'reviews.comments.claimPublicationDispatch') {
            const parsed = logicalInput as ReviewCommentClaimPublicationDispatchRequestV1;
            const transport = buildReviewCommentPublicationTransportRequestV1({ input: parsed, context, randomBytes });
            const output = await requestReviewCommentJson(
                actionRequest,
                '/v1/reviews/comments/publication/claim',
                withJsonBody(transport),
                cacheParams,
            );
            return openReviewCommentPublicationTransportResponseV1({ plan: parsed, context, response: output });
        }
        if (actionId === 'reviews.comments.list' || actionId === 'reviews.comments.get' || storage.mode === 'e2ee') {
            return executeReviewCommentTransportV1({
                actionId,
                input: logicalInput,
                context,
                actor: { kind: 'user', userId: storage.accountId },
                randomBytes,
                request: transport => requestReviewCommentTransport(actionRequest, transport, options?.signal, params.readTransport, cacheParams),
            });
        }
        switch (actionId) {
            case 'reviews.comments.create': {
                const parsed = logicalInput as ReviewCommentCreateRequestV1;
                const sealed = await sealReviewCommentMutationInput({
                    actionId,
                    input: parsed,
                    context: storage,
                });
                const output = await requestReviewCommentJson(actionRequest, '/v1/reviews/comments', withJsonBody(sealed), cacheParams);
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.edit': {
                const parsed = logicalInput as ReviewCommentEditRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    `/v1/reviews/comments/${encodeURIComponent(parsed.commentId)}`,
                    { ...withJsonBody(withoutField(sealed, 'commentId')), method: 'PATCH' },
                    cacheParams,
                );
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.transition': {
                const parsed = logicalInput as ReviewCommentTransitionRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    `/v1/reviews/comments/${encodeURIComponent(parsed.commentId)}/transition`,
                    withJsonBody(withoutField(sealed, 'commentId')),
                    cacheParams,
                );
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.reply': {
                const parsed = logicalInput as ReviewCommentReplyRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    `/v1/reviews/comments/${encodeURIComponent(parsed.parentCommentId)}/reply`,
                    withJsonBody(withoutField(sealed, 'parentCommentId')),
                    cacheParams,
                );
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.redact': {
                const parsed = logicalInput as ReviewCommentRedactRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    `/v1/reviews/comments/${encodeURIComponent(parsed.commentId)}/redact`,
                    withJsonBody(withoutField(sealed, 'commentId')),
                    cacheParams,
                );
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.setDisposition': {
                const parsed = logicalInput as ReviewCommentSetDispositionRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    `/v1/reviews/comments/${encodeURIComponent(parsed.commentId)}/disposition`,
                    withJsonBody(withoutField(sealed, 'commentId')),
                    cacheParams,
                );
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.attachEvidence': {
                const parsed = logicalInput as ReviewCommentAttachEvidenceRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    `/v1/reviews/comments/${encodeURIComponent(parsed.commentId)}/evidence`,
                    withJsonBody(withoutField(sealed, 'commentId')),
                    cacheParams,
                );
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.bulkTransition': {
                const parsed = logicalInput as ReviewCommentBulkTransitionRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    '/v1/reviews/comments/bulkTransition',
                    withJsonBody(sealed),
                    cacheParams,
                );
                return parseReviewCommentOutput(actionId, output);
            }
        }
    };
    return async (actionId, input, options) => {
        let history: RecoverySelectedResealHistory | null | undefined;
        try {
            return await execute(actionId, input, options, async storage => {
                history = storage.mode === 'e2ee' ? await storage.readPredecessorHistory?.() : null;
                options?.signal?.throwIfAborted();
                return { accountId: storage.accountId, mode: storage.mode, writePolicy: storage.writePolicy,
                    material: storage.mode === 'e2ee' ? storage.material ?? null : null,
                    ...(history ? { predecessorHistory: history } : {}) };
            });
        } finally {
            clearRecoverySelectedResealHistory(history);
        }
    };
}

export async function executeReviewCommentProtocolAction<TActionId extends ReviewCommentActionIdV1>(
    params: Readonly<{
        execute: ReviewCommentUiActionExecutor;
        actionId: TActionId;
        input: unknown;
        options?: Parameters<ReviewCommentUiActionExecutor>[2];
    }>,
): Promise<unknown> {
    const input = parseReviewCommentInput<unknown>(params.actionId, params.input);
    const output = params.options
        ? await params.execute(params.actionId, input, params.options)
        : await params.execute(params.actionId, input);
    return parseReviewCommentOutput(params.actionId, output);
}
