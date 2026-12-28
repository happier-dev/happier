import { createHash } from 'node:crypto';
import { isRecord, parseTimestampMs } from '@happier-dev/plugin-sdk';
import { getAgentExternalSessionsInvocationFailure, isAgentExternalSessionsResultWithinByteBudget,
  createAgentExternalSessionsProducerOverflowFailure,
  type AgentExternalSessionAccountingObservation, type AgentExternalSessionsReadAccountingRequest,
  type AgentExternalSessionsReadAccountingResult, type AgentExternalSessionsResult,
} from '@happier-dev/plugin-sdk/sessions/external';
import { createOpenCodeExternalSessionClient, type OpenCodeExternalSessionSource,
  type OpenCodeExternalSessionClient, type OpenCodeExternalSessionListCursor } from '../surfaces/sessions/external/client.js';
import type { OpenCodeServerDialect } from '../runtime/server/dialect.js';
import { readNonBlankOpaqueIdentifier } from '../runtime/server/openCodeParsing.js';
import { normalizeOpenCodePaidUsage } from './paidUsage.js';

export const OPENCODE_NATIVE_ACCOUNTING_SOURCE = 'opencode-native-accounting';

const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

type Frontier = { updated: number | null; facts: Record<string, string> };
type Cursor = { v: 1; source: string; sessions: Record<string, Frontier>; incomplete: boolean };
function decode(raw: string): Cursor | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString());
    if (!isRecord(value) || value.v !== 1 || typeof value.source !== 'string' || !isRecord(value.sessions) || typeof value.incomplete !== 'boolean') return null;
    const sessions: Record<string, Frontier> = {};
    for (const [id, entry] of Object.entries(value.sessions)) {
      if (!isRecord(entry) || !isRecord(entry.facts) || !(entry.updated === null || number(entry.updated) !== null)
        || !Object.values(entry.facts).every((fact) => typeof fact === 'string')) return null;
      sessions[id] = { updated: entry.updated as number | null, facts: entry.facts as Record<string, string> };
    }
    return { v: 1, source: value.source, sessions, incomplete: value.incomplete };
  } catch { return null; }
}

function readAssistantInfo(message: unknown): Record<string, unknown> | null {
  return isRecord(message) && isRecord(message.info) && message.info.role === 'assistant' ? message.info : null;
}

