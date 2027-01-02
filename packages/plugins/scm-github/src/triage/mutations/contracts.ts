import {
  defineProtocolArray,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
  defineProtocolUniqueArray,
  defineProtocolUtf8String,
  type ProtocolComposableSchema,
} from '@happier-dev/plugin-sdk/protocol';
import {
  ReviewCommentPublicationResultV1ProtocolSchema,
  ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema,
  defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema,
  defineReviewCommentRevisionedSingleEntryPublicationPlanV1ProtocolSchema,
} from '@happier-dev/plugin-sdk/reviews';
import {
  MAX_TRIAGE_ROUTING_TOKEN_UTF8_BYTES_V1,
  TriageConfiguredSourceCredentialInstanceV1Schema as TriageConfiguredSourceInstanceV1Schema,
  TriageConfiguredSourceConnectedAccountInstanceV1Schema,
  TriageSourceCredentialBindingV1Schema,
  TriageSourceEntryLocalRefV1Schema,
  TriageSourceFailureV1Schema,
  TriageSourceObservationV1Schema,
  TriageSourceOperationOutcomeV1Schema,
  TriagePullRequestRequirementRefV1Schema,
  TriagePreparedMergeMessageV1Schema,
  TRIAGE_PULL_REQUEST_MERGE_METHODS_V1,
  type TriagePullRequestStatusV1,
  type TriageSourceAccountBindingV1,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';
import { GithubPreviewPublicationSourceConfigV1Schema } from '../../observations/githubProviderContracts.js';

/** Source UI and publication admission describe the same credential authority. */
export function githubReviewPublicationCredential(binding: TriageSourceAccountBindingV1) {
  const admitted = TriageSourceCredentialBindingV1Schema.parse(binding);
  return 'account' in admitted
    ? Object.freeze({ configuredAccountId: admitted.account.accountId })
    : Object.freeze({ nativeService: admitted.service });
}

/**
 * The GitHub pull-request mutation contracts.
 *
 * Each externally visible write is an EXACT Action with its own strict input.
 * There is no `mutate({ operation, payload })` here and there will not be one: a
 * generic envelope turns the dangerous operation into a runtime string the
 * manifest cannot classify, cannot confirm differently, and cannot keep off the
 * agent surface.
 *
 * `merge`, `mark-ready` and `update-branch` carry the head the user's decision
 * was made against. `close`, `reopen` and the two reviewer deltas do not, and
 * that omission is deliberate (SCM.md 2.6): they are head-independent, so
 * pinning them would add a failure mode protecting no invariant.
 *
 * The pin's test is one question — does this write fan out a notification that
 * asserts something about a specific observed commit set? Draft→ready summons
 * every named reviewer to review exactly the commits the acting user saw, and
 * update-branch rewrites the branch the user was looking at, so both pin. A
 * reviewer delta names a person, not a commit, so it does not.
 *
 * Every result returns the RE-OBSERVED entity rather than a boolean. A boolean
 * forces the caller into a second read, and that second read is a second race.
 */

const RoutingTokenSchema = defineProtocolUtf8String({
  maxUtf8Bytes: MAX_TRIAGE_ROUTING_TOKEN_UTF8_BYTES_V1,
  minLength: 1,
});

/**
 * A commit identity as GitHub publishes it: lowercase hex, wide enough for the
 * SHA-256 object format it has begun to describe. It is never normalized,
 * abbreviated or re-cased — the value compared against the provider is the exact
 * value produced by the read the user acted on.
 */
const RevisionSchema = defineProtocolUtf8String({
  maxUtf8Bytes: 64,
  minLength: 7,
  pattern: '^[0-9a-f]{7,64}$',
});

/** GitHub's own merge-method vocabulary, verbatim. */
export const GITHUB_MERGE_METHODS_V1 = TRIAGE_PULL_REQUEST_MERGE_METHODS_V1;
export const GithubMergeMethodV1Schema = defineProtocolUnion([
  defineProtocolLiteral(GITHUB_MERGE_METHODS_V1[0]),
  defineProtocolLiteral(GITHUB_MERGE_METHODS_V1[1]),
  ...GITHUB_MERGE_METHODS_V1.slice(2).map(method => defineProtocolLiteral(method)),
]);
export type GithubMergeMethodV1 = ReturnType<typeof GithubMergeMethodV1Schema.parse>;

export function githubMergeControlsMessageV1(
  method: GithubMergeMethodV1,
  queueRequired?: NonNullable<TriagePullRequestStatusV1['merge']>['queueRequired'],
  queued?: boolean,
): boolean {
  return method !== 'rebase' && queueRequired !== true && queued !== true;
}

/** GitHub's merge-commit fields, never defaulted or source-locally truncated. */
const CommitTitleSchema = defineProtocolString({ minLength: 1 });
const CommitMessageSchema = defineProtocolString({ minLength: 1 });

/**
 * What every write names: the exact configured instance whose account is
 * rematerialized for this invocation, the canonical entry ref, and the
 * source-private route the target observed for THIS entry. Cached corpus bytes
 * explain what the user selected; they never authorize the write.
 */
export const mutationTargetShape = {
  v: defineProtocolLiteral(1),
  instance: TriageConfiguredSourceInstanceV1Schema,
  localRef: TriageSourceEntryLocalRefV1Schema,
  routingToken: RoutingTokenSchema,
} as const;

const PreviewReferenceSchema = defineProtocolString({ minLength: 1 });
const PreviewStatusSchema = defineProtocolUnion([
  defineProtocolLiteral('pending'), defineProtocolLiteral('ready'),
  defineProtocolLiteral('failed'), defineProtocolLiteral('removed'),
]);
const previewPublicationShape = {
  serverId: PreviewReferenceSchema,
  environmentId: PreviewReferenceSchema,
  templateEnvironmentId: PreviewReferenceSchema,
  targetLinkId: PreviewReferenceSchema,
  deploymentId: PreviewReferenceSchema,
  expectedHeadSha: RevisionSchema,
  status: PreviewStatusSchema,
  targetUrl: defineProtocolUnion([defineProtocolString({ minLength: 1 }), defineProtocolLiteral(null)]),
} as const;
export const GithubPullRequestPreviewStatusInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, ...previewPublicationShape,
}, { policy: 'closed' });
export type GithubPullRequestPreviewStatusInputV1 = ReturnType<typeof GithubPullRequestPreviewStatusInputV1Schema.parse>;
/** Ordinary receipt Events retain the provider source; the Action derives publication facts. */
export const GithubPullRequestPreviewStatusActionInputV1Schema = defineProtocolUnion([
  GithubPullRequestPreviewStatusInputV1Schema,
  defineProtocolObject({ v: defineProtocolLiteral(1), sourceConfig: GithubPreviewPublicationSourceConfigV1Schema,
    serverId: PreviewReferenceSchema, environmentId: PreviewReferenceSchema,
    templateEnvironmentId: PreviewReferenceSchema, deploymentId: PreviewReferenceSchema }, { policy: 'closed' }),
]);
export const GithubPullRequestPreviewStatusResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('applied'), publication: defineProtocolObject({
    ...previewPublicationShape, context: PreviewReferenceSchema, providerStatusId: PreviewReferenceSchema,
  }, { policy: 'closed' }) }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('refused'), reason: defineProtocolUnion([
    defineProtocolLiteral('head_advanced'), defineProtocolLiteral('state_changed'),
    defineProtocolLiteral('preview_context_changed'), defineProtocolLiteral('preview_url_unavailable'),
    defineProtocolLiteral('provider_native_preview'),
  ]) }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('uncertain'), failure: TriageSourceFailureV1Schema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('failed'), failure: TriageSourceFailureV1Schema }, { policy: 'closed' }),
]);
export type GithubPullRequestPreviewStatusResultV1 = ReturnType<typeof GithubPullRequestPreviewStatusResultV1Schema.parse>;

