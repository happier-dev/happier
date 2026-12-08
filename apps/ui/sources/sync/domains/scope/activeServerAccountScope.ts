import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import { homeAccountCredentialScope, subscribeHomeCredentialMutations, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import type { AppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import type { Settings } from '@/sync/domains/settings/settings';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { invalidateHomeAccountReadJoins } from '@/sync/runtime/orchestration/homeAccountChange';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';

import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
    type ServerAccountScopeLifetime,
} from './serverAccountScope';

export type ActiveServerAccountScopeLifetime = ServerAccountScopeLifetime;

type MutableActiveServerAccountScopeLifetime = ActiveServerAccountScopeLifetime & {
    retire(): void;
};

let activeLifetime: MutableActiveServerAccountScopeLifetime | null = null;

/** A separate display value inside the scope owner. It cannot satisfy a live lifetime. */
export type LocalAccountPresentation = Readonly<{
    target: AppliedActiveServerSnapshot;
    settingsScope: ServerAccountScope;
    profileScope: ServerAccountScope;
    settings: Pick<Settings, 'tabBarSize' | 'tabBarShowLabels'>;
    profile: Readonly<{ id: string; avatarThumbhash?: string; displayName?: string | null }>;
}>;

let localPresentation: LocalAccountPresentation | null = null;
let stopLocalPresentation: (() => void) | null = null;
const localPresentationListeners = new Set<() => void>();

function isSameTarget(a: AppliedActiveServerSnapshot, b: AppliedActiveServerSnapshot): boolean {
    return a.serverId === b.serverId && a.serverUrl === b.serverUrl && a.generation === b.generation;
}

export function readLocalAccountPresentation(): LocalAccountPresentation | null {
    return localPresentation;
}

export function subscribeLocalAccountPresentation(listener: () => void): () => void {
    localPresentationListeners.add(listener);
    return () => { localPresentationListeners.delete(listener); };
}

export function retireLocalAccountPresentation(target?: AppliedActiveServerSnapshot): void {
    if (!localPresentation || (target && !isSameTarget(target, localPresentation.target))) return;
    localPresentation = null;
    stopLocalPresentation?.();
    stopLocalPresentation = null;
    for (const listener of localPresentationListeners) listener();
}

export function activateLocalAccountPresentation(presentation: LocalAccountPresentation, credentials: AuthCredentials): void {
    const { target, profileScope } = presentation;
    if (!isSameTarget(target, getActiveServerSnapshot()) || isAppliedActiveServerRuntimeAvailable()
        || !areServerAccountScopesEqual(profileScope, homeAccountCredentialScope(target.serverId, credentials.token))
        || !areServerAccountScopesEqual(profileScope, presentation.settingsScope)) return;
    stopLocalPresentation?.();
    const credentialKey = resolveAuthCredentialsScopeKey(credentials);
    const unsubscribeHome = subscribeActiveServer(next => {
        if (!isSameTarget(target, next)) retireLocalAccountPresentation(target);
    });
    const unsubscribeCredentials = subscribeHomeCredentialMutations(event => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, target.serverId)) return;
        if (event.credentials && resolveAuthCredentialsScopeKey(event.credentials) === credentialKey) return;
        retireLocalAccountPresentation(target);
    });
    stopLocalPresentation = () => { unsubscribeHome(); unsubscribeCredentials(); };
    localPresentation = presentation;
    for (const listener of localPresentationListeners) listener();
}

const NOOP_DISPOSABLE = Object.freeze({ dispose(): void {} });

/** An active-only content source may serve only the requested, proven Home. */
export function selectActiveServerAccountScopeForServer(
    activeScope: ServerAccountScope | null,
    serverId: string | null,
): ServerAccountScope | null {
    if (!activeScope) return null;
    if (!serverId?.trim()) return null;
    return areServerProfileIdentifiersEquivalent(activeScope.serverId, serverId) ? activeScope : null;
}

export function getActiveServerAccountScope(): ServerAccountScope | null {
    if (!isAppliedActiveServerRuntimeAvailable()) return null;
    const activeServerId = String(getAppliedActiveServerSnapshot().serverId ?? '').trim();
    const profileScope = readRegisteredStorageState()?.profileScope ?? null;
    if (!activeServerId || !profileScope) return null;
    return areServerProfileIdentifiersEquivalent(profileScope.serverId, activeServerId) ? profileScope : null;
}