export async function readOpenCodeNativeAccounting(request: AgentExternalSessionsReadAccountingRequest,
  source: OpenCodeExternalSessionSource, dialect: OpenCodeServerDialect): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult>> {
  const ok = (value: AgentExternalSessionsReadAccountingResult): AgentExternalSessionsResult<AgentExternalSessionsReadAccountingResult> => ({ ok: true, value });
  const identity = hash(JSON.stringify(source));
  const previous = request.cursor ? decode(request.cursor) : null;
  if (request.cursor && (!previous || previous.source !== identity)) return ok({ outcome: 'gap_or_cursor_expired' });
  const changedSessionIds = previous && request.changedNativeSessionIds !== undefined
    ? [...new Set(request.changedNativeSessionIds)] : undefined;
  if (changedSessionIds?.length === 0) return getAgentExternalSessionsInvocationFailure(request) ?? ok({ outcome: 'unchanged' });
  const changedInferences = new Map<string, Set<string>>();
  for (const { nativeSessionId, inferenceId } of request.changedNativeInferences ?? []) {
    const ids = changedInferences.get(nativeSessionId) ?? new Set<string>();
    ids.add(inferenceId);
    changedInferences.set(nativeSessionId, ids);
  }
  // A full scan recomputes coverage; an addressed read cannot certify unread Sessions.
  const cursor: Cursor = { v: 1, source: identity, sessions: { ...previous?.sessions },
    incomplete: changedSessionIds !== undefined && previous?.incomplete === true };
  const observations: AgentExternalSessionAccountingObservation[] = [];
  const client = await createOpenCodeExternalSessionClient({ source, dialect, managedEndpointRead: request.managedEndpointRead });
  const { signal } = request;
  const checkActive = () => {
    const stopped = getAgentExternalSessionsInvocationFailure(request);
    if (stopped) throw stopped;
  };
  let changed = !previous;
  try {
    let listCursor: OpenCodeExternalSessionListCursor | undefined;
    const seen = new Set<string>(); const pageCursors = new Set<string>();
    do {
      checkActive();
      const page = changedSessionIds
        ? { items: await Promise.all(changedSessionIds.map(sessionId => client.sessionGet({ sessionId, signal }))), nextCursor: null }
        : await client.sessionList({ signal, ...(listCursor ? { cursor: listCursor } : {}) });
      const sessions = new Map<string, Record<string, unknown>>();
      for (const [index, raw] of page.items.entries()) {
        if (!isRecord(raw)) { if (changedSessionIds) return ok({ outcome: 'read_failed' }); cursor.incomplete = true; continue; }
        const id = readNonBlankOpaqueIdentifier(raw.id); if (!id) { if (changedSessionIds) return ok({ outcome: 'read_failed' }); cursor.incomplete = true; continue; }
        if (changedSessionIds) {
          if (id !== changedSessionIds[index]) return ok({ outcome: 'read_failed' });
          // Both native list routes filter on the stored directory by equality.
          // Use the exact Session's same field before opening any message bodies.
          if (source.directory && raw.directory !== source.directory) continue;
        }
        seen.add(id);
        sessions.set(id, raw);
      }
      const readSession = async (id: string, raw: Record<string, unknown>,
        firstPage?: Awaited<ReturnType<OpenCodeExternalSessionClient['sessionMessagesList']>>) => {
        const updated = isRecord(raw.time) ? number(raw.time.updated) : null;
        const old = previous?.sessions[id];
        // Session membership detects a replaced source. Metadata timestamps
        // change independently of accounting and do not advance the checkpoint.
        if (!old) changed = true;
        const facts = old?.facts ?? {};
        const startedAt = isRecord(raw.time) ? number(raw.time.created) : null;
        const recordMessage = (info: Record<string, unknown>) => {
          const time = isRecord(info.time) ? info.time : {};
          const createdAt = number(time.created);
          // A fork copies earlier messages with their original times. They
          // stay with the conversation they came from.
          if (startedAt !== null && createdAt !== null && createdAt < startedAt) return;
          const inferenceId = readNonBlankOpaqueIdentifier(info.id);
          const usage = normalizeOpenCodePaidUsage(info, dialect);
          const observedAt = parseTimestampMs(time.completed ?? time.created);
          if (!usage || !inferenceId || observedAt === null) { cursor.incomplete = true; return; }
          const observation: AgentExternalSessionAccountingObservation = { nativeSessionId: id, inferenceId, observedAt,
            ...(typeof raw.directory === 'string' && raw.directory.length > 0 ? { project: { rootPath: raw.directory } } : {}),
            accounting: { inputIncludesCache: usage.inputIncludesCache, outputIncludesReasoning: usage.outputIncludesReasoning },
            ...(typeof raw.parentID === 'string' ? { parentNativeSessionId: raw.parentID } : {}),
            observation: { provider: 'opencode', source: OPENCODE_NATIVE_ACCOUNTING_SOURCE, scope: 'turn_delta', key: inferenceId,
              modelId: typeof info.modelID === 'string' ? info.modelID : null,
              tokens: usage.tokens, cost: usage.cost, contextUsedTokens: null, contextWindowTokens: null } };
          const fingerprint = hash(JSON.stringify(observation));
          if (facts[inferenceId] !== fingerprint) { observations.push(observation); changed = true; }
          facts[inferenceId] = fingerprint;
        };
        const exact = changedSessionIds ? changedInferences.get(id) : undefined;
        if (exact) {
          checkActive();
          for await (const { messageId, message } of client.sessionMessagesGet({ sessionId: id, messageIds: exact, signal })) {
            checkActive();
            const info = readAssistantInfo(message);
            if (!info || info.id !== messageId || info.sessionID !== id) throw new Error('OpenCode returned different message accounting.');
            recordMessage(info);
          }
        } else {
          let before: string | undefined;
          const messageCursors = new Set<string>();
          do {
            checkActive();
            const messages = firstPage ?? await client.sessionMessagesList({ sessionId: id, signal, ...(before ? { before } : {}) });
            firstPage = undefined;
            for (const message of messages.items) {
              const info = readAssistantInfo(message);
              if (info) recordMessage(info);
            }
            if (!messages.nextCursor) break;
            if (messageCursors.has(messages.nextCursor)) throw new Error('OpenCode message continuation did not advance.');
            messageCursors.add(messages.nextCursor); before = messages.nextCursor;
          } while (true);
        }
        checkActive();
        cursor.sessions[id] = { updated, facts };
      };
      if (changedSessionIds) {
        for (const [id, raw] of sessions) await readSession(id, raw);
      } else {
        for await (const { sessionId, page: firstPage } of client.sessionMessageFirstPages({ sessionIds: sessions.keys(), signal })) {
          await readSession(sessionId, sessions.get(sessionId)!, firstPage);
        }
      }
      if (!page.nextCursor) break;
      if (pageCursors.has(page.nextCursor)) return ok({ outcome: 'read_failed' });
      pageCursors.add(page.nextCursor);
      if (dialect === 'v2') listCursor = { kind: 'sourceToken', token: page.nextCursor };
      else { const updatedAtMs = Number(page.nextCursor); if (!Number.isSafeInteger(updatedAtMs) || updatedAtMs < 0) return ok({ outcome: 'read_failed' });
        listCursor = { kind: 'updatedAtMs', updatedAtMs }; }
    } while (true);
    if (changedSessionIds === undefined && previous && Object.keys(previous.sessions).some((id) => !seen.has(id))) return ok({ outcome: 'source_replaced' });
    if (!changed && cursor.incomplete === previous?.incomplete) return ok({ outcome: 'unchanged' });
    const result = ok({ outcome: 'advanced', observations, nextCursor: Buffer.from(JSON.stringify(cursor)).toString('base64url'),
      coverage: cursor.incomplete ? { complete: false, reason: 'native_accounting_unavailable' } : { complete: true } });
    return isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes) ? result
      : createAgentExternalSessionsProducerOverflowFailure('OpenCode accounting exceeds the invocation byte bound.');
  } catch { return getAgentExternalSessionsInvocationFailure(request) ?? ok({ outcome: 'read_failed' }); }
  finally { await client.dispose(); }
}