/** Content and branch edits remain separate Actions with separate approval preferences. */
export const GithubPullRequestEditInputV1Schema = defineProtocolUnion([
  defineProtocolObject({ ...mutationTargetShape, title: defineProtocolString({ minLength: 1 }),
    body: defineProtocolString().optional() }, { policy: 'closed' }),
  defineProtocolObject({ ...mutationTargetShape, title: defineProtocolString({ minLength: 1 }).optional(),
    body: defineProtocolString() }, { policy: 'closed' }),
]);
export const GithubPullRequestChangeBaseInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, baseBranch: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export const GithubPullRequestConvertToDraftInputV1Schema = defineProtocolObject(
  mutationTargetShape, { policy: 'closed' },
);

export const GithubEntryMilestoneSetInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, milestone: defineProtocolNumber({ integer: true, minimum: 1 }).nullable(),
}, { policy: 'closed' });
export const GithubIssueTypeSetInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, issueType: defineProtocolString({ minLength: 1 }).nullable(),
}, { policy: 'closed' });
export const GITHUB_LOCK_REASONS_V1 = Object.freeze(['off-topic', 'too heated', 'resolved', 'spam'] as const);
export const GithubEntryLockInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, reason: defineProtocolUnion([
    defineProtocolLiteral(GITHUB_LOCK_REASONS_V1[0]), defineProtocolLiteral(GITHUB_LOCK_REASONS_V1[1]),
    ...GITHUB_LOCK_REASONS_V1.slice(2).map(reason => defineProtocolLiteral(reason)),
  ]).optional(),
}, { policy: 'closed' });
export const GithubEntryUnlockInputV1Schema = defineProtocolObject(mutationTargetShape, { policy: 'closed' });

export const GithubEntryAdministrationInputV1Schema = defineProtocolObject(mutationTargetShape, { policy: 'closed' });
export const GithubIssueTransferInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, destinationRepository: defineProtocolString({ minLength: 1 }),
  createLabelsIfMissing: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
}, { policy: 'closed' });
export const GithubPullRequestRevertInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, title: defineProtocolString({ minLength: 1 }).optional(), body: defineProtocolString().optional(),
  draft: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
}, { policy: 'closed' });
export const GithubPullRequestHeadBranchRestoreInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, headRevision: RevisionSchema,
}, { policy: 'closed' });
export const GithubPullRequestHeadBranchDeleteInputV1Schema = GithubPullRequestHeadBranchRestoreInputV1Schema;

const mergeInputShape = {
  ...mutationTargetShape,
  /**
   * The head the USER saw. It is required, it is never filled from a fresh read
   * at write time, and it is passed straight to GitHub's own `sha` precondition.
   * Its whole value is that it comes from the read the user acted on.
   */
  headRevision: RevisionSchema,
  mergeMethod: GithubMergeMethodV1Schema,
  /** The base branch the question named; a pull request that now targets another one is not merged. */
  baseBranch: defineProtocolString({ minLength: 1 }).optional(),
  commitTitle: CommitTitleSchema.optional(),
  commitMessage: CommitMessageSchema.optional(),
  stripAgentCoAuthorTrailers: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
  /** Raw provider text used to prepare the mounted merge confirmation. */
  preparedMessage: TriagePreparedMergeMessageV1Schema.optional(),
  /** Displayed body, verified against the raw message before sending the write. */
  commitMessagePreview: defineProtocolString().optional(),
} as const;

export const INVALID_GITHUB_MUTATION_INPUT: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract', code: 'github_mutation_input_invalid',
});

export const GithubSkippedRequirementV1Schema = TriagePullRequestRequirementRefV1Schema;
export type GithubSkippedRequirementV1 = ReturnType<typeof GithubSkippedRequirementV1Schema.parse>;

const normalMergeInputShape = { ...mergeInputShape, intent: defineProtocolLiteral('normal').optional() };
const bypassMergeInputShape = { ...mergeInputShape, intent: defineProtocolLiteral('withoutWaiting'),
  skippedRequirements: defineProtocolArray(GithubSkippedRequirementV1Schema) };
const prepareMergeMessage = defineProtocolLiteral(true);
export const GithubPullRequestMergeMessageReadInputV1Schema = defineProtocolUnion([
  defineProtocolObject({ ...normalMergeInputShape, prepareMergeMessage }, { policy: 'closed' }),
  defineProtocolObject({ ...bypassMergeInputShape, prepareMergeMessage }, { policy: 'closed' }),
]);
export const GithubPullRequestMergeInputV1Schema = defineProtocolUnion([
  defineProtocolObject(normalMergeInputShape, { policy: 'closed' }),
  defineProtocolObject(bypassMergeInputShape, { policy: 'closed' }),
]);
export type GithubPullRequestMergeInputV1 =
  ReturnType<typeof GithubPullRequestMergeInputV1Schema.parse>;

export const GithubPullRequestEnqueueInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, expectedHeadSha: RevisionSchema,
}, { policy: 'closed' });
export const GithubPullRequestDequeueInputV1Schema = defineProtocolObject(mutationTargetShape, { policy: 'closed' });
export const GithubPullRequestAutoMergeSetInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  expectedHeadSha: RevisionSchema,
  enabled: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
  mergeMethod: GithubMergeMethodV1Schema.optional(),
}, { policy: 'closed' });

