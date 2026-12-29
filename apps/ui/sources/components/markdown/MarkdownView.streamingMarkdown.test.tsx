import React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installMarkdownCommonModuleMocks } from './markdownTestHelpers';
import { MarkdownCodeBlock } from './MarkdownCodeBlock';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';

declare global {
    // eslint-disable-next-line no-var
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

installMarkdownCommonModuleMocks();

vi.mock('./MermaidRenderer', () => ({
    MermaidRenderer: (props: Record<string, unknown>) =>
        React.createElement('MermaidRenderer', props),
}));

function textNodes(screen: Awaited<ReturnType<typeof renderScreen>>) {
    return screen
        .findAll((node) => typeof node.props?.children === 'string')
        .map((node) => String(node.props.children));
}

function visibleText(screen: Awaited<ReturnType<typeof renderScreen>>) {
    return textNodes(screen).join('');
}

async function renderStreamingMarkdown(markdown: string, props: Record<string, unknown> = {}) {
    const { MarkdownView } = await import('./MarkdownView');
    return renderScreen(
        React.createElement(MarkdownView, {
            markdown,
            streamingMode: 'streaming',
            ...props,
        }),
    );
}

describe('MarkdownView (streaming markdown)', () => {
    it('repairs incomplete bold spans before passing prose to the enriched renderer', async () => {
        const screen = await renderStreamingMarkdown('This is **half');

        const enrichedRun = screen.findByType('EnrichedMarkdownText');
        expect(enrichedRun.props.markdown).toBe('This is **half**');
    }, 60_000);

    it('renders an unfinished code fence as one code block that stays mounted when the fence closes', async () => {
        const { MarkdownView } = await import('./MarkdownView');
        const open = ['Intro', '', '```ts', 'if (ready) {', '    start();'].join('\n');
        const view = (markdown: string) => React.createElement(MarkdownView, { markdown, streamingMode: 'streaming' as const });
        const screen = await renderScreen(view(open));

        const codeBlock = screen.findByType(MarkdownCodeBlock);
        expect(codeBlock.props).toMatchObject({ language: 'ts', content: 'if (ready) {\n    start();', unclosed: true });
        expect(screen.findByType(CodeBlockView).props.growing).toBe(true);
        expect(visibleText(screen)).not.toContain('```');

        await act(async () => {
            await screen.update(view(`${open}\n}\n\`\`\``));
        });
        expect(screen.findByType(MarkdownCodeBlock)).toBe(codeBlock);
        expect(codeBlock.props.content).toBe('if (ready) {\n    start();\n}');
        expect(codeBlock.props.unclosed).toBeUndefined();
        expect(screen.findByType(CodeBlockView).props.growing).toBeFalsy();
    }, 60_000);

    it('settles an open fence when the reply finishes without a closing marker', async () => {
        const { MarkdownView } = await import('./MarkdownView');
        const markdown = ['```ts', 'const answer = 42;'].join('\n');
        const screen = await renderScreen(<MarkdownView markdown={markdown} streamingMode="streaming" />);

        const code = screen.findByType(CodeBlockView);
        expect(code.props.growing).toBe(true);
        await screen.update(<MarkdownView markdown={markdown} streamingMode="static" />);

        expect(screen.findByType(CodeBlockView)).toBe(code);
        expect(code.props.growing).toBeFalsy();
        expect(visibleText(screen)).toContain('const answer = 42;');
        await screen.unmount();
    }, 60_000);

    it('reads an unfinished patch as code instead of re-parsing it as a diff on every chunk', async () => {
        const { DiffFilesListView } = await import('@/components/ui/code/diff/DiffFilesListView');
        const screen = await renderStreamingMarkdown(['```diff', '--- a/a.ts', '+++ b/a.ts', '@@ -1 +1 @@', '-const a = 1'].join('\n'));

        expect(screen.findAllByType(DiffFilesListView)).toHaveLength(0);
        expect(screen.findByType(MarkdownCodeBlock).props.content).toContain('-const a = 1');
    }, 60_000);

    it('does not instantiate Mermaid for incomplete mermaid fences while streaming', async () => {
        const screen = await renderStreamingMarkdown(['```mermaid', 'graph TD;', 'A-->B'].join('\n'));

        expect(screen.findAllByType('MermaidRenderer')).toHaveLength(0);
        expect(screen.findByType(MarkdownCodeBlock).props).toMatchObject({ language: 'mermaid', content: 'graph TD;\nA-->B' });
        expect(visibleText(screen)).toContain('graph TD;');
    }, 60_000);

    it('keeps incomplete tables out of the table layout while streaming', async () => {
        const screen = await renderStreamingMarkdown(['| A | B |', '| --- | --- |'].join('\n'));

        expect(screen.findByTestId('markdown-table-scroll')).toBe(null);
        expect(visibleText(screen)).toContain('| A | B |');
    }, 60_000);

    it('keeps incomplete options blocks non-clickable while streaming', async () => {
        const screen = await renderStreamingMarkdown(['<options>', '<option>Run command</option>'].join('\n'));

        expect(screen.findAllByType('Pressable')).toHaveLength(0);
        expect(visibleText(screen)).toContain('Run command');
    }, 60_000);

    it.each(['static', 'streaming'] as const)('renders continuation choices through the existing option controls in %s mode', async (streamingMode) => {
        const onOptionPress = vi.fn();
        const screen = await renderStreamingMarkdown([
            '<option>Continue</option>',
            '<option>Review first</option>',
            '</options>',
        ].join('\n'), { streamingMode, onOptionPress });

        const buttons = screen.findAllByType('Pressable');
        expect(buttons).toHaveLength(2);
        expect(visibleText(screen)).not.toContain('</options>');
        await act(async () => {
            buttons[1]!.props.onPress();
        });
        expect(onOptionPress).toHaveBeenCalledWith({ title: 'Review first' });
    }, 60_000);

    it.each(['web', 'android'] as const)('copies a held reply and sends the next tap on %s', async (platform) => {
        const { Platform } = await import('react-native');
        const previousPlatform = Platform.OS;
        const { MarkdownView } = await import('./MarkdownView');
        const onOptionPress = vi.fn();
        const onOptionLongPress = vi.fn(async () => true);
        const markdown = [
            '<options>',
            '<option>Run command</option>',
            '</options>',
        ].join('\n');

        Platform.OS = platform;
        const screen = await renderScreen(
            React.createElement(MarkdownView, {
                markdown,
                onOptionPress,
                onOptionLongPress,
                selectable: true,
                profile: 'transcript',
            }),
        );

        const [optionButton] = screen.findAllByType('Pressable');
        expect(optionButton).toBeTruthy();

        try {
            await act(async () => {
                optionButton!.props.onPressIn?.();
                await optionButton!.props.onLongPress?.();
                optionButton!.props.onPressOut?.();
                // Native Pressability suppresses onPress when the hold is released.
                if (platform === 'web') optionButton!.props.onPress?.();
            });

            expect(onOptionLongPress).toHaveBeenCalledExactlyOnceWith({ title: 'Run command' });
            expect(onOptionPress).not.toHaveBeenCalled();
            expect(screen.findByTestId('markdown-option-copy-feedback:0')).toBeTruthy();

            await act(async () => {
                if (platform === 'web') optionButton!.props.onPointerDown?.({});
                optionButton!.props.onPressIn?.();
                optionButton!.props.onPressOut?.();
                optionButton!.props.onPress?.();
            });

            expect(onOptionPress).toHaveBeenCalledExactlyOnceWith({ title: 'Run command' });
        } finally {
            await screen.unmount();
            Platform.OS = previousPlatform;
        }
    }, 60_000);

    it('passes web streaming animation to enriched prose without legacy outer run wrappers', async () => {
        const screen = await renderStreamingMarkdown('Hello `code` world', { streamingAnimated: true });

        const revealNodes = screen.findAll((node) => node.props?.['data-happier-streaming-text-reveal'] === 'word');
        expect(revealNodes).toHaveLength(0);
        const markdownRevealNodes = screen.findAll((node) =>
            node.props?.['data-happier-streaming-markdown-reveal'] === 'run'
        );
        expect(markdownRevealNodes).toHaveLength(0);
        const enrichedRun = screen.findByType('EnrichedMarkdownText');
        expect(enrichedRun.props.markdown).toBe('Hello `code` world');
        // Web streaming reveal is per word, driven by the package's reveal ranges. Marking
        // the enriched CONTAINER instead makes the injected keyframe fade the whole block in
        // on every mount — including list-windowing remounts of content already on screen —
        // and CSS cannot tell that the block was already visible, so the mount guard that
        // fixed the per-word path cannot help at block granularity.
        expect(enrichedRun.props.streamingAnimation).toBe(true);
        expect(enrichedRun.props['data-happier-enriched-markdown-reveal']).toBeUndefined();
    }, 60_000);

    it('updates streamed complete code block content without remounting the code block component', async () => {
        const { MarkdownView } = await import('./MarkdownView');
        const firstMarkdown = ['```ts', 'const value = 1;', '```'].join('\n');
        const nextMarkdown = ['```ts', 'const value = 1;', 'const next = 2;', '```'].join('\n');
        const screen = await renderScreen(
            React.createElement(MarkdownView, {
                markdown: firstMarkdown,
                streamingMode: 'streaming',
                streamingAnimated: true,
            }),
        );

        const firstCodeBlock = screen.findByType(MarkdownCodeBlock);

        await act(async () => {
            await screen.update(
                React.createElement(MarkdownView, {
                    markdown: nextMarkdown,
                    streamingMode: 'streaming',
                    streamingAnimated: true,
                }),
            );
        });

        const nextCodeBlock = screen.findByType(MarkdownCodeBlock);
        expect(nextCodeBlock).toBe(firstCodeBlock);
        expect(nextCodeBlock.props.content).toBe('const value = 1;\nconst next = 2;');
    }, 60_000);
});
