import { buildGitlabMergeRequestVersionsUrl, type GitlabDetailRouteInputV1 } from './routes.js';
import { requestGitlabJson } from '../http/gitlabClient.js';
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

/** The versions GitLab lists for a merge request, newest first. */
export async function listGitlabDiffVersions(
  route: GitlabDetailRouteInputV1, dependencies: GitlabDetailReadDependenciesV1,
): Promise<GitlabDetailReadResultV1<readonly GitlabDiffVersionV1[]>> {
  const { invocation, fetcher, signal, nowMs } = dependencies;
  const read = await requestGitlabJson({ invocation, url: buildGitlabMergeRequestVersionsUrl(route), fetcher, signal, nowMs });
  if (read.kind === 'failed') return { ok: false, failure: read.failure };
  const rows = Array.isArray(read.response.body) ? read.response.body : [];
  return { ok: true, value: rows.map(readVersion).filter(version => version !== null) };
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
