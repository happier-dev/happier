import { captureServerCredentialAccountScopeLifetime, readBoundServerCredentials, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createServerFetchAtEndpoint, type ServerFetch } from '@/sync/http/client';
import { bindCurrentAccountEncryptionObservation, captureAccountEncryptionObservationForHome } from '@/sync/http/accountEncryptionObservationBinding';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { createCapturedServerReadTransport, type CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { bindHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';

export type ServerAccountReadContext = Readonly<{
    credentials: AuthCredentials;
    accountLifetime: ServerAccountScopeLifetime;
    serverUrl: string;
    request: ServerFetch;
    readTransport: CapturedServerReadTransport;
}>;

/** A cross-Home Session reader can only capture its row's already admitted Account. */
export async function resolveServerAccountReadContext(scope: ServerAccountScope): Promise<ServerAccountReadContext | null> {
    const binding = await resolveServerCredentialAccountScope(scope.serverId);
    if (binding.kind !== 'bound' || !areServerAccountScopesEqual(binding.scope, scope)) return null;
    const credentials = readBoundServerCredentials(binding);
    const lifetime = captureServerCredentialAccountScopeLifetime(binding);
    return credentials && lifetime?.isCurrent() ? createServerAccountReadContext(credentials, lifetime) : null;
}

export function createServerAccountReadContext(credentials: AuthCredentials, accountLifetime: ServerAccountScopeLifetime): ServerAccountReadContext | null {
    const profile = getServerProfileById(accountLifetime.scope.serverId);
    if (!profile) return null;
    const request: ServerFetch = async (path, init, options) => {
        if (!accountLifetime.isCurrent()) throw Object.assign(new Error('Usage Account authority retired'), { code: 'stale_surface' });
        const transport = await resolveServerScopedTransport({ profile, credentials });
        try {
            const response = await createServerFetchAtEndpoint({
                endpointUrl: transport.canonicalServerUrl, runtimeOrigin: transport.runtimeOrigin,
                serverId: accountLifetime.scope.serverId, credentials,
                isCurrent: accountLifetime.isCurrent,
                ...(transport.homeCarrier ? { homeCarrier: transport.homeCarrier } : {}),
                ...(transport.certificateEndpoint ? { certificateEndpoint: transport.certificateEndpoint } : {}),
            })(path, init, options);
            if (!accountLifetime.isCurrent()) throw Object.assign(new Error('Usage Account authority retired'), { code: 'stale_surface' });
            return response;
        } finally { await releaseCompletedServerRequest(transport); }
    };
    const endpointUrl = profile.canonicalServerUrl ?? profile.serverUrl;
    const { serverId } = accountLifetime.scope;
    bindHttpConditionalTransportScope(request, { serverId, endpointUrl });
    bindCurrentAccountEncryptionObservation(request, () => captureAccountEncryptionObservationForHome({
        serverId, endpointUrl, credentials, isCurrent: accountLifetime.isCurrent,
    }) ?? null);
    return {
        credentials, accountLifetime, serverUrl: profile.serverUrl, request,
        readTransport: createCapturedServerReadTransport({ serverId, profile, credentials, isCurrent: accountLifetime.isCurrent }),
    };
}
