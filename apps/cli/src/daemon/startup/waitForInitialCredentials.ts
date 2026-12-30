import { returnNullOnCliReloginRequired } from '@/auth/returnNullOnCliReloginRequired';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export async function waitForInitialCredentials<TDaemonLockHandle, TCredentials>(opts: {
  isInteractive: boolean;
  waitForAuthEnabled: boolean;
  waitForAuthTimeoutMs: number;
  credentialsPath: string;
  readCredentials: () => Promise<TCredentials | null>;
  releaseDaemonLock: (handle: TDaemonLockHandle) => Promise<void>;
  resolvesWhenShutdownRequested: Promise<unknown>;
  logger: {
    debug: (message: string, details?: unknown) => void;
    warn: (message: string) => void;
  };
  daemonLockHandle: TDaemonLockHandle;
  sleepMs?: number;
}): Promise<
  | { action: 'continue'; daemonLockHandle: TDaemonLockHandle; persistedCredentials?: TCredentials }
  | { action: 'exit'; exitCode: 1; daemonLockHandle: TDaemonLockHandle }
  | { action: 'shutdown'; daemonLockHandle: null }
> {
  if (opts.isInteractive) {
    return { action: 'continue', daemonLockHandle: opts.daemonLockHandle };
  }

  const credentials = await opts.readCredentials().catch(returnNullOnCliReloginRequired);
  if (credentials) {
    return { action: 'continue', daemonLockHandle: opts.daemonLockHandle, persistedCredentials: credentials };
  }

  if (!opts.waitForAuthEnabled) {
    opts.logger.warn(`[daemon_authentication_required] No credentials for the selected Home. Run: ${readCliToolName()} auth login using the same Home and HAPPIER_HOME_DIR, then retry daemon start.`);
    return { action: 'exit', exitCode: 1, daemonLockHandle: opts.daemonLockHandle };
  }

  const daemonLockHandle = opts.daemonLockHandle;

  opts.logger.debug(`[DAEMON RUN] Waiting for credentials at ${opts.credentialsPath}...`);

  const sleepMs = typeof opts.sleepMs === 'number' ? opts.sleepMs : 250;
  let shutdownRequested = false;
  opts.resolvesWhenShutdownRequested.then(() => {
    shutdownRequested = true;
  });

  const startWait = Date.now();
  while (true) {
    if (shutdownRequested) {
      opts.logger.debug('[DAEMON RUN] Shutdown requested while waiting for credentials');
      try {
        await opts.releaseDaemonLock(daemonLockHandle);
      } catch {
        // ignore
      }
      return { action: 'shutdown', daemonLockHandle: null };
    }

    const credsNow = await opts.readCredentials().catch(returnNullOnCliReloginRequired);
    if (credsNow) {
      opts.logger.debug('[DAEMON RUN] Credentials detected, continuing daemon startup');
      return { action: 'continue', daemonLockHandle, persistedCredentials: credsNow };
    }

    if (opts.waitForAuthTimeoutMs > 0 && Date.now() - startWait > opts.waitForAuthTimeoutMs) {
      opts.logger.debug('[DAEMON RUN] Timed out waiting for credentials');
      throw new Error('Timed out waiting for credentials');
    }

    await new Promise((resolve) => setTimeout(resolve, sleepMs));
  }
}
