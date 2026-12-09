import { reportPlacedSearch, gscReportInput } from './gsc.js';
import { GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_PURPOSE, GSC_SERVICE, GSC_TOKEN_ORIGIN } from './gscContract.js';
import { keywordLists, listKeywords, listKeywordsInput } from './keywords.js';
import { SEO_ACTION_IDS as ids, SEO_PLUGIN_ID } from './seoActionIds.js';
import { moveSite, moveSiteInput, readSitePlacement } from './siteMove.js';
import { listSites, listSitesInput, removeSite, siteInput, sites } from './sites.js';

const surfaces = ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const;
export const global = { surfaces, scopes: ['global'] as const, placementBindings: [] };
export const safe = { ...global, dangerLevel: 'safe' as const, readOnly: true };
export const gscBindings = [{ path: 'connectedAccount', purpose: GSC_PURPOSE }];
export const gscNetwork = 'gsc-api';
const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } as const;

const actions = {
    [ids.keywordsList]: { ...safe, title: 'List reusable keywords', inputSchema: listKeywordsInput,
        execution,
        tool: { name: 'seo_keywords_list' }, cli: { path: ['seo', 'keywords', 'list'] }, run: listKeywords },
    [ids.sitesList]: { ...safe, title: 'List SEO sites', inputSchema: listSitesInput,
        execution,
        run: listSites },
    [ids.siteMove]: { ...global, title: 'Move an SEO site', dangerLevel: 'writesRemote' as const,
        execution,
        confirmation: { title: 'Move SEO site', body: 'Transfer retained crawl and Search Console history and update the daily schedule. When moving to Happier Cloud, its workers can read this history.' },
        cli: { path: ['seo', 'site', 'move'] }, tool: { name: 'seo_site_move' },
        inputSchema: moveSiteInput, run: moveSite },
    [ids.sitePlacement]: { ...safe, title: 'Read SEO site placement', inputSchema: siteInput,
        execution,
        run: readSitePlacement },
    [ids.siteRemove]: { ...global, title: 'Remove an SEO site', dangerLevel: 'destructive' as const, irreversible: true as const,
        execution,
        confirmation: { title: 'Remove SEO site', body: 'Remove this site and delete its crawl and Search Console history.' },
        inputSchema: siteInput, run: ({ siteId }: ReturnType<typeof siteInput.parse>, context: Parameters<typeof removeSite>[1]) => removeSite(siteId, context) },
    [ids.gscReport]: { ...safe, title: 'Read Search Console report', inputSchema: gscReportInput,
        execution,
        hostAccess: [GSC_PURPOSE, gscNetwork], connectedAccountPurposeBindings: gscBindings,
        run: reportPlacedSearch },
};

export const accountStorageAccess = {
    id: 'sites-storage', capability: 'storage.account', reason: 'Keep site settings with their Account.', scope: { enabled: true },
} as const;

export const gscNetworkAccess = {
    id: gscNetwork, capability: 'network', reason: 'Read Search Console and exchange its service account assertion when that connection mode is used.',
    scope: { targets: [GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_TOKEN_ORIGIN].map(origin => ({ kind: 'fixedOrigin' as const, origin })), methods: ['POST'] },
} as const;

export const gscConnectedAccountAccess = {
    id: GSC_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected Search Console account.',
    scope: { serviceRefs: [GSC_SERVICE], operations: ['use'], materializationKinds: ['httpHeaders'] },
} as const;

export const accountDefinition = {
    id: SEO_PLUGIN_ID, version: '0.0.0', displayName: 'SEO & Growth',
    description: 'Crawl sites, audit technical SEO and measure Search Console performance.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    accountCollections: { sites, 'keyword-lists': keywordLists },
    hostAccess: { required: [accountStorageAccess, gscNetworkAccess], optional: [gscConnectedAccountAccess] },
    actions,
};
