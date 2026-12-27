import { COPIED_STOCK_MEDIA_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import {
    COPIED_STOCK_MEDIA_V1,
    type CopiedStockMediaAcquireResultV1,
    type CopiedStockMediaProviderV1,
    type PluginMediaSourceSearchResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';

type MediaRefusal = Extract<PluginMediaSourceSearchResultV1, { kind: 'refused' }>;

export function createCopiedStockMediaSource(provider: CopiedStockMediaProviderV1, lifetime: ServerAccountScopeLifetime) {
    const { sourceId, kind, name } = COPIED_STOCK_MEDIA_V1[provider];
    const actions = COPIED_STOCK_MEDIA_ACTION_IDS_V1[provider];
    async function request<T>(actionId: ActionId, input: unknown, signal?: AbortSignal): Promise<T | MediaRefusal> {
        try {
            return await runWithServerAccountScopeRequestGuard<T | MediaRefusal>({
                scope: lifetime.scope, isCurrent: lifetime.isCurrent, signal,
                staleError: () => Object.assign(new Error('Action Account scope changed'), { code: 'action_account_scope_changed' }),
            }, async guard => {
                guard.check();
                const result = await scopedHomeActionExecutor(lifetime.scope)(actionId, input, {
                    surface: 'ui', authority: 'present_user', signal: guard.signal,
                });
                guard.check();
                if (!result.ok) return { kind: 'refused', code: result.errorCode };
                // The Home Action transport validates successful output with the schema for this Action.
                return result.result as T;
            });
        } catch (error) {
            signal?.throwIfAborted();
            return { kind: 'refused', code: readActionErrorCodeV1(error) ?? 'action_failed' };
        }
    }
    return {
        source: { sourceId, kind, name, delivery: 'copied' } as const,
        search({ query, collection, cursor }: { query: string; collection?: string; cursor?: string }, signal?: AbortSignal): Promise<PluginMediaSourceSearchResultV1> {
            return request<PluginMediaSourceSearchResultV1>(
                actions.search, { query, ...(collection ? { collection } : {}), ...(cursor ? { cursor } : {}) }, signal,
            );
        },
        acquire(itemRef: string, signal?: AbortSignal): Promise<CopiedStockMediaAcquireResultV1> {
            return request<CopiedStockMediaAcquireResultV1>(actions.acquire, { itemRef }, signal);
        },
    };
}
