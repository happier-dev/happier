import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('the weekly dev build cannot publish or receive signing secrets', () => {
  const w = workflow('release-build-dry-run');
  assert.equal(w.on.schedule.length, 1);
  assert.ok('workflow_dispatch' in w.on);
  assert.deepEqual(w.permissions, { contents: 'read' });
  assert.equal(w.jobs.docker.uses, './.github/workflows/publish-docker.yml');
  assert.equal(w.jobs.docker.with.build_only, true);
  for (const job of Object.values(w.jobs)) {
    assert.equal(job.secrets, undefined);
    assert.equal(job.environment, undefined);
  }
  // GitHub admits a reusable call only when the caller grants every permission its jobs declare.
  assert.deepEqual(w.jobs.docker.permissions, { contents: 'read', packages: 'write' });

  const docker = workflow('publish-docker');
  assert.match(docker.jobs.trusted_ref_guard.if, /inputs\.build_only != true/);
  const buildOnly = docker.jobs.build_only;
  assert.match(buildOnly.if, /inputs\.build_only == true/);
  assert.equal(buildOnly.environment, undefined);
  assert.deepEqual(buildOnly.permissions, { contents: 'read' });
  const source = JSON.stringify(buildOnly.steps);
  assert.match(source, /--no-push/);
  assert.doesNotMatch(source, /secrets\.|login-action/);
});

test('the weekly build makes the CLI programs with the release command and keeps them on the runner', () => {
  const { cli } = workflow('release-build-dry-run').jobs;
  const command = /run\.mjs release-build-cli-binaries/u;
  const release = Object.values(workflow('release').jobs).flatMap(({ steps = [] }) => steps);
  assert.ok(release.some(({ run }) => command.test(run ?? '')), 'the release builds with this command');
  assert.ok(cli.steps.some(({ run }) => command.test(run ?? '')));
  assert.equal(cli.permissions, undefined);
  assert.doesNotMatch(JSON.stringify(cli), /secrets\.|upload-artifact|npm publish|gh release/u);
  const github = { repository: 'happier-dev/happier', event_name: 'workflow_dispatch', ref: 'refs/heads/v0.3' };
  assert.equal(evaluate(cli.if, {}, {}, github), true);
  assert.equal(evaluate(cli.if, {}, {}, { ...github, ref: 'refs/heads/dev' }), false);
});

test('the weekly Runner build verifies the release artifact on the worker without publishing it', () => {
  const { runner } = workflow('release-build-dry-run').jobs;
  const release = workflow('release-build-runner').jobs.build_candidate;
  const buildAction = './.github/actions/build-runner-linux-x64';
  assert.ok(runner, 'the weekly workflow must build the Runner');
  assert.equal(runner['runs-on'], release['runs-on']);
  assert.equal(runner['timeout-minutes'], release['timeout-minutes']);
  assert.ok(release.steps.some(({ uses }) => uses === buildAction));
  const [checkout, build] = runner.steps;
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(build.uses, buildAction);

  const action = parse(readFileSync(new URL(`../../${buildAction}/action.yml`, import.meta.url), 'utf8'));
  const install = action.runs.steps.find(({ uses }) => uses === './.github/actions/install-pnpm-dependencies');
  assert.equal(install.env.HAPPIER_INSTALL_SCOPE, 'cli,release-runtime');
  const cacheSetting = build.with['cache-dependencies'] ?? action.inputs['cache-dependencies'].default;
  const input = /^\$\{\{ inputs\.([\w-]+) \}\}$/.exec(install.with['cache-dependencies'])?.[1];
  assert.equal(input ? cacheSetting : install.with['cache-dependencies'], 'false');
  const commands = action.runs.steps.map(({ run }) => run ?? '').join('\n');
  assert.match(commands, /build-runner-binaries\.mjs[\s\S]*--targets linux-x64/u);
  assert.match(commands, /verify-artifacts\.mjs[\s\S]*--require-all-archives-checksummed/u);
  assert.doesNotMatch(JSON.stringify([runner, action]), /secrets\.|upload-artifact|cache\/save|gh release/u);
});

test('a dispatch can build only the images; the weekly build always makes the CLI and Runner programs too', () => {
  const { docker, cli, runner } = workflow('release-build-dry-run').jobs;
  const dispatch = { repository: 'happier-dev/happier', event_name: 'workflow_dispatch', ref: 'refs/heads/v0.3' };
  assert.equal(evaluate(docker.if, { skip_cli: true }, {}, dispatch), true);
  for (const program of [cli, runner]) {
    assert.equal(evaluate(program.if, { skip_cli: true }, {}, dispatch), false);
    assert.equal(evaluate(program.if, {}, {}, { ...dispatch, event_name: 'schedule' }), true);
  }
});

test('a dispatched build takes one exact commit for every program and image', () => {
  const { docker, cli, runner } = workflow('release-build-dry-run').jobs;
  const checkoutRefs = [cli, runner].map(({ steps }) =>
    steps.find(({ uses }) => uses?.startsWith('actions/checkout@')).with.ref);
  const dispatch = { event_name: 'workflow_dispatch', sha: 'a'.repeat(40) };
  for (const source of [docker.with.source_ref, ...checkoutRefs]) {
    assert.equal(evaluate(source, { source_sha: 'b'.repeat(40) }, {}, dispatch), 'b'.repeat(40));
    assert.equal(evaluate(source, { source_sha: '' }, {}, dispatch), dispatch.sha);
    assert.equal(evaluate(source, {}, {}, { ...dispatch, event_name: 'schedule' }), 'refs/heads/v0.3');
  }
});

