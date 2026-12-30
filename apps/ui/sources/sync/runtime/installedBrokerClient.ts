import { Platform } from 'react-native';

import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { readDesktopHostKind, readHostInvoke } from '@/utils/platform/desktopHostIdentity';

/** Identifies the app that can use its embedded Broker pin and installed signing custody. */
export function readInstalledBrokerClient(): 'mobile' | 'desktop' | null {
    if (Platform.OS === 'ios' || Platform.OS === 'android') return 'mobile';
    if (Platform.OS !== 'web' || isEmbedWindowContext()
        || readDesktopHostKind() !== 'tauri' || !readHostInvoke()) return null;

    // Tauri also hosts remote and development URLs. Its packaged protocol has an opaque
    // URL.origin on some platforms, so check the scheme and exact host, including any port.
    const location = globalThis.location;
    if (!location) return null;
    const { protocol, host } = location;
    if (protocol === 'tauri:' && host === 'localhost') return 'desktop';
    if ((protocol === 'http:' || protocol === 'https:') && host === 'tauri.localhost') return 'desktop';
    return null;
}
