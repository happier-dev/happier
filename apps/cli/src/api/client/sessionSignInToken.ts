import { tokenExpiresSoon } from '@/cloud/decodeJwtPayload';
import { normalizeServerHttpBaseUrl } from './serverHttpBaseUrl';

type SignInHolder = Readonly<{
    readServerUrl: () => string;
    /** Reads this Session's own custody, which ends with the Session. */
    resolveToken: () => Promise<string>;
}>;

type HeldSignIn = {
    /** The open Sessions that launched with this token. */
    readonly holders: Set<SignInHolder>;
    current: string;
    renewal: Promise<string> | null;
};

const heldSignIns = new Map<string, HeldSignIn>();

/**
 * A Session keeps its launch token for life, as the name of its sign-in: its clients, Runs and catalogs
 * hold and compare it. While the Session is open, requests to its Home send that sign-in's renewed token.
 * A guest's Session names the computer's sign-in this way. Never called for an isolated one-Session runner
 * (`createRestrictedSessionBackendApi`), whose requests send exactly the token they were given.
 */
export function holdSessionSignIn(input: Readonly<{ token: string }> & SignInHolder): () => void {
    const held: HeldSignIn = heldSignIns.get(input.token) ?? { holders: new Set(), current: input.token, renewal: null };
    heldSignIns.set(input.token, held);
    const holder: SignInHolder = { readServerUrl: input.readServerUrl, resolveToken: input.resolveToken };
    held.holders.add(holder);
    return () => {
        held.holders.delete(holder);
        if (held.holders.size === 0 && heldSignIns.get(input.token) === held) heldSignIns.delete(input.token);
    };
}

/** Whether `sent` is the launch token itself or the renewed one that open Sessions send in its place. */
export function isSessionSignInToken(launchToken: string, sent: string): boolean {
    return sent === launchToken || sent === heldSignIns.get(launchToken)?.current;
}

export function updateHeldSessionSignIn(launchToken: string, current: string): void {
    const held = heldSignIns.get(launchToken);
    if (held) held.current = current;
}

function isHomeRequest(held: HeldSignIn, requestUrl: string): boolean {
    const url = normalizeServerHttpBaseUrl(requestUrl);
    return [...held.holders].some(({ readServerUrl }) => {
        const home = normalizeServerHttpBaseUrl(readServerUrl());
        return url === home || url.startsWith(`${home}/`) || url.startsWith(`${home}?`);
    });
}

/** The open Sessions share one answer; one of them may not have it, for example a guest's without its daemon. */
async function renewHeldSignIn(held: HeldSignIn, token: string): Promise<string> {
    for (const { resolveToken } of held.holders) {
        const current = await resolveToken().catch(() => token);
        if (current !== token) return current;
    }
    return token;
}

/**
 * The token to send to `requestUrl` for a held token. Answers without waiting unless an open Session's
 * launch token and its renewed one are both near expiry; requests arriving then share one renewal.
 */
export function sessionSignInToken(token: string, requestUrl: () => string): string | Promise<string> {
    const held = heldSignIns.get(token);
    if (!held || (held.current === token && !tokenExpiresSoon(token)) || !isHomeRequest(held, requestUrl())) return token;
    if (!tokenExpiresSoon(held.current)) return held.current;
    // A failed renewal is not remembered: this request sends the launch token and the next one tries again.
    return held.renewal ??= renewHeldSignIn(held, token)
        .then(current => held.current = current)
        .finally(() => { held.renewal = null; });
}
