const NORMALIZED_CROCKFORD_TOKEN = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/u;

export function normalizeConversationPairingToken(value: string): string | null {
    const normalized = value
        .trim()
        .toUpperCase()
        .replace(/O/gu, '0')
        .replace(/[IL]/gu, '1');
    return NORMALIZED_CROCKFORD_TOKEN.test(normalized) ? normalized : null;
}

/**
 * What a chat message says about pairing: `null` when it is not a pairing command, else its normalized code or the
 * fact that it carries none. The computer and the Home read the same message, so they read it here.
 */
export function readConversationPairingCommand(text: string): Readonly<{ token: string | null }> | null {
    const [command, ...rest] = text.trim().split(/\s+/u);
    if (command !== '/pair' && command !== '/start') return null;
    return { token: rest.length === 1 ? normalizeConversationPairingToken(rest[0]!) : null };
}
