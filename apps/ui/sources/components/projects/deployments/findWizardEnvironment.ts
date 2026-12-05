import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { HappyError } from '@/utils/errors/errors';

import { createDeploymentReadTransport, type DeploymentEnvironmentNamePage } from './deploymentReadTransport';
import type { DeploymentPlatformTarget } from './platformTargetLink';

export type WizardEnvironmentMatch = Readonly<{
  kind: 'open' | 'name-taken';
  environment: DeploymentEnvironmentNamePage['items'][number];
}>;

/** Resolve a saved Environment before the wizard spends Create or Link. */
export async function findWizardEnvironment(lifetime: ServerAccountScopeLifetime, choice: Readonly<{
  projectSourceId: string;
  name: string;
  protection: DeploymentEnvironmentHeaderV1['protection'];
  /** null: the Home deploys this platform Environment with no Machine. */
  machineId: string | null;
  platform: Pick<DeploymentPlatformTarget, 'pluginId' | 'targetId'> | null;
}>): Promise<WizardEnvironmentMatch | null> {
  const transport = createDeploymentReadTransport(lifetime);
  const scope = { ...lifetime.scope, projectSourceId: choice.projectSourceId };
  const signal = new AbortController().signal;
  let cursor: string | null = null;
  let partial = false;
  do {
    const page = await transport.readEnvironmentNames(scope, { cursor: cursor ?? undefined }, { signal });
    if (!page.ok) {
      const { code, retryable, ...failure } = page.failure;
      throw new HappyError(code, retryable, { code, ...failure });
    }
    const links = new Map(page.value.runtimeTargetLinks?.map(link => [link.id, link]));
    for (const environment of page.value.items) {
      if (environment.name !== choice.name || environment.protection !== choice.protection || environment.purpose !== 'standard') continue;
      const link = environment.runtimeTargetLinkId && links.get(environment.runtimeTargetLinkId);
      if (link) {
        const samePlace = choice.platform
          ? link.source.kind === 'plugin' && link.source.contribution.pluginId === choice.platform.pluginId
            && link.source.contribution.localId === choice.platform.targetId
          : link.source.kind === 'host' && choice.machineId !== null && link.machines.includes(choice.machineId);
        if (samePlace) return { kind: choice.platform ? 'name-taken' : 'open', environment };
      } else if (choice.platform && !environment.runtimeTargetLinkId && environment.controllerMachineId === choice.machineId) {
        // Create may have settled before Link refused. Recover the draft only for its intended place.
        const detail = await transport.readEnvironment(scope, environment.id, { signal });
        if (!detail.ok) {
          const { code, retryable, ...failure } = detail.failure;
          throw new HappyError(code, retryable, { code, ...failure });
        }
        if (detail.value.content === null) { partial = true; continue; }
        const intended = detail.value.content.intendedPlatform;
        if (intended?.pluginId === choice.platform.pluginId && intended.localId === choice.platform.targetId) {
          return { kind: 'name-taken', environment };
        }
      }
    }
    partial ||= page.value.coverage === 'partial';
    cursor = page.value.nextCursor;
  } while (cursor !== null);
  if (partial) throw new HappyError('deployment_content_unavailable', false, { code: 'deployment_content_unavailable' });
  return null;
}

/**
 * Deploy an app's "Use <Environment>" (R6 D9): the Environment that already deploys the chosen resource, read once at the
 * press for what its own Deploy needs (its controller and, for a repository, the branch it deploys).
 */
export async function readWizardEnvironmentDeploy(lifetime: ServerAccountScopeLifetime, environment: Readonly<{
  projectSourceId: string;
  environmentId: string;
}>): Promise<Readonly<{ controllerMachineId: string | null; ref: string | null; name: string; revision: number }>> {
  const transport = createDeploymentReadTransport(lifetime);
  const detail = await transport.readEnvironment({ ...lifetime.scope, projectSourceId: environment.projectSourceId },
    environment.environmentId, { signal: new AbortController().signal });
  if (!detail.ok) {
    const { code, retryable, ...failure } = detail.failure;
    throw new HappyError(code, retryable, { code, ...failure });
  }
  const { content } = detail.value;
  if (content === null) throw new HappyError('deployment_content_unavailable', false, { code: 'deployment_content_unavailable' });
  const { definition, name } = content;
  return { controllerMachineId: detail.value.environment.controllerMachineId,
    ref: definition.kind === 'repository' ? definition.ref : null, name, revision: detail.value.environment.revision };
}
