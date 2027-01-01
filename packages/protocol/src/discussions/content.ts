import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { CanvasEditProposalV1Schema, CanvasNodeRefV1Schema, DocEditProposalV1Schema, DocPassageRefV1Schema } from '../artifacts/artifactCollaborationV1.js';

import { DiscussionIdSchema, DiscussionLocalIdSchema } from './references.js';
export {
  DiscussionIdSchema, DiscussionMessageIdSchema, DiscussionLocalIdSchema,
  DiscussionAccountIdSchema, DiscussionAddressV1Schema, DiscussionSelectionSourceV1Schema,
} from './references.js';
export type { DiscussionId, DiscussionMessageId, DiscussionLocalId, DiscussionAddressV1,
  DiscussionSelectionSourceV1 } from './references.js';
import { DiscussionParticipantRefV1Schema } from './references.js';
import { SessionInputReturnedAnswerV1Schema, SessionInputSourceSessionV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { SessionMessageDiscussionReplyReturnV1Schema } from '../sessions/messages/sessionMessageReplyV1.js';
import { ActionRequestAttributionV1Schema } from '../actions/actionRequestAttributionV1.js';
import { computeActionInputApprovalDigestV1 } from '../actions/actionInputApprovalDigestV1.js';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '../actions/internalTaskActionIdsV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { WorkflowDecimalV1Schema } from '../workflows/workflowDecimalV1.js';
import { WorkflowRunIdV1Schema, WorkflowInvocationRecordIdSchema } from '../workflows/workflowIdsV1.js';
import { ArtifactCreateIdV1Schema } from '../artifacts/artifactIdV1.js';
import { buildMentionRefV1, MENTION_BOUNDS, parseMentionRefV1, MentionRefV1Schema } from '../runtime/input/mentionRefV1.js';
import { PortableComposerAttachmentV1Schema, readComposerExpressionV1 } from '../runtime/input/composerAttachmentV1.js';
import { readRegistryAssetMessageReferenceV1 } from '../registries/registryAssetPackV1.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { ComposerReferenceTriggerV1Schema } from '../plugins/contributions/composerReferenceProviders.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { StoredAttachmentPayloadV1Schema, readAttachmentPayloadFilesV1, type StoredAttachmentPayloadV1 } from '../transfers/attachments/attachmentPayloadV1.js';
import { TriageEntryRefV1Schema, isInternalTaskReferenceV1 } from '../tasks/entryRefV1.js';
import type { BinaryBlobReferenceV1 } from '../storage/binaryBlobV1.js';

function nfcString() {
  return z.string().check(z.refine((value) => value === value.normalize('NFC'), 'Session discussion text must be NFC-normalized'));
}

export const DiscussionTitleV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  title: nfcString().check(z.refine((value) => value.trim().length > 0, 'A discussion title must not be blank')),
  /** Sealed beside the title, so a device can tell which Discussion this key belongs to. A Plain title has none. */
  discussionId: z.optional(DiscussionIdSchema),
}));
export type DiscussionTitleV1 = z.infer<typeof DiscussionTitleV1Schema>;
export const DiscussionTitleV1StoredSchema = createStoredReadSchema(DiscussionTitleV1Schema);

// The shared reference grammar owns identity and bounds. Fresh Discussion
// content closes its known extension fields; references never become routing.
const DiscussionInlineReferenceV1Schema = lazyZodSchema(() => {
  const schema = z.extend(MentionRefV1Schema, {
    composerReference: z.optional(asProtocolZod(PluginContributionIdentityV1Schema)),
    composerReferenceTrigger: z.optional(ComposerReferenceTriggerV1Schema),
  });
  return z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<typeof schema.shape, z.core.$strict>;
});

// Give action declarations a reference to the schema while preserving its parsed type.
export interface DiscussionExpressionAttachmentSchemaV1
  extends z.ZodMiniType<z.infer<typeof PortableComposerAttachmentV1Schema>> {}

const DiscussionExpressionAttachmentV1Schema = lazyZodSchema<DiscussionExpressionAttachmentSchemaV1>(
  () => PortableComposerAttachmentV1Schema,
);

