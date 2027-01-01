import {
  readConversationTurnOriginV1FromMessageMeta,
  type ConversationTurnOriginV1,
} from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';

import type { Message } from "@happier-dev/session-core/messages";
import { prepareTranscriptMessageBody } from '@/components/sessions/transcript/messageDisplayText';
import { compareVoiceTranscriptOrder } from '@/voice/transcript/voiceTranscriptOrder';
import type { TranscriptOlderPageLoadResult } from "@happier-dev/session-core/messages";
import type { LayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
  registerSessionRealtimeTranscriptConsumer,
  registerSessionTranscriptRetentionConsumer,
} from '@/sync/runtime/sessionRealtimeTranscriptConsumers';

export type VoiceHistoryProviderSource = NonNullable<ConversationTurnOriginV1['source']>;

export type VoiceHistoryRow = Readonly<{
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  providerLabel: string;
  source: VoiceHistoryProviderSource | null;
}>;

export type VoiceHistorySnapshot = Readonly<{
  sessionId: string | null;
  rows: readonly VoiceHistoryRow[];
  loadedRowCount: number;
  hasMore: boolean | null;
}>;

export type VoiceHistoryReadState = 'idle' | 'loading' | 'ready' | 'error' | 'superseded';

export const VOICE_HISTORY_LOADING_CODE = 'voice_history_loading';
export const VOICE_HISTORY_LOAD_FAILED_CODE = 'voice_history_load_failed';
export const VOICE_HISTORY_SESSION_READ_CONCURRENCY = 4;

export class VoiceHistoryLoadError extends Error {
  readonly code = VOICE_HISTORY_LOAD_FAILED_CODE;
}

export function isVoiceHistoryLoadFailedError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && error.code === VOICE_HISTORY_LOAD_FAILED_CODE;
}

/** The read owner still supplies the pending/failed state through its subscription. */
export function isVoiceHistoryReadStateError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error.code === VOICE_HISTORY_LOADING_CODE || error.code === VOICE_HISTORY_LOAD_FAILED_CODE);
}

export type VoiceHistoryExportArtifact = Readonly<{
  fileName: string;
  mimeType: 'application/json';
  /**
   * The serialized JSON document, produced lazily in order.
   *
   * Export is "all of it": there is no page, row or byte ceiling, so the whole
   * document can be larger than anything worth holding twice. Native targets
   * stream these chunks into an appending file. The standard web download API
   * still requires one concrete parts sequence and one whole `Blob`; that
   * unavoidable materialization remains isolated at the web platform target
   * rather than adding a cap or a joined whole-document string here.
   */
  chunks: () => Iterable<string>;
  rowCount: number;
  range: 'loaded' | 'all';
}>;

export class VoiceHistoryOperationSupersededError extends Error {
  readonly code = 'voice_history_operation_superseded';

  constructor() {
    super('Voice History operation was superseded by a newer operation');
    this.name = 'VoiceHistoryOperationSupersededError';
  }
}

export function isVoiceHistoryOperationSupersededError(error: unknown): boolean {
  return error instanceof VoiceHistoryOperationSupersededError
    || (
      typeof error === 'object'
      && error !== null
      && 'code' in error
      && error.code === 'voice_history_operation_superseded'
    );
}

export type VoiceHistoryPageResult = TranscriptOlderPageLoadResult;

export type VoiceHistoryCapturedScope = Readonly<{
  key: string;
  release?: () => void;
}>;

export type VoiceHistoryConsumerDeps<
  TScope extends VoiceHistoryCapturedScope = VoiceHistoryCapturedScope,