/**
 * Draft → ready for review. It carries the pinned head and nothing else: the
 * transition itself is the whole request, and GitHub's own transition accepts no
 * other field.
 */
export const GithubPullRequestMarkReadyInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  /**
   * The head the USER saw. GitHub's ready-for-review transition accepts NO
   * precondition of its own, so this pin is enforced by read-compare-refuse
   * before any request leaves — never by filling it from the fresh read.
   */
  headRevision: RevisionSchema,
}, { policy: 'closed' });
export type GithubPullRequestMarkReadyInputV1 =
  ReturnType<typeof GithubPullRequestMarkReadyInputV1Schema.parse>;

/** GitHub's review-verdict vocabulary, narrowed to the three endpoint events. */
/** UI order, shared with the closed write contract. */
export const GITHUB_REVIEW_VERDICTS_V1 = Object.freeze(['comment', 'approve', 'requestChanges'] as const);
export const GithubPullRequestReviewVerdictV1Schema = defineProtocolUnion([
  defineProtocolLiteral(GITHUB_REVIEW_VERDICTS_V1[0]),
  defineProtocolLiteral(GITHUB_REVIEW_VERDICTS_V1[1]),
  ...GITHUB_REVIEW_VERDICTS_V1.slice(2).map(verdict => defineProtocolLiteral(verdict)),
]);
export type GithubPullRequestReviewVerdictV1 =
  ReturnType<typeof GithubPullRequestReviewVerdictV1Schema.parse>;

export const GithubPullRequestPendingReviewCreateInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, headRevision: RevisionSchema, body: defineProtocolString().optional(),
}, { policy: 'closed' });
export const GithubPullRequestPendingReviewSubmitInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, reviewId: defineProtocolString({ minLength: 1 }), headRevision: RevisionSchema,
  verdict: GithubPullRequestReviewVerdictV1Schema, body: defineProtocolString().optional(),
}, { policy: 'closed' });
export const GithubPullRequestPendingReviewDeleteInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, reviewId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export const GithubPullRequestReviewDismissInputV1Schema = defineProtocolObject({
  ...mutationTargetShape, reviewId: defineProtocolString({ minLength: 1 }), message: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });

/**
 * Publishes one frozen canonical Reviews plan against the exact observed base
 * and head. The provider leaf preflights every anchor and snapshot before the
 * generic owner allocates durable dispatch correlations.
 */
export const GithubPullRequestReviewPublicationInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  /** Canonical Reviews owns the frozen entries, anchors, revisions and verdict. */
  publicationPlan: defineReviewCommentRevisionedPublicationPlanV1ProtocolSchema(RevisionSchema),
}, { policy: 'closed' });
export type GithubPullRequestReviewPublicationInputV1 =
  ReturnType<typeof GithubPullRequestReviewPublicationInputV1Schema.parse>;

/** Publishes one pinned canonical proposal as a standalone PR review comment. */
export const GithubPullRequestReviewCommentCreateInputV1Schema =
  defineProtocolObject({
    ...mutationTargetShape,
    publicationPlan: defineReviewCommentRevisionedSingleEntryPublicationPlanV1ProtocolSchema(
      RevisionSchema,
    ),
  }, { policy: 'closed' });
export type GithubPullRequestReviewCommentCreateInputV1 =
  ReturnType<typeof GithubPullRequestReviewCommentCreateInputV1Schema.parse>;

/** Publishes one canonical proposal as a reply to one provider-native comment. */
export const GithubPullRequestThreadReplyInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  publicationPlan: ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema,
  threadId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export type GithubPullRequestThreadReplyInputV1 =
  ReturnType<typeof GithubPullRequestThreadReplyInputV1Schema.parse>;

/** Publishes one canonical proposal into an issue conversation. */
export const GithubIssueCommentInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  publicationPlan: ReviewCommentUnversionedSingleEntryPublicationPlanV1ProtocolSchema,
}, { policy: 'closed' });
export type GithubIssueCommentInputV1 = ReturnType<typeof GithubIssueCommentInputV1Schema.parse>;

/**
 * Update this pull request's branch from its base.
 *
 * The pinned head is BOTH compared against a fresh read and passed to GitHub's
 * own `expected_head_sha` precondition, so the window between our read and
 * GitHub's write is closed by GitHub itself rather than by our comparison alone.
 */
export const GithubPullRequestUpdateBranchInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  headRevision: RevisionSchema,
}, { policy: 'closed' });
export type GithubPullRequestUpdateBranchInputV1 =
  ReturnType<typeof GithubPullRequestUpdateBranchInputV1Schema.parse>;

/**
 * A GitHub user login or organization team slug, as the CALLER supplies it.
 *
 * Inbound names are patterned because they become path-free request body values
 * this source is responsible for; observed names coming back from GitHub are
 * parsed with the looser schema below, because refusing to report a name GitHub
 * actually returned would turn a successful write into an unreadable result.
 */
const GithubLoginInputSchema = defineProtocolUtf8String({
  maxUtf8Bytes: 39,
  minLength: 1,
  pattern: '^[A-Za-z0-9][A-Za-z0-9-]*$',
});
const ReviewerTeamSlugInputSchema = defineProtocolString({
  minLength: 1,
  pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
});
const ReviewerUserNamesInputSchema = defineProtocolUniqueArray(GithubLoginInputSchema, {
  minItems: 1,
});
const ReviewerTeamSlugsInputSchema = defineProtocolUniqueArray(ReviewerTeamSlugInputSchema, {
  minItems: 1,
});

/**
 * The shape both reviewer deltas carry: EXACTLY the named users and/or teams.
 *
 * There is no `desiredReviewers`, no `set`, no empty delta and no add/remove
 * discriminant. A desired full set would silently withdraw a reviewer someone
 * else requested between our read and our write; a delta cannot. Both members
 * are optional individually and at least one must be present — that pairing is
 * checked at the Action, because "at least one of two optional fields" is a
 * cross-field rule no single field schema can carry.
 *
 * The direction is the ACTION ID, never a field. A `{ operation: 'remove' }`
 * discriminant would put the difference between summoning a reviewer and
 * withdrawing one into a runtime string the manifest cannot classify, cannot
 * confirm differently, and cannot describe to the person approving it.
 */
const reviewerDeltaShape = {
  ...mutationTargetShape,
  users: ReviewerUserNamesInputSchema.optional(),
  teams: ReviewerTeamSlugsInputSchema.optional(),
} as const;

/** Requests review from exactly the named users and/or teams. */
export const GithubPullRequestAddReviewersInputV1Schema = defineProtocolObject(
  { ...reviewerDeltaShape },
  { policy: 'closed' },
);
export type GithubPullRequestAddReviewersInputV1 =
  ReturnType<typeof GithubPullRequestAddReviewersInputV1Schema.parse>;

