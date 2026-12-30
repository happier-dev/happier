import { classifyHomeHttpHostname, HomeApplicationOriginV1Schema, isHomeApplicationTransportDowngrade } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { isLoopbackHostname as isProtocolLoopbackHostname, normalizeHostnameForLoopbackCheck } from '@happier-dev/protocol/server/urls/loopbackHostname';

/** A tailnet or VPN address: private like a LAN one, but reached from elsewhere. */
export function isPrivateNetworkHostname(hostname: string): boolean {
    const range = classifyHomeHttpHostname(hostname);
    return range === 'cgnat' || range === 'ula' || range === 'tailnet';
}

export function isLocalishHostname(hostname: string): boolean {
    const range = classifyHomeHttpHostname(hostname);
    // A tailnet hostname can also be a public HTTPS address.
    return (range !== null && range !== 'tailnet') || normalizeHostnameForLoopbackCheck(hostname) === '0.0.0.0';
}

export function isLoopbackHostname(hostname: string): boolean {
    // 0.0.0.0 is not loopback, but it is equally unusable as a destination on
    // another device. Keep that call-site policy separate from the protocol's
    // canonical loopback predicate.
    return isProtocolLoopbackHostname(hostname)
        || normalizeHostnameForLoopbackCheck(hostname) === '0.0.0.0';
}

export function isLocalishServerUrl(serverUrl: string): boolean {
    try {
        const url = new URL(serverUrl);
        return isLocalishHostname(url.hostname);
    } catch {
        return false;
    }
}

export function isLoopbackServerUrl(serverUrl: string): boolean {
    try {
        const url = new URL(serverUrl);
        return isLoopbackHostname(url.hostname);
    } catch {
        return false;
    }
}

export function isInsecureRemoteHttpServerUrl(serverUrl: string): boolean {
    try {
        const url = new URL(serverUrl);
        if (url.protocol !== 'http:') return false;
        return classifyHomeHttpHostname(url.hostname) === null && !isLoopbackHostname(url.hostname);
    } catch {
        return false;
    }
}

export function canSafelyAutoAdoptCanonicalServerUrl(params: Readonly<{
    currentUrl: string;
    advertisedUrl: string;
}>): boolean {
    let current: URL;
    let advertised: URL;
    try {
        current = new URL(params.currentUrl);
        advertised = new URL(params.advertisedUrl);
    } catch {
        return false;
    }

    if (!HomeApplicationOriginV1Schema.safeParse(params.advertisedUrl).success
        || isHomeApplicationTransportDowngrade(params.currentUrl, params.advertisedUrl)) return false;

    const currentPath = current.pathname.replace(/\/+$/, '');
    const advertisedPath = advertised.pathname.replace(/\/+$/, '');

    // Safe upgrade: same host/path, http -> https.
    if (current.protocol === 'http:' && advertised.protocol === 'https:' && current.host === advertised.host && currentPath === advertisedPath) {
        return true;
    }

    const currentLocalish = isLocalishHostname(current.hostname);
    const advertisedLocalish = isLocalishHostname(advertised.hostname);

    // Safe upgrade: local-only URL -> non-local canonical URL (shareable).
    if (currentLocalish && !advertisedLocalish) return true;

    return false;
}
