import { beforeAll, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { installNewSessionComponentsCommonModuleMocks } from '@/components/sessions/new/components/newSessionComponentsTestHelpers';
import { createManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { useNewSessionScreenSimplePanelProps as UseNewSessionScreenSimplePanelProps } from './useNewSessionScreenSimplePanelProps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installNewSessionComponentsCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

let useNewSessionScreenSimplePanelProps: typeof UseNewSessionScreenSimplePanelProps;
let readDestinationPoolOrigin: typeof import('./useNewSessionScreenSimplePanelProps').readDestinationPoolOrigin;

beforeAll(async () => {
    ({ readDestinationPoolOrigin, useNewSessionScreenSimplePanelProps } = await import('./useNewSessionScreenSimplePanelProps'));
}, 240_000);

type Params = Parameters<typeof UseNewSessionScreenSimplePanelProps>[0];

function buildParams(
    machineAndResume: Partial<Params['machineAndResume']>,
): Params {
    return {
        layout: {} as Params['layout'],
        creation: {} as Params['creation'],
        agent: { selectedBackendTargetKey: 'agent' } as Params['agent'],
        model: { modelOptionsProbeState: { phase: 'idle', onRefresh: vi.fn() } } as unknown as Params['model'],
        acp: {
            acpSessionModeProbeState: { phase: 'idle', onRefresh: vi.fn() },
            acpConfigOptionsProbeState: { phase: 'idle', onRefresh: vi.fn() },
        } as unknown as Params['acp'],
        machineAndResume: {
            selectedMachine: null,
            destination: { machineGroups: [{ serverId: 'home-a', serverName: 'Home A' }], poolGroups: [] },
            ...machineAndResume,
        } as Params['machineAndResume'],
        profile: { selectedMachineId: null } as Params['profile'],
        targetServerId: 'home-a',
        attachmentFlowId: 'flow-a',
    } as Params;
}

describe('useNewSessionScreenSimplePanelProps destination naming', () => {
    it('names a managed preset waiting for review as the selected new machine', async () => {
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({
            hasMachine: false,
            managedPlacementPreset: { kind: 'preset', homeId: 'home-a', presetId: 'launch' },
        })));
        expect(rendered.getCurrent().machineName).toBe('managedMachines.picker.newMachine');
        await rendered.unmount();
    });

    it.each([
        { name: 'names a chosen saved Machine preset, not the kind of computer it makes', poolId: undefined, expected: 'Workshop' },
        { name: 'names the Machine pool that chose the preset too', poolId: 'pool-a', expected: 'machinePools.chosenFrom: Live check · Workshop' },
    ])('$name', async ({ poolId, expected }) => {
        const provider = { pluginId: 'happier.machine.lima', localId: 'lima' };
        const managedMachineSelection = createManagedMachineSelectionDraft({
            selection: { kind: 'preset', homeId: 'home-a', id: 'workshop', revision: 1, ...(poolId ? { poolId } : {}) },
            receipt: { launch: { provider, schemaVersion: 1, name: 'Docker container', choices: {} },
                controller: { machineId: 'devbox', installationId: 'installation' }, optionStatus: 'current', prerequisites: [],
                billing: { location: 'local', stoppedBilling: 'not-billed' }, retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
                retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
        });
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({
            hasMachine: false,
            destination: { machineGroups: [{ serverId: 'home-a', serverName: 'Home A' }],
                selectionOrigin: readDestinationPoolOrigin(null, managedMachineSelection),
                poolGroups: [{ serverId: 'home-a', pools: [{ pool: { id: 'pool-a', name: 'Live check' } }] }],
            } as unknown as Params['machineAndResume']['destination'],
            managedMachineSelection,
            managedPlacementPresetName: 'Workshop',
        })));
        expect(rendered.getCurrent().machineName).toBe(expected);
        await rendered.unmount();
    });

    it('names the chosen cloud when the Account has no Machine', async () => {
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({
            hasMachine: false,
            remoteWorkspaceChipLabel: 'Cursor Cloud · this Home',
        })));
        expect(rendered.getCurrent().machineName).toBe('Cursor Cloud · this Home');
        await rendered.unmount();
    });

    it('leaves the machine chip unselected when no Machine is selected', async () => {
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({})));

        expect(rendered.getCurrent().machineName).toBeUndefined();
        await rendered.unmount();
    });

    it('names a committed Temporary computer rather than asking for a machine that will never exist', async () => {
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({
            executionTarget: {
                kind: 'temporary_computer',
                serverId: 'home-a',
                artifactTarget: 'windows-x64',
                workspace: { kind: 'choose_on_endpoint' },
            },
        })));

        // The chip falls back to "Select machine" whenever this is undefined, which
        // is exactly the lie a chosen Temporary computer must not tell.
        expect(rendered.getCurrent().machineName).toBe('newSession.temporaryComputer.destination.windows');
        await rendered.unmount();
    });

    it('keeps the destination readable for a platform this build cannot recognize', async () => {
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({
            executionTarget: {
                kind: 'temporary_computer',
                serverId: 'home-a',
                artifactTarget: 'plan9-riscv64' as never,
                workspace: { kind: 'endpoint_home' },
            },
        })));

        expect(rendered.getCurrent().machineName).toBe('newSession.temporaryComputer.title');
        await rendered.unmount();
    });

    it('leaves an exact-Machine destination to the Machine naming owner', async () => {
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({
            executionTarget: { kind: 'machine', target: { serverId: 'home-a', machineId: 'machine-a' } },
            selectedMachine: { id: 'machine-a', metadata: { displayName: 'Mac Studio', host: 'studio.local' } },
        })));

        expect(rendered.getCurrent().machineName).toBe('Mac Studio');
        await rendered.unmount();
    });

    // QA-RERUN-1113 R2-4: the composer names a Machine as its Home's list does, suffix included for same-named peers.
    it('tells the selected Machine apart from a same-named peer, as the Machine list does', async () => {
        const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { resolveMachineDisplayNames } = await import('@/utils/sessions/machineDisplayNames');
        const first = createMachineFixture({ id: '2e0f09b5-0000', metadata: createMachineMetadataFixture({ displayName: 'NLDW6-3-11-20', host: 'nldw6' }) });
        const second = createMachineFixture({ id: '87520e99-0000', metadata: createMachineMetadataFixture({ displayName: 'NLDW6-3-11-20', host: 'nldw6' }) });
        getStorage().setState((state) => ({ ...state, machineListByServerId: { ...state.machineListByServerId, 'home-a': [first, second] },
            machineListStatusByServerId: { ...state.machineListStatusByServerId, 'home-a': 'idle' } }));
        const listed = resolveMachineDisplayNames([first, second]).get(first.id);
        expect(listed).toContain(' · ');
        const rendered = await renderHook(() => useNewSessionScreenSimplePanelProps(buildParams({ selectedMachine: first })));
        expect(rendered.getCurrent().machineName).toBe(listed);
        await rendered.unmount();
    });

    it('preserves the naming owner distinction between locked and unnamed Machine records', async () => {
        const rendered = await renderHook((params: Params) => useNewSessionScreenSimplePanelProps(params), {
            initialProps: buildParams({ selectedMachine: { id: 'machine-a', metadata: null,
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } }),
        });

        expect(rendered.getCurrent().machineName).toBe('machine.lockedMachine');
        await rendered.rerender(buildParams({ selectedMachine: { id: 'machine-a', metadata: {} } }));
        expect(rendered.getCurrent().machineName).toBe('machine.unnamedMachine');
        await rendered.unmount();
    });
});