/**
 * Withdraws the review request from exactly the named users and/or teams.
 *
 * It is its own input identity rather than a flag on the one above so the two
 * Actions stay two exact writes. They are structurally identical because the
 * delta a caller names is the same in both directions; sharing the SHAPE while
 * keeping two ids is what avoids both a duplicate definition and a runtime
 * direction field.
 */
export const GithubPullRequestRemoveReviewersInputV1Schema = defineProtocolObject(
  { ...reviewerDeltaShape },
  { policy: 'closed' },
);
export type GithubPullRequestRemoveReviewersInputV1 =
  ReturnType<typeof GithubPullRequestRemoveReviewersInputV1Schema.parse>;

export const GithubPullRequestCloseInputV1Schema = defineProtocolObject(
  { ...mutationTargetShape },
  { policy: 'closed' },
);
export type GithubPullRequestCloseInputV1 =
  ReturnType<typeof GithubPullRequestCloseInputV1Schema.parse>;

export const GithubPullRequestReopenInputV1Schema = defineProtocolObject(
  { ...mutationTargetShape },
  { policy: 'closed' },
);
export type GithubPullRequestReopenInputV1 =
  ReturnType<typeof GithubPullRequestReopenInputV1Schema.parse>;

/**
 * The arms every write result shares, minus its own refusal vocabulary.
 *
 * `applied` is the only arm that claims an effect, and it claims it only after
 * the confirming read observed the requested terminal state.
 */
const appliedFields = {
  kind: defineProtocolLiteral('applied'),
  /**
   * `alreadySatisfied` is not a softer success: it states that NO request was
   * sent because the provider already held the requested state. A state
   * transition stays idempotent because the second call converges on the same
   * state rather than creating a second object.
   */
  effect: defineProtocolUnion([
    defineProtocolLiteral('changed'),
    defineProtocolLiteral('alreadySatisfied'),
  ]),
  observation: TriageSourceObservationV1Schema,
};
const AppliedArmSchema = defineProtocolObject(appliedFields, { policy: 'closed' });

/**
 * The request was accepted and its effect could not be confirmed. It is NEVER
 * reported as success and never automatically retried: the user's decision was
 * about the state they saw, and a retry re-decides on their behalf.
 */
const uncertainFields = {
  kind: defineProtocolLiteral('uncertain'),
  observation: TriageSourceObservationV1Schema.optional(),
  failure: TriageSourceFailureV1Schema.optional(),
};
const UncertainArmSchema = defineProtocolObject(uncertainFields, { policy: 'closed' });

/** No effect reached GitHub, and the provider or this source said exactly why. */
const failedFields = {
  kind: defineProtocolLiteral('failed'),
  failure: TriageSourceFailureV1Schema,
};
const FailedArmSchema = defineProtocolObject(failedFields, { policy: 'closed' });

/** Atomic native administration payload; transfer/delete additionally carry the canonical observation. */
export const GithubEntryAdministrationResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ ...appliedFields, observation: TriageSourceObservationV1Schema.optional(),
    entry: defineProtocolObject({
      id: defineProtocolString({ minLength: 1 }),
      pinned: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]).optional(),
      subscription: defineProtocolUnion([defineProtocolLiteral('SUBSCRIBED'), defineProtocolLiteral('UNSUBSCRIBED')]).optional(),
      url: defineProtocolString({ minLength: 1 }).optional(), routingToken: RoutingTokenSchema.optional(),
      localRef: TriageSourceEntryLocalRefV1Schema.optional(),
      branch: defineProtocolObject({ name: defineProtocolString({ minLength: 1 }),
        exists: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
      }, { policy: 'closed' }).optional(),
    }, { policy: 'closed' }),
  }, { policy: 'closed' }),
  UncertainArmSchema, FailedArmSchema,
]);
export type GithubEntryAdministrationResultV1 = ReturnType<typeof GithubEntryAdministrationResultV1Schema.parse>;

/**
 * A refusal is this source's own decision, made from a fresh provider read, and
 * it is a different answer from a provider rejection: it carries the currently
 * observed entity so the host re-renders what is true now instead of prompting a
 * blind retry. Refusing is correct; racing is not.
 */
function refusedFields(reason: ProtocolComposableSchema<string, string>) {
  return {
    kind: defineProtocolLiteral('refused'),
    reason,
    /** Present when a full entity observation is available; native payloads may carry only identity. */
    observation: TriageSourceObservationV1Schema.optional(),
  };
}
function defineRefusedArm(reason: ProtocolComposableSchema<string, string>) {
  return defineProtocolObject(refusedFields(reason), { policy: 'closed' });
}
export const GithubPullRequestHeadBranchRestoreResultV1Schema = defineProtocolUnion([
  GithubEntryAdministrationResultV1Schema, defineRefusedArm(defineProtocolLiteral('head_advanced')),
]);
export type GithubPullRequestHeadBranchRestoreResultV1 = ReturnType<typeof GithubPullRequestHeadBranchRestoreResultV1Schema.parse>;
export const GithubPullRequestHeadBranchDeleteResultV1Schema = defineProtocolUnion([
  GithubEntryAdministrationResultV1Schema,
  defineProtocolObject({ ...refusedFields(defineProtocolLiteral('branch_moved')),
    currentBranchRevision: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
]);
export type GithubPullRequestHeadBranchDeleteResultV1 = ReturnType<typeof GithubPullRequestHeadBranchDeleteResultV1Schema.parse>;

/**
 * Merge can refuse for four reasons; a state change can refuse for one. They are
 * separate schemas because a vocabulary arm no path can reach is a claim the
 * surface would have to render and this source could never produce.
 */
type ResultFields = Readonly<Record<string, ProtocolComposableSchema<unknown, unknown>>>;
function defineMergeResult<TFields extends ResultFields, TRequirements extends ResultFields>(fields: TFields, requirements: TRequirements) {
  return defineProtocolUnion([
  defineProtocolObject({ ...fields, ...appliedFields }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...refusedFields(defineProtocolUnion([
    /** The provider head no longer equals the SHA the user acted on. */
    defineProtocolLiteral('head_advanced'),
    /** The current state cannot satisfy this transition at all. */
    defineProtocolLiteral('state_changed'),
    /** GitHub itself will not merge this pull request right now. */
    defineProtocolLiteral('not_mergeable'),
    /** The repository's own settings forbid the requested merge method. */
    defineProtocolLiteral('merge_method_not_allowed'),
    defineProtocolLiteral('requirements_unknown'),
    defineProtocolLiteral('bypass_not_allowed'),
  ])) }, { policy: 'closed' }),
  defineProtocolObject({
    ...fields,
    kind: defineProtocolLiteral('refused'),
    reason: defineProtocolUnion([defineProtocolLiteral('requirements_unmet'), defineProtocolLiteral('requirements_changed')]),
    ...requirements,
    observation: TriageSourceObservationV1Schema.optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...uncertainFields }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...failedFields }, { policy: 'closed' }),
]);
}
export const GithubPullRequestMergeResultV1Schema = defineMergeResult({}, { unmetRequirements: defineProtocolArray(GithubSkippedRequirementV1Schema) });
export const GithubPullRequestMergeActionResultV1Schema = defineMergeResult({ outcome: TriageSourceOperationOutcomeV1Schema }, {});
export type GithubPullRequestMergeActionResultV1 = ReturnType<typeof GithubPullRequestMergeActionResultV1Schema.parse>;
export type GithubPullRequestMergeResultV1 =
  ReturnType<typeof GithubPullRequestMergeResultV1Schema.parse>;

