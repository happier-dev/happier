import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk';
import { createServerFetchAtEndpoint, StaleServerGenerationError, type ServerFetchOptions, type ServerResponseRequest } from '@/sync/http/client';
import type { AcquiredHomeCarrier } from '@/sync/runtime/homeCarrierPolicy';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { captureHomeCredentialRecovery, readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import type { AccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import { bindHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';

import { resolveServerScopedTransport } from './resolveServerScopedTransport';

const transportsWithRequestPreparation = new WeakSet<CapturedServerReadTransport>();

export function hasCapturedRequestPreparation(transport: CapturedServerReadTransport): boolean {
    return transportsWithRequestPreparation.has(transport);
}

/** Physical read binding only. Every borrower still admits its own authority and result. */
export type CapturedServerReadTransport = Readonly<{
    /** Captured Home for per-server protocol negotiation; absent on legacy adapters. */
    serverId?: string;
    /** Existing prepared configuration lifetime; not a borrower or an authorization verdict. */
    scope?: object;
    /** Snapshot once per acquisition; a Home wake separates later demand from incumbent reads. */
    key: string;
    /** Canonical Home+Account+endpoint key shared across prepared and profile transports when no per-request proof is attached. */
    readonly sharedReadKey?: string;
    read<T>(path: string, init: RequestInit | undefined, options: ServerFetchOptions | undefined,
        consumeResponse: (response: Response) => Promise<T>): Promise<T>;
}>;

/**
 * Use the captured request owner's exact profile/credential inputs, but not one
 * borrower's cancellation closure. The pending owner supplies the shared signal
 * and owns its cancellation lifetime. Response consumption retains the
 * acquired carrier; returning a raw Response here would release it too early.
 */
type CapturedProfile = Parameters<typeof resolveServerScopedTransport>[0]['profile'];
export type CapturedServerRequestPreparation = (path: string, init: RequestInit | undefined) => Promise<RequestInit | undefined>;
type PreparedReadTransport = Readonly<{
    endpointUrl: string;
    runtimeOrigin?: string;
    carrier?: 'https' | 'iroh';
    homeCarrier?: HomeCarrier | null;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    generation: number;
    request: ServerResponseRequest;
    scope?: object;
}>;

export function createCapturedServerReadTransport(params: Readonly<{
    serverId: string;
    credentials: AuthCredentials;
    inheritedCredentialToken?: string;
    accountEncryptionObservation?: AccountEncryptionObservationBinding;
    superviseReachability?: boolean;
    isCurrent?: () => boolean;
    onCarrier?: (verdict: AcquiredHomeCarrier) => void;
    onAuthenticationRefusal?: (response: Response) => Promise<void>;
    /** An admitted finite invocation retains its own HTTP proof and read scope. */
    prepareRequest?: CapturedServerRequestPreparation;
} & ({ profile: CapturedProfile; prepared?: never } | { prepared: PreparedReadTransport; profile?: CapturedProfile })>): CapturedServerReadTransport {
    const serverId = resolveServerProfileScopeIdForIdentifier(params.serverId);
    if (params.prepared) {
        const prepared = params.prepared;
        // The prepared request already owns the incumbent carrier and its
        // configuration retirement fence. Never resolve a staged profile here.
        const canonicalEndpoint = canonicalizeServerUrl(prepared.endpointUrl);
        const credScopeKey = resolveAuthCredentialsScopeKey(params.credentials);
        const bindingKey = createCanonicalJsonSigningInput([
            'prepared', serverId,
            canonicalEndpoint, prepared.runtimeOrigin ?? null,
            prepared.carrier ?? null, prepared.homeCarrier?.endpointId ?? prepared.certificateEndpoint?.endpoint.leaseId ?? null,
            prepared.generation, credScopeKey,
        ]);
        const sharedBindingKey = !params.prepareRequest
            ? createCanonicalJsonSigningInput([
                'home-read-v1', serverId, canonicalEndpoint,
                prepared.homeCarrier?.endpointId ?? prepared.certificateEndpoint?.endpoint.leaseId ?? null, credScopeKey,
            ])
            : null;
        const transport: CapturedServerReadTransport = {
            serverId,
            ...(params.prepareRequest ? { scope: params } : prepared.scope ? { scope: prepared.scope } : {}),
            get key() { return JSON.stringify([bindingKey, readHomeAccountReadRevision(params.serverId)]); },
            ...(sharedBindingKey
                ? { get sharedReadKey() { return JSON.stringify([sharedBindingKey, readHomeAccountReadRevision(params.serverId)]); } }
                : {}),
            async read(path, init, options, consumeResponse) {
                throwIfAborted(init?.signal ?? undefined);
                const requestInit = params.prepareRequest ? await params.prepareRequest(path, init) : init;
                return await prepared.request(path, requestInit, { recoveryRead: 'unbounded', ...options }, consumeResponse);
            },
        };
        const bound = bindHttpConditionalTransportScope(transport, {
            serverId,
            endpointUrl: canonicalEndpoint,
            generation: prepared.generation,
            runtimeOrigin: prepared.runtimeOrigin ?? canonicalEndpoint,
            homeCarrierEndpointId: prepared.homeCarrier?.endpointId ?? prepared.certificateEndpoint?.endpoint.leaseId ?? null,
        });
        if (params.prepareRequest) transportsWithRequestPreparation.add(bound);
        return bound;
    }
    const profile = {
        serverUrl: params.profile.serverUrl,
        canonicalServerUrl: params.profile.canonicalServerUrl,
        homeConnectionDescriptor: params.profile.homeConnectionDescriptor,
    };
    const canonicalEndpoint = canonicalizeServerUrl(profile.canonicalServerUrl ?? profile.serverUrl);
    const { readCurrentCredentials, onRecoveredCredentials } = captureHomeCredentialRecovery(
        serverId, params.credentials, params.inheritedCredentialToken !== undefined);
    const credScopeKey = resolveAuthCredentialsScopeKey(params.credentials);
    const bindingKey = createCanonicalJsonSigningInput([
        serverId,
        canonicalEndpoint,
        profile.homeConnectionDescriptor ?? null,
        credScopeKey,
    ]);
    const sharedBindingKey = !params.prepareRequest
        ? createCanonicalJsonSigningInput([
            'home-read-v1', serverId, canonicalEndpoint,
            null, credScopeKey,
        ])
        : null;
    const transport: CapturedServerReadTransport = {
        serverId,
        ...(params.prepareRequest ? { scope: params } : {}),
        get key() {
            return JSON.stringify([bindingKey, readHomeAccountReadRevision(params.serverId)]);
        },
        ...(sharedBindingKey
            ? { get sharedReadKey() { return JSON.stringify([sharedBindingKey, readHomeAccountReadRevision(params.serverId)]); } }
            : {}),
        async read(path, init, options, consumeResponse) {
            throwIfAborted(init?.signal ?? undefined);
            const requestInit = params.prepareRequest ? await params.prepareRequest(path, init) : init;
            const credentials = readCurrentCredentials ? readCurrentCredentials() : params.credentials;
            if (!credentials) throw new StaleServerGenerationError();
            const scoped = await resolveServerScopedTransport({ profile, credentials,
                isCurrent: params.isCurrent, onCarrier: params.onCarrier });
            try {
                throwIfAborted(init?.signal ?? undefined);
                return await createServerFetchAtEndpoint({
                    endpointUrl: scoped.canonicalServerUrl,
                    runtimeOrigin: scoped.runtimeOrigin,
                    serverId: params.serverId,
                    credentials,
                    readCurrentCredentials,
                    inheritedCredentialToken: params.inheritedCredentialToken,
                    accountEncryptionObservation: params.accountEncryptionObservation,
                    recoverStoredCredentials: true,
                    onRecoveredCredentials,
                    ...(params.isCurrent ? { isCurrent: params.isCurrent } : {}),
                    ...(params.onAuthenticationRefusal ? { onAuthenticationRefusal: params.onAuthenticationRefusal } : {}),
                    superviseReachability: params.superviseReachability,
                    ...(scoped.homeCarrier ? { homeCarrier: scoped.homeCarrier } : {}),
                    ...(scoped.certificateEndpoint ? { certificateEndpoint: scoped.certificateEndpoint } : {}),
                })(path, requestInit, { recoveryRead: 'unbounded', ...options }, consumeResponse);
            } finally {
                await scoped.release();
            }
        },
    };
    const bound = bindHttpConditionalTransportScope(transport, {
        serverId,
        endpointUrl: canonicalEndpoint,
    });
    if (params.prepareRequest) transportsWithRequestPreparation.add(bound);
    return bound;
}
