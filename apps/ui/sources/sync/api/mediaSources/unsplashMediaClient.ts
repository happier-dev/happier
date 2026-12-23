import {
    UnsplashPhotoAcquireResponseV1Schema,
    UnsplashPhotoSearchResponseV1Schema,
    type UnsplashPhotoSearchInputV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import { UNSPLASH_MEDIA_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

type UnsplashResult<T> = Readonly<{ kind: 'ready'; value: T }>
    | Readonly<{ kind: 'refused'; code: string }>;

export function createUnsplashMediaClient(lifetime: ServerAccountScopeLifetime) {
    const request = async <T>(actionId: ActionId, input: unknown,
        schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } },
        signal?: AbortSignal): Promise<UnsplashResult<T>> => {
        try {
            return await runWithServerAccountScopeRequestGuard({
                scope: lifetime.scope, isCurrent: lifetime.isCurrent, signal,
                staleError: () => Object.assign(new Error('Action Account scope changed'), { code: 'action_account_scope_changed' }),
            }, async guard => {
                guard.check();
                const result = await scopedHomeActionExecutor(lifetime.scope)(actionId, input, {
                    surface: 'ui', authority: 'present_user', signal: guard.signal,
                });
                guard.check();
                if (!result.ok) return { kind: 'refused', code: result.errorCode };
                const parsed = schema.safeParse(result.result);
                return parsed.success ? { kind: 'ready', value: parsed.data } : { kind: 'refused', code: 'invalid_action_output' };
            });
        } catch (error) {
            return { kind: 'refused', code: readRpcErrorCode(error) ?? 'action_failed' };
        }
    };
    return {
        search(input: UnsplashPhotoSearchInputV1, signal?: AbortSignal) {
            return request(UNSPLASH_MEDIA_ACTION_IDS_V1.search, input, UnsplashPhotoSearchResponseV1Schema, signal);
        },
        acquire(photoId: string, signal?: AbortSignal) {
            return request(UNSPLASH_MEDIA_ACTION_IDS_V1.acquire, { photoId }, UnsplashPhotoAcquireResponseV1Schema, signal);
        },
    };
}
