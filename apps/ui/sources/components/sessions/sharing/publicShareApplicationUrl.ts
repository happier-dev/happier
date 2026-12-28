import { Platform } from 'react-native';
import { buildPublicShareApplicationUrlV1 } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { resolveBuildDefaultProfile, resolveDefaultWebappUrl } from '@happier-dev/cli-common/happierCloud';

import { sanitizeServerUrlForShareableLink } from '@/sync/domains/server/url/shareableServerUrl';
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
