export const POSTHOG_PLUGIN_ID = 'happier.posthog';
export const POSTHOG_CONNECTED_ACCOUNT_PURPOSE = 'posthog-api';
export const POSTHOG_METRIC_ACTION_IDS = {
    configuration: 'posthog/configuration',
    listSavedInsights: 'posthog/saved-insights/list',
    readSavedInsight: 'posthog/saved-insights/read',
} as const;