export const DiscussionMessagePartV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('text'), text: nfcString() }),
  z.strictObject({
    t: z.literal('mention'), participant: DiscussionParticipantRefV1Schema,
    /** Display at the time of the post. Addressing uses only the participant reference. */
    label: z.optional(nfcString().check(z.refine((value) => value.trim().length > 0, 'A mention label must not be blank'))),
  }),
  z.strictObject({ t: z.literal('reference'), reference: DiscussionInlineReferenceV1Schema }),
  z.strictObject({ t: z.literal('triage_entry'), entry: asProtocolZod(TriageEntryRefV1Schema).check(
    z.refine(entry => !isInternalTaskReferenceV1(entry) || entry.collisionScope !== 'personal',
      'A shared entry must identify the Task owner'),
  ) }),
  z.strictObject({ t: z.literal('attachment'), attachment: StoredAttachmentPayloadV1Schema }),
  z.strictObject({ t: z.literal('expression'), attachment: DiscussionExpressionAttachmentV1Schema }).check(
    z.refine(part => readComposerExpressionV1(part.attachment) !== null, { path: ['attachment'] }),
  ),
]));
export type DiscussionMessagePartV1 = z.infer<typeof DiscussionMessagePartV1Schema>;

const returnedEditionKind = 'happier.artifactEdition';
const returnedEditionScheme = 'artifact-edition';

export const DiscussionTaskReturnEditionsPreviewV1Schema = lazyZodSchema(() => z.strictObject({
  taskReturnEditions: z.array(z.strictObject({
    artifactId: z.string().check(z.minLength(1)),
    bodyVersion: z.number().check(z.int(), z.minimum(1)),
    copyId: ArtifactCreateIdV1Schema,
    kind: z.optional(z.string()),
    mime: z.optional(z.string()),
  })),
}));

export function buildReturnedTaskEditionPart(copyId: string, capturedTitle?: string): DiscussionMessagePartV1 {
  const title = capturedTitle?.normalize('NFC').trim() ?? '';
  const label = title.length > MENTION_BOUNDS.maxLabelChars
    ? `${title.slice(0, MENTION_BOUNDS.maxLabelChars - 1).replace(/[\uD800-\uDBFF]$/u, '')}…` : title;
  const ref = buildMentionRefV1(returnedEditionScheme, `${copyId}/1`);
  return { t: 'reference', reference: { kind: returnedEditionKind, ref, token: label || ref, ...(label ? { label } : {}) } };
}

export function readReturnedTaskEditionPart(part: DiscussionMessagePartV1):
  { artifactId: string; bodyVersion: 1; title: string } | null {
  if (part.t !== 'reference' || part.reference.kind !== returnedEditionKind) return null;
  const reference = parseMentionRefV1(part.reference.ref);
  if (reference?.scheme !== returnedEditionScheme) return null;
  const [artifactId, version, ...extra] = reference.opaque.split('/');
  const id = ArtifactCreateIdV1Schema.safeParse(artifactId);
  return id.success && extra.length === 0 && version === '1'
    ? { artifactId: id.data, bodyVersion: 1, title: part.reference.label ?? '' } : null;
}

export function readDiscussionReturnedEditions(content: DiscussionMessageContentV1 | null | undefined) {
  return content && 'parts' in content ? content.parts.flatMap(part => readReturnedTaskEditionPart(part) ?? []) : [];
}

/** This local-ID namespace only identifies a return for review and display. */
const TASK_RETURN_LOCAL_ID_PREFIX = 'task-return-';

/** The saved return uses its transition's expected version and names both the draft and its Ask. */
export function deriveDiscussionTaskReturnLocalIdV1(input: Readonly<{
  ownerAccountId: string; taskId: string; expectedVersion: number;
}>): string {
  return TASK_RETURN_LOCAL_ID_PREFIX + computeActionInputApprovalDigestV1(INTERNAL_TASK_TRANSITION_ACTION_ID_V1, input);
}

export function isDiscussionTaskReturnLocalId(localId: unknown): boolean {
  return typeof localId === 'string' && localId.startsWith(TASK_RETURN_LOCAL_ID_PREFIX);
}

