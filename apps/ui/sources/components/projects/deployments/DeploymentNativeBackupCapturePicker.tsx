import * as React from 'react';
import { deploymentDataTargetOperands, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { readDeploymentActionError } from './deploymentActionOutcome';
import { createDeploymentActions } from './deploymentActions';
import { deploymentBackupCaptureChoices, type DeploymentBackupCaptureChoice } from './deploymentRestore';

type Capture = DeploymentBackupCaptureChoice & { copyFrom: NonNullable<DeploymentBackupCaptureChoice['copyFrom']> };

/** A mounted picker reads one source's verified logical captures. Preview and Duplicate consume the same selection. */
export function DeploymentNativeBackupCapturePicker(props: Readonly<{
  detail: Pick<DeploymentEnvironmentReadDetailV1, 'content' | 'environment' | 'runtimeTargetLink'>;
  lifetime: ServerAccountScopeLifetime;
  service: string;
  selected: string | null;
  onSelect(capture: Capture): void;
  /** Chooses the newest backup once the list answers; the person can still change it. */
  preselect?: 'latest' | string;
  /** The list answered or failed: whether a backup is chosen is now visible here. */
  onSettled?: () => void;
  renderSelected?: (capture: Capture) => React.ReactNode;
  testID: string;
}>) {
  const { detail, lifetime, service } = props;
  const actions = React.useMemo(() => createDeploymentActions(lifetime, detail.environment.projectSourceId),
    [lifetime, detail.environment.projectSourceId]);
  const [state, setState] = React.useState<Readonly<{ kind: 'loading' }> | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure }>
    | Readonly<{ kind: 'ready'; choices: readonly Capture[] }>>({ kind: 'loading' });
  const [attempt, setAttempt] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const preselect = useEventCallback((captures: readonly Capture[]) => {
    // The latest is a backup somebody made; the copy a restore kept is only the way back from that restore.
    const chosen = captures.find(entry => entry.snapshotId === props.preselect)
      ?? captures.find(entry => entry.kind !== 'beforeRestore') ?? captures[0];
    if (props.preselect && chosen) props.onSelect(chosen);
    props.onSettled?.();
  });
  React.useEffect(() => {
    const target = deploymentDataTargetOperands(detail);
    const deploymentId = detail.runtimeTargetLink?.activeDeploymentId;
    const backup = detail.content?.backup;
    const dump = backup && !('notNeeded' in backup)
      ? backup.sources.find(source => source.kind === 'dump' && source.service === service) : undefined;
    if (!target || !deploymentId || !backup || 'notNeeded' in backup || !dump) { setState({ kind: 'ready', choices: [] }); preselect([]); return; }
    const controller = new AbortController();
    setState({ kind: 'loading' });
    void actions.backupInventory({ ...target, deploymentId, configRevision: backup.configRevision }, { signal: controller.signal }).then(inventory => {
      if (controller.signal.aborted || !lifetime.isCurrent()) return;
      const choices = deploymentBackupCaptureChoices({ inventory, target, deploymentId, sourceIds: [dump.sourceId], service, database: dump.sourceId });
      const captures = choices.filter((choice): choice is Capture => choice.copyFrom !== null);
      setState({ kind: 'ready', choices: captures });
      preselect(captures);
    }).catch(error => {
      if (controller.signal.aborted) return;
      const outcome = readDeploymentActionError(error);
      const code = outcome.kind === 'refused' ? outcome.code : 'deployment_unavailable';
      setState({ kind: 'failed', failure: (outcome.kind === 'refused' ? outcome.failure : undefined) ?? { ok: false, errorCode: code, error: code } });
      preselect([]);
    });
    return () => controller.abort();
  }, [actions, preselect, detail, service, lifetime, attempt]);
  const id = props.testID;
  if (state.kind === 'loading') return <SurfaceStateCard testID={`${id}.captures.loading`} size="line" kind="loading" title={t('common.loading')} />;
  if (state.kind === 'failed') return <SurfaceStateCard testID={`${id}.captures.failed`} size="line" kind="error"
    title={t('projects.deployments.restoreChooseFailed')} diagnosticCode={state.failure.errorCode}
    reason={presentActionFailureOutcome(state.failure, 'deployment').reason ?? undefined}
    action={{ label: t('common.retry'), onPress: () => setAttempt(value => value + 1) }} />;
  if (!state.choices.length) return <SurfaceStateCard testID={`${id}.captures.empty`} size="line" kind="empty"
    title={t('projects.deployments.settingsSections.previewEditor.nativeCaptureEmpty')}
    reason={t('projects.deployments.settingsSections.previewEditor.nativeCaptureEmptyBody')} />;
  const selected = state.choices.find(entry => entry.snapshotId === props.selected);
  return <>
    <DropdownMenu testID={`${id}.capture`} open={open} onOpenChange={setOpen}
      items={state.choices.map(entry => ({ id: entry.snapshotId, title: formatAsOfTime(entry.takenAtMs),
        ...(entry.kind === 'beforeRestore' ? { subtitle: t('projects.deployments.restorePointBeforeRestore') } : {}) }))} selectedId={props.selected}
      onSelect={next => {
        setOpen(false);
        const choice = state.choices.find(entry => entry.snapshotId === next);
        if (choice) props.onSelect(choice);
      }} itemTrigger={{ title: t('projects.deployments.settingsSections.previewEditor.nativeCapture'), showSelectedSubtitle: false }} />
    {selected ? props.renderSelected?.(selected) : null}
  </>;
}
