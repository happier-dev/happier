import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';
import { StoredJsonContentEnvelopeSchema, type StoredJsonContentEnvelope } from '../storage/storedJsonContentEnvelope.js';
import { ReviewRoundBindingV1Schema } from './reviewRoundAddressV1.js';
import type { ReviewCommentLockedReasonV1 } from './comments/content.js';

export const ReviewVerdictKindV1Schema = lazyZodSchema(() => z.enum(['approve', 'request_changes', 'comment']));
export type ReviewVerdictKindV1 = z.infer<typeof ReviewVerdictKindV1Schema>;

export const ReviewRequestedReviewerInputV1Schema = lazyZodSchema(() => z.strictObject({
  principal: PrincipalRefV1Schema,
  required: z.boolean(),
}));
export type ReviewRequestedReviewerInputV1 = z.infer<typeof ReviewRequestedReviewerInputV1Schema>;

export const ReviewReviewersSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  reviewers: z.array(ReviewRequestedReviewerInputV1Schema),
}));
export type ReviewReviewersSetInputV1 = z.infer<typeof ReviewReviewersSetInputV1Schema>;

/** The authenticated person supplies their own verdict; there is deliberately no actor operand. */
export const ReviewVerdictSubmitInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  verdict: ReviewVerdictKindV1Schema,
  content: z.optional(StoredJsonContentEnvelopeSchema),
  expectedRevision: z.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type ReviewVerdictSubmitInputV1 = z.infer<typeof ReviewVerdictSubmitInputV1Schema>;

/** The answering person's Action seals prose locally before crossing the HTTP boundary. */
export const ReviewVerdictActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  verdict: ReviewVerdictKindV1Schema,
  body: z.optional(z.string()),
}));
export type ReviewVerdictActionInputV1 = z.infer<typeof ReviewVerdictActionInputV1Schema>;

/** Sealed with the Review Artifact codec, so ciphertext cannot be replayed as another person's verdict. */
export const ReviewVerdictContentV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  accountId: z.string().check(z.minLength(1)),
  revision: z.number().check(z.int(), z.positive()),
  body: z.string(),
}));
export type ReviewVerdictContentV1 = z.infer<typeof ReviewVerdictContentV1Schema>;

export type ReviewVerdictContentBindingV1 = Pick<ReviewVerdictContentV1, 'reviewId' | 'roundOrdinal' | 'accountId' | 'revision'>;

/** The Artifact opener owns key admission; this owner verifies the opened verdict's identity. */
export async function openReviewVerdictContentV1(input: Readonly<{
  content: StoredJsonContentEnvelope;
  expected: ReviewVerdictContentBindingV1;
  open: (content: StoredJsonContentEnvelope) => Promise<unknown>;
}>): Promise<ReviewVerdictContentV1> {
  const content = ReviewVerdictContentV1Schema.parse(await input.open(input.content));
  if (content.reviewId !== input.expected.reviewId || content.roundOrdinal !== input.expected.roundOrdinal
    || content.accountId !== input.expected.accountId || content.revision !== input.expected.revision) {
    throw Object.assign(new Error('review_verdict_content_mismatch'), { code: 'review_verdict_content_mismatch' });
  }
  return content;
}

export const ReviewRequestedReviewerV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  roundOrdinal: z.number().check(z.int(), z.positive()),
  ...ReviewRequestedReviewerInputV1Schema.shape,
  requiredByPolicy: z.optional(z.literal(true)),
  needsAccess: z.boolean(),
  /** This required request still has no verdict from an Account admitted to answer it in this round. */
  awaitingRequiredResponse: z.optional(z.literal(true)),
  blockedReason: z.optional(z.literal('required_group_archived')),
}));
export type ReviewRequestedReviewerV1 = z.infer<typeof ReviewRequestedReviewerV1Schema>;

