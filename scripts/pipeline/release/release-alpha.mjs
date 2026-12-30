import { execFileSync } from 'node:child_process';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runServerMigrationConsolidationAdmission } from '../../release/server-migration-consolidation-admission.mjs';
import { createGitHubCommand } from '../deploy/dispatch-and-await-run.mjs';
import { classifyReleaseValidationRisks, parseReleaseVerificationRisks } from '../release-validation/release-risk.mjs';
import { CANDIDATE_VERSION_PRODUCTS } from './lib/rolling-version-allocation.mjs';
import { isAlphaSourceBranch, resolvePublicReleaseSourceRef, resolveRollingReleaseTagSuffix } from './lib/public-release-rings.mjs';
import { projectReleaseStatus, renderReleaseStatusMarkdown } from './project-release-status.mjs';
import { selectNpmGraphTargets } from './release-npm-node.mjs';
import { parsePublicSdkReleaseApproval } from './validate-release-dispatch.mjs';
import { executeHostedDelivery, executeHostedNpm, executeHostedProduct } from './run-release-operation.mjs';

const channel = 'alpha';
const sourceRef = resolvePublicReleaseSourceRef(channel);
const tagSuffix = resolveRollingReleaseTagSuffix(channel);
const products = CANDIDATE_VERSION_PRODUCTS;
const repository = 'happier-dev/happier';
const workflow = '.github/workflows/nightly-alpha.yml';
const shaPattern = /^[a-f0-9]{40}$/u;
const git = (args, cwd = process.cwd()) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function assertAlphaControl(env) {
  if (env.GITHUB_REPOSITORY !== repository || env.WORKFLOW_REPOSITORY !== repository
      || env.GITHUB_WORKFLOW_REF !== `${repository}/${workflow}@refs/heads/${sourceRef}`
      || env.GITHUB_REF !== `refs/heads/${sourceRef}` || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
      || env.GITHUB_ACTOR !== env.GITHUB_TRIGGERING_ACTOR || !shaPattern.test(env.CONTROL_SHA)) {
    throw new Error('[release] alpha requires trusted v0.3 workflow control and its admitted actor');
  }
}

function rollingTags() {
  return products.map((product) => `refs/tags/${product}-${tagSuffix}`);
}

export async function checkAlphaPublication({ sourceSha, resumeRunId, read, readTags }) {
  if (resumeRunId) return { needed: true };
  const path = `repos/${repository}/actions/workflows/nightly-alpha.yml/runs`;
  const pages = JSON.parse(await read(['api', '--paginate', '--slurp', '--method', 'GET', path,
    '-f', `branch=${sourceRef}`, '-f', `head_sha=${sourceSha}`, '-f', 'status=success']).catch(() => '[]'));
  const prior = pages.flatMap(({ workflow_runs }) => workflow_runs)
    .find((run) => run.head_sha === sourceSha && run.head_branch === sourceRef
      && run.conclusion === 'success' && run.event === 'workflow_dispatch' && run.path === workflow
      && run.display_title !== 'Alpha rehearsal');
  if (!prior) return { needed: true };
  const tags = rollingTags();
  const refs = await readTags(tags.flatMap((tag) => [tag, `${tag}^{}`])).catch(() => new Map());
  return {
    needed: !tags.every((tag) => (refs.get(`${tag}^{}`) ?? refs.get(tag)) === sourceSha),
    priorRunId: prior.id,
  };
}

/** The commit to release: the workflow's own commit on v0.3, or the tip of a candidate branch cut from v0.3. */
export function resolveAlphaSource({ branch, controlSha, resumeSha = '', cwd = process.cwd() }) {
  if (!isAlphaSourceBranch(branch)) throw new Error(`[release] alpha source must be ${sourceRef} or a candidate/ branch`);
  if (branch === sourceRef) return resumeSha || controlSha;
  const sourceSha = resumeSha || git(['rev-parse', `refs/remotes/origin/${branch}^{commit}`], cwd);
  // Every line shares old history with v0.3; a cut from v0.3 shares a commit that the 0.2 line does not have.
  const cut = git(['merge-base', `refs/remotes/origin/${sourceRef}`, sourceSha], cwd);
  if (git(['rev-list', '--max-count=1', cut, '--not', 'refs/remotes/origin/dev'], cwd) !== cut) {
    throw new Error(`[release] ${branch} must start from a commit of ${sourceRef}`);
  }
  return sourceSha;
}

