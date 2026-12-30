import { describe, it } from 'vitest';
import { renderReportPdf } from './reportPdfRenderer';
import { reportPdfScriptFixtures, reportPdfScriptInput } from './reportPdfScriptFixtures';
import { expectReportPdfScript } from './reportPdfScriptReadback';

describe('report PDF scripts', () => {
    it.each(reportPdfScriptFixtures)('draws $script in a table and chart with logical text', async fixture => {
        const { bytes } = await renderReportPdf(reportPdfScriptInput(fixture));
        await expectReportPdfScript(bytes, fixture);
    });
});
