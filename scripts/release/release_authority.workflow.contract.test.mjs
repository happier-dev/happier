import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = resolve(new URL('../..', import.meta.url).pathname);

function workflow(name) {
  return YAML.parse(readFileSync(resolve(repoRoot, '.github/workflows', name), 'utf8'));
}

function actionNameFromUse(use) {
  const delimiter = String(use ?? '').lastIndexOf('@');
  return delimiter < 0 ? String(use ?? '') : String(use).slice(0, delimiter);
}

function usesAction(step, actionName) {
  return actionNameFromUse(step?.uses) === actionName;
}

function reachableWorkflowNames(entrypoints) {
  const pending = [...entrypoints];
  const reachable = new Set();
  while (pending.length > 0) {
    const name = pending.shift();
    if (!name || reachable.has(name)) continue;
    reachable.add(name);
    for (const job of Object.values(workflow(name).jobs ?? {})) {
      const uses = typeof job?.uses === 'string' ? job.uses : '';
      const prefix = './.github/workflows/';
      if (uses.startsWith(prefix)) pending.push(uses.slice(prefix.length));
    }
  }
  return reachable;
}

function reachableWorkflowEdges(entrypoints) {
  const reachable = reachableWorkflowNames(entrypoints);
  const edges = [];
  for (const name of reachable) {
    for (const [jobName, job] of Object.entries(workflow(name).jobs ?? {})) {
      const uses = typeof job?.uses === 'string' ? job.uses : '';
      const prefix = './.github/workflows/';
      if (!uses.startsWith(prefix)) continue;
      edges.push({
        caller: name,
        jobName,
        target: uses.slice(prefix.length),
        with: job.with ?? {},
      });
    }
  }
  return edges;
}

function jobNeeds(job) {
  if (Array.isArray(job?.needs)) return job.needs;
  return job?.needs ? [job.needs] : [];
}

function transitivelyNeeds(jobs, jobName, dependency, seen = new Set()) {
  if (seen.has(jobName)) return false;
  seen.add(jobName);
  for (const needed of jobNeeds(jobs[jobName])) {
    if (needed === dependency || transitivelyNeeds(jobs, needed, dependency, seen)) return true;
  }
  return false;
}

const signedPublishers = [
  ['publish-hstack-binaries.yml', 'publish-hstack-binaries'],
  ['publish-runner-binaries.yml', 'publish-runner-binaries'],
  ['publish-server-runtime.yml', 'publish-server-runtime'],
  ['publish-ui-web.yml', 'publish-ui-web'],
];

