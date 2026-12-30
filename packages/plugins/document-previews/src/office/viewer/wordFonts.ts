import type { DocxEditorRef } from '@betteroffice/docx-react';
import { createStyleResolver } from '@betteroffice/docx/styles';
import type { BlockContent, Document, ParagraphContent, TextFormatting } from '@betteroffice/docx/types/document';

import type { CreateOfficeAdapter } from './adapter.js';

const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const complex = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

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
    fonts: typeof import('@betteroffice/fonts'),
    signal: AbortSignal,
    onMissingFonts: NonNullable<Parameters<CreateOfficeAdapter>[1]['onMissingFonts']>,
) {
    const [{ document }, { canRenderFont }] = await Promise.all([instance.readDocument(), import('@betteroffice/docx/utils')]);
    signal.throwIfAborted();
    const substitutions = await Promise.all([...wordBodyFonts(document)].map(async wanted => {
        if (canRenderFont(wanted)) return null;
        const compatible = fonts.resolveBundledFamilyFace(wanted, false, false) ?? fonts.resolveMetricCompatFace(wanted, false, false);
        const shown = compatible && await fonts.bundledFaceInstalled(compatible) ? compatible.family
            : fonts.resolveLastResortFace(wanted, false, false, 'word').family;
        return shown.toLowerCase() === wanted.toLowerCase() ? null : { wanted, shown };
    }));
    if (!signal.aborted) onMissingFonts(substitutions.filter(font => font !== null));
}
