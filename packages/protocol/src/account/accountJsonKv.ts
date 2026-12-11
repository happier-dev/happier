/** Public KV namespaces whose content follows the persisted Account mode. */
export const ACCOUNT_JSON_KV_PREFIXES = { todo: 'todo.', workspace: 'workspace:' } as const;
export type AccountJsonKvNamespace = keyof typeof ACCOUNT_JSON_KV_PREFIXES;

/** Maximum mutations in one atomic request to the public Account KV route. */
export const ACCOUNT_KV_MUTATION_BATCH_MAX = 100;

const externalSessionIdentityBackfillPrefix = 'external-session-identity-backfill:v2:';
export const LEGACY_SESSION_STATE_KV_KEY = 'session-legacy-state:v1';
export const LEGACY_SESSION_STATE_PAGE_KV_PREFIX = LEGACY_SESSION_STATE_KV_KEY + ':page:';
export const VOICE_TRANSCRIPT_MEMORY_KV_KEY = 'voice:transcript-memory:v1';

export function externalSessionIdentityBackfillKvKey(machineId: string): string {
    return externalSessionIdentityBackfillPrefix + machineId;
}

/** Existing Account-cipher controls outside the Todo and Workspace migration inventories. */
export function isStandaloneAccountJsonKvControlKey(key: string): boolean {
    return key === LEGACY_SESSION_STATE_KV_KEY
        || key === VOICE_TRANSCRIPT_MEMORY_KV_KEY
        || (key.length > externalSessionIdentityBackfillPrefix.length && key.startsWith(externalSessionIdentityBackfillPrefix))
        || (key.length > LEGACY_SESSION_STATE_PAGE_KV_PREFIX.length && key.startsWith(LEGACY_SESSION_STATE_PAGE_KV_PREFIX));
}

export function classifyAccountJsonKvKey(key: string): AccountJsonKvNamespace | null {
    for (const namespace of Object.keys(ACCOUNT_JSON_KV_PREFIXES) as AccountJsonKvNamespace[]) {
        const prefix = ACCOUNT_JSON_KV_PREFIXES[namespace];
        if (key.startsWith(prefix) && key.length > prefix.length) return namespace;
    }
    return null;
}
