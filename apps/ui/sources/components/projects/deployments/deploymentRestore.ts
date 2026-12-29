import { DeploymentRestorePreparationV1Schema, type DeploymentBackupSourceV1, type DeploymentRestorePreparationV1,
  type DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { DeploymentNativeSnapshotOfferV1Schema, DeploymentNativeSnapshotUnavailableV1Schema, type DeploymentNativeSnapshotOfferV1, type DeploymentNativeSnapshotUnavailableV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentBackupRestoreResultV1 } from '@happier-dev/protocol';
import type { DeploymentBackupInventoryResultV1, DeploymentPostgresBackupScopeV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { DeploymentBackupHistoryResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import type { DeploymentPreviewDataSelectionV1 } from '@happier-dev/protocol/deployments/deploymentPreviewTemplateV1';
import type { DeploymentEnvironmentReadDetailV1, DeploymentReadControllerV1, DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { isBackupVaultDestinationRefV1, type BackupDestinationContributionV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import type { DeploymentTemplateDataV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTemplates';
import { deploymentDataTargetOperands, isDeploymentBackupInSavedPlaceV1, isDeploymentReadDemandActiveV1 } from '@happier-dev/deployments';
import { deploymentReceiptAtMs } from './deploymentPresentation';
import { isPrivateServiceExport } from './privateServiceExportFacts';

import type { DeploymentUiRestoreInput } from './deploymentActions';
import type { DeploymentRetainedBackupSummary } from './useDeploymentReads';
import type { DeploymentRestoreChoice } from './DeploymentRestoreSheet';
import type { DatabaseMoveCutoverSelection } from './databaseMoveCutover';

/**
 * A backup this Environment can restore: the pre-migration dump a deploy retained on its receipt. The receipt
 * is the capture the restore Action admits; the snapshot names the exact backup inside it.
 */
export type DeploymentRetainedBackup = Readonly<{
  deploymentId?: string;
  restoreBackupId: string;
  takenAtMs: number;
  service: string;
  database: string;
  /** The version whose migration it was taken before, when the receipt names one. */
  versionLabel: string | null;
}>;

/**
 * Restore can reopen a recorded Backup Vault for the requesting Account. Other retained backups still need
 * their saved destination, which supplies the credentials for the copy.
 */
export function retainedBackupFromSummary(
  summary: DeploymentRetainedBackupSummary,
  versionLabel: string | null,
  saved: NonNullable<DeploymentEnvironmentReadDetailV1['content']>['backup'],
): DeploymentRetainedBackup | null {
  const { capture } = summary;
  if (capture.source.kind !== 'dump') return null;
  if (!isBackupVaultDestinationRefV1(capture.configuration.destinationRef)
    && !isDeploymentBackupInSavedPlaceV1(capture.configuration, saved)) return null;
  const takenAtMs = Date.parse(capture.source.snapshot.time);
  if (!Number.isFinite(takenAtMs)) return null;
  return {
    deploymentId: summary.deploymentId,
    restoreBackupId: summary.backupId,
    takenAtMs,
    service: capture.target.service,
    database: capture.target.database,
    versionLabel,
  };
}

type DatabaseMoveDestination = Readonly<{ kind: 'ready'; selection: DatabaseMoveCutoverSelection }>
  | Readonly<{ kind: 'unavailable'; reason: 'unsupported' | 'backup_required' | 'local_backup_cross_machine' | 'backup_destination_unavailable' }>;

/** A live provider data link: Move offers it, and the destination decision below explains its import. */
export function hasDeploymentManagedDataLink(links: readonly DeploymentTargetLinkHeaderV1[]): boolean {
  return links.some(link => link.role === 'data' && link.source.kind === 'plugin'
    && link.detachedAtMs === undefined && link.deletedAtMs === undefined);
}

/**
 * A destination whose data lives on a provider: the current dataV1 contract declares no restore/import role, even
 * beside an own-server runtime, so Move never copies into it. The listed row and the opened detail both ask this.
 */
export function deploymentDatabaseMoveManagedRefusal(links: readonly DeploymentTargetLinkHeaderV1[]): 'unsupported' | null {
  return hasDeploymentManagedDataLink(links) ? 'unsupported' : null;
}

/** Copy admission owns destination support; Create/Link and saved connections are not an import. */
export function deploymentDatabaseMoveDestination(detail: Pick<DeploymentEnvironmentReadDetailV1,
  'environment' | 'runtimeTargetLink' | 'content' | 'targetLinks' | 'databaseMoveCandidate'> | null,
  sourceBackup?: Readonly<{ machineId: string; resticTransport?: BackupDestinationContributionV1['resticTransport'] }>,
): DatabaseMoveDestination | null {
  if (!detail) return null;
  // Never substitute an empty provider database or the App's native service for its managed data.
  const managed = deploymentDatabaseMoveManagedRefusal(detail.targetLinks.map(({ targetLink }) => targetLink));
  if (managed) return { kind: 'unavailable', reason: managed };
  const target = deploymentDataTargetOperands(detail);
  if (!target) return null;
  if (detail.databaseMoveCandidate !== true) return { kind: 'unavailable', reason: 'unsupported' };
  if (!detail.content || !detail.content.backup || !('configRevision' in detail.content.backup))
    return { kind: 'unavailable', reason: 'backup_required' };
  if (sourceBackup && sourceBackup.machineId !== target.machineId) {
    if (sourceBackup.resticTransport === 'local') return { kind: 'unavailable', reason: 'local_backup_cross_machine' };
    if (sourceBackup.resticTransport === undefined) return { kind: 'unavailable', reason: 'backup_destination_unavailable' };
  }
  const { content } = detail;
  const database = content.template!.data![0]!;
  const shared = content.ownServer?.serviceExports?.find(entry => entry.service === database.service && isPrivateServiceExport(entry));
  const publicValue = (name: string | undefined) => content.bindings.find(binding => binding.purpose === 'variable'
    && binding.phase === 'runtime' && binding.name === name && binding.source.kind === 'value');
  const user = publicValue(database.variables?.username);
  const db = publicValue(database.variables?.database);
  const password = content.bindings.find(binding => binding.purpose === 'variable' && binding.phase === 'runtime'
    && binding.name === database.variables?.password && binding.source.kind === 'secret');
  if (!shared || user?.source.kind !== 'value' || db?.source.kind !== 'value' || password?.source.kind !== 'secret') return null;
  return { kind: 'ready', selection: { sourceService: database.service, destinationEnvironmentId: detail.environment.id, exportKey: shared.key,
    username: user.source.value, database: db.source.value, password: password.source } };
}

/** Restore operands use the runtime link's sole data Machine selected by the canonical owner. */
export type DeploymentRestoreOperands = Omit<
  Extract<DeploymentUiRestoreInput, { mode: 'prepare' }>,
  'mode'
>;

/** File restore offers incumbent database targets. MongoDB, MySQL and MariaDB recover from a verified Run. */
export function deploymentRestoreDatabaseUploadDestination(
  service: string,
  engine: DeploymentTemplateDataV1['engine'] | undefined,
  retainedBackup: DeploymentRetainedBackup | null,
  logicalBackup?: DeploymentTemplateDataV1['logicalBackup'],
) {
  if (engine === 'mysql' || engine === 'mariadb' || engine === 'mongo') return null;
  if (engine === 'sqlite') {
    return logicalBackup?.adapter === 'sqlite-v1' && logicalBackup.path
      ? { kind: 'database' as const, service, databasePath: logicalBackup.path }
      : null;
  }
  return { kind: 'database' as const, service,
    ...(retainedBackup?.service === service ? { database: retainedBackup.database } : {}) };
}

/** The exact operands both steps send. Null when the Environment has no own-server runtime to restore on. */
export function deploymentRestoreOperands(
  detail: Pick<
    DeploymentEnvironmentReadDetailV1,
    'environment' | 'runtimeTargetLink'
  >,
  backup: DeploymentRetainedBackup,
  copy?: Readonly<{
    detail: Pick<DeploymentEnvironmentReadDetailV1, 'environment' | 'runtimeTargetLink'>;
    service: string;
    database: string;
    backupOperationId: string;
  }>,
): DeploymentRestoreOperands | null {
  const target = deploymentDataTargetOperands(copy?.detail ?? detail);
  if (!target || !backup.deploymentId || (copy && !detail.runtimeTargetLink)) return null;
  return {
    ...target,
    deploymentId: backup.deploymentId,
    source: {
      kind: 'repository', snapshotId: backup.restoreBackupId,
      ...(copy && detail.runtimeTargetLink ? {
        backupOperationId: copy.backupOperationId,
        origin: { environmentId: detail.environment.id, targetLinkId: detail.runtimeTargetLink.id },
      } : {}),
    },
    ...(copy ? { destination: { kind: 'database', service: copy.service, database: copy.database } } : {}),
  };
}

/** One inventory projection for recovery and read-only preview intent. */
export type DeploymentBackupCaptureChoice = DeploymentRestoreChoice & Readonly<{
  copyFrom: Required<NonNullable<Extract<DeploymentPreviewDataSelectionV1, { kind: 'template' }>['copyFrom']>> | null;
}>;

type DeploymentRestoreInventory = Readonly<{
  snapshots: readonly Readonly<Pick<DeploymentBackupInventoryResultV1['snapshots'][number], 'source' | 'verification'>
    & { snapshot: Readonly<Pick<DeploymentBackupInventoryResultV1['snapshots'][number]['snapshot'], 'snapshotId' | 'time'>> }>[];
}>;

type DeploymentRestoreChoiceInput = Readonly<{
  inventory: DeploymentRestoreInventory;
  target: NonNullable<ReturnType<typeof deploymentDataTargetOperands>>;
  deploymentId?: string | null;
  /** The saved sources whose copies are listed; `all` is the whole Environment's list. */
  sourceIds: readonly string[] | 'all';
  service: string;
  database: string;
  managed?: true;
  backupSources?: readonly DeploymentBackupSourceV1[];
  retainedChoice?: DeploymentRestoreChoice | null;
  receiptChoices?: readonly DeploymentRestoreChoice[];
}>;

export function deploymentBackupCaptureChoices(input: DeploymentRestoreChoiceInput): readonly DeploymentBackupCaptureChoice[] {
  const receipts = new Map(input.receiptChoices?.map(choice => [choice.snapshotId, choice]));
  if (input.retainedChoice) receipts.set(input.retainedChoice.snapshotId, input.retainedChoice);
  const sources = new Map(input.backupSources?.map(source => [source.sourceId, source]));
  const asked = (sourceId: string | undefined) => sourceId !== undefined && input.sourceIds !== 'all' && input.sourceIds.includes(sourceId);
  const listed = input.inventory.snapshots
    .filter(entry => input.sourceIds === 'all' || asked(entry.source?.sourceId))
    .map((entry): DeploymentBackupCaptureChoice => {
    const snapshotId = entry.snapshot.snapshotId;
    const takenAtMs = Date.parse(entry.snapshot.time);
    const verification = entry.verification.kind === 'verified' ? entry.verification : null;
    const run = verification?.backupOperationId;
    const capture = verification?.capture;
    // The copy a restore kept is only the way back from that restore, so nothing new starts from it.
    const copyFrom = !capture && run && !verification?.fromRestore && input.deploymentId && entry.source?.kind === 'dump' && asked(entry.source.sourceId) ? {
      environmentId: input.target.environmentId, targetLinkId: input.target.targetLinkId,
      deploymentId: input.deploymentId, snapshotId, backupOperationId: run,
    } : null;
    const receipt = receipts.get(snapshotId);
    if (!capture && receipt) return { ...receipt, copyFrom };
    const source = entry.source ? sources.get(entry.source.sourceId) : undefined;
    return { snapshotId, takenAtMs, kind: verification?.fromRestore ? 'beforeRestore' : 'scheduled', copyFrom,
      ...(source && source.kind === entry.source?.kind ? { backupSource: source } : {}),
      restore: run ? {
      // An Environment-wide list holds every source's snapshots: each restores into its own service.
      backup: { ...(input.deploymentId ? { deploymentId: input.deploymentId } : {}), restoreBackupId: snapshotId, takenAtMs,
        service: capture?.service ?? source?.service ?? input.service, database: capture?.database ?? input.database, versionLabel: null },
      operands: { ...input.target, ...(input.deploymentId ? { deploymentId: input.deploymentId } : {}),
        source: { kind: 'repository', snapshotId, backupOperationId: run },
        ...(capture && !input.managed ? { destination: { kind: 'freshDatabase', service: capture.service, database: capture.database } } : {}) },
    } : null };
  });
  // A receipt-only capture remains recoverable, but cannot seed a portable copy
  // without the inventory producer's verified run identity.
  const all = input.retainedChoice && !listed.some(choice => choice.snapshotId === input.retainedChoice?.snapshotId)
    ? [{ ...input.retainedChoice, copyFrom: null }, ...listed] : listed;
  return all.sort((left, right) => right.takenAtMs - left.takenAtMs);
}

/** Complete the restore list with exact retained receipts for repository rows which lack a Run. */
export async function loadDeploymentRestoreChoices(input: DeploymentRestoreChoiceInput & Readonly<{
  inventory: DeploymentBackupInventoryResultV1;
  detail: Pick<DeploymentEnvironmentReadDetailV1, 'content' | 'environment' | 'runtimeTargetLink'>;
  controller: DeploymentReadControllerV1;
  demand: DeploymentReadDemandV1;
  signal: AbortSignal;
}>): Promise<readonly DeploymentRestoreChoice[]> {
  const { inventory, detail, controller, demand, signal } = input;
  const sourceIds = input.sourceIds;
  const unknown = new Map<string, number>();
  for (const { snapshot, source, verification } of inventory.snapshots) {
    if (verification.kind !== 'unknown' || snapshot.snapshotId === input.retainedChoice?.snapshotId
      || (sourceIds !== 'all' && (!source || !sourceIds.includes(source.sourceId)))) continue;
    const time = Date.parse(snapshot.time);
    if (Number.isFinite(time)) unknown.set(snapshot.snapshotId, time);
  }
  if (input.managed || !detail.content || unknown.size === 0 || signal.aborted || !isDeploymentReadDemandActiveV1(demand)) {
    return deploymentBackupCaptureChoices(input);
  }
  const history = controller.acquireHistory(input.target.environmentId, { attemptsOnly: true, headersOnly: true }, demand);
  const receiptChoices: DeploymentRestoreChoice[] = [];
  let release = history.release;
  const abort = () => release();
  signal.addEventListener('abort', abort);
  try {
    while (unknown.size && !signal.aborted) {
      await history.refresh();
      const page = history.getSnapshot();
      if (page.status !== 'ready' || !page.value) break;
      for (const header of page.value.items) {
        if (signal.aborted) break;
        if (header.targetLinkId !== input.target.targetLinkId || header.operation === 'teardown') continue;
        // A restore can publish its completed safety copy and lose the computer before settling.
        const lastAtMs = header.operation === 'rollback' && header.settledAtMs === undefined
          ? Infinity : deploymentReceiptAtMs(header);
        if (!Array.from(unknown.values()).some(time => time >= header.requestedAtMs && time <= lastAtMs)) continue;
        const lease = controller.acquireReceipt(input.target.environmentId, header.id, demand);
        release = () => { lease.release(); history.release(); };
        try {
          await lease.refresh();
          const receipt = lease.getSnapshot();
          const capture = receipt.status === 'ready' ? receipt.value?.content?.ownServer?.preMigrationBackup : undefined;
          if (!capture || capture.source.repositoryId !== inventory.repositoryId
            || !unknown.has(capture.source.snapshot.snapshotId)) continue;
          const { snapshotId, time } = capture.source.snapshot;
          const backup = retainedBackupFromSummary({ deploymentId: header.id, targetLinkId: header.targetLinkId,
            backupId: snapshotId, label: time, capture }, null, detail.content.backup);
          if (!backup) continue;
          const operands = deploymentRestoreOperands(detail, backup);
          if (!operands) continue;
          unknown.delete(snapshotId);
          receiptChoices.push({ snapshotId, takenAtMs: backup.takenAtMs,
            kind: header.operation === 'rollback' ? 'beforeRestore' : 'beforeMigration', restore: { backup, operands } });
          if (unknown.size === 0) break;
        } finally {
          lease.release();
          release = history.release;
        }
      }
      // The newest-first history is already older than every snapshot still looking for proof.
      let oldest = Infinity;
      for (const time of unknown.values()) oldest = Math.min(oldest, time);
      if (!unknown.size || signal.aborted || !page.value.hasNextPage
        || (page.value.items.length > 0 && page.value.items.every(header => deploymentReceiptAtMs(header) < oldest))) break;
      history.nextPage();
    }
  } finally {
    signal.removeEventListener('abort', abort);
    history.release();
  }
  return deploymentBackupCaptureChoices({ ...input, receiptChoices });
}

/** The databases a copy of this Environment can fill from a backup: own-server PostgreSQL with the connection a template saved. */
export function deploymentCopyRestoreDatabases(source: Pick<DeploymentEnvironmentReadDetailV1, 'content' | 'runtimeTargetLink'>) {
  const { content, runtimeTargetLink } = source;
  if (!content?.template || (content.definition.kind !== 'stored' && content.definition.kind !== 'repository')
    || runtimeTargetLink?.targetKind !== 'ownServer') return [];
  return content.template.data?.filter(row => row.engine === 'postgres' && row.logicalBackup?.adapter === 'postgres-v1') ?? [];
}

/** A drill can ask for the latest backups, or a single service's restore point. */
export type DeploymentCopyBackupRequest = 'latest' | Readonly<{ service: string; snapshotId: string }>;

/** Those the running Environment's backups copy as a dump, so a copy can open with the latest one chosen. */
export function deploymentCopyLatestBackupServices(source: Pick<DeploymentEnvironmentReadDetailV1, 'content' | 'runtimeTargetLink'>): readonly string[] {
  const backup = source.content?.backup;
  if (!backup || 'notNeeded' in backup || !source.runtimeTargetLink?.activeDeploymentId) return [];
  return deploymentCopyRestoreDatabases(source).map(row => row.service)
    .filter(service => backup.sources.some(saved => saved.kind === 'dump' && saved.service === service));
}

/** Opens Restore; the caller passes the last successful backup it already shows, and whether earlier settings made others. */
export type DeploymentRestoreOpen = (lastBackup: DeploymentBackupHistoryResultV1['lastSuccessfulBackup'] | null, madeEarlier?: boolean) => void;

/**
 * The last successful backup the page already holds from history, as a restore choice before the inventory answers.
 * History doesn't say which source a snapshot is of, so only a lone volume source makes that certain (a dump's engine
 * decides where it restores, and only the inventory names it).
 */
export function deploymentLastBackupChoice(input: Readonly<{
  lastBackup: DeploymentBackupHistoryResultV1['lastSuccessfulBackup'] | null;
  configRevision: number;
  target: NonNullable<ReturnType<typeof deploymentDataTargetOperands>>;
  deploymentId: string;
  backupSources: readonly DeploymentBackupSourceV1[];
}>): DeploymentBackupCaptureChoice | null {
  const { lastBackup, backupSources, target, deploymentId } = input;
  const [source] = backupSources;
  if (!lastBackup || lastBackup.configRevision !== input.configRevision || backupSources.length !== 1 || source?.kind !== 'volume') return null;
  const [choice] = deploymentBackupCaptureChoices({ target, deploymentId, backupSources, sourceIds: 'all', service: source.service, database: '',
    inventory: { snapshots: lastBackup.snapshotIds.map(snapshotId => ({
      snapshot: { snapshotId, time: new Date(lastBackup.completedAt).toISOString() },
      source: { sourceId: source.sourceId, kind: source.kind },
      verification: { kind: 'verified', backupOperationId: lastBackup.operationId, configRevision: lastBackup.configRevision },
    })) } });
  return choice ?? null;
}

/** What the prepare step checked, read from the evidence its Action operation retained. */
export type DeploymentRestorePreparation = Readonly<{
  prepareOperationId: string;
  takenAtMs: number | null;
  destination: DeploymentRestorePreparationV1['prepared']['destination'];
  excludedPostgresSchemas?: DeploymentPostgresBackupScopeV1['excludedSchemas'];
  snapshot: DeploymentNativeSnapshotOfferV1 | null;
  snapshotUnavailable: DeploymentNativeSnapshotUnavailableV1 | null;
  /** The copies of earlier restores that this one removes, newest first. */
  earlierCopies: DeploymentRestorePreparationV1['prepared']['earlierCopies'];
}>;

export function readDeploymentRestorePreparation(
  result: DeploymentBackupRestoreResultV1,
): DeploymentRestorePreparation | null {
  if (result.kind !== 'prepared') return null;
  const evidence = result.evidence;
  const native =
    evidence !== null &&
    typeof evidence === 'object' &&
    !Array.isArray(evidence) &&
    'native' in evidence
      ? evidence.native
      : undefined;
  const parsed = DeploymentRestorePreparationV1Schema.safeParse(native);
  if (!parsed.success) return null;
  const { prepared } = parsed.data;
  const time = (iso: string | undefined) => {
    const at = iso === undefined ? Number.NaN : Date.parse(iso);
    return Number.isFinite(at) ? at : null;
  };
  const snapshot = evidence && typeof evidence === 'object' && !Array.isArray(evidence) && 'snapshot' in evidence
    ? DeploymentNativeSnapshotOfferV1Schema.safeParse(evidence.snapshot) : null;
  if (snapshot && !snapshot.success) return null;
  const unavailable = evidence && typeof evidence === 'object' && !Array.isArray(evidence) && 'snapshotUnavailable' in evidence
    ? DeploymentNativeSnapshotUnavailableV1Schema.safeParse(evidence.snapshotUnavailable) : null;
  return {
    prepareOperationId: result.operationId,
    takenAtMs: time('snapshot' in prepared.source ? prepared.source.snapshot.time : undefined),
    destination: prepared.destination,
    ...('postgresScope' in prepared.source && prepared.source.postgresScope
      ? { excludedPostgresSchemas: prepared.source.postgresScope.excludedSchemas } : {}),
    snapshot: snapshot?.success ? snapshot.data : null,
    snapshotUnavailable: unavailable?.success ? unavailable.data : null,
    earlierCopies: prepared.earlierCopies,
  };
}

/** Refusals that mean the check is no longer current: the person checks again rather than retrying. */
export function isDeploymentRestoreCheckStale(code: string): boolean {
  return (
    code === 'restore_prepare_required' ||
    code === 'stale_input' ||
    code === 'deployment_conflict'
  );
}
