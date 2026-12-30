import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';

import type { ReviewTryItService } from '@/components/reviews/start/ReviewTryItApp';
import { ReviewTesterOptions } from '@/components/reviews/start/ReviewTesterOptions';
import { bindReviewTesterRows, replaceReviewTester, toggleReviewParticipant } from '@/components/reviews/start/reviewTesterRows';
import { readReviewTesterSizes, setReviewTesterSizes, type ReviewTryItStep } from '@/components/reviews/start/reviewTryItDraft';
import { ContextualStartComposerBody, useContextualStartComposer, useContextualStartParticipantSource,
  type ContextualStartAdmissibleSet } from '@/components/sessions/authoring/ContextualStartComposer';
import { useExecutableParticipantLabel } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { ReviewTryItServices, ReviewTryItSetup } from '@/components/sessions/runs/launcher/ReviewTryItSetup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { usePageRowLeadingSpanPx } from '@/components/ui/lists/listPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { buildReviewHabitTesting, type ReviewHabitTesting } from './reviewHabit';
import { ReviewHabitLine, ReviewHabitNoMachine, useNewSessionProfileIntentId } from './ReviewHabitSetup';

/** A habit starts its testers by itself: a saved Role or Preset, or an agent set up here. */
const HABIT_TESTERS = { who: ['role', 'preset', 'newAgent'], machine: 'fixed', folder: 'fixed' } as const satisfies ContextualStartAdmissibleSet;
const HABIT_START_AS = { kinds: ['role', 'preset'] } as const;
const noChange = () => undefined;

/** Session Info › "Also try UI changes" (lab qa-1216 `session:habit`): the review habit's own testers, on or off. */
export function ReviewHabitTestingRow(props: Readonly<{
  on: boolean;
  disabled: boolean;
  /** What the habit has saved; `null` while nobody tries anything yet. */
  testing: ReviewHabitTesting | null;
  serverId: string | null;
  /** Who tries it, while that is being chosen. */
  setup: React.ReactNode;
  onToggle: (next: boolean) => void;
  onOpenTesters: () => void;
}>) {
  // It belongs to the habit above it: its mark stands under that row's title.
  const step = usePageRowLeadingSpanPx();
  return (
    <View testID="review-habit-testing">
      <Item testID="review-habit-testing-row" icon={<Icon name="cursor-click" />}
        title={t('reviewWalkthrough.detail.reviewHabitTryTitle')}
        subtitle={t('reviewWalkthrough.detail.reviewHabitTryDescription')} subtitleLines={0}
        showChevron={false} disabled={props.disabled}
        rightElement={<Switch testID="review-habit-testing-switch" value={props.on} onValueChange={props.onToggle} disabled={props.disabled} />}
        contentAlign="start" treeIndentPx={step} bottomElementInset="text"
        bottomElement={props.setup ?? (props.on && props.testing ? <ReviewHabitTestersLine testing={props.testing} serverId={props.serverId}
          disabled={props.disabled} onChange={props.onOpenTesters} /> : undefined)} />
    </View>
  );
}

/** Who tries it and on what. Without an app nothing is tried, so the line says that instead. */
function ReviewHabitTestersLine(props: Readonly<{ testing: ReviewHabitTesting; serverId: string | null; disabled: boolean; onChange: () => void }>) {
  const { testers, tryIt } = props.testing;
  const who = useExecutableParticipantLabel(testers, props.serverId);
  const [only] = tryIt.targets.length === 1 ? tryIt.targets : [];
  const size = only?.kind === 'browser' && only.viewport ? t('reviewWalkthrough.detail.tryIt.width', { width: only.viewport.width })
    : t('reviewWalkthrough.start.tryIt.sizeCount', { count: tryIt.targets.length });
  return <ReviewHabitLine testID="review-habit-testers" about={t('reviewWalkthrough.start.tryIt.who')} disabled={props.disabled}
    line={tryIt.app ? t('reviewWalkthrough.detail.reviewHabitTriedBy', { tester: who ?? t('reviewWalkthrough.start.tryIt.noTesters'),
      browser: t('reviewWalkthrough.start.tryIt.browser'), size }) : t('reviewWalkthrough.detail.reviewHabitNoApp')}
    changeLabel={tryIt.app ? undefined : t('common.choose')} onChange={props.onChange} />;
}

