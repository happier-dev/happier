import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { invalidateAccountKvBulkReads } from '@/sync/api/account/apiKv';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { REQUESTER_MACHINE_NOTICE_PREFIX } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { SCM_REVIEWED_MARKS_KV_PREFIX } from '@happier-dev/protocol/scm/reviewedMarks';
import { isUsageSourceDismissalsKvKey } from '@happier-dev/protocol/usage/usageSources';
import { handleTodoKvBatchUpdate } from '@/sync/engine/social/syncFeed';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

export type KvSocketChange = Readonly<{ key: string; value: string | null; version: number }>;
/**
 * A KV change a prefix subscriber hears. A socket push names its key and version. The changes catch-up
 * (what a socket missed while away or reconnecting) names its key without a version, or no key at all
 * (`null`) when the write changed too many keys to list: then any key under the prefix may have changed.
 */
export type KvKeyChange = Readonly<{ key: string | null; version: number | null }>;
type KvSubscription = Readonly<{
    prefix: string;
    credentials: AuthCredentials;
    shouldContinue: () => boolean;
    listener: (changes: readonly KvKeyChange[]) => void;
}>;
const subscriptions = new Set<KvSubscription>();
// The Account-change cursor of the latest socket push per credential and key. The catch-up page that
// carries the same write is then not delivered a second time.
const pushedCursorByKey = new Map<string, number>();
const pushedKey = (token: string, key: string) => `${token}\u0000${key}`;
// Explicit allow-list of KV keys whose live updates are consumed solely via socket push
// prefix subscribers (no /v2/changes feed-only consumer). Feed-backed and unknown keys
// (such as `workspace:usage-coach:suppressions`) stay excluded so their wakes still read /v2/changes.
const SELF_CONTAINED_PUSHED_KV_EXACT_KEYS = new Set<string>([
    'workspace:tabs:v1',
]);
const SELF_CONTAINED_PUSHED_KV_PREFIXES = [
    'workspace:handoff-tabs:v1:',
    REQUESTER_MACHINE_NOTICE_PREFIX,
    SCM_REVIEWED_MARKS_KV_PREFIX,
] as const;

function isSelfContainedPushedKvKey(key: string): boolean {
    if (SELF_CONTAINED_PUSHED_KV_EXACT_KEYS.has(key)) return true;
    for (const prefix of SELF_CONTAINED_PUSHED_KV_PREFIXES) {
        if (key.startsWith(prefix)) return true;
    }
    return isUsageSourceDismissalsKvKey(key);
}

// Exact Account-change cursors whose complete KV batch consisted solely of allow-listed
// push-delivered keys. Keyed by hashed credential scope (never raw bearer strings), bounded,
// and cleared on Account departure.
const MAX_SELF_CONTAINED_KV_SCOPES = 16;
const MAX_SELF_CONTAINED_KV_CURSORS_PER_SCOPE = 32;
const pushedSelfContainedKvCursorsByScope = new Map<string, Set<number>>();
subscribeHomeCredentialChange((_event, { accountLeft }) => {
    if (accountLeft) pushedSelfContainedKvCursorsByScope.clear();
});

function readSelfContainedKvScopeKey(credentials: AuthCredentials | null | undefined): string | null {
    if (!credentials?.token) return null;
    return resolveAuthCredentialsScopeKey(credentials);
}

function recordPushedSelfContainedKvCursor(credentials: AuthCredentials, cursor: number): void {
    const scopeKey = readSelfContainedKvScopeKey(credentials);
    if (!scopeKey) return;
    let cursors = pushedSelfContainedKvCursorsByScope.get(scopeKey);
    if (cursors) {
        pushedSelfContainedKvCursorsByScope.delete(scopeKey);
    } else {
        cursors = new Set<number>();
    }
    pushedSelfContainedKvCursorsByScope.set(scopeKey, cursors);
    while (pushedSelfContainedKvCursorsByScope.size > MAX_SELF_CONTAINED_KV_SCOPES) {
        const oldestScope = pushedSelfContainedKvCursorsByScope.keys().next().value;
        if (oldestScope === undefined || oldestScope === scopeKey) break;
        pushedSelfContainedKvCursorsByScope.delete(oldestScope);
    }
    cursors.delete(cursor);
    cursors.add(cursor);
    while (cursors.size > MAX_SELF_CONTAINED_KV_CURSORS_PER_SCOPE) {
        const oldest = cursors.values().next().value;
        if (oldest === undefined) break;
        cursors.delete(oldest);
    }
}

