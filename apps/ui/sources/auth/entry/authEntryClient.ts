import {
    AUTH_ENTRY_RESPONSE_MAX_UTF8_BYTES_V1,
    AuthEntryProjectionV1AnswerSchema,
    type AuthEntryRequestV1,
    type AuthEntryProjectionV1,
} from '@happier-dev/protocol/auth/entry';

import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeClientCertificateFailure, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createServerFetchAtEndpoint, serverFetch } from '@/sync/http/client';
import { readBoundedJsonResponse, type HomeResponseIncompatibleCause } from '@/sync/api/capabilities/decodeBoundedJsonResponse';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

export type AuthEntryFetchResult =
    | Readonly<{ kind: 'ready'; projection: AuthEntryProjectionV1 }>
    | Readonly<{ kind: 'unsupported' }>
    | Readonly<{ kind: 'incompatible'; cause: HomeResponseIncompatibleCause }>
    | Readonly<{ kind: 'unavailable'; retryable?: true; certificateFailure?: HomeClientCertificateFailure }>;

export type HomeAuthEntryFetchResult = AuthEntryFetchResult;

type HomeAuthEntryProjection = Extract<AuthEntryProjectionV1, { scope: { kind: 'home' } }>;
export type HomeAuthEntryRefusal = Exclude<HomeAuthEntryProjection, { state: 'ready' }>;

export function isHomeAuthEntryProjection(projection: AuthEntryProjectionV1): projection is HomeAuthEntryProjection {
    return projection.scope.kind === 'home';
}

export function readHomeAuthEntryRefusal(result: HomeAuthEntryFetchResult): HomeAuthEntryRefusal | undefined {
    if (result.kind !== 'ready' || !isHomeAuthEntryProjection(result.projection)) return undefined;
    return result.projection.state === 'ready' ? undefined : result.projection;
}

type AuthEntryTransportInput = Readonly<{
    endpointUrl?: string;
    runtimeOrigin?: string | null;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    serverId?: string;
    /**
     * Ask as this exact already-authenticated Account.
     *
     * The credential is never ambient: it is resolved by the canonical
     * server-Account request authority, which also refuses to answer if the
     * resolved Account is not the requested one. Omit the scope for a public
     * entry read. An unresolved exact Account request is unavailable.
     */
    accountScope?: ServerAccountScope;
    signal?: AbortSignal;
}>;

type HomeAuthEntryRequest = Extract<AuthEntryRequestV1, { scope: { kind: 'home' } }>;
/** Only the Home's own entry takes more than a destination; the others differ in their scope alone. */
type DestinationAuthEntryRequest = Exclude<AuthEntryRequestV1, HomeAuthEntryRequest>;
type AuthEntryRequestInput = Omit<HomeAuthEntryRequest, 'v'>
    | Readonly<{ scope: DestinationAuthEntryRequest['scope']; purpose?: DestinationAuthEntryRequest['purpose'] }>;

async function decodeAuthEntryResponse(response: Response): Promise<AuthEntryFetchResult> {
    if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { kind: 'unsupported' };
    }
    if (!response.ok) return response.status >= 500 ? { kind: 'unavailable', retryable: true } : { kind: 'unavailable' };
    const read = await readBoundedJsonResponse(response, AUTH_ENTRY_RESPONSE_MAX_UTF8_BYTES_V1);
    if (!read.ok) return { kind: 'incompatible', cause: read.cause };
    const parsed = AuthEntryProjectionV1AnswerSchema.safeParse(read.value);
    return parsed.success
        ? { kind: 'ready', projection: parsed.data }
        : { kind: 'incompatible', cause: 'schema' };
}

async function readAuthEntry(send: (onIssued: () => void) => Promise<AuthEntryFetchResult>): Promise<AuthEntryFetchResult> {
    let issued = false;
    try {
        return await send(() => { issued = true; });
    } catch (error) {
        const certificateFailure = readHomeClientCertificateFailure(error);
        if (certificateFailure) return { kind: 'unavailable', certificateFailure };
        return issued ? { kind: 'unavailable', retryable: true } : { kind: 'unavailable' };
    }
}

export async function fetchAuthEntry(
    input: AuthEntryTransportInput & AuthEntryRequestInput,
): Promise<AuthEntryFetchResult> {
    if (input.scope.kind !== 'home' && !input.endpointUrl) return { kind: 'unavailable' };
    const init: RequestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            v: 1,
            scope: input.scope,
            ...(input.purpose && input.purpose !== 'home' ? { purpose: input.purpose } : {}),
            ...(input.scope.kind === 'home' && 'email' in input && input.email !== undefined
                ? { email: input.email }
                : {}),
        }),
        ...(input.signal ? { signal: input.signal } : {}),
    };

    if (input.accountScope) {
        try {
            return await runWithServerRequestAuthorityForServerAccountScope({
                scope: input.accountScope,
                ...(input.signal ? { signal: input.signal } : {}),
                // An entry projection is always explicitly addressed. Falling back
                // to the focused Home would ask a different Home about this Team.
                activeRequest: async () => {
                    throw new Error('Auth entry requires an explicit Home target');
                },
            }, async (authority) => await readAuthEntry(
                async (onIssued) => await decodeAuthEntryResponse(await authority.request('/v1/auth/entry', init, { onIssued, retry: 'none', requireBearer: true })),
            ));
        } catch {
            // An exact Account request must never degrade to an anonymous
            // projection: that could present weaker, misleading admission
            // actions for the requested identity.
            return { kind: 'unavailable' };
        }
    }

    const request = input.endpointUrl
        ? createServerFetchAtEndpoint({
            endpointUrl: input.endpointUrl,
            ...(input.runtimeOrigin ? { runtimeOrigin: input.runtimeOrigin } : {}),
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
            ...(input.certificateEndpoint ? { certificateEndpoint: input.certificateEndpoint } : {}),
            ...(input.serverId ? { serverId: input.serverId } : {}),
            credentials: null,
            ...(input.signal ? { signal: input.signal } : {}),
        })
        : serverFetch;
    return await readAuthEntry((onIssued) => request(
        '/v1/auth/entry', init, { includeAuth: false, retry: 'none', onIssued }, decodeAuthEntryResponse,
    ));
}

export async function fetchHomeAuthEntry(
    input: AuthEntryTransportInput & Omit<HomeAuthEntryRequest, 'v' | 'scope'> = {},
): Promise<HomeAuthEntryFetchResult> {
    return await fetchAuthEntry({ ...input, scope: { kind: 'home' } });
}
