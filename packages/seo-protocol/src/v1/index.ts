import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    WorkflowMetricPeriodV1ProtocolSchema, type WorkflowReadingBindingV1 } from '@happier-dev/plugin-sdk/protocol';

const text = defineProtocolString({ minLength: 1 });
export const SEO_PLUGIN_ID = 'happier.seo';
export const seoSitesListRef = { pluginId: SEO_PLUGIN_ID, localId: 'sites/list' } as const;
export const seoCompletedCrawlReadingRef = { pluginId: SEO_PLUGIN_ID, localId: 'crawls/read-completed-series' } as const;
const crawlReadingRangeInput = 'range';
export const seoCompletedCrawlReadingInput = defineProtocolObject({
    siteId: text, [crawlReadingRangeInput]: WorkflowMetricPeriodV1ProtocolSchema,
}, { policy: 'closed' });

export function readSeoCrawlPeriod(crawl: Readonly<{ startedAt: number; finishedAt: number | null }>) {
    if (crawl.finishedAt === null || crawl.finishedAt <= crawl.startedAt) return null;
    return { from: crawl.startedAt, to: crawl.finishedAt };
}

/** A crawl, once complete, measures pages for its actual start and finish. */
export function readSeoCompletedCrawlSample(crawl: Readonly<{
    state: string; truncated: boolean; startedAt: number; finishedAt: number | null; pagesTotal: number;
}>) {
    if (crawl.state !== 'succeeded' || crawl.truncated) return null;
    const period = readSeoCrawlPeriod(crawl);
    return period ? { period, value: crawl.pagesTotal } : null;
}

export function bindSeoCompletedCrawlReadingV1(siteId: string): WorkflowReadingBindingV1 {
    return {
        action: seoCompletedCrawlReadingRef, inputs: { siteId },
        measure: 'pagesTotal', unit: 'count', subject: siteId,
        granularity: 'day', rangeInput: crawlReadingRangeInput,
    };
}

export const seoCollectorAnalyticsReadRef = { pluginId: SEO_PLUGIN_ID, localId: 'analytics/read-collector' } as const;
export const seoRedirectSuggestionsRef = { pluginId: SEO_PLUGIN_ID, localId: 'redirects/suggest' } as const;
export const dataForSeoAccountRef = { pluginId: 'happier.seo.dataforseo', localId: 'dataforseo' } as const;
export const dataForSeoKeywordIdeasRef = { pluginId: dataForSeoAccountRef.pluginId, localId: 'keywords/ideas' } as const;
export const dataForSeoKeywordGapRef = { pluginId: dataForSeoAccountRef.pluginId, localId: 'keywords/gap' } as const;
export const dataForSeoBrokenBacklinksRef = { pluginId: dataForSeoAccountRef.pluginId, localId: 'backlinks/broken' } as const;
export const dataForSeoAiVisibilityRef = { pluginId: dataForSeoAccountRef.pluginId, localId: 'ai/visibility' } as const;
export const dataForSeoGoogleOverviewsRef = { pluginId: dataForSeoAccountRef.pluginId, localId: 'ai/google-overviews' } as const;
export const DATAFORSEO_GOOGLE_OVERVIEW_ARTIFACT_KIND = 'seo.ai-overview.v1';
/** The most one query costs in US dollars at standard pricing, as the confirmation below says it. */
export const DATAFORSEO_GOOGLE_OVERVIEW_QUERY_USD = 0.006;
export const dataForSeoGoogleOverviewsConfirmation = {
    title: { key: 'bundledPlugins.seoDataforseo.text.runPaidGoogleOverviews', fallback: 'Check Google AI Overviews' },
    body: {
        key: 'bundledPlugins.seoDataforseo.text.googleOverviewsPrice',
        fallback: 'Each query costs up to $0.006 at standard pricing on the selected DataForSEO account. Google search operators can increase the price.',
    },
    // What is paid for stands with its price: a person sees every query before they agree.
    inputFields: [{ path: 'queries', title: { key: 'bundledPlugins.seoDataforseo.text.googleOverviewsQueries', fallback: 'Queries' } }],
} as const;

