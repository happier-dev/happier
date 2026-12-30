import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { formatElapsedDuration } from '@/components/machines/durationWords';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { WorkflowRunStateMark } from '@/components/workflows/presentation/WorkflowLifecycleStatus';
import { canResumeWorkflowRunBoundary, describeWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';
import { useWorkflowRunControlSubmit } from '@/components/workflows/run/useWorkflowRunControlSubmit';
import { Typography } from '@/constants/Typography';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { WorkflowFloatingBar } from './WorkflowFloatingBar';

/**
 * The test Run over the workflow it came from (lab `run-running`, `journeys-control`): its state, since when, how far it
 * is and what it needs. What a person can do to it is the Run page's own controls.
 */
export function WorkflowTestRunBar(props: Readonly<{
  run: WorkflowRunSummaryV1;
  canEdit: boolean;
  accountLifetime: ServerAccountScopeLifetime;
  onOpenRun: () => void;
  testID: string;
}>): React.ReactElement {
  const { run, canEdit, testID } = props;
  const { theme } = useUnistyles();
  const { submitControl, pendingControl, controlError, cancelRequestReceipt } = useWorkflowRunControlSubmit({
    runId: run.id, revision: run.revision, accountLifetime: props.accountLifetime, canEdit,
  });
  const state = describeWorkflowRunState(run, { cancelRequested: cancelRequestReceipt });
  // Until a Run starts, its creation timestamp only records admission.
  const startedAt = run.state === 'queued' ? null : Date.parse(run.createdAt);
  const running = useElapsedTime(startedAt, !state.terminal) * 1000;
  const elapsed = startedAt === null || run.finishedAt == null ? running : Date.parse(run.finishedAt) - startedAt;
  const facts = [
    startedAt === null ? null : `${t('workflows.run.startedAt', { time: formatAsOfTime(startedAt) })} · ${formatElapsedDuration(elapsed)}`,
    describeWorkflowRunProgress(run.stepProgress),
    run.state === 'pause_requested' ? t('workflows.run.pausePending') : run.state === 'paused' ? t('workflows.run.paused') : null,
  ].filter((fact): fact is string => fact !== null);
  const pending = pendingControl !== null;
  const tinted = state.variant === 'neutral' ? theme.colors.text.primary : theme.colors.state[state.variant].textForeground;
  return (
    <WorkflowFloatingBar radius={theme.borderRadius.lg}>
      <View testID={testID} style={styles.row}>
        <WorkflowRunStateMark presentation={state} size={16} />
        <View style={styles.copy}>
          <View accessibilityLiveRegion="polite">
            <Text testID={`${testID}-state`} style={[styles.title, { color: tinted }]}>{state.label}</Text>
          </View>
          {facts.map((fact) => <Text key={fact} style={styles.fact}>{fact}</Text>)}
          {controlError === null ? null : <Text accessibilityRole="alert" style={styles.problem}>{controlError.title}</Text>}
        </View>
        <View style={styles.actions}>
          {/* Its answer is given on the Run page. */}
          {state.attentionLabel === null ? null : (
            <TextLinkButton testID={`${testID}-needs-you`} label={t('workflows.run.needsYou')} size="meta" onPress={props.onOpenRun} />
          )}
          {!state.terminal ? null : (
            <RoundButton testID={`${testID}-open`} size="small" display="inverted" title={t('workflows.events.openRun')} onPress={props.onOpenRun} />
          )}
          {!canEdit || !run.availability.pause ? null : (
            <RoundButton testID={`${testID}-pause`} size="small" display="inverted" title={t('workflows.run.pauseAtBoundary')}
              loading={pendingControl === 'pause'} disabled={pending} onPress={() => { void submitControl('pause'); }} />
          )}
          {!canEdit || !run.availability.cancel ? null : (
            <RoundButton testID={`${testID}-stop`} size="small" display="secondary"
              title={pendingControl === 'cancel' ? t('workflows.run.stopping') : cancelRequestReceipt ? t('workflows.run.stopAgain') : t('workflows.run.stop')}
              loading={pendingControl === 'cancel'} disabled={pending} onPress={() => { void submitControl('cancel'); }} />
          )}
          {!canResumeWorkflowRunBoundary({ run, canEdit }) ? null : (
            <RoundButton testID={`${testID}-resume`} size="small" title={t('workflows.run.resume')}
              loading={pendingControl === 'resume'} disabled={pending} onPress={() => { void submitControl('resume'); }} />
          )}
        </View>
      </View>
    </WorkflowFloatingBar>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s12,
    rowGap: theme.space.s8,
    minHeight: 40,
    paddingVertical: theme.space.s6,
    paddingLeft: theme.space.s16,
    paddingRight: theme.space.s8,
  },
  // One line while there is room; a phone puts each fact on its own.
  copy: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s12, flexShrink: 1, minWidth: 0 },
  title: { ...Typography.variant('label', 'semiBold') },
  fact: { ...Typography.variant('meta'), ...Typography.tabular(), color: theme.colors.text.secondary },
  problem: { ...Typography.variant('meta'), color: theme.colors.text.destructive },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, minHeight: 28, marginLeft: 'auto' },
}));