function retireLifetime(lifetime: MutableActiveServerAccountScopeLifetime): void {
    lifetime.retire();
    if (activeLifetime === lifetime) activeLifetime = null;
}

/**
 * Capture the sole UI-sync Account lifetime for the current active scope.
 *
 * This is intentionally a small extension of the existing active-scope owner,
 * not a second epoch or reset bus. `sync.resetServerScopedRuntimeState()`
 * retires it as part of the incumbent generation reset. Profile scope and
 * applied-runtime producers also retire it before notifying UI subscribers;
 * this capture retains a final fence for a direct scope change.
 */
export function captureActiveServerAccountScopeLifetime(): ActiveServerAccountScopeLifetime | null {
    const scope = getActiveServerAccountScope();
    if (!scope) {
        if (activeLifetime) retireLifetime(activeLifetime);
        return null;
    }
    if (activeLifetime && areServerAccountScopesEqual(activeLifetime.scope, scope)) {
        return activeLifetime;
    }
    if (activeLifetime) retireLifetime(activeLifetime);

    let retired = false;
    const cancellations = new Set<() => void>();
    let lifetime: MutableActiveServerAccountScopeLifetime;
    lifetime = Object.freeze({
        scope,
        isCurrent(): boolean {
            return !retired
                && activeLifetime === lifetime
                && areServerAccountScopesEqual(getActiveServerAccountScope(), scope);
        },
        onRetire(cancel: () => void) {
            if (typeof cancel !== 'function') return NOOP_DISPOSABLE;
            if (retired) {
                try {
                    cancel();
                } catch {
                    // One consumer's cleanup failure cannot prevent the caller
                    // from observing the already-retired lifetime.
                }
                return NOOP_DISPOSABLE;
            }
            let removed = false;
            cancellations.add(cancel);
            return Object.freeze({
                dispose(): void {
                    if (removed) return;
                    removed = true;
                    cancellations.delete(cancel);
                },
            });
        },
        retire(): void {
            if (retired) return;
            // Mark stale before invoking a consumer, so cancellation can never
            // race a newly started Account-A operation.
            retired = true;
            // A replacement lifetime of the same Home and Account must not join
            // a raw read the retired lifetime is still waiting on. Advance the
            // fence before any consumer can synchronously start its refresh.
            invalidateHomeAccountReadJoins(scope.serverId);
            const pending = [...cancellations];
            cancellations.clear();
            for (const cancel of pending) {
                try {
                    cancel();
                } catch {
                    // Retirement is best-effort per consumer, never a barrier
                    // for the next Account's established sync reset path.
                }
            }
        },
    });
    activeLifetime = lifetime;
    return lifetime;
}

/**
 * Capture the Account lifetime that owns one in-flight request as a plain
 * currentness fence.
 *
 * This is the same lifetime `captureActiveServerAccountScopeLifetime()` returns —
 * no second Account registry — with the one case that owner cannot express: a
 * request started while NO Account was mounted. An Account mounting mid-flight is
 * still an Account-lifetime change, so that case fences on "still nothing mounted"
 * rather than fencing on nothing at all.
 *
 * Use it wherever a request captured under Account A must not publish rows, apply
 * annotations, or complete navigation after a switch to Account B.
 */
export function captureActiveServerAccountScopeCurrentness(): ActiveServerAccountScopeLifetime | Readonly<{
    isCurrent(): boolean;
    onRetire(cancel: () => void): Readonly<{ dispose(): void }>;
}> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime) return lifetime;
    return Object.freeze({
        isCurrent: (): boolean => getActiveServerAccountScope() === null,
        onRetire: (): Readonly<{ dispose(): void }> => NOOP_DISPOSABLE,
    });
}

/**
 * The synchronous hook from the incumbent server-scoped reset owner.
 * Repeated reset/disconnect paths are intentionally idempotent.
 */
export function retireActiveServerAccountScopeLifetime(): void {
    if (activeLifetime) retireLifetime(activeLifetime);
}
