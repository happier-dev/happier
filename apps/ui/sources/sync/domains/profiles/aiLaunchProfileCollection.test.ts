import { describe, expect, it } from 'vitest';
import { loadProfileCatalogV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { SESSION_PRESET_BODY_VERSION, type LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';

import {
    appendAiLaunchProfile,
    projectAiLaunchProfileForLegacyUi,
    readUiAiLaunchProfileSnapshot,
    readUiAiLaunchProfilesForLegacyUi,
    readUiAiLaunchProfiles,
    readUiVisibleProfileCatalogSnapshot,
    readUiSelectedProfileCatalogProfile,
    removeAiLaunchProfile,
    removeAiLaunchProfileFromAccountSettings,
    replaceAiLaunchProfile,
} from './aiLaunchProfileCollection';

const legacy = { id: 'legacy', name: 'Legacy', environmentVariables: [], createdAt: 1, updatedAt: 1 };
const slim = {
    v: SESSION_PRESET_BODY_VERSION,
    id: 'slim',
    name: 'Slim',
    extraEnvironmentVariables: [],
    defaultPermissionModeByTargetKey: {},
    defaultPersistenceModeByTargetKey: {},
    compatibilityByTargetKey: {},
    createdAt: 2,
    updatedAt: 2,
} satisfies LaunchProfileV2;
const future = { v: 99, id: 'future', opaque: { untouched: true } };
const malformed = { v: 2, id: '', malformed: true };

describe('AI launch profile UI collection', () => {
    it.each(['deepseek', 'zai', 'minimax', 'minimax-cn', 'openai'])('selects the favorite %s without a private attachment', async (id) => {
        const catalog = await loadProfileCatalogV1({
            mode: 'plain', material: null,
            readPage: async () => ({ status: 'listed', rows: [], diagnostics: [], nextCursor: null, complete: true,
                referenceGuardRevision: 'absent', transferControl: { status: 'absent' } }),
            readReferenceGuard: async () => ({ status: 'ready', revision: 'absent' }),
            readTransfer: async () => ({ status: 'absent' }), readSource: async () => ({}),
        });
        const settings = { favoriteProfiles: [id] };
        const visible = readUiVisibleProfileCatalogSnapshot({ catalog, artifactsById: new Map() }, settings, { lastUsedProfile: null });
        expect(readUiSelectedProfileCatalogProfile(visible, settings, id)).toMatchObject({
            id, environmentVariables: expect.arrayContaining([expect.objectContaining({ name: expect.stringMatching(/_MODEL$/u) })]),
            envVarRequirements: [expect.objectContaining({ kind: 'secret', required: true })],
        });
    });

    it('offers the read-only Code and Work Presets on a new Account', async () => {
        const catalog = await loadProfileCatalogV1({
            mode: 'plain',
            material: null,
            readPage: async () => ({
                status: 'listed', rows: [], diagnostics: [], nextCursor: null, complete: true,
                referenceGuardRevision: 'absent', transferControl: { status: 'absent' },
            }),
            readReferenceGuard: async () => ({ status: 'ready', revision: 'absent' }),
            readTransfer: async () => ({ status: 'absent' }),
            readSource: async () => ({}),
        });
        const visible = readUiVisibleProfileCatalogSnapshot({ catalog, artifactsById: new Map() }, {}, { lastUsedProfile: null });
        expect(visible.profiles.map(projectAiLaunchProfileForLegacyUi)).toMatchObject([
            { id: 'builtin:code', name: 'Code', isBuiltIn: true },
            { id: 'builtin:work', name: 'Work', isBuiltIn: true },
        ]);
    });

    it('preserves private entity state when projecting a slim profile for the legacy editor', () => {
        const profile = { ...slim, enabled: false, promptStack: [], profileRecordRevision: 7,
            secretBindings: { TOKEN: 'saved-secret' } };
        expect(projectAiLaunchProfileForLegacyUi(profile)).toMatchObject({
            enabled: false, promptStack: [], profileRecordRevision: 7, secretBindings: { TOKEN: 'saved-secret' },
        });
    });
    it('hydrates Settings references and shared profiles from readable Artifact bodies without disclosing locked rows', () => {
        const artifact = { id: 'published', isDecrypted: true as const, title: 'Slim',
            header: { title: 'Slim', kind: 'launch-profile.v1', profileId: 'slim', name: 'Slim' },
            body: JSON.stringify({ kind: 'launch-profile.v1', profile: { ...slim, envVarRequirements: [{ name: 'TOKEN', required: true }] } }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const raw = [{ artifactId: 'published' }];
        expect(readUiAiLaunchProfileSnapshot(raw, { published: artifact }).profiles).toMatchObject([{ id: 'slim', artifactId: 'published' }]);
        expect(readUiAiLaunchProfilesForLegacyUi(raw, { published: artifact })[0]?.envVarRequirements).toMatchObject([{ name: 'TOKEN', required: true }]);
        expect(readUiAiLaunchProfileSnapshot(raw, {}).unreadableCount).toBe(1);
    });
    it('reports retained newer-schema rows beside the executable projection', () => {
        const snapshot = readUiAiLaunchProfileSnapshot([legacy, slim, future, malformed]);
        expect(snapshot.profiles.map((profile) => profile.id)).toEqual(['legacy', 'slim']);
        expect(snapshot.unreadableCount).toBe(2);
    });

    it('projects only current profile rows for legacy UI consumers', () => {
        expect(readUiAiLaunchProfilesForLegacyUi([legacy, slim, future, malformed]).map((profile) => ({
            id: profile.id,
            name: profile.name,
        }))).toEqual([
            { id: 'legacy', name: 'Legacy' },
            { id: 'slim', name: 'Slim' },
        ]);
    });

    it('projects slim rows for the existing list without reintroducing secret/routing ownership', () => {
        const projected = projectAiLaunchProfileForLegacyUi(slim);
        expect(projected).toMatchObject({
            id: 'slim',
            environmentVariables: [],
            envVarRequirements: [],
            isBuiltIn: false,
            compatibilityByTargetKey: {},
        });
        expect(projected).not.toHaveProperty('v');
    });

    it('does not expose the obsolete model pin from a persisted historical Gemini row', () => {
        const [profile] = readUiAiLaunchProfiles([{
            id: 'gemini-vertex',
            name: 'Gemini (Vertex AI)',
            environmentVariables: [
                { name: 'GOOGLE_GENAI_USE_VERTEXAI', value: '1' },
                { name: 'GEMINI_MODEL', value: 'gemini-2.5-pro' },
            ],
            createdAt: 1,
            updatedAt: 1,
        }]);

        expect(profile && !('v' in profile) ? profile.environmentVariables : []).toEqual([
            { name: 'GOOGLE_GENAI_USE_VERTEXAI', value: '1' },
        ]);
    });

    it('replaces and removes executable rows without rewriting opaque or untouched raw rows', () => {
        const raw = [legacy, slim, future, malformed];
        const replacement = { ...slim, name: 'Updated', updatedAt: 3 };
        const replaced = replaceAiLaunchProfile(raw, 'slim', replacement);
        expect(replaced).toEqual([legacy, replacement, future, malformed]);
        expect(replaced[0]).toBe(legacy);
        expect(replaced[2]).toBe(future);
        expect(removeAiLaunchProfile(replaced, 'legacy')).toEqual([replacement, future, malformed]);
    });

    it('appends without normalizing the retained collection and rejects executable id collisions', () => {
        const raw = [legacy, future];
        expect(appendAiLaunchProfile(raw, slim)).toEqual([legacy, future, slim]);
        expect(() => appendAiLaunchProfile(raw, { ...slim, id: 'legacy' })).toThrow(/already exists/i);
    });

    it('removes Account-owned profile residue while leaving retained authoring memory for its importer', () => {
        const untouched = { nested: true };
        const retainedOtherBindings = { OTHER_TOKEN: 'secret-other' };

        expect(removeAiLaunchProfileFromAccountSettings({
            profiles: [legacy, slim, future],
            lastUsedProfile: 'legacy',
            favoriteProfiles: ['legacy', 'slim'],
            profileEnabledById: { legacy: false, slim: true },
            secretBindingsByProfileId: {
                legacy: { LEGACY_TOKEN: 'secret-legacy' },
                slim: retainedOtherBindings,
            },
            untouched,
        }, 'legacy')).toEqual({
            profiles: [slim, future],
            lastUsedProfile: 'legacy',
            favoriteProfiles: ['slim'],
            profileEnabledById: { slim: true },
            secretBindingsByProfileId: { slim: retainedOtherBindings },
            untouched,
        });
    });

    it('preserves unrelated profile state and unknown root settings during deletion', () => {
        const raw = {
            profiles: [legacy, slim, future],
            lastUsedProfile: 'slim',
            favoriteProfiles: ['slim'],
            profileEnabledById: { slim: true },
            secretBindingsByProfileId: { slim: { TOKEN: 'secret-slim' } },
            futureRoot: { opaque: true },
        };

        expect(removeAiLaunchProfileFromAccountSettings(raw, 'legacy')).toEqual({
            ...raw,
            profiles: [slim, future],
        });
    });
});
