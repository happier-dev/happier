import * as z from 'zod/mini';
import { createActionExecuteFailureError, isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { FileChangeKind, ScmComparison, ScmComparisonSource } from '@happier-dev/protocol';
import { ScmPullRequestChangedFilesPageV1Schema, ScmPullRequestHeadEvidenceV1Schema, type ScmPullRequestChangedFilesPageV1 } from '@happier-dev/protocol/scm/comparison';
import { hasGitBinaryPatchMarker } from '../hasGitBinaryPatchMarker';
import { readGitComparisonFiles, type GitComparisonFile } from './readGitComparisonFiles';

export type PullRequestComparisonSourceAction = NonNullable<Extract<ScmComparisonSource, { kind: 'pullRequest' }>['locator']['sourceAction']>;

/** Trusted host Action transport, never caller-supplied comparison evidence. */
export type ReadPullRequestComparisonPage = (input: Readonly<{
  sourceAction: PullRequestComparisonSourceAction;
  continuation?: string;
  projection?: 'head';
}>) => Promise<unknown>;

export function createPullRequestComparisonPageReader(
  execute: (action: PullRequestComparisonSourceAction['action'], input: Record<string, unknown>) => Promise<unknown>,
): ReadPullRequestComparisonPage {
  return async ({ sourceAction, continuation, projection }) => {
    const input = sourceAction.input;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Pull-request source Action requires object input');
    const selectedInput = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'continuation'));
    return await execute(sourceAction.action, { ...selectedInput, comparison: projection ?? (selectedInput.comparison || true), ...(continuation ? { continuation } : {}) });
  };
}

type PullRequestLocator = Extract<ScmComparisonSource, { kind: 'pullRequest' }>['locator'];
function matchesPullRequestLocator(expected: PullRequestLocator, actual: Pick<PullRequestLocator, 'providerId' | 'repository' | 'number'>): boolean {
  return expected.providerId === actual.providerId && expected.repository === actual.repository && expected.number === actual.number;
}

/** Read only the live head through the same trusted source Action used by comparison capture. */
export async function readPullRequestComparisonHead(input: Readonly<{
  source: Extract<ScmComparisonSource, { kind: 'pullRequest' }>; readPage?: ReadPullRequestComparisonPage;
}>) {
  const { locator } = input.source;
  if (!locator.sourceAction || !input.readPage) return null;
  const observation = ScmPullRequestHeadEvidenceV1Schema.safeParse(await input.readPage({ sourceAction: locator.sourceAction, projection: 'head' }));
  if (!observation.success || !matchesPullRequestLocator(locator, observation.data.locator)) return null;
  return observation.data;
}

/** Every forge's changed-files read answers a provider refusal with this one arm. */
const PullRequestSourceRefusalSchema = z.looseObject({ kind: z.literal('unavailable'),
  failure: z.looseObject({ code: z.string().check(z.minLength(1)) }) });

type HostedFile = GitComparisonFile;
type HostedComparison = Readonly<{ before?: string; after?: string; pullRequest?: ScmComparison['pullRequest']; files: readonly HostedFile[];
  reasons: readonly string[]; state: ScmComparison['inventory']['state']; freshness: ScmComparison['freshness'] }>;

function changeKind(status: string): FileChangeKind {
  switch (status) {
    case 'added': return 'added'; case 'removed': case 'deleted': return 'deleted';
    case 'renamed': return 'renamed'; case 'copied': return 'copied';
    case 'modified': case 'changed': return 'modified'; default: return 'unknown';
  }
}

