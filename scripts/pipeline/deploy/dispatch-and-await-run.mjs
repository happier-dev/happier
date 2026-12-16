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

export async function awaitHostedRun(run, { repository, env, command, resolveCommand } = {}) {
  const request = command ?? createGitHubCommand(env);
  const path = `repos/${repository}/actions/runs/${run.id}`;
  for (;;) {
    let current;
    try {
      const lookup = resolveCommand ? await resolveCommand() : request;
      const response = await lookup(['api', path, '--include']);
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
      if (current.conclusion !== 'success') throw new HostedRunFailedError(run, current.conclusion);
      return { ...run, conclusion: current.conclusion };
    }
    // A long-running gh watch process cannot swap an installation token in its environment.
    if (resolveCommand) {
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
  const event = 'workflow_dispatch';
  const query = new URLSearchParams({ branch: ref, event, actor, per_page: '100' });
  for (let page = 1; ; page += 1) {
    query.set('page', String(page));
    const { workflow_runs: runs } = JSON.parse(await command(['api', `${route}/runs?${query}`]));
    const matching = runs.filter((run) =>
      Number.isSafeInteger(run.id) && run.id > 0 && run.display_title === title
      && run.event === event && run.actor?.login === actor && run.head_branch === ref
      && run.head_repository?.full_name === repository);
    const reusable = matching.find((run) => run.status === 'completed' && run.conclusion === 'success')
      ?? matching.find((run) => ['queued', 'in_progress', 'requested', 'waiting', 'pending'].includes(run.status));
    if (reusable) return reusable.id;
    if (runs.length < Number(query.get('per_page'))) return undefined;
  }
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
