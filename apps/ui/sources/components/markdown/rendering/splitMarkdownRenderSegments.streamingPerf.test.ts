import { afterEach, describe, expect, it, vi } from 'vitest';

const parseStats = vi.hoisted(() => ({
    splitCalls: 0,
    totalParsedChars: 0,
    remendCalls: 0,
    totalRemendChars: 0,
}));

vi.mock('remend', async (importOriginal) => {
    const actual = await importOriginal<typeof import('remend')>();
    const realRemend = actual.default;
    const trackedRemend = ((input: string, options?: Parameters<typeof realRemend>[1]) => {
        parseStats.remendCalls += 1;
        parseStats.totalRemendChars += input.length;
        return realRemend(input, options);
    }) as typeof realRemend;
    return {
        ...actual,
        default: trackedRemend,
    };
});

vi.mock('@/components/markdown/streaming/splitMarkdownIntoBlockSources', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/markdown/streaming/splitMarkdownIntoBlockSources')>();
    return {
        ...actual,
        splitMarkdownIntoBlockSources: ((markdown: string) => {
            parseStats.splitCalls += 1;
            parseStats.totalParsedChars += markdown.length;
            return actual.splitMarkdownIntoBlockSources(markdown);
        }) as typeof actual.splitMarkdownIntoBlockSources,
    };
});

import remend from 'remend';
import { splitMarkdownRenderSegments } from './splitMarkdownRenderSegments';
import { preprocessStreamingMarkdown } from '../streaming/preprocessStreamingMarkdown';
import {
    STREAMING_INCOMPLETE_LINK_HREF,
    STREAMING_MARKDOWN_REMEND_OPTIONS,
    STREAMING_MARKDOWN_REMEND_OPTIONS_WITHOUT_LINKS,
} from '../streaming/streamingMarkdownRepairConfig';
import { sanitizeEnrichedMarkdownWithInlineReferences } from '../enriched/enrichedMarkdownLinkHandling';
import { resolveEnrichedMarkdownFlavor } from '../enriched/resolveEnrichedMarkdownFlavor';
import type { MarkdownRenderSegment } from './markdownRenderSegmentTypes';

afterEach(() => {
    parseStats.splitCalls = 0;
    parseStats.totalParsedChars = 0;
    parseStats.remendCalls = 0;
    parseStats.totalRemendChars = 0;
    vi.restoreAllMocks();
});

function buildRealistic50KbMarkdownBlocks(): string[] {
    const blocks: string[] = ['# Architecture Deep Dive & Migration Notes'];
    for (let i = 0; i < 160; i += 1) {
        if (i % 12 === 4) {
            blocks.push([
                '```typescript',
                `export function computeBatch${i}(items: readonly number[]): number {`,
                `    return items.reduce((acc, value) => acc + value * ${(i % 7) + 1}, 0);`,
                '}',
                '```',
            ].join('\n'));
        } else if (i % 20 === 9) {
            blocks.push([
                `| Metric ${i} | Baseline | Optimized |`,
                '| :--- | ---: | ---: |',
                `| Latency ${i} | ${100 + i}ms | ${5 + (i % 10)}ms |`,
                `| Memory ${i} | ${20 + i}MB | 4MB |`,
            ].join('\n'));
        } else {
            blocks.push(
                `Section ${i}: The streaming pipeline processes **incremental** updates for [module-${i}](https://example.com/docs/module-${i}) `
                + `while keeping \`block_${i}\` stable across chunk arrivals without re-parsing earlier settled paragraphs or code blocks.`,
            );
        }
    }
    return blocks;
}

