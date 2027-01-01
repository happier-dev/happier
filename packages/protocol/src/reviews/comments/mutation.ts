import { readRecord } from '../../inputs/inputRecords.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { StoredJsonContentEnvelopeSchema } from '../../storage/storedJsonContentEnvelope.js';
import {
  ReviewCommentAnchorIndexV1Schema,
  ReviewCommentStructuralV1Schema,
  ReviewCommentSensitiveMigrationSourceV1Schema,
  ReviewCommentMutationActionIdV1Schema,
  StoredReviewCommentV1Schema,
  splitReviewCommentV1,
  ReviewCommentSensitiveContentV1Schema,
  type ReviewCommentStructuralV1, type ReviewCommentSensitiveContentV1,
} from './content.js';
import {
  ReviewCommentCreateRequestV1Schema, ReviewCommentTransitionRequestV1Schema,
  ReviewCommentEditRequestV1Schema, ReviewCommentReplyRequestV1Schema,
  ReviewCommentRedactRequestV1Schema, ReviewCommentSetDispositionRequestV1Schema,
  ReviewCommentAttachEvidenceRequestV1Schema,
  ReviewCommentEventV1Schema,
  formatReviewCommentActorDispositionKey, isReviewCommentSuggestionDispositionV1, latestReviewFindingStateTransitionV1,
  REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1, REVIEW_FINDING_CHECKS_EXTENSION_V1, REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1,
  retainReviewFindingCheckV1, reviewCommentStateTransitionRequiresEvidenceV1,
  validateReviewCommentScopeV1,
  type ReviewCommentActorRefV1, type ReviewCommentV1, type ReviewCommentStateV1, type ReviewFindingCheckedVersionV1,
} from './v1.js';
import { ReviewCommentBulkTransitionRequestV1Schema, ReviewCommentOperationErrorCodeV1Schema } from './actions.js';

const markers = {
  hasReason: z.optional(z.boolean()),
  evidenceCount: z.optional(z.number().check(z.int(), z.nonnegative())),
};
const createShape = ReviewCommentCreateRequestV1Schema.shape;
const { anchor: _anchor, snapshot: _snapshot, body: _body, eventEnvelope: _createEvent,
  fingerprint: _fingerprint, linkedRefs: _linkedRefs, suggestedFix: _fix,
  evidence: _createEvidence, metadata: _metadata, scopeAttribution: _scopeAttribution,
  extensions: _extensions, finding: _finding, ...createStructural } = createShape;
const { reason: _transitionReason, evidence: _transitionEvidence, eventEnvelope: _transitionEvent,
  ...transitionStructural } = ReviewCommentTransitionRequestV1Schema.shape;
const { nextBody: _nextBody, reason: _editReason, eventEnvelope: _editEvent,
  ...editStructural } = ReviewCommentEditRequestV1Schema.shape;
const { body: _replyBody, evidence: _replyEvidence, eventEnvelope: _replyEvent,
  ...replyStructural } = ReviewCommentReplyRequestV1Schema.shape;
const { reason: _redactReason, eventEnvelope: _redactEvent,
  ...redactStructural } = ReviewCommentRedactRequestV1Schema.shape;
const { reason: _dispositionReason, suggestionReason: _suggestionReason, check: _check, eventEnvelope: _dispositionEvent, ...dispositionStructural } = ReviewCommentSetDispositionRequestV1Schema.shape;
const { evidence: _attachEvidence, eventEnvelope: _attachEvent,
  ...attachStructural } = ReviewCommentAttachEvidenceRequestV1Schema.shape;
const { reason: _bulkReason, evidence: _bulkEvidence, eventEnvelope: _bulkEvent,
  ...bulkStructural } = ReviewCommentBulkTransitionRequestV1Schema.shape;