export function dataForSeoDomain(value: string): string | null {
    try {
        const url = new URL(value.includes('://') ? value : 'https://' + value);
        if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return null;
        return url.hostname.replace(/^www\./, '');
    } catch { return null; }
}

/**
 * A market in words. DataForSEO numbers a country 2000 + its ISO 3166-1 number; a city or region has no name here. A
 * part is null when this runtime or the code has no name for it, so the caller shows the code.
 */
export function dataForSeoMarketNames(locationCode: number, languageCode: string, locale: string) {
    const name = (type: 'region' | 'language', read: () => string | undefined) => {
        try {
            const code = read();
            return code && code !== 'ZZ' ? new Intl.DisplayNames(locale, { type, fallback: 'none' }).of(code) ?? null : null;
        } catch { return null; }
    };
    return {
        country: locationCode > 2000 && locationCode < 3000
            ? name('region', () => new Intl.Locale('und-' + String(locationCode - 2000).padStart(3, '0')).region) : null,
        language: name('language', () => languageCode.replace('_', '-')),
    };
}
export const dataForSeoKeywordGapConfirmation = {
    title: { key: 'bundledPlugins.shared.runPaidKeywordGapResearch', fallback: 'Run paid keyword gap research' }, body: { key: 'bundledPlugins.shared.runOneBillableDomainComparisonOnThe', fallback: 'Run one billable domain comparison on the selected account.' },
} as const;
export const dataForSeoBrokenBacklinksConfirmation = {
    title: { key: 'bundledPlugins.shared.runPaidBacklinkResearch', fallback: 'Run paid backlink research' }, body: { key: 'bundledPlugins.shared.readOneBillableBacklinkResultPageOn', fallback: 'Read one billable backlink result page on the selected account.' },
} as const;
export const dataForSeoAiVisibilityConfirmation = {
    title: { key: 'bundledPlugins.seoDataforseo.text.runPaidAiMentionResearch', fallback: 'Run paid AI mention research' }, body: { key: 'bundledPlugins.seoDataforseo.text.eachSelectedQueryIncursOneBillableRequest', fallback: 'Each selected query incurs one billable request on the selected account. The result is saved as an Artifact.' },
} as const;
const closed = { policy: 'closed' } as const;
const positive = defineProtocolNumber({ integer: true, minimum: 1 });
export const dataForSeoCredentialRef = defineProtocolObject({
    service: defineProtocolObject({
        pluginId: defineProtocolLiteral(dataForSeoAccountRef.pluginId),
        localId: defineProtocolLiteral(dataForSeoAccountRef.localId),
    }, closed),
    accountId: text,
}, closed);
export const dataForSeoLocalSearch = { credentialRef: dataForSeoCredentialRef, locationCode: positive, languageCode: text };
export const dataForSeoKeywordGapInput = defineProtocolObject({
    ...dataForSeoLocalSearch,
    domain: text, comparisonDomain: text, limit: positive.optional(),
}, closed);

export const dataForSeoBrokenBacklinksInput = defineProtocolObject({
    credentialRef: dataForSeoCredentialRef, target: text, limit: positive.optional(), siteId: text.optional(),
}, closed);
const optionalText = defineProtocolUnion([text, defineProtocolLiteral(null)]);
export const dataForSeoBrokenBacklinksResult = defineProtocolObject({
    redirectEvidenceError: optionalText,
    redirects: defineProtocolArray(defineProtocolObject({
        source: text, destination: optionalText, statusCode: defineProtocolLiteral(301),
        referringUrls: defineProtocolArray(text),
    }, closed)),
}, closed);

