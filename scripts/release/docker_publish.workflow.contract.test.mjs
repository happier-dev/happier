import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { projectDeliveryGraphInputs } from '../pipeline/release/release-deploy-node.mjs';
import { classifyChangedPaths } from '../pipeline/release/component-registry.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

function dockerRequestValue(job, name) {
  const value = new RegExp(`"${name}":\\s*(\\$\\{\\{.*?\\}\\})`, 'u').exec(job.with.request)?.[1];
  assert.ok(value, `the graph request must carry ${name}`);
  return value.replace(/^\$\{\{ toJSON\((.*)\) \}\}$/u, '\${{ $1 }}');
}

test('publish-docker supports workflow_call and is wired from release workflow', async () => {
  const publishDocker = await loadWorkflow('publish-docker.yml');
  assert.match(publishDocker, /\n\s*workflow_call:\n/);
  assert.match(
    publishDocker,
    /permissions:\n\s+contents:\s+read/m,
    'publish-docker should default to read-only contents access',
  );
  assert.match(publishDocker, /\n\s*source_ref:\n/);
  assert.match(
    publishDocker,
    /\n\s*registries:\n/,
    'publish-docker should support configuring which registries receive image pushes',
  );
  assert.match(publishDocker, /\n\s*build_relay:\n/);
  assert.match(publishDocker, /\n\s*build_dev_box:\n/);
  assert.match(publishDocker, /\n\s*server_version:\n/);
  assert.match(publishDocker, /\n\s*cli_version:\n/);
  assert.match(publishDocker, /HAPPIER_DOCKER_SERVER_VERSION:\s*\${{\s*inputs\.server_version\s*}}/);
  assert.match(publishDocker, /HAPPIER_DOCKER_CLI_VERSION:\s*\${{\s*inputs\.cli_version\s*}}/);
  assert.match(
    publishDocker,
    /node "\$GITHUB_WORKSPACE\/scripts\/pipeline\/docker\/publish-images\.mjs"/,
    'publish-docker should delegate docker build+push to the trusted pipeline Docker publisher',
  );
  assert.match(
    publishDocker,
    /ARTIFACT_SOURCE_REF:\s*\${{\s*needs\.prepare_candidate\.outputs\.artifact_source_ref\s*}}[\s\S]*?--source-ref "\$ARTIFACT_SOURCE_REF"/,
    'publish-docker should preserve the authorized artifact source-ref selection',
  );
  assert.match(publishDocker, /REGISTRIES:\s*\${{\s*inputs\.registries\s*}}[\s\S]*?--registries "\$REGISTRIES"/);
  assert.match(
    publishDocker,
    /DOCKERHUB_USERNAME:\s*\${{\s*secrets\.DOCKERHUB_USERNAME\s*}}/,
    'publish-docker should pass Docker Hub username to the pipeline script',
  );
  assert.match(
    publishDocker,
    /DOCKERHUB_TOKEN:\s*\${{\s*secrets\.DOCKERHUB_TOKEN\s*}}/,
    'publish-docker should pass Docker Hub token to the pipeline script',
  );
  assert.match(
    publishDocker,
    /GH_TOKEN:\s*\${{\s*steps\.app_token\.outputs\.token\s*}}/,
    'publish-docker should pass a GitHub token so Docker builds can resolve release artifact metadata',
  );
  assert.match(
    publishDocker,
    /GH_REPO:\s*\${{\s*github\.repository\s*}}/,
    'publish-docker should pass the repository slug used for release artifact metadata',
  );
  assert.match(
    publishDocker,
    /Login to GHCR/,
    'publish-docker should login to GHCR (ghcr.io)',
  );
  assert.match(
    publishDocker,
    /registry:\s*ghcr\.io/,
    'publish-docker should use docker/login-action registry ghcr.io',
  );
  assert.match(
    publishDocker,
    /peter-evans\/dockerhub-description@/,
    'publish-docker should publish Docker Hub README/description',
  );
  assert.match(
    publishDocker,
    /repository:\s*happierdev\/relay-server/,
    'publish-docker should publish relay-server Docker Hub README',
  );
  assert.match(
    publishDocker,
    /readme-filepath:\s*\.candidate-source\/docker\/dockerhub\/relay-server\.md/,
    'publish-docker should use repo README file for relay-server',
  );
  assert.match(
    publishDocker,
    /repository:\s*happierdev\/dev-box/,
    'publish-docker should publish dev-box Docker Hub README',
  );
  assert.match(
    publishDocker,
    /readme-filepath:\s*\.candidate-source\/docker\/dockerhub\/dev-box\.md/,
    'publish-docker should use repo README file for dev-box',
  );

  const release = await loadWorkflow('release-channel.yml');
  assert.match(release, /publish_cli_binaries:/);
  const channelJobs = YAML.parse(release).jobs;
  const serverJob = channelJobs.publish_server_runtime;
  const serverNeeds = Object.fromEntries(serverJob.needs.map((id) => [id, { result: 'success', outputs: {} }]));
  serverNeeds.plan.outputs.publish_server_runtime_needed = 'true';
  assert.equal(evaluate(serverJob.if, { environment: 'production' }, serverNeeds), true);
  serverNeeds.plan.outputs.publish_server_runtime_needed = 'false';
  assert.equal(evaluate(serverJob.if, { environment: 'production' }, serverNeeds), false);
  const cliPublisher = YAML.parse(release).jobs.publish_cli_binaries;
  assert.ok(cliPublisher.steps.some(step => step.run === 'node scripts/pipeline/release/run-release-operation.mjs'));
  assert.match(release, /publish_docker:/);
  const dockerJob = channelJobs.publish_docker;
  const standardRelease = { environment: 'production', validation_profile: 'integrated' };
  const publishNeeds = Object.fromEntries(dockerJob.needs.map((id) => [id, { result: 'success', outputs: {} }]));
  for (const output of ['publish_server', 'publish_cli', 'changed_ui', 'changed_server', 'changed_cli', 'changed_cli_stack_shared', 'changed_shared', 'changed_sqlite_helper']) {
    publishNeeds.plan.outputs = { [output]: 'true' };
    assert.equal(evaluate(dockerJob.if, standardRelease, publishNeeds), true, output);
  }
  const root = YAML.parse(await loadWorkflow('release.yml'));
  assert.equal(dockerJob.uses, './.github/workflows/release-product.yml');
  assert.equal(root.jobs.release_node_docker.uses, './.github/workflows/publish-docker.yml');
  assert.match(dockerRequestValue(dockerJob, 'serverVersion'), /needs\.publish_server_runtime\.outputs\.version/u);
  assert.match(dockerRequestValue(dockerJob, 'cliVersion'), /needs\.publish_cli_binaries\.outputs\.version/u);
  const relayBuild = Function('needs', 'inputs', `return (${dockerRequestValue(dockerJob, 'buildRelay').replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`);
  for (const output of ['publish_server', 'changed_ui', 'changed_server', 'changed_shared']) {
    assert.equal(relayBuild({ plan: { outputs: { [output]: 'true' } } }, {}), true,
      `relay embeds fresh server artifacts for ${output}`);
  }
  assert.equal(relayBuild({ plan: { outputs: { publish_server_runtime_needed: 'true' } } }, { validation_profile: 'hotfix' }), true);
  assert.equal(relayBuild({ plan: { outputs: { changed_ui: 'true' } } }, { validation_profile: 'hotfix' }), false,
    'hotfix image scope consumes the admitted server selection');
  for (const output of ['publish_cli', 'changed_cli', 'changed_cli_stack_shared', 'changed_shared']) {
    assert.equal(evaluate(dockerRequestValue(dockerJob, 'buildDevBox'), standardRelease, {
      plan: { outputs: { [output]: 'true' } },
    }), true, output);
  }
  assert.equal(evaluate(dockerRequestValue(dockerJob, 'buildDevBox'), standardRelease, {
    plan: { outputs: { changed_stack: 'true' } },
  }), false, 'a stack-only change leaves dev-box unselected');
});

