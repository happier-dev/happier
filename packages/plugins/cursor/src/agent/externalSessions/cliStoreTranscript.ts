import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  AgentExternalSessionsPageTranscriptRequest, AgentExternalSessionsReadAfterTranscriptRequest, AgentExternalSessionsResult,
  AgentExternalSessionsReadAfterTranscriptResult, AgentExternalSessionsTranscriptPage,
  AgentExternalSessionTranscriptItem,
} from '@happier-dev/plugin-sdk/sessions/external';
import { createAgentExternalSessionsProducerOverflowFailure, isAgentExternalSessionsResultWithinByteBudget } from '@happier-dev/plugin-sdk/sessions/external';
import { canonicalizePath, isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { isRecord } from '@happier-dev/plugin-sdk';
import {
  CursorCliStoreFormatError, decodeCursorCliMessage, discoverCursorCliStores,
  readCursorCliStoreSignature, withReadOnlyCursorCliStoreIndex,
  type CursorCliDecodedMessage, type CursorCliStoreConversation,
} from './cliStore.js';

type StoreCursor = Readonly<{
  v: 1; kind: 'cursorCliStore'; homeDir: string; id: string; position: number; prefix: string; signature: string;
  storePath?: string; origin?: CursorCliStoreConversation['origin']; metadataPath?: string;
}>;

const encode = (value: StoreCursor) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decode(raw: string | undefined | null): StoreCursor | null {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString());
    if (!isRecord(data) || data.v !== 1 || data.kind !== 'cursorCliStore' || typeof data.homeDir !== 'string' || typeof data.id !== 'string'
      || typeof data.position !== 'number' || !Number.isSafeInteger(data.position) || data.position < 0
      || typeof data.prefix !== 'string' || typeof data.signature !== 'string') return null;
    if (data.storePath !== undefined && (typeof data.storePath !== 'string' || !data.storePath)) return null;
    if (data.origin !== undefined && data.origin !== 'chat' && data.origin !== 'acp') return null;
    if (data.metadataPath !== undefined && (typeof data.metadataPath !== 'string' || !data.metadataPath)) return null;
    return data as StoreCursor;
  } catch { return null; }
}

/** Message blobs are content addressed, so the id list of a prefix proves that prefix is unchanged. */
const prefixHash = (ids: readonly string[], end: number) => createHash('sha256').update(ids.slice(0, end).join(',')).digest('base64url');

/** A transcript request belongs to the CLI store when its cursor is a store cursor. */
export function isCursorCliStoreCursor(cursor: string | undefined): boolean {
  return decode(cursor) !== null;
}

export async function findCursorCliStore(homeDir: string, id: string, signal: AbortSignal): Promise<CursorCliStoreConversation | null> {
  const matches = (await discoverCursorCliStores(homeDir, signal)).conversations.filter(store => store.id === id);
  return matches.length === 1 ? matches[0]! : null;
}

async function resolveCursorCliStoreFromCursor(
  homeDir: string,
  cursor: StoreCursor,
  signal: AbortSignal,
): Promise<CursorCliStoreConversation | null> {
  if (cursor.storePath) {
    const chatsRoot = join(homeDir, 'chats');
    const acpRoot = join(homeDir, 'acp-sessions');
    const insideChats = isCanonicalAbsolutePathInsideRoot(chatsRoot, cursor.storePath);
    const insideAcp = isCanonicalAbsolutePathInsideRoot(acpRoot, cursor.storePath);
    if (
      (insideChats || insideAcp)
      && basename(cursor.storePath) === 'store.db'
      && basename(dirname(cursor.storePath)) === cursor.id
    ) {
      const info = await lstat(cursor.storePath).catch(() => null);
      if (info?.isFile() && !info.isSymbolicLink() && await canonicalizePath(cursor.storePath) === cursor.storePath) {
        return {
          id: cursor.id,
          storePath: cursor.storePath,
          origin: cursor.origin ?? (insideAcp ? 'acp' : 'chat'),
          metadataPath: cursor.metadataPath ?? join(dirname(cursor.storePath), 'meta.json'),
        };
      }
    }
  }
  return await findCursorCliStore(homeDir, cursor.id, signal);
}

export const CURSOR_CLI_STORE_UNSUPPORTED = Object.freeze({
  ok: false as const, code: 'format_unsupported' as const, retryable: false, message: 'cursor_cli_store_format_unsupported',
});

