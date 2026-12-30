import { spawnSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveLatestStableReleaseBaseline } from '../pipeline/release/compute-versioned-component-changes.mjs';
import { isAlphaSourceBranch } from '../pipeline/release/lib/public-release-rings.mjs';

const commitSha = /^[0-9a-f]{40}$/u;

async function ghApiCli(path, projection) {
  const result = spawnSync('gh', ['api', path, '--jq', projection], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`gh api ${path.split('?')[0]} failed`);
  return JSON.parse(result.stdout);
}

/**
 * The tree a gate run selects changes against. A pull request diffs against its
 * base. A push or manual run diffs against the newest successful run of the same event in this
 * workflow, retaining work from failed, in-progress and replaced pending runs.
 * `github.event.before` alone can skip commits whose checks have never passed.
 * An empty result means "no usable baseline": callers select the whole tree.
 * @param {{repoRoot?: string; eventName: string; pullRequestBaseSha?: string; repository?: string;
 *   branch?: string; baseSha?: string; runId?: string; headSha: string;
 *   ghApi?: (path: string, projection: string) => Promise<any>; log?: (line: string) => void}} input
 */
export async function resolveGateBaseSha({ repoRoot = process.cwd(), eventName, pullRequestBaseSha = '',
  repository = '', branch = '', baseSha = '', runId = '', headSha, ghApi = ghApiCli, log = () => {} }) {
  if (eventName === 'pull_request') return pullRequestBaseSha;
  const manual = eventName === 'workflow_dispatch' && isAlphaSourceBranch(branch);
  if (!manual && eventName !== 'push') return '';
  const ancestor = sha => commitSha.test(sha)
    && spawnSync('git', ['merge-base', '--is-ancestor', sha, headSha], { cwd: repoRoot }).status === 0;
  if (manual && baseSha) {
    if (ancestor(baseSha)) return baseSha;
    log('Requested base_sha is not an available ancestor. Selecting the whole tree.');
    return '';
  }
  if (branch.startsWith('hotfix/')) {
    const baseline = resolveLatestStableReleaseBaseline({ repositoryRoot: repoRoot, head: headSha });
    log(`Hotfix baseline: stable release ${baseline.tag} (${baseline.sha}).`);
    return baseline.sha;
  }
  // Filter successful dispatches server-side so failed candidates cannot hide the baseline.
  const listing = await ghApi(
    `repos/${repository}/actions/workflows/tests.yml/runs?event=${eventName}&branch=${encodeURIComponent(branch)}${manual ? '&status=success' : ''}&per_page=100`,
    '{workflow_runs: [.workflow_runs[] | {id, head_sha, conclusion}]}',
  );
  const earlier = (listing.workflow_runs ?? [])
    .filter(run => run.conclusion === 'success' && Number(run.id) < Number(runId) && commitSha.test(String(run.head_sha)) && (manual || run.head_sha !== headSha))
    .sort((a, b) => Number(b.id) - Number(a.id));
  for (const run of earlier) {
    const present = manual ? ancestor(run.head_sha) : spawnSync('git', ['cat-file', '-e', `${run.head_sha}^{commit}`], { cwd: repoRoot }).status === 0;
    if (!present) {
      log(`Baseline run ${run.id} commit ${run.head_sha} is not in this clone; selecting the whole tree.`);
      return '';
    }
    log(`Baseline: run ${run.id} (${run.head_sha}), the newest earlier successful run.`);
    return run.head_sha;
  }
  log('No earlier successful run in the listing; selecting the whole tree.');
  return '';
}

async function main() {
  let base = '';
  try {
    base = await resolveGateBaseSha({
      eventName: String(process.env.GITHUB_EVENT_NAME ?? ''),
      baseSha: process.env.INPUT_BASE_SHA?.trim(),
      pullRequestBaseSha: String(process.env.PR_BASE_SHA ?? ''),
      repository: String(process.env.GITHUB_REPOSITORY ?? ''),
      branch: String(process.env.GITHUB_REF_NAME ?? ''),
      runId: String(process.env.GITHUB_RUN_ID ?? ''),
      headSha: String(process.env.GITHUB_SHA ?? ''),
      log: line => process.stderr.write(`${line}\n`),
    });
  } catch (error) {
    // Unknown baseline widens the run; the annotation keeps the widening visible.
    process.stdout.write(`::warning title=Gate baseline unavailable::${error instanceof Error ? error.message : String(error)}; selecting the whole tree.\n`);
  }
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `base_sha=${base}\n`);
  process.stdout.write(`${base}\n`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  void main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
