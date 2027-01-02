// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { createMachineFixture } from '@/dev/testkit';
import { installNewSessionComponentsCommonModuleMocks } from '../components/newSessionComponentsTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installNewSessionComponentsCommonModuleMocks({
    reactNative: async () => {
        const nativeWeb = await vi.importActual<typeof import('react-native-web')>('react-native-web');
        const dimensions = () => ({ width: 390, height: 844, scale: 1, fontScale: 1 });
        return {
            ...nativeWeb,
            useWindowDimensions: dimensions,
            Dimensions: { get: dimensions, addEventListener: nativeWeb.Dimensions.addEventListener.bind(nativeWeb.Dimensions) },
        };
    },
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({
    renderItems: true,
}));

const { Pressable, Text, View } = await import('react-native');
const { AgentInputContentPopover } = await import('@/components/sessions/agentInput/components/AgentInputContentPopover');
const { useSessionMachineChoicePopover } = await import('./sessionPlacementPopovers');

it('lets the phone controller list own scrolling and choose the trailing Home without searching', async () => {
    const onChooseHome = vi.fn();
    const onBack = vi.fn();
    const away = { ...createMachineFixture({ id: 'away', active: false }), serverId: 'home', serverName: 'This Home' };

    function ControllerPicker() {
        const anchorRef = React.useRef<React.ElementRef<typeof View>>(null);
        const picker = useSessionMachineChoicePopover({
            machineGroups: [{ serverId: 'home', serverName: 'This Home', machines: [away], loading: false, signedOut: false }],
            selectedMachine: null,
            selectedServerId: 'home',
            targetServerId: 'home',
            selectMachineTarget: () => {},
            useMachinePickerSearch: true,
            bodyHeader: <Pressable testID="back-to-cloud" onPress={onBack}><Text>Back to Cursor Cloud</Text></Pressable>,
            destinations: [{
                id: 'home',
                testID: 'start-from-home',
                label: 'Start from this Home without a computer',
                subtitle: 'Content is not end-to-end encrypted',
                icon: null,
                selected: false,
                onSelect: onChooseHome,
            }],
        });
        return (
            <View>
                <View ref={anchorRef} />
                <AgentInputContentPopover open anchorRef={anchorRef} testID="controller-picker"
                    content={picker.renderContent} scrollEnabled={picker.scrollEnabled} onRequestClose={() => {}} />
            </View>
        );
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ControllerPicker />));
        const picker = document.querySelector<HTMLElement>('[data-testid="controller-picker"]');
        const list = picker?.querySelector<HTMLElement>('[data-testid="new-session-machine-list"]');
        const home = list?.querySelector<HTMLElement>('[data-testid="start-from-home"]');
        expect(home?.textContent).toContain('Start from this Home without a computer');
        // SelectionList already provides a scroll viewport. A second viewport above it
        // intercepts the same vertical gesture on the phone.
        const outerScrollers: HTMLElement[] = [];
        for (let node = list?.parentElement; node && picker?.contains(node); node = node.parentElement) {
            if (['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) outerScrollers.push(node);
        }
        expect(outerScrollers).toHaveLength(0);
        const back = list?.querySelector<HTMLElement>('[data-testid="back-to-cloud"]');
        expect(back?.textContent).toBe('Back to Cursor Cloud');
        await act(async () => back?.click());
        expect(onBack).toHaveBeenCalledOnce();
        await act(async () => home?.click());
        expect(onChooseHome).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
