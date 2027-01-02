import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import type { ReviewTryItReportV1, ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { captureWorkflowReviewV1, readReviewReplayOperand, type ReviewCapturedRequest } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';

import { momentKey, ReviewTestSheetView, type ReviewTestClient, type ReviewTestSheetProps } from '@/components/reviews/keepTest/ReviewTestSheet';
import type { ReviewTestTrial, ReviewTestTrials, ReviewTestTry, ReviewTestTryStep } from '@/components/reviews/keepTest/useReviewTestTrials';
import { projectTryItExpectations, readTryItMoment, type TryItTester } from '@/components/reviews/tryIt/tryItReport';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { describeWorkflowInvocationLifecycle } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';

type Action = ReviewTryItStepResultV1['actions'][number];
const LIFETIME: ServerAccountScopeLifetime = { scope: { serverId: 'dev-specimen', accountId: 'dev-specimen' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
const CHECKOUT = { machineId: 'macbook-pro', directory: '/Users/ana/code/ledger', workspaceRefId: 'ledger' };

const recorded = (actionKind: string, payload: Record<string, string | number | boolean | Record<string, string | number>>): Action => ({
  requestId: `${actionKind}:${JSON.stringify(payload)}`, actionId: `browser.automation.${actionKind}`, status: 'succeeded',
  input: { v: 1, automationRequestId: 'specimen', browserSessionId: 'tester', viewId: 'tester', navigationGeneration: 1, requestedBy: 'agent',
    requesterRef: { kind: 'session', id: 'tester' }, actionKind, timeoutMs: 1000, payload } });
const foundAgain = (actionKind: string, payload: Parameters<typeof recorded>[1]): ReviewCapturedRequest => {
  const request = BrowserAutomationActionRequestV1Schema.parse(recorded(actionKind, payload).input);
  return { request, operand: readReviewReplayOperand(request) ?? null };
};
const check = (locator: string, value: string) => recorded('check', { locator, expect: { kind: 'text', match: 'contains', value } });
/** What the tester's browser recorded for the Ledger story; a step left out here has nothing that can be replayed. */
const RECORDED: Readonly<Record<string, readonly Action[]>> = {
  'save-1': [recorded('navigate', { url: 'http://localhost:5173/transactions' }), check('main h1', 'All transactions')],
  'save-2': [recorded('click', { locator: 'text=Dining' }), recorded('click', { locator: 'text=Over $40' }), check('main h1', '6 transactions')],
  'save-3': [recorded('click', { locator: 'text=Save filter' })],
  'save-4': [recorded('type', { locator: 'label=Name', text: 'Big dining' }), check('nav', 'Big dining')],
  'rename-1': [recorded('navigate', { url: 'http://localhost:5173/transactions' }), check('main h1', '6 transactions')],
  'rename-2': [recorded('click', { locator: 'text=Rename' })],
  'rename-3': [recorded('type', { locator: 'label=Name', text: 'Dinners out' })],
  // The tester's host never records a pressed key.
  'rename-4': [{ requestId: 'press', actionId: 'browser.automation.press', status: 'succeeded' }, check('main h1', '6 transactions')],
  'rename-5': [recorded('navigate', { url: 'http://localhost:5173/transactions' }), check('main h1', '6 transactions')],
  'delete-1': [recorded('click', { locator: 'text=Delete' }), check('dialog', 'Big dining')],
  'delete-2': [recorded('click', { locator: 'text=Cancel' })],
  'narrow-2': [recorded('click', { locator: 'text=Big dining' }), check('main', '6 transactions')],
  'share-1': [recorded('click', { locator: 'text=Share' })],
  'share-2': [{ requestId: 'secret', actionId: 'browser.automation.secret.fill', status: 'succeeded' }],
};
const withActions = (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report,
  steps: report.steps.map(step => {
    const actions = [...RECORDED[step.stepId] ?? []];
    // The host replaces the tester's words with what the check looked for.
    return { ...step, actions, ...(step.expected || !actions.some(action => action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1) ? {} : { expected: step.observed }) };
  }) });
/** A field the tester's host didn't recognise: what was typed there is kept back. */
const typedUnknown = (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, steps: report.steps.map(step => step.stepId !== 'rename-3' ? step
  : { ...step, actions: [{ requestId: 'typed', actionId: 'browser.automation.type', status: 'succeeded' }] }) });
/** What the Review holds of typed text is only that something was left out, and whether the page protected it. */
const typedWithheld = (protection: 'protected' | 'unobserved') => (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, steps: withoutKeys(report).steps.map(step => step.stepId !== 'rename-3' ? step
  : { ...step, actions: [{ requestId: 'typed', actionId: 'browser.automation.type', status: 'succeeded', withheldOperand: { protection } }] }) });
