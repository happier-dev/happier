import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';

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
  ['publish-cli-binaries.yml', 'publish-cli-binaries'],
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
  assert.ok(reachable.has('publish-cli-binaries.yml'), 'signed CLI publisher must remain reachable');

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
    'signed CLI tags must be written only by publish-cli-binaries.yml; remove every reachable generic mirror',
  );
  const npmWorkflow = workflow('release-npm.yml');
  assert.ok(npmWorkflow.jobs['publish-cli'], 'npm CLI package publication must remain active');
  assert.doesNotMatch(
    JSON.stringify(npmWorkflow.jobs.release),
    /GitHub Releases \(mirror\)|cli-preview.*rolling prerelease/,
    'the npm release summary must not claim ownership of deleted CLI GitHub Release mirrors',
  );
});

test('signed publishers bind trusted control checkouts to the called workflow repository and SHA', () => {
  const expectedControlCheckouts = {
    'publish-cli-binaries.yml': {
      prepare: 'Checkout workflow repo',
      attest_native: 'Checkout trusted workflow control bytes',
      finalize_darwin: 'Checkout trusted workflow control bytes',
      finalize_candidate: 'Checkout trusted workflow control bytes',
      admit_publication: 'Checkout trusted workflow control bytes',
      publish: 'Checkout trusted workflow control bytes',
      promote_existing: 'Checkout trusted workflow control bytes',
    },
    'publish-hstack-binaries.yml': {
      prepare: 'Checkout trusted workflow control bytes',
      finalize_darwin: 'Checkout trusted workflow control bytes',
      finalize_publish: 'Checkout trusted workflow control bytes',
      promote_existing: 'Checkout trusted workflow control bytes',
    },
    'publish-runner-binaries.yml': {
      prepare: 'Checkout trusted workflow control bytes',
      finalize_publish: 'Checkout trusted workflow control bytes',
      promote_existing: 'Checkout trusted workflow control bytes',
    },
    'publish-ui-web.yml': {
      prepare: 'Checkout trusted workflow control bytes',
      publish: 'Checkout trusted workflow control bytes',
      promote_existing: 'Checkout trusted workflow control bytes',
    },
    'publish-server-runtime.yml': {
      prepare: 'Checkout trusted workflow control bytes',
      finalize_darwin: 'Checkout trusted workflow control bytes',
      finalize_publish: 'Checkout trusted workflow control bytes',
      promote_existing: 'Checkout trusted workflow control bytes',
    },
  };

  for (const [name, expectedByJob] of Object.entries(expectedControlCheckouts)) {
    const jobs = workflow(name).jobs;
    const guard = jobs.trusted_ref_guard;
    assert.ok(guard, `${name} must reject untrusted called-workflow control refs`);
    const guardStep = (guard.steps ?? []).find(
      (step) => step.name === 'Reject cross-repository or untrusted workflow control',
    );
    assert.ok(guardStep, `${name} trusted-ref guard step`);
    assert.equal(guardStep.env?.CALLER_REPOSITORY, '${{ github.repository }}');
    assert.equal(guardStep.env?.WORKFLOW_REPOSITORY, '${{ job.workflow_repository }}');
    assert.equal(guardStep.env?.WORKFLOW_REF, '${{ job.workflow_ref }}');
    assert.match(guardStep.run, /test "\$CALLER_REPOSITORY" = "\$WORKFLOW_REPOSITORY"/);
    const guardSource = JSON.stringify(guardStep);
    assert.match(guardSource, /job\.workflow_repository/, `${name} guard workflow repository`);
    assert.match(guardSource, /job\.workflow_ref/, `${name} guard workflow ref`);
    assert.match(guardSource, new RegExp(`${name.replaceAll('.', '\\.')}@refs/heads/(?:dev|preview|main)`));

    for (const [jobName, stepName] of Object.entries(expectedByJob)) {
      const step = (jobs[jobName].steps ?? []).find(
        (candidate) => usesAction(candidate, 'actions/checkout') && (candidate.name === stepName || (jobName === 'prepare' && ['Checkout', 'Checkout trusted workflow bytes'].includes(candidate.name))),
      );
      assert.ok(step, `${name}/${jobName}/${stepName}`);
      assert.equal(step.with?.repository, '${{ job.workflow_repository }}', `${name}/${jobName} repository`);
      assert.equal(step.with?.ref, '${{ job.workflow_sha }}', `${name}/${jobName} ref`);
      assert.equal(step.with?.['persist-credentials'], false, `${name}/${jobName} credentials`);
      assert.ok(
        transitivelyNeeds(jobs, jobName, 'trusted_ref_guard'),
        `${name}/${jobName} must depend on trusted_ref_guard`,
      );
    }
    assert.doesNotMatch(JSON.stringify(jobs), /github\.workflow_sha/, `${name} must not use caller-scoped workflow SHA`);
  }
});

