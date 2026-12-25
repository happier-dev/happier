import { createExternalSessionUnsupportedTranscriptItem } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { createHash } from 'node:crypto';
import { array as zArray, enum as zEnum, int as zInt, lazy as zLazy, literal as zLiteral, minLength as zMinLength, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, object as zObject, optional as zOptional, positive as zPositive, record as zRecord, string as zString, unknown as zUnknown, type infer as ZodInfer } from 'zod/mini';
import type { AgentExternalSessionTranscriptItem } from '@happier-dev/plugin-sdk/sessions/external';
import type { CodexAppServerClient } from '../../../runtime/appServer/client.js';
import { projectCodexNativeHistoryItem } from '../../../runtime/appServer/projection/historyItems.js';
import { mapCodexProjectedEventsToExternalMessages } from '../../../rollout/projection/transcript.js';
import { readCodexNativeHistoryTimestamps } from './readCodexNativeHistoryTimestamps.js';
import type { CodexExternalSessionInvocationBounds } from './invocationBounds.js';

const TailSchema = zLazy(() => zObject({ position: zNullable(zString()), anchor: zNullable(zString()), fingerprint: zNullable(zString()) }));
const CursorSchema = zLazy(() => zObject({
  v: zLiteral(1), kind: zLiteral('codexNativeHistory'), threadId: zString(), home: zString(),
  direction: zEnum(['older', 'newer']), position: zNullable(zString()),
  // Only a cursor inside a page keeps that page's size, because skip and offset count within it. A tail
  // cursor names a position alone, so every page size yields the same one.
  limit: zOptional(zNumber().check(zInt(), zPositive())),
  skip: zNumber().check(zInt(), zNonnegative()), offset: zNumber().check(zInt(), zNonnegative()), pendingId: zNullable(zString()),
  anchor: zNullable(zString()), fingerprint: zNullable(zString()), tail: TailSchema,
}));
type NativeCursor = ZodInfer<typeof CursorSchema>;
const PageSchema = zLazy(() => zObject({
  data: zArray(zObject({ turnId: zString().check(zMinLength(1)), item: zRecord(zString(), zUnknown()),
    startedAtMs: zNullable(zNumber().check(zNonnegative())), completedAtMs: zNullable(zNumber().check(zNonnegative())) })),
  nextCursor: zNullable(zString().check(zMinLength(1))), backwardsCursor: zNullable(zString().check(zMinLength(1))),
}));
type Entry = ZodInfer<typeof PageSchema>['data'][number];

export function decodeCodexNativeTranscriptCursor(raw: string | undefined): NativeCursor | null {
  if (!raw) return null;
  try { return CursorSchema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))); }
  catch { return null; }
}
function encode(cursor: NativeCursor): string { return Buffer.from(JSON.stringify(cursor)).toString('base64url'); }
function identity(entry: Entry): string {
  if (typeof entry.item.id !== 'string' || !entry.item.id) throw new Error('Codex native history item omitted its identity');
  return JSON.stringify([entry.turnId, entry.item.id]);
}
function fingerprint(entry: Entry): string { return createHash('sha256').update(JSON.stringify(entry)).digest('hex'); }

/**
 * Codex 0.162.1 thread/items/list cursors are opaque; reverse cursors include their anchor.
 * Retain a partial page's native frontier and item identity, never a copy of transcript bodies.
 */
