import * as React from 'react';
import { View } from 'react-native';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { ReviewDetailView, type ReviewDetailGlance, type ReviewDetailTabId } from '@/components/reviews/detail/ReviewDetailView';
import { ReviewTryItReport, type ReviewTryItReportProps } from '@/components/reviews/tryIt/ReviewTryItReport';
import { ReviewTryItFeatures, type TryItFeatureFace } from '@/components/reviews/tryIt/ReviewTryItFeatures';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ReviewTryItAdded } from '@/components/reviews/tryIt/ReviewTryItAdded';
import { ReviewTryItShortcuts } from '@/components/reviews/tryIt/ReviewTryItShortcuts';
import { reviewHeadFacts } from '@/components/reviews/detail/reviewGlance';
import { countTryIt, projectTryItExpectations, projectTryItRound, testersOf, type TryItTester } from '@/components/reviews/tryIt/tryItReport';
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
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';

const NOW = Date.now();
const LIFETIME: ServerAccountScopeLifetime = { scope: { serverId: 'dev-specimen', accountId: 'dev-specimen' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
const tester = (rowId: string, name: string, options: Parameters<typeof buildReviewTryItReportFixture>[0], agentId: TryItTester['agentId'] = null): TryItTester =>
  ({ rowId, name, agentId, model: 'Claude Sonnet 5', finishedAt: NOW - 180_000, report: buildReviewTryItReportFixture(options) });
const SCENES: Readonly<Record<string, readonly TryItTester[]>> = {
  'qa-failed': [tester('qa', 'QA', {})],
  'qa-again': [tester('qa', 'QA', { named: true })],
  'qa-round2': [{ ...tester('qa', 'QA', {}), report: buildReviewTryItRetriedFixture({ named: true }) }],
  'qa-passed': [tester('qa', 'QA', { story: 'passed' })],
  'qa-saved': [tester('qa', 'QA', { story: 'passed' })],
  'qa-saved-failed': [tester('qa', 'QA', {})],
  'qa-told': [tester('qa', 'QA', { story: 'passed', checked: ['rename-4', 'rename-5', 'delete-2'] })],
  'qa-told-failed': [tester('qa', 'QA', { checked: ['save-4', 'rename-5'] })],
  'qa-blocked': [tester('qa', 'QA', { story: 'blocked' })],
  'qa-norec': [tester('qa', 'QA', { recording: 'unavailable' })],
  'qa-partial': [tester('qa', 'QA', { recording: 'partial' })],
  'qa-targets': [tester('qa', 'QA', { phone: true })],
  'qa-sizes': [tester('qa', 'QA', { sizes: true, named: true })],
  'qa-testers': [tester('qa', 'QA', {}, 'claude'), tester('codex', 'Codex', { story: 'passed', recordingId: 'recording-2' }, 'codex')],
  'qa-testers2': [tester('qa', 'QA', {}, 'claude'), tester('codex', 'Codex', { recordingId: 'recording-2' }, 'codex')],
};
/** Rounds sent through chosen features (QA lab `qmap`). */
const CHOSEN: Readonly<Record<string, readonly TryItTester[]>> = {
  'qa-map-during': [],
  'qa-map-changed': [tester('claude', 'Claude', { story: 'features' }, 'claude')],
  'qa-map-missed': [tester('claude', 'Claude', { story: 'features_missed' }, 'claude')],
  'qa-map-norec': [tester('claude', 'Claude', { story: 'features', recording: 'partial' }, 'claude')],
  'qa-map-one-unread': [tester('claude', 'Claude', { story: 'features' }, 'claude')],
  'qa-map-unread': [tester('claude', 'Claude', { story: 'features' }, 'claude')],
  'qa-map-none': [tester('claude', 'Claude', { story: 'features_none' }, 'claude')],
};
const MAP_ISSUES: Readonly<Record<string, NonNullable<ReviewTryItReportProps['featureRead']>['issue']>> = {
  'qa-map-one-unread': { unreadable: 1, unreadableFiles: ['month-export.md'], othersShown: true },
  'qa-map-unread': {},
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
  const testers = comparison?.testers ?? SCENES[scene] ?? CHOSEN[scene] ?? SCENES['qa-failed']!;
  const chosen = scene in CHOSEN;
  const during = scene === 'qa-map-during';
  const phone = useDeviceType() === 'phone';
  const [pinnedBar] = React.useState(createPagePinnedBarSlot);
  const [tab, setTab] = React.useState<ReviewDetailTabId>(during ? 'findings' : 'qa');
  const [decision, setDecision] = React.useState<ReviewTryItReportProps['findings'][number]['decision']>(props.scene === 'qa-failed-accepted' ? 'accept' : 'undecided');
  const counts = React.useMemo(() => countTryIt(projectTryItExpectations(testers)), [testers]);
  const findings = React.useMemo((): ReviewTryItReportProps['findings'] => counts.failed === 0 ? [] : [{ rowId: 'finding', decision, decidable: true, ...(props.scene === 'qa-sizes'
    ? { title: 'On a tablet the Save filter button is cut off.', steps: [{ ...ref('fits', 'fits-2'), targetId: 'tablet' }] }
    : { title: 'Renaming a saved filter shows all 1,284 transactions instead of its 6.', steps: [ref('rename', 'rename-4')] }) }], [counts.failed, decision, props.scene]);
  const savedTests = React.useMemo(() => props.scene.startsWith('qa-saved') ? savedTestsOf(testers) : undefined, [props.scene, testers]);
  const facts = reviewHeadFacts({ doubleCheck: findings.length > 0 ? { verified: findings.length, total: findings.length } : null, appCheck: tryItFact(projectTryItExpectations(testers)) });
  const { checksBlocked, features, needsPerson } = React.useMemo(() => projectTryItRound(testers), [testers]);
  const glance: ReviewDetailGlance = during ? { sentence: t('reviewWalkthrough.detail.testers.running'), tone: 'quiet' as const, live: true, facts: [] }
    : checksBlocked > 0 && chosen ? { sentence: t('reviewWalkthrough.detail.glanceChecksBlocked', { count: checksBlocked }), tone: 'attention' as const, facts: [] }
    : findings.length === 0 ? { sentence: t('reviewWalkthrough.detail.glanceNoFindings'), tone: 'quiet' as const, facts }
    : decision === 'undecided' ? { sentence: t('reviewWalkthrough.detail.glanceBlockersFound', { count: findings.length }), tone: 'attention' as const, facts }
    : { sentence: t('reviewWalkthrough.detail.glanceAllDecided'), tone: 'quiet' as const, facts };
  const primary = decision === 'accept' ? { title: t('runPage.review.implementFixes', { count: 1 }), onPress: noop } : null;
  return <PagePinnedBarSlotContext.Provider value={phone ? pinnedBar : null}><View style={{ flex: 1 }}><NavigationTitleChromeProvider showsTitle={phone}><Stack.Screen options={{ headerShown: phone }} />
    <ReviewDetailView title={chosen ? 'Keep filters after a reload' : 'Add saved filters'} primaryAction={primary} subjectIcon="chat-circle" meta={second ? META_2 : META} menu={MENU} glance={glance}
    quality={null} rounds={chosen ? [chosenRound(during)] : NO_ROUNDS} roundChoices={several ? ROUND_CHOICES : undefined} selectedRound={ordinal} onSelectRound={setOrdinal} submit={null} qualityReviewerCount={0}
    tabs={[{ id: 'findings' }, ...(during ? [] : [{ id: 'qa' as const, count: chosen ? needsPerson : counts.failed + counts.could_not_do || null }]), { id: 'changes' }, { id: 'walkthrough' }, { id: 'runs', count: 3 }, { id: 'activity' }]}
    activeTab={tab} onSelectTab={setTab} tabsTrailing={tab === 'qa' && !phone ? <ReviewTryItShortcuts testID="review-try-it:shortcuts" /> : null}>
    {tab === 'qa' && props.scene.startsWith('qa-adding') ? <AddingScene missed={props.scene === 'qa-adding-missed'} /> : tab === 'qa' ? <ReviewTryItReport key={ordinal} title="Add saved filters" testers={testers} features={features} featurePages={chosen && scene !== 'qa-map-unread' ? FEATURE_PAGES : undefined} featureRead={{ issue: MAP_ISSUES[scene], retry: noop, retrying: false }} findings={findings} focus={null} isActive lifetime={LIFETIME}
      code={second ? { ...CODE, commit: 'a5c09e2' } : CODE} rounds={second ? ROUNDS : undefined} again={several ? AGAIN_3 : AGAIN} compare={comparison?.compare} linkTo={LINK} onDecide={(_id, next) => setDecision(next)} onOpenFinding={() => setTab('findings')} onClose={() => setTab('findings')} onKeepTest={noop} savedTests={savedTests} onOpenTest={noop} onKeepAll={noop} howToTry={HOW_TO_TRY} /> : null}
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

/** A page of the app's map as its picture: a list, or a window over it. */
const page = (title: string, rows: readonly string[], over?: string) => ({ kind: 'fresh' as const, uri: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" font-family="sans-serif" font-size="11"><rect width="320" height="200" fill="#fff"/><text x="10" y="26" font-size="15" font-weight="700" fill="#1d1d1f">${title}</text>${
  rows.map((row, index) => `<path d="M10 ${50 + index * 30}h300" stroke="#e8e8ea"/><text x="10" y="${70 + index * 30}" fill="#1d1d1f">${row}</text>`).join('')}${over
  ? `<rect width="320" height="200" opacity=".3"/><rect x="40" y="20" width="240" height="160" rx="10" fill="#fff"/><rect x="115" y="38" width="90" height="52" rx="5" fill="#bfe0cd"/><text x="160" y="118" text-anchor="middle" font-weight="700" fill="#1d1d1f">${over}</text>` : ''}</svg>`)}` });
export const FEATURE_PAGES: NonNullable<ReviewTryItReportProps['featurePages']> = new Map<string, TryItFeatureFace>([
  ['filter', page('Big dining', ['Dec 9   Nori Sushi Bar', 'Dec 8   Lula’s Kitchen', 'Dec 6   Harbor Grill', 'Dec 4   Saigon Corner'])],
  ['find', page('3 results for “sushi”', ['Dec 9   Sushi Bar Nori', 'Oct 21   Sushi Bar Nori', 'Aug 2   Sushi Bar Nori'])],
  ['export', page('Transactions', ['Dec 10', 'Dec 10', 'Dec 9'], 'transactions-december.csv')],
  ['signin', { kind: 'unavailable', worksWhen: 'You type your email and password, and your payments open.' }],
]);
const CHOSEN_FEATURES = projectTryItRound(CHOSEN['qa-map-changed']!).features.map(({ reason, scenarioId, title }) => ({ id: scenarioId, title, reason, face: FEATURE_PAGES.get(scenarioId) }));
const chosenRound = (during: boolean): React.ComponentProps<typeof ReviewDetailView>['rounds'][number] => ({ ordinal: 1, state: during ? 'running' : 'completed', groups: [{
  id: 'reviewers', title: t('reviewWalkthrough.detail.testers.count', { count: 1 }), status: during ? 'running' : 'done',
  participants: [{ id: 'claude', label: 'Claude', mark: <AgentIcon agentId="claude" size={18} />, state: during ? null : t('reviewWalkthrough.detail.findingsCount', { count: 0 }) }],
  ...(during ? { under: <ReviewTryItFeatures features={CHOSEN_FEATURES} size="big" /> } : {}) }] });

const noop = () => undefined;
/** Two of the story's expectations are saved as tests; the others still offer it. */
const savedTestsOf = (testers: readonly TryItTester[]): NonNullable<ReviewTryItReportProps['savedTests']> => new Map(projectTryItExpectations(testers)
  .filter(({ scenarioId }) => scenarioId === 'save' || scenarioId === 'rename')
  .map(({ key, scenarioId, title }) => [key, { where: 'happier' as const, title, openRoute: createWorkflowDefinitionRoute(scenarioId, LIFETIME.scope.serverId) }]));
const HOW_TO_TRY: ReviewTryItReportProps['howToTry'] = { app: 'Ledger', folder: '.agents/skills/try-ledger', reason: null, open: noop };
const MENU: React.ComponentProps<typeof ReviewDetailView>['menu'] = [{ id: 'new-round', title: t('reviewWalkthrough.detail.newRound'), onSelect: noop }];
const NO_ROUNDS: React.ComponentProps<typeof ReviewDetailView>['rounds'] = [];
const META: React.ComponentProps<typeof ReviewDetailView>['meta'] = [{ key: 'subject', text: 'This session' }, { key: 'commit', text: '9c1e4b2', mono: true }, { key: 'round', text: 'Round 1' }];
const META_2: typeof META = [META[0]!, { key: 'commit', text: 'a5c09e2', mono: true }, { key: 'round', text: 'Round 2' }];