test('signed publishers keep authorized product source checkouts distinct from control bytes', () => {
  const expectedSourceCheckouts = {
    'publish-cli-binaries.yml': {
      prepare: 'Checkout exact source as inert data',
    },
    'publish-hstack-binaries.yml': {
      prepare: 'Checkout exact source as inert data',
    },
    'publish-runner-binaries.yml': {
      prepare: 'Checkout exact source as inert data',
    },
    'publish-ui-web.yml': {
      prepare: 'Checkout exact source as inert data',
    },
    'publish-server-runtime.yml': {
      prepare: 'Checkout exact source as inert data',
    },
  };

  for (const [name, expectedByJob] of Object.entries(expectedSourceCheckouts)) {
    const jobs = workflow(name).jobs;
    for (const [jobName, stepName] of Object.entries(expectedByJob)) {
      const step = (jobs[jobName].steps ?? []).find(
        (candidate) => usesAction(candidate, 'actions/checkout') && candidate.name === stepName,
      );
      assert.ok(step, `${name}/${jobName}/${stepName}`);
      assert.equal(step.with?.repository, '${{ job.workflow_repository }}');
      assert.notEqual(step.with?.ref, '${{ job.workflow_sha }}');
      assert.match(String(step.with?.ref ?? ''), /source|authorized_sha/);
      assert.equal(step.with?.['persist-credentials'], false);
      assert.equal(step.with?.path, '.candidate-source', `${name}/${jobName} inert source path`);
    }
  }
});

test('HStack, Runner, and server candidate builders consume inert source artifacts without repository authority', () => {
  for (const [name, sourceArtifactPrefix] of [
    ['publish-hstack-binaries.yml', 'hstack-source-'],
    ['publish-runner-binaries.yml', 'runner-source-'],
    ['publish-server-runtime.yml', 'server-runtime-source-'],
  ]) {
    const jobs = workflow(name).jobs;
    const prepare = jobs.prepare;
    const build = name === 'publish-server-runtime.yml' ? jobs.build_native : jobs.build_candidate;
    assert.ok(prepare, `${name} trusted prepare job`);
    assert.ok(build, `${name} candidate builder`);
    assert.deepEqual(build.permissions, {}, `${name} candidate builder permissions`);
    assert.equal(
      (build.steps ?? []).some((step) => usesAction(step, 'actions/checkout')),
      false,
      `${name} candidate builder must not have repository checkout authority`,
    );
    const buildSource = JSON.stringify(build);
    assert.match(buildSource, new RegExp(`${sourceArtifactPrefix}.*needs\\.prepare\\.outputs\\.source_sha`));
    assert.match(buildSource, /Download exact candidate source transport/);
    assert.match(buildSource, /Materialize candidate source without repository authority/);
    if (name === 'publish-server-runtime.yml') {
      assert.match(buildSource, /Verify extracted server archive loads its packaged Iroh addon/);
      assert.match(buildSource, /server-runtime-native-/);
    } else {
      assert.match(
        buildSource,
        /verify-artifacts\.mjs[\s\S]*?--require-all-archives-checksummed[\s\S]*?find dist\/release-assets\/[^ ]+ -type f ! -name '\*\.(?:tar\.gz|zip)' -delete/,
        `${name} must retain archive admission and compatible-platform smoke before its unsigned handoff`,
      );
    }
    assert.doesNotMatch(
      buildSource,
      /github\.token|GH_TOKEN|GITHUB_TOKEN|id-token|attestations|artifact-metadata|secrets\./,
      `${name} candidate-controlled code must have no repository, provenance, signing, or publication authority`,
    );

    const sourceCheckout = prepare.steps.find(
      (step) => step.name === 'Checkout exact source as inert data',
    );
    assert.equal(sourceCheckout?.with?.path, '.candidate-source');
    const trustedCheckout = prepare.steps.find(
      (step) => usesAction(step, 'actions/checkout') && step.with?.ref === '${{ job.workflow_sha }}',
    );
    assert.equal(trustedCheckout?.with?.ref, '${{ job.workflow_sha }}');
    assert.equal(trustedCheckout?.with?.path, undefined);
  }
});

