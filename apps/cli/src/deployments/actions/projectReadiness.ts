import { carryActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { isRecord } from '@happier-dev/protocol/common/records';
import { projectDeploymentException } from '../deploymentFailure';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { requireOpenedDeploymentEnvironmentForHost } from '../readEnvironmentForHost';
import { PROJECT_READINESS_FACT_OWNERS_V1 } from '@happier-dev/protocol/projects/readinessV1';
import type { ActionExecutorContext, ActionExecuteFailure, DeploymentBackupInventoryInputV1, DeploymentBackupRecordedHealthV1, ProjectReadinessEnvironmentSelectionV1, ProjectReadinessFactKindV1, ProjectReadinessFactOutcomeV1, ProjectReadinessFactV1, ProjectReadinessReadInputV1 } from '@happier-dev/protocol';
import type { DeploymentBackupConfigurationV1, DeploymentEnvironmentBackupV1, DeploymentEnvironmentDetailV1, DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentBackupTargetOperands, isCurrentManagedDataLinkV1, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';

export type ProjectReadinessEnvironmentV1 =
  Readonly<{ kind: 'available'; durableData: 'present' | 'absent' | 'unknown'; backup?: DeploymentEnvironmentBackupV1;
    backupTarget?: DeploymentBackupInventoryInputV1;
    /** Borrowed for this finite composite, never persisted or reopened by constituent readers. */
    detail: DeploymentEnvironmentDetailV1 }>;
export type ProjectReadinessEnvironmentScopeV1 = Readonly<{
  serverId: string; projectId: string; environment: ProjectReadinessEnvironmentSelectionV1;
}>;
export type ProjectReadinessHostPortsV1 = Readonly<{
  /** Forge owns exact Project repository/source admission and its current source/check projection. */
  readProjectSources?: (scope: Readonly<{ serverId: string; projectId: string }>,
    context: ActionExecutorContext) => Promise<Readonly<{
      ci: ProjectReadinessFactOutcomeV1; security: ProjectReadinessFactOutcomeV1;
    }>>;
  /** Persistence owner resolves the exact Project membership and Environment revision. */
  readEnvironment: (scope: ProjectReadinessEnvironmentScopeV1,
    context: ActionExecutorContext) => Promise<ProjectReadinessEnvironmentV1>;
  /** One retained Account census supplies both facts for the whole admitted selection, in selection order. */
  readHealthAndAlerts: (environments: readonly Readonly<{ scope: ProjectReadinessEnvironmentScopeV1;
    environment: ProjectReadinessEnvironmentV1 }>[], context: ActionExecutorContext) =>
    Promise<readonly Readonly<{ health: ProjectReadinessFactOutcomeV1; alerts: ProjectReadinessFactOutcomeV1 }>[]>;
  /** Existing scoped operation receipts; this read never acquires repository credentials. */
  readRecordedBackups?: (input: DeploymentBackupInventoryInputV1, configuration: DeploymentBackupConfigurationV1,
    context: ActionExecutorContext) => Promise<DeploymentBackupRecordedHealthV1 | ActionExecuteFailure>;
}>;

async function classifyServingReceiptDurableDataV1(detail: DeploymentEnvironmentDetailV1,
  readServingReceipt: (deploymentId: string) => Promise<DeploymentReceiptDetailV1 | undefined>): Promise<'present' | 'absent' | 'unknown'> {
  const runtimeLink = selectDeploymentRuntimeTargetLinkV1(detail);
  if (runtimeLink?.targetKind !== 'ownServer' || !runtimeLink.activeDeploymentId) return 'unknown';
  const servingReceipt = await readServingReceipt(runtimeLink.activeDeploymentId);
  if (!servingReceipt || servingReceipt.content.platform !== undefined
    || servingReceipt.deployment.id !== runtimeLink.activeDeploymentId
    || servingReceipt.deployment.environmentId !== detail.environment.id
    || servingReceipt.deployment.targetLinkId !== runtimeLink.id) return 'unknown';
  const activeMembers = runtimeLink.members.filter(member => member.state === 'active');
  if (!activeMembers.length) return 'unknown';
  let allAbsent = true;
  for (const member of activeMembers) {
    const result = servingReceipt.content.machineResults.find(row => row.machineId === member.machineId
      && row.installationId === member.installationId
      && (row.activation === 'succeeded' || row.currentDeploymentId === servingReceipt.deployment.id));
    if (result?.durableData === 'present') return 'present';
    if (result?.durableData !== 'absent') allAbsent = false;
  }
  return allAbsent ? 'absent' : 'unknown';
}

/** The Environment reader already owns content/access admission; this binds its fact to the selected scope. */
export async function projectReadinessEnvironmentFactForHost(scope: ProjectReadinessEnvironmentScopeV1,
  controllerMachineId: string, detail: DeploymentEnvironmentDetailV1,
  readServingReceipt: Parameters<typeof classifyServingReceiptDurableDataV1>[1],
  hasManagedDataLink = false): Promise<ProjectReadinessEnvironmentV1> {
  if (detail.environment.serverId !== scope.serverId || detail.environment.projectSourceId !== scope.projectId
    || detail.environment.controllerMachineId !== controllerMachineId) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
  }
  if (detail.environment.revision !== scope.environment.expectedRevision) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'stale_input', error: 'stale_input' });
  }
  const opened = requireOpenedDeploymentEnvironmentForHost(detail);
  const { backup, template } = opened.content;
  const backupTarget = backup && !('notNeeded' in backup)
    ? deploymentBackupTargetOperands({ environment: opened.environment,
      runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(opened) }, backup) : null;
  let durableData: ProjectReadinessEnvironmentV1['durableData'] = 'unknown';
  if (!backup) {
    const hasManagedData = hasManagedDataLink || opened.targetLinks.some(item => isCurrentManagedDataLinkV1(item.targetLink));
    if (hasManagedData || template?.data?.length || template?.volumes?.some(volume => volume.persistent && volume.backup)) {
      durableData = 'present';
    } else if (template?.volumes) {
      // The serving receipt reports storage presence, while the template declares which volumes need backup.
      durableData = 'absent';
    } else {
      durableData = await classifyServingReceiptDurableDataV1(opened, readServingReceipt);
      if (template && durableData === 'unknown') durableData = 'absent';
    }
  }
  return { kind: 'available', durableData, backup,
    ...(backupTarget ? { backupTarget: { ...backupTarget, serverId: scope.serverId } } : {}), detail: opened };
}

