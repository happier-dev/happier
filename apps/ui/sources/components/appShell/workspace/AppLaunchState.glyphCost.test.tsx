/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { markLaunchPlanet } from '@/boot/launchCurtain';
import { AppLaunchState, LaunchCurtain } from './AppLaunchState';

const glyphModuleEvaluated = vi.hoisted(() => vi.fn());
const reducedMotion = vi.hoisted(() => ({ value: false }));

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('@/hooks/ui/useReducedMotionPreference', () => ({
    useReducedMotionPreference: () => reducedMotion.value,
}));
vi.mock('@/components/atmosphere/glyph/GlyphSurface.web', async importOriginal => {
    glyphModuleEvaluated();
    return await importOriginal<typeof import('@/components/atmosphere/glyph/GlyphSurface.web')>();
});

afterEach(() => {
    standardCleanup();
    document.documentElement.classList.remove('launch-planet');
    delete document.documentElement.dataset.launchPlanet;
    document.getElementById('launch-planet')?.remove();
    reducedMotion.value = false;
    glyphModuleEvaluated.mockClear();
});

async function renderHeldLaunch(options?: Parameters<typeof renderScreen>[1]) {
    document.documentElement.classList.add('launch-planet');
    const screen = await renderScreen(
        <>
            <AppLaunchState testID="app-boot-loading" />
            <LaunchCurtain />
        </>,
        options,
    );
    await vi.dynamicImportSettled();
    return screen;
}

it('moves while launch is held: the curtain loads the live Loading planet over its Still frame', async () => {
    const screen = await renderHeldLaunch();

    expect(screen.findHostByTestId('launch-curtain')).not.toBeNull();
    expect(glyphModuleEvaluated).toHaveBeenCalled();
    expect(screen.findHostByTestId('launch-curtain-live')).not.toBeNull();
    // Until the live planet has painted, the Still frame stays in the same rect.
    expect(screen.findHostByTestId('launch-curtain-still')).not.toBeNull();
});

it('keeps reduced motion on the Still frame without loading the live renderer', async () => {
    reducedMotion.value = true;
    const screen = await renderHeldLaunch();

    expect(screen.findHostByTestId('launch-curtain-still')).not.toBeNull();
    expect(screen.findHostByTestId('launch-curtain-live')).toBeNull();
    expect(glyphModuleEvaluated).not.toHaveBeenCalled();
});

it('carries the HTML shell\'s planet into its Still frame, so the planet fades with the curtain under its words', async () => {
    const shellPlanet = document.createElement('canvas');
    shellPlanet.id = 'launch-planet';
    document.body.appendChild(shellPlanet);
    // The Still frame's host element, as the browser would give the curtain.
    const stillHost = document.createElement('div');
    await renderHeldLaunch({
        createNodeMock: element => element.props['data-testid'] === 'launch-curtain-still' ? stillHost : null,
    });

    expect(shellPlanet.parentElement === stillHost).toBe(true);
});

it('tells the shell\'s planet how the live planet has drawn', () => {
    const root = document.documentElement;
    markLaunchPlanet('ready');
    expect(root.dataset.launchPlanet).toBe('ready');
    markLaunchPlanet('still');
    expect(root.dataset.launchPlanet).toBe('still');
});
