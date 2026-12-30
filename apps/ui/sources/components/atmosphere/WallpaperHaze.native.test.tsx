import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import type { BackdropRenderRequest } from './backdropCanvas.types';
import type { PictureRecord } from './pictureStore.types';
import { WALLPAPER_HAZE_LAYERS } from './wallpaperHazeModel';
import { WallpaperHaze } from './WallpaperHaze.native';

const boundary = vi.hoisted(() => ({
    backdrops: [] as BackdropRenderRequest[],
    hazes: [] as { width: number; height: number }[],
    failure: null as 'acquire' | 'render' | null,
    pixels: { w: 1, h: 1, rgba: new Uint8ClampedArray([10, 20, 30, 255]) },
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
// The secondary raster runtime and native image handles are unavailable in the host test.
vi.mock('./renderBackdrop.native', () => ({
    NATIVE_TONE_SIDE: 16,
    acquireNativeBackdrop: (request: BackdropRenderRequest) => {
        boundary.backdrops.push(request);
        const promise = boundary.failure === 'acquire'
            ? Promise.reject(new Error('Picture disappeared'))
            : Promise.resolve(`native:${boundary.backdrops.length}:${request.width}x${request.height}`);
        return { promise, release() {} };
    },
    renderNativeWallpaperHaze: async (_source: unknown, size: { width: number; height: number }) => {
        boundary.hazes.push(size);
        if (boundary.failure === 'render') throw new Error('Skia could not render the haze');
        return { dispose() {} };
    },
    readNativePicturePixels: async () => boundary.pixels,
}));

beforeEach(() => { boundary.backdrops.length = 0; boundary.hazes.length = 0; boundary.failure = null; vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

it('renders one settled resize instead of rasterizing every native resize arrival', async () => {
    const source: PictureRecord = { localId: 'cached', kind: 'builtin', data: 'cached', size: 1, createdAtMs: 1 };
    const props = { source, size: { width: 800, height: 600 }, focus: { x: 0.5, y: 0.5 },
        haze: { layers: WALLPAPER_HAZE_LAYERS, veil: null, ink: 'theme' as const },
        job: { look: 'original', theme: 'light', page: [245, 245, 245] },
    } satisfies React.ComponentProps<typeof WallpaperHaze>;
    const screen = await renderScreen(<WallpaperHaze {...props} />);
    boundary.backdrops.length = 0; boundary.hazes.length = 0;
    for (let offset = 1; offset <= 100; offset++) {
        await screen.update(<WallpaperHaze {...props} size={{ width: 800 + offset, height: 600 }} focus={{ x: 0.5 + offset / 1000, y: 0.5 }} />);
    }
    expect(boundary.backdrops).toHaveLength(0);
    expect(boundary.hazes).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(120); });
    expect(boundary.backdrops).toHaveLength(1);
    expect(boundary.backdrops[0]?.width).toBe(225);
    expect(boundary.hazes.length).toBeGreaterThan(0);
    expect(boundary.hazes.length).toBeLessThanOrEqual(2);
    expect(boundary.hazes.every(size => size.width === 900 && size.height === 600)).toBe(true);
    await screen.unmount();
    expect(vi.getTimerCount()).toBe(0);
});

it.each(['acquire', 'render'] as const)('keeps the picture usable when native haze %s fails and recovers on a later picture', async (failure) => {
    const onRendered = vi.fn();
    const scene = (localId: string, width: number) => (
        <>
            <View testID="picture" />
            <WallpaperHaze
                source={{ localId, kind: 'builtin', data: localId, size: 1, createdAtMs: 1 }}
                size={{ width: 800, height: 600 }}
                focus={{ x: width, y: 0.5 }}
                haze={{ layers: WALLPAPER_HAZE_LAYERS, veil: null, ink: 'theme' }}
                job={{ look: 'original', theme: 'light', page: [245, 245, 245] }}
                onRendered={onRendered}
            />
        </>
    );
    const screen = await renderScreen(scene('initial', 0.5));
    expect(onRendered).toHaveBeenLastCalledWith(boundary.pixels);

    boundary.failure = failure;
    await screen.update(scene('failure', 0.6));
    expect(screen.findHostByTestId('picture')).toBeTruthy();
    expect(onRendered).toHaveBeenLastCalledWith(undefined);

    boundary.failure = null;
    await screen.update(scene('recovery', 0.7));
    expect(screen.findHostByTestId('picture')).toBeTruthy();
    expect(onRendered).toHaveBeenLastCalledWith(boundary.pixels);
});
