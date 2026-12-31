import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TRIAGE_DATA_ACTION_EXECUTION_V1 } from '../../accountExecution.js';
import { isPluginError, PluginError, type JsonValue, type PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity, usePluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type {
  TriageDetailSurfaceInputV1,
  TriageLinkedSessionProjectionV1,
} from '@happier-dev/triage-protocol/v1';

import {
  TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1,
  type TriageReadEntryDetailInputV1,
  type TriageReadEntryDetailResultV1,
  TriageReadEntryDetailResultV1Schema,
} from '../../actions/entryDetailProtocol.js';
import { TRIAGE_SOURCE_RETIRED_CODE } from '../../corpus/configuration/configuredSourceAuthority.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { sameTriageEntryRefV1 } from '../state/surface.js';
import { isMachineUnreachable } from '../shell/windowState.js';
import { buildTriageDetailSurfaceInputV1 } from './input.js';

/**
 * The selected entry's mounted detail input.
 *
 * The Account Action supplies the configured connection and links through the
 * composed relation owner. The UI does not select relation ownership from its
 * local descriptor snapshot or open a parallel raw corpus reader. The applied
 * observation remains in the reader's device-local projection and is passed in.
 *
 * Descriptor and operation/surface facts deliberately do not travel through
 * this Action. The physical mount's exact targeted snapshot owns them, leaving
 * this durable read available when no daemon is reachable.
 *
 * Every state it can be in is one a reader can be told truthfully, and the
 * unavailable ones are deliberately distinguishable: a connection that has been
 * removed is a different sentence from an Account this device cannot currently
 * reach, and both are different from a value the published contract refused.
 * Collapsing them would leave the detail region with one shrug for three causes.
 */

export type TriageEntryDetailStateV1 =
  | Readonly<{ kind: 'reading' }>
  | Readonly<{
    kind: 'ready';
    input: TriageDetailSurfaceInputV1;
    /** Every linked Session page this mount has answered, in Collection order. */
    linkedSessions: readonly TriageLinkedSessionProjectionV1[];
    linkedSessionsAttention?: true;
    /** The opaque Collection continuation, held only for this mount. */
    linkedSessionsNextCursor?: string;
    linkedSessionsPageState: 'idle' | 'loading' | 'failed';
    loadMoreLinkedSessions(): void;
  }>
  /** The selected connection is retired, removed, or no longer this source's. */
  | Readonly<{ kind: 'unavailable' }>
  /** Detail preparation failed; Retry or host re-admission can read it again. */
  | Readonly<{ kind: 'unreachable'; failure?: PluginError }>
  /**
   * The durable facts read cleanly and still could not compose an admissible
   * detail input — an over-bound Session projection, or an observation that no
   * longer names the selected entry. It is not a source failure and is never
   * reported as one.
   */
  | Readonly<{ kind: 'refused'; reason: 'entryMismatch' | 'instanceMismatch' | 'invalidContractValue' }>;

/** The mounted form adds the reader's one recovery action to read failure. */
export type TriageMountedEntryDetailStateV1 =
  | Exclude<TriageEntryDetailStateV1, Readonly<{ kind: 'unreachable' | 'ready' }>>
  | (Extract<TriageEntryDetailStateV1, Readonly<{ kind: 'ready' }>> & Readonly<{
    /** An explicit relationship change starts a fresh authoritative linked-Session walk. */
    refreshLinkedSessions(): void;
  }>)
  | Readonly<{ kind: 'unreachable'; failure?: PluginError; retry(): void }>;

const READING = Object.freeze({ kind: 'reading' } satisfies TriageEntryDetailStateV1);
const UNAVAILABLE = Object.freeze({ kind: 'unavailable' } satisfies TriageEntryDetailStateV1);
const UNREACHABLE = Object.freeze({ kind: 'unreachable' } satisfies TriageEntryDetailStateV1);

/** Settle any cursor this mounted walk already spent, including A→B→A. */
/**
 * A re-read of the entry the reader already has open answers its FIRST linked-Session page again. The pages the
 * reader loaded after it are still theirs: they stay, after the fresh first page and without repeats, and the
 * walk continues from where the reader left it. A different entry or connection starts over.
 */
export function keepLoadedLinkedSessionPagesV1<State extends TriageEntryDetailStateV1>(
  retained: TriageEntryDetailStateV1 | null,
  next: State,
): State {
  if (retained?.kind !== 'ready' || next.kind !== 'ready') return next;
  if (!sameTriageEntryRefV1(retained.input.observation.entryRef, next.input.observation.entryRef)
    || retained.input.instance.instance.sourceInstanceId !== next.input.instance.instance.sourceInstanceId) return next;
  if (retained.linkedSessions.length <= next.linkedSessions.length) return next;
  // A complete first page is the whole list: a Session it no longer names was unlinked.
  if (next.linkedSessionsNextCursor === undefined && next.linkedSessionsAttention !== true) return next;
  const fresh = new Set(next.linkedSessions.map((session) => session.sessionId));
  const linkedSessions = Object.freeze([
    ...next.linkedSessions,
    ...retained.linkedSessions.filter((session) => !fresh.has(session.sessionId)),
  ]);
  const { linkedSessionsNextCursor: _firstPageCursor, ...rest } = next;
  return Object.freeze({
    ...rest,
    linkedSessions,
    ...(retained.linkedSessionsNextCursor === undefined ? {} : { linkedSessionsNextCursor: retained.linkedSessionsNextCursor }),
  }) as State;
}

export function isSpentTriageLinkedSessionCursorV1(
  spent: ReadonlySet<string>,
  nextCursor: string | undefined,
): boolean {
  return nextCursor !== undefined && spent.has(nextCursor);
}

/** What this read needs from a mount: the ability to invoke one own Action. */
type TriageDetailHostV1 = Readonly<{
  executeAction(
    action: string,
    input: JsonValue,
    options?: PluginCancellationOptions,
  ): Promise<unknown>;
}>;

type TriageEntryDetailTransportV1 = Readonly<{
  read(
    input: TriageReadEntryDetailInputV1,
    options?: PluginCancellationOptions,
  ): Promise<TriageReadEntryDetailResultV1>;
}>;

function createActionTriageEntryDetailTransport(
  host: TriageDetailHostV1,
): TriageEntryDetailTransportV1 {
  return Object.freeze({
    async read(input, options) {
      return TriageReadEntryDetailResultV1Schema.parse(await host.executeAction(
        TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1,
        input,
        options,
      ));
    },
  });
}

export type TriageEntryDetailInputSourceV1 = Readonly<{
  detailData?: JsonValue;
  selection: Pick<TriageReadEntryDetailInputV1, 'entryRef' | 'sourceInstanceId' | 'sourceInstanceRowId'>;
  /** The host-applied present observation for the selected entry and connection; absent while exact read is still in flight. */
  observation?: TriageDetailSurfaceInputV1['observation'];
}>;

type PrefetchedDetailRead = Readonly<{
  key: string;
  controller: AbortController;
  promise: Promise<TriageReadEntryDetailResultV1>;
  adopted: boolean;
}>;

const prefetchedByHost = new WeakMap<TriageDetailHostV1, Map<string, PrefetchedDetailRead>>();

function detailPrefetchKey(
  selection: Pick<TriageReadEntryDetailInputV1, 'entryRef' | 'sourceInstanceId'>,
  refreshGeneration: number,
): string {
  return JSON.stringify([
    triageEntryRowKey(selection.entryRef),
    selection.sourceInstanceId,
    refreshGeneration,
  ]);
}

function adoptPrefetchedDetailRead(
  host: TriageDetailHostV1,
  selection: Pick<TriageReadEntryDetailInputV1, 'entryRef' | 'sourceInstanceId' | 'sourceInstanceRowId'>,
  refreshGeneration: number,
): PrefetchedDetailRead | null {
  const byKey = prefetchedByHost.get(host);
  const key = detailPrefetchKey(selection, refreshGeneration);
  const existing = byKey?.get(key);
  if (existing === undefined || existing.controller.signal.aborted) return null;
  byKey?.delete(key);
  return { ...existing, adopted: true };
}

/**
 * Overlap `entries/read-detail-v1` (e.g. `read-github-session-links`) with an in-flight
 * direct-route `get-github-entry` before `TriageDetailRegion` mounts. The in-flight promise is
 * consumed once by `useTriageEntryDetail` and aborted if the route changes before mount.
 */
export function useTriageEntryDetailPrefetch(
  selection: Pick<TriageReadEntryDetailInputV1, 'entryRef' | 'sourceInstanceId' | 'sourceInstanceRowId'> | null,
  refreshGeneration = 0,
): void {
  const hostApi = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const readiness = usePluginHostReadiness(active && Object.is(TRIAGE_DATA_ACTION_EXECUTION_V1.target, 'daemon'));
  const entryRef = selection?.entryRef;
  const sourceInstanceId = selection?.sourceInstanceId;
  const sourceInstanceRowId = selection?.sourceInstanceRowId;
  const key = entryRef === undefined || sourceInstanceId === undefined
    ? null
    : detailPrefetchKey({ entryRef, sourceInstanceId }, refreshGeneration);

  useEffect(() => {
    if (!active || readiness.pending || readiness.ready === false || key === null || entryRef === undefined || sourceInstanceId === undefined) {
      return undefined;
    }
    let byKey = prefetchedByHost.get(hostApi);
    if (byKey === undefined) {
      byKey = new Map();
      prefetchedByHost.set(hostApi, byKey);
    }
    if (byKey.has(key)) return undefined;
    const controller = new AbortController();
    const transport = createActionTriageEntryDetailTransport(hostApi);
    const promise = transport.read({
      v: 1,
      entryRef,
      sourceInstanceId,
      ...(sourceInstanceRowId === undefined ? {} : { sourceInstanceRowId }),
    }, { signal: controller.signal });
    // Prevent unhandled rejection if the prefetch fails before or without adoption.
    promise.catch(() => {});
    const record: PrefetchedDetailRead = { key, controller, promise, adopted: false };
    byKey.set(key, record);
    return () => {
      // Defer cleanup by one microtask so a sibling/child `useTriageEntryDetail` mounting in
      // the exact same React commit can synchronously adopt the prefetched read before abort.
      queueMicrotask(() => {
        if (byKey?.get(key) === record) {
          byKey.delete(key);
          controller.abort();
        }
      });
    };
  }, [active, hostApi, key, readiness.pending, readiness.ready]);
}

export async function readTriageEntryDetailState(
  host: TriageDetailHostV1,
  source: TriageEntryDetailInputSourceV1 & Readonly<{ observation: TriageDetailSurfaceInputV1['observation'] }>,
  options?: PluginCancellationOptions,
): Promise<TriageEntryDetailStateV1> {
  return await readTriageEntryDetailStateThrough(
    createActionTriageEntryDetailTransport(host),
    source,
    options,
  );
}

function buildDetailStateFromResult(
  result: TriageReadEntryDetailResultV1,
  source: Readonly<{
    detailData?: JsonValue;
    selection: Pick<TriageReadEntryDetailInputV1, 'entryRef' | 'sourceInstanceId' | 'sourceInstanceRowId'>;
    observation: TriageDetailSurfaceInputV1['observation'];
  }>,
): TriageEntryDetailStateV1 {
  if (result.kind === 'unavailable') return UNAVAILABLE;
  if (result.kind === 'invalidCaller') return Object.freeze({ kind: 'unreachable',
    failure: new PluginError({ code: 'invalidCaller', retryable: false }) });

  const built = buildTriageDetailSurfaceInputV1({
    selection: source.selection,
    instance: result.instance,
    observation: source.observation,
    ...(source.detailData === undefined ? {} : { detailData: source.detailData }),
    ...(result.admittedReview === undefined ? {} : { admittedReview: result.admittedReview }),
    ...(result.reviewSkip === undefined ? {} : { reviewSkip: result.reviewSkip }),
    linkedSessions: result.linkedSessions,
    linkedSessionsHasMore: result.linkedSessionsNextCursor !== undefined,
  });
  return built.kind === 'admitted'
    ? Object.freeze({
      kind: 'ready',
      input: built.input,
      linkedSessions: result.linkedSessions,
      ...(result.linkedSessionsAttention === true ? { linkedSessionsAttention: true as const } : {}),
      ...(result.linkedSessionsNextCursor === undefined
        ? {}
        : { linkedSessionsNextCursor: result.linkedSessionsNextCursor }),
      linkedSessionsPageState: 'idle',
      loadMoreLinkedSessions: () => {},
    })
    : Object.freeze({ kind: 'refused', reason: built.reason });
}

async function readTriageEntryDetailStateThrough(
  transport: TriageEntryDetailTransportV1,
  source: Readonly<{
    detailData?: JsonValue;
    selection: Pick<TriageReadEntryDetailInputV1, 'entryRef' | 'sourceInstanceId' | 'sourceInstanceRowId'>;
    observation: TriageDetailSurfaceInputV1['observation'];
  }>,
  options?: PluginCancellationOptions,
): Promise<TriageEntryDetailStateV1> {
  let result: TriageReadEntryDetailResultV1;
  try {
    result = await transport.read({
      v: 1,
      entryRef: source.selection.entryRef,
      sourceInstanceId: source.selection.sourceInstanceId,
      ...(source.selection.sourceInstanceRowId === undefined ? {} : { sourceInstanceRowId: source.selection.sourceInstanceRowId }),
    }, options);
  } catch (error) {
    return isPluginError(error) ? Object.freeze({ kind: 'unreachable', failure: error }) : UNREACHABLE;
  }
  return buildDetailStateFromResult(result, source);
}

/**
 * Read the selected entry's detail input, once per selection.
 *
 * `null` means nothing is selected, which is not a state the detail region
 * renders — it is the list's own full-width composition.
 */
export function useTriageEntryDetail(
  source: TriageEntryDetailInputSourceV1 | null,
  refreshGeneration = 0,
  localTaskEdition: Readonly<{ baseVersion?: number; version?: number }> | null = null,
): TriageMountedEntryDetailStateV1 | null {
  const hostApi = usePluginHostApi();
  const owner = usePluginUiEphemeralSharedScope();
  const stateOwner = useRef(owner);
  const { active } = usePluginSurfaceActivity();
  const readiness = usePluginHostReadiness(active && Object.is(TRIAGE_DATA_ACTION_EXECUTION_V1.target, 'daemon'));
  const currentReadiness = useRef(readiness);
  currentReadiness.current = readiness;
  const sourceMachine = usePluginHostReadiness();
  const readmissionRevision = useRef({ host: hostApi, requester: readiness.revision, sourceMachine: sourceMachine.revision });
  const transport = useMemo<TriageEntryDetailTransportV1>(
    () => createActionTriageEntryDetailTransport(hostApi),
    [hostApi, owner],
  );
  const [state, setState] = useState<TriageEntryDetailStateV1 | null>(null);
  const stateRef = useRef<TriageEntryDetailStateV1 | null>(null);
  // Reads settle out of order across a fast selection change; only the newest
  // one may publish, or a reader can end up looking at the entry they left.
  const generation = useRef(0);
  const linkedSessionsController = useRef<AbortController | null>(null);
  /** Cursors already spent by this selection's mount-local linked-session walk. */
  const spentLinkedSessionCursors = useRef(new Set<string>());
  const [retryGeneration, setRetryGeneration] = useState(0);
  const replaceLoadedLinkedSessionPages = useRef(false);
  const readPending = useRef(false);
  const refreshAfterRead = useRef(false);
  const readObservation = useRef<Readonly<{ version?: number }> | undefined>(undefined);
  const [settledRaw, setSettledRaw] = useState<Readonly<{
    owner: typeof owner;
    entryRef: TriageReadEntryDetailInputV1['entryRef'];
    sourceInstanceId: string;
    result: TriageReadEntryDetailResultV1;
  }> | null>(null);

  const selectedEntryRef = source?.selection.entryRef;
  const retainedEntryRef = useRef(selectedEntryRef);
  if (selectedEntryRef === undefined || retainedEntryRef.current === undefined
    || !sameTriageEntryRefV1(retainedEntryRef.current, selectedEntryRef)) {
    retainedEntryRef.current = selectedEntryRef;
  }
  const entryRef = retainedEntryRef.current;
  const sourceInstanceId = source?.selection.sourceInstanceId;
  const sourceInstanceRowId = source?.selection.sourceInstanceRowId;
  const currentSourceInstanceRowId = useRef(sourceInstanceRowId);
  currentSourceInstanceRowId.current = sourceInstanceRowId;
  const observation = source?.observation;
  const detailData = source?.detailData;
  const currentObservation = useRef(observation);
  currentObservation.current = observation;
  const snapshotVersion = observation?.snapshot.version;
  const writtenVersion = localTaskEdition?.version;
  const writtenFromVersion = localTaskEdition?.baseVersion;

  const publish = useCallback((next: TriageEntryDetailStateV1 | null): void => {
    stateOwner.current = owner;
    stateRef.current = next;
    setState(next);
  }, [owner]);
  const retry = useCallback((): void => {
    if (readiness.pending || readiness.ready === false) return;
    replaceLoadedLinkedSessionPages.current = true;
    setRetryGeneration((generation) => generation + 1);
  }, [readiness.pending, readiness.ready]);

  const loadMoreLinkedSessions = useCallback((): void => {
    if (readiness.pending || readiness.ready === false) return;
    const currentState = stateRef.current;
    if (currentState?.kind !== 'ready'
      || currentState.linkedSessionsNextCursor === undefined
      || currentState.linkedSessionsPageState === 'loading'
      || entryRef === undefined
      || sourceInstanceId === undefined
      || observation === undefined) return;

    const currentGeneration = generation.current;
    const cursor = currentState.linkedSessionsNextCursor;
    spentLinkedSessionCursors.current.add(cursor);
    const controller = new AbortController();
    linkedSessionsController.current?.abort();
    linkedSessionsController.current = controller;
    publish(Object.freeze({ ...currentState, linkedSessionsPageState: 'loading' }));

    void (async () => {
      let result: ReturnType<typeof TriageReadEntryDetailResultV1Schema.parse>;
      try {
        result = await transport.read({
          v: 1,
          entryRef,
          sourceInstanceId,
          ...(sourceInstanceRowId === undefined ? {} : { sourceInstanceRowId }),
          linkedSessionsCursor: cursor,
        }, { signal: controller.signal });
      } catch {
        if (controller.signal.aborted || currentGeneration !== generation.current) return;
        const retained = stateRef.current;
        if (retained?.kind === 'ready') {
          publish(Object.freeze({ ...retained, linkedSessionsPageState: 'failed' }));
        }
        return;
      }
      if (controller.signal.aborted || currentGeneration !== generation.current) return;
      if (result.kind !== 'read') {
        const retained = stateRef.current;
        if (retained?.kind === 'ready') {
          publish(Object.freeze({ ...retained, linkedSessionsPageState: 'failed' }));
        }
        return;
      }

      const admittedPage = buildTriageDetailSurfaceInputV1({
        selection: { entryRef, sourceInstanceId },
        instance: result.instance,
        observation,
        ...(detailData === undefined ? {} : { detailData }),
        ...(result.admittedReview === undefined ? {} : { admittedReview: result.admittedReview }),
        ...(result.reviewSkip === undefined ? {} : { reviewSkip: result.reviewSkip }),
        linkedSessions: result.linkedSessions,
        linkedSessionsHasMore: result.linkedSessionsNextCursor !== undefined,
      });
      if (admittedPage.kind !== 'admitted') {
        const retained = stateRef.current;
        if (retained?.kind === 'ready') {
          publish(Object.freeze({ ...retained, linkedSessionsPageState: 'failed' }));
        }
        return;
      }

      const retained = stateRef.current;
      if (retained?.kind !== 'ready') return;
      const seen = new Set(retained.linkedSessions.map((session) => session.sessionId));
      const appended = result.linkedSessions.filter((session) => !seen.has(session.sessionId));
      const accumulated = Object.freeze({
        ...retained,
        linkedSessions: Object.freeze([...retained.linkedSessions, ...appended]),
        linkedSessionsPageState: 'idle',
      });
      if (result.linkedSessionsAttention === true || isSpentTriageLinkedSessionCursorV1(
        spentLinkedSessionCursors.current,
        result.linkedSessionsNextCursor,
      )) {
        // Keep the confirmed links and let the existing page control retry
        // this cursor after an incomplete response or a cursor cycle.
        publish(Object.freeze({
          ...accumulated,
          linkedSessionsNextCursor: cursor,
          linkedSessionsPageState: 'failed',
        }));
        return;
      }
      if (result.linkedSessionsNextCursor === undefined) {
        const { linkedSessionsNextCursor: _completedCursor, ...completed } = accumulated;
        publish(Object.freeze(completed));
      } else {
        publish(Object.freeze({
          ...accumulated,
          linkedSessionsNextCursor: result.linkedSessionsNextCursor,
        }));
      }
    })();
  }, [detailData, entryRef, observation, publish, sourceInstanceId, sourceInstanceRowId, transport, readiness.pending, readiness.ready]);

  useEffect(() => {
    readPending.current = false;
    refreshAfterRead.current = false;
    readObservation.current = observation === undefined
      ? undefined
      : { version: observation.snapshot.version };
    if (entryRef === undefined || sourceInstanceId === undefined) {
      generation.current += 1;
      linkedSessionsController.current?.abort();
      setSettledRaw(null);
      publish(null);
      return undefined;
    }
    generation.current += 1;
    linkedSessionsController.current?.abort();
    spentLinkedSessionCursors.current.clear();
    setSettledRaw(null);
    const current = generation.current;
    const rowId = currentSourceInstanceRowId.current;
    const selection = { entryRef, sourceInstanceId, ...(rowId === undefined ? {} : { sourceInstanceRowId: rowId }) };
    const adopted = retryGeneration === 0 ? adoptPrefetchedDetailRead(hostApi, selection, refreshGeneration) : null;
    const controller = adopted?.controller ?? new AbortController();
    const retained = stateOwner.current === owner ? stateRef.current : null;
    const admission = currentReadiness.current;
    publish(
      retained?.kind === 'ready'
      && sameTriageEntryRefV1(retained.input.observation.entryRef, entryRef)
      && retained.input.instance.instance.sourceInstanceId === sourceInstanceId
        ? retained
        : !admission.pending && admission.ready === false ? UNREACHABLE : READING
    );
    if (adopted === null && (admission.pending || admission.ready === false)) return () => controller.abort();
    readPending.current = true;
    void (async () => {
      let result: TriageReadEntryDetailResultV1;
      let next: TriageEntryDetailStateV1;
      try {
        result = await (adopted !== null
          ? adopted.promise
          : transport.read({
              v: 1,
              entryRef,
              sourceInstanceId,
              ...(rowId === undefined ? {} : { sourceInstanceRowId: rowId }),
            }, { signal: controller.signal }));
        if (controller.signal.aborted || current !== generation.current) return;
        const latestObservation = currentObservation.current;
        if (latestObservation === undefined) {
          readPending.current = false;
          if (result.kind === 'unavailable') {
            publish(UNAVAILABLE);
          } else if (result.kind === 'invalidCaller') {
            publish(Object.freeze({ kind: 'unreachable', failure: new PluginError({ code: 'invalidCaller', retryable: false }) }));
          } else {
            setSettledRaw({ owner, entryRef, sourceInstanceId, result });
          }
          return;
        }
        readObservation.current = { version: latestObservation.snapshot.version };
        next = buildDetailStateFromResult(result, { selection, observation: latestObservation });
      } catch (error) {
        if (controller.signal.aborted || current !== generation.current) return;
        next = isPluginError(error) ? Object.freeze({ kind: 'unreachable', failure: error }) : UNREACHABLE;
      }
      if (controller.signal.aborted || current !== generation.current) return;
      readPending.current = false;
      // Ordinary source refresh retains already-loaded pages. An explicit relationship reread
      // must replace them: appending old rows would resurrect the link the user just removed.
      if (next.kind === 'unreachable'
        && next.failure?.code !== TRIAGE_SOURCE_RETIRED_CODE
        && stateRef.current?.kind === 'ready') {
        publish(Object.freeze({ ...stateRef.current, linkedSessionsPageState: 'failed' }));
      } else {
        publish(replaceLoadedLinkedSessionPages.current
          ? next
          : keepLoadedLinkedSessionPagesV1(stateRef.current, next));
      }
      if (next.kind === 'ready') replaceLoadedLinkedSessionPages.current = false;
      if (refreshAfterRead.current) {
        refreshAfterRead.current = false;
        setRetryGeneration((generation) => generation + 1);
      }
    })();
    return () => {
      controller.abort();
      readPending.current = false;
      linkedSessionsController.current?.abort();
    };
  }, [entryRef, hostApi, owner, publish, refreshGeneration, retryGeneration, sourceInstanceId, transport]);

  useEffect(() => {
    if (!active) return;
    const previous = readmissionRevision.current;
    readmissionRevision.current = { host: hostApi, requester: readiness.revision, sourceMachine: sourceMachine.revision };
    // Admission governs the next read. Withdrawing it must not cancel work
    // already admitted, and re-admission can use that still-pending read.
    if (previous.host !== hostApi || readiness.pending || readiness.ready === false || readPending.current) return;
    const failure = stateRef.current?.kind === 'unreachable' ? stateRef.current.failure : undefined;
    const sourceReadmitted = previous.sourceMachine !== sourceMachine.revision && sourceMachine.ready === true
      && !sourceMachine.pending && failure !== undefined && isMachineUnreachable(failure);
    if (previous.requester !== readiness.revision || sourceReadmitted) {
      setRetryGeneration((generation) => generation + 1);
    }
  }, [active, hostApi, readiness, sourceMachine]);

  useEffect(() => {
    if (!active || observation === undefined || readiness.pending || readiness.ready === false) return;
    // First observation arriving for an already-started/settled detail read composes locally without re-reading.
    if (readObservation.current === undefined) {
      readObservation.current = { version: snapshotVersion };
      return;
    }
    const previous = readObservation.current.version;
    if (previous === snapshotVersion) return;
    // Native status and field edits do not change Account connections or linked Sessions.
    if (previous !== undefined && snapshotVersion !== undefined && snapshotVersion === writtenVersion
      && previous === writtenFromVersion && snapshotVersion === previous + 1) {
      readObservation.current = { version: snapshotVersion };
      return;
    }
    // A genuine snapshot revision change also admits same-id connection metadata refreshes.
    // Finish the current Account read before acquiring that newer projection.
    if (readPending.current) refreshAfterRead.current = true;
    else setRetryGeneration((generation) => generation + 1);
  }, [active, snapshotVersion, readiness.pending, readiness.ready, writtenVersion, writtenFromVersion]);

  return useMemo(() => {
    if (entryRef === undefined || sourceInstanceId === undefined) return null;
    if (observation === undefined) {
      if (stateOwner.current !== owner) return READING;
      if (state?.kind === 'unavailable') return state;
      if (state?.kind === 'unreachable') return Object.freeze({ ...state, retry });
      return READING;
    }
    if (stateOwner.current !== owner) return READING;
    if (readiness.pending && state?.kind !== 'ready' && settledRaw === null) return READING;
    if (state?.kind === 'ready') {
      if (!sameTriageEntryRefV1(state.input.observation.entryRef, entryRef)
        || state.input.instance.instance.sourceInstanceId !== sourceInstanceId) return READING;
      const built = buildTriageDetailSurfaceInputV1({
        selection: { entryRef, sourceInstanceId },
        instance: state.input.instance,
        observation,
        ...(detailData === undefined ? {} : { detailData }),
        ...(state.input.admittedReview === undefined ? {} : { admittedReview: state.input.admittedReview }),
        ...(state.input.reviewSkip === undefined ? {} : { reviewSkip: state.input.reviewSkip }),
        linkedSessions: state.input.linkedSessions,
        linkedSessionsHasMore: state.input.linkedSessionsHasMore,
      });
      return built.kind === 'admitted'
        ? Object.freeze({ ...state, input: built.input, loadMoreLinkedSessions, refreshLinkedSessions: retry })
        : Object.freeze({ kind: 'refused' as const, reason: built.reason });
    }
    if (settledRaw !== null
      && settledRaw.owner === owner
      && sameTriageEntryRefV1(settledRaw.entryRef, entryRef)
      && settledRaw.sourceInstanceId === sourceInstanceId) {
      const composed = buildDetailStateFromResult(settledRaw.result, {
        selection: { entryRef, sourceInstanceId, ...(sourceInstanceRowId === undefined ? {} : { sourceInstanceRowId }) },
        observation,
        ...(detailData === undefined ? {} : { detailData }),
      });
      if (composed.kind === 'ready') {
        stateRef.current = composed;
        return Object.freeze({ ...composed, loadMoreLinkedSessions, refreshLinkedSessions: retry });
      }
      return composed.kind === 'unreachable' ? Object.freeze({ ...composed, retry }) : composed;
    }
    return state?.kind === 'unreachable' ? Object.freeze({ ...state, retry }) : state;
  }, [entryRef, owner, observation, detailData, sourceInstanceId, sourceInstanceRowId, loadMoreLinkedSessions, retry, state, settledRaw, readiness.pending]);
}
