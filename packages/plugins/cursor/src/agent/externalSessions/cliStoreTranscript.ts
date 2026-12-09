import { lstat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  AgentExternalSessionsPageTranscriptRequest, AgentExternalSessionsReadAfterTranscriptRequest, AgentExternalSessionsResult,
  AgentExternalSessionsReadAfterTranscriptResult, AgentExternalSessionsTranscriptPage,
} from '@happier-dev/plugin-sdk/sessions/external';
import { hashOrderedChatRecordPrefix, isOrderedChatSnapshotTailCurrent, pageOrderedChatRecords, verifyOrderedChatRecordPrefix } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { canonicalizePath, isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import { isRecord } from '@happier-dev/plugin-sdk';
import {
  CursorCliStoreFormatError, decodeCursorCliMessage, discoverCursorCliStores,
  readCursorCliStoreSignature, withReadOnlyCursorCliStoreIndex,
  type CursorCliStoreConversation,
} from './cliStore.js';

type StoreCursor = Readonly<{
  v: 1; kind: 'cursorCliStore'; homeDir: string; id: string; position: number; prefix: string; signature: string;
  atEnd?: boolean;
  storePath?: string; origin?: CursorCliStoreConversation['origin']; metadataPath?: string;
}>;

const encode = (value: StoreCursor) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decode(raw: string | undefined | null): StoreCursor | null {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString());
    if (!isRecord(data) || data.v !== 1 || data.kind !== 'cursorCliStore' || typeof data.homeDir !== 'string' || typeof data.id !== 'string'
      || typeof data.position !== 'number' || !Number.isSafeInteger(data.position) || data.position < 0
      || typeof data.prefix !== 'string' || typeof data.signature !== 'string'
      || (data.atEnd !== undefined && typeof data.atEnd !== 'boolean')) return null;
    if (data.storePath !== undefined && (typeof data.storePath !== 'string' || !data.storePath)) return null;
    if (data.origin !== undefined && data.origin !== 'chat' && data.origin !== 'acp') return null;
    if (data.metadataPath !== undefined && (typeof data.metadataPath !== 'string' || !data.metadataPath)) return null;
    return data as StoreCursor;
  } catch { return null; }
}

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
      if (previous && !verifyOrderedChatRecordPrefix(messageIds, previous)) {
        return { ok: false as const, code: 'source_invalid' as const };
      }
      const cursor = (position: number) => encode({
        v: 1,
        kind: 'cursorCliStore',
        homeDir,
        id: store.id,
        position,
        prefix: hashOrderedChatRecordPrefix(messageIds, position),
        signature,
        atEnd: position === total,
        storePath: canonicalStorePath,
        origin: store.origin,
        metadataPath: store.metadataPath,
      });
      return pageOrderedChatRecords({
        request,
        total,
        position: previous?.position,
        cursor,
        readMessage(i) {
          const id = messageIds[i]!;
          return decodeCursorCliMessage(index.readMessage(id), `cursor:cli:${i}:${id.slice(0, 16)}`, index.head.createdAtMs);
        },
        overflowMessage: 'Cursor transcript record exceeds the caller result budget.',
      });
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
  if (isOrderedChatSnapshotTailCurrent(previous.signature, signature, previous.atEnd)) return done({ outcome: 'already_current' as const });
  // The page re-verifies the delivered prefix; a changed prefix is a replacement.
  const page = await pageCursorCliStoreTranscript(homeDir, { ...request, direction: 'newer' } as AgentExternalSessionsPageTranscriptRequest, store);
  if (!page.ok) return page.code === 'source_invalid' ? done({ outcome: 'source_replaced' as const }) : page;
  if (!page.value.items.length && decode(page.value.tailCursor)?.position === previous.position) {
    return done({ outcome: 'already_current' as const });
  }
  return done({ outcome: 'advanced' as const, items: page.value.items, nextCursor: page.value.nextCursor ?? page.value.tailCursor!,
    boundary: store.id, hasMore: page.value.hasMore ?? false, diagnostics: page.value.diagnostics });
}