test('Docker publishes verified immutable inputs before rolling projection', async () => {
  const release = await loadWorkflow('release-channel.yml');
  const dockerJob = YAML.parse(release).jobs.publish_docker;
  for (const dependency of [
    'plan', 'verify_candidates', 'publish_cli_binaries',
    'publish_server_runtime',
  ]) {
    assert.ok(dockerJob.needs.includes(dependency), 'publish_docker must wait for ' + dependency);
  }
  // REL-SPEED-4-1208 #7: immutable Docker inputs are independent of rolling-tag promotion.
  for (const id of ['promote_cli_binaries', 'promote_server_runtime']) {
    assert.ok(!dockerJob.needs.includes(id));
    assert.ok(!dockerJob.if.includes(`needs.${id}.`));
  }
  const needs = Object.fromEntries(dockerJob.needs.map((job) => [job, { result: 'success', outputs: {} }]));
  const canPublish = Function('needs', 'inputs', 'always', `return (${dockerJob.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`);
  const publish = () => canPublish(needs, { force_deploy: true }, () => true);
  assert.equal(publish(), true);
  for (const [artifact, product] of [['cli_binaries', 'cli'], ['server_runtime', 'server']]) {
    const verifier = needs.verify_candidates;
    const verification = `${product}_verified`;
    const output = `publish_${artifact}_needed`;
    needs.plan.outputs[output] = 'true';
    verifier.outputs[verification] = 'false';
    assert.equal(publish(), false, `${product} verification is required when publishing its candidate`);
    verifier.outputs[verification] = 'true';
    assert.equal(publish(), true, `verified immutable ${product} is ready before rolling promotion`);
    needs.plan.outputs[output] = 'false';
    verifier.outputs[verification] = 'false';
    assert.equal(publish(), true, `Docker can reuse the existing ${product} artifact`);
  }
});

