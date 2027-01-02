import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readPieceAgentFacts, resolvePieceGroup, type PieceAgentFacts, type PieceGroup, type PieceGroupInput } from '@happier-dev/plugin-ui/components';
import { usePluginHostApi, useSessionStates, usePluginUiEphemeralSharedScope, type PluginUiEphemeralSharedScope, type SessionStateReadV1 } from '@happier-dev/plugin-ui';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import { readTodoClaimedSessionIdV1, selectTodoStatusSessionsV1 } from '@happier-dev/plugin-sdk/protocol';
import { throwIfAborted } from '@happier-dev/plugin-sdk/async';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { triageEntryRowKey } from '../../projection/listWindow.js';
import type { InternalTaskListProjection, TriageReleasedTaskClaimV1 } from '../../internalTasks/listProjection.js';
import { INTERNAL_TASK_DATA_UNAVAILABLE_V1 } from '../../internalTasks/failure.js';
import { readTriageTaskClaimActivityV1, readTriageTaskClaimReleaseV1, type TriageTaskClaimActivityV1 } from '../../internalTasks/claimRelease.js';
import { readTriageTaskWorkerStopWord, type TriageAgentStateV1 } from '../detail/agentState.js';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1, TriageReadSourceSessionLinksActionResultV1Schema, normalizeTriageSourceSessionLinksCoverageV1 } from '../../actions/sessionLinksProtocol.js';

const EMPTY_SESSION_IDS: readonly string[] = Object.freeze([]);
const TRIAGE_LIST_SESSION_LINKS_SHARED_KEY_V1 = 'triage.list-session-links.v1';

type LinksByEntry = ReadonlyMap<string, readonly string[]>;
type LinkRead = Readonly<{ owner: PluginUiEphemeralSharedScope | null; links: LinksByEntry;
  status: 'reading' | 'ready' | 'unavailable'; linkedReadFailed: boolean }>;

type SharedEntryReadResult = Readonly<{ complete: boolean; links: readonly string[] }>;

type SharedSessionLinksState = {
  completed: Readonly<{ readKey: string; links: LinksByEntry }> | null;
  inFlight: Readonly<{ readKey: string; promise: Promise<LinksByEntry> }> | null;
  entryCompleted: Map<string, Readonly<{ acquisitionKey: string; complete: boolean; links: readonly string[] }>>;
  entryInFlight: Map<string, Readonly<{ acquisitionKey: string; promise: Promise<SharedEntryReadResult> }>>;
  controllers: Set<AbortController>;
};

function entryAcquisitionKeyFor(
  sourceInstanceId: string | undefined,
  sourceAcquisitions: Readonly<Partial<Record<string, unknown>>> | undefined,
  fallbackAcquisition: unknown,
): string {
  const value = sourceInstanceId !== undefined && sourceAcquisitions?.[sourceInstanceId] !== undefined
    ? sourceAcquisitions[sourceInstanceId]
    : fallbackAcquisition ?? null;
  return JSON.stringify(value);
}

function acquireSharedSessionLinksState(owner: PluginUiEphemeralSharedScope | null): Readonly<{
  state: SharedSessionLinksState | null;
  release(): void;
}> {
  if (owner === null) return { state: null, release() {} };
  const lease = owner.acquire<SharedSessionLinksState>(
    TRIAGE_LIST_SESSION_LINKS_SHARED_KEY_V1,
    () => {
      const controllers = new Set<AbortController>();
      return {
        value: {
          completed: null,
          inFlight: null,
          entryCompleted: new Map(),
          entryInFlight: new Map(),
          controllers,
        },
        retainWhenIdle: true,
        dispose() {
          for (const controller of controllers) controller.abort();
          controllers.clear();
        },
      };
    },
  );
  if (lease === null || lease === undefined) return { state: null, release() {} };
  return { state: lease.value, release: () => lease.release() };
}

/** Produce the keyed Session-id projection against its admitted baseline. */
function projectLinkRead(previous: LinkRead, owner: LinkRead['owner'], links: LinksByEntry,
  status: LinkRead['status'], linkedReadFailed = false): LinkRead {
  const baseline = previous.owner === owner ? previous.links : undefined;
  const projected = new Map<string, readonly string[]>();
  let unchanged = baseline !== undefined && baseline.size === links.size;
  for (const [key, sessions] of links) {
    const retained = baseline?.get(key);
    const same = retained !== undefined && retained.length === sessions.length
      && sessions.every((sessionId, index) => sessionId === retained[index]);
    projected.set(key, same ? retained : sessions);
    if (!same) unchanged = false;
  }
  const value = unchanged && baseline !== undefined ? baseline : projected;
  return previous.owner === owner && previous.status === status && previous.links === value
    && previous.linkedReadFailed === linkedReadFailed
    ? previous : { owner, links: value, status, linkedReadFailed };
}

