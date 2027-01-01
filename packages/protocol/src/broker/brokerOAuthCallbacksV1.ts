import { CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1 } from '../connect/oauthAuthorizationResponse.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';

export const BROKER_OAUTH_CALLBACK_PATH_V1 = '/v1/broker/oauth/callback';

export function readBrokerOAuthCallbackV1(value: string): URL | null {
    try {
        const url = new URL(value);
        return url.href === value && url.protocol === 'https:' && url.pathname === BROKER_OAUTH_CALLBACK_PATH_V1
            && !url.search && !url.hash && !url.username && !url.password ? url : null;
    } catch {
        return null;
    }
}

const returnFragment = 'brokerOAuth';

export function readBrokerOAuthAppCallbackV1(value: string): URL | null {
    try {
        const url = new URL(value);
        return url.href === value && url.protocol === 'https:' && url.pathname.endsWith(CONNECTED_ACCOUNT_OAUTH_CALLBACK_PATH_V1)
            && !url.search && !url.hash && !url.username && !url.password ? url : null;
    } catch {
        return null;
    }
}

export function formatBrokerOAuthAppReturnV1(callbackUrl: string, entryDigest: string, returnValue: string): string {
    const url = readBrokerOAuthAppCallbackV1(callbackUrl);
    if (!url || !decodeCanonicalBase64UrlFixedLength(entryDigest, 32) || !decodeCanonicalBase64UrlFixedLength(returnValue, 32)) {
        throw new TypeError('Invalid Broker OAuth return');
    }
    url.hash = returnFragment + '=' + entryDigest + '.' + returnValue;
    return url.href;
}

export function readBrokerOAuthAppReturnV1(value: string, callbackUrl: string): { entryDigest: string; returnValue: string } | null {
    const callback = readBrokerOAuthAppCallbackV1(callbackUrl);
    if (!callback) return null;
    try {
        const url = new URL(value);
        if (url.origin !== callback.origin || url.pathname !== callback.pathname || url.search || url.username || url.password) return null;
        const prefix = '#' + returnFragment + '=';
        if (!url.hash.startsWith(prefix)) return null;
        const [entryDigest, returnValue, ...rest] = url.hash.slice(prefix.length).split('.');
        return rest.length === 0 && entryDigest && returnValue && decodeCanonicalBase64UrlFixedLength(entryDigest, 32)
            && decodeCanonicalBase64UrlFixedLength(returnValue, 32) ? { entryDigest, returnValue } : null;
    } catch {
        return null;
    }
}
