import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { admitRelease } from './admit-release.mjs';
import { planGraph, RELEASE_NODES } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';
import { resolveReleaseResume } from './resolve-release-resume.mjs';
import { admitHostedNodes, hostedReleaseRequestFromEnvironment, projectHostedReleaseNodeInputs, runHostedNodes } from './run-release-operation.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

test('approved production CI waivers run server-only and web-only releases through hosted admission and node ingress, never locally', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-ci-waiver-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'source');
  await mkdir(root);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const sourceFile = async (path, contents) => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
    git('add', path);
  };
  git('init', '-b', 'dev');
  for (const path of ['apps/server/package.json', 'packages/relay-server/package.json', 'apps/ui/package.json']) {
    await sourceFile(path, '{"version":"1.2.3"}');
  }
  for (const [script, assets] of [
    ['publish-server-runtime', 'dist/release-assets/server'],
    ['build-ui-web-bundle', 'dist/release-assets/ui-web'],
    ['release-notes/build-release-notes-assets', 'dist/release-notes-assets'],
  ]) {
    await sourceFile(`scripts/pipeline/release/${script}.mjs`, `
      import { mkdirSync, writeFileSync } from 'node:fs';
      mkdirSync('${assets}', { recursive: true });
      writeFileSync('${assets}/fixture.tar.gz', 'build output');`);
  }
  git('commit', '-m', 'fixture base');
  git('branch', 'main');
  await sourceFile('apps/ui/package.json', '{"version":"1.2.4"}');
  await sourceFile('apps/server/prisma/schema.prisma', '// mysql contract change');
  await sourceFile('apps/stack/scripts/self_host/runtime.mjs', '// platform service change');
  git('commit', '-m', 'fixture candidate');
  git('remote', 'add', 'origin', root);
  const sha = git('rev-parse', 'HEAD');
  const reason = 'Canonical source CI unavailable for this candidate';
  await writeFile(join(dir, 'gh'), '#!/bin/sh\ncase "$*" in *status=in_progress*) exit 0;; *) exit 91;; esac\n', { mode: 0o755 });
  await writeFile(join(dir, 'corepack'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; });
  process.env.PATH = `${dir}:${oldPath}`;

  const operationId = 'rel_waiver_fixture';
  const repository = 'happier-dev/happier';
  const request = { repository, environment: 'production', profile: 'stable', sourceSha: sha, controlSha: sha, repoRoot: root, operationId };
  const localRequest = (deployTargets, { waiveCi = true, overrideReason = reason } = {}) => {
    const approvedIntent = { hostedDispatch: { repository, inputs: {
      environment: 'production', validation_profile: 'stable', confirm: 'release dev to main',
      deploy_targets: deployTargets, authorized_promotion_source_sha: sha, workflow_control_sha: sha,
      hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1', release_notes_id: 'fixture',
      waive_ci: String(waiveCi), override_reason: overrideReason,
    } } };
    return { ...request, entry: 'local', ciRunId: '', approvedIntent, dispatchPlan: structuredClone(approvedIntent) };
  };
  const workflow = parse(await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  const ingress = workflow.jobs.admit_release_node.steps.find(({ id }) => id === 'admit').run;
  const encodeNodeRequest = ingress.slice(0, ingress.indexOf('\nnode scripts/pipeline/run.mjs'));
  const nodeRequest = async (inputs) => {
    execFileSync('bash', ['-ec', encodeNodeRequest], { env: {
      ...process.env, RUNNER_TEMP: dir, GITHUB_REPOSITORY: repository, INPUTS: JSON.stringify(inputs),
    } });
    return JSON.parse(await readFile(join(dir, 'node-request.json'), 'utf8'));
  };
  const output = join(dir, 'admitted-node.json');
  const assertWaived = (value) => assert.deepEqual(value, { status: 'WAIVED', reason });
  const hostedRequest = {
    ...request, entry: 'hosted', legacyTail: true, sourceChecksWaived: true, overrideReason: reason,
    sourceValidation: { validatedSourceSha: sha, sourceContractsResult: 'success', gates: {} },
  };
  for (const [target, product] of [['server', 'server'], ['ui', 'ui-web']]) {
    await t.test(target, async () => {
      const operationDir = join(dir, target);
      const version = product === 'ui-web' ? '1.2.4' : '1.2.3';
      const observe = ({ id }) => ({ sourceSha: sha, version, id });
      const hostedAdmission = () => admitRelease({ ...hostedRequest, bumpPlan: {
        publish_server_runtime_needed: product === 'server', publish_ui_web_needed: product === 'ui-web',
      } });
      const status = await runRelease({
        mode: 'local', platform: 'darwin', operationDir,
        admit: hostedAdmission,
        prepare: (admitted) => ({ ...admitted, versions: { [product]: version } }),
        execute: async (node, { admitted }) => {
          assertWaived(admitted.ciWaiver);
          if (node.id === `${product}:build`) {
            const inputs = projectHostedReleaseNodeInputs([node], admitted, () => undefined);
            await admitHostedNodes(await nodeRequest(inputs), { repoRoot: root, output });
            const accepted = JSON.parse(await readFile(output, 'utf8'));
            assertWaived(accepted.ciWaiver);
            await runHostedNodes({ repoRoot: root, requestFile: output, operationDir });
            const result = JSON.parse(await readFile(join(operationDir, 'results', `release-node-${product}-build`, 'node-result.json'), 'utf8'));
            assert.deepEqual(result, { sourceSha: sha, version });
          }
          return observe(node);
        },
        dispatch: async (nodes) => Object.fromEntries(nodes.map((node) => [node.id, observe(node)])),
      });
      assert.equal(status.surfaces.find(({ id }) => id === `${product}:promote`).result, 'success');
      assert.equal(status.surfaces.some(({ id }) => id.startsWith(product === 'server' ? 'ui-web:' : 'server:')), false);
      assertWaived(status.run.ciWaiver);
      assert.equal(status.run.ciRunId, undefined);
      const saved = JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
      assertWaived(saved.run.ciWaiver);
      const resumed = resolveReleaseResume({ operationOrigin: true, status: saved, expected: {
        repository, operationId, channel: 'production', sourceSha: sha, controlSha: sha,
      } });
      assert.equal(resumed.completed[`${product}:promote`].sourceSha, sha);

      const hosted = await admitRelease({ ...hostedRequest, bumpPlan: {
        publish_server_runtime_needed: product === 'server', publish_ui_web_needed: product === 'ui-web',
      } });
      assertWaived(hosted.ciWaiver);
      assert.equal(hosted.sourceContractsResult, 'success');
      assert.equal(hosted.sourceBinarySmokeValidated, false);
    });
  }
  await t.test('refusals', async () => {
    await assert.rejects(admitRelease({ ...localRequest('server'), resumeNodeIds: ['cli:validate'] }),
      /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admitRelease(localRequest('server,cli')), /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admitRelease(localRequest('server', { waiveCi: false })), /canonical CI run ID/);
    await assert.rejects(admitRelease(localRequest('server', { overrideReason: '' })), /override_reason is required/);
    // Hosted source validation runs the release contract suite for a waived candidate; local admission has no such evidence.
    await assert.rejects(admitRelease(localRequest('server')), /exact-source release contract evidence is required/);
    await assert.rejects(admitRelease(localRequest('ui')), /exact-source release contract evidence is required/);

    const project = (id) => projectHostedReleaseNodeInputs([RELEASE_NODES.find((node) => node.id === id)], {
      ...request, ciWaiver: { status: 'WAIVED', reason }, versions: { server: '1.2.3', cli: '1.2.3' },
    }, () => undefined);
    const admit = async (inputs) => admitHostedNodes(await nodeRequest(inputs), { repoRoot: root, output });
    await assert.rejects(admit(project('cli:build-darwin-arm64')), /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admit({ ...project('server:build'), waive_ci: 'false' }), /canonical CI run ID/);
    await assert.rejects(admit({ ...project('server:build'), override_reason: '' }), /override_reason is required/);
    await assert.rejects(admit({ ...project('server:build'), validation_profile: 'hotfix' }), /canonical CI run ID/);
    await assert.rejects(admitRelease({
      ...hostedRequest, deployTargets: ['server'], sourceValidation: { ...hostedRequest.sourceValidation, validatedSourceSha: 'b'.repeat(40) },
    }), /exact planned source SHA/);

    await sourceFile('scripts/release/installers/fixture.sh', '# trust-root change');
    git('commit', '-m', 'fixture trust-root change');
    const changed = git('rev-parse', 'HEAD');
    const inputs = { ...project('server:build'), authorized_promotion_source_sha: changed };
    await assert.rejects(admit(inputs), /successful installer and updater trust validation/);
  });
});

