import * as React from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { createCoalescedScheduler } from '@happier-dev/plugin-sdk/async';
import type { PluginUiHostApi, SessionStateV1 } from '@happier-dev/plugin-sdk/ui';

import { usePluginHostApi, usePluginHostApiResourceActive } from './context.js';

/**
 * One mounted read of a Session's live state.
 *
 * - `loading`: the first read has not settled.
 * - `ready`: `state` is the current host snapshot.
 * - `missing`: the Session does not exist or this Account cannot access it.
 * - `unavailable`: the read failed; `retryable` preserves the host's recovery fact.
 * - `unsupported`: the mounted host does not advertise `readSession`.
 */
export type SessionStateReadV1<T = SessionStateV1> = Readonly<{
  status: 'loading' | 'ready' | 'missing' | 'unavailable' | 'unsupported';
  state: T | null;
  /** Present for a failed read; known absence is `missing`, not a failed read. */
  retryable?: boolean;
}>;

const LOADING: SessionStateReadV1<never> = Object.freeze({ status: 'loading', state: null });
const MISSING: SessionStateReadV1<never> = Object.freeze({ status: 'missing', state: null });
const UNAVAILABLE: SessionStateReadV1<never> = Object.freeze({ status: 'unavailable', state: null, retryable: true });
const NON_RETRYABLE: SessionStateReadV1<never> = Object.freeze({ status: 'unavailable', state: null, retryable: false });
const UNSUPPORTED: SessionStateReadV1<never> = Object.freeze({ status: 'unsupported', state: null });

export type SessionStatesReadV1<T = SessionStateV1> = Readonly<{
  sessions: ReadonlyMap<string, SessionStateReadV1<T>>;
  refresh(): void;
}>;

type SessionProjectionOptions = Pick<NonNullable<Parameters<PluginUiHostApi['readSession']>[1]>, 'includeActivity' | 'includeArchivedStop' | 'includeWaitingAnswer'>;
type SessionStatesOptions = SessionProjectionOptions & Readonly<{
  taskClaimRunIdsBySession?: ReadonlyMap<string, readonly string[]>;
}>;

const selectSessionState = (state: SessionStateV1) => state;

/**
 * Read and follow the live state of one Session — typically one linked to this
 * plugin's own entry — through the mounted host.
 *
 * The host's `readSession` stays the one snapshot authority: this hook reads
 * once, observes `watchSession` invalidations, and re-reads on each. It keeps
 * the last snapshot while a re-read is in flight, never polls, persists
 * nothing, and retires its watch on unmount or when `sessionId` changes. Host
 * inactivity pauses reads and watches while retaining the snapshot; resuming
 * activity re-reads it. Providers without an activity fact remain live. A host
 * that serves reads but not watches yields a truthful one-shot snapshot.
 */
export function useSessionState(sessionId: string | null, options?: SessionProjectionOptions): SessionStateReadV1;
export function useSessionState<T>(
  sessionId: string | null, options: SessionProjectionOptions & Readonly<{ select(state: SessionStateV1): T }>,
): SessionStateReadV1<T>;
export function useSessionState<T>(
  sessionId: string | null, options?: SessionProjectionOptions & Readonly<{ select?(state: SessionStateV1): T }>,
): SessionStateReadV1<T | SessionStateV1> {
  const ids = React.useMemo(() => sessionId === null ? [] : [sessionId], [sessionId]);
  return useSessionStates<T | SessionStateV1>(ids, {
    includeActivity: options?.includeActivity, includeArchivedStop: options?.includeArchivedStop, includeWaitingAnswer: options?.includeWaitingAnswer,
    select: options?.select ?? selectSessionState,
  }).sessions.get(sessionId ?? '') ?? MISSING;
}

/**
 * Read and follow a set of Sessions through the same mounted lifecycle as
 * `useSessionState`. Repeated ids share one read/watch; input order has no
 * meaning. This is a mount-local projection, with no polling or persistence.
 * An optional stable selector narrows the serializable facts this consumer
 * follows; changes outside that projection do not publish a new snapshot.
 * Set `includeActivity: false` when that projection does not need latestActivity;
 * the host then skips transcript-tail reads and transcript-only invalidations.
 */
