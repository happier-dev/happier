import { PluginError } from '@happier-dev/plugin-sdk';

import type { GithubApiClientV1 } from './githubApiClient.js';
import { GITHUB_API_ORIGIN, githubRepositoryApiPath, type GithubRepositorySourceConfigV1 } from './githubProviderContracts.js';
import { classifyGithubResponseFailure, type GithubResponseFailureV1 } from './githubResponseFailure.js';

export class GithubCommentPermissionUnavailableError extends PluginError {
  constructor(readonly failure: GithubResponseFailureV1, readonly observedAtMs: number) {
    super({ code: failure.code, retryable: true });
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** GitHub's legacy permission field maps maintain to write and triage to read. */
export async function readCommenterRepositoryWriteAccess(
  client: GithubApiClientV1,
  repository: GithubRepositorySourceConfigV1,
  actor: Readonly<{ id: string | null; label?: string }>,
): Promise<boolean | null> {
  if (actor.id === null || actor.label === undefined) return null;
  const url = new URL(
    `${githubRepositoryApiPath(repository.repositoryId)}/collaborators/${encodeURIComponent(actor.label)}/permission`,
    GITHUB_API_ORIGIN,
  ).toString();
  const response = await client.request({ url });
  if (response.status !== 200) {
    const observedAtMs = Date.now();
    const failure = classifyGithubResponseFailure(response, observedAtMs);
    if (failure.class === 'rateLimit' || failure.class === 'transient') {
      throw new GithubCommentPermissionUnavailableError(failure, observedAtMs);
    }
    return null;
  }
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(response.body)); } catch { return null; }
  if (!isRecord(value) || !isRecord(value.user)) return null;
  // Renamed or reused logins cannot identify the original commenter on their own.
  if (String(value.user.id) !== actor.id || typeof value.user.login !== 'string'
    || value.user.login.toLowerCase() !== actor.label.toLowerCase()) return null;
  if (value.permission === 'write' || value.permission === 'admin') return true;
  if (value.permission === 'read' || value.permission === 'none') return false;
  return null;
}
