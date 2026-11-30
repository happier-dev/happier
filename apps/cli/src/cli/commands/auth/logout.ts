import chalk from 'chalk';
import { existsSync, rmSync } from 'node:fs';

import { cmd, neutral, ok, warn } from '@happier-dev/cli-common/output';

import {
  CliReloginRequiredError,
  clearCredentials,
  hasStoredSessionCredentialProvenance,
  readStoredCredentials,
  type StoredCredentials,
} from '@/persistence';
import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import { configuration } from '@/configuration';
import { isDaemonStopIncompleteError, stopDaemon } from '@/daemon/controlClient';
import { stopAllDaemonsBestEffort } from '@/daemon/multiDaemon';
import { clearActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSkillStore } from '@/prompts/skills/store/skillStore';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { clearServerScopedAuthState } from './clearServerScopedAuthState';

export async function handleAuthLogout(args: string[], signal?: AbortSignal): Promise<void> {
  const logoutAll = args.includes('--all');
  const happyDir = configuration.happyHomeDir;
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
      // Logout revokes this process's Account Settings incumbent even when a
      // best-effort daemon stop cannot complete. A later login publishes a
      // fresh lifecycle through the canonical snapshot owner.
      clearActiveAccountSettingsSnapshot();
      let homeSignOutConfirmed = false;
      if (logoutAll) {
        await stopAllDaemonsBestEffort();
        if (existsSync(happyDir)) {
          await createSkillStore({ happyHomeDir: happyDir }).retire();
          rmSync(happyDir, { recursive: true, force: true });
        }
      } else {
        if (credentials && hasStoredSessionCredentialProvenance(credentials)) {
          homeSignOutConfirmed = await confirmAccountSignInLogout(credentials.token, signal);
        }
        let daemonStopIncomplete: Error | null = null;
        try {
          const stopped = await stopDaemon({ logout: true, signal });
          if (stopped.status === 'stopped') {
            console.log(ok('Stopped the daemon'));
          }
        } catch (error) {
          if (isDaemonStopIncompleteError(error)) {
            daemonStopIncomplete = error;
          } else {
            throw error;
          }
        }

        await clearCredentials();

        await clearServerScopedAuthState(targetServerId);

        // Credential removal is still authoritative for this CLI process, but
        // do not claim logout succeeded while a verified daemon may retain its
        // separate process-local Account custody.
        if (daemonStopIncomplete) {
          if (homeSignOutConfirmed) console.log(ok('The Home signed out this device.'));
          throw daemonStopIncomplete;
        }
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
