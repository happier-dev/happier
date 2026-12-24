import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";

/** This Home's own Slack app, or null when it is not fully set up: then nothing offers it and no install starts. */
export function readHomeSlackAppConfiguration(env: NodeJS.ProcessEnv) {
    const publicUrl = resolveConfiguredPublicServerUrl(env);
    const appId = env.HAPPIER_ALWAYS_ON_SLACK_APP_ID?.trim();
    const clientId = env.HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID?.trim();
    const clientSecret = env.HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET?.trim();
    const scope = env.HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES?.trim();
    const opaqueRouteId = env.HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID?.trim();
    return publicUrl && appId && clientId && clientSecret && scope && opaqueRouteId
        ? { publicUrl, appId, clientId, clientSecret, scope, opaqueRouteId } : null;
}
