/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { PLANET_MOMENT_TIMINGS } from '@happier-dev/brand/planet';
import { takeLaunchCurtainMark } from '@/boot/launchCurtain';
import { launchMarkOrigin } from '@/boot/launchPoster';
import type { GlyphSurfaceProps } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AppLaunchState, LaunchCurtain } from './AppLaunchState';

// Its own file: the launch curtain is once per page, so its module starts fresh here.
const liveScene = vi.hoisted(() => ({ current: null as GlyphSurfaceProps['scene'] | null, width: 0, height: 0 }));
const gpu = vi.hoisted(() => ({ paint: vi.fn() }));

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
// The GPU/font boundary. The real Web surface, sampler and clock still run.
vi.mock('@/components/atmosphere/glyph/glyphPainter.web', () => ({
    createWebGlyphPainter: () => ({ ready: true, paint: gpu.paint, dispose: () => {} }),
    warmWebGlyphAtlas: () => Promise.resolve(),
    paintWebStill: () => {},
    readWebGlyphAtlasDigest: () => 'atlas',
    paintCachedWebStill: () => false,
}));
vi.mock('@/components/atmosphere/glyph/GlyphSurface.web', async importOriginal => {
    const original = await importOriginal<typeof import('@/components/atmosphere/glyph/GlyphSurface.web')>();
    const { createElement } = await import('react');
    return { ...original, GlyphSurface: (props: GlyphSurfaceProps) => {
        liveScene.current = props.scene;
        liveScene.width = props.width;
        liveScene.height = props.height;
        return createElement(original.GlyphSurface, props);
    } };
});

afterEach(() => {
    standardCleanup();
    document.documentElement.classList.remove('launch-planet');
    vi.useRealTimers();
});
it('draws its mark centred on the window\'s own grid and hands that very mark to the first-open opening, leaving without a fade', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const fades = vi.fn(() => ({ finished: new Promise(() => {}), cancel: () => {} }));
    const curtainHost = document.createElement('div');
    Object.defineProperty(curtainHost, 'animate', { value: fades });
    document.documentElement.classList.add('launch-planet');
    const screen = await renderScreen(<><AppLaunchState testID="app-boot-loading" /><LaunchCurtain /></>, {
        createNodeMock: element => element.type === 'canvas'
            ? document.createElement('canvas') : element.props.testID === 'launch-curtain' ? curtainHost : null });
    await act(async () => { await vi.dynamicImportSettled(); });
    await advance(PLANET_MOMENT_TIMINGS.L4.GRACE * 1_000);
    await advance(16);
    await advance(16);
    expect(gpu.paint).toHaveBeenCalled();
    // The surface is the window; the mark stands where the shell's poster box does, on the window's grid.
    const [mark] = (liveScene.current as Exclude<GlyphSurfaceProps['scene'], readonly unknown[]>)(performance.now() / 1_000, 'ready');
    expect(liveScene.width).toBeGreaterThan(320);
    const { cx, cy } = launchMarkOrigin(liveScene.width, liveScene.height);
    expect(mark).toMatchObject({ kind: 'planet', geometry: { cx, cy } });
    // The opening takes it: where it stands and when it started decoding, on the performance clock.
    const taken = takeLaunchCurtainMark();
    expect(taken?.origin).toEqual(launchMarkOrigin(liveScene.width, liveScene.height));
    expect(taken?.decodesIn).toBe(true);
    expect(taken!.startMs).toBeLessThanOrEqual(performance.now());
    expect(taken!.startMs).toBeGreaterThan(performance.now() - 200);
    // Released, the curtain goes at once: the opening draws the same mark beneath it.
    await screen.update(<LaunchCurtain />);
    await advance(16);
    await advance(16);
    expect(fades).not.toHaveBeenCalled();
    expect(screen.findHostByTestId('launch-curtain')).toBeNull();
    await screen.unmount();
});
