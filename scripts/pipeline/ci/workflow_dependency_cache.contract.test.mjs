import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

test('dependency cache retains downloads and ignores version-only manifests', () => {
  const steps = loadInstallActionSteps();
  const cache = steps.find((step) => step.id === 'dependencies');
  assert.equal(cache.with.path, '.yarn-cache');
  assert.doesNotMatch(cache.with.key, /runner\.os/);
  assert.equal(cache.with.enableCrossOsArchive, true);
  assert.equal(cache.with.key, '${{ steps.downloads.outputs.key }}');
  assert.doesNotMatch(cache.with.key, /package\.json|runtime.outputs|inputs.args/);
  const locate = steps.find((step) => step.name === 'Locate Yarn downloads');
  assert.match(locate.run, /YARN_CACHE_FOLDER/);
  const install = steps.find((step) => /yarn-install-with-retry/.test(step.run ?? ''));
  assert.ok(install);
  assert.equal(install.if, "inputs.restore-only != 'true' && steps.installed.outputs.cache-hit != 'true'");
  assert.equal(cache.if, "steps.installed.outputs.cache-hit != 'true'");
});

test('installed packages are reused only by jobs that opt in, for one exact install', () => {
  const steps = loadInstallActionSteps();
  const script = steps.find((step) => step.name === 'Locate Yarn downloads').run;
  const checkout = mkdtempSync(join(tmpdir(), 'yarn-installed-key-'));
  const output = join(checkout, 'outputs');
  try {
    const git = (...args) => execFileSync('git', args, { cwd: checkout, stdio: 'pipe' });
    git('init', '-q');
    const write = (file, text) => { mkdirSync(dirname(join(checkout, file)), { recursive: true }); writeFileSync(join(checkout, file), text); git('add', file); };
    write('yarn.lock', 'first dependency\n');
    write('apps/ui/package.json', '{"version":"1.0.0"}');
    write('apps/ui/patches/react-native.patch', 'first patch\n');
    const readKey = (env = {}) => {
      writeFileSync(output, '');
      execFileSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        cwd: checkout,
        env: { PATH: process.env.PATH, GITHUB_WORKSPACE: checkout, GITHUB_ENV: output, GITHUB_OUTPUT: output,
          RUNNER_OS: 'Linux', RUNNER_ARCH: 'X64', RESTORE_ONLY: 'false', INSTALL_ARGS: '--frozen-lockfile',
          HAPPIER_CI_REUSE_INSTALLED_PACKAGES: '1', ...env },
      });
      return readFileSync(output, 'utf8').match(/^installed-key=(.+)$/m)?.[1];
    };
    const first = readKey();
    assert.match(first, /^yarn-installed-v1-[a-f0-9]{40,64}$/);
    for (const env of [{ HAPPIER_CI_REUSE_INSTALLED_PACKAGES: '' }, { RESTORE_ONLY: 'true' }, { RUNNER_OS: 'macOS' },
      { RUNNER_ARCH: 'ARM64' }, { HAPPIER_INSTALL_SCOPE: 'cli' }, { INSTALL_ARGS: '--frozen-lockfile --ignore-platform' }]) {
      assert.equal(readKey(env), undefined, JSON.stringify(env));
    }
    assert.notEqual(readKey({ HAPPIER_UI_VENDOR_WEB_ASSETS: '0' }), first);
    write('apps/ui/patches/react-native.patch', 'second patch\n');
    const patched = readKey();
    assert.notEqual(patched, first);
    write('apps/ui/package.json', '{"version":"1.0.1"}');
    assert.notEqual(readKey(), patched);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
  // Yarn skips every workspace postinstall for reused folders, so the step runs each of them.
  const prepare = steps.find((step) => step.name === 'Prepare the workspaces of reused packages').run;
  const calls = execFileSync('bash', ['-c', `yarn() { [ "$1" = --cwd ] && echo "$2"; return 0; }\n${prepare.replaceAll('${{ inputs.args }}', '')}`], { encoding: 'utf8' });
  const withPostinstall = ['apps', 'packages'].flatMap((parent) => readdirSync(join(repoRoot, parent), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => `${parent}/${entry.name}`))
    .filter((workspace) => existsSync(join(repoRoot, workspace, 'package.json'))
      && JSON.parse(readFileSync(join(repoRoot, workspace, 'package.json'), 'utf8')).scripts?.postinstall);
  assert.deepEqual(calls.trim().split('\n').sort(), withPostinstall.sort());
  const save = steps.find((step) => step.name === 'Save installed packages');
  assert.match(save.if, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/dev'/);
  assert.equal(save.with.path, steps.find((step) => step.id === 'installed').with.path);
  const optedIn = readdirSync(join(repoRoot, '.github/workflows')).filter((file) => /\.ya?ml$/.test(file)
    && readFileSync(join(repoRoot, '.github/workflows', file), 'utf8').includes('HAPPIER_CI_REUSE_INSTALLED_PACKAGES'));
  assert.deepEqual(optedIn, ['tests.yml'], 'jobs that publish or build a release install fresh');
});

test('reused UI packages rebuild the UI postinstall outputs', () => {
  const steps = loadInstallActionSteps();
  const prepare = steps.find((step) => step.name === 'Prepare the workspaces of reused packages');
  assert.ok(prepare, 'installed-package cache hits must prepare workspace outputs');
  assert.match(prepare.run, /yarn --cwd apps\/ui -s postinstall:real/);
});

test('Yarn download keys survive checkout line endings and change for a new tracked lockfile', () => {
  const script = loadInstallActionSteps().find((step) => step.name === 'Locate Yarn downloads').run;
  const checkout = mkdtempSync(join(tmpdir(), 'yarn-cache-key-'));
  const output = join(checkout, 'outputs');
  const lockfile = join(checkout, 'yarn.lock');
  try {
    const git = (...args) => execFileSync('git', args, { cwd: checkout, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    writeFileSync(lockfile, 'first dependency\n');
    git('add', 'yarn.lock');
    const readKey = () => {
      writeFileSync(output, '');
      execFileSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
        cwd: checkout,
        env: { ...process.env, HAPPIER_CI_REUSE_INSTALLED_PACKAGES: '', GITHUB_WORKSPACE: checkout, GITHUB_ENV: output, GITHUB_OUTPUT: output },
      });
      return readFileSync(output, 'utf8').match(/^key=(.+)$/m)?.[1];
    };
    const first = readKey();
    assert.match(first, /^yarn-downloads-v3-[a-f0-9]{40,64}$/);
    writeFileSync(lockfile, 'first dependency\r\n');
    assert.equal(readKey(), first);
    writeFileSync(lockfile, 'second dependency\n');
    git('add', 'yarn.lock');
    assert.notEqual(readKey(), first);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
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

  const restore = steps.find((step) => step.id === 'dependencies');
  const save = steps[saveIndex];
  assert.equal(save.with.path, restore.with.path);
  assert.equal(save.with.enableCrossOsArchive, true);
  for (const guard of ["github.event_name == 'push'", "github.ref == 'refs/heads/dev'", "runner.os == 'Linux'", "inputs.restore-only != 'true'"]) {
    assert.ok(save.if.includes(guard), guard);
  }
  const release = YAML.parse(readFileSync(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  assert.ok(release.jobs.hotfix_analysis.steps.some(
    (step) => step.uses === installActionUse && step.with['restore-only'] === 'true',
  ));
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
