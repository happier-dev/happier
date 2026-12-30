import { getActionSpec } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError, projectUnexpectedActionFailureV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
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

const reviewCommentReads = createScopedResolutionSingleFlight<unknown>();

/** A read issued after a write must not join one that started before it. */
function forgetPendingReviewCommentReads(readTransport: CapturedServerReadTransport | undefined): void {
    if (readTransport) reviewCommentReads.invalidate(readTransport.scope ?? readTransport.key);
}

async function requestReviewCommentJson(
    request: ServerFetch,
    path: string,
    init?: RequestInit,
    readTransport?: CapturedServerReadTransport,
    replyCommit = false,
): Promise<unknown> {
    const method = (init?.method ?? 'GET').toUpperCase();
    const mutating = method !== 'GET' && method !== 'HEAD' && path !== '/v1/reviews/comments/mutations/prepare';
    if (mutating) forgetPendingReviewCommentReads(readTransport);
    try {
        const response = await request(path, init, { includeAuth: true });
        return await readReviewJsonResponse(response, 'review_comment_request_failed');
    } catch (error) {
        if (!replyCommit || readActionFailureEnvelope(error)
            || (error instanceof Error && 'code' in error && error.code === 'review_comment_encryption_mode_mismatch')) throw error;
        throw createActionExecuteFailureError(projectUnexpectedActionFailureV1(null));
    } finally {
        if (mutating) forgetPendingReviewCommentReads(readTransport);
    }
}

function requestReviewCommentTransport(
    request: ServerFetch, transport: ReviewCommentTransportRequestV1, signal?: AbortSignal,
    readTransport?: CapturedServerReadTransport,
    actionId?: ReviewCommentActionIdV1,
): Promise<unknown> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(transport.query ?? {})) appendQueryValue(search, key, value);
    const suffix = search.toString();
    const path = suffix ? `${transport.path}?${suffix}` : transport.path;
    if (transport.method === 'get' && readTransport) {
        const key = readTransport.key;
        // Share wire rows only. Each Action still opens them with its own admitted material.
        return reviewCommentReads.run(
            JSON.stringify([key, path]),
            sharedSignal => readTransport.read(path, { method: 'GET', signal: sharedSignal },
                { includeAuth: true, recoveryRead: false },
                response => readReviewJsonResponse(response, 'review_comment_request_failed')),
            { scope: readTransport.scope ?? key, signal },
        );
    }
    return requestReviewCommentJson(request, path,
        { ...(transport.body === undefined ? { method: transport.method.toUpperCase() } : withJsonBody(transport.body)),
            ...(signal ? { signal } : {}) },
        readTransport, actionId === 'reviews.comments.reply' && transport.path === '/v1/reviews/comments/mutations/commit');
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
                    return requestReviewCommentTransport(request, transport, options?.signal, params.readTransport);
                },
            });
        }
        const { reviewId } = logicalInput;
        if (actionId === 'reviews.comments.list' && typeof reviewId === 'string' && reviewId === params.openedReviewId && params.accountId) {
            return executeReviewCommentTransportV1({ actionId, input: logicalInput, randomBytes,
                resolveContext: () => readResourceContext(reviewId, options?.signal),
                ...(options?.signal ? { signal: options.signal } : {}),
                request: transport => requestReviewCommentTransport(request, transport, options?.signal, params.readTransport),
            });
        }
        if (typeof logicalInput.reviewId === 'string' && actionId !== 'reviews.comments.claimPublicationDispatch') {
            const context = await readResourceContext(logicalInput.reviewId, options?.signal);
            return executeReviewCommentTransportV1({ actionId, input: logicalInput, context,
                actor: { kind: 'user', userId: context.accountId }, randomBytes,
                ...(options?.signal ? { signal: options.signal } : {}),
                request: transport => requestReviewCommentTransport(request, transport, options?.signal, params.readTransport, actionId),
            });
        }
        const storage = await resolveEventStorageContext('identity', options?.signal);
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
                params.readTransport,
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
                ...(options?.signal ? { signal: options.signal } : {}),
                request: transport => requestReviewCommentTransport(actionRequest, transport, options?.signal, params.readTransport, actionId),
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
                const output = await requestReviewCommentJson(actionRequest, '/v1/reviews/comments', withJsonBody(sealed), params.readTransport);
                return parseReviewCommentOutput(actionId, output);
            }
            case 'reviews.comments.edit': {
                const parsed = logicalInput as ReviewCommentEditRequestV1;
                const sealed = await sealReviewCommentMutationInput({ actionId, input: parsed, context: storage });
                const output = await requestReviewCommentJson(
                    actionRequest,
                    `/v1/reviews/comments/${encodeURIComponent(parsed.commentId)}`,
                    { ...withJsonBody(withoutField(sealed, 'commentId')), method: 'PATCH' },
                    params.readTransport,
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
                    params.readTransport,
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
                    params.readTransport,
                    true,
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
                    params.readTransport,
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
                    params.readTransport,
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
                    params.readTransport,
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
                    params.readTransport,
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
