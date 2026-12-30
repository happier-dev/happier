import { readFile } from 'node:fs/promises';
import { createYrsSession, saveYrsDocx } from '@betteroffice/docx/yrs';
import { unzipSync } from 'fflate';
import { expect, it } from 'vitest';

import { attribute, descendants, element, elements, parseXml, type XmlElement } from '../../src/formats/xml.js';
import { docxTyping } from '../../src/office/typing/docx.js';

function documentXml(bytes: Uint8Array) {
    return parseXml(new TextDecoder().decode(unzipSync(bytes)['word/document.xml']));
}

function sectionMarks(document: XmlElement) {
    const body = element(document, 'body')!;
    const paragraphSections = [...descendants(body, 'pPr')].flatMap(properties => elements(properties, 'sectPr'));
    const locations = [
        ...paragraphSections.map(section => ({ location: 'paragraph', section })),
        ...elements(body, 'sectPr').map(section => ({ location: 'last section', section })),
    ];
    return locations.flatMap(({ location, section }) => elements(section, 'sectPrChange').map(mark => {
        const old = element(mark, 'sectPr')!;
        return {
            location, id: attribute(mark, 'id'), author: attribute(mark, 'author'), date: attribute(mark, 'date'),
            layout: ['pgSz', 'pgMar', 'cols'].map(name => elements(old, name)),
        };
    }));
}

it('preserves both recorded Word section layouts when a visible paragraph edit is saved', async () => {
    const original = await readFile(new URL('./fixtures/word-section-marks.docx', import.meta.url));
    const before = sectionMarks(documentXml(original));
    expect(before).toMatchObject([
        { location: 'paragraph', id: '65', author: 'Paragraph author', date: '2024-02-03T04:05:06Z',
            layout: [[{ attributes: { 'w:w': '11906', 'w:h': '16838' } }],
                [{ attributes: { 'w:top': '720', 'w:right': '900', 'w:bottom': '800', 'w:left': '840' } }], []] },
        { location: 'last section', id: '64', author: 'Final author', date: '2024-06-07T08:09:10Z',
            layout: [[{ attributes: { 'w:w': '16838', 'w:h': '11906', 'w:orient': 'landscape' } }],
                [], [{ attributes: { 'w:num': '2', 'w:space': '500' } }]] },
    ]);

    const session = await createYrsSession();
    const typing = docxTyping(() => ({
        async readParagraphs(request) { return session.readParagraphs(request); },
        async validateEdits(request) { return session.validateEdits(request); },
        async applyEdits(request) { return session.applyEdits(request); },
    }));
    const place = { format: 'docx', paragraph: 0, text: 'Trial sentence before.' } as const;
    try {
        session.seedFromDocx(original);
        await expect(typing.read(place)).resolves.toMatchObject({ ok: true, typed: place.text });
        await typing.edit({ kind: 'replaceText', place, text: 'Trial sentence after.' });
        const { bytes } = await saveYrsDocx(session);
        expect(sectionMarks(documentXml(bytes))).toEqual(before);
        const reopened = await createYrsSession();
        try {
            reopened.seedFromDocx(bytes);
            const content = reopened.readParagraphs({ story: 'body', view: 'accepted' });
            expect(content.ok && content.paragraphs[0]?.text).toBe('Trial sentence after.');
        } finally {
            reopened.destroy();
        }
    } finally {
        session.destroy();
    }
});
