import { CORPUS_USER_MARKS_COLLECTION } from '../../corpus/collections/definitions.js';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../../accountExecution.js';
import { isPluginError, type PluginError } from '@happier-dev/plugin-sdk';
import { usePluginHostApi, usePluginHostReadiness, usePluginTranslation, usePluginSurfaceActivity, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';

import type { TriageListLoadMoreV1 } from '../../projection/listWindowStore.js';
import type { TriageListDisplayRowV1 } from './pinnedRows.js';
import { useTriageDurableAccount } from '../durable/accountDurableState.js';
import { diagnoseTriageMountedUiActionFailure, presentTriageMountedUiActionFailure } from '../mountedActions.js';
import {
  createActionTriageMarksTransport,
  createDirectTriageMarksTransport,
  type TriageMarksTransportV1,
  type TriagePinIntentV1,
  type TriagePinnedEntryV1,
} from './pinCommand.js';

/**
 * The reader's pins, as this mount knows them.
 *
 * It holds the authoritative answer and nothing else. There is no local pinned
 * set, no optimistic flip and no offline queue: a Pin the surface displayed but
 * never wrote would be intent the user believes is safe and that no provider,
 * device or refresh can hand back. So a row becomes pinned when the write has
 * settled and the marks read has changed, and not one render before.
 *
 * A conflict is a settled answer rather than a failure — another writer won, so
 * this mount re-reads instead of forcing its own intent. A rejected call means
 * the Account store could not be reached at all, which disables Pin/Unpin with
 * a stated reason rather than leaving a control that silently does nothing.
 *
 * A reader with more pins than one bounded page holds can reach the rest, and
 * the shape is deliberately the mounted window's: one integer for how many
 * pages this mount asked for, no persisted cursor, no accumulated set outliving
 * the mount, and a re-read that walks the depth already asked for instead of
 * restarting at the newest page and discarding what the reader had loaded.
 */

export type TriagePinNoticeV1 = Readonly<{
  tone: 'secondary' | 'warning';
  message: string;
}>;

export type TriageMountedPinsV1 = Readonly<{
  /** Newest pin first, exactly as the marks query returned them. */
  pins: readonly TriagePinnedEntryV1[];
  /** Whether the reader has more pins than these pages hold. */
  more: boolean;
  /**
   * What pressing the Pinned section's continuation row would do, in the same
   * vocabulary the mounted window publishes for its own sections.
   *
   * Every pin is the reader's own durable intent, so there is no depth past
   * which this mount may stop offering to reach one.
   */
  loadMore: TriageListLoadMoreV1;
  /** Explicit user demand for the pins after the pages already loaded. */
  loadMorePins: () => void;
  /** The row whose write has not settled, by list key. */
  busyKey: string | null;
  /** Narrow per-row busy subscription so pinning 1 row re-renders only that row. */
  subscribeBusyKey: (listener: () => void) => () => void;
  getBusyKey: () => string | null;
  /** Why Pin/Unpin is unavailable, in words, or `null` when it works. */
  unavailableReason: string | null;
  readFailure: PluginError | null;
  /** One restrained confirmation of the last settled write. */
  notice: TriagePinNoticeV1 | null;
  setPinned: (row: TriageListDisplayRowV1) => void;
  /** Uses the same per-entry writer; returns only the keys whose intent landed. */
  setSelectedPinned: (rows: readonly TriageListDisplayRowV1[], pinned: boolean) => Promise<readonly string[]>;
  /** Read the pins again at the depth already loaded, after an unreachable Account. */
  retry: () => void;
}>;

const UNAVAILABLE_REASON = 'Happier cannot reach your account right now, so pins cannot be changed.';

/**
 * One demand for this mount's pins: how many bounded pages to walk, whether the
 * reader asked for the deeper one, and which demand this is.
 *
 * `nonce` is what makes a retry a demand at all — a retry asks for the same
 * depth, so without it the read would never be re-run.
 */
type TriagePinsDemandV1 = Readonly<{ pages: number; appending: boolean; nonce: number }>;

const FIRST_PAGE_V1: TriagePinsDemandV1 = Object.freeze({ pages: 1, appending: false, nonce: 0 });

/** Pin names what it pinned; Unpin names only the entry. */
function intentFor(row: TriageListDisplayRowV1, pinned = !row.pinned): TriagePinIntentV1 {
  return !pinned
    ? { pinned: false, entryRef: row.entryRef }
    : {
        pinned: true,
        entryRef: row.entryRef,
        // Copied from the projection this row was rendered from, so the mark
        // names exactly what the reader saw when they pressed Pin.
        displayAtMark: { title: row.title, scopeLabel: row.scopeLabel },
      };
}

/**
 * What a settled pin write says. A pin or unpin that landed says nothing: the row moving into (or out of) the
 * Pinned section is the confirmation, and a lingering "Pinned" line under the page header would be a second, stale
 * voice for it. Only a write that did not land as pressed is said.
 */
function noticeFor(
  status: 'pinned' | 'unpinned' | 'conflict',
  text: (key: string, fallback?: string) => string,
): TriagePinNoticeV1 | null {
  if (status !== 'conflict') return null;
  return {
    tone: 'warning',
    message: text(
      'plugins.triage.surface.pin.conflict',
      'That pin was changed somewhere else. Showing the current state.',
    ),
  };
}

const BULK_PIN_WRITE_CONCURRENCY = 8;
const BULK_PIN_BUSY_SENTINEL = '__triage_bulk_pin_busy__';

export function useTriagePinnedEntries(): TriageMountedPinsV1 {
  const hostApi = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const dataClient = usePluginUiDataClientOrNull();
  const durable = useTriageDurableAccount();
  const viewerAccountId = useSurfaceContext().accountScope?.accountId;
  const readiness = usePluginHostReadiness(active && durable.collections === null && Object.is(TRIAGE_DATA_ACTION_EXECUTION_V1.target, 'daemon'));
  const text = usePluginTranslation();
  // One owner, two transports. Direct Account Collections when this mount can
  // reach the Account — which is what keeps Pin working while no daemon is —
  // and the published Actions otherwise. The state machine below never learns
  // which one it got.
  const transport = useMemo<TriageMarksTransportV1>(
    () => durable.collections
      ? createDirectTriageMarksTransport(durable.collections, hostApi, undefined, viewerAccountId)
      : createActionTriageMarksTransport(hostApi),
    [durable.collections, hostApi, viewerAccountId],
  );
  const [pins, setPins] = useState<readonly TriagePinnedEntryV1[]>([]);
  const [more, setMore] = useState(false);
  const [busyKey, setBusyKeyState] = useState<string | null>(null);
  const busyKeyRef = useRef<string | null>(null);
  const busyKeyListenersRef = useRef(new Set<() => void>());
  const setBusyKey = useCallback((next: string | null) => {
    if (busyKeyRef.current === next) return;
    busyKeyRef.current = next;
    setBusyKeyState(next);
    for (const listener of busyKeyListenersRef.current) listener();
  }, []);
  const subscribeBusyKey = useCallback((listener: () => void) => {
    busyKeyListenersRef.current.add(listener);
    return () => { busyKeyListenersRef.current.delete(listener); };
  }, []);
  const getBusyKey = useCallback(() => busyKeyRef.current, []);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [readFailure, setReadFailure] = useState<PluginError | null>(null);
  const [notice, setNotice] = useState<TriagePinNoticeV1 | null>(null);
  const [demand, setDemand] = useState<TriagePinsDemandV1>(FIRST_PAGE_V1);
  /** Whether a read is running; the demand says whether it is an append. */
  const [reading, setReading] = useState(false);
  /** Whether the last append ended without delivering the page it asked for. */
  const [appendFailed, setAppendFailed] = useState(false);
  const generation = useRef(0);
  const writingRef = useRef(false);
  const watchDirtyDuringWriteRef = useRef(false);
  const settledWalkRef = useRef<Readonly<{
    transport: TriageMarksTransportV1;
    readinessRevision: number;
    pages: number;
    pins: readonly TriagePinnedEntryV1[];
    nextCursor: string | undefined;
    seenCursors: ReadonlySet<string>;
  }> | null>(null);

  /**
   * Walk this mount's pages from the newest one, in order.
   *
   * On an explicit `loadMorePins` append (`request.appending === true`) directly
   * extending the last settled walk on the same transport & readiness revision,
   * continue from the retained `nextCursor` in O(1) page instead of re-walking
   * pages `0..P-1`. Every full refresh (initial, watch, retry, post-write) walks
   * cleanly from page 0.
   */
  const read = useCallback(async (
    signal: AbortSignal,
    request: TriagePinsDemandV1,
  ): Promise<void> => {
    if (readiness.pending || readiness.ready === false) return;
    generation.current += 1;
    const current = generation.current;
    /** Reads settle out of order; only the newest one may publish. */
    const superseded = (): boolean => signal.aborted || current !== generation.current;
    setReading(true);
    const retained = request.appending
      && settledWalkRef.current !== null
      && settledWalkRef.current.transport === transport
      && settledWalkRef.current.readinessRevision === readiness.revision
      && settledWalkRef.current.nextCursor !== undefined
      && request.pages === settledWalkRef.current.pages + 1
      ? settledWalkRef.current
      : null;
    const collected: TriagePinnedEntryV1[] = retained ? [...retained.pins] : [];
    /** Every provider position this bounded walk has already been handed. */
    const seenCursors = new Set<string>(retained ? retained.seenCursors : undefined);
    let cursor: string | undefined = retained ? retained.nextCursor : undefined;
    const startPage = retained ? retained.pages : 0;
    for (let page = startPage; page < request.pages; page += 1) {
      try {
        const answered = await transport.read(cursor, { signal });
        if (superseded()) return;
        collected.push(...answered.pins);
        cursor = answered.nextCursor;
        if (cursor !== undefined && seenCursors.has(cursor)) {
          // The page itself is valid Account state and stays admitted. Its
          // promise of a page after itself returned to a position this walk
          // already held, so settle this append through the ordinary retry
          // state instead of offering an endless Load More that can only replay
          // the same cursor cycle.
          settledWalkRef.current = null;
          setPins(Object.freeze(collected));
          setMore(true);
          setUnavailableReason(null);
          setReadFailure(null);
          setAppendFailed(request.appending);
          setReading(false);
          return;
        }
        if (cursor !== undefined) seenCursors.add(cursor);
      } catch (error) {
        if (superseded()) return;
        settledWalkRef.current = null;
        if (page === 0) {
          // Nothing was read at all. The retained pins stay on screen: they are
          // the last thing the Account actually said, and blanking them would
          // read as "you pinned nothing".
          setUnavailableReason(text('plugins.triage.surface.pin.unavailable', UNAVAILABLE_REASON));
        } else {
          // The store answered the earlier pages, so it is reachable; only this
          // page is missing. The pins it did carry stay, and the section keeps
          // its continuation row because a cursor we failed to follow is still
          // a cursor.
          setPins(Object.freeze(collected));
          setMore(true);
          setUnavailableReason(null);
        }
        const failure = isPluginError(error) ? error : null;
        setReadFailure(page === 0 ? failure : null);
        setAppendFailed(request.appending);
        setReading(false);
        for (const diagnostic of failure?.diagnostics ?? [{ code: 'triage_pin_read_failed', severity: 'error' as const }]) {
          hostApi.diagnostic(diagnostic);
        }
        return;
      }
      if (cursor === undefined) break;
    }
    const frozenCollected = Object.freeze(collected);
    settledWalkRef.current = {
      transport,
      readinessRevision: readiness.revision,
      pages: request.pages,
      pins: frozenCollected,
      nextCursor: cursor,
      seenCursors,
    };
    setPins(frozenCollected);
    setMore(cursor !== undefined);
    setUnavailableReason(null);
    setReadFailure(null);
    setAppendFailed(false);
    setReading(false);
  }, [hostApi, text, transport, readiness.pending, readiness.ready, readiness.revision]);

  const readRequestedPins = useEffectEvent(read);
  useEffect(() => {
    if (!active || readiness.pending || readiness.ready === false) return;
    const controller = new AbortController();
    void readRequestedPins(controller.signal, demand);
    return () => { controller.abort(); };
  }, [active, demand, transport, readiness.pending, readiness.ready, readiness.revision]);

  const reportWatchFailure = useEffectEvent((error: unknown) => {
    setUnavailableReason(text('plugins.triage.surface.pins.unavailable', UNAVAILABLE_REASON));
    diagnoseTriageMountedUiActionFailure(hostApi, error);
  });
  useEffect(() => {
    if (!active || !dataClient || readiness.pending || readiness.ready === false) return;
    const controller = new AbortController();
    void dataClient.watchAccountData({ kind: 'collection', collectionId: CORPUS_USER_MARKS_COLLECTION.id }, () => {
      if (controller.signal.aborted) return;
      // Coalesce watch notifications triggered by our own in-flight bulk writes;
      // `writeRows` performs one authoritative post-write read once all writes settle.
      if (writingRef.current) {
        watchDirtyDuringWriteRef.current = true;
        return;
      }
      setDemand(current => ({ ...current, appending: false, nonce: current.nonce + 1 }));
    }, { signal: controller.signal }).then(watch => {
      if (controller.signal.aborted) watch.dispose();
      else controller.signal.addEventListener('abort', () => watch.dispose(), { once: true });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      reportWatchFailure(error);
    });
    return () => controller.abort();
  }, [active, dataClient, readiness.pending, readiness.ready, readiness.revision]);

  const loadMorePins = useCallback((): void => {
    if (reading || readiness.pending || readiness.ready === false) return;
    setDemand((current) => ({
      // A failed append retries the depth it already asked for. Deepening here
      // would step past a page this mount never received.
      pages: appendFailed ? current.pages : current.pages + 1,
      appending: true,
      nonce: current.nonce + 1,
    }));
  }, [appendFailed, reading, readiness.pending, readiness.ready]);

  const retry = useCallback((): void => {
    if (reading || readiness.pending || readiness.ready === false) return;
    // The same depth, re-demanded: `nonce` is what makes it a new read.
    setDemand((current) => ({ ...current, appending: false, nonce: current.nonce + 1 }));
  }, [reading, readiness.pending, readiness.ready]);

  const writeRows = useCallback(async (rows: readonly TriageListDisplayRowV1[], pinned?: boolean): Promise<readonly string[]> => {
    if (busyKeyRef.current !== null || unavailableReason !== null || rows.length === 0) return [];
    const controller = new AbortController();
    setNotice(null);
    const appliedByIndex: Array<string | undefined> = new Array(rows.length);
    let changed = false;
    writingRef.current = true;
    watchDirtyDuringWriteRef.current = false;
    const isBulk = pinned !== undefined && rows.length > 1;
    try {
      if (isBulk) {
        setBusyKey(BULK_PIN_BUSY_SENTINEL);
        let nextIndex = 0;
        const workerCount = Math.min(BULK_PIN_WRITE_CONCURRENCY, rows.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (nextIndex < rows.length) {
            const currentIndex = nextIndex;
            nextIndex += 1;
            const row = rows[currentIndex]!;
            try {
              const result = await transport.write(intentFor(row, pinned), { signal: controller.signal });
              if (result === null) continue;
              changed = true;
              const notice = noticeFor(result.status, text);
              if (notice !== null) await hostApi.notify(`${row.title}\n${notice.message}`, { severity: 'warning' });
              if (result.status !== 'conflict') appliedByIndex[currentIndex] = row.key;
            } catch (error) {
              await presentTriageMountedUiActionFailure(hostApi, error, text, row.title);
            }
          }
        }));
      } else {
        for (let index = 0; index < rows.length; index += 1) {
          const row = rows[index]!;
          setBusyKey(row.key);
          try {
            const result = await transport.write(intentFor(row, pinned), { signal: controller.signal });
            if (result === null) continue;
            changed = true;
            const notice = noticeFor(result.status, text);
            if (pinned === undefined) setNotice(notice);
            else if (notice !== null) await hostApi.notify(`${row.title}\n${notice.message}`, { severity: 'warning' });
            if (result.status !== 'conflict') appliedByIndex[index] = row.key;
          } catch (error) {
            await presentTriageMountedUiActionFailure(hostApi, error, text, pinned === undefined ? undefined : row.title);
            if (pinned !== undefined) continue;
            if (isPluginError(error) && error.code === 'denied') {
              setNotice({ tone: 'warning', message: text('happier.plugin-ui.action.error.denied', 'This isn’t allowed here.') });
            } else setUnavailableReason(text('plugins.triage.surface.pin.unavailable', UNAVAILABLE_REASON));
          }
        }
      }
      // One read at the reader's existing depth after the selected per-row writes.
      if (changed || watchDirtyDuringWriteRef.current) {
        await read(controller.signal, { ...demand, appending: false });
      }
      return appliedByIndex.filter((key): key is string => key !== undefined);
    } finally {
      writingRef.current = false;
      watchDirtyDuringWriteRef.current = false;
      setBusyKey(null);
    }
  }, [demand, hostApi, read, setBusyKey, text, transport, unavailableReason]);
  const setPinned = useCallback((row: TriageListDisplayRowV1): void => { void writeRows([row]); }, [writeRows]);

  /**
   * The same override order the window store publishes: a running read outranks
   * everything, a failed append outranks the exhaustion claim, and only then
   * does the cursor decide.
   *
   * The first arm reads `reading` alone, exactly as `loadMorePins` above does.
   * Narrowing it to `reading && demand.appending` made the published arm and
   * the gate disagree: during any NON-append read — the one a pin or unpin
   * re-issues at the reader's current depth — a cursor that still had more
   * published `available` while the callback refused the press, so the reader
   * pressed and nothing happened, with no loading state, no failure and no
   * retry offer. The window store states the invariant next door and holds to
   * it: a row can never offer a press its owner refuses.
   */
  const loadMore = useMemo<TriageListLoadMoreV1>(() => {
    if (reading || readiness.pending) return Object.freeze({ kind: 'loading' });
    if (appendFailed) return Object.freeze({ kind: 'failed' });
    return more ? Object.freeze({ kind: 'available' }) : Object.freeze({ kind: 'exhausted' });
  }, [appendFailed, more, reading, readiness.pending]);

  return useMemo(() => Object.freeze({
    pins,
    more,
    loadMore,
    loadMorePins,
    busyKey,
    subscribeBusyKey,
    getBusyKey,
    unavailableReason: readiness.pending ? null : unavailableReason,
    readFailure: readiness.pending ? null : readFailure,
    notice,
    setPinned,
    setSelectedPinned: writeRows,
    retry,
  }), [busyKey, getBusyKey, loadMore, loadMorePins, more, notice, pins, readFailure, retry, setPinned, subscribeBusyKey, writeRows, unavailableReason, readiness.pending]);
}
