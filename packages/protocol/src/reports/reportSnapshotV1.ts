import { createStoredReadSchema, defineStoredReadProjection } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WidgetInstanceRefV1Schema } from '../widgets/widgetInstanceV1.js';
import { WidgetSnapshotPreviewV1Schema } from '../widgets/widgetSnapshotV1.js';

const id = z.string().check(z.trim(), z.minLength(1));

/** Immutable Artifact kind written by the native Board digest Action. */
export const REPORT_SNAPSHOT_ARTIFACT_KIND_V1 = 'report-snapshot.v1';
const boardRevision = z.strictObject({
  headerVersion: z.number().check(z.int(), z.nonnegative()),
  bodyVersion: z.number().check(z.int(), z.nonnegative()),
});
const workBoardWidgetRef = lazyZodSchema(() =>
  WidgetInstanceRefV1Schema.check(z.refine(ref => ref.surface.owner.kind === 'workBoard')));

/** Immutable, machine-captured input to the server's report renderer. */
export const BoardReportSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  board: z.strictObject({ id, name: z.optional(id), revision: boardRevision }),
  asOf: z.iso.datetime(),
  widgets: z.array(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('snapshot'), ref: workBoardWidgetRef, title: id, preview: WidgetSnapshotPreviewV1Schema }),
    z.strictObject({ kind: z.literal('failure'), ref: workBoardWidgetRef, title: id, errorCode: id }),
  ])),
}).check(z.superRefine((snapshot, context) => {
  for (const [index, widget] of snapshot.widgets.entries()) {
    if (widget.ref.surface.owner.kind === 'workBoard' && widget.ref.surface.owner.boardId !== snapshot.board.id) {
      context.addIssue({ code: 'custom', path: ['widgets', index, 'ref'], message: 'A report widget must belong to its captured Board' });
    }
  }
})));
export type BoardReportSnapshotV1 = z.infer<typeof BoardReportSnapshotV1Schema>;
export const BoardReportSnapshotStoredReadV1Schema: typeof BoardReportSnapshotV1Schema = lazyZodSchema(() => {
  const schema = BoardReportSnapshotV1Schema;
  const board = schema.shape.board;
  return createStoredReadSchema(defineStoredReadProjection(schema, () => z.core.clone(schema, {
    ...schema._zod.def, catchall: undefined,
    shape: {
      ...schema.shape,
      board: z.core.clone(board, { ...board._zod.def, catchall: undefined }),
    },
  }), { storedOnly: true }));
});

export const HostedDataViewReportSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  asOf: z.iso.datetime(),
  view: z.strictObject({ id, revision: z.number().check(z.int(), z.positive()) }),
  preview: WidgetSnapshotPreviewV1Schema,
}));
export type HostedDataViewReportSnapshotV1 = z.infer<typeof HostedDataViewReportSnapshotV1Schema>;

/** One Home renderer accepts the frozen result of either report producer. */
export const ReportSnapshotV1Schema = lazyZodSchema(() => z.union([
  BoardReportSnapshotV1Schema, HostedDataViewReportSnapshotV1Schema,
]));
export type ReportSnapshotV1 = z.infer<typeof ReportSnapshotV1Schema>;

export function buildReportSnapshotArtifactHeaderV1(snapshot: BoardReportSnapshotV1): Readonly<Record<string, unknown>> {
  return { kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1, v: 1, title: `${snapshot.board.name ?? snapshot.board.id} digest` };
}
