import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentDetailV1, DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createCommittedServiceHealthDelivery } from '@/notifications/activity/committedServiceHealthDelivery';
import { logger } from '@/ui/logger';
import type { OwnServerDeploymentRequest, OwnServerDeploymentTargetHostInput } from './targets/ownServer/ownServerDeploymentTarget';
import { createHealthCheckSourceInstanceIdV1, type HealthAlertIdentityV1,
  type HealthCheckSourceConfigV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createCliHealthCheckSourceReader } from '@/session/actions/workflowTriggers';
import { projectDeploymentServerJoinV1, projectDeploymentReceiptHistoryEntryV1, type DeploymentBackupRunInputV1 } from '@happier-dev/deployments';
import { projectSavedHealthAlertSelection } from './healthChecks/readSavedHealthCheckSource';
import { createDeploymentNoticeRollbackHistoryStop, deploymentNoticeMigrationRecoveryChoices,
  deploymentNoticeRollbackChoice, isOlderThanReceipt, readDeploymentNoticeHistory } from './deploymentNoticeRecovery';
import { readDeploymentNoticeMachineLabels, readDeploymentNoticeSubject } from './deploymentNoticeLabels';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { buildDeploymentBackupActionInputV1, deploymentBackupFailureCodeV1, type DeploymentBackupTargetV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { deploymentSettledReceiptStateV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { MIGRATION_STEP } from './targets/ownServer/migration';

type MachineResult = DeploymentReceiptDetailV1['content']['machineResults'][number];

/** Capture saved selection at native admission. An unavailable read is never legacy absence. */
export async function readEnvironmentAlertDeliveryForHost(host: Pick<OwnServerDeploymentTargetHostInput,
  'credentials' | 'serverHttpBaseUrl'>, environmentId: string, signal: AbortSignal): Promise<Readonly<
    { kind: 'available'; alerts?: HealthCheckSourceConfigV1['alerts'] } | { kind: 'paused' } | { kind: 'unavailable'; code: string }>> {
  try {
    const source = await createCliHealthCheckSourceReader({ credentials: host.credentials, serverHttpBaseUrl: host.serverHttpBaseUrl, signal })(
      createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId }));
    if (!source) return { kind: 'available', alerts: undefined };
    const selection = projectSavedHealthAlertSelection(source);
    return selection.kind === 'active' ? { kind: 'available', alerts: selection.alerts } : selection;
  } catch (error) {
    if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Alert selection unavailable', {
      failureCause: projectActionFailureCauseV1(error, 'deployment.notice.alert_selection', { allowUnknownErrorCode: false }),
    });
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code : 'content_unavailable';
    return { kind: 'unavailable', code };
  }
}

// These notices also reach email and phones: words a person uses, never state names or ids.
const ALERT_SETTINGS_UNREAD = 'Your alert settings couldn’t be read, so this is only in your Inbox.';
const BACKUP_WORK = { run: 'backup', verify: 'backup check', prune: 'removing old backups', restore: 'restore',
  writer_restart: 'restart after a backup' } as const satisfies Record<Extract<HealthAlertIdentityV1, { kind: 'backup' }>['check'], string>;
const MACHINE_HEALTH = { healthy: 'healthy', unhealthy: 'health check failing', unverified: 'health not checked',
  unknown: 'health not known' } as const satisfies Record<MachineResult['health'], string>;
const RESTORATION = { succeeded: 'the earlier version runs again', failed: 'the earlier version couldn’t be put back',
  unreachable: 'it couldn’t be reached to put the earlier version back',
  outcome_unknown: 'it isn’t confirmed that the earlier version runs again' } as const satisfies Record<NonNullable<MachineResult['restoration']>, string>;

/** Native backup settlement lends its already admitted Environment and exact check.
 * C1 alone decides initial recovery suppression and same-condition deduplication. */
export type BackupNoticeHost = Pick<OwnServerDeploymentTargetHostInput,
  'credentials' | 'serverHttpBaseUrl' | 'serverId' | 'machineId' | 'signal'>;