> = Readonly<{
  readScopeKey(): string | null;
  captureScope(): Promise<TScope | null>;
  discoverHistorySession(scope: TScope): Promise<string | readonly string[] | VoiceHistoryDiscoveryPage | null>;
  refreshSessionMessages(sessionId: string, scope: TScope): Promise<void>;
  loadOlderMessages(sessionId: string, scope: TScope): Promise<VoiceHistoryPageResult>;
  readMessages(sessionId: string): readonly Message[];
  readOwnerAccountId?(sessionId: string): string | undefined;
  /**
   * Per-session message revision, from the canonical message owner.
   *
   * The projection cannot be keyed on the identity of what `readMessages`
   * returns: the canonical reader materializes a fresh array on every call
   * (`readStoredSessionMessages`), so an identity key invalidated the memo on
   * every read and re-projected the whole loaded slice for each keystroke.
   */
  readMessagesRevision(sessionId: string): string | number;
  /** Changes when provider labels/projections can change without new messages. */
  readProjectionRevision?(): string | number;
  /**
   * Notifies when a source behind {@link getVoiceHistoryRevision} may have
   * changed — the message store, the provider registry, or the active scope.
   * The consumer republishes it as its own revision, so an open History
   * observes live writes instead of showing whatever the last read returned.
   */
  subscribeHistorySources(listener: () => void, sessionId: string | null): () => void;
  resolveProviderLabel(source: VoiceHistoryProviderSource | null): string;
  /**
   * Retires the local half of the deletion the admitted Session Action just
   * performed, by the same exact address: the same Session id can be cached from
   * another Home, whose carrier this clear never touched.
   */
  retireLocalSession(sessionId: string, scope: TScope): void;
  runCarrierOperation<T>(operation: () => Promise<T>): Promise<T>;
  now(): Date;
}>;

export type VoiceHistoryDiscoveryPage = Readonly<{
  sessionIds: readonly string[];
  coverageComplete: boolean;
  next: (() => Promise<VoiceHistoryDiscoveryPage>) | null;
}>;

function isVoiceHistoryDiscoveryPage(result: string | readonly string[] | VoiceHistoryDiscoveryPage | null): result is VoiceHistoryDiscoveryPage {
  return typeof result === 'object' && result !== null && 'sessionIds' in result;
}

type VoiceHistoryRowSearchCacheEntry = Readonly<{
  textLower: string;
  providerLower: string;
}>;

const voiceHistoryRowSearchCache = new WeakMap<
  readonly VoiceHistoryRow[],
  readonly VoiceHistoryRowSearchCacheEntry[]
>();

function readVoiceHistorySearchIndex(
  rows: readonly VoiceHistoryRow[],
): readonly VoiceHistoryRowSearchCacheEntry[] {
  let index = voiceHistoryRowSearchCache.get(rows);
  if (!index) {
    index = rows.map((row) => ({
      textLower: row.text.toLocaleLowerCase(),
      providerLower: row.providerLabel.toLocaleLowerCase(),
    }));
    voiceHistoryRowSearchCache.set(rows, index);
  }
  return index;
}

export function projectVoiceHistoryRows(
  messages: readonly Message[],
  resolveProviderLabel: VoiceHistoryConsumerDeps['resolveProviderLabel'],
  query = '',
  readOwnerAccountId: (message: Message) => string | undefined = () => undefined,
): readonly VoiceHistoryRow[] {
  let ordered = messages;
  for (let i = 1; i < messages.length; i += 1) {
    if (compareVoiceTranscriptOrder(messages[i - 1]!, messages[i]!) > 0) {
      ordered = [...messages].sort(compareVoiceTranscriptOrder);
      break;
    }
  }
  const rows: VoiceHistoryRow[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const message = ordered[i]!;
    if (message.kind !== 'user-text' && message.kind !== 'agent-text') continue;
    if (message.kind === 'agent-text' && message.isThinking === true) continue;
    const origin = readConversationTurnOriginV1FromMessageMeta(message.meta);
    // Membership is decided by the conversation owner, not by a message's
    // transport provenance. Executable Voice uses ordinary Agent turns.
    const source = origin?.source ?? null;
    const text = prepareTranscriptMessageBody(message, { ownerAccountId: readOwnerAccountId(message) }).text;
    if (text === null) continue;
    rows.push({
      id: message.id,
      role: message.kind === 'user-text' ? 'user' : 'assistant',
      text,
      createdAt: message.createdAt,
      providerLabel: resolveProviderLabel(source),
      source,
    });
  }
  return filterVoiceHistoryRows(Object.freeze(rows), query);
}

function filterVoiceHistoryRows(
  rows: readonly VoiceHistoryRow[],
  query: string,
): readonly VoiceHistoryRow[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return rows;
  const searchIndex = readVoiceHistorySearchIndex(rows);
  const filtered: VoiceHistoryRow[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const entry = searchIndex[i]!;
    if (entry.textLower.includes(normalizedQuery) || entry.providerLower.includes(normalizedQuery)) {
      filtered.push(rows[i]!);
    }
  }
  return Object.freeze(filtered);
}