test('HStack, Runner, and server allocate from exact canonical candidate base versions using trusted control bytes', async () => {
  const { normalizeRollingBaseVersion } = await import(
    '../pipeline/release/lib/rolling-version-allocation.mjs'
  );
  for (const maliciousVersion of [
    '1.2.3\nmalicious_key=$(touch /tmp/happier-release-pwned)',
    '1.2.3; touch /tmp/happier-release-pwned',
  ]) {
    assert.throws(() => normalizeRollingBaseVersion(maliciousVersion), /Invalid version/);
  }

  for (const [name, packagePath] of [
    ['publish-hstack-binaries.yml', '.candidate-source/apps/stack/package.json'],
    ['publish-runner-binaries.yml', '.candidate-source/apps/cli/package.json'],
    ['publish-server-runtime.yml', '.candidate-source/apps/server/package.json'],
  ]) {
    const prepare = workflow(name).jobs.prepare;
    const readBaseVersion = prepare.steps.find(
      (step) => step.name === 'Read candidate base version as data',
    );
    assert.ok(readBaseVersion, `${name} candidate base-version reader`);
    const readRun = String(readBaseVersion.run ?? '');
    assert.match(readRun, /normalizeRollingBaseVersion/);
    assert.match(readRun, /normalizeRollingBaseVersion\(value\)\s*!==\s*value/);
    assert.match(readRun, new RegExp(packagePath.replaceAll('.', '\\.').replaceAll('/', '\\/')));
    assert.doesNotMatch(readRun, /\.candidate-source\/scripts/);

    const allocate = prepare.steps.find((step) => step.name === 'Allocate immutable version');
    assert.equal(
      allocate?.env?.CANDIDATE_BASE_VERSION,
      '${{ steps.candidate_base.outputs.base_version }}',
    );
    assert.match(String(allocate?.run ?? ''), /--base-version "\$CANDIDATE_BASE_VERSION"/);
    assert.doesNotMatch(
      String(allocate?.run ?? ''),
      /\$\{\{\s*steps\.candidate_base\.outputs\.base_version\s*\}\}/,
    );
    assert.equal(prepare.outputs?.base_version, '${{ steps.candidate_base.outputs.base_version }}');
    const finalize = workflow(name).jobs.finalize_publish;
    const publisher = finalize.steps.find((step) => String(step.run ?? '').includes('--prepared-artifacts'));
    assert.equal(
      publisher?.env?.CANDIDATE_BASE_VERSION,
      '${{ needs.prepare.outputs.base_version }}',
    );
    assert.match(String(publisher?.run ?? ''), /--base-version "\$CANDIDATE_BASE_VERSION"/);
    assert.match(
      String(publisher?.run ?? ''),
      /--skip-smoke/,
      `${name} privileged publisher must not execute candidate binaries`,
    );
  }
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
    'publish-cli-binaries.yml',
    'publish-hstack-binaries.yml',
    'publish-runner-binaries.yml',
    'publish-server-runtime.yml',
  ]) {
    const jobs = workflow(name).jobs;
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        if (!step.run) continue;
        const credentialEnvKeys = Object.keys(step.env ?? {}).filter((key) => (
          key === 'GH_TOKEN'
          || key === 'GITHUB_TOKEN'
          || key.startsWith('APPLE_')
          || key.startsWith('MINISIGN_')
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

    for (const jobName of ['finalize_publish', 'publish', 'promote_existing']) {
      const job = jobs[jobName];
      if (!job) continue;
      for (const step of job.steps ?? []) {
        if (!String(step.run ?? '').includes('--release-message')) continue;
        assert.equal(step.env?.RELEASE_MESSAGE, '${{ inputs.release_message }}');
        assert.match(String(step.run), /--release-message(?:=|\s+)"\$RELEASE_MESSAGE"/);
        assert.doesNotMatch(String(step.run), /inputs\.release_message/);
      }
    }
  }
});

