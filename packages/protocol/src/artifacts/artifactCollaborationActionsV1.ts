import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import type { NonPersonAcceptanceActorV1 } from '../todos/acceptanceActorV1.js';
import type { ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 } from './artifactActionIdsV1.js';
import { z } from '../zodRuntimePolicy.js';
import { DiscussionCommentItemModeV1Schema } from '../discussions/artifactCommentRecipientsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PromptDocArtifactRefV1Schema } from '../prompts/library/promptArtifactRefsV1.js';
import { ArtifactActionOutputSchemasV1, ArtifactDocumentV1Schema, type ArtifactActionIdV1 } from './artifactActionsV1.js';
import { ArtifactRevisionV1Schema } from './artifactRevisionV1.js';
import type { ArtifactReturnPublicationV1 } from './artifactReturnedV1.js';
import { CanvasArtifactRefV1Schema, CanvasEditProposalV1Schema, CanvasNodeRefV1Schema, DocEditProposalV1Schema, DocPassageRefV1Schema, type DocPassageRefV1 } from './artifactCollaborationV1.js';
export { CanvasEditAcceptTransportInputV1Schema, type CanvasEditAcceptTransportInputV1 } from './artifactCollaborationV1.js';
import { DiscussionAddressV1Schema, DiscussionLocalIdSchema, DiscussionMessageRefV1Schema } from '../discussions/references.js';
import { DiscussionCanvasEditProposalContentV1Schema, DiscussionCanvasNodeCommentContentV1Schema, DiscussionCanvasNoteContentV1Schema,
  DiscussionIdSchema, DiscussionTextMessageContentV1Schema, DiscussionDocPassageCommentContentV1Schema,
  DiscussionDocEditProposalContentV1Schema } from '../discussions/content.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1, DiscussionPostResultV1Schema, DiscussionPostInputV1Schema, DiscussionReplyInputV1Schema,
  type DiscussionCreateInputV1, type DiscussionPostInputV1 } from '../discussions/actions.js';
import { DocEditProposalDispositionV1Schema } from '../discussions/models.js';
import type { DiscussionOpenedMessageV1 } from '../discussions/actions.js';
import { prepareDocEditBodyV1 } from './artifactPassageV1.js';
import { artifactSupportsProseCollaborationV1 } from './artifactSharingV1.js';
import { areServerProfileIdentifiersEquivalent } from '../features/payload/capabilities/serverIdentityCapabilities.js';
import { DiscussionInitialParticipantsV1Schema } from '../discussions/participants.js';
import { DiscussionListQueryV1Schema } from '../discussions/query.js';

export const DEFAULT_DOC_PASSAGE_DISCUSSION_TITLE_V1 = 'Document comments';

export const DocReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  ref: PromptDocArtifactRefV1Schema,
  revision: z.optional(ArtifactRevisionV1Schema),
}));
export const DocReadResultV1Schema = lazyZodSchema(() => z.strictObject({
  ref: z.extend(PromptDocArtifactRefV1Schema, { serverId: z.string().check(z.minLength(1)) }),
  artifact: ArtifactDocumentV1Schema,
  /** null means the authorized Discussion summary is unavailable, never zero comments. */
  openCommentCount: z.nullable(z.number().check(z.int(), z.nonnegative())),
}));

export const DocCommentReplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  discussionRef: z.optional(DiscussionAddressV1Schema),
  target: DocPassageRefV1Schema,
  parentMessageRef: z.optional(DiscussionMessageRefV1Schema),
  localId: DiscussionLocalIdSchema,
  content: DiscussionTextMessageContentV1Schema,
  participants: z.optional(DiscussionInitialParticipantsV1Schema),
  expectedItemEncryptionMode: z.optional(DiscussionCommentItemModeV1Schema),
}).check(z.refine(value => value.target.ref.serverId === undefined
  || ((value.discussionRef === undefined || value.target.ref.serverId === value.discussionRef.serverId)
    && (value.parentMessageRef === undefined || value.target.ref.serverId === value.parentMessageRef.discussion.serverId)),
  'Passage and Discussion must belong to the same Home'),
z.refine(value => value.discussionRef === undefined || value.parentMessageRef === undefined
  || (value.discussionRef.serverId === value.parentMessageRef.discussion.serverId
    && value.discussionRef.discussionId === value.parentMessageRef.discussion.discussionId),
  'Parent message must belong to the selected Discussion'),
z.refine(value => !(value.participants?.length || value.expectedItemEncryptionMode) || (value.discussionRef === undefined && value.parentMessageRef === undefined),
  'Initial invitations require a new Discussion')));
