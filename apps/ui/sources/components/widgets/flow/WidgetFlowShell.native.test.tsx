import * as React from 'react';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { OverlayPortalHost, OverlayPortalProvider } from '@/components/ui/popover/OverlayPortal';
import { renderScreen } from '@/dev/testkit';

import { WidgetSheetShell } from './WidgetFlowShell';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

it('opens a widget sheet above the screen even when its trigger is in a clipped row', async () => {
    const onClose = vi.fn();
    function Screen() {
        const [open, setOpen] = React.useState(true);
        return <OverlayPortalProvider>
            <View testID="screen-content">
                <OverlayPortalProvider scope="local">
                    <View testID="clipped-row" style={{ height: 32, overflow: 'hidden' }}>
                        {open && <WidgetSheetShell title="Daily usage" testID="daily-menu" heading={{}}
                            onRequestClose={() => { onClose(); setOpen(false); }}>
                            <Text testID="ask-agent">Ask an agent</Text>
                        </WidgetSheetShell>}
                    </View>
                    <OverlayPortalHost />
                </OverlayPortalProvider>
            </View>
            <OverlayPortalHost />
        </OverlayPortalProvider>;
    }

    const screen = await renderScreen(<Screen />);
    const action = screen.findByTestId('ask-agent');
    expect(action).not.toBeNull();
    let node = action?.parent ?? null;
    const ancestors: string[] = [];
    while (node) {
        if (typeof node.props.testID === 'string') ancestors.push(node.props.testID);
        node = node.parent;
    }
    expect(ancestors).not.toContain('screen-content');

    await screen.pressByTestIdAsync('daily-menu.done');
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.findByTestId('daily-menu')).toBeNull();
});
