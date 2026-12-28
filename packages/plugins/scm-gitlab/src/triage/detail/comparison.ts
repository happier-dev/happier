import { isExternalActionResultWithinResponseEnvelopeLimitV1 } from '@happier-dev/plugin-sdk/actions';
import { fitActionResultPageV1, fitActionResultSequenceV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';
import type { TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import type { GitlabAdmittedInvocation } from '../admission.js';
import { GITLAB_PLUGIN_ID, GITLAB_TRIAGE_DETAIL_ACTION_IDS } from '../contribution.js';
import type { GitlabConfiguredOrigin } from '../origin.js';
import { projectGitlabSourceFailure } from '../sourceFailure.js';
import { readGitlabComparisonPresentation, type GitlabComparisonEndpoints } from '../mapping/mergeRequestHead.js';
import { buildGitlabComparisonRepositoryKey } from '../identity.js';
import type { GitlabChangesInputV1, GitlabChangesResultV1, GitlabComparisonFileV1 } from './contracts.js';
import { decodeGitlabDetailContinuation, encodeGitlabDetailContinuation, type GitlabDetailContinuationProvenanceV1 } from './continuation.js';
import { findPinnedGitlabDiffVersion, readGitlabDiffVersionFiles } from './diffVersions.js';
import { GITLAB_DETAIL_BOUNDS_V1, projectGitlabChangedFileRows } from './projection.js';
import { GITLAB_CHANGES_PAGE_SIZE_V1 } from './routes.js';
import { readGitlabChangesPage, readGitlabComparisonItem, readGitlabComparisonMetadata, type GitlabDetailPagePositionV1 } from './reads.js';

/** The comparison a Review captures through this source's own changes read. */
export function buildGitlabComparisonSource(input: Readonly<{
  instance: TriageConfiguredSourceInstanceV1;
  localRef: GitlabChangesInputV1['localRef'];
  origin: GitlabConfiguredOrigin;
  repositoryKey: string;
  routingToken: string;
  number: number;
  revision: Readonly<{ baseOid: string; headOid: string }>;
  /** Keep reading this revision after a newer push. */
  pinned?: true;
}>) {
  const { baseOid, headOid } = input.revision;
  const { kindId, collisionScope, entryId } = input.localRef;
  return { kind: 'pullRequest' as const, locator: {
    providerId: 'gitlab', repository: buildGitlabComparisonRepositoryKey(input.origin, input.repositoryKey), number: input.number,
    baseOid, headOid,
    sourceAction: { action: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_TRIAGE_DETAIL_ACTION_IDS.listChanges },
      input: { v: 1, instance: input.instance, localRef: { kindId, collisionScope, entryId }, routingToken: input.routingToken,
        limit: GITLAB_CHANGES_PAGE_SIZE_V1, comparison: input.pinned ? { baseOid, headOid } : true } },
  } };
}

type ComparisonPage = Extract<GitlabChangesResultV1, { kind: 'changedFiles' }>;

function sameEndpoints(left: GitlabComparisonEndpoints, right: GitlabComparisonEndpoints): boolean {
  return left.beforeOid === right.beforeOid && left.baseOid === right.baseOid && left.headOid === right.headOid
    && left.totalFileCount === right.totalFileCount;
}

/** One listed version is complete in a single answer and never changes, so it has no pages and is always current. */
async function readPinnedComparison(
  pinned: Readonly<{ baseOid: string; headOid: string }>,
  admitted: Extract<GitlabAdmittedInvocation, { ok: true }>,
  locator: ComparisonPage['comparison']['locator'],
  mergeRequest: ReturnType<typeof readGitlabComparisonPresentation>,
): Promise<GitlabChangesResultV1> {
  const moved = { kind: 'unavailable' as const,
    failure: { class: 'unsupportedContract' as const, code: 'gitlab-comparison-version-unavailable' } };
  const match = await findPinnedGitlabDiffVersion(admitted.route, pinned, admitted.dependencies);
  if (!match.ok) return { kind: 'unavailable', failure: projectGitlabSourceFailure(match.failure) };
  const version = match.value;
  if (version === null) return moved;
  const read = await readGitlabDiffVersionFiles(admitted.route, version, admitted.dependencies);
  if (!read.ok) return { kind: 'unavailable', failure: projectGitlabSourceFailure(read.failure) };
  if (read.value === null) return moved;

  const { files, totalFileCount } = read.value;
  const page = projectGitlabChangedFileRows(files, GITLAB_DETAIL_BOUNDS_V1, files.length, true);
  const reasons = [
    ...(page.omittedRowCount > 0 || page.projectionTruncated ? ['omitted_rows'] : []),
    ...(totalFileCount === null ? ['file_count_unavailable'] : totalFileCount !== files.length ? ['file_count_mismatch'] : []),
  ];
  const shape = (rows: readonly GitlabComparisonFileV1[], omitted: number, textOmitted: boolean): ComparisonPage => ({
    kind: 'changedFiles', rows: [...rows], omittedRowCount: page.omittedRowCount + omitted,
    projectionTruncated: page.projectionTruncated || omitted > 0,
    comparison: { locator, ...mergeRequest,
      beforeOid: version.baseOid, baseOid: version.baseOid, headOid: version.headOid, totalFileCount,
      enumeratedFileCount: rows.length, freshness: 'current',
      inventory: reasons.length || omitted ? 'incomplete' : 'complete',
      content: textOmitted || rows.some(row => row.evidence.state !== 'available') ? 'incomplete' : 'complete',
      reasons: [...reasons, ...(textOmitted ? ['transport_limit'] : [])] },
  });
  const complete = shape(page.rows, 0, false);
  if (isExternalActionResultWithinResponseEnvelopeLimitV1(complete)) return complete;
  const rows = page.rows.map(row => ({ ...row, evidence: { state: 'unavailable' as const, reason: 'transport_limit' } }));
  return fitActionResultSequenceV1(rows, (included, omitted) => shape(included, omitted, true)).result;
}

/** Source-owned evidence for the incumbent host comparison reader, never display flags. */
export async function readGitlabComparisonPage(
  request: GitlabChangesInputV1,
  admitted: Extract<GitlabAdmittedInvocation, { ok: true }>,
  provenance: GitlabDetailContinuationProvenanceV1,
  position: GitlabDetailPagePositionV1,
): Promise<GitlabChangesResultV1> {
  const frontier = request.continuation === undefined ? null : decodeGitlabDetailContinuation({
    token: request.continuation, origin: admitted.route.origin, limit: request.limit, provenance,
  });
  const previous = frontier?.comparison;
  if (request.continuation !== undefined && (request.comparison !== true || previous === undefined)) return { kind: 'unavailable',
    failure: { class: 'unsupportedContract', code: 'gitlab-detail-continuation-unreadable' } };

  const number = Number(admitted.route.iid);
  if (!Number.isSafeInteger(number)) return { kind: 'unavailable',
    failure: { class: 'unsupportedContract', code: 'gitlab-detail-input-invalid' } };
  const locator = { providerId: 'gitlab' as const,
    repository: buildGitlabComparisonRepositoryKey(admitted.route.origin, admitted.route.repositoryKey), number };
  if (typeof request.comparison === 'object') {
    const item = await readGitlabComparisonItem(admitted.route, request.localRef.collisionScope, admitted.dependencies);
    if (!item.ok) return { kind: 'unavailable', failure: projectGitlabSourceFailure(item.failure) };
    return readPinnedComparison(request.comparison, admitted, locator, readGitlabComparisonPresentation(item.value.row));
  }
  const captured = await readGitlabComparisonMetadata(admitted.route, request.localRef.collisionScope, admitted.dependencies);
  if (!captured.ok) return { kind: 'unavailable', failure: projectGitlabSourceFailure(captured.failure) };
  if (request.comparison === 'head') return { kind: 'pullRequestHead', locator, headOid: captured.value.headOid };
  const endpoints = previous ?? captured.value;
  const base: ComparisonPage = { kind: 'changedFiles', rows: [], omittedRowCount: 0, projectionTruncated: false,
    comparison: { locator, ...(captured.value.url ? { url: captured.value.url } : {}),
      ...(captured.value.title ? { title: captured.value.title } : {}),
      beforeOid: endpoints.beforeOid, baseOid: endpoints.baseOid, headOid: endpoints.headOid,
      totalFileCount: endpoints.totalFileCount, enumeratedFileCount: previous?.enumeratedFileCount ?? 0,
      freshness: 'current', inventory: 'incomplete', content: previous?.contentIncomplete ? 'incomplete' : 'complete', reasons: [] } };
  if (!sameEndpoints(endpoints, captured.value)) return { ...base,
    comparison: { ...base.comparison, freshness: 'stale', reasons: ['source_changed'] } };

  const page = await readGitlabChangesPage({ route: admitted.route, perPage: request.limit, position, comparison: true }, admitted.dependencies);
  if (!page.ok) return { ...base, comparison: { ...base.comparison, freshness: 'unverified', content: 'incomplete',
    reasons: ['page_failed'], failure: projectGitlabSourceFailure(page.failure) } };
  const refreshed = await readGitlabComparisonMetadata(admitted.route, request.localRef.collisionScope, admitted.dependencies);
  const freshness = !refreshed.ok ? 'unverified' : sameEndpoints(endpoints, refreshed.value) ? 'current' : 'stale';
  const enumeratedFileCount = (previous?.enumeratedFileCount ?? 0) + page.value.rows.length + page.value.omittedRowCount;
  const inventoryIncomplete = previous?.inventoryIncomplete === true || page.value.omittedRowCount > 0 || page.value.projectionTruncated;
  const contentIncomplete = previous?.contentIncomplete === true || page.value.rows.some(row => row.evidence.state !== 'available');
  const reasons = [
    ...(page.value.nextUrl === null ? [] : ['pages_pending']),
    ...(page.value.incomplete === null ? [] : ['pagination']),
    ...(inventoryIncomplete ? ['omitted_rows'] : []),
    ...(endpoints.totalFileCount === null ? ['file_count_unavailable']
      : page.value.nextUrl === null && endpoints.totalFileCount !== enumeratedFileCount ? ['file_count_mismatch'] : []),
    ...(freshness === 'current' ? [] : [freshness === 'stale' ? 'source_changed' : 'freshness_unverified']),
  ];
  const comparison: ComparisonPage['comparison'] = { ...base.comparison, enumeratedFileCount, freshness,
    inventory: reasons.length ? 'incomplete' : 'complete', content: contentIncomplete ? 'incomplete' : 'complete', reasons,
    ...(!refreshed.ok ? { failure: projectGitlabSourceFailure(refreshed.failure) } : {}) };

  const continuation = freshness === 'current' && page.value.nextUrl !== null
    ? { nextUrl: page.value.nextUrl, limit: request.limit, provenance,
      comparison: { beforeOid: endpoints.beforeOid, baseOid: endpoints.baseOid, headOid: endpoints.headOid,
        totalFileCount: endpoints.totalFileCount, enumeratedFileCount, inventoryIncomplete, contentIncomplete } } : undefined;
  const shape = (rows: readonly GitlabComparisonFileV1[], omitted: number,
    next: typeof continuation, continuationOmitted: boolean, textOmitted: boolean): ComparisonPage => ({
    kind: 'changedFiles', rows: [...rows], omittedRowCount: page.value.omittedRowCount + omitted,
    projectionTruncated: page.value.projectionTruncated || omitted > 0,
    comparison: { ...comparison,
      inventory: omitted || continuationOmitted ? 'incomplete' : comparison.inventory,
      content: textOmitted ? 'incomplete' : comparison.content,
      reasons: [...comparison.reasons, ...(textOmitted || omitted ? ['transport_limit'] : []), ...(continuationOmitted ? ['pagination'] : [])] },
    ...(page.value.incomplete !== null || continuationOmitted ? { incomplete: 'pagination' as const } : {}),
    ...(next === undefined ? {} : { continuation: encodeGitlabDetailContinuation({ ...next, comparison: {
      ...next.comparison, contentIncomplete: contentIncomplete || textOmitted,
      inventoryIncomplete: inventoryIncomplete || omitted > 0,
    } }) ?? undefined }),
  });
  const complete = shape(page.value.rows, 0, continuation, false, false);
  if (isExternalActionResultWithinResponseEnvelopeLimitV1(complete)) return complete;
  // Preserve file identities before patch text at the real Action byte boundary.
  const rows = page.value.rows.map(row => ({ ...row,
    evidence: { state: 'unavailable' as const, reason: 'transport_limit' } }));
  return fitActionResultPageV1(rows, continuation, (included, omitted, next, continuationOmitted) =>
    shape(included, omitted, next, continuationOmitted, true)).result;
}