export type DocCommentReplyInputV1 = z.infer<typeof DocCommentReplyInputV1Schema>;

export const CanvasCommentListInputV1Schema = lazyZodSchema(() => z.strictObject({
  ref: CanvasArtifactRefV1Schema,
  cursor: DiscussionListQueryV1Schema.shape.cursor,
}));

const canvasCommentFields = () => ({
  target: CanvasNodeRefV1Schema,
  localId: DiscussionLocalIdSchema,
  content: DiscussionTextMessageContentV1Schema,
});

/** Normalized accepted note; an absent pin stays anchored to the exact saved canvas revision. */
export const CanvasDiscussionNoteV1Schema = lazyZodSchema(() => z.strictObject({
  target: z.union([CanvasNodeRefV1Schema, z.strictObject({
    v: z.literal(1), ref: CanvasArtifactRefV1Schema, baseRevision: ArtifactRevisionV1Schema,
  })]),
  content: DiscussionCanvasNoteContentV1Schema,
}));
export type CanvasDiscussionNoteV1 = z.infer<typeof CanvasDiscussionNoteV1Schema>;

function allowsCanvasCommentCreationIntent(value: Readonly<{ parentMessageRef?: unknown; expectedItemEncryptionMode?: unknown }>) {
  return !value.parentMessageRef || !value.expectedItemEncryptionMode;
}

export const CanvasCommentReplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...canvasCommentFields(), parentMessageRef: z.optional(DiscussionMessageRefV1Schema),
  expectedItemEncryptionMode: z.optional(DiscussionCommentItemModeV1Schema),
}).check(z.refine(allowsCanvasCommentCreationIntent, 'Creation intent requires a new Discussion')));

export const CanvasCommentAskAgentInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...canvasCommentFields(), parentMessageRef: DiscussionMessageRefV1Schema, sessionId: DiscussionIdSchema,
}));

export const CanvasEditProposeInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(CanvasEditProposalV1Schema, { v: true }).shape,
  parentMessageRef: z.optional(DiscussionMessageRefV1Schema),
  localId: DiscussionLocalIdSchema,
}).check(z.refine(value => value.parentMessageRef === undefined || value.target.ref.serverId === value.parentMessageRef.discussion.serverId,
  'Canvas and Discussion must belong to the same Home')));

export const CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1 = {
  accept: '/v1/artifacts/canvas-edit-proposals/accept',
  decline: '/v1/artifacts/canvas-edit-proposals/decline',
} as const;

export const CanvasEditDecisionInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('accept'), proposalRef: DiscussionMessageRefV1Schema, expectedRevision: ArtifactRevisionV1Schema }),
  z.strictObject({ decision: z.literal('decline'), proposalRef: DiscussionMessageRefV1Schema }),
]));
export type CanvasEditDecisionInputV1 = z.infer<typeof CanvasEditDecisionInputV1Schema>;

/** The committed message and its parent reader stay inside the admitted decision handler. */
export type CanvasEditProposalSource = Readonly<{
  message: DiscussionOpenedMessageV1;
  afterAccept(effect: () => Promise<void>): void;
  readParent(message: DiscussionOpenedMessageV1): Promise<
    { ok: true; message: DiscussionOpenedMessageV1 } | { ok: false; errorCode: string; error: string } | undefined>;
}>;

export type PrepareCanvasEditCandidateV1 = (proposal: z.infer<typeof CanvasEditProposalV1Schema>, artifact: Readonly<{
  header: Readonly<Record<string, unknown>>;
  body: unknown;
  revision: z.infer<typeof ArtifactRevisionV1Schema>;
}>, bytes?: Uint8Array, source?: CanvasEditProposalSource) => string | Readonly<{ bytes: Uint8Array; mime: string }>;

