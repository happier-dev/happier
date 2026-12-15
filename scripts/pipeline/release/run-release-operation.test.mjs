import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate } from '../../release/releaseConditionsTestkit.mjs';
import { admitRelease } from './admit-release.mjs';
import { planGraph, RELEASE_NODES, resolveReleaseGraphProducts } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';
import { resolveReleaseResume } from './resolve-release-resume.mjs';
import { admitHostedNodes, hostedReleaseRequestFromEnvironment, projectHostedReleaseNodeInputs, projectHostedReleaseStatus, runHostedNodes } from './run-release-operation.mjs';
import { DEFAULT_RELEASE_CI_LANES } from './verify-existing-ci.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

async function nodeRequestFromWorkflow(workflow, inputs, repository, directory) {
  const ingress = workflow.jobs.admit_release_node.steps.find(({ id }) => id === 'admit').run;
  const encodeNodeRequest = ingress.slice(0, ingress.indexOf('\nnode scripts/pipeline/run.mjs'));
  execFileSync('bash', ['-ec', encodeNodeRequest], { env: {
    ...process.env, RUNNER_TEMP: directory, GITHUB_REPOSITORY: repository, INPUTS: JSON.stringify(inputs),
  } });
  return JSON.parse(await readFile(join(directory, 'node-request.json'), 'utf8'));
}

