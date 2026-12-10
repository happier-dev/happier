import { profileDefaults, tryParseProfile, type Profile } from '@/sync/domains/profiles/profile';
import { serverAccountScopedStorageKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { getPersistenceStorage } from './persistenceStorage';
import { loadProfile } from './profilePersistence';

const ACCOUNT_PROFILE_KEY_PREFIX = 'account-profile:v1';

function scopedKey(prefix: string, scope: ServerAccountScope): string {
    return serverAccountScopedStorageKey(prefix, scope);
}

function scopedValueExists(prefix: string, scope: ServerAccountScope): boolean {
    return typeof getPersistenceStorage().getString(scopedKey(prefix, scope)) === 'string';
}

function findFirstLegacyScopeWithValue(
    prefix: string,
    legacyScopes: readonly ServerAccountScope[],
): ServerAccountScope | null {
    for (const legacyScope of legacyScopes) {
        if (scopedValueExists(prefix, legacyScope)) return legacyScope;
    }
    return null;
}

export function loadAccountProfile(scope: ServerAccountScope): Profile {
    const storage = getPersistenceStorage();
    const key = scopedKey(ACCOUNT_PROFILE_KEY_PREFIX, scope);
    const raw = storage.getString(key);
    if (!raw) return { ...profileDefaults };
    try {
        const profile = tryParseProfile(JSON.parse(raw) as unknown);
        if (profile) return profile;
    } catch {
        // Fall through to discard the malformed cached projection.
    }
    storage.delete(key);
    return { ...profileDefaults };
}

export function saveAccountProfile(scope: ServerAccountScope, profile: Profile): void {
    const storage = getPersistenceStorage();
    const key = scopedKey(ACCOUNT_PROFILE_KEY_PREFIX, scope);
    const serialized = JSON.stringify(profile);
    if (storage.getString(key) === serialized) return;
    storage.set(key, serialized);
}

export function prepareAccountProfileScopeForActivation(
    scope: ServerAccountScope,
    legacyScopes: readonly ServerAccountScope[] = [],
): void {
    const storage = getPersistenceStorage();
    const scopedProfileExists = typeof storage.getString(scopedKey(ACCOUNT_PROFILE_KEY_PREFIX, scope)) === 'string';
    const legacyProfileExists = typeof storage.getString('profile') === 'string';

    if (!scopedProfileExists && legacyProfileExists) {
        saveAccountProfile(scope, loadProfile());
    }

    if (!scopedProfileExists && !legacyProfileExists) {
        const legacyProfileScope = findFirstLegacyScopeWithValue(ACCOUNT_PROFILE_KEY_PREFIX, legacyScopes);
        if (legacyProfileScope) {
            saveAccountProfile(scope, loadAccountProfile(legacyProfileScope));
        }
    }

    if (legacyProfileExists) {
        storage.delete('profile');
    }
}
