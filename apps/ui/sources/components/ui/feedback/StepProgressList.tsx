import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierProgress } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import {
  ActivitySpinner,
  iconMatchedSpinnerSize,
} from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * `awaiting`: the current step waits for the person (a resume). `stopped`: the current step will not
 * continue (a cancelled operation) and draws as not started.
 */
export type StepProgressState =
  | 'done'
  | 'current'
  | 'failed'
  | 'awaiting'
  | 'stopped'
  | 'pending';

export type StepProgressItem = Readonly<{
  id: string;
  label: string;
  state: StepProgressState;
  testID?: string;
  /** A line under the label (the step's own detail, or "Reading 12 of 40"); failure tone on a failed step. */
  detail?: string | null;
  detailTestID?: string;
  /** A known fraction draws the step's bar, with its percent beneath. */
  progress?: Readonly<{
    fraction: number;
    testID?: string;
    percentTestID?: string;
  }> | null;
  /** Anything else the owner prints under the bar (bytes, a path). */
  meta?: React.ReactNode;
  /** Selected for assistive tech and drawn as the live step; defaults to every non-done, non-pending state. A finished run keeps its last step selected. */
  selected?: boolean;
}>;

const MARKER = 16;

/**
 * One step-by-step progress timeline for every long task with named phases (session handoff, transcript
 * export): a check for each finished step, the live spinner on the current one, a warning on the one
 * that failed and a quiet ring on the rest. The owner of the work decides each step's state; this only
 * draws it, so the list never has its own idea of what is running.
 */
export const StepProgressList = React.memo(function StepProgressList(
  props: Readonly<{
    steps: readonly StepProgressItem[];
    testID?: string;
  }>,
) {
  const { theme } = useUnistyles();
  const presentationTheme = usePluginUiTheme(theme);
  return (
    <View testID={props.testID} style={styles.timeline}>
      {props.steps.map((step) => {
        const current =
          step.selected ??
          (step.state === 'current' ||
            step.state === 'failed' ||
            step.state === 'awaiting' ||
            step.state === 'stopped');
        const fraction =
          current && step.progress
            ? Math.min(1, Math.max(0, step.progress.fraction))
            : null;
        return (
          <View
            key={step.id}
            testID={step.testID}
            accessibilityState={{
              checked: step.state === 'done',
              selected: current,
            }}
            style={styles.row}
          >
            <View style={styles.marker}>
              {step.state === 'done' ? (
                <Icon
                  name="check"
                  size={MARKER}
                  color={theme.colors.accent.blue}
                />
              ) : step.state === 'failed' ? (
                <Icon
                  name="warning"
                  size={MARKER}
                  color={theme.colors.state.danger.foreground}
                />
              ) : step.state === 'awaiting' ? (
                <Icon
                  name="play"
                  size={MARKER}
                  color={theme.colors.accent.blue}
                />
              ) : step.state === 'current' ? (
                <ActivitySpinner
                  size={iconMatchedSpinnerSize(MARKER)}
                  color={theme.colors.accent.blue}
                />
              ) : (
                <View style={styles.dot} />
              )}
            </View>
            <View
              style={[
                styles.content,
                fraction !== null ? styles.contentWithProgress : null,
              ]}
            >
              <Text
                style={[styles.label, current ? styles.labelCurrent : null]}
              >
                {step.label}
              </Text>
              {step.detail ? (
                <Text
                  testID={step.detailTestID}
                  style={[
                    styles.detail,
                    step.state === 'failed' ? styles.detailFailed : null,
                  ]}
                >
                  {step.detail}
                </Text>
              ) : null}
              {fraction !== null ? (
                <>
                  <HappierProgress
                    testID={step.progress?.testID}
                    label={step.label}
                    value={fraction}
                    minimumVisibleFraction={0.04}
                    minimumFillWidth={6}
                    height={6}
                    theme={presentationTheme}
                    fillColor={theme.colors.accent.blue}
                    trackColor={theme.colors.border.default}
                  />
                  <Text
                    testID={step.progress?.percentTestID}
                    style={styles.detail}
                  >
                    {Math.round(fraction * 100)}%
                  </Text>
                </>
              ) : null}
              {current ? step.meta : null}
            </View>
          </View>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  timeline: {
    gap: theme.space.s4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s12,
    minHeight: 34,
  },
  marker: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    width: 14,
    height: 14,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base,
  },
  content: {
    flex: 1,
    gap: theme.space.s8,
    paddingBottom: theme.space.s6,
  },
  contentWithProgress: {
    paddingBottom: theme.space.s16,
  },
  label: {
    ...Typography.variant('reading'),
    color: theme.colors.text.secondary,
    flex: 1,
  },
  labelCurrent: {
    ...Typography.variant('reading', 'semiBold'),
    color: theme.colors.text.primary,
  },
  detail: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  detailFailed: {
    color: theme.colors.text.destructive,
  },
}));
