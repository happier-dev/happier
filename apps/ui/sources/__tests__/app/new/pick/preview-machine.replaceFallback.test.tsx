import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

// Catalog owners import the Socket SDK before the runtime setup hook.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
    createNavigationMock,
    createProjectionDescribeMock,
    createRouterMock,
    enableReactActEnvironment,
    installPickerCommonModuleMocks,
} from './testHarness';

enableReactActEnvironment();

const routerMock = createRouterMock();
const navigationMock = createNavigationMock();
const routeParamsState = { value: {} as Record<string, string> };
const machineContributionRegistryProjectionDescribe = createProjectionDescribeMock();

const previewMachine = createMachineFixture({
    id: 'machine-picked',
    storageMode: 'plain',
    activeAt: Date.now(),
});

await installPickerCommonModuleMocks({
    reactNative: async () =>
        (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }),
    reactNavigationNative: async () => ({
        ...(await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
        CommonActions: {
            setParams: (params: Record<string, unknown>) => ({ type: 'SET_PARAMS', payload: { params } }),
        },
        useNavigation: () => navigationMock,
    }),
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    unistyles: async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
    expoRouter: async () =>
        ({
            ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
                navigation: navigationMock,
                params: () => routeParamsState.value,
                router: {
                    push: routerMock.push,
                    back: routerMock.back,
                    replace: routerMock.replace,
                    setParams: routerMock.setParams,
                },
            }).module,
            useNavigation: () => navigationMock,
        }),
    projectionSeam: { describe: machineContributionRegistryProjectionDescribe },
});

describe('PreviewMachinePickerScreen', () => {
    beforeEach(() => {
        routeParamsState.value = {};
        routerMock.push.mockClear();
        routerMock.back.mockClear();
        routerMock.replace.mockClear();
        routerMock.setParams.mockClear();
        navigationMock.dispatch.mockClear();
        navigationMock.goBack.mockClear();
        navigationMock.setParams.mockClear();
        machineContributionRegistryProjectionDescribe.mockReset();
        machineContributionRegistryProjectionDescribe.mockResolvedValue({ supported: false, reason: 'not-supported' });
        navigationMock.getState = () => ({
            index: 0,
            routes: [
                {
                    key: 'preview-machine-route',
                    name: '(app)/new/pick/preview-machine',
                    path: '/new/pick/preview-machine',
                },
            ],
        });
    });

    afterEach(() => {
        standardCleanup();
    });

    it('opens resolved shared Machine names beneath one offline fold per ownership section', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { publishMachineActivityForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const serverId = getActiveServerId();
        const named = ['owned-1', 'owned-2', 'shared-1', 'shared-2'].map((id, index) => createMachineFixture({
            id, active: false, activeAt: 0, storageMode: 'plain',
            metadata: { ...previewMachine.metadata!, displayName: id },
            ...(index >= 2 ? { isShared: true, access: { custodian: { accountId: 'qa-c', displayName: 'qa-c' },
                role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const } } : {}),
        }));
        // Cold shells have no availability verdict until their content is opened.
        storage.getState().applyMachines(named.map(machine => ({ ...machine, metadata: null, availability: undefined })), true, { sourceServerId: serverId });
        publishMachineActivityForTest(named);
        storage.setState({ machineListByServerId: { [serverId]: named.map(machine => ({ ...machine, metadata: null, availability: undefined })) }, machineListStatusByServerId: { [serverId]: 'loading' } });
        const PreviewMachinePickerScreen = (await import('@/app/(app)/new/pick/preview-machine')).default;
        const { SelectionList } = await import('@/components/ui/selectionList');
        const screen = await renderScreen(<PreviewMachinePickerScreen />);
        const coldSections = screen.findByType(SelectionList).props.rootStep.sections as readonly import('@/components/ui/selectionList').SelectionListSectionDescriptor[];
        const coldMachineRows = coldSections.flatMap(section => section.kind === 'static' ? section.options : [])
            .filter(option => named.some(machine => machine.id === option.id));
        expect(coldMachineRows).toEqual([]);
        await act(async () => {
            storage.setState({ machineListByServerId: { [serverId]: named }, machineListStatusByServerId: { [serverId]: 'idle' } });
        });
        const sections = () => screen.findByType(SelectionList).props.rootStep.sections;
        const folds = () => sections().flatMap((section: import('@/components/ui/selectionList').SelectionListSectionDescriptor) =>
            section.kind === 'static' ? section.options.filter(option => option.id.startsWith('offline:')) : []);
        expect(folds().map((fold: { id: string }) => fold.id)).toEqual(['offline:all', 'offline:shared:qa-c']);
        for (const fold of folds()) await act(async () => { fold.onSelect(); });
        const options = sections().flatMap((section: import('@/components/ui/selectionList').SelectionListSectionDescriptor) => section.kind === 'static' ? section.options : []);
        for (const machine of named) expect(options.find((option: { id: string }) => option.id === machine.id)?.label)
            .toBe(machine.metadata?.displayName ?? machine.metadata?.host);
        expect(folds()).toHaveLength(2);
        await screen.unmount();
    });

    it.each([
        { entry: 'Settings', editorName: 'settings/profiles/detail', olderDraft: [] },
        {
            entry: 'New Session',
            editorName: 'new/pick/profile-edit',
            olderDraft: [{
                key: 'older-draft',
                name: 'new',
                path: '/new',
                params: { dataId: 'draft-1', machineId: 'launch-machine' },
            }],
        },
    ])('returns the preview Machine to the editor opened from $entry', async ({ editorName, olderDraft }) => {
        const editor = { key: 'profile-editor', name: editorName, params: { profileId: 'my-profile' } };
        const preview = { key: 'preview-machine-route', name: 'new/pick/preview-machine' };
        const routes = [...olderDraft, editor, preview];
        routeParamsState.value = { editorRouteKey: editor.key };
        navigationMock.getState = () => ({ index: routes.length - 1, routes });
        const PreviewMachinePickerScreen = (await import('@/app/(app)/new/pick/preview-machine')).default;
        const { MachineSelector } = await import('@/components/sessions/new/components/MachineSelector');
        const screen = await renderScreen(<PreviewMachinePickerScreen />);

        await act(async () => screen.findByType(MachineSelector).props.onSelect(previewMachine));

        expect(navigationMock.dispatch).toHaveBeenCalledTimes(1);
        expect(navigationMock.dispatch).toHaveBeenCalledWith({
            type: 'SET_PARAMS',
            payload: { params: { previewMachineId: previewMachine.id } },
            source: editor.key,
        });
        expect(routerMock.back).toHaveBeenCalledTimes(1);
        expect(routerMock.replace).not.toHaveBeenCalled();
        await screen.unmount();
    });
});