/** The canvas root's existing semantic creation identity, shared with protected publication. */
export function deriveCanvasCommentDiscussionCreationLocalIdV1(input: Readonly<{
  ref: Readonly<{ serverId: string; artifactId: string }>;
  localId: string;
}>): string {
  return computeCanonicalDomainSeparatedDigest('design.comment.discussion.v1',
    [input.ref.serverId, input.ref.artifactId, input.localId]);
}

/** Prepare a single Discussion mutation. The Discussion owns recipients, retries and dispatch. */
export function prepareCanvasDiscussionMutationV1(input: unknown, serverId: string, sessionId?: string):
  Readonly<{ actionId: 'discussion.create'; input: DiscussionCreateInputV1 }>
  | Readonly<{ actionId: 'discussion.reply'; input: z.infer<typeof DiscussionReplyInputV1Schema> }> {
  const request = z.union([CanvasCommentReplyInputV1Schema, CanvasEditProposeInputV1Schema,
    z.extend(CanvasDiscussionNoteV1Schema, {
      localId: z.optional(DiscussionLocalIdSchema),
      parentMessageRef: z.optional(DiscussionMessageRefV1Schema),
      expectedItemEncryptionMode: z.optional(DiscussionCommentItemModeV1Schema),
    }).check(z.refine(allowsCanvasCommentCreationIntent, 'Creation intent requires a new Discussion')),
  ]).parse(input);
  const { target, localId } = request;
  const parentMessageRef = 'parentMessageRef' in request ? request.parentMessageRef : undefined;
  const { ref, baseRevision: revision } = target;
  if (ref.serverId !== serverId || (parentMessageRef && parentMessageRef.discussion.serverId !== serverId)) {
    throw Object.assign(new Error('Select a Design thread on this Home.'), { code: 'server_target_mismatch' });
  }
  if (sessionId !== undefined && (!parentMessageRef || !('content' in request)
    || request.content.parts.some(part => part.t === 'mention' && part.participant.kind === 'session'))) {
    throw Object.assign(new Error('Choose a committed parent and one Session to address.'), { code: 'discussion_invalid_reply_target' });
  }
  if ('content' in request && 'canvasBuildPicture' in request.content && request.content.canvasBuildPicture
    && (parentMessageRef || 'frameId' in target)) {
    throw Object.assign(new Error('A picture mark starts its own canvas Discussion.'), { code: 'discussion_invalid_reply_target' });
  }
  const authored = 'operations' in request
    ? DiscussionCanvasEditProposalContentV1Schema.parse({ kind: 'canvas_edit_proposal',
      proposal: { v: 1, target, operations: request.operations,
        ...(request.rationale === undefined ? {} : { rationale: request.rationale }) } })
    : 'frameId' in target ? DiscussionCanvasNodeCommentContentV1Schema.parse({ kind: 'canvas_node_comment', node: target,
      content: sessionId === undefined ? request.content : {
        ...request.content, parts: [{ t: 'mention', participant: { kind: 'session', sessionId } }, ...request.content.parts],
      },
    }) : request.content;
  if (parentMessageRef) return { actionId: 'discussion.reply', input: DiscussionReplyInputV1Schema.parse({
    discussionId: parentMessageRef.discussion.discussionId, localId, content: authored,
    replyTarget: { kind: 'message', messageId: parentMessageRef.messageId },
    ...(sessionId === undefined ? {} : { mentionedSessionIds: [sessionId] }),
  }) };
  return { actionId: 'discussion.create', input: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.create'].parse({
    ...(localId === undefined ? {} : { creationLocalId: deriveCanvasCommentDiscussionCreationLocalIdV1({ ref, localId }) }),
    ...('expectedItemEncryptionMode' in request ? { expectedItemEncryptionMode: request.expectedItemEncryptionMode } : {}),
    anchor: { kind: 'canvas', canvas: { ref, revision } }, title: 'kind' in authored && authored.kind === 'canvas_edit_proposal' ? 'Design proposal' : 'Design comments',
    firstMessage: {
      ...(localId === undefined ? {} : { localId }),
      content: authored,
      replyTarget: { kind: 'canvas_node', canvas: { ref, revision } },
    },
  }) };
}

