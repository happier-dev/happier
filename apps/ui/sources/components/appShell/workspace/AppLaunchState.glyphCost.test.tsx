/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { PLANET_MOMENT_TIMINGS } from '@happier-dev/brand/planet';
import type { GlyphSurfaceProps } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AppLaunchState, LaunchCurtain } from './AppLaunchState';

const glyphModuleEvaluated = vi.hoisted(() => vi.fn());
/** The live mark's scene, as the renderer receives it. */
const liveScene = vi.hoisted(() => ({ current: null as GlyphSurfaceProps['scene'] | null }));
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
    const original = await importOriginal<typeof import('@/components/atmosphere/glyph/GlyphSurface.web')>();
    const { createElement } = await import('react');
    return { ...original, GlyphSurface: (props: GlyphSurfaceProps) => {
        liveScene.current = props.scene;
        return createElement(original.GlyphSurface, props);
    } };
});

afterEach(() => {
    standardCleanup();
    document.documentElement.classList.remove('launch-planet');
    document.getElementById('launch-planet')?.remove();
    reducedMotion.value = false;
    glyphModuleEvaluated.mockClear();
    liveScene.current = null;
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

it('keeps reduced motion on the Still frame however long launch is held: no renderer loads and no frame is requested', async () => {
    reducedMotion.value = true;
    // The browser's frame clock: a held curtain must leave it to the app that is loading behind it.
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame');
    const screen = await renderHeldLaunch();

    expect(screen.findHostByTestId('launch-curtain')).not.toBeNull();
    expect(screen.findHostByTestId('launch-curtain-still')).not.toBeNull();
    expect(screen.findHostByTestId('launch-curtain-live')).toBeNull();
    expect(glyphModuleEvaluated).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
});

it('opens on the empty canvas and loads the live mark\'s renderer at once, during the grace', async () => {
    const screen = await renderHeldLaunch();

    expect(screen.findHostByTestId('launch-curtain')).not.toBeNull();
    // No Still frame: the page's first frames are the canvas, and a fast launch never shows a mark at all.
    expect(screen.findHostByTestId('launch-curtain-still')).toBeNull();
    expect(glyphModuleEvaluated).toHaveBeenCalled();
    expect(screen.findHostByTestId('launch-curtain-live')).not.toBeNull();
});

it('draws nothing through the grace, then decodes the grey mark in on its first frame after it', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    await renderHeldLaunch();
    const scene = liveScene.current!;
    expect(scene).toBeTypeOf('function');
    const sceneAt = (seconds: number) => (scene as Exclude<typeof scene, readonly unknown[]>)(seconds, 'ready');

    now.mockReturnValue(1_000 + PLANET_MOMENT_TIMINGS.L4.GRACE * 1_000 - 10);
    expect(sceneAt(41.24)).toEqual([]);
    now.mockReturnValue(1_000 + PLANET_MOMENT_TIMINGS.L4.GRACE * 1_000 + 10);
    // The renderer's clock is its own: the decode starts at its first frame after the grace, whatever that clock reads.
    const [mark, ...rest] = sceneAt(41.26);
    expect(mark).toMatchObject({ kind: 'planet', assemble: { startS: 41.26 } });
    expect(rest.some((layer) => layer.kind === 'front')).toBe(true);
    expect(mark!.kind === 'planet' && mark!.tone?.colour).toBe(0);
    // Half a decode later the front is still on its way; once the decode is done the mark stands whole.
    expect(sceneAt(41.66).some((layer) => layer.kind === 'front')).toBe(true);
    expect(sceneAt(42.2).some((layer) => layer.kind === 'front')).toBe(false);
});

it('carries the HTML shell\'s planet into its Still frame, so the planet fades with the curtain under its words', async () => {
    reducedMotion.value = true;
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
