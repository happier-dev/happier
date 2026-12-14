import { execFile, spawn } from 'node:child_process';
import timers from 'node:timers/promises';

export function createGitHubCommand(env) {
  return (args, input) => new Promise((resolve, reject) => {
    const child = execFile('gh', args, { env }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr }));
      else resolve(stdout);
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
    this.conclusion = conclusion;
  }
}

export async function awaitHostedRun(run, { repository, env, command, resolveCommand } = {}) {
  const request = command ?? createGitHubCommand(env);
  const path = `repos/${repository}/actions/runs/${run.id}`;
  for (;;) {
    let current;
    try {
      const lookup = resolveCommand ? await resolveCommand() : request;
      current = JSON.parse(await lookup(['api', path]));
    } catch (error) {
      // GitHub can return 404 immediately after dispatch or 5xx mid-run.
      const stderr = String(error.stderr ?? '');
      if (/HTTP 403/u.test(stderr) && /secondary rate limit/u.test(stderr)) {
        // GitHub asks clients to wait at least one minute when no Retry-After is supplied.
        await timers.setTimeout(60_000);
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
      await timers.setTimeout(watchIntervalSeconds * 1_000);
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
