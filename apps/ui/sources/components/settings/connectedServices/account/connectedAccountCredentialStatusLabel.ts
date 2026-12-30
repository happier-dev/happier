import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } from '@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginAgentSettingsRoute } from '@/agents/catalog/agentSettingsRoutes';
import { t } from '@/text';
import type { ConnectedServiceCredentialHealthStatusV1, ConnectedServiceCredentialRefreshFailureKindV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
export { isConnectedAccountSignedOut, isConnectedAccountSignInRetired } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';

/**
 * The one credential-health → user-facing label mapping for connected accounts.
 * Every surface reads the producer's optional reason here, without inferring
 * expiry, revocation or plan from a credential failure category.
 */
export function resolveConnectedAccountCredentialStatusLabel(
    status: ConnectedServiceCredentialHealthStatusV1,
    statusReason?: ConnectedServiceCredentialRefreshFailureKindV1,
    account?: SignedOutAccount,
): string {
    if (status === 'connected') return t('connectedServices.detail.profiles.connected');
    if (status === 'refreshing') return t('connectedServices.detail.profiles.refreshing');
    if (status === 'refresh_failed_retryable') {
        return t('connectedServices.detail.profiles.refreshFailedRetryable');
    }
    let reason: string;
    switch (statusReason) {
        case 'invalid_grant':
        case 'provider_401':
        case 'provider_403':
            reason = t('connectedServicesSettings.signInNoLongerAccepted');
            break;
        case 'invalid_client':
            reason = t('connectedServicesSettings.appAccessRemoved');
            break;
        case 'missing_refresh_token':
            reason = t('connectedServicesSettings.cannotRefreshByItself');
            break;
        default:
            return presentConnectedAccountSignedOut(account).state;
    }
    return t('connectedServicesSettings.signedOutWithReason', { reason });
}

/** What decides a signed-out account's words: the method its Home still knows for it (null when that is gone) and its service. */
export type SignedOutAccount = Readonly<{
    authenticationModeId?: string | null;
    ref?: Readonly<{ service: PluginContributionIdentityV1 }>;
}>;

const GEMINI_SERVICE_KEY = buildQualifiedPluginContributionKey(BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID.gemini.service);

/**
 * The one vocabulary for a signed-out connected account, on every surface (rail, pool members, Runs through,
 * Home): the state, its next step, and the two joined where a row has no room for a button. An account whose sign-in
 * no longer exists is never asked to sign in again: it says so, and what to use instead (`retired`).
 */
export function presentConnectedAccountSignedOut(account?: SignedOutAccount | null): Readonly<{
    state: string; action: string; phrase: string;
    retired?: Readonly<{ title: string; next: string; agent?: Readonly<{ label: string; route: string }> }>;
}> {
    if (account?.authenticationModeId !== null) {
        const state = t('connectedServicesSettings.signedOut');
        const action = t('connectedServicesSettings.signInAgain');
        return { state, action, phrase: joinHappierFacts(state, action) };
    }
    const state = t('connectedServicesSettings.signInRetired');
    const action = t('connectedServicesSettings.signInRetiredAction');
    const gemini = account.ref !== undefined && buildQualifiedPluginContributionKey(account.ref.service) === GEMINI_SERVICE_KEY;
    return { state, action, phrase: joinHappierFacts(state, action), retired: gemini ? {
        title: t('connectedServicesSettings.signInRetiredGemini'),
        next: t('connectedServicesSettings.signInRetiredGeminiNext'),
        // Google's own successor for the same Google account.
        agent: { label: t('connectedServicesSettings.signInRetiredGeminiAgent'),
            route: createPluginAgentSettingsRoute(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.antigravity) },
    } : { title: state, next: t('connectedServicesSettings.signInRetiredNext') } };
}
