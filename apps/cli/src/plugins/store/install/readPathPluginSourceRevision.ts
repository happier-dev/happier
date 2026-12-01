import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { PluginGitCommitV1Schema } from '@happier-dev/protocol/plugins/source-spec';

const runGit = promisify(execFile);

/** Record acquisition provenance before the source is copied into plugin custody. */
export async function readPathPluginSourceRevision(root: string, signal?: AbortSignal): Promise<string | undefined> {
  const git = (...args: string[]) => runGit('git', ['--no-optional-locks', ...args], { cwd: root, signal });
  try {
    const status = (await git('status', '--porcelain=v2', '--branch', '--untracked-files=normal', '--', '.')).stdout.trim().split(/\r?\n/);
    if (status.some(line => !line.startsWith('# '))) return undefined;
    const revision = PluginGitCommitV1Schema.parse(status.find(line => line.startsWith('# branch.oid '))?.slice('# branch.oid '.length));
    // A frozen fixture nested in a checkout can resolve its parent's HEAD.
    // Only a path with tracked inputs at that commit may claim its revision.
    const prefix = (await git('rev-parse', '--show-prefix')).stdout.trimEnd().replace(/\/$/, '');
    if (!(await git('ls-tree', '--full-tree', '--name-only', revision, '--', prefix || '.')).stdout.trim()) return undefined;
    return revision;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}
