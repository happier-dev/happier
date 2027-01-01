import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { ImageWell } from './ImageWell';

// Native image drawing is the boundary; the preview owner and its size guard stay real.
vi.mock('expo-image', () => ({ Image: (props: object) => React.createElement('DecodedImage', props) }));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

describe('ImageWell without a picture', () => {
    it('shows loading until the renderer finishes drawing the picture', async () => {
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <ImageWell testID="well" kind="image" title="hero.png" alphaCapable={false} layout="inline"
                source={{ enabled: true, source: { kind: 'uri', uri: 'file:///cache/hero.png' } }} />
        </InjectedAuthProvider>);
        try {
            const picture = screen.findByType('DecodedImage');
            expect(screen.findHostByTestId('well-loading')).toBeTruthy();

            await act(async () => picture.props.onLoad({ source: { width: 40, height: 30 } }));
            expect(screen.findHostByTestId('well-loading')).toBeFalsy();
            expect(screen.findByType('DecodedImage').props.source.uri).toBe('file:///cache/hero.png');
        } finally { await screen.unmount(); }
    });

    it('draws new SVG text after the previous SVG failed to decode', async () => {
        const bytes = new Uint8Array();
        const render = (svgText: string) => <InjectedAuthProvider credentials={null}>
            <ImageWell testID="well" kind="svg" title="drawing.svg" alphaCapable layout="inline" svgText={svgText}
                source={{ enabled: true, source: { kind: 'bytes', bytes, name: 'drawing.svg' }, mimeType: 'image/svg+xml', sizeBytes: bytes.length }} />
        </InjectedAuthProvider>;
        const screen = await renderScreen(render('<svg width="20" height="10"><script/></svg>'));
        try {
            await act(async () => {
                screen.findHostByTestId('well')?.props.onLayout({ nativeEvent: { layout: { width: 200, height: 100 } } });
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Retry'));
            await screen.update(render('<svg width="24" height="16"><circle cx="8" cy="8" r="4"/></svg>'));
            await vi.waitFor(() => expect(screen.findHostByTestId('well-picture')).toBeTruthy());
            expect(screen.getTextContent()).not.toContain('Retry');
        } finally { await screen.unmount(); }
    });

    it('says an over-budget image is too large and offers no retry', async () => {
        const bytes = new Uint8Array(4096);
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <ImageWell testID="well" kind="image" title="hero.png" alphaCapable={false} layout="inline"
                source={{ enabled: true, source: { kind: 'bytes', bytes, name: 'hero.png' }, mimeType: 'image/png', sizeBytes: 4096, maxBytes: 1024 }} />
        </InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Too large to preview'));
            const text = screen.getTextContent();
            expect(text).not.toContain("Couldn't load");
            expect(text).not.toContain('Retry');
        } finally { await screen.unmount(); }
    });
});