export const ReviewCommentStructuralMutationV1Schema = lazyZodSchema(() => z.discriminatedUnion('actionId', [
  z.strictObject({ actionId: z.literal('reviews.comments.create'), input: z.strictObject({
    ...createStructural, ...markers, anchorIndex: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.pick(ReviewCommentAnchorIndexV1Schema, { kind: true })),
  }) }),
  z.strictObject({ actionId: z.literal('reviews.comments.transition'), input: z.strictObject({ ...transitionStructural, ...markers }) }),
  z.strictObject({ actionId: z.literal('reviews.comments.edit'), input: z.strictObject({ ...editStructural, ...markers }) }),
  z.strictObject({ actionId: z.literal('reviews.comments.reply'), input: z.strictObject({ ...replyStructural, ...markers }) }),
  z.strictObject({ actionId: z.literal('reviews.comments.redact'), input: z.strictObject({ ...redactStructural, ...markers }) }),
  z.strictObject({ actionId: z.literal('reviews.comments.setDisposition'), input: z.strictObject({
    ...dispositionStructural, hasReason: z.optional(z.literal(true)),
  }).check(z.superRefine((value, ctx) => {
    if (isReviewCommentSuggestionDispositionV1(value.disposition) !== (value.hasReason === true)) {
      ctx.addIssue({ code: 'custom', path: ['hasReason'], message: 'A reason is required exactly for review suggestions' });
    }
  })) }),
  z.strictObject({ actionId: z.literal('reviews.comments.attachEvidence'), input: z.strictObject({ ...attachStructural, evidenceCount: z.number().check(z.int(), z.positive()) }) }),
  z.strictObject({ actionId: z.literal('reviews.comments.bulkTransition'), input: z.strictObject({ ...bulkStructural, ...markers }) }),
]).check(z.superRefine((value, ctx) => validateReviewCommentScopeV1(value.input, ctx))));
export type ReviewCommentStructuralMutationV1 = z.infer<typeof ReviewCommentStructuralMutationV1Schema>;

export const ReviewCommentStoredSourceV1Schema = lazyZodSchema(() => z.strictObject({
  structural: ReviewCommentStructuralV1Schema,
  source: ReviewCommentSensitiveMigrationSourceV1Schema,
}));
export type ReviewCommentStoredSourceV1 = z.infer<typeof ReviewCommentStoredSourceV1Schema>;

export const ReviewCommentPrepareMutationRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  mutation: ReviewCommentStructuralMutationV1Schema,
  contentCommitment: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
  createRequestFingerprint: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/))),
}));
export type ReviewCommentPrepareMutationRequestV1 = z.infer<typeof ReviewCommentPrepareMutationRequestV1Schema>;

export const ReviewCommentPreparedRecordV1Schema = lazyZodSchema(() => z.strictObject({
  previous: z.optional(ReviewCommentStoredSourceV1Schema),
  structural: ReviewCommentStructuralV1Schema,
  event: z.optional(ReviewCommentEventV1Schema),
}));
export type ReviewCommentPreparedRecordV1 = z.infer<typeof ReviewCommentPreparedRecordV1Schema>;

export const ReviewCommentMutationFailureV1Schema = lazyZodSchema(() => z.strictObject({
  commentId: z.string().check(z.minLength(1)), errorCode: ReviewCommentOperationErrorCodeV1Schema, error: z.string(),
}));

export const ReviewCommentPrepareMutationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), receipt: z.string().check(z.minLength(1)),
  request: ReviewCommentPrepareMutationRequestV1Schema,
  records: z.array(ReviewCommentPreparedRecordV1Schema),
  replayed: z.boolean(), failed: z.array(ReviewCommentMutationFailureV1Schema),
  bulkActionId: z.optional(z.string().check(z.minLength(1))),
}));
export type ReviewCommentPrepareMutationResponseV1 = z.infer<typeof ReviewCommentPrepareMutationResponseV1Schema>;

export const ReviewCommentCommitMutationRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), receipt: z.string().check(z.minLength(1)),
  records: z.array(z.strictObject({
    commentId: z.string().check(z.minLength(1)),
    sensitiveEnvelope: StoredJsonContentEnvelopeSchema,
    eventEnvelope: z.optional(StoredJsonContentEnvelopeSchema),
  })),
}));
export type ReviewCommentCommitMutationRequestV1 = z.infer<typeof ReviewCommentCommitMutationRequestV1Schema>;
export const ReviewCommentCommitMutationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), comments: z.array(z.union([StoredReviewCommentV1Schema, ReviewCommentStoredSourceV1Schema])),
  replayed: z.boolean(), failed: z.array(ReviewCommentMutationFailureV1Schema),
  bulkActionId: z.optional(z.string().check(z.minLength(1))),
}));
export type ReviewCommentCommitMutationResponseV1 = z.infer<typeof ReviewCommentCommitMutationResponseV1Schema>;

