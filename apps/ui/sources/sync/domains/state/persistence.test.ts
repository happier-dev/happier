import { beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsDefaults, settingsParse } from '../settings/settings';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import type { ServerAccountScope } from '../scope/serverAccountScope';
import { sessionDraftValuesStorageKey } from './sessionLocalStateKeys';
import { localSettingsDefaults, localSettingsParse } from '../settings/localSettings';
import { getPersistenceStorage } from './persistenceStorage';
import { loadSessionActionDrafts } from './sessionPersistence';
import type { ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';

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

        getAllKeys() {
            return [...store.keys()];
        }

        clearAll() {
            store.clear();
        }
    }

    return { MMKV };
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
        translateLoose: (key: string) => key,
        getPreferredLanguage: () => 'en',
    });
});

import '../settings/settings';

import {
    clearPersistence,
    loadNewSessionDraft,
    saveNewSessionDraft,
    clearNewSessionDraft,
    prepareSessionLocalStateScopeForActivation,
    loadPendingSettings,
    savePendingSettings,
    parsePendingSettings,
    loadSettings,
    loadSessionModelModes,
    saveSessionModelModes,
    loadSessionMaterializedMaxSeqById,
    saveSessionMaterializedMaxSeqById,
    loadChangesCursor,
    saveChangesCursor,
    loadExternalSessionTailCursor,
    saveExternalSessionTailCursor,
    pruneStaleInstanceChangesCursors,
    loadLastChangesCursorByAccountId,
    saveLastChangesCursorByAccountId,
    loadSessionReviewCommentsDrafts,
    saveSessionReviewCommentsDrafts,
    loadWorkspaceReviewCommentsDrafts,
    saveWorkspaceReviewCommentsDrafts,
    loadSessionPermissionModes,
    saveSessionPermissionModes,
    loadLocalPetSourcesBySourceKey,
    saveLocalPetSourcesBySourceKey,
    loadThemeRuntimeLocalState,
    loadLocalSettings,
    saveLocalSettings,
    type ChangesCursorScope,
} from './persistence';

type CursorScopeObject = Exclude<ChangesCursorScope, string>;

function cursorScope(overrides: Partial<CursorScopeObject> = {}): CursorScopeObject {
    return {
        accountId: 'a1',
        ...overrides,
    };
}

const sessionLocalScopeA: ServerAccountScope = { serverId: 'server-a', accountId: 'account-a' };
const sessionLocalScopeB: ServerAccountScope = { serverId: 'server-a', accountId: 'account-b' };