/** The testers of a habit: Start's own Try it step (who, their browser sizes, the app and the sign-in) with Save. */
export function ReviewHabitTesterSetup(props: Readonly<{
  accountLifetime: ServerAccountScopeLifetime;
  consumerSessionId: string;
  /** The Session's Machine and folder, whose running apps are offered. */
  place: Readonly<{ machineId: string; directory: string }> | null;
  step: ReviewTryItStep;
  onStepChange: (change: (step: ReviewTryItStep) => ReviewTryItStep) => void;
  saving: boolean;
  onSave: (testing: ReviewHabitTesting) => void;
  onCancel: () => void;
}>) {
  const { accountLifetime, step, onStepChange, place, saving } = props;
  const { scope } = accountLifetime;
  const seedProfileId = useNewSessionProfileIntentId();
  const [services, setServices] = React.useState<readonly ReviewTryItService[]>([]);
  const setTesters = (change: (testers: ReviewTryItStep['reviewers']) => ReviewTryItStep['reviewers']) =>
    onStepChange(current => ({ ...current, reviewers: change(current.reviewers) }));
  const source = useContextualStartParticipantSource({
    accountLifetime,
    enabled: true,
    busy: saving,
    requireWorkspaceWriteDenial: true,
    consumerSessionId: props.consumerSessionId,
    sessionsContext: '',
    seedProfileId,
    selected: step.reviewers.filter((tester): tester is AuthoredExecutableParticipantSelectionV1 => tester.kind === 'model' || tester.kind === 'agent'),
    startAs: HABIT_START_AS,
    onChoose: selection => setTesters(testers => toggleReviewParticipant(testers, selection)),
    onReplace: (previous, next) => setTesters(testers => replaceReviewTester(testers, previous, next)),
    question: '',
    onQuestionChange: noChange,
    showWhere: false,
    onProject: noChange,
  });
  const rows = bindReviewTesterRows(step, source.sections, index => <ReviewTesterOptions testID={`review-habit-tester:${index}:sizes`}
    sizes={readReviewTesterSizes(step, index)} onSizesChange={sizes => onStepChange(current => setReviewTesterSizes(current, index, sizes))} />);
  const model = useContextualStartComposer({ ...source, question: undefined, sections: rows.sections }, HABIT_TESTERS);
  const testing = buildReviewHabitTesting(step, services[0]?.url ?? null);
  return (
    <View testID="review-habit-tester-setup" style={styles.fields}>
      {source.participants.who.offersAgents ? <>
        {place ? <>
          <ReviewTryItServices serverId={scope.serverId} machineId={place.machineId} directory={place.directory}
            sessionId={props.consumerSessionId} onChange={setServices} />
          <ReviewTryItSetup testID="review-habit-try-it" scope={scope} machineId={place.machineId} step={step} services={services}
            onTryItChange={change => onStepChange(current => ({ ...current, tryIt: change(current.tryIt) }))} disabled={saving} />
        </> : null}
        <ContextualStartComposerBody model={model} whoLabel={t('reviewWalkthrough.start.tryIt.who')} details={rows.details} added={rows.added} />
        <View style={styles.actions}>
          <RoundButton testID="review-habit-tester-save" size="small" title={t('common.save')} disabled={testing === null || saving}
            onPress={() => { if (testing) props.onSave(testing); }} />
          <TextLinkButton testID="review-habit-tester-cancel" label={t('common.cancel')} disabled={saving} onPress={props.onCancel} />
        </View>
      </> : <ReviewHabitNoMachine serverId={scope.serverId} />}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: { gap: theme.space.s12, alignItems: 'stretch' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
}));
