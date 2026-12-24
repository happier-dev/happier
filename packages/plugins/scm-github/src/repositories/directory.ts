import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_API_ORIGIN } from '../observations/githubProviderContracts.js';
import { createGithubApiClient } from '../observations/githubApiClient.js';
import { readGithubRepositoryDirectoryPage } from '../triage/repositories.js';
import { GITHUB_MAX_PAGE_SIZE_V1 } from '../triage/types.js';
import { GITHUB_ACCOUNT_EXECUTION } from '../triage/readActions.js';
import { GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1, GithubRepositoryDirectoryInputV1Schema,
  GithubRepositoryDirectoryResultV1Schema } from './contracts.js';
export { GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1, GithubRepositoryDirectoryInputV1Schema,
  GithubRepositoryDirectoryResultV1Schema } from './contracts.js';

function admittedCursor(raw: string, first: URL): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.origin !== first.origin || url.pathname !== first.pathname || url.hash !== ''
    || !/^[1-9][0-9]*$/u.test(url.searchParams.get('page') ?? '')) return null;
  url.searchParams.delete('page'); url.searchParams.sort();
  const expected = new URL(first); expected.searchParams.sort();
  return url.search === expected.search ? raw : null;
}

export const GITHUB_REPOSITORY_DIRECTORY_ACTIONS_V1 = {
  [GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1]: {
    title: { key: 'plugins.scmGithub.text.browseGithubRepositoriesByAccount', fallback: 'Browse GitHub repositories by account' },
    description: 'Lists or searches repositories the selected GitHub account can access, with the default branch for each repository.',
    surfaces: ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const,
    placementBindings: [], dangerLevel: 'safe' as const, readOnly: true as const, returnsContent: 'none' as const,
    execution: GITHUB_ACCOUNT_EXECUTION,
    inputSchema: GithubRepositoryDirectoryInputV1Schema.jsonSchema,
    resultSchema: GithubRepositoryDirectoryResultV1Schema.jsonSchema,
    hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE }],
    async run(raw: unknown, context: PluginAccountActionContext) {
      const { credentialRef, query, cursor } = GithubRepositoryDirectoryInputV1Schema.parse(raw);
      const searched = query?.trim() ?? '';
      const first = new URL(searched === '' ? '/user/repos' : '/search/repositories', GITHUB_API_ORIGIN);
      first.searchParams.set('per_page', String(GITHUB_MAX_PAGE_SIZE_V1));
      if (searched !== '') first.searchParams.set('q', searched);
      const url = cursor === undefined ? first.toString() : admittedCursor(cursor, first);
      if (url === null) return { kind: 'failed' as const, code: 'github_repository_cursor_invalid' };
      const client = await createGithubApiClient(context, credentialRef);
      const page = await readGithubRepositoryDirectoryPage({ client, url, now: () => context.invokedAtMs });
      if (page.kind === 'failed') return { kind: 'failed' as const, code: page.failure.code };
      const nextCursor = page.nextUrl === null ? null : admittedCursor(page.nextUrl, first);
      return GithubRepositoryDirectoryResultV1Schema.parse({ kind: 'page',
        repositories: page.repositories.map(({ repositoryId, repositoryKey, defaultBranch }) => ({ repositoryId, repositoryKey, defaultBranch: defaultBranch ?? null })),
        nextCursor, partial: page.partial || (page.nextUrl !== null && nextCursor === null),
      });
    },
  },
};
