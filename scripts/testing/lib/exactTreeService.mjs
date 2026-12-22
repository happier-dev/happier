import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { reportHeldChildJob } from './exactTreeServiceTerminal.mjs';
import { runCommand } from '../../../apps/stack/scripts/utils/proc/proc.mjs';

// Keep the controller's tool, SSH and placement configuration across the
// user manager boundary. The worker's command environment travels in argv.
const serviceEnvironment = [
  'HOME', 'PATH', 'TMPDIR', 'SSH_AUTH_SOCK', 'NODE_OPTIONS',
  'HAPPIER_STACK_HOME_DIR', 'HAPPIER_STACK_STORAGE_DIR', 'HAPPIER_EXEC_CONFIG_PATH',
  'HAPPIER_COMMIT_TYPECHECK_DIR', 'HAPPIER_COMMIT_TYPECHECK_WORKERS', 'HAPPIER_TYPESCRIPT_COMPILER',
  'HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS', 'HAPPIER_COMMIT_GATE_ARRIVED_AT', 'HAPPIER_EXACT_SUPERSESSION_KEY_FILE',
];

export function shouldSubmitExactTreeService(role) {
  const env = process.env;
  return process.platform === 'linux'
    && env.HAPPIER_EXACT_TREE_SERVICE !== '1'
    && role !== '--worker' && role !== '--admitted' && env.HAPPIER_DEV_TARGET_EXECUTION !== '1'
    && (Boolean(env.CODEX_TOOL_CALL_ID) || env.CLAUDECODE === '1')
    && Number(env.SYSTEMD_EXEC_PID) !== process.pid;
}

export async function submitExactTreeService(entry, argv, signal) {
  const env = { ...process.env };
  env.HAPPIER_COMMIT_GATE_ARRIVED_AT ||= String(Date.now());
  const unit = `happier-exact-tree-${randomUUID()}.service`;
  const socketPath = env.HAPPIER_RUN_CHILD_JOB_SOCKET;
  const held = socketPath && await reportHeldChildJob(socketPath, unit);
  if (socketPath && !held) console.error(`[exact-tree] Run hold unavailable for ${unit}`);
  const terminalScript = fileURLToPath(new URL('./exactTreeServiceTerminal.mjs', import.meta.url));
  const commandWord = value => JSON.stringify(value.replaceAll('%', '%%').replaceAll('$', '$$'));
  const terminal = held
    ? `-${commandWord(process.execPath)} ${commandWord(terminalScript)}`
    : '-/bin/echo [exact-tree] terminal result=${SERVICE_RESULT} code=${EXIT_CODE} status=${EXIT_STATUS}';
  // Give the caller a handle even if it exits before the manager replies.
  console.log(`[exact-tree] submitting unit=${unit}`);
  const result = await runCommand('systemd-run', [
    '--user', '--quiet', '--collect', '--no-ask-password', '--service-type=exec',
    '--description=Happier exact-tree validation',
    '--expand-environment=no', '--property=KillMode=control-group',
    '--property=StandardOutput=journal', '--property=StandardError=journal',
    // Collected successful units need an explicit journal record of the
    // manager's result. Ignore failure of this reporting step.
    `--property=ExecStopPost=${terminal}`,
    `--unit=${unit}`, `--working-directory=${process.cwd()}`,
    ...serviceEnvironment.filter(name => env[name] !== undefined).map(name => `--setenv=${name}`),
    '--setenv=HAPPIER_EXACT_TREE_SERVICE=1',
    ...(held ? [`--setenv=HAPPIER_RUN_CHILD_JOB_SOCKET=${socketPath}`, `--setenv=HAPPIER_RUN_CHILD_JOB_ID=${unit}`] : []),
    // execArgv can contain the submitter itself (node -e). Start the runner directly.
    '--', process.execPath, entry, '--agent-service', ...argv,
  ], { env, signal, stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.status !== 0) {
    if (held) await reportHeldChildJob(socketPath, unit, signal?.aborted ? 'cancelled' : 'failed');
    const cause = result.error?.message ?? result.signal ?? `status ${result.status}`;
    throw new Error(`Could not start ${unit} (${cause})`);
  }
  console.log(`[exact-tree] submitted unit=${unit}`);
}
