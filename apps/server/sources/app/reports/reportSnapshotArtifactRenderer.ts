import type { NotificationAttachment } from '@happier-dev/plugin-sdk/notifications';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { BoardReportSnapshotStoredReadV1Schema } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { renderReportSnapshotHtml } from './reportHtmlRenderer';

export type ReportSnapshotArtifactRenderResult =
  | Readonly<{ kind: 'rendered'; html: string; attachments: readonly NotificationAttachment[] }>
  | Readonly<{ kind: 'unavailable'; errorCode: 'report_render_disclosure_required' | 'report_snapshot_unavailable' }>;

/**
 * Artifact access has already authorized and opened the bytes for the requester. The renderer only
 * accepts a Plain Account envelope; E2EE bytes never cross this boundary into server rendering.
 */
export async function renderReportSnapshotArtifact(input: Readonly<{
  encryptionMode: 'plain' | 'e2ee';
  body: Uint8Array;
  pdf?: boolean;
}>): Promise<ReportSnapshotArtifactRenderResult> {
  if (input.encryptionMode !== 'plain') {
    return { kind: 'unavailable', errorCode: 'report_render_disclosure_required' };
  }
  try {
    const envelope = ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(input.body));
    if (typeof envelope.body !== 'string') return { kind: 'unavailable', errorCode: 'report_snapshot_unavailable' };
    const snapshot = BoardReportSnapshotStoredReadV1Schema.parse(JSON.parse(envelope.body));
    const rendered = await renderReportSnapshotHtml(snapshot, input);
    return { kind: 'rendered', ...rendered };
  } catch {
    return { kind: 'unavailable', errorCode: 'report_snapshot_unavailable' };
  }
}
