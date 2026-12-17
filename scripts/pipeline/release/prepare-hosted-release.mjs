import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { awaitHostedRun } from '../deploy/dispatch-and-await-run.mjs';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { admitHostedReleaseDispatch, RELEASE_CONTROL_BRANCHES, validateReleaseDispatchFromEnvironment, validateReleaseEntryInputs } from './validate-release-dispatch.mjs';
import { resolveNormalReleaseProfile } from '../release-validation/resolve-profile.mjs';
import { analyzeHotfixRelease } from './analyze-release-change.mjs';
import { resolveDevReleasePlanningRefs } from './lib/release-planning-remote-refs.mjs';

export function hostedReleaseIdentityFromEnvironment(env) {
  const inputs = JSON.parse(env.INPUTS ?? '{}');
  const scheduled = env.GITHUB_EVENT_NAME === 'schedule';
  const dev = scheduled || inputs.channel === 'dev';
  const nightly = scheduled || (env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_REF_NAME === 'dev'
    && dev && !inputs.source_ref && !inputs.ci_run_id && !inputs.resume_run_id);
  return {
    repository: env.GITHUB_REPOSITORY,
    environment: dev ? 'dev' : inputs.environment,
    sourceSha: dev ? inputs.source_ref : inputs.authorized_promotion_source_sha,
    operationId: inputs.hmaint_operation_id, nightly, inputs,
    dryRun: inputs.dry_run === true || inputs.dry_run === 'true',
  };
}

export function hostedReleaseRequestFromEnvironment(env) {
  const identity = hostedReleaseIdentityFromEnvironment(env);
  const { inputs } = identity;
  const dev = identity.environment === 'dev';
  return {
    ...identity,
    profile: dev ? 'integrated' : resolveNormalReleaseProfile(inputs.validation_profile).profile,
    deployTargets: dev ? ['cli', 'stack', 'server_runner', 'ui'] : undefined,
    workflowRef: env.GITHUB_REF_NAME, controlSha: env.CONTROL_SHA,
    ciRunId: inputs.ci_run_id, resumeRunId: inputs.resume_run_id,
    releaseNotesId: inputs.release_notes_id, syncDev: !env.RELEASE_SYNC_DEV_FROM_MAIN || env.RELEASE_SYNC_DEV_FROM_MAIN === 'true',
  };
}

function dispatchEnvironment(request, env) {
  return { ...env,
    ...Object.fromEntries(Object.entries(request.inputs).map(([key, value]) => [key.toUpperCase(), String(value)])),
    VALIDATION_PROFILE: request.profile,
  };
}

async function analyzeHostedHotfix(env, repoRoot) {
  const request = hostedReleaseRequestFromEnvironment(env);
  validateReleaseEntryInputs(request.inputs);
  if (request.profile !== 'hotfix') throw new Error('[release] isolated hotfix analysis requires the hotfix profile');
  const dispatch = validateReleaseDispatchFromEnvironment(dispatchEnvironment(request, env));
  const { sha } = await resolveAuthorizedReleaseSource({
    repoRoot, remoteUrl: 'origin', sourceRef: dispatch.sourceRef, authorizedSha: dispatch.sourceRef, allowSourceAncestor: true,
  });
  const { base, head, hotfixScope } = await analyzeHotfixRelease({
    repositoryRoot: repoRoot, baseRef: dispatch.baseRef, head: sha, repository: request.repository,
  });
  return { baseRef: dispatch.baseRef, base, head, hotfixScope };
}

