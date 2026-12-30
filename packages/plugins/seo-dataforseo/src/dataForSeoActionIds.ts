import { dataForSeoAiVisibilityRef, dataForSeoBrokenBacklinksRef, dataForSeoGoogleOverviewsRef, dataForSeoKeywordGapRef, dataForSeoKeywordIdeasRef } from '@happier-dev/seo-protocol/v1';

export const DATAFORSEO_PLUGIN_ID = dataForSeoKeywordIdeasRef.pluginId;

export const DATAFORSEO_ACTION_IDS = {
    keywordMetrics: 'keywords/metrics',
    keywordIdeas: dataForSeoKeywordIdeasRef.localId,
    serpTop: 'serp/top',
    backlinksSummary: 'backlinks/summary',
    keywordGap: dataForSeoKeywordGapRef.localId,
    brokenBacklinks: dataForSeoBrokenBacklinksRef.localId,
    googleOverviews: dataForSeoGoogleOverviewsRef.localId,
    aiVisibility: dataForSeoAiVisibilityRef.localId,
} as const;
