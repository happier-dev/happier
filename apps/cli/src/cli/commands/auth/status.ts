import os from 'node:os';

import { formatRelayAccountIdentity } from '@/auth/formatRelayAccountIdentity';
import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness';
import { validateStoredAuthTokenAgainstActiveServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { fetchServerFeaturesSnapshot, isOlderHome, OLDER_HOME_MESSAGE } from '@/features/serverFeaturesClient';
import { configuration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import { applyServerSelectionFromArgs } from '@/server/serverSelection';
import { MACHINE_PAIR_AGAIN_MESSAGE } from '@/api/machine/machineRegistrationErrors';
import { cmd, definitionList, fail, gray, neutral, ok, sectionTitle, warn } from '@happier-dev/cli-common/output';

export async function handleAuthStatus(argv: string[] = [], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const resolvedArgv = await applyServerSelectionFromArgs(argv);
  const json = wantsJson(resolvedArgv);
  let daemonStatus: Promise<boolean> | undefined;
  const readiness = await resolveActiveServerAuthReadiness({
    ...(signal ? { signal } : {}),
    readCredentialsFn: async () => {
      const credentials = await readStoredCredentials();
      if (!credentials?.refreshCredential) return credentials;
      const { renewStoredProfileCredential } = await import('@/auth/refreshStoredCredentials');
      return await renewStoredProfileCredential(configuration.activeServerId, credentials, { signal });
    },
    validateTokenFn: (token, validationSignal) => {
      daemonStatus = import('@/daemon/controlClientCore')
        .then(({ checkIfDaemonRunningAndCleanupStaleState }) => checkIfDaemonRunningAndCleanupStaleState())
        .catch(() => false);
      return validateStoredAuthTokenAgainstActiveServer(token, validationSignal);
    },
  });
  const credentials = readiness.credentials;

  if (json && !credentials) {
    // credentialState separates a fresh Machine (`missing`) from rejected credentials (`invalid`).
    await printJsonEnvelope({ ok: false, kind: 'auth_status', error: {
      code: 'not_authenticated', credentialState: readiness.credentialState, ...(readiness.credentialReason ? { reason: readiness.credentialReason } : {}),
    } });
    return;
  }

  if (!json) {
    console.log(sectionTitle('Authentication'));
  }

  if (!credentials) {
    console.log(fail('Not authenticated'));
    if (readiness.credentialReason) console.log(gray(`  Reason: ${readiness.credentialReason}`));
    console.log(gray(`  Run ${cmd('happier auth login')} to sign in.`));
    return;
  }

  if (!readiness.authenticated) {
    if (readiness.credentialState === 'unknown') {
      if (json) {
        await printJsonEnvelope({
          ok: false,
          kind: 'auth_status',
          error: {
            code: 'auth_status_unavailable',
            ...(readiness.credentialReason ? { reason: readiness.credentialReason } : {}),
            message: 'Stored credentials could not be verified against the selected server.',
          },
        });
        return;
      }

      console.log(warn('Stored credentials found, but server validation is unavailable'));
      if (readiness.credentialReason) console.log(gray(`  Reason: ${readiness.credentialReason}`));
      console.log('  Your local credentials were kept. Try again when the selected server is reachable.');
      return;
    }

    if (json) {
      await printJsonEnvelope({ ok: false, kind: 'auth_status', error: {
        code: 'not_authenticated', credentialState: readiness.credentialState,
      } });
      return;
    }

    console.log(fail('Not authenticated'));
    console.log(gray('  The selected server rejected the stored credentials.'));
    console.log(gray(`  Run ${cmd('happier auth login --force')} to sign in again.`));
    return;
  }

  const machineId = readiness.machineId;
  const machineRegistered = readiness.machineRegistered;
  const daemonRunning = await (daemonStatus ?? false);

  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'auth_status',
      data: {
        serverId: configuration.activeServerId,
        authenticated: true,
        accountId: readAccountIdFromToken(credentials.token),
        credentialState: readiness.credentialState,
        encryption: { type: credentials.encryption?.type ?? 'none' },
        machineRegistered,
        machineRegistrationState: readiness.machineRegistrationState,
        ...(readiness.machineRegistrationReason ? { machineRegistrationReason: readiness.machineRegistrationReason } : {}),
        accountLabel: readiness.accountLabel,
        ...(machineRegistered ? { machineId: machineId ?? '' } : {}),
        host: os.hostname(),
        happyHomeDir: configuration.happyHomeDir,
        daemonRunning,
      },
    });
    return;
  }

  console.log(ok(`Signed in to ${formatRelayAccountIdentity({
    serverUrl: configuration.publicServerUrl || configuration.serverUrl,
    accountLabel: readiness.accountLabel,
    accountId: readAccountIdFromToken(credentials.token),
  })}`));
  console.log(definitionList([{ label: 'Server ID', value: configuration.activeServerId }], { indent: '  ' }));

  if (machineRegistered) {
    console.log(ok('Machine registered'));
  } else if (readiness.machineRegistrationReason) {
    console.log(warn('Machine not registered'));
    console.log(gray(`  ${MACHINE_PAIR_AGAIN_MESSAGE}`));
    console.log(gray(`  Reason: ${readiness.machineRegistrationReason}`));
  } else {
    console.log(warn('Machine not registered'));
    const older = isOlderHome(await fetchServerFeaturesSnapshot({ serverUrl: resolveServerHttpBaseUrl() }));
    // The daemon registers this computer when it starts; signing in again would clear a working sign-in.
    const next = daemonRunning ? 'happier auth login --force' : 'happier daemon start';
    console.log(gray(older ? `  ${OLDER_HOME_MESSAGE}` : `  Run ${cmd(next)} to fix this.`));
  }
  console.log(daemonRunning ? ok('Daemon running') : neutral('Daemon not running'));
  console.log(definitionList([
    ...(machineRegistered ? [{ label: 'Machine ID', value: machineId ?? '' }, { label: 'Host', value: os.hostname() }] : []),
    { label: 'Data directory', value: configuration.happyHomeDir },
  ], { indent: '  ' }));
}
