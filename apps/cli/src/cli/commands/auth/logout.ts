import chalk from 'chalk';
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

import { resolveRelayRuntimeDefaults } from '@happier-dev/cli-common/firstPartyRuntime';
import { cmd, neutral, ok, warn } from '@happier-dev/cli-common/output';
import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';

import {
  CliReloginRequiredError,
  hasStoredSessionCredentialProvenance,
  readStoredCredentials,
  readStoredCredentialsForServerId,
  type StoredCredentials,
} from '@/persistence';
import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { renewCredentialForActionInvocation } from '@/auth/refreshStoredCredentials';
import { assertCommandArguments } from '@/cli/commands/shared/argvFlags';
import { configuration } from '@/configuration';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { listServerProfiles } from '@/server/serverProfiles';
import { isDaemonStopIncompleteError } from '@/daemon/controlClient';
import { stopAllDaemonsBestEffort } from '@/daemon/multiDaemon';
import { clearActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveStacksRoot } from '@/agent/tools/trace/resolveStackToolTraceDir';
import { createSkillStore } from '@/prompts/skills/store/skillStore';
import { confirmSignInRemoval } from './confirmSignInRemoval';
import { signOutActiveHome } from './retireActiveHomeSignIn';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type SignOutHome = Readonly<{ id: string; name: string; serverUrl?: string; serverHttpBaseUrl?: string }>;

async function confirmHomeSignOut(home: SignOutHome, signal?: AbortSignal): Promise<boolean> {
  let credentials: StoredCredentials | null;
  try {
    credentials = await readStoredCredentialsForServerId(home.id);
  } catch (error) {
    if (error instanceof CliReloginRequiredError) return false;
    throw error;
  }
  // Only a stored session sign-in has a Home sign-in row to revoke.
  if (!credentials || !hasStoredSessionCredentialProvenance(credentials)) return true;
  const { serverHttpBaseUrl } = home;
  if (!serverHttpBaseUrl) return false;
  const { token } = await renewCredentialForActionInvocation(home.id, credentials, { serverHttpBaseUrl, signal });
  return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => confirmAccountSignInLogout(token, signal));
}

async function listLocalSignInServerIds(): Promise<Set<string>> {
  const { activeServerId, serversDir } = configuration;
  const entries = await readdir(serversDir, { withFileTypes: true }).catch(error => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
  return new Set([activeServerId, 'cloud', ...entries
    .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
    .map(entry => entry.name)]);
}

function isInside(path: string, folder: string): boolean {
  const inner = relative(folder, path);
  return inner !== '' && inner !== '..' && !inner.startsWith(`..${sep}`) && !isAbsolute(inner);
}

/** The folders inside the real path of the Happier folder that hold Homes hosted on this computer: program, data and backups. */
function findHostedHomeFolders(happyDir: string): string[] {
  const folders = [
    ...PUBLIC_RELEASE_RING_IDS.map(channel => resolveRelayRuntimeDefaults({ mode: 'user', channel, homeDir: homedir() }).installRoot),
    resolveStacksRoot({}),
    resolveStacksRoot(process.env),
  ];
  return [...new Set(folders.filter(folder => existsSync(folder))
    // Only the parent is resolved: a folder that is itself a link is kept as that link.
    .map(folder => join(realpathSync(dirname(folder)), basename(folder)))
    .filter(folder => isInside(folder, happyDir)))];
}

function removeFolderExcept(folder: string, kept: readonly string[]): void {
  if (!kept.some(path => isInside(path, folder))) {
    rmSync(folder, { recursive: true, force: true });
    return;
  }
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (!kept.includes(path)) removeFolderExcept(path, kept);
  }
}

/**
 * Signs this device out on its saved Homes and the selected one, then forgets all local sign-ins
 * and data. A Home hosted here isn't this device's sign-in: its folders stay.
 * Local data is removed even when a Home could not confirm; those Homes are returned so no caller claims a complete remote sign-out.
 */
