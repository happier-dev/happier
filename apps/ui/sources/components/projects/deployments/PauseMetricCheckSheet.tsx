import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveHappierFutureLocalDateTime, toHappierLocalDateTimeDraft } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import type { PopoverAnchor } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolveSessionReminderPresetRule } from '@/sync/domains/session/organization/sessionReminderPreset';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { getDeviceType } from '@/utils/platform/responsive';

const n = 'projects.deployments.monitoring.metric' as const;
const TEST_ID = 'pause-check';
const MORNING = 9 * 60;

function firstOfNextMonth(nowMs: number): number {
  const now = new Date(nowMs);
  return new Date(now.getFullYear(), now.getMonth() + 1, 1, 9).getTime();
}

/** The mornings offered at once. On a Sunday tomorrow is Monday, and it can be the first: a morning is offered once. */
function mornings(nowMs: number): readonly Readonly<{ id: string; label: string; at: number }>[] {
  const tomorrow = resolveSessionReminderPresetRule({ kind: 'relative_day', daysAhead: 1, minuteOfDay: MORNING }, nowMs);
  const monday = resolveSessionReminderPresetRule({ kind: 'next_calendar_weekday', weekday: 1, minuteOfDay: MORNING }, nowMs);
  const first = firstOfNextMonth(nowMs);
  return [
    { id: 'tomorrow', label: t(`${n}.tomorrow`), at: tomorrow },
    { id: 'monday', label: formatWithCachedDateTimeFormatter(new Date(monday), undefined, { weekday: 'long' }), at: monday },
    { id: 'nextMonth', label: formatWithCachedDateTimeFormatter(new Date(first), undefined, { day: 'numeric', month: 'long' }), at: first },
  ].filter(({ at }, index, all) => all.findIndex((other) => other.at === at) === index).sort((a, b) => a.at - b.at);
}

type PauseMetricCheckSheetProps = Readonly<{
  onPause: (until: number) => Promise<void>;
  /** The control it was asked from: it hangs there beside a page, and comes up from the edge on a phone. */
  anchor?: PopoverAnchor;
}>;

/** Pause a check until a morning it goes on by itself: a morning pauses at once, another day is asked for next. */
export function showPauseMetricCheckSheet(props: PauseMetricCheckSheetProps): string {
  const { anchor } = props;
  return Modal.show({ component: PauseMetricCheckSheet, props, closeOnBackdrop: true, chrome: {
    ...createAnchoredPickerChrome({ anchor, testID: `${TEST_ID}-sheet`, title: t(`${n}.pauseTitle`) }),
    // At its control it is the menu's next step; alone it says what is being chosen.
    ...(hangsAtControl(anchor) ? { header: 'none' as const, dimensions: { width: MENU_WIDTH_PX, size: 'md' as const } }
      : { dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.narrow, size: 'md' as const } }),
  } });
}
const MENU_WIDTH_PX = 220;
const hangsAtControl = (anchor: PopoverAnchor | undefined) => anchor !== undefined && getDeviceType() !== 'phone';

export function PauseMetricCheckSheet(props: PauseMetricCheckSheetProps & CustomModalInjectedProps) {
  const { anchor, onPause, onClose } = props;
  const [choices] = React.useState(() => mornings(Date.now()));
  const { saving, failure, pause } = usePause(onPause, onClose);
  return (
    <View>
      <ActionListSection {...(hangsAtControl(anchor) ? {} : { style: styles.titled })} actions={[
        ...choices.map(({ id, label, at }) => ({ id, label, testID: `${TEST_ID}.${id}`, disabled: saving, onPress: () => void pause(at) })),
        { id: 'date', label: t(`${n}.pickDate`), testID: `${TEST_ID}.date`, disabled: saving,
          onPress: () => { onClose(); showPauseMetricCheckDateSheet({ onPause }); } },
      ]} />
      {failure ? <Text testID={`${TEST_ID}.status`} variant="meta" accessibilityLiveRegion="polite" style={styles.failure}>{failure}</Text> : null}
    </View>
  );
}

function showPauseMetricCheckDateSheet(props: Pick<PauseMetricCheckSheetProps, 'onPause'>): string {
  return Modal.show({ component: PauseMetricCheckDateSheet, props, closeOnBackdrop: true,
    chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
      dimensions: { size: 'md' }, testID: `${TEST_ID}-date-sheet`, title: t(`${n}.pauseTitle`) } });
}

function PauseMetricCheckDateSheet(props: Pick<PauseMetricCheckSheetProps, 'onPause'> & CustomModalInjectedProps) {
  const { onPause, onClose, setChrome } = props;
  const gutter = useFlowSheetGutterPx();
  const [nowMs] = React.useState(() => Date.now());
  const [draft, setDraft] = React.useState(() => toHappierLocalDateTimeDraft(new Date(mornings(nowMs)[0]!.at)));
  const { saving, failure, pause } = usePause(onPause, onClose);
  const until = resolveHappierFutureLocalDateTime(draft, nowMs);
  React.useEffect(() => {
    setChrome?.({ kind: 'card', header: 'question', screenKey: 'date', title: t(`${n}.pauseTitle`),
      footer: <ModalCardFooterActions status={failure} statusTestID={`${TEST_ID}.status`}
        cancel={{ onPress: onClose, disabled: saving, testID: `${TEST_ID}.cancel` }}>
        <RoundButton testID={`${TEST_ID}.pause`} title={t(`${n}.pause`)} disabled={until === null} loading={saving}
          onPress={() => { if (until !== null) void pause(until); }} />
      </ModalCardFooterActions> });
  }, [failure, onClose, pause, saving, setChrome, until]);
  return (
    <View style={[styles.body, { paddingHorizontal: gutter }]}>
      <LocalDateTimeEditor nowMs={nowMs} value={draft} onChange={setDraft} testIDPrefix={TEST_ID} labels={{
        date: t('sessionsList.reminders.dateLabel'), time: t('sessionsList.reminders.timeLabel'),
        pastInstant: t('sessionsList.reminders.futureTimeRequired') }} />
    </View>
  );
}

/** Pauses once and closes; a refused pause keeps what was open and says why. */
function usePause(onPause: PauseMetricCheckSheetProps['onPause'], onClose: () => void) {
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const busy = React.useRef(false);
  const pause = React.useCallback(async (until: number) => {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setFailure(null);
    try {
      await onPause(until);
      onClose();
    } catch (error) {
      setFailure(resolveWorkflowProblemPresentation(error).message || t(`${n}.pauseFailed`));
      busy.current = false;
      setSaving(false);
    }
  }, [onClose, onPause]);
  return { saving, failure, pause };
}

const styles = StyleSheet.create((theme) => ({
  // Its rows stand under the window's title.
  titled: { paddingHorizontal: theme.space.s4 },
  body: { paddingBottom: theme.space.s16 },
  failure: { color: theme.colors.state.danger.textForeground, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12 },
}));
