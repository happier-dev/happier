import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { describeWorkflowSuiteTestStatus } from '@/components/workflows/run/workflowSuiteResult';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { formatRunDuration } from '@/components/projects/projectSetup/projectScriptPresentation';
import { formatReviewTryItAddress } from '../start/reviewTryItDraft';
import type { ReviewTestDecision, ReviewTestStep } from './reviewTestDraft';
import type { ReviewTestTryMark, ReviewTestTryStep } from './useReviewTestTrials';

/** Lab `qsave`: a picture of the page at that moment, beside what the step does. */
const PICTURE = { width: 72, height: 45 } as const;
const NUMBER_COLUMN = 20;

/** "1.4 s": a step is over too soon for whole seconds. */
export const formatTryTime = (ms: number): string => (ms < 10_000
  ? t('projects.scripts.run.durationSeconds', { seconds: Math.round(ms / 100) / 10 }) : formatRunDuration(ms)).replaceAll(' ', '\u00a0');

/** How a step or a whole test stands, in the marks of a suite's tests. */
export function ReviewTestTryGlyph(props: Readonly<{ mark: ReviewTestTryMark }>) {
  const status = describeWorkflowSuiteTestStatus(props.mark);
  return <View accessible accessibilityRole="text" accessibilityLabel={status.label}>
    <WorkflowRunStateMark presentation={status} size={ICON_SIZE.sm} />
  </View>;
}

/** What a stopped step has to say beside its mark. */
export type ReviewTestStop = Readonly<{ stepKey: string; seen: string | null; lines: readonly string[] }>;

export function ReviewTestPicture(props: Readonly<{ uri: string | undefined }>) {
  return props.uri ? <Image source={{ uri: props.uri }} style={styles.picture} resizeMode="cover" accessible={false} /> : null;
}

/** What one test will do, step by step: what it opens, does and checks, and what the person still has to decide. */
export const ReviewTestSteps = React.memo(function ReviewTestSteps(props: Readonly<{
  steps: readonly ReviewTestStep[];
  decisions: Readonly<Record<string, ReviewTestDecision | undefined>>;
  onDecide: (stepKey: string, decision: ReviewTestDecision | undefined) => void;
  address: string;
  onAddress: (address: string) => void;
  pictureOf: (step: ReviewTestStep) => string | undefined;
  /** What each step came to when the test was tried; absent before that. */
  tried: ReadonlyMap<string, ReviewTestTryStep> | null;
  stop: ReviewTestStop | null;
  /** The try stands still at a step until the person answers. */
  waits: Readonly<{ label: string; stepKey: string | null }> | null;
  disabled: boolean;
}>) {
  const { steps } = props;
  return <View testID="review-test:steps">
    <OpensAt address={props.address} onAddress={props.onAddress} disabled={props.disabled} />
    {steps.map((item, index) => <TestStepRow key={item.key} item={item} number={index + 1} picture={props.pictureOf(item)}
      decision={props.decisions[item.key]} onDecide={props.onDecide} disabled={props.disabled}
      tried={props.tried?.get(item.key)} stop={props.stop?.stepKey === item.key ? props.stop : null}
      waits={props.waits?.stepKey === item.key ? props.waits.label : null} />)}
  </View>;
});

/** Where the test begins, with the one thing about it that differs from machine to machine. */
function OpensAt(props: Readonly<{ address: string; onAddress: (address: string) => void; disabled: boolean }>) {
  const { theme } = useUnistyles();
  const [editing, setEditing] = React.useState(false);
  return <View style={styles.row}>
    <View style={styles.number}><Icon name="play" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} /></View>
    {editing ? <View style={styles.words}>
      <FieldTextInput testID="review-test:address" accessibilityLabel={t('reviewTests.address')} value={props.address} onChangeText={props.onAddress}
        placeholder="http://localhost:5173" keyboardType="url" autoCapitalize="none" autoFocus monospace editable={!props.disabled}
        onSubmitEditing={() => setEditing(false)} />
      <Text variant="meta" style={styles.quiet}>{t('reviewTests.addressHint')}</Text>
    </View> : <>
      <Text variant="body" style={[styles.quiet, styles.words]}>
        {props.address ? t('reviewTests.opens', { address: formatReviewTryItAddress(props.address) }) : t('reviewTests.asksAddress')}</Text>
      <View><TextLinkButton testID="review-test:change-address" size="row" label={t('reviewTests.changeDecision')} accessibilityLabel={`${t('reviewTests.changeDecision')}: ${t('reviewTests.address')}`}
        disabled={props.disabled} onPress={() => setEditing(true)} /></View>
    </>}
  </View>;
}

const DECIDED = {
  agent: { icon: 'robot', key: 'reviewTests.agentDoes' },
  secret: { icon: 'key', key: 'reviewTests.secretDoes' },
  leave_out: { icon: 'minus-circle', key: 'reviewTests.leftOut' },
} as const satisfies Record<ReviewTestDecision, Readonly<{ icon: IconName; key: string }>>;

