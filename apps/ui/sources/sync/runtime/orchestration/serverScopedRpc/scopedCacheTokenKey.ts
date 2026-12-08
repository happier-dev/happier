import { createOpaqueTokenCacheKey } from '@/sync/runtime/opaqueTokenCacheKey';

/**
 * Single owner for the opaque per-token component of scoped data-key cache keys.
 *
 * The raw bearer token must not appear in a cache key (it leaks into error and debug
 * output), and hashing it invites cross-token cache reuse on collision. So each distinct
 * token is mapped to a random opaque id, kept in a bounded LRU.
 *
 * The machine and session data-key caches both need this and previously carried verbatim
 * copies of it. Each cache owns a registry instance so its configured capacity cannot evict
 * identities that still back entries in the other cache.
 */

export function createScopedCacheTokenKeyRegistry() {
    const tokenCacheKeyByToken = new Map<string, string>();

    return {
        getOrCreate(token: string, maxEntries: number): string {
            const existing = tokenCacheKeyByToken.get(token);
            if (existing) {
                tokenCacheKeyByToken.delete(token);
                tokenCacheKeyByToken.set(token, existing);
                return existing;
            }

            const key = createOpaqueTokenCacheKey();
            tokenCacheKeyByToken.set(token, key);

            const max = Math.max(1, Math.trunc(maxEntries));
            while (tokenCacheKeyByToken.size > max) {
                const oldest = tokenCacheKeyByToken.keys().next();
                if (oldest.done) break;
                tokenCacheKeyByToken.delete(oldest.value);
            }
            return key;
        },
        reset(): void {
            tokenCacheKeyByToken.clear();
        },
    };
}
