import { execFile, spawn } from 'node:child_process';
import timers from 'node:timers/promises';

export function createGitHubCommand(env) {
  return (args, input) => new Promise((resolve, reject) => {
    // Paginated workflow history can exceed Node's default buffer before we can match the run.
    const child = execFile('gh', args, { env, maxBuffer: Infinity }, (error, stdout, stderr) => {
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

async function confirmsHostedAcquisitionFailure(check) {
  // Check annotations on this public repository are readable without granting the release App Checks access.
  const url = new URL(`${check}/annotations?per_page=100`);
  for (let page = 1; ; page++) {
    url.searchParams.set('page', String(page));
    const response = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
    if (!response.ok) return false;
    const annotations = await response.json();
    if (annotations.some(({ message }) => message === 'The job was not acquired by Runner of type hosted even after multiple attempts')) return true;
    if (!/rel="next"/u.test(response.headers.get('link') ?? '')) return false;
  }
}

async function rerunUnacquiredHostedJob(run, repository, request) {
  const route = `repos/${repository}`;
  const pages = JSON.parse(await request(['api', '--paginate', '--slurp', `${route}/actions/runs/${run.id}/attempts/1/jobs?per_page=100`]));
  const failed = pages.flatMap(({ jobs }) => jobs).filter(({ conclusion }) => conclusion !== 'success' && conclusion !== 'skipped');
  const [job] = failed;
  if (failed.length !== 1 || job.run_id !== run.id || job.status !== 'completed' || job.conclusion !== 'cancelled'
      || job.runner_id !== 0 || !Array.isArray(job.steps) || job.steps.length !== 0
      || !Number.isSafeInteger(job.id) || job.id <= 0) return false;
  const checkId = job.check_run_url?.match(/\/check-runs\/([1-9]\d*)$/u)?.[1];
  const check = `https://api.github.com/${route}/check-runs/${checkId}`;
  if (!checkId || job.check_run_url !== check || !await confirmsHostedAcquisitionFailure(check)) return false;
  await request(['api', '--method', 'POST', `${route}/actions/jobs/${job.id}/rerun`]);
  console.log(`[release] Requeued job ${job.id} in ${run.url} after hosted runner acquisition failed`);
  return true;
}

export async function rerunFailedHostedJobs(run, { repository, resolveCommand }) {
  const command = await resolveCommand();
  await command(['api', '--method', 'POST', `repos/${repository}/actions/runs/${run.id}/rerun-failed-jobs`]);
  return { ...run, attempt: run.attempt + 1 };
}

/** `run.attempt` names the exact attempt to wait for; without it the run's latest attempt counts. */
export async function awaitHostedRun(run, { repository, env, command, resolveCommand, retryRunnerAcquisition } = {}) {
  const request = command ?? createGitHubCommand(env);
  const path = `repos/${repository}/actions/runs/${run.id}${run.attempt ? `/attempts/${run.attempt}` : ''}`;
  let retried = false;
  for (;;) {
    let current;
    let lookup;
    try {
      lookup = resolveCommand ? await resolveCommand() : request;
      const response = await lookup(['api', retried ? `${path}/attempts/2` : path, '--include']);
      current = JSON.parse(response.replace(httpResponseHead, ''));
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
      if (!retried && retryRunnerAcquisition && current.run_attempt === 1) {
        try {
          retried = await rerunUnacquiredHostedJob(run, repository, lookup);
          if (retried) continue;
        } catch {
          console.warn(`[release] Could not verify or requeue a hosted runner acquisition failure for ${run.url}`);
        }
      }
      throw new HostedRunFailedError(run, current.conclusion);
    }
    // gh watch follows the latest attempt and cannot refresh its installation token.
    if (retried || resolveCommand) {
      await timers.setTimeout(10_000);
      continue;
    }
    const watchArgs = ['run', 'watch', String(run.id), '--repo', repository, '--interval', String(watchIntervalSeconds)];
    if (command) await command(watchArgs);
    else await watchRun(watchArgs, env);
    await timers.setTimeout(2_000);
  }
}

export async function dispatchAndAwaitRun(workflow, inputs, options) {
  const { repository, ref, env, onRun, resolveCommand } = options;
  const command = resolveCommand ? await resolveCommand() : options.command ?? createGitHubCommand(env);
  const response = JSON.parse(await command([
    'api', '--method', 'POST', '-H', 'X-GitHub-Api-Version: 2022-11-28',
    `repos/${repository}/actions/workflows/${workflow}/dispatches`, '--input', '-',
  ], JSON.stringify({ ref, return_run_details: true, inputs })));
  const id = response.workflow_run_id;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Dispatch of ${workflow} did not return a workflow run ID`);
  const run = { id, url: `https://github.com/${repository}/actions/runs/${id}` };
  await onRun?.(run);
  return options.detach ? run : awaitHostedRun(run, options);
}
