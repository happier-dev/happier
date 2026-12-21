import type { ReviewScmScopeV1 } from '@happier-dev/plugin-sdk/reviews';

import type { DeepSecReviewMode } from './command.js';

/** DeepSec selects names, then reads current root bytes rather than the named revision's bytes. */
export function preflightDeepSecReviewScope(params: Readonly<{
  mode: DeepSecReviewMode;
  scope?: ReviewScmScopeV1 | null;
  signal: AbortSignal;
}>): DeepSecReviewMode {
  params.signal.throwIfAborted();
  const scope = params.scope ?? null;
  const captured = scope?.comparison || scope?.revisionRange;
  const unsupported = () => new Error('DeepSec requires the captured comparison to match this live checkout HEAD and whole working-tree or clean committed scope. Choose another reviewer for this subject.');
  if (captured && params.mode === 'repository_security_audit') throw unsupported();
  if (params.mode === 'repository_security_audit') return params.mode;
  if (!scope) throw new Error('DeepSec review requires host-resolved SCM scope facts.');
  if (scope.status !== 'supported') {
    throw new Error(scope.diagnostics[0]?.message || 'DeepSec review requires a source-control repository in the current session scope.');
  }
  if (scope.scmMode !== '.git') throw new Error('DeepSec review requires a git worktree in the current session scope.');
  if (!captured) return params.mode;

  if (!scope.checkout) throw new Error('DeepSec cannot read live SCM checkout facts for this captured comparison.');
  if (scope.checkout.status === 'mismatch') throw unsupported();
  if (scope.checkout.status === 'committed' && scope.checkout.hasTrackedChanges) {
    throw new Error('DeepSec reads current root files; this captured committed comparison requires a clean tracked checkout. Choose another reviewer or remove the tracked checkout changes.');
  }
  // Host-captured paths, not native staged/working selectors, own the exact file selection.
  return 'current_diff';
}