const unavailable = (reason: string): ProjectReadinessFactOutcomeV1 => ({ status: 'unavailable', reason });
const missingOwnerReasons = {
  ci: 'ci_source_projection_unavailable', secrets: 'secret_scope_projection_unavailable',
  security: 'security_source_projection_unavailable',
} as const;

/** A fresh read of owner facts; it stores no score, policy, timer or inferred Source selection. */
export function createProjectReadinessActionForHost(ports: ProjectReadinessHostPortsV1) {
  return async (request: ProjectReadinessReadInputV1, context: ActionExecutorContext) => {
    try {
      const input = request;
      const projectScope = { serverId: input.serverId, projectId: input.projectId };
      const fact = (kind: ProjectReadinessFactKindV1, outcome: ProjectReadinessFactOutcomeV1,
        environmentId?: string): ProjectReadinessFactV1 => ({ ...outcome, kind,
        owner: PROJECT_READINESS_FACT_OWNERS_V1[kind], ...(environmentId ? { environmentId } : {}) });
      const readBackups = async (environment: ProjectReadinessEnvironmentV1, selection: ProjectReadinessEnvironmentSelectionV1) => {
        if (!environment.backup) {
          if (environment.durableData === 'absent') return null;
          if (environment.durableData === 'unknown') return unavailable('durable_data_projection_unavailable');
          return { status: 'actionNeeded', reason: 'backup_configuration_required' } as const;
        }
        if ('notNeeded' in environment.backup) return { status: 'ready', reason: 'notNeeded' } as const;
        const target = selection.backups ?? environment.backupTarget;
        if (!target || !ports.readRecordedBackups) return unavailable('backup_target_selection_unavailable');
        if (target.configRevision !== environment.backup.configRevision) return unavailable('backup_configuration_revision_mismatch');
        const recorded = await ports.readRecordedBackups(target, environment.backup, context);
        return 'errorCode' in recorded ? unavailable(recorded.errorCode) : recorded;
      };
      const [projectSources, environments] = await Promise.all([
        ports.readProjectSources ? ports.readProjectSources(projectScope, context) : Promise.resolve({
          ci: unavailable(missingOwnerReasons.ci), security: unavailable(missingOwnerReasons.security),
        }),
        (async () => {
          const admitted = await Promise.all(input.environments.map(async selection => {
            const scope = { ...projectScope, environment: selection };
            const environment = await ports.readEnvironment(scope, context);
            return { scope, environment };
          }));
          const [backups, healthAndAlerts] = await Promise.all([
            Promise.all(admitted.map(({ scope, environment }) => readBackups(environment, scope.environment))),
            admitted.length ? ports.readHealthAndAlerts(admitted, context) : Promise.resolve([]),
          ]);
          return admitted.map(({ scope, environment }, index) => {
            const environmentId = scope.environment.environmentId;
            return [fact('health', healthAndAlerts[index]!.health, environmentId),
              fact('alerts', healthAndAlerts[index]!.alerts, environmentId),
              fact('secrets', environment.detail.secretScope
                ? { status: environment.detail.secretScope.status, reason: environment.detail.secretScope.reason,
                  secretScope: { requiredGrantCount: environment.detail.secretScope.requiredGrantCount,
                    missingGrantCount: environment.detail.secretScope.missingGrantCount } }
                : unavailable(missingOwnerReasons.secrets), environmentId),
              ...(backups[index] ? [fact('backups', backups[index]!, environmentId)] : [])];
          });
        })(),
      ]);
      const facts = [fact('ci', projectSources.ci), fact('security', projectSources.security), ...environments.flat()];
      if (input.environments.length === 0) for (const kind of ['health', 'alerts', 'secrets', 'backups'] as const) {
        facts.push(fact(kind, unavailable('environment_selection_required')));
      }
      const status = facts.some(item => item.status === 'unavailable') ? 'unavailable'
        : facts.some(item => item.status === 'actionNeeded') ? 'actionNeeded' : 'ready';
      return { serverId: input.serverId, projectId: input.projectId, status, facts } as const;
    } catch (error) {
      const projected = projectDeploymentException(error, { signal: context.signal, phase: 'deployment.project.readiness' });
      return carryActionFailureDiagnostic({ ...projected, details: {
        ...(isRecord(projected.details) ? projected.details : {}), step: 'readiness', code: projected.errorCode,
      } }, projected);
    }
  };
}