test('node execution reads its selection and exact artifact identity from the admitted request', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'admitted-node-execution-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const request = {
    controlSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    sourceSha: 'a'.repeat(40),
    repository: 'happier-dev/happier', environment: 'production',
    nodes: ['terminal:issues'], upstream: { 'issues:snapshot': 21 },
  };
  const requestFile = join(operationDir, 'admitted-node.json');
  await writeFile(requestFile, JSON.stringify(request));
  await writeFile(join(operationDir, 'gh'), `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = join(process.argv.at(-1), 'release-node-issues-snapshot');
mkdirSync(dir);
writeFileSync(join(dir, 'issues.json'), '{}');
writeFileSync(join(dir, 'node-result.json'), JSON.stringify({ version: '1.2.3', sourceSha: process.env.FIXTURE_SOURCE_SHA }));
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${operationDir}:${process.env.PATH}`, GH_TOKEN: 'fixture', FIXTURE_SOURCE_SHA: 'b'.repeat(40) };
  t.mock.method(globalThis, 'fetch', () => assert.fail('an empty snapshot requires no GitHub writes'));
  const originalEnv = process.env;
  process.env = env;
  try {
    await assert.rejects(runHostedNodes({ repoRoot, requestFile, operationDir }), /artifact belongs to another release candidate/);
    env.FIXTURE_SOURCE_SHA = request.sourceSha;
    await runHostedNodes({ repoRoot, requestFile, operationDir });
  } finally {
    process.env = originalEnv;
  }
  const result = JSON.parse(await readFile(join(operationDir, 'results/release-node-terminal-issues/node-result.json'), 'utf8'));
  assert.deepEqual(result, { sourceSha: request.sourceSha });
});