export function projectReviewCommentStructuralMutationV1(actionId: z.input<typeof ReviewCommentMutationActionIdV1Schema>, input: Record<string, unknown>): ReviewCommentStructuralMutationV1 {
  const { anchor, snapshot: _snapshotValue, body: _bodyValue, nextBody: _nextBodyValue,
    reason, evidence, fingerprint, linkedRefs: _refsValue, suggestedFix: _fixValue,
    metadata: _metadataValue, scopeAttribution: _scopeAttributionValue, extensions: _extensionsValue,
    finding: _findingValue, suggestionReason: _suggestionReasonValue, check: _checkValue,
    eventEnvelope: _eventValue, ...structural } = input;
  return ReviewCommentStructuralMutationV1Schema.parse({ actionId, input: {
    ...structural,
    ...(reason === undefined ? {} : { hasReason: typeof reason === 'string' && reason.length > 0 }),
    ...(evidence === undefined ? {} : { evidenceCount: Array.isArray(evidence) ? evidence.length : 0 }),
    ...(actionId === 'reviews.comments.create' && anchor && typeof anchor === 'object' ? {
      anchorIndex: ReviewCommentAnchorIndexV1Schema.parse({
        kind: 'kind' in anchor ? anchor.kind : undefined,
      }),
    } : {}),
  } });
}

export type ReviewCommentMutationRuntimeV1 = Readonly<{ now(): number; createId(prefix: string): string }>;

function mutationError(code: z.infer<typeof ReviewCommentOperationErrorCodeV1Schema>, message: string): never {
  throw Object.assign(new Error(message), { code });
}

function plainMutationContent(value: unknown): unknown {
  const envelope = StoredJsonContentEnvelopeSchema.safeParse(value);
  if (!envelope.success) return value;
  if (envelope.data.t !== 'plain') mutationError('review_comment_encryption_mode_mismatch', 'Logical Review Comment content must be opened before mutation');
  return envelope.data.v;
}

export function reviewCommentActorsEqualV1(left: ReviewCommentActorRefV1, right: ReviewCommentActorRefV1): boolean {
  if (left.kind === 'user' && right.kind === 'user') return left.userId === right.userId;
  if (left.kind === 'plugin' && right.kind === 'plugin') return left.pluginId === right.pluginId;
  if (left.kind === 'agent' && right.kind === 'agent') return left.agentId === right.agentId && left.sessionId === right.sessionId;
  if (left.kind === 'workflow' && right.kind === 'workflow') return left.runId === right.runId;
  if (left.kind === 'executionRun' && right.kind === 'executionRun') return left.agentId === right.agentId && left.runId === right.runId;
  return false;
}

export function reviewCommentTransitionTargetsV1(from: ReviewCommentStateV1): readonly ReviewCommentStateV1[] {
  const transitions: Record<ReviewCommentStateV1, readonly ReviewCommentStateV1[]> = {
    proposed: ['open', 'dismissed'], open: ['delegated', 'pending_review', 'resolved', 'dismissed'],
    delegated: ['open', 'pending_review', 'resolved', 'dismissed'],
    pending_review: ['open', 'resolved', 'dismissed'], resolved: ['open'], dismissed: ['open'],
  };
  return transitions[from];
}

export function reviewCommentTransitionAllowedV1(from: ReviewCommentStateV1, to: ReviewCommentStateV1): boolean {
  return reviewCommentTransitionTargetsV1(from).includes(to);
}

