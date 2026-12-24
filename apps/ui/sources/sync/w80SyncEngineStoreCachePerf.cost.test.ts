import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

const { mmkvStore } = vi.hoisted(() => ({
    mmkvStore: new Map<string, string>(),
}));

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) { return mmkvStore.get(key); }
        set(key: string, value: string) { mmkvStore.set(key, value); }
        delete(key: string) { mmkvStore.delete(key); }
        clearAll() { mmkvStore.clear(); }
        getAllKeys() { return Array.from(mmkvStore.keys(), (k) => `mmkv.default\\${k}`); }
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

vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerHomeCarrier: () => null,
    subscribeActiveServer: () => () => {},
    getActiveServerSnapshot: () => ({ serverId: 'server_a', serverUrl: 'http://server.local', generation: 0 }),
}));

import { retainKeyedRows } from './domains/state/structuralSharing';
import { createArtifactsDomain, type ArtifactsDomain } from './store/domains/artifacts';
import { selectArtifactInventoryRows } from './store/domains/artifactInventoryIndex';
import { createSessionOrganizationDomain, type SessionOrganizationDomain } from './store/domains/sessionOrganization';
import { createMachinesDomain, type MachinesDomain } from './store/domains/machines';
import { saveAccountSettings } from './domains/state/accountSettingsPersistence';
import * as settingsModule from './domains/settings/settings';
import type { DecryptedArtifact } from './domains/artifacts/artifactTypes';
import type { StorageState } from './store/types';

afterEach(() => {
    vi.restoreAllMocks();
    mmkvStore.clear();
});

