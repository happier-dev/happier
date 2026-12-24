import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { STACK_WRAPPER_PRESERVE_KEYS } from '../env/scrub_env.mjs';
import { resolveStackEnvPath } from '../paths/paths.mjs';
import { run, runCaptureResult } from '../proc/proc.mjs';
import { sanitizeStackName } from '../stack/names.mjs';

const reentryKey = 'HAPPIER_STACK_EXECUTION_HOST_REENTRY';
const serviceKey = 'HAPPIER_STACK_EXECUTION_HOST_STACK_SERVICE';

export function shouldReleaseExecutionHostStack({ platform = process.platform, env = process.env } = {}) {
  return platform === 'linux' && env[reentryKey] === '1';
}

export function isExecutionHostStackService(env = process.env) {
  return env[serviceKey] === '1' && Boolean(env.NOTIFY_SOCKET);
}

export async function publishExecutionHostStackReady(runnerPid) {
  await run('systemd-notify', ['--ready', ...(runnerPid ? [`--pid=${runnerPid}`] : [])], { shell: false });
}

export async function startExecutionHostStackService({ rootDir, stackName, command, args, background }) {
  const { baseDir, envPath } = resolveStackEnvPath(stackName);
  const stackId = createHash('sha256').update(baseDir).digest('hex').slice(0, 12);
  // An explicit restart is admitted by the same Stack lifecycle running in a fresh unit.
  const replacement = args.includes('--restart') ? `-restart-${randomUUID()}` : '';
  const unit = `happier-stack-${sanitizeStackName(stackName)}-${stackId}${replacement}.service`;
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}` };
  // The Stack's env file owns config and credentials. Only the wrapper's safe launch context crosses systemd.
  const serviceEnv = {
    ...Object.fromEntries(STACK_WRAPPER_PRESERVE_KEYS
      .filter(key => key !== reentryKey && Object.hasOwn(process.env, key))
      .map(key => [key, process.env[key]])),
    HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
    HAPPIER_STACK_STACK: stackName,
    HAPPIER_STACK_ENV_FILE: envPath,
    [serviceKey]: '1',
  };
  const serviceArgs = [
    '--user', '--quiet', '--collect', '--no-ask-password', '--expand-environment=no',
    `--unit=${unit}`, `--working-directory=${rootDir}`,
    '--property=KillMode=process', '--property=OOMPolicy=continue',
    `--property=UnsetEnvironment=${reentryKey}`,
    '--setenv=PATH', ...Object.entries(serviceEnv).map(([key, value]) => `--setenv=${key}=${value}`),
    ...(background ? ['--service-type=notify', '--property=NotifyAccess=all', '--property=TimeoutStartSec=infinity']
      : ['--service-type=exec', '--wait']),
  ];
  const watchDefault = command === 'dev' && process.stdin.isTTY && process.stdout.isTTY
    && !args.includes('--no-watch') && !args.includes('--watch');
  console.log(`[stack] ${stackName}: systemd user unit ${unit}`);
  // Follow the journal from the caller's scope. Closing the terminal ends the
  // follower without closing file descriptors owned by the managed runner.
  const journal = background ? null : spawn('journalctl', ['--follow', `--user-unit=${unit}`, '--output=cat'], { env, stdio: 'inherit' });
  journal?.once('error', error => console.error(`[stack] ${unit}: journal attachment failed (${error.message})`));
  try {
    const launch = await runCaptureResult('systemd-run', [
      ...serviceArgs, '--', process.execPath, join(rootDir, 'scripts', 'stack.mjs'),
      command, stackName, ...(background ? ['--background'] : []), ...args, ...(watchDefault ? ['--watch'] : []),
    ], { env, shell: false });
    if (launch.exitCode === 0) return;
    // Simultaneous starts can address the same unit while its readiness job is pending.
    // The user manager settles that job; Stack's ordinary start claim owns runtime admission.
    if (!replacement) {
      const existing = await runCaptureResult('systemctl', ['--user', 'is-active', '--', unit], { env, shell: false });
      if (['active', 'activating'].includes(existing.out.trim())) {
        await run('systemctl', ['--user', ...(background ? [] : ['--wait']), 'start', '--', unit], { env, shell: false });
        return;
      }
    }
    throw new Error(`[stack] ${stackName}: user service ${unit} failed (systemd-run exit ${launch.exitCode}). Read journalctl --user-unit=${unit}.`);
  } finally {
    journal?.kill();
  }
}
