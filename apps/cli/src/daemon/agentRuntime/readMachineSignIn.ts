import type { TrackedSession } from '@/daemon/types';

/**
 * The sign-in this computer has now, for the runner of a Session that connects with it: a guest's start is handed
 * the computer's bearer, which ends within a day, and its process may not open the owner's sign-in file.
 * A daemon renews its sign-in by handing over to a new process, so the one it holds is the current one.
 */
export async function readMachineSignInForScopedSession(input: Readonly<{
  trackedSession: Pick<TrackedSession, 'scopedSessionRequester' | 'happySessionId'>;
  sessionId: string;
  daemonToken: string;
  isCurrent: () => Promise<boolean>;
}>): Promise<Readonly<{ kind: 'machine_sign_in'; token: string }> | null> {
  if (!input.trackedSession.scopedSessionRequester || input.trackedSession.happySessionId !== input.sessionId
    || !await input.isCurrent()) return null;
  return { kind: 'machine_sign_in', token: input.daemonToken };
}
