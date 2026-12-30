/// <reference path="../../types/bidi-js.d.ts" />
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { publicProfileFontRuns, reportFontRuns, readPublicProfileFont, REPORT_FONT_SCRIPT, REPORT_RTL_SCRIPT, type PublicProfileFontFace } from '../account/profile/render/publicProfileFonts';
import { REPORT_CHART_KEY_ATTRIBUTE, REPORT_CHART_LAYOUT } from './reportChartLayout';

type Node = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];
type Style = Readonly<{ size: number; color: string; face: 'regular' | 'semiBold' }>;
type Run = Style & Readonly<{ text: string }>;
type Piece = Readonly<{ shaped?: true; text: string; face: PublicProfileFontFace; size: number; color: string; width: number }>;
type Line = { pieces: Piece[]; width: number; actual?: string; rtl?: boolean };

const INK = '#1c1b1f';
const QUIET = '#5f5d64';
const HAIRLINE = '#e6e3ea';
const MARGIN = 48;
const LINE_HEIGHT = 1.4;
/** More columns than this read better on a page turned sideways. */
const PORTRAIT_COLUMNS = 7;

const isElement = (node: Node): node is Element => 'tagName' in node;
const attribute = (element: Element, name: string) => element.attrs.find(entry => entry.name === name)?.value;
const elements = (element: { childNodes: Node[] }) => element.childNodes.filter(isElement);
function descendants(node: { childNodes: Node[] }, tag: string): Element[] {
    return elements(node).flatMap(child => [...(child.tagName === tag ? [child] : []), ...descendants(child, tag)]);
}

const allText = (node: { childNodes: Node[] }): string => node.childNodes
    .map(child => isElement(child) ? allText(child) : 'value' in child ? child.value : '').join('');

/** The words of one text block, each with the size, weight and colour the report gave it. */
function readRuns(element: Element, inherited: Style): Run[] {
    const css = attribute(element, 'style') ?? '';
    const own = (name: string) => new RegExp(`(?:^|;)${name}:([^;]+)`, 'u').exec(css)?.[1];
    const style: Style = {
        // The mail is set in screen pixels.
        size: own('font-size') ? Number.parseFloat(own('font-size')!) * 0.75 : inherited.size * (element.tagName === 'small' ? 0.8 : 1),
        color: own('color') ?? inherited.color,
        face: Number(own('font-weight') ?? 0) >= 600 ? 'semiBold' : inherited.face,
    };
    return element.childNodes.flatMap(child => isElement(child) ? readRuns(child, style) : 'value' in child ? [{ ...style, text: child.value }] : []);
}

/** A long table takes seconds to lay out; the Home answers others in between. */
const ROWS_PER_TURN = 10;
const giveWay = () => new Promise<void>(resolve => { setImmediate(resolve); });

/** Digits of one width: numbers line up, and a point after a 7 isn't pulled under it (567.5 read as 5675). */
const EVEN_DIGITS = { features: ['tnum' as const] };
/** Only for text with a digit: pdfkit remembers the layout of a word only when it is asked for no feature. */
const digits = (text: string) => /\d/u.test(text) ? EVEN_DIGITS : {};

// An explicit feature list keeps PDFKit from passing separate words to Fontkit.
const SHAPED = { features: [] };
const shapedFeatures = (text: string) => /\d/u.test(text) ? EVEN_DIGITS : SHAPED;

