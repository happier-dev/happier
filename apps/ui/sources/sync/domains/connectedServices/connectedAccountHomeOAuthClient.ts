import { resolveConnectedAccountPublicOAuthClient } from '@happier-dev/cli-common/connectedAccounts';
import { CONNECTED_ACCOUNT_HOME_OAUTH_CLIENT_CAPABILITY, type PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

/**
 * What a sign-in method has from this Home: it needs no client of the Home, the Home has one, the person can bring
 * their own, the Home has none, or the Home has not answered.
 */
export type ConnectedAccountHomeOAuthClientState = 'notNeeded' | 'available' | 'ownClient' | 'unavailable' | 'unknown';

export function usesConnectedAccountHomeOAuthClient(
    mode: PluginConnectedAccountAuthenticationModeV2,
    capabilities: readonly string[] | null | undefined,
): boolean {
    if (mode.kind === 'manual') return false;
    return mode.clientConfiguration !== undefined
        || mode.kind === 'oauthAuthorizationCode' && capabilities?.includes(CONNECTED_ACCOUNT_HOME_OAUTH_CLIENT_CAPABILITY) === true;
}

/** The one answer adding an account and reconnecting one both read before they offer a sign-in. */
export function readConnectedAccountHomeOAuthClientState(input: Readonly<{
    service: PluginContributionIdentityV1;
    mode: PluginConnectedAccountAuthenticationModeV2;
    capabilities: readonly string[] | null | undefined;
    /** The Home's answered features, or null while it has not answered. */
    features: FeaturesResponse | null;
}>): ConnectedAccountHomeOAuthClientState {
    const { service, mode, features } = input;
    if (mode.kind === 'manual') return 'notNeeded';
    const uses = usesConnectedAccountHomeOAuthClient(mode, input.capabilities);
    if (!features) return uses ? 'unknown' : 'notNeeded';
    if (resolveConnectedAccountPublicOAuthClient({ service, modeId: mode.id, defaultScopes: mode.scopes,
        clients: features.capabilities.connectedServices.publicOAuthClients })) return 'available';
    if (!uses) return 'notNeeded';
    return mode.clientConfiguration ? 'ownClient' : 'unavailable';
}

/** Whether a new sign-in can start with this method here: the service list and the sign-in both offer only these. */
export function startsConnectedAccountSignInOnHome(
    input: Parameters<typeof readConnectedAccountHomeOAuthClientState>[0],
): boolean {
    return readConnectedAccountHomeOAuthClientState(input) !== 'unavailable';
}
