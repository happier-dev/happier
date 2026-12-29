import {
  findReviewTryItStepV1, ReviewTryItModelReportV1Schema, ReviewTryItModelStepRefV1Schema,
  type ReviewTryItActionV1, type ReviewTryItInputV1, type ReviewTryItRecordingV1,
  type ReviewTryItReportV1, type ReviewTryItStepRefV1, type ReviewTryItTargetV1,
} from '@happier-dev/protocol/reviews/reviewTryItV1';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { BrowserCheckOutcomeV1 } from '@happier-dev/protocol/browser/automation/v1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';

export type ReviewTryItViewFacts = Readonly<{
  viewport?: ReviewTryItTargetV1['viewport'];
  actions: readonly (ReviewTryItActionV1 & Readonly<{ check?: BrowserCheckOutcomeV1 }>)[];
  recordings: readonly Omit<ReviewTryItRecordingV1, 'targetId'>[];
}>;

export type ReadReviewTryItViewFacts = (view: Readonly<{
  browserSessionId: string; viewId: string;
}>) => Promise<ReviewTryItViewFacts>;

export async function collectReviewTryItViews(input: Readonly<{
  round: ReviewRoundBindingV1; reviewerId: string; sessionId: string; tryIt: ReviewTryItInputV1;
  read?: ReadReviewTryItViewFacts;
}>): Promise<ReadonlyMap<string, ReviewTryItViewFacts>> {
  const { read, round, reviewerId, sessionId, tryIt } = input;
  if (!read) return new Map();
  return new Map(await Promise.all(tryIt.targets.map(async ({ targetId }) => [
    targetId, await read({ browserSessionId: sessionId, viewId: reviewTryItViewIdV1(round, reviewerId, targetId) }),
  ] as const)));
}

/** Join the tester's claims to facts owned by the exact admitted Browser view. */
export function joinReviewTryItReport(input: Readonly<{
  round: ReviewRoundBindingV1; reviewerId: string; machineId: string;
  tryIt: ReviewTryItInputV1; answer: Readonly<Record<string, unknown>> | null;
  views: ReadonlyMap<string, ReviewTryItViewFacts>;
}>): Readonly<{ tryIt: ReviewTryItReportV1; evidence: ReadonlyMap<string, ReviewTryItStepRefV1> }> {
  const { round, reviewerId, machineId, tryIt, answer, views } = input;
  const model = ReviewTryItModelReportV1Schema.safeParse(answer?.tryIt);
  const targets = tryIt.targets.map(({ viewport: _requested, ...target }) => {
    const observed = views.get(target.targetId)?.viewport;
    return { ...target, machineId, ...(observed ? { viewport: observed } : {}) };
  });
  const recordings = targets.flatMap(({ targetId }) => views.get(targetId)?.recordings
    .map(recording => ({ ...recording, targetId })) ?? []);
  const notCovered = model.success ? redactTranscriptSecrets(model.data.notCovered) : ['The tester did not return a readable Try it report.'];
  const scenarios = model.success ? model.data.scenarios : [];
  const steps = scenarios.flatMap(({ scenarioId, steps }) => steps.flatMap(step => {
    if (!targets.some(target => target.targetId === step.targetId)) return [];
    const { requestIds, ...reported } = step;
    const visibleActions = views.get(step.targetId)?.actions ?? [];
    const actions: ReviewTryItActionV1[] = [];
    const missing: string[] = [];
    let check: BrowserCheckOutcomeV1 | undefined;
    for (const id of new Set(requestIds)) {
      const fact = visibleActions.find(action => action.requestId === id);
      if (!fact) {
        missing.push(id);
        continue;
      }
      const { check: observedCheck, ...action } = fact;
      actions.push(action);
      if (observedCheck) check = observedCheck;
    }
    const reason = [reported.reason, ...(missing.length ? [`Browser evidence unavailable for request IDs: ${missing.join(', ')}.`] : [])]
      .filter(Boolean).join(' ');
    const moments = recordings.filter(recording => recording.targetId === step.targetId)
      .flatMap(recording => recording.chapters.filter(chapter => actions.some(action => action.requestId === chapter.chapterId))
        .map(chapter => ({ recordingId: recording.recordingId, chapterId: chapter.chapterId })));
    return [{ ...redactTranscriptSecrets({ ...reported, ...(check ? { expected: check.expected, observed: check.observed } : {}),
      ...(reason ? { reason } : {}) }),
      scenarioId, stepId: step.stepId, targetId: step.targetId, row: step.row,
      occurrence: step.occurrence ?? 1, attempt: step.attempt ?? 1,
      verdict: check ? (check.met ? 'passed' as const : 'failed' as const) : step.verdict, actions, moments }];
  }));
  const report: ReviewTryItReportV1 = { v: 1, targets, recordings, notCovered, steps,
    scenarios: scenarios.filter(scenario => steps.some(step => step.scenarioId === scenario.scenarioId))
      .map(({ scenarioId, title }) => ({ scenarioId, title: redactTranscriptSecrets(title) })) };
  const evidence = new Map<string, ReviewTryItStepRefV1>();
  const findings = Array.isArray(answer?.findings) ? answer.findings : [];
  for (const value of findings) {
    const finding = readRecord(value);
    if (typeof finding.id !== 'string') continue;
    const parsed = ReviewTryItModelStepRefV1Schema.safeParse(finding.tryItStep);
    if (!parsed.success) continue;
    const address = { ...parsed.data, occurrence: parsed.data.occurrence ?? 1, attempt: parsed.data.attempt ?? 1 };
    if (findReviewTryItStepV1(report, address)) evidence.set(finding.id, { ...round, reviewerId, ...address });
  }
  return { tryIt: report, evidence };
}
