import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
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

/**
 * Opens the provider's approval. It opens a new document on the web, so the page that finishes it is kept where
 * every connect keeps it.
 */
export async function openHomeAppApproval(
    lifetime: ServerAccountScopeLifetime, provider: string, authorizeUrl: string, returnTo: string,
): Promise<void> {
    const { serverId, accountId } = lifetime.scope;
    await TokenStorage.setPendingExternalConnect({
        provider, serverId, accountId, serverUrl: getServerProfileById(serverId)?.serverUrl, returnTo,
    });
    if (!await openExternalUrl(authorizeUrl)) throw homeAppRefusal(null);
}
