import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useListMultiSelectionController, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';

import { buildReviewFindingsFixInstructionsV1, renderReviewFindingsForVerifyV1 } from '@happier-dev/protocol/reviews/reviewFindingsApplyInputV1';
import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import type { ReviewArtifactV1, ReviewRoundQualityV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { Stack } from '@/components/appShell/workspace/destinationRoute';
import { projectPeople, ReviewRoundRuns } from '@/components/reviews/detail/ReviewDetailHost';
import { reviewerProgressFacts, reviewRoundReviewerOutcomeLabel, reviewRoundReviewerRowCount } from '@/components/reviews/reviewRoundReviewers';
import { ReviewChangesUnavailable } from '@/components/reviews/ReviewChangesHost';
import { ReviewCommentReadControls } from '@/components/reviews/ReviewCommentReadControls';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import {
  ReviewDetailState,
  ReviewDetailView,
  type ReviewDetailRound,
  type ReviewDetailTabId,
} from '@/components/reviews/detail/ReviewDetailView';
import { projectReviewImproveGlance, reviewImproveLeftWork, type ReviewImproveState } from '@/components/reviews/detail/reviewImprove';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FindingSuggestionReasons } from '@/components/reviews/detail/FindingSuggestionReasons';
import { reviewHeadFacts } from '@/components/reviews/detail/reviewGlance';
import { presentReviewFindingCheck, reviewFindingChecksFact } from '@/components/reviews/detail/reviewFindingCheckWords';
import type { ReviewDetailFindingCheck } from '@/components/reviews/detail/reviewRoundFindingChecks';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import { ReviewFindingsList } from '@/components/reviews/detail/ReviewFindingsList';
import { reviewFindingFacts, type ReviewFindingCheckerVerdict } from '@/components/reviews/detail/reviewFindingFacts';
import { formatReviewFindingLocation } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import { showReviewNewRoundDialog } from '@/components/reviews/detail/ReviewNewRoundDialog';
import { presentReviewImplementationDestination } from '@/components/reviews/detail/ReviewImplementationOptions';
import { ReviewSubmitPanel } from '@/components/reviews/detail/ReviewSubmitPanel';
import { ReviewRequestChangesForm } from '@/components/reviews/detail/ReviewRequestChangesPanel';
import type { TaskDiscussionCorrection } from '@/components/discussions/useTaskDiscussionCorrection';
import { ReviewSummary } from '@/components/reviews/summary/ReviewSummary';
import { ExecutionRunResultLayout } from '@/components/sessions/runs/ExecutionRunResultLayout';
import {
  ReviewFindingRow,
  type ReviewFindingDecision,
} from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { ReviewFindingAskField, type ReviewFindingAskContext } from '@/components/sessions/reviews/findings/ReviewFindingThread';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { CommentWalkProps } from '@happier-dev/plugin-ui/components';
import { CommentWalk } from '@/components/reviews/comments/CommentWalk';
import { ReviewWalkCardLink } from '@/components/reviews/oneByOne/ReviewWalkCardLink';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ReviewFindingCodeCorner } from '@/components/reviews/finding/ReviewFindingBody';
import { ReviewLimitReached, ReviewRoundThreads, type ReviewWayOn } from '@/components/reviews/detail/ReviewLimitReached';
import type { ReviewRoundThread } from '@/components/reviews/detail/reviewRoundThreads';
import { ReviewHolderCard, ReviewHolderUnknown, type ReviewPersonHandedOverProps } from '@/components/reviews/handover/ReviewHandedOver';
import { REVIEW_HANDOVER_CHROME, ReviewHandoverDialog } from '@/components/reviews/handover/ReviewHandoverWindow';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { joinList } from '@/utils/text/joinList';
import { useLeaveKindParts, type ReviewLeaveKindParts } from '@/components/reviews/oneByOne/ReviewLeaveKind';
import { ReviewOneByOne } from '@/components/reviews/oneByOne/ReviewOneByOne';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { ReviewFindingPageBody } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { CHECKOUT_FULL } from '@/components/screenCapture/dev/screenCaptureFixtures';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * Dev-only specimen of the Review page (Reviews lab `detail-findings`, `detail-rounds`, `detail-submit`,
 * `detail-newround`, `detail-round2`, `detail-nomachine`, `detail-loading`, `detail-failed`), mounting the
 * real page, findings list, finding row, submit panel and New round owners with fixture data. Fixture copy is
 * the lab's illustration, not product copy; no RPC is issued unless a control is used.
 */
const ask = async () => false;
const FOLLOW_UP = { available: true } as const;
const ASK_CONTEXT: ReviewFindingAskContext = {
  sessionId: 'dev-specimen',
  serverId: null,
  accountLifetime: null,
  draftRunId: 'run_dev_specimen',
  recipient: {
    label: 'Both',
    accessibilityLabel: 'Claude and Codex',
    backendIds: ['claude', 'codex'],
  },
  waitingLabel: 'Waiting for the reviewers…',
};
const REMOUNT_PATCH = [
  '--- a/components/settings/SettingsModal.tsx',
  '+++ b/components/settings/SettingsModal.tsx',
  '@@ -140,4 +140,4 @@',
  '   <RetainedModalFrame placement={placement}>',
  '     <SettingsSheet',
  '-      key={`${route}-${activeTab}`}',
  '+      key={route}',
  '       tab={activeTab}',
].join('\n');

type Fixture = Readonly<{
  finding: ReviewFinding;
  decision: ReviewFindingDecision | 'undecided';
  reviewers: readonly Readonly<{ label: string; backendId: string }>[];
}>;
const FIXTURES: readonly Fixture[] = [
  {
    finding: {
      id: 'f1',
      title: 'Settings modal remounts on every tab switch',
      severity: 'blocker',
      category: 'correctness',
      filePath: 'components/settings/SettingsModal.tsx',
      startLine: 142,
      whyItMatters:
        'Switching tabs throws away the scroll position and any unsaved edits.',
      summary:
        'The sheet’s `key` includes the active tab, so React unmounts the whole sheet on every tab change.',
      evidence:
        'Reproduced on `4f2a91c` with a new test, `settingsModal.remount.test.tsx`: the sheet mounts 3 times for 2 tab switches (expected 1).',
      patch: REMOUNT_PATCH,
    },
    decision: 'undecided',
    reviewers: [
      { label: 'Claude', backendId: 'claude' },
      { label: 'Codex', backendId: 'codex' },
    ],
  },
  {
    finding: {
      id: 'f2',
      title: 'Unsaved draft is lost when the modal closes during save',
      severity: 'blocker',
      category: 'correctness',
      filePath: 'useSettingsDraft.ts',
      startLine: 58,
      summary:
        'Closing while a save is in flight clears the draft before the save settles.',
    },
    decision: 'accept',
    reviewers: [{ label: 'Claude', backendId: 'claude' }],
  },
  {
    finding: {
      id: 'f3',
      title: 'Effect re-subscribes to the settings store on every render',
      severity: 'high',
      category: 'performance',
      filePath: 'SettingsTabs.tsx',
      startLine: 31,
      summary:
        'The selector is an inline arrow, so the subscription is rebuilt on each render.',
    },
    decision: 'undecided',
    reviewers: [{ label: 'Codex', backendId: 'codex' }],
  },
  {
    finding: {
      id: 'f4',
      title: 'No test covers switching tabs from the keyboard',
      severity: 'medium',
      category: 'testing',
      filePath: 'settingsModal.test.tsx',
      summary:
        'Keyboard tab switching goes through a different handler with no test.',
    },
    decision: 'undecided',
    reviewers: [{ label: 'Claude', backendId: 'claude' }],
  },
  {
    finding: {
      id: 'f5',
      title: 'Tab change handler is recreated on every render',
      severity: 'medium',
      category: 'performance',
      filePath: 'SettingsTabs.tsx',
      startLine: 18,
      summary:
        'The handler closes over the tab list and is rebuilt each render.',
    },
    decision: 'accept',
    reviewers: [
      { label: 'Codex', backendId: 'codex' },
      { label: 'Claude', backendId: 'claude' },
    ],
  },
  {
    finding: {
      id: 'f6',
      title: 'Prefer a named export for SettingsModal',
      severity: 'nit',
      category: 'style',
      filePath: 'SettingsModal.tsx',
      startLine: 1,
      summary: 'Named exports keep the import name the same at every caller.',
    },
    decision: 'reject',
    reviewers: [{ label: 'Codex', backendId: 'codex' }],
  },
];

