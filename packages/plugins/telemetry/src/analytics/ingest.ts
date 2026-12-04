import { createHash, randomUUID } from 'node:crypto';
import { ANALYTICS_INGEST_LIMITS_V1 as limits, AnalyticsIngestBatchV1Schema } from '@happier-dev/plugin-sdk/database';
import { createDailyAnalyticsVisitorHash, parseAnalyticsUserAgent, resolveAnalyticsDimensions } from './uaAndPrivacy.js';
import type { AnalyticsEventV1 } from './types.js';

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
    }
    return { ok: true, events: batch.data.events } as const;
}

export function createAnalyticsEventNormalizer() {
    const visitorHash = createDailyAnalyticsVisitorHash();
    return (
        events: ReturnType<typeof AnalyticsIngestBatchV1Schema.parse>['events'],
        context: Readonly<{ now: number; partition: string; browser: boolean; ip?: string; ua?: string; batchId?: string }>,
    ): AnalyticsEventV1[] => {
        const { now, partition, ip, ua, batchId } = context;
        const browser = ua && context.browser ? parseAnalyticsUserAgent(ua) : undefined;
        const pseudonym = ip && context.browser ? visitorHash(now, partition, ip, ua ?? '') : undefined;
        return events.map((event, index) => {
            const { appVersion, ...dimensions } = resolveAnalyticsDimensions(browser, event.properties);
            return {
                ...event, ...dimensions,
                id: event.id ?? (batchId ? createHash('sha256').update(JSON.stringify([batchId, index])).digest('hex') : randomUUID()),
                at: Math.min(event.at ?? now, now),
                path: event.path?.split(/[?#]/u, 1)[0] ?? null,
                referrer: event.referrer?.split(/[?#]/u, 1)[0] ?? null,
                actorId: event.actorId ?? pseudonym ?? null,
                serviceVersion: event.serviceVersion ?? appVersion,
            };
        });
    };
}