test('npm node ingress admits source and CI and leaves immutable npm admission to the pack workflow', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'admitted-node-npm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-b', 'dev');
  await mkdir(join(root, 'apps/cli'), { recursive: true });
  await writeFile(join(root, 'apps/cli/package.json'), '{"version":"1.2.3"}');
  git('add', 'apps/cli/package.json');
  git('commit', '-m', 'fixture');
  git('remote', 'add', 'origin', root);
  const sha = git('rev-parse', 'HEAD');
  const repository = 'happier-dev/happier';
  const classifiers = ['ui', 'server', 'cli', 'stack', 'ui_e2e', 'server_db_contract', 'release_contracts',
    'installers_smoke', 'binary_smoke', 'cli_daemon_e2e', 'e2e_core', 'typecheck'];
  await writeFile(join(root, 'gh'), `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
if (process.argv[2] === 'api') console.log(JSON.stringify(${JSON.stringify({
  id: 21, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'hotfix/fixture',
  event: 'push', head_repository: { full_name: repository }, status: 'completed', conclusion: 'success',
})}));
else writeFileSync(join(process.argv.at(-1), 'ci-summary.json'), JSON.stringify(${JSON.stringify({
  schemaVersion: 1, runId: '21', sourceSha: sha, failures: [], lanes: [
    { id: 'ci_plan', result: 'success', outputs: Object.fromEntries(classifiers.map((id) => [`run_${id}`, 'false'])) },
    { id: 'trusted_ref_guard', result: 'success' },
    { id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_sha: sha, source_profile: 'stable', source_policy: 'production' } },
  ],
})}));
`, { mode: 0o755 });
  const githubOutput = join(root, 'outputs');
  const originalEnv = process.env;
  process.env = { ...originalEnv, PATH: `${root}:${originalEnv.PATH}`, GITHUB_OUTPUT: githubOutput, GH_TOKEN: 'fixture' };
  t.mock.method(globalThis, 'fetch', () => assert.fail('node ingress must leave published-candidate reads to npm admission'));
  try {
    await admitHostedNodes({
      repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_npm_fixture', placement: 'npm-oidc', nodes: 'npm:publish',
      context: { version: '1.2.3', deps: { 'shared:windows-launcher': 23 } },
    }, { repoRoot: root, output: join(root, 'admitted-node.json') });
  } finally {
    process.env = originalEnv;
  }
  const outputs = Object.fromEntries((await readFile(githubOutput, 'utf8')).trim().split('\n').map((line) => line.split('=')));
  assert.equal(outputs.version, '1.2.3');
  assert.equal(outputs.tag, 'latest');
  assert.equal(outputs.promotion_source_ref, sha);
  assert.equal(outputs.launcher_run, '23');
});

