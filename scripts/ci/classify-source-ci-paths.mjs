// @ts-check
import { spawnSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { validateReleaseNotesStructure } from '../pipeline/release/release-notes/project-release-notes.mjs';
import { verifyCanonicalGateBaseline, verifyCanonicalSourceSuiteEvidence } from '../pipeline/release/verify-existing-ci.mjs';

/** @param {string} repoRoot @param {string} baseSha @param {string} sourceSha */
function readAncestorChanges(repoRoot, baseSha, sourceSha) {
  if (!/^[0-9a-f]{40}$/u.test(baseSha) || /^0+$/u.test(baseSha)
    || !/^[0-9a-f]{40}$/u.test(sourceSha) || baseSha === sourceSha) return null;
  if (spawnSync('git', ['merge-base', '--is-ancestor', baseSha, sourceSha], { cwd: repoRoot }).status !== 0) return null;
  const diff = spawnSync('git', ['diff', '--no-renames', '--name-only', '-z', baseSha, sourceSha], { cwd: repoRoot, encoding: 'utf8', maxBuffer: Infinity });
  return diff.error || diff.status !== 0 ? null : diff.stdout.split('\0').filter(Boolean);
}

/** The workflow refreshes release-control tests before consuming this parent proof.
 * @param {{repoRoot: string; repository: string; sourceBranch: string; sourceSha: string; sourceProfile: string}} input
 */
export async function resolveControlOnlySourceContracts(input) {
  const unavailable = { source_contracts_preview: '', source_contracts_production: '', baseSha: '', baseRunId: '' };
  if (!/^[0-9a-f]{40}$/u.test(input.sourceSha)) return unavailable;
  const parent = spawnSync('git', ['rev-parse', `${input.sourceSha}^`], { cwd: input.repoRoot, encoding: 'utf8' });
  if (parent.status !== 0) return unavailable;
  const baseSha = parent.stdout.trim();
  const changes = readAncestorChanges(input.repoRoot, baseSha, input.sourceSha);
  if (!changes?.length || changes.some(path => path !== '.github/workflows/release-channel.yml'
    && !/^scripts\/release\/[^/]+\.test\.mjs$/u.test(path))) return unavailable;
  try {
    const listing = spawnSync('gh', ['api', `repos/${input.repository}/actions/workflows/tests.yml/runs?head_sha=${baseSha}&event=push&status=success`, '--paginate', '--slurp'], { encoding: 'utf8' });
    if (listing.error || listing.status !== 0) throw listing.error ?? new Error(listing.stderr);
    const response = JSON.parse(listing.stdout);
    const runs = (Array.isArray(response) ? response : [response]).flatMap(page => page.workflow_runs ?? []);
    for (const run of runs) {
      try {
        const proof = await verifyCanonicalSourceSuiteEvidence({
          repository: input.repository, sourceBranch: input.sourceBranch,
          sourceSha: baseSha, runId: String(run.id), sourceProfile: input.sourceProfile,
        });
        if (proof.source_contracts_preview !== 'success' && proof.source_contracts_production !== 'success') continue;
        process.stderr.write(`Reusing parent source contracts from CI run ${run.id} at ${baseSha}; refresh control contracts before consuming.\n`);
        return { source_contracts_preview: proof.source_contracts_preview, source_contracts_production: proof.source_contracts_production, baseSha, baseRunId: String(run.id) };
      } catch (error) {
        process.stderr.write(`Control-only source proof unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  } catch (error) {
    process.stderr.write(`Control-only source proof unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return unavailable;
}

/** Only JSON version fields emitted by bump-version.mjs are metadata.
 * Native configuration, dependencies, scripts and generated inputs stay on source gates.
 * @param {{repoRoot: string; repository: string; sourceBranch: string; baseSha: string; sourceSha: string}} input
 */
export async function resolveReleaseMetadataCi(input) {
  const broad = { metadataOnly: false, baseSha: '', baseRunId: '' };
  const paths = readAncestorChanges(input.repoRoot, input.baseSha, input.sourceSha);
  if (!paths?.length) return broad;
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: input.repoRoot, encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Cannot read release metadata source range');
    return result.stdout;
  };
  const ui = JSON.parse(git('show', `${input.sourceSha}:apps/ui/package.json`));
  for (const path of paths) {
    if (path === 'apps/ui/CHANGELOG.md') continue;
    if (!/^apps\/(?:ui|cli|server|website|stack)\/package\.json$/u.test(path)
      && !/^packages\/(?:relay-server|sdk|plugin-sdk|plugin-ui)\/package\.json$/u.test(path)
      && path !== 'apps/ui/src-tauri/tauri.conf.json') return broad;
    try {
      const before = JSON.parse(git('show', `${input.baseSha}:${path}`));
      const after = JSON.parse(git('show', `${input.sourceSha}:${path}`));
      if (typeof before.version !== 'string' || !before.version.trim()
        || typeof after.version !== 'string' || !after.version.trim()) return broad;
      if (path === 'apps/ui/src-tauri/tauri.conf.json' && after.version !== ui.version) return broad;
      delete before.version; delete after.version;
      if (!isDeepStrictEqual(before, after)) return broad;
    } catch { return broad; }
  }
  const changelog = git('show', `${input.sourceSha}:apps/ui/CHANGELOG.md`);
  const releaseIds = [...changelog.matchAll(/^## Release ([a-z0-9][a-z0-9._-]*) - \d{4}-\d{2}-\d{2}$/gmu)].map((match) => match[1]);
  if (releaseIds.length === 0) throw new Error('Release metadata source has no canonical release-note section');
  for (const releaseId of releaseIds) validateReleaseNotesStructure(changelog, { releaseId, sourceSha: input.sourceSha, componentVersions: { ui: ui.version } });
  try {
    const listing = spawnSync('gh', ['api', `repos/${input.repository}/actions/workflows/tests.yml/runs?head_sha=${input.baseSha}&event=push&status=success&per_page=1`], { encoding: 'utf8' });
    if (listing.error) throw listing.error;
    if (listing.status !== 0) throw new Error('Cannot discover baseline CI');
    const baseline = JSON.parse(listing.stdout).workflow_runs?.[0];
    if (!baseline) throw new Error('No successful canonical source baseline');
    const baseRunId = String(baseline.id);
    await verifyCanonicalGateBaseline({ ...input, sourceSha: input.baseSha, runId: baseRunId });
    return { metadataOnly: true, baseSha: input.baseSha, baseRunId };
  } catch (error) {
    process.stderr.write(`Release metadata CI unavailable; selecting source gates: ${error instanceof Error ? error.message : String(error)}\n`);
    return broad;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({ options: {
    'source-contract-reuse': { type: 'boolean', default: false },
    'repository-root': { type: 'string', default: process.cwd() },
    'github-output': { type: 'string', default: '' },
  }, allowPositionals: false });
  if (!values['source-contract-reuse']) throw new Error('--source-contract-reuse is required');
  const result = await resolveControlOnlySourceContracts({
    repoRoot: values['repository-root'], repository: process.env.GITHUB_REPOSITORY ?? '',
    sourceBranch: process.env.SOURCE_BRANCH ?? '', sourceSha: process.env.SOURCE_SHA ?? '', sourceProfile: process.env.SOURCE_PROFILE ?? '',
  });
  const output = Object.entries(result).map(([key, value]) => `${key}=${value}\n`).join('');
  if (values['github-output']) await appendFile(values['github-output'], output, 'utf8');
  else process.stdout.write(output);
}
