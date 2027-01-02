import { projectSessionAllowedBatchOutcome, sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { ReviewCommentActionInputSchemasV1, ReviewCommentActionOutputSchemasV1, type ReviewCommentActionIdV1 } from '../../reviews/comments/actions.js';
import { RPC_METHODS } from '../../rpc/methods.js';


const REVIEW_COMMENT_ACTION_PRESENTATION: Readonly<Record<ReviewCommentActionIdV1, Readonly<{ title: string; titleKey?: string }>>> = Object.freeze({
  'reviews.comments.create': { title: 'Create review comment' },
  'reviews.comments.list': { title: 'List review comments' },
  'reviews.comments.get': { title: 'Get review comment' },
  'reviews.comments.transition': { title: 'Change review comment status' },
  'reviews.comments.edit': { title: 'Edit review comment', titleKey: 'files.reviewComments.durable.editPromptTitle' },
  'reviews.comments.reply': { title: 'Reply to review comment', titleKey: 'files.reviewComments.durable.replyPromptTitle' },
  'reviews.comments.redact': { title: 'Redact review comment' },
  'reviews.comments.setDisposition': { title: 'Set review comment disposition' },
  'reviews.comments.attachEvidence': { title: 'Attach review comment evidence' },
  'reviews.comments.bulkTransition': { title: 'Change status of review comments' },
  'reviews.comments.claimPublicationDispatch': { title: 'Claim review comment publication dispatch' },
});

export const REVIEW_COMMENT_ACTION_SDK_METHODS: Readonly<Record<ReviewCommentActionIdV1, string>> = Object.freeze({
  'reviews.comments.create': 'reviews.comments.create',
  'reviews.comments.list': 'reviews.comments.list',
  'reviews.comments.get': 'reviews.comments.get',
  'reviews.comments.transition': 'reviews.comments.transition',
  'reviews.comments.edit': 'reviews.comments.edit',
  'reviews.comments.reply': 'reviews.comments.reply',
  'reviews.comments.redact': 'reviews.comments.redact',
  'reviews.comments.setDisposition': 'reviews.comments.setDisposition',
  'reviews.comments.attachEvidence': 'reviews.comments.attachEvidence',
  'reviews.comments.bulkTransition': 'reviews.comments.bulkTransition',
  'reviews.comments.claimPublicationDispatch': 'reviews.comments.claimPublicationDispatch',
});

export const REVIEW_COMMENT_ACTION_RPC_METHODS: Readonly<Record<ReviewCommentActionIdV1, string>> = Object.freeze({
  'reviews.comments.create': RPC_METHODS.REVIEW_COMMENTS_CREATE,
  'reviews.comments.list': RPC_METHODS.REVIEW_COMMENTS_LIST,
  'reviews.comments.get': RPC_METHODS.REVIEW_COMMENTS_GET,
  'reviews.comments.transition': RPC_METHODS.REVIEW_COMMENTS_TRANSITION,
  'reviews.comments.edit': RPC_METHODS.REVIEW_COMMENTS_EDIT,
  'reviews.comments.reply': RPC_METHODS.REVIEW_COMMENTS_REPLY,
  'reviews.comments.redact': RPC_METHODS.REVIEW_COMMENTS_REDACT,
  'reviews.comments.setDisposition': RPC_METHODS.REVIEW_COMMENTS_SET_DISPOSITION,
  'reviews.comments.attachEvidence': RPC_METHODS.REVIEW_COMMENTS_ATTACH_EVIDENCE,
  'reviews.comments.bulkTransition': RPC_METHODS.REVIEW_COMMENTS_BULK_TRANSITION,
  'reviews.comments.claimPublicationDispatch': RPC_METHODS.REVIEW_COMMENTS_CLAIM_PUBLICATION_DISPATCH,
});

/** What a person reads in Settings, approvals and the form. Agents read `description`. */
export const REVIEW_COMMENT_ACTION_SUMMARIES: Readonly<Record<ReviewCommentActionIdV1, string>> = Object.freeze({
  'reviews.comments.create': 'Add a comment to a review, on a line or on the whole change.',
  'reviews.comments.list': 'See the comments on a review.',
  'reviews.comments.get': 'Read one review comment and its replies.',
  'reviews.comments.transition': 'Move a review comment along, for example from proposed to open, or to resolved.',
  'reviews.comments.edit': 'Change the text of a review comment.',
  'reviews.comments.reply': 'Answer a review comment.',
  'reviews.comments.redact': 'Hide the text of a review comment that should not be shown, keeping its place in the review.',
  'reviews.comments.setDisposition': 'Record a reviewer suggestion with its reason, or save the disposition used by a Judge workflow.',
  'reviews.comments.attachEvidence': 'Add proof to a review comment, such as a failing test or a file reference.',
  'reviews.comments.bulkTransition': 'Move several review comments along in one step.',
  'reviews.comments.claimPublicationDispatch': 'Reserve review comments for posting to the pull request, so they are posted only once.',
});

const REVIEW_FINDING_OUTCOME_RULES = `Check a finding against the current code first. If it is wrong, use toState "dismissed" with a concrete reason. Use toState "resolved" only once the fix is in place and tested. If you committed that fix, give evidence [{"kind":"commit","sha":"<full commit sha>"}]. If you did not, give a short reason and no commit evidence; never name a commit that does not contain the fix. Take reviewId, projectId, workspace, expectedState and revision from the comment; a comment in a Review always needs its reviewId. If its revision changed, read it again and reconsider. Reuse a clientMutationId only to retry the same request, and never report a change as saved when it failed.`;

/** What an Agent needs beyond the summary to record a finding's outcome truthfully. */
const REVIEW_COMMENT_ACTION_AGENT_DESCRIPTIONS: Readonly<Partial<Record<ReviewCommentActionIdV1, string>>> = Object.freeze({
  'reviews.comments.transition': `${REVIEW_COMMENT_ACTION_SUMMARIES['reviews.comments.transition']} ${REVIEW_FINDING_OUTCOME_RULES}`,
  'reviews.comments.bulkTransition': `${REVIEW_COMMENT_ACTION_SUMMARIES['reviews.comments.bulkTransition']} Use it once for all findings you fixed together. ${REVIEW_FINDING_OUTCOME_RULES}`,
});

export const REVIEW_COMMENT_ACTION_VOICE_EXAMPLES = {
  'reviews.comments.create': '{"workspace":{"machineId":"machine-1","path":"/repo"},"anchor":{"kind":"file","filePath":"src/main.ts"},"snapshot":{"kind":"none","capturedAt":1},"body":"Check the failure path.","clientMutationId":"create-1"}',
  'reviews.comments.list': '{"workspace":{"machineId":"machine-1","path":"/repo"}}',
  'reviews.comments.get': '{"commentId":"comment-1"}',
  'reviews.comments.transition': '{"workspace":{"machineId":"machine-1","path":"/repo"},"commentId":"comment-1","expectedServerRevision":1,"expectedState":"open","toState":"resolved","reason":"The regression test passes.","clientMutationId":"transition-1"}',
  'reviews.comments.edit': '{"workspace":{"machineId":"machine-1","path":"/repo"},"commentId":"comment-1","expectedServerRevision":1,"expectedBodyVersion":1,"nextBody":"Check the cancellation path.","clientMutationId":"edit-1"}',
  'reviews.comments.reply': '{"workspace":{"machineId":"machine-1","path":"/repo"},"parentCommentId":"comment-1","expectedParentServerRevision":1,"body":"Added a regression test.","clientMutationId":"reply-1"}',
  'reviews.comments.redact': '{"workspace":{"machineId":"machine-1","path":"/repo"},"commentId":"comment-1","expectedServerRevision":1,"reason":"Contains private content.","clientMutationId":"redact-1"}',
  'reviews.comments.setDisposition': '{"reviewId":"review-1","commentId":"comment-1","expectedServerRevision":1,"disposition":"suggest_fix","reason":"An empty list reaches the unguarded access.","clientMutationId":"disposition-1"}',
  'reviews.comments.attachEvidence': '{"workspace":{"machineId":"machine-1","path":"/repo"},"commentId":"comment-1","expectedServerRevision":1,"evidence":[{"kind":"reasoning","message":"Cancellation leaves the destination unchanged."}],"clientMutationId":"evidence-1"}',
  'reviews.comments.bulkTransition': '{"workspace":{"machineId":"machine-1","path":"/repo"},"commentIds":["comment-1"],"expectedServerRevisions":{"comment-1":1},"expectedState":"open","toState":"resolved","reason":"The regression test passes.","clientMutationId":"bulk-1"}',
} as const satisfies Record<Exclude<ReviewCommentActionIdV1, 'reviews.comments.claimPublicationDispatch'>, string>;

/** Operands that name a comment. */
const REVIEW_COMMENT_REFERENCE_PATHS: ReadonlySet<string> = new Set(['commentId', 'parentCommentId', 'commentIds']);

export function createReviewCommentActionSpec(actionId: ReviewCommentActionIdV1): PreNormalizedActionSpec {
  const isRead = actionId === 'reviews.comments.list' || actionId === 'reviews.comments.get';
  // Everything else stays inside Happier and can be changed back, so nobody is asked first: not a person, their Agent
  // or an assistant they connected.
  const isDangerous = actionId === 'reviews.comments.redact' || actionId === 'reviews.comments.claimPublicationDispatch';
  const isPublicCommentAction = actionId !== 'reviews.comments.claimPublicationDispatch';
  return {
    // A publication handler awaits its claim correlations before
    // provider dispatch. Keep that nested plugin invocation on the existing
    // approval waiter instead of returning an approval Artifact as a claim.
    id: actionId, approval: { result: actionId === 'reviews.comments.claimPublicationDispatch' ? 'required' : 'none' },
    ...(actionId === 'reviews.comments.claimPublicationDispatch' ? { irreversible: true as const } : {}),
    executionPlacement: 'account',
    ...REVIEW_COMMENT_ACTION_PRESENTATION[actionId],
    description: REVIEW_COMMENT_ACTION_AGENT_DESCRIPTIONS[actionId] ?? REVIEW_COMMENT_ACTION_SUMMARIES[actionId],
    safety: isDangerous ? 'danger' : 'safe',
    placements: [],
    bindings: {
      rpcMethod: REVIEW_COMMENT_ACTION_RPC_METHODS[actionId],
      sdkMethod: REVIEW_COMMENT_ACTION_SDK_METHODS[actionId],
      ...(isPublicCommentAction ? {
        mcpToolName: actionId.replaceAll('.', '_'),
        voiceClientToolName: actionId.replaceAll('.', '_'),
      } : {}),
    },
    surfaces: {
      ui: true,
      voice: isPublicCommentAction,
      agent: isPublicCommentAction,
      mcp: isPublicCommentAction,
      cli: isPublicCommentAction,
      rpc: true,
    },
    ...(isPublicCommentAction ? { cli: { acceptsServerId: true, commands: [{
      path: actionId.split('.').map((segment) => segment.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)),
      visibility: 'canonical' as const,
    }] } } : {}),
    returnsContent: 'none',
    sideEffectClass: isRead ? 'read' : 'write', changesAccount: false,
    outputSchema: ReviewCommentActionOutputSchemasV1[actionId],
    ...(actionId === 'reviews.comments.bulkTransition' ? {
      sessionAllowedOutcome: sessionAllowedReceipt(ReviewCommentActionOutputSchemasV1['reviews.comments.bulkTransition'], receipt =>
        projectSessionAllowedBatchOutcome(receipt.updated.length, receipt.failed.length)),
    } : {}),
    inputSchema: ReviewCommentActionInputSchemasV1[actionId],
    inputHints: { description: REVIEW_COMMENT_ACTION_SUMMARIES[actionId], fields: actionId === 'reviews.comments.list'
      ? [{ path: 'allPages', title: 'Read all pages', widget: 'boolean' }] : [] },
    approvalPresentation: {
      // What the requester last saw, checked again on save.
      technicalInputPaths: ['expectedState', 'expectedBodyVersion'],
      referenceForField: (path, value) => REVIEW_COMMENT_REFERENCE_PATHS.has(path) && typeof value === 'string'
        ? { kind: 'reviewComment', id: value } : undefined,
    },
    ...(actionId === 'reviews.comments.claimPublicationDispatch' ? {} : {
      examples: { voice: { argsExample: REVIEW_COMMENT_ACTION_VOICE_EXAMPLES[actionId] } },
    }),
  };
}
