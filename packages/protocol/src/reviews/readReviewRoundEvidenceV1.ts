import { REVIEW_GET_ACTION_ID_V1 } from '../actions/actionIds.js';
import type { ActionExecuteResult } from '../actions/actionExecutionResult.js';
import { normalizeActionExecutorThrownError } from '../actions/executor/normalizeActionExecutorThrownError.js';
import type { ArtifactHttpReadV1 } from '../artifacts/artifactAccessV1.js';
import { ScmComparisonCaptureActionOutputSchema, type ScmComparisonCaptureActionInput } from '../scm/diffSummary.js';
import { openReviewArtifactV1, type ReviewArtifactV1, type ReviewRoundComparisonCaptureV1 } from './reviewArtifactV1.js';
import { ReviewGetResponseV1Schema, type ReviewComparisonSubjectV1, type ReviewRoundEvidenceAddressV1,
  type ReviewRoundEvidenceFactsV1 } from './reviewListV1.js';

type OpenedRound = ReviewArtifactV1['rounds'][number];
export type ReviewRoundEvidenceReadResultV1 = Readonly<{
  address: ReviewRoundEvidenceAddressV1;
  admitted: false;
  reason: string;
}> | Readonly<{
  address: ReviewRoundEvidenceAddressV1;
  admitted: true;
  record: Readonly<{ reviewId: string; rounds: readonly [OpenedRound] }>;
  facts: ReviewRoundEvidenceFactsV1;
  subject?: ReviewComparisonSubjectV1;
}>;

type Ports = Readonly<{
  get(action: typeof REVIEW_GET_ACTION_ID_V1, input: ReviewRoundEvidenceAddressV1 & { includeRoundEvidence: true }): Promise<ActionExecuteResult>;
  open(artifact: ArtifactHttpReadV1): Promise<Parameters<typeof openReviewArtifactV1>[0] | null>;
  capture(action: 'scm.diffSummary.capture', input: ScmComparisonCaptureActionInput,
    target: ReviewRoundComparisonCaptureV1['target']): Promise<ActionExecuteResult>;
  signal?: AbortSignal;
}>;

async function readCurrentSubject(capture: ReviewRoundComparisonCaptureV1, read: Ports['capture']): Promise<ReviewComparisonSubjectV1 | undefined> {
  const { comparisonId: _retained, ...input } = capture.input;
  // The head projection reads the live forge reference through the saved source Action.
  const projection = input.source.kind === 'pullRequest'
    ? { kind: 'pullRequestHead' } as const : { kind: 'index' } as const;
  const response = await read('scm.diffSummary.capture', { ...input, projection }, capture.target);
  const parsed = response.ok && ScmComparisonCaptureActionOutputSchema.safeParse(response.result);
  if (!parsed || !parsed.success || !parsed.data.success) return;
  if (projection.kind === 'pullRequestHead') {
    if (!('observation' in parsed.data) || !parsed.data.observation) return;
    const { locator, headOid } = parsed.data.observation;
    return { source: { kind: 'pullRequest', locator: { ...locator, headOid } } };
  }
  if (!('comparison' in parsed.data)) return;
  const { id, source } = parsed.data.comparison;
  return { comparisonId: id, source, local: { machineId: capture.target.machineId, cwd: input.cwd } };
}

/** The host binds both reads and the Artifact codec to the same requester. */
export async function readReviewRoundEvidenceV1(
  { reviewId, roundOrdinal }: ReviewRoundEvidenceAddressV1, ports: Ports,
): Promise<ReviewRoundEvidenceReadResultV1> {
  const address = { reviewId, roundOrdinal };
  const refuse = (reason: string): ReviewRoundEvidenceReadResultV1 => ({ address, admitted: false, reason });
  try {
    ports.signal?.throwIfAborted();
    const response = await ports.get(REVIEW_GET_ACTION_ID_V1, { ...address, includeRoundEvidence: true });
    if (!response.ok) return refuse(response.errorCode);
    const detail = ReviewGetResponseV1Schema.safeParse(response.result);
    if (!detail.success) return refuse('invalid_action_output');
    const { contentArtifact, roundFacts } = detail.data;
    if (detail.data.review.reviewId !== reviewId) return refuse('invalid_action_output');
    if (!roundFacts) return refuse('artifact_content_unavailable');
    if (roundFacts.roundOrdinal !== roundOrdinal) return refuse('invalid_action_output');
    if (contentArtifact?.id !== reviewId) return refuse('artifact_content_unavailable');
    const opened = await ports.open(contentArtifact);
    if (opened?.artifactId !== reviewId) return refuse('artifact_content_unavailable');
    const round = openReviewArtifactV1(opened).rounds.find(candidate => candidate.ordinal === roundOrdinal);
    if (!round) return refuse('review_round_not_admitted');
    const subject = round.comparisonCapture && await readCurrentSubject(round.comparisonCapture, ports.capture).catch(() => undefined);
    ports.signal?.throwIfAborted();
    return { address, admitted: true, record: { reviewId, rounds: [round] }, facts: roundFacts, ...(subject ? { subject } : {}) };
  } catch (error) {
    ports.signal?.throwIfAborted();
    return refuse(normalizeActionExecutorThrownError(error, 'review.get', 'artifact_content_unavailable').errorCode);
  }
}
