import type { CommandContext } from '@/cli/commandRegistry';

import { argvBeforeOptionTerminator, hasFlagValue } from '@/cli/commands/shared/argvFlags';
import { showAuthHelp } from './auth/help';
import type { SignInFailure } from './auth/exitCodes';
import { wantsJson, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const PREPARE_HOSTED_MANAGED_PAIRING_AUTH_SUBCOMMAND = 'prepare-hosted-managed-pairing';

/** `login` returns the failure it already reported, so a command that runs it cannot take it for a sign-in. */
export async function handleAuthCommand(
  args: string[],
  signal?: AbortSignal,
  explicitServerSelection?: CommandContext['explicitServerSelection'],
): Promise<SignInFailure | void> {
  const subcommand = args[0];
  if (subcommand === 'password') {
    await (await import('./auth/accountSecurity')).handleAuthPasswordCommand(args.slice(1), signal);
    return;
  }
  if (subcommand === 'email') {
    await (await import('./auth/nativeEmail')).handleAuthEmailNativeCommand(args.slice(1), signal);
    return;
  }
  args = await (await import('./auth/stdinSecrets')).expandAuthSecretsFromStdin(args);

  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    showAuthHelp();
    return;
  }

  switch (subcommand) {
    case 'api-tokens':
      await (await import('./auth/apiTokens')).handleAuthApiTokens(args.slice(1), signal);
      return;
    case 'devices':
      await (await import('./auth/devices')).handleAuthDevices(args.slice(1), signal);
      return;
    case 'security':
      await (await import('./auth/accountSecurity')).handleAuthSecurityCommand(args.slice(1), signal);
      return;
    case 'recovery-key':
      if (args[1] === 'validate') {
        await (await import('./auth/recoveryKey')).handleRecoveryKeyValidation(args.slice(2));
        return;
      }
      await (await import('./auth/nativeEmail')).handleAuthEmailNativeCommand(['recovery-key', ...args.slice(1)], signal);
      return;
    case 'vault-recovery':
      await (await import('./auth/vaultRecovery')).handleVaultRecoveryCommand(args.slice(1), signal);
      return;
    case 'login':
      if (hasFlagValue(args.slice(1), '--key')) {
        return await (await import('./auth/nativeEmail')).handleAuthEmailNativeCommand(['recovery-key', 'login', ...args.slice(1)], signal);
      }
      if (argvBeforeOptionTerminator(args).includes('--keep-machine-id')) {
        return await (await import('./auth/login')).handleAuthLogin(args.slice(1), signal, explicitServerSelection);
      }
      if (hasFlagValue(args.slice(1), '--email')) {
        return await (await import('./auth/nativeEmail')).handleAuthEmailNativeCommand(['login', ...args.slice(1)], signal);
      }
      return await (await import('./auth/login')).handleAuthLogin(args.slice(1), signal, explicitServerSelection);
    case 'request':
      await (await import('./auth/request')).handleAuthRequest(args.slice(1), signal);
      return;
    case PREPARE_HOSTED_MANAGED_PAIRING_AUTH_SUBCOMMAND:
      await (await import('./auth/request')).handleAuthRequest(args.slice(1), signal, undefined, 'hosted-pairing');
      return;
    case 'approve':
      await (await import('./auth/approve')).handleAuthApprove(args.slice(1), signal, explicitServerSelection);
      return;
    case 'wait':
      await (await import('./auth/wait')).handleAuthWait(args.slice(1), signal);
      return;
    case 'pair-remote':
      await (await import('./auth/pairRemote')).handleAuthPairRemote(args.slice(1), signal);
      return;
    case 'enroll-remote':
      await (await import('./auth/enrollRemote')).handleAuthEnrollRemote(args.slice(1), signal);
      return;
    case 'logout':
      await (await import('./auth/logout')).handleAuthLogout(args.slice(1), signal);
      return;
    case 'status': {
      const endHomeWaits = (await import('@/api/client/silentHomeWait')).waitOnceForSilentHomes();
      try {
        await (await import('./auth/status')).handleAuthStatus(args.slice(1), signal);
      } finally {
        endHomeWaits();
      }
      return;
    }
    case 'keep-encryption-keys':
      await (await import('./auth/keepEncryptionKeys')).handleAuthKeepEncryptionKeys(args.slice(1), signal);
      return;
    case 'service':
      await (await import('./auth/service')).handleAuthServiceCommand(args.slice(1), signal);
      return;
    default:
      const { errorFrame } = await import('@happier-dev/cli-common/output');
      console.error(errorFrame('Error:', [`Unknown auth subcommand. Run \`${readCliToolName()} auth help\` for supported commands.`]));
      showAuthHelp();
      process.exit(1);
  }
}