export const ReviewVerdictV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  roundOrdinal: z.number().check(z.int(), z.positive()),
  verdict: ReviewVerdictKindV1Schema,
  content: z.optional(StoredJsonContentEnvelopeSchema),
  submittedAt: z.number().check(z.int(), z.nonnegative()),
  revision: z.number().check(z.int(), z.positive()),
}));
export type ReviewVerdictV1 = z.infer<typeof ReviewVerdictV1Schema>;

/** Non-content facts consumed by Triage; title/prose remain with the opened Review. */
export const ReviewNeedsYouV1Schema = lazyZodSchema(() => z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  roundOrdinal: z.number().check(z.int(), z.positive()),
  reason: z.literal('review_needs_you'),
  needsYou: z.boolean(),
  requestedVerdict: z.boolean(),
  pendingDecisions: z.boolean(),
  continuationRequested: z.optional(z.boolean()),
  /** This round asks the reader. A person with Edit may give a verdict unasked; it adds them to the reviewers. */
  canSubmitVerdict: z.boolean(),
  /** Another person or group marked required still owes this round an answer. Said only when the reader isn't asked. */
  waitingForRequiredPerson: z.optional(z.literal(true)),
}));
export type ReviewNeedsYouV1 = z.infer<typeof ReviewNeedsYouV1Schema>;

export const ReviewHumanStateV1Schema = lazyZodSchema(() => z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  roundOrdinal: z.number().check(z.int(), z.positive()),
  requests: z.array(ReviewRequestedReviewerV1Schema),
  verdicts: z.array(ReviewVerdictV1Schema),
  needsYou: ReviewNeedsYouV1Schema,
}));
export type ReviewHumanStateV1 = z.infer<typeof ReviewHumanStateV1Schema>;

/** Bind answering-person prose before the Artifact codec seals the HTTP payload. */
export async function prepareReviewVerdictTransportInputV1(input: ReviewVerdictActionInputV1, context: Readonly<{
  accountId: string;
  state: ReviewHumanStateV1;
  seal: (value: ReviewVerdictContentV1) => Promise<StoredJsonContentEnvelope>;
}>): Promise<ReviewVerdictSubmitInputV1> {
  const { body, ...verdict } = input;
  const revision = context.state.verdicts.find(row => row.roundOrdinal === input.roundOrdinal && row.accountId === context.accountId)?.revision ?? 0;
  const bound = { ...verdict, expectedRevision: revision };
  if (body === undefined) return bound;
  return { ...bound,
    content: await context.seal({ reviewId: input.reviewId, roundOrdinal: input.roundOrdinal,
      accountId: context.accountId, revision: revision + 1, body }) };
}

type ReviewRequestProjectionRowV1 = Readonly<{ roundOrdinal: number; eligibleAccountIds: readonly string[]; required?: boolean }>;
type ReviewRequestProjectionInputV1<Request extends ReviewRequestProjectionRowV1 = ReviewRequestProjectionRowV1> = Readonly<{
  roundOrdinal: number;
  actorAccountId: string;
  requests: readonly Request[];
  verdicts: readonly Pick<ReviewVerdictV1, 'roundOrdinal' | 'accountId'>[];
}>;
type ReviewRequestStateV1 = Readonly<{ eligible: boolean; open: boolean; requiredOpen: boolean }>;

export function projectReviewRequestStateV1<Request extends ReviewRequestProjectionRowV1>(
  input: ReviewRequestProjectionInputV1<Request>,
): ReviewRequestStateV1 & Readonly<{ requiredOpenRequests: readonly Request[] }> {
  const submitted = new Set(input.verdicts.filter(verdict => verdict.roundOrdinal === input.roundOrdinal).map(verdict => verdict.accountId));
  const requests = input.requests.filter(request => request.roundOrdinal === input.roundOrdinal);
  const openRequests = requests.filter(request => !request.eligibleAccountIds.some(accountId => submitted.has(accountId)));
  const requiredOpenRequests = openRequests.filter(request => request.required === true);
  const isOwnRequest = (request: Request) => request.eligibleAccountIds.includes(input.actorAccountId);
  return {
    eligible: requests.some(isOwnRequest),
    open: openRequests.some(isOwnRequest),
    requiredOpen: requiredOpenRequests.length > 0,
    requiredOpenRequests,
  };
}

