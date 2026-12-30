import { afterEach, describe, expect, it, vi } from 'vitest';

import * as blockSplitter from '../streaming/splitMarkdownIntoBlockSources';
import { reuseUnchangedMarkdownRenderSegments } from './reuseUnchangedMarkdownRenderSegments';
import { splitMarkdownRenderSegments } from './splitMarkdownRenderSegments';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('splitMarkdownRenderSegments incremental streaming prefix reuse', () => {
    it('parses only the active streaming tail when settled prefix blocks are unchanged and matches a full parse identically', () => {
        const settledPrefix = [
            '# Architecture Overview',
            '',
            'Here is a detailed paragraph explaining the system design before the code block.',
            '',
            '```ts',
            'export function computeHash(input: Uint8Array): string {',
            '  let acc = 2166136261;',
            '  for (let i = 0; i < input.length; i++) {',
            '    acc ^= input[i]!;',
            '    acc = Math.imul(acc, 16777619);',
            '  }',
            '  return (acc >>> 0).toString(16);',
            '}',
            '```',
            '',
            '| Metric | Before | After |',
            '| --- | --- | --- |',
            '| Latency | 837 ms | 12 ms |',
            '| FPS | 29.5 | 60.0 |',
            '',
        ].join('\n');

        let currentMarkdown = `${settledPrefix}Streaming tail start`;
        let previousSegments = splitMarkdownRenderSegments({
            markdown: currentMarkdown,
            streamingMode: 'streaming',
            streamingRepair: 'prepared',
        });

        const spy = vi.spyOn(blockSplitter, 'splitMarkdownIntoBlockSources');

        for (let step = 1; step <= 6; step += 1) {
            currentMarkdown += ` delta-${step}`;
            const incremental = splitMarkdownRenderSegments({
                markdown: currentMarkdown,
                streamingMode: 'streaming',
                streamingRepair: 'prepared',
                previousSegments,
            });
            // Compare against a fresh full parse (without previousSegments)
            spy.mockClear();
            const parsedTailOnly = splitMarkdownRenderSegments({
                markdown: currentMarkdown,
                streamingMode: 'streaming',
                streamingRepair: 'prepared',
                previousSegments,
            });
            expect(spy).toHaveBeenCalledTimes(1);
            const parsedInput = spy.mock.calls[0]?.[0] ?? '';
            // Incremental streaming MUST only parse the tail, NOT the whole settled prefix!
            expect(parsedInput.length).toBeLessThan(settledPrefix.length / 2);

            spy.mockClear();
            const freshFull = splitMarkdownRenderSegments({
                markdown: currentMarkdown,
                streamingMode: 'streaming',
                streamingRepair: 'prepared',
            });
            expect(parsedTailOnly).toEqual(freshFull);
            // Settled prefix segments retain exact object identity
            for (let i = 0; i < previousSegments.length - 1; i += 1) {
                expect(incremental[i]).toBe(previousSegments[i]);
            }
            // Also verify metadata survives reuseUnchangedMarkdownRenderSegments array wrapping (MarkdownViewRenderer path)
            previousSegments = reuseUnchangedMarkdownRenderSegments(previousSegments, incremental);
        }
    });

    it('keeps headings and rules separate from prose as an item streams in', () => {
        const prefix = 'Intro\n\n- Start\n  continues\n\n  # Notes\n  Paragraph\n\n  ***\n  ';
        for (const streamingMode of ['static', 'streaming'] as const) {
            const segments = splitMarkdownRenderSegments({ markdown: prefix + 'After the rule', streamingMode });
            expect(segments.map(segment => segment.type === 'enriched-markdown' ? segment.renderMarkdown ?? segment.markdown : segment.markdown).join('\n')).toContain(
                '- Start continues\n\n  # Notes\n  Paragraph\n\n  ***\n  After the rule',
            );
        }
    });

    it('falls back to a full parse when a newly appended tail introduces a link reference definition', () => {
        const prefix = [
            'Check the [guide][docs] for details.',
            '',
            '```js',
            'console.log("ok");',
            '```',
            '',
        ].join('\n');

        const initial = splitMarkdownRenderSegments({
            markdown: `${prefix}More notes`,
            streamingMode: 'streaming',
            streamingRepair: 'prepared',
        });

        const withRefDef = `${prefix}More notes\n\n[docs]: https://example.com/guide`;
        const incremental = splitMarkdownRenderSegments({
            markdown: withRefDef,
            streamingMode: 'streaming',
            streamingRepair: 'prepared',
            previousSegments: initial,
        });
        const full = splitMarkdownRenderSegments({
            markdown: withRefDef,
            streamingMode: 'streaming',
            streamingRepair: 'prepared',
        });
        expect(incremental).toEqual(full);
    });
});
