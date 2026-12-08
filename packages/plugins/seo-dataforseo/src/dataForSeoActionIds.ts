import { dataForSeoKeywordIdeasRef } from '@happier-dev/plugins-seo/checks';

export const DATAFORSEO_PLUGIN_ID = dataForSeoKeywordIdeasRef.pluginId;

export const DATAFORSEO_ACTION_IDS = {
    keywordMetrics: 'keywords/metrics',
    keywordIdeas: dataForSeoKeywordIdeasRef.localId,
    serpTop: 'serp/top',
    backlinksSummary: 'backlinks/summary',
    audit: 'checks/audit',
    keywordGap: 'keywords/gap',
    brokenBacklinks: 'backlinks/broken',
    aiVisibility: 'ai/visibility',
} as const;