/** One structural mutation owner; server admission and client sealing consume its result. */
export function deriveReviewCommentStructuralMutationV1(params: Readonly<{
  mutation: ReviewCommentStructuralMutationV1; accountId: string; actor: ReviewCommentActorRefV1;
  current: readonly ReviewCommentStructuralV1[]; runtime: ReviewCommentMutationRuntimeV1;
  workflowOriginSessionId?: string;
}>): Readonly<{ records: ReviewCommentPreparedRecordV1[]; failed: z.infer<typeof ReviewCommentMutationFailureV1Schema>[]; bulkActionId?: string }> {
  const mutation = ReviewCommentStructuralMutationV1Schema.parse(params.mutation);
  const now = params.runtime.now();
  const byId = new Map(params.current.map((value) => [value.id, value]));
  const requireCurrent = (id: string, expected: number) => {
    const value = byId.get(id);
    if (!value) mutationError('review_comment_not_found', 'Review comment not found');
    if (mutation.input.reviewId
      ? value.reviewId !== mutation.input.reviewId
      : value.reviewId !== undefined || value.accountId !== params.accountId
        || value.projectId !== mutation.input.projectId
        || value.workspace?.machineId !== mutation.input.workspace?.machineId
        || value.workspace?.path !== mutation.input.workspace?.path) {
      mutationError('review_comment_conflict', 'Review comment scope did not match. Give the reviewId the comment has, or its projectId and workspace when it has none');
    }
    if (value.serverRevision !== expected) {
      mutationError('review_comment_conflict', 'Review comment currentness did not match');
    }
    return value;
  };
  const event = (structural: ReviewCommentStructuralV1, kind: z.infer<typeof ReviewCommentEventV1Schema>['eventKind'], bulkActionId?: string) => ReviewCommentEventV1Schema.parse({
    eventId: params.runtime.createId('review-comment-event'), commentId: structural.id,
    accountId: structural.accountId, reviewId: structural.reviewId, projectId: structural.projectId, workspace: structural.workspace,
    eventKind: kind, actor: params.actor, createdAt: now, serverRevision: structural.serverRevision,
    bulkActionId, authorDeviceId: mutation.input.authorDeviceId, clientLamport: mutation.input.clientLamport,
    event: { clientMutationId: mutation.input.clientMutationId },
  });
  const transition = (toState: ReviewCommentStateV1, revision: number, fromState?: ReviewCommentStateV1, bulkActionId?: string) => ({
    transitionId: params.runtime.createId('review-comment-transition'), fromState, toState,
    transitionedAt: now, transitionedBy: params.actor, serverRevision: revision,
    clientMutationId: mutation.input.clientMutationId, authorDeviceId: mutation.input.authorDeviceId,
    clientLamport: mutation.input.clientLamport, bulkActionId,
    ...('reviewTriageStatus' in mutation.input ? { reviewTriageStatus: mutation.input.reviewTriageStatus } : {}),
  });
  if (mutation.actionId === 'reviews.comments.create' || mutation.actionId === 'reviews.comments.reply') {
    const id = params.runtime.createId('review-comment');
    const input = mutation.input;
    const parent = mutation.actionId === 'reviews.comments.reply'
      ? requireCurrent(mutation.input.parentCommentId, mutation.input.expectedParentServerRevision) : undefined;
    if (parent?.flags.redacted) {
      mutationError('review_comment_thread_closed', 'Review comment thread is closed');
    }
    const state = mutation.actionId === 'reviews.comments.create' && mutation.input.authorIntent === 'open' ? 'open' : 'proposed';
    const structural = ReviewCommentStructuralV1Schema.parse({
      v: 1, id, accountId: params.accountId, reviewId: parent?.reviewId ?? input.reviewId, projectId: input.projectId, workspace: input.workspace,
      roundOrdinal: mutation.actionId === 'reviews.comments.create' ? mutation.input.roundOrdinal : parent?.roundOrdinal,
      ...(mutation.actionId === 'reviews.comments.create' ? {
        workspaceId: mutation.input.workspaceId,
        sessionId: params.actor.kind === 'workflow' ? mutation.input.sessionId ?? params.workflowOriginSessionId : mutation.input.sessionId,
        runId: mutation.input.runId, engineId: mutation.input.engineId, findingId: mutation.input.findingId,
        findingIdentity: mutation.input.findingIdentity, findingSeverity: mutation.input.findingSeverity,
        reviewedFingerprint: mutation.input.reviewedFingerprint, anchorIndex: mutation.input.anchorIndex,
      } : { workspaceId: parent?.workspaceId, sessionId: parent?.sessionId, runId: parent?.runId,
        engineId: parent?.engineId, findingId: parent?.findingId, anchorIndex: { kind: parent?.anchorIndex.kind },
        parentCommentId: parent?.id }),
      bodyVersion: 1, editHistory: [], author: params.actor, state, flags: {}, dispositions: {},
      threadId: parent?.threadId ?? id, transitionHistory: [transition(state, 1)],
      createdAt: now, updatedAt: now, serverRevision: 1,
    });
    return { records: [{ structural, event: event(structural, parent ? 'replied' : 'created') }], failed: [] };
  }
  const bulkActionId = mutation.actionId === 'reviews.comments.bulkTransition'
    ? mutation.input.bulkActionId ?? params.runtime.createId('review-comment-bulk') : undefined;
  const ids = mutation.actionId === 'reviews.comments.bulkTransition' ? mutation.input.commentIds : [mutation.input.commentId];
  const records: ReviewCommentPreparedRecordV1[] = [];
  const failed: z.infer<typeof ReviewCommentMutationFailureV1Schema>[] = [];
  for (const id of ids) {
    try {
      const expected = mutation.actionId === 'reviews.comments.bulkTransition'
        ? mutation.input.expectedServerRevisions[id] ?? 0 : mutation.input.expectedServerRevision;
      const current = requireCurrent(id, expected);
      let structural = { ...current, updatedAt: now, serverRevision: current.serverRevision + 1 };
      let kind: z.infer<typeof ReviewCommentEventV1Schema>['eventKind'];
      if (mutation.actionId === 'reviews.comments.transition' || mutation.actionId === 'reviews.comments.bulkTransition') {
        const input = mutation.input;
        if (current.state !== input.expectedState) mutationError('review_comment_conflict', 'Review comment state did not match');
        const triageStatus = input.reviewTriageStatus;
        if (current.state === input.toState && triageStatus && current.reviewTriageStatus === triageStatus
            && !input.hasReason && !input.evidenceCount) {
          records.push({ structural: current });
          continue;
        }
        if (current.state !== input.toState || !triageStatus) {
          if (!reviewCommentTransitionAllowedV1(current.state, input.toState)) mutationError('review_comment_invalid_transition', 'Review comment transition is invalid');
        }
        if (current.state !== input.toState && reviewCommentStateTransitionRequiresEvidenceV1(input.toState) && !input.hasReason && !input.evidenceCount) {
          mutationError('review_comment_invalid_transition', 'Review comment transition requires evidence or reason');
        }
        const lastDismissal = current.transitionHistory.slice().reverse().find((item) => item.toState === 'dismissed' && item.fromState !== 'dismissed');
        const disputed = current.state === 'dismissed' && input.toState === 'open' && lastDismissal
          && !(lastDismissal.transitionedBy.kind === 'user' && params.actor.kind === 'user')
          && !reviewCommentActorsEqualV1(lastDismissal.transitionedBy, params.actor);
        structural = { ...structural, state: input.toState,
          ...(triageStatus ? { reviewTriageStatus: triageStatus } : {}),
          flags: { ...current.flags, ...(disputed ? { disputed: true } : {}) },
          transitionHistory: [...current.transitionHistory, transition(input.toState, structural.serverRevision, current.state, bulkActionId)],
        };
        kind = 'transitioned';
      } else if (mutation.actionId === 'reviews.comments.edit') {
        if (current.bodyVersion !== mutation.input.expectedBodyVersion) mutationError('review_comment_conflict', 'Review comment body version did not match');
        structural = { ...structural, bodyVersion: current.bodyVersion + 1,
          editHistory: [...current.editHistory, { editId: params.runtime.createId('review-comment-edit'), editedAt: now, editedBy: params.actor }] };
        kind = 'edited';
      } else if (mutation.actionId === 'reviews.comments.redact') {
        if (current.flags.redacted || current.tombstone) mutationError('review_comment_already_redacted', 'Review comment is already redacted');
        structural = { ...structural, flags: { ...current.flags, redacted: true },
          editHistory: mutation.input.redactBody === false ? current.editHistory : [],
          dispositions: Object.fromEntries(Object.entries(current.dispositions)
            .filter(([, disposition]) => !isReviewCommentSuggestionDispositionV1(disposition))),
          tombstone: { deletedAt: now, deletedBy: params.actor, redacted: true } };
        kind = 'redacted';
      } else if (mutation.actionId === 'reviews.comments.setDisposition') {
        const actorKey = formatReviewCommentActorDispositionKey(params.actor);
        structural = { ...structural, dispositions: { ...current.dispositions, [actorKey]: mutation.input.disposition } };
        kind = 'disposition_set';
      } else { kind = 'evidence_attached'; }
      structural = ReviewCommentStructuralV1Schema.parse({ ...structural,
        anchorIndex: { kind: structural.anchorIndex.kind }, fingerprintIndex: undefined });
      records.push({ structural, event: event(structural, kind, bulkActionId) });
    } catch (error) {
      if (mutation.actionId !== 'reviews.comments.bulkTransition') throw error;
      if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') throw error;
      const code = ReviewCommentOperationErrorCodeV1Schema.safeParse(error.code);
      if (!code.success) throw error;
      failed.push({ commentId: id, errorCode: code.data, error: error.message });
    }
  }
  return { records, failed, ...(bulkActionId ? { bulkActionId } : {}) };
}

