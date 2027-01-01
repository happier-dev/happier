import { Platform } from 'react-native';
import { classifyPairingLink } from '@/auth/pairing/classifyPairingLink';
import { buildAccountConnectRoutePath } from '@/auth/pairing/accountConnectUrl';
import { buildExpiredHomeQrRestoreRoutePath, buildHomeQrInviteRestoreRoutePath } from '@/auth/pairing/pairingUrl';
import { LEGACY_PAIRING_UPDATE_REQUIRED_RESTORE_ROUTE_PATH } from '@/auth/pairing/legacyPairingUpdateRequiredRoute';
import { resolveTerminalConnectWebHref, TERMINAL_CONNECT_WEB_PATH } from '@/utils/path/terminalConnectUrl';
import { captureNativeVoiceShortcut } from '@/voice/session/nativeVoiceShortcut';
import { isAcceptedHappierUrlProtocol } from './appScheme';
import { captureNativeArtifactSignedInLinkSecret } from './artifactSignedInLinkSecret';

function resolvePairingSystemPath(path: string): string {
    const link = classifyPairingLink(path);
    switch (link.kind) {
        case 'legacy_pairing': return LEGACY_PAIRING_UPDATE_REQUIRED_RESTORE_ROUTE_PATH;
        case 'home_qr_invite': return buildHomeQrInviteRestoreRoutePath(link.rawLink, 'enter_home') ?? path;
        case 'expired_home_qr_invite': return buildExpiredHomeQrRestoreRoutePath('enter_home', link.direction);
        case 'account_connect': return buildAccountConnectRoutePath(link);
        case 'source_setup': return link.path;
        case 'terminal_connect':
        case 'team_join':
        case 'unknown': return path;
    }
}

type NativeSystemPath = Readonly<{ path: string; initial: boolean }>;

/** A warm Voice shortcut delivers its command without changing the Expo route. */
export function redirectNativeSystemPath(input: NativeSystemPath & { initial: true }): string;
export function redirectNativeSystemPath(input: NativeSystemPath): string | null;
export function redirectNativeSystemPath({ path, initial }: NativeSystemPath): string | null {
    if (Platform.OS === 'ios' && captureNativeVoiceShortcut(path)) return initial ? '/' : null;
    try {
        // Expo's launcher intent opens Home after selecting its development bundle.
        if (new URL(path).hostname === 'expo-development-client') return '/';
    } catch {
        // Scheme-less Router paths have no development-launcher hostname.
    }
    const systemPath = resolvePairingSystemPath(path);
    if (systemPath !== path) return systemPath;
    // Phones ask at `/terminal`; both link forms arrive there with their values still encoded.
    const terminalHref = resolveTerminalConnectWebHref(path);
    if (terminalHref) return `/terminal?${terminalHref.slice(TERMINAL_CONNECT_WEB_PATH.length + 1)}`;
    const href = readNativeAppLinkLocation(path);
    if (href && captureNativeArtifactSignedInLinkSecret(path, href)) return href;
    return path;
}

/** One native URI codec for OS Linking and desktop deep-link delivery. */
export function resolveNativeAppLinkHref(url: string): string | null {
    const href = resolveNativeAppLinkPath(url, 'intent');
    if (href) captureNativeArtifactSignedInLinkSecret(url, href);
    return href;
}

/** Read the location for passive observers of a platform URL. */
export function readNativeAppLinkLocation(url: string): string | null {
    return resolveNativeAppLinkPath(url, 'location');
}

function resolveNativeAppLinkPath(url: string, purpose: 'intent' | 'location'): string | null {
    let parsed: URL;
    try { parsed = new URL(url, 'https://native.invalid'); } catch { return null; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && !isAcceptedHappierUrlProtocol(parsed.protocol)) return null;
    if (purpose === 'intent') {
        const systemPath = resolvePairingSystemPath(url);
        if (systemPath !== url) return systemPath;
    }
    // Universal links already carry their internal route in the pathname.
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return `${parsed.pathname}${parsed.search}`;
    }
    // Native capture is an intent handled before renderer readiness, like notification activation.
    if (parsed.hostname === 'notification-action' || parsed.hostname === 'capture'
        || (!parsed.hostname && (parsed.pathname === '/capture' || parsed.pathname === '/capture/'))) return null;
    const terminalHref = resolveTerminalConnectWebHref(url);
    if (terminalHref) return terminalHref;
    const pathname = parsed.pathname.startsWith('/') ? parsed.pathname : `/${parsed.pathname}`;
    const path = parsed.hostname ? `/${parsed.hostname}${pathname === '/' ? '' : pathname}` : pathname;
    if (path.startsWith('//')) return null;
    return `${path}${parsed.search}`;
}
