import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
  return { raw, parsed: parse(raw) };
}

test('release workflows scope shared signing/publishing secrets to release-shared environment', async () => {
  const checks = [
    ['release-npm.yml', 'publish-cli', 'release-shared'],
    ['release-npm.yml', 'publish-stack', 'release-shared'],
    ['release-npm.yml', 'publish-server-runner', 'release-shared'],
    ['promote-ui.yml', 'promote', 'release-shared'],
    ['release.yml', 'release_node_hosted_deploy', 'release-shared'],
    ['promote-website.yml', 'promote', 'release-shared'],
    ['promote-docs.yml', 'promote', 'release-shared'],
    ['promote-branch.yml', 'promote', 'release-shared'],
    ['build-tauri.yml', 'finalize', 'release-shared'],
    ['publish-github-release.yml', 'publish', 'release-shared'],
  ];

  for (const [file, job, expected] of checks) {
    const { parsed } = await loadWorkflow(file);
    const actual = parsed?.jobs?.[job]?.environment;
    assert.equal(actual, expected, `${file} job '${job}' should use environment '${expected}'`);
  }
});

test('Tauri release guard executes trusted workflow control bytes before using App credentials', async () => {
  const { parsed } = await loadWorkflow('build-tauri.yml');
  const guard = parsed?.jobs?.release_actor_guard;
  const build = parsed?.jobs?.build;
  const finalize = parsed?.jobs?.finalize;

  assert.equal(build?.environment, undefined, 'candidate build must not request release-shared secrets');
  assert.equal(finalize?.environment, 'release-shared', 'trusted finalization owns release-shared secrets');

  const checkoutSteps = guard?.steps?.filter((step) => step?.uses === 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1') ?? [];
  assert.equal(checkoutSteps.length, 1, 'release actor guard must have exactly one checkout');
  const checkout = checkoutSteps[0];
  assert.equal(checkout?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(checkout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(checkout?.with?.['persist-credentials'], false);

  const checkoutIndex = guard.steps.indexOf(checkout);
  const authorizationIndex = guard.steps.findIndex(
    (step) => step?.uses === './.github/actions/release-actor-guard'
  );
  assert.ok(checkoutIndex >= 0 && checkoutIndex < authorizationIndex, 'trusted checkout must precede authorization');
});

test('provider-secret jobs are isolated to providers-ci environment', async () => {
  const testsWorkflow = await loadWorkflow('tests.yml');
  const providersJobEnv = testsWorkflow.parsed?.jobs?.providers?.environment;
  assert.equal(providersJobEnv, 'providers-ci', 'tests.yml providers job should use providers-ci environment');

  const providersContracts = await loadWorkflow('providers-contracts.yml');
  const providersJob = providersContracts.parsed?.jobs?.providers;
  assert.equal(providersJob?.secrets, 'inherit', 'providers-contracts should pass secrets only to providers lane');
});

test('stress workflows do not inherit secrets into reusable tests workflow', async () => {
  const { parsed } = await loadWorkflow('stress-tests.yml');
  const stressJobs = Object.entries(parsed.jobs ?? {}).filter(([, job]) => (
    job.uses === './.github/workflows/tests.yml' && job.with?.run_stress === true
  ));
  assert.ok(stressJobs.length > 0, 'expected a reusable stress tests job');
  for (const [name, job] of stressJobs) {
    assert.equal(job.secrets, undefined, `${name} must not inherit secrets`);
  }
});

test('release workflow keeps provider checks outside the compact manual release surface', async () => {
  const { parsed } = await loadWorkflow('release.yml');
  const inputs = parsed?.on?.workflow_dispatch?.inputs ?? {};

  assert.equal(inputs?.run_providers, undefined, 'compact manual release workflow should not expose provider toggles');
  assert.equal(inputs?.providers_preset, undefined, 'compact manual release workflow should not expose provider presets');
  assert.equal(inputs?.providers_tier, undefined, 'compact manual release workflow should not expose provider tiers');

  const { parsed: channel } = await loadWorkflow('release-channel.yml');
  const preflightJob = channel?.jobs?.plan;
  assert.ok(preflightJob, 'release_preflight job should exist');
  assert.equal(preflightJob.secrets, undefined, 'release_preflight should not inherit secrets');
  assert.doesNotMatch(JSON.stringify(preflightJob), /run_providers|providers_preset|providers_tier/, 'release_preflight should never run providers directly');
  assert.equal(channel?.jobs?.providers, undefined, 'release-channel.yml should not embed a separate providers job; provider contracts run from their dedicated workflow');
});

test('manually dispatched secret-bearing workflows enforce trusted refs', async () => {
  const files = [
    'release.yml',
    'release-channel.yml',
    'build-ui-mobile-local.yml',
    'publish-docker.yml',
    'publish-github-release.yml',
    'publish-ui-mobile-dev.yml',
    'promote-ui.yml',
    'promote-server.yml',
    'promote-website.yml',
    'promote-docs.yml',
    'promote-branch.yml',
    'build-tauri.yml',
    'providers-contracts.yml',
    'deploy.yml',
  ];

  for (const file of files) {
    const { parsed } = await loadWorkflow(file);
    if (file === 'release-channel.yml') {
      assert.equal(parsed.on.workflow_dispatch, undefined, 'channel is callable only through the admitted release root');
      assert.match(parsed.jobs.plan.if, /github\.workflow_ref == format/);
      assert.match(parsed.jobs.plan.if, /workflows\/release\.yml/);
      for (const [workflowRef, ref, admitted] of [
        ['happier-dev/happier/.github/workflows/release.yml@refs/heads/dev', 'refs/heads/dev', true],
        ['happier-dev/happier/.github/workflows/release.yml@refs/heads/feature/untrusted', 'refs/heads/feature/untrusted', false],
        ['happier-dev/happier/.github/workflows/other.yml@refs/heads/dev', 'refs/heads/dev', false],
        ['fork/happier/.github/workflows/release.yml@refs/heads/dev', 'refs/heads/dev', false],
      ]) {
        assert.equal(evaluate(parsed.jobs.plan.if, {}, {}, {
          event_name: 'workflow_dispatch', repository: 'happier-dev/happier', workflow_ref: workflowRef, ref,
        }), admitted, `channel must consume the admitted root context: ${workflowRef}`);
      }
      continue;
    }
    const admission = (parsed.jobs.trusted_ref_guard ?? parsed.jobs.release_preflight)?.steps?.find(
      (step) => step.env?.WORKFLOW_REF === '${{ job.workflow_ref }}',
    );
    assert.ok(admission?.run, `${file} must admit the called workflow ref`);
    const repository = 'happier-dev/happier';
    for (const [branch, callerRepository, expectedStatus] of [
      ['v0.3', repository, 0], ['dev', repository, 0], ['preview', repository, 0], ['main', repository, 0],
      ['feature/untrusted', repository, 1], ['main', 'fork/happier', 1],
    ]) {
      const result = spawnSync('bash', ['-c', admission.run], {
        encoding: 'utf8',
        env: {
          ...process.env, ...admission.env,
          EVENT_NAME: 'workflow_dispatch',
          CHANNEL: 'preview', CANDIDATE_ONLY: 'false', CANDIDATE_RUN_ID: '', CANDIDATE_VERSION: '', CANDIDATE_SOURCE_SHA: '', RETRY_VERSION: '', RESUME_VERSION: '',
          RELEASE_ENVIRONMENT: parsed.on?.workflow_dispatch?.inputs?.environment?.default ?? '',
          CALLER_REPOSITORY: callerRepository,
          CALLER_WORKFLOW_REF: `${repository}/.github/workflows/release.yml@refs/heads/${branch}`,
          WORKFLOW_REPOSITORY: repository,
          WORKFLOW_REF: `${repository}/.github/workflows/${file}@refs/heads/${branch}`,
        },
      });
      assert.equal(result.status, expectedStatus, `${file} ${branch} ${callerRepository}: ${result.stderr}`);
    }
  }
});

test('release actor credentials are unavailable until secret-free workflow-ref admission succeeds', async () => {
  const files = [
    'build-tauri.yml',
    'build-ui-mobile-local.yml',
    'deploy-on-deploy-branch.yml',
    'deploy.yml',
    'promote-branch.yml',
    'promote-docs.yml',
    'promote-server.yml',
    'promote-ui.yml',
    'promote-website.yml',
    'publish-docker.yml',
    'publish-ui-mobile-dev.yml',
    'release.yml',
  ];

  for (const file of files) {
    const { parsed } = await loadWorkflow(file);
    const admission = parsed.jobs.trusted_ref_guard ?? parsed.jobs.release_preflight;
    const actorGuard = parsed.jobs.release_actor_guard ?? parsed.jobs.prepare ?? parsed.jobs.release_preflight;
    const authorizationIndex = actorGuard?.steps?.findIndex((step) => step.uses === './.github/actions/release-actor-guard');
    const admissionSteps = admission === actorGuard ? admission.steps.slice(0, authorizationIndex) : admission.steps;
    assert.ok(admission, `${file} should define a secret-free trusted_ref_guard`);
    assert.ok(actorGuard, `${file} should define release_actor_guard`);
    assert.equal(admission.environment, undefined, `${file} trusted_ref_guard must not request an environment`);
    assert.doesNotMatch(JSON.stringify(admissionSteps), /secrets\./, `${file} trusted_ref_guard must not consume secrets`);
    assert.match(JSON.stringify(admissionSteps), /job\.workflow_ref/, `${file} trusted_ref_guard must admit the exact workflow ref`);
    const needs = Array.isArray(actorGuard.needs) ? actorGuard.needs : [actorGuard.needs];
    if (admission === actorGuard) {
      assert.ok(admissionSteps.some((step) => step.env?.WORKFLOW_REF === '${{ job.workflow_ref }}'), `${file} workflow ref must be admitted before actor credentials`);
      assert.doesNotMatch(JSON.stringify(admissionSteps), /secrets\./, `${file} admission prefix must be secret-free`);
    } else {
      assert.ok(needs.includes('trusted_ref_guard'), `${file} actor guard must depend on trusted_ref_guard`);
    }

    const checkout = actorGuard.steps?.find(
      (step) => String(step?.uses ?? '').startsWith('actions/checkout@'),
    );
    assert.ok(checkout, `${file} release_actor_guard must check out trusted control bytes`);
    assert.equal(checkout.with?.repository, '${{ job.workflow_repository }}', `${file} trusted repository`);
    assert.equal(checkout.with?.ref, '${{ job.workflow_sha }}', `${file} trusted ref`);
    assert.equal(checkout.with?.['persist-credentials'], false, `${file} checkout credentials`);
    assert.ok(actorGuard.steps.indexOf(checkout) < authorizationIndex, `${file} trusted control checkout must precede actor credentials`);
  }
});

test('workflows never use the nonexistent github.workflow_repository trust selector', async () => {
  const workflowDir = join(repoRoot, '.github', 'workflows');
  const files = (await readdir(workflowDir)).filter((name) => name.endsWith('.yml'));
  for (const file of files) {
    const { raw } = await loadWorkflow(file);
    assert.doesNotMatch(raw, /github\.workflow_repository/, `${file} must use job.workflow_repository`);
  }
});

test('secret-bearing workflows require release-admin actor guard before privileged jobs', async () => {
  const { raw: deployRaw } = await loadWorkflow('deploy.yml');
  assert.doesNotMatch(
    deployRaw,
    /\n\s*push:\s*\n/,
    'deploy workflow must not deploy on push (promote workflows trigger webhooks directly)'
  );

  const expectedWiring = [
    ['promote-ui.yml', 'promote'],
    ['promote-server.yml', 'promote'],
    ['promote-website.yml', 'promote'],
    ['promote-docs.yml', 'promote'],
    ['promote-branch.yml', 'promote'],
    ['build-tauri.yml', 'resolve_source'],
    ['deploy.yml', 'deploy'],
    ['tests.yml', 'providers'],
  ];

  const transitivelyNeeds = (jobs, jobName, dependency, seen = new Set()) => {
    if (seen.has(jobName)) return false;
    seen.add(jobName);
    const rawNeeds = jobs?.[jobName]?.needs;
    const needs = Array.isArray(rawNeeds) ? rawNeeds : typeof rawNeeds === 'string' ? [rawNeeds] : [];
    return needs.some((needed) => needed === dependency || transitivelyNeeds(jobs, needed, dependency, seen));
  };

  for (const [file, jobName] of expectedWiring) {
    const { parsed } = await loadWorkflow(file);
    const guardJob = parsed.jobs.release_actor_guard ? 'release_actor_guard' : parsed.jobs.prepare ? 'prepare' : 'release_preflight';
    const guard = parsed.jobs[guardJob];
    assert.ok(guard, `${file} should define '${guardJob}'`);
    assert.equal(
      guard?.environment,
      undefined,
      `${file} '${guardJob}' should not request release-shared environment secrets`
    );
    assert.ok(
      Array.isArray(guard?.steps),
      `${file} '${guardJob}' should be implemented as a normal job with steps`
    );
    const guardStep = guard.steps.find(
      (step) => step?.uses === './.github/actions/release-actor-guard'
    );
    assert.ok(
      guardStep,
      `${file} '${guardJob}' should use the composite release-actor-guard action`
    );
    assert.match(
      String(guardStep?.with?.app_id ?? ''),
      /secrets\.RELEASE_BOT_APP_ID/,
      `${file} '${guardJob}' should pass RELEASE_BOT_APP_ID to the guard action`
    );
    assert.match(
      String(guardStep?.with?.private_key ?? ''),
      /secrets\.RELEASE_BOT_PRIVATE_KEY/,
      `${file} '${guardJob}' should pass RELEASE_BOT_PRIVATE_KEY to the guard action`
    );

    const job = parsed?.jobs?.[jobName];
    assert.ok(job, `${file} should define job '${jobName}'`);
    assert.ok(
      transitivelyNeeds(parsed.jobs, jobName, guardJob),
      `${file} job '${jobName}' should require '${guardJob}'`
    );
    assert.equal(
      guard?.secrets,
      undefined,
      `${file} should not pass app secrets directly to release_actor_guard`
    );
  }
});


test('hosted release refuses changed approved workflow control once before actor admission', async () => {
  for (const file of ['release.yml']) {
    const { parsed } = await loadWorkflow(file);
    const admission = parsed.jobs.release_preflight;
    const step = admission.steps.find((step) => step.env?.WORKFLOW_CONTROL_SHA);
    const actorIndex = admission.steps.findIndex((step) => step.uses === './.github/actions/release-actor-guard');
    assert.ok(admission.steps.indexOf(step) < actorIndex, 'approved control SHA must be checked before credentials');
    assert.ok(step?.run, `${file} must bind the approved control SHA`);
    for (const [expected, loaded, status] of [
      ['a'.repeat(40), 'a'.repeat(40), 0],
      ['a'.repeat(40), 'b'.repeat(40), 1],
      ['malformed', 'a'.repeat(40), 1],
    ]) {
      const result = spawnSync('bash', ['-c', step.run], {
        encoding: 'utf8', env: { ...process.env, WORKFLOW_CONTROL_SHA: expected, WORKFLOW_SHA: loaded },
      });
      assert.equal(result.status, status, `${file}: ${result.stderr}`);
    }
  }
});


test('npm publishers consume the root node admission before reaching protected credentials', async () => {
  const { parsed: root } = await loadWorkflow('release.yml');
  const { parsed: npm } = await loadWorkflow('release-npm.yml');
  const admission = root.jobs.admit_cli_graph_node;
  const publisher = root.jobs.release_node_npm;
  assert.equal(npm.on.workflow_dispatch, undefined);
  assert.equal(publisher.uses, './.github/workflows/release-npm.yml');
  assert.deepEqual(publisher.needs, ['admit_cli_graph_node']);
  assert.match(publisher.if, /needs\.admit_cli_graph_node\.result == 'success'/u);
  assert.match(publisher.if, /npm:publish/u);
  assert.equal(admission.environment, undefined);
  assert.doesNotMatch(JSON.stringify(admission.steps), /secrets\./u);
  assert.match(JSON.stringify(admission.steps), /job\.workflow_ref/u);
});