function defineNativeMergeResult<TFields extends ResultFields>(fields: TFields) {
  return defineProtocolUnion([
  defineProtocolObject({ ...fields, ...appliedFields }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...refusedFields(defineProtocolUnion([
    defineProtocolLiteral('head_advanced'), defineProtocolLiteral('state_changed'),
    defineProtocolLiteral('not_mergeable'), defineProtocolLiteral('merge_method_not_allowed'),
    defineProtocolLiteral('operation_not_allowed'),
  ])) }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...uncertainFields }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...failedFields }, { policy: 'closed' }),
]);
}
export const GithubPullRequestNativeMergeResultV1Schema = defineNativeMergeResult({});
export const GithubPullRequestNativeMergeActionResultV1Schema = defineNativeMergeResult({ outcome: TriageSourceOperationOutcomeV1Schema });
export type GithubPullRequestNativeMergeActionResultV1 = ReturnType<typeof GithubPullRequestNativeMergeActionResultV1Schema.parse>;
export type GithubPullRequestNativeMergeResultV1 = ReturnType<typeof GithubPullRequestNativeMergeResultV1Schema.parse>;

/**
 * One entry's state transition, answered with the re-observed entry.
 *
 * BOTH the pull-request and the issue transitions declare this union. Closing a
 * pull request and closing an issue are the same claim about two different
 * entities, and a second kind-shaped copy of these four arms would be a second
 * vocabulary a surface must learn for one fact — which would drift the first time
 * an arm was added to either. The name stays pull-request-flavoured only because
 * `src/ui/detail/mutations.ts` already imports it under that name.
 */
export const GithubPullRequestStateResultV1Schema = defineProtocolUnion([
  AppliedArmSchema,
  defineRefusedArm(defineProtocolLiteral('state_changed')),
  UncertainArmSchema,
  FailedArmSchema,
]);
export type GithubPullRequestStateResultV1 =
  ReturnType<typeof GithubPullRequestStateResultV1Schema.parse>;

/** Native remote drafts already have GitHub identity; no local publication plan is created. */
export const GithubPullRequestReviewMutationResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ ...appliedFields, observation: TriageSourceObservationV1Schema.optional(),
    review: defineProtocolObject({ id: defineProtocolString({ minLength: 1 }), state: defineProtocolString({ minLength: 1 }),
      body: defineProtocolString().optional() }, { policy: 'closed' }),
  }, { policy: 'closed' }),
  defineRefusedArm(defineProtocolUnion([defineProtocolLiteral('head_advanced'), defineProtocolLiteral('state_changed')])),
  UncertainArmSchema, FailedArmSchema,
]);
export type GithubPullRequestReviewMutationResultV1 = ReturnType<typeof GithubPullRequestReviewMutationResultV1Schema.parse>;

/**
 * Draft → ready refuses for the same two reasons a head-pinned transition can:
 * the head the user acted on moved, or the pull request is no longer in a state
 * this transition applies to.
 */
function defineMarkReadyResult<TFields extends ResultFields>(fields: TFields) {
  return defineProtocolUnion([
  defineProtocolObject({ ...fields, ...appliedFields }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...refusedFields(defineProtocolUnion([
    defineProtocolLiteral('head_advanced'),
    defineProtocolLiteral('state_changed'),
  ])) }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...uncertainFields }, { policy: 'closed' }),
  defineProtocolObject({ ...fields, ...failedFields }, { policy: 'closed' }),
]);
}
export const GithubPullRequestMarkReadyResultV1Schema = defineMarkReadyResult({});
export const GithubPullRequestMarkReadyActionResultV1Schema = defineMarkReadyResult({ outcome: TriageSourceOperationOutcomeV1Schema });
export type GithubPullRequestMarkReadyActionResultV1 = ReturnType<typeof GithubPullRequestMarkReadyActionResultV1Schema.parse>;
export type GithubPullRequestMarkReadyResultV1 =
  ReturnType<typeof GithubPullRequestMarkReadyResultV1Schema.parse>;

/**
 * A pre-dispatch refusal is separate from a claimed publication. Once the
 * generic Reviews owner has allocated correlations, the provider returns its
 * exact-cardinality canonical result and the freshest target observation it
 * could read. This preserves partial marker evidence instead of flattening a
 * many-comment publication into one coarse success flag.
 */
export const GithubPullRequestReviewPublicationResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('settled'),
    publication: ReviewCommentPublicationResultV1ProtocolSchema,
    observation: TriageSourceObservationV1Schema.optional(),
    failure: TriageSourceFailureV1Schema.optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('rejected'),
    reason: defineProtocolUnion([
      defineProtocolLiteral('invalid_input'),
      defineProtocolLiteral('admission_failed'),
      defineProtocolLiteral('base_advanced'),
      defineProtocolLiteral('head_advanced'),
      defineProtocolLiteral('dispatch_claim_failed'),
      defineProtocolLiteral('unsupported_anchor'),
      defineProtocolLiteral('state_changed'),
      defineProtocolLiteral('provider_rejected'),
    ]),
    observation: TriageSourceObservationV1Schema.optional(),
    failure: TriageSourceFailureV1Schema.optional(),
  }, { policy: 'closed' }),
]);
export type GithubPullRequestReviewPublicationResultV1 =
  ReturnType<typeof GithubPullRequestReviewPublicationResultV1Schema.parse>;
export const GithubPullRequestReviewCommentCreateResultV1Schema =
  GithubPullRequestReviewPublicationResultV1Schema;
export const GithubPullRequestThreadReplyResultV1Schema =
  GithubPullRequestReviewPublicationResultV1Schema;
