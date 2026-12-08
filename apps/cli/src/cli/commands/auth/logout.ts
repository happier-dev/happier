import chalk from 'chalk';
import { existsSync, rmSync } from 'node:fs';

import { cmd, neutral, ok, warn } from '@happier-dev/cli-common/output';

import {
  CliReloginRequiredError,
  readStoredCredentials,
  type StoredCredentials,
} from '@/persistence';
import { configuration } from '@/configuration';
import { isDaemonStopIncompleteError } from '@/daemon/controlClient';
import { stopAllDaemonsBestEffort } from '@/daemon/multiDaemon';
import { clearActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSkillStore } from '@/prompts/skills/store/skillStore';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { signOutActiveHome } from './retireActiveHomeSignIn';

export async function retireAllLocalSignIns(): Promise<void> {
  const happyDir = configuration.happyHomeDir;
  clearActiveAccountSettingsSnapshot();
  await stopAllDaemonsBestEffort();
  if (existsSync(happyDir)) {
    await createSkillStore({ happyHomeDir: happyDir }).retire();
    rmSync(happyDir, { recursive: true, force: true });
  }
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
      let homeSignOutConfirmed = false;
      if (logoutAll) {
        await retireAllLocalSignIns();
      } else {
        const retired = await signOutActiveHome(credentials, signal, () => {
          console.log(ok('The Home signed out this device.'));
        });
        homeSignOutConfirmed = retired.homeSignOutConfirmed;
        if (retired.daemonStopped) console.log(ok('Stopped the daemon'));
      }

      if (logoutAll || homeSignOutConfirmed) console.log(ok('Signed out'));
      else console.log(warn('Signed out locally. Could not confirm sign-out with the Home.'));
      console.log(chalk.gray(`  Run ${cmd('happier auth login')} to sign in again.`));
    } catch (error) {
      if (isDaemonStopIncompleteError(error)) throw error;
      throw new Error(`Failed to logout: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    return;
  }

  console.log(neutral('Sign-out cancelled'));
}