test('rolling Docker consumes verified exact candidates through shared channel execution', async () => {
  const docker = YAML.parse(await loadWorkflow('release-channel.yml')).jobs.publish_docker;
  assert.equal(docker.uses, './.github/workflows/release-product.yml');
  assert.ok(docker.needs.includes('verify_release_candidates'));
  assert.match(docker.if, /needs\.verify_release_candidates\.result == 'success'/);
  assert.match(dockerRequestValue(docker, 'serverVersion'), /needs\.publish_server_runtime\.outputs\.version/u);
  assert.match(dockerRequestValue(docker, 'cliVersion'), /needs\.publish_cli_binaries\.outputs\.version/u);
});

test('publish-docker publishes generic hosted images and returns their exact map', async () => {
  const publishDocker = YAML.parse(await loadWorkflow('publish-docker.yml'));
  assert.ok(publishDocker.on.workflow_call.inputs.hosted_services);
  assert.ok(publishDocker.on.workflow_dispatch.inputs.hosted_services);
  assert.equal(publishDocker.on.workflow_call.outputs.hosted_images.value, '${{ jobs.publish.outputs.hosted_images }}');
  assert.equal(publishDocker.jobs.publish.outputs.hosted_images, '${{ steps.images.outputs.hosted_images }}');
  const build = publishDocker.jobs.publish.steps.find((step) => step.id === 'images');
  assert.equal(build?.env?.HOSTED_SERVICES, '${{ inputs.hosted_services }}');
  assert.match(build.run, /--hosted-services "\$HOSTED_SERVICES"/);
  // The webapp image is generic: analytics and Sentry are read at container start, never baked in.
  assert.doesNotMatch(JSON.stringify(build.env), /POSTHOG|SENTRY_DSN/);
});

