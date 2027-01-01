import type { SessionMessagePageRowV1, SessionMessagesPageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { throwIfAborted } from '../abortSignal.js';

export class SessionMessageGapError extends Error {
  readonly code = 'session_message_gap';
  constructor(readonly expectedSeq: number, readonly actualSeq: number) {
    super(`Session message gap: expected ${expectedSeq}, received ${actualSeq}`);
    this.name = 'SessionMessageGapError';
  }
}
export async function drainSessionMessagesAfter(params: Readonly<{
  fetchPage: (afterSeq: number, signal: AbortSignal) => Promise<SessionMessagesPageV1>;
  afterSeq: number; signal: AbortSignal;
  onPage: (messages: readonly SessionMessagePageRowV1[]) => Promise<void> | void;
}>): Promise<Readonly<{ lastSeq: number }>> {
  let lastSeq = params.afterSeq;
  while (true) {
    throwIfAborted(params.signal);
    const page = await params.fetchPage(lastSeq, params.signal);
    throwIfAborted(params.signal);
    const rawMessages = page.messages;
    let through = lastSeq;
    let inStrictOrder = true;
    for (let i = 0; i < rawMessages.length; i += 1) {
      const seq = rawMessages[i]!.seq;
      if (seq > through) {
        through = seq;
      } else {
        inStrictOrder = false;
        break;
      }
    }
    let ordered: readonly SessionMessagePageRowV1[];
    if (inStrictOrder) {
      ordered = rawMessages;
    } else {
      const eligible: SessionMessagePageRowV1[] = [];
      for (let i = 0; i < rawMessages.length; i += 1) {
        const message = rawMessages[i]!;
        if (message.seq > lastSeq) eligible.push(message);
      }
      eligible.sort((left, right) => left.seq - right.seq);
      through = lastSeq;
      const deduped: SessionMessagePageRowV1[] = [];
      for (let i = 0; i < eligible.length; i += 1) {
        const message = eligible[i]!;
        if (message.seq === through) continue;
        deduped.push(message);
        through = message.seq;
      }
      ordered = deduped;
    }
    const continues = page.nextAfterSeq !== null && page.nextAfterSeq !== undefined;
    if (continues && (page.nextAfterSeq !== through || ordered.length === 0)) throw new SessionMessageGapError(through, page.nextAfterSeq!);
    await params.onPage(ordered);
    throwIfAborted(params.signal);
    lastSeq = through;
    if (!continues) return { lastSeq };
  }
}
