import * as React from 'react';
import { deploymentDataTargetOperands } from '@happier-dev/deployments';
import { readDeploymentBackupReceiptV1, type DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { DeploymentEnvironmentCopyRestoreV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentCopyV1';
import { isDeploymentDataMoveOnSourceMachineV1 } from '@happier-dev/protocol/workflows/builtins/deploymentDataMoveV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { getActionOperation } from '@/sync/ops/actionOperations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { createDeploymentActions } from './deploymentActions';
import { readDeploymentActionError, readDeploymentActionResult } from './deploymentActionOutcome';
import { readDeploymentRestorePreparation } from './deploymentRestore';
import { useDeploymentAccountController } from './useDeploymentProject';
import { useDeploymentChip, useDeploymentEnvironmentRecord } from './useDeploymentReads';

type Restore = z.infer<typeof DeploymentEnvironmentCopyRestoreV1Schema>;
const DEMAND = { mounted: true, visible: true, focused: true } as const;
const TEST_ID = 'project-deployments.draft.copy.restore';

/**
 * What Create copy already asked for: start only the chosen databases, then put their backups in. Every step is an
 * ordinary Action and runs by itself; one that fails says why and waits for Retry. The copied app isn’t started.
 */
export function DeploymentCopyRestoreContinuation(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  source: DeploymentEnvironmentDetailV1;
  /** The copy’s own name. */
  name: string;
  environmentId: string;
  projectSourceId: string;
  restores: readonly Restore[];
  onApprovalRequested(id: string): void;
  onOpen(): void;
  onOpenSource(): void;
  onRestoreStatus?(status: 'restoring' | undefined): void;
}>) {
  const { lifetime, source, environmentId, projectSourceId } = props;
  const controller = useDeploymentAccountController(lifetime, true, DEMAND);
  const current = useDeploymentEnvironmentRecord(controller, environmentId, DEMAND);
  const detail = current.snapshot.value;
  const target = detail ? deploymentDataTargetOperands(detail) : null;
  const link = detail?.runtimeTargetLink;
  const originalLink = source.targetLinks.find(row => row.targetLink.id === source.environment.runtimeTargetLinkId)?.targetLink ?? null;
  const original = deploymentDataTargetOperands({ environment: source.environment, runtimeTargetLink: originalLink });
  const templateRef = source.content?.template?.templateRef;
  const [reattachedRevision, setReattachedRevision] = React.useState<number>();
  const [deploymentId, setDeploymentId] = React.useState<string | null>(null);
  const [sealedInstallation, setSealedInstallation] = React.useState<string | null>(null);
  const [restoring, setRestoring] = React.useState<Readonly<{ name: string; time: string }> | null>(null);
  const [restored, setRestored] = React.useState<readonly string[]>([]);
  const [busy, setBusy] = React.useState(false);
  /** A held approval or an answer that isn’t a success: nothing continues by itself after it. */
  const [stopped, setStopped] = React.useState(false);
  const [refusal, setRefusal] = React.useState<ActionExecuteFailure | null>(null);
  const receipt = useDeploymentChip(controller, environmentId, deploymentId, DEMAND).snapshot;
  const actions = React.useMemo(() => createDeploymentActions(lifetime, projectSourceId), [lifetime, projectSourceId]);
  const selected = props.restores[restored.length];
  const refuse = (code: string) => setRefusal({ ok: false, errorCode: code, error: code });
  const originalRevision = source.environment.revision;

  async function run(perform: () => Promise<void>) {
    setBusy(true);
    setRefusal(null);
    try { await perform(); }
    catch (error) {
      const outcome = readDeploymentActionError(error);
      if (outcome.kind === 'approval') { setStopped(true); props.onApprovalRequested(outcome.artifactId); }
      else if (outcome.kind === 'refused') { if (outcome.failure) setRefusal(outcome.failure); else refuse(outcome.code); }
      else setStopped(true);
    } finally { setBusy(false); setRestoring(null); }
  }

  const provision = !target || !link || !templateRef || current.snapshot.status !== 'ready' ? null : async () => {
    if (reattachedRevision === undefined) {
      const result = await actions.instantiateTemplate({ mode: 'apply', projectSourceId, templateRef, machineId: target.machineId,
        environment: { kind: 'existing', environmentId, expectedRevision: target.expectedRevision },
        target: { kind: 'existing', targetLinkId: target.targetLinkId, expectedRevision: link.revision, installationId: target.installationId },
        destination: { kind: 'copiedDefinition', source: { environmentId: source.environment.id, expectedRevision: originalRevision },
          services: props.restores.map(restore => restore.service) }, bindings: [] });
      if (result.kind !== 'reattached' || result.environmentId !== environmentId || result.targetLinkId !== link.id) {
        refuse('invalid_action_output');
        return;
      }
      setReattachedRevision(result.revision);
      return;
    }
    // The person's Create copy is the answer to this deploy's review too: it named these databases and their backups.
    const result = await actions.deploy({ environmentId, targetLinkId: link.id, services: props.restores.map(restore => restore.service) },
      undefined, () => Promise.resolve(true));
    if (!result.ok || !('deploymentId' in result)) {
      const outcome = readDeploymentActionResult(result, 'refused');
      if (outcome.kind === 'refused') refuse(outcome.code);
      else setStopped(true);
      return;
    }
    setDeploymentId(result.deploymentId);
  };

  async function restoreBackup(pick: Restore, from: NonNullable<typeof original>, to: NonNullable<typeof target>) {
    const backupOperationId = pick.source.backupOperationId;
    const retained = await getActionOperation({ ...lifetime.scope, machineId: from.machineId, operationId: backupOperationId });
    if (!lifetime.isCurrent()) return;
    const result = retained.kind === 'found' ? readActionOperationTerminalResultV1(retained.operation) : null;
    const backup = retained.kind === 'found' && result?.ok ? readDeploymentBackupReceiptV1({ actionId: retained.operation.actionId,
      operationId: backupOperationId, result: result.result }) : null;
    const capture = backup?.restoreCaptures?.find(item =>
      item.configuration.ownership.environmentId === from.environmentId && item.target.service === pick.service && item.target.adapter === 'postgres-v1'
      && item.source.snapshot.snapshotId === pick.source.snapshotId);
    const manifest = backup?.manifests.find(item => item.snapshot.snapshotId === pick.source.snapshotId);
    if (!backup || !manifest || !capture || capture.target.adapter !== 'postgres-v1') {
      refuse('backup_required');
      return;
    }
    const sameInstallation = isDeploymentDataMoveOnSourceMachineV1({ backupTarget: from, restoreTarget: to });
    if (!sameInstallation && sealedInstallation !== to.installationId) {
      const account = await captureLazyActionAccountContext(lifetime.scope.serverId, undefined, undefined, lifetime.scope);
      try {
        if (await account.resolveAccountMode() === 'e2ee') {
          const sealed = await createDeploymentActions(lifetime, source.environment.projectSourceId).setBindings({
            environmentId: from.environmentId, expectedRevision: from.expectedRevision,
            copyRestoreSeal: { machineId: to.machineId, installationId: to.installationId },
          });
          if (!sealed.ok) { refuse(sealed.error); return; }
        }
        setSealedInstallation(to.installationId);
      } finally { account.dispose(); }
    }
    if (!lifetime.isCurrent()) return;
    const { service, database } = capture.target;
    setRestoring({ name: service, time: formatAsOfTime(Date.parse(capture.source.snapshot.time)) });
    const operands = { ...to, deploymentId: pick.deploymentId, source: { ...pick.source,
      ...(sameInstallation ? {} : { backup: normalizeStrictJsonValue({ ...backup, manifests: [manifest], restoreCaptures: [capture] }) }) },
      destination: { kind: 'database' as const, service, database } };
    const checked = await actions.restore({ ...operands, mode: 'prepare' });
    const preparation = readDeploymentRestorePreparation(checked);
    if (!preparation) { refuse('restore_prepare_required'); return; }
    if (!lifetime.isCurrent()) return;
    // The new copy holds nothing yet, so a snapshot of the whole Machine first protects nothing.
    props.onRestoreStatus?.('restoring');
    const outcome = await actions.restore({ ...operands, mode: 'confirm', prepareOperationId: preparation.prepareOperationId,
      ...(preparation.snapshot ? { snapshot: false, snapshotReview: preparation.snapshot } : {}),
      ...(preparation.earlierCopies ? { earlierCopies: preparation.earlierCopies } : {}) });
    if (!lifetime.isCurrent()) return;
    if (outcome.kind === 'restored') {
      setRestored(current => [...current, service]);
      if (restored.length + 1 === props.restores.length) props.onRestoreStatus?.(undefined);
    } else refuse(outcome.kind);
  }

  const serving = deploymentId !== null && link?.activeDeploymentId === deploymentId;
  const readFailure = current.snapshot.failure?.code ?? receipt.failure?.code ?? (receipt.value?.failed ? 'deployment_failed' : null);
  const failure = refusal ?? (readFailure ? { ok: false as const, errorCode: readFailure, error: readFailure } : null);
  const sourceChanged = reattachedRevision === undefined && refusal?.errorCode === 'source_changed';
  const next = !selected ? null
    : serving ? target && original ? () => restoreBackup(selected, original, target) : null
    : deploymentId === null && provision
      && (reattachedRevision === undefined || (target?.expectedRevision ?? 0) >= reattachedRevision) ? provision : null;
  const start = useEventCallback(() => { if (next) void run(next); });
  const ready = next !== null && !busy && !stopped && failure === null;
  // One step at a time: each finished step changes `step`, and that starts the one after it.
  const step = `${reattachedRevision ?? ''}:${deploymentId ?? ''}:${restored.length}`;
  React.useEffect(() => { if (ready) start(); }, [ready, start, step]);
  const names = props.restores.map(restore => restore.service).join(', ');
  return <ItemList testID="project-deployments.draft">
    <PageHeader title={props.name} alwaysShowTitle leading={<PageHeaderMarkIcon name="copy" />}
      description={t(selected ? 'projects.deployments.copy.restoreStarted' : 'projects.deployments.copy.restoreDone')}
      primaryAction={{ title: t('projects.deployments.openEnvironment'), testID: `${TEST_ID}.open`, onPress: props.onOpen,
        disabled: busy || Boolean(selected) && failure === null && !stopped }} />
    <ItemGroup title={t('projects.deployments.copy.dataTitle')} testID={TEST_ID}>
    {restored.map(name => <SurfaceStateCard key={name} size="line" kind="success" testID={`${TEST_ID}.restored:${name}`}
      title={t('projects.deployments.restoreRestored', { name })} />)}
    {failure ? <SurfaceStateCard size="line" kind="error" testID={`${TEST_ID}.failed`} title={t('projects.deployments.restoreRefused')}
      diagnosticCode={failure.errorCode} reason={sourceChanged ? t('projects.deployments.copy.restoreSourceChanged')
        : presentActionFailureOutcome(failure, 'deployment').reason ?? undefined}
      action={sourceChanged ? { label: t('projects.deployments.copy.openSourceEnvironment'),
        onPress: props.onOpenSource, testID: `${TEST_ID}.openSource` } : {
        label: t('common.retry'), testID: `${TEST_ID}.retry`, onPress: () => {
          if (receipt.value?.failed || receipt.failure) setDeploymentId(null);
          if (current.snapshot.failure) void current.refresh();
          setStopped(false);
          setRefusal(null);
        } }} />
      : selected ? stopped ? null
        : <SurfaceStateCard size="line" kind="loading" testID={`${TEST_ID}.step`}
        title={restoring ? t('projects.deployments.copy.restoreFrom', restoring) : t('projects.deployments.copy.restoreStarting', { names })} /> : null}
    </ItemGroup>
  </ItemList>;
}
