import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { ScmHostingProviderRefSchema, type ScmPullRequestSummary } from '@happier-dev/protocol/scm/pullRequests';
import {
  readScmHostingRepositoryIdentity,
  sameScmHostingRepositoryIdentity,
  type ScmHostingRepositoryIdentityV1,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { logger } from '@/ui/logger';

import { createHostScmHostingProviderRuntimeServices } from './runtimeServices';

type PullRequestRead = Readonly<{
  repository: ScmHostingRepositoryIdentityV1<'github'>;
  number: number;
  signal?: AbortSignal;
}>;

/** Undefined means there is no usable GitHub sign-in on this computer for the repository. */
export async function readGithubPullRequestForAdmission(input: PullRequestRead): Promise<ScmPullRequestSummary | null | undefined> {
  const { signal } = input;
  const { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } = await import('@happier-dev/plugins-scm-github/daemon');
  signal?.throwIfAborted();
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  try {
    await lease.registry.activateContributionsOnDemand([{
      pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, family: 'scmHostingProviders', localId: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID,
    }]);
    signal?.throwIfAborted();
    return await readGithubPullRequestFromRuntime(input, lease.registry);
  } finally {
    await lease.release().catch(() => logger.debug('Could not release the pull request runtime lease'));
  }
}

export async function readGithubPullRequestFromRuntime(
  { repository, number, signal }: PullRequestRead,
  runtime: Parameters<typeof createHostScmHostingProviderRuntimeServices>[0],
): Promise<ScmPullRequestSummary | null | undefined> {
  const { GITHUB_SCM_HOSTING_PROVIDER_ID } = await import('@happier-dev/plugins-scm-github/daemon');
  const services = createHostScmHostingProviderRuntimeServices(runtime);
  const registry = await services.resolveScmHostingProviderRegistry(signal ? { signal } : undefined);
  const detected = registry.detectRemote({ remoteName: null, remoteUrl: `${repository.deployment}/${repository.repository}` });
  if (detected.kind !== 'resolved' || detected.provider.id !== GITHUB_SCM_HOSTING_PROVIDER_ID
    || !sameScmHostingRepositoryIdentity(readScmHostingRepositoryIdentity(detected.provider), repository)) return undefined;
  const reader = registry.getPullRequests(detected.provider.id);
  const resolveToken = services.resolveScmHostingTokenMaterialization;
  if (!reader || !resolveToken) return undefined;

  // A missing local sign-in and a refusal of an actual remote read are different outcomes.
  const unavailableSignIn = new Error('github_sign_in_unavailable');
  try {
    return await reader.getPullRequest({
      provider: ScmHostingProviderRefSchema.parse(detected.provider), reference: { number }, ...(signal ? { signal } : {}),
      runtimeServices: {
        ...services,
        async resolveScmHostingTokenMaterialization(request, options) {
          const result = await resolveToken(request, options);
          if (result.kind === 'missing') throw unavailableSignIn;
          return result;
        },
      },
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error === unavailableSignIn
      || (isPluginError(error) && error.code === 'plugin_connected_account_native_unavailable')) return undefined;
    throw error;
  }
}
