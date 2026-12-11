import { expect, it } from 'vitest';

import { parseMarkdownSpans } from './parseMarkdownSpans';

it('captures a double-backtick code span containing a single backtick in full', () => {
    expect(parseMarkdownSpans('Run ``a ` b`` now', false)).toEqual([
        { text: 'Run ', url: null, styles: [] },
        { text: 'a ` b', url: null, styles: ['code'] },
        { text: ' now', url: null, styles: [] },
    ]);
});

it('captures a triple-backtick code span containing shorter runs in full', () => {
    expect(parseMarkdownSpans('```a `` ` b``` rest', false)).toEqual([
        { text: 'a `` ` b', url: null, styles: ['code'] },
        { text: ' rest', url: null, styles: [] },
    ]);
});

it('keeps the existing single-backtick pairing inside an unmatched multi-backtick run', () => {
    // `` has no same-length close, so the single backticks fall through to the legacy pattern,
    // unchanged from before the multi-backtick support.
    expect(parseMarkdownSpans('a ``x` b', false)).toEqual([
        { text: 'a `', url: null, styles: [] },
        { text: 'x', url: null, styles: ['code'] },
        { text: ' b', url: null, styles: [] },
    ]);
});

it('keeps single-backtick code spans unchanged', () => {
    expect(parseMarkdownSpans('a `x` b', false)).toEqual([
        { text: 'a ', url: null, styles: [] },
        { text: 'x', url: null, styles: ['code'] },
        { text: ' b', url: null, styles: [] },
    ]);
});

it('parses adjacent single and multi backtick spans independently', () => {
    expect(parseMarkdownSpans('`a` and ``b ` c``', false)).toEqual([
        { text: 'a', url: null, styles: ['code'] },
        { text: ' and ', url: null, styles: [] },
        { text: 'b ` c', url: null, styles: ['code'] },
    ]);
});

it('does not treat a longer closing run as a match', () => {
    // Neither the double nor the triple run has a same-length close; what remains is the legacy
    // single-backtick pairing, unchanged from before the multi-backtick support.
    expect(parseMarkdownSpans('``a```', false)).toEqual([
        { text: '`', url: null, styles: [] },
        { text: 'a', url: null, styles: ['code'] },
        { text: '``', url: null, styles: [] },
    ]);
});


it('keeps an explicit link enclosing multi-backtick text intact', () => {
    expect(parseMarkdownSpans('[``x``](https://example.com)', false)).toEqual([
        { text: '``x``', url: 'https://example.com', styles: [] },
    ]);
});

it('preserves emphasis around multi-backtick code', () => {
    expect(parseMarkdownSpans('**before ``x`` after**', false)).toEqual([
        { text: 'before ', url: null, styles: ['bold'] },
        { text: 'x', url: null, styles: ['bold', 'code'] },
        { text: ' after', url: null, styles: ['bold'] },
    ]);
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
    ['`` `x` ``', '`x`'],
    ['``  x  ``', ' x '],
    ['``   ``', '   '],
])('preserves the displayed spaces in %s', (source, text) => {
    expect(parseMarkdownSpans(source, false)).toEqual([{ text, url: null, styles: ['code'] }]);
});

it('preserves fallback text through many backtick runs with unmatched openers', () => {
    const repeats = 512;
    const spans = parseMarkdownSpans('``' + 'a```'.repeat(repeats), false);
    expect(spans.filter((span) => span.styles.includes('code')).map((span) => span.text)).toEqual(Array(repeats).fill('a'));
    expect(spans.filter((span) => span.styles.length === 0).map((span) => span.text).join('')).toBe('`'.repeat(repeats + 2));
});

it('keeps large emphasized rows renderable when they contain many code spans', () => {
    const snippets = 70000;
    const spans = parseMarkdownSpans('**' + '``a`` '.repeat(snippets) + '**', false);
    expect(spans).toHaveLength(snippets * 2);
    expect(spans[0]).toEqual({ text: 'a', url: null, styles: ['bold', 'code'] });
    expect(spans.at(-1)).toEqual({ text: ' ', url: null, styles: ['bold'] });
});
