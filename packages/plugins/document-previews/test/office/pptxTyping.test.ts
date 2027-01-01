import { readFile } from 'node:fs/promises';
import { initWasm, openPresentation } from '@betteroffice/pptx';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';

import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { createOfficeTyping } from '../../src/office/typing/createOfficeTyping.js';
import { pptxTyping } from '../../src/office/typing/pptx.js';
import { inspectPptxText } from '../../src/office/pptxText.js';

function presentationEditor(deck: ReturnType<typeof openPresentation>) {
    return {
        async readContent(request?: Parameters<typeof deck.readContent>[0]) { return deck.readContent(request); },
        async validateEdits(request: Parameters<typeof deck.validateEdits>[0]) { return deck.validateEdits(request); },
        async applyEdits(request: Parameters<typeof deck.applyEdits>[0]) { return deck.applyEdits(request); },
        async handleAsync() {
            return { async insertParagraphBreak(story: string, index: number) { return deck.insertParagraphBreak(story, index); } };
        },
    };
}

it('preserves the paragraph structure when typing into a slide and refuses edits to inherited text', async () => {
    await initWasm();
    const deck = openPresentation(await readFile(new URL('./fixtures/several-paragraphs.pptx', import.meta.url)));
    const place = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:0' } as const;
    const editor = pptxTyping(() => presentationEditor(deck));
    try {
        for (const shapeId of ['layout:ppt/slideLayouts/slideLayout7.xml:0', 'master:ppt/slideMasters/slideMaster1.xml:0']) {
            await expect(editor.read({ ...place, shapeId })).resolves.toEqual({ ok: false, reason: 'layout' });
        }
        await expect(editor.read(place)).resolves.toMatchObject({ ok: true, typed:
            'Trial title before\nSecond paragraph before\nThird paragraph before' });
        const text = 'Trial title after\nSecond paragraph before\nThird paragraph after';
        await editor.edit({ kind: 'replaceText', place, text });
        const reopened = openPresentation(deck.save());
        try {
            const result = reopened.readContent();
            const story = result.ok && result.stories.find(item => item.shapeId === place.shapeId);
            expect(story && story.text).toBe(text);
            expect(story && story.paragraphs.map(({ start, end }) => story.text.slice(start, end))).toEqual([
                'Trial title after', 'Second paragraph before', 'Third paragraph after',
            ]);
        } finally {
            reopened.dispose();
        }
    } finally {
        deck.dispose();
    }
});

it('splits a title paragraph on Enter and keeps the new paragraph after reopening', async () => {
    await initWasm();
    const deck = openPresentation(await readFile(new URL('./fixtures/several-paragraphs.pptx', import.meta.url)));
    const editor = pptxTyping(() => presentationEditor(deck));
    const place = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:0' } as const;
    try {
        const text = 'Trial title\n before\nSecond paragraph before\nThird paragraph before';
        await editor.edit({ kind: 'replaceText', place, text });
        const reopened = openPresentation(deck.save());
        try {
            const read = reopened.readContent();
            const story = read.ok && read.stories.find(item => item.shapeId === place.shapeId);
            expect(story && story.paragraphs.map(({ start, end }) => story.text.slice(start, end))).toEqual([
                'Trial title', ' before', 'Second paragraph before', 'Third paragraph before',
            ]);
        } finally { reopened.dispose(); }
    } finally { deck.dispose(); }
});

it('reviews and replaces the same shape after its slide was reordered', async () => {
    await initWasm();
    const original = openPresentation(await readFile(new URL('./fixtures/several-paragraphs.pptx', import.meta.url)));
    const first = original.snapshot().slides[0];
    original.duplicateSlide(first.id, 1);
    const bytes = original.save();
    original.dispose();
    const external = openPresentation(bytes);
    let deck = openPresentation(bytes);
    const adapter = {
        ...pptxTyping(() => presentationEditor(deck)),
        async open(content: Uint8Array) { deck.dispose(); deck = openPresentation(content); },
        async save() { return deck.save(); },
    };
    try {
        const existing = deck.readContent();
        if (!existing.ok) throw new Error(existing.failure.code);
        const story = existing.stories.find(item => item.slideId === existing.slides[0].id && item.text.startsWith('Trial title'))!;
        const place = { format: 'pptx', slide: 0, shapeId: story.shapeId } as const;
        const other = existing.stories.find(item => item.slideId === existing.slides[1].id && item.text === story.text)!;
        const latestText = story.text.replace('Trial title before', 'Their title');
        await pptxTyping(() => presentationEditor(external)).edit({ kind: 'replaceText', place, text: latestText });
        const archive = unzipSync(external.save());
        const list = /(<p:sldIdLst>)(<p:sldId [^>]+\/>)(<p:sldId [^>]+\/>)(<\/p:sldIdLst>)/u;
        const path = 'ppt/presentation.xml';
        const xml = strFromU8(archive[path]);
        expect(xml).toMatch(list);
        archive[path] = strToU8(xml.replace(list, '$1$3$2$4'));
        let current = zipSync(archive);
        const host = {
            async statOpenableContent() { return { status: 'ready', revision: 'moved', sizeBytes: current.length, contentClass: 'binary' }; },
            async readOpenableContent() { return { status: 'ready', revision: 'moved', content: { kind: 'base64', base64: Buffer.from(current).toString('base64') } }; },
            async saveOpenableContent(request) {
                if (request.expectedRevision !== 'moved') return { status: 'changed' };
                current = new Uint8Array(Buffer.from(request.base64, 'base64'));
                return { status: 'saved', revision: 'saved' };
            },
        } satisfies Pick<PluginUiHostApi, 'statOpenableContent' | 'readOpenableContent' | 'saveOpenableContent'>;
        const typing = createOfficeTyping({ adapter, host, ref: { kind: 'workspaceFile', handle: 'deck' },
            bytes, revision: 'original', locale: 'en-US' });
        const mine = story.text.replace('Trial title before', 'My title');
        await typing.begin(place);
        typing.type(mine);
        await typing.save();
        await typing.reviewLatest();
        expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true, places: [{ now: latestText }] });
        await typing.useMine();
        const reopened = openPresentation(current);
        try {
            const result = reopened.readContent();
            if (!result.ok) throw new Error(result.failure.code);
            expect(result.stories.filter(item => item.slideId === result.slides[0].id).map(item => item.text)).toContain(other.text);
            expect(result.stories.filter(item => item.slideId === result.slides[1].id).map(item => item.text)).toContain(mine);
        } finally { reopened.dispose(); }
    } finally {
        deck.dispose();
        external.dispose();
    }
});

it('gives a selected text the words that a change to it is checked against', async () => {
    await initWasm();
    const files = unzipSync(await readFile(new URL('./fixtures/several-paragraphs.pptx', import.meta.url)));
    const slide = 'ppt/slides/slide1.xml';
    const long = 'A long line for the opening of the shop in spring. '.repeat(4);
    files[slide] = strToU8(strFromU8(files[slide]!).replace(/<a:r>/u, `<a:r><a:t>${long}</a:t></a:r><a:br/><a:r>`));
    const bytes = zipSync(files);
    const deck = openPresentation(bytes);
    try {
        const read = deck.readContent();
        if (!read.ok) throw new Error('Expected the slides');
        const story = read.stories.find(item => item.shapeId === 'slide:0:256:shape:0')!;
        expect(story.text).toContain(`${long}\n`);
        await expect(inspectPptxText(bytes, { format: 'pptx', slide: 0, shapeId: story.shapeId })).resolves.toMatchObject({ text: story.text });
    } finally { deck.dispose(); }
});