const TestStepRow = React.memo(function TestStepRow(props: Readonly<{
  item: ReviewTestStep; number: number; picture: string | undefined; decision: ReviewTestDecision | undefined;
  onDecide: (stepKey: string, decision: ReviewTestDecision | undefined) => void; disabled: boolean;
  tried: ReviewTestTryStep | undefined; stop: ReviewTestStop | null; waits: string | null;
}>) {
  const { decision, item, stop, tried } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const phone = useDeviceType() === 'phone';
  const [reopened, setReopened] = React.useState(false);
  const undecided = item.open !== null && decision === undefined;
  const choosing = undecided || (reopened && item.open !== null);
  const leftOut = decision === 'leave_out';
  // Only a recorded check that runs again is one; what the tester merely reported isn't called a check.
  const checked = item.checks > 0 && item.open === null && item.step.verification !== 'self_reported' ? item.step.expected ?? null : null;
  const options = React.useMemo((): readonly HappierRadioChoiceOption<ReviewTestDecision>[] => [
    ...(item.open === 'secret' || item.withheld === 'text' ? [{ id: 'secret' as const, title: t('reviewTests.withSecret'), description: t('reviewTests.withSecretLine') }] : []),
    ...(item.open === 'agent' ? [{ id: 'agent' as const, title: t('reviewTests.withAgent'), description: t('reviewTests.withAgentLine') }] : []),
    { id: 'leave_out', title: t('reviewTests.leaveOut'), description: t('reviewTests.leaveOutLine') },
  ], [item.open, item.withheld]);
  return <View style={styles.step} testID={`review-test:step:${item.key}`}>
    <View style={[styles.stepRow, tried?.mark === 'waiting' || tried?.mark === 'not_run' ? styles.ahead : null]}>
      <View style={styles.number}>{undecided ? <Icon name="warning" size={ICON_SIZE.sm} color={theme.colors.state.attention.textForeground} />
        : <Text variant="meta" style={styles.numberText}>{props.number}</Text>}</View>
      <ReviewTestPicture uri={props.picture} />
      <View style={styles.words}>
        <Text variant="body" emphasis="medium" style={[styles.primary, leftOut ? styles.gone : null]}>{item.step.title}</Text>
        {checked ? <View style={styles.checked}><Text variant="meta" style={styles.checkLabel}>{t('reviewTests.check')}</Text>
          <Text variant="meta" style={[styles.quiet, styles.words]}>{checked}</Text></View> : null}
        {stop?.seen ? <View style={styles.checked}><Text variant="meta" style={styles.checkLabel}>{t('reviewTests.seen')}</Text>
          <Text variant="meta" testID="review-test:seen" style={[styles.stopped, styles.words]}>{stop.seen}</Text></View> : null}
        {props.waits ? <Text variant="meta" style={styles.attention}>{props.waits}</Text> : null}
        {decision && !choosing ? <View style={styles.decided}>
          <Icon name={DECIDED[decision].icon} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
          <Text variant="meta" style={[styles.quiet, styles.words]}>{t(DECIDED[decision].key)}</Text>
        </View> : null}
      </View>
      {decision && !choosing ? <View><TextLinkButton testID={`review-test:redecide:${item.key}`} size="row" label={t('reviewTests.changeDecision')}
        accessibilityLabel={`${t('reviewTests.changeDecision')}: ${item.step.title}`} disabled={props.disabled} onPress={() => setReopened(true)} /></View> : null}
      {tried && !leftOut ? <View style={[styles.tried, phone ? styles.triedPhone : null]}>
        {tried.ms > 0 && (tried.mark === 'passed' || tried.mark === 'failed') ? <Text variant="meta" style={styles.numberText}>{formatTryTime(tried.ms)}</Text> : null}
        <ReviewTestTryGlyph mark={tried.mark} />
      </View> : null}
    </View>
    {stop && stop.lines.length > 0 ? <View style={styles.why}>{stop.lines.map(line => <Text key={line} variant="meta" style={styles.quiet}>{line}</Text>)}</View> : null}
    {choosing ? <View style={styles.choice}>
      <Text variant="body" style={styles.primary}>{t(item.open === 'secret' ? 'reviewTests.whySecret' : item.withheld ? 'reviewTests.whyWithheld' : 'reviewTests.whyAgent')}</Text>
      <HappierRadioChoiceList<ReviewTestDecision> presentation="rows" theme={pluginTheme} accessibilityLabel={item.step.title}
        value={decision ?? null} options={options} testIDPrefix={`review-test:decide:${item.key}`} disabled={props.disabled}
        onChange={next => { setReopened(false); props.onDecide(item.key, next); }} />
    </View> : null}
  </View>;
});

const styles = StyleSheet.create(theme => ({
  picture: { width: PICTURE.width, height: PICTURE.height, borderRadius: theme.borderRadius.sm, backgroundColor: theme.colors.surface.inset,
    borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10, minHeight: 44 },
  step: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10, minHeight: 44 },
  number: { width: NUMBER_COLUMN, alignItems: 'center' },
  numberText: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
  words: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  primary: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  checked: { flexDirection: 'row', gap: theme.space.s8 },
  checkLabel: { color: theme.colors.text.tertiary, minWidth: 36 },
  attention: { color: theme.colors.state.attention.textForeground },
  stopped: { color: theme.colors.state.danger.textForeground },
  // Not reached yet: it stands back, and comes forward when its turn comes.
  ahead: { opacity: 0.5 },
  tried: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  // The words need the row's width there: the time stands under the mark.
  triedPhone: { flexDirection: 'column-reverse', alignItems: 'flex-end', gap: theme.space.s2 },
  gone: { color: theme.colors.text.tertiary, textDecorationLine: 'line-through' },
  decided: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  // Under the row, so that it has the width of the list on a phone too.
  why: { gap: theme.space.s2, paddingLeft: theme.space.s14 + NUMBER_COLUMN + theme.space.s12, paddingRight: theme.space.s14, paddingBottom: theme.space.s12 },
  choice: { gap: theme.space.s10, paddingLeft: theme.space.s14 + NUMBER_COLUMN + theme.space.s12, paddingRight: theme.space.s14, paddingBottom: theme.space.s14 },
}));
