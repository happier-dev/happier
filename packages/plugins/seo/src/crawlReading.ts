import { bindSeoCompletedCrawlReadingV1, readSeoCompletedCrawlSample, readSeoCrawlPeriod, type seoCompletedCrawlReadingInput } from '@happier-dev/seo-protocol/v1';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject,
    defineProtocolString, defineProtocolUnion, type ProtocolSchemaOutput, type WorkflowReadingV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

const projection = { policy: 'additive-open/drop' } as const;
const n = defineProtocolNumber({ integer: true, minimum: 0 });
// The Machine supplies the existing history report. The reading needs only these fields of each crawl.
const CrawlSamples = defineProtocolObject({ items: defineProtocolArray(defineProtocolObject({
    siteId: defineProtocolString({ minLength: 1 }),
    state: defineProtocolString(),
    truncated: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
    startedAt: n,
    finishedAt: defineProtocolUnion([n, defineProtocolLiteral(null)]),
    pagesTotal: n,
}, projection)) }, projection);

export function projectSeoCompletedCrawlReading(siteId: string,
    range: ReturnType<typeof seoCompletedCrawlReadingInput.parse>['range'], crawls: unknown,
): ProtocolSchemaOutput<typeof WorkflowReadingV1ProtocolSchema> {
    const { items } = CrawlSamples.parse(crawls);
    const periodsByEnd = new Map<number, NonNullable<ReturnType<typeof readSeoCompletedCrawlSample>>>();
    const truncatedByEnd = new Map<number, NonNullable<ReturnType<typeof readSeoCrawlPeriod>>>();
    for (const crawl of items) {
        if (crawl.siteId !== siteId) continue;
        const period = readSeoCrawlPeriod(crawl);
        if (!period || period.from < range.from || period.to > range.to) continue;
        if (crawl.truncated) {
            const prior = truncatedByEnd.get(period.to);
            if (!prior || period.from > prior.from) truncatedByEnd.set(period.to, period);
            continue;
        }
        const sample = readSeoCompletedCrawlSample(crawl);
        if (!sample) continue;
        const prior = periodsByEnd.get(sample.period.to);
        if (!prior || sample.period.from > prior.period.from) periodsByEnd.set(sample.period.to, sample);
    }
    const periods = [...periodsByEnd.values()].sort((a, b) => a.period.to - b.period.to);
    const latest = periods.at(-1);
    if (!latest) return { kind: 'unavailable', reason: truncatedByEnd.size ? 'truncated_report' : 'series_unavailable' };
    const gaps = [...truncatedByEnd.values()].filter(period => !periodsByEnd.has(period.to)).sort((a, b) => a.to - b.to);
    const lastGap = gaps.at(-1);
    const truncatedTail = lastGap && lastGap.to > latest.period.to ? gaps.pop() : undefined;
    const { measure, unit, subject } = bindSeoCompletedCrawlReadingV1(siteId);
    return { kind: 'series', measure, unit, subject, period: range,
        series: { periods, provenance: { queryRef: { siteId }, completeness: { complete: true } },
            ...(gaps.length ? { missingPeriods: gaps } : {}), ...(truncatedTail ? { truncatedTail } : {}) } };
}