export function useSessionStates(sessionIds: readonly string[], options?: SessionStatesOptions): SessionStatesReadV1;
export function useSessionStates<T>(
  sessionIds: readonly string[], options: SessionStatesOptions & Readonly<{ select(state: SessionStateV1): T }>,
): SessionStatesReadV1<T>;
export function useSessionStates<T>(
  sessionIds: readonly string[], options?: SessionStatesOptions & Readonly<{ select?(state: SessionStateV1): T }>,
): SessionStatesReadV1<T | SessionStateV1> {
  const host = usePluginHostApi();
  const active = usePluginHostApiResourceActive();
  const methods = host.version().methods;
  const canRead = methods.includes('readSession');
  const canWatch = methods.includes('watchSession');
  const nextIds = Array.from(new Set(sessionIds)).sort();
  const stableIdsRef = React.useRef<readonly string[]>(nextIds);
  if (
    stableIdsRef.current.length !== nextIds.length
    || stableIdsRef.current.some((id, index) => id !== nextIds[index])
  ) {
    stableIdsRef.current = nextIds;
  }
  const ids = stableIdsRef.current;
  const select = options?.select;
  const includeActivity = options?.includeActivity;
  const includeArchivedStop = options?.includeArchivedStop;
  const includeWaitingAnswer = options?.includeWaitingAnswer;
  const taskClaimRunIdsBySession = options?.taskClaimRunIdsBySession;
  type Read = SessionStateReadV1<T | SessionStateV1>;
  const [reads, setReads] = React.useState<ReadonlyMap<string, Read>>(() => new Map());
  const snapshots = React.useRef(new Map<string, Read>());
  const readers = React.useRef(new Map<string, { claimKey: string; stop: () => void }>());
  const [demand, setDemand] = React.useState(0);
  const refresh = React.useCallback(() => setDemand((value) => value + 1), []);
  const previousHost = React.useRef(host);
  const previousSelect = React.useRef(select);

  // Only a change to the read's context (or a deliberate refresh) retires the
  // entire set. A virtualized list changing membership reconciles below.
  React.useEffect(() => {
    const activeReaders = readers.current;
    const currentReads = snapshots.current;
    const retain = previousHost.current === host && previousSelect.current === select;
    previousHost.current = host;
    previousSelect.current = select;
    let pruned = false;
    for (const [id, read] of currentReads) {
      if (!retain || !canRead || read.status !== 'ready') {
        currentReads.delete(id);
        pruned = true;
      }
    }
    if (pruned) setReads(new Map(currentReads));
    return () => {
      for (const { stop } of activeReaders.values()) stop();
      activeReaders.clear();
    };
  }, [active, canRead, canWatch, demand, host, includeActivity, includeArchivedStop, includeWaitingAnswer, select]);

  React.useEffect(() => {
    const activeReaders = readers.current;
    const currentReads = snapshots.current;
    const claims = new Map(ids.map(id => [id, JSON.stringify([...new Set(taskClaimRunIdsBySession?.get(id))].sort())]));
    let pruned = false;
    for (const [id, { stop, claimKey }] of activeReaders) {
      if (claims.get(id) === claimKey) continue;
      stop();
      activeReaders.delete(id);
      if (claims.has(id) && currentReads.delete(id)) pruned = true;
    }
    for (const id of currentReads.keys()) {
      if (!claims.has(id)) {
        currentReads.delete(id);
        pruned = true;
      }
    }
    if (pruned) setReads(new Map(currentReads));
    if (!active || !canRead) return;
    for (const [sessionId, claimKey] of claims) {
      if (activeReaders.has(sessionId)) continue;
      const taskClaimRunIds = taskClaimRunIdsBySession?.get(sessionId);
      const projection = { includeActivity, includeArchivedStop, includeWaitingAnswer, taskClaimRunIds };
      const cancellation = new AbortController();
      let subscription: Readonly<{ dispose(): void }> | undefined;
      let snapshotSettled = false;
      const publish = (read: Read): void => {
        if (cancellation.signal.aborted) return;
        // A watch can invalidate on fields the selector omits. Keep the published
        // snapshot if the facts this consumer reads are equal.
        const previous = currentReads.get(sessionId);
        if (previous !== undefined && sameSessionRead(previous, read)) return;
        currentReads.set(sessionId, read);
        setReads(new Map(currentReads));
      };
      const refresh = async (): Promise<void> => {
        if (cancellation.signal.aborted) return;
        try {
          const state = await host.readSession(sessionId, { signal: cancellation.signal, ...projection });
          publish(state ? Object.freeze({ status: 'ready', state: select === undefined ? state : select(state) }) : MISSING);
        } catch (error) {
          publish(isPluginError(error) && !error.retryable ? NON_RETRYABLE : UNAVAILABLE);
        } finally {
          snapshotSettled = true;
        }
      };
      const scheduler = createCoalescedScheduler({ drain: refresh });
      activeReaders.set(sessionId, { claimKey, stop: () => {
        cancellation.abort();
        scheduler.dispose();
        subscription?.dispose();
      } });
      if (!canWatch) {
        scheduler.trigger();
        continue;
      }
      void (async () => {
        try {
          const established = await host.watchSession(sessionId, () => {
            // A terminated watch establishes no snapshot fact. Read once to distinguish
            // terminal absence from a failed read, without reopening the watch or polling.
            scheduler.trigger();
          }, { signal: cancellation.signal, ...projection });
          if (cancellation.signal.aborted) {
            established.dispose();
            return;
          }
          subscription = established;
          // Reconcile a snapshot already delivered while the watch was still opening.
          if (snapshotSettled) scheduler.trigger();
        } catch {
          // The independent read reports an unreachable Session.
        }
      })();
      // A pending watch must not hold up the first snapshot.
      scheduler.trigger();
    }

    // The key encodes the deduplicated set, so equivalent input arrays do not
    // retire and recreate the host subscriptions.
  }, [active, canRead, canWatch, demand, host, ids, includeActivity, includeArchivedStop, includeWaitingAnswer, select, taskClaimRunIdsBySession]);

  const sessions = React.useMemo(() => new Map(ids.map((id) => [
    id, reads.get(id) ?? (canRead ? LOADING : UNSUPPORTED),
  ])), [canRead, ids, reads]);
  return React.useMemo(() => ({ sessions, refresh }), [refresh, sessions]);
}

function sameSerializableValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left === 'number' && typeof right === 'number') {
    return (left === 0 && right === 0) || (Number.isNaN(left) && Number.isNaN(right));
  }
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      const l = left[i] === undefined ? null : left[i];
      const r = right[i] === undefined ? null : right[i];
      if (!sameSerializableValue(l, r)) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  let leftDefined = 0;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;
    const lv = leftRecord[key];
    if (lv === undefined) continue;
    leftDefined += 1;
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
    const rv = rightRecord[key];
    if (rv === undefined || !sameSerializableValue(lv, rv)) return false;
  }
  const rightKeys = Object.keys(rightRecord);
  let rightDefined = 0;
  for (let i = 0; i < rightKeys.length; i += 1) {
    if (rightRecord[rightKeys[i]!] !== undefined) rightDefined += 1;
  }
  return leftDefined === rightDefined;
}

/**
 * Whether two reads say the same thing. A Session state is the host's plain serializable projection,
 * compared structurally so unchanged watch invalidations allocate no serialized strings.
 */
function sameSessionRead<T>(left: SessionStateReadV1<T>, right: SessionStateReadV1<T>): boolean {
  if (left === right) return true;
  if (left.status !== right.status) return false;
  if (left.retryable !== right.retryable) return false;
  if (left.state === right.state) return true;
  return left.state !== null && right.state !== null && sameSerializableValue(left.state, right.state);
}
