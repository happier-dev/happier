import type { StorageState } from '@/sync/store/types';
import type { Message } from "@happier-dev/session-core/messages";
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { registerSessionTranscriptDerivedCacheClear } from '@/sync/runtime/sessionTranscriptDerivedCaches';
import { LruMap } from '@/utils/cache/lruMap';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { SessionForkVisualOriginV1Schema, SessionForkVisualsV1Schema, type SessionForkVisualCopyV1 } from '@happier-dev/protocol/sessions/board/forkVisualCopies';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readSessionRollbackRangesV1FromMetadata, selectRollbackRangesInheritedByFork, type SessionRollbackRangeV1 } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import { readSessionInheritedTranscriptEdge, SESSION_INHERITED_TRANSCRIPT_MAX_ANCESTORS } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';

const StoredSessionForkVisualsV1Schema = createStoredReadSchema(SessionForkVisualsV1Schema);
const StoredSessionForkVisualOriginV1Schema = createStoredReadSchema(SessionForkVisualOriginV1Schema);

type ParsedForkVisualOriginV1 = ReturnType<typeof StoredSessionForkVisualOriginV1Schema.parse>;

const EMPTY_VISUAL_COPIES: readonly SessionForkVisualCopyV1[] = Object.freeze([]);
const parsedForkVisualOriginByRaw = new WeakMap<object, ParsedForkVisualOriginV1 | null>();
const parsedForkVisualsByRaw = new WeakMap<object, readonly SessionForkVisualCopyV1[] | null>();
const parsedOwnerVisualCopiesByRaw = new WeakMap<object, readonly SessionForkVisualCopyV1[] | null>();
const EMPTY_ROLLBACK_RANGES: readonly SessionRollbackRangeV1[] = Object.freeze([]);
const parsedRollbackRangesByRaw = new WeakMap<object, readonly SessionRollbackRangeV1[]>();

function parseForkVisualOrigin(message: Message | undefined): ParsedForkVisualOriginV1 | null {
  const raw = message?.meta?.forkVisualOriginV1;
  if (!raw || typeof raw !== 'object') return null;
  const cached = parsedForkVisualOriginByRaw.get(raw);
  if (cached !== undefined) return cached;
  const parsed = StoredSessionForkVisualOriginV1Schema.safeParse(raw);
  const value = parsed.success ? parsed.data : null;
  parsedForkVisualOriginByRaw.set(raw, value);
  return value;
}

function parseForkVisuals(raw: unknown): readonly SessionForkVisualCopyV1[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const cached = parsedForkVisualsByRaw.get(raw);
  if (cached !== undefined) return cached;
  const parsed = StoredSessionForkVisualsV1Schema.safeParse(raw);
  const value = parsed.success ? parsed.data.copies : null;
  parsedForkVisualsByRaw.set(raw, value);
  return value;
}

function parseOwnerVisualCopies(rawCopies: unknown): readonly SessionForkVisualCopyV1[] | null {
  if (!rawCopies || typeof rawCopies !== 'object') return null;
  const cached = parsedOwnerVisualCopiesByRaw.get(rawCopies);
  if (cached !== undefined) return cached;
  const parsed = StoredSessionForkVisualsV1Schema.safeParse({ v: 1, copies: rawCopies });
  const value = parsed.success ? parsed.data.copies : null;
  parsedOwnerVisualCopiesByRaw.set(rawCopies, value);
  return value;
}

function readRollbackRanges(state: Pick<MinimalState, 'sessions'>, sessionId: string): readonly SessionRollbackRangeV1[] {
  const session = state.sessions[sessionId];
  const metadata = session ? readSessionOwnerMetadataView(session) : null;
  const raw = metadata?.sessionRollbackRangesV1;
  if (!raw || typeof raw !== 'object') return EMPTY_ROLLBACK_RANGES;
  const cached = parsedRollbackRangesByRaw.get(raw);
  if (cached !== undefined) return cached;
  const value = readSessionRollbackRangesV1FromMetadata(metadata)?.ranges ?? EMPTY_ROLLBACK_RANGES;
  parsedRollbackRangesByRaw.set(raw, value);
  return value;
}

function buildForkOriginKey(serverId: string | null, sessionId: string, sourceKey: string): string {
  const serverPart = serverId === null ? '0:' : `1:${serverId.length}:${serverId}`;
  return `${serverPart}|${sessionId.length}:${sessionId}|${sourceKey}`;
}

