import { attribute, element, elements, escapeHtml, type XmlElement } from './xml.js';

/** The width the picture's page is laid out in; whoever draws it small scales this. */
export const SHEET_PICTURE_WIDTH_PX = 560;
/** More rows than any small picture shows. */
const ROWS = 40;
const COLUMNS = 40;
const DEFAULT_COLUMN_CHARACTERS = 8.43;
const DEFAULT_ROW_POINTS = 15;

type Sheet = Readonly<{ rows: readonly XmlElement[]; label: (cell: XmlElement) => string }>;
type Look = Readonly<{ css: string; format: string }>;

const BUILT_IN_FORMATS: Readonly<Record<string, string>> = {
    1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%',
    14: 'dd/mm/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 22: 'dd/mm/yyyy h:mm', 37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00',
};

/** A number the way its cell shows it: the currency or unit around it, decimals, thousands, percent, a date. */
export function cellNumberText(value: string, code: string): string {
    const number = Number(value);
    if (!value || !Number.isFinite(number)) return value;
    const [positive = '', negative] = code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/u);
    const section = (number < 0 && negative) || positive;
    const words: string[] = [];
    const bare = section.replace(/"([^"]*)"|\\(.)|\[\$([^\]-]*)[^\]]*\]|\[[^\]]*\]|[_*]./gu, (_match, quoted?: string, escaped?: string, currency?: string) => {
        words.push(quoted ?? escaped ?? currency ?? '');
        return `\u0000${words.length - 1}\u0000`;
    });
    const literal = (text: string) => text.replace(/\u0000(\d+)\u0000/gu, (_match, index: string) => words[Number(index)]!);
    if (/[dmy]/iu.test(bare) && !/[#0]/u.test(bare.replace(/\u0000\d+\u0000/gu, ''))) {
        const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(number) * 86_400_000);
        return new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', month: 'short',
            ...(/d/iu.test(bare) ? { day: 'numeric' } : {}), ...(/y/iu.test(bare) ? { year: 'numeric' } : {}) }).format(date);
    }
    const pattern = /[#0?][#0?,]*(?:\.[#0?]+)?/u.exec(bare.replace(/\u0000\d+\u0000/gu, match => match.replace(/\d/gu, '\u0001')));
    if (!pattern) return String(Number(number.toPrecision(10)));
    const [whole, decimals = ''] = pattern[0].split('.');
    const shown = new Intl.NumberFormat(undefined, {
        useGrouping: whole!.includes(','), minimumFractionDigits: decimals.replace(/[^0]/gu, '').length, maximumFractionDigits: decimals.length,
    }).format(Math.abs(number) * (bare.includes('%') ? 100 : 1));
    const text = literal(bare.slice(0, pattern.index)) + shown + literal(bare.slice(pattern.index + pattern[0].length));
    return (number < 0 && !negative ? '-' : '') + text.trim();
}

function themeColors(theme: XmlElement | undefined): readonly string[] {
    const scheme = theme && element(theme, 'themeElements');
    const colors = scheme && element(scheme, 'clrScheme');
    const values = (colors ? elements(colors) : []).map(item => {
        const [color] = elements(item);
        return attribute(color, 'lastClr') ?? attribute(color, 'val') ?? '';
    });
    // Cells count light before dark; the theme lists dark first.
    return [values[1], values[0], values[3], values[2], ...values.slice(4)].map(value => value ?? '');
}