test('hosted release notes travel only with immutable publication and rolling promotion', () => {
  const releaseMessage = 'Approved release notes\n'.repeat(1_500);
  const request = { releaseMessage, versions: { cli: '1.2.3' }, ciRunId: '23', sourceContractsResult: 'success' };
  const notesConsumers = [];
  for (const node of RELEASE_NODES.filter((node) => !node.workflow)) {
    const { nodes } = projectHostedReleaseNodeInputs([node], request, () => undefined);
    const context = JSON.parse(nodes);
    if (context.releaseMessage !== undefined) {
      assert.equal(context.releaseMessage, releaseMessage);
      notesConsumers.push(node.id);
    }
  }
  assert.deepEqual(notesConsumers, ['cli:publish', 'cli:promote', 'stack:publish', 'stack:promote', 'server:publish', 'server:promote', 'ui-web:publish', 'ui-web:promote']);
});

test('the approved hotfix and hosted bump plan agree on exact-source server and web candidates', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-hotfix-selection-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'source');
  await mkdir(root);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  async function commit(files) {
    for (const [file, contents] of Object.entries(files)) {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
      git('add', file);
    }
    git('commit', '-m', 'fixture change');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-b', 'main');
  const packageVersion = (version) => JSON.stringify({ version });
  await commit({
    'apps/ui/package.json': packageVersion('1.2.3'),
    'apps/server/package.json': packageVersion('1.2.3'),
  });
  git('tag', 'ui-web-v1.2.3');
  git('tag', 'server-v1.2.3');
  git('branch', '-m', 'dev');
  git('branch', 'main');
  git('remote', 'add', 'origin', root);
  const unchanged = await commit({ 'README.md': 'hotfix for another component' });
  const changed = await commit({
    'apps/ui/package.json': packageVersion('1.2.4'),
    'apps/server/package.json': packageVersion('1.2.4'),
  });
  git('branch', 'hotfix/fixture');

  const repository = 'happier-dev/happier';
  const classifiers = ['ui', 'server', 'cli', 'stack', 'ui_e2e', 'server_db_contract', 'release_contracts',
    'installers_smoke', 'binary_smoke', 'cli_daemon_e2e', 'e2e_core', 'typecheck'];
  const operationId = 'rel_hotfix_selection';
  function request(sourceSha, publishUiWeb) {
    const approvedIntent = {
      kind: 'happier.release-dispatch-plan.v3', schemaVersion: 3,
      hostedDispatch: { workflow: 'release.yml', ref: 'dev', repository, inputs: {
        environment: 'production', validation_profile: 'hotfix', confirm: 'release dev to main',
        deploy_targets: 'server,ui', authorized_promotion_source_sha: sourceSha, workflow_control_sha: changed,
        hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1', release_notes_id: 'fixture',
        hotfix_base_ref: 'server-v1.2.3', hotfix_publish_ui_web: String(publishUiWeb),
      } },
    };
    const dispatchPlan = structuredClone(approvedIntent);
    dispatchPlan.hostedDispatch.inputs.ci_run_id = '21';
    return { repository, environment: 'production', profile: 'hotfix', sourceSha, controlSha: changed,
      repoRoot: root, operationId, entry: 'local', ciRunId: '21', approvedIntent, dispatchPlan };
  }
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; });
  process.env.PATH = `${dir}:${oldPath}`;
  async function serveCi(sourceSha) {
    await writeFile(join(dir, 'gh'), `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
if (process.argv.join(' ').includes('status=in_progress')) process.exit(0);
if (process.argv[2] === 'api') console.log(JSON.stringify(${JSON.stringify({
  id: 21, path: '.github/workflows/tests.yml', head_sha: sourceSha, head_branch: 'hotfix/fixture',
  event: 'push', head_repository: { full_name: repository }, status: 'completed', conclusion: 'success',
})}));
else if (process.argv[2] === 'run' && process.argv[3] === 'download') writeFileSync(join(process.argv.at(-1), 'ci-summary.json'), JSON.stringify(${JSON.stringify({
  schemaVersion: 1, runId: '21', sourceSha, failures: [], lanes: [
    { id: 'ci_plan', result: 'success', outputs: Object.fromEntries(classifiers.map((id) => [`run_${id}`, 'false'])) },
    { id: 'trusted_ref_guard', result: 'success' },
    { id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_sha: sourceSha, source_profile: 'stable', source_policy: 'production' } },
  ],
})}));
else process.exit(91);
`, { mode: 0o755 });
  }
  const ids = (admitted) => planGraph(admitted).map(({ id }) => id);
  async function hosted(sourceSha, publishUiWeb) {
    const run = (script, ...args) => JSON.parse(execFileSync(process.execPath, [
      join(repoRoot, 'scripts/pipeline/release', script + '.mjs'), ...args,
    ], { cwd: root, encoding: 'utf8' }));
    const changes = run('compute-changed-components', '--base', 'server-v1.2.3', '--head', sourceSha);
    const versioned = run('compute-versioned-component-changes', '--environment', 'production', '--head', sourceSha);
    const bump = run('resolve-bump-plan', '--environment', 'production', '--bump-preset', 'none',
      '--require-materialized', '--deploy-targets', 'server,ui', '--publish-ui-web', String(publishUiWeb),
      ...['ui', 'cli', 'stack', 'server', 'website', 'shared']
        .flatMap((key) => [`--changed-${key}`, changes[`changed_${key}`]]),
      ...['app', 'cli', 'stack', 'server'].flatMap((key) => [`--versioned-${key}-changed`, versioned[`changed_${key}`]]));
    const { reuseVersion } = run('resolve-ui-web-candidate', '--environment', 'production',
      '--web-selected', String(bump.publish_ui_web), '--source-sha', sourceSha);
    const request = hostedReleaseRequestFromEnvironment({
      GITHUB_REPOSITORY: repository, ENVIRONMENT: 'production', CONTROL_SHA: changed,
      CI_RUN_ID: '21', OPERATION_ID: operationId, SOURCE_VALIDATION_SHA: sourceSha, SOURCE_CONTRACTS_RESULT: 'success',
      PLAN: JSON.stringify({ validation_profile: 'hotfix', source_sha: sourceSha,
        publish_server_runtime_needed: String(bump.publish_server_runtime),
        publish_ui_web_needed: String(bump.publish_ui_web), reuse_ui_web_version: reuseVersion }),
    });
    return await admitRelease({ ...request, entry: 'hosted', legacyTail: false, repoRoot: root });
  }

  await t.test('refuses approved deploys before running any graph node', async () => {
    const packet = join(dir, 'approved.json');
    await writeFile(packet, JSON.stringify(request(changed, true).approvedIntent));
    const darwin = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"darwin"})';
    const result = spawnSync(process.execPath, ['--import', darwin, 'scripts/pipeline/run.mjs',
      'release', '--run', 'local', '--approved-intent', packet, '--ci-run-id', '21', '--dry-run',
    ], { cwd: repoRoot, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Local production cannot execute deploy targets: server, ui/u);
  });

  await t.test('unchanged server and web leave existing immutable tags alone', async () => {
    await serveCi(unchanged);
    const local = await admitRelease(request(unchanged, false));
    assert.deepEqual(ids(local), ids(await hosted(unchanged, false)));
    assert.deepEqual(ids(local), []);
  });

  await t.test('F1 consumes the changed hotfix grant and reuses an existing exact-source web candidate', async () => {
    await serveCi(changed);
    const local = await admitRelease(request(changed, true));
    const hostedIds = ids(await hosted(changed, true));
    assert.deepEqual(ids(local), hostedIds);
    for (const product of ['server', 'ui-web']) assert.ok(ids(local).includes(`${product}:publish`));

    const operated = new Set();
    function finish(node, env) {
      assert.ok(!operated.has(node.id), node.id);
      for (const dep of node.deps) assert.ok(operated.has(dep), `${dep} must precede ${node.id}`);
      if (node.build) assert.deepEqual(env, { PATH: '/fixture' });
      operated.add(node.id);
      return { version: '1.2.4' };
    }
    const status = await runRelease({
      mode: 'local', platform: 'darwin', operationDir: join(dir, 'f1'),
      env: { PATH: '/fixture', MINISIGN_SECRET_KEY: 'secret', SENTRY_AUTH_TOKEN: 'secret' },
      admit: () => admitRelease(request(changed, true)),
      execute: async (node, { env }) => {
        if (node.id === 'server:sign-darwin') assert.equal(node.placement, 'darwin');
        return finish(node, env);
      },
      dispatch: async (group) => Object.fromEntries(group.map((node) => [node.id, finish(node)])),
    });
    assert.deepEqual([...operated].sort(), hostedIds.sort());
    for (const product of ['server', 'ui-web']) {
      assert.equal(status.surfaces.find(({ id }) => id === `${product}:promote`).result, 'success');
    }
    git('tag', 'ui-web-v1.2.4', changed);
    const reused = await admitRelease(request(changed, true));
    assert.deepEqual(ids(reused), ids(await hosted(changed, true)));
    assert.ok(ids(reused).includes('ui-web:verify'));
    assert.ok(!ids(reused).includes('ui-web:publish'));
  });
});

