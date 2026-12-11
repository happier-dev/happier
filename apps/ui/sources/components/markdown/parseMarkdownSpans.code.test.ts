import { expect, it } from 'vitest';

import { parseMarkdownSpans } from './parseMarkdownSpans';

it('keeps links with multi-backtick labels clickable', () => {
    expect(parseMarkdownSpans('[``x``](https://example.com)', false)).toEqual([
        { text: '``x``', url: 'https://example.com', styles: [] },
    ]);
});

it('preserves emphasis and source offsets around a multi-backtick snippet', () => {
    const source = '**Run ``git `status` now`` here**';
    const offsets: number[] = [];
    expect(parseMarkdownSpans(source, false, {}, (_span, start) => offsets.push(start))).toEqual([
        { text: 'Run ', url: null, styles: ['bold'] },
        { text: 'git `status` now', url: null, styles: ['bold', 'code'] },
        { text: ' here', url: null, styles: ['bold'] },
    ]);
    expect(offsets).toEqual([source.indexOf('Run'), source.indexOf('git'), source.indexOf(' here')]);
});

it('keeps literal backticks when a single-backtick span ends inside a longer run', () => {
    expect(parseMarkdownSpans('`a```b``', false)).toEqual([
        { text: 'a', url: null, styles: ['code'] },
        { text: '`', url: null, styles: [] },
        { text: 'b', url: null, styles: ['code'] },
        { text: '`', url: null, styles: [] },
    ]);
});

it.each([
    ['`` `x` ``', '`x`', 3],
    ['``  x  ``', ' x ', 3],
    ['``   ``', '   ', 2],
])('preserves the displayed spaces and source offset in %s', (source, text, start) => {
    const offsets: number[] = [];
    expect(parseMarkdownSpans(source, false, {}, (_span, offset) => offsets.push(offset))).toEqual([
        { text, url: null, styles: ['code'] },
    ]);
    expect(offsets).toEqual([start]);
});

it('preserves fallback text through many backtick runs with unmatched openers', () => {
    const repeats = 512;
    const spans = parseMarkdownSpans('``' + 'a```'.repeat(repeats), false);
    expect(spans.filter((span) => span.styles.includes('code')).map((span) => span.text)).toEqual(Array(repeats).fill('a'));
    expect(spans.filter((span) => span.styles.length === 0).map((span) => span.text).join('')).toBe('`'.repeat(repeats + 2));
});
