import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import {
    areServerAccountScopesEqual,
    createServerAccountScope,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { createServerFetchAtEndpoint, type ServerFetchOptions, type ServerResponseRequest } from '@/sync/http/client';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/connectionManager';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { parseToken } from '@/utils/auth/parseToken';
import {
    bindCurrentAccountEncryptionObservation,
    captureAccountEncryptionObservationForHome,
    lendAccountEncryptionObservation,
    type AccountEncryptionObservationBinding,
} from '@/sync/http/accountEncryptionObservationBinding';
import {
    bindHttpConditionalTransportScope,
    lendHttpConditionalTransportScope,
} from '@/sync/api/httpConditionalCache';

import { resolveServerAccountRequestContext } from './resolveServerAccountRequestContext';
import { onceAsync } from './resolveServerScopedTransport';
import type {
    ResolvedServerAccountRequestContext,
} from './resolveServerAccountRequestContext';
import type { CapturedServerReadTransport } from './capturedServerReadTransport';

export { createCapturedServerReadTransport, type CapturedServerReadTransport } from './capturedServerReadTransport';

type ScopedServerAccountRequestContext = Extract<
    ResolvedServerAccountRequestContext,
    { scope: 'scoped' }
>;

export type ServerAccountRequestOptions = Readonly<Pick<ServerFetchOptions, 'onIssued' | 'retry' | 'requireBearer' | 'recoveryRead' | 'timeoutMs' | 'requestOrigin' | 'requestTraceId'>>;
export type ServerAccountResponseRequest = ServerResponseRequest<ServerAccountRequestOptions>;
type RawServerAccountRequest = (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) => Promise<Response>;

export function createServerRequestForExplicitServerScope(params: Readonly<{
    serverUrl: string;
    homeIdentityId?: string;
    runtimeOrigin?: string;
    token: string;
    serverId?: string;
    credentials?: AuthCredentials;
    accountEncryptionObservation?: AccountEncryptionObservationBinding;
    timeoutMs?: number;
    /**
     * A Home that owns its own bytes and has no origin a URL fetch can reach
     * (browser Iroh, Lane 06 A7.3/A7.4). When one is resolved, it — not the
     * canonical URL — is how this request travels; the URL keeps describing
     * identity, audience and logging exactly as it does for every other carrier.
     */
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
}>): ServerAccountResponseRequest {
    const credentials = params.credentials ?? { token: params.token };
    const endpointRequest = createServerFetchAtEndpoint({
        endpointUrl: params.serverUrl,
        ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
        ...(params.homeCarrier ? { homeCarrier: params.homeCarrier } : {}),
        ...(params.certificateEndpoint ? { certificateEndpoint: params.certificateEndpoint } : {}),
        serverId: params.serverId,
        credentials,
        accountEncryptionObservation: params.accountEncryptionObservation,
    });
    function request(path: string, init?: RequestInit, options?: ServerAccountRequestOptions): Promise<Response>;
    function request<T>(path: string, init: RequestInit | undefined, options: ServerAccountRequestOptions | undefined, consumeResponse: (response: Response) => Promise<T>): Promise<T>;
    async function request<T>(path: string, init?: RequestInit, options?: ServerAccountRequestOptions, consumeResponse?: (response: Response) => Promise<T>): Promise<Response | T> {
        const headers = new Headers(init?.headers);
        headers.set('Authorization', `Bearer ${params.token}`);
        if (params.homeCarrier || params.certificateEndpoint || options?.retry === 'none') {
            // The canonical HTTP owner composes semantic carriers and explicit
            // no-retry requests. Supply its scoped credential and request policy
            // here instead of parking user Retry on passive reachability.
            const requestInit = { ...init, method: init?.method ?? 'GET', headers };
            const requestOptions = { ...options, retry: 'none' as const };
            return consumeResponse ? await endpointRequest(path, requestInit, requestOptions, consumeResponse)
                : await endpointRequest(path, requestInit, requestOptions);
        }
        const requestParams = {
            serverUrl: params.serverUrl,
            ...(params.homeIdentityId ? { homeIdentityId: params.homeIdentityId } : {}),
            token: params.token,
            url: `${params.runtimeOrigin ?? params.serverUrl}${path}`,
            ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
            ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
            ...(options?.recoveryRead !== undefined ? { recoveryRead: options.recoveryRead } : {}),
            init: {
                ...init,
                method: init?.method ?? 'GET',
                headers,
            },
            ...(options?.onIssued ? { onIssued: options.onIssued } : {}),
            ...(options?.requestOrigin ? { requestOrigin: options.requestOrigin } : {}),
            ...(options?.requestTraceId ? { requestTraceId: options.requestTraceId } : {}),
        };
        return consumeResponse ? await runtimeFetchWithServerReachability(requestParams, consumeResponse)
            : await runtimeFetchWithServerReachability(requestParams);
    }
    return lendHttpConditionalTransportScope(lendAccountEncryptionObservation(request, endpointRequest), endpointRequest);
}

export type ServerAccountRequestAuthority = Readonly<{
    scope: ServerAccountScope;
    context: ScopedServerAccountRequestContext;
    /** Runtime captures expose neutral physical reads; opaque injected requests remain unshared. */
    readTransport?: CapturedServerReadTransport;
    request: (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) => Promise<Response>;
    release: () => Promise<void>;
    /**
     * Moves this authority's physical carrier release to a pooled socket
     * acquisition. After this succeeds, `release` no longer owns a carrier and
     * cannot tear it down while a pooled logical socket still uses it.
     */
    transferCarrierCustody?: () => () => Promise<void>;
}>;

export function createServerRequestForResolvedServerScope(params: Readonly<{ context: ResolvedServerAccountRequestContext; activeRequest: ServerAccountResponseRequest }>): ServerAccountResponseRequest;
export function createServerRequestForResolvedServerScope(params: Readonly<{ context: ResolvedServerAccountRequestContext; activeRequest: RawServerAccountRequest }>): RawServerAccountRequest;
export function createServerRequestForResolvedServerScope(params: Readonly<{
    context: ResolvedServerAccountRequestContext;
    activeRequest: ServerAccountResponseRequest | RawServerAccountRequest;
}>): ServerAccountResponseRequest | RawServerAccountRequest {
    if (params.context.scope === 'active') return params.activeRequest;
    const homeIdentityId = resolvePortableServerIdentityForRoutingId(params.context.targetServerId);
    return createServerRequestForExplicitServerScope({
            serverUrl: params.context.targetServerUrl,
            ...(homeIdentityId ? { homeIdentityId } : {}),
            ...(params.context.runtimeOrigin ? { runtimeOrigin: params.context.runtimeOrigin } : {}),
            token: params.context.token,
            serverId: params.context.targetServerId,
            credentials: params.context.credentials,
            accountEncryptionObservation: params.context.accountEncryptionObservation,
            timeoutMs: params.context.timeoutMs,
            // The resolved transport already decided how this Home is reached;
            // dropping its carrier here would send every account-scoped request
            // to an origin an ingress-less Home does not have.
            ...(params.context.homeCarrier ? { homeCarrier: params.context.homeCarrier } : {}),
            ...(params.context.certificateEndpoint ? { certificateEndpoint: params.context.certificateEndpoint } : {}),
    });
}

export function createServerRequestWithServerScope(params: Readonly<{
    serverId?: string | null;
    timeoutMs?: number;
    preferScoped?: boolean;
    activeRequest: RawServerAccountRequest;
}>): (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) => Promise<Response> {
    const request = async (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) => {
        if (isDemoRuntimeInstalled()) return runtimeFetch(path, init);
        const context = await resolveServerAccountRequestContext({
            serverId: params.serverId ?? null,
            ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
            ...(params.preferScoped === true ? { preferScoped: true } : {}),
        });
        try {
            const response = await createServerRequestForResolvedServerScope({
                context,
                activeRequest: params.activeRequest,
            })(path, init, options);
            if (context.scope === 'active') return response;

            // A scoped Iroh origin is lease-backed. Buffer these JSON/control
            // responses before releasing the lease so callers can consume the
            // returned Response without racing tunnel teardown.
            return await bufferResponse(response);
        } finally {
            if (context.scope === 'scoped') await releaseCompletedServerRequest(context);
        }
    };
    const explicitServerId = params.serverId?.trim();
    if (explicitServerId) {
        const profile = getServerProfileById(explicitServerId);
        const endpointUrl = profile?.canonicalServerUrl ?? profile?.serverUrl;
        return bindHttpConditionalTransportScope(request, {
            serverId: explicitServerId,
            ...(endpointUrl ? { endpointUrl } : {}),
        });
    }
    return lendHttpConditionalTransportScope(request, params.activeRequest);
}

type ServerAccountRequestTarget =
    | Readonly<{ scope: ServerAccountScope; serverId?: never }>
    | Readonly<{ serverId: string; scope?: never }>;

type CaptureServerAccountRequestParams = ServerAccountRequestTarget & Readonly<{
    activeRequest: RawServerAccountRequest;
}> & Pick<Parameters<typeof resolveServerAccountRequestContext>[0], 'signal' | 'networkMode' | 'prepareRequest'>;

export async function captureServerRequestAuthorityForServerAccountScope(params: CaptureServerAccountRequestParams): Promise<ServerAccountRequestAuthority> {
    const serverId = params.scope?.serverId ?? params.serverId;
    if (!serverId?.trim()) throw new Error('Account-scoped request requires an explicit Home');
    const context = await resolveServerAccountRequestContext({
        serverId,
        preferScoped: true,
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.networkMode ? { networkMode: params.networkMode } : {}),
        ...(params.prepareRequest ? { prepareRequest: params.prepareRequest } : {}),
    });
    if (context.scope !== 'scoped') {
        throw new Error('Account-scoped request did not resolve to scoped credentials');
    }
    const resolvedScope = createServerAccountScope(context.targetServerId, context.targetAccountId);
    if (!resolvedScope || (params.scope && !areServerAccountScopesEqual(resolvedScope, params.scope))) {
        await releaseCompletedServerRequest(context);
        throw new Error('Account-scoped request authenticated account does not match requested scope');
    }
    // Release ownership must survive a rejection: coalesce concurrent callers,
    // propagate the first rejection, and retry the underlying release on the
    // next explicit call instead of losing custody before the await resolves.
    let carrierRelease: (() => Promise<void>) | null = onceAsync(async () => {
        await context.release?.();
    });
    let authorityReleaseInFlight: Promise<void> | null = null;
    const release = async (): Promise<void> => {
        if (!carrierRelease) return;
        authorityReleaseInFlight ??= carrierRelease().then(
            () => {
                carrierRelease = null;
                authorityReleaseInFlight = null;
            },
            (error: unknown) => {
                authorityReleaseInFlight = null;
                throw error;
            },
        );
        await authorityReleaseInFlight;
    };
    const transferCarrierCustody = (): (() => Promise<void>) => {
        if (!carrierRelease || authorityReleaseInFlight) {
            throw new Error('Server Account request authority carrier custody is no longer available');
        }
        const transferredRelease = carrierRelease;
        carrierRelease = null;
        return transferredRelease;
    };
    const request = createServerRequestForResolvedServerScope({ context, activeRequest: params.activeRequest });
    const prepareRequest = params.prepareRequest;
    const preparedRequest: RawServerAccountRequest = prepareRequest
        ? async (path, init, options) => request(path, await prepareRequest(path, init), options)
        : request;
    return {
        scope: resolvedScope,
        context,
        ...(context.readTransport ? { readTransport: context.readTransport } : {}),
        request: preparedRequest !== request
            ? lendHttpConditionalTransportScope(
                context.credentials ? lendAccountEncryptionObservation(preparedRequest, request) : preparedRequest,
                request,
            )
            : preparedRequest,
        release,
        transferCarrierCustody,
    };
}

