import * as React from 'react';
import { deploymentDataTargetOperands } from '@happier-dev/deployments';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentEnvironmentCopyRestoreV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentCopyV1';
import { DeploymentBackupRunResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { isDeploymentDataMoveOnSourceMachineV1 } from '@happier-dev/protocol/workflows/builtins/deploymentDataMoveV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { getActionOperation } from '@/sync/ops/actionOperations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { createDeploymentActions } from './deploymentActions';
import { readDeploymentActionError, readDeploymentActionResult } from './deploymentActionOutcome';
import { deploymentActionRefusalRemedy } from './deploymentPresentation';
import { showDeploymentRestoreSheet } from './DeploymentRestoreSheet';
import { useDeploymentAccountController } from './useDeploymentProject';
import { useDeploymentChip, useDeploymentEnvironmentRecord } from './useDeploymentReads';

type Restore = z.infer<typeof DeploymentEnvironmentCopyRestoreV1Schema>;
const DEMAND = { mounted: true, visible: true, focused: true } as const;
const TEST_ID = 'project-deployments.draft.copy.restore';

/** Each press consumes one ordinary Action. The copied app waits while only its selected data services start. */
export function DeploymentCopyRestoreContinuation(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  source: DeploymentEnvironmentDetailV1;
  environmentId: string;
  projectSourceId: string;
  restores: readonly Restore[];
  machineName(id: string): string;
  onApprovalRequested(id: string): void;
  onOpen(): void;
  onOpenSource(): void;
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
  const [restoredCount, setRestoredCount] = React.useState(0);
  const [sealedInstallation, setSealedInstallation] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [refusal, setRefusal] = React.useState<string | null>(null);
  const receipt = useDeploymentChip(controller, environmentId, deploymentId, DEMAND).snapshot;
  const actions = React.useMemo(() => createDeploymentActions(lifetime, projectSourceId), [lifetime, projectSourceId]);
  const selected = props.restores[restoredCount];
  const originalRevision = source.environment.revision;

  async function run(perform: () => Promise<void>) {
    setBusy(true);
    setRefusal(null);
    try { await perform(); }
    catch (error) {
      const outcome = readDeploymentActionError(error);
      if (outcome.kind === 'approval') props.onApprovalRequested(outcome.artifactId);
      if (outcome.kind === 'refused') setRefusal(outcome.code);
    } finally { setBusy(false); }
  }

  const provision = !target || !link || !templateRef || current.snapshot.status !== 'ready' ? null : async () => {
    if (reattachedRevision === undefined) {
      const result = await actions.instantiateTemplate({ mode: 'apply', projectSourceId, templateRef, machineId: target.machineId,
        environment: { kind: 'existing', environmentId, expectedRevision: target.expectedRevision },
        target: { kind: 'existing', targetLinkId: target.targetLinkId, expectedRevision: link.revision, installationId: target.installationId },
        destination: { kind: 'copiedDefinition', source: { environmentId: source.environment.id, expectedRevision: originalRevision },
          services: props.restores.map(restore => restore.service) }, bindings: [] });
      if (result.kind !== 'reattached' || result.environmentId !== environmentId || result.targetLinkId !== link.id) {
        setRefusal('invalid_action_output');
        return;
      }
      setReattachedRevision(result.revision);
      return;
    }
    const result = await actions.deploy({ environmentId, targetLinkId: link.id, services: props.restores.map(restore => restore.service) });
    if (!result.ok || !('deploymentId' in result)) {
      const outcome = readDeploymentActionResult(result, 'refused');
      if (outcome.kind === 'refused') setRefusal(outcome.code);
      return;
    }
    setDeploymentId(result.deploymentId);
  };

  async function openRestore(pick: Restore, from: NonNullable<typeof original>, to: NonNullable<typeof target>) {
    const backupOperationId = pick.source.backupOperationId;
    const retained = await getActionOperation({ ...lifetime.scope, machineId: from.machineId, operationId: backupOperationId });
    if (!lifetime.isCurrent()) return;
    const result = retained.kind === 'found' && retained.operation.actionId === DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1
      ? readActionOperationTerminalResultV1(retained.operation) : null;
    const backup = DeploymentBackupRunResultV1Schema.safeParse(result?.ok ? result.result : undefined);
    const capture = backup.success && backup.data.operationId === backupOperationId ? backup.data.restoreCaptures?.find(item =>
      item.configuration.ownership.environmentId === from.environmentId && item.target.service === pick.service && item.target.adapter === 'postgres-v1'
      && item.source.snapshot.snapshotId === pick.source.snapshotId) : undefined;
    const manifest = backup.success ? backup.data.manifests.find(item => item.snapshot.snapshotId === pick.source.snapshotId) : undefined;
    if (!backup.success || !manifest || !capture || capture.target.adapter !== 'postgres-v1') {
      setRefusal('backup_required');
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
          if (!sealed.ok) { setRefusal(sealed.error); return; }
        }
        setSealedInstallation(to.installationId);
      } finally { account.dispose(); }
    }
    if (!lifetime.isCurrent()) return;
    const { service, database } = capture.target;
    showDeploymentRestoreSheet({ serverId: lifetime.scope.serverId, name: source.content?.name ?? from.environmentId,
      machine: props.machineName(to.machineId), backup: { deploymentId: pick.deploymentId, restoreBackupId: pick.source.snapshotId,
        takenAtMs: Date.parse(capture.source.snapshot.time), service, database, versionLabel: null },
      operands: { ...to, deploymentId: pick.deploymentId, source: { ...pick.source,
        ...(sameInstallation ? {} : { backup: normalizeStrictJsonValue({ ...backup.data, manifests: [manifest], restoreCaptures: [capture] }) }) },
      destination: { kind: 'database', service, database } },
      onApproval: props.onApprovalRequested,
      restore: async (input, operation) => {
        const restored = await actions.restore(input, operation);
        if (restored.kind === 'restored' && restored.verified && lifetime.isCurrent()) {
          setRestoredCount(count => count === restoredCount ? count + 1 : count);
        }
        return restored;
      },
    });
  }

  const serving = deploymentId !== null && link?.activeDeploymentId === deploymentId;
  const failure = refusal ?? current.snapshot.failure?.code ?? receipt.failure?.code
    ?? (receipt.value?.failed ? 'deployment_failed' : null);
  const sourceChanged = reattachedRevision === undefined && refusal === 'source_changed';
  return <ItemGroup title={t('projects.deployments.restoreTitle')} testID={TEST_ID}>
    {failure ? <SurfaceStateCard size="line" kind="error" title={t('projects.deployments.restoreRefused')}
      diagnosticCode={failure} reason={sourceChanged ? t('projects.deployments.copy.restoreSourceChanged') : deploymentActionRefusalRemedy(failure)}
      action={sourceChanged ? { label: t('projects.deployments.copy.openSourceEnvironment'),
        onPress: props.onOpenSource, testID: `${TEST_ID}.openSource` } : undefined} /> : null}
    {(!selected || sourceChanged) ? null
      : serving && target && original ? <SectionActionButton testID={`${TEST_ID}.restore`} title={t('projects.deployments.restoreTitle')}
        disabled={busy} onPress={() => void run(() => openRestore(selected, original, target))} />
      : deploymentId && !receipt.value?.failed && !receipt.failure
        ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
      : <SectionActionButton testID={`${TEST_ID}.provision`} disabled={busy || !provision || (reattachedRevision !== undefined
        && (target?.expectedRevision ?? 0) < reattachedRevision)}
        title={reattachedRevision === undefined ? t('projects.deployments.settingsSections.previewEditor.nativeTemplate') : t('projects.deployments.deploy')}
        onPress={() => { if (provision) void run(provision); }} />}
    <SectionActionButton testID={`${TEST_ID}.open`} title={t('projects.deployments.openEnvironment')} onPress={props.onOpen} disabled={busy} />
  </ItemGroup>;
}
