export const SEO_PLUGIN_ID = 'happier.seo';
export const GSC_SERVICE = 'gsc';
export const GSC_OAUTH_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
export const gscServiceRef = { pluginId: SEO_PLUGIN_ID, localId: GSC_SERVICE } as const;
export const PRODUCT_CONTEXT_PATH = '.agents/product-marketing.md';
export const SEO_ACTION_IDS = {
    sitesList: 'sites/list', siteSave: 'sites/save', siteMove: 'sites/move', sitePlacement: 'sites/placement', siteRemove: 'sites/remove',
    historyExport: 'sites/history-export', historyImportBegin: 'sites/history-import-begin',
    historyImport: 'sites/history-import', historyImportFinish: 'sites/history-import-finish',
    siteRemoveLocal: 'sites/remove-local',
    crawlRun: 'crawls/run', crawlsList: 'crawls/list', crawlDiff: 'crawls/diff',
    audit: 'audit/run', auditLocal: 'audit/local-run', pagesList: 'pages/list', gscSync: 'gsc/sync', gscReport: 'gsc/report', gscReportLocal: 'gsc/local-report',
    cwvSync: 'cwv/sync', cwvCruxSync: 'cwv/crux-sync', cwvRead: 'cwv/read', cwvLabRun: 'cwv/lab-run',
    indexNowSubmit: 'indexnow/submit', indexNowReceipts: 'indexnow/receipts', redirectSuggestions: 'redirects/suggest', gscInspect: 'gsc/inspect-url',
    searchSync: 'search/sync', searchReport: 'search/report',
    keywordsList: 'keywords/list', keywordsSave: 'keywords/save', keywordsRemove: 'keywords/remove',
    deployLearning: 'deploy-impact/learn',
    keywordMetric: 'keywords/metric', siteContext: 'sites/product-context',
} as const;

export const seoRedirectSuggestionsRef = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.redirectSuggestions } as const;

// Shared by the optional Keyword Library discovery and the provider that advertises it.
export const dataForSeoKeywordIdeasRef = { pluginId: 'happier.seo.dataforseo', localId: 'keywords/ideas' } as const;

export function seoActionId(localId: (typeof SEO_ACTION_IDS)[keyof typeof SEO_ACTION_IDS]) {
    return `${SEO_PLUGIN_ID}/actions/${localId}` as const;
}