test('the scheduled dev request with empty deploy targets still selects CLI and server Docker images', () => {
  const request = hostedReleaseRequestFromEnvironment({
    ENVIRONMENT: 'dev',
    PLAN: JSON.stringify({ deploy_targets: '', publish_server_runtime_needed: 'true' }),
  });
  const graph = planGraph(request);
  assert.deepEqual(graph.find(({ id }) => id === 'docker:publish').products, ['server', 'cli']);
  assert.ok(graph.some(({ id }) => id === 'cli:promote'));
});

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
  await sourceFile('apps/server/package.json', '{"version":"1.2.4"}');
  await sourceFile('packages/relay-server/package.json', '{"version":"1.2.4"}');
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
  const nodeRequest = (inputs) => nodeRequestFromWorkflow(workflow, inputs, repository, dir);
  const output = join(dir, 'admitted-node.json');
  const assertWaived = (value) => assert.deepEqual(value, { status: 'WAIVED', reason });
  const hostedRequest = {
    ...request, entry: 'hosted', legacyTail: true, sourceChecksWaived: true, overrideReason: reason,
    sourceValidation: { validatedSourceSha: sha, sourceContractsResult: 'success', gates: {} },
  };
  for (const [target, product] of [['server', 'server'], ['ui', 'ui-web']]) {
    await t.test(target, async () => {
      const operationDir = join(dir, target);
      const version = '1.2.4';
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
    await assert.rejects(admitRelease({ ...localRequest('server_runner'), resumeNodeIds: ['cli:validate'] }),
      /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admitRelease(localRequest('server_runner,cli')), /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admitRelease(localRequest('server_runner', { waiveCi: false })), /canonical CI run ID/);
    await assert.rejects(admitRelease(localRequest('server_runner', { overrideReason: '' })), /override_reason is required/);
    // Hosted source validation runs the release contract suite for a waived candidate; local admission has no such evidence.
    await assert.rejects(admitRelease(localRequest('server_runner')), /exact-source release contract evidence is required/);
    await assert.rejects(admitRelease(localRequest('ui')), /exact-source release contract evidence is required/);

    const project = (id) => projectHostedReleaseNodeInputs([RELEASE_NODES.find((node) => node.id === id)], {
      ...request, ciWaiver: { status: 'WAIVED', reason }, versions: { server: '1.2.4', cli: '1.2.3' },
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

test('hosted node ingress admits exact source and supplies the placement contract', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'admitted-node-npm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-b', 'dev');
  for (const app of ['cli', 'ui']) {
    await mkdir(join(root, 'apps', app), { recursive: true });
    await writeFile(join(root, 'apps', app, 'package.json'), '{"version":"1.2.3"}');
    git('add', `apps/${app}/package.json`);
  }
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
  id: 21, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev',
  event: 'push', head_repository: { full_name: repository }, status: 'completed', conclusion: 'success',
})}));
else writeFileSync(join(process.argv.at(-1), 'ci-summary.json'), JSON.stringify(${JSON.stringify({
  schemaVersion: 1, runId: '21', sourceSha: sha, failures: [], lanes: [
    ...DEFAULT_RELEASE_CI_LANES.map((id) => ({
      id, result: 'success',
      ...(id === 'ci_plan' && { outputs: Object.fromEntries(classifiers.map((key) => [`run_${key}`, 'false'])) }),
    })),
    { id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_sha: sha, source_profile: 'stable', source_policy: 'production' } },
  ],
})}));
`, { mode: 0o755 });
  const githubOutput = join(root, 'outputs');
  const originalEnv = process.env;
  process.env = { ...originalEnv, PATH: `${root}:${originalEnv.PATH}`, GITHUB_OUTPUT: githubOutput, GH_TOKEN: 'fixture' };
  t.mock.method(globalThis, 'fetch', () => assert.fail('node ingress must leave published-candidate reads to npm admission'));
  t.after(() => { process.env = originalEnv; });
  const output = join(root, 'admitted-node.json');
  const readOutputs = async () => Object.fromEntries((await readFile(githubOutput, 'utf8')).trim().split('\n').map((line) => line.split('=')));
  await t.test('npm leaves immutable candidate admission to its pack workflow', async () => {
    await admitHostedNodes({
      repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_npm_fixture', placement: 'npm-oidc', nodes: 'npm:publish',
      context: { version: '1.2.3', deps: { 'shared:windows-launcher': 23 } },
    }, { repoRoot: root, output });
    const outputs = await readOutputs();
    assert.equal(outputs.version, '1.2.3');
    assert.equal(outputs.tag, 'latest');
    assert.equal(outputs.promotion_source_ref, sha);
    assert.equal(outputs.launcher_run, '23');
  });

  const workflow = parse(await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  async function admitPlacement(inputs) {
    await writeFile(githubOutput, '');
    const request = await nodeRequestFromWorkflow(workflow, inputs, repository, root);
    await admitHostedNodes(request, { repoRoot: root, output });
    const steps = { admit: { outputs: await readOutputs() } };
    const outputs = Object.fromEntries(Object.entries(workflow.jobs.admit_release_node.outputs)
      .map(([key, expression]) => [key, evaluate(expression, inputs, {}, {}, steps) ?? '']));
    return { admit_release_node: { outputs } };
  }
  await t.test('Docker dispatch and ingress carry only the selected binary version', async () => {
    const admitted = {
      repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_docker_fixture', versions: { cli: '1.2.3', server: '1.2.4' },
      bumpPlan: { publish_cli_binaries: true, publish_docker_dev_box: true },
    };
    const node = planGraph(admitted).find(({ id }) => id === 'docker:publish');
    const inputs = projectHostedReleaseNodeInputs([node], admitted, () => undefined);
    await admitPlacement(inputs);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')).versions, { cli: '1.2.3' });
  });
  await t.test('only a Darwin desktop finalizer enables Xcode, Rust targets and Bun', async () => {
    const job = workflow.jobs.release_node_darwin;
    for (const [id, enabled] of [['desktop:finalize-darwin-aarch64', true], ['cli:sign-darwin', false]]) {
      const inputs = projectHostedReleaseNodeInputs([RELEASE_NODES.find((node) => node.id === id)], {
        environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha, ciRunId: '21',
        operationId: 'rel_placement_fixture', versions: { desktop: '1.2.3', cli: '1.2.3' },
      }, () => undefined);
      const needs = await admitPlacement(inputs);
      assert.equal(evaluate(job.if, inputs, needs), true);
      for (const action of ['.github/actions/setup-xcode', 'dtolnay/rust-toolchain', 'oven-sh/setup-bun']) {
        const step = job.steps.find(({ uses }) => uses?.includes(action));
        assert.equal(Boolean(evaluate(step.if, inputs, needs)), enabled, `${id} / ${action}`);
      }
    }
  });
  for (const [environment, profile, uiExpoAction, installs] of [
    ['production', 'stable', 'native_submit', ['mobile:submit-android', 'mobile:submit-ios']],
    ['dev', 'integrated', 'full', ['mobile:publish-ota']],
  ]) await t.test(`${environment} ${uiExpoAction} dispatches keep APK signing available and mobile installs secret-free`, async () => {
    const dispatched = [];
    const version = '1.2.3';
    await runRelease({
      mode: 'hosted', platform: 'linux', operationDir: join(root, environment),
      admit: async () => ({
        repository, environment, profile, sourceSha: sha, controlSha: sha, ciRunId: '21',
        operationId: 'rel_placement_fixture', deployTargets: ['ui'], uiExpoAction,
        desktopMode: 'none', legacyTail: true, versions: { mobile: version },
      }),
      async dispatch(nodes, { admitted, out }) {
        dispatched.push(projectHostedReleaseNodeInputs(nodes, admitted, out));
        return Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha: sha, version }]));
      },
    });

    const job = workflow.jobs.release_node_linux_release_shared;
    const runner = job.steps.find(({ name }) => name === 'Run admitted placement nodes');
    const secrets = { MINISIGN_SECRET_KEY: 'test-key', MINISIGN_PASSPHRASE: 'test-password', SENTRY_AUTH_TOKEN: 'test-sentry' };
    const sharedNodes = new Set();
    const observed = [];
    for (const inputs of dispatched) {
      const ids = JSON.parse(inputs.nodes).ids.split(',');
      const needs = await admitPlacement(inputs);
      const runsSharedJob = evaluate(job.if, inputs, needs);
      const env = { ...job.env, ...runner.env };
      const credentials = Object.fromEntries(Object.keys(secrets).map((key) => [
        key, runsSharedJob && env[key] ? evaluate(env[key], inputs, needs, {}, {}, {}, {}, secrets) : '',
      ]));
      observed.push({ ids, credentials });
      if (runsSharedJob) for (const id of ids) sharedNodes.add(id);
    }
    for (const id of ['mobile:publish-apk', ...installs]) assert.ok(sharedNodes.has(id), `missing shared Linux dispatch for ${id}`);
    for (const { ids, credentials } of observed) {
      const group = ids.join(', ');
      if (ids.includes('mobile:publish-apk')) {
        assert.equal(credentials.MINISIGN_SECRET_KEY, secrets.MINISIGN_SECRET_KEY, group);
        assert.equal(credentials.MINISIGN_PASSPHRASE, secrets.MINISIGN_PASSPHRASE, group);
      }
      if (ids.some((id) => installs.includes(id) || id === 'mobile:dev-ios')) {
        assert.deepEqual(credentials, { MINISIGN_SECRET_KEY: '', MINISIGN_PASSPHRASE: '', SENTRY_AUTH_TOKEN: '' }, group);
      }
      if (ids.includes('release-notes:publish')) assert.deepEqual(credentials, secrets, group);
    }
  });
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
  assert.deepEqual(notesConsumers, ['cli:publish', 'cli:promote', 'stack:publish', 'stack:promote', 'server:publish', 'server:promote', 'ui-web:publish', 'ui-web:promote',
    'mobile:publish-ota', 'mobile:publish-apk', 'desktop:publish', 'desktop:promote']);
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
    'packages/relay-server/package.json': packageVersion('1.2.3'),
    'scripts/pipeline/tauri/build-updater-artifacts.mjs': 'console.error("fixture desktop build reached"); process.exit(31);',
  });
  git('tag', 'ui-web-v1.2.3');
  git('tag', 'server-v1.2.3');
  git('branch', '-m', 'dev');
  git('branch', 'main');
  git('branch', 'deploy/production/server');
  git('remote', 'add', 'origin', root);
  const unchanged = await commit({ 'README.md': 'hotfix for another component' });
  const changed = await commit({
    'apps/ui/package.json': packageVersion('1.2.4'),
    'apps/server/package.json': packageVersion('1.2.4'),
    'packages/relay-server/package.json': packageVersion('1.2.4'),
    'scripts/pipeline/expo/ota-update.mjs': 'console.log("fixture OTA preparation");',
    'apps/docs/fixture.md': 'Changed docs',
    'apps/website/fixture.md': 'Changed website',
  });
  git('branch', 'hotfix/fixture');
  for (const target of ['docs', 'website']) git('branch', `deploy/production/${target}`, unchanged);

  const repository = 'happier-dev/happier';
  const classifiers = ['ui', 'server', 'cli', 'stack', 'ui_e2e', 'server_db_contract', 'release_contracts',
    'installers_smoke', 'binary_smoke', 'cli_daemon_e2e', 'e2e_core', 'typecheck'];
  const operationId = 'rel_hotfix_selection';
  function request(sourceSha, publishUiWeb, deployTargets = 'server_runner,ui') {
    const makePacket = (inputs) => ({
      kind: 'happier.release-dispatch-plan.v3', schemaVersion: 3,
      sourceBranch: 'dev', productionPromotionMode: 'fast-forward', authorizedPromotionSourceSha: sourceSha,
      effectiveDeployTargets: inputs.deploy_targets.split(','), uiExpoAction: inputs.ui_expo_action, desktopMode: inputs.desktop_mode,
      validationProfile: 'hotfix', hotfixBaseRef: inputs.hotfix_base_ref, operationId: inputs.hmaint_operation_id,
      releaseNotesId: inputs.release_notes_id, approvals: { qualifiedV4Activation: false },
      overrides: { waiveCi: false, includeValidationSuiteIds: [], waiveValidationSuiteIds: [], reason: '' },
      hostedDispatch: { workflow: 'release.yml', ref: 'dev', repository, inputs },
    });
    const approvedIntent = makePacket({
      environment: 'production', validation_profile: 'hotfix', confirm: 'release dev to main',
      deploy_targets: deployTargets, authorized_promotion_source_sha: sourceSha, workflow_control_sha: changed,
      hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1', release_notes_id: 'fixture',
      hotfix_base_ref: 'server-v1.2.3', hotfix_publish_ui_web: String(publishUiWeb),
      dry_run: 'false', force_deploy: 'false', ui_expo_action: 'none', desktop_mode: 'none', waive_ci: 'false',
      include_validation_suites: '', waive_validation_suites: '', override_reason: '',
    });
    const dispatchPlan = structuredClone(approvedIntent);
    dispatchPlan.hostedDispatch.inputs.ci_run_id = '21';
    return { repository, environment: 'production', profile: 'hotfix', sourceSha, controlSha: changed,
      repoRoot: root, operationId, entry: 'local', ciRunId: '21', approvedIntent, dispatchPlan,
      packet: (overrides) => makePacket({ ...approvedIntent.hostedDispatch.inputs, ...overrides }) };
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
  async function hosted(sourceSha, publishUiWeb, deployTargets = 'server_runner,ui') {
    const run = (script, ...args) => JSON.parse(execFileSync(process.execPath, [
      join(repoRoot, 'scripts/pipeline/release', script + '.mjs'), ...args,
    ], { cwd: root, encoding: 'utf8' }));
    const changes = run('compute-changed-components', '--base', 'server-v1.2.3', '--head', sourceSha);
    const versioned = run('compute-versioned-component-changes', '--environment', 'production', '--head', sourceSha);
    const bump = run('resolve-bump-plan', '--environment', 'production', '--bump-preset', 'none',
      '--require-materialized', '--deploy-targets', deployTargets, '--publish-ui-web', String(publishUiWeb),
      ...['ui', 'cli', 'stack', 'server', 'website', 'shared']
        .flatMap((key) => [`--changed-${key}`, changes[`changed_${key}`]]),
      ...['app', 'cli', 'stack', 'server'].flatMap((key) => [`--versioned-${key}-changed`, versioned[`changed_${key}`]]));
    const deploy = run('compute-deploy-plan', '--deploy-environment', 'production', '--source-ref', sourceSha,
      '--force-deploy', 'false', '--deploy-server', 'true', '--deploy-ui', 'true', '--deploy-website', 'false', '--deploy-docs', 'false');
    const { reuseVersion } = run('resolve-ui-web-candidate', '--environment', 'production',
      '--web-selected', String(bump.publish_ui_web), '--source-sha', sourceSha);
    const request = hostedReleaseRequestFromEnvironment({
      GITHUB_REPOSITORY: repository, ENVIRONMENT: 'production', CONTROL_SHA: changed,
      CI_RUN_ID: '21', OPERATION_ID: operationId, SOURCE_VALIDATION_SHA: sourceSha, SOURCE_CONTRACTS_RESULT: 'success',
      PLAN: JSON.stringify({ validation_profile: 'hotfix', source_sha: sourceSha,
        deploy_targets: deployTargets, deploy_server_needed: String(deploy.deploy_server.needed),
        publish_docker_relay: String(bump.publish_docker_relay),
        publish_server_runtime_needed: String(bump.publish_server_runtime), npm_publish_server_needed: String(bump.publish_server),
        publish_ui_web_needed: String(bump.publish_ui_web), reuse_ui_web_version: reuseVersion }),
    });
    return await admitRelease({ ...request, entry: 'hosted', legacyTail: false, repoRoot: root });
  }

  async function localCli(args, grant) {
    const packet = join(dir, 'approved.json');
    if (grant) await writeFile(packet, JSON.stringify(grant));
    const darwin = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"darwin"})';
    return spawnSync(process.execPath, ['--import', darwin, 'scripts/pipeline/run.mjs', 'release', '--run', 'local',
      '--ci-run-id', '21', '--dry-run', ...(grant ? ['--approved-intent', packet] : []), ...args,
    ], { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, HOME: dir, HAPPIER_PIPELINE_REPO_ROOT: root, GITHUB_ACTIONS: '', POSTHOG_API_KEY: '', SENTRY_DSN: '' } });
  }

  await writeFile(join(dir, 'corepack'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await writeFile(join(dir, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
  for (const [name, ui_expo_action, desktop_mode] of [['OTA', 'ota', 'none'], ['desktop', 'none', 'build_and_publish']]) {
    await t.test(`admits an approved production ${name}-only packet through the local CLI`, async () => {
      await serveCi(changed);
      const id = `rel_hotfix_${name.toLowerCase()}_only`;
      const grant = request(changed, false, 'ui').packet({ ui_expo_action, desktop_mode, hmaint_operation_id: id });
      const result = await localCli([], grant);
      assert.match(result.stdout, new RegExp(`\\[release\\] ${id} control=${changed} source=${changed} status=`, 'u'), result.stderr);
      const status = JSON.parse(await readFile(join(dir, '.happier', 'release-operations', id, 'release-status.json'), 'utf8'));
      if (name === 'OTA') {
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(status.surfaces.map(({ id, result }) => [id, result]), [['mobile:prepare-ota', 'success']]);
      } else {
        // Stop at the build boundary, after admission, without running a Mac toolchain.
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /fixture desktop build reached/u);
        assert.ok(status.surfaces.length > 0 && status.surfaces.every(({ id }) => id.startsWith('desktop:build-')));
      }
    });
  }

  await t.test('local dev validates the public target list and selects web from ui', async () => {
    const invalid = await localCli(['--channel', 'dev', '--source-sha', changed, '--deploy-targets', 'ui_web']);
    assert.match(invalid.stderr, /unsupported target 'ui_web'/u);
    const { products } = resolveReleaseGraphProducts({ environment: 'dev', deployTargets: ['cli', 'ui'] });
    assert.equal(products['ui-web'], true);
    const ota = planGraph({ environment: 'dev', deployTargets: ['ui'], uiExpoAction: 'ota', desktopMode: 'none' });
    assert.deepEqual(ota.map(({ id }) => id), ['mobile:prepare-ota', 'mobile:publish-ota']);
    const web = planGraph({ environment: 'dev', deployTargets: ['ui'], uiExpoAction: 'none', desktopMode: 'none' });
    assert.ok(web.some(({ id }) => id === 'ui-web:promote'));
    assert.ok(web.every(({ id }) => id.startsWith('ui-web:')));
  });

  await t.test('approved packets select the requested production deploy chains', async () => {
    await serveCi(changed);
    for (const targets of ['docs', 'website', 'docs,website', 'server', 'server,ui']) {
      const requested = targets.split(',');
      const input = request(changed, requested.includes('ui'), targets);
      if (requested.every((target) => ['docs', 'website'].includes(target))) {
        const result = await localCli([], input.approvedIntent);
        assert.equal(result.status, 0, result.stderr);
      }
      const admitted = await admitRelease(input);
      const expected = requested.flatMap((target) => {
        if (target === 'server') return ['docker:hosted-server', 'deploy:ref-server', 'deploy:server', 'deploy:verify-server'];
        if (target === 'ui') return ['docker:hosted-ui', 'deploy:ref-ui', 'deploy:ui'];
        return [`deploy:${target}`];
      });
      assert.deepEqual(ids(admitted).filter((id) => id.startsWith('deploy:') || id.startsWith('docker:hosted-')).sort(), expected.sort(), targets);
    }
  });

  await t.test('unchanged server and web leave existing immutable tags alone', async () => {
    await serveCi(unchanged);
    const local = await admitRelease(request(unchanged, false, 'ui'));
    assert.deepEqual(ids(local), ids(await hosted(unchanged, false, 'ui')));
    assert.deepEqual(ids(local), []);
  });

  await t.test('F1 consumes the changed runner-only hotfix grant through the same server graph as hosted', async () => {
    await serveCi(changed);
    const local = await admitRelease(request(changed, false));
    const hostedIds = ids(await hosted(changed, false));
    assert.deepEqual(ids(local), hostedIds);
    assert.ok(ids(local).includes('server:publish'));
    assert.ok(!hostedIds.some((id) => id.startsWith('deploy:')));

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
      admit: () => admitRelease(request(changed, false)),
      execute: async (node, { env }) => {
        if (node.id === 'server:sign-darwin') assert.equal(node.placement, 'darwin');
        return finish(node, env);
      },
      dispatch: async (group) => Object.fromEntries(group.map((node) => [node.id, finish(node)])),
    });
    assert.deepEqual([...operated].sort(), hostedIds.sort());
    assert.equal(status.surfaces.find(({ id }) => id === 'server:promote').result, 'success');
  });
  await t.test('hosted web reuses an existing exact-source candidate', async () => {
    assert.ok(ids(await hosted(changed, true)).includes('ui-web:publish'));
    git('tag', 'ui-web-v1.2.4', changed);
    const reused = await hosted(changed, true);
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

test('production OTA-only requests schedule the same release-notes assets as web releases', () => {
  const plan = {
    source_sha: 'a'.repeat(40), validation_profile: 'hotfix', deploy_ui_requested: 'true',
    deploy_ui_expo_action: 'ota', deploy_ui_desktop_mode: 'none', publish_ui_web_needed: 'false',
  };
  const request = hostedReleaseRequestFromEnvironment({
    PLAN: JSON.stringify(plan), ENVIRONMENT: 'production', RELEASE_NOTES_ID: 'release-123',
  });
  const graph = planGraph(request);
  assert.ok(graph.find(({ id }) => id === 'mobile:publish-ota').deps.includes('release-notes:publish'));
  assert.ok(graph.find(({ id }) => id === 'release-notes:publish').deps.includes('release-notes:build'));
  assert.ok(!graph.some(({ id }) => id.startsWith('ui-web:')));
});

test('failed APK and desktop phases stay visible when the terminal publication cannot run', () => {
  const surfaces = ['desktop:build-linux-x86_64', 'mobile:build-apk'].flatMap((id) => [
    { id, result: 'failed', required: !id.startsWith('desktop:'), identity: {} },
  ]).concat([
    { id: 'desktop:promote', result: 'pending', required: false, identity: {} },
    { id: 'mobile:publish-apk', result: 'pending', required: true, identity: {} },
  ]);
  const { fields } = projectHostedReleaseStatus({ surfaces }, 'failure');
  assert.equal(fields.desktop_result, 'failed');
  assert.equal(fields.apk_result, 'failed');
});
