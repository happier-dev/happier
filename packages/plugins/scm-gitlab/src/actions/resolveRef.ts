import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  normalizeScmHostingRepositoryIdentity,
  sameScmHostingRepositoryIdentity,
  type ScmHostingRepositoryIdentityV1,
} from '@happier-dev/plugin-sdk/scm';

import { authorizeGitlabBoundAccount } from '../triage/configuredInstance.js';
import { GITLAB_ACCOUNT_EXECUTION, GITLAB_CONNECTED_ACCOUNT_PURPOSE, GITLAB_NETWORK_HOST_ACCESS_IDS } from '../triage/contribution.js';
import { createGitlabHttpFetcher, readGitlabConnectedAccounts } from '../triage/invocation.js';
import { buildGitlabApiUrl, requestGitlabJson } from '../triage/http/gitlabClient.js';
import { admitGitlabV1Deployment } from '../triage/origin.js';
import type { GitlabFailure } from '../triage/types.js';
import { GITLAB_RESOLVE_REF_ACTION_ID } from './resolveRefActionIds.js';
import {
  GitlabResolveRefInputV1Schema,
  GitlabResolveRefRepositoryIdsV1Schema,
  GitlabResolveRefResultV1Schema,
} from './resolveRefContracts.js';

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function positiveId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function unavailable(failure: GitlabFailure) {
  return projectNativeJsonValueForTransport(GitlabResolveRefResultV1Schema.parse({
    kind: 'unavailable',
    failure,
  }));
}

function unsupported(code: string): GitlabFailure {
  return { class: 'unsupportedContract', code };
}

async function readGitlabResolveRefTarget(input: Readonly<{
  repository: ScmHostingRepositoryIdentityV1;
  ref?: string;
}>, context: PluginAccountActionContext) {
  if (input.repository.kind !== 'gitlab') {
    return { kind: 'unavailable' as const, failure: unsupported('gitlab_resolve_ref_unavailable') };
  }
  const admission = admitGitlabV1Deployment(input.repository.deployment);
  if (admission.kind === 'rejected') return { kind: 'unavailable' as const, failure: admission.failure };

  const binding = await context.services.connectedAccounts.getBinding(
    GITLAB_CONNECTED_ACCOUNT_PURPOSE,
    { signal: context.signal },
  );
  if (binding === null) {
    return {
      kind: 'unavailable' as const,
      failure: {
        class: 'authentication' as const,
        code: 'account-not-connected',
        detail: 'No GitLab Connected Account is selected for this requester.',
      },
    };
  }

  const authorized = await authorizeGitlabBoundAccount({
    ...(context.requestId === undefined ? {} : { requestId: context.requestId }),
    instance: {
      binding: {
        purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
        account: binding.account,
      },
    },
    origin: admission.origin,
    connectedAccounts: readGitlabConnectedAccounts(context),
    signal: context.signal,
  });
  if (authorized.kind === 'failed') return { kind: 'unavailable' as const, failure: authorized.failure };

  const project = await requestGitlabJson({
    invocation: authorized.resolved.invocation,
    url: buildGitlabApiUrl(admission.origin, `/projects/${encodeURIComponent(input.repository.repository)}`),
    fetcher: createGitlabHttpFetcher(context),
    signal: context.signal,
    nowMs: Date.now(),
  });
  if (project.kind === 'failed') return { kind: 'unavailable' as const, failure: project.failure };

  const projectBody = record(project.response.body);
  const projectId = projectBody === null ? null : positiveId(projectBody.id);
  const namespace = projectBody === null ? null : record(projectBody.namespace);
  const namespaceId = namespace === null ? null : positiveId(namespace.id);
  const projectIdentity = normalizeScmHostingRepositoryIdentity({
    kind: 'gitlab', deployment: admission.origin.normalized, repository: projectBody?.path_with_namespace,
  });
  const defaultBranch = projectBody === null || typeof projectBody.default_branch !== 'string'
    ? null
    : projectBody.default_branch;
  const branch = input.ref?.replace(/^refs\/heads\//u, '') ?? defaultBranch;
  if (projectId === null || namespaceId === null || !sameScmHostingRepositoryIdentity(projectIdentity, normalizeScmHostingRepositoryIdentity(input.repository)) || !branch) {
    return { kind: 'unavailable' as const, failure: unsupported('gitlab_resolve_ref_unavailable') };
  }

  const branchResponse = await requestGitlabJson({
    invocation: authorized.resolved.invocation,
    url: buildGitlabApiUrl(admission.origin, `/projects/${projectId}/repository/branches/${encodeURIComponent(branch)}`),
    fetcher: createGitlabHttpFetcher(context),
    signal: context.signal,
    nowMs: Date.now(),
  });
  if (branchResponse.kind === 'failed') return { kind: 'unavailable' as const, failure: branchResponse.failure };

  const branchBody = record(branchResponse.response.body);
  const commit = branchBody === null ? null : record(branchBody.commit);
  const headSha = commit !== null && typeof commit.id === 'string' && /^[a-fA-F0-9]{40}$/u.test(commit.id)
    ? commit.id
    : null;
  if (branchBody === null || branchBody.name !== branch || headSha === null) {
    return { kind: 'unavailable' as const, failure: unsupported('gitlab_resolve_ref_unavailable') };
  }

  const repositoryIds = GitlabResolveRefRepositoryIdsV1Schema.safeParse({
    repositoryId: projectId,
    ownerId: namespaceId,
  });
  if (!repositoryIds.success) {
    return { kind: 'unavailable' as const, failure: unsupported('gitlab_resolve_ref_unavailable') };
  }

  return {
    kind: 'value' as const,
    value: {
      repository: input.repository,
      branch: input.ref ?? branch,
      headSha,
      repositoryIds: repositoryIds.data,
    },
  };
}

export const GITLAB_RESOLVE_REF_ACTIONS_V1 = {
  [GITLAB_RESOLVE_REF_ACTION_ID]: {
    title: { key: 'plugins.scmGitlab.text.readGitlabBranchHead', fallback: 'Read GitLab branch HEAD' },
    description: 'Resolves the requested repository branch, or its default branch, to an exact current GitLab commit.',
    surfaces: ['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin'] as const,
    placementBindings: [],
    dangerLevel: 'safe' as const,
    readOnly: true as const,
    returnsContent: 'none' as const,
    execution: GITLAB_ACCOUNT_EXECUTION,
    inputSchema: GitlabResolveRefInputV1Schema.jsonSchema,
    resultSchema: GitlabResolveRefResultV1Schema.jsonSchema,
    hostAccess: [...GITLAB_NETWORK_HOST_ACCESS_IDS, GITLAB_CONNECTED_ACCOUNT_PURPOSE],
    async run(raw: unknown, context: PluginAccountActionContext) {
      const input = GitlabResolveRefInputV1Schema.parse(raw);
      try {
        const result = await readGitlabResolveRefTarget(input, context);
        return result.kind === 'value'
          ? projectNativeJsonValueForTransport(GitlabResolveRefResultV1Schema.parse(result))
          : unavailable(result.failure);
      } catch (error) {
        if (isPluginError(error)) throw error;
        return unavailable({ class: 'unknown', code: 'gitlab_resolve_ref_unavailable' });
      }
    },
  },
};
