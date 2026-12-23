import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const GENERATED_CURRENT_REF = 'refs/p03/generated-current';

const runGit = promisify(execFile);

export async function readSourceRevisionGit(repoDir, args) {
  const { stdout } = await runGit('git', ['-C', repoDir, ...args], { maxBuffer: 1 << 30, encoding: 'buffer' });
  return stdout;
}

/** Execution-host source mirrors do not carry the controller's Git history. */
export async function canResolveSourceRevisions({ repoDir, env = process.env }) {
  if (env.HAPPIER_STACK_SOURCE_MIRROR === '1' || !existsSync(join(repoDir, '.git'))) return false;
  try {
    return (await readSourceRevisionGit(repoDir, ['cat-file', '-t', 'HEAD:pnpm-workspace.yaml'])).toString().trim() === 'blob';
  } catch (error) {
    if (error.code === 128) return false;
    throw error;
  }
}

/** A named ref is exact. Only consumers of shared committed source supply a
 * generated fallback. A null fallback leaves selection to the caller's existing path. */
export async function resolveSourceCommit({ repoDir, rev, generatedFallbackRef, log = console.error }) {
  const resolveCommit = async (ref, quiet = false) => (await readSourceRevisionGit(repoDir, [
    'rev-parse', '--verify', ...(quiet ? ['--quiet'] : []), '--end-of-options', `${ref}^{commit}`,
  ])).toString().trim();
  let selectedRef = rev ?? 'HEAD';
  if (rev === undefined && generatedFallbackRef !== undefined) {
    const revision = await resolveCommit(GENERATED_CURRENT_REF, true).catch(error => {
      if (error.code === 1) return null;
      throw error;
    });
    if (revision) return { revision, selectedRef: GENERATED_CURRENT_REF };
    selectedRef = generatedFallbackRef;
    log(`[source-revision] ${GENERATED_CURRENT_REF} is absent; ${selectedRef ? `using ${selectedRef}` : 'using the caller’s existing selection'}`);
    if (selectedRef === null) return null;
  }
  return { revision: await resolveCommit(selectedRef), selectedRef };
}