export async function runWithServerRequestAuthorityForServerAccountScope<TResult>(params: CaptureServerAccountRequestParams, operation: (authority: ServerAccountRequestAuthority) => Promise<TResult>): Promise<TResult> {
    const authority = await captureServerRequestAuthorityForServerAccountScope(params);
    try {
        return await operation(authority);
    } finally {
        await releaseCompletedServerRequest(authority);
    }
}

/** Response bytes stay under the same lease as the Account-authenticated request. */
export function createServerRequestForServerAccountScope(params: Readonly<{
    scope: ServerAccountScope;
    activeRequest: RawServerAccountRequest;
}>): (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) => Promise<Response> {
    const request = (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) =>
        runWithServerRequestAuthorityForServerAccountScope(params, async (authority) => {
            return await bufferResponse(await authority.request(path, init, options));
        });
    const boundProfile = getServerProfileById(params.scope.serverId);
    const boundEndpointUrl = boundProfile?.canonicalServerUrl ?? boundProfile?.serverUrl;
    bindHttpConditionalTransportScope(request, {
        serverId: params.scope.serverId,
        ...(boundEndpointUrl ? { endpointUrl: boundEndpointUrl } : {}),
    });
    return bindCurrentAccountEncryptionObservation(request, (credentials) => {
        if (readCredentialAuthorityKind(credentials.token) === 'api_token') return null;
        let accountId: string;
        try {
            accountId = parseToken(credentials.token);
        } catch {
            return null;
        }
        if (accountId !== params.scope.accountId) return null;
        const profile = getServerProfileById(params.scope.serverId);
        let endpointUrl = profile?.canonicalServerUrl ?? profile?.serverUrl ?? null;
        if (!endpointUrl) {
            const active = getAppliedActiveServerSnapshot();
            if (active.serverUrl && areServerProfileIdentifiersEquivalent(params.scope.serverId, active.serverId)) {
                endpointUrl = active.serverUrl;
            }
        }
        if (!endpointUrl) return null;
        return captureAccountEncryptionObservationForHome({
            serverId: params.scope.serverId,
            endpointUrl,
            credentials,
        }) ?? null;
    });
}

/** Resolves an explicitly disposable authority; callers must release it. */
export async function resolveServerRequestForServerAccountScope(params: Readonly<{
    scope: ServerAccountScope;
    activeRequest: RawServerAccountRequest;
}>): Promise<ServerAccountRequestAuthority> {
    return await captureServerRequestAuthorityForServerAccountScope(params);
}
