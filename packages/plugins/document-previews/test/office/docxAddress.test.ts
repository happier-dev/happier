import { expect, test } from 'vitest';

import { docxParagraphAt, docxParagraphIndex } from '../../src/office/docxAddress.js';

test('duplicate root paragraphs address distinct installed CLI paragraphs', () => {
    expect(docxParagraphAt(0)).toEqual({ story: 'body', paraId: 'body:p0', ref: 'p1' });
    expect(docxParagraphAt(1)).toEqual({ story: 'body', paraId: 'body:p1', ref: 'p2' });
    expect(docxParagraphIndex('body:p1')).toBe(1);
});

test('nested viewer paragraphs cannot address Word root paragraphs', () => {
    for (const id of ['body:t0:r0c0:p0', 'body:sdt0:p0', 'fn:1:p0', 'hf:rId10:p0', 'body:p01', 'body:p9007199254740991']) {
        expect(docxParagraphIndex(id)).toBeNull();
    }
});