export type ForkedTranscriptSegment = Readonly<{
  sessionId: string;
  isReadOnlyContext: boolean;
  /**
   * For ancestor segments, only include parent messages whose committed `seq` is <= cutoff.
   * `null` means "no cutoff" (current session).
   */
  cutoffSeqInclusive: number | null;
  /** Sync has reached this segment's history start, even if initial records render no rows. */
  isHistoryStartLoaded?: boolean;
  messageIdsOldestFirst: readonly string[];
  /** An ancestor's rewinds the fork inherited; its Agent never received these messages. */
  rollbackRanges?: readonly SessionRollbackRangeV1[];
}>;

export type ForkedTranscriptSnapshot = Readonly<{
  segments: readonly ForkedTranscriptSegment[];
  combinedMessageIdsOldestFirst: readonly string[];
  combinedMessagesById: Readonly<Record<string, Message>>;
  messageOriginById: Readonly<Record<string, { sessionId: string; isReadOnlyContext: boolean }>>;
  isLoaded: boolean;
  visualSessionId?: string;
  visualCopies?: readonly SessionForkVisualCopyV1[];
}>;

type MinimalState = Pick<StorageState, 'sessions' | 'sessionMessages'>
  & Partial<Pick<StorageState, 'sessionMessagesHistoryStartLoaded' | 'sessionLocalStateScope'>>;

type CacheEntry = Readonly<{ childSessionId: string }> & Partial<Record<'live' | 'structure', Readonly<{
  key: string;
  snapshot: ForkedTranscriptSnapshot;
  // Lifetime checks must not retain an evicted reducer's full raw/sidechain graph.
  reducers: readonly (WeakSet<object> | null)[];
}>>>;

const cacheByChildSessionId = new LruMap<string, CacheEntry>({
  maxEntries: loadSyncTuning().transcriptForkedSnapshotCacheMaxSessions,
});

registerSessionTranscriptDerivedCacheClear((sessionId) => {
  cacheByChildSessionId.delete(sessionId);
  const dependentChildIds: string[] = [];
  for (const entry of cacheByChildSessionId.values()) {
    const referencesSession =
      entry.live?.snapshot.segments.some((segment) => segment.sessionId === sessionId) === true
      || entry.structure?.snapshot.segments.some((segment) => segment.sessionId === sessionId) === true;
    if (referencesSession) {
      dependentChildIds.push(entry.childSessionId);
    }
  }
  for (const childId of dependentChildIds) {
    cacheByChildSessionId.delete(childId);
  }
});

function normalizeSeq(seq: unknown): number | null {
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return null;
  return Math.max(0, Math.trunc(seq));
}

function readForkV1(state: Pick<MinimalState, 'sessions'>, sessionId: string): any | null {
  const session = state.sessions[sessionId];
  const fork = session ? readSessionOwnerMetadataView(session)?.forkV1 as any : null;
  if (!fork || typeof fork !== 'object') return null;
  if (fork.v !== 1) return null;
  if (typeof fork.parentSessionId !== 'string' || fork.parentSessionId.length === 0) return null;
  return fork;
}

/** Shared lineage for paging and transcript projection, without materializing any rows. */
export function readForkedTranscriptLineage(state: Pick<MinimalState, 'sessions'>, childSessionId: string): Array<{
  sessionId: string;
  isReadOnlyContext: boolean;
  cutoffSeqInclusive: number | null;
}> | null {
  const childFork = readForkV1(state, childSessionId);
  if (!childFork) {
    return parseForkVisuals(state.sessions[childSessionId]?.metadata?.forkVisualsV1) !== null
      ? [{ sessionId: childSessionId, isReadOnlyContext: false, cutoffSeqInclusive: null }]
      : null;
  }

  const segments: Array<{ sessionId: string; isReadOnlyContext: boolean; cutoffSeqInclusive: number | null }> = [];

  // Child session: no cutoff.
  segments.push({ sessionId: childSessionId, isReadOnlyContext: false, cutoffSeqInclusive: null });

  let current = childSessionId;
  for (let depth = 0; depth < SESSION_INHERITED_TRANSCRIPT_MAX_ANCESTORS; depth += 1) {
    const edge = readSessionInheritedTranscriptEdge(readForkV1(state, current));
    if (!edge) break;
    const { parentSessionId, parentCutoffSeqInclusive } = edge;
    segments.push({ sessionId: parentSessionId, isReadOnlyContext: true, cutoffSeqInclusive: parentCutoffSeqInclusive });
    current = parentSessionId;
  }

  return segments.reverse();
}

