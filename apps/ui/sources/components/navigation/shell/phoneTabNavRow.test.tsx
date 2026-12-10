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

it('ends the phone shell controls before the floating Side Chat launcher', async () => {
    async function trailingInset(reservePx: number): Promise<number> {
        const screen = await renderScreen(
            <SideChatLauncherReserveContext.Provider value={reservePx}>
                <PhoneTabNavRowProvider leading={<View />} trailing={<View testID="account-control" />}>
                    <PhoneTabNavRowLine testID="phone-nav" />
                </PhoneTabNavRowProvider>
            </SideChatLauncherReserveContext.Provider>,
        );
        const row = screen.findHostByTestId('phone-nav')!;
        expect(screen.findHostByTestId('account-control')).not.toBeNull();
        return (StyleSheet.flatten(row.parent!.props.style).paddingRight ?? 0)
            + (StyleSheet.flatten(row.props.style).marginRight ?? 0);
    }

    const launcherReservePx = 36;
    const insetWithoutLauncher = await trailingInset(0);
    expect(await trailingInset(launcherReservePx)).toBe(insetWithoutLauncher + launcherReservePx);
});
