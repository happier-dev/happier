import type { ReviewScmScopeV1, ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';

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

export function preflightCodeRabbitReviewScope(params: Readonly<{
  cwd: string;
  reviewInput: ReviewStartInput;
  scope?: ReviewScmScopeV1;
  signal?: AbortSignal;
}>): CodeRabbitReviewScopePreflightResult {
  params.signal?.throwIfAborted();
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
    const checkout = scope.checkout;
    if (!checkout) return { ok: false, error: 'CodeRabbit cannot read live SCM checkout facts for this comparison.' };
    if (checkout.status === 'mismatch') return unsupported;
    if (checkout.status === 'working_tree') {
      changeType = 'uncommitted';
      base = null;
    } else {
      changeType = 'committed';
      base = { kind: 'commit', ref: checkout.baseOid };
    }
  }
  if ((changeType === 'committed' || changeType === 'all') && !base) {
    return { ok: false, error: 'CodeRabbit review requires a host-resolved base ref for committed review scopes.' };
  }
  return { ok: true, eligibleFileCount, changeType, base };
}
