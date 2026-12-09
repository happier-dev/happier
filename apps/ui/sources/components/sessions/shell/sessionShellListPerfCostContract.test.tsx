import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, createSessionListRenderableSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import * as sessionUtils from '@/utils/sessions/sessionUtils';
import * as machineDisplayNames from '@/utils/sessions/machineDisplayNames';
import * as syncSelectors from '@/sync/state/selectors';
import * as sessionListRowViewModelsModule from './sessionListRowViewModels';
import { sessionTagKey } from './sessionTagUtils';

import { useSessionViewShellSession } from './sessionViewStableSession';
import { useSessionListGroupMachineFacts } from './useSessionListGroupMachineFacts';
import { buildSessionListProjectHeaderViewModels } from './sessionListProjectHeaderViewModels';
import { createSessionListSearchTextSelector } from './useSessionListSearchTextByKey';
import { useSessionListFilterMachineOptions } from './search/useSessionListFilterMachineOptions';
import { useSessionListRenderModels } from './useSessionListRenderModels';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

afterEach(async () => {
    await standardCleanup();
    storage.setState(storage.getInitialState(), true);
    vi.restoreAllMocks();
});

describe('W26-U Session Shell & Session List Cost Contracts', () => {
    it('scopes useSessionViewShellSession so 25 unrelated streaming sessions trigger 0 selector reads', async () => {
        const target = createSessionFixture({ id: 'session-open', serverId: 'home-1', seq: 1 });
        const other = createSessionFixture({ id: 'session-bg-stream', serverId: 'home-1', seq: 1 });
        storage.setState({
            sessions: { [target.id]: target, [other.id]: other },
        });

        const titleReadSpy = vi.spyOn(syncSelectors, 'readSessionDisplayTitleField');
        const hook = await renderHook(() => useSessionViewShellSession(target.id, 'home-1'));
        try {
            const baseline = titleReadSpy.mock.calls.length;

            for (let seq = 2; seq <= 26; seq += 1) {
                await act(async () => {
                    const prev = storage.getState().sessions;
                    const next = markChangedStorageKeys(
                        { ...prev, [other.id]: { ...prev[other.id]!, seq, updatedAt: seq * 100 } },
                        prev,
                        [other.id],
                    );
                    storage.setState({ sessions: next });
                });
            }

            expect(titleReadSpy.mock.calls.length - baseline).toBe(0);

            // Updating the target session itself still flows through.
            await act(async () => {
                const prev = storage.getState().sessions;
                const next = markChangedStorageKeys(
                    { ...prev, [target.id]: { ...prev[target.id]!, active: false } },
                    prev,
                    [target.id],
                );
                storage.setState({ sessions: next });
            });
            expect(hook.getCurrent()?.active).toBe(false);
        } finally {
            await hook.unmount();
        }
    });

    it('holds 0 machineDisplayById wakeups in useSessionListGroupMachineFacts when inactive or when unrelated machines update', async () => {
        const m1 = createMachineFixture({ id: 'machine-1' });
        const m2 = createMachineFixture({ id: 'machine-2' });
        const mOther = createMachineFixture({ id: 'machine-unrelated' });
        storage.setState({
            machineDisplayById: { [m1.id]: m1, [m2.id]: m2, [mOther.id]: mOther },
        });
        const listItems: SessionListIndexItem[] = [
            { type: 'header', headerKind: 'project', title: 'App', groupKey: 'g1', workspaceScopeHint: { serverId: 'home-1', machineId: m1.id, rootPath: '/app' } },
            { type: 'header', headerKind: 'project', title: 'App', groupKey: 'g2', workspaceScopeHint: { serverId: 'home-1', machineId: m2.id, rootPath: '/app' } },
        ] as SessionListIndexItem[];
        const headerState = buildSessionListProjectHeaderViewModels({
            listItems,
            machinesById: { [m1.id]: m1, [m2.id]: m2, [mOther.id]: mOther },
            workspaceLabels: undefined,
            workspaceRefs: [],
        });

        let otherMachineReads = 0;
        const makeTrackedMap = (map: Record<string, typeof m1>) => new Proxy(map, {
            get(targetObj, prop, receiver) {
                if (prop === mOther.id) otherMachineReads += 1;
                return Reflect.get(targetObj, prop, receiver);
            },
        });
        const baseMap = { [m1.id]: m1, [m2.id]: m2, [mOther.id]: mOther };
        storage.setState({
            machineDisplayById: makeTrackedMap(baseMap),
        });

        const hook = await renderHook(
            (props: { active: boolean }) => useSessionListGroupMachineFacts({ listItems, headerState, active: props.active }),
            { initialProps: { active: false } },
        );
        try {
            const inactiveBaseline = otherMachineReads;
            // While covered/inactive, updating even a header machine must cause 0 selector scans!
            const m1Updated = { ...m1, metadataVersion: m1.metadataVersion + 1, metadata: { ...m1.metadata!, displayName: 'Changed' } };
            await act(async () => {
                const prev = storage.getState().machineDisplayById;
                const next = markChangedStorageKeys(
                    makeTrackedMap({ ...baseMap, [m1.id]: m1Updated }),
                    prev,
                    [m1.id],
                );
                storage.setState({ machineDisplayById: next });
            });
            expect(otherMachineReads - inactiveBaseline).toBe(0);

            // When active, updating an UNRELATED machine must cause 0 reads of unrelated fleet entries!
            await hook.rerender({ active: true });
            const activeBaseline = otherMachineReads;
            const mOtherUpdated = { ...mOther, metadataVersion: mOther.metadataVersion + 1, metadata: { ...mOther.metadata!, displayName: 'Unrelated Renamed' } };
            await act(async () => {
                const prev = storage.getState().machineDisplayById;
                const next = markChangedStorageKeys(
                    makeTrackedMap({ ...baseMap, [m1.id]: m1Updated, [mOther.id]: mOtherUpdated }),
                    prev,
                    [mOther.id],
                );
                storage.setState({ machineDisplayById: next });
            });
            expect(otherMachineReads - activeBaseline).toBe(0);
        } finally {
            await hook.unmount();
        }
    });

    it('recomputes only the 1 changed session in createSessionListSearchTextSelector across 200 sessions', () => {
        const rows: Record<string, ReturnType<typeof createSessionListRenderableSessionFixture>> = {};
        const items: SessionListIndexItem[] = [];
        for (let i = 0; i < 200; i += 1) {
            const id = `s-${i}`;
            rows[id] = createSessionListRenderableSessionFixture({
                id,
                metadata: { name: `Session ${i}`, path: `/repo/${i}`, host: 'devbox' },
            });
            items.push({ type: 'session', serverId: 'home-1', sessionId: id, groupKey: 'g', groupKind: 'project' } as SessionListIndexItem);
        }
        const selector = createSessionListSearchTextSelector(items, true);
        const state1 = { ...storage.getInitialState(), sessionListRowsByServerId: { 'home-1': rows } };

        const first = selector(state1);
        expect(Object.keys(first)).toHaveLength(200);

        const getNameSpy = vi.spyOn(sessionUtils, 'getSessionName');
        // Mutate ONLY 1 of 200 rows.
        const state2 = {
            ...state1,
            sessionListRowsByServerId: {
                'home-1': {
                    ...rows,
                    's-0': createSessionListRenderableSessionFixture({
                        id: 's-0',
                        metadata: { name: 'Session 0 Updated', path: '/repo/0', host: 'devbox' },
                    }),
                },
            },
        };
        const second = selector(state2);
        const key0 = sessionTagKey('home-1', 's-0');
        const key199 = sessionTagKey('home-1', 's-199');
        expect(second[key0]).toContain('Session 0 Updated');
        expect(second[key199]).toBe(first[key199]);
        // 1 changed row => at most 2 getSessionName calls (full + primary text), NEVER 400!
        expect(getNameSpy.mock.calls.length).toBeLessThanOrEqual(2);
    });

    it('scopes useSessionListFilterMachineOptions to held machine ids so unrelated fleet heartbeats cause 0 label reads', async () => {
        const mHeld = createMachineFixture({ id: 'held-machine', metadata: { ...createMachineFixture().metadata!, displayName: 'Held Box' } });
        const mOther = createMachineFixture({ id: 'other-machine', metadata: { ...createMachineFixture().metadata!, displayName: 'Other Box' } });
        storage.setState({
            machines: { [mHeld.id]: mHeld, [mOther.id]: mOther },
            machineRecordsByServerId: { 'home-1': { [mHeld.id]: mHeld, [mOther.id]: mOther } },
            machineListByServerId: { 'home-1': [mHeld, mOther] },
        });

        const nameSpy = vi.spyOn(machineDisplayNames, 'getSettledMachineDisplayName');
        const filterMachines = { include: [{ serverId: 'home-1', machineId: mHeld.id }], exclude: [] };
        const hook = await renderHook(() => useSessionListFilterMachineOptions(filterMachines));
        try {
            expect(hook.getCurrent()).toEqual([{ serverId: 'home-1', machineId: mHeld.id, label: 'Held Box' }]);
            const baseline = nameSpy.mock.calls.length;

            // 15 heartbeats on an UNRELATED machine must trigger 0 reads!
            for (let tick = 1; tick <= 15; tick += 1) {
                await act(async () => {
                    const prevRecords = storage.getState().machineRecordsByServerId;
                    const prevHome = prevRecords['home-1']!;
                    const updatedOther = { ...mOther, activeAt: tick * 1000 };
                    const nextHome = markChangedStorageKeys({ ...prevHome, [mOther.id]: updatedOther }, prevHome, [mOther.id]);
                    const nextRecords = markChangedStorageKeys({ ...prevRecords, 'home-1': nextHome }, prevRecords, ['home-1']);
                    const prevMachines = storage.getState().machines;
                    const nextMachines = markChangedStorageKeys({ ...prevMachines, [mOther.id]: updatedOther }, prevMachines, [mOther.id]);
                    storage.setState({ machines: nextMachines, machineRecordsByServerId: nextRecords });
                });
            }

            expect(nameSpy.mock.calls.length - baseline).toBe(0);
        } finally {
            await hook.unmount();
        }
    });

    it('avoids duplicate buildSessionListRowViewModels work in useSessionListRenderModels when selectionScopeListItems equals listItems', async () => {
        const rows: Record<string, ReturnType<typeof createSessionListRenderableSessionFixture>> = {};
        const listItems: SessionListIndexItem[] = [];
        for (let i = 0; i < 40; i += 1) {
            const id = `row-${i}`;
            rows[id] = createSessionListRenderableSessionFixture({ id, metadata: { name: `Row ${i}`, path: `/p/${i}`, host: 'h' } });
            listItems.push({ type: 'session', serverId: 'home-1', sessionId: id, groupKey: 'g', groupKind: 'project' } as SessionListIndexItem);
        }
        storage.setState({ sessionListRowsByServerId: { 'home-1': rows } });

        const buildSpy = vi.spyOn(sessionListRowViewModelsModule, 'buildSessionListRowViewModels');
        const hook = await renderHook(() => useSessionListRenderModels({
            paneState: {
                summary: { sessionsReady: true, sessionCount: 40 },
                visibleSessionListIndex: listItems,
                hasHiddenInactiveSessions: false,
                folderFeatureEnabledServerIds: [],
                showLoading: false,
                showEmptyState: false,
            },
            collapsedGroupKeys: {},
            workspaceLabels: {},
            workspaceRefs: [],
            pinnedKeySet: new Set<string>(),
            sessionTags: {},
            selectedSessionId: null,
            showServerBadge: false,
            showPinnedServerBadge: false,
            rowViewModelMode: 'list',
            clocksActive: false,
        }));
        try {
            // Exactly 1 buildSessionListRowViewModels call (reused for selectionScopeRowViewModels), NEVER 2!
            expect(buildSpy).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent().selectionScopeRowViewModels).toBe(hook.getCurrent().rowViewModels);
        } finally {
            await hook.unmount();
        }
    });
});