describe('W80 sync engine, store reconciliation & cache cost contracts', () => {
    it('4: sessionOrganization avoids speculative full-map Object.entries/clones on unchanged snapshots and scoped folder updates', () => {
        const store = createStore<SessionOrganizationDomain>((set, get) => createSessionOrganizationDomain({ set, get }));
        const count = 200;
        const snapshot: any = {
            schemaVersion: 1,
            version: 10,
            pins: Array.from({ length: count }, (_, i) => ({ sessionId: `s-${i}`, pinnedAt: 1000 + i })),
            attentionStandings: Array.from({ length: count }, (_, i) => ({ sessionId: `s-${i}`, standing: 'normal', updatedAt: 1000 + i })),
            sessionAppearances: Array.from({ length: count }, (_, i) => ({
                sessionId: `s-${i}`,
                display: { t: 'plain', v: { title: `S ${i}` } },
                updatedAt: 1000 + i,
            })),
            folders: Array.from({ length: count }, (_, i) => ({
                folderId: `f-${i}`,
                parentFolderId: null,
                display: { t: 'plain', v: { name: `Folder ${i}` } },
                createdAt: 1000 + i,
                updatedAt: 1000 + i,
            })),
            folderAssignments: Array.from({ length: count }, (_, i) => ({ sessionId: `s-${i}`, folderId: `f-${i}` })),
            tags: Array.from({ length: 50 }, (_, i) => ({
                tagId: `t-${i}`,
                display: { t: 'plain', v: { name: `Tag ${i}` } },
                createdAt: 1000 + i,
                updatedAt: 1000 + i,
            })),
            tagAssignments: Array.from({ length: count }, (_, i) => ({ sessionId: `s-${i}`, tagIds: [`t-${i % 50}`] })),
            labels: Array.from({ length: 50 }, (_, i) => ({
                labelKind: 'folder',
                scopeKey: `f-${i}`,
                display: { t: 'plain', v: { name: `L ${i}` } },
                updatedAt: 1000 + i,
            })),
            orderEntries: Array.from({ length: 50 }, (_, i) => ({
                scopeKind: 'root',
                scopeKey: 'all',
                targetKind: 'session',
                targetId: `s-${i}`,
                sortKey: `${i}`,
                updatedAt: 1000 + i,
            })),
        };

        store.getState().applySessionOrganizationSnapshot('server_a', snapshot, {
            includeAllFolderAssignments: true,
            includeAllTagAssignments: true,
            includeSessionAppearances: true,
        });

        const beforeState = store.getState();
        const entriesSpy = vi.spyOn(Object, 'entries');
        // Re-apply identical snapshot at same version -> zero Object.entries full-map scans.
        store.getState().applySessionOrganizationSnapshot('server_a', snapshot, {
            includeAllFolderAssignments: true,
            includeAllTagAssignments: true,
            includeSessionAppearances: true,
        });
        expect(store.getState().sessionOrganizationPinsBySessionKey).toBe(beforeState.sessionOrganizationPinsBySessionKey);
        expect(store.getState().sessionOrganizationFoldersByFolderKey).toBe(beforeState.sessionOrganizationFoldersByFolderKey);
        expect(store.getState().sessionOrganizationFolderAssignmentsBySessionKey).toBe(beforeState.sessionOrganizationFolderAssignmentsBySessionKey);
        expect(entriesSpy).toHaveBeenCalledTimes(0);

        // Scoped 1-folder update must not scan all 200 keys in sessionOrganizationFoldersByFolderKey.
        const foldersBefore = store.getState().sessionOrganizationFoldersByFolderKey;
        let unrelatedFolderReads = 0;
        const proxiedFolders = new Proxy(foldersBefore, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && prop.includes('f-150')) unrelatedFolderReads += 1;
                return Reflect.get(target, prop, receiver);
            },
            ownKeys(target) {
                unrelatedFolderReads += 1;
                return Reflect.ownKeys(target);
            },
        });
        store.setState({ sessionOrganizationFoldersByFolderKey: proxiedFolders });
        store.getState().applySessionOrganizationSnapshot('server_a', {
            ...snapshot,
            version: 11,
            folders: [{
                folderId: 'f-0',
                parentFolderId: null,
                display: { t: 'plain', v: { name: 'Folder 0' } },
                createdAt: 1000,
                updatedAt: 1000,
            }],
        }, { folderIds: ['f-0'], includeTags: false, includeLabels: false });
        expect(unrelatedFolderReads).toBe(0);
    });

    it('5: machines.replaceMachineDisplays skips sessionListIndex rebuild when changed machine is unreferenced by sessions', async () => {
        const indexModule = await import('./store/sessionListIndex/buildSessionListIndexWithServerScope');
        const { buildActiveServerSessionListIndex } = indexModule;
        const sessions: Record<string, any> = {};
        const rows: Record<string, any> = {};
        const membership: string[] = [];
        for (let i = 0; i < 100; i += 1) {
            const id = `s-${i}`;
            membership.push(id);
            const row = {
                id,
                seq: 1,
                createdAt: 100 + i,
                updatedAt: 100 + i,
                active: true,
                activeAt: 100 + i,
                archivedAt: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                metadata: { machineId: 'm-used', path: '/repo', homeDir: '/home/u', host: 'h1' },
                thinking: false,
                thinkingAt: 0,
                presence: 'online' as const,
            };
            sessions[id] = { ...row, agentState: null };
            rows[id] = row;
        }
        const initialDisplays: Record<string, any> = {
            'm-used': {
                id: 'm-used',
                updatedAt: 1,
                active: true,
                activeAt: 1,
                revokedAt: null,
                metadataVersion: 1,
                metadata: { displayName: 'Used Machine', host: 'h1', homeDir: '/home/u' },
            },
            'm-unused': {
                id: 'm-unused',
                updatedAt: 1,
                active: true,
                activeAt: 1,
                revokedAt: null,
                metadataVersion: 1,
                metadata: { displayName: 'Unused A', host: 'h2', homeDir: '/home/u' },
            },
        };
        const seededIndex = buildActiveServerSessionListIndex({
            sessions: rows,
            sessionRecords: sessions,
            machines: initialDisplays,
            machineRecords: {},
            layoutV1: 'projects',
            getProjectForSession: () => null,
            previousIndex: null,
        });

        const store = createStore<StorageState>()((set, get) => ({
            ...createMachinesDomain<StorageState>({ set, get }),
            sessions,
            sessionListRowsByServerId: { server_a: rows },
            ordinarySessionListMembershipByServerId: { server_a: membership },
            sessionListIndexByServerId: { server_a: seededIndex },
            settings: { sessionListLayoutV1: 'projects' } as any,
            profile: { id: 'acct-1' } as any,
            machineDisplayById: initialDisplays,
            machines: {},
            getProjectForSession: () => null,
        } as any));

        // Count reads on getProjectForSession (called once per session during index rebuild) to prove rebuild is skipped.
        const projectLookupSpy = vi.fn(() => null);
        store.setState({ getProjectForSession: projectLookupSpy } as any);

        // Update ONLY the unreferenced machine display name.
        store.getState().replaceMachineDisplays([{
            id: 'm-unused',
            updatedAt: 2,
            active: true,
            activeAt: 2,
            revokedAt: null,
            metadataVersion: 2,
            metadata: { displayName: 'Unused B', host: 'h2', homeDir: '/home/u' },
        } as any], { replace: false });

        expect(store.getState().machineDisplayById['m-unused']?.metadata?.displayName).toBe('Unused B');
        // Unreferenced machine display change must NOT rebuild the 100-session index!
        expect(store.getState().sessionListIndexByServerId['server_a']).toBe(seededIndex);
        expect(projectLookupSpy).toHaveBeenCalledTimes(0);
    });

    it('6: artifactInventoryIndex avoids JSON.stringify on every artifact upsert and selection', () => {
        const store = createStore<ArtifactsDomain>((set, get) => createArtifactsDomain({ set, get }));
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const rows: DecryptedArtifact[] = Array.from({ length: 200 }, (_, i) => ({
            id: `art-${i}`,
            title: `Artifact ${i}`,
            updatedAt: 1000 + i,
            createdAt: 1000 + i,
            headerVersion: 1,
            seq: i + 1,
            isDecrypted: true,
            draft: false,
            header: {
                kind: 'approval_request.v1',
                approvalStatus: i % 2 === 0 ? 'open' : 'approved',
                sessions: [`sess-${i % 10}`],
            },
            rawHeader: {
                kind: 'approval_request.v1',
                approvalStatus: i % 2 === 0 ? 'open' : 'approved',
                sessions: [`sess-${i % 10}`],
            },
        } as any));

        store.getState().applyArtifacts(rows);
        for (let i = 0; i < 20; i += 1) {
            const selected = selectArtifactInventoryRows(store.getState(), 'inboxOpen');
            expect(Object.keys(selected).length).toBeGreaterThan(0);
        }
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        // Unchanged refresh must retain identical state reference.
        const beforeArtifacts = store.getState().artifacts;
        store.getState().applyArtifacts(rows.map((r) => ({ ...r, header: { ...r.header }, rawHeader: { ...r.rawHeader } } as any)));
        expect(store.getState().artifacts).toBe(beforeArtifacts);
    });

    it('7: saveAccountSettings skips full settingsParse and avoids envelope JSON.parse on steady-state & changed saves', () => {
        const scope = { serverId: 'server-a', accountId: 'acct-a' };
        const customSettings = {
            ...settingsModule.settingsDefaults,
            analyticsOptOut: true,
            favoriteModelSelectionsV1: [{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }],
        } as any;

        const origParse = JSON.parse;
        let envelopeJsonParses = 0;
        vi.spyOn(JSON, 'parse').mockImplementation((...args: any[]) => {
            const text = String(args[0] ?? '');
            if (text.includes('"nativeNotificationPreviews"') || text.includes('"settings"')) {
                envelopeJsonParses += 1;
            }
            return origParse.apply(JSON, args as any);
        });

        // First save: 0 envelope JSON.parse calls
        saveAccountSettings(scope, customSettings, 1);
        expect(envelopeJsonParses).toBe(0);

        // Identical steady-state repeat save: 0 envelope JSON.parse calls (was 1 per save)
        saveAccountSettings(scope, customSettings, 1);
        expect(envelopeJsonParses).toBe(0);

        // Changed save: exactly 1 envelope JSON.parse for previousEnvelope, 0 JSON.parse(serialized) (was 2)
        saveAccountSettings(scope, { ...customSettings, analyticsOptOut: false }, 2);
        expect(envelopeJsonParses).toBe(1);
    });

    it('8: structuralSharing.retainKeyedRows avoids Map and output array allocation on unchanged positional rows', () => {
        const prevRows = Array.from({ length: 200 }, (_, i) => ({ id: `row-${i}`, title: `Row ${i}`, seq: i }));
        const nextRows = Array.from({ length: 200 }, (_, i) => ({ id: `row-${i}`, title: `Row ${i}`, seq: i }));
        const origMap = globalThis.Map;
        let mapConstructions = 0;
        const TrackedMap = new Proxy(origMap, {
            construct(target, args, newTarget) {
                mapConstructions += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        (globalThis as any).Map = TrackedMap;
        try {
            const retained = retainKeyedRows(prevRows, nextRows, (r) => r.id);
            expect(retained).toBe(prevRows);
            // Same-identity rows also incur 0 Map constructions and return previous.
            expect(retainKeyedRows(prevRows, prevRows.slice(), (r) => r.id)).toBe(prevRows);
        } finally {
            (globalThis as any).Map = origMap;
        }
        expect(mapConstructions).toBe(0);

        // Positive control: reordered/modified rows still reconcile by key and share unchanged entries.
        const reordered = [nextRows[1]!, { ...nextRows[0]!, seq: 999 }, ...nextRows.slice(2)];
        const updated = retainKeyedRows(prevRows, reordered, (r) => r.id);
        expect(updated).not.toBe(prevRows);
        expect(updated[0]).toBe(prevRows[1]);
        expect(updated[1]?.seq).toBe(999);
        expect(updated[2]).toBe(prevRows[2]);
    });
});
