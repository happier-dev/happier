import type { SessionPendingRequesterBootstrapV1, WaitingRequesterStartV1 } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';

import { logger } from '@/ui/logger';
import type { RequesterSessionCredentialBindingsResult } from '../sessionEncryption/requesterSessionCredentials';
import { keepsNoScopedSession } from '../sessionRegistry';

export type GuestStart = Omit<WaitingRequesterStartV1, 'accountId'>;
export type GuestStartRefusalCause = 'nothing-kept' | 'signed-start-refused';

/**
 * Tells the Home that this computer can't start somebody else's Session any more, so that they read it beside their
 * waiting message. The computer has nothing kept or the Home rejected its kept start. A hand-over still takes priority.
 * After any failed read it says nothing and the message keeps waiting. A message their App sends through this computer
 * starts the Session itself and leaves its sign-in here, so its send ends first, followed by any launch.
 * The Home decides whether the start is still this one.
 */
export async function reportGuestStartRefusal(ports: Readonly<{
  readCredentialBindings?: () => Promise<RequesterSessionCredentialBindingsResult>;
  listHandOvers: (sessionId: string) => Promise<readonly SessionPendingRequesterBootstrapV1[]>;
  /** Waits for the messages being sent to the Session here. */
  settleMessageSends?: (sessionId: string) => Promise<boolean>;
  settleExistingSessionLaunch?: (sessionId: string) => Promise<void>;
  isSessionAlreadyRunning: (sessionId: string) => Promise<boolean>;
  refuse: (start: GuestStart) => Promise<boolean>;
}>, { sessionId, requestId, requestedAt }: GuestStart, cause: GuestStartRefusalCause): Promise<void> {
  try {
    await ports.settleMessageSends?.(sessionId);
    await ports.settleExistingSessionLaunch?.(sessionId);
    // A hand-over becomes a sign-in here before the Home drops it, so it is asked for first.
    if ((await ports.listHandOvers(sessionId)).length > 0) return;
    if (cause === 'nothing-kept') {
      const signIns = await ports.readCredentialBindings?.();
      if (signIns?.status !== 'ready' || signIns.unreadable?.length
        || signIns.bindings.some(binding => binding.sessionId === sessionId)) return;
      if (!await keepsNoScopedSession(sessionId)) return;
    } else if (await ports.isSessionAlreadyRunning(sessionId)) return;
    const refused = await ports.refuse({ sessionId, requestId, requestedAt });
    if (cause === 'nothing-kept') {
      logger.infoFile('[DAEMON RUN] Nothing is kept to start this Session for its person', { sessionId, requestId, refused });
    }
  } catch (error) {
    logger.warn('[DAEMON RUN] What is kept of a waiting Session could not be read; its message keeps waiting', {
      sessionId, error: error instanceof Error ? error.message : String(error) });
  }
}
