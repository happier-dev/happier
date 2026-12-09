import * as React from 'react';
import { createStore } from 'zustand/vanilla';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderHook } from '@/dev/testkit';
import type { StorageState } from '@/sync/store/types';
import { scopeStorageSubscriptions } from '@/sync/domains/state/scopedStorage';
import {
    publishStoragePaths,
    subscribeStoragePaths,
} from '@/sync/domains/state/storageSubscriptions';
import { createArtifactsDomain, type ArtifactsDomain } from '@/sync/store/domains/artifacts';
import { createSessionOrganizationDomain, type SessionOrganizationDomain } from '@/sync/store/domains/sessionOrganization';
import { reconcileSettingsReferences } from '@/sync/domains/settings/reconcileSettingsReferences';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { areMachineDisplaySemanticsEqual, type MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import { areSessionListRenderableMetadataComparisonsEqual } from '@/sync/domains/session/listing/sessionListRenderableMetadataComparison';
import { decryptSecretBoxBytes, encryptSecretBox } from '@/encryption/libsodium';
import { deriveKey } from '@/encryption/deriveKey';
import { encodeUTF8 } from '@/encryption/text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

function makeArtifact(id: string, title: string, version = 1): DecryptedArtifact {
    return {
        id,
        title,
        header: { title, kind: 'doc.v1' },
        rawHeader: { title, kind: 'doc.v1' },
        headerVersion: version,
        bodyVersion: version,
        seq: version,
        createdAt: 1_000,
        updatedAt: 1_000 + version,
        isDecrypted: true,
        storageMode: 'plain',
    };
}

function measureTrackedPropertyReads(
    rootKey: string,
    previousMap: Record<string, unknown>,
    nextMap: Record<string, unknown>,
    subscribedKeys: readonly string[],
): { reads: number; notifiedKeys: string[] } {
    const notifiedKeys: string[] = [];
    const unsubscribers = subscribedKeys.map((key) =>
        subscribeStoragePaths([['state', rootKey, key]], () => {
            notifiedKeys.push(key);
        }),
    );
    try {
        let reads = 0;
        const wrap = (target: Record<string, unknown>) => new Proxy(target, {
            get(obj, prop, receiver) {
                reads += 1;
                return Reflect.get(obj, prop, receiver);
            },
        });
        // Preserve WeakMap changed-key identity by proxying only when probing?
        // No: `changedKeysByObject` keys by the real `nextMap` identity!
        // Measure reads by defining getter-tracked keys on a fresh view? Better:
        // spy on `Reflect.get` ONLY for calls targeting `previousMap` or `nextMap`.
        const origReflectGet = Reflect.get;
        const reflectSpy = vi.spyOn(Reflect, 'get').mockImplementation((target, prop, receiver) => {
            if (target === previousMap || target === nextMap) {
                reads += 1;
            }
            return origReflectGet(target, prop, receiver);
        });
        try {
            publishStoragePaths(
                ['state'],
                { [rootKey]: nextMap },
                { [rootKey]: previousMap },
                { kind: 'state', state: {} as any, previous: {} as any },
            );
        } finally {
            reflectSpy.mockRestore();
        }
        return { reads, notifiedKeys };
    } finally {
        for (const unsub of unsubscribers) unsub();
    }
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W26-N Sync Engine, Store Reducers & E2EE Cost Contracts', () => {
    it('scopedStorage keeps steady-state selector stability for equal inline scope literals across parent re-renders', async () => {
        const base = createStore<StorageState>(() => ({
            sessions: { s1: { id: 's1', seq: 1 }, s2: { id: 's2', seq: 1 } },
            machines: { m1: { id: 'm1', active: true } },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(base);

        let selectorRuns = 0;
        const selectSession = (state: StorageState) => {
            selectorRuns += 1;
            return state.sessions.s1;
        };

        const hook = await renderHook((_tick: number) => {
            // Intentional inline scope object literal on every render.
            return scoped(selectSession, { sessions: ['s1'] });
        }, { initialProps: 0 });

        const runsAfterMount = selectorRuns;
        expect(runsAfterMount).toBeLessThanOrEqual(2);

        for (let tick = 1; tick <= 10; tick += 1) {
            await hook.rerender(tick);
        }
        // Inline structurally-equal scope must not invalidate `read` or re-run selector on parent re-renders.
        expect(selectorRuns).toBe(runsAfterMount);

        // Unrelated session update must not wake or re-run selector.
        await act(async () => {
            base.setState((prev) => ({
                ...prev,
                sessions: { ...prev.sessions, s2: { id: 's2', seq: 2 } as any },
            }));
        });
        expect(selectorRuns).toBe(runsAfterMount);

        // Subscribed session update must still deliver the new value immediately.
        const nextS1 = { id: 's1', seq: 2 } as any;
        await act(async () => {
            base.setState((prev) => ({
                ...prev,
                sessions: { ...prev.sessions, s1: nextS1 },
            }));
        });
        expect(hook.getCurrent()).toBe(nextS1);

        await hook.unmount();
    });

    it('artifacts domain marks exact changed keys so updating 1 artifact does not scan all 200 mounted artifact subscribers', () => {
        const store = createStore<ArtifactsDomain & { profileScope?: null }>((set, get) => ({
            profileScope: null,
            ...createArtifactsDomain({ set, get }),
        }));

        const initialArtifacts = Array.from({ length: 200 }, (_, i) => makeArtifact(`art-${i}`, `Title ${i}`, 1));
        store.getState().applyArtifacts(initialArtifacts);
        const beforeArtifacts = store.getState().artifacts;

        store.getState().updateArtifact(makeArtifact('art-42', 'Title 42 updated', 2));
        const afterArtifacts = store.getState().artifacts;
        expect(afterArtifacts).not.toBe(beforeArtifacts);

        const subscribedKeys = initialArtifacts.map((a) => a.id);
        const { reads, notifiedKeys } = measureTrackedPropertyReads(
            'artifacts',
            beforeArtifacts,
            afterArtifacts,
            subscribedKeys,
        );

        // O(1) changed-key dispatch reads only after['art-42'] and before['art-42'] (2 reads, not 400).
        expect(reads).toBe(2);
        expect(notifiedKeys).toEqual(['art-42']);
    });

    it('sessionOrganization domain marks exact changed keys so pinning 1 session does not scan 200 sidebar row subscribers', () => {
        const store = createStore<SessionOrganizationDomain>((set, get) =>
            createSessionOrganizationDomain({ set, get }),
        );

        const serverId = 'srv-1';
        const sessionIds = Array.from({ length: 200 }, (_, i) => `sess-${i}`);
        store.getState().applySessionOrganizationSnapshot(serverId, {
            schemaVersion: 1,
            version: 1,
            pins: sessionIds.map((sessionId, idx) => ({
                sessionId,
                pinnedAt: 1000 + idx,
            })),
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            labels: [],
            orderEntries: [],
        });

        const beforePins = store.getState().sessionOrganizationPinsBySessionKey;
        store.getState().setSessionPinOptimistic(serverId, 'sess-77', {
            sessionId: 'sess-77',
            pinnedAt: 9999,
        });
        const afterPins = store.getState().sessionOrganizationPinsBySessionKey;
        expect(afterPins).not.toBe(beforePins);

        const subscribedKeys = Object.keys(beforePins);
        expect(subscribedKeys).toHaveLength(200);
        const targetKey = subscribedKeys.find((k) => k.includes('"sess-77"'))!;

        const { reads, notifiedKeys } = measureTrackedPropertyReads(
            'sessionOrganizationPinsBySessionKey',
            beforePins,
            afterPins,
            subscribedKeys,
        );

        // O(1) changed-key dispatch reads only the single changed pin key (2 reads, not 400).
        expect(reads).toBe(2);
        expect(notifiedKeys).toEqual([targetKey]);
    });

    it('reconcileSettingsReferences marks exact changed keys so changing 1 setting does not scan all subscribed setting keys', () => {
        const previous = settingsDefaults;
        const next = {
            ...settingsDefaults,
            viewInline: !settingsDefaults.viewInline,
        };
        const reconciled = reconcileSettingsReferences(previous, next);
        expect(reconciled).not.toBe(previous);

        const subscribedKeys = Object.keys(previous).slice(0, 60);
        if (!subscribedKeys.includes('viewInline')) subscribedKeys[0] = 'viewInline';

        const { reads, notifiedKeys } = measureTrackedPropertyReads(
            'settings',
            previous as unknown as Record<string, unknown>,
            reconciled as unknown as Record<string, unknown>,
            subscribedKeys,
        );

        expect(reads).toBe(2);
        expect(notifiedKeys).toEqual(['viewInline']);
    });

    it('machineDisplayRenderable and sessionListRenderableMetadataComparison avoid JSON.stringify on equal projections', () => {
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const machineA: MachineDisplayRenderable = {
            id: 'm1',
            updatedAt: 100,
            active: true,
            activeAt: 100,
            metadataVersion: 1,
            metadata: {
                displayName: 'Devbox',
                host: 'devbox.local',
                homeDir: '/home/dev',
                platform: 'linux',
                arch: 'x64',
                agentInventory: {
                    v: 1,
                    updatedAt: 100,
                    agents: [{ id: 'claude', status: 'available' }],
                } as any,
            },
        };
        const machineB: MachineDisplayRenderable = {
            ...machineA,
            updatedAt: 200,
            activeAt: 200,
            metadata: {
                ...machineA.metadata!,
                agentInventory: {
                    v: 1,
                    updatedAt: 100,
                    agents: [{ id: 'claude', status: 'available' }],
                } as any,
            },
        };
        expect(areMachineDisplaySemanticsEqual(machineA, machineB)).toBe(true);

        const metaA: any = {
            name: 'Session',
            path: '/repo',
            sessionUsageLimitRecoveryV1: { v: 1, status: 'waiting', resetAt: 5000 },
            externalAgentObservationV1: { v: 1, state: 'idle', observedAt: 100 },
            externalSessionAttentionV1: { v: 1, reason: 'input_required', updatedAt: 100 },
        };
        const metaB: any = {
            name: 'Session',
            path: '/repo',
            sessionUsageLimitRecoveryV1: { v: 1, status: 'waiting', resetAt: 5000 },
            externalAgentObservationV1: { v: 1, state: 'idle', observedAt: 100 },
            externalSessionAttentionV1: { v: 1, reason: 'input_required', updatedAt: 100 },
        };
        expect(areSessionListRenderableMetadataComparisonsEqual(metaA, metaB)).toBe(true);

        expect(stringifySpy).not.toHaveBeenCalled();
    });

    it('libsodium and deriveKey avoid per-call TextEncoder construction and ciphertext slice copies', async () => {
        // Warm up the shared TextEncoder singleton once.
        encodeUTF8('warmup');

        let textEncoderConstructs = 0;
        const OriginalTextEncoder = globalThis.TextEncoder;
        const CountingTextEncoder = class extends OriginalTextEncoder {
            constructor() {
                super();
                textEncoderConstructs += 1;
            }
        };
        vi.stubGlobal('TextEncoder', CountingTextEncoder);

        const key = new Uint8Array(32).fill(7);
        const ciphertexts: Uint8Array[] = [];
        for (let i = 0; i < 10; i += 1) {
            ciphertexts.push(encryptSecretBox({ i, text: 'hello world' }, key));
        }
        const derived = await deriveKey(key, 'content', ['a', 'b', 'c']);
        expect(derived).toHaveLength(32);
        expect(textEncoderConstructs).toBe(0);

        // Verify decryptSecretBoxBytes uses zero-copy subarray views instead of .slice() on ciphertext input.
        let sliceCalls = 0;
        const target = ciphertexts[0]!;
        const origSlice = target.slice.bind(target);
        target.slice = ((...args: Parameters<Uint8Array['slice']>) => {
            sliceCalls += 1;
            return origSlice(...args);
        }) as Uint8Array['slice'];

        const opened = decryptSecretBoxBytes(target, key);
        expect(opened).not.toBeNull();
        expect(sliceCalls).toBe(0);
    });

    it('sessionOrganization snapshot updates mark exact changed keys without scanning unchanged sidebar rows', () => {
        const store = createStore<SessionOrganizationDomain>((set, get) =>
            createSessionOrganizationDomain({ set, get }),
        );

        const serverId = 'srv-2';
        const basePins = Array.from({ length: 150 }, (_, i) => ({
            sessionId: `sess-${i}`,
            pinnedAt: 1000 + i,
        }));
        store.getState().applySessionOrganizationSnapshot(serverId, {
            schemaVersion: 1,
            version: 1,
            pins: basePins,
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            labels: [],
            orderEntries: [],
        });

        const beforePins = store.getState().sessionOrganizationPinsBySessionKey;
        const nextPins = basePins.map((pin) =>
            pin.sessionId === 'sess-99' ? { ...pin, pinnedAt: 9999 } : pin,
        );
        store.getState().applySessionOrganizationSnapshot(serverId, {
            schemaVersion: 1,
            version: 2,
            pins: nextPins,
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            labels: [],
            orderEntries: [],
        });
        const afterPins = store.getState().sessionOrganizationPinsBySessionKey;
        expect(afterPins).not.toBe(beforePins);

        const subscribedKeys = Object.keys(beforePins);
        const targetKey = subscribedKeys.find((k) => k.includes('"sess-99"'))!;
        const { reads, notifiedKeys } = measureTrackedPropertyReads(
            'sessionOrganizationPinsBySessionKey',
            beforePins,
            afterPins,
            subscribedKeys,
        );

        expect(reads).toBe(2);
        expect(notifiedKeys).toEqual([targetKey]);
    });
});
