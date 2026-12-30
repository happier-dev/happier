import { expect, test } from 'vitest';
import type { Document } from '@betteroffice/docx/types/document';

import { wordBodyFonts } from '../../src/office/viewer/wordFonts.js';

test('reports text run fonts for the scripts and styles used in the body', () => {
    const document: Document = {
        package: {
            styles: {
                styles: [
                    { styleId: 'used', type: 'paragraph', name: 'Used', rPr: { fontFamily: { ascii: 'Inherited' } } },
                    { styleId: 'unused', type: 'paragraph', name: 'Unused', rPr: { fontFamily: { ascii: 'Cambria' } } },
                ],
            },
            document: { content: [
                { type: 'paragraph', formatting: { styleId: 'used' }, content: [
                    { type: 'run', content: [{ type: 'text', text: 'Inherited words' }] },
                    { type: 'run', formatting: { fontFamily: { ascii: 'Direct', eastAsia: 'MS Gothic', cs: 'Unused complex' } },
                        content: [{ type: 'text', text: 'Direct words' }] },
                    { type: 'run', formatting: { fontFamily: { ascii: 'Unused Latin', eastAsia: 'Happier East Asia' } },
                        content: [{ type: 'text', text: '日本語' }] },
                    { type: 'run', formatting: { fontFamily: { ascii: 'Empty' } },
                        content: [{ type: 'text', text: '' }] },
                    { type: 'hyperlink', children: [
                        { type: 'run', formatting: { fontFamily: { ascii: 'Link' } },
                            content: [{ type: 'text', text: 'Linked words' }] },
                    ] },
                ] },
            ] },
        },
    };

    expect([...wordBodyFonts(document)]).toEqual(['Inherited', 'Direct', 'Happier East Asia', 'Link']);
});
