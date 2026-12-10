import { areServerProfileIdentifiersEquivalent, listServerProfiles, resolveServerProfileScopeIdForIdentifier, type ProfileScopeResolver } from '../../server/serverProfiles';
import { normalizeTrimmedString } from './normalizeTrimmedString';
import type { SessionListRenderableSession } from './sessionListRenderable';

export type SessionListRowStateByServerId =
    Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>;

const EMPTY_HOME_SUBSCRIPTION_KEYS: readonly string[] = Object.freeze([]);

/** All storage map keys (canonical, raw, identity, legacy aliases) that can address one Home. */
export function resolveSessionListHomeSubscriptionKeys(
    serverIdRaw: string | null | undefined,
    resolveScopeId?: ProfileScopeResolver,
): readonly string[] {
    const requested = normalizeTrimmedString(serverIdRaw);
    if (!requested) return EMPTY_HOME_SUBSCRIPTION_KEYS;
    const keys = new Set<string>([requested]);
    const canonical = (resolveScopeId ?? resolveServerProfileScopeIdForIdentifier)(requested);
    if (canonical) keys.add(canonical);
    for (const profile of listServerProfiles()) {
        if (areServerProfileIdentifiersEquivalent(profile.id, requested, resolveScopeId)) {
            keys.add(profile.id);
            if (profile.serverIdentityId) keys.add(profile.serverIdentityId);
            for (const legacyId of profile.legacyServerIds ?? []) {
                if (legacyId) keys.add(legacyId);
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
    rowsByServerId: SessionListRowStateByServerId | null | undefined,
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
