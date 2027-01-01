import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { createDecodedBudget, DocumentArchive } from '../../archive.js';

const story = 'word/document.xml';
const pageSetup = /<w:(?:pgSz|pgMar)\b[^>]*\/>/gu;
const twipsPerPixel = 15;
const emuPerTwip = 635;
/** Smaller than this and nobody reads the letter. */
const smallestScale = .85;

/** What is wider than a line of text and can't wrap: tables and pictures. */
function widestBlock(xml: string): number {
    const tables = [...xml.matchAll(/<w:tblGrid>(.*?)<\/w:tblGrid>/gsu)].map(([, grid]) =>
        [...grid!.matchAll(/<w:gridCol\b[^>]*\bw:w="(\d+)"/gu)].reduce((width, [, column]) => width + Number(column), 0));
    const pictures = [...xml.matchAll(/<wp:extent\b[^>]*\bcx="(\d+)"/gu)].map(([, width]) => Number(width) / emuPerTwip);
    return Math.max(0, ...tables, ...pictures);
}

function set(tag: string, values: Readonly<Record<string, number>>, atMost: Readonly<Record<string, number>> = {}): string {
    return Object.entries({ ...values, ...atMost }).reduce((next, [name, value]) =>
        next.replace(new RegExp(`(\\bw:${name}=")([^"]*)`, 'u'), (_, start: string, own: string) =>
            `${start}${Math.round(name in atMost ? Math.min(Number(own), value) : value)}`), tag);
}

/** Only the text, so a letter that fits isn't kept waiting for its photos. An archive this can't read is unpacked as a whole. */
async function readStory(bytes: Uint8Array): Promise<Uint8Array | undefined> {
    try {
        const archive = new DocumentArchive(bytes);
        const document = await archive.read(archive.find(story)!, createDecodedBudget());
        if (!document.truncated) return document.bytes;
    } catch { /* The whole archive says what is wrong with it. */ }
    return unzipSync(bytes)[story];
}

/**
 * Where the paper would have to shrink below what can be read, it is as wide as the screen instead: the words keep
 * their size and wrap. Only the paper's measures differ, and `restore` puts the file's own back into what is saved.
 * Null when the paper fits.
 */
export async function wordScreenPage(bytes: Uint8Array, screen: Readonly<{ width: number; margin: number }>): Promise<Readonly<{ bytes: Uint8Array; restore(saved: Uint8Array): Uint8Array }> | null> {
    const document = await readStory(bytes);
    if (!document) return null;
    const xml = strFromU8(document);
    const own = xml.match(pageSetup) ?? [];
    const margin = screen.margin * twipsPerPixel;
    const width = Math.max(screen.width * twipsPerPixel, widestBlock(xml) + 2 * margin);
    const papers = own.filter(tag => tag.startsWith('<w:pgSz')).map(tag => Number(/\bw:w="(\d+)"/u.exec(tag)?.[1]));
    if (papers.length === 0 || !papers.every(paper => paper * smallestScale > width)) return null;
    const files = unzipSync(bytes);
    files[story] = strToU8(xml.replace(pageSetup, tag => tag.startsWith('<w:pgSz')
        ? set(tag, { w: width }) : set(tag, { left: margin, right: margin, gutter: 0 }, { top: margin, header: margin / 2 })));
    return {
        bytes: zipSync(files, { level: 1 }),
        restore(saved) {
            const next = unzipSync(saved);
            const text = next[story] && strFromU8(next[story]);
            if (!text || text.match(pageSetup)?.length !== own.length) throw new PluginError({ code: 'office_save_unavailable' });
            let index = 0;
            next[story] = strToU8(text.replace(pageSetup, () => own[index++]!));
            return zipSync(next);
        },
    };
}
