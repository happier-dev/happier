import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { readStoredMachineRegistration, resolveMachineRegistrationPath, resolveRegisteredMachineId } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import type { completeTerminalConnectForTest } from '@happier-tests/ui-terminal-enrollment';
import { readAccountIdFromToken } from '../../../../../apps/cli/src/cloud/decodeJwtPayload';
import { resolveCliHomeStoragePaths } from '../../../../../apps/cli/src/configuration/homeStoragePaths';
import type { Settings } from '../../../../../apps/cli/src/persistence';
import { projectServerProfileObservation, readSavedProfileObservations } from '../../../../../apps/cli/src/server/serverProfileObservationsFile';
import type { TestAccountCliAuthCredentials } from '../cliAuth';
import type { EnvOverrides } from '../env';
import type { CliTestLaunchSpec } from '../process/cliLaunchSpec';
import { startCliAuthLoginForTerminalConnect } from '../uiE2e/cliTerminalConnect';

export async function loadTerminalEnrollmentApprover(): Promise<typeof completeTerminalConnectForTest> {
  return (await import('@happier-tests/ui-terminal-enrollment')).completeTerminalConnectForTest;
}

/** Await real CLI login and its Machine registration before exposing a target. */
export async function enrollProjectDaemonHome(params: Readonly<{
  completeTerminalConnect?: typeof completeTerminalConnectForTest;
  forceLogin?: false;
  serverUrl: string;
  webappUrl?: string;
  serverId: string;
  sourceOptions: string;
  account: Readonly<{ uiCredentials: TestAccountCliAuthCredentials; auth: Readonly<{ token: string }> }>;
  testDir: string;
  homeDir: string;
  cliLaunchSpec?: CliTestLaunchSpec;
  env?: EnvOverrides;
}>) {
  const { account, cliLaunchSpec, homeDir } = params;
  // Load the real UI approver before issuing the expiring pairing request.
  const completeTerminalConnect = params.completeTerminalConnect ?? await loadTerminalEnrollmentApprover();
  const login = await startCliAuthLoginForTerminalConnect({ testDir: join(params.testDir, 'login'),
    cliHomeDir: homeDir, serverUrl: params.serverUrl, webappUrl: params.webappUrl ?? params.serverUrl,
    forceLogin: params.forceLogin,
    cliLaunchSpec, waitForConnectUrlReady: false, env: { ...process.env, ...params.env, NODE_OPTIONS: params.sourceOptions,
      HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: cliLaunchSpec ? undefined : '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' } });
  try {
    await completeTerminalConnect({ connectUrl: login.connectUrl,
      canonicalServerUrl: params.serverUrl, homeServerIdentityId: params.serverId,
      credentials: account.uiCredentials, waitForSuccess: () => login.waitForSuccess() });
  } finally { await login.stop(); }
  return readEnrolledProjectDaemonHome({ homeDir, serverId: params.serverId, accountToken: account.auth.token });
}

export async function readProjectDaemonHomeProfile(homeDir: string, cliServerId?: string) {
  const { settingsFile } = resolveCliHomeStoragePaths(homeDir);
  const settings = JSON.parse(await readFile(settingsFile, 'utf8')) as Settings;
  const activeServerId = settings?.activeServerId;
  const profileId = cliServerId ?? activeServerId;
  const savedProfile = typeof profileId === 'string' ? settings.servers?.[profileId] : undefined;
  const profile = savedProfile && projectServerProfileObservation(
    readSavedProfileObservations(settingsFile)?.[savedProfile.id], savedProfile,
  );
  return {
    activeServerId,
    profileId: savedProfile?.id,
    descriptor: HomeConnectionDescriptorV1Schema.safeParse(profile?.homeConnectionDescriptor).data,
    descriptorAuthority: profile?.homeConnectionDescriptorAuthority,
  };
}

export async function readEnrolledProjectDaemonHome(params: Readonly<{
  homeDir: string;
  serverId: string;
  accountToken: string;
  cliServerId?: string;
}>) {
  const { homeDir } = params;
  const { profileId, descriptor, descriptorAuthority } = await readProjectDaemonHomeProfile(homeDir, params.cliServerId);
  if (typeof profileId !== 'string') {
    throw new Error('Production terminal login did not persist its Home profile');
  }
  if (descriptorAuthority !== 'exact' || descriptor?.homeServerIdentityId !== params.serverId) {
    throw new Error(`Production terminal login did not persist its authenticated Home descriptor in profile ${profileId}`);
  }
  const { serversDir } = resolveCliHomeStoragePaths(homeDir);
  const registration = await readStoredMachineRegistration(resolveMachineRegistrationPath(serversDir, profileId));
  const machineId = registration && resolveRegisteredMachineId(registration, readAccountIdFromToken(params.accountToken));
  if (!machineId) throw new Error('Production terminal login omitted its Account Machine identity');
  return { homeDir, serverId: profileId, machineId };
}
