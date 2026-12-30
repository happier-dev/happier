import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { accountSettingsScopeKeySuffix, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { readAccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import type { ServerFetch } from '@/sync/http/client';
import { publishStoragePaths, subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';

type RetainedRawSettings = Readonly<{
    version: number;
    raw: Readonly<Record<string, unknown>>;
    remoteAlertPolicyWriteSupported?: true;
}>;
type RetainedRawTransition = Readonly<{ fromVersion: number; toVersion: number; changedKeys: readonly string[] }>;
type RetainedEntry = RetainedRawSettings & Readonly<{ headVerified: boolean; lastTransition?: RetainedRawTransition }>;
type SettingsObservationPorts = Readonly<{ credentials: AuthCredentials; request: ServerFetch }>;

function diffTopLevelRawKeys(
    previous: Readonly<Record<string, unknown>>,
    next: Readonly<Record<string, unknown>>,
): readonly string[] {
    const keys = new Set<string>([...Object.keys(previous), ...Object.keys(next)]);
    const changed: string[] = [];
    for (const key of keys) {
        const hadPrev = Object.prototype.hasOwnProperty.call(previous, key);
        const hasNext = Object.prototype.hasOwnProperty.call(next, key);
        if (hadPrev !== hasNext || !sameStrictJsonValue(previous[key], next[key])) {
            changed.push(key);
        }
    }
    return Object.freeze(changed.sort());
}

/**
 * The last raw Account Settings document Sync admitted per Account (HTTP or socket). Parsed
 * Settings drop retired source roots, so legacy-catalog cutover decisions read
 * this document instead of fetching it again. Memory only: a missing entry
 * means unknown, and its consumers then read the source.
 */
const retained = new Map<string, RetainedEntry>();

export function retainAccountSettingsRawSnapshot(scope: AccountSettingsScope, version: number,
    raw: Readonly<Record<string, unknown>> | null, remoteAlertPolicyWriteSupported?: true): void {
    const key = accountSettingsScopeKeySuffix(scope);
    const previous = retained.get(key);
    if (previous && previous.version > version) return;
    // `null` is an opened empty document (a new Account has none yet), which every consumer reads as `{}`.
    const nextRaw = raw ?? {};
    const lastTransition: RetainedRawTransition | undefined = previous
        ? previous.version === version
            ? previous.lastTransition
            : previous.version === version - 1
                ? Object.freeze({ fromVersion: previous.version, toVersion: version, changedKeys: diffTopLevelRawKeys(previous.raw, nextRaw) })
                : undefined
        : undefined;
    const writeSupport = remoteAlertPolicyWriteSupported ?? previous?.remoteAlertPolicyWriteSupported;
    retained.set(key, { version, raw: nextRaw, headVerified: true,
        ...(writeSupport ? { remoteAlertPolicyWriteSupported: writeSupport } : {}),
        ...(lastTransition ? { lastTransition } : {}),
    });
    if (!previous) publishStoragePaths(['rawAccountSettingsReady', key], true, undefined, { kind: 'settings', scope });
    publishStoragePaths(['rawAccountSettings', key], nextRaw, previous?.raw, { kind: 'settings', scope },
        (_path, next, prior) => Object.is(next, prior) || sameStrictJsonValue(next, prior));
}

export function subscribeRawAccountSettingsKeys(scope: AccountSettingsScope, keys: readonly string[], listener: () => void): () => void {
    const scopeKey = accountSettingsScopeKeySuffix(scope);
    return subscribeStoragePaths(keys.map(key => ['rawAccountSettings', scopeKey, key]), listener);
}

/** First admitted raw baseline, even when it contains none of the keys a consumer reads. */
export function subscribeRawAccountSettingsReadiness(scope: AccountSettingsScope, listener: () => void): () => void {
    return subscribeStoragePaths([['rawAccountSettingsReady', accountSettingsScopeKeySuffix(scope)]], listener);
}

/** Exact top-level raw keys changed on an observed consecutive N-1 -> N transition; undefined across gaps. */
export function readAccountSettingsChangedKeysForVersion(scope: AccountSettingsScope, version: number): readonly string[] | undefined {
    const entry = retained.get(accountSettingsScopeKeySuffix(scope));
    return entry?.lastTransition?.toVersion === version ? entry.lastTransition.changedKeys : undefined;
}

export function readRetainedAccountSettingsRawSnapshot(scope: AccountSettingsScope): RetainedRawSettings | undefined {
    return retained.get(accountSettingsScopeKeySuffix(scope));
}

export function readRetainedAccountSettingsRaw(scope: AccountSettingsScope): Readonly<Record<string, unknown>> | undefined {
    return retained.get(accountSettingsScopeKeySuffix(scope))?.raw;
}

/**
 * The one decider for "the current raw Account Settings document" outside the Sync loop. Sync
 * admits every Settings write as a whole document (HTTP baseline or the socket's `settingsV2`
 * copy), so while this request's Account socket observation is live and has had no gap since the
 * last confirmation, the admitted version is the head and a catalog wake reuses it instead of
 * fetching the whole blob again. Otherwise the server head is checked; any other head reads the
 * baseline and admits it here.
 * Writes derived from the document stay CAS-bound to its version.
 */
export async function readCurrentAccountSettingsRawSnapshot(scope: AccountSettingsScope, ports: SettingsObservationPorts & Readonly<{
    signal?: AbortSignal;
    readBaseline(): Promise<RetainedRawSettings>;
}>): Promise<RetainedRawSettings> {
    const admitted = retained.get(accountSettingsScopeKeySuffix(scope));
    if (admitted && isObservedSettingsHead(admitted, ports)) return admitted;
    if (admitted && (await fetchAccountEncryptionCurrentness(ports.credentials, { request: ports.request, signal: ports.signal }))
        .settingsVersion === admitted.version) {
        confirmAccountSettingsHead(scope, admitted.version);
        return admitted;
    }
    const baseline = await ports.readBaseline();
    retainAccountSettingsRawSnapshot(scope, baseline.version, baseline.raw, baseline.remoteAlertPolicyWriteSupported);
    return baseline;
}

/**
 * The Account Settings head version this client knows without a request: the admitted document's
 * version while its Account socket observation is live and has had no gap (own writes and pushed
 * `settingsV2` copies both land here). Null when it must be checked.
 */
function isObservedSettingsHead(admitted: RetainedEntry, ports: SettingsObservationPorts): boolean {
    return admitted.headVerified && Boolean(readAccountEncryptionObservationBinding(ports.request, ports.credentials));
}

export function readObservedAccountSettingsRawSnapshot(scope: AccountSettingsScope, ports: SettingsObservationPorts): RetainedRawSettings | undefined {
    const admitted = retained.get(accountSettingsScopeKeySuffix(scope));
    return admitted && isObservedSettingsHead(admitted, ports) ? admitted : undefined;
}

export function readObservedAccountSettingsHeadVersion(scope: AccountSettingsScope, ports: SettingsObservationPorts): number | null {
    return readObservedAccountSettingsRawSnapshot(scope, ports)?.version ?? null;
}

/** After a socket gap, recheck the document head and forget the last Home write-capability witness. */
export function markAccountSettingsHeadUnverified(): void {
    for (const [key, entry] of retained) {
        retained.set(key, { ...entry, headVerified: false, remoteAlertPolicyWriteSupported: undefined });
    }
}

/** A fresh head read matched this version, so the document is current again. */
export function confirmAccountSettingsHead(scope: AccountSettingsScope, version: number): void {
    const key = accountSettingsScopeKeySuffix(scope);
    const entry = retained.get(key);
    if (entry?.version === version && !entry.headVerified) retained.set(key, { ...entry, headVerified: true });
}

export function resetAccountSettingsRawSnapshotsForTests(): void { retained.clear(); }
