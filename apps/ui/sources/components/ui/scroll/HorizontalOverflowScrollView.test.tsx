import React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

async function renderSelectableTextInScroller(
    os: 'android' | 'ios' | 'web',
    props: Readonly<{ keepNativeTextSelection?: boolean; showsHorizontalScrollIndicator?: boolean }> = {},
) {
    vi.resetModules();
    let updateScreenReader: ((enabled: boolean) => void) | undefined;
    vi.doMock('react-native', async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { OS: os },
            AccessibilityInfo: {
                isScreenReaderEnabled: async () => false,
                addEventListener: (_name: string, listener: (enabled: boolean) => void) => {
                    updateScreenReader = listener;
                    return { remove() {} };
                },
            },
            Text: (textProps: any) => React.createElement('RNText', textProps, textProps.children),
        });
    });
    const { HorizontalOverflowScrollView } = await import('./HorizontalOverflowScrollView');
    // 0.3 owns selectability in shared presentation; the app Text adapter consumes this same owner.
    const { HappierText: Text } = await import('@happier-dev/plugin-ui/presentation');

    const screen = await renderScreen(
        <HorizontalOverflowScrollView {...props} testID="wide-content">
            <Text selectable>wide content</Text>
        </HorizontalOverflowScrollView>,
    );
    const scroll = screen.findAllByTestId('wide-content').find(node => typeof node.type === 'string');
    return {
        scroll,
        setScreenReaderEnabled: (enabled: boolean) => act(() => updateScreenReader?.(enabled)),
        selectable: screen.findByType('RNText' as any).props.selectable,
        nativeScroller: screen.findAllByType('ScrollView' as any).length === 1,
    };
}

describe('HorizontalOverflowScrollView (native text selection)', () => {
    it('suppresses native selection of descendant text on Android, where it fights the horizontal drag', async () => {
        const result = await renderSelectableTextInScroller('android');
        expect(result.nativeScroller).toBe(true);
        expect(result.selectable).toBe(false);
    });

    it('keeps descendant text selectable on iOS and web', async () => {
        expect((await renderSelectableTextInScroller('ios')).selectable).toBe(true);
        expect((await renderSelectableTextInScroller('web')).selectable).toBe(true);
    });

    it('keeps the iOS visual scroll cue and removes indicator announcements while VoiceOver is active', async () => {
        const { scroll, selectable, setScreenReaderEnabled } = await renderSelectableTextInScroller('ios', { showsHorizontalScrollIndicator: true });
        expect(scroll?.props).toMatchObject({ horizontal: true, showsHorizontalScrollIndicator: true, showsVerticalScrollIndicator: false });

        setScreenReaderEnabled(true);
        expect(scroll?.props).toMatchObject({
            horizontal: true,
            showsHorizontalScrollIndicator: false,
            showsVerticalScrollIndicator: false,
        });
        expect(scroll?.props.accessibilityElementsHidden).not.toBe(true);
        expect(selectable).toBe(true);

        setScreenReaderEnabled(false);
        expect(scroll?.props.showsHorizontalScrollIndicator).toBe(true);
    });

    it('keeps the requested horizontal scrollbar on web', async () => {
        const { scroll } = await renderSelectableTextInScroller('web', { showsHorizontalScrollIndicator: true });
        expect(scroll?.props).toMatchObject({ horizontal: true, showsHorizontalScrollIndicator: true });
    });

    it('keeps descendant text selectable on Android when the owner opts out of suppression', async () => {
        expect((await renderSelectableTextInScroller('android', { keepNativeTextSelection: true })).selectable).toBe(true);
    });
});
