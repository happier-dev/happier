import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { View } from 'react-native';
import { installNativeHostDom } from '@/dev/testkit/mocks/nativeHostDom';
import { renderScreen } from '@/dev/testkit';
import { buildCodeLinesFromFile } from '../model/buildCodeLinesFromFile';
import { CodeLinesReadingAnchor } from './CodeLinesReadingAnchor';
import { reserveScrollerBottomRoom } from './scrollCodeLineIntoView';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});

afterEach(() => vi.unstubAllGlobals());

it('restores the native reading anchor when inserted lines move the passage', async () => {
    const createNativeHost = installNativeHostDom();
    const scrollToIndex = vi.fn();
    const nativeAnchor = { current: { index: 2, offset: -7 } };
    const hostRef = React.createRef<View>();
    const view = (text: string) => (
        <CodeLinesReadingAnchor
            lines={buildCodeLinesFromFile({ text })}
            viewId="file"
            getRoot={() => hostRef.current}
            nativeAnchor={nativeAnchor}
            scrollToIndex={scrollToIndex}
        ><View ref={hostRef} /></CodeLinesReadingAnchor>
    );
    const screen = await renderScreen(view('a\nb\nreading\nd'), { createNodeMock: createNativeHost });
    await screen.update(view('inserted\na\nb\nreading\nd'));
    expect(scrollToIndex).toHaveBeenCalledWith(3, -7);
    await screen.unmount();
});

it('remembers the native reading line when the code view unmounts', async () => {
    const host = installNativeHostDom()();
    const remember = vi.fn();
    const screen = await renderScreen(
        <CodeLinesReadingAnchor
            lines={buildCodeLinesFromFile({ text: 'a\nb\nreading\nd' })}
            getRoot={() => host}
            nativeAnchor={{ current: { index: 2, offset: -7 } }}
            onRememberReadingLine={remember}
        >{null}</CodeLinesReadingAnchor>,
    );
    await screen.unmount();
    expect(remember).toHaveBeenCalledWith(3);
});

it('opens and closes the caption sheet room without a browser scroller on Android', () => {
    const releaseRoom = reserveScrollerBottomRoom(installNativeHostDom()(), 240);
    releaseRoom();
});
