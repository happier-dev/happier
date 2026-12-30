import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { resolveReleaseValidationPlan } from '../pipeline/release-validation/resolve-validation-plan.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { projectHostedReleaseNodeInputs } from '../pipeline/release/run-release-operation.mjs';
import { renderHostedReleaseSummary } from '../pipeline/release/summarize-release-status.mjs';
import { runRelease } from '../pipeline/release/release-runner.mjs';
import { canBuildBeforeSourceValidation, RELEASE_NODES } from '../pipeline/release/release-graph.mjs';

const workflows = new URL('../../.github/workflows/', import.meta.url);
const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('release history jobs omit historical blobs while retaining full trusted history', () => {
  const { jobs } = workflow('release');
  for (const id of ['hotfix_analysis', 'coordinator', 'admit_release_node', 'release_node_docker']) {
    const { with: checkout } = jobs[id].steps.find(({ uses }) => uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.filter, 'blob:none', id);
    assert.equal(checkout['fetch-depth'], 0, id);
    assert.equal(checkout['persist-credentials'], false, id);
    assert.equal(checkout.ref, '${{ job.workflow_sha }}', id);
  }
});

test('desktop release and manual builds install Cargo dependencies without writing Actions caches', () => {
  for (const [name, jobs] of [
    ['release', [workflow('release').jobs.release_node_linux_untrusted]],
    ['build-tauri', Object.values(workflow('build-tauri').jobs)],
  ]) {
    const cargoCaches = jobs.flatMap((job) => job.steps ?? []).filter(({ uses, with: inputs }) =>
      /^actions\/cache(?:@|\/save@)/u.test(uses ?? '') && /\/\.cargo\/|src-tauri\/target/u.test(inputs?.path ?? ''));
    assert.deepEqual(cargoCaches, [], name);
  }
});

