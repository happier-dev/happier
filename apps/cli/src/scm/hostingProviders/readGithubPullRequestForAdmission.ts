import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { HostingProviderPullRequestsCapability, HostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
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
  return withGithubAdmissionRuntime(input, registry => readGithubPullRequestFromRuntime(input, registry));
}

export async function readGithubPullRequestChangedFilesForAdmission(input: PullRequestRead & Readonly<{ headSha: string }>) {
  const { createGithubRestAdapter } = await import('@happier-dev/plugins-scm-github/daemon');
  return withGithubAdmissionRuntime(input, registry => readWithGithubAdmissionProvider(input, registry, (provider, runtimeServices) =>
    createGithubRestAdapter().readPullRequestChangedPaths({
      provider, number: input.number, headSha: input.headSha, runtimeServices, signal: input.signal,
    })));
}

async function withGithubAdmissionRuntime<T>(
  input: PullRequestRead,
  read: (registry: Awaited<ReturnType<typeof acquireAuthoritativePluginRuntimeRegistryLease>>['registry']) => Promise<T>,
): Promise<T> {
  const { signal } = input;
  const { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } = await import('@happier-dev/plugins-scm-github/daemon');
  signal?.throwIfAborted();
  const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
  try {
    await lease.registry.activateContributionsOnDemand([{
      pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, family: 'scmHostingProviders', localId: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID,
    }]);
    signal?.throwIfAborted();
    return await read(lease.registry);
  } finally {
    await lease.release().catch(() => logger.debug('Could not release the pull request runtime lease'));
  }
}

export async function readGithubPullRequestFromRuntime(
  input: PullRequestRead,
  runtime: Parameters<typeof createHostScmHostingProviderRuntimeServices>[0],
): Promise<ScmPullRequestSummary | null | undefined> {
  return readWithGithubAdmissionProvider(input, runtime, (provider, runtimeServices, reader) =>
    reader.getPullRequest({ provider, reference: { number: input.number }, signal: input.signal, runtimeServices }));
}

async function readWithGithubAdmissionProvider<T>(
  { repository, signal }: PullRequestRead,
  runtime: Parameters<typeof createHostScmHostingProviderRuntimeServices>[0],
  read: (
    provider: ReturnType<typeof ScmHostingProviderRefSchema.parse>,
    runtimeServices: HostingProviderRuntimeServices,
    reader: HostingProviderPullRequestsCapability,
  ) => Promise<T>,
): Promise<T | undefined> {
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
    return await read(ScmHostingProviderRefSchema.parse(detected.provider), {
      ...services,
      async resolveScmHostingTokenMaterialization(request, options) {
        const result = await resolveToken(request, options);
        if (result.kind === 'missing') throw unavailableSignIn;
        return result;
      },
    }, reader);
  } catch (error) {
    signal?.throwIfAborted();
    if (error === unavailableSignIn
      || (isPluginError(error) && error.code === 'plugin_connected_account_native_unavailable')) return undefined;
    throw error;
  }
}
