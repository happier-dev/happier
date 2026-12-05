/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { STILL_WAITING_AFTER_MS } from '@/components/ui/surfaces/SurfaceStateCard';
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
    document.getElementById('launch-planet')?.remove();
    reducedMotion.value = false;
    glyphModuleEvaluated.mockClear();
    vi.restoreAllMocks();
    vi.useRealTimers();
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

it.each([false, true])('stays on its Still frame while launch is held (reduced motion %s): no renderer loads and no frame is requested', async reduced => {
    reducedMotion.value = reduced;
    // The browser's frame clock: a held curtain must leave it to the app that is loading behind it.
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame');
    const screen = await renderHeldLaunch();

    expect(screen.findHostByTestId('launch-curtain')).not.toBeNull();
    expect(screen.findHostByTestId('launch-curtain-still')).not.toBeNull();
    expect(screen.findHostByTestId('launch-curtain-live')).toBeNull();
    expect(glyphModuleEvaluated).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
});

/** The launch has been held for as long as any surface waits before it says it is still waiting. */
async function holdPastStillWaiting() {
    await act(async () => { vi.advanceTimersByTime(STILL_WAITING_AFTER_MS); });
    await vi.dynamicImportSettled();
    await act(async () => {});
}

it('moves once a held launch is still waiting: the live Loading planet loads over its Still frame', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const screen = await renderHeldLaunch();
    await act(async () => { vi.advanceTimersByTime(STILL_WAITING_AFTER_MS - 1_000); });
    await vi.dynamicImportSettled();
    expect(glyphModuleEvaluated).not.toHaveBeenCalled();

    await holdPastStillWaiting();

    expect(glyphModuleEvaluated).toHaveBeenCalled();
    expect(screen.findHostByTestId('launch-curtain-live')).not.toBeNull();
    // Until the live planet has painted, the Still frame stays in the same rect.
    expect(screen.findHostByTestId('launch-curtain-still')).not.toBeNull();
});

it('keeps reduced motion on the Still frame however long launch is held', async () => {
    reducedMotion.value = true;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const screen = await renderHeldLaunch();
    await holdPastStillWaiting();

    expect(screen.findHostByTestId('launch-curtain-still')).not.toBeNull();
    expect(screen.findHostByTestId('launch-curtain-live')).toBeNull();
    expect(glyphModuleEvaluated).not.toHaveBeenCalled();
});

it('carries the HTML shell\'s planet into its Still frame, so the planet fades with the curtain under its words', async () => {
    const shellPlanet = document.createElement('div');
    shellPlanet.id = 'launch-planet';
    document.body.appendChild(shellPlanet);
    // The Still frame's host element, as the browser would give the curtain.
    const stillHost = document.createElement('div');
    await renderHeldLaunch({
        createNodeMock: element => element.props['data-testid'] === 'launch-curtain-still' ? stillHost : null,
    });

    expect(shellPlanet.parentElement === stillHost).toBe(true);
});