/** The Host's combined score as it reaches the page (`quality-lowest`, `quality-median`); fixture copy is the lab's. */
const QUALITY_SCENES: Readonly<Record<string, ReviewRoundQualityV1>> = {
  'quality-lowest': { aggregation: 'lowest', score: 3, reviewers: [
    { reviewerId: 'claude', score: 4, rationale: 'Clean backoff with a cap and a give-up path; tests cover the main cases.' },
    { reviewerId: 'codex', score: 3, rationale: 'The backoff is sound; the jitter clamp is untested and can push the first retry past 2 s.' },
  ] },
  'quality-median': { aggregation: 'median', score: 3, reviewers: [
    { reviewerId: 'claude', score: 4, rationale: 'Clean backoff with a cap and a give-up path; tests cover the main cases.' },
    { reviewerId: 'codex', score: 3, rationale: 'The backoff is sound; the jitter clamp is untested and can push the first retry past 2 s.' },
    { reviewerId: 'deepsec', score: 2, rationale: 'The retry loop has no upper bound when the clock jumps backwards.' },
  ] },
};

/** `quality-partial`: a round that did not finish keeps each reviewer's own score and has no combined score. */
const PARTIAL_QUALITY_REVIEWERS = [
  { reviewerId: 'claude', displayName: 'Claude', score: 4, rationale: 'Clean backoff with a cap and a give-up path; tests cover the main cases.' },
] as const;