/** A Task title is captured in ordinary text so existing Apps can still render the message. */
export function readDiscussionReturnedTask(message: {
  producerV1?: { kind: string } | null;
  content?: DiscussionMessageContentV1 | null;
}): { entry: Extract<DiscussionMessagePartV1, { t: 'triage_entry' }>['entry']; title: string } | null {
  if (message.producerV1?.kind !== 'agent') return null;
  if (!message.content || 'kind' in message.content) return null;
  const [mention, title, words] = message.content.parts;
  if (mention?.t !== 'triage_entry' || !isInternalTaskReferenceV1(mention.entry)
    || mention.entry.collisionScope === 'personal' || title?.t !== 'text'
    || words?.t !== 'text' || !words.text.startsWith('\n\n')) return null;
  return { entry: mention.entry, title: title.text };
}

/** What the Task brought back, without the mention and the title that stand before it. */
export function readDiscussionReturnedTaskWords<TContent extends { readonly parts: readonly DiscussionMessagePartV1[] }>(content: TContent): TContent {
  return { ...content, parts: content.parts.slice(2).filter(part => !readReturnedTaskEditionPart(part)) };
}

export function readDiscussionMessageExpressionV1(part: DiscussionMessagePartV1) {
  if (part.t === 'expression') return readComposerExpressionV1(part.attachment);
  return part.t === 'reference' ? readRegistryAssetMessageReferenceV1(part.reference) : null;
}

/** Immutable authored proposal; its disposition is separate host output. */
export const DiscussionDocEditProposalContentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('doc_edit_proposal'),
  proposal: DocEditProposalV1Schema,
}));
export type DiscussionDocEditProposalContentV1 = z.infer<typeof DiscussionDocEditProposalContentV1Schema>;
export const DiscussionCanvasEditProposalContentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('canvas_edit_proposal'), proposal: CanvasEditProposalV1Schema,
}));
export type DiscussionCanvasEditProposalContentV1 = z.infer<typeof DiscussionCanvasEditProposalContentV1Schema>;

/** Display provenance is sealed with the body and never supplies posting authority. */
export const DiscussionExternalSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('channel'),
  providerPluginId: z.string().check(z.minLength(1)),
  conversationDisplayName: nfcString().check(z.minLength(1)),
  senderDisplayName: z.optional(nfcString().check(z.minLength(1))),
  /** Sealed correlation to accepted ingress; never posting or access authority. */
  inputLocalId: z.optional(DiscussionLocalIdSchema),
}));
export type DiscussionExternalSourceV1 = z.infer<typeof DiscussionExternalSourceV1Schema>;

/**
 * The authored human document must contain meaningful parts. Adjacent empty text
 * runs are rejected so clients agree about visible content and retry equality.
 */
export const DiscussionPublicReviewPinV1Schema = lazyZodSchema(() => z.strictObject({
  frameId: z.string().check(z.minLength(1)),
  nodeId: z.string().check(z.minLength(1)),
  x: z.number().check(z.minimum(0), z.maximum(1)),
  y: z.number().check(z.minimum(0), z.maximum(1)),
}));

export type DiscussionPublicReviewPinV1 = z.infer<typeof DiscussionPublicReviewPinV1Schema>;

export const DiscussionPublicReviewDisplayV1Schema = lazyZodSchema(() => z.strictObject({
  name: nfcString().check(z.trim(), z.minLength(1)),
  pin: z.optional(DiscussionPublicReviewPinV1Schema),
  pins: z.optional(z.array(DiscussionPublicReviewPinV1Schema).check(z.minLength(2))),
}));
type DiscussionPublicReviewDisplayV1 = z.infer<typeof DiscussionPublicReviewDisplayV1Schema>;

export function buildDiscussionPublicReviewDisplayV1(
  name: string, marks: readonly DiscussionPublicReviewPinV1[],
): DiscussionPublicReviewDisplayV1 {
  const pin = marks[0];
  return { name: name.normalize('NFC'), ...(pin ? { pin } : {}), ...(marks.length > 1 ? { pins: [...marks] } : {}) };
}

