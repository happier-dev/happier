import { logger } from '@/ui/logger';
import type { RequestDaemonSelfRestartResult } from '../lifecycle/requestDaemonSelfRestart';

/** The Account key was saved here after this daemon started: from then on a fresh daemon with the key takes over. */
export function createAccountKeyReplacement(replaceDaemonIfDue: () => Promise<void> | undefined) {
  let received = false;
  const follow = () => {
    if (received) void replaceDaemonIfDue()?.catch(error => logger.warn('[DAEMON RUN] The daemon could not be replaced yet; the next heartbeat tries again', { error }));
  };
  return {
    isReceived: () => received,
    onReceived: () => { received = true; follow(); },
    /** A Session start holds the replacement up; it follows as soon as that start ends. */
    follow,
    restart: async (requestRestart: () => Promise<RequestDaemonSelfRestartResult>): Promise<RequestDaemonSelfRestartResult> => {
      let replaced = false;
      try {
        const result = await requestRestart();
        replaced = result.status === 'exited';
        return result;
      } finally {
        // No fresh daemon came up: this one starts its Account's Sessions again, and the next heartbeat tries again.
        if (!replaced) received = false;
      }
    },
  };
}