export async function handleAuthCliCommand(context: CommandContext): Promise<void> {
  try {
    await handleAuthCommand(context.args.slice(1), context.signal, context.explicitServerSelection);
  } catch (error) {
    const [
      { projectSafeAuthError },
      { readGuestAuthErrorCode, readGuestAuthCarrierFailure, readHomeAuthorityMismatchFacts },
    ] = await Promise.all([
      import('./auth/errorDiagnostic'),
      import('@happier-dev/protocol/ssh/commandFailure'),
    ]);
    const diagnostic = projectSafeAuthError(error);
    const authority = diagnostic.code === 'HOME_AUTHORITY_MISMATCH' ? readHomeAuthorityMismatchFacts(diagnostic) : undefined;
    const phase = context.args[1];
    const category = diagnostic.status !== undefined ? 'http_error' : diagnostic.authCategory ?? 'auth_error';
    const carrierFailure = error && typeof error === 'object' && 'carrierFailure' in error
      ? readGuestAuthCarrierFailure(diagnostic.code, error.carrierFailure) : undefined;
    const exitCode = phase === 'wait' && diagnostic.code === 'AUTH_WAIT_INVALID_ARGUMENT' ? 2 : 1;
    if (phase === 'approve' && wantsJson(context.args)
      && (await import('./auth/approve')).usesCliHomeQrApprovalInput(context.args.slice(2))) {
      const { KeptHomeEnrollmentDestinationError } = await import('@/auth/terminalAuthEnrollmentClient');
      const gatewayUrl = error instanceof KeptHomeEnrollmentDestinationError ? error.gatewayUrl : undefined;
      await writeJsonStdout({ success: false, error: { ...diagnostic, ...(gatewayUrl ? { gatewayUrl } : {}) } });
      process.exit(exitCode);
    }
    if (phase === 'enroll-remote' && context.args.includes('--json-lines')) {
      const code = context.signal?.aborted ? 'AUTH_ENROLL_REMOTE_CANCELLED'
        : readGuestAuthErrorCode(diagnostic.code) ?? 'AUTH_ENROLL_REMOTE_FAILED';
      const carrierFailure = error
        && typeof error === 'object' && 'carrierFailure' in error
        ? readGuestAuthCarrierFailure(code, error.carrierFailure) : undefined;
      if (carrierFailure) {
        const { logger } = await import('@/ui/logger');
        logger.infoFile('[AUTH ENROLLMENT] Carrier failure', { code, ...carrierFailure });
        logger.flushSync();
      }
      await writeJsonStdout({ v: 1, ok: false, kind: 'auth_enroll_remote', error: { code,
        category: code === 'AUTH_ENROLL_REMOTE_CANCELLED' ? 'cancelled'
          : code === 'AUTH_ENROLL_REMOTE_TIMEOUT' ? 'deadline_elapsed'
          : category,
        ...(diagnostic.status !== undefined ? { status: diagnostic.status } : {}),
        ...(carrierFailure ? { carrierFailure } : {}),
        ...authority,
      } });
      process.exit(exitCode);
    }
    if ((phase === 'request' || phase === PREPARE_HOSTED_MANAGED_PAIRING_AUTH_SUBCOMMAND || phase === 'wait')
      && wantsJson(context.args)) {
      // Auth errors may carry HTTP bodies and pairing secrets. Finite remote
      // enrollment consumes only this credential-free diagnostic projection.
      const [{ classifyServerEndpointError }, { KeptHomeEnrollmentDestinationError }] = await Promise.all([
        import('@/api/client/classifyServerEndpointError'), import('@/auth/terminalAuthEnrollmentClient'),
      ]);
      const availability = classifyServerEndpointError(error);
      const registrationRefusal = (await import('@/api/machine/machineRegistrationErrors')).readMachineRegistrationRefusal(error);
      const homeUnavailable = phase === 'wait' && ['network', 'timeout', 'server_error', 'dependency_unavailable', 'rate_limited'].includes(availability.kind);
      await writeJsonStdout({ v: 1, ok: false, kind: phase === 'wait' ? 'auth_wait' : 'auth_request', error: {
        code: homeUnavailable ? 'AUTH_WAIT_HOME_UNAVAILABLE'
          : readGuestAuthErrorCode(diagnostic.code) ?? (phase === 'wait' ? 'AUTH_WAIT_FAILED' : 'AUTH_REQUEST_FAILED'),
        category,
        // These texts are the CLI's own next step, never Home or credential data.
        ...(registrationRefusal ? { message: registrationRefusal.message }
          : error instanceof KeptHomeEnrollmentDestinationError || diagnostic.code === 'HOME_TOO_OLD'
            || (phase === 'wait' && diagnostic.code === 'AUTH_REQUEST_DECLINED')
            ? { message: diagnostic.message } : {}),
        ...(carrierFailure ? { carrierFailure } : {}),
        ...(diagnostic.status !== undefined ? { status: diagnostic.status } : {}),
        ...(diagnostic.serverCode !== undefined ? { serverCode: diagnostic.serverCode } : {}),
        ...authority,
      } });
      process.exit(exitCode);
    }
    const { errorFrame } = await import('@happier-dev/cli-common/output');
    console.error(errorFrame('Error:', [diagnostic.message]));
    if (process.env.DEBUG) {
      // Error objects from HTTP clients retain request bodies, response bodies,
      // headers, and config. Project only allowlisted actionable fields at the CLI
      // boundary so pairing and credential material cannot reach diagnostics.
      console.error(diagnostic);
    }
    process.exit(exitCode);
  }
}