export function hasPushedSelfContainedKvCursor(
    credentials: AuthCredentials | null | undefined,
    cursor: number,
): boolean {
    const scopeKey = readSelfContainedKvScopeKey(credentials);
    if (!scopeKey) return false;
    return pushedSelfContainedKvCursorsByScope.get(scopeKey)?.has(cursor) ?? false;
}

/** Subscribers retain their mounted Account lifetime; no KV value is owned here. */
export function subscribeKvPrefixChanges(
    prefix: string,
    listener: KvSubscription['listener'],
    scope: Pick<KvSubscription, 'credentials' | 'shouldContinue'>,
): () => void {
    const subscription = { prefix, listener, ...scope };
    subscriptions.add(subscription);
    return () => { subscriptions.delete(subscription); };
}

function readChanges(value: unknown): KvSocketChange[] {
    if (!Array.isArray(value)) return [];
    return value.filter((change): change is KvSocketChange => {
        if (typeof change !== 'object' || change === null) return false;
        return 'key' in change && typeof change.key === 'string'
            && 'value' in change && (typeof change.value === 'string' || change.value === null)
            && 'version' in change && typeof change.version === 'number' && Number.isInteger(change.version);
    });
}

/**
 * The changes catch-up delivers KV keys the socket did not push (the page was hidden, the app was in the
 * background, or the socket reconnected). `keys: null` means the write changed keys it did not list.
 * Keys whose latest socket push is at or after `cursor` (the page's latest KV row) were already delivered.
 */
export function dispatchKvFeedChanges(params: Readonly<{
    credentials?: AuthCredentials | null;
    keys: readonly string[] | null;
    cursor: number;
}>): void {
    const credentials = params.credentials;
    const token = credentials?.token;
    if (!credentials || !token) return;
    const fresh = params.keys?.filter(key => (pushedCursorByKey.get(pushedKey(token, key)) ?? -1) < params.cursor);
    if (fresh?.length === 0) return;
    invalidateAccountKvBulkReads(credentials);
    for (const subscription of [...subscriptions]) {
        if (!subscriptions.has(subscription) || !subscription.shouldContinue() || subscription.credentials.token !== token) continue;
        const matching: KvKeyChange[] = fresh
            ? fresh.filter(key => key.startsWith(subscription.prefix)).map(key => ({ key, version: null }))
            : [{ key: null, version: null }];
        if (matching.length > 0) subscription.listener(matching);
    }
}

export async function dispatchKvBatchUpdate(params: Readonly<{
    kvUpdate: { changes?: unknown };
    credentials?: AuthCredentials | null;
    /** The Account-change cursor this push carries (its update seq). */
    cursor?: number;
    shouldContinue: () => boolean;
    applyTodoSocketUpdates: (changes: KvSocketChange[]) => Promise<void>;
    invalidateTodosSync: () => void;
    log: { log: (message: string) => void };
}>): Promise<void> {
    if (!params.shouldContinue()) return;
    const rawChanges = params.kvUpdate.changes;
    const changes = readChanges(rawChanges);
    const token = params.credentials?.token;
    if (params.credentials && changes.length > 0) invalidateAccountKvBulkReads(params.credentials);
    if (token && params.credentials && params.cursor !== undefined) {
        for (const change of changes) {
            const id = pushedKey(token, change.key);
            pushedCursorByKey.set(id, Math.max(pushedCursorByKey.get(id) ?? -1, params.cursor));
        }
        if (Array.isArray(rawChanges) && changes.length > 0 && changes.length === rawChanges.length
            && changes.every(change => isSelfContainedPushedKvKey(change.key))) {
            recordPushedSelfContainedKvCursor(params.credentials, params.cursor);
        }
    }
    // Notify other domains before the effectful todo handler can yield or fail.
    for (const subscription of [...subscriptions]) {
        if (!params.shouldContinue()) return;
        if (!subscriptions.has(subscription) || !subscription.shouldContinue()
            || subscription.credentials.token !== params.credentials?.token) continue;
        const matching = changes.filter(change => change.key.startsWith(subscription.prefix));
        if (matching.length > 0) subscription.listener(matching);
    }
    if (!params.shouldContinue()) return;
    const todoChanges = changes.filter(change => change.key.startsWith('todo.'));
    if (todoChanges.length === 0) return;
    await handleTodoKvBatchUpdate({
        kvUpdate: { changes: todoChanges },
        applyTodoSocketUpdates: async scopedChanges => {
            if (params.shouldContinue()) await params.applyTodoSocketUpdates(scopedChanges);
        },
        invalidateTodosSync: () => {
            if (params.shouldContinue()) params.invalidateTodosSync();
        },
        log: params.log,
    });
}
