import { tokenExpiresSoon } from '@/cloud/decodeJwtPayload';
import { normalizeServerHttpBaseUrl } from './serverHttpBaseUrl';

type HeldSignIn = {
    /** One Home address reader per open Session that launched with this token. */
    readonly homes: Set<() => string>;
    /** Reads the calling Session's own custody, so Sessions that share a launch token can share it. */
    readonly resolveToken: () => Promise<string>;
    current: string;
    renewal: Promise<string> | null;
};

const heldSignIns = new Map<string, HeldSignIn>();

/**
 * A Session keeps its launch token for life, as the name of its sign-in: its clients, Runs and catalogs
 * hold and compare it. While the Session is open, requests to its Home send that sign-in's renewed token.
 * Never called for a restricted Runner, whose requests send exactly the token they were given.
 */
export function holdSessionSignIn(input: Readonly<{
    token: string;
    readServerUrl: () => string;
    resolveToken: () => Promise<string>;
}>): () => void {
    const held = heldSignIns.get(input.token)
        ?? { homes: new Set(), resolveToken: input.resolveToken, current: input.token, renewal: null };
    heldSignIns.set(input.token, held);
    const readServerUrl = () => input.readServerUrl();
    held.homes.add(readServerUrl);
    return () => {
        held.homes.delete(readServerUrl);
        if (held.homes.size === 0 && heldSignIns.get(input.token) === held) heldSignIns.delete(input.token);
    };
}

function isHomeRequest(held: HeldSignIn, requestUrl: string): boolean {
    const url = normalizeServerHttpBaseUrl(requestUrl);
    return [...held.homes].some(readServerUrl => {
        const home = normalizeServerHttpBaseUrl(readServerUrl());
        return url === home || url.startsWith(`${home}/`) || url.startsWith(`${home}?`);
    });
}

/**
 * The token to send to `requestUrl` for a held token. Answers without waiting unless an open Session's
 * launch token and its renewed one are both near expiry; requests arriving then share one renewal.
 */
export function sessionSignInToken(token: string, requestUrl: () => string): string | Promise<string> {
    const held = heldSignIns.get(token);
    if (!held || !tokenExpiresSoon(token) || !isHomeRequest(held, requestUrl())) return token;
    if (!tokenExpiresSoon(held.current)) return held.current;
    // A failed renewal is not remembered: this request sends the launch token and the next one tries again.
    return held.renewal ??= held.resolveToken()
        .then(current => held.current = current, () => token)
        .finally(() => { held.renewal = null; });
}
