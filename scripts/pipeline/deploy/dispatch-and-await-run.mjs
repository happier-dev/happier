import { execFile, spawn } from 'node:child_process';
import timers from 'node:timers/promises';

export function createGitHubCommand(env) {
  return (args, input) => new Promise((resolve, reject) => {
    const child = execFile('gh', args, { env }, (error, stdout, stderr) => {
      if (error) {
        // Keep HTTP response bytes available for retry handling without logging the body.
        if (args.includes('--include')) Object.defineProperty(error, 'stdout', { value: stdout });
        reject(Object.assign(error, { stderr }));
      } else resolve(stdout);
    });
    child.stdin.on('error', () => {}); // The process error is delivered by execFile.
    child.stdin.end(input);
  });
}

// A 30-second interval keeps gh's multi-request polls within GitHub's 1,000 requests/hour GITHUB_TOKEN budget.
const watchIntervalSeconds = 30;

function watchRun(args, env) {
  return new Promise((resolve) => {
    const watch = spawn('gh', args, { env, stdio: 'inherit' });
    // The run record decides the outcome, even when gh watch loses its connection.
    watch.once('error', resolve);
    watch.once('close', resolve);
  });
}

export class HostedRunFailedError extends Error {
  constructor(run, conclusion) {
    super(`Hosted run ${run.url} ended ${conclusion}`);
    this.run = run;
    this.conclusion = conclusion;
  }
}

const httpResponseHead = /^HTTP\/[\s\S]*?\r?\n\r?\n/u;

function rateLimitDelay(error, stderr) {
  const headers = String(error.stdout ?? '').match(httpResponseHead)?.[0] ?? '';
  const status = headers.match(/^HTTP\/\S+ (\d{3})\b/u)?.[1] ?? stderr.match(/HTTP (\d{3})\b/u)?.[1];
  if (status !== '429' && !(status === '403' && /rate limit/i.test(stderr))) return null;

  const retryAfter = headers.match(/^retry-after:[ \t]*(\d+)\r?$/imu)?.[1];
  if (retryAfter !== undefined) return Number(retryAfter) * 1_000;
  const reset = headers.match(/^x-ratelimit-reset:[ \t]*(\d+)\r?$/imu)?.[1];
  if (reset && (/^x-ratelimit-remaining:[ \t]*0\r?$/imu.test(headers) || /API rate limit exceeded/i.test(stderr))) {
    return Math.max(0, Number(reset) * 1_000 - Date.now());
  }
  // GitHub asks clients to wait at least one minute when it supplies no applicable header.
  return 60_000;
}

export async function readHostedRun(run, { repository, command, attempt }) {
  const route = `repos/${repository}/actions/runs/${run.id}`;
  const response = await command(['api', attempt ? `${route}/attempts/${attempt}` : route, '--include']);
  return JSON.parse(response.replace(httpResponseHead, ''));
}

function isCiSummaryReportingLaneFailure(job) {
  return (job.name === 'CI result summary (all lanes)' || job.name?.endsWith(' / CI result summary (all lanes)')) && job.conclusion === 'failure'
    && job.runner_id > 0
    && job.steps?.some(({ name, conclusion }) => name === 'Collect every lane conclusion' && conclusion === 'failure')
    && job.steps?.some(({ name, conclusion }) => name === 'Upload machine-readable CI summary' && conclusion === 'success')
    && job.steps.filter(({ conclusion }) => conclusion === 'failure').length === 1;
}

/** GitHub cancels a job that gets no hosted runner within its limit. Such a job ran nothing, so it can run again. */
async function rerunUnacquiredJobs(run, attempt, { repository, request, resolveRerunCommand, ciSummary }) {
  const route = `repos/${repository}`;
  const pages = JSON.parse(await request(['api', '--paginate', '--slurp', `${route}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`]));
  const failed = pages.flatMap(({ jobs }) => jobs).filter(({ conclusion }) => conclusion !== 'success' && conclusion !== 'skipped');
  // The collector is re-run by GitHub as a dependent of the failed CI jobs.
  const work = ciSummary ? failed.filter((job) => !isCiSummaryReportingLaneFailure(job)) : failed;
  if (work.length === 0) return false;
  for (const job of work) {
    if (job.run_id !== run.id || job.status !== 'completed' || job.conclusion !== 'cancelled'
      || job.runner_id !== 0 || !Array.isArray(job.steps) || job.steps.length !== 0) return false;
    const checkId = job.check_run_url?.match(/\/check-runs\/([1-9]\d*)$/u)?.[1];
    if (!checkId) return false;
    const annotations = JSON.parse(await request(['api', '--paginate', '--slurp', `${route}/check-runs/${checkId}/annotations?per_page=100`])).flat();
    if (!annotations.some(({ message }) => message === 'The job was not acquired by Runner of type hosted even after multiple attempts')) return false;
  }
  const rerun = resolveRerunCommand ? await resolveRerunCommand() : request;
  await rerun(['api', '--method', 'POST', `${route}/actions/runs/${run.id}/rerun-failed-jobs`]);
  console.log(`[release] Requeued ${work.length} job(s) in ${run.url} after hosted runner acquisition failed`);
  return true;
}

