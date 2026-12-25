import { beforeEach, describe, expect, it, vi } from 'vitest';

import { accountSettingsScopeKeySuffix } from '../settings/scope/accountSettingsScope';

const store = vi.hoisted(() => new Map<string, string>());

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) { return store.get(key); }
        set(key: string, value: string) { store.set(key, value); }
        delete(key: string) { store.delete(key); }
        clearAll() { store.clear(); }
        getAllKeys() { return Array.from(store.keys(), (key) => `mmkv.default\\${key}`); }
    }
    return { MMKV };
});

const scopeA = { serverId: 'server-a', accountId: 'account-a' };
const sameHomeOtherAccount = { serverId: 'server-a', accountId: 'account-b' };
const otherHomeSameAccount = { serverId: 'server-b', accountId: 'account-a' };
const ref = {
    agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5.5',
};

async function loadFavoritePresentationOwner() {
    const loaded: unknown = await import('./favoriteModelPresentationUiState').catch(() => null);
    if (!loaded || typeof loaded !== 'object') return null;
    return loaded as {
        migrateFavoriteModelPresentationsFromSettings: (scope: typeof scopeA, settings: unknown) => unknown;
        readFavoriteModelPresentation: (scope: typeof scopeA, modelRef: typeof ref) => unknown;
        rememberFavoriteModelPresentation: (scope: typeof scopeA, input: Readonly<{
            ref: typeof ref;
            catalogAgentId?: string | null;
            builtInAgentId?: string | null;
            providerDisplaySnapshot?: null;
            modelLabel?: string;
            backendLabel?: string;
        }>) => void;
    };
}

describe('favoriteModelPresentationUiState', () => {
    beforeEach(() => {
        store.clear();
        vi.resetModules();
    });

    it('admits a current favorite without reading its disposable device presentation', async () => {
        const owner = await loadFavoritePresentationOwner();
        if (!owner) throw new Error('Expected the device presentation owner');
        store.set(`ui-state:favorite-model-presentations-v1:${accountSettingsScopeKeySuffix(scopeA)}`, '{invalid');
        const settings = { favoriteModelSelectionsV1: [{ selection: { v: 1, updatedAt: 42, ref }, reasoningEffort: 'high' }] };

        let admitted: unknown;
        expect(() => {
            admitted = owner.migrateFavoriteModelPresentationsFromSettings(scopeA, settings);
        }).not.toThrow();
        expect(admitted).toBe(settings);
    });

    it('remembers a favorite of an Agent that has no bundled identity and no Provider name', async () => {
        const owner = await loadFavoritePresentationOwner();
        if (!owner) throw new Error('Expected the device presentation owner');
        owner.rememberFavoriteModelPresentation(scopeA, { ref, catalogAgentId: null, builtInAgentId: null,
            providerDisplaySnapshot: null, modelLabel: 'Plugin model', backendLabel: 'Plugin Agent' });
        expect(owner.readFavoriteModelPresentation(scopeA, ref)).toMatchObject({ modelLabel: 'Plugin model', backendLabel: 'Plugin Agent' });
    });

    it('moves a legacy favorite presentation into the scoped device owner across reopen without crossing Homes or Accounts', async () => {
        const owner = await loadFavoritePresentationOwner();
        expect(owner).not.toBeNull();
        if (!owner) return;
        const legacy = {
            favoriteModelSelectionsV1: [{
                // The row 0.2 saved, with its short Agent key.
                backendTargetKey: 'agent:codex',
                modelId: ref.modelId,
                providerAgentId: 'codex', backendLabel: 'Codex', modelLabel: 'GPT-5.5', addedAtMs: 42,
            }],
        };

        expect(owner.migrateFavoriteModelPresentationsFromSettings(scopeA, legacy)).toEqual({
            favoriteModelSelectionsV1: [{ selection: { v: 1, updatedAt: 42, ref } }],
        });
        expect(owner.readFavoriteModelPresentation(scopeA, ref)).toEqual({
            catalogAgentId: 'codex', backendLabel: 'Codex', modelLabel: 'GPT-5.5', addedAtMs: 42,
        });

        vi.resetModules();
        const reopened = await loadFavoritePresentationOwner();
        if (!reopened) throw new Error('Expected the device presentation owner after reopen');
        expect(reopened.readFavoriteModelPresentation(scopeA, ref)).toEqual({
            catalogAgentId: 'codex', backendLabel: 'Codex', modelLabel: 'GPT-5.5', addedAtMs: 42,
        });
        expect(reopened.readFavoriteModelPresentation(sameHomeOtherAccount, ref)).toBeNull();
        expect(reopened.readFavoriteModelPresentation(otherHomeSameAccount, ref)).toBeNull();

        reopened.rememberFavoriteModelPresentation(scopeA, { ref, modelLabel: 'GPT-5.5 New', backendLabel: 'Codex New' });
        reopened.migrateFavoriteModelPresentationsFromSettings(scopeA, legacy);
        expect(reopened.readFavoriteModelPresentation(scopeA, ref)).toEqual({
            catalogAgentId: 'codex', backendLabel: 'Codex New', modelLabel: 'GPT-5.5 New', addedAtMs: 42,
        });
        expect(store.get(`ui-state:favorite-model-presentations-v1:${accountSettingsScopeKeySuffix(scopeA)}`)).toBeTruthy();
    });
});