async function prepareAlpha(env) {
  parsePublicSdkReleaseApproval(env.PUBLIC_SDK_RELEASE_APPROVAL);
  const rehearsal = env.REHEARSAL === 'true';
  if (rehearsal && env.RESUME_RUN_ID) throw new Error('[release] alpha rehearsal requires a fresh run');
  const sourceSha = resolveAlphaSource({ branch: env.SOURCE_REF, controlSha: env.CONTROL_SHA, resumeSha: env.RESUME_SOURCE_SHA });
  if (!shaPattern.test(sourceSha)) throw new Error('[release] alpha source SHA is invalid');
  const read = createGitHubCommand(env);
  const decision = rehearsal ? { needed: true } : await checkAlphaPublication({ sourceSha, resumeRunId: env.RESUME_RUN_ID, read,
    readTags: async (refs) => new Map(git(['ls-remote', 'origin', ...refs]).split('\n').filter(Boolean)
      .map((line) => line.split('\t').reverse())) });
  if (!decision.needed) {
    await appendFile(env.GITHUB_STEP_SUMMARY,
      `Alpha ${sourceSha} is already current on all rolling tags after run ${decision.priorRunId}.\n`);
    return { source_sha: sourceSha, release_needed: false };
  }

  // Read the admitted Git tree, including on resume, without executing its scripts.
  await runServerMigrationConsolidationAdmission(['--candidate-ref', sourceSha, '--summary-file', env.GITHUB_STEP_SUMMARY]);
  if (env.RESUME_VERIFICATION_RISKS) {
    return { source_sha: sourceSha, release_needed: true, rehearsal,
      verification_risks: parseReleaseVerificationRisks(JSON.parse(env.RESUME_VERIFICATION_RISKS)) };
  }
  const webTag = `refs/tags/ui-web-${tagSuffix}`;
  const base = git(['tag', '--list', `ui-web-${tagSuffix}`])
    ? git(['rev-parse', `${webTag}^{commit}`])
    : git(['rev-list', '--max-parents=0', sourceSha]).split('\n').at(-1);
  const risks = classifyReleaseValidationRisks(git(['diff', '--name-only', `${base}..${sourceSha}`]).split('\n'));
  return {
    source_sha: sourceSha, release_needed: true, rehearsal,
    verification_risks: parseReleaseVerificationRisks(risks),
  };
}

async function writeAlphaStatus(facts, sourceSha, env) {
  const status = projectReleaseStatus('standard', {
    RELEASE_RUN: env.GITHUB_RUN_ID, RELEASE_RUN_URL: `https://github.com/${repository}/actions/runs/${env.GITHUB_RUN_ID}`,
    RELEASE_RUN_NAME: 'NIGHTLY — Alpha Releases', RELEASE_CHANNEL: channel, SOURCE_SHA: sourceSha,
    VERIFICATION_PROFILE: 'integrated', REQUEST_DOCKER: 'true', REQUEST_NPM: 'true',
    ...Object.fromEntries(products.map((product) => [`REQUEST_${outputKey(product).toUpperCase()}`, 'true'])),
    ...facts,
  });
  await writeFile(join(env.RUNNER_TEMP, 'release-status.json'), `${JSON.stringify(status, null, 2)}\n`);
  return status;
}

/**
 * A cancelled run never reaches its final status. This record from its start names the source, so the run can be
 * resumed; its publication runs then say which versions exist. The final status replaces it.
 */
export async function recordAlphaStart({ source_sha: sourceSha, verification_risks: risks }, env) {
  const versions = JSON.parse(env.RESUME_VERSIONS || '{}');
  const completed = JSON.parse(env.RESUME_COMPLETION || '{}');
  await writeAlphaStatus({
    VERIFICATION_RISKS_JSON: JSON.stringify(risks),
    CANDIDATE_RESULT: 'pending', IMMUTABLE_VERIFICATION_RESULT: 'pending', RELEASE_VERIFY_RESULT: 'pending',
    ...Object.fromEntries(products.flatMap((product) => {
      const key = outputKey(product).toUpperCase();
      return [[`${key}_CANDIDATE_RESULT`, versions[product] ? 'success' : 'pending'],
        [`${key}_VERSION`, versions[product] ?? ''], [`${key}_RESULT`, 'pending']];
    })),
    DOCKER_RESULT: 'pending', DOCKER_RESUME_COMPLETE: String(completed.docker === true),
    NPM_RESULT: 'pending', NPM_RESUME_COMPLETE: String(completed.npm === true),
    PUBLIC_SDK_REFUSAL: completed.publicSdkRefusal,
  }, sourceSha, env);
}

