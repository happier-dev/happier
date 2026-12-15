/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { takeLaunchCurtainMark } from '@/boot/launchCurtain';
import { launchMarkOrigin } from '@/boot/launchPoster';
import type { GlyphSurfaceProps } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AppLaunchState, LaunchCurtain } from './AppLaunchState';

// Its own file: the launch curtain is once per page, so its module starts fresh here.
const liveScene = vi.hoisted(() => ({ current: null as GlyphSurfaceProps['scene'] | null, width: 0, height: 0 }));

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
    createWebGlyphPainter: () => ({ ready: true, paint: () => {}, dispose: () => {} }),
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
    document.getElementById('launch-planet')?.remove();
});

/** The shell's poster as the browser lays it out once its grace has passed (layout boundary: jsdom has none). */
function showingShellPoster() {
    const poster = document.createElement('div');
    poster.id = 'launch-planet';
    poster.style.opacity = '1';
    poster.getClientRects = () => [new DOMRect(0, 0, 320, 320)] as unknown as DOMRectList;
    // Part-way through its fade-in (animation boundary: jsdom runs none).
    let finishFade = () => {};
    const finished = new Promise<void>(resolve => { finishFade = resolve; });
    poster.getAnimations = () => [{ currentTime: 400, finished }] as unknown as Animation[];
    document.body.appendChild(poster);
    return { poster, finishFade };
}

it('carries a shell poster already showing, lets it finish fading in, and continues it, whole, without decoding a second mark in; an opening carries it on whole', async () => {
    const { poster, finishFade } = showingShellPoster();
    const stillHost = document.createElement('div');
    document.body.appendChild(stillHost);
    document.documentElement.classList.add('launch-planet');
    const screen = await renderScreen(<><AppLaunchState testID="app-boot-loading" /><LaunchCurtain /></>, {
        createNodeMock: element => element.type === 'canvas' ? document.createElement('canvas')
            : element.props['data-testid'] === 'launch-curtain-still' ? stillHost : null,
    });
    await act(async () => { await vi.dynamicImportSettled(); });

    // The poster went into the curtain's Still frame, which stays until the live mark has painted over it.
    expect(poster.parentElement).toBe(stillHost);
    // While the poster is still fading in nothing replaces it: the whole live mark would jump over a faint one.
    expect(liveScene.current).toBeNull();
    await act(async () => { finishFade(); await vi.dynamicImportSettled(); });
    const origin = launchMarkOrigin(liveScene.width, liveScene.height);
    const scene = liveScene.current as Exclude<GlyphSurfaceProps['scene'], readonly unknown[]>;
    const first = scene(41.26, 'ready');
    // Its first live frame is the poster's frame: the whole mark at rest where the poster's box stands, no front.
    expect(first.some(layer => layer.kind === 'front')).toBe(false);
    expect(first[0]).toMatchObject({ kind: 'planet', geometry: { cx: origin.cx, cy: origin.cy } });
    expect(first[0]).not.toHaveProperty('assemble');
    expect(takeLaunchCurtainMark()).toMatchObject({ decodesIn: false, origin });
    await screen.unmount();
    stillHost.remove();
});