test('hosted promotions publish before deploying and deploy the publisher exact images', async () => {
  const root = YAML.parse(await loadWorkflow('release.yml'));
  const dockerResult = root.jobs.release_node_docker_result;
  assert.deepEqual(dockerResult.needs, ['release_node_docker']);
  assert.equal(dockerResult.steps[0].env.HOSTED_IMAGES, '${{ needs.release_node_docker.outputs.hosted_images }}');
  const placement = root.jobs.release_node_hosted_deploy;
  assert.equal(placement.environment, 'release-shared');
  const deploy = placement.steps.find((step) => step.env?.HOSTED_IMAGES);
  assert.match(deploy.env.HOSTED_IMAGES, /delivery\.images/u);
  assert.match(deploy.run, /dispatch-hosted-deploy\.mjs --images "\$HOSTED_IMAGES"/u);
  assert.match(deploy.env.DEPLOY_COMPONENT, /delivery\.component/u);
  assert.equal(deploy.env.GH_REPO, '${{ github.repository }}');
  assert.equal(deploy.env.GH_TOKEN, '${{ steps.app_token.outputs.token }}');
  assert.doesNotMatch(JSON.stringify(deploy.env), /DOKPLOY/u);
  assert.equal(placement.steps.find((step) => step.id === 'app_token').with['permission-actions'], 'write');
  assert.doesNotMatch(JSON.stringify(placement), /trigger-webhooks\.mjs/u);
  const sourceSha = 'a'.repeat(40);
  for (const [product, services, registries] of [['hosted-server', 'api,worker', 'ghcr'], ['hosted-ui', 'ui', 'dockerhub,ghcr']]) {
    const { docker } = projectDeliveryGraphInputs({ product, sourceSha, validatedSourceSha: sourceSha, environment: 'production' });
    assert.equal(docker.buildRelay, false);
    assert.equal(docker.buildDevBox, false);
    assert.equal(docker.hostedServices, services);
    assert.equal(docker.registries, registries);
  }
  const autoDeploy = YAML.parse(await loadWorkflow('deploy-on-deploy-branch.yml'));
  assert.ok(autoDeploy.on.push.branches.includes('!deploy/*/server'));
  assert.ok(autoDeploy.on.push.branches.includes('!deploy/*/ui'));
  const manualDeploy = YAML.parse(await loadWorkflow('deploy.yml'));
  assert.ok(manualDeploy.on.workflow_dispatch.inputs.hosted_images);
  assert.ok(manualDeploy.on.workflow_call.inputs.hosted_images);
  const steps = Object.values(manualDeploy.jobs).flatMap((job) => job.steps ?? []);
  const manualImages = steps.find((step) => /deploy-hosted-images\.mjs/.test(step.run ?? ''));
  assert.ok(manualImages);
  assert.match(manualImages.env.DOKPLOY_API_APPLICATION_ID, /inputs\.component == 'server'/);
  assert.match(manualImages.env.DOKPLOY_UI_APPLICATION_ID, /inputs\.component == 'ui'/);
  // Hosted UI deployments use the matching server for production and Alpha.
  assert.equal(manualImages.env.DOKPLOY_UI_SERVER_URL,
    "${{ vars[format('HAPPIER_{0}_SERVER_URL', inputs.environment == 'production' && 'PRODUCTION' || inputs.environment == 'alpha' && 'ALPHA' || 'PREVIEW')] }}");
  const webhooks = steps.find((step) => step.name === 'Trigger deploy webhook(s)');
  assert.match(webhooks.if, /inputs\.component != 'server' && inputs\.component != 'ui'/);
});

test('release deploys the published immutable server runtime, including on resume', async () => {
  const release = YAML.parse(await loadWorkflow('release-channel.yml'));
  const deployServer = release.jobs.deploy_server;
  for (const [publishedVersion, resumedVersion, expected] of [
    ['1.2.3', '1.2.2', '1.2.3'],
    ['', '1.2.2', '1.2.2'],
  ]) {
    assert.equal(evaluate(deployServer.with.server_version, {}, {
      publish_server_runtime: { outputs: { version: publishedVersion } },
      plan: { outputs: { resume_server_version: resumedVersion } },
    }), expected);
  }
  for (const job of [deployServer, release.jobs.deploy_ui]) assert.equal(job.permissions.packages, 'write');
});

// The 2026-12-11 owner ruling excludes the stock N4 relay image from 0.3.
for (const [channel, environment] of [['dev', 'dev'], ['alpha', 'alpha'], ['stable', 'production']]) {
  test(`release plan excludes the stock Iroh relay on ${channel}`, async (t) => {
    const release = YAML.parse(await loadWorkflow('release-channel.yml'));
    const publisher = YAML.parse(await loadWorkflow('publish-docker.yml'));
    const job = release.jobs.publish_docker;
    const changes = classifyChangedPaths(['deploy/iroh-relay/Dockerfile']);
    assert.equal(changes.iroh_relay, true, 'source classification still detects relay edits');
    const needs = Object.fromEntries(job.needs.map((id) => [id, { result: 'success', outputs: {} }]));
    needs.plan.outputs.changed_iroh_relay = String(changes.iroh_relay);

    const forced = { environment, validation_profile: 'integrated', force_deploy: true };
    if (channel !== 'alpha') {
      assert.equal(evaluate(job.if, forced, needs), true, 'the channel still publishes ordinary Docker images');
    }
    const { docker } = projectDeliveryGraphInputs({ product: 'docker', environment });
    assert.equal(Object.keys(docker).some((key) => /iroh/iu.test(key)), false);
    const selected = publisher.on.workflow_call.inputs.build_iroh_relay?.default ?? false;
    assert.equal(selected, false);
    assert.equal(publisher.on.workflow_dispatch.inputs.build_iroh_relay, undefined);

    if (channel === 'stable') {
      const projection = release.jobs.release_status.steps.find((step) => step.env?.REQUEST_DOCKER);
      for (const validation_profile of ['integrated', 'hotfix']) {
        const inputs = { environment, validation_profile, force_deploy: false };
        assert.equal(evaluate(job.if, inputs, needs), false, validation_profile);
        assert.equal(evaluate(projection.env.REQUEST_DOCKER, inputs, needs), false, validation_profile);
      }
    }
    t.diagnostic(`release plan dry run: ${channel} iroh-relay=${selected}`);
  });
}

