import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { SideChatLauncherReserveContext } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const { PhoneTabNavRowLine, PhoneTabNavRowProvider } = await import('./phoneTabNavRow');

// Outside a Side Chat host offering it a place, the launcher floats in the row's corner: the row keeps its room at the
// end, after the shell's controls (with a host, SideChatHost.phoneLauncherPlacement holds it in the row instead).
it('ends the phone shell controls before the floating Side Chat launcher', async () => {
    const launcherReservePx = 36;
    const screen = await renderScreen(
        <SideChatLauncherReserveContext.Provider value={launcherReservePx}>
            <PhoneTabNavRowProvider leading={<View />} trailing={<View testID="account-control" />}>
                <PhoneTabNavRowLine testID="phone-nav" />
            </PhoneTabNavRowProvider>
        </SideChatLauncherReserveContext.Provider>,
    );
    const row = screen.findHostByTestId('phone-nav')!;
    const room = screen.findHostByTestId('phone-nav-side-chat-reserve')!;
    expect(row.findAll(node => node === room)).toHaveLength(1);
    expect(StyleSheet.flatten(room.props.style).width + (StyleSheet.flatten(row.props.style).gap ?? 0)).toBe(launcherReservePx);

    const without = await renderScreen(
        <PhoneTabNavRowProvider leading={<View />} trailing={<View />}>
            <PhoneTabNavRowLine testID="phone-nav" />
        </PhoneTabNavRowProvider>,
    );
    expect(without.findHostByTestId('phone-nav-side-chat-reserve')).toBeNull();
});
