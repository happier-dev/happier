import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { hasSessionInputPromptReplyRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { isTranscriptAssistantReply } from '@happier-dev/protocol/sessions/messages/transcriptBodySemanticProjection';
import { ExternalSessionTranscriptPageResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

import type { StoredCredentials } from '@/persistence';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { logger } from '@/ui/logger';
import type { ResolvedSessionTransportTarget } from './resolveSessionTransportContext';
import { createLinkedNativeTranscriptReader } from './transcript/linkedNativeTranscript';
import { decodeTranscriptBody } from './transcript/transcriptBodyDecoder';

type ConversationPage = Readonly<{ items: readonly Readonly<{ raw: unknown; createdAtMs?: number }>[]; nextCursor?: string | null; hasMore?: boolean }>;

/**
 * The last thing the Agent said to the message with this id. Happier writes the id into the text it gives the Agent
 * (`renderSessionInputContextBlockV1`), and the Agent keeps that text in its conversation.
 */
export async function selectOutsideReplyText(localId: string, readPage: (cursor: string | null) => Promise<ConversationPage>,
  sentAtMs = 0): Promise<string | null> {
  let answer: string | null = null;
  let cursor: string | null = null;
  for (;;) {
    const page = await readPage(cursor);
    for (const item of [...page.items].reverse()) {
      const said = decodeTranscriptBody(item.raw);
      if (said?.semanticRole === 'user') {
        if (said.text && hasSessionInputPromptReplyRequestV1(said.text, localId)) return answer;
        // What came after this message belongs to it, not to an earlier one.
        answer = null;
      } else if (isTranscriptAssistantReply(said) && !said.sidechainId) {
        answer ??= said.text;
      }
    }
    // The rest of the conversation is from before the message was sent.
    if (page.items.some(item => item.createdAtMs !== undefined && item.createdAtMs < sentAtMs)) return null;
    if (!page.hasMore || !page.nextCursor || page.nextCursor === cursor) return null;
    cursor = page.nextCursor;
  }
}

/** Select the final assistant text within the committed Turn's native transcript. */
export async function selectOutsideCommittedReply(
  turn: Readonly<{ startedAt: number; terminalAt: number }>,
  readPage: (cursor: string | null) => Promise<ConversationPage>,
): Promise<string | null> {
  let cursor: string | null = null;
  for (;;) {
    const page = await readPage(cursor);
    for (const item of [...page.items].reverse()) {
      if (item.createdAtMs === undefined || item.createdAtMs < turn.startedAt || item.createdAtMs > turn.terminalAt) continue;
      const body = decodeTranscriptBody(item.raw);
      if (isTranscriptAssistantReply(body) && !body.sidechainId) return body.text;
    }
    if (!page.hasMore || !page.nextCursor || page.nextCursor === cursor
      || page.items.some(item => item.createdAtMs !== undefined && item.createdAtMs < turn.startedAt)) return null;
    cursor = page.nextCursor;
  }
}

/** Read outside history through the running Session or the linked native conversation's Machine. */
export async function readOutsideTranscriptPage(params: Readonly<{
  token: string; target: ResolvedSessionTransportTarget; credentials?: StoredCredentials;
  cursor?: string | null; maxItems?: number; signal?: AbortSignal;
}>) {
  const { target } = params;
  const limits = { maxBytes: 1_000_000,
    ...(params.cursor ? { cursor: params.cursor } : {}),
    ...(params.maxItems === undefined ? {} : { maxItems: params.maxItems }) };
  const credentials = params.credentials;
  const linked = target.rawSession.active === false && credentials && readSessionAccessProjectionRoleV1(target.rawSession) === 'owner'
    ? readNonAuthoritativeLinkedExternalSessionV1FromMetadata(target.historyView?.ownerMetadata) : null;
  if (linked && credentials) {
    try {
      return await createLinkedNativeTranscriptReader({
        credentials, sessionId: target.sessionId, linked,
      }).page(limits, params.signal);
    } catch (error) {
      params.signal?.throwIfAborted();
      const refusal = parseActionExecuteFailure(error);
      if (refusal) return refusal;
      throw error;
    }
  }
  const call = { token: params.token, sessionId: target.sessionId, method: RPC_METHODS.TRANSCRIPT_PAGE,
    ...(params.signal ? { signal: params.signal } : {}) };
  const request = { sessionId: target.sessionId, ...limits };
  return ExternalSessionTranscriptPageResponseSchema.parse(target.mode === 'plain'
    ? await callSessionRpc({ ...call, request, mode: 'plain' })
    : await callSessionRpc({ ...call, request, mode: 'e2ee', ctx: target.ctx }));
}

/**
 * The reply of a Session whose messages the Home doesn't keep, asked of the running Session itself.
 * Null when it can't be read; the sender then learns only that the turn ended.
 */
export async function readOutsideReplyText(params: Readonly<{
  token: string; target: ResolvedSessionTransportTarget; localId: string; sentAtMs: number; signal?: AbortSignal;
}>): Promise<string | null> {
  try {
    return await selectOutsideReplyText(params.localId, async cursor => {
      const page = await readOutsideTranscriptPage({ ...params, cursor });
      if (!page.ok) throw new Error(`${page.errorCode}: ${page.error}`);
      return page;
    }, params.sentAtMs);
  } catch (error) {
    params.signal?.throwIfAborted();
    logger.debug('[SESSION REPLY] The running Session could not be read', { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}