function agentMark(agentId: string) {
  return <AgentIcon agentId={agentId} size={ICON_SIZE.sm} />;
}
function personMark(id: string, monogram: string) {
  return <Avatar id={id} monogram={monogram} size={18} />;
}
function GlyphMark(props: Readonly<{ name: 'shield' | 'robot' | 'chat' }>) {
  const { theme } = useUnistyles();
  return <Icon name={props.name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
}
function glyphMark(name: 'shield' | 'robot' | 'chat') {
  return <GlyphMark name={name} />;
}

function roundOf(
  ordinal: number,
  people: 'waiting' | 'submitted',
  round2 = false,
): ReviewDetailRound {
  return {
    ordinal,
    state: 'completed',
    groups: [
      {
        id: 'engines',
        title: 'Step 1 · Engines and bots review',
        status: 'done',
        detail: '3 findings',
        participants: [
          {
            id: 'coderabbit',
            label: 'CodeRabbit',
            mark: glyphMark('robot'),
            state: round2 ? 'Finished' : 'Didn’t finish',
            tone: round2 ? null : 'failed',
          },
          {
            id: 'deepsec',
            label: 'DeepSec',
            mark: glyphMark('shield'),
            state: '2 findings',
          },
        ],
      },
      {
        id: 'agents',
        title: 'Step 2 · Agents double-check findings',
        status: 'done',
        participants: [
          {
            id: 'claude',
            label: 'Claude',
            mark: agentMark('claude'),
            state: 'Verified 4, disputed 2',
          },
          {
            id: 'codex',
            label: 'Codex',
            mark: agentMark('codex'),
            state: 'Verified 3',
          },
          {
            id: 'session',
            label: 'Fix settings modal remount',
            mark: glyphMark('chat'),
            state: 'Verified 4',
          },
        ],
      },
      {
        id: 'people',
        title: t('reviewWalkthrough.detail.people'),
        status: people === 'waiting' ? 'waiting' : 'done',
        detail:
          people === 'waiting'
            ? t('reviewWalkthrough.detail.waitingForYou')
            : null,
        detailTone: 'attention',
        participants: [
          {
            id: 'mika',
            label: 'Mika Tanaka',
            mark: personMark('mika', 'MT'),
            state: round2
              ? t('reviewWalkthrough.detail.askedAgain')
              : t('reviewWalkthrough.detail.verdictChangesRequested'),
            tone: round2 ? null : 'attention',
          },
          {
            id: 'you',
            label: t('reviewWalkthrough.detail.you'),
            mark: personMark('you', 'LB'),
            state:
              people === 'waiting'
                ? null
                : t('reviewWalkthrough.detail.verdictApproved'),
          },
          {
            id: 'ari',
            label: 'Ari Novak',
            mark: personMark('ari', 'AN'),
            qualifier: t('reviewWalkthrough.detail.optional'),
            state: t('reviewWalkthrough.detail.verdictCommented'),
          },
        ],
      },
    ],
  };
}

function sealedExcerpt(input: Readonly<{ id: string; title: string; severity: ReviewFinding['severity']; filePath: string;
  line: number; before: string[]; selected: string[]; after: string[] }>) {
  return buildReviewCommentFixture({
    id: input.id, reviewId: 'specimen-review', roundOrdinal: 1, findingSeverity: input.severity,
    body: input.title,
    finding: { id: input.id, title: input.title, summary: input.title, severity: input.severity, category: 'correctness' },
    anchor: { kind: 'range', filePath: input.filePath, startLine: input.line, endLine: input.line },
    snapshot: { kind: 'text', selectedLines: input.selected, beforeContext: input.before, afterContext: input.after,
      selectedLinesHash: 'h', contextWindowHash: 'h', capturedAt: 1, fileLength: 200, source: 'committed',
      isUncommitted: false, isUntracked: false, truncated: false, hasBidiControls: false, likelyMinified: false },
  });
}

/** Each finding's sealed excerpt, as the round's comments keep it when its Machine isn't shared (lab `detail-nomachine`). */
const NO_MACHINE_COMMENTS = [
  sealedExcerpt({ id: 'f1', title: 'Settings modal remounts on every tab switch', severity: 'blocker',
    filePath: 'components/settings/SettingsModal.tsx', line: 142, before: ['    <SettingsSheet'],
    selected: ['      key={`${route}-${activeTab}`}'], after: ['      tab={activeTab}'] }),
  sealedExcerpt({ id: 'f2', title: 'Unsaved draft is lost when the modal closes during save', severity: 'blocker',
    filePath: 'components/settings/useSettingsDraft.ts', line: 58, before: ['  if (closing) {'],
    selected: ['    setDraft(null);'], after: ['  }'] }),
];

/** The round's reviewers as the record keeps them (lab `detail-runs`): the Runs tab and its count read the same rows. */
const SPECIMEN_RUNS_ROUND: ReviewArtifactV1['rounds'][number] = {
  ordinal: 1, state: 'partial', startedAt: 1, finishedAt: 300_000,
  reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2', 'step-1-reviewer-3'],
  reviewerDisplayNames: { 'step-1-reviewer-1': 'claude', 'step-1-reviewer-2': 'codex', 'step-1-reviewer-3': 'CodeRabbit' },
  reviewerOutcomes: [
    { reviewerId: 'step-1-reviewer-1', displayName: 'claude', outcome: 'completed', startedAt: 0, finishedAt: 192_000 },
    { reviewerId: 'step-1-reviewer-2', displayName: 'codex', outcome: 'completed', startedAt: 0, finishedAt: 280_000 },
    { reviewerId: 'step-1-reviewer-3', displayName: 'CodeRabbit', outcome: 'partial', startedAt: 0, finishedAt: 65_000 },
  ],
  runs: [{ kind: 'workflow', runId: 'run-workflow' }],
};
const retryNothing = () => Promise.resolve();

/** A Review that fixes and reviews again, between its rounds and where it stopped (lab `dwLoop`). */
const IMPROVE_SCENES: Readonly<Record<string, ReviewImproveState>> = {
  'improve-working': 'working', 'improve-limit': 'limit', 'improve-unchanged': 'unchanged_work', 'improve-nothing': 'nothing_confirmed', 'improve-fixed': 'confirmed_findings_fixed', 'improve-stopped': 'stopped', 'improve-failed': 'failed', 'improve-unread': 'limit', 'improve-left': 'limit', 'improve-give': 'limit', 'improve-given': 'limit', 'improve-give-offline': 'limit', 'improve-give-refused': 'limit', 'improve-given-unknown': 'limit', 'improve-given-stale': 'limit', 'improve-given-loading': 'limit', 'improve-give-person': 'limit', 'improve-give-person-refused': 'limit', 'improve-given-person': 'limit', 'improve-given-me': 'limit',
};

/** The scenes that follow the findings through four rounds. */
const improveKeepsRounds = (scene: string) => IMPROVE_SCENES[scene] === 'limit' || IMPROVE_SCENES[scene] === 'working';
const LIMIT_THREADS: readonly ReviewRoundThread[] = [
  { rowId: 'gone-1', title: 'Saving twice keeps the older settings', from: 1, state: { kind: 'gone', round: 2 } },
  { rowId: 'gone-2', title: 'The sheet closes while it still saves', from: 1, state: { kind: 'gone', round: 3 } },
  { rowId: 'f1', title: 'The modal remounts on every settings change', from: 2, state: { kind: 'open' } },
  { rowId: 'f2', title: 'Focus is lost after the second open', from: 3, state: { kind: 'open' } },
  { rowId: 'left-1', title: 'The hint text could be shorter', from: 1, state: { kind: 'left' } },
];
const FIXING_THREADS = LIMIT_THREADS.map((thread): ReviewRoundThread => thread.state.kind === 'open' ? { ...thread, state: { kind: 'fixing' } } : thread);
const LEFT_THREADS = LIMIT_THREADS.map((thread): ReviewRoundThread => thread.state.kind === 'open' ? { ...thread, state: { kind: 'left' } } : thread);
const limitWaysOn = (unread: boolean): readonly ReviewWayOn[] => [
  { id: 'again', testID: 'again', icon: 'arrows-clockwise', title: t('reviewImprove.anotherRound'), line: t('reviewImprove.anotherRoundLine', { name: 'Claude', count: 2 }), onPress: () => undefined },
  { id: 'give', testID: 'give', icon: 'arrow-right', title: t('reviewImprove.giveAway'), line: t('reviewImprove.giveAwayLine'), disabled: unread, onPress: () => undefined },
  { id: 'mine', testID: 'mine', icon: 'hand', title: t('reviewImprove.takeOver'), line: t('reviewImprove.takeOverLine', { name: 'Claude' }), onPress: () => undefined },
  { id: 'leave', testID: 'leave', icon: 'check', title: t('reviewImprove.leaveOpen', { count: 2 }), line: t('reviewImprove.leaveOpenLine'), onPress: () => undefined },
];

/** The head's states: what waits, everything decided and sent, nothing found, a round at work, a Document. */
const HEAD_SCENES = ['head-undecided', 'head-decided', 'head-empty', 'head-running', 'head-document', 'head-waiting', 'head-waiting-several', 'head-unanswered', 'head-tried', 'head-reported'] as const;
/** How the three findings of `head-tried` are known: recorded, the reviewer's own word, and only read. */
const TRIED_CHECKS: ReadonlyMap<string, ReviewDetailFindingCheck> = new Map<string, ReviewDetailFindingCheck>([
  ['f1', { kind: 'tried', by: { kind: 'reviewer', reviewerId: 'codex', displayName: 'Codex' }, evidence: { kind: 'tryIt', moment: null,
    ref: { reviewId: 'specimen-review', roundOrdinal: 1, reviewerId: 'codex', scenarioId: 'settings', stepId: 'switch', targetId: 'desktop', occurrence: 1, attempt: 1 },
    step: { scenarioId: 'settings', stepId: 'switch', targetId: 'desktop', occurrence: 1, attempt: 1, title: 'Opened the settings, scrolled down and switched tabs', verdict: 'failed',
      verification: 'checked', expected: 'The scroll position stays', observed: 'The sheet jumps back to the top', actions: [], moments: [] } } }],
  ['f2', { kind: 'tried', at: 1, by: { kind: 'reviewer', reviewerId: 'codex', displayName: 'Codex' }, evidence: { kind: 'test', testResultRef: 'settings-draft', status: 'failed',
    summary: 'Closed the modal while a save was running', expected: 'The draft is still there', observed: 'The draft is empty' } }],
  ['f3', { kind: 'read', at: 1, by: { kind: 'workflow', runId: 'specimen' } }],
]);
/** `head-reported` and `one-picture`: the reviewer kept a picture of what came out. */
const checkOf = (rowId: string, pictured: boolean) => {
  const check = presentReviewFindingCheck(TRIED_CHECKS.get(rowId), NO_REVIEWERS, null);
  return check?.kind === 'tried' && pictured ? { ...check, picture: { title: 'The checkout page', width: CHECKOUT_FULL.width, height: CHECKOUT_FULL.height,
    source: { enabled: true, source: { kind: 'uri' as const, uri: CHECKOUT_FULL.uri } } } } : check;
};
const NO_REVIEWERS: ReadonlyMap<string, Readonly<{ name: string | null }>> = new Map();
const WAITING_SCENES: readonly (string | undefined)[] = ['head-waiting', 'head-waiting-several', 'head-unanswered'];
/** Whom the round asked, through the page's own People owner: Sam alone, Sam and Mika, or Sam in an earlier round. */
const askedPeople = (scene: string) => {
  const current = scene !== 'head-unanswered';
  const asked = (scene === 'head-waiting-several' ? ['sam', 'mika'] : ['sam']).map(accountId => ({ id: accountId, roundOrdinal: 1,
    principal: { kind: 'account' as const, accountId }, required: true, needsAccess: false, awaitingRequiredResponse: true as const }));
  return projectPeople({ round: 1, viewerAccountId: 'you', names: new Map([['account:sam', 'Sam Okafor'], ['account:mika', 'Mika Tanaka'], ['account:ari', 'Ari Novak']]),
    human: { reviewId: 'specimen-review', roundOrdinal: current ? 1 : 2, verdicts: [],
      requests: [...asked, { id: 'ari', roundOrdinal: 1, principal: { kind: 'account', accountId: 'ari' }, required: false, needsAccess: false }],
      needsYou: { reviewId: 'specimen-review', roundOrdinal: current ? 1 : 2, reason: 'review_needs_you', needsYou: false, requestedVerdict: false,
        pendingDecisions: false, canSubmitVerdict: false, waitingForRequiredPerson: true } } })!;
};
const headRound = (state: ReviewDetailRound['state'], people: 'waiting' | 'submitted', found: number): ReviewDetailRound => {
  const [, , asked] = roundOf(1, people, true).groups;
  // The rows' own words, as `projectRound` says them: numbers once the round's findings are read, else the outcome.
  const count = found > 0 ? t('reviewWalkthrough.detail.findingsCount', { count: found }) : null;
  const step = (number: number, agentId: 'codex' | 'claude', label: string, outcome: 'completed' | 'running', counted: string | null = null, detail: string | null = null): ReviewDetailRound['groups'][number] => ({
    id: `step:${number}`, title: number === 1 ? t('reviewWalkthrough.detail.stepReviews', { step: number })
      : counted === null ? t('reviewWalkthrough.detail.stepReviewers', { step: number, count: 1 }) : t('reviewWalkthrough.detail.stepDoubleChecks', { step: number }), status: outcome === 'running' ? 'running' : 'done', detail,
    participants: [{ id: agentId, label, mark: agentMark(agentId), state: counted ?? reviewRoundReviewerOutcomeLabel(outcome) }],
  });
  return { ordinal: 1, state, groups: [
    step(1, 'codex', 'Codex', 'completed', count, count),
    step(2, 'claude', 'Claude', state === 'running' ? 'running' : 'completed',
      found > 0 ? t('reviewWalkthrough.detail.reviewerVerified', { verified: found, total: found }) : null),
    { ...asked!, participants: asked!.participants.filter(item => item.id === 'you') },
  ] };
};
const givenTo = (mine: boolean): ReviewPersonHandedOverProps => ({ rounds: 4, worker: 'Claude', openCount: 2, canEdit: true,
  message: mine ? 'Please go on with this one. Still open: The modal remounts on every settings change and Focus is lost after the second open.' : undefined,
  person: { holder: { recipientAccountId: 'sam', giverAccountId: 'mira', onTask: false, taken: false }, mine, viewer: mine ? 'sam' : 'mira',
    names: new Map([['account:sam', 'Sam'], ['account:mira', 'Mira']]), naming: false, reading: false, failed: false, busy: false, refusal: null,
    give: async () => null, takeBack: async () => undefined, retry: () => undefined, canGive: mine } });
const GIVEN_TO_PERSON: Readonly<Record<string, ReviewPersonHandedOverProps>> = { 'improve-given-person': givenTo(false), 'improve-given-me': givenTo(true) };

const GIVE_PICKS = [
  { id: 'codex', name: 'Codex', line: t('reviewImprove.giveKnows', { count: 3 }), mark: <AgentIcon agentId="codex" size={ICON_SIZE.md} /> },
  { id: 'opencode', name: 'OpenCode', line: t('reviewImprove.giveStarts'), mark: <AgentIcon agentId="opencode" size={ICON_SIZE.md} /> },
  { id: 'person:sam', name: 'Sam', line: t('reviewImprove.givePersonLine'), mark: <Avatar id="sam" size={22} /> },
];

function GiveSpecimen(props: Pick<CustomModalInjectedProps, 'setChrome' | 'onClose'> & Readonly<{ state?: 'offline' | 'refused' | 'person' | 'person-refused' }>) {
  const [picked, setPicked] = React.useState(props.state?.startsWith('person') ? 'person:sam' : 'codex');
  const [message, setMessage] = React.useState(() => t('reviewImprove.giveMessage', { count: 2,
    titles: joinList(['The modal remounts on every settings change', 'Focus is lost after the second open']) }));
  return <ReviewHandoverDialog picks={GIVE_PICKS} picked={picked} openCount={2} message={message} place={t('reviewImprove.giveBranch', { branch: 'fix/settings-modal', round: 4 })}
    failure={props.state === 'offline' ? t('reviewImprove.giveOffline') : props.state === 'refused' ? t('common.requestFailed') : props.state === 'person-refused' ? t('reviewImprove.giveNeedsAccess', { name: 'Sam' }) : null} giveInComposer={props.state === 'offline'}
    onPick={setPicked} onMessage={setMessage} onSomebodyElse={() => undefined} onGive={props.onClose} setChrome={props.setChrome} onClose={props.onClose} />;
}

const REQUEST_READERS = { status: 'ready', receipt: 'specimen', cannotOpen: [], roster: { discussionId: null }, preview: { reviewedAudience: 'specimen', homeReadable: true,
  hasUnnamedReaders: false, includesFutureTeamMembers: false, namedReaders: [{ accountId: 'nora', name: 'Nora Lind' }, { accountId: 'sam', name: 'Sam Reyes' }] },
} as unknown as NonNullable<TaskDiscussionCorrection['audience']>;

/** Request changes on the Review of a Task: `request`, and how it goes on once Send was pressed or the Task can't be read. */
function RequestChangesScene({ scene, selection, onClose }: Readonly<{ scene: string; selection: ListMultiSelectionStore; onClose: () => void }>) {
  const [text, setText] = React.useState(scene === 'request' ? '' : 'Please repair these two before it goes out.');
  const { selectedKeys } = React.useSyncExternalStore(selection.subscribe, selection.getSnapshot);
  const chosen = FIXTURES.filter(fixture => selectedKeys.has(fixture.finding.id)).map(fixture => fixture.finding);
  const failure = scene === 'request-refused' ? 'discussion_task_share_required' : scene === 'request-unconfirmed' ? 'outcome_unknown' : null;
  const readErrorCode = scene === 'request-offline' ? 'server_unreachable' : scene === 'request-locked' ? 'discussion_publication_read_only'
    : scene === 'request-other-task' ? 'task_subject_not_found' : undefined;
  const pending = scene === 'request-sending' || scene === 'request-unconfirmed' || scene === 'request-reopened';
  return <ReviewRequestChangesForm viewerAccountId="you" chosen={chosen} onClose={onClose} onCopy={() => undefined} onOpenPullRequest={readErrorCode ? undefined : () => undefined}
    correction={{ text, setText, canPost: !readErrorCode && scene !== 'request-nobody', readErrorCode, isSending: scene === 'request-sending', hasPendingDelivery: pending,
      responsible: readErrorCode || scene === 'request-nobody' ? null : { accountId: 'nora', name: 'Nora Lind' }, audience: readErrorCode ? null : REQUEST_READERS,
      sender: scene === 'request-offline' || scene === 'request-other-task' ? null : { accountId: 'sam', name: 'Sam Reyes' }, pullRequestUrl: null,
      failure: failure ? { kind: 'failed', errorCode: failure } : null,
      pendingText: scene === 'request-reopened' ? `${text}\n\n- ${FIXTURES[0]!.finding.title}: ${FIXTURES[0]!.finding.summary}`
        : pending ? [text, chosen.map(finding => `- ${finding.title}: ${finding.summary}`).join('\n')].filter(Boolean).join('\n\n') : null,
      send: retryNothing, retry: retryNothing }} />;
}

export function ReviewDetailSpecimen(
  props: Readonly<{ scene: string | null }>,
) {
  const scene = props.scene ?? 'findings';
  const head = HEAD_SCENES.find(item => item === scene);
  // The route's phone bar names the page, as on the Review's own page.
  const phone = useDeviceType() === 'phone';
  const checked = scene === 'checked';
  const commentReadFailed = scene === 'comparison-comments-failed';
  const commentPageFailed = scene === 'comparison-comments-more';
  const [tab, setTab] = React.useState<ReviewDetailTabId>(
    scene === 'nomachine' || commentReadFailed || commentPageFailed ? 'changes' : scene === 'runs' ? 'runs' : 'findings',
  );
  const [openRowId, setOpenRowId] = React.useState<string | null>(
    scene === 'findings' || checked || head === 'head-tried' ? 'f1' : scene === 'head-reported' ? 'f2' : null,
  );
  const [decisions, setDecisions] = React.useState<
    Readonly<Record<string, ReviewFindingDecision | 'undecided'>>
  >(() =>
    Object.fromEntries(
      FIXTURES.map((fixture) => [fixture.finding.id, head ? head === 'head-decided' ? fixture.finding.severity === 'blocker' ? 'accept' : 'reject' : 'undecided' : fixture.decision]),
    ),
  );
  const [submitOpen, setSubmitOpen] = React.useState(scene === 'submit' || scene.startsWith('request'));
  const selectionStore = useListMultiSelectionController({ scopeKey: `review-specimen:${scene}`, rows: 'collection' });
  const rounds = React.useMemo(
    () =>
      head ? [headRound(head === 'head-running' ? 'running' : 'completed', head === 'head-decided' ? 'submitted' : 'waiting', head === 'head-empty' || head === 'head-running' || WAITING_SCENES.includes(head) ? 0 : 3)]
          .map(round => WAITING_SCENES.includes(head) ? { ...round, groups: [...round.groups.slice(0, 1), askedPeople(head)] } : round)
        : IMPROVE_SCENES[scene]
        ? (improveKeepsRounds(scene) ? [1, 2, 3, 4] : [1, 2]).map(round => ({ ...roundOf(round, 'waiting'), groups: roundOf(round, 'waiting').groups.slice(0, 1) }))
        : scene === 'round2'
        ? [roundOf(1, 'submitted'), roundOf(2, 'waiting', true)]
        : [roundOf(1, scene === 'newround' || scene === 'newround-saved' ? 'submitted' : 'waiting')],
    [head, scene],
  );
  const [selectedRound, setSelectedRound] = React.useState(
    rounds.at(-1)!.ordinal,
  );
  const openNewRound = React.useCallback(
    () =>
      showReviewNewRoundDialog({
        previousRound: 1,
        reviewers: [
          {
            id: 'claude',
            label: 'Claude · Opus 5.5',
            mark: agentMark('claude'),
            continuity: 'continues',
          },
          {
            id: 'codex',
            label: 'Codex · GPT-5.5',
            mark: agentMark('codex'),
            continuity: 'continues',
          },
          {
            id: 'session',
            label: 'Fix settings modal remount',
            mark: glyphMark('chat'),
            continuity: 'continues',
          },
          {
            id: 'coderabbit',
            label: 'CodeRabbit',
            mark: glyphMark('robot'),
            continuity: 'fresh',
          },
          {
            id: 'deepsec',
            label: 'DeepSec',
            mark: glyphMark('shield'),
            continuity: 'fresh',
            profileOptions: {
              profile: { id: 'example.review/scan', optionsInputHints: { fields: [
                { path: 'fileLimit', title: t('reviewWalkthrough.start.countFiles'), widget: 'integer', unsetLabel: t('common.default') },
              ] } },
              options: {},
              onPatch: () => undefined,
            },
          },
          {
            id: 'mika',
            label: 'Mika Tanaka',
            mark: personMark('mika', 'MT'),
            continuity: 'asked_again',
            required: true,
          },
          {
            id: 'you',
            label: t('reviewWalkthrough.detail.you'),
            mark: personMark('you', 'LB'),
            continuity: 'asked_again',
            required: true,
          },
        ],
        onStart: async () => ({ ok: true }),
      }),
    [],
  );
  // A standalone finite engine (DeepSec) resumes its interrupted scan from saved work, behind its paid confirmation.
  const openSavedWorkRound = React.useCallback(
    () =>
      showReviewNewRoundDialog({
        previousRound: 1,
        reviewers: [
          {
            id: 'deepsec',
            label: 'DeepSec',
            mark: glyphMark('shield'),
            continuity: 'continues_saved_work',
          },
          {
            id: 'you',
            label: t('reviewWalkthrough.detail.you'),
            mark: personMark('you', 'LB'),
            continuity: 'asked_again',
            required: true,
          },
        ],
        onStart: async () => ({ ok: true }),
      }),
    [],
  );
  React.useEffect(() => {
    if (scene === 'implementation-options' || scene === 'pending-implementation-options') {
      const picker = presentReviewImplementationDestination({
        serverId: 'specimen', sessionCandidates: [], title: t('runPage.review.implementFixes', { count: 2 }),
        source: scene === 'implementation-options' ? { kind: 'branch', base: 'main', head: 'billing/fix' }
          : { kind: 'workingTree', area: 'pending' },
        folderCount: 2, initialCheckFix: false,
      });
      return picker.close;
    }
    if (scene === 'improve-give' || scene.startsWith('improve-give-')) Modal.show({ component: GiveSpecimen, webPlacement: 'top', chrome: REVIEW_HANDOVER_CHROME,
      props: { state: scene === 'improve-give-offline' ? 'offline' : scene === 'improve-give-refused' ? 'refused' : scene === 'improve-give-person' ? 'person' : scene === 'improve-give-person-refused' ? 'person-refused' : undefined } });
    if (scene === 'newround') openNewRound();
    if (scene === 'newround-saved') openSavedWorkRound();
  }, [openNewRound, openSavedWorkRound, scene]);

  if (scene === 'summary' || scene === 'summary-clear' || scene === 'summary-running') {
    return <ReviewSummaryScene state={scene} />;
  }
  if (scene === 'comments') return <CommentWalkScene />;
  if (scene.startsWith('one')) return <ReviewWalkScene scene={scene} />;
  if (scene === 'loading') return <ReviewDetailState kind="loading" />;
  if (scene === 'failed')
    return <ReviewDetailState kind="failed" onRetry={() => undefined} />;

  const rows = (head === 'head-empty' || head === 'head-running' || WAITING_SCENES.includes(head) ? [] : head ? FIXTURES.slice(0, 3) : FIXTURES).map((fixture, index) => ({
    rowId: fixture.finding.id,
    severity: fixture.finding.severity,
    decision: decisions[fixture.finding.id] ?? 'undecided',
    fixed: scene === 'improve-fixed',
    checkerVerdict: checked ? (['ignore', 'differs', 'fix'] satisfies ReviewFindingCheckerVerdict[])[index] : undefined,
  }));
  const pending = rows.filter((row) => row.decision === 'undecided' && !row.fixed).length;
  const accepted = rows.filter((row) => row.decision === 'accept' && !row.fixed).length;
  const byId = new Map(
    FIXTURES.map((fixture) => [fixture.finding.id, fixture] as const),
  );
  const improve = IMPROVE_SCENES[scene];
  const waiting = scene !== 'newround' && !improve && !submitOpen && head !== 'head-decided' && head !== 'head-running' && !WAITING_SCENES.includes(head);
  const blockers = rows.filter(row => row.severity === 'blocker' && row.decision === 'undecided').length;
  const verifiedFacts = reviewHeadFacts({ doubleCheck: rows.length > 0 ? { verified: head ? rows.length : 4, total: rows.length } : null, appCheck: null,
    checks: head === 'head-tried' || head === 'head-reported' ? reviewFindingChecksFact({ byFindingId: TRIED_CHECKS, counts: { tried: 1, reported: 1, read: 1 } }, NO_REVIEWERS) : null });
  return (
    <NavigationTitleChromeProvider showsTitle={phone}><Stack.Screen options={{ headerShown: phone }} />
    <ReviewDetailView
      title={head === 'head-document' ? 'Checkout notes' : 'Fix settings modal remount'}
      subjectIcon={head === 'head-document' ? 'file-text' : 'git-pull-request'}
      meta={[
        { key: 'subject', text: head === 'head-document' ? 'Document' : t('reviewWalkthrough.collection.subjectPullRequest') },
        ...(head === 'head-document' ? [] : [{ key: 'commit', text: '4f2a91c', mono: true }]),
        {
          key: 'round',
          text: t('reviewWalkthrough.detail.round', { round: selectedRound }),
        },
        { key: 'steps', text: t('reviewWalkthrough.detail.roundSteps', { count: 2 }) },
      ]}
      primaryAction={
        improve === 'working' || head === 'head-running' ? { title: head ? t('workflows.transcriptCard.stopReviewing') : t('common.stop'), icon: 'stop', presentation: 'secondary', onPress: () => undefined }
        : improve === 'limit' ? null
        : waiting
          ? {
              title: t('reviewWalkthrough.detail.submitReview'),
              onPress: () => setSubmitOpen(true),
            }
          : pending > 0 || accepted > 0
            ? {
                title: t('runPage.review.implementFixes', { count: accepted }),
                onPress: () => undefined,
              }
            : { title: t('reviewWalkthrough.detail.newRound'), onPress: openNewRound }
      }
      menu={improve === 'working' ? [] : [
        {
          id: 'new-round',
          title: t('reviewWalkthrough.detail.newRound'),
          onSelect: openNewRound,
        },
      ]}
      glanceAction={improve === 'limit' ? <View style={styles.limit}><ReviewLimitReached threads={scene === 'improve-left' ? LEFT_THREADS : LIMIT_THREADS} rounds={rounds.map(round => round.ordinal)} waysOn={scene === 'improve-left' || (scene.startsWith('improve-given') && scene !== 'improve-given-me') ? [] : limitWaysOn(scene === 'improve-unread')} handedToPerson={GIVEN_TO_PERSON[scene ?? '']} onOpen={() => undefined} />
        {scene === 'improve-given-loading' ? <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /> : null}
        {scene === 'improve-given' || scene === 'improve-given-stale' ? <ReviewHolderCard name="Codex" mark={<AgentIcon agentId="codex" size={34} />} round={4} worker="Claude" /> : null}
        {scene === 'improve-given-unknown' || scene === 'improve-given-stale' ? <ReviewHolderUnknown checking={false} onRetry={() => undefined} /> : null}</View>
        : improve ? <>
        {improve === 'working' ? <ReviewRoundThreads threads={FIXING_THREADS} rounds={rounds.map(round => round.ordinal)} nextRound={5} onOpen={() => undefined} /> : null}
        <View style={styles.links}>
        <TextLinkButton size="meta" label={t('reviewImprove.openWorker', { name: 'Claude' })} onPress={() => undefined} />
        {reviewImproveLeftWork(improve) ? <TextLinkButton size="meta" label={t('reviewImprove.handOver')} disabled={scene === 'improve-unread'} onPress={() => undefined} /> : null}
        </View>
        </> : null}
      glance={improve ? projectReviewImproveGlance(improve, { worker: 'Claude', roundOrdinal: rounds.at(-1)!.ordinal, openCounts: { open: scene === 'improve-left' ? 0 : improve === 'limit' ? 2 : pending + accepted, foundAgain: 0, stillFixed: 0 }, unfinishedNames: ['CodeRabbit'] })
        : scene === 'running' || head === 'head-running' ? {
        sentence: t('reviewWalkthrough.detail.glanceRunning'),
        tone: 'quiet',
        live: true,
        facts: reviewerProgressFacts([
          { name: 'clawpatch', progress: { kind: 'slice', phase: 'start', index: 3, total: 12 } },
          { name: 'DeepSec', progress: { kind: 'scan', index: 1, total: 4 } },
        ]),
      } : {
        sentence: rows.length === 0 ? t('reviewWalkthrough.detail.glanceNoFindings') : pending === 0 ? t('reviewWalkthrough.detail.glanceAllDecided')
          : blockers > 0 ? t('reviewWalkthrough.detail.glanceBlockersFound', { count: blockers }) : t('reviewWalkthrough.detail.glanceToDecide', { count: pending }),
        tone: pending > 0 ? 'attention' : 'quiet',
        facts: verifiedFacts,
      }}
      quality={QUALITY_SCENES[scene] ?? null}
      qualityUnavailableReason={scene === 'quality-partial' ? 'partial' : null}
      {...(scene === 'quality-partial' ? { qualityReviewers: PARTIAL_QUALITY_REVIEWERS } : {})}
      notice={
        scene === 'improve-unread' ? <SurfaceStateCard kind="warning" size="line" title={t('reviewImprove.handOverWaits')}
          action={{ label: t('common.retry'), onPress: () => undefined }} />
        : scene === 'round2' || improve || head ? null : (
          <SurfaceStateCard
            kind="warning"
            size="line"
            title="CodeRabbit didn’t finish. Its rate limit was reached at 14:08; Claude and Codex covered every file."
            action={{ label: 'Retry CodeRabbit', onPress: () => undefined }}
          />
        )
      }
      rounds={rounds}
      roundChoices={rounds.map(round => ({ ordinal: round.ordinal, at: null, line: reviewStateLabel(round.state) }))}
      selectedRound={selectedRound}
      onSelectRound={setSelectedRound}
      submit={
        submitOpen && scene.startsWith('request') ? <RequestChangesScene scene={scene} selection={selectionStore} onClose={() => setSubmitOpen(false)} />
        : submitOpen ? (
          <ReviewSubmitPanel
            roundOrdinal={selectedRound}
            caption="Your 2 decisions and 1 comment go with it"
            initialVerdict={{ verdict: 'request_changes' }}
            onCancel={() => setSubmitOpen(false)}
            onSubmit={async () => {
              setSubmitOpen(false);
              return { ok: true };
            }}
          />
        ) : null
      }
      tabs={[
        { id: 'findings', count: head && head !== 'head-empty' && head !== 'head-running' && !WAITING_SCENES.includes(head) ? 3 : null },
        { id: 'changes', count: head ? null : 9 },
        ...(head === 'head-document' ? [] : [{ id: 'walkthrough' as const }]),
        { id: 'runs', count: head ? 2 : reviewRoundReviewerRowCount(SPECIMEN_RUNS_ROUND) },
        { id: 'activity' },
      ]}
      activeTab={tab}
      onSelectTab={setTab}
    >
      {tab === 'findings' ? (
        <ReviewFindingsList
          rows={rows}
          selection={{ store: selectionStore }}
          onOneByOne={pending > 0 ? () => undefined : undefined}
          renderRow={(rowId, divided, selection) => {
            const fixture = byId.get(rowId)!;
            const checkerVerdict = rows.find(row => row.rowId === rowId)?.checkerVerdict;
            const duplicate = rows[1];
            const suggestions = checked && rowId === rows[0]?.rowId && duplicate ? [{
              key: 'checker-duplicate', source: 'Claude', reason: 'The other finding covers the same remount.',
              category: { kind: 'duplicate' as const, commentId: duplicate.rowId },
            }, {
              key: 'checker-fixed', source: 'Codex', reason: 'The shared modal now keeps its position.',
              category: { kind: 'already_fixed' as const },
            }, {
              key: 'checker-fix-scope', source: 'Agent', reason: 'This only needs the existing settings route.',
              category: { kind: 'oversized_fix' as const },
            }] : [];

            const checkedFix = scene === 'fixed-checked' && rowId === 'f1';
            const reopenedFix = scene === 'fix-still-there' && rowId === 'f1';
            return (
              <ReviewFindingRow
                rowId={rowId}
                finding={fixture.finding}
                attribution={{
                  label: fixture.reviewers
                    .map((reviewer) => reviewer.label)
                    .join(' and '),
                  backendIds: fixture.reviewers.map(
                    (reviewer) => reviewer.backendId,
                  ),
                }}
                reviewers={fixture.reviewers}
                check={head === 'head-tried' || head === 'head-reported' ? checkOf(rowId, head === 'head-reported' && rowId === 'f2') : null}
                original={null}
                density="page"
                divided={divided}
                decision={decisions[rowId] ?? 'undecided'}
                decisionDisabled={false}
                decisionNote={null}
                resolution={scene === 'improve-fixed' ? t('reviewWalkthrough.detail.fixed') : checkedFix ? t('reviewWalkthrough.detail.fixedChecked') : null}
                facts={reviewFindingFacts({ appearance: undefined, besidePreExisting: true, roundOrdinal: selectedRound, checkerVerdict,
                  scopeAttribution: scene !== 'attribution' ? undefined : rowId === 'f1' ? 'pre_existing' : 'in_selected_changes',
                  ...(reopenedFix ? { fixCheck: { kind: 'reopened', reason: 'The other settings route still remounts the modal.' } } : {}) })}
                decisionHistory={<FindingSuggestionReasons findingId={rowId} suggestions={suggestions}
                  showGuidance={(decisions[rowId] ?? 'undecided') === 'undecided'}
                  titleForComment={id => byId.get(id)?.finding.title} onOpenFinding={setOpenRowId} />}
                onDecide={(id, decision) =>
                  setDecisions((current) => ({ ...current, [id]: decision }))
                }
                followUp={FOLLOW_UP}
                threadEntries={[]}
                pendingQuestion={null}
                expanded={openRowId === rowId}
                onToggleExpanded={(id) =>
                  setOpenRowId((current) => (current === id ? null : id))
                }
                askContext={ASK_CONTEXT}
                onAsk={ask}
                selection={selection}
              />
            );
          }}
        />
      ) : tab === 'changes' ? (
        <>
          {commentReadFailed || commentPageFailed ? <ReviewCommentReadControls
            comments={{ status: commentReadFailed ? 'failed' : 'loaded',
              cursor: commentPageFailed ? 'next' : null, loadingMore: false, loadMoreFailed: commentPageFailed,
              refresh: retryNothing, loadMore: retryNothing }}
            retryTestID="review-round-changes:comments-retry" moreTestID="review-round-changes:comments-more" /> : null}
          <ReviewChangesUnavailable
            reason={null}
            comments={commentReadFailed || commentPageFailed ? [] : NO_MACHINE_COMMENTS}
            onOpenComment={(id) => {
              setTab('findings');
              setOpenRowId(id);
            }}
          />
        </>
      ) : tab === 'runs' ? (
        <ReviewRoundRuns round={SPECIMEN_RUNS_ROUND} scope={null} subjectKind="comparison" onRetry={retryNothing} />
      ) : (
        <View style={styles.placeholder} />
      )}
    </ReviewDetailView>
    </NavigationTitleChromeProvider>
  );
}

const styles = StyleSheet.create((theme) => ({
  placeholder: { minHeight: theme.space.s48 },
  comments: { width: '100%', maxWidth: 720, alignSelf: 'center', padding: theme.space.s24 },
  limit: { gap: 18 },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
  summaryPage: { flex: 1, padding: theme.space.s24, alignItems: 'center', backgroundColor: theme.colors.surface.base },
  summaryCard: {
    width: '100%', maxWidth: 680,
  },
}));

/** Fixture-only Session states in the real structured result frame; no Run or vendor work is started. */
function ReviewSummaryScene({ state }: Readonly<{ state: 'summary' | 'summary-clear' | 'summary-running' }>) {
  const clear = state === 'summary-clear';
  const running = state === 'summary-running';
  return (
    <View style={styles.summaryPage}>
      <View style={styles.summaryCard}>
        <ExecutionRunResultLayout presentation="message" testID={`review-session-${state}`}>
        <ReviewSummary
          subject={clear ? 'turn 7' : running ? 'turn 6' : 'this session'}
          status={{ label: clear ? 'Clear' : running ? 'Reviewing' : 'Needs decision', tone: 'quiet' }}
          glance={{ sentence: clear ? 'Nothing to fix in this turn' : running ? 'Claude is done · Codex is running' : '2 blockers found', tone: clear || running ? 'quiet' : 'attention', facts: [] }}
          rows={clear || running ? [] : FIXTURES.slice(0, 2).map((fixture) => ({
            rowId: fixture.finding.id,
            severity: fixture.finding.severity,
            title: fixture.finding.title,
            reviewer: fixture.reviewers.map((reviewer) => reviewer.label).join(' and '),
            location: formatReviewFindingLocation(fixture.finding),
            decision: fixture.decision,
          }))}
          more={clear || running ? null : { label: '4 more findings and 1 question · Show', onPress: () => undefined }}
          reviewers={clear ? [{ label: 'Claude', backendId: 'claude' }] : [{ label: 'Claude', backendId: 'claude' }, { label: 'Codex', backendId: 'codex' }]}
          onOpenReview={() => undefined}
        />
        </ExecutionRunResultLayout>
      </View>
    </View>
  );
}

const SMALL_REMARKS: ReadonlySet<string> = new Set(['f4', 'f5', 'f6']);
/** As the Review's own apply Action writes it. */
const walkMessage = (ids: readonly string[]) => `${buildReviewFindingsFixInstructionsV1(false)}\n\n${renderReviewFindingsForVerifyV1(FIXTURES.flatMap(({ finding }) => ids.includes(finding.id) ? [finding] : []))}`;
/** `one`: the walk from its first card. `one-small`: only small remarks are left. `one-send`: everything decided. `one-arrived`: a finding came while it was open.
 * `one-newer`: a second round settled during the walk. `one-newer-end`: the same on the last card.
 * `one-offline`: its Home stopped answering on a finding whose body only repeats its title. */
/** Its last finding is still open: Ignore leads to the last card, with what stays as it is. */
const LEAVE_KIND_SCENES: readonly string[] = ['one-stay', 'one-keep', 'one-kept', 'one-keep-refused', 'one-keep-off'];

/** The last card's offer, without a Project behind it: `one-stay` closed, `one-keep` opened, `one-kept` saved, `one-keep-refused` and `one-keep-off` refused. */
function ReviewLeaveKindSpecimen({ scene, children }: Readonly<{ scene: string; children: (parts: ReviewLeaveKindParts) => React.ReactNode }>) {
  const [open, setOpen] = React.useState(scene !== 'one-stay');
  const [draft, setDraft] = React.useState(() => t('reviewOneByOne.leaveKindProposal', { title: FIXTURES.find(({ finding }) => finding.id === 'f4')!.finding.title }));
  const [saved, setSaved] = React.useState(scene === 'one-kept');
  const base = { layer: 'shared', teamName: 'Studio Nord', contextHref: '/projects/shop/context' } as const;
  const save = async () => { setSaved(true); return { kind: 'saved' } as const; };
  const offered = { ...base, offered: true, proposedSentence: draft, draft } as const;
  return children(useLeaveKindParts({ open, offline: false, choices: [{ rowId: 'f4', title: draft }], onOpen: () => setOpen(true), onClose: () => setOpen(false), onOpenContext: () => undefined,
    leave: scene === 'one-keep-off' ? { ...base, status: 'refused', offered: false, refusal: { kind: 'refused', errorCode: 'review_instructions_off' } }
      : saved ? { ...offered, status: 'saved' }
      : scene === 'one-keep-refused' ? { ...offered, status: 'refused', refusal: { kind: 'refused', errorCode: 'source_conflict' }, setDraft, save }
      : { ...offered, status: 'ready', setDraft, save } }));
}

function ReviewWalkScene({ scene }: Readonly<{ scene: string }>) {
  const [decisions, setDecisions] = React.useState<Readonly<Record<string, ReviewFindingDecision | 'undecided'>>>(() => Object.fromEntries(
    FIXTURES.map(({ finding, decision }) => [finding.id, scene === 'one-send' || scene === 'one-newer-end' || LEAVE_KIND_SCENES.includes(scene) ? decision === 'undecided' ? finding.id !== 'f4' ? 'accept' : scene === 'one-send' || scene === 'one-newer-end' ? 'reject' : 'undecided' : decision
      : scene === 'one-small' && !SMALL_REMARKS.has(finding.id) ? 'accept' : 'undecided'])));
  const [arrived, setArrived] = React.useState(false);
  React.useEffect(() => { if (scene === 'one-arrived') setArrived(true); }, [scene]);
  const offline = scene === 'one-offline';
  const fixtures = scene === 'one-arrived' && !arrived ? FIXTURES.filter(({ finding }) => finding.id !== 'f2')
    : offline ? FIXTURES.slice(1).map(fixture => ({ ...fixture, finding: { ...fixture.finding, summary: `${fixture.finding.title}.` } }))
    : scene === 'one-small' ? FIXTURES.map(fixture => SMALL_REMARKS.has(fixture.finding.id) ? { ...fixture, finding: { ...fixture.finding, severity: 'nit' as const } } : fixture) : FIXTURES;
  const rows = fixtures.map(({ finding, reviewers }) => ({ rowId: finding.id, finding, reviewers, decision: decisions[finding.id] ?? 'undecided' as const,
    decisionEditable: true, decidable: true, fixed: false, undoDecisionRevision: 1 }));
  const decide = (ids: readonly string[], decision: ReviewFindingDecision | 'undecided') =>
    setDecisions(current => ({ ...current, ...Object.fromEntries(ids.map(id => [id, decision])) }));
  const leaveKind = LEAVE_KIND_SCENES.includes(scene);
  const folder = scene === 'one-nofolder' ? null : '/Users/nora/code/shop';
  // A phone's bar names the walk, as on the Review's own page; on a computer the walk draws its head itself.
  const phone = useDeviceType() === 'phone';
  return <NavigationTitleChromeProvider showsTitle={phone}><Stack.Screen options={{ headerShown: phone }} /><ReviewOneByOne title="Fix settings modal remount" rows={rows} onShow={() => undefined} askable={() => true} talking={() => false}
    round={scene.startsWith('one-newer') ? t('reviewWalkthrough.detail.round', { round: 1 }) : undefined} newer={scene.startsWith('one-newer') ? { from: 1, round: 2, onLook: () => undefined } : undefined}
    offline={offline} notice={offline ? <SurfaceFreshnessLine glyph="cloud-slash" presentation="inline" reason={t('sidebarFooter.homeUnreachableLine', { home: 'Studio' })}
      action={{ label: t('common.retry'), onPress: () => undefined }} /> : null}
    findingFacts={id => id === 'f3' ? [t('reviewWalkthrough.detail.preExisting')] : []}
    renderFinding={(rowId, asking, arrange) => {
      const fixture = fixtures.find(({ finding }) => finding.id === rowId)!;
      return <ReviewFindingPageBody arrange={arrange} excerptOf={NO_MACHINE_COMMENTS.find(({ id }) => id === rowId)} rowId={rowId}
        check={scene === 'one-tried' ? checkOf(rowId, false) : scene === 'one-picture' ? checkOf('f2', true) : null}
        finding={rowId === 'f2' ? { ...fixture.finding, evidence: 'Read the code, didn’t run it. The save has no way to know that the modal closed.' } : fixture.finding} attribution={null} reviewers={[]} original={null}
        decisionHistory={fixture.finding.filePath ? <ReviewWalkCardLink testID="review-one:whole-file" icon="file-text" label={t('reviewOneByOne.wholeFile')} onPress={() => undefined} /> : null}
        density="page" divided={false} decision={decisions[rowId] ?? 'undecided'} decisionDisabled={false} decisionNote={null} onDecide={() => undefined}
        followUp={asking ? FOLLOW_UP : null} threadEntries={[]} pendingQuestion={null} expanded onToggleExpanded={() => undefined}
        askContext={ASK_CONTEXT} onAsk={ask} ask={ask} />;
    }}
    renderAsk={rowId => <ReviewFindingAskField onCard rowId={rowId} askContext={rowId === 'f1' ? ASK_CONTEXT : { ...ASK_CONTEXT, recipient: { label: 'Claude', accessibilityLabel: 'Claude', backendIds: ['claude'] } }} onAsk={ask} />}
    withLeaveKind={leaveKind ? (_left, card) => <ReviewLeaveKindSpecimen scene={scene}>{card}</ReviewLeaveKindSpecimen> : undefined}
    renderSmall={rowId => <ReviewFindingCodeCorner finding={fixtures.find(({ finding }) => finding.id === rowId)!.finding} excerptOf={NO_MACHINE_COMMENTS.find(({ id }) => id === rowId)} />}
    onDecide={(id, decision) => decide([id], decision)} onDecideMany={async (ids, decision) => { decide(ids, decision); return { failed: [] }; }}
    onUndo={async id => { decide([id], 'undecided'); return true; }} onOpenFinding={() => undefined} onDone={() => undefined}
    acceptedRowIds={rows.filter(row => row.decision === 'accept').map(row => row.rowId)} sendBlocked={false} sending={false}
    prepare={async ids => ({ text: walkMessage(ids), folder })} send={async () => false} /></NavigationTitleChromeProvider>;
}

/** The open comments of a pull request in GitHub: how many there are, and one by one. */
function CommentWalkScene() {
  const phone = useDeviceType() === 'phone';
  return <NavigationTitleChromeProvider showsTitle={phone}><Stack.Screen options={{ headerShown: phone }} />
    <View style={styles.comments}><CommentWalk comments={WALK_COMMENTS} sourceName="GitHub" sourceKind="github" subject="#48" recipient={{ label: 'Claude', agentId: 'claude' }}
      onReply={async () => ({ status: 'done' })} onFix={async () => ({ status: 'done' })} /></View>
  </NavigationTitleChromeProvider>;
}

const WALK_COMMENTS: CommentWalkProps['comments'] = [
  { id: 'spaces', author: 'Review bot', authorIsBot: true, written: '12:04', path: 'src/postcode.js', line: 9, body: 'Spaces are not removed before the length is checked, so “114 55” is refused.',
    lines: [{ kind: 'removed', number: 9, text: 'return fits(code, land)' }, { kind: 'added', number: 9, text: 'return fits(noSpaces(code), land)' }] },
  { id: 'zero', author: 'Review bot', authorIsBot: true, written: '12:04', path: 'src/shipping-label.js', line: 32, body: 'Number() drops a zero at the start. Is that wanted here?',
    lines: [{ kind: 'context', number: 32, text: 'const code = Number(order.postcode)' }] },
  { id: 'list', author: 'Review bot', authorIsBot: true, written: '12:04', path: 'src/checkout.js', line: 52, body: 'What happens for a country that isn’t in the list?',
    lines: [{ kind: 'context', number: 52, text: 'const n = digits[land]' }, { kind: 'context', number: 53, text: 'say(`Enter ${n} digits`)' }] },
  { id: 'nit', author: 'sam', written: '12:20', path: 'src/postcode.js', line: 2, body: 'Nit: the export isn’t used.\n\nWe read it from `index.js` everywhere, so this one can go.',
    lines: [{ kind: 'context', number: 2, text: 'export default fits' }], answers: [{ id: 'a1', author: 'nora', body: 'I kept it for the label printer.' }] },
].map(comment => ({ ...comment, onOpenFile: () => undefined, onOpenSource: () => undefined }) as CommentWalkProps['comments'][number]);
