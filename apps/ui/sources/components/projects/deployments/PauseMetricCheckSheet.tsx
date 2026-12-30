import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, resolveHappierFutureLocalDateTime, toHappierLocalDateTimeDraft } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatSessionAttentionReminderDateTime } from '@/components/reminders/laterMenu/sessionAttentionReminderAction';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolveSessionReminderPresetRule } from '@/sync/domains/session/organization/sessionReminderPreset';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
const TEST_ID = 'pause-check';
const MORNING = 9 * 60;
type Choice = 'tomorrow' | 'monday' | 'nextMonth' | 'date';

function firstOfNextMonth(nowMs: number): number {
  const now = new Date(nowMs);
  return new Date(now.getFullYear(), now.getMonth() + 1, 1, 9).getTime();
}

type PauseMetricCheckSheetProps = Readonly<{ name: string; onPause: (until: number) => Promise<void> }>;

/** Pause a check until a morning it goes on by itself. A refused pause keeps the sheet and says why. */
export function showPauseMetricCheckSheet(props: PauseMetricCheckSheetProps): string {
  return Modal.show({
    component: PauseMetricCheckSheet,
    props,
    closeOnBackdrop: true,
    chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
      dimensions: { size: 'md' }, testID: `${TEST_ID}-sheet`, title: t(`${n}.pauseUntil`), subtitle: t(`${n}.pauseBody`, { name: props.name }) },
  });
}

export function PauseMetricCheckSheet(props: PauseMetricCheckSheetProps & CustomModalInjectedProps) {
  const { name, onPause, onClose, setChrome } = props;
  const { theme } = useUnistyles();
  const gutter = useFlowSheetGutterPx();
  const [nowMs] = React.useState(() => Date.now());
  const times = React.useMemo(() => ({
    tomorrow: resolveSessionReminderPresetRule({ kind: 'relative_day', daysAhead: 1, minuteOfDay: MORNING }, nowMs),
    monday: resolveSessionReminderPresetRule({ kind: 'next_calendar_weekday', weekday: 1, minuteOfDay: MORNING }, nowMs),
    nextMonth: firstOfNextMonth(nowMs),
  }), [nowMs]);
  const [choice, setChoice] = React.useState<Choice>('tomorrow');
  const [draft, setDraft] = React.useState(() => toHappierLocalDateTimeDraft(new Date(times.tomorrow)));
  const [saving, setSaving] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const until = choice === 'date' ? resolveHappierFutureLocalDateTime(draft, nowMs) : times[choice];
  const pause = async () => {
    if (saving || until === null) return;
    setSaving(true);
    setFailure(null);
    try {
      await onPause(until);
      onClose();
    } catch (error) {
      setFailure(resolveWorkflowProblemPresentation(error).message || t(`${n}.pauseFailed`));
      setSaving(false);
    }
  };
  const pauseRef = React.useRef(pause);
  pauseRef.current = pause;
  React.useEffect(() => {
    setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', title: t(`${n}.pauseUntil`), subtitle: t(`${n}.pauseBody`, { name }),
      footer: <ModalCardFooterActions status={failure} statusTestID={`${TEST_ID}.status`}
        cancel={{ onPress: onClose, disabled: saving, testID: `${TEST_ID}.cancel` }}>
        <RoundButton testID={`${TEST_ID}.pause`} title={t(`${n}.pause`)} disabled={until === null} loading={saving}
          onPress={() => void pauseRef.current()} />
      </ModalCardFooterActions> });
  }, [failure, name, onClose, saving, setChrome, until]);
  const day = (at: number) => formatSessionAttentionReminderDateTime(at, nowMs);
  // On a Sunday "tomorrow" is Monday, and before the first "next month" can be tomorrow: a morning is offered once.
  const mornings = ([['tomorrow', 'tomorrow'], ['monday', 'nextMonday'], ['nextMonth', 'nextMonth']] as const)
    .filter(([id], index, all) => all.findIndex(([other]) => times[other] === times[id]) === index)
    .sort(([a], [b]) => times[a] - times[b]);
  return (
    <View style={[styles.body, { paddingHorizontal: gutter }]}>
      <HappierRadioChoiceList<Choice>
        presentation="rows"
        theme={usePluginUiTheme(theme)}
        testIDPrefix={TEST_ID}
        accessibilityLabel={t(`${n}.pauseUntil`)}
        disabled={saving}
        value={choice}
        onChange={(next) => { setChoice(next); setFailure(null); }}
        options={[
          ...mornings.map(([id, words]) => ({ id, title: t(`${n}.${words}`), trailing: day(times[id]), trailingTone: 'quiet' as const })),
          { id: 'date', title: t(`${n}.pickDate`), ...(choice === 'date' ? { detail: (
            <LocalDateTimeEditor nowMs={nowMs} value={draft} onChange={setDraft} testIDPrefix={TEST_ID} labels={{
              date: t('sessionsList.reminders.dateLabel'), time: t('sessionsList.reminders.timeLabel'),
              pastInstant: t('sessionsList.reminders.futureTimeRequired') }} />
          ) } : {}) },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({ body: { paddingBottom: theme.space.s16 } }));