test('signed publishers serialize one repository/product/channel writer across refs', () => {
  for (const [name, product] of signedPublishers) {
    const concurrency = workflow(name).concurrency;
    assert.equal(concurrency.group, `${product}-\${{ github.repository }}-\${{ inputs.channel }}`);
    assert.equal(concurrency['cancel-in-progress'], false);
    assert.doesNotMatch(concurrency.group, /github\.ref/);
  }
});

test('Runner publishing keeps signing credentials outside candidate builds', () => {
  const jobs = workflow('publish-runner-binaries.yml').jobs;
  assert.deepEqual(jobs.build_candidate.permissions, {});
  const finalize = jobs.finalize_publish.steps.find((step) => String(step.run ?? '').includes('publish-runner-binaries.mjs'));
  assert.ok(finalize);
  assert.match(finalize.run, /--prepared-artifacts/);
  assert.match(finalize.run, /--skip-smoke/);
  assert.equal(finalize.env.MINISIGN_SECRET_KEY, '${{ secrets.MINISIGN_SECRET_KEY }}');
  assert.equal(jobs.finalize_publish.permissions.contents, 'write');
  assert.equal(jobs.build_candidate.environment, undefined);
  assert.doesNotMatch(JSON.stringify(jobs.build_candidate), /secrets\.|GH_TOKEN|GITHUB_TOKEN/);
});

