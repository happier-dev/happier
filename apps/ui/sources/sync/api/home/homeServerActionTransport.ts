import {
    readHomeDomainActionErrorV1,
    type HomeDomainActionErrorCodeV1,
} from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';

import { withVerifiedHomeCertificateTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithHomeCredentialRequestSignal } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { createServerFetchAtEndpoint, type ServerFetch, type ServerFetchOptions } from '@/sync/http/client';
import { invalidateHomeAccountReadJoins } from '@/sync/runtime/orchestration/homeAccountChange';
import { isLegacyHomeAccountToken, readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import {
    TEAM_DIRECTORY_PAGE_LIMIT_MAX_V1, TEAM_SUMMARIES_READ_BATCH_PATH_V1, TeamSummariesReadBatchResultV1Schema,
} from '@happier-dev/protocol/teams/projections';
import {
    LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1,
    TEAM_GROUPS_LIST_BATCH_MAX_TEAMS_V1,
    TEAM_GROUPS_LIST_BATCH_PATH_V1,
    TeamGroupsListBatchResultV1Schema,
    teamErrorHttpStatusV1,
    type TeamGroupsListBatchItemInputV1,
    type TeamGroupsListInputV1,
} from '@happier-dev/protocol/teams';
import { createScopedBatchResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { isAbortError } from '@/sync/http/abortError';

/**
 * The Home family's client transport.
 *
 * It carries a Home-governance or Team intent to one exact Home over the
 * existing server-Account request authority: that owner resolves the Home
 * profile, credential, carrier and Iroh lease, and it — not this module —
 * decides whether the credential authenticates the requested Account. Nothing
 * here re-decides reachability, credentials or authorization, so there is no
 * second transport or authority owner for the Home family.
 *
 * The Home is captured before any await, so focusing another Home mid-flight can
 * never retarget an in-flight request or publish its result under another Home.
 */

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
type StrictDomainSchema<TValue> = Readonly<{
    safeParse: (value: unknown) => { success: true; data: TValue } | { success: false };
}>;

function failure<TCode extends string = HomeDomainErrorCode>(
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
function readAdditionalTypedErrorCode<TCode extends string>(
    body: unknown,
    schema?: StrictDomainSchema<TCode>,
): TCode | null {
    if (typeof body !== 'object' || body === null) return null;
    const raw = (body as { error?: unknown }).error;
    const domain = schema?.safeParse(raw);
    return domain?.success ? domain.data : null;
}

async function readJsonBody(response: Response, requireCompleteBody = false): Promise<unknown> {
    const text = requireCompleteBody && response.ok ? await response.text() : await response.text().catch(() => '');
    try {
        return text.length > 0 ? JSON.parse(text) : null;
    } catch {
        return null;
    }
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

export { classifyAnswer as classifyHomeDomainHttpFailure };

function classifyAnswer<TCode extends string>(
    status: number,
    payload: unknown,
    schema?: StrictDomainSchema<TCode>,
    headerRequestId?: string | null,
): Extract<HomeDomainResult<never, TCode | HomeDomainErrorCode>, { ok: false }> {
    const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(status, payload);
    if (scopeDenial) return failure('forbidden', false, scopeDenial.errorCode, undefined, status, {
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
        return failure(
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
        return failure(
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
        return failure(homeDomainFailureKindForHttpStatus(status, broker.errorCode), status >= 500, broker.errorCode, broker.details, status, { ...broker, requestId });
    }
    const code = readAdditionalTypedErrorCode(body, schema);
    return failure(homeDomainFailureKindForHttpStatus(status, code), status >= 500 || status === 408 || status === 429, code, undefined, status, metadata);
}

function isBrokerErrorCode(code: string | undefined): code is `broker_${string}` {
    return code?.startsWith('broker_') === true;
}

type TeamBatchAnswer = Readonly<{ status: number; body: unknown }>;
const teamBatchReads = createScopedBatchResolutionSingleFlight<TeamBatchAnswer | undefined>();

function readTeamSummaryBatch(readTransport: CapturedServerReadTransport, teamId: string, signal?: AbortSignal) {
    return teamBatchReads.run('team-summaries-v1', [teamId], async (ids, sharedSignal, publish) => {
        const results = new Map<string, TeamBatchAnswer | undefined>();
        if (ids.length === 1) return new Map([[ids[0]!, undefined]]);
        for (let start = 0; start < ids.length; start += TEAM_DIRECTORY_PAGE_LIMIT_MAX_V1) {
            const teamIds = ids.slice(start, start + TEAM_DIRECTORY_PAGE_LIMIT_MAX_V1);
            const chunk = await readTransport.read(TEAM_SUMMARIES_READ_BATCH_PATH_V1, {
                method: 'POST',
                headers: { 'content-type': 'application/json', Accept: LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 },
                body: JSON.stringify({ v: 1, teamIds }), signal: sharedSignal,
            }, undefined, async response => {
                const body = await readJsonBody(response);
                const forAll = (answer: TeamBatchAnswer) => new Map(teamIds.map(id => [id, answer]));
                if (!response.ok) return forAll({ status: response.status, body });
                const batch = TeamSummariesReadBatchResultV1Schema.safeParse(body);
                const remaining = new Set(teamIds);
                const rows = new Map<string, TeamBatchAnswer>();
                for (const row of batch.success ? batch.data.results : []) {
                    const id = 'error' in row ? row.teamId : row.id;
                    if (!remaining.delete(id)) return forAll({ status: 200, body: null });
                    rows.set(id, 'error' in row ? { status: teamErrorHttpStatusV1(row.error), body: { error: row.error } }
                        : { status: 200, body: row });
                }
                return remaining.size ? forAll({ status: 200, body: null }) : rows;
            });
            for (const [id, result] of chunk) results.set(id, result);
            publish(chunk);
        }
        return results;
    }, { scope: [readTransport.scope ?? readTransport.key, readTransport.key], signal });
}

type BatchableTeamRead =
    | Readonly<{ kind: 'summary'; teamId: string }>
    | Readonly<{ kind: 'groups'; query: TeamGroupsListInputV1 }>;

async function readTeamGroupsBatch(
    readTransport: CapturedServerReadTransport,
    query: TeamGroupsListInputV1,
    signal?: AbortSignal,
): Promise<TeamBatchAnswer | undefined> {
    const { teamId, archived, limit, cursor } = query;
    const id = JSON.stringify({ teamId, limit, cursor: cursor ?? undefined } satisfies TeamGroupsListBatchItemInputV1);
    const answers = await teamBatchReads.run('team-groups-v1:' + archived, [id], async (ids, sharedSignal, publish) => {
        const results = new Map<string, TeamBatchAnswer | undefined>();
        if (ids.length === 1) return new Map([[ids[0]!, undefined]]);
        for (let start = 0; start < ids.length; start += TEAM_GROUPS_LIST_BATCH_MAX_TEAMS_V1) {
            const keys = ids.slice(start, start + TEAM_GROUPS_LIST_BATCH_MAX_TEAMS_V1);
            // The local keys are serialized from admitted queries. The batch echoes Team ids in request order.
            const items = keys.map(key => JSON.parse(key) as TeamGroupsListBatchItemInputV1);
            const chunk = await readTransport.read(TEAM_GROUPS_LIST_BATCH_PATH_V1, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ v: 1, archived, items }), signal: sharedSignal,
            }, undefined, async response => {
                const forAll = (answer: TeamBatchAnswer | undefined) => new Map(keys.map(key => [key, answer]));
                if (response.status === 404) return forAll(undefined);
                const body = await readJsonBody(response);
                if (!response.ok) return forAll({ status: response.status, body });
                const batch = TeamGroupsListBatchResultV1Schema.safeParse(body);
                if (!batch.success) return forAll({ status: 200, body: null });
                const rows = batch.data.results;
                if (rows.length !== items.length || rows.some((row, index) => row.teamId !== items[index]?.teamId)) {
                    return forAll(undefined);
                }
                return new Map(keys.map((key, index): [string, TeamBatchAnswer] => {
                    const row = rows[index]!;
                    return [key, row.ok
                        ? { status: 200, body: { items: row.items, nextCursor: row.nextCursor } }
                        : { status: teamErrorHttpStatusV1(row.error), body: { error: row.error } }];
                }));
            });
            for (const [key, answer] of chunk) results.set(key, answer);
            publish(chunk);
        }
        return results;
    }, { scope: [readTransport.scope ?? readTransport.key, readTransport.key], signal });
    return answers.get(id);
}

export type HomeDomainRequestAuthority = Readonly<{
    request: ServerFetch;
    assertCurrent: () => void;
    /** The Action's captured carrier keeps ownership through body consumption. */
    requestWithResponse?: <T>(path: string, init: RequestInit, options: ServerFetchOptions,
        consume: (response: Response) => Promise<T>) => Promise<T>;
    credentials?: AuthCredentials;
    expectedServerUrl?: string;
    prepareRequest?: (path: string, init: RequestInit) => Promise<RequestInit | undefined>;
    readTransport?: CapturedServerReadTransport;
    isAccountCurrent?: () => boolean;
}>;

export async function requestHomeDomain<TValue, TCode extends string = HomeDomainErrorCode>(params: Readonly<{
    /** The exact Home and Account this intent belongs to, captured by the caller. */
    scope: ServerAccountScope;
    /** The Home-local domain path declared by this operation's Action row. */
    path: string;
    /** Exact method declared by the Action row; defaults preserve direct callers. */
    method?: string;
    /** The strict domain input. Home-local ids only; never a client Home id. */
    input: unknown;
    schema: StrictDomainSchema<TValue>;
    /** Additional bounded codes owned by the called domain family. */
    errorSchema?: StrictDomainSchema<TCode>;
    /** The row/domain's side-effect class; required so response loss is never guessed. */
    effect: 'read' | 'write';
    /** Optional request preference named by the called domain's own contract. */
    preference?: Readonly<{ headerName: string; headerValue: string }>;
    /** The operator's TLS connection supplies the evidence for this read. */
    certificateEvidence?: true;
    /** An admitted UI Team read eligible for a negotiated physical batch. */
    batchableTeamRead?: BatchableTeamRead;
    signal?: AbortSignal;
    /** An Agent, plugin or caller-authored document's invocation: the Home must not treat it as the person. */
    authorityCeiling?: 'account_automation';
    /** Borrows an already admitted Account lifetime; never captures another authority. */
    requestAuthority?: HomeDomainRequestAuthority;
    projectCurrentAccountResult?: (result: HomeDomainResult<TValue, TCode | HomeDomainErrorCode>) => void;
}>): Promise<HomeDomainResult<TValue, TCode | HomeDomainErrorCode>> {
    let issued = false;
    const requestAuthority = params.requestAuthority;
    const connectionRequired = (): HomeDomainResult<TValue, HomeDomainErrorCode> => {
        const answer = params.schema.safeParse({ status: 'unavailable', reason: 'connection_required' });
        return answer.success ? { ok: true, value: answer.data } : failure('invalid', false);
    };
    const projectResult = (result: HomeDomainResult<TValue, TCode | HomeDomainErrorCode>) => {
        try {
            params.projectCurrentAccountResult?.(result);
        } catch {
            console.warn('Failed to apply a settled Home Action result to local state');
        }
        return result;
    };
    try {
        if (params.certificateEvidence && !requestAuthority) return connectionRequired();
        const carry = async (authority: Readonly<{ request: ServerFetch }>
            & Partial<Pick<ServerAccountRequestAuthority, 'context' | 'readTransport'>>) => {
            params.requestAuthority?.assertCurrent();
            const credentials = params.requestAuthority?.credentials ?? authority.context?.credentials;
            const teamRead = params.batchableTeamRead;
            if (teamRead && authority.readTransport && credentials
                && readCredentialAuthorityKind(credentials.token) === 'account' && !isLegacyHomeAccountToken(credentials.token)) {
                const answer = teamRead.kind === 'groups'
                    ? await readTeamGroupsBatch(authority.readTransport, teamRead.query, params.signal)
                    : (await readTeamSummaryBatch(authority.readTransport, teamRead.teamId, params.signal)).get(teamRead.teamId);
                params.requestAuthority?.assertCurrent();
                if (answer) {
                    if (answer.status !== 200) return classifyAnswer<TCode>(answer.status, answer.body, params.errorSchema);
                    const parsed = params.schema.safeParse(answer.body);
                    return parsed.success ? { ok: true as const, value: parsed.data } : failure('invalid', false);
                }
            }
            const optionalHeaders = params.authorityCeiling || params.preference ? {
                ...(params.authorityCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: params.authorityCeiling } : {}),
                ...(params.preference ? { [params.preference.headerName]: params.preference.headerValue } : {}),
            } : null;
            const init: RequestInit = {
                method: params.method ?? 'POST',
                ...(params.input === undefined ? (optionalHeaders ? { headers: optionalHeaders } : {}) : {
                    headers: { 'content-type': 'application/json', ...optionalHeaders },
                    body: JSON.stringify(params.input),
                }),
                ...(params.signal ? { signal: params.signal } : {}),
            };
            const options: ServerFetchOptions = { recoveryRead: params.effect === 'read' ? 'unbounded' : false, onIssued: () => {
                issued = true;
                if (params.effect === 'write') invalidateHomeAccountReadJoins(params.scope.serverId);
            } };
            const consume = async (response: Response): Promise<HomeDomainResult<TValue, TCode | HomeDomainErrorCode>> => {
                const body = await readJsonBody(response, params.effect === 'write');
                // An Action's write acknowledgement settles to the original
                // invoker. Reads still require custody through body completion.
                if (!params.requestAuthority?.requestWithResponse || params.effect === 'read') {
                    params.requestAuthority?.assertCurrent();
                }
                if (!response.ok) {
                    return classifyAnswer<TCode>(response.status, body, params.errorSchema, response.headers.get('x-request-id'));
                }
                const parsed = params.schema.safeParse(body);
                return parsed.success ? Object.freeze({ ok: true as const, value: parsed.data })
                    : failure<HomeDomainErrorCode>('invalid', false, null, undefined, response.status);
            };
            if (params.certificateEvidence) {
                if (!requestAuthority?.credentials) return connectionRequired();
                const { credentials } = requestAuthority;
                const result = await withVerifiedHomeCertificateTarget({
                    serverId: params.scope.serverId, expectedServerUrl: requestAuthority.expectedServerUrl, signal: params.signal,
                    reuseVerifiedHttps: true,
                }, async (target, certificateEndpoint) => {
                    requestAuthority.assertCurrent();
                    const prepared = await requestAuthority.prepareRequest?.(params.path, init) ?? init;
                    requestAuthority.assertCurrent();
                    const request = createServerFetchAtEndpoint({
                        endpointUrl: target.applicationUrl,
                        serverId: target.serverIdentityId,
                        credentials,
                        ...(certificateEndpoint ? { certificateEndpoint } : {}),
                        ...(params.signal ? { signal: params.signal } : {}),
                        ...(requestAuthority.isAccountCurrent ? { isCurrent: requestAuthority.isAccountCurrent } : {}),
                    });
                    return await request(params.path, { ...prepared, redirect: 'error' }, { ...options, retry: 'none' }, consume);
                });
                if ('ok' in result) return result;
                if (result.reason === 'connection') return failure<HomeDomainErrorCode>('unreachable', true);
                return result.gatewayUrl ? failure<HomeDomainErrorCode>('unreachable', false, null, { gatewayUrl: result.gatewayUrl }) : connectionRequired();
            }
            return params.requestAuthority?.requestWithResponse
                ? await params.requestAuthority.requestWithResponse(params.path, init, options, consume)
                : await consume(await authority.request(params.path, init, options));
        };
        if (requestAuthority) {
            const result = await carry(requestAuthority);
            return requestAuthority.isAccountCurrent?.() === true ? projectResult(result) : result;
        }
        const requestScoped = () => runWithServerRequestAuthorityForServerAccountScope({
            scope: params.scope,
            // A Home-family intent is always explicitly addressed. Falling back
            // to the focused Home would silently retarget it.
            activeRequest: async () => {
                throw new Error('Home domain requests require an explicit Home target');
            },
        }, carry);
        if (!params.projectCurrentAccountResult) return await requestScoped();
        return await runWithHomeCredentialRequestSignal(params.scope.serverId, async (credentialSignal) => {
            const result = await requestScoped();
            return credentialSignal.aborted ? result : projectResult(result);
        });
    } catch (error) {
        // Cancellation is the caller's own supersession, not a Home failure.
        if (params.signal?.aborted || isAbortError(error)) throw error;
        // Before `onIssued`, authority/carrier failure proves no mutation was
        // accepted. After dispatch, a write may have committed even if its
        // response was lost; reads remain safe to repeat. The account-match
        // decision itself stays with the request-authority owner.
        return params.effect === 'write' && classifyHttpMutationRequestFailure({ error, issued, signal: params.signal }) === 'outcome_unknown'
            ? failure('outcome_unknown', false)
            : failure('unreachable', true);
    } finally {
        // A read begun during an issued write cannot serve later demand, even
        // when its acknowledgement was lost. This asserts no committed event.
        if (issued && params.effect === 'write') invalidateHomeAccountReadJoins(params.scope.serverId);
    }
}
