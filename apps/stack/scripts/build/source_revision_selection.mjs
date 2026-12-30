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

const PLUGIN_MANIFESTS = 'apps/cli/assets/bundled-plugin-manifests';

/** Generated files land a while after the source they are made from. A commit in between refuses the plugins whose
 * manifest is still the old one. Names those plugins and the nearest version that has its generated files, or
 * returns null: they match, or the commit is not one of v0.3. */
export async function findGeneratedMismatch({ repoDir, revision, v03Ref = 'refs/remotes/origin/v0.3' }) {
  const lines = async args => (await readSourceRevisionGit(repoDir, args)).toString().split('\n').filter(Boolean);
  try {
    if ((await lines(['rev-list', '--max-count=1', revision, `^${v03Ref}`])).length) return null;
    // Each version is made from one commit of v0.3, its first parent. Newest first.
    const versions = (await lines(['rev-list', '--topo-order', '--parents', GENERATED_CURRENT_REF, `^${v03Ref}`]))
      .map(line => line.split(' ')).map(([version, source]) => ({ version, source }));
    if (!versions.length) return null;
    const later = new Set(await lines(['rev-list', `${revision}..${versions[0].source}`]));
    const before = versions.findIndex(({ source }) => !later.has(source));
    const has = before === -1 ? versions.length - 1 : versions[before].source === revision ? before : before - 1;
    const nearest = versions[Math.max(has, 0)];
    const names = (output, pattern) => new Set(output.map(path => pattern.exec(path)?.[1]).filter(Boolean));
    const manifests = async version => names(await lines(['diff', '--name-only', revision, version, '--', PLUGIN_MANIFESTS]), /([^/]+)\.json$/u);
    let plugins = await manifests(nearest.version);
    if (nearest.source !== revision && before !== -1) {
      // The nearest version also holds what landed after this commit. Only a plugin changed up to it counts, and one
      // whose files from the version before have not landed yet.
      const changed = new Set([...names(await lines(['diff', '--name-only', versions[before].source, revision, '--', 'packages/plugins']),
        /^packages\/plugins\/([^/]+)\//u), ...await manifests(versions[before].version)]);
      plugins = has < 0 ? changed : new Set([...plugins].filter(plugin => changed.has(plugin)));
    }
    return plugins.size ? { plugins: [...plugins].sort(), nearest: nearest.version, containsRevision: has >= 0 } : null;
  } catch (error) {
    // The comparison only informs: a store without these refs or that history starts as before.
    if (error.code === 128) return null;
    throw error;
  }
}

/** One line before a start: a commit somebody named stays as it is, `starts` says that the nearest one is taken instead. */
export async function reportGeneratedMismatch({ repoDir, revision, starts = false, log = console.error }) {
  const mismatch = await findGeneratedMismatch({ repoDir, revision });
  if (!mismatch) return null;
  const { plugins, nearest, containsRevision } = mismatch;
  const shown = plugins.length > 5 ? `${plugins.slice(0, 5).join(', ')} and ${plugins.length - 5} more` : plugins.join(', ');
  log(`[source-revision] ${revision.slice(0, 11)} ${containsRevision ? 'has' : 'may have'} no matching generated files for ${shown}, which can be refused; `
    + `${starts ? 'starting ' : ''}${containsRevision ? 'the nearest version that has them' : 'the newest version that has its own, older than this commit'}: ${nearest}`);
  return mismatch;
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