type AgentStateWithTaskFacts = TriageAgentStateV1 & Pick<SessionStateV1, 'sessionId' | 'taskClaimFacts' | 'runtime'>
  & Readonly<{ pieceFacts: PieceAgentFacts }>;
export type TriageListSessionReads = ReadonlyMap<string, SessionStateReadV1<AgentStateWithTaskFacts>>;

export function selectAgentState(state: SessionStateV1): AgentStateWithTaskFacts {
  const workerStopWord = readTriageTaskWorkerStopWord(state);
  return {
    sessionId: state.sessionId,
    lifecycle: state.lifecycle,
    runtime: state.runtime,
    operational: state.operational,
    workStatus: { state: state.workStatus.state, bucket: state.workStatus.bucket, tone: state.workStatus.tone },
    ...(workerStopWord === undefined ? {} : { workerStopWord }),
    pieceFacts: readPieceAgentFacts({ ...state.workStatus, settled: state.settled }),
    ...(state.agent === undefined ? {} : { agent: state.agent }),
    ...(state.taskClaimFacts === undefined ? {} : { taskClaimFacts: state.taskClaimFacts }),
  };
}

export function readTriageStartedTaskGroup(
  taker: AgentStateWithTaskFacts | undefined,
  readiness: PieceGroupInput['readiness'],
): PieceGroup | null {
  if (taker === undefined) return null;
  const failed = taker.lifecycle === 'failed' || taker.operational === 'failed';
  const stopped = taker.workerStopWord !== undefined;
  return resolvePieceGroup({
    state: 'started',
    readiness,
    ...taker.pieceFacts,
    questionWaiting: taker.taskClaimFacts?.questionPending === true
      || taker.operational === 'permission_required' || taker.operational === 'action_required',
    lastAttempt: failed ? 'failed' : stopped ? 'stopped' : undefined,
  });
}

/** Only the Agents lens says what a Session is about, so a renamed Session re-renders no other list. */
function selectAgentStateWithTitle(state: SessionStateV1): AgentStateWithTaskFacts {
  return { ...selectAgentState(state), ...(state.title === undefined ? {} : { title: state.title }) };
}

/**
 * One mounted list join: the composed relation Action supplies relationships,
 * and the host's shared Session hook supplies current Work facts. Acquisition is
 * relation-addressed once for the demanded window, never placed on each
 * row. Only selected relations are read; no entry detail bodies are acquired.
 */
