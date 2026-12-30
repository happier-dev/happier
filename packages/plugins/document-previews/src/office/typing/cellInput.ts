import type { OfficeEditable, OfficeDraft } from './typing.js';

type Editable = Extract<OfficeEditable, { ok: true }>;
type CellInput = { value: string | number; words?: OfficeDraft['words'] };

const quotedFormat = /"[^"]*"|\\.|\[[^\]]*\]/gu;

export function cellDateOrder(numberFormat: string): readonly string[] {
    const format = numberFormat.split(';', 1)[0].replace(quotedFormat, '').toLowerCase();
    const order = format.match(/d+|m+|y+/g)?.map(token => token[0]) ?? [];
    return order.length === 3 && new Set(order).size === 3 ? order : [];
}

function dateValue(text: string, editable: Editable): number | undefined {
    const order = cellDateOrder(editable.numberFormat ?? '');
    const parts = /^(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})$/u.exec(text);
    if (!order.length || !parts) return;
    const values = parts.slice(1).map(Number);
    const dateOrder = parts[1].length === 4 ? ['y', 'm', 'd'] : order;
    let year = values[dateOrder.indexOf('y')];
    const month = values[dateOrder.indexOf('m')];
    const day = values[dateOrder.indexOf('d')];
    if (year < 100) year += year < 30 ? 2000 : 1900;
    const timestamp = Date.UTC(year, month - 1, day);
    const date = new Date(timestamp);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return;
    const start = editable.date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
    // Excel's 1900 system reserves a day for 29 February 1900.
    return (timestamp - start) / 86_400_000 + Number(!editable.date1904 && timestamp >= Date.UTC(1900, 2, 1));
}

function numericValue(text: string, decimal: string): number | undefined {
    const value = text.trim().replace(/\u2212/gu, '-').replace(/^([+-]?)\s*\p{Sc}\s*|\s*\p{Sc}$/gu, '$1');
    const parts = /^([+-]?)([0-9.,'\u2019\u0020\u00a0\u202f]+)([eE][+-]?\d+)?$/u.exec(value);
    if (!parts) return;
    const [, sign, digits, exponent = ''] = parts;
    const dot = digits.lastIndexOf('.');
    const comma = digits.lastIndexOf(',');
    let separator = dot > comma ? '.' : ',';
    if (dot === -1 && comma === -1) separator = '';
    else if (dot === -1 || comma === -1) {
        const occurrences = digits.split(separator);
        if (occurrences.length > 2 || (occurrences[1].length === 3
            && separator !== decimal && /^[1-9]\d{0,2}$/u.test(occurrences[0]))) separator = '';
    }
    const fractions = separator ? digits.split(separator) : [digits];
    if (fractions.length > 2) return;
    const [whole, fraction] = fractions;
    if (fraction !== undefined && !/^\d+$/u.test(fraction)) return;
    const integer = /^\d*$/u.test(whole) ? whole
        : /^\d{1,3}([.,'\u2019\u0020\u00a0\u202f])\d{3}(?:\1\d{3})*$/u.test(whole)
            ? whole.replace(/\D/gu, '') : undefined;
    if (integer === undefined || (!integer && fraction === undefined)) return;
    const number = Number(sign + integer + (fraction === undefined ? '' : '.' + fraction) + exponent);
    return Number.isFinite(number) ? number : undefined;
}

/** Preserve typed words exactly. Normalization affects only the value sent to a numeric spreadsheet cell. */
export function readCellInput(text: string, editable: Editable, locale: string): CellInput {
    const date = dateValue(text.trim(), editable);
    if (date !== undefined) return { value: date };
    if (editable.input !== 'number' && !cellDateOrder(editable.numberFormat ?? '').length) return { value: text };
    const decimal = new Intl.NumberFormat(locale).formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.';
    const number = numericValue(text, decimal);
    if (number !== undefined) return { value: number };
    const tokens = [...text.matchAll(/[+-]?\d+(?:(?:[.,'\u2019\u0020\u00a0\u202f])\d+)*/gu)];
    const candidate = tokens.length === 1 ? numericValue(tokens[0][0], decimal) : undefined;
    return { value: text, words: { number: candidate === undefined ? null : { typed: tokens[0][0], shown: tokens[0][0] } } };
}
