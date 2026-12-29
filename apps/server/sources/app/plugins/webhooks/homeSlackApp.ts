import { readPrivateDeploymentBrokerOrigin } from "@/app/deployments/privateBroker/submitPrivateBrokerOperation";
import { isHappierCloudCredentialDeployment, resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";

export function readHomeSlackInstallationRefusal(env: NodeJS.ProcessEnv): 'broker_operation_unavailable' | undefined {
    return isHappierCloudCredentialDeployment(env) ? 'broker_operation_unavailable' : undefined;
}

/** This Home's own Slack app, or null when it is not fully set up: then nothing offers it and no install starts. */
export function readHomeSlackAppConfiguration(env: NodeJS.ProcessEnv) {
    if (readPrivateDeploymentBrokerOrigin(env) || readHomeSlackInstallationRefusal(env)) return null;
    const publicUrl = resolveConfiguredPublicServerUrl(env);
    const app = readOperatorSlackAppConfiguration(env);
    const opaqueRouteId = env.HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID?.trim();
    return publicUrl && app && opaqueRouteId ? { ...app, publicUrl, opaqueRouteId } : null;
}

export function readOperatorSlackAppConfiguration(env: NodeJS.ProcessEnv) {
    const appId = env.HAPPIER_ALWAYS_ON_SLACK_APP_ID?.trim();
    const clientId = env.HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID?.trim();
    const clientSecret = env.HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET?.trim();
    const scope = env.HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES?.trim();
    return appId && clientId && clientSecret && scope ? { appId, clientId, clientSecret, scope } : null;
}
