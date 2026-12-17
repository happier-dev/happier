import { dataForSeoBrokenBacklinksRef, dataForSeoKeywordGapRef, dataForSeoKeywordIdeasRef } from '@happier-dev/seo-protocol/v1';

export const DATAFORSEO_PLUGIN_ID = dataForSeoKeywordIdeasRef.pluginId;

export const DATAFORSEO_ACTION_IDS = {
    keywordMetrics: 'keywords/metrics',
    keywordIdeas: dataForSeoKeywordIdeasRef.localId,
    serpTop: 'serp/top',
    backlinksSummary: 'backlinks/summary',
    audit: 'checks/audit',
    keywordGap: dataForSeoKeywordGapRef.localId,
    brokenBacklinks: dataForSeoBrokenBacklinksRef.localId,
    aiVisibility: 'ai/visibility',
} as const;
