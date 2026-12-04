export const SEO_PLUGIN_ID = 'happier.seo';
export const SEO_ACTION_IDS = {
    sitesList: 'sites/list', siteSave: 'sites/save', siteRemove: 'sites/remove',
    crawlRun: 'crawls/run', crawlsList: 'crawls/list', crawlDiff: 'crawls/diff',
    audit: 'audit/run', pagesList: 'pages/list', gscSync: 'gsc/sync', gscReport: 'gsc/report',
} as const;

export function seoActionId(localId: (typeof SEO_ACTION_IDS)[keyof typeof SEO_ACTION_IDS]) {
    return `${SEO_PLUGIN_ID}/actions/${localId}` as const;
}