/** The file's colour on paper, and the same colour on the dark sheet of the hosted page: turned, its hue kept (office.css). */
function color(node: XmlElement | undefined, theme: readonly string[]): string | undefined {
    const written = attribute(node, 'rgb')?.slice(-6) ?? theme[Number(attribute(node, 'theme') ?? NaN)];
    if (!written || !/^[\da-f]{6}$/iu.test(written)) return;
    const tint = Number(attribute(node, 'tint') ?? 0) || 0;
    const paper = [0, 2, 4].map(at => Number.parseInt(written.slice(at, at + 2), 16))
        .map(part => tint > 0 ? part + (255 - part) * tint : part * (1 + tint));
    const [red, green, blue] = paper.map(part => 229.5 - part * 0.8) as [number, number, number];
    const turned = [red * -0.574 + green * 1.43 + blue * 0.144, red * 0.426 + green * 0.43 + blue * 0.144, red * 0.426 + green * 1.43 + blue * -0.856];
    const rgb = (parts: readonly number[]) => `rgb(${parts.map(part => Math.round(Math.min(255, Math.max(0, part)))).join(' ')})`;
    return `light-dark(${rgb(paper)},${rgb(turned)})`;
}

function readLooks(styles: XmlElement | undefined, theme: XmlElement | undefined): readonly Look[] {
    if (!styles) return [];
    const colors = themeColors(theme);
    const list = (name: string) => { const node = element(styles, name); return node ? elements(node) : []; };
    const formats = new Map(list('numFmts').map(item => [attribute(item, 'numFmtId'), attribute(item, 'formatCode') ?? '']));
    const fonts = list('fonts').map(font => {
        const bold = element(font, 'b');
        const size = Number(attribute(element(font, 'sz'), 'val') ?? 11);
        const ink = color(element(font, 'color'), colors);
        return `${bold && attribute(bold, 'val') !== '0' ? 'font-weight:600;' : ''}${size === 11 ? '' : `font-size:${size / 11}em;`}`
            + (ink ? `color:${ink};` : '');
    });
    const fills = list('fills').map(fill => {
        const pattern = element(fill, 'patternFill');
        const paint = attribute(pattern, 'patternType') === 'solid' ? color(pattern && element(pattern, 'fgColor'), colors) : undefined;
        // Grid lines end at a fill.
        return paint ? `background:${paint};border-color:${paint};` : '';
    });
    const borders = list('borders').map(border => (['top', 'bottom'] as const)
        .map(side => attribute(element(border, side), 'style') ? `border-${side}:1.5px solid currentColor;` : '').join(''));
    return list('cellXfs').map(xf => {
        const align = attribute(element(xf, 'alignment'), 'horizontal');
        const id = attribute(xf, 'numFmtId') ?? '0';
        return { format: formats.get(id) ?? BUILT_IN_FORMATS[id] ?? '',
            css: (fonts[Number(attribute(xf, 'fontId'))] ?? '') + (fills[Number(attribute(xf, 'fillId'))] ?? '') + (borders[Number(attribute(xf, 'borderId'))] ?? '')
                + (align === 'center' ? 'text-align:center;' : align === 'right' ? 'text-align:end;' : align === 'left' ? 'text-align:start;' : '') };
    });
}

export function cellPosition(ref: string): readonly [column: number, row: number] {
    const [, letters = '', digits = ''] = /^([A-Z]+)(\d+)$/u.exec(ref) ?? [];
    return [[...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0), Number(digits)];
}

const page = `<style>:root{color-scheme:light dark}body{margin:0;font:14.67px/1.2 system-ui;color:light-dark(#000,#e6e6e6);background:light-dark(#fff,#1a1a1a);overflow:hidden}
table{border-collapse:collapse;table-layout:fixed}td{border:1px solid light-dark(#eee,#2b2b2b);padding:0 5px;white-space:nowrap;vertical-align:middle}
td.n{text-align:end}td.c{overflow:hidden}</style>`;

