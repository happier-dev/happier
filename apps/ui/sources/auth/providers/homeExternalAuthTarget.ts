import { acquireHomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { resolveSavedHomeRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import type { AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { HomeOAuthRequestContext, TeamOAuthRequestContext } from './types';

export type HomeExternalAuthTarget = Readonly<{
    serverId?: string;
    serverUrl?: string;
}>;

export function captureHomeExternalAuthTarget(input: Readonly<{
    serverId?: string | null;
    serverUrl?: string | null;
}>): HomeExternalAuthTarget {
    const serverId = String(input.serverId ?? '').trim();
    const serverUrl = String(input.serverUrl ?? '').trim();
    return {
        ...(serverId ? { serverId } : {}),
        ...(serverUrl ? { serverUrl } : {}),
    };
}

/** Hold the exact Home transport only while its OAuth request is in flight. */
export async function withHomeOAuthTransport<T>(
    target: Readonly<{ serverIdentityId: string; canonicalServerUrl: string; fallbackAddress?: string }>,
    options: Readonly<{ transport?: AccountDirectoryAuthTransport; signal?: AbortSignal }>,
    run: (transport: AccountDirectoryAuthTransport) => Promise<T>,
): Promise<T> {
    const { transport, close } = await acquireHomeAuthenticationTransport({
        ...target,
        certificateScope: 'home',
        signal: options.signal,
    }, options.transport);
    try {
        return await run(transport);
    } finally {
        await close().catch(() => console.warn('[homeOAuth] Could not release the Home transport'));
    }
}

export function createHomeOAuthRequestContext(
    target: HomeExternalAuthTarget,
    transport?: AccountDirectoryAuthTransport,
    signal?: AbortSignal,
): HomeOAuthRequestContext | null {
    const serverId = String(target.serverId ?? '').trim();
    const serverUrl = String(target.serverUrl ?? '').trim();
    if (!serverId || !serverUrl) return null;
    // `serverUrl` names the Home, also in storage. The request goes to the address the person kept for it.
    const runtimeOrigin = transport?.runtimeOrigin
        ?? (transport?.homeCarrier ? undefined : resolveSavedHomeRuntimeOrigin(serverUrl) ?? undefined);
    return {
        target: { serverId, serverUrl },
        request: createServerFetchAtEndpoint({
            endpointUrl: serverUrl,
            serverId,
            ...(runtimeOrigin ? { runtimeOrigin } : {}),
            ...(transport?.homeCarrier ? { homeCarrier: transport.homeCarrier } : {}),
            ...(transport?.certificateEndpoint ? { certificateEndpoint: transport.certificateEndpoint } : {}),
            signal,
        }),
    };
}

export function createTeamOAuthRequestContext(
    target: HomeExternalAuthTarget,
    teamId: string,
    transport?: AccountDirectoryAuthTransport,
    signal?: AbortSignal,
    invitationToken?: string,
    origin: 'home' | 'team' = 'team',
): TeamOAuthRequestContext | null {
    const home = createHomeOAuthRequestContext(target, transport, signal);
    const normalizedTeamId = teamId.trim();
    if (!home || !normalizedTeamId) return null;
    return {
        ...home,
        purpose: 'team_admission',
        teamId: normalizedTeamId,
        origin,
        ...(invitationToken ? { invitationToken } : {}),
    };
}
