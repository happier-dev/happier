import * as React from 'react';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { View } from 'react-native';
import type { DeploymentBackupRestoreResultV1 } from '@happier-dev/protocol';
import { DeploymentBackupManifestSchema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { ActionFailureCauseV1Schema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import {
  readDeploymentActionOperationRequestIdV1,
  readDeploymentRestoreStepProgressV1,
  type DeploymentRestoreStepV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { Switch } from '@/components/ui/forms/Switch';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { uploadDeploymentRestoreSource } from '@/sync/domains/transfers/uploadDeploymentRestoreSource';
import { describeUploadFailure } from '@/components/transfers/describeUploadFailure';
import { MachineProvisionerSnapshotResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { formatProviderPrice, sourceName } from '@/components/ui/presentation/providerCostPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { randomUUID } from '@/platform/randomUUID';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';

import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { backupSourceTitle, managedDatabaseTitle } from './databasePresentation';
import { DeploymentRestoreMysqlDestinationV1Schema, type DeploymentBackupSourceV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentUiRestoreInput } from './deploymentActions';
import { readDeploymentActionError, readDeploymentInventoryFailure, type DeploymentRecoveryTarget } from './deploymentActionOutcome';
import { deploymentActionRefusalRemedy, formatDeploymentBackupExcludedSchemas, presentDeploymentRestoreReceiptGuidance, readDeploymentRefusalRecovery } from './deploymentPresentation';
import {
  isDeploymentRestoreCheckStale,
  readDeploymentRestorePreparation,
  type DeploymentRestoreOperands,
  type DeploymentRestorePreparation,
  type DeploymentRetainedBackup,
} from './deploymentRestore';

export type DeploymentRestoreSheetInput = Readonly<{
  serverId: string;
  /** The Environment the selected backup belongs to, by name. */
  name: string;
  /** Where the restore runs, by name. */
  machine: string;
  /** The backup to restore; with `loadChoices` it is the person's pick instead. */
  backup?: DeploymentRetainedBackup;
  operands?: DeploymentRestoreOperands;
  /** The Environment's links, so a linked database reads by its name among the restore points. */
  targetLinks?: DeploymentEnvironmentReadDetailV1['targetLinks'];
  uploadTarget?: Readonly<{
    scope: Readonly<{ serverId: string; accountId: string }>;
    operands: Omit<DeploymentRestoreOperands, 'source' | 'destination'>;
    destinations: readonly (Readonly<{ kind: 'database'; service: string; database?: string; databasePath?: string }> | Readonly<{ kind: 'volume'; service: string; volume: string }>)[];
  }>;
  /**
   * One step through the restore Action; the sheet is its designed confirmation. The request id identifies
   * this transport call; the prepared restore intent identifies its retained Action operation.
   */
  restore: (
    input: DeploymentUiRestoreInput,
    operation?: Readonly<{ actionRequestId: string }>,
  ) => Promise<DeploymentBackupRestoreResultV1>;
  /** A held approval continues on the page's one approval handle. */
  onApproval: (artifactId: string) => void;
  /** Existing destinations for registry and backup settings, the logs and Deploy. */
  onOpenRecovery?: (destination: 'registryCredentials' | 'backupSetup' | 'logs' | 'deploy', at?: DeploymentRecoveryTarget) => void;
  onRestoreInCopy?: (service: string, snapshotId?: string) => (() => void) | null;
  onOpenServiceLogs?: (service: string) => void;
  /**
   * The restore points to choose from, read when the sheet opens. Without it the sheet restores `backup`.
   * A point the restore Action can't admit yet is listed but not selectable.
   */
  loadChoices?: (signal: AbortSignal) => Promise<readonly DeploymentRestoreChoice[]>;
  /** A backup the page already knows: offered at once while the inventory is read, and still when it can't be read. */
  fallbackChoice?: DeploymentRestoreChoice;
  /** Backups were made with earlier settings: an empty list then says so instead of "nothing yet". */
  backupsElsewhere?: boolean;
}>;

/** One backup the person can pick; `restore` is null when the restore Action can't restore it yet. */
export type DeploymentRestoreChoice = Readonly<{
  snapshotId: string;
  takenAtMs: number;
  kind: 'beforeMigration' | 'scheduled' | 'beforeRestore';
  backupSource?: DeploymentBackupSourceV1;
  restore: Readonly<{ backup: DeploymentRetainedBackup; operands: DeploymentRestoreOperands }> | null;
}>;
type Choices =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; choices: readonly DeploymentRestoreChoice[] }>
  | Readonly<{ status: 'failed'; failure: ActionExecuteFailure | null }>;

type Settled = Exclude<DeploymentBackupRestoreResultV1, { kind: 'prepared' }>;
type Step =
  | Readonly<{ kind: 'choose' }>
  | Readonly<{ kind: 'check' }>
  | Readonly<{ kind: 'prepared'; preparation: DeploymentRestorePreparation; input: Extract<DeploymentUiRestoreInput, { mode: 'prepare' }> }>
  | Readonly<{ kind: 'settled'; result: Settled }>;
type RestoreUploadFailure = Extract<Awaited<ReturnType<typeof uploadDeploymentRestoreSource>>, { success: false }>;
type Refusal = Readonly<{ code: string; stale: boolean; failure?: ActionExecuteFailure; uploadFailure?: RestoreUploadFailure }>;
type RestoreStep = DeploymentRestoreStepV1;

const STEP_ORDER: readonly RestoreStep['id'][] = ['safety', 'stop', 'restore', 'start', 'health'];
const STEP_LABEL = {
  safety: 'projects.deployments.restoreStepSafety',
  stop: 'projects.deployments.restoreStepStop',
  restore: 'projects.deployments.restoreStepRestore',
  start: 'projects.deployments.restoreStepStart',
  health: 'projects.deployments.restoreStepHealth',
} as const satisfies Record<RestoreStep['id'], string>;
const STATUS_LABEL = {
  running: 'projects.deployments.restoreStepRunning',
  completed: 'projects.deployments.restoreStepCompleted',
  failed: 'projects.deployments.restoreStepFailed',
  skipped: 'projects.deployments.restoreStepSkipped',
} as const satisfies Record<RestoreStep['status'], string>;

/** One row per step the native owner reported, in the restore's own order; a later fact replaces an earlier one. */
function mergeRestoreStep(steps: readonly RestoreStep[], step: RestoreStep): readonly RestoreStep[] {
  const current = steps.find((candidate) => candidate.id === step.id);
  if (current?.status === step.status) return steps;
  return STEP_ORDER.flatMap((id) => {
    if (id === step.id) return [step];
    const kept = steps.find((candidate) => candidate.id === id);
    return kept ? [kept] : [];
  });
}

/**
 * The phases the running restore pushes on its retained Action operation. Nothing is read or polled;
 * the store is fed by the operation subscription the app already holds.
 */
function observeRestoreSteps(requestId: string, onStep: (step: RestoreStep) => void): () => void {
  const read = () => {
    for (const operation of actionOperationStore.getSnapshot().operationsByKey.values()) {
      const snapshot = operation.snapshot;
      if (snapshot.requestId !== requestId || snapshot.actionId !== DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1) continue;
      const step = readDeploymentRestoreStepProgressV1(
        snapshot.progress?.kind === 'phase' ? snapshot.progress.phase : undefined,
      );
      if (step) onStep(step);
      return;
    }
  };
  read();
  return actionOperationStore.subscribe(read);
}

function backupLabel(
  backup: Pick<DeploymentRetainedBackup, 'versionLabel'>,
  takenAtMs: number | null,
): string {
  const time = takenAtMs === null ? null : formatAsOfTime(takenAtMs);
  if (backup.versionLabel && time)
    return t('projects.deployments.restoreBackupBefore', {
      version: backup.versionLabel,
      time,
    });
  if (time) return t('projects.deployments.restoreBackupTaken', { time });
  return backup.versionLabel
    ? t('projects.deployments.restoreBackupBeforeVersion', {
        version: backup.versionLabel,
      })
    : t('projects.deployments.restoreBackupRetained');
}

type RestoreTarget = Readonly<{
  backup: DeploymentRetainedBackup;
  operands: DeploymentRestoreOperands;
  source?: DeploymentBackupSourceV1;
  keptByRestore?: boolean;
}>;

/**
 * Check the exact selected backup, then confirm its prepared restore through the same Action.
 */
function DeploymentRestoreSheet(
  props: DeploymentRestoreSheetInput & CustomModalInjectedProps & Readonly<{
    selected?: RestoreTarget;
    reopen: (target: RestoreTarget) => void;
  }>,
) {
  const [step, setStep] = React.useState<Step>({ kind: props.loadChoices ? 'choose' : 'check' });
  const [target, setTarget] = React.useState<RestoreTarget | null>(
    props.selected ?? (props.backup && props.operands ? { backup: props.backup, operands: props.operands } : null));
  const freshRestore = target?.operands.destination?.kind === 'freshDatabase';
  const uploadTarget = props.uploadTarget ?? null;
  const [uploadDestinationIndex, setUploadDestinationIndex] = React.useState(0);
  const uploadDestination = uploadTarget?.destinations[uploadDestinationIndex];
  const [uploadDatabase, setUploadDatabase] = React.useState(uploadDestination?.kind === 'database' ? uploadDestination.database ?? '' : '');
  const [uploaded, setUploaded] = React.useState<Extract<Awaited<ReturnType<typeof uploadDeploymentRestoreSource>>, { success: true }>['source'] | null>(null);
  const databasePath = uploadDestination?.kind === 'database' ? uploadDestination.databasePath : undefined;
  const database = databasePath ?? uploadDatabase.trim();
  const destinationForUpload = uploadDestination?.kind === 'volume' ? uploadDestination
    : uploadDestination && database ? { kind: 'database' as const, service: uploadDestination.service, database } : null;
  const checkOperands = target?.operands ?? (uploaded && uploadTarget && destinationForUpload
    ? { ...uploadTarget.operands, source: uploaded, destination: destinationForUpload } : null);
  const [snapshotSelected, setSnapshotSelected] = React.useState(true);
  const lastConfirmation = React.useRef<Extract<DeploymentUiRestoreInput, { mode: 'confirm' }> | null>(null);
  const uploadController = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => uploadController.current?.abort(), []);
  const [choices, setChoices] = React.useState<Choices>({ status: 'loading' });
  const [choicesGeneration, setChoicesGeneration] = React.useState(0);
  const { loadChoices } = props;
  // Opening the sheet is the demand: one read of the restore points, again only on Retry.
  React.useEffect(() => {
    if (!loadChoices) return;
    const controller = new AbortController();
    setChoices({ status: 'loading' });
    loadChoices(controller.signal).then(
      (loaded) => { if (!controller.signal.aborted) setChoices({ status: 'ready', choices: loaded }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setChoices({ status: 'failed', failure: readDeploymentInventoryFailure(error) });
      },
    );
    return () => controller.abort();
  }, [loadChoices, choicesGeneration]);
  const [busy, setBusy] = React.useState(false);
  const [refusal, setRefusal] = React.useState<Refusal | null>(null);
  const [steps, setSteps] = React.useState<readonly RestoreStep[]>([]);
  const stopObserving = React.useRef<(() => void) | null>(null);
  React.useEffect(() => () => stopObserving.current?.(), []);
  const { onClose, onApproval, restore } = props;

  const run = async (input: DeploymentUiRestoreInput) => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const actionRequestId = randomUUID();
    if (input.mode === 'confirm') lastConfirmation.current = input;
    if (input.mode === 'confirm') {
      setSteps([]);
      const requestId = readDeploymentActionOperationRequestIdV1(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
        { ...input, serverId: props.serverId }) ?? actionRequestId;
      stopObserving.current = observeRestoreSteps(requestId, (step) =>
        setSteps((current) => mergeRestoreStep(current, step)));
    }
    try {
      const result = await restore(input, { actionRequestId });
      // The settled result's steps are the owner's final word over any pushed phase.
      if (result.kind !== 'prepared' && result.steps) setSteps(result.steps.reduce(mergeRestoreStep, [] as readonly RestoreStep[]));
      if (result.kind === 'prepared') {
        const preparation = readDeploymentRestorePreparation(result);
        if (preparation && input.mode === 'prepare') { setSnapshotSelected(true); setStep({ kind: 'prepared', preparation, input }); }
        else setRefusal({ code: 'restore_prepare_required', stale: true });
      } else setStep({ kind: 'settled', result });
    } catch (error) {
      const outcome = readDeploymentActionError(error);
      if (outcome.kind === 'approval') {
        onClose();
        onApproval(outcome.artifactId);
        return;
      }
      if (outcome.kind === 'refused') {
        const stale = isDeploymentRestoreCheckStale(outcome.code);
        // Terminal confirms retain their result; another attempt needs a fresh check.
        // The snapshot-review footer keeps its explicit continuation of the original intent.
        if (stale || input.mode === 'confirm') setStep({ kind: 'check' });
        setRefusal({ code: outcome.code, stale, failure: outcome.failure });
      }
    } finally {
      stopObserving.current?.();
      stopObserving.current = null;
      setBusy(false);
    }
  };
  const check = () => checkOperands ? run({ ...checkOperands, mode: 'prepare' }) : Promise.resolve();
  const replace = () =>
    step.kind === 'prepared'
      ? run({
          ...step.input,
          mode: 'confirm',
          prepareOperationId: step.preparation.prepareOperationId,
          ...(step.preparation.snapshot ? { snapshot: snapshotSelected, snapshotReview: step.preparation.snapshot } : {}),
          ...(step.preparation.earlierCopies ? { earlierCopies: step.preparation.earlierCopies } : {}),
        })
      : Promise.resolve();

  const snapshotOutcome = refusal?.failure?.details && isRecord(refusal.failure.details)
    ? MachineProvisionerSnapshotResultV1Schema.safeParse(refusal.failure.details.snapshot) : null;
  const snapshotStopped = refusal?.code === 'restore_snapshot_not_confirmed'
    || lastConfirmation.current?.snapshot !== false && snapshotOutcome?.success && snapshotOutcome.data.kind !== 'confirmed';
  const pickUpload = async () => {
    if (!uploadTarget || !destinationForUpload || busy) return;
    const controller = new AbortController();
    uploadController.current = controller;
    setBusy(true); setRefusal(null);
    try {
      const selected = await (await import('expo-document-picker')).getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
      if (controller.signal.aborted || selected.canceled || !selected.assets[0]) return;
      const file = selected.assets[0];
      const result = await uploadDeploymentRestoreSource({ ...uploadTarget.scope, ...uploadTarget.operands, signal: controller.signal,
        file: file.file ? { kind: 'web', file: file.file } : { kind: 'native', uri: file.uri, sizeBytes: file.size } });
      if (controller.signal.aborted) return;
      if (!result.success) {
        setRefusal({ code: 'restore_upload_unavailable', stale: false, uploadFailure: result });
        return;
      }
      setUploaded(result.source); setStep({ kind: 'check' });
    } catch { if (!controller.signal.aborted) setRefusal({ code: 'restore_upload_unavailable', stale: false }); }
    finally { uploadController.current = null; setBusy(false); }
  };
  // A file is the other way to choose a backup: once a saved one is chosen, its own facts say what it replaces.
  const uploadForm = uploadTarget && (step.kind === 'choose' || step.kind === 'check' && !target) ? (
    <ItemGroup title={t('projects.deployments.settingsSections.restoreExtended.uploadTitle')}>
      {uploadTarget.destinations.length > 1 ? uploadTarget.destinations.map((destination, index) => (
        // Each choice says what it replaces in the words Backups uses for what it copies ("postgres-data on database").
        <Item key={`${destination.service}-${destination.kind}-${destination.kind === 'volume' ? destination.volume : ''}`}
          title={destination.kind === 'volume'
            ? t('projects.deployments.backupSourceVolume', { service: destination.service, volume: destination.volume })
            : t('projects.deployments.backupSourceDump', { service: destination.service })}
          selected={index === uploadDestinationIndex} disabled={busy} onPress={() => {
            setUploadDestinationIndex(index); setUploadDatabase(destination.kind === 'database' ? destination.database ?? '' : '');
          }} />
      )) : null}
      {uploadDestination?.kind === 'database' ? <Item title={t('projects.deployments.restoreDatabase')}
        subtitle={databasePath ?? uploadDestination.service} accessoryLayout="adaptive"
        rightElement={databasePath ? undefined : <FieldTextInput testID="project-deployments.restore.uploadDatabase"
          value={uploadDatabase} onChangeText={setUploadDatabase} editable={!busy}
          placeholder={t('projects.deployments.settingsSections.restoreExtended.uploadDatabasePlaceholder')}
          accessibilityLabel={t('projects.deployments.restoreDatabase')} autoCapitalize="none" />} /> : null}
      <Item testID="project-deployments.restore.upload" title={t('projects.deployments.settingsSections.restoreExtended.upload')}
        subtitle={t('projects.deployments.settingsSections.restoreExtended.uploadBody')} disabled={busy || !destinationForUpload}
        onPress={() => { void pickUpload(); }} />
      {busy && uploadController.current ? <SurfaceStateCard testID="project-deployments.restore.uploading" kind="loading" size="line" title={t('projects.deployments.settingsSections.restoreExtended.uploading')} /> : null}
      {refusal?.code === 'restore_upload_unavailable' ? <SurfaceStateCard testID="project-deployments.restore.uploadFailed" kind="error" size="line"
        title={t('projects.deployments.restoreRefused')}
        reason={refusal.uploadFailure?.details?.reason === 'upload_size_limit'
          ? describeUploadFailure('tooLarge', props.machine, refusal.uploadFailure.details) : undefined}
        diagnosticCode={refusal.uploadFailure?.errorCode ?? refusal.code} /> : null}
      {uploaded ? <Item testID="project-deployments.restore.uploaded" title={t('projects.deployments.settingsSections.restoreExtended.uploaded')} mode="info" /> : null}
    </ItemGroup>
  ) : null;
  const onCancelRestore = useEventCallback(() => {
    uploadController.current?.abort();
    onClose();
  });
  const onContinueWithoutSnapshot = useEventCallback(() => {
    if (lastConfirmation.current) void run({ ...lastConfirmation.current, snapshot: false });
  });
  const onReplace = useEventCallback(() => {
    void replace();
  });
  const onCheck = useEventCallback(() => {
    void check();
  });
  const cancelDisabled = busy && !uploadController.current;
  const showContinueWithoutSnapshot = Boolean(snapshotStopped && lastConfirmation.current);
  const checkDisabled = busy || !checkOperands;
  const preflightRecovery = refusal?.code === 'deployment_operation_not_started'
    ? readDeploymentRefusalRecovery(refusal.code) : null;
  const checkTitle = preflightRecovery?.nextAction.label ?? t('projects.deployments.restoreCheck');
  const stepKind = step.kind;
  const footer = React.useMemo(
    () =>
      stepKind === 'settled' ? (
        <ModalCardFooterActions>
          <RoundButton
            testID="project-deployments.restore.done"
            size="normal"
            title={t('common.done')}
            onPress={onClose}
          />
        </ModalCardFooterActions>
      ) : (
        <ModalCardFooterActions cancel={{ onPress: onCancelRestore, testID: 'project-deployments.restore.cancel', disabled: cancelDisabled }}>
          {showContinueWithoutSnapshot ? (
            <RoundButton testID="project-deployments.restore.continueWithoutSnapshot" size="normal" display="destructive"
              title={t('projects.deployments.settingsSections.restoreExtended.continueWithoutSnapshot')} disabled={busy} loading={busy}
              onPress={onContinueWithoutSnapshot} />
          ) : stepKind === 'choose' ? null : stepKind === 'prepared' ? (
            <RoundButton
              testID="project-deployments.restore.confirm"
              size="normal"
              display={freshRestore ? undefined : 'destructive'}
              loading={busy}
              disabled={busy}
              title={t(freshRestore ? 'projects.deployments.settingsSections.restoreExtended.freshConfirm' : 'projects.deployments.restoreConfirm')}
              onPress={onReplace}
            />
          ) : (
            <RoundButton
              testID="project-deployments.restore.check"
              size="normal"
              loading={busy}
              disabled={checkDisabled}
              title={checkTitle}
              onPress={onCheck}
            />
          )}
        </ModalCardFooterActions>
      ),
    [stepKind, onClose, onCancelRestore, cancelDisabled, showContinueWithoutSnapshot, busy, onContinueWithoutSnapshot, freshRestore, onReplace, checkDisabled, checkTitle, onCheck],
  );
  const { setChrome } = props;
  const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);

  const preparation = step.kind === 'prepared' ? step.preparation : null;
  const preparedExclusions = formatDeploymentBackupExcludedSchemas(preparation?.excludedPostgresSchemas);
  // Every step after Choose holds a chosen backup; an unchosen sheet only ever shows Choose.
  const backup = target?.backup ?? null;
  const takenAtMs = preparation?.takenAtMs ?? backup?.takenAtMs ?? null;
  const destination = preparation?.destination ?? (target?.source?.kind === 'volume'
    ? { adapter: 'volume-v1' as const, service: target.source.service, volume: target.source.volume }
    : backup ? { adapter: 'postgres-v1' as const, service: backup.service, database: backup.database } : null);
  // A linked database is stored by its link id, and names the database it holds only once the backup is checked.
  const linkedDatabase = destination && props.targetLinks?.find(row => row.targetLink.id === destination.service);
  const managedRestore = preparation?.destination.adapter === 'managed-postgres-v1';
  // What is replaced is saved on Replace data, once the app has stopped.
  const savedOnReplace = Boolean(preparation?.destination.hasMeaningfulData);
  const facts: Array<Readonly<{ key: string; label: string; value: string }>> = destination ? [
    { key: 'backup', label: t('projects.deployments.restoreBackup'), value: uploaded ? t('projects.deployments.settingsSections.restoreExtended.uploaded')
      : backup ? backupLabel(backup, takenAtMs) : t('projects.deployments.restoreBackupRetained') },
    destination.adapter === 'volume-v1'
      ? { key: 'volume', label: t('projects.deployments.settingsSections.restoreExtended.volume'), value: `${destination.service} · ${destination.volume}` }
      : { key: 'database', label: t(destination.adapter === 'mysql-v1' ? 'projects.deployments.settingsSections.restoreExtended.freshTarget'
        : freshRestore ? 'projects.deployments.settingsSections.restoreExtended.freshSource' : 'projects.deployments.restoreDatabase'),
        value: linkedDatabase && 'database' in destination && !destination.database ? managedDatabaseTitle(linkedDatabase.content)
          // A copy names its service; the database it holds is known once the backup is checked.
          : 'database' in destination && !destination.database ? destination.service
          : t('projects.deployments.restoreDatabaseValue', {
        service: linkedDatabase ? managedDatabaseTitle(linkedDatabase.content)
          : destination.adapter === 'mysql-v1' ? destination.targetName : destination.service,
        database: destination.adapter === 'sqlite-v1' ? destination.path : destination.database,
      }) },
    { key: 'machine', label: t('projects.deployments.machine'), value: props.machine },
    ...(preparation && !freshRestore && !managedRestore ? [{ key: 'safety', label: t('projects.deployments.restoreSafety'), value: t(savedOnReplace ? 'projects.deployments.restoreSafetyOnReplace' : 'projects.deployments.restoreSafetyNotNeeded') }] : []),
    ...(preparation?.snapshot ? [
      { key: 'snapshotCoverage', label: t('projects.deployments.settingsSections.restoreExtended.coverage'), value: t('projects.deployments.settingsSections.restoreExtended.coverageValue', {
        root: preparation.snapshot.coverage.rootDisk ? t('common.yes') : t('common.no'),
        volumes: preparation.snapshot.coverage.attachedVolumes ? t('common.yes') : t('common.no') }) },
      { key: 'snapshotCost', label: t('projects.deployments.settingsSections.restoreExtended.billing'), value: preparation.snapshot.cost.price
        ? formatProviderPrice(preparation.snapshot.cost.price, preparation.snapshot.cost.source)
        : [t('projects.deployments.settingsSections.restoreExtended.priceUnknown'), sourceName(preparation.snapshot.cost.source)].filter(Boolean).join(' · ') },
      { key: 'snapshotConsistency', label: t('projects.deployments.settingsSections.restoreExtended.consistency'), value: `${preparation.snapshot.consistency === 'running' ? t('projects.deployments.settingsSections.restoreExtended.consistencyRunning') : preparation.snapshot.consistency === 'stopped' ? t('projects.deployments.settingsSections.restoreExtended.consistencyStopped') : t('projects.deployments.settingsSections.restoreExtended.consistencyUnknown')} · ${t('projects.deployments.settingsSections.restoreExtended.noQuiesce')}` },
    ] : []),
  ] : [];
  // An app that was not running was neither stopped nor started: two skipped lines would only raise a question.
  const neverStopped = steps.some(entry => entry.id === 'stop' && entry.status === 'skipped');
  const shownSteps = steps.filter(entry => !(entry.status === 'skipped' && (savedOnReplace && entry.id === 'safety'
    || neverStopped && (entry.id === 'stop' || entry.id === 'start'))));
  const stepRows = shownSteps.length > 0 ? (
    <ItemGroup testID="project-deployments.restore.steps" title={t('projects.deployments.restoreStepsTitle')}>
      {shownSteps.map((entry) => (
        <Item
          key={entry.id}
          testID={`project-deployments.restore.step.${entry.id}`}
          title={t(STEP_LABEL[entry.id])}
          {...(entry.status === 'failed'
            ? { rightElement: <InlineStatus tone="danger" label={t(STATUS_LABEL.failed)} /> }
            : { detail: t(STATUS_LABEL[entry.status]) })}
          mode="info"
        />
      ))}
    </ItemGroup>
  ) : null;

  const openableRecovery = (failure: ActionExecuteFailure | null | undefined, backupVaultRead = false) => {
    if (!failure) return null;
    const databaseDown = failure.errorCode === 'restore_destination_not_running';
    const service = databaseDown ? target?.backup?.service : undefined;
    const restoreInCopy = service && !target?.keptByRestore ? props.onRestoreInCopy?.(service, target?.backup?.restoreBackupId) : null;
    const recovery = readDeploymentRefusalRecovery(failure.errorCode, failure.details, { restoreInCopy: Boolean(restoreInCopy), backupVaultRead }, undefined,
      { failureCause: failure.failureCause, machine: props.machine });
    if (!recovery) return null;
    const { destination, label } = recovery.nextAction;
    const { onOpenRecovery, onOpenServiceLogs } = props;
    const open = destination === 'restoreInCopy' ? restoreInCopy
      : (destination === 'registryCredentials' || destination === 'backupSetup' || destination === 'deploy') && onOpenRecovery
        ? () => {
          if (destination === 'backupSetup' && target && !backupVaultRead) {
            onOpenRecovery(destination, { resumeRestore: expectedRevision => props.reopen({
              ...target, operands: { ...target.operands, expectedRevision },
            }) });
          } else onOpenRecovery(destination);
        }
        : destination === 'logs' && service && onOpenServiceLogs
          ? () => onOpenServiceLogs(service) : null;
    if (destination !== 'registryCredentials' && destination !== 'backupSetup' && destination !== 'deploy'
      && destination !== 'databaseRecovery' && !databaseDown) return null;
    return { remedy: recovery.remedy, action: open
      ? { label, onPress: () => { onClose(); open(); } } : undefined };
  };
  const refusalRecovery = openableRecovery(refusal?.failure);
  const refusalPresentation = refusal ? presentActionFailureOutcome(refusal.failure ?? {
    errorCode: refusal.code,
    error: refusal.code,
  }, 'deployment', deploymentActionRefusalRemedy(refusal.code)) : null;
  if (step.kind === 'choose') {
    const loadFailure = choices.status === 'failed' ? choices.failure : null;
    const loadRecovery = openableRecovery(loadFailure, true);
    const loadFailurePresentation = loadFailure ? presentActionFailureOutcome(loadFailure, 'deployment') : null;
    const { onOpenRecovery } = props;
    const elsewhereRecovery = readDeploymentRefusalRecovery('backup_destination_changed');
    const availableChoices = choices.status === 'ready' ? choices.choices
      : props.fallbackChoice ? [props.fallbackChoice] : [];
    return (
      <ListPresentationProvider value="page" pageInsets="contained">
        <View testID="project-deployments.restore" style={deploymentSheetStyles.body}>
          <Text style={deploymentSheetStyles.lead}>{t('projects.deployments.restoreChooseLead', { name: props.name })}</Text>
          {/* The repository's own backups lead, newest first; a file from elsewhere is the rarer way in (R15-D3). */}
          <ItemGroup testID="project-deployments.restore.choices" title={t('projects.deployments.restoreChooseTitle')}>
            {choices.status === 'failed' ? (
              <SurfaceStateCard testID="project-deployments.restore.choices.failed" size="line" kind="error"
                title={t('projects.deployments.restoreChooseFailed')}
                reason={loadRecovery?.remedy ?? loadFailurePresentation?.reason ?? undefined}
                diagnosticCode={loadFailure?.errorCode}
                diagnosticDetail={loadFailurePresentation?.technicalDetails.map(line => `${line.label}: ${line.value}`).join('\n')}
                action={loadRecovery?.action ?? { label: t('common.retry'), onPress: () => setChoicesGeneration((value) => value + 1) }} />
            ) : choices.status === 'ready' && availableChoices.length === 0 ? (
              <SurfaceStateCard testID="project-deployments.restore.choices.empty" size="line" kind="empty"
                title={t(props.backupsElsewhere ? 'projects.deployments.databaseBackupsLeftBehind' : 'projects.deployments.databaseRestoreNone')}
                action={props.backupsElsewhere && elsewhereRecovery && onOpenRecovery ? { label: elsewhereRecovery.nextAction.label,
                  testID: 'project-deployments.restore.choices.empty.action',
                  onPress: () => { onClose(); onOpenRecovery('backupSetup'); } } : undefined} />
            ) : null}
            {availableChoices.map((choice) => {
              const kind = choice.kind === 'beforeMigration' ? t('projects.deployments.restorePointBeforeMigration')
                : choice.kind === 'beforeRestore' ? t('projects.deployments.restorePointBeforeRestore')
                  : t('projects.deployments.restorePointScheduled');
              const source = choice.backupSource;
              const sourceLabel = source ? backupSourceTitle(source, props.targetLinks) : null;
              const label = sourceLabel && choice.kind === 'beforeRestore' ? `${kind} · ${sourceLabel}` : sourceLabel ?? kind;
              const chosen = choice.restore;
              const description = chosen?.operands.destination?.kind === 'freshDatabase'
                ? t('projects.deployments.settingsSections.restoreExtended.freshChoice', { backup: label }) : label;
              return (
                <Item
                  key={choice.snapshotId}
                  testID={`project-deployments.restore.choice.${choice.snapshotId}`}
                  title={formatAsOfTime(choice.takenAtMs)}
                  subtitle={chosen ? description : t('projects.deployments.restorePointNotYet', { kind: label })}
                  disabled={!chosen}
                  {...(chosen ? { onPress: () => { setTarget({ ...chosen, source, keptByRestore: choice.kind === 'beforeRestore' }); setStep({ kind: 'check' }); } } : { mode: 'info' as const })}
                />
              );
            })}
            {/* Under the known backup, so the row stays where it is when the rest arrives. */}
            {choices.status === 'loading' ? (
              <SurfaceStateCard testID="project-deployments.restore.choices.loading" size="line" kind="loading"
                title={t('common.loading')} />
            ) : null}
          </ItemGroup>
          {uploadForm}
          {setChrome ? null : footer}
        </View>
      </ListPresentationProvider>
    );
  }

  if (step.kind === 'settled') {
    const { result } = step;
    const restored = result.kind === 'restored';
    const integrityUnavailable = restored && !result.verified;
    const superseded = result.kind === 'superseded';
    const evidence = isRecord(result.evidence) ? result.evidence : null;
    const source = restored ? DeploymentBackupManifestSchema.safeParse(evidence?.source) : null;
    const restoredExclusions = formatDeploymentBackupExcludedSchemas(
      source?.success && source.data.schemaVersion === 2 ? source.data.postgresScope.excludedSchemas : undefined);
    const freshTarget = freshRestore && restored ? DeploymentRestoreMysqlDestinationV1Schema.safeParse(evidence?.destination) : null;
    const code = typeof evidence?.code === 'string' ? evidence.code : result.kind;
    const guidance = presentDeploymentRestoreReceiptGuidance(result, code, evidence);
    const fallbackReason = freshRestore
      ? [freshTarget?.success ? t('projects.deployments.settingsSections.restoreExtended.freshVerifiedTarget', { target: freshTarget.data.targetName }) : '',
        t('projects.deployments.settingsSections.restoreExtended.freshConnections')].filter(Boolean).join(' ')
      : guidance.reason ?? t(integrityUnavailable ? 'projects.deployments.restoreIntegrityUnavailable' : 'projects.deployments.restoreCodeUnchanged');
    // A finished restore names the data it replaced, an undone one the restored data it left.
    const replacedCopy = isRecord(evidence?.replacedCopy) ? evidence.replacedCopy.name : undefined;
    const undoneCopy = !restored && typeof replacedCopy === 'string' ? replacedCopy : undefined;
    const [notStarted] = guidance.notStarted;
    const { onOpenRecovery, onOpenServiceLogs } = props;
    const openLogs = !notStarted ? undefined : onOpenServiceLogs ? () => onOpenServiceLogs(notStarted)
      : onOpenRecovery ? () => onOpenRecovery('logs') : undefined;
    const earlierCopies = restored && isRecord(evidence?.earlierCopies) ? evidence.earlierCopies : null;
    const earlierFailure = ActionFailureCauseV1Schema.safeParse(earlierCopies?.failureCause);
    const earlierFailureCode = earlierFailure.success ? earlierFailure.data.errorCode ?? earlierFailure.data.phase : undefined;
    const copyDetails = [replacedCopy, ...(Array.isArray(earlierCopies?.names) ? earlierCopies.names : []),
      earlierFailureCode].filter((line): line is string => typeof line === 'string');
    const failureCause = ActionFailureCauseV1Schema.safeParse(evidence?.failureCause);
    const failure = restored || superseded ? null : presentActionFailureOutcome({
      errorCode: code, error: code, details: result.evidence,
      ...(failureCause.success ? { failureCause: failureCause.data } : {}),
    }, 'deployment', fallbackReason);
    const testID = `project-deployments.restore.result.${result.kind}`;
    const attention = result.kind === 'notActivated' || result.kind === 'outcome_unknown' || result.kind === 'recoveryRequired';
    const title = result.kind === 'restored'
      ? freshRestore ? t('projects.deployments.settingsSections.restoreExtended.freshVerified')
        : t('projects.deployments.restoreRestored', { name: props.name })
      : t(result.kind === 'superseded' ? 'projects.deployments.restoreSuperseded'
        : result.kind === 'rolledBack' ? 'projects.deployments.restoreRolledBack'
        : result.kind === 'notActivated' ? 'projects.deployments.restoreNotActivated'
        : result.kind === 'outcome_unknown' ? freshRestore ? 'projects.deployments.settingsSections.restoreExtended.freshUnknown'
          : 'projects.deployments.restoreUnknown'
        : 'projects.deployments.restoreRecoveryRequired');
    const technicalDetails = failure ? [...guidance.details, ...(undoneCopy ? [undoneCopy] : []),
      ...failure.technicalDetails.map(line => `${line.label}: ${line.value}`)] : undefined;
    return (
      <ListPresentationProvider value="page" pageInsets="contained">
        <View testID="project-deployments.restore" style={deploymentSheetStyles.body}>
          {attention ? (
            <AttentionBanner
              testID={testID}
              title={guidance.title ?? title}
              description={guidance.reason
                ?? (result.kind === 'notActivated' && failure?.reason === fallbackReason ? undefined : failure?.reason ?? undefined)}
              points={undoneCopy ? [...(guidance.points ?? []), [t('projects.deployments.restoreUndoneKept')]] : guidance.points}
              details={technicalDetails}
              tone="danger"
              announce="alert"
              placement="inline"
            />
          ) : (
            <SurfaceStateCard
              testID={testID}
              size="details"
              layout="inline"
              kind={restored && !guidance.points && !notStarted && !earlierFailure.success ? 'success' : 'warning'}
              title={guidance.title ?? title}
              reason={[failure?.reason ?? fallbackReason, ...(guidance.points?.flat() ?? []),
                undoneCopy ? t('projects.deployments.restoreUndoneKept') : '',
                restored && replacedCopy ? t('projects.deployments.restoreReplacedKept') : '',
                earlierCopies ? t('projects.deployments.restoreEarlierKept') : ''].filter(Boolean).join(' ')}
              // The card opens its details only beside a code.
              diagnosticCode={guidance.details.length > 0 ? 'access_not_restored' : notStarted ? 'service_not_steady'
                : earlierFailureCode ?? (restored || superseded ? undefined : code)}
              diagnosticDetail={technicalDetails?.join('\n') ?? ([...guidance.details, ...copyDetails].join('\n') || undefined)}
              // A plain success has no details to open.
              note={copyDetails.length > 0 && !guidance.points && !notStarted && !earlierFailureCode ? copyDetails.join('\n') : undefined}
              action={openLogs ? { label: t('deploymentRecovery.action.service_not_stopped'),
                onPress: () => { onClose(); openLogs(); } } : undefined}
            />
          )}
          {restoredExclusions ? <Text>{restoredExclusions}</Text> : null}
          {stepRows}
          {setChrome ? null : footer}
        </View>
      </ListPresentationProvider>
    );
  }

  return (
    <ListPresentationProvider value="page" pageInsets="contained">
      <View testID="project-deployments.restore" style={deploymentSheetStyles.body}>
        <Text style={deploymentSheetStyles.lead}>
          {freshRestore
            ? t(preparation ? 'projects.deployments.settingsSections.restoreExtended.freshReady' : 'projects.deployments.settingsSections.restoreExtended.freshLead')
            : managedRestore
            ? t('projects.deployments.restoreReadyLeadManaged')
            : preparation
            ? savedOnReplace ? t('projects.deployments.restoreReadyLeadOnReplace', { name: props.name })
              : t('projects.deployments.restoreReadyLeadEmpty', {
                  name: props.name,
                })
            // Before an upload there is no backup yet: the sheet asks for one rather than naming "this backup".
            : uploadTarget && !target && !uploaded ? t('projects.deployments.restoreChooseLead', { name: props.name })
            : t('projects.deployments.restoreLead', { name: props.name })}
        </Text>
        {preparation?.earlierCopies?.length ? <Text testID="project-deployments.restore.earlierCopies" style={deploymentSheetStyles.lead}>
          {t('projects.deployments.restoreEarlierRemoved', { count: preparation.earlierCopies.length,
            times: joinList([...preparation.earlierCopies].reverse().map(copy => formatAsOfTime(Date.parse(copy.restoredAt)))) })}
        </Text> : null}
        {preparedExclusions ? <Text>{preparedExclusions}</Text> : null}
        {facts.length > 0 ? <ItemGroup testID="project-deployments.restore.facts" header="none">
          {facts.map((fact) => (
            <Item
              key={fact.key}
              testID={`project-deployments.restore.fact.${fact.key}`}
              title={fact.label}
              subtitle={fact.value}
              subtitleLines={0}
              mode="info"
            />
          ))}
        </ItemGroup> : null}
        {uploadForm}
        {preparation?.snapshotUnavailable ? <Item testID="project-deployments.restore.snapshotUnavailable"
          title={t('projects.deployments.settingsSections.restoreExtended.unavailable')} mode="info" /> : null}
        {preparation?.snapshot && !snapshotStopped ? <Item testID="project-deployments.restore.snapshot"
          title={t('projects.deployments.settingsSections.restoreExtended.snapshot')} disabled={busy}
          rightElement={<Switch value={snapshotSelected} onValueChange={setSnapshotSelected} disabled={busy} />} /> : null}
        {snapshotStopped ? <SurfaceStateCard testID="project-deployments.restore.snapshotStopped" kind="warning" size="details"
          title={t('projects.deployments.settingsSections.restoreExtended.stopped')} reason={t('projects.deployments.settingsSections.restoreExtended.stoppedBody')}
          diagnosticCode={snapshotOutcome?.success && snapshotOutcome.data.kind !== 'confirmed' ? snapshotOutcome.data.code : refusal?.code} /> : null}
        {stepRows}
        {refusal && !snapshotStopped && refusal.code !== 'restore_upload_unavailable' ? (
          // Among the sheet's own rows, like a list that can't be read, so it starts on their edge.
          <ItemGroup header="none"><SurfaceStateCard
            testID="project-deployments.restore.refused"
            size="line"
            kind="error"
            title={
              refusal.stale
                ? t('projects.deployments.restoreCheckAgain')
                : refusal.code === 'backup_required'
                  ? t('projects.deployments.restoreBackupUnusable')
                  : t('projects.deployments.restoreRefused')
            }
            reason={preflightRecovery?.remedy ?? refusalRecovery?.remedy ?? refusalPresentation?.reason ?? undefined}
            action={refusalRecovery?.action}
            diagnosticCode={refusal.code}
            diagnosticDetail={refusal.failure ? refusalPresentation?.technicalDetails
              .map(line => `${line.label}: ${line.value}`).join('\n') : undefined}
          /></ItemGroup>
        ) : null}
        {setChrome ? null : footer}
      </View>
    </ListPresentationProvider>
  );
}

export function showDeploymentRestoreSheet(
  input: DeploymentRestoreSheetInput,
): void {
  const open = (selected?: RestoreTarget) => {
    showDeploymentSheet({
      component: DeploymentRestoreSheet,
      props: { ...input, ...(selected ? { selected, loadChoices: undefined } : {}), reopen: open },
      title: t('projects.deployments.restoreTitle'),
      testID: 'project-deployments.restore.modal',
      closeOnBackdrop: false,
    });
  };
  open();
}
