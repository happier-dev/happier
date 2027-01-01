import {
  findReviewTryItStepV1,
  projectReviewTryItExpectationsV1,
  projectReviewTryItFeaturesV1,
  projectReviewTryItRetryV1,
  REVIEW_TRY_IT_VERDICT_ORDER_V1,
  worstReviewTryItVerdictV1,
  normalizeReviewTryItStepAddressV1,
  readReviewTryItMomentV1,
  type ReviewTryItFeatureV1,
  type ReviewTryItRecordingV1,
  type ReviewTryItReportV1,
  type ReviewTryItStepAddressV1,
  type ReviewTryItStepRefV1,
  type ReviewTryItStepResultV1,
  type ReviewTryItTargetV1,
  type ReviewTryItVerdictV1,
} from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { ReviewRoundReviewerOutcomeV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { AgentId } from '@/agents/catalog/catalog';

import type { ReviewFindingDecision } from '@/components/sessions/reviews/findings/ReviewFindingRow';

/** One reviewer of the round that tried the running app, with its own results. */
export type TryItTester = Readonly<{
  rowId: string;
  name: string;
  agentId: AgentId | null;
  /** The model it ran on; null when its run doesn't say. */
  model: string | null;
  finishedAt: number | null;
  report: ReviewTryItReportV1;
}>;

/** A finding of the Review that a tried step proves. */
export type TryItFinding = Readonly<{
  rowId: string;
  title: string;
  decision: ReviewFindingDecision | 'undecided' | null;
  decidable: boolean;
  steps: readonly ReviewTryItStepRefV1[];
}>;

/** The step the screen stands at. Two testers' results of one step stay apart by the tester's id. */
export type TryItSelection = Readonly<{ reviewerId: string; address: ReviewTryItStepAddressV1 }>;

/** What one tester got for one expectation on one target; its latest try decides. */
export type TryItResult = Readonly<{
  tester: TryItTester;
  verdict: ReviewTryItVerdictV1;
  attempts: readonly number[];
  steps: readonly ReviewTryItStepResultV1[];
}>;

/** One expectation in the outline. Testers share a line only when they tried the same thing. */
export type TryItExpectation = Readonly<{
  key: string;
  scenarioId: string;
  targetId: string;
  row: string | undefined;
  title: string;
  verdict: ReviewTryItVerdictV1;
  results: readonly TryItResult[];
}>;

/** A round before the one on screen: when it ended, the code it ran on, and what its testers found. */
export type TryItEarlierRound = Readonly<{ ordinal: number; finishedAt: number | null; commit: string | null;
  outcomes: readonly Pick<ReviewRoundReviewerOutcomeV1, 'reviewerId' | 'tryIt'>[] }>;

/** What needs a person first. */
export const TRY_IT_VERDICT_ORDER = REVIEW_TRY_IT_VERDICT_ORDER_V1;

function expectationKey({ targetId, scenarioId, title, row }: Readonly<{ targetId: string; scenarioId: string; title: string; row?: string }>): string {
  return JSON.stringify([targetId, scenarioId, title, row ?? null]);
}

/** Every expectation of the round, in the testers' own order. */
export function projectTryItExpectations(testers: readonly TryItTester[]): readonly TryItExpectation[] {
  const entries = new Map<string, Omit<TryItExpectation, 'verdict' | 'results'> & { results: TryItResult[] }>();
  for (const tester of testers) {
    for (const { scenarioId, targetId, row, title, attempts, steps, verdict } of projectReviewTryItExpectationsV1(tester.report)) {
      const key = expectationKey({ targetId, scenarioId, title, row });
      const entry = entries.get(key) ?? { key, scenarioId, targetId, row, title, results: [] };
      entry.results.push({ tester, verdict, attempts, steps });
      entries.set(key, entry);
    }
  }
  return [...entries.values()].map(entry => ({ ...entry, verdict: worstReviewTryItVerdictV1(entry.results.map(result => result.verdict)) }));
}

function tryItCountKey({ scenarioId, title, row }: Readonly<{ scenarioId: string; title: string; row?: string }>): string {
  return JSON.stringify([scenarioId, title, row ?? null]);
}

export function projectTryItAgain(testers: readonly TryItTester[], expectations: readonly TryItExpectation[]) {
  const selected = [...projectReviewTryItRetryV1(testers.map(tester => tester.report)).values()].flat();
  const keys = new Set(selected.map(expectationKey));
  const tried = expectations.filter(expectation => keys.has(expectation.key));
  const open = selected.filter(expectation => expectation.steps.length === 0);
  const failed = [...tried, ...open];
  const failedCount = new Set(failed.map(tryItCountKey)).size;
  const everythingCount = new Set([...expectations, ...open].map(tryItCountKey)).size;
  return { failed, failedCount, everythingCount };
}

/** The round an expectation's result comes from, when nobody tried it again in this one. */
export function readTryItCarriedRound({ results }: Pick<TryItExpectation, 'results'>): number | null {
  const rounds = results.flatMap(result => result.steps.map(step => step.carriedFrom?.roundOrdinal ?? null));
  return rounds.includes(null) ? null : Math.max(...rounds.filter(round => round !== null));
}

export type TryItGroup = Readonly<{ key: string; verdict: ReviewTryItVerdictV1; carriedRound: number | null; expectations: readonly TryItExpectation[] }>;

/** What this round found, what needs a person first; then what it kept from earlier ones. `hasUntried`: something chosen has no expectation at all. */
export function groupTryItExpectations(expectations: readonly TryItExpectation[], hasUntried = false): readonly TryItGroup[] {
  const rounds = new Map(expectations.map(expectation => [expectation.key, readTryItCarriedRound(expectation)]));
  const carried = [...new Set(rounds.values())].filter(round => round !== null).sort((a, b) => b - a);
  return [null, ...carried].flatMap(carriedRound => TRY_IT_VERDICT_ORDER.map(verdict => ({
    key: carriedRound === null ? verdict : `${verdict}:round-${carriedRound}`, verdict, carriedRound,
    expectations: expectations.filter(expectation => expectation.verdict === verdict && rounds.get(expectation.key) === carriedRound),
  }))).filter(group => group.expectations.length > 0 || hasUntried && group.key === 'not_run');
}

/** What the round was tried on and has results for, the widest first. */
export function listTryItTargets(testers: readonly TryItTester[], expectations: readonly TryItExpectation[]): readonly ReviewTryItTargetV1[] {
  const tried = new Set(expectations.map(expectation => expectation.targetId));
  const targets = new Map(testers.flatMap(tester => tester.report.targets.map(target => [target.targetId, target] as const)));
  return [...targets.values()].filter(target => tried.has(target.targetId)).sort((a, b) => (b.viewport?.width ?? 0) - (a.viewport?.width ?? 0));
}

/** One line of the grid: an expectation, and how it ended on each target it was tried on. */
export type TryItGridRow = Readonly<{ key: string; title: string; row?: string; on: ReadonlyMap<string, TryItExpectation> }>;

/** Every expectation once over its targets, in the outline's order: what needs a person anywhere comes first. */
export function projectTryItGrid(expectations: readonly TryItExpectation[]): readonly TryItGridRow[] {
  const rows = new Map<string, Omit<TryItGridRow, 'on'> & { on: Map<string, TryItExpectation> }>();
  for (const expectation of groupTryItExpectations(expectations).flatMap(group => group.expectations)) {
    const key = tryItCountKey(expectation);
    const line = rows.get(key) ?? { key, title: expectation.title, row: expectation.row, on: new Map() };
    line.on.set(expectation.targetId, expectation);
    rows.set(key, line);
  }
  return [...rows.values()];
}

/** How the same expectation ended before, and in which round. */
export type TryItBefore = Readonly<{ round: number; verdict: ReviewTryItVerdictV1 }>;

export function readTryItBefore(earlier: readonly TryItEarlierRound[]): ReadonlyMap<string, TryItBefore> {
  const before = new Map<string, TryItBefore>();
  for (const { ordinal, outcomes } of [...earlier].sort((a, b) => a.ordinal - b.ordinal)) {
    for (const expectation of projectTryItExpectations(testersOf(outcomes))) {
      before.set(expectation.key, { round: readTryItCarriedRound(expectation) ?? ordinal, verdict: expectation.verdict });
    }
  }
  return before;
}

/** Testers that saw the same thing end differently. */
export function tryItDisagrees(expectation: TryItExpectation): boolean {
  return new Set(expectation.results.map(result => result.verdict)).size > 1;
}

/** How many different expectations ended each way, over every target they were tried on. */
export function countTryIt(expectations: readonly TryItExpectation[]): Readonly<Record<ReviewTryItVerdictV1, number> & { total: number }> {
  const byExpectation = new Map<string, ReviewTryItVerdictV1[]>();
  for (const expectation of expectations) {
    const key = tryItCountKey(expectation);
    byExpectation.set(key, [...(byExpectation.get(key) ?? []), expectation.verdict]);
  }
  const counts = { failed: 0, could_not_do: 0, not_run: 0, passed: 0, total: byExpectation.size };
  for (const verdicts of byExpectation.values()) counts[worstReviewTryItVerdictV1(verdicts)] += 1;
  return counts;
}

export type TryItCount = Readonly<{ verdict: ReviewTryItVerdictV1; carriedRound: number | null; count: number }>;

/** The report's own groups as numbers: each round's results counted once over every target, in the report's order. */
export function countTryItGroups(expectations: readonly TryItExpectation[]): readonly TryItCount[] {
  const rounds = new Map<number | null, TryItExpectation[]>();
  for (const group of groupTryItExpectations(expectations)) {
    rounds.set(group.carriedRound, [...(rounds.get(group.carriedRound) ?? []), ...group.expectations]);
  }
  return [...rounds].flatMap(([carriedRound, items]) => {
    const counts = countTryIt(items);
    return TRY_IT_VERDICT_ORDER.flatMap(verdict => counts[verdict] > 0 ? [{ verdict, carriedRound, count: counts[verdict] }] : []);
  });
}

/** The same results feed the QA tab and the Review headline. */
export function projectTryItRound(testers: readonly TryItTester[]) {
  const expectations = projectTryItExpectations(testers);
  const features = projectReviewTryItFeaturesV1(testers.map(tester => tester.report));
  const missed = new Set(features.filter(feature => !feature.reached).map(feature => feature.scenarioId));
  const counts = countTryIt(expectations.filter(expectation =>
    expectation.verdict !== 'could_not_do' || !missed.has(expectation.scenarioId)));
  const checksBlocked = missed.size + counts.could_not_do;
  return { expectations, features, checksBlocked, needsPerson: counts.failed + checksBlocked };
}

/** How far the round got with a chosen feature: reached and looked at, reached but stopped on the way, or never there. */
export function readTryItFeatureCame(feature: ReviewTryItFeatureV1, expectations: readonly TryItExpectation[]): 'reached' | 'not_checked' | 'not_reached' {
  return !feature.reached ? 'not_reached' : expectations.some(item => item.scenarioId === feature.scenarioId && item.verdict === 'could_not_do') ? 'not_checked' : 'reached';
}

/** The chosen features nothing at all was reported for: on one target, or anywhere. */
export function untriedTryItFeatures(features: readonly ReviewTryItFeatureV1[], expectations: readonly TryItExpectation[], targetId?: string): readonly ReviewTryItFeatureV1[] {
  return features.filter(feature => (targetId === undefined ? !feature.reached : feature.notReachedTargets.some(target => target.targetId === targetId))
    && !expectations.some(item => item.scenarioId === feature.scenarioId && (targetId === undefined || item.targetId === targetId)));
}

/** Where a chosen feature begins: its first step in a recording, on the target and with the tester on screen when they have it. */
export function selectTryItFeature(expectations: readonly TryItExpectation[], scenarioId: string, at: Readonly<{ targetId: string; reviewerId: string }>): TryItSelection | null {
  const own = expectations.filter(item => item.scenarioId === scenarioId);
  const by = (item: TryItExpectation) => item.results.find(result => result.tester.rowId === at.reviewerId);
  const expectation = own.find(item => item.targetId === at.targetId && by(item)) ?? own.find(by) ?? own[0];
  if (!expectation) return null;
  const result = by(expectation) ?? expectation.results[0]!;
  const step = result.steps.find(item => readTryItMoment(result.tester.report, item) !== null) ?? result.steps[0]!;
  return { reviewerId: result.tester.rowId, address: tryItAddress(step) };
}

export function countBlockedTryIt(outcomes: readonly Pick<ReviewRoundReviewerOutcomeV1, 'reviewerId' | 'tryIt'>[]): number {
  return projectTryItRound(testersOf(outcomes)).checksBlocked;
}

/** A round's testers, for what their results alone say. */
export function testersOf(outcomes: TryItEarlierRound['outcomes']): readonly TryItTester[] {
  return outcomes.flatMap(({ reviewerId, tryIt }): TryItTester[] =>
    tryIt ? [{ rowId: reviewerId, name: reviewerId, agentId: null, model: null, finishedAt: null, report: tryIt }] : []);
}

/** Only the tester says how this step ended; nothing checked it. A step that wasn't carried out has nothing to check. */
export function isTryItOnlyTold(step: ReviewTryItStepResultV1): boolean {
  return step.verification === 'self_reported' && (step.verdict === 'passed' || step.verdict === 'failed');
}

/** The step that says how an expectation ended: the first that broke or stopped it, else its last. */
export function tryItKeyStep(result: TryItResult): ReviewTryItStepResultV1 {
  return result.steps.find(step => step.verdict === result.verdict && result.verdict !== 'passed') ?? result.steps.at(-1)!;
}

export const tryItAddress = normalizeReviewTryItStepAddressV1;

export function sameTryItStep(left: ReviewTryItStepAddressV1, right: ReviewTryItStepAddressV1): boolean {
  return left.scenarioId === right.scenarioId && left.stepId === right.stepId && left.targetId === right.targetId
    && left.row === right.row && left.occurrence === right.occurrence && left.attempt === right.attempt;
}

/** The selected step with its tester and expectation; null when nothing of the round has it. */
export function readTryItSelection(testers: readonly TryItTester[], expectations: readonly TryItExpectation[], selection: TryItSelection | null): Readonly<{
  tester: TryItTester;
  step: ReviewTryItStepResultV1;
  expectation: TryItExpectation;
  result: TryItResult;
}> | null {
  const tester = selection && testers.find(item => item.rowId === selection.reviewerId);
  const step = tester ? findReviewTryItStepV1(tester.report, selection.address) : null;
  if (!tester || !step) return null;
  for (const expectation of expectations) {
    if (expectation.scenarioId !== step.scenarioId || expectation.targetId !== step.targetId || expectation.row !== step.row) continue;
    const result = expectation.results.find(item => item.tester.rowId === tester.rowId);
    if (result) return { tester, step, expectation, result };
  }
  return null;
}

/** What a person can clear at once comes before what has to be fixed. */
const OPENING_ORDER: readonly ReviewTryItVerdictV1[] = ['could_not_do', 'failed', 'not_run', 'passed'];

/** Where the screen opens on its own: at what waits for a person, and at something this round tried. The outline keeps its own order. */
export function firstTryItSelection(expectations: readonly TryItExpectation[]): TryItSelection | null {
  const tried = expectations.filter(item => readTryItCarriedRound(item) === null);
  const from = tried.length > 0 ? tried : expectations;
  for (const verdict of OPENING_ORDER) {
    const expectation = from.find(item => item.verdict === verdict);
    if (expectation) return selectTryItExpectation(expectation);
  }
  return null;
}

/** An expectation opens at its key step, with the preferred tester when that one tried it, else the one it ended worst for. */
export function selectTryItExpectation(expectation: TryItExpectation, preferredReviewerId?: string): TryItSelection {
  const result = expectation.results.find(item => item.tester.rowId === preferredReviewerId)
    ?? expectation.results.find(item => item.verdict === expectation.verdict)!;
  return { reviewerId: result.tester.rowId, address: tryItAddress(tryItKeyStep(result)) };
}

/** What a player needs of a recording: how long it is and what was carried out in it. */
export type TryItTimeline = Pick<ReviewTryItRecordingV1, 'durationMs' | 'chapters' | 'outcomeReason'>;

export const readTryItMoment = readReviewTryItMomentV1;
export type TryItMoment = NonNullable<ReturnType<typeof readTryItMoment>>;

/** The end of a recording that stopped before the step was tried: the last thing it still shows. */
export function readTryItRecordingEnd(report: ReviewTryItReportV1, step: ReviewTryItStepResultV1, recording: ReviewTryItRecordingV1 | null): number | null {
  if (recording?.coverage !== 'partial') return null;
  const later = report.steps.slice(report.steps.indexOf(step));
  if (later.some(item => readTryItMoment(report, item)?.recording.recordingId === recording.recordingId)) return null;
  return readTryItDuration(recording);
}

/** A stretch of a recording where nothing was tried. */
export type TryItIdle = Readonly<{ fromMs: number; toMs: number }>;

/** Shorter pauses are the app answering; leaving them out would cost its rhythm and save nothing (lab: 9 s stays, 12 s is idle). */
const IDLE_MIN_MS = 10_000;

/** The time between the end of one step and the start of the next. */
export function readTryItIdle(recording: TryItTimeline): readonly TryItIdle[] {
  const idle: TryItIdle[] = [];
  let doneMs: number | null = null;
  for (const { startOffsetMs, endOffsetMs } of [...recording.chapters].sort((a, b) => a.startOffsetMs - b.startOffsetMs)) {
    if (doneMs !== null && startOffsetMs - doneMs >= IDLE_MIN_MS) idle.push({ fromMs: doneMs, toMs: startOffsetMs });
    doneMs = Math.max(doneMs ?? 0, endOffsetMs);
  }
  return idle;
}

export function readTryItDuration(recording: TryItTimeline): number {
  return recording.durationMs ?? Math.max(0, ...recording.chapters.map(chapter => chapter.endOffsetMs));
}

/**
 * The finding a step proves: the one that names it, else one that names another step of the same try of its expectation.
 * A finding that names another repeat of this very step is about that repeat.
 */
export function findTryItFinding(findings: readonly TryItFinding[], selection: TryItSelection): TryItFinding | null {
  const { reviewerId, address } = selection;
  const exact = findings.find(finding => finding.steps.some(ref => ref.reviewerId === reviewerId && sameTryItStep(ref, address)));
  return exact ?? findings.find(finding => {
    const sameTry = finding.steps.filter(ref => ref.reviewerId === reviewerId && ref.scenarioId === address.scenarioId
      && ref.targetId === address.targetId && ref.row === address.row && ref.attempt === address.attempt);
    return sameTry.length > 0 && sameTry.every(ref => ref.stepId !== address.stepId);
  }) ?? null;
}

/** The address a recorded Action opened: in its payload, its target, or alone where the rest was kept back. */
export function readTryItActionUrl({ input }: ReviewTryItStepResultV1['actions'][number]): URL | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const holder = 'payload' in input && input.payload !== null && typeof input.payload === 'object' ? input.payload
    : 'target' in input && input.target !== null && typeof input.target === 'object' ? input.target : input;
  const url = 'url' in holder && typeof holder.url === 'string' ? URL.parse(holder.url) : null;
  // The tester's own words are not an address.
  return url?.host ? url : null;
}

/** The page a step was checked on, as its browser bar shows it. */
export function readTryItPage(step: ReviewTryItStepResultV1): Readonly<{ host: string; address: string }> | null {
  const url = step.pageUrl === undefined ? null : URL.parse(step.pageUrl);
  return url && { host: url.host, address: `${url.host}${url.pathname === '/' ? '' : url.pathname}` };
}

/** The app's address the tester opened, without the path it may have left since. */
export function readTryItAddress(report: ReviewTryItReportV1, targetId: string): string | null {
  for (const step of report.steps) {
    if (step.targetId !== targetId) continue;
    for (const action of step.actions) {
      const url = readTryItActionUrl(action);
      if (url) return url.host;
    }
  }
  return null;
}
