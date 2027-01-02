import type { DocxEditorRef } from '@betteroffice/docx-react';
import { createStyleResolver } from '@betteroffice/docx/styles';
import type { BlockContent, Document, ParagraphContent, TextFormatting } from '@betteroffice/docx/types/document';

import type { CreateOfficeAdapter } from './adapter.js';

const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const complex = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

type Fonts = typeof import('@betteroffice/fonts');

/** The bundled typeface the viewer draws with where this one isn't on the computer. */
function compatibleFace(fonts: Fonts, wanted: string, bold: boolean, italic: boolean) {
    return fonts.resolveBundledFamilyFace(wanted, bold, italic) ?? fonts.resolveMetricCompatFace(wanted, bold, italic);
}

/**
 * The viewer paints with its own copies of the typefaces, which the page's own words don't know. This names the stand-in
 * behind the wanted typeface and brings it to the page; `loaded` is called when the request settles.
 */
export function wordStandIns(fonts: Fonts, canRenderFont: (family: string) => boolean, loaded: () => void, office: 'word' | 'powerpoint' = 'word') {
    const asked = new Map<string, Promise<void> | null>();
    const here = new Map<string, boolean>();
    function resolve(families: string, bold: boolean, italic: boolean): { family: string; pending?: Promise<void> } {
        const [first = '', ...rest] = families.split(',');
        const wanted = first.trim().replace(/^["']|["']$/gu, '');
        if (wanted && !here.has(wanted)) here.set(wanted, canRenderFont(wanted));
        if (here.get(wanted) !== false) return { family: families };
        const face = compatibleFace(fonts, wanted, bold, italic) ?? fonts.resolveLastResortFace(wanted, bold, italic, office);
        const key = `${face.family}|${face.weight}|${face.style}`;
        if (!asked.has(key)) {
            const settled = () => { asked.set(key, null); loaded(); };
            // A failed face still leaves the browser's next typeface in the list.
            asked.set(key, fonts.registerBundledFontFace(face).then(settled, settled));
        }
        return { family: [first, `"${face.family}"`, ...rest].join(', '), pending: asked.get(key) ?? undefined };
    }
    return Object.assign((families: string, bold: boolean, italic: boolean) => resolve(families, bold, italic).family, { resolve });
}

export function wordBodyFonts(document: Document): ReadonlySet<string> {
    const styles = createStyleResolver(document.package.styles);
    const families = new Set<string>();

    function readInline(content: readonly ParagraphContent[], paragraph?: TextFormatting) {
        for (const piece of content) {
            switch (piece.type) {
                case 'run': {
                    const direct = piece.formatting;
                    const style = styles.getRunStyleOwnProperties(direct?.styleId);
                    const formatting = { ...paragraph, ...style, ...direct };
                    const family = { ...paragraph?.fontFamily, ...style?.fontFamily, ...direct?.fontFamily };
                    if (formatting.hidden) break;
                    for (const fragment of piece.content) {
                        if (fragment.type !== 'text') continue;
                        for (const char of fragment.text) {
                            if (/\s/u.test(char)) continue;
                            const font = formatting.cs || formatting.rtl || complex.test(char) ? family.cs
                                : eastAsian.test(char) ? family.eastAsia
                                : char.charCodeAt(0) < 128 ? family.ascii : family.hAnsi;
                            const wanted = font || family.ascii || family.hAnsi;
                            if (wanted) families.add(wanted);
                        }
                    }
                    break;
                }
                case 'complexField':
                    readInline(piece.fieldTree?.result?.inline ?? piece.structuredResult?.inline ?? piece.fieldResult, paragraph);
                    break;
                case 'simpleField':
                    readInline(piece.fieldTree?.result?.inline ?? piece.structuredResult?.inline ?? piece.content, paragraph);
                    break;
                case 'hyperlink':
                    readInline(piece.structuredChildren ?? piece.children, paragraph);
                    break;
                case 'inlineSdt':
                case 'insertion':
                case 'moveTo':
                    readInline(piece.content, paragraph);
                    break;
            }
        }
    }

    function readBlocks(blocks: readonly BlockContent[]) {
        for (const block of blocks) {
            if (block.type === 'paragraph') {
                readInline(block.content, styles.resolveParagraphStyle(block.formatting?.styleId).runFormatting);
            } else if (block.type === 'table') {
                for (const row of block.rows) for (const cell of row.cells) readBlocks(cell.content);
            } else if (block.type === 'blockSdt') {
                readBlocks(block.content);
            }
        }
    }

    readBlocks(document.package.document.content);
    return families;
}

export async function reportWordFonts(
    instance: DocxEditorRef,
    fonts: Fonts,
    signal: AbortSignal,
    onMissingFonts: NonNullable<Parameters<CreateOfficeAdapter>[1]['onMissingFonts']>,
) {
    const [{ document }, { canRenderFont }] = await Promise.all([instance.readDocument(), import('@betteroffice/docx/utils')]);
    signal.throwIfAborted();
    const substitutions = await Promise.all([...wordBodyFonts(document)].map(async wanted => {
        if (canRenderFont(wanted)) return null;
        const compatible = compatibleFace(fonts, wanted, false, false);
        const shown = compatible && await fonts.bundledFaceInstalled(compatible) ? compatible.family
            : fonts.resolveLastResortFace(wanted, false, false, 'word').family;
        return shown.toLowerCase() === wanted.toLowerCase() ? null : { wanted, shown };
    }));
    if (!signal.aborted) onMissingFonts(substitutions.filter(font => font !== null));
}
