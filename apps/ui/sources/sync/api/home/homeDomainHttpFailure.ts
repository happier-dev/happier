import {
    readHomeDomainActionErrorV1,
    type HomeDomainActionErrorCodeV1,
} from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import * as z from 'zod/mini';

import type { ServerFetch } from '@/sync/http/client';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

export type HomeDomainFailureKind =
    /** No answer was obtained: unresolved authority, carrier or network. */
    | 'unreachable'
    /** The Home rejected the credential. */
    | 'unauthorized'
    /** The Home answered that this actor may not do it. */
    | 'forbidden'
    /** This Home has no such operation — an older or feature-disabled Home. */
    | 'unsupported'
    /** The request or the answer did not satisfy the strict domain contract. */
    | 'invalid'
    /** The Home's state moved under the request; reload and resubmit. */
    | 'conflict'
    /** A mutation was dispatched, but its committed outcome could not be read. */
    | 'outcome_unknown'
    | 'unknown';

/** The exact codes accepted by the canonical Home domain and HTTP rollback readers. */
export type HomeDomainErrorCode = HomeDomainActionErrorCodeV1
    | 'credential_scope_denied'
    | `broker_${string}`
    | NonNullable<ReturnType<typeof readHomeDomainConfirmedRollbackV1>>['code'];

export type HomeDomainFailure<TCode extends string = HomeDomainErrorCode> = Readonly<{
    kind: HomeDomainFailureKind;
    /** Whether repeating the same request unchanged could plausibly succeed. */
    retryable: boolean;
    /** The boundary's exact refusal; Action classifiers also retain pre-dispatch refusals, never inferred. */
    code: TCode | null;
    /** The strict, secret-free domain error envelope when the Home supplied one. */
    details?: unknown;
    /** The actual HTTP answer, when one was obtained; never inferred from a code. */
    httpStatus?: number;
} & Pick<ActionExecuteFailure, 'requestId' | 'effectAttempted' | 'failureCause'>>;

export type HomeDomainResult<TValue, TCode extends string = HomeDomainErrorCode> =
    | Readonly<{ ok: true; value: TValue }>
    | Readonly<{ ok: false; failure: HomeDomainFailure<TCode> }>;

/**
 * The strict domain codec. Any protocol schema satisfies it; keeping the
 * transport structural avoids binding it to one domain's schema module.
 */
export type StrictDomainSchema<TValue> = Readonly<{
    safeParse: (value: unknown) => { success: true; data: TValue } | { success: false };
}>;

export function homeDomainFailure<TCode extends string = HomeDomainErrorCode>(
    kind: HomeDomainFailureKind,
    retryable: boolean,
    code: TCode | null = null,
    details?: unknown,
    httpStatus?: number,
    metadata?: Pick<ActionExecuteFailure, 'requestId' | 'failureCause' | 'effectAttempted'>,
): Extract<HomeDomainResult<never, TCode>, { ok: false }> {
    return Object.freeze({
        ok: false as const,
        failure: Object.freeze({
            kind,
            retryable,
            code,
            ...(details === undefined ? {} : { details }),
            ...(httpStatus === undefined ? {} : { httpStatus }),
            ...(metadata?.requestId === undefined ? {} : { requestId: metadata.requestId }),
            ...(metadata?.failureCause === undefined ? {} : { failureCause: metadata.failureCause }),
            ...(metadata?.effectAttempted === undefined ? {} : { effectAttempted: metadata.effectAttempted }),
        }),
    });
}

/** Reads a bounded code for a non-family adapter. Canonical family errors use the shared parser above. */
type HomeReadErrorSchema<TCode extends string = string> = StrictDomainSchema<{ error: TCode }>;

function readAdditionalTypedErrorCode<TCode extends string>(
    body: unknown,
    schema?: StrictDomainSchema<TCode>,
    routeSchema?: HomeReadErrorSchema<TCode>,
): TCode | null {
    if (typeof body !== 'object' || body === null) return null;
    const route = routeSchema?.safeParse(body);
    if (route?.success) return route.data.error;
    const raw = (body as { error?: unknown }).error;
    const domain = schema?.safeParse(raw);
    return domain?.success ? domain.data : null;
}

export function homeDomainFailureKindForHttpStatus(status: number, domainCode?: string | null): HomeDomainFailureKind {
    if (status === 400) return 'invalid';
    if (status === 401) return 'unauthorized';
    if (status === 403) return 'forbidden';
    // Typed resource refusals deliberately conceal existence from unauthorized
    // viewers. They prove the route answered, not that the Home needs an update.
    // teams_unavailable explicitly means the feature-gated route is absent.
    if (status === 404) return domainCode && domainCode !== 'teams_unavailable' ? 'forbidden' : 'unsupported';
    if (status === 409) return 'conflict';
    return 'unknown';
}

