/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { useLaunchCurtainState } from '@/boot/launchCurtain';
import { HomeUnreachablePane } from '@/components/navigation/connectionStatus/HomeUnreachablePane';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

import { FirstOpenHost } from './FirstOpenHost';
import { createFirstOpenLayoutRecorder } from './useFirstOpenBoot';

// Its own file: the launch curtain is once per page, so its module starts fresh here.
beforeEach(() => {
    document.documentElement.classList.add('launch-planet');
    setReducedMotionPreferenceOverride(true);
});
afterEach(() => {
    standardCleanup();
    setReducedMotionPreferenceOverride(null);
    document.documentElement.classList.remove('launch-planet');
});

function CurtainProbe() {
    return <View testID="curtain-probe" accessibilityLabel={useLaunchCurtainState()} />;
}

it('shows a first visitor that the Home is down instead of keeping the Loading mark over that page', async () => {
    const opening = { decision: 'reduced' as const, release: () => {}, recordLayout: createFirstOpenLayoutRecorder() };
    const screen = await renderScreen(<>
        <FirstOpenHost opening={opening}>
            <HomeUnreachablePane presentation="screen" home="home.example.test" onRetry={() => {}} />
        </FirstOpenHost>
        <CurtainProbe />
    </>);
    const laidOut = screen.root.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function');
    expect(screen.findByTestId('home-unreachable')).toBeTruthy();
    await act(async () => { for (const node of laidOut) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    await act(async () => {
        for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    expect(screen.findByTestId('curtain-probe')?.props.accessibilityLabel).toBe('leaving');
    await screen.unmount();
});
