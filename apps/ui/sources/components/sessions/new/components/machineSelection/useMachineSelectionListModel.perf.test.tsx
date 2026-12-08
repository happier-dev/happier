import * as React from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook, renderScreen } from '@/dev/testkit';
import { synthesizeSelectionListRenderPlan } from '@/components/ui/selectionList/SelectionListRenderPlan';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { storage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { ServerScopedMachine, ServerScopedMachineGroup } from '@/components/sessions/new/hooks/machines/useServerScopedMachineOptions';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import type { useMachineSelectionListModel as UseMachineSelectionListModel } from './useMachineSelectionListModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => params ? `${key}:${JSON.stringify(params)}` : key,
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true, renderItemLimit: 8 });
});

const network = await installSessionOpsNetworkBoundary();
let useMachineSelectionListModel: typeof UseMachineSelectionListModel;

afterEach(() => {
    clearMachineRequestReachabilityForTest();
    network.resetRequests();
});
afterAll(() => network.dispose());

beforeAll(async () => {
    ({ useMachineSelectionListModel } = await import('./useMachineSelectionListModel'));
}, 240_000);

beforeEach(async () => {
    await network.addHome('https://server-a', 'account-a');
    await network.addHome('https://server-b', 'account-b');
    storage.setState((state) => ({
        ...state,
        machines: {},
        machineDisplayById: {},
        machineListByServerId: {},
        machineListStatusByServerId: {},
        machineRecordsByServerId: {},
        machinePresenceById: {},
        machinePresenceByServerId: {},
    }));
});

function createFleetMachine(id: string, online: boolean): ServerScopedMachine {
    return {
        id,
        serverId: 'server-a',
        serverName: 'Home A',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: online,
        activeAt: online ? Date.now() : Date.now() - 86_400_000,
        metadata: {
            host: `${id}.local`,
            platform: 'linux',
            happyCliVersion: '1.0.0',
            happyHomeDir: '/home/tester/.happy',
            displayName: id,
            homeDir: '/home/tester',
        },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 0,
    };
}

