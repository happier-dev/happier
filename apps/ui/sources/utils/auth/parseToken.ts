import { decodeBase64 } from "@/encryption/base64";
import { decodeUTF8, encodeUTF8 } from "@/encryption/text";

export function parseToken(token: string) {
    return parseTokenPayload(token).sub.trim();
}

/** The Account an authenticated token names, if it names one. */
export function readTokenAccountId(credentials: Readonly<{ token: string }>): string | undefined {
    try { return parseToken(credentials.token); }
    catch { return undefined; }
}

/** Whether a token names an end that has passed. One without an end, or that can't be read, is the Home's to judge. */
export function isTokenExpired(token: string): boolean {
    try {
        const { exp } = parseTokenPayload(token);
        return typeof exp === 'number' && exp * 1000 <= Date.now();
    } catch {
        return false;
    }
}

export function parseTokenPayload(token: string): Readonly<Record<string, unknown>> & { sub: string } {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
        throw new Error('Invalid token format: expected "header.payload.signature" with non-empty parts');
    }
    const [header, payload, signature] = parts;

    try {
        const decoded: unknown = JSON.parse(decodeUTF8(decodeBase64(payload)));
        if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
            throw new Error('Invalid token: payload must be an object');
        }
        const claims = decoded as Readonly<Record<string, unknown>>;
        const sub = claims.sub;
        if (typeof sub !== 'string' || sub.trim().length === 0) {
            throw new Error('Invalid token: missing or invalid sub claim');
        }
        return { ...claims, sub };
    } catch (error) {
        if (error instanceof Error && error.message.includes('Invalid token')) {
            throw error; // Re-throw our validation errors
        }
        throw new Error(`Invalid token: failed to decode payload - ${error instanceof Error ? error.message : 'unknown error'}`);
    }
}
