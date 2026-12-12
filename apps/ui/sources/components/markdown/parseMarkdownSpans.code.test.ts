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

it('parses adjacent single and multi backtick spans independently', () => {
    expect(parseMarkdownSpans('`a` and ``b ` c``', false)).toEqual([
        { text: 'a', url: null, styles: ['code'] },
        { text: ' and ', url: null, styles: [] },
        { text: 'b ` c', url: null, styles: ['code'] },
    ]);
});

it.each(['a ``x` b', '``a```', '`a```b``'])('leaves backtick runs of different lengths as text in %s', (source) => {
    expect(parseMarkdownSpans(source, false)).toEqual([{ text: source, url: null, styles: [] }]);
});

it('keeps code inside an explicit link clickable', () => {
    expect(parseMarkdownSpans('[``x``](https://example.com)', false)).toEqual([
        { text: 'x', url: 'https://example.com', styles: ['code'] },
    ]);
});

it.each([
    ['`` `x` ``', '`x`'],
    ['``  x  ``', ' x '],
    ['``   ``', '   '],
])('preserves the displayed spaces in %s', (source, text) => {
    expect(parseMarkdownSpans(source, false)).toEqual([{ text, url: null, styles: ['code'] }]);
});