/** What a screen reads from an AI mention measurement: a question that failed keeps its code and is never a zero. */
export const dataForSeoAiVisibilityResult = defineProtocolObject({
    runs: defineProtocolArray(defineProtocolUnion([
        defineProtocolObject({ query: text, status: defineProtocolLiteral('measured'), mentions: defineProtocolNumber({ integer: true, minimum: 0 }) }, closed),
        defineProtocolObject({ query: text, status: defineProtocolLiteral('failed'), code: text }, closed),
    ])),
    successfulRuns: defineProtocolNumber({ integer: true, minimum: 0 }),
    saved: defineProtocolUnion([
        defineProtocolObject({ artifactId: text }, { policy: 'additive-open/drop' }),
        defineProtocolObject({ error: text }, closed),
    ]),
}, { policy: 'additive-open/drop' });

export const dataForSeoGoogleOverviewsInput = defineProtocolObject({
    ...dataForSeoLocalSearch,
    domain: text,
    queries: defineProtocolArray(text, { minItems: 1 }),
}, closed);
const overviewCount = defineProtocolNumber({ integer: true, minimum: 0 });
const overviewSummary = {
    provider: defineProtocolLiteral('dataforseo'),
    surface: defineProtocolLiteral('google_ai_overview'),
    domain: text,
    locationCode: positive,
    languageCode: text,
    observedAtMs: overviewCount,
    cited: overviewCount,
    successful: overviewCount,
    total: overviewCount,
};
export const dataForSeoGoogleOverviewSummary = defineProtocolObject(overviewSummary, closed);
export const dataForSeoGoogleOverviewsResult = defineProtocolObject({
    ...overviewSummary,
    observations: defineProtocolArray(defineProtocolUnion([
        defineProtocolObject({ query: text, status: defineProtocolLiteral('shown'), citedPages: defineProtocolArray(text) }, closed),
        defineProtocolObject({ query: text, status: defineProtocolLiteral('not_shown') }, closed),
        defineProtocolObject({ query: text, status: defineProtocolLiteral('failed'), code: text }, closed),
    ])),
    saved: defineProtocolUnion([
        defineProtocolObject({ artifactId: text }, { policy: 'additive-open/drop' }),
        defineProtocolObject({ error: text }, closed),
    ]),
}, closed);

export const redirectSuggestionResult = defineProtocolObject({ suggestions: defineProtocolArray(defineProtocolObject({
    source: text, destination: defineProtocolUnion([text, defineProtocolLiteral(null)]),
}, { policy: 'closed' })) }, { policy: 'closed' });

export const seoFinding = defineProtocolObject({
    code: text, kind: defineProtocolUnion([defineProtocolLiteral('fix'), defineProtocolLiteral('review')]),
    severity: defineProtocolUnion([defineProtocolLiteral('Critical'), defineProtocolLiteral('Warning'), defineProtocolLiteral('Info')]),
    message: text, urls: defineProtocolArray(text),
}, { policy: 'closed' });
const metric = defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]);
export const dataForSeoKeywordResults = defineProtocolObject({
    keywords: defineProtocolArray(defineProtocolObject({
        keyword: text, searchVolume: metric, cpc: metric, competition: metric, difficulty: metric,
    }, closed)),
}, closed);
export const keywordMetric = defineProtocolObject({ volume: metric, difficulty: metric }, { policy: 'closed' });
export type KeywordMetric = ReturnType<typeof keywordMetric.parse>;
export const seoChecksProtocol = defineContributionProtocol({
    id: 'happier.seo/checks', version: 1,
    operations: { audit: {
        required: true,
        input: { kind: 'protocolDefined', schema: defineProtocolObject({ siteId: text, baseUrl: text, crawlId: text }, { policy: 'closed' }) },
        resultSchema: defineProtocolObject({ findings: defineProtocolArray(seoFinding) }, { policy: 'closed' }),
        action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    }, keywordMetric: {
        required: false,
        input: { kind: 'protocolDefined', schema: defineProtocolObject({ keyword: text }, { policy: 'closed' }) },
        resultSchema: defineProtocolObject({ metric: defineProtocolUnion([keywordMetric, defineProtocolLiteral(null)]) }, { policy: 'closed' }),
        action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    } },
});
