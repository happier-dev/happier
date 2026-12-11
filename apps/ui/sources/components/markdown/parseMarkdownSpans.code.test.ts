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
