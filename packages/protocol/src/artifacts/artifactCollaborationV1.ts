import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PromptDocArtifactRefV1Schema } from '../prompts/library/promptArtifactRefsV1.js';
import { ArtifactRevisionV1Schema } from './artifactRevisionV1.js';
import { DiscussionIdSchema, DiscussionMessageRefV1Schema } from '../discussions/references.js';

export const CanvasArtifactRefV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: DiscussionIdSchema,
  artifactId: DiscussionIdSchema,
}));

export const CanvasEditPreparationV1Schema = lazyZodSchema(() => z.strictObject({
  canvas: z.strictObject({ ref: CanvasArtifactRefV1Schema, revision: ArtifactRevisionV1Schema }),
  body: z.string(),
}));

/** Transport body is already encoded by the keyholding host. */
export const CanvasEditAcceptTransportInputV1Schema = lazyZodSchema(() => z.strictObject({
  proposalRef: DiscussionMessageRefV1Schema,
  expectedRevision: ArtifactRevisionV1Schema,
  preparation: z.optional(CanvasEditPreparationV1Schema),
}));
export type CanvasEditAcceptTransportInputV1 = z.infer<typeof CanvasEditAcceptTransportInputV1Schema>;

/** Stable rendered identity from an exact opened DesignWork revision. */
const canvasNodeRefSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  ref: CanvasArtifactRefV1Schema,
  baseRevision: ArtifactRevisionV1Schema,
  frameId: DiscussionIdSchema,
  frameRevision: z.number().check(z.int(), z.minimum(1)),
  nodeId: DiscussionIdSchema,
  viewportId: z.optional(DiscussionIdSchema),
  modeId: z.optional(DiscussionIdSchema),
}));
export type CanvasNodeRefV1 = z.infer<typeof canvasNodeRefSchema>;
export const CanvasNodeRefV1Schema: z.ZodMiniType<CanvasNodeRefV1> = canvasNodeRefSchema;

export const CanvasDesignIdV1Schema = z.string().check(z.minLength(1), z.refine(id => !Object.hasOwn(Object.prototype, id)));

/** Portable authored scene data. Rendering constraints stay with the Design scene owner. */
export const CanvasLayerElementV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('element'), namespace: z.enum(['html', 'svg']), tag: z.string(), children: z.array(CanvasDesignIdV1Schema),
  attributes: z.record(z.string(), z.string()), styles: z.record(z.string(), z.string()), assetId: z.optional(CanvasDesignIdV1Schema),
}));
export const CanvasLayerTextV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('text'), text: z.string() }));
export const CanvasLayerTreeV1Schema = lazyZodSchema(() => z.strictObject({ roots: z.array(CanvasDesignIdV1Schema),
  nodes: z.record(CanvasDesignIdV1Schema, z.union([CanvasLayerElementV1Schema, CanvasLayerTextV1Schema])),
}));

const canvasPosition = () => ({ parentId: z.nullable(CanvasDesignIdV1Schema),
  index: z.optional(z.number().check(z.int(), z.nonnegative())) });
export const CanvasInsertLayersV1Schema = lazyZodSchema(() => z.strictObject({
  op: z.literal('insert_layers'), ...canvasPosition(), layerTree: CanvasLayerTreeV1Schema,
  // The receiving Design Work reducer validates these definitions against the Design parameter schema.
  copiedParameters: z.optional(z.array(StrictJsonValueSchema)),
}));
export const CanvasEditOperationV1Schema = lazyZodSchema(() => {
  const addressed = { nodeId: CanvasDesignIdV1Schema };
  const patch = z.record(z.string(), z.nullable(z.string()));
  return z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('set_text'), ...addressed, text: z.string() }),
    z.strictObject({ op: z.literal('set_asset'), ...addressed, assetId: CanvasDesignIdV1Schema }),
    z.strictObject({ op: z.literal('set_styles'), ...addressed, styles: patch }),
    z.strictObject({ op: z.literal('set_frame_styles'), styles: patch }),
    z.strictObject({ op: z.literal('set_attributes'), ...addressed, attributes: patch }),
    CanvasInsertLayersV1Schema,
    z.strictObject({ op: z.literal('move'), ...addressed, ...canvasPosition() }),
    z.strictObject({ op: z.literal('delete'), ...addressed }),
  ]);
});
export type CanvasEditOperationV1 = z.infer<typeof CanvasEditOperationV1Schema>;

export const DESIGN_LAYER_EDIT_BATCH_LIMIT_V1 = 100;

const canvasEditProposalSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), target: CanvasNodeRefV1Schema,
  operations: z.array(CanvasEditOperationV1Schema).check(z.minLength(1), z.maxLength(DESIGN_LAYER_EDIT_BATCH_LIMIT_V1)),
  rationale: z.optional(z.string()),
}));
export type CanvasEditProposalV1 = z.infer<typeof canvasEditProposalSchema>;
export const CanvasEditProposalV1Schema: z.ZodMiniType<CanvasEditProposalV1> = canvasEditProposalSchema;

/** Source offsets are UTF-16 indices into canonical Markdown, never rendered DOM offsets. */
export const DocPassageRefV1Schema = lazyZodSchema(() => z.strictObject({
  ref: PromptDocArtifactRefV1Schema,
  revision: ArtifactRevisionV1Schema,
  range: z.strictObject({
    start: z.number().check(z.int(), z.nonnegative()),
    end: z.number().check(z.int(), z.nonnegative()),
  }),
  quote: z.string().check(z.minLength(1)),
  prefix: z.optional(z.string()),
  suffix: z.optional(z.string()),
}).check(z.refine(value => value.range.end > value.range.start
  && value.range.end - value.range.start === value.quote.length,
  'Passage range must match the nonempty quote in UTF-16 code units')));
export type DocPassageRefV1 = z.infer<typeof DocPassageRefV1Schema>;

/** Immutable candidate content; C3 owns its committed message identity and disposition. */
export const DocEditProposalV1Schema = lazyZodSchema(() => z.strictObject({
  target: DocPassageRefV1Schema,
  baseRevision: ArtifactRevisionV1Schema,
  before: z.string(),
  after: z.string(),
  reason: z.string(),
}).check(z.superRefine((value, context) => {
  if (value.target.revision.headerVersion !== value.baseRevision.headerVersion
    || value.target.revision.bodyVersion !== value.baseRevision.bodyVersion) {
    context.addIssue({ code: 'custom', path: ['baseRevision'], message: 'Proposal and passage must use the same full revision' });
  }
  if (value.before !== value.target.quote) {
    context.addIssue({ code: 'custom', path: ['before'], message: 'Proposal before must equal the selected passage' });
  }
})));
export type DocEditProposalV1 = z.infer<typeof DocEditProposalV1Schema>;