const pressedKeys = (protection: 'protected' | 'unobserved', keys = '7391') => (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, steps: withoutKeys(report).steps.map(step => step.stepId !== 'rename-3' ? step
  : { ...step, title: 'Enter the PIN', actions: [...keys].map((_, index) => ({ requestId: String(index), actionId: 'browser.automation.press', status: 'succeeded', withheldOperand: { protection } })) }) });
/** The tester says what went wrong, or what it came to, and no check of the page was recorded. */
const unchecked = (report: ReviewTryItReportV1): ReviewTryItReportV1 => { const all = withoutKeys(report); return { ...all, steps: all.steps.map(step => ({ ...step, verification: 'self_reported',
  actions: [...step.actions.filter(action => action.actionId !== BROWSER_AUTOMATION_CHECK_ACTION_ID_V1), ...(step.verdict === 'failed' ? [recorded('click', { locator: 'text=Big dining' })] : [])] })) }; };
const saidOnly = (report: ReviewTryItReportV1): ReviewTryItReportV1 => { const all = withoutKeys(report); const said = unchecked(report);
  return { ...all, steps: all.steps.map((step, index) => step.verdict === 'failed' ? said.steps[index]! : step) }; };
/** One step that opens, types and expects something, and fails: everything a row can say. */
const inOneStep = (report: ReviewTryItReportV1): ReviewTryItReportV1 => { const all = withoutKeys(report); return { ...all, steps: all.steps.map(step => step.stepId !== 'rename-4' ? step
  : { ...step, title: 'Rename it in its settings', verdict: 'failed', verification: 'checked', expected: 'It keeps its 6 transactions', actions: [check('nav', 'Dinners out'), recorded('type', { locator: 'label=Name', text: 'Dinners out' }),
    recorded('navigate', { url: 'http://localhost:5173/filters/1/settings' })] }) }; };
/** Nor did the tester say what to expect. */
const unsaid = (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, steps: unchecked(report).steps.map(({ expected: _, ...step }) => step) });
const twoSecrets = (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, steps: report.steps.map(step => step.scenarioId !== 'share' ? step
  : { ...step, actions: [...RECORDED['share-2']!, check('main', 'Shared')] }) });
/** The same run with buttons pressed where the tester used keys: every step can be replayed. */
const withoutKeys = (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, steps: report.steps.map(step => {
  const actions = step.actions.filter(action => action.input !== undefined);
  return { ...step, actions: actions.length > 0 ? actions : [check('main', 'Big dining')] };
}) });
const testers = (options: Parameters<typeof buildReviewTryItReportFixture>[0], change: (report: ReviewTryItReportV1) => ReviewTryItReportV1 = report => report): readonly TryItTester[] =>
  [{ rowId: 'qa', name: 'QA', agentId: 'claude', model: null, finishedAt: Date.now() - 180_000, report: change(withActions(buildReviewTryItReportFixture(options))) }];
/** What was tried are features of the app's map. */
const chosen = (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, scenarios: report.scenarios.map(scenario => ({ ...scenario, reason: 'You chose it' })) });
const onSimulator = (report: ReviewTryItReportV1): ReviewTryItReportV1 => ({ ...report, targets: report.targets.map(target => ({ ...target, kind: 'simulator' })) });

type Answer = 'saved' | 'pending' | Refusal;
type Refusal = keyof typeof REFUSALS;
type Scene = Readonly<{ testers: readonly TryItTester[]; onlyKey?: string; account?: true; pictures?: false; capture?: 'loading' | Refusal; answer?: Answer;
  /** The tester's Session still has the text that was typed. */
  found?: string;
  /** It was pressed key by key. */
  keys?: true;
  /** What naming the saved tests in their features' pages comes to, by their order; linked where nothing is said. */
  links?: readonly (SpecimenLink | undefined)[];
  /** What trying a test comes to, by its place in the list; it passes where nothing is said. */
  tried?: readonly Tried[] }>;