export const GithubIssueCommentResultV1Schema = GithubPullRequestReviewPublicationResultV1Schema;

/**
 * `pending` exists for exactly one provider fact: GitHub answers a branch update
 * with `202 Accepted`, which states that it took the request — not that the
 * branch moved. The confirming read may still observe the old head, and calling
 * that `applied` would tell the user their branch was updated when the update is
 * queued. It is also not `uncertain`: nothing here is unknown, the request was
 * accepted and the effect has simply not landed yet.
 *
 * The arm carries the re-observed entity so the surface renders the head GitHub
 * currently has, and this source neither polls on its own timer nor issues a
 * second PUT.
 */
const AcceptedPendingArmSchema = defineProtocolObject({
  kind: defineProtocolLiteral('pending'),
  observation: TriageSourceObservationV1Schema,
}, { policy: 'closed' });

export const GithubPullRequestUpdateBranchResultV1Schema = defineProtocolUnion([
  AppliedArmSchema,
  AcceptedPendingArmSchema,
  defineRefusedArm(defineProtocolUnion([
    defineProtocolLiteral('head_advanced'),
    defineProtocolLiteral('state_changed'),
  ])),
  UncertainArmSchema,
  FailedArmSchema,
]);
export type GithubPullRequestUpdateBranchResultV1 =
  ReturnType<typeof GithubPullRequestUpdateBranchResultV1Schema.parse>;

/**
 * The reviewer set as GITHUB currently reports it, which is what this write's
 * re-observation is: a pull-request snapshot would not say who is now requested.
 *
 * Observed names are unpatterned. GitHub owns its own login and slug
 * vocabulary, and refusing to report a name it actually returned would turn a
 * successful write into an unreadable result.
 */
const ObservedReviewerNameSchema = defineProtocolString({ minLength: 1 });
const RequestedReviewersSchema = defineProtocolObject({
  users: defineProtocolArray(ObservedReviewerNameSchema),
  teams: defineProtocolArray(ObservedReviewerNameSchema),
}, { policy: 'closed' });
export type GithubRequestedReviewersV1 = ReturnType<typeof RequestedReviewersSchema.parse>;

/**
 * Both reviewer deltas answer with the same union, because they answer the same
 * question — who is requested NOW — and a second, direction-shaped result would
 * be a second vocabulary a surface has to learn for one fact.
 *
 * Neither has a refusal vocabulary, and that absence is the point: a vocabulary
 * arm no path can reach is a claim the surface would have to render and this
 * source could never produce. There is no head to compare and no state this
 * source decides for GitHub — a pull request GitHub will not accept a reviewer
 * change for answers with its own classified failure.
 *
 * `alreadySatisfied` is reachable and load-bearing in both directions. Adding a
 * reviewer who is already pending is not free — GitHub re-notifies them — and
 * withdrawing one who is not requested is a write with no effect to confirm. The
 * preflight read is what keeps the addition at-most-once.
 */
export const GithubPullRequestReviewersResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('applied'),
    effect: defineProtocolUnion([
      defineProtocolLiteral('changed'),
      defineProtocolLiteral('alreadySatisfied'),
    ]),
    requestedReviewers: RequestedReviewersSchema,
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('uncertain'),
    requestedReviewers: RequestedReviewersSchema.optional(),
    failure: TriageSourceFailureV1Schema.optional(),
  }, { policy: 'closed' }),
  FailedArmSchema,
]);
export type GithubPullRequestReviewersResultV1 =
  ReturnType<typeof GithubPullRequestReviewersResultV1Schema.parse>;

/* ------------------------------------------------------------- issue writes */

/**
 * GitHub's own `state_reason` vocabulary for closing an issue.
 *
 * It is REQUIRED and never defaulted. GitHub distinguishes "this is done" from
 * "this will not be done" and shows the difference to everyone watching, so
 * silently picking `completed` for a person who meant `not_planned` publishes a
 * claim they did not make.
 */
export const GithubIssueCloseReasonV1Schema = defineProtocolUnion([
  defineProtocolLiteral('completed'),
  defineProtocolLiteral('not_planned'),
  defineProtocolLiteral('duplicate'),
]);
export type GithubIssueCloseReasonV1 = ReturnType<typeof GithubIssueCloseReasonV1Schema.parse>;

export const GithubIssueCloseInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  stateReason: GithubIssueCloseReasonV1Schema,
}, { policy: 'closed' });
export type GithubIssueCloseInputV1 = ReturnType<typeof GithubIssueCloseInputV1Schema.parse>;

/**
 * Reopening carries no reason: GitHub sets `state_reason` to `reopened` itself,
 * and there is no second thing a person could mean by it.
 */
export const GithubIssueReopenInputV1Schema = defineProtocolObject(
  { ...mutationTargetShape },
  { policy: 'closed' },
);
export type GithubIssueReopenInputV1 = ReturnType<typeof GithubIssueReopenInputV1Schema.parse>;

/**
 * A GitHub user login, as the CALLER supplies it. GitHub's own limit on one
 * assignee request is ten, and it is stated here rather than discovered as a
 * provider rejection after the request left.
 */
const AssigneeNamesInputSchema = defineProtocolUniqueArray(GithubLoginInputSchema, {
  minItems: 1,
  maxItems: 10,
});

/**
 * A label NAME as GitHub stores it: free text, not a slug. GitHub's 50-character
 * provider limit is measured in Unicode code points by the shared Protocol
 * string owner, so multi-byte emoji are not rejected as if characters were
 * bytes. It reaches GitHub as one encoded path segment or as a JSON body value,
 * never as raw path text.
 */
const LabelNameInputSchema = defineProtocolString({ minLength: 1, maxLength: 50 });
const LabelNamesInputSchema = defineProtocolUniqueArray(LabelNameInputSchema, { minItems: 1 });

/**
 * The four issue deltas, each with its own strict input and its own Action id.
 *
 * No schema admits `desiredAssignees`, `desiredLabels`, `desired`, `set`, an
 * empty delta, or an add/remove operation discriminant. A desired full set is
 * remove-all authority a person did not grant: it would silently drop the
 * assignee or label a colleague added between our read and our write.
 */
export const GithubIssueAssigneeAddInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  usernames: AssigneeNamesInputSchema,
}, { policy: 'closed' });
export type GithubIssueAssigneeAddInputV1 =
  ReturnType<typeof GithubIssueAssigneeAddInputV1Schema.parse>;

export const GithubIssueAssigneeRemoveInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  usernames: AssigneeNamesInputSchema,
}, { policy: 'closed' });
export type GithubIssueAssigneeRemoveInputV1 =
  ReturnType<typeof GithubIssueAssigneeRemoveInputV1Schema.parse>;