export type BackupNoticeEnvironment = Readonly<{
  environment: DeploymentEnvironmentDetailV1['environment'];
  content?: Pick<NonNullable<DeploymentEnvironmentDetailV1['content']>, 'name'> | null;
}>;
export function createBackupSettlementNotices(host: BackupNoticeHost) {
  const accountId = readAccountIdFromToken(host.credentials.token);
  const store = createCredentialedAccountArtifactStore(host.credentials);
  const deliver = createCommittedServiceHealthDelivery(host);
  return async (input: Readonly<{
    environment: BackupNoticeEnvironment;
    targetLinkId?: string;
    check: Extract<HealthAlertIdentityV1, { kind: 'backup' }>['check'];
    operationId: string;
    configRevision?: number;
    retryTarget?: DeploymentBackupTargetV1;
    missedSchedule?: Readonly<{ automationId: string; triggerId: string; dueAt: number }>;
    outcome: Parameters<NonNullable<DeploymentBackupRunInputV1['onSettled']>>[0];
    /** The typed cause of a failed outcome; its owner's words lead the notice. */
    failureCode?: string;
    /** Services this backup left out because they weren't running; with any, the condition stays open. */
    missingServices?: readonly string[];
    degradedWriters?: readonly string[];
    delivery: Awaited<ReturnType<typeof readEnvironmentAlertDeliveryForHost>> | ReturnType<typeof readEnvironmentAlertDeliveryForHost>;
  }>) => {
    const signal = host.signal ?? new AbortController().signal;
    if (!accountId || signal.aborted || input.outcome === 'cancelled') return;
    const { environment } = input;
    const degradedWriters = input.degradedWriters?.length ? [...new Set(input.degradedWriters)] : undefined;
    const incomplete = input.outcome === 'succeeded' && !!input.missingServices?.length;
    const recovered = input.outcome === 'succeeded' && !degradedWriters && !incomplete;
    const status = recovered ? 'recovered' : incomplete ? 'incomplete' : input.missedSchedule ? 'missed'
      : input.outcome === 'outcome_unknown' ? 'not confirmed' : 'failed';
    const backupStatus = input.outcome === 'succeeded' && !incomplete && degradedWriters
      ? 'backup made' : `${BACKUP_WORK[input.check]} ${status}`;
    const code = incomplete ? 'backup_source_not_running' : input.outcome === 'failed' && input.failureCode ? deploymentBackupFailureCodeV1(input.failureCode) : undefined;
    const reason = code ? readDeploymentRefusalRecoveryV1(code, { missingServices: input.missingServices })?.remedy : undefined;
    try {
      const source = { kind: 'host' as const, topic: 'service_health' as const, subject: { kind: 'backup' as const,
        environmentId: environment.environment.id, check: degradedWriters ? 'writer_restart' as const : input.check } };
      const [subjectName, delivery] = await Promise.all([
        readDeploymentNoticeSubject(host, environment, signal),
        input.delivery,
      ]);
      const committed = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.writeNotice({
        accountId, source,
        page: { kind: 'host', page: 'environment', targetLinkId: input.targetLinkId,
          environment: { serverId: host.serverId, projectSourceId: environment.environment.projectSourceId,
            environmentId: environment.environment.id } },
        title: `${subjectName}: ${backupStatus}${degradedWriters ? ', but not everything started again' : ''}`,
        type: 'update', healthPhase: recovered ? 'recovered' : 'open', resolved: false,
        ...((input.outcome === 'failed' || incomplete) && input.retryTarget && input.configRevision !== undefined
          ? { recoveryChoices: [{ actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1,
            label: input.missedSchedule ? 'Run backup now' : 'Run backup again',
            input: buildDeploymentBackupActionInputV1(DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, { ...input.retryTarget,
              expectedRevision: environment.environment.revision, configRevision: input.configRevision }) }] } : {}),
        body: [reason ?? (recovered ? 'It succeeded again.' : input.missedSchedule || degradedWriters ? ''
            : 'Open the environment’s backups to see what happened.'),
          degradedWriters ? `These services didn’t start again after the backup: ${degradedWriters.join(', ')}.` : '',
          input.missedSchedule ? `It was due on ${new Date(input.missedSchedule.dueAt).toISOString().slice(0, 16).replace('T', ' at ')} UTC and didn’t start.` : '',
          delivery.kind === 'unavailable' ? ALERT_SETTINGS_UNREAD : ''].filter(Boolean).join(' '), signal,
      }));
      if (delivery.kind === 'available') await deliver({ receipt: committed, signal,
        controllerMachineId: environment.environment.controllerMachineId, alerts: delivery.alerts });
    } catch (error) {
      // The native result is already known. A notice failure cannot replay it.
      if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Backup settlement notice unavailable', {
        failureCause: projectActionFailureCauseV1(error, 'deployment.notice.backup_settlement', { allowUnknownErrorCode: false }),
      });
    }
  };
}