type SpecimenLink = 'refused' | 'changed' | 'trying';
type Tried = 'passed' | 'running' | 'waits' | 'reviewed' | 'elsewhere' | 'gone' | 'unopened' | 'refused';
const SCENES: Readonly<Record<string, Scene>> = {
  one: { testers: testers({ story: 'passed' }), onlyKey: 'save' },
  many: { testers: testers({ story: 'passed' }) },
  failed: { testers: testers({}) },
  undecided: { testers: testers({ story: 'passed' }), onlyKey: 'rename' },
  withheld: { testers: testers({ story: 'passed' }, typedUnknown), onlyKey: 'rename' },
  unproven: { testers: testers({}, saidOnly), onlyKey: 'rename' },
  unchecked: { testers: testers({ story: 'passed' }, unchecked), onlyKey: 'save' },
  unsaid: { testers: testers({ story: 'passed' }, unsaid), onlyKey: 'save' },
  facts: { testers: testers({}, inOneStep), onlyKey: 'rename', tried: ['reviewed'] },
  text: { testers: testers({ story: 'passed' }, typedWithheld('unobserved')), onlyKey: 'rename', found: 'Dinners out & takeaway' },
  pin: { testers: testers({ story: 'passed' }, pressedKeys('unobserved')), onlyKey: 'rename', found: '7391', keys: true },
  spaces: { testers: testers({ story: 'passed' }, pressedKeys('unobserved', '73 91')), onlyKey: 'rename', found: '73 91', keys: true },
  'space-only': { testers: testers({ story: 'passed' }, pressedKeys('unobserved', ' ')), onlyKey: 'rename', found: ' ', keys: true },
  'pin-protected': { testers: testers({ story: 'passed' }, pressedKeys('protected')), onlyKey: 'rename' },
  protected: { testers: testers({ story: 'passed' }, typedWithheld('protected')), onlyKey: 'rename' },
  unreadable: { testers: testers({ story: 'passed' }, typedWithheld('unobserved')), onlyKey: 'rename' },
  secret: { testers: testers({ story: 'blocked' }), onlyKey: 'share' },
  secrets: { testers: testers({ story: 'blocked' }, twoSecrets), onlyKey: 'share' },
  account: { testers: testers({ story: 'passed' }), onlyKey: 'save', account: true },
  'no-pictures': { testers: testers({ story: 'passed', recording: 'unavailable' }), pictures: false },
  taken: { testers: testers({ story: 'passed' }), onlyKey: 'save', answer: 'taken' },
  'no-edit': { testers: testers({ story: 'passed' }), onlyKey: 'save', answer: 'no-edit' },
  unreachable: { testers: testers({ story: 'passed' }), onlyKey: 'save', answer: 'unreachable' },
  saving: { testers: testers({ story: 'passed' }), onlyKey: 'save', answer: 'pending' },
  loading: { testers: testers({ story: 'passed' }), capture: 'loading' },
  'read-failed': { testers: testers({ story: 'passed' }), capture: 'unreachable' },
  'read-gone': { testers: testers({ story: 'passed' }), capture: 'gone' },
  'read-no-access': { testers: testers({ story: 'passed' }), capture: 'no-edit' },
  ready: { testers: testers({ story: 'passed' }, withoutKeys) },
  trying: { testers: testers({ story: 'passed' }), onlyKey: 'save', tried: ['running'] },
  waits: { testers: testers({ story: 'passed' }), onlyKey: 'save', tried: ['waits'] },
  reviewed: { testers: testers({}, withoutKeys), onlyKey: 'rename', tried: ['reviewed'] },
  fixed: { testers: testers({}, withoutKeys), onlyKey: 'rename' },
  elsewhere: { testers: testers({ story: 'passed' }), onlyKey: 'save', tried: ['elsewhere'] },
  gone: { testers: testers({ story: 'passed' }), onlyKey: 'save', tried: ['gone'] },
  unopened: { testers: testers({ story: 'passed' }), onlyKey: 'save', tried: ['unopened'] },
  refused: { testers: testers({ story: 'passed' }), onlyKey: 'save', tried: ['refused'] },
  'trying-many': { testers: testers({ story: 'passed' }, withoutKeys), tried: ['passed', 'running'] },
  'tried-many': { testers: testers({ story: 'passed' }, withoutKeys), tried: ['passed', 'elsewhere'] },
  nothing: { testers: testers({ story: 'passed' }, onSimulator), onlyKey: 'rename' },
  linked: { testers: testers({ story: 'passed' }, chosen), onlyKey: 'save' },
  'link-failed': { testers: testers({ story: 'passed' }, chosen), onlyKey: 'save', links: ['refused', 'refused'] },
  'link-trying': { testers: testers({ story: 'passed' }, chosen), onlyKey: 'save', links: ['refused', 'trying'] },
  'link-many': { testers: testers({ story: 'passed' }, report => chosen(withoutKeys(report))), links: [undefined, 'changed'] },
  'link-outside': { testers: testers({ story: 'passed' }, chosen), onlyKey: 'save', account: true },
};