/** The existing C3 creation identity, shared with its draft/reconciliation consumer. */
export function deriveDocCommentDiscussionCreationLocalIdV1(input: Readonly<{
  ref: DocPassageRefV1['ref'] & Readonly<{ serverId: string }>;
  localId: string;
}>): string {
  return computeCanonicalDomainSeparatedDigest('doc.comment.discussion.v1', [input.ref.serverId, input.ref.artifactId, input.localId]);
}

/** Fully bound proposal retained by approval and publication replay. */
export const DocEditProposeResolvedInputV1Schema = lazyZodSchema(() => z.safeExtend(DocEditProposalV1Schema, {
  discussionRef: DiscussionAddressV1Schema,
  replyTo: z.optional(DiscussionMessageRefV1Schema),
  localId: DiscussionLocalIdSchema,
}).check(z.refine(value => value.target.ref.serverId === undefined
  || value.target.ref.serverId === value.discussionRef.serverId,
  'Passage and Discussion must belong to the same Home'),
z.refine(value => value.replyTo === undefined
  || (value.replyTo.discussion.serverId === value.discussionRef.serverId
    && value.replyTo.discussion.discussionId === value.discussionRef.discussionId),
  'Reply must belong to the selected Discussion')));
export type DocEditProposeResolvedInputV1 = z.infer<typeof DocEditProposeResolvedInputV1Schema>;

/** A thread already owns the passage, quote and full revision; callers author only the change. */
export const DocEditProposeInputV1Schema = lazyZodSchema(() => z.union([
  DocEditProposeResolvedInputV1Schema,
  z.strictObject({
    discussionRef: DiscussionAddressV1Schema,
    localId: DiscussionLocalIdSchema,
    after: z.string(),
    reason: z.optional(z.string()),
  }),
]));
export type DocEditProposeInputV1 = z.infer<typeof DocEditProposeInputV1Schema>;

export const DocEditAcceptInputV1Schema = lazyZodSchema(() => z.strictObject({
  proposalRef: DiscussionMessageRefV1Schema,
  expectedRevision: ArtifactRevisionV1Schema,
}));
export type DocEditAcceptInputV1 = z.infer<typeof DocEditAcceptInputV1Schema>;

export const DocEditDeclineInputV1Schema = lazyZodSchema(() => z.strictObject({
  proposalRef: DiscussionMessageRefV1Schema,
}));
export type DocEditDeclineInputV1 = z.infer<typeof DocEditDeclineInputV1Schema>;

const DocEditPreparationV1Schema = lazyZodSchema(() => z.strictObject({
  doc: z.strictObject({
    ref: z.extend(PromptDocArtifactRefV1Schema, { serverId: z.string().check(z.minLength(1)) }),
    revision: ArtifactRevisionV1Schema,
  }),
  body: z.string(),
}));

/** Internal keyholding-host intent. The host seals preparation.body with the existing Artifact codec. */
export const DocEditAcceptHostInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...DocEditAcceptInputV1Schema.shape,
  preparation: z.optional(DocEditPreparationV1Schema),
}).check(z.refine(value => value.preparation === undefined
  || (value.preparation.doc.ref.serverId === value.proposalRef.discussion.serverId
    && value.preparation.doc.revision.headerVersion === value.expectedRevision.headerVersion
    && value.preparation.doc.revision.bodyVersion === value.expectedRevision.bodyVersion),
  'Preparation must use the same Home and the version it is saved over')));
export type DocEditAcceptHostInputV1 = z.infer<typeof DocEditAcceptHostInputV1Schema>;
/** Same packet shape at HTTP; preparation.body is encoded Artifact content, never opened E2EE text. */
export const DocEditAcceptTransportInputV1Schema: typeof DocEditAcceptHostInputV1Schema = DocEditAcceptHostInputV1Schema;
export type DocEditAcceptTransportInputV1 = z.infer<typeof DocEditAcceptTransportInputV1Schema>;
export const DocEditDeclineTransportInputV1Schema: typeof DocEditDeclineInputV1Schema = DocEditDeclineInputV1Schema;
export const DOC_EDIT_PROPOSAL_HTTP_PATHS_V1 = {
  accept: '/v1/artifacts/doc-edit-proposals/accept',
  decline: '/v1/artifacts/doc-edit-proposals/decline',
} as const;

