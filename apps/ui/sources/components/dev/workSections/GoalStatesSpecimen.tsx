import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionGoalControlContent } from '@/components/sessions/workState/SessionGoalControlContent';
import { SessionGoalCardView } from '@/components/sessions/workState/SessionGoalInConversation';
import { SessionGoalNotStartedView } from '@/components/sessions/workState/SessionGoalNotStarted';
import { KEEP_GOING_DEFAULT_INPUTS } from '@/components/sessions/workState/sessionGoalContinuation';
import { SessionGoalConditionsEditor, type SessionGoalConditionDraft, type SessionGoalConditionView, type SessionGoalPastAnswerView, type SessionGoalReview, type SessionGoalScriptSource } from '@/components/sessions/workState/SessionGoalConditions';
import { SessionGoalScriptReadingLine, type SessionGoalScriptReadingState } from '@/components/sessions/workState/SessionGoalScriptConditions';
import type { SessionGoalStanding } from '@/components/sessions/workState/useSessionGoalStanding';
import type { SessionKeepGoingTrigger } from '@/components/sessions/workState/useSessionKeepGoingTrigger';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';

/** Dev-only: every state of a Session's goal, drawn by the real Goal control and the real empty conversation. */

const noop = () => {};
const goal = (patch: Partial<SessionWorkStateItem> = {}): SessionWorkStateItem => ({
  id: 'goal', kind: 'goal', origin: 'happier', status: 'active', title: 'Sell the last forty planters', updatedAt: Date.now(),
  goalCapabilities: { canEdit: true, canStop: true, canClear: true }, ...patch,
});
const keepGoing: SessionKeepGoingTrigger = {
  phase: 'loaded', attachment: null, inputs: KEEP_GOING_DEFAULT_INPUTS, on: false, busy: false, error: null, setOn: noop, setInputs: noop,
};

const CONDITIONS: readonly SessionGoalConditionView[] = [
  { id: 'links', name: 'Links on the page', target: 'All open', state: { kind: 'met', label: 'Checked' }, onOpen: noop },
  { id: 'offer', name: 'Offer and dates', target: 'The same everywhere', state: { kind: 'notMet', label: 'No', detail: 'the email says 20%, the page 15%' }, onOpen: noop },
  { id: 'orders', name: 'Orders from the sale', target: 'At least 120', state: { kind: 'notKnown', label: 'Not known yet' } },
];
const PERSON: readonly SessionGoalConditionView[] = [
  { id: 'read', name: 'Tone of the emails', target: 'I would send them myself', state: { kind: 'met', label: 'You looked at it, 2m ago' }, personAnswer: 'yes' },
  { id: 'photos', name: 'Photos of the planters', target: 'Bright, one per colour', state: { kind: 'notKnown', label: 'Not yet', detail: 'Ana Ferreira, 1h ago', needsYou: true }, stuck: true, personAnswer: 'no' },
  { id: 'price', name: 'Price', target: 'Fair next to last spring', state: { kind: 'notKnown', label: 'Not known yet', detail: 'a person has to confirm it', needsYou: true }, stuck: true, personAnswer: null },
  CONDITIONS[0]!,
];
const STUCK: readonly SessionGoalConditionView[] = [CONDITIONS[0]!, { id: 'phone', name: 'It works on an old iPhone', target: 'Every page', state: { kind: 'notKnown', label: 'Not known yet', detail: 'no such phone is connected here' }, stuck: true, onOpen: noop }];
const PAST: readonly SessionGoalPastAnswerView[] = [
  { id: 'offer-1', name: 'Offer and dates', target: '20% everywhere', state: { kind: 'met', label: 'Checked' }, changed: 'Changed 2h ago', reason: 'The sale starts at 15% this year', onOpen: noop },
  { id: 'price-0', name: 'Price', target: 'Fair next to last spring', changed: 'Left out 3h ago', leftOut: true, state: { kind: 'notKnown', label: 'Not known yet' } },
];

