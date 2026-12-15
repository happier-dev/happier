import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { admitHostedReleaseDispatch, RELEASE_CONTROL_BRANCHES, validateReleaseEntryInputs } from './validate-release-dispatch.mjs';
import { resolveNormalReleaseProfile } from '../release-validation/resolve-profile.mjs';
import { computeChangedComponents } from './compute-changed-components.mjs';
import { resolveRemoteReleasePlanningRefs } from './lib/release-planning-remote-refs.mjs';

export function hostedReleaseIdentityFromEnvironment(env) {
  const inputs = JSON.parse(env.INPUTS ?? '{}');
  const scheduled = env.GITHUB_EVENT_NAME === 'schedule';
  const dev = scheduled || inputs.channel === 'dev';
  return {
    repository: env.GITHUB_REPOSITORY,
    environment: dev ? 'dev' : inputs.environment,
    sourceSha: dev ? inputs.source_ref : inputs.authorized_promotion_source_sha,
    operationId: inputs.hmaint_operation_id, scheduled, inputs,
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
    dryRun: inputs.dry_run === true || inputs.dry_run === 'true',
  };
}

const devRollingRefs = ['cli', 'stack', 'server', 'ui-web'].map((product) => `${product}-dev`);

export async function prepareHostedRelease(request, { repoRoot, graph, legacy, env = process.env }) {
  const { inputs, repository, environment, scheduled } = request;
  if (!scheduled) validateReleaseEntryInputs(inputs);
  if (environment !== 'dev') {
    const dispatch = await admitHostedReleaseDispatch({ ...env,
      ...Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key.toUpperCase(), String(value)])),
      VALIDATION_PROFILE: request.profile,
    }, repoRoot);
    return { ...request, dispatch, sourceSha: request.sourceSha || graph?.sourceSha || legacy?.sourceSha
      || (await resolveAuthorizedReleaseSource({ repoRoot, sourceRef: dispatch.sourceRef, remoteUrl: 'origin' })).sha };
  }

  const gh = (...args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', env }));
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  if (scheduled && gh('--paginate', '--slurp',
    `repos/${repository}/actions/workflows/release.yml/runs?status=in_progress&event=workflow_dispatch&per_page=100`)
    .some((page) => page.workflow_runs.some(({ display_title }) => display_title.startsWith('RELEASE — Publish')))) {
    return { skip: 'Nightly skipped because a release is in progress.' };
  }
  const refs = resolveRemoteReleasePlanningRefs({ repoRoot, branchNames: ['dev'], tagPrefixes: devRollingRefs });
  const head = refs.branches.dev;
  const resumeSource = graph?.sourceSha ?? legacy?.sourceSha;
  if (request.sourceSha && resumeSource && request.sourceSha !== resumeSource) {
    throw new Error('[release] resume source does not match the requested dev source');
  }
  let sourceSha = graph?.sourceSha || legacy?.sourceSha || request.sourceSha;
  let ciRunId = request.ciRunId || (graph?.run.ciRunId && String(graph.run.ciRunId));
  if (!ciRunId) {
    const { workflow_runs: runs } = gh(
      `repos/${repository}/actions/workflows/tests.yml/runs?branch=dev&event=push&status=success${sourceSha ? `&head_sha=${sourceSha}` : ''}&per_page=100`);
    const [ci] = runs.filter((run) => (!sourceSha || run.head_sha === sourceSha)
      && run.head_branch === 'dev' && run.event === 'push' && run.status === 'completed' && run.conclusion === 'success')
      .sort((a, b) => b.id - a.id);
    if (!ci) {
      if (!scheduled) throw new Error('[release] no completed canonical dev CI exists for the requested source');
      return { ...request, sourceSha: head, decision: 'blocked_ci', skip: 'Nightly is waiting for completed canonical dev CI.' };
    }
    sourceSha = ci.head_sha;
    ciRunId = String(ci.id);
  } else if (!sourceSha) {
    sourceSha = head;
  }
  if (!/^[0-9a-f]{40}$/u.test(sourceSha)) throw new Error('[release] missing exact dev source');
  const tags = devRollingRefs.map((ref) => refs.tags[ref]);
  for (const sha of new Set(tags.filter(Boolean))) {
    if (sha === sourceSha) continue;
    const comparison = gh(`repos/${repository}/compare/${sha}...${sourceSha}`);
    if (comparison.status !== 'ahead') throw new Error(`[release] refusing a non-forward dev promotion from ${sha} to ${sourceSha}`);
  }
  if (scheduled && !graph && tags.every((sha) => sha === sourceSha)) {
    return { ...request, sourceSha,
      decision: sourceSha === head ? 'already_current' : 'blocked_ci',
      skip: sourceSha === head ? `Nightly ${head} is already promoted.`
      : `Nightly is waiting for dev HEAD ${head} to finish CI.` };
  }
  // Diff against the last promoted web source as in the previous dev planner.
  const baseline = tags.at(-1);
  await resolveAuthorizedReleaseSource({ repoRoot, sourceRef: 'refs/heads/dev', remoteUrl: 'origin',
    authorizedSha: sourceSha, allowSourceAncestor: true });
  const risks = legacy?.verificationRisks ?? computeChangedComponents({ repoRoot, head: sourceSha,
    baseRefs: [baseline ?? git('rev-list', '--max-parents=0', sourceSha).split('\n').at(-1)],
  }).risks;
  return { ...request, sourceSha, ciRunId, devHeadSha: head,
    ciSourceProfile: 'stable', sourceProofPolicy: 'production',
    risks: { ...risks, mysqlContract: false, platformServices: false },
    releaseMessage: 'Automated nightly dev release.', expoReleaseMessage: 'Automated nightly dev release.',
  };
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
  const { values } = parseArgs({ options: { 'check-control': { type: 'boolean' } } });
  if (!values['check-control']) throw new Error('[release] --check-control is required');
  assertTrustedReleaseWorkflow(process.env);
}
