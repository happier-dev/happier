import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import {
    COPIED_STOCK_MEDIA_V1,
    PluginMediaSourceAcquireResultV1Schema,
    PluginMediaSourceSearchResultV1Schema,
    type CopiedStockMediaProviderV1,
    type PluginMediaSourceAcquireResultV1,
    type PluginMediaSourceSearchResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';

const SearchResult = asProtocolZod(PluginMediaSourceSearchResultV1Schema);
const AcquireResult = asProtocolZod(PluginMediaSourceAcquireResultV1Schema);

export function createCopiedStockMediaSource(provider: CopiedStockMediaProviderV1, lifetime: ServerAccountScopeLifetime) {
    const { sourceId, kind, name, paths } = COPIED_STOCK_MEDIA_V1[provider];
    const refused = { kind: 'refused', code: `${provider}_unavailable` } as const;
    async function request<T>(path: string, method: 'GET' | 'POST', schema: { safeParse(raw: unknown):
        { success: true; data: T } | { success: false } }, signal?: AbortSignal, body?: unknown): Promise<T | typeof refused> {
        try {
            return await runWithServerAccountScopeRequestGuard({
                scope: lifetime.scope, isCurrent: lifetime.isCurrent, signal,
                staleError: () => new Error(refused.code),
            }, guard => runWithServerRequestAuthorityForServerAccountScope({ scope: lifetime.scope,
                activeRequest: serverFetch, signal: guard.signal }, async authority => {
                guard.check();
                const response = await authority.request(path, { method, signal: guard.signal,
                    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
                }, { retry: 'none' });
                if (!response.ok && response.status !== 404) return refused;
                const parsed = schema.safeParse(await response.json());
                guard.check();
                return parsed.success ? parsed.data : refused;
            }));
        } catch {
            signal?.throwIfAborted();
            return refused;
        }
    }
    return {
        source: { sourceId, kind, name, delivery: 'copied' } as const,
        search({ query, collection, cursor }: { query: string; collection?: string; cursor?: string }, signal?: AbortSignal): Promise<PluginMediaSourceSearchResultV1> {
            const params = new URLSearchParams({ query, ...(collection ? { collection } : {}), ...(cursor ? { cursor } : {}) });
            return request(`${paths.search}?${params}`, 'GET', SearchResult, signal);
        },
        acquire(itemRef: string, signal?: AbortSignal): Promise<PluginMediaSourceAcquireResultV1> {
            return request(paths.acquire, 'POST', AcquireResult, signal, { itemRef });
        },
    };
}
