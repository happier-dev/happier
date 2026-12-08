import type { NotificationAttachment } from '@happier-dev/plugin-sdk/notifications';
import { ReportSnapshotV1Schema, type ReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { loadSharp } from '@/storage/blob/sharpRuntime';

export type RenderedReportHtml = Readonly<{
    html: string;
    attachments: readonly NotificationAttachment[];
}>;

/** Render one immutable report snapshot; every attachment is derived from those exact frozen bytes. */
export async function renderReportSnapshotHtml(input: ReportSnapshotV1): Promise<RenderedReportHtml> {
    const snapshot = ReportSnapshotV1Schema.parse(input);
    const chartCid = 'board-report-chart.png';
    const { renderReportSnapshotBody } = await import('../account/profile/render/publicProfileRenderer.generated.mjs');
    const rendered = renderReportSnapshotBody({ snapshot, chartCid });
    const attachments: NotificationAttachment[] = [];
    if (rendered.chartSvg) {
        const sharp = await loadSharp();
        const bytes = await sharp(Buffer.from(rendered.chartSvg)).flatten({ background: '#ffffff' }).ensureAlpha().png().toBuffer();
        attachments.push({ cid: chartCid, filename: chartCid, mime: 'image/png', bytes: new Uint8Array(bytes) });
    }
    return {
        html: `<!doctype html><html><head><meta charset="utf-8"><style>${rendered.css.replaceAll('<', '\\3c ')}</style></head><body>${rendered.markup}</body></html>`,
        attachments,
    };
}
