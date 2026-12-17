import type { ReviewScmScopeV1, ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';
import { isPluginActionApprovalRequestCreated, type ActionsService,
  type ActionApprovalRequestCreatedResult, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';

import { CODERABBIT_REVIEW_SCOPES } from './profile.js';

export type CodeRabbitReviewScopePreflightResult =
  | Readonly<{ ok: true; eligibleFileCount: number; changeType: ReviewStartInput['changeType'];
      base: Readonly<{ kind: 'branch' | 'commit'; ref: string }> | null }>
  | Readonly<{ ok: false; error: string }>;

function resolveCodeRabbitBaseRef(params: Readonly<{
  reviewInput: ReviewStartInput;
  scope?: ReviewScmScopeV1;
}>): string | null {
  if (params.reviewInput.changeType !== 'committed' && params.reviewInput.changeType !== 'all') return null;
  if (params.reviewInput.base.kind === 'branch') return params.reviewInput.base.baseBranch;
  if (params.reviewInput.base.kind === 'commit') return params.reviewInput.base.baseCommit;
  return params.scope?.baseRef.ref ?? null;
}

export async function preflightCodeRabbitReviewScope(params: Readonly<{
  cwd: string;
  reviewInput: ReviewStartInput;
  scope?: ReviewScmScopeV1;
  actions?: Pick<ActionsService, 'execute'>;
  signal?: AbortSignal;
}>): Promise<CodeRabbitReviewScopePreflightResult> {
  const cwd = String(params.cwd ?? '').trim();
  if (!cwd) return { ok: false, error: 'CodeRabbit review requires a session working directory.' };
  const scope = params.scope ?? null;
  if (!scope) return { ok: false, error: 'CodeRabbit review requires host-resolved SCM scope facts.' };
  if (scope.status !== 'supported') {
    return {
      ok: false,
      error: scope.diagnostics[0]?.message
        || 'CodeRabbit review requires a source-control repository in the current session scope.',
    };
  }
  if (scope.scmMode !== '.git') return { ok: false, error: 'CodeRabbit review requires a git worktree in the current session scope.' };
  const reviewInput = params.reviewInput;

  if (
    !CODERABBIT_REVIEW_SCOPES.includes('paths')
    && ('selectedPaths' in reviewInput || 'selectedFiles' in reviewInput)
  ) {
    return { ok: false, error: 'CodeRabbit cannot review exact file paths; choose a worktree scope or another engine.' };
  }

  const eligibleFileCount = scope.selectedPaths.length;
  if (eligibleFileCount <= 0) {
    return {
      ok: false,
      error:
        'No reviewable files found in the current session scope. Change the review scope, choose another change type, or start the review from a session rooted at the files you want reviewed.',
    };
  }

  let changeType = reviewInput.changeType;
  const baseRef = resolveCodeRabbitBaseRef({ reviewInput, scope });
  let base: Readonly<{ kind: 'branch' | 'commit'; ref: string }> | null = baseRef
    ? { kind: reviewInput.base.kind === 'commit' ? 'commit' : 'branch', ref: baseRef } : null;
  if (scope.comparison || scope.revisionRange) {
    const unsupported = { ok: false as const,
      error: 'CodeRabbit requires the captured comparison to match this checkout HEAD and base or whole working-tree scope. Choose another review engine for a different checkout or partial working-tree scope.' };
    if (!params.actions) return { ok: false, error: 'CodeRabbit cannot read live SCM checkout facts for this comparison.' };
    const comparison = scope.comparison;
    const workingTree = comparison?.source.kind === 'workingTree';
    if (workingTree && ((comparison.source.area ?? 'both') !== 'both'
      || !comparison.endpoints.before || !comparison.endpoints.after)) return unsupported;
    let status: PluginActionResultById['scm.status.snapshot'] | ActionApprovalRequestCreatedResult;
    try {
      status = await params.actions.execute('scm.status.snapshot', { cwd, detail: 'facts', includeWorktreeStatus: false,
        ...(workingTree ? { worktreeComparison: { v: 1, id: comparison.id } } : {}) },
        params.signal ? { signal: params.signal } : undefined);
    } finally {
      params.signal?.throwIfAborted();
    }
    if (isPluginActionApprovalRequestCreated(status) || !status.success || !status.snapshot?.repo.isRepo
      || status.snapshot.repo.mode !== '.git' || !status.snapshot.branch.headOid) {
      return { ok: false, error: 'CodeRabbit cannot read live SCM checkout facts for this comparison.' };
    }
    if (workingTree) {
      if (status.worktreeComparisonMatches !== true) return unsupported;
      changeType = 'uncommitted';
      base = null;
    } else {
      if (status.snapshot.repo.rootPath !== scope.repositoryRoot) return unsupported;
      const headOid = status.snapshot.branch.headOid;
      if (comparison && comparison.source.kind !== 'branch' && comparison.source.kind !== 'commit'
        && comparison.source.kind !== 'revisionRange' && comparison.source.kind !== 'pullRequest') return unsupported;
      const before = comparison?.endpoints.before ?? scope.revisionRange?.baseOid;
      const after = comparison?.endpoints.after ?? scope.revisionRange?.headOid;
      if (!before || after !== headOid) return unsupported;
      changeType = 'committed';
      base = { kind: 'commit', ref: before };
    }
  }
  if ((changeType === 'committed' || changeType === 'all') && !base) {
    return { ok: false, error: 'CodeRabbit review requires a host-resolved base ref for committed review scopes.' };
  }
  return { ok: true, eligibleFileCount, changeType, base };
}
