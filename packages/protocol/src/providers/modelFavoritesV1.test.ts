import { describe, expect, it } from 'vitest';

import { setModelFavoriteV1, StoredFavoriteModelSelectionV1Schema } from './modelFavoritesV1.js';

describe('Account favorite model effort', () => {
    it('omits a flat released Gemini Automatic favorite but preserves a literal Auto on another Agent', () => {
        const legacy = { modelId: 'auto', addedAtMs: 42, modelLabel: 'Auto' };
        expect(StoredFavoriteModelSelectionV1Schema.safeParse({ ...legacy, backendTargetKey: 'agent:gemini' }).success)
            .toBe(false);
        expect(StoredFavoriteModelSelectionV1Schema.parse({ ...legacy, backendTargetKey: 'agent:cursor' }).selection.ref)
            .toMatchObject({ providerConnectionId: null, modelId: 'auto' });
    });
    it('keeps a connected-account favorite distinct from its native tuple', () => {
        const ref = { agentTargetKey: 'agent:happier.agent.muse/muse', modelId: 'meta/muse-spark-1.3-contributor' };
        const native = { selection: { v: 1, updatedAt: 5, ref: { ...ref, providerConnectionId: null } } };
        const connected = { selection: { v: 2, updatedAt: 6, ref: { ...ref, source: 'connected_account',
            endpointTemplateId: 'meta-responses',
            purpose: { consumer: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, purpose: 'meta-upstream' },
        } } };
        const both = setModelFavoriteV1({ favoriteModelSelectionsV1: [native] }, { favorite: true, selection: connected });
        expect(both.favoriteModelSelectionsV1).toEqual([native, connected]);
        expect(setModelFavoriteV1(both, { favorite: false, selection: connected }).favoriteModelSelectionsV1).toEqual([native]);
    });

    it('keeps the existing row and its retained metadata during a deliberate effort change', () => {
        const favorite = { selection: { v: 1 as const, updatedAt: 5,
            ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_one', modelId: 'same-model' } },
            modelLabel: 'Original label' };
        const other = { ...favorite, selection: { ...favorite.selection,
            ref: { ...favorite.selection.ref, providerConnectionId: 'pc_two' } } };
        const opaque = { selection: { v: 99, ref: { future: true } } };
        const retainedFavorite = { ...favorite, futurePresentationMetadata: { revision: 2 } };
        const raw = { favoriteModelSelectionsV1: [favorite, opaque, other] };
        const updated = setModelFavoriteV1(raw, {
            favorite: true,
            selection: { selection: favorite.selection, reasoningEffort: 'high' },
        });

        expect(updated.favoriteModelSelectionsV1).toEqual([
            { ...favorite, reasoningEffort: 'high' }, opaque, other,
        ]);
        expect(setModelFavoriteV1(updated, { favorite: true, selection: favorite })).toEqual(updated);
        expect(setModelFavoriteV1(
            { favoriteModelSelectionsV1: [retainedFavorite] },
            { favorite: true, selection: { selection: favorite.selection, reasoningEffort: 'high' } },
        )).toEqual({ favoriteModelSelectionsV1: [{ ...retainedFavorite, reasoningEffort: 'high' }] });
        expect(setModelFavoriteV1(
            { favoriteModelSelectionsV1: [retainedFavorite] },
            { favorite: false, selection: favorite },
        )).toEqual({ favoriteModelSelectionsV1: [] });
    });

    it('keeps the chosen effort but does not write observed presentation from an Action intent', () => {
        const selection = {
            selection: { v: 1 as const, updatedAt: 5,
                ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5.5' } },
            catalogAgentId: 'codex', builtInAgentId: 'codex', configuredBackendId: 'codex', backendLabel: 'Codex',
            modelLabel: 'GPT-5.5', providerDisplaySnapshot: { providerName: 'OpenAI', connectionName: 'Work',
                connectionRole: 'named' as const, connectionDisplayNameMode: 'custom' as const },
            addedAtMs: 5, reasoningEffort: 'high',
        };

        expect(setModelFavoriteV1({}, { favorite: true, selection })).toEqual({
            favoriteModelSelectionsV1: [{ selection: selection.selection, reasoningEffort: 'high' }],
        });
    });
});
