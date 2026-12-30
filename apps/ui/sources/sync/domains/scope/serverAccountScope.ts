export type ServerAccountScope = Readonly<{
    serverId: string;
    accountId: string;
}>;

/** Host-private requester retained by a locally admitted Account Action and its children. */
export const admittedAccountActionRequester = Symbol('admittedAccountActionRequester');

export type AdmittedAccountActionRequester = Readonly<{
    [admittedAccountActionRequester]?: ServerAccountScope;
}>;

/** Agent Session provenance from the App's authenticated Machine continuation. */
export const admittedClientAgentSession = Symbol('admittedClientAgentSession');

export type AdmittedClientAgentSession = Readonly<{
    [admittedClientAgentSession]?: ServerAccountScope & Readonly<{ sessionId: string }>;
}>;

/** Currentness and synchronous retirement for one exact Home/Account scope. */
export type ServerAccountScopeLifetime = Readonly<{
    scope: ServerAccountScope;
    /** Credential-owned display lifetime when this binding itself belongs to a mounted reader. */
    accountLifetime?: ServerAccountScopeLifetime;
    isCurrent(): boolean;
    /**
     * A finite reader whose work ended while its Account stays current. Shared answers hand
     * it off to their next reader; this is not retirement and does not evict them.
     */
    isReleased?(): boolean;
    onRetire(cancel: () => void): Readonly<{ dispose(): void }>;
}>;

/** Retained projections follow the Account, while effects keep their captured reader lifetime. */
export function readServerAccountScopeOwnerLifetime(lifetime: ServerAccountScopeLifetime): ServerAccountScopeLifetime {
    return lifetime.accountLifetime ?? lifetime;
}

function normalizeServerAccountScopePart(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function createServerAccountScope(serverId: unknown, accountId: unknown): ServerAccountScope | null {
    const normalizedServerId = normalizeServerAccountScopePart(serverId);
    const normalizedAccountId = normalizeServerAccountScopePart(accountId);
    if (!normalizedServerId || !normalizedAccountId) return null;
    return {
        serverId: normalizedServerId,
        accountId: normalizedAccountId,
    };
}

export function areServerAccountScopesEqual(
    a: ServerAccountScope | null | undefined,
    b: ServerAccountScope | null | undefined,
): boolean {
    if (!a || !b) return false;
    return a.serverId === b.serverId && a.accountId === b.accountId;
}

function encodeScopePart(value: string): string {
    return `${value.length}:${value}`;
}

/**
 * Whether a key of any device store belongs to this Home, and to this Account when one is named. Stores embed the scope
 * suffix above or the bare ids, sometimes URI-encoded.
 */
export function storedKeyNamesAccount(key: string, serverId: string, accountId?: string): boolean {
    const suffix = encodeScopePart(serverId) + (accountId === undefined ? '' : encodeScopePart(accountId));
    let decoded = key;
    try { decoded = decodeURIComponent(key); } catch { /* Not an encoded key. */ }
    return [key, decoded].some(text => {
        // A digit before it would make this the end of a longer id's length.
        for (let at = text.indexOf(suffix); at >= 0; at = text.indexOf(suffix, at + 1)) if (!/\d/.test(text[at - 1] ?? '')) return true;
        const parts = text.split(/[:"\0]/);
        return parts.includes(serverId) && (accountId === undefined || parts.includes(accountId));
    });
}

export function serverAccountScopeKeySuffix(scope: ServerAccountScope): string {
    return `${encodeScopePart(scope.serverId)}${encodeScopePart(scope.accountId)}`;
}

/** Collision-safe identity for an ordered set of exact Home/Account scopes. */
export function serverAccountScopeListKey(scopes: readonly ServerAccountScope[]): string {
    return scopes.map((scope) => encodeScopePart(serverAccountScopeKeySuffix(scope))).join('');
}

/** Reads the length-delimited Home and Account prefix of a stored resource key. */
export function readServerAccountScopeKeyPrefix(key: string): Readonly<{ scope: ServerAccountScope; length: number }> | null {
    function readPart(offset: number) {
        const delimiter = key.indexOf(':', offset);
        if (delimiter < 0) return null;
        const digits = key.slice(offset, delimiter);
        if (!/^[1-9]\d*$/.test(digits)) return null;
        const end = delimiter + 1 + Number(digits);
        return end <= key.length ? { value: key.slice(delimiter + 1, end), end } : null;
    }
    const server = readPart(0);
    if (!server) return null;
    const account = readPart(server.end);
    if (!account) return null;
    const scope = createServerAccountScope(server.value, account.value);
    if (!scope || scope.serverId !== server.value || scope.accountId !== account.value) return null;
    return { scope, length: account.end };
}

export function serverAccountScopedStorageKey(prefix: string, scope: ServerAccountScope): string {
    return `${prefix}:${serverAccountScopeKeySuffix(scope)}`;
}

/** Collision-safe identity for child projections within one Account scope. */
export function serverAccountScopedResourceKey(
    scope: ServerAccountScope,
    ...parts: readonly string[]
): string {
    return `${serverAccountScopeKeySuffix(scope)}${parts.map(encodeScopePart).join('')}`;
}
