import {
    ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1,
    AccountSignInsRevokeOutputSchema,
} from '@happier-dev/protocol/auth/accountSignIns';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { isBrowserOffline } from '@/sync/runtime/connectivity/transientConnectivityErrors';

export async function confirmHomeSignInLogout(request: ReturnType<typeof createServerFetchAtEndpoint>): Promise<boolean> {
    try {
        const response = await request(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
        });
        return response.ok && AccountSignInsRevokeOutputSchema.safeParse(await response.json()).success;
    } catch {
        return false;
    }
}

export async function revokeCurrentHomeSignIn(params: Readonly<{
    serverId?: string;
    profile: Parameters<typeof resolveServerScopedTransport>[0]['profile'];
    credentials: AuthCredentials;
    unregisterPushTokens: () => Promise<unknown>;
}>): Promise<boolean> {
    if (isBrowserOffline()) return false;
    const transport = await resolveServerScopedTransport(params).catch(() => null);
    if (!transport) return false;

    try {
        // The old bearer still authorizes push unregistration only before revocation.
        await params.unregisterPushTokens();
        const request = createServerFetchAtEndpoint({
            endpointUrl: transport.canonicalServerUrl,
            runtimeOrigin: transport.runtimeOrigin,
            homeCarrier: transport.homeCarrier,
            serverId: params.serverId,
            credentials: params.credentials,
        });
        return await confirmHomeSignInLogout(request);
    } catch {
        return false;
    } finally {
        await transport.release().catch(() => undefined);
    }
}
