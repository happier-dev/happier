/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { useLaunchCurtainState } from '@/boot/launchCurtain';
import { UnauthenticatedSplitShell } from '@/components/onboarding/unauthShell/UnauthenticatedSplitShell';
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

it('lets the Loading mark go when the person signs up before the Welcome planet has painted', async () => {
    const opening = { decision: 'reduced' as const, release: () => {}, recordLayout: createFirstOpenLayoutRecorder() };
    const page = (signedUp: boolean) => <>
        <FirstOpenHost opening={opening}>
            {signedUp ? <View testID="signed-in" /> : (
                <UnauthenticatedSplitShell stepId="welcome" isWelcomeStep frameWidth={1440}><View /></UnauthenticatedSplitShell>
            )}
        </FirstOpenHost>
        <CurtainProbe />
    </>;
    const screen = await renderScreen(page(false));
    const curtain = () => screen.findByTestId('curtain-probe')?.props.accessibilityLabel;
    const advancePaint = () => act(async () => {
        for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });

    await act(async () => screen.findByTestId('unauth-shell-step-transition')?.props.onLayout?.(
        { nativeEvent: { layout: { x: 0, y: 0, width: 450, height: 550 } } }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    await advancePaint();
    // Still Welcome has laid out, so the Loading mark leaves while its planet is pending.
    expect(curtain()).toBe('leaving');

    await screen.update(page(true));
    await advancePaint();
    expect(screen.findByTestId('signed-in')).toBeTruthy();
    expect(curtain()).toBe('leaving');
    await screen.unmount();
});
