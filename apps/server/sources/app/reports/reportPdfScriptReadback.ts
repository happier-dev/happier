import { inflateSync } from 'node:zlib';
import { expect } from 'vitest';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { reportPdfScriptFixtures } from './reportPdfScriptFixtures';

function actualText(bytes: Uint8Array): string[] {
    const pdf = Buffer.from(bytes);
    return [...pdf.toString('latin1').matchAll(/<<(?:[^>]|>(?!>))*?\/Length (\d+)(?:[^>]|>(?!>))*?>>\nstream\n/gu)]
        .filter(match => match[0].includes('/FlateDecode'))
        .flatMap(match => {
            const start = match.index + match[0].length;
            const stream = inflateSync(pdf.subarray(start, start + Number(match[1]))).toString('latin1');
            return [...stream.matchAll(/\/ActualText \(((?:\\[\s\S]|[^\\)])*)\)/gu)].map(([, value]) => {
                const escapes: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
                const encoded = Buffer.from(value!.replace(/\\(.)/gu, (_, char: string) => escapes[char] ?? char), 'latin1');
                return encoded.subarray(2).swap16().toString('utf16le');
            });
        });
}

export async function expectReportPdfScript(bytes: Uint8Array, fixture: (typeof reportPdfScriptFixtures)[number]) {
    const { heading, text, script, rtl, visual } = fixture;
    expect(Buffer.from(bytes.subarray(0, 8)).toString('ascii')).toBe('%PDF-1.5');
    const loading = getDocument({ data: bytes.slice(), fontExtraProperties: true });
    try {
        const page = await (await loading.promise).getPage(1);
        const { fnArray, argsArray } = await page.getOperatorList();
        const shown = argsArray.flatMap((args, index) => fnArray[index] === OPS.showText ? args[0] : []);
        expect(shown.every(glyph => typeof glyph === 'number' || glyph.originalCharCode > 0)).toBe(true);
        expect(shown.map(glyph => typeof glyph === 'number' ? '' : glyph.unicode).join('')).toContain(visual);
        const copied = actualText(bytes);
        expect(copied.filter(value => value === text)).toHaveLength(2);
        if (rtl) expect(copied).not.toContain(heading);
        else expect(copied[0]).toBe(heading);
        const lines = copied.slice(rtl ? 1 : 2, -1);
        expect(lines.length).toBeGreaterThan(1);
        const words = (text + ' ').repeat(7).trim();
        expect(lines.join('').replace(/\s/gu, '')).toEqual(words.replace(/\s/gu, ''));
        if (script === 'Thai') {
            const segments = new Intl.Segmenter('th', { granularity: 'word' }).segment(words);
            let offset = 0;
            for (const line of lines) {
                offset = words.indexOf(line, offset) + line.length;
                expect(segments.containing(offset - 1)?.segment).toSatisfy((word: string) => line.endsWith(word));
            }
        }
        const { items } = await page.getTextContent();
        const labels = items.flatMap(item => 'str' in item && item.str.trim() ? [item] : []);
        const name = labels.find(item => item.str === 'Name')!;
        const label = labels.find(item => item.str === 'Label')!;
        const row = labels.filter(item => item.transform[5] === name.transform[5]);
        const total = [...row].reverse().find(item => item.str === '567.5')!;
        const center = row.filter(item => item.transform[4] > name.transform[4] + name.width && item !== total);
        const head = labels.filter(item => item.transform[5] === label.transform[5] && item !== label && item.str !== 'Total');
        const rightEdge = (part: typeof labels) => Math.max(...part.map(item => item.transform[4] + item.width));
        expect(center.length).toBeGreaterThan(0);
        expect(rightEdge(center)).toBeLessThan(total.transform[4]);
        if (rtl) expect(rightEdge(center)).toBeCloseTo(rightEdge(head), 0);
        const chart = labels.find(item => item.str === 'Chart')!;
        const axis = labels.filter(item => item.transform[5] < chart.transform[5] && item.transform[5] > chart.transform[5] - 100);
        expect(axis.length).toBeGreaterThan(0);
        const axisRight = 48 + 170 * (page.view[2]! - 96) / 640;
        // PDF.js can report the bounding box of a positioning sign without the full advance.
        expect(Math.abs(rightEdge(axis) - axisRight)).toBeLessThan(script === 'Hindi' ? 10 : 0.5);
        expect(fnArray).toContain(OPS.constructPath);
    } finally {
        await loading.destroy();
    }
}
