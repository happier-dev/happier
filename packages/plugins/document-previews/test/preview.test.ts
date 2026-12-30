import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol/plugins/openableContent';
import { ArtifactHtmlBundleV1Schema } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { buildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';

import { readDocumentPreview, type DocumentFormat, type PreparePreview, type PreviewPage } from '../src/preview.js';
import { DocumentArchive } from '../src/archive.js';
import { previewZip } from '../src/formats/zip.js';
import { previewEpub } from '../src/formats/epub.js';
import { previewOffice } from '../src/formats/office.js';

const cap = HARD_OPENABLE_CONTENT_MAX_BYTES_V1;
const ref = { kind: 'workspaceFile', handle: 'opaque' } as const;
const withFormat = (format: DocumentFormat): PreparePreview => format === 'zip' ? previewZip
    : format === 'epub' ? previewEpub : (archive, signal) => previewOffice(format, archive, signal);

function zip(fields: readonly (readonly [string | Buffer, string | Buffer, { claimedSize?: number; unixMode?: number; method?: number; flags?: number }?])[]): Buffer {
    const locals: Buffer[] = [];
    const records: Buffer[] = [];
    let offset = 0;
    for (const [filename, body, options] of fields) {
        const name = typeof filename === 'string' ? Buffer.from(filename) : filename;
        const content = Buffer.from(body);
        const compressed = deflateRawSync(content);
        const size = options?.claimedSize ?? content.length;
        const method = options?.method ?? 8;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(options?.flags ?? 0x800, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, compressed);
        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50);
        record.writeUInt16LE(0x314, 4);
        record.writeUInt16LE(20, 6);
        record.writeUInt16LE(options?.flags ?? 0x800, 8);
        record.writeUInt16LE(method, 10);
        record.writeUInt32LE(compressed.length, 20);
        record.writeUInt32LE(size, 24);
        record.writeUInt16LE(name.length, 28);
        record.writeUInt32LE((options?.unixMode ?? 0) * 65536, 38);
        record.writeUInt32LE(offset, 42);
        records.push(record, name);
        offset += local.length + name.length + compressed.length;
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50);
    eocd.writeUInt16LE(fields.length, 8);
    eocd.writeUInt16LE(fields.length, 10);
    eocd.writeUInt32LE(records.reduce((sum, record) => sum + record.length, 0), 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...records, eocd]);
}

function fileHost(bytes: Buffer, format: DocumentFormat) {
    return {
        statOpenableContent: vi.fn(async () => ({
            status: 'ready' as const, sizeBytes: bytes.length, contentClass: 'binary' as const,
            extension: '.' + format, mimeType: 'application/octet-stream',
            revision: 'file-revision',
        })),
        readOpenableContent: vi.fn(async () => ({
            status: 'ready' as const, revision: 'file-revision',
            content: { kind: 'base64' as const, base64: bytes.toString('base64') },
        })),
    };
}

function html(page: PreviewPage): string {
    if (page.kind !== 'document') throw new Error('Expected a passive document');
    const bundle = ArtifactHtmlBundleV1Schema.parse(page.bundle);
    expect(bundle.requestedCapabilities).toEqual({ network: 'none' });
    return Buffer.from(bundle.files[bundle.entrypoint].contentBase64, 'base64').toString('utf8');
}

