import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE } from '../sessionEncryption/requesterCurrentness';
import type { StoppedScopedSession } from '../sessionRegistry';
import { readScopedSessionGrants } from './readScopedSessionGrants';
import type { readScopedSessionHomeAuthority } from './scopedSessionHomeCalls';

/**
 * The key of an encrypted Discussion for a guest's Session here: the one its start brought, or the one its person sealed
 * when they invited it. Null only when the Home has none, which a new invitation repairs; throws when it can't be read now.
 */
export async function readScopedSessionDiscussionKey(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string,
  requester: StoppedScopedSession['scopedSessionRequester'], discussionId: string, signal?: AbortSignal): Promise<string | null> {
  const started = requester.startValues?.discussion;
  if (started?.discussionId === discussionId) return started.dataKey;
  const read = await readScopedSessionGrants(home, sessionId, requester, { discussionId }, signal);
  if (read && 'grants' in read) return read.grants.discussionKey ?? null;
  const refused = read && 'refusal' in read ? read.refusal.error : null;
  throw new PluginError(refused ? { code: refused, message: refused, retryable: false }
    : { code: 'server_unreachable', message: REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE, retryable: true });
}
