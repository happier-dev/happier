import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, flattenTestStyle, renderScreen } from '@/dev/testkit';

import { StoredImagePicture } from './StoredImagePicture';

const boundary = vi.hoisted(() => ({
    readFile: vi.fn<(uri: string) => Promise<Uint8Array>>(),
    decode: vi.fn(),
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('expo-image', () => ({ Image: (props: object) => React.createElement('DecodedImage', props) }));
vi.mock('expo-file-system', () => ({
    File: class {
        constructor(private readonly uri: string) {}
        bytes() { return boundary.readFile(this.uri); }
    },
}));
vi.mock('@shopify/react-native-skia', async () => {
    const skia = (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock();
    return { ...skia, Skia: { ...skia.Skia, Image: { MakeImageFromEncoded: boundary.decode } } };
});

const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=';
const previewUri = 'file:///preview-cache/tiny.png';
const hostStyle = { width: 40, height: 24, borderRadius: 3 };

afterEach(() => {
    vi.restoreAllMocks();
    Platform.OS = 'ios';
    boundary.readFile.mockReset();
    boundary.decode.mockReset();
});

describe('StoredImagePicture native pixelation', () => {
    it.each([
        { platform: 'ios', uri: previewUri, fit: 'cover', skiaFit: 'cover', scale: 1 },
        { platform: 'android', uri: tinyPng, fit: 'scale-down', skiaFit: 'scaleDown', scale: 2 },
    ] as const)('draws a still with nearest sampling on $platform', async ({ platform, uri, fit, skiaFit, scale }) => {
        Platform.OS = platform;
        boundary.readFile.mockResolvedValue(Uint8Array.from(Buffer.from(tinyPng.split(',')[1]!, 'base64')));
        const dispose = vi.fn();
        boundary.decode.mockReturnValue({ width: () => 1, height: () => 1, dispose });
        const onLoad = vi.fn();
        const onError = vi.fn();
        const screen = await renderScreen(<StoredImagePicture uri={uri} pixelated pixelatedScale={scale} contentFit={fit}
            testID="picture" accessibilityLabel="Pixel art" style={hostStyle} onLoad={onLoad} onError={onError} />);
        try {
            expect(onLoad).toHaveBeenCalledWith({ width: 1, height: 1 });
            const view = screen.findAllByType('View').find(node => typeof node.props.onLayout === 'function');
            await act(async () => view!.props.onLayout({ nativeEvent: { layout: hostStyle } }));
            const host = screen.findByTestId('picture');
            expect(host?.props).toMatchObject({ accessibilityRole: 'image', accessibilityLabel: 'Pixel art' });
            expect(flattenTestStyle(host?.props.style)).toMatchObject(hostStyle);
            expect(screen.findByType('SkiaImage').props).toMatchObject({
                fit: skiaFit, width: 40 * scale, height: 24 * scale,
                sampling: { filter: 'nearest', mipmap: 'none' },
            });
            expect(flattenTestStyle(screen.findByType('DecodedImage').props.style).opacity).toBe(0);
            expect(onError).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
        expect(dispose).toHaveBeenCalledOnce();
    });

    it.each([
        ['GIF', Buffer.from('GIF89a', 'ascii')],
        ['animated WebP', Buffer.from('524946461600000057454250565038580a00000002000000000000000000', 'hex')],
        ['animated AVIF', Buffer.from('000000186674797061766966000000006176696661766973', 'hex')],
    ])('leaves %s playback to Expo even behind a suffixless cache URI', async (_format, bytes) => {
        const uri = 'file:///preview-cache/picture';
        boundary.readFile.mockResolvedValue(Uint8Array.from(bytes));
        const screen = await renderScreen(<StoredImagePicture uri={uri} pixelated />);
        try {
            expect(screen.findByType('DecodedImage').props.source).toEqual({ uri });
            expect(boundary.readFile).toHaveBeenCalledWith(uri);
            expect(boundary.decode).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });

    it('lets Expo report the final error after Skia cannot decode a requested still', async () => {
        boundary.decode.mockReturnValue(null);
        const onError = vi.fn();
        const screen = await renderScreen(<StoredImagePicture uri={tinyPng} pixelated onError={onError} />);
        try {
            expect(boundary.decode).toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
            await act(async () => screen.findByType('DecodedImage').props.onError({ error: 'unreadable image' }));
            expect(onError).toHaveBeenCalledExactlyOnceWith('unreadable image');
        } finally { await screen.unmount(); }
    });

    it('keeps the same loaded Expo picture through zoom, Skia readiness, and return to fit', async () => {
        const pending = createDeferred<Uint8Array>();
        boundary.readFile.mockReturnValue(pending.promise);
        boundary.decode.mockReturnValue({ width: () => 1, height: () => 1, dispose: vi.fn() });
        const picture = <StoredImagePicture uri={previewUri} testID="picture" style={hostStyle} />;
        const screen = await renderScreen(picture);
        try {
            const expo = screen.findByType('DecodedImage');
            const expectShown = () => {
                expect(screen.findByType('DecodedImage')).toBe(expo);
                expect(flattenTestStyle(expo.props.style).opacity).not.toBe(0);
            };
            await act(async () => expo.props.onLoad({ source: { width: 1, height: 1 } }));
            await screen.update(React.cloneElement(picture, { pixelated: true, pixelatedScale: 2, fullResolution: true }));
            expectShown();
            await act(async () => pending.resolve(Uint8Array.from(Buffer.from(tinyPng.split(',')[1]!, 'base64'))));
            expectShown();
            expect(screen.findAllByType('SkiaImage')).toHaveLength(0);
            const view = screen.findAllByType('View').find(node => typeof node.props.onLayout === 'function');
            await act(async () => view!.props.onLayout({ nativeEvent: { layout: hostStyle } }));
            expect(screen.findByType('SkiaImage').props).toMatchObject({ width: 80, height: 48 });
            expect(screen.findByType('DecodedImage')).toBe(expo);
            expect(flattenTestStyle(expo.props.style).opacity).toBe(0);
            await screen.update(picture);
            expectShown();
            expect(screen.findAllByType('SkiaImage')).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('keeps ordinary images on Expo without reading them for Skia', async () => {
        const screen = await renderScreen(<StoredImagePicture uri={previewUri} />);
        try {
            expect(screen.findByType('DecodedImage').props.source).toEqual({ uri: previewUri });
            expect(boundary.readFile).not.toHaveBeenCalled();
            expect(boundary.decode).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });
});