describe('useMachineSelectionListModel folded offline performance (470-machine fleet)', () => {
    it.each([[3, 1], [40, 1], [3, 2], [40, 2]])('windows 500 Machines with %i online rows across %i Homes and refreshes only the changed visible Machine', async (onlineCount, homeCount) => {
        const { SelectionList } = await import('@/components/ui/selectionList');
        const machines = Array.from({ length: 500 }, (_, index) => createFleetMachine(`machine-${index}`, index < onlineCount));
        // A single shared offline Machine stays named (several would fold), as on QA A.
        machines[499] = { ...machines[499]!, isShared: true, access: {
            custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use',
            resourceMode: 'plain', accessState: 'ready',
        } };
        publishMachineActivityForTest(machines);
        const groups: ServerScopedMachineGroup[] = [{ serverId: 'server-a', serverName: 'Home A', machines,
            loading: false, signedOut: false, error: false }];
        if (homeCount === 2) groups.push({ serverId: 'server-b', serverName: 'Home B', machines: [],
            loading: false, signedOut: false, error: false });
        const renders = new Map<string, number>();
        // Instrument the row's label without changing identity when the real model retains its option.
        const instrumented = new WeakMap<SelectionListOption, SelectionListOption>();
        let modelRenders = 0;
        function Picker() {
            modelRenders += 1;
            const model = useMachineSelectionListModel({
                groups, serverId: 'server-a', selectedMachine: null, selectedServerId: 'server-a',
                recentMachines: [], favoriteMachines: [], showFavorites: false, showRecent: false,
                showSearch: true, showCliGlyphs: false, autoDetectCliGlyphs: false, disableOfflineMachines: true,
                onSelectMachine: () => {}, onSelectScopedMachine: () => {}, onToggleFavorite: () => {},
            });
            const rootStep = { ...model.rootStep, sections: model.rootStep.sections.map(section => section.kind !== 'static'
                ? section : { ...section, options: section.options.map(option => {
                    const machineId = option.id.split('::').at(-1)!;
                    if (!machineId.startsWith('machine-')) return option;
                    let counted = instrumented.get(option);
                    if (!counted) {
                        counted = { ...option, renderLabel: () => {
                            renders.set(machineId, (renders.get(machineId) ?? 0) + 1);
                            return option.label;
                        } };
                        instrumented.set(option, counted);
                    }
                    return counted;
                }) }) };
            return <SelectionList rootStep={rootStep} onSelect={() => {}} onRequestClose={() => {}}
                disableTransitions keyboardHintsEnabled={false} testID="presence-perf" />;
        }
        const screen = await renderScreen(<Picker />);
        try {
            const mountedMachines = [...renders.keys()].filter(id => id.startsWith('machine-'));
            expect(mountedMachines.length).toBeGreaterThan(0);
            expect(mountedMachines.length).toBeLessThanOrEqual(8);
            renders.clear();
            const before = modelRenders;
            await act(async () => publishMachineActivityForTest([machines[499]!], {
                active: false, activeAt: Date.now() - 2 * 86_400_000,
            }));
            expect(modelRenders).toBeGreaterThan(before);
            expect([...renders.keys()]).toEqual(onlineCount === 3 ? ['machine-499'] : []);
            expect(renders.get('machine-499') ?? 0).toBe(onlineCount === 3 ? 1 : 0);
            // Membership and ARIA positions stand: only the named row's last-seen subtitle changed.
            expect(renders.get('machine-1') ?? 0).toBe(0);
            expect(renders.get('machine-0') ?? 0).toBe(0);
            expect(renders.get('machine-2') ?? 0).toBe(0);
        } finally { await screen.unmount(); }
    }, 240_000);

    it('does not materialize 469 folded offline row presentations until expanded or searched', async () => {
        const onlineMachine = createFleetMachine('machine-online', true);
        const offlineMachines = Array.from({ length: 469 }, (_, idx) => createFleetMachine(`machine-offline-${idx}`, false));
        const allMachines = [onlineMachine, ...offlineMachines];
        publishMachineActivityForTest(allMachines);
        const groups: ServerScopedMachineGroup[] = [{
            serverId: 'server-a',
            serverName: 'Home A',
            machines: allMachines,
            loading: false,
            signedOut: false,
            error: false,
        }];
        const resolveMachinePresentation = vi.fn((machine: Machine) => ({
            title: machine.metadata?.displayName ?? machine.id,
            subtitle: undefined,
        }));

        const hook = await renderHook(() => useMachineSelectionListModel({
            groups,
            serverId: 'server-a',
            selectedMachine: onlineMachine,
            selectedServerId: 'server-a',
            recentMachines: [],
            favoriteMachines: [],
            showFavorites: true,
            showRecent: false,
            showSearch: true,
            showCliGlyphs: false,
            autoDetectCliGlyphs: false,
            disableOfflineMachines: true,
            resolveMachinePresentation,
            onSelectMachine: () => {},
            onSelectScopedMachine: () => {},
            onToggleFavorite: () => {},
        }));

        // Collapsed by default: only the 1 online machine should be materialized into a row option,
        // NOT the 469 offline machines folded under "469 machines offline".
        expect(resolveMachinePresentation.mock.calls.length).toBeLessThanOrEqual(5);

        const sections = hook.getCurrent().rootStep.sections;
        const primarySection = sections.find(
            (s: SelectionListSectionDescriptor) => s.kind === 'static' && s.options.some((o: SelectionListOption) => o.id === 'machine-online'),
        );
        expect(primarySection?.kind).toBe('static');
        if (primarySection?.kind !== 'static') throw new Error('expected static section');
        expect(primarySection.options.map((o: SelectionListOption) => o.id)).toEqual(['machine-online', `offline:${primarySection.id}`]);

        // Search still finds an offline machine lazily beneath the fold.
        const searchPlan = synthesizeSelectionListRenderPlan({
            sections,
            inputValue: 'machine-offline-42',
            filterQuery: 'machine-offline-42',
            dynamicSectionStates: new Map(),
        });
        const matchedIds = searchPlan.flatMap((s) => s.options.map((o) => o.id));
        expect(matchedIds).toContain('machine-offline-42');

        // Expanding the offline fold reveals all 469 offline rows in place.
        const foldOption = primarySection.options.find((o: SelectionListOption) => o.id === `offline:${primarySection.id}`);
        await act(async () => {
            foldOption?.onSelect?.();
        });
        const expandedSection = hook.getCurrent().rootStep.sections.find(
            (s: SelectionListSectionDescriptor) => s.kind === 'static' && s.id === primarySection.id,
        );
        expect(expandedSection?.kind === 'static' ? expandedSection.options.length : 0).toBe(471);
    });
});
