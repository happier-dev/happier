import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { ThemePreferenceTransitionHost } from './ThemePreferenceTransitionHost.native';
import { runThemePreferenceChange } from './themePreferenceTransition';

const screenshot = vi.hoisted(() => ({
    makeImage: vi.fn(async () => screenshot.image),
    captureFile: vi.fn(async () => 'file://theme-before.png'),
    image: { dispose: vi.fn(), width: () => 80, height: () => 60 },
    drawOldTheme: vi.fn(),
    clipOldTheme: vi.fn(),
    drawGlyphs: vi.fn(),
}));

// Native screenshot and Skia worklet/pictures are platform boundaries; the real clip, frame and host run beneath them.
vi.mock('react-native-view-shot', () => ({ captureRef: screenshot.captureFile, releaseCapture: vi.fn() }));
vi.mock('@/components/atmosphere/glyph/glyphAtlas.native', async () => ({
    glyphAtlas: (await import('@/dev/testkit/mocks/reactNativeSkia')).createGlyphAtlasRasterMock,
}));
vi.mock('@shopify/react-native-skia', async () => {
    const boundary = (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaGlyphMock();
    const noOp = () => {};
    const methods = <T extends object>(surface: T) => new Proxy(surface, { get: (target, key) => Reflect.get(target, key) ?? noOp });
    return {
        ...boundary,
        ClipOp: { ...boundary.ClipOp, Difference: 'difference' },
        PaintStyle: { Fill: 'fill' },
        Skia: {
            ...boundary.Skia,
            Paint: () => methods(boundary.Skia.Paint()),
            Shader: { MakeTwoPointConicalGradient: () => ({ dispose: noOp }) },
        },
        useTypeface: () => ({}),
        makeImageFromView: screenshot.makeImage,
        createPicture: (draw: (canvas: object) => void) => {
            draw(methods({ drawImageRect: screenshot.drawOldTheme, clipPath: screenshot.clipOldTheme, drawAtlas: screenshot.drawGlyphs }));
            return { dispose: noOp };
        },
    };
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ settleTimingCallbacks: true }));
afterEach(() => { vi.useRealTimers(); });

it('keeps the pre-auth wipe and composes the captured old appearance with the signed-in Horizon', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const credentials = { token: 'test-token', secret: 'test-secret' };
    const element = (signedIn: boolean) => <InjectedAuthProvider credentials={signedIn ? credentials : null}>
        <ThemePreferenceTransitionHost><>{'app-content'}</></ThemePreferenceTransitionHost>
    </InjectedAuthProvider>;
    const screen = await renderScreen(element(false), { createNodeMock: () => ({}) });
    await act(async () => screen.findAll(node => typeof node.props.onLayout === 'function')[0].props.onLayout({
        nativeEvent: { layout: { width: 240, height: 320 } },
    }));
    const change = () => runThemePreferenceChange({ currentPreference: 'light', nextPreference: 'dark',
        platform: 'ios', reduceMotion: false, systemTheme: 'light', mutation() {} });
    const pending = change();
    await flushHookEffects();
    expect(screenshot.captureFile).not.toHaveBeenCalled();
    expect(screen.findAll(node => node.props.image === screenshot.image).length).toBeGreaterThan(0);
    await act(async () => { vi.advanceTimersByTime(32); });
    await pending;
    expect(screenshot.image.dispose).toHaveBeenCalledTimes(1);

    await screen.update(element(true));
    const authenticated = change();
    await flushHookEffects();
    expect(screen.findAll(node => node.props.image === screenshot.image).length).toBeGreaterThan(0);
    await act(async () => { vi.advanceTimersByTime(32); await vi.dynamicImportSettled(); });
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(screenshot.image.dispose).toHaveBeenCalledTimes(1);
    expect(screenshot.drawOldTheme.mock.calls.some(([image]) => image === screenshot.image)).toBe(true);
    expect(screenshot.clipOldTheme.mock.calls.some(([, operation]) => operation === 'difference')).toBe(true);
    expect(screenshot.drawGlyphs).toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1000); });
    await authenticated;
    expect(screenshot.image.dispose).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    await screen.unmount();
});

it('releases the displaced reveal and lets the newest reveal finish', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const first = { ...screenshot.image, dispose: vi.fn() };
    const second = { ...screenshot.image, dispose: vi.fn() };
    screenshot.makeImage.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const screen = await renderScreen(
        <InjectedAuthProvider credentials={{ token: 'test-token', secret: 'test-secret' }}>
            <ThemePreferenceTransitionHost><>{'app-content'}</></ThemePreferenceTransitionHost>
        </InjectedAuthProvider>, { createNodeMock: () => ({}) },
    );
    await act(async () => screen.findAll(node => typeof node.props.onLayout === 'function')[0].props.onLayout({
        nativeEvent: { layout: { width: 240, height: 320 } },
    }));
    const firstChange = runThemePreferenceChange({ currentPreference: 'light', nextPreference: 'dark',
        platform: 'ios', reduceMotion: false, systemTheme: 'light', mutation() {} });
    await flushHookEffects();
    expect(screen.findAll(node => node.props.image === first).length).toBeGreaterThan(0);
    await act(async () => { vi.advanceTimersByTime(32); await vi.dynamicImportSettled(); });
    expect(first.dispose).not.toHaveBeenCalled();
    const secondChange = runThemePreferenceChange({ currentPreference: 'dark', nextPreference: 'light',
        platform: 'ios', reduceMotion: false, systemTheme: 'light', mutation() {} });
    try {
        await flushHookEffects();
        expect(first.dispose).toHaveBeenCalledOnce();
        expect(second.dispose).not.toHaveBeenCalled();
        expect(screen.findAll(node => node.props.image === second).length).toBeGreaterThan(0);

        await act(async () => { vi.advanceTimersByTime(32); await vi.dynamicImportSettled(); });
        await act(async () => { vi.advanceTimersByTime(1600); });
        expect(second.dispose).toHaveBeenCalledOnce();
        await Promise.all([firstChange, secondChange]);
        expect(first.dispose).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        await screen.unmount();
    }
});

it('avoids re-rendering the root transition host on idle layout events when no overlay is active', async () => {
    let hostCommits = 0;
    const screen = await renderScreen(
        <React.Profiler id="theme-host" onRender={() => { hostCommits += 1; }}>
            <ThemePreferenceTransitionHost><>{'app-content'}</></ThemePreferenceTransitionHost>
        </React.Profiler>,
        { createNodeMock: () => ({}) },
    );
    try {
        expect(hostCommits).toBe(1);
        const onLayout = screen.findAll(node => typeof node.props.onLayout === 'function')[0].props.onLayout;
        await act(async () => {
            for (let i = 0; i < 5; i += 1) {
                onLayout({ nativeEvent: { layout: { width: 390, height: 844 + i } } });
            }
        });
        // 5 idle root onLayout events -> 0 extra host commits (was 5 extra commits on every layout pass).
        expect(hostCommits).toBe(1);
    } finally {
        await screen.unmount();
    }
});
