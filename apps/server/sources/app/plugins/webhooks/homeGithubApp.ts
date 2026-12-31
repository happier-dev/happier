import type { SharedGitHubWebhookVerifierReferenceV1 } from "@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1";

import type { GitHubAppRegistrationSecretsV1 } from "@/app/integrations/github/githubManagedApp";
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

export function readSharedGitHubWebhookVerifierReferenceV1(
    secrets: GitHubAppRegistrationSecretsV1,
): SharedGitHubWebhookVerifierReferenceV1 | undefined {
    if (!secrets.broker?.secretHealth.webhookSecretConfigured) return undefined;
    // The Broker follows signed replacements from this pin. Existing event permissions bind to the same pin.
    const { homeId, brokerId, entryDigest } = secrets.broker.reference;
    return { v: 1, operator: "github", homeId, brokerId, entryDigest };
}