/** Review-owned classification; consumers never infer attention from finding/verdict rows. */
export function projectReviewNeedsYouV1(input: Readonly<{
  reviewId: string;
  roundOrdinal: number;
  canRead: boolean;
  canDecide: boolean;
  pendingDecisionCount: number;
  continuationRequested?: boolean;
}> & (Readonly<{ requestState: ReviewRequestStateV1 }> | ReviewRequestProjectionInputV1)): ReviewNeedsYouV1 {
  const requestState = input.canRead
    ? 'requestState' in input ? input.requestState : projectReviewRequestStateV1(input)
    : undefined;
  const requestedVerdict = requestState?.open === true;
  const pendingDecisions = input.canRead && input.canDecide && input.pendingDecisionCount > 0;
  return { reviewId: input.reviewId, roundOrdinal: input.roundOrdinal, reason: 'review_needs_you',
    needsYou: requestedVerdict || pendingDecisions || input.continuationRequested === true, requestedVerdict, pendingDecisions,
    ...(input.continuationRequested === true ? { continuationRequested: true } : {}),
    canSubmitVerdict: requestState?.eligible === true,
    ...(requestState?.requiredOpen && !requestedVerdict ? { waitingForRequiredPerson: true as const } : {}) };
}

export const ReviewHumanGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
}));
export const ReviewHumanErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  'review_invalid_request', 'review_not_found', 'review_access_forbidden', 'review_round_not_admitted',
  'review_request_duplicate', 'review_reviewer_not_requested',
  'review_verdict_content_unavailable', 'review_verdict_encryption_mode_mismatch',
  'review_verdict_content_mismatch', 'review_verdict_revision_mismatch', 'present_user_required',
]));
export type ReviewHumanErrorCodeV1 = z.infer<typeof ReviewHumanErrorCodeV1Schema>;
export const ReviewHumanErrorV1Schema = lazyZodSchema(() => z.strictObject({ error: ReviewHumanErrorCodeV1Schema,
  /** The caller's own Team that opens this Review once they use its sign-in. */
  signInTeamId: z.optional(z.string().check(z.minLength(1))) }));
export type ReviewHumanErrorV1 = z.infer<typeof ReviewHumanErrorV1Schema>;
/** Prose that was written but not opened for this reader, in the Review comment opener's locked form. */
export const ReviewVerdictLockedBodyV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('locked'),
  reason: z.enum(['encryption_material_unavailable', 'content_unreadable', 'content_binding_mismatch',
    'encryption_mode_mismatch'] satisfies ReviewCommentLockedReasonV1[]),
  /** The opener's own typed cause when `reason` alone does not say why, such as a failed Artifact read. */
  errorCode: z.optional(z.string().check(z.minLength(1))),
}));
export type ReviewVerdictLockedBodyV1 = z.infer<typeof ReviewVerdictLockedBodyV1Schema>;
/** Neither `body` nor `bodyState` means the person wrote no comment. */
export const ReviewOpenedVerdictV1Schema = lazyZodSchema(() => z.extend(
  z.omit(ReviewVerdictV1Schema, { content: true }),
  { body: z.optional(z.string()), bodyState: z.optional(ReviewVerdictLockedBodyV1Schema) },
));
export const ReviewHumanActionStateV1Schema = lazyZodSchema(() => z.extend(ReviewHumanStateV1Schema, {
  verdicts: z.array(ReviewOpenedVerdictV1Schema),
}));
export type ReviewHumanActionStateV1 = z.infer<typeof ReviewHumanActionStateV1Schema>;

