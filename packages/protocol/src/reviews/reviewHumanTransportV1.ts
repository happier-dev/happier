import { getActionSpec } from '../actions/actionSpecs.js';
import { REVIEW_HUMAN_ACTION_IDS_V1, type ReviewHumanActionIdV1 } from '../actions/actionIdsReviewHumanV1.js';
import { bindHomeDomainHttpRequestV1 } from '../actions/homeDomainHttpBinding.js';
import type { StoredJsonContentEnvelope } from '../storage/storedJsonContentEnvelope.js';
import { readActionErrorCodeV1 } from '../actions/actionErrorClassV1.js';
import {
  ReviewHumanGetInputV1Schema, ReviewHumanStateV1Schema, ReviewReviewersSetInputV1Schema,
  ReviewVerdictActionInputV1Schema, ReviewVerdictSubmitInputV1Schema,
  openReviewVerdictContentV1, prepareReviewVerdictTransportInputV1,
  type ReviewHumanActionStateV1, type ReviewHumanStateV1, type ReviewVerdictLockedBodyV1,
} from './reviewHumanV1.js';

export type ReviewHumanResourceV1 = Readonly<{
  mode: 'plain' | 'e2ee';
  seal: (value: unknown) => Promise<StoredJsonContentEnvelope>;
  open: (content: StoredJsonContentEnvelope) => Promise<unknown>;
}>;

const VERDICT_KEY_UNAVAILABLE = 'encryption_material_unavailable';

/** For a host that holds no key for the Review. An opener that has one throws its own error. */
export function reviewVerdictKeyUnavailableError(): Error {
  return Object.assign(new Error(VERDICT_KEY_UNAVAILABLE), { code: VERDICT_KEY_UNAVAILABLE });
}

/** The cause shown beside a saved change. Without `resource`, the Review Artifact itself was not read. */
function readLockedBody(error: unknown, content: StoredJsonContentEnvelope,
  resource: ReviewHumanResourceV1 | undefined): ReviewVerdictLockedBodyV1 {
  const errorCode = readActionErrorCodeV1(error);
  if (errorCode === VERDICT_KEY_UNAVAILABLE || (!resource && errorCode === 'artifact_encryption_material_unavailable')) {
    return { status: 'locked', reason: VERDICT_KEY_UNAVAILABLE };
  }
  if (errorCode === 'review_verdict_content_mismatch') return { status: 'locked', reason: 'content_binding_mismatch' };
  if (resource && (content.t === 'encrypted' ? 'e2ee' : 'plain') !== resource.mode) {
    return { status: 'locked', reason: 'encryption_mode_mismatch' };
  }
  return { status: 'locked', reason: 'content_unreadable', ...(errorCode ? { errorCode } : {}) };
}

/**
 * Open retained prose through the admitted Artifact codec, preserving every verdict's identity binding.
 * After a saved change (`saved`), no read problem may replace the result: it stays beside its verdict.
 */
export async function openReviewHumanStateV1(state: ReviewHumanStateV1,
  resolveResource: (reviewId: string) => Promise<ReviewHumanResourceV1>,
  options: Readonly<{ saved?: boolean }> = {}): Promise<ReviewHumanActionStateV1> {
  let resource: Promise<ReviewHumanResourceV1> | undefined;
  const readResource = () => resource ??= resolveResource(state.reviewId);
  const verdicts = await Promise.all(state.verdicts.map(async row => {
    const { content, ...verdict } = row;
    if (!content) return verdict;
    let opener: ReviewHumanResourceV1 | undefined;
    try {
      const opened = await openReviewVerdictContentV1({ content,
        expected: { reviewId: state.reviewId, roundOrdinal: row.roundOrdinal, accountId: row.accountId, revision: row.revision },
        open: async value => (opener = await readResource()).open(value) });
      return { ...verdict, body: opened.body };
    } catch (error) {
      if (!options.saved && readActionErrorCodeV1(error) !== VERDICT_KEY_UNAVAILABLE) throw error;
      return { ...verdict, bodyState: readLockedBody(error, content, opener) };
    }
  }));
  return { ...state, verdicts };
}

/** Domain adapter beneath the Action front door; the server remains the admission authority. */
export function createReviewHumanActionExecutorV1(context: Readonly<{
  accountId: string;
  request: (method: string, path: string, body?: unknown) => Promise<unknown>;
  resolveResource: (reviewId: string) => Promise<ReviewHumanResourceV1>;
  /** Locally opened in this Account. The Home still checks the bound revision on submit. */
  openedState?: ReviewHumanStateV1;
}>): (actionId: ReviewHumanActionIdV1, input: unknown) => Promise<ReviewHumanActionStateV1> {
  return async (actionId, input) => {
    // Capture the Artifact codec lazily, once for both authoring and opening all returned history.
    let resource: Promise<ReviewHumanResourceV1> | undefined;
    const parsed = getActionSpec(actionId).inputSchema.parse(input);
    const { reviewId } = ReviewHumanGetInputV1Schema.parse({ reviewId: parsed.reviewId });
    const readResource = () => resource ??= context.resolveResource(reviewId);
    const send = async (id: ReviewHumanActionIdV1, value: unknown, wireVerdict = false) => {
      const spec = getActionSpec(id);
      const request = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!,
        inputSchema: wireVerdict ? ReviewVerdictSubmitInputV1Schema : spec.inputSchema, input: value });
      return ReviewHumanStateV1Schema.parse(await context.request(request.method, request.path, request.body));
    };
    let state;
    if (actionId === REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict) {
      const verdict = ReviewVerdictActionInputV1Schema.parse(input);
      const { body, ...withoutBody } = verdict;
      const opened = context.openedState;
      const openedRound = opened?.reviewId === reviewId && opened.roundOrdinal === verdict.roundOrdinal ? opened : undefined;
      // An opened form binds every verdict to its original revision, including prose-free submissions.
      const transport = body === undefined && !openedRound ? withoutBody
        : await prepareReviewVerdictTransportInputV1(verdict, { accountId: context.accountId,
          state: openedRound ?? await send(REVIEW_HUMAN_ACTION_IDS_V1.get, { reviewId }),
          seal: async value => (await readResource()).seal(value) });
      state = await send(actionId, transport, true);
    } else {
      state = await send(actionId, actionId === REVIEW_HUMAN_ACTION_IDS_V1.setReviewers
        ? ReviewReviewersSetInputV1Schema.parse(input) : { reviewId });
    }
    return openReviewHumanStateV1(state, readResource, { saved: actionId !== REVIEW_HUMAN_ACTION_IDS_V1.get });
  };
}
