import type { NotificationAttachment } from '@happier-dev/plugin-sdk/notifications';
import { ReportSnapshotV1Schema, type ReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { reassembleShownReportV1, type ShownReportRenderRequestV1 } from '@happier-dev/protocol/reports/reportRenderV1';
import { loadSharp } from '@/storage/blob/sharpRuntime';

export type RenderedReportHtml = Readonly<{
    html: string;
    attachments: readonly NotificationAttachment[];
}>;

/** Render one immutable report snapshot; every attachment is derived from those exact frozen bytes. */
export async function renderReportSnapshotHtml(input: ReportSnapshotV1, options: Readonly<{ pdfOnly: true } | { pdf?: boolean }> = {}): Promise<RenderedReportHtml> {
    return renderFrozenReport(ReportSnapshotV1Schema.parse(input), options);
}

export async function renderShownReportPdf(input: ShownReportRenderRequestV1): Promise<RenderedReportHtml | null> {
    const snapshot = reassembleShownReportV1(input);
    return snapshot ? renderFrozenReport(snapshot, { pdfOnly: true }) : null;
}

async function renderFrozenReport(snapshot: ReportSnapshotV1, options: Readonly<{ pdfOnly: true } | { pdf?: boolean }>): Promise<RenderedReportHtml> {
    const chartCid = 'board-report-chart.png';
    const { renderReportSnapshotBody } = await import('../account/profile/render/publicProfileRenderer.generated.mjs');
    const rendered = renderReportSnapshotBody({ snapshot, chartCid });
    const attachments: NotificationAttachment[] = [];
    const pdfOnly = 'pdfOnly' in options;
    if (!pdfOnly && rendered.chartSvg) {
        const sharp = await loadSharp();
        const bytes = await sharp(Buffer.from(rendered.chartSvg)).flatten({ background: '#ffffff' }).ensureAlpha().png().toBuffer();
        attachments.push({ cid: chartCid, filename: chartCid, mime: 'image/png', bytes: new Uint8Array(bytes) });
    }
    if (pdfOnly || options.pdf) {
        const { renderReportPdf } = await import('./reportPdfRenderer');
        const { title, bytes } = await renderReportPdf({ ...rendered, asOf: snapshot.asOf });
        // A name every computer can save: Windows refuses these characters.
        const filename = `${title.replace(/[\\/:*?"<>|\p{Cc}\s]+/gu, ' ').trim()} ${snapshot.asOf.slice(0, 10)}.pdf`;
        attachments.push({ filename, mime: 'application/pdf', bytes });
    }
    return {
        html: pdfOnly ? '' : `<!doctype html><html><head><meta charset="utf-8"><style>${rendered.css.replaceAll('<', '\\3c ')}</style></head><body>${rendered.markup}</body></html>`,
        attachments,
    };
}
