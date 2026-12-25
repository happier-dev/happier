import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import type { UsageEventIngestRequest, UsageNativeAccountingSubject, UsageNativeAccountingEvidence, UsageRequestAttribution } from '@happier-dev/protocol';
import {
    isUsageEventIngestRefusalCode, readUsageEventIngestRefusalCode, USAGE_NATIVE_EVENT_INGEST_BATCH_PATH,
    UsageNativeEventIngestBatchResponseSchema, type UsageAccountRuntimeEventIngestRequest, type UsageEventIngestRefusalCode, type UsageNativeSourceCoverage,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { readActionCredentialScopeDeniedHttpFailureV1, type ActionCredentialScopeDeniedFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { normalizeBaseUrl } from '@/diagnostics/httpClient';
import { isAuthenticationStatus, readHttpStatus } from '@/api/client/httpStatusError';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';

import type { UsageObservation } from './usageObservation';
import { buildAccountRuntimeUsageEventIngestRequest, buildUsageEventIngestRequest } from './buildUsageEventIngestRequest';

type PostJsonResult = Readonly<{ ok: true; data?: unknown }>;

/** Home's v2 usage-event ingest route; the Session-socket `usage-event` is its transport twin. */
const USAGE_EVENT_INGEST_PATH = '/v2/usage-events';

// At 2,048 rows, a newer-as-of replay took 3.3 s on SQLite and 5.8 s on PostgreSQL.
// An 8,192-row replay exhausted PostgreSQL's transaction deadline.
export const NATIVE_USAGE_UPLOAD_WINDOW_ROWS = 2_048;

type NativeIngestRefusalCode = UsageEventIngestRefusalCode | ActionCredentialScopeDeniedFailureV1['errorCode'];
type PostJsonAttempt = PostJsonResult | Readonly<{
    ok: false;
    error: unknown;
    status: number | null;
    errorCode?: NativeIngestRefusalCode;
}>;

export function isNativeUsageIngestRefusalCode(code: unknown): code is NativeIngestRefusalCode {
    return isUsageEventIngestRefusalCode(code) || code === 'credential_scope_denied';
}

/** Only these Home refusals allow the collector to advance past the refused row. */
export function isNativeUsageIngestRowRefusalCode(code: NativeIngestRefusalCode | undefined): boolean {
    return code === 'invalid-params' || code === 'event-storage-rejected'
        || code === 'native-link-not-found' || code === 'session-not-found';
}

function readNativeIngestHttpRefusal(error: unknown, status: number | null): NativeIngestRefusalCode | undefined {
    if (status === null) return undefined;
    if (status === 403 && axios.isAxiosError(error)) {
        return readActionCredentialScopeDeniedHttpFailureV1(status, error.response?.data)?.errorCode;
    }
    return readUsageEventIngestRefusalCode(readAxiosResponseErrorCode(error), status);
}

export type UsageObservationPublishResult =
    | Readonly<{ status: 'sent'; transport: 'socket' | 'http' }>
    | Readonly<{ status: 'skipped' | 'failed' | 'unsupported'; errorCode?: NativeIngestRefusalCode }>;

type UsageObservationPublishInput = Readonly<{
    sessionId?: string;
    signal?: AbortSignal;
    subject?: UsageNativeAccountingSubject;
    nativeSessionLink?: UsageEventIngestRequest['nativeSessionLink'];
    accounting?: UsageNativeAccountingEvidence;
    attribution?: UsageRequestAttribution;
    observation: UsageObservation;
    observedAt?: number;
    backendMode?: string | null;
    projectKey?: string | null;
    workspaceId?: string | null;
    machineId?: string | null;
    turnId?: string | null;
    externalKey?: string | null;
    metadata?: Record<string, unknown>;
}>;
type UsageObservationPublishFailure = Exclude<UsageObservationPublishResult, { status: 'sent' }> & Readonly<{
    cause?: 'batch-refused';
}>;
type NativeUsageBatchPublishResult = Readonly<{
    acknowledgedCount: number;
    coverageConfirmed?: true;
    usedSingletonFallback?: true;
    failure?: UsageObservationPublishFailure;
}>;
type NativeUsageRequestGroupResult = NativeUsageBatchPublishResult & Readonly<{
    split?: 'transaction' | 'body-limit';
}>;

/** The acknowledgement of the Session-socket `usage-event`, as the Home's ingest owner returns it. */
type UsageEventSocketAck = Readonly<{ success?: unknown; error?: unknown }>;

function isUnsupportedHttpStatus(status: number | null | undefined): boolean {
    return status === 404 || status === 405 || status === 501;
}

async function defaultPostJson(params: Readonly<{
    serverUrl: string;
    token: string;
    path: string;
    body: unknown;
    signal?: AbortSignal;
}>): Promise<PostJsonResult> {
    const response = await axios.post<unknown>(
        `${normalizeBaseUrl(params.serverUrl)}${params.path}`,
        params.body,
        {
            headers: {
                ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                Authorization: `Bearer ${params.token}`,
                'Content-Type': 'application/json',
            },
            ...(params.signal ? { signal: params.signal } : {}),
        },
    );
    return { ok: true, data: response.data };
}

/**
 * Publishes one v2 usage event per observation: one acknowledged emit on the
 * admitted Session socket, or the v2 HTTP ingest route while that socket is not
 * connected (each reconnect opens a new socket, so a disconnected emit is not
 * buffered across it). A failed or refused publication stays unacknowledged for
 * its producer's replay.
 */
export function createUsageObservationPublisher(params: Readonly<{
    token: string;
    apiServerUrl: string;
    resolveToken?: () => Promise<string | null>;
    postJson?: (params: Readonly<{
        serverUrl: string;
        token: string;
        path: string;
        body: unknown;
        signal?: AbortSignal;
    }>) => Promise<PostJsonResult>;
    /** Emits on the connected Session socket and resolves its acknowledgement; null while it is not connected. */
    emitUsageEvent: (request: UsageEventIngestRequest, signal?: AbortSignal) => Promise<unknown> | null;
}>) {
    let currentToken = params.token;
    let nativeBatchRows = NATIVE_USAGE_UPLOAD_WINDOW_ROWS;
    let bodyLimited = false;

    function publishFailure(error: unknown): UsageObservationPublishFailure {
        logger.warn('[USAGE] Failed to publish usage observation (non-fatal)', serializeAxiosErrorForLog(error));
        return { status: 'failed' };
    }

    async function publishOverSocket(
        ack: Promise<unknown>,
        native: boolean,
    ): Promise<UsageObservationPublishResult> {
        let value: UsageEventSocketAck | null;
        try {
            const raw = await ack;
            value = raw && typeof raw === 'object' ? raw as UsageEventSocketAck : null;
        } catch (error) {
            return publishFailure(error);
        }
        if (value?.success === true) return { status: 'sent', transport: 'socket' };
        const errorCode = native ? readUsageEventIngestRefusalCode(value?.error) : undefined;
        if (errorCode) return { status: 'failed', errorCode };
        return publishFailure(new Error(`Usage event refused: ${typeof value?.error === 'string' ? value.error : 'unknown'}`));
    }

    async function postWithBearerRecovery(
        path: string,
        body: unknown,
        native: boolean,
        signal: AbortSignal | undefined,
    ): Promise<PostJsonAttempt> {
        const attempt = async (): Promise<PostJsonAttempt> => {
            try {
                return await (params.postJson ?? defaultPostJson)({
                    serverUrl: params.apiServerUrl, token: currentToken, path, body,
                    ...(signal ? { signal } : {}),
                });
            } catch (error) {
                const status = readHttpStatus(error);
                return { ok: false, error, status, errorCode: native ? readNativeIngestHttpRefusal(error, status) : undefined };
            }
        };
        const result = await attempt();
        if (result.ok || result.errorCode || !isAuthenticationStatus(result.status)) return result;
        try {
            const token = (await params.resolveToken?.())?.trim();
            if (!token) return result;
            currentToken = token;
        } catch (error) {
            return { ok: false, error, status: null };
        }
        return await attempt();
    }

    async function publishOverHttp(
        request: UsageEventIngestRequest | UsageAccountRuntimeEventIngestRequest,
        recognizesIngestRefusals: boolean,
        signal: AbortSignal | undefined,
    ): Promise<UsageObservationPublishResult> {
        const result = await postWithBearerRecovery(USAGE_EVENT_INGEST_PATH, request, recognizesIngestRefusals, signal);
        if (result.ok) return { status: 'sent', transport: 'http' };
        if (result.errorCode) return { status: 'failed', errorCode: result.errorCode };
        return isUnsupportedHttpStatus(result.status) || (recognizesIngestRefusals && result.status === 400)
            ? { status: 'unsupported' } : publishFailure(result.error);
    }

    async function publishNativeRequests(requests: readonly UsageEventIngestRequest[], signal: AbortSignal | undefined,
        recoveringTransaction: boolean, sourceCoverage?: UsageNativeSourceCoverage): Promise<NativeUsageRequestGroupResult> {
        if (signal?.aborted) return { acknowledgedCount: 0, failure: { status: 'failed' } };
        const attemptedBatch = requests.length > 1 || recoveringTransaction || sourceCoverage !== undefined;
        if (attemptedBatch) {
            const response = await postWithBearerRecovery(USAGE_NATIVE_EVENT_INGEST_BATCH_PATH,
                { events: requests, ...(sourceCoverage ? { sourceCoverage } : {}) }, true, signal);
            if (response.ok) {
                const parsed = UsageNativeEventIngestBatchResponseSchema.safeParse(response.data);
                if (!parsed.success || (parsed.data.failure
                    ? parsed.data.acknowledgedCount > 0 && parsed.data.acknowledgedCount >= requests.length
                    : parsed.data.acknowledgedCount !== requests.length)) {
                    return { acknowledgedCount: 0, failure: publishFailure(new Error('Invalid native Usage batch acknowledgement')) };
                }
                const { acknowledgedCount, failure } = parsed.data;
                const confirmed = sourceCoverage && (!failure || sourceCoverage.status === 'partial' && acknowledgedCount > 0)
                    ? { coverageConfirmed: true as const } : {};
                if (!failure) return { acknowledgedCount, ...confirmed };
                const errorCode = readUsageEventIngestRefusalCode(failure.error, failure.status);
                return { acknowledgedCount, ...confirmed, failure: errorCode ? { status: 'failed', errorCode }
                    : { status: 'failed', cause: 'batch-refused' },
                    ...(!errorCode && failure.status === 500 && requests.length > 1 ? { split: 'transaction' as const } : {}) };
            }
            if (response.errorCode) return { acknowledgedCount: 0, failure: { status: 'failed', errorCode: response.errorCode } };
            if (!requests.length) return { acknowledgedCount: 0, failure: publishFailure(response.error) };
            if (response.status === 413 && requests.length > 1) return { acknowledgedCount: 0, split: 'body-limit' };
            // With a lost acknowledgement, stop this pass. A later wake replays
            // the same keys with a smaller request if this one timed out.
            if (!isUnsupportedHttpStatus(response.status) && response.status !== 413) {
                if (response.status === 504 || response.status === 524 || (axios.isAxiosError(response.error)
                    && (response.error.code === 'ETIMEDOUT' || response.error.code === 'ECONNABORTED'))) {
                    nativeBatchRows = Math.max(1, Math.floor(requests.length / 2));
                }
                return { acknowledgedCount: 0, failure: publishFailure(response.error) };
            }
        }
        let acknowledgedCount = 0;
        const singletonResult = (failure?: UsageObservationPublishFailure): NativeUsageRequestGroupResult => ({
            acknowledgedCount,
            ...(attemptedBatch && acknowledgedCount > 0 ? { usedSingletonFallback: true } : {}),
            ...(failure ? { failure } : {}),
        });
        for (const request of requests) {
            if (signal?.aborted) return singletonResult({ status: 'failed' });
            const result = await publishOverHttp(request, true, signal);
            if (result.status !== 'sent') return singletonResult(result);
            acknowledgedCount++;
        }
        return singletonResult();
    }

    return {
        async publishNativeBatch(inputs: readonly (UsageObservationPublishInput & { subject: UsageNativeAccountingSubject })[],
            signal?: AbortSignal, checkpointFallback?: (acknowledgedCount: number, usedSingletonFallback: boolean) => Promise<void>,
            startIndex = 0, sourceCoverage?: UsageNativeSourceCoverage): Promise<NativeUsageBatchPublishResult> {
            if (!inputs.length && sourceCoverage) return publishNativeRequests([], signal, false, sourceCoverage);
            let acknowledgedCount = 0;
            let coverageConfirmed: true | undefined;
            let usedSingletonFallback: true | undefined;
            const settled = (failure?: UsageObservationPublishFailure): NativeUsageBatchPublishResult => ({
                acknowledgedCount,
                // The singleton route can invalidate this sequence. A later batch
                // acknowledges its rows even when Home discards the old fact.
                ...(sourceCoverage && usedSingletonFallback ? { usedSingletonFallback } : coverageConfirmed ? { coverageConfirmed } : {}),
                ...(failure ? { failure } : {}),
            });
            let fallbackConfirmations = 0;
            let requests: UsageEventIngestRequest[] = [];
            const envelope = { events: [], ...(sourceCoverage ? { sourceCoverage } : {}) };
            let budget = createServerHttpRequestBodyItemBudgetV1(envelope);
            const flush = async () => {
                let offset = 0;
                let recoveringTransaction = false;
                while (offset < requests.length) {
                    const group = requests.slice(offset, offset + nativeBatchRows);
                    // An HTTP split must put completion on the final group only.
                    const fact = sourceCoverage?.status === 'complete' && startIndex + acknowledgedCount + group.length < inputs.length
                        ? { ...sourceCoverage, status: 'partial' as const } : sourceCoverage;
                    const result = await publishNativeRequests(group, signal, recoveringTransaction, fact);
                    offset += result.acknowledgedCount;
                    acknowledgedCount += result.acknowledgedCount;
                    if (fact === sourceCoverage) coverageConfirmed ||= result.coverageConfirmed;
                    usedSingletonFallback ||= result.usedSingletonFallback;
                    if (result.usedSingletonFallback || (bodyLimited && group.length === 1)) {
                        fallbackConfirmations += result.acknowledgedCount;
                        if (fallbackConfirmations >= NATIVE_USAGE_UPLOAD_WINDOW_ROWS) {
                            await checkpointFallback?.(acknowledgedCount, usedSingletonFallback === true);
                            fallbackConfirmations = 0;
                        }
                    }
                    if (result.split) {
                        bodyLimited ||= result.split === 'body-limit';
                        recoveringTransaction ||= result.split === 'transaction';
                        nativeBatchRows = Math.max(1, Math.floor(group.length / 2));
                        continue;
                    }
                    if (result.failure) return result.failure;
                    // Recover capacity from confirmed groups so a single refused row does not throttle other sources.
                    nativeBatchRows = Math.min(NATIVE_USAGE_UPLOAD_WINDOW_ROWS, Math.max(nativeBatchRows, group.length * 2));
                }
                requests = [];
                budget = createServerHttpRequestBodyItemBudgetV1(envelope);
                return undefined;
            };
            // Acknowledgements are relative to the offered suffix so the collector can
            // retain the same window and advance past a row-local refusal.
            for (let index = startIndex; index < inputs.length; index++) {
                if (signal?.aborted) return settled({ status: 'failed' });
                const input = inputs[index]!;
                const request = buildUsageEventIngestRequest({ ...input, observedAt: input.observedAt ?? Date.now() });
                if (!request) {
                    const failure = await flush();
                    return settled(failure ?? { status: 'skipped' });
                }
                if (!budget.tryAdmit(request)) {
                    const failure = await flush();
                    if (failure) return settled(failure);
                    if (!budget.tryAdmit(request)) return settled({ status: 'failed' });
                }
                requests.push(request);
                if (requests.length >= nativeBatchRows) {
                    const failure = await flush();
                    if (failure) return settled(failure);
                }
            }
            const failure = await flush();
            return settled(failure);
        },
        async publishAccountRuntime(input: Pick<UsageObservationPublishInput, 'observation' | 'observedAt' | 'externalKey'>
            & Pick<UsageAccountRuntimeEventIngestRequest, 'overlap'>): Promise<UsageObservationPublishResult> {
            const request = buildAccountRuntimeUsageEventIngestRequest({ ...input, observedAt: input.observedAt ?? Date.now() });
            return request ? await publishOverHttp(request, true, undefined) : { status: 'skipped' };
        },
        async publish(input: UsageObservationPublishInput): Promise<UsageObservationPublishResult> {
            if (input.signal?.aborted) return { status: 'failed' };
            const request = buildUsageEventIngestRequest({ ...input, observedAt: input.observedAt ?? Date.now() });
            if (!request) return { status: 'skipped' };
            const native = Boolean(input.subject);
            let ack: Promise<unknown> | null;
            try {
                ack = params.emitUsageEvent(request, input.signal);
            } catch (error) {
                return publishFailure(error);
            }
            return ack ? await publishOverSocket(ack, native) : await publishOverHttp(request, native, input.signal);
        },
    };
}