export async function retireAllLocalSignIns(signal?: AbortSignal): Promise<Readonly<{
  unconfirmedHomes: readonly SignOutHome[];
  keptHomeFolders: readonly string[];
}>> {
  const happyDir = configuration.happyHomeDir;
  clearActiveAccountSettingsSnapshot();
  await stopAllDaemonsBestEffort();
  let unconfirmedHomes: SignOutHome[] = [];
  let keptHomeFolders: string[] = [];
  if (existsSync(happyDir)) {
    const profiles = await listServerProfiles();
    const { activeServerId, serverUrl } = configuration;
    const homes = new Map<string, SignOutHome>(profiles.map(profile => [profile.id, {
      id: profile.id,
      name: profile.name,
      serverUrl: profile.serverUrl,
      serverHttpBaseUrl: profile.id === activeServerId ? resolveServerHttpBaseUrl() : resolveServerProfileApiUrl(profile),
    }]));
    // Only the selected Home has a known address when it was never saved.
    for (const id of await listLocalSignInServerIds()) {
      if (homes.has(id)) continue;
      homes.set(id, id === activeServerId && serverUrl
        ? { id, name: serverUrl, serverHttpBaseUrl: resolveServerHttpBaseUrl() }
        : { id, name: id });
    }
    const targets = [...homes.values()];
    const confirmed = await Promise.all(targets.map(home => confirmHomeSignOut(home, signal)));
    unconfirmedHomes = targets.filter((_, index) => !confirmed[index]);
    await createSkillStore({ happyHomeDir: happyDir }).retire();
    // The Happier folder can be a link; what it names is what has to go.
    const realHappyDir = realpathSync(happyDir);
    keptHomeFolders = findHostedHomeFolders(realHappyDir);
    removeFolderExcept(realHappyDir, keptHomeFolders);
    if (realHappyDir !== happyDir && !existsSync(realHappyDir)) rmSync(happyDir, { force: true });
  }
  return { unconfirmedHomes, keptHomeFolders };
}

export async function handleAuthLogout(args: string[], signal?: AbortSignal): Promise<void> {
  assertCommandArguments(args, {
    usage: 'Usage: happier auth logout [--all] [--yes]\nFor another Home: happier --server <name-or-id> auth logout',
    startIndex: 0,
    booleanFlags: ['--all', '--yes'],
    maxPositionals: 0,
  });
  const logoutAll = args.includes('--all');

  let credentials: StoredCredentials | null = null;
  if (!logoutAll) {
    try {
      credentials = await readStoredCredentials();
      if (!credentials) {
        console.log(neutral('Not signed in'));
        return;
      }
    } catch (error) {
      if (!(error instanceof CliReloginRequiredError)) throw error;
      // The unusable credential is still present and logout clears it.
    }
  }

  const { activeServerId } = configuration;
  const confirmed = await confirmSignInRemoval({
    serverIds: logoutAll ? await listLocalSignInServerIds() : [activeServerId],
    yes: args.includes('--yes'),
    ...(logoutAll ? { reason: 'This signs you out of every Home and deletes all sign-ins and local Happier data on this computer.' } : {}),
    question: logoutAll ? 'Sign out everywhere and delete local data?' : 'Sign out and delete the recovery key from this computer?',
    signal,
  });
  if (!confirmed) return;

  try {
    if (logoutAll) {
      const { unconfirmedHomes, keptHomeFolders } = await retireAllLocalSignIns(signal);
      if (unconfirmedHomes.length === 0) console.log(ok('Signed out'));
      else {
        console.log(warn('Signed out locally. Could not confirm sign-out with these Homes:'));
        for (const home of unconfirmedHomes) console.log(chalk.gray(`  ${home.name}${home.serverUrl ? ` (${home.serverUrl})` : ''}`));
      }
      if (keptHomeFolders.length > 0) {
        console.log(chalk.gray(`  Kept the Homes hosted on this computer, with their data: ${keptHomeFolders.join(', ')}`));
      }
    } else {
      const retired = await signOutActiveHome(credentials, signal, () => {
        console.log(ok('The Home signed out this device.'));
      });
      if (retired.daemonStopped) console.log(ok('Stopped the daemon'));
      if (retired.homeSignOutConfirmed) {
        console.log(ok('Signed out'));
        console.log(chalk.gray('  Sessions, Workflows and wakes this device started on other people’s Machines stop.'));
      } else console.log(warn('Signed out locally. Could not confirm sign-out with the Home.'));
    }
    console.log(chalk.gray(`  Run ${cmd(`${readCliToolName()} auth login`)} to sign in again.`));
  } catch (error) {
    if (isDaemonStopIncompleteError(error)) throw error;
    throw new Error(`Failed to logout: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}
