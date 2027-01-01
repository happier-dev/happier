import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { readKnownServerFeaturesSnapshot, getServerFeaturesSnapshot, observePublicServerFeaturesFresh } from '@/sync/api/capabilities/serverFeaturesClient';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';

import type { ExternalOAuthEndpointRequest } from './types';

type HomeWebAddressSource = Readonly<{ serverId: string; request?: ExternalOAuthEndpointRequest }>;

function matchesAppLinkHost(host: string, associatedHost: string | undefined): boolean {
    const pattern = associatedHost?.toLowerCase();
    return host === pattern || (pattern?.startsWith('*.') === true && host.endsWith(pattern.slice(1)));
}

function hasInstalledAppLink(webApp: URL): boolean {
    if (webApp.protocol !== 'https:') return false;
    const config = Constants.expoConfig;
    if (Platform.OS === 'ios') {
        return config?.ios?.associatedDomains?.some(domain =>
            domain.startsWith('applinks:') && matchesAppLinkHost(webApp.host, domain.slice('applinks:'.length).split('?')[0]),
        ) ?? false;
    }
    return config?.android?.intentFilters?.some(filter =>
        filter.action === 'VIEW' && filter.autoVerify === true && [filter.data].flat().some(data =>
            data?.scheme === 'https' && matchesAppLinkHost(webApp.host, data.host),
        ),
    ) ?? false;
}

export async function withInstalledOAuthReturnScheme(
    path: string,
    home?: HomeWebAddressSource,
    allowDesktop = true,
): Promise<string> {
    if (Platform.OS === 'ios' || Platform.OS === 'android') {
        if (!home) return path;
        const snapshot = readKnownServerFeaturesSnapshot({ serverId: home.serverId })
            ?? (home.request
                ? await observePublicServerFeaturesFresh({ request: home.request })
                : await getServerFeaturesSnapshot({ serverId: home.serverId }));
        const webappUrl = snapshot.status === 'ready' ? snapshot.features.capabilities.server.webappUrl : undefined;
        if (!webappUrl || !URL.canParse(webappUrl) || hasInstalledAppLink(new URL(webappUrl))) return path;
    } else if (!allowDesktop || desktopHostKind() !== 'tauri') {
        return path;
    }

    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}desktopCallbackScheme=${encodeURIComponent(resolveAppUrlScheme())}`;
}