export async function prepareHostedRelease(request, { repoRoot, graph, legacy, env = process.env }) {
  const { inputs, repository, environment, nightly } = request;
  if (env.GITHUB_EVENT_NAME !== 'schedule') validateReleaseEntryInputs(inputs);
  if (environment !== 'dev') {
    const dispatch = admitHostedReleaseDispatch(dispatchEnvironment(request, env), {
      repositoryRoot: repoRoot, hotfixAnalysis: env.HOTFIX_ANALYSIS,
    });
    return { ...request, dispatch, sourceSha: request.sourceSha || graph?.sourceSha || legacy?.sourceSha
      || (await resolveAuthorizedReleaseSource({ repoRoot, sourceRef: dispatch.sourceRef, remoteUrl: 'origin' })).sha };
  }

  const gh = (...args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', env, maxBuffer: Infinity }));
  if (nightly && gh('--paginate', '--slurp',
    `repos/${repository}/actions/workflows/release.yml/runs?status=in_progress&per_page=100`)
    .some((page) => page.workflow_runs.some(({ id, display_title }) =>
      String(id) !== env.GITHUB_RUN_ID && display_title.startsWith('RELEASE — Publish')))) {
    return { skip: 'Nightly skipped because a release is in progress.' };
  }
  let devPlanningRefs = nightly ? resolveDevReleasePlanningRefs(repoRoot) : undefined;
  const resumeSource = graph?.sourceSha ?? legacy?.sourceSha;
  if (request.sourceSha && resumeSource && request.sourceSha !== resumeSource) {
    throw new Error('[release] resume source does not match the requested dev source');
  }
  let sourceSha = graph?.sourceSha || legacy?.sourceSha || request.sourceSha;
  let ciRunId = request.ciRunId || (graph?.run.ciRunId && String(graph.run.ciRunId));
  if (nightly && !ciRunId && (!sourceSha || sourceSha === devPlanningRefs.head)) {
    const head = devPlanningRefs.head;
    const { workflow_runs: runs } = gh(
      `repos/${repository}/actions/workflows/tests.yml/runs?branch=dev&event=push&head_sha=${head}&per_page=100`);
    const [active] = runs.filter((run) => run.head_sha === head && run.head_branch === 'dev' && run.event === 'push'
      && ['queued', 'in_progress', 'pending', 'requested', 'waiting'].includes(run.status))
      .sort((a, b) => b.id - a.id);
    if (active) {
      await awaitHostedRun({ id: active.id, url: `https://github.com/${repository}/actions/runs/${active.id}`,
        sourceSha: head }, { repository, env });
      sourceSha = head;
      ciRunId = String(active.id);
    }
  }
  if (!ciRunId) {
    const { workflow_runs: runs } = gh(
      `repos/${repository}/actions/workflows/tests.yml/runs?branch=dev&event=push&status=success${sourceSha ? `&head_sha=${sourceSha}` : ''}&per_page=100`);
    const [ci] = runs.filter((run) => (!sourceSha || run.head_sha === sourceSha)
      && run.head_branch === 'dev' && run.event === 'push' && run.status === 'completed' && run.conclusion === 'success')
      .sort((a, b) => b.id - a.id);
    if (!ci) {
      if (!nightly) throw new Error('[release] no completed canonical dev CI exists for the requested source');
      return { ...request, sourceSha: devPlanningRefs.head, decision: 'blocked_ci', skip: 'Nightly is waiting for completed canonical dev CI.' };
    }
    sourceSha = ci.head_sha;
    ciRunId = String(ci.id);
  } else if (!sourceSha) {
    devPlanningRefs ??= resolveDevReleasePlanningRefs(repoRoot);
    sourceSha = devPlanningRefs.head;
  }
  if (!/^[0-9a-f]{40}$/u.test(sourceSha)) throw new Error('[release] missing exact dev source');
  if (nightly && !graph && devPlanningRefs.rollingSources.every((sha) => sha === sourceSha)) {
    return { ...request, sourceSha,
      decision: sourceSha === devPlanningRefs.head ? 'already_current' : 'blocked_ci',
      skip: sourceSha === devPlanningRefs.head ? `Nightly ${devPlanningRefs.head} is already promoted.`
      : `Nightly is waiting for dev HEAD ${devPlanningRefs.head} to finish CI.` };
  }
  return { ...request, sourceSha, ciRunId, devPlanningRefs };
}


export function assertTrustedReleaseWorkflow(env) {
  const repository = env.GITHUB_REPOSITORY;
  const dev = env.GITHUB_EVENT_NAME === 'schedule' || env.INPUT_CHANNEL === 'dev';
  const branches = dev ? ['dev'] : RELEASE_CONTROL_BRANCHES;
  if (repository !== 'happier-dev/happier' || repository !== env.WORKFLOW_REPOSITORY
      || !branches.some((branch) => env.WORKFLOW_REF === `${repository}/.github/workflows/release.yml@refs/heads/${branch}`)) {
    throw new Error('[release] untrusted release workflow control');
  }
  if (env.REQUESTED_CONTROL_SHA && env.REQUESTED_CONTROL_SHA !== env.CONTROL_SHA) {
    throw new Error('[release] dispatcher-approved workflow control does not match the loaded SHA');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { 'check-control': { type: 'boolean' }, 'analyze-hotfix': { type: 'boolean' } } });
  if (values['check-control']) {
    assertTrustedReleaseWorkflow(process.env);
  } else if (values['analyze-hotfix']) {
    const analysis = await analyzeHostedHotfix(process.env, process.cwd());
    appendFileSync(process.env.GITHUB_OUTPUT, `analysis=${JSON.stringify(analysis)}\n`);
  } else {
    throw new Error('[release] --check-control or --analyze-hotfix is required');
  }
}