export async function pageCursorCliStoreTranscript(
  homeDir: string,
  request: AgentExternalSessionsPageTranscriptRequest,
  resolvedStore?: CursorCliStoreConversation,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage>> {
  const previous = request.cursor ? decode(request.cursor) : null;
  if (request.cursor && (!previous || previous.homeDir !== homeDir || previous.id !== request.remoteSessionId)) return { ok: false, code: 'invalid_request' };
  const store = resolvedStore
    ?? (previous ? await resolveCursorCliStoreFromCursor(homeDir, previous, request.signal) : await findCursorCliStore(homeDir, request.remoteSessionId, request.signal));
  if (!store) return { ok: false, code: 'candidate_not_found' };
  try {
    const signature = await readCursorCliStoreSignature(store);
    const canonicalStorePath = previous?.storePath === store.storePath ? store.storePath : await canonicalizePath(store.storePath);
    return withReadOnlyCursorCliStoreIndex(store, (index) => {
      const { messageIds } = index;
      const total = messageIds.length;
      if (previous && (previous.position > total || prefixHash(messageIds, previous.position) !== previous.prefix)) {
        return { ok: false as const, code: 'source_invalid' as const };
      }
      const cursor = (position: number) => encode({
        v: 1,
        kind: 'cursorCliStore',
        homeDir,
        id: store.id,
        position,
        prefix: prefixHash(messageIds, position),
        signature,
        storePath: canonicalStorePath,
        origin: store.origin,
        metadataPath: store.metadataPath,
      });
      const tailCursor = cursor(total);
      const older = request.direction !== 'newer';
      const maxMessages = Math.max(1, request.maxItems);
      const rangeEnd = older ? previous?.position ?? total : Math.min(total, (previous?.position ?? 0) + maxMessages);
      const rangeStart = older ? Math.max(0, rangeEnd - maxMessages) : previous?.position ?? 0;
      const sampleNextCursor = cursor(older ? rangeStart : rangeEnd);
      const envelopeBytes = Buffer.byteLength(JSON.stringify({
        ok: true as const,
        value: {
          items: [],
          nextCursor: sampleNextCursor,
          tailCursor,
          hasMore: true,
          diagnostics: [{ code: 'unsupported_native_record', severity: 'required' as const, count: total, positions: [] }],
        },
      }), 'utf8');

      const selected: CursorCliDecodedMessage[] = [];
      let itemsBytes = 0;
      let totalItemCount = 0;
      const stepCount = rangeEnd - rangeStart;
      for (let step = 0; step < stepCount; step += 1) {
        request.signal.throwIfAborted();
        const i = older ? rangeEnd - 1 - step : rangeStart + step;
        const id = messageIds[i]!;
        const decoded = decodeCursorCliMessage(index.readMessage(id), `cursor:cli:${i}:${id.slice(0, 16)}`, index.head.createdAtMs);
        let sliceBytes = 0;
        for (const item of decoded.items) sliceBytes += Buffer.byteLength(JSON.stringify(item), 'utf8');
        const commaBytes = decoded.items.length === 0 ? 0 : (totalItemCount > 0 ? decoded.items.length : decoded.items.length - 1);
        if (selected.length > 0 && envelopeBytes + itemsBytes + commaBytes + sliceBytes > request.maxSerializedBytes) {
          break;
        }
        selected.push(decoded);
        itemsBytes += commaBytes + sliceBytes;
        totalItemCount += decoded.items.length;
      }

      const buildResult = (count: number) => {
        const start = older ? rangeEnd - count : rangeStart;
        const end = older ? rangeEnd : rangeStart + count;
        const items: AgentExternalSessionTranscriptItem[] = [];
        let partial = 0;
        if (older) {
          for (let i = count - 1; i >= 0; i -= 1) {
            const slice = selected[i]!;
            items.push(...slice.items);
            if (slice.partial) partial += 1;
          }
        } else {
          for (let i = 0; i < count; i += 1) {
            const slice = selected[i]!;
            items.push(...slice.items);
            if (slice.partial) partial += 1;
          }
        }
        const hasMore = older ? start > 0 : end < total;
        const value: AgentExternalSessionsTranscriptPage = {
          items,
          nextCursor: hasMore ? cursor(older ? start : end) : null,
          tailCursor,
          hasMore,
          ...(partial ? { diagnostics: [{ code: 'unsupported_native_record', severity: 'required' as const, count: partial, positions: [] }] } : {}),
        };
        return { ok: true as const, value };
      };

      for (let count = selected.length; count >= 0; count -= 1) {
        const result = buildResult(count);
        if (isAgentExternalSessionsResultWithinByteBudget(result, request.maxSerializedBytes)) return result;
        if (count <= 1) return createAgentExternalSessionsProducerOverflowFailure('Cursor transcript record exceeds the caller result budget.');
      }
      return createAgentExternalSessionsProducerOverflowFailure('Cursor transcript record exceeds the caller result budget.');
    });
  } catch (error) {
    if (error instanceof CursorCliStoreFormatError) return CURSOR_CLI_STORE_UNSUPPORTED;
    throw error;
  }
}

export async function readAfterCursorCliStoreTranscript(
  homeDir: string,
  request: AgentExternalSessionsReadAfterTranscriptRequest,
): Promise<AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult>> {
  const done = <T extends object>(value: T) => ({ ok: true as const, value });
  const previous = decode(request.cursor);
  if (!previous || previous.homeDir !== homeDir || previous.id !== request.remoteSessionId) return done({ outcome: 'gap_or_cursor_expired' as const });
  const store = await resolveCursorCliStoreFromCursor(homeDir, previous, request.signal);
  if (!store) return done({ outcome: 'source_unavailable' as const });
  const signature = await readCursorCliStoreSignature(store);
  // No committed write reached the database or its WAL since this cursor.
  if (signature === previous.signature) return done({ outcome: 'already_current' as const });
  // The page re-verifies the delivered prefix; a changed prefix is a replacement.
  const page = await pageCursorCliStoreTranscript(homeDir, { ...request, direction: 'newer' } as AgentExternalSessionsPageTranscriptRequest, store);
  if (!page.ok) return page.code === 'source_invalid' ? done({ outcome: 'source_replaced' as const }) : page;
  if (!page.value.items.length && decode(page.value.tailCursor)?.position === previous.position) {
    return done({ outcome: 'already_current' as const });
  }
  return done({ outcome: 'advanced' as const, items: page.value.items, nextCursor: page.value.nextCursor ?? page.value.tailCursor!,
    boundary: store.id, hasMore: page.value.hasMore ?? false, diagnostics: page.value.diagnostics });
}
