import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { seoChecksProtocol } from '@happier-dev/plugins-seo/checks';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { DATAFORSEO_ACTION_IDS as ids, DATAFORSEO_PLUGIN_ID } from './dataForSeoActionIds.js';
import { DATAFORSEO_ACCOUNT, DATAFORSEO_NETWORK, DATAFORSEO_PURPOSE } from './provider.js';
import { createDataForSeoClient, readBacklinks, readIdeas, readKeywordMetrics, readSerp } from './reads.js';

import { brokenBacklinks, keywordGap, measureMentions } from './research.js';

const text = defineProtocolString({ minLength: 1 });
const count = defineProtocolNumber({ integer: true, minimum: 0 });
const positive = defineProtocolNumber({ integer: true, minimum: 1 });
const numeric = defineProtocolNumber();
const metric = defineProtocolUnion([numeric, defineProtocolLiteral(null)]);
const closed = { policy: 'closed' } as const;
const credentialRef = defineProtocolObject({
    service: defineProtocolObject({
        pluginId: defineProtocolLiteral(DATAFORSEO_PLUGIN_ID),
        localId: defineProtocolLiteral(DATAFORSEO_ACCOUNT),
    }, closed),
    accountId: text,
}, closed);
const localSearch = { credentialRef, locationCode: positive, languageCode: text };
const keywordResults = defineProtocolObject({
    keywords: defineProtocolArray(defineProtocolObject({
        keyword: text, searchVolume: metric, cpc: metric, competition: metric, difficulty: metric,
    }, closed)),
}, closed);
const options = { ...localSearch, limit: positive.optional() };
const brokenBacklinksInput = defineProtocolObject({ credentialRef, target: text, limit: positive.optional(), siteId: text.optional() }, closed);
const aiVisibilityInput = defineProtocolObject({ ...localSearch, domain: text, queries: defineProtocolArray(text, { minItems: 2 }),
    platform: defineProtocolUnion([defineProtocolLiteral('google'), defineProtocolLiteral('chat_gpt')]),
}, closed);
type AccountInput = { credentialRef: ReturnType<typeof credentialRef.parse> };
type ReadContext = Parameters<typeof createDataForSeoClient>[0];

export const dataForSeoAccountExecution = {
    target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' },
} as const;
const safe = { execution: dataForSeoAccountExecution, scopes: ['global'] as const, dangerLevel: 'safe' as const, readOnly: true, placementBindings: [] };
const publicRead = {
    ...safe,
    surfaces: ['ui', 'agent', 'mcp', 'cli'] as const,
    hostAccess: [DATAFORSEO_PURPOSE, DATAFORSEO_NETWORK],
    inputHints: { fields: [{
        path: 'credentialRef', title: 'DataForSEO Connected Account', widget: 'select' as const, connectedAccountOptions: true as const,
    }] },
    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: DATAFORSEO_PURPOSE }],
};

function readFor<Input, Result>(
    read: (input: Input, request: ReturnType<typeof createDataForSeoClient>) => Promise<Result>,
): (input: Input & AccountInput, context: ReadContext) => Promise<Result> {
    return (input, context) =>
        read(input, createDataForSeoClient(context, { expectedAccount: input.credentialRef }));
}

const audit = seoChecksProtocol.operations.audit.declaration;
const paid = {
    ...publicRead, dangerLevel: 'externalSideEffect' as const, readOnly: false as const,
    confirmation: { title: 'Run paid research', body: 'This request uses credits from the selected DataForSEO account.' },
};

export const dataForSeoActions = {
    [ids.keywordMetrics]: {
        ...publicRead, title: 'Read keyword metrics',
        inputSchema: defineProtocolObject({ ...localSearch, keywords: defineProtocolArray(text, { minItems: 1 }) }, closed),
        resultSchema: keywordResults, run: readFor(readKeywordMetrics),
    },
    [ids.keywordIdeas]: {
        ...publicRead, title: 'Find keyword ideas',
        inputSchema: defineProtocolUnion([
            defineProtocolObject({ ...options, seed: text }, closed),
            defineProtocolObject({ ...options, domain: text }, closed),
        ]),
        resultSchema: keywordResults, run: readFor(readIdeas),
    },
    [ids.serpTop]: {
        ...publicRead, title: 'Read top organic search results',
        inputSchema: defineProtocolObject({
            ...localSearch, keyword: text, limit: defineProtocolNumber({ integer: true, minimum: 1, maximum: 200 }),
        }, closed),
        resultSchema: defineProtocolObject({
            results: defineProtocolArray(defineProtocolObject({ rank: positive, url: text, title: defineProtocolString() }, closed)),
        }, closed),
        run: readFor(readSerp),
    },
    [ids.backlinksSummary]: {
        ...publicRead, title: 'Read backlinks summary',
        inputSchema: defineProtocolObject({ credentialRef, target: text, limit: positive.optional() }, closed),
        resultSchema: defineProtocolObject({
            referringDomains: count, backlinks: count,
            topBacklinks: defineProtocolArray(defineProtocolObject({ sourceUrl: text, targetUrl: text, rank: numeric }, closed)),
        }, closed),
        run: readFor(readBacklinks),
    },
    [ids.keywordGap]: {
        ...paid, title: 'Find competitor keyword gaps',
        confirmation: { title: 'Run paid keyword gap research', body: 'Run one billable domain comparison on the selected account.' },
        inputSchema: defineProtocolObject({ ...options, domain: text, comparisonDomain: text }, closed),
        resultSchema: keywordResults, run: readFor(keywordGap),
    },
    [ids.brokenBacklinks]: {
        ...paid, title: 'Find broken backlinks and suggest 301 redirects',
        confirmation: { title: 'Run paid backlink research', body: 'Read one billable backlink result page on the selected account.' },
        inputSchema: brokenBacklinksInput,
        run(input: ReturnType<typeof brokenBacklinksInput.parse>, context: PluginAccountActionContext) {
            return brokenBacklinks(input, createDataForSeoClient(context, { expectedAccount: input.credentialRef }), context);
        },
    },
    [ids.aiVisibility]: {
        ...paid, title: 'Measure AI mentions',
        confirmation: { title: 'Run paid AI mention research', body: 'Each selected query incurs one billable request on the selected account.' },
        inputSchema: aiVisibilityInput,
        run(input: ReturnType<typeof aiVisibilityInput.parse>, context: ReadContext) {
            return measureMentions(input, createDataForSeoClient(context, { expectedAccount: input.credentialRef }), context.signal);
        },
    },
    [ids.audit]: {
        ...safe, title: 'Read SEO audit extension',
        surfaces: audit.surfaces, dangerLevel: audit.dangerLevel,
        inputSchema: audit.input.schema, resultSchema: audit.resultSchema,
        run() { return { findings: [] }; },
    },
};
