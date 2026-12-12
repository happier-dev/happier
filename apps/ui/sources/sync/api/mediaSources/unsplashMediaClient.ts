import {
    UNSPLASH_MEDIA_SOURCE_PATHS_V1,
    UnsplashMediaSourceErrorV1Schema,
    UnsplashPhotoAcquireInputV1Schema,
    UnsplashPhotoAcquireResponseV1Schema,
    UnsplashPhotoSearchInputV1Schema,
    UnsplashPhotoSearchResponseV1Schema,
    type UnsplashMediaSourceErrorV1,
    type UnsplashPhotoSearchInputV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';

type UnsplashResult<T> = Readonly<{ kind: 'ready'; value: T }>
    | Readonly<{ kind: 'refused'; code: UnsplashMediaSourceErrorV1['error'] }>;

export function createUnsplashMediaClient(lifetime: ServerAccountScopeLifetime) {
    const request = async <T>(path: string, init: RequestInit,
        schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } },
        signal?: AbortSignal): Promise<UnsplashResult<T>> => {
        try {
            return await runWithServerAccountScopeRequestGuard({
                scope: lifetime.scope, isCurrent: lifetime.isCurrent, signal,
                staleError: () => new Error('unsplash_unavailable'),
            }, guard => runWithServerRequestAuthorityForServerAccountScope({
                scope: lifetime.scope, activeRequest: serverFetch, signal: guard.signal,
            }, async authority => {
                guard.check();
                // Acquisition registers with the provider. The carrier may not replay this intent.
                const response = await authority.request(path, { ...init, signal: guard.signal }, { retry: 'none' });
                const raw: unknown = await response.json();
                guard.check();
                if (!response.ok) {
                    const refusal = UnsplashMediaSourceErrorV1Schema.safeParse(raw);
                    return { kind: 'refused', code: refusal.success ? refusal.data.error : 'unsplash_unavailable' };
                }
                const result = schema.safeParse(raw);
                return result.success ? { kind: 'ready', value: result.data } : { kind: 'refused', code: 'unsplash_provider_unavailable' };
            }));
        } catch {
            return { kind: 'refused', code: 'unsplash_unavailable' };
        }
    };
    return {
        search(input: UnsplashPhotoSearchInputV1, signal?: AbortSignal) {
            const parsed = UnsplashPhotoSearchInputV1Schema.parse(input);
            const query = new URLSearchParams({ query: parsed.query, ...(parsed.cursor ? { cursor: parsed.cursor } : {}) });
            return request(`${UNSPLASH_MEDIA_SOURCE_PATHS_V1.search}?${query}`, { method: 'GET' }, UnsplashPhotoSearchResponseV1Schema, signal);
        },
        acquire(photoId: string, signal?: AbortSignal) {
            const input = UnsplashPhotoAcquireInputV1Schema.parse({ photoId });
            return request(UNSPLASH_MEDIA_SOURCE_PATHS_V1.acquire, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
            }, UnsplashPhotoAcquireResponseV1Schema, signal);
        },
    };
}
