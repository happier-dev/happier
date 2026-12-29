import {
  normalizeReviewTryItStepAddressV1, reviewTryItStepAddressKeyV1, ReviewTryItModelReportV1Schema, ReviewTryItModelStepRefV1Schema,
  type ReviewTryItActionV1, type ReviewTryItInputV1, type ReviewTryItRecordingV1,
  type ReviewTryItReportV1, type ReviewTryItStepRefV1, type ReviewTryItStepResultV1, type ReviewTryItTargetV1,
} from '@happier-dev/protocol/reviews/reviewTryItV1';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { BrowserAutomationReviewCheck } from '../browser/automation/actions';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';

export type ReviewTryItViewFacts = Readonly<{
  viewport?: ReviewTryItTargetV1['viewport'];
  actions: readonly (ReviewTryItActionV1 & Readonly<{
    check?: BrowserAutomationReviewCheck;
    timelineEntryId?: string;
    ambiguousRequestId?: true;
    onCurrentNavigation?: true;
  }>)[];
  recordings: readonly Omit<ReviewTryItRecordingV1, 'targetId'>[];
}>;

export type ReadReviewTryItViewFacts = (view: Readonly<{
  browserSessionId: string; viewId: string;
}>) => Promise<ReviewTryItViewFacts>;

export async function collectReviewTryItViews(input: Readonly<{
  round: ReviewRoundBindingV1; reviewerId: string; invocationRecordId: string; sessionId: string; tryIt: ReviewTryItInputV1;
  read?: ReadReviewTryItViewFacts;
}>): Promise<ReadonlyMap<string, ReviewTryItViewFacts>> {
  const { read, round, reviewerId, invocationRecordId, sessionId, tryIt } = input;
  if (!read) return new Map();
  return new Map(await Promise.all(tryIt.targets.map(async ({ targetId }) => [
    targetId, await read({ browserSessionId: sessionId,
      viewId: reviewTryItViewIdV1(round, reviewerId, targetId, invocationRecordId) }),
  ] as const)));
}

