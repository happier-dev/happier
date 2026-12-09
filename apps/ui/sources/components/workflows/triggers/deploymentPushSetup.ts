import {
  GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1, GITLAB_DEPLOYMENT_PUSH_EVENT_REF_V1,
  readGithubRepositoryIdFromEventSourceV1,
} from '@happier-dev/protocol/automations/event-setup-result';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AutomationDeploymentTriggerV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { AutomationPluginEventDefinitionTrigger, AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { PluginEventAutomationSetupSeed } from '@/components/automations/editor/pluginEventAutomationSetup';
import { t } from '@/text';

export type DeploymentPushSetupConfig = Readonly<{
  environment: DeploymentEnvironmentRefV1;
  targetLinkId: string;
  project: WorkflowProjectTargetV1;
  protection: DeploymentEnvironmentHeaderV1['protection'];
  /** Repository and GitLab instance inputs already known from the Environment's Source. */
  repository?: string;
  provider?: Readonly<{ kind: 'gitlab'; baseUrl: string }>;
}>;

/** Use the existing Event setup for the Environment's forge. */
export function buildDeploymentPushEventSeed(config: DeploymentPushSetupConfig): PluginEventAutomationSetupSeed {
  const heading = { title: t('workflows.examples.deployOnPush.title'), description: t('projects.deployments.pushSetupDescription') };
  const setupInput = config.repository ? { repository: config.repository } : {};
  if (config.provider?.kind === 'gitlab') {
    return {
      eventRef: GITLAB_DEPLOYMENT_PUSH_EVENT_REF_V1,
      setupInput: { ...setupInput, baseUrl: config.provider.baseUrl },
      heading,
      requesterConnectedAccountService: GITLAB_CONNECTED_ACCOUNT_SERVICE,
      allowedObservationTransports: ['durablePush'],
    };
  }
  return {
    eventRef: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
    setupInput,
    heading,
    requesterConnectedAccountService: GITHUB_CONNECTED_ACCOUNT_SERVICE,
    allowedObservationTransports: ['checkpointedPull'],
  };
}

/** Translate the editor draft while retaining the owner's other saved filters. */
export function buildDeploymentPushFilter(branch: string, existing?: AutomationDeploymentTriggerV1) {
  const { triggerId: _triggerId, branch: _branch, ...filter } = existing ?? {};
  return { ...filter, ...(branch.trim() ? { branch: branch.trim() } : {}) };
}

type DeploymentPushSource = AutomationTriggerDefinitionInput | Omit<AutomationPluginEventDefinitionTrigger, 'enabled'>;

/** The Home decides whether a selected GitHub source can register a managed hook. */
export function readDeploymentPushManagedRepositoryId(trigger: DeploymentPushSource | null | undefined): string | undefined {
  if (!trigger || trigger.kind !== 'pluginEvent' || !('eventRef' in trigger)
    || !('observationTransport' in trigger) || trigger.observationTransport.kind !== 'checkpointedPull'
    || !('sourceInstanceId' in trigger) || typeof trigger.sourceInstanceId !== 'string'
    || trigger.eventRef.pluginId !== GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId
    || trigger.eventRef.localId !== GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1) return undefined;
  return readGithubRepositoryIdFromEventSourceV1(trigger.sourceInstanceId);
}

/** Fixed destination operands only. The trigger owner binds SHA/requestKey from its admitted occurrence. */
export function buildDeploymentPushRequest(
  config: Omit<DeploymentPushSetupConfig, 'protection'>,
  trigger: AutomationTriggerDefinitionInput,
  actionApproval?: 'automatic' | 'ask',
  branch?: string,
) {
  const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'deploy-on-push');
  if (!starter) throw new Error('deploy-on-push starter unavailable');
  const managedGithubRepositoryId = readDeploymentPushManagedRepositoryId(trigger);
  return {
    ...(managedGithubRepositoryId === undefined ? {} : { managedGithubRepositoryId }),
    target: { kind: 'inline' as const, definition: starter.definition },
    project: config.project,
    executionTarget: { kind: 'detached_run' as const },
    trigger,
    inputs: { serverId: config.environment.serverId, environmentId: config.environment.environmentId,
      targetLinkId: config.targetLinkId },
    deployment: buildDeploymentPushFilter(branch ?? ''),
    deploymentEnvironment: { serverId: config.environment.serverId, projectSourceId: config.environment.projectSourceId,
      environmentId: config.environment.environmentId },
    ...(actionApproval === undefined ? {} : { actionApproval }),
  };
}
