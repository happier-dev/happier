import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import YAML from 'yaml';

import { planGraph } from '../pipeline/release/release-graph.mjs';
import { projectHostedReleaseNodeInputs } from '../pipeline/release/run-release-operation.mjs';
import { runDesktopSetupValidation } from '../pipeline/release-validation/executors/desktop-setup.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const validateScript = resolve(repoRoot, 'scripts', 'pipeline', 'release-validation', 'validate-release.mjs');
const suiteScript = resolve(repoRoot, 'scripts', 'release', 'release-assets-e2e', 'desktop-setup.mjs');

function dryRun(args) {
  return spawnSync(process.execPath, [validateScript, '--suite', 'desktop-setup', '--dry-run', ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

test('release-validate plans desktop-setup against a published CLI tag and the desktop artifact under test', () => {
  const out = dryRun(['--platform', 'linux', '--source', 'published-tag', '--ref', 'cli-v0.2.13', '--desktop-artifact', 'dist/tauri/app.deb']);
  assert.equal(out.status, 0, out.stderr);
  const parsed = JSON.parse(out.stdout);
  assert.deepEqual(parsed.execution, {
    type: 'command',
    command: process.execPath,
    args: [suiteScript, '--desktop-artifact', resolve(repoRoot, 'dist/tauri/app.deb'), '--cli-tag', 'cli-v0.2.13'],
    cwd: repoRoot,
  });
});

test('release-validate plans desktop-setup local builds from the CLI release asset directory', () => {
  const out = dryRun(['--platform', 'linux', '--source', 'local-build', '--ref', '.', '--desktop-artifact', 'app.AppImage', '--release-channel', 'preview']);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout).execution.args.slice(3), ['--cli-assets-dir', resolve(repoRoot, 'dist', 'release-assets', 'cli'), '--channel', 'preview']);
});

test('release-validate plans desktop-setup against the published channel CLI for a desktop-only release', () => {
  const out = dryRun(['--platform', 'linux', '--source', 'published-channel', '--ref', 'stable', '--desktop-artifact', 'dist/tauri/app.deb']);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout).execution.args.slice(3), ['--cli-channel', 'stable']);
});

test('release-validate refuses desktop-setup without an artifact, off Linux, or from a rolling tag', () => {
  assert.match(dryRun(['--platform', 'linux', '--source', 'published-tag', '--ref', 'cli-v0.2.13']).stderr, /--desktop-artifact/);
  assert.match(dryRun(['--platform', 'darwin', '--source', 'published-tag', '--ref', 'cli-v0.2.13', '--desktop-artifact', 'a.deb']).stderr, /--platform linux only/);
  assert.match(dryRun(['--platform', 'linux', '--source', 'published-tag', '--ref', 'cli-stable', '--desktop-artifact', 'a.deb']).stderr, /immutable cli-v<version>/);
  assert.match(
    spawnSync(process.execPath, [validateScript, '--suite', 'binary-smoke', '--source', 'local-build', '--ref', '.', '--desktop-artifact', 'a.deb', '--dry-run'], { cwd: repoRoot, encoding: 'utf8' }).stderr,
    /only for --suite desktop-setup/,
  );
});

test('a run over the registry budget warns instead of failing; a failed run still fails', () => {
  const warnings = [];
  let clock = 0;
  const base = {
    repoRoot,
    platform: 'linux',
    source: { kind: 'published-tag', ref: 'cli-v0.2.13' },
    options: { desktopArtifact: 'a.deb' },
    timeBudgetMinutes: 10,
    assertDockerAvailable: () => {},
    now: () => clock,
    warn: (message) => warnings.push(message),
  };
  runDesktopSetupValidation({ ...base, exec: () => { clock += 11 * 60_000; } });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /over its 10-minute release-validation budget/);

  clock = 0;
  assert.throws(() => runDesktopSetupValidation({ ...base, exec: () => { throw new Error('suite failed'); } }), /suite failed/);
  assert.throws(() => runDesktopSetupValidation({ ...base, timeBudgetMinutes: undefined, exec: () => {} }), /timeBudgetMinutes/);
});

const loadWorkflow = async (name) => YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'), { prettyErrors: true });

test('desktop-setup runs in exactly one place: release verification no longer stages or runs it', async () => {
  const releaseVerify = await loadWorkflow('release-verify.yml');
  assert.equal(releaseVerify.on.workflow_dispatch.inputs.candidate_desktop_run_id, undefined);
  assert.equal(releaseVerify.jobs.stage_desktop_candidate, undefined);
  assert.doesNotMatch(JSON.stringify(releaseVerify), /desktop.setup|desktop_setup|has-desktop-candidate/);

  const tests = await loadWorkflow('tests.yml');
  assert.equal(tests.jobs['desktop-setup'], undefined);
  for (const input of ['run_desktop_setup', 'desktop_setup_artifact', 'desktop_setup_cli_ref']) {
    assert.equal(tests.on.workflow_call.inputs[input], undefined, `tests.yml must not keep ${input}`);
  }
  assert.doesNotMatch(JSON.stringify(tests), /desktop.setup|DESKTOP_SETUP/);
});
