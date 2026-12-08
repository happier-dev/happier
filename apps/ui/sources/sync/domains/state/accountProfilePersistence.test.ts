import { beforeEach, describe, expect, it, vi } from 'vitest';

import { profileDefaults, type Profile } from '@/sync/domains/profiles/profile';
import {
    serverAccountScopedStorageKey,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { loadProfile } from '@/sync/domains/state/profilePersistence';

type AccountProfilePersistenceModule = Readonly<{
    loadAccountProfile: (scope: ServerAccountScope) => Profile;
    saveAccountProfile: (scope: ServerAccountScope, profile: Profile) => void;
    prepareAccountProfileScopeForActivation: (scope: ServerAccountScope, legacyScopes?: readonly ServerAccountScope[]) => void;
}>;

const store = vi.hoisted(() => new Map<string, string>());

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return store.get(key);
        }

        set(key: string, value: string) {
            store.set(key, value);
        }

        delete(key: string) {
            store.delete(key);
        }

        clearAll() {
            store.clear();
        }
    }

    return { MMKV };
});

async function loadAccountProfilePersistenceModule(): Promise<AccountProfilePersistenceModule | null> {
    const loaded: unknown = await import('./accountProfilePersistence').catch(() => null);
    if (!loaded || typeof loaded !== 'object') return null;
    return loaded as AccountProfilePersistenceModule;
}

function createPersistedProfileWithoutRevisionSemantics(): unknown {
    return {
        ...profileDefaults,
        id: 'cached-account',
        timestamp: 1,
        connectedAccountsV4: [{
            ref: {
                service: {
                    pluginId: 'third-party.connected-accounts',
                    localId: 'service/with/path',
                },
                accountId: 'account/with/path',
            },
            status: 'connected',
            authenticationModeId: 'manual',
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
            configurationReady: false,
            configurationRevision: null,
            displayName: 'Cached account',
            scopes: [],
        }],
    };
}

describe('accountProfilePersistence', () => {
    const scopeA = { serverId: 'server-a', accountId: 'account-a' };
    const sameAccountDifferentServer = { serverId: 'server-b', accountId: 'account-a' };
    const sameServerDifferentAccount = { serverId: 'server-a', accountId: 'account-b' };

    beforeEach(() => {
        store.clear();
    });

    it('discards a cached V4 projection with no revision discriminator without treating it as current', async () => {
        const mod = await loadAccountProfilePersistenceModule();
        expect(mod, 'account profile persistence module should exist').not.toBeNull();
        if (!mod) return;

        const key = serverAccountScopedStorageKey('account-profile:v1', scopeA);
        store.set(key, JSON.stringify(createPersistedProfileWithoutRevisionSemantics()));
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect(mod.loadAccountProfile(scopeA)).toEqual({ ...profileDefaults });
            expect(store.has(key)).toBe(false);
            expect(errorSpy).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('silently drops the same invalid projection from the legacy profile cache during scope migration', async () => {
        const mod = await loadAccountProfilePersistenceModule();
        expect(mod, 'account profile persistence module should exist').not.toBeNull();
        if (!mod) return;

        store.set('profile', JSON.stringify(createPersistedProfileWithoutRevisionSemantics()));
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            mod.prepareAccountProfileScopeForActivation(scopeA);

            expect(loadProfile()).toEqual({ ...profileDefaults });
            expect(mod.loadAccountProfile(scopeA)).toEqual({ ...profileDefaults });
            expect(store.has('profile')).toBe(false);
            expect(errorSpy).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('persists profiles separately for each server/account scope', async () => {
        const mod = await loadAccountProfilePersistenceModule();
        expect(mod, 'account profile persistence module should exist').not.toBeNull();
        if (!mod) return;

        mod.saveAccountProfile(scopeA, { ...profileDefaults, id: 'account-a', name: 'Account A' });
        mod.saveAccountProfile(sameAccountDifferentServer, { ...profileDefaults, id: 'account-a-remote', name: 'Remote Account A' });
        mod.saveAccountProfile(sameServerDifferentAccount, { ...profileDefaults, id: 'account-b', name: 'Account B' });

        expect(mod.loadAccountProfile(scopeA)).toMatchObject({ id: 'account-a', name: 'Account A' });
        expect(mod.loadAccountProfile(sameAccountDifferentServer)).toMatchObject({ id: 'account-a-remote', name: 'Remote Account A' });
        expect(mod.loadAccountProfile(sameServerDifferentAccount)).toMatchObject({ id: 'account-b', name: 'Account B' });
    });

    it('migrates legacy profile into the first activated scope before deleting legacy keys', async () => {
        const mod = await loadAccountProfilePersistenceModule();
        expect(mod, 'account profile persistence module should exist').not.toBeNull();
        if (!mod) return;

        store.set('profile', JSON.stringify({ ...profileDefaults, id: 'legacy-account', username: 'legacy-user' }));

        mod.prepareAccountProfileScopeForActivation(scopeA);

        expect(mod.loadAccountProfile(scopeA)).toMatchObject({ id: 'legacy-account', username: 'legacy-user' });
        expect(store.has('profile')).toBe(false);
    });

    it('keeps existing scoped profile when activation sees legacy unscoped cache', async () => {
        const mod = await loadAccountProfilePersistenceModule();
        expect(mod, 'account profile persistence module should exist').not.toBeNull();
        if (!mod) return;

        mod.saveAccountProfile(scopeA, { ...profileDefaults, id: 'scoped-account', username: 'scoped-user' });
        store.set('profile', JSON.stringify({ ...profileDefaults, id: 'legacy-account', username: 'legacy-user' }));

        mod.prepareAccountProfileScopeForActivation(scopeA);

        expect(mod.loadAccountProfile(scopeA)).toMatchObject({ id: 'scoped-account', username: 'scoped-user' });
        expect(store.has('profile')).toBe(false);
    });

    it('uses host-derived legacy profile as identity-scope fallback without replacing existing identity cache', async () => {
        const mod = await loadAccountProfilePersistenceModule();
        expect(mod, 'account profile persistence module should exist').not.toBeNull();
        if (!mod) return;

        const identityScope = { serverId: 'srv_identity', accountId: 'account-a' };
        const legacyScope = { serverId: 'localhost-18829', accountId: 'account-a' };

        mod.saveAccountProfile(legacyScope, { ...profileDefaults, id: 'legacy-account', username: 'legacy-user' });

        mod.prepareAccountProfileScopeForActivation(identityScope, [legacyScope]);

        expect(mod.loadAccountProfile(identityScope)).toMatchObject({ id: 'legacy-account', username: 'legacy-user' });

        mod.saveAccountProfile(identityScope, { ...profileDefaults, id: 'identity-account', username: 'identity-user' });
        mod.prepareAccountProfileScopeForActivation(identityScope, [legacyScope]);

        expect(mod.loadAccountProfile(identityScope)).toMatchObject({ id: 'identity-account', username: 'identity-user' });
    });
});
