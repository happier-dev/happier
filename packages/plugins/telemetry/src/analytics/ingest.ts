import { createHash, randomUUID } from 'node:crypto';
import { ANALYTICS_INGEST_LIMITS_V1 as limits, AnalyticsIngestBatchV1Schema } from '@happier-dev/plugin-sdk/database';
import { ANALYTICS_CAMPAIGN_KEYS as campaignKeys, ANALYTICS_PUBLICATION_CAMPAIGN_KEY as publicationKey,
    sanitizeAnalyticsCampaignLabel as campaignLabel } from '@happier-dev/analytics/attribution';
import { classifyBot, createDailyAnalyticsVisitorHash, parseAnalyticsUserAgent, resolveAnalyticsDimensions } from './uaAndPrivacy.js';
import type { AnalyticsEventV1 } from './types.js';
import { botVisitEvent } from './botTraffic.js';
import { pageview, referrerHost } from './attribution.js';
import { isWebVitalDevice, isWebVitalSample, webVitalEvent } from './webVitals.js';

/** The local collector and hosted route accept the same bounded product events. */
export function parseAnalyticsIngestBatch(value: unknown) {
    const batch = AnalyticsIngestBatchV1Schema.safeParse(value);
    if (!batch.success) return { ok: false, status: 400, code: 'invalid_batch', message: 'Invalid product event batch' } as const;
    for (const event of batch.data.events) {
        if (event.name === botVisitEvent) {
            return { ok: false, status: 400, code: 'invalid_batch', message: 'Invalid product event batch' } as const;
        }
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

function campaignValue(explicit: unknown, query: URLSearchParams | undefined, key: typeof campaignKeys[number]) {
    return campaignLabel(explicit) ?? campaignLabel(query?.get(key));
}

function campaignProperties(properties: AnalyticsEventV1['properties'], query: URLSearchParams | undefined, spa: boolean, pageview: boolean) {
    if (!properties && !query) return undefined;
    let updated: AnalyticsEventV1['properties'];
    for (const key of campaignKeys) {
        const explicit = properties?.[key];
        const detail = key === 'utm_content' || key === 'utm_term' || key === publicationKey;
        const label = (detail && spa) || (key === publicationKey && !pageview)
            ? undefined : campaignValue(explicit, detail ? query : undefined, key);
        if (label === explicit) continue;
        updated ??= { ...properties };
        if (label === undefined) delete updated[key];
        else updated[key] = label;
    }
    return updated ?? properties;
}

function botVisitId(eventId: string | undefined, batchId: string | undefined, index: number) {
    const identity = eventId !== undefined ? [botVisitEvent, eventId]
        : batchId !== undefined ? [botVisitEvent, batchId, index] : undefined;
    return identity ? createHash('sha256').update(JSON.stringify(identity)).digest('hex') : randomUUID();
}

export function createAnalyticsEventNormalizer(options?: Readonly<{ visitorSaltSecret?: string; recordBotVisits?: boolean }>) {
    const visitorHash = createDailyAnalyticsVisitorHash(options);
    return (
        events: ReturnType<typeof AnalyticsIngestBatchV1Schema.parse>['events'],
        context: Readonly<{ now: number; partition: string; browser: boolean; ip?: string; ua?: string; batchId?: string }>,
    ): AnalyticsEventV1[] => {
        const { now, partition, ip, ua, batchId } = context;
        const bot = ua && context.browser ? classifyBot(ua) : undefined;
        if (bot) {
            if (!options?.recordBotVisits) return [];
            return events.flatMap((event, index) => event.name === pageview ? [{
                id: botVisitId(event.id, batchId, index),
                at: Math.min(event.at ?? now, now),
                name: botVisitEvent,
                properties: { family: bot.botFamily, purpose: bot.botPurpose },
            }] : []);
        }
        const browser = ua && context.browser ? parseAnalyticsUserAgent(ua) : undefined;
        const pseudonym = ip && context.browser ? visitorHash(now, partition, ip, ua ?? '') : undefined;
        return events.flatMap((event, index) => {
            const vital = event.name === webVitalEvent;
            const { appVersion, ...dimensions } = resolveAnalyticsDimensions(browser, event.properties);
            const isPageview = event.name === pageview;
            const spa = isPageview && event.properties?.navigationType === 'spa';
            const query = isPageview && !spa ? queryParameters(event.path) : undefined;
            let properties = campaignProperties(event.properties, query, spa, isPageview);
            if (browser?.browserVersion) properties = { ...properties, browserVersion: browser.browserVersion };
            return [{
                ...event, ...dimensions,
                id: event.id ?? (batchId ? createHash('sha256').update(JSON.stringify([batchId, index])).digest('hex') : randomUUID()),
                at: Math.min(event.at ?? now, now),
                path: event.path?.replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/iu, '').split(/[?#]/u, 1)[0] ?? null,
                referrer: spa ? null : referrerHost(event.referrer),
                utm_source: spa ? null : campaignValue(event.utm_source, query, 'utm_source') ?? null,
                utm_medium: spa ? null : campaignValue(event.utm_medium, query, 'utm_medium') ?? null,
                utm_campaign: spa ? null : campaignValue(event.utm_campaign, query, 'utm_campaign') ?? null,
                properties,
                device: dimensions.device ?? (vital && isWebVitalDevice(properties?.device) ? properties.device : undefined),
                actorId: event.actorId ?? pseudonym ?? null,
                versionContext: event.versionContext?.map(entry => {
                    if (entry.kind === 'flag' && !entry.visitorId) return entry;
                    const { outcome, ...scope } = entry;
                    const reportedOutcome = event.name === '$version' ? outcome : undefined;
                    return {
                        ...scope,
                        ...(entry.kind === 'flag' ? { outcome: reportedOutcome ?? 'assigned' as const }
                            : reportedOutcome !== undefined ? { outcome: reportedOutcome } : {}),
                        // A browser pseudonym occupies actorId but was not supplied by the caller.
                        ...(event.actorId == null ? { anonymous: true } : {}),
                    };
                }),
                serviceVersion: event.serviceVersion ?? appVersion,
            }];
        });
    };
}
