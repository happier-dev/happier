import { isExternalActionResultWithinResponseEnvelopeLimitV1 } from '@happier-dev/plugin-sdk/actions';
import { parseScmPatchPaths, splitUnifiedDiffByFile, type ScmPullRequestChangedFilesPageV1 } from '@happier-dev/plugin-sdk/scm';
import { fitActionResultSequenceV1 } from '@happier-dev/triage-sources/projection/actionResultSequence';

import { BITBUCKET_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../bitbucketContracts.js';
import { walkBitbucketCollection } from '../collection.js';
import { readExactBitbucketCommit, withExactBitbucketCommits } from '../commitRevision.js';
import type { BitbucketPullRequestEntry } from '../entries.js';
import { readBitbucketCommitOid } from '../identity.js';
import { projectBitbucketDiffstatRows, BITBUCKET_DETAIL_BOUNDS_V1 } from '../detail/projection.js';
import { readBitbucketMergeBase, readBitbucketRawDiff } from '../detail/reads.js';
import { BITBUCKET_DIFFSTAT_PAGE_LENGTH_V1, buildBitbucketRepositoryTopicDiffUrl } from '../detail/routes.js';
import { createBitbucketFailure } from '../failures.js';
import { getBitbucketPullRequest } from '../pullRequests.js';
import type { BitbucketAdmittedInvocation } from './invocationAdmission.js';
import { toTriageSourceFailure } from './failures.js';
import { BitbucketDiffResultV1Schema, type BitbucketDiffResultV1 } from './detailContracts.js';
import { readAuthorizedBitbucketReview } from './prepareReviewWorkspace.js';

type Revision = Readonly<{ baseOid: string; headOid: string }>;
type ComparisonRow = ScmPullRequestChangedFilesPageV1['rows'][number];

function unavailable(code: string): BitbucketDiffResultV1 {
  return { kind: 'unavailable', failure: toTriageSourceFailure(createBitbucketFailure('unsupportedContract', code)) };
}

function patchByPath(text: string): ReadonlyMap<string, string> {
  const patches = new Map<string, string>();
  for (const patch of splitUnifiedDiffByFile(text, { preserveText: true })) {
    const paths = parseScmPatchPaths(patch);
    const path = paths.at(-1);
    // The host reconstructs file headers from the provider's diffstat. Keep only the hunk or binary body.
    const start = /^(?:@@ |GIT binary patch$|Binary files .+ differ$)/mu.exec(patch)?.index;
    if (path && start !== undefined) patches.set(path, patch.slice(start));
  }
  return patches;
}

/** The existing detail Action also serves the admitted, immutable comparison consumed by SCM capture. */
export async function readBitbucketComparison(
  admitted: Extract<BitbucketAdmittedInvocation, { ok: true }>,
  selection: Revision | true | 'head',
  signal: AbortSignal | undefined,
): Promise<BitbucketDiffResultV1> {
  const { route, client } = admitted;
  const locator = { providerId: BITBUCKET_SCM_HOSTING_PROVIDER_LOCAL_ID, repository: route.repositoryKey,
    number: Number(route.entryId) };
  const dependencies = { client, ...(signal ? { signal } : {}) };
  let entry: BitbucketPullRequestEntry;
  let revision: Revision;
  if (selection === true || selection === 'head') {
    const current = await getBitbucketPullRequest({ ...route, ...dependencies });
    if (current.kind === 'unresolved') return { kind: 'unavailable', failure: toTriageSourceFailure(current.failure) };
    if (selection === 'head') {
      const repository = current.entry.source?.repository?.repositoryKey;
      const head = current.entry.source?.commitHash;
      const headOid = repository && head ? await readExactBitbucketCommit(client, repository, head, signal) : null;
      return headOid ? { kind: 'pullRequestHead', locator, headOid } : unavailable('comparison-head-unavailable');
    }
    entry = await withExactBitbucketCommits(client, current.entry, signal);
    const baseOid = readBitbucketCommitOid(entry.destination?.commitHash);
    const headOid = readBitbucketCommitOid(entry.source?.commitHash);
    if (!baseOid || !headOid) return unavailable('comparison-revisions-invalid');
    revision = { baseOid, headOid };
  } else {
    const authorized = await readAuthorizedBitbucketReview(admitted,
      { baseSha: selection.baseOid, headSha: selection.headOid, nativeRevision: selection.headOid, pinnedOccurrence: true }, signal);
    if (authorized.kind !== 'authorized') {
      return authorized.failure ? { kind: 'unavailable', failure: authorized.failure } : unavailable('comparison-revision-moved');
    }
    entry = authorized.entry;
    revision = selection;
  }
  const { baseOid, headOid } = revision;
  const revisions = { baseRevision: baseOid, headRevision: headOid };
  const diffstatUrl = buildBitbucketRepositoryTopicDiffUrl(route, revisions, 'diffstat');
  if (!diffstatUrl) return unavailable('comparison-revisions-invalid');
  const [basis, raw, inventory] = await Promise.all([
    readBitbucketMergeBase(route, headOid, baseOid, dependencies),
    readBitbucketRawDiff(route, dependencies, revisions),
    walkBitbucketCollection({
      ...dependencies, url: diffstatUrl, pageLength: BITBUCKET_DIFFSTAT_PAGE_LENGTH_V1,
      decode: (row: unknown) => row,
    }),
  ]);
  if (!basis.ok) return { kind: 'unavailable', failure: toTriageSourceFailure(basis.failure) };
  if (!raw.ok) return { kind: 'unavailable', failure: toTriageSourceFailure(raw.failure) };
  if (!inventory.ok) return { kind: 'unavailable', failure: toTriageSourceFailure(inventory.failure) };

  const patch = raw.value.kind === 'available' ? patchByPath(raw.value.text) : new Map<string, string>();
  const projected = projectBitbucketDiffstatRows(inventory.items, BITBUCKET_DETAIL_BOUNDS_V1);
  const rows = projected.rows.map((row): ComparisonRow => {
    const body = row.truncated ? undefined : patch.get(row.path);
    return { ...row, diffAvailable: body !== undefined,
      evidence: body !== undefined ? { state: 'available', patch: body } : {
        state: 'unavailable', reason: raw.value.kind === 'tooLarge' ? 'provider_patch_limit' : 'provider_patch_missing',
      },
    };
  });
  const incompleteInventory = !inventory.complete || projected.projectionTruncated || projected.omittedRowCount > 0;
  const incompleteContent = rows.some(row => !row.diffAvailable);
  const reasons = [
    ...(incompleteInventory ? ['pagination'] : []),
    ...(incompleteContent ? ['provider_patch_missing'] : []),
  ];
  const comparison: ScmPullRequestChangedFilesPageV1['comparison'] = {
    locator, title: entry.title, ...(entry.webUrl ? { url: entry.webUrl } : {}),
    beforeOid: basis.value, baseOid, headOid, freshness: 'current',
    totalFileCount: inventory.complete ? inventory.items.length : null, enumeratedFileCount: rows.length,
    inventory: incompleteInventory ? 'incomplete' : 'complete', content: incompleteContent ? 'incomplete' : 'complete', reasons,
    ...(inventory.failure ? { failure: toTriageSourceFailure(inventory.failure) } : {}),
  };
  const complete = { kind: 'changedFiles' as const, rows, omittedRowCount: projected.omittedRowCount,
    projectionTruncated: projected.projectionTruncated, comparison };
  if (isExternalActionResultWithinResponseEnvelopeLimitV1(complete)) return BitbucketDiffResultV1Schema.parse(complete);
  const metadata = rows.map(row => ({ ...row, diffAvailable: false, evidence: { state: 'unavailable' as const, reason: 'transport_limit' } }));
  const fitted = fitActionResultSequenceV1(metadata, (included, omitted) => ({ ...complete, rows: [...included],
    omittedRowCount: complete.omittedRowCount + omitted, projectionTruncated: complete.projectionTruncated || omitted > 0,
    comparison: { ...comparison, enumeratedFileCount: included.length, content: 'incomplete',
      inventory: omitted > 0 ? 'incomplete' : comparison.inventory, reasons: [...reasons, 'transport_limit'] },
  })).result;
  return BitbucketDiffResultV1Schema.parse(fitted);
}
