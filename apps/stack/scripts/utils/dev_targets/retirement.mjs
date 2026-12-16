import { buildRemoteStackOperationCommand, buildRemoteStackRetirementProbeCommand, buildRemoteStackStopCommand } from './remote_commands.mjs';
import { runDevTargetControlProcess } from './sync_project.mjs';
import { resolveDevTargetSshDiagnostic } from './ssh_transport.mjs';
import { describeStackRuntimeCleanupFailure } from '../stack/stop_failure.mjs';
import { readRetainedNamedQaCuts } from '../../stack/qa_green.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';

export function projectStackDevTargetRetirement({ services, preserveDaemon, retirement, previousDaemonStatus }) {
  const daemonPreserved = preserveDaemon && services.daemon === true && retirement?.daemonPreserved !== false;
  const hasReadinessObservation = ['running', 'sign-in-required', 'reload-required'].includes(previousDaemonStatus);
  // A preserve Stop retains native command custody even if no daemon is alive.
  const daemonStatus = daemonPreserved ? (hasReadinessObservation ? previousDaemonStatus : 'unknown') : 'stopped';
  return {
    status: daemonStatus,
    phase: null,
    error: null,
    serviceStatus: Object.fromEntries(Object.entries(services).filter(([, enabled]) => enabled === true)
      .map(([service]) => [service, service === 'daemon' ? daemonStatus : 'stopped'])),
  };
}

// Startup replacement, supervisor shutdown and an interrupted parent stop all
// delegate retirement to the native Stack owner. Transport loss is not cleanup.
export async function retireStackDevTarget({ target, options, sourceDir, sshArgs = [], env, probeBeforeStop = true },
  { runProcess = runDevTargetControlProcess, logger = console } = {}) {
  // Lifecycle control remains reachable when a shared master is saturated.
  // Do not retire the master: other jobs and synchronization still own it.
  const invoke = command => runProcess({ label: `remote:${target.name}`, command: 'ssh',
    args: [...sshArgs, '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'BatchMode=yes', target.ssh, command], env });
  const probe = () => invoke(buildRemoteStackRetirementProbeCommand(target, options));
  // The absence probe ignores a preserved daemon. Request the native Stop
  // receipt when the controller has daemon custody to reconcile.
  const needsDaemonDisposition = options.preserveDaemon === true && options.services?.daemon === true;
  if (probeBeforeStop && !needsDaemonDisposition && (await probe())?.code === 0) return;
  let stopOptions = options;
  if (sourceDir && options.runtimeMode === 'source-snapshot') {
    try {
      const cuts = await readRetainedNamedQaCuts({ repoDir: sourceDir, stacksRoot: resolveStacksStorageRoot(env), env });
      stopOptions = { ...options, retainedQaCuts: [...cuts] };
    } catch (error) {
      logger.warn?.(`[dev-targets] ${target.name}: source retention cuts unavailable (${error.code ?? error.message})`);
    }
  }
  const result = await invoke(buildRemoteStackStopCommand(target, stopOptions));
  if (result?.code === 0) {
    let stopped;
    try { stopped = JSON.parse(result.out ?? ''); } catch { /* Older successful Stop has no JSON result. */ }
    const warnings = stopped?.stopped?.warnings ?? [];
    for (const warning of warnings) logger.warn?.(`[dev-targets] ${target.name}: ${warning.code}${warning.sessionId ? ` for Session ${warning.sessionId}` : ''}${warning.reason ? ` (${warning.reason})` : ''}; cleanup will retry at the next boundary`);
    const finalization = stopped?.stopped?.finalization;
    const daemonAbsent = options.preserveDaemon === true && stopped?.ok === true && finalization?.finalized === true
      && ['ports_retained', 'missing_state', 'deleted'].includes(finalization.reason);
    return { warnings, ...(stopped?.stopped?.daemonStopped === true ? { daemonStopped: true } : {}),
      ...(daemonAbsent ? { daemonPreserved: false } : {}) };
  }
  // Cleanup can terminate its transport without publishing an exit status.
  // The absence probe can recover a lost Stop result only when no daemon
  // disposition is needed. It still supplies transport diagnostics either way.
  const retirementProbe = await probe();
  if (!needsDaemonDisposition && retirementProbe?.code === 0) {
    logger.warn?.(`[dev-targets] ${target.name} prior Stack retirement transport closed (code=${String(result?.code ?? 'unknown')}) after cleanup was verified`);
    return;
  }
  // Consume the native Stop result, never diagnostic prose or a generic exit
  // code. A confirmed incomplete cleanup needs operator recovery, not another
  // expensive prepare/stop cycle. Ambiguous transport outcomes remain retryable.
  let stopped;
  try { stopped = JSON.parse(result?.out ?? ''); } catch {}
  const finalization = stopped?.stopped?.finalization;
  if (result?.code === 1 && stopped?.ok === false && finalization?.finalized === false
    && typeof finalization.reason === 'string' && /^[a-z][a-z0-9_]*$/.test(finalization.reason)) {
    // Native state lives in the target's namespace, not its default Stack home.
    // A stalled session drain also refuses /restart; canonical daemon Stop owns
    // acknowledged shutdown and verified retirement without repeating that drain.
    const recovery = `On ${target.name}, run:\n${buildRemoteStackStopCommand(target, { ...options, preserveDaemon: true })}`
      + `\nThen run:\n${buildRemoteStackOperationCommand(target, { ...options, operation: 'daemon', passthrough: ['stop', '--json'] })}`
      + '\nRetry the start from the controller. These commands preserve Agent Session processes.';
    const cause = Object.assign(new Error(`stop incomplete: ${describeStackRuntimeCleanupFailure(stopped.stopped)}`), { code: finalization.reason });
    throw Object.assign(new Error(`[dev-targets] ${target.name} prior Stack retirement refused: ${cause.message}. ${recovery}`, { cause }), {
      code: 'EDEVTARGETRETIREMENTREFUSED', phase: 'stop', retryable: false,
      commandExitCode: result.code, recovery, actions: stopped.stopped,
    });
  }
  const error = new Error(`[dev-targets] ${target.name} prior Stack retirement failed (code=${String(result?.code ?? 'unknown')})`
    + (result?.err ? `: ${String(result.err).trim()}` : ''));
  error.commandExitCode = result?.code;
  // The transport owner supplies the positive security classification. Stop
  // can then defer other per-host cleanup without treating ambiguity as security.
  const diagnostics = [result, retirementProbe].map(resolveDevTargetSshDiagnostic);
  if (diagnostics.includes('ssh-authentication-failed')) error.reason = 'ssh-authentication-failed';
  if (diagnostics.every(reason => ['ssh-connect-timeout', 'ssh-connect-unreachable'].includes(reason))) {
    error.code = 'EDEVTARGETUNREACHABLE';
  }
  throw error;
}
