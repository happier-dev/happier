import { base64url, importHmacKey, utf8 } from './encoding.ts';

export const CONFIRM_PATH = '/api/alpha/confirm';
export const UNSUBSCRIBE_PATH = '/api/alpha/unsubscribe';
export const CONFIRM_LIFETIME_MS = 7 * 86400_000;
export const CONTACT_ID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type Purpose = 'confirm' | 'unsubscribe';
export type EmailLinkResult = 'confirmed' | 'unsubscribed' | 'expired' | 'invalid' | 'unavailable';

export async function makeListLink(origin: string, key: CryptoKey, id: string, purpose: Purpose, now = Date.now()): Promise<string> {
    const expiry = purpose === 'confirm' ? now + CONFIRM_LIFETIME_MS : 0;
    const claims = `${id}.${purpose}.${expiry}`;
    const mac = await crypto.subtle.sign('HMAC', key, utf8.encode(claims));
    const url = new URL(purpose === 'confirm' ? CONFIRM_PATH : UNSUBSCRIBE_PATH, origin);
    url.protocol = 'https:';
    url.searchParams.set('t', `${claims}.${base64url(new Uint8Array(mac))}`);
    return url.href;
}

type LinkCheck = { state: 'invalid' | 'expired' } | { state: 'valid'; id: string; expiry: number };

export async function verifyListToken(secret: string, token: string, purpose: Purpose, now: number): Promise<LinkCheck> {
    const [id, tokenPurpose, rawExpiry, mac, extra] = token.split('.', 5);
    if (!CONTACT_ID_PATTERN.test(id) || tokenPurpose !== purpose || !/^\d+$/.test(rawExpiry) ||
        !/^[\w-]{43}$/.test(mac) || extra !== undefined) return { state: 'invalid' };
    const expiry = Number(rawExpiry);
    if (!Number.isSafeInteger(expiry) || (purpose === 'unsubscribe' ? expiry !== 0 : expiry < CONFIRM_LIFETIME_MS)) {
        return { state: 'invalid' };
    }
    const signature = Uint8Array.from(atob(mac.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    // Reject noncanonical base64 padding bits before the constant-time MAC check.
    if (base64url(signature) !== mac) return { state: 'invalid' };
    const key = await importHmacKey(utf8.encode(secret));
    const matches = await crypto.subtle.verify('HMAC', key, signature, utf8.encode(`${id}.${purpose}.${rawExpiry}`));
    if (!matches) return { state: 'invalid' };
    if (purpose === 'confirm' && expiry <= now) return { state: 'expired' };
    return { state: 'valid', id, expiry };
}