test('SQLite helper publication follows its release planner decision', async () => {
  const publishDocker = YAML.parse(await loadWorkflow('publish-docker.yml'));
  const release = YAML.parse(await loadWorkflow('release-channel.yml'));
  const plan = YAML.parse(await loadWorkflow('release-channel-plan.yml'));
  const publication = publishDocker.jobs.publish.steps.find((step) => step.id === 'images');

  assert.equal(publishDocker.on.workflow_call.inputs.build_sqlite_helper.default, false);
  assert.equal(publishDocker.on.workflow_dispatch.inputs.build_sqlite_helper.default, false);
  assert.equal(plan.jobs.plan.outputs.changed_sqlite_helper, '${{ steps.plan.outputs.changed_sqlite_helper }}');
  const job = release.jobs.publish_docker;
  assert.equal(evaluate(dockerRequestValue(job, 'buildSqliteHelper'), { environment: 'dev' }), true);
  const alpha = await readFile(join(repoRoot, 'scripts/pipeline/release/release-alpha.mjs'), 'utf8');
  assert.match(alpha, /executeHostedDelivery\(\{[\s\S]*?product: 'docker',[\s\S]*?buildSqliteHelper: true/u);
  assert.equal(evaluate(dockerRequestValue(job, 'buildSqliteHelper'), { environment: 'production' }, {
    plan: { outputs: { changed_sqlite_helper: 'true' } },
  }), true);
  assert.equal(publication.env.BUILD_SQLITE_HELPER, '${{ inputs.build_sqlite_helper }}');
  assert.ok(publication.run.includes('--build-sqlite-helper "$BUILD_SQLITE_HELPER"'));
});

test('Docker publishing installs and builds its release-runtime dependency', async () => {
  const publishDocker = await loadWorkflow('publish-docker.yml');
  assert.match(
    publishDocker,
    /Install trusted publisher dependencies[\s\S]*?HAPPIER_INSTALL_SCOPE:\s*["']release-runtime["'][\s\S]*?uses:\s*\.\/\.github\/actions\/install-pnpm-dependencies/,
    'publish-docker should install the trusted release-runtime workspace imported by its publisher',
  );
  assert.match(
    publishDocker,
    /Install trusted publisher dependencies[\s\S]*?Build & push images \(trusted pipeline\)/,
    'the release-runtime dependency must be available before Docker artifact resolution starts',
  );
});

test('Docker candidate source is prepared without release or registry secrets', async () => {
  const workflow = YAML.parse(await loadWorkflow('publish-docker.yml'));
  const jobs = workflow.jobs;
  const guard = jobs.trusted_ref_guard;
  const actorGuard = jobs.release_actor_guard;
  const candidate = jobs.prepare_candidate;

  assert.ok(guard, 'Docker publishing must reject untrusted called-workflow control refs');
  assert.deepEqual(actorGuard.needs, ['trusted_ref_guard']);
  const actorControlCheckout = actorGuard.steps.find(
    (step) => step.name === 'Checkout trusted workflow control bytes',
  );
  assert.equal(actorControlCheckout?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(actorControlCheckout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(actorControlCheckout?.with?.['persist-credentials'], false);
  assert.ok(candidate, 'Docker publishing must prepare candidate source outside the privileged publisher');
  assert.equal(candidate.environment, undefined);
  assert.deepEqual(candidate.permissions, { contents: 'read' });
  assert.deepEqual(candidate.needs, ['release_actor_guard', 'trusted_ref_guard']);
  assert.doesNotMatch(
    JSON.stringify(candidate),
    /DOCKERHUB_TOKEN|GHCR_PAT|GHCR_TOKEN|RELEASE_BOT_PRIVATE_KEY|create-github-app-token|environment:/,
  );

  const controlCheckout = candidate.steps.find((step) => step.name === 'Checkout trusted workflow control bytes');
  assert.equal(controlCheckout?.uses, 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
  assert.equal(controlCheckout?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(controlCheckout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(controlCheckout?.with?.['persist-credentials'], false);

  const sourceCheckout = candidate.steps.find((step) => step.name === 'Checkout exact candidate source as inert data');
  assert.equal(sourceCheckout?.uses, 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
  assert.equal(sourceCheckout?.with?.path, '.candidate-source');
  assert.equal(sourceCheckout?.with?.repository, '${{ job.workflow_repository }}');
  assert.notEqual(sourceCheckout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(sourceCheckout?.with?.['persist-credentials'], false);
  assert.match(JSON.stringify(candidate), /actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9/);
});

test('Docker publication requires exact artifact versions for every selected image', async () => {
  const workflow = YAML.parse(await loadWorkflow('publish-docker.yml'));
  const guard = workflow.jobs?.prepare_candidate;
  assert.ok(guard, 'expected the secret-free Docker admission guard');

  const serialized = JSON.stringify(guard);
  assert.match(serialized, /inputs\.build_relay/);
  assert.match(serialized, /inputs\.server_version/);
  assert.match(serialized, /inputs\.build_dev_box/);
  assert.match(serialized, /inputs\.cli_version/);
  assert.match(serialized, /server artifact version is required/i);
  assert.match(serialized, /CLI artifact version is required/i);
});

test('Docker registry publisher executes trusted control only and consumes the exact candidate artifact as data', async () => {
  const workflow = YAML.parse(await loadWorkflow('publish-docker.yml'));
  const jobs = workflow.jobs;
  const publish = jobs.publish;

  assert.ok(publish);
  assert.deepEqual(publish.needs, ['prepare_candidate']);
  assert.equal(publish.environment, 'release-shared');
  assert.deepEqual(publish.permissions, { contents: 'read', packages: 'write' });

  const controlCheckout = publish.steps.find((step) => step.name === 'Checkout trusted workflow control bytes');
  assert.equal(controlCheckout?.uses, 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
  assert.equal(controlCheckout?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(controlCheckout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(controlCheckout?.with?.['persist-credentials'], false);

  const appToken = publish.steps.find((step) => step.name === 'Create GitHub App token');
  assert.equal(appToken?.uses, 'actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc');
  assert.equal(appToken?.with?.owner, '${{ github.repository_owner }}');
  assert.equal(appToken?.with?.repositories, '${{ github.event.repository.name }}');
  assert.equal(appToken?.with?.['permission-contents'], 'read');

  const serialized = JSON.stringify(publish);
  assert.match(serialized, /actions\/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333/);
  assert.match(serialized, /needs\.prepare_candidate\.outputs\.source_sha/);
  assert.doesNotMatch(serialized, /"uses":"\.\/\.candidate-source/);
  assert.doesNotMatch(serialized, /node \.candidate-source|pnpm --dir \.candidate-source/);

  const publisher = publish.steps.find((step) => step.name === 'Build & push images (trusted pipeline)');
  assert.equal(publisher?.['working-directory'], '.candidate-source');
  assert.match(publisher?.run ?? '', /node "\$GITHUB_WORKSPACE\/scripts\/pipeline\/docker\/publish-images\.mjs"/);
  assert.match(publisher?.run ?? '', /--sha "\$SOURCE_SHA"/);
  assert.doesNotMatch(publisher?.run ?? '', /\$\{\{\s*inputs\./);

  for (const step of publish.steps) {
    if (typeof step.run === 'string') {
      assert.doesNotMatch(step.run, /\$\{\{\s*inputs\./, `${step.name ?? 'run'} interpolates input into shell`);
    }
  }
  for (const [jobName, job] of Object.entries(jobs)) {
    for (const step of job.steps ?? []) {
      if (typeof step.run === 'string') {
        assert.doesNotMatch(step.run, /\$\{\{\s*inputs\./, `${jobName}/${step.name ?? 'run'} interpolates input into shell`);
      }
    }
  }
});
