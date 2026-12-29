import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionGoalControlContent } from '@/components/sessions/workState/SessionGoalControlContent';
import { SessionGoalNotStartedView } from '@/components/sessions/workState/SessionGoalNotStarted';
import { KEEP_GOING_DEFAULT_INPUTS } from '@/components/sessions/workState/sessionGoalContinuation';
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

const STATES: readonly Readonly<{
  id: string;
  goal: SessionWorkStateItem | null;
  standing: SessionGoalStanding;
  others?: boolean;
  native?: boolean;
  error?: string;
}>[] = [
  { id: 'none', goal: null, standing: { kind: 'unknown' } },
  { id: 'none-others', goal: null, standing: { kind: 'unknown' }, others: true },
  { id: 'not-started', goal: goal(), standing: { kind: 'notStarted' } },
  { id: 'working', goal: goal({ tokensUsed: 48_200, timeUsedSeconds: 840 }), standing: { kind: 'working' } },
  { id: 'finished', goal: goal({ tokensUsed: 48_200, timeUsedSeconds: 840 }), standing: { kind: 'stopped', reason: { code: 'agentFinished' } } },
  { id: 'rounds', goal: goal({ tokensUsed: 212_000, timeUsedSeconds: 3_900 }), standing: { kind: 'stopped', reason: { code: 'rounds', rounds: 4, runId: 'run' } }, others: true },
  { id: 'disagreed', goal: goal(), standing: { kind: 'stopped', reason: { code: 'secondOpinion', runId: 'run' } } },
  { id: 'budget', goal: goal({ tokenBudget: 200_000, tokensUsed: 201_400 }), standing: { kind: 'stopped', reason: { code: 'budget' } } },
  { id: 'failed', goal: goal(), standing: { kind: 'stopped', reason: { code: 'failed', cause: 'target_unavailable', runId: 'run' } } },
  { id: 'refused', goal: goal(), standing: { kind: 'notStarted' }, error: 'This computer is offline.' },
  { id: 'paused', goal: goal({ status: 'paused' }), standing: { kind: 'unknown' } },
  { id: 'paused-native', goal: goal({ status: 'paused' }), standing: { kind: 'unknown' }, native: true },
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
      {[goal(), goal({ title: 'Keep going until every checkout test passes on Safari, Chrome and Firefox, with the page loading in under two seconds on a slow phone and no payment lost' })].map((item, index) => (
        <View key={index} testID={`specimen-goal-empty-${index}`} style={styles.conversation}>
          <SessionGoalNotStartedView goal={item} run={noop} starting={false} error={null} onChange={noop} />
        </View>
      ))}
    </ScrollView>
  );
}

function GoalCard({ state }: Readonly<{ state: (typeof STATES)[number] }>) {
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
      standing={{ standing: state.standing, othersHere: state.others === true, starting: false, error: state.error ?? null, onStart: noop, onOpenRun: noop }}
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
