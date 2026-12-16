import { gitCapture } from '../git/git.mjs';
import { inspectDependencyRefresh } from '../proc/dependency_refresh.mjs';

export function requirePinnedExpoRevision(revision) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision ?? '')) {
    throw new Error('[expo] an exact producer requires a full Git commit SHA');
  }
  return revision;
}

export async function inspectPinnedExpoSource({ revision, installDir, env }) {
  requirePinnedExpoRevision(revision);
  const [head, status] = await Promise.all([
    gitCapture({ cwd: installDir, args: ['rev-parse', 'HEAD'] }),
    gitCapture({ cwd: installDir, args: ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'] }),
  ]);
  if (head.trim() !== revision || !/^# branch\.head \(detached\)$/m.test(status)
    || status.split('\n').some(line => line && !line.startsWith('# '))) {
    throw new Error('[expo] exact producer requires a clean detached checkout at the requested revision');
  }
  const install = await inspectDependencyRefresh({ installDir, env });
  if (!install.admitted || install.required || install.installIdentity !== install.installedIdentity) {
    throw new Error('[expo] exact producer requires the dependency owner’s completed install for this checkout');
  }
  return { revision, installIdentity: install.installedIdentity };
}
