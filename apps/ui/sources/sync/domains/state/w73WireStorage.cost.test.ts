import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageHarness = vi.hoisted(() => {
    const store = new Map<string, string>();
    let setCalls = 0;
    let setBytes = 0;
    let deleteCalls = 0;
    let getStringCalls = 0;
    const mockStorage = {
        set(key: string, value: string | number | boolean | ArrayBuffer) {
            setCalls += 1;
            const serialized = typeof value === 'string' ? value : String(value);
            setBytes += Buffer.byteLength(serialized, 'utf8');
            store.set(key, serialized);
        },
        getString(key: string) {
            getStringCalls += 1;
            return store.get(key);
        },
        delete(key: string) {
            deleteCalls += 1;
            store.delete(key);
        },
        getAllKeys() {
            return Array.from(store.keys());
        },
        clearAll() {
            store.clear();
        },
    };
    return {
        store,
        mockStorage,
        reset() {
            store.clear();
            setCalls = 0;
            setBytes = 0;
            deleteCalls = 0;
            getStringCalls = 0;
        },
        resetCounters() {
            setCalls = 0;
            setBytes = 0;
            deleteCalls = 0;
            getStringCalls = 0;
        },
        stats() {
            return { setCalls, setBytes, deleteCalls, getStringCalls };
        },
    };
});

vi.mock('./persistenceStorage', () => ({
    getPersistenceStorage: () => storageHarness.mockStorage,
    getPersistenceStorageId: () => 'test-default',
    getPersistenceStorageWebKey: (k: string) => k,
    usesVolatileBrowserStorage: () => true,
    isDemoRuntimeInstalled: () => false,
    subscribePersistenceStorageCleared: () => () => {},
    clearPersistenceStorage: () => storageHarness.mockStorage.clearAll(),
    publishPersistenceStorageCleared: () => {},
    clearEmbedMemoryStorage: () => {},
}));

import {
    loadSessionDrafts,
    saveSessionDrafts,
    saveSessionLastViewed,
    saveSessionModelModeUpdatedAts,
    saveSessionModelModes,
    saveSessionPermissionModeUpdatedAts,
    saveSessionPermissionModes,
    saveSessionReviewCommentsDrafts,
    saveWorkspaceReviewCommentsDrafts,
} from './sessionPersistence';
import {
    deletePersistedSessionViewport,
    readPersistedSessionViewport,
    upsertPersistedSessionViewport,
    type PersistedSessionViewportV1,
} from './sessionViewportPersistence';
import { loadAccountProfile, saveAccountProfile } from './accountProfilePersistence';
import { loadProfile, saveProfile } from './profilePersistence';
import { loadAuthoringMemoryProjection, saveAuthoringMemoryProjection } from './authoringMemoryPersistence';
import { loadRawSessionDraftValues, saveRawSessionDraftValues } from './sessionDraftValuesPersistence';
import {
    loadChangesCursor,
    loadSessionMaterializedMaxSeqById,
    saveChangesCursor,
    saveExternalSessionTailCursor,
    saveLastChangesCursorByAccountId,
    saveSessionMaterializedMaxSeqById,
} from './persistence';
import { profileDefaults } from '../profiles/profile';

