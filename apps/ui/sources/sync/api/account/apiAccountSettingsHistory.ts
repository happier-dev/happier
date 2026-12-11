import {
    AccountSettingsV2HistoryListResponseSchema,
    type AccountSettingsV2HistoryListResponse,
} from '@happier-dev/protocol/account/settings/accountSettingsApiV2';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { accountSettingsScopeKeySuffix, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { captureAccountSettingsRequest } from './accountSettingsRequest';

/**
 * Content-free Account Settings history listing (SET-11): versions, times,
 * content kind, and byte lengths only. Snapshot content is fetched separately,
 * in its recorded envelope, by the classification-aware restore owner.
 */
export type AccountSettingsHistoryFetchResult =
    | Readonly<{ status: 'ready'; snapshots: AccountSettingsV2HistoryListResponse['snapshots'] }>
    | Readonly<{ status: 'unavailable' }>;

type ConditionalHistoryEntry = Readonly<{
    etag: string;
    snapshots: AccountSettingsV2HistoryListResponse['snapshots'];
}>;

const conditionalHistoryCache = new Map<string, ConditionalHistoryEntry>();

export function resetAccountSettingsHistoryHttpCacheForTests(): void {
    conditionalHistoryCache.clear();
}

export async function fetchAccountSettingsHistory(
    credentials: AuthCredentials,
    options: Readonly<{ settingsScope: AccountSettingsScope; signal?: AbortSignal }>,
): Promise<AccountSettingsHistoryFetchResult> {
    const captured = await captureAccountSettingsRequest({ credentials, ...options });
    if (!captured) return Object.freeze({ status: 'unavailable' as const });
    const cacheKey = `${credentials.token}\0${accountSettingsScopeKeySuffix(options.settingsScope)}`;
    const cached = conditionalHistoryCache.get(cacheKey);
    try {
        const response = await captured.request('/v2/account/settings/history', {
            headers: {
                'Content-Type': 'application/json',
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            },
        });
        if (response.status === 304 && cached) {
            if (!captured.isCurrent()) return Object.freeze({ status: 'unavailable' as const });
            return Object.freeze({ status: 'ready' as const, snapshots: [...cached.snapshots] });
        }
        if (!response.ok) {
            if (response.status === 401 || response.status === 403 || response.status === 404) {
                conditionalHistoryCache.delete(cacheKey);
            }
            return Object.freeze({ status: 'unavailable' as const });
        }
        const data: unknown = await response.json();
        if (!captured.isCurrent()) return Object.freeze({ status: 'unavailable' as const });
        const parsed = AccountSettingsV2HistoryListResponseSchema.safeParse(data);
        if (!parsed.success) return Object.freeze({ status: 'unavailable' as const });
        const etag = response.headers?.get?.('etag')?.trim();
        if (etag) {
            conditionalHistoryCache.set(cacheKey, { etag, snapshots: parsed.data.snapshots });
        } else {
            conditionalHistoryCache.delete(cacheKey);
        }
        return Object.freeze({ status: 'ready' as const, snapshots: parsed.data.snapshots });
    } catch {
        return Object.freeze({ status: 'unavailable' as const });
    } finally {
        captured.dispose();
    }
}
