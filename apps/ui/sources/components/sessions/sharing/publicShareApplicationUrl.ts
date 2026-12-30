import { Platform } from 'react-native';
import { buildPublicShareApplicationUrlV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { resolveBuildDefaultProfile, resolveDefaultWebappUrl } from '@happier-dev/cli-common/happierCloud';

import { getCachedReadyServerFeatures } from '@/sync/api/capabilities/getReadyServerFeatures';
import { resolvePreferredShareableServerUrl, resolveValidatedShareableServerUrl, sanitizeServerUrlForShareableLink } from '@/sync/domains/server/url/shareableServerUrl';
import { getSavedHomeConnectionAddress, getServerProfileById, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { buildHomeApplicationUrl } from '@/sync/domains/server/url/resolveWebappUrlFromServerUrl';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { resolveWebDeploymentBaseUrl } from '@/utils/web/resolveWebDeploymentBaseUrl';

export function buildPublicShareApplicationUrl(params: Readonly<{
    applicationBaseUrl: string;
    token: string;
    serverUrl?: string | null;
}>): string {
    return buildPublicShareApplicationUrlV1({ ...params, serverUrl: sanitizeServerUrlForShareableLink(params.serverUrl) });
}

/**
 * The current web deployment's base URL, or the configured web app on native.
 */
export function resolvePublicShareApplicationBaseUrl(): string {
    if (Platform.OS === 'web') {
        return resolveWebDeploymentBaseUrl();
    }
    const configuredWebAppUrl = (process.env.EXPO_PUBLIC_HAPPY_WEBAPP_URL || '').trim();
    return configuredWebAppUrl || resolveDefaultWebappUrl(resolveBuildDefaultProfile().home?.url ?? '');
}

/** Copy a signed-in route to the item on its own Home from either installed app. */
export function resolvePublicShareApplicationUrl(routePath: string, serverId: string): string | null {
    if (Platform.OS === 'web' && !isDesktopHost()) {
        return `${resolveWebDeploymentBaseUrl()}${routePath}`;
    }
    const home = getServerProfileById(serverId);
    if (!home) return null;
    const webappUrl = getCachedReadyServerFeatures({ serverId })?.capabilities.server.webappUrl;
    return buildHomeApplicationUrl(routePath, resolveReachableHomeUrl(home), webappUrl);
}

/** Where others, or a server elsewhere, reach this Home: an address they can use goes before this computer's own one. */
export function resolveReachableHomeUrl(home: ServerProfile): string {
    const canonicalServerUrl = home.canonicalServerUrl ?? home.serverUrl;
    const connectionAddress = getSavedHomeConnectionAddress({ canonicalServerUrl, serverIdentityId: home.serverIdentityId });
    return resolvePreferredShareableServerUrl({
        preferredShareableServerUrl: resolveValidatedShareableServerUrl({
            shareableServerUrl: home.shareableServerUrl,
            validatedAgainstServerUrl: home.shareableServerUrlValidatedAgainstServerUrl,
            currentServerUrl: home.serverUrl,
        }),
        canonicalServerUrl,
        activeServerUrl: connectionAddress,
    }) ?? connectionAddress;
}
