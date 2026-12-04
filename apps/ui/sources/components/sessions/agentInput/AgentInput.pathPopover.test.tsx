import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The static storage graph reaches the Socket.IO transport; register its external boundary before any import.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { renderScreen, flushHookEffects } from '@/dev/testkit';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';

installAgentInputCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' }, {
            useWindowDimensions: () => ({ width: 800, height: 600, scale: 1, fontScale: 1 }),
        });
    },
});
const runtime = installSessionPaneRuntimeTestHarness();
const { storage } = await import('@/sync/domains/state/storageStore');
const initialPlacements = storage.getState().localSettings.navigationSurfacePlacementsV1;
const { AgentInput } = await import('./AgentInput');
const { Popover } = await import('@/components/ui/popover');
const { FloatingOverlay } = await import('@/components/ui/overlays/FloatingOverlay');
beforeEach(async () => {
    storage.setState({ settings: { ...storage.getState().settings,
        agentInputEnterToSend: true, agentInputActionBarLayout: 'wrap', agentInputChipDensity: 'labels',
        sessionPermissionModeApplyTiming: 'immediate' } });
    storage.setState(state => ({ localSettings: { ...state.localSettings,
        navigationSurfacePlacementsV1: { ...initialPlacements,
            composer: { orderedIds: [], placements: { resume: 'pinned' } } },
    } }));
});
afterEach(() => {
    storage.setState(state => ({ localSettings: { ...state.localSettings,
        navigationSurfacePlacementsV1: initialPlacements,
    } }));
});

describe('AgentInput (path popover)', () => {
    it('opens the machine picker for an external recovery request', async () => {
        const screen = await renderScreen(<AgentInput value="Queued prompt" placeholder="Type"
            onChangeText={() => {}} onSend={() => {}} autocompleteKinds={[]}
            autocompleteSuggestions={async () => []} machineName="Builder" openMachinePickerRequestKey="recovery-draft"
            machinePopover={{ renderContent: () => React.createElement('View', { testID: 'recovery-machine-picker' }) }}
        />, { wrapper: runtime.Wrapper, createNodeMock: () => ({
            measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(20, 20, 140, 44),
        }) });
        await flushHookEffects();
        expect(screen.findByTestId('recovery-machine-picker')).toBeTruthy();
        await screen.unmount();
    });
    it.each([
        { kind: 'path' as const, maxHeightCap: 540, maxWidthCap: 520 },
        { kind: 'machine' as const, maxHeightCap: 500, maxWidthCap: 480 },
        { kind: 'resume' as const, maxHeightCap: 460, maxWidthCap: 420 },
    ])('opens the shared content popover from the $kind chip when a $kind popover is provided', async ({ kind, maxHeightCap, maxWidthCap }) => {
        const onRoute = vi.fn();
        const config = {
            renderContent: () => React.createElement('View', { testID: `${kind}-popover-content` }),
            boundaryRef: null, maxHeightCap, maxWidthCap,
        };
        const props: Partial<React.ComponentProps<typeof AgentInput>> = kind === 'path'
            ? { pathPopover: config, onPathClick: onRoute, currentPath: '/Users/leeroy/project' }
            : kind === 'machine'
                ? { machinePopover: config, onMachineClick: onRoute, machineName: 'Builder' }
                : { resumePopover: config, onResumeClick: onRoute, resumeSessionId: null };
        const screen = await renderScreen(<AgentInput value="" placeholder="Type"
            onChangeText={() => {}} onSend={() => {}} autocompleteKinds={[]}
            autocompleteSuggestions={async () => []} {...props}
        />, {
            wrapper: runtime.Wrapper,
            // OS layout/ref measurement is the native boundary; all popover and overlay logic is real.
            createNodeMock: (element) => ({
                testID: element.props.testID,
                measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(20, 20, 140, 44),
                measure: (callback: (x: number, y: number, width: number, height: number, pageX: number, pageY: number) => void) => callback(20, 20, 140, 44, 20, 20),
            }),
        });
        await screen.pressByTestIdAsync(`agent-input-${kind}-chip`);
        await flushHookEffects();
        expect(onRoute).not.toHaveBeenCalled();
        const open = screen.root.findAllByType(Popover).find(node => node.props.open);
        expect(open).toBeDefined();
        const anchorRef = open?.props.anchorRef;
        if (!anchorRef) throw new Error('Expected the open chip popover to have an anchor ref');
        expect(anchorRef.current).not.toBeNull();
        expect(open?.props.boundaryRef).toBeNull();
        expect(open?.props.maxHeightCap).toBe(maxHeightCap);
        expect(open?.props.maxWidthCap).toBe(maxWidthCap);
        expect(screen.findByTestId(`${kind}-popover-content`)).toBeTruthy();
        expect(screen.findAllByType(FloatingOverlay).some(node => node.props.scrollEnabled === true)).toBe(true);

        // A second press closes the same intent without navigating to a fallback route.
        await screen.pressByTestIdAsync(`agent-input-${kind}-chip`);
        expect(screen.root.findAllByType(Popover).some(node => node.props.open)).toBe(false);
        expect(onRoute).not.toHaveBeenCalled();
    });
});
