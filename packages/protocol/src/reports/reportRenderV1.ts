import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { BoardReportSnapshotV1Schema, type BoardReportSnapshotV1 } from './reportSnapshotV1.js';
import { WidgetSnapshotDocumentV1Schema, type WidgetSnapshotDocumentV1 } from '../widgets/widgetSnapshotV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import type { PluginJsonValueV2 } from '../plugins/contributions/jsonSchema.js';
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
  tableParts: z.optional(z.array(z.strictObject({
    widgetIndex: z.number().check(z.int(), z.nonnegative()),
    tableIndex: z.number().check(z.int(), z.nonnegative()),
    documents: z.array(WidgetSnapshotDocumentV1Schema).check(z.minLength(1)),
  }))),
})]));
export type ReportSnapshotRenderRequestV1 = z.infer<typeof ReportSnapshotRenderRequestV1Schema>;
export type ShownReportRenderRequestV1 = Extract<ReportSnapshotRenderRequestV1, { shownSnapshot: unknown }>;

function readTables(root: WidgetSnapshotDocumentV1['root']) {
  const pending = [root];
  const tables = [];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === 'table') tables.push(node);
    if ('children' in node) {
      for (let index = node.children.length - 1; index >= 0; index--) pending.push(node.children[index]!);
    }
  }
  return tables;
}

/** Join the admitted parts in document order before laying out the table. The assembled document
 * exists only for this render and must never be published as a widget snapshot. */
export function reassembleShownReportV1({ shownSnapshot, tableParts }: ShownReportRenderRequestV1): BoardReportSnapshotV1 | null {
  if (!tableParts?.length) return shownSnapshot;
  const snapshot = structuredClone(shownSnapshot);
  const tablesByWidget = new Map<number, ReturnType<typeof readTables>>();
  for (const { widgetIndex, tableIndex, documents } of tableParts) {
    const widget = snapshot.widgets[widgetIndex];
    if (widget?.kind !== 'snapshot') return null;
    const tables = tablesByWidget.get(widgetIndex) ?? readTables(widget.preview.document.root);
    tablesByWidget.set(widgetIndex, tables);
    const table = tables[tableIndex];
    if (!table || table.data.kind !== 'value' || !Array.isArray(table.data.value) || table.data.value.length !== 0) return null;
    const rows: PluginJsonValueV2[] = [];
    for (const { root } of documents) {
      if (root.kind !== 'table' || root.data.kind !== 'value' || !Array.isArray(root.data.value) || !root.data.value.length
        || !sameStrictJsonValue({ ...root, data: table.data }, table)) return null;
      for (const row of root.data.value) rows.push(row);
    }
    table.data = { kind: 'value', value: rows };
  }
  return snapshot;
}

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