function filterIdsByCutoffSeqInclusive(params: Readonly<{
  messageIdsOldestFirst: readonly string[];
  messagesById: Readonly<Record<string, Message>>;
  cutoffSeqInclusive: number;
}>): string[] {
  const out: string[] = [];
  for (const id of params.messageIdsOldestFirst) {
    const m = params.messagesById[id];
    if (!m) continue;
    const seq = normalizeSeq((m as any).seq);
    if (seq == null || seq <= params.cutoffSeqInclusive) {
      out.push(id);
    }
  }
  return out;
}

export function getForkedTranscriptSnapshotCached(state: MinimalState, childSessionId: string, options?: Readonly<{
  textUpdates?: boolean;
  childWindowHasMoreOlder?: boolean | null;
}>): ForkedTranscriptSnapshot | null {
  const segmentsRaw = readForkedTranscriptLineage(state, childSessionId);
  if (!segmentsRaw) return null;

  const childSession = state.sessions[childSessionId];
  const ownerFork = readForkV1(state, childSessionId);
  const sharedVisuals = parseForkVisuals(childSession?.metadata?.forkVisualsV1);
  const ownerVisuals = sharedVisuals === null ? parseOwnerVisualCopies(ownerFork?.visualCopies) : null;
  const visualCopies = sharedVisuals ?? ownerVisuals ?? EMPTY_VISUAL_COPIES;

  const isHistoryStartLoaded = (segment: typeof segmentsRaw[number]): boolean => {
    if (segment.cutoffSeqInclusive === 0) return true;
    if (segment.sessionId === childSessionId && options?.childWindowHasMoreOlder !== undefined) {
      return options.childWindowHasMoreOlder === false;
    }
    return state.sessionMessagesHistoryStartLoaded?.[segment.sessionId] === true;
  };

  const keyParts: string[] = [];
  const reducers: Array<MinimalState['sessionMessages'][string]['reducerState'] | undefined> = [];
  const rollbackRangesBySegment = segmentsRaw.map((seg, index) => seg.isReadOnlyContext
    ? selectRollbackRangesInheritedByFork(readRollbackRanges(state, seg.sessionId), state.sessions[segmentsRaw[index + 1]!.sessionId]?.createdAt)
    : EMPTY_ROLLBACK_RANGES);
  for (const [index, seg] of segmentsRaw.entries()) {
    const sessionMessages = state.sessionMessages[seg.sessionId];
    reducers.push(sessionMessages?.reducerState);
    // Ancestor text still invalidates the context snapshot. Only the child's
    // live prose is supplied independently by its rendered row subscriptions.
    const version = options?.textUpdates === false && !seg.isReadOnlyContext
      ? sessionMessages?.transcriptStructureVersion ?? sessionMessages?.messagesVersion ?? 0
      : sessionMessages?.messagesVersion ?? 0;
    const idsLen = sessionMessages?.messageIdsOldestFirst?.length ?? 0;
    const historyStartLoaded = isHistoryStartLoaded(seg);
    keyParts.push(`${state.sessions[seg.sessionId]?.serverId ?? state.sessionLocalStateScope?.serverId ?? ''}:${seg.sessionId}:${seg.cutoffSeqInclusive ?? 'full'}:${version}:${idsLen}:${historyStartLoaded}:${sessionMessages?.isLoaded === true}:${rollbackRangesBySegment[index]!.map(range => `${range.startSeqInclusive}-${range.endSeqInclusive}`).join()}`);
  }
  const visualCopiesKey = visualCopies.length === 0 ? '[]' : JSON.stringify(visualCopies);
  const key = `${keyParts.join('|')}|${visualCopiesKey}`;

  const mode = options?.textUpdates === false ? 'structure' : 'live';
  const existing = cacheByChildSessionId.get(childSessionId)?.[mode];
  if (existing && existing.key === key && reducers.length === existing.reducers.length
    && reducers.every((reducer, index) => reducer
      ? existing.reducers[index]?.has(reducer) === true : existing.reducers[index] === null)) {
    return existing.snapshot;
  }

  const segmentDrafts: Array<{
    sessionId: string;
    isReadOnlyContext: boolean;
    cutoffSeqInclusive: number | null;
    messageIdsOldestFirst: string[];
    allMessagesById: Readonly<Record<string, Message>>;
  }> = [];

  for (const seg of segmentsRaw) {
    const sessionMessages = state.sessionMessages[seg.sessionId];
    const idsOldestFirst = sessionMessages?.messageIdsOldestFirst ?? [];
    const messagesById = sessionMessages?.messagesById ?? {};
    const messagesMap = sessionMessages?.messagesMap ?? {};
    const allMessagesById = messagesById === messagesMap ? messagesById : { ...messagesMap, ...messagesById };

    const filteredIds =
      seg.cutoffSeqInclusive == null
        ? idsOldestFirst.slice()
        : filterIdsByCutoffSeqInclusive({
            messageIdsOldestFirst: idsOldestFirst,
            messagesById: allMessagesById,
            cutoffSeqInclusive: seg.cutoffSeqInclusive,
          });

    segmentDrafts.push({
      sessionId: seg.sessionId,
      isReadOnlyContext: seg.isReadOnlyContext,
      cutoffSeqInclusive: seg.cutoffSeqInclusive,
      messageIdsOldestFirst: filteredIds,
      allMessagesById,
    });
  }

  // Cached ancestry is not adjacent to a child window whose start has not been reached.
  // Keep the lineage for paging, but project only the reachable suffix. Do this before
  // deduplication so hidden native-fork copies cannot claim a visible child's message id.
  let firstVisibleSegmentIndex = segmentDrafts.length - 1;
  while (firstVisibleSegmentIndex > 0) {
    const segment = segmentDrafts[firstVisibleSegmentIndex]!;
    if (!isHistoryStartLoaded(segment)) break;
    firstVisibleSegmentIndex -= 1;
  }
  for (let index = 0; index < firstVisibleSegmentIndex; index += 1) {
    segmentDrafts[index]!.messageIdsOldestFirst = [];
  }

  // Imported visual rows live in the child's transcript. Prefer them over the
  // ancestor's original provider-native row so reads never depend on its grant.
  const importedOrigins = new Map<string, { id: string; message: Message; storageSessionId: string }>();
  const importedOriginSessionKeys = new Set<string>();
  for (const segment of segmentDrafts) {
    const ids = segment.messageIdsOldestFirst;
    const byId = segment.allMessagesById;
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i]!;
      const message = byId[id];
      const origin = parseForkVisualOrigin(message);
      if (origin && message) {
        const sourceKey = message.kind === 'tool-call' && message.tool.id
          ? `tool:${message.tool.sourceToolId ?? message.tool.id}`
          : origin.sourceMessageId;
        importedOrigins.set(
          buildForkOriginKey(origin.serverId, origin.sessionId, sourceKey),
          { id, message, storageSessionId: segment.sessionId },
        );
        importedOriginSessionKeys.add(`${origin.serverId}\0${origin.sessionId}`);
      }
    }
  }
  const importedStorageOrigins = new Map<string, string>();
  if (importedOrigins.size > 0) {
    const placedImportedOrigins = new Set<string>();
    const defaultServerId = state.sessionLocalStateScope?.serverId ?? null;
    for (const segment of segmentDrafts) {
      const segmentServerId = state.sessions[segment.sessionId]?.serverId ?? defaultServerId;
      const segmentMayMatchImported = importedOriginSessionKeys.has(`${segmentServerId ?? ''}\0${segment.sessionId}`);
      const ids = segment.messageIdsOldestFirst;
      const byId = segment.allMessagesById;
      let replacementMessages: Record<string, Message> | null = null;

      if (!segment.isReadOnlyContext) {
        const inherited: Array<{ id: string; serverId: string; sessionId: string; sourceSeq: number }> = [];
        const own: string[] = [];
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i]!;
          const message = byId[id];
          const origin = parseForkVisualOrigin(message);
          if (!origin && !segmentMayMatchImported) {
            own.push(id);
            continue;
          }
          const sourceKey = message?.kind === 'tool-call' && message.tool.id
            ? `tool:${message.tool.sourceToolId ?? message.tool.id}`
            : origin ? origin.sourceMessageId : (message?.realID ?? id);
          const originKey = buildForkOriginKey(
            origin ? origin.serverId : segmentServerId,
            origin ? origin.sessionId : segment.sessionId,
            sourceKey,
          );
          const imported = importedOrigins.get(originKey);
          if (!imported) {
            own.push(id);
            continue;
          }
          if (placedImportedOrigins.has(originKey)) continue;
          placedImportedOrigins.add(originKey);
          const placedOrigin = origin ?? parseForkVisualOrigin(imported.message);
          if (placedOrigin) {
            inherited.push({
              id: imported.id,
              serverId: placedOrigin.serverId,
              sessionId: placedOrigin.sessionId,
              sourceSeq: placedOrigin.sourceSeq,
            });
          } else {
            own.push(imported.id);
          }
          if (byId[imported.id] !== imported.message) {
            replacementMessages ??= { ...byId };
            replacementMessages[imported.id] = imported.message;
          }
          importedStorageOrigins.set(imported.id, imported.storageSessionId);
        }
        if (replacementMessages) segment.allMessagesById = replacementMessages;
        if (inherited.length > 1) {
          inherited.sort((a, b) =>
            a.serverId === b.serverId && a.sessionId === b.sessionId ? a.sourceSeq - b.sourceSeq : 0,
          );
        }
        if (inherited.length > 0) {
          const merged = new Array<string>(inherited.length + own.length);
          for (let i = 0; i < inherited.length; i += 1) merged[i] = inherited[i]!.id;
          for (let i = 0; i < own.length; i += 1) merged[inherited.length + i] = own[i]!;
          segment.messageIdsOldestFirst = merged;
        } else {
          segment.messageIdsOldestFirst = own;
        }
      } else {
        const projectedIds: string[] = [];
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i]!;
          const message = byId[id];
          const origin = parseForkVisualOrigin(message);
          if (!origin && !segmentMayMatchImported) {
            projectedIds.push(id);
            continue;
          }
          const sourceKey = message?.kind === 'tool-call' && message.tool.id
            ? `tool:${message.tool.sourceToolId ?? message.tool.id}`
            : origin ? origin.sourceMessageId : (message?.realID ?? id);
          const originKey = buildForkOriginKey(
            origin ? origin.serverId : segmentServerId,
            origin ? origin.sessionId : segment.sessionId,
            sourceKey,
          );
          const imported = importedOrigins.get(originKey);
          if (!imported) {
            projectedIds.push(id);
            continue;
          }
          if (placedImportedOrigins.has(originKey)) continue;
          placedImportedOrigins.add(originKey);
          projectedIds.push(imported.id);
          if (byId[imported.id] !== imported.message) {
            replacementMessages ??= { ...byId };
            replacementMessages[imported.id] = imported.message;
          }
          importedStorageOrigins.set(imported.id, imported.storageSessionId);
        }
        if (replacementMessages) segment.allMessagesById = replacementMessages;
        segment.messageIdsOldestFirst = projectedIds;
      }
    }
  }

  // De-duplicate message ids across visible segments by preferring the earliest (ancestor) segment.
  // This matters for provider-native forks where the provider may reuse message ids across forked sessions,
  // which would otherwise render duplicate rows in the forked transcript view.
  const seenAcrossSegments = new Set<string>();
  for (const seg of segmentDrafts) {
    const nextIds: string[] = [];
    for (const id of seg.messageIdsOldestFirst) {
      if (seenAcrossSegments.has(id)) continue;
      nextIds.push(id);
      seenAcrossSegments.add(id);
    }
    seg.messageIdsOldestFirst = nextIds;
  }

  const segments: ForkedTranscriptSegment[] = [];
  const combinedMessageIdsOldestFirst: string[] = [];
  const combinedMessagesById: Record<string, Message> = {};
  const messageOriginById: Record<string, { sessionId: string; isReadOnlyContext: boolean }> = {};
  const hasImportedOrigins = importedOrigins.size > 0;

  for (const [index, seg] of segmentDrafts.entries()) {
    const rollbackRanges = rollbackRangesBySegment[index]!;
    segments.push({
      sessionId: seg.sessionId,
      isReadOnlyContext: seg.isReadOnlyContext,
      cutoffSeqInclusive: seg.cutoffSeqInclusive,
      isHistoryStartLoaded: isHistoryStartLoaded(seg),
      messageIdsOldestFirst: seg.messageIdsOldestFirst,
      ...(rollbackRanges.length > 0 ? { rollbackRanges } : {}),
    });

    for (const id of seg.messageIdsOldestFirst) {
      const message = seg.allMessagesById[id];
      if (!message) continue;
      combinedMessageIdsOldestFirst.push(id);
      combinedMessagesById[id] = message;
      const importedSessionId = importedStorageOrigins.get(id);
      messageOriginById[id] = {
        sessionId: importedSessionId ?? seg.sessionId,
        isReadOnlyContext: seg.isReadOnlyContext || (hasImportedOrigins && importedSessionId !== undefined),
      };
    }
  }

  const isLoaded = state.sessionMessages[childSessionId]?.isLoaded ?? false;

  const snapshot: ForkedTranscriptSnapshot = {
    segments,
    combinedMessageIdsOldestFirst,
    combinedMessagesById,
    messageOriginById,
    isLoaded,
    visualSessionId: childSessionId,
    visualCopies,
  };

  cacheByChildSessionId.set(childSessionId, { ...cacheByChildSessionId.get(childSessionId), childSessionId, [mode]: {
    key, snapshot, reducers: reducers.map(reducer => reducer ? new WeakSet([reducer]) : null),
  } });
  return snapshot;
}
