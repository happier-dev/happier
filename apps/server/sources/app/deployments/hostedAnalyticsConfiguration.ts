import { requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';

/** Setup and public ingest consume the same Home configuration. */
export function readHostedAnalyticsIngestConfiguration(env: NodeJS.ProcessEnv) {
    const url = env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim() || undefined;
    const visitorSaltSecret = env.HAPPIER_ANALYTICS_VISITOR_SALT_SECRET?.trim() || undefined;
    return { url, visitorSaltSecret, configured: url !== undefined && (visitorSaltSecret !== undefined || !requiresHappierCloudTerms(env)) };
}