const REFUSALS = { taken: ['currentness_conflict', { errorCode: 'expected_file_absent' }], 'no-edit': ['permission_denied', undefined],
  unreachable: ['machine_unreachable', undefined], gone: ['review_not_found', undefined] } as const;
/** The refusal as the Action client hands it over. */
const refusal = (kind: Refusal): WorkflowActionError => {
  const [errorCode, details] = REFUSALS[kind];
  return new WorkflowActionError({ message: errorCode, rawCode: errorCode, rawDetails: details, actionFailure: { ok: false, error: errorCode, errorCode, ...(details ? { details } : {}) } });
};
const refuse = (kind: Refusal): never => { throw refusal(kind); };
const never = () => new Promise<never>(() => {});

const STEP_MS = [1400, 2100, 900, 1600, 1200];
/** A try as it stands on its way, or as it ended, after `reached` steps. */
function specimenTrial(tried: ReviewTestTry, came: Tried): ReviewTestTrial {
  const keys = [...new Set(tried.stepOf.values())];
  const all = came === 'passed';
  const reached = all ? keys.length : came === 'unopened' ? 0 : came === 'reviewed' ? keys.length - 2 : came === 'elsewhere' ? 1 : Math.min(2, keys.length - 1);
  const live = came === 'running' || came === 'waits';
  const steps = keys.map((key, index): [string, ReviewTestTryStep] => [key, { ms: STEP_MS[index % STEP_MS.length]!,
    mark: index < reached ? 'passed' : index > reached || came === 'unopened' ? live ? 'waiting' : 'not_run' : live ? 'running' : 'failed' }]);
  const failed = !all && !live && came !== 'unopened';
  return { runId: 'specimen', outcome: live ? null : all ? 'passed' : failed ? 'failed' : 'unfinished', steps: new Map(steps), failedStep: failed ? keys[reached]! : null, reachedCheck: failed && came !== 'gone',
    seen: came === 'reviewed' ? '1,284 transactions' : came === 'elsewhere' ? '4 transactions' : null, reason: null, notOpened: came === 'unopened', notOnPage: came === 'gone',
    waits: came === 'waits' ? { label: describeWorkflowInvocationLifecycle('waiting_for_approval').label, stepKey: keys[reached]! } : null,
    ms: steps.reduce((total, [, step]) => total + (step.mark === 'passed' || step.mark === 'failed' ? step.ms : 0), 0) };
}

/** Trying, with its end already there: only what the scene leaves running still runs. */
const specimenTrials = (scene: Scene): ReviewTestClient['useTrials'] => function useSpecimenTrials() {
  const [tries, setTries] = React.useState<readonly ReviewTestTry[]>([]);
  return React.useMemo((): ReviewTestTrials => {
    const came = (index: number): Tried => scene.tried?.[index] ?? 'passed';
    const at = tries.findIndex((_, index) => came(index) === 'running' || came(index) === 'waits');
    const refused = tries.length > 0 && came(0) === 'refused';
    return { current: at < 0 ? null : tries[at]!.id, waiting: new Set(at < 0 ? [] : tries.slice(at + 1).map(({ id }) => id)),
      of: id => {
        const index = tries.findIndex(item => item.id === id);
        return index < 0 || refused || at >= 0 && index > at ? null : specimenTrial(tries[index]!, came(index));
      },
      start: setTries, stop: () => setTries([]), forget: id => setTries(current => current.filter(item => item.id !== id)),
      problem: refused ? resolveWorkflowProblemPresentation(refusal('unreachable')) : null };
  }, [tries]);
};

