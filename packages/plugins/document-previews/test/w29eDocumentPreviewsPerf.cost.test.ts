import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { DocumentArchive, createDecodedBudget } from '../src/archive.js';
import { previewOffice } from '../src/formats/office.js';

function buildZip(entries: readonly (readonly [string, string | Buffer])[]): Buffer {
    const locals: Buffer[] = [];
    const records: Buffer[] = [];
    let offset = 0;
    for (const [filename, body] of entries) {
        const name = Buffer.from(filename);
        const content = Buffer.from(body);
        const compressed = deflateRawSync(content);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(content.length, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, compressed);
        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50);
        record.writeUInt16LE(0x314, 4);
        record.writeUInt16LE(20, 6);
        record.writeUInt16LE(0x800, 8);
        record.writeUInt16LE(8, 10);
        record.writeUInt32LE(compressed.length, 20);
        record.writeUInt32LE(content.length, 24);
        record.writeUInt16LE(name.length, 28);
        record.writeUInt32LE(offset, 42);
        records.push(record, name);
        offset += local.length + name.length + compressed.length;
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(records.reduce((sum, r) => sum + r.length, 0), 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...records, eocd]);
}

function buildWorkbookZip(rowCount: number): Buffer {
    const sharedStrings = Array.from({ length: 40 }, (_, i) => `<si><t>Value ${i} — é 🚀</t></si>`).join('');
    const makeSheet = (prefix: string) => {
        const rows = Array.from({ length: rowCount }, (_, r) => {
            const cells = Array.from({ length: 6 }, (_, c) => {
                const col = String.fromCharCode(65 + c);
                return c % 2 === 0
                    ? `<c r="${col}${r + 1}" t="s"><v>${(r + c) % 40}</v></c>`
                    : `<c r="${col}${r + 1}"><v>${prefix}${r * 10 + c}</v></c>`;
            }).join('');
            return `<row>${cells}</row>`;
        }).join('');
        return `<worksheet><sheetData>${rows}</sheetData></worksheet>`;
    };
    return buildZip([
        ['xl/workbook.xml', '<workbook><sheets><sheet name="Summary" r:id="r1"/><sheet name="Details" r:id="r2"/></sheets></workbook>'],
        ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>'],
        ['xl/sharedStrings.xml', `<sst>${sharedStrings}</sst>`],
        ['xl/worksheets/sheet1.xml', makeSheet('1')],
        ['xl/worksheets/sheet2.xml', makeSheet('2')],
    ]);
}

describe('w29e document-previews cost contracts', () => {
    it('does not yield via setTimeout every 16 KiB while inflating a large compressed member', async () => {
        // High-entropy payload stays ~512 KiB compressed so fixed 16 KiB yielding fires 32+ setTimeout(0) hops.
        const payload = randomBytes(512 * 1024);
        const archive = new DocumentArchive(buildZip([['blob.bin', payload]]));
        const entry = archive.find('blob.bin')!;
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        try {
            const decoded = await archive.read(entry, createDecodedBudget());
            expect(decoded.truncated).toBe(false);
            expect(Buffer.compare(Buffer.from(decoded.bytes), payload)).toBe(0);
            expect(setTimeoutSpy.mock.calls.length).toBeLessThanOrEqual(4);
        } finally {
            setTimeoutSpy.mockRestore();
        }
    });

    it('avoids per-cell TextEncoder.encode allocations and reuses workbook sharedStrings across sheet switches', async () => {
        const archive = new DocumentArchive(buildWorkbookZip(60)); // 360 cells per sheet
        const readSpy = vi.spyOn(archive, 'read');
        const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
        try {
            const preview = await previewOffice('xlsx', archive);
            expect(preview.parts).toHaveLength(2);
            encodeSpy.mockClear();
            readSpy.mockClear();

            const first = await preview.select('1');
            expect(first.kind).toBe('document');
            // Zero per-chunk TextEncoder.encode() allocations (only the final bundle encoding).
            expect(encodeSpy.mock.calls.length).toBeLessThanOrEqual(2);

            const second = await preview.select('2');
            expect(second.kind).toBe('document');
            const backToFirst = await preview.select('1');
            expect(backToFirst.kind).toBe('document');

            const sharedStringReads = readSpy.mock.calls.filter(([entry]) => entry.name === 'xl/sharedStrings.xml');
            expect(sharedStringReads).toHaveLength(1);
        } finally {
            readSpy.mockRestore();
            encodeSpy.mockRestore();
        }
    });
});
