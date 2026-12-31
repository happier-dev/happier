import type { DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/references';
import type { DiscussionAgentPublisherPublicationInputV1, DiscussionAgentPublisherResponseV1 } from '@happier-dev/protocol/discussions/api';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { projectSessionMessageReplyOutcome, readSessionMessageReply } from '@/session/services/sessionMessageReply';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';

import { createDiscussionActionDeps, type SignedSessionDiscussions } from './discussionActionDeps';

type AddressedInput = Readonly<{ localId: string; addressing: DiscussionAddressingV1 }>;

/**
 * Returns the Agent's final answers to the Discussions of a Session that came without its person's sign-in.
 * Elsewhere the computer's service does this with that sign-in, for the Accounts it lists; here only this process has the Session's connection and key.
 * The Home settles the question with the message, and the message's id comes from the question and its turn, so repeating it adds nothing.
 */
export function createSignedSessionDiscussionAnswers(params: Readonly<{
  own: SignedSessionDiscussions;
  deps: Omit<Parameters<typeof createDiscussionActionDeps>[0], 'signedSession' | 'postAgentMessage' | 'serverId' | 'serverHttpBaseUrl'>
    & Readonly<{ serverId: string; serverHttpBaseUrl: string }>;
  readServerIdentityId: () => string | null | undefined;
  /** The text of one of this Session's own messages. */
  readAnswer: (messageId: string) => Promise<string | null>;
  post: (publication: DiscussionAgentPublisherPublicationInputV1) => Promise<DiscussionAgentPublisherResponseV1>;
  signal: AbortSignal;
}>) {
  const { own, signal } = params;
  const waiting = new Map<string, DiscussionAddressingV1>();
  const { discussionAction } = createDiscussionActionDeps({ ...params.deps, signedSession: own,
    postAgentMessage: async request => {
      if ('operation' in request) return { v: 1, ok: false, error: 'discussion_post_denied' };
      const { v: _version, sessionId: _sessionId, attachmentSources: _sources, ...publication } = request;
      return await params.post({ ...publication, terminalReturn: true });
    } });

  /** True when nothing is left to return for this question. */
  async function settleOne({ localId, addressing }: AddressedInput): Promise<boolean> {
    const reply = await readSessionMessageReply({ credentials: params.deps.credentials, sessionId: own.sessionId, localId, signal });
    if (reply.status !== 'available') return false;
    const { progress } = reply;
    if (progress.mode !== 'return' || progress.workflow || progress.disposition === 'returned'
      || !sameStrictJsonValue(progress.discussion, addressing)) return true;
    const { outcome } = progress;
    if (!outcome || progress.disposition !== 'return_pending') return false;
    // The person posts or declines it in the App, where it stays with the question. This computer never posts it later.
    if (reply.awaitsPersonReview) return true;
    // The Agent already answered with a message of its own, or declined.
    if (outcome.kind === 'declined' || 'publicationRef' in outcome) return true;
    const serverIdentityId = params.readServerIdentityId();
    const projected = serverIdentityId ? await projectSessionMessageReplyOutcome({ credentials: params.deps.credentials,
      serverId: params.deps.serverId, sessionId: own.sessionId, localId, outcome, signal, readAnswer: params.readAnswer }) : null;
    if (!serverIdentityId || !projected) return false;
    const result = await discussionAction({ actionId: 'discussion.reply', signal,
      input: { discussionId: addressing.discussionId, content: { v: 1, parts: [{ t: 'text', text: projected.message }] },
        localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId: own.sessionId, localId,
          ...(progress.acceptedTurnId ? { acceptedTurnId: progress.acceptedTurnId } : {}) }),
        mentionedAccountIds: [], mentionedSessionIds: [], replyTarget: { kind: 'message', messageId: addressing.messageId } },
      context: { surface: 'agent', authority: 'account_automation', serverId: params.deps.serverId, defaultSessionId: own.sessionId,
        actionCaller: { kind: 'session', sessionId: own.sessionId, starterDepth: 0, turnDepth: 0 },
        discussionReplyReturn: { serverId: serverIdentityId, requestLocalId: localId,
          ...(progress.acceptedTurnId ? { acceptedTurnId: progress.acceptedTurnId } : {}) } } });
    const errorCode = result !== null && typeof result === 'object' && 'errorCode' in result ? String(result.errorCode) : null;
    if (errorCode) logger.warnLocalFile('[discussions] The answer did not reach its Discussion', { sessionId: own.sessionId, errorCode });
    return !errorCode;
  }

  let settling = Promise.resolve();
  return {
    observe: (input: AddressedInput) => {
      waiting.set(input.localId, input.addressing);
    },
    /** Called after the Home has saved the end of a turn. */
    settle: () => {
      if (waiting.size) settling = settling.then(async () => {
        for (const [localId, addressing] of waiting) {
          if (signal.aborted) return;
          // An answer that couldn't be read or sent stays here for the end of the next turn.
          const settled = await settleOne({ localId, addressing }).catch((error: unknown) => {
            logger.warnLocalFile('[discussions] The answer waits for the end of the next turn', { sessionId: own.sessionId, error: serializeAxiosErrorForLog(error) });
            return false;
          });
          if (settled) waiting.delete(localId);
        }
      });
      return settling;
    },
  };
}