function specimenClient(scene: Scene): ReviewTestClient {
  let links = 0;
  return {
    link: async () => {
      const came = scene.links?.[links++];
      if (came === 'trying') return never();
      return came ? { state: 'failed', reason: t(came === 'changed' ? 'reviewTests.featureChanged' : 'errors.permissionDenied') } : { state: 'linked' };
    },
    useTrials: specimenTrials(scene),
    capture: async request => {
      if (scene.capture === 'loading') return never();
      if (scene.capture) return refuse(scene.capture);
      const { drafts } = captureWorkflowReviewV1(request, scene.testers[0]!.report, new Map(scene.testers[0]!.report.steps.flatMap(step =>
        step.actions.flatMap(action => action.withheldOperand && scene.found ? [[action, scene.keys ? foundAgain('press', { key: scene.found[Number(action.requestId)]! }) : foundAgain('type', { locator: 'label=Name', text: scene.found })] as const] : []))));
      return { drafts, prepareEditorEntry: () => null };
    },
    allocate: async () => 'specimen-test',
    read: async () => `kind: happier.workflow
version: 1
title: Saving a filter
definition:
  blocks:
    - id: open_transactions
      kind: action
      name: Open Transactions
`,
    save: async ({ to }) => {
      const answer = scene.answer ?? 'saved';
      if (answer === 'pending') return never();
      if (answer !== 'saved') return refuse(answer);
      return to.kind === 'repository' ? { kind: 'repository', path: to.path, workflow: `repo:${to.path}`, project: to.project }
        : { kind: 'account', definitionId: to.definitionId, revision: { headerVersion: 1, bodyVersion: 1 } };
    },
  };
}

/** The Ledger page as the recording showed it, small enough to be drawn here. */
function page(rows: number, title: string): string {
  const lines = Array.from({ length: rows }, (_, index) => `<rect x="104" y="${72 + index * 15}" width="${70 + (index * 23) % 50}" height="4" rx="2" fill="#8a8f98"/><rect x="286" y="${72 + index * 15}" width="22" height="4" rx="2" fill="#2f3137"/>`).join('');
  return `data:image/svg+xml;utf8,${`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#fff"/><rect width="320" height="22" fill="#f6f7f9"/><rect x="10" y="7" width="8" height="8" rx="2" fill="#3b6ef5"/><rect y="22" width="88" height="178" fill="#f6f7f9"/><rect x="10" y="38" width="52" height="4" rx="2" fill="#a5aab3"/><rect x="10" y="52" width="60" height="4" rx="2" fill="#a5aab3"/><rect x="6" y="62" width="76" height="14" rx="4" fill="#dfe7ff"/><rect x="12" y="67" width="44" height="4" rx="2" fill="#3b6ef5"/><text x="104" y="46" font-family="sans-serif" font-size="13" font-weight="700" fill="#16181d">${title}</text>${lines}</svg>`}`;
}

function specimenPictures(scene: Scene): ReadonlyMap<string, string> {
  if (scene.pictures === false) return new Map();
  return new Map(projectTryItExpectations(scene.testers).flatMap(({ results }) => results.flatMap(result => result.steps.flatMap((step): [string, string][] => {
    const moment = readTryItMoment(result.tester.report, step);
    return moment && moment.stillAtMs !== null ? [[momentKey(moment.recording.recordingId, moment.stillAtMs), page(step.stepId === 'save-1' ? 8 : 6, step.stepId.startsWith('rename') && step.stepId > 'rename-3' ? 'Dinners out' : 'Big dining')]] : [];
  }))));
}

function SpecimenSheet(props: CustomModalInjectedProps & Readonly<{ scene: string }>) {
  const scene = SCENES[props.scene] ?? SCENES.one!;
  const client = React.useMemo(() => specimenClient(scene), [scene]);
  const pictures = React.useMemo(() => specimenPictures(scene), [scene]);
  const sheet: ReviewTestSheetProps = { reviewId: 'specimen-review', roundOrdinal: 1, testers: scene.testers, onlyKey: scene.onlyKey,
    checkout: scene.account ? null : CHECKOUT, lifetime: LIFETIME };
  return <ReviewTestSheetView {...sheet} setChrome={props.setChrome} onClose={props.onClose} client={client} pictures={pictures} />;
}

/** Dev-only: "Save as test" of a Review's QA report (QA lab `qsave`), on the lab's Ledger story. Nothing is saved. */
export function ReviewTestSheetSpecimen(props: Readonly<{ scene: string }>) {
  const { scene } = props;
  const open = React.useCallback(() => {
    Modal.show({ component: SpecimenSheet, props: { scene }, chrome: { kind: 'card', header: 'question', title: t('reviewTests.title', { count: SCENES[scene]?.onlyKey ? 1 : 2 }),
      phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' } } });
  }, [scene]);
  React.useEffect(open, [open]);
  return <View testID="review-test-specimen" style={styles.root}><RoundButton title={t('reviewTests.title', { count: 2 })} onPress={open} /></View>;
}

const styles = StyleSheet.create(theme => ({ root: { padding: theme.space.s24, alignItems: 'flex-start' } }));