// Git C-style quoting keeps provider paths from becoming diff-header syntax.
function diffPath(path: string): string {
  if (!/[\s"\\\x00-\x1f\x7f]/.test(path)) return path;
  return `"${path.replace(/["\\\x00-\x1f\x7f]/g, (character) => {
    if (character === '"' || character === '\\') return `\\${character}`;
    return `\\${character.charCodeAt(0).toString(8).padStart(3, '0')}`;
  })}"`;
}

function projectRow(row: ScmPullRequestChangedFilesPageV1['rows'][number]): HostedFile {
  const kind = changeKind(row.status);
  const patch = row.evidence && row.evidence.state !== 'unavailable' ? row.evidence.patch : undefined;
  const unavailableReason = row.evidence?.state === 'unavailable' || row.evidence?.state === 'truncated'
    ? row.evidence.reason : row.truncated ? 'source_patch_truncated'
      : patch === undefined || !row.diffAvailable ? 'provider_patch_missing' : undefined;
  const beforePath = diffPath(`a/${row.previousPath ?? row.path}`);
  const afterPath = diffPath(`b/${row.path}`);
  const oldPath = kind === 'added' ? '/dev/null' : beforePath;
  const newPath = kind === 'deleted' ? '/dev/null' : afterPath;
  return { path: row.path, ...(row.previousPath ? { previousPath: row.previousPath } : {}), changeKind: kind,
    binary: patch === undefined ? null : hasGitBinaryPatchMarker(patch),
    ...(patch !== undefined ? { unifiedDiff: `diff --git ${beforePath} ${afterPath}\n--- ${oldPath}\n+++ ${newPath}\n${patch}` } : {}),
    ...(unavailableReason ? { unavailableReason } : {}) };
}

export async function readPullRequestComparison(input: Readonly<{
  source: Extract<ScmComparisonSource, { kind: 'pullRequest' }>; readPage?: ReadPullRequestComparisonPage;
  /** A checkout that may hold both commits; it supplies patch text the source does not publish. */
  cwd?: string;
}>): Promise<HostedComparison> {
  const files: HostedFile[] = []; const reasons: string[] = [];
  let before: string | undefined; let after: string | undefined;
  let pullRequest: ScmComparison['pullRequest'];
  let freshness: ScmComparison['freshness'] = 'unknown';
  let continuation: string | undefined; let totalFileCount: number | null | undefined;
  const continuations = new Set<string>(); const paths = new Set<string>();
  let deliveredCount = 0; let completed = false; let attested = true;
  if (!input.source.locator.sourceAction || !input.readPage) return { files, reasons: ['Configured pull-request source Action is unavailable'], state: 'unavailable', freshness };
  try {
    do {
      const response = await input.readPage({ sourceAction: input.source.locator.sourceAction, ...(continuation ? { continuation } : {}) });
      const refusal = PullRequestSourceRefusalSchema.safeParse(response);
      if (refusal.success) {
        const { code } = refusal.data.failure;
        throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
      }
      const page = ScmPullRequestChangedFilesPageV1Schema.parse(response);
      const facts = page.comparison;
      attested &&= facts.locator !== undefined;
      if (!facts.locator) reasons.push('Pull-request source did not attest the selected locator');
      else if (!matchesPullRequestLocator(input.source.locator, facts.locator)) {
        reasons.push('Pull-request source locator does not match the selected comparison'); break;
      }
      if (!before) {
        before = facts.beforeOid; after = facts.headOid; totalFileCount = facts.totalFileCount;
        pullRequest = { baseOid: facts.baseOid, ...(facts.url ? { url: facts.url } : {}),
          ...(facts.title ? { title: facts.title } : {}) };
        if ((input.source.locator.baseOid && input.source.locator.baseOid !== pullRequest.baseOid)
          || (input.source.locator.headOid && input.source.locator.headOid !== after)) {
          reasons.push('Selected pull-request endpoint no longer matches the source'); freshness = 'stale'; break;
        }
      } else if (before !== facts.beforeOid || pullRequest?.baseOid !== facts.baseOid || after !== facts.headOid || totalFileCount !== facts.totalFileCount) {
        reasons.push('Pull-request source changed during pagination'); freshness = 'stale'; break;
      }
      freshness = facts.freshness === 'unverified' ? 'unknown' : facts.freshness;
      if (facts.freshness !== 'current') { reasons.push('Pull-request source endpoints are not current'); break; }
      reasons.push(...facts.reasons.filter((reason) => reason !== 'pages_pending' || !page.continuation));
      let repeatedPath = false;
      for (const row of page.rows) {
        deliveredCount++;
        if (paths.has(row.path)) { reasons.push(`Duplicate pull-request path: ${row.path}`); repeatedPath = true; continue; }
        paths.add(row.path); const file = projectRow(row); files.push(file);
        if (file.unavailableReason) reasons.push(`${file.path}: ${file.unavailableReason}`);
      }
      if (repeatedPath) break;
      if (page.omittedRowCount || page.projectionTruncated) reasons.push('Pull-request source omitted comparison rows');
      if (facts.enumeratedFileCount !== deliveredCount) reasons.push('Pull-request source enumerated count does not match delivered rows');
      if (facts.failure) reasons.push('Pull-request source reported a transport failure');
      continuation = page.continuation;
      if (continuation) {
        if (continuations.has(continuation)) { reasons.push('Pull-request source repeated a continuation'); break; }
        continuations.add(continuation);
      } else {
        completed = facts.inventory === 'complete' && !page.incomplete && deliveredCount === totalFileCount;
        if (!completed) reasons.push('Pull-request source inventory is incomplete');
        if (facts.content !== 'complete') reasons.push('Pull-request source textual content is incomplete');
      }
    } while (continuation);
  } catch (error) {
    // Without any evidence the refusal is the result. A later page's refusal keeps the usable prefix and names itself.
    if (isActionExecuteFailure(error) && !files.length) throw error;
    reasons.push(error instanceof Error ? error.message : 'Pull-request source could not be read');
  }
  if (input.cwd && before && after && attested && freshness === 'current' && files.some((file) => file.unavailableReason)) {
    // The source attested both immutable commits, so the checkout's diff between them is this same comparison.
    const local = await readGitComparisonFiles({ cwd: input.cwd, before, after, env: { GIT_NO_LAZY_FETCH: '1' } });
    if (local.enumerationComplete && !local.reasons.length) {
      return { before, after, ...(pullRequest ? { pullRequest } : {}), files: local.files, reasons: [], freshness, state: 'complete' };
    }
  }
  return { before, after, ...(pullRequest ? { pullRequest } : {}), files, reasons: [...new Set(reasons)], freshness,
    state: completed && !reasons.length ? 'complete' : files.length ? 'incomplete' : 'unavailable' };
}
