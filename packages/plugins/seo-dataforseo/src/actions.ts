import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import {
    dataForSeoBrokenBacklinksConfirmation, dataForSeoBrokenBacklinksInput, dataForSeoBrokenBacklinksResult,
    dataForSeoCredentialRef as credentialRef, dataForSeoKeywordGapConfirmation, dataForSeoKeywordGapInput,
    dataForSeoKeywordResults as keywordResults, dataForSeoLocalSearch as localSearch, seoChecksProtocol,
} from '@happier-dev/seo-protocol/v1';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { DATAFORSEO_ACTION_IDS as ids } from './dataForSeoActionIds.js';
import { DATAFORSEO_NETWORK, DATAFORSEO_PURPOSE } from './provider.js';
import { createDataForSeoClient, readBacklinks, readIdeas, readKeywordMetrics, readSerp } from './reads.js';

import { brokenBacklinks, keywordGap, measureMentions, saveMentions } from './research.js';

const text = defineProtocolString({ minLength: 1 });
const count = defineProtocolNumber({ integer: true, minimum: 0 });
const positive = defineProtocolNumber({ integer: true, minimum: 1 });
const numeric = defineProtocolNumber();
const closed = { policy: 'closed' } as const;
const options = { ...localSearch, limit: positive.optional() };
const aiVisibilityInput = defineProtocolObject({ ...localSearch, domain: text, queries: defineProtocolArray(text, { minItems: 2 }),
    platform: defineProtocolUnion([defineProtocolLiteral('google'), defineProtocolLiteral('chat_gpt')]),
}, closed);
type AccountInput = { credentialRef: ReturnType<typeof credentialRef.parse> };
type ReadContext = Parameters<typeof createDataForSeoClient>[0];

export const dataForSeoAccountExecution = {
    target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' },
} as const;
const accountAction = { execution: dataForSeoAccountExecution, scopes: ['global'] as const, placementBindings: [] };
const paid = {
    ...accountAction,
    dangerLevel: 'externalSideEffect' as const,
    confirmation: { title: { key: 'bundledPlugins.seoDataforseo.text.runPaidResearch', fallback: 'Run paid research' }, body: { key: 'bundledPlugins.seoDataforseo.text.thisRequestUsesCreditsFromTheSelected', fallback: 'This request uses credits from the selected DataForSEO account.' } },
    surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const,
    hostAccess: [DATAFORSEO_PURPOSE, DATAFORSEO_NETWORK],
    inputHints: { fields: [{
        path: 'credentialRef', title: { key: 'bundledPlugins.seoDataforseo.text.dataforseoConnectedAccount', fallback: 'DataForSEO Connected Account' }, widget: 'select' as const, connectedAccountOptions: true as const,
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

export const dataForSeoActions = {
    [ids.keywordMetrics]: {
        ...paid, title: { key: 'bundledPlugins.seoDataforseo.text.readKeywordMetrics', fallback: 'Read keyword metrics' },
        inputSchema: defineProtocolObject({ ...localSearch, keywords: defineProtocolArray(text, { minItems: 1 }) }, closed),
        resultSchema: keywordResults, run: readFor(readKeywordMetrics),
    },
    [ids.keywordIdeas]: {
        ...paid, title: { key: 'bundledPlugins.seoDataforseo.text.findKeywordIdeas', fallback: 'Find keyword ideas' },
        inputSchema: defineProtocolUnion([
            defineProtocolObject({ ...options, seed: text }, closed),
            defineProtocolObject({ ...options, domain: text }, closed),
        ]),
        resultSchema: keywordResults, run: readFor(readIdeas),
    },
    [ids.serpTop]: {
        ...paid, title: { key: 'bundledPlugins.seoDataforseo.text.readTopOrganicSearchResults', fallback: 'Read top organic search results' },
        inputSchema: defineProtocolObject({
            ...localSearch, keyword: text, limit: defineProtocolNumber({ integer: true, minimum: 1, maximum: 200 }),
        }, closed),
        resultSchema: defineProtocolObject({
            results: defineProtocolArray(defineProtocolObject({ rank: positive, url: text, title: defineProtocolString() }, closed)),
        }, closed),
        run: readFor(readSerp),
    },
    [ids.backlinksSummary]: {
        ...paid, title: { key: 'bundledPlugins.seoDataforseo.text.readBacklinksSummary', fallback: 'Read backlinks summary' },
        inputSchema: defineProtocolObject({ credentialRef, target: text, limit: positive.optional() }, closed),
        resultSchema: defineProtocolObject({
            referringDomains: count, backlinks: count,
            topBacklinks: defineProtocolArray(defineProtocolObject({ sourceUrl: text, targetUrl: text, rank: numeric }, closed)),
        }, closed),
        run: readFor(readBacklinks),
    },
    [ids.keywordGap]: {
        ...paid, title: { key: 'bundledPlugins.seoDataforseo.text.findCompetitorKeywordGaps', fallback: 'Find competitor keyword gaps' },
        confirmation: dataForSeoKeywordGapConfirmation,
        inputSchema: dataForSeoKeywordGapInput,
        resultSchema: keywordResults, run: readFor(keywordGap),
    },
    [ids.brokenBacklinks]: {
        ...paid, title: { key: 'bundledPlugins.seoDataforseo.text.findBrokenBacklinksAndSuggest301Redirects', fallback: 'Find broken backlinks and suggest 301 redirects' },
        confirmation: dataForSeoBrokenBacklinksConfirmation,
        inputSchema: dataForSeoBrokenBacklinksInput, resultSchema: dataForSeoBrokenBacklinksResult,
        run(input: ReturnType<typeof dataForSeoBrokenBacklinksInput.parse>, context: PluginAccountActionContext) {
            return brokenBacklinks(input, createDataForSeoClient(context, { expectedAccount: input.credentialRef }), context);
        },
    },
    [ids.aiVisibility]: {
        ...paid, title: { key: 'bundledPlugins.seoDataforseo.text.measureAiMentions', fallback: 'Measure AI mentions' },
        confirmation: { title: { key: 'bundledPlugins.seoDataforseo.text.runPaidAiMentionResearch', fallback: 'Run paid AI mention research' }, body: { key: 'bundledPlugins.seoDataforseo.text.eachSelectedQueryIncursOneBillableRequest', fallback: 'Each selected query incurs one billable request on the selected account. The result is saved as an Artifact.' } },
        inputSchema: aiVisibilityInput,
        async run(input: ReturnType<typeof aiVisibilityInput.parse>, context: PluginAccountActionContext) {
            const result = await measureMentions(input, createDataForSeoClient(context, { expectedAccount: input.credentialRef }), context.signal);
            return { ...result, saved: await saveMentions(result, context) };
        },
    },
    [ids.audit]: {
        ...accountAction, title: 'Read SEO audit extension', readOnly: true, returnsContent: 'none' as const,
        surfaces: audit.surfaces, dangerLevel: audit.dangerLevel,
        inputSchema: audit.input.schema, resultSchema: audit.resultSchema,
        run() { return { findings: [] }; },
    },
};