/** An item without its content: `header` holds at most the kind its Home stores, and `body` is null. */
export type LockedArtifactDocumentV1 = z.output<typeof ArtifactDocumentV1Schema>;

/** The mutation ports consume exactly the header addressed by the caller. */
export function readArtifactDeleteHeaderV1(artifactId: string, value: unknown) {
  const page = ArtifactActionOutputSchemasV1['artifact.list'].safeParse(value);
  if (!page.success) return { ok: false as const, error: page.error };
  const [header] = page.data.items;
  if (page.data.items.length > 1 || (header && header.artifactId !== artifactId)) {
    return { ok: false as const };
  }
  return { ok: true as const, header };
}

/** The incumbent Artifact host dispatch, with internal prepared decision intents rather than new public inputs. */
export type ArtifactHostActionInvocationV1 = Readonly<{
  actionId: Exclude<ArtifactActionIdV1, typeof ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1>;
  input: unknown;
  /** `artifact.get` repairs no recipient keys. `artifact.export` only answers whether it could write: null, or its refusal. */
  readOnly?: true;
  /** Kind opened by the executor's Artifact deletion admission; null when the admitted document is untyped. */
  admittedDeleteKind?: string | null;
  crewMutation?: true;
  /** `artifact.publish_from_file` from the host that is about to commit a worker's report. */
  returnPublication?: ArtifactReturnPublicationV1;
}>
  | Readonly<{ actionId: typeof ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1; input: unknown; acceptanceActor: NonPersonAcceptanceActorV1 | undefined }>
  | Readonly<{ actionId: 'doc.edit.accept'; input: DocEditAcceptHostInputV1 }>
  | Readonly<{ actionId: 'doc.edit.decline'; input: DocEditDeclineInputV1 }>;

/** One preparation owner for every keyholding host; proposal text is read only from the exact committed C3 message. */
export function prepareDocEditAcceptanceV1(input: Readonly<{
  proposalRef: z.infer<typeof DiscussionMessageRefV1Schema>;
  expectedRevision: z.infer<typeof ArtifactRevisionV1Schema>;
  message: DiscussionOpenedMessageV1;
  artifact?: z.infer<typeof ArtifactDocumentV1Schema>;
}>, sameHome: (left: string | null | undefined, right: string | null | undefined) => boolean = areServerProfileIdentifiersEquivalent): DocEditAcceptHostInputV1 {
  const { message, proposalRef, expectedRevision } = input;
  function refuse(code: string): never { throw Object.assign(new Error(code), { code }); }
  if (message.id !== proposalRef.messageId || message.discussionId !== proposalRef.discussion.discussionId
    || !sameHome(message.messageRef.discussion.serverId, proposalRef.discussion.serverId)) refuse('doc_edit_proposal_invalid');
  if (!message.docEditProposalDispositionV1) refuse('doc_edit_proposal_disposition_unavailable');
  if (message.docEditProposalDispositionV1.state !== 'open') return { proposalRef, expectedRevision };
  if (!message.content || !('kind' in message.content) || message.content.kind !== 'doc_edit_proposal') refuse('doc_edit_proposal_invalid');
  const proposal = message.content.proposal;
  if (!sameHome(proposal.target.ref.serverId, proposalRef.discussion.serverId)) refuse('server_target_mismatch');
  const artifact = input.artifact;
  if (!artifact || typeof artifact.body !== 'string' || !artifactSupportsProseCollaborationV1(artifact)) refuse('doc_kind_not_prose');
  const ref = { kind: 'doc' as const, artifactId: artifact.artifactId, serverId: proposalRef.discussion.serverId };
  const body = prepareDocEditBodyV1({ proposal, ref: { ...ref, serverId: proposal.target.ref.serverId },
    revision: artifact.revision, source: artifact.body });
  // Saved over exactly the version this text was made from, so a save in between conflicts instead of being lost.
  return DocEditAcceptHostInputV1Schema.parse({ proposalRef, expectedRevision: artifact.revision,
    preparation: { doc: { ref, revision: artifact.revision }, body } });
}

