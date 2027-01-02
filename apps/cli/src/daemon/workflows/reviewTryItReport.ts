import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
  REVIEW_TRY_IT_NO_READABLE_REPORT, normalizeReviewTryItStepAddressV1, reviewTryItStepAddressKeyV1, ReviewTryItModelStepRefV1Schema,
  type ReviewTryItActionV1, type ReviewTryItAddedExpectationV1, type ReviewTryItInputV1, type ReviewTryItRecordingV1,
  reviewTryItExpectationKeyV1, type ReviewTryItModelReportV1, type ReviewTryItRetryExpectationV1,
  type ReviewTryItReportV1, type ReviewTryItStepRefV1, type ReviewTryItStepResultV1, type ReviewTryItTargetV1,
} from '@happier-dev/protocol/reviews/reviewTryItV1';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import type { BrowserAutomationReviewCheck } from '../browser/automation/actions';
import type { BrowserAutomationReviewEvidence } from '../browser/automation/service';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1, readBrowserVoiceActionBindingV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import type { AppFeatureDiscoveryV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { normalizeReviewTryItModelReport } from '@/agent/reviews/normalize/normalizeStrictJsonReviewOutput';

export type ReviewTryItViewFacts = Readonly<{
  machineName?: string;
  viewport?: ReviewTryItTargetV1['viewport'];
  actions: readonly BrowserAutomationReviewEvidence[];
  recordings: readonly Omit<ReviewTryItRecordingV1, 'targetId'>[];
}>;

export type ReadReviewTryItViewFacts = (view: Readonly<{
  browserSessionId: string; viewId: string;
}>, options?: Readonly<{ finishRecording: true }>) => Promise<ReviewTryItViewFacts>;

export async function collectReviewTryItViews(input: Readonly<{
  round: ReviewRoundBindingV1; reviewerId: string; invocationRecordId: string; sessionId: string; tryIt: ReviewTryItInputV1;
  read?: ReadReviewTryItViewFacts;
}>): Promise<ReadonlyMap<string, ReviewTryItViewFacts>> {
  const { read, round, reviewerId, invocationRecordId, sessionId, tryIt } = input;
  if (!read) return new Map();
  return new Map(await Promise.all(tryIt.targets.map(async ({ targetId }) => [
    targetId, await read({ browserSessionId: sessionId,
      viewId: reviewTryItViewIdV1(round, reviewerId, targetId, invocationRecordId) },
    tryIt.exploreApp ? { finishRecording: true } : undefined),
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
  round: ReviewRoundBindingV1; reviewerId: string; machineId?: string;
  tryIt: ReviewTryItInputV1; answer: Readonly<Record<string, unknown>> | null;
  views: ReadonlyMap<string, ReviewTryItViewFacts>;
  retry?: readonly ReviewTryItRetryExpectationV1[];
  expectations?: readonly ReviewTryItRetryExpectationV1[];
  postedFeatures?: readonly AppFeatureDiscoveryV1[];
  /** What a person added while this tester worked; null when that couldn't be read. */
  added?: readonly ReviewTryItAddedExpectationV1[] | null;
}>): Readonly<{ tryIt: ReviewTryItReportV1; evidence: ReadonlyMap<string, ReviewTryItStepRefV1>; usedFeaturePosts: boolean }> {
  const { round, reviewerId, machineId, tryIt, answer, views } = input;
  const model = normalizeReviewTryItModelReport(answer?.tryIt);
  const setup = model.success ? model.data.howToTry : undefined;
  const howToTry = setup === undefined ? undefined : redactTranscriptSecrets(setup).trim();
  const targets = tryIt.targets.map(({ viewport: _requested, ...target }) => {
    const observed = views.get(target.targetId)?.viewport;
    return { ...target, ...(machineId ? { machineId } : {}), ...(observed ? { viewport: observed } : {}) };
  });
  const viewRecordings = targets.flatMap(({ targetId }) => views.get(targetId)?.recordings
    .map(recording => ({ ...recording, targetId })) ?? []);
  const notCovered = model.success ? [...redactTranscriptSecrets(model.data.notCovered)] : [REVIEW_TRY_IT_NO_READABLE_REPORT];
  if (input.added === null) notCovered.push('Expectations added while the tester worked couldn’t be read.');
  const posts = !model.success && tryIt.exploreApp ? input.postedFeatures ?? [] : [];
  const usedFeaturePosts = posts.length > 0;
  const scenarios: ReviewTryItModelReportV1['scenarios'] = model.success ? model.data.scenarios : posts.map(({ page, evidence }) => {
    const { name, title, notReached } = page;
    if (notReached !== undefined) notCovered.push(redactTranscriptSecrets(title + ' — ' + notReached));
    return { scenarioId: name, title, steps: evidence && notReached === undefined ? [{
      stepId: name, title, targetId: evidence.targetId, requestIds: [evidence.requestId],
      verdict: 'not_run', reason: 'The tester posted this feature without a step verdict.',
    }] : [] };
  });
  const targetIds = new Set(targets.map(target => target.targetId));
  const retryKeys = input.retry && new Set(input.retry.flatMap(({ scenarioId, targetId, row, steps }) => steps.map(step =>
    reviewTryItStepAddressKeyV1(normalizeReviewTryItStepAddressV1({ ...step, scenarioId, targetId, row })))));
  const openRetries = new Map(input.retry?.filter(({ reason, steps }) => reason !== undefined && steps.length === 0)
    .map(expectation => [reviewTryItExpectationKeyV1(expectation), expectation]));
  const addedIds = new Set(input.added?.map(expectation => expectation.scenarioId));
  const chosen = new Map(tryIt.chosenFeatures?.map(({ name, title, reason }) =>
    [name, { scenarioId: name, ...redactTranscriptSecrets({ title, reason }) }] as const));
  const claims = scenarios.filter(({ scenarioId }) => input.retry || input.expectations || !chosen.size || chosen.has(scenarioId) || addedIds.has(scenarioId))
    .flatMap(({ scenarioId, steps }) => steps.filter(step => targetIds.has(step.targetId))
    .map(step => ({ step, address: normalizeReviewTryItStepAddressV1({ ...step, scenarioId }), requestIds: [...new Set(step.requestIds)] })))
    .filter(({ address }) => !retryKeys || addedIds.has(address.scenarioId)
      || openRetries.has(reviewTryItExpectationKeyV1({ scenarioId: address.scenarioId, targetId: address.targetId }))
      || retryKeys.has(reviewTryItStepAddressKeyV1({ ...address, attempt: 1 })));
  const claimsByAddress = indexUnique(claims, claim => reviewTryItStepAddressKeyV1(claim.address));
  const claimsByRequest = indexUnique(claims.flatMap(claim => claim.requestIds.map(id => ({ id, address: claim.address }))), claim => claim.id);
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
    let lastProtectedPress: string | undefined;
    const checks: Array<Readonly<{ check: BrowserAutomationReviewCheck; action: ReviewTryItActionV1; pageUrl?: string; timelineEntryId?: string }>> = [];
    for (const id of requestIds) {
      const fact = visibleActions?.get(id);
      // A look at the page does nothing to it, so several steps may cite the same one.
      const looked = fact && readBrowserVoiceActionBindingV1(fact.actionId);
      const isLook = looked?.access === 'see' && looked.kind !== 'check';
      if ((claimsByRequest.get(id) === null && !isLook) || fact?.ambiguousRequestId) {
        ambiguous = true;
        continue;
      }
      if (!fact) {
        missing.push(id);
        continue;
      }
      const { check: observedCheck, timelineEntryId, ambiguousRequestId: _ambiguousRequestId, onCurrentNavigation: _onCurrentNavigation,
        pageUrl: checkedPageUrl, refusedBeforeExecution, ...action } = fact;
      const protectedPress = !refusedBeforeExecution && action.status === 'succeeded' && looked?.kind === 'press'
        && action.withheldOperand?.protection === 'protected' ? action.withheldOperand.locator : undefined;
      if (protectedPress !== undefined && protectedPress === lastProtectedPress) continue;
      lastProtectedPress = protectedPress;
      if (timelineEntryId) timelineEntryIds.push(timelineEntryId);
      if (refusedBeforeExecution) continue;
      actions.push(action);
      if (observedCheck && !usedFeaturePosts) checks.push({ check: observedCheck, action, ...(checkedPageUrl ? { pageUrl: checkedPageUrl } : {}), ...(timelineEntryId ? { timelineEntryId } : {}) });
    }
    // Several checks can stand for one step. A failed one decides; it never turns into a pass because another one was met.
    const unmet = checks.find(({ check }) => !check.met);
    const met = checks.filter(({ check }) => check.met);
    const contradicted = unmet !== undefined && met.length > 0 && step.verdict !== 'failed';
    const deciding = unmet ?? met.at(-1);
    const { check, pageUrl } = deciding ?? {};
    if (ambiguous || contradicted) {
      steps.push({ ...address, title: redactTranscriptSecrets(step.title),
        verdict: usedFeaturePosts ? step.verdict : 'could_not_do', verification: usedFeaturePosts ? 'self_reported' : 'unavailable',
        reason: ambiguous ? 'It isn’t clear which browser action belongs to this step.'
          : 'One of the tester’s checks failed, but the tester didn’t say that this step failed.', actions: [], moments: [] });
      continue;
    }
    linkableAddresses.add(key);
    // What the page rightly or wrongly showed beside a failure is no expectation of this step, so a test saved from it leaves it out.
    const stepActions = unmet ? actions.filter(action => !met.some(entry => entry.action === action)) : actions;
    const reason = [step.reason, check?.kind ? check.reason : undefined, ...(missing.length ? [`Browser evidence unavailable for request IDs: ${missing.join(', ')}.`] : [])]
      .filter(Boolean).join(' ');
    // Keep the existing clip links for consumers that address moments directly. The step's picture uses decidingChapterId.
    const films = recordingsByTarget.get(address.targetId) ?? [];
    const isDeciding = (id: string) => id === deciding?.timelineEntryId;
    const decidedOnFilm = !deciding || films.some(({ chapters }) => [...chapters].some(([id, chapter]) => chapter && isDeciding(id)));
    const otherChecks = new Set(decidedOnFilm ? [] : checks.map(entry => entry.timelineEntryId));
    const moments = [false, true].flatMap(decides => films.flatMap(({ recordingId, chapters }) =>
      timelineEntryIds.flatMap(chapterId => {
        if (!chapters.get(chapterId) || isDeciding(chapterId) !== decides || otherChecks.has(chapterId)) return [];
        const linked = linkedChapters.get(recordingId) ?? new Set<string>();
        linked.add(chapterId);
        linkedChapters.set(recordingId, linked);
        return [{ recordingId, chapterId }];
      })));
    const protectedCheck = actions.some(action => action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1
      && action.withheldOperand?.protection === 'protected');
    const expected = protectedCheck ? undefined : check?.expected ?? step.expected ?? check?.kind;
    const observed = protectedCheck ? undefined : check?.observed ?? step.observed;
    steps.push({ ...address, ...redactTranscriptSecrets({ title: step.title,
      ...(expected === undefined ? {} : { expected }), ...(observed === undefined ? {} : { observed }),
      ...(reason ? { reason } : {}) }),
      verdict: check ? (check.met ? 'passed' : 'failed') : step.verdict,
      verification: check ? 'checked' : 'self_reported',
      ...(deciding ? { decidingChapterId: deciding.timelineEntryId ?? null } : {}),
      ...(pageUrl ? { pageUrl } : {}), actions: stepActions, moments });
  }
  const recordings = viewRecordings.map(recording => ({
    ...recording, chapters: recording.chapters.filter(chapter => linkedChapters.get(recording.recordingId)?.has(chapter.chapterId)),
  }));
  const expectations = input.retry ?? input.expectations;
  if (expectations) {
    const latestAttempt = new Map<string, number>();
    for (const step of steps) {
      const key = reviewTryItExpectationKeyV1(step);
      latestAttempt.set(key, Math.max(latestAttempt.get(key) ?? 1, step.attempt));
    }
    const checked = new Set(steps.map(reviewTryItStepAddressKeyV1));
    for (const { scenarioId, targetId, row, steps: expectedSteps } of expectations) {
      const attempt = latestAttempt.get(reviewTryItExpectationKeyV1({ scenarioId, targetId, row })) ?? 1;
      for (const step of expectedSteps) {
        const address = normalizeReviewTryItStepAddressV1({ ...step, scenarioId, targetId, row, attempt });
        if (!checked.has(reviewTryItStepAddressKeyV1(address))) steps.push({ ...redactTranscriptSecrets(step), ...address,
          verdict: 'could_not_do', verification: 'unavailable', reason: 'The tester did not report this step.', actions: [], moments: [] });
      }
    }
  }
  for (const { scenarioId, title } of input.added ?? []) for (const { targetId } of targets) {
    if (!steps.some(step => step.scenarioId === scenarioId && step.targetId === targetId)) steps.push({
      scenarioId, stepId: scenarioId, targetId, occurrence: 1, attempt: 1, title: redactTranscriptSecrets(title),
      verdict: 'not_run', verification: 'unavailable', reason: 'The tester finished before trying this.', actions: [], moments: [] });
  }
  const coveredScenarios = new Set(steps.map(step => step.scenarioId));
  const reportScenarios: Map<string, ReviewTryItReportV1['scenarios'][number]> = new Map(chosen);
  for (const { scenarioId, title, reason } of [...openRetries.values(), ...input.expectations ?? []]) {
    reportScenarios.set(scenarioId, { scenarioId, ...redactTranscriptSecrets({ title, reason }) });
  }
  for (const { scenarioId, title } of [...input.retry ?? scenarios, ...input.added ?? []]) {
    if (coveredScenarios.has(scenarioId) && !chosen.has(scenarioId) && !(input.expectations ? reportScenarios.has(scenarioId) : reportScenarios.get(scenarioId)?.reason)) {
      reportScenarios.set(scenarioId, { scenarioId, title: redactTranscriptSecrets(title) });
    }
  }
  const machineName = [...views.values()].find(view => view.machineName)?.machineName;
  const hasWithheldNavigation = steps.some(step => step.actions.some(action =>
    action.withheldOperand?.protection === 'unobserved' && readBrowserVoiceActionBindingV1(action.actionId)?.kind === 'navigate'));
  const report: ReviewTryItReportV1 = { v: 1, targets, recordings, notCovered, steps,
    ...(howToTry ? { howToTry } : {}),
    ...(tryIt.app.name ? { appName: tryIt.app.name } : {}),
    ...(tryIt.signIn?.name ? { signInName: tryIt.signIn.name } : {}),
    ...(machineName ? { machineName } : {}),
    ...(hasWithheldNavigation ? { appOrigin: new URL(tryIt.app.url).origin } : {}),
    scenarios: [...reportScenarios.values()] };
  const evidence = new Map<string, ReviewTryItStepRefV1>();
  const findings = (Array.isArray(answer?.findings) ? answer.findings : []).map(readRecord)
    .flatMap(finding => typeof finding.id === 'string' ? [{ id: finding.id, step: finding.tryItStep, proof: readRecord(finding.test).testResultRef }] : []);
  for (const [id, finding] of indexUnique(findings, finding => finding.id)) {
    if (!finding) continue;
    const parsed = answerReader(ReviewTryItModelStepRefV1Schema).safeParse(finding.step);
    // A tester that names no step may still name the request that proves its finding, and one step holds that request.
    const proven = finding.step === undefined && typeof finding.proof === 'string' ? claimsByRequest.get(finding.proof)?.address : undefined;
    const address = parsed.success ? normalizeReviewTryItStepAddressV1(parsed.data) : proven;
    if (!address) continue;
    if (linkableAddresses.has(reviewTryItStepAddressKeyV1(address))) evidence.set(id, { ...round, reviewerId, ...address });
  }
  return { tryIt: report, evidence, usedFeaturePosts };
}
