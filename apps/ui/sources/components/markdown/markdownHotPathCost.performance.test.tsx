import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const unistylesSpy = vi.hoisted(() => ({
    calls: 0,
    proxyEachCall: false,
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const base = await createUnistylesMock();
    return {
        ...base,
        useUnistyles: () => {
            unistylesSpy.calls += 1;
            const current = base.useUnistyles();
            if (!unistylesSpy.proxyEachCall) return current;
            // Real Unistyles 3 returns fresh proxy wrappers around theme.colors on every render.
            return {
                ...current,
                theme: {
                    ...current.theme,
                    colors: new Proxy(current.theme.colors, {}),
                },
            };
        },
    };
});

vi.mock('react-native-enriched-markdown/src/EnrichedMarkdownTextNativeComponent.ts', () => ({ default: 'NativeMarkdownText' }));
vi.mock('react-native-enriched-markdown/src/EnrichedMarkdownNativeComponent.ts', () => ({ default: 'NativeGithubMarkdown' }));
vi.mock('react-native-enriched-markdown', async () => await vi.importActual<typeof import('react-native-enriched-markdown')>(
    'react-native-enriched-markdown/src/native/EnrichedMarkdownText',
));

const { EnrichedMarkdownText: EnrichedNativeWrapper } = await import('react-native-enriched-markdown');
const { EnrichedMarkdownTextAdapter } = await import('./enriched/EnrichedMarkdownTextAdapter');
const { MarkdownViewRenderer } = await import('./rendering/MarkdownViewRenderer');
const { splitMarkdownRenderSegments } = await import('./rendering/splitMarkdownRenderSegments');
const { CodeBlockView } = await import('@/components/ui/code/blocks/CodeBlockView');
const { tokenizeSimpleSyntaxText } = await import('@/components/ui/code/tokenization/simpleSyntaxTokenizer');
const { storage } = await import('@/sync/domains/state/storage');

const originalPlatform = Platform.OS;

afterEach(() => {
    standardCleanup();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
    unistylesSpy.calls = 0;
    unistylesSpy.proxyEachCall = false;
    vi.restoreAllMocks();
});

describe('markdown & code-block hot-path cost contracts', () => {
    it('shares one cached native markdownStyle across 40 mounted rows with no per-row JSON.stringify churn even under fresh Unistyles proxies', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
        unistylesSpy.proxyEachCall = true;
        unistylesSpy.calls = 0;
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const rows = Array.from({ length: 40 }, (_, index) => (
            <EnrichedMarkdownTextAdapter
                key={`row-${index}`}
                markdown={`## Answer ${index}\n\nSome **markdown** prose with \`code\`.`}
                profile="assistant"
                selectable
                streamingAnimated={false}
                agentTexMath={false}
            />
        ));

        const screen = await renderScreen(<>{rows}</>);
        const wrappers = screen.tree.root.findAllByType(EnrichedNativeWrapper);
        expect(wrappers).toHaveLength(40);

        const firstStyle = wrappers[0]!.props.markdownStyle;
        const firstContainerStyle = wrappers[0]!.props.containerStyle;
        // Every ordinary native row shares one cached style bundle and referenceChips payload.
        expect(wrappers.every((node) => node.props.markdownStyle === firstStyle)).toBe(true);
        expect(wrappers.every((node) => node.props.containerStyle === firstContainerStyle)).toBe(true);
        // Empty-reference chip payload is serialized at most once for the shared style, not 40 times.
        expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(2);
        // One useUnistyles subscription per EnrichedMarkdownTextAdapter (not 3 per row).
        expect(unistylesSpy.calls).toBeLessThanOrEqual(45);
    });

    it('omits onLayout from MarkdownViewRenderer content view when neither placeholder nor source-range observer is active', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
        const screen = await renderScreen(
            <MarkdownViewRenderer
                markdown="Hello **world**"
                selectable
                profile="assistant"
                streamingMode="static"
                streamingAnimated={false}
                sourceMarkKind="find"
                agentTexMath={false}
            />,
        );

        const contentView = screen.findByTestId('markdown-static-render-content');
        expect(contentView).not.toBeNull();
        expect(contentView?.props.onLayout).toBeUndefined();
    });

    it('retains 200 typical static transcript messages in the segment cache across scroll reversals', () => {
        const messages = Array.from({ length: 200 }, (_, index) => (
            `## Section ${index}\n\nBody paragraph ${index} with **bold** and \`inline_${index}\`.\n\n- item a\n- item b`
        ));
        const firstPass = splitMarkdownRenderSegments({ markdown: messages[0]!, streamingMode: 'static' });
        for (let index = 1; index < messages.length; index += 1) {
            splitMarkdownRenderSegments({ markdown: messages[index]!, streamingMode: 'static' });
        }
        const revisited = splitMarkdownRenderSegments({ markdown: messages[0]!, streamingMode: 'static' });
        expect(revisited).toBe(firstPass);
    });

    it('resolves theme once per native CodeBlockView rather than once per highlighted line', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
        storage.getState().applySettingsLocal({ filesDiffSyntaxHighlightingMode: 'simple' });
        const code = Array.from({ length: 25 }, (_, i) => `const value_${i} = compute(${i}, "str_${i}"); // line ${i}`).join('\n');

        unistylesSpy.calls = 0;
        const screen = await renderScreen(
            <CodeBlockView code={code} language="typescript" scrollTestID="perf-code" />,
        );
        expect(JSON.stringify(screen.tree.toJSON())).toContain('value_24');
        // Baseline called useUnistyles 107 times for 25 lines (2x per SimpleSyntaxHighlighter + 2x per AppText + frame).
        // Resolving syntax styles once per CodeBlockView eliminates the 50 per-line SimpleSyntaxHighlighter calls (<= 62).
        expect(unistylesSpy.calls).toBeLessThanOrEqual(62);
    });

    it('tokenizes TypeScript lines accurately without per-line keyword Set reconstruction', () => {
        const lines = Array.from({ length: 100 }, (_, i) => `export async function fn${i}(x: number) { return x + ${i}; // ok }`);
        const OriginalSet = globalThis.Set;
        let setConstructs = 0;
        class TrackedSet<T> extends OriginalSet<T> {
            constructor(values?: readonly T[] | Iterable<T> | null) {
                super(values);
                setConstructs += 1;
            }
        }
        vi.stubGlobal('Set', TrackedSet);
        try {
            const tokens = tokenizeSimpleSyntaxText({ text: lines.join('\n'), language: 'typescript' });
            expect(tokens.some((t) => t.type === 'keyword' && t.text === 'export')).toBe(true);
            expect(tokens.some((t) => t.type === 'keyword' && t.text === 'async')).toBe(true);
            expect(tokens.some((t) => t.type === 'keyword' && t.text === 'function')).toBe(true);
            expect(tokens.some((t) => t.type === 'number' && t.text === '99')).toBe(true);
            expect(tokens.some((t) => t.type === 'comment' && t.text === '// ok }')).toBe(true);
            // Module-scope keyword sets mean zero Set allocations during tokenization.
            expect(setConstructs).toBe(0);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
