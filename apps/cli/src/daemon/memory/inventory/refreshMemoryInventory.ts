import { createHash } from 'node:crypto';

import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';

import type { MemorySettingsV1, SessionOwnerMetadataV1 } from '@happier-dev/protocol';

import { AccountKvJsonTransportError } from '@/api/client/accountKvJsonTransport';
import type { RawSessionListRow } from '@/session/transport/http/sessionsHttp';
import type { StoredCredentials } from '@/persistence';
import { openSessionForRead, readSessionOwnerLocality, readSessionOwnerMetadataWithHistory, resolveSessionStoredContentEncryptionMode, tryDecryptSessionOwnerMetadata, tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionRollbackRangesV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

import { selectSessionsForBackfill } from './selectSessionsForBackfill';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function updateLocalityHashField(hash: ReturnType<typeof createHash>, value: unknown): void {
  if (value === undefined) {
    hash.update('u\0');
    return;
  }
  if (value === null) {
    hash.update('n\0');
    return;
  }
  if (typeof value === 'string') {
    hash.update('s:');
    hash.update(String(value.length));
    hash.update(':');
    hash.update(value);
    hash.update('\0');
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    hash.update(typeof value === 'number' ? 'd:' : 'b:');
    hash.update(String(value));
    hash.update('\0');
    return;
  }
  hash.update('o:');
  hash.update(String(value));
  hash.update('\0');
}

type MemoryLocalityInput = Readonly<{
  session: RawSessionListRow;
  machineId: string;
  credentials: StoredCredentials;
  accountEncryptionMode: 'plain' | 'e2ee';
}>;

function isLocalOwner(owner: SessionOwnerMetadataV1 | null, machineId: string): boolean {
  return owner?.workspace?.machineId === machineId;
}

/** Locality comes from the canonical opened owner metadata, including E2EE. */
export function isMemorySessionOnMachine(params: MemoryLocalityInput): boolean {
  return readCurrentMemorySessionLocality(params) === true;
}

function readCurrentMemorySessionLocality(params: MemoryLocalityInput): boolean | null {
  const input = {
    credentials: params.credentials, accountEncryptionMode: params.accountEncryptionMode, rawSession: params.session,
  };
  // Machine locality is owner-private; the shared presentation envelope is unrelated.
  if (params.session.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
    const owner = tryDecryptSessionOwnerMetadata(input);
    return owner ? isLocalOwner(owner, params.machineId) : null;
  }
  const metadata = tryDecryptSessionOwnerMetadataView(input);
  const locality = readSessionOwnerLocality({ metadata, rawSession: params.session });
  return locality ? locality.machineId === params.machineId : null;
}

export async function readMemorySessionLocality(params: MemoryLocalityInput): Promise<boolean | null> {
  return (await readMemorySessionOwnerFacts(params))?.local ?? null;
}

export async function readMemorySessionOwnerFacts(params: MemoryLocalityInput) {
  if (readSessionAccessProjectionRoleV1(params.session) !== 'owner') return { local: false } as const;
  try {
    if (params.session.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
      const owner = await readSessionOwnerMetadataWithHistory({ credentials: params.credentials,
        accountEncryptionMode: params.accountEncryptionMode, rawSession: params.session });
      if (!owner) return null;
      if (!isLocalOwner(owner, params.machineId)) return { local: false } as const;
      const rollbackRanges = owner.history?.sessionRollbackRangesV1?.ranges ?? [];
      try {
        const mode = resolveSessionStoredContentEncryptionMode(params.session, false, {
          credentials: params.credentials,
          openedSealedOwnerMetadata: params.session.ownerMetadata?.t === 'encrypted' ? owner : undefined,
        });
        return { local: true, mode, rollbackRanges } as const;
      } catch (error) {
        if (error instanceof AccountModeDowngradeUnverifiedError) return { local: true, mode: null, rollbackRanges } as const;
        throw error;
      }
    }
    const { ownerMetadata: metadata, crypto } = await openSessionForRead({ credentials: params.credentials,
      accountEncryptionMode: params.accountEncryptionMode, rawSession: params.session });
    const machineId = readSessionOwnerLocality({ metadata, rawSession: params.session })?.machineId;
    if (machineId == null && metadata === null) return null;
    return machineId === params.machineId
      ? { local: true, mode: crypto?.mode ?? null, rollbackRanges: readSessionRollbackRangesV1FromMetadata(metadata)?.ranges ?? [] } as const
      : { local: false } as const;
  } catch (error) {
    // Keep locality undecided while the Home cannot supply retained history.
    if (error instanceof AccountKvJsonTransportError && error.code === 'account_kv_unavailable') return null;
    throw error;
  }
}

export function createMemorySessionLocalityReader(params: Readonly<{
  machineId: string;
  credentials: StoredCredentials;
  readRetainedLocality?: (session: RawSessionListRow, mode: 'plain' | 'e2ee', signal?: AbortSignal) => Promise<boolean | null>;
}>) {
  // Every caller obtains a freshly authorized row and current Account mode.
  // Retain only the inputs and boolean locality, never opened owner metadata.
  const ownerLocality = new Map<string, Readonly<{ key: string; local: boolean }>>();
  let materialType = params.credentials.encryption?.type;
  const readKey = () => {
    const { encryption } = params.credentials;
    if (encryption?.type === 'legacy') return encryption.secret;
    return encryption?.type === 'dataKey' ? encryption.machineKey : undefined;
  };
  let materialBytes = readKey()?.slice();
  /** Drops decisions made under other Account material, then names this row's inputs (null: never retained). */
  const readContentDigest = (session: RawSessionListRow, accountEncryptionMode: 'plain' | 'e2ee'): string | null => {
    const key = readKey();
    if (materialType !== params.credentials.encryption?.type
      || materialBytes?.length !== key?.length
      || (key && !key.every((value, index) => materialBytes?.[index] === value))) {
      ownerLocality.clear();
      materialType = params.credentials.encryption?.type;
      materialBytes = key?.slice();
    }
    const envelope = session.ownerMetadata;
    const ciphertext = accountEncryptionMode === 'e2ee'
      && session.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
      && envelope?.t === 'encrypted' && typeof envelope.c === 'string'
      ? envelope.c : null;
    // Remember a digest of the inputs, not the inputs: owner ciphertext is kilobytes
    // per Session and this reader lives as long as the worker that pages every Session.
    // Stream fields straight into SHA-256 without copying kilobytes via JSON.stringify.
    let contentDigest: string | null = null;
    if (ciphertext !== null) {
      const hash = createHash('sha256');
      hash.update('1\0');
      hash.update(ciphertext);
      contentDigest = hash.digest('base64');
    } else if (accountEncryptionMode === 'e2ee' && (session.metadataLayoutVersion === undefined || session.metadataLayoutVersion === 0)) {
      const legacy = session as RawSessionListRow & Readonly<{ machineId?: unknown; host?: unknown; homeDir?: unknown }>;
      const hash = createHash('sha256');
      hash.update('0\0');
      updateLocalityHashField(hash, session.encryptionMode);
      updateLocalityHashField(hash, session.metadata);
      updateLocalityHashField(hash, session.dataEncryptionKey);
      updateLocalityHashField(hash, readSessionAccessProjectionRoleV1(session));
      updateLocalityHashField(hash, legacy.machineId);
      updateLocalityHashField(hash, legacy.host);
      updateLocalityHashField(hash, legacy.homeDir);
      contentDigest = hash.digest('base64');
    }
    return contentDigest;
  };
  return {
    isOnMachine: (session: RawSessionListRow, accountEncryptionMode: 'plain' | 'e2ee', signal?: AbortSignal) => {
      const contentDigest = readContentDigest(session, accountEncryptionMode);
      const retained = ownerLocality.get(session.id);
      if (contentDigest !== null && retained?.key === contentDigest) return retained.local;
      const remember = (local: boolean) => {
        if (contentDigest !== null) ownerLocality.set(session.id, { key: contentDigest, local });
        else ownerLocality.delete(session.id);
        return local;
      };
      const input = { ...params, session, accountEncryptionMode };
      const current = readCurrentMemorySessionLocality(input);
      if (current !== null) return remember(current);
      if (accountEncryptionMode === 'e2ee' && readSessionAccessProjectionRoleV1(session) === 'owner' && params.readRetainedLocality) {
        return params.readRetainedLocality(session, accountEncryptionMode, signal).then(local => local === null ? null : remember(local));
      }
      return remember(false);
    },
    forget: (sessionIds: readonly string[]) => { for (const id of sessionIds) ownerLocality.delete(id); },
    clear: () => { ownerLocality.clear(); },
  };
}

/**
 * The two Session inventories the daemon memory worker may page. `active` is
 * the ordinary `/v2/sessions` listing, which the server already excludes
 * archived rows from; `archived` is the separate archived listing.
 */
export type MemoryInventoryScope = 'active' | 'archived';

export type MemoryInventoryScopeCursorV1 = Readonly<{
  cursor: string | null;
  hasNext: boolean;
}>;

export type MemoryInventoryState = Readonly<Record<MemoryInventoryScope, MemoryInventoryScopeCursorV1>>;

export const INITIAL_MEMORY_INVENTORY_STATE: MemoryInventoryState = Object.freeze({
  active: Object.freeze({ cursor: null, hasNext: true }),
  archived: Object.freeze({ cursor: null, hasNext: true }),
});

export type MemoryInventoryPage = Readonly<{
  sessions: ReadonlyArray<RawSessionListRow>;
  nextCursor: string | null;
  hasNext: boolean;
}>;

export type MemoryInventoryPageFetcher = (args: Readonly<{
  scope: MemoryInventoryScope;
  cursor?: string;
  limit: number;
  signal?: AbortSignal;
}>) => Promise<MemoryInventoryPage>;

export type MemoryInventoryRefresh = Readonly<{
  /**
   * `snapshot` replaces the candidate set from the head page of every eligible
   * inventory (`new_only`); `append` extends it while paging (`last_30_days`,
   * `all_history`).
   */
  mode: 'snapshot' | 'append';
  sessionIds: readonly string[];
  allowInitialBackfillSessionIds: readonly string[];
  observedSeqBySessionId: ReadonlyMap<string, number | undefined>;
  state: MemoryInventoryState;
}>;

/**
 * The archived inventory is requested for indexing only under an explicit
 * opt-in. This is the single place that decides it, so no policy branch can
 * silently inventory archived Sessions.
 */
export function resolveMemoryInventoryScopes(
  includeArchivedSessions: boolean,
): readonly MemoryInventoryScope[] {
  return includeArchivedSessions ? ['active', 'archived'] : ['active'];
}

function readSessionId(row: RawSessionListRow): string {
  const raw = (row as { id?: unknown }).id;
  return typeof raw === 'string' ? raw.trim() : '';
}

function readObservedSeq(row: RawSessionListRow): number | undefined {
  const raw = (row as { seq?: unknown }).seq;
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
}

function readCreatedAtMs(row: RawSessionListRow): number {
  const raw = (row as { createdAt?: unknown }).createdAt;
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

function readMeaningfulActivityAtMs(row: RawSessionListRow): number {
  for (const raw of [
    (row as { meaningfulActivityAt?: unknown }).meaningfulActivityAt,
    (row as { updatedAt?: unknown }).updatedAt,
    (row as { activeAt?: unknown }).activeAt,
    (row as { createdAt?: unknown }).createdAt,
  ]) {
    const value = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isFinite(value) && value > 0) return Math.trunc(value);
  }
  return 0;
}

export type MemoryInventorySessionEligibility = Readonly<{
  sessionId: string;
  observedSeq: number | undefined;
  allowInitialBackfill: boolean;
}>;

/**
 * The one per-Session eligibility decision used by paged inventory and by an
 * explicit `ensureUpToDate(sessionId)` request. The explicit path must not turn
 * `new_only` into all-history or bypass archived opt-in.
 */
export function resolveMemoryInventorySessionEligibility(params: Readonly<{
  session: RawSessionListRow;
  backfillPolicy: MemorySettingsV1['backfillPolicy'];
  includeArchivedSessions: boolean;
  enabledAtMs: number;
  nowMs: number;
}>): MemoryInventorySessionEligibility | null {
  const sessionId = readSessionId(params.session);
  if (!sessionId) return null;
  const archivedAt = (params.session as { archivedAt?: unknown }).archivedAt;
  if (archivedAt !== null && archivedAt !== undefined && !params.includeArchivedSessions) {
    return null;
  }
  if (params.backfillPolicy === 'last_30_days') {
    const now = Number.isFinite(params.nowMs) ? Math.max(0, Math.trunc(params.nowMs)) : 0;
    const threshold = Math.max(0, now - THIRTY_DAYS_MS);
    const updatedAtMs = readMeaningfulActivityAtMs(params.session);
    if (updatedAtMs > 0 && updatedAtMs < threshold) {
      return null;
    }
  }
  const enabledAtMs = Math.max(0, Math.trunc(params.enabledAtMs));
  return {
    sessionId,
    observedSeq: readObservedSeq(params.session),
    allowInitialBackfill: params.backfillPolicy === 'new_only'
      && enabledAtMs > 0
      && readCreatedAtMs(params.session) >= enabledAtMs,
  };
}

/**
 * One eligibility and inventory pass shared by every backfill policy and by
 * `ensureUpToDate`. Callers own persistence of the returned cursor state and
 * the candidate set; they never decide which inventories to read.
 */
export async function refreshMemoryInventoryOnce(params: Readonly<{
  backfillPolicy: MemorySettingsV1['backfillPolicy'];
  includeArchivedSessions: boolean;
  enabledAtMs: number;
  pageLimit: number;
  nowMs: number;
  state: MemoryInventoryState;
  seenSessionIds: ReadonlySet<string>;
  fetchSessionsPage: MemoryInventoryPageFetcher;
  isSessionEligible?: (session: RawSessionListRow) => boolean | Promise<boolean>;
  signal?: AbortSignal;
}>): Promise<MemoryInventoryRefresh> {
  const scopes = resolveMemoryInventoryScopes(params.includeArchivedSessions);
  const limit = Math.max(1, Math.trunc(params.pageLimit));
  const isSnapshot = params.backfillPolicy === 'new_only';
  const enabledAtMs = Math.max(0, Math.trunc(params.enabledAtMs));

  const sessionIds: string[] = [];
  const allowInitialBackfillSessionIds: string[] = [];
  const observedSeqBySessionId = new Map<string, number | undefined>();
  const emitted = new Set<string>();
  const nextState: Record<MemoryInventoryScope, MemoryInventoryScopeCursorV1> = {
    active: params.state.active,
    archived: params.state.archived,
  };

  params.signal?.throwIfAborted();
  const scopeController = new AbortController();
  const onParentAbort = () => scopeController.abort(params.signal?.reason);
  if (params.signal) {
    if (params.signal.aborted) {
      scopeController.abort(params.signal.reason);
    } else {
      params.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  type ScopeRefreshResult = Readonly<{
    scope: MemoryInventoryScope;
    eligibilities: readonly MemoryInventorySessionEligibility[];
    nextCursorState: MemoryInventoryScopeCursorV1;
  }>;

  const fetchScope = async (scope: MemoryInventoryScope): Promise<ScopeRefreshResult> => {
    const scopeSignal = scopeController.signal;
    scopeSignal.throwIfAborted();
    const scopeState = params.state[scope];
    const eligibilities: MemoryInventorySessionEligibility[] = [];
    const collectEligible = async (rows: Iterable<RawSessionListRow>) => {
      for (const row of rows) {
        // Consume this revision's decision directly. The other scope may see a
        // different revision of the same Session while history is being read.
        const local = params.isSessionEligible?.(row) ?? true;
        if (!(typeof local === 'boolean' ? local : await local)) continue;
        const eligibility = resolveMemoryInventorySessionEligibility({
          session: row,
          backfillPolicy: params.backfillPolicy,
          includeArchivedSessions: params.includeArchivedSessions,
          enabledAtMs,
          nowMs: params.nowMs,
        });
        if (eligibility) eligibilities.push(eligibility);
      }
    };
    if (isSnapshot) {
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      for (;;) {
        const page = await params.fetchSessionsPage({
          scope,
          ...(cursor === undefined ? {} : { cursor }),
          limit,
          signal: scopeSignal,
        });
        scopeSignal.throwIfAborted();
        await collectEligible(page.sessions);
        // Only the end of the activity-ordered page proves the inventory has
        // crossed the enablement boundary.
        const finalOrderedRow = page.sessions.at(-1);
        const crossedEnablementBoundary = enabledAtMs > 0
          && finalOrderedRow !== undefined
          && readMeaningfulActivityAtMs(finalOrderedRow) < enabledAtMs;
        if (enabledAtMs <= 0 || crossedEnablementBoundary || !page.hasNext || !page.nextCursor) break;
        if (seenCursors.has(page.nextCursor)) {
          throw new Error('memory_inventory_cursor_stalled');
        }
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      return {
        scope,
        eligibilities,
        nextCursorState: INITIAL_MEMORY_INVENTORY_STATE[scope],
      };
    }

    const cursor = scopeState.hasNext ? scopeState.cursor ?? undefined : undefined;
    const page = await params.fetchSessionsPage({
      scope,
      ...(cursor === undefined ? {} : { cursor }),
      limit,
      signal: scopeSignal,
    });
    scopeSignal.throwIfAborted();

    const selected = selectSessionsForBackfill({
      sessions: page.sessions,
      backfillPolicy: params.backfillPolicy,
      nowMs: params.nowMs,
    });
    const rowsById = new Map<string, RawSessionListRow>();
    for (const row of page.sessions) {
      const id = readSessionId(row);
      if (!rowsById.has(id)) rowsById.set(id, row);
    }
    function* selectedRows() {
      for (const id of selected.sessionIds) {
        const row = rowsById.get(id);
        if (row) yield row;
      }
    }
    await collectEligible(selectedRows());

    const nextCursorState: MemoryInventoryScopeCursorV1 = !scopeState.hasNext
      ? { cursor: null, hasNext: false }
      : selected.shouldStopPaging
        ? { cursor: null, hasNext: false }
        : { cursor: page.nextCursor, hasNext: Boolean(page.hasNext) };
    return { scope, eligibilities, nextCursorState };
  };

  let settled: PromiseSettledResult<ScopeRefreshResult>[];
  try {
    settled = await Promise.allSettled(scopes.map(async (scope) => {
      try {
        return await fetchScope(scope);
      } catch (error) {
        if (!scopeController.signal.aborted) scopeController.abort(error);
        throw error;
      }
    }));
  } finally {
    params.signal?.removeEventListener('abort', onParentAbort);
  }
  params.signal?.throwIfAborted();
  for (const outcome of settled) {
    if (outcome.status === 'rejected') throw outcome.reason;
  }
  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') continue;
    const { scope, eligibilities, nextCursorState } = outcome.value;
    for (const eligibility of eligibilities) {
      if (emitted.has(eligibility.sessionId)) continue;
      emitted.add(eligibility.sessionId);
      observedSeqBySessionId.set(eligibility.sessionId, eligibility.observedSeq);
      if (isSnapshot) {
        if (eligibility.allowInitialBackfill) {
          allowInitialBackfillSessionIds.push(eligibility.sessionId);
        }
        sessionIds.push(eligibility.sessionId);
      } else if (!params.seenSessionIds.has(eligibility.sessionId)) {
        sessionIds.push(eligibility.sessionId);
      }
    }
    nextState[scope] = nextCursorState;
  }

  return {
    mode: isSnapshot ? 'snapshot' : 'append',
    sessionIds,
    allowInitialBackfillSessionIds,
    observedSeqBySessionId,
    state: nextState,
  };
}
