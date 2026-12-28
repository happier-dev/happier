import {
  createGithubIssueCommentSince,
  type GithubIssueCommentCursorV1,
} from './githubIssueCommentCursor.js';

import { githubRepositoryApiPath } from './githubProviderContracts.js';

/**
 * Repository comments deliberately use GitHub's documented updated ascending
 * order. This remains separate from the bounded Repository Events timeline
 * because their cursor algebra and transport guarantees differ.
 */
export function createGithubRepositoryIssueCommentsUrl(input: Readonly<{
  apiBaseUrl: string;
  repositoryId: string;
  cursor: GithubIssueCommentCursorV1;
}>): string {
  const url = new URL(
    `${githubRepositoryApiPath(input.repositoryId)}/issues/comments`,
    input.apiBaseUrl,
  );
  url.searchParams.set('sort', 'updated');
  url.searchParams.set('direction', 'asc');
  url.searchParams.set('since', createGithubIssueCommentSince(input.cursor));
  url.searchParams.set('per_page', '100');
  return url.toString();
}
