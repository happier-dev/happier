import { z } from '../zodRuntimePolicy.js';
import { TODO_LABEL_CATALOG_KEY_V1 } from '../todos/todoLabelColoursV1.js';

/** Public KV namespaces whose content follows the persisted Account mode. */
export const ACCOUNT_JSON_KV_PREFIXES = { todo: 'todo.', workspace: 'workspace:' } as const;
export type AccountJsonKvNamespace = keyof typeof ACCOUNT_JSON_KV_PREFIXES;

/** Used to recognize the pre-write validation reply from older Homes. */
export const ACCOUNT_KV_LEGACY_MUTATION_BATCH_MAX = 100;

/** Used by public HTTP, delegated native effects, and legacy reply classification. */
export const AccountKvMutationRequestSchema = z.object({
    mutations: z.array(z.object({
        key: z.string(),
        value: z.nullable(z.string()),
        version: z.number(),
    })).check(
        z.minLength(1),
        z.refine(mutations => new Set(mutations.map(mutation => mutation.key)).size === mutations.length),
    ),
});

const externalSessionIdentityBackfillPrefix = 'external-session-identity-backfill:v2:';
export const LEGACY_SESSION_STATE_KV_KEY = 'session-legacy-state:v1';
export const LEGACY_SESSION_STATE_PAGE_KV_PREFIX = LEGACY_SESSION_STATE_KV_KEY + ':page:';
export const VOICE_TRANSCRIPT_MEMORY_KV_KEY = 'voice:transcript-memory:v1';

export function externalSessionIdentityBackfillKvKey(machineId: string): string {
    return externalSessionIdentityBackfillPrefix + machineId;
}

/**
 * The keys that use Account-mode writes and take part in the same mode transition. A new Account JSON key outside
 * `todo.` and `workspace:` must be added here: clients seal with a held identity and rely on the Home to refuse a
 * row in the wrong form.
 */
export const ACCOUNT_JSON_KV_MODE_KEYS: Readonly<Record<AccountJsonKvNamespace, Readonly<{
    exact: readonly string[];
    prefixes: readonly string[];
}>>> = {
    todo: { exact: [TODO_LABEL_CATALOG_KEY_V1], prefixes: [ACCOUNT_JSON_KV_PREFIXES.todo] },
    workspace: {
        exact: [VOICE_TRANSCRIPT_MEMORY_KV_KEY, LEGACY_SESSION_STATE_KV_KEY],
        prefixes: [ACCOUNT_JSON_KV_PREFIXES.workspace, externalSessionIdentityBackfillPrefix, LEGACY_SESSION_STATE_PAGE_KV_PREFIX],
    },
};

export function classifyAccountJsonKvModeKey(key: string): AccountJsonKvNamespace | null {
    for (const namespace of Object.keys(ACCOUNT_JSON_KV_MODE_KEYS) as AccountJsonKvNamespace[]) {
        const { exact, prefixes } = ACCOUNT_JSON_KV_MODE_KEYS[namespace];
        if (exact.includes(key) || prefixes.some(prefix => matchesKvPrefix(key, prefix))) return namespace;
    }
    return null;
}

function matchesKvPrefix(key: string, prefix: string): boolean {
    return key.length > prefix.length && key.startsWith(prefix);
}

/** Prefix-only identity used to route existing Todo and Workspace resources. */
export function classifyAccountJsonKvKey(key: string): AccountJsonKvNamespace | null {
    for (const namespace of Object.keys(ACCOUNT_JSON_KV_PREFIXES) as AccountJsonKvNamespace[]) {
        const prefix = ACCOUNT_JSON_KV_PREFIXES[namespace];
        if (matchesKvPrefix(key, prefix)) return namespace;
    }
    return null;
}