test('the hosted coordinator carries the plan facts and historical resume inputs into one request', () => {
  const request = hostedReleaseRequestFromEnvironment({
    GITHUB_REPOSITORY: 'happier-dev/happier', ENVIRONMENT: 'production', CONTROL_SHA: 'b'.repeat(40),
    CI_RUN_ID: '21', OPERATION_ID: 'rel_hosted_fixture', RESUME_RUN_ID: '20',
    SOURCE_VALIDATION_SHA: 'a'.repeat(40), SOURCE_CONTRACTS_RESULT: 'success',
    PLAN: JSON.stringify({
      validation_profile: 'hotfix', source_sha: 'a'.repeat(40), source_branch: 'dev',
      resume_cli_version: '1.2.3', resume_stack_version: '2.3.4', resume_server_version: '3.4.5',
      reuse_ui_web_version: '4.5.6', resume_cli_rolling_complete: 'true', resume_server_rolling_complete: 'true',
      resume_npm_publish_cli_requested: 'true', resume_npm_publish_server_requested: 'true',
      resume_npm_complete: 'true', release_notes_github_markdown: 'Approved notes.',
      risk_cli_upgrade: 'true', risk_session_continuity: 'true', risk_relay_upgrade: 'true',
    }),
  });
  assert.equal(request.profile, 'hotfix');
  assert.equal(request.releaseMessage, 'Approved notes.');
  assert.equal(request.sourceValidation.validatedSourceSha, request.sourceSha);
  for (const risk of ['cliUpgrade', 'sessionContinuity', 'relayUpgrade']) assert.equal(request.risks[risk], true);
  assert.deepEqual(request.resumeVersions, { cli: '1.2.3', stack: '2.3.4', server: '3.4.5', 'ui-web': '4.5.6' });
  assert.deepEqual(request.resumeNpmProducts, ['cli', 'server']);
  const ids = planGraph(request).map(({ id }) => id);
  assert.ok(ids.includes('ui-web:promote'));
  assert.ok(ids.includes('stack:promote'));
  assert.ok(!ids.includes('ui-web:publish'));
  assert.ok(!ids.includes('cli:promote'));
  assert.ok(!ids.includes('server:promote'));
  assert.ok(!ids.includes('npm:publish'));
});
