import { isFromAnotherPersonV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { UserMessage } from '@/api/types';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import { isContinuationLocalId } from '@/daemon/connectedServices/continuation/continuationLocalId';
import { isPersonTyped, keepsItsSender, readRelayedSender, readTypedSender, type TypedSender } from '@/session/services/transcript/typedSender';

type RequesterSession = Pick<ApiSessionClient, 'sessionId' | 'ownAccountId' | 'createdHere' | 'readLastTypedSender'>
  & Partial<Pick<ApiSessionClient, 'getServerIdentityId'>>;

/**
 * Whose turn it is. A message somebody typed keeps its sender. A turn nobody typed (a finished Run, a Workflow step,
 * a schedule, a followed Session) has at most the rights of the person who started that work, and at most those of
 * the person who typed last. An input that names nobody also stays with the last other person whose Agent
 * sent a message, such as the first one of a Session that Agent started, until somebody types.
 */
export type TurnRequester = Readonly<{
  bindSession: (session: RequesterSession) => void;
  /** Remembers who typed the message. Returns whether its turn stays its sender's, as for a typed message. */
  observe: (message: UserMessage) => boolean;
  /**
   * The one decision that a person typed the message (or said it to the Voice Agent). Its turn, and nothing that turn
   * starts, may then read what this person may read. Unlike `observe`, no continuation and no automatic send counts.
   */
  personTyped: (message: UserMessage) => boolean;
  /**
   * For work of `startedBy` that nobody typed; an undefined person is the Session's own Account. Null while it isn't known who typed
   * last, which `resolve` finds out.
   */
  limit: (startedBy: ActionRequestAttributionV1 | undefined) => Readonly<{ person: ActionRequestAttributionV1 | undefined }> | null;
  /** Undefined is the Session's own Account. Asks the Session's stored messages once if nobody typed in this process yet. */
  resolve: (prompt: PermissionModeQueuedPrompt, signal?: AbortSignal) => Promise<ActionRequestAttributionV1 | undefined>;
  /**
   * Text typed in the Agent's own terminal counts as the Session's own Account, as its stored row does. That is not
   * always the computer's owner. Whoever can type there already works as that Account. Without a known Home nobody is
   * named, which also is the Session's own Account.
   */
  typedInTerminal: (turnId: string) => Readonly<{ person?: ActionRequestAttributionV1 }>;
}>;

export function createTurnRequester(openedSession: RequesterSession): TurnRequester {
  let session = openedSession;
  // Nobody typed before this process in a Session it created.
  const whenOpened = () => session.createdHere ? null : undefined;
  /** Undefined until somebody typed here or the stored messages were read; null when nobody typed yet. */
  let lastTyped: TypedSender | null | undefined = whenOpened();
  /** The last other person whose Agent sent something since somebody typed; undefined until that is known. */
  let relayed: ActionRequestAttributionV1 | null | undefined = whenOpened();
  const limit: TurnRequester['limit'] = (startedBy) => {
    if (startedBy?.requester && startedBy.requester.accountId !== session.ownAccountId) return { person: startedBy };
    return lastTyped === undefined ? null : { person: lastTyped?.person ?? startedBy };
  };
  return {
    limit,
    personTyped: message => isPersonTyped(message, session.ownAccountId),
    bindSession: (next) => {
      const same = next.sessionId === session.sessionId;
      session = next;
      if (!same) [lastTyped, relayed] = [whenOpened(), whenOpened()];
    },
    observe: (message) => {
      const sender = readTypedSender(message, session.ownAccountId);
      if (sender) [lastTyped, relayed] = [sender, null];
      else if (lastTyped === undefined && isContinuationLocalId(message.localId)) {
        // The person a stopped turn goes on for already had these limits applied.
        const goesOnFor = message.actionRequestAttributionV1;
        lastTyped = { person: goesOnFor && isFromAnotherPersonV1(goesOnFor, session.ownAccountId) ? goesOnFor : null };
      } else {
        const sentFor = readRelayedSender(message, session.ownAccountId);
        if (sentFor) relayed = sentFor;
      }
      return keepsItsSender(message, session.ownAccountId);
    },
    resolve: async (prompt, signal) => {
      const startedBy = prompt.actionRequestAttributionV1;
      if (!prompt.hostContextOnly && !prompt.nobodyTyped) return startedBy;
      const limited = () => limit(startedBy?.requester ? startedBy : relayed ?? startedBy);
      // A continuation says for whom it goes on, not what an Agent sent before it.
      const known = relayed === undefined && !startedBy?.requester && !lastTyped?.person ? null : limited();
      if (known) return known.person;
      const asked = session.sessionId;
      try {
        const stored = await session.readLastTypedSender(signal);
        if (asked !== session.sessionId) throw new Error('Another Session took over');
        // Somebody may have typed or sent something meanwhile.
        if (lastTyped === undefined) lastTyped = stored?.person === undefined ? null : { person: stored.person };
        if (relayed === undefined) relayed = stored?.relayed ?? null;
      } catch (cause) {
        signal?.throwIfAborted();
        // The prompt loop keeps this input and tries again; it never runs with more rights instead.
        throw Object.assign(new Error('The Session\u2019s last typed message could not be read', { cause }),
          { code: 'turn_requester_unavailable', status: 'preparation_pending' });
      }
      return limited()!.person;
    },
    typedInTerminal: (turnId) => {
      [lastTyped, relayed] = [{ person: null }, null];
      const { sessionId, ownAccountId: accountId } = session;
      const serverId = session.getServerIdentityId?.();
      return serverId && accountId
        ? { person: { requestRef: turnId, requester: { serverId, accountId }, persona: { serverId, sessionId }, origin: null } } : {};
    },
  };
}
