import os from 'node:os';

import { configuration } from '@/configuration';
import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness';
import { clearCredentials, readStoredCredentials } from '@/persistence';
import { returnNullOnCliReloginRequired } from '@/auth/returnNullOnCliReloginRequired';
import { ensureLocalMachineId, readMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { authAndSetupMachineIfNeeded, resolveMachineSignInRePairTarget } from '@/ui/auth';
import { isDaemonWaitingForSignIn } from '@/daemon/homeRouteStatus';
import { inspectDaemonRunningStateAndCleanupStaleState, isDaemonStopIncompleteError, stopDaemon } from '@/daemon/controlClient';
import { logger } from '@/ui/logger';
import { warnAboutPrivateHomeHttp } from '@/server/warnAboutPrivateHomeHttp';
import { applyResolvedServerSelection, resolveServerSelectionFromArgs, type EphemeralResolvedServerSelection } from '@/server/serverSelection';
import { createOutputBuilder, definitionList, errorFrame, ok, warn } from '@happier-dev/cli-common/output';
import { argvBeforeOptionTerminator, hasFlagValue } from '@/cli/commands/shared/argvFlags';

import { confirmSignInRemoval } from './confirmSignInRemoval';
import { showAuthHelp } from './help';
import { resolveAuthMethodFlag } from './methodFlag';
import { AUTHENTICATION_DECLINED_EXIT_CODE, type SignInFailure } from './exitCodes';
import { projectSafeAuthError } from './errorDiagnostic';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

function readWaitTimeoutSecondsFlag(args: readonly string[]): number | null {
  const index = args.indexOf('--wait-timeout');
  if (index < 0) return null;
  const raw = String(args[index + 1] ?? '').trim();
  const seconds = Number.parseInt(raw, 10);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    console.error(errorFrame('Invalid --wait-timeout', ['It needs a positive number of seconds, for example --wait-timeout 300.']));
    process.exit(1);
  }
  return seconds;
}

/** An old registration can lack its Account. Name it while its token still can, so another Account never gets this Machine. */
async function recordMachineAccountBeforeClearing(token: string | undefined): Promise<void> {
  const accountId = token ? readAccountIdFromToken(token) : null;
  const registration = await readMachineRegistration();
  if (accountId && registration.machineId && !registration.accountId) await ensureLocalMachineId({ accountId });
}