/** Both decisions return the actual settled message state, including opposite-decision retries. */
export const DocEditDecisionResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  proposalRef: DiscussionMessageRefV1Schema,
  docEditProposalDispositionV1: DocEditProposalDispositionV1Schema,
}).check(z.refine(value => value.docEditProposalDispositionV1.state !== 'open',
  'A successful decision must return a settled proposal'))));
export type DocEditDecisionResultV1 = z.infer<typeof DocEditDecisionResultV1Schema>;

export const DocCollaborationActionInputSchemasV1 = {
  'doc.read': DocReadInputV1Schema,
  'doc.comment.reply': DocCommentReplyInputV1Schema,
  'doc.edit.propose': DocEditProposeInputV1Schema,
  'doc.edit.accept': DocEditAcceptInputV1Schema,
  'doc.edit.decline': DocEditDeclineInputV1Schema,
} as const;
export const DocCollaborationActionOutputSchemasV1 = {
  'doc.read': DocReadResultV1Schema,
  'doc.comment.reply': DiscussionPostResultV1Schema,
  'doc.edit.propose': DiscussionPostResultV1Schema,
  'doc.edit.accept': DocEditDecisionResultV1Schema,
  'doc.edit.decline': DocEditDecisionResultV1Schema,
} as const;

/** One exact semantic child intent shared by execution and host custody/replay checks. */
export type PreparedDocDiscussionMutationV1 = Readonly<{ actionId: 'discussion.create'; input: DiscussionCreateInputV1 }>
  | Readonly<{ actionId: 'discussion.post' | 'discussion.reply'; input: DiscussionPostInputV1 }>;
export function prepareDocDiscussionMutationV1(actionId: 'doc.comment.reply' | 'doc.edit.propose', input: unknown,
  serverId: string): PreparedDocDiscussionMutationV1 {
  const request = actionId === 'doc.comment.reply' ? DocCommentReplyInputV1Schema.parse(input) : DocEditProposeResolvedInputV1Schema.parse(input);
  const isComment = 'content' in request;
  const parent = isComment ? request.parentMessageRef : request.replyTo;
  const discussion = request.discussionRef ?? parent?.discussion;
  const target = DocPassageRefV1Schema.parse({ ...request.target,
    ref: { ...request.target.ref, serverId: request.target.ref.serverId ?? serverId } });
  const content = isComment
    ? parent ? request.content : DiscussionDocPassageCommentContentV1Schema.parse({ kind: 'doc_passage_comment', passage: target, content: request.content })
    : DiscussionDocEditProposalContentV1Schema.parse({ kind: 'doc_edit_proposal', proposal: {
      target, baseRevision: request.baseRevision, before: request.before, after: request.after, reason: request.reason,
    } });
  const replyTarget = parent ? { kind: 'message' as const, messageId: parent.messageId }
    : { kind: 'doc_passage' as const, doc: { ref: { ...target.ref, serverId: target.ref.serverId ?? serverId }, revision: target.revision } };
  if (!discussion) {
    return { actionId: 'discussion.create' as const, input: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.create'].parse({
      creationLocalId: deriveDocCommentDiscussionCreationLocalIdV1({ ref: { ...target.ref, serverId: target.ref.serverId ?? serverId }, localId: request.localId }),
      anchor: { kind: 'doc', doc: { ref: target.ref, revision: target.revision } },
      title: DEFAULT_DOC_PASSAGE_DISCUSSION_TITLE_V1, firstMessage: { localId: request.localId, content, replyTarget },
      ...(isComment ? { participants: request.participants, expectedItemEncryptionMode: request.expectedItemEncryptionMode } : {}),
    }) };
  }
  const childId = parent ? 'discussion.reply' as const : 'discussion.post' as const;
  return { actionId: childId, input: (parent ? DiscussionReplyInputV1Schema : DiscussionPostInputV1Schema).parse({ discussionId: discussion.discussionId,
    localId: request.localId, content, replyTarget }) };
}
