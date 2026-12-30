import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionGoalControlContent } from '@/components/sessions/workState/SessionGoalControlContent';
import { SessionGoalNotStartedView } from '@/components/sessions/workState/SessionGoalNotStarted';
import { KEEP_GOING_DEFAULT_INPUTS } from '@/components/sessions/workState/sessionGoalContinuation';
import type { SessionGoalConditionView, SessionGoalPastAnswerView } from '@/components/sessions/workState/SessionGoalConditions';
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
  conditions?: 'all' | 'past' | 'stuck';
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
  { id: 'conditions-stuck', goal: goal({ tokensUsed: 48_200, timeUsedSeconds: 840 }), standing: { kind: 'stopped', reason: { code: 'agentFinished', runId: 'run' } }, conditions: 'stuck' },
  { id: 'reached', goal: goal({ status: 'complete', tokensUsed: 96_400, timeUsedSeconds: 1_980 }), standing: { kind: 'reached' } },
];

export function GoalStatesSpecimen() {
  return (
    <ScrollView testID="specimen-goal-states" contentContainerStyle={styles.page}>
      {STATES.map((state) => (
        <View key={state.id} testID={`specimen-goal-state-${state.id}`} style={styles.card}>
          <GoalCard state={state} />
        </View>
      ))}
      {[goal(), goal({ status: 'paused' }), goal({ title: 'Keep going until every checkout test passes on Safari, Chrome and Firefox, with the page loading in under two seconds on a slow phone and no payment lost' })].map((item, index) => (
        <View key={index} testID={`specimen-goal-empty-${index}`} style={styles.conversation}>
          <SessionGoalNotStartedView goal={item} run={noop} starting={false} error={null} onChange={noop} />
        </View>
      ))}
    </ScrollView>
  );
}

function GoalCard({ state }: Readonly<{ state: (typeof STATES)[number] }>) {
  const [drafts, setDrafts] = React.useState(CONDITIONS.map(({ id, name, target }) => ({ id, name, target })));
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
      conditions={state.conditions ? { items: state.conditions === 'stuck' ? STUCK : CONDITIONS, past: state.conditions === 'past' ? PAST : [], drafts, onDraftsChange: setDrafts, onReset: noop, onLeaveOut: noop }
        : state.id === 'none' ? { items: [], past: [], drafts: [], onDraftsChange: noop, onReset: noop } : null}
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
  conversation: { width: 720, maxWidth: '100%', height: 420 },
}));
