import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions';
import { isMemorySessionSearchHitV1, type MemorySearchHitV1, type MemorySearchResultV1 } from '@happier-dev/protocol/memory/memorySearch';
import { createMemorySearchSnippet, tokenizeMemoryText } from '@happier-dev/protocol/memory/memorySearchText';
import { readSessionTranscriptForAction } from '@/sync/api/session/sessionTranscriptActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readMemorySearchSessionHydrationConcurrencyLimit } from '@/sync/domains/memory/hydrateMemorySearchSessionTargets';
import { runTasksWithLimit } from '@/sync/runtime/orchestration/runTasksWithLimit';

type Request = Readonly<{ query: string; scope: ServerAccountScope; context: ActionExecutorContext }>;

/** The messages of the hit that hold words of the query: most words first, then as they were written. */
async function readMatchingMessages(hit: MemorySearchHitV1, { query, scope, context }: Request) {
  const words = tokenizeMemoryText(query);
  const found: { seq: number; role: string; text: string; matched: number }[] = [];
  let cursor: string | null = String(Math.max(0, hit.seqFrom - 1));
  while (cursor !== null) {
    const page = await readSessionTranscriptForAction({ context, sessionId: hit.sessionId, cursor, direction: 'after',
      limit: Math.min(hit.seqTo - Number(cursor), SESSION_TRANSCRIPT_GET_MAX_LIMIT),
      roles: ['user', 'assistant'], ...(context.signal ? { signal: context.signal } : {}) }, scope);
    if (!page.ok || 'projection' in page) return [];
    for (const { seq, role, text } of page.items) {
      if (!text || seq === undefined || seq > hit.seqTo) continue;
      const has = new Set(tokenizeMemoryText(text));
      const matched = words.filter(word => has.has(word)).length;
      if (matched > 0) found.push({ seq, role, text, matched });
    }
    cursor = page.nextCursor && Number(page.nextCursor) < hit.seqTo ? page.nextCursor : null;
  }
  return found.sort((left, right) => right.matched - left.matched || left.seq - right.seq);
}

/** The hit's own words again, now each with the place of its message. They take no more room than the summary did. */
async function placeHit(hit: MemorySearchHitV1, request: Request) {
  const messages = await readMatchingMessages(hit, request);
  if (messages.length === 0) {
    return { ...hit, messageUnknown: 'Which message has the words is not known; seqFrom is only where this part of the Session starts.' };
  }
  // Short messages first, so that one long message can't take the room of the others.
  let room = hit.summary.length;
  const texts = new Map([...messages].sort((left, right) => left.text.length - right.text.length).map((message, index) => {
    const text = createMemorySearchSnippet(message.text, request.query, Math.floor(room / (messages.length - index)));
    room -= text.length;
    return [message.seq, text];
  }));
  const { summary: _summary, ...place } = hit;
  return { ...place, messages: messages.map(({ seq, role }) => ({ seq, role, text: texts.get(seq)! })) };
}

/**
 * The search index keeps many messages as one text, so a hit doesn't say which message has the words.
 * The Session's own messages do: read here, so that what Voice hears always comes with the place to open.
 */
export async function placeMemoryHits(result: MemorySearchResultV1, request: Request): Promise<unknown> {
  if (!result.ok) return result;
  return { ...result, hits: await runTasksWithLimit<unknown>(result.hits.map(hit => async () =>
    isMemorySessionSearchHitV1(hit) ? await placeHit(hit, request) : hit), readMemorySearchSessionHydrationConcurrencyLimit()) };
}
