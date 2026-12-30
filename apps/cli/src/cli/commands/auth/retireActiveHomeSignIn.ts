import { clearCredentials, hasStoredSessionCredentialProvenance, readStoredCredentials, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { confirmAccountSignInLogout } from '@/api/accountSignInLogout';
import { readCurrentSignInToken } from '@/auth/refreshStoredCredentials';
import { configuration } from '@/configuration';
import { isDaemonStopIncompleteError, stopDaemon } from '@/daemon/controlClient';
import { clearActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { clearServerScopedAuthState } from './clearServerScopedAuthState';

/**
 * Forgets this CLI's sign-in for the active Home: its daemon, credentials and
 * Home-scoped state. Credentials are removed even when the daemon stop is
 * incomplete; that incomplete stop is then rethrown so no caller claims a
 * complete sign-out while a daemon may retain its own Account custody.
 */
export async function retireActiveHomeSignIn(
  signal?: AbortSignal,
  deliberateSignOutForServerId?: string,
): Promise<Readonly<{ daemonStopped: boolean }>> {
  clearActiveAccountSettingsSnapshot();
  let daemonStopped = false;
  let daemonStopIncomplete: Error | null = null;
  try {
    daemonStopped = (await stopDaemon({ logout: true, signal })).status === 'stopped';
  } catch (error) {
    if (!isDaemonStopIncompleteError(error)) throw error;
    daemonStopIncomplete = error;
  }
  const serverId = deliberateSignOutForServerId ?? configuration.activeServerId;
  if (deliberateSignOutForServerId && !daemonStopIncomplete) {
    await clearServerScopedAuthState(serverId);
    await clearCredentials({ serverId, deliberateSignOut: true });
  } else {
    await clearCredentials({ serverId });
    await clearServerScopedAuthState(serverId);
  }
  if (daemonStopIncomplete) throw daemonStopIncomplete;
  return { daemonStopped };
}

export async function signOutActiveHome(
  credentials: StoredCredentials | null,
  signal?: AbortSignal,
  onIncompleteAfterHomeSignOut?: () => void,
): Promise<Readonly<{ daemonStopped: boolean; homeSignOutConfirmed: boolean }>> {
  const homeProfileId = configuration.activeServerId;
  clearActiveAccountSettingsSnapshot();
  const homeSignOutConfirmed = credentials && hasStoredSessionCredentialProvenance(credentials)
    ? await confirmAccountSignInLogout(await readCurrentSignInToken(credentials.token), signal)
    : false;
  try {
    const { daemonStopped } = await retireActiveHomeSignIn(signal, homeProfileId);
    return { daemonStopped, homeSignOutConfirmed };
  } catch (error) {
    if (homeSignOutConfirmed && isDaemonStopIncompleteError(error)) onIncompleteAfterHomeSignOut?.();
    throw error;
  }
}

export async function isActiveHomeSignInFor(credentials: StoredCredentials, serverId: string): Promise<boolean> {
  return serverId === configuration.activeServerId && sameStoredCredentials(credentials, await readStoredCredentials());
}

/** Retires the active Home sign-in only while it is still exactly these credentials on that Home. */
export async function retireActiveHomeSignInFor(credentials: StoredCredentials, serverId: string,
  signal?: AbortSignal): Promise<void> {
  if (!await isActiveHomeSignInFor(credentials, serverId)) {
    throw new Error('The deleted Account is not this CLI’s active sign-in.');
  }
  await retireActiveHomeSignIn(signal);
}
