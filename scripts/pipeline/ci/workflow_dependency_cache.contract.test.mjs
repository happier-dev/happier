import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import YAML from 'yaml';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const installActionUse = './.github/actions/install-yarn-dependencies';

function loadInstallActionSteps() {
  const raw = readFileSync(join(repoRoot, '.github', 'actions', 'install-yarn-dependencies', 'action.yml'), 'utf8');
  return YAML.parse(raw).runs.steps;
}

test('dependency cache retains downloads rather than installed native trees and ignores version-only manifests', () => {
  const steps = loadInstallActionSteps();
  const cache = steps.find((step) => step.id === 'dependencies');
  assert.equal(cache.with.path, '${{ steps.downloads.outputs.path }}');
  assert.match(cache.with.key, /yarn-downloads-v2/);
  assert.match(cache.with.key, /yarn.lock/);
  assert.doesNotMatch(cache.with.key, /package\.json|runtime.outputs|inputs.args/);
  const locate = steps.find((step) => step.id === 'downloads');
  assert.match(locate.run, /yarn cache dir/);
  const install = steps.find((step) => /yarn-install-with-retry/.test(step.run ?? ''));
  assert.ok(install);
  assert.equal(install.if, undefined, 'frozen install runs on both cache hits and misses');
  assert.doesNotMatch(JSON.stringify(steps), /node_modules|--offline/);
});

test('the saved download cache drops the tarballs Yarn never reads back', () => {
  // Yarn 1 stores each package extracted and again as its original tarball. Installs read only the
  // extracted copy, so saving both doubles every restore and crowds the native build caches out of
  // the repository's 10 GB quota.
  const steps = loadInstallActionSteps();
  const saveIndex = steps.findIndex((step) => /^actions\/cache\/save@/.test(step.uses ?? ''));
  const pruneIndex = steps.findIndex((step) => /find .*-name \.yarn-tarball\.tgz .*-delete/.test(step.run ?? ''));
  const installIndex = steps.findIndex((step) => /yarn-install-with-retry/.test(step.run ?? ''));
  assert.ok(installIndex < pruneIndex && pruneIndex < saveIndex, 'prune after the install and before the save');
  assert.equal(steps[pruneIndex].if, steps[saveIndex].if, 'prune exactly when the cache is saved');

  const restoreKey = steps.find((step) => step.id === 'dependencies').with.key;
  const release = YAML.parse(readFileSync(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  const hotfixRestore = release.jobs.release_preflight.steps
    .find((step) => step.name === 'Restore native comparison dependency downloads');
  assert.equal(hotfixRestore.with.key, restoreKey, 'the hotfix comparison reuses the same cache entry');
});

test('jobs restoring the installed-modules cache do not also restore the Yarn download cache', () => {
  // A modules-cache hit verifies offline as "Already up-to-date" without reading Yarn's
  // download cache, so restoring that multi-GB archive in the same job only costs time and
  // repository cache quota that smaller caches (for example the Tauri WebKit build) need.
  const workflowsDir = join(repoRoot, '.github', 'workflows');
  const offenders = [];
  let installJobs = 0;
  for (const file of readdirSync(workflowsDir).filter((entry) => /\.ya?ml$/.test(entry)).sort()) {
    const workflow = YAML.parse(readFileSync(join(workflowsDir, file), 'utf8'));
    for (const [jobId, job] of Object.entries(workflow?.jobs ?? {})) {
      const steps = job?.steps ?? [];
      if (!steps.some((step) => step?.uses === installActionUse)) continue;
      installJobs += 1;
      for (const step of steps) {
        if (String(step?.uses ?? '').startsWith('actions/setup-node@') && step.with?.cache) {
          offenders.push(`${file}#${jobId}: ${step.name ?? 'setup-node'}`);
        }
      }
    }
  }
  assert.ok(installJobs > 0, 'expected workflow jobs that use the shared install action');
  assert.deepEqual(offenders, []);
});