const STATES: readonly Readonly<{
  id: string;
  goal: SessionWorkStateItem | null;
  standing: SessionGoalStanding;
  others?: boolean;
  native?: boolean;
  error?: string;
  conditions?: 'all' | 'past' | 'person' | 'stuck';
}>[] = [
  { id: 'none', goal: null, standing: { kind: 'unknown' } },
  { id: 'none-others', goal: null, standing: { kind: 'unknown' }, others: true },
  { id: 'not-started', goal: goal(), standing: { kind: 'notStarted' } },
  { id: 'waits-for-start', goal: goal({ status: 'pending' }), standing: { kind: 'notStarted', waitsForStart: true }, native: true },
  { id: 'not-taken', goal: goal({ status: 'blocked' }), standing: { kind: 'stopped', reason: { code: 'notTaken', cause: 'claude_goal_live_session_unavailable' } }, native: true },
  { id: 'not-recorded', goal: goal({ status: 'blocked' }), standing: { kind: 'stopped', reason: { code: 'notTaken', cause: 'session_goal_control_failed', failure: { phase: 'host_publication_rejected' } } }, native: true },
  { id: 'working', goal: goal({ tokensUsed: 48_200, timeUsedSeconds: 840 }), standing: { kind: 'working' } },
  { id: 'finished', goal: goal({ tokensUsed: 48_200, timeUsedSeconds: 840 }), standing: { kind: 'stopped', reason: { code: 'agentFinished' } } },
  { id: 'rounds', goal: goal({ tokensUsed: 212_000, timeUsedSeconds: 3_900 }), standing: { kind: 'stopped', reason: { code: 'rounds', rounds: 4, runId: 'run' } }, others: true },
  { id: 'disagreed', goal: goal(), standing: { kind: 'stopped', reason: { code: 'secondOpinion', runId: 'run' } } },
  { id: 'budget', goal: goal({ tokenBudget: 200_000, tokensUsed: 201_400 }), standing: { kind: 'stopped', reason: { code: 'budget' } } },
  { id: 'failed', goal: goal(), standing: { kind: 'stopped', reason: { code: 'failed', cause: 'target_unavailable', runId: 'run' } } },
  { id: 'refused', goal: goal(), standing: { kind: 'notStarted' }, error: 'This computer is offline.' },
  { id: 'paused', goal: goal({ status: 'paused' }), standing: { kind: 'unknown' } },
  { id: 'paused-native', goal: goal({ status: 'paused' }), standing: { kind: 'unknown' }, native: true },
  { id: 'conditions', goal: goal(), standing: { kind: 'notStarted' }, conditions: 'all' },
  { id: 'conditions-open', goal: goal({ tokensUsed: 48_200, timeUsedSeconds: 840 }), standing: { kind: 'stopped', reason: { code: 'agentFinished', runId: 'run' } }, conditions: 'past' },
  { id: 'conditions-person', goal: goal(), standing: { kind: 'notStarted' }, conditions: 'person' },
  { id: 'conditions-person-reader', goal: goal({ goalCapabilities: { canEdit: false, canStop: false, canClear: false } }), standing: { kind: 'notStarted' }, conditions: 'person' },
  { id: 'conditions-stuck', goal: goal({ tokensUsed: 48_200, timeUsedSeconds: 840 }), standing: { kind: 'stopped', reason: { code: 'agentFinished', runId: 'run' } }, conditions: 'stuck' },
  { id: 'reached', goal: goal({ status: 'complete', tokensUsed: 96_400, timeUsedSeconds: 1_980 }), standing: { kind: 'reached' } },
];

const script = (name: string): SessionGoalScriptSource => ({ kind: 'project_script', report: { kind: 'reading' },
  input: { workspace: { serverId: 'home', workspaceId: 'shop', machineId: 'mac', rootPath: '~/shop' }, selection: { kind: 'named', name } } });
const measured = (id: string, patch: Partial<SessionGoalConditionDraft>, unit = 's'): SessionGoalConditionDraft => ({
  id, name: 'Checkout page load', target: '2', proof: 'self', source: { from: script('bench'), comparator: 'lte', unit, measures: null }, ...patch });
const saved = (id: string, name: string, measure: string, unit: string, target: string): SessionGoalConditionDraft => ({
  id, name, target, proof: 'self', source: { comparator: 'gte', unit, chosen: true, called: name, measures: { measure, subject: 'shop' }, from: { kind: 'reading',
    binding: { action: { pluginId: 'happier.analytics-views', localId: 'read-analytics-selection' }, inputs: {}, measure, unit, subject: 'shop', granularity: 'week', rangeInput: 'range' } } } });