export function classifyHomeDomainHttpFailure<TCode extends string>(
    status: number,
    payload: unknown,
    schema?: StrictDomainSchema<TCode>,
    headerRequestId?: string | null,
    routeSchema?: HomeReadErrorSchema<TCode>,
): Extract<HomeDomainResult<never, TCode | HomeDomainErrorCode>, { ok: false }> {
    const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(status, payload);
    if (scopeDenial) return homeDomainFailure('forbidden', false, scopeDenial.errorCode, undefined, status, {
        ...scopeDenial, requestId: headerRequestId || scopeDenial.requestId,
    });

    // Correlation metadata belongs to the HTTP answer, outside the strict domain payload.
    const { requestId: bodyRequestId, ...domainBody } = payload !== null && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown> : {};
    const body = bodyRequestId === undefined ? payload : domainBody;
    const requestId = headerRequestId || (typeof bodyRequestId === 'string' && bodyRequestId ? bodyRequestId : undefined);
    const metadata = { requestId };
    const confirmedRollback = readHomeDomainConfirmedRollbackV1(status, body);
    if (confirmedRollback) {
        return homeDomainFailure(
            homeDomainFailureKindForHttpStatus(status, confirmedRollback.code),
            true,
            confirmedRollback.code,
            confirmedRollback.details,
            status,
            metadata,
        );
    }
    const domain = readHomeDomainActionErrorV1(body);
    if (domain) {
        // The shared Protocol parser is the sole authority for publishable
        // recovery details. Provider refusals additionally carry their own
        // validated retryability (not every retryable response is a 5xx).
        const retryable = domain.code === 'account_erasure_upload_pending'
            || domain.code === 'account_erasure_deployment_cleanup_required' || status >= 500 || (
            typeof domain.details === 'object'
            && domain.details !== null
            && 'retryable' in domain.details
            && domain.details.retryable === true
        );
        return homeDomainFailure(
            homeDomainFailureKindForHttpStatus(status, domain.code),
            retryable,
            domain.code,
            domain.details,
            status,
            metadata,
        );
    }
    const broker = parseActionExecuteFailure(body);
    if (broker && isBrokerErrorCode(broker.errorCode)) {
        return homeDomainFailure(homeDomainFailureKindForHttpStatus(status, broker.errorCode), status >= 500, broker.errorCode, broker.details, status, { ...broker, requestId });
    }
    const code = readAdditionalTypedErrorCode(body, schema, routeSchema);
    return homeDomainFailure(homeDomainFailureKindForHttpStatus(status, code), status >= 500 || status === 408 || status === 429, code, undefined, status, metadata);
}

// These are shared refusal codes used by ordinary Home read routes. Each
// route can also supply its own closed response schema.
const homeReadErrorCode = z.enum([
    'internal', 'invalid-params', 'not_found', 'not-found', 'forbidden', 'unauthorized', 'present_user_required',
]);

export function homeDomainReadError(
    status: number,
    body: unknown,
    requestId: string | null | undefined,
    operation: string,
    routeSchema?: HomeReadErrorSchema,
    routeCode?: string,
): HappyError {
    const { failure: refusal } = classifyHomeDomainHttpFailure<string>(status, body, homeReadErrorCode, requestId, routeSchema);
    const code = refusal.code ?? routeCode;
    const message = code === 'present_user_required'
        ? t('settingsActions.reasons.presentUserRequired')
        : `${operation} (${code ?? status})`;
    return new HappyError(message, refusal.retryable, {
        status, code, details: refusal.details, requestId: refusal.requestId,
        kind: refusal.kind === 'unauthorized' || refusal.kind === 'forbidden' ? 'auth' : 'server',
    });
}

export async function homeDomainReadResponseError(
    response: Response,
    operation: string,
    routeSchema?: HomeReadErrorSchema,
): Promise<HappyError> {
    let body: unknown;
    try {
        body = await response.json();
    } catch {
        body = null;
    }
    return homeDomainReadError(response.status, body, response.headers?.get?.('x-request-id'), operation, routeSchema);
}

/** Recover the wire refusal from a catalog's local availability error. */
export function rethrowHomeDomainReadRefusal(error: unknown): never {
    throw error instanceof Error && error.cause instanceof HappyError ? error.cause : error;
}

/** Preserve a full census refusal when the reused reader has no response error contract. */
export function withHomeDomainReadRefusal(
    request: ServerFetch,
    operation: string,
    options?: { routeSchema?: HomeReadErrorSchema; assertCurrent?: () => void },
): ServerFetch {
    return async (path, init, requestOptions) => {
        const response = await request(path, init, requestOptions);
        if (!response.ok) {
            options?.assertCurrent?.();
            throw await homeDomainReadResponseError(response, operation, options?.routeSchema);
        }
        return response;
    };
}

function isBrokerErrorCode(code: string | undefined): code is `broker_${string}` {
    return code?.startsWith('broker_') === true;
}
