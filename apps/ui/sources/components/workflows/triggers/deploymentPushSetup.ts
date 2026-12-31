import { GITHUB_HOME_APP_INSTALL_PATH_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { GithubHomeAppInstallResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { resolveGithubHomeAppFailureCopy } from '@/components/plugins/homeChannelApps/githubHomeAppFailureCopy';
import { homeAppRefusal, postToHome } from '@/components/plugins/homeChannelApps/homeAppApproval';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import type { PluginEventTriggerInput } from './sessionTriggerForm';
import {
  GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1, GITLAB_DEPLOYMENT_PUSH_EVENT_REF_V1,
  readGithubRepositoryIdFromEventSourceV1,
} from '@happier-dev/protocol/automations/event-setup-result';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AutomationDeploymentTriggerV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { AutomationPluginEventDefinitionTrigger, AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { PluginEventAutomationSetupSeed } from '@/components/automations/editor/pluginEventAutomationSetup';
import { t } from '@/text';

export type DeploymentPushSetupConfig = Readonly<{
  environment: DeploymentEnvironmentRefV1;
  targetLinkId: string;
}> & (
  Readonly<{ hosted: true; repository: string; repositoryId: string }>
  | Readonly<{ hosted?: false; project: WorkflowProjectTargetV1; repository?: string;
      provider?: Readonly<{ kind: 'gitlab'; baseUrl: string }> }>
);

/**
 * Why Deploy on push can't be set up on an Environment without a controller; null while a fact is unread or nothing is in
 * the way. Each line is one case: a case that becomes possible loses its line and its sentence.
 */
export function describeHostedDeploymentPushRefusal(facts: Readonly<{
  ownEnvironment: boolean;
  target: Readonly<{ pluginId: string; targetKind: string }>;
  source: Pick<ProjectSourceV1, 'repository'> | undefined;
  /** The Git repository the platform's project is connected to; undefined while the linked target is unread. */
  platformGit: Readonly<{ type: string }> | null | undefined;
  /** Whether this Home runs its own GitHub App; undefined until the Home has answered. */
  homeGithubApp: boolean | undefined;
}>): string | null {
  const { source } = facts;
  if (!facts.ownEnvironment) return t('projects.deployments.overviewStatus.pushNeeds.ownEnvironment');
  if (!requiresPrivateBrokerDeploymentCustodyV1(facts.target.pluginId, facts.target.targetKind)) return t('projects.deployments.overviewStatus.pushNeeds.vercel');
  if (source && source.repository?.provider.kind !== 'github') return t('projects.deployments.overviewStatus.pushNeeds.github');
  if (source?.repository && facts.platformGit !== undefined && facts.platformGit?.type !== 'github') {
    return t('projects.deployments.overviewStatus.pushNeeds.vercelGit', { repository: source.repository.repository.nameWithOwner });
  }
  if (facts.homeGithubApp === false) return t('projects.deployments.overviewStatus.pushNeeds.homeGithubApp');
  return null;
}

/** What the Home answered when the person opened the setup, in words that fit a setup without its own approval step. */
export function describeHostedDeploymentPushFailure(code: string, repository: string): string {
  if (code === 'route_unavailable') return t('projects.deployments.overviewStatus.pushNeeds.homeGithubApp');
  if (code === 'github_app_not_installed') return t('projects.deployments.overviewStatus.pushNeeds.githubAppConnection', {
    repository, tab: t('settingsPlugins.eventAutomationComposer.githubHomeApp.tab') });
  return resolveGithubHomeAppFailureCopy(code);
}

export async function readHostedDeploymentPushSource(
    repository: string, repositoryId: string, accountLifetime: ServerAccountScopeLifetime,
): Promise<PluginEventTriggerInput> {
  const result = GithubHomeAppInstallResultV1Schema.parse(await postToHome(accountLifetime,
    GITHUB_HOME_APP_INSTALL_PATH_V1, { repository }));
  const connected = 'connected' in result ? result.connected : undefined;
  if (!connected?.targetMaterialization) throw homeAppRefusal('github_app_not_installed');
  return {
    kind: 'pluginEvent', enabled: true, sourceContractVersion: 1,
    sourceInstanceId: `${connected.sourceInstanceId}:repository:${repositoryId}`,
    sourceConfig: { repositoryId },
    displayLabel: repository, filter: null, maximumObservationAgeMs: null,
    eventRef: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
    observationTransport: {
      kind: 'durablePush', webhookEndpointId: connected.webhookEndpointId,
      endpointMaterializationRef: connected.targetMaterialization,
      webhookRoutingSourceInstanceId: connected.sourceInstanceId,
    },
  };
}

export function saveDeploymentPushTrigger(config: DeploymentPushSetupConfig, trigger: AutomationTriggerDefinitionInput,
    approval: 'automatic' | 'ask' | undefined, branch: string, options?: Parameters<typeof addWorkflowTrigger>[1]) {
  return addWorkflowTrigger(buildDeploymentPushRequest(config, trigger, approval, branch), options);
}

/** Use the existing Event setup for the Environment's forge. */
export function buildDeploymentPushEventSeed(config: Exclude<DeploymentPushSetupConfig, { hosted: true }>): PluginEventAutomationSetupSeed {
  const heading = { title: t('workflows.examples.deployOnPush.title'), description: t('projects.deployments.pushSetupDescription') };
  const setupInput: NonNullable<PluginEventAutomationSetupSeed['setupInput']> = config.repository ? { repository: config.repository } : {};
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
  config: DeploymentPushSetupConfig,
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
    ...(config.hosted ? {} : { project: config.project }),
    executionTarget: { kind: 'detached_run' as const },
    trigger,
    inputs: { serverId: config.environment.serverId, environmentId: config.environment.environmentId,
      targetLinkId: config.targetLinkId },
    deployment: { ...buildDeploymentPushFilter(branch ?? ''), ...(config.hosted ? { brokerManaged: true as const } : {}) },
    deploymentEnvironment: { serverId: config.environment.serverId, projectSourceId: config.environment.projectSourceId,
      environmentId: config.environment.environmentId },
    ...(actionApproval === undefined ? {} : { actionApproval }),
  };
}