describe('mounted document preview', () => {
    it('ZIP opens a healthy member, caps actual decoded bytes despite a false header, and keeps unsafe names virtual', async () => {
        const bytes = zip([
            ['reports/health.txt', 'all well'],
            ['../outside.txt', 'still a virtual member'],
            ['shortcut', '../outside.txt', { unixMode: 0o120777 }],
            ['compressed.txt', Buffer.alloc(cap + 512 * 1024, 'x'), { claimedSize: 1 }],
            ['unreadable.txt', 'bad codec', { method: 42 }],
        ]);
        const host = fileHost(bytes, 'zip');
        const result = await readDocumentPreview(host, ref, withFormat('zip'));
        expect(result.status).toBe('ready');
        if (result.status !== 'ready') return;
        const byName = new Map(result.preview.parts.map(part => [part.label, part]));
        const select = (name: string) => result.preview.select(byName.get(name)!.id);
        expect(byName.get('shortcut')?.kind).toBe('symlink');
        expect(await select('reports/health.txt')).toEqual({ kind: 'text', text: 'all well', truncated: false });
        expect(await select('../outside.txt')).toEqual({ kind: 'text', text: 'still a virtual member', truncated: false });
        const bomb = await select('compressed.txt');
        expect(bomb).toMatchObject({ kind: 'text', truncated: true });
        if (bomb.kind === 'text') expect(Buffer.byteLength(bomb.text)).toBe(cap);
        expect(await select('reports/health.txt')).toEqual({ kind: 'text', text: 'all well', truncated: false });
        expect(await select('unreadable.txt')).toEqual({ kind: 'unsupported' });
        expect(host.readOpenableContent).toHaveBeenCalledExactlyOnceWith({
            ref, expectedRevision: 'file-revision', maxBytes: cap,
        }, undefined);
    });

    it.each([
        { encoding: 'CP437', name: Buffer.from([0x63, 0x61, 0x66, 0x82, 0x2e, 0x74, 0x78, 0x74]), flags: 0 },
        { encoding: 'flagged UTF-8', name: 'café.txt', flags: 0x800 },
        { encoding: 'unflagged UTF-8', name: 'café.txt', flags: 0 },
    ])('displays and opens a ZIP member with a $encoding filename', async ({ name, flags }) => {
        const host = fileHost(zip([[name, 'coffee', { flags }]]), 'zip');
        const result = await readDocumentPreview(host, ref, withFormat('zip'));
        if (result.status !== 'ready') throw new Error('Expected a readable ZIP archive');
        const member = result.preview.parts[0];
        expect(member?.label).toBe('café.txt');
        if (!member) throw new Error('Expected an archive member');
        await expect(result.preview.select(member.id)).resolves.toEqual({ kind: 'text', text: 'coffee', truncated: false });
    });

    it('propagates the mounted host refusal without opening the body', async () => {
        const sizeBytes = cap + 1;
        const host = { statOpenableContent: async () => ({ status: 'tooLarge' as const, sizeBytes }),
            readOpenableContent: vi.fn() };
        await expect(readDocumentPreview(host, ref, withFormat('docx'))).resolves.toEqual({ status: 'tooLarge', sizeBytes });
        expect(host.readOpenableContent).not.toHaveBeenCalled();
    });

    it('opens formatted DOCX runs and headings', async () => {
        const host = fileHost(zip([['word/document.xml', `<w:document xmlns:w="urn:word" xmlns:a="urn:drawing" xmlns:r="urn:rel"><w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Chapter 1</w:t></w:r></w:p>
            <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold &amp; readable</w:t></w:r></w:p>
            <w:p><w:r><w:drawing><a:blip r:embed="image"/></w:drawing></w:r></w:p>
        </w:body></w:document>`],
        ['word/_rels/document.xml.rels', '<Relationships><Relationship Id="image" Target="media/logo.png"/></Relationships>'],
        ['word/media/logo.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64')],
        ]), 'docx');
        const result = await readDocumentPreview(host, ref, withFormat('docx'));
        expect(result.status).toBe('ready');
        if (result.status !== 'ready') return;
        const page = await result.preview.select(result.preview.parts[0].id);
        const body = html(page);
        expect(body).toContain('<h2>Chapter 1</h2>');
        expect(body).toContain('<strong>Bold &amp; readable</strong>');
        const imagePath = body.match(/<img src="([^"]+)"/)?.[1];
        expect(imagePath).toBeDefined();
        if (page.kind !== 'document' || !imagePath) return;
        expect(page.bundle.files[imagePath]).toMatchObject({ mime: 'image/png' });
    });

    it('renders a Word form whose only text is inside a block control', async () => {
        const host = fileHost(zip([['word/document.xml', `<w:document xmlns:w="urn:word"><w:body>
            <w:sdt><w:sdtContent><w:p><w:r><w:t>Field value</w:t></w:r></w:p></w:sdtContent>
            </w:sdt>
        </w:body></w:document>`]]), 'docx');
        const result = await readDocumentPreview(host, ref, withFormat('docx'));
        if (result.status !== 'ready') throw new Error('Expected a ready preview');
        const body = html(await result.preview.select(result.preview.parts[0].id));
        expect(body.match(/Field value/g)).toEqual(['Field value']);
    });

    it('renders nested Word controls and table-cell controls once in document order', async () => {
        const host = fileHost(zip([['word/document.xml', `<w:document xmlns:w="urn:word"><w:body>
            <w:p><w:r><w:t>First</w:t></w:r></w:p>
            <w:sdt><w:sdtContent><w:sdt><w:sdtContent>
                <w:p><w:sdt><w:sdtContent><w:r><w:t>Second</w:t></w:r></w:sdtContent></w:sdt></w:p>
            </w:sdtContent></w:sdt></w:sdtContent></w:sdt>
            <w:tbl><w:tr><w:tc><w:sdt><w:sdtContent>
                <w:p><w:r><w:t>Third</w:t></w:r></w:p>
            </w:sdtContent></w:sdt></w:tc></w:tr></w:tbl>
            <w:p><w:r><w:t>Last</w:t></w:r></w:p>
        </w:body></w:document>`]]), 'docx');
        const result = await readDocumentPreview(host, ref, withFormat('docx'));
        if (result.status !== 'ready') throw new Error('Expected a ready preview');
        const body = html(await result.preview.select(result.preview.parts[0].id));
        expect(body.match(/First|Second|Third|Last/g)).toEqual(['First', 'Second', 'Third', 'Last']);
        expect(body).toContain('<td><p>Third</p></td>');
    });

    it('follows XLSX workbook order and relationship ids, showing cached formula values', async () => {
        const host = fileHost(zip([
            ['xl/workbook.xml', '<workbook xmlns:r="urn:rel"><sheets><sheet name="Q2" r:id="rId3"/><sheet name="Q1" r:id="rId7"/></sheets></workbook>'],
            ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId3" Target="worksheets/sheet3.xml"/><Relationship Id="rId7" Target="worksheets/sheet1.xml"/></Relationships>'],
            ['xl/worksheets/sheet3.xml', '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Count</t></is></c><c r="C1"><f>SUM(20,22)</f><v>42</v></c></row></sheetData></worksheet>'],
            ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c r="A1"><v>5</v></c></row></sheetData></worksheet>'],
        ]), 'xlsx');
        const result = await readDocumentPreview(host, ref, withFormat('xlsx'));
        expect(result.status).toBe('ready');
        if (result.status !== 'ready') return;
        expect(result.preview.parts.map(part => part.label)).toEqual(['Q2', 'Q1']);
        const body = html(await result.preview.select(result.preview.parts[0].id));
        expect(body).toContain('<td>Count</td><td></td><td>42</td>');
        expect(body).not.toContain('SUM(');
    });

    it('says when a sheet holds formulas without their results, and only then', async () => {
        const sheet = (cells: string) => `<worksheet><sheetData><row>${cells}</row></sheetData></worksheet>`;
        const host = fileHost(zip([
            ['xl/workbook.xml', '<workbook xmlns:r="urn:rel"><sheets><sheet name="Prices" r:id="rId1"/><sheet name="Saved" r:id="rId2"/></sheets></workbook>'],
            ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>'],
            ['xl/worksheets/sheet1.xml', sheet('<c r="A1"><v>5</v></c><c r="B1"><f>A1*2</f></c>')],
            // A formula can come out empty: that result is saved.
            ['xl/worksheets/sheet2.xml', sheet('<c r="A1"><f>A2*2</f><v>10</v></c><c r="B1" t="str"><f>IF(A1,"","x")</f><v></v></c>')],
        ]), 'xlsx');
        const result = await readDocumentPreview(host, ref, withFormat('xlsx'));
        if (result.status !== 'ready') throw new Error('Expected a ready preview');
        expect(await result.preview.select(result.preview.parts[0].id)).toMatchObject({ kind: 'document', resultsMissing: true });
        expect(await result.preview.select(result.preview.parts[1].id)).not.toHaveProperty('resultsMissing');
    });

    it('caps selected sheet HTML when cached cells repeatedly reference one shared string', async () => {
        const shared = 'a'.repeat(cap / 10);
        const cells = '<c t="s"><v>0</v></c>'.repeat(11);
        const host = fileHost(zip([
            ['xl/workbook.xml', '<workbook xmlns:r="urn:rel"><sheets><sheet name="Summary" r:id="rId1"/></sheets></workbook>'],
            ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
            ['xl/worksheets/sheet1.xml', `<worksheet><sheetData><row>${cells}</row></sheetData></worksheet>`],
            ['xl/sharedStrings.xml', `<sst><si><t>${shared}</t></si></sst>`],
        ]), 'xlsx');
        const result = await readDocumentPreview(host, ref, withFormat('xlsx'));
        expect(result.status).toBe('ready');
        if (result.status !== 'ready') return;
        expect(await result.preview.select(result.preview.parts[0].id)).toEqual({ kind: 'unsupported', truncated: true });
    });

    it.each(['oversized', 'cached'] as const)('opens independent sheets when the shared string table is %s', async (table) => {
        const sharedPath = 'xl/sharedStrings.xml';
        const bytes = zip([
            ['xl/workbook.xml', '<workbook xmlns:r="urn:rel"><sheets><sheet name="Labels" r:id="rId1"/><sheet name="Data" r:id="rId2"/><sheet name="Inline" r:id="rId3"/></sheets></workbook>'],
            ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/></Relationships>'],
            ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c t="s"><v>0</v></c></row></sheetData></worksheet>'],
            ['xl/worksheets/sheet2.xml', '<worksheet><sheetData><row><c><v>42</v></c></row></sheetData></worksheet>'],
            ['xl/worksheets/sheet3.xml', `<worksheet><!--${'x'.repeat(512)}--><sheetData><row><c t="inlineStr"><is><t>Inline label</t></is></c></row></sheetData></worksheet>`],
            [sharedPath, `<sst><si><t>Shared label</t></si><!--${'x'.repeat(table === 'oversized' ? cap : cap - 256)}--></sst>`],
        ]);
        const archive = new DocumentArchive(bytes);
        const read = vi.spyOn(archive, 'read');
        const preview = await previewOffice('xlsx', archive);
        const readsOfSharedTable = () => read.mock.calls.filter(([entry]) => entry.name === sharedPath);

        if (table === 'oversized') {
            const numeric = await preview.select('2');
            expect(readsOfSharedTable()).toHaveLength(0);
            expect(html(numeric)).toContain('<td>42</td>');
            expect(await preview.select('1')).toEqual({ kind: 'unsupported' });
        } else {
            expect(html(await preview.select('1'))).toContain('<td>Shared label</td>');
            expect(html(await preview.select('3'))).toContain('<td>Inline label</td>');
            expect(readsOfSharedTable()).toHaveLength(1);
        }
    });

    it('uses the PPTX presentation to order slides and projects slide text', async () => {
        const host = fileHost(zip([
            ['ppt/presentation.xml', '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId r:id="rId2"/><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>'],
            ['ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>'],
            ['ppt/slides/slide2.xml', '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:sp><p:txBody><a:p><a:r><a:t>Pitch &amp; results</a:t></a:r></a:p></p:txBody></p:sp></p:sld>'],
            ['ppt/slides/slide1.xml', '<p:sld xmlns:p="urn:p"><p:sp/></p:sld>'],
        ]), 'pptx');
        const result = await readDocumentPreview(host, ref, withFormat('pptx'));
        expect(result.status).toBe('ready');
        if (result.status !== 'ready') return;
        expect(result.preview.parts.map(part => part.label)).toEqual([{ kind: 'slide', number: 1 }, { kind: 'slide', number: 2 }]);
        expect(html(await result.preview.select(result.preview.parts[0].id))).toContain('Pitch &amp; results');
    });

    it('uses EPUB spine order and TOC labels, resolves local resources and sets the passive network policy', async () => {
        const host = fileHost(zip([
            ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="Book/package.opf"/></rootfiles></container>'],
            ['Book/package.opf', '<package><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/><item id="icon" href="img/cover.png" media-type="image/png"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>'],
            ['Book/nav.xhtml', '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="text/b.xhtml#intro">Introduction</a></li></ol></nav></body></html>'],
            ['Book/text/b.xhtml', '<html><body><h1 id="intro">In order</h1><img src="../img/cover.png" alt="Cover"/><img src="https://tracking.invalid/pixel.png" alt="Remote"/></body></html>'],
            ['Book/text/a.xhtml', '<html><body>Afterward</body></html>'],
            ['Book/img/cover.png', 'image bytes'],
        ]), 'epub');
        const result = await readDocumentPreview(host, ref, withFormat('epub'));
        expect(result.status).toBe('ready');
        if (result.status !== 'ready') return;
        expect(result.preview.parts.map(part => part.label)).toEqual(['Introduction', 'a.xhtml']);
        const page = await result.preview.select(result.preview.parts[0].id);
        expect(html(page)).toContain('In order');
        if (page.kind !== 'document') return;
        expect(page.bundle.files['Book/img/cover.png']).toMatchObject({ mime: 'image/png' });
        const document = await buildArtifactHtmlDocumentV1(page.bundle);
        expect(document).toContain('data:image/png;base64,');
        expect(document).toMatch(/img-src [^;]*data:/);
        expect(document.match(/img-src [^;]*/)?.[0]).not.toContain('https:');
        expect(host.readOpenableContent).toHaveBeenCalledTimes(1);
    });

    it('opens EPUB chapters with commented CSS references, and a chapter whose picture is missing', async () => {
        const image = 'cover';
        const host = fileHost(zip([
            ['META-INF/container.xml', '<container><rootfiles><rootfile full-path="Book/package.opf"/></rootfiles></container>'],
            ['Book/package.opf', '<package><manifest><item id="good" href="good.xhtml" media-type="application/xhtml+xml"/><item id="bad" href="bad.xhtml" media-type="application/xhtml+xml"/><item id="style" href="page.css" media-type="text/css"/><item id="image" href="cover.png" media-type="image/png"/></manifest><spine><itemref idref="good"/><itemref idref="bad"/></spine></package>'],
            ['Book/good.xhtml', '<html><head><link rel="stylesheet" href="page.css"/></head><body><h1>Chapter</h1></body></html>'],
            ['Book/bad.xhtml', '<html><head><style>body{background:url(missing.png)}</style></head><body>Chapter</body></html>'],
            ['Book/page.css', `/* @import "absent.css"; */
                /* body { background: url('absent.png'); } */
                h1::after { content: "/* url(ignored.png)"; }
                h1 { background: url("cover.png"); }`],
            ['Book/cover.png', image],
        ]), 'epub');
        const result = await readDocumentPreview(host, ref, withFormat('epub'));
        if (result.status !== 'ready') throw new Error('Expected a ready preview');
        const good = await result.preview.select(result.preview.parts[0].id);
        const bad = await result.preview.select(result.preview.parts[1].id);
        if (good.kind !== 'document' || bad.kind !== 'document') throw new Error('Expected EPUB chapters');

        const document = buildArtifactHtmlDocumentV1(good.bundle);
        const stylesheet = document.match(/href="data:text\/css;base64,([^"]+)"/)?.[1];
        const css = Buffer.from(stylesheet ?? '', 'base64').toString('utf8');
        expect(css).toContain(`url("data:image/png;base64,${Buffer.from(image).toString('base64')}")`);
        expect(css).toContain('content: "/* url(ignored.png)"');
        expect(buildArtifactHtmlDocumentV1(bad.bundle)).toMatch(/happier-bundle\.invalid\/Book\/missing\.png[^]*Chapter/);
    });
});
