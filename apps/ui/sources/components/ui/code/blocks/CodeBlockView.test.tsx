import React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { storage } from '@/sync/domains/state/storage';
import { CodeBlockView } from './CodeBlockView';
import { FIND_MATCH_CURRENT_TEST_ID } from '@/components/ui/text/findMarkTestIds';

function collectText(node: unknown): string {
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(collectText).join('');
    if (node && typeof node === 'object' && 'children' in node) {
        return collectText((node as { children: unknown }).children);
    }
    return '';
}

function isTextSurface(node: ReactTestInstance): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
        const hostType: unknown = parent.type;
        if (hostType === 'Text') return false;
    }
    return true;
}

const originalPlatform = Platform.OS;
const initialSettings = storage.getState().settings;
afterEach(() => {
    standardCleanup();
    storage.setState({ settings: initialSettings });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
    vi.restoreAllMocks();
});

describe('CodeBlockView (native)', () => {
    it.each(['ios', 'android'] as const)('preserves large multiline code and copy with platform-appropriate selection on %s', async (platform) => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
        storage.getState().applySettingsLocal({ filesDiffSyntaxHighlightingMode: 'off' });
        // Mirrors the reproduced Debug shape: many lines plus a very wide serialized message.
        const lines = ['{', ...Array.from({ length: 5_985 }, (_, i) => `  "message${i}": "${i === 100 ? 'x'.repeat(17_214) : 'content'}",`), '}', ''];
        const code = lines.join('\n');
        const copy = vi.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
        const screen = await renderScreen(<CodeBlockView code={code} showCopyButton scrollTestID="debug-code" />);
        const scroll = screen.findByTestId('debug-code')!;
        const texts = scroll.findAllByType('Text').filter(isTextSurface);

        expect(texts).toHaveLength(lines.length);
        expect(texts.map(node => node.props.children).join('\n')).toBe(code);
        expect(texts.every(node => node.props.selectable === (platform !== 'android'))).toBe(true);
        const restoreAuth = installSignedOutAuthForTest();
        const restoreActionLoader = await installRealActionExecutorModuleLoader();
        try {
            await pressTestInstanceAsync(screen.findByProps({ accessibilityLabel: 'Copy' }), 'native code copy');
            expect(copy).toHaveBeenCalledExactlyOnceWith(code);
        } finally {
            restoreActionLoader();
            restoreAuth();
        }
    });

    it.each(['off', 'simple'] as const)('keeps Find offsets across CRLF lines with highlighting %s', async (mode) => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        storage.getState().applySettingsLocal({ filesDiffSyntaxHighlightingMode: mode });
        const code = 'const x = 1;\r\n\r\nconst y = 2;';
        const start = code.indexOf('y');
        const screen = await renderScreen(<CodeBlockView code={code} language="typescript" findRanges={[{ start, end: start + 1, current: true }]} />);
        expect(screen.findByTestId(FIND_MATCH_CURRENT_TEST_ID)?.props.children).toBe('y');
    });

    it('preserves blank lines and tokens when syntax highlighting is enabled', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        storage.getState().applySettingsLocal({ filesDiffSyntaxHighlightingMode: 'simple' });
        const lines = ['const x = 1;', '', '// comment', ''];
        const screen = await renderScreen(<CodeBlockView code={lines.join('\r\n')} language="typescript" scrollTestID="highlighted-code" />);
        const scroll = screen.findByTestId('highlighted-code')!;
        const outerTexts = scroll.findAllByType('Text').filter(isTextSurface);
        expect(outerTexts).toHaveLength(lines.length);
        expect(outerTexts[0]!.findAllByType('Text').some(node => node.props.children === 'const')).toBe(true);
        expect(outerTexts.map(node => node.findAllByType('Text').filter(text => typeof text.props.children === 'string').map(text => text.props.children).join(''))).toEqual(lines);
    });

    it('suppresses native syntax highlighting while growing and restores it on completion without shifting CRLF Find offsets', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        storage.getState().applySettingsLocal({ filesDiffSyntaxHighlightingMode: 'simple' });
        const lines = ['const x = 1;', '', 'const y = 2;'];
        const code = lines.join('\r\n');
        const yStart = code.indexOf('y');
        const findRanges = [{ start: yStart, end: yStart + 1, current: true }];

        const screen = await renderScreen(
            <CodeBlockView code={code} language="typescript" growing scrollTestID="growing-code" findRanges={findRanges} />,
        );
        const scrollGrowing = screen.findByTestId('growing-code')!;
        const growingTexts = scrollGrowing.findAllByType('Text').filter(isTextSurface);
        expect(growingTexts).toHaveLength(lines.length);
        expect(growingTexts.every(node => node.props.selectable === true)).toBe(true);
        expect(growingTexts[0]!.findAllByType('Text').some(node => node.props.children === 'const')).toBe(false);
        expect(growingTexts.map(collectText)).toEqual(lines);
        expect(screen.findByTestId(FIND_MATCH_CURRENT_TEST_ID)?.props.children).toBe('y');

        await screen.update(
            <CodeBlockView code={code} language="typescript" growing={false} scrollTestID="growing-code" findRanges={findRanges} />,
        );
        const scrollSettled = screen.findByTestId('growing-code')!;
        const settledTexts = scrollSettled.findAllByType('Text').filter(isTextSurface);
        expect(settledTexts).toHaveLength(lines.length);
        expect(settledTexts[0]!.findAllByType('Text').some(node => node.props.children === 'const')).toBe(true);
        expect(settledTexts.map(collectText)).toEqual(lines);
        expect(screen.findByTestId(FIND_MATCH_CURRENT_TEST_ID)?.props.children).toBe('y');
    });
});