const NUMBERS: readonly SessionGoalConditionDraft[] = [
  measured('read', {}), measured('unread', { name: '', target: '' }, ''), measured('busy', { target: '' }),
  measured('failed', {}), measured('asks', {}), { id: 'words', name: 'Offer and dates', target: 'The same everywhere', proof: 'self' },
];
/** Numbers of a saved chart: read, not read yet, and refused in the source's own words. */
const SAVED_NUMBERS: readonly SessionGoalConditionDraft[] = [
  saved('signups', 'Signups per week', 'conversionFromStart', 'ratio', '5'), saved('visits', 'Visits to the shop', 'visits', 'count', ''),
  saved('orders', 'Orders started', 'events', 'count', '120'),
];
const REVIEWS: readonly SessionGoalReview[] = [
  { id: 'checkout', title: 'Checkout on phones', rounds: [{ ordinal: 1, state: 'Finished' }, { ordinal: 2, state: 'Finished' }, { ordinal: 3, state: 'Running' }] },
  { id: 'copy', title: 'Words of the emails', rounds: [{ ordinal: 1, state: 'Finished' }] },
];
const REVIEWED: readonly SessionGoalConditionDraft[] = [
  { id: 'rounds', name: 'Checkout on phones', target: 'Nothing left to fix', proof: 'independent', review: { reviewId: 'checkout', roundOrdinal: 3 } },
  { id: 'one', name: 'Words of the emails', target: 'I would send them myself', proof: 'independent', review: { reviewId: 'copy', roundOrdinal: 1 } },
  { id: 'gone', name: 'Prices', target: 'Fair next to last spring', proof: 'independent', review: { reviewId: 'older', roundOrdinal: 2 } },
];
const READINGS: Readonly<Record<string, SessionGoalScriptReadingState>> = {
  read: { kind: 'read', value: '3.4 s', at: Date.now() - 120_000 }, unread: { kind: 'unread', again: false }, busy: { kind: 'reading' },
  signups: { kind: 'read', value: '4.24% (21 Dec – 27 Dec)', at: Date.now() - 20_000 }, orders: { kind: 'problem', reason: 'You can’t open this Environment.' },
  failed: { kind: 'problem', reason: 'the script didn’t report a number' }, asks: { kind: 'needsPerson' },
};

/** The card at the end of a conversation: at work, waiting for the person, and with one condition left out. */
const TESTS_PASS: SessionGoalConditionView = { id: 'tests', name: 'All tests pass', target: 'All tests pass', state: { kind: 'met', label: 'Checked', detail: '214 of 214' }, onOpen: noop };
const NOT_EASIER: SessionGoalConditionView = { id: 'easier', name: 'No test is taken out or made easier', target: 'No test is taken out or made easier', state: { kind: 'met', label: 'Checked' } };
const OLD_PHONE: SessionGoalConditionView = { id: 'iphone', name: 'It works on an old iPhone', target: 'It works on an old iPhone', state: { kind: 'notKnown', label: 'Not known yet', detail: 'a person has to confirm it', needsYou: true }, stuck: true, personAnswer: null };
const CARDS: readonly Readonly<{ id: string; passed: number; working: boolean; items: readonly SessionGoalConditionView[]; past?: readonly SessionGoalPastAnswerView[] }>[] = [
  { id: 'working', passed: 205, working: true, items: [{ ...TESTS_PASS, state: { kind: 'notMet', label: 'No', detail: '205 of 214' } }, NOT_EASIER, OLD_PHONE] },
  { id: 'needs-you', passed: 214, working: false, items: [TESTS_PASS, NOT_EASIER, OLD_PHONE] },
  { id: 'left-out', passed: 214, working: false, items: [TESTS_PASS, NOT_EASIER], past: [{ id: 'iphone-0', name: 'It works on an old iPhone', target: 'It works on an old iPhone', changed: 'Left out 2m ago', leftOut: true, state: { kind: 'notKnown', label: 'Not known yet' } }] },
];

function ConversationCard({ card }: Readonly<{ card: (typeof CARDS)[number] }>) {
  const answered: SessionWorkStateItem = goal({ revision: 'r1', conditionAnswers: [{
    conditionId: 'tests', revision: 'r1', condition: { name: 'All tests pass', kind: 'qualitative', words: 'All tests pass' }, verdict: card.passed === 214 ? 'met' : 'not_met', reason: '',
    coverage: { passed: card.passed, checked: 214, total: 214 },
  } as unknown as NonNullable<SessionWorkStateItem['conditionAnswers']>[number]] });
  return <SessionGoalCardView goal={answered} lines={{ items: card.items, past: card.past ?? [] }} working={card.working} busy={false} onAnswer={noop} onLeaveOut={noop} />;
}

