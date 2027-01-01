import type { HostedDeploymentReviewV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ActionFailureCauseV1Schema, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentHeaderV1, DeploymentReceiptHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentHostedPreviewReadinessV1, readDeploymentManagedPreviewRuntimeV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import type { DeploymentPostgresBackupScopeV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { DeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentSourceLabelV1';
import type { DeploymentBackupRestoreResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import { PrivateBrokerDeploymentEffectReviewV1Schema, type PrivateBrokerDeploymentEffectIntentV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import type { DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { isPrivateBrokerCredentialResourceId } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { DEPLOYMENT_TEARDOWN_STEPS_V1, type DeploymentTeardownContentV1 } from '@happier-dev/protocol/deployments/deploymentTeardownContentV1';
import { isNativeDeploymentPromotionSourceV1, OWN_SERVER_MIGRATION_BACKUP_STEP_ID_V1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentEnvironmentContentV1, DeploymentMachineResultV1, DeploymentTargetLinkHeaderV1, DeploymentReceiptFailureV1, DeploymentReceiptDetailV1, DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentHealthSavedCheckCauseV1, isDeploymentServiceRunningWithoutCheckV1, type DeploymentEnvironmentReadDetailV1,
  type DeploymentHealthLeadingCauseV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { resolveWorkStatusTone, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import type { ActionActorV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { t } from '@/text';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { DeploymentActorPresentation } from './useDeploymentActorPresentations';
import { readDeploymentRefusal } from './deploymentActionOutcome';
import type { DeploymentFailureRecoveryPresentationV1, DeploymentRefusalRequestV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { readDeploymentFailureRecoveryText, readDeploymentRefusalRecoveryText } from './deploymentRecoveryText';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { isMachineOnline } from '@/utils/sessions/machineUtils';
import { joinList } from '@/utils/text/joinList';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { DEPLOYMENT_TARGET_REQUIRES_REPOSITORY_DEFINITION, type PublishTargetRecommendationInput } from '@happier-dev/protocol/deployments/resolvePublishTargetRecommendation';
import { deploymentRevisionLabelV1 as deploymentRevisionLabel, readDeploymentServerJoinV1, type DeploymentServerJoinV1 } from '@happier-dev/deployments';
import { deploymentReceiptTitleV1, deploymentSettledReceiptStateV1 as deploymentSettledReceiptState } from '@happier-dev/deployment-protocol/v1';
export { deploymentRevisionLabel, deploymentSettledReceiptState };

export function formatDeploymentBackupExcludedSchemas(schemas: DeploymentPostgresBackupScopeV1['excludedSchemas'] | undefined): string | undefined {
  if (!schemas?.length) return undefined;
  return t('projects.deployments.backupExcludedSchemas', { schemas: schemas.map(({ name, projectObjectCount }) => projectObjectCount > 0
    ? t('projects.deployments.backupExcludedSchemaObjects', { name, count: projectObjectCount }) : name).join(', ') });
}

/** Read failures carry Home transport and authority codes from their owners. */
export function deploymentReadIssue(code: string | null | undefined): 'homeUnreachable' | 'withdrawn' | 'readFailed' {
  switch (code) {
    case 'home_unreachable':
    case 'server_unreachable':
      return 'homeUnreachable';
    case 'access_denied':
    case 'deployment_access_denied':
    case 'source_access_denied':
    case 'authority_changed':
      return 'withdrawn';
    default:
      return 'readFailed';
  }
}

/** The Action's reason remains visible beside the next useful step; this never retries or re-authorizes. */
export function deploymentActionRefusalRemedy(code: string, definition?: PublishTargetRecommendationInput['definition'],
  platformCount = 1): string {
  if (code === 'deployment_conflict' || code === 'host_retired' || code === 'action_account_scope_changed')
    return t('projects.deployments.copy.refresh');
  if (code === DEPLOYMENT_TARGET_REQUIRES_REPOSITORY_DEFINITION) {
    if (definition && 'from' in definition) {
      if (definition.from === 'catalogApp') return t('projects.deployments.recommendation.catalogRequiresRepository');
      if (definition.from === 'folder') return t('newApp.deploy.cantRunStored');
    }
    return t(platformCount > 1 ? 'projects.deployments.recommendation.requiresRepositoryMany'
      : 'projects.deployments.recommendation.requiresRepository');
  }
  switch (readDeploymentRefusal(code).reason) {
    case 'permission': return t('projects.deployments.copy.permission');
    case 'machine': return t('projects.deployments.copy.machine');
    case 'repository': return t('projects.deployments.copy.repository');
    case 'unsupported': return t('projects.deployments.copy.unsupported');
    case 'other': return readDeploymentReadRefusalRecovery(code)?.remedy ?? t('projects.deployments.copy.retry');
  }
}

/** The provider reports its missing token permission separately from Home access. */
export function readDeploymentConnectionPermissionRemedy(code: string | undefined, details: unknown): string | null {
  if (code !== 'cloudflare_builds_configuration_edit_required' && code !== 'credential_unavailable') return null;
  const permission = isRecord(details) ? details.requiredPermission : undefined;
  const requiredPermission = typeof permission === 'string' && permission.trim() ? permission
    : code === 'cloudflare_builds_configuration_edit_required' ? 'Workers Builds Configuration (Edit)' : null;
  return requiredPermission ? t('projects.deployments.platformLink.connectionRequiresPermission', { permission: requiredPermission }) : null;
}

type ReceiptState = DeploymentReceiptHeaderV1['state'];

/** Both entry points present a release its Promote owner can review. */
export function readDeploymentPromotionTarget(
  receipt: Pick<DeploymentReceiptDetailV1, 'deployment' | 'content'>,
  environment: DeploymentEnvironmentReadDetailV1 | null,
  providerPromote: Readonly<{ consequence: string | null }> | undefined | null,
) {
  if (environment?.environment.capabilities.deploy !== true) return null;
  const { content, deployment } = receipt;
  if (content.platform) {
    return providerPromote && deployment.state === 'succeeded' && content.platform.observation.providerDeploymentId
      ? { kind: 'platform' as const, consequence: providerPromote.consequence } : null;
  }
  return isNativeDeploymentPromotionSourceV1({ state: deployment.state, hasImages: content.images.length > 0 })
    ? { kind: 'ownServer' as const } : null;
}

/** A receipt's state through the one Work status owner: the glyph and tone every Work row uses. */
export function deploymentWorkStatus(receiptState: ReceiptState): WorkStatusPresentation {
  const state = deploymentSettledReceiptState(receiptState);
  return resolveWorkStatusTone({ kind: 'deployment', facts: { state, word: deploymentStateLabel(state) } });
}

export function deploymentStepLabel(step: DeploymentStepV1): string {
  return step.id === OWN_SERVER_MIGRATION_BACKUP_STEP_ID_V1
    ? t('projects.deployments.backupBeforeMigrationStep') : step.label;
}

/** One step's state through the same owner. */
export function deploymentStepWorkStatus(step: DeploymentStepV1): WorkStatusPresentation {
  return resolveWorkStatusTone({ kind: 'deployment', facts: { state: step.state, word: deploymentStepLabel(step) } });
}

const BACKUP_CREDENTIAL_LABEL: Readonly<Record<string, 'credentialAccessKeyId' | 'credentialSecretAccessKey'
  | 'credentialRepositoryPassword' | 'credentialSessionToken' | 'credentialSshPrivateKey'>> = {
  accessKeyId: 'credentialAccessKeyId', secretAccessKey: 'credentialSecretAccessKey',
  repositoryPassword: 'credentialRepositoryPassword', sessionToken: 'credentialSessionToken', sshPrivateKey: 'credentialSshPrivateKey',
};

/** A backup credential role by its name ("Repository password"), never its key, wherever a role is said. */
export function deploymentBackupCredentialLabel(role: string): string {
  return t(`projects.deployments.settingsSections.${BACKUP_CREDENTIAL_LABEL[role] ?? 'credentialRepositoryPassword'}`);
}

export function deploymentStateLabel(state: ReceiptState): string {
  switch (state) {
    case 'queued':
      return t('projects.deployments.stateQueued');
    case 'running':
      return t('projects.deployments.stateRunning');
    case 'running_unverified':
      return t('projects.deployments.stateUnverified');
    case 'succeeded':
      return t('projects.deployments.stateSucceeded');
    case 'failed':
      return t('projects.deployments.stateFailed');
    case 'cancelled':
      return t('projects.deployments.stateCancelled');
    case 'skipped':
      return t('projects.deployments.stateSkipped');
    case 'outcome_unknown':
      return t('projects.deployments.stateUnknown');
  }
}

/** A Machine's reachability verdict for `useServerScopedMachine`'s selector: null while it is not known here. */
export const readDeploymentMachineOnline = (machine: Machine | null): boolean | null =>
  machine ? isMachineOnline(machine) : null;

/** When an offline Machine stopped answering (its last active timestamp), or null if online or unknown. */
export const readDeploymentMachineOfflineSinceMs = (machine: Machine | null): number | null =>
  machine && !isMachineOnline(machine) && typeof machine.activeAt === 'number' && machine.activeAt > 0
    ? machine.activeAt
    : null;

/** Format a timestamp as 24-hour "HH:MM" for the in-sheet offline state line ("since 10:10"). */
export function formatDeploymentClockTime(atMs: number): string {
  const date = new Date(atMs);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** An operation by its name, for History's narrowing and anywhere a receipt's kind is said. */
export function deploymentOperationLabel(operation: DeploymentReceiptHeaderV1['operation']): string {
  switch (operation) {
    case 'deploy': return t('projects.deployments.receipt.operationDeploy');
    case 'rollback': return t('projects.deployments.receipt.operationRollback');
    case 'promote': return t('projects.deployments.receipt.operationPromote');
    case 'teardown': return t('projects.deployments.receipt.operationTeardown');
  }
}

type ReceiptOperation = DeploymentReceiptHeaderV1['operation'];

/** An own server records these in its activation phase, although the version had started. */
const ACTIVATION_HEALTH_FAILURE_CODES: ReadonlySet<string> = new Set(['deployment_health_check_failed', 'deployment_health_failed']);

/**
 * What failed, from the receipt's recorded operation and phase; a receipt that recorded no cause says only that
 * its operation failed. Every operation in the protocol's vocabulary names itself here, never as "the deploy".
 */
export function deploymentFailureTitle(failure: DeploymentReceiptFailureV1 | null, operation: ReceiptOperation = 'deploy'): string {
  if (failure?.code === 'deployment_activation_not_observed') return t('projects.deployments.failureInterrupted');
  if (failure?.code === 'deployment_migration_failed') return t('projects.deployments.failureMigration');
  // A platform records every failed deploy here, a broken build included, so only a health check's own code names one.
  if (failure?.phase === 'observe' && operation !== 'teardown' && !failure.code.includes('health')) {
    return deploymentFailureTitle(null, operation);
  }
  const phase = failure?.phase === 'activate' && [failure.code, failure.failureCause?.errorCode]
    .some(code => code != null && ACTIVATION_HEALTH_FAILURE_CODES.has(code)) ? 'observe' : failure?.phase;
  switch (operation) {
    // A rollback brings back a version that served before, so it never reads as "the new version" or "the deploy".
    case 'rollback':
      switch (phase) {
        case 'activate': return t('projects.deployments.failureRollbackActivate');
        case 'observe': return t('projects.deployments.failureRollbackObserve');
        case 'admission': return t('projects.deployments.failureRollbackAdmission');
        case 'source':
        case 'build':
        case 'restore':
        case 'cleanup': return deployFailureTitle(phase);
        default: return t('projects.deployments.failureRollbackGeneric');
      }
    // A promotion reuses built images, so its activation and health check read like a deploy's; the rest is its own.
    case 'promote':
      switch (phase) {
        case 'activate':
        case 'observe':
        case 'restore': return deployFailureTitle(phase);
        case 'admission': return t('projects.deployments.receipt.failurePromoteAdmission');
        default: return t('projects.deployments.receipt.failurePromote');
      }
    // Stopping and removing has no new version; it either never started or did not finish.
    case 'teardown':
      return phase === 'admission'
        ? t('projects.deployments.receipt.failureRemoveAdmission') : t('projects.deployments.receipt.failureRemove');
    case 'deploy':
      return deployFailureTitle(phase);
  }
}

export function presentDeploymentRestoreReceiptGuidance(
  result: Pick<Exclude<DeploymentBackupRestoreResultV1, { kind: 'prepared' }>, 'kind' | 'nextAction'>,
  code: string,
  evidence: Readonly<Record<string, unknown>> | null,
) {
  const snapshotIncomplete = result.kind === 'recoveryRequired' && code === 'restore_snapshot_incomplete';
  const points: string[] = [];
  if (result.nextAction === 'inspectManagedDatabase') {
    points.push(t('projects.deployments.receipt.restoreInspectManagedDatabase'));
  } else if (result.kind === 'notActivated' && result.nextAction === 'checkServiceHealth') {
    points.push(t('projects.deployments.restoreCheckWriters'));
  } else if (result.kind === 'notActivated' && result.nextAction === 'retryFreshDatabaseRestore') {
    points.push(t('projects.deployments.settingsSections.restoreExtended.freshRetry'));
  }
  if (snapshotIncomplete && isRecord(evidence?.safetyBackup) && evidence.safetyBackup.kind === 'verified') {
    points.push(t('projects.deployments.receipt.restoreSafetyBackupRetained'));
  }
  const details = Array.isArray(evidence?.accessNotRestored) ? evidence.accessNotRestored.map(String) : [];
  const managed = isRecord(evidence?.destination) && evidence.destination.adapter === 'managed-postgres-v1';
  // Said when a difference was found, or when a lost answer can hide one.
  if (details.length > 0 || (managed && result.kind === 'recoveryRequired' && code === 'outcome_unknown')) {
    points.push(t('projects.deployments.receipt.restoreAccessNotReturned'));
  }
  const notStarted = result.kind === 'restored' && Array.isArray(evidence?.notStarted) ? evidence.notStarted.map(String) : [];
  return {
    details,
    notStarted,
    title: snapshotIncomplete ? t('projects.deployments.receipt.restoreSnapshotIncompleteTitle')
      : notStarted.length > 0 ? t('projects.deployments.restoreNotStarted', { services: joinList(notStarted) }) : undefined,
    // A managed database is restored in place: only what the backup holds is replaced.
    reason: snapshotIncomplete || (managed && result.kind === 'restored') ? t('projects.deployments.receipt.restoreSnapshotIncompleteReason') : undefined,
    points: points.length > 0 ? points.map(point => [point]) : undefined,
  };
}

const DEPLOYMENT_FAILED_CODE = 'deployment_failed';
/** The receipt phases that have their own failure words; any other phase keeps the code's recovery. */
const PHASE_TITLED = { source: true, build: true, activate: true, observe: true, restore: true, cleanup: true, admission: true } as const;

function deployFailureTitle(phase: DeploymentReceiptFailureV1['phase'] | undefined): string {
  switch (phase) {
    case 'source':
      return t('projects.deployments.failureSource');
    case 'build':
      return t('projects.deployments.failureBuild');
    case 'activate':
      return t('projects.deployments.failureActivate');
    case 'observe':
      return t('projects.deployments.failureObserve');
    case 'restore':
      return t('projects.deployments.failureRestore');
    case 'cleanup':
      return t('projects.deployments.failureCleanup');
    case 'admission':
      return t('projects.deployments.failureAdmission');
    default:
      return t('projects.deployments.failureGeneric');
  }
}

type KnownMachineName = (machineId: string) => string | null;

/** The servers by name ("vps-2 and vps-3"), or null while one of them has no name here. */
function knownMachineNames(machineIds: readonly string[], machineName: KnownMachineName | undefined): string | null {
  const names = machineIds.flatMap(machineId => machineName?.(machineId) ?? []);
  return names.length > 0 && names.length === machineIds.length ? joinList(names) : null;
}

/** What became of adding a server, by name where it is known ("Added vps-3", "Couldn’t add vps-3"). */
export function deploymentServerJoinTitle(join: DeploymentServerJoinV1, machineName?: KnownMachineName): string {
  const server = knownMachineNames(join.machineIds, machineName);
  if (join.outcome === 'succeeded') return server ? t('projects.deployments.receipt.addedServer', { server }) : t('projects.deployments.receipt.addedAServer');
  return server ? t('projects.deployments.receipt.couldntAddServer', { server }) : t('projects.deployments.receipt.couldntAddAServer');
}

/** Where the app was left running; null when the receipt does not show it. */
export function deploymentServerJoinKeepsRunning(join: DeploymentServerJoinV1, machineName: KnownMachineName | undefined): string | null {
  const servers = knownMachineNames(join.servingMachineIds, machineName);
  return servers ? t('projects.deployments.receipt.keepsRunningOn', { servers }) : null;
}

/**
 * What a history row says after its title: the recorded cause when available, or the failed step's title.
 * Healthy settled says nothing.
 */
export function deploymentHistoryLead(
  receipt: Pick<DeploymentReceiptHeaderV1, 'state' | 'operation'>,
  failure: DeploymentReceiptFailureV1 | null | undefined,
): Readonly<{ tone: 'danger' | 'warning' | null; text: string }> | null {
  if (receipt.state === 'failed' && failure) {
    // The catch-all code says only that it failed; the step it failed at says more (R6 D13: "The build failed").
    const remedy = failure.code === DEPLOYMENT_FAILED_CODE && failure.phase in PHASE_TITLED ? undefined
      : readDeploymentRefusalRecovery(failure.code, failure)?.remedy;
    const join = readDeploymentServerJoinV1(receipt);
    // Adding the server was all it had to do: the row's title already says that this failed.
    const text = remedy ?? (!join ? deploymentFailureTitle(failure, receipt.operation)
      : join.sameRelease ? deploymentStateLabel(receipt.state) : deploymentServerJoinTitle(join));
    return { tone: 'danger', text };
  }
  if (receipt.state === 'outcome_unknown' && failure?.code === 'deployment_activation_not_observed') {
    return deploymentStateNotice(receipt.state, failure);
  }
  return deploymentRailState(deploymentSettledReceiptState(receipt.state));
}

/**
 * What a History attempt deployed, in words: its commit subject. Its title is the revision label and that subject
 * ("015fda9 · fix: menu"); a card already titled by the revision ("Deploying 015fda9") reads only the subject, and
 * says nothing more when there is none (DR4 D4).
 */
export function deploymentHistorySubject(
  attempt: Readonly<{ title?: string | undefined; source?: DeploymentReviewRevisionV1 | null | undefined }>,
): string | null {
  if (attempt.source?.kind === 'repository' && attempt.source.subject?.trim()) return attempt.source.subject.trim();
  const title = attempt.title?.trim() || null;
  const label = attempt.source ? deploymentRevisionLabel(attempt.source) : null;
  if (title === null || label === null) return title;
  if (title === label) return null;
  return title.startsWith(`${label} · `) ? title.slice(label.length + 3) : title;
}

const receiptTitleCopy = {
  headline: t,
  state: deploymentStateLabel,
};

/** A native volume by the name its Compose file gives it, never Compose's `happier-<id>_` project prefix (R15-D9). */
export function deploymentVolumeDisplayName(name: string): string {
  return name.replace(/^happier-[0-9a-f]+_/, '');
}

/** Unnamed image data (Docker's anonymous volume) has only its engine id; its first 12 characters tell several apart. */
const unnamedVolumeId = (name: string) => name.slice(0, 12);

/** A reviewed volume as the person reads it: its own name, or unnamed image data with its short id. */
export function deploymentVolumeLabel(volume: Readonly<{ name: string; anonymous?: true }>): string {
  return volume.anonymous ? t('projects.deployments.unnamedVolume', { id: unnamedVolumeId(volume.name) })
    : deploymentVolumeDisplayName(volume.name);
}

/** What the person types to delete a volume: its own name, or an unnamed volume's short id. */
export function deploymentVolumeConfirmationText(volume: Readonly<{ name: string; anonymous?: true }>): string {
  return volume.anonymous ? unnamedVolumeId(volume.name) : deploymentVolumeDisplayName(volume.name);
}

/**
 * What a removal did to each volume: the Machine's proofs say what is gone or kept; a volume no proof mentions
 * reads by the disposition the person chose.
 */
export function deploymentRemovalVolumes(
  teardown: DeploymentTeardownContentV1,
  machineName: (machineId: string) => string,
): Readonly<{ deleted: readonly string[]; kept: readonly string[] }> {
  const deleted: string[] = [];
  const kept: string[] = [];
  for (const resource of teardown.resources) {
    if (resource.kind !== 'data') continue;
    const proved = teardown.proofs
      .filter(proof => resource.machineId === undefined || proof.machineId === resource.machineId)
      .flatMap(proof => proof.resources)
      .filter(entry => entry.resourceId === resource.id).map(entry => entry.disposition);
    const gone = proved.includes('absent') || (proved.length === 0 && resource.disposition === 'remove');
    const name = deploymentVolumeDisplayName(resource.id);
    (gone ? deleted : kept).push(teardown.machines.length > 1 && resource.machineId
      ? name + ' · ' + machineName(resource.machineId)
      : name);
  }
  return { deleted, kept };
}

/**
 * A removal's settled steps, read from its own signed proofs in their removal order ("Stopped and removed its
 * services", "Checked what was removed and what was kept"): a native removal records no deploy steps of its own.
 * Several Machines name theirs on each step. Empty when the removal carries no proofs.
 */
export function deploymentRemovalSteps(
  teardown: DeploymentTeardownContentV1 | undefined,
  machineName: (machineId: string) => string,
): readonly DeploymentStepV1[] {
  if (!teardown || teardown.proofs.length === 0) return [];
  const several = new Set(teardown.proofs.map(proof => proof.machineId)).size > 1;
  return teardown.machines.flatMap(member => DEPLOYMENT_TEARDOWN_STEPS_V1.flatMap(step => {
    const proof = teardown.proofs.find(candidate => candidate.machineId === member.machineId && candidate.step === step);
    if (!proof) return [];
    const label = t(`projects.deployments.removalSteps.${step}`);
    return [{ id: `teardown.${member.machineId}.${step}`, state: proof.state,
      label: several ? [label, machineName(member.machineId)].join(' · ') : label }];
  }));
}

/**
 * An Environment by its Project and its own name ("Team Wiki Production"), so two Productions read apart. The
 * Environment alone when the Project is unknown or already says it; null until either name is known.
 */
export function deploymentEnvironmentSubject(
  projectName: string | null | undefined,
  environmentName: string | null | undefined,
): string | null {
  const environment = environmentName?.trim() || null;
  const project = projectName?.trim() || null;
  if (!environment) return null;
  if (!project || project.localeCompare(environment, undefined, { sensitivity: 'accent' }) === 0) return environment;
  return t('projects.deployments.environmentInProject', { project, environment });
}

/**
 * A settled removal is titled by what it removed ("Team Wiki Production removed"), never by the commit it last ran.
 * `subject` is `deploymentEnvironmentSubject`'s reading; the page header, its tab and the History row all read here.
 */
export function deploymentReceiptPageTitle(
  receipt: Pick<DeploymentReceiptHeaderV1, 'state' | 'operation'>,
  revisionLabel: string | null,
  subject: string | null | undefined,
): string {
  return deploymentRemovalTitle(receipt, subject) ?? deploymentReceiptTitle(receipt, revisionLabel);
}

/** A settled removal's title by what it removed, or null for any other receipt or while nothing names it yet. */
export function deploymentRemovalTitle(
  receipt: Pick<DeploymentReceiptHeaderV1, 'state' | 'operation'>,
  subject: string | null | undefined,
): string | null {
  return receipt.operation === 'teardown' && receipt.state === 'succeeded' && subject
    ? t('projects.deployments.removedOutcomeTitle', { name: subject }) : null;
}

/**
 * The deploy card's words for the attempt it carries (lab siaR3 Q8, owner 11-28): History's own title for it ("Deploying
 * 7f3e2b1") with the commit subject while it runs; once it failed, the operation's failure title with its cause. One
 * owner for the Environment page's card and Deploy an app's card (lab deploy-target-step-1129 dt8 hand-off).
 */
export function deploymentCardRunWords(
  latest: (Pick<DeploymentReceiptHeaderV1, 'state' | 'operation'> & Parameters<typeof deploymentHistorySubject>[0]) | null,
  kind: 'running' | 'failed',
  failure: DeploymentReceiptFailureV1 | null | undefined,
  machineName?: KnownMachineName,
): Readonly<{ title: string; lead: string | null }> {
  if (kind === 'running') return {
    title: latest?.source ? deploymentReceiptTitle(latest, deploymentRevisionLabel(latest.source))
      : t('projects.deployments.overviewStatus.deployingTitle'),
    lead: latest ? deploymentHistorySubject(latest) : null,
  };
  const lead = latest && failure ? deploymentHistoryLead(latest, failure)?.text : undefined;
  const join = latest && readDeploymentServerJoinV1(latest);
  if (join) {
    const title = deploymentServerJoinTitle(join, machineName);
    const keepsRunning = deploymentServerJoinKeepsRunning(join, machineName);
    const reason = lead === deploymentStateLabel('failed') || lead === deploymentServerJoinTitle(join) ? null : lead;
    return join.sameRelease ? { title, lead: reason ?? keepsRunning }
      : { title: deploymentFailedAttemptTitle(latest.operation), lead: reason ?? title };
  }
  return {
    title: deploymentFailedAttemptTitle(latest?.operation),
    lead: lead && lead !== t('projects.deployments.failureGeneric') ? lead : null,
  };
}

function deploymentFailedAttemptTitle(operation: DeploymentReceiptHeaderV1['operation'] | undefined): string {
  return operation === 'rollback' ? t('projects.deployments.rollbackFailedTitle')
    : operation === 'deploy' ? t('projects.deployments.deployFailedTitle')
      : t('projects.deployments.overviewStatus.latestFailedTitle');
}

export function deploymentReceiptTitle(
  receipt: Parameters<typeof deploymentReceiptTitleV1>[0],
  revisionLabel: string | null,
  machineName?: KnownMachineName,
): string {
  const join = readDeploymentServerJoinV1(receipt);
  if (join?.sameRelease) return deploymentServerJoinTitle(join, machineName);
  return deploymentReceiptTitleV1(receipt, revisionLabel, receiptTitleCopy);
}

/** The one sentence a non-settled or uncertain receipt owes the person; healthy settled receipts say nothing. */
export function deploymentStateNotice(
  state: ReceiptState,
  failure?: DeploymentReceiptFailureV1 | null,
): Readonly<{ tone: 'warning' | 'danger'; text: string }> | null {
  switch (state) {
    case 'outcome_unknown': {
      if (failure?.code === 'deployment_activation_not_observed') return { tone: 'warning', text: deploymentFailureTitle(failure) };
      // A recorded typed cause (T2-RECEIPT) gets the recovery owner's remedy; without one, check the Machine first.
      const cause = failure?.failureCause?.errorCode;
      const recovery = cause ? readDeploymentRefusalRecoveryText(cause) : null;
      return { tone: 'warning', text: recovery?.remedy ?? t('projects.deployments.unknownBody') };
    }
    case 'running_unverified':
      return {
        tone: 'warning',
        text: t('projects.deployments.unverifiedBody'),
      };
    default:
      return null;
  }
}

/**
 * One Environment's state in every list of Environments (rail, Projects tree, Services, chooser, counts), the
 * Environment page's attention order in small (D11): a failed, unknown or working latest attempt speaks first;
 * then live health, which says Down or Degraded over a settled receipt. A version with no health check is quiet
 * here: the Overview's Health says it once, with its action (R15-D1). One rule, so a list never disagrees with the page.
 */
export function deploymentEnvironmentRowState(item: EnvironmentHealthPresentationInput & Readonly<{
  currentDeployment?: (Pick<DeploymentReceiptHeaderV1, 'state'> & Partial<Pick<DeploymentReceiptHeaderV1, 'id' | 'operation'>>
    & Readonly<{ failedServerJoin?: true }>) | null;
  runtimeTargetLink?: Pick<DeploymentTargetLinkHeaderV1, 'activeDeploymentId'> | null;
}>): Readonly<{ tone: 'danger' | 'warning' | null; text: string; causeTitle?: string }> | null {
  const latest = item.currentDeployment ?? null;
  const state = latest?.state ?? null;
  const servingId = item.runtimeTargetLink?.activeDeploymentId;
  // While an earlier version keeps serving, the attempt failed and not the Environment: the row's end keeps its short word
  // in amber and its second line says what couldn't be done. That version being down comes first.
  if (state === 'failed' && servingId && servingId !== latest?.id) {
    if (deploymentHealthFact(item.healthAggregate).tone !== 'danger') {
      return { tone: 'warning', text: deploymentStateLabel(state), causeTitle: latest?.failedServerJoin
        ? t('projects.deployments.receipt.couldntAddAServer') : deploymentFailedAttemptTitle(latest?.operation) };
    }
  } else if (state === 'failed' || state === 'outcome_unknown' || state === 'queued' || state === 'running') return deploymentRailState(state);
  const { fact, causeTitle } = deploymentEnvironmentHealthPresentation(item);
  if (fact.tone) return { tone: fact.tone === 'danger' ? 'danger' : 'warning', text: fact.value,
    ...(causeTitle ? { causeTitle } : {}) };
  return state ? deploymentRailState(state) : null;
}

/**
 * Whether a version runs on the Environment's present link: the fact its page reads. The latest receipt can be a removal
 * or belong to an earlier link, so it answers only while the link wasn't read.
 */
export function deploymentEnvironmentRunsVersion(item: Readonly<{
  currentDeployment?: Pick<DeploymentReceiptHeaderV1, 'state'> | null;
  runtimeTargetLink?: Pick<DeploymentTargetLinkHeaderV1, 'activeDeploymentId'> | null;
}>): boolean {
  if (item.runtimeTargetLink !== undefined) return item.runtimeTargetLink?.activeDeploymentId !== undefined;
  return Boolean(item.currentDeployment);
}

/** A list's quiet State word for a settled deploy: a version running without a health check was still deployed. */
export function deploymentSettledStateLabel(state: ReceiptState): string {
  return deploymentStateLabel(deploymentSettledReceiptState(state));
}

type HealthAggregate = NonNullable<DeploymentEnvironmentDetailV1['healthAggregate']>;
type HealthEvidence = Pick<HealthAggregate, 'status'> & Partial<Pick<HealthAggregate, 'members' | 'primarySavedCheck' | 'savedChecksUnavailable'>>;

/** Only current native evidence can confirm that a running service lacks a check. */
export function deploymentEnvironmentHealthKind(
  health: HealthEvidence | null | undefined,
): HealthAggregate['status'] | 'unchecked' {
  if (!health) return 'unknown';
  if (health.status !== 'unknown') return health.status;
  const unresolved = health.members?.flatMap(member => member.evidence.filter(evidence => evidence.status === 'unknown'));
  return unresolved?.length && unresolved.every(evidence => evidence.role === 'runtime' && evidence.source === 'native'
    && isDeploymentServiceRunningWithoutCheckV1(evidence.status, evidence.reason)) ? 'unchecked' : 'unknown';
}

/**
 * What the rail says about an Environment's latest attempt (lab d1 rail): trouble only when there is
 * trouble, and work in progress by name. A settled success or cancellation says nothing.
 */
export function deploymentRailState(
  state: ReceiptState,
): Readonly<{ tone: 'danger' | 'warning' | null; text: string }> | null {
  switch (state) {
    case 'failed':
      return { tone: 'danger', text: deploymentStateLabel(state) };
    // A row's end is narrow (a column row keeps its name first): an unknown outcome says its short word there, so
    // neither the word nor the name is cut ("Runnin…", PAGE-ACCEPT-176 R2-D13); the page keeps the full label.
    case 'outcome_unknown':
      return { tone: 'warning', text: t('projects.deployments.stateUnknownShort') };
    case 'queued':
    case 'running':
      return { tone: null, text: deploymentStateLabel(state) };
    // Health is the Environment's one fact (its Overview); a version without a health check is no trouble in a row.
    case 'running_unverified':
    case 'succeeded':
    case 'cancelled':
    case 'skipped':
      return null;
  }
}

export function deploymentMachineHealthLabel(
  result: Pick<DeploymentMachineResultV1, 'health'>,
): string {
  switch (result.health) {
    case 'healthy':
      return t('projects.deployments.healthHealthy');
    case 'unhealthy':
      return t('projects.deployments.healthUnhealthy');
    case 'unverified':
      return t('projects.deployments.healthUnverified');
    case 'unknown':
      return t('projects.deployments.healthUnknown');
  }
}

/** How long it ran, from the receipt's own timestamps; null while it has not both started and settled. */
/** When a deploy happened, as every surface says it: when it settled, else when it started, else when it was asked for. */
export function deploymentReceiptAtMs(
  receipt: Pick<DeploymentReceiptHeaderV1, 'requestedAtMs' | 'startedAtMs' | 'settledAtMs'>,
): number {
  return receipt.settledAtMs ?? receipt.startedAtMs ?? receipt.requestedAtMs;
}

export function deploymentDurationMs(
  receipt: DeploymentReceiptHeaderV1,
): number | null {
  return receipt.startedAtMs !== undefined && receipt.settledAtMs !== undefined
    ? Math.max(0, receipt.settledAtMs - receipt.startedAtMs)
    : null;
}

/** What defines what runs: the repository's Compose file path, or Happier's stored definition. */
export function deploymentDefinitionLabel(
  content: DeploymentEnvironmentContentV1,
): string | null {
  return content.definition.kind === 'stored' ? null : content.definition.compose?.path ?? null;
}

/** How an Environment runs on a Machine, in the one word its page and every row say. */
export function deploymentStrategyLabel(railpack: boolean): string {
  return railpack ? 'Railpack' : t('projects.deployments.compose');
}

/** Whether this Environment can configure PR previews, and whether its template is enabled. */
export function deploymentPreviewAvailability(
  detail: Pick<DeploymentEnvironmentReadDetailV1, 'environment' | 'content'>,
): 'preview' | 'needsRepository' | 'on' | 'off' {
  if (detail.environment.purpose === 'preview') return 'preview';
  if (detail.content?.definition.kind !== 'repository') return 'needsRepository';
  return detail.content.previewTemplate?.enabled === true ? 'on' : 'off';
}

type PreviewRuntimeUnavailable = 'branchVariablesUnsupported' | 'needsController' | 'needsGitConnection';
type PreviewSettingsRuntime =
  | { kind: 'ownServer' }
  | { kind: 'vercel'; previewsAutoDeploy: boolean }
  | { kind: 'unavailable'; reason: PreviewRuntimeUnavailable };

export function readDeploymentPreviewSettingsRuntime(
  detail: Pick<DeploymentEnvironmentReadDetailV1, 'environment' | 'runtimeTargetLink' | 'targetLinks'>,
  targetLinkId = detail.environment.runtimeTargetLinkId ?? detail.runtimeTargetLink?.id,
): PreviewSettingsRuntime {
  const linked = detail.targetLinks.find(row => row.targetLink.id === targetLinkId);
  const target = linked?.targetLink ?? (detail.runtimeTargetLink?.id === targetLinkId ? detail.runtimeTargetLink : null);
  if (!target) return { kind: 'ownServer' };
  const runtime = readDeploymentManagedPreviewRuntimeV1(target);
  if (runtime === 'ownServer') return { kind: runtime };
  if (runtime === null) return { kind: 'unavailable', reason: 'branchVariablesUnsupported' };
  const readiness = readDeploymentHostedPreviewReadinessV1(detail.environment, linked?.content ?? undefined);
  if (readiness.kind !== 'ready') return { kind: 'unavailable', reason: readiness.kind };
  return { kind: runtime, previewsAutoDeploy: readiness.provider.preparedNative.previewsAutoDeploy === true };
}

export function previewRuntimeUnavailableMessage(reason: PreviewRuntimeUnavailable) {
  switch (reason) {
    case 'branchVariablesUnsupported': return t('projects.deployments.settingsSections.previewsBranchVariablesUnsupported');
    case 'needsController': return t('projects.deployments.settingsSections.previewsVercelNeedsController');
    case 'needsGitConnection': return t('projects.deployments.settingsSections.previewsVercelNeedsGitConnection');
  }
}

/** A Team's platform deployed without a Machine: the Home refuses its logs and variable changes to everybody. */
export function isTeamPlatformWithoutMachine(detail: Pick<DeploymentEnvironmentReadDetailV1, 'environment' | 'runtimeTargetLink'> | null | undefined): boolean {
  return detail?.environment.controllerMachineId === null && detail.environment.owner.kind === 'team'
    && detail.runtimeTargetLink?.source.kind === 'plugin';
}

export function readHostedDeploymentTarget(
  detail: Pick<DeploymentEnvironmentReadDetailV1, 'environment' | 'runtimeTargetLink' | 'targetLinks' | 'hostedBrokerEntry'> | null | undefined,
  targetLinkId = detail?.runtimeTargetLink?.id,
  operation?: PrivateDeploymentReview,
  facts?: Readonly<{ source?: ProjectSourceV1 | null; priorDeployment?: HostedDeploymentReviewV1['priorDeployment'] }>,
) {
  if (detail?.environment.controllerMachineId !== null || !targetLinkId) return null;
  const selected = detail.targetLinks.find(link => link.targetLink.id === targetLinkId);
  const principal = selected?.content?.credentialPrincipal;
  if (!selected?.content || principal?.kind !== 'account' || principal.target.kind !== 'hosted') return null;
  const { hostedCredential } = principal.target;
  const { providerIdentity, providerEnvironment } = selected.content;
  const { revision: targetLinkRevision, source, targetKind } = selected.targetLink;
  const hostedBrokerEntry = targetLinkId === detail.runtimeTargetLink?.id ? detail.hostedBrokerEntry : undefined;
  return { targetLinkId, hostedCredential,
    ...(operation && hostedBrokerEntry ? { hostedBrokerEntry } : {}),
    ...privateDeploymentReview({ projectSourceId: detail.environment.projectSourceId, environmentId: detail.environment.id, targetLinkId,
      expectedTargetLinkRevision: targetLinkRevision, hostedCredential, provider: selected.content }, operation),
    ...(operation && source.kind === 'plugin' && providerIdentity && providerEnvironment ? hostedDeploymentReview({
      hostedCredential, claim: { ...selected.content, credentialPrincipal: principal, providerIdentity, providerEnvironment },
      source: facts?.source,
      priorDeployment: facts?.priorDeployment, target: { pluginId: source.contribution.pluginId, targetKind, targetId: source.contribution.localId },
      environmentRevision: detail.environment.revision, targetLinkRevision,
    }) : {}),
  };
}

export function hostedDeploymentReview(input: Readonly<{
  hostedCredential: Readonly<{ resourceId: string }>;
  claim?: DeploymentTargetLinkProviderContentV1;
  source?: ProjectSourceV1 | null;
  priorDeployment?: HostedDeploymentReviewV1['priorDeployment'];
  target?: Readonly<{ pluginId: string; targetKind: string; targetId: string }> | null;
  environmentRevision: number;
  targetLinkRevision?: number;
}>): { hostedReview?: HostedDeploymentReviewV1 } {
  const { hostedCredential, claim, source, priorDeployment, target, environmentRevision, targetLinkRevision } = input;
  if (!target || !claim || targetLinkRevision === undefined) return {};
  return { hostedReview: { environmentRevision, targetLinkRevision, claim, priorDeployment,
    target: `${target.pluginId}/${target.targetKind}`, targetLocalId: target.targetId,
    ...(source ? { source: { id: source.id, revision: source.revision,
      defaultBranch: source.repository?.repository.defaultBranch ?? undefined } } : {}) } };
}

type PrivateDeploymentReview = Pick<Extract<PrivateBrokerDeploymentEffectIntentV1, { operation: 'vercel.deploy' }>, 'operation' | 'branch' | 'commitSha'>
  | Pick<Extract<PrivateBrokerDeploymentEffectIntentV1, { operation: 'vercel.rollback' }>, 'operation' | 'priorDeploymentId'>;

export function privateDeploymentReview(scope: Readonly<{ projectSourceId?: string | null; environmentId: string; targetLinkId: string;
  expectedTargetLinkRevision?: number; hostedCredential: Readonly<{ resourceId: string }>;
  provider?: Partial<Pick<DeploymentTargetLinkProviderContentV1, 'providerIdentity' | 'providerEnvironment' | 'repositoryAccess'>> | null }>,
  operation?: PrivateDeploymentReview) {
  const { resourceId } = scope.hostedCredential;
  if (!operation || !scope.projectSourceId || !isPrivateBrokerCredentialResourceId(resourceId)) return {};
  const review = PrivateBrokerDeploymentEffectReviewV1Schema.safeParse({
    target: { projectSourceId: scope.projectSourceId, providerAccountId: scope.provider?.providerIdentity?.providerAccountId,
      providerProjectId: scope.provider?.providerIdentity?.providerResourceId, providerEnvironment: scope.provider?.providerEnvironment,
      repository: scope.provider?.repositoryAccess?.repository },
    effect: { ...operation, environmentId: scope.environmentId, targetLinkId: scope.targetLinkId,
      expectedTargetLinkRevision: scope.expectedTargetLinkRevision },
  });
  return review.success ? { brokerReview: review.data } : {};
}

/** Carry a receipt's known Git ref when repeating a provider build. */
export function readHostedDeploymentSource(source: DeploymentReceiptDetailV1['content']['sourceIntent']) {
  if (source?.kind === 'repository') return { commitSha: source.sha };
  if (source?.kind === 'repositoryRef') return {
    ...(source.branch ? { branch: source.branch } : {}), ...(source.commitSha ? { commitSha: source.commitSha } : {}),
  };
  return null;
}

/**
 * Whether this Environment can be deployed from here, from its own facts: who may, and whether it has a runtime
 * target. What that target supports its producer decides at the press, and its typed refusal is shown as it says.
 */
export function deploymentDeployAvailability(
  detail: Pick<DeploymentEnvironmentReadDetailV1, 'environment' | 'runtimeTargetLink'>,
):
  | Readonly<{ kind: 'ready'; targetLinkId: string }>
  | Readonly<{ kind: 'denied' | 'noTarget' }> {
  if (!detail.environment.capabilities.deploy) return { kind: 'denied' };
  const link = detail.runtimeTargetLink;
  if (!link) return { kind: 'noTarget' };
  return { kind: 'ready', targetLinkId: link.id };
}

/**
 * One word for the Environment's health, never an empty value (monitoring-1115 a2). Health nobody has checked is
 * "Not checked", whether its services say they have no check or have not said anything yet: the answer must not change
 * as that evidence ages. `offerCheck` says nothing watches it yet, so the place that shows the fact offers Add a check.
 * A saved check that has not answered offers none, nor does a deploy still running unless no check is known to exist. The separate attention presentation names the
 * leading cause.
 */
export function deploymentHealthFact(
  health: HealthEvidence | null | undefined,
  latestState?: ReceiptState,
): Readonly<{ value: string; tone?: 'danger' | 'attention'; offerCheck?: true }> {
  const kind = deploymentEnvironmentHealthKind(health);
  const deploying = latestState === 'queued' || latestState === 'running';
  if (health?.savedChecksUnavailable && (kind === 'unknown' || kind === 'unchecked')) {
    return { value: t('projects.deployments.healthUnknown'), tone: 'attention' };
  }
  if (!health || kind === 'unknown' || kind === 'unchecked') {
    return { value: t('projects.deployments.monitoring.notChecked'),
      ...((deploying && kind !== 'unchecked') || health?.primarySavedCheck ? {} : { offerCheck: true as const }) };
  }
  if (kind === 'up') return { value: t('projects.deployments.healthUp') };
  return kind === 'down'
    ? { value: t('projects.deployments.healthDown'), tone: 'danger' }
    : { value: t('projects.deployments.healthDegraded'), tone: 'attention' };
}

type EnvironmentHealthPresentationInput = Pick<DeploymentEnvironmentReadDetailV1, 'healthAggregate'> & Readonly<{
  healthFeed?: Pick<NonNullable<DeploymentEnvironmentReadDetailV1['healthFeed']>, 'leadingCause'>;
}>;

export function deploymentServiceHealthTitle(cause: Extract<DeploymentHealthLeadingCauseV1, { kind: 'service' }>) {
  return t(cause.state === 'stopped' ? 'projects.deployments.overviewStatus.serviceStopped'
    : cause.state === 'notRunning' ? 'projects.deployments.overviewStatus.serviceNotRunning'
    : 'projects.deployments.overviewStatus.serviceUnhealthy', { name: cause.name });
}

/**
 * Whether the version an Environment runs is down where it is reached: on every server, the service behind its address
 * (every service without one). Only services the Health owner found down count, so an offline computer, a pending read
 * or another service's outage says nothing here.
 */
export function deploymentServingOutage(
  members: NonNullable<DeploymentEnvironmentReadDetailV1['healthFeed']>['members'] | undefined, service: string | null,
): 'stopped' | 'down' | null {
  if (!members?.length) return null;
  let outage: 'stopped' | 'down' = 'stopped';
  for (const member of members) {
    const behind = service === null ? member.services : member.services.filter((row) => row.composeService === service);
    if (behind.length === 0 || behind.some((row) => row.state !== 'down' || !row.cause)) return null;
    if (behind.some((row) => row.cause?.state !== 'stopped')) outage = 'down';
  }
  return outage;
}

export function deploymentServingOutageLabel(outage: 'stopped' | 'down'): string {
  return t(outage === 'stopped' ? 'machineServices.state.stopped' : 'projects.deployments.healthDown');
}

export function deploymentEnvironmentHealthPresentation(
  detail: EnvironmentHealthPresentationInput,
  latestState?: ReceiptState,
) {
  const fact = deploymentHealthFact(detail.healthAggregate, latestState);
  const cause = detail.healthFeed?.leadingCause === undefined
    ? deploymentHealthSavedCheckCauseV1(detail.healthAggregate) : detail.healthFeed.leadingCause;
  const causeTitle = cause?.kind === 'service'
    ? deploymentServiceHealthTitle(cause)
    : cause?.kind === 'savedCheck'
      ? t('projects.deployments.checksFailing', { names: cause.checks.map(check => check.name).join(', ') })
      : null;
  return { fact, cause, causeTitle };
}

/**
 * The Environment's one attention slot (DEPLOY-COMPOSE R3), highest precedence first: blocking or offline, then failed,
 * then what needs the person, then information. Notices still waiting on their producer (secret withdrawn → Stop now,
 * missed backup, platform background failure, newer commit) join this list at their rank once their
 * fact lands; nothing else orders deployment notices.
 */
export const DEPLOYMENT_ENVIRONMENT_ATTENTION_ORDER = [
  'machineOffline', 'machineReinstalled', 'noTarget', 'controllerPaused', 'actionRefused', 'latestFailed', 'latestUnknown', 'approvalWaiting', 'deploying',
  'maintenance', 'unhealthy', 'secretWithdrawn', 'catalogUpdate',
] as const;
export type DeploymentEnvironmentAttentionKind = (typeof DEPLOYMENT_ENVIRONMENT_ATTENTION_ORDER)[number];
export type DeploymentEnvironmentAttention =
  | Readonly<{ kind: 'latestFailed' | 'latestUnknown' | 'deploying'; deploymentId: string }>
  | Readonly<{ kind: 'machineOffline'; deploymentId?: string }>
  | Readonly<{ kind: Exclude<DeploymentEnvironmentAttentionKind, 'latestFailed' | 'latestUnknown' | 'deploying' | 'machineOffline' | 'secretWithdrawn'> }>;

/** The facts the Overview already holds; each comes from its own owner (presence, receipts, health, the press). */
export type DeploymentEnvironmentAttentionFacts = Readonly<{
  /** The single runtime Machine is known offline (not merely unresolved). */
  machineOffline: boolean;
  /** The Environment read's `runtimeReinstall`: a runtime Machine was reinstalled since this Environment deployed there. */
  machineReinstalled?: boolean;
  noTarget: boolean;
  /** T2 controller availability: `paused` means jobs and alerts wait for the controller; `unknown` claims nothing. */
  controller: Readonly<{ state: 'available' | 'paused' | 'unknown' }> | null;
  /** The person's last Deploy press was refused. */
  refused: boolean;
  /** The receipt that refused press ran and left, when it got that far: the latest failure then speaks for it. */
  refusedDeploymentId?: string | null;
  /** The person's last press is held for review. */
  reviewPending: boolean;
  /** The newest receipt in the Environment's history. */
  latest: Pick<DeploymentReceiptHeaderV1, 'id' | 'state'> | null;
  health: HealthEvidence | null;
  /** The template's catalog has a newer release (registry update observation). */
  catalogUpdate?: boolean;
  /** A retained Domain serves the maintenance page (its own content, owner 11-28): said above the 503s it causes. */
  maintenance?: boolean;
}>;

export function deploymentEnvironmentAttention(facts: DeploymentEnvironmentAttentionFacts): DeploymentEnvironmentAttention | null {
  const openRun = facts.latest?.state === 'queued' || facts.latest?.state === 'running' ? facts.latest : null;
  if (facts.machineOffline) return openRun ? { kind: 'machineOffline', deploymentId: openRun.id } : { kind: 'machineOffline' };
  // Every deploy there refuses until it is reinstalled, so the reinstall is the one thing said (the refusal is not).
  if (facts.machineReinstalled) return { kind: 'machineReinstalled' };
  if (facts.noTarget) return { kind: 'noTarget' };
  if (facts.controller?.state === 'paused') return { kind: 'controllerPaused' };
  // Once the matching receipt has an outcome, it speaks for the press (R15-D6).
  const receiptHasOutcome = facts.latest && !openRun && facts.refusedDeploymentId === facts.latest.id;
  if (facts.refused && !receiptHasOutcome) return { kind: 'actionRefused' };
  if (facts.latest?.state === 'failed') return { kind: 'latestFailed', deploymentId: facts.latest.id };
  // A deploy Happier could not confirm is said here once, as the rail says "Unconfirmed" (R18-D2).
  if (facts.latest?.state === 'outcome_unknown') return { kind: 'latestUnknown', deploymentId: facts.latest.id };
  if (facts.reviewPending) return { kind: 'approvalWaiting' };
  if (openRun) return { kind: 'deploying', deploymentId: openRun.id };
  if (facts.maintenance) return { kind: 'maintenance' };
  const health = deploymentEnvironmentHealthKind(facts.health);
  if (health === 'down' || health === 'degraded') return { kind: 'unhealthy' };
  // A missing health check is the Health fact's to say, under the deploy card (DESIGN-ACCEPT-OWNED-1202 §1 d, f): as a
  // banner it led the page above the deploy and vanished while a deploy ran, moving the page twice.
  if (facts.catalogUpdate) return { kind: 'catalogUpdate' };
  return null;
}

/** Whether a notice drawn by its own row (`kind`) still shows beside the slot: only when nothing above it is shown. */
export function deploymentAttentionLeaves(shown: Pick<DeploymentEnvironmentAttention, 'kind'> | null, kind: DeploymentEnvironmentAttentionKind): boolean {
  return shown === null
    || DEPLOYMENT_ENVIRONMENT_ATTENTION_ORDER.indexOf(shown.kind) > DEPLOYMENT_ENVIRONMENT_ATTENTION_ORDER.indexOf(kind);
}

/**
 * Who a deploy or Action's sentence leads with (lab envOv/fAct): "You", a person's name, "Claude (Ana’s session)",
 * or a workflow's name. Kind and names come from the captured actor through `useDeploymentActorPresentations`;
 * `requestedByAccountId` is an audit/filter fact and never stands in for it (owner ruling 11-15 05:14Z).
 * Null when the historical record captured no actor, or a person's name is still reading.
 */
export function deploymentActorLabel(
  presentation: DeploymentActorPresentation,
  actor: ActionActorV1 | null | undefined,
  viewerAccountId: string | null,
): string | null {
  if (!actor || presentation.actorKind === null) return null;
  if (actor.actorKind === 'person') {
    const person = actor.accountId === viewerAccountId ? t('projects.deployments.overviewStatus.activityYou') : presentation.displayName;
    return person && actor.mcpClientCredentialId ? `${person} · ${presentation.mcpClientName ?? 'MCP'}` : person;
  }
  if (actor.actorKind === 'workflow') return presentation.displayName ?? t('projects.deployments.overviewStatus.actorAWorkflow');
  const agent = presentation.displayName ?? t('projects.deployments.overviewStatus.actorAnAgent');
  if (!presentation.onBehalfOf) return agent;
  return presentation.onBehalfOf.accountId === viewerAccountId
    ? t('projects.deployments.overviewStatus.actorAgentForYou', { agent })
    : t('projects.deployments.overviewStatus.actorAgentFor', { agent, person: presentation.onBehalfOf.displayName });
}

/** The viewer acted in person (not an agent or workflow acting for them): the "by you" facts read this, never the requester. */
export function deploymentActorIsViewer(actor: ActionActorV1 | null | undefined, viewerAccountId: string | null): boolean {
  return actor?.actorKind === 'person' && actor.accountId === viewerAccountId && !actor.mcpClientCredentialId;
}

export function readManagedDatabaseBackupRebind(code: string, cause: ActionFailureCauseV1 | undefined) {
  const copy = 'projects.deployments.settingsSections.databaseAccess.backup';
  if (code === 'write_connection_setup_required') return { title: t(`${copy}.loginMissing`), remedy: t(`${copy}.loginMissingBody`),
    label: t('projects.deployments.settingsSections.databaseAccess.setup.chooseSecret') };
  if (code !== 'target_mismatch' || cause?.errorCode !== 'write_connection_setup_required') return null;
  return { title: t(`${copy}.savedLoginMismatch`), remedy: t(`${copy}.savedLoginMismatchBody`), label: t(`${copy}.rebind`) };
}

/**
 * A refusal's recovery from its one owner, with the Machine it points at named as the person sees it everywhere else
 * ("NODE3-5-36-33 · a729"), never by its raw id (QA-SWEEP-172 #201). The protocol owner names only the id it carries.
 */
export function readDeploymentRefusalRecovery(
  errorCode: string, details?: unknown, request?: DeploymentRefusalRequestV1, causeCode?: string | null,
  context?: { failureCause?: ActionFailureCauseV1; machine?: string | null },
) {
  if (errorCode === 'copy_volume_not_isolated' && isRecord(details)) {
    const remedy = typeof details.volume === 'string'
      ? t('projects.deployments.copy.volumeNotIsolated', { volume: details.volume })
      : typeof details.service === 'string' ? t('projects.deployments.copy.hostBindNotIsolated', { service: details.service }) : null;
    if (remedy) return { requiredFact: errorCode, remedy,
      nextAction: { kind: 'navigate', destination: 'source', label: t('projects.deployments.openComposeFile') },
    } satisfies DeploymentFailureRecoveryPresentationV1;
  }
  const permissionRemedy = errorCode === 'credential_unavailable' ? readDeploymentConnectionPermissionRemedy(errorCode, details) : null;
  if (permissionRemedy) return { requiredFact: errorCode, remedy: permissionRemedy,
    nextAction: { kind: 'navigate', destination: 'connectedAccounts', label: t('settings.connectedServices') },
  } satisfies DeploymentFailureRecoveryPresentationV1;
  const detailsCause = isRecord(details) ? details.failureCause : undefined;
  const cause = context?.failureCause ?? (detailsCause === undefined ? undefined : ActionFailureCauseV1Schema.safeParse(detailsCause).data);
  const recovery = readDeploymentRefusalRecoveryText(cause?.errorCode === 'deployment_image_rate_limited'
    ? cause.errorCode : errorCode, details, request, cause, { machine: context?.machine });
  if (!recovery) return null;
  const { destination, machineId } = recovery.nextAction;
  const reason = destination === 'machineAdminAccess' && machineId && causeCode
    ? describeDeploymentDomainAdminAccessRefusal(causeCode, recoveryMachineLabel(machineId)) : null;
  return reason ? { ...recovery, remedy: reason } : nameRecoveryMachine(recovery);
}

/**
 * A refused read's recovery (a platform's options, a field's choices): the same owner, without a change outcome's
 * "check deployment history" remedy, because a read changed nothing; the person retries it (R7 #8).
 */
export function readDeploymentReadRefusalRecovery(...args: Parameters<typeof readDeploymentRefusalRecovery>) {
  const recovery = readDeploymentRefusalRecovery(...args);
  return recovery?.nextAction.destination === 'history' ? null : recovery;
}

/** The native refusal records why the Machine could not perform the change. The Machine owns its setup instructions. */
export function describeDeploymentDomainAdminAccessRefusal(causeCode: string | null | undefined, machineLabel: string | null): string | null {
  const machine = machineLabel ?? t('machine.thisMachineInSentence');
  if (causeCode === 'mode_none') return t('projects.deployments.review.domainSetup.administratorOff', { machine });
  if (causeCode === 'not_preauthorized') return t('projects.deployments.review.domainSetup.passwordlessUnavailable', { machine });
  return null;
}

/** The same for a failure's recovery (every refused code has one); every deployment refusal surface reads one of these two. */
export function readDeploymentFailureRecovery(...args: Parameters<typeof readDeploymentFailureRecoveryText>) {
  return nameRecoveryMachine(readDeploymentFailureRecoveryText(...args));
}

function nameRecoveryMachine<T extends DeploymentFailureRecoveryPresentationV1>(recovery: T): T {
  const machineId = recovery.nextAction.kind === 'navigate' ? recovery.nextAction.machineId : undefined;
  if (!machineId || !recovery.remedy.includes(machineId)) return recovery;
  const name = recoveryMachineLabel(machineId);
  return name ? { ...recovery, remedy: recovery.remedy.split(machineId).join(name) } : recovery;
}

function recoveryMachineLabel(machineId: string): string | null {
  // Through the bridge: Session rows read these texts while the store itself is still loading.
  const state = readRegisteredStorageState();
  if (!state) return null;
  // The refusal belongs to the Account in view; its Machine resolves in that Home's inventory.
  return getSettledMachineDisplayName(resolveServerScopedMachine(state, state.profileScope?.serverId ?? null, machineId));
}

/**
 * "Kept for rollback" in words: the count kept, "None yet" while a policy that keeps releases has none to keep, and
 * "Off" only when the policy keeps none (R14-D9). An unknown policy says "None yet" rather than claim it is off.
 */
export function keptForRollbackValue(kept: number, policy: number | undefined): string {
  if (kept > 0) return t('projects.deployments.keptCount', { count: kept });
  return policy === 0 ? t('projects.deployments.keptNone') : t('projects.deployments.keptNoneYet');
}
