import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { ContextualStartComposerBody, useContextualStartComposer, useContextualStartParticipantSource,
  type ContextualStartAdmissibleSet } from '@/components/sessions/authoring/ContextualStartComposer';
import { useExecutableParticipantLabel } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemGroupRowPositionProvider, useItemGroupRowPosition } from '@/components/ui/lists/ItemGroupRowPosition';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Text } from '@/components/ui/text/Text';
import type { AccountTriggerRow } from '@/components/workflows/triggers/accountTriggerRows';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import { useProviderSettings } from '@/providers/hooks/useProviderSettings';
import { resolveLaunchProfileAuthoringIntent } from '@/sync/domains/profiles/resolveLaunchProfileAuthoringIntent';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { useAccountSettingsScope } from '@/sync/store/hooks';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { readReviewHabitRowCadence, type ReviewHabitCadence } from './reviewHabit';

type Choice = 'off' | ReviewHabitCadence;

export function readReviewHabitCadenceOptions() {
  return [
    { id: 'eachTurn', label: t('reviewWalkthrough.detail.reviewHabitEachTurn'),
      description: t('reviewWalkthrough.detail.reviewHabitEachTurnDescription') },
    { id: 'eachCommit', label: t('reviewWalkthrough.detail.reviewHabitEachCommit'),
      description: t('reviewWalkthrough.detail.reviewHabitEachCommitDescription') },
  ] as const;
}
const NO_REVIEWERS: readonly AuthoredExecutableParticipantSelectionV1[] = Object.freeze([]);

/** A habit starts its reviewer on every turn: a saved Role or Preset, or an agent set up here. */
const HABIT_REVIEWERS = {
  who: ['role', 'preset', 'newAgent'], machine: 'select', folder: 'select',
} as const satisfies ContextualStartAdmissibleSet;
const HABIT_START_AS = ['role', 'preset'] as const;
const NOTHING_CHOSEN: readonly AuthoredExecutableParticipantSelectionV1[] = Object.freeze([]);
const noChange = () => undefined;

/**
 * Who reviews each turn, chosen once when the habit is set up (ORCH ruling 2026-11-22) from the shared Who picker:
 * a saved Role or Preset, or "Add an agent", whose recipe opens pre-filled from the New Session selection. Choosing
 * is the save. Mounted only while that choice is open, so nothing here reads at rest.
 */
export function ReviewHabitReviewerSetup(
  props: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    /** The Session the habit is for: the reviewer starts on its Machine and folder. */
    consumerSessionId: string | null;
    onChoose: (reviewer: ReviewReviewerSelectionV1) => void;
    onCancel: () => void;
  }>,
) {
  const seedProfileId = useNewSessionProfileIntentId();
  const { onChoose, onCancel, consumerSessionId } = props;
  const serverId = props.accountLifetime.scope.serverId;
  const choose = React.useCallback(
    (selection: AuthoredExecutableParticipantSelectionV1) => {
      if (selection.kind !== 'session') onChoose(selection);
    },
    [onChoose],
  );
  // An all-sessions habit has no Session to take its Machine and folder from, so the person names them here.
  const asksWhere = consumerSessionId === null;
  const [project, setProject] = React.useState<WorkflowProjectTargetV1 | null>(null);
  const startAs = React.useMemo(() => ({ kinds: HABIT_START_AS, ...(asksWhere ? { placement: project?.directory ? {
    executionTarget: { serverId, machineId: project.machineId }, directory: { kind: 'path' as const, path: project.directory },
  } : null } : {}) }), [asksWhere, project, serverId]);
  const source = useContextualStartParticipantSource({
    accountLifetime: props.accountLifetime,
    enabled: true,
    requireWorkspaceWriteDenial: true,
    consumerSessionId,
    sessionsContext: '',
    seedProfileId,
    onChoose: choose,
    selected: NOTHING_CHOSEN,
    startAs,
    onReplace: noChange,
    question: '',
    onQuestionChange: noChange,
    showWhere: asksWhere,
    onProject: setProject,
  });
  const model = useContextualStartComposer({ ...source, question: undefined }, HABIT_REVIEWERS);
  return (
    <View testID="review-habit-reviewer-setup" style={styles.setup}>
      {source.participants.who.offersAgents ? <>
        <ContextualStartComposerBody model={model} choice="single" whoLabel={t('reviewWalkthrough.start.whoReviews')} />
        <TextLinkButton testID="review-habit-reviewer-cancel" label={t('common.cancel')} onPress={onCancel} />
      </> : <ReviewHabitNoMachine serverId={serverId} />}
    </View>
  );
}

/** No Machine can run anyone (the participant owner decides that once): say so and lead to adding one. */
export function ReviewHabitNoMachine({ serverId }: Readonly<{ serverId: string }>) {
  const router = useRouter();
  return <SurfaceStateCard testID="review-habit-no-machine" size="line" kind="unavailable"
    title={t('addFlows.addMachineDescription')}
    action={{ label: t('settings.addMachine'), onPress: () => router.push(buildMachineAddHref({ serverId }) as never) }} />;
}

export function useNewSessionProfileIntentId(): string | null {
  const scope = useAccountSettingsScope();
  const lastUsedProfile = useAuthoringMemoryField('lastUsedProfile');
  const { profiles } = useHomeAiLaunchProfileCatalog(scope);
  const migration = useProviderSettings(scope).migration;
  return React.useMemo(
    () =>
      resolveLaunchProfileAuthoringIntent({
        profileId: lastUsedProfile || null,
        profiles,
        migration,
      }).profileId,
    [lastUsedProfile, migration, profiles],
  );
}

