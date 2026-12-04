import { createHash, randomUUID } from 'node:crypto';
import { ANALYTICS_INGEST_LIMITS_V1 as limits, AnalyticsIngestBatchV1Schema } from '@happier-dev/plugin-sdk/database';
import { createDailyAnalyticsVisitorHash, parseAnalyticsUserAgent, resolveAnalyticsDimensions } from './uaAndPrivacy.js';
import type { AnalyticsEventV1 } from './types.js';
import { pageview, referrerHost } from './attribution.js';
import { isWebVitalDevice, isWebVitalSample, webVitalEvent } from './webVitals.js';

/** The local collector and hosted route accept the same bounded product events. */
export function parseAnalyticsIngestBatch(value: unknown) {
    const batch = AnalyticsIngestBatchV1Schema.safeParse(value);
    if (!batch.success) return { ok: false, status: 400, code: 'invalid_batch', message: 'Invalid product event batch' } as const;
    for (const event of batch.data.events) {
        if (Buffer.byteLength(JSON.stringify(event)) > limits.eventBytes) {
            return { ok: false, status: 413, code: 'event_too_large', message: 'Product event exceeds the ingress byte bound' } as const;
        }
        if (event.properties && Buffer.byteLength(JSON.stringify(event.properties)) > limits.propertyBytes) {
            return { ok: false, status: 413, code: 'properties_too_large', message: 'Product event properties exceed 4 KiB' } as const;
        }
        if (event.name === webVitalEvent && !isWebVitalSample(event.properties)) {
            return { ok: false, status: 400, code: 'invalid_web_vital', message: 'Invalid web vital sample' } as const;
        }
    }
    return { ok: true, events: batch.data.events } as const;
}

function queryParameters(path: string | null | undefined) {
    if (!path) return undefined;
    const beforeFragment = path.split('#', 1)[0]!;
    const queryStart = beforeFragment.indexOf('?');
    return queryStart < 0 ? undefined : new URLSearchParams(beforeFragment.slice(queryStart + 1));
}

function campaignValue(explicit: unknown, query: URLSearchParams | undefined, key: string) {
    return (typeof explicit === 'string' ? explicit.trim() : '') || query?.get(key)?.trim() || null;
}

export function createAnalyticsEventNormalizer() {
    const visitorHash = createDailyAnalyticsVisitorHash();
    return (
        events: ReturnType<typeof AnalyticsIngestBatchV1Schema.parse>['events'],
        context: Readonly<{ now: number; partition: string; browser: boolean; ip?: string; ua?: string; batchId?: string }>,
    ): AnalyticsEventV1[] => {
        const { now, partition, ip, ua, batchId } = context;
        const browser = ua && context.browser ? parseAnalyticsUserAgent(ua) : undefined;
        const pseudonym = ip && context.browser && !browser?.isBot ? visitorHash(now, partition, ip, ua ?? '') : undefined;
        return events.flatMap((event, index) => {
            const vital = event.name === webVitalEvent;
            if (vital && browser?.isBot) return [];
            const { appVersion, ...dimensions } = resolveAnalyticsDimensions(browser, event.properties);
            let properties = event.properties;
            let referrer = event.referrer?.split(/[?#]/u, 1)[0] ?? null;
            let attribution: Pick<AnalyticsEventV1, 'utm_source' | 'utm_medium' | 'utm_campaign'> = {};
            if (event.name === pageview) {
                if (properties?.navigationType === 'spa') {
                    referrer = null;
                    attribution = { utm_source: null, utm_medium: null, utm_campaign: null };
                    const { utm_content: _content, utm_term: _term, ...navigationProperties } = properties;
                    properties = navigationProperties;
                } else {
                    referrer = referrerHost(event.referrer);
                    const query = queryParameters(event.path);
                    attribution = {
                        utm_source: campaignValue(event.utm_source, query, 'utm_source'),
                        utm_medium: campaignValue(event.utm_medium, query, 'utm_medium'),
                        utm_campaign: campaignValue(event.utm_campaign, query, 'utm_campaign'),
                    };
                    const content = campaignValue(properties?.utm_content, query, 'utm_content');
                    const term = campaignValue(properties?.utm_term, query, 'utm_term');
                    if (content || term) properties = { ...properties, ...(content && { utm_content: content }), ...(term && { utm_term: term }) };
                }
            }
            if (browser?.browserVersion) properties = { ...properties, browserVersion: browser.browserVersion };
            return [{
                ...event, ...dimensions,
                id: event.id ?? (batchId ? createHash('sha256').update(JSON.stringify([batchId, index])).digest('hex') : randomUUID()),
                at: Math.min(event.at ?? now, now),
                path: event.path?.replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/iu, '').split(/[?#]/u, 1)[0] ?? null,
                referrer,
                ...attribution,
                properties,
                device: dimensions.device ?? (vital && isWebVitalDevice(properties?.device) ? properties.device : undefined),
                actorId: event.actorId ?? pseudonym ?? null,
                serviceVersion: event.serviceVersion ?? appVersion,
            }];
        });
    };
}