/** Applies only the sensitive portion of an admitted operation, never structural authority. */
export function applyReviewCommentPreparedSensitiveMutationV1(params: Readonly<{
  mutation: ReviewCommentStructuralMutationV1; input: Record<string, unknown>;
  prepared: ReviewCommentPreparedRecordV1; previous?: ReviewCommentV1;
  checkedFinding?: ReviewFindingCheckedVersionV1;
  checkedRoundOrdinal?: number;
}>): ReviewCommentSensitiveContentV1 {
  const { mutation, prepared, previous } = params;
  const input = params.input;
  const prior = previous ? splitReviewCommentV1(previous).sensitive : undefined;
  let sensitive: Record<string, unknown>;
  if (mutation.actionId === 'reviews.comments.create') {
    const parsed = ReviewCommentCreateRequestV1Schema.parse(input);
    const { test, ...finding } = parsed.finding ?? {};
    const extensions = parsed.appearance && test
      ? { ...parsed.extensions, [REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1]: {
        bodyVersion: prepared.structural.bodyVersion, roundOrdinal: parsed.appearance.roundOrdinal, evidence: test,
      } } : parsed.extensions;
    sensitive = { anchor: parsed.anchor, snapshot: plainMutationContent(parsed.snapshot), body: plainMutationContent(parsed.body), edits: [],
      evidence: parsed.evidence, transitions: prepared.structural.transitionHistory.map((item) => ({ ...item, evidence: parsed.evidence })),
      fingerprint: parsed.fingerprint, linkedRefs: parsed.linkedRefs, suggestedFix: parsed.suggestedFix, metadata: parsed.metadata,
      scopeAttribution: parsed.scopeAttribution, extensions, finding: parsed.finding ? finding : undefined };
  } else {
    if (!prior || !previous) throw new Error('Review Comment mutation requires its opened previous record');
    sensitive = { ...prior };
    if (mutation.actionId === 'reviews.comments.reply') {
      const parsed = ReviewCommentReplyRequestV1Schema.parse(input);
      sensitive = { anchor: prior.anchor, snapshot: prior.snapshot, body: plainMutationContent(parsed.body), edits: [],
        evidence: parsed.evidence, transitions: prepared.structural.transitionHistory.map((item) => ({ ...item, evidence: parsed.evidence })), linkedRefs: prior.linkedRefs };
    } else if (mutation.actionId === 'reviews.comments.edit') {
      const parsed = ReviewCommentEditRequestV1Schema.parse(input);
      sensitive.body = plainMutationContent(parsed.nextBody);
      sensitive.edits = [...prior.edits, { ...prepared.structural.editHistory[prepared.structural.editHistory.length - 1], previousBody: previous.body, nextBody: sensitive.body, reason: parsed.reason }];
    } else if (mutation.actionId === 'reviews.comments.transition' || mutation.actionId === 'reviews.comments.bulkTransition') {
      sensitive.transitions = [...prior.transitions, { ...prepared.structural.transitionHistory[prepared.structural.transitionHistory.length - 1], reason: input.reason, evidence: input.evidence }];
    } else if (mutation.actionId === 'reviews.comments.redact') {
      if (mutation.input.redactBody !== false) { sensitive.body = ''; sensitive.edits = []; delete sensitive.finding; }
      delete sensitive.dispositionNotes;
      const extensions = { ...prior.extensions };
      delete extensions[REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1];
      delete extensions[REVIEW_FINDING_CHECKS_EXTENSION_V1];
      delete extensions[REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1];
      sensitive.extensions = Object.keys(extensions).length > 0 ? extensions : undefined;
      sensitive.tombstone = { ...prepared.structural.tombstone, reason: input.reason };
    } else if (mutation.actionId === 'reviews.comments.setDisposition') {
      const { reason, suggestionReason, check } = ReviewCommentSetDispositionRequestV1Schema.parse(input);
      const event = prepared.event;
      if (!event) throw new Error('Review Comment disposition requires its prepared event');
      const key = formatReviewCommentActorDispositionKey(event.actor);
      const notes = { ...prior.dispositionNotes };
      if (reason === undefined) delete notes[key];
      else notes[key] = { reason, by: event.actor, at: event.createdAt };
      sensitive.dispositionNotes = Object.keys(notes).length > 0 ? notes : undefined;
      // The sensitive extension bag is preserved by readers that only understand the original note.
      const extensions: Record<string, unknown> = { ...prior.extensions };
      const { checkedFinding, checkedRoundOrdinal } = params;
      const currentVersion = checkedFinding?.bodyVersion === previous.bodyVersion
        && checkedFinding.expectedServerRevision === mutation.input.expectedServerRevision;
      const namespace = REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1;
      const previousReasons = readRecord(extensions[namespace]);
      if (suggestionReason || Object.hasOwn(previousReasons, key)) {
        const reasons = { ...previousReasons };
        if (suggestionReason) {
          const resolution = latestReviewFindingStateTransitionV1(previous);
          const confirms = suggestionReason.kind === 'already_fixed' && mutation.input.disposition === 'suggest_ignore'
            && event.actor.kind === 'workflow' && event.actor.executionRunId
            && previous.state === 'resolved' && resolution?.toState === 'resolved'
            && formatReviewCommentActorDispositionKey(resolution.transitionedBy) !== key
            && currentVersion;
          reasons[key] = { at: event.createdAt, value: suggestionReason, ...(confirms ? { checkedFinding } : {}) };
        } else delete reasons[key];
        if (Object.keys(reasons).length > 0) extensions[namespace] = reasons;
        else delete extensions[namespace];
      }
      const previousChecks = readRecord(extensions[REVIEW_FINDING_CHECKS_EXTENSION_V1]);
      if (check || Object.hasOwn(previousChecks, key)) {
        const checks = { ...previousChecks };
        if (check) {
          checks[key] = { at: event.createdAt, bodyVersion: previous.bodyVersion,
            check: retainReviewFindingCheckV1(check),
            ...(currentVersion && checkedFinding ? { comparison: checkedFinding.comparison } : {}),
            ...(checkedRoundOrdinal !== undefined ? { roundOrdinal: checkedRoundOrdinal } : {}) };
        } else delete checks[key];
        if (Object.keys(checks).length > 0) extensions[REVIEW_FINDING_CHECKS_EXTENSION_V1] = checks;
        else delete extensions[REVIEW_FINDING_CHECKS_EXTENSION_V1];
      }
      sensitive.extensions = Object.keys(extensions).length > 0 ? extensions : undefined;
    } else if (mutation.actionId === 'reviews.comments.attachEvidence') {
      const parsed = ReviewCommentAttachEvidenceRequestV1Schema.parse(input);
      sensitive.evidence = [...(prior.evidence ?? []), ...parsed.evidence];
    }
  }
  return ReviewCommentSensitiveContentV1Schema.parse(sensitive);
}
