import * as React from 'react';
import { View } from 'react-native';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { ReviewDetailView, type ReviewDetailTabId } from '@/components/reviews/detail/ReviewDetailView';
import { ReviewTryItReport, type ReviewTryItReportProps } from '@/components/reviews/tryIt/ReviewTryItReport';
import { ReviewTryItAdded } from '@/components/reviews/tryIt/ReviewTryItAdded';
import { ReviewTryItShortcuts } from '@/components/reviews/tryIt/ReviewTryItShortcuts';
import { reviewHeadFacts } from '@/components/reviews/detail/reviewGlance';
import { countTryIt, projectTryItExpectations, testersOf, type TryItTester } from '@/components/reviews/tryIt/tryItReport';
import { writeTryItStepRouteParam } from '@/components/reviews/tryIt/tryItStepRoute';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { tryItFact } from '@/components/reviews/tryIt/tryItWords';
import { createPagePinnedBarSlot, PagePinnedBarHost, PagePinnedBarSlotContext } from '@/components/ui/layout/PagePinnedBarSlot';
import { buildReviewBeforeAfterFixture, buildReviewTryItReportFixture, buildReviewTryItRetriedFixture, REVIEW_COMPARISON_FIXTURE } from '@/dev/testkit/fixtures/reviewTryIt';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { Stack } from '@/components/appShell/workspace/destinationRoute';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const NOW = Date.now();
const LIFETIME: ServerAccountScopeLifetime = { scope: { serverId: 'dev-specimen', accountId: 'dev-specimen' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
const tester = (rowId: string, name: string, options: Parameters<typeof buildReviewTryItReportFixture>[0], agentId: TryItTester['agentId'] = null): TryItTester =>
  ({ rowId, name, agentId, model: 'Claude Sonnet 5', finishedAt: NOW - 180_000, report: buildReviewTryItReportFixture(options) });
const SCENES: Readonly<Record<string, readonly TryItTester[]>> = {
  'qa-failed': [tester('qa', 'QA', {})],
  'qa-again': [tester('qa', 'QA', { named: true })],
  'qa-round2': [{ ...tester('qa', 'QA', {}), report: buildReviewTryItRetriedFixture({ named: true }) }],
  'qa-passed': [tester('qa', 'QA', { story: 'passed' })],
  'qa-told': [tester('qa', 'QA', { story: 'passed', checked: ['rename-4', 'rename-5', 'delete-2'] })],
  'qa-told-failed': [tester('qa', 'QA', { checked: ['save-4', 'rename-5'] })],
  'qa-blocked': [tester('qa', 'QA', { story: 'blocked' })],
  'qa-norec': [tester('qa', 'QA', { recording: 'unavailable' })],
  'qa-partial': [tester('qa', 'QA', { recording: 'partial' })],
  'qa-targets': [tester('qa', 'QA', { phone: true })],
  'qa-testers': [tester('qa', 'QA', {}, 'claude'), tester('codex', 'Codex', { story: 'passed', recordingId: 'recording-2' }, 'codex')],
  'qa-testers2': [tester('qa', 'QA', {}, 'claude'), tester('codex', 'Codex', { recordingId: 'recording-2' }, 'codex')],
};
type Compare = NonNullable<ReviewTryItReportProps['compare']>;
/** What the app before the change shows, in the lab's story: saved filters aren't there yet. */
const BEFORE: Parameters<typeof buildReviewBeforeAfterFixture>[1] = { missing: { 'save-2': 'needs_saved_secret', 'save-3': 'selector_not_found', 'rename-1': 'selector_not_found', 'rename-2': 'selector_not_found',
  'rename-3': 'timed_out', 'delete-1': 'policy_denied', 'delete-2': 'retention_limit' } };
const compareWith = (options: Parameters<typeof buildReviewBeforeAfterFixture>[1]): Compare => ({
  read: async () => ({ ok: true, value: buildReviewBeforeAfterFixture(SCENES['qa-failed']![0]!.report, options) }),
  start: () => new Promise(resolve => { setTimeout(() => resolve({ ok: false, message: t('errors.pqAccountForeignMachine') }), 1200); }),
  readFilm: async () => { throw new Error('The film is on no computer.'); } });
const comparedReport = (scene = 'qa-failed') => SCENES[scene]!.map(item => ({ ...item, report: { ...item.report, comparison: REVIEW_COMPARISON_FIXTURE } }));
const COMPARISONS: Readonly<Record<string, Readonly<{ compare: Compare; testers?: readonly TryItTester[] }>>> = {
  'qa-compare': { compare: { ...compareWith({ missing: { all: 'not_run' }, state: 'running' }), start: async () => ({ ok: true, link: REVIEW_COMPARISON_FIXTURE }) } },
  'qa-compare-refused': { compare: compareWith({}) },
  'qa-compared': { compare: compareWith(BEFORE), testers: comparedReport() },
  'qa-compared-commit': { compare: compareWith({ ...BEFORE, revision: '4f2a91c07be1d2f3a4b5c6d7e8f901234567890a' }), testers: comparedReport() },
  'qa-compared-reader': { compare: { ...compareWith(BEFORE), start: null }, testers: comparedReport() },
  'qa-compare-failed': { compare: compareWith({ missing: { all: 'not_run' }, state: 'failed' }), testers: comparedReport() },
  // Round 2's comparison is still running; round 1 has its own.
  'qa-compare-rounds': { compare: compareWith({ missing: { all: 'not_run' }, state: 'running' }), testers: comparedReport('qa-round2') },
};
const ref = (scenarioId: string, stepId: string) => ({ reviewId: 'specimen-review', roundOrdinal: 1, reviewerId: 'qa', scenarioId, stepId, targetId: 'desktop', occurrence: 1, attempt: 1 });
/** A start here is refused after a moment, so both states can be seen. */
const AGAIN: NonNullable<ReviewTryItReportProps['again']> = { round: 2, code: { commit: 'a5c09e2' }, starting: false,
  start: () => new Promise(resolve => { setTimeout(() => resolve({ ok: false, message: 'You can’t start this from here.' }), 1200); }) };
const AGAIN_3 = { ...AGAIN, round: 3 };
const ROUND_1 = { ordinal: 1, finishedAt: new Date(NOW).setHours(14, 20, 0, 0), commit: '9c1e4b2', outcomes: [{ reviewerId: 'qa', tryIt: buildReviewTryItReportFixture() }] };
const ROUNDS = { current: 2, earlier: [ROUND_1] };
const ROUND_CHOICES = [
  { ordinal: 1, at: ROUND_1.finishedAt, line: joinHappierFacts('9c1e4b2', tryItFact(projectTryItExpectations(testersOf(ROUND_1.outcomes))), t('reviewWalkthrough.detail.findingsCount', { count: 5 })) },
  { ordinal: 2, at: new Date(NOW).setHours(15, 2, 0, 0), line: joinHappierFacts('a5c09e2', tryItFact(projectTryItExpectations(SCENES['qa-round2']!))) },
];
const LINK: NonNullable<ReviewTryItReportProps['linkTo']> = ({ address, reviewerId }) => reviewViewRoute('specimen-review', { step: writeTryItStepRouteParam({ reviewId: 'specimen-review', roundOrdinal: 1, reviewerId, ...address }) });
const CODE = { label: 'This session’s changes', commit: '9c1e4b2' } as const;

/** Dev-only: the Review page's QA tab (QA lab `report`) on the lab's Ledger story. Its recordings are on no computer. */
export function ReviewTryItSpecimen(props: Readonly<{ scene: string }>) {
  const several = props.scene === 'qa-round2' || props.scene === 'qa-compare-rounds';
  const [ordinal, setOrdinal] = React.useState(several ? 2 : 1);
  const second = ordinal === 2;
  const scene = several && !second ? props.scene === 'qa-round2' ? 'qa-failed' : 'qa-compared' : props.scene;
  const comparison = COMPARISONS[scene];
  const testers = comparison?.testers ?? SCENES[scene] ?? SCENES['qa-failed']!;
  const phone = useDeviceType() === 'phone';
  const [pinnedBar] = React.useState(createPagePinnedBarSlot);
  const [tab, setTab] = React.useState<ReviewDetailTabId>('qa');
  const [decision, setDecision] = React.useState<ReviewTryItReportProps['findings'][number]['decision']>(props.scene === 'qa-failed-accepted' ? 'accept' : 'undecided');
  const counts = React.useMemo(() => countTryIt(projectTryItExpectations(testers)), [testers]);
  const findings = React.useMemo((): ReviewTryItReportProps['findings'] => counts.failed === 0 ? [] : [{ rowId: 'finding',
    title: 'Renaming a saved filter shows all 1,284 transactions instead of its 6.', decision, decidable: true, steps: [ref('rename', 'rename-4')] }], [counts.failed, decision]);
  const facts = reviewHeadFacts({ doubleCheck: findings.length > 0 ? { verified: findings.length, total: findings.length } : null, appCheck: tryItFact(projectTryItExpectations(testers)) });
  const glance = findings.length === 0 ? { sentence: t('reviewWalkthrough.detail.glanceNoFindings'), tone: 'quiet' as const, facts }
    : decision === 'undecided' ? { sentence: t('reviewWalkthrough.detail.glanceBlockersFound', { count: findings.length }), tone: 'attention' as const, facts }
    : { sentence: t('reviewWalkthrough.detail.glanceAllDecided'), tone: 'quiet' as const, facts };
  const primary = decision === 'accept' ? { title: t('runPage.review.implementFixes', { count: 1 }), onPress: noop } : null;
  return <PagePinnedBarSlotContext.Provider value={phone ? pinnedBar : null}><View style={{ flex: 1 }}><NavigationTitleChromeProvider showsTitle={phone}><Stack.Screen options={{ headerShown: phone }} />
    <ReviewDetailView title="Add saved filters" primaryAction={primary} subjectIcon="chat-circle" meta={second ? META_2 : META} menu={MENU} glance={glance}
    quality={null} rounds={NO_ROUNDS} roundChoices={several ? ROUND_CHOICES : undefined} selectedRound={ordinal} onSelectRound={setOrdinal} submit={null} qualityReviewerCount={0}
    tabs={[{ id: 'findings' }, { id: 'qa', count: counts.failed + counts.could_not_do || null }, { id: 'changes' }, { id: 'walkthrough' }, { id: 'runs', count: 3 }, { id: 'activity' }]}
    activeTab={tab} onSelectTab={setTab} tabsTrailing={tab === 'qa' && !phone ? <ReviewTryItShortcuts testID="review-try-it:shortcuts" /> : null}>
    {tab === 'qa' && props.scene.startsWith('qa-adding') ? <AddingScene missed={props.scene === 'qa-adding-missed'} /> : tab === 'qa' ? <ReviewTryItReport key={ordinal} title="Add saved filters" testers={testers} findings={findings} focus={null} isActive lifetime={LIFETIME}
      code={second ? { ...CODE, commit: 'a5c09e2' } : CODE} rounds={second ? ROUNDS : undefined} again={several ? AGAIN_3 : AGAIN} compare={comparison?.compare} linkTo={LINK} onDecide={(_id, next) => setDecision(next)} onOpenFinding={() => setTab('findings')} onClose={() => setTab('findings')} onKeepTest={noop} onKeepAll={noop} howToTry={HOW_TO_TRY} /> : null}
  </ReviewDetailView></NavigationTitleChromeProvider>
    {phone ? <PagePinnedBarHost slot={pinnedBar} testID="review-detail:pinned-bar" /> : null}
  </View></PagePinnedBarSlotContext.Provider>;
}

/** While QA works (lab `live`): one expectation added, and the line that takes another; or the round ended first. */
function AddingScene(props: Readonly<{ missed: boolean }>) {
  const { missed } = props;
  const draft = React.useRef({ key: 'specimen', text: '' });
  const [titles, setTitles] = React.useState<readonly string[]>(['Empty sidebar when nothing is saved']);
  const add = React.useCallback(async (title: string) => { setTitles(previous => [...previous, title]); return null; }, []);
  return <ReviewTryItAdded added={{ canAdd: !missed, add, draft, expectations: titles.map((title, index) => ({ scenarioId: `added-${index}`, title, mine: true, missed })) }} />;
}

const noop = () => undefined;
const HOW_TO_TRY: ReviewTryItReportProps['howToTry'] = { app: 'Ledger', folder: '.agents/skills/try-ledger', reason: null, open: noop };
const MENU: React.ComponentProps<typeof ReviewDetailView>['menu'] = [{ id: 'new-round', title: t('reviewWalkthrough.detail.newRound'), onSelect: noop }];
const NO_ROUNDS: React.ComponentProps<typeof ReviewDetailView>['rounds'] = [];
const META: React.ComponentProps<typeof ReviewDetailView>['meta'] = [{ key: 'subject', text: 'This session' }, { key: 'commit', text: '9c1e4b2', mono: true }, { key: 'round', text: 'Round 1' }];
const META_2: typeof META = [META[0]!, { key: 'commit', text: 'a5c09e2', mono: true }, { key: 'round', text: 'Round 2' }];
