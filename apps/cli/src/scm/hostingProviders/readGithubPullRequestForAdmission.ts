import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { HostingProviderPullRequestsCapability, HostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { ScmHostingProviderRefSchema, type ScmPullRequestSummary } from '@happier-dev/protocol/scm/pullRequests';
import {
  readScmHostingRepositoryIdentity,
  sameScmHostingRepositoryIdentity,
  type ScmHostingRepositoryIdentityV1,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { withRepositoryAccountSelectionFromRuntime } from '@/scm/withRepositoryAccountSelection';
import { logger } from '@/ui/logger';

import { runWithScmHostingProviderBinding, type ScmHostingProviderRuntimeBinding } from './registry';
import { createHostScmHostingProviderRuntimeServices } from './runtimeServices';

type PullRequestRead = Readonly<{
  repository: ScmHostingRepositoryIdentityV1<'github'>;
  number: number;
  accountSelection?: Readonly<{ account: QualifiedConnectedAccountRef; operationId: string }>;
  signal?: AbortSignal;
}>;
type PullRequestFilesRead = PullRequestRead & Readonly<{ headSha: string }>;
type GithubAdmissionRuntime = Parameters<typeof createHostScmHostingProviderRuntimeServices>[0];

/** Without a saved selection, undefined means no usable local GitHub sign-in. */
export async function readGithubPullRequestForAdmission(input: PullRequestRead): Promise<ScmPullRequestSummary | null | undefined> {
  return withGithubAdmissionRuntime(input, registry => readGithubPullRequestFromRuntime(input, registry));
}

export async function readGithubPullRequestChangedFilesForAdmission(input: PullRequestFilesRead) {
  return withGithubAdmissionRuntime(input, registry => readGithubPullRequestChangedFilesFromRuntime(input, registry));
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
  runtime: GithubAdmissionRuntime,
): Promise<ScmPullRequestSummary | null | undefined> {
  return readWithGithubAdmissionProvider(input, runtime, (provider, runtimeServices, reader) =>
    reader.getPullRequest({ provider, reference: { number: input.number }, signal: input.signal, runtimeServices }));
}

export async function readGithubPullRequestChangedFilesFromRuntime(input: PullRequestFilesRead, runtime: GithubAdmissionRuntime) {
  const { createGithubRestAdapter } = await import('@happier-dev/plugins-scm-github/daemon');
  return readWithGithubAdmissionProvider(input, runtime, (provider, runtimeServices, _reader, binding) =>
    runWithScmHostingProviderBinding(binding, () => createGithubRestAdapter().readPullRequestChangedPaths({
      provider, number: input.number, headSha: input.headSha, runtimeServices, signal: input.signal,
    })));
}

async function readWithGithubAdmissionProvider<T>(
  { repository, signal, accountSelection }: PullRequestRead,
  runtime: GithubAdmissionRuntime,
  read: (
    provider: ReturnType<typeof ScmHostingProviderRefSchema.parse>,
    runtimeServices: HostingProviderRuntimeServices,
    reader: HostingProviderPullRequestsCapability,
    binding: ScmHostingProviderRuntimeBinding,
  ) => Promise<T>,
): Promise<T | null | undefined> {
  const { GITHUB_SCM_HOSTING_PROVIDER_ID } = await import('@happier-dev/plugins-scm-github/daemon');
  if (!accountSelection) return run(runtime);
  const selected = await withRepositoryAccountSelectionFromRuntime({ ...accountSelection,
    providerId: GITHUB_SCM_HOSTING_PROVIDER_ID, signal: signal ?? new AbortController().signal,
  }, runtime, owner => run({ ...runtime, resolveConnectedAccountPurposeBindingOwner: () => owner }));
  // An unavailable explicit account is a failed head check, not an optional missing native login.
  return selected ?? null;

  async function run(runtime: GithubAdmissionRuntime): Promise<T | undefined> {
    const services = createHostScmHostingProviderRuntimeServices(runtime);
    const registry = await services.resolveScmHostingProviderRegistry(signal ? { signal } : undefined);
    const detected = registry.detectRemote({ remoteName: null, remoteUrl: `${repository.deployment}/${repository.repository}` });
    if (detected.kind !== 'resolved' || detected.provider.id !== GITHUB_SCM_HOSTING_PROVIDER_ID
      || !sameScmHostingRepositoryIdentity(readScmHostingRepositoryIdentity(detected.provider), repository)) return undefined;
    const binding = registry.getProvider(detected.provider.id)?.runtime;
    const reader = registry.getPullRequests(detected.provider.id);
    const resolveToken = services.resolveScmHostingTokenMaterialization;
    if (!binding || !reader || !resolveToken) return undefined;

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
      }, reader, binding);
    } catch (error) {
      signal?.throwIfAborted();
      if (error === unavailableSignIn
        || (isPluginError(error) && error.code === 'plugin_connected_account_native_unavailable')) return undefined;
      throw error;
    }
  }
}
