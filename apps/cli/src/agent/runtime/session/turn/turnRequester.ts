import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { UserMessage } from '@/api/types';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import { isContinuationLocalId } from '@/daemon/connectedServices/continuation/continuationLocalId';
import { keepsItsSender, readTypedSender, type TypedSender } from '@/session/services/transcript/typedSender';

type RequesterSession = Pick<ApiSessionClient, 'sessionId' | 'ownAccountId' | 'createdHere' | 'readLastTypedSender'>;

/**
 * Whose turn it is. A message somebody typed keeps its sender. A turn nobody typed (a finished Run, a Workflow step,
 * a schedule, a followed Session) has at most the rights of the person who started that work, and at most those of
 * the person who typed last.
 */
export type TurnRequester = Readonly<{
  bindSession: (session: RequesterSession) => void;
  /** Remembers who typed the message. Returns whether its turn stays its sender's, as for a typed message. */
  observe: (message: UserMessage) => boolean;
  /**
   * For work of `startedBy` that nobody typed; an undefined person is the Session's own Account. Null while it isn't known who typed
   * last, which `resolve` finds out.
   */
  limit: (startedBy: ActionRequestAttributionV1 | undefined) => Readonly<{ person: ActionRequestAttributionV1 | undefined }> | null;
  /** Undefined is the Session's own Account. Asks the Session's stored messages once if nobody typed in this process yet. */
  resolve: (prompt: PermissionModeQueuedPrompt, signal?: AbortSignal) => Promise<ActionRequestAttributionV1 | undefined>;
}>;

export function createTurnRequester(openedSession: RequesterSession): TurnRequester {
  let session = openedSession;
  // Nobody typed before this process in a Session it created.
  const whenOpened = () => session.createdHere ? null : undefined;
  /** Undefined until somebody typed here or the stored messages were read; null when nobody typed yet. */
  let lastTyped: TypedSender | null | undefined = whenOpened();
  const limit: TurnRequester['limit'] = (startedBy) => {
    if (startedBy?.requester && startedBy.requester.accountId !== session.ownAccountId) return { person: startedBy };
    return lastTyped === undefined ? null : { person: lastTyped?.person ?? startedBy };
  };
  return {
    limit,
    bindSession: (next) => {
      const same = next.sessionId === session.sessionId;
      session = next;
      if (!same) lastTyped = whenOpened();
    },
    observe: (message) => {
      const sender = readTypedSender(message, session.ownAccountId);
      if (sender) lastTyped = sender;
      else if (lastTyped === undefined && isContinuationLocalId(message.localId)) {
        // The person a stopped turn goes on for already had these limits applied.
        const requester = message.actionRequestAttributionV1?.requester;
        lastTyped = { person: requester && requester.accountId !== session.ownAccountId ? message.actionRequestAttributionV1! : null };
      }
      return keepsItsSender(message, session.ownAccountId);
    },
    resolve: async (prompt, signal) => {
      const startedBy = prompt.actionRequestAttributionV1;
      if (!prompt.hostContextOnly && !prompt.nobodyTyped) return startedBy;
      const known = limit(startedBy);
      if (known) return known.person;
      const asked = session.sessionId;
      try {
        const stored = await session.readLastTypedSender(signal);
        if (asked !== session.sessionId) throw new Error('Another Session took over');
        // Somebody may have typed meanwhile.
        if (lastTyped === undefined) lastTyped = stored;
      } catch (cause) {
        signal?.throwIfAborted();
        // The prompt loop keeps this input and tries again; it never runs with more rights instead.
        throw Object.assign(new Error('The Session\u2019s last typed message could not be read', { cause }),
          { code: 'turn_requester_unavailable', status: 'preparation_pending' });
      }
      return lastTyped?.person ?? startedBy;
    },
  };
}
