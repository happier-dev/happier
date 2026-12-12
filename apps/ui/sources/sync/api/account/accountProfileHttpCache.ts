import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    invalidateConditionalHttpCacheForScope,
    resolveHttpConditionalScope,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { parseToken } from '@/utils/auth/parseToken';

export const ACCOUNT_PROFILE_CACHE_NAMESPACE = 'account-profile';

export type AccountProfileHttpCacheScopeInput = Readonly<{
    credentials?: AuthCredentials | null;
    token?: string | null;
    accountId?: string | null;
    serverId?: string | null;
    endpointUrl?: string | null;
    generation?: number | string;
    request?: object;
}>;

function tryReadAccountIdFromToken(token: string | undefined): string | undefined {
    if (!token) return undefined;
    try {
        return parseToken(token) ?? undefined;
    } catch {
        // Opaque/non-JWT bearer tokens still isolate via SHA-256 tokenFingerprint in httpConditionalCache.
        return undefined;
    }
}

export function resolveAccountProfileHttpCacheScope(
    params: AccountProfileHttpCacheScopeInput,
): ResolvedHttpConditionalScope {
    const token = params.token ?? params.credentials?.token ?? undefined;
    const trimmedAccountId = params.accountId?.trim();
    const accountId = trimmedAccountId || tryReadAccountIdFromToken(token);
    return resolveHttpConditionalScope({
        namespace: ACCOUNT_PROFILE_CACHE_NAMESPACE,
        ...(token ? { token } : {}),
        ...(params.credentials ? { credentials: params.credentials } : {}),
        ...(accountId ? { accountId } : {}),
        ...(params.serverId !== undefined ? { serverId: params.serverId } : {}),
        ...(params.endpointUrl !== undefined ? { endpointUrl: params.endpointUrl } : {}),
        ...(params.generation !== undefined ? { generation: params.generation } : {}),
        ...(params.request ? { request: params.request } : {}),
    });
}

export function invalidateAccountProfileHttpCache(
    params: AccountProfileHttpCacheScopeInput,
): void {
    invalidateConditionalHttpCacheForScope(resolveAccountProfileHttpCacheScope(params));
}
