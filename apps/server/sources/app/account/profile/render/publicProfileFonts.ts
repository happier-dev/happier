import { access, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_PROFILE_FONT_COVERAGE } from './publicProfileFontCoverage.generated';

export const PUBLIC_PROFILE_FONT_FILES = { regular: 'Inter-Regular.ttf', medium: 'Inter-Medium.ttf', semiBold: 'Inter-SemiBold.ttf',
    cjk: 'NotoSansCJKsc-Regular.otf', arabic: 'NotoSansArabic-Regular.ttf', emoji: 'NotoEmoji[wght].ttf' } as const;
export type PublicProfileFontFace = keyof typeof PUBLIC_PROFILE_FONT_FILES;

export function publicProfileFontFaceForFilename(filename: string): PublicProfileFontFace | undefined {
    return (Object.keys(PUBLIC_PROFILE_FONT_FILES) as PublicProfileFontFace[]).find(face => PUBLIC_PROFILE_FONT_FILES[face] === filename);
}

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** Split text into the shipped faces that can draw it, so no renderer asks the computer for a font. */
export function publicProfileFontRuns(text: string, primary: 'regular' | 'medium' | 'semiBold'): readonly Readonly<{ face: PublicProfileFontFace; text: string }>[] {
    const order: readonly PublicProfileFontFace[] = [primary, 'cjk', 'arabic', 'emoji'];
    const runs: { face: PublicProfileFontFace; text: string }[] = [];
    for (const { segment } of graphemes.segment(text)) {
        const points = [...segment].filter(char => !/\p{Default_Ignorable_Code_Point}/u.test(char)).map(char => char.codePointAt(0)!);
        const selected = order.find(face => points.every(point => PUBLIC_PROFILE_FONT_COVERAGE[face]
            .some(([first, last]) => point >= first && point <= last))) ?? primary;
        const last = runs.at(-1);
        if (last?.face === selected) last.text += segment;
        else runs.push({ face: selected, text: segment });
    }
    return runs;
}

/** Source servers and bundled servers use the same shipped faces, never a system-font lookup. */
export async function readPublicProfileFont(face: PublicProfileFontFace): Promise<{ path: string; bytes: Buffer }> {
    return readBundledFace(PUBLIC_PROFILE_FONT_FILES[face], face === 'cjk' || face === 'arabic' || face === 'emoji');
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
