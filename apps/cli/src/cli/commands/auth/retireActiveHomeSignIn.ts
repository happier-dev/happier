import { clearCredentials, readStoredCredentials, sameStoredCredentials, type StoredCredentials } from '@/persistence';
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
export async function retireActiveHomeSignIn(signal?: AbortSignal): Promise<Readonly<{ daemonStopped: boolean }>> {
  clearActiveAccountSettingsSnapshot();
  let daemonStopped = false;
  let daemonStopIncomplete: Error | null = null;
  try {
    daemonStopped = (await stopDaemon({ logout: true, signal })).status === 'stopped';
  } catch (error) {
    if (!isDaemonStopIncompleteError(error)) throw error;
    daemonStopIncomplete = error;
  }
  await clearCredentials();
  await clearServerScopedAuthState(configuration.activeServerId);
  if (daemonStopIncomplete) throw daemonStopIncomplete;
  return { daemonStopped };
}

/** Retires the active Home sign-in only while it is still exactly these credentials on that Home. */
export async function retireActiveHomeSignInFor(credentials: StoredCredentials, serverId: string,
  signal?: AbortSignal): Promise<void> {
  if (serverId !== configuration.activeServerId || !sameStoredCredentials(credentials, await readStoredCredentials())) {
    throw new Error('The deleted Account is not this CLI’s active sign-in.');
  }
  await retireActiveHomeSignIn(signal);
}
