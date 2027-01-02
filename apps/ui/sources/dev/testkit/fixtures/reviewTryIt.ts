import { BROWSER_VIEWPORT_PRESETS } from '@happier-dev/protocol/browser/input/v1';
import type { ReviewBeforeAfterReadV1 } from '@happier-dev/protocol/reviews/reviewBeforeAfterV1';
import type { ReviewTryItReportV1, ReviewTryItStepResultV1, ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

/** `from`: when the step began, where it isn't right before its result. */
type Tried = Readonly<{ title: string; at: number; from?: number; verdict?: ReviewTryItVerdictV1; expected?: string; observed?: string; reason?: string }>;
/** `reason`: why it was chosen, for a feature of the app's map. */
type Expectation = Readonly<{ id: string; title: string; reason?: string; steps: readonly Tried[] }>;

const RENAME: Expectation = { id: 'rename', title: 'Renaming keeps the filter’s results', steps: [
  { title: 'Open “Big dining”', at: 53, from: 48, expected: 'Its 6 transactions', observed: '6 transactions, with both filter chips' },
  { title: 'Click Rename in its menu', at: 62, expected: 'The name turns into a field', observed: 'The name turns into a field' },
  { title: 'Type “Dinners out”', at: 70, expected: 'The field takes the new name', observed: 'The field takes the new name' },
  { title: 'Press Enter', at: 124, from: 108, verdict: 'failed', expected: 'The renamed filter still shows its 6 transactions', observed: 'All 1,284 transactions. Both filter chips are gone.' },
  { title: 'Reload the page', at: 132, verdict: 'failed', expected: 'Still 6 transactions', observed: 'Still all 1,284' },
] };
const RENAME_WORKS: Expectation = { ...RENAME, steps: RENAME.steps.map(({ verdict: _verdict, ...step }, index) =>
  index === 3 ? { ...step, observed: '6 transactions, with both filter chips' } : index === 4 ? { ...step, observed: 'Still 6 transactions' } : step) };
const SAVE: Expectation = { id: 'save', title: 'Saving a filter shows it in the sidebar', steps: [
  { title: 'Open Transactions', at: 6, observed: 'All 1,284 transactions' },
  { title: 'Add two filters', at: 11, observed: '6 matches' },
  { title: 'Press Save filter', at: 24, from: 16, observed: 'A name field opens' },
  { title: 'Type “Big dining” and save', at: 36, from: 26, observed: '“Big dining” is listed with its 6 transactions' },
] };
const DELETE: Expectation = { id: 'delete', title: 'Deleting asks for confirmation', steps: [
  { title: 'Click Delete in its menu', at: 145, from: 136, observed: 'A dialog names the filter' },
  { title: 'Press Cancel', at: 149, observed: 'The filter is still there' },
] };
const PHONE: Expectation = { id: 'narrow', title: 'Works at 375 px', steps: [
  { title: 'Make the window 375 px wide', at: 166, from: 154, observed: 'The sidebar becomes a menu' },
  { title: 'Open the saved filter', at: 172, observed: '6 transactions, one per row' },
] };
/** Lab `targets/sizes`. */
const fits = (cutOff: boolean): Expectation => ({ id: 'fits', title: 'Nothing is cut off at this size', steps: [
  { title: 'Open Transactions', at: 154, from: 152, observed: 'The list fills the page' },
  cutOff ? { title: 'Add two filters', at: 160, verdict: 'failed', expected: '“Save filter” stands beside the chips', observed: 'The chips push “Save filter” out of the page. Only “Sa” can be seen.' }
    : { title: 'Add two filters', at: 160, observed: '“Save filter” stands beside the chips' },
] });
const earlier = (list: readonly Expectation[], seconds: number): readonly Expectation[] => list.map(expectation => ({ ...expectation,
  steps: expectation.steps.map(step => ({ ...step, at: step.at - seconds, ...(step.from === undefined ? {} : { from: step.from - seconds }) })) }));
const SHARE: Expectation = { id: 'share', title: 'Shared filters show for teammates', steps: [
  { title: 'Share “Dinners out” with Mika', at: 166, from: 154, observed: 'Mika is listed' },
  { title: 'Sign in as Mika', at: 172, verdict: 'could_not_do', expected: 'Mika sees “Dinners out” in her sidebar', reason: 'There is no sign-in for Mika, so it stopped here.' },
] };
const EXPORT: Expectation = { id: 'export', title: 'The export keeps the filter', steps: [
  { title: 'Export as CSV', at: 0, verdict: 'not_run', reason: 'It needs Mika’s sign-in first.' },
] };

/** A round sent through chosen features (QA lab `qmap`): each is one scenario, one never reached has no step. */
const oneAfterAnother = (feature: Expectation, after: number): Expectation => ({ ...feature,
  steps: feature.steps.map((step, index) => ({ ...step, from: (index === 0 ? after : feature.steps[index - 1]!.at) + 1 })) });
const KEEP_FILTER: Expectation = oneAfterAnother({ id: 'filter', title: 'Keep a filter', reason: 'This change is about it', steps: [
  { title: 'Open “Big dining”', at: 12, observed: 'Its 6 payments' },
  { title: 'Reload the page', at: 27, observed: 'The same 6 payments' },
  { title: 'Reload it once more', at: 41, observed: 'Still the same 6 payments' },
] }, 5);
const FIND_PAYMENT: Expectation = oneAfterAnother({ id: 'find', title: 'Find a payment', reason: 'Uses the same list', steps: [
  { title: 'Type “sushi” into the search field', at: 58, observed: 'Three payments, each with the word in it' },
  { title: 'Empty the field', at: 74, observed: 'The 6 payments are back' },
] }, 48);
const exportAt = (press: number, download: number): Expectation => oneAfterAnother({ id: 'export', title: 'Take a month as a file', reason: 'Takes what the filter shows', steps: [
  { title: 'Press Export', at: press, observed: 'A window with the 6 payments' },
  { title: 'Press Download', at: download, verdict: 'could_not_do', expected: 'A file with the 6 payments', reason: 'Ledger asked for a password.',
    observed: 'Ledger asks for a password. ledger-dev has none, so Claude stopped here.' },
] }, press - 18);
const SIGN_IN: Expectation = oneAfterAnother({ id: 'signin', title: 'Sign in', reason: 'added_by_person', steps: [
  { title: 'Type the email and password', at: 99, observed: 'Both fields are filled' },
  { title: 'Press Sign in', at: 108, observed: 'The payments are on the screen' },
] }, 92);
const never = (feature: Expectation): Expectation => ({ ...feature, steps: [] });
const STORIES = {
  failed: { expectations: [SAVE, RENAME, DELETE, PHONE], seconds: 192, partialSeconds: 72 },
  passed: { expectations: [SAVE, RENAME_WORKS, DELETE, PHONE], seconds: 192, partialSeconds: 72 },
  blocked: { expectations: [SAVE, RENAME, DELETE, SHARE, EXPORT], seconds: 192, partialSeconds: 72 },
  features: { expectations: [KEEP_FILTER, FIND_PAYMENT, exportAt(96, 121)], seconds: 143, partialSeconds: 80 },
  features_missed: { expectations: [KEEP_FILTER, never(FIND_PAYMENT), exportAt(63, 88), SIGN_IN], seconds: 130, partialSeconds: 80 },
  features_none: { expectations: [KEEP_FILTER, FIND_PAYMENT, exportAt(96, 121)].map(never), seconds: 0, partialSeconds: 0 },
} as const satisfies Record<string, Readonly<{ expectations: readonly Expectation[]; seconds: number; partialSeconds: number }>>;
const EXPORT_UNSEEN = 'Export asks for a password that ledger-dev doesn’t have. The file was never made, so nobody looked into it.';
const NOT_COVERED: Readonly<Partial<Record<keyof typeof STORIES, readonly string[]>>> = {
  features: [EXPORT_UNSEEN],
  features_missed: [EXPORT_UNSEEN, 'Claude ended before it got to “Find a payment”. Nothing here says whether that works.'],
  features_none: ['localhost:5173 didn’t answer. Claude never saw Ledger, so nothing here says whether it works.'],
};

/** A tester's report on the Ledger app's saved filters (QA lab `report`): the story the specimen and the tests share. */
export function buildReviewTryItReportFixture(options: Readonly<{
  story?: keyof typeof STORIES;
  recording?: 'complete' | 'partial' | 'unavailable';
  /** Why it is missing or stops early. Absent as in an older report. */
  outcomeReason?: ReviewTryItReportV1['recordings'][number]['outcomeReason'];
  /** Another place the same steps were tried on, where everything worked. */
  phone?: boolean;
  /** One try at three browser sizes instead: on the tablet something is cut off, and the phone left one expectation out. */
  sizes?: boolean;
  recordingId?: string;
  /** The steps the Browser checked; every other step is then only the tester's word. Absent as in an older report. */
  checked?: readonly string[];
  /** The run kept the names of the app, the saved sign-in and the computer, and the page of every step. */
  named?: boolean;
}> = {}): ReviewTryItReportV1 {
  const { checked, story = 'failed', recording = 'complete', recordingId = 'recording-1' } = options;
  const { expectations, partialSeconds, seconds }: Readonly<{ expectations: readonly Expectation[]; seconds: number; partialSeconds: number }> = STORIES[story];
  const lastSecond = recording === 'partial' ? partialSeconds : seconds;
  const recorded = (step: Tried) => recording !== 'unavailable' && step.verdict !== 'not_run' && step.at <= lastSecond;
  const chapterId = (targetId: string, expectation: Expectation, index: number) => `${targetId}:${expectation.id}:${index}`;
  const stepsOn = (targetId: string, list: readonly Expectation[]): ReviewTryItStepResultV1[] => list.flatMap(expectation => expectation.steps.map((step, index) => ({
    scenarioId: expectation.id, stepId: `${expectation.id}-${index + 1}`, targetId, occurrence: 1, attempt: 1,
    title: step.title, verdict: step.verdict ?? 'passed', ...(options.named ? { pageUrl: 'http://localhost:5173/transactions' } : {}),
    ...(checked?.includes(`${expectation.id}-${index + 1}`)
      ? { verification: 'checked' as const, decidingChapterId: chapterId(targetId, expectation, index) }
      : checked ? { verification: 'self_reported' as const } : {}),
    ...(step.expected ? { expected: step.expected } : {}),
    ...(step.observed ? { observed: step.observed } : {}), ...(step.reason ? { reason: step.reason } : {}),
    actions: expectation === list[0] && index === 0 ? [{ requestId: `${targetId}:open`, actionId: 'browser.automation.navigate',
      input: { url: 'http://localhost:5173/transactions' }, status: 'succeeded' as const }] : [],
    moments: recorded(step) ? [{ recordingId: `${recordingId}:${targetId}`, chapterId: chapterId(targetId, expectation, index) }] : [],
  })));
  const recordingOn = (targetId: string, list: readonly Expectation[]): ReviewTryItReportV1['recordings'][number] => ({
    recordingId: `${recordingId}:${targetId}`, targetId, coverage: recording, ...(options.outcomeReason ? { outcomeReason: options.outcomeReason } : {}),
    ...(recording === 'unavailable' ? {} : { sessionId: 'tester-session', durationMs: lastSecond * 1000,
      mediaRef: { refKind: 'sessionMedia' as const, mediaId: `${recordingId}:${targetId}`, mediaKind: 'video' as const, mimeType: 'video/mp4', sizeBytes: 1_200_000 } }),
    chapters: list.flatMap(expectation => expectation.steps.flatMap((step, index) => recorded(step) ? [{ v: 1 as const, chapterId: chapterId(targetId, expectation, index),
      startOffsetMs: Math.max(0, step.from ?? step.at - 2) * 1000, endOffsetMs: step.at * 1000, actionKind: checked?.includes(`${expectation.id}-${index + 1}`) ? 'check' : 'click',
      status: 'succeeded' as const, requesterClass: 'agent' as const, diagnosticsRefs: [] }] : [])),
  });
  const phoneExpectations = [SAVE, RENAME_WORKS];
  const places = options.sizes ? [
    { targetId: 'desktop', list: [SAVE, RENAME_WORKS, DELETE, fits(false)] },
    { targetId: 'tablet', list: earlier([SAVE, RENAME_WORKS, DELETE, fits(true)], 3) },
    { targetId: 'phone', list: earlier([SAVE, RENAME_WORKS, fits(false)], 1) },
  ] as const : null;
  return { v: 1, ...(options.named ? { appName: 'ledger-web', signInName: 'ledger-dev', machineName: 'MacBook Pro' } : {}),
    targets: places ? places.map(({ targetId }) => ({ targetId, kind: 'browser', viewport: { width: BROWSER_VIEWPORT_PRESETS[targetId].width, height: BROWSER_VIEWPORT_PRESETS[targetId].height } }))
      : [{ targetId: 'desktop', kind: 'browser', viewport: { width: 1440, height: 900 } },
      ...(options.phone ? [{ targetId: 'phone', kind: 'browser' as const, viewport: { width: 390, height: 844 } }] : [])],
    scenarios: (places?.[0].list ?? expectations).map(({ id, reason, title }) => ({ scenarioId: id, title, ...(reason ? { reason } : {}) })),
    steps: places ? places.flatMap(({ targetId, list }) => stepsOn(targetId, list)) : [...stepsOn('desktop', expectations), ...(options.phone ? stepsOn('phone', phoneExpectations) : [])],
    recordings: places ? places.map(({ targetId, list }) => recordingOn(targetId, list)) : [recordingOn('desktop', expectations), ...(options.phone ? [recordingOn('phone', phoneExpectations)] : [])],
    notCovered: [...NOT_COVERED[story] ?? ['Filters shared with a teammate: only one account could sign in.', 'Safari and Firefox.']],
  };
}

/** Round 2 of that story after "Failed only": the rename was tried again, and everything else kept its result and recording from round 1. */
export function buildReviewTryItRetriedFixture(options: Readonly<{ reviewId?: string; reviewerId?: string; named?: boolean }> = {}): ReviewTryItReportV1 {
  const { named, reviewerId = 'qa', reviewId = 'review' } = options;
  const first = buildReviewTryItReportFixture({ named });
  const again = buildReviewTryItReportFixture({ story: 'passed', recordingId: 'recording-2', named });
  const kept = first.steps.filter(step => step.scenarioId !== 'rename').map(step => ({ ...step, carriedFrom: { reviewId, roundOrdinal: 1, reviewerId,
    scenarioId: step.scenarioId, stepId: step.stepId, targetId: step.targetId, occurrence: step.occurrence, attempt: step.attempt } }));
  return { ...again, steps: [...kept, ...again.steps.filter(step => step.scenarioId === 'rename')], recordings: [...again.recordings, ...first.recordings] };
}

type Missing = Extract<ReviewBeforeAfterReadV1['steps'][number]['before'], { kind: 'unavailable' }>['reason'];
export const REVIEW_COMPARISON_FIXTURE = { runId: 'run-1', baseUrl: 'http://localhost:5174/transactions' } as const;

/** The same steps repeated on the app before the change: each step's moment in the one film, or why it has none. */
export function buildReviewBeforeAfterFixture(report: ReviewTryItReportV1, options: Readonly<{
  /** Reasons by step; `all` stands for every other one. */
  missing?: Readonly<Record<string, Missing>>;
  state?: Extract<ReviewBeforeAfterReadV1['base'], { run: unknown }>['run']['state'];
  /** What ran there, where it is known. */
  revision?: string;
}> = {}): ReviewBeforeAfterReadV1 {
  const { missing = {}, revision = null, state = 'succeeded' } = options;
  return { base: { url: REVIEW_COMPARISON_FIXTURE.baseUrl, revision, run: { id: REVIEW_COMPARISON_FIXTURE.runId, state } },
    steps: report.steps.map(({ scenarioId, stepId, targetId, occurrence, attempt }, index) => {
      const reason = missing[stepId] ?? missing.all;
      return { address: { scenarioId, stepId, targetId, occurrence, attempt }, after: { kind: 'unavailable', reason: 'capture_unavailable' },
        before: reason ? { kind: 'unavailable', reason } : { kind: 'workflow_film', invocationId: 'invocation-1',
          download: { blobId: 'film-blob', mime: 'video/webm', sizeBytes: 16, sha256: 'a'.repeat(64) } as never, startMs: index * 1000, atMs: index * 1000 + 500 } };
    }) };
}