/** A legacy point is a one-element list. An opened malformed list never supplies extra targets. */
export function readDiscussionPublicReviewPinsV1(
  review?: DiscussionPublicReviewDisplayV1,
): readonly DiscussionPublicReviewPinV1[] {
  const pin = review?.pin;
  if (!review || !pin) return [];
  if (!review.pins) return [pin];
  const first = review.pins[0];
  if (!first || first.frameId !== pin.frameId || first.nodeId !== pin.nodeId || first.x !== pin.x || first.y !== pin.y) return [];
  const seen = new Set<string>();
  return review.pins.filter(mark => {
    const key = JSON.stringify([mark.frameId, mark.nodeId]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Plain public writes reject inconsistent or repeated targets. Encrypted bodies are checked when opened. */
export function hasCanonicalDiscussionPublicReviewPinsV1(review: DiscussionPublicReviewDisplayV1): boolean {
  return review.pins === undefined || readDiscussionPublicReviewPinsV1(review).length === review.pins.length;
}

const DiscussionForwardedGuestV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.nullable(DiscussionPublicReviewDisplayV1Schema.shape.name),
  question: z.optional(z.string().check(z.minLength(1))),
}));
type DiscussionForwardedGuestV1 = z.infer<typeof DiscussionForwardedGuestV1Schema>;

/** Also used by Workflow readers of Discussion rows materialized as JSON. */
export function readDiscussionForwardedGuestV1(content: unknown): DiscussionForwardedGuestV1 | null {
  if (!content || typeof content !== 'object' || !('v' in content) || content.v !== 1
    || 'kind' in content || 'externalSource' in content || 'publicReview' in content || !('forwardedGuest' in content)) return null;
  return DiscussionForwardedGuestV1Schema.safeParse(content.forwardedGuest).data ?? null;
}

export function readDiscussionForwardedGuestFromMessageV1(message: Readonly<{
  authorAccountId?: unknown;
  producerV1?: unknown;
  content?: unknown;
}>): DiscussionForwardedGuestV1 | null {
  return typeof message.authorAccountId === 'string' && message.producerV1 === null
    ? readDiscussionForwardedGuestV1(message.content) : null;
}

/** Present the unverified name on one line; callers escape it for their output format. */
export function normalizeDiscussionForwardedGuestDisplayNameV1(name: string | null): string | null {
  return name?.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').replace(/\s+/gu, ' ').trim() || null;
}

export const DiscussionTextMessageContentV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  parts: z.array(DiscussionMessagePartV1Schema).check(z.minLength(1)),
  externalSource: z.optional(DiscussionExternalSourceV1Schema),
  publicReview: z.optional(DiscussionPublicReviewDisplayV1Schema),
  /** Display attribution inside a private post. The guest has no Account identity. */
  forwardedGuest: z.optional(DiscussionForwardedGuestV1Schema),
  taskChangeRequest: z.optional(z.literal(true)),
}).check(z.superRefine((value, context) => {
  let hasMeaningfulPart = false;
  for (let index = 0; index < value.parts.length; index += 1) {
    const part = value.parts[index]!;
    if (part.t !== 'text') {
      hasMeaningfulPart = true;
      continue;
    }
    if (part.text.trim().length > 0) {
      hasMeaningfulPart = true;
      continue;
    }
    const previous = index > 0 ? value.parts[index - 1] : undefined;
    if (!previous || previous.t === 'text') {
      context.addIssue({
        code: 'custom',
        path: ['parts', index],
        message: 'Discussion content must not contain adjacent or leading empty text parts',
      });
    }
  }
  if (!hasMeaningfulPart) {
    context.addIssue({
      code: 'custom',
      path: ['parts'],
      message: 'Discussion content must contain a structured part or a non-blank text run',
    });
  }
  const roots = new Set<string>(), blobs = new Set<string>();
  for (const [index, part] of value.parts.entries()) {
    if (part.t !== 'attachment') continue;
    if (roots.has(part.attachment.id)) context.addIssue({ code: 'custom', path: ['parts', index], message: 'Attachment identities must be unique' });
    roots.add(part.attachment.id);
    for (const file of readAttachmentPayloadFilesV1(part.attachment)) {
      if (blobs.has(file.blobId)) context.addIssue({ code: 'custom', path: ['parts', index], message: 'Attachment leaf identities must be unique' });
      blobs.add(file.blobId);
    }
  }
})));
export type DiscussionTextMessageContentV1 = z.infer<typeof DiscussionTextMessageContentV1Schema>;

