import { afterEach, describe, expect, it, vi } from 'vitest';
import { attribute, element, escapeHtml, parseXml, textContent } from '../src/formats/xml.js';
import { previewOffice } from '../src/formats/office.js';
import { previewEpub } from '../src/formats/epub.js';
import type { DocumentArchive } from '../src/archive.js';

afterEach(() => {
  vi.restoreAllMocks();
});

function createMemoryArchive(entries: Record<string, string | Uint8Array>): DocumentArchive {
  const encoder = new TextEncoder();
  const map = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(entries)) {
    map.set(k, typeof v === 'string' ? encoder.encode(v) : v);
  }
  return {
    entries: Array.from(map.keys()).map((path) => ({ path, kind: 'file' as const })),
    find(path: string) {
      const normalized = path.replace(/^\/+/u, '');
      return map.has(normalized) ? { path: normalized, kind: 'file' as const } : undefined;
    },
    async read(entry, budget) {
      const bytes = map.get(entry.path) ?? new Uint8Array();
      budget.remaining -= bytes.byteLength;
      return { bytes, truncated: budget.remaining < 0 };
    },
    async text(path, budget) {
      const normalized = path.replace(/^\/+/u, '');
      const bytes = map.get(normalized);
      if (!bytes) throw new Error(`missing ${normalized}`);
      budget.remaining -= bytes.byteLength;
      return new TextDecoder().decode(bytes);
    },
  } as unknown as DocumentArchive;
}

describe('W62 document-previews perf cost contracts', () => {
  it('avoids per-tag String.split in parseXml, per-lookup Object.keys in attribute, and per-leaf Array.join in textContent', () => {
    const cells = Array.from({ length: 150 }, (_, i) =>
      `<w:r r:id="rId${i}"><w:t>cell-${i}</w:t></w:r>`,
    ).join('');
    const xml = `<w:body xmlns:w="urn:w" xmlns:r="urn:r">${cells}</w:body>`;

    const splitSpy = vi.spyOn(String.prototype, 'split');
    const root = parseXml(xml);
    expect(splitSpy.mock.calls.length).toBe(0);
    splitSpy.mockRestore();

    const keysSpy = vi.spyOn(Object, 'keys');
    const joinSpy = vi.spyOn(Array.prototype, 'join');
    const filterSpy = vi.spyOn(Array.prototype, 'filter');
    for (const child of root.children) {
      if (typeof child === 'string') continue;
      expect(attribute(child, 'id')).toMatch(/^rId\d+$/u);
      const t = element(child, 't');
      expect(t).toBeDefined();
      expect(textContent(t!)).toMatch(/^cell-\d+$/u);
    }
    expect(keysSpy.mock.calls.length).toBe(0);
    expect(joinSpy.mock.calls.length).toBe(0);
    expect(filterSpy.mock.calls.length).toBe(0);
  });

  it('preserves exact DOCX, XLSX, and EPUB HTML preview behavior without per-asset TextDecoder construction', async () => {
    expect(escapeHtml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&#39;f');

    const docxArchive = createMemoryArchive({
      'word/document.xml': `<w:document xmlns:w="urn:w"><w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>
        <w:p><w:r><w:rPr><w:b/><w:i w:val="0"/><w:u/><w:strike w:val="false"/></w:rPr><w:t>Hello &amp; world</w:t></w:r></w:p>
      </w:body></w:document>`,
    });
    const docx = await previewOffice('docx', docxArchive);
    const rendered = await docx.select('document');
    expect(rendered.kind).toBe('document');
    if (rendered.kind === 'document') {
      const html = Buffer.from(rendered.bundle.files['index.html']!.contentBase64, 'base64').toString('utf8');
      expect(html).toContain('<h1>Title</h1>');
      expect(html).toContain('<strong><u>Hello &amp; world</u></strong>');
      expect(html).not.toContain('<em>');
      expect(html).not.toContain('<s>');
    }

    // EPUB chapter with 15 binary images must not construct TextDecoder per binary asset
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const epubEntries: Record<string, string | Uint8Array> = {
      'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      'OEBPS/content.opf': `<package><manifest>
        <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        ${Array.from({ length: 15 }, (_, i) => `<item id="img${i}" href="img${i}.png" media-type="image/png"/>`).join('')}
      </manifest><spine><itemref idref="ch1"/></spine></package>`,
      'OEBPS/ch1.xhtml': `<html><body>${Array.from({ length: 15 }, (_, i) => `<img src="img${i}.png"/>`).join('')}</body></html>`,
    };
    for (let i = 0; i < 15; i += 1) epubEntries[`OEBPS/img${i}.png`] = pngBytes;

    const epub = await previewEpub(createMemoryArchive(epubEntries));
    const OriginalTextDecoder = globalThis.TextDecoder;
    let decoderConstructs = 0;
    const SpyDecoder = function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderConstructs += 1;
      return new OriginalTextDecoder(...args);
    } as unknown as typeof TextDecoder;
    vi.stubGlobal('TextDecoder', SpyDecoder);
    try {
      const selected = await epub.select('0');
      expect(selected.kind).toBe('document');
      if (selected.kind === 'document') {
        expect(Object.keys(selected.bundle.files).length).toBe(16);
      }
      expect(decoderConstructs).toBe(0);
    } finally {
      vi.stubGlobal('TextDecoder', OriginalTextDecoder);
    }
  });
});
