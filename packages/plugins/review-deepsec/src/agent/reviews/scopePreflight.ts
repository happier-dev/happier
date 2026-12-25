import { PluginError } from '@happier-dev/plugin-sdk';
import type { ReviewScmScopeV1 } from '@happier-dev/plugin-sdk/reviews';

import type { DeepSecReviewMode } from './command.js';

export const DEEPSEC_SCOPE_FAILED = 'deepsec_scope_failed';

function scopeFailure(message: string): PluginError {
  return new PluginError({ code: DEEPSEC_SCOPE_FAILED, message, retryable: false });
}

/** DeepSec selects names, then reads current root bytes rather than the named revision's bytes. */
export function preflightDeepSecReviewScope(params: Readonly<{
  mode: DeepSecReviewMode;
  scope?: ReviewScmScopeV1 | null;
  signal: AbortSignal;
}>): DeepSecReviewMode {
  params.signal.throwIfAborted();
  const scope = params.scope ?? null;
  const captured = scope?.comparison || scope?.revisionRange;
  if (captured && params.mode === 'repository_security_audit') {
    throw scopeFailure('DeepSec repository audits require a repository subject. Choose Current changes to review this captured comparison.');
  }
  if (params.mode === 'repository_security_audit') return params.mode;
  if (!scope) throw scopeFailure('DeepSec review requires host-resolved SCM scope facts.');
  if (scope.status !== 'supported') {
    throw scopeFailure(scope.diagnostics[0]?.message || 'DeepSec review requires a source-control repository in the current session scope.');
  }
  if (scope.scmMode !== '.git') throw scopeFailure('DeepSec review requires a git worktree in the current session scope.');
  if (!captured) return params.mode;

  if (!scope.checkout) throw scopeFailure('DeepSec could not read the checkout for this comparison.');
  if (scope.checkout.status === 'mismatch') {
    const source = scope.comparison?.source;
    throw scopeFailure(source?.kind !== 'workingTree'
      ? 'DeepSec reviews the code that is checked out. Check out the commit you want reviewed, or choose another reviewer.'
      : source.area === 'included'
        ? 'DeepSec reads the files as they are now, including changes that are not staged. Choose Pending changes, or another reviewer.'
        : 'These files changed after the comparison was captured. Start the review again.');
  }
  if (scope.checkout.status === 'committed' && scope.checkout.hasTrackedChanges) {
    throw scopeFailure('Some files in this review have uncommitted changes, and DeepSec reads the files as they are now. Commit those changes first, or choose another reviewer.');
  }
  // Host-captured paths, not native staged/working selectors, own the exact file selection.
  return 'current_diff';
}
