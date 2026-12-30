import { access, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_PROFILE_FONT_COVERAGE } from './publicProfileFontCoverage.generated';

import { INTER_FONT_FILES, PROFILE_FALLBACK_FONT_FILES, PUBLIC_PROFILE_FONT_FILES } from './publicProfileFontFiles';

export { PUBLIC_PROFILE_FONT_FILES } from './publicProfileFontFiles';
export type PublicProfileFontFace = keyof typeof PUBLIC_PROFILE_FONT_FILES;

export function publicProfileFontFaceForFilename(filename: string): PublicProfileFontFace | undefined {
    const publicFaces = { ...INTER_FONT_FILES, ...PROFILE_FALLBACK_FONT_FILES };
    return (Object.keys(publicFaces) as (keyof typeof publicFaces)[]).find(face => publicFaces[face] === filename);
}

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** Split text into the shipped faces that can draw it, so no renderer asks the computer for a font. */
export function publicProfileFontRuns(text: string, primary: 'regular' | 'medium' | 'semiBold'): readonly Readonly<{ face: PublicProfileFontFace; text: string }>[] {
    return splitFontRuns(text, primary, [primary, 'cjk', 'arabic', 'emoji']);
}

export const REPORT_FONT_SCRIPT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\u0964]/u;
export const REPORT_RTL_SCRIPT = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;

export function reportFontRuns(text: string, primary: 'regular' | 'semiBold') {
    const scriptFaces: readonly PublicProfileFontFace[] = primary === 'semiBold'
        ? ['arabicSemiBold', 'hebrewSemiBold', 'thaiSemiBold', 'devanagariSemiBold', 'arabic']
        : ['arabic', 'hebrew', 'thai', 'devanagari'];
    return splitFontRuns(text, primary, [primary, 'cjk', 'arabic', 'emoji'], scriptFaces);
}

function splitFontRuns(text: string, primary: PublicProfileFontFace, order: readonly PublicProfileFontFace[], scriptFaces?: readonly PublicProfileFontFace[]) {
    const runs: { face: PublicProfileFontFace; text: string }[] = [];
    for (const { segment } of graphemes.segment(text)) {
        const points = [...segment].filter(char => !/\p{Default_Ignorable_Code_Point}/u.test(char)).map(char => char.codePointAt(0)!);
        const candidates = scriptFaces && REPORT_FONT_SCRIPT.test(segment) ? scriptFaces : order;
        const covers = (face: PublicProfileFontFace) => points.every(point => PUBLIC_PROFILE_FONT_COVERAGE[face]
            .some(([first, last]) => point >= first && point <= last));
        const selected = candidates.find(covers) ?? (candidates === order ? primary : order.find(covers) ?? primary);
        const last = runs.at(-1);
        if (last?.face === selected) last.text += segment;
        else runs.push({ face: selected, text: segment });
    }
    return runs;
}

/** Source servers and bundled servers use the same shipped faces, never a system-font lookup. */
export async function readPublicProfileFont(face: PublicProfileFontFace): Promise<{ path: string; bytes: Buffer }> {
    return readBundledFace(PUBLIC_PROFILE_FONT_FILES[face], !Object.hasOwn(INTER_FONT_FILES, face));
}

export function readPublicProfilePlanetFont(): Promise<{ path: string; bytes: Buffer }> {
    return readBundledFace('IBMPlexMono-Regular.ttf', false);
}

const cachedBundledFaces = new Map<string, Promise<{ path: string; bytes: Buffer }>>();

function readBundledFace(filename: string, authoredInServer: boolean): Promise<{ path: string; bytes: Buffer }> {
    const existing = cachedBundledFaces.get(filename);
    if (existing) return existing;
    const pending = loadBundledFace(filename, authoredInServer).catch(error => {
        if (cachedBundledFaces.get(filename) === pending) cachedBundledFaces.delete(filename);
        throw error;
    });
    cachedBundledFaces.set(filename, pending);
    return pending;
}

async function loadBundledFace(filename: string, authoredInServer: boolean): Promise<{ path: string; bytes: Buffer }> {
    const candidates = [
        // esbuild runtime: faces staged beside the chunks.
        fileURLToPath(new URL(`./assets/public-profile/${filename}`, import.meta.url)),
        // Bun-compiled executable: import.meta.url is the virtual /$bunfs root, so the
        // payload stages the faces beside the executable instead.
        join(dirname(process.execPath), 'assets', 'public-profile', filename),
    ];
    for (const path of candidates) {
        const staged = await access(path).then(() => true, () => false);
        if (staged) return { path, bytes: await readFile(path) };
    }
    // Source runtime: read from the authoring trees.
    const path = authoredInServer
        ? fileURLToPath(new URL(`../../../../../assets/public-profile/${filename}`, import.meta.url))
        : fileURLToPath(new URL(`../../../../../../ui/sources/assets/fonts/${filename}`, import.meta.url));
    return { path, bytes: await readFile(path) };
}
