import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

const text = defineProtocolString({ minLength: 1 });
export const SEO_PLUGIN_ID = 'happier.seo';
export const seoRedirectSuggestionsRef = { pluginId: SEO_PLUGIN_ID, localId: 'redirects/suggest' } as const;
export const dataForSeoKeywordIdeasRef = { pluginId: 'happier.seo.dataforseo', localId: 'keywords/ideas' } as const;

export const redirectSuggestionResult = defineProtocolObject({ suggestions: defineProtocolArray(defineProtocolObject({
    source: text, destination: defineProtocolUnion([text, defineProtocolLiteral(null)]),
}, { policy: 'closed' })) }, { policy: 'closed' });

export const seoFinding = defineProtocolObject({
    code: text, kind: defineProtocolUnion([defineProtocolLiteral('fix'), defineProtocolLiteral('review')]),
    severity: defineProtocolUnion([defineProtocolLiteral('Critical'), defineProtocolLiteral('Warning'), defineProtocolLiteral('Info')]),
    message: text, urls: defineProtocolArray(text),
}, { policy: 'closed' });
const metric = defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]);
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