function NumbersCard({ initial }: Readonly<{ initial: readonly SessionGoalConditionDraft[] }>) {
  const [drafts, setDrafts] = React.useState(initial);
  return <SessionGoalConditionsEditor drafts={drafts} onChange={setDrafts} scripts={[script('bench'), script('size')]} reviews={REVIEWS} pickSavedNumber={noop}
    renderReading={({ conditionId, source }) => <SessionGoalScriptReadingLine state={READINGS[conditionId] ?? { kind: 'unread', again: false }}
      disabled={false} onRead={noop} onOpenScripts={source.kind === 'project_script' ? noop : undefined} />} />;
}

export function GoalStatesSpecimen() {
  return (
    <ScrollView testID="specimen-goal-states" contentContainerStyle={styles.page}>
      {STATES.map((state) => (
        <View key={state.id} testID={`specimen-goal-state-${state.id}`} style={styles.card}>
          <GoalCard state={state} />
        </View>
      ))}
      <View testID="specimen-goal-state-numbers" style={styles.card}><NumbersCard initial={NUMBERS} /></View>
      <View testID="specimen-goal-state-saved-numbers" style={styles.card}><NumbersCard initial={SAVED_NUMBERS} /></View>
      <View testID="specimen-goal-state-reviewed" style={styles.card}><NumbersCard initial={REVIEWED} /></View>
      {CARDS.map(card => <View key={card.id} testID={`specimen-goal-card-${card.id}`} style={styles.transcript}><ConversationCard card={card} /></View>)}
      {[goal(), goal({ status: 'paused' }), goal({ title: 'Keep going until every checkout test passes on Safari, Chrome and Firefox, with the page loading in under two seconds on a slow phone and no payment lost' })].map((item, index) => (
        <View key={index} testID={`specimen-goal-empty-${index}`} style={styles.conversation}>
          <SessionGoalNotStartedView goal={item} run={noop} starting={false} error={null} onChange={noop} />
        </View>
      ))}
    </ScrollView>
  );
}

function GoalCard({ state }: Readonly<{ state: (typeof STATES)[number] }>) {
  const [drafts, setDrafts] = React.useState<readonly SessionGoalConditionDraft[]>(() =>
    CONDITIONS.map(({ id, name, target }) => ({ id, name, target, proof: id === 'offer' ? 'person' : 'self' })),
  );
  const [objective, setObjective] = React.useState(state.goal?.title ?? '');
  return (
    <SessionGoalControlContent
      goal={state.goal}
      draftObjective={objective}
      onDraftObjectiveChange={setObjective}
      budgetEnabled={typeof state.goal?.tokenBudget === 'number'}
      draftBudget={state.goal?.tokenBudget ? String(state.goal.tokenBudget) : ''}
      budgetChanged={false}
      onBudgetEnabledChange={noop}
      onDraftBudgetChange={noop}
      onResetBudget={noop}
      onSave={noop}
      onPause={noop}
      onResume={noop}
      onComplete={noop}
      onClear={noop}
      standing={{ standing: state.standing, othersHere: state.others === true, starting: false, error: state.error ?? null, onStart: noop, onSetAgain: noop, onOpenRun: noop }}
      conditions={state.conditions ? { items: state.conditions === 'stuck' ? STUCK : state.conditions === 'person' ? PERSON : CONDITIONS, past: state.conditions === 'past' ? PAST : [], ready: true, drafts, onDraftsChange: setDrafts, onReset: noop, onLeaveOut: noop, onAnswer: noop }
        : state.id === 'none' ? { items: [], past: [], ready: true, drafts: [], onDraftsChange: noop, onReset: noop } : null}
      continuation={{ nativeGoalOwner: state.native === true, agentLabel: 'Claude', keepGoing }}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { padding: theme.space.s16, gap: theme.space.s16, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
  // The Goal control's popover width and inset (`SessionWorkStateContent`).
  card: {
    width: 420, maxWidth: '100%', paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14, borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.elevated,
  },
  transcript: { width: 752, maxWidth: '100%' },
  conversation: { width: 720, maxWidth: '100%', height: 420 },
}));
