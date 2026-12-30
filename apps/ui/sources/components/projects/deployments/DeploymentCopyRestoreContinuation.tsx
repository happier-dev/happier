import * as React from 'react';
import { deploymentDataTargetOperands, type DeploymentReadControllerV1 } from '@happier-dev/deployments';
import { readDeploymentBackupReceiptV1, type DeploymentContentV1, type DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentActionOperationRequestIdV1, type DeploymentSecretRecipientV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupRestorePrepareInputV1Schema, DeploymentBackupRestoreResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import { deploymentInProgressStates } from '@happier-dev/protocol/deployments/deploymentStateV1';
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
import { getActionOperation, listActionOperations } from '@/sync/ops/actionOperations';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { createDeploymentActions } from './deploymentActions';
import { DeploymentSecretRecipientsNotice } from './DeploymentSecretRecipientsNotice';
import { readDeploymentActionError, readDeploymentActionResult } from './deploymentActionOutcome';
import { readDeploymentRestorePreparation, type DeploymentRestoreOperands, type DeploymentRestorePreparation } from './deploymentRestore';
import { useDeploymentAccountController } from './useDeploymentProject';
import { useDeploymentAttemptHistory, useDeploymentChip, useDeploymentEnvironmentRecord, useReceiptRead } from './useDeploymentReads';

type Restore = z.infer<typeof DeploymentEnvironmentCopyRestoreV1Schema>;
type RestoreTarget = NonNullable<ReturnType<typeof deploymentDataTargetOperands>>;
const IN_PROGRESS_STATES = deploymentInProgressStates();
const RESTORE_ACTION = DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1;

/** A prepare receipt pins the backup and destination. The same owner keys confirm by that receipt. */
async function readRetainedRestore(lifetime: ServerAccountScopeLifetime, pick: Restore, target: RestoreTarget) {
  const transport = { ...lifetime.scope, machineId: target.machineId };
  let retryablePreparation: {
    input: z.infer<typeof DeploymentBackupRestorePrepareInputV1Schema>;
    preparation: NonNullable<ReturnType<typeof readDeploymentRestorePreparation>>;
  } | null = null;
  let cursor: string | null = null;
  do {
    const page = await listActionOperations({ ...transport, requireCurrentDomainFacts: true,
      request: { states: ['succeeded'], ...(cursor ? { cursor } : {}) } });
    for (const summary of page.items) {
      const domain = summary.domainRef;
      if (summary.actionId !== RESTORE_ACTION || domain?.kind !== 'deploymentEnvironment'
        || domain.environmentId !== target.environmentId
        || !areServerProfileIdentifiersEquivalent(domain.serverId, lifetime.scope.serverId)) continue;
      const response = await getActionOperation({ ...transport, operationId: summary.operationId });
      if (response.kind !== 'found') continue;
      const operation = readActionOperationTerminalResultV1(response.operation);
      const prepared = DeploymentBackupRestoreResultV1Schema.safeParse(operation?.ok ? operation.result : undefined);
      if (!prepared.success || prepared.data.kind !== 'prepared') continue;
      const evidence = prepared.data.evidence;
      const parsed = DeploymentBackupRestorePrepareInputV1Schema.safeParse(
        evidence && typeof evidence === 'object' && 'input' in evidence ? evidence.input : undefined);
      if (!parsed.success) continue;
      const input = parsed.data;
      if (input.environmentId !== target.environmentId || input.targetLinkId !== target.targetLinkId
        || input.destination?.kind !== 'database' || input.destination.service !== pick.service
        || input.source.kind !== 'repository' || input.source.snapshotId !== pick.source.snapshotId
        || input.source.backupOperationId !== pick.source.backupOperationId
        || input.source.origin?.environmentId !== pick.source.origin.environmentId
        || input.source.origin?.targetLinkId !== pick.source.origin.targetLinkId) continue;
      const prepareOperationId = prepared.data.operationId;
      const requestId = readDeploymentActionOperationRequestIdV1(RESTORE_ACTION, { ...input, mode: 'confirm', prepareOperationId });
      if (!requestId) return { kind: 'blocked' as const, code: 'restore_prepare_required' };
      const confirms = await listActionOperations({ ...transport, request: { requestIdentity: { actionId: RESTORE_ACTION, requestId } } });
      const confirm = confirms.items[0];
      if (!confirm) {
        const preparation = readDeploymentRestorePreparation(prepared.data);
        if (!retryablePreparation && preparation && input.expectedRevision === target.expectedRevision
          && input.installationId === target.installationId) retryablePreparation = { input, preparation };
        continue;
      }
      const result = await getActionOperation({ ...transport, operationId: confirm.operationId,
        ...(confirm.state === 'accepted' || confirm.state === 'running' ? { waitForTerminal: true as const } : {}) });
      if (result.kind !== 'found') return { kind: 'unsettled' as const };
      const terminal = readActionOperationTerminalResultV1(result.operation);
      if (!terminal) return { kind: 'unsettled' as const };
      if (!terminal.ok) {
        if (terminal.effectAttempted || isActionOutcomeUnknownErrorCodeV1(terminal.errorCode)) {
          return { kind: 'refused' as const, failure: terminal };
        }
        // A later successful preparation may have been abandoned. Check earlier receipts for an applied restore.
        continue;
      }
      const outcome = DeploymentBackupRestoreResultV1Schema.safeParse(terminal.result);
      if (!outcome.success) return { kind: 'unsettled' as const };
      if (outcome.data.kind === 'restored') return { kind: 'restored' as const };
      if (outcome.data.kind !== 'rolledBack' && outcome.data.kind !== 'notActivated') {
        return { kind: 'blocked' as const, code: outcome.data.kind };
      }
    }
    cursor = page.nextCursor;
  } while (cursor && lifetime.isCurrent());
  return retryablePreparation && { kind: 'prepared' as const, ...retryablePreparation };
}
const DEMAND = { mounted: true, visible: true, focused: true } as const;
const TEST_ID = 'project-deployments.draft.copy.restore';

/**
 * What Create copy already asked for: start only the chosen databases, then put their backups in. Every step is an
 * ordinary Action and runs by itself; one that fails says why and waits for Retry. The copied app isn’t started.
 */
export function DeploymentCopyRestoreContinuation(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  source?: DeploymentEnvironmentDetailV1;
  controller?: DeploymentReadControllerV1;
  /** The copy’s own name. */
  name: string;
  environmentId: string;
  projectSourceId: string;
  onApprovalRequested(id: string): void;
  onOpen(secretRecipients?: readonly DeploymentSecretRecipientV1[]): void;
  onOpenSource?(): void;
  resume?: Readonly<{
    machineName(machineId: string): string;
    requiresReview(content: DeploymentContentV1): boolean;
    onRestored(pick: Restore): Promise<void>;
  }>;
}>) {
  const { lifetime, environmentId, projectSourceId } = props;
  const accountController = useDeploymentAccountController(lifetime, !props.controller, DEMAND);
  const controller = props.controller ?? accountController;
  const current = useDeploymentEnvironmentRecord(controller, environmentId, DEMAND);
  const detail = current.snapshot.value;
  const target = detail ? deploymentDataTargetOperands(detail) : null;
  const link = detail?.runtimeTargetLink;
  const restores = detail?.content?.pendingCopyRestores ?? [];
  const selected = restores[0];
  const sourceRead = useDeploymentEnvironmentRecord(controller,
    props.source ? null : selected?.source.origin.environmentId ?? null, DEMAND);
  const source = props.source ?? sourceRead.snapshot.value;
  const sourceLink = source?.targetLinks.find(row => row.targetLink.id === selected?.source.origin.targetLinkId)?.targetLink ?? null;
  const original = source && deploymentDataTargetOperands({ environment: source.environment, runtimeTargetLink: sourceLink });
  const templateRef = source?.content?.template?.templateRef;
  const attached = restores.every(pick => detail?.content?.template?.data?.some(entry => entry.service === pick.service));
  const [reattachedRevision, setReattachedRevision] = React.useState<number>();
  const [deploymentId, setDeploymentId] = React.useState<string | null>(null);
  const [retriedAttempt, setRetriedAttempt] = React.useState<string | null>(null);
  const [bindingSeal, setBindingSeal] = React.useState<Readonly<{
    installationId: string; secretRecipients?: readonly DeploymentSecretRecipientV1[];
  }> | null>(null);
  const [restoring, setRestoring] = React.useState<Readonly<{ name: string; time: string }> | null>(null);
  const [restored, setRestored] = React.useState<readonly string[]>([]);
  const [busy, setBusy] = React.useState(false);
  /** A held approval or an answer that isn’t a success: nothing continues by itself after it. */
  const [stopped, setStopped] = React.useState(false);
  const [refusal, setRefusal] = React.useState<ActionExecuteFailure | null>(null);
  const history = useDeploymentAttemptHistory(controller, target && !link?.activeDeploymentId ? environmentId : null, DEMAND);
  const latest = history.result.items[0];
  const inFlight = latest && IN_PROGRESS_STATES.includes(latest.state);
  const receipt = useDeploymentChip(controller, environmentId, deploymentId, DEMAND).snapshot;
  const servingRelease = useReceiptRead(controller, environmentId, props.resume ? link?.activeDeploymentId ?? null : null, DEMAND);
  const needsReview = useEventCallback(() => {
    if (!props.resume) return false;
    const content = servingRelease.snapshot.status === 'ready' ? servingRelease.snapshot.value?.content : null;
    return content ? props.resume.requiresReview(content) : null;
  });
  const actions = React.useMemo(() => createDeploymentActions(lifetime, projectSourceId), [lifetime, projectSourceId]);
  const refuse = (code: string) => setRefusal({ ok: false, errorCode: code, error: code });
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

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

  const provision = !target || !link || current.snapshot.status !== 'ready' ? null : async () => {
    if (!attached) {
      if (!source || !templateRef) { refuse('source_changed'); return; }
      const result = await actions.instantiateTemplate({ mode: 'apply', projectSourceId, templateRef, machineId: target.machineId,
        environment: { kind: 'existing', environmentId, expectedRevision: target.expectedRevision },
        target: { kind: 'existing', targetLinkId: target.targetLinkId, expectedRevision: link.revision, installationId: target.installationId },
        destination: { kind: 'copiedDefinition', source: { environmentId: source.environment.id, expectedRevision: source.environment.revision },
          services: restores.map(restore => restore.service) }, bindings: [] });
      if (result.kind !== 'reattached' || result.environmentId !== environmentId || result.targetLinkId !== link.id) {
        refuse('invalid_action_output');
        return;
      }
      setReattachedRevision(result.revision);
      await current.refresh();
      return;
    }
    // The person's Create copy is the answer to this deploy's review too: it named these databases and their backups.
    const result = await actions.deploy({ environmentId, targetLinkId: link.id, services: restores.map(restore => restore.service) },
      undefined, () => Promise.resolve(true));
    if (!result.ok || !('deploymentId' in result)) {
      const outcome = readDeploymentActionResult(result, 'refused');
      if (outcome.kind === 'refused') refuse(outcome.code);
      else setStopped(true);
      return;
    }
    setDeploymentId(result.deploymentId);
  };

  async function markRestored(pick: Restore, environment: DeploymentEnvironmentDetailV1['environment']) {
    if (!lifetime.isCurrent()) return;
    const updated = await actions.updateEnvironment(environment, {
      completedCopyRestore: { service: pick.service, snapshotId: pick.source.snapshotId },
    });
    if (!updated.ok) { refuse(updated.error); return; }
    setRestored(current => [...current, pick.service]);
    await current.refresh();
  }

  async function restoreBackup(pick: Restore, to: RestoreTarget, environment: DeploymentEnvironmentDetailV1['environment']) {
    const retained = await readRetainedRestore(lifetime, pick, to);
    if (!lifetime.isCurrent()) return;
    if (retained?.kind === 'restored') { await markRestored(pick, environment); return; }
    if (!mounted.current) return;
    if (retained?.kind === 'refused') { setRefusal(retained.failure); return; }
    if (retained?.kind === 'unsettled') { refuse('outcome_unknown'); return; }
    if (retained?.kind === 'blocked') { refuse(retained.code); return; }
    if (retained?.kind === 'prepared') {
      const { mode: _mode, ...operands } = retained.input;
      await finishRestore(pick, environment, operands, retained.preparation.takenAtMs, retained.preparation, bindingSeal?.secretRecipients);
      return;
    }
    if (!source || !original) { refuse('backup_required'); return; }
    const from = original;
    const backupOperationId = pick.source.backupOperationId;
    const captureOperation = await getActionOperation({ ...lifetime.scope, machineId: from.machineId, operationId: backupOperationId });
    if (!lifetime.isCurrent()) return;
    const result = captureOperation.kind === 'found' ? readActionOperationTerminalResultV1(captureOperation.operation) : null;
    const backup = captureOperation.kind === 'found' && result?.ok ? readDeploymentBackupReceiptV1({ actionId: captureOperation.operation.actionId,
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
    let secretRecipients = bindingSeal?.secretRecipients;
    if (!sameInstallation && bindingSeal?.installationId !== to.installationId) {
      secretRecipients = undefined;
      const account = await captureLazyActionAccountContext(lifetime.scope.serverId, undefined, undefined, lifetime.scope);
      try {
        if (await account.resolveAccountMode() === 'e2ee') {
          const sealed = await createDeploymentActions(lifetime, source.environment.projectSourceId).setBindings({
            environmentId: from.environmentId, expectedRevision: from.expectedRevision,
            copyRestoreSeal: { machineId: to.machineId, installationId: to.installationId },
          });
          if (!sealed.ok) { refuse(sealed.error); return; }
          secretRecipients = sealed.secretRecipients;
        }
        setBindingSeal({ installationId: to.installationId, secretRecipients });
      } finally { account.dispose(); }
    }
    if (!lifetime.isCurrent() || !mounted.current) return;
    const { service, database } = capture.target;
    const takenAtMs = Date.parse(capture.source.snapshot.time);
    setRestoring({ name: service, time: formatAsOfTime(takenAtMs) });
    const operands = { ...to, deploymentId: pick.deploymentId, source: { ...pick.source,
      ...(sameInstallation ? {} : { backup: normalizeStrictJsonValue({ ...backup, manifests: [manifest], restoreCaptures: [capture] }) }) },
      destination: { kind: 'database' as const, service, database } };
    await finishRestore(pick, environment, operands, takenAtMs, undefined, secretRecipients);
  }

  async function finishRestore(pick: Restore, environment: DeploymentEnvironmentDetailV1['environment'],
    operands: DeploymentRestoreOperands, takenAtMs: number | null, retained?: DeploymentRestorePreparation,
    secretRecipients?: readonly DeploymentSecretRecipientV1[]) {
    if (!lifetime.isCurrent() || !mounted.current) return;
    const review = needsReview();
    if (review === null) return;
    if (review && props.resume) {
      const destination = operands.destination;
      if (destination?.kind !== 'database' || !destination.database || takenAtMs === null) {
        refuse('backup_required');
        return;
      }
      const { showDeploymentRestoreSheet } = await import('./DeploymentRestoreSheet');
      if (!lifetime.isCurrent() || !mounted.current) return;
      const resume = props.resume;
      props.onOpen(secretRecipients);
      showDeploymentRestoreSheet({
        serverId: lifetime.scope.serverId, name: props.name, machine: resume.machineName(operands.machineId),
        backup: { deploymentId: pick.deploymentId, restoreBackupId: pick.source.snapshotId, takenAtMs,
          service: destination.service, database: destination.database, versionLabel: null },
        operands,
        restore: async (input, operation) => {
          const outcome = await actions.restore(input, operation);
          if (outcome.kind === 'restored') await resume.onRestored(pick);
          return outcome;
        },
        onApproval: props.onApprovalRequested,
      });
      return;
    }
    const preparation = retained ?? readDeploymentRestorePreparation(await actions.restore({ ...operands, mode: 'prepare' }));
    if (!lifetime.isCurrent() || !mounted.current || needsReview() !== false) return;
    if (!preparation) { refuse('restore_prepare_required'); return; }
    // The Create review already authorizes restoring into the copy's database-only release.
    const outcome = await actions.restore({ ...operands, mode: 'confirm', prepareOperationId: preparation.prepareOperationId,
      ...(preparation.snapshot ? { snapshot: false, snapshotReview: preparation.snapshot } : {}),
      ...(preparation.earlierCopies ? { earlierCopies: preparation.earlierCopies } : {}) });
    if (!lifetime.isCurrent()) return;
    if (outcome.kind === 'restored') await markRestored(pick, environment);
    else refuse(outcome.kind);
  }

  const serving = Boolean(link?.activeDeploymentId && (!deploymentId || link.activeDeploymentId === deploymentId));
  const failedAttempt = !serving && latest?.id !== retriedAttempt
    && (latest?.state === 'failed' || latest?.state === 'outcome_unknown') ? latest : null;
  const missingRelease = serving && props.resume && servingRelease.snapshot.status === 'ready' && !servingRelease.snapshot.value?.content;
  const readFailure = current.snapshot.failure?.code ?? history.snapshot.failure?.code
    ?? servingRelease.snapshot.failure?.code ?? receipt.failure?.code
    ?? (missingRelease ? 'deployment_unavailable' : failedAttempt?.state === 'outcome_unknown' ? 'outcome_unknown'
      : failedAttempt || receipt.value?.failed ? 'deployment_failed' : null);
  const failure = refusal ?? (readFailure ? { ok: false as const, errorCode: readFailure, error: readFailure } : null);
  const sourceChanged = !attached && refusal?.errorCode === 'source_changed';
  const next = !selected || !detail || !target || current.snapshot.status !== 'ready' || restored.includes(selected.service) ? null
    : serving ? (!props.resume || servingRelease.snapshot.status === 'ready')
      && (source || sourceRead.snapshot.status === 'ready' || sourceRead.snapshot.failure)
      ? () => restoreBackup(selected, target, detail.environment) : null
    : !deploymentId && !inFlight && history.snapshot.status === 'ready'
      && (attached || reattachedRevision === undefined && (source || sourceRead.snapshot.status === 'ready' || sourceRead.snapshot.failure)) ? provision : null;
  const start = useEventCallback(() => { if (next) void run(next); });
  const ready = next !== null && !busy && !stopped && failure === null;
  const step = `${reattachedRevision ?? ''}:${deploymentId ?? ''}:${selected?.service ?? ''}`;
  React.useEffect(() => { if (ready) start(); }, [ready, start, step]);
  const names = restores.map(restore => restore.service).join(', ');
  return <ItemList testID="project-deployments.draft">
    <PageHeader title={props.name} alwaysShowTitle leading={<PageHeaderMarkIcon name="copy" />}
      description={t(!detail || selected ? 'projects.deployments.copy.restoreStarted' : 'projects.deployments.copy.restoreDone')}
      primaryAction={{ title: t('projects.deployments.openEnvironment'), testID: `${TEST_ID}.open`, onPress: () => props.onOpen(bindingSeal?.secretRecipients) }} />
    <ItemGroup title={t('projects.deployments.copy.dataTitle')} testID={TEST_ID}>
    {bindingSeal?.secretRecipients ? <DeploymentSecretRecipientsNotice recipients={bindingSeal.secretRecipients}
      serverId={lifetime.scope.serverId} testID={`${TEST_ID}.secrets-sent`} /> : null}
    {restored.map(name => <SurfaceStateCard key={name} size="line" kind="success" testID={`${TEST_ID}.restored:${name}`}
      title={t('projects.deployments.restoreRestored', { name })} />)}
    {failure ? <SurfaceStateCard size="line" kind="error" testID={`${TEST_ID}.failed`} title={t('projects.deployments.restoreRefused')}
      diagnosticCode={failure.errorCode} reason={sourceChanged ? t('projects.deployments.copy.restoreSourceChanged')
        : presentActionFailureOutcome(failure, 'deployment').reason ?? undefined}
      action={sourceChanged && props.onOpenSource ? { label: t('projects.deployments.copy.openSourceEnvironment'),
        onPress: props.onOpenSource, testID: `${TEST_ID}.openSource` } : {
        label: t('common.retry'), testID: `${TEST_ID}.retry`, onPress: () => {
          if (failedAttempt?.state === 'failed') setRetriedAttempt(failedAttempt.id);
          if (receipt.value?.failed) setDeploymentId(null);
          if (current.snapshot.failure) void current.refresh();
          if (history.snapshot.failure || failedAttempt?.state === 'outcome_unknown') void history.refresh();
          if (sourceRead.snapshot.failure) void sourceRead.refresh();
          if (servingRelease.snapshot.failure || missingRelease) void servingRelease.refresh();
          setStopped(false);
          setRefusal(null);
        } }} />
      : !detail || selected ? stopped ? null
        : <SurfaceStateCard size="line" kind="loading" testID={`${TEST_ID}.step`}
        title={restoring ? t('projects.deployments.copy.restoreFrom', restoring) : t('projects.deployments.copy.restoreStarting', { names })} /> : null}
    </ItemGroup>
  </ItemList>;
}
