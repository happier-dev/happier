import { seoChecksProtocol } from '@happier-dev/plugins-seo/checks';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { DATAFORSEO_ACTION_IDS as ids, DATAFORSEO_PLUGIN_ID } from './dataForSeoActionIds.js';
import { DATAFORSEO_ACCOUNT, DATAFORSEO_AUDIT_PURPOSE, DATAFORSEO_NETWORK, DATAFORSEO_PURPOSE } from './provider.js';
import { createDataForSeoClient, readBacklinks, readIdeas, readKeywordMetrics, readRankingFindings, readSerp } from './reads.js';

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
type AccountInput = { credentialRef: ReturnType<typeof credentialRef.parse> };
type ReadContext = Parameters<typeof createDataForSeoClient>[0];
type AuditContext = ReadContext & {
    services: { connectedAccounts: Pick<PluginAccountActionContext['services']['connectedAccounts'], 'getBinding'> };
};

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
const seoMetric = seoChecksProtocol.operations.keywordMetric.declaration;

async function boundSeoClient(context: AuditContext) {
    const binding = await context.services.connectedAccounts.getBinding(DATAFORSEO_AUDIT_PURPOSE, { signal: context.signal });
    return binding && createDataForSeoClient(context, { purpose: DATAFORSEO_AUDIT_PURPOSE, expectedAccount: binding.account });
}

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
    [ids.audit]: {
        ...safe, title: 'Check ranked keywords',
        surfaces: audit.surfaces, dangerLevel: audit.dangerLevel,
        inputSchema: audit.input.schema, resultSchema: audit.resultSchema,
        hostAccess: [DATAFORSEO_AUDIT_PURPOSE, DATAFORSEO_NETWORK],
        async run({ baseUrl }: ReturnType<typeof audit.input.schema.parse>, context: AuditContext) {
            const client = await boundSeoClient(context);
            return client ? readRankingFindings(baseUrl, client) : { findings: [] };
        },
    },
    [ids.keywordMetricForSeo]: {
        ...safe, title: 'Read keyword volume and difficulty',
        surfaces: seoMetric.surfaces, dangerLevel: seoMetric.dangerLevel,
        inputSchema: seoMetric.input.schema, resultSchema: seoMetric.resultSchema,
        hostAccess: [DATAFORSEO_AUDIT_PURPOSE, DATAFORSEO_NETWORK],
        async run({ keyword }: ReturnType<typeof seoMetric.input.schema.parse>, context: AuditContext) {
            const client = await boundSeoClient(context);
            if (!client) return { metric: null };
            const { keywords } = await readKeywordMetrics({ keywords: [keyword], locationCode: 2840, languageCode: 'en' }, client);
            const result = keywords[0];
            return { metric: result ? { volume: result.searchVolume, difficulty: result.difficulty } : null };
        },
    },
};