export const GithubIssueLabelAddInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  labels: LabelNamesInputSchema,
}, { policy: 'closed' });
export type GithubIssueLabelAddInputV1 =
  ReturnType<typeof GithubIssueLabelAddInputV1Schema.parse>;

/**
 * Exactly ONE label, because GitHub's native single-label delete is
 * `DELETE .../labels/{name}` and nothing else removes one label. The alternative
 * endpoints — `PUT .../labels` and `DELETE .../labels` — replace or clear the
 * whole set, which is authority this Action does not have.
 */
export const GithubIssueLabelRemoveInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  label: LabelNameInputSchema,
}, { policy: 'closed' });
export type GithubIssueLabelRemoveInputV1 =
  ReturnType<typeof GithubIssueLabelRemoveInputV1Schema.parse>;

/**
 * Every issue delta answers with the re-observed issue and has no refusal
 * vocabulary: there is no head to compare and no state this source decides for
 * GitHub. `alreadySatisfied` states that the exact named delta already held, so
 * no request was sent at all.
 *
 * Confirmation checks ONLY the named members. It never requires the observed set
 * to equal anything, because a colleague's unrelated addition or removal between
 * our write and our read is not a failure of this Action.
 */
export const GithubIssueDeltaResultV1Schema = defineProtocolUnion([
  AppliedArmSchema,
  UncertainArmSchema,
  FailedArmSchema,
]);
export type GithubIssueDeltaResultV1 =
  ReturnType<typeof GithubIssueDeltaResultV1Schema.parse>;

/* ------------------------------------------------- review thread resolution */

/**
 * A GitHub GraphQL node id, exactly as the read that produced it published it.
 *
 * It is OPAQUE: never parsed, never composed from a number, and never re-cased.
 * GitHub has already changed its global-id format and explicitly requires
 * consumers to treat it as opaque, so this source enforces only the semantic
 * fact it owns: a non-empty string received rather than invented.
 */
const NodeIdSchema = defineProtocolString({ minLength: 1 });

const GithubBooleanSchema = defineProtocolUnion([
  defineProtocolLiteral(true),
  defineProtocolLiteral(false),
]);

/**
 * Resolve or reopen ONE line-anchored review thread.
 *
 * `resolved` is the state the caller wants the thread to hold, not a verb, and
 * that is what makes this one idempotent Action rather than two: a second call
 * converges on the same state instead of creating a second object, and the
 * confirming read answers the same question in both directions. Both directions
 * are declared because both are real — a thread resolved by mistake has to be
 * reopenable, and an Action that could only resolve would make the mistake
 * permanent from here.
 *
 * There is no head pin. A thread is anchored to a comment, not to a commit, so
 * pinning the head would add a failure mode protecting no invariant: a push
 * between the read and the write changes nothing about which conversation this
 * is.
 *
 * `threadId` is global. It names a thread anywhere the rebound account can
 * reach, which is why the Action's own read proves the thread belongs to the
 * admitted entry BEFORE it writes, and refuses rather than guesses when it does
 * not.
 */
export const GithubPullRequestThreadResolutionInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  threadId: NodeIdSchema,
  resolved: GithubBooleanSchema,
}, { policy: 'closed' });
export type GithubPullRequestThreadResolutionInputV1 =
  ReturnType<typeof GithubPullRequestThreadResolutionInputV1Schema.parse>;

/**
 * The thread as GITHUB currently reports it, which is what this write's
 * re-observation is: an entry snapshot would not say whether this conversation
 * is resolved.
 */
const ObservedReviewThreadSchema = defineProtocolObject({
  id: NodeIdSchema,
  isResolved: GithubBooleanSchema,
}, { policy: 'closed' });
export type GithubObservedReviewThreadV1 = ReturnType<typeof ObservedReviewThreadSchema.parse>;

/**
 * Resolution answers with the re-observed THREAD and has no refusal vocabulary.
 *
 * There is no head to compare and no state this source decides for GitHub. A
 * thread this Action must not touch — absent, not a review thread, or on another
 * entry — is a stated failure rather than a refusal, because a refusal exists to
 * hand back the entity the user should re-decide against, and there is no such
 * entity when the request named the wrong one.
 *
 * `alreadySatisfied` is reachable and load-bearing: it states that the thread
 * already held the requested state, so no mutation was sent at all.
 */
export const GithubPullRequestThreadResolutionResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('applied'),
    effect: defineProtocolUnion([
      defineProtocolLiteral('changed'),
      defineProtocolLiteral('alreadySatisfied'),
    ]),
    thread: ObservedReviewThreadSchema,
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('uncertain'),
    thread: ObservedReviewThreadSchema.optional(),
    failure: TriageSourceFailureV1Schema.optional(),
  }, { policy: 'closed' }),
  FailedArmSchema,
]);
export type GithubPullRequestThreadResolutionResultV1 =
  ReturnType<typeof GithubPullRequestThreadResolutionResultV1Schema.parse>;

/**
 * Edit the body of ONE existing comment: a conversation comment on an issue or
 * pull request, a line review comment, or a review's summary.
 *
 * GitHub is the permission owner (its per-comment `viewerCanUpdate`), so nothing
 * here decides who may edit. The id is a GLOBAL node id, which is why the
 * Action's read proves the comment belongs to the admitted entry and is the
 * named kind BEFORE it writes. The body replaces the whole text, as GitHub's own
 * editor does; GitHub keeps the earlier text in the comment's edit history.
 */
const conversationCommentKinds = [
  defineProtocolLiteral('issue-comment'),
  defineProtocolLiteral('review-comment'),
] as const;
const GithubCommentDeleteTargetKindV1Schema = defineProtocolUnion(conversationCommentKinds);
export type GithubCommentDeleteTargetKindV1 = ReturnType<typeof GithubCommentDeleteTargetKindV1Schema.parse>;
export const GithubCommentEditTargetKindV1Schema = defineProtocolUnion([
  ...conversationCommentKinds,
  defineProtocolLiteral('review'),
]);
export type GithubCommentEditTargetKindV1 = ReturnType<typeof GithubCommentEditTargetKindV1Schema.parse>;

export const GithubCommentEditInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  target: defineProtocolObject({
    kind: GithubCommentEditTargetKindV1Schema,
    id: NodeIdSchema,
  }, { policy: 'closed' }),
  body: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export type GithubCommentEditInputV1 = ReturnType<typeof GithubCommentEditInputV1Schema.parse>;

