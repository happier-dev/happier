import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';
import { renderReportPdf } from './reportPdfRenderer';

it('reads back the Arabic letters without a fallback control character for split glyphs', async () => {
    const { bytes } = await renderReportPdf({
        markup: '<h1>Quarterly report</h1><p>ليلى منصور</p>',
        asOf: '2026-12-29T12:00:00Z',
    });
    const loading = getDocument({ data: bytes.slice() });
    try {
        const page = await (await loading.promise).getPage(1);
        const { items } = await page.getTextContent();
        const text = items.flatMap(item => 'str' in item ? [item.str] : []).join(' ');
        expect(text).toContain('منصور');
        expect(text).toContain('ليلى');
        expect(text).not.toContain('\u0004');
    } finally {
        await loading.destroy();
    }
});