test('the weekly build makes the Server program with the release script', () => {
  const command = /build-server-binaries\.mjs/u;
  const release = Object.values(workflow('release-build-server').jobs).flatMap(({ steps = [] }) => steps);
  assert.ok(release.some(({ run }) => command.test(run ?? '')), 'the release builds with this script');
  const { cli } = workflow('release-build-dry-run').jobs;
  assert.ok(cli.steps.some(({ run }) => command.test(run ?? '')));
  const targets = workflow('release-build-server').jobs.build_native.strategy.matrix.include.map((row) => row.server_target);
  assert.deepEqual(cli.strategy.matrix.include.map(({ target }) => target).sort(), targets.sort());
});

test('the weekly build does not stop because v0.3 has a source before its generated exports', () => {
  assert.equal(workflow('release-build-dry-run').jobs.cli.env.HAPPIER_PROTOCOL_EXPORTS_REFRESH, '1');
});

// The programs are compiled from source, so building the packages a source Server loads only costs time.
for (const [name, file, job, program] of [
  ['weekly', 'release-build-dry-run', 'cli', /build-server-binaries\.mjs/u],
  ['CLI release', 'release', 'cli_node_build_native', /release-build-cli-binaries/u],
  ['Server release', 'release-build-server', 'build_native', /build-server-binaries\.mjs/u],
]) {
  test(`the ${name} build does not compile the packages of the source Server during install`, () => {
    const { env, steps } = workflow(file).jobs[job];
    // Every step that writes the embedded policies must write the ones of this release.
    assert.ok(env?.HAPPIER_EMBEDDED_POLICY_ENV);
    const install = steps.findIndex((step) => step.name === 'Install dependencies');
    assert.equal(steps[install].env.HAPPIER_INSTALL_SCOPE, 'cli,release-runtime');
    // That install does not write the generated sources the programs embed.
    const generate = steps.findIndex(({ run }) => run?.includes('generate-embedded-sources.mjs'));
    assert.ok(generate > install && generate < steps.findIndex(({ run }) => program.test(run ?? '')));
    // The start check reads cli-common, which that install does not build either.
    for (const { run } of steps.filter((step) => step.run?.includes('smokeTestArchive'))) {
      assert.match(run, /node --conditions=happier-source --import \.\/packages\/cli-common\/registerSourceRuntime\.mjs/u);
    }
  });
}

test('the weekly build starts the Server program too', () => {
  const start = workflow('release-build-dry-run').jobs.cli.steps.find(({ run }) => run?.includes('smokeTestArchive'));
  assert.match(start.run, /dist\/release-assets\/\{cli,server\}\//u);
});

test('Docker uses the dispatched SHA or the weekly v0.3 ref without a source-resolution job', () => {
  const { jobs } = workflow('release-build-dry-run');
  const { docker } = jobs;
  assert.equal(docker.needs, undefined);
  const github = {
    repository: 'happier-dev/happier',
    event_name: 'workflow_dispatch',
    ref: 'refs/heads/v0.3',
    sha: 'a'.repeat(40),
  };
  const admitted = (context) => evaluate(docker.if, {}, {}, context);
  const source = (context) => evaluate(docker.with.source_ref, {}, {}, context);

  assert.equal(admitted(github), true);
  assert.equal(source(github), github.sha);
  assert.equal(admitted({ ...github, ref: 'refs/heads/dev' }), false);
  assert.equal(admitted({ ...github, repository: 'fork/happier' }), false);

  const scheduled = { ...github, event_name: 'schedule', ref: 'refs/heads/dev' };
  assert.equal(admitted(scheduled), true);
  assert.equal(source(scheduled), 'refs/heads/v0.3');
});

test('the weekly workflow builds the source-backed images without published binary inputs', {
  skip: process.platform === 'win32' && 'the hosted workflow runs with Bash on Ubuntu',
}, (t) => {
  const caller = workflow('release-build-dry-run');
  const docker = workflow('publish-docker');
  const inputs = caller.jobs.docker.with;
  const defaults = docker.on.workflow_call.inputs;
  const step = docker.jobs.build_only.steps.find(({ run }) => run?.includes('publish-images.mjs'));
  const env = Object.fromEntries(Object.entries(step.env).map(([name, value]) => {
    const input = /^\$\{\{ inputs\.(\w+) \}\}$/.exec(value)?.[1];
    return [name, input ? String(inputs[input] ?? defaults[input].default) : value];
  }));

  // Exercise the real workflow command and publisher, replacing only the Docker engine boundary.
  const bin = mkdtempSync(join(tmpdir(), 'weekly-docker-'));
  const stub = join(bin, 'docker');
  writeFileSync(stub, `#!/bin/sh
case "$1 $2" in
  'info ') exit 0 ;;
  'buildx inspect') printf '%s\\n' 'Driver: docker-container' ;;
  'buildx build') printf 'DOCKER_BUILD %s\\n' "$*" ;;
  *) printf 'Unexpected Docker command: %s\\n' "$*" >&2; exit 1 ;;
esac
`, { mode: 0o700 });
  t.after(() => {
    unlinkSync(stub);
    rmdirSync(bin);
  });
  const run = spawnSync('bash', ['-c', step.run], {
    cwd: new URL('../../', import.meta.url),
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: bin, ...env },
    encoding: 'utf8',
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const builds = run.stdout.split('\n').filter((line) => line.startsWith('DOCKER_BUILD '));
  assert.equal(builds.length, 3);
  for (const image of ['webapp', 'sqlite-helper', 'voice-realtime-bridge']) {
    assert.ok(builds.some((line) => line.includes(`ghcr.io/happier-dev/${image}:dev`)), image);
  }
  for (const build of builds) {
    assert.match(build, /--platform linux\/amd64,linux\/arm64\b/);
    assert.match(build, /--output type=cacheonly\b/);
    assert.doesNotMatch(build, /--push|type=gha/);
  }
});
