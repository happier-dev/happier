import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { backoff } from '@/utils/timing/time';
import { HappyError } from '@/utils/errors/errors';
import { FeedResponseSchema, FeedItem } from '@/sync/domains/social/feedTypes';
import { log } from '@/log';
import { createServerFetchForActiveServer, type ServerFetch } from '@/sync/http/client';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';

type FeedResult = { items: FeedItem[]; hasMore: boolean };
type ConditionalFeedEntry = Readonly<{ etag: string; value: FeedResult }>;

const feedConditionalByRequest = new WeakMap<ServerFetch, Map<string, ConditionalFeedEntry>>();
const feedInFlightByRequest = new WeakMap<ServerFetch, Map<string, Promise<FeedResult>>>();
let activeFeedCache: { scopeKey: string; etags: Map<string, ConditionalFeedEntry>; inFlight: Map<string, Promise<FeedResult>> } | null = null;

function resolveFeedStores(customRequest?: ServerFetch): {
    etags: Map<string, ConditionalFeedEntry>;
    inFlight: Map<string, Promise<FeedResult>>;
} {
    if (customRequest) {
        let etags = feedConditionalByRequest.get(customRequest);
        if (!etags) {
            etags = new Map();
            feedConditionalByRequest.set(customRequest, etags);
        }
        let inFlight = feedInFlightByRequest.get(customRequest);
        if (!inFlight) {
            inFlight = new Map();
            feedInFlightByRequest.set(customRequest, inFlight);
        }
        return { etags, inFlight };
    }
    const active = getActiveServerSnapshot();
    const scopeKey = `${active.serverId}\0${active.serverUrl}\0${active.generation}`;
    if (!activeFeedCache || activeFeedCache.scopeKey !== scopeKey) {
        activeFeedCache = { scopeKey, etags: new Map(), inFlight: new Map() };
    }
    return { etags: activeFeedCache.etags, inFlight: activeFeedCache.inFlight };
}

/**
 * Fetch user's feed with pagination
 */
export async function fetchFeed(
    credentials: AuthCredentials,
    options?: {
        limit?: number;
        before?: string;
        after?: string;
        retry?: 'default' | 'none';
        request?: ServerFetch;
    }
): Promise<{ items: FeedItem[]; hasMore: boolean }> {
    const request = options?.request ?? createServerFetchForActiveServer();
    const params = new URLSearchParams();
    if (options?.limit) params.set('limit', options.limit.toString());
    if (options?.before) params.set('before', options.before);
    if (options?.after) params.set('after', options.after);

    const url = `/v1/feed${params.toString() ? `?${params}` : ''}`;
    const stores = resolveFeedStores(options?.request);
    const cacheKey = `${credentials.token}\0${url}`;

    const existing = stores.inFlight.get(cacheKey);
    if (existing) {
        const result = await existing;
        return { items: [...result.items], hasMore: result.hasMore };
    }

    const run = async (): Promise<FeedResult> => {
        log.log(`📰 Fetching feed: ${url}`);
        const cached = stores.etags.get(cacheKey);
        const response = await request(url, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            }
        }, { includeAuth: false, retry: options?.retry });

        if (response.status === 304 && cached) {
            return { items: [...cached.value.items], hasMore: cached.value.hasMore };
        }

        if (!response.ok) {
            if (response.status === 401 || response.status === 403 || response.status === 404) {
                stores.etags.delete(cacheKey);
            }
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                let message = 'Failed to fetch feed';
                try {
                    const error = await response.json();
                    if (error?.error) message = error.error;
                } catch {
                    // ignore
                }
                throw new HappyError(message, false);
            }
            throw new Error(`Failed to fetch feed: ${response.status}`);
        }

        const data = await response.json();
        const parsed = FeedResponseSchema.safeParse(data);

        if (!parsed.success) {
            console.error('Failed to parse feed response:', parsed.error);
            throw new Error('Invalid feed response format');
        }

        // Add counter field from cursor
        const itemsWithCounter: FeedItem[] = parsed.data.items.map(item => ({
            ...item,
            counter: parseInt(item.cursor.substring(2), 10) // Extract counter from cursor format "0-{counter}"
        }));

        const result: FeedResult = {
            items: itemsWithCounter,
            hasMore: parsed.data.hasMore
        };
        const etag = response.headers?.get?.('etag')?.trim();
        if (etag) {
            stores.etags.set(cacheKey, { etag, value: result });
        } else {
            stores.etags.delete(cacheKey);
        }
        return result;
    };

    const task = options?.retry === 'none' ? run() : backoff(run);
    stores.inFlight.set(cacheKey, task);
    try {
        const result = await task;
        return { items: [...result.items], hasMore: result.hasMore };
    } finally {
        if (stores.inFlight.get(cacheKey) === task) {
            stores.inFlight.delete(cacheKey);
        }
    }
}