export async function pageCodexNativeTranscript(params: Readonly<{
  client: Pick<CodexAppServerClient, 'request'>;
  home: string;
  sqliteHome?: string;
  remoteSessionId: string;
  direction: 'older' | 'newer';
  cursor?: string;
  maxItems: number;
  maxBytes: number;
  tailOnly?: boolean;
  hasPaginatedRollout?: boolean;
}> & CodexExternalSessionInvocationBounds) {
  try {
    const decoded = decodeCodexNativeTranscriptCursor(params.cursor);
    if (params.cursor && (!decoded || decoded.home !== params.home || decoded.threadId !== params.remoteSessionId
      || decoded.direction !== params.direction)) throw new Error('Codex native transcript cursor no longer matches its source');
    const cursorState: NativeCursor = decoded ?? { v: 1, kind: 'codexNativeHistory', threadId: params.remoteSessionId,
      home: params.home, direction: params.direction, position: null, ...(params.tailOnly ? { limit: 1 } : {}),
      skip: 0, offset: 0, pendingId: null, anchor: null, fingerprint: null,
      tail: { position: null, anchor: null, fingerprint: null } };
    // Items to skip were already returned, so they do not use up the size asked for.
    const state = { ...cursorState, limit: cursorState.limit ?? params.maxItems + cursorState.skip };
    const readPage = async (position: string | null) => PageSchema.parse(await params.client.request('thread/items/list', {
      threadId: params.remoteSessionId, sortDirection: params.tailOnly || params.direction === 'older' ? 'desc' : 'asc',
      limit: state.limit, ...(position ? { cursor: position } : {}),
    }));
    let page = await readPage(state.position);
    if (params.direction === 'older' && state.position === null && state.pendingId) {
      // The newest page has no position of its own, so items added since move the unread rest down.
      const pendingIndex = () => page.data.findIndex(entry => identity(entry) === state.pendingId);
      while (pendingIndex() < 0 && page.nextCursor && page.nextCursor !== state.position) {
        state.position = page.nextCursor;
        page = await readPage(state.position);
      }
      state.skip = Math.max(pendingIndex(), 0);
    }
    // Codex can recreate an empty SQL projection from a surviving paginated
    // rollout. That successful empty head does not establish complete history.
    // An exclusive forward frontier may legitimately be empty when caught up.
    if (page.data.length === 0 && ((params.hasPaginatedRollout && (!decoded || params.tailOnly))
      || (params.direction === 'older' && state.tail.anchor !== null))) {
      throw new Error('Codex native history is empty but its source history cannot be confirmed');
    }
    if (new Set(page.data.map(identity)).size !== page.data.length) throw new Error('Codex native history repeated an item');
    if (page.nextCursor && page.nextCursor === state.position) throw new Error('Codex native history cursor did not advance');
    if (page.nextCursor && page.data.length === 0) throw new Error('Codex native history continuation omitted its items');
    if (!decoded || params.tailOnly) {
      const head = page.data[0];
      if (head && !page.backwardsCursor) throw new Error('Codex native history omitted its reverse cursor');
      state.tail = { position: page.backwardsCursor, anchor: head ? identity(head) : null,
        fingerprint: head ? fingerprint(head) : null };
    }
    const tailCursor = encode({ ...state, ...state.tail, direction: 'newer', limit: undefined,
      skip: state.tail.anchor ? 1 : 0, offset: 0, pendingId: null });
    if (params.tailOnly) return { items: [], nextCursor: tailCursor, tailCursor, hasMore: false, truncated: false };

    if (state.skip > page.data.length || (state.pendingId && (!page.data[state.skip]
      || identity(page.data[state.skip]!) !== state.pendingId))) throw new Error('Codex native history changed during paging');
    if (state.anchor && state.skip > 0) {
      const prior = page.data[state.skip - 1];
      if (!prior || identity(prior) !== state.anchor) throw new Error('Codex native history replaced its tail');
      // A previously partial live item may settle in place; emit its same stable ids again.
      if (params.direction === 'newer' && fingerprint(prior) !== state.fingerprint) { state.skip -= 1; state.offset = 0; }
    }
    const undated = page.data.slice(state.skip).filter(entry => entry.startedAtMs === null && entry.completedAtMs === null);
    const indexedDates = params.sqliteHome && undated.length
      ? await readCodexNativeHistoryTimestamps({ ...params, codexHome: params.home, sqliteHome: params.sqliteHome,
        threadId: params.remoteSessionId, items: undated.map(entry => ({ turnId: entry.turnId, itemId: entry.item.id as string })) })
      : undefined;
    const items: AgentExternalSessionTranscriptItem[] = [];
    let bytes = 0;
    let index = state.skip;
    let offset = state.offset;
    let unsupported = 0;
    const withDiagnostics = <T extends object>(result: T) => unsupported === 0 ? result : { ...result,
      diagnostics: [{ code: 'external_sessions_transcript_unsupported_record', severity: 'benign' as const, count: unsupported, positions: [] }] };
    for (; index < page.data.length; index += 1, offset = 0) {
      const entry = page.data[index]!;
      const key = identity(entry);
      const projected = projectCodexNativeHistoryItem(entry.item);
      const createdAtMs = entry.startedAtMs ?? entry.completedAtMs ?? indexedDates?.get(key);
      const idForIndex = (action: number) => `codex:native:${params.remoteSessionId}:${key}:${action}`;
      const messages = projected === null
        ? [createExternalSessionUnsupportedTranscriptItem({ agentId: 'codex', id: idForIndex(0), createdAtMs: createdAtMs ?? 0 })]
        : mapCodexProjectedEventsToExternalMessages({ projected, createdAtMs: createdAtMs ?? 0, idForIndex });
      if (params.direction === 'older') messages.reverse();
      if (offset > messages.length) throw new Error('Codex native history changed its partial item');
      for (; offset < messages.length; offset += 1) {
        const { createdAtMs: projectedDate, ...content } = messages[offset]!;
        const item = createdAtMs === undefined ? content : { ...content, createdAtMs: projectedDate };
        const size = Buffer.byteLength(JSON.stringify(item), 'utf8');
        if (items.length >= params.maxItems || bytes + size > params.maxBytes) {
          if (items.length === 0) throw new Error('Codex native transcript item exceeds the requested byte budget');
          const nextCursor = encode({ ...state, skip: index, offset, pendingId: key,
            anchor: index ? identity(page.data[index - 1]!) : null,
            fingerprint: index ? fingerprint(page.data[index - 1]!) : null });
          if (params.direction === 'older') items.reverse();
          return withDiagnostics({ items, nextCursor, tailCursor, hasMore: true, truncated: params.direction === 'newer',
            ...(params.direction === 'newer' ? { truncationReason: 'page_limit' as const } : {}) });
        }
        items.push(item); bytes += size;
        if (projected === null) unsupported += 1;
      }
    }
    const last = page.data.at(-1);
    const nextCursor = page.nextCursor
      ? encode({ ...state, position: page.nextCursor, skip: 0, offset: 0, pendingId: null, anchor: null, fingerprint: null })
      : params.direction === 'older' ? null : encode({ ...state, skip: page.data.length, offset: 0, pendingId: null,
        anchor: last ? identity(last) : state.anchor, fingerprint: last ? fingerprint(last) : state.fingerprint });
    if (params.direction === 'older') items.reverse();
    return withDiagnostics({ items, nextCursor, tailCursor, hasMore: page.nextCursor !== null,
      truncated: params.direction === 'newer' && page.nextCursor !== null,
      ...(params.direction === 'newer' && page.nextCursor ? { truncationReason: 'page_limit' as const } : {}) });
  } catch (error) {
    // Keep the exec owner's typed failure for safe diagnostics. Wrapping it
    // discarded EXITED/TIMEOUT identity from thread/items/list failures.
    if (error instanceof Error) throw error;
    throw new Error('Codex history could not be read completely');
  }
}
