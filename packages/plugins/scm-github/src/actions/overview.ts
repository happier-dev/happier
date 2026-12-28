import { SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID } from '@happier-dev/plugin-sdk/scm/hosting';
import { readTriageResponseHeaderV1 } from '@happier-dev/triage-protocol/v1';
import { selectGithubRepositoryAccount, type GithubHttpInvocationContextV1 } from '../observations/githubHttpInvocation.js';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/plugin-sdk/scm';
import { createGithubNativeApiClient, decodeGithubJsonResponse, type GithubApiMediaClientV1 } from '../observations/githubApiClient.js';
import { classifyGithubResponseFailure, classifyGithubTransportFailure } from '../observations/githubResponseFailure.js';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../observations/githubProviderContracts.js';
import { readGithubRepositoryDefaultBranchV1 } from '../repositoryProvisioning/githubRepositoryMapping.js';
import { githubRecord } from './mapping.js';
import { GithubWorkflowShaV1Schema } from './identity.js';
import { githubCiRepositoryUrl, GithubCiReadError, requestGithubCiJson } from './reads.js';
import { resolveGithubWorkflowRefV1 } from './workflowInputs.js';
import { GITHUB_OVERVIEW_TARGET_ACTION_ID, GithubOverviewRepositoryIdsV1Schema, GithubOverviewTargetInputV1Schema, GithubOverviewTargetResultV1Schema } from './overviewContracts.js';
import { GITHUB_ACCOUNT_EXECUTION } from '../triage/readActions.js';
import { buildGithubApiUrl } from '../triage/locator.js';
import { decodeGithubRepositoryMetadata } from '../triage/repositories.js';

async function readOverviewRepository(client: GithubApiMediaClientV1, repository: ScmHostingRepositoryIdentityV1) {
  const url = githubCiRepositoryUrl(repository);
  const response = await client.requestWithoutFollowingRedirects({ url });
  if (response.status === 301) {
    // GitHub redirects the old name to its numeric repository endpoint after a rename.
    const location = readTriageResponseHeaderV1(response.headers, 'location');
    const destination = location === null ? null : URL.parse(location, url);
    const repositoryId = destination?.pathname.match(/^\/repositories\/([1-9][0-9]*)$/u)?.[1];
    if (destination === null || repositoryId === undefined || destination.href !== buildGithubApiUrl(['repositories', repositoryId])) {
      throw new RangeError('GitHub repository mismatch');
    }
    const result = await requestGithubCiJson(client, destination.href);
    if (result.kind !== 'value') throw new RangeError('Default branch is unavailable');
    const raw = githubRecord(result.value);
    const metadata = decodeGithubRepositoryMetadata(raw);
    if (metadata?.repositoryId !== repositoryId || metadata.repositoryKey === null) {
      throw new RangeError('GitHub repository mismatch');
    }
    return { raw, canonicalRepository: { ...repository, repository: metadata.repositoryKey } };
  }
  if (response.status !== 200) throw new GithubCiReadError(classifyGithubResponseFailure(response, Date.now()));
  const raw = githubRecord(decodeGithubJsonResponse(response));
  if (typeof raw.full_name !== 'string' || raw.full_name.toLowerCase() !== repository.repository.toLowerCase()) {
    throw new RangeError('GitHub repository mismatch');
  }
  return { raw, canonicalRepository: repository };
}

/** Repository metadata names the default ref; the existing ref owner resolves its current commit. */
export async function readGithubOverviewTargetV1(client: GithubApiMediaClientV1, repository: ScmHostingRepositoryIdentityV1, ref?: string) {
  const { raw, canonicalRepository } = await readOverviewRepository(client, repository);
  const branch = ref ?? readGithubRepositoryDefaultBranchV1(raw);
  if (!branch) throw new RangeError('Default branch is unavailable');
  const owner = raw.owner;
  const ids = GithubOverviewRepositoryIdsV1Schema.safeParse({ repositoryId: raw.id,
    ownerId: owner && typeof owner === 'object' && 'id' in owner ? owner.id : undefined });
  const target = { repository, branch, ...(canonicalRepository === repository ? {} : { canonicalRepository }),
    ...(ids.success ? { repositoryIds: ids.data } : {}) };
  if (branch.startsWith('refs/heads/')) {
    const name = branch.slice('refs/heads/'.length);
    if (!name) throw new RangeError('Branch name is unavailable');
    const response = await requestGithubCiJson(client, githubCiRepositoryUrl(canonicalRepository, 'branches', name));
    if (response.kind !== 'value') throw new RangeError('Branch head is unavailable');
    const raw = githubRecord(response.value);
    const sha = GithubWorkflowShaV1Schema.safeParse(githubRecord(raw.commit).sha);
    if (raw.name !== name || !sha.success) throw new RangeError('Invalid branch identity');
    return { ...target, headSha: sha.data };
  }
  const headSha = await resolveGithubWorkflowRefV1(client, canonicalRepository, branch);
  return { ...target, headSha };
}

export const GITHUB_OVERVIEW_TARGET_ACTIONS_V1 = {
  [GITHUB_OVERVIEW_TARGET_ACTION_ID]: {
    title: { key: 'plugins.scmGithub.text.readGithubBranchHead', fallback: 'Read GitHub branch HEAD' },
    description: 'Resolves the requested repository branch, or its default branch, to an exact current GitHub commit.',
    surfaces: ['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin'] as const,
    placementBindings: [], dangerLevel: 'safe' as const, readOnly: true as const, returnsContent: 'none' as const,
    execution: GITHUB_ACCOUNT_EXECUTION,
    inputSchema: GithubOverviewTargetInputV1Schema.jsonSchema, resultSchema: GithubOverviewTargetResultV1Schema.jsonSchema,
    hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE, SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID],
    async run(raw: unknown, context: GithubHttpInvocationContextV1) {
      const input = GithubOverviewTargetInputV1Schema.parse(raw);
      try { return projectNativeJsonValueForTransport({ kind: 'value' as const, value: await readGithubOverviewTargetV1(await createGithubNativeApiClient({ ...context, ...await selectGithubRepositoryAccount(context) }), input.repository, input.ref) }); }
      catch (error) {
        // Keep host-owned remedies on the existing Action failure envelope.
        if (isPluginError(error)) throw error;
        return projectNativeJsonValueForTransport({ kind: 'unavailable' as const, failure: error instanceof GithubCiReadError ? error.failure
        : error instanceof RangeError ? { class: 'unsupportedContract' as const, code: 'github_overview_target_unavailable' }
          : classifyGithubTransportFailure(error) }); }
    },
  },
};