// The drawing and exact picture address are opened with the author's note. The canvas Artifact still owns routing.
const canvasPictureCoordinate = () => z.number().check(z.minimum(0), z.maximum(1));
export const DiscussionCanvasBuildPictureFieldsV1Schema = lazyZodSchema(() => z.strictObject({
  number: z.number().check(z.int(), z.minimum(1)),
  viewId: z.string().check(z.minLength(1)),
  picture: z.enum(['reference', 'built']),
  strokes: z.array(z.array(z.strictObject({ x: canvasPictureCoordinate(), y: canvasPictureCoordinate() })).check(z.minLength(1)))
    .check(z.minLength(1)),
}));

export const DiscussionCanvasNoteContentV1Schema = lazyZodSchema(() => z.safeExtend(DiscussionTextMessageContentV1Schema, {
  canvasBuildPicture: z.optional(z.safeExtend(DiscussionCanvasBuildPictureFieldsV1Schema, { v: z.literal(1) })),
}));

/** Passage details remain inside the existing plain/encrypted message envelope. */
export const DiscussionDocPassageCommentContentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('doc_passage_comment'),
  passage: DocPassageRefV1Schema,
  content: DiscussionTextMessageContentV1Schema,
}));
export type DiscussionDocPassageCommentContentV1 = z.infer<typeof DiscussionDocPassageCommentContentV1Schema>;

export const DiscussionCanvasNodeCommentContentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('canvas_node_comment'),
  node: CanvasNodeRefV1Schema,
  content: DiscussionTextMessageContentV1Schema,
}));

export const DiscussionMessageContentV1Schema = lazyZodSchema(() => z.union([
  DiscussionCanvasNoteContentV1Schema,
  z.strictObject({ kind: z.literal('workflow_result'), value: StrictJsonValueSchema, summary: nfcString(),
    source: z.strictObject({ runId: WorkflowRunIdV1Schema, invocationRecordId: WorkflowInvocationRecordIdSchema,
      invocationAttempt: WorkflowDecimalV1Schema }) }),
  DiscussionDocPassageCommentContentV1Schema,
  DiscussionCanvasNodeCommentContentV1Schema,
  DiscussionDocEditProposalContentV1Schema,
  DiscussionCanvasEditProposalContentV1Schema,
]));
export type DiscussionMessageContentV1 = z.infer<typeof DiscussionMessageContentV1Schema>;
export const DiscussionMessageContentV1StoredSchema = createStoredReadSchema(DiscussionMessageContentV1Schema);

export function isDiscussionTaskChangeRequestV1(message: Readonly<{
  content?: DiscussionMessageContentV1 | null;
  authorAccountId: string | null;
  producerV1?: Readonly<{ kind: string }> | null;
}>): boolean {
  const { content, authorAccountId, producerV1 } = message;
  return content != null && !('kind' in content) && content.taskChangeRequest === true
    && authorAccountId !== null && producerV1 === null;
}

export function isDiscussionDocEditProposalContentV1(content: DiscussionMessageContentV1): content is DiscussionDocEditProposalContentV1 {
  return 'kind' in content && content.kind === 'doc_edit_proposal';
}

export function isDiscussionCanvasNodeCommentV1(content: DiscussionMessageContentV1): boolean {
  return 'kind' in content && content.kind === 'canvas_node_comment';
}

export function isDiscussionArtifactEditProposalContentV1(content: DiscussionMessageContentV1):
  content is DiscussionDocEditProposalContentV1 | DiscussionCanvasEditProposalContentV1 {
  return 'kind' in content && (content.kind === 'doc_edit_proposal' || content.kind === 'canvas_edit_proposal');
}

/** Text consumers share one projection; previews omit reviewed Doc text, full human reads retain it. */
export function readDiscussionMessagePartsV1(content: DiscussionMessageContentV1,
  projection: 'body' | 'preview' = 'body'): readonly DiscussionMessagePartV1[] {
  if (!('kind' in content)) return content.parts;
  if (content.kind === 'workflow_result') return [{ t: 'text', text: content.summary }];
  if (content.kind === 'doc_passage_comment' || content.kind === 'canvas_node_comment') return content.content.parts;
  if (content.kind === 'canvas_edit_proposal') return content.proposal.rationale ? [{ t: 'text', text: content.proposal.rationale }] : [];
  if (projection === 'preview') return [{ t: 'text', text: content.proposal.reason }];
  return [{ t: 'text', text: [content.proposal.before, content.proposal.after, content.proposal.reason].join('\n') }];
}

