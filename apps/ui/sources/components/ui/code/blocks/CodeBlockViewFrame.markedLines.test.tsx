import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { installCodeBlockCommonModuleMocks } from './codeBlockTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let platform: 'web' | 'ios' = 'web';
installCodeBlockCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Platform: { get OS() { return platform; } } });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock();
    },
});

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => {}) }));
vi.mock('@/sync/store/hooks', () => ({ useLocalSetting: () => 1 }));

const flatten = (style: unknown): Record<string, unknown> => {
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
    return style && typeof style === 'object' ? (style as Record<string, unknown>) : {};
};

describe('CodeBlockViewFrame marked lines', () => {
    it.each(['web', 'ios'] as const)('keeps the third band on the third code row at larger text size on %s', async (os) => {
        const { CodeBlockViewFrame } = await import('./CodeBlockViewFrame');
        const priorScale = storage.getState().localSettings.uiFontScale;
        platform = os;
        try {
            await act(async () => storage.getState().applyLocalSettings({ uiFontScale: 1.5 }, { persist: false }));
            const screen = await renderScreen(<CodeBlockViewFrame code={'one\ntwo\nthree'} showHeaderRow={false} scrollTestID="scaled" markedLines={[3]}>
                <React.Fragment>code</React.Fragment>
            </CodeBlockViewFrame>);
            expect(flatten(screen.findByTestId('scaled-marked-3')?.props.style)).toMatchObject({ top: 60, height: 30 });
            await act(async () => storage.getState().applyLocalSettings({ uiFontScale: 1 }, { persist: false }));
            expect(flatten(screen.findByTestId('scaled-marked-3')?.props.style)).toMatchObject({ top: 40, height: 20 });
            await screen.unmount();
        } finally {
            platform = 'web';
            await act(async () => storage.getState().applyLocalSettings({ uiFontScale: priorScale }, { persist: false }));
        }
    });
    it('draws a marked line on the failure band at that line, behind the code, and none when wrapped', async () => {
        const { CodeBlockViewFrame, CODE_BLOCK_LINE_HEIGHT } = await import('./CodeBlockViewFrame');
        const { useUnistyles } = await import('react-native-unistyles');
        const screen = await renderScreen(<CodeBlockViewFrame code={'40 a\n41 b\n42 c'} showHeaderRow={false} scrollTestID="excerpt" markedLines={[3]}>
            <React.Fragment>code</React.Fragment>
        </CodeBlockViewFrame>);
        const band = screen.findByTestId('excerpt-marked-3');
        expect(band).not.toBeNull();
        const style = flatten(band!.props.style);
        expect(style.top).toBe(2 * CODE_BLOCK_LINE_HEIGHT);
        expect(style.height).toBe(CODE_BLOCK_LINE_HEIGHT);
        expect(style.backgroundColor).toBe(useUnistyles().theme.colors.state.danger.background);
        // The scrolled content spans at least the well, so the band reaches its edge past a short line.
        const spanning = screen.tree.root.findAll((node) => flatten(node.props?.contentContainerStyle).minWidth === '100%');
        expect(spanning.length).toBeGreaterThan(0);
        // A wrapped block has no one-line rows to place a band on.
        const wrapped = await renderScreen(<CodeBlockViewFrame code={'40 a'} wrap showHeaderRow={false} scrollTestID="wrapped" markedLines={[1]}>
            <React.Fragment>code</React.Fragment>
        </CodeBlockViewFrame>);
        expect(wrapped.findByTestId('wrapped-marked-1')).toBeNull();
    }, 240_000);
});
