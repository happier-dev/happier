import { constants, userInfo } from 'node:os';
import type { CommandHandler } from '../commandRegistry';
import {
  AGENT_LAUNCH_OPERATION_RUNTIME_RETIRED,
  AGENT_LAUNCH_TERMINAL_ACCEPTED,
  AGENT_LAUNCH_TERMINAL_READY,
  AgentLaunchFrameError,
  readAgentLaunchFrame,
} from '../../daemon/agentIsolation/agentLaunchFrame';
import { executeAgentLaunchPayload, resolveAgentLaunchCwd } from '../../daemon/agentIsolation/agentLaunchShim';
import { classifySpawnFailure } from '../../processes/spawnFailure/classifySpawnFailure';
import { AgentLaunchDiagnosticError } from '../../daemon/agentIsolation/agentLaunchDiagnostics';
import { assertCurrentAgentIsolationLaunchIdentity } from '../../daemon/agentIsolation/observeCurrentAgentLaunchIdentity';

type AgentLaunchStopSignal = 'SIGTERM' | 'SIGINT' | 'SIGHUP';

/** RunAs entry only. No Account, daemon-home or general CLI bootstrap is opened. */
export async function runAgentLaunchShim(args: readonly string[]): Promise<void> {
  const identity = userInfo();
  if (process.platform !== 'linux' || identity.username !== 'happier-agent' && !/^hpm-[a-f0-9]{24}$/u.test(identity.username)
    || identity.uid === 0 || process.getuid?.() !== identity.uid) {
    throw Object.assign(new Error('agent_launch_identity_unavailable'), { code: 'agent_launch_identity_unavailable' });
  }
  if (args.length) throw new AgentLaunchFrameError();
  const terminal = process.stdin.isTTY === true && process.stdout.isTTY === true;
  let readingTerminalFrame = false;
  const controller = new AbortController();
  let requestedSignal: AgentLaunchStopSignal | undefined;
  const interrupt = (signal: AgentLaunchStopSignal) => {
    requestedSignal ??= signal;
    controller.abort();
    // Startup may still be waiting for the frame; close that same stream so
    // cancellation cannot leave an unreferenced read waiting indefinitely.
    if (!terminal || readingTerminalFrame) process.stdin.destroy();
  };
  const terminate = () => interrupt('SIGTERM');
  const interruptInput = () => interrupt('SIGINT');
  const hangup = () => interrupt('SIGHUP');
  process.on('SIGTERM', terminate);
  process.on('SIGINT', interruptInput);
  process.on('SIGHUP', hangup);
  try {
    if (terminal) {
      process.stdin.setRawMode(true);
      readingTerminalFrame = true;
      process.stdout.write(AGENT_LAUNCH_TERMINAL_READY);
    }
    const payload = await readAgentLaunchFrame(process.stdin, terminal ? 'terminal' : undefined, true);
    if (terminal) {
      process.stdin.pause();
      process.stdin.setRawMode(false);
      readingTerminalFrame = false;
    }
    try { assertCurrentAgentIsolationLaunchIdentity(identity, payload.nativeIdentity, controller.signal); }
    catch (cause) {
      if (controller.signal.aborted) throw cause;
      throw Object.assign(new Error('agent_launch_identity_unavailable', { cause }), { code: 'agent_launch_identity_unavailable' });
    }
    controller.signal.throwIfAborted();
    if ('action' in payload && payload.action === 'resolve_cwd') {
      const result = await resolveAgentLaunchCwd(payload, controller.signal);
      controller.signal.throwIfAborted();
      process.stdout.write(JSON.stringify(result) + '\n');
      process.exitCode = 0;
      return;
    }
    const result = await executeAgentLaunchPayload(payload, { agentHome: identity.homedir,
      input: process.stdin, stdout: process.stdout, stderr: process.stderr, signal: controller.signal,
      ...(terminal ? { terminal: {
        accepted: () => { process.stdout.write(AGENT_LAUNCH_TERMINAL_ACCEPTED); },
        operationRuntimeRetired: () => { process.stdout.write(AGENT_LAUNCH_OPERATION_RUNTIME_RETIRED); },
      } } : {}) });
    // In terminal mode, stdout and stderr share the PTY stream and the parent
    // observes the child's exit code directly from pty.onExit; never pollute
    // command output with synthetic child_exit diagnostics.
    process.exitCode = result.code ?? (result.signal ? 128 + constants.signals[result.signal] : 1);
  } catch (error) {
    if (requestedSignal) {
      process.exitCode = 128 + constants.signals[requestedSignal];
      if (!(error instanceof AgentLaunchDiagnosticError) || error.stage === 'caller_cancelled') {
        process.stderr.write(`${error instanceof AgentLaunchDiagnosticError
          ? error.message : new AgentLaunchDiagnosticError({ stage: 'caller_cancelled' }).message}\n`);
        return;
      }
    }
    throw error;
  } finally {
    // The native child has settled. Release the frame/input reader even when
    // exec failed before stream forwarding; the parent keeps its input open
    // until this shim exits and must not have to time out to observe failure.
    if (!terminal) process.stdin.destroy();
    if (terminal && readingTerminalFrame) process.stdin.setRawMode(false);
    process.off('SIGTERM', terminate);
    process.off('SIGINT', interruptInput);
    process.off('SIGHUP', hangup);
  }
}

export const handleAgentLaunchCliCommand: CommandHandler = async context => {
  try { await runAgentLaunchShim(context.args.slice(1)); }
  catch (error) {
    if (error instanceof AgentLaunchDiagnosticError || error instanceof AgentLaunchFrameError) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = error instanceof AgentLaunchDiagnosticError
        ? error.exitCode ?? (error.signal ? 128 + constants.signals[error.signal] : 1) : 1;
      return;
    }
    const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
    const publicCodes = ['agent_launch_identity_unavailable', 'agent_launch_frame_invalid', 'agent_launch_material_invalid',
      'agent_launch_transport_unavailable'];
    // Anything else failed while preparing the launch; keep its typed code or errno, never its message.
    const errno = classifySpawnFailure(error).errno;
    const prepareFailure = typeof code === 'string' && publicCodes.includes(code) ? undefined : {
      stage: 'prepare' as const, ...(errno ? { errno } : {}),
      ...(errno === undefined && typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(code) ? { code } : {}) };
    process.stderr.write(`${prepareFailure ? new AgentLaunchDiagnosticError(prepareFailure).message : code}\n`);
    process.exitCode = 1;
  }
};
