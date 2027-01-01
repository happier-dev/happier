import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { BoardReportSnapshotV1Schema } from './reportSnapshotV1.js';
import { z } from '../zodRuntimePolicy.js';

const id = z.string().check(z.trim(), z.minLength(1));

export const REPORT_SNAPSHOT_RENDER_PATH_V1 = '/v1/reports/board-digest/render';

/**
 * Machine asks its authenticated Home to render one already-captured immutable Artifact.
 * E2EE content is disclosed only when the Machine explicitly carries the frozen snapshot
 * in this one request; it is never written back to server storage.
 */
export const ReportSnapshotRenderRequestV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  artifactId: id,
  oneTimeSnapshot: z.optional(z.strictObject({
    consent: z.literal('machine_discloses_snapshot_for_one_time_home_render'),
    snapshot: BoardReportSnapshotV1Schema,
  })),
  /** Adds the report as one PDF file to the attachments. */
  pdf: z.optional(z.boolean()),
}), z.strictObject({
  /** What the person's App shows right now, sent for one PDF to download. The menu entry says what that means for an encrypted Account. */
  shownSnapshot: BoardReportSnapshotV1Schema,
})]));
export type ReportSnapshotRenderRequestV1 = z.infer<typeof ReportSnapshotRenderRequestV1Schema>;

export const ReportSnapshotRenderedAttachmentV1Schema = lazyZodSchema(() => z.strictObject({
  cid: z.optional(id),
  filename: id,
  mime: id,
  bytesBase64: z.string().check(z.refine(value => readCanonicalPaddedBase64DecodedLength(value) !== null)),
}));
export type ReportSnapshotRenderedAttachmentV1 = z.infer<typeof ReportSnapshotRenderedAttachmentV1Schema>;

export const ReportSnapshotRenderResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  html: z.string(),
  attachments: z.array(ReportSnapshotRenderedAttachmentV1Schema),
})));
export type ReportSnapshotRenderResponseV1 = z.infer<typeof ReportSnapshotRenderResponseV1Schema>;

/** The server preserves a typed refusal when an E2EE snapshot was not disclosed for one-time rendering. */
export const ReportSnapshotRenderUnavailableV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  error: z.enum(['report_render_disclosure_required', 'report_snapshot_unavailable']),
})));
export type ReportSnapshotRenderUnavailableV1 = z.infer<typeof ReportSnapshotRenderUnavailableV1Schema>;