/** The comment as GitHub's update answered it; there is no alreadySatisfied arm, an edit always writes. */
export const GithubCommentEditResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('applied'),
    effect: defineProtocolLiteral('changed'),
    comment: defineProtocolObject({
      id: NodeIdSchema,
      body: defineProtocolString(),
    }, { policy: 'closed' }),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('uncertain'),
    failure: TriageSourceFailureV1Schema.optional(),
  }, { policy: 'closed' }),
  FailedArmSchema,
]);
export type GithubCommentEditResultV1 = ReturnType<typeof GithubCommentEditResultV1Schema.parse>;

export const GithubCommentDeleteInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  target: defineProtocolObject({ kind: GithubCommentDeleteTargetKindV1Schema, id: NodeIdSchema }, { policy: 'closed' }),
}, { policy: 'closed' });
export type GithubCommentDeleteInputV1 = ReturnType<typeof GithubCommentDeleteInputV1Schema.parse>;

export const GithubCommentDeleteResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: appliedFields.kind, effect: appliedFields.effect }, { policy: 'closed' }),
  defineProtocolObject({ kind: uncertainFields.kind, failure: uncertainFields.failure }, { policy: 'closed' }),
  FailedArmSchema,
]);
export type GithubCommentDeleteResultV1 = ReturnType<typeof GithubCommentDeleteResultV1Schema.parse>;

/**
 * Post ONE new conversation comment on the admitted issue or pull request, as
 * GitHub's own comment box does. The entry is the admitted one; the Action's read
 * pins its repository id and kind before it posts. A lost response is
 * `uncertain`, never re-posted. With `threadId` it answers that review
 * conversation of the admitted pull request instead of ending the main one.
 */
const CommentBodySchema = defineProtocolString({ minLength: 1 });
export const GithubCommentCreateInputV1Schema = defineProtocolObject({
  ...mutationTargetShape,
  body: CommentBodySchema,
  threadId: NodeIdSchema.optional(),
}, { policy: 'closed' });
export type GithubCommentCreateInputV1 = ReturnType<typeof GithubCommentCreateInputV1Schema.parse>;

/** The posted comment as GitHub answered it, enough to show it in place until the next read. */
export const GithubCommentCreateResultV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('applied'),
    effect: defineProtocolLiteral('changed'),
    comment: defineProtocolObject({
      id: NodeIdSchema,
      body: defineProtocolString(),
      author: defineProtocolString({ minLength: 1 }).optional(),
      createdAtMs: defineProtocolNumber({ integer: true }).optional(),
      url: defineProtocolString({ minLength: 1 }).optional(),
      deletable: defineProtocolLiteral(true).optional(),
    }, { policy: 'closed' }),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('uncertain'),
    failure: TriageSourceFailureV1Schema.optional(),
  }, { policy: 'closed' }),
  FailedArmSchema,
]);
export type GithubCommentCreateResultV1 = ReturnType<typeof GithubCommentCreateResultV1Schema.parse>;

const checkPublicationTargetShape = {
  ...mutationTargetShape,
  instance: TriageConfiguredSourceConnectedAccountInstanceV1Schema,
  expectedHeadSha: RevisionSchema,
};
const checkStatusFactShape = {
  context: defineProtocolString({ minLength: 1 }),
  state: defineProtocolUnion([
    defineProtocolLiteral('success'), defineProtocolLiteral('failure'),
    defineProtocolLiteral('error'), defineProtocolLiteral('pending'),
  ]),
  description: defineProtocolUnion([defineProtocolString(), defineProtocolLiteral(null)]),
  targetUrl: previewPublicationShape.targetUrl,
};
const checkCommentFactShape = {
  mark: defineProtocolString({ minLength: 1 }),
  body: CommentBodySchema,
  commentId: NodeIdSchema.optional(),
  mode: defineProtocolLiteral('update_only').optional(),
  /** Shown under the text. An empty set removes pictures; omission preserves them on a same-text retry. */
  pictures: defineProtocolArray(defineProtocolObject({
    title: defineProtocolString({ minLength: 1 }),
    jpegBase64: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' })).optional(),
};
export const GithubCheckStatusInputV1Schema = defineProtocolObject({
  ...checkPublicationTargetShape, ...checkStatusFactShape,
  /** A terminal report may only replace the pending status for the same Run URL. */
  onlyIfPending: defineProtocolLiteral(true).optional(),
  comment: defineProtocolObject(checkCommentFactShape, { policy: 'closed' }).optional(),
}, { policy: 'closed' });
export type GithubCheckStatusInputV1 = ReturnType<typeof GithubCheckStatusInputV1Schema.parse>;

export const GithubCheckCommentInputV1Schema = defineProtocolObject({
  ...checkPublicationTargetShape,
  ...checkCommentFactShape,
}, { policy: 'closed' });
export type GithubCheckCommentInputV1 = ReturnType<typeof GithubCheckCommentInputV1Schema.parse>;

const CheckPublicationRefusedArmSchema = defineProtocolObject({
  kind: defineProtocolLiteral('refused'),
  reason: defineProtocolUnion([defineProtocolLiteral('head_advanced'), defineProtocolLiteral('state_changed')]),
}, { policy: 'closed' });

const GithubCheckStatusOutcomeV1Schema = defineProtocolUnion([
  defineProtocolObject({
    kind: defineProtocolLiteral('applied'),
    publication: defineProtocolObject({
      ...checkStatusFactShape, expectedHeadSha: RevisionSchema, providerStatusId: NodeIdSchema,
    }, { policy: 'closed' }),
  }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('absent') }, { policy: 'closed' }),
  CheckPublicationRefusedArmSchema, UncertainArmSchema, FailedArmSchema,
]);
export type GithubCheckStatusOutcomeV1 = ReturnType<typeof GithubCheckStatusOutcomeV1Schema.parse>;

export const GithubCheckCommentResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: appliedFields.kind, effect: appliedFields.effect, commentId: NodeIdSchema,
    /** Why the comment stands without some of its pictures. */
    pictureFailure: TriageSourceFailureV1Schema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('absent') }, { policy: 'closed' }),
  CheckPublicationRefusedArmSchema, UncertainArmSchema, FailedArmSchema,
]);
export type GithubCheckCommentResultV1 = ReturnType<typeof GithubCheckCommentResultV1Schema.parse>;

export const GithubCheckStatusResultV1Schema = defineProtocolUnion([
  GithubCheckStatusOutcomeV1Schema,
  defineProtocolObject({
    kind: defineProtocolLiteral('combined'),
    status: GithubCheckStatusOutcomeV1Schema,
    comment: GithubCheckCommentResultV1Schema,
  }, { policy: 'closed' }),
]);
export type GithubCheckStatusResultV1 = ReturnType<typeof GithubCheckStatusResultV1Schema.parse>;