describe('persistence', () => {
    beforeEach(async () => {
        await clearPersistence();
    });

    it('imports the 0.2 Session surface carrier once without overwriting current device state', () => {
        // 0.2 420e7887 localSettingDefinitions + hooks emit this server-qualified map.
        store.set('local-settings', JSON.stringify({ sessionLastMobileSurfaceBySessionId: {
            'home:session-a': 'browse', 'session-a': 'git', 'home:session-b': 'terminal',
        }, uiMultiPanePanelsEnabled: false }));
        store.set('ui-state:session-mobile-surfaces-v1:home:session-b', JSON.stringify('chat'));
        const settings = loadLocalSettings();
        expect(store.get('ui-state:session-mobile-surfaces-v1:home:session-a')).toBe(JSON.stringify('browse'));
        expect(store.get('ui-state:session-mobile-surfaces-v1:home:session-b')).toBe(JSON.stringify('chat'));
        expect(settings).not.toHaveProperty('sessionLastMobileSurfaceBySessionId');
        expect(settings.uiMultiPanePanelsEnabled).toBe(false);
        expect(JSON.parse(store.get('local-settings')!)).not.toHaveProperty('sessionLastMobileSurfaceBySessionId');
        // Deleting a migrated observation must not resurrect it on the next load.
        getPersistenceStorage().delete('ui-state:session-mobile-surfaces-v1:home:session-a');
        loadLocalSettings();
        expect(store.has('ui-state:session-mobile-surfaces-v1:home:session-a')).toBe(false);
    });

    it('retains unimported predecessor surfaces through a refused copy and a later preference save', () => {
        const legacy = { 'home:session-a': 'terminal' };
        store.set('local-settings', JSON.stringify({ sessionLastMobileSurfaceBySessionId: legacy }));
        const device = getPersistenceStorage();
        const write = device.set.bind(device);
        const refused = vi.spyOn(device, 'set').mockImplementation((key, value) => {
            if (key.startsWith('ui-state:session-mobile-surfaces-v1:')) throw new Error('device refused');
            write(key, value);
        });
        try {
            const loaded = loadLocalSettings();
            saveLocalSettings({ ...loaded, uiMultiPanePanelsEnabled: false });
            expect(JSON.parse(store.get('local-settings')!).sessionLastMobileSurfaceBySessionId).toEqual(legacy);
            store.set('local-settings', JSON.stringify({ ...JSON.parse(store.get('local-settings')!), themeProfiles: true }));
            loadThemeRuntimeLocalState();
            expect(JSON.parse(store.get('local-settings')!).sessionLastMobileSurfaceBySessionId).toEqual(legacy);
        } finally { refused.mockRestore(); }
        loadLocalSettings();
        expect(store.get('ui-state:session-mobile-surfaces-v1:home:session-a')).toBe(JSON.stringify('terminal'));
        expect(JSON.parse(store.get('local-settings')!)).not.toHaveProperty('sessionLastMobileSurfaceBySessionId');
    });

    it('ignores the retired Machine Administration setting in saved and new pending deltas', () => {
        const canonical = { v: 1, pluginExecutionOriginsByPluginId: {} };
        const retained = { ...canonical, targetsByKey: { plugins: { machineId: 'old' } } };
        store.set('pending-settings', JSON.stringify({ machineAdministrationSelectionsV1: retained }));
        expect(loadPendingSettings()).toEqual({});
        expect(parsePendingSettings({ machineAdministrationSelectionsV1: retained })).toEqual({});
    });

    it('ignores retained keys inherited from Object without discarding known pending intent', () => {
        store.set('pending-settings', '{"analyticsOptOut":true,"constructor":{},"toString":{}}');
        expect(loadPendingSettings()).toEqual({ analyticsOptOut: true });
    });

    it('restores review and addressed action drafts with retired stored fields', () => {
        const review = { id: 'c1', filePath: 'src/a.ts', source: 'file',
            anchor: { kind: 'fileLine', startLine: 1 },
            snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] }, body: 'nit', createdAt: 1 };
        const storedReview = { ...review, retired: true, anchor: { ...review.anchor, retired: true },
            snapshot: { ...review.snapshot, retired: true } };
        store.set('session-review-comments-draft-v1', JSON.stringify({ s1: [storedReview] }));
        store.set('workspace-review-comments-draft-v1', JSON.stringify({ workspace: [storedReview] }));
        expect(loadSessionReviewCommentsDrafts()).toEqual({ s1: [review] });
        expect(loadWorkspaceReviewCommentsDrafts()).toEqual({ workspace: [review] });
        const action = { id: 'd1', address: { serverId: 'server-a', sessionId: 's1' }, accountId: 'account-a',
            actionId: 'review.start', createdAt: 1, status: 'editing', input: {}, error: null };
        store.set('session-action-drafts-v1:scope:v2:8:server-a9:account-a', JSON.stringify({
            current: [{ ...action, retired: true, address: { ...action.address, retired: true } }],
            s1: [{ id: 'legacy', sessionId: 's1', actionId: 'review.start', createdAt: 1,
                status: 'editing', input: {}, error: null, retired: true }],
        }));
        expect(loadSessionActionDrafts(sessionLocalScopeA)).toEqual({ '["server-a","s1"]': [action, { ...action, id: 'legacy' }] });
    });

    it('does not treat malformed current authority as a legacy draft with retired stored fields', () => {
        store.set('session-action-drafts-v1:scope:v2:8:server-a9:account-a', JSON.stringify({ s1: [{
            id: 'd1', sessionId: 's1', address: { serverId: 'other-home', sessionId: '' }, accountId: 'other-account',
            actionId: 'review.start', createdAt: 1, status: 'editing', input: {}, retired: true,
        }] }));
        expect(loadSessionActionDrafts(sessionLocalScopeA)).toEqual({});
    });

    it('clears all persisted settings scopes and legacy settings state', async () => {
        store.set('settings', JSON.stringify({ settings: settingsDefaults, version: 1 }));
        store.set('pending-settings', JSON.stringify({ analyticsOptOut: true }));
        store.set('account-settings:v2:8:server-a9:account-a', JSON.stringify({ settings: settingsDefaults, version: 2 }));
        store.set('pending-account-settings:v2:8:server-a9:account-a', JSON.stringify({ viewInline: true }));
        store.set('profile', JSON.stringify({ id: 'account-a' }));

        await clearPersistence();

        expect([...store.keys()]).toEqual([]);
    });

    describe('session model modes', () => {
        it('loads default settings without touching the settings store bootstrap path', () => {
            expect(loadSettings()).toBeTruthy();
        });

        it('returns an empty object when nothing is persisted', () => {
            expect(loadSessionModelModes()).toEqual({});
        });

        it('roundtrips session model modes', () => {
            saveSessionModelModes({ abc: 'gemini-2.5-pro' });
            expect(loadSessionModelModes()).toEqual({ abc: 'gemini-2.5-pro' });
        });

        it('filters out invalid persisted model modes', () => {
            store.set(
                'session-model-modes',
                JSON.stringify({ abc: 'gemini-2.5-pro', bad: '   ', num: 12 }),
            );
            expect(loadSessionModelModes()).toEqual({ abc: 'gemini-2.5-pro' });
        });

        it('preserves non-empty freeform model ids (for providers without a fixed catalog)', () => {
            store.set(
                'session-model-modes',
                JSON.stringify({ abc: 'gemini-2.5-pro', custom: 'claude-3-5-sonnet-latest', bad: '   ' }),
            );
            expect(loadSessionModelModes()).toEqual({ abc: 'gemini-2.5-pro', custom: 'claude-3-5-sonnet-latest' });
        });
    });

    describe('session permission modes', () => {
        it('returns an empty object when nothing is persisted', () => {
            expect(loadSessionPermissionModes()).toEqual({});
        });

        it('roundtrips valid persisted permission modes', () => {
            saveSessionPermissionModes({ abc: 'yolo', def: 'default' });
            expect(loadSessionPermissionModes()).toEqual({ abc: 'yolo', def: 'default' });
        });

        it('filters out invalid persisted permission modes', () => {
            store.set(
                'session-permission-modes',
                JSON.stringify({ ok: 'yolo', bad: 'not-a-mode', num: 12 }),
            );
            expect(loadSessionPermissionModes()).toEqual({ ok: 'yolo' });
        });

        it('returns an empty object when persisted permission modes are not an object', () => {
            store.set('session-permission-modes', JSON.stringify(['yolo']));
            expect(loadSessionPermissionModes()).toEqual({});
        });
    });

    describe('local pet sources', () => {
        it('keeps the measured sprite version through local metadata persistence', () => {
            saveLocalPetSourcesBySourceKey({
                'managed:v2': {
                    sourceKey: 'managed:v2', kind: 'happierManagedLocal', petId: 'v2', displayName: 'V2',
                    spriteVersionNumber: 2, digest: null, sizeBytes: null,
                    daemonTarget: { serverId: 'server-pets', machineId: 'machine-pets' },
                },
            });
            expect(loadLocalPetSourcesBySourceKey()['managed:v2']).toMatchObject({ spriteVersionNumber: 2 });
        });

        it('returns an empty object when nothing is persisted', () => {
            expect(loadLocalPetSourcesBySourceKey()).toEqual({});
        });

        it('roundtrips validated local pet source metadata', () => {
            saveLocalPetSourcesBySourceKey({
                'managed:blink': {
                    sourceKey: 'managed:blink',
                    kind: 'happierManagedLocal',
                    petId: 'blink-local',
                    displayName: 'Blink local',
                    mediaType: 'image/webp',
                    digest: 'sha256:local',
                    sizeBytes: 256,
                    daemonTarget: {
                        serverId: 'server-pets',
                        machineId: 'machine-pets',
                    },
                },
            });

            expect(loadLocalPetSourcesBySourceKey()).toEqual({
                'managed:blink': expect.objectContaining({
                    sourceKey: 'managed:blink',
                    displayName: 'Blink local',
                    mediaType: 'image/webp',
                    daemonTarget: {
                        serverId: 'server-pets',
                        machineId: 'machine-pets',
                    },
                }),
            });
        });

        it('salvages valid pet sources and drops preview bytes from persisted entries', () => {
            store.set('local-pet-sources-v1', JSON.stringify({
                valid: {
                    sourceKey: 'valid',
                    source: {
                        kind: 'happierManagedLocal',
                        packagePath: '/Users/tester/.happy-dev/pets/imports/blink',
                        sourceKey: 'valid',
                    },
                    displayName: 'Blink local',
                    manifest: {
                        id: 'blink-local',
                        displayName: 'Blink local',
                        description: 'Imported from Codex.',
                        spritesheetPath: 'spritesheet.webp',
                    },
                    mediaType: 'image/webp',
                    digest: 'sha256:local',
                    sizeBytes: 256,
                    daemonTarget: {
                        serverId: 'server-pets',
                        machineId: 'machine-pets',
                    },
                    dataBase64: 'not-allowed',
                    bytes: [1, 2, 3],
                },
                invalid: {
                    sourceKey: '',
                    displayName: 'Broken',
                },
            }));

            const loaded = loadLocalPetSourcesBySourceKey();

            expect(Object.keys(loaded)).toEqual(['valid']);
            expect(JSON.stringify(loaded)).not.toContain('dataBase64');
            expect(JSON.stringify(loaded)).not.toContain('bytes');
        });
    });

    describe('theme runtime local state', () => {
        it('preserves released raw theme input across an unrelated local preference edit', () => {
            const themeProfiles = { activeProfileId: 'ocean', profiles: [{ schemaVersion: 1, id: 'ocean', name: 'Ocean',
                createdAt: '2026-05-11T00:00:00.000Z', updatedAt: '2026-05-11T00:00:00.000Z',
                base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} },
                newerPresentation: { retained: true } }] };
            store.set('local-settings', JSON.stringify({ themeProfiles, themePreference: 'light' }));
            saveLocalSettings({ ...loadLocalSettings(), themePreference: 'dark' });
            expect(JSON.parse(store.get('local-settings')!).themeProfiles).toEqual(themeProfiles);
        });
        it('renders base for an unavailable tagged theme without rewriting released migration input', () => {
            const source = { themePreference: 'dark',
                themeProfileSelection: { light: null, dark: { kind: 'plugin', pluginId: 'custom.palette', contributionId: 'night' } },
                themeProfiles: { activeProfileId: 'ocean', profiles: [{ schemaVersion: 1, id: 'ocean', name: 'Ocean',
                    createdAt: '2026-05-11T00:00:00.000Z', updatedAt: '2026-05-11T00:00:00.000Z',
                    base: { light: 'light', dark: 'dark' }, overrides: { light: { 'groupped.background': '#fafafa' }, dark: {} },
                    newerField: { retained: true } }] } };
            const bytes = JSON.stringify(source);
            store.set('local-settings', bytes);
            const write = vi.spyOn(getPersistenceStorage(), 'set');
            try {
                expect(loadThemeRuntimeLocalState().themeProfiles).toEqual({ profiles: [], activeProfileIds: { light: null, dark: null } });
                expect(loadLocalSettings().themeProfileSelection).toEqual(source.themeProfileSelection);
                expect(store.get('local-settings')).toBe(bytes);
                expect(write.mock.calls.filter(([key]) => key === 'local-settings')).toEqual([]);
            } finally { write.mockRestore(); }
        });
        it('leaves released Account bodies out of startup presentation until Artifact hydration', async () => {
            const profile = { schemaVersion: 1, id: 'ocean', name: 'Ocean', createdAt: '2026-10-01', updatedAt: '2026-10-01',
                base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} } };
            store.set('account-settings:v2:8:server-a9:account-a', JSON.stringify({ settings: { themeProfiles: [profile] }, version: 1 }));
            store.set('active-account-settings-scope', JSON.stringify(sessionLocalScopeA));
            store.set('local-settings', JSON.stringify({ themePreference: 'dark',
                themeProfileSelection: { light: null, dark: { kind: 'artifact', id: 'saved-ocean' } } }));
            expect(loadThemeRuntimeLocalState().themeProfiles).toEqual({ profiles: [], activeProfileIds: { light: null, dark: null } });
            expect(JSON.parse(store.get('account-settings:v2:8:server-a9:account-a')!).settings).toEqual({ themeProfiles: [profile] });
            expect(loadLocalSettings().themeProfileSelection).toEqual({ light: null, dark: { kind: 'artifact', id: 'saved-ocean' } });
        });

        it('keeps the predecessor theme binding intact when UI state storage refuses its import', () => {
            const profile = { schemaVersion: 1, id: 'retained', name: 'Retained', createdAt: '2026-10-01', updatedAt: '2026-10-01',
                base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} } };
            const source = { themeProfiles: { profiles: [profile], activeProfileIds: { light: null, dark: 'retained' } },
                themeProfileLegacyAccountScope: sessionLocalScopeA };
            store.set('local-settings', JSON.stringify(source));
            store.set('active-account-settings-scope', JSON.stringify(sessionLocalScopeB));
            const set = vi.spyOn(getPersistenceStorage(), 'set').mockImplementation(() => { throw new Error('storage unavailable'); });
            try {
                expect(loadThemeRuntimeLocalState().themeProfiles.profiles).toEqual([]);
                expect(JSON.parse(store.get('local-settings')!)).toEqual(source);
            } finally { set.mockRestore(); }
            expect(loadThemeRuntimeLocalState().themeProfiles.profiles).toEqual([]);
            expect(JSON.parse(store.get('local-settings')!)).not.toHaveProperty('themeProfileLegacyAccountScope');
            expect(JSON.parse(store.get('ui-state:theme-profile-migration-v1:legacy-account-scope')!)).toEqual(sessionLocalScopeA);
        });

        const defaultThemeState = {
            themePreference: localSettingsDefaults.themePreference,
            themeProfiles: localSettingsDefaults.themeProfiles,
            uiSurfaceFinish: localSettingsDefaults.uiSurfaceFinish,
            uiSurfaceFinishOverrides: localSettingsDefaults.uiSurfaceFinishOverrides,
        };

        it.each([true, false])('restores a persisted plugin selection with its pane open=%s before theme bootstrap', (isOpen) => {
            const selectedDestination = {
                kind: 'plugin',
                destination: { pluginId: 'happier.inspector', localId: 'inspector' },
                instanceKey: 'inspector:one',
            };
            const settings = localSettingsParse({
                themePreference: 'dark',
                appPaneScopesV1: {
                    'session:one': {
                        right: { isOpen, activeTabId: 'git', selectedDestination, tabState: { git: { branch: 'main' } } },
                        details: { isOpen: false, tabs: [], activeTabKey: null, tabState: {} },
                        bottom: { isOpen: false, activeTabId: null, tabState: {} },
                    },
                },
            });
            saveLocalSettings(settings);

            expect(loadThemeRuntimeLocalState()).toEqual({ ...defaultThemeState, themePreference: 'dark' });
            expect(loadLocalSettings()).not.toHaveProperty('appPaneScopesV1');
        });

        it('returns defaults when the stored local-settings record cannot be read', () => {
            const read = vi.spyOn(getPersistenceStorage(), 'getString').mockImplementation(() => { throw new Error('Storage unavailable'); });
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                expect(loadThemeRuntimeLocalState()).toEqual(defaultThemeState);
            } finally {
                read.mockRestore();
                consoleError.mockRestore();
            }
        });

        it('returns default theme runtime state when local settings JSON is malformed', () => {
            store.set('local-settings', '{not json');
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

            expect(loadThemeRuntimeLocalState()).toEqual(defaultThemeState);
            consoleError.mockRestore();
        });

        it('drops malformed profile state while preserving theme preference at startup', () => {
            store.set('local-settings', JSON.stringify({
                themePreference: 'dark',
                themeProfiles: 'bad',
            }));

            expect(loadThemeRuntimeLocalState()).toEqual({
                ...defaultThemeState,
                themePreference: 'dark',
            });
        });


    });

    describe('session materialized max seq', () => {
        it('returns an empty object when nothing is persisted', () => {
            expect(loadSessionMaterializedMaxSeqById()).toEqual({});
        });

        it('roundtrips session materialized max seq', () => {
            saveSessionMaterializedMaxSeqById({ abc: 12 });
            expect(loadSessionMaterializedMaxSeqById()).toEqual({ abc: 12 });
        });

        it.each(['QuotaExceededError', 'SecurityError'])('keeps progress usable when storage rejects a write with %s', (name) => {
            const progress = { abc: 12 };
            const write = vi.spyOn(getPersistenceStorage(), 'set').mockImplementationOnce(() => {
                throw Object.assign(new Error('storage unavailable'), { name });
            });
            try {
                expect(() => saveSessionMaterializedMaxSeqById(progress, sessionLocalScopeA)).not.toThrow();
                expect(progress).toEqual({ abc: 12 });
                expect(loadSessionMaterializedMaxSeqById(sessionLocalScopeB)).toEqual({});
                saveSessionMaterializedMaxSeqById({ abc: 13 }, sessionLocalScopeA);
                expect(loadSessionMaterializedMaxSeqById(sessionLocalScopeA)).toEqual({ abc: 13 });
            } finally {
                write.mockRestore();
            }
        });

        it('uses a cold cursor when storage cannot be read', () => {
            const read = vi.spyOn(getPersistenceStorage(), 'getString').mockImplementationOnce(() => {
                throw Object.assign(new Error('storage unavailable'), { name: 'SecurityError' });
            });
            try {
                expect(loadSessionMaterializedMaxSeqById(sessionLocalScopeA)).toEqual({});
            } finally {
                read.mockRestore();
            }
        });

        it('filters out invalid persisted values', () => {
            store.set(
                'session-materialized-max-seq-v1',
                JSON.stringify({ ok: 5, neg: -1, nan: NaN, str: 'nope' }),
            );
            expect(loadSessionMaterializedMaxSeqById()).toEqual({ ok: 5 });
        });
    });

    describe('last changes cursor', () => {
        it('returns an empty object when nothing is persisted', () => {
            expect(loadLastChangesCursorByAccountId()).toEqual({});
        });

        it('roundtrips last changes cursor', () => {
            saveLastChangesCursorByAccountId({ a1: 5, a2: 9 });
            expect(loadLastChangesCursorByAccountId()).toEqual({ a1: 5, a2: 9 });
        });

        it('filters out invalid persisted values', () => {
            store.set(
                'last-changes-cursor-by-account-id-v1',
                JSON.stringify({ ok: 5, neg: -1, nan: NaN, str: 'nope' }),
            );
            expect(loadLastChangesCursorByAccountId()).toEqual({ ok: 5 });
        });
    });

    describe('changes cursor (string)', () => {
        it('returns null when no account id is provided', () => {
            expect(loadChangesCursor()).toBeNull();
        });

        it('roundtrips cursor per account id', () => {
            const scope = cursorScope();
            expect(loadChangesCursor(scope)).toBeNull();

            saveChangesCursor('123', scope);
            expect(loadChangesCursor(scope)).toBe('123');
        });

        it('salvages cursor from the legacy numeric map', () => {
            store.set('last-changes-cursor-by-account-id-v1', JSON.stringify({ a1: 7 }));
            expect(loadChangesCursor(cursorScope())).toBe('7');
        });

        it('clears the key when saving an empty cursor', () => {
            const scope = cursorScope();
            saveChangesCursor('9', scope);
            expect(loadChangesCursor(scope)).toBe('9');

            saveChangesCursor('', scope);
            expect(loadChangesCursor(scope)).toBeNull();
        });

        it('isolates cursor values by server scope when provided', () => {
            const serverA = cursorScope({ serverScope: 'server-a' });
            const serverB = cursorScope({ serverScope: 'server-b' });

            saveChangesCursor('11', serverA);
            expect(loadChangesCursor(serverA)).toBe('11');
            expect(loadChangesCursor(serverB)).toBeNull();

            saveChangesCursor('21', serverB);
            expect(loadChangesCursor(serverA)).toBe('11');
            expect(loadChangesCursor(serverB)).toBe('21');
        });

        it('does not read unscoped cursor when explicit server scope is requested', () => {
            const accountOnly = cursorScope();
            const serverA = cursorScope({ serverScope: 'server-a' });

            saveChangesCursor('77', accountOnly);
            expect(loadChangesCursor(serverA)).toBeNull();
            expect(loadChangesCursor(accountOnly)).toBe('77');
        });

        it('isolates cursor values by server scope and sync instance id', () => {
            const tabA = cursorScope({ serverScope: 'server-a', instanceId: 'tab-a' });
            const tabB = cursorScope({ serverScope: 'server-a', instanceId: 'tab-b' });
            const serverBTabA = cursorScope({ serverScope: 'server-b', instanceId: 'tab-a' });

            saveChangesCursor('11', { ...tabA, nowMs: 100 });
            saveChangesCursor('21', { ...tabB, nowMs: 200 });

            expect(loadChangesCursor(tabA)).toBe('11');
            expect(loadChangesCursor(tabB)).toBe('21');
            expect(loadChangesCursor(serverBTabA)).toBeNull();
        });

        it('uses the explicit account id instead of a stale persisted profile id', () => {
            store.set('profile', JSON.stringify({ id: 'account-a', timestamp: 0, firstName: null, lastName: null, avatar: null }));
            const accountBScope = {
                serverScope: 'server-a',
                accountId: 'account-b',
                instanceId: 'tab-a',
                nowMs: 100,
            };
            const accountAScope = {
                serverScope: 'server-a',
                accountId: 'account-a',
                instanceId: 'tab-a',
            };

            saveChangesCursor('account-b-cursor', accountBScope);

            expect(loadChangesCursor(accountBScope)).toBe('account-b-cursor');
            expect(loadChangesCursor(accountAScope)).toBeNull();
        });

        it('uses the explicit account id even when no profile is persisted', () => {
            const scope = {
                serverScope: 'server-a',
                accountId: 'account-b',
                instanceId: 'tab-a',
                nowMs: 100,
            };

            saveChangesCursor('account-b-cursor', scope);

            expect(loadChangesCursor(scope)).toBe('account-b-cursor');
        });

        it('uses the authenticated cursor account id for direct-session tail cursors', () => {
            store.set('profile', JSON.stringify({ id: 'account-a', timestamp: 0, firstName: null, lastName: null, avatar: null }));
            const accountBScope = {
                serverScope: 'server-a',
                accountId: 'account-b',
                instanceId: 'tab-a',
            };
            const accountAScope = {
                serverScope: 'server-a',
                accountId: 'account-a',
                instanceId: 'tab-a',
            };
            const validCursor = 'happier_external_cursor_v1:dGFpbC1i';

            saveExternalSessionTailCursor('session-1', validCursor, accountBScope);

            expect(loadExternalSessionTailCursor('session-1', accountBScope)).toBe(validCursor);
            expect(loadExternalSessionTailCursor('session-1', accountAScope)).toBeNull();
        });

        it('deletes malformed and oversized persisted direct-session tail cursors', () => {
            const scope = {
                serverScope: 'server-a',
                accountId: 'account-a',
                instanceId: 'tab-a',
            };
            const key = 'direct-session-tail-cursor-v1:server-a:account-a:session-1:tab-a';

            store.set(key, 'source-native-cursor');
            expect(loadExternalSessionTailCursor('session-1', scope)).toBeNull();
            expect(store.has(key)).toBe(false);

            store.set(key, `happier_external_cursor_v1:${'a'.repeat(4_096)}`);
            expect(loadExternalSessionTailCursor('session-1', scope)).toBeNull();
            expect(store.has(key)).toBe(false);
        });

        it('uses legacy server-scoped cursor only as an instance bootstrap fallback', () => {
            const serverA = cursorScope({ serverScope: 'server-a' });
            const tabA = cursorScope({ serverScope: 'server-a', instanceId: 'tab-a' });

            saveChangesCursor('7', serverA);
            expect(loadChangesCursor(tabA)).toBe('7');

            saveChangesCursor('12', { ...tabA, nowMs: 100 });

            expect(loadChangesCursor(tabA)).toBe('12');
            expect(loadChangesCursor(serverA)).toBe('7');
        });

        it('prunes stale instance-scoped cursors by last write time only', () => {
            const serverA = cursorScope({ serverScope: 'server-a' });
            const oldTab = cursorScope({ serverScope: 'server-a', instanceId: 'tab-old' });
            const freshTab = cursorScope({ serverScope: 'server-a', instanceId: 'tab-fresh' });
            saveChangesCursor('old-tab', { ...oldTab, nowMs: 1_000 });
            saveChangesCursor('fresh-tab', { ...freshTab, nowMs: 10_000 });
            saveChangesCursor('legacy', serverA);

            const pruned = pruneStaleInstanceChangesCursors({
                nowMs: 10_000,
                retentionMs: 5_000,
            });

            expect(pruned).toBe(1);
            expect(loadChangesCursor(oldTab)).toBe('legacy');
            expect(loadChangesCursor(freshTab)).toBe('fresh-tab');
            expect(loadChangesCursor(serverA)).toBe('legacy');
        });
    });

    describe('pending settings', () => {
        it('returns empty object when nothing is persisted', () => {
            expect(loadPendingSettings()).toEqual({});
        });

        it('does not materialize schema defaults when persisted pending is {}', () => {
            // Historically, parsing pending via SettingsSchema.partial().parse({}) would
            // synthesize defaults (secrets, dismissedCLIWarnings, etc) once defaults were
            // added to the schema. Pending must remain delta-only.
            store.set('pending-settings', JSON.stringify({}));
            expect(loadPendingSettings()).toEqual({});
        });

        it('does not synthesize local-neural execution defaults inside pending voice deltas', () => {
            store.set('pending-settings', JSON.stringify({
                voice: {
                    providers: {
                        local_direct: { schemaVersion: 1, config: {
                            tts: {
                                provider: 'local_neural',
                                localNeural: {
                                    model: 'kokoro',
                                    assetId: 'kokoro-82m-v1.0-onnx-q8-wasm',
                                },
                            },
                            stt: {
                                provider: 'local_neural',
                                localNeural: {
                                    assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17',
                                },
                            },
                        } },
                    },
                },
            }));

            const pending = loadPendingSettings() as any;
            const config = pending.voice?.providers?.local_direct?.config;
            expect(config?.tts?.localNeural?.execution).toBeUndefined();
            expect(config?.stt?.localNeural?.execution).toBeUndefined();
            expect(JSON.stringify(pending.voice)).not.toContain('"adapters"');
        });

        it('returns empty object when pending-settings JSON is invalid', () => {
            const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
            store.set('pending-settings', '{ this is not json');
            expect(loadPendingSettings()).toEqual({});
            spy.mockRestore();
        });

        it('returns empty object when persisted pending is not an object', () => {
            store.set('pending-settings', JSON.stringify(null));
            expect(loadPendingSettings()).toEqual({});

            store.set('pending-settings', JSON.stringify('oops'));
            expect(loadPendingSettings()).toEqual({});

            store.set('pending-settings', JSON.stringify(123));
            expect(loadPendingSettings()).toEqual({});

            store.set('pending-settings', JSON.stringify([1, 2, 3]));
            expect(loadPendingSettings()).toEqual({});
        });

        it('drops unknown keys from pending', () => {
            store.set('pending-settings', JSON.stringify({ unknownFutureKey: 1, analyticsOptOut: true }));
            expect(loadPendingSettings()).toEqual({ analyticsOptOut: true });
        });

        it('drops invalid known keys from pending (type mismatch)', () => {
            store.set('pending-settings', JSON.stringify({ viewInline: 'nope', analyticsOptOut: 123 }));
            expect(loadPendingSettings()).toEqual({});
        });

        it('salvages voice pending delta even when nested fields are invalid (preserves BYO apiKey)', () => {
            store.set('pending-settings', JSON.stringify({
                voice: {
                    providerId: 'realtime_elevenlabs',
                    // Invalid nested type that would fail strict VoiceSettingsSchema parsing.
                    privacy: { recentMessagesCount: 'nope' },
                    providers: {
                        realtime_elevenlabs: { schemaVersion: 2, config: {
                            billingMode: 'byo',
                            byo: {
                                agentId: 'agent_1',
                                apiKey: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'abc' } },
                            },
                        } },
                    },
                },
            }));

            const pending = loadPendingSettings() as any;
            expect(Object.keys(pending).sort()).toEqual(['voice']);
            const realtimeConfig = pending.voice?.providers?.['happier.voice.elevenlabs/realtime-elevenlabs']?.config;
            expect(realtimeConfig?.byo?.agentId).toBe('agent_1');
            expect(realtimeConfig?.byo?.apiKey).toEqual(
                { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'abc' } },
            );
            expect(JSON.stringify(pending.voice)).not.toContain('"adapters"');
        });

        it('keeps valid secrets delta and does not inject other defaults', () => {
            store.set('pending-settings', JSON.stringify({
                secrets: [{
                    id: 'k1',
                    name: 'Test',
                    kind: 'apiKey',
                    encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'abc' } },
                    createdAt: 1,
                    updatedAt: 1,
                }],
            }));
            const pending = loadPendingSettings() as any;
            expect(Object.keys(pending).sort()).toEqual(['secrets']);
            expect(pending.secrets).toHaveLength(1);
            expect(pending.secrets[0].id).toBe('k1');
        });

        it('drops invalid secrets delta (missing value) and does not inject defaults', () => {
            store.set('pending-settings', JSON.stringify({
                secrets: [{ id: 'k1', name: 'Missing value', encryptedValue: { _isSecretValue: true } }],
            }));
            expect(loadPendingSettings()).toEqual({});
        });

        it('rejects an entire secrets mutation with a malformed sibling while preserving other pending settings', () => {
            store.set('pending-settings', JSON.stringify({
                analyticsOptOut: true,
                secrets: [{
                    id: 'valid-secret', name: 'Valid', kind: 'apiKey',
                    encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'abc' } },
                    createdAt: 1, updatedAt: 1,
                }, { id: 'invalid-secret', name: 'Missing value' }],
            }));
            expect(loadPendingSettings()).toEqual({ analyticsOptOut: true });

            store.set('pending-settings', JSON.stringify({ secrets: [] }));
            expect(loadPendingSettings()).toEqual({ secrets: [] });
        });

        it('deletes pending-settings key when saving empty object', () => {
            savePendingSettings({ someUnknownKey: 1 } as any);
            expect(store.get('pending-settings')).toBeTruthy();
            savePendingSettings({});
            expect(store.get('pending-settings')).toBeUndefined();
        });
    });

    describe('markdown rich editor settings (UI registry)', () => {
        it('exposes the three markdown rich editor settings at their registered defaults', () => {
            // settingsParse() is the effective-load path: it applies registry
            // defaults for keys absent from the stored blob (loadSettings() returns
            // the raw stored blob, not defaults-applied).
            const settings = settingsParse({}) as any;
            expect(settings.markdownDefaultEditMode).toBe('rich');
            expect(settings.filesMarkdownRichEditorMaxBytes).toBe(256_000);
            expect(settings.filesMarkdownRichEditorHtmlRoundTripMaxBytes).toBe(50_000);
        });

        it('exposes the same defaults via settingsDefaults', () => {
            expect((settingsDefaults as any).markdownDefaultEditMode).toBe('rich');
            expect((settingsDefaults as any).filesMarkdownRichEditorMaxBytes).toBe(256_000);
            expect((settingsDefaults as any).filesMarkdownRichEditorHtmlRoundTripMaxBytes).toBe(50_000);
        });

        it('keeps an empty pending delta empty without synthesizing the new settings (no .default() on the schema)', () => {
            store.set('pending-settings', JSON.stringify({}));
            const pending = loadPendingSettings() as any;
            expect(pending).toEqual({});
            expect(pending.markdownDefaultEditMode).toBeUndefined();
            expect(pending.filesMarkdownRichEditorMaxBytes).toBeUndefined();
            expect(pending.filesMarkdownRichEditorHtmlRoundTripMaxBytes).toBeUndefined();
        });

        it('parses a single markdown setting in pending without injecting the other two as defaults', () => {
            store.set('pending-settings', JSON.stringify({ markdownDefaultEditMode: 'raw' }));
            const pending = loadPendingSettings() as any;
            expect(pending).toEqual({ markdownDefaultEditMode: 'raw' });
            expect(Object.keys(pending)).toEqual(['markdownDefaultEditMode']);
        });

        it('drops an invalid markdown edit mode from pending', () => {
            store.set('pending-settings', JSON.stringify({ markdownDefaultEditMode: 'fancy' }));
            expect(loadPendingSettings()).toEqual({});
        });
    });


    describe('session action drafts', () => {
        it('returns an empty object when nothing is persisted', () => {
            expect(loadSessionActionDrafts(sessionLocalScopeA)).toEqual({});
        });

        it('decodes canonical addressed drafts and drops invalid entries', () => {

            // Inject invalid session id and invalid draft shape alongside the valid one.
            store.set('session-action-drafts-v1:scope:v2:8:server-a9:account-a', JSON.stringify({
                '["server-a","s1"]': [
                    {
                        id: 'd1',
                        address: { serverId: 'server-a', sessionId: 's1' },
                        accountId: 'account-a',
                        actionId: 'review.start',
                        createdAt: 1,
                        status: 'editing',
                        input: { a: 1 },
                        error: null,
                    },
                    { id: '', sessionId: 's1' },
                ],
                '   ': [{ id: 'x', address: { serverId: 'server-a', sessionId: 'x' }, accountId: 'account-a', actionId: 'a', createdAt: 1, status: 'editing', input: {} }],
            }));

            expect(loadSessionActionDrafts(sessionLocalScopeA)).toEqual({
                '["server-a","s1"]': [{
                    id: 'd1',
                    address: { serverId: 'server-a', sessionId: 's1' },
                    accountId: 'account-a',
                    actionId: 'review.start',
                    createdAt: 1,
                    status: 'editing',
                    input: { a: 1 },
                    error: null,
                }],
            });
        });

        it('migrates a legacy bare-session map only inside its exact scoped Home partition', () => {
            store.set('session-action-drafts-v1:scope:v2:8:server-a9:account-a', JSON.stringify({
                s1: [{ id: 'd1', sessionId: 's1', actionId: 'review.start', createdAt: 1, status: 'editing', input: {}, error: null }],
            }));

            expect(loadSessionActionDrafts(sessionLocalScopeA)).toEqual({
                '["server-a","s1"]': [{
                    id: 'd1',
                    address: { serverId: 'server-a', sessionId: 's1' },
                    accountId: 'account-a',
                    actionId: 'review.start',
                    createdAt: 1,
                    status: 'editing',
                    input: {},
                    error: null,
                }],
            });
        });

        it('retains ambiguous unscoped legacy drafts without guessing a Home', () => {
            const legacy = JSON.stringify({
                s1: [{ id: 'd1', sessionId: 's1', actionId: 'review.start', createdAt: 1, status: 'editing', input: {}, error: null }],
            });
            store.set('session-action-drafts-v1', legacy);

            prepareSessionLocalStateScopeForActivation(sessionLocalScopeA);

            expect(loadSessionActionDrafts(sessionLocalScopeA)).toEqual({});
            expect(store.get('session-action-drafts-v1')).toBe(legacy);
        });
    });

    describe('workspace review comment drafts', () => {
        it('roundtrips persisted drafts and drops invalid entries', () => {
            saveWorkspaceReviewCommentsDrafts({
                'srv1:m1:/repo': [{
                    id: 'c1',
                    filePath: 'src/a.ts',
                    source: 'file',
                    anchor: { kind: 'fileLine', startLine: 1 },
                    snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                    body: 'nit',
                    createdAt: 1,
                }],
            });

            store.set('workspace-review-comments-draft-v1', JSON.stringify({
                'srv1:m1:/repo': [
                    {
                        id: 'c1',
                        filePath: 'src/a.ts',
                        source: 'file',
                        anchor: { kind: 'fileLine', startLine: 1 },
                        snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                        body: 'nit',
                        createdAt: 1,
                    },
                    { id: '', filePath: 'src/a.ts' },
                ],
                '   ': [{ id: 'x', filePath: 'src/a.ts', source: 'file', anchor: { kind: 'fileLine', startLine: 1 }, snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] }, body: 'nit', createdAt: 1 }],
            }));

            expect(loadWorkspaceReviewCommentsDrafts()).toEqual({
                'srv1:m1:/repo': [{
                    id: 'c1',
                    filePath: 'src/a.ts',
                    source: 'file',
                    anchor: { kind: 'fileLine', startLine: 1 },
                    snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                    body: 'nit',
                    createdAt: 1,
                }],
            });
        });

        it('deletes the persisted key when saving an empty map', () => {
            saveWorkspaceReviewCommentsDrafts({
                'srv1:m1:/repo': [{
                    id: 'c1',
                    filePath: 'src/a.ts',
                    source: 'file',
                    anchor: { kind: 'fileLine', startLine: 1 },
                    snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                    body: 'nit',
                    createdAt: 1,
                }],
            });
            expect(store.get('workspace-review-comments-draft-v1')).toBeTruthy();

            saveWorkspaceReviewCommentsDrafts({});
            expect(store.get('workspace-review-comments-draft-v1')).toBeUndefined();
            expect(loadWorkspaceReviewCommentsDrafts()).toEqual({});
        });
    });

    describe('new session draft', () => {
        const managedReceipt = {
            launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1,
                name: 'Reviewed guest', choices: { cores: 2 } },
            controller: { machineId: 'controller-a', installationId: 'installation-a' },
            optionStatus: 'current',
            billing: { location: 'local', stoppedBilling: 'not-billed' },
            prerequisites: [],
            retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
            preset: { id: 'preset-a', revision: 7, name: 'Reviewed preset' },
        } satisfies ManagedConfigurationFactsV1;
        const ordinaryDraft = {
            input: 'Keep this reviewed request', selectedMachineId: null, selectedPath: null,
            selectedProfileId: null, selectedSecretId: null, agentType: 'codex' as const,
            permissionMode: 'default' as const, acpSessionModeId: null, updatedAt: 42,
        };
        it('reopens a retained Crew draft with its deliberate Keep running as a Bot choice', () => {
            const authoredAgentChoice = { kind: 'crew', crewId: 'release' };
            store.set('new-session-draft-v1', JSON.stringify({
                ...ordinaryDraft, authoredAgentChoice, keepRunningAsBot: true,
            }));
            expect(loadNewSessionDraft()).toMatchObject({ authoredAgentChoice, keepRunningAsBot: true });
        });

        it('retains an inherited Agent and qualified Project without promoting legacy Agent fallback', () => {
            const projectContext = { projectRef: { serverId: 'home-a', projectKey: 'project-a' } };
            saveNewSessionDraft({ ...ordinaryDraft, agentTarget: null, projectContext });
            expect(loadNewSessionDraft()).toMatchObject({ agentTarget: null, projectContext });
            expect(loadNewSessionDraft()).not.toHaveProperty('backendTarget');
        });

        it('restores both capability kinds and folds the predecessor MCP-only stored draft', () => {
            const mcp = { v: 1, managedServersEnabled: false, forceIncludeServerIds: ['server-a'], forceExcludeServerIds: [] };
            const skills = { v: 1, forceIncludeSkillIds: ['skill-a'], forceExcludeSkillIds: [], excludeNativeSkillNames: ['native-a'] };
            // Provenance: ../0.2 at cd2bb4d853, persistence.ts NewSessionDraft.mcpSelection.
            store.set('new-session-draft-v1', JSON.stringify({ ...ordinaryDraft, mcpSelection: mcp }));
            expect(loadNewSessionDraft()).toMatchObject({ capabilitySelection: { mcp } });
            store.set('new-session-draft-v1', JSON.stringify({ ...ordinaryDraft, capabilitySelection: { mcp, skills, retired: true } }));
            expect(loadNewSessionDraft()).toMatchObject({ capabilitySelection: { mcp, skills } });
            expect(loadNewSessionDraft()).not.toHaveProperty('mcpSelection');
            store.set('new-session-draft-v1', JSON.stringify({ ...ordinaryDraft, capabilitySelection: { skills: { forceIncludeSkillIds: false } }, mcpSelection: mcp }));
            expect(loadNewSessionDraft()).toBeNull();
        });

        it('restores nested new-session selections with retired stored fields', () => {
            const executionTarget = { kind: 'machine', target: { serverId: 'server-a', machineId: 'machine-a' } };
            const modelSelection = { v: 1, updatedAt: 42, ref: {
                agentTargetKey: resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'codex' }),
                providerConnectionId: null, modelId: 'gpt-5',
            } };
            store.set('new-session-draft-v1', JSON.stringify({ ...ordinaryDraft,
                executionTarget: { ...executionTarget, retired: true, target: { ...executionTarget.target, retired: true } },
                organizationPlacement: { folderId: null, tagIds: [], retired: true },
                modelSelection: { ...modelSelection, retired: true, ref: { ...modelSelection.ref, retired: true } },
            }));
            expect(loadNewSessionDraft()).toMatchObject({ executionTarget, modelSelection,
                organizationPlacement: { folderId: null, tagIds: [] } });
        });

        it.each([
            { kind: 'preset' as const, homeId: 'home-a', id: 'preset-a', revision: 7 },
            { kind: 'one-off' as const, homeId: 'home-a', launch: managedReceipt.launch,
                controller: managedReceipt.controller, retention: managedReceipt.retention,
                wakeOnAcceptedMessage: managedReceipt.wakeOnAcceptedMessage },
        ])('roundtrips the exact reviewed $kind managed selection in its account-scoped draft', (selection) => {
            const managedMachineSelection = { selection, receipt: managedReceipt, archiveEffect: 'stop' as const };
            const managedMachineAcquisition = { requestId: 'reviewed-request', selection, managedId: 'paid-resource' };
            saveNewSessionDraft({ ...ordinaryDraft, managedMachineSelection, managedMachineAcquisition }, sessionLocalScopeA);

            expect(loadNewSessionDraft(sessionLocalScopeA)).toMatchObject({
                input: ordinaryDraft.input, managedMachineSelection, managedMachineAcquisition,
            });
            expect(loadNewSessionDraft(sessionLocalScopeB)).toBeNull();
            clearNewSessionDraft(sessionLocalScopeA);
            expect(loadNewSessionDraft(sessionLocalScopeA)).toBeNull();
        });

        it('normalizes stored managed extras and rewrites only the canonical reviewed selection and receipt', () => {
            const managedMachineSelection = {
                selection: { kind: 'preset' as const, homeId: 'home-a', id: 'preset-a', revision: 7 },
                receipt: managedReceipt, archiveEffect: 'keep' as const,
            };
            const managedMachineAcquisition = {
                requestId: 'reviewed-request', selection: managedMachineSelection.selection, managedId: 'paid-resource',
            };
            store.set('new-session-draft-v1', JSON.stringify({ ...ordinaryDraft,
                managedMachineSelection: { ...managedMachineSelection, future: true,
                    selection: { ...managedMachineSelection.selection, future: true },
                    receipt: { ...managedReceipt, future: true,
                        controller: { ...managedReceipt.controller, future: true },
                        launch: { ...managedReceipt.launch, provider: { ...managedReceipt.launch.provider, future: true } },
                        billing: { ...managedReceipt.billing, future: true },
                        preset: { ...managedReceipt.preset, future: true } },
                },
                managedMachineAcquisition: { ...managedMachineAcquisition, future: true,
                    selection: { ...managedMachineAcquisition.selection, future: true } },
            }));

            const reopened = loadNewSessionDraft();
            expect(reopened).toMatchObject({ managedMachineSelection, managedMachineAcquisition });
            if (!reopened) throw new Error('Expected the reviewed managed draft');
            saveNewSessionDraft(reopened);
            expect(JSON.parse(store.get('new-session-draft-v1')!).managedMachineSelection).toEqual(managedMachineSelection);
            expect(JSON.parse(store.get('new-session-draft-v1')!).managedMachineAcquisition).toEqual(managedMachineAcquisition);
        });

        it('drops malformed managed identities without losing ordinary draft content and preserves explicit clearing', () => {
            store.set('new-session-draft-v1', JSON.stringify({ ...ordinaryDraft,
                managedMachineSelection: { selection: { kind: 'preset', homeId: 'home-a', id: 'preset-a', revision: -1 },
                    receipt: managedReceipt, archiveEffect: 'keep' },
                managedMachineAcquisition: { requestId: '', selection: { kind: 'preset', homeId: 'home-a', id: 'preset-a', revision: 7 } },
            }));
            const reopened = loadNewSessionDraft();
            expect(reopened?.input).toBe(ordinaryDraft.input);
            expect(reopened).not.toHaveProperty('managedMachineSelection');
            expect(reopened).not.toHaveProperty('managedMachineAcquisition');

            saveNewSessionDraft({ ...ordinaryDraft, managedMachineSelection: null, managedMachineAcquisition: null });
            expect(loadNewSessionDraft()).toMatchObject({ managedMachineSelection: null, managedMachineAcquisition: null });

            // The inspected 0.2 writer has no managed selection field.
            store.set('new-session-draft-v1', JSON.stringify(ordinaryDraft));
            expect(loadNewSessionDraft()).toMatchObject({ input: ordinaryDraft.input, selectedMachineId: null });
            expect(loadNewSessionDraft()).not.toHaveProperty('managedMachineSelection');
        });

        it('rejects noncanonical managed writes before replacing the retained draft', () => {
            saveNewSessionDraft(ordinaryDraft);
            const original = store.get('new-session-draft-v1');
            const malformed = { ...ordinaryDraft, managedMachineSelection: {
                selection: { kind: 'preset' as const, homeId: 'home-a', id: 'preset-a', revision: 7 },
                receipt: managedReceipt, archiveEffect: 'keep' as const, foreign: true,
            } };
            expect(() => saveNewSessionDraft(malformed)).toThrow();
            expect(store.get('new-session-draft-v1')).toBe(original);
            const malformedAcquisition = { ...ordinaryDraft, managedMachineAcquisition: {
                requestId: 'reviewed-request', selection: malformed.managedMachineSelection.selection, foreign: true,
            } };
            expect(() => saveNewSessionDraft(malformedAcquisition)).toThrow();
            expect(store.get('new-session-draft-v1')).toBe(original);
        });

        it('normalizes stored origin extras and writes the original destination after launch target edits', () => {
            const authoringOrigin = { kind: 'project', accountId: 'account-a', page: 'scripts',
                workspace: { serverId: 'server-a', workspaceId: 'workspace-a', machineId: 'machine-a', rootPath: '/original' } };
            store.set('new-session-draft-v1', JSON.stringify({
                input: 'Set up this checkout', selectedMachineId: 'machine-a', selectedPath: '/original',
                selectedProfileId: null, selectedSecretId: null, agentType: 'codex', permissionMode: 'default',
                modelMode: 'default', acpSessionModeId: null, updatedAt: 42,
                authoringOrigin: { ...authoringOrigin, future: true, workspace: { ...authoringOrigin.workspace, future: true } },
            }));
            const reopened = loadNewSessionDraft();
            expect(reopened?.authoringOrigin).toEqual(authoringOrigin);
            if (!reopened) throw new Error('Expected an ordinary draft with stored origin');
            saveNewSessionDraft({ ...reopened, selectedMachineId: 'machine-b', selectedPath: '/edited' });
            expect(loadNewSessionDraft()).toMatchObject({ selectedMachineId: 'machine-b', selectedPath: '/edited', authoringOrigin });
            expect(JSON.parse(store.get('new-session-draft-v1')!).authoringOrigin).toEqual(authoringOrigin);
        });

        it('roundtrips contentless plugin composer attachments in the account-scoped new-session draft', () => {
            saveNewSessionDraft({
                input: 'Review issue 42',
                selectedMachineId: 'machine-a',
                selectedPath: '/repo-a',
                selectedProfileId: null,
                selectedSecretId: null,
                agentType: 'claude',
                permissionMode: 'default',
                acpSessionModeId: null,
                composerAttachments: [{
                    v: 1,
                    instanceId: 'issue-42',
                    attachment: { pluginId: 'acme.issues', localId: 'issue' },
                    key: '42',
                    value: { issueId: 42 },
                    presentation: { label: 'Issue #42', typeLabel: 'Issue' },
                }],
                updatedAt: 42,
            }, sessionLocalScopeA);

            expect(loadNewSessionDraft(sessionLocalScopeA)?.composerAttachments).toEqual([{
                v: 1,
                instanceId: 'issue-42',
                attachment: { pluginId: 'acme.issues', localId: 'issue' },
                key: '42',
                value: { issueId: 42 },
                presentation: { label: 'Issue #42', typeLabel: 'Issue' },
            }]);
            expect(loadNewSessionDraft(sessionLocalScopeB)).toBeNull();

            clearNewSessionDraft(sessionLocalScopeA);
            expect(loadNewSessionDraft(sessionLocalScopeA)).toBeNull();
        });

        it('restores a released Gemini draft with Automatic and keeps its prompt', () => {
            store.set('new-session-draft-v1', JSON.stringify({
                input: 'Continue the investigation',
                selectedMachineId: null,
                selectedPath: null,
                selectedProfileId: null,
                selectedSecretId: null,
                agentType: 'gemini',
                permissionMode: 'default',
                modelMode: 'auto',
                updatedAt: 42,
            }));

            expect(loadNewSessionDraft()).toMatchObject({ agentType: 'gemini', input: 'Continue the investigation' });
            expect(loadNewSessionDraft()?.modelSelection).toBeNull();
        });

        it('normalizes legacy modelMode to a target-bound selection and writes canonical-only drafts', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    selectedSecretId: null,
                    agentType: 'codex',
                    permissionMode: 'default',
                    modelMode: 'gpt-5.5',
                    updatedAt: 42,
                }),
            );

            const migrated = loadNewSessionDraft();
            expect(migrated?.modelSelection).toEqual({
                v: 1,
                updatedAt: 42,
                ref: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    providerConnectionId: null,
                    modelId: 'gpt-5.5',
                },
            });
            expect(migrated).not.toHaveProperty('modelMode');

            saveNewSessionDraft(migrated!);
            const stored = JSON.parse(store.get('new-session-draft-v1')!);
            expect(stored.modelSelection).toEqual(migrated?.modelSelection);
            expect(stored).not.toHaveProperty('modelMode');
        });

        it('migrates an Oh My Pi draft to structured durable identity without a flat alias', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: 'continue',
                    selectedMachineId: 'machine-1',
                    selectedPath: '/repo',
                    selectedProfileId: null,
                    selectedSecretId: null,
                    agentType: 'ohMyPi',
                    backendTarget: {
                        kind: 'builtInAgent',
                        agentId: 'ohMyPi',
                    },
                    permissionMode: 'default',
                    modelSelection: {
                        v: 1,
                        updatedAt: 42,
                        ref: {
                            agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
                            providerConnectionId: null,
                            modelId: 'anthropic/claude-sonnet-4-6',
                        },
                    },
                    acpSessionModeId: null,
                    updatedAt: 42,
                }),
            );

            const migrated = loadNewSessionDraft();
            expect(migrated).toMatchObject({
                agentType: 'ohMyPi',
                backendTarget: {
                    kind: 'backend',
                    backendId: 'ohMyPi',
                },
                modelSelection: {
                    ref: {
                        agentTargetKey: 'agent:happier.agent.ohmypi/ohmypi',
                    },
                },
            });

            saveNewSessionDraft(migrated!);
            const stored = JSON.parse(store.get('new-session-draft-v1')!);
            expect(stored).not.toHaveProperty('agentType');
            expect(stored.agentTarget).toEqual({
                kind: 'agent',
                identity: {
                    pluginId: 'happier.agent.ohmypi',
                    localId: 'ohmypi',
                },
            });
            expect(stored.modelSelection.ref.agentTargetKey).toBe(
                'agent:happier.agent.ohmypi/ohmypi',
            );
            expect(JSON.stringify(stored)).not.toContain('ohMyPi');
        });

        it('normalizes the legacy default sentinel to automatic selection', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'codex',
                    permissionMode: 'default',
                    modelMode: 'default',
                    updatedAt: 42,
                }),
            );

            expect(loadNewSessionDraft()?.modelSelection).toBeUndefined();
        });

        it('keeps the draft but drops a stored selection whose agent target does not match the draft target', () => {
            // A stale selection for another Agent must not be sent, and must not
            // cost the user the draft or raise an app error on load.
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: 'keep this draft',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'codex',
                    permissionMode: 'default',
                    modelSelection: {
                        v: 1,
                        updatedAt: 42,
                        ref: {
                            agentTargetKey: 'agent:happier.agent.claude/claude',
                            providerConnectionId: 'pc_01J00000000000000000000000',
                            modelId: 'claude-sonnet-4-6',
                        },
                    },
                    updatedAt: 42,
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.input).toBe('keep this draft');
            expect(draft?.modelSelection).toBeUndefined();
            expect(consoleError).not.toHaveBeenCalled();
            consoleError.mockRestore();
        });

        it('does not fall back to legacy modelMode when canonical selection is present but malformed', () => {
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: 'keep this draft fail-closed',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'codex',
                    permissionMode: 'default',
                    modelSelection: { v: 1, ref: { modelId: 'provider-model' } },
                    modelMode: 'gpt-5.5',
                    updatedAt: 42,
                }),
            );

            expect(loadNewSessionDraft()).toBeNull();
            expect(consoleError).toHaveBeenCalled();
            consoleError.mockRestore();
        });

        it('roundtrips acpSessionModeId when persisted', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    acpSessionModeId: 'plan',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect((draft as any)?.acpSessionModeId).toBe('plan');
        });

        it('roundtrips sessionConfigOptionOverrides when persisted', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    sessionConfigOptionOverrides: {
                        v: 1,
                        updatedAt: 123,
                        overrides: {
                            speed: {
                                updatedAt: 123,
                                value: 'fast',
                            },
                        },
                    },
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect((draft as any)?.sessionConfigOptionOverrides).toEqual({
                v: 1,
                updatedAt: 123,
                overrides: {
                    speed: {
                        updatedAt: 123,
                        value: 'fast',
                    },
                },
            });
        });

        it('roundtrips transcriptStorage when persisted', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    transcriptStorage: 'direct',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect((draft as any)?.transcriptStorage).toBe('direct');
        });

        it('preserves valid non-session modelMode values', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'adaptiveUsage',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.modelSelection?.ref).toEqual({
                agentTargetKey: 'agent:happier.agent.claude/claude',
                providerConnectionId: null,
                modelId: 'adaptiveUsage',
            });
        });

        it('preserves freeform model ids in the new session draft', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'claude-3-5-sonnet-latest',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.modelSelection?.ref).toEqual({
                agentTargetKey: 'agent:happier.agent.claude/claude',
                providerConnectionId: null,
                modelId: 'claude-3-5-sonnet-latest',
            });
        });

        it('roundtrips resumeSessionId when persisted', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    resumeSessionId: 'abc123',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.resumeSessionId).toBe('abc123');
        });

        it('roundtrips backendTarget when persisted', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'customAcp',
                    backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect((draft as any)?.backendTarget).toMatchObject({
                kind: 'backend',
                backendId: 'review-bot',
                configuredBackendId: 'review-bot',
            });
        });

        it('roundtrips a selected target server id when persisted', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    targetServerId: '  server-b  ',
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            expect(loadNewSessionDraft()?.targetServerId).toBe('server-b');
        });

        it('drops blank selected target server ids when hydrating drafts', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    targetServerId: '   ',
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            expect(loadNewSessionDraft()).not.toEqual(expect.objectContaining({
                targetServerId: expect.anything(),
            }));
        });

        it('roundtrips the machine-scoped Windows remote launch override when persisted', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: 'machine-1',
                    selectedPath: null,
                    selectedProfileId: null,
                    windowsRemoteSessionLaunchModeOverride: {
                        machineId: '  machine-1  ',
                        mode: 'console',
                    },
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            expect(loadNewSessionDraft()?.windowsRemoteSessionLaunchModeOverride).toEqual({
                machineId: 'machine-1',
                mode: 'console',
            });
        });

        it('drops invalid Windows remote launch overrides when hydrating drafts', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: 'machine-1',
                    selectedPath: null,
                    selectedProfileId: null,
                    windowsRemoteSessionLaunchModeOverride: {
                        machineId: 'machine-1',
                        mode: 'invalid',
                    },
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            expect(loadNewSessionDraft()).not.toEqual(expect.objectContaining({
                windowsRemoteSessionLaunchModeOverride: expect.anything(),
            }));
        });

        it('normalizes released codexBackendMode into runtimeDescriptorV1', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'codex',
                    permissionMode: 'default',
                    modelMode: 'default',
                    codexBackendMode: 'appServer',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.runtimeDescriptorV1).toMatchObject({
                agentId: 'codex',
                agent: { backendMode: 'appServer' },
            });
        });

        it('normalizes legacy codexBackendMode aliases and whitespace when hydrating drafts', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'codex',
                    permissionMode: 'default',
                    modelMode: 'default',
                    codexBackendMode: '  mcp_resume  ',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.runtimeDescriptorV1).toMatchObject({
                agentId: 'codex',
                agent: { backendMode: 'acp' },
            });
        });

        it('ignores the legacy sessionType field when hydrating a canonical draft', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.agentType).toBe('claude');
            expect((draft as any)?.sessionType).toBeUndefined();
        });

        it('migrates legacy auggieAllowIndexing into backend-target keyed new-session option state', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'auggie',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    auggieAllowIndexing: true,
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            const auggieTargetKey = resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'auggie' });
            expect((draft as any)?.backendNewSessionOptionStateByTargetKey?.[auggieTargetKey]?.allowIndexing).toBe(true);
        });

        it('preserves nested connected-service binding option state when hydrating legacy agent-keyed drafts', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'claude',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    agentNewSessionOptionStateByAgentId: {
                        claude: {
                            connectedServicesBindingsByServiceId: {
                                anthropic: { source: 'native' },
                                linear: {
                                    source: 'connected',
                                    selection: 'profile',
                                    profileId: 'profile-linear',
                                },
                            },
                        },
                    },
                    updatedAt: Date.now(),
                }),
            );

            const claudeTargetKey = resolveBackendTargetKeyV2({ kind: 'backend', backendId: 'claude' });
            expect((loadNewSessionDraft() as any)?.backendNewSessionOptionStateByTargetKey?.[claudeTargetKey]).toEqual({
                connectedServicesBindingsByServiceId: {
                    anthropic: { source: 'native' },
                    linear: {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'profile-linear',
                    },
                },
            });
        });

        it('clamps invalid permissionMode to default', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'gemini',
                    permissionMode: 'bogus',
                    modelMode: 'default',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.permissionMode).toBe('default');
        });

        it('clamps invalid modelMode to default', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'gemini',
                    permissionMode: 'default',
                    modelMode: '   ',
                    sessionType: 'simple',
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.modelSelection).toBeUndefined();
        });

        it('roundtrips automation draft when automation is enabled', () => {
            store.set(
                'new-session-draft-v1',
                JSON.stringify({
                    input: '',
                    selectedMachineId: null,
                    selectedPath: null,
                    selectedProfileId: null,
                    agentType: 'gemini',
                    permissionMode: 'default',
                    modelMode: 'default',
                    sessionType: 'simple',
                    automationDraft: {
                        pendingAutomationId: 'automation-nightly',
                        enabled: true,
                        name: 'Nightly',
                        description: 'sync',
                        triggers: [
                            {
                                clientId: 'nightly-schedule',
                                definition: {
                                    kind: 'schedule',
                                    enabled: true,
                                    schedule: {
                                        kind: 'interval',
                                        scheduleExpr: null,
                                        everyMs: 30 * 60_000,
                                        timezone: null,
                                    },
                                },
                            },
                            {
                                clientId: 'nightly-turn-completed',
                                definition: {
                                    kind: 'sessionLifecycle',
                                    enabled: false,
                                    sourceSessionId: 'session-1',
                                    events: ['parentTurnCompleted'],
                                    policy: { kind: 'currentTurn', sourceTurnId: 'turn-1' },
                                },
                            },
                        ],
                    },
                    updatedAt: Date.now(),
                }),
            );

            const draft = loadNewSessionDraft();
            expect(draft?.automationDraft?.enabled).toBe(true);
            expect(draft?.automationDraft?.name).toBe('Nightly');
            expect(draft?.automationDraft?.pendingAutomationId).toBe('automation-nightly');
            expect(draft?.automationDraft?.triggers.map((trigger) => trigger.clientId)).toEqual([
                'nightly-schedule',
                'nightly-turn-completed',
            ]);
            expect(draft?.automationDraft?.triggers[0]?.definition).toMatchObject({
                kind: 'schedule',
                enabled: true,
                schedule: { kind: 'interval', everyMs: 30 * 60_000 },
            });
            expect(draft?.automationDraft?.triggers[1]?.definition).toMatchObject({
                kind: 'sessionLifecycle',
                enabled: false,
                events: ['parentTurnCompleted'],
            });
        });

        it('isolates new session launch drafts by server account scope', () => {
            const draft = {
                input: 'launch for account A',
                selectedMachineId: 'machine-a',
                selectedPath: '/repo-a',
                selectedProfileId: 'profile-a',
                selectedSecretId: 'secret-a',
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueEncByProfileIdByEnvVarName: {},
                agentType: 'claude',
                permissionMode: 'default',
                modelMode: 'default',
                acpSessionModeId: null,
                resumeSessionId: 'resume-a',
                updatedAt: Date.now(),
            } satisfies NonNullable<ReturnType<typeof loadNewSessionDraft>>;

            saveNewSessionDraft(draft, sessionLocalScopeA);

            expect(loadNewSessionDraft(sessionLocalScopeA)).toEqual(expect.objectContaining({
                input: 'launch for account A',
                selectedMachineId: 'machine-a',
                selectedProfileId: 'profile-a',
                selectedSecretId: 'secret-a',
                resumeSessionId: 'resume-a',
            }));
            expect(loadNewSessionDraft(sessionLocalScopeB)).toBeNull();
            expect(loadNewSessionDraft()).toBeNull();

            clearNewSessionDraft(sessionLocalScopeA);
            expect(loadNewSessionDraft(sessionLocalScopeA)).toBeNull();
        });

        it('moves a legacy new session launch draft into the active scope for repository migration', () => {
            const legacyDraft = {
                input: 'legacy launch must not cross accounts',
                selectedMachineId: 'legacy-machine',
                selectedPath: '/legacy-repo',
                selectedProfileId: 'legacy-profile',
                selectedSecretId: 'legacy-secret',
                selectedSecretIdByProfileIdByEnvVarName: {},
                sessionOnlySecretValueEncByProfileIdByEnvVarName: {},
                agentType: 'claude',
                permissionMode: 'default',
                modelMode: 'default',
                acpSessionModeId: null,
                updatedAt: Date.now(),
            } satisfies NonNullable<ReturnType<typeof loadNewSessionDraft>>;

            saveNewSessionDraft(legacyDraft);
            const legacyStructuredDraftValues = JSON.stringify({
                'session-a': {
                    'routing.recipient': { v: 1, updatedAt: 1, value: null },
                },
            });
            store.set(sessionDraftValuesStorageKey(), legacyStructuredDraftValues);

            prepareSessionLocalStateScopeForActivation(sessionLocalScopeB);

            const { modelMode: _legacyModelMode, ...canonicalLegacyDraft } = legacyDraft;
            expect(loadNewSessionDraft()).toBeNull();
            expect(loadNewSessionDraft(sessionLocalScopeB)).toMatchObject({
                ...canonicalLegacyDraft,
                selectedSecretIdByProfileIdByEnvVarName: null,
                sessionOnlySecretValueEncByProfileIdByEnvVarName: null,
            });
            expect(loadNewSessionDraft(sessionLocalScopeB)?.modelSelection).toBeUndefined();
            expect(loadNewSessionDraft(sessionLocalScopeB)).not.toHaveProperty('modelMode');
            expect(store.get(sessionDraftValuesStorageKey())).toBeUndefined();
            expect(store.get(sessionDraftValuesStorageKey(sessionLocalScopeB))).toBe(legacyStructuredDraftValues);
        });

        it('migrates legacy workspace review comment drafts during scope activation', () => {
            saveWorkspaceReviewCommentsDrafts({
                'server-a:machine-1:/repo-a': [{
                    id: 'c1',
                    filePath: 'src/a.ts',
                    source: 'file',
                    anchor: { kind: 'fileLine', startLine: 1 },
                    snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                    body: 'nit',
                    createdAt: 1,
                }],
            });

            prepareSessionLocalStateScopeForActivation(sessionLocalScopeB);

            expect(loadWorkspaceReviewCommentsDrafts()).toEqual({});
            expect(loadWorkspaceReviewCommentsDrafts(sessionLocalScopeB)).toEqual({
                'server-a:machine-1:/repo-a': [{
                    id: 'c1',
                    filePath: 'src/a.ts',
                    source: 'file',
                    anchor: { kind: 'fileLine', startLine: 1 },
                    snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                    body: 'nit',
                    createdAt: 1,
                }],
            });
        });

    });

    describe('session review comment drafts', () => {
        it('returns an empty object when nothing is persisted', () => {
            expect(loadSessionReviewCommentsDrafts()).toEqual({});
        });

        it('roundtrips persisted drafts', () => {
            saveSessionReviewCommentsDrafts({
                s1: [
                    {
                        id: 'c1',
                        filePath: 'src/a.ts',
                        source: 'file',
                        anchor: { kind: 'fileLine', startLine: 1 },
                        snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                        body: 'nit',
                        createdAt: 1,
                    },
                ],
            });
            expect(loadSessionReviewCommentsDrafts().s1).toHaveLength(1);
        });

        it('salvages valid drafts when persisted data contains invalid entries', () => {
            store.set('session-review-comments-draft-v1', JSON.stringify({
                s1: [
                    {
                        id: 'c1',
                        filePath: 'src/a.ts',
                        source: 'file',
                        anchor: { kind: 'fileLine', startLine: 1 },
                        snapshot: { selectedLines: ['x'], beforeContext: [], afterContext: [] },
                        body: 'nit',
                        createdAt: 1,
                    },
                    null,
                    { nope: true },
                ],
                bad: 'nope',
            }));
            const loaded = loadSessionReviewCommentsDrafts();
            expect(Object.keys(loaded)).toEqual(['s1']);
            expect(loaded.s1).toHaveLength(1);
            expect(loaded.s1[0].id).toBe('c1');
        });
    });
});
