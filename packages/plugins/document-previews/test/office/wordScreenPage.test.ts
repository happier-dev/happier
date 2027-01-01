import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it } from 'vitest';

import { wordScreenPage } from '../../src/office/viewer/wordScreenPage.js';

const story = 'word/document.xml';
const photo = 'word/media/photo.jpg';
const computer = { width: 1000, margin: 48 };
const phone = { width: 390, margin: 24 };

async function letter(): Promise<Uint8Array> {
    const files = unzipSync(await readFile(new URL('./fixtures/word-section-marks.docx', import.meta.url)));
    return zipSync({ ...files, [photo]: crypto.getRandomValues(new Uint8Array(20_000)).map(byte => byte % 200) });
}

/** The photo's own bytes no longer unpack; everything else in the file is whole. */
function damagedPhoto(bytes: Uint8Array): Uint8Array {
    const name = strToU8(photo);
    const start = bytes.findIndex((_, index) => name.every((byte, offset) => bytes[index + offset] === byte)) + name.length;
    return bytes.slice().fill(0xff, start, start + 200);
}

it('looks at the paper alone when the letter fits', async () => {
    const bytes = await letter();
    expect(await wordScreenPage(bytes, computer)).toBeNull();
    expect(() => unzipSync(damagedPhoto(bytes))).toThrow();
    expect(await wordScreenPage(damagedPhoto(bytes), computer)).toBeNull();
});

it('keeps every part of a letter that does not fit, and gives the file its own paper back', async () => {
    const bytes = await letter();
    const page = (await wordScreenPage(bytes, phone))!;
    const [own, narrow, saved] = [bytes, page.bytes, page.restore(page.bytes)].map(file => unzipSync(file));
    expect(strFromU8(narrow![story]!)).not.toBe(strFromU8(own![story]!));
    expect({ ...narrow, [story]: own![story] }).toEqual(own);
    expect(saved).toEqual(own);
});

it.each([computer, phone])('refuses a broken archive on a screen of $width', async screen => {
    const bytes = await letter();
    await expect((async () => wordScreenPage(bytes.subarray(0, bytes.length / 2), screen))()).rejects.toBeDefined();
    await expect((async () => wordScreenPage(strToU8('not a letter'), screen))()).rejects.toBeDefined();
});
