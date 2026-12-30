import { buildGitlabMergeRequestVersionsUrl, type GitlabDetailRouteInputV1 } from './routes.js';
import { requestGitlabJson } from '../http/gitlabClient.js';
import { isGitlabPageWithinResource, selectGitlabNextPageUrl } from '../http/gitlabLink.js';
import type { GitlabDetailReadDependenciesV1, GitlabDetailReadResultV1 } from './reads.js';

type VersionRow = Readonly<Record<string, unknown>>;

/** One pushed state of a merge request. GitLab keeps it after newer pushes. */
export type GitlabDiffVersionV1 = Readonly<{
  id: string;
  /** What GitLab diffs the head against. */
  baseOid: string;
  /** The target branch tip when the version was made. */
  startOid: string | null;
  headOid: string;
}>;

function readRow(value: unknown): VersionRow | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as VersionRow : null;
}

function readText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function readVersion(value: unknown): GitlabDiffVersionV1 | null {
  const row = readRow(value);
  const id = typeof row?.id === 'number' && Number.isSafeInteger(row.id) ? String(row.id) : readText(row?.id);
  const baseOid = readText(row?.base_commit_sha);
  const headOid = readText(row?.head_commit_sha);
  return id === null || baseOid === null || headOid === null ? null
    : { id, baseOid, startOid: readText(row?.start_commit_sha), headOid };
}

async function readGitlabDiffVersionPage(url: string, dependencies: GitlabDetailReadDependenciesV1) {
  const { invocation, fetcher, signal, nowMs } = dependencies;
  const read = await requestGitlabJson({ invocation, url, fetcher, signal, nowMs });
  if (read.kind === 'failed') return { ok: false as const, failure: read.failure };
  const rows = Array.isArray(read.response.body) ? read.response.body : [];
  return { ok: true as const, versions: rows.map(readVersion).filter(version => version !== null), headers: read.response.headers };
}

/** The latest page of versions GitLab lists for a merge request. */
export async function listGitlabDiffVersions(
  route: GitlabDetailRouteInputV1, dependencies: GitlabDetailReadDependenciesV1,
): Promise<GitlabDetailReadResultV1<readonly GitlabDiffVersionV1[]>> {
  const page = await readGitlabDiffVersionPage(buildGitlabMergeRequestVersionsUrl(route), dependencies);
  return page.ok ? { ok: true, value: page.versions } : page;
}

/** Older pinned comparisons may be on later pages of the merge request's version history. */
export async function findPinnedGitlabDiffVersion(
  route: GitlabDetailRouteInputV1,
  pinned: Readonly<{ headOid: string; baseOid?: string }>,
  dependencies: GitlabDetailReadDependenciesV1,
): Promise<GitlabDetailReadResultV1<GitlabDiffVersionV1 | null>> {
  const resource = buildGitlabMergeRequestVersionsUrl(route);
  const visited = new Set<string>();
  let url = resource;
  while (true) {
    visited.add(url);
    const page = await readGitlabDiffVersionPage(url, dependencies);
    if (!page.ok) return page;
    const version = page.versions.find(candidate => candidate.headOid === pinned.headOid
      && (pinned.baseOid === undefined || candidate.baseOid === pinned.baseOid));
    if (version !== undefined) return { ok: true, value: version };
    const next = selectGitlabNextPageUrl(page.headers, dependencies.invocation.origin.normalized);
    if (next.kind === 'end') return { ok: true, value: null };
    if (next.kind !== 'next' || visited.has(next.url) || !isGitlabPageWithinResource(next.url, resource)) {
      return { ok: false, failure: { class: 'unsupportedContract', code: 'gitlab-detail-pagination-invalid' } };
    }
    url = next.url;
  }
}

/** The files of one listed version, or `null` when GitLab answered with another one. */
export async function readGitlabDiffVersionFiles(
  route: GitlabDetailRouteInputV1, version: GitlabDiffVersionV1, dependencies: GitlabDetailReadDependenciesV1,
): Promise<GitlabDetailReadResultV1<Readonly<{ files: readonly unknown[]; totalFileCount: number | null }> | null>> {
  const { invocation, fetcher, signal, nowMs } = dependencies;
  const read = await requestGitlabJson({ invocation, url: buildGitlabMergeRequestVersionsUrl(route, version.id), fetcher, signal, nowMs });
  if (read.kind === 'failed') return { ok: false, failure: read.failure };
  const row = readRow(read.response.body);
  const answered = readVersion(row);
  if (answered === null || answered.id !== version.id || answered.baseOid !== version.baseOid
    || answered.startOid !== version.startOid || answered.headOid !== version.headOid || !Array.isArray(row?.diffs)) {
    return { ok: true, value: null };
  }
  // GitLab reports a capped size with a '+', which is no exact total.
  const size = readText(row.real_size);
  return { ok: true, value: { files: row.diffs, totalFileCount: size !== null && /^(0|[1-9][0-9]*)$/.test(size) ? Number(size) : null } };
}
