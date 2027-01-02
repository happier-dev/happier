import { resolveAnalyticsRetentionDays } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';

export function resolveHostedAnalyticsRetentionDays(env: NodeJS.ProcessEnv) {
    return requiresHappierCloudTerms(env)
        ? HAPPIER_CLOUD_PLANS_CATALOG_V1.analytics.pro.retentionDays
        : resolveAnalyticsRetentionDays(env.HAPPIER_ANALYTICS_RETENTION_DAYS);
}

/** Setup and public ingest consume the same Home configuration. */
export function readHostedAnalyticsIngestConfiguration(env: NodeJS.ProcessEnv) {
    const url = env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim() || undefined;
    const visitorSaltSecret = env.HAPPIER_ANALYTICS_VISITOR_SALT_SECRET?.trim() || undefined;
    return { url, visitorSaltSecret, configured: url !== undefined && (visitorSaltSecret !== undefined || !requiresHappierCloudTerms(env)) };
}
