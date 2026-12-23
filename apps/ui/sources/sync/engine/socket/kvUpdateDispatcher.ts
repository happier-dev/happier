import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { invalidateAccountKvBulkReads } from '@/sync/api/account/apiKv';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { REQUESTER_MACHINE_NOTICE_PREFIX } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1 } from '@happier-dev/protocol/deployments/installedBackupOutcomesV1';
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
let subscriptionsSnapshot: readonly KvSubscription[] | null = null;

function getSubscriptionsSnapshot(): readonly KvSubscription[] {
    if (subscriptionsSnapshot !== null) return subscriptionsSnapshot;
    const list: KvSubscription[] = [];
    for (const sub of subscriptions) list.push(sub);
    subscriptionsSnapshot = list;
    return list;
}

// The Account-change cursor of the latest socket push per credential and key. The catch-up page that
// carries the same write is then not delivered a second time. Two-level Map avoids concatenating raw
// bearer tokens into per-key strings on every KV update.
const pushedCursorByTokenAndKey = new Map<string, Map<string, number>>();
function readPushedCursor(token: string, key: string): number {
    return pushedCursorByTokenAndKey.get(token)?.get(key) ?? -1;
}
function recordPushedCursor(token: string, key: string, cursor: number): void {
    let byKey = pushedCursorByTokenAndKey.get(token);
    if (!byKey) {
        byKey = new Map<string, number>();
        pushedCursorByTokenAndKey.set(token, byKey);
    }
    const prev = byKey.get(key);
    if (prev === undefined || cursor > prev) {
        byKey.set(key, cursor);
    }
}
// Explicit allow-list of KV keys whose live updates are consumed solely via socket push
// prefix subscribers (no /v2/changes feed-only consumer). Feed-backed and unknown keys
// (such as `workspace:usage-coach:suppressions`) stay excluded so their wakes still read /v2/changes.
const SELF_CONTAINED_PUSHED_KV_EXACT_KEYS = new Set<string>([
    'workspace:tabs:v1',
]);
const SELF_CONTAINED_PUSHED_KV_PREFIXES = [
    'workspace:handoff-tabs:v1:',
    REQUESTER_MACHINE_NOTICE_PREFIX,
    INSTALLED_BACKUP_OUTCOMES_KV_PREFIX_V1,
    SCM_REVIEWED_MARKS_KV_PREFIX,
] as const;

function isSelfContainedPushedKvKey(key: string): boolean {
    if (SELF_CONTAINED_PUSHED_KV_EXACT_KEYS.has(key)) return true;
    for (const prefix of SELF_CONTAINED_PUSHED_KV_PREFIXES) {
        if (key.startsWith(prefix)) return true;
    }
    return isUsageSourceDismissalsKvKey(key);
}

// Exact Account-change cursors whose complete socket push was self-contained (allow-listed KV
// batches or admitted account-settings documents). Keyed by hashed credential scope (never raw
// bearer strings), bounded, and cleared on Account departure.
const MAX_SELF_CONTAINED_PUSH_SCOPES = 16;
const MAX_SELF_CONTAINED_PUSH_CURSORS_PER_SCOPE = 32;
const pushedSelfContainedCursorsByScope = new Map<string, Set<string>>();
subscribeHomeCredentialChange((event, { accountLeft }) => {
    if (accountLeft) {
        pushedSelfContainedCursorsByScope.clear();
        pushedCursorByTokenAndKey.clear();
        return;
    }
    const previousToken = event.previousCredentials?.token;
    if (previousToken && previousToken !== event.credentials?.token) {
        pushedCursorByTokenAndKey.delete(previousToken);
    }
});

function readSelfContainedPushScopeKey(credentials: AuthCredentials | null | undefined): string | null {
    if (!credentials?.token) return null;
    return resolveAuthCredentialsScopeKey(credentials);
}

function recordPushedSelfContainedCursorKey(credentials: AuthCredentials, entryKey: string): void {
    const scopeKey = readSelfContainedPushScopeKey(credentials);
    if (!scopeKey) return;
    let cursors = pushedSelfContainedCursorsByScope.get(scopeKey);
    if (cursors) {
        pushedSelfContainedCursorsByScope.delete(scopeKey);
    } else {
        cursors = new Set<string>();
    }
    pushedSelfContainedCursorsByScope.set(scopeKey, cursors);
    while (pushedSelfContainedCursorsByScope.size > MAX_SELF_CONTAINED_PUSH_SCOPES) {
        const oldestScope = pushedSelfContainedCursorsByScope.keys().next().value;
        if (oldestScope === undefined || oldestScope === scopeKey) break;
        pushedSelfContainedCursorsByScope.delete(oldestScope);
    }
    cursors.delete(entryKey);
    cursors.add(entryKey);
    while (cursors.size > MAX_SELF_CONTAINED_PUSH_CURSORS_PER_SCOPE) {
        const oldest = cursors.values().next().value;
        if (oldest === undefined) break;
        cursors.delete(oldest);
    }
}

function hasPushedSelfContainedCursorKey(
    credentials: AuthCredentials | null | undefined,
    entryKey: string,
): boolean {
    const scopeKey = readSelfContainedPushScopeKey(credentials);
    if (!scopeKey) return false;
    return pushedSelfContainedCursorsByScope.get(scopeKey)?.has(entryKey) ?? false;
}