test('F2 hosted placements dispatch independently and rolling readback stays in the read-only coordinator', () => {
  const release = workflow('release');
  assert.ok(release.on.workflow_dispatch.inputs.nodes);
  const group = (ids) => evaluate(release.concurrency.group, {
    hmaint_operation_id: 'rel_fixture', placement: 'linux-untrusted', nodes: JSON.stringify({ ids }),
  }, {});
  assert.notEqual(group('server:build'), group('ui-web:build'));
  assert.equal(group('server:build'), group('server:build'));
  const coordinatorNodes = RELEASE_NODES.filter((node) => node.placement === 'coordinator');
  assert.deepEqual(coordinatorNodes.map(({ id, trusted }) => [id, trusted]), [['terminal:verify', false]]);
  assert.deepEqual(release.jobs.coordinator.permissions, { contents: 'read', actions: 'read', checks: 'read' });
  assert.equal(release.jobs.coordinator.steps.find(({ id }) => id === 'run').env.GH_TOKEN, '${{ github.token }}');
  assert.ok(!release.jobs.coordinator.steps.some(({ name }) => name?.includes('Restore Yarn')));
  for (const placement of new Set(RELEASE_NODES.filter((node) => !node.workflow && node.placement !== 'coordinator').map((node) => node.placement))) {
    const jobs = Object.entries(release.jobs)
      .filter(([id, job]) => id.startsWith('release_node_') && evaluate(job.if, {
        nodes: '{"ids":"fixture"}', placement,
      }, {}))
      .map(([, job]) => job);
    assert.equal(jobs.length, 1, placement);
    const [job] = jobs;
    const separate = evaluate(release.jobs.admit_release_node.if,
      { nodes: '{"ids":"fixture"}', placement }, {}, { event_name: 'workflow_dispatch' });
    const needsSeparateAdmission = job.environment !== 'release-shared' || Boolean(job.uses);
    assert.equal(Boolean(separate), needsSeparateAdmission, placement);
    if (needsSeparateAdmission) assert.deepEqual(job.needs, ['admit_release_node'], placement);
    else {
      assert.equal(job.needs, undefined, placement);
      const admit = job.steps.findIndex(step => step.id === 'admit');
      const actor = job.steps.findIndex(step => step.uses === './.github/actions/release-actor-guard');
      const run = job.steps.findIndex(step => step.run?.includes('--request'));
      assert.ok(actor >= 0 && actor < admit && admit < run, placement);
      assert.ok(!job.steps.some(step => step.with?.name === 'admitted-release-node'), placement);
      const request = job.steps[admit].run.match(/--out ("[^"]+")/u)?.[1];
      assert.ok(request && job.steps[run].run.includes(`--request ${request}`), placement);
    }
  }
  assert.equal(evaluate(release.jobs.admit_release_node.if,
    { nodes: '{"ids":"fixture"}', placement: 'unknown' }, {}, { event_name: 'workflow_dispatch' }), false);
  assert.ok(release.jobs.admit_release_node.steps.some((step) => step.uses?.endsWith('/release-actor-guard')));
  for (const [, output] of JSON.stringify(release.jobs).matchAll(/needs\.admit_release_node\.outputs\.(\w+)/gu)) {
    assert.ok(Object.hasOwn(release.jobs.admit_release_node.outputs, output), `undeclared release node output: ${output}`);
  }
});

test('each early hosted build placement executes on a separate read-only runner without release secrets', () => {
  const { jobs } = workflow('release');
  for (const node of RELEASE_NODES.filter(canBuildBeforeSourceValidation)) {
    const inputs = { placement: node.placement, nodes: JSON.stringify({ ids: node.id }) };
    const workers = Object.entries(jobs).filter(([id, job]) => id.startsWith('release_node_') && evaluate(job.if, inputs, {}));
    assert.equal(workers.length, 1, node.id);
    const [, job] = workers[0];
    assert.deepEqual(job.needs, ['admit_release_node'], node.id);
    assert.deepEqual(job.permissions, { actions: 'read', contents: 'read' }, node.id);
    assert.equal(job.environment, undefined, node.id);
    assert.doesNotMatch(JSON.stringify(job), /secrets\./u, node.id);
  }
});

test('hosted CLI, stack, and server binary placements have Bun before executing the release node', () => {
  const { jobs } = workflow('release');
  const builds = RELEASE_NODES.filter(({ id }) =>
    id.startsWith('cli:build-') || id === 'stack:build' || id === 'server:build');
  for (const placement of new Set(builds.map((node) => node.placement))) {
    const inputs = { placement, nodes: JSON.stringify({ ids: builds.filter((node) => node.placement === placement).map(({ id }) => id) }) };
    const job = Object.values(jobs).find((job) => job.if?.includes('inputs.placement') && evaluate(job.if, inputs, {}));
    const execution = job.steps.findIndex(({ run }) => run?.startsWith('node scripts/pipeline/run.mjs release-node --request '));
    assert.ok(execution > 0, placement);
    assert.ok(job.steps.slice(0, execution).some((step) =>
      step.uses?.startsWith('oven-sh/setup-bun@') && (!step.if || evaluate(step.if, inputs, {}))),
    `${placement} executes binary build nodes without Bun`);
  }
});

test('F2 the release trigger enters one coordinator and has no legacy channel scheduler', async () => {
  const { jobs, on } = parse(await readFile(new URL('release.yml', workflows), 'utf8'));
  assert.ok(on.schedule.length);
  assert.ok(on.workflow_dispatch);
  assert.deepEqual(Object.keys(jobs).filter((id) => !id.startsWith('release_node_')), [
    'hotfix_analysis', 'coordinator', 'admit_release_node',
  ]);
  assert.ok(jobs.coordinator.steps.some(({ run }) => run?.startsWith('node scripts/pipeline/run.mjs release --run hosted ')));
  for (const [id, job] of Object.entries(jobs)) {
    assert.ok(!JSON.stringify(job).includes('release-channel'), id);
    if (job.uses) assert.equal(job.uses, './.github/workflows/release-npm.yml', id);
  }
  const publicStatus = jobs.coordinator.steps.find(({ with: inputs }) => inputs?.path?.endsWith('/public/release-status.json'));
  const checkpoint = jobs.coordinator.steps.find(({ with: inputs }) => inputs?.path?.endsWith('/release-operation/release-status.json'));
  assert.ok(publicStatus.uses.startsWith('actions/upload-artifact@'));
  assert.ok(checkpoint.uses.startsWith('actions/upload-artifact@'));
  const name = (step, inputs, event) => step.with.name.replace(/\$\{\{.*?\}\}/gu,
    (expression) => evaluate(expression, inputs, {}, { event_name: event }));
  for (const [inputs, event, channel] of [
    [{ environment: 'production' }, 'workflow_dispatch', 'production'],
    [{ channel: 'dev' }, 'workflow_dispatch', 'dev'],
    [{}, 'schedule', 'dev'],
  ]) {
    assert.equal(name(publicStatus, inputs, event), channel === 'dev' ? 'happier-release-status-dev' : 'happier-release-status');
    assert.equal(name(checkpoint, inputs, event), `cli-release-operation-${channel}`);
    assert.equal(Boolean(evaluate(publicStatus.if, inputs, {}, { event_name: event })), true);
  }
  const sourceLeaf = workflow('release-source-validation');
  assert.deepEqual(Object.keys(sourceLeaf.on), ['workflow_dispatch']);
  for (const [id, job] of Object.entries(sourceLeaf.jobs)) {
    assert.equal(Boolean(evaluate(job.if, {
      run_contracts: true, run_mysql: true, run_platform: true, run_trust_roots: true,
    }, {}, { actor: 'happier-release-bot[bot]' })), true, id);
    assert.equal(Boolean(evaluate(job.if, {}, {}, { actor: 'happier-release-bot[bot]' })), false, id);
    assert.equal(Boolean(evaluate(job.if, {
      run_contracts: true, run_mysql: true, run_platform: true, run_trust_roots: true,
    }, {}, { actor: 'unauthorized' })), false, id);
    assert.ok(!job.needs, id);
  }
  for (const name of ['release-channel.yml', 'release-channel-plan.yml', 'release-graph.yml']) {
    await assert.rejects(readFile(new URL(name, workflows)), { code: 'ENOENT' });
  }
});

test('hotfix analysis runs on a read-only runner and the coordinator receives only a successful result', () => {
  const { jobs } = workflow('release');
  const analysis = Object.entries(jobs).filter(([, job]) => job.steps?.some(
    (step) => step.run?.includes('--analyze-hotfix')));
  assert.equal(analysis.length, 1);
  const [[id, job]] = analysis;
  assert.equal(job.environment, undefined);
  assert.deepEqual(job.permissions, { actions: 'read', contents: 'read' });
  assert.equal(JSON.stringify(job).includes('RELEASE_BOT_'), false);
  assert.deepEqual(jobs.coordinator.needs, [id]);
  const run = jobs.coordinator.steps.find((step) => step.id === 'run');
  const output = 'isolated analysis';
  const env = (result) => ({ [id]: { result, outputs: { analysis: output } } });
  for (const [inputs, event, result, analyzes, coordinates] of [
    [{ nodes: '', validation_profile: 'hotfix' }, 'workflow_dispatch', 'success', true, true],
    [{ nodes: '', validation_profile: 'stable' }, 'workflow_dispatch', 'skipped', false, true],
    [{ nodes: '' }, 'schedule', 'skipped', false, true],
    [{ nodes: '', validation_profile: 'hotfix' }, 'workflow_dispatch', 'failure', true, true],
    [{ nodes: 'server:build', validation_profile: 'hotfix' }, 'workflow_dispatch', 'skipped', false, false],
  ]) {
    assert.equal(Boolean(evaluate(job.if, inputs, env(result), { event_name: event })), analyzes);
    assert.equal(Boolean(evaluate(jobs.coordinator.if, inputs, env(result), { event_name: event })), coordinates);
    assert.equal(evaluate(run.env.HOTFIX_ANALYSIS, inputs, env(result)), result === 'success' ? output : '');
  }
  assert.ok(job.steps.some((step) => step.uses === './.github/actions/install-yarn-dependencies'
    && step.with['restore-only'] === 'true'));
  assert.ok(!jobs.coordinator.steps.some((step) => step.uses?.startsWith('actions/cache/restore@')));
  for (const key of [id, 'coordinator']) {
    const steps = jobs[key].steps;
    const pinned = steps.findIndex((step) => step.run?.includes('--check-control'));
    const execution = steps.findIndex((step) => step.run?.includes(key === id ? '--analyze-hotfix' : 'release --run hosted '));
    assert.ok(pinned >= 0 && pinned < execution);
    if (key === 'coordinator') {
      const guard = steps.findIndex((step) => step.uses?.endsWith('/release-actor-guard'));
      assert.ok(pinned < guard && guard < execution);
    }
  }
});

test('hosted dry runs skip the maintainer artifact upload even when a projection is present', () => {
  const upload = workflow('release').jobs.coordinator.steps.find(({ with: inputs }) => inputs?.path?.endsWith('/public/release-status.json'));
  assert.equal(Boolean(evaluate(upload.if, { dry_run: true }, {})), false);
  assert.equal(Boolean(evaluate(upload.if, { dry_run: false }, {})), true);
});

test('F2 the coordinator links every recorded hosted placement, including pending npm', () => {
  const buildUrl = 'https://github.com/happier-dev/happier/actions/runs/10';
  const npmUrl = 'https://github.com/happier-dev/happier/actions/runs/11';
  const summary = renderHostedReleaseSummary({ run: {}, surfaces: [
    { id: 'cli:build-darwin-arm64', result: 'success', identity: { hostedRun: { url: buildUrl } } },
    { id: 'cli:build-darwin-x64', result: 'success', identity: { hostedRun: { url: buildUrl } } },
    { id: 'npm:publish', result: 'pending', identity: { hostedRun: { id: 11, url: npmUrl }, products: ['cli'] } },
    { id: 'server:publish', result: 'success', identity: { version: '1.2.3' } },
    { id: 'server:validate', result: 'failed', identity: { version: '1.2.3' } },
  ] });
  const lines = summary.trim().split('\n');
  assert.equal(lines.filter((line) => line.includes(buildUrl)).length, 1);
  assert.ok(lines.some((line) => line.includes(buildUrl) && line.includes('cli:build-darwin-arm64') && line.includes('cli:build-darwin-x64')));
  assert.ok(lines.some((line) => line.includes(npmUrl) && line.includes('npm:publish') && line.includes('pending')));
});

test('stable terminal issue writes use the hosted issue-label identity after npm succeeds', () => {
  const identity = RELEASE_NODES.find(({ id }) => id === 'terminal:issues');
  const main = RELEASE_NODES.find(({ id }) => id === 'terminal:main');
  assert.ok(identity.deps.includes(main.id));
  assert.ok(main.deps.includes('npm:publish'));
  const jobs = Object.values(workflow('release').jobs);
  const writer = jobs.find((job) => job.if?.includes(`inputs.placement == '${identity.placement}'`));
  assert.equal(writer.permissions.issues, 'write');
  assert.equal(writer.permissions.contents, 'read');
  assert.equal(writer.environment, 'release-shared');
});

test('the release-shared placement can create refs and tags without exposing the App key', () => {
  const { steps } = workflow('release').jobs.release_node_linux_release_shared;
  const token = steps.find(({ id }) => id === 'app_token');
  const runner = steps.find((step) => step.env?.GH_TOKEN === '${{ steps.app_token.outputs.token }}');
  assert.equal(token.with.repositories, '${{ github.event.repository.name }}');
  // Every publisher here creates a ref or a tag on a source that can be older than the branch tip.
  assert.equal(token.with['permission-workflows'], 'write');
  const inputs = { placement: 'linux-release-shared', nodes: JSON.stringify({ ids: 'server:publish' }) };
  const secrets = { RELEASE_BOT_PRIVATE_KEY: 'secret-fixture' };
  const admitted = { admit: { outputs: { cross_repo_app: 'false' } } };
  assert.equal(evaluate(runner.env.RELEASE_BOT_PRIVATE_KEY, inputs, {}, {}, admitted, {}, {}, secrets), '');
});

test('a dispatched CLI verification records a false verdict when a selected suite has no evidence', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'release-candidate-verification-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  symlinkSync(fileURLToPath(new URL('../../', import.meta.url)), join(directory, '.release-control'), 'junction');
  const output = join(directory, 'output');
  const { run } = workflow('release-verify').jobs.product_results.steps.find(
    (step) => step.run?.includes('resolveReleaseValidationProductResults'));
  const risks = { cliUpgrade: true };
  const suitePlan = resolveReleaseValidationPlan({ profileId: 'integrated', hasCliCandidate: true, risks });
  const selectedSuites = Object.fromEntries(Object.entries(suitePlan)
    .filter(([name, value]) => name.startsWith('run_') && value === 'true').map(([name]) => [name, true]));
  assert.equal(selectedSuites.run_cli_update_continuity, true);
  const { run_cli_update_continuity: omittedEvidence, ...incomplete } = selectedSuites;
  assert.equal(omittedEvidence, true);
  const verify = (suiteResults) => spawnSync('bash', ['-e', '-c', run], {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: output, RUNNER_TEMP: directory,
      VERIFICATION_INPUTS: JSON.stringify({ channel: 'dev', validation_profile: 'integrated', risk_cli_upgrade: true }),
      CANDIDATE_RESULTS: '{"cli_verified":"true"}', SUITE_RESULTS: JSON.stringify(suiteResults) },
  });
  const failed = verify(incomplete);
  assert.equal(failed.status, 0, failed.stderr);
  const verdictFile = join(directory, 'release-validation-results.json');
  assert.equal(JSON.parse(readFileSync(verdictFile, 'utf8')).cli, false);
  rmSync(verdictFile);
  const passed = verify(selectedSuites);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(JSON.parse(readFileSync(verdictFile, 'utf8')).cli, true);
});

