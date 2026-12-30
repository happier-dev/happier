import {
  findReviewTryItStepV1,
  type ReviewTryItRecordingV1,
  type ReviewTryItReportV1,
  type ReviewTryItStepAddressV1,
  type ReviewTryItStepRefV1,
  type ReviewTryItStepResultV1,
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

/** What needs a person first. */
export const TRY_IT_VERDICT_ORDER: readonly ReviewTryItVerdictV1[] = ['failed', 'could_not_do', 'not_run', 'passed'];

const worst = (verdicts: readonly ReviewTryItVerdictV1[]): ReviewTryItVerdictV1 =>
  TRY_IT_VERDICT_ORDER.find(verdict => verdicts.includes(verdict)) ?? 'not_run';

/** Every expectation of the round, in the testers' own order. */
export function projectTryItExpectations(testers: readonly TryItTester[]): readonly TryItExpectation[] {
  const entries = new Map<string, Omit<TryItExpectation, 'verdict' | 'results'> & { results: TryItResult[] }>();
  for (const tester of testers) {
    const titles = new Map(tester.report.scenarios.map(scenario => [scenario.scenarioId, scenario.title]));
    const groups = new Map<string, ReviewTryItStepResultV1[]>();
    for (const step of tester.report.steps) {
      const key = JSON.stringify([step.targetId, step.scenarioId, titles.get(step.scenarioId) ?? step.title, step.row ?? null]);
      const steps = groups.get(key);
      if (steps) steps.push(step); else groups.set(key, [step]);
    }
    for (const [key, all] of groups) {
      const attempts = [...new Set(all.map(step => step.attempt))].sort((a, b) => a - b);
      const steps = all.filter(step => step.attempt === attempts.at(-1));
      const first = steps[0]!;
      const title = titles.get(first.scenarioId) ?? first.title;
      const entry = entries.get(key) ?? { key, scenarioId: first.scenarioId, targetId: first.targetId, row: first.row, title, results: [] };
      entry.results.push({ tester, verdict: worst(steps.map(step => step.verdict)), attempts, steps });
      entries.set(key, entry);
    }
  }
  return [...entries.values()].map(entry => ({ ...entry, verdict: worst(entry.results.map(result => result.verdict)) }));
}

/** Testers that saw the same thing end differently. */
export function tryItDisagrees(expectation: TryItExpectation): boolean {
  return new Set(expectation.results.map(result => result.verdict)).size > 1;
}

/** How many different expectations ended each way, over every target they were tried on. */
export function countTryIt(expectations: readonly TryItExpectation[]): Readonly<Record<ReviewTryItVerdictV1, number> & { total: number }> {
  const byExpectation = new Map<string, ReviewTryItVerdictV1[]>();
  for (const { scenarioId, title, row, verdict } of expectations) {
    const key = JSON.stringify([scenarioId, title, row ?? null]);
    byExpectation.set(key, [...(byExpectation.get(key) ?? []), verdict]);
  }
  const counts = { failed: 0, could_not_do: 0, not_run: 0, passed: 0, total: byExpectation.size };
  for (const verdicts of byExpectation.values()) counts[worst(verdicts)] += 1;
  return counts;
}

/** How many of a round's expectations nobody could check, over all its testers. */
export function countBlockedTryIt(outcomes: readonly Pick<ReviewRoundReviewerOutcomeV1, 'reviewerId' | 'tryIt'>[]): number {
  return countTryIt(projectTryItExpectations(outcomes.flatMap(({ reviewerId, tryIt }): TryItTester[] =>
    tryIt ? [{ rowId: reviewerId, name: reviewerId, agentId: null, model: null, finishedAt: null, report: tryIt }] : []))).could_not_do;
}

/** Only the tester says how this step ended; nothing checked it. A step that wasn't carried out has nothing to check. */
export function isTryItOnlyTold(step: ReviewTryItStepResultV1): boolean {
  return step.verification === 'self_reported' && (step.verdict === 'passed' || step.verdict === 'failed');
}

/** The step that says how an expectation ended: the first that broke or stopped it, else its last. */
export function tryItKeyStep(result: TryItResult): ReviewTryItStepResultV1 {
  return result.steps.find(step => step.verdict === result.verdict && result.verdict !== 'passed') ?? result.steps.at(-1)!;
}

export function tryItAddress(step: ReviewTryItStepResultV1): ReviewTryItStepAddressV1 {
  return { scenarioId: step.scenarioId, stepId: step.stepId, targetId: step.targetId, ...(step.row === undefined ? {} : { row: step.row }),
    occurrence: step.occurrence, attempt: step.attempt };
}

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

/** Where the screen opens on its own: at what waits for a person. The outline keeps its own order. */
export function firstTryItSelection(expectations: readonly TryItExpectation[]): TryItSelection | null {
  for (const verdict of OPENING_ORDER) {
    const expectation = expectations.find(item => item.verdict === verdict);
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
export type TryItTimeline = Pick<ReviewTryItRecordingV1, 'durationMs' | 'chapters'>;

/** Where a step stands in the recording: it begins at `startMs`, and `atMs` shows what it led to. */
export type TryItMoment = Readonly<{ recording: ReviewTryItRecordingV1; startMs: number; atMs: number }>;

export function readTryItMoment(report: ReviewTryItReportV1, step: ReviewTryItStepResultV1): TryItMoment | null {
  for (const moment of [...step.moments].reverse()) {
    const recording = report.recordings.find(item => item.recordingId === moment.recordingId);
    const chapter = recording?.mediaRef && recording.chapters.find(item => item.chapterId === moment.chapterId);
    if (recording && chapter) return { recording, startMs: chapter.startOffsetMs, atMs: chapter.endOffsetMs };
  }
  return null;
}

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

/** The finding a step proves: the one that names it, else one that names another step of the same expectation. */
export function findTryItFinding(findings: readonly TryItFinding[], selection: TryItSelection): TryItFinding | null {
  const { reviewerId, address } = selection;
  const exact = findings.find(finding => finding.steps.some(ref => ref.reviewerId === reviewerId && sameTryItStep(ref, address)));
  return exact ?? findings.find(finding => finding.steps.some(ref => ref.reviewerId === reviewerId && ref.scenarioId === address.scenarioId
    && ref.targetId === address.targetId && ref.row === address.row)) ?? null;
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
