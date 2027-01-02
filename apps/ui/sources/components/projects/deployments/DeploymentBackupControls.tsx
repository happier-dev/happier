import { readEnvironmentScheduleAuthoring } from '@/components/workflows/triggers/environmentScheduleAuthoring';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { StatusDot } from '@/components/ui/status/StatusDot';
import type { DeploymentEnvironmentReadDetailV1, DeploymentReadSnapshotV1 } from '@happier-dev/deployments';
import { DeploymentBackupConfigurationV1Schema, type DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupVerifyInputV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { readDeploymentBackupManagedTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { deploymentBackupHistoryStatus, type BackupHistoryEntry, type DeploymentBackupFacts } from './useDeploymentBackupFacts';

import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { canRequestActionOperationStop } from '@/components/inbox/actionOperations/actionOperationPresentation';
import { useActionOperationStopControl } from '@/components/inbox/actionOperations/useActionOperationStopControl';
import { randomUUID } from '@/platform/randomUUID';
import { useActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { createDeploymentActions } from './deploymentActions';
import { backupSourceTitle } from './databasePresentation';
import { deploymentBackupTargetOperands, prepareDeploymentBackupConfigurationV1, selectDeploymentBackupConfigureMachineV1, selectDeploymentLocalBackupMachineV1 } from '@happier-dev/deployments';
import type { DeploymentPreviewDataSelectionV1 } from '@happier-dev/protocol/deployments/deploymentPreviewTemplateV1';
import { readDeploymentActionError, useDeploymentChangePress, type DeploymentBackupPress } from './deploymentActionOutcome';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { DeployOutcomeBanner, type DeploymentReviewHandle } from './DeploymentEnvironmentDetail';
import type { DeploymentBackupTestResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { presentSavedSecretReferencePicker } from '@/components/ui/forms/valueRefs/presentSavedSecretReferencePicker';
import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { usePluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { isRecord } from '@happier-dev/protocol/common/records';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { deriveActionInputHints } from '@happier-dev/protocol/actions/schemaInputHints';
import { normalizeInputHintsText } from '@happier-dev/protocol/inputs/inputFields';
import { seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { ActionInputFields, formatActionInputFieldChoice, getValueAtPath } from '@/components/sessions/actions/ActionInputFields';
import { buildSessionActionFieldOptionsResolver } from '@/components/sessions/actions/sessionActionFieldOptions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { ItemGroup, withItemGroupDividers } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { HappyError } from '@/utils/errors/errors';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { Switch } from '@/components/ui/forms/Switch';
import { usePluginLocalizedTextResolver, type PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { DeploymentBackupConfigureInputV1, DeploymentBackupConfigureResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { resolveMachineTargetUnavailableReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { DeploymentBackupReceiverFailureDetailsV1Schema, DeploymentBackupAnotherMachineSetupV1Schema, type DeploymentBackupAnotherMachineSetupV1 } from '@happier-dev/protocol/deployments/deploymentBackupAnotherMachineV1';
import { sourceWord } from './DeploymentCreationDefaultsRows';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { describeAccountWorkflowLibraryRecord } from '@/components/workflows/library/workflowLibraryCollection';
import { ScheduleRows } from '@/components/workflows/triggers/TriggerPopover';
import { buildTriggerDefinition, readDeviceTimeZone, readScheduleWhen, type TriggerWhenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { formatAutomationScheduleLabel } from '@/components/automations/list/automationListFormatting';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { WORKFLOWS_LIBRARY_ROUTE } from '@/components/workflows/workflowsRoutes';
import { SFTP_BACKUP_DESTINATION_REF_V1, isBackupVaultDestinationRefV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { BackupVaultPreviewConsentSchema } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { prepareHostedTermsOptIn } from '@/components/account/auth/ensureHostedTermsOptIn';
import { tLoose } from '@/text';
import { BACKUP_RECEIVER_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { BackupReceiverEndpointV1Schema } from '@happier-dev/protocol/machines/setup/backupReceiverV1';
import { MachineSetupV1Schema } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { useMachineListForServer } from '@/sync/store/hooks';
import type { StoragePathCapacityV1 } from '@happier-dev/protocol/storage/storageV1';
import { SessionMachineField } from '@/components/sessions/new/placement/SessionPlacementChips';
import { MachineSetupRecipeInputs } from '@/components/settings/machines/managed/MachineSetupRecipeInputs';
import { readMachineSetupRecipeInputState, seedMachineSetupRecipeInputDefaults } from '@/components/settings/machines/managed/machineSetupRecipeInputsModel';
import { deploymentActionRefusalRemedy, deploymentBackupCredentialLabel as credentialLabel, formatDeploymentBackupExcludedSchemas, readDeploymentRefusalRecovery } from './deploymentPresentation';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { deploymentBackupKeepFields as KEEP_FIELDS, deploymentBackupKeepLabels as KEEP_LABEL,
  deploymentBackupRetentionDraftFrom as draftFrom, retentionFromDraft,
  type DeploymentBackupKeepField as KeepField } from './deploymentBackupRetention';
import { useBackupPathCapacity, BackupPathCapacityReview } from './DeploymentBackupCapacity';
import { useSavedSecretCatalogName } from '@/components/secrets/useSavedSecretCatalog';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
export { retentionFromDraft } from './deploymentBackupRetention';

const noop = () => {};
/** The press position Back up now records, so its progress is told apart from a check or a prune. */
const BACKUP_RUN_AT = 'backupRun' satisfies DeploymentBackupPress;
const BACKUP_VERIFY_AT = 'backupVerify' satisfies DeploymentBackupPress;
const BACKUP_PRUNE_AT = 'backupPrune' satisfies DeploymentBackupPress;
/** Why some services' data isn't in a backup and what helps, in the recovery owner's words. */
const missingServicesText = (missingServices: readonly string[]) =>
  readDeploymentRefusalRecovery('backup_source_not_running', { missingServices })?.remedy;
type ActionsFactoryForOperations = ReturnType<typeof createDeploymentActions>;
type BackupRunInput = Parameters<ActionsFactoryForOperations['runBackup']>[0];
type BackupOperationActionId = 'deployments.backups.run' | 'deployments.backups.verify' | 'deployments.backups.prune';
type BackupInvocation = Readonly<{ actionId: BackupOperationActionId; machineId: string; requestId: string; lifetime: ServerAccountScopeLifetime }>;

/** A manual backup uses the saved setup and serving target fetched for this press. */
export async function readCurrentDeploymentBackupInput<T>(read: Readonly<{
  refresh: () => Promise<void>;
  getSnapshot: () => DeploymentReadSnapshotV1<T>;
}>, select: (value: T) => BackupRunInput | null): Promise<BackupRunInput> {
  await read.refresh();
  const snapshot = read.getSnapshot();
  if (snapshot.failure) throw new HappyError(snapshot.failure.code, snapshot.failure.retryable, snapshot.failure);
  const input = snapshot.status === 'ready' && snapshot.value ? select(snapshot.value) : null;
  if (!input) throw new HappyError('backup_required', false, { code: 'backup_required' });
  return input;
}

/**
 * One controller for a configured backup's operations. Back up now, a backup's checks and Remove old backups now share
 * one result line and one outcome, and each settles by re-reading the history its list shows.
 */
export function useDeploymentBackupOperations(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1 | null;
  configuration: DeploymentBackupConfigurationV1 | null;
  backupInput?: (Omit<NonNullable<ReturnType<typeof deploymentBackupTargetOperands>>, 'deploymentId'> & Readonly<{ deploymentId?: string }>) | null;
  readCurrentRunInput?: () => Promise<BackupRunInput>;
  actions: ActionsFactoryForOperations | null;
  lifetime: ServerAccountScopeLifetime | null;
  review: DeploymentReviewHandle | null;
  onSettled: () => void;
}>) {
  const { actions, configuration, lifetime } = props;
  const change = useDeploymentChangePress(props.review, props.onSettled);
  const [result, setResult] = React.useState<string | null>(null);
  // What the person's press started on the app's computer, so its own Stop can be offered beside it.
  const [invocation, setInvocation] = React.useState<BackupInvocation | null>(null);
  const invocationFor = (actionId: BackupOperationActionId, machineId: string) => {
    const requestId = randomUUID();
    setInvocation(null);
    return { actionRequestId: requestId,
      onTransportIssued: () => { if (lifetime) setInvocation({ actionId, machineId, requestId, lifetime }); } };
  };
  /** One operation's result line. Stopping it is the person's own answer, so it reads as stopped, not as a refusal. */
  const settle = async (action: 'databaseHistoryBackup' | 'databaseHistoryVerify' | 'databaseHistoryPrune', perform: () => Promise<string>) => {
    setResult(null);
    try { setResult(await perform()); }
    catch (error) {
      const outcome = readDeploymentActionError(error);
      if (outcome.kind !== 'refused' || outcome.code !== 'cancelled') throw error;
      setResult(t('projects.deployments.databaseHistoryCancelled', { action: t(`projects.deployments.${action}`) }));
    }
    return { ok: true as const };
  };
  // The displayed target enables operations; a manual run can refresh it on press.
  const input = props.backupInput !== undefined
    ? props.backupInput
    : (actions && props.detail && configuration ? deploymentBackupTargetOperands(props.detail, configuration) : null);
  const deploymentId = props.detail?.runtimeTargetLink?.activeDeploymentId ?? null;
  const run = actions && input ? () => change.press(() => settle('databaseHistoryBackup', async () => {
    const current = props.readCurrentRunInput ? await props.readCurrentRunInput() : input;
    const capture = await actions.runBackup(current, invocationFor('deployments.backups.run', current.machineId)).catch(error => {
      const outcome = readDeploymentActionError(error);
      if (outcome.kind === 'refused' && outcome.code !== 'cancelled' && outcome.failure?.effectAttempted === true) {
        props.onSettled();
      }
      throw error;
    });
    const missing = capture.missingServices && missingServicesText(capture.missingServices);
    return missing ? joinHappierFacts(t('projects.deployments.databaseHistorySnapshots', { count: capture.manifests.length }), missing)
      : t('projects.deployments.backupCompleted', { count: capture.manifests.length });
  }), BACKUP_RUN_AT) : null;
  // A recorded backup names its run and snapshots, so it is checked without reading the destination's inventory.
  const verify = actions && input ? (entry: BackupHistoryEntry, level: DeploymentBackupVerifyInputV1['level']) => change.press(() => settle('databaseHistoryVerify', async () => {
    // The app's computer admits one backup operation at a time, so the copies are checked in turn.
    for (const snapshotId of entry.snapshotIds) {
      await actions.verifyBackup({ ...input, backupOperationId: entry.operationId, snapshotId, level },
        invocationFor('deployments.backups.verify', input.machineId));
    }
    return t('projects.deployments.backupVerified', { level: level === 'repositoryCheck'
      ? t('projects.deployments.backupRepositoryCheck') : t('projects.deployments.backupManifestReadBack'),
      time: formatAsOfTime(entry.completedAt) });
  }), BACKUP_VERIFY_AT) : null;
  const retention = configuration?.retention.kind === 'keep' ? configuration.retention : null;
  const prune = actions && input && retention ? () => change.press(() => settle('databaseHistoryPrune', async () => {
    const pruned = await actions.pruneBackups({ ...input, retention }, invocationFor('deployments.backups.prune', input.machineId));
    return pruned.forgottenSnapshotIds.length > 0
      ? t('projects.deployments.settingsSections.pruned', { count: pruned.forgottenSnapshotIds.length })
      : t('projects.deployments.settingsSections.prunedNothing');
  }), BACKUP_PRUNE_AT) : null;
  // Back up now shows its own progress in place; a check or a prune running beside it does not borrow it (R16-D7).
  const backingUp = change.running && change.outcomeAt === BACKUP_RUN_AT;
  const pressed: DeploymentBackupPress = change.outcomeAt === BACKUP_VERIFY_AT || change.outcomeAt === BACKUP_PRUNE_AT ? change.outcomeAt : BACKUP_RUN_AT;
  return { change, result, run, verify, prune, backingUp, running: change.running ? invocation : null, pressed, machineId: input?.machineId ?? null,
    configRevision: input?.configRevision ?? null,
    deployed: props.backupInput !== undefined ? props.backupInput !== null : deploymentId !== null };
}

export type DeploymentBackupOperations = ReturnType<typeof useDeploymentBackupOperations>;

/** The running operation's own Stop, as Activity offers it. Mounted only while one runs, and only that operation redraws it. */
export function DeploymentBackupStop({ running, stopTestID }: Readonly<{ running: BackupInvocation; stopTestID: string }>) {
  const operation = useActionOperation(null, running);
  const stop = useActionOperationStopControl(operation);
  if (!operation || !canRequestActionOperationStop(operation.snapshot, operation.observation)) return null;
  const stopping = stop.pending || stop.stopRequested;
  return <SectionActionButton testID={stopTestID} disabled={stopping} onPress={stop.requestStop}
    title={stopping ? t('runs.stop.stoppingLabel') : t('inbox.actionOperations.cancel.stop')} />;
}

/**
 * The Backups section's operations on its title (lab `database/backups`): Restore…, Back up now, then the rare ones in
 * the section's `⋯`. The page names those rare operations; Back up now is the operations owner's.
 */
export function DeploymentBackupSectionActions(props: Readonly<{
  operations: DeploymentBackupOperations;
  onRestore: (() => void) | null;
  more: readonly Readonly<{ id: string; title: string; onPress: () => void }>[];
  testID: string;
}>) {
  const { operations } = props;
  const [open, setOpen] = React.useState(false);
  const items = React.useMemo(() => props.more.map(entry => ({ id: entry.id, title: entry.title,
    testID: `${props.testID}.more.${entry.id}` })), [props.more, props.testID]);
  return (
    <View style={styles.sectionActions}>
      {props.onRestore ? <SectionActionButton testID={`${props.testID}.restore`} icon="clock-counter-clockwise"
        title={t('projects.deployments.restoreAction')} onPress={props.onRestore} /> : null}
      {/* Stop comes before the pressed button, which keeps its place under the pointer. */}
      {operations.backingUp && operations.running ? <DeploymentBackupStop running={operations.running} stopTestID={`${props.testID}.stop`} /> : null}
      {/* While it runs, the button says so in words rather than turning into a bare spinner (R17-D9). */}
      {operations.run ? <SectionActionButton testID={`${props.testID}.run`}
        title={operations.backingUp ? t('projects.deployments.checksBackingUp') : t('projects.deployments.backupRun')}
        disabled={operations.change.running} onPress={operations.run} /> : null}
      {items.length > 0 ? (
        <DropdownMenu open={open} onOpenChange={setOpen} items={items} matchTriggerWidth={false} placement="bottom"
          popoverAccessibilityLabel={t('projects.deployments.dataBackups')}
          onSelect={(itemId) => props.more.find(entry => entry.id === itemId)?.onPress()}
          trigger={({ toggle }) => (
            <IconButton testID={`${props.testID}.more`} iconName="dots-three" variant="plain"
              accessibilityLabel={t('common.more')} onPress={toggle} />
          )} />
      ) : null}
    </View>
  );
}

/**
 * The one list of backups: each recorded run once, newest first, with its outcome, what it saved and how long it took;
 * a run's checks sit in its `⋯`, and a failed run says so in its own row. The facts owner reads the history.
 */
export function DeploymentBackupControls(props: Readonly<{
  operations: DeploymentBackupOperations;
  facts: DeploymentBackupFacts | null;
  machineName: (machineId: string) => string;
  testID: string;
  onRebindManagedDatabase?: () => void;
  /** Where the saved setup is on this same page: a failure that needs it opens its sheet instead of leading here again. */
  setup?: Readonly<{ props: DeploymentBackupSetupProps; configuration: DeploymentBackupConfigurationV1 }> | null;
}>) {
  const { operations, facts } = props;
  const environment = props.setup?.props.detail.environment;
  const projection = usePluginUiProjectionCurrentness({ serverId: environment?.serverId ?? null,
    machineId: environment?.controllerMachineId ?? null, sections: BACKUP_DESTINATION_SECTIONS });
  const { open: openSetup, change: setupChange } = useDeploymentBackupSetupOpener(props.setup?.props ?? null, projection, props.setup?.configuration);
  if (!operations.deployed) return <Item title={t('projects.deployments.backupNeedsDeployment')} mode="info" />;
  const ready = facts?.status === 'ready' ? facts : null;
  const historyStatus = deploymentBackupHistoryStatus(facts);
  const history = ready?.history;
  const readerEntries = history && 'audience' in history ? history.history.entries : null;
  const backups = (ready?.entries ?? []).filter(entry => entry.action === 'backup')
    .sort((a, b) => b.completedAt - a.completedAt);
  const { banner } = operations.change;
  const controller = openSetup && banner.openRecovery ? { ...banner,
    openRecovery: (...at: Parameters<NonNullable<typeof banner.openRecovery>>) => at[0] === 'backupSetup' ? openSetup() : banner.openRecovery?.(...at) } : banner;
  // A stopped backup keeps a row of its own; once that row shows, the same words above it say nothing more.
  const result = backups[0]?.state === 'cancelled'
    && operations.result === t('projects.deployments.databaseHistoryCancelled', { action: t('projects.deployments.databaseHistoryBackup') })
    ? null : operations.result;
  const elsewhereRecovery = ready?.backupsElsewhere ? readDeploymentRefusalRecovery('backup_destination_changed') : null;
  // The rows part by the section's own row rule even though this component, not the section, lists them.
  return withItemGroupDividers(
    <>
      {result ? <Item testID={`${props.testID}.result`} title={result} titleLines={0} mode="info" /> : null}
      {operations.change.outcome ? <DeployOutcomeBanner controller={controller}
        machine={operations.machineId ? props.machineName(operations.machineId) : null} copy={operations.pressed}
        onRebindManagedDatabase={operations.change.outcomeAt === BACKUP_RUN_AT ? props.onRebindManagedDatabase : undefined} /> : null}
      {setupChange.outcome ? <DeployOutcomeBanner controller={setupChange.banner}
        machine={operations.machineId ? props.machineName(operations.machineId) : null} copy="setting" /> : null}
      {historyStatus === 'unconfigured' || historyStatus === 'unavailable' ? (
        <SurfaceStateCard testID={`${props.testID}.history.unavailable`} size="line" kind="unavailable" title={t('projects.deployments.databaseHistoryUnavailable')} />
      ) : !ready ? (
        <SurfaceStateCard testID={`${props.testID}.history.loading`} size="line" kind="loading" title={t('common.loading')} />
      ) : (readerEntries?.length ?? backups.length) === 0 ? (
        <SurfaceStateCard testID={`${props.testID}.history.empty`} size="line" kind="empty"
          title={t(ready.backupsElsewhere ? 'projects.deployments.databaseBackupsLeftBehind' : 'projects.deployments.databaseHistoryEmpty')}
          action={elsewhereRecovery && controller.openRecovery ? { label: elsewhereRecovery.nextAction.label,
            onPress: () => controller.openRecovery?.('backupSetup') } : undefined} />
      ) : readerEntries ? readerEntries.map((entry, index) => {
        const action = t(entry.action === 'backup' ? 'projects.deployments.databaseHistoryBackup'
          : entry.action === 'verify' ? 'projects.deployments.databaseHistoryVerify' : 'projects.deployments.databaseHistoryPrune');
        return <Item key={`${entry.completedAt}:${entry.action}:${index}`} testID={`${props.testID}.history.reader.${index}`}
          title={formatAsOfTime(entry.completedAt)} subtitle={entry.state === 'succeeded' ? action
            : t('projects.deployments.databaseHistoryFailed', { action })}
          detail={entry.state === 'succeeded' ? t('common.done') : undefined} mode="info" />;
      }) : backups.map((entry, index) => (
        <BackupRow key={entry.operationId} entry={entry} operations={operations} latest={index === 0}
          verified={ready?.verifiedOperationIds.has(entry.operationId) === true}
          testID={`${props.testID}.history.${entry.operationId}`} />
      ))}
    </>,
  );
}

function BackupRow(props: Readonly<{ entry: BackupHistoryEntry; operations: DeploymentBackupOperations; latest: boolean; verified: boolean; testID: string }>) {
  const { entry, operations } = props;
  const [open, setOpen] = React.useState(false);
  const backup = t('projects.deployments.databaseHistoryBackup');
  // A backup made for an earlier place or other data stays listed as a fact; a check is offered for the saved setup's own.
  const checks = entry.state === 'succeeded' && entry.snapshotIds.length > 0 && operations.verify
    && entry.configRevision === operations.configRevision ? [
    { id: 'manifestReadBack', title: t('projects.deployments.backupManifestReadBack'), testID: `${props.testID}.manifestReadBack` },
    { id: 'repositoryCheck', title: t('projects.deployments.backupRepositoryCheck'), testID: `${props.testID}.repositoryCheck` },
  ] : null;
  const verify = operations.verify;
  // Only the newest run says why it failed: that is what stands now, also for the older backups under it.
  const reason = props.latest && entry.state === 'failed' && entry.code
    ? readDeploymentRefusalRecovery(entry.code, { missingServices: entry.missingServices })?.remedy : undefined;
  const missing = entry.state !== 'succeeded' || !entry.missingServices ? undefined
    : props.latest ? missingServicesText(entry.missingServices)
      : `${t('projects.deployments.notBackedUp')}: ${entry.missingServices.join(', ')}`;
  const { theme } = useUnistyles();
  const excludedSchemas = formatDeploymentBackupExcludedSchemas(
    'excludedPostgresSchemas' in entry ? entry.excludedPostgresSchemas : undefined);
  return (
    <Item
      testID={props.testID}
      // A run's rows share their section with the saved setup: a leading glyph would indent every row of it (R16-D7).
      // A failure speaks with the section's own dot beside its words; a kept backup says nothing extra.
      subtitleLeading={entry.state === 'failed'
        ? <StatusDot size={6} color={theme.colors.state.danger.foreground} />
        : missing ? <StatusDot size={6} color={theme.colors.state.warning.foreground} /> : undefined}
      title={formatAsOfTime(entry.completedAt)}
      subtitle={entry.state === 'failed' ? reason ?? t('projects.deployments.databaseHistoryFailed', { action: backup })
        : entry.state === 'cancelled' ? t('projects.deployments.databaseHistoryCancelled', { action: backup })
        : [t('projects.deployments.databaseHistorySnapshots', { count: entry.snapshotIds.length }),
          ...(props.verified ? [t('projects.deployments.databaseBackupVerified')] : []),
          // With nothing newer, this says why "Last good backup" is empty beside a finished run.
          ...(props.latest && operations.configRevision !== null && entry.configRevision !== operations.configRevision
            ? [t('projects.deployments.databaseHistoryEarlierSettings')] : []),
          ...(excludedSchemas ? [excludedSchemas] : []), ...(missing ? [missing] : [])].join(' · ')}
      subtitleLines={excludedSchemas || reason || missing ? 0 : undefined}
      detail={formatElapsedDuration(entry.completedAt - entry.startedAt)}
      mode="info"
      rightElement={checks && verify ? (
        <DropdownMenu open={open} onOpenChange={setOpen} items={checks} matchTriggerWidth={false} placement="bottom"
          popoverAccessibilityLabel={formatAsOfTime(entry.completedAt)}
          onSelect={(itemId) => { void verify(entry, itemId === 'repositoryCheck' ? 'repositoryCheck' : 'manifestReadBack'); }}
          trigger={({ toggle }) => (
            <IconButton testID={`${props.testID}.more`} iconName="dots-three" variant="plain"
              accessibilityLabel={t('common.more')} disabled={operations.change.running} onPress={toggle} />
          )} />
      ) : undefined}
    />
  );
}

type Retention = DeploymentBackupConfigurationV1['retention'];

export { useDeploymentBackupFacts, deploymentBackupAttention, deploymentBackupsMadeEarlier, type DeploymentBackupFacts } from './useDeploymentBackupFacts';
type ActionsFactory = ReturnType<typeof createDeploymentActions>;

function testOutcome(result: DeploymentBackupTestResultV1): Readonly<{ ok: boolean; line: string }> {
  if (result.kind === 'reachable') return { ok: true, line: t('projects.deployments.settingsSections.destinationReachable') };
  switch (result.reason) {
    case 'repository_missing': return { ok: false, line: t('projects.deployments.settingsSections.destinationRepositoryMissing') };
    case 'native_failed': return { ok: false, line: t('projects.deployments.settingsSections.destinationNativeFailed') };
    case 'repository_locked': return { ok: false, line: t('projects.deployments.settingsSections.destinationLocked') };
    case 'repository_password_incorrect': return { ok: false, line: t('projects.deployments.settingsSections.destinationPasswordIncorrect') };
    default: return { ok: false, line: t('projects.deployments.settingsSections.destinationRetry') };
  }
}

/**
 * Settings › Backups destination and its explicit repository probe. Test writes and reads back a temporary
 * object through `deployments.backups.test`; a failure names what to check. Change opens the setup sheet on what is saved.
 */
export function DeploymentBackupDestinationRow(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  configuration: DeploymentBackupConfigurationV1;
  /** Absent where this viewer cannot run backup Actions. */
  actions: ActionsFactory | null;
  lifetime?: ServerAccountScopeLifetime;
  testID: string;
  machineName?: (id: string) => string;
  onOpenRecovery?: DeploymentReviewHandle['openRecovery'];
  /** Absent where this viewer cannot change settings. */
  setup?: DeploymentBackupSetupProps | null;
}>) {
  const { theme } = useUnistyles();
  const target = deploymentBackupTargetOperands(props.detail, props.configuration);
  const [tested, setTested] = React.useState<Readonly<{ ok: boolean; line: string; registryLabel?: string }> | null>(null);
  const [running, setRunning] = React.useState(false);
  const projection = usePluginUiProjectionCurrentness({ serverId: props.detail.environment.serverId,
    machineId: props.detail.environment.controllerMachineId, sections: BACKUP_DESTINATION_SECTIONS });
  const localize = usePluginLocalizedTextResolver({ projection: projection.pluginUiProjection });
  const { open: openChange, change } = useDeploymentBackupSetupOpener(props.setup ?? null, projection, props.configuration);
  const destination = projection.pluginUiProjection?.backupDestinationsById[
    buildQualifiedPluginContributionKey(props.configuration.destinationRef)];
  const pathCapacity = useBackupPathCapacity(props.detail.environment.serverId,
    destination?.definition.locality === 'local'
      ? selectDeploymentLocalBackupMachineV1(props.detail, props.configuration.sources)?.machineId : undefined,
    props.configuration.config.path, props.lifetime, true);
  const inputHints = React.useMemo(() => destination
    ? readDestinationInputHints(destination, localize) : null, [destination, localize]);
  const fields = React.useMemo(() => inputHints
    ? resolveEffectiveInputFields({ inputHints }, props.configuration.config) : [], [inputHints, props.configuration.config]);
  // The saved destination reads as its values on one line (lab d7: "acme-backups · happier-api/"), not as a
  // disabled form; Change edits it in the setup sheet.
  const where = fields.flatMap((field) => {
    if (field.visible === false) return [];
    const value = getValueAtPath(props.configuration.config, field.path);
    const choice = formatActionInputFieldChoice(field, value, destinationFieldOptions);
    if (choice) return [choice];
    return typeof value === 'string' && value.trim() ? [value] : typeof value === 'number' ? [String(value)] : [];
  });
  const { actions } = props;
  const test = async () => {
    if (!actions || !target || running) return;
    setRunning(true);
    try { setTested(testOutcome(await actions.testBackupDestination(target))); }
    catch (error) {
      const outcome = readDeploymentActionError(error);
      const failure = outcome.kind === 'refused' ? presentActionFailureOutcome(outcome.failure
        ?? { errorCode: outcome.code, error: outcome.code }, 'deployment') : null;
      const machineId = target.machineId;
      const recovery = outcome.kind === 'refused' ? readDeploymentRefusalRecovery(outcome.code, outcome.failure?.details, undefined, undefined,
        { failureCause: outcome.failure?.failureCause, machine: machineId ? props.machineName?.(machineId) : undefined }) : null;
      if (recovery?.nextAction.destination === 'registryCredentials') {
        setTested({ ok: false, line: recovery.remedy, registryLabel: recovery.nextAction.label });
      } else setTested({ ok: false, line: failure?.reason ?? t('projects.deployments.settingsSections.destinationRetry') });
    }
    finally { setRunning(false); }
  };
  return (
    <><Item
      testID={`${props.testID}.destination`}
      // The row names the destination; when its plugin can't be read here it still says what the row is.
      title={destination ? localize(destination.pluginId, destination.definition.title) : t('projects.deployments.backupDestination')}
      subtitle={destination ? [...where, tested?.line].filter(Boolean).join(' · ') || undefined : tested?.line ?? t('common.unavailable')}
      subtitleLeading={tested && !tested.ok
        ? <StatusDot size={6} color={theme.colors.state.danger.foreground} /> : undefined}
      mode="info"
      rightElement={(actions && target) || props.setup ? (
        <View style={styles.checks}>
          {actions && target ? <SectionActionButton testID={`${props.testID}.destination.test`}
            title={t('projects.deployments.settingsSections.destinationTest')} disabled={running} onPress={test} /> : null}
          {props.setup ? <SectionActionButton testID={`${props.testID}.destination.change`}
            title={t('projects.deployments.settingsSections.destinationChange')} disabled={change.running || !openChange} onPress={openChange ?? noop} /> : null}
        </View>
      ) : undefined}
    />
    {change.outcome ? <DeployOutcomeBanner controller={change.banner}
      machine={props.detail.environment.controllerMachineId ? props.machineName?.(props.detail.environment.controllerMachineId) ?? null : null}
      copy="setting" /> : null}
    {tested?.registryLabel && props.onOpenRecovery ? <Item testID={`${props.testID}.destination.recovery`}
      title={tested.registryLabel} onPress={() => props.onOpenRecovery?.('registryCredentials')} /> : null}
    {/* Free space belongs to a destination it can name; an unreadable destination has said Unavailable once. */}
    {destination && keepsOnDisk(destination) ? <BackupPathCapacityReview capacity={pathCapacity.capacity}
      machine={pathCapacity.machineName} testID={`${props.testID}.destination`} /> : null}
    {destination?.definition.locality === 'local' ? <Item testID={`${props.testID}.destination.localWarning`}
      mode="info" title={t('projects.deployments.settingsSections.setupLocalWarning')}
      // "Keep everything never deletes backups" is true only while nothing is pruned.
      subtitle={props.configuration.retention.kind === 'keepEverything' ? t('projects.deployments.settingsSections.setupLocalGrowth') : undefined} /> : null}</>
  );
}

/**
 * Remove old backups now: runs `deployments.backups.prune` with the saved keep counts, the Action an agent calls. The
 * Database page offers it with its other backup operations; Settings offers it only where no Database page exists.
 */
export function DeploymentBackupPruneRow(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  configuration: DeploymentBackupConfigurationV1;
  actions: ActionsFactory | null;
  lifetime: ServerAccountScopeLifetime | null;
  review: DeploymentReviewHandle | null;
  machineName: (machineId: string) => string;
  testID: string;
}>) {
  // The same operations owner the Database page's ⋯ uses, so prune submits one complete admitted input.
  const operations = useDeploymentBackupOperations({ detail: props.detail, configuration: props.configuration,
    actions: props.actions, lifetime: props.lifetime, review: props.review, onSettled: noop });
  const { change: prune, result: pruned, prune: removeOld, machineId } = operations;
  if (!removeOld || !machineId) return null;
  return (
    <>
      <Item
        testID={`${props.testID}.prune`}
        title={t('projects.deployments.settingsSections.pruneTitle')}
        subtitle={pruned ?? t('projects.deployments.settingsSections.pruneDescription')}
        mode="info"
        rightElement={
          <View style={styles.checks}>
            {operations.running ? <DeploymentBackupStop running={operations.running} stopTestID={`${props.testID}.prune.stop`} /> : null}
            <SectionActionButton testID={`${props.testID}.prune.run`}
              title={t('projects.deployments.settingsSections.pruneAction')} disabled={prune.running} onPress={removeOld} />
          </View>
        }
      />
      {prune.outcome && props.review ? <DeployOutcomeBanner controller={prune.banner}
        machine={props.machineName(machineId)} copy={operations.pressed} /> : null}
    </>
  );
}

/**
 * Settings › Backups keep counts (lab `database/keep`). Change edits the counts in place and Save writes them through
 * `deployments.backups.configure`, the Action an agent calls.
 */
export function DeploymentBackupRetentionRows(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  configuration: DeploymentBackupConfigurationV1;
  label: string;
  /** Saves new counts; absent where this viewer cannot change settings. */
  onSave: ((retention: Retention) => Promise<boolean>) | null;
  actions: ActionsFactory | null;
  lifetime: ServerAccountScopeLifetime | null;
  review: DeploymentReviewHandle | null;
  machineName: (machineId: string) => string;
  /** Remove old backups now, where no Database page owns it (owner 2026-11-17). */
  prune: boolean;
  testID: string;
}>) {
  const { configuration, onSave } = props;
  const [draft, setDraft] = React.useState<Record<KeepField, string> | null>(null);
  const [saving, setSaving] = React.useState(false);
  const next = draft ? retentionFromDraft(draft) : null;
  const save = async () => {
    if (!onSave || !next || saving) return;
    setSaving(true);
    const settled = await onSave(next);
    setSaving(false);
    if (settled) setDraft(null);
  };
  return (
    <>
      <Item
        testID={`${props.testID}.retention`}
        title={t('projects.deployments.settingsSections.keepTitle')}
        subtitle={!draft ? props.label : next
          ? t('projects.deployments.settingsSections.keepDescription')
          : t('projects.deployments.settingsSections.keepInvalid')}
        mode="info"
        rightElement={!onSave ? undefined : draft ? (
          <View style={styles.checks}>
            <SectionActionButton testID={`${props.testID}.retention.cancel`}
              title={t('projects.deployments.settingsSections.keepCancel')} disabled={saving} onPress={() => setDraft(null)} />
            <SectionActionButton testID={`${props.testID}.retention.save`}
              title={t('projects.deployments.settingsSections.keepSave')} disabled={saving || !next} onPress={save} />
          </View>
        ) : (
          <SectionActionButton testID={`${props.testID}.retention.change`}
            title={t('projects.deployments.settingsSections.keepChange')}
            onPress={() => setDraft(draftFrom(configuration.retention))} />
        )}
      />
      {draft ? KEEP_FIELDS.map((field) => (
        <FieldValueItem
          key={field}
          testID={`${props.testID}.retention.${field}`}
          fieldTestID={`${props.testID}.retention.${field}.input`}
          title={t(`projects.deployments.settingsSections.${KEEP_LABEL[field]}`)}
          kind="integer"
          allowEmpty
          placeholder="0"
          value={draft[field]}
          stepper={{ min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 }}
          compactStepper
          disabled={saving}
          onDraftChange={(text) => setDraft((current) => current ? { ...current, [field]: text } : current)}
          onCommit={(text) => {
            setDraft((current) => current ? { ...current, [field]: text } : current);
            return text;
          }}
        />
      )) : null}
      {props.prune && !draft ? <DeploymentBackupPruneRow detail={props.detail} configuration={configuration}
        actions={props.actions} lifetime={props.lifetime} review={props.review} machineName={props.machineName} testID={props.testID} /> : null}
    </>
  );
}

type CredentialRole = DeploymentBackupConfigurationV1['credentialBindings'][number]['role'];
/** A search seed for the Store, not an identity: it only finds the plugins that add backup storage. */
const STORE_BACKUP_QUERY = 'backup';
const BACKUP_DESTINATION_SECTIONS = Object.freeze(['familiesById.backupDestinations']);
const BACKUP_RECEIVER_SECTIONS = Object.freeze(['familiesById.machineRecipes']);
const BACKUP_RECEIVER_SUPPLIED_INPUTS = Object.freeze(['senderPublicKey']);
const BACKUP_RECEIVER_REQUIRED_INPUTS = Object.freeze(['endpoint']);
/** What a newly chosen receiver starts from, before its recipe's own defaults: SSH's usual port. */
const BACKUP_RECEIVER_START: DeploymentBackupAnotherMachineSetupV1['receiverInputs'] = Object.freeze({ endpoint: { port: 22 } });
const destinationFieldOptions = buildSessionActionFieldOptionsResolver({});

type BackupDestination = NonNullable<NonNullable<ReturnType<typeof usePluginUiProjectionCurrentness>['pluginUiProjection']>['backupDestinationsById']>[string];
/** Free space belongs to a disk (a Machine folder, an SFTP host); an object-storage bucket has none to read. */
const keepsOnDisk = (destination: BackupDestination) => destination.definition.resticTransport !== 's3';
/** The destination's fields as its form: the plugin's own words where it declares them, the schema's names for the rest. */
function readDestinationInputHints({ pluginId, definition }: BackupDestination, localize: PluginLocalizedTextResolver) {
  return deriveActionInputHints(definition.configSchema, definition.fieldHints
    && normalizeInputHintsText(definition.fieldHints, text => localize(pluginId, text)));
}

type BackupConfigurePreparation = Exclude<DeploymentBackupConfigureInputV1, { intent: 'markNotNeeded' | 'rekeyAndSave' }>;
type BackupConfigureDraft = Omit<BackupConfigurePreparation, 'serverId' | 'environmentId' | 'expectedRevision'>;
type BackupDefaults = Awaited<ReturnType<ActionsFactory['prepareConfigurationDefaults']>>;
type BackupSchedule = NonNullable<BackupDefaults['values']['backupSchedule']>;

/**
 * The destination the setup sheet opens on: the one the defaults name (last used), else this Machine's own disk
 * (it needs nothing set up first), else the first offered. Never simply the first plugin's, a provider the person
 * may not use (PAGE-ACCEPT-176 D20).
 */
export function preferredBackupDestination<T extends Readonly<{ pluginId: string; definition: Readonly<{ id: string; locality?: string }> }>>(
  destinations: readonly T[], chosen: Readonly<{ pluginId: string; localId: string }> | null | undefined,
): T {
  return (chosen ? destinations.find(entry => entry.pluginId === chosen.pluginId && entry.definition.id === chosen.localId) : undefined)
    ?? destinations.find(entry => entry.definition.locality === 'local') ?? destinations[0]!;
}

export type DeploymentBackupSetupProps = Readonly<{
  detail: DeploymentEnvironmentReadDetailV1; serverId: string; review: DeploymentReviewHandle;
  actions: Pick<ActionsFactory, 'configureBackup' | 'prepareConfigurationDefaults' | 'addBackupSchedule'>;
  lifetime: ServerAccountScopeLifetime; onChanged: () => void; onConfigured?: (revision: number) => void;
  machineName: (machineId: string) => string; onAddDatabase?: (() => void) | null; testID: string;
}>;
type BackupDestinationProjection = ReturnType<typeof usePluginUiProjectionCurrentness>;

/** The revision a Save left behind when it stored the place but not its credentials; saving again continues from it. */
function readSavedBackupPlaceRevision(error: unknown, environmentId: string): number | null {
  const outcome = readDeploymentActionError(error);
  const details = outcome.kind === 'refused' ? outcome.failure?.details : undefined;
  return isRecord(details) && details.environmentId === environmentId && 'backupBindings' in details
    && typeof details.revision === 'number' ? details.revision : null;
}

/**
 * The one way into the setup sheet: first setup opens it on the captured defaults, Change on the saved configuration.
 * `open` is null while the sheet can't open: no permission, no controller Machine or no readable destinations.
 */
function useDeploymentBackupSetupOpener(props: DeploymentBackupSetupProps | null, projection: BackupDestinationProjection,
  current?: DeploymentBackupConfigurationV1, add?: readonly string[], addVolumeSourceIds?: readonly string[]) {
  const environment = props?.detail.environment;
  const controllerMachineId = environment?.controllerMachineId;
  const mounted = React.useRef(true);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const currentEnvironment = React.useRef(environment?.id);
  currentEnvironment.current = environment?.id;
  const destinations = React.useMemo(() => Object.values(projection.pluginUiProjection?.backupDestinationsById ?? {}),
    [projection.pluginUiProjection?.backupDestinationsById]);
  const change = useDeploymentChangePress(props?.review ?? null, noop);
  const open = React.useMemo(() => !props || !environment || !controllerMachineId || !projection.interactionEnabled || !destinations.length
    ? null : () => {
    const id = `${props.testID}.setup`;
    void change.press(async () => {
      const defaults = await props.actions.prepareConfigurationDefaults(environment, 'backups');
      if (!mounted.current || currentEnvironment.current !== environment.id || !props.lifetime.isCurrent()) return { ok: false, error: 'action_account_scope_changed' };
      const destination = preferredBackupDestination(destinations, current?.destinationRef ?? defaults.values.backupDestination);
      let { revision } = environment;
      showDeploymentSheet({ component: DeploymentBackupSetupSheet,
        props: { detail: props.detail, destinations, destination, defaults, ...(current ? { current } : {}), ...(add ? { add } : {}),
          ...(addVolumeSourceIds ? { addVolumeSourceIds } : {}),
          sourceChoices: defaults.backupSourceChoices ?? [], projection: projection.pluginUiProjection,
          lifetime: props.lifetime, testID: id, review: props.review,
          configure: async (draft: BackupConfigureDraft) => {
            try { return await props.actions.configureBackup({ id: environment.id, revision }, draft); } catch (error) {
              revision = readSavedBackupPlaceRevision(error, environment.id) ?? revision;
              throw error;
            }
          },
          onSchedule: async (schedule: BackupSchedule) => {
            await props.actions.addBackupSchedule({ environment, controllerMachineId, schedule });
          },
          onChanged: props.onChanged, onConfigured: props.onConfigured, machine: props.machineName(controllerMachineId),
          machineName: props.machineName },
        // The sheet keeps its height while fields fill and rows below it change (R14-D6).
        title: t('projects.deployments.settingsSections.setupSheetTitle'), testID: `${id}.modal`, scrollHost: 'body' });
      return { ok: true };
    });
  }, [add, addVolumeSourceIds, change.press, controllerMachineId, current, destinations, environment, projection.interactionEnabled, projection.pluginUiProjection, props]);
  return { open, change, destinations };
}

/** Data the saved backups leave out, said once with the way in: the same sheet, with that data already chosen. */
export function DeploymentBackupMissingDataRow(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  configuration: DeploymentBackupConfigurationV1;
  title: string; subtitle?: string;
  /** The databases the sheet opens with. */
  add: readonly string[];
  addVolumeSourceIds?: readonly string[];
  /** Absent where this viewer cannot change settings. */
  setup: DeploymentBackupSetupProps | null;
  testID: string;
}>) {
  const { controllerMachineId, serverId } = props.detail.environment;
  const projection = usePluginUiProjectionCurrentness({ serverId, machineId: controllerMachineId, sections: BACKUP_DESTINATION_SECTIONS });
  const { open, change } = useDeploymentBackupSetupOpener(props.setup, projection, props.configuration, props.add, props.addVolumeSourceIds);
  return <>
    <Item testID={props.testID} title={props.title} subtitle={props.subtitle} subtitleLines={0} mode="info"
      rightElement={props.setup ? <SectionActionButton testID={`${props.testID}.add`} title={t('projects.deployments.databaseAddToBackups')}
        disabled={change.running || !open} onPress={open ?? noop} /> : undefined} />
    {change.outcome ? <DeployOutcomeBanner controller={change.banner}
      machine={controllerMachineId && props.setup ? props.setup.machineName(controllerMachineId) : null} copy="setting" /> : null}
  </>;
}

/** Offers setup where no backup is configured, or says what it still needs. */
export function DeploymentBackupSetup(props: DeploymentBackupSetupProps) {
  const router = useRouter();
  const route = useLocalSearchParams<{ deploymentEnvironment?: string; deploymentSetup?: string }>();
  const { controllerMachineId } = props.detail.environment;
  const projection = usePluginUiProjectionCurrentness({ serverId: props.serverId,
    machineId: controllerMachineId, sections: BACKUP_DESTINATION_SECTIONS });
  const { open, change, destinations } = useDeploymentBackupSetupOpener(props, projection);
  const id = `${props.testID}.setup`;
  const openedFromReadiness = React.useRef<string | null>(null);
  React.useEffect(() => {
    const environmentId = props.detail.environment.id;
    if (route.deploymentEnvironment !== environmentId || route.deploymentSetup !== 'backups') {
      openedFromReadiness.current = null;
      return;
    }
    if (!open || openedFromReadiness.current === environmentId) return;
    openedFromReadiness.current = environmentId;
    open();
  }, [route.deploymentEnvironment, route.deploymentSetup, props.detail.environment.id, open]);
  // Skipping is offered only where the definition declares no database (PAGE-ACCEPT-176 D14). It is the person's choice,
  // not a claim: a Compose file's volumes are data the sheet can still back up (R14-D6).
  const declaresData = (props.detail.content?.template?.data?.length ?? 0) > 0;
  const finish = (content: React.ReactNode) => <>{content}
    {declaresData || !controllerMachineId ? null : <Item title={t('projects.deployments.backupSkipOffer')} mode="info" rightElement={
      <SectionActionButton testID={`${id}.notNeeded`} title={t('projects.deployments.backupNotNeededAction')}
        disabled={change.running} onPress={() => change.press(async () => {
          const result = await props.actions.configureBackup(props.detail.environment, { intent: 'markNotNeeded' });
          if (result.kind === 'notNeeded') props.onChanged();
          return { ok: true };
        })} />} />}
    {change.outcome ? <DeployOutcomeBanner controller={change.banner}
      machine={controllerMachineId ? props.machineName(controllerMachineId) : null} copy="setting" /> : null}</>;
  if (projection.phase === 'establishing') return finish(<SurfaceStateCard testID={id} size="line" kind="loading" title={t('common.loading')} />);
  if (!destinations.length && projection.phase !== 'current') return finish(<Item testID={id}
    title={t('projects.deployments.settingsSections.setupTitle')}
    // Why setup can't start: the storage options didn't read, not past runs (R2-D17).
    subtitle={t('projects.deployments.settingsSections.setupDestinationsUnavailable')} mode="info" />);
  if (!destinations.length) {
    const openStore = () => router.push(buildPluginsHomeRoute('app', { view: 'search', query: STORE_BACKUP_QUERY }));
    return finish(<Item testID={id} title={t('projects.deployments.settingsSections.setupTitle')}
      subtitle={t('projects.deployments.settingsSections.setupNoDestination')} onPress={openStore}
      rightElement={<SectionActionButton testID={`${id}.store`} title={t('projects.deployments.settingsSections.setupOpenStore')} onPress={openStore} />} />);
  }
  return finish(<Item testID={id} title={t('projects.deployments.settingsSections.setupTitle')}
    subtitle={t('projects.deployments.settingsSections.setupBody')} onPress={open ?? undefined}
    rightElement={<SectionActionButton testID={`${id}.start`} title={t('projects.deployments.settingsSections.setupStart')}
      icon="plus" disabled={change.running || !open} onPress={open ?? noop} />} />);
}

type PreviewDestinationIntent = NonNullable<Extract<DeploymentPreviewDataSelectionV1, { kind: 'template' }>['destinationBackup']>;
type BackupSetupCommonProps = Readonly<{
  detail: DeploymentEnvironmentReadDetailV1; destination: BackupDestination;
  destinations?: readonly BackupDestination[]; sourceChoices: readonly DeploymentBackupConfigurationV1['sources'][number][];
  defaults?: BackupDefaults; projection?: PluginUiProjectionModel | null; lifetime?: ServerAccountScopeLifetime;
  machine: string; testID: string;
}>;
type BackupSetupMode = Readonly<{
  mode?: 'configure'; review: DeploymentReviewHandle;
  configure: (draft: BackupConfigureDraft) => Promise<DeploymentBackupConfigureResultV1>;
  /** The saved configuration being changed; absent on first setup. */
  current?: DeploymentBackupConfigurationV1;
  /** Services whose data the change is about: the sheet opens with their sources chosen beside the saved ones. */
  add?: readonly string[];
  addVolumeSourceIds?: readonly string[];
  /** After the first Save: the schedule to add. One that exists uses what is saved now by itself. */
  onSchedule?: (schedule: BackupSchedule) => Promise<void>;
  onChanged: () => void;
  onConfigured?: (revision: number) => void;
  /** Names the Machine that runs this setup, which the chosen sources decide. */
  machineName?: (machineId: string) => string;
}> | Readonly<{ mode: 'intent'; initialIntent?: PreviewDestinationIntent; onIntent: (intent: PreviewDestinationIntent) => void }>;

/** One descriptor-driven draft: Configure applies it; preview authoring only returns intent. */
export function DeploymentBackupSetupSheet(props: BackupSetupCommonProps & BackupSetupMode & CustomModalInjectedProps) {
  const { onClose, setChrome } = props;
  const id = props.testID;
  const localize = usePluginLocalizedTextResolver({ projection: props.projection ?? null });
  const destinations = props.destinations ?? [props.destination];
  const intent = props.mode === 'intent' ? props : null;
  const configure = props.mode === 'intent' ? null : props.configure;
  const onChanged = props.mode === 'intent' ? noop : props.onChanged;
  const onConfigured = props.mode === 'intent' ? undefined : props.onConfigured;
  const onSchedule = props.mode === 'intent' ? undefined : props.onSchedule;
  const current = props.mode === 'intent' ? undefined : props.current;
  const saved = intent?.initialIntent?.configuration ?? current;
  const preferred = saved?.destinationRef ?? props.defaults?.values.backupDestination;
  const [destinationId, setDestinationId] = React.useState(() => destinations.find(entry => preferred
    && entry.pluginId === preferred.pluginId && entry.definition.id === preferred.localId)?.id ?? props.destination.id);
  const receiverDestination = destinations.find(entry => entry.pluginId === SFTP_BACKUP_DESTINATION_REF_V1.pluginId
    && entry.definition.id === SFTP_BACKUP_DESTINATION_REF_V1.localId);
  const anotherMachine = !intent && destinationId === 'anotherMachine' && receiverDestination !== undefined;
  const destination = anotherMachine ? receiverDestination : destinations.find(entry => entry.id === destinationId) ?? props.destination;
  const inputHints = React.useMemo(() => readDestinationInputHints(destination, localize), [destination, localize]);
  const isSaved = (entry: BackupDestination) => saved?.destinationRef.pluginId === entry.pluginId
    && saved.destinationRef.localId === entry.definition.id;
  const [fields, setFields] = React.useState<Record<string, unknown>>(() => seedInputByFieldHints({ inputHints },
    isSaved(destination) ? saved?.config ?? {} : {}));
  const [destinationSetup, setDestinationSetup] = React.useState<DeploymentBackupAnotherMachineSetupV1>();
  // A source the saved backup copies stays offered even when the defaults no longer name it.
  const sourceChoices = React.useMemo(() => !current ? props.sourceChoices : [...current.sources,
    ...props.sourceChoices.filter(choice => !current.sources.some(entry => entry.sourceId === choice.sourceId))],
  [current, props.sourceChoices]);
  const [sourceIds, setSourceIds] = React.useState(() => {
    // A database server's dump is its backup; copying its folder too would stop it every time. An SQLite dump is only one file.
    const dumped = new Set(props.sourceChoices.flatMap(choice => choice.kind === 'dump'
      && !props.detail.content?.template?.data?.some(row => row.service === choice.service && row.engine === 'sqlite') ? [choice.service] : []));
    const proposed = props.sourceChoices.filter(choice => choice.kind === 'dump' || !dumped.has(choice.service));
    if (saved) {
      const added = props.mode === 'intent' ? [] : proposed.filter(choice =>
        props.add?.includes(choice.service) || (choice.kind === 'volume' && props.addVolumeSourceIds?.includes(choice.sourceId)));
      return [...saved.sources, ...added].map(choice => choice.sourceId);
    }
    const nativeChoices = proposed.filter(choice => !readDeploymentBackupManagedTargetLinkIdV1([choice]));
    return (nativeChoices.length === 0 && props.sourceChoices.length === 1 ? props.sourceChoices : nativeChoices)
      .map(choice => choice.sourceId);
  });
  const sources = React.useMemo(() => sourceChoices.filter(entry => sourceIds.includes(entry.sourceId)), [sourceChoices, sourceIds]);
  const managedSourceId = readDeploymentBackupManagedTargetLinkIdV1(sources);
  const setupMachineId = selectDeploymentBackupConfigureMachineV1(props.detail, { intent: 'test', managedTargetLinkId: managedSourceId })?.machineId;
  const machine = props.mode !== 'intent' && setupMachineId && props.machineName ? props.machineName(setupMachineId) : props.machine;
  const pathCapacity = useBackupPathCapacity(props.detail.environment.serverId,
    anotherMachine ? destinationSetup?.machineId
      : destination.definition.locality === 'local' ? selectDeploymentLocalBackupMachineV1(props.detail, sources)?.machineId : undefined,
    anotherMachine ? destinationSetup?.receiverInputs.repositoryPath : fields.path, props.lifetime, !intent);
  const [keep, setKeep] = React.useState(() => draftFrom(saved?.retention ?? props.defaults?.values.backupRetention ?? { kind: 'keepEverything' }));
  const [bindings, setBindings] = React.useState<PreviewDestinationIntent['bindings']>(() => intent?.initialIntent?.bindings ?? []);
  const [prefix, setPrefix] = React.useState(() => intent?.initialIntent?.prefix ?? '');
  const serverId = props.lifetime?.scope.serverId ?? props.detail.environment.serverId;
  const machines = useMachineListForServer(serverId, anotherMachine);
  // A receiver is set up by its installation: only Machines that report one can be chosen.
  const receiverMachines = React.useMemo(() => (machines ?? []).filter(machine => Boolean(machine.installationId)), [machines]);
  const receiverProjection = usePluginUiProjectionCurrentness({ serverId, machineId: destinationSetup?.machineId,
    enabled: anotherMachine && !!destinationSetup, sections: BACKUP_RECEIVER_SECTIONS });
  const receiverSetup = React.useMemo(() => {
    const setup = MachineSetupV1Schema.parse({ items: [{ kind: 'setupRecipe',
      selection: { ref: BACKUP_RECEIVER_RECIPE_REF_V1, inputs: destinationSetup?.receiverInputs ?? {} } }] });
    // The recipe's defaults fill an untouched form only, so a value the person clears stays cleared.
    return destinationSetup?.receiverInputs === BACKUP_RECEIVER_START
      ? seedMachineSetupRecipeInputDefaults(setup, receiverProjection.pluginUiProjection) : setup;
  }, [destinationSetup?.receiverInputs, receiverProjection.pluginUiProjection]);
  const receiverInputState = React.useMemo(() => readMachineSetupRecipeInputState(receiverSetup,
    receiverProjection.pluginUiProjection, { suppliedInputKeys: BACKUP_RECEIVER_SUPPLIED_INPUTS }),
  [receiverSetup, receiverProjection.pluginUiProjection]);
  const [result, setResult] = React.useState<DeploymentBackupConfigureResultV1 | null>(null);
  const change = useDeploymentChangePress(props.mode === 'intent' ? null : props.review, noop);
  const scheduleChange = useDeploymentChangePress(props.mode === 'intent' ? null : props.review, noop);
  const retention = React.useMemo(() => retentionFromDraft(keep), [keep]);
  const config = React.useMemo(() => {
    const parsed = DeploymentBackupConfigurationV1Schema.shape.config.safeParse(
      Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)));
    return parsed.success ? parsed.data : null;
  }, [fields]);
  // Another place: what was backed up so far is not there.
  const moved = current !== undefined && (anotherMachine || !isSaved(destination)
    || !sameStrictJsonValue(config, seedInputByFieldHints({ inputHints }, current.config), { omitUndefinedObjectMembers: true }));
  // A configured backup keeps the schedules it has; Save points them at the change.
  const backupSchedule = managedSourceId || current ? undefined : props.defaults?.values.backupSchedule;
  const candidate = React.useMemo(() => !retention || !config || !sources.length ? null : DeploymentBackupConfigurationV1Schema.safeParse({
      configRevision: current?.configRevision ?? 1,
      destinationRef: { pluginId: destination.pluginId, localId: destination.definition.id },
      occurrenceId: destination.definition.id, config, sources,
      credentialBindings: bindings.map(({ purpose, configKey, role }) => ({ purpose, configKey, role })),
      ownership: { environmentId: props.detail.environment.id, prefix: current?.ownership.prefix ?? '' }, retention }),
  [retention, config, sources, destination, bindings, props.detail.environment.id, current]);
  const prepared = React.useMemo(() => anotherMachine || !candidate?.success ? null : prepareDeploymentBackupConfigurationV1({
    environmentId: props.detail.environment.id, configuration: candidate.data,
    destination: { ref: { pluginId: destination.pluginId, localId: destination.definition.id },
      occurrenceId: destination.definition.id, descriptor: destination.definition },
    bindings,
  }), [anotherMachine, candidate, destination, bindings, props.detail.environment.id]);
  const receiverEndpoint = React.useMemo(() => BackupReceiverEndpointV1Schema.safeParse(destinationSetup?.receiverInputs.endpoint),
    [destinationSetup?.receiverInputs.endpoint]);
  const configuration = anotherMachine ? destinationSetup && receiverProjection.interactionEnabled && receiverEndpoint.success
    && receiverInputState.rows.length > 0 && receiverInputState.valid && candidate?.success ? candidate.data : null
    : prepared?.ok ? prepared.configuration : null;
  // A required credential that is neither chosen here nor already bound makes Save fail: say so before it is pressed.
  const missingRole = anotherMachine ? undefined : destination.definition.credentialRoles.find(({ role, optional }) => !optional
    && !bindings.some(binding => binding.role === role)
    && (intent !== null || !(props.detail.content?.bindings ?? []).some(binding => binding.purpose === 'backupDestination' && binding.role === role)));
  const complete = configuration !== null && missingRole === undefined && (!intent || (prepared?.ok && prepared.bindingState === 'bound'));
  const receiverMissing = receiverInputState.rows.find(row => !row.valid)?.missing;
  const configFields = resolveEffectiveInputFields({ inputHints }, fields);
  // An empty place asks to be filled in; a filled one that can't be used says so below.
  const placeUnfilled = configFields.some(field => field.required && (fields[field.path] ?? '') === '');
  // Why Save waits, in the order the sheet asks: where, what, then the credential.
  const incompleteReason = complete ? null
    : !sources.length && sourceChoices.length ? t('projects.deployments.settingsSections.setupNeedsSource')
    : anotherMachine && destinationSetup && receiverProjection.interactionEnabled && !receiverEndpoint.success
      ? t('projects.deployments.settingsSections.setupNeedsReceiverEndpoint')
    : anotherMachine && destinationSetup && receiverProjection.interactionEnabled && !receiverInputState.valid
      ? receiverMissing ? t('session.actionsDraft.validation.requiredField', { field: receiverMissing }) : t('machinePresets.setup.recipeInputsInvalid')
    : configuration === null && !anotherMachine && (!config || (placeUnfilled && prepared?.ok === false && prepared.code === 'invalid_destination_config')) ? t('projects.deployments.settingsSections.setupNeedsDestination')
    : prepared?.ok === false ? readDeploymentRefusalRecovery(prepared.code)?.remedy
    : missingRole ? t('projects.deployments.settingsSections.setupNeedsCredential', { credential: credentialLabel(missingRole.role) })
    : null;
  const busy = change.running || scheduleChange.running;
  const configured = result?.kind === 'configured';
  const locked = busy || configured;
  const chooseDestination = (next: string) => {
    const chosen = next === 'anotherMachine' ? receiverDestination : destinations.find(entry => entry.id === next);
    setDestinationId(next);
    // A provider preset is an editable S3 destination: its descriptor defaults seed the new draft.
    setFields(chosen ? seedInputByFieldHints({ inputHints: readDestinationInputHints(chosen, localize) }, next !== 'anotherMachine' && isSaved(chosen) ? current?.config ?? {} : {}) : {});
    setBindings([]); setDestinationSetup(undefined); setResult(null);
  };
  const submit = React.useCallback((intent: BackupConfigurePreparation['intent']) => {
    if (!configuration || !configure || busy || configured) return;
    void change.press(async () => {
      const termsAcceptance = isBackupVaultDestinationRefV1(configuration.destinationRef)
        ? await prepareHostedTermsOptIn(serverId, 'backup_vault', tLoose('settingsAccount.nativePassword.cloudBackupVaultTermsConsent'))
        : undefined;
      if (termsAcceptance === null) return { ok: true };
      let next: DeploymentBackupConfigureResultV1;
      const request = (asked: BackupConfigurePreparation['intent']) => configure({ intent: asked,
        ...(destinationSetup ? { destinationSetup } : {}), configuration, backupBindings: bindings,
        ...(termsAcceptance ? { termsAcceptance } : {}),
        explicit: { backupDestination: { pluginId: destination.pluginId, localId: destination.definition.id },
          backupRetention: configuration.retention, ...(backupSchedule === undefined ? {} : { backupSchedule }) } });
      try {
        next = await request(intent);
        if (intent === 'save' && !destinationSetup && next.kind === 'tested'
          && next.test.kind === 'failed' && next.test.reason === 'repository_missing') {
          setResult(next);
          next = await request('initializeAndSave');
        }
      } catch (error) {
        const outcome = readDeploymentActionError(error);
        const details = outcome.kind === 'refused' ? outcome.failure?.details : undefined;
        if (details && typeof details === 'object' && !Array.isArray(details) && 'destinationSetup' in details) {
          const retained = DeploymentBackupAnotherMachineSetupV1Schema.safeParse(details.destinationSetup);
          if (retained.success) setDestinationSetup(retained.data);
        }
        throw error;
      }
      if ('destinationSetup' in next && next.destinationSetup) setDestinationSetup(next.destinationSetup);
      setResult(next);
      if (next.kind === 'configured') {
        onChanged();
        const finish = () => {
          onClose();
          onConfigured?.(next.revision);
        };
        if (onSchedule && backupSchedule) {
          await scheduleChange.press(async () => {
            await onSchedule(backupSchedule);
            finish();
            return { ok: true };
          });
        } else finish();
      }
      return { ok: true };
    }, intent);
  }, [configuration, configure, busy, configured, change.press, scheduleChange.press, backupSchedule, onChanged, onConfigured, onSchedule,
    destination, bindings, destinationSetup, onClose, serverId]);
  const saveIntent = React.useCallback(() => {
    if (!intent || !complete || !configuration) return;
    void change.press(async () => {
      let termsAcceptance: PreviewDestinationIntent['termsAcceptance'];
      if (isBackupVaultDestinationRefV1(configuration.destinationRef)) {
        const terms = await prepareHostedTermsOptIn(serverId, 'backup_vault',
          tLoose('settingsAccount.nativePassword.cloudBackupVaultTermsConsent'), undefined, async (request, acceptance) => {
            if (!acceptance) return;
            const response = await request('/v1/account/backup-vault/preview-consent', {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(acceptance),
            });
            if (!response.ok) {
              const body: unknown = await response.json().catch(() => undefined);
              const code = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
                ? body.error : 'vault_unavailable';
              throw new HappyError(code, response.status >= 500, { code });
            }
            termsAcceptance = BackupVaultPreviewConsentSchema.parse(await response.json());
          }, props.lifetime?.scope);
        if (terms === null) return { ok: true };
      }
      const { ownership: _ownership, ...authored } = configuration;
      intent.onIntent({ configuration: authored, prefix, bindings, ...(termsAcceptance ? { termsAcceptance } : {}) });
      onClose();
      return { ok: true };
    });
  }, [intent, complete, configuration, prefix, bindings, onClose, change.press, serverId, props.lifetime]);
  const chooseSecret = async (role: CredentialRole) => {
    if (!props.lifetime) return;
    const controller = new AbortController();
    const selection = await presentSavedSecretReferencePicker({ accountLifetime: props.lifetime, signal: controller.signal,
      isCurrent: () => props.lifetime?.isCurrent() === true, title: credentialLabel(role) });
    if (selection) { setBindings(current => [...current.filter(binding => binding.role !== role), {
      purpose: 'backupDestination', configKey: 'destination', role,
      source: { kind: 'secret', ref: selection.ref, resourceRevision: selection.resourceRevision } }]); setResult(null); }
  };
  const repositoryMissing = result?.kind === 'tested' && result.test.kind === 'failed' && result.test.reason === 'repository_missing';
  const testing = change.running && change.outcomeAt === 'test';
  // What Test found stands beside the buttons: the place it tested may have scrolled out of view.
  const tested = !busy && result?.kind === 'tested' ? testOutcome(result.test).line : null;
  const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${id}.cancel`, disabled: busy }}
    status={tested} statusTestID={`${id}.tested`}
    note={busy ? null : incompleteReason} noteTestID={`${id}.incomplete`}>
    {intent ? null : <SectionActionButton testID={`${id}.test`} title={t('projects.deployments.settingsSections.destinationTest')}
      disabled={!complete || locked} loading={testing} onPress={() => submit('test')} />}
    {/* Creating a repository is offered only once Test or Save found none there, and the button names the creation. */}
    {/* When none was found there, creating one and saving is the sheet's one way forward (R15-D3). */}
    {/* While it works, the button says so in words rather than turning into dots (R18 Backups). */}
    {!intent && repositoryMissing ? <RoundButton testID={`${id}.initialize`} size="normal"
      title={t(busy ? 'projects.deployments.settingsSections.setupCreatingRepository'
        : 'projects.deployments.settingsSections.setupInitializeAndSave')}
      disabled={!complete || locked} onPress={() => submit('initializeAndSave')} />
      : <RoundButton testID={`${id}.save`} size="normal" title={t('projects.deployments.settingsSections.setupSave')}
        disabled={!complete || locked} loading={busy && !testing} onPress={intent ? saveIntent : () => submit('save')} />}
  </ModalCardFooterActions>, [onClose, id, busy, locked, complete, submit, intent, saveIntent, repositoryMissing, incompleteReason, testing, tested]);
  const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
  useModalCardChrome(setChrome, chrome);
  React.useEffect(() => () => setChrome?.(null), [setChrome]);
  const refused = change.outcome?.kind === 'refused' ? change.outcome : null;
  const failureDetails = refused?.failure?.details;
  const registryRecovery = refused ? readDeploymentRefusalRecovery(refused.code, failureDetails, undefined, undefined,
    { failureCause: refused.failure?.failureCause, machine }) : null;
  const openRegistry = props.mode !== 'intent' && registryRecovery?.nextAction.destination === 'registryCredentials'
    ? props.review.openRecovery : undefined;
  const receiverFailure = failureDetails && typeof failureDetails === 'object' && 'receiver' in failureDetails
    ? DeploymentBackupReceiverFailureDetailsV1Schema.safeParse({ receiver: failureDetails.receiver }).data?.receiver : undefined;
  const failedReceiver = receiverMachines.find(machine => machine.id === receiverFailure?.machineId);
  const receiverReason = refused ? resolveMachineTargetUnavailableReasonCopy(receiverFailure?.diagnostic)
    ?? presentActionFailureOutcome({ ...(refused.failure ?? { errorCode: refused.code, error: refused.code }),
      ...(receiverFailure?.workflowReason ? { details: { code: refused.code, reason: receiverFailure.workflowReason } } : {}),
    }, 'deployment', deploymentActionRefusalRemedy(refused.code)).reason : null;
  const failedReceiverLabel = failedReceiver ? getMachineDisplayName(failedReceiver, receiverMachines) : receiverFailure?.machineId;
  return <ListPresentationProvider value="page" pageInsets="contained"><View testID={id} style={deploymentSheetStyles.body}>
    <Text style={deploymentSheetStyles.lead}>{intent ? t('projects.deployments.settingsSections.previewEditor.backupIntentBody')
      : t('projects.deployments.settingsSections.setupSheetLead', { machine })}</Text>
    {intent ? <FieldItem label={t('projects.deployments.settingsSections.previewEditor.backupPrefix')}>
      <FieldTextInput testID={`${id}.prefix`} value={prefix} onChangeText={setPrefix}
        accessibilityLabel={t('projects.deployments.settingsSections.previewEditor.backupPrefix')} />
    </FieldItem> : null}
    {destinations.length > 1 || (!intent && receiverDestination) ? <FieldItem label={t('projects.deployments.settingsSections.setupDestination')}>
      <ValueFieldSelect testID={`${id}.destination`} label={t('projects.deployments.settingsSections.setupDestination')}
        items={[...destinations.map(entry => ({ id: entry.id, title: localize(entry.pluginId, entry.definition.title) })),
          ...(!intent && !managedSourceId && receiverDestination ? [{ id: 'anotherMachine', title: t('projects.deployments.settingsSections.setupAnotherMachine') }] : [])]}
        selectedId={destinationId} disabled={locked} onSelect={chooseDestination} fill /></FieldItem> : null}
    {moved || destination.definition.locality === 'local' ? <ItemGroup header="none">
      {moved ? <Item testID={`${id}.moved`} mode="info" title={t('projects.deployments.settingsSections.setupMovedTitle')}
        subtitle={t('projects.deployments.settingsSections.setupMovedBody')} subtitleLines={0} /> : null}
      {destination.definition.locality === 'local' ? <Item mode="info" title={t('projects.deployments.settingsSections.setupLocalWarning')}
        subtitle={retention?.kind === 'keepEverything' ? t('projects.deployments.settingsSections.setupLocalGrowth') : undefined} /> : null}
    </ItemGroup> : null}
    {anotherMachine ? <>
      <SessionMachineField serverId={serverId} testID={`${id}.receiver`} machines={receiverMachines}
        title={t('projects.deployments.settingsSections.setupReceiverMachine')}
        machineId={destinationSetup?.machineId ?? null} placeholder={t('projects.deployments.settingsSections.setupReceiverMachine')}
        awayMachinesChoosable disabled={locked} onSelectMachine={selected => {
          if (!selected.installationId) return;
          setDestinationSetup({ kind: 'anotherMachine', machineId: selected.id, expectedInstallationId: selected.installationId, receiverInputs: BACKUP_RECEIVER_START });
          setResult(null);
        }} />
      {destinationSetup && receiverProjection.interactionEnabled ? <MachineSetupRecipeInputs setup={receiverSetup}
        projection={receiverProjection.pluginUiProjection} scope={props.lifetime?.scope}
        suppliedInputKeys={BACKUP_RECEIVER_SUPPLIED_INPUTS} requiredInputKeys={BACKUP_RECEIVER_REQUIRED_INPUTS}
        testID={`${id}.receiver.inputs`}
        onChange={setup => {
          const item = setup.items?.[0];
          if (item?.kind !== 'setupRecipe') return;
          const parsed = DeploymentBackupAnotherMachineSetupV1Schema.shape.receiverInputs.safeParse(item.selection.inputs);
          if (parsed.success) setDestinationSetup(current => current ? { ...current, receiverInputs: parsed.data } : current);
          setResult(null);
        }} /> : null}
    </> : <ActionInputFields fields={configFields} input={fields} editable={!locked} busy={busy}
      resolveFieldOptions={destinationFieldOptions} resolveFieldTestID={field => `${id}.${field.path}.input`}
      onPatch={patch => { setFields(current => ({ ...current, ...patch })); setResult(null); }} />}
    {/* Free space reads under the folder it is for, before Test as after it, so it never moves (R17-D9). A folder on
        this Machine has nothing to say about free space until there is a directory to read it for (R16-D7);
        a disk elsewhere keeps pointing to the Machine that owns it. */}
    {!result?.review?.capacity && (anotherMachine || (keepsOnDisk(destination)
      && (destination.definition.locality !== 'local' || (typeof fields.path === 'string' && fields.path.trim() !== '')))) ? <BackupPathCapacityReview
      capacity={pathCapacity.capacity} machine={pathCapacity.machineName || machine} testID={id} /> : null}
    {/* What Test found is the footer's; only the free space it read stays under the folder it is for. */}
    <DeploymentBackupConfigurationResult result={result?.kind === 'tested' ? null : result} testID={id}
      machine={pathCapacity.machineName || machine}
      capacity={result?.review?.capacity} />
    {sourceChoices.length ? <ItemGroup title={t('projects.deployments.backupSources')}>
      {sourceChoices.map(choice => {
        const managedLinkId = readDeploymentBackupManagedTargetLinkIdV1([choice]);
        return <Item key={choice.sourceId} testID={`${id}.source.${choice.sourceId}`}
          title={backupSourceTitle(choice, props.detail.targetLinks)}
          subtitle={choice.kind === 'volume' ? t('projects.deployments.backupPausesService', { services: choice.service }) : undefined}
          mode="info" rightElement={<Switch value={sourceIds.includes(choice.sourceId)} disabled={locked}
            onValueChange={include => {
              if (!include) setSourceIds(current => current.filter(value => value !== choice.sourceId));
              else if (managedLinkId) {
                if (anotherMachine) chooseDestination(props.destination.id);
                setSourceIds([choice.sourceId]);
              } else setSourceIds(current => [...(managedSourceId ? [] : current), choice.sourceId]);
              setResult(null);
            }} />} />;
      })}
      </ItemGroup> : <Item title={t('projects.deployments.settingsSections.setupNoDatabaseTitle')}
        subtitle={t('projects.deployments.settingsSections.setupNoDatabaseBody')} mode="info" />}
    {/* What the counts mean at 0 is said once, above them, rather than as a row beside four zeros (R16-D7). */}
    <ItemGroup title={t('projects.deployments.settingsSections.keepTitle')} description={[
      retention?.kind === 'keepEverything' ? t('projects.deployments.settingsSections.keepEverythingNote') : null,
      sourceWord(props.defaults?.sources.backupRetention)].filter(Boolean).join(' · ') || undefined}>
      {KEEP_FIELDS.map(field => <FieldValueItem key={field} testID={`${id}.keep.${field}`} fieldTestID={`${id}.keep.${field}.input`}
        title={t(`projects.deployments.settingsSections.${KEEP_LABEL[field]}`)} kind="integer" allowEmpty placeholder="0" value={keep[field]}
        stepper={{ min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 }} compactStepper disabled={locked}
        onDraftChange={text => setKeep(current => ({ ...current, [field]: text }))}
        onCommit={text => { setKeep(current => ({ ...current, [field]: text })); return text; }} />)}
    </ItemGroup>
    {!intent && backupSchedule !== undefined ? <ItemGroup header="none"><Item testID={`${id}.schedule`} mode="info"
      title={t('projects.deployments.settingsSections.scheduleTitle')}
      detail={backupSchedule ? formatAutomationScheduleLabel({ schedule: backupSchedule })
        : t('projects.deployments.settingsSections.scheduleOff')}
      subtitle={backupSchedule && !props.detail.environment.capabilities.manage
        ? readEnvironmentScheduleAuthoring(null).notice : sourceWord(props.defaults?.sources.backupSchedule)} /></ItemGroup> : null}
    {anotherMachine ? null : <ItemGroup header="none">{destination.definition.credentialRoles.map(({ role, optional }) => (
      <BackupCredentialRoleItem key={role} testID={`${id}.role.${role}`} role={role} optional={optional}
        chosenRef={bindings.find(binding => binding.role === role)?.source.ref ?? (current ? boundBackupSecretRef(props.detail, role) : null)}
        alreadyBound={!intent && (props.detail.content?.bindings ?? []).some(binding => binding.purpose === 'backupDestination' && binding.role === role)}
        scope={props.lifetime?.scope ?? null} locked={locked}
        onChoose={props.lifetime ? () => { void chooseSecret(role); } : null} />))}</ItemGroup>}
    {refused ? <SurfaceStateCard testID={`${id}.refused`} size="line" kind="error" title={t('projects.deployments.addRefused')}
      reason={registryRecovery?.nextAction.destination === 'registryCredentials' ? registryRecovery.remedy
        : failedReceiverLabel ? [failedReceiverLabel, receiverReason].filter(Boolean).join(' · ') : receiverReason ?? undefined}
      action={openRegistry && registryRecovery ? { testID: `${id}.refused.recovery`, label: registryRecovery.nextAction.label,
        onPress: () => { onClose(); openRegistry('registryCredentials'); } } : undefined}
      diagnosticCode={refused.code} /> : null}
    {scheduleChange.outcome && props.mode !== 'intent' ? <DeployOutcomeBanner controller={scheduleChange.banner}
      machine={machine} copy="setting" /> : null}
    {setChrome ? null : footer}
  </View></ListPresentationProvider>;
}

/** The Saved Secret this Environment already uses for a role, so a change shows which one stays. */
function boundBackupSecretRef(detail: DeploymentEnvironmentReadDetailV1, role: CredentialRole): string | null {
  const bound = detail.content?.bindings.find(binding => binding.purpose === 'backupDestination' && binding.role === role);
  return bound?.source.kind === 'secret' ? bound.source.ref : null;
}

/** A credential role's row: the chosen Saved Secret by its name (R15-D3: "Saved Secret chosen" named nothing). */
function BackupCredentialRoleItem(props: Readonly<{
  testID: string; role: CredentialRole; optional: boolean | undefined; chosenRef: string | null; alreadyBound: boolean;
  scope: AccountSettingsScope | null; locked: boolean; onChoose: (() => void) | null;
  /** What an unbound role says on a saved configuration; a new setup says whether the role is required. */
  missingLabel?: string;
}>) {
  const name = useSavedSecretCatalogName(props.chosenRef, props.scope);
  return <Item testID={props.testID} title={credentialLabel(props.role)} mode="info"
    subtitle={name.name ?? (props.chosenRef || props.alreadyBound ? t('projects.deployments.settingsSections.credentialSet')
      : props.missingLabel ?? t(`projects.deployments.settingsSections.${props.optional ? 'setupRoleOptional' : 'setupRoleRequired'}`))}
    rightElement={props.onChoose ? <SectionActionButton testID={`${props.testID}.choose`}
      title={t('projects.deployments.settingsSections.credentialChoose')} disabled={props.locked} onPress={props.onChoose} /> : undefined} />;
}

function describeBackupSetupIncomplete(code: string): string {
  switch (code) {
    case 'backup_receiver_endpoint_required':
      return t('projects.deployments.settingsSections.setupNeedsReceiverEndpoint');
    case 'backup_receiver_same_machine':
      return t('projects.deployments.settingsSections.setupNeedsDifferentReceiver');
    case 'no_shared_private_network':
      return t('projects.deployments.settingsSections.setupNeedsSharedReceiverNetwork');
    default:
      return t('projects.deployments.settingsSections.setupIncomplete');
  }
}

/** The typed Configure result is shared by first setup and edits of a saved configuration. */
export function DeploymentBackupConfigurationResult(props: Readonly<{
  result: DeploymentBackupConfigureResultV1 | null; machine: string; testID: string; capacity?: StoragePathCapacityV1;
}>) {
  const { result } = props;
  const id = props.testID;
  const capacity = props.capacity ?? result?.review?.capacity;
  return <>
    {capacity ? <BackupPathCapacityReview capacity={capacity} machine={props.machine} testID={id} /> : null}
    {result?.kind === 'tested' ? <Item testID={`${id}.tested`} title={testOutcome(result.test).line} mode="info" /> : null}
    {result?.kind === 'needsBinding' ? <Item testID={`${id}.needsBinding`} title={t('projects.deployments.settingsSections.credentialMissing')}
      subtitle={result.missingRoles.map(credentialLabel).join(', ')} mode="info" /> : null}
    {result?.kind === 'setupIncomplete' ? <SurfaceStateCard testID={`${id}.setupIncomplete`} kind="error" size="line"
      title={describeBackupSetupIncomplete(result.errorCode)} diagnosticCode={result.errorCode} /> : null}
  </>;
}

/**
 * The credential roles a saved destination names, each bound to a Saved Secret through the existing
 * `deployments.bindings.set` backupDestination path. Values never enter the backup configuration.
 */
export function DeploymentBackupCredentialRows(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  configuration: DeploymentBackupConfigurationV1;
  lifetime: ServerAccountScopeLifetime | null;
  actions: ActionsFactory | null;
  review: DeploymentReviewHandle | null;
  onChanged: () => void;
  controllerMachineName: string | null;
  testID: string;
}>) {
  const change = useDeploymentChangePress(props.review, props.onChanged);
  const { actions, lifetime } = props;
  const choose = async (role: CredentialRole) => {
    if (!actions || !lifetime) return;
    const controller = new AbortController();
    const selection = await presentSavedSecretReferencePicker({ accountLifetime: lifetime, signal: controller.signal,
      isCurrent: () => lifetime.isCurrent(), title: credentialLabel(role) });
    if (!selection) return;
    await change.press(() => actions.setBindings({ environmentId: props.detail.environment.id,
      expectedRevision: props.detail.environment.revision, remove: [],
      set: [{ purpose: 'backupDestination', configKey: 'destination', role,
        source: { kind: 'secret', ref: selection.ref, resourceRevision: selection.resourceRevision } }] }));
  };
  return (
    <>
      {props.configuration.credentialBindings.map(({ role }) => {
        const bound = (props.detail.content?.bindings ?? []).find((binding) =>
          binding.purpose === 'backupDestination' && binding.configKey === 'destination' && binding.role === role);
        return (
          <BackupCredentialRoleItem key={role} testID={`${props.testID}.credential.${role}`} role={role} optional={false}
            chosenRef={bound?.source.kind === 'secret' ? bound.source.ref : null} alreadyBound={bound !== undefined}
            missingLabel={t('projects.deployments.settingsSections.credentialMissing')}
            scope={lifetime?.scope ?? null} locked={change.running}
            onChoose={actions && lifetime ? () => { void choose(role); } : null} />
        );
      })}
      {change.outcome && props.review ? <DeployOutcomeBanner controller={change.banner}
        machine={props.controllerMachineName} copy="setting" /> : null}
    </>
  );
}

/** A person's restore drill: Create copy, with this Environment and its latest backup chosen. Opening it changes nothing. */
function DeploymentRestoreDrillRow(props: Readonly<{ onOpen: () => void; testID: string }>) {
  return <Item title={t('workflows.examples.restoreDrill.title')} subtitle={t('projects.deployments.overviewStatus.restoreCopyHint')}
    subtitleLines={0} mode="info"
    rightElement={<SectionActionButton testID={props.testID} title={t('common.open')} onPress={props.onOpen} />} />;
}

/**
 * Backup schedules for the stable Environment, read, added, changed and turned off through the trigger owner.
 */
export function DeploymentBackupScheduleRow(props: Readonly<{
  detail: DeploymentEnvironmentReadDetailV1;
  actions: ActionsFactory | null;
  /** Absent where a Database page owns the restore drill (owner 2026-11-17), or a copy can't take this data. */
  onDrill?: (() => void) | null;
  presented?: boolean;
  testID: string;
}>) {
  const { actions } = props;
  const presented = props.presented ?? true;
  const [sets, setSets] = React.useState<Awaited<ReturnType<ActionsFactory['backupScheduleSets']>> | null>(null);
  const [failure, setFailure] = React.useState<Readonly<{ reason: string; code: string | null; detail: string | null }> | null>(null);
  const router = useRouter();
  const [working, setWorking] = React.useState<'on' | 'save' | 'off' | null>(null);
  const [draft, setDraft] = React.useState<Readonly<{ triggerId: string; when: ReturnType<typeof readScheduleWhen> }> | null>(null);
  const [reads, setReads] = React.useState(0);
  // The page's one failure presenter: its reason leads, the code and request id stay in Details for support.
  const showFailure = (error: unknown, phase: 'read' | 'change') => {
    const outcome = readDeploymentActionError(error);
    const requestId = error instanceof HappyError ? error.requestId : undefined;
    const code = outcome.kind === 'refused' ? outcome.code : null;
    const presented = code ? presentActionFailureOutcome({ ...(outcome.kind === 'refused' && outcome.failure
      ? outcome.failure : { ok: false as const, errorCode: code, error: code }), ...(requestId ? { requestId } : {}) },
      phase === 'change' ? 'deployment' : undefined) : null;
    setFailure({ reason: phase === 'read' ? t('projects.deployments.settingsSections.scheduleReadFailed') : presented?.reason ?? t('common.error'), code: presented?.code ?? code,
      detail: presented?.technicalDetails.filter(line => line.key !== 'failure-code').map(line => `${line.label}: ${line.value}`).join('\n') || null });
  };
  const { id: environmentId, controllerMachineId } = props.detail.environment;
  React.useEffect(() => {
    if (!actions || !presented) return;
    let live = true;
    actions.backupScheduleSets({ environmentId }).then((next) => {
      if (live) { setSets(next); setFailure(null); }
    }, (error) => {
      if (live) { setSets(null); showFailure(error, 'read'); }
    });
    return () => { live = false; };
  }, [actions, environmentId, presented, reads]);
  const schedules = sets?.flatMap(set => set.triggers.flatMap(trigger => trigger.kind === 'schedule'
    ? [{ set, trigger, on: set.enabled && trigger.enabled }] : []));
  const change = async ({ set, trigger }: NonNullable<typeof schedules>[number], schedule: typeof trigger.schedule | null, press: 'on' | 'save' | 'off') => {
    if (!actions || working) return;
    setWorking(press);
    try {
      const result = await actions.changeBackupSchedule({ environmentId, automationId: set.automationId, triggerId: trigger.id, schedule });
      setSets(current => (current ?? []).map(entry => entry.automationId === result.set.automationId ? result.set : entry));
      setDraft(null);
      setFailure(null);
    } catch (error) { showFailure(error, 'change'); }
    finally { setWorking(null); }
  };
  const turnOn = actions && controllerMachineId ? async () => {
    if (working) return;
    setWorking('on');
    try {
      const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'nightly-backups');
      if (starter?.triggerSeed?.kind !== 'schedule' || starter.triggerSeed.schedule.kind !== 'cron') throw new Error('workflow_starter_unavailable');
      const result = await actions.addBackupSchedule({ environment: props.detail.environment,
        // Nightly means this person's night: a new schedule is written in the device's own zone.
        schedule: { ...starter.triggerSeed.schedule, timezone: readDeviceTimeZone() },
        controllerMachineId });
      setSets(current => [...(current ?? []), result.set]);
      setFailure(null);
    } catch (error) { showFailure(error, 'change'); }
    finally { setWorking(null); }
  } : null;
  // A failed read says so once, on the line under the row; the row itself then only names the schedule.
  const status = schedules === undefined ? failure ? undefined : t('common.unavailable') : t('projects.deployments.settingsSections.scheduleOff');
  const definition = draft ? buildTriggerDefinition({ when: draft.when, enabled: true, sessionId: null }) : null;
  const next = definition?.kind === 'schedule' ? definition.schedule : null;
  const setWhen = (when: TriggerWhenValue) => setDraft(current => current && when.kind === 'schedule' ? { ...current, when } : current);
  return (
    <>
    {schedules?.length ? schedules.map((entry, index) => {
      const { set, trigger, on } = entry;
      const id = `${props.testID}.schedule${index === 0 ? '' : `.${trigger.id}`}`;
      const editing = draft?.triggerId === trigger.id ? draft : null;
      const time = formatAutomationScheduleLabel(trigger);
      // A Workflow that backs up more than this Environment is changed where all of it shows. So is turning off one that
      // asks before it runs: turned back on here it would run by itself.
      const nightly = set.context?.inputs?.backupEnvironment;
      const own = isRecord(nightly) && nightly.environmentId === environmentId;
      const asks = on && !set.context?.actionApprovals?.some(approval => approval.triggerId === trigger.id);
      return <React.Fragment key={trigger.id}>
        <Item testID={id} title={t('projects.deployments.settingsSections.scheduleTitle')} mode="info"
          subtitle={`${joinHappierFacts(on ? time : t('projects.deployments.settingsSections.scheduleOffAt', { schedule: time }),
            own && !asks ? null : describeAccountWorkflowLibraryRecord(set).name)}${asks
            ? `\n${t('projects.deployments.settingsSections.scheduleAsks')}` : ''}`}
          subtitleLines={asks ? 0 : undefined}
          rightElement={<View style={styles.checks}>{editing ? <>
            <SectionActionButton testID={`${id}.cancel`} title={t('projects.deployments.settingsSections.keepCancel')}
              disabled={working !== null} onPress={() => setDraft(null)} />
            <SectionActionButton testID={`${id}.save`} title={t('projects.deployments.settingsSections.keepSave')}
              disabled={working !== null || !next} loading={working === 'save'} onPress={() => { if (next) void change(entry, next, 'save'); }} />
          </> : <>
            {own && on && actions ? <SectionActionButton testID={`${id}.change`} title={t('projects.deployments.settingsSections.keepChange')}
              disabled={working !== null} onPress={() => setDraft({ triggerId: trigger.id, when: readScheduleWhen(trigger.schedule) })} /> : null}
            {!own || asks ? <SectionActionButton testID={`${id}.open`} title={t('workflows.triggers.row.openWorkflow')}
              onPress={() => router.push({ pathname: WORKFLOWS_LIBRARY_ROUTE, params: { trigger: set.automationId, triggerId: trigger.id } })} />
              : actions ? <SectionActionButton testID={`${id}.${on ? 'off' : 'on'}`}
                title={t(on ? 'projects.deployments.maintenance.turnOff' : 'projects.deployments.settingsSections.scheduleTurnOn')}
                disabled={working !== null} loading={working === (on ? 'off' : 'on')}
                onPress={() => { void change(entry, on ? null : trigger.schedule, on ? 'off' : 'on'); }} /> : null}
          </>}</View>} />
        {editing ? <ScheduleRows testID={`${id}.fields`} recurringOnly when={editing.when} onChange={setWhen} /> : null}
      </React.Fragment>;
    }) : <Item
      testID={`${props.testID}.schedule`}
      title={t('projects.deployments.settingsSections.scheduleTitle')}
      subtitle={turnOn && schedules?.length === 0 && !props.detail.environment.capabilities.manage
        ? readEnvironmentScheduleAuthoring(null).notice : status}
      mode="info"
      rightElement={turnOn && schedules?.length === 0 ? (
        <SectionActionButton testID={`${props.testID}.schedule.on`}
          title={t('projects.deployments.settingsSections.scheduleTurnOn')} disabled={working !== null} loading={working === 'on'} onPress={turnOn} />
      ) : undefined}
    />}
    {failure ? <SurfaceStateCard testID={`${props.testID}.schedule.failed`} size="line" kind="error" title={failure.reason}
      diagnosticCode={failure.code} diagnosticDetail={failure.detail}
      action={{ label: t('common.retry'), onPress: () => setReads(count => count + 1) }} /> : null}
    {/* Environment Settings' one restore-drill door (VISUAL-136 E3: Backup controls no longer draw a second one). */}
    {props.onDrill ? <DeploymentRestoreDrillRow onOpen={props.onDrill} testID={`${props.testID}.drill`} /> : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  checks: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
  sectionActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
}));