function buildExportFileName(now: Date): string {
  return `happier-voice-history-${now.toISOString().replace(/[:.]/gu, '-')}.json`;
}

function* serializeVoiceHistoryExport(input: Readonly<{
  exportedAt: string;
  range: 'loaded' | 'all';
  rows: readonly VoiceHistoryRow[];
}>): Generator<string> {
  yield (
    `{\n  "version": 1,\n  "exportedAt": ${JSON.stringify(input.exportedAt)},`
    + `\n  "range": ${JSON.stringify(input.range)},\n  "entries": [`
  );
  let index = 0;
  for (const row of input.rows) {
    const entry = JSON.stringify({
      id: row.id,
      role: row.role,
      text: row.text,
      createdAt: row.createdAt,
      provider: row.providerLabel,
      source: row.source,
    }, null, 2).replace(/^/gmu, '    ');
    yield `${index === 0 ? '' : ','}\n${entry}`;
    index += 1;
  }
  yield '\n  ]\n}';
}

export type VoiceHistoryConsumer = Readonly<{
  open(query?: string): Promise<VoiceHistorySnapshot>;
  /** Start discovery on first use; search filters loaded rows while the read progresses. */
  search(query?: string, refresh?: boolean): Promise<VoiceHistorySnapshot>;
  getReadState(): VoiceHistoryReadState;
  read(query?: string): VoiceHistorySnapshot;
  loadOlder(query?: string): Promise<VoiceHistorySnapshot>;
  exportHistory(input: Readonly<{ range: 'loaded' | 'all'; query?: string }>): Promise<VoiceHistoryExportArtifact>;
  clear(deleteSession: (sessionId: string) => Promise<void>): Promise<Readonly<{ cleared: boolean }>>;
  /**
   * External-store pair for the rendered History snapshot and read lifecycle.
   * `getRevision` changes when `read()` or `getReadState()` could answer differently — the
   * bound session, its message revision, provider projections, the pagination
   * ceiling, or the active scope — so an open screen re-reads on a live write
   * and ignores every unrelated one. Concealed subscribers keep their mounted transcript hold.
   */
  subscribe(listener: () => void, presentation?: LayoutPresentationSignal): () => void;
  getRevision(): string;
}>;

export function createVoiceHistoryConsumer<
  TScope extends VoiceHistoryCapturedScope,