describe('streaming Markdown incremental splitting cost contracts', () => {
    it('parses O(N) total characters instead of O(K*N) across 100 streaming chunks of a ~50 KB message while matching full parse identically', () => {
        const blocks = buildRealistic50KbMarkdownBlocks();
        const fullDoc = blocks.join('\n\n');
        expect(fullDoc.length).toBeGreaterThan(35_000);

        // Stream the ~50 KB document in 100 monotonically growing chunks.
        const chunkCount = 100;
        const step = Math.ceil(fullDoc.length / chunkCount);
        const chunks: string[] = [];
        for (let end = step; end < fullDoc.length; end += step) {
            chunks.push(fullDoc.slice(0, end));
        }
        chunks.push(fullDoc);

        parseStats.splitCalls = 0;
        parseStats.totalParsedChars = 0;

        let previous: MarkdownRenderSegment[] | undefined;
        const startMs = performance.now();
        for (const chunk of chunks) {
            previous = splitMarkdownRenderSegments({
                markdown: chunk,
                streamingMode: 'streaming',
                streamingRepair: 'prepared',
                previousSegments: previous,
            });
        }
        const elapsedMs = performance.now() - startMs;

        // Baseline parses every chunk from byte 0: ~50 * 40,000 = ~2,000,000+ chars!
        // Incremental tail parsing must stay bounded at <= 4x the final document length.
        expect(parseStats.splitCalls).toBe(chunks.length);
        expect(parseStats.totalParsedChars).toBeGreaterThan(0);
        expect(parseStats.totalParsedChars).toBeLessThanOrEqual(fullDoc.length * 4);

        // Exact semantic equivalence with a fresh full parse on the final document.
        const freshFull = splitMarkdownRenderSegments({
            markdown: fullDoc,
            streamingMode: 'streaming',
            streamingRepair: 'prepared',
        });
        expect(previous).toEqual(freshFull);
        expect(elapsedMs).toBeLessThan(2000);
    });

    it('matches full parse byte-for-byte on tricky streaming edge cases (late link refs, loose ordered lists, setext headings, fences, tables, options)', () => {
        const cases: readonly (readonly string[])[] = [
            // Late reference definition appended after earlier paragraphs with reference links.
            [
                'Intro paragraph with [the spec][ref-1].\n\nSecond paragraph.',
                'Intro paragraph with [the spec][ref-1].\n\nSecond paragraph.\n\nThird paragraph.',
                'Intro paragraph with [the spec][ref-1].\n\nSecond paragraph.\n\nThird paragraph.\n\n[ref-1]: https://example.com/spec',
            ],
            // Loose ordered list outline continuation completed across chunks.
            [
                '# Heading\n\n1. **First item**\n\nExplanation paragraph.',
                '# Heading\n\n1. **First item**\n\nExplanation paragraph.\n\n2. **Second item**\n\nMore details.',
                '# Heading\n\n1. **First item**\n\nExplanation paragraph.\n\n2. **Second item**\n\nMore details.\n\n## Next section\n\nPlain prose.',
            ],
            // Setext heading underline arriving on the next chunk.
            [
                'First paragraph.\n\nTitle line',
                'First paragraph.\n\nTitle line\n===',
                'First paragraph.\n\nTitle line\n===\n\nBody paragraph.',
            ],
            // Multi-chunk code fence + table + options.
            [
                'Lead paragraph.\n\n```ts\nconst a = 1;',
                'Lead paragraph.\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\n| A | B |\n| - | - |',
                'Lead paragraph.\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<options>\n<option>Yes</option>\n</options>',
            ],
            // Tight bullet list turning into a loose bullet list after blank line.
            [
                'Intro.\n\n- one\n- two',
                'Intro.\n\n- one\n- two\n\n- three',
            ],
        ];

        for (const stream of cases) {
            let previous: MarkdownRenderSegment[] | undefined;
            for (const chunk of stream) {
                const incremental = splitMarkdownRenderSegments({
                    markdown: chunk,
                    streamingMode: 'streaming',
                    streamingRepair: 'prepared',
                    previousSegments: previous,
                });
                const fresh = splitMarkdownRenderSegments({
                    markdown: chunk,
                    streamingMode: 'streaming',
                    streamingRepair: 'prepared',
                });
                const projectPositions = ({ sourceOffset, ...segment }: MarkdownRenderSegment) => ({
                    ...segment,
                    positions: sourceOffset && Array.from(
                        { length: segment.markdown.length + 1 },
                        (_, offset) => sourceOffset(offset),
                    ),
                });
                expect(incremental.map(projectPositions)).toEqual(fresh.map(projectPositions));
                previous = incremental;
            }
        }
    });

    it('detects commonmark flavor without regex line-splitting when no display math delimiter exists', () => {
        const doc = buildRealistic50KbMarkdownBlocks().join('\n\n');
        const splitSpy = vi.spyOn(String.prototype, 'split');
        try {
            expect(resolveEnrichedMarkdownFlavor(doc)).toBe('commonmark');
            expect(splitSpy).toHaveBeenCalledTimes(0);
        } finally {
            splitSpy.mockRestore();
        }
        // Display math still resolves to github flavor accurately.
        expect(resolveEnrichedMarkdownFlavor(`${doc}\n\n$$\nE = mc^2\n$$`)).toBe('github');
    });

    it('sanitizes links and images on a 50 KB document accurately', () => {
        const doc = buildRealistic50KbMarkdownBlocks().join('\n\n')
            + '\n\nInline image: ![diagram](https://evil.example/a.png) and [bad](javascript:alert(1)) and [ok](https://ok.example/path).';
        const result = sanitizeEnrichedMarkdownWithInlineReferences(doc);
        expect(result.markdown).toContain('Inline image: diagram');
        expect(result.markdown).not.toContain('https://evil.example/a.png');
        expect(result.markdown).not.toContain('javascript:alert(1)');
        expect(result.markdown).toContain('[ok](https://ok.example/path)');
    });

    it('repairs 100 streaming chunks of a ~50 KB message in O(N) remend chars instead of O(K*N) while matching full remend identically', () => {
        const blocks = buildRealistic50KbMarkdownBlocks();
        const fullDoc = blocks.join('\n\n');
        const chunkCount = 100;
        const step = Math.ceil(fullDoc.length / chunkCount);
        const chunks: string[] = [];
        for (let end = step; end < fullDoc.length; end += step) {
            chunks.push(fullDoc.slice(0, end));
        }
        chunks.push(fullDoc);

        const directFullRepair = (md: string) => {
            const first = remend(md, STREAMING_MARKDOWN_REMEND_OPTIONS);
            return first.endsWith(`](${STREAMING_INCOMPLETE_LINK_HREF})`)
                ? remend(first, STREAMING_MARKDOWN_REMEND_OPTIONS_WITHOUT_LINKS)
                : first;
        };

        parseStats.remendCalls = 0;
        parseStats.totalRemendChars = 0;

        const results: string[] = [];
        for (const chunk of chunks) {
            results.push(preprocessStreamingMarkdown(chunk));
        }

        // Baseline passed ~2,000,000+ chars to remend (5,425ms!).
        // Incremental prefix checkpointing passes only the streaming tail: <= 4x doc length.
        expect(parseStats.totalRemendChars).toBeGreaterThan(0);
        expect(parseStats.totalRemendChars).toBeLessThanOrEqual(fullDoc.length * 4);

        // Spot-check exact byte-for-byte identity against direct full remend across chunks
        // including incomplete links, incomplete bold, code fences, and final settled doc.
        for (const index of [0, 10, 25, 42, 67, 89, chunks.length - 1]) {
            expect(results[index]).toBe(directFullRepair(chunks[index]!));
        }

        // Edge cases: comparison operator, single tilde, display math, incomplete link after settled prefix.
        const settledPrefix = `${fullDoc.slice(0, 3000)}\n\n`;
        const edgeCases = [
            `${settledPrefix}- >5 items and foo~bar\n\nNext **bold and [link](https://exa`,
            `${settledPrefix}$$\nE = mc^2\n$$\n\nThen $$x = 1`,
            `${settledPrefix}Heading\n--`,
        ];
        for (const edge of edgeCases) {
            expect(preprocessStreamingMarkdown(edge)).toBe(directFullRepair(edge));
        }
    });
});
