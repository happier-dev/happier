import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createHash, randomBytes as nodeRandomBytes, randomUUID } from 'node:crypto';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import axios from '@/api/client/credentialAxios';
import { type AxiosRequestConfig, type AxiosResponse } from 'axios';

import { createReviewCommentPrincipalSigningInputV1, REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentActionIdV1Schema, ReviewCommentActionInputSchemasV1, ReviewCommentActionOutputSchemasV1, ReviewCommentPrincipalHeaderV1Schema, stringifyReviewCommentPrincipalCanonicalJsonV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { buildReviewCommentPlainMutationTransportInputV1, ReviewCommentMutationActionIdV1Schema, REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1 } from '@happier-dev/protocol/reviews/comments/content';
import { executeReviewCommentTransportV1, executeReviewCommentCreateBatchTransportV1, type ReviewCommentCreateBatchTransportResultV1, type ReviewCommentCreateBatchItemV1, type ReviewCommentTransportContextV1, type ReviewCommentTransportRequestV1 } from '@happier-dev/protocol/reviews/comments/transport';
import { buildReviewCommentPublicationTransportRequestV1, openReviewCommentPublicationTransportResponseV1, REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1 } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import type { ReviewCommentPublicationCryptoContextV1, ReviewCommentClaimPublicationDispatchRequestV1, ReviewCommentPrincipalHeaderV1, ReviewCommentActionIdV1, ReviewCommentMutationActionIdV1, ReviewCommentPublicationPlanV1, ReviewCommentPrincipalProofV1 } from '@happier-dev/protocol';
import { signMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { clearRecoverySelectedResealHistory, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { admitAccountWritePolicy, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus, readServerRefusalCode } from '@/api/client/httpStatusError';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { AccountEncryptionCurrentnessUnavailableError, fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { type StoredCredentials } from '@/persistence';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';
import { createCredentialedAccountArtifactStore, projectRequesterReviewArtifactKey, type AccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import type { ReviewFindingCheckedVersionV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewCommentResourceCryptoV1 } from '@happier-dev/protocol/reviews/comments/content';

export type ReviewCommentActionExecutionOptions = Readonly<{
    signal?: AbortSignal;
    serverId?: string | null;
    principal?: ReviewCommentPrincipalHeaderV1;
    checkedFinding?: ReviewFindingCheckedVersionV1;
    checkedRoundOrdinal?: number;
    /** Signs each request for the admitted requester. The installed Account's own sign-in is then never used. */
    authorizationHeaders?: ReviewCommentAuthorizationHeaders;
}>;
type ReviewCommentAuthorizationHeaders = (request: Readonly<{ method: string; path: string; body?: unknown }>) => Promise<Readonly<Record<string, string>>>;

type ReviewCommentAccountStorage = Readonly<{
    mode: 'plain' | 'e2ee';
    material: AccountScopedContentCryptoMaterial | null;
    admittedWritePolicy: AdmittedAccountWritePolicy;
    readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
}>;

function rethrowReviewAccountStorageFailure(cause: unknown, signal?: AbortSignal): never {
    signal?.throwIfAborted();
    const code = cause instanceof CliAccountModeDowngradeUnverifiedError ? 'review_comment_encryption_mode_mismatch'
        : cause instanceof AccountEncryptionCurrentnessUnavailableError ? 'review_comment_encryption_mode_unavailable'
        : cause instanceof Error && 'code' in cause && cause.code === 'account_storage_currentness_unavailable'
            ? 'review_comment_encryption_material_unavailable' : null;
    if (!code) throw cause;
    throw Object.assign(new Error(code, { cause }), { code });
}

export type ReviewCommentCreateBatchItem = ReviewCommentCreateBatchItemV1;
export type ReviewCommentActionExecutor = ((
    actionId: ReviewCommentActionIdV1,
    input: unknown,
    options?: ReviewCommentActionExecutionOptions,
) => Promise<unknown>) & {
    createBatch?: (items: readonly ReviewCommentCreateBatchItem[], options?: ReviewCommentActionExecutionOptions)
        => Promise<readonly ReviewCommentCreateBatchTransportResultV1[]>;
};

type JsonRecord = Record<string, unknown>;
type ReviewCommentHttpMethod = 'get' | 'post' | 'patch';

export type ReviewCommentPrincipalSigningContext = Readonly<{
    machineId: string;
    installationId: string;
    privateKeyBase64Url: string;
}>;

type ReviewCommentHttpRequest = Readonly<{
    method: ReviewCommentHttpMethod;
    path: string;
    query?: JsonRecord;
    body?: JsonRecord;
}>;

function asRecord(value: unknown): JsonRecord {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('review_comment_action_input_record_required');
    }
    return value as JsonRecord;
}

function resolveAccountIdFromToken(token: string): string {
    const accountId = readAccountIdFromToken(token);
    if (!accountId) throw new Error('review_comment_account_identity_unavailable');
    return accountId;
}

function isReviewCommentMutationAction(
    actionId: ReviewCommentActionIdV1,
): actionId is ReviewCommentMutationActionIdV1 {
    return ReviewCommentMutationActionIdV1Schema.safeParse(actionId).success;
}

function readRequiredString(input: JsonRecord, key: string): string {
    const value = input[key];
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error(`review_comment_action_input_missing:${key}`);
    }
    return value;
}

function omitKeys(input: JsonRecord, keys: readonly string[]): JsonRecord {
    const skipped = new Set(keys);
    return Object.fromEntries(
        Object.entries(input).filter(([key]) => !skipped.has(key)),
    );
}

function encodePathSegment(value: string): string {
    return encodeURIComponent(value);
}

function createReviewCommentHttpRequest(
    actionId: ReviewCommentActionIdV1,
    input: JsonRecord,
): ReviewCommentHttpRequest {
    if (actionId === 'reviews.comments.create') {
        return { method: 'post', path: '/v1/reviews/comments', body: input };
    }
    if (actionId === 'reviews.comments.edit') {
        const commentId = readRequiredString(input, 'commentId');
        return {
            method: 'patch',
            path: `/v1/reviews/comments/${encodePathSegment(commentId)}`,
            body: omitKeys(input, ['commentId']),
        };
    }
    if (actionId === 'reviews.comments.transition') {
        const commentId = readRequiredString(input, 'commentId');
        return {
            method: 'post',
            path: `/v1/reviews/comments/${encodePathSegment(commentId)}/transition`,
            body: omitKeys(input, ['commentId']),
        };
    }
    if (actionId === 'reviews.comments.reply') {
        const parentCommentId = readRequiredString(input, 'parentCommentId');
        return {
            method: 'post',
            path: `/v1/reviews/comments/${encodePathSegment(parentCommentId)}/reply`,
            body: omitKeys(input, ['parentCommentId']),
        };
    }
    if (actionId === 'reviews.comments.redact') {
        const commentId = readRequiredString(input, 'commentId');
        return {
            method: 'post',
            path: `/v1/reviews/comments/${encodePathSegment(commentId)}/redact`,
            body: omitKeys(input, ['commentId']),
        };
    }
    if (actionId === 'reviews.comments.setDisposition') {
        const commentId = readRequiredString(input, 'commentId');
        return {
            method: 'post',
            path: `/v1/reviews/comments/${encodePathSegment(commentId)}/disposition`,
            body: omitKeys(input, ['commentId']),
        };
    }
    if (actionId === 'reviews.comments.attachEvidence') {
        const commentId = readRequiredString(input, 'commentId');
        return {
            method: 'post',
            path: `/v1/reviews/comments/${encodePathSegment(commentId)}/evidence`,
            body: omitKeys(input, ['commentId']),
        };
    }
    if (actionId === 'reviews.comments.claimPublicationDispatch') {
        return {
            method: 'post',
            path: REVIEW_COMMENT_PUBLICATION_CLAIM_PATH_V1,
            body: input,
        };
    }
    return {
        method: 'post',
        path: '/v1/reviews/comments/bulkTransition',
        body: input,
    };
}

function proofMethodForRequest(method: ReviewCommentHttpMethod): ReviewCommentPrincipalProofV1['method'] {
    if (method === 'get') return 'GET';
    if (method === 'patch') return 'PATCH';
    return 'POST';
}

function createReviewCommentPrincipalBodyHash(body: unknown): string {
    return createHash('sha256')
        .update(stringifyReviewCommentPrincipalCanonicalJsonV1(body ?? null))
        .digest('base64url');
}

function assertReviewCommentLogicalIntent(input: JsonRecord, principal: ReviewCommentPrincipalHeaderV1 | undefined): void {
    if (principal?.currentIntent && principal.currentIntent.effectBodySha256Base64Url
        !== createReviewCommentPrincipalBodyHash(omitKeys(input, ['eventEnvelope']))) {
        throw createActionExecuteFailureError({ ok: false,
            errorCode: 'review_comment_permission_denied', error: 'review_comment_permission_denied' });
    }
}

export async function resolveCliReviewCommentPrincipalSigningContext(admittedMachineId?: string): Promise<ReviewCommentPrincipalSigningContext> {
    const [machineId, identity] = await Promise.all([
        admittedMachineId ?? readActiveMachineId(),
        readOrCreateInstallationIdentity(),
    ]);
    if (!machineId) {
        throw new Error('review_comment_principal_machine_identity_required');
    }
    return {
        machineId,
        installationId: identity.installationId,
        privateKeyBase64Url: identity.privateKey,
    };
}

async function signedReviewCommentPrincipalHeader(params: Readonly<{
    principal: ReviewCommentPrincipalHeaderV1;
    request: ReviewCommentHttpRequest;
    resolvePrincipalSigningContext?: () => Promise<ReviewCommentPrincipalSigningContext>;
}>): Promise<ReviewCommentPrincipalHeaderV1> {
    const signingContext = await (params.resolvePrincipalSigningContext ?? resolveCliReviewCommentPrincipalSigningContext)();
    const proof = {
        v: 1 as const,
        alg: 'ml-dsa-65-machine-installation-v1' as const,
        machineId: signingContext.machineId,
        installationId: signingContext.installationId,
        issuedAt: Date.now(),
        nonce: randomUUID(),
        method: proofMethodForRequest(params.request.method),
        path: params.request.path,
        bodySha256Base64Url: createReviewCommentPrincipalBodyHash(params.request.body),
    };
    const signatureBase64Url = signMachineInstallationStatement(
        createReviewCommentPrincipalSigningInputV1({
            actor: params.principal.actor,
            ...(params.principal.currentIntent ? { currentIntent: params.principal.currentIntent } : {}),
            ...(params.principal.workflowScope ? { workflowScope: params.principal.workflowScope } : {}),
            proof,
        }),
        signingContext.privateKeyBase64Url,
        signCliMachineInstallationMessage,
    );
    return {
        actor: params.principal.actor,
        ...(params.principal.currentIntent ? { currentIntent: params.principal.currentIntent } : {}),
        ...(params.principal.workflowScope ? { workflowScope: params.principal.workflowScope } : {}),
        proof: {
            ...proof,
            signatureBase64Url,
        },
    };
}

async function encodeReviewCommentPrincipalHeader(params: Readonly<{
    principal: ReviewCommentPrincipalHeaderV1;
    request: ReviewCommentHttpRequest;
    resolvePrincipalSigningContext?: () => Promise<ReviewCommentPrincipalSigningContext>;
}>): Promise<string> {
    return Buffer
        .from(JSON.stringify(ReviewCommentPrincipalHeaderV1Schema.parse(await signedReviewCommentPrincipalHeader(params))), 'utf8')
        .toString('base64url');
}

function readServerErrorMessage(data: unknown, status: number): string {
    if (data && typeof data === 'object' && !Array.isArray(data)) {
        const message = (data as JsonRecord).message;
        if (typeof message === 'string' && message.trim().length > 0) {
            return message;
        }
    }
    return `review_comment_request_failed:${status}`;
}

function throwForReviewCommentHttpStatus(response: AxiosResponse<unknown>): never {
    const status = response.status;
    const message = readServerErrorMessage(response.data, status);
    const error = isAuthenticationStatus(status)
        ? createAuthenticationHttpStatusError(status, message, response.data)
        : createHttpStatusError(status, message, readServerRefusalCode(response.data) ?? 'review_comment_request_failed');
    const payload = response.data && typeof response.data === 'object' && !Array.isArray(response.data)
        ? response.data as JsonRecord : {};
    const refusal = readActionFailureEnvelope(response.data) ?? readActionFailureEnvelope({
        ...payload, ok: false, errorCode: error.code!, error: payload.error ?? error.message,
    })!;
    throw Object.assign(error, {
        cause: createActionExecuteFailureError(refusal),
    });
}

async function executeReviewCommentHttpRequest(params: Readonly<{
    credentials?: StoredCredentials;
    request: ReviewCommentHttpRequest;
    principalHeader?: string;
    authorizationHeaders?: ReviewCommentAuthorizationHeaders;
    signal?: AbortSignal;
}>): Promise<unknown> {
    if (!params.credentials && !params.authorizationHeaders) throw createActionExecuteFailureError({
        ok: false, errorCode: 'review_comment_permission_denied', error: 'Review requires its request authorization',
    });
    const url = `${resolveServerHttpBaseUrl()}${params.request.path}`;
    const query = params.request.query ? { params: params.request.query } : {};
    // The path and body that are signed are exactly the ones that are sent.
    const body = params.request.method === 'get' ? undefined : params.authorizationHeaders
        ? JSON.parse(JSON.stringify(params.request.body ?? {})) as JsonRecord : params.request.body ?? {};
    const config: AxiosRequestConfig = {
        headers: {
            ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
            ...(params.authorizationHeaders
                ? await params.authorizationHeaders({ method: proofMethodForRequest(params.request.method),
                    path: axios.getUri({ url: params.request.path, ...query }), ...(body ? { body } : {}) })
                : { Authorization: `Bearer ${params.credentials!.token}` }),
            ...(params.principalHeader ? { [REVIEW_COMMENT_PRINCIPAL_HEADER_V1]: params.principalHeader } : {}),
        },
        timeout: configuration.sessionControlHttpTimeoutMs,
        validateStatus: () => true,
        ...(params.signal ? { signal: params.signal } : {}),
        ...query,
    };
    const response = params.request.method === 'get'
        ? await axios.get(url, config)
        : params.request.method === 'patch'
            ? await axios.patch(url, body, config)
            : await axios.post(url, body, config);
    if (response.status < 200 || response.status >= 300) {
        throwForReviewCommentHttpStatus(response);
    }
    return response.data;
}

type ReviewCommentExecutorOptions = Readonly<{
    resolvePrincipalSigningContext?: () => Promise<ReviewCommentPrincipalSigningContext>;
    randomBytes?: (length: number) => Uint8Array;
}>;

export function createCliReviewCommentActionExecutorFromCredentials(
    params: ReviewCommentExecutorOptions & Readonly<{
        credentials: StoredCredentials;
        resolveAccountId?: (token: string) => string;
        resolveAccountStorage?: (options: Readonly<{ usage: 'identity' | 'fresh-authority'; signal?: AbortSignal }>) => Promise<ReviewCommentAccountStorage>;
        /** The one Discussion's key, for a person whose Account key isn't on this computer. */
        reviewKey?: NonNullable<Parameters<typeof createCredentialedAccountArtifactStore>[1]>['reviewKey'];
    }>,
): ReviewCommentActionExecutor {
    const resolveAccountId = () => (params.resolveAccountId ?? resolveAccountIdFromToken)(params.credentials.token);
    const readStorage = params.resolveAccountStorage ?? (async options => {
        try {
            return await resolveCliAccountContentStorageContext({ ...options, credentials: params.credentials, predecessor: 'read' });
        } catch (cause) {
            rethrowReviewAccountStorageFailure(cause, options.signal);
        }
    });
    const assertWriteStorage = async (expected: Pick<ReviewCommentPublicationCryptoContextV1, 'mode' | 'writePolicy'>,
        signal?: AbortSignal, authorize?: ReviewCommentAuthorizationHeaders) => {
        const current = await (async () => {
            try {
                if (params.resolveAccountStorage) return await params.resolveAccountStorage({ usage: 'fresh-authority', ...(signal ? { signal } : {}) });
                const authorizationHeaders = await authorize?.({ method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 });
                const fact = await fetchAccountEncryptionCurrentness({
                    token: params.credentials.token, credentials: params.credentials, signal, authorizationHeaders,
                });
                return { mode: fact.mode, admittedWritePolicy: admitAccountWritePolicy({
                    mode: fact.mode, accountScopedWriteV2At: fact.accountScopedWriteV2At ?? null,
                }) };
            } catch (cause) {
                rethrowReviewAccountStorageFailure(cause, signal);
            }
        })();
        if (current.mode !== expected.mode || current.admittedWritePolicy.writeRule !== expected.writePolicy.writeRule) {
            const code = 'review_comment_encryption_mode_mismatch';
            throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
        }
    };
    const reviewKey = params.reviewKey ?? projectRequesterReviewArtifactKey(params.credentials.heldWorkflowRun?.birth.reviewKey);
    return createCliReviewCommentActionExecutor({
        ...params, resolveAccountId, readStorage, assertWriteStorage,
        readArtifactStore: () => createCredentialedAccountArtifactStore(params.credentials, reviewKey ? { reviewKey } : {}),
    });
}

export function createCliReviewCommentActionExecutorForReview(params: ReviewCommentExecutorOptions & Readonly<{
    accountId: string;
    store: AccountArtifactStore;
}>): ReviewCommentActionExecutor {
    const refuseAccountContent = async (): Promise<never> => {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'review_comment_permission_denied',
            error: 'Review requires its own content' });
    };
    return createCliReviewCommentActionExecutor({
        ...params, resolveAccountId: () => params.accountId, readArtifactStore: () => params.store,
        readStorage: refuseAccountContent, assertWriteStorage: refuseAccountContent,
    });
}

function createCliReviewCommentActionExecutor(params: ReviewCommentExecutorOptions & Readonly<{
    credentials?: StoredCredentials;
    resolveAccountId(): string;
    readArtifactStore(): AccountArtifactStore;
    readStorage(options: Readonly<{ usage: 'identity' | 'fresh-authority'; signal?: AbortSignal }>): Promise<ReviewCommentAccountStorage>;
    assertWriteStorage(expected: Pick<ReviewCommentPublicationCryptoContextV1, 'mode' | 'writePolicy'>,
        signal?: AbortSignal, authorize?: ReviewCommentAuthorizationHeaders): Promise<void>;
}>): ReviewCommentActionExecutor {
    const { resolveAccountId, readStorage, assertWriteStorage } = params;
    const readResource = async (reviewId: string, options?: ReviewCommentActionExecutionOptions): Promise<ReviewCommentResourceCryptoV1> => {
        const held = await params.readArtifactStore().readForUpdate(reviewId,
            { prepareRecipients: false, includeSharedAudience: false,
                ...(options?.authorizationHeaders ? { authorizationHeaders: options.authorizationHeaders } : {}),
                ...(options?.signal ? { signal: options.signal } : {}) });
        if (!held) throw createActionExecuteFailureError({ ok: false,
            errorCode: 'review_comment_encryption_material_unavailable', error: 'review_comment_encryption_material_unavailable',
        });
        const binding = { artifactId: reviewId, expectedRevision: held.artifact.revision };
        return { reviewId, mode: held.storageMode,
            open: async content => held.openAssociatedContent({ ...binding, content }),
            seal: async value => held.sealAssociatedContent({ ...binding, value }),
            commitment: (purpose, canonicalInput) => held.associatedContentCommitment(
                REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1, [purpose, canonicalInput]),
        };
    };
    const withAccountContext = async <T>(options: ReviewCommentActionExecutionOptions | undefined,
        run: (readAccount: () => Promise<ReviewCommentPublicationCryptoContextV1>) => Promise<T>): Promise<T> => {
        let history: RecoverySelectedResealHistory | null | undefined;
        let account: Promise<ReviewCommentPublicationCryptoContextV1> | undefined;
        try {
            return await run(() => account ??= (async () => {
                const accountId = resolveAccountId();
                const storage = await readStorage({ usage: 'identity', ...(options?.signal ? { signal: options.signal } : {}) });
                if (storage.mode === 'e2ee') history = await storage.readPredecessorHistory?.();
                options?.signal?.throwIfAborted();
                return { accountId, mode: storage.mode, material: storage.material, writePolicy: storage.admittedWritePolicy,
                    ...(history ? { predecessorHistory: history } : {}) };
            })());
        } finally {
            clearRecoverySelectedResealHistory(history);
        }
    };
    const readTransportContext = async (reviewId: string | undefined, options: ReviewCommentActionExecutionOptions | undefined,
        readAccount: () => Promise<ReviewCommentPublicationCryptoContextV1>): Promise<ReviewCommentTransportContextV1> => {
        if (!reviewId) return readAccount();
        const resource = await readResource(reviewId, options);
        return { accountId: resolveAccountId(), mode: resource.mode, material: null, resource };
    };
    const execute: ReviewCommentActionExecutor = (actionId, input, options) => withAccountContext(options, async readAccount => {
        const parsedActionId = ReviewCommentActionIdV1Schema.parse(actionId);
        const parsedInput = asRecord(ReviewCommentActionInputSchemasV1[parsedActionId].parse(input));
        if (parsedActionId === 'reviews.comments.get' || parsedActionId === 'reviews.comments.list'
            || isReviewCommentMutationAction(parsedActionId)) {
            const originalPrincipal = options?.principal;
            const assertLogicalIntent = (context: Pick<ReviewCommentTransportContextV1, 'resource' | 'mode'>) => {
                if (context.resource || context.mode === 'e2ee') assertReviewCommentLogicalIntent(parsedInput, originalPrincipal);
            };
            const requestTransport = async (request: ReviewCommentTransportRequestV1, writeContext?: ReviewCommentPublicationCryptoContextV1) => {
                const principal = originalPrincipal?.currentIntent && request.contentCommitment
                    ? { ...originalPrincipal, currentIntent: { ...originalPrincipal.currentIntent,
                        effectBodySha256Base64Url: request.contentCommitment } }
                    : originalPrincipal;
                const principalHeader = principal ? await encodeReviewCommentPrincipalHeader({
                    principal, request,
                    ...(params.resolvePrincipalSigningContext ? { resolvePrincipalSigningContext: params.resolvePrincipalSigningContext } : {}),
                }) : undefined;
                if (writeContext) await assertWriteStorage(writeContext, options?.signal);
                return executeReviewCommentHttpRequest({ credentials: params.credentials, request,
                    ...(options?.authorizationHeaders ? { authorizationHeaders: options.authorizationHeaders } : {}),
                    ...(principalHeader ? { principalHeader } : {}), ...(options?.signal ? { signal: options.signal } : {}) });
            };
            const reviewId = typeof parsedInput.reviewId === 'string' ? parsedInput.reviewId : undefined;
            if ((parsedActionId === 'reviews.comments.get' || parsedActionId === 'reviews.comments.list') && !reviewId) {
                const contexts = new Map<string | undefined, Promise<ReviewCommentTransportContextV1>>();
                const shared = {
                    input: parsedInput,
                    randomBytes: params.randomBytes ?? ((length: number) => nodeRandomBytes(length)),
                    request: requestTransport,
                    ...(options?.signal ? { signal: options.signal } : {}),
                    resolveContext: async (boundReviewId: string | undefined) => {
                        const existing = contexts.get(boundReviewId);
                        if (existing) return existing;
                        const pending = (async () => {
                            const context = await readTransportContext(boundReviewId, options, readAccount);
                            assertLogicalIntent(context);
                            return context;
                        })();
                        contexts.set(boundReviewId, pending);
                        return pending;
                    },
                };
                return parsedActionId === 'reviews.comments.get'
                    ? executeReviewCommentTransportV1({ actionId: 'reviews.comments.get', ...shared })
                    : executeReviewCommentTransportV1({ actionId: 'reviews.comments.list', ...shared });
            }
            const context = await readTransportContext(reviewId, options, readAccount);
            if (context.resource || context.mode === 'e2ee' || parsedActionId === 'reviews.comments.get' || parsedActionId === 'reviews.comments.list') {
                assertLogicalIntent(context);
                return executeReviewCommentTransportV1({
                    actionId: parsedActionId, input: parsedInput,
                    checkedFinding: options?.checkedFinding,
                    checkedRoundOrdinal: options?.checkedRoundOrdinal,
                    context,
                    actor: originalPrincipal?.actor ?? { kind: 'user', userId: context.accountId },
                    ...(options?.signal ? { signal: options.signal } : {}),
                    randomBytes: params.randomBytes ?? ((length) => nodeRandomBytes(length)),
                    request: async request => requestTransport(request,
                        !context.resource && request.path === '/v1/reviews/comments/mutations/commit' ? await readAccount() : undefined),
                });
            }
        }
        let requestInput = parsedInput;
        let publicationContext: ReviewCommentPublicationCryptoContextV1 | null = null;
        if (parsedActionId === 'reviews.comments.claimPublicationDispatch') {
            publicationContext = await readAccount();
            requestInput = asRecord(buildReviewCommentPublicationTransportRequestV1({
                input: parsedInput as ReviewCommentClaimPublicationDispatchRequestV1,
                context: publicationContext,
                randomBytes: params.randomBytes ?? ((length) => nodeRandomBytes(length)),
            }));
        }
        if (isReviewCommentMutationAction(parsedActionId)) {
            const { accountId } = await readAccount();
            const actor = options?.principal?.actor ?? { kind: 'user' as const, userId: accountId };
            requestInput = buildReviewCommentPlainMutationTransportInputV1({
                accountId,
                actor,
                actionId: parsedActionId,
                input: parsedInput,
                mode: 'plain',
            });
        }
        const request = createReviewCommentHttpRequest(parsedActionId, requestInput);
        const principalHeader = options?.principal
            ? await encodeReviewCommentPrincipalHeader({
                principal: options.principal,
                request,
                ...(params.resolvePrincipalSigningContext
                    ? { resolvePrincipalSigningContext: params.resolvePrincipalSigningContext }
                    : {}),
            })
            : undefined;
        if (publicationContext || isReviewCommentMutationAction(parsedActionId)) {
            await assertWriteStorage(publicationContext ?? await readAccount(), options?.signal,
                publicationContext ? options?.authorizationHeaders : undefined);
        }
        const output = await executeReviewCommentHttpRequest({
            credentials: params.credentials,
            request,
            ...(publicationContext && options?.authorizationHeaders ? { authorizationHeaders: options.authorizationHeaders } : {}),
            ...(principalHeader ? { principalHeader } : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
        });
        if (publicationContext) return openReviewCommentPublicationTransportResponseV1({
            plan: parsedInput as ReviewCommentPublicationPlanV1, context: publicationContext, response: output,
        });
        return ReviewCommentActionOutputSchemasV1[parsedActionId].parse(output);
    });
    execute.createBatch = (items, options) => withAccountContext(options, async readAccount => {
        if (!items.length) return [];
        let signingContext: Promise<ReviewCommentPrincipalSigningContext> | undefined;
        const resolvePrincipalSigningContext = () => signingContext ??= (
            params.resolvePrincipalSigningContext ?? resolveCliReviewCommentPrincipalSigningContext)();
        const accountId = resolveAccountId();
        const contexts = new Map<string | undefined, Promise<ReviewCommentTransportContextV1>>();
        const results: ReviewCommentCreateBatchTransportResultV1[] = [];
        const pendingItems: Array<{ index: number; input: JsonRecord; context: Promise<ReviewCommentTransportContextV1>; actor: ReviewCommentPrincipalHeaderV1['actor'] }> = [];
        for (const [index, item] of items.entries()) {
            try {
                // Verify the logical intent before its keyed commitment replaces the body hash.
                assertReviewCommentLogicalIntent(asRecord(item.input), item.principal);
                const reviewId = item.input.reviewId;
                let context = contexts.get(reviewId);
                if (!context) {
                    context = readTransportContext(reviewId, options, readAccount);
                    contexts.set(reviewId, context);
                }
                pendingItems.push({ index, input: asRecord(item.input), context,
                    actor: item.principal?.actor ?? { kind: 'user' as const, userId: accountId } });
            } catch (error) { results[index] = { ok: false, ...normalizeActionExecutorThrownError(error) }; }
        }
        const resolved: Array<{ index: number; input: JsonRecord; context: ReviewCommentTransportContextV1; actor: ReviewCommentPrincipalHeaderV1['actor'] }> = [];
        const settledContexts = await Promise.all(pendingItems.map(async (entry) => {
            try {
                return { ok: true as const, entry, context: await entry.context };
            } catch (error) {
                return { ok: false as const, index: entry.index, error };
            }
        }));
        for (const settled of settledContexts) {
            if (settled.ok) {
                resolved.push({ index: settled.entry.index, input: settled.entry.input, context: settled.context, actor: settled.entry.actor });
            } else {
                results[settled.index] = { ok: false, ...normalizeActionExecutorThrownError(settled.error) };
            }
        }
        const batchResults = await executeReviewCommentCreateBatchTransportV1({ items: resolved,
            randomBytes: params.randomBytes ?? (length => nodeRandomBytes(length)),
            request: async batch => {
                const signed = await Promise.all(batch.items.map(async request => {
                    try {
                        const principal = items[resolved[request.itemIndex]!.index]!.principal;
                        const rebound = principal?.currentIntent && request.contentCommitment
                            ? { ...principal, currentIntent: { ...principal.currentIntent, effectBodySha256Base64Url: request.contentCommitment } } : principal;
                        const principalHeader = rebound ? await encodeReviewCommentPrincipalHeader({ principal: rebound, request,
                            resolvePrincipalSigningContext,
                        }) : undefined;
                        return { ok: true as const, value: { input: request.body, ...(principalHeader ? { principalHeader } : {}) } };
                    } catch (error) {
                        return { ok: false as const, ...normalizeActionExecutorThrownError(error) };
                    }
                }));
                const batchItems = signed.flatMap(result => result.ok ? [result.value] : []);
                if (!batchItems.length) return { items: signed };
                if (batch.path.endsWith('/commitBatch') && batch.items.some((request, index) => signed[index]?.ok
                    && !resolved[request.itemIndex]!.context.resource)) {
                    await assertWriteStorage(await readAccount(), options?.signal);
                }
                const response = await executeReviewCommentHttpRequest({ credentials: params.credentials,
                    request: { method: 'post', path: batch.path, body: { items: batchItems } },
                    ...(options?.authorizationHeaders ? { authorizationHeaders: options.authorizationHeaders } : {}),
                    ...(options?.signal ? { signal: options.signal } : {}) });
                if (signed.every(result => result.ok)) return response;
                const responseItems = asRecord(response).items;
                if (!Array.isArray(responseItems) || responseItems.length !== batchItems.length) {
                    throw createActionExecuteFailureError({ ok: false, errorCode: 'review_comment_content_binding_mismatch',
                        error: 'Review comment batch response does not match its signed requests' });
                }
                let responseIndex = 0;
                return { items: signed.map(result => result.ok ? responseItems[responseIndex++] : result) };
            },
        });
        batchResults.forEach((result, index) => { results[resolved[index]!.index] = result; });
        return results;
    });
    return execute;
}

export function createCliReviewCommentRpcActionExecutorFromCredentials(
    params: Readonly<{
        credentials: StoredCredentials;
        resolvePrincipalSigningContext?: () => Promise<ReviewCommentPrincipalSigningContext>;
    }>,
): RpcActionExecutor {
    const executeReviewCommentAction = createCliReviewCommentActionExecutorFromCredentials(params);
    return {
        execute: async (actionId, input) => {
            const parsedActionId = ReviewCommentActionIdV1Schema.safeParse(actionId);
            if (!parsedActionId.success) {
                return {
                    ok: false,
                    errorCode: 'unsupported_action',
                    error: `unsupported_action:${actionId}`,
                };
            }
            try {
                return {
                    ok: true,
                    result: await executeReviewCommentAction(parsedActionId.data, input),
                };
            } catch (error) {
                return {
                    ok: false,
                    ...normalizeActionExecutorThrownError(error),
                };
            }
        },
    };
}
