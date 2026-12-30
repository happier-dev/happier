import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

export type WorkflowDebugRerun = Readonly<{ stepNumber: string | null; pending: boolean; onPress: () => void }>;

/** "Re-run from step 3": the debugged Run's one primary, the same in the bar and in the open step's header. */
export function WorkflowDebugRerunButton(props: Readonly<{ rerun: WorkflowDebugRerun; testID: string }>): React.ReactElement {
  const { theme } = useUnistyles();
  const { stepNumber, pending, onPress } = props.rerun;
  return (
    <RoundButton testID={props.testID} size="small"
      leading={<Icon name="arrow-counter-clockwise" size={ICON_SIZE.xs} color={theme.colors.button.primary.tint} />}
      title={stepNumber === null ? t('workflows.run.debugRun.rerunFromHere') : t('workflows.run.debugRun.rerunFromStep', { number: stepNumber })}
      loading={pending} disabled={pending} onPress={onPress} />
  );
}

/** The Run being debugged, over the workflow it came from (lab `run-debug`): what failed, a way out and the re-run. */
export function WorkflowDebugRunBar(props: Readonly<{
  detail: string;
  /** Where else to look, under the sentence (a failed child Workflow's own attempt and source). */
  links?: React.ReactNode;
  onExit: () => void;
  rerun: WorkflowDebugRerun | null;
  testID: string;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  return (
    <GlassSurface surfaceGroup="floating" style={styles.bar}>
      <View testID={props.testID} style={styles.row}>
        <Icon name="bug" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <View style={styles.copy}>
          <Text accessibilityRole="header" style={styles.title}>{t('workflows.run.debugRun.title')}</Text>
          <Text style={styles.detail}>{props.detail}</Text>
          {props.links === undefined ? null : <View style={styles.links}>{props.links}</View>}
        </View>
        <View style={styles.actions}>
          <RoundButton testID={`${props.testID}-exit`} size="small" display="inverted" title={t('workflows.run.debugRun.exit')}
            disabled={props.rerun?.pending === true} onPress={props.onExit} />
          {props.rerun === null ? null : <WorkflowDebugRerunButton rerun={props.rerun} testID="workflow-editor-debug-rerun" />}
        </View>
      </View>
    </GlassSurface>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: { borderRadius: theme.borderRadius.lg },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingVertical: theme.space.s12,
    paddingLeft: theme.space.s16,
    paddingRight: theme.space.s12,
  },
  // The sentence keeps a readable line; short of it the actions wrap under it.
  copy: { flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0 },
  title: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary },
  detail: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s16, paddingTop: theme.space.s4 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginLeft: 'auto' },
}));
