import { Platform } from 'react-native';

import { storeListingRoutePath, type buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { resolveAppUrlProtocol } from '@/utils/url/appScheme';

/** A listing's shareable address as a full link: this page's origin on the web, the app's scheme elsewhere. */
export function storeListingShareUrl(route: ReturnType<typeof buildStoreListingRoute>): string {
    const path = storeListingRoutePath(route);
    const origin = Platform.OS === 'web' && globalThis.location?.origin;
    return origin && origin !== 'null' ? new URL(path, origin).href : `${resolveAppUrlProtocol()}//${path}`;
}
