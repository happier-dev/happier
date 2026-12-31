import * as React from 'react';
import { View } from 'react-native';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { ReviewDetailView, type ReviewDetailTabId } from '@/components/reviews/detail/ReviewDetailView';
import { ReviewTryItReport, type ReviewTryItReportProps } from '@/components/reviews/tryIt/ReviewTryItReport';
import { ReviewTryItShortcuts } from '@/components/reviews/tryIt/ReviewTryItShortcuts';
import { reviewHeadFacts } from '@/components/reviews/detail/reviewGlance';
import { countTryIt, projectTryItExpectations, testersOf, type TryItTester } from '@/components/reviews/tryIt/tryItReport';
import { tryItFact } from '@/components/reviews/tryIt/tryItWords';
import { createPagePinnedBarSlot, PagePinnedBarHost, PagePinnedBarSlotContext } from '@/components/ui/layout/PagePinnedBarSlot';
import { buildReviewTryItReportFixture, buildReviewTryItRetriedFixture } from '@/dev/testkit/fixtures/reviewTryIt';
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
const CODE = { label: 'This session’s changes', commit: '9c1e4b2' } as const;

/** Dev-only: the Review page's QA tab (QA lab `report`) on the lab's Ledger story. Its recordings are on no computer. */
export function ReviewTryItSpecimen(props: Readonly<{ scene: string }>) {
  const testers = SCENES[props.scene] ?? SCENES['qa-failed']!;
  const phone = useDeviceType() === 'phone';
  const second = props.scene === 'qa-round2';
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
    quality={null} rounds={NO_ROUNDS} roundChoices={second ? ROUND_CHOICES : undefined} selectedRound={second ? 2 : 1} onSelectRound={noop} submit={null} qualityReviewerCount={0}
    tabs={[{ id: 'findings' }, { id: 'qa', count: counts.failed + counts.could_not_do || null }, { id: 'changes' }, { id: 'walkthrough' }, { id: 'runs', count: 3 }, { id: 'activity' }]}
    activeTab={tab} onSelectTab={setTab} tabsTrailing={tab === 'qa' && !phone ? <ReviewTryItShortcuts testID="review-try-it:shortcuts" /> : null}>
    {tab === 'qa' ? <ReviewTryItReport title="Add saved filters" testers={testers} findings={findings} focus={null} isActive lifetime={LIFETIME}
      code={second ? { ...CODE, commit: 'a5c09e2' } : CODE} rounds={second ? ROUNDS : undefined} again={second ? AGAIN_3 : AGAIN} onDecide={(_id, next) => setDecision(next)} onOpenFinding={() => setTab('findings')} onClose={() => setTab('findings')} onKeepTest={noop} onKeepAll={noop} /> : null}
  </ReviewDetailView></NavigationTitleChromeProvider>
    {phone ? <PagePinnedBarHost slot={pinnedBar} testID="review-detail:pinned-bar" /> : null}
  </View></PagePinnedBarSlotContext.Provider>;
}

const noop = () => undefined;
const MENU: React.ComponentProps<typeof ReviewDetailView>['menu'] = [{ id: 'new-round', title: t('reviewWalkthrough.detail.newRound'), onSelect: noop }];
const NO_ROUNDS: React.ComponentProps<typeof ReviewDetailView>['rounds'] = [];
const META: React.ComponentProps<typeof ReviewDetailView>['meta'] = [{ key: 'subject', text: 'This session' }, { key: 'commit', text: '9c1e4b2', mono: true }, { key: 'round', text: 'Round 1' }];
const META_2: typeof META = [META[0]!, { key: 'commit', text: 'a5c09e2', mono: true }, { key: 'round', text: 'Round 2' }];
