import { formatSshCommandFailure, GuestServiceFailureFactsV1Schema, readGuestCliFailureOutput, type SshCommandFailureCode, type SshCommandFailurePhase, type SshCommandFailureReason } from '@happier-dev/protocol/ssh/commandFailure';
import type { RemoteFirstPartyCommandResult } from '../kinds/remoteFirstPartyPayloadInstaller.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import { OpenSshExecutionError } from '../../ssh/openSshRunner.js';
import { readOpenSshSignInFailure } from '../../ssh/openSshTransport.js';

export function sshCommandError(code: SshCommandFailureCode, result?: RemoteFirstPartyCommandResult,
  phase?: SshCommandFailurePhase, reason?: SshCommandFailureReason): SystemTaskExecutionError {
  const guest = code === 'ssh_command_failed' && result && result.status !== 0 && phase?.startsWith('daemon.service.')
    ? GuestServiceFailureFactsV1Schema.safeParse(readGuestCliFailureOutput(result.stdout, result.stderr)) : undefined;
  const step = phase === 'daemon.service.install' ? 'install' : phase === 'daemon.service.restart' ? 'restart' : undefined;
  return new SystemTaskExecutionError(code, formatSshCommandFailure(code, result ? {
    phase, reason, exitStatus: result.status, stdoutPresent: Boolean(result.stdout.trim()), stderrPresent: Boolean(result.stderr.trim()),
    ...(guest?.success ? guest.data : {}),
  } : phase || code === 'ssh_command_failed' ? { phase } : undefined), result && step && guest?.success ? {
    details: { kind: 'managedService', step, exitStatus: result.status, cause: guest.data },
  } : undefined);
}

/** Classify native evidence, retaining process facts but never native content. */
export function sshCommandFailure(failure: string | Error, result?: RemoteFirstPartyCommandResult,
  phase?: SshCommandFailurePhase, options?: Readonly<{
    login?: Parameters<typeof readOpenSshSignInFailure>[1];
    serviceReason?: SshCommandFailureReason;
  }>): SystemTaskExecutionError {
  const diagnostic = failure instanceof Error ? failure.message : failure;
  const code = readOpenSshSignInFailure(diagnostic, options?.login)?.code ?? 'ssh_command_failed';
  if (!result && failure instanceof OpenSshExecutionError) {
    return new SystemTaskExecutionError(code, formatSshCommandFailure(code, {
      phase, exitStatus: failure.status, stdoutPresent: failure.stdoutPresent, stderrPresent: failure.stderrPresent,
      ...(code === 'ssh_command_failed' ? { reason: failure.code } : {}),
    }));
  }
  return sshCommandError(code, result, phase, code === 'ssh_command_failed' ? options?.serviceReason : undefined);
}