async function settleAlphaProducts(execute, selectedProducts = products) {
  const results = await Promise.allSettled(selectedProducts.map(async (product) => execute(product)));
  return Object.fromEntries(results.map((result, index) => {
    const product = selectedProducts[index];
    if (result.status === 'fulfilled') return [product, result.value];
    console.error(`[release] alpha ${product}: ${result.reason.message}`);
    return [product, { result: 'failure' }];
  }));
}

const outputKey = (product) => product.replace('-', '_');

function requestFromEnvironment(env) {
  return {
    ...JSON.parse(env.ALPHA_RELEASE_EVIDENCE),
    sourceSha: env.SOURCE_SHA, plannedSourceSha: env.SOURCE_SHA, sourceContractsResult: env.SOURCE_CONTRACTS_RESULT,
    selected: true, dryRun: false, releaseMessage: 'Automated nightly alpha release.',
    rehearsal: env.REHEARSAL === 'true',
    environment: channel, repository, controlSha: env.CONTROL_SHA, controlRef: sourceRef,
    parentRunId: env.GITHUB_RUN_ID, resumeRunId: env.RESUME_RUN_ID,
  };
}

async function runCandidates(request, env) {
  if (request.rehearsal) {
    const builds = await settleAlphaProducts(async (product) => {
      const input = { ...request, product };
      const results = product === 'docker'
        ? await executeHostedDelivery(input, env)
        : await executeHostedProduct({ ...input, phase: 'candidate' }, env);
      return { result: 'success', run: results[`${product}:build`].run.url };
    }, [...products, 'docker']);
    await appendFile(env.GITHUB_STEP_SUMMARY, ['### Alpha rehearsal', '',
      ...Object.entries(builds).map(([product, build]) => build.run
        ? `- ${product}: [built](${build.run})` : `- ${product}: ${build.result}`), '',
    ].join('\n'));
    const failed = Object.entries(builds).filter(([, build]) => build.result === 'failure').map(([product]) => product);
    if (failed.length) throw new Error(`[release] alpha rehearsal builds failed: ${failed.join(', ')}`);
    return {};
  }
  const resumeVersions = JSON.parse(env.RESUME_VERSIONS || '{}');
  const verifiedVersions = JSON.parse(env.RESUME_VERIFIED_VERSIONS || '{}');
  const candidates = await settleAlphaProducts(async (product) => {
    const resumeVersion = resumeVersions[product];
    const resumeVerified = Boolean(resumeVersion && verifiedVersions[product] === resumeVersion);
    const results = await executeHostedProduct({ ...request, product, phase: 'candidate', resumeVerified, resumeVersion }, env);
    const verified = results[`${product}:verify`];
    return { result: 'success', version: verified.version,
      buildRunId: results[`${product}:build`]?.run?.id, publicationRunId: results[`${product}:publish`]?.run?.id };
  });
  const cli = candidates.cli;
  return {
    candidates, cli_build_run_id: cli.buildRunId ?? '', cli_publication_run_id: cli.publicationRunId ?? '',
    graph_verified_versions: Object.fromEntries(products.filter((product) => candidates[product].version)
      .map((product) => [product, candidates[product].version])),
  };
}