function indexUnique<Item>(items: readonly Item[], key: (item: Item) => string): Map<string, Item | null> {
  const index = new Map<string, Item | null>();
  for (const item of items) {
    const id = key(item);
    index.set(id, index.has(id) ? null : item);
  }
  return index;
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
  const viewRecordings = targets.flatMap(({ targetId }) => views.get(targetId)?.recordings
    .map(recording => ({ ...recording, targetId })) ?? []);
  const notCovered = model.success ? redactTranscriptSecrets(model.data.notCovered) : ['The tester did not return a readable Try it report.'];
  const scenarios = model.success ? model.data.scenarios : [];
  const targetIds = new Set(targets.map(target => target.targetId));
  const claims = scenarios.flatMap(({ scenarioId, steps }) => steps.filter(step => targetIds.has(step.targetId))
    .map(step => ({ step, address: normalizeReviewTryItStepAddressV1({ ...step, scenarioId }), requestIds: [...new Set(step.requestIds)] })));
  const claimsByAddress = indexUnique(claims, claim => reviewTryItStepAddressKeyV1(claim.address));
  const claimsByRequest = indexUnique(claims.flatMap(claim => claim.requestIds), id => id);
  const actionsByTarget = new Map(targets.map(({ targetId }) => [
    targetId, new Map(views.get(targetId)?.actions.map(action => [action.requestId, action] as const)),
  ]));
  const recordingsByTarget = new Map(targets.map(({ targetId }) => [targetId, views.get(targetId)?.recordings
    .map(recording => ({ recordingId: recording.recordingId, chapters: indexUnique(recording.chapters, chapter => chapter.chapterId) })) ?? []]));
  const steps: ReviewTryItStepResultV1[] = [];
  const linkableAddresses = new Set<string>();
  const linkedChapters = new Map<string, Set<string>>();
  for (const [key, claim] of claimsByAddress) {
    if (!claim) continue;
    const { address, requestIds, step } = claim;
    const visibleActions = actionsByTarget.get(address.targetId);
    const actions: ReviewTryItActionV1[] = [];
    const timelineEntryIds: string[] = [];
    const missing: string[] = [];
    let ambiguous = false;
    let check: BrowserAutomationReviewCheck | undefined;
    for (const id of requestIds) {
      const fact = visibleActions?.get(id);
      if (claimsByRequest.get(id) === null || fact?.ambiguousRequestId) {
        ambiguous = true;
        continue;
      }
      if (!fact) {
        missing.push(id);
        continue;
      }
      const { check: observedCheck, timelineEntryId, ambiguousRequestId: _ambiguousRequestId, onCurrentNavigation: _onCurrentNavigation, ...action } = fact;
      actions.push(action);
      if (timelineEntryId) timelineEntryIds.push(timelineEntryId);
      if (observedCheck) {
        if (check) ambiguous = true;
        check = observedCheck;
      }
    }
    if (ambiguous) {
      steps.push({ ...address, title: redactTranscriptSecrets(step.title), verdict: 'could_not_do', verification: 'unavailable',
        reason: 'The Browser evidence could not be matched to this step uniquely.', actions: [], moments: [] });
      continue;
    }
    linkableAddresses.add(key);
    const reason = [step.reason, check?.kind ? check.reason : undefined, ...(missing.length ? [`Browser evidence unavailable for request IDs: ${missing.join(', ')}.`] : [])]
      .filter(Boolean).join(' ');
    const moments = (recordingsByTarget.get(address.targetId) ?? []).flatMap(({ recordingId, chapters }) =>
      timelineEntryIds.flatMap(chapterId => {
        if (!chapters.get(chapterId)) return [];
        const linked = linkedChapters.get(recordingId) ?? new Set<string>();
        linked.add(chapterId);
        linkedChapters.set(recordingId, linked);
        return [{ recordingId, chapterId }];
      }));
    const protectedCheck = actions.some(action => action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1
      && action.withheldOperand?.protection === 'protected');
    const expected = protectedCheck ? undefined : check?.expected ?? step.expected ?? check?.kind;
    const observed = protectedCheck ? undefined : check?.observed ?? step.observed;
    steps.push({ ...address, ...redactTranscriptSecrets({ title: step.title,
      ...(expected === undefined ? {} : { expected }), ...(observed === undefined ? {} : { observed }),
      ...(reason ? { reason } : {}) }),
      verdict: check ? (check.met ? 'passed' : 'failed') : step.verdict,
      verification: check ? 'checked' : 'self_reported', actions, moments });
  }
  const recordings = viewRecordings.map(recording => ({
    ...recording, chapters: recording.chapters.filter(chapter => linkedChapters.get(recording.recordingId)?.has(chapter.chapterId)),
  }));
  const coveredScenarios = new Set(steps.map(step => step.scenarioId));
  const report: ReviewTryItReportV1 = { v: 1, targets, recordings, notCovered, steps,
    scenarios: scenarios.filter(scenario => coveredScenarios.has(scenario.scenarioId))
      .map(({ scenarioId, title }) => ({ scenarioId, title: redactTranscriptSecrets(title) })) };
  const evidence = new Map<string, ReviewTryItStepRefV1>();
  const findings = (Array.isArray(answer?.findings) ? answer.findings : []).map(readRecord)
    .flatMap(finding => typeof finding.id === 'string' ? [{ id: finding.id, step: finding.tryItStep }] : []);
  for (const [id, finding] of indexUnique(findings, finding => finding.id)) {
    if (!finding) continue;
    const parsed = ReviewTryItModelStepRefV1Schema.safeParse(finding.step);
    if (!parsed.success) continue;
    const address = normalizeReviewTryItStepAddressV1(parsed.data);
    if (linkableAddresses.has(reviewTryItStepAddressKeyV1(address))) evidence.set(id, { ...round, reviewerId, ...address });
  }
  return { tryIt: report, evidence };
}
