import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { formatElapsedDuration } from '@/components/machines/durationWords';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { useWorkflowCanvasRunStates } from '@/components/workflows/flow/useWorkflowCanvasRunStates';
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
  /** Over the wide Canvas it is a pill with its facts apart; on the page it is a card of quiet lines. */
  floats: boolean;
  definition: WorkflowDefinitionV1 | null;
  frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>> | undefined;
  onOpenRun: () => void;
  testID: string;
}>): React.ReactElement {
  const { run, canEdit, floats, testID } = props;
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
  // While it goes on, only the mark carries the state's colour (lab `edge-waiting`); how it ended colours the words too.
  const ink = !state.terminal || state.variant === 'neutral' ? theme.colors.text.primary : theme.colors.state[state.variant].textForeground;
  return (
    <WorkflowFloatingBar radius={floats ? BAR_HEIGHT / 2 : theme.borderRadius.lg}>
      <View testID={testID} style={[styles.row, floats ? null : styles.rowOnPage]}>
        <View style={[styles.copy, floats ? null : styles.copyOnPage]}>
          <View accessibilityLiveRegion="polite" style={styles.state}>
            <WorkflowRunStateMark presentation={state} size={16} />
            <Text testID={`${testID}-state`} style={[styles.title, floats ? null : styles.titleOnPage, { color: ink }]}>{state.label}</Text>
          </View>
          {facts.map((fact, index) => (
            <React.Fragment key={fact}>
              {floats && index > 0 ? <View style={styles.divider} /> : null}
              <Text style={[styles.fact, floats ? null : styles.onPage]}>{fact}</Text>
            </React.Fragment>
          ))}
          {state.terminal ? null : <HandledFailures {...props} />}
          {/* Its answer is given on the Run page; an ended Run already offers that page. */}
          {state.attentionLabel === null || state.terminal ? null : (
            <>
              {floats ? <View style={styles.divider} /> : null}
              {/* The link stands at its own top; this box is what the line centres. */}
              <View>
                <TextLinkButton testID={`${testID}-needs-you`} presentation="inline" emphasis="semiBold" tone="strong" size="meta" onPress={props.onOpenRun}
                  label={run.heldCount ? `${t('workflows.run.needsYou')} · ${run.heldCount}` : t('workflows.run.needsYou')} />
              </View>
            </>
          )}
          {controlError === null ? null : <Text accessibilityRole="alert" style={styles.problem}>{controlError.title}</Text>}
        </View>
        <View style={styles.actions}>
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

/** The steps that failed while the Run went on through their error branch. */
function HandledFailures(props: React.ComponentProps<typeof WorkflowTestRunBar>): React.ReactElement | null {
  const { definition, frozenChildren, run, floats } = props;
  const states = useWorkflowCanvasRunStates({ runId: run.id, definition, frozenChildren, scope: props.accountLifetime.scope });
  const handled = React.useMemo(() => definition === null ? [] : walkWorkflowBlocks(definition.blocks)
    .filter((block) => 'onFailure' in block && block.onFailure?.then === 'continue' && (block.onFailure.steps?.length ?? 0) > 0), [definition]);
  const count = handled.filter((block) => states?.get(block.id)?.at(-1)?.lifecycle === 'failed').length;
  return count === 0 ? null : (
    <>
      {floats ? <View style={styles.divider} /> : null}
      <Text testID={`${props.testID}-failed`} style={[styles.problem, floats ? null : styles.onPage]}>{t('workflows.run.failedThenContinued', { count })}</Text>
    </>
  );
}

const BAR_HEIGHT = 40;

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s12,
    rowGap: theme.space.s8,
    minHeight: BAR_HEIGHT,
    paddingVertical: theme.space.s6,
    paddingLeft: theme.space.s16,
    paddingRight: theme.space.s12,
  },
  rowOnPage: { paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s14 },
  // One line while there is room; a phone puts each fact on its own.
  copy: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s10, flexShrink: 1, minWidth: 0 },
  copyOnPage: { rowGap: theme.space.s2 },
  state: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, flexShrink: 1, minWidth: 0 },
  divider: { width: 1, height: 14, backgroundColor: theme.colors.border.divider },
  title: { ...Typography.variant('body', 'semiBold') },
  titleOnPage: { ...Typography.variant('meta', 'semiBold') },
  onPage: { ...Typography.variant('meta') },
  fact: { ...Typography.variant('body'), ...Typography.tabular(), color: theme.colors.text.secondary },
  problem: { ...Typography.variant('body'), color: theme.colors.text.destructive },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, minHeight: 28, marginLeft: 'auto' },
}));