const words = new Intl.Segmenter('en', { granularity: 'word' });
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** The report's own document, laid out on pages: same words, numbers and pictures as the mail. */
export async function renderReportPdf(input: Readonly<{ markup: string; chartSvg?: string; asOf: string }>): Promise<Readonly<{ title: string; bytes: Uint8Array }>> {
    const document = parseFragment(input.markup);
    const charts = new Map<string, { chart: Element; bandIndex: number }>();
    const svg = input.chartSvg ? descendants(parseFragment(input.chartSvg), 'svg')[0] : undefined;
    if (svg) {
        for (const [bandIndex, chart] of elements(svg).entries()) {
            const key = attribute(chart, REPORT_CHART_KEY_ATTRIBUTE);
            if (key !== undefined) charts.set(key, { chart, bandIndex });
        }
    }
    const documentText = allText(document);
    const axisText = Array.from(charts.values(), ({ chart }) => elements(chart)).flat()
        .filter(mark => mark.tagName === 'text' && attribute(mark, 'text-anchor') === 'end').map(allText).join(' ');
    const hasScript = REPORT_FONT_SCRIPT.test(documentText) || REPORT_FONT_SCRIPT.test(axisText);
    const bidi = hasScript && (REPORT_RTL_SCRIPT.test(documentText) || REPORT_RTL_SCRIPT.test(axisText))
        ? (await import('bidi-js')).default() : undefined;
    const fontRuns = hasScript ? reportFontRuns : publicProfileFontRuns;
    const title = allText(descendants(document, 'h1')[0] ?? document);
    const { default: PDFDocument } = await import('pdfkit');
    const wide = descendants(document, 'tr').some(row => row.childNodes.length > PORTRAIT_COLUMNS);
    const doc = new PDFDocument({ size: 'A4', layout: wide ? 'landscape' : 'portrait', margin: MARGIN, bufferPages: true,
        ...(hasScript ? { pdfVersion: '1.5' as const } : {}), // Span replacement text requires PDF 1.5.
        // No first font: pdfkit would look for its own on disk, where a compiled Home has none, and one of ours
        // opened here under another name than below is read again for every piece of text.
        font: '', lang: 'en', displayTitle: true,
        info: { Title: title, Creator: 'Happier', Producer: 'Happier', CreationDate: new Date(input.asOf) } });
    const chunks: Buffer[] = [];
    const finished = new Promise<void>((resolve, reject) => { doc.on('data', chunk => chunks.push(chunk)).on('end', resolve).on('error', reject); });
    const left = MARGIN;
    const width = doc.page.width - 2 * MARGIN;
    const bottom = doc.page.height - MARGIN - 12;
    const pageHeight = bottom - MARGIN;
    let y = MARGIN;

    const registered = new Set<PublicProfileFontFace>();
    const loadFace = async (face: PublicProfileFontFace) => {
        registered.add(face);
        doc.registerFont(face, (await readPublicProfileFont(face)).bytes);
    };
    const loadFaces = async (text: string) => {
        for (const primary of ['regular', 'semiBold'] as const) for (const { face } of fontRuns(text, primary)) {
            if (!registered.has(face)) await loadFace(face);
        }
    };
    await loadFaces(documentText);
    if (hasScript && !registered.has('regular')) await loadFace('regular'); // Page numbers and numeric chart axes.
    if (REPORT_FONT_SCRIPT.test(axisText)) await loadFaces(axisText);

    const measure = (text: string, style: Style): Piece[] => fontRuns(text, style.face).map(run => ({
        text: run.text, face: run.face, size: style.size, color: style.color,
        width: doc.font(run.face).fontSize(style.size).widthOfString(run.text, hasScript && REPORT_FONT_SCRIPT.test(run.text) ? shapedFeatures(run.text) : digits(run.text)),
    }));
    const sum = (pieces: readonly Piece[]) => pieces.reduce((total, piece) => total + piece.width, 0);
    const arrangeScriptLines = (lines: Line[], text: string) => {
        const embedding = bidi?.getEmbeddingLevels(text);
        const mirrors = embedding && bidi?.getMirroredCharactersMap(text, embedding.levels);
        let cursor = 0;
        for (const line of lines) {
            const actual = line.pieces.map(piece => piece.text).join('');
            if (actual.length === 0) continue;
            const start = text.indexOf(actual, cursor);
            cursor = start + actual.length;
            // Readers already restore a single RTL direction from the painted glyphs.
            // Mixed lines still need replacement text to preserve the order of their runs.
            if (!bidi || !REPORT_RTL_SCRIPT.test(actual) || Array.from(actual).some(char => {
                const type = bidi.getBidiCharTypeName(char);
                return type === 'L' || type === 'EN' || type === 'AN';
            })) line.actual = actual;
            line.rtl = embedding?.paragraphs.some(paragraph => paragraph.start <= start && start <= paragraph.end && paragraph.level === 1);
            // Split by embedding level as well as face. Fontkit shapes each piece in logical
            // order, and produces right-to-left glyphs for a right-to-left script on its own.
            const logical: { piece: Piece; level: number }[] = [];
            const slots: number[] = [];
            let offset = start;
            for (const piece of line.pieces) {
                let previous: (typeof logical)[number] | undefined;
                for (const { segment } of graphemes.segment(piece.text)) {
                    const level = embedding?.levels[offset] ?? 0;
                    let painted = '';
                    for (let index = 0; index < segment.length; index += 1) {
                        painted += mirrors?.get(offset + index) ?? segment[index];
                    }
                    if (previous?.level === level) previous.piece = { ...previous.piece, text: previous.piece.text + painted };
                    else {
                        previous = { level, piece: { ...piece, text: painted } };
                        logical.push(previous);
                    }
                    for (let index = 0; index < segment.length; index += 1) slots.push(logical.length - 1);
                    offset += segment.length;
                }
            }
            if (embedding && bidi) for (const [first, last] of bidi.getReorderSegments(text, embedding, start, cursor - 1)) {
                for (let firstSlot = first - start, lastSlot = last - start; firstSlot < lastSlot; firstSlot += 1, lastSlot -= 1) {
                    [slots[firstSlot], slots[lastSlot]] = [slots[lastSlot]!, slots[firstSlot]!];
                }
            }
            line.pieces = [...new Set(slots)].flatMap(index => {
                const { piece, level } = logical[index]!;
                let content = piece.text.replace(/\p{Bidi_Control}/gu, '');
                if (!content) return [];
                if (Boolean(level % 2) !== REPORT_RTL_SCRIPT.test(content)) {
                    content = Array.from(graphemes.segment(content), part => part.segment).reverse().join('');
                }
                return [{ ...piece, shaped: true, text: content,
                    width: doc.font(piece.face).fontSize(piece.size).widthOfString(content, shapedFeatures(content)) } as const];
            });
            line.width = sum(line.pieces);
        }
    };
    const breakLines = (runs: readonly Run[], available: number): Line[] => {
        const lines: Line[] = [{ pieces: [], width: 0 }];
        const push = (pieces: readonly Piece[]) => {
            const line = lines.at(-1)!;
            for (const piece of pieces) {
                const last = line.pieces.at(-1);
                if (last && last.face === piece.face && last.size === piece.size && last.color === piece.color) {
                    line.pieces[line.pieces.length - 1] = { ...last, text: last.text + piece.text, width: last.width + piece.width };
                } else line.pieces.push(piece);
                line.width += piece.width;
            }
        };
        for (const run of runs) for (const [index, paragraph] of run.text.split(/\r\n|\n|\r/u).entries()) {
            if (index > 0) lines.push({ pieces: [], width: 0 });
            // Closing punctuation stays with the word before it, so no line starts with a comma or 。
            const units: string[] = [];
            for (const { segment, isWordLike } of words.segment(paragraph)) {
                if (!isWordLike && units.length > 0 && segment.trim() !== '' && units.at(-1)!.trim() !== '') units[units.length - 1] += segment;
                else units.push(segment);
            }
            for (const unit of units) {
                const pieces = measure(unit, run);
                const line = lines.at(-1)!;
                if (line.width + sum(pieces) <= available) { push(pieces); continue; }
                if (unit.trim() === '') { if (line.width > 0) lines.push({ pieces: [], width: 0 }); continue; }
                if (line.width > 0) lines.push({ pieces: [], width: 0 });
                if (sum(pieces) <= available) { push(pieces); continue; }
                for (const { segment } of graphemes.segment(unit)) {
                    const glyph = measure(segment, run);
                    if (lines.at(-1)!.width + sum(glyph) > available && lines.at(-1)!.width > 0) lines.push({ pieces: [], width: 0 });
                    push(glyph);
                }
            }
        }
        if (hasScript) {
            const text = runs.map(run => run.text).join('');
            if (REPORT_FONT_SCRIPT.test(text)) arrangeScriptLines(lines, text);
        }
        return lines;
    };
    const lineHeight = (runs: readonly Run[]) => Math.max(...runs.map(run => run.size), 1) * LINE_HEIGHT;
    const drawLine = (line: Line, x: number, top: number, height: number) => {
        if (line.actual) doc.markContent('Span', { actual: line.actual });
        for (const piece of line.pieces) {
            doc.font(piece.face).fontSize(piece.size).fillColor(piece.color)
                .text(piece.text, x, top + height * 0.75, { ...(piece.shaped ? shapedFeatures(piece.text) : digits(piece.text)), lineBreak: false, baseline: 'alphabetic' });
            x += piece.width;
        }
        if (line.actual) doc.endMarkedContent();
    };
    const ensure = (height: number) => { if (y + height > bottom && y > MARGIN) { doc.addPage(); y = MARGIN; } };
    const paragraph = (runs: readonly Run[], before: number, after: number, keepWithNext = 0) => {
        if (!runs.some(run => run.text.trim())) return;
        const height = lineHeight(runs);
        const lines = breakLines(runs, width);
        ensure(before + height + keepWithNext);
        y += y > MARGIN ? before : 0;
        for (const line of lines) { ensure(height); drawLine(line, line.rtl ? left + width - line.width : left, y, height); y += height; }
        y += after;
    };

    const drawTable = async (table: Element) => {
        const rows = descendants(table, 'tr');
        const columnCount = Math.max(0, ...rows.map(row => row.childNodes.length));
        if (columnCount === 0) return;
        const size = columnCount > PORTRAIT_COLUMNS ? 8 : 9;
        const height = size * LINE_HEIGHT;
        const pad = 4;
        const cells = rows.map(row => elements(row).map(cell => readRuns(cell, { size, color: INK, face: cell.tagName === 'th' ? 'semiBold' : 'regular' })));
        const headed = rows[0]?.childNodes.some(cell => isElement(cell) && cell.tagName === 'th') === true;
        const text = (cell: readonly Run[] | undefined) => (cell ?? []).map(run => run.text).join('');
        const numeric = Array.from({ length: columnCount }, (_, column) => cells.slice(headed ? 1 : 0).every(row => /^-?[\d,.]+$/u.test(text(row[column]))));
        const natural = Array<number>(columnCount).fill(2 * pad + 1);
        for (const [index, row] of cells.entries()) {
            if (index % ROWS_PER_TURN === 0) await giveWay();
            for (const [column, cell] of row.entries()) natural[column] = Math.max(natural[column]!, 2 * pad + 1
                + measure(text(cell), { size, color: INK, face: headed ? 'semiBold' : 'regular' }).reduce((total, piece) => total + piece.width, 0));
        }
        // Narrow columns keep their width; the wide ones share what is left.
        const widths = Array<number>(columnCount).fill(0);
        let open = natural.map((_, column) => column);
        let remaining = width;
        for (;;) {
            const share = remaining / open.length;
            const fitting = open.filter(column => natural[column]! <= share);
            if (fitting.length === 0) { for (const column of open) widths[column] = share; break; }
            for (const column of fitting) { widths[column] = natural[column]!; remaining -= natural[column]!; }
            open = open.filter(column => !fitting.includes(column));
            if (open.length === 0) { for (const column of widths.keys()) widths[column]! += remaining / columnCount; break; }
        }
        const drawRow = (row: readonly (readonly Run[])[], rule: string) => {
            const lines = row.map((cell, column) => breakLines(cell, widths[column]! - 2 * pad));
            const count = Math.max(1, ...lines.map(cell => cell.length));
            const turn = () => { doc.addPage(); y = MARGIN; if (headed && row !== cells[0]) drawRow(cells[0]!, '#b9b5bf'); };
            // A row moves to the next page whole, unless no page could hold it.
            if (y + count * height + 2 * pad > bottom && (count * height + 2 * pad <= pageHeight / 2 || y + height + 2 * pad > bottom)) turn();
            y += pad;
            for (let index = 0; index < count; index += 1) {
                if (y + height > bottom) turn();
                let x = left;
                for (const [column, cell] of lines.entries()) {
                    const line = cell[index];
                    if (line) drawLine(line, numeric[column] || line.rtl ? x + widths[column]! - pad - line.width : x + pad, y, height);
                    x += widths[column]!;
                }
                y += height;
            }
            y += pad;
            doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.5).strokeColor(rule).stroke();
        };
        const caption = elements(table).find(child => child.tagName === 'caption');
        if (caption) paragraph(readRuns(caption, { size: 9, color: QUIET, face: 'regular' }), 4, 2, 3 * height);
        for (const [index, row] of cells.entries()) {
            if (index % ROWS_PER_TURN === 0) await giveWay();
            drawRow(row, headed && index === 0 ? '#b9b5bf' : HAIRLINE);
        }
        y += 10;
    };

    /** A chart's points, side by side so sixty days stay a short block. */
    const drawPoints = (list: Element) => {
        const style: Style = { size: 8.5, color: INK, face: 'regular' };
        const items = elements(list).map(item => readRuns(item, style));
        const widest = Math.max(1, ...items.map(item => item.flatMap(run => measure(run.text, style)).reduce((total, piece) => total + piece.width, 0)));
        const columns = Math.max(1, Math.floor((width + 16) / (widest + 16)));
        const height = style.size * LINE_HEIGHT + 2;
        for (let start = 0; start < items.length; start += columns) {
            const lines = items.slice(start, start + columns).map(item => breakLines(item, width / columns));
            const count = Math.max(...lines.map(item => item.length));
            for (let index = 0; index < count; index += 1) {
                ensure(height);
                lines.forEach((item, column) => { if (item[index]) drawLine(item[index], left + column * width / columns, y, height); });
                y += height;
            }
        }
        y += 8;
    };

    const chartScale = Math.min(1, width / REPORT_CHART_LAYOUT.width);
    const drawChart = (chart: Element, bandIndex: number) => {
        const number = (element: Element, name: string) => Number(attribute(element, name) ?? 0);
        const hatches = new Map(descendants(chart, 'pattern').map(pattern => [`url(#${attribute(pattern, 'id')})`, attribute(descendants(pattern, 'rect')[0]!, 'fill')!]));
        doc.save().translate(left, y - (bandIndex * REPORT_CHART_LAYOUT.bandHeight + REPORT_CHART_LAYOUT.nameY) * chartScale).scale(chartScale);
        for (const mark of elements(chart)) {
            if (mark.tagName === 'defs') continue;
            const fill = attribute(mark, 'fill');
            if (mark.tagName === 'text') {
                // The page already says the chart's name above it; what is left are the values that end at the axis.
                if (attribute(mark, 'text-anchor') !== 'end') continue;
                const value = allText(mark);
                if (hasScript && REPORT_FONT_SCRIPT.test(value)) {
                    const size = number(mark, 'font-size');
                    const line = breakLines([{ text: value, size, face: 'regular', color: fill ?? QUIET }], Infinity)[0]!;
                    drawLine(line, number(mark, 'x') - line.width, number(mark, 'y'), 0);
                } else {
                    doc.font('regular').fontSize(number(mark, 'font-size')).fillColor(fill ?? QUIET)
                        .text(value, number(mark, 'x') - doc.widthOfString(value, EVEN_DIGITS), number(mark, 'y'), { ...EVEN_DIGITS, lineBreak: false, baseline: 'alphabetic' });
                }
                continue;
            }
            const stroke = attribute(mark, 'stroke');
            const partial = fill === undefined ? undefined : hatches.get(fill);
            const dressed = partial ? { fill: '#ffffff', stroke: partial, lineWidth: 1.5 }
                : { fill: fill === 'none' ? undefined : fill, stroke, lineWidth: Number(attribute(mark, 'stroke-width') ?? 1) };
            if (mark.tagName === 'path') doc.path(attribute(mark, 'd') ?? '');
            else if (mark.tagName === 'circle') doc.circle(number(mark, 'cx'), number(mark, 'cy'), number(mark, 'r'));
            else if (mark.tagName === 'rect') doc.rect(number(mark, 'x'), number(mark, 'y'), number(mark, 'width'), number(mark, 'height'));
            else if (mark.tagName === 'line') doc.moveTo(number(mark, 'x1'), number(mark, 'y1')).lineTo(number(mark, 'x2'), number(mark, 'y2'));
            else continue;
            doc.lineWidth(dressed.lineWidth).lineCap('round').lineJoin('round');
            if (mark.tagName !== 'line' && dressed.fill && dressed.stroke) doc.fillAndStroke(dressed.fill, dressed.stroke);
            else if (mark.tagName !== 'line' && dressed.fill) doc.fill(dressed.fill);
            else doc.stroke(dressed.stroke ?? INK);
        }
        doc.restore();
        y += REPORT_CHART_LAYOUT.chartHeight * chartScale + 6;
    };

    const walk = async (node: { childNodes: Node[] }) => {
        for (const element of elements(node)) {
            const text = (size: number, face: Style['face'] = 'regular', color = INK) => readRuns(element, { size, face, color });
            switch (element.tagName) {
                case 'style': case 'img': break;
                case 'h1': paragraph(text(18, 'semiBold'), 0, 0, 30); break;
                case 'h2':
                    // A chart is as tall as a third of the page, so its section starts where the chart fits.
                    ensure(element.parentNode && descendants(element.parentNode, 'h3').some(heading => attribute(heading, REPORT_CHART_KEY_ATTRIBUTE) !== undefined) ? REPORT_CHART_LAYOUT.chartHeight * chartScale + 120 : 90);
                    if (y > MARGIN) {
                        y += 12;
                        doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.5).strokeColor(HAIRLINE).stroke();
                    }
                    paragraph(text(13.5, 'semiBold'), 12, 4, 40);
                    break;
                case 'h3': {
                    const key = attribute(element, REPORT_CHART_KEY_ATTRIBUTE);
                    const band = key === undefined ? undefined : charts.get(key);
                    paragraph(text(10.5, 'semiBold'), 6, 4, band ? REPORT_CHART_LAYOUT.chartHeight * chartScale + 20 : 20);
                    if (band) drawChart(band.chart, band.bandIndex);
                    break;
                }
                case 'h4': paragraph(text(9, 'semiBold'), 4, 2, 14); break;
                case 'p': paragraph(text(10), 2, 4); break;
                case 'ul': drawPoints(element); break;
                case 'table': await drawTable(element); break;
                default: await walk(element);
            }
        }
    };
    await walk(document);

    const { count } = doc.bufferedPageRange();
    const footer: Style = { size: 8, color: QUIET, face: 'regular' };
    for (let page = 0; page < count; page += 1) {
        doc.switchToPage(page);
        const number = `${page + 1} / ${count}`;
        const numberWidth = measure(number, footer).reduce((total, piece) => total + piece.width, 0);
        drawLine(breakLines([{ ...footer, text: title }], width - numberWidth - 24)[0]!, left, doc.page.height - MARGIN + 4, 12);
        drawLine(breakLines([{ ...footer, text: number }], width)[0]!, left + width - numberWidth, doc.page.height - MARGIN + 4, 12);
    }
    if (bidi) {
        // PDFKit 0.20 writes the subset's glyph mappings at end(). Fontkit gives the
        // source letter to the base glyph and none to its separately positioned dots.
        // Map the dots to a zero-width space so readers don't fall back to a raw glyph id.
        const { _fontFamilies } = doc as PDFKit.PDFDocument & {
            readonly _fontFamilies: Partial<Record<PublicProfileFontFace, { unicode: number[][] }>>;
        };
        for (const face of ['arabic', 'arabicSemiBold'] as const) {
            const unicode = _fontFamilies[face]?.unicode;
            if (!unicode) continue;
            for (const [cid, codePoints] of unicode.entries()) {
                if (codePoints.length === 0) unicode[cid] = [0x200b];
            }
        }
    }
    doc.end();
    await finished;
    return { title, bytes: new Uint8Array(Buffer.concat(chunks)) };
}