/** The own-server settlement owner lends its admitted receipt, never a second observation. */
export function createDeploymentSettlementNotices(host: OwnServerDeploymentTargetHostInput) {
  const accountId = readAccountIdFromToken(host.credentials.token);
  const store = createCredentialedAccountArtifactStore(host.credentials);
  const deliver = createCommittedServiceHealthDelivery(host);
  return async (request: OwnServerDeploymentRequest, admitted: Readonly<{
    environment: DeploymentEnvironmentDetailV1; receipt: DeploymentReceiptDetailV1;
  }>, settled: typeof admitted | undefined,
    deliveryRead: ReturnType<typeof readEnvironmentAlertDeliveryForHost>) => {
    if (!accountId) return;
    const signal = host.signal ?? new AbortController().signal;
    const context = { signal };
    const admit = ({ environment, receipt }: typeof admitted) => {
      const outcome = deploymentSettledReceiptStateV1(receipt.deployment.state);
      const owner = environment.environment;
      const link = environment.targetLinks.find(value => value.targetLink.id === request.input.targetLinkId)?.targetLink;
      if (signal.aborted || owner.id !== admitted.environment.environment.id || owner.serverId !== host.serverId
        || owner.revision !== admitted.environment.environment.revision || owner.projectSourceId !== admitted.environment.environment.projectSourceId
        || !owner.capabilities.read || !environment.content
        || owner.controllerMachineId !== host.machineId || !link || owner.runtimeTargetLinkId !== link.id
        || link.source.kind !== 'host' || link.targetKind !== 'ownServer'
        || receipt.deployment.id !== admitted.receipt.deployment.id || receipt.deployment.environmentId !== owner.id
        || receipt.deployment.targetLinkId !== link.id || receipt.deployment.actionOperationId !== admitted.receipt.deployment.actionOperationId
        || !['failed', 'outcome_unknown', 'succeeded'].includes(outcome)) return null;
      // Success is authoritative for this condition only when the settlement
      // owner's uniform pointer selects this exact receipt.
      if (outcome === 'succeeded' && link.activeDeploymentId !== receipt.deployment.id) return null;
      return { environment: { ...environment, content: environment.content }, receipt, link, outcome };
    };
    const readCurrent = async () => {
      if (signal.aborted) return null;
      const [environment, receipt] = await Promise.all([
        host.readEnvironment({ environmentId: request.input.environmentId, context }),
        host.readReceipt({ environmentId: request.input.environmentId, deploymentId: admitted.receipt.deployment.id, context }),
      ]);
      return admit({ environment, receipt });
    };
    try {
      // Retention and notice preparation consume the same settled observation.
      // A failed/missing retention read still uses the notice's own opener.
      const current = settled ? admit(settled) : await readCurrent();
      if (!current) return;
      const { environment, receipt, link, outcome } = current;
      const recovered = outcome === 'succeeded';
      const serverJoin = projectDeploymentServerJoinV1(receipt);
      const join = serverJoin?.outcome === 'failed' ? serverJoin : undefined;
      const { failure } = receipt.content;
      const reason = !recovered && failure ? readDeploymentRefusalRecoveryV1(failure.code, failure)?.remedy : undefined;
      const needsMigrationRecoveryChoice = receipt.deployment.state === 'failed'
        && receipt.content.ownServer?.approvedInputBasis.ownServer?.migrationFailurePolicy === 'ask'
        && receipt.content.steps.some(step => step.id === MIGRATION_STEP && (step.state === 'succeeded' || step.state === 'failed'));
      const rollbackHistory = receipt.deployment.state === 'failed' && !needsMigrationRecoveryChoice
        ? createDeploymentNoticeRollbackHistoryStop(environment, receipt, link.activeDeploymentId)
        : null;
      const [history, labels, subjectName, delivery] = await Promise.all([
        rollbackHistory?.needsHistory ? readDeploymentNoticeHistory(host.readBuildHistory?.({
          environmentId: environment.environment.id, targetLinkId: link.id, environment, context,
          skip: rollbackHistory.skip, stopAfter: rollbackHistory.stopAfter, settledBatchSize: 2,
        }), rollbackHistory.stopAfterDetail) : [],
        readDeploymentNoticeMachineLabels({ credentials: host.credentials, token: host.credentials.token,
          serverHttpBaseUrl: host.serverHttpBaseUrl, machineIds: receipt.content.machineResults.map(row => row.machineId), signal }),
        readDeploymentNoticeSubject(host, environment, signal),
        deliveryRead,
      ]);
      // The scan skips the failed receipt's body. Reuse its settled activation
      // evidence when the history stream confirms it is the latest attempt.
      const noticeHistory = rollbackHistory?.isLatestReceipt() ? [receipt, ...history] : history;
      const rollbackChoice = rollbackHistory ? deploymentNoticeRollbackChoice(environment, receipt, noticeHistory) : null;
      const deploymentLabel = projectDeploymentReceiptHistoryEntryV1(receipt).historyTitle;
      const names = (machineIds: readonly string[]) => machineIds.length > 0 && machineIds.every(id => labels.has(id))
        ? machineIds.map(id => labels.get(id)).join(', ') : null;
      const keepsRunningOn = join && names(join.servingMachineIds);
      const healthyIncumbent = link.activeDeploymentId !== undefined && link.members.length > 0 && link.members.every(member =>
        receipt.content.machineResults.some(row => row.machineId === member.machineId && row.installationId === member.installationId
          && row.currentDeploymentId === link.activeDeploymentId && row.health === 'healthy'));
      const needsProductionAttention = !recovered && environment.environment.protection === 'production'
        && (receipt.deployment.state === 'outcome_unknown' || !healthyIncumbent);
      // The current Environment read admits Source access; its ownership does
      // not select the private notice recipient, which remains this Account.
      const committed = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => store.writeNotice({
        accountId, source: { kind: 'host', topic: 'service_health', subject: { kind: 'environment',
          environmentId: environment.environment.id, targetLinkId: link.id, condition: 'deployment_failed' } },
        page: { kind: 'host', page: 'environment', targetLinkId: link.id, deploymentId: receipt.deployment.id, environment: { serverId: host.serverId,
          projectSourceId: environment.environment.projectSourceId, environmentId: environment.environment.id } },
        isLaterDeployment: async deploymentId => {
          const previous = await host.readReceipt({ environmentId: environment.environment.id, deploymentId, context });
          return isOlderThanReceipt(previous.deployment, receipt.deployment);
        },
        ...(needsMigrationRecoveryChoice ? {
          recoveryChoices: ({ artifactId }) => deploymentNoticeMigrationRecoveryChoices(environment, link, receipt, artifactId),
        } : rollbackChoice ? { recoveryChoices: [rollbackChoice] } : {}),
        title: `${subjectName}: ${recovered ? 'deployment recovered' : receipt.deployment.state === 'outcome_unknown'
          ? 'deployment not confirmed' : join ? `couldn’t add ${names(join.machineIds) ?? 'a server'}`
            : 'deployment failed'}`,
        type: needsMigrationRecoveryChoice || needsProductionAttention ? 'blocked' : 'update',
        healthPhase: recovered ? 'recovered' : 'open', resolved: false,
        body: [...(deploymentLabel ? [`Version: ${deploymentLabel}.`] : []), ...(reason ? [reason] : []),
          ...(delivery.kind === 'unavailable' ? [ALERT_SETTINGS_UNREAD] : []),
          ...(keepsRunningOn ? [`The app keeps running on ${keepsRunningOn}.`] : []),
          ...(join ? [] : [...receipt.content.machineResults]).sort((left, right) => left.machineId.localeCompare(right.machineId)).map(row =>
            `${labels.get(row.machineId) ?? 'Machine name unavailable'}: ${MACHINE_HEALTH[row.health]}${row.restoration ? `; ${RESTORATION[row.restoration]}` : ''}.`),
        ].join(' '), signal,
      }));
      if (delivery.kind === 'available') await deliver({ receipt: committed, signal,
        controllerMachineId: environment.environment.controllerMachineId, alerts: delivery.alerts });
    } catch (error) {
      // The receipt has already settled. Alert availability cannot change its
      // result or authorize replay; another actual settlement is the next wake.
      if (!signal.aborted) logger.warnLocalFile('[deploymentHealth] Settlement notice unavailable', {
        failureCause: projectActionFailureCauseV1(error, 'deployment.notice.settlement', { allowUnknownErrorCode: false }),
      });
    }
  };
}