export async function awaitHostedRun(run, { repository, env, command, resolveCommand, runnerRetry } = {}) {
  const request = command ?? createGitHubCommand(env);
  let requeuedAttempt;
  for (;;) {
    let activeCommand;
    let current;
    try {
      activeCommand = resolveCommand ? await resolveCommand() : request;
      current = await readHostedRun(run, { repository, command: activeCommand, attempt: requeuedAttempt });
    } catch (error) {
      // GitHub can return 404 immediately after dispatch or 5xx mid-run.
      const stderr = String(error.stderr ?? '');
      const delay = rateLimitDelay(error, stderr);
      if (delay !== null) {
        await timers.setTimeout(delay);
      } else {
        if (!/HTTP (404|5\d\d)|Not Found/u.test(stderr)) throw error;
        await timers.setTimeout(2_000);
      }
      continue;
    }
    if (current.status === 'completed') {
      if (current.conclusion === 'success') return { ...run, conclusion: current.conclusion };
      if (runnerRetry) {
        try {
          if (await rerunUnacquiredJobs(run, current.run_attempt, { repository, request: activeCommand, ...runnerRetry })) {
            requeuedAttempt = current.run_attempt + 1;
            continue;
          }
        } catch (error) {
          console.warn(`[release] Could not verify or requeue a hosted runner acquisition failure for ${run.url}: ${String(error.stderr || error.message).trim()}`);
        }
      }
      throw new HostedRunFailedError(run, current.conclusion);
    }
    // Keep an explicit attempt pinned after a rerun. gh watch follows the latest attempt,
    // and a long-running gh watch process also cannot swap its installation token.
    if (requeuedAttempt || resolveCommand) {
      await timers.setTimeout(10_000);
      continue;
    }
    const watchArgs = ['run', 'watch', String(run.id), '--repo', repository, '--interval', String(watchIntervalSeconds)];
    if (command) await command(watchArgs);
    else await watchRun(watchArgs, env);
    await timers.setTimeout(2_000);
  }
}

async function findReusableRun(command, route, { repository, ref, actor, title }) {
  // A release repeats validation of a recent source, so the latest 100 runs are enough.
  const query = new URLSearchParams({ branch: ref, event: 'workflow_dispatch', actor, per_page: '100' });
  const { workflow_runs: runs } = JSON.parse(await command(['api', `${route}/runs?${query}`]));
  const matching = runs.filter((run) => run.display_title === title && run.event === 'workflow_dispatch'
    && run.actor?.login === actor && run.head_branch === ref && run.head_repository?.full_name === repository);
  return (matching.find((run) => run.status === 'completed' && run.conclusion === 'success')
    ?? matching.find((run) => run.status !== 'completed'))?.id;
}

export async function dispatchAndAwaitRun(workflow, inputs, options) {
  const { repository, ref, env, onRun, resolveCommand } = options;
  const command = resolveCommand ? await resolveCommand() : options.command ?? createGitHubCommand(env);
  const route = `repos/${repository}/actions/workflows/${workflow}`;
  const reusableId = options.reuse && await findReusableRun(command, route, { repository, ref, ...options.reuse });
  const response = reusableId ? { workflow_run_id: reusableId } : JSON.parse(await command([
    'api', '--method', 'POST', '-H', 'X-GitHub-Api-Version: 2022-11-28',
    `${route}/dispatches`, '--input', '-',
  ], JSON.stringify({ ref, return_run_details: true, inputs })));
  const id = response.workflow_run_id;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Dispatch of ${workflow} did not return a workflow run ID`);
  const run = { id, url: `https://github.com/${repository}/actions/runs/${id}` };
  await onRun?.(run);
  return options.detach ? run : awaitHostedRun(run, options);
}
