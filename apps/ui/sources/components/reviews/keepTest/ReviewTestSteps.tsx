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
import { asksForCheck, isSecretPlace, isUndecided, reviewTestCheckKey, writtenText, type ReviewTestDecision, type ReviewTestDecisions, type ReviewTestStep, type ReviewTestText } from './reviewTestDraft';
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

export function ReviewTestPicture(props: Readonly<{ uri: string | undefined; reserveSpace?: boolean }>) {
  if (!props.uri) return props.reserveSpace ? <View style={styles.pictureSize} /> : null;
  return <Image source={{ uri: props.uri }} style={[styles.pictureSize, styles.picture]} resizeMode="cover" accessible={false} />;
}

/** What one test will do, step by step: what it opens, does and checks, and what the person still has to decide. */
export const ReviewTestSteps = React.memo(function ReviewTestSteps(props: Readonly<{
  steps: readonly ReviewTestStep[];
  decisions: ReviewTestDecisions;
  onDecide: (key: string, decision: ReviewTestDecision | undefined) => void;
  /** What must hold after a step, in the person's words. */
  onExpect: (stepKey: string, expected: string) => void;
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
      address={props.address} decisions={props.decisions} onDecide={props.onDecide} onExpect={props.onExpect} disabled={props.disabled}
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
const DOES = { types: 'reviewTests.types', chooses: 'reviewTests.chooses', opens: 'reviewTests.goesTo', expects: 'reviewTests.expects' } as const;
/** A tester who names the text in the step's title has said it. */
const QUOTES = [['“', '”'], ['"', '"'], ['‘', '’'], ['\'', '\'']] as const;
const ORDER = ['opens', 'types', 'chooses', 'expects'] as const;
const WHY = { secret: 'reviewTests.whySecret', protected: 'reviewTests.whyProtected', unreadable: 'reviewTests.whyUnreadable', withheld: 'reviewTests.whyWithheld', agent: 'reviewTests.whyAgent', notDone: 'reviewTests.whyNotDone' } as const;

type Shown = readonly Readonly<{ text: string; named?: true }>[];
/** Never a blank: Space goes by its name where it was pressed as a key or nothing else is there, and an empty text says so. */
function shownText(value: string, asKeys: boolean): Shown {
  if (value === '') return [{ text: t('reviewTests.noText'), named: true }];
  if (!asKeys && value.trim() !== '') return [{ text: value }];
  return (value.match(/ +|\r?\n|\t|[^ \r\n\t]+|\r/g) ?? []).map(part => part.startsWith(' ')
    ? { text: part.length === 1 ? t('reviewTests.spaceKey') : `${t('reviewTests.spaceKey')} × ${part.length}`, named: true }
    : { text: part === '\t' ? '⇥' : /[\r\n]/.test(part) ? '↵' : part });
}

const TestStepRow = React.memo(function TestStepRow(props: Readonly<{
  item: ReviewTestStep; number: number; picture: string | undefined; decisions: ReviewTestDecisions; address: string;
  onDecide: (key: string, decision: ReviewTestDecision | undefined) => void; onExpect: (stepKey: string, expected: string) => void; disabled: boolean;
  tried: ReviewTestTryStep | undefined; stop: ReviewTestStop | null; waits: string | null;
}>) {
  const { decisions, item, stop, tried } = props;
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  // `check`: only what an agent is to check is still being written.
  const [reopened, setReopened] = React.useState<'all' | 'check' | null>(null);
  const decision = decisions[item.key];
  const checkKey = reviewTestCheckKey(item);
  const checkDecision = asksForCheck(item, decisions) ? decisions[checkKey] : undefined;
  const leftOut = decision === 'leave_out';
  // What the test holds of the tester's texts, unless somebody else does that part.
  const texts = leftOut || decision === 'agent' ? [] : item.texts.filter(text => decision !== 'secret' || !isSecretPlace(item, text.at));
  const choosesStep = item.open !== null || item.texts.some(text => text.does === 'types' || text.proposed !== null);
  const choosingStep = item.open !== null && decision === undefined || reopened === 'all' && choosesStep;
  const choosingCheck = asksForCheck(item, decisions) && (checkDecision === undefined || reopened !== null || isUndecided(item, decisions));
  const choosing = choosingStep || choosingCheck;
  // Only what each run checks is called a check: a recorded one that runs again, or what an Agent was given to check.
  const checked = checkDecision === 'agent' ? choosingCheck ? null : item.needsCheck?.expected ?? null : item.checks > 0 && (decision === undefined && item.open === null || decision === 'secret') && item.step.verification !== 'self_reported' ? item.step.expected ?? null : null;
  // What it does stands before what it looks for, whatever order the tester worked in.
  const entries = texts.reduce<ReviewTestText[]>((all, text) => text.continues && all.length > 0
    ? [...all.slice(0, -1), { ...all.at(-1)!, value: all.at(-1)!.value + text.value, continues: true }] : [...all, text], []);
  const lines = entries.sort((a, b) => ORDER.indexOf(a.does) - ORDER.indexOf(b.does)).flatMap(text => {
    const written = writtenText(text, props.address);
    if (written === null) return [];
    // Where the test starts stands above the steps, so an address says where in the app it leads.
    const shown = text.inApp ? written.slice(new URL(written).origin.length) : written;
    const said = shown.trim() === '' ? false : text.does === 'expects' ? checked?.includes(shown) : shown === '/' || QUOTES.some(([open, close]) => item.step.title.includes(`${open}${shown}${close}`));
    return said && text.proposed === null ? [] : [{ key: text.at, label: t(DOES[text.does]), text: shownText(shown, text.continues) }];
  });
  const change = !choosing && (choosesStep || checkDecision) ? <View style={phone ? styles.changePhone : null}><TextLinkButton testID={`review-test:redecide:${item.key}`} size={phone ? 'meta' : 'row'} label={t('reviewTests.changeDecision')}
    accessibilityLabel={`${t('reviewTests.changeDecision')}: ${item.step.title}`} disabled={props.disabled} onPress={() => setReopened('all')} /></View> : null;
  const decide = (key: string, next: ReviewTestDecision | undefined) => { setReopened(key === checkKey && next === 'agent' && item.needsCheck?.written ? 'check' : null); props.onDecide(key, next); };
  return <View style={styles.step} testID={`review-test:step:${item.key}`}>
    <View style={[styles.stepRow, tried?.mark === 'waiting' || tried?.mark === 'not_run' ? styles.ahead : null]}>
      <View style={styles.number}>{isUndecided(item, decisions) ? <Icon name="warning" size={ICON_SIZE.sm} color={theme.colors.state.attention.textForeground} />
        : <Text variant="meta" style={styles.numberText}>{props.number}</Text>}</View>
      <ReviewTestPicture uri={props.picture} />
      <View style={styles.words}>
        <Text variant="body" emphasis="medium" style={[styles.primary, leftOut ? styles.gone : null]}>{item.step.title}</Text>
        {lines.map(line => <Fact key={line.key} label={line.label} text={line.text} exact testID={`review-test:text:${item.key}`} />)}
        {checked ? <Fact label={t('reviewTests.check')} text={checked} /> : null}
        {stop?.seen ? <Fact label={t('reviewTests.seen')} text={stop.seen} testID="review-test:seen" stopped /> : null}
        {props.waits ? <Text variant="meta" style={styles.attention}>{props.waits}</Text> : null}
        {decision && !choosingStep ? <Decided icon={DECIDED[decision].icon} text={t(DECIDED[decision].key)} /> : null}
        {checkDecision && !choosing ? checkDecision === 'agent' ? <Decided icon="robot" text={t('reviewTests.agentChecks')} />
          : <Decided icon="minus-circle" text={t('reviewTests.notChecked')} /> : null}
        {phone ? change : null}
      </View>
      {phone ? null : change}
      {tried && !leftOut ? <View style={[styles.tried, phone ? styles.triedPhone : null]}>
        {tried.ms > 0 && (tried.mark === 'passed' || tried.mark === 'failed') ? <Text variant="meta" style={styles.numberText}>{formatTryTime(tried.ms)}</Text> : null}
        <ReviewTestTryGlyph mark={tried.mark} />
      </View> : null}
    </View>
    {stop && stop.lines.length > 0 ? <View style={styles.why}>{stop.lines.map(line => <Text key={line} variant="meta" style={styles.quiet}>{line}</Text>)}</View> : null}
    {choosingStep ? <Choice testID={`review-test:decide:${item.key}`} label={item.step.title} disabled={props.disabled}
      question={t(item.why ? WHY[item.why] : 'reviewTests.whyText')} value={decision ?? (item.open === null ? 'keep' : null)} options={[
        ...(item.open === null ? [{ id: 'keep' as const, title: t('reviewTests.keepText'), description: t('reviewTests.keepTextLine') }] : []),
        ...(item.takesSecret ? [{ id: 'secret' as const, title: t('reviewTests.withSecret'), description: t('reviewTests.withSecretLine') }] : []),
        ...(item.open === 'agent' ? [{ id: 'agent' as const, title: t('reviewTests.withAgent'), description: t('reviewTests.withAgentLine') }] : []),
        { id: 'leave_out', title: t('reviewTests.leaveOut'), description: t('reviewTests.leaveOutLine') },
      ]} onChange={next => decide(item.key, next === 'keep' ? undefined : next)} /> : null}
    {choosingCheck ? <Choice testID={`review-test:decide-check:${item.key}`} label={item.step.title} disabled={props.disabled}
      question={t(item.needsCheck?.of === 'test' ? 'reviewTests.whyNoCheck' : 'reviewTests.whyCheck')} value={checkDecision === 'leave_out' ? 'keep' : checkDecision ?? null} options={[
        { id: 'agent', title: t('reviewTests.withAgentCheck'), ...(!item.needsCheck?.written ? { description: t('reviewTests.withAgentCheckLine', { expected: item.needsCheck?.expected ?? '' }) }
          : { description: t('reviewTests.writeCheckLine'), ...(checkDecision !== 'agent' ? {} : { detail: <FieldTextInput testID={`review-test:expect:${item.key}`} accessibilityLabel={t('reviewTests.mustHold')}
            placeholder={t('reviewTests.mustHoldExample')} value={item.needsCheck.expected} editable={!props.disabled} autoFocus onChangeText={expected => props.onExpect(item.key, expected)}
            onSubmitEditing={() => { if (!isUndecided(item, decisions)) setReopened(null); }} /> }) }) },
        { id: 'keep', title: t('reviewTests.skipCheck'), description: t('reviewTests.skipCheckLine') },
      ]} onChange={next => decide(checkKey, next === 'keep' ? 'leave_out' : next)} /> : null}
  </View>;
});

/** One thing a step holds or showed, after the word that says what it is. */
function Fact(props: Readonly<{ label: string; text: string | Shown; exact?: true; stopped?: true; testID?: string }>) {
  return <View style={styles.checked}><Text variant="meta" style={styles.checkLabel}>{props.label}</Text>
    <Text variant="meta" testID={props.testID} selectable={props.exact} style={[props.stopped ? styles.stopped : props.exact ? styles.primary : styles.quiet, styles.words]}>
      {typeof props.text === 'string' ? props.text : props.text.length === 1 && !props.text[0]!.named ? props.text[0]!.text
        : props.text.map((part, index) => <React.Fragment key={index}>{index > 0 ? ' ' : null}{part.named ? <Text variant="meta" style={styles.quiet}>{part.text}</Text> : part.text}</React.Fragment>)}</Text></View>;
}

function Decided(props: Readonly<{ icon: IconName; text: string }>) {
  const { theme } = useUnistyles();
  return <View style={styles.decided}><Icon name={props.icon} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
    <Text variant="meta" style={[styles.quiet, styles.words]}>{props.text}</Text></View>;
}

type ChoiceId = ReviewTestDecision | 'keep';
/** What the person has to say about a step, under its row. */
function Choice(props: Readonly<{ question: string; label: string; value: ChoiceId | null; options: readonly HappierRadioChoiceOption<ChoiceId>[]; testID: string;
  disabled: boolean; onChange: (next: ChoiceId) => void }>) {
  const { theme } = useUnistyles();
  return <View style={styles.choice}>
    <Text variant="body" style={styles.primary}>{props.question}</Text>
    <HappierRadioChoiceList<ChoiceId> presentation="rows" theme={usePluginUiTheme(theme)} accessibilityLabel={props.label} value={props.value} options={props.options}
      testIDPrefix={props.testID} disabled={props.disabled} onChange={props.onChange} />
  </View>;
}

const styles = StyleSheet.create(theme => ({
  pictureSize: PICTURE,
  picture: { borderRadius: theme.borderRadius.sm, backgroundColor: theme.colors.surface.inset,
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
  checkLabel: { color: theme.colors.text.tertiary, minWidth: 48 },
  attention: { color: theme.colors.state.attention.textForeground },
  stopped: { color: theme.colors.state.danger.textForeground },
  // Not reached yet: it stands back, and comes forward when its turn comes.
  ahead: { opacity: 0.5 },
  tried: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  // The words need the row's width there: the time stands under the mark.
  triedPhone: { flexDirection: 'column-reverse', alignItems: 'flex-end', gap: theme.space.s2 },
  // Under the words, which need the row's width there.
  changePhone: { alignSelf: 'flex-start' },
  gone: { color: theme.colors.text.tertiary, textDecorationLine: 'line-through' },
  decided: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
  // Under the row, so that it has the width of the list on a phone too.
  why: { gap: theme.space.s2, paddingLeft: theme.space.s14 + NUMBER_COLUMN + theme.space.s12, paddingRight: theme.space.s14, paddingBottom: theme.space.s12 },
  choice: { gap: theme.space.s10, paddingLeft: theme.space.s14 + NUMBER_COLUMN + theme.space.s12, paddingRight: theme.space.s14, paddingBottom: theme.space.s14 },
}));