>(deps: VoiceHistoryConsumerDeps<TScope>): VoiceHistoryConsumer {
  let sessionId: string | null = null;
  let sessionIds: readonly string[] = [];
  const pagesBySession = new Map<string, boolean | null>();
  let nextDiscoveryPage: VoiceHistoryDiscoveryPage['next'] = null;
  let scopeKey: string | null = null;
  let capturedScope: TScope | null = null;
  let hasMore: boolean | null = null;
  let operationEpoch = 0;
  let readState: VoiceHistoryReadState = 'idle';
  let pendingOpen: Promise<VoiceHistorySnapshot> | null = null;
  let deferredProjectionEpoch: number | null = null;
  let projectedSessionId: string | null = null;
  let projectedMessagesRevision: string | number | null = null;
  let projectedRevision: string | number | null = null;
  let projectedRows: readonly VoiceHistoryRow[] = Object.freeze([]);
  const listeners = new Map<() => void, LayoutPresentationSignal | undefined>();
  let sourceDemandPresented = false;
  let unsubscribeSources: (() => void) | undefined;

  /*
   * Emitted only from an operation's own continuation, never from `read()`.
   * `read()` runs inside the screen's render (it is the external-store read),
   * and its scope check can retire a stale binding; notifying from there would
   * publish a store change while React is rendering.
   */
  const emit = (): void => {
    for (const listener of [...listeners.keys()]) listener();
  };

  const hasPresentedListener = (): boolean => [...listeners.values()].some(presentation => presentation?.get() ?? true);

  const updateSourceDemand = (): void => {
    const releasePrevious = unsubscribeSources;
    sourceDemandPresented = hasPresentedListener();
    const subscriptions: (() => void)[] = [];
    if (sourceDemandPresented) {
      const notify = () => emit();
      for (const id of sessionIds.length ? sessionIds : [null]) {
        subscriptions.push(deps.subscribeHistorySources(notify, id));
        if (id) subscriptions.push(registerSessionRealtimeTranscriptConsumer(id));
      }
    } else if (listeners.size > 0) {
      for (const id of sessionIds) subscriptions.push(registerSessionTranscriptRetentionConsumer(id));
    }
    unsubscribeSources = subscriptions.length === 0 ? undefined : () => {
      for (const unsubscribe of subscriptions) unsubscribe();
    };
    // Transfer the retention hold before releasing the old routing registration.
    releasePrevious?.();
  };

  const refreshPresentationDemand = (): void => {
    if (sourceDemandPresented === hasPresentedListener()) return;
    updateSourceDemand();
    if (sourceDemandPresented) emit();
  };

  const resetProjection = (): void => {
    projectedSessionId = null;
    projectedMessagesRevision = null;
    projectedRevision = null;
    projectedRows = Object.freeze([]);
  };

  const publishProjection = (): void => {
    resetProjection();
    emit();
  };

  const resetBinding = () => {
    capturedScope?.release?.();
    sessionId = null;
    sessionIds = [];
    pagesBySession.clear();
    nextDiscoveryPage = null;
    scopeKey = null;
    capturedScope = null;
    hasMore = null;
    pendingOpen = null;
    readState = 'idle';
    updateSourceDemand();
    resetProjection();
  };

  const beginOperation = (): number => {
    operationEpoch += 1;
    // A newer operation owns its own current projection. It must not inherit
    // an interrupted full-history read's suppression.
    deferredProjectionEpoch = null;
    return operationEpoch;
  };

  const assertOperationCurrent = (epoch: number): void => {
    if (epoch !== operationEpoch) {
      throw new VoiceHistoryOperationSupersededError();
    }
  };

  const empty = (): VoiceHistorySnapshot => ({
    sessionId: null,
    rows: [],
    loadedRowCount: 0,
    hasMore: null,
  });

  const isScopeCurrent = (): boolean => {
    if (!scopeKey || deps.readScopeKey() !== scopeKey) {
      if (scopeKey || sessionId || hasMore !== null) {
        operationEpoch += 1;
        resetBinding();
      }
      return false;
    }
    return true;
  };

  const read = (query = ''): VoiceHistorySnapshot => {
    if (!isScopeCurrent() || (!sessionId && !nextDiscoveryPage)) return empty();
    const messagesRevision = JSON.stringify(sessionIds.map(id => [deps.readMessagesRevision(id), deps.readOwnerAccountId?.(id)]));
    const revision = deps.readProjectionRevision?.() ?? 0;
    const projectionIsDeferred = deferredProjectionEpoch !== null;
    if (
      projectedSessionId !== sessionId
      || (!projectionIsDeferred && (
        projectedMessagesRevision !== messagesRevision
        || projectedRevision !== revision
      ))
    ) {
      projectedSessionId = sessionId;
      projectedMessagesRevision = messagesRevision;
      projectedRevision = revision;
      const owners = new Map<Message, string>();
      const messages = sessionIds.flatMap(id => {
        const ownerAccountId = deps.readOwnerAccountId?.(id);
        const messages = deps.readMessages(id);
        if (ownerAccountId !== undefined) {
          for (const message of messages) {
            if (message.kind === 'user-text') owners.set(message, ownerAccountId);
          }
        }
        return messages;
      });
      projectedRows = projectVoiceHistoryRows(messages, deps.resolveProviderLabel, '', message => owners.get(message));
    }
    return {
      sessionId: sessionIds.length === 1 ? sessionId : null,
      rows: filterVoiceHistoryRows(projectedRows, query),
      loadedRowCount: projectedRows.length,
      hasMore,
    };
  };

  const discover = async (epoch: number, all = false) => {
    const nextScope = await deps.captureScope();
    if (!nextScope) {
      assertOperationCurrent(epoch);
      resetBinding();
      return { sessionId: null, discoveredSessionIds: [], coverageComplete: true };
    }
    let retained = false;
    try {
      const discovered = await deps.discoverHistorySession(nextScope);
      let next: VoiceHistoryDiscoveryPage['next'] = null;
      let coverageComplete = true;
      const discoveredIds: string[] = [];
      if (isVoiceHistoryDiscoveryPage(discovered)) {
        discoveredIds.push(...discovered.sessionIds);
        coverageComplete = discovered.coverageComplete;
        next = discovered.next;
        while (all && next) {
          assertOperationCurrent(epoch);
          if (deps.readScopeKey() !== nextScope.key) throw new VoiceHistoryOperationSupersededError();
          try {
            const page = await next();
            discoveredIds.push(...page.sessionIds);
            coverageComplete &&= page.coverageComplete;
            next = page.next;
          } catch (error) {
            if (isVoiceHistoryOperationSupersededError(error)) throw error;
            coverageComplete = false;
            break;
          }
        }
      } else {
        discoveredIds.push(...(typeof discovered === 'string' ? [discovered] : discovered ?? []));
      }
      const discoveredSessionIds = [...new Set(discoveredIds.map(id => id.trim()).filter(Boolean))];
      assertOperationCurrent(epoch);
      if (deps.readScopeKey() !== nextScope.key) {
        resetBinding();
        throw new VoiceHistoryOperationSupersededError();
      }
      const sameScope = scopeKey === nextScope.key;
      // Sync may have evicted a transcript and its cursor since our last read.
      if (!sameScope || (all && coverageComplete)) pagesBySession.clear();
      // A failed full read can still display turns this Home already loaded.
      // Full-history effects only proceed with complete, freshly discovered membership.
      sessionIds = all && !coverageComplete && sameScope
        ? [...new Set([...discoveredSessionIds, ...sessionIds])]
        : discoveredSessionIds;
      capturedScope?.release?.();
      scopeKey = nextScope.key;
      capturedScope = nextScope;
      retained = true;
      nextDiscoveryPage = next;
      sessionId = sessionIds[0] ?? null;
      const membership = new Set(sessionIds);
      for (const id of pagesBySession.keys()) {
        if (!membership.has(id)) pagesBySession.delete(id);
      }
      for (const id of sessionIds) {
        if (!pagesBySession.has(id)) pagesBySession.set(id, null);
      }
      hasMore = next ? true : [...pagesBySession.values()].some(value => value !== false) ? null : false;
      updateSourceDemand();
      emit();
      return { sessionId, discoveredSessionIds, coverageComplete };
    } finally {
      if (!retained) nextScope.release?.();
    }
  };

  const pageOnce = async (
    epoch: number,
    expectedSessionId: string,
    publish = true,
  ): Promise<VoiceHistoryPageResult | null> => {
    assertOperationCurrent(epoch);
    if (sessionId !== expectedSessionId || !capturedScope || !isScopeCurrent()) return null;
    const operationScope = capturedScope;
    const eligibleIds = sessionIds.filter(id => pagesBySession.get(id) !== false);
    const settled = await Promise.all(eligibleIds.map(async (id) => ({
      id,
      result: await deps.loadOlderMessages(id, operationScope),
    })));
    assertOperationCurrent(epoch);
    if (sessionId !== expectedSessionId) throw new VoiceHistoryOperationSupersededError();
    if (!isScopeCurrent()) return null;
    let loaded = 0;
    for (const { id, result } of settled) {
      if (result.status === 'retryable_error') {
        // The canonical pager ATTEMPTED the read and it FAILED, retaining rows and
        // the older cursor so the same read can be retried. Returning it as an
        // ordinary unchanged page made "Load older" look like a successful no-op
        // and silently truncated an all-history export. Nothing changed, so the
        // pagination ceiling and the projection are left exactly as they were.
        throw new Error('Voice History could not load an older page');
      }
      if (result.status === 'not_ready' || result.status === 'in_flight') return result;
      pagesBySession.set(id, result.hasMore);
      loaded += result.loaded;
    }
    hasMore = [...pagesBySession.values()].some(value => value !== false);
    // The canonical message owner may append into its existing array while
    // paging. This operation is the mutation boundary, so invalidate here
    // without imposing a second message-version owner on History.
    if (publish) publishProjection();
    return { loaded, hasMore, status: hasMore ? 'loaded' : 'no_more' };
  };

  const refreshMessages = async (epoch: number, ids = sessionIds): Promise<void> => {
    if (!capturedScope || ids.length === 0) return;
    const operationScope = capturedScope;
    await mapWithConcurrency(ids, VOICE_HISTORY_SESSION_READ_CONCURRENCY, async (id) => {
      assertOperationCurrent(epoch);
      await deps.refreshSessionMessages(id, operationScope);
      assertOperationCurrent(epoch);
    });
    assertOperationCurrent(epoch);
  };

  const prepareCompleteHistory = async (epoch: number): Promise<void> => {
    let expectedSessionId: string | null = null;
    let releaseRetention: readonly (() => void)[] = [];
    // Publish the accumulated readable turns once, even if a later page fails.
    deferredProjectionEpoch = epoch;
    try {
      const discovery = await discover(epoch, true);
      expectedSessionId = discovery.sessionId;
      // A bulk Action can run without a mounted screen while Sync sweeps idle transcripts.
      if (listeners.size === 0) {
        releaseRetention = sessionIds.map(id => registerSessionTranscriptRetentionConsumer(id));
      }
      await refreshMessages(epoch, discovery.discoveredSessionIds);
      if (!discovery.coverageComplete) throw new VoiceHistoryLoadError('Voice History failed to load');
      if (!expectedSessionId) return;
      while (true) {
        const page = await pageOnce(epoch, expectedSessionId, false);
        if (!page) throw new VoiceHistoryOperationSupersededError();
        if (page.status === 'not_ready' || page.status === 'in_flight') {
          throw new VoiceHistoryLoadError(`Voice History pagination is ${page.status}`);
        }
        if (page.status === 'no_more') break;
      }
    } catch (error) {
      assertOperationCurrent(epoch);
      if (isVoiceHistoryOperationSupersededError(error) || isVoiceHistoryLoadFailedError(error)) throw error;
      throw new VoiceHistoryLoadError(error instanceof Error ? error.message : 'Voice History failed to load');
    } finally {
      for (const release of releaseRetention) release();
      if (deferredProjectionEpoch === epoch) deferredProjectionEpoch = null;
      if (expectedSessionId && operationEpoch === epoch && sessionId === expectedSessionId && isScopeCurrent()) {
        readState = 'ready';
        publishProjection();
      }
    }
  };

  const load = async (query: string): Promise<VoiceHistorySnapshot> => {
    const epoch = beginOperation();
    pagesBySession.clear();
    const { sessionId: discoveredSessionId } = await discover(epoch);
    if (!capturedScope) return empty();
    await refreshMessages(epoch);
    assertOperationCurrent(epoch);
    if (sessionId !== discoveredSessionId) throw new VoiceHistoryOperationSupersededError();
    if (!isScopeCurrent()) return empty();
    resetProjection();
    return read(query);
  };

  const open = (query = ''): Promise<VoiceHistorySnapshot> => {
    const reading = load(query);
    const epoch = operationEpoch;
    pendingOpen = reading;
    readState = 'loading';
    emit();
    const settled = (state: VoiceHistoryReadState) => {
      if (pendingOpen === reading) pendingOpen = null;
      if (epoch !== operationEpoch) return;
      readState = state;
      emit();
    };
    void reading.then(() => settled('ready'), error => settled(
      isVoiceHistoryOperationSupersededError(error) ? 'superseded' : 'error',
    ));
    return reading;
  };

  return Object.freeze({
    subscribe(listener: () => void, presentation?: LayoutPresentationSignal) {
      listeners.set(listener, presentation);
      const unsubscribePresentation = presentation?.subscribe(refreshPresentationDemand);
      if (listeners.size === 1) updateSourceDemand();
      else refreshPresentationDemand();
      return () => {
        unsubscribePresentation?.();
        listeners.delete(listener);
        if (listeners.size === 0) {
          if (capturedScope) {
            operationEpoch += 1;
            resetBinding();
          } else {
            updateSourceDemand();
          }
        } else {
          refreshPresentationDemand();
        }
      };
    },
    getRevision() {
      return [
        deps.readScopeKey() ?? '',
        sessionId ?? '',
        ...sessionIds.map(id => `${id}:${deps.readMessagesRevision(id)}:${deps.readOwnerAccountId?.(id) ?? ''}`),
        deps.readProjectionRevision?.() ?? 0,
        hasMore === null ? '' : String(hasMore),
        readState,
      ].join('\u0001');
    },
    open,
    getReadState() {
      return scopeKey && deps.readScopeKey() !== scopeKey ? 'superseded' : readState;
    },
    async search(query = '', refresh = false) {
      if (refresh) return await open(query);
      const current = isScopeCurrent();
      // Search answers from the current projection. The read publishes its own
      // pending/failure state; only an explicit refresh retries a failed read.
      if (!current && !pendingOpen && readState === 'idle') void open(query);
      return read(query);
    },
    read,
    async loadOlder(query = '') {
      if (pendingOpen) {
        const readEpoch = operationEpoch;
        await pendingOpen;
        assertOperationCurrent(readEpoch);
      }
      const epoch = beginOperation();
      if (isScopeCurrent() && nextDiscoveryPage) {
        const page = await nextDiscoveryPage();
        assertOperationCurrent(epoch);
        if (!isScopeCurrent()) return empty();
        const newIds = page.sessionIds.filter(id => !pagesBySession.has(id));
        await refreshMessages(epoch, newIds);
        if (!isScopeCurrent()) return empty();
        nextDiscoveryPage = page.next;
        sessionIds = [...sessionIds, ...newIds];
        sessionId = sessionIds[0] ?? null;
        for (const id of newIds) pagesBySession.set(id, null);
        hasMore = Boolean(nextDiscoveryPage) || [...pagesBySession.values()].some(value => value !== false);
        updateSourceDemand();
        publishProjection();
        return read(query);
      }
      const expectedSessionId = sessionId;
      if (!expectedSessionId || !isScopeCurrent()) return read(query);
      await pageOnce(epoch, expectedSessionId);
      assertOperationCurrent(epoch);
      return read(query);
    },
    async exportHistory(input) {
      if (pendingOpen) {
        const readEpoch = operationEpoch;
        await pendingOpen;
        assertOperationCurrent(readEpoch);
      }
      const epoch = beginOperation();
      if (input.range === 'all') await prepareCompleteHistory(epoch);
      assertOperationCurrent(epoch);
      // Exactly one projection, after the last page. Reading per page re-sorted
      // and re-labelled the whole accumulated history for every page fetched.
      const rows = read(input.query).rows;
      const now = deps.now();
      return {
        fileName: buildExportFileName(now),
        mimeType: 'application/json',
        chunks: () => serializeVoiceHistoryExport({
          exportedAt: now.toISOString(),
          range: input.range,
          rows,
        }),
        rowCount: rows.length,
        range: input.range,
      };
    },
    async clear(deleteSession) {
      const epoch = beginOperation();
      pendingOpen = null;
      readState = 'ready';
      emit();
      const result = await deps.runCarrierOperation(async () => {
        await prepareCompleteHistory(epoch);
        assertOperationCurrent(epoch);
        if (!sessionId || !capturedScope || !isScopeCurrent()) return { cleared: false };
        const deletingScope = capturedScope;
        for (const deletingSessionId of [...sessionIds]) {
          // Session deletion owns active→Stop→delete and already-absent success.
          // A typed refusal escapes unchanged and leaves this carrier retryable.
          await deleteSession(deletingSessionId);
          const isExactDeletedBindingCurrent = () => (
            sessionIds.includes(deletingSessionId)
            && scopeKey === deletingScope.key
            && capturedScope?.key === deletingScope.key
            && deps.readScopeKey() === deletingScope.key
          );
          const retireExactDeletedBinding = (): boolean => {
            if (!isExactDeletedBindingCurrent()) return false;
            try {
              deps.retireLocalSession(deletingSessionId, deletingScope);
            } finally {
              if (isExactDeletedBindingCurrent()) {
                sessionIds = sessionIds.filter(id => id !== deletingSessionId);
                pagesBySession.delete(deletingSessionId);
                sessionId = sessionIds[0] ?? null;
                if (!sessionId) resetBinding();
                else { resetProjection(); updateSourceDemand(); }
              }
              emit();
            }
            return true;
          };

          if (epoch !== operationEpoch) {
            retireExactDeletedBinding();
            assertOperationCurrent(epoch);
          }
          if (deps.readScopeKey() !== deletingScope.key) {
            resetBinding();
            return { cleared: true };
          }
          // The server-side carrier is already gone. Never retain authority to
          // page, export, or delete that exact id if local cache cleanup fails.
          retireExactDeletedBinding();
        }
        return { cleared: true };
      });
      if (epoch === operationEpoch) {
        readState = 'ready';
        emit();
      }
      return result;
    },
  });
}