/** Opened tree metadata only: history projection never acquires file bytes. */
export function readDiscussionAttachmentPayloadsV1(content: DiscussionMessageContentV1): readonly StoredAttachmentPayloadV1[] {
  return readDiscussionMessagePartsV1(content).flatMap(part => part.t === 'attachment' ? [part.attachment] : []);
}

export function readDiscussionAttachmentReferencesV1(content: DiscussionMessageContentV1): readonly BinaryBlobReferenceV1[] {
  return readDiscussionAttachmentPayloadsV1(content).flatMap(attachment => readAttachmentPayloadFilesV1(attachment));
}

/** Content projection shared by composers, codecs and server routing admission. */
export function readDiscussionMentionedParticipantIdsV1(content: DiscussionMessageContentV1): {
  mentionedAccountIds: string[]; mentionedSessionIds: string[];
} {
  const accounts = new Set<string>(), sessions = new Set<string>();
  for (const part of readDiscussionMessagePartsV1(content)) {
    if (part.t !== 'mention') continue;
    if (part.participant.kind === 'account') accounts.add(part.participant.accountId);
    else sessions.add(part.participant.sessionId);
  }
  return { mentionedAccountIds: [...accounts].sort(), mentionedSessionIds: [...sessions].sort() };
}

/**
 * Mandatory host-stamped attribution for a discussion message an Agent posted
 * on behalf of its authenticated execution Account. It is descriptive display
 * metadata: the authenticated principal, never this field, is authority.
 */
export const DiscussionAgentProducerV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('agent'),
  sessionId: DiscussionIdSchema,
  runId: z.optional(DiscussionIdSchema),
  toolCallId: z.optional(DiscussionIdSchema),
  /** Exact host-stamped causal turn/input, never inferred from display identity. */
  sourceSession: z.optional(SessionInputSourceSessionV1Schema),
  /** Content-free original request cause, stamped only from protected reply custody by the append owner. */
  actionRequestAttributionV1: z.optional(ActionRequestAttributionV1Schema),
  /** Output-only snapshot of the original obligation, stamped by the append owner. */
  replyReturn: z.optional(z.extend(SessionMessageDiscussionReplyReturnV1Schema, {
    outcome: SessionInputReturnedAnswerV1Schema.shape.outcome,
  })),
}).check(z.refine(value => value.sourceSession === undefined || value.sourceSession.sourceSessionId === value.sessionId,
  'A Discussion producer causal source must belong to its actual Session')));
/** Exact accepted Workflow execution, without a fabricated Agent or Session. */
export const DiscussionWorkflowProducerV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.literal('workflow'), runId: WorkflowRunIdV1Schema,
  invocationRecordId: WorkflowInvocationRecordIdSchema, invocationAttempt: WorkflowDecimalV1Schema,
  execution: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('action'), actionId: z.string().check(z.minLength(1)) }),
    z.strictObject({ kind: z.literal('detached_run'), executionRunId: DiscussionIdSchema }),
    z.strictObject({ kind: z.literal('not_started'), blockKind: z.enum(['step', 'action']) }),
  ]),
  outcome: SessionInputReturnedAnswerV1Schema.shape.outcome,
}));
export type DiscussionWorkflowProducerV1 = z.infer<typeof DiscussionWorkflowProducerV1Schema>;
export const DiscussionProducerV1Schema = lazyZodSchema(() => z.union([
  DiscussionAgentProducerV1Schema, DiscussionWorkflowProducerV1Schema,
  z.strictObject({ v: z.literal(1), kind: z.literal('public_share_guest'), shareId: DiscussionIdSchema }),
]));
export type DiscussionProducerV1 = z.infer<typeof DiscussionProducerV1Schema>;
export const DiscussionProducerV1StoredSchema = createStoredReadSchema(DiscussionProducerV1Schema);