export function useTriageListSessionActivityV1(input: Readonly<{
  entryRefs: readonly TriageEntryRefV1[];
  /** Moves once per list pass that read (`TriageListWindowSnapshotV1.passes`); each move re-reads the links once. */
  acquisition: unknown;
  /** Per-source pass numbers (`TriageListWindowSnapshotV1.sourcePasses`); when present, each entry keys on its own source's pass. */
  sourceAcquisitions?: Readonly<Partial<Record<string, unknown>>>;
  active: boolean;
  /** Pause requested link reads while detail is open. Admitted projection links still apply. */
  pauseLinkReads?: boolean;
  /** The list says what each Session is about (the Agents lens). */
  withSessionTitle?: boolean;
  /** A readiness filter can use claim facts even for Tasks outside the displayed window. */
  observeClaimRelease?: boolean;
  matchesClaimEntry?: (entryRef: TriageEntryRefV1) => boolean;
  /** The list winner's selected connection, independent of relation ownership. */
  sourceInstanceIds?: ReadonlyMap<string, string>;
  taskProjection?: InternalTaskListProjection;
  refreshList?: () => void;
}>): Readonly<{
  /** The Session states that speak for each listed entry, by row key. */
  agentStates: ReadonlyMap<string, readonly TriageAgentStateV1[]>;
  /** Relationship truth survives unreadable or stopped Session activity. */
  linkedSessions: LinksByEntry;
  sessionReads: TriageListSessionReads;
  readStoppedTaskWorker(key: string, readiness: PieceGroupInput['readiness']): TriageAgentStateV1 | undefined;
  releasedClaims: ReadonlyMap<string, TriageReleasedTaskClaimV1>;
  /** Use only children from the caller's authorized relations. Undefined means no admitted claim observation. */
  readClaimActivity(entryRef: TriageEntryRefV1): Readonly<{
    claim: NonNullable<InternalTaskListProjection['entries'][number]['claim']>;
    activity: TriageTaskClaimActivityV1;
  }> | undefined;
  linksStatus: LinkRead['status'];
  incomplete: boolean;
  unavailable: boolean;
  unreachable: boolean;
  retry(): void;
}> {
  const host = usePluginHostApi();
  const owner = usePluginUiEphemeralSharedScope();
  const keys = useMemo(() => input.entryRefs.map(triageEntryRowKey).sort(), [input.entryRefs]);
  const keysIdentity = useMemo(() => JSON.stringify(keys), [keys]);
  const sourceInstanceIdsSignature = useMemo(() => {
    if (input.sourceInstanceIds === undefined || input.sourceInstanceIds.size === 0) return '';
    return JSON.stringify(keys.map((key) => [key, input.sourceInstanceIds?.get(key) ?? null]));
  }, [keys, input.sourceInstanceIds]);
  // Only task-projection entries belonging to this displayed window affect the link read;
  // unrelated taskProjection object churn (e.g. PRs & Issues list) must not re-fetch source links.
  const relevantTaskProjectionSignature = useMemo(() => {
    const projection = input.taskProjection;
    if (projection === undefined || keys.length === 0) return '';
    const keySet = new Set(keys);
    const matchingEntries: Array<readonly [string, InternalTaskListProjection['entries'][number]['result']]> = [];
    const matchingKeySet = new Set<string>();
    for (const entry of projection.entries) {
      const entryKey = triageEntryRowKey(entry.entryRef);
      if (!keySet.has(entryKey)) continue;
      matchingEntries.push([entryKey, entry.result]);
      matchingKeySet.add(entryKey);
    }
    const hasMissingFromTaskSource = keys.some(
      (key) => input.sourceInstanceIds?.get(key) === projection.sourceInstanceId
        && !matchingKeySet.has(key),
    );
    if (matchingEntries.length === 0 && !hasMissingFromTaskSource) return '';
    return JSON.stringify([
      projection.sourceInstanceId,
      hasMissingFromTaskSource ? projection.failure ?? null : null,
      matchingEntries,
    ]);
  }, [input.taskProjection, input.sourceInstanceIds, keys]);
  const effectiveAcquisitionsSignature = useMemo(() => {
    if (input.sourceAcquisitions === undefined) return JSON.stringify(input.acquisition ?? null);
    return JSON.stringify(keys.map((key) => [
      key,
      entryAcquisitionKeyFor(input.sourceInstanceIds?.get(key), input.sourceAcquisitions, input.acquisition),
    ]));
  }, [keys, input.sourceInstanceIds, input.sourceAcquisitions, input.acquisition]);
  const readKey = useMemo(
    () => JSON.stringify([effectiveAcquisitionsSignature, keysIdentity, sourceInstanceIdsSignature, relevantTaskProjectionSignature]),
    [effectiveAcquisitionsSignature, keysIdentity, sourceInstanceIdsSignature, relevantTaskProjectionSignature],
  );
  const entryRefsRef = useRef(input.entryRefs);
  entryRefsRef.current = input.entryRefs;
  const sourceInstanceIdsRef = useRef(input.sourceInstanceIds);
  sourceInstanceIdsRef.current = input.sourceInstanceIds;
  const sourceAcquisitionsRef = useRef(input.sourceAcquisitions);
  sourceAcquisitionsRef.current = input.sourceAcquisitions;
  const taskProjectionRef = useRef(input.taskProjection);
  taskProjectionRef.current = input.taskProjection;
  const completedReadRef = useRef<Readonly<{ owner: PluginUiEphemeralSharedScope | null; readKey: string; demand: number; links: LinksByEntry }> | null>(null);
  const localEntryStateRef = useRef<SharedSessionLinksState | null>(null);
  if (localEntryStateRef.current === null) {
    localEntryStateRef.current = {
      completed: null,
      inFlight: null,
      entryCompleted: new Map(),
      entryInFlight: new Map(),
      controllers: new Set(),
    };
  }
  const [read, setRead] = useState<LinkRead>({ owner, links: new Map(), status: 'reading', linkedReadFailed: false });
  const [demand, setDemand] = useState(0);

  useEffect(() => {
    if (!input.active) return;
    if (keys.length === 0) {
      setRead((previous) => (previous.owner === owner && previous.status === 'ready' && previous.links.size === 0
        ? previous
        : { owner, links: new Map(), status: 'ready', linkedReadFailed: false }));
      return;
    }
    const sharedLease = acquireSharedSessionLinksState(owner);
    const shared = sharedLease.state;
    // Reuse a completed read for the exact same (owner, acquisition pass, window keys, source instances,
    // relevant task projection) unless the user explicitly requested a retry (`demand` advanced).
    const localMatch = completedReadRef.current?.owner === owner
      && completedReadRef.current.readKey === readKey
      && completedReadRef.current.demand === demand
      ? completedReadRef.current.links : null;
    const sharedMatch = demand === 0 && shared?.completed?.readKey === readKey
      ? shared.completed.links : null;
    const retainedLinks = localMatch ?? sharedMatch;
    if (retainedLinks !== null) {
      setRead((previous) => projectLinkRead(previous, owner, retainedLinks, 'ready'));
      return () => sharedLease.release();
    }
    const cancellation = new AbortController();
    const entries = new Map(entryRefsRef.current.map((entryRef) => [triageEntryRowKey(entryRef), entryRef]));
    if (input.pauseLinkReads !== true) {
      // Links already read stay the answer while they are re-read (last known good); only a read that has not
      // answered yet, or one that failed, says it is reading.
      setRead((previous) => previous.owner !== owner ? { owner, links: new Map(), status: 'reading', linkedReadFailed: false }
        : (previous.status === 'ready' || previous.status === 'reading'
          ? previous
          : { ...previous, status: 'reading' }));
    }
    void (async () => {
      const links = new Map<string, string[]>();
      // Null means the batch itself could not be read. A parsed batch instead
      // identifies the exact entries whose relationship coverage is incomplete.
      let failedEntries: ReadonlySet<string> | null = null;
      let performedRead = false;
      try {
        if (input.pauseLinkReads !== true && demand === 0 && shared?.inFlight?.readKey === readKey) {
          const joined = await shared.inFlight.promise;
          throwIfAborted(cancellation.signal);
          completedReadRef.current = { owner, readKey, demand, links: joined };
          setRead((previous) => projectLinkRead(previous, owner, joined, 'ready'));
          return;
        }
        const currentTaskProjection = taskProjectionRef.current;
        const currentSourceInstanceIds = sourceInstanceIdsRef.current;
        const admitted = new Map(currentTaskProjection?.entries.map(entry => [triageEntryRowKey(entry.entryRef), entry]));
        const projected: Array<InternalTaskListProjection['entries'][number]> = [];
        const selected: Array<Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId?: string }>> = [];
        for (const entryRef of entries.values()) {
          const sourceInstanceId = currentSourceInstanceIds?.get(triageEntryRowKey(entryRef));
          const entry = admitted.get(triageEntryRowKey(entryRef));
          if (entry !== undefined) projected.push(entry);
          else if (sourceInstanceId !== undefined && sourceInstanceId === currentTaskProjection?.sourceInstanceId) {
            projected.push({ entryRef, result: { kind: 'failed' as const, links: [], lanes: [{ source: entryRef.source,
              sourceInstanceId, displayLabel: sourceInstanceId, kindIds: [entryRef.kindId], health: { kind: 'failed' as const,
                failure: currentTaskProjection.failure ?? INTERNAL_TASK_DATA_UNAVAILABLE_V1 } }] } });
          } else selected.push({ entryRef, ...(sourceInstanceId === undefined ? {} : { sourceInstanceId }) });
        }
        const deferred = input.pauseLinkReads === true && selected.length > 0;
        if (deferred && projected.length === 0) return;
        const runRead = async (): Promise<LinksByEntry> => {
          const entryState = shared ?? localEntryStateRef.current!;
          const currentSourceAcquisitions = sourceAcquisitionsRef.current;
          const entryScopeKey = (entryRef: TriageEntryRefV1, sourceInstanceId?: string) =>
            JSON.stringify([triageEntryRowKey(entryRef), sourceInstanceId ?? null]);
          const incomplete = new Set<string>();
          for (const entry of projected) {
            performedRead = true;
            const relation = normalizeTriageSourceSessionLinksCoverageV1(entry.result);
            const key = triageEntryRowKey(entry.entryRef);
            if (!entries.has(key)) throw new Error('triage:sessionLinks:unexpectedEntry');
            if (relation.kind === 'complete' || relation.links.length > 0) {
              links.set(key, Array.from(new Set(relation.links.map(link => link.sessionId))));
            }
            if (relation.kind !== 'complete') incomplete.add(key);
          }

          const joinedPromises: Array<readonly [string, Promise<SharedEntryReadResult>]> = [];
          const missing: Array<Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId?: string }>> = [];
          const missingAcquisitionByScopeKey = new Map<string, string>();
          const canReusePerEntry = demand === 0;
          for (const selection of deferred ? [] : selected) {
            const key = triageEntryRowKey(selection.entryRef);
            const scopeKey = entryScopeKey(selection.entryRef, selection.sourceInstanceId);
            const entryAcqKey = entryAcquisitionKeyFor(selection.sourceInstanceId, currentSourceAcquisitions, input.acquisition);
            if (canReusePerEntry) {
              const cached = entryState.entryCompleted.get(scopeKey);
              if (cached !== undefined && cached.acquisitionKey === entryAcqKey) {
                if (cached.complete || cached.links.length > 0) links.set(key, [...cached.links]);
                if (!cached.complete) incomplete.add(key);
                continue;
              }
              const existing = entryState.entryInFlight.get(scopeKey);
              if (existing !== undefined && existing.acquisitionKey === entryAcqKey) {
                performedRead = true;
                joinedPromises.push([key, existing.promise]);
                continue;
              }
            }
            missing.push(selection);
            missingAcquisitionByScopeKey.set(scopeKey, entryAcqKey);
          }

          let missingPromise: Promise<ReadonlyMap<string, SharedEntryReadResult>> | null = null;
          if (missing.length > 0) {
            performedRead = true;
            const batchController = new AbortController();
            entryState.controllers.add(batchController);
            const signal = canReusePerEntry ? batchController.signal : cancellation.signal;
            const batchPromise = (async (): Promise<ReadonlyMap<string, SharedEntryReadResult>> => {
              try {
                const result = TriageReadSourceSessionLinksActionResultV1Schema.parse(await host.executeAction(
                  TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1,
                  { v: 1, entries: missing },
                  { signal },
                ));
                if (result.kind !== 'entries') throw new Error('triage:sessionLinks:invalidBatchResult');
                const byKey = new Map<string, SharedEntryReadResult>();
                const missingKeys = new Set(missing.map(item => triageEntryRowKey(item.entryRef)));
                const sourceByKey = new Map(missing.map(item => [triageEntryRowKey(item.entryRef), item.sourceInstanceId] as const));
                for (const entry of result.entries) {
                  const relation = normalizeTriageSourceSessionLinksCoverageV1(entry.result);
                  const key = triageEntryRowKey(entry.entryRef);
                  if (!missingKeys.has(key)) throw new Error('triage:sessionLinks:unexpectedEntry');
                  const deduped = Array.from(new Set(relation.links.map(link => link.sessionId)));
                  const complete = relation.kind === 'complete';
                  byKey.set(key, { complete, links: deduped });
                  const scopeKey = entryScopeKey(entry.entryRef, sourceByKey.get(key));
                  const entryAcqKey = missingAcquisitionByScopeKey.get(scopeKey);
                  if (entryAcqKey !== undefined) {
                    const currentInFlight = entryState.entryInFlight.get(scopeKey);
                    if (currentInFlight === undefined || currentInFlight.acquisitionKey === entryAcqKey) {
                      entryState.entryCompleted.set(scopeKey, { acquisitionKey: entryAcqKey, complete, links: deduped });
                    }
                  }
                }
                if (result.entries.length !== missing.length) throw new Error('triage:sessionLinks:incomplete');
                return byKey;
              } catch (error) {
                if (!signal.aborted) {
                  for (const selection of missing) {
                    const scopeKey = entryScopeKey(selection.entryRef, selection.sourceInstanceId);
                    const entryAcqKey = missingAcquisitionByScopeKey.get(scopeKey);
                    if (entryAcqKey === undefined) continue;
                    const existingCompleted = entryState.entryCompleted.get(scopeKey);
                    if (existingCompleted !== undefined && existingCompleted.acquisitionKey === entryAcqKey) continue;
                    const currentInFlight = entryState.entryInFlight.get(scopeKey);
                    if (currentInFlight === undefined || currentInFlight.acquisitionKey === entryAcqKey) {
                      entryState.entryCompleted.set(scopeKey, { acquisitionKey: entryAcqKey, complete: false, links: [] });
                    }
                  }
                }
                throw error;
              } finally {
                entryState.controllers.delete(batchController);
              }
            })();
            missingPromise = batchPromise;
            if (canReusePerEntry) {
              for (const selection of missing) {
                const key = triageEntryRowKey(selection.entryRef);
                const scopeKey = entryScopeKey(selection.entryRef, selection.sourceInstanceId);
                const entryAcqKey = missingAcquisitionByScopeKey.get(scopeKey)!;
                const perEntryPromise = batchPromise.then(
                  (byKey) => byKey.get(key) ?? { complete: false, links: [] },
                );
                entryState.entryInFlight.set(scopeKey, { acquisitionKey: entryAcqKey, promise: perEntryPromise });
                void perEntryPromise.finally(() => {
                  if (entryState.entryInFlight.get(scopeKey)?.promise === perEntryPromise) {
                    entryState.entryInFlight.delete(scopeKey);
                  }
                }).catch(() => {});
              }
            }
          }

          const [joinedResults, missingResults] = await Promise.all([
            Promise.all(joinedPromises.map(async ([key, entryPromise]) => [key, await entryPromise] as const)),
            missingPromise ?? Promise.resolve(null),
          ]);
          for (const [key, entryResult] of joinedResults) {
            if (entryResult.complete || entryResult.links.length > 0) links.set(key, [...entryResult.links]);
            if (!entryResult.complete) incomplete.add(key);
          }
          if (missingResults !== null) {
            for (const [key, entryResult] of missingResults) {
              if (entryResult.complete || entryResult.links.length > 0) links.set(key, [...entryResult.links]);
              if (!entryResult.complete) incomplete.add(key);
            }
          }
          failedEntries = incomplete;
          if (incomplete.size > 0) throw new Error('triage:sessionLinks:incomplete');
          return links;
        };
        const promise = runRead();
        if (!deferred && shared !== null) shared.inFlight = { readKey, promise };
        let resolved: LinksByEntry;
        try {
          resolved = await promise;
        } finally {
          if (shared?.inFlight?.promise === promise) shared.inFlight = null;
        }
        throwIfAborted(cancellation.signal);
        if (deferred) {
          // Apply the projected answers without marking the deferred requests complete.
          setRead(previous => previous.owner === owner
            ? projectLinkRead(previous, owner, new Map([...previous.links, ...resolved]), previous.status, previous.linkedReadFailed)
            : projectLinkRead(previous, owner, resolved, 'reading'));
          return;
        }
        completedReadRef.current = { owner, readKey, demand, links: resolved };
        if (shared !== null) shared.completed = { readKey, links: resolved };
        setRead(previous => projectLinkRead(previous, owner, resolved, 'ready'));
      } catch (error) {
        if (cancellation.signal.aborted) return;
        if (performedRead) {
          host.diagnostic({
            code: 'triage_session_links_read_unavailable', severity: 'warning',
            message: error instanceof Error ? error.message : 'Session links could not be read',
            ...(isPluginError(error) ? { details: { code: error.code, retryable: error.retryable } } : {}),
          });
        }
        setRead((previous) => {
          // Failed enumeration makes no absence claim. Keep prior links and
          // the pages that did answer, with incompleteness visible to the reader.
          const retained = new Map(previous.owner === owner ? [...previous.links].filter(([key]) => entries.has(key)) : []);
          for (const [key, sessions] of links) {
            retained.set(key, sessions);
          }
          const linkedReadFailed = Array.from(retained).some(([key, sessions]) => sessions.length > 0
            && (failedEntries === null || failedEntries.has(key)));
          return projectLinkRead(previous, owner, retained, 'unavailable', linkedReadFailed);
        });
      }
    })();
    return () => {
      cancellation.abort();
      sharedLease.release();
    };
    // readKey encodes the exact acquisition pass, window membership, selected source instances,
    // and relevant task-projection entries; unrelated render/projection churn does not re-read.
  }, [owner, demand, host, input.active, input.pauseLinkReads, readKey]);

  const currentRead = read.owner === owner ? read : { owner, links: new Map<string, readonly string[]>(),
    status: 'reading' as const, linkedReadFailed: false };

  const observedClaims = useMemo(() => {
    const claims = new Map<string, NonNullable<InternalTaskListProjection['entries'][number]['claim']> & { taskId: string }>();
    if (!input.active || !input.observeClaimRelease || read.owner !== owner || input.taskProjection?.failure !== undefined) return claims;
    for (const { entryRef, result, claim } of input.taskProjection?.entries ?? []) {
      // A Ready lens can hide a still-claimed Task while its Session is being
      // observed. Use its admitted window relation, independently of display.
      if (claim && input.matchesClaimEntry?.(entryRef) !== false && result.kind === 'complete'
        && result.links.some(link => link.sessionId === claim.attemptBinding.sessionId)) {
        claims.set(triageEntryRowKey(entryRef), { ...claim, taskId: entryRef.entryId });
      }
    }
    return claims;
  }, [input.active, input.matchesClaimEntry, input.observeClaimRelease, input.taskProjection, owner, read.owner]);
  const taskStatusFacts = useMemo(() => {
    const facts = new Map<string, { takenBySessionId: string | undefined; hasEarlierWork: true | undefined;
      savedJobLeadSessionId: string | undefined; jobTasks: InternalTaskListProjection['entries'][number]['jobTasks'] }>();
    if (read.owner !== owner) return facts;
    for (const { entryRef, claim, hasEarlierWork, savedJobLeadSessionId, jobTasks } of input.taskProjection?.entries ?? []) {
      const takenBySessionId = readTodoClaimedSessionIdV1(claim);
      if (takenBySessionId !== undefined || hasEarlierWork !== undefined || savedJobLeadSessionId !== undefined || jobTasks !== undefined) {
        facts.set(triageEntryRowKey(entryRef), { takenBySessionId, hasEarlierWork, savedJobLeadSessionId, jobTasks });
      }
    }
    return facts;
  }, [input.taskProjection, owner, read.owner]);
  const statusSessionIds = useMemo(() => new Map(keys.map(key => {
    const facts = taskStatusFacts.get(key);
    const own = selectTodoStatusSessionsV1(facts?.takenBySessionId,
      () => currentRead.links.get(key) ?? EMPTY_SESSION_IDS, facts?.hasEarlierWork, facts?.savedJobLeadSessionId);
    // One row speaks for the whole job, so it also says what the Sessions on its Tasks are doing.
    const claims = facts?.jobTasks?.claims;
    return [key, !claims?.length ? own : [...new Set([...own, ...claims.map(claim => claim.sessionId)])]];
  })), [keysIdentity, taskStatusFacts, currentRead.links]);
  const displayedSessionIds = useMemo(() => Array.from(new Set(Array.from(statusSessionIds.values()).flat())),
    [statusSessionIds]);
  const sessionIds = useMemo(() => [...displayedSessionIds, ...Array.from(observedClaims.values(), claim => claim.attemptBinding.sessionId)],
    [displayedSessionIds, observedClaims]);
  const taskClaimRunIdsBySession = useMemo(() => {
    const bySession = new Map<string, string[]>();
    for (const { attemptBinding: { sessionId, runId } } of observedClaims.values()) {
      if (runId === undefined) continue;
      const ids = bySession.get(sessionId);
      if (ids === undefined) bySession.set(sessionId, [runId]);
      else ids.push(runId);
    }
    return bySession;
  }, [observedClaims]);
  const { sessions, refresh: refreshSessions } = useSessionStates(input.active ? sessionIds : EMPTY_SESSION_IDS, { includeActivity: false,
    taskClaimRunIdsBySession,
    includeArchivedStop: input.taskProjection === undefined ? undefined : true,
    select: input.withSessionTitle === true ? selectAgentStateWithTitle : selectAgentState });
  const readClaimActivity = useCallback((entryRef: TriageEntryRefV1) => {
    const claim = observedClaims.get(triageEntryRowKey(entryRef));
    if (claim === undefined) return undefined;
    return { claim, activity: readTriageTaskClaimActivityV1(claim, claim.taskId, sessions.get(claim.attemptBinding.sessionId)?.state ?? undefined) };
  }, [observedClaims, sessions]);
  const previousReleased = useRef<ReadonlyMap<string, TriageReleasedTaskClaimV1>>(new Map());
  const releasedClaims = useMemo(() => {
    const released = new Map<string, TriageReleasedTaskClaimV1>();
    for (const [key, claim] of observedClaims) {
      const release = readTriageTaskClaimReleaseV1(claim, claim.taskId, sessions.get(claim.attemptBinding.sessionId)?.state?.taskClaimFacts);
      if (release !== null) released.set(key, { ...claim, ...release });
    }
    const previous = previousReleased.current;
    if (previous.size === released.size && Array.from(released).every(([key, claim]) => {
      const existing = previous.get(key);
      return claim.version === existing?.version && claim.reason === existing.reason && claim.workflowStep === existing.workflowStep;
    })) return previous;
    previousReleased.current = released;
    return released;
  }, [observedClaims, sessions]);
  const retry = useCallback(() => {
    if (input.refreshList !== undefined) input.refreshList();
    else setDemand((value) => value + 1);
    refreshSessions();
  }, [refreshSessions, input.refreshList]);
  const previousAgentStates = useRef<ReadonlyMap<string, readonly AgentStateWithTaskFacts[]>>(new Map());
  const agentStates = useMemo(() => {
    const previous = previousAgentStates.current;
    const byEntry = new Map<string, readonly AgentStateWithTaskFacts[]>();
    for (const [key, ids] of statusSessionIds) {
      const facts = taskStatusFacts.get(key);
      const states = ids.flatMap((id) => {
        const state = sessions.get(id)?.state;
        if (state == null) return [];
        // A saved plan's lead can be writing or asking about it without ever taking its work.
        if (id === facts?.savedJobLeadSessionId && (state.workStatus.bucket === 'idle' || state.workStatus.bucket === 'finished')
          && id !== facts.takenBySessionId && !facts.jobTasks?.claims.some(claim => claim.sessionId === id)) return [];
        return [state];
      });
      if (states.length > 0) {
        const retained = previous.get(key);
        byEntry.set(key, retained !== undefined && retained.length === states.length
          && states.every((state, index) => state === retained[index]) ? retained : states);
      }
    }
    if (byEntry.size === previous.size && Array.from(byEntry).every(([key, states]) => previous.get(key) === states)) return previous;
    previousAgentStates.current = byEntry;
    return byEntry;
  }, [statusSessionIds, sessions, taskStatusFacts]);
  const readStoppedTaskWorker = useCallback((key: string, readiness: PieceGroupInput['readiness']) => {
    const facts = taskStatusFacts.get(key);
    if (facts?.jobTasks !== undefined) {
      for (const claim of facts.jobTasks.claims) {
        const worker = sessions.get(claim.sessionId)?.state ?? undefined;
        if (readTriageStartedTaskGroup(worker, claim.readiness) === 'stopped') return worker;
      }
      return undefined;
    }
    const worker = facts?.takenBySessionId === undefined ? undefined : sessions.get(facts.takenBySessionId)?.state ?? undefined;
    return readTriageStartedTaskGroup(worker, readiness) === 'stopped' ? worker : undefined;
  }, [sessions, taskStatusFacts]);
  // Failed enumeration cannot establish that any listed row has a link. Only
  // known linked Sessions can have unreadable activity; empty rows stay quiet.
  const unavailable = currentRead.linkedReadFailed || displayedSessionIds.some((id) => {
    const read = sessions.get(id);
    return read?.status === 'unavailable' && read.retryable !== false;
  });
  const incomplete = currentRead.status === 'reading' || unavailable
    || displayedSessionIds.some((id) => (sessions.get(id)?.status ?? 'loading') === 'loading');
  const unreachable = displayedSessionIds.some((id) => {
    const read = sessions.get(id);
    return read?.status === 'missing' || read?.status === 'unsupported'
      || (read?.status === 'unavailable' && read.retryable === false);
  });
  return useMemo(() => ({
    agentStates,
    linkedSessions: currentRead.links,
    sessionReads: sessions,
    readStoppedTaskWorker,
    releasedClaims,
    readClaimActivity,
    linksStatus: currentRead.status,
    incomplete,
    unavailable,
    unreachable,
    retry,
  }), [agentStates, incomplete, currentRead.links, currentRead.status, releasedClaims, readClaimActivity, readStoppedTaskWorker, sessions, unavailable, unreachable, retry]);
}
