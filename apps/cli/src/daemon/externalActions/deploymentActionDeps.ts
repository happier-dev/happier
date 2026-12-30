import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRequesterDeploymentArtifactStore } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1, isDeploymentActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { TELEMETRY_FUNNEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PROJECT_READINESS_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/projectReadinessActionIdsV1';
import { MACHINE_SERVICE_ADOPT_ACTION_ID } from '@happier-dev/protocol/local/services/actionIdsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { isDeploymentTelemetryCompareAdmissionV1, readDeploymentDatabaseReadAccessSetupV1,
  type DeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';

/**
 * Roots whose effects (or reviewed children) run on this daemon's deployment owner. A database read setup that
 * Home admitted to bind its login (Attach, or Create Apply) issues one reviewed `deployments.bindings.set` child.
 * Signed Telemetry Compare opens exact receipt evidence through the same deployment owner.
 */
export function needsDaemonDeploymentActionDeps(actionId: string, readAdmission: DeploymentReadAdmissionV1 | undefined): boolean {
  return isDeploymentActionIdV1(actionId)
    || actionId === PROJECT_READINESS_ACTION_IDS_V1[0]
    || actionId === MACHINE_SERVICE_ADOPT_ACTION_ID
    || actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1 || actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
    || actionId === ACTION_INVOKE_ACTION_ID_V1 && (
      readDeploymentDatabaseReadAccessSetupV1(readAdmission)?.allowsBindingWrite === true
      || isDeploymentTelemetryCompareAdmissionV1(readAdmission)
      || readAdmission !== undefined && 'telemetryCollector' in readAdmission
        && formatQualifiedPluginActionId(readAdmission.action) === TELEMETRY_FUNNEL_SET_ACTION_ID_V1
    );
}

type DeploymentDeps = ReturnType<typeof createDaemonDeploymentActionDeps>;
type DaemonDeploymentDeps = Pick<DeploymentDeps,
  | 'deploymentAction' | 'deploymentTelemetrySet' | 'deploymentRestore' | 'deploymentBackupAction' | 'projectReadinessRead'
  | 'deploymentTemplateInstantiate' | 'deploymentMoveToRepository' | 'prepareDeploymentTemplateInstantiation' | 'resolveEnvironmentApprovalScope'
  | 'prepareDeploymentAction' | 'prepareDeploymentRestore' | 'prepareDeploymentTeardown' | 'prepareHostReviewedChildren'
  | 'readSetupAppArtifact' | 'readPendingDeploymentRecovery'>
  & Required<Pick<ActionExecutorDeps, 'prepareDeploymentEnvironmentCreate'>>;

/**
 * Bind content custody when the effect runs: detached approval replay restores its root after executor construction.
 * The deployment owner loads on the first deployment effect; most daemons never run one (P03-CODE-COVERAGE).
 */
export function createRequesterBoundDeploymentActionDeps(
  host: Parameters<typeof createDaemonDeploymentActionDeps>[0],
): DaemonDeploymentDeps {
  const forContext = async (context: ActionExecutorContext) => {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
    const requesterArtifacts = readRequesterDeploymentArtifactStore(context.externalActionExecutionAuthorization);
    const [{ createDaemonDeploymentActionDeps }, { createEnvironmentDeployerArtifactStore }] = await Promise.all([
      import('@/deployments/createDaemonDeploymentActionDeps'), import('@/deployments/openEnvironmentArtifactForHost')]);
    const history = binding?.actionId === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1;
    const historyArtifacts = history && requester
      ? requesterArtifacts ?? createCredentialedAccountArtifactStore(requester.credentials)
      : undefined;
    const deployerArtifacts = !history && requester && createEnvironmentDeployerArtifactStore({ requester: requester.credentials,
      installed: host.installedCredentials, serverHttpBaseUrl: requester.serverHttpBaseUrl, context });
    return createDaemonDeploymentActionDeps(requester ? {
      ...host, credentials: requester.credentials, accountArtifacts: historyArtifacts || deployerArtifacts || host.accountArtifacts,
      savedSecretOperationContext: requester.savedSecretOperationContext,
      serverHttpBaseUrl: requester.serverHttpBaseUrl,
      readMachine: undefined,
    } : context.externalActionExecutionAuthorization
      // A signed root must not borrow the deciding invocation's private Settings snapshot.
      ? { ...host, accountArtifacts: requesterArtifacts ?? host.accountArtifacts, savedSecretOperationContext: undefined } : host);
  };
  return {
    deploymentAction: async (...args) => (await forContext(args[2])).deploymentAction(...args),
    deploymentTelemetrySet: async (...args) => (await forContext(args[1])).deploymentTelemetrySet(...args),
    deploymentRestore: async (...args) => (await forContext(args[1])).deploymentRestore(...args),
    prepareDeploymentRestore: async request => (await forContext(request.context)).prepareDeploymentRestore(request),
    deploymentBackupAction: async (...args) => (await forContext(args[2])).deploymentBackupAction(...args),
    projectReadinessRead: async (...args) => (await forContext(args[1])).projectReadinessRead(...args),
    prepareDeploymentEnvironmentCreate: async request => (await forContext(request.context)).prepareDeploymentEnvironmentCreate(request),
    deploymentTemplateInstantiate: async (...args) => (await forContext(args[1])).deploymentTemplateInstantiate(...args),
    deploymentMoveToRepository: async (...args) => (await forContext(args[1])).deploymentMoveToRepository(...args),
    prepareDeploymentTemplateInstantiation: async request => (await forContext(request.context)).prepareDeploymentTemplateInstantiation(request),
    resolveEnvironmentApprovalScope: async request => (await forContext(request.context)).resolveEnvironmentApprovalScope!(request),
    prepareDeploymentAction: async request => (await forContext(request.context)).prepareDeploymentAction(request),
    prepareDeploymentTeardown: async request => (await forContext(request.context)).prepareDeploymentTeardown(request),
    prepareHostReviewedChildren: async request => (await forContext(request.context)).prepareHostReviewedChildren(request),
    readSetupAppArtifact: async (input, context) => (await forContext(context)).readSetupAppArtifact(input, context),
    readPendingDeploymentRecovery: async (input, context) => (await forContext(context)).readPendingDeploymentRecovery(input, context),
  };
}
