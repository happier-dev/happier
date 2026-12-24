import { appendFile, readFile, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createGitHubCommand, dispatchAndAwaitRun } from '../deploy/dispatch-and-await-run.mjs';
import { mintReleaseAppToken } from '../github/mint-release-app-token.mjs';
import { isPublicDockerNode } from './release-graph.mjs';
import { verifyLoadedReleaseRevision } from './verify-loaded-release-revision.mjs';

export async function dispatchReleaseDeploy(node, { admitted, out, onRun }, transport) {
  const component = node.id.split(':')[1];
  const { environment, repository, sourceSha } = admitted;
  const options = { ...transport, onRun };
  const hostedRun = node.workflow === 'deploy.yml'
    ? await dispatchAndAwaitRun(node.workflow, {
      environment, component, confirm: `deploy ${environment} ${component}`,
      hosted_images: JSON.stringify(out(`docker:hosted-${component}`).images),
    }, { ...options, repository, ref: `deploy/${environment}/${component}` })
    : await dispatchAndAwaitRun(node.workflow, {
      environment, source_ref: sourceSha, allow_cross_promote: 'true',
      ...(component === 'website' && { bump: 'none' }),
    }, { ...options, repository, ref: admitted.workflowRef ?? 'dev' });
  return { [node.id]: { sourceSha, hostedRun } };
}

export async function executeDockerNode(node, { admitted, channel, dir, candidate, run, credentials }) {
  const { sourceSha, repository, versions } = admitted;
  const publicRelease = isPublicDockerNode(node);
  const services = publicRelease ? '' : node.id === 'docker:hosted-server' ? 'api,worker' : 'ui';
  const imagesFile = join(dir, 'images.json');
  const cwd = await candidate({ archive: true });
  const products = node.products ?? Object.keys(versions);
  const buildRelay = publicRelease && products.includes('server');
  const buildDevBox = publicRelease && products.includes('cli');
  const githubEnv = { ...credentials.env, GH_REPO: repository, GITHUB_OUTPUT: '' };
  await run('docker/publish-images', [
    '--channel', channel, '--sha', sourceSha, '--registries', services === 'api,worker' ? 'ghcr' : 'dockerhub,ghcr',
    '--push-latest', String(channel !== 'dev'), '--build-relay', String(buildRelay),
    '--build-dev-box', String(buildDevBox), '--hosted-services', services, '--result-file', imagesFile,
  ], { cwd, env: {
    ...githubEnv,
    HAPPIER_DOCKER_SERVER_VERSION: buildRelay || services === 'api,worker' ? versions.server : '',
    HAPPIER_DOCKER_CLI_VERSION: buildDevBox ? versions.cli : '',
  }, secretValues: credentials.secretValues });
  if (publicRelease && channel !== 'dev') {
    for (const [image, selected] of [['relay-server', buildRelay], ['dev-box', buildDevBox]]) {
      if (selected) await copyFile(join(cwd, 'docker/dockerhub', `${image}.md`), join(dir, `${image}.md`));
    }
  }
  return { sourceSha, images: JSON.parse(await readFile(imagesFile, 'utf8')) };
}

export async function executeDeployRef(component, { admitted, run, credentials }) {
  const { sourceSha, environment } = admitted;
  const { env } = credentials;
  if (component === 'server') {
    // The rollout guard compares ancestors of the exact server candidate.
    const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { env, encoding: 'utf8' }).trim() === 'true';
    execFileSync('git', ['fetch', '--no-tags', ...(shallow ? ['--unshallow'] : []), 'origin', sourceSha], { env, stdio: 'pipe' });
    await run('github/enforce-server-runtime-activity-rollout', [
      '--rollout-stage', env.RUNTIME_ACTIVITY_ROLLOUT_STAGE ?? '', '--candidate-sha', sourceSha,
      '--minimum-fence-sha', env.RUNTIME_ACTIVITY_MINIMUM_FENCE_SHA ?? '', '--r2-drained-sha', env.RUNTIME_ACTIVITY_R2_DRAINED_SHA ?? '',
    ], credentials);
  }
  await run('github/promote-deploy-branch', [
    '--deploy-environment', environment, '--component', component, '--sha', sourceSha,
    '--summary-file', env.GITHUB_STEP_SUMMARY ?? '',
  ], credentials);
}

export async function verifyServerDeployment({ sourceSha, env }) {
  const url = env.SERVER_API_VERSION_URL;
  if (url) return verifyLoadedReleaseRevision({ url, expectedSourceSha: sourceSha });
  const note = 'Server deployment accepted. No canonical API version URL is configured, so the loaded revision could not be observed.';
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, note + '\n');
  return { sourceSha, observed: false };
}

export async function publishHomebrew({ admitted, dir, run, credentials }) {
  const { repository, sourceSha, versions } = admitted;
  const env = credentials.env;
  const tap = env.HOMEBREW_TAP_REPO_NAME;
  const version = versions.cli;
  if (!tap) return { sourceSha, skipped: true };
  await run('release/render-homebrew-packages', ['--cli-version', version, '--repo', repository, '--out-dir', dir], credentials);
  const tapRepository = `${repository.split('/')[0]}/${tap}`;
  const { token } = await mintReleaseAppToken(tapRepository, env, 'write', { actions: null });
  const request = createGitHubCommand({ ...env, GH_TOKEN: token });
  const route = `repos/${tapRepository}/contents/Formula/happier.rb`;
  const formula = await readFile(join(dir, 'Formula/happier.rb'));
  let existing;
  try {
    existing = JSON.parse(await request(['api', route]));
  } catch (error) {
    if (!/HTTP 404\b/u.test(error.stderr ?? error.message)) throw error;
  }
  if (existing && formula.equals(Buffer.from(existing.content, 'base64'))) return { sourceSha, version };
  const response = JSON.parse(await request(['api', '--method', 'PUT', route, '--input', '-'], JSON.stringify({
    message: `happier ${version}`, content: formula.toString('base64'), ...(existing && { sha: existing.sha }),
  })));
  return { sourceSha, version, url: response.commit.html_url };
}