describe('W73-NETWORK-WIRE-STORAGE-P2: UI MMKV persistence write-amplification cost contracts', () => {
    const scope = { serverId: 'srv-1', accountId: 'acct-1' } as const;

    beforeEach(() => {
        storageHarness.reset();
    });

    it('eliminates redundant MMKV writes across repeated unchanged sessionPersistence saves', () => {
        const drafts: Record<string, string> = {};
        const lastViewed: Record<string, number> = {};
        const permModes: Record<string, 'default'> = {};
        const permAts: Record<string, number> = {};
        const modelModes: Record<string, 'default'> = {};
        const modelAts: Record<string, number> = {};
        for (let i = 0; i < 40; i += 1) {
            const sid = `sess-${i}`;
            drafts[sid] = `Draft text for session ${i} `.repeat(4);
            lastViewed[sid] = 1_700_000_000_000 + i;
            permModes[sid] = 'default';
            permAts[sid] = 1_700_000_000_000 + i;
            modelModes[sid] = 'default';
            modelAts[sid] = 1_700_000_000_000 + i;
        }

        // First write populates storage
        saveSessionDrafts(drafts, scope);
        saveSessionLastViewed(lastViewed, scope);
        saveSessionPermissionModes(permModes, scope);
        saveSessionPermissionModeUpdatedAts(permAts, scope);
        saveSessionModelModes(modelModes, scope);
        saveSessionModelModeUpdatedAts(modelAts, scope);
        saveSessionReviewCommentsDrafts({}, scope);
        saveWorkspaceReviewCommentsDrafts({}, scope);
        storageHarness.resetCounters();

        // 15 identical repeats must issue 0 MMKV writes and 0 redundant deletes
        for (let iter = 0; iter < 15; iter += 1) {
            saveSessionDrafts(drafts, scope);
            saveSessionLastViewed(lastViewed, scope);
            saveSessionPermissionModes(permModes, scope);
            saveSessionPermissionModeUpdatedAts(permAts, scope);
            saveSessionModelModes(modelModes, scope);
            saveSessionModelModeUpdatedAts(modelAts, scope);
            saveSessionReviewCommentsDrafts({}, scope);
            saveWorkspaceReviewCommentsDrafts({}, scope);
        }
        expect(storageHarness.stats().setCalls).toBe(0);
        expect(storageHarness.stats().deleteCalls).toBe(0);

        // Genuine data change still writes and reads back faithfully
        const updatedDrafts = { ...drafts, 'sess-0': 'Updated draft!' };
        saveSessionDrafts(updatedDrafts, scope);
        expect(storageHarness.stats().setCalls).toBe(1);
        expect(loadSessionDrafts(scope)['sess-0']).toBe('Updated draft!');
    });

    it('eliminates redundant MMKV writes and steady-state deletes in sessionViewportPersistence', () => {
        const viewport: PersistedSessionViewportV1 = {
            isPinned: false,
            anchor: {
                kind: 'message',
                messageId: 'msg-123',
                seq: 42,
                itemId: 'item-123',
                itemOffsetPx: 16,
                capturedAtMs: 1_700_000_001_000,
            },
            offsetY: 120,
            lastUpdatedAt: 1_700_000_001_000,
        };
        upsertPersistedSessionViewport('sess-1', viewport, scope);
        storageHarness.resetCounters();

        for (let iter = 0; iter < 20; iter += 1) {
            upsertPersistedSessionViewport('sess-1', viewport, scope);
        }
        expect(storageHarness.stats().setCalls).toBe(0);

        // Genuine viewport update persists
        upsertPersistedSessionViewport('sess-1', { ...viewport, offsetY: 240, lastUpdatedAt: 1_700_000_002_000 }, scope);
        expect(storageHarness.stats().setCalls).toBe(1);
        expect(readPersistedSessionViewport('sess-1', scope)?.offsetY).toBe(240);

        // Delete once removes the record; 20 repeated live-tail deletes issue 0 deletes
        deletePersistedSessionViewport('sess-1', scope);
        expect(readPersistedSessionViewport('sess-1', scope)).toBeNull();
        storageHarness.resetCounters();
        for (let iter = 0; iter < 20; iter += 1) {
            deletePersistedSessionViewport('sess-1', scope);
        }
        expect(storageHarness.stats().deleteCalls).toBe(0);
    });

    it('eliminates redundant MMKV writes for accountProfile, profile, authoringMemory, draftValues, and cursors', () => {
        const profile = { ...profileDefaults, id: 'acct-1', username: 'alice' };
        const memory = {
            recentMachinePaths: [{ machineId: 'm-1', path: '/repo' }],
            lastUsedProfile: null,
            lastEngineSelectionsByScopeV1: {},
        };
        const draftValues = { 'sess-1': { fieldA: { v: 1, updatedAt: 1000, value: 'abc' } } };
        const maxSeq = { 'sess-1': 128 };
        const cursorScope = { accountId: 'acct-1', serverScope: 'srv-1' };

        saveAccountProfile(scope, profile);
        saveProfile(profile);
        saveAuthoringMemoryProjection(scope, memory);
        saveRawSessionDraftValues(draftValues, scope);
        saveSessionMaterializedMaxSeqById(maxSeq, scope);
        saveChangesCursor('9001', cursorScope);
        saveExternalSessionTailCursor('sess-1', 'cursor-v1', cursorScope);
        saveLastChangesCursorByAccountId({ 'acct-1': 9001 });
        storageHarness.resetCounters();

        for (let iter = 0; iter < 15; iter += 1) {
            saveAccountProfile(scope, profile);
            saveProfile(profile);
            saveAuthoringMemoryProjection(scope, memory);
            saveRawSessionDraftValues(draftValues, scope);
            saveSessionMaterializedMaxSeqById(maxSeq, scope);
            saveChangesCursor('9001', cursorScope);
            saveExternalSessionTailCursor('sess-1', 'cursor-v1', cursorScope);
            saveLastChangesCursorByAccountId({ 'acct-1': 9001 });
        }
        expect(storageHarness.stats().setCalls).toBe(0);
        expect(storageHarness.stats().deleteCalls).toBe(0);

        // Genuine changes still persist
        saveAccountProfile(scope, { ...profile, username: 'alice-2' });
        saveProfile({ ...profile, username: 'alice-2' });
        saveAuthoringMemoryProjection(scope, { ...memory, recentMachinePaths: [{ machineId: 'm-1', path: '/repo-2' }] });
        saveRawSessionDraftValues({ 'sess-1': { fieldA: { v: 1, updatedAt: 2000, value: 'def' } } }, scope);
        saveSessionMaterializedMaxSeqById({ 'sess-1': 129 }, scope);
        saveChangesCursor('9002', cursorScope);
        expect(storageHarness.stats().setCalls).toBe(6);
        expect(loadAccountProfile(scope).username).toBe('alice-2');
        expect(loadProfile().username).toBe('alice-2');
        expect(loadAuthoringMemoryProjection(scope)?.recentMachinePaths[0]?.path).toBe('/repo-2');
        expect(loadRawSessionDraftValues(scope)['sess-1']?.fieldA?.value).toBe('def');
        expect(loadSessionMaterializedMaxSeqById(scope)['sess-1']).toBe(129);
        expect(loadChangesCursor(cursorScope)).toBe('9002');
    });
});
