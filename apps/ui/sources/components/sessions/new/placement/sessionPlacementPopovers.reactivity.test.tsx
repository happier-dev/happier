import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import type { AgentInputContentPopoverConfig } from '@/components/sessions/agentInput/components/AgentInputContentPopover';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const observedContentProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/components/sessions/new/components/NewSessionMachineSelectionContent', () => ({
    NewSessionMachineSelectionContent: (props: Record<string, unknown>) => {
        observedContentProps.push(props);
        return React.createElement('MachineSelectionStub', {
            selectedMachineId: (props.selectedMachine as { id?: string } | null)?.id ?? null,
            groupCount: Array.isArray(props.groups) ? props.groups.length : 0,
        });
    },
}));

vi.mock('@/components/sessions/new/hooks/machines/useMachinePoolSelection', () => ({
    useMachinePoolSelection: () => ({
        status: 'idle',
        selectPool: vi.fn(async () => true),
        cancelPendingSelection: vi.fn(),
    }),
}));

const { useSessionMachineChoicePopover } = await import('./sessionPlacementPopovers');

describe('useSessionMachineChoicePopover closed-popover stability and open reactivity (A5)', () => {
    afterEach(async () => {
        observedContentProps.length = 0;
        vi.restoreAllMocks();
        await standardCleanup();
    });

    it('avoids JSON.stringify and preserves config identity while closed, yet updates live when open', async () => {
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const onOpen = vi.fn();
        const machineA = createMachineFixture({ id: 'machine-a' });
        const machineB = createMachineFixture({ id: 'machine-b' });
        const scopedMachineA = { ...machineA, serverId: 'srv-1', serverName: 'Home' };
        const scopedMachineB = { ...machineB, serverId: 'srv-1', serverName: 'Home' };

        const hook = await renderHook(
            (props: { selectedMachine: typeof machineA; groupsCount: number }) =>
                useSessionMachineChoicePopover({
                    selectedMachine: props.selectedMachine,
                    selectedServerId: 'srv-1',
                    targetServerId: 'srv-1',
                    selectMachineTarget: vi.fn(),
                    machineGroups: props.groupsCount === 1
                        ? [{ serverId: 'srv-1', serverName: 'Home', machines: [scopedMachineA], loading: false, signedOut: false }]
                        : [{ serverId: 'srv-1', serverName: 'Home', machines: [scopedMachineA, scopedMachineB], loading: false, signedOut: false }],
                    recentMachines: [machineA],
                    favoriteMachineItems: [machineA],
                    onOpen,
                }),
            { initialProps: { selectedMachine: machineA, groupsCount: 1 } },
        );

        const initialConfig = hook.getCurrent();
        expect(stringifySpy).not.toHaveBeenCalled();
        expect(onOpen).not.toHaveBeenCalled();

        // Simulate keystrokes / parent re-renders with fresh array identities while popover is closed.
        await hook.rerender({ selectedMachine: machineA, groupsCount: 2 });
        expect(hook.getCurrent()).toBe(initialConfig);
        expect(stringifySpy).not.toHaveBeenCalled();
        expect(onOpen).not.toHaveBeenCalled();

        // Now render the popover content (simulating opening the Where chip).
        function PopoverHost({ config }: { config: AgentInputContentPopoverConfig }) {
            return (
                <>
                    {typeof config.renderContent === 'function'
                        ? config.renderContent({ maxHeight: 400, requestClose: vi.fn() })
                        : config.renderContent}
                </>
            );
        }
        const popover = await renderScreen(<PopoverHost config={hook.getCurrent()} />);
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(observedContentProps.at(-1)?.selectedMachine).toBe(machineA);

        // Updating selection while popover is open must re-render the open content without calling JSON.stringify!
        await hook.rerender({ selectedMachine: machineB, groupsCount: 2 });
        expect(observedContentProps.at(-1)?.selectedMachine).toBe(machineB);
        expect(stringifySpy).not.toHaveBeenCalled();

        await popover.unmount();
        await hook.unmount();
    });
});