function recordPushedSelfContainedKvCursor(credentials: AuthCredentials, cursor: number): void {
    recordPushedSelfContainedCursorKey(credentials, `kv:${cursor}`);
}

export function hasPushedSelfContainedKvCursor(
    credentials: AuthCredentials | null | undefined,
    cursor: number,
): boolean {
    return hasPushedSelfContainedCursorKey(credentials, `kv:${cursor}`);
}

export function recordPushedSelfContainedAccountSettingsCursor(
    credentials: AuthCredentials,
    cursor: number,
    settingsVersion: number,
): void {
    if (!Number.isSafeInteger(cursor) || cursor <= 0) return;
    if (!Number.isSafeInteger(settingsVersion) || settingsVersion < 0) return;
    recordPushedSelfContainedCursorKey(credentials, `account-settings:${cursor}:${settingsVersion}`);
}

export function hasPushedSelfContainedAccountSettingsCursor(
    credentials: AuthCredentials | null | undefined,
    cursor: number,
    settingsVersion: number,
): boolean {
    if (!Number.isSafeInteger(cursor) || cursor <= 0) return false;
    if (!Number.isSafeInteger(settingsVersion) || settingsVersion < 0) return false;
    return hasPushedSelfContainedCursorKey(credentials, `account-settings:${cursor}:${settingsVersion}`);
}

/** Subscribers retain their mounted Account lifetime; no KV value is owned here. */
export function subscribeKvPrefixChanges(
    prefix: string,
    listener: KvSubscription['listener'],
    scope: Pick<KvSubscription, 'credentials' | 'shouldContinue'>,
): () => void {
    const subscription = { prefix, listener, ...scope };
    subscriptions.add(subscription);
    subscriptionsSnapshot = null;
    return () => {
        if (subscriptions.delete(subscription)) {
            subscriptionsSnapshot = null;
        }
    };
}

function readChanges(value: unknown): KvSocketChange[] {
    if (!Array.isArray(value)) return [];
    const out: KvSocketChange[] = [];
    for (let i = 0; i < value.length; i += 1) {
        const change = value[i];
        if (typeof change !== 'object' || change === null) continue;
        if ('key' in change && typeof change.key === 'string'
            && 'value' in change && (typeof change.value === 'string' || change.value === null)
            && 'version' in change && typeof change.version === 'number' && Number.isInteger(change.version)) {
            out.push(change as KvSocketChange);
        }
    }
    return out;
}

const WILDCARD_KV_KEY_CHANGE: readonly KvKeyChange[] = Object.freeze([Object.freeze({ key: null, version: null })]);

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
    let fresh: string[] | null = null;
    if (params.keys !== null) {
        fresh = [];
        for (let i = 0; i < params.keys.length; i += 1) {
            const key = params.keys[i]!;
            if (readPushedCursor(token, key) < params.cursor) fresh.push(key);
        }
        if (fresh.length === 0) return;
    }
    invalidateAccountKvBulkReads(credentials);
    if (subscriptions.size === 0) return;
    const snapshot = getSubscriptionsSnapshot();
    for (let s = 0; s < snapshot.length; s += 1) {
        const subscription = snapshot[s]!;
        if (!subscriptions.has(subscription) || !subscription.shouldContinue() || subscription.credentials.token !== token) continue;
        if (fresh === null) {
            subscription.listener(WILDCARD_KV_KEY_CHANGE);
            continue;
        }
        let matching: KvKeyChange[] | null = null;
        for (let i = 0; i < fresh.length; i += 1) {
            const key = fresh[i]!;
            if (key.startsWith(subscription.prefix)) {
                (matching ??= []).push({ key, version: null });
            }
        }
        if (matching !== null) subscription.listener(matching);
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
        let allSelfContained = Array.isArray(rawChanges) && changes.length > 0 && changes.length === rawChanges.length;
        for (let i = 0; i < changes.length; i += 1) {
            const key = changes[i]!.key;
            recordPushedCursor(token, key, params.cursor);
            if (allSelfContained && !isSelfContainedPushedKvKey(key)) {
                allSelfContained = false;
            }
        }
        if (allSelfContained) {
            recordPushedSelfContainedKvCursor(params.credentials, params.cursor);
        }
    }
    // Notify other domains before the effectful todo handler can yield or fail.
    if (changes.length > 0 && subscriptions.size > 0) {
        const snapshot = getSubscriptionsSnapshot();
        for (let s = 0; s < snapshot.length; s += 1) {
            if (!params.shouldContinue()) return;
            const subscription = snapshot[s]!;
            if (!subscriptions.has(subscription) || !subscription.shouldContinue()
                || subscription.credentials.token !== token) continue;
            let matching: KvSocketChange[] | null = null;
            for (let i = 0; i < changes.length; i += 1) {
                const change = changes[i]!;
                if (change.key.startsWith(subscription.prefix)) {
                    (matching ??= []).push(change);
                }
            }
            if (matching !== null) subscription.listener(matching);
        }
    }
    if (!params.shouldContinue()) return;
    let todoChanges: KvSocketChange[] | null = null;
    for (let i = 0; i < changes.length; i += 1) {
        const change = changes[i]!;
        if (change.key.startsWith('todo.')) {
            (todoChanges ??= []).push(change);
        }
    }
    if (todoChanges === null) return;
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