test('reachable release graph has one CLI GitHub Release writer for every signed CLI tag namespace', () => {
  const reachable = reachableWorkflowNames(['release.yml', 'nightly-alpha.yml']);
  assert.ok(reachable.has('release-channel.yml'), 'root dispatch must reach the reusable channel execution owner');
  assert.ok(workflow('release.yml').on.workflow_dispatch, 'root retains manual dispatch authority');
  assert.ok(workflow('release-channel.yml').on.workflow_call, 'channel execution must be reusable');
  assert.equal(workflow('release-channel.yml').on.workflow_dispatch, undefined, 'channel execution is not a competing dispatcher');
  assert.ok(reachable.has('release.yml'), 'signed CLI publication must remain reachable');

  const cliTag = /^(?:cli-v|cli-(?:stable|preview|dev))(?:$|\$\{\{)/;
  const competingWriters = reachableWorkflowEdges(['release.yml', 'nightly-alpha.yml'])
    .filter((edge) => edge.target === 'publish-github-release.yml')
    .filter((edge) => cliTag.test(String(edge.with.tag ?? '')))
    .map((edge) => ({
      caller: edge.caller,
      job: edge.jobName,
      tag: edge.with.tag,
      clobber: edge.with.clobber,
      prune_assets: edge.with.prune_assets,
    }));

  assert.deepEqual(
    competingWriters,
    [],
    'signed CLI tags must have exactly one reachable publisher',
  );
  const npmWorkflow = workflow('release-npm.yml');
  assert.ok(npmWorkflow.jobs['publish-cli'], 'npm CLI package publication must remain active');
  assert.doesNotMatch(
    JSON.stringify(npmWorkflow.jobs.release),
    /GitHub Releases \(mirror\)|cli-preview.*rolling prerelease/,
    'the npm release summary must not claim ownership of deleted CLI GitHub Release mirrors',
  );
});

test('signed graph placements pin trusted control bytes', () => {
   const graph = workflow('release.yml').jobs;
   const placed = [workflow('release-product.yml').jobs.run, graph.product_node_publish_or_promote,
     graph.release_node_verify, workflow('release-build-stack.yml').jobs.finalize_darwin,
     workflow('release-build-server.yml').jobs.finalize_darwin];
   for (const job of placed) {
     const checkouts = job.steps.filter(step => usesAction(step, 'actions/checkout'));
     assert.equal(checkouts.length, 1);
     assert.equal(checkouts[0].with.repository, '${{ job.workflow_repository }}');
     assert.equal(checkouts[0].with.ref, '${{ job.workflow_sha }}');
     assert.equal(checkouts[0].with['persist-credentials'], false);
   }
 });

test('graph transports exact inert candidate source from the admission job', () => {
   const prepare = workflow('release.yml').jobs.product_node_prepare;
   const checkout = prepare.steps.find(step => usesAction(step, 'actions/checkout'));
   assert.deepEqual(prepare.needs, ['admit_cli_graph_node']);
   assert.equal(checkout.with.path, '.candidate-source');
   assert.equal(checkout.with['persist-credentials'], false);
   assert.equal(checkout.with.ref, '${{ fromJSON(needs.admit_cli_graph_node.outputs.request).sourceSha }}');
   assert.match(prepare.steps.find(step => step.run).run, /git -C \.candidate-source archive/);
 });

test('graph builders consume the inert source without signing or repository authority', () => {
   const supplied = workflow('release.yml').jobs.product_node_prepare.steps.find(step => usesAction(step, 'actions/upload-artifact')).with.name;
   for (const [file, buildJobs] of [['stack', ['build_windows_service_launcher', 'build_candidate']],
     ['server', ['prepare_ui', 'build_native']], ['runner', ['build_candidate']], ['ui-web', ['build_candidate']]]) {
     const jobs = workflow(`release-build-${file}.yml`).jobs;
     for (const id of buildJobs) {
       const job = jobs[id];
       assert.deepEqual(job.permissions, {}, id);
       assert.equal(job.environment, undefined, id);
       assert.doesNotMatch(JSON.stringify(job), /secrets\.|actions\/checkout/);
       const transport = job.steps.find(step => step.name === 'Download exact candidate source transport');
       assert.equal(transport.with.name.replace('fromJSON(inputs.request)', 'fromJSON(needs.admit_cli_graph_node.outputs.request)'), supplied);
     }
   }
 });

test('all product coordinators use authorized source manifest bytes and the canonical allocator', () => {
   const launcher = readFileSync(new URL('../pipeline/release/run-release-operation.mjs', import.meta.url), 'utf8');
   assert.match(launcher, /resolveAuthorizedReleaseSource[\s\S]*?execFileSync\('git', \['show', `\$\{request.sourceSha\}:\$\{config.manifest\}`\]/);
   assert.match(launcher, /await resolveRollingPublishVersion\(\{[\s\S]*?productId: request.product/);
   assert.match(launcher, /product === 'ui-web' && \{ publishSurface: 'github' \}/);
 });

test('standalone publisher credential-bearing shells receive untrusted values only through env', async () => {
  const maliciousReleaseMessage = 'notes"; touch /tmp/happier-release-pwned; #\nnext=value';
  assert.match(maliciousReleaseMessage, /[";\n]/, 'fixture must remain shell-significant');
  const { parsePublishBinaryReleaseArgs } = await import(
    '../pipeline/release/publishing/publish-binary-release.mjs'
  );
  assert.equal(
    parsePublishBinaryReleaseArgs(['--release-message', maliciousReleaseMessage])['release-message'],
    maliciousReleaseMessage,
    'the publisher receives a shell-significant release message as one inert argv value',
  );

  for (const name of [
    'release.yml',
    'release-build-stack.yml',
    'release-build-server.yml',
  ]) {
    const jobs = workflow(name).jobs;
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        if (!step.run) continue;
        const credentialEnvKeys = Object.keys(step.env ?? {}).filter((key) => (
          key === 'GH_TOKEN'
          || key === 'GITHUB_TOKEN'
          || key.startsWith('APPLE_')
          || /^MINISIGN2?_/.test(key)
        ));
        if (credentialEnvKeys.length === 0) continue;
        const run = String(step.run);
        assert.doesNotMatch(
          run,
          /\$\{\{\s*inputs\./,
          `${name}/${jobName}/${step.name} must not expression-interpolate workflow inputs into shell source`,
        );
        assert.doesNotMatch(
          run,
          /\$\{\{\s*needs\.[^}]*\.outputs\./,
          `${name}/${jobName}/${step.name} must not expression-interpolate candidate outputs into shell source`,
        );
      }
    }

  }
  const publish = workflow('release.yml').jobs.product_node_publish_or_promote.steps.find(step =>
    step.name === 'Publish or promote the admitted product');
  assert.equal(publish.env.RELEASE_NODE_REQUEST, '${{ needs.admit_cli_graph_node.outputs.request }}');
  assert.match(publish.run, /release-node\.mjs$/);
});

test('the graph locks product writers by repository, product and channel across refs', () => {
   const lock = workflow('release-product.yml').concurrency;
   assert.match(lock.group, /github\.repository.*fromJSON\(inputs\.request\)\.product.*fromJSON\(inputs\.request\)\.environment/);
   assert.equal(lock['cancel-in-progress'], false);
 });

test('Runner releases sign only in the trusted publication job', () => {
   const build = workflow('release-build-runner.yml').jobs.build_candidate;
   const publish = workflow('release.yml').jobs.product_node_publish_or_promote;
   assert.doesNotMatch(JSON.stringify(build), /secrets\./);
   assert.equal(build.environment, undefined);
   assert.equal(publish.environment, 'release-shared');
   assert.equal(publish.permissions.contents, 'read');
   assert.ok(publish.steps.some(step => step.env?.MINISIGN_SECRET_KEY === '${{ secrets.MINISIGN_SECRET_KEY }}'
     && step.env?.MINISIGN2_SECRET_KEY === '${{ secrets.MINISIGN2_SECRET_KEY }}'));
 });

test('every App token reachable from full or nightly release has exact repository and permission scope', () => {
  const refWriters = new Set([
    'promote-branch.yml/promote/app_token',
    'release.yml/release_node_hosted_deploy/app_token',
    'promote-website.yml/promote/app_token',
    'promote-docs.yml/promote/app_token',
  ]);
  // Hosted deploys dispatch deploy.yml on the protected deploy ref and watch that run.
  const actionsWriters = new Set([
    'release.yml/release_node_hosted_deploy/app_token',
  ]);
  const observedRefWriters = new Set();
  for (const name of reachableWorkflowNames(['release.yml', 'nightly-alpha.yml'])) {
    for (const [jobName, job] of Object.entries(workflow(name).jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (!usesAction(step, 'actions/create-github-app-token')) continue;
        assert.ok(step.with?.owner, `${name}/${jobName}/${step.name} owner`);
        assert.ok(step.with?.repositories, `${name}/${jobName}/${step.name} repositories`);
        assert.ok(
          Object.keys(step.with ?? {}).some((field) => field.startsWith('permission-')),
          `${name}/${jobName}/${step.name} permission`,
        );
        const key = `${name}/${jobName}/${step.id}`;
        if (refWriters.has(key)) {
          observedRefWriters.add(key);
          assert.equal(step.with.owner, '${{ github.repository_owner }}', key);
          assert.equal(step.with.repositories, '${{ github.event.repository.name }}', key);
          assert.equal(step.with['permission-contents'], 'write', key);
          assert.equal(step.with['permission-workflows'], 'write', key);
          assert.equal(step.with['permission-actions'], actionsWriters.has(key) ? 'write' : undefined, key);
          assert.deepEqual(
            Object.keys(step.with).filter((field) => field.startsWith('permission-')).sort(),
            [...(actionsWriters.has(key) ? ['permission-actions'] : []), 'permission-contents', 'permission-workflows'],
            `${key} must not request unrelated App permissions`,
          );
        }
      }
    }
  }
  assert.deepEqual([...observedRefWriters].sort(), [...refWriters].sort());
});

test('full release binds one candidate SHA for runtime publication and deployment', () => {
  const jobs = workflow('release-channel.yml').jobs;
  assert.ok(jobs.plan);
  assert.match(jobs.publish_server_runtime.with.request, /"plannedSourceSha": .*needs\.plan\.outputs\.source_sha/);
  assert.equal(jobs.deploy_server.with.source_ref, '${{ needs.plan.outputs.source_sha }}');
  const deployNeeds = Array.isArray(jobs.deploy_server.needs) ? jobs.deploy_server.needs : [jobs.deploy_server.needs];
  assert.ok(deployNeeds.includes('publish_server_runtime'));
  assert.ok(deployNeeds.includes('verify_candidates'));
  assert.ok(!deployNeeds.includes('promote_server_runtime'));
});

test('preview release forwards one complete CLI candidate identity and binds it to the promoted source', () => {
  const parsed = workflow('release.yml');
  const inputs = parsed.on.workflow_dispatch.inputs;
  for (const inputName of ['candidate_run_id', 'candidate_version', 'candidate_source_sha']) {
    assert.equal(inputs[inputName]?.required, false, `${inputName} must remain optional for ordinary releases`);
    assert.equal(inputs[inputName]?.default, '', `${inputName} must preserve the ordinary fresh-build path`);
  }
  const jobs = workflow('release-channel.yml').jobs;
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  const bumpPlan = plan.steps.find(step => step.id === 'bump_plan');
  assert.equal(bumpPlan.env.CANDIDATE_RUN_ID, '${{ fromJSON(steps.request.outputs.request_json).candidate_run_id }}');
  assert.match(bumpPlan.run, /--candidate-run-id "\$\{CANDIDATE_RUN_ID\}"/);
  assert.match(plan.outputs.publish_cli_binaries_needed, /steps\.bump_plan\.outputs\.publish_cli_binaries/);
  const inputValidation = parsed.jobs.release_preflight.steps.find((step) => step.name === 'Validate release dispatch');
  assert.ok(inputValidation, 'release input validation step');
  assert.match(inputValidation.run, /validate-release-dispatch\.mjs/);

  const sourceBinding = plan.steps.find(
    (step) => step.name === 'Bind admitted release candidate',
  );
  assert.equal(sourceBinding.env.CANDIDATE_SOURCE_SHA, '${{ fromJSON(steps.request.outputs.request_json).candidate_source_sha }}');
  assert.match(sourceBinding.run, /\[ "\$CANDIDATE_SOURCE_SHA" != "\$source_sha" \]/);
  assert.match(sourceBinding.run, /CLI candidate source does not match the admitted release source/);

  const cliPublisher = jobs.publish_cli_binaries;
  assert.equal(cliPublisher.permissions.actions, 'read');
  const request = cliPublisher.steps.find(step => step.id === 'run').env.CLI_RELEASE_REQUEST;
  for (const [field, input] of [['candidateRunId', 'candidate_run_id'], ['candidateVersion', 'candidate_version'],
    ['candidateSourceSha', 'candidate_source_sha']]) {
    assert.ok(request.includes(`"${field}": \${{ toJSON(inputs.${input}) }}`));
  }
  assert.ok(request.includes('"plannedSourceSha": \${{ toJSON(needs.plan.outputs.source_sha) }}'));
});

test('server Darwin finalization consumes the exact source and version leaves', () => {
   const jobs = workflow('release-build-server.yml').jobs;
   const upload = jobs.build_native.steps.find(step => usesAction(step, 'actions/upload-artifact'));
   const finalized = jobs.finalize_darwin.steps.filter(step => usesAction(step, 'actions/download-artifact'));
   assert.deepEqual(jobs.finalize_darwin.needs, ['build_native']);
   assert.deepEqual(finalized.map(step => step.with.name), ['darwin-arm64', 'darwin-x64'].map(platform =>
     upload.with.name.replace('${{ matrix.platform_key }}', platform)));
 });

test('CLI graph placement keeps source builds separate from signing and publication', () => {
  const { jobs } = workflow('release.yml');
  const prepare = jobs.cli_node_prepare;
  const build = jobs.cli_node_build_native;
  const attest = jobs.cli_node_attest_native;
  const darwin = jobs.cli_node_finalize_darwin;
  const publish = jobs.cli_node_publish_or_promote;

  assert.deepEqual(build.permissions, {});
  assert.doesNotMatch(JSON.stringify(build), /secrets\.|id-token|attestations|artifact-metadata|actions\/checkout/);
  const sourceUpload = prepare.steps.find(step => usesAction(step, 'actions/upload-artifact'));
  const sourceDownload = build.steps.find(step => usesAction(step, 'actions/download-artifact'));
  assert.equal(sourceUpload.with.name, sourceDownload.with.name);

  for (const job of [attest, darwin, publish]) {
    assert.ok(job.needs.includes('admit_cli_graph_node'));
    const checkouts = job.steps.filter(step => usesAction(step, 'actions/checkout'));
    assert.equal(checkouts.length, 1);
    assert.deepEqual(checkouts.map(step => step.with.ref), ['${{ job.workflow_sha }}']);
    assert.equal(checkouts[0].with['persist-credentials'], false);
  }
  assert.equal(attest.permissions['id-token'], 'write');
  assert.match(JSON.stringify(attest), /actions\/attest/);
  assert.doesNotMatch(JSON.stringify(attest), /managed-runtime:build|release-build-cli-binaries|install-pnpm-dependencies/);
  assert.equal(darwin['runs-on'], 'macos-15');
  assert.equal(darwin.environment, 'release-shared');
  assert.equal(publish.environment, 'release-shared');
  assert.ok(publish.steps.some(step => step.id === 'app_token'));
});

test('rolling publication dispatch is admitted before the protected writer can run', () => {
   const graph = workflow('release.yml').jobs;
   const writer = graph.product_node_publish_or_promote;
   assert.deepEqual(writer.needs, ['admit_cli_graph_node']);
   assert.match(writer.if, /needs\.admit_cli_graph_node\.result == 'success'/);
   const write = writer.steps.find(step => step.name === 'Publish or promote the admitted product');
   assert.equal(write.env.RELEASE_NODE_REQUEST, '${{ needs.admit_cli_graph_node.outputs.request }}');
   assert.equal(write.env.GH_TOKEN, '${{ steps.app_token.outputs.token }}');
 });



test('dev admission runs actor guard before decisions and yielding emits no downstream decision', () => {
  const jobs = workflow('release.yml').jobs;
  assert.equal(jobs.release_priority, undefined);
  assert.equal(jobs.schedule_admission, undefined);
  const steps = jobs.prepare_release_candidate.steps;
  const actor = steps.findIndex(step => step.uses === './.github/actions/release-actor-guard');
  for (const id of ['resolve', 'identity', 'ci_evidence', 'release', 'release_need']) assert.ok(steps.findIndex(step => step.id === id) > actor, id);
  assert.equal(steps.some(step => step.name === 'Checkout requested nightly source'), false);
  const decision = steps.find(step => step.id === 'release_need');
  assert.equal(decision.env.ADMITTED, '${{ steps.release.outputs.admitted }}');
  assert.match(decision.run, /if \[ "\$\{ADMITTED:-\}" = "false" \]; then exit 0; fi/);
});

test('release cron leads heavy nightly CI by at least three hours without changing nightly suites', () => {
  const minutes = name => { const [m,h] = workflow(name).on.schedule[0].cron.split(' ').map(Number); return h*60+m; };
  for (const name of ['tests.yml', 'extended-db-tests.yml', 'stress-tests.yml']) assert.ok((minutes(name)-minutes('release.yml')+1440)%1440 >= 180, name);
  assert.equal(workflow('extended-db-tests.yml').jobs['ui-e2e-nightly'], undefined);
  assert.ok(workflow('tests.yml').jobs['ui-e2e']);
});

test('actor guard uses the publisher token action pin', () => {
  const guard = YAML.parse(readFileSync(new URL('../../.github/actions/release-actor-guard/action.yml', import.meta.url), 'utf8'));
  const action = guard.runs.steps.find(step => step.uses?.startsWith('actions/create-github-app-token@'));
  const publisher = workflow('release.yml').jobs.cli_node_publish_or_promote.steps.find(step => step.id === 'app_token');
  assert.equal(action.uses, publisher.uses);
});

test('HStack signing uses the isolated dependency closure and Android cache writes require trusted CI', () => {
  const finalize = workflow('release-build-stack.yml').jobs.finalize_darwin;
  assert.ok(finalize.steps.some(step => step.uses === './.github/actions/install-signing-dependencies'));
  assert.equal(finalize.steps.some(step => step.uses === './.github/actions/install-pnpm-dependencies'), false);
  assert.match(finalize.steps.find(step => step.name === 'Sign, notarize, and verify exact HStack archive').run, /node --conditions=happier-source --import/);
  const release = workflow('build-ui-mobile-local.yml').jobs;
  const native = Object.values(release).flatMap(job => job.steps ?? []).find(step => step.id === 'android_native_cache');
  const steps = workflow('tests.yml').jobs['pre-release-mobile-native'].steps;
  const cache = steps.find(step => step.name === 'Restore Android native build inputs');
  assert.equal(cache.uses, native.uses.replace('.mobile-control/', ''));
  assert.deepEqual(Object.keys(cache.with), ['digest']);
  assert.ok(steps.indexOf(cache) < steps.findIndex(step => step.name === 'Compile Android Debug'));
  const save = steps.find(step => step.uses === cache.uses && step.with?.['save-key']);
  const cached = { android_native_cache: { outputs: { 'save-key': 'android-native-v3-Linux-inputs' } } };
  const canSave = (event_name, ref) => evaluate(save.if.replaceAll('steps.android_native_cache.outputs.save-key',
    'steps.android_native_cache.outputs["save-key"]'), {}, {}, { event_name, ref }, cached, {}, { platform: 'android' });
  assert.equal(canSave('pull_request', 'refs/pull/42/merge'), false);
  assert.equal(canSave('workflow_dispatch', 'refs/heads/v0.3'), false);
  assert.equal(canSave('push', 'refs/heads/v0.3'), false);
  assert.equal(canSave('push', 'refs/heads/dev'), true);
  assert.equal(canSave('schedule', 'refs/heads/dev'), true);
});