test('every App token reachable from full or nightly release has exact repository and permission scope', () => {
  const refWriters = new Set([
    'promote-branch.yml/promote/app_token',
    'promote-server.yml/promote/app_token',
    'promote-ui.yml/promote/app_token',
    'promote-website.yml/promote/app_token',
    'promote-docs.yml/promote/app_token',
  ]);
  // Hosted deploys dispatch deploy.yml on the protected deploy ref and watch that run.
  const actionsWriters = new Set([
    'promote-server.yml/promote/app_token',
    'promote-ui.yml/promote/app_token',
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
  assert.equal(jobs.publish_server_runtime.with.authorized_sha, '${{ needs.plan.outputs.source_sha }}');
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
  assert.equal(cliPublisher.with.candidate_run_id, '${{ inputs.candidate_run_id }}');
  assert.equal(cliPublisher.with.candidate_version, '${{ inputs.candidate_version }}');
  assert.equal(cliPublisher.with.candidate_source_sha, '${{ inputs.candidate_source_sha }}');
  assert.equal(
    cliPublisher.with.authorized_sha,
    '${{ needs.plan.outputs.source_sha }}',
  );
});

test('server candidate is secret-free and the privileged finalizer consumes only the frozen candidate identity', () => {
  const jobs = workflow('publish-server-runtime.yml').jobs;
  const candidate = jobs.build_native;
  const finalizer = jobs.finalize_publish;
  assert.equal(candidate.environment, undefined);
  assert.doesNotMatch(JSON.stringify(candidate), /MINISIGN_SECRET_KEY.*secrets|RELEASE_BOT_PRIVATE_KEY|create-github-app-token/);
  assert.deepEqual(finalizer.needs, ['prepare', 'build_native', 'finalize_darwin']);
  const darwinFinalizer = jobs.finalize_darwin;
  assert.deepEqual(darwinFinalizer.needs, ['prepare', 'build_native']);
  assert.match(JSON.stringify(darwinFinalizer), /needs\.prepare\.outputs\.source_sha/);
  const finalizerSource = JSON.stringify(finalizer);
  assert.match(finalizerSource, /needs\.prepare\.outputs\.source_sha/);
  assert.match(finalizerSource, /needs\.prepare\.outputs\.version/);
  assert.match(finalizerSource, /--prepared-artifacts/);
  assert.doesNotMatch(finalizerSource, /steps\.channel_meta\.outputs\.source_ref/);
});

test('CLI candidate finalization cannot write a GitHub Release', () => {
  const jobs = workflow('publish-cli-binaries.yml').jobs;
  const candidate = jobs.finalize_candidate;
  assert.ok(candidate);
  assert.deepEqual(candidate.needs, ['prepare', 'build_native', 'finalize_darwin']);
  assert.equal(candidate.permissions?.contents, 'read');
  assert.equal(candidate.permissions?.['id-token'], undefined);
  assert.equal(candidate.permissions?.attestations, undefined);
  assert.equal(
    (candidate.steps ?? []).some(
      (step) => usesAction(step, 'actions/create-github-app-token'),
    ),
    false,
  );
  const candidateSource = JSON.stringify(candidate);
  assert.doesNotMatch(candidateSource, /GH_TOKEN|publish-cli-binaries|publish-release|promote-rolling/);
  assert.match(candidateSource, /finalize-prepared-only/);
  assert.match(candidateSource, /actions\/upload-artifact/);
});

test('CLI candidate code is separated from every standalone signing and publishing secret', () => {
  const jobs = workflow('publish-cli-binaries.yml').jobs;
  const candidateCodeJobs = ['build_native', 'admit_publication'];
  const preparation = jobs.prepare;
  assert.equal(preparation.environment, undefined);
  for (const step of preparation.steps) {
    assert.doesNotMatch(JSON.stringify(step), /secrets\.APPLE_|secrets\.MINISIGN_|create-github-app-token/);
    if (/secrets\.RELEASE_BOT_/.test(JSON.stringify(step))) {
      assert.equal(step.uses, './.github/actions/release-actor-guard');
    }
  }
  for (const jobName of candidateCodeJobs) {
    const job = jobs[jobName];
    assert.ok(job, `missing candidate-code job ${jobName}`);
    const source = JSON.stringify(job);
    assert.equal(job.environment, undefined, `${jobName} must not enter the signing environment`);
    assert.doesNotMatch(
      source,
      /secrets\.APPLE_|secrets\.MINISIGN_|secrets\.RELEASE_BOT_|create-github-app-token/,
      `${jobName} executes candidate-controlled source and therefore must remain secret-free`,
    );
  }

  assert.doesNotMatch(
    JSON.stringify(jobs.build_native),
    /APPLE_(?:CERTIFICATE|CERTIFICATE_PASSWORD|API_KEY_ID|API_ISSUER_ID|API_PRIVATE_KEY)/,
    'the five-leaf native builder must never cross the Apple signing trust boundary',
  );

  for (const jobName of ['finalize_darwin', 'finalize_candidate', 'publish']) {
    const job = jobs[jobName];
    assert.ok(job, `missing privileged finalizer ${jobName}`);
    const checkouts = (job.steps ?? []).filter((step) => usesAction(step, 'actions/checkout'));
    assert.equal(checkouts.length, 1, `${jobName} must have exactly one trusted control checkout`);
    assert.equal(checkouts[0].with?.ref, '${{ job.workflow_sha }}', `${jobName} checkout authority`);
    assert.equal(checkouts[0].with?.path, undefined, `${jobName} must execute trusted control at the workspace root`);
    assert.doesNotMatch(
      JSON.stringify(job),
      /uses":"\.\/\.release-control|node \.release-control|pnpm --dir \.release-control/,
      `${jobName} must not leave candidate source as the workspace execution owner`,
    );
  }
});

test('CLI Darwin archives are finalized as two exact source/version-bound leaves with required evidence', () => {
  const jobs = workflow('publish-cli-binaries.yml').jobs;
  const darwin = jobs.finalize_darwin;
  assert.ok(darwin);
  assert.deepEqual(darwin.needs, ['prepare', 'build_native', 'attest_native']);
  assert.equal(darwin['runs-on'], 'macos-15');
  const signingSteps = darwin.steps.filter((step) => String(step.name).startsWith('Sign, notarize'));
  assert.deepEqual(signingSteps.map((step) => step.env.PLATFORM_KEY).sort(), ['darwin-arm64', 'darwin-x64']);
  for (const signing of signingSteps) {
    const platform = signing.env.PLATFORM_KEY;
    assert.equal(signing.env.CLI_TARGET, platform);
    assert.equal(signing.env.RELEASE_VERSION, '${{ needs.prepare.outputs.version }}');
    const download = darwin.steps.find((step) => step.with?.name === `cli-native-${platform}-\${{ needs.prepare.outputs.version }}-\${{ needs.prepare.outputs.source_sha }}`);
    const upload = darwin.steps.find((step) => step.with?.name === `cli-signed-${platform}-\${{ needs.prepare.outputs.version }}-\${{ needs.prepare.outputs.source_sha }}`);
    assert.ok(download && upload, `${platform} must retain exact immutable input and evidence output`);
    assert.ok(darwin.steps.indexOf(download) < darwin.steps.indexOf(signing));
    assert.ok(darwin.steps.indexOf(signing) < darwin.steps.indexOf(upload));
    assert.equal(signing.env.CANDIDATE_DATA_DIR, download.with.path);
    assert.equal(upload.with['if-no-files-found'], 'error');
    assert.match(signing.run, /notarize-standalone-binary\.mjs/);
    assert.match(signing.run, /--refresh-cli-runtime-asset-manifest/);
    assert.match(signing.run, /--verify-evidence/);
    assert.match(signing.run, /for PRODUCT in happier happier-memory-runtime happier-voice-runtime happier-difftastic; do/);
    assert.match(signing.run, /EVIDENCE="\$\{GITHUB_WORKSPACE\}\/dist\/notary\/\$\{PLATFORM_KEY\}\.\$\{SUFFIX\}\.json"/);
  }

  for (const jobName of ['finalize_candidate', 'publish']) {
    const jobSource = JSON.stringify(jobs[jobName]);
    assert.match(jobSource, /cli-signed-/, `${jobName} must consume the trusted Darwin leaf handoff`);
    const assembly = jobs[jobName].steps.find((step) => String(step.name).startsWith('Assemble') && String(step.run).includes('SIGNED_DATA_DIR'));
    assert.match(assembly.run, /for target in darwin-x64 darwin-arm64; do\s+evidence="\$\{target\}\.\$\{suffix\}\.json"/);
    assert.match(assembly.run, /find "\$SIGNED_DATA_DIR" -type f -name "\$evidence"/);
  }
});

test('CLI preparation never executes candidate source with the GitHub token', () => {
  const prepare = workflow('publish-cli-binaries.yml').jobs.prepare;
  const sourceCheckout = prepare.steps.find(
    (step) => step.name === 'Checkout exact source as inert data',
  );
  assert.ok(sourceCheckout);
  assert.equal(sourceCheckout.with?.path, '.candidate-source');
  assert.notEqual(sourceCheckout.with?.ref, '${{ job.workflow_sha }}');

  const tokenSteps = prepare.steps.filter((step) => (
    JSON.stringify(step.env ?? {}).includes('${{ github.token }}')
  ));
  assert.ok(tokenSteps.length > 0, 'trusted version/provenance control still needs read authority');
  for (const step of tokenSteps) {
    assert.doesNotMatch(
      JSON.stringify(step),
      /\.candidate-source|uses":"\.\//,
      `GitHub-token step must execute only trusted workflow-SHA control: ${step.name}`,
    );
  }
  const source = JSON.stringify(prepare);
  assert.doesNotMatch(source, /uses":"\.\/\.candidate-source/);
  assert.doesNotMatch(source, /working-directory":"\.candidate-source/);
  assert.doesNotMatch(source, /node \.candidate-source|pnpm --dir \.candidate-source/);
});

test('CLI candidate base versions cross the privileged shell only as canonical data', async () => {
  const jobs = workflow('publish-cli-binaries.yml').jobs;
  const readBaseVersion = jobs.prepare.steps.find(
    (step) => step.name === 'Read candidate base version as data',
  );
  assert.ok(readBaseVersion, 'candidate base-version reader');
  const readRun = String(readBaseVersion.run ?? '');
  assert.match(
    readRun,
    /normalizeRollingBaseVersion/,
    'the workflow must reuse the release allocator\'s canonical base-version validator',
  );
  assert.match(
    readRun,
    /normalizeRollingBaseVersion\(value\)\s*!==\s*value/,
    'candidate package versions must be exact canonical base semver, not merely normalizable',
  );
  assert.doesNotMatch(
    readRun,
    /\.candidate-source\/scripts/,
    'candidate-controlled source must remain inert while its package version is validated',
  );

  const { normalizeRollingBaseVersion } = await import(
    '../pipeline/release/lib/rolling-version-allocation.mjs'
  );
  assert.equal(normalizeRollingBaseVersion('1.2.3'), '1.2.3');
  for (const maliciousVersion of [
    '1.2.3\nmalicious_key=$(touch /tmp/happier-release-pwned)',
    '1.2.3; touch /tmp/happier-release-pwned',
  ]) {
    assert.throws(
      () => normalizeRollingBaseVersion(maliciousVersion),
      /Invalid version/,
      `candidate version must reject shell payload: ${JSON.stringify(maliciousVersion)}`,
    );
  }

  const allocate = jobs.prepare.steps.find(
    (step) => step.name === 'Allocate one release version for the native matrix',
  );
  assert.ok(allocate, 'privileged version allocator');
  assert.equal(
    allocate.env?.CANDIDATE_BASE_VERSION,
    '${{ steps.candidate_base.outputs.base_version }}',
  );
  assert.match(String(allocate.run ?? ''), /--base-version "\$CANDIDATE_BASE_VERSION"/);
  assert.doesNotMatch(
    String(allocate.run ?? ''),
    /\$\{\{\s*steps\.candidate_base\.outputs\.base_version\s*\}\}/,
    'candidate data must never be expression-interpolated into privileged shell source',
  );
  assert.equal(jobs.prepare.outputs?.base_version, '${{ steps.candidate_base.outputs.base_version }}');
  const publishers = workflow('publish-cli-binaries.yml').jobs.publish.steps.filter(
    (step) => String(step.run ?? '').includes('publish-cli-binaries.mjs'),
  );
  assert.equal(publishers.length, 2);
  for (const publisher of publishers) {
    assert.equal(
      publisher.env?.CANDIDATE_BASE_VERSION,
      '${{ needs.prepare.outputs.base_version }}',
    );
    assert.match(String(publisher.run), /--base-version "\$CANDIDATE_BASE_VERSION"/);
  }
});

test('CLI candidate builders have no OIDC or attestation authority', () => {
  const jobs = workflow('publish-cli-binaries.yml').jobs;
  const build = jobs.build_native;
  assert.deepEqual(build.permissions, {});
  assert.doesNotMatch(
    JSON.stringify(build),
    /id-token|attestations|artifact-metadata|actions\/attest/,
  );
  assert.match(JSON.stringify(build), /cli-source-.*needs\.prepare\.outputs\.source_sha/);

  const attest = jobs.attest_native;
  assert.ok(attest, 'trusted artifact-only attestation owner');
  assert.deepEqual(attest.needs, ['prepare', 'build_native']);
  assert.equal(attest.permissions?.['id-token'], 'write');
  assert.equal(attest.permissions?.attestations, 'write');
  assert.equal(attest.permissions?.['artifact-metadata'], 'write');
  const checkouts = attest.steps.filter((step) => usesAction(step, 'actions/checkout'));
  assert.equal(checkouts.length, 1);
  assert.equal(checkouts[0].with?.ref, '${{ job.workflow_sha }}');
  assert.match(JSON.stringify(attest), /actions\/download-artifact/);
  assert.match(JSON.stringify(attest), /actions\/attest/);
  assert.doesNotMatch(
    JSON.stringify(attest),
    /Checkout exact source|install-pnpm-dependencies|release-build-cli-binaries|managed-runtime:build/,
  );
});


test('rolling promotion validates and authorizes on one runner for all signed publishers', () => {
  for (const [name] of signedPublishers) {
    const { prepare, promote_existing: promote } = workflow(name).jobs;
    assert.match(prepare.if, /!\(inputs\.retry_version != '' && inputs\.resume_version == ''\)/, name);
    assert.deepEqual(promote.needs, ['trusted_ref_guard'], name);
    assert.doesNotMatch(promote.if, /needs\.prepare/);
    const validation = promote.steps.findIndex(step => String(step.run).includes('release-arguments.mjs'));
    const actor = promote.steps.findIndex(step => step.uses === './.github/actions/release-actor-guard');
    const token = promote.steps.findIndex(step => step.id === 'app_token');
    assert.ok(validation >= 0 && actor > validation && token > actor, name);
    assert.equal(promote.steps.some(step => step.name === 'Bind exact immutable tag SHA'), false);
    const publication = promote.steps.find(step => step.name === 'Recover rolling projection from immutable bytes');
    assert.equal(publication.env.AUTHORIZED_SHA, '${{ inputs.authorized_sha }}');
  }
});

test('publisher phase owner preserves alpha and rejects channel aliases and conflicting recovery', async () => {
  const { validatePublisherPhaseInputs: validate } = await import('../pipeline/release/lib/release-arguments.mjs');
  const authorizedSha = 'a'.repeat(40);
  for (const channel of ['stable', 'preview', 'dev', 'alpha']) assert.doesNotThrow(() => validate({channel, retryVersion:'1.2.3', authorizedSha}));
  for (const channel of ['', 'production', 'nightly', ' dev']) assert.throws(() => validate({channel}), /channel/);
  assert.throws(() => validate({channel:'dev', retryVersion:'1.2.3', resumeVersion:'1.2.3', authorizedSha}));
  assert.throws(() => validate({channel:'dev', retryVersion:'1.2.3'}), /authorized_sha/);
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
  const publisher = workflow('publish-cli-binaries.yml').jobs.promote_existing.steps.find(step => step.id === 'app_token');
  assert.equal(action.uses, publisher.uses);
});

test('HStack finalizer installs signing closure and Android CI only restores the native release cache', () => {
  const finalize = workflow('publish-hstack-binaries.yml').jobs.finalize_publish;
  assert.ok(finalize.steps.some(step => step.uses === './.github/actions/install-signing-dependencies'));
  assert.equal(finalize.steps.some(step => step.uses === './.github/actions/install-pnpm-dependencies'), false);
  assert.match(finalize.steps.find(step => step.name === 'Finalize immutable Release then rolling projection').run, /node --conditions=happier-source --import/);
  const release = workflow('build-ui-mobile-local.yml').jobs;
  const native = Object.values(release).flatMap(job => job.steps ?? []).find(step => step.id === 'android_native_cache');
  const steps = workflow('tests.yml').jobs['pre-release-mobile-native'].steps;
  const cache = steps.find(step => step.name === 'Restore Android native build inputs');
  assert.ok(cache);
  assert.match(cache.uses, /^actions\/cache\/restore@/);
  assert.deepEqual(cache.with, native.with);
  assert.ok(steps.indexOf(cache) < steps.findIndex(step => step.name === 'Compile Android Debug'));
  assert.equal(steps.some(step => /cache\/save@/.test(step.uses ?? '') && step.with?.key === native.with.key), false);
});