/** The top of a sheet as the file has it: widths, fills, bold, formats. Words are cut at the edge, never wrapped. */
export function sheetPicture(sheet: XmlElement, { rows, label }: Sheet, styles?: XmlElement, theme?: XmlElement): string {
    const looks = readLooks(styles, theme);
    const cells = new Map<string, { text: string; number: boolean; css: string }>();
    const heights = new Map<number, number>();
    const columnsNode = element(sheet, 'cols');
    const widths = columnsNode ? elements(columnsNode, 'col') : [];
    let lastRow = 0;
    let lastColumn = 0;
    let nextRow = 1;
    for (const row of rows) {
        const at = Number(attribute(row, 'r')) || nextRow;
        nextRow = at + 1;
        if (at > ROWS) break;
        heights.set(at, attribute(row, 'hidden') === '1' ? 0 : Number(attribute(row, 'ht')) || DEFAULT_ROW_POINTS);
        let nextColumn = 1;
        for (const cell of elements(row, 'c')) {
            const column = cellPosition(attribute(cell, 'r') ?? '')[0] || nextColumn;
            nextColumn = column + 1;
            if (column > COLUMNS) break;
            const look = looks[Number(attribute(cell, 's') ?? 0)];
            const type = attribute(cell, 't') ?? 'n';
            const raw = label(cell);
            const number = type === 'n' && raw !== '';
            const text = number ? cellNumberText(raw, look?.format ?? '') : raw;
            if (!text && !look?.css) continue;
            cells.set(`${column}:${at}`, { text, number, css: look?.css ?? '' });
            lastRow = Math.max(lastRow, at);
            lastColumn = Math.max(lastColumn, column);
        }
    }
    const spans = new Map<string, readonly [number, number]>();
    const covered = new Set<string>();
    const merges = element(sheet, 'mergeCells');
    for (const merge of merges ? elements(merges, 'mergeCell') : []) {
        const [from, to = from] = (attribute(merge, 'ref') ?? '').split(':').map(cellPosition);
        if (!from?.[0] || !to || from[1] > lastRow || from[0] > lastColumn) continue;
        const right = Math.min(to[0], lastColumn);
        const bottom = Math.min(to[1], lastRow);
        spans.set(from.join(':'), [right - from[0] + 1, bottom - from[1] + 1]);
        for (let row = from[1]; row <= bottom; row += 1) for (let column = from[0]; column <= right; column += 1) covered.add(`${column}:${row}`);
        covered.delete(from.join(':'));
    }
    const pixels = Array.from({ length: lastColumn }, (_unused, index) => {
        const own = widths.find(item => Number(attribute(item, 'min')) <= index + 1 && Number(attribute(item, 'max')) >= index + 1);
        return attribute(own, 'hidden') === '1' ? 0 : Math.trunc(Number(attribute(own, 'width') ?? DEFAULT_COLUMN_CHARACTERS) * 7 + 5);
    });
    const width = pixels.reduce((sum, item) => sum + item, 0);
    // A narrow sheet fills the picture; a wide one stays readable and runs over its edge.
    const zoom = width ? Math.max(1, SHEET_PICTURE_WIDTH_PX / width) : 1;
    const body = [`<table style="width:${width}px;zoom:${zoom.toFixed(3)}"><colgroup>${pixels.map(item => `<col style="width:${item}px">`).join('')}</colgroup><tbody>`];
    for (let row = 1; row <= lastRow; row += 1) {
        body.push(`<tr style="height:${Math.round((heights.get(row) ?? DEFAULT_ROW_POINTS) * 4 / 3)}px">`);
        for (let column = 1; column <= lastColumn; column += 1) {
            const key = `${column}:${row}`;
            if (covered.has(key)) continue;
            const cell = cells.get(key);
            const span = spans.get(key);
            const next = column + (span?.[0] ?? 1);
            // Words run on over an empty neighbour, as they do in the sheet itself.
            const kind = [cell?.number && 'n', (next > lastColumn || cells.get(`${next}:${row}`)?.text) && 'c'].filter(Boolean).join(' ');
            body.push(`<td${kind && ` class="${kind}"`}${span ? ` colspan="${span[0]}" rowspan="${span[1]}"` : ''}${cell?.css ? ` style="${cell.css}"` : ''}>${escapeHtml(cell?.text ?? '')}</td>`);
        }
        body.push('</tr>');
    }
    return `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${page}</head><body>${body.join('')}</tbody></table></body></html>`;
}