export async function handleAuthLogin(
  args: string[],
  signal?: AbortSignal,
  prefixSelection?: EphemeralResolvedServerSelection,
): Promise<SignInFailure | void> {
  signal?.throwIfAborted();
  if (args.includes('--help') || args.includes('-h')) {
    showAuthHelp();
    return;
  }

  const { rest, selection } = await resolveServerSelectionFromArgs(args);
  if (selection) {
    await applyResolvedServerSelection(selection, {
      ...(selection.webappUrlIsDefault ? { preserveExistingWebappUrl: true } : {}),
    });
  }
  args = rest;
  const selectedHome = selection ?? prefixSelection;
  const preferAdvertisedWebappUrl = selectedHome?.webappUrlIsDefault
    && configuration.webappUrl === selectedHome.webappUrl;
  const selectionHint = selectedHome?.application.kind === 'ephemeralEnv' && selectedHome.homeTarget.authority === 'manual_url'
    ? 'Add --persist to keep this Home selected for later commands.'
    : null;

  const callerIntent = args.includes('--no-daemon-start') ? 'setup-managed' : 'standalone';
  const requireAccountMaterial = args.includes('--recover-account-material');
  const options = argvBeforeOptionTerminator(args);
  const forceAuth = args.includes('--force') || args.includes('-f');
  let requireManualSignIn = forceAuth;
  const keepMachineId = options.includes('--keep-machine-id');
  if (keepMachineId && (!options.includes('--force') && !options.includes('-f')
    || hasFlagValue(options, '--email') || hasFlagValue(options, '--key') || requireAccountMaterial)) {
    console.error(errorFrame('Invalid --keep-machine-id', ['Use --force --keep-machine-id with browser or mobile pairing.']));
    process.exit(1);
  }
  const rePair = keepMachineId ? await resolveMachineSignInRePairTarget().catch(error => {
    console.error(errorFrame('Sign-in failed', [projectSafeAuthError(error).message]));
    process.exit(1);
  }) : undefined;
  const noOpen = args.includes('--no-open') || args.includes('--no-browser') || args.includes('--no-browser-open');
  const printConfigureLinks = args.includes('--print-configure-links');
  const waitTimeoutSeconds = readWaitTimeoutSecondsFlag(args);
  let method: 'web' | 'mobile' | null = null;
  try {
    method = resolveAuthMethodFlag(args);
  } catch (error) {
    console.error(errorFrame('Invalid --method', [error instanceof Error ? error.message : 'Invalid --method flag']));
    process.exit(1);
  }
  if (method) process.env.HAPPIER_AUTH_METHOD = method;

  if (noOpen) {
    process.env.HAPPIER_NO_BROWSER_OPEN = '1';
  }

  if (printConfigureLinks) {
    process.env.HAPPIER_AUTH_PRINT_CONFIGURE_LINKS = '1';
  }

  if (waitTimeoutSeconds !== null) {
    process.env.HAPPIER_AUTH_WAIT_TIMEOUT_MS = String(waitTimeoutSeconds * 1000);
  }

  const confirmReplacingSignIn = () => confirmSignInRemoval({
    serverIds: [configuration.activeServerId],
    yes: options.includes('--yes'),
    question: 'Sign in again and delete the recovery key from this computer?',
    signal,
  });

  let daemonWaitingForSignIn = false;
  const stopDaemonBeforeReplacingSignIn = async () => {
    if (!rePair) {
      const current = await inspectDaemonRunningStateAndCleanupStaleState().catch(() => null);
      if (current?.status === 'starting' && 'state' in current && isDaemonWaitingForSignIn(current.state.homeRoute)) {
        daemonWaitingForSignIn = true;
        return;
      }
    }
    const stopped = await stopDaemon();
    console.log(ok(stopped.status === 'stopped' ? 'Stopped daemon' : 'No daemon was running'));
  };

  if (forceAuth) {
    const existing = !rePair ? await readStoredCredentials({ forSignIn: true }).catch(returnNullOnCliReloginRequired) : null;
    const out = createOutputBuilder();
    out.line(warn('Force authentication requested.'));
    out.blank();
    out.section('This will:', (section) => {
      section.bullets([
        ...(rePair ? ['Keep the existing Machine ID and replace its sign-in after Home confirms re-pairing']
          : ['Clear existing credentials']),
        rePair ? 'Stop daemon if running' : 'Stop the daemon unless it is waiting for a new sign-in',
        rePair ? 'Pair again from the same Account' : 'Sign in again; the same Account keeps this Machine',
      ]);
    });
    console.log(out.render());
    if (!await confirmReplacingSignIn()) return { code: 'cancelled' };

    try {
      logger.debug('Stopping daemon for force auth...');
      await stopDaemonBeforeReplacingSignIn();
    } catch (error) {
      if (isDaemonStopIncompleteError(error)) throw error;
      logger.debug('Daemon was not running or failed to stop:', projectSafeAuthError(error));
    }

    if (!rePair) {
      await recordMachineAccountBeforeClearing(existing?.token);
      await clearCredentials();
      console.log(ok('Cleared credentials'));
    }

    console.log('');
  }

  if (!forceAuth) {
    const readiness = await resolveActiveServerAuthReadiness({ forSignIn: true, ...(signal ? { signal } : {}) });
    let existingCreds = readiness.credentials;

    if (readiness.unusableReason === 'credentials-rejected' && existingCreds) {
        requireManualSignIn = true;
        const out = createOutputBuilder();
        out.line(warn('Stored credentials were rejected by the selected server'));
        out.line('  Repairing local authentication state before logging in again...');
        out.blank();
        console.log(out.render());
        if (!await confirmReplacingSignIn()) return { code: 'cancelled' };

        try {
          logger.debug('Stopping daemon before auth repair...');
          await stopDaemonBeforeReplacingSignIn();
        } catch (error) {
          if (isDaemonStopIncompleteError(error)) throw error;
          logger.debug('Daemon was not running or failed to stop during auth repair:', projectSafeAuthError(error));
        }

        await recordMachineAccountBeforeClearing(existingCreds.token);
        await clearCredentials();
        existingCreds = null;
    }

    if (
      readiness.authenticated
      && existingCreds
      && readiness.machineRegistered
      && !requireAccountMaterial
    ) {
      const out = createOutputBuilder();
      out.line(ok('Already authenticated'));
      if (selectionHint) out.line(selectionHint);
      out.definitionList([
        { label: 'Machine ID', value: readiness.machineId ?? '' },
        { label: 'Host', value: os.hostname() },
      ], { indent: '  ' });
      out.line(`  Use '${readCliToolName()} auth login --force' to re-authenticate`);
      console.log(out.render());
      return;
    }

    if (existingCreds && !readiness.machineRegistered && !readiness.machineRegistrationReason) {
      const out = createOutputBuilder();
      out.line(warn('Credentials exist but machine ID is missing'));
      out.line(`  This can happen if --auth flag was used previously`);
      out.line(`  Fixing by setting up machine...`);
      out.blank();
      console.log(out.render());
    }
  }

  try {
    if (callerIntent === 'standalone') warnAboutPrivateHomeHttp(configuration.apiServerUrl);
    const result = await authAndSetupMachineIfNeeded({
      callerIntent,
      explicitSignIn: true,
      ...(preferAdvertisedWebappUrl ? { preferAdvertisedWebappUrl: true } : {}),
      ...(daemonWaitingForSignIn ? { deferDaemonAutostart: true } : {}),
      ...(requireManualSignIn ? { requireManualSignIn: true } : {}),
      ...(requireAccountMaterial ? { requireAccountMaterial: true } : {}),
      ...(rePair ? { rePair } : {}),
      ...(signal ? { signal } : {}),
    });
    const out = createOutputBuilder();
    out.blank();
    out.line(ok('Signed in'));
    if (selectionHint) out.line(selectionHint);
    out.definitionList([
      { label: 'Machine ID', value: result.machineId },
    ], { indent: '  ' });
    console.log(out.render());
    if (callerIntent === 'standalone') {
      const { printServiceInstallHintAfterStandaloneAuthentication } = await import('../backgroundServiceFollowUp');
      // Signing in already succeeded; a failed service inventory read must not report it as failed.
      await printServiceInstallHintAfterStandaloneAuthentication().catch((error: unknown) => {
        logger.debug('[AUTH] Skipped background-service hint after sign-in', error);
      });
    }
  } catch (error) {
    const failure = projectSafeAuthError(error);
    if (failure.code === 'authentication_declined') {
      console.error(warn(failure.message));
      process.exit(AUTHENTICATION_DECLINED_EXIT_CODE);
    }
    console.error(errorFrame('Sign-in failed', [failure.message]));
    process.exit(1);
  }
}