async function finalizeAlpha(request, env) {
  const candidates = JSON.parse(env.ALPHA_CANDIDATES || '{}');
  const verified = JSON.parse(env.ALPHA_VERIFIED_PRODUCTS);
  const completed = JSON.parse(env.ALPHA_RESUME_COMPLETION);
  const allVerified = products.every((product) => candidates[product]?.version && verified[product] === 'true');
  const rolling = settleAlphaProducts(async (product) => {
    const resumeVersion = candidates[product]?.version;
    if (!resumeVersion || verified[product] !== 'true') return { result: 'skipped' };
    if (!completed[product]) {
      await executeHostedProduct({ ...request, product, phase: 'promote', resumeVersion, resumeVerified: true }, env);
    }
    return { result: 'success' };
  });

  async function publish(product, execute) {
    if (!allVerified) return 'skipped';
    if (completed[product]) return 'success';
    try {
      await execute();
      return 'success';
    } catch (error) {
      console.error(`[release] alpha ${product}: ${error.message}`);
      return 'failure';
    }
  }

  // Publishers check that the admitted commit is on the branch it was released from.
  const promotionSourceRef = env.SOURCE_REF || sourceRef;
  const plan = { source_ref: promotionSourceRef };
  let sdkRefusal = completed.publicSdkRefusal || '';
  const { pluginSdk, sdk } = parsePublicSdkReleaseApproval(env.PUBLIC_SDK_RELEASE_APPROVAL);
  const npm = publish('npm', async () => {
    const results = await executeHostedNpm({ ...request, plan,
      approvePublicSdkRelease: env.APPROVE_PUBLIC_SDK_RELEASE === 'true', publicSdkApproval: { pluginSdk, sdk },
      candidates: { cli: { version: candidates.cli.version, sourceSha: request.sourceSha, verified: true } },
      targets: selectNpmGraphTargets({ plan, environment: channel }), launcherRunId: candidates.cli.buildRunId || candidates.stack.buildRunId,
    }, env);
    sdkRefusal = results['npm:publish'].npm.public_sdk_refusal || '';
  });
  const docker = publish('docker', () => executeHostedDelivery({ ...request, product: 'docker',
    promotionSourceRef, cliVersion: candidates.cli.version, serverVersion: candidates.server.version,
    pushLatest: false, buildRelay: true, buildDevBox: true, buildSqliteHelper: true,
  }, env));

  const [promotions, npmResult, dockerResult] = await Promise.all([rolling, npm, docker]);
  let releaseVerifyResult = 'skipped';
  if (products.every((product) => promotions[product].result === 'success')
      && npmResult === 'success' && dockerResult === 'success') {
    try {
      const { main: verifyReleaseIdentity } = await import('./verify-release-candidate-identity.mjs');
      await verifyReleaseIdentity([
        '--repository', repository, '--channel', channel, '--candidate-source-sha', request.sourceSha,
        '--candidate-build-run-id', request.parentRunId, '--publication-run-id', request.parentRunId,
        '--current-run-id', request.parentRunId, '--derive-targets', 'true', '--verify-channel-ref', 'false',
        ...products.flatMap((product) => [`--verify-${product}-release`, 'true',
          ...(product === 'ui-web' ? [] : [`--retained-${product}-version`, candidates[product].version])]),
      ], { ...env, GITHUB_TOKEN: env.GH_TOKEN });
      releaseVerifyResult = 'success';
    } catch (error) {
      console.error(`[release] alpha post-promotion identity: ${error.message}`);
      releaseVerifyResult = 'failure';
    }
  }

  const status = await writeAlphaStatus({
    VERIFICATION_RISKS_JSON: env.ALPHA_VERIFICATION_RISKS,
    SOURCE_MYSQL_RESULT: request.gates.mysql, SOURCE_PLATFORM_RESULT: request.gates.platform,
    SOURCE_TRUST_ROOTS_RESULT: request.gates.trustRoots,
    CANDIDATE_RESULT: 'success', IMMUTABLE_VERIFICATION_RESULT: allVerified ? 'success' : 'failure',
    ...Object.fromEntries(products.flatMap((product) => {
      const key = outputKey(product).toUpperCase();
      return [[`${key}_CANDIDATE_RESULT`, candidates[product]?.result ?? 'skipped'],
        [`${key}_VERSION`, candidates[product]?.version ?? ''],
        [`${product === 'stack' ? 'HSTACK' : key}_RESUME_VERIFIED`, verified[product]],
        [`${key}_RESULT`, promotions[product].result]];
    })),
    DOCKER_RESULT: dockerResult, NPM_RESULT: npmResult, RELEASE_VERIFY_RESULT: releaseVerifyResult,
    PUBLIC_SDK_REFUSAL: sdkRefusal,
  }, request.sourceSha, env);
  await appendFile(env.GITHUB_STEP_SUMMARY, renderReleaseStatusMarkdown(status, 'standard'));
  if (sdkRefusal) await appendFile(env.GITHUB_STEP_SUMMARY, `\nSDK packages **not published**: ${sdkRefusal}\n`);
  if (!['complete', 'published'].includes(status.terminal)) throw new Error(`[release] alpha ended ${status.terminal}`);
  if (sdkRefusal) throw new Error(`[release] alpha published without its SDK packages: ${sdkRefusal}`);
}

export async function main([phase], env = process.env) {
  assertAlphaControl(env);
  if (phase === 'finalize') return finalizeAlpha(requestFromEnvironment(env), env);
  const values = phase === 'prepare' ? await prepareAlpha(env)
    : phase === 'candidates' ? await runCandidates(requestFromEnvironment(env), env) : null;
  if (!values) throw new Error('[release] alpha phase must be prepare, candidates or finalize');
  if (phase === 'prepare' && values.release_needed && !values.rehearsal) await recordAlphaStart(values, env);
  await appendFile(env.GITHUB_OUTPUT, Object.entries(values).map(([name, value]) =>
    `${name}=${typeof value === 'object' ? JSON.stringify(value) : value}\n`).join(''));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
