import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { TriageEntryRefV1Schema } from '../tasks/entryRefV1.js';
import { WorkflowRunIdV1Schema } from '../workflows/workflowIdsV1.js';
import { DiscussionIdSchema, DiscussionLocalIdSchema } from './content.js';
import { DiscussionListAnchorKindsV1Schema } from './listing/discussionListFilterV1.js';

const PageLimitSchema = lazyZodSchema(() => z.coerce.number().check(z.int(), z.minimum(1), z.maximum(100)));
const DiscussionTaskAnchorQueryV1Schema = lazyZodSchema(() => z.pipe(z.transform(value => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value) as unknown; } catch { return undefined; }
}), asProtocolZod(TriageEntryRefV1Schema)));

export const DiscussionTaskAudienceQueryV1Schema = lazyZodSchema(() => z.strictObject({
  anchorTask: DiscussionTaskAnchorQueryV1Schema,
}));

/**
 * Discussion pages reuse the Session listing/transcript query-budget
 * convention: a bounded default page with a bounded caller override. The bound
 * belongs to the query owner, not to a count restriction on human messages.
 */
export const DISCUSSION_DEFAULT_PAGE_SIZE_V1 = 30;
export const DISCUSSION_MAX_PAGE_SIZE_V1 = 100;

export const DiscussionListQueryV1Schema = lazyZodSchema(() => z.strictObject({
  scope: z.optional(z.literal('myWork')),
  sharedWithTeamId: z.optional(DiscussionIdSchema),
  state: z.optional(z.enum(['active', 'archived'])),
  cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
  limit: z.optional(PageLimitSchema),
  anchorKinds: z.optional(z.pipe(z.union([DiscussionListAnchorKindsV1Schema, DiscussionListAnchorKindsV1Schema.def.element]),
    z.transform(value => typeof value === 'string' ? [value] : value))),
  anchorSessionId: z.optional(DiscussionIdSchema),
  /** Preparation for one Doc in the authenticated Home; never an archived count. */
  anchorDocArtifactId: z.optional(DiscussionIdSchema),
  anchorCanvasArtifactId: z.optional(DiscussionIdSchema),
  /** Select threads whose first message was published by this Run on the selected canvas. */
  producerRunId: z.optional(WorkflowRunIdV1Schema),
  /** Owner-scoped public review history for one Artifact in the authenticated Home. */
  publicReviewArtifactId: z.optional(DiscussionIdSchema),
  anchorTask: z.optional(DiscussionTaskAnchorQueryV1Schema),
  /** Reconciliation is always bound to the authenticated original creator. */
  creationLocalId: z.optional(DiscussionLocalIdSchema),
}).check(z.refine(value => value.anchorDocArtifactId === undefined || value.state !== 'archived',
  'Artifact preparation lists active Discussions only'),
z.refine(value => value.anchorDocArtifactId === undefined || value.anchorCanvasArtifactId === undefined,
  'Select one Artifact source'),
z.refine(value => value.producerRunId === undefined || value.anchorCanvasArtifactId !== undefined,
  'A Run producer requires a canvas'),
z.refine(value => !value.anchorTask || (value.anchorSessionId === undefined && value.anchorDocArtifactId === undefined
  && value.anchorCanvasArtifactId === undefined && value.publicReviewArtifactId === undefined
  && value.anchorKinds === undefined && value.creationLocalId === undefined && value.sharedWithTeamId === undefined
  && value.cursor === undefined && value.limit === undefined), 'A Task anchor selects one Discussion'),
z.refine(value => value.scope === undefined || (value.anchorSessionId === undefined && value.anchorDocArtifactId === undefined
  && value.anchorCanvasArtifactId === undefined && value.publicReviewArtifactId === undefined && value.anchorTask === undefined
  && value.creationLocalId === undefined && value.sharedWithTeamId === undefined && value.anchorKinds === undefined),
  'My work selects the ordinary Discussion listing')));
export type DiscussionListQueryV1 = z.infer<typeof DiscussionListQueryV1Schema>;

/** Exact selectors narrow a read; they cannot also select a history page. */
export function isDiscussionMessagesSelectionValidV1(value: Readonly<{
  messageId?: string; localId?: string; beforeSeq?: number; afterSeq?: number; limit?: number;
}>): boolean {
  if (value.beforeSeq !== undefined && value.afterSeq !== undefined) return false;
  if (value.messageId !== undefined && value.localId !== undefined) return false;
  return value.messageId === undefined && value.localId === undefined
    || value.beforeSeq === undefined && value.afterSeq === undefined && value.limit === undefined;
}

export const DiscussionMessagesQueryV1Schema = lazyZodSchema(() => z.strictObject({
  messageId: z.optional(DiscussionIdSchema),
  /** Correlation is private to messages authored by the authenticated reader. */
  localId: z.optional(DiscussionLocalIdSchema),
  beforeSeq: z.optional(z.coerce.number().check(z.int(), z.minimum(1))),
  afterSeq: z.optional(z.coerce.number().check(z.int(), z.minimum(0))),
  limit: z.optional(PageLimitSchema),
  throughSeq: z.optional(z.coerce.number().check(z.int(), z.minimum(0))),
}).check(z.refine(isDiscussionMessagesSelectionValidV1, 'Exact message selection and history paging are mutually exclusive')));
export type DiscussionMessagesQueryV1 = z.infer<typeof DiscussionMessagesQueryV1Schema>;

