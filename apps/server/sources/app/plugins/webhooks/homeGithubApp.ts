import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";

/**
 * This Home's own GitHub App for events, or null when none is chosen: then nothing offers it and no install starts.
 * It is one of the Home's registered GitHub Apps, so its keys stay in that registration.
 */
export function readHomeGithubAppConfiguration(env: NodeJS.ProcessEnv) {
    const publicUrl = resolveConfiguredPublicServerUrl(env);
    const registrationId = env.HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID?.trim();
    const opaqueRouteId = env.HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID?.trim();
    return publicUrl && registrationId && opaqueRouteId ? { publicUrl, registrationId, opaqueRouteId } : null;
}
