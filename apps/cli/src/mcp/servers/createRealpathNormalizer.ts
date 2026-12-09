import { realpathSync } from 'node:fs';
import { isAbsolute, resolve as resolvePath, win32 } from 'node:path';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ReachRuleV1 } from '@happier-dev/protocol/reach/reachRuleV1';

/** Prepare both capability kinds at the machine boundary, preserving stored/display roots. */
export function realpathReachRules<T extends ReachRuleV1>(rules: readonly T[], normalizePath = createRealpathNormalizer()): T[] {
  return rules.map(rule => rule.target.t === 'workspace'
    ? { ...rule, target: { ...rule.target, workspaceRoot: normalizePath(rule.target.workspaceRoot) } } : rule);
}

export function createRealpathNormalizer(): (value: string) => string {
  const cache = new Map<string, string>();

  return (value: string) => {
    // A foreign Windows root is comparable, but cannot be resolved on this filesystem.
    if (process.platform !== 'win32' && !isAbsolute(value) && win32.isAbsolute(value) && win32.parse(value).root.length > 1) {
      return normalizeWorkspaceRootPathV1(value, 'win32') ?? value;
    }
    const resolved = resolvePath(value);
    const cached = cache.get(resolved);
    if (cached) return cached;

    let normalized = resolved;
    try {
      normalized = realpathSync(resolved);
    } catch {
      // keep resolved
    }

    normalized = normalizeWorkspaceRootPathV1(normalized, process.platform === 'win32' ? 'win32' : 'posix') ?? normalized;
    cache.set(resolved, normalized);
    return normalized;
  };
}
