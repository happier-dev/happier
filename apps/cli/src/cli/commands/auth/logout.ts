import chalk from 'chalk';
import { existsSync, rmSync } from 'node:fs';

import { cmd, neutral, ok, warn } from '@happier-dev/cli-common/output';

import {
  CliReloginRequiredError,
  hasStoredSessionCredentialProvenance,
  readStoredCredentials,
  readStoredCredentialsForServerId,
  type StoredCredentials,
} from '@/persistence';
import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { listServerProfiles, type ServerProfile } from '@/server/serverProfiles';
import { isDaemonStopIncompleteError } from '@/daemon/controlClient';
import { stopAllDaemonsBestEffort } from '@/daemon/multiDaemon';
import { clearActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSkillStore } from '@/prompts/skills/store/skillStore';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { signOutActiveHome } from './retireActiveHomeSignIn';

/** Asks one saved Home to sign this device out; true only when the Home confirmed it. */
async function signOutSavedHome(profile: ServerProfile, signal?: AbortSignal): Promise<boolean> {
  let credentials: StoredCredentials | null;
  try {
    credentials = await readStoredCredentialsForServerId(profile.id);
  } catch (error) {
    if (error instanceof CliReloginRequiredError) return false;
    throw error;
  }
  // Only a stored session sign-in has a Home sign-in row to revoke.
  if (!credentials || !hasStoredSessionCredentialProvenance(credentials)) return true;
  const { token } = credentials;
  return profile.id === configuration.activeServerId
    ? await confirmAccountSignInLogout(token, signal)
    : await runWithServerHttpBaseUrl(profile.serverUrl, () => confirmAccountSignInLogout(token, signal));
}

/**
 * Signs this device out on every saved Home, then forgets all local sign-ins
 * and data. Local data is removed even when a Home could not confirm; those
 * Homes are returned so no caller claims a complete remote sign-out.
 */
export async function retireAllLocalSignIns(signal?: AbortSignal): Promise<Readonly<{ unconfirmedHomes: readonly ServerProfile[] }>> {
  const happyDir = configuration.happyHomeDir;
  clearActiveAccountSettingsSnapshot();
  await stopAllDaemonsBestEffort();
  let unconfirmedHomes: ServerProfile[] = [];
  if (existsSync(happyDir)) {
    const profiles = await listServerProfiles();
    const confirmed = await Promise.all(profiles.map(profile => signOutSavedHome(profile, signal)));
    unconfirmedHomes = profiles.filter((_, index) => !confirmed[index]);
    await createSkillStore({ happyHomeDir: happyDir }).retire();
    rmSync(happyDir, { recursive: true, force: true });
  }
  return { unconfirmedHomes };
}

export async function handleAuthLogout(args: string[], signal?: AbortSignal): Promise<void> {
  const logoutAll = args.includes('--all');
  const targetServerId = configuration.activeServerId;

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
      // The unusable credential is still present and can be cleared by confirmed logout.
    }
  }

  if (logoutAll) {
    console.log(warn('This signs you out of Happier on all servers and removes local data'));
  } else {
    console.log(warn(`This signs you out of Happier for server ${targetServerId}`));
    console.log(chalk.gray('  Sessions, Workflows and wakes this device started on other people’s Machines stop.'));
  }
  console.log(chalk.gray('  You will need to sign in again to use Happier.'));

  const confirmed = await promptConfirmYesNo(
    logoutAll ? 'Sign out everywhere and delete local data?' : 'Sign out?',
    { default: 'no', signal },
  );

  if (confirmed) {
    try {
      if (logoutAll) {
        const { unconfirmedHomes } = await retireAllLocalSignIns(signal);
        if (unconfirmedHomes.length === 0) console.log(ok('Signed out'));
        else {
          console.log(warn('Signed out locally. Could not confirm sign-out with these Homes:'));
          for (const home of unconfirmedHomes) console.log(chalk.gray(`  ${home.name} (${home.serverUrl})`));
        }
      } else {
        const retired = await signOutActiveHome(credentials, signal, () => {
          console.log(ok('The Home signed out this device.'));
        });
        if (retired.daemonStopped) console.log(ok('Stopped the daemon'));
        if (retired.homeSignOutConfirmed) console.log(ok('Signed out'));
        else console.log(warn('Signed out locally. Could not confirm sign-out with the Home.'));
      }
      console.log(chalk.gray(`  Run ${cmd('happier auth login')} to sign in again.`));
    } catch (error) {
      if (isDaemonStopIncompleteError(error)) throw error;
      throw new Error(`Failed to logout: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    return;
  }

  console.log(neutral('Sign-out cancelled'));
}
