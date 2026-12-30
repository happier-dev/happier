import { areServerProfileIdentifiersEquivalent, listServerProfiles, resolveServerProfileScopeIdForIdentifier, type ProfileScopeResolver } from '../../server/serverProfiles';
import { normalizeTrimmedString } from './normalizeTrimmedString';
import type { SessionListRenderableSession } from './sessionListRenderable';

export type SessionListRowStateByServerId =
    Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>;

const EMPTY_HOME_SUBSCRIPTION_KEYS: readonly string[] = Object.freeze([]);

/** All storage map keys (canonical, raw, identity, legacy aliases) that can address one Home. */
export function resolveSessionListHomeSubscriptionKeys(
    serverIdRaw: string | null | undefined | readonly (string | null | undefined)[],
    resolveScopeId?: ProfileScopeResolver,
): readonly string[] {
    const ids = typeof serverIdRaw === 'string' || serverIdRaw == null ? [serverIdRaw] : serverIdRaw;
    const requestedIds = new Set(ids.map(normalizeTrimmedString).filter(Boolean));
    if (requestedIds.size === 0) return EMPTY_HOME_SUBSCRIPTION_KEYS;
    const keys = new Set<string>();
    const profiles = listServerProfiles();
    const resolve = resolveScopeId ?? resolveServerProfileScopeIdForIdentifier;
    for (const requested of requestedIds) {
        keys.add(requested);
        const canonical = resolve(requested);
        if (canonical) keys.add(canonical);
        for (const profile of profiles) {
            if (areServerProfileIdentifiersEquivalent(profile.id, requested, resolveScopeId)) {
                keys.add(profile.id);
                if (profile.serverIdentityId) keys.add(profile.serverIdentityId);
                for (const legacyId of profile.legacyServerIds ?? []) {
                    if (legacyId) keys.add(legacyId);
                }
            }
        }
    }
    return [...keys];
}

/** Canonical Home entries win; a retained legacy entry is a fallback, never a second Home. */
export function resolveSessionListHomeKey<T>(
    valuesByServerId: Readonly<Record<string, T>> | null | undefined,
    serverIdRaw: string | null | undefined,
    resolveScopeId?: ProfileScopeResolver,
): string | null {
    const requested = normalizeTrimmedString(serverIdRaw);
    if (!valuesByServerId || !requested) return null;
    const canonical = (resolveScopeId ?? resolveServerProfileScopeIdForIdentifier)(requested);
    if (valuesByServerId[canonical] !== undefined) return canonical;
    if (valuesByServerId[requested] !== undefined) return requested;
    return Object.keys(valuesByServerId).find(candidate => areServerProfileIdentifiersEquivalent(candidate, canonical, resolveScopeId)) ?? null;
}

export function readSessionListRowsForServerId(
    rowsByServerId: Readonly<Record<string, SessionListRowStateByServerId[string] | undefined>> | null | undefined,
    serverIdRaw: string | null | undefined,
    resolveScopeId?: ProfileScopeResolver,
): Readonly<Record<string, SessionListRenderableSession>> | null {
    const key = resolveSessionListHomeKey(rowsByServerId, serverIdRaw, resolveScopeId);
    if (!key || !rowsByServerId) return null;
    return rowsByServerId[key] ?? null;
}

export function readSessionListRowForServerId(
    rowsByServerId: SessionListRowStateByServerId | null | undefined,
    serverIdRaw: string | null | undefined,
    sessionIdRaw: string | null | undefined,
    resolveScopeId?: ProfileScopeResolver,
): SessionListRenderableSession | null {
    const sessionId = normalizeTrimmedString(sessionIdRaw);
    if (!sessionId) return null;
    return readSessionListRowsForServerId(rowsByServerId, serverIdRaw, resolveScopeId)?.[sessionId] ?? null;
}
