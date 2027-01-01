import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { descendants, element, elements, parseXml, textContent } from '../../src/formats/xml.js';
import { editPptx, inspectPptx } from '../../src/office/pptx.js';
import { editPptxText } from '../../src/office/pptxText.js';
import type { BetterOffice } from '../../src/office/betterOffice.js';
import { runBetterOfficeCli } from './betterOfficeCli.js';

const title = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:0' } as const;
const runReal = test.skipIf(!process.env.PRICE_TEST_BETTEROFFICE);
const run: BetterOffice = async (args, edits) => {
    const result = await runBetterOfficeCli(args, edits === undefined ? undefined : new TextEncoder().encode(JSON.stringify(edits)));
    if (result.termination.observed.exitCode === 0) return result.stdout.toString('utf8');
    for (const line of [...result.stderr.toString('utf8').split('\n'), ...result.stdout.toString('utf8').split('\n')]) {
        if (line.startsWith('{')) {
            const reply = JSON.parse(line);
            if (typeof reply.code === 'string') throw new PluginError({ code: reply.code });
        }
    }
    throw new PluginError({ code: 'office_engine_failed' });
};

async function fixture(name: string, onCleanup: (callback: () => Promise<void>) => void) {
    const bytes = await readFile(new URL('./fixtures/' + name, import.meta.url));
    const directory = await mkdtemp(join(tmpdir(), 'deck-text-test-'));
    onCleanup(() => rm(directory, { force: true, recursive: true }));
    const source = join(directory, name);
    const target = join(directory, 'after.pptx');
    await writeFile(source, bytes);
    return { bytes, source, target };
}

function paragraphs(bytes: Uint8Array) {
    const slide = unzipSync(bytes)['ppt/slides/slide1.xml']!;
    const shape = [...descendants(parseXml(strFromU8(slide)), 'sp')][0]!;
    return elements(element(shape, 'txBody')!, 'p').map(p => ({
        properties: element(p, 'pPr'),
        runs: elements(p, 'r').map(r => ({
            text: textContent(element(r, 't')!),
            properties: element(r, 'rPr'),
        })),
    }));
}

runReal.for([
    { text: 'Fresh topic begins', expected: ['Fresh ', 'topic ', 'begins'] },
    { match: 'title before', text: 'topic begins', expected: ['Trial ', 'topic ', 'begins'] },
])('reopens replacement with the original mixed run properties', async ({ expected, ...operation }, { onTestFinished }) => {
    const input = await fixture('deck-mixed.pptx', onTestFinished);
    const edited = await editPptxText({ ...input, run, operation: { place: title, ...operation } });
    const [before] = paragraphs(input.bytes);
    const [after] = paragraphs(edited.bytes);
    expect(after?.runs.map(item => item.text)).toEqual(expected);
    expect(after?.runs.map(item => item.properties)).toEqual(before?.runs.map(item => item.properties));
    expect(after?.properties).toEqual(before?.properties);
    expect(await inspectPptx(edited.bytes, title)).toMatchObject({ kind: 'text', text: expected.join('') });
    expect(await readFile(input.source)).toEqual(input.bytes);
});

runReal('batches exact text shapes on two slides and leaves the equal siblings intact', async ({ onTestFinished }) => {
    const input = await fixture('deck-groups.pptx', onTestFinished);
    const second = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:4.0' } as const;
    const nextSlide = { format: 'pptx', slide: 1, shapeId: 'slide:1:257:shape:0' } as const;
    const result = await editPptx({
        ...input, run, label: title.shapeId, addressPlace: title,
        readImage: async () => { throw new Error('Unexpected image read'); },
        operations: [
            { kind: 'replaceText', place: second, text: 'Selected grouped shape' },
            { kind: 'replaceText', place: nextSlide, text: 'Changed second slide' },
        ],
    });
    expect(result.changes.map(change => change.place)).toEqual([second, nextSlide]);
    const reopened = await readFile(input.target);
    await expect(inspectPptx(reopened, title)).resolves.toMatchObject({ text: 'Trial title before' });
    await expect(inspectPptx(reopened, second)).resolves.toMatchObject({ text: 'Selected grouped shape' });
    await expect(inspectPptx(reopened, nextSlide)).resolves.toMatchObject({ text: 'Changed second slide' });
});

async function styledParagraphs(onCleanup: (callback: () => Promise<void>) => void) {
    const input = await fixture('several-paragraphs.pptx', onCleanup);
    const member = 'ppt/slides/slide1.xml';
    const entries = unzipSync(input.bytes);
    const xml = strFromU8(entries[member]!);
    let style = 1;
    entries[member] = strToU8(xml.replace(/<a:p><a:r>/g, () => `<a:p><a:pPr marL="${style++ * 12700}"/><a:r>`));
    const bytes = zipSync(entries);
    await writeFile(input.source, bytes);
    return { ...input, bytes };
}

runReal('retains the original properties of each paragraph', async ({ onTestFinished }) => {
    const input = await styledParagraphs(onTestFinished);
    const text = 'First new paragraph\nSecond new paragraph\nThird new paragraph';
    const edited = await editPptxText({ ...input, run, operation: { place: title, text } });
    expect(edited.after).toBe(text);
    expect(paragraphs(edited.bytes).map(p => p.properties)).toEqual(paragraphs(input.bytes).map(p => p.properties));
});

runReal('keeps unchanged paragraph styles when another paragraph is inserted', async ({ onTestFinished }) => {
    const input = await styledParagraphs(onTestFinished);
    const text = 'Trial title before\nAn inserted paragraph\nSecond paragraph before\nThird paragraph before';
    const edited = await editPptxText({ ...input, run, operation: { place: title, text } });
    expect(edited.after).toBe(text);
    const original = paragraphs(input.bytes);
    const saved = paragraphs(edited.bytes);
    expect([saved[0]?.properties, saved[2]?.properties, saved[3]?.properties]).toEqual(original.map(p => p.properties));
});

test.for([
    { name: 'locked.pptx', code: 'office_pptx_text_locked', launches: 0 },
    { name: 'read-only.pptx', code: 'office_pptx_modify_protected', launches: 0 },
    { name: 'password.pptx', code: 'office_password', launches: 0 },
] as const)('refuses $name without changing the source', async ({ name, code, launches }, { onTestFinished }) => {
    const input = await fixture(name, onTestFinished);
    let invoked = 0;
    await expect(editPptxText({
        ...input,
        run: (...args) => { invoked++; return run(...args); },
        operation: { place: title, text: 'New title overall' },
    })).rejects.toMatchObject({ code });
    expect(invoked).toBe(launches);
    expect(await readFile(input.source)).toEqual(input.bytes);
});

runReal('retains the real CLI refusal for macro-enabled PowerPoint', async ({ onTestFinished }) => {
    const input = await fixture('macro-type.pptm', onTestFinished);
    await expect(editPptxText({ ...input, run, operation: { place: title, text: 'New title overall' } }))
        .rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
    expect(await readFile(input.source)).toEqual(input.bytes);
});
