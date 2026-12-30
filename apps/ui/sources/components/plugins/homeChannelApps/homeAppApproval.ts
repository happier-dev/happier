import { Platform } from 'react-native';

import { openExternalAuthenticationUrl } from '@/auth/flows/openExternalAuthenticationUrl';
import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

export type HomeAppRefusal = Error & Readonly<{ code: string }>;

export function homeAppRefusal(code: unknown): HomeAppRefusal {
    const named = typeof code === 'string' && code ? code : 'request_failed';
    return Object.assign(new Error(named), { code: named });
}

export function readHomeAppRefusalCode(cause: unknown): string {
    return cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : 'request_failed';
}

/** Asks the Home, as this Account, about one of the apps it runs; a refusal carries the Home's own code. */
export async function postToHome(lifetime: ServerAccountScopeLifetime, path: string, body: object): Promise<unknown> {
    const account = await captureActionAccountTransport(lifetime.scope);
    try {
        const response = await account.request(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }, { includeAuth: true });
        const answer = await response.json().catch(() => null) as Readonly<Record<string, unknown>> | null;
        if (!response.ok) throw homeAppRefusal(answer?.error);
        return answer;
    } finally {
        account.dispose();
    }
}

/** Saves the return before leaving for the provider's approval. */
export async function openHomeAppApproval(
    lifetime: ServerAccountScopeLifetime, provider: string, authorizeUrl: string, returnTo: string,
): Promise<void> {
    const { serverId, accountId } = lifetime.scope;
    const serverUrl = getServerProfileById(serverId)?.serverUrl;
    if (!lifetime.isCurrent() || !serverUrl || !isSafeExternalAuthUrl(authorizeUrl)) throw homeAppRefusal(null);
    if (!await TokenStorage.setPendingExternalConnect({ provider, serverId, accountId, serverUrl, returnTo })) {
        throw homeAppRefusal(null);
    }
    if (Platform.OS === 'web' && !isDesktopHost()) {
        await openExternalAuthenticationUrl(authorizeUrl);
    } else if (!await openExternalUrl(authorizeUrl)) {
        throw homeAppRefusal(null);
    }
}