/**
 * Session Info › Automations "Review my changes": the cadence belongs to the one saved Session trigger.
 * Choosing a cadence for the first time asks who reviews, then writes the trigger.
 */
export const ReviewHabitControl = React.memo(function ReviewHabitControl(
  props: Readonly<{
    /** While the Session's automations are still read, no option is drawn as chosen. */
    status: 'loading' | 'ready';
    row: AccountTriggerRow | null;
    /** Who the saved habit runs: its trigger's reviewers input, read by `readReviewHabitReviewers`. */
    reviewers: readonly AuthoredExecutableParticipantSelectionV1[];
    /** The Home whose Machines name where each reviewer runs. */
    serverId: string | null;
    pending: boolean;
    setup: React.ReactNode;
    /** What else the habit does, under who reviews: "Also try UI changes". */
    testing?: React.ReactNode;
    onChange: (row: AccountTriggerRow, next: Choice) => void;
    onSetUp: (cadence: ReviewHabitCadence) => void;
    onOpenReviewers: (
      row: AccountTriggerRow,
      anchor: React.RefObject<View | null>,
    ) => void;
  }>,
) {
  const { row, onChange, onSetUp, onOpenReviewers } = props;
  const anchorRef = React.useRef<View>(null);
  const value: Choice | null =
    props.status !== 'ready' ? null : row && !row.off ? readReviewHabitRowCadence(row) : 'off';
  const options = React.useMemo(
    () => [
      {
        id: 'off' as const,
        label: t('common.off'),
        description: t('reviewWalkthrough.detail.reviewHabitOffDescription'),
      },
      ...readReviewHabitCadenceOptions(),
    ],
    [],
  );
  const change = React.useCallback(
    (next: Choice) => {
      if (row) onChange(row, next);
      else if (next !== 'off') onSetUp(next);
    },
    [row, onChange, onSetUp],
  );
  const position = useItemGroupRowPosition();
  const habit = (
      <SegmentedChoiceItem<Choice>
        testID="review-habit-choice"
        testIDPrefix="review-habit"
        title={t('reviewWalkthrough.detail.reviewHabitTitle')}
        icon={<Icon name="check-square" />}
        options={options}
        value={value}
        onChange={change}
        accessoryLayout="stacked"
        contentAlign="start"
        disabled={props.pending || props.status !== 'ready'}
        // Who reviews, or choosing it, on the habit's own text edge.
        bottomElementInset="text"
        bottomElement={props.setup ?? (row && !row.off ? (
          <ReviewHabitReviewersLine
            reviewers={props.reviewers ?? NO_REVIEWERS}
            serverId={props.serverId}
            onPress={() => onOpenReviewers(row, anchorRef)}
          />
        ) : undefined)}
      />
  );
  return (
    <View ref={anchorRef} collapsable={false} testID="review-habit">
      {props.testing
        // Two rows in one: the section rules between them as between any two.
        ? <ItemGroupRowPositionProvider value={{ isFirst: position?.isFirst ?? true, isLast: false }}>{habit}</ItemGroupRowPositionProvider>
        : habit}
      {props.testing}
    </View>
  );
});

/**
 * The line under the choice names the saved reviewers and where they run (lab `session-habit`: "Claude on MacBook Pro ·
 * findings land in Reviews · Change"), in the participant owner's words. Mounted only while the habit is on, so its
 * Machine and Session name reads happen only then.
 */
function ReviewHabitReviewersLine(
  props: Readonly<{
    reviewers: readonly AuthoredExecutableParticipantSelectionV1[];
    serverId: string | null;
    onPress: () => void;
  }>,
) {
  const who = useExecutableParticipantLabel(props.reviewers, props.serverId, props.reviewers.length > 0);
  return (
    <ReviewHabitLine
      testID="review-habit-reviewers"
      about={t('reviewWalkthrough.detail.reviewHabitReviewers')}
      line={who ? t('reviewWalkthrough.detail.reviewHabitReviewersOn', { reviewer: who })
        : t('reviewWalkthrough.detail.reviewHabitReviewersDetail')}
      onChange={props.onPress}
    />
  );
}

/** Who does it and on what, as one quiet line that ends in Change (lab qa-1216 `session:habit`). */
export function ReviewHabitLine(
  props: Readonly<{
    testID: string;
    /** What Change changes, for a screen reader. */
    about: string;
    line: string;
    /** "Change", unless there is nothing to change yet. */
    changeLabel?: string;
    disabled?: boolean;
    onChange: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const change = props.changeLabel ?? t('common.change');
  return (
    <View style={styles.line}>
      <Text testID={`${props.testID}:line`} variant="meta" style={{ color: theme.colors.text.tertiary }}>{`${props.line} · `}</Text>
      <TextLinkButton testID={props.testID} size="meta" label={change} accessibilityLabel={`${change}. ${props.about}`}
        disabled={props.disabled} onPress={props.onChange} />
    </View>
  );
}

/** The setup's one failure path: the trigger writer's own problem, said the way every trigger write says it. */
export function alertReviewHabitWriteFailed(error: unknown) {
  void Modal.alert(
    t('workflows.triggers.section.saveFailed'),
    formatWorkflowProblemMessage(error),
  );
}

const styles = StyleSheet.create((theme) => ({
  setup: { gap: theme.space.s12, alignItems: 'stretch' },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
}));