test('parallel CLI, desktop, APK and OTA chains keep their active release runner slots', async (t) => {
  const operationDir = mkdtempSync(join(tmpdir(), 'release-concurrency-'));
  t.after(() => rmSync(operationDir, { recursive: true, force: true }));
  const release = workflow('release');
  const sourceSha = 'a'.repeat(40);
  const admit = () => ({
    repository: 'happier-dev/happier', environment: 'dev', operationId: 'rel_concurrency_fixture',
    sourceSha, controlSha: 'b'.repeat(40), ciRunId: '42', deployTargets: ['cli', 'ui'],
    uiExpoAction: 'full', desktopMode: 'build_and_publish',
  });
  const held = new Map();
  const reserved = new Set(['cli:publish', 'desktop:publish', 'mobile:publish-apk', 'mobile:publish-ota']);
  const active = new Set();
  const otaDispatched = Promise.withResolvers();
  await runRelease({
    mode: 'hosted', operationDir, admit,
    async execute({ id }) {
      assert.equal(id, 'terminal:verify');
      return { sourceSha };
    },
    async dispatch(nodes, { admitted, out, onRun, detach }) {
      const fields = projectHostedReleaseNodeInputs(nodes, admitted, out);
      const group = evaluate(release.concurrency.group, fields, {});
      assert.ok(!active.has(group), `GitHub would supersede a pending run in ${group}`);
      const result = Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha }]));
      // Desktop waits on CLI verification, so hold both mobile publications across that chain.
      const id = nodes[0].id;
      if (id === 'mobile:build-apk') await otaDispatched.promise;
      if (id === 'mobile:publish-ota') otaDispatched.resolve();
      if (reserved.has(id)) {
        assert.match(group, /linux-release-shared/u);
        active.add(group);
        held.set(id, group);
        if (held.size === reserved.size) active.clear();
      }
      if (detach) {
        onRun({ id: 21, url: 'https://github.com/happier-dev/happier/actions/runs/21' });
        return null;
      }
      return result;
    },
  });
  assert.deepEqual(new Set(held.keys()), reserved);
  assert.equal(new Set(held.values()).size, reserved.size);
});

test('the shared worker restores Yarn downloads only for admitted nodes that install the app', () => {
  const { steps } = workflow('release').jobs.release_node_linux_release_shared;
  const restore = steps.find((step) => step.uses === './.github/actions/install-yarn-dependencies');
  assert.equal(restore?.with['restore-only'], 'true');
  for (const restores of ['true', 'false']) {
    assert.equal(evaluate(restore.if ?? '${{ true }}', {}, {}, {}, { admit: { outputs: { needs_yarn: 'true', restore_yarn: restores } } }),
      restores === 'true');
  }
});