/** Server-stored handover state. The recipient is deliberately kept in the nullable metadata column. */
export const ReviewHandoverStoredV1Schema = lazyZodSchema(() => z.strictObject({
  roundOrdinal: z.number().check(z.int(), z.minimum(1)),
  giverAccountId: z.string().check(z.minLength(1)),
  note: StoredJsonContentEnvelopeSchema,
}));
export type ReviewHandoverStoredV1 = z.infer<typeof ReviewHandoverStoredV1Schema>;

/** Readable routing facts. The sealed note is returned only to the admitted recipient. */
export const ReviewHandoverFactV1Schema = lazyZodSchema(() => z.strictObject({
  recipientAccountId: z.string().check(z.minLength(1)),
  giverAccountId: z.string().check(z.minLength(1)),
  roundOrdinal: z.number().check(z.int(), z.minimum(1)),
  note: z.optional(StoredJsonContentEnvelopeSchema),
}));
export type ReviewHandoverFactV1 = z.infer<typeof ReviewHandoverFactV1Schema>;

/**
 * Projects a handover after Review access has already been admitted; only the recipient gets the note.
 */
export function projectReviewHandoverFactV1(input: Readonly<{
  handoverRecipientAccountId: string | null;
  handover: unknown;
  readerAccountId: string;
}>): ReviewHandoverFactV1 | undefined {
  if (!input.handoverRecipientAccountId) return undefined;
  const parsed = ReviewHandoverStoredV1Schema.safeParse(input.handover);
  if (!parsed.success) return undefined;
  const { note, ...facts } = parsed.data;
  return {
    ...facts,
    recipientAccountId: input.handoverRecipientAccountId,
    ...(input.readerAccountId === input.handoverRecipientAccountId ? { note } : {}),
  };
}

/** Review-owned note content is bound to the exact handover and round before sealing. */
export const ReviewHandoverNoteContentV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  fromAccountId: z.string().check(z.minLength(1)),
  toAccountId: z.string().check(z.minLength(1)),
  message: z.string(),
}));
export type ReviewHandoverNoteContentV1 = z.infer<typeof ReviewHandoverNoteContentV1Schema>;

export async function openReviewHandoverNoteContentV1(input: Readonly<{
  content: StoredJsonContentEnvelope;
  expected: Omit<ReviewHandoverNoteContentV1, 'message'>;
  open: (content: StoredJsonContentEnvelope) => Promise<unknown>;
}>): Promise<ReviewHandoverNoteContentV1> {
  const parsed = ReviewHandoverNoteContentV1Schema.safeParse(await input.open(input.content));
  if (!parsed.success || parsed.data.reviewId !== input.expected.reviewId
    || parsed.data.roundOrdinal !== input.expected.roundOrdinal
    || parsed.data.fromAccountId !== input.expected.fromAccountId
    || parsed.data.toAccountId !== input.expected.toAccountId) {
    throw Object.assign(new Error('review_handover_content_mismatch'), { code: 'review_handover_content_mismatch' as const });
  }
  return parsed.data;
}

/** A Task Ask points at the Review round without granting Review access. */
export const ReviewHandoverTaskReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  noteId: z.optional(z.string().check(z.minLength(1))),
}));
export type ReviewHandoverTaskReferenceV1 = z.infer<typeof ReviewHandoverTaskReferenceV1Schema>;

export const ReviewHandoverSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  recipientAccountId: z.nullable(z.string().check(z.minLength(1))),
  roundOrdinal: z.optional(z.number().check(z.int(), z.minimum(1))),
  note: z.optional(StoredJsonContentEnvelopeSchema),
}));
export type ReviewHandoverSetInputV1 = z.infer<typeof ReviewHandoverSetInputV1Schema>;

export const ReviewHandoverSetResponseV1Schema = z.strictObject({
  handover: z.nullable(ReviewHandoverFactV1Schema),
});
export type ReviewHandoverSetResponseV1 = z.infer<typeof ReviewHandoverSetResponseV1Schema>;
