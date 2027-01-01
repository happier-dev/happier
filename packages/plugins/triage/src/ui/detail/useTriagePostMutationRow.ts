import * as React from 'react';
import { usePluginHostApi, usePluginUiEphemeralSharedScope, useSurfaceContext } from '@happier-dev/plugin-ui';

import type { TriageDetailSurfaceInputV1, TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { isTriageReadTransportFailureV1 } from '../../sourceResourceFailure.js';

import type { TriageListLaneV1, TriageListRowV1 } from '../../projection/listWindow.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import { deriveTriageDetailMountInstanceKey } from './mountKey.js';
import { resolveTriageSourceDescriptorV1 } from './sourceSurface.js';
import { reobserveTriagePostMutationRow, type TriageExactEntryReadFailureV1, type TriageExactEntryReadV1 } from './postMutationReobservation.js';
import { sameTriageEntryRefV1, type TriageSurfaceSelectionV1 } from '../state/surface.js';
import type { TriageListWindowStoreV1 } from '../../projection/listWindowStore.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import type { CorpusQualifiedObservationV1 } from '../../corpus/fold/qualify.js';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import type { TaskList } from '../../internalTasks/source.js';
import { observeTriageTaskRead } from './taskWrite.js';
import { useTriageMachineReadRecovery } from './useTriageMachineReadRecovery.js';
import { useTriageTaskInventory } from './job/useTriageTaskInventory.js';

type TaskRevision = Readonly<{ version?: number; readiness: string | undefined }>;

function readInventoryRevision(list: TaskList | undefined, entryRef: TriageListRowV1['entryRef'] | undefined): TaskRevision | undefined {
  if (list === undefined || entryRef === undefined) return undefined;
  const viewer = list.scope.accountId;
  const owner = internalTaskOwnerAccountIdV1(entryRef, viewer);
  const task = list.todos.find(item => item.id === entryRef.entryId && (item.ownerAccountId ?? viewer) === owner);
  return task === undefined ? undefined : { version: task.version, readiness: JSON.stringify(task.readiness) };
}

// The internal Task source supplies this override only for a view-only grant.
function readTaskViewOnly(snapshot: TriageDetailSurfaceInputV1['observation']['snapshot'] | undefined): boolean | undefined {
  return snapshot === undefined ? undefined : snapshot.taskCapabilities !== undefined;
}

export type TriageDetailRefresh = (reason?: 'notesSaved') => Promise<void>;

/** Acquired entries publish to the retained owner; exact-only opens keep their separate read scope. */
export function useTriagePostMutationRow(
  windowRow: TriageListRowV1 | null,
  lanes: readonly TriageListLaneV1[],
  /** The shell's admitted selection remains read authority while facts are unavailable. */
  selection?: TriageSurfaceSelectionV1 | null,
  publication?: TriageListWindowStoreV1 | null,
  sourceInstanceRowId?: string,
  { includeTaskFieldChoices = true, observeTaskInventory = false, onReadWake, carryTaskInventory = false,
    readConnectionRowId, bindReadConnection }: Readonly<{
    includeTaskFieldChoices?: boolean; observeTaskInventory?: boolean; onReadWake?: () => void; carryTaskInventory?: boolean;
    readConnectionRowId?: (sourceInstanceId: string) => string | undefined;
    bindReadConnection?: (alternatives: readonly string[], sourceInstanceId: string) => void;
  }> = {},
) {
  const hostApi = usePluginHostApi();
  const { targetedContributions } = useSurfaceContext();
  const sharedScope = usePluginUiEphemeralSharedScope();
  const selectedFromWindow = React.useMemo(
    () => windowRow === null ? null : readTriageSelectedObservationV1(windowRow),
    [windowRow],
  );
  const entryRef = windowRow?.entryRef ?? selection?.entryRef;
  const internalTask = entryRef !== undefined && isInternalTaskReferenceV1(entryRef);
  const selectedSource = selectedFromWindow?.sourceInstanceId;
  const selectedByShell = selection !== null && selection !== undefined
    && entryRef !== undefined && sameTriageEntryRefV1(selection.entryRef, entryRef)
    ? selection.sourceInstanceId : undefined;
  const sourceInstanceId = selectedByShell ?? selectedSource;
  const alternatives = selectedByShell === undefined ? undefined : selection?.unobservedAlternatives;
  const ownerKey = entryRef === undefined || sourceInstanceId === undefined
    ? null
    : deriveTriageDetailMountInstanceKey(entryRef, sourceInstanceId);
  const [state, setState] = React.useState<Readonly<{
    ownerKey: string | null;
    generation: number;
    row: TriageListRowV1 | null;
    readFailure?: TriageExactEntryReadFailureV1;
    accessRefusal?: TriageSourceFailureV1;
    exactRead: TriageExactEntryReadV1 | null;
    taskRevision?: TaskRevision;
  }>>({ ownerKey, generation: 0, row: null, exactRead: null });
  // Retire A before even one render can combine B's selection with A's observation.
  if (state.ownerKey !== ownerKey) {
    setState({ ownerKey, generation: state.generation + 1, row: null, exactRead: null });
  }
  const reobservation = React.useRef<AbortController | null>(null);
  const readObservation = React.useRef<Readonly<{
    ownerKey: string | null; observedAtMs?: number; sourceUpdatedAtMs?: number; nativeRevision?: string; taskViewOnly?: boolean;
  }> | null>(null);
  const readFailure = state.ownerKey === ownerKey ? state.readFailure : undefined;
  const readFailed = readFailure !== undefined;
  const homeOffline = readFailed && readFailure.refusal === undefined && isTriageReadTransportFailureV1(readFailure.failure?.code);
  const stale = readFailed && state.exactRead !== null;
  const row = state.ownerKey === ownerKey ? state.row ?? windowRow : windowRow;
  const reobserveRow = React.useCallback(async (
    candidate: TriageListRowV1 | null,
    keepViewerFacts = false,
    shareOpeningRead = false,
  ): Promise<void> => {
    if (entryRef === undefined || sourceInstanceId === undefined) return;
    const lifecycleGeneration = state.generation;
    const requested = candidate === null ? null : readTriageSelectedObservationV1(candidate);
    // A failed read still spends this publication's demand; Retry remains explicit.
    readObservation.current = { ownerKey, observedAtMs: requested?.observation.observedAtMs,
      sourceUpdatedAtMs: requested?.observation.sourceUpdatedAtMs, nativeRevision: requested?.observation.nativeRevision,
      taskViewOnly: internalTask ? readTaskViewOnly(requested?.observation.snapshot) : undefined };
    reobservation.current?.abort();
    const controller = new AbortController();
    reobservation.current = controller;
    let readFailure: TriageExactEntryReadFailureV1 | undefined;
    let exactRead: TriageExactEntryReadV1 | null = null;
    let taskRevision: TaskRevision | undefined;
    let taskRead = false;
    const capabilities = includeTaskFieldChoices ? (requested?.observation.snapshot.taskCapabilities
      ?? resolveTriageSourceDescriptorV1(targetedContributions, entryRef.source)?.kinds.find(kind => kind.id === entryRef.kindId)?.taskCapabilities) : undefined;
    let next: TriageListRowV1 | null = null;
    let answeredConnection: string | undefined;
    let accessFailure: TriageExactEntryReadFailureV1 | undefined;
    let absentRow: TriageListRowV1 | null = null;
    for (const connection of [sourceInstanceId, ...(alternatives ?? [])]) {
      if (controller.signal.aborted) break;
      const attempt: { failure?: TriageExactEntryReadFailureV1 } = {};
      next = await reobserveTriagePostMutationRow(hostApi, candidate ?? { entryRef }, lanes, connection, {
        signal: controller.signal,
        includeTaskFieldChoices: capabilities?.fieldChoices === true,
        // Share compatible editor opening reads. A row-only companion can settle
        // independently of the editor's directories, and an explicit refresh or
        // completed write must observe after that action.
        ...(shareOpeningRead && includeTaskFieldChoices ? { sharedScope } : {}),
        keepViewerFacts,
        unboundOpen: alternatives !== undefined,
        sourceInstanceRowId: connection === sourceInstanceId ? sourceInstanceRowId : readConnectionRowId?.(connection),
        onExactRead: (read, observation) => {
          if (observation.outcome.kind === 'present') {
            exactRead = read;
            if (alternatives !== undefined) answeredConnection = connection;
            taskRead = internalTask || observation.outcome.snapshot.taskCapabilities !== undefined || capabilities !== undefined;
            if (internalTask) taskRevision = { version: read.taskVersion, readiness: JSON.stringify(observation.outcome.snapshot.taskReadiness) };
          }
          // Record before publishing, so this read's own row cannot reopen it.
          const prior = readObservation.current;
          if (observation.outcome.kind === 'present'
            && (connection !== sourceInstanceId || prior?.sourceUpdatedAtMs === undefined || observation.outcome.sourceUpdatedAtMs === undefined
              || observation.outcome.sourceUpdatedAtMs >= prior.sourceUpdatedAtMs)) {
            readObservation.current = { ownerKey: connection === sourceInstanceId ? ownerKey
              : deriveTriageDetailMountInstanceKey(entryRef, connection), observedAtMs: observation.observedAtMs,
              sourceUpdatedAtMs: observation.outcome.sourceUpdatedAtMs, nativeRevision: observation.outcome.nativeRevision,
              taskViewOnly: internalTask ? readTaskViewOnly(observation.outcome.snapshot) : undefined };
          }
        },
        ...(publication == null ? {} : { publishObservation: (observation: CorpusQualifiedObservationV1, preserveViewerFacts?: boolean) =>
          publication.publishObservation(observation, preserveViewerFacts) }),
        onReadFailure: failure => { attempt.failure = failure; },
      });
      readFailure = attempt.failure;
      if (alternatives === undefined || (readFailure?.refusal !== 'access' && readFailure?.refusal !== 'absent')) break;
      // Preserve a real access refusal if the remaining connections only report absence.
      if (readFailure.refusal === 'access') accessFailure ??= readFailure;
      else absentRow ??= next;
      next = null;
      readFailure = accessFailure ?? readFailure;
    }
    if (readFailure?.refusal === 'absent' && absentRow !== null) {
      // Every connection that could be asked says the entry is gone: that is the answer, not a failed read.
      next = absentRow;
      readFailure = undefined;
    }
    if (!controller.signal.aborted && reobservation.current === controller) {
      if (taskRead && next !== null) observeTriageTaskRead(sharedScope, entryRef);
      const retained = next === null ? null : publication?.getRow(triageEntryRowKey(next.entryRef));
      // The retained owner is unfiltered. A selected entry outside the current
      // window still needs its exact result to open the subscribed detail.
      const publishedInWindow = windowRow !== null && next !== null && retained === next;
      const answeredOwnerKey = answeredConnection === undefined ? ownerKey : deriveTriageDetailMountInstanceKey(entryRef, answeredConnection);
      if (next !== null && alternatives !== undefined && answeredConnection !== undefined) {
        // The carried exact answer is the opening read of the now-bound detail.
        next = { ...next, selected: { kind: 'selected', sourceInstanceId: answeredConnection, reason: 'override' } };
        bindReadConnection?.(alternatives, answeredConnection);
      }
      setState((current) => current.ownerKey !== ownerKey || current.generation !== lifecycleGeneration
        ? current
        : next === null ? {
          ...current, readFailure,
          ...(readFailure?.refusal === undefined && current.exactRead !== null
            ? { row: current.row ?? windowRow ?? candidate }
            : { row: null, exactRead: null }),
          accessRefusal: readFailure?.refusal === 'access' && readFailure.sourceFailure !== undefined
            ? readFailure.sourceFailure : current.accessRefusal,
        } : {
          ...current, ownerKey: answeredOwnerKey, row: publishedInWindow ? null : next, exactRead, taskRevision,
          readFailure: undefined, accessRefusal: undefined,
        });
    }
    if (reobservation.current === controller) reobservation.current = null;
  }, [alternatives, bindReadConnection, entryRef, hostApi, includeTaskFieldChoices, internalTask, lanes, ownerKey, publication,
    readConnectionRowId, sharedScope, sourceInstanceId, sourceInstanceRowId, state.generation, targetedContributions, windowRow]);
  const completePostMutation = React.useCallback<TriageDetailRefresh>(reason => {
    if (reason === 'notesSaved') {
      setState(current => current.ownerKey === ownerKey && current.generation === state.generation
        ? { ...current, exactRead: null } : current);
    }
    return reobserveRow(row === null ? row : publication?.getRow(triageEntryRowKey(row.entryRef)) ?? row);
  }, [ownerKey, publication, reobserveRow, row, state.generation]);
  const reobserveSelection = React.useEffectEvent((opening: boolean) => {
    if (opening && state.ownerKey === ownerKey && state.exactRead !== null) return;
    return reobserveRow(windowRow, true, opening);
  });
  React.useEffect(() => {
    // A list publication replaces local row facts. Only the next exact read can clear an exact refusal.
    setState((current) => windowRow !== null && current.ownerKey === ownerKey && current.row !== null && current.readFailure === undefined
      ? { ...current, row: null } : current);
  }, [ownerKey, windowRow]);
  React.useEffect(() => {
    // Opening a selected owner reads its exact facts once. Later retained publications
    // are those facts, including this read's own result; explicit refresh and source
    // completion already invoke the shared callback rather than reopening this lifecycle.
    void reobserveSelection(true);
    return () => {
      reobservation.current?.abort();
      reobservation.current = null;
    };
  }, [ownerKey, alternatives]);
  // A rebuilt page ends the read its predecessor carried. Only an unanswered opening is asked again.
  const readHost = React.useRef(hostApi);
  const reobserveUnanswered = (shareOpeningRead: boolean) => {
    if (reobservation.current !== null || readFailed) void reobserveRow(windowRow, true, shareOpeningRead);
  };
  const reobserveOnHostChange = React.useEffectEvent(() => reobserveUnanswered(true));
  React.useEffect(() => {
    if (readHost.current === hostApi) return;
    readHost.current = hostApi;
    reobserveOnHostChange();
  }, [hostApi]);
  useTriageMachineReadRecovery(readFailure?.failure, () => {
    if (reobservation.current === null) void reobserveRow(row, true);
  });
  function wakeRead() {
    // A Home reset invalidates read joins and wakes the parallel relationship read.
    reobserveUnanswered(false);
    onReadWake?.();
  }
  const inventoryObservesHome = observeTaskInventory && internalTask;
  const recoverExactRead = !inventoryObservesHome && homeOffline;
  const taskInventory = useTriageTaskInventory(
    inventoryObservesHome ? sourceInstanceId ?? null : null,
    true,
    wakeRead,
    true,
    carryTaskInventory,
    { recoverExactRead },
  );
  const inventoryRevision = React.useMemo(() => readInventoryRevision(taskInventory.list, entryRef), [taskInventory.list, entryRef]);
  const previousInventory = React.useRef<{ authority: typeof taskInventory.authority; ownerKey: string; revision: TaskRevision }>(undefined);
  // An open entry that leaves the list (deleted elsewhere, closed, filtered out) is asked for once more by itself: its
  // last listed facts stay until that read says whether it changed or is gone, as a reload would.
  const lastListed = React.useRef<Readonly<{ ownerKey: string | null; row: TriageListRowV1 }> | null>(null);
  const reobserveDeparted = React.useEffectEvent((departed: TriageListRowV1) => reobserveRow(departed, true));
  React.useEffect(() => {
    const departed = windowRow === null && lastListed.current?.ownerKey === ownerKey ? lastListed.current.row : null;
    lastListed.current = windowRow === null ? null : { ownerKey, row: windowRow };
    if (departed !== null) void reobserveDeparted(departed);
  }, [ownerKey, windowRow]);
  const sourceUpdatedAtMs = selectedFromWindow?.observation.sourceUpdatedAtMs;
  const nativeRevision = selectedFromWindow?.observation.nativeRevision;
  const observedAtMs = selectedFromWindow?.observation.observedAtMs;
  const taskViewOnly = internalTask ? readTaskViewOnly(selectedFromWindow?.observation.snapshot) : undefined;
  React.useEffect(() => {
    const read = readObservation.current;
    if (ownerKey === null || read?.ownerKey !== ownerKey) return;
    // Keep an inventory change pending while an exact read is in flight. Its answer may already cover the change.
    const previous = previousInventory.current;
    let taskChanged = false;
    if (inventoryRevision !== undefined && (previous?.authority !== taskInventory.authority || previous.ownerKey !== ownerKey)) {
      previousInventory.current = { authority: taskInventory.authority, ownerKey, revision: inventoryRevision };
    } else if (inventoryRevision !== undefined && previous !== undefined && reobservation.current === null) {
      previousInventory.current = { authority: taskInventory.authority, ownerKey, revision: inventoryRevision };
      if (previous.revision.version !== inventoryRevision.version || previous.revision.readiness !== inventoryRevision.readiness) {
        const exact = state.taskRevision;
        taskChanged = exact === undefined
          || (inventoryRevision.version !== undefined && (exact.version === undefined || exact.version < inventoryRevision.version))
          || (exact.version === inventoryRevision.version && exact.readiness !== inventoryRevision.readiness);
      }
    }
    // Grant changes can leave the Task version and source timestamp untouched.
    const taskAccessChanged = taskViewOnly !== undefined && read.taskViewOnly !== undefined && taskViewOnly !== read.taskViewOnly;
    // Source changes refresh full fields through this same owner.
    // A later read stamp alone is merely a retained publication, not new demand.
    if (taskChanged || taskAccessChanged || (sourceUpdatedAtMs !== undefined && (read.sourceUpdatedAtMs === undefined || sourceUpdatedAtMs > read.sourceUpdatedAtMs))
      || (nativeRevision !== undefined && nativeRevision !== read.nativeRevision
        && observedAtMs !== undefined && (read.observedAtMs === undefined || observedAtMs > read.observedAtMs))) {
      void reobserveSelection(false);
    }
  }, [ownerKey, sourceUpdatedAtMs, nativeRevision, observedAtMs, taskViewOnly, state, inventoryRevision, taskInventory.authority]);
  return { row, taskInventory, completePostMutation, exactRead: state.ownerKey === ownerKey ? state.exactRead : null,
    readFailed,
    accessRefusal: state.ownerKey === ownerKey ? state.accessRefusal : undefined,
    exactReadFailure: readFailure === undefined ? undefined
      : { stale, homeOffline, ...readFailure } };
}
