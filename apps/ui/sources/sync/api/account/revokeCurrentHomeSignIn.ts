import {
    ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1,
    AccountSignInsRevokeOutputSchema,
} from '@happier-dev/protocol/auth/accountSignIns';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { assertSameHomeAnswers } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { isBrowserOffline } from '@/sync/runtime/connectivity/transientConnectivityErrors';

export async function confirmHomeSignInLogout(request: (path: string, init: RequestInit) => Promise<Response>): Promise<boolean> {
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
        const request = createServerFetchAtEndpoint({
            ...transport,
            endpointUrl: transport.canonicalServerUrl,
            serverId: params.serverId,
            credentials: params.credentials,
        });
        // The connection that used to watch this address ended with the sign-in, so ask who answers there now. Another
        // machine, or no clear answer, gets nothing. A Home reached through its own carrier needs no comparison.
        if (!transport.homeCarrier) await assertSameHomeAnswers({
            serverUrl: transport.canonicalServerUrl,
            runtimeOrigin: transport.runtimeOrigin,
            ...(params.profile.serverIdentityId ? { serverIdentityId: params.profile.serverIdentityId } : {}),
        });
        let cannotEndOneSignIn = false;
        // Ending the sign-in also deletes the push registrations bound to it, and only those: a phone that has
        // signed in again keeps its new one, however late this request arrives.
        const confirmed = await confirmHomeSignInLogout(async (path, init) => {
            const response = await request(path, init);
            cannotEndOneSignIn = response.status === 404;
            return response;
        });
        // A Home or sign-in from before that binding answers 404 and still accepts this credential, so its registration
        // is withdrawn by token. That names no sign-in, so nothing else (a proxy's 502, say) may start it: it would wait
        // for the Home and could then take the next sign-in's registration.
        if (cannotEndOneSignIn) await params.unregisterPushTokens();
        return confirmed;
    } catch {
        return false;
    } finally {
        await transport.release().catch(() => undefined);
    }
}
