import type { DeploymentEnvironmentReadCollectionV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { HappyError } from '@/utils/errors/errors';

import { createDeploymentReadTransport, type DeploymentEnvironmentNamePage } from './deploymentReadTransport';
import type { DeploymentPlatformTarget } from './platformTargetLink';
import { readLoadedProjectEnvironmentCollection } from './useDeploymentProject';

export type WizardEnvironmentMatch = Readonly<{
  kind: 'open' | 'name-taken';
  environment: DeploymentEnvironmentNamePage['items'][number];
}>;

export type FindWizardEnvironmentChoice = Readonly<{
  projectSourceId: string;
  name: string;
  protection: DeploymentEnvironmentHeaderV1['protection'];
  /** null: the Home deploys this platform Environment with no Machine. */
  machineId: string | null;
  platform: Pick<DeploymentPlatformTarget, 'pluginId' | 'targetId'> | null;
}>;

export type FindWizardEnvironmentOptions = Readonly<{
  signal?: AbortSignal;
  /** Optional pre-loaded complete collection; defaults to reusing the shared project controller if ready. */
  loadedCollection?: DeploymentEnvironmentReadCollectionV1 | null;
}>;

function throwIfWizardAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new HappyError('cancelled', false, { code: 'cancelled' });
  }
}

function matchWizardEnvironmentInCollection(
  collection: DeploymentEnvironmentReadCollectionV1,
  choice: FindWizardEnvironmentChoice,
): WizardEnvironmentMatch | null {
  let partial = false;
  for (const item of collection.items) {
    const { environment } = item;
    if (environment.projectSourceId !== choice.projectSourceId || environment.deletedAtMs !== undefined) continue;
    if (item.title !== choice.name || environment.protection !== choice.protection || environment.purpose !== 'standard') continue;
    const namedEnvironment: DeploymentEnvironmentNamePage['items'][number] = { ...environment, name: item.title };
    const link = environment.runtimeTargetLinkId ? item.runtimeTargetLink : null;
    if (link) {
      const samePlace = choice.platform
        ? link.source.kind === 'plugin' && link.source.contribution.pluginId === choice.platform.pluginId
          && link.source.contribution.localId === choice.platform.targetId
        : link.source.kind === 'host' && choice.machineId !== null && link.machines.includes(choice.machineId);
      if (samePlace) return { kind: choice.platform ? 'name-taken' : 'open', environment: namedEnvironment };
    } else if (choice.platform && !environment.runtimeTargetLinkId && environment.controllerMachineId === choice.machineId) {
      if (environment.contentRedacted === true) { partial = true; continue; }
      const intended = item.intendedPlatform;
      if (intended?.pluginId === choice.platform.pluginId && intended.localId === choice.platform.targetId) {
        return { kind: 'name-taken', environment: namedEnvironment };
      }
    }
  }
  if (partial) throw new HappyError('deployment_content_unavailable', false, { code: 'deployment_content_unavailable' });
  return null;
}

/** Resolve a saved Environment before the wizard spends Create or Link. */
export async function findWizardEnvironment(
  lifetime: ServerAccountScopeLifetime,
  choice: FindWizardEnvironmentChoice,
  options?: FindWizardEnvironmentOptions,
): Promise<WizardEnvironmentMatch | null> {
  const signal = options?.signal ?? new AbortController().signal;
  throwIfWizardAborted(signal);
  const loaded = options?.loadedCollection !== undefined
    ? options.loadedCollection
    : readLoadedProjectEnvironmentCollection(lifetime, choice.projectSourceId);
  if (loaded && !loaded.hasNextPage && loaded.coverage !== 'partial') {
    return matchWizardEnvironmentInCollection(loaded, choice);
  }
  const transport = createDeploymentReadTransport(lifetime);
  const scope = { ...lifetime.scope, projectSourceId: choice.projectSourceId };
  let cursor: string | null = null;
  let partial = false;
  do {
    throwIfWizardAborted(signal);
    const page = await transport.readEnvironmentNames(scope, { cursor: cursor ?? undefined }, { signal });
    throwIfWizardAborted(signal);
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
        throwIfWizardAborted(signal);
        const detail = await transport.readEnvironment(scope, environment.id, { signal });
        throwIfWizardAborted(signal);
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
export async function readWizardEnvironmentDeploy(
  lifetime: ServerAccountScopeLifetime,
  environment: Readonly<{ projectSourceId: string; environmentId: string }>,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<Readonly<{ controllerMachineId: string | null; ref: string | null; name: string; revision: number }>> {
  const { environment: header, content } = await readWizardEnvironment(lifetime, environment, options);
  if (content === null) throw new HappyError('deployment_content_unavailable', false, { code: 'deployment_content_unavailable' });
  const { definition, name } = content;
  return { controllerMachineId: header.controllerMachineId,
    ref: definition.kind === 'repository' ? definition.ref : null, name, revision: header.revision };
}

/** The Environment as it is saved now: what a change to it is made against. */
export async function readWizardEnvironment(
  lifetime: ServerAccountScopeLifetime,
  environment: Readonly<{ projectSourceId: string; environmentId: string }>,
  options?: Readonly<{ signal?: AbortSignal }>,
) {
  const signal = options?.signal ?? new AbortController().signal;
  throwIfWizardAborted(signal);
  const transport = createDeploymentReadTransport(lifetime);
  const detail = await transport.readEnvironment(
    { ...lifetime.scope, projectSourceId: environment.projectSourceId },
    environment.environmentId,
    { signal },
  );
  throwIfWizardAborted(signal);
  if (!detail.ok) {
    const { code, retryable, ...failure } = detail.failure;
    throw new HappyError(code, retryable, { code, ...failure });
  }
  return detail.value;
}
